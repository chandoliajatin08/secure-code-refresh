import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Indian digit-grouping currency formatter. Always uses en-IN so numbers
 * read like ₹2,300 / ₹1,24,500 / ₹12,45,000 — never US grouping.
 */
export function formatINR(n: number | null | undefined): string {
  const value = Number.isFinite(n as number) ? (n as number) : 0;
  const formatted = new Intl.NumberFormat("en-IN", {
    maximumFractionDigits: 0,
  }).format(Math.round(value));
  return `₹${formatted}`;
}

/**
 * Casual Hinglish relative-time labels used across chat, ledger and reminders.
 */
export function relativeTimeHindi(date: Date | string | number): string {
  const d = date instanceof Date ? date : new Date(date);
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return "abhi";
  if (diffMin < 60) return `${diffMin} min pehle`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} ghante pehle`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "kal";
  if (diffDay < 30) return `${diffDay} din pehle`;
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "long" });
}

/**
 * Normalize any Indian phone entry to +91XXXXXXXXXX.
 * Returns null for anything that isn't a valid 10-digit Indian mobile
 * starting with 6-9. Used everywhere phone numbers enter the app.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const digits = String(input).replace(/\D/g, "");
  let ten: string | null = null;
  if (digits.length === 10) ten = digits;
  else if (digits.length === 12 && digits.startsWith("91")) ten = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) ten = digits.slice(1);
  else if (digits.length === 13 && digits.startsWith("091")) ten = digits.slice(3);
  if (!ten) return null;
  if (!/^[6-9]\d{9}$/.test(ten)) return null;
  return `+91${ten}`;
}

/** Pretty-print a stored +91XXXXXXXXXX as "+91 98765 43210". */
export function formatPhoneDisplay(p: string | null | undefined): string {
  if (!p) return "";
  const norm = normalizePhone(p) ?? p;
  const m = /^\+91(\d{5})(\d{5})$/.exec(norm);
  return m ? `+91 ${m[1]} ${m[2]}` : norm;
}

/** Today's date in Asia/Kolkata as a YYYY-MM-DD string, device-tz safe. */
export function todayIST(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Build a real wa.me link (phone in international format, no + sign). */
export function waLink(phone: string, message: string): string {
  const norm = normalizePhone(phone) ?? phone;
  const digits = norm.replace(/^\+/, "");
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}
