// Measuring display for real devices. app.js loads it only with ?perf=1 in the address; nothing is ever sent anywhere.
//   &dpr=1.5     pixel ratio of the map, the 3D scene and the chair (without it the map has its usual limit)
//   &level=0..3  quality level at which the 3D scene starts; &lock=1 keeps it there
//   &shadows=0   map without the shadow layer
// "Messung starten" drives a fixed course (Café Charbon, 15 June), then a short second one with fewer pixels.
// How to read it: a long frame with little JS and much GPU = too many pixels; much JS = the main thread.
// JS = all requestAnimationFrame callbacks of a frame. Timers and messages only show up under "Außerhalb der Bilder",
// and only when they made a frame longer than 50 ms (Chrome).

import { q, num, now, wait, raf, $, esc, fix, at, sorted, DAY, go, life, clock, awake, until, forgetHeavy, device, overlay, idle as rest, result } from './perf-util.js';

const realDpr = window.devicePixelRatio || 1;

// ---------- recording ----------
let rec = null, cur = null, stamp = -1;
const gpu = new Map();   // WebGL2 context -> { ext, open: [[query, frame]] }
function track(gl) {
  if (!gl || gpu.has(gl)) return;
  const ext = gl.createQuery && gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (ext) gpu.set(gl, { ext, open: [] });
}
function untrack(gl) { gpu.delete(gl); }
function frameOf(ts) {
  if (ts !== stamp || !cur) { stamp = ts; cur = { t: ts, js: 0, gpu: null, e: life.epoch }; rec.frames.push(cur); poll(); }
  return cur;
}
function poll() {
  for (const [gl, g] of gpu) {
    if (gl.isContextLost()) { gpu.delete(gl); continue; }
    if (gl.getParameter(g.ext.GPU_DISJOINT_EXT)) { for (const [x] of g.open) gl.deleteQuery(x); g.open.length = 0; continue; }
    while (g.open.length && gl.getQueryParameter(g.open[0][0], gl.QUERY_RESULT_AVAILABLE)) {
      const [x, f] = g.open.shift();
      f.gpu = (f.gpu || 0) + gl.getQueryParameter(x, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(x);
    }
  }
}
/** Whose callback is it? The functions have few names, but their source says enough. */
function owner(job) {
  if (job.name === 'frame') return 'App';
  const src = Function.prototype.toString.call(job);
  return /this\._raf\b/.test(src) ? '3D-Szene' : /theme\.camera/.test(src) ? 'Stuhl schwenken' : job.name === 'perf' ? 'Messung' : 'Karte und Rest';
}
function timed(ts, job) {
  if (!rec) { job(ts); return; }
  const f = frameOf(ts), open = [];
  for (const [gl, g] of gpu) if (!gl.isContextLost()) { const x = gl.createQuery(); gl.beginQuery(g.ext.TIME_ELAPSED_EXT, x); open.push([gl, g, x]); }
  const t = now();
  try { job(ts); } finally {
    const ms = now() - t, k = owner(job);
    f.js += ms;
    rec.who[k] = (rec.who[k] || 0) + ms;
    for (const [gl, g, x] of open) { gl.endQuery(g.ext.TIME_ELAPSED_EXT); g.open.push([x, f]); }
  }
}
window.requestAnimationFrame = (job) => raf((ts) => timed(ts, job));

let longFrames = [];
try {
  new PerformanceObserver((l) => { if (rec) longFrames.push(...l.getEntries()); }).observe({ type: 'long-animation-frame' });
} catch { /* only Chrome has it */ }

/** Runs tick(0..1) in every frame for ms and measures. */
async function step(name, ms, tick, end) {
  longFrames = []; cur = null; stamp = -1;
  const r = rec = { frames: [], who: {} }, t0 = clock();
  await new Promise((done) => {
    const go = (ts) => { const f = Math.min(1, (clock() - t0) / ms); const perf = () => tick(f); timed(ts, perf); if (f < 1) raf(go); else done(); };
    raf(go);
  });
  const body = r.frames, who = r.who;
  r.who = {};
  let release = null;
  if (end) { // letting go starts more work than a move: it is measured on its own
    r.frames = []; cur = null;
    await new Promise((done) => { let n = 0; const go = (ts) => { const perf = () => { if (!n) end(); }; timed(ts, perf); if (++n < 14) raf(go); else done(); }; raf(go); });
    release = Math.max(...gaps(r.frames));
  }
  for (let n = 0; n < 12 && [...gpu.values()].some((g) => g.open.length); n++) { await wait(25); poll(); }
  await wait(60);       // the observer reports a little later
  rec = null;
  return summary(name, body, who, release);
}
/** Times between the frames; one with a hidden page in between does not count. */
const gaps = (frames) => frames.slice(1).map((f, i) => (f.e === frames[i].e ? f.t - frames[i].t : null)).filter((x) => x != null);
function summary(name, frames, share, release = null) {
  const dt = sorted(gaps(frames)), js = sorted(frames.map((f) => f.js)), g = sorted(frames.map((f) => f.gpu));
  const total = dt.reduce((a, b) => a + b, 0), who = {};
  for (const e of longFrames) for (const s of e.scripts || []) {
    if (/perf\.js/.test(s.sourceURL)) continue; // that is the wrapper of the callbacks, see `share`
    const k = `${(s.sourceURL || '').split('/').pop().split('?')[0] || s.invokerType}:${s.sourceFunctionName || s.invoker || '?'}`;
    who[k] = (who[k] || 0) + s.duration;
  }
  return { name, n: frames.length, fps: total ? (dt.length / total) * 1000 : null, med: at(dt, 0.5), p95: at(dt, 0.95), max: dt.at(-1), slow: dt.length ? (dt.filter((x) => x > 33.4).length / dt.length) * 100 : null,
    js: at(js, 0.5), js95: at(js, 0.95), gpu: at(g, 0.5), gpu95: at(g, 0.95), release, share: Object.entries(share).map(([k, ms]) => [k, ms / frames.length]).filter((x) => x[1] >= 0.05).sort((a, b) => b[1] - a[1]), long: longFrames.length, who: Object.entries(who).sort((a, b) => b[1] - a[1]).slice(0, 3) };
}

// ---------- course ----------
let app = null, box = null, hidden = 0, running = false;
function setDpr(x, raw = false) {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => x });
  app.map?.setPixelRatio(raw ? x : Math.min(2, x)); // the limit of app.js
}
const say = (s) => { box.querySelector('p').textContent = s; };
const size = (c) => (c ? `${c.width} x ${c.height}` : '–');

