import { invokeFunction } from "@/lib/ai/invoke";
import { supabase } from "@/integrations/supabase/client";
import { formatINR, todayIST } from "@/lib/utils";
import { daysSince, istDate } from "@/lib/kaptaan";
import { matchCustomer } from "@/lib/kaptaan-ai";
import { nearestFestival } from "@/lib/festivals";
import type { Customer } from "@/hooks/kaptaan-data";

// ─── Pending-state tags (same pattern as NEED_PHONE / CONFIRM) ─────────
export const GALLA_TAG = "⟪GALLA⟫";
export const DAYCLOSE_PROMPT_TAG = "⟪DAYCLOSE_PROMPT⟫";

export const GALLA_QUESTION = "Aaj galla mein kitna cash hai? (sirf number bolo)";
export const DAYCLOSE_PROMPT_TEXT =
  "9 baj gaye 🌙 Din band karein? 'haan' bolo ya Dukaan tab mein button dabao.";

export type GallaPayload = { kind: "galla"; recorded_cash: number };

export function encodeGalla(p: GallaPayload): string {
  return `${GALLA_TAG}${JSON.stringify(p)}`;
}
export function decodeGalla(text: string): GallaPayload | null {
  if (!text.startsWith(GALLA_TAG)) return null;
  try {
    return JSON.parse(text.slice(GALLA_TAG.length)) as GallaPayload;
  } catch {
    return null;
  }
}
export function encodeDayClosePrompt(): string {
  return `${DAYCLOSE_PROMPT_TAG}{}`;
}
export function decodeDayClosePrompt(text: string): boolean {
  return text.startsWith(DAYCLOSE_PROMPT_TAG);
}

// ─── Today's aggregates (computed on the CLIENT) ───────────────────────
export type DayAggregates = {
  date: string;
  total_entries: number;
  sale_total: number;
  sale_count: number;
  udhaar_given: number;
  payments_received: number;
  top_customer: string | null;
  top_customer_amount: number;
  recorded_cash: number;
};

export async function computeTodayAggregates(): Promise<DayAggregates> {
  const date = todayIST();
  const { data: entries } = await supabase
    .from("ledger_entries")
    .select("*")
    .gte("created_at", new Date(Date.now() - 2 * 86400000).toISOString());
  const todays = (entries ?? []).filter((e: any) => istDate(e.created_at) === date);

  let sale_total = 0;
  let sale_count = 0;
  let udhaar_given = 0;
  let payments_received = 0;
  let recorded_cash = 0;
  const custTotals = new Map<string, number>();

  for (const e of todays as any[]) {
    const amt = Number(e.amount) || 0;
    if (e.type === "sale" || e.type === "counter_sales") {
      sale_total += amt;
      sale_count += 1;
    }
    if (e.type === "udhaar") {
      udhaar_given += amt;
      if (e.customer_id) custTotals.set(e.customer_id, (custTotals.get(e.customer_id) ?? 0) + amt);
    }
    if (e.type === "payment") payments_received += amt;
    if (e.payment_mode === "cash") recorded_cash += amt;
  }

  let topId: string | null = null;
  let topAmt = 0;
  for (const [id, a] of custTotals) {
    if (a > topAmt) {
      topAmt = a;
      topId = id;
    }
  }
  let top_customer: string | null = null;
  if (topId) {
    const { data: cust } = await supabase.from("customers").select("name").eq("id", topId).maybeSingle();
    top_customer = (cust as any)?.name ?? null;
  }

  return {
    date,
    total_entries: todays.length,
    sale_total,
    sale_count,
    udhaar_given,
    payments_received,
    top_customer,
    top_customer_amount: topAmt,
    recorded_cash,
  };
}

