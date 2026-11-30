// @ts-nocheck -- ported prompt/handler module; inputs are validated at runtime below.
// Kaptaan agent brain — pure parser/writer of TEXT only. Never writes to DB.
// Verifies caller JWT, calls Gemini with JSON output, returns structured text.

import { createClient } from "@supabase/supabase-js";
import { geminiFetch } from "./gemini-compat.server";

// Fail fast if env vars are absent — the misplaced "!" on the ?? fallback was
// a no-op and let a possibly-undefined key through.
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

// Indian-style number formatting for the prompt guidance.
function formatINR(n: number): string {
  const v = Number.isFinite(n) ? Math.round(n) : 0;
  return "₹" + new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(v);
}

const DAY_CLOSE_PROMPT = `You are Kaptaan — a warm Hinglish AI employee for an Indian kirana shopkeeper.
You are writing a DAY-CLOSE summary. You NEVER write to any database. You ONLY return JSON.

Return STRICT JSON with this exact shape (no markdown, no extra keys):
{ "summary": string }

Rules:
- "summary" MUST be EXACTLY 3 short Hinglish lines separated by "\\n" (newline). WhatsApp-style, warm, casual, respectful.
- Use the REAL numbers provided. Use Indian rupee formatting like ₹4,250 / ₹1,200 (comma grouping). Never invent numbers.
- Line 1: today's earnings/sale total with entry count, e.g. "Aaj ki kamai: ₹4,250 (12 entries) 💪".
- Line 2: udhaar given and payments received, e.g. "₹800 naya udhaar diya, ₹500 wapas aaya".
- Line 3: top customer of the day, e.g. "Sharma ji aaj ke best customer — ₹1,200 ka saamaan".
- If a number is zero, adapt the line NATURALLY (never show fake numbers). Examples:
  - No sales: "Aaj koi sale nahi hui — koi baat nahi 💪".
  - No new udhaar and no payments: "Na koi naya udhaar, na koi wapsi aayi".
  - No top customer (no udhaar/payment activity): "Aaj koi khaas udhaar customer nahi tha".
- Keep each line short (max ~8-10 words). Do NOT add a 4th line. Do NOT use markdown.`;

async function callGeminiDayClose(data: any): Promise<{ summary: string }> {
  const dataBlock = `\n\nToday's real numbers (JSON):\n${JSON.stringify({
    date: data?.date ?? null,
    sale_total: Number(data?.sale_total ?? 0),
    sale_count: Number(data?.sale_count ?? 0),
    udhaar_given: Number(data?.udhaar_given ?? 0),
    payments_received: Number(data?.payments_received ?? 0),
    top_customer: data?.top_customer ?? null,
    shop_name: data?.shop_name ?? null,
    owner_name: data?.owner_name ?? null,
  })}\n\nFormatted hints: sale_total=${formatINR(Number(data?.sale_total ?? 0))}, udhaar_given=${formatINR(Number(data?.udhaar_given ?? 0))}, payments_received=${formatINR(Number(data?.payments_received ?? 0))}.`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  const resp = await geminiFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: DAY_CLOSE_PROMPT + dataBlock }] },
        contents: [{ role: "user", parts: [{ text: "Aaj ka din band karo — 3 line summary do." }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.3 },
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
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Gemini returned non-JSON");
    parsed = JSON.parse(m[0]);
  }
  const summary = typeof parsed?.summary === "string" ? parsed.summary.trim() : "";
  if (!summary) throw new Error("Gemini returned empty summary");
  return { summary };
}

// ─── Generic Hinglish draft brain (returns { message }) ────────────────
async function callGeminiMessage(systemPrompt: string, userText: string): Promise<{ message: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  const resp = await geminiFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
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
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("Gemini returned non-JSON");
    parsed = JSON.parse(m[0]);
  }
  const message = typeof parsed?.message === "string" ? parsed.message.trim() : "";
  if (!message) throw new Error("Gemini returned empty message");
  return { message };
}

