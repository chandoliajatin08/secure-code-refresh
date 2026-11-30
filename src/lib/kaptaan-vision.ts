import { invokeFunction } from "@/lib/ai/invoke";
import { supabase } from "@/integrations/supabase/client";
import { formatINR, normalizePhone, todayIST } from "@/lib/utils";
import { matchCustomerDetailed, matchProduct } from "@/lib/kaptaan-ai";
import type { Customer, Product } from "@/hooks/kaptaan-data";

// ─── Tags ─────────────────────────────────────────────────────────────
export const IMAGE_TAG = "⟪IMAGE⟫";
export const BULK_TAG = "⟪BULK⟫";

export type ImagePayload = { kind: "image"; path: string };
export function encodeImage(p: ImagePayload): string {
  return `${IMAGE_TAG}${JSON.stringify(p)}`;
}
export function decodeImage(text: string): ImagePayload | null {
  if (!text.startsWith(IMAGE_TAG)) return null;
  try {
    return JSON.parse(text.slice(IMAGE_TAG.length)) as ImagePayload;
  } catch {
    return null;
  }
}

// Ledger bulk: rows are pre-checked; resolved=true after the owner acts, so a
// refreshed page shows the same rows without the action buttons.
export type BulkLedgerRow = {
  name: string;
  amount: number;
  phone: string | null;
  note: string | null;
  checked: boolean;
};
export type BulkLedgerPayload = {
  kind: "bulk_ledger";
  rows: BulkLedgerRow[];
  confidence: "high" | "low";
  resolved?: boolean;
};

export type BulkShelfRow = {
  product_id: string;
  product_name: string;
  current: number;
  unit: string;
  estimated_qty: number;
  checked: boolean;
};
export type BulkShelfPayload = {
  kind: "bulk_shelf";
  rows: BulkShelfRow[];
  unmatched: string[];
  confidence: "high" | "low";
  resolved?: boolean;
};

export type BulkPayload = BulkLedgerPayload | BulkShelfPayload;

export function encodeBulk(p: BulkPayload): string {
  return `${BULK_TAG}${JSON.stringify(p)}`;
}
export function decodeBulk(text: string): BulkPayload | null {
  if (!text.startsWith(BULK_TAG)) return null;
  try {
    return JSON.parse(text.slice(BULK_TAG.length)) as BulkPayload;
  } catch {
    return null;
  }
}

// ─── Downscale + base64 ───────────────────────────────────────────────
/**
 * Downscale to max 1280px on longest side, JPEG 0.8. Keeps base64 payload
 * small enough for Gemini + fits in a single Storage upload without extra
 * chunking. Returns both the Blob (for upload) and raw base64 (for the AI).
 */
export async function downscaleImage(file: File): Promise<{ blob: Blob; base64: string; mime: string }> {
  const dataUrl: string = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(file);
  });
  const img: HTMLImageElement = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("image load failed"));
    i.src = dataUrl;
  });
  const MAX = 1280;
  const scale = Math.min(1, MAX / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale);
  const h = Math.round(img.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas 2d unavailable");
  ctx.drawImage(img, 0, 0, w, h);
  const blob: Blob = await new Promise((res, rej) => {
    canvas.toBlob(
      (b) => (b ? res(b) : rej(new Error("toBlob failed"))),
      "image/jpeg",
      0.8,
    );
  });
  const buf = await blob.arrayBuffer();
  // Chunked base64 encode — avoids "call stack exceeded" for large photos when
  // spreading a big Uint8Array into String.fromCharCode.
  const bytes = new Uint8Array(buf);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  const base64 = btoa(binary);
  return { blob, base64, mime: "image/jpeg" };
}

/** Upload the downscaled JPEG under {user_id}/{uuid}.jpg — matches the RLS policy. */
export async function uploadChatImage(blob: Blob): Promise<string | null> {
  const { data: u } = await supabase.auth.getUser();
  if (!u.user) return null;
  const uuid = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const path = `${u.user.id}/${uuid}.jpg`;
  const { error } = await supabase.storage
    .from("chat-images")
    .upload(path, blob, { contentType: "image/jpeg", cacheControl: "3600" });
  if (error) return null;
  return path;
}

export async function signedImageUrl(path: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from("chat-images").createSignedUrl(path, 3600);
  if (error || !data) return null;
  return data.signedUrl;
}

// ─── Vision brain calls ───────────────────────────────────────────────
export type LedgerVisionResult = {
  entries: { name: string; amount: number; phone: string | null; note: string | null }[];
  confidence: "high" | "low";
};
export type ShelfVisionResult = {
  items: { name: string; estimated_qty: number | null; unit: "kg" | "packet" | "piece" | "litre" | null }[];
  confidence: "high" | "low";
};

