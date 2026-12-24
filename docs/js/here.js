// The sun at the place where the user stands: horizon profiles for any point, computed on the device from the height tiles.
// The result is a Model with one "venue", so the 3D view and the AR test treat it like a café. The position is sent nowhere;
// as for the map, only the height tiles around it are loaded.
import { Model, idHash } from './model.js';

const S = 512, REACH = 500;            // cells of a tile; how far the rays look, in cells of 0.79 m: about 390 m
const START = 1, STEP0 = 0.25, GROWTH = 0.004, SUBRAYS = 5, EYE = 1.2; // the same values as in pipeline/horizon.py
const RAD = Math.PI / 180;

/** Resolves to {lat, lon, acc}; acc = radius in metres. ?at=48.86,2.38 in the address: a pretended position, for a try from elsewhere. */
export function position(search = globalThis.location?.search) {
  const at = (new URLSearchParams(search).get('at') || '').split(',').map(Number);
  if (at.length === 2 && at.every(Number.isFinite) && Math.abs(at[0]) < 66) return Promise.resolve({ lat: at[0], lon: at[1], acc: 5 });
  return new Promise((ok, no) => {
    if (!navigator.geolocation) { no(new Error('no geolocation')); return; }
    navigator.geolocation.getCurrentPosition(({ coords: c }) => ok({ lat: c.latitude, lon: c.longitude, acc: c.accuracy || 20 }), no, { enableHighAccuracy: true, timeout: 10000, maximumAge: 20000 });
  });
}

/** Are there heights all around? The raster ends 800 m outside of the districts; beyond it the tiles hold bare ground, which would mean sun. */
export function hasHeights(areas, { lat, lon }, margin = 400) {
  const b = areas.map((a) => a.bbox), dy = margin / 111200, dx = dy / Math.cos(lat * RAD);
  return b.length > 0 && lon > Math.min(...b.map((x) => x[0])) - dx && lon < Math.max(...b.map((x) => x[2])) + dx
    && lat > Math.min(...b.map((x) => x[1])) - dy && lat < Math.max(...b.map((x) => x[3])) + dy;
}

