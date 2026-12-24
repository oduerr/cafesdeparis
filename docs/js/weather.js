// Forecast from Open-Meteo (CC BY 4.0) for one fixed point in Paris. The position of the user is never sent.
import { MIN_ELEVATION } from './model.js';
import { pause } from './logic.js';

const URL_ = 'https://api.open-meteo.com/v1/forecast?latitude=48.86&longitude=2.385'
  + '&hourly=temperature_2m,cloud_cover,direct_radiation,sunshine_duration'
  + '&timezone=Europe%2FParis&timeformat=unixtime&forecast_days=16';

export class Weather {
  constructor() { this.t0 = 0; this.n = 0; this.loaded = 0; this.fails = 0; this.next = 0; this.running = null; }

  /** Loads when needed: once an hour, after an error with growing pauses, never twice at the same time. Never throws. */
  load() {
    const now = Date.now();
    if (now - this.loaded < 3600000 || now < this.next) return this.running || Promise.resolve();
    return (this.running ||= this.fetch().finally(() => { this.running = null; }));
  }

  async fetch() {
    const c = new AbortController();
    const timer = setTimeout(() => c.abort(), 12000);
    try {
      const r = await fetch(URL_, { signal: c.signal });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const h = (await r.json()).hourly;
      let n = h.time.length;
      while (n && h.sunshine_duration[n - 1] == null) n--; // the last hours can be empty
      if (!n) throw new Error('empty forecast');
      this.h = h; this.t0 = h.time[0] * 1000; this.n = n; this.loaded = Date.now();
      this.fails = 0; this.next = 0;
    } catch {
      this.next = Date.now() + pause(++this.fails);
    } finally { clearTimeout(timer); }
  }

  /**
   * Weather at an instant, or null outside the forecast.
   * sun: expected share of sunshine in that hour (0 to 1). Open-Meteo gives sunshine and radiation for the
   * hour BEFORE the time stamp, temperature and cloud cover for the time stamp itself.
   */
  at(ms, elevation = 90) {
    if (!this.n) return null;
    const x = (ms - this.t0) / 3600000, i = Math.floor(x), f = x - i;
    if (x < 0 || i + 1 >= this.n) return null;
    const mix = (a) => a[i] + (a[i + 1] - a[i]) * f;
    const cloud = mix(this.h.cloud_cover), night = elevation < MIN_ELEVATION;
    let sun = night ? 0 : Math.min(1, this.h.sunshine_duration[i + 1] / 3600);
    // "Sunshine" needs 120 W/m². A low sun can miss that under a clear sky, so there the clouds decide.
    if (!night && elevation < 10) sun = Math.max(sun, 1 - cloud / 100);
    return { sun, cloud, night, temp: mix(this.h.temperature_2m), direct: this.h.direct_radiation[i + 1], days: (ms - this.loaded) / 86400000 };
  }
}

/** clear | mixed | cloudy | overcast, and "night" for a clear sky without sun */
export function sky(w) {
  const s = w.night ? 1 - w.cloud / 100 : w.sun;
  return s >= 0.75 ? (w.night ? 'night' : 'clear') : s >= 0.35 ? 'mixed' : s >= 0.08 ? 'cloudy' : 'overcast';
}
