// Start of the app: state, map, and the loop that brings a time change to the screen.
import { loadModel, STEP, STEPS, SUN, SET, PARIS, MIN_ELEVATION } from './model.js';
import { toParis, fromParis, addDays, isDay, hhmm, parseHhmm, dayDate, daysBetween } from './time.js';
import { Weather, sky } from './weather.js';
import { Hours, hoursReady, UNKNOWN, CLOSED, HOLIDAY } from './hours.js';
import { longSunLimit, countSunny, bestStep, isLate, kindMatches, plain } from './logic.js';
import { TimeBar } from './timebar.js';
import { Sheet } from './sheet.js';
import { basemapStyle, setDusk, SHADOWS_BEFORE } from './basemap.js';
import { addStateImages, stateSvg, SKY } from './icons.js';
import { PLACES } from './places.js';
import { setLang, detectLang, getLang } from './i18n.js';
import * as V from './views.js';

const { t, tn, esc } = V;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const dataBase = new URL('data/', document.baseURI);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const S = {
  day: '', min: 720, follow: true,      // the selected time; follow = "now"
  sel: -1,                              // index of the open place
  kinds: new Set(), open: false, long: false,
  ref: null,                            // {lon, lat, name, me}: distances are measured from here
  shown: 30, shadows: store.get('shadows') !== '0',
};
let M, D, H, map, bar, sheet, shadow = null;
let inView = null;                      // Uint8Array: place is in the visible part of the map
let mapCodes = null, mapReady = false;  // state that each marker shows now
let wxTried = false;
const wx = new Weather();

const stepNow = () => Math.min(STEPS - 1, Math.round(S.min / STEP));
const today = () => toParis(Date.now()).day;

// ---------- time ----------
function setNow() {
  const p = toParis(Date.now());
  S.day = p.day; S.min = p.min; S.follow = true;
}
function useDay() {
  D = M.day(S.day);
  bar.setDay(D.k0, D.k1);
  H.setDay(S.day);
  prepareHours();
  fillClouds();
}
function setTime(min, final) {
  if (min != null) { S.min = min; S.follow = false; }
  schedule(final);
}
function setDay(day, min) {
  const wasNow = S.follow;
  S.day = day; S.follow = false;
  useDay();
  countDay();
  if (min != null) S.min = min;
  else if (wasNow && (S.min < D.k0 * STEP || S.min > D.k1 * STEP)) {
    const b = bestStep(D, bar.counts, D.k0, sunshine(D));
    S.min = (b < 0 ? Math.round((D.k0 + D.k1) / 2) : b) * STEP;
  }
  S.min = Math.round(Math.min(D.k1 * STEP, Math.max(D.k0 * STEP, S.min)) / STEP) * STEP;
  schedule(true);
}
function fillClouds() {
  for (let k = D.k0; k <= D.k1; k++) {
    const w = wx.at(fromParis(S.day, k * STEP), D.el[k]);
    bar.cloud[k] = w ? w.sun : 1;
  }
}

// ---------- filters ----------
const kindOk = (i) => kindMatches(M.venues[i], S.kinds);
function matches(i, k) {
  if (!kindOk(i)) return false;
  if (S.open && H.at(i, k) === CLOSED) return false; // unknown hours stay, marked as unknown
  return true;
}
const longEnough = (i, k, day = D) => !S.long || k <= longSunLimit(day)[i];
const filtered = () => S.kinds.size || S.open || S.long;

/** Number of sunny places in the view for each step of the day, with all filters. */
function countOf(day, out) {
  const pass = (i) => { const r = H.row(i, day.day); return r && r.map((x) => (x === CLOSED ? 0 : 1)); };
  return countSunny(day, { use: (i) => inView[i] && kindOk(i), open: S.open ? pass : null, long: S.long, out });
}
let nextBest = null; // the best time tomorrow; computed when it is needed
function countDay() {
  countOf(D, bar.counts);
  let m = 1;
  for (const c of bar.counts) if (c > m) m = c;
  bar.max = m;
  nextBest = null;
}
const sunshine = (day) => (k) => wx.at(fromParis(day.day, k * STEP), day.el[k])?.sun;
function bestOf(T) {
  const c = countOf(T);
  return { T, c, b: bestStep(T, c, T.k0, sunshine(T)) };
}

async function prepareHours() {
  if (await H.prepare()) { countDay(); schedule(true); }
}

// ---------- distance ----------
const mLat = 111200, mLon = 111320 * Math.cos((PARIS.lat * Math.PI) / 180);
const dist = (v) => (S.ref ? Math.hypot((v.lat - S.ref.lat) * mLat, (v.lon - S.ref.lon) * mLon) : null);

