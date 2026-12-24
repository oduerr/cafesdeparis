// Which terrace is lit when: compares the sun position with the precomputed horizon profiles.
import { sunInto, sunTimes } from './sun.js';
import { fromParis, toParis, hhmm } from './time.js';

export const PARIS = { lat: 48.862, lon: 2.388 }; // one sun position is enough for the whole city (< 0.05° off)
export const STEP = 5;                 // minutes between two columns of a day
export const STEPS = 1440 / STEP;
export const MIN_ELEVATION = 0.5;      // the sun counts as set below this

// State of a place. SUN means: at least 3 of the 5 points of the terrace are lit.
export const SHADE = 0, PARTIAL = 1, TREE = 2, SUN = 3, SET = 4;

/**
 * Trees: in Paris the leaves are out from about mid April to mid November.
 * Without leaves the shade of a tree is only light shade, so a place behind bare branches
 * gets the state TREE ("sun through bare branches") before PARTIAL. This is the only place with that rule.
 */
export function treesHaveLeaves(day) {
  const md = day.slice(5);
  return md >= '04-15' && md <= '11-15';
}

/** s, t = number of points lit / shaded only by trees. */
export function classify(s, t, leaves) {
  if (s >= 3) return SUN;
  if (!leaves && s + t >= 3) return TREE;
  if (s >= 1) return PARTIAL;
  return t >= 3 ? TREE : SHADE;
}

/** 0 = lit, 1 = shaded only by trees, 2 = shaded by buildings or terrain. e = sun elevation / quant. */
function pointState(H, solid, all, e, b, f, near) {
  if (H[solid + near] === 255 || e <= H[solid + b] + (H[solid + b + 1] - H[solid + b]) * f) return 2;
  if (H[all + near] === 255 || e <= H[all + b] + (H[all + b + 1] - H[all + b]) * f) return 1;
  return 0;
}

