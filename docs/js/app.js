// Start of the app: state, map, and the loop that brings a time change to the screen.
import { loadModel, STEP, STEPS, SUN, SET, PARIS, MIN_ELEVATION } from './model.js';
import { toParis, fromParis, addDays, isDay, hhmm, parseHhmm, dayDate, daysBetween } from './time.js';
import { Weather, sky } from './weather.js';
import { Hours, hoursReady, UNKNOWN, CLOSED, OPEN, ALWAYS, HOLIDAY, isHoliday } from './hours.js';
import { longSunLimit, countSunny, bestStep, isLate, isGrey, GREY, kindMatches, plain, tapChoice, pickSunny, lastSun, streetIndex, findStreets, findId } from './logic.js';
import { inArea, outline } from './area.js';
import { TimeBar } from './timebar.js';
import { Sheet } from './sheet.js';
import { basemapStyle, setDusk, SHADOWS_BEFORE } from './basemap.js';
import { addStateImages, stateSvg, SKY, GREY_SUN } from './icons.js';
import { PLACES } from './places.js';
import { setLang, detectLang, getLang } from './i18n.js';
import { Markers, sizeAt, HIDDEN, CLOSED_BIT } from './markers.js';
import { position, hasHeights, spot } from './here.js';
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
  ref: null,                            // {lon, lat, name, me, spot}: distances are measured from here; spot = the sun at the position of the user (here.js)
  mid: null,                            // {lon, lat}: middle of the visible map
  street: false,                        // the search box shows the name of a street
  look: null,                           // {M, i}: what the AR test shows, {}: only the sun there
  v3: '', mode: 'top',                  // the 3D view: '' closed, 'top' or 'chair'; mode = the perspective for the next time
  shown: 30, shadows: store.get('shadows') !== '0',
};
let M, D, H, map, bar, sheet, shadow = null;
let inView = null;                      // Uint8Array: place is in the visible part of the map
let near = null;                        // Uint8Array: place is on the canvas of the map or close to it
let mapCodes = null, mapReady = false;  // state that each marker shows now
let wxTried = false;
const wx = new Weather();

const stepNow = () => Math.min(STEPS - 1, Math.round(S.min / STEP));
let todayIs = '', todayAt = -1;
const today = () => { const s = Math.floor(Date.now() / 1000); if (s !== todayAt) { todayAt = s; todayIs = toParis(s * 1000).day; } return todayIs; }; // asked for many times in a frame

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
  if (min === S.min && !final && !S.follow) return; // the finger moved less than one step: nothing new to show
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
  return countSunny(day, { use: (i) => inView[i] && kindOk(i), hours: (i) => H.row(i, day.day), long: S.long, out });
}
let nextBest = null; // the best time tomorrow; computed when it is needed
function countDay() {
  countOf(D, bar.counts);
  let m = 1;
  for (const c of bar.counts) if (c > m) m = c;
  bar.max = m;
  nextBest = null;
}
/** Clouds expected at step k of a day. */
const grey = (day, k) => (day === D ? k >= D.k0 && k <= D.k1 && bar.cloud[k] < GREY : isGrey(wx.at(fromParis(day.day, k * STEP), day.el[k])));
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

/** What the verdict, the time bar and the 3D view are about: the open place, else the position of the user, else null. */
const subject = () => (S.look ? (S.look.M ? { M: S.look.M, D: S.look.M.day(S.day), i: S.look.i } : null) : S.sel >= 0 ? { M, D, i: S.sel } : S.ref?.spot ? { M: S.ref.spot.M, D: S.ref.spot.M.day(S.day), i: 0 } : null);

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
    if (h === CLOSED) s -= late ? 420 : 3000; // closed places come last
    else if (h === UNKNOWN || h === HOLIDAY) s -= S.open ? 450 : 40; // with the filter after the certain ones
    if (V.outOfSeason(v, S.day)) s -= 500;
    if (v.unsure) s -= 80;
    if (S.ref) s -= Math.min(450, dist(v) * 0.12); // 1 minute of walking costs about 10 minutes of sun
    out.push([s, i]);
  }
  return out.sort((a, b) => b[0] - a[0]);
}

