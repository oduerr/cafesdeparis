// Basemap: OpenFreeMap vector tiles in our own style. Lit stone, blue shadows: the ground is warm and bright,
// so that the blue shadow layer and the yellow markers stand out. No key needed.
const C = { ground: '#f3ede0', road: '#fffdf8', path: '#e2d8c4', house: '#dccfb6', houseLine: '#c3b498', park: '#d3e0b4', water: '#a9cfe3', rail: '#cfc4ae', text: '#4a4335', metro: '#1d3c8f' };
const src = { source: 'omt' };
const byZoom = (...s) => ['interpolate', ['exponential', 1.5], ['zoom'], ...s];
const road = (id, classes, min, ...w) => ({
  id, type: 'line', ...src, 'source-layer': 'transportation', minzoom: min,
  filter: ['all', ['match', ['get', 'class'], classes, true, false], ['!=', ['get', 'brunnel'], 'tunnel']],
  layout: { 'line-cap': 'round', 'line-join': 'round' },
  paint: { 'line-color': C.road, 'line-width': byZoom(...w) },
});

/** The shadows are drawn just below this layer. */
export const SHADOWS_BEFORE = 'house';

/** Evening: 0 = day, 1 = the sun is down. The same curve as in shadow-layer.js (2° to 0°). */
export function setDusk(map, elevation, shadowLayerOn) {
  const x = Math.min(1, Math.max(0, elevation / 2)), f = 1 - x * x * (3 - 2 * x), key = `${f.toFixed(2)}${shadowLayerOn}`;
  if (key === setDusk.last) return;
  setDusk.last = key;
  const mix = [[0xdc, 44], [0xcf, 48], [0xb6, 118]].map(([a, b]) => Math.round(a + (b - a) * 0.5 * f));
  map.setPaintProperty('house', 'fill-color', `rgb(${mix})`);
  map.setPaintProperty('dusk', 'background-opacity', shadowLayerOn ? 0 : 0.4 * f);
}

export function basemapStyle() {
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      omt: { type: 'vector', url: 'https://tiles.openfreemap.org/planet', attribution: '<a href="https://openfreemap.org">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/">OpenMapTiles</a> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' },
    },
    layers: [
      { id: 'ground', type: 'background', paint: { 'background-color': C.ground } },
      { id: 'green', type: 'fill', ...src, 'source-layer': 'landcover', filter: ['match', ['get', 'class'], ['wood', 'grass'], true, false], paint: { 'fill-color': C.park } },
      { id: 'cemetery', type: 'fill', ...src, 'source-layer': 'landuse', filter: ['==', ['get', 'class'], 'cemetery'], paint: { 'fill-color': '#dbe3c2' } },
      { id: 'park', type: 'fill', ...src, 'source-layer': 'park', paint: { 'fill-color': C.park } },
      { id: 'water', type: 'fill', ...src, 'source-layer': 'water', filter: ['!=', ['get', 'brunnel'], 'tunnel'], paint: { 'fill-color': C.water } },
      { id: 'rail', type: 'line', ...src, 'source-layer': 'transportation', minzoom: 13, filter: ['all', ['==', ['get', 'class'], 'rail'], ['!=', ['get', 'brunnel'], 'tunnel']], paint: { 'line-color': C.rail, 'line-width': 1.2 } },
      { id: 'path', type: 'line', ...src, 'source-layer': 'transportation', minzoom: 15, filter: ['==', ['get', 'class'], 'path'], paint: { 'line-color': C.path, 'line-width': byZoom(15, 1, 19, 4), 'line-dasharray': [2, 1.5] } },
      road('road-small', ['minor', 'service', 'pedestrian'], 12, 12, 0.6, 14, 2.2, 16, 7, 19, 34),
      road('road-mid', ['tertiary', 'secondary'], 10, 11, 1, 14, 4.5, 16, 12, 19, 50),
      road('road-big', ['primary', 'trunk', 'motorway'], 8, 9, 1, 14, 6.5, 16, 17, 19, 66),
      // Dusk for the case that the shadow layer is off or missing (it has its own dusk)
      { id: 'dusk', type: 'background', paint: { 'background-color': '#2c3076', 'background-opacity': 0 } },
      // The shadow layer goes here, below the houses: what counts is the ground, and flat houses keep the map calm.
      // The opacity stays below 1: MapLibre draws opaque fills first, and then the shadows would lie on the roofs.
      { id: 'house', type: 'fill', ...src, 'source-layer': 'building', minzoom: 13, paint: { 'fill-color': C.house, 'fill-outline-color': C.houseLine, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0.45, 14.2, 0.99] } },
      { id: 'street-name', type: 'symbol', ...src, 'source-layer': 'transportation_name', minzoom: 14,
        layout: { 'symbol-placement': 'line', 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], 14, 10.5, 18, 14], 'symbol-spacing': 320 },
        paint: { 'text-color': C.text, 'text-halo-color': 'rgba(255,253,248,.92)', 'text-halo-width': 1.6 } },
      { id: 'park-name', type: 'symbol', ...src, 'source-layer': 'poi', minzoom: 14.5, filter: ['match', ['get', 'class'], ['park', 'cemetery'], true, false],
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Italic'], 'text-size': 11.5, 'text-max-width': 8 },
        paint: { 'text-color': '#3f5f2c', 'text-halo-color': 'rgba(255,253,248,.9)', 'text-halo-width': 1.5 } },
      { id: 'metro', type: 'symbol', ...src, 'source-layer': 'poi', minzoom: 13, filter: ['all', ['==', ['get', 'class'], 'railway'], ['==', ['get', 'subclass'], 'subway']],
        layout: { 'text-field': ['concat', 'Ⓜ ', ['get', 'name']], 'text-font': ['Noto Sans Bold'], 'text-size': 11.5, 'text-max-width': 9, 'text-padding': 8 },
        paint: { 'text-color': C.metro, 'text-halo-color': 'rgba(255,253,248,.95)', 'text-halo-width': 1.8 } },
      { id: 'quarter', type: 'symbol', ...src, 'source-layer': 'place', maxzoom: 14.5, filter: ['match', ['get', 'class'], ['neighbourhood', 'quarter', 'suburb', 'town', 'city'], true, false],
        layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'text-max-width': 8 },
        paint: { 'text-color': '#6a5f49', 'text-halo-color': 'rgba(255,253,248,.9)', 'text-halo-width': 1.6 } },
    ],
  };
}
