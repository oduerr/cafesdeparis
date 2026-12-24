// Worker of scene3d.js: turns a cut-out of the height raster into a clean model of the place.
//
// The raster has 0.79 m cells, so a plain height mesh shows wavy walls and torn eaves. Here:
//  1. cells become ground, tree or roof; roofs are split where the height jumps,
//  2. the borders between the parts are traced and replaced by straight lines (Douglas-Peucker,
//     then each line is fitted to the border cells it stands for),
//  3. the corners of the cells move onto these lines. So every wall is flat and vertical, and the
//     roof next to it ends exactly there,
//  4. heights are smoothed inside one part only, and eaves along their wall.
// The raw heights go back untouched: they cast the shadows and stop the rays of the sun.
//
// in : {tiles: [{x, y, buffer}], N, n, s, fx, fy, radius}
//      buffer: LAYOUT of shadow-worker.js; x,y: place of the tile in the N x N window, in cells;
//      n: inner window that becomes the model; s: metres per cell; fx,fy: the terrace in the window
// out: {raw, base, mesh, index, chunks, rings, lines, trees, ground, stats}

const S = 512;

self.onmessage = (e) => {
  try {
    const out = build(e.data);
    self.postMessage(out, [out.raw.buffer, out.mesh, out.index.buffer, out.lines.buffer, out.trees.buffer, out.ground.buffer]);
  } catch (err) {
    self.postMessage({ error: String((err && err.stack) || err) });
  }
};

