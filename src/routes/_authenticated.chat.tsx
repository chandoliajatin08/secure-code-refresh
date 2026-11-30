import { createFileRoute, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Camera, Mic, Send, X, Volume2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { cn, formatINR, formatPhoneDisplay, normalizePhone, todayIST } from "@/lib/utils";
import {
  dateSeparatorLabel,
  daysAgoIST,
  isValidUPI,
  istClock,
  istDate,
  istHour,
  parseCustomerLine,
  parseItemLine,
} from "@/lib/kaptaan";
import {
  useCustomers,
  useMessages,
  fetchOlderMessages,
  useProducts,
  useProfile,
  type Message,
  type Profile,
} from "@/hooks/kaptaan-data";
import {
  applyIntent,
  applyPhoneAndUdhaar,
  answerStockQuery,
  callBrain,
  decodeConfirm,
  decodeNeedPhone,
  decodeInvoice,
  encodeConfirm,
  encodeNeedPhone,
  encodeInvoice,
  decodeOnbDays,
  decodeOnbMinStock,
  encodeOnbDays,
  encodeOnbMinStock,
  type InvoicePayload,
  type ParsedIntent,
  type ParsedItem,
} from "@/lib/kaptaan-ai";
import {
  applyGallaReconcile,
  buildBusinessSnapshot,
  callAnswerQuestion,
  callDayCloseAgent,
  computeTodayAggregates,
  decodeGalla,
  decodeDayClosePrompt,
  encodeGalla,
  encodeDayClosePrompt,
  insertAgentEvent,
  isDayClosedToday,
  parseGallaAmount,
  runAgent,
  isSundayIST,
  encodeStockCheck,
  decodeStockCheck,
  type StockCheckPayload,
  GALLA_QUESTION,
  DAYCLOSE_PROMPT_TEXT,
} from "@/lib/kaptaan-agent";
import {
  applyBulkLedger,
  applyBulkShelf,
  buildBulkShelf,
  callReadLedger,
  callReadShelf,
  decodeBulk,
  decodeImage,
  downscaleImage,
  encodeBulk,
  encodeImage,
  markBulkResolved,
  signedImageUrl,
  summarizeBulkLedger,
  type BulkLedgerPayload,
  type BulkLedgerRow,
  type BulkPayload,
  type BulkShelfPayload,
  type BulkShelfRow,
} from "@/lib/kaptaan-vision";
import { QRCodeSVG } from "qrcode.react";
import { kaptaanHead } from "@/lib/page-head";
import {
  useVoiceEnabled,
  messageToSpeech,
  speakText,
  speakInvoice,
  cancelSpeech,
  beepStart,
  beepStop,
  beepDing,
} from "@/lib/kaptaan-voice";

export const Route = createFileRoute("/_authenticated/chat")({
  head: () => kaptaanHead("Chat — Kaptaan", "Apni dukaan ka udhaar, stock aur hisaab Kaptaan se sambhalo."),
  component: ChatTab,
});

// "Ready for ONDC" card — appended after a shelf audit is applied, offers to sell
// the freshly-audited products on the Bazaar tab. Pure UI, no external API.
const READY_ONDC_TAG = "⟪READY_ONDC⟫";
type ReadyOndcRow = { product_id: string; name: string; qty: number; unit: string; price: number | null };
type ReadyOndcPayload = { kind: "ready_ondc"; rows: ReadyOndcRow[] };
function encodeReadyOndc(p: ReadyOndcPayload): string {
  return `${READY_ONDC_TAG}${JSON.stringify(p)}`;
}
function decodeReadyOndc(text: string): ReadyOndcPayload | null {
  if (!text.startsWith(READY_ONDC_TAG)) return null;
  try { return JSON.parse(text.slice(READY_ONDC_TAG.length)) as ReadyOndcPayload; } catch { return null; }
}

const SHOP_TYPES: { key: NonNullable<Profile["shop_type"]>; label: string }[] = [
  { key: "kirana", label: "Kirana" },
  { key: "general", label: "General Store" },
  { key: "hardware", label: "Hardware" },
  { key: "medical", label: "Medical" },
  { key: "other", label: "Other" },
];

function ChatTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const routeCtx = useRouteContext({ from: "/_authenticated" });
  const userId = routeCtx?.user?.id ?? null;
  const [voiceOn] = useVoiceEnabled(userId);
  const profileQ = useProfile();
  const messagesQ = useMessages(50);
  const [olderMessages, setOlderMessages] = useState<Message[]>([]);
  const [hasOlder, setHasOlder] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scrollRestoreRef = useRef<{ prevH: number } | null>(null);
  const customersQ = useCustomers();
  const productsQ = useProducts();

  const profile = profileQ.data ?? null;
  const messages = messagesQ.data ?? [];
  const customers = customersQ.data ?? [];
  const products = productsQ.data ?? [];

  // Self-heal missing profile row. The handle_new_user trigger should always
  // create one, but if a signup pre-dated the trigger the entire chat would
  // dead-end silently (every send starts with `if (!profile) return`). Insert
  // a bare row so onboarding can proceed.
  useEffect(() => {
    if (profileQ.isLoading) return;
    if (profile) return;
    void (async () => {
      const { data: u } = await supabase.auth.getUser();
      if (!u.user) return;
      await supabase
        .from("profiles")
        .insert({ id: u.user.id, onboarding_step: 0 })
        .select()
        .maybeSingle();
      qc.invalidateQueries({ queryKey: ["profile"] });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profileQ.isLoading, profile?.id]);

  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [aiTyping, setAiTyping] = useState(false);
  const [recording, setRecording] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [optimistic, setOptimistic] = useState<Message[]>([]);
  const [editing, setEditing] = useState<ParsedIntent | null>(null);
  // Camera flow: pending image chosen from file input, awaiting the owner's
  // "kya hai?" choice (ledger vs shelf). The IMAGE bubble has already been
  // inserted at this point — we just need a task before calling the brain.
  const [pendingImage, setPendingImage] = useState<{ base64: string; mime: string; path: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<any>(null);
  const finalTextRef = useRef<string>("");
  const sendLockRef = useRef(false);
  const recognitionFailedRef = useRef(false);
  const micBaseInputRef = useRef("");
  // Last kaptaan message ref — updated on every insertKaptaan so handleAITurn's
  // pending-state check doesn't rely on the render-closure combined array (which
  // can be stale between an await and the next branch).
  const lastKaptaanRef = useRef<string>("");

  // First-time seed: if onboarding not complete and no messages yet, insert Q1
  useEffect(() => {
    if (!profile) return;
    if (profile.onboarding_complete) return;
    if (messagesQ.isLoading) return;
    if (messages.length > 0) return;
    void (async () => {
      await insertKaptaan(
        "Namaste! 🫡 Main Kaptaan hoon — aapka naya AI employee. Pehle bataiye, aapki dukaan ka naam kya hai?"
      );
      await supabase.from("profiles").update({ onboarding_step: 0 }).eq("id", profile.id);
      qc.invalidateQueries({ queryKey: ["messages"] });
      qc.invalidateQueries({ queryKey: ["profile"] });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.onboarding_complete, messagesQ.isLoading, messages.length]);

  const combined = useMemo(() => {
    const seen = new Set([...olderMessages, ...messages].map((m) => m.id));
    return [
      ...olderMessages,
      ...messages,
      ...optimistic.filter((m) => !seen.has(m.id)),
    ];
  }, [olderMessages, messages, optimistic]);

  // ─── Kaptaan ki awaaz: speak only NEW kaptaan messages while chat is open.
  // Seed the ref with the current last-kaptaan id on first render so history
  // is never re-spoken. Cancel on unmount so nav-away goes silent.
  const lastSpokenIdRef = useRef<string | null>(null);
  const voiceInitRef = useRef(false);

  useEffect(() => {
    if (messagesQ.isLoading) return;
    const lastK = [...combined].reverse().find((m) => m.sender === "kaptaan");
    if (!voiceInitRef.current) {
      lastSpokenIdRef.current = lastK?.id ?? null;
      voiceInitRef.current = true;
      return;
    }
    if (!lastK) return;
    if (lastK.id === lastSpokenIdRef.current) return;
    lastSpokenIdRef.current = lastK.id;
    if (!voiceOn) return;
    if (recording) return;
    const speech = messageToSpeech(lastK.text);
    if (speech) speakText(speech);
  }, [combined, voiceOn, recording, messagesQ.isLoading]);

  useEffect(() => {
    return () => {
      cancelSpeech();
    };
  }, []);


  // Auto-scroll to bottom on new messages
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (scrollRestoreRef.current) {
      // Preserve scroll position after loading older messages
      const diff = el.scrollHeight - scrollRestoreRef.current.prevH;
      el.scrollTop = diff;
      scrollRestoreRef.current = null;
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [combined.length, aiTyping, interimTranscript]);

  // Base window shorter than the limit means no more history exists.
  useEffect(() => {
    if (!messagesQ.data) return;
    if (messagesQ.data.length < 50 && olderMessages.length === 0) setHasOlder(false);
  }, [messagesQ.data, olderMessages.length]);

  async function loadOlder() {
    if (loadingOlder) return;
    const oldest = (olderMessages[0] ?? messages[0])?.created_at;
    if (!oldest) return;
    setLoadingOlder(true);
    const el = listRef.current;
    scrollRestoreRef.current = { prevH: el?.scrollHeight ?? 0 };
    try {
      const batch = await fetchOlderMessages(oldest);
      if (batch.length === 0) setHasOlder(false);
      else setOlderMessages((prev) => [...batch, ...prev]);
      if (batch.length < 50) setHasOlder(false);
    } finally {
      setLoadingOlder(false);
    }
  }

  // Focus input
  useEffect(() => { inputRef.current?.focus(); }, [profile?.onboarding_step]);

  async function insertOwner(text: string): Promise<Message | null> {
    const { data, error } = await supabase
      .from("messages")
      .insert({ sender: "owner", text })
      .select()
      .single();
    if (error) return null;
    return data as Message;
  }
  async function insertKaptaan(text: string): Promise<Message | null> {
    const { data, error } = await supabase
      .from("messages")
      .insert({ sender: "kaptaan", text })
      .select()
      .single();
    if (error) return null;
    // Update the ref immediately so subsequent pending-state checks see the
    // freshly-inserted bubble without waiting for a refetch to land.
    lastKaptaanRef.current = text;
    return data as Message;
  }
  async function insertSystem(text: string): Promise<Message | null> {
    const { data, error } = await supabase
      .from("messages")
      .insert({ sender: "system", text })
      .select()
      .single();
    if (error) return null;
    return data as Message;
  }

  async function handleOwnerText(text: string) {
    if (!profile || sendLockRef.current) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    sendLockRef.current = true;

    // Optimistic bubble
    const tempId = `tmp-${Date.now()}`;
    const optMsg: Message = {
      id: tempId,
      sender: "owner",
      text: trimmed,
      created_at: new Date().toISOString(),
    };
    setOptimistic((p) => [...p, optMsg]);
    setBusy(true);
    try {
      const saved = await insertOwner(trimmed);
      if (!saved) {
        setOptimistic((p) => p.filter((m) => m.id !== tempId));
        toast.error("Kuch gadbad ho gayi — dobara try karo");
        return;
      }
      // Read current setup state before interpreting a new message.
      const freshProfile = await profileQ.refetch();
      const currentProfile = freshProfile.data ?? profile;
      if (!currentProfile.onboarding_complete) {
        await runOnboarding(currentProfile, trimmed, combined);
      } else {
        await handleAITurn(trimmed);
      }
      // Await the messages refetch BEFORE clearing the optimistic bubble —
      // otherwise the grey "just-sent" bubble disappears the instant we clear
      // optimistic state, and only reappears when the refetch (if it succeeds)
      // lands a tick later, which reads as "my message vanished".
      await qc.refetchQueries({ queryKey: ["messages"] });
      setOptimistic([]);
      await qc.refetchQueries({ queryKey: ["profile"] });
      qc.invalidateQueries({ queryKey: ["customers"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["ledger", "recent"] });
    } catch {
      toast.error("Message process nahi hua — dobara try karo");
    } finally {
      sendLockRef.current = false;
      setBusy(false);
      setAiTyping(false);
    }
  }

  // ─── AI TURN (post-onboarding) ────────────────────────
  async function handleAITurn(ownerText: string) {
    const trimmed = ownerText.trim().toLowerCase();
    const isAffirm = /^(haan|ha|haan ji|sahi hai|sahi|ok|okay|theek hai|thik hai|yes|yep|ji)$/i.test(trimmed);
    const isNegate = /^(nahi|na|nahin|cancel|rehne do|galat|nope|no)$/i.test(trimmed);

    // Pending-state decode uses the ref (updated by insertKaptaan) — the render
    // closure `combined` here can be stale if we chained inserts inside the same
    // handler, causing a pending confirm/need_phone tag to be missed.
    const lastKText =
      lastKaptaanRef.current ||
      ([...combined].reverse().find((m) => m.sender === "kaptaan")?.text ?? "");
    if (lastKText) {
      const lastK = { text: lastKText } as { text: string };
      // ── Pending WEEKLY STOCK CHECK ──
      const stockCheck = decodeStockCheck(lastK.text);
      if (stockCheck) {
        await handleStockCheckAnswer(stockCheck, ownerText);
        return;
      }
      // ── Pending GALLA reconciliation ──
      const galla = decodeGalla(lastK.text);
      if (galla) {
        if (/^(skip|nahi|na|nahin|rehne do|cancel)$/i.test(trimmed)) {
          await insertKaptaan("Theek hai, galla kal milayenge.");
          await maybeStartStockCheck();
          return;
        }
        const counted = parseGallaAmount(ownerText);
        if (counted == null) {
          await insertKaptaan("Sirf number bolo — jaise 2200");
          // Re-arm the GALLA state so the next input is treated as the cash count
          await insertKaptaan(encodeGalla(galla));
          return;
        }
        setAiTyping(true);
        const res = await applyGallaReconcile(galla.recorded_cash, counted);
        setAiTyping(false);
        await insertKaptaan(res.reply);
        if (res.wroteEntry) invalidateData();
        await maybeStartStockCheck();
        return;
      }
      // ── Pending 9 PM day-close prompt ──
      if (decodeDayClosePrompt(lastK.text)) {
        if (isAffirm) {
          await doDayClose();
          return;
        }
        if (isNegate) {
          await insertKaptaan("Theek hai, jab ready ho tab Dukaan tab se band kar dena 🌙");
          return;
        }
        // Otherwise: discard silently and process as a fresh message
      }
      // ── Pending BULK card (ledger / shelf) ── the owner can also type
      // "haan" / "nahi" to confirm-all-checked or reject the whole card.
      const pendingBulk = decodeBulk(lastK.text);
      if (pendingBulk && !pendingBulk.resolved) {
        // Find the actual message row so we can flip it to resolved.
        const bulkMsg = [...combined].reverse().find(
          (m) => m.sender === "kaptaan" && decodeBulk(m.text)?.kind === pendingBulk.kind,
        );
        if (bulkMsg) {
          if (isAffirm) {
            await handleBulkConfirm(bulkMsg.id, pendingBulk);
            return;
          }
          if (isNegate) {
            await markBulkResolved(bulkMsg.id, pendingBulk);
            await insertKaptaan("Theek hai, kuch nahi kiya.");
            qc.invalidateQueries({ queryKey: ["messages"] });
            return;
          }
        }
        // Otherwise fall through — freeform text becomes a fresh brain call.
      }
      const pending = decodeNeedPhone(lastK.text);
      if (pending) {
        if (isNegate) {
          await insertKaptaan("Theek hai, cancel kar diya.");
          return;
        }
        setAiTyping(true);
        const freshProducts = await fetchProductsFresh();
        const res = await applyPhoneAndUdhaar(pending, ownerText, freshProducts, buildMeta());
        setAiTyping(false);
        if (res.invoice) await insertKaptaan(encodeInvoice(res.invoice));
        else await insertKaptaan(res.reply);
        for (const w of res.lowStockWarnings) await insertKaptaan(w);
        if (res.ok) invalidateData();
        else {
          // Re-arm the need_phone context so the next input is treated as a phone
          await insertKaptaan(encodeNeedPhone(pending));
        }
        return;
      }
      const pendingConfirm = decodeConfirm(lastK.text);
      if (pendingConfirm) {
        if (isAffirm) {
          await handleConfirmAccept(pendingConfirm);
          return;
        }
        if (isNegate) {
          await insertKaptaan("Theek hai, cancel kar diya.");
          return;
        }
        // Otherwise: silently discard and treat as a fresh message
      }
    }

    setAiTyping(true);
    const brain = await callBrain(ownerText, {
      customerNames: customers.map((c) => c.name),
      productNames: products.map((p) => p.name),
      history: combined.filter((m) => !m.text.startsWith("⟪")).slice(-6).map((m) => ({ sender: m.sender, text: m.text })),
    });
    setAiTyping(false);

    if ("error" in brain) {
      toast.error("Kaptaan ka dimaag abhi busy hai — dobara try karo");
      return;
    }

    // stock_query: answer immediately, no writes, no confirm
    if (brain.intent === "stock_query") {
      // Fetch fresh products so a stock query after a just-completed sale reflects
      // the true value instead of the cached (pre-sale) count.
      const freshProducts = await fetchProductsFresh();
      const answer = answerStockQuery(brain.items, freshProducts);
      await insertKaptaan(answer);
      return;
    }
    // business_query: build a fresh real-data snapshot, ask the agent, no writes
    if (brain.intent === "business_query") {
      setAiTyping(true);
      try {
        const snap = await buildBusinessSnapshot(brain.customer_name);
        const res = await callAnswerQuestion(brain.raw_text ?? ownerText, snap);
        if ("error" in res) {
          await insertKaptaan("Kaptaan ka dimaag abhi busy hai — dobara try karo");
        } else {
          try {
            if (profile?.id) localStorage.setItem(`kaptaan_askhint_${profile.id}`, "1");
          } catch { /* ignore */ }
          await insertKaptaan(res.answer);
        }
      } finally {
        setAiTyping(false);
      }
      return;
    }
    // "other" or nothing actionable: just echo reply
    if (brain.intent === "other") {
      await insertKaptaan(brain.reply);
      return;
    }
    // Actionable → confirm bubble
    await insertKaptaan(encodeConfirm(brain));
  }

  function invalidateData() {
    qc.invalidateQueries({ queryKey: ["customers"] });
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["ledger", "recent"] });
    qc.invalidateQueries({ queryKey: ["reminders"] });
  }

  // ─── AUTONOMOUS AGENT RUN ─────────────────────────────
  async function runAgentAndReport() {
    if (!profile) return;
    setAiTyping(true);
    try {
      await runAgent({
        id: profile.id,
        shop_name: profile.shop_name,
        upi_id: profile.upi_id,
        approval_threshold: profile.approval_threshold,
      });
    } catch {
      /* agent errors are non-fatal */
    } finally {
      setAiTyping(false);
      qc.invalidateQueries({ queryKey: ["agent_events"] });
      qc.invalidateQueries({ queryKey: ["reminders"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["messages"] });
    }
  }

  // ─── WEEKLY STOCK CHECK (Sunday) ──────────────────────
  function stockQuestion(name: string, unit: string, first: boolean): string {
    const intro = first ? "Stock check 📦 — har Sunday ka kaam. " : "";
    return `${intro}${name} kitna ${unit} bacha hai? (number bolo, ya 'baad mein' likho)`;
  }

  async function maybeStartStockCheck() {
    if (!isSundayIST()) return;
    const fresh = await fetchProductsFresh();
    if (fresh.length === 0) return;
    // Most recently sold first is not tracked; fall back to newest created.
    const ordered = [...fresh]
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 10);
    const [firstP, ...rest] = ordered;
    if (!firstP) return;
    const q = stockQuestion(firstP.name, firstP.unit, true);
    await insertKaptaan(
      encodeStockCheck({
        kind: "stock_check",
        remaining: rest.map((p) => p.id),
        current: firstP.id,
        updated: 0,
        changes: [],
        question: q,
      }),
    );
  }

  async function advanceStockCheck(state: StockCheckPayload) {
    if (state.remaining.length === 0) {
      await insertKaptaan(`Stock check ho gaya ✅ ${state.updated} items update kiye.`);
      await insertAgentEvent({
        kind: "stock_check",
        title: `Stock check — ${state.updated} items`,
        body: `Stock check ho gaya ✅ ${state.updated} items update kiye.`,
        payload: { changes: state.changes, updated: state.updated },
        status: "done",
      });
      if (state.changes.length > 0) invalidateData();
      qc.invalidateQueries({ queryKey: ["agent_events"] });
      return;
    }
    const fresh = await fetchProductsFresh();
    const [nextId, ...rest] = state.remaining;
    const nextP = fresh.find((p) => p.id === nextId);
    if (!nextP) {
      // product vanished — skip to the one after
      await advanceStockCheck({ ...state, remaining: rest });
      return;
    }
    await insertKaptaan(
      encodeStockCheck({
        kind: "stock_check",
        remaining: rest,
        current: nextP.id,
        updated: state.updated,
        changes: state.changes,
        question: stockQuestion(nextP.name, nextP.unit, false),
      }),
    );
  }

  async function handleStockCheckAnswer(state: StockCheckPayload, ownerText: string) {
    const t = ownerText.trim().toLowerCase();
    if (/^(baad mein|baad me|later|abhi nahi)$/i.test(t)) {
      await insertKaptaan("Theek hai, agle Sunday karenge 📦");
      return;
    }
    if (/^(skip|chhodo|chodo|agla|next)$/i.test(t)) {
      await advanceStockCheck(state);
      return;
    }
    const count = parseGallaAmount(ownerText);
    if (count == null) {
      await insertKaptaan("Sirf number bolo — ya 'skip' / 'baad mein' likho.");
      // re-arm current question
      await insertKaptaan(encodeStockCheck(state));
      return;
    }
    setAiTyping(true);
    const { error } = await supabase
      .from("products")
      .update({ stock: count })
      .eq("id", state.current);
    setAiTyping(false);
    if (error) {
      // Save failed — don't advance or increment the counter; re-arm the same
      // question so the owner can retry the number without losing the flow.
      await insertKaptaan("Save nahi ho paya — dobara bolo");
      await insertKaptaan(encodeStockCheck(state));
      return;
    }
    invalidateData();
    await advanceStockCheck({
      ...state,
      updated: state.updated + 1,
      changes: [...state.changes, { product_id: state.current, new_stock: count }],
    });
  }

  // ─── DAY CLOSE + GALLA ────────────────────────────────
  async function doDayClose() {
    if (!profile) return;
    const already = await isDayClosedToday();
    if (already) {
      toast("Aaj ka din pehle hi band ho chuka hai 🌙");
      return;
    }
    const agg = await computeTodayAggregates();
    const date = todayIST();
    // Idempotent insert: the unique partial index on (user_id, IST date) WHERE
    // kind='day_close' guarantees only one day-close per calendar day. If two
    // taps race we catch the 23505 unique violation and show the existing toast
    // instead of inserting a duplicate.
    async function tryInsertDayClose(body: string): Promise<"ok" | "duplicate" | "error"> {
      const { error } = await supabase.from("agent_events").insert({
        kind: "day_close",
        title: `Din band — ${date}`,
        body,
        payload: { ...agg } as any,
        status: "done",
      });
      if (!error) return "ok";
      if ((error as any).code === "23505") return "duplicate";
      return "error";
    }
    if (agg.total_entries === 0) {
      const msg = "Aaj koi entry nahi hui — kal naya din, naya galla 💪";
      const res = await tryInsertDayClose(msg);
      if (res === "duplicate") {
        toast("Aaj ka din pehle hi band ho chuka hai 🌙");
        return;
      }
      await insertKaptaan(msg);
      qc.invalidateQueries({ queryKey: ["agent_events"] });
      await runAgentAndReport();
      return;
    }
    setAiTyping(true);
    const res = await callDayCloseAgent({
      date,
      sale_total: agg.sale_total,
      sale_count: agg.sale_count,
      udhaar_given: agg.udhaar_given,
      payments_received: agg.payments_received,
      top_customer: agg.top_customer,
      top_customer_amount: agg.top_customer_amount,
      shop_name: profile.shop_name,
      owner_name: profile.owner_name,
    });
    setAiTyping(false);
    if ("error" in res) {
      toast.error("Kaptaan ka dimaag abhi busy hai — dobara try karo");
      return;
    }
    const insertRes = await tryInsertDayClose(res.summary);
    if (insertRes === "duplicate") {
      toast("Aaj ka din pehle hi band ho chuka hai 🌙");
      return;
    }
    await insertKaptaan(res.summary);
    // Discoverability: one-time hint that the owner can ask business questions.
    try {
      const hintKey = `kaptaan_askhint_${profile.id}`;
      if (localStorage.getItem(hintKey) !== "1") {
        await insertKaptaan(
          "Waise, mujhse hisaab bhi puchh sakte ho — jaise 'is hafte kitna kamaya?' 💡",
        );
        localStorage.setItem(hintKey, "1");
      }
    } catch { /* ignore */ }
    // Run the autonomous agent right after day-close completes...
    await runAgentAndReport();
    // ...then arm galla reconciliation LAST so it stays the pending state.
    await insertKaptaan(encodeGalla({ kind: "galla", recorded_cash: agg.recorded_cash }));
    qc.invalidateQueries({ queryKey: ["agent_events"] });
  }

  // Trigger from Dukaan "Din band karo" button (via sessionStorage flag)
  useEffect(() => {
    if (!profile || !profile.onboarding_complete) return;
    if (messagesQ.isLoading) return;
    let flagged = false;
    try { flagged = sessionStorage.getItem("kaptaan_dayclose") === "1"; } catch { /* ignore */ }
    if (!flagged) return;
    try { sessionStorage.removeItem("kaptaan_dayclose"); } catch { /* ignore */ }
    void (async () => {
      setBusy(true);
      try {
        await doDayClose();
        qc.invalidateQueries({ queryKey: ["messages"] });
      } finally {
        setBusy(false);
        setAiTyping(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.onboarding_complete, messagesQ.isLoading]);

  // 9 PM IST once-a-day day-close nudge — evaluated every 5 min so the user who
  // opens chat at 8:57 pm still sees the nudge when the clock crosses 9 without
  // needing to refresh. localStorage + isDayClosedToday guards keep it once-a-day.
  useEffect(() => {
    if (!profile || !profile.onboarding_complete) return;
    if (messagesQ.isLoading) return;

    const check = async () => {
      if (istHour() < 21) return;
      const key = `kaptaan_9pm_${profile.id}_${todayIST()}`;
      let already = false;
      try { already = localStorage.getItem(key) === "1"; } catch { /* ignore */ }
      if (already) return;
      const hasPrompt = messages.some(
        (m) => m.sender === "kaptaan" && decodeDayClosePrompt(m.text) && istDate(m.created_at) === todayIST(),
      );
      if (hasPrompt) {
        try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
        return;
      }
      const closed = await isDayClosedToday();
      if (closed) {
        try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
        return;
      }
      await insertKaptaan(encodeDayClosePrompt());
      try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
      qc.invalidateQueries({ queryKey: ["messages"] });
    };
    void check();
    const t = setInterval(() => { void check(); }, 5 * 60 * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.id, profile?.onboarding_complete, messagesQ.isLoading, messages.length]);

  // SpeechRecognition cleanup on unmount — otherwise mic keeps listening after
  // the user navigates to Dukaan (and the browser icon stays red indefinitely).
  useEffect(() => {
    return () => {
      const rec = recognitionRef.current;
      if (rec) {
        try { rec.onresult = null; rec.onend = null; rec.onerror = null; } catch { /* ignore */ }
        try { rec.stop(); } catch { /* ignore */ }
        recognitionRef.current = null;
      }
    };
  }, []);

  async function handleConfirmAccept(parsed: ParsedIntent) {
    if (busy) return;
    setBusy(true);
    setAiTyping(true);
    try {
      // Fetch fresh customers/products so matching never uses a stale cache
      const [freshCustomers, freshProducts] = await Promise.all([
        fetchCustomersFresh(),
        fetchProductsFresh(),
      ]);
      const res = await applyIntent(parsed, freshCustomers, freshProducts, buildMeta());
      setAiTyping(false);
      if (res.needPhone) {
        await insertKaptaan(encodeNeedPhone(res.needPhone));
        return;
      }
      if (res.invoice) await insertKaptaan(encodeInvoice(res.invoice));
      else await insertKaptaan(res.reply);
      for (const w of res.lowStockWarnings) await insertKaptaan(w);
      if (res.ok) {
        invalidateData();
        beepDing();
      }
    } finally {
      setBusy(false);
      setAiTyping(false);
      qc.invalidateQueries({ queryKey: ["messages"] });
    }
  }

  async function fetchCustomersFresh() {
    const { data } = await supabase.from("customers").select("*");
    return (data ?? []) as typeof customers;
  }
  async function fetchProductsFresh() {
    const { data } = await supabase.from("products").select("*");
    return (data ?? []) as typeof products;
  }

  function buildMeta() {
    return {
      shop_name: profile?.shop_name ?? "Dukaan",
      upi_id: profile?.upi_id ?? null,
      date: todayIST(),
    };
  }

  function handleConfirmEdit(parsed: ParsedIntent) {
    setEditing(parsed);
  }

  async function handleEditSave(updated: ParsedIntent) {
    setEditing(null);
    await handleConfirmAccept(updated);
  }

  // ─── ONBOARDING ENGINE ────────────────────────────────
  async function runOnboarding(p: Profile, ownerText: string, history: Message[]) {
    const step = p.onboarding_step ?? 0;
    // Prefer the ref (updated on every insertKaptaan) so chained inserts inside
    // this same handler are visible without waiting for a refetch.
    const lastK =
      lastKaptaanRef.current ||
      ([...history].reverse().find((m) => m.sender === "kaptaan")?.text ?? "");

    async function bump(next: number) {
      await supabase.from("profiles").update({ onboarding_step: next }).eq("id", p.id);
    }

    if (step === 0) {
      const shop_name = ownerText.trim();
      await supabase.from("profiles").update({ shop_name }).eq("id", p.id);
      await bump(1);
      await insertKaptaan("Badhiya! Aur aapka naam?");
      return;
    }
    if (step === 1) {
      const owner_name = ownerText.trim();
      await supabase.from("profiles").update({ owner_name }).eq("id", p.id);
      await bump(2);
      await insertKaptaan("Dukaan kis type ki hai?");
      return;
    }
    if (step === 2) {
      const t = ownerText.trim().toLowerCase();
      const match = SHOP_TYPES.find(
        (s) => t === s.key || t === s.label.toLowerCase() || t.includes(s.key)
      );
      const shop_type = match?.key ?? "kirana";
      await supabase.from("profiles").update({ shop_type }).eq("id", p.id);
      await bump(3);
      await insertKaptaan(
        "Aapki UPI ID kya hai? (jaise: naam@okhdfcbank) — isse main payment link banaunga jo customer ko bhejenge. 'skip' likho to baad mein karenge."
      );
      // Note: spec has UPI as step 2 in the numbering — we still use it, chip 2/5.
      // We rearranged: shop_type finishes 1/5, UPI is 2/5, udhaar 3/5, products 4/5, done 5/5.
      // Numbering handled by progressLabel below.
      return;
    }
    if (step === 3) {
      const t = ownerText.trim().toLowerCase();
      if (t === "skip") {
        await bump(4);
        await insertKaptaan(
          "Theek hai, UPI baad mein daal denge. Ab sabse zaroori kaam — apne udhaar waale customers batao. Naam, phone number, aur kitna baaki hai. Ek line mein ek customer, jaise:\n\nSharma ji 9876543210 2300\n\nSab ho jaye to 'done' likho."
        );
        return;
      }
      if (!isValidUPI(ownerText.trim())) {
        await insertKaptaan("Ye UPI ID sahi nahi lag rahi — dobara bhejo (jaise: naam@paytm) ya 'skip' likho.");
        return;
      }
      const upi = ownerText.trim();
      await supabase.from("profiles").update({ upi_id: upi }).eq("id", p.id);
      await bump(4);
      await insertKaptaan(`UPI set ✅ ${upi}`);
      await insertKaptaan(
        "Ab sabse zaroori kaam — apne udhaar waale customers batao. Naam, phone number, aur kitna baaki hai. Ek line mein ek customer, jaise:\n\nSharma ji 9876543210 2300\n\nSab ho jaye to 'done' likho."
      );
      return;
    }
    if (step === 4) {
      // udhaar collection loop
      const t = ownerText.trim().toLowerCase();
      if (t === "skip" || t === "done") {
        const { data: freshList } = await supabase.from("customers").select("balance");
        const rows = (freshList ?? []) as { balance: number | string }[];
        const total = rows.reduce((s, c) => s + Number(c.balance || 0), 0);
        const cnt = rows.length;
        await bump(5);
        if (cnt > 0) {
          await insertKaptaan(
            `Ho gaya! ${cnt} customer${cnt === 1 ? "" : "s"}, total ${formatINR(total)} udhaar bahar hai. Ab isse wapas lana mera kaam hai 💪`
          );
        } else {
          await insertKaptaan("Theek hai, udhaar list baad mein bhi jod sakte ho.");
        }
        await insertKaptaan(
          "Ab apne top 10–15 items batao — naam, kitna stock, kya rate. Jaise:\n\natta 25 kg 40\n\n'done' likho jab ho jaye."
        );
        return;
      }
      // Sub-step "kitne din": decoded from an encoded ONB_DAYS tag on the
      // previous kaptaan bubble. We no longer regex-parse the message copy —
      // any wording tweak used to silently break this branch.
      const pendingDays = decodeOnbDays(lastK);
      if (pendingDays) {
        const { amount, name, phone } = pendingDays;
        const nDays = Number(ownerText.trim().replace(/\D/g, ""));
        if (!Number.isFinite(nDays) || nDays < 0) {
          await insertKaptaan("Sirf number bolo — jaise 15.");
          // re-arm the same sub-step so the next input is treated as the days
          await insertKaptaan(encodeOnbDays(pendingDays));
          return;
        }
        const backdated = daysAgoIST(nDays);
        // Insert customer
        const { data: cust, error: e1 } = await supabase
          .from("customers")
          .insert({ name, phone, balance: amount, oldest_unpaid_date: backdated })
          .select()
          .single();
        if (e1 || !cust) {
          await insertKaptaan("Save nahi ho paya, dobara try karo.");
          await insertKaptaan(encodeOnbDays(pendingDays));
          return;
        }
        // Insert backdated ledger
        await supabase.from("ledger_entries").insert({
          type: "udhaar",
          customer_id: cust.id,
          amount,
          payment_mode: "pending",
          created_at: new Date(backdated + "T12:00:00").toISOString(),
        });
        await insertKaptaan(
          `${name} add ho gaye ✅ ${formatINR(amount)} baaki — ${nDays} din se`
        );
        await insertKaptaan("Aur koi customer? Line likho ya 'done'.");
        return;
      }
      // Otherwise parse a new customer line
      const parsed = parseCustomerLine(ownerText);
      if (!parsed) {
        await insertKaptaan(
          "Samajh nahi aaya — aise likho: Sharma ji 9876543210 2300"
        );
        return;
      }
      // Duplicate phone check
      const { data: dup } = await supabase
        .from("customers")
        .select("name")
        .eq("phone", parsed.phone)
        .maybeSingle();
      if (dup) {
        await insertKaptaan(
          `Ye number pehle se ${dup.name} ke naam par hai — check karlo.`
        );
        return;
      }
      // Encode the sub-step state so the next owner reply reliably decodes
      // {name, phone, amount} without depending on copy in the visible bubble.
      await insertKaptaan(
        encodeOnbDays({ kind: "onb_days", name: parsed.name, phone: parsed.phone, amount: parsed.amount }),
      );
      return;
    }
    if (step === 5) {
      const t = ownerText.trim().toLowerCase();
      // Sub-step "kitna bachne par": decoded from ONB_MINSTOCK tag on the
      // previous kaptaan bubble. Carries product_id directly so we never do a
      // fragile ilike(name) lookup that would break on two same-named items.
      const pendingMin = decodeOnbMinStock(lastK);
      if (pendingMin) {
        const prod = {
          id: pendingMin.product_id,
          name: pendingMin.product_name,
          stock: pendingMin.stock,
          unit: pendingMin.unit,
        } as { id: string; name: string; stock: number; unit: string };
        let minStock: number;
        if (t === "skip") {
          minStock = Math.ceil(Number(prod.stock) * 0.2);
        } else {
          const n = Number(t.replace(/\D/g, ""));
          if (!Number.isFinite(n) || n < 0) {
            await insertKaptaan("Sirf number bolo — jaise 10. Ya 'skip' likho.");
            await insertKaptaan(encodeOnbMinStock(pendingMin));
            return;
          }
          minStock = n;
        }
        const { error: upErr } = await supabase.from("products").update({ min_stock: minStock }).eq("id", prod.id);
        if (upErr) {
          await insertKaptaan("Save nahi ho paya — dobara bolo.");
          await insertKaptaan(encodeOnbMinStock(pendingMin));
          return;
        }
        await insertKaptaan(
          `${prod.name} ✅ ${prod.stock}${prod.unit} — ${minStock}${prod.unit} se kam hone par bataunga.`
        );
        await insertKaptaan("Aur koi item? Line likho ya 'done'.");
        return;
      }
      if (t === "skip" || t === "done") {
        await finishOnboarding(p);
        return;
      }
      // Otherwise parse new item
      const item = parseItemLine(ownerText);
      if (!item) {
        await insertKaptaan("Samajh nahi aaya — aise likho: atta 25 kg 40");
        return;
      }
      const { data: prod, error } = await supabase
        .from("products")
        .insert({
          name: item.name,
          stock: item.stock,
          unit: item.unit,
          price: item.price,
          min_stock: Math.ceil(item.stock * 0.2),
        })
        .select()
        .single();
      if (error || !prod) {
        await insertKaptaan("Save nahi ho paya, dobara try karo.");
        return;
      }
      // Encode next sub-step with product_id + display fields — no ilike lookup.
      await insertKaptaan(
        encodeOnbMinStock({
          kind: "onb_minstock",
          product_id: (prod as any).id,
          product_name: item.name,
          stock: item.stock,
          unit: item.unit,
        }),
      );
      return;
    }
  }

  async function finishOnboarding(p: Profile) {
    await supabase
      .from("profiles")
      .update({ onboarding_complete: true, onboarding_step: 6 })
      .eq("id", p.id);
    const shopName = p.shop_name ?? "aapki dukaan";
    const owner = p.owner_name ? `${p.owner_name} ji` : "dukaandaar ji";
    await insertKaptaan(
      `Set ho gaya, ${owner}! 🚢 Ab ${shopName} ka Kaptaan main hoon. Dukaan tab kholo — aapka pura udhaar wahan dikhega, aur ek tap mein WhatsApp yaad dilana bhi. Agle update mein aap bol ke entry likhwa paoge 🎙️`
    );
    await insertKaptaan(
      `Meri 4 superpowers 🧭:\n1️⃣ Bolo ya likho: "Sharma ji ko 500 ka udhaar" — entry ho jayegi.\n2️⃣ 📷 Photo bhejo: handwritten parchi bhi padh leta hoon.\n3️⃣ 🌙 "Din band karo" bolo — din ka pura hisaab mil jayega.\n4️⃣ ❓ Hisaab pucho: "Aaj kitna kamaya?", "Sharma ji ka hisaab?"`
    );
  }

  async function handleShopTypeChip(key: NonNullable<Profile["shop_type"]>) {
    if (busy || !profile || profile.onboarding_step !== 2) return;
    const label = SHOP_TYPES.find((s) => s.key === key)!.label;
    await handleOwnerText(label);
  }

  async function handleSkipCurrentStep() {
    if (busy || !profile || profile.onboarding_complete) return;
    await handleOwnerText("skip");
  }

  const sendMutation = useMutation({
    mutationFn: async (text: string) => handleOwnerText(text),
  });

  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = input.trim();
    if (!text || busy || recording || sendLockRef.current) return;
    setInput("");
    sendMutation.mutate(text);
  }

  function handleMic() {
    if (busy || aiTyping) return;
    if (recording) {
      try { recognitionRef.current?.stop(); } catch { /* ignore */ }
      return;
    }
    const SR =
      (typeof window !== "undefined" && ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition));
    if (!SR) {
      toast("Is browser mein voice support nahi hai — Chrome use karo");
      inputRef.current?.focus();
      return;
    }
    let rec: any;
    try {
      rec = new SR();
    } catch {
      toast.error("Voice start nahi ho paya — dobara try karo");
      return;
    }
    rec.lang = "hi-IN";
    rec.interimResults = true;
    rec.continuous = true;
    finalTextRef.current = "";
    recognitionFailedRef.current = false;
    micBaseInputRef.current = input.trim();
    setInterimTranscript("");
    rec.onresult = (e: any) => {
      // Recognition results are a cumulative list; rebuild instead of appending repeats.
      const parts: string[] = [];
      for (let i = 0; i < e.results.length; i++) {
        const transcript = e.results[i]?.[0]?.transcript;
        if (transcript) parts.push(transcript.trim());
      }
      finalTextRef.current = parts.join(" ").trim();
      setInterimTranscript(finalTextRef.current);
    };
    rec.onerror = (e: any) => {
      const err = e?.error ?? "";
      recognitionFailedRef.current = true;
      setRecording(false);
      setInterimTranscript("");
      recognitionRef.current = null;
      beepStop();
      if (err === "not-allowed" || err === "service-not-allowed") {
        toast.error("Mic ki permission do — browser settings mein allow karo");
      } else if (err === "no-speech" || err === "aborted") {
        toast("Kuch sunayi nahi diya — dobara bolo");
      } else if (err) {
        toast.error(`Voice error: ${err}`);
      }
    };
    rec.onend = () => {
      setRecording(false);
      const text = finalTextRef.current.trim();
      finalTextRef.current = "";
      setInterimTranscript("");
      recognitionRef.current = null;
      beepStop();
      if (recognitionFailedRef.current) {
        if (text) setInput([micBaseInputRef.current, text].filter(Boolean).join(" "));
        return;
      }
      if (!text) {
        toast("Kuch sunayi nahi diya — dobara bolo");
        return;
      }
      setInput([micBaseInputRef.current, text].filter(Boolean).join(" "));
      inputRef.current?.focus();
    };
    recognitionRef.current = rec;
    try {
      // Never let Kaptaan speak INTO the mic — cancel any ongoing utterance
      // the instant we start listening.
      cancelSpeech();
      rec.start();
      setRecording(true);
      beepStart();
    } catch {
      recognitionRef.current = null;
      setRecording(false);
      toast.error("Voice start nahi ho paya — dobara try karo");
    }
  }
  function handleCamera() {
    if (busy || aiTyping || recording) return;
    fileInputRef.current?.click();
  }

  async function onCameraFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset the input synchronously so choosing the same photo twice still fires.
    e.target.value = "";
    if (!file || !profile) return;
    // 8MB cap on the RAW upload — anything bigger and downscale + base64 blow
    // the browser (canvas alloc + string chunking).
    if (file.size > 8 * 1024 * 1024) {
      toast("Photo bahut badi hai — chhoti photo lo (max 8MB)");
      return;
    }
    setBusy(true);
    try {
      const { blob, base64, mime } = await downscaleImage(file);
      const { uploadChatImage } = await import("@/lib/kaptaan-vision");
      const path = await uploadChatImage(blob);
      if (!path) {
        toast.error("Photo upload nahi ho payi — dobara try karo");
        return;
      }
      // Owner-side IMAGE bubble persists; sender=owner so it renders right-aligned.
      const { data: img, error: imgErr } = await supabase
        .from("messages")
        .insert({ sender: "owner", text: encodeImage({ kind: "image", path }) })
        .select()
        .single();
      if (imgErr || !img) {
        toast.error("Kuch gadbad ho gayi — dobara try karo");
        return;
      }
      await qc.refetchQueries({ queryKey: ["messages"] });
      setPendingImage({ base64, mime, path });
    } catch {
      toast.error("Photo process nahi ho payi — dobara try karo");
    } finally {
      setBusy(false);
    }
  }

  async function processImageLedger() {
    if (!pendingImage) return;
    const img = pendingImage;
    setPendingImage(null);
    setAiTyping(true);
    try {
      const res = await callReadLedger(img.base64, img.mime);
      if ("error" in res) {
        await insertKaptaan("Kaptaan ka dimaag abhi busy hai — dobara try karo");
        return;
      }
      if (res.entries.length === 0) {
        await insertKaptaan("Photo se kuch padh nahi paya — thoda paas se, seedha photo lo 📷");
        return;
      }
      const rows: BulkLedgerRow[] = res.entries.map((e) => ({
        name: e.name,
        amount: e.amount,
        phone: e.phone,
        note: e.note,
        checked: true,
      }));
      const payload: BulkLedgerPayload = {
        kind: "bulk_ledger",
        rows,
        confidence: res.confidence,
      };
      await insertKaptaan(encodeBulk(payload));
      qc.invalidateQueries({ queryKey: ["messages"] });
    } finally {
      setAiTyping(false);
    }
  }

  async function processImageShelf() {
    if (!pendingImage) return;
    const img = pendingImage;
    setPendingImage(null);
    setAiTyping(true);
    try {
      const res = await callReadShelf(img.base64, img.mime);
      if ("error" in res) {
        await insertKaptaan("Kaptaan ka dimaag abhi busy hai — dobara try karo");
        return;
      }
      const fresh = await fetchProductsFresh();
      const payload = buildBulkShelf(res, fresh);
      if (payload.rows.length === 0 && payload.unmatched.length === 0) {
        await insertKaptaan("Shelf se kuch samajh nahi aaya — products saaf dikhne chahiye 📦");
        return;
      }
      await insertKaptaan(encodeBulk(payload));
      qc.invalidateQueries({ queryKey: ["messages"] });
    } finally {
      setAiTyping(false);
    }
  }

  /**
   * Apply the current checked rows of a bulk card, mark the card resolved so
   * the buttons disappear after refresh, and post a summary line.
   * Bulk state lives in the message row itself (via markBulkResolved) — that's
   * how refresh-recovery works without any extra table.
   */
  async function handleBulkConfirm(messageId: string, payload: BulkPayload) {
    if (busy) return;
    setBusy(true);
    setAiTyping(true);
    try {
      if (payload.kind === "bulk_ledger") {
        const fresh = await fetchCustomersFresh();
        const res = await applyBulkLedger(payload.rows, fresh);
        await markBulkResolved(messageId, payload);
        await insertKaptaan(summarizeBulkLedger(res));
        if (res.done > 0) { invalidateData(); beepDing(); }
      } else {
        const updated = await applyBulkShelf(payload.rows);
        await markBulkResolved(messageId, payload);
        const parts: string[] = [`${updated} items ka stock update ho gaya ✅`];
        if (payload.unmatched.length > 0) {
          parts.push(`Ye cheezein list mein nahi hai: ${payload.unmatched.join(", ")} — Dukaan tab se jod lo.`);
        }
        await insertKaptaan(parts.join("\n"));
        // "Ready for ONDC" card — offer to sell the matched products in Bazaar.
        if (updated > 0 && payload.rows.length > 0) {
          const fresh = await fetchProductsFresh();
          const readyRows = payload.rows
            .filter((r) => r.checked)
            .map((r) => {
              const p = fresh.find((x) => x.id === r.product_id);
              return {
                product_id: r.product_id,
                name: r.product_name,
                qty: r.estimated_qty,
                unit: r.unit,
                price: p?.price ?? null,
              };
            });
          if (readyRows.length > 0) {
            await insertKaptaan(encodeReadyOndc({ kind: "ready_ondc", rows: readyRows }));
          }
        }
        if (updated > 0) { invalidateData(); beepDing(); }
      }
    } finally {
      setBusy(false);
      setAiTyping(false);
      qc.invalidateQueries({ queryKey: ["messages"] });
    }
  }

  async function handleBulkReject(messageId: string, payload: BulkPayload) {
    await markBulkResolved(messageId, payload);
    await insertKaptaan("Theek hai, kuch nahi kiya.");
    qc.invalidateQueries({ queryKey: ["messages"] });
  }

  /** Update a single row's `checked` flag on a still-pending bulk card. */
  async function toggleBulkRow(messageId: string, payload: BulkPayload, idx: number) {
    const next: BulkPayload =
      payload.kind === "bulk_ledger"
        ? {
            ...payload,
            rows: payload.rows.map((r, i) => (i === idx ? { ...r, checked: !r.checked } : r)),
          }
        : {
            ...payload,
            rows: payload.rows.map((r, i) => (i === idx ? { ...r, checked: !r.checked } : r)),
          };
    await supabase.from("messages").update({ text: encodeBulk(next) }).eq("id", messageId);
    qc.invalidateQueries({ queryKey: ["messages"] });
  }

  // Group messages by IST date for separators
  const grouped = useMemo(() => {
    const out: { date: string; msgs: Message[] }[] = [];
    for (const m of combined) {
      const d = istDate(m.created_at);
      const last = out[out.length - 1];
      if (last && last.date === d) last.msgs.push(m);
      else out.push({ date: d, msgs: [m] });
    }
    return out;
  }, [combined]);

  // Onboarding UI markers
  const onboardingActive = !!profile && !profile.onboarding_complete;
  const step = profile?.onboarding_step ?? 0;
  const displayStep = step <= 2 ? 1 : step === 3 ? 2 : step === 4 ? 3 : step === 5 ? 4 : 5;
  const progressLabel = onboardingActive ? `Setup ${displayStep}/5` : null;
  const showShopTypeChips = onboardingActive && step === 2 && !busy;
  const showSkipChip = onboardingActive && step >= 3 && step <= 5 && !busy;

  const lastMessageId = combined.length ? combined.at(-1)?.id ?? null : null;
  const micDisabled = busy || aiTyping;

  return (
    // h-full + flex-col makes this the constrained flex parent; the list
    // below is the SINGLE scroll region (min-h-0 lets it shrink so
    // overflow-y-auto actually kicks in). The input bar sits as a normal
    // flex child pinned at the bottom above the fixed 68px bottom nav.
    // min-h-full previously let the list grow instead of scroll, so
    // scrollTop = scrollHeight had no effect and new bubbles rendered
    // below the visible viewport, hidden behind the input bar.
    <div
      className="chat-canvas flex flex-col"
      style={{ height: "calc(100dvh - 56px - 68px)" }}
    >
      {/* Messages — the ONE scroller */}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {messagesQ.isLoading ? (
          <div className="flex justify-center py-8 text-xs text-navy/50">Load ho raha hai…</div>
        ) : null}

        {!messagesQ.isLoading && hasOlder && messages.length >= 50 && (
          <div className="mb-2 flex justify-center">
            <button
              type="button"
              onClick={loadOlder}
              disabled={loadingOlder}
              className="rounded-full bg-white/80 px-3 py-1 text-[12px] text-navy/60 shadow-sm active:scale-95"
            >
              {loadingOlder ? "Load ho raha…" : "Puraane messages dekho"}
            </button>
          </div>
        )}

        {grouped.map((g) => (
          <div key={g.date}>
            <DateChip label={dateSeparatorLabel(g.date)} />
            {g.msgs.map((m, i) => {
              const isLastKaptaan =
                m.sender === "kaptaan" &&
                i === g.msgs.length - 1 &&
                g === grouped[grouped.length - 1];
              return (
                <div key={m.id}>
                  {isLastKaptaan && progressLabel && (
                    <div className="mb-1 ml-2 text-[10px] font-semibold uppercase tracking-wide text-navy/40">
                      {progressLabel}
                    </div>
                  )}
                  <Bubble
                    m={m}
                    isLast={m.id === lastMessageId}
                    onConfirm={handleConfirmAccept}
                    onEdit={handleConfirmEdit}
                    onBulkConfirm={handleBulkConfirm}
                    onBulkReject={handleBulkReject}
                    onBulkToggleRow={toggleBulkRow}
                    busy={busy}
                  />
                </div>
              );
            })}
          </div>
        ))}

        {/* Onboarding action chips under last message */}
        {showShopTypeChips && (
          <div className="mb-2 ml-2 flex flex-wrap gap-2">
            {SHOP_TYPES.map((s) => (
              <button
                key={s.key}
                onClick={() => handleShopTypeChip(s.key)}
                className="rounded-full border border-saffron bg-white px-3 py-1.5 text-[13px] font-medium text-navy shadow-sm active:scale-95"
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
        {showSkipChip && (
          <div className="mb-2 ml-2">
            <button
              onClick={handleSkipCurrentStep}
              className="rounded-full border border-saffron bg-white px-3 py-1.5 text-[13px] font-medium text-saffron shadow-sm active:scale-95"
            >
              Skip karo →
            </button>
          </div>
        )}

        {(busy || aiTyping) && (
          <div className="ml-2 mt-1 flex items-center gap-1 text-[12px] text-navy/50">
            <span className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-navy/40" style={{ animationDelay: "0ms" }} />
            <span className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-navy/40" style={{ animationDelay: "150ms" }} />
            <span className="inline-block h-1.5 w-1.5 animate-bounce rounded-full bg-navy/40" style={{ animationDelay: "300ms" }} />
          </div>
        )}

        {recording && (
          <div className="mb-1.5 flex justify-end">
            <div className="max-w-[78%] rounded-2xl bg-bubble-owner/70 px-3 py-2 text-[14px] italic text-navy/60 shadow-sm">
              {interimTranscript || "Sun raha hoon…"}
            </div>
          </div>
        )}
      </div>

      {/* Input bar (fixed above nav) */}
      {/* Input bar — inline flex child so it stays inside the h-full column
          above the fixed bottom nav; no longer needs a spacer below. */}
      <div className="shrink-0 bg-transparent px-2 pb-2 pt-1">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={onCameraFile}
        />
        <form onSubmit={submit} className="flex items-end gap-2">
          <div className="flex flex-1 items-center gap-2 rounded-full bg-white pl-3 pr-1 shadow-md">
            <button
              type="button"
              onClick={handleCamera}
              className="flex h-9 w-9 items-center justify-center text-navy/50"
              aria-label="Camera"
            >
              <Camera size={22} />
            </button>
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy || recording || !profile}
              className="min-w-0 flex-1 bg-transparent py-3 text-[15px] text-navy outline-none placeholder:text-navy/40"
              placeholder={
                !profile
                  ? "Loading..."
                  : "Bolo ya likho... (jaise: Sharma ji ko ₹500 ka saamaan udhaar)"
              }
            />
            {input.trim() && (
              <button
                type="submit"
                disabled={busy}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-saffron text-white"
                aria-label="Send"
              >
                <Send size={18} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={handleMic}
            disabled={micDisabled && !recording}
            className={cn(
              "relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full text-white shadow-lg transition-colors",
              recording ? "bg-overdue" : micDisabled ? "bg-navy/30" : "bg-saffron"
            )}
            aria-label="Voice"
          >
            {recording && (
              <span className="absolute inset-0 animate-ping rounded-full bg-overdue/60" />
            )}
            <Mic size={24} />
            {recording && (
              <span className="absolute -bottom-6 whitespace-nowrap text-[11px] font-semibold text-overdue">
                Recording…
              </span>
            )}
          </button>
        </form>
      </div>
      {editing && (
        <EditSheet
          parsed={editing}
          onCancel={() => setEditing(null)}
          onSave={handleEditSave}
        />
      )}
      {pendingImage && (
        <ImageActionSheet
          onCancel={() => setPendingImage(null)}
          onLedger={processImageLedger}
          onShelf={processImageShelf}
        />
      )}
    </div>
  );
}

function DateChip({ label }: { label: string }) {
  return (
    <div className="my-3 flex justify-center">
      <span className="rounded-md bg-white/80 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-navy/60 shadow-sm">
        {label}
      </span>
    </div>
  );
}

function Bubble({
  m,
  isLast,
  onConfirm,
  onEdit,
  onBulkConfirm,
  onBulkReject,
  onBulkToggleRow,
  busy,
}: {
  m: Message;
  isLast: boolean;
  onConfirm: (p: ParsedIntent) => void;
  onEdit: (p: ParsedIntent) => void;
  onBulkConfirm: (messageId: string, payload: BulkPayload) => void;
  onBulkReject: (messageId: string, payload: BulkPayload) => void;
  onBulkToggleRow: (messageId: string, payload: BulkPayload, idx: number) => void;
  busy: boolean;
}) {
  if (m.sender === "system") {
    return (
      <div className="my-2 flex justify-center">
        <span className="rounded-md bg-white/80 px-3 py-1 text-[12px] text-navy/60 shadow-sm">
          {m.text}
        </span>
      </div>
    );
  }
  const isOwner = m.sender === "owner";
  // IMAGE bubble (owner-side): render the photo (signed URL, refreshed hourly).
  const image = decodeImage(m.text);
  if (image) {
    return (
      <div className={cn("mb-1.5 flex", isOwner ? "justify-end" : "justify-start")}>
        <div className="relative max-w-[200px] overflow-hidden rounded-2xl bg-navy/10 shadow-sm">
          <SignedImage path={image.path} />
          <span className="absolute bottom-1 right-2 rounded bg-black/40 px-1 text-[10px] text-white">
            {istClock(m.created_at)}
          </span>
        </div>
      </div>
    );
  }
  // Ready-for-ONDC card (kaptaan-side)
  const readyOndc = !isOwner ? decodeReadyOndc(m.text) : null;
  if (readyOndc) {
    return (
      <div className="mb-1.5 flex justify-start" style={{ animation: "kaptaanFade 180ms ease-out" }}>
        <div className="relative w-[85%] rounded-2xl bg-bubble-kaptaan p-3 shadow-sm">
          <ReadyOndcCard payload={readyOndc} />
          <span className="absolute bottom-1 right-2 text-[10px] text-navy/40">{istClock(m.created_at)}</span>
        </div>
      </div>
    );
  }
  // BULK card (kaptaan-side): confirm-all card with checkbox rows.
  const bulk = !isOwner ? decodeBulk(m.text) : null;
  if (bulk) {
    return (
      <div className="mb-1.5 flex justify-start" style={{ animation: "kaptaanFade 180ms ease-out" }}>
        <div className="relative w-[85%] rounded-2xl bg-bubble-kaptaan p-3 shadow-sm">
          <BulkCard
            messageId={m.id}
            payload={bulk}
            isLast={isLast}
            busy={busy}
            onConfirm={onBulkConfirm}
            onReject={onBulkReject}
            onToggleRow={onBulkToggleRow}
          />
          <span className="absolute bottom-1 right-2 text-[10px] text-navy/40">{istClock(m.created_at)}</span>
        </div>
      </div>
    );
  }
  // Invoice card (kaptaan side)
  const invoice = !isOwner ? decodeInvoice(m.text) : null;
  if (invoice) {
    return (
      <div className="mb-1.5 flex justify-start" style={{ animation: "kaptaanFade 180ms ease-out" }}>
        <div className="relative w-[78%] rounded-2xl bg-bubble-kaptaan p-3 shadow-sm">
          <InvoiceCard invoice={invoice} />
          <span className="absolute bottom-1 right-2 text-[10px] text-navy/40">
            {istClock(m.created_at)}
          </span>
        </div>
      </div>
    );
  }
  // Confirm bubble
  const confirm = !isOwner ? decodeConfirm(m.text) : null;
  const needPhone = !isOwner ? decodeNeedPhone(m.text) : null;
  const galla = !isOwner ? decodeGalla(m.text) : null;
  const dayClosePrompt = !isOwner ? decodeDayClosePrompt(m.text) : false;
  const stockCheck = !isOwner ? decodeStockCheck(m.text) : null;
  const onbDays = !isOwner ? decodeOnbDays(m.text) : null;
  const onbMin = !isOwner ? decodeOnbMinStock(m.text) : null;
  let displayText = m.text;
  if (confirm) displayText = confirm.reply;
  else if (needPhone)
    displayText = `${needPhone.name} naye customer hain — unka phone number batao (REAL number, isi par yaad dilaunga)`;
  else if (galla) displayText = GALLA_QUESTION;
  else if (dayClosePrompt) displayText = DAYCLOSE_PROMPT_TEXT;
  else if (stockCheck) displayText = stockCheck.question;
  else if (onbDays)
    displayText = `Aur ye ${formatINR(onbDays.amount)} (${onbDays.name}, ${formatPhoneDisplay(onbDays.phone)}) kitne din se baaki hai? Sirf number bolo, jaise 15.`;
  else if (onbMin)
    displayText = `Kitna bachne par yaad dilau ${onbMin.product_name} ke liye? (jaise 10, ya 'skip' likho)`;
  return (
    <div
      className={cn(
        "mb-1.5 flex animate-[fadeIn_150ms_ease-out]",
        isOwner ? "justify-end" : "justify-start"
      )}
      style={{
        animation: "kaptaanFade 180ms ease-out",
      }}
    >
      <div
        className={cn(
          "relative max-w-[78%] rounded-2xl px-3 py-2 pr-14 text-[14.5px] leading-snug shadow-sm",
          isOwner ? "bg-bubble-owner text-navy" : "bg-bubble-kaptaan text-navy"
        )}
        style={{ whiteSpace: "pre-wrap" }}
      >
        {displayText}
        {confirm && isLast && (
          <div className="mt-2 flex gap-2">
            <button
              disabled={busy}
              onClick={() => onConfirm(confirm)}
              className="rounded-full bg-saffron px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm disabled:opacity-50 active:scale-95"
            >
              ✅ Sahi hai
            </button>
            <button
              disabled={busy}
              onClick={() => onEdit(confirm)}
              className="rounded-full bg-navy/10 px-3 py-1.5 text-[13px] font-medium text-navy disabled:opacity-50 active:scale-95"
            >
              ✏️ Edit karo
            </button>
          </div>
        )}
        <span className="absolute bottom-1 right-2 text-[10px] text-navy/40">
          {istClock(m.created_at)}
        </span>
      </div>
    </div>
  );
}

function InvoiceCard({ invoice }: { invoice: InvoicePayload }) {
  const isUdhaar = invoice.intent === "udhaar";
  const isUpi = invoice.intent === "sale_upi";
  const showUpiSection = !!invoice.upi_id && isUdhaar;
  const upiLink = invoice.upi_id
    ? `upi://pay?pa=${encodeURIComponent(invoice.upi_id)}&pn=${encodeURIComponent(invoice.shop_name)}&am=${invoice.amount}&cu=INR`
    : null;
  return (
    <div className="text-navy">
      <div className="mb-2 flex items-center justify-between border-b border-navy/10 pb-2">
        <div className="min-w-0">
          <div className="truncate text-[13px] font-bold">{invoice.shop_name}</div>
          <div className="text-[10px] uppercase tracking-wide text-navy/50">
            {new Date(invoice.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
          </div>
        </div>
        <div className="ml-2 flex items-center gap-1">
          <button
            type="button"
            onClick={() => speakInvoice(invoice)}
            className="flex h-7 w-7 items-center justify-center rounded-full bg-navy/5 text-navy/70 active:scale-95"
            aria-label="Bill sunayi do"
            title="Bill sunayi do"
          >
            <Volume2 size={14} />
          </button>
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-navy text-white">
            <span className="text-[12px]">🚢</span>
          </div>
        </div>
      </div>
      {invoice.items.length > 0 ? (
        <div className="mb-2 space-y-1">
          {invoice.items.map((it, idx) => (
            <div key={idx} className="flex justify-between text-[13px]">
              <span className="truncate pr-2">
                {it.name}
                {it.qty != null ? ` — ${it.qty}${it.unit ? ` ${it.unit}` : ""}` : ""}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="mb-2 text-[13px] text-navy/70">Saamaan</div>
      )}
      <div className="mb-2 flex items-baseline justify-between border-t border-navy/10 pt-2">
        <span className="text-[11px] uppercase tracking-wide text-navy/50">Total</span>
        <span className="text-[17px] font-bold">{formatINR(invoice.amount)}</span>
      </div>
      {invoice.intent === "sale_cash" && (
        <div className="rounded-md bg-emerald-100 px-2 py-1 text-center text-[12px] font-semibold text-emerald-800">
          Paid ✓ (cash)
        </div>
      )}
      {isUpi && (
        <div className="rounded-md bg-teal-100 px-2 py-1 text-center text-[12px] font-semibold text-teal-800">
          Paid ✓ (UPI ⚡)
        </div>
      )}
      {isUdhaar && (
        <div className="rounded-md bg-orange-100 px-2 py-1 text-center text-[12px] font-semibold text-orange-800">
          Udhaar — baaki: {formatINR(invoice.new_balance ?? invoice.amount)}
          {invoice.customer_name ? ` (${invoice.customer_name})` : ""}
        </div>
      )}
      {showUpiSection && upiLink && (
        <div className="mt-3 border-t border-navy/10 pt-2">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-navy/50">
            {formatINR(invoice.amount)} ka payment link
          </div>
          <a
            href={upiLink}
            className="block w-full rounded-full bg-teal-600 py-2 text-center text-[13px] font-semibold text-white shadow-sm active:scale-95"
          >
            UPI se lo 📲
          </a>
          <div className="mt-2 flex justify-center">
            <div className="rounded-md bg-white p-2 shadow-sm">
              <QRCodeSVG value={upiLink} size={96} level="M" />
            </div>
          </div>
          <div className="mt-1 text-center text-[10px] text-navy/50">Scan karo — {invoice.upi_id}</div>
        </div>
      )}
    </div>
  );
}

// ─── EDIT SHEET ─────────────────────────────────────────
function EditSheet({
  parsed,
  onCancel,
  onSave,
}: {
  parsed: ParsedIntent;
  onCancel: () => void;
  onSave: (p: ParsedIntent) => void;
}) {
  const [intent, setIntent] = useState<ParsedIntent["intent"]>(parsed.intent);
  const [customerName, setCustomerName] = useState(parsed.customer_name ?? "");
  const [amount, setAmount] = useState<string>(
    parsed.amount != null ? String(parsed.amount) : "",
  );
  const [itemsText, setItemsText] = useState<string>(
    parsed.items
      .map((i) => `${i.qty ?? ""}${i.unit ? " " + i.unit : ""} ${i.name}`.trim())
      .join("\n"),
  );

  function save() {
    const parsedItems: ParsedItem[] = itemsText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const m = l.match(/^([\d.]+)\s*(kg|packet|piece|litre)?\s+(.+)$/i);
        if (m) {
          const unit = m[2]?.toLowerCase() as ParsedItem["unit"] | undefined;
          return { name: (m[3] ?? "").trim(), qty: Number(m[1]), unit: unit ?? null };
        }
        return { name: l, qty: null, unit: null };
      });
    onSave({
      ...parsed,
      intent,
      customer_name: customerName.trim() || null,
      amount: amount.trim() ? Number(amount) : null,
      items: parsedItems,
    });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center">
      <div className="w-full max-w-[480px] rounded-t-2xl bg-white p-4 shadow-xl md:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-[15px] font-semibold text-navy">Entry edit karo</h3>
          <button onClick={onCancel} aria-label="Close" className="text-navy/50">
            <X size={20} />
          </button>
        </div>
        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
          Type
        </label>
        <select
          value={intent}
          onChange={(e) => setIntent(e.target.value as ParsedIntent["intent"])}
          className="mb-3 w-full rounded-lg border border-navy/15 bg-white px-3 py-2 text-[14px] text-navy"
        >
          <option value="sale_cash">Sale (cash)</option>
          <option value="sale_upi">Sale (UPI)</option>
          <option value="udhaar">Udhaar</option>
          <option value="payment_received">Payment received</option>
          <option value="stock_in">Stock in</option>
        </select>
        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
          Customer (agar hai)
        </label>
        <input
          value={customerName}
          onChange={(e) => setCustomerName(e.target.value)}
          placeholder="jaise: Sharma ji"
          className="mb-3 w-full rounded-lg border border-navy/15 bg-white px-3 py-2 text-[14px] text-navy outline-none placeholder:text-navy/30"
        />
        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
          Amount (₹)
        </label>
        <input
          type="number"
          inputMode="numeric"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="mb-3 w-full rounded-lg border border-navy/15 bg-white px-3 py-2 text-[14px] text-navy outline-none"
        />
        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
          Items (ek line mein ek — jaise: 5 kg atta)
        </label>
        <textarea
          value={itemsText}
          onChange={(e) => setItemsText(e.target.value)}
          rows={3}
          className="mb-4 w-full rounded-lg border border-navy/15 bg-white px-3 py-2 text-[14px] text-navy outline-none"
          placeholder={"5 kg atta\n2 packet doodh"}
        />
        <div className="flex gap-2">
          <button
            onClick={onCancel}
            className="flex-1 rounded-full bg-navy/10 py-2.5 text-[14px] font-medium text-navy active:scale-95"
          >
            Cancel
          </button>
          <button
            onClick={save}
            className="flex-1 rounded-full bg-saffron py-2.5 text-[14px] font-semibold text-white shadow-sm active:scale-95"
          >
            Save & Confirm
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── SIGNED IMAGE (chat photo bubble) ─────────────────────────────────
// Fetches a 1-hour signed URL for the private chat-images path. Renders a
// gray placeholder until it resolves so a slow network doesn't reflow the
// chat. Re-signs on mount only — signed URLs expire but the message row
// stays; caller can reload the page to refresh.
function SignedImage({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void signedImageUrl(path).then((u) => {
      if (alive) setUrl(u);
    });
    return () => {
      alive = false;
    };
  }, [path]);
  if (!url) {
    return <div className="h-40 w-[200px] animate-pulse bg-navy/10" />;
  }
  return <img src={url} alt="Chat photo" className="block h-auto w-[200px]" />;
}

// ─── BULK CONFIRM CARD (ledger / shelf) ───────────────────────────────
// Buttons only render when this is the LAST message AND the card is not yet
// resolved — so a refresh after acting keeps the rows visible but disables
// the actions (satisfies the "no double-apply" guard).
function BulkCard({
  messageId,
  payload,
  isLast,
  busy,
  onConfirm,
  onReject,
  onToggleRow,
}: {
  messageId: string;
  payload: BulkPayload;
  isLast: boolean;
  busy: boolean;
  onConfirm: (id: string, p: BulkPayload) => void;
  onReject: (id: string, p: BulkPayload) => void;
  onToggleRow: (id: string, p: BulkPayload, idx: number) => void;
}) {
  const resolved = !!payload.resolved;
  const showActions = !resolved;
  if (payload.kind === "bulk_ledger") {
    const rows = payload.rows;
    return (
      <div className="text-navy">
        <div className="mb-2 text-[13.5px] font-semibold">Photo se {rows.length} udhaar mile 📖</div>
        {payload.confidence === "low" && (
          <div className="mb-2 rounded-md bg-orange-100 px-2 py-1 text-[11.5px] text-orange-800">
            Handwriting clear nahi thi — dhyaan se check karo ⚠️
          </div>
        )}
        <ul className="mb-2 space-y-1">
          {rows.map((r, i) => (
            <li key={i} className="flex items-center gap-2 text-[13.5px]">
              <input
                type="checkbox"
                checked={r.checked}
                disabled={!showActions || busy}
                onChange={() => onToggleRow(messageId, payload, i)}
                className="h-4 w-4 accent-saffron"
              />
              <span className="min-w-0 flex-1 truncate">
                {r.name} — {formatINR(r.amount)}
                {r.phone ? ` · ${formatPhoneDisplay(r.phone)}` : ""}
              </span>
            </li>
          ))}
        </ul>
        {showActions && (
          <div className="flex gap-2">
            <button
              disabled={busy}
              onClick={() => onConfirm(messageId, payload)}
              className="rounded-full bg-saffron px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm disabled:opacity-50 active:scale-95"
            >
              ✅ In sabko jodo
            </button>
            <button
              disabled={busy}
              onClick={() => onReject(messageId, payload)}
              className="rounded-full bg-navy/10 px-3 py-1.5 text-[13px] font-medium text-navy disabled:opacity-50 active:scale-95"
            >
              ❌ Rehne do
            </button>
          </div>
        )}
      </div>
    );
  }
  // shelf
  const rows = (payload as BulkShelfPayload).rows;
  const unmatched = (payload as BulkShelfPayload).unmatched;
  return (
    <div className="text-navy">
      <div className="mb-2 text-[13.5px] font-semibold">Photo se stock dikha 📦</div>
      {payload.confidence === "low" && (
        <div className="mb-2 rounded-md bg-orange-100 px-2 py-1 text-[11.5px] text-orange-800">
          Photo saaf nahi thi — dhyaan se check karo ⚠️
        </div>
      )}
      {rows.length > 0 ? (
        <ul className="mb-2 space-y-1">
          {rows.map((r: BulkShelfRow, i: number) => (
            <li key={i} className="flex items-center gap-2 text-[13.5px]">
              <input
                type="checkbox"
                checked={r.checked}
                disabled={!showActions || busy}
                onChange={() => onToggleRow(messageId, payload, i)}
                className="h-4 w-4 accent-saffron"
              />
              <span className="min-w-0 flex-1 truncate">
                {r.product_name}: {r.current} → {r.estimated_qty} {r.unit}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mb-2 text-[13px] text-navy/70">Koi matching product nahi mila.</div>
      )}
      {unmatched.length > 0 && (
        <div className="mb-2 text-[12px] text-navy/60">
          Ye cheezein list mein nahi hai: {unmatched.join(", ")} — Dukaan tab se jod lo.
        </div>
      )}
      {showActions && rows.length > 0 && (
        <div className="flex gap-2">
          <button
            disabled={busy}
            onClick={() => onConfirm(messageId, payload)}
            className="rounded-full bg-saffron px-3 py-1.5 text-[13px] font-semibold text-white shadow-sm disabled:opacity-50 active:scale-95"
          >
            ✅ Update karo
          </button>
          <button
            disabled={busy}
            onClick={() => onReject(messageId, payload)}
            className="rounded-full bg-navy/10 px-3 py-1.5 text-[13px] font-medium text-navy disabled:opacity-50 active:scale-95"
          >
            ❌ Rehne do
          </button>
        </div>
      )}
    </div>
  );
}

// ─── "Ye kya hai?" bottom sheet ───────────────────────────────────────
function ImageActionSheet({
  onCancel,
  onLedger,
  onShelf,
}: {
  onCancel: () => void;
  onLedger: () => void;
  onShelf: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center">
      <div className="w-full max-w-[480px] rounded-t-2xl bg-white p-4 shadow-xl md:rounded-2xl">
        <h3 className="mb-3 text-[15px] font-semibold text-navy">Ye kya hai?</h3>
        <div className="mb-2 flex flex-col gap-2">
          <button
            onClick={onLedger}
            className="w-full rounded-xl bg-saffron py-3 text-[14px] font-semibold text-white shadow-sm active:scale-95"
          >
            📖 Udhaar ki purani copy
          </button>
          <button
            onClick={onShelf}
            className="w-full rounded-xl bg-navy py-3 text-[14px] font-semibold text-white shadow-sm active:scale-95"
          >
            📦 Shelf ka stock
          </button>
        </div>
        <button
          onClick={onCancel}
          className="mt-1 w-full rounded-full bg-navy/10 py-2.5 text-[14px] font-medium text-navy active:scale-95"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ─── Ready-for-ONDC card ──────────────────────────────────────────────
function ReadyOndcCard({ payload }: { payload: ReadyOndcPayload }) {
  const navigate = useNavigate();
  return (
    <div className="text-navy">
      <div className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold">
        <span>Ready for ONDC 🛒</span>
      </div>
      <div className="mb-2 text-[12px] text-navy/60">
        Ye items abhi Bazaar mein bech sakte ho:
      </div>
      <ul className="mb-3 space-y-1">
        {payload.rows.map((r, i) => (
          <li key={i} className="flex items-center justify-between rounded-lg bg-navy/5 px-2.5 py-1.5 text-[13px]">
            <span className="min-w-0 flex-1 truncate">
              {r.name} — <span className="text-navy/70">{r.qty} {r.unit}</span>
            </span>
            <span className="ml-2 shrink-0 text-[12px] text-navy/60">
              {r.price != null ? formatINR(r.price) : "no price"}
            </span>
          </li>
        ))}
      </ul>
      <button
        onClick={() => navigate({ to: "/bazaar" })}
        className="w-full rounded-full bg-teal-600 px-3 py-2 text-[13.5px] font-semibold text-white shadow-sm active:scale-95"
      >
        Bazaar mein becho →
      </button>
    </div>
  );
}