/** Place in cells of the tiles of zoom 16, and metres per cell. */
export function cellOf(lat, lon) {
  const s = Math.sin(lat * RAD), n = 65536 * S;
  return { x: ((lon + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n, s: (40075016.686 * Math.cos(lat * RAD)) / n };
}

/** The heights around a place. fetchTile(x, y) → buffer of shadow-worker.js. */
export async function heights(lat, lon, fetchTile) {
  const { x, y, s } = cellOf(lat, lon), x0 = Math.floor(x) - REACH, y0 = Math.floor(y) - REACH, N = 2 * REACH + 1;
  const jobs = [], top = new Uint16Array(N * N), ground = new Uint16Array(N * N);
  for (let ty = Math.floor(y0 / S); ty * S < y0 + N; ty++) for (let tx = Math.floor(x0 / S); tx * S < x0 + N; tx++) {
    jobs.push(fetchTile(tx, ty).then((buffer) => {
      const v = new Uint16Array(buffer, 0, S * S), g = new Uint16Array(buffer, S * S * 2, (S / 4) ** 2), ox = tx * S - x0, oy = ty * S - y0;
      for (let j = Math.max(0, oy); j < Math.min(N, oy + S); j++) for (let i = Math.max(0, ox); i < Math.min(N, ox + S); i++) {
        top[j * N + i] = v[(j - oy) * S + i - ox];
        ground[j * N + i] = g[((j - oy) >> 2) * (S / 4) + ((i - ox) >> 2)];
      }
    }));
  }
  await Promise.all(jobs);
  let high = 0;
  for (const w of top) high = Math.max(high, w & 32767);
  return { top, ground, N, s, high: high / 10, px: x - x0, py: y - y0 };
}

const solidAt = (f, i, j) => { const k = j * f.N + i, w = f.top[k]; return w < 32768 && w - f.ground[k] > 20; };
/** A position from a satellite often lies inside a house. Then: the nearest cell that is free all around, at most `most` metres away, or null. */
export function openGround(f, most) {
  const cx = Math.floor(f.px), cy = Math.floor(f.py), r = Math.ceil(most / f.s);
  const free = (i, j) => { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (solidAt(f, i + a, j + b)) return false; return true; };
  if (free(cx, cy)) return { px: f.px, py: f.py, moved: 0 };
  let best = null, near = most / f.s;
  for (let j = cy - r; j <= cy + r; j++) for (let i = cx - r; i <= cx + r; i++) {
    const d = Math.hypot(i + 0.5 - f.px, j + 0.5 - f.py);
    if (d <= near && free(i, j)) { near = d; best = { px: i + 0.5, py: j + 0.5, moved: d * f.s }; }
  }
  return best;
}

/** Profiles as in horizon.bin for points [[px, py], …] in cells: for each point `solid`, then `all`. */
export function horizon(f, points, { az0, azStep, nAz, quant, layers }) {
  const { top, ground, N, s, high } = f, out = new Uint8Array(points.length * layers.length * nAz);
  const solid = new Float64Array(SUBRAYS), all = new Float64Array(SUBRAYS), mid = SUBRAYS >> 1;
  const code = (t) => Math.min(255, Math.round(Math.atan(t) / RAD / quant));
  points.forEach(([px, py], p) => {
    const eye = ground[Math.floor(py) * N + Math.floor(px)] / 10 + EYE, at = p * layers.length * nAz;
    for (let k = 0; k < nAz; k++) {
      for (let q = 0; q < SUBRAYS; q++) {
        const a = (az0 + azStep * (k + (q + 0.5) / SUBRAYS - 0.5)) * RAD, dx = Math.sin(a) / s, dy = -Math.cos(a) / s;
        let ts = 0, ta = 0;
        for (let d = START; eye + ts * d <= high; d += Math.max(STEP0, GROWTH * d)) {
          const i = Math.floor(px + dx * d), j = Math.floor(py + dy * d);
          if (i < 0 || j < 0 || i >= N || j >= N) break;
          const c = j * N + i, w = top[c], t = ((w & 32767) / 10 - eye) / d;
          if (t > ta) ta = t;
          const u = w < 32768 ? t : (ground[c] / 10 - eye) / d; // below a crown the ground counts
          if (u > ts) ts = u;
        }
        solid[q] = ts; all[q] = ta;
      }
      solid.sort(); all.sort();
      out[at + layers.indexOf('solid') * nAz + k] = code(solid[mid]);
      out[at + layers.indexOf('all') * nAz + k] = code(all[mid]);
    }
  });
  return out;
}

/** The houses around a standing person, for the picture of the camera; N directions from north, clockwise, in degrees:
 *  near = metres to the first wall (Infinity: none), foot and top = elevation of its foot and of the highest roof there, corner = 1 where a house ends. */
export function walls({ top, ground, N, s, high }, px, py, n = 720) {
  const near = new Float32Array(n).fill(Infinity), foot = new Float32Array(n), roof = new Float32Array(n), corner = new Uint8Array(n);
  const eye = ground[Math.floor(py) * N + Math.floor(px)] / 10 + 1.6;
  for (let k = 0; k < n; k++) {
    const a = ((k * 360) / n) * RAD, dx = Math.sin(a) / s, dy = -Math.cos(a) / s;
    let t = 0;
    for (let d = 0.5; eye + t * d <= high; d += Math.max(STEP0, GROWTH * d)) {
      const i = Math.floor(px + dx * d), j = Math.floor(py + dy * d);
      if (i < 0 || j < 0 || i >= N || j >= N) break;
      const c = j * N + i, w = top[c];
      if (w >= 32768 || w - ground[c] <= 35) continue; // no trees, no vans
      if (near[k] === Infinity) { near[k] = d; foot[k] = Math.atan((ground[c] / 10 - eye) / d) / RAD; }
      t = Math.max(t, (w / 10 - eye) / d);
    }
    roof[k] = Math.atan(t) / RAD;
  }
  // a wall seen at a small angle also gets far away quickly, but evenly: a corner is a jump that its neighbours do not have
  const step = (k) => { const a = near[(k + n) % n], b = near[(k + 1 + n) % n]; return a === b ? 0 : a === Infinity || b === Infinity ? 9 : Math.abs(Math.log(b / a)); };
  for (let k = 0; k < n; k++) if (step(k) > 0.15 && step(k) > 2.5 * Math.max(step(k - 1), step(k + 1)) && Math.min(near[k], near[(k + 1) % n]) < 120) corner[near[k] < near[(k + 1) % n] ? k : (k + 1) % n] = 1;
  return { near, foot, roof, corner };
}

/** The same for a place of the list. */
export async function wallsAt({ lat, lon }, tilesUrl) {
  const dec = decoder(tilesUrl);
  try { const f = await heights(lat, lon, dec.tile), o = openGround(f, 12); return o && walls(f, o.px, o.py); } finally { dec.close(); }
}

/** Decodes tiles in the worker of the shadow layer; close() ends it. */
function decoder(tilesUrl) {
  const w = new Worker(new URL('./shadow-worker.js', import.meta.url)), open = new Map();
  let id = 0;
  const fail = (e) => { for (const [, no] of open.values()) no(e); open.clear(); };
  w.onerror = (e) => fail(new Error(e.message || 'worker'));
  w.onmessage = ({ data: d }) => { const [ok, no] = open.get(d.id) || []; open.delete(d.id); if (d.ok) ok?.(d.buffer); else no?.(new Error(d.error)); };
  return { tile: (x, y) => new Promise((ok, no) => { open.set(++id, [ok, no]); w.postMessage({ id, url: new URL(`16/${x}/${y}.png`, tilesUrl).href }); }), close() { w.terminate(); fail(new Error('closed')); } };
}

/**
 * pos = {lat, lon, acc}; model = the model of the app; name = what the view calls the place.
 * Resolves to {M, lat, lon, acc, moved}, or to null inside a large building. Rejected when the tiles do not come.
 */
export async function spot(pos, model, tilesUrl, name) {
  const dec = decoder(tilesUrl);
  let f;
  try { f = await heights(pos.lat, pos.lon, dec.tile); } finally { dec.close(); }
  const o = openGround(f, Math.min(30, Math.max(12, pos.acc || 0)));
  if (!o) return null;
  // The person and one metre around: a single point would hang on a single chimney.
  const r = 1 / f.s, cells = [[-r, 0], [0, -r], [0, 0], [0, r], [r, 0]].map(([a, b]) => (solidAt(f, Math.floor(o.px + a), Math.floor(o.py + b)) ? [o.px, o.py] : [o.px + a, o.py + b]));
  const n = 65536 * S, lon = pos.lon + ((o.px - f.px) / n) * 360, lat = pos.lat - ((o.py - f.py) * f.s) / 111200;
  const venue = { id: 'here', name, lat, lon, kind: 'other', me: true };
  const M = new Model([venue], { ...model.meta, n: 1, nPoints: cells.length, ids: idHash(['here']) }, horizon(f, cells, model.meta));
  M.points = [cells.map(([a, b]) => [(a - o.px) * f.s, (o.py - b) * f.s])]; // metres east and north, as in points.json
  return { M, lat, lon, acc: pos.acc, moved: o.moved, walls: walls(f, o.px, o.py) };
}