function build({ tiles, N, n, s, fx, fy, radius }) {
  const t0 = performance.now();
  // ---- raster -------------------------------------------------------------------------
  const raw = new Uint16Array(N * N);              // packed as in the tiles; 0 = no data
  const terrain = new Float32Array(N * N);
  for (const { x: ox, y: oy, buffer } of tiles) {
    const v = new Uint16Array(buffer, 0, S * S), g = new Uint16Array(buffer, S * S * 2, (S / 4) ** 2);
    for (let y = Math.max(0, oy); y < Math.min(N, oy + S); y++) {
      for (let x = Math.max(0, ox); x < Math.min(N, ox + S); x++) {
        const tx = x - ox, ty = y - oy;
        raw[y * N + x] = v[ty * S + tx];
        terrain[y * N + x] = g[(ty >> 2) * (S / 4) + (tx >> 2)] / 10;
      }
    }
  }
  const M = (N - n) >> 1, C = n + 1;
  const h = new Float32Array(n * n), kind = new Uint8Array(n * n);   // kind: 0 ground, 1 roof, 2 tree
  const g = new Float32Array(n * n).fill(NaN);
  let base = Infinity;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x, k = (y + M) * N + x + M, w = raw[k];
      h[i] = (w & 32767) / 10;
      if (!w) continue;
      if (w >= 32768) { kind[i] = 2; g[i] = terrain[k]; } else if (h[i] - terrain[k] > 2) kind[i] = 1;
      else g[i] = Math.min(h[i], terrain[k] + 0.4);          // not the cars
      if (g[i] < base) base = g[i];
    }
  }
  if (!Number.isFinite(base)) throw new Error('no heights here');
  fill(g, n);
  blur(g, n, 3);

  // ---- parts --------------------------------------------------------------------------
  tidy(kind, n);
  const smooth = median(h, kind, n);
  const lab = new Int32Array(n * n);
  split(smooth, kind, lab, n);
  majority(lab, n, 3);
  const { pid, P } = planes(smooth, lab, n);
  const roofH = h.slice();
  for (let i = 0; i < n * n; i++) if (pid[i]) { const p = P[pid[i]]; roofH[i] = p[0] * (i % n) + p[1] * ((i / n) | 0) + p[2]; }

  const parts = steps(lab, pid, roofH, n);

  // ---- straight borders ---------------------------------------------------------------
  const px = new Float32Array(C * C), py = new Float32Array(C * C), fixed = new Uint8Array(C * C);
  for (let y = 0; y < C; y++) for (let x = 0; x < C; x++) { px[y * C + x] = x; py[y * C + x] = y; }
  // Border edges of the cells: right(c) from corner c to c+1, down(c) from c to c+C.
  const L = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? -1 : lab[y * n + x]);
  const wall = new Map();                          // edge id -> [u0, u1, nx, ny, windows]
  const chains = [];
  const pass = (isEdge, isNode) => {
    const deg = new Uint8Array(C * C), right = new Uint8Array(C * C), down = new Uint8Array(C * C);
    for (let y = 0; y < C; y++) {
      for (let x = 0; x < C; x++) {
        const c = y * C + x;
        if (x < n && y > 0 && y < n && isEdge(L(x, y - 1), L(x, y), (y - 1) * n + x, y * n + x)) { right[c] = 1; deg[c]++; deg[c + 1]++; }
        if (y < n && x > 0 && x < n && isEdge(L(x - 1, y), L(x, y), y * n + x - 1, y * n + x)) { down[c] = 1; deg[c]++; deg[c + C]++; }
      }
    }
    const step = (c) => {
      if (right[c]) { right[c] = 0; return c + 1; }
      if (down[c]) { down[c] = 0; return c + C; }
      if (c % C && right[c - 1]) { right[c - 1] = 0; return c - 1; }
      if (c >= C && down[c - C]) { down[c - C] = 0; return c - C; }
      return -1;
    };
    const walk = (c) => {
      const line = [c];
      for (let q = step(c); q >= 0; q = step(q)) { line.push(q); if (deg[q] !== 2 || isNode(q)) break; if (q === c) break; }
      return line;
    };
    const found = [];
    for (let c = 0; c < C * C; c++) if (deg[c] && (deg[c] !== 2 || isNode(c))) for (let l = walk(c); l.length > 1; l = walk(c)) found.push(l);
    for (let c = 0; c < C * C; c++) if (right[c] || down[c]) { const l = walk(c); if (l.length > 1) found.push(l); }
    for (const l of found) { straighten(l, px, py, C, wall, s, fixed); chains.push(l); }
    for (const l of found) for (const c of l) fixed[c] = 1;
  };
  pass((a, b) => a >= 0 && b >= 0 && (a === 0) !== (b === 0), () => false);           // houses against the ground
  pass((a, b) => a > 0 && b > 0 && a !== b, (c) => fixed[c] === 1);                   // house against house
  // Ridges and creases: borders between two planes of one roof.
  const plane = pid;
  pass((a, b, i, j) => a > 0 && a === b && plane[i] !== plane[j], (c) => fixed[c] === 1);
  relax(px, py, fixed, C);

  // ---- vertices: one per corner and plane; the height is the same for all planes of a part -------
  const first = new Int32Array(C * C).fill(-1), next = [], vl = [], vp = [], vz = [], vc = [];
  const height = (c, l) => {
    const x = c % C, y = (c / C) | 0;
    let sum = 0, k = 0, near = 0, a = 0, b = 0;
    for (let j = y - 1; j <= y; j++) {
      for (let i = x - 1; i <= x; i++) {
        if (L(i, j) !== l) continue;
        const q = j * n + i;
        k++;
        if (!l) { sum += g[q]; continue; }
        near += roofH[q];
        if (pid[q] === a || pid[q] === b) continue;      // each plane counts once: the ridge lies between them
        if (!a) a = pid[q]; else b = pid[q];
      }
    }
    if (!k) return 0;
    if (!l) return sum / k;
    const at = (p) => P[p][0] * (px[c] - 0.5) + P[p][1] * (py[c] - 0.5) + P[p][2];
    return clamp(b ? (at(a) + at(b)) / 2 : at(a), near / k - 1.6, near / k + 1.6);
  };
  const vertex = (c, l, p = -1) => {
    let same = -1;
    for (let v = first[c]; v >= 0; v = next[v]) if (vl[v] === l) { if (p < 0 || vp[v] === p) return v; same = v; }
    const v = vl.length;
    vl.push(l); vp.push(Math.max(p, 0)); vz.push(same >= 0 ? vz[same] : height(c, l)); vc.push(c); next.push(first[c]); first[c] = v;
    return v;
  };
  const rr = (radius / s + 1) ** 2, cx = fx - M, cy = fy - M;
  const inside = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > rr || !raw[(y + M) * N + x + M]) continue;
      inside[y * n + x] = 1;
      const c = y * C + x, l = lab[y * n + x], p = pid[y * n + x];
      vertex(c, l, p); vertex(c + 1, l, p); vertex(c + C, l, p); vertex(c + C + 1, l, p);
    }
  }

  // ---- mesh ---------------------------------------------------------------------------
  // 16 bytes: int16 x, y, z (cm; z over base), u (1/100 window) | int8 normal, uint8 kind | int16 top, bottom (cm)
  const walls = [];
  for (let y = 0; y < C; y++) {
    for (let x = 0; x < C; x++) {
      const c = y * C + x;
      if (x < n && y > 0 && y < n && lab[(y - 1) * n + x] !== lab[y * n + x] && inside[y * n + x] && inside[(y - 1) * n + x]) walls.push([c, c + 1, L(x, y - 1), L(x, y), c * 2]);
      if (y < n && x > 0 && x < n && lab[y * n + x - 1] !== lab[y * n + x] && inside[y * n + x] && inside[y * n + x - 1]) walls.push([c, c + C, L(x - 1, y), L(x, y), c * 2 + 1]);
    }
  }
  const tops = vl.length, chim = chimneys(h, roofH, lab, inside, n);
  const total = tops + walls.length * 4 + chim.length * 20;
  const mesh = new ArrayBuffer(total * 16), i16 = new Int16Array(mesh), i8 = new Int8Array(mesh), u8 = new Uint8Array(mesh);
  const index = new Uint32Array(n * n * 6 + walls.length * 6 + chim.length * 30);
  let nv = 0, ni = 0;
  const X = (c) => (px[c] - cx) * s, Y = (c) => -(py[c] - cy) * s;       // east, north
  const put = (x, y, z, u, nx, ny, nz, k, top, bottom) => {
    const a = nv * 8, b = nv * 16 + 8;
    i16[a] = Math.round(x * 100); i16[a + 1] = Math.round(y * 100); i16[a + 2] = Math.round((z - base) * 100); i16[a + 3] = Math.round(u * 100);
    i8[b] = Math.round(nx * 127); i8[b + 1] = Math.round(ny * 127); i8[b + 2] = Math.round(nz * 127); u8[b + 3] = k;
    i16[a + 6] = Math.round((top - base) * 100); i16[a + 7] = Math.round((bottom - base) * 100);
    return nv++;
  };
  // Tops: normals from the triangles around.
  const nrm = new Float32Array(tops * 3);
  const face = (a, b, c) => {
    const ax = X(vc[a]), ay = Y(vc[a]), ux = X(vc[b]) - ax, uy = Y(vc[b]) - ay, uz = vz[b] - vz[a], wx = X(vc[c]) - ax, wy = Y(vc[c]) - ay, wz = vz[c] - vz[a];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    if (nz <= 0) return;
    for (let k = 0; k < 3; k++) { const v = k ? (k > 1 ? c : b) : a; nrm[v * 3] += nx; nrm[v * 3 + 1] += ny; nrm[v * 3 + 2] += nz; }
  };
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!inside[y * n + x]) continue;
      const c = y * C + x, l = lab[y * n + x], p = pid[y * n + x];
      const a = vertex(c, l, p), b = vertex(c + 1, l, p), d = vertex(c + C, l, p), e = vertex(c + C + 1, l, p);
      // The diagonal with the smaller step follows ridges better.
      const other = Math.abs(vz[a] - vz[e]) < Math.abs(vz[b] - vz[d]);
      index[ni] = a; index[ni + 1] = d; index[ni + 2] = other ? e : b; index[ni + 3] = other ? a : b; index[ni + 4] = other ? e : d; index[ni + 5] = other ? b : e;
      face(index[ni], index[ni + 1], index[ni + 2]); face(index[ni + 3], index[ni + 4], index[ni + 5]);
      ni += 6;
    }
  }
  // A plane has one normal, so that ridges stay sharp.
  for (let v = 0; v < tops; v++) if (vp[v]) { const p = P[vp[v]]; nrm[v * 3] = -p[0] / s; nrm[v * 3 + 1] = p[1] / s; nrm[v * 3 + 2] = 1; }
  const green = greenery(kind, n);
  for (let v = 0; v < tops; v++) {
    const c = vc[v], l = vl[v], q = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    const gx = Math.min(n - 1, c % C), gy = Math.min(n - 1, (c / C) | 0);
    put(X(c), Y(c), vz[v], l ? hash(l) : green[gy * n + gx], nrm[v * 3] / q, nrm[v * 3 + 1] / q, nrm[v * 3 + 2] / q || 1, l ? 1 : 0, vz[v], g[gy * n + gx]);
  }
  // Walls, and the fine outline along eaves and house corners.
  const lines = [], corner = new Map();
  for (const [c0, c1, a, b, id] of walls) {
    const a0 = vertex(c0, a), a1 = vertex(c1, a), b0 = vertex(c0, b), b1 = vertex(c1, b);
    const up = vz[a0] + vz[a1] >= vz[b0] + vz[b1];
    const [t0_, t1_, u0_, u1_] = up ? [a0, a1, b0, b1] : [b0, b1, a0, a1];
    const high = vz[t0_] + vz[t1_] - vz[u0_] - vz[u1_];
    const x0 = X(c0), y0 = Y(c0), x1 = X(c1), y1 = Y(c1);
    if (Math.hypot(x1 - x0, y1 - y0) < 0.01) continue;
    let [ua, ub, nx, ny, windows] = wall.get(id) || [0, 0, 0, 0, 0];
    // Outwards = towards the lower side. a lies above the edge (smaller y) or left of it.
    const ox = id & 1 ? (up ? 1 : -1) : 0, oy = id & 1 ? 0 : (up ? -1 : 1);
    if (nx * ox + ny * oy < 0) { nx = -nx; ny = -ny; }
    const street = (a === 0 || b === 0) && windows && high > 9;
    const k = street ? 2 : 3, f = a === 0 || b === 0 ? 0.4 : 0.1;
    const zt0 = Math.max(vz[t0_], vz[u0_]), zt1 = Math.max(vz[t1_], vz[u1_]);
    const v0 = put(x0, y0, vz[u0_] - f, ua, nx, ny, 0, k, zt0, vz[u0_]), v1 = put(x1, y1, vz[u1_] - f, ub, nx, ny, 0, k, zt1, vz[u1_]);
    const v2 = put(x0, y0, zt0, ua, nx, ny, 0, k, zt0, vz[u0_]), v3 = put(x1, y1, zt1, ub, nx, ny, 0, k, zt1, vz[u1_]);
    index.set([v0, v1, v2, v2, v1, v3], ni); ni += 6;
    if (high > 3) {
      lines.push(x0, y0, zt0 - base, x1, y1, zt1 - base);
      for (const [c, z, zb, x, y] of [[c0, zt0, vz[u0_], x0, y0], [c1, zt1, vz[u1_], x1, y1]]) {
        const o = corner.get(c);
        if (!o) corner.set(c, [nx, ny]);
        else if (o[0] * nx + o[1] * ny < 0.8) lines.push(x, y, zb - base, x, y, z - base);
      }
    }
  }
  for (const { x, y, z, top, a } of chim) {
    const ca = Math.cos(a), sa = Math.sin(a), X0 = (x - cx) * s, Y0 = -(y - cy) * s, bw = 1, bd = 0.32;
    const p = [[-bw, -bd], [bw, -bd], [bw, bd], [-bw, bd]].map(([u, w]) => [X0 + u * ca - w * sa, Y0 + u * sa + w * ca]);
    for (let i = 0; i < 4; i++) {
      const q = p[i], r = p[(i + 1) % 4], l = Math.hypot(r[0] - q[0], r[1] - q[1]), nx = (r[1] - q[1]) / l, ny = -(r[0] - q[0]) / l;
      const v = put(q[0], q[1], z, 0, nx, ny, 0, 4, top, z); put(r[0], r[1], z, 0, nx, ny, 0, 4, top, z);
      put(q[0], q[1], top, 0, nx, ny, 0, 4, top, z); put(r[0], r[1], top, 0, nx, ny, 0, 4, top, z);
      index.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], ni); ni += 6;
    }
    const v = nv;
    for (const q of p) put(q[0], q[1], top, 0, 0, 0, 1, 4, top, z);
    index.set([v, v + 1, v + 2, v, v + 2, v + 3], ni); ni += 6;
  }
  const trees = crowns(h, g, kind, lab, inside, n, s, cx, cy, base);
  return {
    raw, base, ...pack(new Uint32Array(mesh, 0, nv * 4), index.subarray(0, ni), i16), lines: new Float32Array(lines), trees, ground: g,
    stats: { ms: Math.round(performance.now() - t0), parts, vertices: nv, triangles: ni / 3, trees: trees.length / 8, chimneys: chim.length },
  };
}