/** f = length of the steps: 1 is the whole course. */
async function course(f, title) {
  const { map } = app, rows = [], facts = [];
  const place = app.M.venues.find((v) => /charbon/i.test(v.name)) || app.M.venues[0];
  if ($('#v3close')) { $('#v3close').click(); await wait(400); }
  go(`#d=${DAY}&t=09:00`);
  await wait(300);
  const from = app.D.k0 * 5, to = app.D.k1 * 5;
  const drag = (x) => app.setTime(Math.round(from + (x < 0.5 ? 2 * x : 2 - 2 * x) * (to - from)), false); // there and back
  const drop = () => app.setTime(780, true);
  if (map) {
    say(`${title}: Karte laden`);
    map.jumpTo({ center: [place.lon, place.lat], zoom: 16 });
    const t = clock();
    await wait(150); // the map starts to load in its next frames
    await until(() => map.areTilesLoaded() && (!app.S.shadows || window.__shadow?.stats.ready), 5000);
    facts.push(['Karte bereit nach', `${fix(clock() - t, 0)} ms`], ['Bildfläche Karte', size(map.getCanvas())]);
    await wait(300);
    track(map.painter?.context?.gl);
    say(`${title}: 1 von 6, Karte, Uhrzeit`);
    rows.push(await step('Karte: Uhrzeit', 3500 * f, drag, drop));
    say(`${title}: 2 von 6, Karte, bewegen`);
    const legs = [{ center: [place.lon + 0.004, place.lat + 0.0015] }, { center: [place.lon, place.lat], zoom: 14.6 }, { zoom: 16 }];
    let leg = -1;
    rows.push(await step('Karte: bewegen', 3500 * f, (x) => { const n = Math.min(2, Math.floor(x * 3)); if (n !== leg) { leg = n; map.easeTo({ ...legs[n], duration: (3500 * f) / 3, easing: (y) => y, essential: true }); } }));
    untrack(map.painter?.context?.gl);
  }
  go(`#v=${encodeURIComponent(place.id).replace(/%2F/g, '/')}&d=${DAY}&t=13:00`);
  await until(() => $('#open3d'), 3000);
  await wait(500);
  // the chair alone, before the graphics chip has anything to do with the scene
  go(`${location.hash}&3d=chair`);
  await until(() => app.view?.L, 6000);
  await wait(400);
  say(`${title}: 3 von 6, Stuhl allein, Uhrzeit`);
  if (app.view) rows.push(await step('Stuhl allein: Uhrzeit', 3500 * f, drag, drop));
  $('#v3close')?.click();
  await until(() => !app.view && $('#open3d'), 3000);
  await wait(400);
  say(`${title}: 3D öffnen`);
  const t = clock();
  $('#open3d').click();
  await until(() => $('[data-m=top]'), 8000);
  if ($('[data-m=top]')?.getAttribute('aria-pressed') !== 'true') $('[data-m=top]')?.click();
  let opened = null, still = null;
  await until(() => { // the first picture and the flight to the place are part of what people see
    const s = app.view?.scene;
    if (s && opened == null) {
      opened = clock() - t;
      const l = num('level');
      const lock = q.get('lock') === '1';
      if (s.setQuality) { if (l != null || lock) s.setQuality({ ...(l != null && { level: Math.min(3, Math.max(0, Math.round(l))) }), lock }); }
      else { // an older scene: private fields; without them the switch does nothing, and the result says so
        if (l != null && 'level' in s && '_bakeDirty' in s) { s.level = Math.min(3, Math.max(0, Math.round(l))); if (s.stats) s.stats.level = s.level; s._bakeDirty = true; } else if (l != null) facts.push(['Schalter level', 'ohne Wirkung']);
        if (lock) { if ('_doubts' in s) s._doubts = 99; else facts.push(['Schalter lock', 'ohne Wirkung']); }
      }
      longFrames = []; cur = null; stamp = -1; rec = { frames: [], who: {} };
      track(s.gl);
    }
    if (s && (!s.stats || s.stats.still)) { still = clock() - t; return true; }
    return clock() - t > 1000 && (!app.view || app.view.mode !== 'top'); // closed, or changed to the chair
  }, 15000);
  await wait(80); if (rec) poll();
  const flight = rec?.frames || [], whose = rec?.who || {}; rec = null;
  const scene = app.view?.scene;
  if (scene) {
    if (flight.length > 2) rows.push(summary('3D: Anflug', flight, whose));
    facts.push(['3D geladen, Bild steht', `${fix(opened, 0)} ms, ${fix(still, 0)} ms`], ['Bildfläche 3D', size(scene.canvas || $('#v3top canvas'))], ['3D-Stufe nach dem Anflug', scene.stats?.level ?? '–']);
    const o = scene.stats?.open;
    if (o) facts.push(['3D öffnen, ms', opening(o)]);
    track(scene.gl);
    say(`${title}: 4 von 6, 3D drehen`);
    const v = scene.getView();
    rows.push(await step('3D: drehen', 3500 * f, (x) => app.view?.scene === scene && scene.setView({ bearing: v.bearing + x * 300, pitch: v.pitch, distance: v.distance })));
    say(`${title}: 5 von 6, 3D, Uhrzeit`);
    rows.push(await step('3D: Uhrzeit', 3500 * f, drag, drop));
    untrack(scene.gl);
    const st = scene.stats;
    if (st) facts.push(['3D-Stufe am Ende', `${st.level}${st.steps?.length ? `, Schritte (Stufe, ms): ${st.steps.map((x) => x.join('/')).join('  ')}` : ', keine Schritte'}`]);
    if (app.view?.scene !== scene) facts.push(['3D', 'hat sich während der Messung beendet (zu langsam)']);
  } else facts.push(['3D', opened == null ? 'ließ sich nicht öffnen' : `hat sich nach ${fix(clock() - t, 0)} ms beendet (zu langsam)`]);
  if (!app.view) { $('#open3d')?.click(); await until(() => $('[data-m=chair]'), 5000); }
  $('[data-m=chair]')?.click();
  await wait(300);
  say(`${title}: 6 von 6, Stuhl nach 3D, Uhrzeit`);
  if (app.view) rows.push(await step('Stuhl nach 3D: Uhrzeit', 3500 * f, drag, drop));
  facts.push(['Bildfläche Stuhl', size($('#v3chair > canvas'))]);
  $('[data-m=top]')?.click(); // the next course starts with the same perspective
  $('#v3close')?.click();
  await wait(700);
  return { title, rows, facts };
}

