// Worker of scene3d.js: turns a cut-out of the height raster into a clean model of the place.
//
// The raster has 0.79 m cells, so a plain height mesh shows wavy walls and torn eaves. Here:
//  1. cells become ground, tree or roof; roofs are split where the height jumps,
//  2. the borders between the parts are traced and replaced by straight lines (Douglas-Peucker,
//     then each line is fitted to the border cells it stands for),
//  3. the corners of the cells move onto these lines. So every wall is flat and vertical, and the
//     roof next to it ends exactly there,
//  4. each roof is made of flat pieces. Their outlines are cut into triangles, a wall is one quad, and the
//     ground is a coarse grid below everything, finer where it is not flat.
// The raw heights go back untouched: they cast the shadows and stop the rays of the sun.
//
// in : {tiles: [{x, y, buffer}], N, n, s, fx, fy, radius}
//      buffer: LAYOUT of shadow-worker.js; x,y: place of the tile in the N x N window, in cells;
//      n: inner window that becomes the model; s: metres per cell; fx,fy: the terrace in the window
// out: {raw, base, houses, floor: {mesh, index, chunks, rings}, lines, trees, ground, air, stats}

const S = 512;

self.onmessage = (e) => {
  try {
    const out = build(e.data);
    self.postMessage(out, [out.raw.buffer, out.houses.mesh, out.houses.index.buffer, out.floor.mesh, out.floor.index.buffer, out.lines.buffer, out.trees.buffer, out.ground.buffer, out.roof.buffer]);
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
  const wall = new Map();                          // edge id -> [u0, u1, windows]
  const kept = new Uint8Array(C * C);              // corners that stay: ends of straight lines, and where lines meet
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
    for (const l of found) straighten(l, px, py, C, wall, s, fixed, kept);
    for (const l of found) for (const c of l) fixed[c] = 1;
  };
  pass((a, b) => a >= 0 && b >= 0 && (a === 0) !== (b === 0), () => false);           // houses against the ground
  pass((a, b) => a > 0 && b > 0 && a !== b, (c) => fixed[c] === 1);                   // house against house
  // Ridges and creases: borders between two planes of one roof.
  const plane = pid;
  pass((a, b, i, j) => a > 0 && a === b && plane[i] !== plane[j], (c) => fixed[c] === 1);

  // ---- regions: a flat piece of roof each; 0 = ground, -1 = outside of the model --------------------
  const rr = (radius / s + 1) ** 2, cx = fx - M, cy = fy - M;
  const inside = new Uint8Array(n * n), F = new Int32Array(n * n).fill(-1);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 > rr || !raw[(y + M) * N + x + M]) continue;
      inside[i] = 1;
      F[i] = lab[i] ? pid[i] : 0;
    }
  }
  const at4 = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? -1 : F[y * n + x]);
  // Is there a border when one leaves the corner in this direction? 0 east, 1 south, 2 west, 3 north
  const edge = (x, y, d) => (d === 0 ? x < n && at4(x, y - 1) !== at4(x, y) : d === 1 ? y < n && at4(x - 1, y) !== at4(x, y)
    : d === 2 ? x > 0 && at4(x - 1, y - 1) !== at4(x - 1, y) : y > 0 && at4(x - 1, y - 1) !== at4(x, y - 1));
  for (let y = 0; y < C; y++) {
    for (let x = 0; x < C; x++) {
      const q = edge(x, y, 0) + edge(x, y, 1) + edge(x, y, 2) + edge(x, y, 3);
      if (q > 2) kept[y * C + x] = 1;
      else if (q === 2 && (at4(x - 1, y - 1) < 0 || at4(x, y - 1) < 0 || at4(x - 1, y) < 0 || at4(x, y) < 0)) kept[y * C + x] = (x + y) % 4 ? 0 : 1;   // the rim of the model
    }
  }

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
  // ---- borders as straight pieces between two kept corners --------------------------------------------
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1], STEP = [1, C, -1, -C];
  const seen = new Uint8Array(C * C), walls = [];                                // bits: edge to the east, to the south
  const id = (c, d) => (d === 0 ? c * 2 : d === 1 ? c * 2 + 1 : d === 2 ? (c - 1) * 2 : (c - C) * 2 + 1);
  const taken = (e) => seen[e >> 1] & (1 << (e & 1)), take = (e) => { seen[e >> 1] |= 1 << (e & 1); };
  const follow = (c, d) => {
    const from = c, e0 = id(c, d), x = c % C, y = (c / C) | 0;
    // The cell on the left and on the right hand.
    const l = d === 0 ? at4(x, y - 1) : d === 1 ? at4(x, y) : d === 2 ? at4(x - 1, y) : at4(x - 1, y - 1);
    const r = d === 0 ? at4(x, y) : d === 1 ? at4(x - 1, y) : d === 2 ? at4(x - 1, y - 1) : at4(x, y - 1);
    let e = e0;
    for (;;) {
      e = id(c, d); take(e);
      c += STEP[d];
      if (kept[c]) break;
      const X = c % C, Y = (c / C) | 0;
      let q = (d + 3) % 4;
      while (q === (d + 2) % 4 || !edge(X, Y, q)) q = (q + 1) % 4;
      d = q;
    }
    if (l >= 0 && r >= 0) walls.push([from, c, l, r, e0, e]);
  };
  const start = (c) => { for (let d = 0; d < 4; d++) if (edge(c % C, (c / C) | 0, d) && !taken(id(c, d))) follow(c, d); };
  for (let c = 0; c < C * C; c++) if (kept[c]) start(c);
  for (let c = 0; c < C * C; c++) {                                              // a loop without a kept corner
    const x = c % C, y = (c / C) | 0;
    if ((edge(x, y, 0) && !taken(c * 2)) || (edge(x, y, 1) && !taken(c * 2 + 1))) { kept[c] = 1; start(c); }
  }

  // ---- mesh ---------------------------------------------------------------------------
  // 16 bytes: int16 x, y, z (cm; z over base), u (1/100 window) | int8 normal, uint8 kind | int16 top, bottom (cm)
  const X = (c) => (px[c] - cx) * s, Y = (c) => -(py[c] - cy) * s;       // east, north
  const partOf = new Int32Array(P.length);
  for (let i = 0; i < n * n; i++) partOf[pid[i]] = lab[i];
  const gz = (x, y) => {                                                   // ground at a corner
    let sum = 0, k = 0;
    for (let j = Math.max(0, y - 1); j <= Math.min(n - 1, y); j++) for (let i = Math.max(0, x - 1); i <= Math.min(n - 1, x); i++) { sum += g[j * n + i]; k++; }
    return sum / k;
  };
  let mesh = store(40000, base), index = [];
  const tri = (a, b, c) => { index.push(a, b, c); };

  // Ground: squares of 6.3 m that also lie below the houses, finer where it is not flat.
  const floor = store(20000, base), under = [];
  const B = 8, m = n / B, grain = new Int8Array(m * m);   // step of a square in cells, 0 = none
  // Largest error of a square with w cells, only where the ground can be seen.
  const off = (x, y, w) => {
    const a = gz(x, y), b = gz(x + w, y), c = gz(x, y + w), d = gz(x + w, y + w);
    let most = 0;
    for (let j = 0; j <= w; j++) {
      for (let i = 0; i <= w; i++) {
        if (lab[Math.min(n - 1, y + j) * n + Math.min(n - 1, x + i)]) continue;
        most = Math.max(most, Math.abs(((a * (w - i) + b * i) * (w - j) + (c * (w - i) + d * i) * j) / (w * w) - gz(x + i, y + j)));
      }
    }
    return most;
  };
  for (let y = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      const qx = clamp(cx, x * B, x * B + B) - cx, qy = clamp(cy, y * B, y * B + B) - cy;
      if (qx * qx + qy * qy > rr || !raw[(y * B + 4 + M) * N + x * B + 4 + M]) continue;
      grain[y * m + x] = off(x * B, y * B, B) < 0.2 ? B : Math.max(off(x * B, y * B, 4), off(x * B + 4, y * B, 4), off(x * B, y * B + 4, 4), off(x * B + 4, y * B + 4, 4)) < 0.3 ? 4 : 2;
    }
  }
  const spots = new Int32Array(C * C).fill(-1);
  const spot = (x, y) => {
    const c = y * C + x;
    if (spots[c] < 0) spots[c] = floor.put((x - cx) * s, -(y - cy) * s, gz(x, y), 0, 0, 0, 1, 0, 0, gz(x, y));
    return spots[c];
  };
  const step = (x, y, own) => Math.min(own, x >= 0 && y >= 0 && x < m && y < m && grain[y * m + x] || own);
  for (let y = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      const own = grain[y * m + x], X0 = x * B, Y0 = y * B;
      if (!own) continue;
      const quad = (u, v, w) => { const a = spot(u, v), b = spot(u + w, v), c = spot(u, v + w), d = spot(u + w, v + w); under.push(a, c, d, a, d, b); };
      if (own === 2) { for (let j = 0; j < B; j += 2) for (let i = 0; i < B; i += 2) quad(X0 + i, Y0 + j, 2); continue; }
      const side = [step(x - 1, y, own), step(x, y + 1, own), step(x + 1, y, own), step(x, y - 1, own)];
      if (Math.min(...side) === B) { quad(X0, Y0, B); continue; }
      // A fan around the middle that also uses the corners of finer neighbours, so that no gap opens.
      const rim = [];
      for (let k = 0; k < 4; k++) {
        const [u, v, du, dv] = [[X0, Y0, 0, 1], [X0, Y0 + B, 1, 0], [X0 + B, Y0 + B, 0, -1], [X0 + B, Y0, -1, 0]][k];
        for (let q = 0; q < B; q += side[k]) rim.push(spot(u + du * q, v + dv * q));
      }
      const mid = spot(X0 + B / 2, Y0 + B / 2);
      rim.forEach((a, k) => under.push(mid, a, rim[(k + 1) % rim.length]));
    }
  }

  // Roofs: the outline of each flat piece, cut into triangles.
  const nv = [], comp = new Int32Array(n * n), stack = [];
  const corner = (c, p) => {
    const v = vertex(c, partOf[p], p);
    if (nv[v] === undefined) {
      const [a, b] = P[p], q = Math.hypot(a / s, b / s, 1), y = Math.min(n - 1, (c / C) | 0), x = Math.min(n - 1, c % C);
      nv[v] = mesh.put(X(c), Y(c), vz[v], hash(p), -a / s / q, b / s / q, 1 / q, 1, vz[v], g[y * n + x]);
    }
    return nv[v];
  };
  let pieces = 0, forced = 0;
  const done = new Uint8Array(C * C);                                          // bit d: a loop left this corner in direction d
  for (let i = 0; i < n * n; i++) {
    const p = F[i];
    if (p <= 0 || comp[i]) continue;
    const k = ++pieces, loops = [], cells = [i];
    comp[i] = k; stack.push(i);
    while (stack.length) {
      const c = stack.pop();
      for (const q of four(c, c % n, n)) if (q >= 0 && q < n * n && !comp[q] && F[q] === p) { comp[q] = k; stack.push(q); cells.push(q); }
    }
    const mine = (x, y) => x >= 0 && y >= 0 && x < n && y < n && comp[y * n + x] === k;
    for (const cell of cells) {
      // Every loop has a step to the east with the piece on its left hand: below the cell there is another piece.
      const x0 = cell % n, y0 = (cell / n) | 0;
      if (mine(x0, y0 + 1) || done[(y0 + 1) * C + x0] & 1) continue;
      let x = x0, y = y0 + 1, d = 0;
      const loop = [];
      do {
        const c = y * C + x;
        done[c] |= 1 << d;
        if (kept[c]) loop.push(c);
        x += DX[d]; y += DY[d];
        // Cells ahead on the left and on the right.
        const al = d === 0 ? mine(x, y - 1) : d === 1 ? mine(x, y) : d === 2 ? mine(x - 1, y) : mine(x - 1, y - 1);
        const ar = d === 0 ? mine(x, y) : d === 1 ? mine(x - 1, y) : d === 2 ? mine(x - 1, y - 1) : mine(x, y - 1);
        if (!al) d = (d + 3) % 4; else if (ar) d = (d + 1) % 4;
      } while (!(x === x0 && y === y0 + 1 && d === 0));
      if (loop.length > 2) loops.push(loop);
    }
    forced += earcut(loops, px, py, (a, b, c) => tri(corner(c, p), corner(b, p), corner(a, p)));
  }
  const roofs = index.length / 3, roof = cover(mesh.i16, index, n, s, cx, cy);

  // Walls, and the fine outline along eaves and house corners.
  const lines = [], posts = new Map();
  for (const [c0, c1, l, r, e0, e1] of walls) {
    const a = partOf[l] * (l > 0), b = partOf[r] * (r > 0);
    if (a === b) continue;                                                        // a ridge
    const x0 = X(c0), y0 = Y(c0), x1 = X(c1), y1 = Y(c1), len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 0.02) continue;
    const za = [vz[vertex(c0, a)], vz[vertex(c1, a)]], zb = [vz[vertex(c0, b)], vz[vertex(c1, b)]];
    const w0 = wall.get(e0) || [0, 0, 0], w1 = wall.get(e1) || [0, 0, 0], u0 = c0 === e0 >> 1 ? w0[0] : w0[1], u1 = c1 === e1 >> 1 ? w1[0] : w1[1];
    const d0 = za[0] - zb[0], d1 = za[1] - zb[1];
    // Towards the left hand; the wall looks to the lower side.
    const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
    const piece = (t0, t1) => {
      const at = (q, t) => q[0] + (q[1] - q[0]) * t, up = at(za, t0) + at(za, t1) > at(zb, t0) + at(zb, t1), T = up ? za : zb, U = up ? zb : za, sign = up ? -1 : 1;
      const top0 = Math.max(at(T, t0), at(U, t0)), top1 = Math.max(at(T, t1), at(U, t1)), low0 = at(U, t0), low1 = at(U, t1), high = top0 + top1 - low0 - low1;
      if (high < 0.1) return;
      const ground = a === 0 || b === 0, k = ground && w0[2] && high > 9 ? 2 : 3, f = ground ? 1.2 : 0.1;
      const ax = x0 + (x1 - x0) * t0, ay = y0 + (y1 - y0) * t0, bx = x0 + (x1 - x0) * t1, by = y0 + (y1 - y0) * t1, ua = u0 + (u1 - u0) * t0, ub = u0 + (u1 - u0) * t1;
      const N0 = nx * sign, N1 = ny * sign;
      const v0 = mesh.put(ax, ay, low0 - f, ua, N0, N1, 0, k, top0, low0), v1 = mesh.put(bx, by, low1 - f, ub, N0, N1, 0, k, top1, low1);
      const v2 = mesh.put(ax, ay, top0, ua, N0, N1, 0, k, top0, low0), v3 = mesh.put(bx, by, top1, ub, N0, N1, 0, k, top1, low1);
      if ((by - ay) * N0 - (bx - ax) * N1 > 0) { tri(v0, v1, v2); tri(v2, v1, v3); } else { tri(v1, v0, v2); tri(v1, v2, v3); }
      if (high > 3) {
        lines.push(ax, ay, top0 - base, bx, by, top1 - base);
        for (const [c, z, zb_, x, y] of [[c0, top0, low0, ax, ay], [c1, top1, low1, bx, by]]) {
          const o = posts.get(c);
          if (!o) posts.set(c, [N0, N1]);
          else if (o[0] * N0 + o[1] * N1 < 0.8) lines.push(x, y, zb_ - base, x, y, z - base);
        }
      }
    };
    // Where the two roofs cross, the wall changes its side.
    if (d0 * d1 < 0 && Math.min(Math.abs(d0), Math.abs(d1)) > 0.3) { const t = d0 / (d0 - d1); piece(0, t); piece(t, 1); } else piece(0, 1);
  }
  const fronts = index.length / 3 - roofs;
  const chim = chimneys(h, roofH, lab, inside, n);
  for (const { x, y, z, top, a } of chim) {
    const ca = Math.cos(a), sa = Math.sin(a), X0 = (x - cx) * s, Y0 = -(y - cy) * s, bw = 1, bd = 0.32;
    const p = [[-bw, -bd], [bw, -bd], [bw, bd], [-bw, bd]].map(([u, w]) => [X0 + u * ca - w * sa, Y0 + u * sa + w * ca]);
    for (let i = 0; i < 4; i++) {
      const q = p[i], r = p[(i + 1) % 4], l = Math.hypot(r[0] - q[0], r[1] - q[1]), nx = (r[1] - q[1]) / l, ny = -(r[0] - q[0]) / l;
      const v = mesh.put(q[0], q[1], z, 0, nx, ny, 0, 4, top, z), w = mesh.put(r[0], r[1], z, 0, nx, ny, 0, 4, top, z);
      const v2 = mesh.put(q[0], q[1], top, 0, nx, ny, 0, 4, top, z), w2 = mesh.put(r[0], r[1], top, 0, nx, ny, 0, 4, top, z);
      tri(v, w, v2); tri(v2, w, w2);
    }
    const v = p.map((q) => mesh.put(q[0], q[1], top, 0, 0, 0, 1, 4, top, z));
    tri(v[0], v[1], v[2]); tri(v[0], v[2], v[3]);
  }
  const trees = crowns(h, g, kind, lab, inside, n, s, cx, cy, base);
  return {
    raw, base, houses: pack(mesh, index), floor: pack(floor, under), lines: new Float32Array(lines), trees, ground: g, roof, air: air(raw, g, greenery(kind, n), N, n, s),
    stats: {
      ms: Math.round(performance.now() - t0), parts, pieces, forced, triangles: (index.length + under.length) / 3,
      ground: under.length / 3, roofs, walls: fronts, chimneys: chim.length, vertices: mesh.count + floor.count, edges: lines.length / 6, trees: trees.length / 8,
    },
  };
}

