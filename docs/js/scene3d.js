// 3D view of one place with the run of the sun. Loaded only when somebody asks for it.
//
//   const scene = await openScene(container, { tilesUrl, lat, lon, points, radius: 150, reducedMotion });
//   scene.setPath([{ az, el, min, state, label }, …], { bare });   // the day in steps of 5 minutes; bare: trees without leaves
//   scene.setSun({ az, el, state });                     // cheap: call it on every frame of a drag
//   scene.setView({ bearing, pitch, distance });         // bearing = direction of view, 0 = to the north
//   scene.setQuality({ level, lock });                   // 0 best … 3 fastest; lock: stays there. Also options of openScene
//   scene.pause(); scene.resume();                       // nobody sees the scene: no drawing and no work
//   scene.destroy();
//
// Where the picture comes from:
// - scene3d-worker.js makes a clean model from docs/tiles/16: straight walls, smooth roofs.
// - The shadows come from the raw heights. For each place of the sun, scene3d-sun.js computes in a worker for every
//   cell how high the shadow reaches there ("shadow top"). A point of a wall, a roof or the ground is in
//   the shade if it lies below. So the GPU needs one look-up and has no work of its own for the shadows.
// - The colour of the terrace and of the path is what the caller says (the list), never the scene.
// - A still picture is refined: 6 or 12 passes with a shifted grid, then nothing is drawn any more. This waits
//   until nobody touches the screen. In motion there is one plain pass, cheaper on slow devices (LEVELS).
// - Phones have GPUs that work in tiles: buffers are cleared or invalidated before use, and only the
//   programs that open a view through the houses use discard.
// - Never more than two pictures wait for the GPU (fences). If it is much too slow, the scene ends with onError.
// - Every combination of program, vertex layout, blending and target is drawn once while the model is made: some
//   phones compile there and not when the program is linked.
//
// Metres: x east, y north, z up over the lowest ground of the cut-out. Azimuth from north, clockwise.

const Z = 16, S = 512, EARTH = 40075016.686, RAD = Math.PI / 180;
const N = 768, INNER = 400;             // cells: heights that cast shadows (300 m), cells of the model
const LIFT = 1.2;                       // the light is tested at this height, as in the list
// Quality. In motion: move = share of the pixels per side, fast = one look-up of the shadow and no smoothing,
// trees = steps to coarser crowns, edges = fine outlines. At rest: still = share of the pixels.
// radius = share of the model that is drawn. sun = values of the shadow per cell and direction, in motion and at rest.
const LEVELS = [
  { move: 1, fast: 0, trees: 0, edges: true, still: 1, radius: 1, sun: [1, 2] },
  { move: 0.72, fast: 1, trees: 1, edges: true, still: 1, radius: 1, sun: [1, 2] },
  { move: 0.55, fast: 1, trees: 1, edges: true, still: 1, radius: 0.9, sun: [1, 2] },
  { move: 0.42, fast: 1, trees: 3, edges: false, still: 0.8, radius: 0.76, sun: [0.5, 1] },
];
const SLOW = 21;                        // ms from frame to frame: more is too slow
const LATE = 200, STUCK = 1500;         // ms for one picture: far too slow; a stall
const CRAWL = 80, CAP = 60;             // ms: slower than this on the last level ends the scene; no browser caps the rate lower than this
const SILENT = 3000;                    // ms without an answer of the shadow worker
const CALM = 200;                       // ms after the last input until the picture is refined
const REST = 15000;                     // ms without a change until the buffers of the frame go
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

/** Gives the page a turn: opening must never hold it for long. */
const turn = () => new Promise((ok) => setTimeout(ok));