/** FNV-1a (32 bit) of the ordered place ids. pipeline/horizon.py has the same function; the ids are ASCII. */
export function idHash(ids) {
  let h = 0x811c9dc5;
  for (const c of ids.join('\n')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

export class Model {
  constructor(venues, meta, horizon, areas = []) {
    this.venues = venues;
    this.areas = areas;
    this.meta = meta;
    this.H = horizon;
    this.n = venues.length;
    const need = this.n * meta.nPoints * meta.layers.length * meta.nAz;
    if (horizon.length !== need) throw new Error(`horizon.bin has ${horizon.length} bytes, expected ${need}`);
    if (meta.ids !== idHash(venues.map((v) => v.id))) throw new Error('venues.json and horizon.bin are from different builds');
    this.solid = meta.layers.indexOf('solid') * meta.nAz;
    this.all = meta.layers.indexOf('all') * meta.nAz;
    this.stride = meta.layers.length * meta.nAz;
    this._bin = { b: 0, f: 0, near: 0 };
    this._sun = { azimuth: 0, elevation: 0 };
    this._days = new Map();
  }

  bin(azimuth) {
    const { az0, azStep, nAz } = this.meta;
    const x = Math.min(nAz - 1, Math.max(0, (azimuth - az0) / azStep));
    const o = this._bin;
    o.b = Math.min(nAz - 2, Math.floor(x));
    o.f = x - o.b;
    o.near = Math.round(x);
    return o;
  }

  /** Points lit (low 3 bits) and shaded only by trees (next 3 bits). */
  counts(i, e, b, f, near) {
    const { nPoints } = this.meta;
    let s = 0, t = 0, base = i * nPoints * this.stride;
    for (let p = 0; p < nPoints; p++, base += this.stride) {
      const q = pointState(this.H, base + this.solid, base + this.all, e, b, f, near);
      if (q === 0) s++; else if (q === 1) t++;
    }
    return s | (t << 3);
  }

  /** Fractions of the terrace at an instant. `up` is false when the sun is below the horizon. */
  state(i, date) {
    sunInto(+date, PARIS.lat, PARIS.lon, this._sun);
    if (this._sun.elevation < MIN_ELEVATION) return { sun: 0, tree: 0, shade: 1, up: false };
    const { b, f, near } = this.bin(this._sun.azimuth);
    const c = this.counts(i, this._sun.elevation / this.meta.quant, b, f, near);
    const n = this.meta.nPoints, sun = (c & 7) / n, tree = (c >> 3) / n;
    return { sun, tree, shade: 1 - sun - tree, up: true };
  }

  /** The table for one day (Paris date). The last few days stay in memory. */
  day(day) {
    let d = this._days.get(day);
    if (!d) {
      d = new Day(this, day);
      this._days.set(day, d);
      if (this._days.size > 6) this._days.delete(this._days.keys().next().value);
    }
    return d;
  }

  timeline(i, day, stepMin = STEP) {
    const out = [];
    for (let min = 0; min < 1440; min += stepMin) {
      const s = this.state(i, fromParis(day, min));
      if (s.up) out.push({ min, time: hhmm(min), ...s });
    }
    return out;
  }

  /** Next instant (ms) of the same Paris day at which the state changes, or null. */
  nextChange(i, date) {
    const { day, min } = toParis(+date);
    const d = this.day(day);
    const k0 = Math.round(min / STEP), c0 = d.code(i, k0);
    for (let k = k0 + 1; k < STEPS; k++) if (d.code(i, k) !== c0) return fromParis(day, k * STEP);
    return null;
  }
}

export class Day {
  constructor(model, day) {
    const n = model.n;
    this.model = model;
    this.day = day;
    this.leaves = treesHaveLeaves(day);
    this.az = new Float32Array(STEPS);
    this.el = new Float32Array(STEPS);
    this.codes = new Uint8Array(n * STEPS).fill(SET);
    this.raw = new Uint8Array(n * STEPS);
    this.good = new Uint8Array(n * STEPS); // 1 = sunny; gaps of up to 10 minutes (a chimney) are closed
    const t0 = fromParis(day, 720) - 720 * 60000; // midnight on the clock that holds during daylight
    const st = sunTimes(t0 + 43200000, PARIS.lat, PARIS.lon);
    this.rise = (st.rise - t0) / 60000;
    this.set = (st.set - t0) / 60000;
    this.noon = (st.noon - t0) / 60000;
    this.k0 = Math.floor(this.rise / STEP);
    this.k1 = Math.ceil(this.set / STEP);
    const o = { azimuth: 0, elevation: 0 }, q = model.meta.quant;
    for (let k = 0; k < STEPS; k++) {
      sunInto(t0 + k * STEP * 60000, PARIS.lat, PARIS.lon, o);
      this.az[k] = o.azimuth;
      this.el[k] = o.elevation;
      if (o.elevation < MIN_ELEVATION) continue;
      const { b, f, near } = model.bin(o.azimuth);
      const e = o.elevation / q;
      for (let i = 0; i < n; i++) {
        const c = model.counts(i, e, b, f, near);
        const x = i * STEPS + k;
        this.raw[x] = c;
        const code = classify(c & 7, c >> 3, this.leaves);
        this.codes[x] = code;
        if (code === SUN) this.good[x] = 1;
      }
    }
    this.maxElevation = Math.max(...this.el);
    for (let i = 0; i < n; i++) {
      let last = -9;
      for (let k = this.k0, x = i * STEPS + k; k <= this.k1; k++, x++) {
        if (this.codes[x] !== SUN) continue;
        if (k - last > 1 && k - last <= 3) this.good.fill(1, x - (k - last) + 1, x);
        last = k;
      }
    }
  }

  code(i, k) { return this.codes[i * STEPS + k]; }

  /** End (step, exclusive) of the sunny period that contains step k, or k when it is not sunny then. */
  sunnyUntil(i, k) {
    const g = this.good, x = i * STEPS;
    while (k < STEPS && g[x + k]) k++;
    return k;
  }

  /** Start of the next sunny period after step k, or -1. */
  sunnyFrom(i, k) {
    const g = this.good, x = i * STEPS;
    while (k < STEPS && !g[x + k]) k++;
    return k < STEPS ? k : -1;
  }

  /** Longest uninterrupted sun from step k on, in steps. */
  longestFrom(i, k) {
    let best = 0;
    for (let a = this.sunnyFrom(i, k); a >= 0;) {
      const e = this.sunnyUntil(i, a);
      if (e - a > best) best = e - a;
      a = e < STEPS ? this.sunnyFrom(i, e) : -1;
    }
    return best;
  }

  /** All sunny periods in minutes. */
  periods(i) {
    const out = [];
    for (let a = this.sunnyFrom(i, 0); a >= 0;) {
      const e = this.sunnyUntil(i, a);
      out.push({ from: a * STEP, to: e * STEP });
      a = e < STEPS ? this.sunnyFrom(i, e) : -1;
    }
    return out;
  }
}

export async function loadModel(baseUrl) {
  const get = async (f, kind) => {
    // no-cache: ask the server each time (304 when unchanged), so that the two files always fit together after a deploy
    const r = await fetch(new URL(f, baseUrl), { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
    return r[kind]();
  };
  const [v, meta, bin] = await Promise.all([
    get('venues.json', 'json'), get('horizon.json', 'json'), get('horizon.bin', 'arrayBuffer'),
  ]);
  const m = new Model(v.venues, meta, new Uint8Array(bin), v.areas || []);
  m.outline = v.outline;                                 // outer edge of all districts
  m.generated = v.generated;
  return m;
}
