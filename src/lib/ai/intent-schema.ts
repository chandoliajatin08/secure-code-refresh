import { z } from "zod";

/** Reject malformed model output rather than turning it into a financial action. */
export const parsedIntentSchema = z.object({
  intent: z.enum(["sale_cash", "sale_upi", "udhaar", "payment_received", "stock_in", "stock_query", "business_query", "other"]),
  customer_name: z.string().trim().min(1).nullable(),
  amount: z.number().finite().positive().nullable(),
  items: z.array(z.object({
    name: z.string().trim().min(1),
    qty: z.number().finite().positive().nullable(),
    unit: z.enum(["kg", "packet", "piece", "litre"]).nullable(),
  })).max(100),
  reply: z.string().max(1500),
});