/** Triangles from the middle outwards, in chunks that 16 bit indices can address.
 *  chunks: [first vertex, first index, count]; rings[r]: indices needed for a radius of 10 (r + 1) m. */
function pack(v, index, i16) {
  const count = index.length / 3, ring = new Uint8Array(count), rings = new Array(33).fill(0);
  for (let q = 0; q < count; q++) {
    const a = index[q * 3] * 8;
    ring[q] = Math.min(31, Math.hypot(i16[a], i16[a + 1]) / 1000);
    rings[ring[q] + 1]++;
  }
  for (let q = 1; q < 33; q++) rings[q] += rings[q - 1];
  const at = rings.slice(), order = new Uint32Array(count);
  for (let q = 0; q < count; q++) order[at[ring[q]]++] = q;
  const local = new Int32Array(v.length / 4).fill(-1), used = [], out = new Uint16Array(index.length);
  let from = new Uint32Array(v.length / 4 + 40000), n = 0, base = 0, start = 0;
  const chunks = [], close = (end) => {
    chunks.push([base, start, end - start]);
    for (const k of used) local[k] = -1;
    used.length = 0; base = n; start = end;
  };
  for (let q = 0; q < count; q++) {
    if (n - base > 65530) close(q * 3);
    for (let k = 0; k < 3; k++) {
      const a = index[order[q] * 3 + k];
      if (local[a] < 0) {
        if (n === from.length) { const more = new Uint32Array(n * 2); more.set(from); from = more; }
        local[a] = n - base; used.push(a); from[n++] = a;
      }
      out[q * 3 + k] = local[a];
    }
  }
  close(count * 3);
  const mesh = new Uint32Array(n * 4);
  for (let q = 0; q < n; q++) { const a = from[q] * 4; mesh[q * 4] = v[a]; mesh[q * 4 + 1] = v[a + 1]; mesh[q * 4 + 2] = v[a + 2]; mesh[q * 4 + 3] = v[a + 3]; }
  return { mesh: mesh.buffer, index: out, chunks, rings: rings.slice(1).map((c) => c * 3) };
}

