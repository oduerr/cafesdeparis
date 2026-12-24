// Regression tests for the bugs of the review of 24 December 2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Model, idHash, SUN, STEP, STEPS } from '../../docs/js/model.js';
import { longSunLimit, countSunny, bestStep, isLate, kindMatches, plain, pause, isGrey, streetOf, streetIndex, findStreets, tapChoice, findId } from '../../docs/js/logic.js';
import { hoursLines } from '../../docs/js/hours-text.js';
import { inArea, outline } from '../../docs/js/area.js';
import { Weather, sky } from '../../docs/js/weather.js';
import { Hours, loadHours, isHoliday, joinRules, OPEN, CLOSED, HOLIDAY } from '../../docs/js/hours.js';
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
  const shut = new Uint8Array(STEPS).fill(CLOSED);
  assert.equal(bestStep(D, countSunny(D, { use: all, hours: () => shut }), D.k0, () => null), -1);
  assert.deepEqual(countSunny(D, { use: all, hours: () => new Uint8Array(STEPS) }), any); // unknown hours count
  assert.deepEqual(countSunny(D, { use: all, hours: () => null }), any);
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
  const h = new Hours(['Mo-Su 10:00-24:00', 'Mo-Su 10:00-00:00', 'Mo-Su 10:00-02:00', '24/7', 'Mo-Su 00:00-02:30, 07:00-23:59'].map((hours) => ({ kind: 'bar', hours })));
  h.setDay('2026-12-28');
  const s = (i) => hoursText(h, h.v[i], i, 264);
  assert.equal(s(0), 'geöffnet bis 24:00'); assert.equal(s(1), 'geöffnet bis 24:00');
  assert.equal(s(2), 'geöffnet bis 02:00'); assert.equal(s(3), 'durchgehend geöffnet');
  assert.equal(s(4), 'geöffnet bis 02:30');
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
  assert.equal(tn('best', 1, { time: '10:00' }), '1 Ort um\u00a010:00\u00a0Uhr');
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

