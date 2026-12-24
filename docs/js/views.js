// HTML of the list, the detail and the info dialog. Every value from the data goes through esc().
import { t, tn, num, temp, clock, duration, districts, distance, dateLong, dateShort, getLang, LANGS } from './i18n.js';
import { STEP, STEPS, SHADE, PARTIAL, TREE, SUN, SET } from './model.js';
import { stateSvg, ICONS, GREY_SUN } from './icons.js';
import { stretches } from './logic.js';
import { hoursLines, spansText } from './hours-text.js';
import { dayDate } from './time.js';
import { sky } from './weather.js';
import { UNKNOWN, CLOSED, ALWAYS, HOLIDAY } from './hours.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const kindName = (v) => t(`kinds.${['cafe', 'bar', 'pub', 'restaurant', 'square', 'park'].includes(v.kind) ? v.kind : 'other'}`);
/** Squares and parks: open ground, no terrace. */
export const isGround = (v) => v.kind === 'square' || v.kind === 'park';
export const outOfSeason = (v, day) => {
  const m = +day.slice(5, 7);
  return !!v.terraces?.length && v.terraces.every((x) => x.season && (m < x.season[0] || m > x.season[1]));
};
export const stateName = (code, leaves) => t(`states.${code === TREE && !leaves ? 'light' : ['shade', 'partial', 'tree', 'sun', 'set'][code]}`);

export function hoursText(H, v, i, k) {
  const s = H.at(i, k);
  if (s === ALWAYS) return t('alwaysOpen');
  if (s === UNKNOWN) return t('unknown');
  if (s === HOLIDAY) return t('holiday');
  const e = H.until(i, k);
  if (s === CLOSED && e < 1440 && H.at(i, e / STEP) === HOLIDAY) return t('holiday'); // whether it opens at all is not known
  if (s === CLOSED) return e >= 1440 || H.at(i, e / STEP) === UNKNOWN ? t('closed') : `${t('closed')}, ${t('opensAt', { t: clock(e) })}`;
  if (e < 1440) return t('openUntil', { t: clock(e) });
  const m = H.pastMidnight(i); // 1440: closes at 24:00
  return m < 0 ? t('openThrough') : t('openUntil', { t: clock(m > 1440 ? m - 1440 : m) });
}

/** Sun over the day as a CSS gradient. */
function strip(D, i) {
  const x = (m) => `${(((m / STEP - D.k0) / (D.k1 - D.k0)) * 100).toFixed(1)}%`;
  const stops = D.periods(i).map((p) => `transparent ${x(p.from)},#f0b400 ${x(p.from)},#f0b400 ${x(p.to)},transparent ${x(p.to)}`);
  return stops.length ? `background-image:linear-gradient(90deg,${stops.join(',')})` : '';
}

const never = () => false;
/** D, k: day and step for the sun; kh: step for the opening hours (they differ after sunset); grey(D, k): clouds expected. */
export function rowHtml(v, i, D, k, H, dist, kh = k, grey = never) {
  const code = D.code(i, k), gap = code !== SUN && D.good[i * STEPS + k], off = outOfSeason(v, D.day), closed = H.at(i, kh) === CLOSED;
  const next = code === SUN || gap ? D.sunnyUntil(i, k) : D.sunnyFrom(i, k);
  let a, b = '';
  if (code === SUN) { a = t('until', { t: clock(next * STEP) }); b = grey(D, k) ? t('greyRow') : t('sunRest', { d: duration((next - k) * STEP) }); }
  else if (gap) { a = t('until', { t: clock(next * STEP) }); b = t('gapRow'); }
  else if (next >= 0) { a = t('from', { t: clock(next * STEP) }); b = grey(D, next) ? t('greyRow') : t('sunFor', { d: duration((D.sunnyUntil(i, next) - next) * STEP) }); }
  else if (code === PARTIAL) b = t('partRow');
  else if (code === TREE) b = t(D.leaves ? 'treeRow' : 'lightRow');
  else b = t('noSun');
  const mt = [v.kind !== 'other' && kindName(v), dist == null ? '' : distance(dist), off ? t('offShort') : hoursText(H, v, i, kh)].filter(Boolean).map(esc).join(' · ');
  const icon = code === SUN && grey(D, k) ? GREY_SUN : code;
  return `<li><button class="row${closed ? ' closed' : next < 0 && code !== SUN ? ' dim' : ''}" type="button" data-i="${i}">${stateSvg(icon).replace('aria-hidden="true"', `role="img" aria-label="${esc(icon === GREY_SUN ? t('greyState') : stateName(code, D.leaves))}"`)}`
    + `<span><span class="nm">${esc(v.name)}${v.unsure ? ` <span class="q" role="img" aria-label="${t('unsureShort')}" title="${t('unsureShort')}">?</span>` : ''}</span><span class="mt">${mt}${v.addr ? `<span class="ad"> · ${esc(v.addr)}</span>` : ''}</span></span>`
    + `<span class="rt${a ? '' : ' only'}">${a ? `<b>${a}</b>` : ''}${b ? `<small>${b}</small>` : ''}</span><span class="strip" style="${strip(D, i)}"></span></button></li>`;
}