const HOURS_2 = 120 / STEP;
/** Places to go to from the user or from the middle of the map at step k, with their distance. sure: only places that are known to be open. */
function goals(k, sure) {
  const from = S.ref || S.mid, out = [];
  for (let i = 0; from && i < M.n; i++) {
    const v = M.venues[i];
    if (!matches(i, k) || H.at(i, k) === CLOSED || v.unsure || V.outOfSeason(v, S.day)) continue;
    if (sure && H.at(i, k) !== OPEN && H.at(i, k) !== ALWAYS) continue;
    const a = D.sunnyFrom(i, k);
    if (a < 0 || H.at(i, a) === CLOSED || !longEnough(i, k)) continue;
    out.push({ i, d: Math.hypot((v.lat - from.lat) * mLat, (v.lon - from.lon) * mLon), view: !!inView[i] });
  }
  for (const q of out) q.view ||= q.d < 500; // near enough to wait for the sun
  return out;
}
/** Where to go now; with the filter "open" first the places that are certainly open. */
function goal(k) {
  return (S.open && pickSunny(D, k, goals(k, true).filter((q) => q.d < 1200))) || pickSunny(D, k, goals(k, false));
}
/** The line about the position of the user, with the button for the 3D view. */
function hereHtml(k) {
  const o = S.ref;
  if (!o?.me || o.spot === undefined) return '';
  if (!o.spot) return `<p class="sub">${t(o.spot === null ? 'hereWait' : 'hereInside')}</p>`;
  const s = subject();
  if (s.i || s.M === M) return '';
  return `<div class="vrow" id="here"><p class="verdict">${V.verdictHtml(s.D, 0, k, S.day === today(), grey)}</p>${V.button3d()}</div><p class="sub">${esc(t('hereAcc', { n: Math.max(5, Math.round(o.spot.acc / 5) * 5) }))}</p>`;
}
function headHtml(k) {
  const night = D.el[k] < MIN_ELEVATION, cloudy = grey(D, k);
  let n = 0, all = 0, off = 0, shut = 0;
  for (let i = 0; i < M.n; i++) {
    if (!inView[i] || !matches(i, k) || !longEnough(i, k)) continue;
    all++;
    if (D.code(i, k) !== SUN) continue;
    if (H.at(i, k) === CLOSED) shut++;
    else { n++; if (V.outOfSeason(M.venues[i], S.day)) off++; }
  }
  const html = (big, sub, cta) => `<p class="big" tabindex="-1">${esc(big)}</p>${sub ? `<p class="sub">${esc(V.cap(sub))}</p>` : ''}${cta ? `<div class="ctas">${cta}</div>` : ''}${hereHtml(k)}`;
  if (!all && !filtered() && S.mid) { // no data is not the same as shade
    const here = inArea(M.areas || [], S.mid.lon, S.mid.lat);
    return html(t(here ? 'noneHere' : 'noData'), here ? '' : t('noDataSub', { a: V.districts(M.areas.map((a) => a.name)) }), `<button class="cta plain" type="button" data-all><span>${t('toArea')}</span></button>`);
  }
  const w = wx.at(fromParis(S.day, S.min), D.el[k]);
  let big, sub;
  if (night) {
    big = t('night');
    sub = t('nightSub', { rise: V.clock(D.rise), set: V.clock(D.set) });
  } else {
    big = tn(S.follow ? 'nSun' : 'nSunThen', n);
    if (cloudy && w) { // the weather first: the sun would reach these places, but it will hardly shine
      big = t('butGrey', { sky: `${t(`sky.${sky(w)}`)}, ${V.temp(w.temp)}` });
      sub = tn('ifClear', n);
    } else sub = [shut ? tn(n ? 'closedN' : 'closedOnly', shut) : '', off ? tn('offSeasonN', off) : ''].filter(Boolean).join(', ')
      || (n * 20 < all && D.maxElevation < 25 ? t('lowSun') : tn('allN', all));
  }
  // What helps now? The nearest place in the sun, a better time within two hours, else the next day.
  const isToday = S.day === today(), nowStep = isToday ? Math.ceil(toParis(Date.now()).min / STEP) : 0;
  const button = (kind, data, icon, text) => `<button class="cta${kind}" type="button" ${data}>${stateSvg(icon)}<span>${text}</span></button>`;
  let cta = '';
  const place = (q, text, more = '') => button(cta ? ' second' : '', `data-near="${q.i}"`, grey(D, q.from) ? GREY_SUN : SUN, `<b>${esc(M.venues[q.i].name)}</b> <small>${esc(text)}</small>${more && `<small>${esc(more)}</small>`}`);
  const ending = !night && k * STEP >= D.set - 120, last = ending && lastSun(D, k, goals(k, false).filter((q) => H.at(q.i, D.periods(q.i).at(-1).to / STEP - 1) !== CLOSED));
  const near = night || n ? null : goal(k), same = near && last && near.i === last.i;
  if (near && !same) {
    const h = S.open ? H.at(near.i, near.from) : OPEN;
    cta = place(near, t(near.from > near.at ? 'nearestSoon' : 'nearest', { d: V.distance(near.d), a: V.clock(near.from * STEP), t: V.clock(near.until * STEP) }), h === UNKNOWN || h === HOLIDAY ? t(h === HOLIDAY ? 'holiday' : 'unknown') : '');
  }
  if (last) cta += place(last, t('lastSun', { t: V.clock(last.until * STEP) }));
  const kb = isLate(D, k) || last ? -1 : bestStep(D, bar.counts, night ? nowStep : Math.max(nowStep, k - HOURS_2), sunshine(D), night ? D.k1 : k + HOURS_2), nb = kb >= 0 ? bar.counts[kb] : 0;
  if (nb && n < 0.6 * nb && Math.abs(kb - k) > 2) cta += button(cta ? ' second' : '', `data-go="${S.day}|${kb * STEP}"`, grey(D, kb) ? GREY_SUN : SUN, esc(tn('best', nb, { time: V.clock(kb * STEP) })));
  else if (!n && !near && !last) {
    const { T, c, b } = (nextBest ||= bestOf(M.day(addDays(S.day, 1))));
    if (b >= 0) cta = button('', `data-go="${T.day}|${b * STEP}"`, grey(T, b) ? GREY_SUN : SUN, esc(tn(isToday ? 'bestTomorrow' : 'bestNext', c[b], { time: V.clock(b * STEP) })));
    else if (!night && !bar.counts.some((x) => x)) sub = t('noneAllDay');
  }
  return html(big, sub, cta);
}

function chipsHtml() {
  const c = (key, on, label) => `<button class="chip" type="button" data-f="${key}" aria-pressed="${on}">${esc(label)}</button>`;
  return `<div class="chips" role="group" aria-label="${t('filters')}">${c('open', S.open, t('openNow'))}${c('long', S.long, t('longSun'))}`
    + ['cafe', 'bar', 'restaurant', 'square', 'park'].map((x) => c(x, S.kinds.has(x), t(`kindsMany.${x}`))).join('') + '</div>';
}

