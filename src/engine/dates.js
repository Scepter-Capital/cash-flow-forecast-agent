// Date helpers. All dates are 'YYYY-MM-DD' strings handled in UTC so
// results never shift with the user's time zone.

const DAY = 86400000;

export function parse(s) {
  const [y, m, d] = String(s).slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

export function fmt(t) {
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parse(s));
}

export function addDays(s, n) {
  return fmt(parse(s) + n * DAY);
}

export function diffDays(a, b) {
  // days from a to b
  return Math.round((parse(b) - parse(a)) / DAY);
}

export function dow(s) {
  return new Date(parse(s)).getUTCDay(); // 0 = Sunday ... 5 = Friday
}

export function daysInMonth(y, m) {
  // m is 0-based
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

// Same day-of-month n months later, clamped to the month's last day.
// `day` lets a series keep its original day (e.g. the 31st) across short months.
export function addMonths(s, n, day) {
  const d = new Date(parse(s));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const ty = y + Math.floor(m / 12);
  const tm = ((m % 12) + 12) % 12;
  const want = day || d.getUTCDate();
  return fmt(Date.UTC(ty, tm, Math.min(want, daysInMonth(ty, tm))));
}

export function lastDayOfMonth(s) {
  const d = new Date(parse(s));
  return fmt(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), daysInMonth(d.getUTCFullYear(), d.getUTCMonth())));
}

// The date in the month of `s` with the given day (clamped).
export function dayInMonth(s, day) {
  const d = new Date(parse(s));
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  return fmt(Date.UTC(y, m, Math.min(day, daysInMonth(y, m))));
}

export function minDate(a, b) { return a <= b ? a : b; }
export function maxDate(a, b) { return a >= b ? a : b; }

// Weeks of the forecast. Week 1 runs from the start date to the first
// week-end day on or after it, so it can be shorter than 7 days.
export function buildWeeks(start, weekEndDay = 5, count = 13) {
  const weeks = [];
  let end = addDays(start, (weekEndDay - dow(start) + 7) % 7);
  let s = start;
  for (let i = 0; i < count; i++) {
    weeks.push({ index: i, start: s, end, label: `Week ${i + 1}` });
    s = addDays(end, 1);
    end = addDays(end, 7);
  }
  return weeks;
}

// Index of the week containing date, -1 if before the first week,
// weeks.length if after the last week.
export function weekOf(date, weeks) {
  if (date < weeks[0].start) return -1;
  for (const w of weeks) if (date <= w.end) return w.index;
  return weeks.length;
}

export function todayLocal() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
