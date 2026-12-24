// The markers of all places, drawn in one call. Six symbol layers with feature states did the same before, but took more than half
// of the main thread time of a map frame: paint arrays for each layer and tile, and label placement for every marker in every layer.
import { SUN, SET } from './model.js';
import { GREY_SUN } from './icons.js';

export const HIDDEN = 9, CLOSED_BIT = 16;                // see mapCodes in app.js
const ORDER = [4, 0, 1, 2, 5, 3];                        // the sun on top
const CELL = 128, ICON = 96, CELLS = 8;                  // the pictures in one texture, with room between them for the smaller versions
const STOPS = [12, 14.6, 15.8, 17, 19], SIZES = [0.3, 0.64, 0.88, 1.05, 1.4]; // size of a marker by zoom, 1 = 24 px
const mercator = (lon, lat) => [(lon + 180) / 360, 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI)];

/** Size in css pixels of state c at this zoom: like the symbol layers of the map, straight between two whole zoom levels. */
export function sizeAt(c, zoom) { const z = Math.min(18, Math.floor(zoom)), a = whole(c, z); return a + (whole(c, z + 1) - a) * Math.min(1, zoom - z); }
function whole(c, zoom) {
  const big = c === SUN || c === GREY_SUN ? 1.12 : c === 0 ? 0.82 : c === SET ? 0.6 : 1, far = c === 0 || c === SET ? 0.62 : 1; // small dots where the places are dense
  const v = SIZES.map((s, j) => s * big * (j < 2 ? far : 1)), z = Math.min(19, Math.max(12, zoom));
  let j = 0;
  while (j < STOPS.length - 2 && z > STOPS[j + 1]) j++;
  return 24 * (v[j] + ((v[j + 1] - v[j]) * (z - STOPS[j])) / (STOPS[j + 1] - STOPS[j]));
}

const VS = `precision highp float;
attribute vec2 a_pos; attribute vec2 a_corner; attribute float a_code;
uniform vec2 u_origin, u_view; uniform float u_scale, u_size[6];
varying vec2 v_uv; varying float v_alpha;
void main() {
  float closed = step(${CLOSED_BIT}.0, a_code), c = a_code - closed * ${CLOSED_BIT}.0;
  float size = 0.0;
  for (int i = 0; i < 6; i++) if (float(i) == c) size = u_size[i];
  vec2 p = (u_origin + a_pos * u_scale + (a_corner - 0.5) * size) / u_view;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
  v_uv = vec2((c + mix(${(CELL - ICON) / 2 / CELL}, ${(CELL + ICON) / 2 / CELL}, a_corner.x)) / ${CELLS}.0, mix(${(CELL - ICON) / 2 / CELL}, ${(CELL + ICON) / 2 / CELL}, a_corner.y));
  v_alpha = mix(1.0, 0.36, closed);
}`;
const FS = `precision mediump float;
uniform sampler2D u_icons; varying vec2 v_uv; varying float v_alpha;
void main() { gl_FragColor = texture2D(u_icons, v_uv, -0.5) * v_alpha; }`;

export class Markers {
  /** codes: one byte for each place, state + CLOSED_BIT if closed, HIDDEN = not shown; owned by app.js. images: the pictures of the states 0 to 5 */
  constructor(map, venues, codes, images) {
    const n = venues.length;
    Object.assign(this, { map, codes, images, n, id: 'places', type: 'custom', renderingMode: '2d', gl: null, count: 0, dirty: true });
    this.home = [venues.reduce((a, v) => a + v.lon, 0) / n, venues.reduce((a, v) => a + v.lat, 0) / n];
    const o = mercator(...this.home);
    this.pos = new Float32Array(n * 2); // from the middle of all places: exact to a hundredth of a pixel at every zoom
    venues.forEach((v, i) => { const p = mercator(v.lon, v.lat); this.pos[i * 2] = p[0] - o[0]; this.pos[i * 2 + 1] = p[1] - o[1]; });
    this.byLat = Uint32Array.from(venues.keys()).sort((a, b) => venues[b].lat - venues[a].lat); // southern ones lie above northern ones
    this.index = new (n * 4 > 65536 ? Uint32Array : Uint16Array)(n * 6);
    this.code4 = new Uint8Array(n * 4);
  }
  /** Again after a lost WebGL context, when the map has built its style anew. */
  attach(before) { if (!this.map.getLayer(this.id)) this.map.addLayer(this, before && this.map.getLayer(before) ? before : undefined); }
  /** The codes have changed. */
  update() { this.dirty = true; this.map.triggerRepaint(); }