let listEl = null;
let listPart = false, listFit = 0; // during a drag: only a part of the rows is there; how many rows reach the lower edge
/** Counted once for each drag, because it needs the layout. */
function rowsToEdge() {
  const end = $('scroll').getBoundingClientRect().bottom, rows = listEl.children;
  let n = 0, y = listEl.getBoundingClientRect().top;
  for (; n < rows.length && y < end; n++) y = rows[n].getBoundingClientRect().bottom;
  return n + Math.max(0, Math.ceil((end - y) / 60)) + 2;
}
/** Writes only the rows that are new: from one time step to the next most stay as they are. */
function fillRows(ul, rows) {
  const old = ul.rowsNow || [];
  if (ul.children.length !== old.length) old.length = 0;
  if (!old.length || rows.filter((h, j) => h !== old[j]).length > rows.length * 0.7) ul.innerHTML = rows.join('');
  else {
    for (let j = ul.children.length; j > rows.length; j--) ul.lastElementChild.remove();
    rows.forEach((h, j) => { if (j >= old.length) ul.insertAdjacentHTML('beforeend', h); else if (h !== old[j]) ul.children[j].outerHTML = h; });
  }
  ul.rowsNow = rows;
}
/** innerHTML, but only when it is new. */
const put = (el, h) => { if (el.putNow !== h) el.innerHTML = el.putNow = h; };
function renderList(k, full) {
  const scroll = $('scroll');
  if (!listEl || !scroll.contains(listEl)) {
    scroll.innerHTML = `${chipsHtml()}<p class="note" id="note" hidden></p><ul id="list"></ul><div id="after"></div>`;
    listEl = $('list');
    full = true;
  }
  if (sheet.pos === 'peek' && !sheet.wide.matches && !full) return;
  // after sunset the list shows the sun of the next day
  const late = isLate(D, k);
  const LD = late ? M.day(addDays(S.day, 1)) : D, lk = late ? LD.k0 : k;
  const r = ranked(lk, LD, k, late);
  listEl.classList.toggle('late', late);
  const focus = document.activeElement?.dataset?.i;
  const part = !full && !focus;
  if (part && !listPart) { listFit = rowsToEdge(); listEl.style.minHeight = `${listEl.offsetHeight}px`; } // the list keeps its height: nothing jumps
  else if (!part) listEl.style.minHeight = '';
  listPart = part;
  fillRows(listEl, r.slice(0, part ? Math.min(S.shown, listFit) : S.shown).map(([, i]) => V.rowHtml(M.venues[i], i, LD, lk, H, dist(M.venues[i]), k, grey)));
  if (focus) listEl.querySelector(`[data-i="${focus}"]`)?.focus({ preventScroll: true });
  const txt = [];
  if (S.open) {
    if (H.done < M.n) txt.push(t('hoursLoading'));
    else {
      const count = (f) => r.filter(([, i]) => !V.isGround(M.venues[i]) && f(H.at(i, k))).length;
      if (count(() => true) && !count((s) => s === OPEN)) txt.push(`${isHoliday(S.day) ? `${t('holidayDay')} ` : ''}${t('noneSure')}`);
      else for (const [state, key] of [[HOLIDAY, 'holidayN'], [UNKNOWN, 'unknownN']]) {
        const n = count((s) => s === state);
        if (n) txt.push(tn(key, n));
      }
    }
  }
  if (late) txt.push(t('nextDay'));
  const note = $('note');
  note.hidden = !txt.length; note.textContent = txt.join('. ');
  $('after').innerHTML = r.length > S.shown ? `<button class="more" type="button" id="more">${t('more')}</button>`
    : r.length || $('head').querySelector('.cta.plain') ? '' : `<div class="empty"><p>${t('nothing')}</p><button class="more" type="button" id="widen">${t(filtered() ? 'reset' : 'widen')}</button></div>`;
}

function renderDetail(k, full) {
  const i = S.sel, v = M.venues[i];
  if (full || !$('verdict')) {
    const focus = $('head').contains(document.activeElement) && document.activeElement.id;
    $('head').innerHTML = V.detailHead(v, i, D, k, S.day === today(), grey);
    $('scroll').innerHTML = V.detailBody(v, i, D, k, H, dist(v), S.ref ? (S.ref.me ? t('here') : t('near', { p: S.ref.name })) : '');
    listEl = null;
    if (focus) $(focus)?.focus({ preventScroll: true });
  } else put($('verdict'), V.verdictHtml(D, i, k, S.day === today(), grey));
  const w = wx.at(fromParis(S.day, S.min), D.el[k]);
  put($('dwx'), V.weatherHtml(w, S.day < today(), wx.n ? '' : wxTried ? 'failed' : 'loading'));
  $('dopen').textContent = V.cap(V.hoursText(H, v, i, k));
  $('dpoints').textContent = D.el[k] < MIN_ELEVATION ? t('nightSub', { rise: V.clock(D.rise), set: V.clock(D.set) }) : tn('points', D.raw[i * STEPS + k] & 7);
}

// ---------- frame ----------
let raf = 0, needFinal = false, lastSlow = 0, slowEvery = 110, slowTimer = 0, restTimer = 0, nowX = '', shadowOn = null;
function schedule(final) {
  if (final) needFinal = true;
  raf ||= requestAnimationFrame(frame);
}
// A phone that needs the whole time of a frame for the map would drop frames now and then. Then the map takes every second frame,
// evenly, while the time bar still follows the finger in each one.
let half = false, skipped = false, busy = 0, beat = 17, lastTs = 0, timeMoves = false;
const after = new MessageChannel(); // its message comes when the frame is laid out and painted
after.port1.onmessage = (e) => {
  busy += (performance.now() - e.data - busy) * 0.06; // the mean of about 16 frames
  half = busy > beat * (half ? 0.6 : 0.75);
};
function frame(ts = performance.now()) {
  raf = 0;
  const gap = ts - lastTs; lastTs = ts;
  if (gap > 6 && gap < beat) beat = gap; // the shortest time between two frames: 17, 11 or 8 ms
  const final = needFinal; needFinal = false;
  timeMoves = !final;
  if (!final && !view && !skipped && gap < 100) after.port2.postMessage(ts);
  const k = stepNow();
  $('time').textContent = hhmm(Math.floor(S.min));
  bar.setTime(S.min);
  let sub = S.sel >= 0 || view || S.look ? subject() : null;
  if (view && view.model !== sub?.M) { closeView(); sub = S.sel >= 0 ? sub : null; } // the position that it showed is gone
  bar.own = sub ? sub.D.raw.subarray(sub.i * STEPS, (sub.i + 1) * STEPS) : S.look ? new Uint8Array(STEPS) : null; // the chart belongs to what the sheet or the view shows
  bar.draw();
  skipped = half && !final && !view && !skipped;
  if (skipped) { schedule(false); return; } // the next frame brings the rest
  if (!view) paintMarkers(k, final);
  if (shadow || view) {
    const a = Math.min(STEPS - 2, Math.floor(S.min / STEP)), f = S.min / STEP - a;
    const turn = ((D.az[a + 1] - D.az[a] + 540) % 360) - 180; // around midnight the azimuth jumps from 360 to 0
    const az = D.az[a] + turn * f, el = D.el[a] + (D.el[a + 1] - D.el[a]) * f;
    const on = S.shadows && !view;
    if (shadow && on !== shadowOn) shadow.setVisible(shadowOn = on); // the layer draws its own dusk for a low sun
    if (view) view.update({ D: sub.D, i: sub.i, k, az, el, grey, isToday: S.day === today() }); else shadow.setSun(az, el);
  }
  if (mapReady && !view) setDusk(map, D.el[k], !!shadow && S.shadows);
  // the list and the texts do not need every frame
  const now = performance.now();
  clearTimeout(slowTimer);
  if (final || now - lastSlow > slowEvery) { lastSlow = now; slow(k, final); slowEvery = Math.max(110, Math.min(300, (performance.now() - now) * 12)); } else slowTimer = setTimeout(() => schedule(false), 120);
  clearTimeout(restTimer);
  if (!final && (stale || listPart)) restTimer = setTimeout(complete, 400);
}
/** During a drag only what can be seen is brought up to date. This does the rest: 400 ms after the last frame, or before the map moves. */
function complete() {
  clearTimeout(restTimer);
  const k = stepNow();
  if (stale && !view) paintMarkers(k, true);
  if (listPart && S.sel < 0) renderList(k, true);
}
function slow(k, final) {
  const sub = S.sel >= 0 || view || S.look ? subject() : null;
  renderClock();
  bar.setText(S.min, D.el[k] < MIN_ELEVATION ? t('nightText', { t: V.clock(S.min) }) : `${V.clock(S.min)}, ${sub ? V.verdict(sub.D, sub.i, k, S.day === today(), grey) : tn(grey(D, k) ? 'ifClear' : 'nSunThen', bar.counts[k])}`);
  if (view && !final && !sheet.wide.matches) return; // the 3D view covers the sheet
  const x = `${Math.min(100, Math.max(0, ((S.min / STEP - D.k0) / (D.k1 - D.k0)) * 100)).toFixed(2)}%`;
  if (x !== nowX) $('scroll').style.setProperty('--now', nowX = x); // only here: a variable at the root styles the whole page again
  if (S.sel >= 0) renderDetail(k, final);
  else { writeHead(headHtml(k)); renderList(k, final); }
  if (final) sheet.grow();
  if (final) { saveHash(); announce(); if (!view) labelData(k); shadow?.setTreeStrength(D.leaves ? 0.75 : 0.25); }
}

