CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  shop_name text,
  owner_name text,
  shop_type text CHECK (shop_type IN ('kirana','general','hardware','medical','other')) DEFAULT 'kirana',
  upi_id text,
  phone text,
  approval_threshold numeric DEFAULT 1000,
  onboarding_complete boolean NOT NULL DEFAULT false,
  onboarding_step int NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own profile select" ON public.profiles FOR SELECT TO authenticated USING ((select auth.uid()) = id);
CREATE POLICY "own profile insert" ON public.profiles FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = id);
CREATE POLICY "own profile update" ON public.profiles FOR UPDATE TO authenticated USING ((select auth.uid()) = id) WITH CHECK ((select auth.uid()) = id);
CREATE POLICY "own profile delete" ON public.profiles FOR DELETE TO authenticated USING ((select auth.uid()) = id);

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id) VALUES (NEW.id) ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE TABLE public.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  phone text NOT NULL CHECK (phone ~ '^\+91[6-9][0-9]{9}$'),
  balance numeric NOT NULL DEFAULT 0,
  oldest_unpaid_date date,
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.customers TO authenticated;
GRANT ALL ON public.customers TO service_role;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own customers select" ON public.customers FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own customers insert" ON public.customers FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own customers update" ON public.customers FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own customers delete" ON public.customers FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX customers_user_balance_idx ON public.customers (user_id, balance);

CREATE TABLE public.ledger_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  type text NOT NULL CHECK (type IN ('sale','udhaar','payment','counter_sales')),
  customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  items text CHECK (items IS NULL OR char_length(items) <= 2000),
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash','upi','pending')) DEFAULT 'cash',
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ledger_entries TO authenticated;
GRANT ALL ON public.ledger_entries TO service_role;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own ledger select" ON public.ledger_entries FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own ledger insert" ON public.ledger_entries FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own ledger update" ON public.ledger_entries FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own ledger delete" ON public.ledger_entries FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX ledger_user_created_idx ON public.ledger_entries (user_id, created_at DESC);
CREATE INDEX ledger_customer_idx ON public.ledger_entries (customer_id);

CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  name_hindi text,
  stock numeric NOT NULL DEFAULT 0,
  unit text NOT NULL CHECK (unit IN ('kg','packet','piece','litre')),
  price numeric,
  price_floor numeric CHECK (price_floor IS NULL OR price_floor >= 0),
  min_stock numeric NOT NULL DEFAULT 0,
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.products TO authenticated;
GRANT ALL ON public.products TO service_role;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own products select" ON public.products FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own products insert" ON public.products FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own products update" ON public.products FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own products delete" ON public.products FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX products_user_id_idx ON public.products (user_id, created_at DESC);

CREATE TABLE public.reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  amount numeric NOT NULL,
  message text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','sent','paid','dismissed')) DEFAULT 'pending',
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.reminders TO authenticated;
GRANT ALL ON public.reminders TO service_role;
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own reminders select" ON public.reminders FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own reminders insert" ON public.reminders FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own reminders update" ON public.reminders FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own reminders delete" ON public.reminders FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX reminders_user_customer_status_idx ON public.reminders (user_id, customer_id, status);
CREATE INDEX reminders_customer_idx ON public.reminders (customer_id);

CREATE TABLE public.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  sender text NOT NULL CHECK (sender IN ('owner','kaptaan','system')),
  text text NOT NULL CHECK (char_length(text) <= 8000),
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.messages TO authenticated;
GRANT ALL ON public.messages TO service_role;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own messages select" ON public.messages FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own messages insert" ON public.messages FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own messages update" ON public.messages FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own messages delete" ON public.messages FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX messages_user_created_idx ON public.messages (user_id, created_at DESC);

CREATE TABLE public.agent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL DEFAULT auth.uid(),
  kind text NOT NULL CHECK (kind IN ('day_close','reminder_draft','restock_draft','stock_check','festival_tip','ondc_order')),
  title text NOT NULL,
  body text,
  payload jsonb,
  status text NOT NULL CHECK (status IN ('draft','needs_approval','done','dismissed')) DEFAULT 'done',
  created_at timestamptz DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_events TO authenticated;
