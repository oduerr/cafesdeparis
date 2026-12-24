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
/** Curves for drawChair, one value for each half degree: skyline (all, median), roofs (solid, median), band (the highest of the five). */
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

/** Roofs, windows and trees for all directions; only new when the place, the size or the leaves change. */
function backdrop(cache, c, L, dpr, leaves) {
  const key = [L.w, L.h, L.hx.toFixed(3), L.vy.toFixed(3), L.horizon, leaves, dpr].join();
  if (cache.key === key && cache.of === c) return cache.canvas;
  cache.key = key; cache.of = c;
  const cv = (cache.canvas ||= document.createElement('canvas')), W = (AZ_MAX - AZ_MIN) * L.hx;
  cv.width = Math.round(W * dpr); cv.height = Math.round(L.h * dpr);
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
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
  return cv;
}

function star(g, x, y, r) {
  g.beginPath();
  for (let q = 0; q < 24; q++) { const a = (q * Math.PI) / 12, d = q % 2 ? r * 0.74 : r; g[q ? 'lineTo' : 'moveTo'](x + Math.cos(a) * d, y + Math.sin(a) * d); }
  g.closePath();
}

/**
 * Draws the view and returns its layout (for dragging the time).
 * curves: see curves(); path: [{az, el, min, state, label}], state = sun | tree | shade | night;
 * now: {az, el, state}; theme: {leaves, cloudy, words: [east, south, west], top, bottom, w, h, camera, cache}
 */
