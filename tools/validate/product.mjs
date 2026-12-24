// Reads queries.json [[venue, day, minute]…], writes what the site's own code says for each.
import { readFileSync, writeFileSync } from 'node:fs';
import { Model } from '../../docs/js/model.js';
import { sunPosition } from '../../docs/js/sun.js';
import { fromParis } from '../../docs/js/time.js';
const D = new URL('../../data/build/validate/' + (process.env.SNAP || 'snap') + '/', import.meta.url), O = new URL('../../data/build/validate/', import.meta.url);
const j = (f) => JSON.parse(readFileSync(f));
const m = new Model(j(new URL('venues.json', D)).venues, j(new URL('horizon.json', D)), new Uint8Array(readFileSync(new URL('horizon.bin', D))));
writeFileSync(new URL('answers.json', O), JSON.stringify(j(new URL('queries.json', O)).map(([i, day, min]) => {
  const ms = fromParis(day, min), s = sunPosition(ms, 48.862, 2.388), r = m.state(i, ms), d = m.day(day), k = Math.round(min / 5);
  return { ms, az: s.azimuth, el: s.elevation, ...r, code: d.code(i, k), dayEl: d.el[k] };
})));
