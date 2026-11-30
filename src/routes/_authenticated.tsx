import { createFileRoute, Outlet, redirect, Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ShipWheel, MessageCircle, Store, Info, LogOut, Volume2, VolumeX, Handshake } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useVoiceEnabled } from "@/lib/kaptaan-voice";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    // getSession() reads the persisted session synchronously (no network round-trip)
    // — much faster than getUser() for a client-only route gate that runs on every
    // navigation. getUser() is still used for privileged server-side checks.
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session?.user) throw redirect({ to: "/auth" });
    return { user: data.session.user };
  },
  component: AuthedShell,
});

function AuthedShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const routeCtx = Route.useRouteContext();
  const userId = routeCtx?.user?.id ?? null;
  const [voiceOn, setVoiceOn] = useVoiceEnabled(userId);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  async function handleLogout() {
    setMenuOpen(false);
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  const path = location.pathname;
  const onChat = path.startsWith("/chat");
  const onDukaan = path.startsWith("/dukaan");
  const onBazaar = path.startsWith("/bazaar");

  return (
    <div className="phone-frame flex min-h-dvh flex-col bg-white">
      {/* Header */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 bg-navy px-4 text-white">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10">
          <ShipWheel size={20} className="text-saffron" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-tight">Kaptaan</p>
          <p className="truncate text-[11px] text-white/60">Aapka AI employee</p>
        </div>
        {onChat && (
          <button
            onClick={() => setVoiceOn(!voiceOn)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 hover:bg-white/10"
            aria-label="Kaptaan ki awaaz"
            title="Kaptaan ki awaaz"
          >
            {voiceOn ? <Volume2 size={20} /> : <VolumeX size={20} />}
          </button>
        )}
        <div className="relative" ref={menuRef}>
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/80 hover:bg-white/10"
            aria-label="Menu"
          >
            <Info size={20} />
          </button>
          {menuOpen && (
            <div className="absolute right-0 top-11 w-40 overflow-hidden rounded-xl border border-black/5 bg-white shadow-2xl">
              <button
                onClick={handleLogout}
                className="flex w-full items-center gap-2 px-3 py-3 text-left text-[14px] font-medium text-navy hover:bg-navy/5"
              >
                <LogOut size={16} />
                Logout
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Scrollable content */}
      <main className="flex-1 overflow-y-auto pb-[68px]">
        <Outlet />
      </main>

      {/* Bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-30 mx-auto flex h-[68px] max-w-[480px] items-stretch border-t border-black/5 bg-white">
        <TabButton to="/chat" active={onChat} icon={<MessageCircle size={22} />} label="Chat" />
        <TabButton to="/dukaan" active={onDukaan} icon={<Store size={22} />} label="Dukaan" />
        <TabButton to="/bazaar" active={onBazaar} icon={<Handshake size={22} />} label="Bazaar" />
      </nav>
    </div>
  );
}

function TabButton({
  to, active, icon, label,
}: { to: "/chat" | "/dukaan" | "/bazaar"; active: boolean; icon: React.ReactNode; label: string }) {
  return (
    <Link
      to={to}
      className="relative flex flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold transition-colors duration-200"
      style={{ color: active ? "var(--saffron)" : "oklch(0.45 0.02 260)" }}
    >
      {icon}
      <span>{label}</span>
      {active && (
        <span
          className="absolute bottom-1 h-1 w-1 rounded-full"
          style={{ backgroundColor: "var(--saffron)" }}
        />
      )}
    </Link>
  );
}