/** Has today (IST) already been closed? */
export async function isDayClosedToday(): Promise<boolean> {
  const date = todayIST();
  const { data } = await supabase
    .from("agent_events")
    .select("id,created_at")
    .eq("kind", "day_close")
    .gte("created_at", new Date(Date.now() - 2 * 86400000).toISOString())
    .order("created_at", { ascending: false });
  return (data ?? []).some((r: any) => istDate(r.created_at) === date);
}

/** Ask the Kaptaan agent brain for the 3-line day-close summary. */
export async function callDayCloseAgent(data: {
  date: string;
  sale_total: number;
  sale_count: number;
  udhaar_given: number;
  payments_received: number;
  top_customer: string | null;
  top_customer_amount: number;
  shop_name: string | null;
  owner_name: string | null;
}): Promise<{ summary: string } | { error: true }> {
  const { data: res, error } = await invokeFunction("kaptaan-agent", {
    body: { task: "day_close_summary", data },
  });
  if (error || !res || (res as any).error || typeof (res as any).summary !== "string") {
    return { error: true };
  }
  return { summary: (res as any).summary };
}

/** Insert an agent_events row (user_id defaults to auth.uid()). Returns id. */
export async function insertAgentEvent(row: {
  kind: "day_close" | "reminder_draft" | "restock_draft" | "stock_check" | "festival_tip" | "ondc_order";
  title: string;
  body?: string | null;
  payload?: Record<string, unknown> | null;
  status?: "draft" | "needs_approval" | "done" | "dismissed";
}): Promise<string | null> {
  const { data, error } = await supabase
    .from("agent_events")
    .insert({
      kind: row.kind,
      title: row.title,
      body: row.body ?? null,
      payload: (row.payload ?? null) as any,
      status: row.status ?? "done",
    })
    .select("id")
    .single();
  if (error || !data) return null;
  return (data as any).id as string;
}

/** Merge extra payload fields into today's day_close agent_events row. */
export async function updateDayCloseGalla(patch: {
  counted: number;
  recorded: number;
  diff: number;
}): Promise<void> {
  const date = todayIST();
  const { data } = await supabase
    .from("agent_events")
    .select("id,payload,created_at")
    .eq("kind", "day_close")
    .order("created_at", { ascending: false })
    .limit(5);
  const row = (data ?? []).find((r: any) => istDate(r.created_at) === date) as any;
  if (!row) return;
  const merged = { ...(row.payload ?? {}), ...patch };
  await supabase.from("agent_events").update({ payload: merged as any }).eq("id", row.id);
}