export function drawChair(canvas, { curves: c, path, now, theme }) {
  const { w = canvas.clientWidth, h = canvas.clientHeight } = theme, dpr = Math.min(2, devicePixelRatio || 1);
  if (!w || !h) return null;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const g = canvas.getContext('2d', { alpha: false }), L = layout(w, h, { path, curves: c, top: theme.top, bottom: theme.bottom, az: theme.hold ? null : now.az, camera: theme.camera });
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  // sky
  const d = clamp(now.el / 6, -1, 1), hi = clamp((now.el - 6) / 16, 0, 1);
  const tone = (t) => (d < 0 ? mix(t[1], t[0], -d) : mix(t[1], t[2], Math.max(d * 0.45, hi)));
  const sky = g.createLinearGradient(0, 0, 0, L.horizon);
  sky.addColorStop(0, theme.cloudy && d > 0 ? mix(DULL[0], DULL[0], 0) : tone(ZENITH)); sky.addColorStop(1, theme.cloudy && d > 0 ? mix(DULL[1], DULL[1], 0) : tone(LOW));
  g.fillStyle = sky; g.fillRect(0, 0, w, L.horizon + 1); // the pavement covers the rest: large fills are what costs on a phone
  const sx = L.X(now.az), sy = L.Y(now.el), lit = now.state === 'sun', up = now.state !== 'night';
  if (up && !theme.cloudy) {
    const far = Math.max(w, h) * 0.42, glow = g.createRadialGradient(sx, sy, 0, sx, sy, far), x0 = Math.max(0, sx - far), y0 = Math.max(0, sy - far);
    glow.addColorStop(0, 'rgba(255,244,200,.85)'); glow.addColorStop(0.25, 'rgba(255,236,170,.32)'); glow.addColorStop(1, 'rgba(255,236,170,0)');
    g.fillStyle = glow; g.fillRect(x0, y0, Math.min(w, sx + far) - x0, Math.min(L.horizon, sy + far) - y0);
  }
  // the street: drawn once, then only the visible part is copied, pixel for pixel
  const street = backdrop((theme.cache ||= {}), c, L, dpr, theme.leaves), cut = clamp(Math.round(-L.X(AZ_MIN) * dpr), 0, Math.max(0, street.width - canvas.width));
  const wide = Math.min(canvas.width, street.width), high = Math.min(canvas.height, Math.ceil((L.horizon + 1) * dpr));
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.drawImage(street, cut, 0, wide, high, 0, 0, wide, high);
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  // pavement
  const floor = g.createLinearGradient(0, L.horizon, 0, h);
  floor.addColorStop(0, '#b9b4ac'); floor.addColorStop(1, '#dcd6ca');
  g.fillStyle = floor; g.fillRect(0, L.horizon, w, h - L.horizon);
  g.fillStyle = 'rgba(70,72,92,.35)'; g.fillRect(0, L.horizon, w, 2);
  // light: dark at night, dull in shade
  const night = clamp((4 - now.el) / 8, 0, 0.62);
  if (night) { g.fillStyle = `rgba(20,26,72,${night})`; g.fillRect(0, 0, w, h); }

  // the run of the sun: dotted where it is hidden, a wide yellow band where the list says "sun"
  const pts = path.filter((p) => p.el > -0.5);
  g.lineCap = 'round'; g.lineJoin = 'round';
  const run = (test, draw) => { for (let a = 0; a < pts.length; a++) { if (!test(pts[a])) continue; let b = a; while (b + 1 < pts.length && test(pts[b + 1])) b++; draw(a, b); a = b; } };
  const trace = (a, b) => { g.beginPath(); for (let q = a; q <= b; q++) g[q > a ? 'lineTo' : 'moveTo'](L.X(pts[q].az), L.Y(pts[q].el)); if (a === b) g.lineTo(L.X(pts[a].az) + 0.1, L.Y(pts[a].el)); };
  g.setLineDash([0.1, 8]);
  for (const [col, lw] of [['rgba(20,34,77,.5)', 5.4], ['#fff', 3.6]]) { g.strokeStyle = col; g.lineWidth = lw; trace(0, pts.length - 1); g.stroke(); }
  g.setLineDash([]);
  run((p) => p.state === 'tree', (a, b) => { for (const [col, lw] of [['rgba(255,255,255,.9)', 7], ['#6f9a4d', 4]]) { g.strokeStyle = col; g.lineWidth = lw; trace(a, b); g.stroke(); } });
  run((p) => p.state === 'sun', (a, b) => { for (const [col, lw] of [[INK, 10], [SUN, 7]]) { g.strokeStyle = col; g.lineWidth = lw; trace(a, Math.min(pts.length - 1, b)); g.stroke(); } });
  // hours
  g.font = "700 16px Archivo, 'Helvetica Neue', Arial, sans-serif"; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  let used = -99;
  for (const p of pts) {
    if (!p.label) continue;
    const x = L.X(p.az), y = L.Y(p.el);
    if (x < 14 || x > w - 14 || x - used < 27 || Math.hypot(x - sx, y - 16 - sy) < 32) continue;
    used = x;
    g.lineWidth = 4; g.strokeStyle = 'rgba(255,255,255,.92)'; g.strokeText(p.label, x, y - 12);
    g.fillStyle = INK; g.fillText(p.label, x, y - 12);
  }
  // the sun itself; behind a roof only its outline shows
  if (up) {
    const r = clamp(Math.min(w, h) * 0.055, 17, 30);
    star(g, sx, sy, r + 2); g.lineWidth = 2.4;
    if (lit) { g.fillStyle = theme.cloudy ? '#eef0f6' : SUN; g.strokeStyle = theme.cloudy ? '#5a678f' : INK; g.fill(); g.stroke(); if (!theme.cloudy) { g.fillStyle = '#fff3b8'; g.beginPath(); g.arc(sx, sy, r * 0.45, 0, 7); g.fill(); } }
    else { g.fillStyle = now.state === 'tree' ? 'rgba(255,226,120,.75)' : 'rgba(255,255,255,.42)'; g.strokeStyle = 'rgba(20,34,77,.85)'; g.setLineDash([4, 3.4]); g.fill(); g.stroke(); g.setLineDash([]); }
  }
  // compass words on the pavement
  g.font = "700 15px Archivo, 'Helvetica Neue', Arial, sans-serif"; g.textBaseline = 'middle';
  [90, 180, 270].forEach((a, q) => { const x = L.X(a); if (x > 24 && x < w - 24) { g.fillStyle = night > 0.3 ? '#fff' : INK; g.fillText(theme.words[q], x, L.horizon + 14); } });
  // your table: bright with a shadow of the cup in the sun, dull in the shade
  const ground = h - theme.bottom, room = ground - L.horizon;
  if (room > 50) {
    const cx = w / 2, ry = (room - 32) / 2, cy = ground - ry - 3, rx = Math.min(190, w * 0.36, ry * 6), bright = lit && !theme.cloudy;
    g.save(); g.beginPath(); g.rect(0, L.horizon, w, h); g.clip();
    g.fillStyle = 'rgba(30,34,66,.22)'; g.beginPath(); g.ellipse(cx, cy + 8, rx * 1.04, ry, 0, 0, 7); g.fill();
    g.fillStyle = night > 0.3 ? '#5a6188' : bright ? '#fffaf0' : '#cfd3e0'; g.strokeStyle = night > 0.3 ? '#8f98bf' : bright ? '#d9b75a' : '#8d96b4'; g.lineWidth = 3;
    g.beginPath(); g.ellipse(cx, cy, rx, ry, 0, 0, 7); g.fill(); g.stroke();
    const k = Math.min(1, ry / 26), away = clamp(Math.sin((now.az - L.mid) * 0.01745), -1, 1);
    if (bright) { g.fillStyle = 'rgba(40,48,96,.32)'; g.beginPath(); g.ellipse(cx - away * 26 * k, cy + 3 * k, 24 * k, 7 * k, 0, 0, 7); g.fill(); }
    g.fillStyle = '#fff'; g.strokeStyle = '#39456f'; g.lineWidth = 1.8;
    g.beginPath(); g.ellipse(cx, cy, 22 * k, 7 * k, 0, 0, 7); g.fill(); g.stroke();
    g.beginPath(); g.moveTo(cx - 13 * k, cy - 17 * k); g.quadraticCurveTo(cx - 11 * k, cy + 2 * k, cx, cy + 2 * k); g.quadraticCurveTo(cx + 11 * k, cy + 2 * k, cx + 13 * k, cy - 17 * k); g.closePath(); g.fill(); g.stroke();
    g.beginPath(); g.arc(cx + 15 * k, cy - 10 * k, 5 * k, -1.6, 1.7); g.stroke();
    g.fillStyle = '#5b3a26'; g.beginPath(); g.ellipse(cx, cy - 17 * k, 13 * k, 4 * k, 0, 0, 7); g.fill(); g.stroke();
    g.restore();
  }
  return L;
}
