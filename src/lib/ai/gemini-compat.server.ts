import { generateChatCompletion } from "@lovable.dev/ai-gateway";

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

  const messages = [
    { role: "system" as const, content: system + (wantsJson ? "\n\nReturn JSON only." : "") },
    ...body.contents.map((c) => ({
      role: (c.role === "model" ? "assistant" : "user") as "user",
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
        model: "google/gemini-2.5-flash",
        messages,
        temperature: body.generationConfig?.temperature ?? null,
        ...(wantsJson ? { response_format: { type: "json_object" as const } } : {}),
      },
      init.signal ? { signal: init.signal } : {},
    );
    const content = res.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content : "";
    const payload = { candidates: [{ content: { parts: [{ text }] } }] };
    return { ok: true, status: 200, json: async () => payload, text: async () => JSON.stringify(payload) };
  } catch (e) {
    console.error("AI gateway error:", e);
    const msg = e instanceof Error ? e.message : "AI error";
    return { ok: false, status: 502, json: async () => ({ error: msg }), text: async () => msg };
  }
}