/** Writes the head of the list only when it is new, and keeps the keyboard focus on its button. */
let headNow = '';
function writeHead(h) {
  const head = $('head');
  if (h === headNow && !$('verdict')) return;
  const was = head.contains(document.activeElement) && document.activeElement;
  head.innerHTML = headNow = h;
  if (was) ((was.id && head.querySelector(`#${was.id}`)) || head.querySelector(`[data-${Object.keys(was.dataset)[0] || 'none'}]`) || head.querySelector('.big')).focus({ preventScroll: true });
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
  put($('wx'), w ? `${SKY[sky(w)]}<span>${esc(t(`sky.${sky(w)}`))}, ${V.temp(w.temp)}</span>`
    : `<span>${wxTried ? t(n < 0 ? 'wxPastShort' : wx.n ? 'wxNoneShort' : 'wxFailShort') : ''}</span>`);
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
/** While only the time changes, the labels of a map that stands still need no new places. Without this the map looks for them again
 *  and again, and draws itself in every frame for that. The last frame of a drag lets it work as usual. */
let labelsDue = true;                   // new tiles have come: their labels need a place at once
function restLabels(style) {
  const place = style?._updatePlacement;
  if (typeof place !== 'function') return; // private parts of the map: without them it is only slower
  style._updatePlacement = function (...a) {
    const now = performance.now(), only = timeMoves && now - lastTs < 150 && !map.isMoving();
    if (only && !labelsDue && this.pauseablePlacement?.isDone?.() && now - this.placement?.lastPlacementChangeTime > 400) return false;
    labelsDue = false;
    return place.apply(this, a);
  };
}
/** What a marker shows: state 0 to 4, 5 = sunny but clouds expected, 9 = hidden; +16 = closed, drawn pale. */
let marks = null;                       // draws mapCodes
let stale = false; // some markers far from the screen still show an older time
/** all = false: only the places near the screen, unless the map is moving. */
function paintMarkers(k, all) {
  if (!mapReady) return;
  const cloudy = grey(D, k);
  if (map.isMoving()) all = true;
  stale = !all;
  let news = false;
  for (let i = 0; i < M.n; i++) {
    if (!all && !near[i] && i !== S.sel && mapCodes[i] !== 255) continue;
    let c = D.code(i, k);
    if (i !== S.sel && (!matches(i, k) || !longEnough(i, k))) c = HIDDEN;
    else {
      if (c === SUN && cloudy) c = GREY_SUN;
      if (H.at(i, k) === CLOSED) c += CLOSED_BIT;
    }
    if (c !== mapCodes[i]) { mapCodes[i] = c; news = true; if (i === S.sel) selectionData(); }
  }
  if (news) marks.update();
}
function labelData(k) {
  if (!mapReady) return;
  map.getSource('names').setData({ type: 'FeatureCollection', features: M.venues.flatMap((v, i) => (mapCodes[i] === 9 || i === S.sel ? [] : [{
    type: 'Feature', geometry: { type: 'Point', coordinates: [v.lon, v.lat] },
    properties: { i, n: v.name, s: mapCodes[i] === SUN || mapCodes[i] === GREY_SUN ? 0 : v.kind === 'cafe' ? 1 : 2 },
  }])) });
}
function selectionData() {
  if (!mapReady) return;
  const v = M.venues[S.sel];
  const icon = v ? `st${(mapCodes[S.sel] & 15) > 5 ? D.code(S.sel, stepNow()) : mapCodes[S.sel] & 15}` : '';
  const pt = (o, p) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [o.lon, o.lat] }, properties: { p, n: o.name, icon } });
  map.getSource('marks').setData({ type: 'FeatureCollection', features: [...(v ? [pt(v, 'sel')] : []), ...(S.ref ? [pt(S.ref, S.ref.me ? 'me' : 'ref')] : [])] });
}