/** Height of the roofs of the model per cell, cm over base, 0 = none. The cells around a roof get its height too,
 *  because the GPU smooths the light between the cells. */
function cover(v, index, n, s, cx, cy) {
  const out = new Uint16Array(n * n);
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] * 8, index[t + 1] * 8, index[t + 2] * 8];
    const xa = v[a] / 100 / s + cx - 0.5, ya = -v[a + 1] / 100 / s + cy - 0.5, xb = v[b] / 100 / s + cx - 0.5, yb = -v[b + 1] / 100 / s + cy - 0.5, xc = v[c] / 100 / s + cx - 0.5, yc = -v[c + 1] / 100 / s + cy - 0.5;
    const area = (xb - xa) * (yc - ya) - (xc - xa) * (yb - ya);
    if (Math.abs(area) < 1e-6) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(xa, xb, xc))), x1 = Math.min(n - 1, Math.floor(Math.max(xa, xb, xc)));
    const y0 = Math.max(0, Math.ceil(Math.min(ya, yb, yc))), y1 = Math.min(n - 1, Math.floor(Math.max(ya, yb, yc)));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = ((x - xa) * (yc - ya) - (xc - xa) * (y - ya)) / area, q = ((xb - xa) * (y - ya) - (x - xa) * (yb - ya)) / area;
        if (p < -1e-3 || q < -1e-3 || p + q > 1.001) continue;
        out[y * n + x] = Math.max(out[y * n + x], v[a + 2] + (v[b + 2] - v[a + 2]) * p + (v[c + 2] - v[a + 2]) * q);
      }
    }
  }
  for (let k = 0; k < 2; k++) {
    const old = out.slice();
    for (let y = 1; y < n - 1; y++) for (let x = 1, i = y * n + 1; x < n - 1; x++, i++) if (!old[i]) out[i] = Math.max(old[i - 1], old[i + 1], old[i - n], old[i + n]);
  }
  return out;
}

