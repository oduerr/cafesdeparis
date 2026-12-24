// Opening hours from OpenStreetMap, read with opening_hours.js (LGPL-3.0, loaded only when needed).
// The library works in the time zone of the device. We therefore give it dates whose LOCAL fields show the Paris clock.
import { STEP, STEPS } from './model.js';

const PLACE = { lat: 48.862, lon: 2.388, address: { country_code: 'fr', state: 'Île-de-France' } };
export const UNKNOWN = 0, CLOSED = 1, OPEN = 2, ALWAYS = 3; // ALWAYS: a public square

let OH = null;
let loading = null;
export function loadHours() {
  loading ||= import('../vendor/opening_hours.min.mjs').then((m) => { OH = m.default; return true; }).catch(() => false);
  return loading;
}

export class Hours {
  constructor(venues) {
    this.v = venues;
    this.parsed = new Array(venues.length);
    this.setDay(null);
  }

  setDay(day) {
    if (day === this.day) return;
    this.day = day;
    this.rows = new Array(this.v.length);
    this.done = 0;
  }

  /** Table of the day for a place: one state per 5 minutes; null before the library is loaded. */
  row(i) {
    if (this.rows[i]) return this.rows[i];
    const v = this.v[i];
    const r = new Uint8Array(STEPS);
    if (v.kind === 'square') r.fill(ALWAYS);
    else if (v.hours) {
      if (!OH) return null;
      let o = this.parsed[i];
      if (o === undefined) {
        try { o = new OH(v.hours, PLACE, { locale: 'en' }); } catch { o = null; }
        this.parsed[i] = o;
      }
      if (o) {
        const [y, m, d] = this.day.split('-').map(Number);
        const a = new Date(y, m - 1, d), b = new Date(y, m - 1, d + 1);
        try {
          r.fill(CLOSED);
          for (const [from, to, unknown] of o.getOpenIntervals(a, b)) {
            const k = (t) => (t >= b ? STEPS : t <= a ? 0 : Math.round((t.getHours() * 60 + t.getMinutes()) / STEP));
            r.fill(unknown ? UNKNOWN : OPEN, k(from), k(to));
          }
        } catch { r.fill(UNKNOWN); }
      }
    }
    return (this.rows[i] = r);
  }

  at(i, k) { const r = this.row(i); return r ? r[Math.min(k, STEPS - 1)] : UNKNOWN; }

  /** Minutes at which the state of step k ends on this day; 1440 means midnight or later. */
  until(i, k) {
    const r = this.row(i);
    if (!r) return 1440;
    let e = k;
    while (e < STEPS && r[e] === r[k]) e++;
    return e * STEP;
  }

  /** Works through all places in small pieces, so that the page stays fluid. */
  async prepare() {
    const day = this.day;
    if (!(await loadHours())) return false;
    while (this.done < this.v.length) {
      const t = performance.now();
      while (this.done < this.v.length && performance.now() - t < 8) this.row(this.done++);
      await new Promise((r) => setTimeout(r, 0));
      if (this.day !== day) return false;
    }
    return true;
  }
}