/** More than 2 pixels for a point cannot be seen on a map, but cost up to twice the work. */
const mapRatio = () => Math.min(2, devicePixelRatio || 1);
function initMap() {
  let w = 180, s = 90, e = -180, n = -90;
  for (const v of M.venues) { w = Math.min(w, v.lon); e = Math.max(e, v.lon); s = Math.min(s, v.lat); n = Math.max(n, v.lat); }
  M.box = { w, s, e, n };
  try {
    map = new maplibregl.Map({
      container: 'map', style: basemapStyle(), center: [2.3812, 48.8652], zoom: 14.6, minZoom: 10.8, maxZoom: 19.5,
      maxBounds: [[w - 0.14, s - 0.12], [e + 0.14, n + 0.12]], attributionControl: false, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
      fadeDuration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 200, pixelRatio: mapRatio(),
      locale: { 'Map.Title': t('title') },
    });
  } catch (err) {
    console.warn(err); map = null;
    $('map').innerHTML = `<p style="padding:90px 24px">${t('mapError')}</p>`;
    return;
  }
  map.touchZoomRotate.disableRotation();
  let ratio = devicePixelRatio;
  addEventListener('resize', () => { if (devicePixelRatio !== ratio) { ratio = devicePixelRatio; map.setPixelRatio(mapRatio()); } }); // zoom of the browser, other screen
  credits();
  map.on('sourcedata', () => { labelsDue = true; });
  map.on('error', (ev) => console.warn('map:', ev.error?.message || ev));
  map.on('moveend', () => { updateView(); });
  map.on('movestart', (ev) => {
    if (stale && !view) paintMarkers(stepNow(), true); // before anything new comes into view
    unpick(); // the user moves on: the name of a street in the search box is old now
    if (ev.originalEvent && S.street) { S.street = false; clearSearch(); }
  });
  // After a lost WebGL context the map builds its style again, but without the layer of the markers.
  map.on('style.load', () => { if (mapReady) { restLabels(map.style); marks.attach('names'); selectionData(); schedule(true); } });
  // not "load": that one waits for the tiles, and a slow tile server must not hide the markers
  map.once('style.load', async () => {
    const pictures = await addStateImages(map);
    const empty = { type: 'FeatureCollection', features: [] };
    map.addSource('names', { type: 'geojson', data: empty });
    map.addSource('marks', { type: 'geojson', data: empty });
    if (M.areas?.length) {
      map.addSource('area', { type: 'geojson', data: outline(M.areas, M.outline) });
      map.addLayer({ id: 'area', type: 'line', source: 'area', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#1f6b4c', 'line-width': 2.5, 'line-dasharray': [2, 2.2], 'line-opacity': 0.75 } });
    }
    map.addLayer({ id: 'marks-ref', type: 'circle', source: 'marks', filter: ['!=', ['get', 'p'], 'sel'], paint: { 'circle-radius': ['match', ['get', 'p'], 'me', 8, 7], 'circle-color': '#1d3c8f', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } });
    mapCodes = new Uint8Array(M.n).fill(255);
    marks = new Markers(map, M.venues, mapCodes, pictures);
    marks.attach();
    map.addLayer({ id: 'names', type: 'symbol', source: 'names', minzoom: 15.6,
      layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 15.6, 11.5, 18, 14], 'text-variable-anchor': ['top', 'left', 'right', 'bottom'], 'text-radial-offset': 0.95, 'text-justify': 'auto', 'text-max-width': 9, 'symbol-sort-key': ['get', 's'] },
      paint: { 'text-color': ['match', ['get', 's'], 0, '#14224d', '#3d4a73'], 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.8 } });
    map.addLayer({ id: 'marks-sel', type: 'circle', source: 'marks', filter: ['==', ['get', 'p'], 'sel'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 13, 13, 17, 20], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#1d3c8f', 'circle-stroke-width': 4 } });
    // the open place lies above all labels, and the other names keep away from it
    map.addLayer({ id: 'sel-icon', type: 'symbol', source: 'marks', filter: ['==', ['get', 'p'], 'sel'],
      layout: { 'icon-image': ['get', 'icon'], 'icon-allow-overlap': true, 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.8, 17, 1.15], 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-anchor': 'top', 'text-offset': [0, 1.6], 'text-max-width': 9, 'text-optional': true, 'text-allow-overlap': true },
      paint: { 'text-color': '#14224d', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
    restLabels(map.style);
    mapReady = true;
    selectionData();
    schedule(true);
    performance.mark('map-ready');
    initShadow();
  });
  map.on('click', (ev) => {
    if (!mapReady || unpick()) return;
    const { x, y } = ev.point, near = marks.at(x, y, 24);
    const ids = tapChoice(near);
    if (!ids.length || near.find((q) => q.i === ids[0]).d > 12) { // a tap on a name means that place
      const l = map.queryRenderedFeatures(ev.point, { layers: ['names'] })[0];
      if (l) { select(l.properties.i, { fly: false }); return; }
    }
    if (ids.length > 1) pick(ids, x, y);
    else if (ids.length) select(ids[0], { fly: false });
    else closePlace();
  });
  map.on('mousemove', (ev) => { map.getCanvas().style.cursor = mapReady && marks.at(ev.point.x, ev.point.y, 8 + sizeAt(SUN, map.getZoom()) / 2).length ? 'pointer' : ''; });
}

/** The credits of the map: closed at the start, and every link opens in a new tab. */
function credits() {
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  const box = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
  let touched = false;
  const tidy = () => {
    for (const a of box.querySelectorAll('a:not([target])')) { a.target = '_blank'; a.rel = 'noopener'; }
    if (!touched && box.classList.contains('maplibregl-compact-show')) { box.classList.remove('maplibregl-compact-show'); box.removeAttribute('open'); }
  };
  box.addEventListener('click', () => { touched = true; }, true);
  new MutationObserver(tidy).observe(box, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  tidy();
}

/** Several places below one finger: a small list to choose from, close to the finger. */
const unpick = () => { const was = !$('pick').hidden; $('pick').hidden = true; return was; };
function pick(ids, x, y) {
  const box = $('pick'), some = ids.slice(0, 5);
  box.innerHTML = `<p>${t('pickOne')}</p>${some.map((i) => `<button type="button" data-i="${i}">${stateSvg(mapCodes[i] & 15)}<span>${esc(M.venues[i].name)}</span></button>`).join('')}`
    + (ids.length > some.length ? `<button type="button" data-zoom>${t('closerIn')}</button>` : '');
  box.setAttribute('aria-label', t('pickOne'));
  box.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    unpick();
    if (b.dataset.i) select(+b.dataset.i, { fly: false });
    else map.easeTo({ zoom: map.getZoom() + 1.6, around: map.unproject([x, y]), duration: calm() ? 0 : 500 });
  };
  box.hidden = false;
  const w = box.offsetWidth, h = box.offsetHeight, end = innerHeight - 12;
  box.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x - w / 2))}px`;
  box.style.top = `${Math.max(64, y + 16 + h < end ? y + 16 : y - 16 - h > 64 ? y - 16 - h : end - h)}px`;
  box.querySelector('button').focus({ preventScroll: true });
}

async function initShadow() {
  try {
    const { ShadowLayer } = await import('./shadow-layer.js');
    shadow = new ShadowLayer({ tilesUrl: 'tiles/', receiverHeight: 1.2 }) /* the same eye height as in the horizon profiles */;
    shadow.addTo(map, SHADOWS_BEFORE);
    shadowOn = null;
    window.__shadow = shadow;
    schedule(true);
  } catch (e) { console.warn('no shadow layer:', e.message); shadow = null; }
}

/** Marks the places in the part of the map that nothing covers. */
function updateView(quiet) {
  if (!map) { inView.fill(1); near.fill(1); return; }
  const p = sheet.padding(), c = map.getContainer();
  const a = map.unproject([p.left, p.top]), b = map.unproject([c.clientWidth - p.right, c.clientHeight - p.bottom]);
  const g = map.getBounds(), w = g.getWest(), e = g.getEast(), s = g.getSouth(), n = g.getNorth(), dx = (e - w) * 0.15, dy = (n - s) * 0.15; // a marker is wider than its point
  for (let i = 0; i < M.n; i++) {
    const v = M.venues[i];
    near[i] = v.lon >= w - dx && v.lon <= e + dx && v.lat <= n + dy && v.lat >= s - dy ? 1 : 0;
    inView[i] = v.lon >= a.lng && v.lon <= b.lng && v.lat <= a.lat && v.lat >= b.lat ? 1 : 0;
  }
  const mid = map.unproject([(p.left + c.clientWidth - p.right) / 2, (p.top + c.clientHeight - p.bottom) / 2]);
  S.mid = { lon: mid.lng, lat: mid.lat };
  S.shown = 30;
  if (!quiet) { countDay(); schedule(true); }
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function flyTo(o, zoom) {
  if (!map) { schedule(true); return; }
  const p = sheet.padding();
  map.easeTo({ center: [o.lon, o.lat], zoom: Math.max(map.getZoom(), zoom), padding: { top: 0, left: 0, right: 0, bottom: 0 }, offset: [(p.left - p.right) / 2, (p.top - p.bottom) / 2], duration: calm() ? 0 : 650 });
}

/** Moves the map so that all points are visible, without zooming in further than maxZoom. */
function fit(points, maxZoom) {
  if (!map) { schedule(true); return; }
  const p = sheet.padding(), xs = points.map((o) => o.lon), ys = points.map((o) => o.lat);
  map.fitBounds([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]], { padding: { top: p.top + 28, bottom: p.bottom + 28, left: p.left + 28, right: p.right + 28 }, maxZoom, duration: calm() ? 0 : 650 });
}
/** Opens a place and zooms out only as far as needed to see it together with the starting point. */
function reveal(i) {
  const from = S.ref || S.mid;
  select(i, { fly: false });
  if (map) fit(from ? [from, M.venues[i]] : [M.venues[i]], Math.max(map.getZoom(), 14));
}
function showAll() {
  const b = M.box, p = sheet.padding();
  map?.fitBounds([[b.w, b.s], [b.e, b.n]], { padding: { top: p.top + 10, bottom: p.bottom + 10, left: p.left + 10, right: p.right + 10 }, duration: calm() ? 0 : 600 });
}

// ---------- selection and address ----------
function select(i, { fly = true, push = true } = {}) {
  const before = S.sel;
  if (i < 0 || (view && view.model !== M)) shutView();
  S.sel = i;
  unpick();
  sheet.needed = 0;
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
  readAhead();
  if (push && i >= 0 && before < 0) pushPlace();
  schedule(true);
}
// The address holds place, day and time. An open place is ONE entry on top of the list in the history:
// Back closes it, closing it in the page goes back, and neither changes the time. The 3D view is one more entry on top of the place.
// State of an entry: id = open place, v3 = 3D view; pushed: the list lies below, vp: the place without the view lies below.
let hashTimer, closing = false;
function hashNow() {
  const p = [];
  if (S.sel >= 0) p.push(`v=${encodeURIComponent(M.venues[S.sel].id).replace(/%2F/g, '/')}`);
  if (!S.follow) p.push(`d=${S.day}`, `t=${hhmm(S.min)}`);
  if (S.v3 && S.sel >= 0) p.push(`3d=${S.v3 === 'chair' ? 'chair' : 1}`);
  return location.pathname + location.search + (p.length ? `#${p.join('&')}` : '');
}
function toHistory(how, pushed, vp = false) {
  try { history[how]({ app: true, pushed, vp, v3: S.v3, id: S.sel >= 0 ? M.venues[S.sel].id : null }, '', hashNow()); } catch { /* Safari: too many calls */ }
}
function writeHash() {
  clearTimeout(hashTimer);
  if (!closing) toHistory('replaceState', !!history.state?.pushed && S.sel >= 0, !!history.state?.vp && !!S.v3);
}
function saveHash() { clearTimeout(hashTimer); hashTimer = setTimeout(writeHash, 300); }
function pushPlace() {
  clearTimeout(hashTimer);
  if (closing) return; // the way back is not finished; onHistory writes the entry
  const i = S.sel, v3 = S.v3;
  S.sel = -1; S.v3 = ''; toHistory('replaceState', false); // the list below gets the present time
  S.sel = i; toHistory('pushState', true);
  if (v3) { S.v3 = v3; pushView(); }
}
function pushView() {
  clearTimeout(hashTimer);
  if (closing) return;
  const v3 = S.v3, pushed = !!history.state?.pushed;
  S.v3 = ''; toHistory('replaceState', pushed);
  S.v3 = v3; toHistory('pushState', pushed, true);
}
/** Goes back over the entries of what was just closed in the page. */
function goBack(n) {
  if (!n) { writeHash(); return; }
  closing = true; clearTimeout(hashTimer);
  history.go(-n);
  setTimeout(() => { if (closing) { closing = false; writeHash(); } }, 1000); // in case the browser does not answer
}
function closePlace() {
  if (S.sel < 0) return;
  const n = closing ? 0 : !!history.state?.pushed + !!history.state?.vp;
  select(-1);
  if (n) goBack(n);
}
function closeView() {
  if (!view) return;
  const n = closing ? 0 : +!!history.state?.vp;
  shutView();
  if (!closing) goBack(n);
}
function onHistory(e) {
  if (closing) { // the entry below is reached; meanwhile the user may have opened something again
    closing = false;
    if (S.sel >= 0 && e.state?.id == null) pushPlace(); else if (S.v3 && !e.state?.v3) pushView(); else writeHash();
    return;
  }
  if (!e.state?.app) { // a new address typed by hand
    const v = readHash();
    useDay(); countDay();
    if (v !== S.sel) select(v, { push: false }); else schedule(true);
    showView(readView());
    return;
  }
  const v = e.state.id == null ? -1 : M.venues.findIndex((x) => x.id === e.state.id);
  if (v !== S.sel) select(v, { push: false }); else schedule(true);
  showView(e.state.v3);
}
// Did the browser end the page while the 3D scene was open (memory)? Then the address must not open it again.
let crashed = false;
try { crashed = !!sessionStorage.getItem('scene3d'); sessionStorage.removeItem('scene3d'); if (crashed) sessionStorage.setItem('heavy3d', +sessionStorage.getItem('heavy3d') + 1); } catch { /* private mode */ }
const readView = () => {
  const view = { 1: 'top', chair: 'chair' }[new URLSearchParams(location.hash.slice(1)).get('3d')] || '';
  if (view !== 'top' || !crashed) return view;
  crashed = false;
  toast(t('heavy3d'), 7000);
  return 'chair';
};
function readHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  const d = q.get('d'), tt = parseHhmm(q.get('t'));
  if (isDay(d) && d >= '2020' && d < '2041') { S.day = d; S.follow = false; S.min = tt ?? 13 * 60; }
  else if (tt != null) { S.day = today(); S.min = tt; S.follow = false; }
  else setNow();
  return findId(M.venues, q.get('v'));
}

// ---------- 3D view ----------
/** Height tiles for a possible 3D view, only into the cache of the browser. The shadows of the map have most of them already: 0 to 3 are new,
 *  at most about 0.6 MB. Without shadows on the map all would be new, so then nothing is loaded. */
let aheadTimer;
function readAhead() {
  clearTimeout(aheadTimer);
  const i = S.sel;
  if (i >= 0) aheadTimer = setTimeout(() => {
    if (S.sel !== i || view || S.mode === 'chair' || !S.shadows || !shadow?.stats?.ready || navigator.connection?.saveData) return;
    // The same window as in scene3d.js: tiles of 512 cells at zoom 16, nearer than 384 cells.
    const v = M.venues[i], s = Math.sin(v.lat * Math.PI / 180), x = (v.lon + 180) / 360 * 65536, y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 65536;
    for (let ty = Math.floor(y - 0.75); ty < y + 0.75; ty++) for (let tx = Math.floor(x - 0.75); tx < x + 0.75; tx++) {
      if (Math.hypot(Math.max(0, tx - x, x - tx - 1), Math.max(0, ty - y, y - ty - 1)) < 0.75) fetch(new URL(`tiles/16/${tx}/${ty}.png`, document.baseURI), { priority: 'low' }).then((r) => r.arrayBuffer()).catch(() => {});
    }
  }, 1000);
}
let view = null, viewTurn = 0, viewTries = 0;
/** Nothing of the 3D view is loaded before this call. push: a new entry in the history. */
async function openView({ push = true, mode = S.mode } = {}) {
  if (view || !subject()) return;
  const turn = ++viewTurn, b = $('open3d'), busy = (on) => b.setAttribute('aria-busy', String(on));
  if (!push) S.v3 = mode; // the address already says so
  busy(true);
  let m;
  try { m = await import(viewTries ? `./view3d.js?try=${viewTries}` : './view3d.js'); } catch (e) { // a browser may remember a failed import
    console.warn('3D view:', e.message);
    viewTries++; busy(false);
    if (turn === viewTurn) { S.v3 = ''; saveHash(); toast(t('fail3d'), 5000); }
    return;
  }
  busy(false);
  const sub = subject();
  if (turn !== viewTurn || !sub) return;
  if (sub.M !== M) sub.M.venues[0].name = t('hereName');
  unpick();
  const el = $('view3d');
  el.hidden = false;
  document.body.classList.add('v3');
  S.v3 = mode;
  view = new m.View3D(el, {
    model: sub.M, base: document.baseURI, mode, onTime: setTime, onClose: closeView,
    onMode: (x, again) => { S.v3 = S.mode = x; saveHash(); if (again) hush(); },
    onFail: (e) => {
      S.mode = 'chair';
      if (/too slow/.test(e?.message ?? e)) { view.setMode('chair'); toast(t('heavy3d'), 7000); return; } // the view stays open
      closeView(); toast(t('failTop'), 6500); // the chair needs no WebGL
    },
  });
  covered();
  if (push) pushView();
  frame();
  $('v3name').focus({ preventScroll: true });
}
/** What the view covers must not get the focus: on a phone everything but the time bar. */
function covered() {
  $('map').inert = !!view;
  for (const id of ['top', 'sheet']) $(id).inert = !!view && !sheet.wide.matches;
}
function shutView() {
  viewTurn++; S.v3 = '';
  if (!view) return;
  view.destroy(); view = null;
  $('view3d').hidden = true;
  document.body.classList.remove('v3');
  covered();
  schedule(true);
  $('open3d')?.focus({ preventScroll: true });
}
function showView(mode) {
  if (!mode || !subject()) shutView();
  else if (view) view.setMode(mode);
  else openView({ push: false, mode });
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
    search.streets ||= streetIndex(M.venues);
    const { exact, others } = findStreets(search.streets, words);
    const st = (x) => ({ ids: x.ids, name: V.cap(x.name), sub: tn('streetN', x.ids.length), kind: 'street' });
    hits = [...exact.map(st), ...pl, ...others.slice(0, 3).map(st), ...vs.slice(0, 6).map(([, i]) => ({ i, name: M.venues[i].name, sub: [M.venues[i].kind !== 'other' && V.kindName(M.venues[i]), M.venues[i].addr].filter(Boolean).join(' · ') }))];
  }
  hitAt = hits.length ? 0 : -1;
  renderHits(q);
}
function renderHits(q = $('q').value) {
  const ul = $('hits');
  ul.hidden = !q.trim();
  $('q').setAttribute('aria-expanded', String(!ul.hidden));
  ul.innerHTML = hits.map((h, n) => `<li role="option" id="hit${n}" data-n="${n}" aria-selected="${n === hitAt}">${h.i == null ? `<span class="m">${h.kind === 'metro' ? 'M' : h.kind === 'street' ? V.ROAD : '●'}</span>` : stateSvg(D.code(h.i, stepNow()))}<span><b>${esc(h.name)}</b><small>${esc(h.sub)}</small></span></li>`).join('')
    || `<li>${t('nothing')}</li>`;
  if (hitAt >= 0) $('q').setAttribute('aria-activedescendant', `hit${hitAt}`); else $('q').removeAttribute('aria-activedescendant');
  $('q-clear').hidden = !q;
}
function choose(h) {
  if (!h) return;
  $('hits').hidden = true;
  $('q').setAttribute('aria-expanded', 'false');
  $('q').blur();
  S.street = false;
  if (h.i != null) { clearSearch(); if (S.ref && !S.ref.me) S.ref = null; select(h.i); return; }
  $('q').value = h.name; $('q-clear').hidden = false;
  closePlace();
  if (h.ids) { // a street: show all its places
    S.street = true;
    if (S.ref && !S.ref.me) S.ref = null;
    selectionData();
    if (sheet.pos === 'full') sheet.set('half');
    fit(h.ids.map((i) => M.venues[i]), 16.8);
    return;
  }
  S.ref = { lon: h.lon, lat: h.lat, name: h.name };
  $('locate').classList.remove('on');
  selectionData();
  flyTo(h, 15.4);
  if (sheet.pos === 'full') sheet.set('half');
}

