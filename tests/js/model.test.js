import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Model, classify, idHash, treesHaveLeaves, SUN, SHADE, TREE, PARTIAL, SET, STEP } from '../../docs/js/model.js';
import { fromParis, toParis, parisOffset, hhmm, addDays, isDay, parseHhmm } from '../../docs/js/time.js';
import { Weather, sky } from '../../docs/js/weather.js';

const meta = { az0: 48, azStep: 2, nAz: 133, nPoints: 5, quant: 0.25, layers: ['solid', 'all'], n: 4, ids: idHash(['a', 'b', 'c', 'd']) };
// place 0: open sky; 1: blocked west of 180°; 2: always blocked (255); 3: trees everywhere
const H = new Uint8Array(4 * 5 * 2 * 133);
for (let p = 0; p < 5; p++) for (let l = 0; l < 2; l++) for (let a = 0; a < 133; a++) {
  const at = (v) => ((v * 5 + p) * 2 + l) * 133 + a;
  H[at(1)] = 48 + 2 * a > 180 ? 255 : 0;
  H[at(2)] = 255;
  H[at(3)] = l === 1 ? 255 : 0;
}
const places = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
const m = new Model(places, meta, H);

test('places and horizon must be from the same build', () => {
  assert.equal(idHash([]), '811c9dc5');
  assert.equal(idHash(['foobar']), 'bf9cf968'); // published FNV-1a test vector
  assert.equal(idHash(['rb7864eea', 'c0a1']), '3a0c263c'); // same value in tests/test_horizon.py
  assert.throws(() => new Model([places[1], places[0], places[2], places[3]], meta, H), /different builds/);
  assert.throws(() => new Model(places, { ...meta, ids: undefined }, H), /different builds/);
  const data = (f) => readFileSync(new URL(`../../docs/data/${f}`, import.meta.url));
  const venues = JSON.parse(data('venues.json')).venues;
  assert.equal(new Model(venues, JSON.parse(data('horizon.json')), new Uint8Array(data('horizon.bin'))).n, venues.length);
});

test('Paris clock: offsets, both time changes, round trip', () => {
  assert.equal(parisOffset(Date.parse('2026-12-24T12:00Z')), 60);
  assert.equal(parisOffset(Date.parse('2026-06-15T12:00Z')), 120);
  assert.equal(new Date(fromParis('2026-06-15', 17 * 60)).toISOString(), '2026-06-15T15:00:00.000Z');
  assert.equal(new Date(fromParis('2026-03-29', 60)).toISOString(), '2026-03-29T00:00:00.000Z');
  assert.equal(new Date(fromParis('2026-03-29', 240)).toISOString(), '2026-03-29T02:00:00.000Z');
  assert.equal(new Date(fromParis('2026-10-25', 720)).toISOString(), '2026-10-25T11:00:00.000Z');
  for (const d of ['2026-01-01', '2026-03-29', '2026-10-25', '2027-12-31'])
    for (const t of [0, 299, 720, 1439]) assert.deepEqual(toParis(fromParis(d, t)), { day: d, min: t });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.ok(isDay('2028-02-29') && !isDay('2027-02-29') && !isDay('x'));
  assert.equal(hhmm(parseHhmm('17:05')), '17:05');
  assert.equal(parseHhmm('25:00'), null);
});

test('state: open, blocked, trees, night', () => {
  const noon = fromParis('2026-06-15', 14 * 60 - 60);
  assert.deepEqual(m.state(0, noon), { sun: 1, tree: 0, shade: 0, up: true });
  assert.equal(m.state(2, noon).shade, 1);
  assert.equal(m.state(3, noon).tree, 1);
  assert.equal(m.state(0, fromParis('2026-06-15', 60)).up, false);
});

test('the day table agrees with state()', () => {
  for (const day of ['2026-06-15', '2026-12-24', '2026-03-29', '2026-10-25']) {
    const d = m.day(day);
    for (let i = 0; i < 4; i++) for (let k = 0; k < 288; k++) {
      const s = m.state(i, fromParis(day, k * STEP));
      const c = s.up ? classify(Math.round(s.sun * 5), Math.round(s.tree * 5), d.leaves) : SET;
      if (k * STEP > 240) assert.equal(d.code(i, k), c, `${day} ${i} ${hhmm(k * STEP)}`);
    }
  }
});

test('sunny periods and next change', () => {
  const d = m.day('2026-06-15');
  const [p] = d.periods(1);
  assert.ok(p.to > 825 && p.to < 850, `sun leaves at solar noon (13:51), got ${hhmm(p.to)}`);
  assert.equal(d.sunnyUntil(1, p.from / STEP) * STEP, p.to);
  assert.equal(toParis(m.nextChange(1, fromParis('2026-06-15', 600))).min, p.to);
  assert.equal(d.periods(2).length, 0);
  assert.equal(d.longestFrom(0, d.k0) * STEP > 900, true);
});

test('leaves and classes', () => {
  assert.ok(treesHaveLeaves('2026-06-15') && !treesHaveLeaves('2026-12-24') && !treesHaveLeaves('2026-04-01'));
  assert.equal(classify(3, 0, true), SUN);
  assert.equal(classify(2, 3, true), PARTIAL);
  assert.equal(classify(2, 3, false), TREE);
  assert.equal(classify(0, 5, true), TREE);
  assert.equal(classify(0, 2, true), SHADE);
});

test('weather: sunshine belongs to the hour before the stamp', () => {
  const w = new Weather(), t0 = 1.8e9;
  w.h = { time: [t0, t0 + 3600, t0 + 7200], cloud_cover: [0, 50, 100], sunshine_duration: [0, 3600, 0], temperature_2m: [10, 12, 14], direct_radiation: [0, 500, 0] };
  w.t0 = t0 * 1000; w.n = 3; w.loaded = t0 * 1000;
  const x = w.at((t0 + 1800) * 1000);
  assert.equal(x.sun, 1); assert.equal(x.temp, 11); assert.equal(x.cloud, 25);
  assert.equal(sky(w.at((t0 + 5400) * 1000)), 'overcast');
  assert.equal(w.at((t0 + 9000) * 1000), null);
  assert.equal(w.at((t0 - 10) * 1000), null);
});
