// Measuring display for real devices. app.js loads it only with ?perf=1 in the address; nothing is ever sent anywhere.
//   &dpr=1.5     pixel ratio of the map, the 3D scene and the chair (without it the map has its usual limit)
//   &level=0..3  quality level at which the 3D scene starts; &lock=1 keeps it there
//   &shadows=0   map without the shadow layer
// "Messung starten" drives a fixed course (Café Charbon, 15 June), then a short second one with fewer pixels.
// How to read it: a long frame with little JS and much GPU = too many pixels; much JS = the main thread.
// JS = all requestAnimationFrame callbacks of a frame. Timers and messages only show up under "Außerhalb der Bilder",
// and only when they made a frame longer than 50 ms (Chrome).

const q = new URLSearchParams(location.search);
const num = (k) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : null);
const now = () => performance.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const realDpr = window.devicePixelRatio || 1;
const raf = window.requestAnimationFrame.bind(window);
const $ = (s) => document.querySelector(s);
const fix = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(d));
const at = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null); // a is sorted
const sorted = (a) => a.filter((x) => x != null).sort((x, y) => x - y);
async function until(test, ms) { const t = now(); while (!test()) { if (now() - t > ms) return false; await wait(30); } return true; }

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
  if (ts !== stamp || !cur) { stamp = ts; cur = { t: ts, js: 0, gpu: null }; rec.frames.push(cur); poll(); }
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
  const r = rec = { frames: [], who: {} }, t0 = now();
  await new Promise((done) => {
    const go = (ts) => { const f = Math.min(1, (now() - t0) / ms); const perf = () => tick(f); timed(ts, perf); if (f < 1) raf(go); else done(); };
    raf(go);
  });
  const body = r.frames, who = r.who;
  r.who = {};
  let release = null;
  if (end) { // letting go starts more work than a move: it is measured on its own
    r.frames = []; cur = null;
    await new Promise((done) => { let n = 0; const go = (ts) => { const perf = () => { if (!n) end(); }; timed(ts, perf); if (++n < 14) raf(go); else done(); }; raf(go); });
    release = Math.max(...r.frames.slice(1).map((f, i) => f.t - r.frames[i].t));
  }
  for (let n = 0; n < 12 && [...gpu.values()].some((g) => g.open.length); n++) { await wait(25); poll(); }
  await wait(60);       // the observer reports a little later
  rec = null;
  return summary(name, body, who, release);
}
function summary(name, frames, share, release = null) {
  const dt = sorted(frames.slice(1).map((f, i) => f.t - frames[i].t)), js = sorted(frames.map((f) => f.js)), g = sorted(frames.map((f) => f.gpu));
  const total = dt.reduce((a, b) => a + b, 0), who = {};
  for (const e of longFrames) for (const s of e.scripts || []) {
    if (/perf\.js/.test(s.sourceURL)) continue; // that is the wrapper of the callbacks, see `share`
    const k = `${(s.sourceURL || '').split('/').pop().split('?')[0] || s.invokerType}:${s.sourceFunctionName || s.invoker || '?'}`;
    who[k] = (who[k] || 0) + s.duration;
  }
  return { name, n: frames.length, fps: total ? (dt.length / total) * 1000 : null, med: at(dt, 0.5), p95: at(dt, 0.95), max: dt.at(-1), slow: dt.length ? (dt.filter((x) => x > 33.4).length / dt.length) * 100 : null,
    js: at(js, 0.5), js95: at(js, 0.95), gpu: at(g, 0.5), gpu95: at(g, 0.95), release, share: Object.entries(share).map(([k, ms]) => [k, ms / frames.length]).filter((x) => x[1] >= 0.05).sort((a, b) => b[1] - a[1]), long: longFrames.length, who: Object.entries(who).sort((a, b) => b[1] - a[1]).slice(0, 3) };
}

// ---------- device ----------
function gpuName(gl) {
  if (!gl) return 'kein WebGL';
  const e = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}
