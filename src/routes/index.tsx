import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/")({
  ssr: false,
  component: IndexRedirect,
});

function IndexRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    let cancelled = false;
    supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      navigate({ to: data.session ? "/chat" : "/auth", replace: true });
    });
    return () => { cancelled = true; };
  }, [navigate]);
  return (
    <div className="flex min-h-dvh items-center justify-center bg-navy">
      <div className="h-8 w-8 animate-spin rounded-full border-2 border-white/20 border-t-saffron" />
    </div>
  );
}
