// ShadowLayer: real shadows of buildings and trees on a MapLibre GL JS v5 map.
//
//   const shadows = new ShadowLayer({ tilesUrl: 'tiles/' });
//   shadows.addTo(map);                 // below the first label layer, or addTo(map, beforeId)
//   shadows.setSun(azimuth, elevation); // degrees; cheap, call it on every frame of a drag
//   shadows.setTreeStrength(0.3);       // 0..1, bare trees in winter
//   shadows.setVisible(false);
//   shadows.remove();
//
// How it works. A MapLibre custom layer, in two passes inside MapLibre's own GL context:
//  1. prerender: the height tiles lie in one "atlas" texture with wrap-around addressing
//     (tile x,y always lands in slot x mod nx, y mod ny). For each texel of a visible block
//     a fragment shader walks through the atlas towards the sun and writes (shadow of solids,
//     shadow of trees) into a shadow texture, which wraps around in the same way.
//     Cells of 8x8 texels with their maximum height let the walk skip free air.
//  2. render: the blocks of the shadow texture are drawn as map-aligned quads.
// The shadow texture belongs to the ground and not to the screen. So panning, rotating
// and pitching reuse it, only a change of the sun or a new block costs a walk, and the
// cost does not depend on devicePixelRatio.
//
// Memory. Both textures are only as large as this screen needs. A tile is decoded in fixed
// buffers in a worker, goes to the atlas and is forgotten. The browser's HTTP cache keeps the
// files. A hidden page or layer gives everything back and loads again when it is shown.

const Z = 16;                       // zoom of the finest height tiles
const TILES = 2 ** Z;               // z16 tiles across the world
const S = 512;                      // pixels per tile, on every level
const BLOCK = 256;                  // texels of a block, the unit of work: half a tile
const CELL = 8;                     // texels of one coarse cell
// What the worker delivers per tile, all Uint16: see LAYOUT there.
const HEIGHT = S * S, GROUND = (S / 4) ** 2, COARSE = (S / CELL) ** 2 * 2;
const TILE_BYTES = (HEIGHT + GROUND + COARSE) * 2;
const DENSITY = 1.52;               // most texels per CSS pixel before the next coarser level takes over
const EARTH = 40075016.686;
const SUN_DISC = 0.0093;            // apparent diameter of the sun, rad
const RAD = Math.PI / 180;

const DEFAULTS = {
  id: 'sun-shadows',
  tilesUrl: 'tiles/',               // folder with meta.json and {z}/{x}/{y}.png
  color: [44, 48, 118],             // sRGB, cool blue-violet
  opacity: 0.4,                     // of a full shadow
  duskOpacity: null,                // of the uniform dusk; null = same as opacity
  treeStrength: 0.75,               // shade of a tree compared with a building
  receiverHeight: 0,                // metres above ground (or roof) at which the light is tested
  maxDistance: 700,                 // metres; longer shadows fade out here
  fadeZoom: [13.4, 14.2],           // invisible below the first, full above the second
  edgeFade: 60,                     // metres, soft end where no height tiles exist
  dragTexels: 300000,               // above this the shadows are computed at half resolution during a drag
  refineDelay: 140,                 // ms without setSun() until full resolution returns
  cacheTiles: null,                 // decoded tiles kept beside the atlas, 0.6 MB each; null = by screen size
  hiddenDelay: 2000,                // ms until a hidden page or layer gives its memory back
};