export function verdict(D, i, k, isToday = false, grey = never) {
  const code = D.code(i, k), next = D.sunnyFrom(i, k);
  if (code === SUN) return t(grey(D, k) ? 'clearUntil' : 'sunUntil', { t: clock(D.sunnyUntil(i, k) * STEP) });
  if (next === k) return t('gap', { t: clock(D.sunnyUntil(i, k) * STEP) }); // a closed gap of up to 10 minutes
  if (next > k) return grey(D, next) ? t('clearFrom', { t: clock(next * STEP) }) : code === TREE ? t('sunFromTree', { s: stateName(code, D.leaves), t: clock(next * STEP) }) : t(code === PARTIAL ? 'sunFromPart' : 'sunFrom', { t: clock(next * STEP) });
  if (code === PARTIAL || code === TREE) return stateName(code, D.leaves);
  return D.sunnyFrom(i, 0) < 0 ? t('noneDay') : t(isToday ? 'noMore' : 'noMoreDay');
}

export function detailHead(v, i, D, k, isToday, grey) {
  return `<div class="dhead"><button class="icb" id="back" type="button" aria-label="${t('back')}">${ICONS.back}</button>`
    + `<h2 class="big" id="dname" tabindex="-1">${esc(v.name)}</h2>`
    + `<button class="icb" id="share" type="button" aria-label="${t('share')}">${ICONS.share}</button></div>`
    + (outOfSeason(v, D.day) ? `<p class="sub" id="season">${t('offLong')}</p>` : '')
    + `<div class="vrow"><p class="verdict" id="verdict">${verdictHtml(D, i, k, isToday, grey)}</p>${button3d()}</div>`;
}
export const button3d = () => `<button id="open3d" type="button" aria-label="${t('open3d')}" title="${t('open3d')}">${ICONS.cube}<span>3D</span></button>`;
export const verdictHtml = (D, i, k, isToday, grey = never, text = '') => `${stateSvg(D.code(i, k) === SUN && grey(D, k) ? GREY_SUN : D.code(i, k))}<span>${esc(text || verdict(D, i, k, isToday, grey))}</span>`;
/** In the 3D view a day without any direct sun gets the reason that one can see there. */
export const viewText = (D, i, isToday) => (D.periods(i).length || stretches(D, i, TREE).length || stretches(D, i, PARTIAL).length ? '' : t(isToday ? 'behindRoofs' : 'behindRoofsDay'));

