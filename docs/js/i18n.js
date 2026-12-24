// Texts in German, French and English. {x} is replaced by a value.
const T = {
  de: {
    title: 'Cafés de Paris in der Sonne', loading: 'Sonne und Schatten werden geladen …', loadMismatch: 'Die Daten wurden gerade erneuert. Bitte lade die Seite neu.', loadError: 'Die Daten konnten nicht geladen werden.', retry: 'Seite neu laden',
    mapError: 'Diese Karte braucht WebGL. Die Liste funktioniert trotzdem.',
    search: 'Café, Straße, Métro', clear: 'Suche leeren', locate: 'Mein Standort', shadows: 'Schatten auf der Karte', about: 'Info und Sprache', close: 'Schließen', back: 'Zurück zur Liste',
    now: 'Jetzt', today: 'Heute', tomorrow: 'Morgen', otherDay: 'Anderer Tag', pickDay: 'Tag wählen', time: 'Uhrzeit in Paris',
    kinds: { cafe: 'Café', bar: 'Bar', pub: 'Pub', restaurant: 'Restaurant', other: 'Andere', square: 'Platz', park: 'Park' },
    kindsMany: { cafe: 'Cafés', bar: 'Bars', restaurant: 'Restaurants', square: 'Plätze', park: 'Parks', other: 'Andere' },
    openNow: 'Geöffnet', longSun: 'Mind. 1 Std. Sonne', filters: 'Filter', reset: 'Filter zurücksetzen',
    nSun: ['Hier ist gerade kein Ort in der Sonne', 'Ein Ort in der Sonne', '{n} Orte in der Sonne'],
    nSunThen: ['Kein Ort in der Sonne', 'Ein Ort in der Sonne', '{n} Orte in der Sonne'],
    
    night: 'Die Sonne steht unter dem Horizont', nightSub: 'Sonnenaufgang {rise}, Untergang {set}', lowSun: 'Tiefe Wintersonne, lange Schatten',
    best: ['', '1 Ort um\u00a0{time}\u00a0Uhr', '{n} Orte um\u00a0{time}\u00a0Uhr'], bestTomorrow: ['', 'Morgen um {time} Uhr: 1 Ort', 'Morgen um {time} Uhr: {n} Orte'], noneAllDay: 'An diesem Tag kommt an keinen Ort hier Sonne.', widen: 'Alle Orte zeigen',
    offSeasonN: ['', 'einer nur April bis Oktober', '{n} nur April bis Oktober'],
    unknownN: ['', '1 Ort mit unbekannten Zeiten', '{n} Orte mit unbekannten Zeiten'], holidayN: ['', 'Feiertag: 1 Ort unsicher', 'Feiertag: {n} Orte unsicher'], hoursLoading: 'Öffnungszeiten werden gelesen …',
    nothing: 'Hier gibt es keinen passenden Ort.', more: 'Mehr zeigen',
    until: 'bis {t}', from: 'ab {t}', noSun: 'keine Sonne', treeRow: 'unter Bäumen', lightRow: 'Licht durch kahle Äste', partRow: 'teils sonnig', sunRest: 'noch {d}', sunFor: '{d}',
    heavy3d: '„Von oben“ war für dieses Gerät wohl zu viel. Hier ist der Blick vom Stuhl.', tooMuch: '„Von oben“ ist für dieses Gerät wohl zu viel.', tryAnyway: 'Trotzdem versuchen', open3d: '3D-Ansicht', close3d: '3D-Ansicht schließen', loading3d: '3D-Ansicht wird geladen …', fail3d: 'Die 3D-Ansicht lässt sich gerade nicht laden.', failTop: 'Von oben geht es hier gerade nicht. Noch einmal auf 3D tippen zeigt den Blick vom Stuhl.', perspective: 'Blickpunkt', fromTop: 'Von oben', fromChair: 'Vom Stuhl', fromHere: 'Von hier', hereName: 'Dein Standort', hereAcc: 'An deinem Standort, auf etwa {n} m genau', hereWait: 'Sonne an deinem Standort wird berechnet …', hereInside: 'Du bist wohl in einem Haus. Geh nach draußen und tippe noch einmal auf den Standort.', behindRoofs: 'Die Sonne bleibt heute hinter den Dächern', behindRoofsDay: 'Die Sonne bleibt an diesem Tag hinter den Dächern', east: 'Ost', south: 'Süd', west: 'West',
    states: { shade: 'Schatten', partial: 'Teilweise in der Sonne', tree: 'Baumschatten', light: 'Licht durch kahle Äste', sun: 'In der Sonne', set: 'Sonne untergegangen' },
    sunUntil: 'In der Sonne bis {t}', sunFrom: 'Schatten, Sonne ab {t}', sunFromPart: 'Teilweise in der Sonne, voll ab {t}', noMore: 'Heute keine Sonne mehr', noMoreDay: 'An diesem Tag keine Sonne mehr', gap: 'Kurz im Schatten, dann Sonne bis {t}', gapRow: 'kurz im Schatten', noneDay: 'An diesem Tag keine Sonne',
    dayBar: 'Sonne an diesem Tag', periods: 'Sonnig', noPeriods: 'Die Sonne erreicht diesen Ort an diesem Tag nicht.', points: ['Keiner der 5 Messpunkte liegt zu dieser Zeit in der Sonne.', 'Einer der 5 Messpunkte liegt zu dieser Zeit in der Sonne.', '{n} der 5 Messpunkte liegen zu dieser Zeit in der Sonne.'], ground: 'Fläche', groundPark: 'Wiese oder Platz im Park', unsure: 'Dieser Ort hat vielleicht geschlossen oder den Betreiber gewechselt.', unsureShort: 'vielleicht geschlossen', legendSun: 'Sonne', legendTree: 'Bäume', legendShade: 'Schatten',
    terrace: 'Terrasse', terraces: { open: 'Offene Terrasse', closed: 'Geschlossene Terrasse (verglast)', summer: 'Sommerterrasse (April bis Oktober)', counter: 'Terrasse am Straßenrand', parking: 'Terrasse auf Parkplätzen' }, offSeason: 'außerhalb der Saison', offShort: 'Terrasse nur April bis Okt.', nextDay: 'Sonne am nächsten Tag:',
    hours: 'Öffnungszeiten', openUntil: 'geöffnet bis {t}', closed: 'geschlossen', opensAt: 'öffnet um {t}', unknown: 'Zeiten unbekannt', holiday: 'Feiertag, Zeiten unsicher', guess: 'Lage der Terrasse geschätzt: Für diesen Ort gibt es keine Genehmigung in den Daten der Stadt, nur den Eintrag in OpenStreetMap.', alwaysOpen: 'immer zugänglich', address: 'Adresse',
    website: 'Website', route: 'Route', osm: 'OpenStreetMap', share: 'Teilen', copied: 'Link kopiert',
    weather: 'Wetter', sky: { clear: 'sonnig', night: 'klar', mixed: 'wechselhaft', cloudy: 'bewölkt', overcast: 'bedeckt' }, wxDetail: '{sky}, {t}. Etwa {n} von 60 Minuten Sonnenschein.', wxTrend: 'So weit voraus ist das nur ein Trend.',
    wxLoading: 'Das Wetter wird geladen …', wxNight: '{sky}, {t}.', wxNone: 'Für diesen Tag gibt es noch keine Vorhersage.', wxPast: 'Kein Wetter für die Vergangenheit.', wxFail: 'Das Wetter ist nicht erreichbar.', wxNoneShort: 'noch keine Vorhersage', wxFailShort: 'ohne Wetter', wxPastShort: '',
    butGrey: 'Wohl keine Sonne: {sky}', closedN: ['', '1 weiterer geschlossen', '{n} weitere geschlossen'], closedOnly: ['', 'Ein Ort in der Sonne ist geschlossen', '{n} Orte in der Sonne sind geschlossen'], allN: ['', 'Nur ein Ort auf dieser Karte', '{n} Orte auf dieser Karte'], bestNext: ['', 'Am nächsten Tag um {time} Uhr: 1 Ort', 'Am nächsten Tag um {time} Uhr: {n} Orte'], nearest: '{d}, bis {t}', noData: 'Hier gibt es noch keine Daten', noDataSub: 'Bisher nur im {a} Arrondissement', toArea: 'Zum Gebiet mit Daten', noneHere: 'Auf diesem Ausschnitt ist kein Ort', pickOne: 'Welcher Ort?', closerIn: 'Näher heranzoomen', shadowsShort: 'Schatten', streetN: ['', 'Straße, 1 Ort', 'Straße, {n} Orte'], clearUntil: 'Wohl bewölkt. Bei klarem Himmel Sonne bis {t}', clearFrom: 'Wohl bewölkt. Bei klarem Himmel Sonne ab {t}', greyRow: 'wohl bewölkt', greyState: 'Sonne nur bei klarem Himmel', closedLegend: 'Blasse Zeichen: zu dieser Zeit geschlossen.', openThrough: 'durchgehend geöffnet', ifClear: ['Auch bei klarem Himmel kein Ort in der Sonne', 'Bei klarem Himmel: 1 Ort in der Sonne', 'Bei klarem Himmel: {n} Orte in der Sonne'], sunFromTree: '{s}, Sonne ab {t}', treeOnly: 'Nur durch Bäume, etwa {p}', partOnly: 'Nur zum Teil, etwa {p}', nearestSoon: '{d}, {a} bis {t}', lastSun: 'Letzte Sonne: {t}', noneSure: 'Kein Lokal sicher geöffnet', holidayDay: 'Feiertag:', offLong: 'Außerhalb der Saison: Terrasse nur April bis Oktober', dayHours: 'an diesem Tag {h}', walk: '{m} zu Fuß', near: 'bei {p}', here: 'von dir', locDenied: 'Der Standort ist nicht freigegeben.', locFar: 'Du bist außerhalb des Gebiets.', places: { metro: 'Métro', quartier: 'Viertel', park: 'Park' },
    zoomIn: 'Schatten erscheinen, wenn du näher heranzoomst.', sheetOpen: 'Liste öffnen', sheetMore: 'Liste vergrößern', sheetClose: 'Liste schließen', chart: 'Orte in der Sonne über den Tag', nightText: '{t}, Sonne unter dem Horizont',
    aboutTitle: 'Wie genau ist das?', language: 'Sprache', legend: 'Zeichen auf der Karte', chartHelp: 'Die Balken unter der Uhrzeit zeigen, wie viele Orte im Kartenausschnitt Sonne haben. Geschlossene Orte zählen nicht. Graue Balken heißen: Wolken erwartet.',
    method: 'Methode', methodText: 'Für fünf Punkte jeder Terrasse ist aus dem Höhenmodell des IGN berechnet, wie hoch Häuser und Bäume in jeder Richtung stehen. Dein Gerät berechnet den Sonnenstand und vergleicht: Steht die Sonne höher als das Hindernis, ist der Punkt in der Sonne. Das Wetter kommt getrennt dazu und sagt, ob die Sonne wohl scheint.',
    limits: 'Grenzen', limitsText: 'Eine Genehmigung beweist nicht, dass die Terrasse heute aufgebaut ist. Die genaue Lage der Terrasse ist geschätzt, ohne Genehmigung sogar nur vermutet. Markisen, Sonnenschirme und neue Gebäude kennt die App nicht. Bäume gelten von Mitte April bis Mitte November als belaubt. Am Rand von Schatten sind 10 Minuten Abweichung normal. Die 3D-Ansicht zeigt die Höhen aus dem Laserscan des IGN, Fassaden sind vereinfacht.',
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
    
    night: 'Le soleil est sous l’horizon', nightSub: 'Lever {rise}, coucher {set}', lowSun: 'Soleil d’hiver bas, longues ombres',
    best: ['', '1 lieu à\u00a0{time}', '{n} lieux à\u00a0{time}'], bestTomorrow: ['', 'Demain à {time} : 1 lieu', 'Demain à {time} : {n} lieux'], noneAllDay: 'Ce jour-là, le soleil n’atteint aucun lieu ici.', widen: 'Voir tous les lieux',
    offSeasonN: ['', 'un seulement d’avril à octobre', '{n} seulement d’avril à octobre'],
    unknownN: ['', '1 lieu aux horaires inconnus', '{n} lieux aux horaires inconnus'], holidayN: ['', 'Jour férié : 1 lieu incertain', 'Jour férié : {n} lieux incertains'], hoursLoading: 'Lecture des horaires…',
    nothing: 'Aucun lieu ne correspond ici.', more: 'Afficher plus',
    until: 'jusqu’à {t}', from: 'dès {t}', noSun: 'pas de soleil', treeRow: 'sous les arbres', lightRow: 'lumière entre les branches nues', partRow: 'en partie', sunRest: 'encore {d}', sunFor: 'pendant {d}',
    heavy3d: 'La vue d’en haut était sans doute trop lourde pour cet appareil. Voici la vue depuis la chaise.', tooMuch: 'La vue d’en haut est sans doute trop lourde pour cet appareil.', tryAnyway: 'Essayer quand même', open3d: 'Vue 3D', close3d: 'Fermer la vue 3D', loading3d: 'Chargement de la vue 3D…', fail3d: 'La vue 3D ne se charge pas pour le moment.', failTop: 'La vue d’en haut ne marche pas ici pour le moment. Touchez encore 3D pour voir depuis la chaise.', perspective: 'Point de vue', fromTop: 'D’en haut', fromChair: 'De la chaise', fromHere: 'D’ici', hereName: 'Votre position', hereAcc: 'À votre position, à {n} m près environ', hereWait: 'Calcul du soleil à votre position…', hereInside: 'Vous êtes sans doute dans un bâtiment. Sortez et touchez encore votre position.', behindRoofs: 'Le soleil reste derrière les toits aujourd’hui', behindRoofsDay: 'Le soleil reste derrière les toits ce jour-là', east: 'Est', south: 'Sud', west: 'Ouest',
    states: { shade: 'À l’ombre', partial: 'En partie au soleil', tree: 'À l’ombre des arbres', light: 'Lumière à travers les branches nues', sun: 'Au soleil', set: 'Soleil couché' },
    sunUntil: 'Au soleil jusqu’à {t}', sunFrom: 'À l’ombre, soleil dès {t}', sunFromPart: 'En partie au soleil, plein soleil dès {t}', noMore: 'Plus de soleil aujourd’hui', noMoreDay: 'Plus de soleil ce jour-là', gap: 'Brièvement à l’ombre, puis soleil jusqu’à {t}', gapRow: 'ombre passagère', noneDay: 'Pas de soleil ce jour-là',
    dayBar: 'Le soleil ce jour-là', periods: 'Au soleil', noPeriods: 'Le soleil n’atteint pas ce lieu ce jour-là.', points: ['Aucun des 5 points de mesure n’est au soleil à cette heure.', '1 des 5 points de mesure est au soleil à cette heure.', '{n} des 5 points de mesure sont au soleil à cette heure.'], ground: 'Sol', groundPark: 'Pelouse ou place dans le parc', unsure: 'Ce lieu a peut-être fermé ou changé de propriétaire.', unsureShort: 'peut-être fermé', legendSun: 'soleil', legendTree: 'arbres', legendShade: 'ombre',
    terrace: 'Terrasse', terraces: { open: 'Terrasse ouverte', closed: 'Terrasse fermée (vitrée)', summer: 'Terrasse estivale (avril à octobre)', counter: 'Contre-terrasse', parking: 'Terrasse sur stationnement' }, offSeason: 'hors saison', offShort: 'terrasse d’avril à oct.', nextDay: 'Le soleil du lendemain :',
    hours: 'Horaires', openUntil: 'ouvert jusqu’à {t}', closed: 'fermé', opensAt: 'ouvre à {t}', unknown: 'horaires inconnus', holiday: 'jour férié, horaires incertains', guess: 'Position de la terrasse estimée : ce lieu vient d’OpenStreetMap seul, sans autorisation dans les données de la Ville.', alwaysOpen: 'toujours accessible', address: 'Adresse',
    website: 'Site web', route: 'Itinéraire', osm: 'OpenStreetMap', share: 'Partager', copied: 'Lien copié',
    weather: 'Météo', sky: { clear: 'ensoleillé', night: 'dégagé', mixed: 'variable', cloudy: 'nuageux', overcast: 'couvert' }, wxDetail: '{sky}, {t}. Environ {n} minutes de soleil sur 60.', wxTrend: 'À cette échéance, ce n’est qu’une tendance.',
    wxLoading: 'Chargement de la météo…', wxNight: '{sky}, {t}.', wxNone: 'Pas encore de prévision pour ce jour.', wxPast: 'Pas de météo pour le passé.', wxFail: 'La météo est indisponible.', wxNoneShort: 'pas encore de prévision', wxFailShort: 'sans météo', wxPastShort: '',
    butGrey: 'Pas de soleil prévu : {sky}', closedN: ['', '1 autre fermé', '{n} autres fermés'], closedOnly: ['', 'Un lieu au soleil est fermé', '{n} lieux au soleil sont fermés'], allN: ['', 'Un seul lieu sur la carte', 'Sur les {n} lieux de la carte'], bestNext: ['', 'Le lendemain à {time} : 1 lieu', 'Le lendemain à {time} : {n} lieux'], nearest: 'à {d}, jusqu’à {t}', noData: 'Pas encore de données ici', noDataSub: 'Pour l’instant : {a} arrondissements', toArea: 'Voir la zone couverte', noneHere: 'Aucun lieu sur cette partie de la carte', pickOne: 'Quel lieu ?', closerIn: 'Zoomer', shadowsShort: 'Ombres', streetN: ['', 'Rue, 1 lieu', 'Rue, {n} lieux'], clearUntil: 'Sans doute nuageux. Par ciel clair, soleil jusqu’à {t}', clearFrom: 'Sans doute nuageux. Par ciel clair, soleil dès {t}', greyRow: 'plutôt nuageux', greyState: 'Au soleil seulement par ciel clair', closedLegend: 'Symboles pâles : fermé à cette heure.', openThrough: 'ouvert sans interruption', ifClear: ['Même par ciel clair, aucun lieu au soleil', 'Par ciel clair : 1 lieu au soleil', 'Par ciel clair : {n} lieux au soleil'], sunFromTree: '{s}, soleil dès {t}', treeOnly: 'Seulement à travers les arbres, vers {p}', partOnly: 'Seulement en partie, vers {p}', nearestSoon: 'à {d}, de {a} à {t}', lastSun: 'Dernier soleil : {t}', noneSure: 'Aucun établissement ouvert à coup sûr', holidayDay: 'Jour férié :', offLong: 'Hors saison : terrasse d’avril à octobre seulement', dayHours: 'ce jour-là {h}', walk: '{m} à pied', near: 'près de {p}', here: 'de vous', locDenied: 'La position n’est pas autorisée.', locFar: 'Vous êtes hors de la zone couverte.', places: { metro: 'Métro', quartier: 'Quartier', park: 'Parc' },
    zoomIn: 'Zoomez pour voir les ombres.', sheetOpen: 'Ouvrir la liste', sheetMore: 'Agrandir la liste', sheetClose: 'Fermer la liste', chart: 'Lieux au soleil au fil du jour', nightText: '{t}, soleil sous l’horizon',
    aboutTitle: 'Est-ce précis ?', language: 'Langue', legend: 'Symboles de la carte', chartHelp: 'Les barres sous l’heure montrent combien de lieux de la carte affichée sont au soleil. Les lieux fermés ne comptent pas. Barres grises : nuages prévus.',
    method: 'Méthode', methodText: 'Pour cinq points de chaque terrasse, le modèle d’altitude de l’IGN donne la hauteur des bâtiments et des arbres dans chaque direction. Votre appareil calcule la position du soleil et compare : si le soleil est plus haut que l’obstacle, le point est au soleil. La météo s’ajoute à part et dit si le soleil a des chances de briller.',
    limits: 'Limites', limitsText: 'Une autorisation ne prouve pas que la terrasse est installée aujourd’hui. La position exacte de la terrasse est estimée ; sans autorisation, elle est seulement supposée. Stores, parasols et bâtiments récents ne sont pas connus. Les arbres sont considérés comme feuillés de la mi-avril à la mi-novembre. Au bord d’une ombre, un écart de 10 minutes est normal. La vue 3D montre les hauteurs du relevé laser de l’IGN ; les façades sont simplifiées.',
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
    
    night: 'The sun is below the horizon', nightSub: 'Sunrise {rise}, sunset {set}', lowSun: 'Low winter sun, long shadows',
    best: ['', '1 place at\u00a0{time}', '{n} places at\u00a0{time}'], bestTomorrow: ['', 'Tomorrow at {time}: 1 place', 'Tomorrow at {time}: {n} places'], noneAllDay: 'No place here gets any sun on this day.', widen: 'Show all places',
    offSeasonN: ['', 'one from April to October only', '{n} from April to October only'],
    unknownN: ['', '1 place with unknown hours', '{n} places with unknown hours'], holidayN: ['', 'Public holiday: 1 place uncertain', 'Public holiday: {n} places uncertain'], hoursLoading: 'Reading opening hours…',
    nothing: 'No matching place here.', more: 'Show more',
    until: 'until {t}', from: 'from {t}', noSun: 'no sun', treeRow: 'under trees', lightRow: 'light through bare branches', partRow: 'partly sunny', sunRest: '{d} left', sunFor: 'for {d}',
    heavy3d: 'The view from above was probably too much for this device. Here is the view from the chair.', tooMuch: 'The view from above is probably too much for this device.', tryAnyway: 'Try anyway', open3d: '3D view', close3d: 'Close the 3D view', loading3d: 'Loading the 3D view…', fail3d: 'The 3D view cannot be loaded right now.', failTop: 'The view from above does not work here right now. Tap 3D again to look from the chair.', perspective: 'Point of view', fromTop: 'From above', fromChair: 'From the chair', fromHere: 'From here', hereName: 'Your location', hereAcc: 'At your location, to within about {n} m', hereWait: 'Computing the sun at your location…', hereInside: 'You are probably inside a building. Go outside and tap your location again.', behindRoofs: 'The sun stays behind the roofs today', behindRoofsDay: 'The sun stays behind the roofs on this day', east: 'East', south: 'South', west: 'West',
    states: { shade: 'In the shade', partial: 'Partly in the sun', tree: 'Shaded by trees', light: 'Light through bare branches', sun: 'In the sun', set: 'The sun has set' },
    sunUntil: 'In the sun until {t}', sunFrom: 'In the shade, sun from {t}', sunFromPart: 'Partly in the sun, full sun from {t}', noMore: 'No more sun today', noMoreDay: 'No more sun on this day', gap: 'Briefly in the shade, then sun until {t}', gapRow: 'brief shade', noneDay: 'No sun on this day',
    dayBar: 'Sun on this day', periods: 'Sunny', noPeriods: 'The sun does not reach this place on this day.', points: ['None of the 5 sample points is in the sun at this time.', 'One of the 5 sample points is in the sun at this time.', '{n} of the 5 sample points are in the sun at this time.'], ground: 'Ground', groundPark: 'Lawn or open space in the park', unsure: 'This place may have closed or changed hands.', unsureShort: 'may have closed', legendSun: 'sun', legendTree: 'trees', legendShade: 'shade',
    terrace: 'Terrace', terraces: { open: 'Open terrace', closed: 'Enclosed terrace (glazed)', summer: 'Summer terrace (April to October)', counter: 'Kerbside terrace', parking: 'Terrace on parking bays' }, offSeason: 'out of season', offShort: 'terrace April to Oct. only', nextDay: 'Sun on the next day:',
    hours: 'Opening hours', openUntil: 'open until {t}', closed: 'closed', opensAt: 'opens at {t}', unknown: 'hours unknown', holiday: 'public holiday, hours uncertain', guess: 'Terrace position is a guess: this place comes from OpenStreetMap only, with no permit in the city’s data.', alwaysOpen: 'always accessible', address: 'Address',
    website: 'Website', route: 'Directions', osm: 'OpenStreetMap', share: 'Share', copied: 'Link copied',
    weather: 'Weather', sky: { clear: 'sunny', night: 'clear', mixed: 'changeable', cloudy: 'cloudy', overcast: 'overcast' }, wxDetail: '{sky}, {t}. About {n} of 60 minutes of sunshine.', wxTrend: 'This far ahead it is only a trend.',
    wxLoading: 'Loading the weather…', wxNight: '{sky}, {t}.', wxNone: 'There is no forecast for this day yet.', wxPast: 'No weather for the past.', wxFail: 'The weather service is not available.', wxNoneShort: 'no forecast yet', wxFailShort: 'no weather', wxPastShort: '',
    butGrey: 'Probably no sun: {sky}', closedN: ['', '1 more is closed', '{n} more are closed'], closedOnly: ['', 'One place in the sun is closed', '{n} places in the sun are closed'], allN: ['', 'Only one place on this map', '{n} places on this map'], bestNext: ['', 'Next day at {time}: 1 place', 'Next day at {time}: {n} places'], nearest: '{d}, until {t}', noData: 'No data here yet', noDataSub: 'So far only in the {a} arrondissement', toArea: 'Go to the covered area', noneHere: 'No place on this part of the map', pickOne: 'Which place?', closerIn: 'Zoom in', shadowsShort: 'Shadows', streetN: ['', 'Street, 1 place', 'Street, {n} places'], clearUntil: 'Probably cloudy. With a clear sky, sun until {t}', clearFrom: 'Probably cloudy. With a clear sky, sun from {t}', greyRow: 'likely cloudy', greyState: 'In the sun only with a clear sky', closedLegend: 'Pale symbols: closed at this time.', openThrough: 'open around the clock', ifClear: ['Even with a clear sky, no place in the sun', 'With a clear sky: 1 place in the sun', 'With a clear sky: {n} places in the sun'], sunFromTree: '{s}, sun from {t}', treeOnly: 'Only through trees, about {p}', partOnly: 'Only in part, about {p}', nearestSoon: '{d}, {a} to {t}', lastSun: 'Last sun: {t}', noneSure: 'No venue is certainly open', holidayDay: 'Public holiday:', offLong: 'Out of season: terrace from April to October only', dayHours: 'on this day {h}', walk: '{m} on foot', near: 'near {p}', here: 'from you', locDenied: 'Location access is not allowed.', locFar: 'You are outside the covered area.', places: { metro: 'Metro', quartier: 'Quarter', park: 'Park' },
    zoomIn: 'Zoom in to see the shadows.', sheetOpen: 'Open the list', sheetMore: 'Enlarge the list', sheetClose: 'Close the list', chart: 'Places in the sun over the day', nightText: '{t}, sun below the horizon',
    aboutTitle: 'How accurate is this?', language: 'Language', legend: 'Symbols on the map', chartHelp: 'The bars below the time show how many places on the visible map have sun. Closed places do not count. Grey bars: clouds expected.',
    method: 'Method', methodText: 'For five points on every terrace, the elevation model of the IGN gives the height of buildings and trees in each direction. Your device computes the position of the sun and compares: if the sun is higher than the obstacle, the point is in the sun. The weather is added separately and says whether the sun is likely to shine.',
    limits: 'Limits', limitsText: 'A permit does not prove that the terrace is set up today. The exact position of the terrace is estimated; without a permit it is only a guess. Awnings, parasols and new buildings are not known. Trees count as leafy from mid April to mid November. At the edge of a shadow, an error of 10 minutes is normal. The 3D view shows the heights from the IGN laser scan; façades are simplified.',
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
export const temp = (x) => `${f('n', {}).format(Math.round(x) || 0)}\u00a0°C`;
export const dateShort = (d) => f('ds', { weekday: 'short', day: 'numeric', month: 'short' }).format(d);
export const dateLong = (d) => f('dl', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
/** Time of day in a text: 13:10, in French 13 h 10. */
export const clock = (min) => {
  const m = Math.round(min), h = Math.floor(m / 60), mm = String(m % 60).padStart(2, '0');
  if (lang === 'fr') return `${h}\u00a0h${m % 60 ? `\u00a0${mm}` : ''}`;
  return `${String(h).padStart(2, '0')}:${mm}`;
};
export const duration = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60), N = '\u00a0';
  if (lang === 'de') return [h && `${h}${N}Std.`, (m || !h) && `${m}${N}Min.`].filter(Boolean).join(N);
  if (lang === 'fr') return h ? `${h}${N}h${m ? `${N}${String(m).padStart(2, '0')}` : ''}` : `${m}${N}min`;
  return [h && `${h}${N}h`, (m || !h) && `${m}${N}min`].filter(Boolean).join(N);
};
/** Names of the districts as in venues.json ("11e") → "11. und 20." / "11e et 20e" / "11th and 20th" */
export const districts = (names) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(names.map((x) => {
  const n = parseInt(x, 10);
  if (!n) return x;
  return lang === 'de' ? `${n}.` : lang === 'fr' ? (n === 1 ? '1er' : `${n}e`) : `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}));
export const distance = (m) => (m < 995 ? `${Math.round(m / 10) * 10}\u00a0m` : `${f('n1', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(m / 1000)}\u00a0km`);
/** All languages must have the same keys (tests/js/i18n.test.js). */
export const ALL_TEXTS = T;
