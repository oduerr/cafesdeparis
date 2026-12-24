// Opening hours from OpenStreetMap, read with opening_hours.js (LGPL-3.0, loaded only when needed).
// The library works in the time zone of the device. We therefore give it dates whose LOCAL fields show the Paris clock.
import { STEP, STEPS } from './model.js';
import { addDays } from './time.js';

const PLACE = { lat: 48.862, lon: 2.388, address: { country_code: 'fr', state: 'Île-de-France' } };
// ALWAYS: a public square. HOLIDAY: open on a normal day of this kind, but today is a public holiday
// and the entry says nothing about holidays, so nobody knows.
export const UNKNOWN = 0, CLOSED = 1, OPEN = 2, ALWAYS = 3, HOLIDAY = 4;

let OH = null, loading = null, tries = 0;
export function loadHours() {
  // a new address for each try: browsers may remember that a module failed
  loading ||= import(`../vendor/opening_hours.min.mjs${tries++ ? `?try=${tries}` : ''}`)
    .then((m) => { OH = m.default; return true; }).catch(() => { loading = null; return false; });
  return loading;
}
export const hoursReady = () => !!OH;

/** Public holidays in France. */
export function isHoliday(day) {
  const md = day.slice(5);
  if (['01-01', '05-01', '05-08', '07-14', '08-15', '11-01', '11-11', '12-25'].includes(md)) return true;
  const y = +day.slice(0, 4), a = y % 19, b = Math.floor(y / 100), c = y % 100; // Easter, Meeus/Jones/Butcher
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  const easter = `${y}-${String(Math.floor(n / 31)).padStart(2, '0')}-${String((n % 31) + 1).padStart(2, '0')}`;
  return [1, 39, 50].some((x) => addDays(easter, x) === day);
}

const DAY = 'Mo Tu We Th Fr Sa Su'.split(' ');
const SIMPLE = /^\s*(?=[MTWFS][a-z].*\d:\d)(?:[\s,-]|Mo|Tu|We|Th|Fr|Sa|Su|\d\d?:\d\d)+$/;
function daysOf(rule) {
  const out = new Set();
  for (const [, a, b] of rule.matchAll(/([MTWFS][a-z])(?:\s*-\s*([MTWFS][a-z]))?/g))
    for (let d = DAY.indexOf(a), e = DAY.indexOf(b || a); ; d = (d + 1) % 7) { out.add(d); if (d === e) break; }
  return out;
}
/**
 * "Tu-Th 18:00-02:00; Fr 18:00-04:00": after ";" the Friday rule replaces ALL of Friday, also the hours after
 * midnight that belong to Thursday. After "," it is added. That is only the same for rules of weekdays with
 * times that have no day in common with any rule before; "off", holidays, months and the rest keep their ";".
 */
export function joinRules(text) {
  const rules = text.split(';');
  let out = rules[0], seen = SIMPLE.test(rules[0]) ? daysOf(rules[0]) : null;
  for (const r of rules.slice(1)) {
    const days = SIMPLE.test(r) ? daysOf(r) : null;
    const add = seen && days && ![...days].some((d) => seen.has(d));
    out += (add ? ',' : ';') + r;
    seen = add ? new Set([...seen, ...days]) : null;
  }
  return out;
}

const MONTH = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/;
const local = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d); };

export class Hours {
  constructor(venues) {
    this.v = venues;
    this.parsed = new Array(venues.length);
    this.tables = new Map();
    this.day = null;
  }

  table(day) {
    let x = this.tables.get(day);
    if (!x) {
      x = { rows: new Array(this.v.length), over: new Int16Array(this.v.length), done: 0 };
      this.tables.set(day, x);
      if (this.tables.size > 4) for (const k of this.tables.keys()) if (k !== this.day && k !== day) { this.tables.delete(k); break; }
    }
    return x;
  }

  setDay(day) { this.day = day; }
  get done() { return this.table(this.day).done; }

