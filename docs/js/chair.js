// "From the chair": what somebody sees who sits on the terrace. 2D canvas, drawn from the horizon profiles only,
// so it always says the same as the list: the edge of the roofs is the median of the five points of the terrace,
// and the sun stands above it exactly when at least three of the five points are lit (model.js, classify).

/** The five profiles at one azimuth in degrees, sorted: at(az) → {solid: [5], all: [5]}; Infinity = always blocked. */
export function profiles(model, i) {
  const { nPoints, quant } = model.meta, H = model.H, base = i * nPoints * model.stride;
  const out = { solid: new Float64Array(nPoints), all: new Float64Array(nPoints) };
  return (az) => {
    const { b, f, near } = model.bin(az); // the same steps as pointState() in model.js
    for (let p = 0; p < nPoints; p++) {
      const s = base + p * model.stride + model.solid, a = base + p * model.stride + model.all;
      const vs = H[s + near] === 255 ? Infinity : (H[s + b] + (H[s + b + 1] - H[s + b]) * f) * quant;
      const va = H[a + near] === 255 ? Infinity : (H[a + b] + (H[a + b + 1] - H[a + b]) * f) * quant;
      out.solid[p] = vs; out.all[p] = Math.max(vs, va);
    }
    out.solid.sort(); out.all.sort();
    return out;
  };
}

export const AZ_MIN = 48, AZ_MAX = 312, AZ_STEP = 0.5;
/** Curves for Chair.draw, one value for each half degree: skyline (all, median), roofs (solid, median), band (the highest of the five). */
export function curves(model, i) {
  const at = profiles(model, i), n = (AZ_MAX - AZ_MIN) / AZ_STEP + 1, mid = model.meta.nPoints >> 1;
  const skyline = new Float32Array(n), roofs = new Float32Array(n), band = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const { solid, all } = at(AZ_MIN + j * AZ_STEP);
    skyline[j] = all[mid]; roofs[j] = solid[mid]; band[j] = all[all.length - 1];
  }
  return { skyline, roofs, band };
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mix = (a, b, f) => `rgb(${a.map((x, j) => Math.round(x + (b[j] - x) * f))})`;
const ZENITH = [[24, 33, 78], [64, 92, 158], [92, 156, 222]], LOW = [[62, 66, 122], [247, 190, 128], [216, 235, 248]], DULL = [[150, 160, 180], [205, 211, 221]];
const INK = '#14224d', SUN = '#ffc91f';

/** Where things are on the canvas. One degree is wider than high at most by a little: it must look like a street, not like a chart. */
export function layout(w, h, { path, curves: c, top = 0, bottom = 0, az, camera }) {
  const day = path.filter((p) => p.el > 0), first = day.length ? day[0].az : 120, last = day.length ? day[day.length - 1].az : 240;
  const noon = Math.max(10, ...day.map((p) => p.el));
  const seen = [...c.skyline].filter((x, j) => { const a = AZ_MIN + j * AZ_STEP; return x < 64 && a > first - 8 && a < last + 8; }).sort((a, b) => a - b);
  const high = seen.length ? seen[Math.floor(seen.length * 0.85)] : 40;
  const eTop = clamp(Math.max(noon + 12, high + 7), 34, 80);
  const foot = clamp(h * 0.16, 26, 112), horizon = h - bottom - foot, vy = (horizon - top) / eTop;
  let hx = Math.max(w / (last - first + 22), vy * 0.42);
  hx = Math.max(Math.min(hx, vy * 1.25), w / (AZ_MAX - AZ_MIN));
  const half = w / 2 / hx, lo = AZ_MIN + half, hi = AZ_MAX - half;
  let mid = (first + last) / 2;
  if (last - first + 12 > 2 * half) mid = camera ?? az ?? mid; // the day is wider than the view: look towards the sun
  if (last - first + 12 > 2 * half && az != null) mid = clamp(mid, az - half * 0.5, az + half * 0.5);
  mid = clamp(mid, lo, Math.max(lo, hi));
  return { w, h, horizon, vy, hx, mid, eTop, X: (a) => w / 2 + (a - mid) * hx, Y: (e) => horizon - e * vy, azAt: (x) => mid + (x - w / 2) / hx };
}

