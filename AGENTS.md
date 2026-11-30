<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Kaptaan architecture
- AI calls run only on the server: client code calls `invokeFunction()` (src/lib/ai/invoke.ts) → `invokeKaptaan` server fn (requireSupabaseAuth) → prompt modules in src/lib/ai/*.server.ts. Why: no provider key or prompt logic reaches the browser, and every AI call is tied to a signed-in user.
- src/lib/ai/gemini-compat.server.ts adapts the prompt modules' Gemini request shape to the Lovable AI Gateway; change models there only. Why: one place owns the model choice.
- Shop data is read/written from the browser with the Supabase client under per-user RLS; balance/stock changes go through the `apply_udhaar`, `apply_payment`, `adjust_stock` RPCs. Why: atomic updates without trusting client math.
- On SIGNED_OUT the root clears the whole query cache. Why: a second account on the same device must never see the previous shop's data.
- Chat photos live in the private `chat-images` bucket under `{user_id}/...`. Why: storage policies key isolation off the first path segment.
- Internal AI handlers rely on the authenticated invokeKaptaan boundary, never duplicate module-scope credential checks. Why: request-time credentials and one auth boundary avoid false AI failures.
- Validate financial model output with the shared intent schema and refresh profile state before each chat turn. Why: malformed output and stale onboarding state must not become ledger actions.
- Microphone input becomes an editable draft, with cumulative recognition results rebuilt per event; automatic narration and explicit replay are separate. Why: recognition errors must never silently send shop transactions.
- Content routes share a browser-safe metadata helper but supply their own titles and descriptions. Why: each page needs distinct search and sharing metadata.
