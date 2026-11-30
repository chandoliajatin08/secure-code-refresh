import { GatewayError, generateChatCompletion, type GeminiChatMessage } from "@lovable.dev/ai-gateway";

/**
 * Accepts the Gemini generateContent request shape the prompt modules were
 * written against and runs it through the Lovable AI Gateway instead, so no
 * provider key ever lives in the app. Returns a fetch-like response whose JSON
 * mirrors Gemini's `candidates[0].content.parts[0].text`.
 */
type GeminiPart = { text?: string; inline_data?: { mime_type: string; data: string } };
type GeminiBody = {
  systemInstruction?: { parts: GeminiPart[] };
  contents: { role: string; parts: GeminiPart[] }[];
  generationConfig?: { responseMimeType?: string; temperature?: number };
};

export async function geminiFetch(_url: string, init: { body?: string; signal?: AbortSignal }) {
  const body = JSON.parse(init.body ?? "{}") as GeminiBody;
  const system = (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join("\n");
  const wantsJson = body.generationConfig?.responseMimeType === "application/json";

  const messages: GeminiChatMessage[] = [
    { role: "system" as const, content: system + (wantsJson ? "\n\nReturn JSON only." : "") },
    ...body.contents.map((c) => ({
      role: c.role === "model" ? "assistant" as const : "user" as const,
      content: c.parts.map((p) =>
        p.inline_data
          ? {
              type: "image_url" as const,
              image_url: { url: `data:${p.inline_data.mime_type};base64,${p.inline_data.data}` },
            }
          : { type: "text" as const, text: p.text ?? "" },
      ),
    })),
  ];

  try {
    const res = await generateChatCompletion(
      {
        model: "google/gemini-3.8-flash",
        messages,
        temperature: body.generationConfig?.temperature ?? null,
        ...(wantsJson ? { response_format: { type: "json_object" as const } } : {}),
      },
      init.signal ? { signal: init.signal } : {},
    );
    const content = res.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content : "";
    if (!text.trim()) throw new Error("AI returned no usable answer");
    const payload = { candidates: [{ content: { parts: [{ text }] } }] };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  } catch (e) {
    const status = e instanceof GatewayError ? e.httpStatus ?? 502 : 502;
    console.error("AI gateway failure:", e instanceof GatewayError ? { code: e.code, ids: e.ids, recovery: e.recovery } : e);
    const msg = "AI request failed";
    return { ok: false, status, json: async () => ({ error: msg }), text: async () => msg };
  }
}