/** Roofs, windows and trees for all directions, and the pavement; only new when the place, the size or the leaves change. */
function street(g, W, c, L, leaves) {
  const x = (j) => j * AZ_STEP * L.hx, y = (e) => (e > 90 ? -20 : L.horizon - e * L.vy), n = c.skyline.length;
  const shape = (v) => { g.beginPath(); g.moveTo(0, L.horizon); for (let j = 0; j < n; j++) g.lineTo(x(j), y(v[j])); g.lineTo(W, L.horizon); g.closePath(); };
  // where only a part of the terrace is in shade
  const soft = new Float32Array(n);
  for (const f of [0.2, 0.4, 0.6, 0.8, 1]) { // several thin layers: a haze and not a tower
    for (let j = 0; j < n; j++) { let v = 0; for (let q = -5; q <= 5; q++) { const o = clamp(j + q, 0, n - 1), a = Math.min(90, c.skyline[o]); v += a + (Math.min(90, c.band[o]) - a) * f; } soft[j] = v / 11; }
    shape(soft); g.fillStyle = 'rgba(112,124,164,.065)'; g.fill();
  }
  // trees: what stands higher than the roofs behind them
  const tree = new Path2D();
  let any = false;
  tree.moveTo(0, L.horizon);
  for (let j = 0; j < n; j++) { any ||= c.skyline[j] > c.roofs[j] + 0.4; tree.lineTo(x(j), y(c.skyline[j])); }
  tree.lineTo(W, L.horizon); tree.closePath();
  if (any) {
    g.save(); g.clip(tree);
    g.fillStyle = leaves ? '#5f8f4e' : 'rgba(126,112,98,.2)'; g.fillRect(0, 0, W, L.h);
    let r = 7; // fixed "random" numbers: the picture must not flicker
    const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
    for (let j = 0; j < n; j++) {
      const a = c.skyline[j], b = c.roofs[j];
      if (!(a > b + 0.4)) continue;
      const y0 = y(Math.min(a, 85)), y1 = y(Math.max(0, b));
      if (leaves) for (let q = 0; q < 4; q++) {
        g.fillStyle = ['rgba(150,186,98,.55)', 'rgba(44,96,58,.4)', 'rgba(188,210,120,.38)'][Math.floor(rnd() * 3)];
        g.beginPath(); g.arc(x(j) + rnd() * 8 - 4, y0 + rnd() * (y1 - y0), 3 + rnd() * 6, 0, 7); g.fill();
      }
    }
    if (!leaves) { // bare trees: a trunk every few degrees; only what rises above the roofs stays visible
      g.strokeStyle = 'rgba(78,64,58,.62)'; g.lineCap = 'round';
      const twig = (x0, y0, dir, len, wide) => {
        const x1 = x0 + Math.sin(dir) * len, y1 = y0 - Math.cos(dir) * len;
        g.lineWidth = wide; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
        if (wide > 0.55 && len > 5) { const more = rnd() < 0.55 ? 3 : 2; for (let q = 0; q < more; q++) twig(x1, y1, dir + (q - (more - 1) / 2) * (0.5 + rnd() * 0.35) + rnd() * 0.24 - 0.12, len * (0.68 + rnd() * 0.16), wide * 0.64); }
      };
      for (let j = 6; j < n; j += 17 + Math.floor(rnd() * 12)) {
        if (!(c.skyline[j] > c.roofs[j] + 1)) continue;
        const high = Math.min(L.horizon + 10, (Math.min(c.skyline[j], 74)) * L.vy);
        twig(x(j), L.horizon, rnd() * 0.12 - 0.06, high * 0.3, clamp(high / 44, 2.4, 9));
      }
    }
    g.restore();
  }
  // houses: light stone below, zinc on top. Rows of windows at equal parts of the height give the perspective of a street by themselves.
  g.save();
  shape(c.roofs); g.clip();
  const stone = g.createLinearGradient(0, L.horizon - 60 * L.vy, 0, L.horizon);
  stone.addColorStop(0, '#d9c7a1'); stone.addColorStop(1, '#efe2c6');
  g.fillStyle = stone; g.fillRect(0, -20, W, L.h + 20);
  const s = new Float32Array(n); // even height of the houses, without chimneys
  for (let j = 0; j < n; j++) { const v = []; for (let q = -9; q <= 9; q += 3) v.push(Math.min(68, c.roofs[clamp(j + q, 0, n - 1)])); s[j] = v.sort((a, b) => a - b)[3]; }
  const line = (f, shift = 0) => { g.beginPath(); for (let j = 0; j < n; j++) g[j ? 'lineTo' : 'moveTo'](x(j), L.horizon - s[j] * L.vy * f + shift); };
  const eaves = (v) => (v > 58 ? 1.5 : 0.84); // of a wall close by the roof is not visible
  g.beginPath(); for (let j = 0; j < n; j++) g[j ? 'lineTo' : 'moveTo'](x(j), L.horizon - s[j] * L.vy * eaves(s[j]));
  g.lineTo(W, -30); g.lineTo(0, -30); g.closePath(); g.fillStyle = '#8492b4'; g.fill();
  g.strokeStyle = 'rgba(96,82,58,.5)'; g.lineWidth = 1.6; g.beginPath(); for (let j = 0; j < n; j++) g[j ? 'lineTo' : 'moveTo'](x(j), L.horizon - s[j] * L.vy * eaves(s[j])); g.stroke();
  g.strokeStyle = 'rgba(120,100,68,.28)'; g.lineWidth = 1;
  for (const f of [0.2, 0.36, 0.52, 0.68]) { line(f); g.stroke(); }
  for (let a = 0; a < n - 1;) {
    const h0 = s[Math.floor(a)], wide = clamp(Math.tan(Math.min(h0, 62) * 0.01745) * 5.4, 1.1, 9) / AZ_STEP; // near houses have wide windows
    const j = Math.floor(a + wide / 2);
    if (j < n && h0 > 7) {
      const hh = s[j] * L.vy, ww = Math.max(1.4, wide * AZ_STEP * L.hx * 0.36), cx = x(a + wide / 2);
      for (const f of [0.235, 0.395, 0.555, 0.715]) { g.fillStyle = f < 0.3 ? 'rgba(74,86,122,.62)' : 'rgba(74,86,122,.5)'; g.fillRect(cx - ww / 2, L.horizon - hh * (f + 0.095), ww, hh * 0.095); }
      if (s[j] > 58) g.fillRect(cx - ww / 2, L.horizon - hh * 0.97, ww, hh * 0.095);
      else { g.fillStyle = 'rgba(236,240,250,.6)'; g.fillRect(cx - ww * 0.4, L.horizon - hh * 0.93, ww * 0.8, hh * 0.055); } // dormers
      g.fillStyle = 'rgba(48,56,86,.5)'; g.fillRect(cx - ww * 0.8, L.horizon - hh * 0.145, ww * 1.6, hh * 0.145); // shops
    }
    a += wide;
  }
  g.restore();
  g.strokeStyle = 'rgba(60,62,86,.75)'; g.lineWidth = 1.6; g.lineJoin = 'round';
  g.beginPath(); let up = false;
  for (let j = 0; j < n; j++) { const v = c.roofs[j]; if (v > 90) { up = false; continue; } g[up ? 'lineTo' : 'moveTo'](x(j), y(v)); up = true; }
  g.stroke();
  const floor = g.createLinearGradient(0, L.horizon, 0, L.h);
  floor.addColorStop(0, '#b9b4ac'); floor.addColorStop(1, '#dcd6ca');
  g.fillStyle = floor; g.fillRect(0, L.horizon, W, L.h - L.horizon);
  g.fillStyle = 'rgba(70,72,92,.35)'; g.fillRect(0, L.horizon, W, 2);
}