async function refresh() {
  const t = [];
  await new Promise((done) => { const go = (ts) => { t.push(ts); if (t.length < 50) raf(go); else done(); }; raf(go); });
  const d = sorted(t.slice(1).map((x, i) => x - t[i]));
  return 1000 / at(d, 0.5);
}
async function device(gl) {
  let agent = navigator.userAgent;
  try {
    const u = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
    agent = [u.model, `${u.platform} ${u.platformVersion}`, ...u.fullVersionList.filter((x) => !/not.?a.?brand/i.test(x.brand)).map((x) => `${x.brand} ${x.version}`)].filter(Boolean).join(', ');
  } catch { /* not Chrome */ }
  let power = '';
  try { const b = await navigator.getBattery(); power = `${Math.round(b.level * 100)} %, ${b.charging ? 'lädt' : 'lädt nicht'}`; } catch { /* not Chrome */ }
  return [['Browser', agent], ['Grafik', gpuName(gl)], ['Bildfrequenz in Ruhe', `${fix(await refresh(), 0)} Hz`], ['Fenster', `${innerWidth} x ${innerHeight}, devicePixelRatio ${realDpr}`],
    ['Kerne, Speicher', `${navigator.hardwareConcurrency ?? '?'}, ${navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'unbekannt'}`],
    ['Akku', power], ['Weniger Bewegung', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'ja' : 'nein'], ['Schalter', location.search]].filter((x) => x[1]);
}

// ---------- course ----------
let app = null, box = null, hidden = false, running = false;
function setDpr(x, raw = false) {
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => x });
  app.map?.setPixelRatio(raw ? x : Math.min(2, x)); // the limit of app.js
}
const say = (s) => { box.querySelector('p').textContent = s; };
const size = (c) => (c ? `${c.width} x ${c.height}` : '–');
const DAY = '2026-06-15';
const go = (hash) => { if (location.hash !== hash) location.hash = hash; };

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
    const t = now();
    await wait(150); // the map starts to load in its next frames
    await until(() => map.areTilesLoaded() && (!app.S.shadows || window.__shadow?.stats.ready), 5000);
    facts.push(['Karte bereit nach', `${fix(now() - t, 0)} ms`], ['Bildfläche Karte', size(map.getCanvas())]);
    await wait(300);
    track(map.painter?.context?.gl);
    say(`${title}: 1 von 5, Karte, Uhrzeit`);
    rows.push(await step('Karte: Uhrzeit', 3500 * f, drag, drop));
    say(`${title}: 2 von 5, Karte, bewegen`);
    const legs = [{ center: [place.lon + 0.004, place.lat + 0.0015] }, { center: [place.lon, place.lat], zoom: 14.6 }, { zoom: 16 }];
    let leg = -1;
    rows.push(await step('Karte: bewegen', 3500 * f, (x) => { const n = Math.min(2, Math.floor(x * 3)); if (n !== leg) { leg = n; map.easeTo({ ...legs[n], duration: (3500 * f) / 3, easing: (y) => y, essential: true }); } }));
    untrack(map.painter?.context?.gl);
  }
  go(`#v=${encodeURIComponent(place.id).replace(/%2F/g, '/')}&d=${DAY}&t=13:00`);
  await until(() => $('#open3d'), 3000);
  await wait(500);
  say(`${title}: 3D öffnen`);
  const t = now();
  $('#open3d').click();
  await until(() => $('[data-m=top]'), 8000);
  if ($('[data-m=top]')?.getAttribute('aria-pressed') !== 'true') $('[data-m=top]')?.click();
  let opened = null, still = null;
  await until(() => { // the first picture and the flight to the place are part of what people see
    const s = app.view?.scene;
    if (s && opened == null) {
      opened = now() - t;
      const l = num('level');
      // private fields of the scene; without them the switch does nothing, and the result says so
      if (l != null && 'level' in s && '_bakeDirty' in s) { s.level = Math.min(3, Math.max(0, Math.round(l))); if (s.stats) s.stats.level = s.level; s._bakeDirty = true; } else if (l != null) facts.push(['Schalter level', 'ohne Wirkung']);
      if (q.get('lock') === '1') { if ('_doubts' in s) s._doubts = 99; else facts.push(['Schalter lock', 'ohne Wirkung']); }
      longFrames = []; cur = null; stamp = -1; rec = { frames: [], who: {} };
      track(s.gl);
    }
    if (s && (!s.stats || s.stats.still)) { still = now() - t; return true; }
    return s === undefined || (!app.view && now() - t > 1000);
  }, 15000);
  await wait(80); if (rec) poll();
  const flight = rec?.frames || [], whose = rec?.who || {}; rec = null;
  const scene = app.view?.scene;
  if (scene) {
    if (flight.length > 2) rows.push(summary('3D: Anflug', flight, whose));
    facts.push(['3D geladen, Bild steht', `${fix(opened, 0)} ms, ${fix(still, 0)} ms`], ['Bildfläche 3D', size(scene.canvas || $('#v3top canvas'))], ['3D-Stufe nach dem Anflug', scene.stats?.level ?? '–']);
    track(scene.gl);
    say(`${title}: 3 von 5, 3D drehen`);
    const v = scene.getView();
    rows.push(await step('3D: drehen', 3500 * f, (x) => scene.setView({ bearing: v.bearing + x * 300, pitch: v.pitch, distance: v.distance })));
    say(`${title}: 4 von 5, 3D, Uhrzeit`);
    rows.push(await step('3D: Uhrzeit', 3500 * f, drag, drop));
    untrack(scene.gl);
    const st = scene.stats;
    if (st) facts.push(['3D-Stufe am Ende', `${st.level}${st.steps?.length ? `, Schritte (Stufe, ms): ${st.steps.map((x) => x.join('/')).join('  ')}` : ', keine Schritte'}`]);
  } else facts.push(['3D', 'ließ sich nicht öffnen']);
  if (!app.view) { $('#open3d')?.click(); await until(() => $('[data-m=chair]'), 5000); }
  $('[data-m=chair]')?.click();
  await wait(300);
  say(`${title}: 5 von 5, Stuhl, Uhrzeit`);
  if (app.view) rows.push(await step('Stuhl: Uhrzeit', 3500 * f, drag, drop));
  facts.push(['Bildfläche Stuhl', size($('#v3chair'))]);
  $('[data-m=top]')?.click(); // the next course starts with the same perspective
  $('#v3close')?.click();
  await wait(700);
  return { title, rows, facts };
}

