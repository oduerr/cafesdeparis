// Regression tests for the bugs of the review of 24 December 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Model, idHash, SUN, STEP, STEPS } from '../../docs/js/model.js';
import { longSunLimit, countSunny, bestStep, isLate, kindMatches, plain, pause } from '../../docs/js/logic.js';
import { Weather, sky } from '../../docs/js/weather.js';
import { Hours, loadHours, isHoliday, OPEN, CLOSED, HOLIDAY } from '../../docs/js/hours.js';
import { verdict, weatherHtml, rowHtml, hoursText } from '../../docs/js/views.js';
import { setLang, t, tn } from '../../docs/js/i18n.js';
import { addDays } from '../../docs/js/time.js';

setLang('de');
// Places with sun only between two azimuths; `gap` blocks one more bin
const make = (specs) => {
  const venues = specs.map((s, i) => ({ id: `v${i}`, name: `V${i}`, kind: 'cafe', hours: s.hours }));
  const H = new Uint8Array(specs.length * 5 * 2 * 133);
  specs.forEach((s, v) => { for (let p = 0; p < 5; p++) for (let l = 0; l < 2; l++) for (let a = 0; a < 133; a++) {
    const az = 48 + 2 * a;
    H[((v * 5 + p) * 2 + l) * 133 + a] = az >= s.from && az <= s.to && az !== s.gap ? 0 : 255;
  } });
  const meta = { az0: 48, azStep: 2, nAz: 133, nPoints: 5, quant: 0.25, layers: ['solid', 'all'], n: specs.length, ids: idHash(venues.map((v) => v.id)) };
  return new Model(venues, meta, H);
};
const all = () => true;

test('3: after sunset the opening filter uses the chosen time, not the first step of the next day', async () => {
  await loadHours();
  const m = make([{ from: 48, to: 312, hours: 'Mo-Su 17:00-23:00' }]), day = '2026-12-28', D = m.day(day), k = 240; // 20:00
  assert.ok(isLate(D, k) && !isLate(D, 144) && !isLate(D, 12));
  const H = new Hours(m.venues); H.setDay(day);
  const next = m.day(addDays(day, 1));
  assert.equal(H.at(0, k), OPEN);
  assert.equal(H.at(0, next.k0), CLOSED);
  assert.match(rowHtml(m.venues[0], 0, next, next.k0, H, null, k), /geöffnet bis 23:00/);
});

test('4: "1 h of sun" and the opening filter change the bars and the best time', () => {
  const m = make([{ from: 180, to: 186 }, { from: 200, to: 230 }]), D = m.day('2026-12-28');
  const limit = longSunLimit(D);
  assert.equal(limit[0], -1); // about 25 minutes of sun
  for (let k = 0; k < STEPS; k++) for (const i of [0, 1]) assert.equal(k <= limit[i], D.longestFrom(i, k) * STEP >= 60);
  const any = countSunny(D, { use: all }), long = countSunny(D, { use: all, long: true });
  const x = D.periods(0)[0].from / STEP + 1;
  assert.equal(any[x], 1); assert.equal(long[x], 0);
  const shut = new Uint8Array(STEPS);
  assert.equal(bestStep(D, countSunny(D, { use: all, open: () => shut }), D.k0, () => null), -1);
});

test('5: no sunshine at night, a clear night is "klar"', () => {
  const w = new Weather(), t0 = 1.8e9;
  w.h = { time: [t0, t0 + 3600], cloud_cover: [0, 0], sunshine_duration: [3600, 3600], temperature_2m: [5, 5], direct_radiation: [0, 0] };
  w.t0 = t0 * 1000; w.n = 2; w.loaded = t0 * 1000;
  const x = w.at((t0 + 60) * 1000, -20);
  assert.equal(x.sun, 0); assert.equal(sky(x), 'night');
  assert.equal(weatherHtml(x, false, ''), 'Klar, 5\u00a0°C.');
  assert.match(weatherHtml(w.at((t0 + 60) * 1000, 30), false, ''), /60 von 60 Minuten/);
  assert.equal(weatherHtml(null, false, 'loading'), t('wxLoading')); // 18
});