/** Room for vertices that grows. */
function store(room, base) {
  let i16, i8, u8;
  const o = {
    count: 0,
    grow(to) {
      const b = new ArrayBuffer(to * 16), old = o.data;
      o.data = new Uint32Array(b); i16 = o.i16 = new Int16Array(b); i8 = new Int8Array(b); u8 = new Uint8Array(b);
      if (old) o.data.set(old);
    },
    put(x, y, z, u, nx, ny, nz, kind, top, bottom) {
      if (o.count * 4 === o.data.length) o.grow(o.count * 2);
      const a = o.count * 8, b = o.count * 16 + 8;
      i16[a] = Math.round(x * 100); i16[a + 1] = Math.round(y * 100); i16[a + 2] = Math.round((z - base) * 100); i16[a + 3] = Math.round(u * 100);
      i8[b] = Math.round(nx * 127); i8[b + 1] = Math.round(ny * 127); i8[b + 2] = Math.round(nz * 127); u8[b + 3] = kind;
      i16[a + 6] = Math.round((top - base) * 100); i16[a + 7] = Math.round((bottom - base) * 100);
      return o.count++;
    },
  };
  o.grow(room);
  return o;
}

/** Cuts a polygon with holes into triangles by clipping ears. loops: lists of corners. Points on straight
 *  edges are kept, because a neighbour may have a corner there. Returns how many ears had to be forced. */
