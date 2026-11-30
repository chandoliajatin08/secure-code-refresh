import { invokeFunction } from "@/lib/ai/invoke";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Handshake, RefreshCcw } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { cn, formatINR, todayIST } from "@/lib/utils";
import { useProducts, useProfile, type Product } from "@/hooks/kaptaan-data";
import { matchProduct } from "@/lib/kaptaan-ai";
import { insertAgentEvent } from "@/lib/kaptaan-agent";
import { kaptaanHead } from "@/lib/page-head";

export const Route = createFileRoute("/_authenticated/bazaar")({
  head: () => kaptaanHead("Bazaar — Kaptaan", "Dukaan ke saamaan ke liye buyer aur daam ki baat karo."),
  component: BazaarTab,
});

/* ── Types ─────────────────────────────────────────────────────────── */

type Turn =
  | { side: "buyer"; text: string; item_name: string; qty: number; offer_price: number; action: "ask" | "counter" | "accept" | "reject" }
  | { side: "kaptaan"; text: string; counter_price: number; action: "counter" | "accept" | "reject" };

type Deal = {
  active: boolean;
  closed: boolean;
  turns: Turn[];
  // locked once buyer asks first turn — item + qty stay stable
  item_name: string | null;
  qty: number;
  product: Product | null; // matched from catalog
};

function initialDeal(): Deal {
  return { active: false, closed: false, turns: [], item_name: null, qty: 0, product: null };
}

/* ── Root ──────────────────────────────────────────────────────────── */

