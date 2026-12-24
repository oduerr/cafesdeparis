// Which pass of the 3D scene blocks the graphics chip? app.js loads this file only with ?perf=gpu.
//   &dpr=1.25  pixel ratio     &level=0..3  quality of the scene
//
// How it works. The WebGL2 calls of the 3D canvas are not carried out at once but written down for one frame. Then they are
// played back group by group (one program into one target), each closed with a fence, and the page polls the fence between
// its tasks. So nothing blocks: a pass of ten seconds is seen, named and shown, and the next step still comes.
// Limits. A fence ends the render pass: a tile based chip must store and load the picture once more, so single groups cost
// a little more than in real life. "ganz" = the whole frame with one fence at its end, "frei" = the scene runs by itself.
import { q, num, now, wait, raf, $, fix, at, sorted, DAY, go, life, clock, awake, until, forgetHeavy, device, overlay, idle, result } from './perf-util.js';

const STEP_MS = 6000, GROUP_MS = 12000, ALL_MS = 42000;
const realDpr = window.devicePixelRatio || 1;
const DRAWS = new Set(['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'blitFramebuffer']);
const AT_ONCE = /^(isContextLost|getExtension|getContextAttributes|create|getUniformLocation|getAttribLocation|getParameter$|getProgram|getShader|getActive|attachShader|compileShader|shaderSource|deleteShader|linkProgram)/; // no order needed
const ANSWER = /^(get|is|check|read|finish)/;  // these need everything before them
const UPLOAD = /^(texImage|texSubImage|bufferData|bufferSubData)/, SYNC = /^(clientWaitSync|waitSync|getSyncParameter|deleteSync|isSync)$/;
const GERMAN = { house: 'Häuser', mesh: 'Häuser', tree: 'Bäume', ground: 'Boden', sky: 'Himmel', wire: 'Kanten', line: 'Linien', dot: 'Marken', copy: 'Kopie', bake: 'Schatten backen', ao: 'Umgebungslicht' };
const FORMAT = { 32856: 'RGBA8', 32857: 'RGB10A2', 33321: 'R8', 33323: 'RG8', 33332: 'R16UI', 33338: 'RG16UI', 33189: 'D16', 33190: 'D24', 36012: 'D32F', 35056: 'D24S8', 34842: 'RGBA16F', 35898: 'R11G11B10F', 32849: 'RGB8' };
// Programs by a uniform that only they have, unless the scene gives a name (program.__name).
const KNOWN = [[/\bu_slope\b/, 'Schatten backen'], [/\bu_cell\b/, 'Umgebungslicht'], [/\bu_image\b/, 'Kopie'], [/\bu_horizon\b/, 'Himmel'], [/\bu_dash\b/, 'Linien'], [/\bu_at\b/, 'Marken'], [/\bu_bare\b/, 'Bäume'], [/\bu_shadow\b/, 'Häuser']];

let app = null, box = null, held = null, holding = false, heldId = -1, T = null, lines = [], t0 = 0, last = '';
const lost = () => !T || T.gl.isContextLost();
const left = () => ALL_MS - (clock() - t0);

// ---------- the scene's frames wait here ----------
window.requestAnimationFrame = (job) => {
  if (holding && /this\._raf\b/.test(Function.prototype.toString.call(job))) { held = job; return --heldId; }
  return raf(job);
};
const cancel = window.cancelAnimationFrame.bind(window);
window.cancelAnimationFrame = (id) => { if (id < 0) { if (id === heldId) held = null; } else cancel(id); };

// ---------- the calls of the 3D canvas ----------
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
  const gl = getContext.call(this, kind, ...more);
  if (holding && gl && kind === 'webgl2' && !(T && T.gl === gl)) T = trace(gl);
  return gl;
};
function trace(gl) {
  const raw = {}, src = new WeakMap(), info = new WeakMap();
  const s = { gl, raw, list: null, drew: 0, flushed: 0, first: new Map(), links: [], linking: new Map(), syncs: new WeakMap(), uploads: 0, uploadMs: 0, targets: new Map(), prog: null, fbo: null, draw: null, tex: null, rb: null, view: [0, 0] };
  const name = (p) => {
    if (!p) return '?';
    if (p.__name) { const [a, ...b] = String(p.__name).split('-'); return `${GERMAN[a] || a}${b.length ? ` ${b.join('-')}` : ''}`; }
    if (!src.has(p)) return '?';
    const text = src.get(p);
    return KNOWN.find(([r]) => r.test(text))?.[1] || (text.match(/uniform\s+\w+\s+([\w, ]+);/)?.[1] || 'unbekannt').slice(0, 22);
  };
  const target = () => { const f = s.draw; if (!f) return `Bildschirm ${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`; const o = info.get(f) || {}; return `${o.size || '?'} ${o.color || '-'}${o.depth ? `+${o.depth}` : ''}${o.samples ? ` x${o.samples}` : ''}`; };
  const watch = { // what is bound where; runs when the scene calls, also while the call itself waits
    shaderSource: (x, t) => src.set(x, t),
    attachShader: (p, x) => src.set(p, (src.get(p) || '') + (src.get(x) || '')),
    useProgram: (p) => { s.prog = p; },
    bindFramebuffer: (t, f) => { if (t !== gl.READ_FRAMEBUFFER) s.draw = f; },
    viewport: (x, y, w, h) => { s.view = [w, h]; },
    bindTexture: (t, x) => { s.tex = x; },
    bindRenderbuffer: (t, x) => { s.rb = x; },
    texStorage2D: (t, l, f, w, h) => { if (s.tex) info.set(s.tex, { size: `${w}x${h}`, format: f }); },
    texImage2D: (t, l, f, w, h) => { if (s.tex && !l && typeof h === 'number') info.set(s.tex, { size: `${w}x${h}`, format: f }); },
    renderbufferStorage: (t, f, w, h) => { if (s.rb) info.set(s.rb, { size: `${w}x${h}`, format: f }); },
    renderbufferStorageMultisample: (t, n, f, w, h) => { if (s.rb) info.set(s.rb, { size: `${w}x${h}`, format: f, samples: n }); },
    framebufferTexture2D: (t, a, tt, x) => attach(a, x), framebufferRenderbuffer: (t, a, rt, x) => attach(a, x),
  };
  const attach = (a, x) => {
    if (!s.draw || !x) return;
    const o = info.get(s.draw) || {}, i = info.get(x) || {}, f = FORMAT[i.format] || `0x${(i.format || 0).toString(16)}`;
    if (a === gl.COLOR_ATTACHMENT0) { o.size = i.size; o.color = f; o.samples = i.samples; } else o.depth = f;
    info.set(s.draw, o);
  };
  const describe = (m, a) => {
    const strip = a[0] === gl.TRIANGLE_STRIP || a[0] === gl.TRIANGLE_FAN;
    let n = 0, label = name(s.prog);
    if (m === 'drawArrays') n = strip ? a[2] - 2 : a[2] / 3;
    else if (m === 'drawArraysInstanced') n = (strip ? a[2] - 2 : a[2] / 3) * a[3];
    else if (m === 'drawElements') n = a[1] / 3;
    else if (m === 'drawElementsInstanced') n = (a[1] / 3) * a[4];
    else if (m === 'drawRangeElements') n = a[3] / 3;
    else label = 'Blit';
    const where = target();
    if (label === 'Linien') label = n > 1500 ? 'Kanten' : 'Bogen, Marken'; else if (label === 'Marken') label = 'Bogen, Marken';
    if (label === 'Schatten backen') label += ` ${s.view[0]}`;
    if (label === 'Kopie') label += s.draw ? ' > Mittel' : ' > Schirm';
    s.targets.set(label, `${where}, Fläche ${s.view.join('x')}`);
    return { label, where, n };
  };
  for (const m of new Set(Object.getOwnPropertyNames(WebGL2RenderingContext.prototype))) {
    if (m === 'constructor' || typeof Object.getOwnPropertyDescriptor(WebGL2RenderingContext.prototype, m)?.value !== 'function') continue;
    const f = raw[m] = gl[m].bind(gl);
    const direct = AT_ONCE.test(m), answer = ANSWER.test(m), drawing = DRAWS.has(m), see = watch[m];
    gl[m] = function (...a) {
      // While its frames are played back in parts, the scene must not judge the chip: it would end itself after 8 s, before the page
      // has the time of the pass that hangs. So its own fences count as reached; the page has others.
      if (m === 'clientWaitSync' && s.calm && holding) return gl.ALREADY_SIGNALED;
      if (m === 'deleteSync' && s.syncs.get(a[0]) === null) { s.syncs.set(a[0], false); return undefined; } // not made yet
      if (SYNC.test(m) && s.syncs.has(a[0])) { // a fence of the scene that waits here, or has waited
        const x = s.syncs.get(a[0]);
        return x ? f(x, ...a.slice(1)) : m === 'clientWaitSync' ? gl.TIMEOUT_EXPIRED : null;
      }
      if (SYNC.test(m)) return f(...a);
      see?.(...a);
      if (m === 'linkProgram') s.linking.set(a[0], now());
      if (direct) {
        const x = f(...a);
        if (m === 'getProgramParameter' && x === true && s.linking.has(a[0])) { s.links.push([a[0], now() - s.linking.get(a[0])]); s.linking.delete(a[0]); }
        return x;
      }
      if (!s.list) { // opening: at once, with the time of what is known to be slow
        if (UPLOAD.test(m)) { const t = now(), r = f(...a); s.uploads++; s.uploadMs += now() - t; return r; }
        if (drawing) describe(m, a);
        return f(...a);
      }
      if (m === 'fenceSync') { const x = {}; s.syncs.set(x, null); s.list.push({ f: () => { if (s.syncs.get(x) !== false) s.syncs.set(x, f(...a)); }, a: [], d: null }); return x; }
      if (answer) { if (s.list.some((c) => c.d)) s.flushed++; run(s.list); s.list.length = 0; return f(...a); }
      s.list.push({ f, a: a.map((x) => (ArrayBuffer.isView(x) && !(x instanceof DataView) ? x.slice() : Array.isArray(x) ? x.slice() : x)), d: drawing ? describe(m, a) : UPLOAD.test(m) && a.some((x) => ArrayBuffer.isView(x)) ? { label: 'Hochladen', where: '', n: 0 } : null });
      if (drawing) s.drew++;
      return undefined;
    };
  }
  s.name = name;
  return s;
}
const run = (list) => { for (const c of list) c.f(...c.a); };

/** Resolves with the ms until the fence is reached; Infinity: not within the limit. */
const channel = new MessageChannel();
let turn = null;
channel.port1.onmessage = () => { const f = turn; turn = null; f?.(); };
const nextTask = (late) => new Promise((r) => { if (late) setTimeout(r, 4); else { turn = r; channel.port2.postMessage(0); } });
async function fence(from, limit) {
  const { gl, raw } = T, x = raw.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  raw.flush();
  if (!x) return Infinity;
  for (;;) {
    await nextTask(clock() - from > 60);
    if (gl.isContextLost()) throw new Error('Kontext verloren');
    const r = raw.clientWaitSync(x, 0, 0), t = clock() - from;
    if (r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED) { raw.deleteSync(x); return t; }
    if (r === gl.WAIT_FAILED) throw new Error('clientWaitSync');
    if (t > limit) return Infinity;
  }
}

/** Carries out one waiting frame of the scene. how: 'einzeln' (each group) or 'ganz'; skip: labels that are left out. */
async function frame(st, how, skip) {
  if (!await until(() => held || lost(), 700) || lost()) return false;
  const job = held; held = null;
  T.list = []; T.drew = 0;
  const j = now();
  try { job(performance.now()); } finally { st.js.push(now() - j); }
  const list = T.list; T.list = null;
  if (!T.drew) { run(list); await wait(16); return true; } // the scene only waits
  const groups = [];
  let open = [];
  for (const c of list) {
    if (!c.d) { open.push(c); continue; }
    if (skip && c.d.label.startsWith(skip)) continue;
    const key = how === 'ganz' ? 'Bild' : `${c.d.label}|${c.d.where}`, g = groups.at(-1);
    if (g?.key === key) { g.list.push(...open, c); g.n += c.d.n; g.calls++; } else groups.push({ key, label: how === 'ganz' ? 'Bild' : c.d.label, list: [...open, c], n: c.d.n, calls: 1 });
    open = [];
  }
  if (!groups.length) { run(list.filter((c) => !c.d)); return true; }
  groups.at(-1).list.push(...open);
  st.frames++;
  for (const g of groups) {
    const name = g.label;
    T.now = name;
    keep('perf-gpu-now', name);
    while (document.hidden) await wait(100);
    const e = life.epoch, from = clock();
    run(g.list);
    const ms = await fence(from, Math.max(1000, Math.min(GROUP_MS, left())));
    if (e !== life.epoch) continue; // the page was hidden meanwhile
    const r = st.rows.get(name) || { ms: [], first: null, calls: 0, n: 0 };
    st.rows.set(name, r);
    r.calls = g.calls; r.n = g.n;
    if (!T.first.has(name)) { T.first.set(name, ms); r.first = ms; } else r.ms.push(ms);
    if (ms === Infinity) { st.note = `${name}: nach ${fix((clock() - from) / 1000)} s nicht fertig`; return false; }
  }
  return true;
}

// ---------- output ----------
const store = (f) => { try { return f(sessionStorage); } catch { return null; } }; // private mode
const keep = (k, v) => store((x) => x.setItem(k, v));
const forget = () => store((x) => { x.removeItem('perf-gpu'); x.removeItem('perf-gpu-now'); });
const put = (s) => {
  lines.push(...s.split('\n'));
  last = lines.join('\n');
  const pre = box.querySelector('pre');
  if (pre) pre.textContent = last;
  keep('perf-gpu', last);
};
const say = (s) => { const p = box.querySelector('p'); if (p) p.textContent = s; };
const show = (x) => (x === Infinity ? '>12 s' : fix(x));
const cols = (a) => `${a[0].padEnd(20).slice(0, 20)}${a.slice(1).map((x, i) => String(x).padStart([4, 5, 6, 8, 8, 8][i])).join('')}`;
const HEAD = cols(['', 'n', 'Aufr', 'Drei', 'erstes', 'med', 'max']);
function report(title, st) {
  const rows = [...st.rows].map(([k, r]) => { const a = sorted(r.ms); return cols([k, r.ms.length + (r.first != null ? 1 : 0), r.calls, r.n > 9999 ? `${Math.round(r.n / 1000)}k` : Math.round(r.n), r.first == null ? '' : show(r.first), a.length ? show(at(a, 0.5)) : '', a.length ? show(a.at(-1)) : '']); });
  put(`\n${title}: ${st.frames} Bilder${st.js.length ? `, JS ${fix(at(sorted(st.js), 0.5))} ms` : ''}${st.note ? `\n!! ${st.note}` : ''}\n${rows.length ? `${HEAD}\n${rows.join('\n')}` : 'keine Zeiten'}`);
}

/** more(i): called before each frame, false = enough. */
async function step(title, how, more, skip) {
  if (left() < 1500 || lost()) { put(`\n${title}: ausgelassen (${lost() ? 'Kontext verloren' : 'Zeit um'})`); return; }
  say(`${title} …`);
  const st = { frames: 0, rows: new Map(), js: [], note: '' }, begin = clock();
  try {
    for (let i = 0; more(i, st); i++) {
      if (clock() - begin > STEP_MS) { st.note ||= `nach ${STEP_MS / 1000} s abgebrochen`; break; }
      if (!await frame(st, how, skip)) break;
    }
  } catch (e) { T.list = null; st.note = `${e.message} bei: ${T.now || '?'}`; }
  report(title, st);
}
/** The scene runs by itself; only the times between the frames and the delay of the fences are taken. */
async function free(title, tick) {
  if (left() < 1500 || lost()) { put(`\n${title}: ausgelassen (${lost() ? 'Kontext verloren' : 'Zeit um'})`); return; }
  say(`${title} …`);
  holding = false;
  if (held) { const j = held; held = null; raf(j); }
  const { gl, raw } = T, dt = [], lag = [], open = [], begin = clock();
  let before = 0, e = life.epoch, frames = 0;
  await new Promise((done) => {
    let over = false;
    const end = () => { if (!over) { over = true; done(); } };
    const limit = setInterval(() => { if (clock() - begin > STEP_MS + 6000 || lost()) { clearInterval(limit); end(); } }, 100);
    const f = (ts) => {
      if (over) return;
      if (before && e === life.epoch) dt.push(ts - before);
      before = ts; e = life.epoch;
      while (open.length && raw.clientWaitSync(open[0][0], 0, 0) !== gl.TIMEOUT_EXPIRED) { const [x, t, e0] = open.shift(); if (e0 === life.epoch) lag.push(now() - t); raw.deleteSync(x); }
      if (lost() || clock() - begin > 2000) { clearInterval(limit); end(); return; }
      tick(frames++);
      raf(() => { if (lost()) return; const x = raw.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); raw.flush(); if (x) open.push([x, now(), life.epoch]); });
      raf(f);
    };
    raf(f);
  });
  const late = open.length;
  holding = true;
  const d = sorted(dt), l = sorted(lag);
  put(`\n${title}: ${dt.length} Bilder in ${fix((clock() - begin) / 1000)} s\nAbstand med ${fix(at(d, 0.5))}, p95 ${fix(at(d, 0.95))}, max ${fix(d.at(-1))} ms\nGPU fertig nach med ${fix(at(l, 0.5))}, max ${fix(l.at(-1))} ms, offen am Ende ${late}`);
  if (late && !lost()) { try { put(`danach ganz fertig nach ${show(await fence(clock(), Math.max(1000, Math.min(GROUP_MS, left()))))} ms`); } catch (x) { put(`!! ${x.message}`); } }
}