export async function openScene(container, options) {
  const o = { tilesUrl: 'tiles/', radius: 150, reducedMotion: false, bare: false, padding: {}, ...options };
  if (!Number.isFinite(o.lat) || !Number.isFinite(o.lon)) throw new Error('no place');
  const scene = new Scene(container, o);
  try {
    scene._prepare();                     // the shaders compile while the workers make the model
    const warm = scene._warmUp();
    warm.catch(() => {});                 // is reported below
    const model = await loadModel(o), times = model.times, t0 = performance.now();
    await scene._startSun(model);
    times.sun = Math.round(performance.now() - t0);
    await warm;
    scene._paused = true;                 // no picture before the caller has set the sun
    await turn();
    await scene._start(model);
    await scene._try();
    if (scene._failed) throw new Error(scene._failed);
    scene._paused = false;
    scene._dirty();
    scene.stats.open = { ...scene._opening, ...times, all: Math.round(performance.now() - scene._born) };   // ms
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
  // The script of the second worker loads while the first one works.
  const builder = new Worker(new URL('./scene3d-worker.js', import.meta.url)), workers = [builder], t0 = performance.now();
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
    const t1 = performance.now();
    const model = await Promise.race([late, ask(builder, { tiles, N, n: INNER, s, fx, fy, radius: o.radius }, tiles.map((t) => t.buffer))]);
    if (model.error) throw new Error(model.error);
    return { ...model, s, fx, fy, times: { tiles: Math.round(t1 - t0), model: Math.round(performance.now() - t1) } };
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
    // Phones and weak devices start one step lower in motion; the picture at rest is the same.
    const touch = matchMedia('(pointer: coarse)').matches, small = Math.min(screen.width, screen.height) < 600;
    this.level = (touch && devicePixelRatio > 2.2) || navigator.deviceMemory <= 4 || navigator.hardwareConcurrency <= 4 ? 1 : 0;
    this.lock = false;
    this.passes = touch && small ? 6 : 12;
    this._input = -1e4;
    this._times = [];                     // ms of the last frames in motion at this level
    this._slow = [];                      // which of the last pictures were late because of the GPU
    this._calm = this._best = 0;
    this._tick = 1e3;                     // shortest usual time between frames: the rhythm of the display
    this._skip = 0;
    this._fences = [];                    // pictures that the GPU has not finished
    this._gpu = [];                       // ms the GPU needed for the last ones in motion at this level
    this._late = this._stuck = this._good = this._hung = this._hangs = 0;
    this._most = 99;                      // passes at rest that the GPU can do
    this._version = 0;                    // of the sun
    this._born = performance.now();
    this._opening = {};                   // ms of the steps, for measurements
    this.setQuality(o);
  }

  _prepare() {
    const canvas = this.canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline-offset:-4px;cursor:grab';
    canvas.tabIndex = 0;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl) throw new Error('WebGL2 is not available');
    this._listen(canvas, 'webglcontextlost', (e) => { e.preventDefault(); this._fail('context lost'); });
    this._compile();
    // Its script loads while the model is made.
    const spare = this._spare = new Worker(new URL('./scene3d-sun.js', import.meta.url));
    spare.onerror = () => { spare.terminate(); if (this._spare === spare) this._spare = null; };
  }

  async _start(model) {
    const { container, o } = this;
    this.model = model;
    this.stats = { ...model.stats, frames: 0, level: this.level, steps: [] };
    this.points = (o.points && o.points.length ? o.points : [[0, 0]]).map(([x, y]) => [x, y, this._ground(x, y)]);
    const m = this.points.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]).map((v) => v / this.points.length);
    this.center = m;

    const canvas = this.canvas, gl = this.gl;
    if (o.label) canvas.setAttribute('aria-label', o.label);
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    container.append(canvas);
    this.labels = document.createElement('div');
    this.labels.setAttribute('aria-hidden', 'true');
    this.labels.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;font:650 13px/1 Archivo,system-ui,sans-serif;color:#14224d';
    container.append(this.labels);

    await this._createGl();
    if (this._dead) return;
    this.view = { bearing: 0, pitch: 42, distance: 200, tx: 0, ty: 0, lift: 10 };
    this._controls();
    if (typeof ResizeObserver !== 'undefined') {
      this._observer = new ResizeObserver(() => this.resize());
      this._observer.observe(container);
    }
    this.resize();
    this._startView();
    this._dirty();
    this._listen(document, 'visibilitychange', () => this._forget());
    if (gl.isContextLost()) throw new Error('context lost');
  }

  // ---- public -----------------------------------------------------------------------------

  setSun({ az, el, state }) {
    if (!Number.isFinite(az) || !Number.isFinite(el)) return;
    this.sun = { az, el, state: STATE[state] ? state : 'shade' };
    this._input = performance.now();
    this.stats.still = false;
    this._version++;
    this._ask();                          // the picture is drawn when the shadows are there
  }

  /** Nobody sees the scene: nothing is drawn or computed. setSun, setPath and the others only take notes. */
  pause() { this._paused = true; this._sleep(); }

  resume() {
    this._paused = false;
    if (this._away || this._dead || this._failed || !this.gl) return;
    this._forget();
    this._input = -1e4;
    if ((this._result || this.baked).version !== this._version) this._ask();
    this._dirty();
  }

  _sleep() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    clearTimeout(this._rest);
    this._rest = setTimeout(() => this._drop(), REST);
  }

  /** The times until now say nothing about the next picture. */
  _forget() {
    for (const f of this._fences) this.gl?.deleteSync(f.sync);
    this._fences.length = this._late = this._stuck = this._last = this._drawn = this._looked = this._hung = 0;
    this._skip = 3;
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
    this._input = performance.now();
    this._dirty();
  }

  /** level: 0 best … 3 fastest; lock: true = stays there, false = follows the times of the frames again. */
  setQuality({ level, lock }) {
    if (typeof lock === 'boolean') this.lock = lock;
    if (!Number.isFinite(level)) return;
    this._setLevel(clamp(Math.round(level), 0, LEVELS.length - 1));
    if (this.gl && this.stats) this._dirty();
  }

  _setLevel(level) {
    this.level = level;
    this._times = [];
    this._gpu = [];
    this._slow = [];
    this._calm = this._late = this._lazy = 0;
    this._most = 99;
    this._skip = 2;
    if (this.stats) this.stats.level = level;
  }

  getView() {
    const { bearing, pitch, distance } = this.view;
    return { bearing, pitch, distance };
  }

  resize() {
    if (!this.gl) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) { this._away = true; this._sleep(); return; }              // hidden
    if (this._away) { this._away = false; if (this.W) { if (!this._paused) this.resume(); } else this._forget(); }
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
    clearTimeout(this._rest); clearTimeout(this._look); clearTimeout(this._dog);
    this._observer?.disconnect();
    this._spare?.terminate();
    this._sunWorker?.terminate();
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

  /** The way starts after a few smooth frames: the first ones wait for the GPU. */
  _fly(from, to, ms) {
    Object.assign(this.view, from);
    this._flight = { from, to, ms, t0: 0, good: 0, asked: 0 };
    this._dirty();
  }

  _stopFlight() { this._flight = null; }

  _listen(t, type, f, opt) {
    t.addEventListener(type, f, opt);
    this._listeners.push([t, type, f, opt]);
  }

  _controls() {
    const c = this.canvas, fingers = new Map();
    const touch = () => { this._moved = true; this._input = performance.now(); this._stopFlight(); };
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
    // Fingers anywhere on the page: the slider of the time lies outside of the scene.
    const down = this._down = new Set(), opt = { capture: true, passive: true };
    this._listen(window, 'pointerdown', (e) => { if (e.isPrimary) down.clear(); down.add(e.pointerId); this._held = performance.now(); }, opt);
    this._listen(window, 'pointermove', () => { this._held = performance.now(); }, opt);
    for (const type of ['pointerup', 'pointercancel']) this._listen(window, type, (e) => down.delete(e.pointerId), opt);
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
      this._input = performance.now();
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
    this._arc = [];
    for (let i = 0; i + 1 < this.path.length; i++) {
      const a = this.path[i], b = this.path[i + 1];
      if (b.min - a.min > 15) continue;
      this._arc.push([this._onArc(a.az, a.el), this._onArc(b.az, b.el), STATE[a.state] || STATE.shade, 1]);
    }
    this._ray = null;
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
    const { az, el, state } = this.lit;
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
    this._ray = seg;
    // Everything over the scene goes to the GPU as two lists: lines [from, to, colour, alpha, width], a negative
    // alpha = dotted; and dots [place, radius in m, colour, alpha, least radius in px, kind].
    const white = [255, 255, 255], day = el > -0.5 && state !== 'night', own = STATE[state], ball = this._onArc(az, el);
    const wide = (list, width, color, k) => list.map(([a, b, c, alpha]) => [...a, ...b, ...(color || c).map((v) => v / 255), alpha * k, width]);
    const dot = (p, r, c, alpha, min, kind) => [...p, r, ...c.map((v) => v / 255), alpha, min, kind];
    const on = this.points.map((p) => [p[0], p[1], p[2] + 0.35]);
    this._fill(this.over.lines, [
      ...wide(this._arc || [], 8, white, 0.75), ...wide(this._arc || [], 5, null, 1),
      ...(day ? [...wide(seg, 4.2, white, 0.5), ...wide(seg, 2.4, null, 1)] : []),
    ]);
    this._fill(this.over.dots, [
      ...(day && this._hit ? [dot(this._hit, 2.6, own, 0.55, 13, 1)] : []),
      ...on.map((p) => dot(p, 6, own, 0.3, 20, 1)), ...on.map((p) => dot(p, 0.85, own, 1, 5.5, 0)),
      ...(day ? [dot(ball, 9, [255, 214, 90], 0.75, 34, 1), dot(ball, 2.6, STATE.sun, 1, 10, 2)] : []),
    ]);
  }

  _fill(set, list) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, set.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list.flat()), gl.DYNAMIC_DRAW);
    set.count = list.length;
  }

  // ---- WebGL --------------------------------------------------------------------------------------

  _keep(kind, r) { ((this._res ||= {})[kind] ||= []).push(r); return r; }

  /** Vertices or, with every = 1, instances. parts: numbers per attribute. */
  _set(parts, every, data) {
    const gl = this.gl, vao = this._keep('VertexArray', gl.createVertexArray()), buffer = this._keep('Buffer', gl.createBuffer());
    const stride = parts.reduce((a, b) => a + b) * 4;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (data) gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    let at = 0;
    parts.forEach((n, i) => {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, at);
      gl.vertexAttribDivisor(i, every);
      at += n * 4;
    });
    gl.bindVertexArray(null);
    return { vao, buffer, count: data ? data.length * 4 / stride : 0 };
  }

  /** Starts the compiler; nothing here waits for it. */
  _compile() {
    const gl = this.gl;
    const compile = (vs, fs, define = '') => {
      const p = this._keep('Program', gl.createProgram());
      const sh = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([t, src]) => {
        const x = gl.createShader(t);
        gl.shaderSource(x, `#version 300 es\n${define}\nprecision highp float;\nprecision highp int;\nprecision highp usampler2D;\n${src}`);
        gl.compileShader(x); gl.attachShader(p, x);
        return x;
      });
      gl.linkProgram(p);
      return { p, sh, u: null };
    };
    const house = SURFACE + HOUSE_FS, tree = SURFACE + TREE_FS;
    this.prog = {
      ground: compile(MESH_VS, SURFACE + GROUND_FS), house: compile(MESH_VS, house), tree: compile(TREE_VS, tree),
      wire: compile(WIRE_VS, WIRE_FS), line: compile(LINE_VS, LINE_FS), dot: compile(DOT_VS, DOT_FS), sky: compile(FULL_VS.replace('0.0, 1.0)', '1.0, 1.0)'), SKY_FS), copy: compile(FULL_VS, COPY_FS),
    };
    // For a view through the houses, and for trees without leaves.
    this.prog['house-cut'] = compile(MESH_VS, house, '#define CUT');
    this.prog['tree-cut'] = compile(TREE_VS, tree, '#define CUT');
    for (const [name, q] of Object.entries(this.prog)) q.p.__name = name;   // for tests
  }

  /** Waits until a program is ready, without stopping the page. */
  async _compiled(q) {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile');
    while (ext && !this._dead && performance.now() - this._born < 15000 && !gl.getProgramParameter(q.p, ext.COMPLETION_STATUS_KHR)) await new Promise((ok) => setTimeout(ok, 4));
    if (!this._dead) this._link(q);
  }

  /** Draws every combination of program and state once, with a model of one triangle on a target of 8 x 8, by the
   *  same code as the real pictures. One after the other, so that the page stays alive. */
  async _warmUp() {
    for (const q of Object.values(this.prog)) { await turn(); await this._compiled(q); if (this._dead) return; }
    this._opening.compile = Math.round(performance.now() - this._born);
    const gl = this.gl, tiny = { mesh: new ArrayBuffer(48), index: new Uint16Array(3), chunks: [[0, 0, 3]], rings: new Array(32).fill(3) }, real = { model: this.model, center: this.center };
    this._load({ houses: tiny, floor: tiny, lines: new Float32Array(6), trees: new Float32Array(8) });
    this._fill(this.over.lines, [new Array(11).fill(0)]);
    this._fill(this.over.dots, [new Array(10).fill(0)]);
    const four = (format, filter) => this._texture(format, 4, 4, 0, 0, null, filter);
    this.tex = { height: four(gl.R16UI), air: four(gl.RG8, gl.LINEAR) };
    this.baked = { k: 1, tops: four(gl.RGBA8), light: four(gl.RGBA8, gl.LINEAR) };
    Object.assign(this, { model: { fx: 0, fy: 0, s: 1, base: 0 }, center: [0, 0, 0], lit: this.sun, w: 8, h: 8, W: 8, H: 8, fw: 8, fh: 8, ratio: 1 });
    await this._settle();
    if (this._dead) return;
    this._targets();
    const cam = { mvp: new Float32Array(16), eye: [0, 0, 9], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const jobs = [...['house', 'tree', 'ground', 'house-cut', 'tree-cut', 'sky', 'wire', 'dot'].map((n) => () => this._scene(cam, 0, n)),
      () => this._scene(cam, 1, 'line'), () => this._add(2), () => this._show(0)];
    let spent = 0;
    for (const job of jobs) {
      job();
      spent += await this._settle();
      if (this._dead) return;
      if (spent > 20000) throw new Error('too slow');
    }
    this._opening.pipelines = Math.round(spent);
    this._drop();
    Object.assign(this, real, { baked: null, W: 0, H: 0, w: 0, h: 0 });
  }

  /** Waits until the GPU has done everything, without stopping the page; ms. exact: asks as often as possible. */
  async _settle(exact) {
    const gl = this.gl, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), { port1, port2 } = new MessageChannel();
    gl.flush();
    let ms = 0;
    for (let last = performance.now(); sync && ms < 20000 && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED;) {
      await new Promise((ok) => { if (exact && ms < 60) { port1.onmessage = ok; port2.postMessage(0); } else setTimeout(ok, 4); });
      if (this._dead) break;
      if (this._failed) throw new Error(this._failed);
      const now = performance.now();
      if (!document.hidden) ms += Math.min(now - last, 500);
      last = now;
    }
    port1.close();
    if (!this._dead) gl.deleteSync(sync);
    return ms;
  }

  /** Phones start one level lower. Three pictures of the best level, that nobody sees, tell if that is needed. */
  async _try() {
    if (this.level !== 1 || this.lock || Number.isFinite(this.o.level) || !this.W || document.hidden || this._failed) return;
    const ms = [];
    this._targets();
    if (this._failed) return;
    this._setLevel(0);
    this.fw = this.W; this.fh = this.H;
    for (let k = 0; k < 4 && !(ms[0] > 60 || ms[1] > 40); k++) {
      this._scene(this._matrix(this.view, [0, 0]), 0);
      ms.push(await this._settle(true));
      if (this._dead) return;
    }
    const m = this._opening.picture = Math.round(middle(ms.slice(1).concat(ms.length < 2 ? ms : [])) * 10) / 10;
    if (m < 9) return;
    this._setLevel(1);
    if (m > 20) this._best = 1;           // no sense in trying it later
  }

  /** Looks at the result of the compiler; waits if it is not ready. */
  _link(q) {
    const gl = this.gl;
    if (!gl.getProgramParameter(q.p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`shader: ${gl.getProgramInfoLog(q.p)} ${q.sh.map((x) => gl.getShaderInfoLog(x)).join(' ')}`);
    q.u = {};
    for (let i = 0; i < gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS); i++) {
      const { name } = gl.getActiveUniform(q.p, i);
      q.u[name] = gl.getUniformLocation(q.p, name);
    }
    q.sh.forEach((x) => gl.deleteShader(x));
  }

  async _createGl() {
    const gl = this.gl, m = this.model;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.tex = {
      height: this._texture(gl.R16UI, N, N, gl.RED_INTEGER, gl.UNSIGNED_SHORT, m.raw),
      air: this._texture(gl.RG8, INNER / 2, INNER / 2, gl.RG, gl.UNSIGNED_BYTE, m.air, gl.LINEAR),
    };
    this._put(this._result);
    await turn();
    if (this._dead) return;
    this._load(m);

    // Everything is on the GPU now; the raw heights and the ground stay for the ray, the roofs for a new worker.
    m.houses = m.floor = m.lines = m.trees = m.air = null;
    await this._settle();                 // else the question for errors stops the page until all is done
    if (this._dead) return;
    if (gl.isContextLost()) throw new Error('context lost');
    if (gl.getError() === gl.OUT_OF_MEMORY) throw new Error('not enough memory');
  }

  _load(m) {
    const gl = this.gl;
    // The model, in chunks with 16 bit indices.
    const load = (part) => {
      const vb = this._keep('Buffer', gl.createBuffer()), ib = this._keep('Buffer', gl.createBuffer());
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, part.mesh, gl.STATIC_DRAW);
      const chunks = part.chunks.map(([base, start, count], k) => {
        const vao = this._keep('VertexArray', gl.createVertexArray()), at = base * 16;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
        if (!k) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.index, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.SHORT, false, 16, at);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.BYTE, true, 16, at + 8);
        gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_BYTE, 16, at + 11);
        gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.SHORT, false, 16, at + 12);
        return { vao, start, count };
      });
      return { chunks, rings: part.rings };
    };
    this.floor = load(m.floor);
    this.houses = load(m.houses);
    // Outlines: quads for the still picture, in the same layout as the other lines; plain lines in motion.
    const quads = new Float32Array(m.lines.length / 6 * 11);
    for (let i = 0; i * 6 < m.lines.length; i++) { quads.set(m.lines.subarray(i * 6, i * 6 + 6), i * 11); quads.set([0.2, 0.2, 0.3, 0.34, 1], i * 11 + 6); }
    this.edges = this._set([3, 3, 4, 1], 1, quads);
    this.wires = this._set([3], 0, m.lines);
    this.over = { lines: this._set([3, 3, 4, 1], 1), dots: this._set([4, 4, 2], 1) };

    // Crowns: the half that looks to the camera, finer near the terrace.
    const T = m.trees, away = (i) => Math.hypot(T[i], T[i + 1]), ids = [[], [], []];
    for (let i = 0; i < T.length; i += 8) ids[away(i) < 45 ? 0 : away(i) < 90 ? 1 : 2].push(i);
    const domes = [dome(18, 2), dome(14, 1), dome(14, 0), dome(9, 0)], db = this._keep('Buffer', gl.createBuffer()), di = this._keep('Buffer', gl.createBuffer());
    let from = 0, first = 0;
    this.domes = domes.map(({ v, i }) => { const d = { count: i.length, start: first * 2 }; for (let k = 0; k < i.length; k++) i[k] += from; from += v.length / 3; first += i.length; return d; });
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, db); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(domes.flatMap((d) => d.v)), gl.STATIC_DRAW);
    this.trees = ids.map((list, kind) => {
      list.sort((a, b) => away(a) - away(b));
      const data = new Float32Array(list.length * 8);
      list.forEach((i, k) => data.set(T.subarray(i, i + 8), k * 8));
      const a = this._keep('VertexArray', gl.createVertexArray()), c = this._keep('Buffer', gl.createBuffer());
      gl.bindVertexArray(a);
      gl.bindBuffer(gl.ARRAY_BUFFER, db);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, c); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (const i of [1, 2]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, (i - 1) * 16); gl.vertexAttribDivisor(i, 1); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, di);
      if (!kind) gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(domes.flatMap((d) => d.i)), gl.STATIC_DRAW);
      return { vao: a, kind, away: Float32Array.from(list, away) };
    });
    gl.bindVertexArray(null);
    this.empty = this._keep('VertexArray', gl.createVertexArray());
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
    if (!q.u) this._link(q);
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

  // ---- shadows ---------------------------------------------------------------------------------------

  /** Starts the worker of the shadows and waits for the first ones. */
  async _startSun(model) {
    this._free = new Map(LEVELS.flatMap((l) => l.sun).map((k) => [k, []]));
    this._silences = 0;
    if (this._failed) throw new Error(this._failed);
    await new Promise((ok, no) => {
      this._first = (error) => { this._first = null; if (error) no(new Error(error)); else ok(); };
      this._newSun(model);
    });
  }

  _newSun(model) {
    this._sunWorker?.terminate();
    const w = this._sunWorker = this._spare || new Worker(new URL('./scene3d-sun.js', import.meta.url));
    this._spare = null;
    this._asked = null;
    w.onmessage = ({ data }) => { if (w === this._sunWorker) this._answer(data); };
    w.onerror = () => { if (w === this._sunWorker) this._silent(model); };
    w.postMessage({ raw: model.raw, ground: model.ground, roof: model.roof, N, n: INNER, base: model.base, s: model.s });
    this._ask(false, model);
  }

  /** No answer, or an error: one new worker, then the end. */
  _silent(model) {
    clearTimeout(this._dog);
    if (this._dead || this._failed) return;
    if (++this._silences < 2) { this._newSun(model); return; }
    this._sunWorker.terminate();
    if (this._first) this._first('worker'); else this._fail('worker');
  }

  /** Asks for the shadows of the present sun. One question at a time; after the answer the newest sun counts. */
  _ask(rest = false, model = this.model) {
    if (!this._sunWorker || this._asked || this._paused || this._away) return;
    const sun = this.sun, k = LEVELS[this.level].sun[rest ? 1 : 0], buffers = this._free.get(k).pop();
    this._asked = { rest, sun, version: this._version };
    this._sunWorker.postMessage({ id: this._version, k, az: sun.az, el: sun.el, buffers }, buffers || []);
    // After a hang of the page the answer may lie in the queue behind this timer: look a second time.
    clearTimeout(this._dog);
    this._dog = setTimeout(() => { this._dog = setTimeout(() => this._silent(model), 300); }, SILENT);
  }

  _answer(d) {
    clearTimeout(this._dog);
    const { rest, sun, version } = this._asked;
    this._asked = null;
    this._silences = 0;
    if (this._dead || this._failed) return;
    const newest = version === this._version;
    if (!rest || newest) {
      if (this._result) this._free.get(this._result.k).push([this._result.tops, this._result.light]);
      this._result = Object.assign(d, { sun, version });
    }
    if (this._first) { this._first(); return; }
    if (!newest) this._ask();
    if (!rest) this._dirty();
    else if (newest) { this._pass = Math.min(this._pass, 1); this._schedule(); }     // the mean starts again
  }

  /** Shadows from the worker to the GPU. In motion three sets of textures take turns: two pictures may be on their
   *  way, so the third set is free. At rest nothing is on its way. */
  _put(d) {
    const gl = this.gl, size = INNER * d.k, all = this.shadow ||= {}, set = all[d.k] ||= [];
    const t = set.length < (d.k > 1 ? 1 : 3) ? {
      size, k: d.k, tops: this._texture(gl.RGBA8, size, size), light: this._texture(gl.RGBA8, size, size, 0, 0, null, gl.LINEAR),
    } : set.shift();
    set.push(t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const n of ['tops', 'light']) {
      gl.bindTexture(gl.TEXTURE_2D, t[n]);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(d[n]));
    }
    t.version = d.version;
    this.baked = t;
    this.lit = d.sun;                       // sun, ray and light of the picture belong to these shadows
    this._ray = null;
    this._free.get(d.k).push([d.tops, d.light]);
    if (this._result === d) this._result = null;
  }

  _fail(message) {
    if (this._dead || this._failed) return;
    this._failed = message;
    cancelAnimationFrame(this._raf);
    clearTimeout(this._look); clearTimeout(this._dog);
    this._first?.(message);               // openScene waits for the first shadows
    for (const f of this._errors) f(message);
  }

  // ---- drawing ---------------------------------------------------------------------------------------

  _dirty() {
    this._pass = 0;
    this._schedule();
  }

  /** Pass 0 = the picture in motion. The passes after it refine the picture; they wait until there is no input
   *  for a moment and no finger on the screen, and each one waits until the GPU has finished the one before. */
  _schedule() {
    if (this._raf || this._dead || this._failed || this._paused || this._away) return;
    clearTimeout(this._rest);
    this._raf = requestAnimationFrame((time) => {
      this._raf = 0;
      if (this._dead || this._failed || !this.W) return;
      const now = performance.now(), dt = this._last ? time - this._last : 0;
      this._last = time;
      this._finished();
      if (this._failed) return;
      if (!this.stats.frames && this._asked) { this._schedule(); return; }                        // the first picture has the right sun
      this._advance(now, dt);
      if (this._fences.length > (this._pass ? 0 : 1)) { if (!this._pass) this._busy = true; this._schedule(); return; }     // the GPU is busy
      const held = this._down.size && now - this._held < 3000;
      if (this._pass && (held || now - this._input < CALM)) { this._drawn = 0; this._schedule(); return; }
      const have = this._result || this.baked;
      if (this._pass && this._pass <= this._passes() && (have.version !== this._version || have.k < LEVELS[this.level].sun[1])) {
        this._drawn = this._last = 0;
        this._ask(true);
        return;                                            // the answer goes on
      }
      if (!this._pass) {
        if (!this._motion) this._begin();
        if (this._drawn) { const ms = time - this._drawn; this._time(this._real(ms), this._bound(ms)); }   // the picture before was one in motion too
        if (this._failed) return;
      }
      this._drawn = this._pass ? 0 : time;
      if (this._pass) this.radius = Math.max(this.radius, this.o.radius * 0.9);
      this._motion = !this._pass;
      this._busy = false;
      this._draw(now);
      if (this._failed) return;
      this._fence(now);
      this._pass++;
      if (this._flight || this._pass <= this._passes()) this._schedule();
      else {
        this.stats.still = true;
        this._last = 0;
        this._rest = setTimeout(() => this._drop(), REST);
      }
    });
  }

  _passes() { return Math.min(this.passes, this._most, this.level === LEVELS.length - 1 ? 6 : 99); }

  _fence(now) {
    const gl = this.gl, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (sync) this._fences.push({ sync, now, pass: this._pass });
    this._hung = this._done = 0;
    this._looked = performance.now();     // time inside of the GL calls counts as time of the GPU
    this._watch();
  }

  /** Looks at the fences also between the frames: a GPU that is busy can hold back the frames of the page, but not
   *  its timers. When the timers stop too, the page hangs, and the GPU has no part in it. */
  _watch() {
    clearTimeout(this._look);
    if (this._fences.length) this._look = setTimeout(() => { if (this._dead || this._failed) return; this._finished(); this._watch(); }, 12);
  }

  /** Which pictures has the GPU finished? Never waits. */
  _finished() {
    const gl = this.gl, now = performance.now(), gap = now - (this._looked || now);
    if (!this._fences.length) return;
    this._looked = now;
    // A page that hangs with nearly every picture does so because of the GPU: only three times in a row are excused.
    if (gap > LATE && !document.hidden) this._hangs++;
    if (gap > 60 && this._hangs < 4) { this._hung += gap; for (const f of this._fences) f.now += gap; }
    while (this._fences.length) {
      const f = this._fences[0], state = gl.clientWaitSync(f.sync, 0, 0);
      if (state === gl.WAIT_FAILED) { this._forget(); return; }
      if (state === gl.TIMEOUT_EXPIRED) { f.seen = now; if (now - f.now > 8000 && !document.hidden) this._fail('too slow'); return; }
      gl.deleteSync(f.sync);
      this._fences.shift();
      this._done = now;
      const ms = this.stats.gpu = Math.max(0, Math.round((f.seen || f.now) - f.now));
      if (f.pass) this._refined(ms);
      else { this._gpu.push(ms); if (this._gpu.length > 12) this._gpu.shift(); }
    }
  }

  /** Is the GPU the reason for this time between two pictures? If the page, the worker of the shadows or the rhythm of
   *  the display is, a lower level does not help. */
  _bound(ms) {
    const f = this._fences[0];
    return this._busy || Math.max(this._gpu.at(-1) || 0, f ? (f.seen || f.now) - f.now : 0) > ms * 0.6;
  }

  /** The part of a long time between two frames in which the GPU was busy. */
  _real(dt) {
    if (dt <= LATE) return dt;
    return Math.max(0, (this._done ? Math.min(dt, this._done - (this._last - dt)) : dt) - this._hung);
  }

  /** Refining far too slow, twice in a row: one pass only; if this one stalls, none. The first pass of all does not count. */
  _refined(ms) {
    if (!this._refinedOnce) { this._refinedOnce = true; return; }
    this._lazy = ms > 250 ? (this._lazy || 0) + 1 : 0;
    if (this._lazy < 2) return;
    this._most = this._most > 1 ? 1 : ms > STUCK ? 0 : 1;
    this._lazy = 0;
  }

  /** A picture in motion that takes far too long: two of them within a short time end the scene. The first ones have a limit of their own. */
  _stall(ms) {
    const now = performance.now();
    if (ms <= (this.stats.frames < 4 ? 4000 : STUCK) || document.hidden) {
      if (ms < LATE && ++this._good > 60) this._stuck = this._hangs = 0;
      return;
    }
    if (now - (this._stuckAt || 0) > 10000 + ms) this._stuck = 0;
    this._stuckAt = now;
    this._good = 0;
    if (++this._stuck > 1) this._fail('too slow');
  }

  /** The flight of the camera, and the haze that comes nearer or goes back. */
  _advance(now, dt) {
    const f = this._flight, goal = this.o.radius * LEVELS[this.level].radius;
    if (f) {
      if (!f.t0) {
        f.asked ||= now;
        if (dt && dt < SLOW) f.good++;
        if (f.good > 2 || now - f.asked > 600) f.t0 = now;
      }
      const t = f.t0 ? clamp((now - f.t0) / f.ms, 0, 1) : 0, e = 1 - (1 - t) ** 3;
      for (const k of Object.keys(f.to)) this.view[k] = mix(f.from[k], f.to[k], e);
      this._pass = 0;
      if (t === 1) this._flight = null;
    }
    // A smaller radius only counts in motion.
    const step = Math.min(dt, 60) * 0.06;
    if (this.radius < goal) { this.radius = Math.min(goal, this.radius + step); this._pass = 0; }
    else if (!this._pass) this.radius = Math.max(goal, this.radius - step);
  }

  /** A motion begins. After two seconds of smooth frames that keep the rhythm of the display, try one level more. */
  _begin() {
    this._skip = Math.max(this._skip, 2);
    this._slow = [];
    if (this.lock || this.level <= this._best || this._calm < 2000 || this._times.length < 20 || middle(this._times) > this._tick * 1.25) return;
    this._step(this.level - 1);
    this._tried = true;
  }

  _step(level, ms = middle(this._times) || 0) {
    this.stats.steps.push([level, Math.round(ms)]);
    this._setLevel(level);
  }

  /** The time from frame to frame decides, never a question to the GPU: that would stop it. */
  _time(dt, gpu = true) {
    this._stall(dt);
    if (this._failed) return;
    if (this._skip > 0) { this._skip--; return; }
    if (dt > LATE && !this.lock) {
      // Far too slow, twice in a row: to the last level at once; if it is the same there, end.
      this._late++;
      if (this.level < LEVELS.length - 1) {
        if (this._late > 1) { this._late = 0; this._step(LEVELS.length - 1, dt); }
      } else if (this._late > 2) this._fail('too slow');
      return;
    }
    this._late = 0;
    const list = this._times, last = LEVELS.length - 1;
    list.push(dt);
    if (list.length > 40) list.shift();
    if (list.length >= 8) this._tick = Math.min(this._tick, middle(list.slice(-8)));
    // Late because of the GPU: 1, much too late 2; the last 15 pictures of this motion count.
    this._slow.push(dt > SLOW && gpu ? (dt > 60 ? 2 : 1) : 0);
    if (this._slow.length > 15) this._slow.shift();
    this._calm = this._slow.at(-1) ? 0 : this._calm + dt;
    if (this.lock) return;
    if (this._cap) {
      // The browser, not the picture, sets the pace (a phone that saves power): only react when it gets worse.
      if (list.length >= 8 && middle(list.slice(-8)) > this._cap * 1.3) this._cap = 0;
      else return;
    }
    if (this.level === last && list.length >= 12 && middle(list.slice(-12)) > CRAWL && gpu) { this._fail('too slow'); return; }
    if (this._slow.reduce((x, y) => x + y, 0) < 8) { if (list.length > 20) this._trial = null; return; }
    if (this.level < last) {
      this._trial ||= { level: this.level, ms: middle(list.slice(-8)) };
      if (this._tried) this._best = this.level + 1;         // one level more was too much
      this._tried = false;
      this._step(this.level + 1);
    } else if (this._trial && list.length >= 12) {
      const { level, ms } = this._trial, m = middle(list);
      this._trial = null;
      // The fastest level brought nothing: so the best one can stay.
      if (m > ms * 0.9 && m < CAP) { this._step(level); this._cap = m; }
    }
  }

  _draw(now) {
    const gl = this.gl;
    const k = this._pass;
    this.stats.frames++;
    this.stats.still = false;
    this._targets();
    if (this._failed) return;
    if (this._result) this._put(this._result);
    if (!this._ray) this._makeRay();

    const share = k ? LEVELS[this.level].still : LEVELS[this.level].move;
    const w = this.fw = Math.max(1, Math.round(this.W * share)), h = this.fh = Math.max(1, Math.round(this.H * share));
    const jitter = k ? [(halton(k, 2) - 0.5) * 2 / w, (halton(k, 3) - 0.5) * 2 / h] : [0, 0];
    const cam = this._matrix(this.view, jitter);
    this._scene(cam, k);

    if (k) this._add(k);
    this._show(k);
    if (!k) this._placeLabels(cam);
  }

  /** One more picture for the mean. Always with blending, so that it is one state for the GPU. */
  _add(k) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sum.fbo);
    if (k === 1) { gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]); gl.clear(gl.COLOR_BUFFER_BIT); }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
    gl.blendColor(0, 0, 0, 1 / k);
    this._copy(this.frame.tex, 0, this.fw, this.fh);
    gl.disable(gl.BLEND);
  }

  _show(k) {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    // The first sharpened picture comes with the third pass: before, the plain frame with soft edges is better.
    if (k > 2) this._copy(this.sum.tex, 0, this.W, this.H);
    else this._copy(this.frame.tex, k || !LEVELS[this.level].fast ? 1 : 0, this.W, this.H);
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
    const { el, state } = this.lit, night = 1 - smooth(-5, 3, el), low = (1 - smooth(4, 22, el)) * (1 - night);
    const pick = (day, gold, dark) => mix3(mix3(rgb(day), rgb(gold), low), rgb(dark), night);
    return {
      top: pick('#a9c8ec', '#8fa6d4', '#101b45'), horizon: pick('#eef1ee', '#fbd9ac', '#35427c'), haze: pick('#efe9dc', '#f3dcc0', '#2b3768'),
      sun: pick('#fff3d6', '#ffd49a', '#5a6aa8'), shade: pick('#a4accb', '#a2a5c6', '#4a5a96'), strength: smooth(-0.5, 1.5, el) * (state === 'night' ? 0 : 1),
    };
  }

  /** only: one program alone, to warm it up. */
  _scene(cam, k, only) {
    const hidden = only ? 0 : this._hidden(cam.eye), open = hidden > 0.002, q = LEVELS[this.level], want = (name) => !only || only === name;
    const gl = this.gl, L = this._light(), m = this.model, { az, el, state } = this.lit, sun = dirOf(az, Math.max(el, 1));
    // A GPU that works in tiles would load the old picture; clearing tells it not to.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame.fbo);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    gl.viewport(0, 0, this.fw, this.fh);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.clearColor(...L.haze, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.depthFunc(gl.LEQUAL);
    let u;
    const surface = (p) => {
      u = this._use(p, { u_shadow: this.baked.tops, u_ao: this.tex.air, u_height: this.tex.height, u_light: this.baked.light });
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform3f(u.u_sun, ...sun);
      gl.uniform3f(u.u_sunColor, ...L.sun); gl.uniform3f(u.u_shadeColor, ...L.shade); gl.uniform3f(u.u_haze, ...L.haze);
      gl.uniform1f(u.u_strength, L.strength);
      gl.uniform4f(u.u_place, m.fx - (N - INNER) / 2, m.fy - (N - INNER) / 2, 1 / m.s, this.baked.k);
      gl.uniform3f(u.u_eye, ...cam.eye); gl.uniform3f(u.u_center, this.center[0], this.center[1], this.center[2]);
      gl.uniform1f(u.u_radius, this.radius);
      gl.uniform1f(u.u_pass, k);
      gl.uniform1i(u.u_fast, k ? 0 : q.fast);
      gl.uniform1f(u.u_base, m.base);
      gl.uniform1f(u.u_open, hidden);
      if (u.u_bare) gl.uniform1f(u.u_bare, this.o.bare ? 1 : 0);
    };
    const mesh = ({ chunks, rings }) => {
      const end = rings[Math.min(31, Math.floor(this.radius / 10))];
      for (const { vao, start, count } of chunks) {
        if (start >= end) break;
        gl.bindVertexArray(vao);
        gl.drawElements(gl.TRIANGLES, Math.min(count, end - start), gl.UNSIGNED_SHORT, start * 2);
      }
    };
    const house = only || (open ? 'house-cut' : 'house'), tree = only || (open || this.o.bare ? 'tree-cut' : 'tree');
    if (/^house/.test(house)) { surface(this.prog[house]); mesh(this.houses); }
    if (/^tree/.test(tree)) {
      surface(this.prog[tree]);
      for (const t of this.trees) {
        let n = t.away.length;
        while (n && t.away[n - 1] > this.radius + 5) n--;
        if (!n) continue;
        const d = this.domes[Math.min(3, t.kind + (k ? 0 : q.trees))];
        gl.bindVertexArray(t.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, d.count, gl.UNSIGNED_SHORT, d.start, n);
      }
    }
    if (want('ground')) { surface(this.prog.ground); mesh(this.floor); }
    gl.disable(gl.CULL_FACE);

    // The sky behind everything.
    gl.depthMask(false);
    if (want('sky')) {
      u = this._use(this.prog.sky);
      const f = Math.tan(this._fov() / 2 * RAD), a = this.w / this.h;
      gl.uniform3f(u.u_x, ...cam.x.map((v) => v * f * a)); gl.uniform3f(u.u_y, ...cam.y.map((v) => v * f)); gl.uniform3f(u.u_z, ...cam.z);
      gl.uniform3f(u.u_top, ...L.top); gl.uniform3f(u.u_horizon, ...L.horizon); gl.uniform3f(u.u_haze, ...L.haze);
      gl.bindVertexArray(this.empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // Lines and marks lie over the scene; what is behind a house shines through a little.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const px = this.ratio * this.fw / this.W, { lines, dots } = this.over;
    const line = (pull, radius) => {
      u = this._use(this.prog.line);
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform2f(u.u_screen, this.fw, this.fh);
      gl.uniform1f(u.u_px, px);
      gl.uniform1f(u.u_near, pull);
      gl.uniform1f(u.u_open, hidden);
      gl.uniform4f(u.u_cut, this.center[0], this.center[1], this.center[2], radius);
      gl.uniform3f(u.u_eye, ...cam.eye);
      gl.uniform1f(u.u_alpha, 1);
    };
    if (this.edges.count && !only && (k || q.edges) || only === 'wire') {
      if (k) {
        line(0.35, this.radius);
        gl.bindVertexArray(this.edges.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.edges.count);
      } else {
        u = this._use(this.prog.wire);
        gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
        gl.uniform1f(u.u_alpha, 0.34 * clamp(px, 1, 2));
        gl.uniform1f(u.u_open, hidden);
        gl.uniform4f(u.u_cut, this.center[0], this.center[1], this.center[2], this.radius);
        gl.uniform3f(u.u_eye, ...cam.eye);
        gl.bindVertexArray(this.wires.vao);
        gl.drawArrays(gl.LINES, 0, this.wires.count);
      }
    }
    for (const [test, alpha] of [[gl.GREATER, 0.42], [gl.LEQUAL, 1]]) {
      gl.depthFunc(test);
      if (lines.count && want('line')) {
        line(0, 0);
        gl.uniform1f(u.u_alpha, alpha);
        gl.bindVertexArray(lines.vao);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, lines.count);
      }
      if (!want('dot')) continue;
      u = this._use(this.prog.dot);
      gl.uniformMatrix4fv(u.u_mvp, false, cam.mvp);
      gl.uniform2f(u.u_screen, this.fw, this.fh);
      gl.uniform2f(u.u_look, px, alpha);
      gl.bindVertexArray(dots.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, dots.count);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);
  }

  _placeLabels(cam) {
    if (!this._marks) return;
    const taken = [];
    const v = project(cam.mvp, this._onArc(this.lit.az, this.lit.el));
    if (this.lit.el > 0) taken.push([(v[0] + 1) / 2 * this.w, (1 - v[1]) / 2 * this.h]);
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

/** The half of a ball that looks to the camera (+z): a corner in the middle, some rings, and a rim a little behind
 *  the edge. A polygon with few corners is wider, so that it covers the same area. */
function dome(n, rings) {
  const v = [0, 0, 1], i = [], wide = Math.sqrt(2 * Math.PI / n / Math.sin(2 * Math.PI / n));
  for (let r = 0; r <= rings; r++) {
    const a = (r + 1) / (rings + 1) * 1.62, from = 1 + r * n;
    for (let k = 0; k < n; k++) {
      const w = (k + (r % 2) / 2) / n * 2 * Math.PI, q = (k + 1) % n;
      v.push(Math.sin(a) * Math.cos(w) * wide, Math.sin(a) * Math.sin(w) * wide, Math.cos(a));
      if (!r) i.push(0, from + k, from + q);
      else {
        const p = from - n;
        if (r % 2) i.push(p + k, from + k, p + q, p + q, from + k, from + q);
        else i.push(p + k, from + q, p + q, p + k, from + k, from + q);
      }
    }
  }
  return { v, i };
}

// ---- shaders ----------------------------------------------------------------------------------------

const FULL_VS = `
out vec2 v_uv;
void main() { v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0; gl_Position = vec4(v_uv * 2.0 - 1.0, 0.0, 1.0); }`;

// Shared by houses and trees.
const SURFACE = `
uniform sampler2D u_shadow, u_ao, u_light;
uniform usampler2D u_height;
uniform vec3 u_sun, u_sunColor, u_shadeColor, u_haze, u_eye, u_center;
uniform vec4 u_place;                 // terrace in cells of the model, cells per metre, shadow texels per cell
uniform float u_strength, u_radius, u_pass, u_base, u_open;
uniform int u_fast;
out vec4 o;

float noise() {
  return fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + u_pass * 0.61803);
}
vec2 cells(vec2 p) { return vec2(p.x, -p.y) * u_place.z + u_place.xy; }

// Another offset (cells) in each pass: the mean of the passes is soft.
vec2 shift(float blur) {
  if (u_pass < 0.5) return vec2(0.0);
  // A spiral over six passes: neighbours take nearly the same place, so six pictures are enough for a smooth edge.
  float n = (noise() - 0.5) * 0.12;
  float a = u_pass * 2.39996 + n * 6.2832;
  return vec2(cos(a), sin(a)) * blur * sqrt(fract((u_pass - 0.5) / 6.0 + n * 0.15) * 0.95 + 0.05);
}

// Light from the sun, 0..1, at a point (metres): x behind solids, y behind trees.
vec2 lit(vec3 p, vec2 move) {
  vec2 q = (cells(p.xy) + move) * u_place.w - 0.5;
  vec2 i = floor(q), f = q - i;
  ivec2 size = textureSize(u_shadow, 0) - 1;
  vec2 sum = vec2(0.0);
  if (u_fast > 0) {
    // One of the four cells, taken by chance: the edge becomes a fine grain and no stairs.
    float n = noise();
    ivec2 d = ivec2(step(vec2(n, fract(n * 7.31)), smoothstep(0.15, 0.85, f)));
    vec4 t = texelFetch(u_shadow, clamp(ivec2(i) + d, ivec2(0), size), 0) * 255.0;
    return smoothstep(-0.12, 0.12, p.z - vec2(t.r * 256.0 + t.g, t.b * 256.0 + t.a) / 64.0 + 20.0);
  }
  for (int k = 0; k < 4; k++) {
    ivec2 d = ivec2(k & 1, k >> 1);
    vec4 t = texelFetch(u_shadow, clamp(ivec2(i) + d, ivec2(0), size), 0) * 255.0;
    vec2 top = vec2(t.r * 256.0 + t.g, t.b * 256.0 + t.a) / 64.0 - 20.0;
    sum += smoothstep(-0.12, 0.12, p.z - top) * mix(1.0 - f.x, f.x, float(d.x)) * mix(1.0 - f.y, f.y, float(d.y));
  }
  return smoothstep(0.1, 0.9, sum);
}
vec2 lit(vec3 p, float blur) { return lit(p, shift(blur)); }

// The same for the ground (rg) and, in motion, for roofs (ba), smoothed by the GPU: one look-up, two in a refining pass.
vec4 baked(vec2 p, float blur) {
  vec2 k = u_place.w / vec2(textureSize(u_light, 0)), q = cells(p) * k, d = shift(blur) * k;
  vec4 a = smoothstep(0.1, 0.9, texture(u_light, q + d));
  return u_pass < 0.5 ? a : 0.5 * (a + smoothstep(0.1, 0.9, texture(u_light, q - d)));
}

// Houses between the eye and the terrace fade; the model ends in haze.
// Distance of a point from the line between eye and terrace (0..1 at the rim of the opening), and place along it.
vec2 around(vec3 p) {
  vec3 ab = u_center + vec3(0.0, 0.0, 1.0) - u_eye;
  float t = dot(p - u_eye, ab) / dot(ab, ab);
  return vec2(smoothstep(8.0, 15.0, length(p - u_eye - ab * t)), t);
}
void cut(vec3 p, float low) {
#ifdef CUT
  float len = distance(u_center + vec3(0.0, 0.0, 1.0), u_eye);
  vec2 a = around(p);
  float keep = max(a.x, smoothstep(1.0 - 7.0 / len, 1.0 - 3.0 / len, a.y));
  keep = mix(1.0, max(keep, 1.0 - smoothstep(1.5, 4.0, p.z - low)), u_open);
  if (noise() > max(keep, 0.1)) discard;
#endif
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

const GROUND_FS = `
in vec3 v_pos;
void main() {
  vec3 p = v_pos;
  vec2 light = baked(p.xy, 0.9).rg, air = texture(u_ao, cells(p.xy) / ${INNER}.0).rg;
  vec3 color = mix(vec3(0.945, 0.905, 0.825), vec3(0.76, 0.81, 0.60), smoothstep(0.28, 0.65, air.g));
  float ao = mix(0.62, 1.0, smoothstep(0.1, 0.75, air.r)), s = min(light.x, 1.0 - 0.72 * (1.0 - light.y)) * u_strength;
  vec3 shade = color * u_shadeColor * mix(0.86, 1.06, ao) * mix(0.84, 1.0, ao);
  color = mix(shade, color * u_sunColor * mix(0.86, 1.0, ao), s);
  if (u_open > 0.0) {
    // The floor of a house that is open: neither in the sun nor in the shade.
    uint w = texelFetch(u_height, ivec2(cells(p.xy) + shift(1.2)) + ${(N - INNER) / 2}, 0).r;
    if (w < 32768u && float(w) * 0.1 - u_base > p.z + 2.5) color = mix(color, vec3(0.895, 0.88, 0.85), (1.0 - around(p).x) * u_open);
  }
  o = vec4(finish(color, p), 1.0);
}`;

const HOUSE_FS = `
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
  cut(p, low);
  if (v_kind == 1) {
    if (u_fast > 0) light = baked(p.xy, 0.0).ba;
    else {
      // The raw roof has steps and chimneys that the model does not have: compare at its height, at two places.
      vec2 d = shift(1.5);
      light = vec2(0.0);
      for (int k = 0; k < 2; k++, d = -d) {
        uint w = texelFetch(u_height, ivec2(cells(p.xy) + d) + ${(N - INNER) / 2}, 0).r;
        light += 0.5 * lit(vec3(p.xy, max(p.z, float(w & 32767u) * 0.1 - u_base) + 0.5), d);
        if (u_pass < 0.5) { light *= 2.0; break; }
      }
    }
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
layout(location = 0) in vec3 a_ball;     // half a ball, z looks to the camera
layout(location = 1) in vec4 a_at;       // middle, radius
layout(location = 2) in vec4 a_more;     // half height, ground, random, trunk
uniform mat4 u_mvp;
uniform vec3 u_eye;
out vec3 v_pos, v_normal;
out vec2 v_tree;                         // height in the crown 0..1, random
flat out float v_low;
void main() {
  float r = a_more.z * 6.28;
  vec3 size = vec3(a_at.w, a_at.w, a_more.x), z = normalize((u_eye - a_at.xyz) / size), x = normalize(vec3(-z.y, z.x, 1e-4));
  vec3 b = x * a_ball.x + cross(z, x) * a_ball.y + z * a_ball.z;
  vec3 q = vec3(b.x * cos(r) + b.y * sin(r), b.y * cos(r) - b.x * sin(r), b.z);
  float wob = 1.0 + 0.07 * sin(q.x * 5.0 + r * 3.0) + 0.06 * sin(q.y * 6.0 + r * 5.0 + q.z * 3.0);
  v_pos = a_at.xyz + b * size * wob;
  v_normal = normalize(b / size);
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
#ifdef CUT
  if (u_bare > 0.5 && fract(noise() + 0.43) > 0.5) discard;
#endif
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
layout(location = 3) in float a_width;
uniform mat4 u_mvp;
uniform vec2 u_screen;
uniform float u_px, u_near;
uniform vec3 u_eye;
out vec4 v_color;
out vec3 v_line;                         // across (px), along (px), half width
out vec3 v_pos;
void main() {
  float width = a_width * u_px;
  vec3 fa = a_from + normalize(u_eye - a_from) * u_near, fb = a_to + normalize(u_eye - a_to) * u_near;
  vec4 a = u_mvp * vec4(fa, 1.0), b = u_mvp * vec4(fb, 1.0);
  if (a.w < 0.5 && b.w > 0.5) a = mix(b, a, (b.w - 0.5) / (b.w - a.w));
  if (b.w < 0.5 && a.w > 0.5) b = mix(a, b, (a.w - 0.5) / (a.w - b.w));
  vec2 pa = a.xy / a.w * u_screen * 0.5, pb = b.xy / b.w * u_screen * 0.5, d = pb - pa;
  float len = length(d);
  d = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float end = float(gl_VertexID & 1), side = float(gl_VertexID >> 1) * 2.0 - 1.0, half_ = width * 0.5 + 1.0;
  vec4 q = end > 0.5 ? b : a;
  vec2 off = d * (end * 2.0 - 1.0) * (u_near > 0.0 ? 0.0 : min(half_, 3.0)) + vec2(-d.y, d.x) * side * half_;
  q.xy += off / u_screen * 2.0 * q.w;
  gl_Position = q;
  v_line = vec3(side * half_, end * len, width * 0.5);
  v_color = a_color;
  v_pos = end > 0.5 ? a_to : a_from;
}`;

const LINE_FS = `
in vec4 v_color;
in vec3 v_line, v_pos;
uniform float u_alpha, u_px, u_open;
uniform vec4 u_cut;
uniform vec3 u_eye;
out vec4 o;
void main() {
  float a = abs(v_color.a) * u_alpha * clamp(v_line.z + 0.5 - abs(v_line.x), 0.0, 1.0);
  if (v_color.a < 0.0) a *= smoothstep(0.0, 0.12, 0.27 - abs(fract(v_line.y / (9.0 * u_px)) - 0.5));
  if (u_cut.w > 0.0) {
    a *= 1.0 - smoothstep(0.45, 0.8, length(v_pos.xy) / u_cut.w);
    vec3 ab = u_cut.xyz + vec3(0.0, 0.0, 1.0) - u_eye;
    float t = dot(v_pos - u_eye, ab) / dot(ab, ab);
    a *= max(1.0 - u_open, max(smoothstep(8.0, 15.0, length(v_pos - u_eye - ab * t)), smoothstep(0.96, 0.99, t)));
  }
  o = vec4(v_color.rgb, a);
}`;

// The outlines in motion: plain lines of the GPU.
const WIRE_VS = `
layout(location = 0) in vec3 a_at;
uniform mat4 u_mvp;
uniform vec3 u_eye;
out vec3 v_pos;
void main() { v_pos = a_at; gl_Position = u_mvp * vec4(a_at + normalize(u_eye - a_at) * 0.35, 1.0); }`;

const WIRE_FS = `
in vec3 v_pos;
uniform float u_alpha, u_open;
uniform vec4 u_cut;
uniform vec3 u_eye;
out vec4 o;
void main() {
  vec3 ab = u_cut.xyz + vec3(0.0, 0.0, 1.0) - u_eye;
  float t = dot(v_pos - u_eye, ab) / dot(ab, ab);
  float keep = max(1.0 - u_open, max(smoothstep(8.0, 15.0, length(v_pos - u_eye - ab * t)), smoothstep(0.96, 0.99, t)));
  o = vec4(0.2, 0.2, 0.3, u_alpha * keep * (1.0 - smoothstep(0.45, 0.8, length(v_pos.xy) / u_cut.w)));
}`;

const DOT_VS = `
layout(location = 0) in vec4 a_at;       // place, radius in m
layout(location = 1) in vec4 a_color;
layout(location = 2) in vec2 a_size;     // least radius in px, kind
uniform mat4 u_mvp;
uniform vec2 u_screen, u_look;           // pixels per css pixel, share of the alpha
out vec2 v_uv;
out float v_px;
flat out vec4 v_color;
flat out float v_kind;
void main() {
  vec4 q = u_mvp * vec4(a_at.xyz, 1.0), e = u_mvp * vec4(a_at.xyz + vec3(0.0, 0.0, a_at.w), 1.0);
  v_color = a_color * vec4(1.0, 1.0, 1.0, u_look.y);
  v_kind = a_size.y;
  v_px = max(length((e.xy / e.w - q.xy / q.w) * u_screen * 0.5), a_size.x * u_look.x) + 1.0;
  v_uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  q.xy += v_uv * v_px / u_screen * 2.0 * q.w;
  gl_Position = q;
}`;

const DOT_FS = `
in vec2 v_uv;
in float v_px;
flat in vec4 v_color;
flat in float v_kind;
out vec4 o;
void main() {
  float r = length(v_uv), e = 1.5 / v_px;
  vec3 c = v_color.rgb;
  float a;
  if (v_kind > 0.5 && v_kind < 1.5) a = pow(max(0.0, 1.0 - r), 1.6);                       // glow
  else {
    a = 1.0 - smoothstep(1.0 - e, 1.0, r);
    float ring = v_kind > 1.5 ? 0.80 : 0.66;
    c = mix(c, vec3(1.0), smoothstep(ring - e, ring, r));
  }
  o = vec4(c, a * v_color.a);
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
