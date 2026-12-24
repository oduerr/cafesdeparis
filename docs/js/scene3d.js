// 3D view of one place with the run of the sun. Loaded only when somebody asks for it.
//
//   const scene = await openScene(container, { tilesUrl, lat, lon, points, radius: 150, reducedMotion });
//   scene.setPath([{ az, el, min, state, label }, …], { bare });   // the day in steps of 5 minutes; bare: trees without leaves
//   scene.setSun({ az, el, state });                     // cheap: call it on every frame of a drag
//   scene.setView({ bearing, pitch, distance });         // bearing = direction of view, 0 = to the north
//   scene.destroy();
//
// Where the picture comes from:
// - scene3d-worker.js makes a clean model from docs/tiles/16: straight walls, smooth roofs.
// - The shadows come from the raw heights. One pass per sun position computes for every cell
//   how high the shadow reaches there ("shadow top"). A point of a wall, a roof or the ground is in
//   the shade if it lies below. So walls and ground need one look-up and no second render pass.
// - The colour of the terrace and of the path is what the caller says (the list), never the scene.
// - A still picture is refined: 12 passes with a shifted grid, then nothing is drawn any more.
//
// Metres: x east, y north, z up over the lowest ground of the cut-out. Azimuth from north, clockwise.

const Z = 16, S = 512, EARTH = 40075016.686, RAD = Math.PI / 180;
const N = 768, INNER = 400;             // cells: heights that cast shadows (300 m), cells of the model
const LIFT = 1.2;                       // the light is tested at this height, as in the list
// Quality for slow devices; only ever goes down. move, still: share of the pixels per side while something
// moves and at rest; bake: size of the shadow map in motion; radius: share of the model that is drawn.
const LEVELS = [
  { move: 1, still: 1, bake: 400, radius: 1, passes: 12 },
  { move: 0.72, still: 1, bake: 320, radius: 1, passes: 12 },
  { move: 0.52, still: 0.85, bake: 240, radius: 1, passes: 8 },
  { move: 0.4, still: 0.7, bake: 200, radius: 0.76, passes: 6 },
];
const SLOW = 28, SLOW_GPU = 20;         // ms per frame, ms of work per frame
const REST = 1500;                      // ms without a change until the buffers of the frame go
const TIMEOUT = 30000;
const MAX_PIXELS = 1.9e6;          // each one costs about 24 bytes: canvas, frame, depth, sum
const PITCH = [25, 75];
const STATE = { sun: [255, 201, 31], tree: [126, 168, 60], shade: [92, 113, 184], night: [122, 134, 170] };

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix3 = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const dirOf = (az, el) => [Math.sin(az * RAD) * Math.cos(el * RAD), Math.cos(az * RAD) * Math.cos(el * RAD), Math.sin(el * RAD)];

export async function openScene(container, options) {
  const o = { tilesUrl: 'tiles/', radius: 150, reducedMotion: false, bare: false, padding: {}, ...options };
  if (!Number.isFinite(o.lat) || !Number.isFinite(o.lon)) throw new Error('no place');
  const model = await loadModel(o);
  const scene = new Scene(container, o);
  try {
    scene._start(model);
    if (scene._failed) throw new Error(scene._failed);
  } catch (err) {
    scene.destroy();                      // canvas, labels, listeners and the memory of the GPU
    throw err;
  }
  return scene;
}

// ---- data --------------------------------------------------------------------------------

async function loadModel(o) {
  const base = new URL(o.tilesUrl.replace(/\/?$/, '/'), document.baseURI).href;
  const world = 2 ** Z * S, sin = Math.sin(o.lat * RAD);
  const gx = (o.lon + 180) / 360 * world, gy = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * world;
  const x0 = Math.floor(gx) - N / 2, y0 = Math.floor(gy) - N / 2;
  const jobs = [];
  for (let ty = Math.floor(y0 / S); ty * S < y0 + N; ty++) {
    for (let tx = Math.floor(x0 / S); tx * S < x0 + N; tx++) {
      // Corners farther than the longest shadow that is asked for are not needed.
      const dx = Math.max(0, tx * S - gx, gx - (tx + 1) * S), dy = Math.max(0, ty * S - gy, gy - (ty + 1) * S);
      if (Math.hypot(dx, dy) < N / 2) jobs.push({ x: tx * S - x0, y: ty * S - y0, url: `${base}${Z}/${tx}/${ty}.png` });
    }
  }
  const workers = [];
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), TIMEOUT); });
  const ask = (w, msg, transfer) => new Promise((ok, no) => {
    w.onmessage = (e) => ok(e.data);
    w.onerror = (e) => no(new Error(e.message || 'worker'));
    w.postMessage(msg, transfer || []);
  });
  try {
    // The decoder of the shadow layer: exact heights, no colour management.
    const decoder = new Worker(new URL('./shadow-worker.js', import.meta.url));
    workers.push(decoder);
    const tiles = await Promise.race([late, new Promise((ok, no) => {
      const out = [];
      let open = jobs.length;
      decoder.onerror = (e) => no(new Error(e.message || 'decoder'));
      decoder.onmessage = ({ data }) => {
        if (data.ok) out.push({ x: jobs[data.id].x, y: jobs[data.id].y, buffer: data.buffer });
        else if (!data.missing) return no(new Error(data.error));
        if (!--open) ok(out);
      };
      jobs.forEach((j, id) => decoder.postMessage({ id, url: j.url }));
    })]);
    decoder.terminate();                  // its memory goes before the model needs some
    if (!tiles.length) throw new Error('no height data here');
    const s = EARTH * Math.cos(o.lat * RAD) / world, fx = gx - x0, fy = gy - y0;
    const builder = new Worker(new URL('./scene3d-worker.js', import.meta.url));
    workers.push(builder);
    const model = await Promise.race([late, ask(builder, { tiles, N, n: INNER, s, fx, fy, radius: o.radius }, tiles.map((t) => t.buffer))]);
    if (model.error) throw new Error(model.error);
    return { ...model, s, fx, fy };
  } finally {
    clearTimeout(timer);
    for (const w of workers) w.terminate();
  }
}

// ---- scene -------------------------------------------------------------------------------

class Scene {
  constructor(container, o) {
    this.o = o;
    this.container = container;
    this.sun = { az: 180, el: 40, state: 'sun' };
    this.path = [];
    this.arcRadius = 60;
    this._errors = [];
    this._listeners = [];
    this.radius = o.radius;
    // Few cores or little memory: one step lower from the start.
    this.level = navigator.deviceMemory <= 4 || navigator.hardwareConcurrency <= 4 ? 1 : 0;
    this._times = [];
    this._skip = 3;                       // the first frames wait for the shaders
    this._doubts = 0;
  }