/** What the opening of the scene consists of; the steps partly run at the same time. */
const opening = (o) => ['compile', 'pipelines', 'picture', 'tiles', 'model', 'sun', 'all'].map((k) => `${k} ${o[k] ?? '–'}`).join(', ');

async function measure() {
  if (running) return;
  running = true; hidden = life.hidden;
  const hash = location.hash, shadows = app.S.shadows, first = num('dpr') || realDpr, second = first > 1.3 ? 1.25 : 0.75;
  box.className = 'run';
  box.innerHTML = '<p></p>';
  say('Gerät ansehen, bitte nicht berühren');
  let out;
  const remember = forgetHeavy();
  const on = await awake(true);
  try {
    const gl = app.map?.painter?.context?.gl, dev = [...await device(gl, realDpr), ['Bildschirm bleibt an', on ? 'ja' : 'nicht möglich']], parts = [];
    setDpr(first, num('dpr') != null);
    parts.push(await course(1, `Lauf 1, Pixel x ${first}`));
    setDpr(second);
    parts.push(await course(0.45, `Lauf 2 (kurz), Pixel x ${second}`));
    out = { dev, parts };
  } catch (e) { console.error(e); out = { dev: [['Fehler', String(e?.message || e)]], parts: [] }; }
  remember();
  rec = null; gpu.clear();
  setDpr(num('dpr') || realDpr, num('dpr') != null);
  app.S.shadows = shadows;
  go(hash || '#');
  running = false;
  await awake(false);
  show(out);
}