export function sunBar(D, i) {
  const { k0, k1 } = D;
  let sun = '', tree = '';
  const run = (get, draw) => { // joins equal columns
    for (let k = k0; k <= k1;) {
      const s = get(k); let e = k + 1;
      while (e <= k1 && get(e) === s) e++;
      if (s) draw(k - k0, e - k, s);
      k = e;
    }
  };
  const raw = (k) => D.raw[i * STEPS + k];
  run((k) => raw(k) & 7, (x, w, s) => { sun += `<rect x="${x}" y="${50 - s * 10}" width="${w}" height="${s * 10}"/>`; });
  run((k) => (raw(k) >> 3 ? raw(k) : 0), (x, w, r) => { const s = r & 7, n = r >> 3; tree += `<rect x="${x}" y="${50 - (s + n) * 10}" width="${w}" height="${n * 10}"/>`; });
  let hours = '';
  const every = k1 - k0 > 150 ? 3 : 2;
  for (let h = Math.ceil(k0 / 12 / every) * every; h <= k1 / 12; h += every) {
    const p = ((h * 12 - k0) / (k1 - k0)) * 100;
    if (p > 2 && p < 97) hours += `<span style="left:${p.toFixed(1)}%">${clock(h * 60)}</span>`;
  }
  return `<div class="sbwrap"><svg class="sunbar" id="sunbar" viewBox="0 0 ${k1 - k0} 50" preserveAspectRatio="none" role="img" aria-label="${esc(t('dayBar'))}: ${esc(periodsText(D, i))}">`
    + `<defs><pattern id="tr" width="3" height="6" patternUnits="userSpaceOnUse" patternTransform="skewX(-20)"><rect width="3" height="6" fill="#a9c26a"/><rect width="1.1" height="6" fill="#1f5b42"/></pattern></defs>`
    + `<g fill="url(#tr)">${tree}</g><g fill="#ffc91f">${sun}</g></svg><i></i></div><div class="hrs" aria-hidden="true">${hours}</div>`
    + `<p class="lg"><span style="--c:#ffc91f">${t('legendSun')}</span>${tree ? `<span class="trees">${t('legendTree')}</span>` : ''}<span style="--c:var(--shade)">${t('legendShade')}</span></p>`;
}
const spanText = (p) => p.map((x) => `${clock(x.from)}–${clock(x.to)}`).join(', ');
/** Without full sun: light through trees or on a part of the terrace is worth a word. */
export function noSunText(D, i) {
  const tree = stretches(D, i, TREE), part = stretches(D, i, PARTIAL);
  return tree.length ? t('treeOnly', { p: spanText(tree) }) : part.length ? t('partOnly', { p: spanText(part) }) : t('noPeriods');
}
const periodsText = (D, i) => spanText(D.periods(i)) || noSunText(D, i);

/** Opening hours below the present state: the whole week when the entry is simple, else the hours of the chosen day. */
function hoursMore(H, v, i) {
  if (!v.hours) return '';
  const lines = hoursLines(v.hours, getLang()), spans = !lines && H.spans(i);
  return `<small id="dhours">${(lines || [spans ? cap(t('dayHours', { h: spansText(spans, getLang()) })) : v.hours.replace(/^"|"$/g, '')]).map(esc).join('<br>')}</small>`;
}

export function weatherHtml(w, past, state) {
  if (state === 'loading' && !past) return t('wxLoading');
  if (state === 'failed') return t('wxFail');
  if (past) return t('wxPast');
  if (!w) return t('wxNone');
  return `${t(w.night ? 'wxNight' : 'wxDetail', { sky: cap(t(`sky.${sky(w)}`)), t: temp(w.temp), n: Math.round(w.sun * 60) })}${w.days > 7 ? ` <small>${t('wxTrend')}</small>` : ''}`;
}

export function detailBody(v, i, D, k, H, dist, refName) {
  const web = /^https?:\/\//i.test(v.web || '') ? v.web : null;
  const osm = /^(node|way|relation)\/\d+$/.test(v.osm || '') ? `https://www.openstreetmap.org/${v.osm}` : null;
  const per = D.periods(i);
  const ter = (v.terraces || []).filter((x, n, a) => a.findIndex((y) => y.type === x.type) === n);
  const off = (x) => outOfSeason({ terraces: [x] }, D.day);
  const dl = [
    [t('periods'), per.length ? per.map((p) => `${clock(p.from)}–${clock(p.to)} (${duration(p.to - p.from)})`).join('<br>') : esc(noSunText(D, i))],
    [t('weather'), '<span id="dwx"></span>'],
    (ter.length || v.src === 'osm') && !isGround(v) && [t('terrace'), ter.map((x) => `${esc(t(`terraces.${x.type}`))}${off(x) ? `<small>${t('offSeason')}</small>` : ''}`).join('<br>') + (v.src === 'osm' ? `<small id="guess">${t('guess')}</small>` : '')],
    v.kind === 'park' && [t('ground'), t('groundPark')],
    [t('hours'), `<span id="dopen">${esc(cap(hoursText(H, v, i, k)))}</span>${hoursMore(H, v, i)}`],
    v.addr && [t('address'), `${esc(v.addr)}${v.arr ? `, 750${String(v.arr).padStart(2, '0')} Paris` : ''}`],
  ].filter(Boolean);
  return `<div class="det"><h3 class="vh">${t('dayBar')}</h3>${sunBar(D, i)}<p class="note" style="padding-inline:0" id="dpoints"></p>${v.unsure ? `<p class="warn" id="unsure">${t('unsure')}</p>` : ''}`
    + `<dl>${dl.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>`
    + (dist == null ? '' : `<p class="note" style="padding-inline:0">${distance(dist)} ${esc(refName)}, ${t('walk', { m: duration(Math.max(1, Math.round((dist * 1.25) / 78))) })}</p>`)
    + `<p class="links"><a href="https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=${+v.lat},${+v.lon}" target="_blank" rel="noopener noreferrer">${t('route')}</a>`
    + (web ? `<a href="${esc(web)}" target="_blank" rel="noopener noreferrer">${t('website')}</a>` : '')
    + (osm ? `<a href="${osm}" target="_blank" rel="noopener noreferrer">${t('osm')}</a>` : '') + '</p></div>';
}

