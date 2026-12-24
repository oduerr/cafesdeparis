// Pure decisions of the app, without page and map, so that tests/js/logic.test.js can check them.
import { STEP, SUN, STEPS, MIN_ELEVATION } from './model.js';

const LONG = 60 / STEP; // steps in "at least 1 hour of sun"
const limits = new WeakMap();

/** For each place the last step from which one uninterrupted hour of sun is still to come, or -1. */
export function longSunLimit(day) {
  let out = limits.get(day);
  if (!out) {
    const n = day.model.n;
    out = new Int16Array(n).fill(-1);
    for (let i = 0; i < n; i++)
      for (let a = day.sunnyFrom(i, 0); a >= 0;) {
        const e = day.sunnyUntil(i, a);
        if (e - a >= LONG) out[i] = e - LONG;
        a = e < STEPS ? day.sunnyFrom(i, e) : -1;
      }
    limits.set(day, out);
  }
  return out;
}

/**
 * Number of sunny places at each step of the day.
 * use(i): place counts at all; hours(i): row of hours.js or null; closed places do not count; long: filter "1 h of sun".
 */
export function countSunny(day, { use, hours = null, long = false, out = new Uint16Array(STEPS) }) {
  out.fill(0);
  const limit = long ? longSunLimit(day) : null;
  for (let i = 0; i < day.model.n; i++) {
    if (!use(i)) continue;
    const row = hours && hours(i), x = i * STEPS, end = limit ? Math.min(day.k1, limit[i]) : day.k1;
    for (let k = day.k0; k <= end; k++) if (day.codes[x + k] === SUN && !(row && row[k] === 1 /* CLOSED */)) out[k]++;
  }
  return out;
}

/** Step from … to with the most sunny places, counted less when clouds are expected; -1 when there is none. sunshine(k): 0 to 1 or null. */
export function bestStep(day, counts, from, sunshine, to = day.k1) {
  let best = -1, val = 0;
  for (let k = Math.max(from, day.k0); k <= Math.min(to, day.k1); k++) {
    if (!counts[k]) continue;
    const s = sunshine(k), x = counts[k] * (s == null ? 1 : 0.15 + 0.85 * s);
    if (x > val) { val = x; best = k; }
  }
  return best;
}

/** Kind filter: the main kind or one of the kinds in `also`; pubs belong to the bars. */
export function kindMatches(v, kinds) {
  return !kinds.size || [v.kind, ...(v.also || [])].some((k) => kinds.has(k === 'pub' ? 'bar' : k));
}

/** After sunset the list shows the sun of the next day. */
export const isLate = (day, k) => day.el[k] < MIN_ELEVATION && k * STEP > day.noon;

/** Clouds expected: the sun may reach a place, but it will hardly shine. The same limit as for the grey bars. */
export const GREY = 0.35;
export const isGrey = (w) => !!w && !w.night && w.sun < GREY;

/** "61V Place de la Réunion" → "place de la Réunion" */
export const streetOf = (addr) => (addr || '').replace(/^\d+\s?(?:(?:bis|ter|quater|[A-Z])\b)?,?\s*/i, '').replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase());

/** Places below a finger, nearest first. near: [{i, d}] with d in pixels. One place when it is clearly the nearest, else all that could be meant. */
export function tapChoice(near) {
  const a = near.filter((q) => q.d <= 24).sort((x, y) => x.d - y.d);
  return a.filter((q) => q === a[0] || (q.d <= 20 && q.d - a[0].d < 11)).map((q) => q.i);
}

/** Streets from the addresses of the places; places without address are left out. */
export function streetIndex(venues) {
  const m = new Map();
  venues.forEach((v, i) => {
    const name = streetOf(v.addr), key = plain(name);
    if (!key) return;
    if (!m.has(key)) m.set(key, { key, name, ids: [] });
    m.get(key).ids.push(i);
  });
  return [...m.values()];
}
/** Index of a place in an old or new link, or -1. The first letter of an id is the kind of source and may change, the rest stays. */
export function findId(venues, id) {
  if (!id) return -1;
  const i = venues.findIndex((v) => v.id === id);
  return i >= 0 || id.length < 6 ? i : venues.findIndex((v) => v.id.slice(1) === id.slice(1));
}

const SHORT = { st: 'saint', ste: 'sainte', av: 'avenue', ave: 'avenue', bd: 'boulevard', bld: 'boulevard', boul: 'boulevard', pl: 'place', fbg: 'faubourg', fg: 'faubourg' };
const parts = (s) => s.replace(/\./g, ' ').split(/\s+/).filter(Boolean);
/** exact: the words are the whole name; others: every word begins a word of the name. Streets with many places first. */
export function findStreets(streets, words) {
  const typed = parts(words.join(' ')), long = typed.map((w) => SHORT[w] || w), q = long.join(' '), exact = [], others = [];
  for (const s of streets) {
    const key = ` ${parts(s.key).map((w) => SHORT[w] || w).join(' ')}`;
    if (key === ` ${q}`) exact.push(s); // "st" is saint, or the beginning of Stendhal
    else if (q.length > 1 && typed.every((w, i) => key.includes(` ${w}`) || key.includes(` ${long[i]}`))) others.push(s);
  }
  return { exact, others: others.sort((a, b) => b.ids.length - a.ids.length) };
}

/** Text for the search: lower case, no accents, apostrophe and hyphen as space. */
export const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/œ/g, 'oe').replace(/æ/g, 'ae').replace(/[’'-]/g, ' ');

/** Waiting time after the n-th failure in a row: 1, 2, 4 … 30 minutes. */
export const pause = (n) => Math.min(30, 2 ** (n - 1)) * 60000;
