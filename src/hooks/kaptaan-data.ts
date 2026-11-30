import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type Profile = {
  id: string;
  shop_name: string | null;
  owner_name: string | null;
  shop_type: "kirana" | "general" | "hardware" | "medical" | "other" | null;
  upi_id: string | null;
  phone: string | null;
  approval_threshold: number | null;
  onboarding_complete: boolean;
  onboarding_step: number;
};

export type Message = {
  id: string;
  sender: "owner" | "kaptaan" | "system";
  text: string;
  created_at: string;
};

export type Customer = {
  id: string;
  name: string;
  phone: string;
  balance: number;
  oldest_unpaid_date: string | null;
  created_at: string;
};

export type Product = {
  id: string;
  name: string;
  name_hindi: string | null;
  stock: number;
  unit: "kg" | "packet" | "piece" | "litre";
  price: number | null;
  price_floor: number | null;
  min_stock: number;
  created_at: string;
};

export type LedgerEntry = {
  id: string;
  type: "sale" | "udhaar" | "payment" | "counter_sales";
  customer_id: string | null;
  amount: number;
  items: string | null;
  payment_mode: "cash" | "upi" | "pending";
  created_at: string;
};

export type Reminder = {
  id: string;
  customer_id: string;
  amount: number;
  message: string;
  status: "pending" | "sent" | "paid" | "dismissed";
  created_at: string;
};

export function useProfile() {
  return useQuery({
    queryKey: ["profile"],
    queryFn: async (): Promise<Profile | null> => {
      const { data, error } = await supabase.from("profiles").select("*").maybeSingle();
      if (error) throw error;
      return data as Profile | null;
    },
    staleTime: 30_000,
  });
}

/** Newest N messages (default 50), oldest→newest. Cursor pagination for older
 *  history is handled at the component layer via fetchOlderMessages. */
export function useMessages(limit = 50) {
  return useQuery({
    queryKey: ["messages", limit],
    queryFn: async (): Promise<Message[]> => {
      const { data, error } = await supabase
        .from("messages")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data as Message[]).slice().reverse();
    },
  });
}

/** Cursor-based "load older": fetch 50 messages strictly OLDER than the given ISO
 *  timestamp. Used to grow the chat history without re-refetching the base window. */
export async function fetchOlderMessages(beforeIso: string): Promise<Message[]> {
  const { data, error } = await supabase
    .from("messages")
    .select("*")
    .lt("created_at", beforeIso)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  return (data as Message[]).slice().reverse();
}

export function useCustomers() {
  return useQuery({
    queryKey: ["customers"],
    queryFn: async (): Promise<Customer[]> => {
      const { data, error } = await supabase
        .from("customers")
        .select("*")
        .order("balance", { ascending: false });
      if (error) throw error;
      return data as Customer[];
    },
  });
}

export function useProducts() {
  return useQuery({
    queryKey: ["products"],
    queryFn: async (): Promise<Product[]> => {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as Product[];
    },
  });
}

export function useTodayLedger() {
  return useQuery({
    queryKey: ["ledger", "recent"],
    queryFn: async (): Promise<LedgerEntry[]> => {
      // last 8 days worth of entries — component filters "today" vs "older"
      const { data, error } = await supabase
        .from("ledger_entries")
        .select("*")
        .gte("created_at", new Date(Date.now() - 8 * 86400000).toISOString())
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as LedgerEntry[];
    },
  });
}

export function useReminders() {
  return useQuery({
    queryKey: ["reminders"],
    queryFn: async (): Promise<Reminder[]> => {
      const { data, error } = await supabase
        .from("reminders")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as Reminder[];
    },
  });
}

/** Whether today (IST) has already been closed (a day_close agent_event exists). */
export function useDayClosedToday() {
  return useQuery({
    queryKey: ["agent_events", "day_close"],
    queryFn: async (): Promise<boolean> => {
      const { istDate } = await import("@/lib/kaptaan");
      const { todayIST } = await import("@/lib/utils");
      const date = todayIST();
      const { data, error } = await supabase
        .from("agent_events")
        .select("id,created_at")
        .eq("kind", "day_close")
        .gte("created_at", new Date(Date.now() - 2 * 86400000).toISOString())
        .order("created_at", { ascending: false });
      if (error) throw error;
      return (data ?? []).some((r: any) => istDate(r.created_at) === date);
    },
    staleTime: 10_000,
  });
}

export type AgentEvent = {
  id: string;
  kind: "day_close" | "reminder_draft" | "restock_draft" | "stock_check" | "festival_tip" | "ondc_order";
  title: string;
  body: string | null;
  payload: Record<string, unknown> | null;
  status: "draft" | "needs_approval" | "done" | "dismissed";
  created_at: string;
};

/** Latest agent activity feed (all kinds), newest first. */
export function useAgentEvents(limit = 15) {
  return useQuery({
    queryKey: ["agent_events", "feed", limit],
    queryFn: async (): Promise<AgentEvent[]> => {
      const { data, error } = await supabase
        .from("agent_events")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw error;
      return (data ?? []) as AgentEvent[];
    },
  });
}