const hash = (l) => ((l * 2654435761) >>> 0) % 100 / 100;

/** Cells without a value take the mean of their known neighbours, ring by ring. */
function fill(a, n) {
  let open = [];
  for (let i = 0; i < n * n; i++) if (Number.isNaN(a[i])) open.push(i);
  while (open.length) {
    const rest = [], set = [];
    for (const i of open) {
      const x = i % n, y = (i / n) | 0;
      let sum = 0, k = 0;
      for (let q = 0; q < 8; q++) {
        const u = x + [1, -1, 0, 0, 1, 1, -1, -1][q], v = y + [0, 0, 1, -1, 1, -1, 1, -1][q];
        if (u >= 0 && v >= 0 && u < n && v < n && !Number.isNaN(a[v * n + u])) { sum += a[v * n + u]; k++; }
      }
      if (k) set.push(i, sum / k); else rest.push(i);
    }
    if (!set.length) return;
    for (let q = 0; q < set.length; q += 2) a[set[q]] = set[q + 1];
    open = rest;
  }
}

function blur(a, n, times) {
  const b = new Float32Array(n * n);
  for (let t = 0; t < times; t++) {
    for (const d of [1, n]) {
      for (let i = 0; i < n * n; i++) {
        const p = d === 1 ? (i % n ? i - 1 : i) : (i >= n ? i - n : i), q = d === 1 ? ((i + 1) % n ? i + 1 : i) : (i + n < n * n ? i + n : i);
        b[i] = (a[p] + 2 * a[i] + a[q]) / 4;
      }
      a.set(b);
    }
  }
}

/** Specks out, notches that tree crowns cut into houses closed. */
function tidy(kind, n) {
  drop(kind, n, 2, 8, (i) => around(kind, n, i, 1) > 3 ? 1 : 0);
  const near = new Uint8Array(n * n);
  for (let y = 2; y < n - 2; y++) {
    for (let x = 2; x < n - 2; x++) {
      const i = y * n + x;
      if (kind[i] !== 2) continue;
      const w = (d) => (kind[i - d] === 1 || kind[i - 2 * d] === 1) && (kind[i + d] === 1 || kind[i + 2 * d] === 1);
      if (w(1) || w(n)) near[i] = 1;
    }
  }
  for (let i = 0; i < n * n; i++) if (near[i]) kind[i] = 1;
  drop(kind, n, 1, 14, () => 0);
  drop(kind, n, 0, 6, () => 1);
}

function around(kind, n, i, k) {
  let c = 0;
  for (const d of [1, -1, n, -n, n + 1, n - 1, -n + 1, -n - 1]) if (kind[i + d] === k) c++;
  return c;
}