// ---------- course ----------
async function measure() {
  const hash = location.hash, shadows = app.S.shadows;
  lines = []; T = null; held = null; holding = true;
  const hides = life.hidden;
  box.className = 'log'; box.innerHTML = '<p></p><pre></pre>';
  say('Gerät ansehen, bitte nicht berühren');
  const remember = forgetHeavy();
  const on = await awake(true);
  put(`Cafés de Paris, GPU-Messung ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  put((await device(app.map?.painter?.context?.gl, realDpr)).map(([a, b]) => `${a}: ${b}`).join('\n'));
  put(`Bildschirm bleibt an: ${on ? 'ja' : 'nicht möglich'}`);
  t0 = clock();
  try { await course(); } catch (e) { console.error(e); put(`\n!! Abbruch: ${e.message}`); }
  // back to normal
  remember();
  const lostNow = !!T && lost();
  if (T) T.list = null; // from here on the calls go straight through; the scene is closed below
  holding = false;
  if (held) { const j = held; held = null; raf(j); }
  put(`\nDauer ${fix((clock() - t0) / 1000, 0)} s${lostNow ? (/too slow/.test(T.scene?._failed) ? ', 3D hat sich selbst beendet (zu langsam)' : ', Kontext VERLOREN') : ''}${life.hidden > hides ? `, Seite war ${life.hidden - hides}-mal verdeckt (diese Zeiten fehlen)` : ''}`);
  put('ms. n = Messungen, Aufr = Zeichenaufrufe je Bild, Drei = Dreiecke je Bild.\nerstes = mit Übersetzen der Pipeline, nicht in med und max.\neinzeln: nach jeder Gruppe ein Fence, kostet auf Kachel-GPUs etwas mehr.\nganz: ein Fence am Ende des Bildes. frei: ohne Eingriff.');
  if ($('#v3close')) $('#v3close').click();
  T = null;
  await wait(400);
  app.S.shadows = shadows;
  go(hash || '#');
  await awake(false);
  const text = last;
  forget();
  window.__perf = { text };
  result(box, { text, again: measure, shut: rest });
}

async function course() {
  const place = app.M.venues.find((v) => /charbon/i.test(v.name)) || app.M.venues[0];
  if ($('#v3close')) { $('#v3close').click(); await wait(400); }
  go(`#v=${encodeURIComponent(place.id).replace(/%2F/g, '/')}&d=${DAY}&t=13:00`);
  await until(() => $('#open3d') && app.D.day === DAY, 3000);
  await wait(400);
  say('3D öffnen …');
  let t = clock();
  $('#open3d').click();
  await until(() => $('[data-m=top]'), 6000);
  if ($('[data-m=top]')?.getAttribute('aria-pressed') !== 'true') $('[data-m=top]')?.click();
  await until(() => app.view?.scene, 14000);
  const scene = app.view?.scene;
  if (!scene || !T) throw new Error('die 3D-Szene hat sich nicht geöffnet');
  const level = num('level');
  if (scene.setQuality) scene.setQuality({ level: level ?? 0, lock: true });
  else { if ('_doubts' in scene) scene._doubts = 99; if (level != null && 'level' in scene) { scene.level = Math.min(3, Math.max(0, level)); scene._bakeDirty = true; } }
  put(`\nÖffnen: ${fix(clock() - t, 0)} ms bis zur Szene, Bildfläche ${T.gl.drawingBufferWidth}x${T.gl.drawingBufferHeight}, Stufe ${scene.level ?? scene.stats?.level ?? '?'}`);
  if (scene.stats?.open) put(`Öffnen, Schritte in ms: ${['compile', 'pipelines', 'picture', 'tiles', 'model', 'sun', 'all'].map((k) => `${k} ${scene.stats.open[k] ?? '–'}`).join(', ')}`);
  put(`Übersetzen (link bis fertig), ms: ${T.links.map(([p, ms]) => `${T.name(p)} ${fix(ms, 0)}`).join(', ') || 'nicht erfasst'}\nHochladen: ${T.uploads} Aufrufe, ${fix(T.uploadMs)} ms JS`);
  T.calm = true; T.scene = scene;
  t = clock();
  put(`GPU fertig mit allem vom Öffnen nach ${show(await fence(t, GROUP_MS))} ms`);
  const none = [];
  for (let i = 0; i < 12; i++) none.push(await fence(clock(), 1000));
  put(`Leerer Fence (Messfehler): med ${fix(at(sorted(none), 0.5))} ms`);

  const v = scene.getView(), D = app.D, noon = Math.round((D.k0 + D.k1) / 2);
  let turnBy = 0, k = noon;
  const rotate = () => scene.setView({ ...v, bearing: v.bearing + (turnBy += 4) });
  const time = () => { k = k >= D.k1 - 30 ? D.k0 + 30 : k + 2; scene.setSun({ az: D.az[k], el: D.el[k], state: 'sun' }); };
  const still = (i, st) => (i === 0 ? true : scene.stats ? !(scene.stats.still && !held) && i < 400 : st.frames < 13);
  rotate(); time();
  await step('Erstes Bild, bis es steht (einzeln)', 'einzeln', still);
  await step('Drehen (einzeln)', 'einzeln', (i, st) => st.frames < 10 && (rotate(), true));
  await step('Drehen (ganz)', 'ganz', (i, st) => st.frames < 10 && (rotate(), true));
  await step('Uhrzeit (einzeln)', 'einzeln', (i, st) => st.frames < 10 && (time(), true));
  await step('Uhrzeit (ganz)', 'ganz', (i, st) => st.frames < 10 && (time(), true));
  await wait(120);
  await step('Loslassen, verfeinern (einzeln)', 'einzeln', still);
  time();
  await step('Uhrzeit, bis es steht (ganz)', 'ganz', still);
  // the scene without help: the case that people see
  await free('Drehen (frei)', rotate);
  await free('Uhrzeit (frei)', time);
  // one kind of drawing left out: what does the frame cost without it, with no fence in between?
  for (const label of ['Schatten backen', 'Himmel', 'Boden', 'Häuser', 'Bäume', 'Kanten', 'Bogen']) {
    if (![...T.targets.keys()].some((x) => x.startsWith(label))) continue;
    await step(`Uhrzeit ohne ${label} (ganz)`, 'ganz', (i, st) => st.frames < 5 && (time(), true), label);
  }
  put(`\nZiele:\n${[...T.targets].map(([a, b]) => `${a}: ${b}`).join('\n')}`);
  if (T.flushed) put(`${T.flushed}-mal hat die Szene mitten im Bild auf die GPU gewartet: diese Teile sind ohne Zeit`);
}

const rest = () => idle(box, 'GPU-Messung, höchstens 45 Sekunden, bitte nicht berühren.', measure);
export function start(a) {
  app = a;
  box = overlay();
  if (num('dpr')) Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => num('dpr') });
  const old = store((x) => x.getItem('perf-gpu')), at0 = store((x) => x.getItem('perf-gpu-now'));
  forget();
  if (old) result(box, { text: `${old}\n\n!! Hier ist die Seite abgestürzt oder neu geladen worden${at0 ? `, zuletzt lief: ${at0}` : ''}.`, state: 'Ergebnis des letzten, abgebrochenen Laufs', again: measure, shut: rest });
  else rest();
}