const mod = (a, n) => ((a % n) + n) % n;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export class ShadowLayer {
  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.id = this.options.id;
    const base = typeof document === 'undefined' ? undefined : document.baseURI;
    this._base = new URL(this.options.tilesUrl.replace(/\/?$/, '/'), base).href;
    this._azimuth = 180;
    this._elevation = 45;
    this._sunVersion = 1;
    this._lastSun = -1e9;
    this._visible = true;
    this._treeStrength = clamp(this.options.treeStrength, 0, 1);
    this._map = null;
    this._gl = null;                // WebGL objects while the layer is on a map
    this._tiles = new Map();        // "lod/x/y" -> {status, buffer, used, retryAt, tries}, only until it is in the atlas
    this._free = [];                // buffers for the next tiles
    this._extents = new Map();      // "lod/x/y" -> box with data inside the tile, see the worker
    this._inFlight = 0;
    this._queue = [];
    this._jobs = new Map();
    this._jobId = 0;
    this._frame = 0;
    this.stats = { blocks: 0, uploads: 0, draft: false, lod: 0, ready: false, tilesLoaded: 0, tilesFailed: 0, gpuMB: 0 };
    this._onStyle = () => this._attach();
    this._onVisibility = () => {
      this._sleepLater();
      if (!document.hidden) this._repaint();
    };
  }

  // ---- public API -------------------------------------------------------------------

  addTo(map, beforeId) {
    if (this._map) this.remove();
    this._map = map;
    this._beforeId = beforeId;
    this._loadMeta();
    document.addEventListener('visibilitychange', this._onVisibility);
    this._onOnline ||= () => this._online();
    addEventListener('online', this._onOnline);
    // style.load also comes after setStyle() and after a restored WebGL context;
    // MapLibre drops custom layers in both cases, so the layer adds itself again.
    map.on('style.load', this._onStyle);
    this._attach();
    return this;
  }

  setSun(azimuth, elevation) {
    if (!Number.isFinite(azimuth) || !Number.isFinite(elevation)) return this;
    azimuth = mod(azimuth, 360);
    if (azimuth === this._azimuth && elevation === this._elevation) return this;
    this._azimuth = azimuth;
    this._elevation = elevation;
    this._sunVersion++;
    this._lastSun = performance.now();
    this._repaint();
    return this;
  }

  setVisible(visible) {
    visible = !!visible;
    if (visible === this._visible) return this;   // the app may call this in every frame
    this._visible = visible;
    this._sleepLater();
    this._repaint(true);
    return this;
  }

  setTreeStrength(strength) {
    strength = clamp(+strength || 0, 0, 1);
    if (strength === this._treeStrength) return this;
    this._treeStrength = strength;
    this._repaint();
    return this;
  }

  /** Change color, opacity, duskOpacity, maxDistance, receiverHeight … while running. */
  setOptions(options) {
    Object.assign(this.options, options);
    if (options.treeStrength !== undefined) this.setTreeStrength(options.treeStrength);
    this._sunVersion++;
    this._repaint();
    return this;
  }

  remove() {
    const map = this._map;
    this._map = null;
    clearTimeout(this._refineTimer);
    clearTimeout(this._retryTimer);
    clearTimeout(this._sleepTimer);
    document.removeEventListener('visibilitychange', this._onVisibility);
    removeEventListener('online', this._onOnline);
    if (map) {
      map.off('style.load', this._onStyle);
      if (map.style && map.getLayer(this.id)) map.removeLayer(this.id); // calls onRemove
    }
    this._sleep();
    return this;
  }

  /** Gives all memory back. The next frame that shows shadows starts again. */
  _sleep() {
    this._releaseGl();
    this._stopWorkers();
    this._tiles.clear();
    this._free = [];
  }

  _sleepLater() {
    clearTimeout(this._sleepTimer);
    if (document.hidden || !this._visible) this._sleepTimer = setTimeout(() => this._sleep(), this.options.hiddenDelay);
  }

  // ---- attach to the map -----------------------------------------------------------

  _attach() {
    const map = this._map;
    if (!map || !map.style || map.getLayer(this.id)) return;
    let before = this._beforeId;
    try {
      if (!before || !map.getLayer(before)) {
        const label = map.getStyle().layers.find((l) => l.type === 'symbol');
        before = label && label.id;
      }
      map.addLayer({
        id: this.id,
        type: 'custom',
        renderingMode: '2d',
        onAdd: () => {},
        onRemove: () => this._releaseGl(),
        prerender: (gl) => this._prerender(gl),
        render: (gl, args) => this._render(gl, args),
      }, before);
    } catch (err) {
      // Style not loaded yet: style.load comes later and calls _attach again.
      if (map.isStyleLoaded()) console.error('ShadowLayer:', err);
    }
  }

  /** A hidden layer does not need a new picture of the map; showing it paints with the latest values. */
  _repaint(always = false) {
    if ((this._visible || always) && this._map && this._map.style) this._map.triggerRepaint();
  }

  // ---- tiles -----------------------------------------------------------------------

  async _loadMeta() {
    if (this._meta) return;
    try {
      const res = await fetch(`${this._base}meta.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const meta = await res.json();
      if (meta.z !== Z || meta.size !== S) throw new Error(`expected z${Z} tiles of ${S} px`);
      const { xmin, xmax, ymin, ymax, tiles } = meta;
      const levels = meta.levels || { [Z]: { xmin, xmax, ymin, ymax, tiles } };
      this._levels = [];            // by lod: lod l = tiles of zoom 16 - l
      for (let l = 0; levels[Z - l]; l++) this._levels[l] = { ...levels[Z - l], exists: new Set(levels[Z - l].tiles) };
      this._minHeight = Number.isFinite(meta.minHeight) ? meta.minHeight : 0;
      this._maxHeight = Number.isFinite(meta.maxHeight) ? meta.maxHeight : 400;
      if (meta.cells) {
        const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const { perTile, width, height } = meta.cells;
        this._cells = { perTile, width, height, x0: xmin * perTile, y0: ymin * perTile, max: bytes(meta.cells.max), min: bytes(meta.cells.min) };
      }
      this._meta = meta;
      this._repaint();
    } catch (err) {
      if (!this._map) return;
      // A lost connection must not mean "no shadows until the page is loaded again": 5 s, 10 s … 5 min.
      this._metaTries = (this._metaTries || 0) + 1;
      console.warn('ShadowLayer: cannot read meta.json, will try again:', err);
      clearTimeout(this._metaTimer);
      this._metaTimer = setTimeout(() => this._loadMeta(), Math.min(300000, 2500 * 2 ** this._metaTries));
    }
  }

  _smallScreen() {
    const { clientWidth: w, clientHeight: h } = this._map.getCanvas();
    return w * h < 1.6e6;           // phones and tablets, in CSS pixels
  }

  _startWorkers() {
    if (this._workers) return;
    const url = new URL('./shadow-worker.js', import.meta.url);
    this._workers = Array.from({ length: this._smallScreen() ? 1 : 2 }, () => {
      const w = new Worker(url);
      w.onmessage = (e) => this._onTile(e.data);
      w.onerror = (e) => this._workerFailed(w, e);
      return w;
    });
  }

  /** The script of the worker did not load (no connection), or it crashed: its tiles come later with a new worker. */
  _workerFailed(w, e) {
    if (!this._workers || !this._workers.includes(w)) return;
    console.warn('ShadowLayer: worker failed, will try again:', e.message || 'not loaded');
    const lost = [...this._jobs.values()].map((job) => this._tiles.get(job.key)).filter((tile) => tile && tile.status === 'loading');
    this._stopWorkers();
    for (const tile of lost) this._fail(tile, false);
    this._repaint();
  }

  /** 2 s, 4 s … 60 s until the next try; only a tile that does not exist is given up. */
  _fail(tile, missing) {
    tile.tries++;
    this.stats.tilesFailed++;
    tile.status = 'failed';
    tile.retryAt = missing ? Infinity : performance.now() + Math.min(60000, 1000 * 2 ** tile.tries);
    this._planRetry();
  }

  _planRetry() {
    clearTimeout(this._retryTimer);
    let next = Infinity;
    for (const tile of this._tiles.values()) if (tile.status === 'failed') next = Math.min(next, tile.retryAt);
    if (next < Infinity) this._retryTimer = setTimeout(() => { this._repaint(); this._retryTimer = setTimeout(() => this._planRetry(), 1000); }, Math.max(0, next - performance.now()) + 50);
  }

  /** The connection is back: do not wait for the pauses. */
  _online() {
    for (const tile of this._tiles.values()) if (tile.status === 'failed' && tile.retryAt < Infinity) { tile.tries = 0; tile.retryAt = 0; }
    if (!this._meta) { clearTimeout(this._metaTimer); this._metaTries = 0; this._loadMeta(); }
    this._repaint();
  }

  _stopWorkers() {
    clearTimeout(this._idleTimer);
    for (const w of this._workers || []) w.terminate();
    this._workers = null;
    this._jobs.clear();
    this._queue = [];
    this._inFlight = 0;
  }

  _onTile(msg) {
    const job = this._jobs.get(msg.id);
    if (!job) return;
    this._jobs.delete(msg.id);
    this._inFlight--;
    const tile = this._tiles.get(job.key);
    if (msg.ok) {
      tile.status = 'ready';
      tile.buffer = msg.buffer;
      this._extents.set(job.key, msg.extent);
      this.stats.tilesLoaded++;
    } else {
      this._recycle(msg.buffer);
      this._fail(tile, msg.missing);
      if (msg.missing) console.warn(`ShadowLayer: tile ${job.key} not available: ${msg.error}`);
    }
    this._pump();
    this._repaint();
  }

  _recycle(buffer) {
    if (buffer && this._free.length < 4) this._free.push(buffer);
  }

  /** Returns the entry of a tile that is not in the atlas; puts it into this._queue if it must load. */
  _want(lod, x, y) {
    const key = `${lod}/${x}/${y}`;
    let tile = this._tiles.get(key);
    if (!tile) this._tiles.set(key, tile = { status: 'new', buffer: null, tries: 0, retryAt: 0 });
    tile.used = this._frame;
    if (tile.status === 'new' || (tile.status === 'failed' && tile.retryAt < performance.now())) {
      this._queue.push({ key, lod, x, y, tile });
    }
    return tile;
  }

  _pump() {
    if (this._queue.length) this._startWorkers();
    while (this._workers && this._inFlight < 5 && this._queue.length) {
      const { key, lod, x, y, tile } = this._queue.shift();
      if (tile.status === 'loading' || tile.status === 'ready' || this._tiles.get(key) !== tile) continue;
      tile.status = 'loading';
      this._inFlight++;
      const id = ++this._jobId;
      this._jobs.set(id, { key });
      const buffer = this._free.pop();
      this._workers[id % this._workers.length].postMessage(
        { id, url: `${this._base}${Z - lod}/${x}/${y}.png`, buffer }, buffer ? [buffer] : [],
      );
    }
    // An idle worker keeps its heap: end it, a new one starts within milliseconds.
    clearTimeout(this._idleTimer);
    if (this._workers && !this._inFlight && !this._queue.length) this._idleTimer = setTimeout(() => this._stopWorkers(), 5000);
  }

  /** Forgets decoded tiles that are in the atlas or no longer wanted, the longest unused first. */
  _evict() {
    const keep = this.options.cacheTiles ?? (this._smallScreen() ? 2 : 16);
    if (this._tiles.size <= keep) return;
    const old = [...this._tiles].filter(([, t]) => t.used < this._frame && (t.status === 'ready' || t.status === 'new'))
      .sort((a, b) => a[1].used - b[1].used);
    let ready = old.filter(([, t]) => t.buffer).length;
    for (const [key, t] of old) {
      if (t.buffer && ready-- <= keep) continue;
      this._tiles.delete(key);
      this._recycle(t.buffer);
    }
  }

  // ---- WebGL objects ---------------------------------------------------------------

  _createGl(gl) {
    if (!gl.texStorage2D) {
      if (!this._warned) console.warn('ShadowLayer needs WebGL2, no shadows');
      this._warned = true;
      return;
    }
    const s = this._gl = {
      gl,
      walk: program(gl, WALK_VS, WALK_FS),
      draw: program(gl, DRAW_VS, DRAW_FS),
      dusk: program(gl, DUSK_VS, DUSK_FS),
      vao: gl.createVertexArray(),
      drawVao: gl.createVertexArray(),
      empty: gl.createVertexArray(),
      buffer: gl.createBuffer(),
      instances: new Float32Array(8 * 256),   // 16 x 16 blocks fill the largest target
      dims: null,
    };
    gl.bindVertexArray(s.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, s.instances.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.bindVertexArray(s.drawVao);
    for (const i of [0, 1]) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16 * i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  /** Textures for this size of the map: atlas nx * ny tiles, shadow target bx * by blocks. */
  _allocate(gl, tileMeters) {
    const s = this._gl;
    const { clientWidth, clientHeight } = this._map.getCanvas();
    const vx = clientWidth * DENSITY / S, vy = clientHeight * DENSITY / S;   // screen in tiles
    const m = this.options.maxDistance / tileMeters;                         // longest shadow
    const d = {
      // A low sun stands near east or west, so the margin to the south can be smaller.
      nx: clamp(Math.ceil(vx + m) + 1, 3, 8), ny: clamp(Math.ceil(vy + 0.75 * m) + 1, 3, 8),
    };
    d.bx = Math.min(Math.ceil(vx * 2) + 1, 2 * d.nx - 1);
    d.by = Math.min(Math.ceil(vy * 2) + 1, 2 * d.ny - 1);
    const h = s.dims;
    if (h && d.nx <= h.nx && d.ny <= h.ny && d.bx <= h.bx && d.by <= h.by && d.nx * d.ny > 0.6 * h.nx * h.ny) return;
    this._releaseTextures();
    const texture = (format, w, hh, filter) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, hh);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      return t;
    };
    const target = (sub) => {
      const w = d.bx * BLOCK / sub, hh = d.by * BLOCK / sub;
      const tex = texture(gl.RG8, w, hh, gl.LINEAR);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { sub, tex, fbo, w, h: hh, lod: -1, blocks: new Map() };
    };
    gl.activeTexture(gl.TEXTURE0);
    Object.assign(s, {
      dims: d,
      height: texture(gl.R16UI, d.nx * S, d.ny * S, gl.NEAREST),               // packed height, as in the tiles
      ground: texture(gl.R16UI, d.nx * S / 4, d.ny * S / 4, gl.NEAREST),       // terrain below roofs and trees
      coarse: texture(gl.RG16UI, d.nx * S / CELL, d.ny * S / CELL, gl.NEAREST),
      fine: target(1),
      draft: target(2),
      lod: -1,
      slots: new Map(),             // "sx/sy" -> "x/y" of the tile in the atlas
      hold: null,                   // old target that stays visible while a new lod loads
      shown: null,
      released: null,
    });
    this.stats.gpuMB = +((d.nx * d.ny * TILE_BYTES + d.bx * d.by * BLOCK * BLOCK * 2.5) / 1e6).toFixed(1);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _releaseTextures() {
    const s = this._gl;
    if (!s || !s.dims) return;
    const { gl } = s;
    for (const t of [s.height, s.ground, s.coarse, s.fine.tex, s.draft.tex]) gl.deleteTexture(t);
    for (const t of [s.fine, s.draft]) gl.deleteFramebuffer(t.fbo);
    s.dims = s.shown = s.hold = null;
  }

  _releaseGl() {
    const s = this._gl;
    if (s && !s.gl.isContextLost()) {
      const { gl } = s;
      this._releaseTextures();
      for (const p of [s.walk, s.draw, s.dusk]) gl.deleteProgram(p.program);
      for (const v of [s.vao, s.drawVao, s.empty]) gl.deleteVertexArray(v);
      gl.deleteBuffer(s.buffer);
    }
    this._gl = null;
    this.stats.gpuMB = 0;
  }

  // ---- view ------------------------------------------------------------------------

  /** Visible ground as a convex polygon in tile units (z16), limited around the centre. */
  _view() {
    const map = this._map;
    const canvas = map.getCanvas();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const pitch = map.getPitch() * RAD;
    let top = 0;
    if (pitch > 0.3) {
      // Stay well below the horizon.
      const fov = (map.getVerticalFieldOfView ? map.getVerticalFieldOfView() : 36.87) * RAD;
      const horizon = h / 2 / Math.tan(fov / 2) / Math.tan(pitch);
      top = Math.max(0, map.project(map.getCenter()).y - 0.8 * horizon);
    }
    const poly = [[0, top], [w, top], [w, h], [0, h]].map((p) => {
      const { lng, lat } = map.unproject(p);
      return toTile(lng, lat);
    });
    const c = map.getCenter();
    return { poly, center: toTile(c.lng, c.lat), lat: c.lat, zoom: map.getZoom() };
  }

  /** Height of the sun used for the walk, and how far a shadow can reach (m). */
  _reach() {
    const el = Math.max(this._elevation, 0.4) * RAD;
    const byHeight = (this._maxHeight - this._minHeight + 1) / Math.tan(el);
    const capped = byHeight > this.options.maxDistance;
    return { el, capped, reach: capped ? this.options.maxDistance : byHeight };
  }

  _layerAlpha(zoom) {
    if (!this._visible) return 0;
    const [a, b] = this.options.fadeZoom;
    return smooth(a, b, zoom) * smooth(0, 2, this._elevation);
  }

  // ---- pass 1: load, upload, walk --------------------------------------------------

  _prerender(gl) {
    this._frame++;
    this.stats.blocks = 0;
    this.stats.uploads = 0;
    if (!this._visible || document.hidden) return;
    const zoom = this._map.getZoom();
    const alpha = this._layerAlpha(zoom);
    if (!alpha && this._elevation >= 2) return;
    if (!this._gl) this._createGl(gl);
    const s = this._gl;
    if (!s || !alpha || !this._meta) return;

    const now = performance.now();
    const view = this._view();
    const fineMeters = EARTH * Math.cos(view.lat * RAD) / TILES;
    this._allocate(gl, fineMeters);
    const { nx, ny, bx, by } = s.dims;
    const lod = this._chooseLod(view, now);
    const scale = 2 ** -lod;                      // z16 tiles -> tiles of this lod
    const tileMeters = fineMeters / scale;
    const poly = view.poly.map(([x, y]) => [x * scale, y * scale]);
    const center = view.center.map((c) => c * scale);

    // Visible blocks, then the tiles below them plus the margin towards the sun.
    const sx = Math.sin(this._azimuth * RAD), sy = -Math.cos(this._azimuth * RAD);
    const reach = this._reach().reach / tileMeters;
    const box = bounds(poly, 4 / S);
    const [vx0, vx1] = fit(Math.floor(box[0] * 2), Math.floor(box[2] * 2), center[0] * 2, bx);
    const [vy0, vy1] = fit(Math.floor(box[1] * 2), Math.floor(box[3] * 2), center[1] * 2, by);
    const vis = { x0: vx0 >> 1, x1: vx1 >> 1, y0: vy0 >> 1, y1: vy1 >> 1 };
    const win = {};
    [win.x0, win.x1] = extend(vis.x0, vis.x1, sx * reach, box[0], box[2], nx);
    [win.y0, win.y1] = extend(vis.y0, vis.y1, sy * reach, box[1], box[3], ny);

    const ready = this._syncAtlas(gl, { win, vis, box, center, lod, reach, sx, sy, tileMeters });
    this.stats.ready = ready;
    this.stats.lod = lod;

    // Which texture takes the new shadows. While tiles of a new lod load, the old picture stays.
    if (s.hold && (ready || now - s.holdSince > 1500)) {
      s.released = s.hold;
      s.hold = null;
    }
    if (s.hold) {
      s.shown = s.hold;
    } else {
      const visible = [];
      const pad = 3 / S;
      for (let y = vy0; y <= vy1; y++) {
        for (let x = vx0; x <= vx1; x++) {
          const tx = x >> 1, ty = y >> 1;
          if (s.slots.get(`${mod(tx, nx)}/${mod(ty, ny)}`) !== `${tx}/${ty}`) continue;
          if (!overlaps(poly, x / 2 - pad, y / 2 - pad, (x + 1) / 2 + pad, (y + 1) / 2 + pad)) continue;
          visible.push({ x, y, key: `${x}/${y}`, slot: mod(y, by) * bx + mod(x, bx) });
        }
      }
      const texels = visible.length * BLOCK * BLOCK;
      const dragging = now - this._lastSun < this.options.refineDelay;
      const stale = visible.some((b) => { const e = s.fine.blocks.get(b.slot); return !e || e.key !== b.key || e.sun !== this._sunVersion; });
      const draft = s.released === s.fine || (dragging && stale && texels > this.options.dragTexels);
      const target = draft ? s.draft : s.fine;
      s.released = null;
      this._walk(gl, target, visible, lod, win, tileMeters, sx, sy);
      s.shown = target;
      this.stats.draft = draft;
      if (draft) {
        clearTimeout(this._refineTimer);
        this._refineTimer = setTimeout(() => this._repaint(), dragging ? this.options.refineDelay + 5 : 0);
      }
    }
    this._evict();
  }

  _chooseLod(view, now) {
    const s = this._gl;
    const max = this._levels.length - 1;
    const f = Z - view.zoom;
    let lod = clamp(Math.round(f), 0, max);
    if (s.lod >= 0 && Math.abs(f - s.lod) < 0.6) lod = s.lod;
    // Turned or pitched map: take the next lod if the visible blocks do not fit into the target.
    // This does not depend on the sun, so that a drag never changes the lod.
    const box = bounds(view.poly, 0);
    const k = 2 * 2 ** -lod;
    if (lod < max && ((box[2] - box[0]) * k + 1 > s.dims.bx + 0.5 || (box[3] - box[1]) * k + 1 > s.dims.by + 0.5)) lod++;
    if (lod === s.lod) return lod;
    if (s.shown && s.shown.blocks.size && !s.hold) {
      s.hold = s.shown;
      s.holdSince = now;
    }
    s.lod = lod;
    s.slots.clear();
    // Empty the coarse cells: nothing casts a shadow until its tile is there.
    s.clearCoarse = true;
    return lod;
  }

  /** Requests and uploads the tiles of the window. Returns true when all are in the atlas. */
  _syncAtlas(gl, v) {
    const s = this._gl;
    const { win, vis, center, lod } = v;
    const { nx, ny } = s.dims;
    const { exists } = this._levels[lod];
    const c = S / CELL;
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    const upload = (tex, format, x, y, w, h, data) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, format, gl.UNSIGNED_SHORT, data);
    };
    if (s.clearCoarse) {
      s.clearCoarse = false;
      upload(s.coarse, gl.RG_INTEGER, 0, 0, nx * c, ny * c, new Uint16Array(nx * ny * COARSE));
    }

    const wanted = [];
    let casters = null;
    for (let y = win.y0; y <= win.y1; y++) {
      for (let x = win.x0; x <= win.x1; x++) {
        const key = `${x}/${y}`, sx = mod(x, nx), sy = mod(y, ny), slot = `${sx}/${sy}`;
        const has = s.slots.get(slot);
        if (has === key) continue;
        if (has) {                  // another place: it must not cast shadows here
          s.slots.delete(slot);
          upload(s.coarse, gl.RG_INTEGER, sx * c, sy * c, c, c, new Uint16Array(COARSE));
        }
        if (!exists.has(key)) continue;
        const visible = x >= vis.x0 && x <= vis.x1 && y >= vis.y0 && y <= vis.y1;
        if (!visible && !(casters ||= this._casters(v))(x, y)) continue;
        wanted.push({ x, y, key, slot, sx, sy, order: Math.hypot(x + 0.5 - center[0], y + 0.5 - center[1]) + (visible ? 0 : 100) });
      }
    }
    wanted.sort((a, b) => a.order - b.order);

    this._queue = [];
    let ready = true;
    let budget = s.hold ? 40 : 10;                // tiles per frame, against a visible hitch
    const placed = [];
    for (const { x, y, key, slot, sx, sy } of wanted) {
      const tile = this._want(lod, x, y);
      if (tile.status === 'failed' && tile.retryAt === Infinity) continue;
      if (tile.status !== 'ready' || !budget) {
        ready = false;
        if (tile.status === 'ready') this._repaint();
        continue;
      }
      upload(s.height, gl.RED_INTEGER, sx * S, sy * S, S, S, new Uint16Array(tile.buffer, 0, HEIGHT));
      upload(s.ground, gl.RED_INTEGER, sx * S / 4, sy * S / 4, S / 4, S / 4, new Uint16Array(tile.buffer, HEIGHT * 2, GROUND));
      upload(s.coarse, gl.RG_INTEGER, sx * c, sy * c, c, c, new Uint16Array(tile.buffer, (HEIGHT + GROUND) * 2, COARSE));
      s.slots.set(slot, key);
      tile.used = this._frame - 1;                // may go now
      budget--;
      this.stats.uploads++;
      placed.push([x, y]);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    // Blocks that look through a new tile towards the sun are out of date.
    if (placed.length) {
      const dx = v.sx * v.reach, dy = v.sy * v.reach;
      for (const t of [s.fine, s.draft]) {
        if (t.lod !== lod) continue;
        for (const e of t.blocks.values()) {
          const x0 = e.x / 2 + Math.min(0, dx), x1 = (e.x + 1) / 2 + Math.max(0, dx);
          const y0 = e.y / 2 + Math.min(0, dy), y1 = (e.y + 1) / 2 + Math.max(0, dy);
          if (placed.some(([x, y]) => x < x1 && x + 1 > x0 && y < y1 && y + 1 > y0)) e.sun = 0;
        }
      }
    }
    this._pump();
    return ready;
  }

  /**
   * Returns a test: can tile x,y throw a shadow into the visible box? meta.json has the highest
   * surface and the lowest ground of each 100 m cell, so most tiles between here and the
   * longest possible shadow need no download.
   */
  _casters({ box, lod, sx, sy, tileMeters, reach }) {
    const g = this._cells;
    if (!g) return () => true;
    const per = g.perTile << lod;                 // cells per tile of this lod
    const rise = Math.tan(this._reach().el) * tileMeters / per;   // m per cell
    const x0 = Math.max(0, Math.floor(box[0] * per) - g.x0), x1 = Math.min(g.width - 1, Math.floor(box[2] * per) - g.x0);
    const y0 = Math.max(0, Math.floor(box[1] * per) - g.y0), y1 = Math.min(g.height - 1, Math.floor(box[3] * per) - g.y0);
    let low = Infinity;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) low = Math.min(low, g.min[y * g.width + x]);
    return (tx, ty) => {
      for (let j = 0; j < per; j++) {
        for (let i = 0; i < per; i++) {
          const cx = tx * per + i - g.x0, cy = ty * per + j - g.y0;
          if (cx < 0 || cy < 0 || cx >= g.width || cy >= g.height) continue;
          const top = g.max[cy * g.width + cx];
          // Away from the sun in half cells. The square of 0.75 covers all that lies between two
          // steps, and 1.5 cells less distance the near sides of both cells.
          const far = Math.min((top - low) / rise, reach * per) + 1.5;
          for (let t = 0; t <= far; t += 0.5) {
            const px = cx + 0.5 - sx * t, py = cy + 0.5 - sy * t, drop = Math.max(0, t - 1.5) * rise;
            for (let y = Math.max(y0, Math.floor(py - 0.75)); y <= Math.min(y1, Math.floor(py + 0.75)); y++) {
              for (let x = Math.max(x0, Math.floor(px - 0.75)); x <= Math.min(x1, Math.floor(px + 0.75)); x++) {
                if (top - drop > g.min[y * g.width + x]) return true;
              }
            }
          }
        }
      }
      return false;
    };
  }

  _walk(gl, target, visible, lod, win, tileMeters, sx, sy) {
    const s = this._gl;
    const { nx, ny, bx, by } = s.dims;
    if (target.lod !== lod) {
      target.lod = lod;
      target.blocks.clear();
    }
    const data = s.instances;
    let n = 0;
    for (const b of visible) {
      const e = target.blocks.get(b.slot);
      if (e && e.key === b.key && e.sun === this._sunVersion) continue;
      target.blocks.set(b.slot, { key: b.key, x: b.x, y: b.y, sun: this._sunVersion });
      data[n * 4] = b.x - win.x0 * 2;
      data[n * 4 + 1] = b.y - win.y0 * 2;
      data[n * 4 + 2] = mod(b.x, bx);
      data[n * 4 + 3] = mod(b.y, by);
      n++;
    }
    this.stats.blocks = n;
    if (!n) return;

    const { el, capped, reach } = this._reach();
    const texel = tileMeters / S;
    const viewport = gl.getParameter(gl.VIEWPORT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.w, target.h);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    finish(gl, s.walk);
    const { program: p, u } = s.walk;
    gl.useProgram(p);
    bind(gl, 0, s.height, u.u_height);
    bind(gl, 1, s.ground, u.u_ground);
    bind(gl, 2, s.coarse, u.u_coarse);
    gl.uniform1f(u.u_blockPx, BLOCK / target.sub);
    gl.uniform2f(u.u_target, target.w, target.h);
    gl.uniform1f(u.u_sub, target.sub);
    gl.uniform2i(u.u_origin, mod(win.x0, nx) * S, mod(win.y0, ny) * S);
    gl.uniform2f(u.u_window, (win.x1 - win.x0 + 1) * S, (win.y1 - win.y0 + 1) * S);
    gl.uniform2i(u.u_atlas, nx * S, ny * S);
    // Against the height steps of the tiles: ground, roofs.
    gl.uniform2f(u.u_tolerance, lod ? 0.2 : 0.12, lod ? 0.5 : 0.3);
    gl.uniform2f(u.u_dir, sx, sy);
    gl.uniform1f(u.u_slope, Math.tan(el) * texel);
    gl.uniform1f(u.u_disc, SUN_DISC / Math.cos(el) ** 2 * texel);
    gl.uniform1f(u.u_reach, reach / texel);
    gl.uniform1f(u.u_fadeFrom, capped ? 0.75 : 1);
    gl.uniform1f(u.u_top, this._maxHeight);
    gl.uniform1f(u.u_lift, this.options.receiverHeight);
    gl.bindVertexArray(s.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 4);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    this._unbind(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(viewport[0], viewport[1], viewport[2], viewport[3]);
  }

  _unbind(gl) {
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (let i = 2; i >= 0; i--) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  // ---- pass 2: draw onto the map ---------------------------------------------------

  _render(gl, args) {
    const s = this._gl;
    if (!s || !this._visible) return;                 // also without memory while asleep
    const color = this.options.color.map((c) => c / 255);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    const alpha = this._layerAlpha(this._map.getZoom());
    if (alpha > 0 && s.shown && this._meta) this._drawBlocks(gl, args, alpha, color);

    // Sun at the horizon: the shadows give way to one even tone.
    const dusk = 1 - smooth(0, 2, this._elevation);
    if (dusk > 0) {
      finish(gl, s.dusk);
      gl.useProgram(s.dusk.program);
      const a = dusk * (this.options.duskOpacity ?? this.options.opacity);
      gl.uniform4f(s.dusk.u.u_color, color[0] * a, color[1] * a, color[2] * a, a);
      gl.bindVertexArray(s.empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }
  }

  _drawBlocks(gl, args, alpha, color) {
    const s = this._gl;
    const target = s.shown;
    const lod = target.lod;
    if (lod < 0) return;
    const { nx, ny, bx, by } = s.dims;
    const { exists } = this._levels[lod];
    const view = this._view();
    const scale = 2 ** -lod;
    const box = bounds(view.poly, 0).map((c) => c * scale);
    const ox = Math.floor(view.center[0] * scale), oy = Math.floor(view.center[1] * scale);
    const live = lod === s.lod && target !== s.hold;
    // 1 = no heights in the neighbour tile: the shadow fades out towards it.
    const gap = (x, y) => {
      if (!exists.has(`${x}/${y}`)) return 1;
      if (!live || x + 1 < box[0] || x > box[2] || y + 1 < box[1] || y > box[3]) return 0;
      return s.slots.get(`${mod(x, nx)}/${mod(y, ny)}`) === `${x}/${y}` ? 0 : 1;
    };
    const masks = new Map();
    const cache = [new Map(), new Map()];
    const limits = (axis, i) => {
      let l = cache[axis].get(i);
      if (!l) cache[axis].set(i, l = this._limits(lod, axis, i));
      return l;
    };
    const data = s.instances;
    let n = 0;
    for (const b of target.blocks.values()) {
      const x = b.x / 2, y = b.y / 2;
      if (x + 0.5 < box[0] || x > box[2] || y + 0.5 < box[1] || y > box[3]) continue;
      if (live && b.sun !== this._sunVersion) continue;
      const tx = Math.floor(x), ty = Math.floor(y);
      const key = `${tx}/${ty}`;
      let mask = masks.get(key);
      if (mask === undefined) {
        mask = 0;
        for (let j = -1, bit = 1; j <= 1; j++) for (let i = -1; i <= 1; i++, bit <<= 1) if ((i || j) && gap(tx + i, ty + j)) mask |= bit;
        masks.set(key, mask);
      }
      const row = limits(1, ty), col = limits(0, tx);
      data[n * 8] = x - ox;
      data[n * 8 + 1] = y - oy;
      data[n * 8 + 2] = mask;
      data[n * 8 + 4] = row[0] - ox;
      data[n * 8 + 5] = col[0] - oy;
      data[n * 8 + 6] = row[1] - ox;
      data[n * 8 + 7] = col[1] - oy;
      n++;
    }
    if (!n) return;

    // The fallback matrix is always the Mercator one, in double precision: move the origin
    // to a tile near the centre first, only then go to 32 bit.
    const m = args.defaultProjectionData.fallbackMatrix || args.defaultProjectionData.mainMatrix;
    const mat = new Float32Array(16);
    const count = TILES * scale;                    // tiles of this lod across the world
    for (let i = 0; i < 4; i++) {
      mat[i] = m[i] / count;
      mat[4 + i] = m[4 + i] / count;
      mat[8 + i] = m[8 + i];
      mat[12 + i] = m[i] * (ox / count) + m[4 + i] * (oy / count) + m[12 + i];
    }
    finish(gl, s.draw);
    const { program: p, u } = s.draw;
    gl.useProgram(p);
    bind(gl, 0, target.tex, u.u_shadow);
    gl.uniformMatrix4fv(u.u_matrix, false, mat);
    gl.uniform4f(u.u_atlas, mod(ox * 2, bx) / 2, mod(oy * 2, by) / 2, bx / 2, by / 2);
    gl.uniform2f(u.u_size, target.w, target.h);
    gl.uniform1f(u.u_edge, this.options.edgeFade / (EARTH * Math.cos(view.lat * RAD) / count));
    gl.uniform1f(u.u_tree, this._treeStrength);
    gl.uniform4f(u.u_color, color[0], color[1], color[2], alpha * this.options.opacity);
    gl.bindVertexArray(s.drawVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, n * 8);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    this._unbind(gl);
  }

  /**
   * Where the data ends in a row (axis 1: west, east) or column (axis 0: north, south) of
   * tiles. The raster ends inside the outermost tiles and is slightly turned against them.
   */
  _limits(lod, axis, i) {
    const { xmin, xmax, ymin, ymax, exists } = this._levels[lod];
    const [a, b] = axis ? [xmin, xmax] : [ymin, ymax];
    const scan = (from, step, side) => {
      for (let j = from; j >= a && j <= b; j += step) {
        const key = axis ? `${j}/${i}` : `${i}/${j}`;
        if (!exists.has(key)) continue;
        const e = this._extents.get(`${lod}/${key}`);
        if (e === undefined) return step > 0 ? j : j + 1;     // not loaded yet
        if (e) return j + e[side];
      }
      return step > 0 ? a : b + 1;
    };
    return axis ? [scan(a, 1, 0), scan(b, -1, 2)] : [scan(a, 1, 1), scan(b, -1, 3)];
  }
}

// ---- geometry -----------------------------------------------------------------------

function toTile(lng, lat) {
  const s = Math.sin(clamp(lat, -85, 85) * RAD);
  return [(lng + 180) / 360 * TILES, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILES];
}

function bounds(poly, pad) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}

/** Cuts the range [a, b] of whole tiles to n tiles around c. */
function fit(a, b, c, n) {
  if (b - a + 1 <= n) return [a, b];
  a = clamp(Math.round(c - n / 2), a, b - n + 1);
  return [a, a + n - 1];
}

/** Tiles a..b that are visible (from lo to hi) plus the margin on the side of the sun, at most n. */
function extend(a, b, margin, lo, hi, n) {
  if (margin < 0) return [Math.max(Math.min(a, Math.floor(lo + margin)), b - n + 1), b];
  return [a, Math.min(Math.max(b, Math.floor(hi + margin)), a + n - 1)];
}

/** Does a convex polygon touch the rectangle? (separating axes) */
function overlaps(poly, x0, y0, x1, y1) {
  const b = bounds(poly, 0);
  if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) return false;
  let cx = 0, cy = 0;
  for (const [x, y] of poly) { cx += x / poly.length; cy += y / poly.length; }
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    let nx = by - ay, ny = ax - bx;
    if (nx * (cx - ax) + ny * (cy - ay) > 0) { nx = -nx; ny = -ny; } // outward normal
    const d = Math.min(nx * x0, nx * x1) + Math.min(ny * y0, ny * y1) - nx * ax - ny * ay;
    if (d > 0) return false;
  }
  return true;
}

// ---- WebGL helpers ------------------------------------------------------------------

function program(gl, vs, fs) {
  const p = gl.createProgram();
  const shaders = [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].map(([type, src]) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(p, sh);
    return sh;
  });
  gl.bindAttribLocation(p, 0, 'a_data');
  gl.bindAttribLocation(p, 1, 'a_limit');
  gl.linkProgram(p);
  return { program: p, shaders, pending: true, u: {} }; // status is read later, so compiling can run in parallel
}

function finish(gl, p) {
  if (!p.pending) return;
  p.pending = false;
  if (!gl.getProgramParameter(p.program, gl.LINK_STATUS) && !gl.isContextLost()) {
    console.error('ShadowLayer shader:', gl.getProgramInfoLog(p.program), ...p.shaders.map((s) => gl.getShaderInfoLog(s)));
  }
  const n = gl.getProgramParameter(p.program, gl.ACTIVE_UNIFORMS) || 0;
  for (let i = 0; i < n; i++) {
    const { name } = gl.getActiveUniform(p.program, i);
    p.u[name] = gl.getUniformLocation(p.program, name);
  }
  p.shaders.forEach((s) => gl.deleteShader(s));
}

function bind(gl, unit, tex, location) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.uniform1i(location, unit);
}

// ---- shaders ------------------------------------------------------------------------

// One instance = one block. a_data.xy: block relative to the window, zw: block in the target.
const WALK_VS = `#version 300 es
precision highp float;
in vec4 a_data;
uniform float u_blockPx, u_sub;
uniform vec2 u_target;
out vec2 v_pos;                       // texels from the corner of the window
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_pos = (a_data.xy + c) * u_blockPx * u_sub;
  gl_Position = vec4((a_data.zw + c) * u_blockPx / u_target * 2.0 - 1.0, 0.0, 1.0);
}`;

const WALK_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_height, u_ground, u_coarse;
uniform ivec2 u_origin, u_atlas;
uniform vec2 u_window, u_dir, u_tolerance;
uniform float u_slope;                // rise of the ray, m per texel
uniform float u_disc;                 // width of the half shadow, m of height per texel of distance
uniform float u_reach, u_fadeFrom, u_top, u_lift;
in vec2 v_pos;
out vec4 o_shadow;                    // r: solids, g: trees

// Texel of the atlas, which wraps around, for a position in the window.
ivec2 wrap(vec2 q) {
  ivec2 at = ivec2(q) + u_origin;
  return at - u_atlas * ivec2(greaterThanEqual(at, u_atlas));
}

void main() {
  ivec2 at = wrap(v_pos);
  uint v = texelFetch(u_height, at, 0).r;
  bool tree = v >= 32768u;
  float h = float(v & 32767u) * 0.1;
  float ground = float(texelFetch(u_ground, at >> 2, 0).r) * 0.1;
  bool roof = !tree && h - ground > 2.0;
  // Trees: the light is tested on the ground below, the crown itself gives shade.
  if (tree) h = min(h, ground);
  // Small tolerance against the height steps and the roughness of measured roofs.
  h += u_lift + (roof ? u_tolerance.y : u_tolerance.x);

  vec2 inv = 1.0 / vec2(abs(u_dir.x) < 1e-5 ? 1e-5 : u_dir.x, abs(u_dir.y) < 1e-5 ? 1e-5 : u_dir.y);
  vec2 ahead = step(vec2(0.0), inv);
  float t = tree ? 0.0 : 1.0;
  float solid = 0.0, leaf = 0.0;
  for (int i = 0; i < 400; i++) {
    float ray = h + t * u_slope;
    float soft = max(t * u_disc, u_slope);
    float low = ray - 0.5 * soft;
    if (t > u_reach || low > u_top) break;
    vec2 q = v_pos + u_dir * t;
    if (q.x < 0.0 || q.y < 0.0 || q.x >= u_window.x || q.y >= u_window.y) break;
    ivec2 cell = ivec2(q) >> ${Math.log2(CELL)};
    ivec2 to = wrap(q);
    uvec2 top = texelFetch(u_coarse, to >> ${Math.log2(CELL)}, 0).rg;
    if (float(leaf > 0.99 ? top.r : top.g) * 0.1 <= low) {
      // Nothing in this cell reaches the ray: go to its far side.
      vec2 e = ((vec2(cell) + ahead) * ${CELL}.0 - v_pos) * inv;
      t = max(min(e.x, e.y), t) + 0.02;
      continue;
    }
    uint w = texelFetch(u_height, to, 0).r;
    float cover = clamp(0.5 + (float(w & 32767u) * 0.1 - ray) / soft, 0.0, 1.0);
    cover *= 1.0 - smoothstep(u_fadeFrom, 1.0001, t / u_reach);
    if (w >= 32768u) leaf = max(leaf, cover);
    else {
      solid = max(solid, cover);
      if (solid > 0.99) break;
    }
    t += 1.0;
  }
  o_shadow = vec4(solid, leaf, 0.0, 1.0);
}`;

// a_data: xy block in tiles relative to u_atlas.xy, z: mask of the neighbour tiles without data.
// a_limit: box in the same units where the height data ends.
const DRAW_VS = `#version 300 es
precision highp float;
in vec4 a_data, a_limit;
uniform mat4 u_matrix;
uniform vec4 u_atlas;                 // xy: origin in the target, zw: size of the target, in tiles
out vec2 v_uv, v_tile;
out vec4 v_in;
flat out int v_mask;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 0.5;
  vec2 p = a_data.xy + c;
  v_uv = (u_atlas.xy + p) / u_atlas.zw;
  v_tile = a_data.xy - floor(a_data.xy) + c;
  v_in = vec4(p - a_limit.xy, a_limit.zw - p);
  v_mask = int(a_data.z);
  gl_Position = u_matrix * vec4(p, 0.0, 1.0);
}`;

const DRAW_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_shadow;
uniform vec2 u_size;
uniform float u_edge, u_tree;
uniform vec4 u_color;
in vec2 v_uv, v_tile;
in vec4 v_in;
flat in int v_mask;
out vec4 o_color;

// Cubic B-spline from four bilinear samples: rounds off the stairs of the height raster.
vec2 smoothSample(vec2 uv) {
  vec2 st = uv * u_size - 0.5;
  vec2 i = floor(st), f = st - i, f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3;
  vec2 a = (i - 0.5 + w1 / g0) / u_size, b = (i + 1.5 + w3 / g1) / u_size;
  return (texture(u_shadow, a).rg * g0.x + texture(u_shadow, vec2(b.x, a.y)).rg * g1.x) * g0.y
       + (texture(u_shadow, vec2(a.x, b.y)).rg * g0.x + texture(u_shadow, b).rg * g1.x) * g1.y;
}

void main() {
  vec2 s = smoothstep(0.12, 0.88, smoothSample(v_uv));
  float shade = 1.0 - (1.0 - s.r) * (1.0 - s.g * u_tree);
  if (v_mask != 0) {
    for (int k = 0; k < 9; k++) {
      if ((v_mask >> k & 1) == 0) continue;
      vec2 lo = vec2(k % 3 - 1, k / 3 - 1);
      vec2 d = max(max(lo - v_tile, v_tile - lo - 1.0), 0.0);
      shade *= smoothstep(0.0, u_edge, length(d));
    }
  }
  vec4 inside = smoothstep(0.01, 0.01 + u_edge, v_in);
  shade *= inside.x * inside.y * inside.z * inside.w;
  float a = shade * u_color.a;
  o_color = vec4(u_color.rgb * a, a);
}`;

const DUSK_VS = `#version 300 es
void main() {
  gl_Position = vec4(vec2(gl_VertexID & 1, gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0);
}`;

const DUSK_FS = `#version 300 es
precision mediump float;
uniform vec4 u_color;
out vec4 o_color;
void main() { o_color = u_color; }`;