export function aboutHtml(areas, generated) {
  const link = (u, s) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${s}</a>`;
  const etalab = link('https://www.etalab.gouv.fr/licence-ouverte-open-licence/', 'Licence Ouverte Etalab 2.0');
  const odbl = link('https://opendatacommons.org/licenses/odbl/', 'ODbL');
  const names = { de: 'Deutsch', fr: 'Français', en: 'English' };
  return `<div class="ab"><div class="top"><h2 id="ab-t">${t('aboutTitle')}</h2><button type="button" data-close aria-label="${t('close')}">${ICONS.close}</button></div>`
    + `<div class="langs" role="group" aria-label="${t('language')}">${LANGS.map((l) => `<button class="chip" type="button" data-lang="${l}" lang="${l}" aria-pressed="${l === getLang()}">${names[l]}</button>`).join('')}</div>`
    + `<h3>${t('legend')}</h3><ul class="legend">${[[SUN, 'sun'], [GREY_SUN, ''], [PARTIAL, 'partial'], [TREE, 'tree'], [SHADE, 'shade'], [SET, 'set']].map(([c, n]) => `<li>${stateSvg(c)}${n ? t(`states.${n}`) : t('greyState')}${c === TREE ? ` / ${t('states.light')}` : ''}</li>`).join('')}</ul><p>${t('closedLegend')} ${t('chartHelp')}</p>`
    + `<h3>${t('method')}</h3><p>${t('methodText')}</p><h3>${t('limits')}</h3><p>${t('limitsText')}</p><h3>${t('privacy')}</h3><p>${t('privacyText')}</p>`
    + `<h3>${t('sources')}</h3><ul class="src">`
    + `<li>${link('https://geoservices.ign.fr/lidarhd', 'IGN LiDAR HD')}, ${link('https://geoservices.ign.fr/bdtopo', 'IGN BD TOPO')}: ${etalab}</li>`
    + `<li>${link('https://opendata.paris.fr/explore/dataset/terrasses-autorisations/', 'Ville de Paris, terrasses')}, ${link('https://opendata.paris.fr/', 'plan de voirie')}: ${odbl}</li>`
    + `<li>${link('https://recherche-entreprises.api.gouv.fr/', 'API Recherche d’entreprises')} (data.gouv.fr): ${etalab}</li>`
    + `<li>${link('https://www.openstreetmap.org/copyright', '© OpenStreetMap')}: ${odbl}</li>`
    + `<li>${link('https://openfreemap.org', 'OpenFreeMap')}, ${link('https://www.openmaptiles.org/', '© OpenMapTiles')}</li>`
    + `<li>${link('https://open-meteo.com/', 'Open-Meteo')}: ${link('https://creativecommons.org/licenses/by/4.0/', 'CC BY 4.0')}</li>`
    + `<li>${link('https://maplibre.org/', 'MapLibre GL JS')} (BSD), ${link('https://github.com/opening-hours/opening_hours.js', 'opening_hours.js')} (LGPL 3.0), Archivo (OFL)</li></ul>`
    + `<p class="sub">${areas.length ? `${t('area')}: Paris ${areas.map((a) => esc(a.name)).join(', ')}. ` : ''}${/^\d{4}-\d\d-\d\d/.test(generated || '') ? t('dataDate', { d: dateLong(dayDate(generated.slice(0, 10))) }) : ''}</p></div>`;
}
export const ROAD = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 4L4 20M16 4l4 16M12 5v2.5M12 11v2.5M12 17v2.5"/></svg>';
export { t, tn, num, temp, clock, distance, districts, dateShort, dateLong, cap };
