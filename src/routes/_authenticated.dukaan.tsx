import { createFileRoute, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Settings, Plus, X, User, Package, MessageCircle,
  ArrowRight, ChevronDown, ChevronUp, Volume2, VolumeX,
} from "lucide-react";
import { useVoiceEnabled } from "@/lib/kaptaan-voice";

import { supabase } from "@/integrations/supabase/client";
import {
  cn, formatINR, formatPhoneDisplay, normalizePhone, relativeTimeHindi, todayIST, waLink,
} from "@/lib/utils";
import {
  daysAgoIST, daysSince, hindiDayDate, isValidUPI, istDate,
  dateSeparatorLabel,
} from "@/lib/kaptaan";
import {
  useCustomers, useProducts, useProfile, useReminders, useTodayLedger,
  type Customer, type LedgerEntry, type Product,
} from "@/hooks/kaptaan-data";
import { useDayClosedToday } from "@/hooks/kaptaan-data";
import { useAgentEvents, type AgentEvent, type Profile } from "@/hooks/kaptaan-data";
import { runAgent } from "@/lib/kaptaan-agent";
import { kaptaanHead } from "@/lib/page-head";

export const Route = createFileRoute("/_authenticated/dukaan")({
  head: () => kaptaanHead("Dukaan — Kaptaan", "Customers, udhaar, stock aur aaj ki bikri ka hisaab dekho."),
  component: DukaanTab,
});

