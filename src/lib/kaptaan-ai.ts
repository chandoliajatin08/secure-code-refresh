import { invokeFunction } from "@/lib/ai/invoke";
import { supabase } from "@/integrations/supabase/client";
import { formatINR, normalizePhone, todayIST } from "@/lib/utils";
import type { Customer, Product } from "@/hooks/kaptaan-data";

export type ParsedItem = {
  name: string;
  qty: number | null;
  unit: "kg" | "packet" | "piece" | "litre" | null;
};

export type ParsedIntent = {
  intent:
    | "sale_cash"
    | "sale_upi"
    | "udhaar"
    | "payment_received"
    | "stock_in"
    | "stock_query"
    | "business_query"
    | "other";
  customer_name: string | null;
  amount: number | null;
  items: ParsedItem[];
  reply: string;
  raw_text?: string | undefined; // original owner text (for payment-mode hints)
};

export type NeedPhonePayload = {
  kind: "need_phone";
  name: string;
  amount: number;
  items: ParsedItem[];
  raw_text?: string | undefined;
};

export const CONFIRM_TAG = "⟪CONFIRM⟫";
export const NEED_PHONE_TAG = "⟪NEED_PHONE⟫";
export const INVOICE_TAG = "⟪INVOICE⟫";
// Onboarding pending-state tags — carry structured payload so we never regex-parse
// the previous kaptaan bubble text (which broke silently on any wording change).
export const ONB_DAYS_TAG = "⟪ONB_DAYS⟫";
export const ONB_MINSTOCK_TAG = "⟪ONB_MINSTOCK⟫";

export type OnbDaysPayload = {
  kind: "onb_days";
  name: string;
  phone: string;
  amount: number;
};
export type OnbMinStockPayload = {
  kind: "onb_minstock";
  product_id: string;
  product_name: string;
  stock: number;
  unit: string;
};

export function encodeOnbDays(p: OnbDaysPayload): string {
  return `${ONB_DAYS_TAG}${JSON.stringify(p)}`;
}
export function decodeOnbDays(text: string): OnbDaysPayload | null {
  if (!text.startsWith(ONB_DAYS_TAG)) return null;
  try { return JSON.parse(text.slice(ONB_DAYS_TAG.length)) as OnbDaysPayload; } catch { return null; }
}
export function encodeOnbMinStock(p: OnbMinStockPayload): string {
  return `${ONB_MINSTOCK_TAG}${JSON.stringify(p)}`;
}
export function decodeOnbMinStock(text: string): OnbMinStockPayload | null {
  if (!text.startsWith(ONB_MINSTOCK_TAG)) return null;
  try { return JSON.parse(text.slice(ONB_MINSTOCK_TAG.length)) as OnbMinStockPayload; } catch { return null; }
}

export type InvoicePayload = {
  kind: "invoice";
  intent: "sale_cash" | "sale_upi" | "udhaar";
  shop_name: string;
  date: string;
  items: ParsedItem[];
  amount: number;
  customer_name?: string | null;
  new_balance?: number | null;
  upi_id?: string | null;
};

export function encodeInvoice(p: InvoicePayload): string {
  return `${INVOICE_TAG}${JSON.stringify(p)}`;
}
export function decodeInvoice(text: string): InvoicePayload | null {
  if (!text.startsWith(INVOICE_TAG)) return null;
  try {
    return JSON.parse(text.slice(INVOICE_TAG.length)) as InvoicePayload;
  } catch {
    return null;
  }
}

export function encodeConfirm(p: ParsedIntent): string {
  return `${CONFIRM_TAG}${JSON.stringify(p)}`;
}
export function decodeConfirm(text: string): ParsedIntent | null {
  if (!text.startsWith(CONFIRM_TAG)) return null;
  try {
    return JSON.parse(text.slice(CONFIRM_TAG.length)) as ParsedIntent;
  } catch {
    return null;
  }
}
export function encodeNeedPhone(p: NeedPhonePayload): string {
  return `${NEED_PHONE_TAG}${JSON.stringify(p)}`;
}
export function decodeNeedPhone(text: string): NeedPhonePayload | null {
  if (!text.startsWith(NEED_PHONE_TAG)) return null;
  try {
    return JSON.parse(text.slice(NEED_PHONE_TAG.length)) as NeedPhonePayload;
  } catch {
    return null;
  }
}

