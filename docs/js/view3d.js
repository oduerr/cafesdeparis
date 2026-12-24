// The optional 3D view of a place. app.js loads this file only after a tap on "3D"; nothing here runs before.
// Two perspectives: from above (scene3d.js, WebGL2) and from the chair (chair.js, 2D canvas). Sun and shade always come from the list.
import { STEP, STEPS, SUN, TREE, MIN_ELEVATION } from './model.js';
import { curves, Chair } from './chair.js';
import { t, clock, esc, verdictHtml, viewText } from './views.js';
import { ICONS } from './icons.js';

let pointsFile = null; // the promise; loaded once
const loadPoints = (url, ids) => {
  pointsFile ||= fetch(url).then((r) => { if (!r.ok) throw new Error(`points.json: HTTP ${r.status}`); return r.json(); });
  return pointsFile.then((f) => { if (f.ids !== ids) throw new Error('points.json is from a different build'); return f.points; })
    .catch((e) => { pointsFile = null; throw e; });
};

/** State of step k in words of the contract; short gaps count as sun, like the periods of the list. */
export const stateAt = (D, i, k) => (D.el[k] < MIN_ELEVATION ? 'night' : D.good[i * STEPS + k] ? 'sun' : D.code(i, k) === TREE ? 'tree' : 'shade');

/** The run of the sun in steps of 5 minutes. */
export function pathOf(D, i) {
  const out = [];
  for (let k = Math.max(0, D.k0 - 1); k <= Math.min(STEPS - 1, D.k1 + 1); k++)
    out.push({ az: D.az[k], el: D.el[k], min: k * STEP, state: stateAt(D, i, k), label: k % 12 ? '' : String(k / 12) });
  return out;
}

// A tablet that runs out of memory ends the whole page and loads it again, with the 3D view in the address.
// This mark stays only then (or after a tab was ended in the background); app.js opens the chair view instead.
const running = (on) => { try { if (on) sessionStorage.setItem('scene3d', '1'); else sessionStorage.removeItem('scene3d'); } catch { /* private mode */ } };
globalThis.addEventListener?.('pagehide', () => running(false));
// How often the scene was too much for this device in this session (app.js counts a crash). 1: the next try is the lightest one; 2: only when somebody asks for it.
let times = 0;
const heavy = (more = 0) => { try { times = Math.max(times, +sessionStorage.getItem('heavy3d')) + more; if (more) sessionStorage.setItem('heavy3d', times); } catch { times += more; } return times; };

export class View3D {
  /** el: the empty section; onTime(min, final), onClose(), onFail(reason), onMode(mode, again): again = not the first perspective of this view */
  constructor(el, { model, base, mode, onTime, onClose, onFail, onMode }) {
    Object.assign(this, { el, model, base, mode, onTime, onClose, onFail, onMode, dead: false, scene: null, i: -1 });
    el.innerHTML = `<div id="v3stage"><div id="v3top"></div><div id="v3chair" role="img"></div><p id="v3wait" role="status"></p></div>`
      + `<div id="v3head"><div><h2 id="v3name" tabindex="-1"></h2><p id="v3state" class="verdict"></p></div><button type="button" id="v3close" aria-label="${t('close3d')}" title="${t('close3d')}">${ICONS.close}</button></div>`
      + `<div id="v3mode" role="group" aria-label="${t('perspective')}"><button type="button" data-m="top">${t('fromTop')}</button><button type="button" data-m="chair">${t(model.venues[0].me ? 'fromHere' : 'fromChair')}</button></div>`
      + '<div id="v3note" role="status" hidden></div>';
    this.$ = (id) => el.querySelector(`#${id}`);
    this.$('v3close').onclick = () => this.onClose();
    this.$('v3mode').onclick = (e) => { const b = e.target.closest('[data-m]'); if (b) this.setMode(b.dataset.m); };
    this.canvas = this.$('v3chair');
    this.chair = new Chair(this.canvas);
    this.theme = {};
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.ro = new ResizeObserver((all) => {
      const old = this.room;
      this.room = null;
      if (all.some((e) => e.target.id === 'v3stage')) this.scene?.resize();
      else if (old && this.mode === 'chair' && this.free().top <= old.top) { this.room = old; return; } // a shorter text during a drag changes nothing below
      this.draw();
    });
    for (const id of ['v3stage', 'v3head', 'v3mode']) this.ro.observe(this.$(id));
    this.drag();
  }

