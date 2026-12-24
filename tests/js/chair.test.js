import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Model, SUN, TREE, PARTIAL, SHADE, SET, STEPS } from '../../docs/js/model.js';
import { profiles, curves, AZ_MIN, AZ_STEP } from '../../docs/js/chair.js';
import { stateAt, pathOf } from '../../docs/js/view3d.js';

const data = (f) => readFileSync(new URL(`../../docs/data/${f}`, import.meta.url));
const m = new Model(JSON.parse(data('venues.json')).venues, JSON.parse(data('horizon.json')), new Uint8Array(data('horizon.bin')));
const DAYS = ['2026-06-21', '2026-09-23', '2026-11-20', '2026-12-24'];

test('the skyline from the chair agrees with the list: all places, four days, every five minutes', () => {
  let n = 0, wrong = 0;
  for (const day of DAYS) {
    const D = m.day(day);
    for (let i = 0; i < m.n; i++) {
      const at = profiles(m, i);
      for (let k = D.k0; k <= D.k1; k++) {
        const code = D.code(i, k);
        if (code === SET) continue;
        const { solid, all } = at(D.az[k]), e = D.el[k];
        const want = e > all[2] ? SUN : !D.leaves && e > solid[2] ? TREE : e > all[0] ? PARTIAL : null;
        n++;
        // hidden for all five points: trees or shade
        if (want === null ? code !== SHADE && code !== TREE : code !== want) wrong++;
      }
    }
  }
  assert.ok(n > 100 * m.n, String(n));
  assert.equal(wrong, 0, `${wrong} of ${n}`);
});

test('the drawn curves are the same profiles', () => {
  for (let i = 0; i < m.n; i += 37) {
    const c = curves(m, i), at = profiles(m, i);
    for (let j = 0; j < c.skyline.length; j += 11) {
      const q = at(AZ_MIN + j * AZ_STEP);
      assert.equal(c.skyline[j], Math.fround(q.all[2])); assert.equal(c.roofs[j], Math.fround(q.solid[2]));
      assert.ok(c.roofs[j] <= c.skyline[j] && c.skyline[j] <= c.band[j]);
    }
  }
});

test('the colours of the path are the periods of the list', () => {
  for (const day of DAYS) {
    const D = m.day(day);
    for (let i = 0; i < m.n; i += 11) {
      const lit = new Set(D.periods(i).flatMap((p) => Array.from({ length: (p.to - p.from) / 5 }, (_, q) => p.from + q * 5)));
      const path = pathOf(D, i);
      assert.equal(path.filter((p) => p.state === 'sun').length, lit.size);
      for (const p of path) { assert.equal(p.state === 'sun', lit.has(p.min)); assert.equal(p.state, stateAt(D, i, p.min / 5)); assert.equal(p.label, p.min % 60 ? '' : String(p.min / 60)); }
    }
  }
  assert.equal(stateAt(m.day(DAYS[0]), 0, STEPS - 1), 'night');
});