function drop(kind, n, k, min, to) {
  const seen = new Uint8Array(n * n), stack = [];
  for (let i = 0; i < n * n; i++) {
    if (seen[i] || kind[i] !== k) continue;
    const list = [i];
    seen[i] = 1; stack.push(i);
    while (stack.length) {
      const c = stack.pop(), x = c % n;
      for (const q of four(c, x, n)) {
        if (q >= 0 && q < n * n && !seen[q] && kind[q] === k) { seen[q] = 1; stack.push(q); list.push(q); }
      }
    }
    if (list.length < min) { const v = list.map(to); list.forEach((c, j) => { kind[c] = v[j]; }); }
  }
}

/** 5-cell median of the roof heights: takes out aerials and single wrong cells, keeps ridges. */
function median(h, kind, n) {
  const out = h.slice(), w = [];
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      if (kind[i] !== 1) continue;
      w.length = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) if (kind[i + j * n + k] === 1) w.push(h[i + j * n + k]);
      w.sort((a, b) => a - b);
      out[i] = w[w.length >> 1];
    }
  }
  return out;
}

/** Roofs that belong together: neighbours with less than 1.7 m between them. Small parts join. */
function split(h, kind, lab, n) {
  let l = 0;
  const stack = [], size = [0];
  for (let i = 0; i < n * n; i++) {
    if (lab[i] || kind[i] !== 1) continue;
    lab[i] = ++l; size[l] = 1; stack.push(i);
    while (stack.length) {
      const c = stack.pop(), x = c % n;
      for (const q of four(c, x, n)) {
        if (q >= 0 && q < n * n && !lab[q] && kind[q] === 1 && Math.abs(h[q] - h[c]) < 1.7) { lab[q] = l; size[l]++; stack.push(q); }
      }
    }
  }
  // Smaller than 28 m²: to the neighbour with the most common border, prefer similar heights.
  const cells = Array.from({ length: l + 1 }, () => []);
  for (let i = 0; i < n * n; i++) if (lab[i]) cells[lab[i]].push(i);
  const order = cells.map((c, i) => i).slice(1).sort((a, b) => cells[a].length - cells[b].length);
  for (const p of order) {
    const list = cells[p];
    if (list.length >= 45 || !list.length) continue;
    const score = new Map();
    for (const c of list) {
      const x = c % n;
      for (const q of four(c, x, n)) {
        if (q < 0 || q >= n * n || !lab[q] || lab[q] === p) continue;
        score.set(lab[q], (score.get(lab[q]) || 0) + 1 / (1 + Math.abs(h[q] - h[c]) / 3));
      }
    }
    let best = 0, sc = 0;
    for (const [k, v] of score) if (v > sc) { best = k; sc = v; }
    if (!best) continue;
    for (const c of list) { lab[c] = best; cells[best].push(c); }
    cells[p] = [];
  }
}

/** Each cell takes the most frequent part around it: rounds the ragged borders. */
function majority(lab, n, times) {
  const out = lab.slice(), count = new Map();
  for (let t = 0; t < times; t++) {
    for (let y = 2; y < n - 2; y++) {
      for (let x = 2; x < n - 2; x++) {
        const i = y * n + x, a = lab[i];
        if (lab[i - 1] === a && lab[i + 1] === a && lab[i - n] === a && lab[i + n] === a) { out[i] = a; continue; }
        count.clear();
        let best = a, most = 0;
        for (let j = -2; j <= 2; j++) {
          for (let k = -2; k <= 2; k++) {
            if (Math.abs(j * k) === 4) continue;
            const l = lab[i + j * n + k], c = (count.get(l) || 0) + 1;
            count.set(l, c);
            if (c > most || (c === most && l === a)) { most = c; best = l; }
          }
        }
        out[i] = best;
      }
    }
    lab.set(out);
  }
}

/** Roofs as flat pieces: grows planes from the calmest cells; every cell of a part gets one.
 *  Returns pid (plane of each cell, 0 = no roof) and P: z = a x + b y + c in cells. */
