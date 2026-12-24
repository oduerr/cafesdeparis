// Shadows for scene3d.js, in a worker. For every cell of the model: the height below which there is shade.
//
// The GPU could march a ray per cell, but some phones need seconds for that. Here one sweep over the heights is
// enough. Seen from the sun, the cells lie one behind the other on lines. Along a line the edge of the shadow
// falls with the slope of the light and rises to the top of each cell that is higher:
//     shade(next) = max(shade(cell), height(cell)) - slope
// So each cell is touched once, however long the shadows are.
//
// in : {raw, ground, roof, N, n, base, s}   once: heights as in the tiles (N x N), the ground (n x n, m) and the
//                                     roofs of the model (n x n, cm over base, 0 = none)
//      {id, az, el, k, buffers}       k = 0.5, 1 or 2 values per cell and direction; buffers: old ones to use again
// out: {id, k, tops, light, ms}       RGBA8, (n k)²: tops: rg = solids, ba = trees, in 1/64 m over base - 20, high
//                                     byte first; light: rg on the ground, ba on the roof, solids and trees each

const LIFT = 12, RAD = Math.PI / 180;    // dm over the ground, as in the list
let base, full, half;                    // grids: {raw, turned, ground, roof, N, n, M, s}

onmessage = ({ data: d }) => {
  if (d.raw) return start(d);
  const t0 = performance.now(), size = (full.n * d.k) ** 2 * 4, [a, b] = d.buffers || [];
  const tops = new Uint32Array(a && a.byteLength === size ? a : size / 4), light = new Uint32Array(b && b.byteLength === size ? b : size / 4);
  if (d.k < 1) sweep(half ||= coarse(full), d.az, d.el, 1, tops, light); else sweep(full, d.az, d.el, d.k, tops, light);
  postMessage({ id: d.id, k: d.k, tops: tops.buffer, light: light.buffer, ms: performance.now() - t0 }, [tops.buffer, light.buffer]);
};

function start({ raw, ground, roof, N, n, base: b, s }) {
  base = b;
  // Light on a roof counts at its height in the model, or at that of the cell if it is higher: as in the still picture.
  const M = (N - n) >> 1, high = Float32Array.from(roof, (v, i) => (v ? Math.max(v / 10 + b * 10, raw[(((i / n) | 0) + M) * N + i % n + M] & 32767) + 5 : -1e4));
  full = grid(raw, Float32Array.from(ground, (v) => v * 10), high, N, n, s);
}

function grid(raw, ground, roof, N, n, s) {
  const M = (N - n) >> 1, turned = new Uint16Array(N * N);          // rows and columns exchanged: a sweep always runs along rows
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) turned[x * N + y] = raw[y * N + x];
  return { raw, turned, ground, roof, N, n, M, s };
}

/** Half as many cells per side, for the fastest level: the second highest of four, so that nothing grows much. */
function coarse(g) {
  const N = g.N / 2, n = g.n / 2, raw = new Uint16Array(N * N), ground = new Float32Array(n * n), roof = new Float32Array(n * n);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = y * 2 * g.N + x * 2, four = [g.raw[i], g.raw[i + 1], g.raw[i + g.N], g.raw[i + g.N + 1]].sort((a, b) => (b & 32767) - (a & 32767));
      raw[y * N + x] = four[1];
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * 2 * g.n + x * 2;
      ground[y * n + x] = g.ground[i];
      roof[y * n + x] = Math.max(g.roof[i], g.roof[i + 1], g.roof[i + g.n], g.roof[i + g.n + 1]);
    }
  }
  return grid(raw, ground, roof, N, n, g.s * 2);
}

function sweep({ raw, turned, ground, roof, N, n, M, s }, az, el, k, tops, light) {
  // Heights in dm. The sun is in the direction (x, y), y to the south; u = the longer one of the two axes.
  const x = Math.sin(az * RAD), y = -Math.cos(az * RAD), flip = Math.abs(x) > Math.abs(y);
  const du = flip ? x : y, dv = flip ? y : x, main = Math.abs(du), up = du > 0 ? 1 : -1;
  const h = flip ? turned : raw, bits = k >> 1, W = n * k, all = N * k, from = M * k, to = from + W;
  const lean = dv / main, drop = Math.tan(Math.max(el, 0.3) * RAD) * s * 10 / main / k;
  // Rows from the side of the sun; a line moves by -lean from row to row.
  const first = up > 0 ? all - 1 : 0, rows = up > 0 ? all - from : to;
  const ends = [0, Math.round(-lean * rows)], low = from - Math.max(...ends) - 1, count = W + Math.abs(ends[1]) + 3;
  const solid = new Float32Array(count).fill(-1e6), leaf = new Float32Array(count).fill(-1e6);
  const zero = base * 10 - 200;
  for (let i = 0; i < rows; i++) {
    const u = first - up * i, shift = Math.round(-lean * i) + low, line = (u >> bits) * N;       // v = j + shift
    const a = Math.max(0, -shift), b = Math.min(count, all - shift);
    const seen = u >= from && u < to;
    for (let j = a; j < b; j++) {
      const v = j + shift, w = h[line + (v >> bits)], z = w & 32767, tree = w > 32767;
      let so = solid[j], le = leaf[j];
      if (seen && v >= from && v < to) {
        const p = u - from, q = v - from, at = flip ? q * W + p : p * W + q, c = flip ? (q >> bits) * n + (p >> bits) : (p >> bits) * n + (q >> bits);
        const g = ground[c], r = roof[c], t = tree && z > le ? z : le;
        const A = so > g - 10 ? so : g - 10, B = t > g - 10 ? t : g - 10;
        let e = (A - zero) * 6.4, f = (B - zero) * 6.4;
        e = e < 0 ? 0 : e > 65535 ? 65535 : e | 0; f = f < 0 ? 0 : f > 65535 ? 65535 : f | 0;
        tops[at] = (e >> 8) | ((e & 255) << 8) | ((f >> 8) << 16) | ((f & 255) << 24);
        light[at] = lit(g + LIFT - A) | (lit(g + LIFT - B) << 8) | (lit(r - A) << 16) | (lit(r - B) << 24);
      }
      if (tree) { if (z > le) le = z; } else if (z > so) so = z;
      solid[j] = so - drop; leaf[j] = le - drop;
    }
  }
}

/** 0 = 12 cm below the edge of the shadow, 255 = 12 cm over it. */
function lit(d) {
  if (d >= 1.2) return 255;
  if (d <= -1.2) return 0;
  const t = d / 2.4 + 0.5;
  return (t * t * (3 - 2 * t) * 255) | 0;
}