// ---------- result ----------
const HEAD = ['Schritt', 'n', 'fps', 'med', 'p95', 'max', '>33', 'JS', 'JS95', 'GPU', 'GPU95'];
const cells = (r) => [r.name, String(r.n), fix(r.fps, 0), fix(r.med), fix(r.p95), fix(r.max, 0), r.slow == null ? '–' : `${fix(r.slow, 0)}%`, fix(r.js), fix(r.js95), fix(r.gpu), fix(r.gpu95)];
const notes = (p) => [...p.facts.map(([a, b]) => `${a}: ${b}`),
  ...(p.rows.some((r) => r.release != null) ? [`Loslassen, längstes Bild: ${p.rows.filter((r) => r.release != null).map((r) => `${r.name} ${fix(r.release, 0)} ms`).join('; ')}`] : []),
  ...p.rows.map((r) => `JS je Bild, ${r.name}: ${r.share.map(([k, ms]) => `${k} ${fix(ms)} ms`).join(', ') || 'unter 0.1 ms'}${r.long ? `; ${r.long} Bilder über 50 ms` : ''}`),
  ...p.rows.filter((r) => r.who.length).map((r) => `Außerhalb der Bilder, ${r.name}: ${r.who.map(([k, ms]) => `${k} ${fix(ms, 0)} ms`).join(', ')}`)];
function asText({ dev, parts }) {
  const table = (rows) => { const all = [HEAD, ...rows.map(cells)], w = HEAD.map((_, c) => Math.max(...all.map((r) => r[c].length))); return all.map((r) => r.map((x, c) => (c ? x.padStart(w[c]) : x.padEnd(w[c]))).join('  ')).join('\n'); };
  return [`Cafés de Paris, Messung ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, life.hidden > hidden ? `Die Seite war ${life.hidden - hidden}-mal verdeckt; diese Zeiten sind nicht enthalten.` : '',
    ...dev.map(([a, b]) => `${a}: ${b}`), ...parts.flatMap((p) => ['', p.title, table(p.rows), ...notes(p)]), '', 'n = Bilder; Zeiten in ms je Bild; fps = Bilder je Sekunde; >33 = Anteil der Bilder über 33 ms; JS = Hauptthread; 95 = 95-%-Wert'].filter((x, i) => x || i > 1).join('\n');
}
function show(out) {
  const text = asText(out);
  const html = `${out.parts.map((p) => `<h2>${esc(p.title)}</h2><table><tr>${HEAD.map((h) => `<th>${h}</th>`).join('')}</tr>${p.rows.map((r) => `<tr>${cells(r).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`).join('')}<h2>Als Text</h2>`;
  result(box, { text, html, again: measure, shut: idle });
  window.__perf = { ...out, text };
}
const idle = () => rest(box, 'Etwa 50 Sekunden, bitte nicht berühren.', measure);

export function start(a) {
  app = a;
  box = overlay();
  if (num('dpr')) setDpr(num('dpr'), true);
  if (q.get('shadows') === '0') { app.S.shadows = false; $('#shadows').setAttribute('aria-pressed', 'false'); app.setTime(null, false); } // not stored
  idle();
}
