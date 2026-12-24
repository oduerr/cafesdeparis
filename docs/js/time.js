// Wall-clock time in Paris, whatever the time zone of the device.
// A day is a string "YYYY-MM-DD"; a time is minutes after midnight on the Paris clock.

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function parts(ms) {
  const o = {};
  for (const p of fmt.formatToParts(ms)) o[p.type] = +p.value;
  return o;
}

/** Offset of Paris from UTC at this instant, in minutes (60 or 120). */
export function parisOffset(ms) {
  const p = parts(ms);
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000) / 60000);
}

const pad = (n) => String(n).padStart(2, '0');

/** Instant → {day, min} on the Paris clock. */
export function toParis(ms) {
  const p = parts(ms);
  return { day: `${p.year}-${pad(p.month)}-${pad(p.day)}`, min: p.hour * 60 + p.minute + p.second / 60 };
}

/** Paris clock → instant in ms. In the hour that is skipped in March the result is one hour later. */
export function fromParis(day, min) {
  const [y, m, d] = day.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, 0, 0) + min * 60000;
  let t = guess - parisOffset(guess - 3600000) * 60000;
  t = guess - parisOffset(t) * 60000;
  return t;
}

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function isDay(s) {
  return /^\d{4}-\d\d-\d\d$/.test(s || '') && !Number.isNaN(Date.parse(s)) && addDays(s, 0) === s;
}

export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

export const hhmm = (min) => {
  const m = Math.round(min);
  return `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
};

export function parseHhmm(s) {
  const m = /^(\d\d?):?(\d\d)$/.exec(s || '');
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
}

/** Date object for Intl formatting of a day (noon UTC, use with timeZone: 'UTC'). */
export const dayDate = (day) => new Date(`${day}T12:00:00Z`);