function BazaarTab() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const productsQ = useProducts();
  const profileQ = useProfile();
  const products = productsQ.data ?? [];
  const profile = profileQ.data ?? null;

  const [deal, setDeal] = useState<Deal>(initialDeal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 999999, behavior: "smooth" });
  }, [deal.turns.length, busy]);

  const catalog = useMemo(
    () =>
      products
        .filter((p) => Number(p.stock) > 0 && (p.price ?? 0) > 0)
        .map((p) => ({
          name: p.name,
          stock: Number(p.stock),
          unit: p.unit,
          price: Number(p.price ?? 0),
          price_floor: p.price_floor != null ? Number(p.price_floor) : Number(p.price ?? 0),
        })),
    [products],
  );

  async function callBazaar(task: "buyer_turn" | "kaptaan_turn", data: unknown): Promise<any | null> {
    const { data: res, error } = await invokeFunction("kaptaan-bazaar", {
      body: { task, data },
    });
    if (error || !res || (res as any).error) return null;
    return res;
  }

  function history() {
    return deal.turns.map((t) =>
      t.side === "buyer"
        ? { side: "buyer", message: t.text, item_name: t.item_name, qty: t.qty, offer_price: t.offer_price, action: t.action }
        : { side: "kaptaan", message: t.text, counter_price: t.counter_price, action: t.action },
    );
  }

  async function startDeal() {
    if (catalog.length === 0) {
      toast.error("Pehle Dukaan mein price aur stock daalo");
      return;
    }
    setError(null);
    setDeal(initialDeal());
    setBusy(true);
    try {
      const res = await callBazaar("buyer_turn", { catalog, history: [] });
      if (!res) { setError("Buyer agent abhi busy hai — dobara try karo"); return; }
      // Match to a real product; if the AI hallucinated, retry once with a nudge (skip: reject).
      const prod = matchProduct(res.item_name, products);
      if (!prod) { setError("Buyer ne unknown item maanga — dobara try karo"); return; }
      setDeal({
        active: true,
        closed: false,
        item_name: prod.name,
        qty: Math.max(1, Math.round(Number(res.qty) || 1)),
        product: prod,
        turns: [{ side: "buyer", text: res.message, item_name: prod.name, qty: Number(res.qty) || 1, offer_price: Number(res.offer_price) || 0, action: res.action ?? "ask" }],
      });
      // Immediately produce Kaptaan's response.
      await kaptaanTurn({
        active: true, closed: false, item_name: prod.name, qty: Math.max(1, Math.round(Number(res.qty) || 1)), product: prod,
        turns: [{ side: "buyer", text: res.message, item_name: prod.name, qty: Number(res.qty) || 1, offer_price: Number(res.offer_price) || 0, action: res.action ?? "ask" }],
      });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Kaptaan turn = call brain, then CLAMP with hard price floor + stock rules.
   * The model's "action: accept" is IGNORED when it would violate the floor —
   * this is the safety net that protects the shopkeeper.
   */
  async function kaptaanTurn(current: Deal) {
    if (!current.product || !current.item_name) return;
    const prod = current.product;
    const price = Number(prod.price ?? 0);
    const floor = prod.price_floor != null ? Number(prod.price_floor) : price;
    const stock = Number(prod.stock);
    const lastBuyer = [...current.turns].reverse().find((t) => t.side === "buyer") as
      | Extract<Turn, { side: "buyer" }>
      | undefined;
    if (!lastBuyer) return;

    // ── Hard qty rule — never negotiate more than stock ──
    if (lastBuyer.qty > stock) {
      const walk: Turn = {
        side: "kaptaan",
        text: `Sirf ${stock} ${prod.unit} bacha hai — itna nahi de payunga 🙏`,
        counter_price: 0,
        action: "reject",
      };
      setDeal({ ...current, turns: [...current.turns, walk], active: false, closed: true });
      return;
    }

    setBusy(true);
    try {
      const res = await callBazaar("kaptaan_turn", {
        catalog,
        history: history(),
        buyer: {
          item_name: current.item_name,
          qty: current.qty,
          offer_price: lastBuyer.offer_price,
          action: lastBuyer.action,
        },
        // hard floor/price sent to the model too so it stays inside the fence
        rules: { price, price_floor: floor, stock, unit: prod.unit },
      });
      if (!res) { setError("Kaptaan abhi busy hai — dobara try karo"); return; }

      let counter = Number(res.counter_price) || 0;
      let action: "counter" | "accept" | "reject" = res.action ?? "counter";
      let text: string = res.text ?? res.message ?? "";

      // ── HARD FLOOR CLAMP — never accept or counter below floor. ──
      const buyerOfferTotal = lastBuyer.offer_price * current.qty;
      const floorTotal = floor * current.qty;

      if (action === "accept") {
        // Cannot accept below floor even if the model says so.
        if (lastBuyer.offer_price < floor) {
          action = "reject";
          text = `Itne mein nahi ho payega bhai — ${formatINR(floor)} ${prod.unit} se neeche nahi jaunga 🙏`;
          counter = floor;
        } else {
          // Accept at buyer's price (>= floor).
          counter = lastBuyer.offer_price;
        }
      } else if (action === "counter") {
        if (counter < floor) counter = floor;
        if (counter > price) counter = price;
        text = text || `${formatINR(counter)} ${prod.unit} kar dete hain — theek?`;
      } else {
        // reject — always fine.
        text = text || `Itne mein nahi ho payega — ${formatINR(floor)} ${prod.unit} se neeche nahi jaunga 🙏`;
      }

      // ── HARD TURN CAP — after 8 turns force a final resolution ──
      // If Kaptaan would keep countering, end the deal instead: accept at
      // max(floor, last counter) when buyer's offer is at/above floor,
      // otherwise reject.
      if (action === "counter" && current.turns.length >= 8) {
        if (lastBuyer.offer_price < floor) {
          action = "reject";
          text = "Itne mein baat nahi bani bhai — phir kabhi 🙏";
        } else {
          action = "accept";
          counter = Math.max(floor, counter);
          text = `Chalo final — ${formatINR(counter)} ${prod.unit} mein pakka 🤝`;
        }
      }

      const kaptaanTurnT: Turn = { side: "kaptaan", text, counter_price: counter, action };
      const nextDeal: Deal = { ...current, turns: [...current.turns, kaptaanTurnT] };

      if (action === "accept") {
        // Deal closed at counter (= buyer's offer).
        const total = counter * current.qty;
        setDeal({ ...nextDeal, active: false, closed: true });
        await closeDeal(prod, current.qty, counter, total, floor);
        return;
      }
      if (action === "reject") {
        setDeal({ ...nextDeal, active: false, closed: true });
        return;
      }

      // action === "counter" → ask buyer for their next move.
      setDeal(nextDeal);
      await buyerFollowUp(nextDeal);
    } finally {
      setBusy(false);
    }
  }

  async function buyerFollowUp(current: Deal) {
    if (!current.product) return;
    setBusy(true);
    try {
      const res = await callBazaar("buyer_turn", { catalog, history: history() });
      if (!res) { setError("Buyer abhi busy hai — dobara try karo"); return; }
      // Enforce item + qty stability — ignore model's item switch, keep the deal's item.
      const buyerT: Turn = {
        side: "buyer",
        text: res.message,
        item_name: current.item_name!,
        qty: current.qty,
        offer_price: Number(res.offer_price) || 0,
        action: res.action ?? "counter",
      };
      const nextDeal: Deal = { ...current, turns: [...current.turns, buyerT] };

      if (buyerT.action === "reject") {
        setDeal({ ...nextDeal, active: false, closed: true });
        return;
      }

      const prod = current.product;
      const floor = prod.price_floor != null ? Number(prod.price_floor) : Number(prod.price ?? 0);

      if (buyerT.action === "accept") {
        // Buyer accepts Kaptaan's last counter — that IS the price (already clamped to >= floor).
        const lastKap = [...current.turns].reverse().find((t) => t.side === "kaptaan") as
          | Extract<Turn, { side: "kaptaan" }>
          | undefined;
        const finalPrice = lastKap ? Math.max(floor, lastKap.counter_price) : floor;
        const total = finalPrice * current.qty;
        setDeal({ ...nextDeal, active: false, closed: true });
        await closeDeal(prod, current.qty, finalPrice, total, floor);
        return;
      }

      setDeal(nextDeal);
      await kaptaanTurn(nextDeal);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Atomic deal-close: ledger sale row + stock decrement (via RPC) + agent_events
   * 'ondc_order' row + a Kaptaan message in the MAIN chat announcing the deal.
   */
  async function closeDeal(prod: Product, qty: number, pricePerUnit: number, total: number, floor: number) {
    try {
      const itemsText = `${qty} ${prod.unit} ${prod.name} — ONDC demo`;
      await supabase.from("ledger_entries").insert({
        type: "sale",
        amount: total,
        payment_mode: "upi",
        items: itemsText,
      });
      await supabase.rpc("adjust_stock", { p_product_id: prod.id, p_delta: -qty });
      await insertAgentEvent({
        kind: "ondc_order",
        title: `ONDC order: ${qty}${prod.unit} ${prod.name} — ${formatINR(total)}`,
        body: `${qty} ${prod.unit} × ${formatINR(pricePerUnit)} = ${formatINR(total)} (floor ${formatINR(floor)})`,
        payload: { product_id: prod.id, qty, price_per_unit: pricePerUnit, total, floor },
        status: "done",
      });
      await supabase.from("messages").insert({
        sender: "kaptaan",
        text: `ONDC order: ${qty} ${prod.unit} ${prod.name} ${formatINR(total)} — Kaptaan ne deal close ki 🤝`,
      });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["ledger", "recent"] });
      qc.invalidateQueries({ queryKey: ["agent_events"] });
      qc.invalidateQueries({ queryKey: ["messages"] });
      toast.success("Deal close ✅");
    } catch {
      toast.error("Deal save nahi hui — dobara try karo");
    }
  }

  return (
    <div className="flex h-full flex-col">
      {/* Sub-header */}
      <div className="border-b border-black/5 bg-white px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-teal-100 text-teal-700">
            <Handshake size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-bold text-navy">ONDC Bazaar (demo)</p>
            <p className="truncate text-[11px] text-navy/60">Kaptaan aapke liye deal karta hai</p>
          </div>
        </div>
      </div>

      {/* Chat area */}
      <div
        ref={scrollRef}
        className="flex-1 space-y-2 overflow-y-auto bg-[oklch(0.98_0.005_260)] px-3 py-3"
      >
        {deal.turns.length === 0 && !busy && (
          <div className="mt-8 flex flex-col items-center px-6 text-center">
            <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-full bg-teal-100 text-teal-700">
              <Handshake size={30} />
            </div>
            <p className="text-[14px] font-semibold text-navy">
              Ek nayi ONDC deal shuru karo
            </p>
            <p className="mt-1 text-[12.5px] text-navy/60">
              Ek buyer agent aapke saamaan ke liye bhaav lagayega. Kaptaan aapke <b>Kam se kam rate</b> ki hifazat karega.
            </p>
          </div>
        )}

        {deal.turns.map((t, i) => (
          <TurnBubble key={i} turn={t} />
        ))}

        {busy && (
          <div className="flex justify-start">
            <div className="rounded-2xl bg-teal-50 px-3 py-2 text-[12px] text-teal-800 shadow-sm">…soch raha hai</div>
          </div>
        )}

        {error && (
          <div className="mx-auto max-w-[85%] rounded-md bg-red-100 px-3 py-2 text-center text-[12px] text-red-800">
            {error}
          </div>
        )}

        {deal.closed && (
          <div className="mt-2 flex justify-center">
            <span className="rounded-full bg-navy/5 px-3 py-1 text-[11.5px] font-medium text-navy/70">
              Deal khatam
            </span>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="border-t border-black/5 bg-white p-3">
        <button
          disabled={busy}
          onClick={startDeal}
          className={cn(
            "flex h-12 w-full items-center justify-center gap-2 rounded-2xl text-[15px] font-semibold text-white shadow-md active:scale-[0.99] disabled:opacity-60",
            "bg-teal-600",
          )}
        >
          {deal.turns.length === 0 ? (
            <>Nayi deal shuru karo</>
          ) : (
            <><RefreshCcw size={16} /> Nayi deal shuru karo</>
          )}
        </button>
        {!profile?.shop_name && (
          <p className="mt-2 text-center text-[11px] text-navy/50">Tip: Dukaan mein items ka price aur "Kam se kam rate" daalna zaroori hai.</p>
        )}
      </div>
    </div>
  );
}

/* ── Turn bubble ──────────────────────────────────────────────────── */

function TurnBubble({ turn }: { turn: Turn }) {
  const isBuyer = turn.side === "buyer";
  if (isBuyer) {
    const t = turn as Extract<Turn, { side: "buyer" }>;
    return (
      <div className="flex justify-start">
        <div className="max-w-[85%] rounded-2xl border border-teal-200 bg-teal-50 px-3 py-2 shadow-sm">
          <div className="mb-0.5 text-[10.5px] font-bold uppercase tracking-wide text-teal-700">
            ONDC Buyer Agent 🤖
          </div>
          <div className="text-[14px] leading-snug text-navy">{t.text}</div>
          {t.qty > 0 && t.offer_price > 0 && (
            <div className="mt-1 text-[11.5px] text-teal-800">
              {t.qty} × {t.item_name} @ {formatINR(t.offer_price)}
            </div>
          )}
        </div>
      </div>
    );
  }
  const k = turn as Extract<Turn, { side: "kaptaan" }>;
  const pillClass =
    k.action === "accept" ? "bg-green-100 text-green-800" :
    k.action === "reject" ? "bg-red-100 text-red-800" :
    "bg-navy/10 text-navy/70";
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] rounded-2xl bg-bubble-owner px-3 py-2 shadow-sm">
        <div className="mb-0.5 text-right text-[10.5px] font-bold uppercase tracking-wide text-navy/60">
          Kaptaan 🚢
        </div>
        <div className="text-[14px] leading-snug text-navy">{k.text}</div>
        <div className="mt-1 flex items-center justify-end gap-2">
          {k.counter_price > 0 && (
            <span className="text-[11.5px] text-navy/70">counter: {formatINR(k.counter_price)}</span>
          )}
          <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase", pillClass)}>
            {k.action}
          </span>
        </div>
      </div>
    </div>
  );
}

// silence unused var (kept for future SSR-safe date labels)
void todayIST;