// ---------- list ----------
/** D, k: day and step for the sun; kh: step for the opening hours (they differ after sunset). */
function ranked(k, D, kh, late) {
  const out = [];
  for (let i = 0; i < M.n; i++) {
    if (!inView[i] || !matches(i, kh) || !longEnough(i, k, D)) continue;
    const code = D.code(i, k), v = M.venues[i];
    let s = 0;
    if (late) s = D.longestFrom(i, k) * STEP;
    else if (D.good[i * STEPS + k]) s = (code === SUN ? 1000 : 800) + Math.min(180, (D.sunnyUntil(i, k) - k) * STEP);
    else {
      const n = D.sunnyFrom(i, k);
      if (n > k) s = 600 - (n - k) * STEP + Math.min(120, (D.sunnyUntil(i, n) - n) * STEP) / 3;
      if (code !== SET) s = Math.max(s, code * 60); // partial 60, trees 120
    }
    const h = H.at(i, kh);
    if (h === CLOSED) s -= 420; else if (h === UNKNOWN || h === HOLIDAY) s -= S.open ? 450 : 40; // with the filter after the certain ones
    if (V.outOfSeason(v, S.day)) s -= 500;
    if (v.unsure) s -= 80;
    if (S.ref) s -= Math.min(450, dist(v) * 0.12); // 1 minute of walking costs about 10 minutes of sun
    out.push([s, i]);
  }
  return out.sort((a, b) => b[0] - a[0]);
}

function headHtml(k) {
  const night = D.el[k] < MIN_ELEVATION;
  let n = 0, all = 0, off = 0;
  for (let i = 0; i < M.n; i++) {
    if (!inView[i] || !matches(i, k) || !longEnough(i, k)) continue;
    all++;
    if (D.code(i, k) === SUN) { n++; if (V.outOfSeason(M.venues[i], S.day)) off++; }
  }
  const w = wx.at(fromParis(S.day, S.min), D.el[k]);
  const grey = w && w.sun < 0.2;
  let big, sub;
  if (night) {
    big = t('night');
    sub = `${t('nightSub', { rise: hhmm(D.rise), set: hhmm(D.set) })}.`;
  } else {
    big = tn(grey ? 'cloudedN' : S.follow ? 'nSun' : 'nSunThen', n);
    sub = [t('ofView', { m: V.num(all) }), off ? tn('offSeasonN', off) : ''].filter(Boolean).join(', ') + '.';
    if (grey) sub = `${V.cap(t(`sky.${sky(w)}`))}, ${V.temp(w.temp)}. ${t('wxGrey')} ${V.cap(sub)}`;
    else if (n * 20 < all && D.maxElevation < 25) sub += ` ${t('lowSun', { deg: V.deg(D.maxElevation) })}`;
    sub = V.cap(sub);
  }
  // offer a better time: later today, else any time of the day, else tomorrow
  const isToday = S.day === today();
  const from = isToday ? Math.max(D.k0, Math.ceil(toParis(Date.now()).min / STEP)) : D.k0;
  let cta = '';
  const kb = bestStep(D, bar.counts, from, sunshine(D)), nb = kb >= 0 ? bar.counts[kb] : 0;
  if (nb && n < 0.6 * nb && Math.abs(kb - k) > 2) cta = `<button class="cta" type="button" data-go="${S.day}|${kb * STEP}">${stateSvg(SUN)}<span>${tn('best', nb, { time: hhmm(kb * STEP) })}</span></button>`;
  else if (isToday && !n && !nb) {
    const { T, c, b } = (nextBest ||= bestOf(M.day(addDays(S.day, 1))));
    if (b >= 0) cta = `<button class="cta" type="button" data-go="${T.day}|${b * STEP}">${stateSvg(SUN)}<span>${tn('bestTomorrow', c[b], { time: hhmm(b * STEP) })}</span></button>`;
  } else if (!n && !nb && all) sub += ` ${t('noneAllDay')}`;
  // few places here, many elsewhere: offer the whole area
  if (!night && n < 8) {
    let total = 0;
    for (let i = 0; i < M.n; i++) if (D.code(i, k) === SUN && matches(i, k) && longEnough(i, k)) total++;
    if (total > 3 * n + 5) cta += `<button class="cta second" type="button" data-all>${tn('everywhere', total)}</button>`;
  }
  return `<p class="big" tabindex="-1">${esc(big)}</p><p class="sub">${esc(sub)}</p>${cta ? `<div class="ctas">${cta}</div>` : ''}`;
}

function chipsHtml() {
  const c = (key, on, label) => `<button class="chip" type="button" data-f="${key}" aria-pressed="${on}">${esc(label)}</button>`;
  return `<div class="chips" role="group" aria-label="${t('filters')}">${c('open', S.open, t('openNow'))}${c('long', S.long, t('longSun'))}`
    + ['cafe', 'bar', 'restaurant', 'square', 'park'].map((x) => c(x, S.kinds.has(x), t(`kindsMany.${x}`))).join('') + '</div>';
}

