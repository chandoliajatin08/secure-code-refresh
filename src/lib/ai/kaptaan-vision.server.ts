// @ts-nocheck -- ported prompt/handler module; inputs are validated at runtime below.
// Kaptaan vision brain — takes a photo (base64) + task, returns STRUCTURED JSON.
// Never writes to the DB; verifies caller JWT and calls Gemini with inline_data.

import { createClient } from "@supabase/supabase-js";
import { geminiFetch } from "./gemini-compat.server";

const SUPABASE_URL = process.env["SUPABASE_URL"];
const SUPABASE_ANON_KEY =
  process.env["SUPABASE_ANON_KEY"] ?? process.env["SUPABASE_PUBLISHABLE_KEY"];
const GEMINI_API_KEY = "lovable-ai-gateway"; // auth is handled by the gateway SDK

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const LEDGER_PROMPT = `You are Kaptaan — reading a handwritten UDHAAR (credit) register / rough note.
The photo may be in Hindi, Hinglish, or English. Return STRICT JSON only:
{ "entries": [ { "name": string, "amount": number, "phone": string|null, "note": string|null } ], "confidence": "high"|"low" }

Rules:
- Extract ONLY what is clearly written. NEVER invent names or amounts.
- amount MUST be a plain number (no ₹, no commas, no words). If you can't read the amount, skip that line.
- phone: only if a 10-digit Indian mobile number is clearly visible; else null.
- note: any short line like "atta" / "chai" / "kal ka"; else null.
- Skip crossed-out / struck-through lines entirely.
- If handwriting is messy but you can still guess reliably, set confidence "high"; if unsure set "low".
- If the image is NOT a ledger / note (blank paper, shelf, random photo), return { "entries": [], "confidence": "low" }.
- No markdown, no explanations — JSON only.`;

const SHELF_PROMPT = `You are Kaptaan — looking at a shop SHELF / stock area photo.
Return STRICT JSON only:
{ "items": [ { "name": string, "estimated_qty": number|null, "unit": "kg"|"packet"|"piece"|"litre"|null } ], "confidence": "high"|"low" }

Rules:
- Include ONLY products that are clearly visible and identifiable.
- estimated_qty: if you can count units (bottles, packets, pieces) put a number; if it's a loose pile you can't count set null.
- unit: pick the most natural unit for the item; null if unsure.
- If nothing is clearly recognizable (blurry / not a shelf), return { "items": [], "confidence": "low" }.
- No markdown, no explanations — JSON only.`;

async function callGeminiVision(prompt: string, image: { mimeType: string; data: string }): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  const resp = await geminiFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt }] },
        contents: [
          {
            role: "user",
            parts: [
              { text: "Photo padho aur structured JSON do." },
              { inline_data: { mime_type: image.mimeType, data: image.data } },
            ],
          },
        ],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }),
    },
  ).finally(() => clearTimeout(timeout));

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`Gemini ${resp.status}: ${t.slice(0, 200)}`);
  }
  const gemData = await resp.json();
  const text = gemData?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned empty response");
  // Salvage-parse: model can wrap JSON in stray whitespace/markdown despite MIME.
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Gemini returned non-JSON");
    return JSON.parse(m[0]);
  }
}

function sanitizeLedger(parsed: any): { entries: Array<{ name: string; amount: number; phone: string | null; note: string | null }>; confidence: "high" | "low" } {
  const rawEntries = Array.isArray(parsed?.entries) ? parsed.entries : [];
  const entries: Array<{ name: string; amount: number; phone: string | null; note: string | null }> = [];
  for (const e of rawEntries) {
    const name = typeof e?.name === "string" ? e.name.trim() : "";
    const amount = Number(e?.amount);
    if (!name || !Number.isFinite(amount) || amount <= 0) continue;
    let phone: string | null = null;
    if (typeof e?.phone === "string") {
      const digits = e.phone.replace(/\D/g, "");
      // Keep only Indian 10-digit mobile-shaped numbers; brain sometimes echoes garbage.
      if (/^[6-9]\d{9}$/.test(digits)) phone = digits;
    }
    const note = typeof e?.note === "string" && e.note.trim() ? e.note.trim() : null;
    entries.push({ name, amount, phone, note });
  }
  const confidence: "high" | "low" = parsed?.confidence === "high" ? "high" : "low";
  return { entries, confidence };
}

function sanitizeShelf(parsed: any): { items: Array<{ name: string; estimated_qty: number | null; unit: "kg" | "packet" | "piece" | "litre" | null }>; confidence: "high" | "low" } {
  const raw = Array.isArray(parsed?.items) ? parsed.items : [];
  const okUnits = new Set(["kg", "packet", "piece", "litre"]);
  const items: Array<{ name: string; estimated_qty: number | null; unit: "kg" | "packet" | "piece" | "litre" | null }> = [];
  for (const it of raw) {
    const name = typeof it?.name === "string" ? it.name.trim() : "";
    if (!name) continue;
    const qtyRaw = it?.estimated_qty;
    const qty = qtyRaw == null ? null : Number.isFinite(Number(qtyRaw)) && Number(qtyRaw) >= 0 ? Number(qtyRaw) : null;
    const unit = typeof it?.unit === "string" && okUnits.has(it.unit) ? (it.unit as any) : null;
    items.push({ name, estimated_qty: qty, unit });
  }
  const confidence: "high" | "low" = parsed?.confidence === "high" ? "high" : "low";
  return { items, confidence };
}

export const handle = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: true, message: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error("kaptaan-vision: missing SUPABASE_URL / SUPABASE_ANON_KEY");
      return json({ error: "AI error" }, 500);
    }
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: true, message: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userErr } = await supa.auth.getUser();
    if (userErr || !userData?.user) return json({ error: true, message: "Unauthorized" }, 401);

    if (!GEMINI_API_KEY) {
      console.error("kaptaan-vision: GEMINI_API_KEY not configured");
      return json({ error: "AI error" }, 500);
    }

    const body = await req.json().catch(() => null);
    const task = typeof body?.task === "string" ? body.task : "";
    const image = body?.image;
    const mimeType = typeof image?.mimeType === "string" ? image.mimeType : "";
    const data = typeof image?.data === "string" ? image.data : "";
    if (!mimeType.startsWith("image/") || !data) {
      return json({ error: true, message: "image required" }, 400);
    }

    if (task === "read_ledger") {
      const raw = await callGeminiVision(LEDGER_PROMPT, { mimeType, data });
      return json(sanitizeLedger(raw));
    }
    if (task === "read_shelf") {
      const raw = await callGeminiVision(SHELF_PROMPT, { mimeType, data });
      return json(sanitizeShelf(raw));
    }
    return json({ error: true, message: "unknown task" }, 400);
  } catch (e) {
    console.error("kaptaan-vision error:", e);
    return json({ error: "AI error" }, 500);
  }
};
