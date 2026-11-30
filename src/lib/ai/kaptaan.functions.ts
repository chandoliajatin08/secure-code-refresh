import { createServerFn } from "@tanstack/react-start";
import { getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const FUNCTION_NAMES = ["process-message", "kaptaan-agent", "kaptaan-bazaar", "kaptaan-vision"] as const;

/** Single signed-in entry point for every Kaptaan AI task. */
export const invokeKaptaan = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        name: z.enum(FUNCTION_NAMES),
        // Images arrive base64-encoded; cap the payload at ~8 MB.
        body: z.record(z.string(), z.unknown()).refine((b) => JSON.stringify(b).length < 8_000_000, "Payload too large"),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const auth = getRequestHeader("authorization") ?? "";
    const modules = {
      "process-message": () => import("./process-message.server"),
      "kaptaan-agent": () => import("./kaptaan-agent.server"),
      "kaptaan-bazaar": () => import("./kaptaan-bazaar.server"),
      "kaptaan-vision": () => import("./kaptaan-vision.server"),
    };
    const { handle } = await modules[data.name]();
    const res = await handle(
      new Request("http://internal/" + data.name, {
        method: "POST",
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: JSON.stringify(data.body),
      }),
    );
    // Serialize to a string so arbitrary JSON crosses the RPC boundary untouched.
    const text = await res.text();
    return { status: res.status, text };
  });
