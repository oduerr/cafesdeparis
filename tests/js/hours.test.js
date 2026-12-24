import test from 'node:test';
import assert from 'node:assert/strict';
import { Hours, loadHours, OPEN, CLOSED, UNKNOWN, ALWAYS } from '../../docs/js/hours.js';

test('opening hours: open, closed, past midnight, broken, missing, square, holiday', async () => {
  assert.ok(await loadHours());
  const h = new Hours([
    { kind: 'cafe', hours: 'Mo-Fr 08:00-20:00' }, { kind: 'bar', hours: 'Mo-Su 17:00-02:00' },
    { kind: 'bar', hours: 'nonsense §' }, { kind: 'cafe' }, { kind: 'square' }, { kind: 'cafe', hours: 'Mo-Su 08:00-20:00; PH off' },
  ]);
  h.setDay('2026-12-24'); // a Thursday
  const at = (i, hour) => h.at(i, hour * 12);
  assert.equal(at(0, 12), OPEN); assert.equal(at(0, 21), CLOSED); assert.equal(h.until(0, 144), 1200);
  assert.equal(at(1, 1), OPEN); assert.equal(at(1, 12), CLOSED); assert.equal(at(1, 23), OPEN);
  assert.equal(at(2, 12), UNKNOWN); assert.equal(at(3, 12), UNKNOWN); assert.equal(at(4, 12), ALWAYS);
  h.setDay('2026-12-25');
  assert.equal(at(5, 12), CLOSED);
  h.setDay('2026-12-26');
  assert.equal(at(0, 12), CLOSED);
  assert.ok(await h.prepare());
});
