import { invokeKaptaan } from "./kaptaan.functions";

type Name = "process-message" | "kaptaan-agent" | "kaptaan-bazaar" | "kaptaan-vision";

/** Drop-in for supabase.functions.invoke: returns { data, error }. */
export async function invokeFunction<T = any>(
  name: Name,
  opts: { body: Record<string, unknown> },
): Promise<{ data: T | null; error: Error | null }> {
  try {
    const { status, text } = await invokeKaptaan({ data: { name, body: opts.body } });
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = null; }
    if (status >= 400) {
      const msg = (json && typeof json["message"] === "string" ? json["message"] : null) ?? "AI error";
      return { data: null, error: new Error(msg) };
    }
    return { data: json as T, error: null };
  } catch (e) {
    return { data: null, error: e instanceof Error ? e : new Error("AI error") };
  }
}