  _start(model) {
    const { container, o } = this;
    this.model = model;
    this.stats = { ...model.stats, frames: 0, level: this.level, steps: [] };
    this.points = (o.points && o.points.length ? o.points : [[0, 0]]).map(([x, y]) => [x, y, this._ground(x, y)]);
    const m = this.points.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]).map((v) => v / this.points.length);
    this.center = m;

    const canvas = this.canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline-offset:-4px;cursor:grab';
    canvas.tabIndex = 0;
    if (o.label) canvas.setAttribute('aria-label', o.label);
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.append(canvas);
    this.labels = document.createElement('div');
    this.labels.setAttribute('aria-hidden', 'true');
    this.labels.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;font:650 13px/1 Archivo,system-ui,sans-serif;color:#14224d';
    container.append(this.labels);

    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 is not available');
    this._listen(canvas, 'webglcontextlost', (e) => { e.preventDefault(); this._fail('context lost'); });
    this._createGl();
    this.view = { bearing: 0, pitch: 42, distance: 200, tx: 0, ty: 0, lift: 10 };
    this._controls();
    if (typeof ResizeObserver !== 'undefined') {
      this._observer = new ResizeObserver(() => this.resize());
      this._observer.observe(container);
    }
    this.resize();
    this._startView();
    this.setSun(this.sun);
    if (gl.isContextLost()) throw new Error('context lost');
  }

  // ---- public -----------------------------------------------------------------------------

  setSun({ az, el, state }) {
    if (!Number.isFinite(az) || !Number.isFinite(el)) return;
    this.sun = { az, el, state: STATE[state] ? state : 'shade' };
    this._sunAt = performance.now();
    this._bakeDirty = true;
    this._ray = null;
    this._dirty();
  }

  /** bare: the trees have no leaves on this day. */
  setPath(path, { bare = this.o.bare } = {}) {
    this.o.bare = bare;
    this.path = path.filter((p) => p.el > -0.6);
    const top = this.path.reduce((a, p) => Math.max(a, p.el), 0);
    // A low winter sun gets a wider arc to stand over the roofs; a high one must fit on the screen.
    this.arcRadius = mix(68, 56, smooth(18, 60, top));
    this._makePath();
    this._ray = null;
    if (!this._moved) { this._startView(); this._intro(); }
    this._dirty();
  }

  setView({ bearing, pitch, distance }) {
    this._moved = true;
    this._stopFlight();
    const v = this.view;
    if (Number.isFinite(bearing)) v.bearing = ((bearing % 360) + 360) % 360;
    if (Number.isFinite(pitch)) v.pitch = pitch;
    if (Number.isFinite(distance)) v.distance = distance;
    this._limit();
    this._dirty();
  }

  getView() {
    const { bearing, pitch, distance } = this.view;
    return { bearing, pitch, distance };
  }

  resize() {
    if (!this.gl) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2.5, Math.sqrt(MAX_PIXELS / (w * h)));
    const W = Math.max(1, Math.round(w * ratio)), H = Math.max(1, Math.round(h * ratio));
    if (W === this.W && H === this.H && w === this.w && h === this.h) return;
    Object.assign(this, { w, h, W, H, ratio });
    this.canvas.width = W; this.canvas.height = H;
    this._drop();
    if (!this._moved) this._startView();
    this._limit();
    this._dirty();
  }

  onError(callback) {
    this._errors.push(callback);
    if (this._failed) callback(this._failed);
  }

  destroy() {
    if (this._dead) return;
    this._dead = true;
    cancelAnimationFrame(this._raf);
    clearTimeout(this._rest);
    this._observer?.disconnect();
    for (const [t, type, f, opt] of this._listeners) t.removeEventListener(type, f, opt);
    this._listeners = [];
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      for (const [kind, list] of Object.entries(this._res || {})) for (const r of list) gl[`delete${kind}`](r);
      gl.getExtension('WEBGL_lose_context')?.loseContext();   // the memory goes now and not at the next garbage collection
    }
    if (this.canvas) { this.canvas.width = this.canvas.height = 1; this.canvas.remove(); }
    this.labels?.remove();
    this.gl = this.model = this._res = this.path = null;
  }

  // ---- heights on the CPU: the terrace and the ray --------------------------------------------

  _ground(x, y) {
    const { ground, s, fx, fy } = this.model, M = (N - INNER) / 2;
    const u = clamp(x / s + fx - M - 0.5, 0, INNER - 1.001), v = clamp(-y / s + fy - M - 0.5, 0, INNER - 1.001);
    const i = u | 0, j = v | 0, a = u - i, b = v - j, g = (p, q) => ground[q * INNER + p];
    return (g(i, j) * (1 - a) + g(i + 1, j) * a) * (1 - b) + (g(i, j + 1) * (1 - a) + g(i + 1, j + 1) * a) * b - this.model.base;
  }

  /** Raw height (m over base) and class at a place: [height, isTree]. */
  _height(x, y) {
    const { raw, s, fx, fy, base } = this.model;
    const i = Math.floor(x / s + fx), j = Math.floor(-y / s + fy);
    if (i < 0 || j < 0 || i >= N || j >= N) return [-1e3, false];
    const w = raw[j * N + i];
    return [(w & 32767) / 10 - base, w >= 32768];
  }

  /** First obstacle from a point towards the sun: {solid: distance on the ground or 0, tree: …}. */
  _march(p, az, el) {
    const sx = Math.sin(az * RAD), sy = Math.cos(az * RAD), rise = Math.tan(Math.max(el, 0.05) * RAD), step = this.model.s / 2;
    const out = { solid: 0, tree: 0 };
    for (let t = step; t < 299; t += step) {
      const z = p[2] + LIFT + t * rise;
      if (z > 260) break;
      const [h, tree] = this._height(p[0] + sx * t, p[1] + sy * t);
      if (h <= z) continue;
      if (tree) out.tree ||= t; else { out.solid = t; break; }
    }
    return out;
  }

  /** How much the houses hide the terrace from the camera, 0..1. */
  _hidden(eye) {
    let worst = 9;
    for (const p of this.points) {
      const d = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2] - 1], l = Math.hypot(d[0], d[1]) || 1;
      for (let t = 2; t < Math.min(l, 170); t += 1.2) worst = Math.min(worst, p[2] + 1 + d[2] * t / l - this._height(p[0] + d[0] * t / l, p[1] + d[1] * t / l)[0]);
    }
    return smooth(1.5, -1, worst);
  }

  /** Light at the points of the terrace as the scene sees it: 'sun' | 'tree' | 'shade' each. For tests. */
  light(az, el) {
    return this.points.map((p) => { const m = this._march(p, az, el); return m.solid ? 'shade' : m.tree ? 'tree' : 'sun'; });
  }

  // ---- view -------------------------------------------------------------------------------------

  _fov() { return this.w > this.h ? 38 : mix(56, 40, smooth(0.5, 1, this.w / this.h)); }

  /** Camera position and target for a view. */
  _camera(v) {
    const b = v.bearing * RAD, p = v.pitch * RAD;
    const target = [this.center[0] + v.tx, this.center[1] + v.ty, this.center[2] + v.lift];
    const eye = [target[0] - Math.sin(b) * Math.cos(p) * v.distance, target[1] - Math.cos(b) * Math.cos(p) * v.distance, target[2] + Math.sin(p) * v.distance];
    return { eye, target };
  }

  /** Chooses a side from which the terrace can be seen, then a distance that shows the whole arc. */
  _startView() {
    if (!this.w) return;
    const pitch = 40, tan = Math.tan(pitch * RAD);
    let best = -1, bearing = 0;
    for (let b = 0; b < 360; b += 10) {
      const x = -Math.sin(b * RAD), y = -Math.cos(b * RAD);          // from the terrace to the camera
      let open = 0;
      for (const p of this.points) {
        let free = 1;
        for (let t = 1; t < 120; t += 1) {
          const [h, tree] = this._height(p[0] + x * t, p[1] + y * t);
          if (h > p[2] + 1 + t * tan) free = tree ? Math.min(free, 0.6) : 0;
          if (!free) break;
        }
        // A look along the street shows more of it than one over the opposite roofs.
        let near = 0;
        for (let t = 1; t < 45; t += 1) if (this._height(p[0] + x * t, p[1] + y * t)[0] < p[2] + 3) near++;
        open += free + near / 90;
      }
      // Towards the south the arc stands behind the houses and the sun is in the picture.
      const score = open / this.points.length + 0.5 * (1 - Math.cos(b * RAD)) / 2;
      if (score > best) { best = score; bearing = b; }
    }
    Object.assign(this.view, { bearing, pitch, tx: 0, ty: 0 });
    this._fit();
  }

  /** Distance and height of the target so that the arc and the surroundings of the terrace are in the picture. */
  _fit() {
    const wide = this.points.some((p) => Math.hypot(p[0] - this.center[0], p[1] - this.center[1]) >= 40);
    if (!wide || !this._fitTo(this.points)) this._fitTo(this.points.filter((p) => Math.hypot(p[0] - this.center[0], p[1] - this.center[1]) < 40));
  }

  /** True if everything is in the picture. */
  _fitTo(points) {
    const pts = [];
    for (let a = 0; a < 360; a += 45) pts.push([this.center[0] + Math.sin(a * RAD) * 26, this.center[1] + Math.cos(a * RAD) * 26, this.center[2]]);
    for (const p of this.path) if (p.el > 0) pts.push(this._onArc(p.az, p.el));
    pts.push(...points);
    const pad = { top: this.h > 560 ? 96 : 26, right: 26, bottom: this.h > 560 ? 66 : 18, left: 26, ...this.o.padding }   // room for the name and the buttons of the app;
    const v = this.view;
    Object.assign(v, { lift: 8, tx: 0, ty: 0 });
    let d = 90, need = 9;
    for (let k = 0; k < 14; k++) {
      v.distance = d;
      const { mvp } = this._matrix(v, [0, 0]);
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const p of pts) {
        const q = project(mvp, p);
        x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
      }
      const width = 2 * (1 - (pad.left + pad.right) / this.w), height = 2 * (1 - (pad.top + pad.bottom) / this.h);
      const scale = Math.max((x1 - x0) / width, 2 * Math.max(Math.abs(x0), Math.abs(x1)) / width * 0.98, (y1 - y0) / height);
      need = scale;
      // The arc is seldom symmetrical in the picture: move the middle a little towards it.
      const side = (x0 + x1) / 2 * d * Math.tan(this._fov() / 2 * RAD) * this.w / this.h * 0.8, b = v.bearing * RAD;
      v.tx += side * Math.cos(b); v.ty -= side * Math.sin(b);
      const off = Math.hypot(v.tx, v.ty);
      if (off > 30) { v.tx *= 30 / off; v.ty *= 30 / off; }
      const mid = (y0 + y1) / 2 - (pad.bottom - pad.top) / this.h;
      v.lift = clamp(v.lift + mid * d * Math.tan(this._fov() / 2 * RAD) / Math.cos(v.pitch * RAD) * 0.8, -20, 70);
      d = clamp(d * mix(1, scale, 0.8), 60, 290);
    }
    v.distance = d;
    this._far = Math.max(d * 1.25, 260);
    this._limit();
    return need < 1.04;
  }

  _limit() {
    const v = this.view;
    v.pitch = clamp(v.pitch, ...PITCH);
    v.distance = clamp(v.distance, 45, this._far || 400);
    const r = Math.hypot(v.tx, v.ty);
    if (r > 80) { v.tx *= 80 / r; v.ty *= 80 / r; }
    // Not into a house: go up until the camera is well above what stands there.
    for (let k = 0; k < 60; k++) {
      const { eye } = this._camera(v);
      let top = 0;
      for (const [a, b] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) top = Math.max(top, this._height(eye[0] + a, eye[1] + b)[0]);
      if (eye[2] > top + 7 || v.pitch >= PITCH[1]) break;
      v.pitch = Math.min(PITCH[1], v.pitch + 1);
    }
  }

  _matrix(v, jitter) {
    const { eye, target } = this._camera(v);
    const f = 1 / Math.tan(this._fov() / 2 * RAD), aspect = this.w / this.h, near = Math.max(4, v.distance * 0.08), far = v.distance + this.o.radius * 1.3;
    const z = norm(sub(eye, target)), x = norm(cross([0, 0, 1], z)), y = cross(z, x);
    const view = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
    const proj = [f / aspect, 0, 0, 0, 0, f, 0, 0, jitter[0], jitter[1], (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
    return { mvp: mul(proj, view), eye, x, y, z };
  }

  _intro() {
    if (this.o.reducedMotion || this._introDone) return;
    this._introDone = true;
    const end = { ...this.view };
    this._fly({ ...end, bearing: end.bearing - 38, pitch: 58, distance: end.distance * 1.2 }, end, 2600);
  }

  _fly(from, to, ms) {
    this._flight = { from, to, ms, t0: performance.now() };
    this._dirty();
  }

  _stopFlight() { this._flight = null; }

  _listen(t, type, f, opt) {
    t.addEventListener(type, f, opt);
    this._listeners.push([t, type, f, opt]);
  }

  _controls() {
    const c = this.canvas, fingers = new Map();
    const touch = () => { this._moved = true; this._stopFlight(); };
    const orbit = (dx, dy) => {
      this.view.bearing = (this.view.bearing + dx * 0.35 + 360) % 360;
      this.view.pitch += dy * 0.25;
    };
    const pan = (dx, dy) => {
      const v = this.view, b = v.bearing * RAD, k = 2 * v.distance * Math.tan(this._fov() / 2 * RAD) / this.h, q = dy * k / Math.sin(v.pitch * RAD);
      v.tx += -dx * k * Math.cos(b) + q * Math.sin(b);
      v.ty += dx * k * Math.sin(b) + q * Math.cos(b);
    };
    const pair = () => {
      const [a, b] = [...fingers.values()];
      return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, a: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    };
    this._listen(c, 'pointerdown', (e) => {
      try { c.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
      if (e.isPrimary) fingers.clear();                     // an 'up' outside the window can get lost
      fingers.set(e.pointerId, [e.clientX, e.clientY]);
      c.style.cursor = 'grabbing';
      c.focus({ preventScroll: true });
      touch();
    });
    this._listen(c, 'pointermove', (e) => {
      const old = fingers.get(e.pointerId);
      if (!old) return;
      if (fingers.size === 2) {
        const p = pair();
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        const q = pair();
        this.view.distance *= p.d / q.d;
        this.view.bearing = (this.view.bearing - Math.atan2(Math.sin(q.a - p.a), Math.cos(q.a - p.a)) / RAD + 360) % 360;
        pan(q.x - p.x, q.y - p.y);
      } else {
        fingers.set(e.pointerId, [e.clientX, e.clientY]);
        const dx = e.clientX - old[0], dy = e.clientY - old[1];
        if (e.buttons & 2 || e.shiftKey) pan(dx, dy); else orbit(dx, dy);
      }
      this._limit();
      this._dirty();
    });
    const up = (e) => { fingers.delete(e.pointerId); if (!fingers.size) c.style.cursor = 'grab'; };
    this._listen(c, 'pointerup', up);
    this._listen(c, 'pointercancel', up);
    this._listen(c, 'lostpointercapture', up);
    this._listen(c, 'contextmenu', (e) => e.preventDefault());
    this._listen(c, 'wheel', (e) => {
      e.preventDefault();
      touch();
      this.view.distance *= Math.exp(clamp(e.deltaY * (e.deltaMode ? 20 : 1), -120, 120) * 0.0016);
      this._limit();
      this._dirty();
    }, { passive: false });
    this._listen(c, 'keydown', (e) => {
      const go = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, 14], ArrowDown: [0, -14] }[e.key];
      const zoom = { '+': 0.88, '=': 0.88, '-': 1.14 }[e.key];
      if ((!go && !zoom) || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();
      touch();
      if (zoom) this.view.distance *= zoom; else if (e.shiftKey) pan(-go[0], go[1]); else orbit(...go);
      this._limit();
      this._dirty();
    });
  }

  // ---- the run of the sun ------------------------------------------------------------------------

  _onArc(az, el) {
    const d = dirOf(az, el), r = this.arcRadius;
    return [this.center[0] + d[0] * r, this.center[1] + d[1] * r, this.center[2] + LIFT + d[2] * r];
  }

  _makePath() {
    const seg = [];
    for (let i = 0; i + 1 < this.path.length; i++) {
      const a = this.path[i], b = this.path[i + 1];
      if (b.min - a.min > 15) continue;
      seg.push([this._onArc(a.az, a.el), this._onArc(b.az, b.el), STATE[a.state] || STATE.shade, 1]);
    }
    this._arc = this._segments(this._arc, seg);
    this.labels.replaceChildren();
    this._marks = this.path.filter((p) => p.label).map((p) => ({ at: this._onArc(p.az, p.el), text: p.label, min: p.min }));
    this._marks.push({ at: [this.center[0], this.center[1] + 30, this.center[2] + 0.5], text: 'N', north: true });
    for (const m of this._marks) {
      const e = m.el = document.createElement('span');
      e.textContent = m.text;
      e.style.cssText = `position:absolute;left:0;top:0;will-change:transform;white-space:nowrap;padding:3px 5px;border-radius:9px;${m.north
        ? 'background:#1d3c8f;color:#fff;font-weight:750' : 'background:rgba(255,255,255,.86)'}`;
      this.labels.append(e);
    }
  }

  /** The ray: from the sun to the terrace, or to the obstacle and dotted from there. */
  _makeRay() {
    const { az, el, state } = this.sun;
    const seg = [];
    this._hit = null;
    if (el > 0 && state !== 'night') {
      const order = this.points.map((p, i) => [Math.abs(i - (this.points.length - 1) / 2), p]).sort((a, b) => a[0] - b[0]).map((q) => q[1]);
      let from = order[0], t = 0;
      const seen = order.map((p) => ({ p, ...this._march(p, az, el) }));
      if (state === 'sun') from = (seen.find((m) => !m.solid && !m.tree) || seen[0]).p;
      else {
        // The point in the middle that has the obstacle most of the points have.
        const solids = seen.filter((m) => m.solid), leaves = seen.filter((m) => !m.solid && m.tree);
        const m = (state === 'tree' ? leaves[0] || solids[0] : solids.length >= leaves.length ? solids[0] : leaves[0]);
        if (m) { from = m.p; t = m.tree || m.solid; }
      }
      const d = dirOf(az, el), a = [from[0], from[1], from[2] + LIFT], end = this._onArc(az, el);
      const yellow = STATE.sun, own = STATE[state];
      if (state === 'sun') seg.push([a, end, yellow, 1]);
      else if (!t) seg.push([a, end, own, -0.8]);                 // the list says shade, the scene finds no obstacle
      else {
        const len = t / Math.cos(el * RAD), hit = a.map((v, i) => v + d[i] * len);
        this._hit = hit;
        seg.push([a, hit, own, -0.9]);
        if (len < this.arcRadius - 2) seg.push([hit, end, yellow, 1]);
      }
    }
    this._ray = this._segments(this._rayBuffer, seg);
    this._rayBuffer = this._ray;
  }

  /** Line segments for the GPU: [from, to, colour, alpha]; a negative alpha = dotted. */
  _segments(old, list) {
    const gl = this.gl, data = new Float32Array(list.length * 10);
    list.forEach(([a, b, c, alpha], i) => data.set([...a, ...b, c[0] / 255, c[1] / 255, c[2] / 255, alpha], i * 10));
    const l = old || this._lineSet();
    gl.bindBuffer(gl.ARRAY_BUFFER, l.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    l.count = list.length;
    return l;
  }

  // ---- WebGL --------------------------------------------------------------------------------------

  _keep(kind, r) { ((this._res ||= {})[kind] ||= []).push(r); return r; }

  _lineSet(data) {
    const gl = this.gl, vao = this._keep('VertexArray', gl.createVertexArray()), buffer = this._keep('Buffer', gl.createBuffer());
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (data) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const plain = !!data, stride = plain ? 24 : 40;
    for (const [i, size, at] of plain ? [[0, 3, 0], [1, 3, 12]] : [[0, 3, 0], [1, 3, 12], [2, 4, 24]]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, at);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    return { vao, buffer, count: data ? data.length / 6 : 0 };
  }

  _createGl() {
    const gl = this.gl, m = this.model;
    const compile = (vs, fs) => {
      const p = this._keep('Program', gl.createProgram());
      const sh = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([t, src]) => {
        const x = gl.createShader(t);
        gl.shaderSource(x, `#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp usampler2D;\n${src}`);
        gl.compileShader(x); gl.attachShader(p, x);
        return x;
      });
      return { p, sh, u: {} };
    };
    this.prog = {
      bake: compile(FULL_VS, BAKE_FS), ao: compile(FULL_VS, AO_FS), mesh: compile(MESH_VS, SURFACE + MESH_FS), tree: compile(TREE_VS, SURFACE + TREE_FS),
      line: compile(LINE_VS, LINE_FS), dot: compile(DOT_VS, DOT_FS), sky: compile(FULL_VS, SKY_FS), copy: compile(FULL_VS, COPY_FS),
    };
    for (const q of Object.values(this.prog)) {
      gl.linkProgram(q.p);
      if (!gl.getProgramParameter(q.p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`shader: ${gl.getProgramInfoLog(q.p)} ${q.sh.map((x) => gl.getShaderInfoLog(x)).join(' ')}`);
      for (let i = 0; i < gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS); i++) {
        const { name } = gl.getActiveUniform(q.p, i);
        q.u[name] = gl.getUniformLocation(q.p, name);
      }
      q.sh.forEach((x) => gl.deleteShader(x));
    }

    // Heights with their maxima per 8 x 8 cells.
    const n8 = N / 8, coarse = new Uint16Array(n8 * n8 * 2);
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const w = m.raw[y * N + x], v = w & 32767, k = ((y >> 3) * n8 + (x >> 3)) * 2;
        if (v > coarse[k + 1]) coarse[k + 1] = v;
        if (w < 32768 && v > coarse[k]) coarse[k] = v;
      }
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.tex = {
      height: this._texture(gl.R16UI, N, N, gl.RED_INTEGER, gl.UNSIGNED_SHORT, m.raw),
      coarse: this._texture(gl.RG16UI, n8, n8, gl.RG_INTEGER, gl.UNSIGNED_SHORT, coarse),
      ground: this._texture(gl.R16UI, INNER, INNER, gl.RED_INTEGER, gl.UNSIGNED_SHORT, Uint16Array.from(m.ground, (v) => Math.max(0, v * 50))),
    };
    this.shadow = [1, 2].map((k) => this._target(gl.RGBA8, INNER * k, INNER * k, gl.NEAREST));
    this.ao = this._target(gl.R8, INNER, INNER, gl.LINEAR);

    // The model, in chunks with 16 bit indices.
    const vb = this._keep('Buffer', gl.createBuffer()), ib = this._keep('Buffer', gl.createBuffer());
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb);
    gl.bufferData(gl.ARRAY_BUFFER, m.mesh, gl.STATIC_DRAW);
    this.mesh = m.chunks.map(([base, start, count], k) => {
      const vao = this._keep('VertexArray', gl.createVertexArray()), at = base * 16;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      if (!k) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.index, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.SHORT, false, 16, at);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.BYTE, true, 16, at + 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, 16, at + 11);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.SHORT, false, 16, at + 12);
      return { vao, start, count };
    });
    gl.bindVertexArray(null);
    this.edges = this._lineSet(m.lines);

    // Crowns: near ones finer.
    const T = m.trees, away = (i) => Math.hypot(T[i], T[i + 1]), near = [], far = [];
    for (let i = 0; i < T.length; i += 8) (away(i) < 55 ? near : far).push(i);
    far.sort((a, b) => away(a) - away(b));
    this.trees = [[near, 2], [far, 1]].map(([ids, fine]) => {
      const ball = sphere(fine), data = new Float32Array(ids.length * 8);
      ids.forEach((i, k) => data.set(T.subarray(i, i + 8), k * 8));
      const a = this._keep('VertexArray', gl.createVertexArray()), b = this._keep('Buffer', gl.createBuffer()), c = this._keep('Buffer', gl.createBuffer()), d = this._keep('Buffer', gl.createBuffer());
      gl.bindVertexArray(a);
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, ball.v, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, c); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (const i of [1, 2]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, (i - 1) * 16); gl.vertexAttribDivisor(i, 1); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, d); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ball.i, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao: a, count: ball.i.length, away: Float32Array.from(ids, away), far: fine === 1 };
    });
    this.empty = this._keep('VertexArray', gl.createVertexArray());

    // Everything is on the GPU now; the raw heights and the ground stay for the ray.
    let top = 0;
    for (const v of m.raw) top = Math.max(top, v & 32767);
    this.top = top / 10;
    m.mesh = m.index = m.lines = m.trees = m.chunks = null;
    this._bakeAo();
    if (gl.isContextLost()) throw new Error('context lost');
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('not enough memory');
  }

  _texture(format, w, h, f, type, data, filter = this.gl.NEAREST) {
    const gl = this.gl, t = this._keep('Texture', gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
    if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, f, type, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }

  _target(format, w, h, filter, depth) {
    const gl = this.gl, tex = this._texture(format, w, h, 0, 0, null, filter), fbo = this._keep('Framebuffer', gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    let rb = null;
    if (depth) {
      rb = this._keep('Renderbuffer', gl.createRenderbuffer());
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    }
    return { tex, fbo, rb, w, h };
  }

  /** The buffers of the frame: made for the first frame, given back at rest. */
  _targets() {
    const gl = this.gl;
    if (this.frame) return;
    this.frame = this._target(gl.RGBA8, this.W, this.H, gl.LINEAR, true);
    this.sum = this._target(gl.RGB10_A2, this.W, this.H, gl.LINEAR);
    if (gl.getError() === gl.OUT_OF_MEMORY) this._fail('not enough memory');
  }

  _drop() {
    const gl = this.gl;
    for (const t of [this.frame, this.sum]) {
      if (!t) continue;
      for (const [kind, r] of [['Texture', t.tex], ['Framebuffer', t.fbo], ['Renderbuffer', t.rb]]) {
        if (!r) continue;
        gl[`delete${kind}`](r);
        const l = this._res[kind];
        l.splice(l.indexOf(r), 1);
      }
    }
    this.frame = this.sum = null;
  }

  _use(q, textures = {}) {
    const gl = this.gl;
    gl.useProgram(q.p);
    Object.entries(textures).forEach(([name, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      if (q.u[name]) gl.uniform1i(q.u[name], i);
    });
    return q.u;
  }

  _full() {
    const gl = this.gl;
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(this.empty);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  _bakeAo() {
    const gl = this.gl, u = this._use(this.prog.ao, { u_height: this.tex.height, u_ground: this.tex.ground });
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.ao.fbo);
    gl.viewport(0, 0, INNER, INNER);
    gl.disable(gl.BLEND);
    gl.uniform1f(u.u_cell, this.model.s);
    this._full();
  }

  /** The shadow tops for the present sun. fine = twice the resolution of the heights. */
  _bake(fine) {
    const gl = this.gl, t = this.shadow[fine ? 1 : 0], { az, el } = this.sun, m = this.model;
    const u = this._use(this.prog.bake, { u_height: this.tex.height, u_coarse: this.tex.coarse, u_ground: this.tex.ground });
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    const size = fine ? t.w : LEVELS[this.level].bake;      // a part of the texture is enough on slow devices
    gl.viewport(0, 0, size, size);
    gl.disable(gl.BLEND);
    gl.uniform2f(u.u_dir, Math.sin(az * RAD), -Math.cos(az * RAD));
    gl.uniform1f(u.u_slope, Math.tan(Math.max(el, 0.3) * RAD) * m.s);
    gl.uniform1f(u.u_scale, INNER / size);
    gl.uniform1f(u.u_top, this.top);
    gl.uniform1f(u.u_base, m.base);
    this._full();
    this.baked = { tex: t.tex, size };
  }

  _fail(message) {
    if (this._dead || this._failed) return;
    this._failed = message;
    cancelAnimationFrame(this._raf);
    for (const f of this._errors) f(message);
  }

  // ---- drawing ---------------------------------------------------------------------------------------

  _dirty() {
    this._pass = 0;
    this._schedule();
  }

  _schedule() {
    if (this._raf || this._dead || this._failed) return;
    clearTimeout(this._rest);
    this._raf = requestAnimationFrame((time) => {
      this._raf = 0;
      if (this._dead || this._failed || !this.W) return;
      const now = performance.now(), f = this._flight, dt = this._last ? time - this._last : 0, goal = this.o.radius * LEVELS[this.level].radius;
      if (this._moving && dt) this._time(dt);
      if (f) {
        const t = clamp((now - f.t0) / f.ms, 0, 1), e = 1 - (1 - t) ** 3;
        for (const k of Object.keys(f.to)) this.view[k] = mix(f.from[k], f.to[k], e);
        this._pass = 0;
        if (t === 1) this._flight = null;
      }
      if (this.radius > goal) { this.radius = Math.max(goal, this.radius - Math.min(dt, 60) * 0.06); this._pass = 0; }   // the haze comes nearer
      this._moving = !this._pass;
      this._last = time;
      this._draw(now);
      if (this._failed) return;
      if (this._flight || ++this._pass < LEVELS[this.level].passes) this._schedule();
      else {
        this.stats.still = true;
        this._last = 0;
        this._rest = setTimeout(() => this._drop(), REST);
      }
    });
  }

  /** Looks at the time between frames in motion. When they are slow, three frames are timed with the GPU:
   *  a browser that saves power, or a busy page, is no reason for a worse picture. */
  _time(dt) {
    if (this._skip > 0) { this._skip--; return; }
    if (dt > 1000 || this._probes || this.level === LEVELS.length - 1 || this._doubts > 2) return;
    this._times.push(dt);
    if (this._times.length < 8) return;
    const m = middle(this._times);
    this._times = [];
    if (m > SLOW) this._probes = [];
  }

  _probe(ms) {
    this._probes.push(ms);
    if (this._probes.length < 3) return;
    const m = middle(this._probes);
    this._probes = null;
    if (m < SLOW_GPU) { this._doubts++; return; }
    this.level = Math.min(LEVELS.length - 1, this.level + (m > 45 ? 2 : 1));
    this.stats.level = this.level;
    this.stats.steps.push([this.level, Math.round(m)]);
    this._skip = 2;
    this._bakeDirty = true;
  }

  _draw(now) {
    const gl = this.gl;
    let k = this._pass;
    this.stats.frames++;
    this.stats.still = false;
    this._targets();
    if (this._failed) return;
    const probe = this._probes && !k, wait = () => { gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame.fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); };
    let t0 = 0;
    if (probe) { wait(); t0 = performance.now(); }
    if (this._bakeDirty) { this._bake(false); this._bakeDirty = false; this._coarse = true; }
    else if (this._coarse && k > 0 && now - this._sunAt > 90) { this._bake(true); this._coarse = false; k = this._pass = 1; }   // the mean starts again
    if (!this._ray) this._makeRay();

    const share = k ? LEVELS[this.level].still : LEVELS[this.level].move;
    const w = this.fw = Math.max(1, Math.round(this.W * share)), h = this.fh = Math.max(1, Math.round(this.H * share));
    const jitter = k ? [(halton(k, 2) - 0.5) * 2 / w, (halton(k, 3) - 0.5) * 2 / h] : [0, 0];
    const cam = this._matrix(this.view, jitter);
    this._scene(cam, k);

    if (k) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sum.fbo);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      gl.blendColor(0, 0, 0, 1 / k);
      this._copy(this.frame.tex, 0, w, h);
      gl.disable(gl.BLEND);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // The first sharpened picture comes with the third pass: before, the plain frame with soft edges is better.
    this._copy(k > 2 ? this.sum.tex : this.frame.tex, k > 2 ? 0 : 1, this.W, this.H);
    if (!k) this._placeLabels(cam);
    if (probe) { wait(); this._probe(performance.now() - t0); }
  }

  /** The used part of a buffer to w x h pixels. */
  _copy(tex, soften, w, h) {
    const gl = this.gl, u = this._use(this.prog.copy, { u_image: tex });
    gl.viewport(0, 0, w, h);
    gl.uniform2f(u.u_part, this.fw / this.W, this.fh / this.H);
    gl.uniform1i(u.u_soften, soften);
    this._full();
  }

  /** Light and air by the height of the sun. */
  _light() {
    const { el, state } = this.sun, night = 1 - smooth(-5, 3, el), low = (1 - smooth(4, 22, el)) * (1 - night);
    const pick = (day, gold, dark) => mix3(mix3(rgb(day), rgb(gold), low), rgb(dark), night);
    return {
      top: pick('#a9c8ec', '#8fa6d4', '#101b45'), horizon: pick('#eef1ee', '#fbd9ac', '#35427c'), haze: pick('#efe9dc', '#f3dcc0', '#2b3768'),
      sun: pick('#fff3d6', '#ffd49a', '#5a6aa8'), shade: pick('#a4accb', '#a2a5c6', '#4a5a96'), strength: smooth(-0.5, 1.5, el) * (state === 'night' ? 0 : 1),
    };
  }

  _scene(cam, k) {
    const hidden = this._hidden(cam.eye);
    const gl = this.gl, L = this._light(), m = this.model, { az, el, state } = this.sun, sun = dirOf(az, Math.max(el, 1));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame.fbo);
    gl.viewport(0, 0, this.fw, this.fh);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    let u = this._use(this.prog.sky);
    const f = Math.tan(this._fov() / 2 * RAD), a = this.w / this.h;
    gl.uniform3f(u.u_x, ...cam.x.map((v) => v * f * a)); gl.uniform3f(u.u_y, ...cam.y.map((v) => v * f)); gl.uniform3f(u.u_z, ...cam.z);
    gl.uniform3f(u.u_top, ...L.top); gl.uniform3f(u.u_horizon, ...L.horizon); gl.uniform3f(u.u_haze, ...L.haze);
    this._full();

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    const surface = (q) => {
      u = this._use(q, { u_shadow: this.baked.tex, u_ao: this.ao.tex, u_height: this.tex.height });
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform3f(u.u_sun, ...sun);
      gl.uniform3f(u.u_sunColor, ...L.sun); gl.uniform3f(u.u_shadeColor, ...L.shade); gl.uniform3f(u.u_haze, ...L.haze);
      gl.uniform1f(u.u_strength, L.strength);
      gl.uniform4f(u.u_place, m.fx - (N - INNER) / 2, m.fy - (N - INNER) / 2, 1 / m.s, this.baked.size / INNER);
      gl.uniform3f(u.u_eye, ...cam.eye); gl.uniform3f(u.u_center, this.center[0], this.center[1], this.center[2]);
      gl.uniform1f(u.u_radius, this.radius);
      gl.uniform1f(u.u_pass, k);
      gl.uniform1f(u.u_base, m.base);
      gl.uniform1f(u.u_open, hidden);
      if (u.u_bare) gl.uniform1f(u.u_bare, this.o.bare ? 1 : 0);
      return u;
    };
    surface(this.prog.mesh);
    const end = m.rings[Math.min(31, Math.floor(this.radius / 10))];
    for (const { vao, start, count } of this.mesh) {
      if (start >= end) break;
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, Math.min(count, end - start), gl.UNSIGNED_SHORT, start * 2);
    }
    surface(this.prog.tree);
    for (const t of this.trees) {
      let n = t.away.length;
      while (t.far && n && t.away[n - 1] > this.radius + 5) n--;
      if (!n) continue;
      gl.bindVertexArray(t.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, t.count, gl.UNSIGNED_SHORT, 0, n);
    }

    // Lines and marks lie over the scene; what is behind a house shines through a little.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    const px = this.ratio * this.fw / this.W;
    const lines = (set, width, o2) => {
      if (!set || !set.count) return;
      u = this._use(this.prog.line);
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform2f(u.u_screen, this.fw, this.fh);
      gl.uniform1f(u.u_width, width * px);
      gl.uniform1f(u.u_near, o2.pull ?? 0);
      gl.uniform4f(u.u_tint, ...(o2.tint || [0, 0, 0, 0]));
      gl.uniform1f(u.u_alpha, o2.alpha ?? 1);
      gl.uniform1f(u.u_dash, 9 * px);
      gl.uniform1f(u.u_open, hidden);
      gl.uniform4f(u.u_cut, this.center[0], this.center[1], this.center[2], o2.edges ? this.radius : 0);
      gl.uniform3f(u.u_eye, ...cam.eye);
      gl.bindVertexArray(set.vao);
      if (o2.edges) gl.vertexAttrib4f(2, 0, 0, 0, 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, set.count);
    };
    const dots = (list) => {
      if (!list.length) return;
      u = this._use(this.prog.dot);
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform2f(u.u_screen, this.fw, this.fh);
      gl.bindVertexArray(this.empty);
      for (const [p, r, min, c, alpha, kind] of list) {
        gl.uniform4f(u.u_at, ...p, r);
        gl.uniform2f(u.u_size, min * px, kind);
        gl.uniform4f(u.u_color, c[0] / 255, c[1] / 255, c[2] / 255, alpha);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    };
    lines(this.edges, 1, { tint: [0.2, 0.2, 0.3, 1], alpha: 0.34, edges: true, pull: 0.35 });
    const ball = this._onArc(az, el), day = el > -0.5 && state !== 'night';
    const marks = this.points.map((p) => [[p[0], p[1], p[2] + 0.35], 0.85, 5.5, STATE[state], 1, 0]);
    const overlay = (k2) => {
      lines(this._arc, 8, { tint: [1, 1, 1, 1], alpha: 0.75 * k2 });
      lines(this._arc, 5, { alpha: k2 });
      if (day) {
        lines(this._ray, 4.2, { tint: [1, 1, 1, 1], alpha: 0.5 * k2 });
        lines(this._ray, 2.4, { alpha: k2 });
        if (this._hit) dots([[this._hit, 2.6, 13, STATE[state], 0.55 * k2, 1]]);
      }
      dots(this.points.map((p) => [[p[0], p[1], p[2] + 0.35], 6, 20, STATE[state], 0.3 * k2, 1]));
      dots(marks.map((q) => [q[0], q[1], q[2], q[3], q[4] * k2, q[5]]));
      if (day) dots([[ball, 9, 34, [255, 214, 90], 0.75 * k2, 1], [ball, 2.6, 10, [255, 201, 31], k2, 2]]);
    };
    gl.depthFunc(gl.GREATER);
    overlay(0.42);
    gl.depthFunc(gl.LEQUAL);
    overlay(1);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
  }

  _placeLabels(cam) {
    if (!this._marks) return;
    const taken = [];
    const v = project(cam.mvp, this._onArc(this.sun.az, this.sun.el));
    if (this.sun.el > 0) taken.push([(v[0] + 1) / 2 * this.w, (1 - v[1]) / 2 * this.h]);
    const mid = project(cam.mvp, [this.center[0], this.center[1], this.center[2] + this.arcRadius * 0.3]);
    for (const m of this._marks) {
      const q = project(cam.mvp, m.at);
      let x = (q[0] + 1) / 2 * this.w, y = (1 - q[1]) / 2 * this.h;
      if (!m.north) {
        // On the outer side of the arc.
        const dx = x - (mid[0] + 1) / 2 * this.w, dy = y - (1 - mid[1]) / 2 * this.h, l = Math.hypot(dx, dy) || 1;
        x += dx / l * 17; y += dy / l * 17;
      }
      const ok = q[2] > 0 && x > 10 && y > 8 && x < this.w - 10 && y < this.h - 8 && taken.every(([a, b]) => Math.abs(a - x) > 25 || Math.abs(b - y) > 19);
      m.el.style.display = ok ? '' : 'none';
      if (!ok) continue;
      taken.push([x, y]);
      m.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`;
    }
  }
}

// ---- small mathematics --------------------------------------------------------------------------

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };

function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}

function project(m, p) {
  const q = [0, 1, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  return [q[0] / q[2], q[1] / q[2], q[2]];
}

const middle = (list) => list.slice().sort((a, b) => a - b)[list.length >> 1];

function halton(i, b) {
  let f = 1, r = 0;
  for (; i > 0; i = Math.floor(i / b)) { f /= b; r += f * (i % b); }
  return r;
}

/** Ball of triangles from an icosahedron, divided k times. */
function sphere(k) {
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].map(norm);
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < k; s++) {
    const mid = new Map();
    const half = (a, b) => {
      const key = a < b ? a * 1e4 + b : b * 1e4 + a;
      if (!mid.has(key)) { mid.set(key, v.length); v.push(norm([0, 1, 2].map((i) => v[a][i] + v[b][i]))); }
      return mid.get(key);
    };
    f = f.flatMap(([a, b, c]) => { const p = half(a, b), q = half(b, c), r = half(c, a); return [[a, p, r], [b, q, p], [c, r, q], [p, q, r]]; });
  }
  return { v: new Float32Array(v.flat()), i: new Uint16Array(f.flat()) };
}

// ---- shaders ----------------------------------------------------------------------------------------

const FULL_VS = `
out vec2 v_uv;
void main() { v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0); }`;

// Per cell: the height below which there is shade. rg = solids, ba = trees, in 1/64 m over base - 20.
const BAKE_FS = `
uniform usampler2D u_height, u_coarse, u_ground;
uniform vec2 u_dir;
uniform float u_slope, u_scale, u_top, u_base;
out vec4 o;
vec2 pack(float z) { float v = floor(clamp((z - u_base + 20.0) * 64.0, 0.0, 65535.0)); return vec2(floor(v / 256.0), mod(v, 256.0)) / 255.0; }
void main() {
  vec2 p = gl_FragCoord.xy * u_scale + ${(N - INNER) / 2}.0;
  float low = float(texelFetch(u_ground, ivec2(gl_FragCoord.xy * u_scale), 0).r) * 0.02 - 1.0;
  vec2 inv = 1.0 / vec2(abs(u_dir.x) < 1e-5 ? 1e-5 : u_dir.x, abs(u_dir.y) < 1e-5 ? 1e-5 : u_dir.y), ahead = step(vec2(0.0), inv);
  float solid = low, leaf = low, t = 0.0;
  bool own = texelFetch(u_height, ivec2(p), 0).r >= 32768u;
  if (!own) t = 0.75;
  for (int i = 0; i < 500; i++) {
    float drop = t * u_slope;
    if (u_top - drop < min(solid, leaf) || u_top - drop < solid) break;
    vec2 q = p + u_dir * t;
    if (q.x < 0.0 || q.y < 0.0 || q.x >= ${N}.0 || q.y >= ${N}.0) break;
    ivec2 cell = ivec2(q) >> 3;
    vec2 top = vec2(texelFetch(u_coarse, cell, 0).rg) * 0.1 - drop;
    if (top.x <= solid && top.y <= max(leaf, solid)) {
      vec2 e = ((vec2(cell) + ahead) * 8.0 - p) * inv;
      t = max(min(e.x, e.y), t) + 0.02;
      continue;
    }
    uint w = texelFetch(u_height, ivec2(q), 0).r;
    float h = float(w & 32767u) * 0.1 - drop;
    if (w >= 32768u) leaf = max(leaf, h); else solid = max(solid, h);
    t += 0.7;
  }
  o = vec4(pack(solid), pack(leaf));
}`;

// Share of the sky that the ground sees, for soft corners.
const AO_FS = `
uniform usampler2D u_height, u_ground;
uniform float u_cell;
out vec4 o;
void main() {
  float z = float(texelFetch(u_ground, ivec2(gl_FragCoord.xy), 0).r) * 0.02 + 0.5, open = 0.0;
  for (int a = 0; a < 16; a++) {
    float w = (float(a) + 0.5) * 0.3927, best = 0.0;
    vec2 d = vec2(cos(w), sin(w));
    for (float t = 1.5; t < 34.0; t *= 1.28) {
      uint v = texelFetch(u_height, ivec2(gl_FragCoord.xy + d * t) + ${(N - INNER) / 2}, 0).r;
      float h = float(v & 32767u) * 0.1 - z;
      best = max(best, h / (t * u_cell) * (v >= 32768u ? 0.35 : 1.0));
    }
    open += 1.0 - best / sqrt(1.0 + best * best);
  }
  o = vec4(open / 16.0);
}`;

// Shared by houses and trees.
const SURFACE = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
#endif
uniform sampler2D u_shadow, u_ao;
uniform usampler2D u_height;
uniform vec3 u_sun, u_sunColor, u_shadeColor, u_haze, u_eye, u_center;
uniform vec4 u_place;                 // terrace in cells of the model, cells per metre, shadow texels per cell
uniform float u_strength, u_radius, u_pass, u_base, u_open;
out vec4 o;

float noise() {
  return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + u_pass * 0.61803);
}
vec2 cells(vec2 p) { return vec2(p.x, -p.y) * u_place.z + u_place.xy; }

// Another offset (cells) in each pass: the mean of the passes is soft.
vec2 shift(float blur) {
  float a = noise() * 6.2832;
  return vec2(cos(a), sin(a)) * blur * sqrt(fract(a * 7.31)) * step(0.5, u_pass);
}

// Light from the sun, 0..1, at a point (metres): x behind solids, y behind trees.
vec2 lit(vec3 p, float blur) {
  vec2 q = cells(p.xy) * u_place.w - 0.5;
  q += shift(blur) * u_place.w;
  vec2 i = floor(q), f = q - i;
  ivec2 size = textureSize(u_shadow, 0) - 1;
  vec2 sum = vec2(0.0);
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    vec4 t = texelFetch(u_shadow, clamp(ivec2(i) + d, ivec2(0), size), 0) * 255.0;
    vec2 top = vec2(t.r * 256.0 + t.g, t.b * 256.0 + t.a) / 64.0 - 20.0;
    sum += smoothstep(-0.12, 0.12, p.z - top) * mix(1.0 - f.x, f.x, float(d.x)) * mix(1.0 - f.y, f.y, float(d.y));
  }
  return smoothstep(0.1, 0.9, sum);
}

// Houses between the eye and the terrace fade; the model ends in haze.
void cut(vec3 p, float low) {
  vec3 ab = u_center + vec3(0.0, 0.0, 1.0) - u_eye;
  float t = dot(p - u_eye, ab) / dot(ab, ab), r = length(p - u_eye - ab * t), len = length(ab);
  float keep = max(smoothstep(8.0, 15.0, r), smoothstep(1.0 - 7.0 / len, 1.0 - 3.0 / len, t));
  keep = max(keep, 1.0 - smoothstep(1.5, 4.0, p.z - low));
  keep = mix(1.0, keep, u_open);
  if (noise() > max(keep, 0.1)) discard;
}

vec3 finish(vec3 color, vec3 p) {
  float d = length(p.xy) / u_radius;
  return mix(color, u_haze, smoothstep(0.66, 0.97, d));
}
`;

const MESH_VS = `
layout(location = 0) in vec4 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uint a_kind;
layout(location = 3) in vec2 a_span;
uniform mat4 u_mvp;
out vec3 v_pos, v_normal;
out vec3 v_wall;                       // u in windows, top, bottom
flat out int v_kind;
void main() {
  v_pos = a_pos.xyz * 0.01;
  v_normal = a_normal;
  v_wall = vec3(a_pos.w, a_span) * 0.01;
  v_kind = int(a_kind);
  gl_Position = u_mvp * vec4(v_pos, 1.0);
}`;

const MESH_FS = `
in vec3 v_pos, v_normal;
in vec3 v_wall;
flat in int v_kind;

float box(vec2 p, vec2 a, vec2 b, vec2 w) {      // soft rectangle, w = width of a pixel
  vec2 e = smoothstep(a - w, a + w, p) * (1.0 - smoothstep(b - w, b + w, p));
  return e.x * e.y;
}

void main() {
  vec3 n = normalize(v_normal), p = v_pos;
  float low = v_wall.z, open = texture(u_ao, cells(p.xy + n.xy * 1.6) / ${INNER}.0).r;
  vec3 color;
  vec2 light;
  float facing, ao, warm = 1.0, cool = 1.0;       // how much of the colour of sun and shade it takes
  if (v_kind != 0) cut(p, low);
  if (v_kind == 0) {
    light = lit(p + vec3(0.0, 0.0, ${LIFT}), 0.9);
    float green = smoothstep(0.28, 0.65, v_wall.x);
    color = mix(vec3(0.945, 0.905, 0.825), vec3(0.76, 0.81, 0.60), green);
    facing = 1.0;
    ao = mix(0.62, 1.0, smoothstep(0.1, 0.75, open));
  } else if (v_kind == 1) {
    uint w = texelFetch(u_height, ivec2(cells(p.xy) + shift(1.5)) + ${(N - INNER) / 2}, 0).r;
    light = lit(vec3(p.xy, max(p.z, float(w & 32767u) * 0.1 - u_base) + 0.5), 1.5);
    float steep = 1.0 - smoothstep(0.55, 0.9, n.z);
    color = mix(vec3(0.815, 0.84, 0.885), vec3(0.66, 0.69, 0.75), steep) * (0.96 + 0.07 * v_wall.x);
    facing = 0.80 + 0.32 * max(dot(n, u_sun), 0.0);
    warm = 0.45; cool = 0.75;
    ao = 1.0;
  } else if (v_kind == 4) {
    light = lit(p + vec3(0.0, 0.0, 0.5), 0.5);
    color = vec3(0.85, 0.745, 0.665);
    facing = 0.6 + 0.5 * max(dot(n, u_sun), 0.0);
    ao = 1.0;
  } else {
    light = lit(vec3(p.xy + n.xy * 0.75, max(p.z, low + ${LIFT})), 0.5);
    float d = dot(n, u_sun);
    light *= smoothstep(0.0, 0.09, d);
    facing = 0.72 + 0.42 * max(d, 0.0);
    color = vec3(0.95, 0.885, 0.765);
    cool = 0.6;
    float tall = v_wall.y - low, up = p.z - low;
    if (v_kind == 3) color = vec3(0.90, 0.845, 0.745);
    else {
      // The rhythm of a Paris front: floors, windows, cornice. Drawing only, not data.
      float floors = max(1.0, round(tall / 3.15)), y = up / tall * floors;
      vec2 q = vec2(fract(v_wall.x), fract(y)), w = vec2(fwidth(v_wall.x), fwidth(y)) * 0.75;
      float far = 1.0 - smoothstep(0.12, 0.42, max(w.x, w.y));
      float glass = box(q, vec2(0.30, 0.16), vec2(0.70, 0.84), w), frame = box(q, vec2(0.24, 0.10), vec2(0.76, 0.90), w);
      if (y > 1.0) {
        color = mix(color, color * 1.06, frame * far);
        color = mix(color, vec3(0.45, 0.50, 0.60), glass * 0.62 * far + 0.10 * (1.0 - far));
        float line = 1.0 - smoothstep(0.03, 0.03 + w.y, min(q.y, 1.0 - q.y));
        color *= 1.0 - 0.10 * line * far;
      } else {
        float shop = box(vec2(fract(v_wall.x * 0.5), y), vec2(0.08, 0.05), vec2(0.92, 0.78), w * vec2(0.5, 1.0));
        color = mix(color * 0.93, vec3(0.40, 0.44, 0.53), shop * 0.6 * far + 0.2 * (1.0 - far));
      }
    }
    color *= 1.0 + 0.05 * smoothstep(0.7, 0.4, v_wall.y - p.z);
    ao = mix(mix(0.55, 1.0, smoothstep(0.05, 0.6, open)), 1.0, smoothstep(0.0, 1.0, up / max(tall, 1.0)) * 0.85);
  }
  float s = min(light.x, 1.0 - 0.72 * (1.0 - light.y)) * u_strength;
  vec3 shade = color * mix(vec3(dot(u_shadeColor, vec3(0.333))), u_shadeColor, cool) * mix(0.86, 1.06, ao) * mix(0.84, 1.0, ao);
  if (v_kind == 1) shade *= 0.90 + 0.16 * dot(n, normalize(vec3(-0.5, 0.45, 0.75)));
  o = vec4(finish(mix(shade, color * mix(vec3(1.0), u_sunColor, warm) * min(facing, 1.12) * mix(0.86, 1.0, ao), s), p), 1.0);
}`;

const TREE_VS = `
layout(location = 0) in vec3 a_ball;
layout(location = 1) in vec4 a_at;       // middle, radius
layout(location = 2) in vec4 a_more;     // half height, ground, random, trunk
uniform mat4 u_mvp;
out vec3 v_pos, v_normal;
out vec2 v_tree;                         // height in the crown 0..1, random
flat out float v_low;
void main() {
  float r = a_more.z * 6.28, wob = 1.0 + 0.07 * sin(a_ball.x * 5.0 + r * 3.0) + 0.06 * sin(a_ball.y * 6.0 + r * 5.0 + a_ball.z * 3.0);
  vec3 b = vec3(a_ball.x * cos(r) - a_ball.y * sin(r), a_ball.x * sin(r) + a_ball.y * cos(r), a_ball.z);
  v_pos = a_at.xyz + b * vec3(a_at.w, a_at.w, a_more.x) * wob;
  v_normal = normalize(b / vec3(a_at.w, a_at.w, a_more.x));
  v_tree = vec2(b.z * 0.5 + 0.5, a_more.z);
  v_low = a_more.y;
  gl_Position = u_mvp * vec4(v_pos, 1.0);
}`;

const TREE_FS = `
in vec3 v_pos, v_normal;
in vec2 v_tree;
flat in float v_low;
uniform float u_bare;
void main() {
  cut(v_pos, v_low);
  if (u_bare > 0.5 && fract(noise() + 0.43) > 0.5) discard;
  vec3 n = normalize(v_normal);
  float light = lit(v_pos + n * 0.8, 0.5).x * u_strength, d = dot(n, u_sun) * 0.5 + 0.5;
  vec3 color = mix(mix(vec3(0.56, 0.68, 0.40), vec3(0.70, 0.78, 0.48), v_tree.y), vec3(0.70, 0.62, 0.53), u_bare);
  float ao = mix(0.62, 1.0, v_tree.x);
  vec3 shade = color * u_shadeColor * 1.02 * ao;
  o = vec4(finish(mix(shade, color * u_sunColor * (0.62 + 0.55 * d) * mix(0.8, 1.0, ao), light * smoothstep(0.15, 0.65, d)), v_pos), 1.0);
}`;

const LINE_VS = `
layout(location = 0) in vec3 a_from;
layout(location = 1) in vec3 a_to;
layout(location = 2) in vec4 a_color;
uniform mat4 u_mvp;
uniform vec2 u_screen;
uniform float u_width, u_near;
uniform vec4 u_tint;
uniform vec3 u_eye;
out vec4 v_color;
out vec3 v_line;                         // across (px), along (px), half width
out vec3 v_pos;
void main() {
  vec3 fa = a_from + normalize(u_eye - a_from) * u_near, fb = a_to + normalize(u_eye - a_to) * u_near;
  vec4 a = u_mvp * vec4(fa, 1.0), b = u_mvp * vec4(fb, 1.0);
  if (a.w < 0.5 && b.w > 0.5) a = mix(b, a, (b.w - 0.5) / (b.w - a.w));
  if (b.w < 0.5 && a.w > 0.5) b = mix(a, b, (a.w - 0.5) / (a.w - b.w));
  vec2 pa = a.xy / a.w * u_screen * 0.5, pb = b.xy / b.w * u_screen * 0.5, d = pb - pa;
  float len = length(d);
  d = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float end = float(gl_VertexID & 1), side = float(gl_VertexID >> 1) * 2.0 - 1.0, half_ = u_width * 0.5 + 1.0;
  vec4 q = end > 0.5 ? b : a;
  vec2 off = d * (end * 2.0 - 1.0) * (u_near > 0.0 ? 0.0 : min(half_, 3.0)) + vec2(-d.y, d.x) * side * half_;
  q.xy += off / u_screen * 2.0 * q.w;
  gl_Position = q;
  v_line = vec3(side * half_, end * len, u_width * 0.5);
  v_color = vec4(mix(a_color.rgb, u_tint.rgb, u_tint.a), a_color.a);
  v_pos = end > 0.5 ? a_to : a_from;
}`;

const LINE_FS = `
in vec4 v_color;
in vec3 v_line, v_pos;
uniform float u_alpha, u_dash, u_open;
uniform vec4 u_cut;
uniform vec3 u_eye;
out vec4 o;
void main() {
  float a = abs(v_color.a) * u_alpha * clamp(v_line.z + 0.5 - abs(v_line.x), 0.0, 1.0);
  if (v_color.a < 0.0) a *= smoothstep(0.0, 0.12, 0.27 - abs(fract(v_line.y / u_dash) - 0.5));
  if (u_cut.w > 0.0) {
    a *= 1.0 - smoothstep(0.45, 0.8, length(v_pos.xy) / u_cut.w);
    vec3 ab = u_cut.xyz + vec3(0.0, 0.0, 1.0) - u_eye;
    float t = dot(v_pos - u_eye, ab) / dot(ab, ab);
    a *= max(1.0 - u_open, max(smoothstep(8.0, 15.0, length(v_pos - u_eye - ab * t)), smoothstep(0.96, 0.99, t)));
  }
  if (a < 0.004) discard;
  o = vec4(v_color.rgb, a);
}`;

const DOT_VS = `
uniform mat4 u_mvp;
uniform vec4 u_at;                       // place, radius in m
uniform vec2 u_screen, u_size;           // least radius in px, kind
out vec2 v_uv;
out float v_px;
void main() {
  vec4 q = u_mvp * vec4(u_at.xyz, 1.0), e = u_mvp * vec4(u_at.xyz + vec3(0.0, 0.0, u_at.w), 1.0);
  v_px = max(length((e.xy / e.w - q.xy / q.w) * u_screen * 0.5), u_size.x) + 1.0;
  v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  q.xy += v_uv * v_px / u_screen * 2.0 * q.w;
  gl_Position = q;
}`;

const DOT_FS = `
in vec2 v_uv;
in float v_px;
uniform vec4 u_color;
uniform vec2 u_size;
out vec4 o;
void main() {
  float r = length(v_uv), e = 1.5 / v_px;
  vec3 c = u_color.rgb;
  float a;
  if (u_size.y > 0.5 && u_size.y < 1.5) a = pow(max(0.0, 1.0 - r), 1.6);                       // glow
  else {
    a = 1.0 - smoothstep(1.0 - e, 1.0, r);
    float ring = u_size.y > 1.5 ? 0.80 : 0.66;
    c = mix(c, vec3(1.0), smoothstep(ring - e, ring, r));
  }
  o = vec4(c, a * u_color.a);
}`;

const SKY_FS = `
in vec2 v_uv;
uniform vec3 u_x, u_y, u_z, u_top, u_horizon, u_haze;
out vec4 o;
void main() {
  vec2 q = v_uv * 2.0 - 1.0;
  float up = normalize(u_x * q.x + u_y * q.y - u_z).z;
  // The camera looks down, so the sky begins where the model ends in haze and not at the true horizon.
  vec3 c = mix(u_haze, u_horizon, smoothstep(-0.42, -0.27, up));
  c = mix(c, u_top, smoothstep(-0.33, 0.12, up));
  o = vec4(c, 1.0);
}`;

// Copy; with u_soften a small FXAA for the moving picture.
const COPY_FS = `
in vec2 v_uv;
uniform sampler2D u_image;
uniform int u_soften;
uniform vec2 u_part;
out vec4 o;
vec3 at(vec2 p) { return texture(u_image, min(p, u_part - 0.5 / vec2(textureSize(u_image, 0)))).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec2 uv = v_uv * u_part;
  vec3 m = at(uv);
  if (u_soften == 0) { o = vec4(m, 1.0); return; }
  vec2 e = 1.0 / vec2(textureSize(u_image, 0));
  float a = luma(at(uv + vec2(-1.0, -1.0) * e)), b = luma(at(uv + vec2(1.0, -1.0) * e));
  float c = luma(at(uv + vec2(-1.0, 1.0) * e)), d = luma(at(uv + vec2(1.0, 1.0) * e)), l = luma(m);
  float lo = min(l, min(min(a, b), min(c, d))), hi = max(l, max(max(a, b), max(c, d)));
  vec2 dir = vec2(-((a + b) - (c + d)), (a + c) - (b + d));
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + max((a + b + c + d) * 0.03125, 0.0078)), -8.0, 8.0) * e;
  vec3 p = 0.5 * (at(uv - dir / 6.0) + at(uv + dir / 6.0));
  vec3 q = p * 0.5 + 0.25 * (at(uv - dir * 0.5) + at(uv + dir * 0.5));
  float t = luma(q);
  o = vec4(t < lo || t > hi ? p : q, 1.0);
}`;
