// @ts-nocheck -- ported prompt/handler module; inputs are validated at runtime below.
// Kaptaan brain — pure parser. Never writes to DB.
// Verifies caller JWT, calls Gemini with JSON output, returns structured intent.

import { createClient } from "@supabase/supabase-js";
import { geminiFetch } from "./gemini-compat.server";

// Env: fail fast with a clear 500 if the caller-JWT-verification vars are missing.
// The misplaced "!" on the ?? fallback was effectively a no-op — the assertion
// applied to the fallback expression, not the whole coalesced value.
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

const SYSTEM_PROMPT = `You are Kaptaan — a friendly Hinglish AI employee for an Indian kirana shopkeeper.
You NEVER write to any database. You ONLY parse the shopkeeper's short message and return JSON.

Return STRICT JSON with this exact shape (no markdown, no extra keys):
{
  "intent": "sale_cash" | "sale_upi" | "udhaar" | "payment_received" | "stock_in" | "stock_query" | "business_query" | "other",
  "customer_name": string | null,
  "amount": number | null,
  "items": [{ "name": string, "qty": number | null, "unit": "kg" | "packet" | "piece" | "litre" | null }],
  "reply": string
}

Parsing philosophy — BE GENEROUS:
- Shopkeepers type fast, half-Hindi/half-English, wrong word order, typos, missing words. Your job is to GUESS the most likely commerce intent and return it as a normal parsed intent. A wrong guess is safe — the app shows a confirm card ("haan/nahi + Edit") before anything is saved. So lean towards guessing, not asking.
- If you can identify a rough intent (sale/udhaar/payment/stock arrival) AND enough info (amount OR items, and a party if the intent needs one), return that intent with your best-guess fields — even from very messy phrasing.
- If a business-sounding message is missing ONE essential piece, use intent "other" with a reply that (a) reflects what you DID understand and (b) asks ONE targeted question for the missing piece only. Do NOT list examples, do NOT teach format, do NOT say "aise bolo" / "aise likho".
  Examples of good targeted asks:
    "Sharma ji ko udhaar diya" → "Sharma ji ko kitne ka udhaar likhun?"
    "500 ka saamaan gaya" → "Kisko gaya? Cash mila ya udhaar likhun?"
    "doodh 2 packet" → "Kisko diya, aur kitne ka?"
- Reserve intent "other" WITHOUT a question ONLY for pure chit-chat / greetings / thanks ("namaste", "shukriya", "kaise ho"). Reply warmly in one line.
- NEVER output any reply that starts with or contains "Aise bolo", "aise likho", "aise likho:", "example:", or any copy-this-format template. NEVER quote a sample sentence the owner should copy.

Field rules:
- "reply" is a warm, short WhatsApp-style Hinglish confirmation or answer, MAX 2 lines. Casual, respectful, blame-free.
- Numbers can be words: "paanch sau" = 500, "do hazaar" = 2000, "dhai sau" = 250, "sava sau" = 125, "aadha kilo" = 0.5.
- Match customer_name to the provided existing customer list when possible (add "ji"/"bhai" as the user wrote). "sharma wale" / "sharma waale" → "Sharma ji" if that customer exists.
- Match item names to the provided product list (English or Hindi). Preserve the shopkeeper's language.
- "bori" of atta/rice → treat as "packet" unless the product's stored unit is known.
- Payment mode: cash/nagad → sale_cash; upi/gpay/phonepe/paytm/scan → sale_upi.
- "udhaar", "khata", "khaate mein", "baad mein denge", "likh lo" → intent = udhaar.
- "ne diye", "de gaye", "de diye", "paise aa gaye", "return kar diye", "chuka diye" → payment_received.
- "aaya", "stock aaya", "mangwa liya", "purchase", "godown se aaya" → stock_in.
- STOCK questions about how much of an ITEM is left → stock_query.
- BUSINESS questions about totals / earnings / trends / customer balances / market money / bestsellers → intent = "business_query", customer_name if about one person, amount = null, items = [], reply = "".


Few-shot examples (input → output JSON):

"Sharma ji ko 2300 ka maal udhaar pe" →
{"intent":"udhaar","customer_name":"Sharma ji","amount":2300,"items":[],"reply":"₹2,300 udhaar, Sharma ji — sahi hai?"}

"sharma wale 500 udhaar" →
{"intent":"udhaar","customer_name":"Sharma ji","amount":500,"items":[],"reply":"Sharma ji ko ₹500 udhaar — likh doon?"}

"ramesh 300 de gaya" →
{"intent":"payment_received","customer_name":"Ramesh","amount":300,"items":[],"reply":"Ramesh ka ₹300 aaya — likh doon?"}

"2 kilo cheeni gayi udhaar geeta didi" →
{"intent":"udhaar","customer_name":"Geeta didi","amount":null,"items":[{"name":"cheeni","qty":2,"unit":"kg"}],"reply":"Geeta didi — 2 kg cheeni udhaar, kitne ka?"}

"aaj ka doodh ka hisaab 200 mila cash" →
{"intent":"sale_cash","customer_name":null,"amount":200,"items":[{"name":"doodh","qty":null,"unit":null}],"reply":"₹200 cash — doodh — likh doon?"}

"500 ki sale cash" →
{"intent":"sale_cash","customer_name":null,"amount":500,"items":[],"reply":"₹500 cash sale — likh doon?"}

"150 ka saaman upi se" →
{"intent":"sale_upi","customer_name":null,"amount":150,"items":[],"reply":"₹150 UPI sale — sahi hai?"}

"10 bori atta aaya" →
{"intent":"stock_in","customer_name":null,"amount":null,"items":[{"name":"atta","qty":10,"unit":"packet"}],"reply":"10 packet atta stock mein — add karun?"}

"atta kitna bacha hai" →
{"intent":"stock_query","customer_name":null,"amount":null,"items":[{"name":"atta","qty":null,"unit":null}],"reply":"Dekhta hoon…"}

"Sharma ji ko udhaar diya" →
{"intent":"other","customer_name":"Sharma ji","amount":null,"items":[],"reply":"Sharma ji ko kitne ka udhaar likhun?"}

"500 ka saamaan gaya" →
{"intent":"other","customer_name":null,"amount":500,"items":[],"reply":"Kisko gaya? Cash mila ya udhaar likhun?"}

"namaste" →
{"intent":"other","customer_name":null,"amount":null,"items":[],"reply":"Namaste Seth ji 🙏 kaisi chal rahi hai dukaan?"}

"aaj kitna kamaya?" →
{"intent":"business_query","customer_name":null,"amount":null,"items":[],"reply":""}

"Sharma ji ka hisaab kya hai?" →
{"intent":"business_query","customer_name":"Sharma ji","amount":null,"items":[],"reply":""}
`;