function earcut(loops, px, py, out) {
  const xs = [], ys = [], at = [], prev = [], next = [];
  const area = (a, b, c) => (ys[b] - ys[a]) * (xs[c] - xs[b]) - (xs[b] - xs[a]) * (ys[c] - ys[b]);   // < 0: b is convex
  const node = (c, x, y) => { at.push(c); xs.push(x); ys.push(y); prev.push(0); next.push(0); return at.length - 1; };
  const size = (l) => { let sum = 0; for (let i = 0, j = l.length - 1; i < l.length; j = i++) sum += (px[l[j]] - px[l[i]]) * (py[l[i]] + py[l[j]]); return sum; };
  const ring = (l, way) => {
    const list = way === size(l) > 0 ? l : l.slice().reverse(), from = at.length;
    list.forEach((c) => node(c, px[c], py[c]));
    for (let i = from; i < at.length; i++) { prev[i] = i === from ? at.length - 1 : i - 1; next[i] = i === at.length - 1 ? from : i + 1; }
    return from;
  };
  if (!loops.length) return 0;
  const sizes = loops.map((l) => Math.abs(size(l)));
  const big = sizes.indexOf(Math.max(...sizes));
  const outer = ring(loops[big], true);
  const inTri = (a, b, c, p) => {
    const x = xs[p], y = ys[p];
    return (xs[c] - x) * (ys[a] - y) >= (xs[a] - x) * (ys[c] - y) && (xs[a] - x) * (ys[b] - y) >= (xs[b] - x) * (ys[a] - y) && (xs[b] - x) * (ys[c] - y) >= (xs[c] - x) * (ys[b] - y);
  };
  const locally = (a, b) => (area(prev[a], a, next[a]) < 0 ? area(a, b, next[a]) >= 0 && area(a, prev[a], b) >= 0 : area(a, b, prev[a]) < 0 || area(a, next[a], b) < 0);
  // Holes: a cut from their leftmost corner to the outline.
  const holes = loops.filter((_, k) => k !== big).map((l) => {
    const from = ring(l, false);
    let left = from;
    for (let p = next[from]; p !== from; p = next[p]) if (xs[p] < xs[left] || (xs[p] === xs[left] && ys[p] < ys[left])) left = p;
    return left;
  }).sort((a, b) => xs[a] - xs[b]);
  for (const h of holes) {
    const hx = xs[h], hy = ys[h];
    let q = -Infinity, m = -1, p = outer;
    do {
      const o = next[p];
      if (hy <= ys[p] && hy >= ys[o] && ys[o] !== ys[p]) {
        const x = xs[p] + (hy - ys[p]) * (xs[o] - xs[p]) / (ys[o] - ys[p]);
        if (x <= hx && x > q) { q = x; m = xs[p] < xs[o] ? p : o; }
      }
      p = o;
    } while (p !== outer);
    if (m < 0) continue;
    // A corner inside the triangle hole - hit - m would cross the cut: take the one with the flattest view.
    const stop = m, mx = xs[m], my = ys[m], A = node(-1, hy < my ? hx : q, hy), B = node(-1, mx, my), D = node(-1, hy < my ? q : hx, hy);
    let flat = Infinity;
    p = m;
    do {
      if (hx >= xs[p] && xs[p] >= mx && hx !== xs[p] && inTri(A, B, D, p)) {
        const tan = Math.abs(hy - ys[p]) / (hx - xs[p]);
        if (locally(p, h) && (tan < flat || (tan === flat && xs[p] > xs[m]))) { m = p; flat = tan; }
      }
      p = next[p];
    } while (p !== stop);
    const a2 = node(at[m], xs[m], ys[m]), b2 = node(at[h], hx, hy), an = next[m], bp = prev[h];
    next[m] = h; prev[h] = m; next[a2] = an; prev[an] = a2; next[b2] = a2; prev[a2] = b2; next[bp] = b2; prev[b2] = bp;
  }
  let ear = outer, stop = ear, forced = 0;
  const cut = (b) => { const a = prev[b], c = next[b]; if (at[a] !== at[b] && at[b] !== at[c] && at[a] !== at[c]) out(at[a], at[b], at[c]); next[a] = c; prev[c] = a; };
  while (next[next[ear]] !== ear && next[ear] !== ear) {
    const a = prev[ear], c = next[ear];
    let good = area(a, ear, c) < 0;
    for (let p = next[c]; good && p !== a; p = next[p]) {
      if (!(xs[p] === xs[a] && ys[p] === ys[a]) && inTri(a, ear, c, p) && area(prev[p], p, next[p]) >= 0) good = false;
    }
    if (good) { cut(ear); ear = next[c]; stop = ear; if (next[ear] === ear) break; continue; }
    ear = c;
    if (ear !== stop) continue;
    // The lines cross each other a little: drop a corner without size, else cut the smallest convex one.
    let best = -1, least = Infinity;
    for (let p = ear, k = 0; k === 0 || p !== ear; p = next[p], k = 1) { const v = area(prev[p], p, next[p]), z = v <= 0 ? -v : 1e6 + v; if (z < least) { least = z; best = p; } }
    if (least > 0.02 && least < 1e6) forced++;
    const n = next[best];
    cut(best); ear = n; stop = n;
  }
  return forced;
}