const clearSearch = () => { $('q').value = ''; hits = []; renderHits(''); };

function locate() {
  const asked = S.sel;
  position().then((p) => {
    const o = { lon: p.lon, lat: p.lat, name: '', me: true }, b = M.box;
    if (o.lon < b.w - 0.03 || o.lon > b.e + 0.03 || o.lat < b.s - 0.02 || o.lat > b.n + 0.02) return toast(t('locFar'));
    S.ref = o; S.street = false; clearSearch();
    if (hasHeights(M.areas, p)) findSpot(o, p);
    $('locate').classList.add('on');
    selectionData();
    if (S.sel !== asked) { schedule(true); return; } // meanwhile the user opened a place: leave it open
    closePlace();
    flyTo(o, 15.6);
  }, () => toast(t('locDenied')));
}
/** The sun at the position itself. o.spot: null while it is computed, false inside a large house, undefined without heights. */
async function findSpot(o, p) {
  o.spot = null;
  try { o.spot = await spot(p, M, new URL('tiles/', document.baseURI), t('hereName')) || false; } catch (e) { console.warn('position:', e.message); o.spot = undefined; }
  if (o.spot) { o.lat = o.spot.lat; o.lon = o.spot.lon; }
  if (S.ref !== o) return;
  selectionData();
  schedule(true);
}