let listEl = null;
function renderList(k, full) {
  const scroll = $('scroll');
  if (!listEl || !scroll.contains(listEl)) {
    scroll.innerHTML = `${chipsHtml()}<p class="note" id="note" hidden></p><ul id="list"></ul><div id="after"></div>`;
    listEl = $('list');
  }
  if (sheet.pos === 'peek' && !sheet.wide.matches && !full) return;
  // after sunset the list shows the sun of the next day
  const late = isLate(D, k);
  const LD = late ? M.day(addDays(S.day, 1)) : D, lk = late ? LD.k0 : k;
  const r = ranked(lk, LD, k, late);
  listEl.classList.toggle('late', late);
  const focus = document.activeElement?.dataset?.i;
  listEl.innerHTML = r.slice(0, S.shown).map(([, i]) => V.rowHtml(M.venues[i], i, LD, lk, H, dist(M.venues[i]), k)).join('');
  if (focus) listEl.querySelector(`[data-i="${focus}"]`)?.focus({ preventScroll: true });
  const txt = [];
  if (S.open) {
    if (H.done < M.n) txt.push(t('hoursLoading'));
    else for (const [state, key] of [[HOLIDAY, 'holidayN'], [UNKNOWN, 'unknownN']]) {
      const n = r.filter(([, i]) => H.at(i, k) === state).length;
      if (n) txt.push(tn(key, n));
    }
  }
  if (late) txt.push(t('nextDay'));
  const note = $('note');
  note.hidden = !txt.length; note.textContent = txt.join(' ');
  $('after').innerHTML = r.length > S.shown ? `<button class="more" type="button" id="more">${t('more')}</button>`
    : r.length ? '' : `<div class="empty"><p>${t('nothing')}</p><button class="more" type="button" id="widen">${t(filtered() ? 'reset' : 'widen')}</button></div>`;
}

function renderDetail(k, full) {
  const i = S.sel, v = M.venues[i];
  if (full || !$('verdict')) {
    const focus = $('head').contains(document.activeElement) && document.activeElement.id;
    $('head').innerHTML = V.detailHead(v, i, D, k, S.day === today());
    $('scroll').innerHTML = V.detailBody(v, i, D, k, H, dist(v), S.ref ? (S.ref.me ? t('here') : t('near', { p: S.ref.name })) : '');
    listEl = null;
    if (focus) $(focus)?.focus({ preventScroll: true });
  } else $('verdict').innerHTML = V.verdictHtml(D, i, k, S.day === today());
  const w = wx.at(fromParis(S.day, S.min), D.el[k]);
  $('dwx').innerHTML = V.weatherHtml(w, S.day < today(), wx.n ? '' : wxTried ? 'failed' : 'loading');
  $('dopen').textContent = V.cap(V.hoursText(H, v, i, k));
  $('dpoints').textContent = D.el[k] < MIN_ELEVATION ? t('nightSub', { rise: hhmm(D.rise), set: hhmm(D.set) }) : t(V.isGround(v) ? 'pointsGround' : 'points', { n: D.raw[i * STEPS + k] & 7 });
}

// ---------- frame ----------
let raf = 0, needFinal = false, lastSlow = 0, slowTimer = 0;
function schedule(final) {
  if (final) needFinal = true;
  raf ||= requestAnimationFrame(frame);
}
function frame() {
  raf = 0;
  const final = needFinal; needFinal = false;
  const k = stepNow(), night = D.el[k] < MIN_ELEVATION;
  $('time').textContent = hhmm(Math.floor(S.min));
  bar.setTime(S.min, night ? t('nightText', { t: hhmm(S.min) }) : `${hhmm(S.min)}, ${tn('nSunThen', bar.counts[k])}`);
  bar.draw();
  document.documentElement.style.setProperty('--now', `${Math.min(100, Math.max(0, ((S.min / STEP - D.k0) / (D.k1 - D.k0)) * 100)).toFixed(2)}%`);
  paintMarkers(k);
  if (shadow) {
    const a = Math.min(STEPS - 2, Math.floor(S.min / STEP)), f = S.min / STEP - a;
    const turn = ((D.az[a + 1] - D.az[a] + 540) % 360) - 180; // around midnight the azimuth jumps from 360 to 0
    shadow.setVisible(S.shadows); // the layer draws its own dusk for a low sun
    shadow.setSun(D.az[a] + turn * f, D.el[a] + (D.el[a + 1] - D.el[a]) * f);
  }
  if (mapReady) setDusk(map, D.el[k], !!shadow && S.shadows);
  // the list and the texts do not need every frame
  const now = performance.now();
  clearTimeout(slowTimer);
  if (final || now - lastSlow > 110) { lastSlow = now; slow(k, final); } else slowTimer = setTimeout(() => schedule(false), 120);
}
function slow(k, final) {
  renderClock();
  if (S.sel >= 0) renderDetail(k, final);
  else { writeHead(headHtml(k)); renderList(k, final); }
  if (final) { saveHash(); announce(); labelData(k); shadow?.setTreeStrength(D.leaves ? 0.75 : 0.25); }
}

/** Writes the head of the list only when it is new, and keeps the keyboard focus on its button. */
let headNow = '';
function writeHead(h) {
  const head = $('head');
  if (h === headNow && !$('verdict')) return;
  const was = head.contains(document.activeElement) && document.activeElement;
  head.innerHTML = headNow = h;
  if (was) (head.querySelector('all' in was.dataset ? '[data-all]' : '[data-go]') || head.querySelector('.big')).focus({ preventScroll: true });
}
/** Tells a screen reader the new result, a moment after the last change. The slider already speaks for itself. */
let liveTimer;
function announce() {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    const s = $('head').querySelector('.big')?.textContent || '';
    if (S.sel < 0 && document.activeElement !== $('slider') && $('live').textContent !== s) $('live').textContent = s;
  }, 900);
}

