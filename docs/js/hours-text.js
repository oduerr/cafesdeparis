// Opening hours of OpenStreetMap in words: "Mo-Th 16:00-02:00" → "Mo–Do 16–2 Uhr" / "lun.–jeu. 16 h–2 h".
// Only simple entries; for everything else the function gives null and the page shows the original.
const D = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const WORDS = {
  de: { days: ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'], PH: 'Feiertage', daily: 'täglich', off: 'geschlossen', always: 'rund um die Uhr' },
  fr: { days: ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'], PH: 'jours fériés', daily: 'tous les jours', off: 'fermé', always: 'jour et nuit' },
  en: { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], PH: 'public holidays', daily: 'daily', off: 'closed', always: 'day and night' },
};
const TOKEN = /\s*(?:(\d\d?):(\d\d)\s*-\s*(\d\d?):(\d\d)|(Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*-\s*(Mo|Tu|We|Th|Fr|Sa|Su))?|(PH)|(off|closed)|([,;])|$)/y;

function time(h, m, lang) {
  h = +h; const mm = m === '00' ? '' : m;
  if (lang === 'fr') return `${h}\u00a0h${mm ? `\u00a0${mm}` : ''}`;
  if (lang === 'en') return `${String(h).padStart(2, '0')}:${m}`;
  return mm ? `${h}:${mm}` : String(h);
}

/** Closing time: 26:00 is 2:00, 00:00 and 23:59 are 24:00. */
const end = (h, m, lang) => (`${h}:${m}` === '23:59' || +h + +m === 0 ? time(24, '00', lang) : time(h > 24 ? h - 24 : h, m, lang));

/** [[570, 1020]] → "9:30–17 Uhr"; [] → "geschlossen" */
export function spansText(spans, lang) {
  if (!spans.length) return WORDS[lang].off;
  const f = (m, fn) => fn(String(Math.floor(m / 60)), String(m % 60).padStart(2, '0'), lang);
  return spans.map(([a, b]) => `${f(a, time)}–${f(b, end)}`).join(', ') + (lang === 'de' ? '\u00a0Uhr' : '');
}

/** Lines of text, or null when the entry is not simple. */
export function hoursLines(text, lang) {
  const w = WORDS[lang];
  if (!text || !w) return null;
  if (text.trim() === '24/7') return [w.always];
  const rules = [];
  let r = null;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text);
    if (!m) return null;
    if (m[9]) { if (m[9] === ';') r = null; continue; }
    if (!m[1] && !m[5] && !m[7] && !m[8]) break;
    const day = m[5] || m[7];
    if (!r || (day && (r.times.length || r.off))) rules.push((r = { days: [], times: [], off: false }));
    if (m[1]) r.times.push(`${time(m[1], m[2], lang)}–${end(m[3], m[4], lang)}`);
    else if (m[8]) r.off = true;
    else if (m[7]) r.days.push('PH');
    else r.days.push([D.indexOf(m[5]), D.indexOf(m[6] || m[5])]);
  }
  if (!rules.length || rules.some((x) => !x.off && !x.times.length)) return null;
  return rules.map(({ days, times, off }) => {
    const names = days.map((d) => (d === 'PH' ? w.PH : d[0] === d[1] ? w.days[d[0]] : d[0] === 0 && d[1] === 6 ? w.daily : `${w.days[d[0]]}–${w.days[d[1]]}`));
    return `${names.length ? names.join(', ') : w.daily} ${off ? w.off : times.join(', ') + (lang === 'de' ? '\u00a0Uhr' : '')}`;
  });
}
