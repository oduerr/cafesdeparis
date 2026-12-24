// The site's clock and sun for awkward instants, as JSON on stdout.
import { fromParis, toParis } from '../../docs/js/time.js';
import { sunPosition, sunTimes } from '../../docs/js/sun.js';
const days = ['2027-03-27','2027-03-28','2027-03-29','2027-10-30','2027-10-31','2027-11-01','2027-06-21','2027-12-21','2028-02-29','2027-01-01','2027-12-31'];
const out = [];
for (const day of days) for (const min of [0,30,60,119,120,150,180,240,420,720,1020,1300,1439]) {
  const ms = fromParis(day, min), b = toParis(ms), s = sunPosition(ms, 48.862, 2.388);
  out.push({ day, min, ms, back: b, az: s.azimuth, el: s.elevation });
}
const times = days.map((d) => { const s = sunTimes(fromParis(d, 720), 48.862, 2.388); return { d, rise: +s.rise, set: +s.set, noon: +s.noon }; });
console.log(JSON.stringify({ out, times }));
