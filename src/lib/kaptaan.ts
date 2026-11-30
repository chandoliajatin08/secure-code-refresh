import { normalizePhone, todayIST } from "./utils";

/**
 * Parse "<name> <phone> <amount>".
 * The previous regex was greedy and swallowed the trailing amount into the
 * phone capture, so the canonical "Sharma ji 9876543210 2300" returned null.
 * Strategy: strip ₹/commas, take the LAST bare number as the amount, then in
 * the remaining prefix find the trailing digit-run (spaces/dashes/+ allowed)
 * that normalizes to a valid Indian phone. Everything before that is the name.
 *
 * Handles:
 *   "Sharma ji 9876543210 2300"
 *   "sharma ji  098765 43210  2300"
 *   "+91 98765 43210 2300"
 *   "Sharma ji 9876543210 2,300"   (comma stripped)
 *   "Sharma ji 9876543210 ₹2300"    (₹ stripped)
 */
export function parseCustomerLine(raw: string): {
  name: string;
  phone: string;
  amount: number;
} | null {
  const line = raw.trim().replace(/[₹,]/g, "").replace(/\s+/g, " ");
  if (!line) return null;
  // Last standalone number = amount.
  const amtMatch = line.match(/^(.*\S)\s+(\d+(?:\.\d+)?)$/);
  if (!amtMatch) return null;
  const beforeAmt = amtMatch[1] ?? "";
  const amount = Number(amtMatch[2]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  // Trailing digit/space/dash/+ run in the prefix = phone candidate.
  const phoneMatch = beforeAmt.match(/(\+?[\d][\d\s\-]{7,})$/);
  if (!phoneMatch) return null;
  const phone = normalizePhone(phoneMatch[1] ?? "");
  if (!phone) return null;
  const name = beforeAmt.slice(0, phoneMatch.index).trim();
  if (!name) return null;
  return { name, phone, amount };
}

const UNIT_MAP: Record<string, "kg" | "packet" | "piece" | "litre"> = {
  kg: "kg", kgs: "kg", kilo: "kg", kilos: "kg",
  packet: "packet", packets: "packet", pkt: "packet", pkts: "packet",
  piece: "piece", pieces: "piece", pc: "piece", pcs: "piece", nos: "piece", no: "piece",
  litre: "litre", litres: "litre", liter: "litre", liters: "litre", l: "litre", ltr: "litre",
};

/** "atta 25 kg 40" → { name:"atta", stock:25, unit:"kg", price:40 } */
export function parseItemLine(raw: string): {
  name: string;
  stock: number;
  unit: "kg" | "packet" | "piece" | "litre";
  price: number | null;
} | null {
  const line = raw.trim().replace(/[₹,]/g, "");
  if (!line) return null;
  const tokens = line.split(/\s+/);
  if (tokens.length < 3) return null;
  // Find first "quantity unit" pair
  let stock: number | null = null;
  let unit: "kg" | "packet" | "piece" | "litre" | null = null;
  let qtyIdx = -1;
  for (let i = 0; i < tokens.length - 1; i++) {
    const n = Number(tokens[i]);
    const u = UNIT_MAP[(tokens[i + 1] ?? "").toLowerCase()];
    if (Number.isFinite(n) && n > 0 && u) {
      stock = n; unit = u; qtyIdx = i; break;
    }
    // pattern "25kg"
    const combined = (tokens[i] ?? "").toLowerCase().match(/^(\d+(?:\.\d+)?)([a-z]+)$/);
    if (combined) {
      const cu = UNIT_MAP[combined[2] ?? ""];
      if (cu) { stock = Number(combined[1]); unit = cu; qtyIdx = i; break; }
    }
  }
  if (stock === null || !unit || qtyIdx < 0) return null;
  const nameTokens = tokens.slice(0, qtyIdx);
  if (nameTokens.length === 0) return null;
  const name = nameTokens.join(" ");
  // price = last numeric token after the unit
  const rest = tokens.slice(qtyIdx + ((tokens[qtyIdx] ?? "").match(/[a-z]/i) ? 1 : 2));
  let price: number | null = null;
  for (let i = rest.length - 1; i >= 0; i--) {
    const n = Number(rest[i]);
    if (Number.isFinite(n) && n > 0) { price = n; break; }
  }
  return { name, stock, unit, price };
}

/** Valid UPI VPA — bank handles may contain dots and hyphens (e.g. okhdfcbank, ok-axis). */
export function isValidUPI(s: string): boolean {
  return /^[\w.\-]+@[a-zA-Z0-9.\-]+$/.test(s.trim());
}

/**
 * ISO date string N days before today IST.
 * Bug: parsing "YYYY-MM-DDT00:00:00" is device-local, then .toISOString() is
 * UTC — on IST devices this shifted the date back by one day so daysAgoIST(0)
 * returned yesterday. Do the math in UTC calendar terms so timezone doesn't
 * matter: daysAgoIST(0) === todayIST() everywhere.
 */
export function daysAgoIST(n: number): string {
  const [y, m, d] = todayIST().split("-").map(Number);
  const t = Date.UTC(y!, m! - 1, d!) - n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Days between today IST and a YYYY-MM-DD date. */
export function daysSince(iso: string | null): number {
  if (!iso) return 0;
  const today = new Date(todayIST() + "T00:00:00Z").getTime();
  const then = new Date(iso.slice(0, 10) + "T00:00:00Z").getTime();
  return Math.max(0, Math.round((today - then) / 86400000));
}

/** "Mangalvaar, 7 July" — Hindi weekday name + English month/day. */
export function hindiDayDate(): string {
  const days = ["Ravivaar","Somvaar","Mangalvaar","Budhvaar","Guruvaar","Shukravaar","Shanivaar"];
  // IST weekday
  const istDate = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const day = days[istDate.getDay()];
  const monthDay = istDate.toLocaleDateString("en-IN", { day: "numeric", month: "long" });
  return `${day}, ${monthDay}`;
}

/**
 * Chat date separator: AAJ / KAL / "4 JULY". iso is YYYY-MM-DD in IST.
 * Bug: previously computed "yesterday" via device-local Date + toISOString(),
 * which on IST shifted an extra day so KAL never matched. Use daysAgoIST and
 * format via UTC-constructed Date + timeZone:"UTC" to keep purely calendar math.
 */
export function dateSeparatorLabel(iso: string): string {
  const today = todayIST();
  const yesterday = daysAgoIST(1);
  if (iso === today) return "AAJ";
  if (iso === yesterday) return "KAL";
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt
    .toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "UTC" })
    .toUpperCase();
}

/** Get YYYY-MM-DD (IST) for a timestamptz string. */
export function istDate(ts: string | Date): string {
  const d = typeof ts === "string" ? new Date(ts) : ts;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

/** "6:42 pm" IST */
export function istClock(ts: string | Date): string {
  const d = typeof ts === "string" ? new Date(ts) : ts;
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric", minute: "2-digit", hour12: true,
  }).format(d).toLowerCase().replace(/\s/g, " ");
}

/** Current hour (0-23) in IST. */
export function istHour(): number {
  const h = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    hour12: false,
  }).format(new Date());
  return Number(h) % 24;
}
