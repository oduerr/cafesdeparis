import test from 'node:test';
import assert from 'node:assert/strict';
import { quaternion, axes, camera, handCamera, direction, azimuthOf, project, focal, headingOffset, smooth, ALL_TEXTS, FOV } from '../../docs/js/ar.js';

const W = 400, H = 800, f = focal(FOV, W, H), RAD = Math.PI / 180;
const near = (a, b, e = 1e-6, m) => { assert.equal(a.length, b.length); a.forEach((x, j) => assert.ok(Math.abs(x - b[j]) < e, `${m || ''} ${a} ≠ ${b}`)); };
const at = (az, el, cam, w = W, h = H) => project(direction(az, el), cam, f, w, h);

test('the quaternion is the matrix of the W3C text', () => {
  for (const [a, b, g] of [[0, 0, 0], [30, 80, -20], [200, 120, 60], [355, -40, 10]]) {
    const [cA, sA, cB, sB, cG, sG] = [a, b, g].flatMap((x) => [Math.cos(x * RAD), Math.sin(x * RAD)]);
    const [X, Y, Z] = axes(quaternion(a, b, g));
    near(X, [cA * cG - sA * sB * sG, sA * cG + cA * sB * sG, -cB * sG]);
    near(Y, [-cB * sA, cA * cB, sB]);
    near(Z, [cG * sA * sB + cA * sG, sA * sG - cA * cG * sB, cB * cG]);
  }
});
test('upright, facing south: south in the middle, west on the right, higher is up', () => {
  const cam = camera(quaternion(180, 90, 0));
  near(cam.ahead, [0, -1, 0]); near(cam.up, [0, 0, 1]); near(cam.right, [-1, 0, 0]);
  near(at(180, 0, cam), [W / 2, H / 2]);
  assert.ok(at(200, 0, cam)[0] > W / 2 && at(160, 0, cam)[0] < W / 2);
  near(at(180, 20, cam), [W / 2, H / 2 - f * Math.tan(20 * RAD)]);
  assert.equal(at(0, 0, cam), null);
  near(at(180, FOV / 2, cam), [W / 2, 0]); // half of the field of view ends at the edge of the long side
});
test('facing south and tilted up by 45°', () => near(at(180, 45, camera(quaternion(180, 135, 0))), [W / 2, H / 2]));
test('landscape, both ways', () => {
  // the top of the phone points to the east (left when facing south), then to the west
  for (const [top, angle] of [[[1, 0, 0], 90], [[-1, 0, 0], 270]]) {
    const Z = [0, 1, 0], Y = top, X = [Y[1] * Z[2] - Y[2] * Z[1], Y[2] * Z[0] - Y[0] * Z[2], Y[0] * Z[1] - Y[1] * Z[0]];
    // the angles of this position: beta 0, gamma ±90
    const g = X[2] < 0 ? 90 : -90, a = [0, 90, 180, 270].find((x) => { const [x1, y1, z1] = axes(quaternion(x, 0, g)); return [...x1, ...y1, ...z1].every((v, j) => Math.abs(v - [...X, ...Y, ...Z][j]) < 1e-9); });
    assert.notEqual(a, undefined);
    const cam = camera(quaternion(a, 0, g), angle);
    near(cam.up, [0, 0, 1]); near(cam.ahead, [0, -1, 0]);
    near(at(180, 0, cam, H, W), [H / 2, W / 2]);
    assert.ok(at(200, 0, cam, H, W)[0] > H / 2);
  }
});
test('zenith: lying on the back of the hand, screen down', () => {
  const cam = camera(quaternion(0, 180, 0));
  near(cam.ahead, [0, 0, 1]);
  near(at(123, 90, cam), [W / 2, H / 2]);
});
test('true north: 2° declination moves the camera to the right, the sun to the left', () => {
  const cam = camera(quaternion(180, 90, 0), 0, 2);
  assert.ok(Math.abs(azimuthOf(cam.ahead) - 182) < 1e-9);
  assert.ok(at(180, 0, cam)[0] < W / 2);
});
test('the camera by hand is the same as the one of the sensors', () => {
  const a = handCamera(180, 45), b = camera(quaternion(180, 135, 0));
  for (const k of ['right', 'up', 'ahead']) near(a[k], b[k]);
});
test('object-fit: cover', () => {
  // 720 × 1280 in 400 × 800: the height decides; in 400 × 500 the width decides and the top is cut off
  assert.ok(Math.abs(focal(65, 400, 800, 720, 1280) - 400 / Math.tan(32.5 * RAD)) < 1e-6);
  assert.ok(Math.abs(focal(65, 400, 500, 720, 1280) - (1280 * 400) / 720 / 2 / Math.tan(32.5 * RAD)) < 1e-6);
});
test('iPhone: the heading gives north for any zero of alpha, flat and upright; not on the side', () => {
  for (const beta of [0, 45, 90, 110]) for (const zero of [0, 77, 250]) { // the phone looks to 200° magnetic
    const q = quaternion(160 + zero, beta, 0), o = headingOffset(q, 200), [, Y, Z] = axes(q);
    const look = beta < 45 ? Y : Z.map((x) => -x);
    assert.ok(Math.abs(((azimuthOf(look) + o + 360) % 360) - 200) < 1e-6, `${beta} ${zero} ${o}`);
  }
  assert.equal(headingOffset(quaternion(0, 0, 90), 200), null);
});
test('smoothing: trembling is damped, a turn arrives within 0.2 s, the short way round', () => {
  const a = quaternion(359.8, 90, 0), still = smooth(a, quaternion(0.2, 90, 0), 16), az = (q) => azimuthOf(camera(q).ahead);
  const d = (az(a) - az(still) + 540) % 360 - 180;
  assert.ok(d > 0 && d < 0.1, String(d));
  let q = quaternion(350, 90, 0);
  for (let j = 0; j < 12; j++) q = smooth(q, quaternion(20, 90, 0), 16);
  assert.ok(Math.abs(((az(q) - 340 + 540) % 360) - 180) < 2, String(az(q)));
});
test('texts: the same keys in all languages', () => {
  for (const l of ['fr', 'en']) assert.deepEqual(Object.keys(ALL_TEXTS[l]), Object.keys(ALL_TEXTS.de));
});
