// Shared by the two measuring displays perf.js and perf-gpu.js; never loaded without ?perf in the address.
export const q = new URLSearchParams(location.search);
export const num = (k) => (q.get(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : null);
export const now = () => performance.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const raf = window.requestAnimationFrame.bind(window); // the real one: both displays replace it
export const $ = (s) => document.querySelector(s);
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const fix = (x, d = 1) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(d));
export const at = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))] : null); // a is sorted
export const sorted = (a) => a.filter((x) => x != null).sort((x, y) => x - y);
export const DAY = '2026-06-15';
export const go = (hash) => { if (location.hash !== hash) location.hash = hash; };

// ---------- a clock that stands still while the page is hidden, and a screen that stays on ----------
let gone = 0, since = document.hidden ? now() : 0;
export const life = { epoch: 0, hidden: 0 };       // epoch: changes with each hiding, so that a time across it can be thrown away
export const clock = () => (since || now()) - gone;
let lock = null, wanted = false;
async function ask() { try { lock = await navigator.wakeLock?.request('screen'); } catch { lock = null; } }
document.addEventListener('visibilitychange', () => {
  life.epoch++;
  if (document.hidden) { since = now(); life.hidden++; } else { if (since) gone += now() - since; since = 0; if (wanted) ask(); }
});
export async function awake(on) { wanted = on; if (on) await ask(); else { try { await lock?.release(); } catch { /* already gone */ } lock = null; } return !!lock; }
export async function until(test, ms) { const t = clock(); while (!test()) { if (clock() - t > ms) return false; await wait(30); } return true; }

// ---------- device ----------
function gpuName(gl) {
  if (!gl) return 'kein WebGL';
  const e = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(e ? e.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}
async function refresh() {
  const t = [];
  await new Promise((done) => { const f = (ts) => { t.push(ts); if (t.length < 50) raf(f); else done(); }; raf(f); });
  return 1000 / at(sorted(t.slice(1).map((x, i) => x - t[i])), 0.5);
}
export async function device(gl, dpr) {
  let agent = navigator.userAgent;
  try {
    const u = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion', 'fullVersionList']);
    agent = [u.model, `${u.platform} ${u.platformVersion}`, ...u.fullVersionList.filter((x) => !/not.?a.?brand/i.test(x.brand)).map((x) => `${x.brand} ${x.version}`)].filter(Boolean).join(', ');
  } catch { /* not Chrome */ }
  let power = '';
  try { const b = await navigator.getBattery(); power = `${Math.round(b.level * 100)} %, ${b.charging ? 'lädt' : 'lädt nicht'}`; } catch { /* not Chrome */ }
  return [['Browser', agent], ['Grafik', gpuName(gl)], ['Bildfrequenz in Ruhe', `${fix(await refresh(), 0)} Hz`], ['Fenster', `${innerWidth} x ${innerHeight}, devicePixelRatio ${dpr}`],
    ['Kerne, Speicher', `${navigator.hardwareConcurrency ?? '?'}, ${navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'unbekannt'}`],
    ['Akku', power], ['Weniger Bewegung', matchMedia('(prefers-reduced-motion: reduce)').matches ? 'ja' : 'nein'], ['Schalter', location.search]].filter((x) => x[1]);
}

// ---------- overlay ----------
export function overlay() {
  const css = document.createElement('style');
  css.textContent = `#perf{position:fixed;z-index:20;top:calc(env(safe-area-inset-top,0px) + 64px);left:8px;right:8px;max-width:640px;padding:10px 12px;background:#14224d;color:#fff;border-radius:10px;font-size:15px;box-shadow:0 4px 18px rgba(0,0,0,.4)}
#perf.run{padding:5px 12px;right:auto;font-size:13px;pointer-events:none;top:auto;bottom:calc(var(--dock) + 74px)}
#perf.log{inset:0;max-width:none;border-radius:0;overflow:hidden;padding:10px;background:rgba(255,255,255,.88);color:#14224d;pointer-events:none;display:flex;flex-direction:column}
#perf.log pre{white-space:pre-wrap!important;flex:1;overflow:hidden;display:flex;flex-direction:column;justify-content:flex-end}
#perf.done{inset:0;max-width:none;border-radius:0;overflow:auto;padding:12px 10px calc(20px + env(safe-area-inset-bottom,0px));background:#fff;color:#14224d}
#perf button{min-height:48px;padding:0 14px;border-radius:8px;background:#ffc91f;color:#14224d;font-weight:700}
#perf .b{display:flex;flex-wrap:wrap;gap:8px;position:sticky;top:0}#perf p{margin:6px 0 0}#perf h2{font-size:16px;margin:16px 0 4px}
#perf table{border-collapse:collapse;width:100%;font-size:12.5px;font-stretch:76%;font-variant-numeric:tabular-nums}#perf td,#perf th{padding:5px 2px;text-align:right;border-bottom:1px solid #d9deec}#perf td:first-child,#perf th:first-child{text-align:left}
#perf pre{font:11px/1.45 ui-monospace,Menlo,monospace;white-space:pre;overflow-x:auto;-webkit-user-select:text;user-select:text;margin:8px 0}`;
  document.head.append(css);
  const box = document.createElement('div');
  box.id = 'perf';
  document.body.append(box);
  return box;
}
export function idle(box, note, begin) {
  box.className = '';
  box.innerHTML = `<button type="button" data-a="go">Messung starten</button><p>${note}</p>`;
  box.onclick = (e) => { if (e.target.closest('[data-a=go]')) { box.onclick = null; begin(); } };
}
/** The result with its buttons. Nothing is sent by itself. */
export function result(box, { text, html = '', state = 'Fertig. Bitte kopieren oder teilen.', again, shut }) {
  box.className = 'done';
  box.innerHTML = `<div class="b"><button type="button" data-a="copy">Ergebnis kopieren</button>${navigator.share ? '<button type="button" data-a="share">Teilen</button>' : ''}<button type="button" data-a="again">Noch einmal</button><button type="button" data-a="shut" aria-label="Schließen">✕</button></div>`
    + `<p role="status">${esc(state)}</p>${html}<pre>${esc(text)}</pre>`;
  const say = (s) => { box.querySelector('p').textContent = s; };
  box.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'copy') {
      try { await navigator.clipboard.writeText(text); say('Kopiert.'); } catch {
        const r = document.createRange(); r.selectNodeContents(box.querySelector('pre'));
        getSelection().removeAllRanges(); getSelection().addRange(r);
        say('Der Text unten ist markiert: bitte von Hand kopieren.');
      }
    } else if (a === 'share') { try { await navigator.share({ title: 'Messung', text }); } catch { /* cancelled */ } }
    else if (a === 'again') { box.onclick = null; again(); }
    else if (a === 'shut') shut();
  };
}