export async function callReadLedger(base64: string, mime: string): Promise<LedgerVisionResult | { error: true }> {
  const { data, error } = await invokeFunction("kaptaan-vision", {
    body: { task: "read_ledger", image: { mimeType: mime, data: base64 } },
  });
  if (error || !data || (data as any).error) return { error: true };
  return data as LedgerVisionResult;
}

export async function callReadShelf(base64: string, mime: string): Promise<ShelfVisionResult | { error: true }> {
  const { data, error } = await invokeFunction("kaptaan-vision", {
    body: { task: "read_shelf", image: { mimeType: mime, data: base64 } },
  });
  if (error || !data || (data as any).error) return { error: true };
  return data as ShelfVisionResult;
}

// ─── Apply flows (all writes here, RLS-scoped) ────────────────────────

/**
 * Persist a resolved flag onto a BULK message so refreshed pages hide the
 * action buttons. We overwrite the message row's text — the tag stays but
 * the payload gains resolved:true.
 */
export async function markBulkResolved(messageId: string, payload: BulkPayload): Promise<void> {
  const next = encodeBulk({ ...payload, resolved: true } as BulkPayload);
  await supabase.from("messages").update({ text: next }).eq("id", messageId);
}

export type LedgerBulkApplyResult = {
  done: number;
  total_amount: number;
  missingPhone: string[]; // names we couldn't add because no phone
};

/** Apply the checked rows of a ledger bulk card. Uses apply_udhaar RPC. */
export async function applyBulkLedger(
  rows: BulkLedgerRow[],
  customers: Customer[],
): Promise<LedgerBulkApplyResult> {
  let done = 0;
  let total = 0;
  const missing: string[] = [];
  const today = todayIST();
  for (const r of rows) {
    if (!r.checked) continue;
    const matched = matchCustomerDetailed(r.name, customers);
    if (matched) {
      const { error } = await supabase.rpc("apply_udhaar", {
        p_customer_id: matched.match.id,
        p_amount: r.amount,
        p_items: r.note ?? "Photo se udhaar",
      });
      if (!error) {
        done += 1;
        total += r.amount;
      }
      continue;
    }
    // New customer — need a phone to create the row.
    const phone = r.phone ? normalizePhone(r.phone) : null;
    if (!phone) {
      missing.push(r.name);
      continue;
    }
    // Duplicate-phone guard (matches manual "need_phone" flow).
    const { data: dup } = await supabase
      .from("customers")
      .select("id,name")
      .eq("phone", phone)
      .maybeSingle();
    let customerId: string | null = null;
    if (dup) customerId = (dup as any).id;
    else {
      const { data: cust, error: e1 } = await supabase
        .from("customers")
        .insert({ name: r.name, phone, balance: 0, oldest_unpaid_date: today })
        .select("id")
        .single();
      if (e1 || !cust) continue;
      customerId = (cust as any).id;
    }
    if (!customerId) continue;
    const { error: e2 } = await supabase.rpc("apply_udhaar", {
      p_customer_id: customerId,
      p_amount: r.amount,
      p_items: r.note ?? "Photo se udhaar",
    });
    if (!e2) {
      done += 1;
      total += r.amount;
    }
  }
  return { done, total_amount: total, missingPhone: missing };
}

export function summarizeBulkLedger(res: LedgerBulkApplyResult): string {
  const parts: string[] = [];
  parts.push(`${res.done} udhaar jud gaye ✅ Total ${formatINR(res.total_amount)}`);
  if (res.missingPhone.length > 0) {
    parts.push(
      `In ${res.missingPhone.length} logon ke phone number nahi mile: ${res.missingPhone.join(", ")} — inko baad mein 'X ko ₹Y udhaar' bolke jodna, tab number puchunga.`,
    );
  }
  return parts.join("\n");
}

/**
 * Build the bulk-shelf payload from raw vision output. Matches items to
 * existing products; unmatched names are surfaced for a follow-up nudge.
 */
export function buildBulkShelf(
  vision: ShelfVisionResult,
  products: Product[],
): BulkShelfPayload {
  const rows: BulkShelfRow[] = [];
  const unmatched: string[] = [];
  for (const it of vision.items) {
    const prod = matchProduct(it.name, products);
    if (!prod) {
      unmatched.push(it.name);
      continue;
    }
    if (it.estimated_qty == null || !Number.isFinite(it.estimated_qty)) continue;
    rows.push({
      product_id: prod.id,
      product_name: prod.name,
      current: Number(prod.stock),
      unit: prod.unit,
      estimated_qty: Math.max(0, Math.round(it.estimated_qty)),
      checked: true,
    });
  }
  return { kind: "bulk_shelf", rows, unmatched, confidence: vision.confidence };
}

export async function applyBulkShelf(rows: BulkShelfRow[]): Promise<number> {
  let updated = 0;
  for (const r of rows) {
    if (!r.checked) continue;
    const { error } = await supabase
      .from("products")
      .update({ stock: r.estimated_qty })
      .eq("id", r.product_id);
    if (!error) updated += 1;
  }
  return updated;
}