// ---------- user test of 24 December 2026 (revision 2) ----------
test('R2: a sunny place under grey sky does not promise sun', () => {
  const m = make([{ from: 100, to: 260 }]), D = m.day('2026-06-28'), k = 150, yes = () => true, no = () => false;
  assert.match(verdict(D, 0, k, true, yes), /^Ohne Schatten bis \d\d:\d\d, aber wohl bewölkt$/);
  assert.match(verdict(D, 0, k, true, no), /^In der Sonne bis/);
  const row = (g) => rowHtml(m.venues[0], 0, D, k, { at: () => 0 }, null, k, g);
  assert.match(row(yes), /wohl bewölkt/); assert.match(row(yes), /#8d9cc8/); assert.doesNotMatch(row(yes), /ffc91f/);
  assert.match(row(no), /noch/);
  assert.match(rowHtml(m.venues[0], 0, D, k, { at: () => CLOSED, until: () => 1440 }, null), /class="row closed"/);
  assert.ok(isGrey({ sun: 0.1 }) && !isGrey({ sun: 0.5 }) && !isGrey({ sun: 0, night: true }) && !isGrey(null));
});
test('R2: best time only inside the given window', () => {
  const m = make([{ from: 140, to: 170 }]), D = m.day('2026-12-28'), c = countSunny(D, { use: all }), a = D.periods(0)[0].from / STEP;
  assert.equal(bestStep(D, c, D.k0, () => null, a - 1), -1);
  assert.ok(bestStep(D, c, D.k0, () => null, a + 2) >= a);
});
test('R2: opening hours in words', () => {
  assert.deepEqual(hoursLines('Mo-Th 16:00-02:00; Fr,Sa 16:30-26:00; Su off', 'de'), ['Mo–Do 16–2\u00a0Uhr', 'Fr, Sa 16:30–2\u00a0Uhr', 'So geschlossen']);
  assert.deepEqual(hoursLines('Mo-Th 16:00-02:00', 'fr'), ['lun.–jeu. 16\u00a0h–2\u00a0h']);
  assert.deepEqual(hoursLines('Mo-Su 12:00-14:30,19:00-23:59', 'en'), ['daily 12:00–14:30, 19:00–24:00']);
  assert.deepEqual(hoursLines('Mo-Sa 08:00-24:00, Su 09:00-23:00', 'de'), ['Mo–Sa 8–24\u00a0Uhr', 'So 9–23\u00a0Uhr']);
  for (const x of ['"Ouverture prochainement"', 'Tu-Sa', 'sunrise-sunset', 'May-Aug: Mo-Fr 08:00-21:30', '11h30 - 00h', 'Sa (shabbat+00:45)-23:00', '', null]) assert.equal(hoursLines(x, 'de'), null, x);
});
test('R2: streets from the addresses', () => {
  assert.equal(streetOf('61V Place de la Réunion'), 'place de la Réunion'); assert.equal(streetOf('12 bis rue Oberkampf'), 'rue Oberkampf');
  assert.equal(streetOf('boulevard de Charonne'), 'boulevard de Charonne'); assert.equal(streetOf(undefined), '');
  const S = streetIndex([{ addr: '3 rue Oberkampf' }, { addr: '10 Rue Oberkampf' }, { addr: '1 boulevard Voltaire' }, {}]);
  assert.equal(S.length, 2);
  const f = (q) => findStreets(S, plain(q).split(' '));
  assert.deepEqual(f('Rue Oberkampf').exact[0].ids, [0, 1]); assert.equal(f('oberk').others[0].name, 'rue Oberkampf');
  assert.equal(f('bd Voltaire').exact.length, 1); assert.equal(f('kampf').others.length, 0);
});
test('last review: short forms of street names, old ids', () => {
  const S = streetIndex(['3 rue Saint-Maur', '1 avenue Gambetta', '2 rue Stendhal', '5 rue du Faubourg Saint-Antoine', '9 boulevard Voltaire'].map((addr) => ({ addr })));
  const f = (q) => findStreets(S, plain(q).split(/\s+/).filter(Boolean)), one = (q) => f(q).exact.map((x) => x.name).join();
  assert.equal(one('av. gambetta'), 'avenue Gambetta'); assert.equal(one('Rue St Maur'), 'rue Saint-Maur'); assert.equal(one('rue St. Maur'), 'rue Saint-Maur');
  assert.equal(one('bd. Voltaire'), 'boulevard Voltaire'); assert.equal(one('rue saint-maur'), 'rue Saint-Maur');
  assert.deepEqual(f('rue st').others.map((x) => x.name), ['rue Saint-Maur', 'rue Stendhal', 'rue du Faubourg Saint-Antoine']);
  assert.equal(f('.').others.length + f('.').exact.length, 0);
  const V = [{ id: 'r12345678' }, { id: 'cabcdef01' }];
  assert.deepEqual(['r12345678', 'c12345678', 'babcdef01', 'zzz', '', null].map((x) => findId(V, x)), [0, 0, 1, -1, -1, -1]);
});
test('last review: the morning of a holiday does not promise an opening time', async () => {
  await loadHours();
  const h = new Hours([{ kind: 'bar', hours: 'Mo-Su 17:00-23:00' }, { kind: 'bar', hours: 'Mo-Su 17:00-23:00; PH 18:00-22:00' }]);
  for (const day of ['2026-12-25', '2027-01-01']) {
    h.setDay(day);
    assert.equal(hoursText(h, h.v[0], 0, 102), 'Feiertag, Zeiten unsicher');
    assert.equal(hoursText(h, h.v[0], 0, 280), 'geschlossen');
    assert.equal(hoursText(h, h.v[1], 1, 102), 'geschlossen, öffnet um 18:00');
  }
  h.setDay('2026-12-28'); assert.equal(hoursText(h, h.v[0], 0, 102), 'geschlossen, öffnet um 17:00');
});
test('last review: the rule of the next day does not cut the hours after midnight', async () => {
  await loadHours();
  assert.equal(joinRules('Tu-Th 18:00-02:00; Fr,Sa 18:00-04:00; Su 10:00-12:00,14:00-18:00'), 'Tu-Th 18:00-02:00, Fr,Sa 18:00-04:00, Su 10:00-12:00,14:00-18:00');
  for (const x of ['Mo-Fr 18:00-02:00; Fr 18:00-04:00', 'Mo-Sa 18:00-02:00; Su off', 'Mo-Sa 18:00-02:00; PH,Su 10:00-12:00', '10:00-20:00; Su 10:00-12:00', 'Sa-Mo 18:00-02:00; Su 10:00-12:00',
    'May-Aug: Mo-Fr 08:00-21:30; Sa-Su 09:00-21:30', 'Mo-Fr 08:00-19:00; Dec 25 off', 'Mo-Fr "x"; Sa 10:00-12:00', '24/7', 'Mo-Fr 10:00+; Sa 10:00-12:00']) assert.equal(joinRules(x), x);
  assert.equal(joinRules('Mo 10:00-12:00; Tu 10:00-12:00; Mo 14:00-16:00'), 'Mo 10:00-12:00, Tu 10:00-12:00; Mo 14:00-16:00');
  const h = new Hours([{ kind: 'bar', hours: 'Tu-Th 18:00-02:00; Fr,Sa 18:00-04:00; Su 18:00-23:00' }]);
  h.setDay('2026-12-17'); assert.equal(hoursText(h, h.v[0], 0, 276), 'geöffnet bis 02:00'); // Thursday 23:00
  h.setDay('2026-12-18'); assert.equal(h.at(0, 12), OPEN); assert.equal(h.at(0, 30), CLOSED);
  h.setDay('2026-12-20'); assert.equal(h.at(0, 40), OPEN); assert.equal(h.at(0, 60), CLOSED);
});
test('R2: which place does a finger mean', () => {
  assert.deepEqual(tapChoice([{ i: 1, d: 3 }, { i: 2, d: 18 }]), [1]);
  assert.deepEqual(tapChoice([{ i: 1, d: 9 }, { i: 2, d: 7 }, { i: 3, d: 30 }]), [2, 1]);
  assert.deepEqual(tapChoice([]), []);
});
test('R2: area with data', () => {
  const A = [{ bbox: [0, 0, 2, 2] }, { bbox: [1, 1, 3, 3] }];
  assert.ok(inArea(A, 0.5, 0.5) && inArea(A, 2.5, 2.5) && !inArea(A, 2.5, 0.5) && inArea([], 9, 9));
  assert.ok(!inArea([{ bbox: [0, 0, 2, 2], ring: [[0, 0], [2, 0], [0, 2]] }], 1.5, 1.5));
  const len = outline(A).geometry.coordinates.reduce((s, [a, b]) => s + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]), 0);
  assert.equal(len, 12); // the outline of both together, without the lines inside
});