  /** Dragging in the sky moves the sun along its path. The view stands still meanwhile. */
  drag() {
    const c = this.canvas;
    const at = (e, final) => {
      const az = this.L.azAt(e.clientX - c.getBoundingClientRect().left), { D } = this.now;
      let best = D.k0;
      for (let k = D.k0; k <= D.k1; k++) if (Math.abs(D.az[k] - az) < Math.abs(D.az[best] - az)) best = k;
      this.onTime(best * STEP, final);
    };
    c.addEventListener('pointerdown', (e) => { if (e.button || !this.L) return; c.setPointerCapture(e.pointerId); this.theme.hold = true; this.theme.camera = this.L.mid; at(e, false); });
    c.addEventListener('pointermove', (e) => { if (this.theme.hold) at(e, false); });
    const end = (e) => { if (!this.theme.hold) return; if (e.type === 'pointerup') at(e, true); this.theme.hold = false; this.glide(); };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
  }

  /** After a drag the view turns to the sun, gently. */
  glide() {
    cancelAnimationFrame(this.gliding);
    const step = () => {
      if (this.dead || this.theme.hold) return;
      const goal = this.now.az, d = goal - this.theme.camera;
      if (this.reduced || Math.abs(d) < 0.4) { this.draw(); return; }
      this.theme.camera += d * 0.16;
      this.draw(true);
      this.gliding = requestAnimationFrame(step);
    };
    step();
  }

  /** force: from above although it was too much twice */
  setMode(mode, force = false) {
    const again = !!this.shown, ask = mode === 'top' && !force && !this.scene && !this.starting && heavy() > 1;
    this.shown = true;
    if (ask) mode = 'chair';
    this.mode = mode;
    this.onMode(mode, again);
    this.note(ask && again);
    for (const b of this.$('v3mode').children) b.setAttribute('aria-pressed', String(b.dataset.m === mode));
    this.$('v3top').hidden = mode !== 'top';
    this.canvas.hidden = mode !== 'chair';
    this.room = null;
    this.wait(mode === 'top' && !this.scene);
    if (mode === 'top') this.startScene();
    this.draw();         // gives the scene the newest path and sun
    this.rest();
  }
  /** Nobody sees the scene while the chair is open: it must not work then. */
  rest() { if (this.mode === 'top') this.scene?.resume?.(); else this.scene?.pause?.(); }

  /** Near the switch: why the view from above does not start by itself, and a way to try it all the same. */
  note(on) {
    const n = this.$('v3note');
    n.hidden = !on;
    n.innerHTML = on ? `<p>${t('tooMuch')}</p><button type="button">${t('tryAnyway')}</button>` : '';
    if (on) n.lastChild.onclick = () => { this.$('v3mode').firstChild.focus({ preventScroll: true }); this.setMode('top', true); };
  }

  wait(on) { const w = this.$('v3wait'); w.textContent = on ? t('loading3d') : ''; w.hidden = !on; }