async function measure() {
  if (running) return;
  running = true; hidden = document.hidden;
  const hash = location.hash, shadows = app.S.shadows, first = num('dpr') || realDpr, second = first > 1.3 ? 1.25 : 0.75;
  box.className = 'run';
  box.innerHTML = '<p></p>';
  say('Gerät ansehen, bitte nicht berühren');
  let out;
  try {
    const gl = app.map?.painter?.context?.gl, dev = await device(gl), parts = [];
    setDpr(first, num('dpr') != null);
    parts.push(await course(1, `Lauf 1, Pixel x ${first}`));
    setDpr(second);
    parts.push(await course(0.45, `Lauf 2 (kurz), Pixel x ${second}`));
    out = { dev, parts };
  } catch (e) { console.error(e); out = { dev: [['Fehler', String(e?.message || e)]], parts: [] }; }
  rec = null; gpu.clear();
  setDpr(num('dpr') || realDpr, num('dpr') != null);
  app.S.shadows = shadows;
  go(hash || '#');
  running = false;
  show(out);
}

// ---------- result ----------
const HEAD = ['Schritt', 'fps', 'med', 'p95', 'max', '>33', 'JS', 'JS95', 'GPU', 'GPU95'];
const cells = (r) => [r.name, fix(r.fps, 0), fix(r.med), fix(r.p95), fix(r.max, 0), r.slow == null ? '–' : `${fix(r.slow, 0)}%`, fix(r.js), fix(r.js95), fix(r.gpu), fix(r.gpu95)];
const notes = (p) => [...p.facts.map(([a, b]) => `${a}: ${b}`),
  ...(p.rows.some((r) => r.release != null) ? [`Loslassen, längstes Bild: ${p.rows.filter((r) => r.release != null).map((r) => `${r.name} ${fix(r.release, 0)} ms`).join('; ')}`] : []),
  ...p.rows.map((r) => `JS je Bild, ${r.name}: ${r.share.map(([k, ms]) => `${k} ${fix(ms)} ms`).join(', ') || 'unter 0.1 ms'}${r.long ? `; ${r.long} Bilder über 50 ms` : ''}`),
  ...p.rows.filter((r) => r.who.length).map((r) => `Außerhalb der Bilder, ${r.name}: ${r.who.map(([k, ms]) => `${k} ${fix(ms, 0)} ms`).join(', ')}`)];