GRANT ALL ON public.agent_events TO service_role;
ALTER TABLE public.agent_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "own agent_events select" ON public.agent_events FOR SELECT TO authenticated USING ((select auth.uid()) = user_id);
CREATE POLICY "own agent_events insert" ON public.agent_events FOR INSERT TO authenticated WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own agent_events update" ON public.agent_events FOR UPDATE TO authenticated USING ((select auth.uid()) = user_id) WITH CHECK ((select auth.uid()) = user_id);
CREATE POLICY "own agent_events delete" ON public.agent_events FOR DELETE TO authenticated USING ((select auth.uid()) = user_id);
CREATE INDEX agent_events_user_created_idx ON public.agent_events (user_id, created_at DESC);
CREATE UNIQUE INDEX agent_events_dayclose_unique_idx
  ON public.agent_events (user_id, ((created_at AT TIME ZONE 'Asia/Kolkata')::date))
  WHERE kind = 'day_close';

CREATE OR REPLACE FUNCTION public.apply_udhaar(p_customer_id uuid, p_amount numeric, p_items text)
RETURNS numeric LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_new_balance numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'amount must be positive'; END IF;
  UPDATE public.customers
     SET balance = balance + p_amount,
         oldest_unpaid_date = COALESCE(oldest_unpaid_date, ((now() AT TIME ZONE 'Asia/Kolkata')::date))
   WHERE id = p_customer_id
   RETURNING balance INTO v_new_balance;
  IF v_new_balance IS NULL THEN RAISE EXCEPTION 'customer not found or not accessible'; END IF;
  INSERT INTO public.ledger_entries (type, customer_id, amount, payment_mode, items)
  VALUES ('udhaar', p_customer_id, p_amount, 'pending', p_items);
  RETURN v_new_balance;
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_payment(p_customer_id uuid, p_amount numeric, p_mode text)
RETURNS TABLE(applied numeric, new_balance numeric) LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_old numeric; v_applied numeric; v_new numeric;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'amount must be positive'; END IF;
  SELECT balance INTO v_old FROM public.customers WHERE id = p_customer_id FOR UPDATE;
  IF v_old IS NULL THEN RAISE EXCEPTION 'customer not found or not accessible'; END IF;
  v_applied := LEAST(p_amount, v_old);
  v_new := v_old - v_applied;
  UPDATE public.customers
     SET balance = v_new,
         oldest_unpaid_date = CASE WHEN v_new = 0 THEN NULL ELSE oldest_unpaid_date END
   WHERE id = p_customer_id;
  INSERT INTO public.ledger_entries (type, customer_id, amount, payment_mode)
  VALUES ('payment', p_customer_id, v_applied, p_mode);
  applied := v_applied;
  new_balance := v_new;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.adjust_stock(p_product_id uuid, p_delta numeric)
RETURNS public.products LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE v_row public.products;
BEGIN
  UPDATE public.products SET stock = GREATEST(0, stock + p_delta)
   WHERE id = p_product_id RETURNING * INTO v_row;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'product not found or not accessible'; END IF;
  RETURN v_row;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_udhaar(uuid, numeric, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.apply_payment(uuid, numeric, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_udhaar(uuid, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_payment(uuid, numeric, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric) TO authenticated;

CREATE POLICY "chat-images owner read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'chat-images' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY "chat-images owner insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'chat-images' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY "chat-images owner update" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'chat-images' AND (storage.foldername(name))[1] = (select auth.uid())::text)
  WITH CHECK (bucket_id = 'chat-images' AND (storage.foldername(name))[1] = (select auth.uid())::text);
CREATE POLICY "chat-images owner delete" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'chat-images' AND (storage.foldername(name))[1] = (select auth.uid())::text);