function renderClock() {
  const d = dayDate(S.day), n = daysBetween(today(), S.day);
  $('day-name').textContent = n === 0 || n === 1 ? t(n ? 'tomorrow' : 'today') : V.dateShort(d) + (Math.abs(n) > 300 ? ` ${S.day.slice(0, 4)}` : '');
  $('now').setAttribute('aria-pressed', String(S.follow));
  const w = wx.at(fromParis(S.day, S.min), D.el[stepNow()]);
  $('wx').innerHTML = w ? `${SKY[sky(w)]}<span>${esc(t(`sky.${sky(w)}`))}, ${V.temp(w.temp)}</span>`
    : `<span>${wxTried ? t(n < 0 ? 'wxPastShort' : wx.n ? 'wxNoneShort' : 'wxFailShort') : ''}</span>`;
}

function renderDays() {
  const t0 = today();
  let h = '';
  for (let n = 0; n < 7; n++) {
    const day = addDays(t0, n), w = wx.at(fromParis(day, 780));
    const name = n < 2 ? t(n ? 'tomorrow' : 'today') : V.dateShort(dayDate(day)).split(/,? /).slice(0, 2).join(' ');
    h += `<button type="button" data-day="${day}" aria-pressed="${day === S.day}"${w ? ` title="${esc(t(`sky.${sky(w)}`))}"` : ''}>${w ? SKY[sky(w)] : ''}<span>${esc(name)}</span></button>`;
  }
  const other = daysBetween(t0, S.day) > 6 || S.day < t0;
  $('days').innerHTML = `${h}<label aria-pressed="${other}"><span>${other ? esc(V.dateShort(dayDate(S.day))) : t('otherDay')}</span><input type="date" id="date" aria-label="${t('pickDay')}" value="${S.day}" min="2020-01-01" max="2040-12-31"></label>`;
}

// ---------- map ----------
const setFs = (i, c) => map.setFeatureState({ source: 'places', id: i }, { c });
function paintMarkers(k) {
  if (!mapReady) return;
  for (let i = 0; i < M.n; i++) {
    const c = i !== S.sel && (!matches(i, k) || !longEnough(i, k)) ? 9 : D.code(i, k);
    if (c !== mapCodes[i]) { mapCodes[i] = c; setFs(i, c); }
  }
}
function labelData(k) {
  if (!mapReady) return;
  map.getSource('names').setData({ type: 'FeatureCollection', features: M.venues.flatMap((v, i) => (mapCodes[i] === 9 ? [] : [{
    type: 'Feature', geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
    properties: { n: v.name, s: mapCodes[i] === SUN ? 0 : v.kind === 'cafe' ? 1 : 2 },
  }])) });
}
function selectionData() {
  if (!mapReady) return;
  const v = M.venues[S.sel];
  const pt = (o, p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [o.lon, o.lat] }, properties: { p } });
  map.getSource('marks').setData({ type: 'FeatureCollection', features: [...(v ? [pt(v, 'sel')] : []), ...(S.ref ? [pt(S.ref, S.ref.me ? 'me' : 'ref')] : [])] });
}