/** Ask the Kaptaan brain edge function to parse a text. */
export async function callBrain(
  text: string,
  ctx: { customerNames: string[]; productNames: string[]; history?: { sender: string; text: string }[] },
): Promise<ParsedIntent | { error: true }> {
  const { data, error } = await invokeFunction("process-message", {
    body: { text, context: ctx },
  });
  if (error || !data || (data as any).error) return { error: true };
  return { ...(data as ParsedIntent), raw_text: text };
}

// ─── Fuzzy matching helpers ───────────────────────────────

const HONORIFICS = /\s+(ji|bhai|sahab|saheb|bhaiya|bhaiyya|didi|dada)\s*$/i;

export function nameKey(s: string): string {
  return s.toLowerCase().normalize().replace(HONORIFICS, "").replace(/[^a-z0-9]+/g, "").trim();
}

export function matchCustomer(name: string, customers: Customer[]): Customer | null {
  const key = nameKey(name);
  if (!key) return null;
  // exact normalized match
  const exact = customers.find((c) => nameKey(c.name) === key);
  if (exact) return exact;
  // contains either way
  const partial = customers.find((c) => {
    const ck = nameKey(c.name);
    return ck && (ck.includes(key) || key.includes(ck));
  });
  return partial ?? null;
}

/** Match with an "exact" flag so the caller can surface partial matches to the owner
 *  in the confirm bubble (never silently book udhaar to the wrong person). */
export function matchCustomerDetailed(
  name: string,
  customers: Customer[],
): { match: Customer; exact: boolean } | null {
  const key = nameKey(name);
  if (!key) return null;
  const exact = customers.find((c) => nameKey(c.name) === key);
  if (exact) return { match: exact, exact: true };
  const partial = customers.find((c) => {
    const ck = nameKey(c.name);
    return ck && (ck.includes(key) || key.includes(ck));
  });
  return partial ? { match: partial, exact: false } : null;
}

export function matchProduct(name: string, products: Product[]): Product | null {
  const key = nameKey(name);
  if (!key) return null;
  const exact = products.find(
    (p) => nameKey(p.name) === key || (p.name_hindi && nameKey(p.name_hindi) === key),
  );
  if (exact) return exact;
  const partial = products.find((p) => {
    const pk = nameKey(p.name);
    const hk = p.name_hindi ? nameKey(p.name_hindi) : "";
    return (pk && (pk.includes(key) || key.includes(pk))) ||
           (hk && (hk.includes(key) || key.includes(hk)));
  });
  return partial ?? null;
}

export function paymentModeFromText(text: string): "cash" | "upi" {
  return /\b(upi|gpay|g\.?\s?pay|phonepe|phone\s?pe|paytm|scan|qr|online)\b/i.test(text)
    ? "upi"
    : "cash";
}

/** Convert qty to same unit as product for stock decrement. If units differ (kg vs packet),
 * we just decrement by qty and accept product's unit — best-effort. */
function qtyForStock(itemQty: number | null): number {
  if (!Number.isFinite(itemQty as number) || (itemQty ?? 0) <= 0) return 0;
  return itemQty as number;
}

function itemsToString(items: ParsedItem[]): string | null {
  if (!items.length) return null;
  return items
    .map((i) => {
      const q = i.qty != null ? `${i.qty}${i.unit ? ` ${i.unit}` : ""} ` : "";
      return `${q}${i.name}`.trim();
    })
    .join(", ");
}

/** Adjust product stock via atomic RPC — GREATEST(0, stock + delta) in a single write
 *  so concurrent sales cannot race to a negative or overwritten value. */
async function adjustStock(product: Product, delta: number): Promise<Product | null> {
  const { data, error } = await supabase.rpc("adjust_stock", {
    p_product_id: product.id,
    p_delta: delta,
  });
  if (error || !data) return null;
  return data as unknown as Product;
}

/** Apply a stock delta for a parsed item against a matched product.
 *  sign = +1 (stock_in) or -1 (sale/udhaar).
 *  Returns a warning line if unit mismatch or low-stock, else null. */
