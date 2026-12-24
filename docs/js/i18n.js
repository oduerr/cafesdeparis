// Texts in German, French and English. {x} is replaced by a value.
const T = {
  de: {
    title: 'Cafés de Paris in der Sonne', loading: 'Sonne und Schatten werden geladen …', loadMismatch: 'Die Daten wurden gerade erneuert. Bitte lade die Seite neu.', loadError: 'Die Daten konnten nicht geladen werden.', retry: 'Seite neu laden',
    mapError: 'Diese Karte braucht WebGL. Die Liste funktioniert trotzdem.',
    search: 'Café, Straße, Métro', clear: 'Suche leeren', locate: 'Mein Standort', shadows: 'Schatten auf der Karte', about: 'Info und Sprache', close: 'Schließen', back: 'Zurück zur Liste',
    now: 'Jetzt', today: 'Heute', tomorrow: 'Morgen', otherDay: 'Anderer Tag', pickDay: 'Tag wählen', time: 'Uhrzeit in Paris',
    kinds: { cafe: 'Café', bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant', other: 'Andere', square: 'Platz', park: 'Park' },
    kindsMany: { cafe: 'Cafés', bar: 'Bars', restaurant: 'Restaurants', square: 'Plätze', park: 'Parks', other: 'Andere' },
    openNow: 'Geöffnet', longSun: 'Mind. 1 h Sonne', filters: 'Filter', reset: 'Filter zurücksetzen',
    nSun: ['Hier ist gerade kein Ort in der Sonne', 'Ein Ort in der Sonne', '{n} Orte in der Sonne'],
    nSunThen: ['Kein Ort in der Sonne', 'Ein Ort in der Sonne', '{n} Orte in der Sonne'],
    ofView: 'von {m} im Kartenausschnitt', cloudedN: ['Kein Ort liegt frei von Schatten', 'Ein Ort liegt frei von Schatten', '{n} Orte liegen frei von Schatten'],
    night: 'Die Sonne steht unter dem Horizont', nightSub: 'Sonnenaufgang {rise}, Untergang {set}', lowSun: 'Die Sonne steht mittags nur {deg} hoch.',
    everywhere: ['', 'Überall: 1 Ort', 'Überall: {n} Orte'], best: ['', 'Um {time}: 1 Ort', 'Um {time}: {n} Orte'], bestTomorrow: ['', 'Morgen um {time}: 1 Ort', 'Morgen um {time}: {n} Orte'], noneAllDay: 'An diesem Tag kommt an keinen Ort hier Sonne.', widen: 'Alle Orte zeigen',
    offSeasonN: ['', 'davon einer nur von April bis Oktober', 'davon {n} nur von April bis Oktober'],
    unknownN: ['', 'Bei einem Ort sind die Öffnungszeiten unbekannt.', 'Bei {n} Orten sind die Öffnungszeiten unbekannt.'], holidayN: ['', 'Feiertag: Bei einem Ort ist unsicher, ob er öffnet.', 'Feiertag: Bei {n} Orten ist unsicher, ob sie öffnen.'], hoursLoading: 'Öffnungszeiten werden gelesen …',
    nothing: 'Hier gibt es keinen passenden Ort.', more: 'Mehr zeigen',
    until: 'bis {t}', from: 'ab {t}', noSun: 'keine Sonne', treeRow: 'unter Bäumen', lightRow: 'hinter kahlen Ästen', partRow: 'teils sonnig', sunRest: 'noch {d}', sunFor: '{d} lang',
    states: { shade: 'Schatten', partial: 'Teilweise in der Sonne', tree: 'Baumschatten', light: 'Licht durch kahle Äste', sun: 'In der Sonne', set: 'Sonne untergegangen' },
    sunUntil: 'In der Sonne bis {t}', sunFrom: 'Schatten, Sonne ab {t}', sunFromPart: 'Teilweise in der Sonne, voll ab {t}', noMore: 'Heute keine Sonne mehr', noMoreDay: 'An diesem Tag keine Sonne mehr', gap: 'Kurz im Schatten, dann Sonne bis {t}', gapRow: 'kurz im Schatten', noneDay: 'An diesem Tag keine Sonne',
    dayBar: 'Sonne an diesem Tag', periods: 'Sonnig', noPeriods: 'Die Sonne erreicht diesen Ort an diesem Tag nicht.', points: '{n} von 5 Messpunkten der Terrasse sind zu dieser Zeit in der Sonne.', pointsGround: '{n} von 5 Messpunkten sind zu dieser Zeit in der Sonne.', ground: 'Fläche', groundPark: 'Wiese oder Platz im Park', unsure: 'Dieser Ort hat vielleicht geschlossen oder den Betreiber gewechselt.', unsureShort: 'vielleicht geschlossen', legendSun: 'Sonne', legendTree: 'Bäume', legendShade: 'Schatten',
    terrace: 'Terrasse', terraces: { open: 'Offene Terrasse', closed: 'Geschlossene Terrasse (verglast)', summer: 'Sommerterrasse (April bis Oktober)', counter: 'Contre-terrasse am Straßenrand', parking: 'Terrasse auf Parkplätzen' }, offSeason: 'außerhalb der Saison', offShort: 'Terrasse nur April bis Okt.', nextDay: 'Sonne am nächsten Tag:',
    hours: 'Öffnungszeiten', openUntil: 'geöffnet bis {t}', openLate: 'geöffnet bis nach Mitternacht', closed: 'geschlossen', opensAt: 'öffnet um {t}', unknown: 'Öffnungszeiten unbekannt', holiday: 'Feiertag, Zeiten unsicher', guess: 'Lage der Terrasse geschätzt: Für diesen Ort gibt es keine Genehmigung in den Daten der Stadt, nur den Eintrag in OpenStreetMap.', alwaysOpen: 'immer zugänglich', address: 'Adresse',
    website: 'Website', route: 'Route', osm: 'OpenStreetMap', share: 'Teilen', copied: 'Link kopiert',
    weather: 'Wetter', sky: { clear: 'sonnig', night: 'klar', mixed: 'wechselhaft', cloudy: 'meist bewölkt', overcast: 'bedeckt' }, wxDetail: '{sky}, {t}. Etwa {n} von 60 Minuten Sonnenschein.', wxTrend: 'So weit voraus ist das nur ein Trend.',
    wxLoading: 'Das Wetter wird geladen …', wxNight: '{sky}, {t}.', wxNone: 'Für diesen Tag gibt es noch keine Vorhersage.', wxPast: 'Kein Wetter für die Vergangenheit.', wxFail: 'Das Wetter ist nicht erreichbar.', wxNoneShort: 'noch keine Vorhersage', wxGrey: 'Die Sonne kommt wohl kaum durch.', wxFailShort: 'ohne Wetter', wxPastShort: '',
    walk: '{m} zu Fuß', near: 'bei {p}', here: 'von dir', locDenied: 'Der Standort ist nicht freigegeben.', locFar: 'Du bist außerhalb des Gebiets.', places: { metro: 'Métro', quartier: 'Viertel', park: 'Park' },
    zoomIn: 'Schatten erscheinen, wenn du näher heranzoomst.', sheetOpen: 'Liste öffnen', sheetMore: 'Liste vergrößern', sheetClose: 'Liste schließen', chart: 'Orte in der Sonne über den Tag', nightText: '{t}, Sonne unter dem Horizont',
    aboutTitle: 'Wie genau ist das?', language: 'Sprache', legend: 'Zeichen auf der Karte', chartHelp: 'Die Balken unter der Uhrzeit zeigen, wie viele Orte im Kartenausschnitt Sonne haben. Graue Balken heißen: Wolken erwartet.',
    method: 'Methode', methodText: 'Für fünf Punkte jeder Terrasse ist aus dem Höhenmodell des IGN berechnet, wie hoch Häuser und Bäume in jeder Richtung stehen. Dein Gerät berechnet den Sonnenstand und vergleicht: Steht die Sonne höher als das Hindernis, ist der Punkt in der Sonne. Das Wetter kommt getrennt dazu und sagt, ob die Sonne wohl scheint.',
    limits: 'Grenzen', limitsText: 'Eine Genehmigung beweist nicht, dass die Terrasse heute aufgebaut ist. Die genaue Lage der Terrasse ist geschätzt, ohne Genehmigung sogar nur vermutet. Markisen, Sonnenschirme und neue Gebäude kennt die App nicht. Bäume gelten von Mitte April bis Mitte November als belaubt. Am Rand von Schatten sind 10 Minuten Abweichung normal.',
    privacy: 'Datenschutz', privacyText: 'Keine Cookies, kein Tracking. Dein Standort bleibt auf dem Gerät. Karte und Wetter werden bei OpenFreeMap und Open-Meteo geladen.',
    sources: 'Daten und Lizenzen', area: 'Gebiet', dataDate: 'Stand der Daten: {d}',
  },
  fr: {
    title: 'Cafés de Paris au soleil', loading: 'Chargement du soleil et des ombres…', loadMismatch: 'Les données viennent d’être mises à jour. Merci de recharger la page.', loadError: 'Impossible de charger les données.', retry: 'Recharger la page',
    mapError: 'Cette carte a besoin de WebGL. La liste fonctionne quand même.',
    search: 'Café, rue, métro', clear: 'Effacer la recherche', locate: 'Ma position', shadows: 'Ombres sur la carte', about: 'Infos et langue', close: 'Fermer', back: 'Retour à la liste',
    now: 'Maintenant', today: 'Aujourd’hui', tomorrow: 'Demain', otherDay: 'Autre jour', pickDay: 'Choisir le jour', time: 'Heure de Paris',
    kinds: { cafe: 'Café', bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant', other: 'Autre', square: 'Place', park: 'Parc' },
    kindsMany: { cafe: 'Cafés', bar: 'Bars', restaurant: 'Restaurants', square: 'Places', park: 'Parcs', other: 'Autres' },
    openNow: 'Ouvert', longSun: '1 h de soleil et plus', filters: 'Filtres', reset: 'Effacer les filtres',
    nSun: ['Aucun lieu au soleil ici en ce moment', 'Un lieu au soleil', '{n} lieux au soleil'],
    nSunThen: ['Aucun lieu au soleil', 'Un lieu au soleil', '{n} lieux au soleil'],
    ofView: 'sur {m} dans la carte affichée', cloudedN: ['Aucun lieu sans ombre', 'Un lieu sans ombre', '{n} lieux sans ombre'],
    night: 'Le soleil est sous l’horizon', nightSub: 'Lever {rise}, coucher {set}', lowSun: 'À midi, le soleil ne monte qu’à {deg}.',
    everywhere: ['', 'Partout : 1 lieu', 'Partout : {n} lieux'], best: ['', 'À {time} : 1 lieu', 'À {time} : {n} lieux'], bestTomorrow: ['', 'Demain à {time} : 1 lieu', 'Demain à {time} : {n} lieux'], noneAllDay: 'Ce jour-là, le soleil n’atteint aucun lieu ici.', widen: 'Voir tous les lieux',
    offSeasonN: ['', 'dont un d’avril à octobre seulement', 'dont {n} d’avril à octobre seulement'],
    unknownN: ['', 'Horaires inconnus pour un lieu.', 'Horaires inconnus pour {n} lieux.'], holidayN: ['', 'Jour férié : ouverture incertaine pour un lieu.', 'Jour férié : ouverture incertaine pour {n} lieux.'], hoursLoading: 'Lecture des horaires…',
    nothing: 'Aucun lieu ne correspond ici.', more: 'Afficher plus',
    until: 'jusqu’à {t}', from: 'dès {t}', noSun: 'pas de soleil', treeRow: 'sous les arbres', lightRow: 'branches nues', partRow: 'en partie', sunRest: 'encore {d}', sunFor: 'pendant {d}',
    states: { shade: 'À l’ombre', partial: 'En partie au soleil', tree: 'À l’ombre des arbres', light: 'Lumière à travers les branches nues', sun: 'Au soleil', set: 'Soleil couché' },
    sunUntil: 'Au soleil jusqu’à {t}', sunFrom: 'À l’ombre, soleil dès {t}', sunFromPart: 'En partie au soleil, plein soleil dès {t}', noMore: 'Plus de soleil aujourd’hui', noMoreDay: 'Plus de soleil ce jour-là', gap: 'Brièvement à l’ombre, puis soleil jusqu’à {t}', gapRow: 'ombre passagère', noneDay: 'Pas de soleil ce jour-là',
    dayBar: 'Le soleil ce jour-là', periods: 'Au soleil', noPeriods: 'Le soleil n’atteint pas ce lieu ce jour-là.', points: '{n} points de mesure de la terrasse sur 5 sont au soleil à cette heure.', pointsGround: '{n} points de mesure sur 5 sont au soleil à cette heure.', ground: 'Sol', groundPark: 'Pelouse ou place dans le parc', unsure: 'Ce lieu a peut-être fermé ou changé de propriétaire.', unsureShort: 'peut-être fermé', legendSun: 'soleil', legendTree: 'arbres', legendShade: 'ombre',
    terrace: 'Terrasse', terraces: { open: 'Terrasse ouverte', closed: 'Terrasse fermée (vitrée)', summer: 'Terrasse estivale (avril à octobre)', counter: 'Contre-terrasse', parking: 'Terrasse sur stationnement' }, offSeason: 'hors saison', offShort: 'terrasse d’avril à oct.', nextDay: 'Le soleil du lendemain :',
    hours: 'Horaires', openUntil: 'ouvert jusqu’à {t}', openLate: 'ouvert après minuit', closed: 'fermé', opensAt: 'ouvre à {t}', unknown: 'horaires inconnus', holiday: 'jour férié, horaires incertains', guess: 'Position de la terrasse estimée : ce lieu vient d’OpenStreetMap seul, sans autorisation dans les données de la Ville.', alwaysOpen: 'toujours accessible', address: 'Adresse',
    website: 'Site web', route: 'Itinéraire', osm: 'OpenStreetMap', share: 'Partager', copied: 'Lien copié',
    weather: 'Météo', sky: { clear: 'ensoleillé', night: 'dégagé', mixed: 'variable', cloudy: 'plutôt nuageux', overcast: 'couvert' }, wxDetail: '{sky}, {t}. Environ {n} minutes de soleil sur 60.', wxTrend: 'À cette échéance, ce n’est qu’une tendance.',
    wxLoading: 'Chargement de la météo…', wxNight: '{sky}, {t}.', wxNone: 'Pas encore de prévision pour ce jour.', wxPast: 'Pas de météo pour le passé.', wxFail: 'La météo est indisponible.', wxNoneShort: 'pas encore de prévision', wxGrey: 'Le soleil ne percera sans doute pas.', wxFailShort: 'sans météo', wxPastShort: '',
    walk: '{m} à pied', near: 'près de {p}', here: 'de vous', locDenied: 'La position n’est pas autorisée.', locFar: 'Vous êtes hors de la zone couverte.', places: { metro: 'Métro', quartier: 'Quartier', park: 'Parc' },
    zoomIn: 'Zoomez pour voir les ombres.', sheetOpen: 'Ouvrir la liste', sheetMore: 'Agrandir la liste', sheetClose: 'Fermer la liste', chart: 'Lieux au soleil au fil du jour', nightText: '{t}, soleil sous l’horizon',
    aboutTitle: 'Est-ce précis ?', language: 'Langue', legend: 'Symboles de la carte', chartHelp: 'Les barres sous l’heure montrent combien de lieux de la carte affichée sont au soleil. Barres grises : nuages prévus.',
    method: 'Méthode', methodText: 'Pour cinq points de chaque terrasse, le modèle d’altitude de l’IGN donne la hauteur des bâtiments et des arbres dans chaque direction. Votre appareil calcule la position du soleil et compare : si le soleil est plus haut que l’obstacle, le point est au soleil. La météo s’ajoute à part et dit si le soleil a des chances de briller.',
    limits: 'Limites', limitsText: 'Une autorisation ne prouve pas que la terrasse est installée aujourd’hui. La position exacte de la terrasse est estimée ; sans autorisation, elle est seulement supposée. Stores, parasols et bâtiments récents ne sont pas connus. Les arbres comptent comme feuillus de la mi-avril à la mi-novembre. Au bord d’une ombre, un écart de 10 minutes est normal.',
    privacy: 'Vie privée', privacyText: 'Ni cookies, ni suivi. Votre position reste sur l’appareil. La carte et la météo viennent d’OpenFreeMap et d’Open-Meteo.',
    sources: 'Données et licences', area: 'Zone', dataDate: 'Données du {d}',
  },
  en: {
    title: 'Paris cafés in the sun', loading: 'Loading sun and shadows…', loadMismatch: 'The data has just been updated. Please reload the page.', loadError: 'The data could not be loaded.', retry: 'Reload the page',
    mapError: 'This map needs WebGL. The list still works.',
    search: 'Café, street, metro', clear: 'Clear search', locate: 'My location', shadows: 'Shadows on the map', about: 'Info and language', close: 'Close', back: 'Back to the list',
    now: 'Now', today: 'Today', tomorrow: 'Tomorrow', otherDay: 'Other day', pickDay: 'Choose a day', time: 'Time in Paris',
    kinds: { cafe: 'Café', bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant', other: 'Other', square: 'Square', park: 'Park' },
    kindsMany: { cafe: 'Cafés', bar: 'Bars', restaurant: 'Restaurants', square: 'Squares', park: 'Parks', other: 'Other' },
    openNow: 'Open', longSun: 'At least 1 h of sun', filters: 'Filters', reset: 'Reset filters',
    nSun: ['No place here is in the sun right now', 'One place in the sun', '{n} places in the sun'],
    nSunThen: ['No place in the sun', 'One place in the sun', '{n} places in the sun'],
    ofView: 'of {m} on the visible map', cloudedN: ['No place is free of shade', 'One place is free of shade', '{n} places are free of shade'],
    night: 'The sun is below the horizon', nightSub: 'Sunrise {rise}, sunset {set}', lowSun: 'The sun climbs to only {deg} at noon.',
    everywhere: ['', 'Everywhere: 1 place', 'Everywhere: {n} places'], best: ['', 'At {time}: 1 place', 'At {time}: {n} places'], bestTomorrow: ['', 'Tomorrow at {time}: 1 place', 'Tomorrow at {time}: {n} places'], noneAllDay: 'No place here gets any sun on this day.', widen: 'Show all places',
    offSeasonN: ['', 'one of them April to October only', '{n} of them April to October only'],
    unknownN: ['', 'Opening hours are unknown for one place.', 'Opening hours are unknown for {n} places.'], holidayN: ['', 'Public holiday: one place may be closed.', 'Public holiday: {n} places may be closed.'], hoursLoading: 'Reading opening hours…',
    nothing: 'No matching place here.', more: 'Show more',
    until: 'until {t}', from: 'from {t}', noSun: 'no sun', treeRow: 'under trees', lightRow: 'bare branches', partRow: 'partly sunny', sunRest: '{d} left', sunFor: 'for {d}',
    states: { shade: 'In the shade', partial: 'Partly in the sun', tree: 'Shaded by trees', light: 'Light through bare branches', sun: 'In the sun', set: 'The sun has set' },
    sunUntil: 'In the sun until {t}', sunFrom: 'In the shade, sun from {t}', sunFromPart: 'Partly in the sun, full sun from {t}', noMore: 'No more sun today', noMoreDay: 'No more sun on this day', gap: 'Briefly in the shade, then sun until {t}', gapRow: 'brief shade', noneDay: 'No sun on this day',
    dayBar: 'Sun on this day', periods: 'Sunny', noPeriods: 'The sun does not reach this place on this day.', points: '{n} of 5 sample points on the terrace are in the sun at this time.', pointsGround: '{n} of 5 sample points are in the sun at this time.', ground: 'Ground', groundPark: 'Lawn or open space in the park', unsure: 'This place may have closed or changed hands.', unsureShort: 'may have closed', legendSun: 'sun', legendTree: 'trees', legendShade: 'shade',
    terrace: 'Terrace', terraces: { open: 'Open terrace', closed: 'Enclosed terrace (glazed)', summer: 'Summer terrace (April to October)', counter: 'Kerbside terrace', parking: 'Terrace on parking bays' }, offSeason: 'out of season', offShort: 'terrace April to Oct. only', nextDay: 'Sun on the next day:',
    hours: 'Opening hours', openUntil: 'open until {t}', openLate: 'open past midnight', closed: 'closed', opensAt: 'opens at {t}', unknown: 'opening hours unknown', holiday: 'public holiday, hours uncertain', guess: 'Terrace position is a guess: this place comes from OpenStreetMap only, with no permit in the city’s data.', alwaysOpen: 'always accessible', address: 'Address',
    website: 'Website', route: 'Directions', osm: 'OpenStreetMap', share: 'Share', copied: 'Link copied',
    weather: 'Weather', sky: { clear: 'sunny', night: 'clear', mixed: 'changeable', cloudy: 'mostly cloudy', overcast: 'overcast' }, wxDetail: '{sky}, {t}. About {n} of 60 minutes of sunshine.', wxTrend: 'This far ahead it is only a trend.',
    wxLoading: 'Loading the weather…', wxNight: '{sky}, {t}.', wxNone: 'There is no forecast for this day yet.', wxPast: 'No weather for the past.', wxFail: 'The weather service is not available.', wxNoneShort: 'no forecast yet', wxGrey: 'The sun will hardly break through.', wxFailShort: 'no weather', wxPastShort: '',
    walk: '{m} on foot', near: 'near {p}', here: 'from you', locDenied: 'Location access is not allowed.', locFar: 'You are outside the covered area.', places: { metro: 'Metro', quartier: 'Quarter', park: 'Park' },
    zoomIn: 'Zoom in to see the shadows.', sheetOpen: 'Open the list', sheetMore: 'Enlarge the list', sheetClose: 'Close the list', chart: 'Places in the sun over the day', nightText: '{t}, sun below the horizon',
    aboutTitle: 'How accurate is this?', language: 'Language', legend: 'Symbols on the map', chartHelp: 'The bars below the time show how many places on the visible map have sun. Grey bars: clouds expected.',
    method: 'Method', methodText: 'For five points on every terrace, the elevation model of the IGN gives the height of buildings and trees in each direction. Your device computes the position of the sun and compares: if the sun is higher than the obstacle, the point is in the sun. The weather is added separately and says whether the sun is likely to shine.',
    limits: 'Limits', limitsText: 'A permit does not prove that the terrace is set up today. The exact position of the terrace is estimated; without a permit it is only a guess. Awnings, parasols and new buildings are not known. Trees count as leafy from mid April to mid November. At the edge of a shadow, an error of 10 minutes is normal.',
    privacy: 'Privacy', privacyText: 'No cookies, no tracking. Your location stays on the device. Map and weather come from OpenFreeMap and Open-Meteo.',
    sources: 'Data and licences', area: 'Area', dataDate: 'Data as of {d}',
  },
};

export const LANGS = ['de', 'fr', 'en'];
let lang = 'en';
export const getLang = () => lang;
export const locale = () => ({ de: 'de-DE', fr: 'fr-FR', en: 'en-GB' })[lang];
export function setLang(l) { if (LANGS.includes(l)) lang = l; if (typeof document !== 'undefined') document.documentElement.lang = lang; }
export function detectLang(saved) {
  for (const l of [saved, ...(navigator.languages || [])]) {
    const s = String(l || '').slice(0, 2);
    if (LANGS.includes(s)) return s;
  }
  return 'en';
}

const fill = (s, v) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '') : s);
/** t('kinds.cafe'), t('until', {t: '15:40'}) */
export function t(key, vars) {
  let s = T[lang];
  for (const k of key.split('.')) s = s?.[k];
  return typeof s === 'string' ? fill(s, vars) : key;
}
/** Text for a number: [zero, one, many] */
export function tn(key, n, vars) {
  return fill(T[lang][key][Math.min(n, 2)], { n: num(n), ...vars });
}
const cache = new Map();
function f(kind, opts) {
  const k = lang + kind;
  if (!cache.has(k)) cache.set(k, kind[0] === 'n' ? new Intl.NumberFormat(locale(), opts) : new Intl.DateTimeFormat(locale(), { timeZone: 'UTC', ...opts }));
  return cache.get(k);
}
export const num = (n) => f('n', {}).format(n);
export const deg = (x) => `${f('n1', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(x)}°`;
export const temp = (x) => `${f('n', {}).format(Math.round(x) || 0)}\u00a0°C`;
export const dateShort = (d) => f('ds', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
export const dateLong = (d) => f('dl', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
export const duration = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? (m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`) : `${m} min`;
};
export const distance = (m) => (m < 995 ? `${Math.round(m / 10) * 10}\u00a0m` : `${f('n1', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(m / 1000)}\u00a0km`);
/** All languages must have the same keys (tests/js/i18n.test.js). */
export const ALL_TEXTS = T;