test('6: public holidays', async () => {
  for (const d of ['2026-01-01', '2026-04-06', '2026-05-14', '2026-05-25', '2027-03-29', '2028-04-17', '2030-06-10', '2026-12-25']) assert.ok(isHoliday(d), d);
  for (const d of ['2026-12-24', '2026-12-26', '2026-04-05', '2027-05-07']) assert.ok(!isHoliday(d), d);
  await loadHours();
  const h = new Hours([{ kind: 'cafe', hours: 'Mo-Su 10:00-20:00' }, { kind: 'cafe', hours: 'Mo-Su 10:00-20:00; PH off' }, { kind: 'bar', hours: 'Mo-Su,PH 18:00-02:00' }, { kind: 'bar', hours: 'Mo-Su 18:00-02:00' }]);
  const at = (i, hour) => h.at(i, hour * 12);
  for (const day of ['2026-12-25', '2027-01-01', '2028-01-01']) {
    h.setDay(day);
    assert.equal(at(0, 12), HOLIDAY); assert.equal(at(0, 8), CLOSED);
    assert.equal(at(1, 12), CLOSED);
    assert.equal(at(2, 19), OPEN);
    assert.equal(at(3, 1), OPEN); // still the evening before, a normal day
    assert.equal(at(3, 19), HOLIDAY);
    assert.equal(hoursText(h, h.v[0], 0, 144), 'Feiertag, Zeiten unsicher');
  }
  h.setDay('2027-01-02');
  assert.equal(at(1, 12), OPEN); assert.equal(at(0, 12), OPEN); assert.equal(at(3, 1), HOLIDAY);
});

test('7: 24:00 is not "after midnight"', async () => {
  await loadHours();
  const h = new Hours(['Mo-Su 10:00-24:00', 'Mo-Su 10:00-00:00', 'Mo-Su 10:00-02:00', '24/7'].map((hours) => ({ kind: 'bar', hours })));
  h.setDay('2026-12-28');
  const s = (i) => hoursText(h, h.v[i], i, 264);
  assert.equal(s(0), 'geöffnet bis 24:00'); assert.equal(s(1), 'geöffnet bis 24:00');
  assert.equal(s(2), 'geöffnet bis nach Mitternacht'); assert.equal(s(3), 'geöffnet bis nach Mitternacht');
});

test('10: a closed gap is not the end of the sun', () => {
  // one bin of 2° in shade: the sun needs less than 15 minutes for it
  let hit = 0;
  for (const gap of [150, 170, 190, 210]) {
    const m = make([{ from: 100, to: 260, gap }]), D = m.day('2026-06-28');
    for (let k = D.k0; k <= D.k1; k++) if (D.code(0, k) !== SUN && D.good[k]) { hit++; assert.match(verdict(D, 0, k, true), /^Kurz im Schatten, dann Sonne bis \d\d:\d\d$/); }
    assert.equal(verdict(D, 0, D.k1 - 3, true), 'Heute keine Sonne mehr');
    assert.equal(verdict(D, 0, D.k1 - 3, false), 'An diesem Tag keine Sonne mehr');
  }
  assert.ok(hit > 0);
});

test('11: no better time when no sun is left', () => {
  const m = make([{ from: 140, to: 170 }]), D = m.day('2026-12-28'), c = countSunny(D, { use: all });
  const end = D.periods(0)[0].to / STEP;
  assert.ok(bestStep(D, c, D.k0, () => null) > 0);
  assert.equal(bestStep(D, c, end, () => null), -1);
  assert.equal(bestStep(D, c, STEPS, () => null), -1);
});

test('9, 17, 19: pauses, singular, search text', () => {
  assert.deepEqual([1, 2, 3, 5, 6, 40].map((n) => pause(n) / 60000), [1, 2, 4, 16, 30, 30]);
  assert.equal(tn('best', 1, { time: '10:00' }), 'Um 10:00: 1 Ort');
  assert.equal(plain('L’ŒUF de Sœur-Cœur'), 'l oeuf de soeur coeur');
  assert.equal(plain('Œuf'), plain('oeuf'));
});

test('9: weather requests: one at a time, pauses after errors', async () => {
  const real = globalThis.fetch; let n = 0;
  globalThis.fetch = async () => { n++; throw new Error('offline'); };
  try {
    const w = new Weather();
    await Promise.all([w.load(), w.load(), w.load()]);
    await w.load();
    assert.equal(n, 1);
    w.next = 0; await w.load();
    assert.equal(n, 2);
    assert.ok(w.next - Date.now() > 110000);
  } finally { globalThis.fetch = real; }
});

test('kind filter: second kinds, pubs, missing field', () => {
  const f = (v, ...k) => kindMatches(v, new Set(k));
  assert.ok(f({ kind: 'restaurant', also: ['cafe'] }, 'cafe') && f({ kind: 'restaurant', also: ['cafe'] }, 'restaurant'));
  assert.ok(!f({ kind: 'restaurant' }, 'cafe') && f({ kind: 'pub' }, 'bar') && f({ kind: 'park' }) && f({ kind: 'park' }, 'park', 'bar'));
});