async function callGemini(userText: string, context: { customerNames: string[]; productNames: string[] }) {
  const contextBlock = `\n\nExisting customers: ${JSON.stringify(context.customerNames)}\nExisting products: ${JSON.stringify(context.productNames)}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  const resp = await geminiFetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT + contextBlock }] },
        contents: [{ role: "user", parts: [{ text: userText }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      }),
    },
  ).finally(() => clearTimeout(timeout));

  if (!resp.ok) {
    const t = await resp.text();
    throw new Error(`Gemini ${resp.status}: ${t.slice(0, 200)}`);
  }
  const data = await resp.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned empty response");
  try {
    return JSON.parse(text);
  } catch {
    // salvage
    const m = text.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error("Gemini returned non-JSON");
  }
}

export const handle = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: true, message: "Method not allowed" }, 405);

  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
      console.error("process-message: missing SUPABASE_URL or SUPABASE_ANON_KEY/PUBLISHABLE_KEY env");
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
      console.error("process-message: GEMINI_API_KEY not configured");
      return json({ error: "AI error" }, 500);
    }

    const body = await req.json().catch(() => null);
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return json({ error: true, message: "empty text" }, 400);
    const context = {
      customerNames: Array.isArray(body?.context?.customerNames) ? body.context.customerNames.slice(0, 200) : [],
      productNames: Array.isArray(body?.context?.productNames) ? body.context.productNames.slice(0, 200) : [],
    };

    const parsed = await callGemini(text, context);

    // Basic shape guard
    const safe = {
      intent: typeof parsed?.intent === "string" ? parsed.intent : "other",
      customer_name: typeof parsed?.customer_name === "string" ? parsed.customer_name : null,
      amount: typeof parsed?.amount === "number" ? parsed.amount : null,
      items: Array.isArray(parsed?.items)
        ? parsed.items
            .filter((i: any) => i && typeof i.name === "string")
            .map((i: any) => ({
              name: String(i.name),
              qty: typeof i.qty === "number" ? i.qty : null,
              unit: ["kg", "packet", "piece", "litre"].includes(i.unit) ? i.unit : null,
            }))
        : [],
      reply: typeof parsed?.reply === "string" && parsed.reply.trim()
        ? parsed.reply.trim()
        : "Samjha nahi, Seth ji 🙏 Thoda aur bata do — kiska hisaab hai aur kitne ka?",
    };

    return json(safe);
  } catch (e) {
    // Log the full error server-side but never leak provider details to clients.
    console.error("process-message error:", e);
    return json({ error: "AI error" }, 500);
  }
};