  async startScene() {
    if (this.scene || this.starting) return;
    const turn = (this.starting = {}), i = this.i, v = this.model.venues[i];
    running(true);
    let scene = null;
    try {
      const [points, { openScene }] = await Promise.all([this.model.points || loadPoints(new URL('data/points.json', this.base), this.model.meta.ids), import('./scene3d.js')]);
      if (this.dead || this.starting !== turn) return;
      const free = this.free();
      scene = await openScene(this.$('v3top'), { tilesUrl: new URL('tiles/', this.base).href, lat: v.lat, lon: v.lon, points: points[i], reducedMotion: this.reduced, bare: !this.now.D.leaves, ...(heavy() && { level: 3 }), label: `${t('open3d')}: ${v.name}`, padding: { top: free.top + 18, bottom: free.bottom + 14 } }); // the hours stand outside of the arc
    } catch (e) {
      if (this.dead || this.starting !== turn) return;
      console.warn('3D view:', e);
      this.starting = null;
      running(false);
      this.lost(e);
      return;
    }
    if (this.dead || this.starting !== turn) { scene.destroy(); return; }
    this.starting = null;
    this.scene = scene;
    this.pathKey = '';
    scene.onError((e) => { if (this.scene === scene) { this.stopScene(); this.lost(e); } });
    this.wait(false);
    this.draw();
    if (this.mode !== 'top') this.rest();
  }
  /** Somebody who sits on the chair does not need the scene; else the app closes the view with a message. */
  lost(e) { if (/too slow/.test(e?.message ?? e)) heavy(1); if (this.mode === 'top') this.onFail(e); }
  stopScene() { running(false); this.starting = null; const s = this.scene; this.scene = null; s?.destroy(); }

  /** Called in every frame of the app. now: {D, i, k, az, el, grey, isToday, text} */
  update(now) {
    const first = this.i < 0, other = now.i !== this.i;
    this.now = now;
    if (other) {
      this.i = now.i;
      this.curves = curves(this.model, now.i);
      this.theme.camera = undefined;
      this.pathKey = '';
      this.$('v3name').textContent = this.model.venues[now.i].name;
      if (!first) { this.stopScene(); this.wait(this.mode === 'top'); if (this.mode === 'top') this.startScene(); }
    }
    if (first) this.setMode(this.mode); else this.draw();
  }

  /** Pixels at the top and at the bottom that the name and the switch cover. A very low window has the switch at the top. */
  free() {
    const box = (id) => this.$(id).getBoundingClientRect(), stage = box('v3stage'), mode = box('v3mode'), low = mode.top < stage.top + stage.height / 2;
    return { top: Math.min(stage.height * 0.4, Math.max(box('v3head').bottom, low ? mode.bottom : 0) - stage.top + 10), bottom: low ? 4 : stage.bottom - mode.top + 8 };
  }

  draw(gliding) {
    const n = this.now;
    if (this.dead || !n) return;
    const { D, i, k } = n, state = stateAt(D, i, k), key = `${i}|${D.day}`;
    const html = verdictHtml(D, i, k, n.isToday, n.grey, viewText(D, i, n.isToday));
    if (html !== this.html) this.$('v3state').innerHTML = this.html = html;
    if (this.dayKey !== key) { this.dayKey = key; this.path = pathOf(D, i); this.pathKey = ''; }
    if (this.mode === 'top') {
      if (!this.scene) return;
      if (this.pathKey !== key) { this.pathKey = key; this.scene.setPath(this.path, { bare: !D.leaves }); }
      this.scene.setSun({ az: n.az, el: n.el, state });
      return;
    }
    if (!this.room) { // kept: reading it in each frame forces a layout
      const { clientWidth: w, clientHeight: h } = this.canvas, r = this.room = { ...this.free(), w, h }, of = `${i}|${w}|${h}`;
      if (this.high?.of === of) r.top = Math.max(r.top, this.high.top); // a text with one line less must not move and paint the whole street again
      this.high = { of, top: r.top };
    }
    Object.assign(this.theme, this.room, { leaves: D.leaves, cloudy: n.grey(D, k), words: [t('east'), t('south'), t('west')] });
    this.L = this.chair.draw({ curves: this.curves, path: this.path, now: { az: n.az, el: n.el, state }, theme: gliding ? { ...this.theme, hold: true } : this.theme });
    if (this.L && !this.theme.hold && !gliding) this.theme.camera = this.L.mid;
    const label = `${clock(k * STEP)}, ${this.$('v3state').textContent}`;
    if (this.canvas.getAttribute('aria-label') !== label) this.canvas.setAttribute('aria-label', label);
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.gliding);
    this.ro.disconnect();
    this.stopScene();
    this.chair.destroy();
    this.theme = this.curves = this.path = this.now = null;
    this.el.innerHTML = '';
  }
}
