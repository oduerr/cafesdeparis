// Forecast from Open-Meteo (CC BY 4.0) for one fixed point in Paris. The position of the user is never sent.
const URL_ = 'https://api.open-meteo.com/v1/forecast?latitude=48.86&longitude=2.385'
  + '&hourly=temperature_2m,cloud_cover,direct_radiation,sunshine_duration'
  + '&timezone=Europe%2FParis&timeformat=unixtime&forecast_days=16';

export class Weather {
  constructor() { this.t0 = 0; this.n = 0; this.loaded = 0; }

  /** True when a forecast is there; never throws. */
  async load() {
    if (Date.now() - this.loaded < 3600000) return true;
    try {
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), 12000);
      const r = await fetch(URL_, { signal: c.signal });
      clearTimeout(timer);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const h = (await r.json()).hourly;
      let n = h.time.length;
      while (n && h.sunshine_duration[n - 1] == null) n--; // the last hours can be empty
      this.h = h; this.t0 = h.time[0] * 1000; this.n = n; this.loaded = Date.now();
      return true;
    } catch (e) {
      return this.n > 0;
    }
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
    const cloud = mix(this.h.cloud_cover);
    let sun = Math.min(1, this.h.sunshine_duration[i + 1] / 3600);
    // "Sunshine" needs 120 W/m². A low sun can miss that under a clear sky, so there the clouds decide.
    if (elevation < 10) sun = Math.max(sun, 1 - cloud / 100);
    return { sun, cloud, temp: mix(this.h.temperature_2m), direct: this.h.direct_radiation[i + 1], days: (ms - this.loaded) / 86400000 };
  }
}

/** clear | mixed | cloudy | overcast */
export function sky(w) {
  return w.sun >= 0.75 ? 'clear' : w.sun >= 0.35 ? 'mixed' : w.sun >= 0.08 ? 'cloudy' : 'overcast';
}