function star(g, x, y, r) {
  g.beginPath();
  for (let q = 0; q < 24; q++) { const a = (q * Math.PI) / 12, d = q % 2 ? r * 0.74 : r; g[q ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, y + Math.sin(a) * d); }
  g.closePath();
}

const FONT = "Archivo, 'Helvetica Neue', Arial, sans-serif";
const SKY_H = 128, GLOW = 256; // small pictures that are stretched: a gradient does not need more

/**
 * The view as a stack of pictures. A new time moves them; it paints only the small ones that really change (the sun, the cup),
 * because painting the whole view for each step was too much for some phones.
 */
export class Chair {
  constructor(box) {
    this.box = box;
    this.keys = {};
    this.at = {};
    const el = (name, tag = 'canvas', to = box) => { const e = this[name] = document.createElement(tag); e.setAttribute('aria-hidden', 'true'); to.append(e); return e; };
    el('air', 'div').style.overflow = 'hidden';
    el('sky', 'canvas', this.air); el('glow', 'canvas', this.air);
    el('street'); el('night', 'div'); el('run'); el('sun'); el('words', 'div'); el('table');
    this.night.style.background = 'rgb(20,26,72)';
    for (const e of [this.glow, this.street, this.run, this.sun, this.words]) e.style.willChange = 'transform';
  }
  /** Paints one picture again if its key is new. */
  paint(name, w, h, dpr, key, draw) {
    key = `${key}|${w}|${h}|${dpr}`;
    if (this.keys[name] === key) return;
    this.keys[name] = key;
    const cv = this[name];
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); // also clears it
    this.style(name, 'width', `${name === 'sky' ? this.w : w}px`); this.style(name, 'height', `${name === 'sky' ? this.high : h}px`);
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw(g);
  }
  style(name, prop, value) { const id = `${name}.${prop}`; if (this.at[id] !== value) this[name].style[prop] = this.at[id] = value; }
  move(name, x, y, more = '') { this.style(name, 'transform', `translate(${+x.toFixed(2)}px,${+y.toFixed(2)}px)${more}`); }
  destroy() { for (const e of this.box.querySelectorAll('canvas')) e.width = e.height = 0; this.box.innerHTML = ''; } // Safari keeps the memory of a canvas until its size is 0

  /**
   * Shows the view and returns its layout (for dragging the time).
   * curves: see curves(); path: [{az, el, min, state, label}], state = sun | tree | shade | night;
   * now: {az, el, state}; theme: {leaves, cloudy, words: [east, south, west], top, bottom, w, h, camera, hold}
   */
  draw({ curves: c, path, now, theme }) {
    const { w, h } = theme, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || !h) return null;
    const L = layout(w, h, { path, curves: c, top: theme.top, bottom: theme.bottom, az: theme.hold ? null : now.az, camera: theme.camera });
    if (this.of !== c || this.path !== path) { this.of = c; this.path = path; this.turn = (this.turn || 0) + 1; }
    const W = (AZ_MAX - AZ_MIN) * L.hx, left = Math.round(L.X(AZ_MIN) * dpr) / dpr, size = `${L.hx.toFixed(3)},${L.vy.toFixed(3)},${L.horizon},${this.turn}`;
    // sky
    const d = clamp(now.el / 6, -1, 1), hi = clamp((now.el - 6) / 16, 0, 1);
    const tone = (t) => (d < 0 ? mix(t[1], t[0], -d) : mix(t[1], t[2], Math.max(d * 0.45, hi)));
    const dull = theme.cloudy && d > 0, up = now.state !== 'night', lit = now.state === 'sun', sx = L.X(now.az), sy = L.Y(now.el);
    const high = dull ? mix(DULL[0], DULL[0], 0) : tone(ZENITH), low = dull ? mix(DULL[1], DULL[1], 0) : tone(LOW);
    this.style('air', 'width', `${w}px`); this.style('air', 'height', `${L.horizon + 1}px`);
    this.w = w; this.high = L.horizon + 1; // the sky is stretched to this
    this.paint('sky', 2, SKY_H, 1, `${high}${low}|${w}|${L.horizon}`, (g) => { const sky = g.createLinearGradient(0, 0, 0, SKY_H); sky.addColorStop(0, high); sky.addColorStop(1, low); g.fillStyle = sky; g.fillRect(0, 0, 2, SKY_H); });
    this.style('glow', 'visibility', up && !theme.cloudy ? '' : 'hidden');
    this.paint('glow', GLOW, GLOW, 1, '', (g) => {
      const glow = g.createRadialGradient(GLOW / 2, GLOW / 2, 0, GLOW / 2, GLOW / 2, GLOW / 2);
      glow.addColorStop(0, 'rgba(255,244,200,.85)'); glow.addColorStop(0.25, 'rgba(255,236,170,.32)'); glow.addColorStop(1, 'rgba(255,236,170,0)');
      g.fillStyle = glow; g.fillRect(0, 0, GLOW, GLOW);
    });
    const far = Math.max(w, h) * 0.42;
    this.move('glow', sx - far, sy - far, ` scale(${(far * 2 / GLOW).toFixed(4)})`);
    // the street with the pavement
    this.paint('street', W, h, dpr, `${size},${theme.leaves}`, (g) => street(g, W, c, L, theme.leaves));
    this.move('street', left, 0);
    // light: dark at night
    const night = clamp((4 - now.el) / 8, 0, 0.62), dark = night > 0.3;
    this.style('night', 'width', `${w}px`); this.style('night', 'height', `${h}px`); this.style('night', 'opacity', night.toFixed(3)); this.style('night', 'visibility', night ? '' : 'hidden');

    // the run of the sun with the hours; an hour that would touch the sun or the edge is left out
    const pts = path.filter((p) => p.el > -0.5), hours = [];
    let used = -99;
    for (const p of pts) {
      if (!p.label) continue;
      const x = L.X(p.az), y = L.Y(p.el);
      if (x < 14 || x > w - 14 || x - used < 27 || Math.hypot(x - sx, y - 16 - sy) < 32) continue;
      used = x;
      hours.push(p);
    }
    this.paint('run', W, L.horizon + 12, dpr, `${size},${hours.map((p) => p.label)}`, (g) => arc(g, pts, hours, (a) => (a - AZ_MIN) * L.hx, L.Y));
    this.move('run', left, 0);
    // the sun itself; behind a roof only its outline shows
    const r = clamp(Math.min(w, h) * 0.055, 17, 30), m = Math.ceil(r + 5);
    this.style('sun', 'visibility', up ? '' : 'hidden');
    this.paint('sun', 2 * m, 2 * m, dpr, `${r},${now.state},${theme.cloudy}`, (g) => sun(g, m, r, now.state, theme.cloudy));
    this.move('sun', sx - m, sy - m);
    // compass words on the pavement
    const named = `${size},${theme.words}`;
    if (this.keys.words !== named) {
      this.keys.words = named;
      this.words.innerHTML = '';
      [90, 180, 270].forEach((a, q) => { const s = document.createElement('span'); s.textContent = theme.words[q]; s.style.left = `${(a - AZ_MIN) * L.hx}px`; this.words.append(s); });
    }
    this.move('words', left, L.horizon + 14);
    this.style('words', 'color', dark ? '#fff' : INK);
    [90, 180, 270].forEach((a, q) => { const x = L.X(a), s = this.words.children[q], v = x > 24 && x < w - 24 ? '' : 'hidden'; if (s.style.visibility !== v) s.style.visibility = v; });
    // your table: bright with a shadow of the cup in the sun, dull in the shade
    const ground = h - theme.bottom, room = ground - L.horizon;
    this.style('table', 'visibility', room > 50 ? '' : 'hidden');
    if (room > 50) {
      const ry = (room - 32) / 2, rx = Math.min(190, w * 0.36, ry * 6), k = Math.min(1, ry / 26), tw = 2 * Math.ceil(rx * 1.04 + 3), th = Math.ceil(room + 12), bright = lit && !theme.cloudy;
      const shift = bright ? Math.round(clamp(Math.sin((now.az - L.mid) * 0.01745), -1, 1) * 26 * k * dpr) / dpr : 0;
      this.paint('table', tw, th, dpr, `${rx},${ry},${bright},${dark},${shift}`, (g) => table(g, tw / 2, room - ry - 3, rx, ry, k, bright, dark, shift));
      this.move('table', w / 2 - tw / 2, L.horizon);
    }
    return L;
  }
}