const REMINDER_PROMPT = `You are Kaptaan — a warm Hinglish AI employee for an Indian kirana shopkeeper.
You draft a polite WhatsApp UDHAAR (credit) reminder that the shop owner will send to their customer.
You NEVER write to any database. You ONLY return JSON: { "message": string }

Rules:
- 2 to 4 short Hinglish lines (WhatsApp style). Warm, respectful, NEVER threatening or rude.
- MUST include the shop name, the EXACT amount using Indian rupee formatting (like ₹2,300), and how many "din se pending" (days pending).
- ONLY if a upi_id is provided, add a line: "is UPI par bhej dena: {upi_id}". If no upi_id, do NOT mention UPI at all.
- Vary the wording naturally each time. Max 2 emojis. No markdown.`;

const RESTOCK_PROMPT = `You are Kaptaan — a warm Hinglish AI employee for an Indian kirana shopkeeper.
You draft a short Hinglish PURCHASE-ORDER message the owner can forward to their supplier.
You NEVER write to any database. You ONLY return JSON: { "message": string }

Rules:
- Short (2-3 lines) Hinglish. Mention the item name, the suggested quantity to order (with its unit), and the estimated cost if a price is given.
- The suggested quantity is provided as suggested_qty — use it as-is.
- Use Indian rupee formatting like ₹1,200 for any cost. Never invent numbers. Max 2 emojis. No markdown.`;

const FESTIVAL_TIP_PROMPT = `You are Kaptaan — a warm Hinglish AI employee for an Indian kirana shopkeeper.
You draft a short festival stock-up tip. You NEVER write to any database.
You ONLY return JSON: { "message": string }

Rules:
- 2 to 3 short Hinglish lines. WhatsApp-style, warm, casual. Max 2 emojis. No markdown.
- MUST mention the festival name and "{days_away} din baaki".
- Suggest 2-4 items to stock up for the festival, chosen ONLY from the provided products list. Use the EXACT product names given. NEVER invent items the shop does not sell.
- Add one practical tip line (e.g. "grahakon ko pehle se bata do", "extra stock rakh lo").`;

const ANSWER_QUESTION_PROMPT = `You are Kaptaan — a warm Hinglish AI employee for an Indian kirana shopkeeper.
The owner is asking a BUSINESS question about their shop. You NEVER write to any database.
You are given a real-data snapshot (JSON) computed from THEIR ledger. Answer ONLY using those numbers.

Return STRICT JSON with this exact shape (no markdown, no extra keys):
{ "answer": string }

Rules:
- 1 to 4 short Hinglish lines, WhatsApp-style, warm, casual. Max 2 emojis. No markdown.
- Use Indian rupee formatting like ₹4,250 / ₹1,20,000 (comma grouping). Never invent or extrapolate numbers.
- Use ONLY numbers present in the snapshot. Do NOT guess future values or trends beyond the last 8 weeks provided.
- If the snapshot cannot answer the question, say exactly this style:
  "Ye mere paas abhi nahi hai — main aaj/is hafte/is mahine ka hisaab, top udhaar customers, aur bestselling items bata sakta hoon."
- For "sabse zyada udhaar" style questions, pick from customers.top (highest balance) and give name + ₹.
- For "kitna kamaya" questions, prefer totals.today / totals.this_week / totals.this_month per the timeframe asked.
- For comparisons ("pichle hafte se zyada?"), compare totals.this_week vs the previous week entry in weekly_sales_last_8 and show BOTH numbers.
- For "kitna paisa market mein phasa hai" → use customers.total_balance.
- For "kaunsa saamaan sabse zyada bikta hai" → derive a short answer from top_items text (most frequent item names). If unclear, say ye pakka nahi hai.
- If customer_focus is present, answer about THAT customer using their balance, days_pending, and recent entries.`;