function planes(h, lab, n) {
  const m0 = sums();
  const pid = new Int32Array(n * n), ga = new Float32Array(n * n), gb = new Float32Array(n * n), res = new Float32Array(n * n).fill(9);
  for (let y = 2; y < n - 2; y++) {
    for (let x = 2; x < n - 2; x++) {
      const i = y * n + x, l = lab[i];
      if (!l) continue;
      m0.fill(0);
      const m = m0;
      for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) if (lab[i + j * n + k] === l) add(m, k, j, h[i + j * n + k] - h[i]);
      if (m[0] < 7) continue;
      const p = solve(m);
      ga[i] = p[0]; gb[i] = p[1];
      res[i] = Math.sqrt(Math.max(0, (m[8] - p[0] * m[6] - p[1] * m[7] - p[2] * m[5]) / m[0]));
    }
  }
  const order = [];
  for (let i = 0; i < n * n; i++) if (lab[i] && res[i] < 0.45) order.push(i);
  order.sort((a, b) => res[a] - res[b]);
  const P = [null], stack = [];
  for (const s of order) {
    if (pid[s]) continue;
    const id = P.length, l = lab[s], ox = s % n, oy = (s / n) | 0, m = sums(), list = [];
    let p = [ga[s], gb[s], h[s]], turn = 12;
    pid[s] = id; stack.push(s);
    while (stack.length) {
      const c = stack.shift(), x = c % n, y = (c / n) | 0;
      list.push(c);
      add(m, x - ox, y - oy, h[c]);
      if (m[0] >= turn) { p = solve(m); turn *= 1.6; }
      for (const q of four(c, x, n)) {
        if (q < 0 || q >= n * n || pid[q] || lab[q] !== l) continue;
        const u = q % n - ox, v = ((q / n) | 0) - oy;
        if (Math.abs(h[q] - p[0] * u - p[1] * v - p[2]) < 0.42 && (res[q] > 0.3 || Math.hypot(ga[q] - p[0], gb[q] - p[1]) < 0.42)) { pid[q] = id; stack.push(q); }
      }
    }
    if (list.length < 22) { for (const c of list) pid[c] = 0; continue; }
    p = solve(m);
    P.push([p[0], p[1], p[2] - p[0] * ox - p[1] * oy]);
  }
  const err = (i, p) => Math.abs(h[i] - P[p][0] * (i % n) - P[p][1] * ((i / n) | 0) - P[p][2]);
  // What is left takes the best plane next to it; a part without any plane becomes one.
  let open = [];
  for (let i = 0; i < n * n; i++) if (lab[i] && !pid[i]) open.push(i);
  while (open.length) {
    const rest = [], set = [];
    for (const i of open) {
      let best = 0, e = 1e9;
      for (const q of four(i, i % n, n)) if (pid[q] && lab[q] === lab[i] && err(i, pid[q]) < e) { e = err(i, pid[q]); best = pid[q]; }
      if (best) set.push(i, best); else rest.push(i);
    }
    for (let k = 0; k < set.length; k += 2) pid[set[k]] = set[k + 1];
    if (!set.length) {
      const l = lab[rest[0]], m = sums(), id = P.length;
      for (const i of rest) if (lab[i] === l) { add(m, i % n, (i / n) | 0, h[i]); pid[i] = id; }
      const p = solve(m), flat = m[0] < 40 || Math.hypot(p[0], p[1]) > 1.5;
      P.push(flat ? [0, 0, m[5] / m[0]] : p);
      open = rest.filter((i) => !pid[i]);
    } else open = rest;
  }
  // Borders between planes: each cell to the plane that fits best and that most neighbours have.
  for (let t = 0; t < 6; t++) {
    const out = pid.slice();
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x, a = pid[i];
        if (!a) continue;
        let best = a, most = -1e9;
        let border = false;
        for (let j = -n; j <= n && !border; j += n) for (let q = i + j - 1; q <= i + j + 1; q++) if (pid[q] !== a && lab[q] === lab[i]) { border = true; break; }
        if (!border) continue;
        const ring = [i - 1, i + 1, i - n, i + n, i - n - 1, i - n + 1, i + n - 1, i + n + 1];
        for (const c of new Set([a, ...ring.filter((q) => lab[q] === lab[i]).map((q) => pid[q])])) {
          let near = 0;
          for (const q of ring) if (pid[q] === c) near++;
          const score = near - Math.min(err(i, c), 1.2) * (t < 4 ? 5 : 1.5);
          if (score > most) { most = score; best = c; }
        }
        out[i] = best;
      }
    }
    pid.set(out);
    if (t !== 3) continue;
    const m = P.map(() => sums());
    for (let i = 0; i < n * n; i++) if (pid[i] && err(i, pid[i]) < 0.6) add(m[pid[i]], i % n, (i / n) | 0, h[i]);
    m.forEach((v, k) => { if (k && v[0] > 20) P[k] = solve(v); });
  }
  return { pid, P };
}

/** New parts from the planes: planes that meet are one roof, a jump between two is a wall. */
function steps(lab, pid, z, n) {
  const pairs = new Map();
  const look = (i, q) => {
    const a = pid[i], b = pid[q];
    if (a === b || lab[i] !== lab[q] || !a || !b) return;
    const key = a < b ? a * 65536 + b : b * 65536 + a, o = pairs.get(key) || [a, b, 0, 0];
    o[2]++; o[3] += Math.abs(z[i] - z[q]);
    pairs.set(key, o);
  };
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) { const i = y * n + x; look(i, i + 1); look(i, i + n); }
  let max = 0;
  for (const p of pid) if (p > max) max = p;
  const group = Array.from({ length: max + 1 }, (_, i) => i), members = group.map((i) => [i]), against = group.map(() => new Set());
  const list = [...pairs.values()].map(([a, b, c, sum]) => [a, b, c, sum / c]).sort((p, q) => p[3] - q[3]);
  for (const [a, b, c, d] of list) if (d > 1.8 && c > 2) { against[a].add(b); against[b].add(a); }
  for (const [a, b, , d] of list) {
    const p = group[a], q = group[b];
    if (p === q || d > 1.8 || members[p].some((k) => members[q].some((l) => against[k].has(l)))) continue;
    for (const k of members[q]) { group[k] = p; members[p].push(k); }
    members[q] = [];
  }
  for (let i = 0; i < n * n; i++) if (pid[i]) lab[i] = group[pid[i]];
  return members.filter((m) => m.length).length;
}

const sums = () => new Float64Array(10);         // n, x, y, xx, xy, z, xz, yz, zz, yy
function add(m, x, y, z) { m[0]++; m[1] += x; m[2] += y; m[3] += x * x; m[4] += x * y; m[5] += z; m[6] += x * z; m[7] += y * z; m[8] += z * z; m[9] += y * y; }

