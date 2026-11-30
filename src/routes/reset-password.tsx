import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, Lock, ShipWheel } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { kaptaanHead } from "@/lib/page-head";

export const Route = createFileRoute("/reset-password")({
  ssr: false,
  head: () => ({ meta: [...kaptaanHead("Naya password — Kaptaan", "Apne Kaptaan account ka password surakshit tareeke se badlo.").meta, { name: "robots", content: "noindex" }] }),
  component: ResetPassword,
});

function ResetPassword() {
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // The recovery link signs the user in with a short-lived session.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY" || event === "SIGNED_IN") setReady(true);
    });
    supabase.auth.getSession().then(({ data }) => {
      if (data.session) setReady(true);
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 6) return setError("Password kam se kam 6 akshar ka ho");
    if (password !== confirm) return setError("Dono password same nahi hain");
    setBusy(true);
    setError(null);
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) return setError("Password update nahi hua. Link purana ho sakta hai — dobara reset karo.");
    navigate({ to: "/chat", replace: true });
  }

  return (
    <div className="flex min-h-dvh items-center justify-center bg-navy px-6">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-saffron/15">
            <ShipWheel className="text-saffron" size={24} />
          </div>
          <h1 className="text-xl font-extrabold text-navy">Naya password banao</h1>
        </div>
        {!ready ? (
          <p className="text-[14px] text-navy/70">Reset link check ho raha hai… Agar ye page email ke link se nahi khula, to login page se dobara "Password bhool gaye?" dabao.</p>
        ) : (
          <>
            {[{ v: password, set: setPassword, label: "Naya password", ac: "new-password" }, { v: confirm, set: setConfirm, label: "Password fir se", ac: "new-password" }].map((f) => (
              <label key={f.label} className="mt-3 block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-navy/60">{f.label}</span>
                <div className="relative mt-1">
                  <Lock size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-navy/40" />
                  <input type="password" autoComplete={f.ac} value={f.v} onChange={(e) => f.set(e.target.value)} disabled={busy}
                    className="h-12 w-full rounded-xl border border-transparent bg-navy/5 pl-10 pr-3 text-[15px] text-navy outline-hidden transition focus:border-saffron focus:bg-white focus:ring-2 focus:ring-saffron/30" />
                </div>
              </label>
            ))}
            {error && <p className="mt-3 rounded-lg bg-overdue/10 px-3 py-2 text-[13px] text-overdue">{error}</p>}
            <button type="submit" disabled={busy} className="mt-6 flex h-12 w-full items-center justify-center rounded-xl bg-saffron text-[15px] font-bold text-white shadow-md disabled:opacity-70">
              {busy ? <Loader2 size={20} className="animate-spin" /> : "Password save karo"}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