  /** Where the map draws now: pixels of the middle of all places, pixels for one unit of the world. */
  _view() { const p = this.map.project(this.home); return { x: p.x, y: p.y, scale: 512 * 2 ** this.map.getZoom() }; }
  /** The visible places within r pixels: [{i, d}] */
  at(x, y, r) {
    const v = this._view(), out = [];
    for (let i = 0; i < this.n; i++) {
      if (this.codes[i] === HIDDEN || this.codes[i] === 255) continue;
      const d = Math.hypot(v.x + this.pos[i * 2] * v.scale - x, v.y + this.pos[i * 2 + 1] * v.scale - y);
      if (d <= r) out.push({ i, d });
    }
    return out;
  }

  onAdd() { this.gl = null; this.dirty = true; }
  onRemove(map, gl) {
    const s = this.gl;
    this.gl = null;
    if (!s || gl.isContextLost()) return;
    gl.deleteProgram(s.program); gl.deleteTexture(s.tex);
    for (const b of [s.fixed, s.code, s.index]) gl.deleteBuffer(b);
  }
  _init(gl) {
    const program = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(program, sh); gl.deleteShader(sh);
    }
    ['a_pos', 'a_corner', 'a_code'].forEach((a, j) => gl.bindAttribLocation(program, j, a));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`markers: ${gl.getProgramInfoLog(program)}`);
    const s = { program, tex: gl.createTexture(), fixed: gl.createBuffer(), code: gl.createBuffer(), index: gl.createBuffer(), u: {} };
    for (const u of ['u_origin', 'u_view', 'u_scale', 'u_size', 'u_icons']) s.u[u] = gl.getUniformLocation(program, u);
    const fixed = new Float32Array(this.n * 16);
    for (let q = 0; q < this.n * 4; q++) fixed.set([this.pos[(q >> 2) * 2], this.pos[(q >> 2) * 2 + 1], q & 1, (q >> 1) & 1], q * 4);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.fixed); gl.bufferData(gl.ARRAY_BUFFER, fixed, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.code); gl.bufferData(gl.ARRAY_BUFFER, this.code4.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.index.byteLength, gl.DYNAMIC_DRAW);
    const cv = document.createElement('canvas'), c = cv.getContext('2d');
    cv.width = CELL * CELLS; cv.height = CELL;
    this.images.forEach((img, j) => { if (img) c.drawImage(img, j * CELL + (CELL - ICON) / 2, (CELL - ICON) / 2, ICON, ICON); });
    gl.bindTexture(gl.TEXTURE_2D, s.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    cv.width = cv.height = 0;
    return s;
  }
  /** Which places, in which order: by state, then from north to south. */
  _sort() {
    const { codes, byLat, index, code4 } = this;
    let q = 0;
    for (const c of ORDER) for (let j = 0; j < byLat.length; j++) {
      const i = byLat[j], x = codes[i];
      if ((x & 15) !== c) continue;
      const a = i * 4;
      code4[a] = code4[a + 1] = code4[a + 2] = code4[a + 3] = x;
      index[q] = a; index[q + 1] = index[q + 3] = a + 1; index[q + 2] = index[q + 4] = a + 2; index[q + 5] = a + 3;
      q += 6;
    }
    this.count = q;
  }
  // The map puts its own state of WebGL back after this.
  render(gl) {
    if (gl.isContextLost()) return;
    const s = (this.gl ||= this._init(gl)), v = this._view(), box = this.map.getContainer(), zoom = this.map.getZoom();
    gl.bindVertexArray?.(null);
    gl.useProgram(s.program);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, s.index);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.code);
    if (this.dirty) {
      this.dirty = false;
      this._sort();
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.code4);
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, this.index.subarray(0, this.count));
    }
    if (!this.count) return;
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.fixed);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.uniform2f(s.u.u_origin, v.x, v.y); gl.uniform1f(s.u.u_scale, v.scale);
    gl.uniform2f(s.u.u_view, this.map.transform?.width || box.clientWidth, this.map.transform?.height || box.clientHeight);
    gl.uniform1fv(s.u.u_size, [0, 1, 2, 3, 4, 5].map((c) => sizeAt(c, zoom)));
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, s.tex); gl.uniform1i(s.u.u_icons, 0);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST); gl.disable(gl.CULL_FACE);
    gl.drawElements(gl.TRIANGLES, this.count, this.index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0);
    for (const a of [0, 1, 2]) gl.disableVertexAttribArray(a);
  }
}