/** Least squares: z = a x + b y + c. */
function solve(m) {
  const k = m[0], mx = m[1] / k, my = m[2] / k, mz = m[5] / k;
  const xx = m[3] - k * mx * mx, xy = m[4] - k * mx * my, yy = m[9] - k * my * my, xz = m[6] - k * mx * mz, yz = m[7] - k * my * mz, d = xx * yy - xy * xy;
  if (d < 1e-3 * k) return [0, 0, mz];
  const a = (xz * yy - yz * xy) / d, b = (yz * xx - xz * xy) / d;
  return [a, b, mz - a * mx - b * my];
}

/** Replaces a border by straight lines and moves its corners there. Free ends of the line stay. */
function straighten(line, px, py, C, wall, s, fixed) {
  const m = line.length, closed = line[0] === line[m - 1];
  const x = Float32Array.from(line, (c) => (fixed[c] ? px[c] : c % C)), y = Float32Array.from(line, (c) => (fixed[c] ? py[c] : (c / C) | 0));
  let order = [...Array(m).keys()];
  if (closed && m > 5) {
    // Start at a real corner: the point farthest from the centre.
    let mx = 0, my = 0, far = 0, best = -1;
    for (let i = 0; i < m - 1; i++) { mx += x[i] / (m - 1); my += y[i] / (m - 1); }
    for (let i = 0; i < m - 1; i++) { const d = (x[i] - mx) ** 2 + (y[i] - my) ** 2; if (d > best) { best = d; far = i; } }
    order = [...Array(m).keys()].map((i) => (i + far) % (m - 1));
  }
  const at = (i) => order[i];
  const keep = new Set([0, m - 1]);
  const stack = [];
  if (closed && m > 5) {
    let far = 0, best = -1;
    for (let i = 1; i < m - 1; i++) { const d = (x[at(i)] - x[at(0)]) ** 2 + (y[at(i)] - y[at(0)]) ** 2; if (d > best) { best = d; far = i; } }
    keep.add(far); stack.push([0, far], [far, m - 1]);
  } else stack.push([0, m - 1]);
  const tol = m > 24 ? 1.25 : 0.95;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const ax = x[at(a)], ay = y[at(a)], dx = x[at(b)] - ax, dy = y[at(b)] - ay, q = Math.hypot(dx, dy) || 1;
    let far = -1, best = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((x[at(i)] - ax) * dy - (y[at(i)] - ay) * dx) / q;
      if (d > best) { best = d; far = i; }
    }
    if (far > 0) { keep.add(far); stack.push([a, far], [far, b]); }
  }
  const k = [...keep].sort((a, b) => a - b);
  // Fit each line to the middle of the stairs that it replaces.
  const fit = [];
  for (let i = 0; i + 1 < k.length; i++) {
    let sx = 0, sy = 0, c = 0;
    for (let j = k[i]; j < k[i + 1]; j++) { sx += (x[at(j)] + x[at(j + 1)]) / 2; sy += (y[at(j)] + y[at(j + 1)]) / 2; c++; }
    sx /= c; sy /= c;
    let xx = 0, xy = 0, yy = 0;
    for (let j = k[i]; j < k[i + 1]; j++) {
      const u = (x[at(j)] + x[at(j + 1)]) / 2 - sx, v = (y[at(j)] + y[at(j + 1)]) / 2 - sy;
      xx += u * u; xy += u * v; yy += v * v;
    }
    const a = c >= 5 ? Math.atan2(2 * xy, xx - yy) / 2 : Math.atan2(y[at(k[i + 1])] - y[at(k[i])], x[at(k[i + 1])] - x[at(k[i])]);
    fit.push([sx, sy, Math.cos(a), Math.sin(a), c]);
  }
  const meet = (p, q, ox, oy) => {
    const det = p[2] * q[3] - p[3] * q[2];
    if (Math.abs(det) > 0.3) {
      const t = ((q[0] - p[0]) * q[3] - (q[1] - p[1]) * q[2]) / det, X = p[0] + p[2] * t, Y = p[1] + p[3] * t;
      if (Math.hypot(X - ox, Y - oy) < 2.2) return [X, Y];
    }
    const f = [p, q].map((l) => { const t = (ox - l[0]) * l[2] + (oy - l[1]) * l[3]; return [l[0] + l[2] * t, l[1] + l[3] * t]; });
    return [(f[0][0] + f[1][0]) / 2, (f[0][1] + f[1][1]) / 2];
  };
  const vx = k.map((i) => x[at(i)]), vy = k.map((i) => y[at(i)]);
  for (let i = 1; i + 1 < k.length; i++) [vx[i], vy[i]] = meet(fit[i - 1], fit[i], vx[i], vy[i]);
  if (closed && fit.length > 1) {
    [vx[0], vy[0]] = meet(fit[fit.length - 1], fit[0], vx[0], vy[0]);
    vx[vx.length - 1] = vx[0]; vy[vy.length - 1] = vy[0];
  }
  for (let i = 0; i + 1 < k.length; i++) {
    const dx = vx[i + 1] - vx[i], dy = vy[i + 1] - vy[i], q = Math.hypot(dx, dy) || 1, len = q * s;
    const count = Math.max(1, Math.round(len / 2.5)), windows = len > 3.2 ? 1 : 0, a = k[i], b = k[i + 1];
    let last = 0;
    for (let j = a; j <= b; j++) {
      const c = line[at(j)];
      // Order along the line is kept, so no cell turns over.
      let t = j === a ? 0 : j === b ? 1 : ((x[at(j)] - vx[i]) * dx + (y[at(j)] - vy[i]) * dy) / (q * q);
      t = clamp(t, last, 1);
      if (!(fixed[c] && (j === 0 || j === m - 1))) { px[c] = vx[i] + dx * t; py[c] = vy[i] + dy * t; }
      if (j > a) {
        const p = line[at(j - 1)], d = c - p, id = Math.abs(d) === 1 ? Math.min(c, p) * 2 : Math.min(c, p) * 2 + 1;
        const forward = d > 0, u = [last * count, t * count];
        wall.set(id, [forward ? u[0] : u[1], forward ? u[1] : u[0], -dy / q, -dx / q, windows]);
      }
      last = t;
    }
  }
}

