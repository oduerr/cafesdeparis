"""Time of a frame while the slider is dragged, time to open, bytes. bench.py; ENGINE=webkit|firefox"""
import os

import common as C

JS = """async (mode) => {
  const gl = scene.gl, px = new Uint8Array(4), t = [], cpu = [];
  for (let q = 0; q < 80; q++) {
    if (mode === 'sun') scene.setSun({ az: 100 + q * 2, el: 12 + q % 30, state: 'sun' }); else scene.setView({ bearing: q * 4 });
    cancelAnimationFrame(scene._raf); scene._raf = 0; scene._pass = 0;
    const a = performance.now();
    scene._draw(a);
    cpu.push(performance.now() - a);
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.frame.fbo); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);   // waits for the GPU
    t.push(performance.now() - a);
    if (q % 10 === 9) await new Promise((ok) => setTimeout(ok));
  }
  t.sort((a, b) => a - b); cpu.sort((a, b) => a - b);
  return `median ${t[40].toFixed(1)} ms, 95 % ${t[76].toFixed(1)} ms (CPU ${cpu[40].toFixed(1)} ms)`;
}"""
for w, h, dpr in ((412, 860, 2.625), (1024, 1366, 2)):
    with C.page(w, h, dpr) as p:
        sizes = []
        p.on("response", lambda r: "/tiles/" in r.url and r.status == 200 and sizes.append(int(r.headers.get("content-length") or 0)))
        for i in (84, 1343):
            sizes.clear()
            ms = p.evaluate("async (i) => { day('2027-03-21'); const a = performance.now(); await open3d(i, '2027-03-21', 875); const b = performance.now(); await still(); return [b - a, performance.now() - a]; }", i)
            s = p.evaluate("scene.stats")
            print(os.environ.get("ENGINE", "chromium"), f"{w}x{h} place {i}: open {ms[0]:.0f} ms (model {s['ms']}), still picture after {ms[1]:.0f} ms, {len(sizes)} tiles {sum(sizes) / 1e6:.2f} MB, {s['triangles']} triangles")
            print("   sun moves ", p.evaluate(JS, "sun"), "\n   view moves", p.evaluate(JS, "view"))
            p.evaluate("scene.destroy()")
