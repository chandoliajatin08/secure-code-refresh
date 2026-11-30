import { createFileRoute, useNavigate, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { ShipWheel, Loader2, Mail, Lock, Eye, EyeOff, ArrowRight } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable";
import { cn } from "@/lib/utils";
import { kaptaanHead } from "@/lib/page-head";


export const Route = createFileRoute("/auth")({
  head: () => kaptaanHead("Login — Kaptaan", "Kaptaan mein login karo ya apni dukaan ka naya account banao."),
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) throw redirect({ to: "/chat" });
  },
  component: AuthScreen,
});

type Mode = "login" | "register";
type Errors = { email?: string; password?: string; confirm?: string; form?: string; info?: string };

function AuthScreen() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [needsConfirm, setNeedsConfirm] = useState(false);


  async function resendConfirmation() {
    if (!email.trim()) { setErrors({ email: "Pehle email likho" }); return; }
    setBusy(true);
    const { error } = await supabase.auth.resend({
      type: "signup",
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    setErrors(error ? { form: "Email nahi bhej paaye. Thodi der baad try karo." } : { info: "Confirm link dobara bhej diya ✅ Inbox check karo." });
  }

  async function sendReset() {
    if (!email.trim()) { setErrors({ email: "Pehle email likho, phir 'Password bhool gaye' dabao" }); return; }
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setBusy(false);
    setErrors(error ? { form: "Reset link nahi bhej paaye. Thodi der baad try karo." } : { info: "Password reset link email par bhej diya ✅" });
  }




  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const errs: Errors = {};
    if (!email.trim()) errs.email = "Ye bharna zaroori hai";
    if (!password) errs.password = "Ye bharna zaroori hai";
    else if (password.length < 6) errs.password = "Password kam se kam 6 akshar ka ho";
    if (mode === "register") {
      if (!confirm) errs.confirm = "Ye bharna zaroori hai";
      else if (confirm !== password) errs.confirm = "Dono password same nahi hain";
    }
    if (Object.keys(errs).length) { setErrors(errs); return; }

    setBusy(true);
    setErrors({});
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        if (error) {
          const msg = error.message.toLowerCase();
          if (msg.includes("not confirmed")) {
            setNeedsConfirm(true);
            setErrors({ form: "Email abhi confirm nahi hua. Inbox (aur spam) mein link kholo, ya neeche se dobara bhejo." });
          } else if (msg.includes("rate") || error.status === 429) {
            setErrors({ form: "Bahut zyada koshish ho gayi. Thodi der baad try karo." });
          } else {
            setErrors({ form: "Email ya password galat hai" });
          }
          return;
        }
        navigate({ to: "/chat", replace: true });
      } else {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (error) {
          const msg = error.message.toLowerCase();
          if (msg.includes("already") || msg.includes("registered") || msg.includes("exists")) {
            setErrors({ email: "Is email se account pehle se hai — login karo" });
          } else {
            setErrors({ form: error.message });
          }
          return;
        }
        if (data.session) {
          navigate({ to: "/chat", replace: true });
          return;
        }
        // Email confirmation is on: the account exists but isn't signed in yet.
        setMode("login");
        setNeedsConfirm(true);
        setErrors({ info: "Account ban gaya ✅ Email mein aaya link kholo, phir yahan login karo." });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative min-h-dvh w-full overflow-hidden bg-navy phone-frame">
      {/* Background scene */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {/* Saffron radial glow top-center */}
        <div
          className="absolute left-1/2 top-0 h-72 w-72 -translate-x-1/2 -translate-y-1/3 rounded-full blur-3xl"
          style={{ background: "rgba(255,153,51,0.25)" }}
        />
        {/* Blue glow bottom-right */}
        <div
          className="absolute -bottom-24 -right-16 h-80 w-80 rounded-full blur-3xl"
          style={{ background: "rgba(49,81,138,0.5)" }}
        />
        {/* Dotted grid overlay */}
        <div
          className="absolute inset-0 opacity-40"
          style={{
            backgroundImage:
              "radial-gradient(rgba(255,255,255,0.10) 1px, transparent 1px)",
            backgroundSize: "24px 24px",
          }}
        />
        {/* Rotating ship wheel top-right */}
        <div className="absolute -right-16 -top-16 animate-[spin_90s_linear_infinite]">
          <ShipWheel size={280} strokeWidth={0.75} style={{ color: "rgba(255,255,255,0.05)" }} />
        </div>
      </div>

      <div className="relative flex min-h-dvh flex-col items-center justify-center px-6 py-10">
        {/* Brand block */}
        <div className="relative flex flex-col items-center">
          <div className="relative">
            <div
              className="absolute inset-0 -m-4 rounded-full blur-2xl"
              style={{ background: "rgba(255,153,51,0.45)" }}
              aria-hidden
            />
            <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl bg-white shadow-xl">
              <ShipWheel
                size={44}
                strokeWidth={2.25}
                className="text-saffron animate-[spin_30s_linear_infinite]"
              />
            </div>
          </div>
          <h1 className="mt-5 text-[34px] font-extrabold leading-none text-white">Kaptaan</h1>
          <p className="mt-1.5 text-[15px] italic text-saffron">Har dukaan ka Kaptaan</p>
          <p className="mt-2 max-w-xs text-center text-[12.5px] text-white/55">
            Aapki dukaan ka AI captain — udhaar, stock, sab yaad rakhe
          </p>
        </div>

        {/* Card */}
        <form
          onSubmit={handleSubmit}
          className="mt-7 w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl"
        >
          {/* Segmented switch */}
          <div className="mb-5 grid grid-cols-2 gap-1 rounded-full bg-navy/5 p-1">
            {(["login", "register"] as Mode[]).map((m) => (
              <button
                type="button"
                key={m}
                onClick={() => { if (busy) return; setMode(m); setErrors({}); setNeedsConfirm(false); }}
                className={cn(
                  "h-9 rounded-full text-[13.5px] font-semibold transition",
                  mode === m
                    ? "bg-white text-navy shadow-sm"
                    : "text-navy/55 hover:text-navy"
                )}
              >
                {m === "login" ? "Login" : "Naya account"}
              </button>
            ))}
          </div>

          <label className="block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
            Email
          </label>
          <div className="relative mt-1">
            <Mail size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-navy/40" />
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-12 w-full rounded-xl border border-transparent bg-navy/5 pl-10 pr-3 text-[15px] text-navy outline-none transition focus:border-saffron focus:bg-white focus:ring-2 focus:ring-saffron/30"
              placeholder="aap@dukaan.in"
              disabled={busy}
            />
          </div>
          {errors.email && <p className="mt-1 text-[13px] text-overdue">{errors.email}</p>}

          <label className="mt-4 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
            Password
          </label>
          <div className="relative mt-1">
            <Lock size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-navy/40" />
            <input
              type={showPw ? "text" : "password"}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="h-12 w-full rounded-xl border border-transparent bg-navy/5 pl-10 pr-11 text-[15px] text-navy outline-none transition focus:border-saffron focus:bg-white focus:ring-2 focus:ring-saffron/30"
              placeholder="••••••"
              disabled={busy}
            />
            <button
              type="button"
              onClick={() => setShowPw((v) => !v)}
              className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-navy/50 hover:text-navy"
              tabIndex={-1}
              aria-label={showPw ? "Hide password" : "Show password"}
            >
              {showPw ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          {errors.password && <p className="mt-1 text-[13px] text-overdue">{errors.password}</p>}
          {mode === "login" && (
            <div className="mt-2 text-right">
              <button type="button" onClick={sendReset} disabled={busy} className="text-[13px] font-semibold text-saffron hover:underline">
                Password bhool gaye?
              </button>
            </div>
          )}

          {mode === "register" && (
            <>
              <label className="mt-4 block text-[11px] font-semibold uppercase tracking-wide text-navy/60">
                Password fir se
              </label>
              <div className="relative mt-1">
                <Lock size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-navy/40" />
                <input
                  type={showPw ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className="h-12 w-full rounded-xl border border-transparent bg-navy/5 pl-10 pr-3 text-[15px] text-navy outline-none transition focus:border-saffron focus:bg-white focus:ring-2 focus:ring-saffron/30"
                  placeholder="••••••"
                  disabled={busy}
                />
              </div>
              {errors.confirm && <p className="mt-1 text-[13px] text-overdue">{errors.confirm}</p>}
            </>
          )}

          {errors.form && (
            <p className="mt-3 rounded-lg bg-overdue/10 px-3 py-2 text-[13px] text-overdue">
              {errors.form}
            </p>
          )}
          {errors.info && (
            <p className="mt-3 rounded-lg bg-saffron/10 px-3 py-2 text-[13px] text-navy">
              {errors.info}
            </p>
          )}
          {needsConfirm && mode === "login" && (
            <button type="button" onClick={resendConfirmation} disabled={busy} className="mt-2 text-[13px] font-semibold text-navy underline underline-offset-2">
              Confirm email dobara bhejo
            </button>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-6 flex h-12 w-full items-center justify-center gap-2 rounded-xl text-[15px] font-bold text-white shadow-md transition active:scale-[0.98] disabled:opacity-70"
            style={{ backgroundImage: "linear-gradient(135deg, #FF9933 0%, #E67E22 100%)" }}
          >
            {busy ? (
              <Loader2 size={20} className="animate-spin" />
            ) : (
              <>
                <span>{mode === "login" ? "Login karo" : "Account banao"}</span>
                <ArrowRight size={18} />
              </>
            )}
          </button>

          <div className="my-4 flex items-center gap-3">
            <div className="h-px flex-1 bg-navy/10" />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-navy/40">ya</span>
            <div className="h-px flex-1 bg-navy/10" />
          </div>

          <button
            type="button"
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              setErrors({});
              const result = await lovable.auth.signInWithOAuth("google", {
                redirect_uri: window.location.origin,
              });
              if (result.redirected) return;
              if (result.error) {
                setErrors({ form: "Google sign-in fail ho gaya. Fir se koshish karo." });
                setBusy(false);
                return;
              }
              navigate({ to: "/chat", replace: true });
            }}
            disabled={busy}
            className="flex h-12 w-full items-center justify-center gap-[10px] rounded-xl border border-[#747775] bg-white px-3 text-[14px] font-medium text-[#1F1F1F] transition hover:bg-[#F8F8F8] active:scale-[0.98] disabled:opacity-70"
          >
            <svg width="18" height="18" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg>
            <span>Continue with Google</span>
          </button>
        </form>


        <p className="mt-6 text-center text-[12.5px] text-white/50">
          🛡️ Aapka data sirf aapka hai — 100% private
        </p>
        <p className="mt-2 text-center text-[12px] text-white/40">
          Bharat ke 6.4 crore dukaandaaron ke liye 🇮🇳
        </p>
      </div>
    </div>
  );
}