// The four neighbours of a cell, always in the same array: 160 000 small arrays per step would cost 10 MB.
const FOUR = new Int32Array(4);
function four(c, x, n) { FOUR[0] = x ? c - 1 : -1; FOUR[1] = x < n - 1 ? c + 1 : -1; FOUR[2] = c - n; FOUR[3] = c + n; return FOUR; }

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Corners inside a part follow the moved border, so that the cells there do not turn over. */
function relax(px, py, fixed, C) {
  for (let t = 0; t < 6; t++) {
    for (let y = 1; y < C - 1; y++) {
      for (let x = 1; x < C - 1; x++) {
        const c = y * C + x;
        if (fixed[c]) continue;
        px[c] = (px[c - 1] + px[c + 1] + px[c - C] + px[c + C]) / 4;
        py[c] = (py[c - 1] + py[c + 1] + py[c - C] + py[c + C]) / 4;
      }
    }
  }
}

/** Share of trees around a cell, for the green of parks. */
function greenery(kind, n) {
  const a = Float32Array.from(kind, (k) => (k === 2 ? 1 : 0));
  blur(a, n, 24);
  return a;
}

/** Chimney stacks: where the raw height stands well above the smoothed roof. */
function chimneys(h, roof, lab, inside, n) {
  const list = [], used = new Uint8Array(n * n);
  for (let y = 3; y < n - 3; y++) {
    for (let x = 3; x < n - 3; x++) {
      const i = y * n + x, d = h[i] - roof[i];
      if (!inside[i] || !lab[i] || used[i] || d < 1 || d > 5) continue;
      let sx = 0, sy = 0, xx = 0, xy = 0, yy = 0, k = 0, top = 0;
      const cells = [];
      for (let j = -3; j <= 3; j++) {
        for (let q = -3; q <= 3; q++) {
          const c = i + j * n + q;
          if (lab[c] === lab[i] && h[c] - roof[c] > 0.8) { sx += q; sy += j; xx += q * q; xy += q * j; yy += j * j; k++; top = Math.max(top, h[c]); cells.push(c); }
        }
      }
      if (k < 2 || k > 16) continue;
      // Not where a higher house begins: its wall is no chimney.
      let wall = false;
      for (let j = -2; j <= 2 && !wall; j++) for (let q = -2; q <= 2; q++) { const c = i + j * n + q; if (!lab[c] || (lab[c] !== lab[i] && roof[c] > roof[i] + 1)) { wall = true; break; } }
      if (wall) continue;
      for (const c of cells) used[c] = 1;
      sx /= k; sy /= k;
      if (lab[Math.round(y + sy) * n + Math.round(x + sx)] !== lab[i]) continue;
      const a = Math.atan2(2 * (xy / k - sx * sy), xx / k - sx * sx - (yy / k - sy * sy)) / 2;
      list.push({ x: x + sx + 0.5, y: y + sy + 0.5, z: roof[i] - 0.6, top: Math.min(top, roof[i] + 2.6), a: -a });
    }
  }
  return list;
}

/** Tree crowns as round bodies: highest free cell first. 8 floats: x, y, z of the middle, radius, half height, ground, random, size of the trunk. */
function crowns(h, g, kind, lab, inside, n, s, cx, cy, base) {
  // Distance to the edge of the greenery, in cells.
  const d = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) d[i] = kind[i] === 2 && !lab[i] ? 99 : 0;
  for (let i = n + 1; i < n * n; i++) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - n] + 1, d[i - n - 1] + 1.4);
  for (let i = n * n - n - 2; i >= 0; i--) d[i] = Math.min(d[i], d[i + 1] + 1, d[i + n] + 1, d[i + n + 1] + 1.4);
  const cells = [];
  for (let i = 0; i < n * n; i++) if (d[i] > 0 && inside[i] && h[i] - g[i] > 2) cells.push(i);
  const score = (i) => (h[i] - g[i]) * 0.5 + Math.min(d[i], 5) * 1.2;
  cells.sort((a, b) => score(b) - score(a));
  const covered = new Uint8Array(n * n), out = [];
  for (const i of cells) {
    if (covered[i]) continue;
    const x = i % n, y = (i / n) | 0, tall = h[i] - g[i];
    const r = clamp(Math.min(tall * 0.36, (d[i] + 0.6) * s), 1.1, 4.4);
    const q = Math.ceil(r / s * 0.92);
    for (let v = -q; v <= q; v++) for (let u = -q; u <= q; u++) if (u * u + v * v <= q * q && x + u >= 0 && x + u < n && y + v >= 0 && y + v < n) covered[(y + v) * n + x + u] = 1;
    const half = clamp(tall * 0.36, 0.9, r * 1.25), rnd = ((i * 2654435761) >>> 0) / 4294967296;
    out.push((x + 0.5 - cx) * s, -(y + 0.5 - cy) * s, h[i] - half - base, r, half, g[i] - base, rnd, d[i] > 1.5 && tall > 5 ? 0.16 + tall * 0.008 : 0);
  }
  return new Float32Array(out);
}
