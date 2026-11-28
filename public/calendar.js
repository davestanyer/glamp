// Due dates are civil dates, not timestamps. Do arithmetic in UTC so DST (and
// the browser's UTC offset) never shifts a stored YYYY-MM-DD onto another cell.
const asDate = (day) => new Date(`${day}T00:00:00Z`);
const asKey = (date) => date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999
  ? date.toISOString().slice(0, 10) : null;

export function shiftDay(day, offset) {
  const date = asDate(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return asKey(date);
}

export function monthStart(day, offset = 0) {
  const date = asDate(day);
  date.setUTCMonth(date.getUTCMonth() + offset, 1);
  return asKey(date);
}

export function deadlineMonth(cards, day) {
  const first = asDate(monthStart(day));
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const leading = (first.getUTCDay() + 6) % 7; // Monday first
  const days = last.getUTCDate();
  const prefix = day.slice(0, 8);
  const slots = Array.from({ length: 7 * Math.ceil((leading + days) / 7) }, (_, i) => {
    const n = i - leading + 1;
    return n > 0 && n <= days ? prefix + String(n).padStart(2, '0') : null;
  });
  const byDay = new Map(slots.filter(Boolean).map((key) => [key, []]));
  let count = 0;
  for (const card of cards) {
    // No start-date ranges, creation dates, task-only filter, or legacy fallback.
    const due = byDay.get(card.endingDate);
    if (!card.archived && due) {
      due.push(card);
      count++;
    }
  }
  for (const due of byDay.values()) due.sort((a, b) => a.title.localeCompare(b.title));
  return { slots, byDay, count };
}