function asText({ dev, parts }) {
  const table = (rows) => { const all = [HEAD, ...rows.map(cells)], w = HEAD.map((_, c) => Math.max(...all.map((r) => r[c].length))); return all.map((r) => r.map((x, c) => (c ? x.padStart(w[c]) : x.padEnd(w[c]))).join('  ')).join('\n'); };
  return [`Cafés de Paris, Messung ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, hidden ? 'ACHTUNG: Die Seite war zwischendurch verdeckt, bitte wiederholen.' : '',
    ...dev.map(([a, b]) => `${a}: ${b}`), ...parts.flatMap((p) => ['', p.title, table(p.rows), ...notes(p)]), '', 'Zeiten in ms je Bild; fps = Bilder je Sekunde; >33 = Anteil der Bilder über 33 ms; JS = Hauptthread; 95 = 95-%-Wert'].filter((x, i) => x || i > 1).join('\n');
}
function show(out) {
  const text = asText(out), esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  box.className = 'done';
  box.innerHTML = `<div class="b"><button type="button" data-a="copy">Ergebnis kopieren</button>${navigator.share ? '<button type="button" data-a="share">Teilen</button>' : ''}<button type="button" data-a="again">Noch einmal</button><button type="button" data-a="shut" aria-label="Schließen">✕</button></div>`
    + `<p role="status">${hidden ? 'Die Seite war zwischendurch verdeckt, bitte wiederholen.' : 'Fertig. Bitte kopieren oder teilen.'}</p>`
    + out.parts.map((p) => `<h2>${esc(p.title)}</h2><table><tr>${HEAD.map((h) => `<th>${h}</th>`).join('')}</tr>${p.rows.map((r) => `<tr>${cells(r).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`).join('')
    + `<h2>Als Text</h2><pre>${esc(text)}</pre>`;
  box.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'copy') {
      try { await navigator.clipboard.writeText(text); say('Kopiert.'); } catch {
        const r = document.createRange(); r.selectNodeContents(box.querySelector('pre'));
        getSelection().removeAllRanges(); getSelection().addRange(r);
        say('Der Text unten ist markiert: bitte von Hand kopieren.');
      }
    } else if (a === 'share') { try { await navigator.share({ title: 'Messung', text }); } catch { /* cancelled */ } }
    else if (a === 'again') { box.onclick = null; measure(); }
    else if (a === 'shut') idle();
  };
  window.__perf = { ...out, text };
}
function idle() {
  box.className = '';
  box.innerHTML = '<button type="button" data-a="go">Messung starten</button><p>Etwa 40 Sekunden, bitte nicht berühren.</p>';
  box.onclick = (e) => { if (e.target.closest('[data-a=go]')) { box.onclick = null; measure(); } };
}

export function start(a) {
  app = a;
  const css = document.createElement('style');
  css.textContent = `#perf{position:fixed;z-index:20;top:calc(env(safe-area-inset-top,0px) + 64px);left:8px;right:8px;max-width:640px;padding:10px 12px;background:#14224d;color:#fff;border-radius:10px;font-size:15px;box-shadow:0 4px 18px rgba(0,0,0,.4)}
#perf.run{padding:5px 12px;right:auto;font-size:13px;pointer-events:none;top:auto;bottom:calc(var(--dock) + 74px)}
#perf.done{inset:0;max-width:none;border-radius:0;overflow:auto;padding:12px 10px calc(20px + env(safe-area-inset-bottom,0px));background:#fff;color:#14224d}
#perf button{min-height:48px;padding:0 14px;border-radius:8px;background:#ffc91f;color:#14224d;font-weight:700}
#perf .b{display:flex;flex-wrap:wrap;gap:8px;position:sticky;top:0}#perf p{margin:6px 0 0}#perf h2{font-size:16px;margin:16px 0 4px}
#perf table{border-collapse:collapse;width:100%;font-size:12.5px;font-stretch:76%;font-variant-numeric:tabular-nums}#perf td,#perf th{padding:5px 2px;text-align:right;border-bottom:1px solid #d9deec}#perf td:first-child,#perf th:first-child{text-align:left}
#perf pre{font:11px/1.45 ui-monospace,Menlo,monospace;white-space:pre;overflow-x:auto;-webkit-user-select:text;user-select:text}`;
  document.head.append(css);
  box = document.createElement('div');
  box.id = 'perf';
  document.body.append(box);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hidden = true; });
  if (num('dpr')) setDpr(num('dpr'), true);
  if (q.get('shadows') === '0') { app.S.shadows = false; $('#shadows').setAttribute('aria-pressed', 'false'); app.setTime(null, false); } // not stored
  idle();
}
