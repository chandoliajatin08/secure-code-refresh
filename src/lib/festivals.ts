// Static list of major Indian festivals. Dates are REAL calendar dates in the
// Asia/Kolkata timezone for the 12 months from mid-2026 to mid-2027. Update
// yearly. Format: YYYY-MM-DD (IST).
export type Festival = { name: string; emoji: string; date: string };

export const FESTIVALS: Festival[] = [
  { name: "Raksha Bandhan", emoji: "🪢", date: "2026-08-28" },
  { name: "Ganesh Chaturthi", emoji: "🐘", date: "2026-09-14" },
  { name: "Navratri", emoji: "🪔", date: "2026-10-11" },
  { name: "Dussehra", emoji: "🏹", date: "2026-10-20" },
  { name: "Diwali", emoji: "🪔", date: "2026-11-08" },
  { name: "Chhath Puja", emoji: "🌅", date: "2026-11-15" },
  { name: "Christmas", emoji: "🎄", date: "2026-12-25" },
  { name: "New Year", emoji: "🎆", date: "2027-01-01" },
  { name: "Makar Sankranti", emoji: "🪁", date: "2027-01-14" },
  { name: "Holi", emoji: "🎨", date: "2027-03-23" },
  { name: "Eid-ul-Fitr", emoji: "🌙", date: "2027-03-10" },
];

/** Returns the nearest festival 3–10 days from today (IST), or null. */
export function nearestFestival(now: Date = new Date()): { fest: Festival; daysAway: number } | null {
  // Compute today's date in IST as YYYY-MM-DD.
  const istNow = new Date(now.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
  const todayMs = Date.UTC(istNow.getFullYear(), istNow.getMonth(), istNow.getDate());
  let best: { fest: Festival; daysAway: number } | null = null;
  for (const f of FESTIVALS) {
    const [y, m, d] = f.date.split("-").map(Number);
    const festMs = Date.UTC(y!, m! - 1, d!);
    const days = Math.round((festMs - todayMs) / 86400000);
    if (days >= 3 && days <= 10) {
      if (!best || days < best.daysAway) best = { fest: f, daysAway: days };
    }
  }
  return best;
}
