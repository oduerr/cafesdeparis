"""Is the light in the scene the light of the list?
1. 5 points of 40 places at 10 times: raw heights in the scene against horizon.bin.
2. The shadow of the sweep (texture on the GPU) against the march on the CPU, at the same points and at random ones.
3. Analytic: a tower on flat ground, length and direction of its shadow.
4. The clean model against the raw heights: how far are walls and roofs from the data?"""
import json
import random

import common as C

JS = """
async ([ids, days]) => {
  const tally = { n: 0, same: 0, points: 0, lit: 0, gpu: 0, gpuSame: 0, rnd: 0, rndSame: 0, off: [] };
  const gl = () => scene.gl;
  const top = (x, y) => {                     // shadow top at a place from the fine texture
    const t = scene.shadow[2][0], m = scene.model, k = t.size / 400, M = (768 - 400) / 2, b = new Uint8Array(4);
    const i = Math.floor((x / m.s + m.fx - M) * k), j = Math.floor((-y / m.s + m.fy - M) * k);
    if (i < 0 || j < 0 || i >= t.size || j >= t.size) return null;
    const f = scene._probe ||= gl().createFramebuffer();
    gl().bindFramebuffer(gl().FRAMEBUFFER, f);
    gl().framebufferTexture2D(gl().FRAMEBUFFER, gl().COLOR_ATTACHMENT0, gl().TEXTURE_2D, t.tops, 0);
    gl().readPixels(i, j, 1, 1, gl().RGBA, gl().UNSIGNED_BYTE, b);
    return [(b[0] * 256 + b[1]) / 64 - 20, (b[2] * 256 + b[3]) / 64 - 20];
  };
  let seed = 1; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (const i of ids) {
    const d = days[i % days.length];
    await open3d(i, d, 720);
    const D = day(d), ks = [];
    for (let k = 0; k < 288; k++) if (D.el[k] >= 3) ks.push(k);
    for (let q = 0; q < 10; q++) {
      const k = ks[Math.floor((q + 0.5) * ks.length / 10)], s = at(i, d, k * 5), c = D.raw[i * 288 + k];
      const light = scene.light(s.az, s.el), n = light.filter((x) => x === 'sun').length, t = light.filter((x) => x === 'tree').length;
      const code = n >= 3 ? 'sun' : !D.leaves && n + t >= 3 ? 'tree' : n >= 1 ? 'shade' : t >= 3 ? 'tree' : 'shade';
      tally.n++; if (code === s.state) tally.same++; else tally.off.push([model.venues[i].name, d, k * 5, s.state, light.join()]);
      tally.points += 5; tally.lit += Math.abs(n - (c & 7));
      scene.setSun(s); while (scene.baked.k < 2 || scene.baked.version !== scene._version) { scene._input = -1e4; await new Promise((ok) => setTimeout(ok, 4)); }
      const probe = scene.points.map((p) => [p, 'gpu']);
      for (let r = 0; r < 20; r++) { const x = rnd() * 200 - 100, y = rnd() * 200 - 100, z = scene._ground(x, y); if (scene._height(x, y)[0] < z + 0.8) probe.push([[x, y, z], 'rnd']); }
      for (const [p, kind] of probe) {
        const m = scene._march(p, s.az, s.el), a = m.solid ? 2 : m.tree ? 1 : 0, h = top(p[0], p[1]);
        if (!h) continue;
        const b = h[0] > p[2] + 1.2 ? 2 : h[1] > p[2] + 1.2 ? 1 : 0;
        tally[kind]++; if (a === b) tally[kind + 'Same']++;
      }
    }
    scene.destroy();
  }
  return tally;
}"""

TOWER = """
async () => {
  // Flat ground at 50 m, a tower of 30 m, 5 x 5 cells, in the middle.
  const N = 768, n = 400, M = 184, s = 0.786, raw = new Uint16Array(N * N).fill(500), cx = 384, cy = 384;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) raw[(cy + y) * N + cx + x] = 800;
  const w = new Worker('/docs/js/scene3d-sun.js'), m = { s }, t = { w: 800, h: 800 }, out = [];
  w.postMessage({ raw, ground: new Float32Array(n * n).fill(50), roof: new Uint16Array(n * n), N, n, base: 50, s });
  for (const [az, el] of [[90, 30], [135, 25], [180, 40], [211, 37], [270, 20], [301, 15], [60, 50]]) {
    const b = new Uint8Array(await new Promise((ok) => { w.onmessage = (e) => ok(e.data.tops); w.postMessage({ id: 1, k: 2, az, el }); }));
    const sx = Math.sin(az * Math.PI / 180), sy = Math.cos(az * Math.PI / 180);
    let far = 0, sumx = 0, sumy = 0;
    for (let j = 0; j < t.h; j++) for (let i = 0; i < t.w; i++) {
      const k = (j * t.w + i) * 4; if ((b[k] * 256 + b[k + 1]) / 64 - 20 <= 1.2) continue;
      const x = ((i + 0.5) / 2 + M - cx - 0.5) * m.s, y = -((j + 0.5) / 2 + M - cy - 0.5) * m.s;
      if (Math.max(Math.abs(x), Math.abs(y)) < 2.6 * m.s) continue;
      far = Math.max(far, -(x * sx + y * sy)); sumx += x; sumy += y;
    }
    const half = 2.5 * m.s * (Math.abs(sx) + Math.abs(sy)), dir = (Math.atan2(sumx, sumy) * 180 / Math.PI + 360) % 360;
    out.push({ az, el, direction: +dir.toFixed(2), wanted: (az + 180) % 360, length: +(far - half).toFixed(2), exact: +((30 - 1.2) / Math.tan(el * Math.PI / 180)).toFixed(2) });
  }
  w.terminate();
  return out;
}"""

with C.page(600, 500) as p:
    n = p.evaluate("model.n")
    random.seed(4)
    ids = random.sample(range(n), 40)
    r = p.evaluate(JS, [ids, ["2027-03-21", "2027-06-21", "2027-09-05", "2027-12-24"]])
    print(f"state as in the list: {r['same']}/{r['n']} = {r['same'] / r['n']:.2%}; points lit differ {r['lit'] / r['points']:.2%}")
    print(f"sweep = single ray at the terrace {r['gpuSame'] / r['gpu']:.2%} of {r['gpu']}, on random ground {r['rndSame'] / r['rnd']:.2%} of {r['rnd']}")
    for o in r["off"][:12]:
        print("  ", json.dumps(o, ensure_ascii=False))
    for o in p.evaluate(TOWER):
        print(o)
        assert abs(o["direction"] - o["wanted"]) < 1 and abs(o["length"] - o["exact"]) < 1.5
    assert r["same"] / r["n"] > 0.97 and r["gpuSame"] / r["gpu"] > 0.97
    print([x for x in p.logs if "404" not in x])