function initMap() {
  let w = 180, s = 90, e = -180, n = -90;
  for (const v of M.venues) { w = Math.min(w, v.lon); e = Math.max(e, v.lon); s = Math.min(s, v.lat); n = Math.max(n, v.lat); }
  M.box = { w, s, e, n };
  try {
    map = new maplibregl.Map({
      container: 'map', style: basemapStyle(), center: [2.3812, 48.8652], zoom: 14.6, minZoom: 10.8, maxZoom: 19.5,
      maxBounds: [[w - 0.14, s - 0.12], [e + 0.14, n + 0.12]], attributionControl: false, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
      fadeDuration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200,
      locale: { 'Map.Title': t('title') },
    });
  } catch (err) {
    console.warn(err); map = null;
    $('map').innerHTML = `<p style="padding:90px 24px">${t('mapError')}</p>`;
    return;
  }
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  map.on('error', (ev) => console.warn('map:', ev.error?.message || ev));
  map.on('moveend', () => { updateView(); });
  // not "load": that one waits for the tiles, and a slow tile server must not hide the markers
  map.once('style.load', async () => {
    await addStateImages(map);
    const pts = { type: 'FeatureCollection', features: M.venues.map((v, i) => ({ type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [v.lon, v.lat] }, properties: {} })) };
    const empty = { type: 'FeatureCollection', features: [] };
    map.addSource('places', { type: 'geojson', data: pts, buffer: 32 });
    map.addSource('names', { type: 'geojson', data: empty });
    map.addSource('marks', { type: 'geojson', data: empty });
    map.addLayer({ id: 'marks-ref', type: 'circle', source: 'marks', filter: ['!=', ['get', 'p'], 'sel'], paint: { 'circle-radius': ['match', ['get', 'p'], 'me', 8, 7], 'circle-color': '#1d3c8f', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
    // One layer for each state, the sun on top. The state is a feature state: a new time repaints, nothing is laid out again.
    for (const c of [4, 0, 1, 2, 3]) {
      const big = c === SUN ? 1.12 : c === 0 ? 0.82 : c === SET ? 0.6 : 1;
      map.addLayer({ id: `st${c}`, type: 'symbol', source: 'places',
        layout: { 'icon-image': `st${c}`, 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.3 * big, 14, 0.55 * big, 15.5, 0.85 * big, 17, 1.05 * big, 19, 1.4 * big] },
        paint: { 'icon-opacity': ['case', ['==', ['feature-state', 'c'], c], 1, 0], 'icon-opacity-transition': { duration: 0 } } });
    }
    map.addLayer({ id: 'names', type: 'symbol', source: 'names', minzoom: 15.6,
      layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 15.6, 11.5, 18, 14], 'text-variable-anchor': ['top', 'left', 'right', 'bottom'], 'text-radial-offset': 0.95, 'text-justify': 'auto', 'text-max-width': 9, 'symbol-sort-key': ['get', 's'] },
      paint: { 'text-color': ['match', ['get', 's'], 0, '#14224d', '#3d4a73'], 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.8 } });
    map.addLayer({ id: 'marks-sel', type: 'circle', source: 'marks', filter: ['==', ['get', 'p'], 'sel'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 13, 17, 20], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#1d3c8f', 'circle-stroke-width': 4 } });
    mapCodes = new Uint8Array(M.n).fill(255);
    mapReady = true;
    selectionData();
    schedule(true);
    performance.mark('map-ready');
    initShadow();
  });
  map.on('click', (ev) => {
    if (!mapReady) return;
    const r = 24, { x, y } = ev.point;
    let best = -1, d = 1e9;
    for (const f of map.queryRenderedFeatures([[x - r, y - r], [x + r, y + r]], { layers: ['st3', 'names'] })) {
      if (f.id == null || mapCodes[f.id] === 9) continue;
      const v = M.venues[f.id], p = map.project([v.lon, v.lat]);
      const q = Math.hypot(p.x - x, p.y - y) - (mapCodes[f.id] === SUN ? 4 : 0);
      if (q < d) { d = q; best = f.id; }
    }
    if (best >= 0) select(best, { fly: false }); else closePlace();
  });
  map.on('mousemove', (ev) => { map.getCanvas().style.cursor = mapReady && map.queryRenderedFeatures([[ev.point.x - 8, ev.point.y - 8], [ev.point.x + 8, ev.point.y + 8]], { layers: ['st3'] }).length ? 'pointer' : ''; });
}

async function initShadow() {
  try {
    const { ShadowLayer } = await import('./shadow-layer.js');
    shadow = new ShadowLayer({ tilesUrl: 'tiles/', receiverHeight: 1.2 }) /* the same eye height as in the horizon profiles */;
    shadow.addTo(map, SHADOWS_BEFORE);
    window.__shadow = shadow;
    schedule(true);
  } catch (e) { console.warn('no shadow layer:', e.message); shadow = null; }
}

/** Marks the places in the part of the map that nothing covers. */
function updateView(quiet) {
  if (!map) { inView.fill(1); return; }
  const p = sheet.padding(), c = map.getContainer();
  const a = map.unproject([p.left, p.top]), b = map.unproject([c.clientWidth - p.right, c.clientHeight - p.bottom]);
  let any = false;
  for (let i = 0; i < M.n; i++) {
    const v = M.venues[i];
    inView[i] = v.lon >= a.lng && v.lon <= b.lng && v.lat <= a.lat && v.lat >= b.lat ? 1 : 0;
    any ||= inView[i];
  }
  S.shown = 30;
  if (!quiet) { countDay(); schedule(true); }
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function flyTo(o, zoom) {
  if (!map) { schedule(true); return; }
  const p = sheet.padding();
  map.easeTo({ center: [o.lon, o.lat], zoom: Math.max(map.getZoom(), zoom), padding: { top: 0, left: 0, right: 0, bottom: 0 }, offset: [(p.left - p.right) / 2, (p.top - p.bottom) / 2], duration: calm() ? 0 : 650 });
}

function showAll() {
  const b = M.box, p = sheet.padding();
  map?.fitBounds([[b.w, b.s], [b.e, b.n]], { padding: { top: p.top + 10, bottom: p.bottom + 10, left: p.left + 10, right: p.right + 10 }, duration: calm() ? 0 : 600 });
}

// ---------- selection and address ----------
function select(i, { fly = true, push = true } = {}) {
  const before = S.sel;
  S.sel = i;
  if (i >= 0) {
    if (before < 0) select.scroll = $('scroll').scrollTop;
    renderDetail(stepNow(), true);
    $('scroll').scrollTop = 0;
    if (sheet.pos === 'peek' || sheet.pos === 'full') sheet.set('half');
    if (fly) flyTo(M.venues[i], 16.6);
    $('dname').focus({ preventScroll: true });
  } else {
    listEl = null;
    writeHead(headHtml(stepNow()));
    renderList(stepNow(), true);
    $('scroll').scrollTop = select.scroll || 0;
    listEl.querySelector(`[data-i="${before}"]`)?.focus({ preventScroll: true });
  }
  selectionData();
  if (push && i >= 0 && before < 0) pushPlace();
  schedule(true);
}
// The address holds place, day and time. An open place is ONE entry on top of the list in the history:
// Back closes it, closing it in the page goes back, and neither changes the time.
let hashTimer, closing = false;
function hashNow() {
  const p = [];
  if (S.sel >= 0) p.push(`v=${encodeURIComponent(M.venues[S.sel].id).replace(/%2F/g, '/')}`);
  if (!S.follow) p.push(`d=${S.day}`, `t=${hhmm(S.min)}`);
  return location.pathname + location.search + (p.length ? `#${p.join('&')}` : '');
}
function toHistory(how, pushed) {
  try { history[how]({ app: true, pushed, id: S.sel >= 0 ? M.venues[S.sel].id : null }, '', hashNow()); } catch { /* Safari: too many calls */ }
}
function writeHash() {
  clearTimeout(hashTimer);
  if (!closing) toHistory('replaceState', !!history.state?.pushed && S.sel >= 0);
}
function saveHash() { clearTimeout(hashTimer); hashTimer = setTimeout(writeHash, 300); }
function pushPlace() {
  clearTimeout(hashTimer);
  if (closing) return; // the way back is not finished; onHistory writes the entry
  const i = S.sel;
  S.sel = -1; toHistory('replaceState', false); // the list below gets the present time
  S.sel = i; toHistory('pushState', true);
}
function closePlace() {
  if (S.sel < 0) return;
  const pushed = history.state?.pushed && !closing;
  select(-1);
  if (pushed) {
    closing = true; clearTimeout(hashTimer);
    history.back();
    setTimeout(() => { if (closing) { closing = false; writeHash(); } }, 1000); // in case the browser does not answer
  }
}
function onHistory(e) {
  if (closing) { closing = false; if (S.sel >= 0) pushPlace(); else writeHash(); return; }
  if (!e.state?.app) { // a new address typed by hand
    const v = readHash();
    useDay(); countDay();
    if (v !== S.sel) select(v, { push: false }); else schedule(true);
    return;
  }
  const v = e.state.id == null ? -1 : M.venues.findIndex((x) => x.id === e.state.id);
  if (v !== S.sel) select(v, { push: false }); else schedule(true);
}
function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  const d = q.get('d'), tt = parseHhmm(q.get('t'));
  if (isDay(d) && d >= '2020' && d < '2041') { S.day = d; S.follow = false; S.min = tt ?? 13 * 60; }
  else if (tt != null) { S.day = today(); S.min = tt; S.follow = false; }
  else setNow();
  return q.get('v') ? M.venues.findIndex((v) => v.id === q.get('v')) : -1;
}

// ---------- search ----------
let hits = [], hitAt = -1;
function search(q) {
  const words = plain(q).split(/\s+/).filter(Boolean);
  hits = [];
  if (words.length) {
    const score = (s, w = words) => { // every word must start a word of the text
      const x = ` ${s}`;
      let r = 0;
      for (const u of w) { if (x.includes(` ${u}`)) r += 2; else if (u.length > 2 && x.includes(u)) r += 1; else return 0; }
      return r + (s.startsWith(w[0]) ? 1 : 0) + (s === w.join(' ') ? 3 : 0);
    };
    const b = M.box;
    const pl = PLACES.filter(([, , lon, lat]) => lon > b.w - 0.004 && lon < b.e + 0.004 && lat > b.s - 0.003 && lat < b.n + 0.003)
      .map((p) => [score(plain(p[0])), p]).filter((x) => x[0]).sort((x, y) => y[0] - x[0]).slice(0, 4)
      .map(([, p]) => ({ name: p[0], sub: t(`places.${p[1]}`), kind: p[1], lon: p[2], lat: p[3] }));
    search.index ||= M.venues.map((v) => [plain(v.name), plain(v.addr || '')]);
    const vs = [];
    search.index.forEach(([a, c], i) => { const x = score(a) * 2 || score(c); if (x) vs.push([x, i]); });
    vs.sort((x, y) => y[0] - x[0]);
    hits = [...pl, ...vs.slice(0, 6).map(([, i]) => ({ i, name: M.venues[i].name, sub: [M.venues[i].kind !== 'other' && V.kindName(M.venues[i]), M.venues[i].addr].filter(Boolean).join(' · ') }))];
  }
  hitAt = hits.length ? 0 : -1;
  renderHits(q);
}
function renderHits(q = $('q').value) {
  const ul = $('hits');
  ul.hidden = !q.trim();
  $('q').setAttribute('aria-expanded', String(!ul.hidden));
  ul.innerHTML = hits.map((h, n) => `<li role="option" id="hit${n}" data-n="${n}" aria-selected="${n === hitAt}">${h.i == null ? `<span class="m">${h.kind === 'metro' ? 'M' : '●'}</span>` : stateSvg(D.code(h.i, stepNow()))}<span><b>${esc(h.name)}</b><small>${esc(h.sub)}</small></span></li>`).join('')
    || `<li>${t('nothing')}</li>`;
  if (hitAt >= 0) $('q').setAttribute('aria-activedescendant', `hit${hitAt}`); else $('q').removeAttribute('aria-activedescendant');
  $('q-clear').hidden = !q;
}
function choose(h) {
  if (!h) return;
  $('hits').hidden = true;
  $('q').setAttribute('aria-expanded', 'false');
  $('q').value = h.name;
  $('q').blur();
  if (h.i != null) { select(h.i); return; }
  closePlace();
  S.ref = { lon: h.lon, lat: h.lat, name: h.name };
  $('locate').classList.remove('on');
  selectionData();
  flyTo(h, 15.4);
  if (sheet.pos === 'full') sheet.set('half');
}

function locate() {
  if (!navigator.geolocation) return toast(t('locDenied'));
  const asked = S.sel;
  navigator.geolocation.getCurrentPosition((p) => {
    const o = { lon: p.coords.longitude, lat: p.coords.latitude, name: '', me: true }, b = M.box;
    if (o.lon < b.w - 0.03 || o.lon > b.e + 0.03 || o.lat < b.s - 0.02 || o.lat > b.n + 0.02) return toast(t('locFar'));
    S.ref = o;
    $('locate').classList.add('on');
    selectionData();
    if (S.sel !== asked) { schedule(true); return; } // meanwhile the user opened a place: leave it open
    closePlace();
    flyTo(o, 15.6);
  }, () => toast(t('locDenied')), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
}

let toastTimer;
function toast(s) {
  $('toast').textContent = s; $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3200);
}

// ---------- texts that do not change with the time ----------
function texts() {
  document.title = t('title');
  $('title').textContent = t('title');
  $('q').placeholder = t('search'); $('q').setAttribute('aria-label', t('search'));
  $('now').textContent = t('now');
  $('q-clear').innerHTML = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg>';
  for (const [id, key] of [['locate', 'locate'], ['shadows', 'shadows'], ['about-btn', 'about'], ['q-clear', 'clear'], ['hits', 'search'], ['slider', 'time'], ['bar', 'chart']]) {
    $(id).setAttribute('aria-label', t(key));
    if (id !== 'bar' && id !== 'slider' && id !== 'hits') $(id).title = t(key);
  }
  $('shadows').setAttribute('aria-pressed', String(S.shadows));
  gripLabel();
}
function gripLabel() {
  const s = t({ peek: 'sheetOpen', half: 'sheetMore', full: 'sheetClose' }[sheet?.pos || 'half']);
  $('grip').setAttribute('aria-label', s); $('grip').title = s;
}

function events() {
  $('now').onclick = () => { setNow(); useDay(); countDay(); closeDays(); schedule(true); };
  $('day').onclick = () => { const open = $('days').hidden; if (open) renderDays(); $('days').hidden = !open; $('day').setAttribute('aria-expanded', String(open)); };
  const closeDays = () => { $('days').hidden = true; $('day').setAttribute('aria-expanded', 'false'); };
  $('days').addEventListener('click', (e) => { const b = e.target.closest('[data-day]'); if (b) { setDay(b.dataset.day); closeDays(); $('day').focus(); } });
  $('days').addEventListener('change', (e) => { if (e.target.id === 'date' && isDay(e.target.value) && e.target.validity.valid) { setDay(e.target.value); if (!e.target.matches(':focus-visible')) closeDays(); } });
  $('head').addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) { const [d, m] = go.dataset.go.split('|'); setDay(d, +m); }
    else if (e.target.closest('[data-all]')) showAll();
    else if (e.target.closest('#back')) closePlace();
    else if (e.target.closest('#share')) share();
  });
  $('scroll').addEventListener('click', (e) => {
    const row = e.target.closest('.row'), chip = e.target.closest('[data-f]');
    if (row) select(+row.dataset.i);
    else if (chip) {
      const f = chip.dataset.f;
      if (f === 'open' || f === 'long') S[f] = !S[f]; else if (!S.kinds.delete(f)) S.kinds.add(f);
      chip.setAttribute('aria-pressed', String(f === 'open' || f === 'long' ? S[f] : S.kinds.has(f)));
      S.shown = 30; countDay(); schedule(true);
    } else if (e.target.id === 'more') { S.shown += 60; schedule(true); }
    else if (e.target.id === 'widen') {
      if (filtered()) { S.kinds.clear(); S.open = S.long = false; listEl = null; countDay(); schedule(true); }
      else showAll();
    }
  });
  const sbTime = (e) => { // the sun bar of a place also sets the time
    const r = $('sunbar').getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    return Math.round(D.k0 + f * (D.k1 - D.k0)) * STEP;
  };
  $('scroll').addEventListener('pointerdown', (e) => { if (e.target.closest('.sunbar')) { e.target.closest('.sunbar').setPointerCapture(e.pointerId); setTime(sbTime(e), false); } });
  $('scroll').addEventListener('pointermove', (e) => { if (e.buttons && e.target.closest('.sunbar')) setTime(sbTime(e), false); });
  $('scroll').addEventListener('pointerup', (e) => { if (e.target.closest('.sunbar')) setTime(sbTime(e), true); });

  const q = $('q');
  q.oninput = () => search(q.value);
  q.onfocus = () => { q.select(); if (q.value) search(q.value); };
  q.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!hits.length) return; e.preventDefault(); hitAt = (hitAt + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; renderHits(); $(`hit${hitAt}`)?.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') choose(hits[hitAt]);
    else if (e.key === 'Escape') { e.stopPropagation(); $('hits').hidden = true; q.setAttribute('aria-expanded', 'false'); }
  };
  $('hits').addEventListener('pointerdown', (e) => e.preventDefault()); // keep the focus until the click
  $('hits').addEventListener('click', (e) => { const li = e.target.closest('[data-n]'); if (li) choose(hits[+li.dataset.n]); });
  q.onblur = () => { $('hits').hidden = true; q.setAttribute('aria-expanded', 'false'); };
  $('q-clear').onclick = () => { q.value = ''; hits = []; renderHits(''); if (S.ref && !S.ref.me) S.ref = null; selectionData(); schedule(true); q.focus(); };

  $('locate').onclick = locate;
  $('shadows').onclick = () => { if (map?.getZoom() < 13.5 && !S.shadows) toast(t('zoomIn')); S.shadows = !S.shadows; store.set('shadows', S.shadows ? '1' : '0'); $('shadows').setAttribute('aria-pressed', String(S.shadows)); schedule(false); };
  const about = $('about');
  $('about-btn').onclick = () => { about.innerHTML = V.aboutHtml(M.areas, M.generated); about.setAttribute('aria-labelledby', 'ab-t'); about.showModal(); };
  about.addEventListener('click', (e) => {
    const l = e.target.closest('[data-lang]');
    if (e.target === about || e.target.closest('[data-close]')) about.close();
    else if (l) { store.set('lang', l.dataset.lang); setLang(l.dataset.lang); texts(); listEl = null; $('scroll').innerHTML = ''; $('days').hidden = true; schedule(true); about.innerHTML = V.aboutHtml(M.areas, M.generated); about.querySelector(`[data-lang=${getLang()}]`).focus(); }
  });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || about.open) return;
    if (!$('days').hidden) { closeDays(); $('day').focus(); } else closePlace();
  });
  addEventListener('popstate', onHistory);
  addEventListener('online', () => { wx.next = 0; tick(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  setInterval(tick, 20000);
}
async function share() {
  writeHash();
  const v = M.venues[S.sel];
  // a shared place always carries the time, also when the page shows "now"
  const url = location.href.split('#')[0] + `#v=${encodeURIComponent(v.id).replace(/%2F/g, '/')}&d=${S.day}&t=${hhmm(S.min)}`;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) { try { await navigator.share({ title: v.name, url }); } catch { /* cancelled */ } return; }
  try { await navigator.clipboard.writeText(url); toast(t('copied')); } catch { toast(url); }
}
let lastToday = '';
function tick() {
  if (document.hidden) return; // the return to the page calls tick again
  loadWeather();
  if (!hoursReady()) prepareHours();
  const now = today(), newDay = lastToday && now !== lastToday;
  lastToday = now;
  if (newDay && !$('days').hidden) renderDays();
  if (!S.follow) { if (newDay) schedule(true); return; } // "today" and "tomorrow" have moved on
  const d = S.day, m = Math.floor(S.min);
  setNow();
  if (S.day !== d) { useDay(); countDay(); }
  if (Math.floor(S.min) !== m) schedule(!bar.dragging && Math.floor(S.min) % STEP === 0);
}
async function loadWeather() {
  const before = wx.loaded;
  await wx.load();
  const first = !wxTried;
  wxTried = true;
  if (first || wx.loaded !== before) { fillClouds(); nextBest = null; schedule(true); }
}

// ---------- start ----------
async function start() {
  setLang(detectLang(params.get('lang') || store.get('lang')));
  texts();
  const load = $('loading');
  load.textContent = t('loading');
  sheet = new Sheet($('sheet'), { grip: $('grip'), head: $('head'), scroll: $('scroll'), dock: $('dock') });
  try { M = await loadModel(dataBase); } catch (e) {
    console.error(e);
    $('head').innerHTML = `<p class="big">${t(/different builds|expected/.test(e.message) ? 'loadMismatch' : 'loadError')}</p><button class="cta" type="button" style="padding-left:16px">${t('retry')}</button>`;
    $('head').querySelector('button').onclick = () => location.reload();
    return;
  }
  performance.mark('data-ready');
  H = new Hours(M.venues);
  inView = new Uint8Array(M.n).fill(1);
  bar = new TimeBar($('bar'), setTime);
  const v = readHash();
  useDay();
  initMap();
  updateView(true);
  countDay();
  events();
  sheet.onPos = gripLabel;
  sheet.set(innerHeight < 700 ? 'peek' : 'half');
  sheet.onResize = () => { clearTimeout(start.rz); start.rz = setTimeout(() => updateView(), 320); };
  schedule(true);
  lastToday = today();
  loadWeather();
  if (v >= 0) {
    if (map) map.jumpTo({ center: [M.venues[v].lon, M.venues[v].lat], zoom: 16.6 });
    select(v, { push: false });
  }
  // for the tests in tools/
  window.__app = { S, M, wx, H, map, setTime, setDay, get D() { return D; }, get codes() { return mapCodes; } };
}
start();