let toastTimer;
const hush = () => { clearTimeout(toastTimer); $('toast').classList.remove('on'); };
function toast(s, ms = 3200) {
  $('toast').textContent = s; $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hush, ms);
}

// ---------- texts that do not change with the time ----------
function texts() {
  document.title = t('title');
  $('title').textContent = t('title');
  $('q').placeholder = t('search'); $('q').setAttribute('aria-label', t('search'));
  $('now').textContent = t('now');
  $('shadows').querySelector('span').textContent = t('shadowsShort');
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
  $('days').addEventListener('change', (e) => { if (e.target.id === 'date' && isDay(e.target.value) && e.target.validity.valid) { setDay(e.target.value); if (!typed) closeDays(); } });
  // typing a date with the keys gives a valid date before it is complete: then the panel stays open
  let typed = false;
  $('days').addEventListener('keydown', (e) => { typed = e.target.id === 'date' && e.key !== 'Enter'; });
  $('days').addEventListener('pointerdown', () => { typed = false; });
  $('head').addEventListener('click', (e) => {
    const go = e.target.closest('[data-go]');
    if (go) { const [d, m] = go.dataset.go.split('|'); setDay(d, +m); }
    else if (e.target.closest('[data-near]')) reveal(+e.target.closest('[data-near]').dataset.near);
    else if (e.target.closest('[data-all]')) showAll();
    else if (e.target.closest('#open3d')) openView();
    else if (e.target.closest('#back')) closePlace();
    else if (e.target.closest('#share')) share();
  });
  $('scroll').addEventListener('scroll', () => { if (listPart) complete(); }, { passive: true });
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
    else if (l) { store.set('lang', l.dataset.lang); setLang(l.dataset.lang); texts(); listEl = null; $('scroll').innerHTML = ''; $('days').hidden = true; schedule(true); if (view) { const mode = S.v3; shutView(); openView({ push: false, mode }); } about.innerHTML = V.aboutHtml(M.areas, M.generated); about.querySelector(`[data-lang=${getLang()}]`).focus(); }
  });
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || about.open) return;
    if (unpick()) return;
    if (!$('days').hidden) { closeDays(); $('day').focus(); } else if (view) closeView(); else closePlace();
  });
  sheet.wide.addEventListener('change', covered);
  addEventListener('popstate', onHistory);
  addEventListener('online', () => { wx.next = 0; tick(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
  setInterval(tick, 20000);
}
async function share() {
  writeHash();
  const v = M.venues[S.sel];
  // a shared place always carries the time, also when the page shows "now"
  const url = location.href.split('#')[0] + `#v=${encodeURIComponent(v.id).replace(/%2F/g, '/')}&d=${S.day}&t=${hhmm(S.min)}${view ? `&3d=${S.v3 === 'chair' ? 'chair' : 1}` : ''}`;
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
  near = new Uint8Array(M.n).fill(1);
  bar = new TimeBar($('bar'), setTime);
  const v = readHash(), v3 = readView();
  useDay();
  initMap();
  updateView(true);
  countDay();
  events();
  sheet.onPos = gripLabel;
  sheet.set('half');
  sheet.onResize = () => { clearTimeout(start.rz); start.rz = setTimeout(() => updateView(), 320); };
  schedule(true);
  lastToday = today();
  loadWeather();
  if (v >= 0) {
    if (map) map.jumpTo({ center: [M.venues[v].lon, M.venues[v].lat], zoom: 16.6 });
    select(v, { push: false });
    if (v3) openView({ push: false, mode: v3 });
  }
  // for the tests in tools/
  window.__app = { S, M, wx, H, map, setTime, setDay, schedule, get bar() { return bar; }, get D() { return D; }, get codes() { return mapCodes; }, get marks() { return marks; }, get half() { return half; }, get view() { return view; } };
  if (params.get('ar') === '1') import('./ar.js').then((m) => m.start(window.__app)); // AR test: delete this line and ar.js to remove it
  if (params.has('perf')) import(params.get('perf') === 'gpu' ? './perf-gpu.js' : './perf.js').then((m) => m.start(window.__app)); // measuring display for real devices
}
start();
