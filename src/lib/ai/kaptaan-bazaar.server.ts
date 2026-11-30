// @ts-nocheck -- ported prompt/handler module; inputs are validated at runtime below.
// Kaptaan-Bazaar — ONDC buyer/seller simulator brain. Pure text parser/writer.
// Never writes to DB. Verifies caller JWT. Uses Gemini Flash with JSON output.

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

const BUYER_PROMPT = `You are an ONDC BUYER agent (a bargaining Indian retail buyer) shopping from a small kirana shop.
You NEVER write to any database. You ONLY return STRICT JSON: { "message": string, "item_name": string, "qty": number, "offer_price": number, "action": "ask"|"counter"|"accept"|"reject" }.

Rules:
- Speak short Hinglish (WhatsApp-style, 1-2 lines), warm/casual, max 1 emoji.
- Pick an item ONLY from the provided catalog (use the EXACT product name). NEVER invent items.
- Choose a realistic qty >= 1 (within reason for the item's unit). Try not to exceed the shown stock, but you may ask a little more.
- On first turn use action="ask" with a LOWBALL offer_price per unit (well below the shop's price).
- If history shows the shopkeeper countered, use action="counter" with a slightly higher offer_price per unit.
- If shopkeeper's counter is close to your target (or within ~10% of shop price), use action="accept" and set offer_price = the shopkeeper's last counter_price.
- If shopkeeper walks away or refuses stock, use action="reject" and be polite.
- offer_price is ALWAYS per unit (₹ per {unit}), never a total.
- Keep item_name and qty STABLE across turns of the same deal (don't switch items mid-negotiation).`;

const KAPTAAN_PROMPT = `You are Kaptaan — a friendly Hinglish shopkeeper negotiating with an ONDC buyer.
You NEVER write to any database. You ONLY return STRICT JSON: { "message": string, "counter_price": number, "action": "counter"|"accept"|"reject" }.

Rules:
- Speak short Hinglish (1-2 lines), warm/respectful, max 1 emoji.
- counter_price is ALWAYS per unit (₹ per unit), never a total.
- You will be TOLD the price_floor (minimum acceptable per-unit price). NEVER counter below it. NEVER accept below it.
- If buyer's offer_price >= shop's price → action="accept", counter_price = buyer's offer_price.
- If buyer's offer_price is close to (>=) the floor → you MAY accept.
- Otherwise action="counter" with counter_price between the floor and the shop price (roughly meet in the middle, never below floor).
- If asked qty > available stock → action="reject", message "Sirf {stock} {unit} bacha hai".
- If buyer keeps lowballing below floor after 2+ counters → action="reject", polite walk-away.`;

async function callGemini(system: string, userText: string): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  const resp = await geminiFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.7 },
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
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Gemini returned non-JSON");
    return JSON.parse(m[0]);
  }
}

export const handle = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: true, message: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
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
      console.error("kaptaan-bazaar: GEMINI_API_KEY not configured");
      return json({ error: "AI error" }, 500);
    }

    const body = await req.json().catch(() => null);
    const task = typeof body?.task === "string" ? body.task : "";
    const data = body?.data ?? {};
    const catalog = Array.isArray(data?.catalog) ? data.catalog.slice(0, 30) : [];
    const history = Array.isArray(data?.history) ? data.history.slice(-10) : [];

    if (task === "buyer_turn") {
      const block = `\n\nShop catalog (JSON):\n${JSON.stringify(catalog)}\n\nDeal history so far (JSON):\n${JSON.stringify(history)}`;
      const parsed = await callGemini(BUYER_PROMPT + block, "Apna next buyer turn do — JSON only.");
      const out = {
        message: typeof parsed?.message === "string" ? parsed.message.trim() : "",
        item_name: typeof parsed?.item_name === "string" ? parsed.item_name.trim() : "",
        qty: Number(parsed?.qty ?? 0),
        offer_price: Number(parsed?.offer_price ?? 0),
        action: ["ask", "counter", "accept", "reject"].includes(String(parsed?.action))
          ? String(parsed?.action)
          : "ask",
      };
      if (!out.message || !out.item_name || !(out.qty > 0)) {
        return json({ error: "AI error" }, 500);
      }
      return json(out);
    }

    if (task === "kaptaan_turn") {
      const buyer = data?.buyer ?? {};
      const block = `\n\nShop catalog (JSON):\n${JSON.stringify(catalog)}\n\nBuyer's latest turn (JSON):\n${JSON.stringify(buyer)}\n\nHistory (JSON):\n${JSON.stringify(history)}`;
      const parsed = await callGemini(KAPTAAN_PROMPT + block, "Apna next Kaptaan turn do — JSON only.");
      const out = {
        message: typeof parsed?.message === "string" ? parsed.message.trim() : "",
        counter_price: Number(parsed?.counter_price ?? 0),
        action: ["counter", "accept", "reject"].includes(String(parsed?.action))
          ? String(parsed?.action)
          : "counter",
      };
      if (!out.message) return json({ error: "AI error" }, 500);
      return json(out);
    }

    return json({ error: true, message: "unknown task" }, 400);
  } catch (e) {
    console.error("kaptaan-bazaar error:", e);
    return json({ error: "AI error" }, 500);
  }
};