  /** Table of a day for a place: one state per 5 minutes; null before the library is loaded. */
  row(i, day = this.day) {
    const T = this.table(day);
    if (T.rows[i]) return T.rows[i];
    const v = this.v[i];
    const r = new Uint8Array(STEPS);
    if (v.kind === 'square') r.fill(ALWAYS);
    else if (v.hours) {
      if (!OH) return null;
      let o = this.parsed[i];
      if (o === undefined) {
        try { o = new OH(joinRules(v.hours), PLACE, { locale: 'en' }); } catch { o = null; }
        this.parsed[i] = o;
      }
      if (o) try { this.fill(r, T, i, o, day); } catch { r.fill(UNKNOWN); }
    }
    return (T.rows[i] = r);
  }

  fill(r, T, i, o, day) {
    const text = this.v[i].hours, ph = /\bPH\b/.test(text);
    // The library does not know 1 January as a holiday in all of France. 25 December, one week before,
    // is a holiday on the same day of the week, so its PH rule gives the right answer.
    const use = ph && day.endsWith('-01-01') && !MONTH.test(text) ? addDays(day, -7) : day;
    const a = local(use), b = local(addDays(use, 1));
    const unsure = !ph && isHoliday(day), unsureNight = !ph && isHoliday(addDays(day, -1));
    const end = (to) => (to - b >= 14 * 3600000 ? -1 : 1440 + to.getHours() * 60 + to.getMinutes());
    r.fill(CLOSED);
    // 14 hours more on the right show when a place closes after midnight,
    // one day more on the left shows to which day the hours after midnight belong.
    for (const [from, to, unknown] of o.getOpenIntervals(local(addDays(use, -1)), new Date(b.getFullYear(), b.getMonth(), b.getDate(), 14))) {
      if (to <= a) continue;
      if (from - b === 0 && r[STEPS - 1] === OPEN) T.over[i] ||= end(to); // "00:00-02:00, 07:00-23:59"
      if (from >= b) continue;
      const k = (t) => (t >= b ? STEPS : t <= a ? 0 : Math.round((t.getHours() * 60 + t.getMinutes()) / STEP));
      const night = from < a && to - a < 12 * 3600000;
      r.fill(unknown ? UNKNOWN : (night ? unsureNight : unsure) ? HOLIDAY : OPEN, k(from), k(to));
      if (to > b) T.over[i] = end(to);
    }
  }

  at(i, k, day) { const r = this.row(i, day); return r ? r[Math.min(k, STEPS - 1)] : UNKNOWN; }

  /** Minutes at which the state of step k ends on this day; 1440 = 24:00 or later (see pastMidnight). */
  until(i, k) {
    const r = this.row(i);
    if (!r) return 1440;
    let e = k;
    while (e < STEPS && r[e] === r[k]) e++;
    return e * STEP;
  }
  /** Closing time after midnight in minutes (1560 = 02:00), 1440 = at midnight, -1 = stays open. */
  pastMidnight(i) { this.row(i); return this.table(this.day).over[i] || 1440; }

  /** Opening times of the day in minutes, also after midnight: [[570, 1020]]; [] = closed all day, null = not known. */
  spans(i) {
    const r = this.row(i), out = [];
    if (!r || r.every((x) => x === UNKNOWN)) return null;
    for (let k = 0; k < STEPS; k++) {
      if (r[k] !== OPEN && r[k] !== HOLIDAY) continue;
      const a = k;
      while (k < STEPS && r[k] === r[a]) k++;
      const late = this.pastMidnight(i);
      out.push([a * STEP, k < STEPS ? k * STEP : late < 0 ? 1440 : late]);
    }
    // what is open at midnight belongs to the evening before
    return out.length && out[0][0] === 0 && out[0][1] < 720 ? out.slice(1) : out;
  }

  /** Works through all places in small pieces, so that the page stays fluid. */
  async prepare() {
    const day = this.day;
    if (!(await loadHours())) return false;
    const T = this.table(day);
    while (T.done < this.v.length) {
      const t = performance.now();
      while (T.done < this.v.length && performance.now() - t < 8) this.row(T.done++, day);
      await new Promise((r) => setTimeout(r, 0));
      if (this.day !== day) return false;
    }
    return true;
  }
}
