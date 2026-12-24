// A stand-in for docs/js/scene3d.js with the same interface (CONTRACT.md, "3D view"), for the tests in tools/.
// It draws a plain picture and writes down every call. window.__stub = {fail | slow | lose} injects errors.
export async function openScene(container, options) {
  const how = window.__stub || {}, log = (window.__scenes ||= { open: 0, made: 0, last: null });
  if (how.slow) await new Promise((r) => setTimeout(r, how.slow));
  if (how.fail) throw new Error('no WebGL2');
  const cv = document.createElement('canvas');
  cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
  container.append(cv);
  const g = cv.getContext('2d');
  let sun = null, path = [], error = () => {}, view = { bearing: 0, pitch: 50, distance: 260 };
  const draw = () => {
    cv.width = container.clientWidth; cv.height = container.clientHeight;
    g.fillStyle = '#ece3cf'; g.fillRect(0, 0, cv.width, cv.height);
    const x = cv.width / 2, y = cv.height / 2, r = Math.min(x, y) * 0.8, at = (p) => [x + Math.sin(p.az / 57.3) * r * Math.cos(p.el / 57.3), y - Math.cos(p.az / 57.3) * r * Math.cos(p.el / 57.3)];
    for (const p of path) if (p.state !== 'night') { g.fillStyle = { sun: '#ffc91f', tree: '#a9c26a', shade: '#6f83bd' }[p.state]; g.fillRect(...at(p), 5, 5); if (p.label) { g.fillStyle = '#14224d'; g.fillText(p.label, ...at(p)); } }
    if (sun) { g.fillStyle = sun.state === 'sun' ? '#ffc91f' : '#6f83bd'; g.beginPath(); g.arc(...at(sun), 12, 0, 7); g.fill(); g.fillRect(x - 6, y - 6, 12, 12); }
    g.fillStyle = '#14224d'; g.fillText('STUB', x - 14, y + 30);
  };
  log.open++; log.made++;
  const scene = { options, calls: { setSun: 0, setPath: 0, resize: 0 }, get sun() { return sun; }, get path() { return path; }, lose: () => error(new Error('context lost')),
    setSun(s) { scene.calls.setSun++; sun = s; draw(); }, setPath(p) { scene.calls.setPath++; path = p; draw(); }, setView(v) { Object.assign(view, v); }, getView: () => ({ ...view }),
    resize() { scene.calls.resize++; draw(); }, destroy() { log.open--; cv.width = cv.height = 0; cv.remove(); }, onError(f) { error = f; } };
  log.last = scene;
  return scene;
}