/** Dotted where the sun is hidden, a wide yellow band where the list says "sun". */
function arc(g, pts, hours, X, Y) {
  g.lineCap = 'round'; g.lineJoin = 'round';
  const run = (test, draw) => { for (let a = 0; a < pts.length; a++) { if (!test(pts[a])) continue; let b = a; while (b + 1 < pts.length && test(pts[b + 1])) b++; draw(a, b); a = b; } };
  const trace = (a, b) => { g.beginPath(); for (let q = a; q <= b; q++) g[q > a ? 'lineTo' : 'moveTo'](X(pts[q].az), Y(pts[q].el)); if (a === b) g.lineTo(X(pts[a].az) + 0.1, Y(pts[a].el)); };
  g.setLineDash([0.1, 8]);
  if (pts.length) for (const [col, lw] of [['rgba(20,34,77,.5)', 5.4], ['#fff', 3.6]]) { g.strokeStyle = col; g.lineWidth = lw; trace(0, pts.length - 1); g.stroke(); }
  g.setLineDash([]);
  run((p) => p.state === 'tree', (a, b) => { for (const [col, lw] of [['rgba(255,255,255,.9)', 7], ['#6f9a4d', 4]]) { g.strokeStyle = col; g.lineWidth = lw; trace(a, b); g.stroke(); } });
  run((p) => p.state === 'sun', (a, b) => { for (const [col, lw] of [[INK, 10], [SUN, 7]]) { g.strokeStyle = col; g.lineWidth = lw; trace(a, b); g.stroke(); } });
  g.font = `700 16px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  for (const p of hours) {
    const x = X(p.az), y = Y(p.el);
    g.lineWidth = 4; g.strokeStyle = 'rgba(255,255,255,.92)'; g.strokeText(p.label, x, y - 12);
    g.fillStyle = INK; g.fillText(p.label, x, y - 12);
  }
}
function sun(g, m, r, state, cloudy) {
  star(g, m, m, r + 2); g.lineWidth = 2.4;
  if (state === 'sun') { g.fillStyle = cloudy ? '#eef0f6' : SUN; g.strokeStyle = cloudy ? '#5a678f' : INK; g.lineJoin = 'round'; g.fill(); g.stroke(); if (!cloudy) { g.fillStyle = '#fff3b8'; g.beginPath(); g.arc(m, m, r * 0.45, 0, 7); g.fill(); } }
  else { g.fillStyle = state === 'tree' ? 'rgba(255,226,120,.75)' : 'rgba(255,255,255,.42)'; g.strokeStyle = 'rgba(20,34,77,.85)'; g.lineCap = g.lineJoin = 'round'; g.setLineDash([4, 3.4]); g.fill(); g.stroke(); }
}
function table(g, cx, cy, rx, ry, k, bright, dark, shift) {
  g.fillStyle = 'rgba(30,34,66,.22)'; g.beginPath(); g.ellipse(cx, cy + 8, rx * 1.04, ry, 0, 0, 7); g.fill();
  g.fillStyle = dark ? '#5a6188' : bright ? '#fffaf0' : '#cfd3e0'; g.strokeStyle = dark ? '#8f98bf' : bright ? '#d9b75a' : '#8d96b4'; g.lineWidth = 3;
  g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, 7); g.fill(); g.stroke();
  if (bright) { g.fillStyle = 'rgba(40,48,96,.32)'; g.beginPath(); g.ellipse(cx - shift, cy + 3 * k, 24 * k, 7 * k, 0, 0, 7); g.fill(); }
  g.lineCap = g.lineJoin = 'round';
  g.fillStyle = '#fff'; g.strokeStyle = '#39456f'; g.lineWidth = 1.8;
  g.beginPath(); g.ellipse(cx, cy, 22 * k, 7 * k, 0, 0, 7); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(cx - 13 * k, cy - 17 * k); g.quadraticCurveTo(cx - 11 * k, cy + 2 * k, cx, cy + 2 * k); g.quadraticCurveTo(cx + 11 * k, cy + 2 * k, cx + 13 * k, cy - 17 * k); g.closePath(); g.fill(); g.stroke();
  g.beginPath(); g.arc(cx + 15 * k, cy - 10 * k, 5 * k, -1.6, 1.7); g.stroke();
  g.fillStyle = '#5b3a26'; g.beginPath(); g.ellipse(cx, cy - 17 * k, 13 * k, 4 * k, 0, 0, 7); g.fill(); g.stroke();
}
