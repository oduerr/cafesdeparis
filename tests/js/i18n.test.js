import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_TEXTS } from '../../docs/js/i18n.js';

const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => (typeof v === 'object' && !Array.isArray(v) ? keys(v, `${p}${k}.`) : [`${p}${k}:${[...JSON.stringify(v).matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().filter((x, i, a) => a.indexOf(x) === i).join('')}`])).sort();
test('all languages have the same texts and variables', () => {
  for (const l of ['fr', 'en']) assert.deepEqual(keys(ALL_TEXTS[l]), keys(ALL_TEXTS.de));
});