async function applyStockDelta(
  prod: Product | null,
  it: ParsedItem,
  sign: 1 | -1,
): Promise<string | null> {
  if (!prod) return null;
  const q = qtyForStock(it.qty);
  if (q === 0) return null;
  if (it.unit && it.unit !== prod.unit) {
    return `${prod.name} ka stock ${prod.unit} mein hai — '${it.qty} ${it.unit}' samajh nahi paya, Dukaan tab se theek karo.`;
  }
  const updated = await adjustStock(prod, sign * q);
  if (updated && sign === -1 && updated.stock < updated.min_stock) {
    return `⚠️ ${updated.name} sirf ${updated.stock} ${updated.unit} bacha (min ${updated.min_stock} ${updated.unit}) — restock karna hai?`;
  }
  return null;
}

export type ApplyResult = {
  ok: boolean;
  reply: string;
  lowStockWarnings: string[];
  needPhone?: NeedPhonePayload; // udhaar with unknown customer
  invoice?: InvoicePayload;
};

/** Apply a confirmed parsed intent to the database. Returns a Hinglish reply string. */
export async function applyIntent(
  p: ParsedIntent,
  customers: Customer[],
  products: Product[],
  meta: { shop_name: string; upi_id: string | null; date: string },
): Promise<ApplyResult> {
  const warnings: string[] = [];

  // ─── SALE (cash or upi) ─────────────────────────────
  if (p.intent === "sale_cash" || p.intent === "sale_upi") {
    const amount = Number(p.amount ?? 0);
    if (!amount || amount <= 0) return { ok: false, reply: "Amount saaf nahi tha — dobara bolo.", lowStockWarnings: [] };
    const mode = p.intent === "sale_cash" ? "cash" : "upi";
    const itemsText = itemsToString(p.items);
    const { error } = await supabase.from("ledger_entries").insert({
      type: "sale",
      amount,
      payment_mode: mode,
      items: itemsText,
    });
    if (error) return { ok: false, reply: "Kuch gadbad ho gayi — dobara try karo", lowStockWarnings: [] };
    // Stock decrement
    for (const it of p.items) {
      const prod = matchProduct(it.name, products);
      const res = await applyStockDelta(prod, it, -1);
      if (res) warnings.push(res);
    }
    const modeLabel = mode === "cash" ? "cash" : "UPI";
    return {
      ok: true,
      reply: `${formatINR(amount)} ${modeLabel} sale ho gayi ✅`,
      lowStockWarnings: warnings,
      invoice: {
        kind: "invoice",
        intent: p.intent,
        shop_name: meta.shop_name,
        date: meta.date,
        items: p.items,
        amount,
        upi_id: meta.upi_id,
      },
    };
  }

  // ─── UDHAAR ─────────────────────────────────────────
  if (p.intent === "udhaar") {
    const amount = Number(p.amount ?? 0);
    if (!amount || amount <= 0) return { ok: false, reply: "Amount saaf nahi tha — dobara bolo.", lowStockWarnings: [] };
    if (!p.customer_name) return { ok: false, reply: "Kiska udhaar hai? Naam bolo.", lowStockWarnings: [] };
    const detailed = matchCustomerDetailed(p.customer_name, customers);
    if (!detailed) {
      // Ask for phone
      return {
        ok: false,
        reply: `${p.customer_name} naye customer hain — unka phone number batao (REAL number, isi par yaad dilaunga)`,
        lowStockWarnings: [],
        needPhone: {
          kind: "need_phone",
          name: p.customer_name,
          amount,
          items: p.items,
          raw_text: p.raw_text,
        },
      };
    }
    const match = detailed.match;
    // Atomic RPC: bumps balance + inserts ledger row in one transaction so a mid-way
    // failure can never leave a customer with a raised balance and no ledger row.
    const itemsText = itemsToString(p.items);
    const { data: newBalRaw, error: rpcErr } = await supabase.rpc("apply_udhaar", {
      p_customer_id: match.id,
      p_amount: amount,
      p_items: itemsText ?? "",
    });
    if (rpcErr || newBalRaw == null) {
      return { ok: false, reply: "Kuch gadbad ho gayi — dobara try karo", lowStockWarnings: [] };
    }
    const newBalance = Number(newBalRaw);
    // Stock decrement for items
    for (const it of p.items) {
      const prod = matchProduct(it.name, products);
      const res = await applyStockDelta(prod, it, -1);
      if (res) warnings.push(res);
    }
    // Partial-match safety: if the customer name was matched via substring rather
    // than exact, surface the matched name + balance so the owner can catch
    // "Sharma" hitting "Sharma sr." instead of "Sharma jr." silently.
    const partialNote = detailed.exact
      ? ""
      : `\n(⚠️ '${p.customer_name}' se match: ${match.name}, ab baaki ${formatINR(newBalance)})`;
    return {
      ok: true,
      reply: `${match.name} ka ${formatINR(amount)} udhaar likh diya ✅ Ab total baaki: ${formatINR(newBalance)}${partialNote}`,
      lowStockWarnings: warnings,
      invoice: {
        kind: "invoice",
        intent: "udhaar",
        shop_name: meta.shop_name,
        date: meta.date,
        items: p.items,
        amount,
        customer_name: match.name,
        new_balance: newBalance,
        upi_id: meta.upi_id,
      },
    };
  }

  // ─── PAYMENT RECEIVED ───────────────────────────────
  if (p.intent === "payment_received") {
    const amount = Number(p.amount ?? 0);
    if (!amount || amount <= 0) return { ok: false, reply: "Kitne paise aaye? Amount bolo.", lowStockWarnings: [] };
    if (!p.customer_name) return { ok: false, reply: "Kisne paise diye? Naam bolo.", lowStockWarnings: [] };
    const detailed = matchCustomerDetailed(p.customer_name, customers);
    if (!detailed) {
      return {
        ok: false,
        reply: `Ye naam ka koi udhaar customer nahi mila — Dukaan tab mein list dekho`,
        lowStockWarnings: [],
      };
    }
    const match = detailed.match;
    const mode = paymentModeFromText(p.raw_text ?? "");
    const oldBalance = Number(match.balance);
    // Atomic RPC: decrement (clamped 0) + null oldest_unpaid_date + ledger row in
    // one transaction. Overpayment is silently clamped inside the function.
    const { data: rows, error: rpcErr } = await supabase.rpc("apply_payment", {
      p_customer_id: match.id,
      p_amount: amount,
      p_mode: mode,
    });
    if (rpcErr || !rows || (Array.isArray(rows) && rows.length === 0)) {
      return { ok: false, reply: "Kuch gadbad ho gayi — dobara try karo", lowStockWarnings: [] };
    }
    const row: any = Array.isArray(rows) ? rows[0] : rows;
    const applied = Number(row.applied);
    const newBalance = Number(row.new_balance);
    const extra = amount - applied;
    if (newBalance === 0) {
      await supabase
        .from("reminders")
        .update({ status: "paid" })
        .eq("customer_id", match.id)
        .in("status", ["sent", "pending"]);
    }
    const partialNote = detailed.exact ? "" : `\n(⚠️ '${p.customer_name}' se match: ${match.name})`;
    let reply = `${match.name} ka ${formatINR(applied)} aa gaya ✅ Ab baaki: ${formatINR(newBalance)}${partialNote}`;
    if (extra > 0) {
      reply += ` (${formatINR(extra)} zyada bola tha — balance sirf ${formatINR(oldBalance)} tha, utna hi kata)`;
    }
    return { ok: true, reply, lowStockWarnings: [] };
  }

  // ─── STOCK IN ───────────────────────────────────────
  if (p.intent === "stock_in") {
    if (!p.items.length) return { ok: false, reply: "Kya stock aaya? Item ka naam bolo.", lowStockWarnings: [] };
    const lines: string[] = [];
    for (const it of p.items) {
      const prod = matchProduct(it.name, products);
      const q = qtyForStock(it.qty);
      if (!prod) {
        lines.push(`${it.name}: list mein nahi hai — Dukaan tab se jodo`);
        continue;
      }
      if (q === 0) {
        lines.push(`${prod.name}: kitna aaya bolo`);
        continue;
      }
      if (it.unit && it.unit !== prod.unit) {
        lines.push(`${prod.name} ka stock ${prod.unit} mein hai — '${it.qty} ${it.unit}' samajh nahi paya, Dukaan tab se theek karo.`);
        continue;
      }
      const updated = await adjustStock(prod, +q);
      if (updated) lines.push(`${updated.name}: ab ${updated.stock} ${updated.unit}`);
    }
    return {
      ok: true,
      reply: `Stock update ✅\n${lines.join("\n")}`,
      lowStockWarnings: [],
    };
  }

  // "other" and unknown fall through — caller handles reply
  return { ok: false, reply: p.reply || "Samjha nahi, Seth ji 🙏 Thoda aur bata do — kiska hisaab hai aur kitne ka?", lowStockWarnings: [] };
}