/** Triangles from the middle outwards, in chunks that 16 bit indices can address.
 *  chunks: [first vertex, first index, count]; rings[r]: indices needed for a radius of 10 (r + 1) m. */
function pack({ data: v, i16, count: vertices }, index) {
  const count = index.length / 3, ring = new Uint8Array(count), rings = new Array(33).fill(0);
  for (let q = 0; q < count; q++) {
    let near = 1e9;
    for (let k = 0; k < 3; k++) { const a = index[q * 3 + k] * 8; near = Math.min(near, Math.hypot(i16[a], i16[a + 1])); }
    ring[q] = Math.min(31, near / 1000);
    rings[ring[q] + 1]++;
  }
  for (let q = 1; q < 33; q++) rings[q] += rings[q - 1];
  const at = rings.slice(), order = new Uint32Array(count);
  for (let q = 0; q < count; q++) order[at[ring[q]]++] = q;
  const local = new Int32Array(vertices).fill(-1), used = [], out = new Uint16Array(index.length);
  let from = new Uint32Array(vertices + 1000), n = 0, base = 0, start = 0;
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
  const out = h.slice(), w = new Float32Array(9);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const i = y * n + x;
      if (kind[i] !== 1) continue;
      let m = 0;
      for (let j = -n; j <= n; j += n) {
        for (let q = i + j - 1; q <= i + j + 1; q++) {
          if (kind[q] !== 1) continue;
          let k = m++;
          for (const v = h[q]; ; k--) { if (k && w[k - 1] > v) w[k] = w[k - 1]; else { w[k] = v; break; } }
        }
      }
      out[i] = w[m >> 1];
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
      for (let j = -2; j <= 2; j++) {
        let c = 0, sx = 0, xx = 0, sz = 0, xz = 0, zz = 0;
        for (let k = -2, q = i + j * n - 2; k <= 2; k++, q++) {
          if (lab[q] !== l) continue;
          const z = h[q] - h[i];
          c++; sx += k; xx += k * k; sz += z; xz += k * z; zz += z * z;
        }
        m[0] += c; m[1] += sx; m[2] += j * c; m[3] += xx; m[4] += j * sx; m[5] += sz; m[6] += xz; m[7] += j * sz; m[8] += zz; m[9] += j * j * c;
      }
      if (m[0] < 7) continue;
      const p = solve(m);
      ga[i] = p[0]; gb[i] = p[1];
      res[i] = Math.sqrt(Math.max(0, (m[8] - p[0] * m[6] - p[1] * m[7] - p[2] * m[5]) / m[0]));
    }
  }
  const order = [];
  for (let i = 0; i < n * n; i++) if (lab[i] && res[i] < 0.45) order.push(i);
  order.sort((a, b) => res[a] - res[b]);
  const P = [null];
  for (const s of order) {
    if (pid[s]) continue;
    const id = P.length, l = lab[s], ox = s % n, oy = (s / n) | 0, m = sums(), list = [];
    let p = [ga[s], gb[s], h[s]], turn = 12;
    pid[s] = id; list.push(s);
    for (let k = 0; k < list.length; k++) {
      const c = list[k], x = c % n, y = (c / n) | 0;
      add(m, x - ox, y - oy, h[c]);
      if (m[0] >= turn) { p = solve(m); turn *= 1.6; }
      for (const q of four(c, x, n)) {
        if (q < 0 || q >= n * n || pid[q] || lab[q] !== l) continue;
        const u = q % n - ox, v = ((q / n) | 0) - oy;
        if (Math.abs(h[q] - p[0] * u - p[1] * v - p[2]) < 0.42 && (res[q] > 0.3 || Math.hypot(ga[q] - p[0], gb[q] - p[1]) < 0.42)) { pid[q] = id; list.push(q); }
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
  const ring = new Int32Array(8);
  for (let t = 0; t < 6; t++) {
    const out = pid.slice(), hard = t < 4 ? 5 : 1.5;
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x, a = pid[i];
        if (!a) continue;
        let best = a, most = -1e9;
        let k = 0, border = false;
        for (const j of AROUND) {
          const q = i + (j >> 2) * n + (j & 3) - 1, same = lab[q] === lab[i];
          ring[k++] = same ? pid[q] : -pid[q];              // negative: of another part
          if (same && pid[q] !== a) border = true;
        }
        if (!border) continue;
        const look = (c) => {
          let near = 0;
          for (let q = 0; q < 8; q++) if (ring[q] === c || ring[q] === -c) near++;
          const score = near - Math.min(err(i, c), 1.2) * hard;
          if (score > most) { most = score; best = c; }
        };
        look(a);
        for (let q = 0; q < 8; q++) if (ring[q] > 0 && ring[q] !== a && ring.indexOf(ring[q]) === q) look(ring[q]);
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

// The eight cells around one: row * 4 + column + 1, first the four direct ones.
const AROUND = [0, 2, -3, 5, -4, -2, 4, 6];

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
function straighten(line, px, py, C, wall, s, fixed, kept) {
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
  for (const i of k) kept[line[at(i)]] = 1;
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
        wall.set(id, [forward ? u[0] : u[1], forward ? u[1] : u[0], windows]);
      }
      last = t;
    }
  }
}

// The four neighbours of a cell, always in the same array: 160 000 small arrays per step would cost 10 MB.
const FOUR = new Int32Array(4);
function four(c, x, n) { FOUR[0] = x ? c - 1 : -1; FOUR[1] = x < n - 1 ? c + 1 : -1; FOUR[2] = c - n; FOUR[3] = c + n; return FOUR; }

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Per 2 x 2 cells: share of the sky that the ground sees (soft corners), share of green around. 0..255 each. */
function air(raw, g, green, N, n, s) {
  const m = n / 2, M = (N - n) / 2, out = new Uint8Array(m * m * 2), at = [], far = [];
  for (let a = 0; a < 16; a++) {
    const w = (a + 0.5) * Math.PI / 8;
    for (let t = 1.5; t < 34; t *= 1.28) { at.push(Math.round(Math.sin(w) * t) * N + Math.round(Math.cos(w) * t)); far.push(0.1 / (t * s)); }
  }
  const steps = at.length / 16;
  for (let y = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      const i = y * 2 * n + x * 2, c = (y * 2 + M) * N + x * 2 + M, z = (g[i] + 0.5) * 10;
      let open = 0;
      for (let q = 0; q < at.length;) {
        let best = 0;
        for (const end = q + steps; q < end; q++) {
          const w = raw[c + at[q]], up = ((w & 32767) - z) * far[q] * (w > 32767 ? 0.35 : 1);
          if (up > best) best = up;
        }
        open += 1 - best / Math.sqrt(1 + best * best);
      }
      out[(y * m + x) * 2] = open / 16 * 255;
      out[(y * m + x) * 2 + 1] = green[i] * 255;
    }
  }
  return out;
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