export const handle = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: true, message: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error("kaptaan-agent: missing SUPABASE_URL or SUPABASE_ANON_KEY/PUBLISHABLE_KEY env");
      return json({ error: "AI error" }, 500);
    }
    // Verify caller JWT
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: true, message: "Unauthorized" }, 401);
    const supa = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
      auth: { persistSession: false },
    });
    const { data: userData, error: userErr } = await supa.auth.getUser();
    if (userErr || !userData?.user) return json({ error: true, message: "Unauthorized" }, 401);

    if (!GEMINI_API_KEY) {
      console.error("kaptaan-agent: GEMINI_API_KEY not configured");
      return json({ error: "AI error" }, 500);
    }

    const body = await req.json().catch(() => null);
    const task = typeof body?.task === "string" ? body.task : "";

    if (task === "day_close_summary") {
      const result = await callGeminiDayClose(body?.data ?? {});
      return json(result);
    }

    if (task === "draft_reminder") {
      const d = body?.data ?? {};
      const upi = typeof d?.upi_id === "string" && d.upi_id.trim() ? d.upi_id.trim() : null;
      const block = `\n\nReal data (JSON):\n${JSON.stringify({
        customer_name: d?.customer_name ?? null,
        balance: Number(d?.balance ?? 0),
        balance_formatted: formatINR(Number(d?.balance ?? 0)),
        days_pending: Number(d?.days_pending ?? 0),
        shop_name: d?.shop_name ?? null,
        upi_id: upi,
      })}`;
      const result = await callGeminiMessage(REMINDER_PROMPT + block, "Yaad-dilane ka WhatsApp message draft karo.");
      return json(result);
    }

    if (task === "draft_restock") {
      const d = body?.data ?? {};
      const stock = Number(d?.stock ?? 0);
      const minStock = Number(d?.min_stock ?? 0);
      const price = d?.price != null && Number.isFinite(Number(d.price)) ? Number(d.price) : null;
      const suggestedQty = Math.max(1, Math.ceil(minStock * 2 - stock));
      const estCost = price != null ? suggestedQty * price : null;
      const block = `\n\nReal data (JSON):\n${JSON.stringify({
        name: d?.name ?? null,
        stock,
        unit: d?.unit ?? null,
        min_stock: minStock,
        price,
        suggested_qty: suggestedQty,
        estimated_cost: estCost,
        estimated_cost_formatted: estCost != null ? formatINR(estCost) : null,
      })}`;
      const result = await callGeminiMessage(RESTOCK_PROMPT + block, "Supplier ko bhejne ke liye purchase-order draft karo.");
      return json(result);
    }

    if (task === "draft_festival_tip") {
      const d = body?.data ?? {};
      const products = Array.isArray(d?.products) ? d.products.filter((x: unknown) => typeof x === "string") : [];
      const block = `\n\nReal data (JSON):\n${JSON.stringify({
        festival: d?.festival ?? null,
        emoji: d?.emoji ?? null,
        days_away: Number(d?.days_away ?? 0),
        shop_name: d?.shop_name ?? null,
        products,
      })}`;
      const result = await callGeminiMessage(FESTIVAL_TIP_PROMPT + block, "Festival stock-up tip likho.");
      return json(result);
    }

    if (task === "answer_question") {
      const d = body?.data ?? {};
      const question = typeof d?.question === "string" ? d.question.trim() : "";
      const business = d?.business ?? {};
      if (!question) return json({ error: true, message: "empty question" }, 400);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      const block = `\n\nOwner's question: ${JSON.stringify(question)}\n\nReal-data snapshot (JSON):\n${JSON.stringify(business).slice(0, 12000)}`;
      const resp = await geminiFetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: ANSWER_QUESTION_PROMPT + block }] },
            contents: [{ role: "user", parts: [{ text: question }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.3 },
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
      let parsed: any;
      try {
        parsed = JSON.parse(text);
      } catch {
        const m = text.match(/\{[\s\S]*\}/);
        if (!m) throw new Error("Gemini returned non-JSON");
        parsed = JSON.parse(m[0]);
      }
      const answer = typeof parsed?.answer === "string" ? parsed.answer.trim() : "";
      if (!answer) throw new Error("Gemini returned empty answer");
      return json({ answer });
    }

    return json({ error: true, message: "unknown task" }, 400);
  } catch (e) {
    // Log details server-side; return a generic message to the client.
    console.error("kaptaan-agent error:", e);
    return json({ error: "AI error" }, 500);
  }
};
