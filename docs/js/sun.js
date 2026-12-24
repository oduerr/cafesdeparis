// Position of the sun after J. Meeus, "Astronomical Algorithms" (chapter 25, the formulas NOAA uses),
// with nutation, aberration, parallax and refraction. Error in Paris 2020 to 2040: below 0.02° (tests/js/sun.test.js).

const RAD = Math.PI / 180;

/** Refraction in degrees for a true elevation in degrees (Saemundsson; 1013 hPa, 12 °C). */
export function refraction(h) {
  if (h < -0.9) return 0;
  return (1.02 / Math.tan((h + 10.3 / (h + 5.11)) * RAD) / 60) * (1013.25 / 1010) * (283 / 285);
}

/** Writes azimuth and elevation (degrees) to `out`; no other allocation, so it can run in every frame. */
export function sunInto(ms, lat, lon, out) {
  const jdUt = ms / 86400000 + 2440587.5;
  const T = (jdUt + 72 / 86400 - 2451545) / 36525; // TT − UT ≈ 72 s in these years
  const L0 = 280.46646 + T * (36000.76983 + T * 0.0003032);
  const M = (357.52911 + T * (35999.05029 - T * 0.0001537)) * RAD;
  const C = (1.914602 - T * (0.004817 + T * 0.000014)) * Math.sin(M)
    + (0.019993 - T * 0.000101) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  const om = (125.04452 - 1934.136261 * T) * RAD;
  const dPsi = -0.00478 * Math.sin(om);                       // nutation in longitude
  const lam = (L0 + C - 0.00569 + dPsi) * RAD;                // apparent longitude
  const eps = (23.4392911 - T * 0.0130042 + 0.00256 * Math.cos(om)) * RAD;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const Tu = (jdUt - 2451545) / 36525;
  const gst = 280.46061837 + 360.98564736629 * (jdUt - 2451545) + 0.000387933 * Tu * Tu + dPsi * Math.cos(eps);
  const H = (((gst + lon) % 360) * RAD) - ra;                 // hour angle
  const phi = lat * RAD;
  const sinH = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  let el = Math.asin(sinH) / RAD;
  el -= 0.00244 * Math.cos(el * RAD);                         // parallax
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) / RAD + 180;
  out.azimuth = ((az % 360) + 360) % 360;
  out.elevation = el + refraction(el);
  return out;
}

/** Azimuth (clockwise from true north) and apparent elevation of the centre of the sun, in degrees. */
export function sunPosition(date, lat, lon) {
  return sunInto(+date, lat, lon, { azimuth: 0, elevation: 0 });
}

/** Sunrise, sunset (upper edge of the sun on a flat horizon) and solar noon of the UTC day of `date`. */
export function sunTimes(date, lat, lon) {
  const day0 = Math.floor(+date / 86400000) * 86400000;
  const o = { azimuth: 0, elevation: 0 };
  let noon = day0 + 43200000 - lon * 240000;
  for (let i = 0; i < 4; i++) {
    sunInto(noon, lat, lon, o);
    noon += (180 - o.azimuth) * 240000 * 0.7; // converges in a few steps
  }
  for (let i = 0, a = noon - 1200000, b = noon + 1200000; i < 24; i++) {
    const m = (a + b) / 2;
    if (sunInto(m, lat, lon, o).azimuth < 180) a = m; else b = m;
    noon = m;
  }
  const cross = (a, b) => { // a: below the horizon, b: above
    for (let i = 0; i < 26; i++) {
      const m = (a + b) / 2;
      if (sunInto(m, lat, lon, o).elevation > -0.267) b = m; else a = m;
    }
    return new Date(b);
  };
  return { rise: cross(noon - 43200000, noon), set: cross(noon + 43200000, noon), noon: new Date(noon) };
}