function DukaanTab() {
  const navigate = useNavigate();
  const profileQ = useProfile();
  const customersQ = useCustomers();
  const productsQ = useProducts();
  const ledgerQ = useTodayLedger();
  const remindersQ = useReminders();
  const dayClosedQ = useDayClosedToday();
  const agentEventsQ = useAgentEvents(15);

  const [addSheet, setAddSheet] = useState<false | "menu" | "customer" | "item">(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showOlderEntries, setShowOlderEntries] = useState(false);

  const profile = profileQ.data ?? null;
  const customers = customersQ.data ?? [];
  const products = productsQ.data ?? [];
  const ledger = ledgerQ.data ?? [];
  const reminders = remindersQ.data ?? [];
  const dayClosed = dayClosedQ.data ?? false;
  const agentEvents = (agentEventsQ.data ?? []).filter((e) => e.status !== "dismissed");

  const today = todayIST();

  // Stats
  const todaysSaleEntries = ledger.filter(
    (e) => (e.type === "sale" || e.type === "counter_sales") && istDate(e.created_at) === today
  );
  const todaysSale = todaysSaleEntries.reduce((s, e) => s + Number(e.amount), 0);
  const udhaarWith = customers.filter((c) => Number(c.balance) > 0);
  const udhaarTotal = udhaarWith.reduce((s, c) => s + Number(c.balance), 0);
  const lowStock = products.filter((p) => Number(p.stock) < Number(p.min_stock));

  // Today entries
  const todaysEntries = ledger.filter((e) => istDate(e.created_at) === today);
  const olderEntries = ledger.filter((e) => istDate(e.created_at) !== today);

  // Latest reminder per customer
  const lastReminderByCustomer = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of reminders) {
      if (r.status === "sent" && !map.has(r.customer_id)) {
        map.set(r.customer_id, r.created_at);
      }
    }
    return map;
  }, [reminders]);

  const loading =
    profileQ.isLoading || customersQ.isLoading || productsQ.isLoading || ledgerQ.isLoading;

  return (
    <div className="relative min-h-full bg-[#F5F6F8] pb-24">
      {/* Header */}
      <header className="sticky top-0 z-10 bg-navy px-4 pb-4 pt-3 text-white">
        <div className="flex items-start justify-between">
          <div className="min-w-0">
            <h1 className="truncate text-[20px] font-bold leading-tight">
              {profile?.shop_name || "Meri Dukaan"}
            </h1>
            <p className="mt-0.5 text-[12px] text-white/70">{hindiDayDate()}</p>
          </div>
          <button
            onClick={() => setSettingsOpen(true)}
            className="flex h-10 w-10 items-center justify-center rounded-full text-white/85 hover:bg-white/10"
            aria-label="Settings"
          >
            <Settings size={20} />
          </button>
        </div>
      </header>

      <main className="space-y-4 px-3 pt-3">
        {/* Stats */}
        <div className="grid grid-cols-3 gap-2">
          <StatCard
            label="Aaj ki Sale"
            value={formatINR(todaysSale)}
            sub={`${todaysSaleEntries.length} entries aaj`}
            color="text-sale"
            loading={loading}
          />
          <StatCard
            label="Udhaar Baaki"
            value={formatINR(udhaarTotal)}
            sub={`${udhaarWith.length} logo se`}
            color="text-udhaar"
            loading={loading}
          />
          <StatCard
            label="Stock Alert"
            value={String(lowStock.length)}
            sub="items khatam ho rahe"
            color="text-overdue"
            loading={loading}
          />
        </div>

        {/* Udhaar list — hero */}
        <SectionCard title="Udhaar List">
          {customersQ.isLoading ? (
            <SkeletonRows n={3} />
          ) : udhaarWith.length === 0 ? (
            <EmptyRow text="Koi udhaar baaki nahi 🎉 — customer jodne ke liye + dabao" />
          ) : (
            <ul className="divide-y divide-black/5">
              {udhaarWith.map((c) => (
                <UdhaarRow
                  key={c.id}
                  customer={c}
                  shopName={profile?.shop_name || "aapki dukaan"}
                  upiId={profile?.upi_id || null}
                  lastReminderAt={lastReminderByCustomer.get(c.id) ?? null}
                />
              ))}
            </ul>
          )}
        </SectionCard>

        {/* Agent activity */}
        <AgentActivitySection
          events={agentEvents}
          loading={agentEventsQ.isLoading}
          profile={profile}
        />

        {/* Stock alerts */}
        <SectionCard title="Stock Alerts">
          {productsQ.isLoading ? (
            <SkeletonRows n={2} />
          ) : products.length === 0 ? (
            <EmptyRow text="Apne items jodo — + dabao ya Kaptaan se chat mein batao" />
          ) : lowStock.length === 0 ? (
            <EmptyRow text="Sab stock theek hai ✅" />
          ) : (
            <ul className="divide-y divide-black/5">
              {lowStock.map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-overdue/10">
                    <Package size={18} className="text-overdue" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-semibold text-navy">
                      {p.name}
                      {p.name_hindi && (
                        <span className="ml-2 text-[13px] font-normal text-navy/50">
                          {p.name_hindi}
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-[13px] font-medium text-overdue">
                      sirf {Number(p.stock)} {p.unit} bacha
                    </p>
                  </div>
                  <span className="text-[12px] text-navy/50">
                    min {Number(p.min_stock)} {p.unit}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        {/* Today's entries */}
        <SectionCard title="Aaj ki Entries">
          {ledgerQ.isLoading ? (
            <SkeletonRows n={2} />
          ) : todaysEntries.length === 0 ? (
            <div className="px-4 py-6 text-center">
              <p className="text-[14px] text-navy/60">
                Aaj abhi tak koi entry nahi — pehli sale bolo Kaptaan ko!
              </p>
              <ChatButton />
            </div>
          ) : (
            <>
              <ul className="divide-y divide-black/5">
                {todaysEntries.map((e) => (
                  <EntryRow key={e.id} e={e} customers={customers} />
                ))}
              </ul>
              {olderEntries.length > 0 && (
                <div className="border-t border-black/5">
                  <button
                    onClick={() => setShowOlderEntries((v) => !v)}
                    className="flex w-full items-center justify-center gap-1 px-4 py-3 text-[13px] font-medium text-navy/70 hover:bg-navy/5"
                  >
                    Puraani entries dekho
                    {showOlderEntries ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                  </button>
                  {showOlderEntries && (
                    <OlderEntriesGrouped entries={olderEntries} customers={customers} />
                  )}
                </div>
              )}
            </>
          )}
        </SectionCard>
      </main>

      {/* Din band karo — day close */}
      {!dayClosed && !loading && (
        <div className="px-3 pb-2 pt-1">
          <button
            onClick={() => {
              try { sessionStorage.setItem("kaptaan_dayclose", "1"); } catch { /* ignore */ }
              navigate({ to: "/chat" });
            }}
            className="w-full rounded-2xl bg-navy py-3.5 text-[15px] font-bold text-white shadow-md active:scale-[0.99]"
          >
            Din band karo 🌙
          </button>
        </div>
      )}

      {/* FAB */}
      <button
        onClick={() => setAddSheet("menu")}
        className="fixed bottom-24 right-4 z-20 flex h-14 w-14 items-center justify-center rounded-full bg-saffron text-white shadow-xl transition active:scale-95 md:right-[calc(50%-224px)]"
        style={{ right: "max(1rem, calc(50% - 232px))" }}
        aria-label="Add"
      >
        <Plus size={26} />
      </button>

      {/* Add sheet */}
      {addSheet && (
        <Sheet onClose={() => setAddSheet(false)}>
          {addSheet === "menu" && (
            <div className="space-y-2 p-4 pb-6">
              <SheetHandle />
              <h3 className="mb-2 text-[16px] font-bold text-navy">Kya jodna hai?</h3>
              <SheetOption
                icon={<User size={20} />}
                title="Customer jodo"
                subtitle="Naam, phone, udhaar amount"
                onClick={() => setAddSheet("customer")}
              />
              <SheetOption
                icon={<Package size={20} />}
                title="Item jodo"
                subtitle="Stock, unit, price"
                onClick={() => setAddSheet("item")}
              />
            </div>
          )}
          {addSheet === "customer" && (
            <AddCustomerForm onDone={() => setAddSheet(false)} />
          )}
          {addSheet === "item" && (
            <AddItemForm onDone={() => setAddSheet(false)} />
          )}
        </Sheet>
      )}

      {/* Settings sheet */}
      {settingsOpen && (
        <Sheet onClose={() => setSettingsOpen(false)}>
          <SettingsForm profile={profile} onDone={() => setSettingsOpen(false)} />
        </Sheet>
      )}
    </div>
  );
}

/* ─── UI PARTS ─────────────────────────────────────────── */

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
      <h2 className="border-b border-black/5 px-4 py-3 text-[13px] font-bold uppercase tracking-wide text-navy/70">
        {title}
      </h2>
      {children}
    </section>
  );
}

// ─── AGENT ACTIVITY FEED ───────────────────────────────
function AgentActivitySection({
  events, loading, profile,
}: {
  events: AgentEvent[]; loading: boolean; profile: Profile | null;
}) {
  const qc = useQueryClient();
  const [running, setRunning] = useState(false);

  async function handleRun() {
    if (!profile || running) return;
    setRunning(true);
    try {
      await runAgent({
        id: profile.id,
        shop_name: profile.shop_name,
        upi_id: profile.upi_id,
        approval_threshold: profile.approval_threshold,
      });
      toast("Agent chal gaya 🤖");
    } catch {
      toast.error("Agent abhi busy hai — dobara try karo");
    } finally {
      setRunning(false);
      qc.invalidateQueries({ queryKey: ["agent_events"] });
      qc.invalidateQueries({ queryKey: ["reminders"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["messages"] });
    }
  }

  return (
    <section className="overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
      <div className="flex items-center justify-between border-b border-black/5 px-4 py-3">
        <h2 className="text-[13px] font-bold uppercase tracking-wide text-navy/70">
          Agent activity 🤖
        </h2>
        <button
          onClick={handleRun}
          disabled={running || !profile}
          className="text-[12px] font-semibold text-saffron disabled:opacity-50 active:scale-95"
        >
          {running ? "Chal raha hai…" : "🤖 Agent chalao"}
        </button>
      </div>
      {loading ? (
        <SkeletonRows n={2} />
      ) : events.length === 0 ? (
        <EmptyRow text="Kaptaan ne abhi tak khud kuch nahi kiya — din band karne par agent chalega 🤖" />
      ) : (
        <ul className="divide-y divide-black/5">
          {events.map((e) => (
            <AgentEventCard key={e.id} event={e} />
          ))}
        </ul>
      )}
    </section>
  );
}

const KIND_ICON: Record<AgentEvent["kind"], string> = {
  day_close: "🌙",
  reminder_draft: "🔔",
  restock_draft: "📦",
  stock_check: "✅",
  festival_tip: "🎉",
  ondc_order: "🛒",
};

function StatusBadge({ status }: { status: AgentEvent["status"] }) {
  if (status === "done")
    return <span className="shrink-0 rounded-full bg-navy px-2 py-0.5 text-[10px] font-semibold text-white">Kaptaan ne khud kiya</span>;
  if (status === "needs_approval")
    return <span className="shrink-0 rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-semibold text-white">Approval chahiye</span>;
  return <span className="shrink-0 rounded-full bg-saffron px-2 py-0.5 text-[10px] font-semibold text-white">Ready</span>;
}

function AgentEventCard({ event }: { event: AgentEvent }) {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [working, setWorking] = useState(false);
  const body = event.body ?? "";
  const lines = body.split("\n");
  const isLong = lines.length > 3;
  const shownBody = expanded || !isLong ? body : lines.slice(0, 3).join("\n");
  const payload = (event.payload ?? {}) as Record<string, any>;

  function invalidateAll() {
    qc.invalidateQueries({ queryKey: ["agent_events"] });
    qc.invalidateQueries({ queryKey: ["reminders"] });
    qc.invalidateQueries({ queryKey: ["products"] });
  }

  async function sendReminder() {
    if (working) return;
    // Validate phone BEFORE opening the window — never mark 'sent' against a
    // customer whose number is missing/invalid.
    const rawPhone = String(payload["phone"] ?? "");
    const norm = normalizePhone(rawPhone);
    if (!norm) {
      toast.error("Phone number nahi mila — customer ka number check karo");
      return;
    }
    // Synchronous window.open — any await before this triggers popup blocker.
    const win = window.open(waLink(norm, body), "_blank", "noopener,noreferrer");
    if (!win) {
      toast.error("Popup block ho gaya — browser mein wa.me allow karo");
      return;
    }
    setWorking(true);
    try {
      if (payload["reminder_id"]) {
        await supabase.from("reminders").update({ status: "sent" }).eq("id", String(payload["reminder_id"]));
      }
      await supabase
        .from("agent_events")
        .update({ status: "done", payload: { ...payload, sent_at: new Date().toISOString() } })
        .eq("id", event.id);
    } finally {
      setWorking(false);
      invalidateAll();
    }
  }

  async function approve() {
    setWorking(true);
    try {
      await supabase.from("agent_events").update({ status: "draft" }).eq("id", event.id);
    } finally {
      setWorking(false);
      invalidateAll();
    }
  }

  async function dismiss() {
    setWorking(true);
    try {
      await supabase.from("agent_events").update({ status: "dismissed" }).eq("id", event.id);
      // Also flip the linked reminders row to 'dismissed' — runAgent's
      // hasPending guard keys off status='pending', so leaving it pending
      // would silently block this customer from ever getting a fresh draft.
      const linkedId = (payload as any).reminder_id;
      if (linkedId) {
        await supabase.from("reminders").update({ status: "dismissed" }).eq("id", linkedId);
      }
    } finally {
      setWorking(false);
      invalidateAll();
    }
  }

  async function markDone() {
    setWorking(true);
    try {
      await supabase.from("agent_events").update({ status: "done" }).eq("id", event.id);
    } finally {
      setWorking(false);
      invalidateAll();
    }
  }

  async function copyBody() {
    try {
      await navigator.clipboard.writeText(body);
      toast("Copy ho gaya — supplier ko WhatsApp kar do");
    } catch {
      toast.error("Copy nahi ho paya");
    }
  }

  return (
    <li className="px-4 py-3">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-[18px] leading-none">{KIND_ICON[event.kind]}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-[14px] font-semibold text-navy">{event.title}</p>
            <StatusBadge status={event.status} />
          </div>
          {body && (
            <p className="mt-1 whitespace-pre-wrap text-[13px] text-navy/70">{shownBody}</p>
          )}
          {isLong && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="mt-0.5 text-[12px] font-medium text-navy/50"
            >
              {expanded ? "kam dikhao" : "aur dikhao"}
            </button>
          )}
          <p className="mt-1 text-[11px] text-navy/40">{relativeTimeHindi(event.created_at)}</p>

          {/* Actions */}
          {event.kind === "reminder_draft" && event.status === "draft" && (
            <button
              onClick={sendReminder}
              disabled={working}
              className="mt-2 inline-flex items-center gap-1 rounded-full bg-[#25D366] px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50 active:scale-95"
            >
              WhatsApp par bhejo →
            </button>
          )}
          {event.kind === "reminder_draft" && event.status === "needs_approval" && (
            <div className="mt-2 flex gap-2">
              <button
                onClick={approve}
                disabled={working}
                className="rounded-full bg-saffron px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50 active:scale-95"
              >
                Approve karo
              </button>
              <button
                onClick={dismiss}
                disabled={working}
                className="rounded-full bg-navy/10 px-3 py-1.5 text-[13px] font-medium text-navy disabled:opacity-50 active:scale-95"
              >
                Rehne do
              </button>
            </div>
          )}
          {event.kind === "reminder_draft" && event.status === "done" && (
            <p className="mt-2 text-[12px] font-medium text-[#1a7f4b]">
              Bheja — {relativeTimeHindi((payload["sent_at"] as string | undefined) ?? event.created_at)}
            </p>
          )}
          {event.kind === "restock_draft" && event.status !== "done" && (
            <div className="mt-2 flex gap-2">
              <button
                onClick={copyBody}
                className="rounded-full bg-navy/10 px-3 py-1.5 text-[13px] font-medium text-navy active:scale-95"
              >
                Copy karo 📋
              </button>
              <button
                onClick={markDone}
                disabled={working}
                className="rounded-full bg-navy px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-50 active:scale-95"
              >
                Ho gaya ✓
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

function StatCard({
  label, value, sub, color, loading,
}: {
  label: string; value: string; sub: string; color: string; loading: boolean;
}) {
  return (
    <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-black/5">
      <p className="text-[11px] font-medium uppercase tracking-wide text-navy/50">{label}</p>
      {loading ? (
        <div className="mt-1 h-6 w-20 animate-pulse rounded bg-navy/10" />
      ) : (
        <p className={cn("mt-1 text-[19px] font-bold leading-tight", color)}>{value}</p>
      )}
      <p className="mt-1 text-[10.5px] text-navy/50">{sub}</p>
    </div>
  );
}

function SkeletonRows({ n }: { n: number }) {
  return (
    <ul className="divide-y divide-black/5">
      {Array.from({ length: n }).map((_, i) => (
        <li key={i} className="flex items-center gap-3 px-4 py-3">
          <div className="h-10 w-10 animate-pulse rounded-full bg-navy/10" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3.5 w-32 animate-pulse rounded bg-navy/10" />
            <div className="h-3 w-24 animate-pulse rounded bg-navy/10" />
          </div>
          <div className="h-4 w-14 animate-pulse rounded bg-navy/10" />
        </li>
      ))}
    </ul>
  );
}

function EmptyRow({ text }: { text: string }) {
  return <p className="px-4 py-6 text-center text-[14px] text-navy/60">{text}</p>;
}

function ChatButton() {
  const navigate = useNavigate();
  return (
    <button
      onClick={() => navigate({ to: "/chat" })}
      className="mt-3 inline-flex h-10 items-center gap-1 rounded-full bg-saffron px-4 text-[13px] font-semibold text-white"
    >
      Chat kholo <ArrowRight size={16} />
    </button>
  );
}

function UdhaarRow({
  customer, shopName, upiId, lastReminderAt,
}: {
  customer: Customer; shopName: string; upiId: string | null; lastReminderAt: string | null;
}) {
  const qc = useQueryClient();
  const [passportOpen, setPassportOpen] = useState(false);
  const days = daysSince(customer.oldest_unpaid_date);
  const pillClass = days > 14
    ? "bg-overdue/15 text-overdue"
    : days >= 8
    ? "bg-udhaar/15 text-udhaar"
    : "bg-navy/10 text-navy/70";
  const rowClass = days > 14 ? "bg-overdue/5" : "";

  const validPhone = normalizePhone(customer.phone);
  const canRemind = !!validPhone;

  async function sendReminder() {
    if (!canRemind) return;
    const upiLine = upiId ? ` Jab aaram se ho jaye, is UPI par bhej dena: ${upiId}.` : "";
    const message = `Namaste ${customer.name} ji 🙏 ${shopName} se. Aapka ${formatINR(Number(customer.balance))} baaki hai (${days} din se).${upiLine} Dhanyavaad!`;
    // window.open MUST be called synchronously from the click handler — if we
    // await anything first, browsers treat it as programmatic and block the
    // popup silently. Open first, then persist.
    const win = window.open(waLink(validPhone!, message), "_blank", "noopener,noreferrer");
    if (!win) {
      toast.error("Popup block ho gaya — browser mein wa.me allow karo");
      return;
    }
    const { error } = await supabase.from("reminders").insert({
      customer_id: customer.id,
      amount: Number(customer.balance),
      message,
      status: "sent",
    });
    if (error) {
      toast.error("Reminder save nahi ho paya");
      return;
    }
    qc.invalidateQueries({ queryKey: ["reminders"] });
  }

  const initial = (customer.name.trim()[0] || "?").toUpperCase();

  return (
    <li className={cn("px-4 py-3", rowClass)}>
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-navy text-[15px] font-semibold text-white">
          {initial}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate text-[15px] font-semibold text-navy">{customer.name}</p>
            <p className="shrink-0 text-[15px] font-bold text-udhaar">
              {formatINR(Number(customer.balance))}
            </p>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p className="truncate text-[12px] text-navy/50">
              {formatPhoneDisplay(customer.phone)}
            </p>
            <span className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold",
              pillClass
            )}>
              {days} din
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {canRemind ? (
              <button
                onClick={sendReminder}
                className="flex h-9 items-center gap-1.5 rounded-full bg-[#25D366] px-3 text-[13px] font-semibold text-white shadow-sm active:scale-95"
              >
                🟢 Yaad dilao
              </button>
            ) : (
              <span className="text-[11px] italic text-navy/40">Phone invalid — reminder bhej nahi sakte</span>
            )}
            <button
              onClick={() => setPassportOpen(true)}
              className="flex h-9 items-center gap-1.5 rounded-full border border-navy/20 bg-white px-3 text-[13px] font-semibold text-navy active:scale-95"
            >
              Credit Passport 📋
            </button>
            {lastReminderAt && (
              <span className="text-[11px] text-navy/50">
                Yaad dilaya — {relativeShort(lastReminderAt)}
              </span>
            )}
          </div>
        </div>
      </div>
      {passportOpen && (
        <CreditPassportSheet
          customer={customer}
          shopName={shopName}
          onClose={() => setPassportOpen(false)}
        />
      )}
    </li>
  );
}


function relativeShort(iso: string) {
  const diffMin = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (diffMin < 1) return "abhi";
  if (diffMin < 60) return `${diffMin} min pehle`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h} ghante pehle`;
  const d = Math.floor(h / 24);
  if (d === 1) return "kal";
  return `${d} din pehle`;
}

function CreditPassportSheet({
  customer, shopName, onClose,
}: { customer: Customer; shopName: string; onClose: () => void }) {
  const [loading, setLoading] = useState(true);
  const [entries, setEntries] = useState<any[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from("ledger_entries")
        .select("type,amount,created_at")
        .eq("customer_id", customer.id)
        .order("created_at", { ascending: true });
      if (!cancelled) {
        setEntries((data ?? []) as any[]);
        setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [customer.id]);

  const totalUdhaar = entries.filter((e) => e.type === "udhaar").reduce((s, e) => s + Number(e.amount || 0), 0);
  const udhaarCount = entries.filter((e) => e.type === "udhaar").length;
  const totalPaid = entries.filter((e) => e.type === "payment").reduce((s, e) => s + Number(e.amount || 0), 0);
  const paidCount = entries.filter((e) => e.type === "payment").length;
  const balance = Number(customer.balance) || 0;
  const daysPending = daysSince(customer.oldest_unpaid_date);
  const firstDate = entries[0]?.created_at ?? (customer as any).created_at ?? null;

  let verdict = "Naya khaata — record ban raha hai ⚪";
  if (paidCount >= 2 && totalUdhaar > 0) {
    const ratio = totalPaid / totalUdhaar;
    if (ratio >= 0.8) verdict = "Bharosemand customer 🟢";
    else if (ratio >= 0.4) verdict = "Theek-thaak record 🟡";
    else verdict = "Dhyaan rakhna 🔴";
  }

  const dateStr = firstDate ? istDate(firstDate) : "—";
  const lines = [
    `📋 Credit Passport`,
    `${customer.name} — ${shopName}`,
    `Customer since: ${dateStr}`,
    `Total udhaar liya: ${formatINR(totalUdhaar)} (${udhaarCount} baar)`,
    `Total wapas kiya: ${formatINR(totalPaid)} (${paidCount} baar)`,
    balance > 0
      ? `Abhi baaki: ${formatINR(balance)} (${daysPending} din se)`
      : `Abhi baaki: ${formatINR(0)}`,
    ``,
    verdict,
  ];
  const text = lines.join("\n");

  function share() {
    const phone = normalizePhone(customer.phone);
    if (!phone) {
      toast.error("Phone number nahi mila");
      return;
    }
    const msg = `Namaste ${customer.name} ji 🙏 ${shopName} se — aapka hisaab:\n\n${text}`;
    const win = window.open(waLink(phone, msg), "_blank", "noopener,noreferrer");
    if (!win) toast.error("Popup block ho gaya — browser mein wa.me allow karo");
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Copy ho gaya 📋");
    } catch {
      toast.error("Copy nahi ho paya");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-t-3xl bg-white p-5 pb-8 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <p className="text-[13px] font-semibold uppercase tracking-wide text-navy/60">Credit Passport 📋</p>
          <button onClick={onClose} className="rounded-full p-1 text-navy/60 hover:bg-navy/5"><X size={18} /></button>
        </div>
        {loading ? (
          <p className="py-6 text-center text-sm text-navy/50">Ek pal…</p>
        ) : (
          <>
            <div className="rounded-2xl border-2 border-navy bg-navy/5 p-4">
              <p className="text-[16px] font-bold text-navy">{customer.name}</p>
              <p className="text-[12px] text-navy/60">{shopName}</p>
              <div className="mt-3 space-y-1.5 text-[13px] text-navy">
                <p>Customer since: <span className="font-semibold">{dateStr}</span></p>
                <p>Total udhaar liya: <span className="font-semibold">{formatINR(totalUdhaar)}</span> ({udhaarCount} baar)</p>
                <p>Total wapas kiya: <span className="font-semibold">{formatINR(totalPaid)}</span> ({paidCount} baar)</p>
                <p>
                  Abhi baaki: <span className="font-semibold text-udhaar">{formatINR(balance)}</span>
                  {balance > 0 ? ` (${daysPending} din se)` : ""}
                </p>
              </div>
              <p className="mt-3 rounded-xl bg-white px-3 py-2 text-center text-[14px] font-semibold text-navy">{verdict}</p>
            </div>
            <div className="mt-4 flex gap-2">
              <button
                onClick={share}
                className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#25D366] px-3 text-[14px] font-semibold text-white shadow-sm active:scale-95"
              >
                WhatsApp par bhejo →
              </button>
              <button
                onClick={copy}
                className="flex h-11 items-center justify-center gap-1.5 rounded-full border border-navy/20 bg-white px-4 text-[14px] font-semibold text-navy active:scale-95"
              >
                Copy karo 📋
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}



function EntryRow({ e, customers }: { e: LedgerEntry; customers: Customer[] }) {
  const badge = badgeFor(e);
  const custName = e.customer_id
    ? customers.find((c) => c.id === e.customer_id)?.name ?? "Customer"
    : "Walk-in";
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span
        className={cn(
          "mt-0.5 inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white",
          badge.bg
        )}
      >
        {badge.label}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-semibold text-navy">{custName}</p>
        {e.items && (
          <p className="truncate text-[12.5px] text-navy/60">{e.items}</p>
        )}
      </div>
      <div className="shrink-0 text-right">
        <p className={cn("text-[14.5px] font-bold", badge.text)}>
          {formatINR(Number(e.amount))}
        </p>
        <p className="text-[11px] text-navy/50">{relativeShort(e.created_at)}</p>
      </div>
    </li>
  );
}

function badgeFor(e: LedgerEntry) {
  if (e.payment_mode === "upi") {
    return { label: "⚡ UPI", bg: "bg-upi", text: "text-upi" };
  }
  if (e.type === "sale" || e.type === "counter_sales") {
    return { label: "SALE", bg: "bg-sale", text: "text-sale" };
  }
  if (e.type === "udhaar") {
    return { label: "UDHAAR", bg: "bg-udhaar", text: "text-udhaar" };
  }
  return { label: "PAYMENT", bg: "bg-payment", text: "text-payment" };
}

function OlderEntriesGrouped({
  entries, customers,
}: { entries: LedgerEntry[]; customers: Customer[] }) {
  const groups = useMemo(() => {
    const map = new Map<string, LedgerEntry[]>();
    for (const e of entries) {
      const d = istDate(e.created_at);
      if (!map.has(d)) map.set(d, []);
      map.get(d)!.push(e);
    }
    return Array.from(map.entries());
  }, [entries]);
  return (
    <div className="border-t border-black/5">
      {groups.map(([date, list]) => (
        <div key={date}>
          <p className="bg-navy/5 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wide text-navy/60">
            {dateSeparatorLabel(date)}
          </p>
          <ul className="divide-y divide-black/5">
            {list.map((e) => (
              <EntryRow key={e.id} e={e} customers={customers} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/* ─── SHEETS ────────────────────────────────────────────── */

function Sheet({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center">
      <button
        aria-label="Close"
        onClick={onClose}
        className="absolute inset-0 bg-black/40"
      />
      <div className="relative z-10 max-h-[85dvh] w-full max-w-[480px] overflow-y-auto rounded-t-3xl bg-white shadow-2xl">
        <button
          onClick={onClose}
          className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full text-navy/50 hover:bg-navy/5"
          aria-label="Close"
        >
          <X size={20} />
        </button>
        {children}
      </div>
    </div>
  );
}

function SheetHandle() {
  return (
    <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-navy/15" />
  );
}

function SheetOption({
  icon, title, subtitle, onClick,
}: { icon: React.ReactNode; title: string; subtitle: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border border-black/5 bg-white p-3 text-left hover:bg-navy/5"
    >
      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-saffron/15 text-saffron">
        {icon}
      </div>
      <div>
        <p className="text-[15px] font-semibold text-navy">{title}</p>
        <p className="text-[12.5px] text-navy/55">{subtitle}</p>
      </div>
    </button>
  );
}

function Field({
  label, children, hint,
}: { label: string; children: React.ReactNode; hint?: string | undefined }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-semibold uppercase tracking-wide text-navy/60">
        {label}
      </span>
      {children}
      {hint && <span className="mt-1 block text-[12px] text-overdue">{hint}</span>}
    </label>
  );
}

const inputCls =
  "h-11 w-full rounded-xl border border-input bg-white px-3 text-[15px] text-navy outline-none focus:border-saffron focus:ring-2 focus:ring-saffron/30";

function AddCustomerForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [amount, setAmount] = useState("");
  const [days, setDays] = useState("");
  const [errs, setErrs] = useState<{ name?: string; phone?: string }>({});
  const [busy, setBusy] = useState(false);

  const mutation = useMutation({
    mutationFn: async () => {
      const errors: typeof errs = {};
      if (!name.trim()) errors.name = "Naam bharo";
      const p = normalizePhone(phone);
      if (!p) errors.phone = "10 digit ka sahi number daalo — isi par WhatsApp yaad jayega";
      if (Object.keys(errors).length) { setErrs(errors); throw new Error("validation"); }
      // duplicate
      const { data: dup } = await supabase
        .from("customers").select("name").eq("phone", p!).maybeSingle();
      if (dup) { setErrs({ phone: `Ye number pehle se ${dup.name} ke naam par hai` }); throw new Error("dup"); }
      const amt = amount.trim() ? Number(amount) : 0;
      const nDays = days.trim() ? Number(days) : 0;
      const backdated = amt > 0 && nDays > 0 ? daysAgoIST(nDays) : null;
      const { data: cust, error } = await supabase.from("customers").insert({
        name: name.trim(),
        phone: p!,
        balance: amt,
        oldest_unpaid_date: backdated,
      }).select().single();
      if (error) throw error;
      if (amt > 0) {
        await supabase.from("ledger_entries").insert({
          type: "udhaar",
          customer_id: cust.id,
          amount: amt,
          payment_mode: "pending",
          created_at: backdated
            ? new Date(backdated + "T12:00:00").toISOString()
            : new Date().toISOString(),
        });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["customers"] });
      qc.invalidateQueries({ queryKey: ["ledger", "recent"] });
      toast.success("Customer jud gaya ✅");
      onDone();
    },
    onError: (err: Error) => {
      if (err.message !== "validation" && err.message !== "dup") {
        toast.error("Save nahi ho paya");
      }
    },
    onSettled: () => setBusy(false),
  });

  return (
    <div className="space-y-3 p-4 pb-6">
      <SheetHandle />
      <h3 className="mb-2 text-[16px] font-bold text-navy">Customer jodo</h3>
      <Field label="Naam*" hint={errs.name}>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Sharma ji" />
      </Field>
      <Field label="Phone*" hint={errs.phone}>
        <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
      </Field>
      <Field label="Udhaar amount (optional)">
        <input className={inputCls} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ""))} placeholder="2300" />
      </Field>
      <Field label="Kitne din se? (optional)">
        <input className={inputCls} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/[^\d]/g, ""))} placeholder="15" />
      </Field>
      <button
        disabled={busy}
        onClick={() => { setBusy(true); setErrs({}); mutation.mutate(); }}
        className="mt-2 h-12 w-full rounded-xl bg-saffron text-[15px] font-semibold text-white shadow disabled:opacity-70"
      >
        {busy ? "Save ho raha..." : "Save karo"}
      </button>
    </div>
  );
}

function AddItemForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [hindi, setHindi] = useState("");
  const [stock, setStock] = useState("");
  const [unit, setUnit] = useState<"kg" | "packet" | "piece" | "litre">("kg");
  const [price, setPrice] = useState("");
  const [priceFloor, setPriceFloor] = useState("");
  const [minStock, setMinStock] = useState("");
  const [errs, setErrs] = useState<{ name?: string; stock?: string; price_floor?: string }>({});
  const [busy, setBusy] = useState(false);

  const mutation = useMutation({
    mutationFn: async () => {
      const errors: typeof errs = {};
      if (!name.trim()) errors.name = "Naam bharo";
      const s = Number(stock);
      if (!Number.isFinite(s) || s < 0) errors.stock = "Stock number daalo";
      const pr = price.trim() ? Number(price) : null;
      const pf = priceFloor.trim() ? Number(priceFloor) : null;
      if (pf != null && (!Number.isFinite(pf) || pf < 0)) errors.price_floor = "Sahi number daalo";
      if (pf != null && pr != null && pf > pr) errors.price_floor = "Floor price se zyada nahi ho sakta";
      if (Object.keys(errors).length) { setErrs(errors); throw new Error("validation"); }
      const ms = minStock.trim() ? Number(minStock) : Math.ceil(s * 0.2);
      const { error } = await supabase.from("products").insert({
        name: name.trim(),
        name_hindi: hindi.trim() || null,
        stock: s,
        unit,
        price: pr,
        price_floor: pf,
        min_stock: ms,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["products"] });
      toast.success("Item jud gaya ✅");
      onDone();
    },
    onError: (err: Error) => {
      if (err.message !== "validation") toast.error("Save nahi ho paya");
    },
    onSettled: () => setBusy(false),
  });

  return (
    <div className="space-y-3 p-4 pb-6">
      <SheetHandle />
      <h3 className="mb-2 text-[16px] font-bold text-navy">Item jodo</h3>
      <Field label="Naam*" hint={errs.name}>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="atta" />
      </Field>
      <Field label="Hindi naam (optional)">
        <input className={inputCls} value={hindi} onChange={(e) => setHindi(e.target.value)} placeholder="आटा" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Stock*" hint={errs.stock}>
          <input className={inputCls} inputMode="decimal" value={stock} onChange={(e) => setStock(e.target.value.replace(/[^\d.]/g, ""))} placeholder="25" />
        </Field>
        <Field label="Unit*">
          <select className={inputCls} value={unit} onChange={(e) => setUnit(e.target.value as typeof unit)}>
            <option value="kg">kg</option>
            <option value="packet">packet</option>
            <option value="piece">piece</option>
            <option value="litre">litre</option>
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Price (₹)">
          <input className={inputCls} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))} placeholder="40" />
        </Field>
        <Field label="Min stock">
          <input className={inputCls} inputMode="decimal" value={minStock} onChange={(e) => setMinStock(e.target.value.replace(/[^\d.]/g, ""))} placeholder="default 20%" />
        </Field>
      </div>
      <Field label="Kam se kam rate (₹)" hint={errs.price_floor}>
        <input className={inputCls} inputMode="decimal" value={priceFloor} onChange={(e) => setPriceFloor(e.target.value.replace(/[^\d.]/g, ""))} placeholder="isse neeche Kaptaan kabhi deal nahi karega" />
      </Field>
      <button
        disabled={busy}
        onClick={() => { setBusy(true); setErrs({}); mutation.mutate(); }}
        className="mt-2 h-12 w-full rounded-xl bg-saffron text-[15px] font-semibold text-white shadow disabled:opacity-70"
      >
        {busy ? "Save ho raha..." : "Save karo"}
      </button>
    </div>
  );
}

function SettingsForm({
  profile, onDone,
}: { profile: ReturnType<typeof useProfile>["data"] | null; onDone: () => void }) {
  const qc = useQueryClient();
  const routeCtx = useRouteContext({ from: "/_authenticated" });
  const userId = routeCtx?.user?.id ?? null;
  const [voiceOn, setVoiceOn] = useVoiceEnabled(userId);
  const [shopName, setShopName] = useState(profile?.shop_name ?? "");
  const [ownerName, setOwnerName] = useState(profile?.owner_name ?? "");
  const [phone, setPhone] = useState(profile?.phone ?? "");
  const [upi, setUpi] = useState(profile?.upi_id ?? "");
  const [threshold, setThreshold] = useState(String(profile?.approval_threshold ?? 1000));
  const [errs, setErrs] = useState<{ phone?: string; upi?: string }>({});
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true); setErrs({});
    try {
      const errors: typeof errs = {};
      let normPhone: string | null = null;
      if (phone.trim()) {
        normPhone = normalizePhone(phone);
        if (!normPhone) errors.phone = "10 digit ka sahi number daalo";
      }
      if (upi.trim() && !isValidUPI(upi.trim())) errors.upi = "Ye UPI ID sahi nahi lag rahi";
      if (Object.keys(errors).length) { setErrs(errors); setBusy(false); return; }
      const { error } = await supabase.from("profiles").update({
        shop_name: shopName.trim() || null,
        owner_name: ownerName.trim() || null,
        phone: normPhone,
        upi_id: upi.trim() || null,
        approval_threshold: Number(threshold) || 1000,
      }).eq("id", profile!.id);
      if (error) { toast.error("Save nahi ho paya"); return; }
      qc.invalidateQueries({ queryKey: ["profile"] });
      toast.success("Save ho gaya ✅");
      onDone();
    } finally { setBusy(false); }
  }

  return (
    <div className="space-y-3 p-4 pb-6">
      <SheetHandle />
      <h3 className="mb-2 text-[16px] font-bold text-navy">Settings</h3>
      <Field label="Dukaan ka naam">
        <input className={inputCls} value={shopName} onChange={(e) => setShopName(e.target.value)} />
      </Field>
      <Field label="Aapka naam">
        <input className={inputCls} value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
      </Field>
      <Field label="Phone" hint={errs.phone}>
        <input className={inputCls} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" />
      </Field>
      <Field label="UPI ID" hint={errs.upi}>
        <input className={inputCls} value={upi} onChange={(e) => setUpi(e.target.value)} placeholder="naam@okhdfcbank" />
      </Field>
      <Field label="Approval threshold (₹)">
        <input className={inputCls} inputMode="numeric" value={threshold} onChange={(e) => setThreshold(e.target.value.replace(/[^\d]/g, ""))} />
      </Field>
      <div className="flex items-center justify-between rounded-xl border border-navy/10 bg-white px-3 py-3">
        <div className="flex items-center gap-2">
          {voiceOn ? <Volume2 size={18} className="text-saffron" /> : <VolumeX size={18} className="text-navy/40" />}
          <div>
            <div className="text-[14px] font-semibold text-navy">Kaptaan ki awaaz 🔊</div>
            <div className="text-[11px] text-navy/50">Naye messages sunayi denge</div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setVoiceOn(!voiceOn)}
          aria-label="Kaptaan ki awaaz toggle"
          aria-pressed={voiceOn}
          className={cn(
            "relative h-7 w-12 rounded-full transition-colors",
            voiceOn ? "bg-saffron" : "bg-navy/20",
          )}
        >
          <span
            className={cn(
              "absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all",
              voiceOn ? "left-[22px]" : "left-0.5",
            )}
          />
        </button>
      </div>
      <button
        disabled={busy}
        onClick={save}
        className="mt-2 h-12 w-full rounded-xl bg-saffron text-[15px] font-semibold text-white shadow disabled:opacity-70"
      >
        {busy ? "Save ho raha..." : "Save karo"}
      </button>
    </div>
  );
}
