import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sunPosition, sunTimes } from '../../docs/js/sun.js';

const ref = JSON.parse(readFileSync(new URL('./sun_reference.json', import.meta.url)));

test('sun position agrees with pvlib (SPA) within 0.05°', () => {
  let dAz = 0, dEl = 0;
  for (const [t, az, el] of ref.rows) {
    const p = sunPosition(new Date(t * 1000), ref.lat, ref.lon);
    // compare the angle on the sky, so that azimuth counts less for a high sun
    dAz = Math.max(dAz, Math.abs(((p.azimuth - az + 540) % 360) - 180) * Math.cos(el * Math.PI / 180));
    if (el > -0.5) dEl = Math.max(dEl, Math.abs(p.elevation - el));
  }
  console.log(`  ${ref.rows.length} instants, max error azimuth ${dAz.toFixed(4)}°, elevation ${dEl.toFixed(4)}°`);
  assert.ok(dAz < 0.05 && dEl < 0.05);
});

test('sunrise, sunset and noon within one minute', () => {
  let d = 0;
  for (const [r, s, n] of ref.times) {
    const t = sunTimes(new Date(r * 1000), ref.lat, ref.lon);
    d = Math.max(d, Math.abs(t.rise / 1000 - r), Math.abs(t.set / 1000 - s), Math.abs(t.noon / 1000 - n));
  }
  console.log(`  max error ${d.toFixed(0)} s`);
  assert.ok(d < 60);
});

test('24 December 2026: 17.7° at noon', () => {
  const { noon } = sunTimes(new Date('2026-12-24T12:00Z'), ref.lat, ref.lon);
  assert.ok(Math.abs(sunPosition(noon, ref.lat, ref.lon).elevation - 17.8) < 0.15);
});