/** Parse a galla cash number from free text ("2200", "₹2,200", "2200 rupaye"). */
export function parseGallaAmount(text: string): number | null {
  const cleaned = String(text).replace(/[₹,\s]/g, "");
  const m = cleaned.match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/** Build the counter_sales galla-diff reply + insert row if diff > 0. */
export async function applyGallaReconcile(
  recorded: number,
  counted: number,
): Promise<{ reply: string; wroteEntry: boolean }> {
  const diff = counted - recorded;
  if (diff > 0) {
    await supabase.from("ledger_entries").insert({
      type: "counter_sales",
      amount: diff,
      payment_mode: "cash",
      items: "Galla reconciliation",
    });
    await updateDayCloseGalla({ counted, recorded, diff });
    return {
      reply: `${formatINR(diff)} ki chhoti sales aur thi — maine counter sales mein daal di ✅ Galla match ho gaya.`,
      wroteEntry: true,
    };
  }
  await updateDayCloseGalla({ counted, recorded, diff });
  if (diff === 0) {
    return { reply: `Galla ekdum perfect match 🎯 ${formatINR(counted)}.`, wroteEntry: false };
  }
  return {
    reply: `Hmm, galla mein ${formatINR(-diff)} KAM hai record se. Koi kharcha ya udhaar likhna bhool gaye? Kal dhyaan rakhna 🧐`,
    wroteEntry: false,
  };
}

// ─── STOCK CHECK pending-state tag (weekly, Sunday) ────────────────────
export const STOCK_CHECK_TAG = "⟪STOCK_CHECK⟫";
export type StockCheckPayload = {
  kind: "stock_check";
  remaining: string[]; // product ids still to ask (excluding current)
  current: string; // product id being asked now
  updated: number; // count updated so far
  changes: { product_id: string; new_stock: number }[];
  question: string; // human-facing question shown in the bubble
};
export function encodeStockCheck(p: StockCheckPayload): string {
  return `${STOCK_CHECK_TAG}${JSON.stringify(p)}`;
}
export function decodeStockCheck(text: string): StockCheckPayload | null {
  if (!text.startsWith(STOCK_CHECK_TAG)) return null;
  try {
    return JSON.parse(text.slice(STOCK_CHECK_TAG.length)) as StockCheckPayload;
  } catch {
    return null;
  }
}

/** Is today Sunday in IST? */
export function isSundayIST(): boolean {
  const istNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  return istNow.getDay() === 0;
}

/** Ask the brain for a WhatsApp udhaar reminder draft. */
export async function callDraftReminder(data: {
  customer_name: string;
  balance: number;
  days_pending: number;
  shop_name: string | null;
  upi_id: string | null;
}): Promise<{ message: string } | { error: true }> {
  const { data: res, error } = await invokeFunction("kaptaan-agent", {
    body: { task: "draft_reminder", data },
  });
  if (error || !res || (res as any).error || typeof (res as any).message !== "string") {
    return { error: true };
  }
  return { message: (res as any).message };
}

/** Ask the brain for a supplier purchase-order restock draft. */
export async function callDraftRestock(data: {
  name: string;
  stock: number;
  unit: string;
  min_stock: number;
  price: number | null;
}): Promise<{ message: string } | { error: true }> {
  const { data: res, error } = await invokeFunction("kaptaan-agent", {
    body: { task: "draft_restock", data },
  });
  if (error || !res || (res as any).error || typeof (res as any).message !== "string") {
    return { error: true };
  }
  return { message: (res as any).message };
}

/** Ask the brain for a Hinglish festival tip using only real products. */
export async function callDraftFestivalTip(data: {
  festival: string;
  emoji: string;
  days_away: number;
  products: string[];
  shop_name: string | null;
}): Promise<{ message: string } | { error: true }> {
  const { data: res, error } = await invokeFunction("kaptaan-agent", {
    body: { task: "draft_festival_tip", data },
  });
  if (error || !res || (res as any).error || typeof (res as any).message !== "string") {
    return { error: true };
  }
  return { message: (res as any).message };
}

async function insertKaptaanMessage(text: string): Promise<void> {
  await supabase.from("messages").insert({ sender: "kaptaan", text });
}

/**
 * The autonomous agent run. Drafts udhaar reminders + restock POs.
 * PURE frontend writes — never auto-sends. Returns counts. Posts one chat line.
 */
export async function runAgent(profile: {
  id: string;
  shop_name: string | null;
  upi_id: string | null;
  approval_threshold: number | null;
}): Promise<{ reminders: number; restock: number }> {
  const threshold = Number(profile.approval_threshold ?? 0);
  let reminderCount = 0;
  let restockCount = 0;

  // ── A) UDHAAR REMINDERS ──
  const { data: customers } = await supabase
    .from("customers")
    .select("*")
    .gt("balance", 0)
    .order("balance", { ascending: false });
  const { data: reminders } = await supabase.from("reminders").select("*");
  const threeDaysAgo = Date.now() - 3 * 86400000;

  const eligible: any[] = [];
  for (const c of (customers ?? []) as any[]) {
    if (daysSince(c.oldest_unpaid_date) <= 7) continue;
    const rs = (reminders ?? []).filter((r: any) => r.customer_id === c.id);
    const hasPending = rs.some((r: any) => r.status === "pending");
    const recent = rs.some((r: any) => new Date(r.created_at).getTime() > threeDaysAgo);
    if (hasPending || recent) continue;
    eligible.push(c);
    if (eligible.length >= 5) break;
  }

  for (const c of eligible) {
    const balance = Number(c.balance) || 0;
    const days = daysSince(c.oldest_unpaid_date);
    const draft = await callDraftReminder({
      customer_name: c.name,
      balance,
      days_pending: days,
      shop_name: profile.shop_name,
      upi_id: profile.upi_id,
    });
    if ("error" in draft) continue;
    const { data: remRow, error: remErr } = await supabase
      .from("reminders")
      .insert({ customer_id: c.id, amount: balance, message: draft.message, status: "pending" })
      .select("id")
      .single();
    if (remErr || !remRow) continue;
    const status = balance > threshold ? "needs_approval" : "draft";
    await insertAgentEvent({
      kind: "reminder_draft",
      title: `Yaad dilana: ${c.name} — ${formatINR(balance)}`,
      body: draft.message,
      payload: { customer_id: c.id, reminder_id: (remRow as any).id, phone: c.phone },
      status,
    });
    reminderCount += 1;
  }

  // ── B) RESTOCK DRAFTS ──
  const { data: products } = await supabase.from("products").select("*");
  const lowStock = (products ?? []).filter((p: any) => Number(p.stock) < Number(p.min_stock));
  const { data: openEvents } = await supabase
    .from("agent_events")
    .select("payload,status")
    .eq("kind", "restock_draft")
    .in("status", ["draft", "needs_approval"]);
  const openProductIds = new Set(
    (openEvents ?? []).map((e: any) => (e.payload ?? {}).product_id).filter(Boolean),
  );

  for (const p of lowStock as any[]) {
    if (openProductIds.has(p.id)) continue;
    const draft = await callDraftRestock({
      name: p.name,
      stock: Number(p.stock),
      unit: p.unit,
      min_stock: Number(p.min_stock),
      price: p.price != null ? Number(p.price) : null,
    });
    if ("error" in draft) continue;
    await insertAgentEvent({
      kind: "restock_draft",
      title: `Restock: ${p.name}`,
      body: draft.message,
      payload: { product_id: p.id },
      status: "draft",
    });
    restockCount += 1;
  }

  // ── C) FESTIVAL TIP ──
  const near = nearestFestival();
  let festivalCount = 0;
  if (near) {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString();
    const { data: recentTips } = await supabase
      .from("agent_events")
      .select("payload")
      .eq("kind", "festival_tip")
      .gte("created_at", thirtyDaysAgo);
    const alreadyDone = (recentTips ?? []).some(
      (r: any) => ((r.payload ?? {}).festival ?? "") === near.fest.name,
    );
    if (!alreadyDone) {
      // Product shortlist: presence in recent sale/udhaar items → fall back to lowest stock.
      const { data: allProducts } = await supabase.from("products").select("*");
      const { data: recentEntries } = await supabase
        .from("ledger_entries")
        .select("items,type,created_at")
        .in("type", ["sale", "udhaar"])
        .gte("created_at", new Date(Date.now() - 30 * 86400000).toISOString())
        .limit(200);
      const productList = (allProducts ?? []) as any[];
      const salesText = ((recentEntries ?? []) as any[])
        .map((e) => String(e.items ?? "").toLowerCase())
        .join(" | ");
      const scored = productList
        .map((p) => {
          const n = String(p.name ?? "").toLowerCase();
          const hits = n && salesText.includes(n) ? 1 : 0;
          return { name: p.name as string, hits, stock: Number(p.stock) || 0 };
        })
        .sort((a, b) => (b.hits - a.hits) || (a.stock - b.stock))
        .slice(0, 10)
        .map((x) => x.name)
        .filter(Boolean);
      if (scored.length > 0) {
        const draft = await callDraftFestivalTip({
          festival: near.fest.name,
          emoji: near.fest.emoji,
          days_away: near.daysAway,
          products: scored,
          shop_name: profile.shop_name,
        });
        if (!("error" in draft)) {
          await insertAgentEvent({
            kind: "festival_tip",
            title: `${near.fest.emoji} ${near.fest.name} — ${near.daysAway} din baaki`,
            body: draft.message,
            payload: { festival: near.fest.name, days_away: near.daysAway },
            status: "done",
          });
          festivalCount += 1;
        }
      }
    }
  }

  // ── D) One chat line ──
  if (reminderCount + restockCount > 0) {
    await insertKaptaanMessage(
      `Maine ${reminderCount} yaad-dilane ke message aur ${restockCount} restock draft taiyaar kiye — Dukaan tab mein 'Agent activity' dekho 🤖`,
    );
  }
  if (festivalCount > 0) {
    await insertKaptaanMessage(
      `${near!.fest.emoji} ${near!.fest.name} aa raha hai — Dukaan tab mein festival tip dekho.`,
    );
  }

  return { reminders: reminderCount, restock: restockCount };
}

// ─── Business snapshot for "Ask Kaptaan" ─────────────────────────────
export type BusinessSnapshot = {
  today_ist: string;
  totals: {
    today: { sale_total: number; udhaar_given: number; payments_received: number; entry_count: number };
    this_week: { sale_total: number; udhaar_given: number; payments_received: number };
    this_month: { sale_total: number; udhaar_given: number; payments_received: number };
  };
  weekly_sales_last_8: { week_start: string; week_end: string; sale_total: number }[];
  customers: {
    total_count: number;
    total_balance: number;
    top: { name: string; balance: number; days_pending: number }[];
  };
  products_low: { name: string; stock: number; unit: string; min_stock: number }[];
  top_items: string[];
  customer_focus?: {
    name: string;
    balance: number;
    days_pending: number;
    recent: { type: string; amount: number; date: string; items: string | null }[];
  };
};

/**
 * Build a compact real-data snapshot of the shop for a business_query answer.
 * ALL numbers come from live selects (no cache). Never invents values.
 */
export async function buildBusinessSnapshot(
  customerName: string | null,
): Promise<BusinessSnapshot> {
  const today = todayIST();

  // Fetch last 60 days of ledger + all customers + all products in parallel.
  const sixtyDaysAgo = new Date(Date.now() - 60 * 86400000).toISOString();
  const [ledgerRes, customersRes, productsRes] = await Promise.all([
    supabase
      .from("ledger_entries")
      .select("*")
      .gte("created_at", sixtyDaysAgo)
      .order("created_at", { ascending: false }),
    supabase.from("customers").select("*"),
    supabase.from("products").select("*"),
  ]);

  const entries = (ledgerRes.data ?? []) as any[];
  const customers = (customersRes.data ?? []) as Customer[];
  const products = (productsRes.data ?? []) as any[];

  // Bucket by IST date for today/week/month.
  const nowMs = Date.now();
  const weekAgo = nowMs - 7 * 86400000;
  const prevWeekStart = nowMs - 14 * 86400000;
  const monthAgo = nowMs - 30 * 86400000;

  const totals = {
    today: { sale_total: 0, udhaar_given: 0, payments_received: 0, entry_count: 0 },
    this_week: { sale_total: 0, udhaar_given: 0, payments_received: 0 },
    this_month: { sale_total: 0, udhaar_given: 0, payments_received: 0 },
  };

  for (const e of entries) {
    const ts = new Date(e.created_at).getTime();
    const amt = Number(e.amount) || 0;
    const isSale = e.type === "sale" || e.type === "counter_sales";
    const isUdhaar = e.type === "udhaar";
    const isPay = e.type === "payment";

    if (istDate(e.created_at) === today) {
      totals.today.entry_count += 1;
      if (isSale) totals.today.sale_total += amt;
      if (isUdhaar) totals.today.udhaar_given += amt;
      if (isPay) totals.today.payments_received += amt;
    }
    if (ts >= weekAgo) {
      if (isSale) totals.this_week.sale_total += amt;
      if (isUdhaar) totals.this_week.udhaar_given += amt;
      if (isPay) totals.this_week.payments_received += amt;
    }
    if (ts >= monthAgo) {
      if (isSale) totals.this_month.sale_total += amt;
      if (isUdhaar) totals.this_month.udhaar_given += amt;
      if (isPay) totals.this_month.payments_received += amt;
    }
  }

  // Last 8 weekly buckets (7-day windows ending today, going back).
  const weekly_sales_last_8: BusinessSnapshot["weekly_sales_last_8"] = [];
  for (let i = 0; i < 8; i++) {
    const end = nowMs - i * 7 * 86400000;
    const start = end - 7 * 86400000;
    let sale_total = 0;
    for (const e of entries) {
      const ts = new Date(e.created_at).getTime();
      if (ts >= start && ts < end && (e.type === "sale" || e.type === "counter_sales")) {
        sale_total += Number(e.amount) || 0;
      }
    }
    weekly_sales_last_8.push({
      week_start: new Date(start).toISOString().slice(0, 10),
      week_end: new Date(end).toISOString().slice(0, 10),
      sale_total,
    });
  }
  // Guarantee "prev week" bucket even if 8-loop weirdness (defensive).
  void prevWeekStart;

  // Top 15 customers by balance.
  const sortedCust = [...customers].sort((a, b) => Number(b.balance) - Number(a.balance));
  const topCust = sortedCust.slice(0, 15).map((c) => ({
    name: c.name,
    balance: Number(c.balance) || 0,
    days_pending: daysSince(c.oldest_unpaid_date),
  }));
  const total_balance = customers.reduce((s, c) => s + (Number(c.balance) || 0), 0);

  // Top 15 low-stock products (min_stock - stock, biggest gap first).
  const products_low = [...products]
    .map((p) => ({
      name: p.name as string,
      stock: Number(p.stock) || 0,
      unit: p.unit as string,
      min_stock: Number(p.min_stock) || 0,
    }))
    .sort((a, b) => (b.min_stock - b.stock) - (a.min_stock - a.stock))
    .slice(0, 15);

  // Top items text from the 30 most recent sale/udhaar entries.
  const top_items = entries
    .filter((e) => (e.type === "sale" || e.type === "udhaar") && typeof e.items === "string" && e.items.trim())
    .slice(0, 30)
    .map((e) => e.items as string);

  const snap: BusinessSnapshot = {
    today_ist: today,
    totals,
    weekly_sales_last_8,
    customers: {
      total_count: customers.length,
      total_balance,
      top: topCust,
    },
    products_low,
    top_items,
  };

  // Customer focus (last 15 entries for that person).
  if (customerName) {
    const matched = matchCustomer(customerName, customers);
    if (matched) {
      const { data: recent } = await supabase
        .from("ledger_entries")
        .select("type,amount,items,created_at")
        .eq("customer_id", matched.id)
        .order("created_at", { ascending: false })
        .limit(15);
      snap.customer_focus = {
        name: matched.name,
        balance: Number(matched.balance) || 0,
        days_pending: daysSince(matched.oldest_unpaid_date),
        recent: ((recent ?? []) as any[]).map((r) => ({
          type: r.type,
          amount: Number(r.amount) || 0,
          date: istDate(r.created_at),
          items: r.items ?? null,
        })),
      };
    }
  }

  return snap;
}

/** Ask the agent brain to answer a business question from the real snapshot. */
export async function callAnswerQuestion(
  question: string,
  business: BusinessSnapshot,
): Promise<{ answer: string } | { error: true }> {
  const { data: res, error } = await invokeFunction("kaptaan-agent", {
    body: { task: "answer_question", data: { question, business } },
  });
  if (error || !res || (res as any).error || typeof (res as any).answer !== "string") {
    return { error: true };
  }
  return { answer: (res as any).answer };
}