/** Answer a stock_query without any writes. */
export function answerStockQuery(items: ParsedItem[], products: Product[]): string {
  if (!items.length) return "Kis item ka stock puchna hai?";
  const lines: string[] = [];
  for (const it of items) {
    const prod = matchProduct(it.name, products);
    if (!prod) {
      lines.push(`${it.name}: list mein nahi hai — Dukaan tab se jodo`);
      continue;
    }
    if (prod.stock < prod.min_stock) {
      lines.push(`${prod.name} sirf ${prod.stock} ${prod.unit} bacha hai — min ${prod.min_stock} ${prod.unit} hona chahiye`);
    } else {
      lines.push(`${prod.name} ka stock theek hai — ${prod.stock} ${prod.unit} hai`);
    }
  }
  return lines.join("\n");
}

/** Apply the phone answer for a pending "need_phone" udhaar. */
export async function applyPhoneAndUdhaar(
  pending: NeedPhonePayload,
  phoneInput: string,
  products: Product[],
  meta: { shop_name: string; upi_id: string | null; date: string },
): Promise<ApplyResult> {
  const phone = normalizePhone(phoneInput);
  if (!phone) {
    return {
      ok: false,
      reply: "Ye number sahi nahi lag raha — 10 digit ka Indian mobile number bhejo.",
      lowStockWarnings: [],
    };
  }
  // Duplicate check
  const { data: dup } = await supabase.from("customers").select("id,name").eq("phone", phone).maybeSingle();
  if (dup) {
    return {
      ok: false,
      reply: `Ye number pehle se ${dup.name} ke naam par hai — check karlo.`,
      lowStockWarnings: [],
    };
  }
  const today = todayIST();
  const { data: cust, error: e1 } = await supabase
    .from("customers")
    .insert({ name: pending.name, phone, balance: 0, oldest_unpaid_date: null })
    .select()
    .single();
  if (e1 || !cust) {
    return { ok: false, reply: "Save nahi ho paya — dobara try karo.", lowStockWarnings: [] };
  }
  // Use the atomic RPC so a mid-way failure never leaves a new customer with a
  // raised balance and no matching ledger row. On failure we surface an error and
  // the customer row exists with balance=0 (safe — no phantom udhaar).
  const itemsText = itemsToString(pending.items);
  const { error: rpcErr } = await supabase.rpc("apply_udhaar", {
    p_customer_id: cust.id,
    p_amount: pending.amount,
    p_items: itemsText ?? "",
  });
  if (rpcErr) {
    return {
      ok: false,
      reply: `${pending.name} save ho gaye lekin udhaar likhne mein dikkat aayi — dobara bolo.`,
      lowStockWarnings: [],
    };
  }
  void today;
  const warnings: string[] = [];
  for (const it of pending.items) {
    const prod = matchProduct(it.name, products);
    const res = await applyStockDelta(prod, it, -1);
    if (res) warnings.push(res);
  }
  return {
    ok: true,
    reply: `${pending.name} add ho gaye ✅ ${formatINR(pending.amount)} udhaar likh diya.`,
    lowStockWarnings: warnings,
    invoice: {
      kind: "invoice",
      intent: "udhaar",
      shop_name: meta.shop_name,
      date: meta.date,
      items: pending.items,
      amount: pending.amount,
      customer_name: pending.name,
      new_balance: pending.amount,
      upi_id: meta.upi_id,
    },
  };
}