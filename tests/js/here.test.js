import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { position, hasHeights, cellOf, heights, openGround, horizon } from '../../docs/js/here.js';
import { Model } from '../../docs/js/model.js';

const DOCS = new URL('../../docs/', import.meta.url), json = (f) => JSON.parse(readFileSync(new URL(f, DOCS)));
const { venues, areas } = json('data/venues.json'), meta = json('data/horizon.json'), { points } = json('data/points.json');
const H = new Uint8Array(readFileSync(new URL('data/horizon.bin', DOCS)));

// the worker of the shadow layer, without a worker
const wait = new Map();
globalThis.self = { postMessage: (m) => { wait.get(m.id)(m); wait.delete(m.id); } };
globalThis.fetch = async (u) => { const b = readFileSync(new URL(u, DOCS)); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
await import('../../docs/js/shadow-worker.js');
let id = 0;
const tiles = new Map();
const tile = (x, y) => {
  const k = `${x}/${y}`;
  if (!tiles.has(k)) tiles.set(k, new Promise((ok, no) => { const n = ++id; wait.set(n, (m) => (m.ok ? ok(m.buffer) : no(new Error(m.error)))); self.onmessage({ data: { id: n, url: `tiles/16/${k}.png` } }); }));
  return tiles.get(k);
};

test('the profiles from the tiles say the same as horizon.bin', async () => {
  const size = meta.nPoints * meta.layers.length * meta.nAz, some = venues.map((_, i) => i).filter((i) => i % 38 === 5), mine = new Uint8Array(some.length * size), true_ = new Uint8Array(some.length * size);
  for (const [n, i] of some.entries()) {
    const f = await heights(venues[i].lat, venues[i].lon, tile);
    mine.set(horizon(f, points[i].map(([e, no]) => [f.px + e / f.s, f.py - no / f.s]), meta), n * size);
    true_.set(H.subarray(i * size, (i + 1) * size), n * size);
  }
  const { idHash } = await import('../../docs/js/model.js');
  const vs = some.map((i) => venues[i]), m2 = { ...meta, n: some.length, ids: idHash(vs.map((v) => v.id)) };
  const A = new Model(vs, m2, mine), B = new Model(vs, m2, true_);
  let same = 0, all = 0;
  for (const day of ['2026-06-21', '2026-09-23', '2026-12-24']) {
    const a = A.day(day), b = B.day(day);
    for (let i = 0; i < some.length; i++) for (let k = b.k0; k <= b.k1; k++) { if (b.el[k] < 0.5) continue; all++; if ((a.code(i, k) === 3) === (b.code(i, k) === 3)) same++; }
  }
  console.log(`${some.length} places, sun or not the same: ${(100 * same / all).toFixed(2)} %`);
  assert.ok(same / all > 0.96);
});
test('a point inside a house moves to open ground, a free one stays', async () => {
  const v = venues[5], f = await heights(v.lat, v.lon, tile);
  let house = null;
  for (let r = 0; !house && r < 200; r++) { const k = Math.floor(f.py) * f.N + Math.floor(f.px) + r; if (f.top[k] < 32768 && f.top[k] - f.ground[k] > 60) house = r; }
  assert.ok(house != null);
  const inside = { ...f, px: Math.floor(f.px) + house + 2.5, py: f.py }, o = openGround(inside, 30);
  assert.ok(o && o.moved > 0 && o.moved <= 30);
  assert.equal(openGround({ ...f, ...o }, 30).moved, 0);
  assert.equal(openGround({ ...inside, top: new Uint16Array(f.N * f.N).fill(5000), ground: new Uint16Array(f.N * f.N) }, 30), null);
});
test('covered: the districts and a margin, not Konstanz, not the west of Paris', () => {
  assert.ok(hasHeights(areas, { lat: 48.862, lon: 2.388 }));
  assert.ok(!hasHeights(areas, { lat: 47.66, lon: 9.18 }) && !hasHeights(areas, { lat: 48.862, lon: 2.3 }));
});
test('cells: 0.79 m, one cell to the east is one more', () => { const a = cellOf(48.86, 2.38), b = cellOf(48.86, 2.38 + 360 / (65536 * 512)); assert.ok(Math.abs(a.s - 0.786) < 0.002 && Math.abs(b.x - a.x - 1) < 1e-6); });
test('a pretended position from the address', async () => { const p = await position('?ar=1&at=47.66,9.18'); assert.equal(p.lat, 47.66); assert.equal(p.lon, 9.18); });
test('walls: a square of houses around a point has a foot, a top and corners', async () => {
  const { walls } = await import('../../docs/js/here.js');
  const N = 201, top = new Uint16Array(N * N), ground = new Uint16Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (j < 90 && i > 80 && i < 121) top[j * N + i] = 200; // a house of 20 m, 10 m to the north, 40 m wide
  const w = walls({ top, ground, N, s: 1, high: 20 }, 100.5, 100.5);
  assert.ok(Math.abs(w.near[0] - 10.5) < 0.6 && Math.abs(w.roof[0] - Math.atan(18.4 / 10.5) * 57.3) < 2 && Math.abs(w.foot[0] + Math.atan(1.6 / 10.5) * 57.3) < 1);
  assert.equal(w.near[360], Infinity);
  assert.equal(w.corner.reduce((a, b) => a + b), 2);
});
