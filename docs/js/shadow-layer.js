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
//  1. prerender: the height tiles lie in one 4096 px "atlas" texture with wrap-around
//     addressing (tile x,y always lands in slot x mod N, y mod N). For each texel of a
//     visible block a fragment shader walks through the atlas towards the sun and writes
//     (shadow of solids, shadow of trees) into a shadow texture with the same addressing.
//     Cells of 8x8 texels with their maximum height let the walk skip free air.
//  2. render: the blocks of the shadow texture are drawn as map-aligned quads.
// The shadow texture belongs to the ground and not to the screen. So panning, rotating
// and pitching reuse it, only a change of the sun or a new block costs a walk, and the
// cost does not depend on devicePixelRatio.

const Z = 16;                       // zoom of the height tiles
const TILES = 2 ** Z;               // tiles across the world
const TILE_PX = 512;
const CELL = 8;                     // texels of one coarse cell
const EARTH = 40075016.686;
const SUN_DISC = 0.0093;            // apparent diameter of the sun, rad
const MAX_LOD = 2;                  // lod l: tiles of 512 >> l px, used around zoom 16 - l
const RAD = Math.PI / 180;

const DEFAULTS = {
  id: 'sun-shadows',
  tilesUrl: 'tiles/',               // folder with meta.json and 16/{x}/{y}.png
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
  cacheBytes: 64e6,                 // decoded tiles kept in memory (least recently used go first)
  atlasSize: 4096,                  // texels; GPU memory is about 5.5 bytes per texel
  workers: 2,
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
    this._tiles = new Map();        // "lod/x/y" -> {status, data, bytes, used, retryAt, tries}
    this._bytes = 0;
    this._extents = new Map();      // "x/y" -> box with data inside the tile, see the worker
    this._inFlight = 0;
    this._queue = [];
    this._jobs = new Map();
    this._jobId = 0;
    this._frame = 0;
    this.stats = { blocks: 0, uploads: 0, draft: false, lod: 0, ready: false, tilesLoaded: 0, tilesFailed: 0 };
    this._onStyle = () => this._attach();
  }

  // ---- public API -------------------------------------------------------------------

  addTo(map, beforeId) {
    if (this._map) this.remove();
    this._map = map;
    this._beforeId = beforeId;
    this._startWorkers();
    this._loadMeta();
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
    this._visible = !!visible;
    this._repaint();
    return this;
  }

  setTreeStrength(strength) {
    this._treeStrength = clamp(+strength || 0, 0, 1);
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
    clearTimeout(this._metaTimer);
    if (map) {
      map.off('style.load', this._onStyle);
      if (map.style && map.getLayer(this.id)) map.removeLayer(this.id); // calls onRemove
    }
    this._releaseGl();
    for (const w of this._workers || []) w.terminate();
    this._workers = null;
    this._jobs.clear();
    this._queue = [];
    this._inFlight = 0;
    this._tiles.clear();
    this._bytes = 0;
    return this;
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
        onAdd: (_, gl) => this._createGl(gl),
        onRemove: () => this._releaseGl(),
        prerender: (gl) => this._prerender(gl),
        render: (gl, args) => this._render(gl, args),
      }, before);
    } catch (err) {
      // Style not loaded yet: style.load comes later and calls _attach again.
      if (map.isStyleLoaded()) console.error('ShadowLayer:', err);
    }
  }

  _repaint() {
    if (this._map && this._map.style) this._map.triggerRepaint();
  }

  // ---- tiles -----------------------------------------------------------------------

  async _loadMeta() {
    if (this._meta) return;
    try {
      const res = await fetch(`${this._base}meta.json`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const meta = await res.json();
      if (meta.z !== Z || meta.size !== TILE_PX) throw new Error(`expected z${Z} tiles of ${TILE_PX} px`);
      this._exists = new Set(meta.tiles);
      this._minHeight = Number.isFinite(meta.minHeight) ? meta.minHeight : 0;
      this._maxHeight = Number.isFinite(meta.maxHeight) ? meta.maxHeight : 400;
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

  _startWorkers() {
    if (this._workers) return;
    const url = new URL('./shadow-worker.js', import.meta.url);
    this._workers = Array.from({ length: this.options.workers }, () => {
      const w = new Worker(url);
      w.onmessage = (e) => this._onTile(e.data);
      w.onerror = (e) => console.error('ShadowLayer worker:', e.message);
      return w;
    });
  }

  _onTile(msg) {
    const job = this._jobs.get(msg.id);
    if (!job) return;
    this._jobs.delete(msg.id);
    this._inFlight--;
    const tile = this._tiles.get(job.key);
    if (tile) {
      if (msg.ok) {
        tile.status = 'ready';
        tile.data = msg;
        tile.bytes = msg.v.byteLength + msg.g.byteLength + msg.c.byteLength;
        this._bytes += tile.bytes;
        this._extents.set(job.key.slice(2), msg.extent);
        this.stats.tilesLoaded++;
      } else {
        tile.tries++;
        this.stats.tilesFailed++;
        tile.status = 'failed';
        tile.retryAt = msg.missing || tile.tries > 4 ? Infinity : performance.now() + 1000 * 2 ** tile.tries;
        if (tile.retryAt < Infinity) {
          clearTimeout(this._retryTimer);
          this._retryTimer = setTimeout(() => this._repaint(), 1000 * 2 ** tile.tries + 50);
        } else console.warn(`ShadowLayer: tile ${job.key} not available: ${msg.error}`);
      }
    }
    this._pump();
    this._repaint();
  }

  /** Returns the decoded tile or null; remembers in this._queue that it is needed. */
  _want(lod, x, y) {
    const key = `${lod}/${x}/${y}`;
    let tile = this._tiles.get(key);
    if (!tile) this._tiles.set(key, tile = { status: 'new', data: null, bytes: 0, tries: 0, retryAt: 0 });
    tile.used = this._frame;
    if (tile.status === 'new' || (tile.status === 'failed' && tile.retryAt < performance.now())) {
      this._queue.push({ key, lod, x, y, tile });
    }
    return tile;
  }

  _pump() {
    while (this._workers && this._inFlight < 3 * this._workers.length && this._queue.length) {
      const { key, lod, x, y, tile } = this._queue.shift();
      if (tile.status === 'loading' || tile.status === 'ready' || this._tiles.get(key) !== tile) continue;
      tile.status = 'loading';
      this._inFlight++;
      const id = ++this._jobId;
      this._jobs.set(id, { key });
      this._workers[id % this._workers.length].postMessage({ id, lod, url: `${this._base}${Z}/${x}/${y}.png` });
    }
  }

  _evict() {
    if (this._tiles.size < 600 && this._bytes <= this.options.cacheBytes) return;
    const old = [...this._tiles].filter(([, t]) => t.used < this._frame && t.status !== 'loading' && t.retryAt !== Infinity)
      .sort((a, b) => a[1].used - b[1].used);
    for (const [key, t] of old) {
      if (this._bytes <= this.options.cacheBytes * 0.9 && this._tiles.size < 500) break;
      this._tiles.delete(key);
      this._bytes -= t.bytes;
    }
  }

  // ---- WebGL objects ---------------------------------------------------------------

  _createGl(gl) {
    this._releaseGl();
    if (!gl.texStorage2D) {
      console.warn('ShadowLayer needs WebGL2, no shadows');
      return;
    }
    const size = Math.min(this.options.atlasSize, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const texture = (format, w, filter) => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, w);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      return t;
    };
    const target = (sub) => {
      const tex = texture(gl.RG8, size / sub, gl.LINEAR);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { sub, tex, fbo, size: size / sub, lod: -1, blocks: new Map() };
    };
    gl.activeTexture(gl.TEXTURE0);
    const s = this._gl = {
      gl,
      size,
      height: texture(gl.R16UI, size, gl.NEAREST),      // packed height, as in the tiles
      above: texture(gl.R8UI, size, gl.NEAREST),        // height above ground * 2
      coarse: texture(gl.RG16UI, size / CELL, gl.NEAREST),
      fine: target(1),
      draft: target(2),
      walk: program(gl, WALK_VS, WALK_FS),
      draw: program(gl, DRAW_VS, DRAW_FS),
      dusk: program(gl, DUSK_VS, DUSK_FS),
      vao: gl.createVertexArray(),
      drawVao: gl.createVertexArray(),
      empty: gl.createVertexArray(),
      buffer: gl.createBuffer(),
      instances: new Float32Array(8 * 4096),
      lod: -1,
      slots: new Map(),             // "sx/sy" -> "x/y" of the tile in the atlas
      hold: null,                   // old target that stays visible while a new lod loads
      shown: null,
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
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _releaseGl() {
    const s = this._gl;
    this._gl = null;
    if (!s || s.gl.isContextLost()) return;
    const { gl } = s;
    for (const t of [s.height, s.above, s.coarse, s.fine.tex, s.draft.tex]) gl.deleteTexture(t);
    for (const t of [s.fine, s.draft]) gl.deleteFramebuffer(t.fbo);
    for (const p of [s.walk, s.draw, s.dusk]) gl.deleteProgram(p.program);
    gl.deleteVertexArray(s.vao);
    gl.deleteVertexArray(s.drawVao);
    gl.deleteVertexArray(s.empty);
    gl.deleteBuffer(s.buffer);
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
    const s = this._gl;
    this._frame++;
    this.stats.blocks = 0;
    this.stats.uploads = 0;
    if (!s || !this._meta) return;
    if (s.draw.pending || s.walk.pending || s.dusk.pending) for (const p of [s.walk, s.draw, s.dusk]) finish(gl, p);
    if (!this._layerAlpha(this._map.getZoom())) return;

    const now = performance.now();
    const view = this._view();
    const tileMeters = EARTH * Math.cos(view.lat * RAD) / TILES;
    const { reach } = this._reach();

    this._chooseLod(view, tileMeters, now);
    const lod = s.lod;
    const N = s.size / (TILE_PX >> lod);          // tiles across the atlas

    // Tiles that are visible, plus the margin towards the sun.
    const sx = Math.sin(this._azimuth * RAD), sy = -Math.cos(this._azimuth * RAD);
    const m = reach / tileMeters;
    const pad = 4 / (TILE_PX >> lod);
    const box = bounds(view.poly, pad);
    const win = {
      x0: Math.floor(box[0] + Math.min(0, sx * m)), y0: Math.floor(box[1] + Math.min(0, sy * m)),
      x1: Math.floor(box[2] + Math.max(0, sx * m)), y1: Math.floor(box[3] + Math.max(0, sy * m)),
    };
    [win.x0, win.x1] = fit(win.x0, win.x1, view.center[0], N);
    [win.y0, win.y1] = fit(win.y0, win.y1, view.center[1], N);
    this._window = win;

    const ready = this._syncAtlas(gl, win, view, lod, N, reach / tileMeters, sx, sy);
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
      const visible = this._visibleBlocks(view, win, lod, N);
      const texels = visible.length * (this._blockTiles(lod) * (TILE_PX >> lod)) ** 2;
      const dragging = now - this._lastSun < this.options.refineDelay;
      const stale = visible.some((b) => { const e = s.fine.blocks.get(b.slot); return !e || e.key !== b.key || e.sun !== this._sunVersion; });
      const draft = s.released === s.fine || (dragging && stale && texels > this.options.dragTexels);
      const target = draft ? s.draft : s.fine;
      s.released = null;
      this._walk(gl, target, visible, lod, N, win, tileMeters, sx, sy);
      s.shown = target;
      this.stats.draft = draft;
      if (draft) {
        clearTimeout(this._refineTimer);
        this._refineTimer = setTimeout(() => this._repaint(), dragging ? this.options.refineDelay + 5 : 0);
      }
    }
    this._evict();
  }

  _chooseLod(view, tileMeters, now) {
    const s = this._gl;
    const f = Z - view.zoom;
    let lod = clamp(Math.round(f), 0, MAX_LOD);
    if (s.lod >= 0 && Math.abs(f - s.lod) < 0.6) lod = s.lod;
    // Large screens: take the next lod if the tiles do not fit into the atlas. The margin
    // here does not depend on the sun, so that a drag never changes the lod.
    const box = bounds(view.poly, 0);
    const span = Math.max(box[2] - box[0], box[3] - box[1]) + this.options.maxDistance / tileMeters + 1;
    if (lod < MAX_LOD && span > s.size / (TILE_PX >> lod)) lod++;
    if (lod === s.lod) return;
    if (s.shown && s.shown.blocks.size && !s.hold) {
      s.hold = s.shown;
      s.holdSince = now;
    }
    s.lod = lod;
    s.slots.clear();
    // Empty the coarse cells: nothing casts a shadow until its tile is there.
    s.clearCoarse = true;
  }

  /** Requests and uploads the tiles of the window. Returns true when all are in the atlas. */
  _syncAtlas(gl, win, view, lod, N, reachTiles, sx, sy) {
    const s = this._gl;
    const S = TILE_PX >> lod;
    const box = bounds(view.poly, 0);
    const wanted = [];
    for (let y = win.y0; y <= win.y1; y++) {
      for (let x = win.x0; x <= win.x1; x++) {
        if (!this._exists.has(`${x}/${y}`)) continue;
        const outside = Math.max(0, box[0] - x - 1, x - box[2], box[1] - y - 1, y - box[3]);
        const d = Math.hypot(x + 0.5 - view.center[0], y + 0.5 - view.center[1]);
        wanted.push({ x, y, order: d + (outside > 0 ? 100 : 0) });
      }
    }
    wanted.sort((a, b) => a.order - b.order);

    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    const c = S / CELL;
    if (s.clearCoarse) {
      s.clearCoarse = false;
      const n = s.size / CELL;
      gl.bindTexture(gl.TEXTURE_2D, s.coarse);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, n, gl.RG_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(n * n * 2));
    }

    this._queue = [];
    let ready = true;
    let budget = s.hold ? 40e6 : 7e6;             // bytes per frame, against a visible hitch
    const placed = [];
    for (const { x, y } of wanted) {
      const tile = this._want(lod, x, y);
      const slot = `${mod(x, N)}/${mod(y, N)}`;
      if (s.slots.get(slot) === `${x}/${y}`) continue;
      if (tile.status === 'failed' && tile.retryAt === Infinity) continue;
      if (tile.status !== 'ready' || budget <= 0) {
        ready = false;
        if (tile.status === 'ready') this._repaint();
        // Another tile is still in this slot: silence it.
        if (s.slots.get(slot)) {
          s.slots.delete(slot);
          gl.bindTexture(gl.TEXTURE_2D, s.coarse);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, mod(x, N) * c, mod(y, N) * c, c, c, gl.RG_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(c * c * 2));
        }
        continue;
      }
      const { v, g, c: cells, size } = tile.data;
      if (size !== S) continue;
      const px = mod(x, N), py = mod(y, N);
      gl.bindTexture(gl.TEXTURE_2D, s.height);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, px * S, py * S, S, S, gl.RED_INTEGER, gl.UNSIGNED_SHORT, v);
      gl.bindTexture(gl.TEXTURE_2D, s.above);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, px * S, py * S, S, S, gl.RED_INTEGER, gl.UNSIGNED_BYTE, g);
      gl.bindTexture(gl.TEXTURE_2D, s.coarse);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, px * c, py * c, c, c, gl.RG_INTEGER, gl.UNSIGNED_SHORT, cells);
      s.slots.set(slot, `${x}/${y}`);
      budget -= tile.bytes;
      this.stats.uploads++;
      placed.push([x, y]);
    }
    // Slots of the window without a tile of their own (no data there) must be silent too.
    for (let y = win.y0; y <= win.y1; y++) {
      for (let x = win.x0; x <= win.x1; x++) {
        const slot = `${mod(x, N)}/${mod(y, N)}`;
        const has = s.slots.get(slot);
        if (has && has !== `${x}/${y}`) {
          s.slots.delete(slot);
          gl.bindTexture(gl.TEXTURE_2D, s.coarse);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, mod(x, N) * c, mod(y, N) * c, c, c, gl.RG_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(c * c * 2));
        }
      }
    }
    // Blocks that look through a new tile towards the sun are out of date.
    if (placed.length) {
      for (const t of [s.fine, s.draft]) {
        if (t.lod !== lod) continue;
        const bt = this._blockTiles(lod);
        for (const e of t.blocks.values()) {
          const x0 = e.x * bt + Math.min(0, sx * reachTiles), x1 = (e.x + 1) * bt + Math.max(0, sx * reachTiles);
          const y0 = e.y * bt + Math.min(0, sy * reachTiles), y1 = (e.y + 1) * bt + Math.max(0, sy * reachTiles);
          if (placed.some(([x, y]) => x < x1 && x + 1 > x0 && y < y1 && y + 1 > y0)) e.sun = 0;
        }
      }
    }
    this._pump();
    return ready;
  }

  /** Shadows are computed in blocks of 256 texels (lod 2: 128). Size of a block in tiles. */
  _blockTiles(lod) { return lod === 0 ? 0.5 : 1; }

  _visibleBlocks(view, win, lod, N) {
    const s = this._gl;
    const bt = this._blockTiles(lod);
    const B = N / bt;
    const pad = 3 / (TILE_PX >> lod);
    const box = bounds(view.poly, pad);
    const out = [];
    const x0 = Math.max(win.x0 / bt, Math.floor(box[0] / bt)), x1 = Math.min((win.x1 + 1) / bt - 1, Math.floor(box[2] / bt));
    const y0 = Math.max(win.y0 / bt, Math.floor(box[1] / bt)), y1 = Math.min((win.y1 + 1) / bt - 1, Math.floor(box[3] / bt));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const tx = Math.floor(x * bt), ty = Math.floor(y * bt);
        if (s.slots.get(`${mod(tx, N)}/${mod(ty, N)}`) !== `${tx}/${ty}`) continue;
        if (!overlaps(view.poly, x * bt - pad, y * bt - pad, (x + 1) * bt + pad, (y + 1) * bt + pad)) continue;
        out.push({ x, y, key: `${x}/${y}`, slot: mod(y, B) * B + mod(x, B) });
      }
    }
    return out;
  }

  _walk(gl, target, visible, lod, N, win, tileMeters, sx, sy) {
    const s = this._gl;
    if (target.lod !== lod) {
      target.lod = lod;
      target.blocks.clear();
    }
    const bt = this._blockTiles(lod);
    const data = s.instances;
    let n = 0;
    for (const b of visible) {
      const e = target.blocks.get(b.slot);
      if (e && e.key === b.key && e.sun === this._sunVersion) continue;
      if (n * 4 >= data.length) break;
      target.blocks.set(b.slot, { key: b.key, x: b.x, y: b.y, sun: this._sunVersion });
      data[n * 4] = b.x - win.x0 / bt;
      data[n * 4 + 1] = b.y - win.y0 / bt;
      data[n * 4 + 2] = mod(b.x, N / bt);
      data[n * 4 + 3] = mod(b.y, N / bt);
      n++;
    }
    this.stats.blocks = n;
    if (!n) return;

    const { el, capped, reach } = this._reach();
    const S = TILE_PX >> lod;
    const texel = tileMeters / S;
    const viewport = gl.getParameter(gl.VIEWPORT);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.viewport(0, 0, target.size, target.size);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    const { program: p, u } = s.walk;
    gl.useProgram(p);
    bind(gl, 0, s.height, u.u_height);
    bind(gl, 1, s.above, u.u_above);
    bind(gl, 2, s.coarse, u.u_coarse);
    gl.uniform1f(u.u_blockPx, bt * S / target.sub);
    gl.uniform1f(u.u_targetPx, target.size);
    gl.uniform1f(u.u_sub, target.sub);
    gl.uniform2i(u.u_origin, mod(win.x0, N) * S, mod(win.y0, N) * S);
    gl.uniform2f(u.u_window, (win.x1 - win.x0 + 1) * S, (win.y1 - win.y0 + 1) * S);
    gl.uniform1i(u.u_mask, s.size - 1);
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
    if (!s || !this._visible) return;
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
    const bt = this._blockTiles(lod);
    const N = s.size / (TILE_PX >> lod);
    const view = this._view();
    const box = bounds(view.poly, 0);
    const ox = Math.floor(view.center[0]), oy = Math.floor(view.center[1]);
    const live = lod === s.lod && target !== s.hold;
    // 1 = no heights in the neighbour tile: the shadow fades out towards it.
    const gap = (x, y) => {
      if (!this._exists.has(`${x}/${y}`)) return 1;
      if (!live || x + 1 < box[0] || x > box[2] || y + 1 < box[1] || y > box[3]) return 0;
      return s.slots.get(`${mod(x, N)}/${mod(y, N)}`) === `${x}/${y}` ? 0 : 1;
    };
    const masks = new Map();
    const cache = [new Map(), new Map()];
    const limits = (axis, i) => {
      let l = cache[axis].get(i);
      if (!l) cache[axis].set(i, l = this._limits(axis, i));
      return l;
    };
    const data = s.instances;
    let n = 0;
    for (const b of target.blocks.values()) {
      const x = b.x * bt, y = b.y * bt;
      if (x + bt < box[0] || x > box[2] || y + bt < box[1] || y > box[3]) continue;
      if (live && b.sun !== this._sunVersion) continue;
      if (n * 8 >= data.length) break;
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
    for (let i = 0; i < 4; i++) {
      mat[i] = m[i] / TILES;
      mat[4 + i] = m[4 + i] / TILES;
      mat[8 + i] = m[8 + i];
      mat[12 + i] = m[i] * (ox / TILES) + m[4 + i] * (oy / TILES) + m[12 + i];
    }
    finish(gl, s.draw);
    const { program: p, u } = s.draw;
    gl.useProgram(p);
    bind(gl, 0, target.tex, u.u_shadow);
    gl.uniformMatrix4fv(u.u_matrix, false, mat);
    gl.uniform1f(u.u_blockTiles, bt);
    gl.uniform3f(u.u_atlas, mod(ox, N), mod(oy, N), N);
    gl.uniform1f(u.u_size, target.size);
    gl.uniform1f(u.u_edge, this.options.edgeFade / (EARTH * Math.cos(view.lat * RAD) / TILES));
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
  _limits(axis, i) {
    const { xmin, xmax, ymin, ymax } = this._meta;
    const [a, b] = axis ? [xmin, xmax] : [ymin, ymax];
    const scan = (from, step, side) => {
      for (let j = from; j >= a && j <= b; j += step) {
        const key = axis ? `${j}/${i}` : `${i}/${j}`;
        if (!this._exists.has(key)) continue;
        const e = this._extents.get(key);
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
uniform float u_blockPx, u_targetPx, u_sub;
out vec2 v_pos;                       // texels from the corner of the window
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  v_pos = (a_data.xy + c) * u_blockPx * u_sub;
  gl_Position = vec4((a_data.zw + c) * u_blockPx / u_targetPx * 2.0 - 1.0, 0.0, 1.0);
}`;

const WALK_FS = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
uniform usampler2D u_height, u_above, u_coarse;
uniform ivec2 u_origin;
uniform int u_mask;
uniform vec2 u_window, u_dir;
uniform float u_slope;                // rise of the ray, m per texel
uniform float u_disc;                 // width of the half shadow, m of height per texel of distance
uniform float u_reach, u_fadeFrom, u_top, u_lift;
in vec2 v_pos;
out vec4 o_shadow;                    // r: solids, g: trees

void main() {
  ivec2 at = (ivec2(v_pos) + u_origin) & u_mask;
  uint v = texelFetch(u_height, at, 0).r;
  bool tree = v >= 32768u;
  float h = float(v & 32767u) * 0.1;
  float above = float(texelFetch(u_above, at, 0).r) * 0.5;
  // Trees: the light is tested on the ground below, the crown itself gives shade.
  if (tree) h -= above;
  // Small tolerance against the 0.1 m steps and the roughness of measured roofs.
  h += u_lift + (above > 2.0 && !tree ? 0.3 : 0.12);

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
    uvec2 top = texelFetch(u_coarse, (ivec2(q) + u_origin & u_mask) >> ${Math.log2(CELL)}, 0).rg;
    if (float(leaf > 0.99 ? top.r : top.g) * 0.1 <= low) {
      // Nothing in this cell reaches the ray: go to its far side.
      vec2 e = ((vec2(cell) + ahead) * ${CELL}.0 - v_pos) * inv;
      t = max(min(e.x, e.y), t) + 0.02;
      continue;
    }
    uint w = texelFetch(u_height, ivec2(q) + u_origin & u_mask, 0).r;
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
uniform float u_blockTiles;
uniform vec3 u_atlas;
out vec2 v_uv, v_tile;
out vec4 v_in;
flat out int v_mask;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1) * u_blockTiles;
  vec2 p = a_data.xy + c;
  v_uv = (u_atlas.xy + p) / u_atlas.z;
  v_tile = a_data.xy - floor(a_data.xy) + c;
  v_in = vec4(p - a_limit.xy, a_limit.zw - p);
  v_mask = int(a_data.z);
  gl_Position = u_matrix * vec4(p, 0.0, 1.0);
}`;

const DRAW_FS = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_shadow;
uniform float u_size, u_edge, u_tree;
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
