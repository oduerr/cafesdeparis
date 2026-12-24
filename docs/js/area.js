// The area with data: outline on the map and the test "is there any data here?".
// venues.json gives a box for each district. When a district has a `ring` ([[lon, lat], …]), that is used instead.

const inRing = (r, x, y) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++)
    if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  return c;
};
export const inArea = (areas, lon, lat) => !areas.length || areas.some((a) => (a.ring ? inRing(a.ring, lon, lat)
  : lon >= a.bbox[0] && lat >= a.bbox[1] && lon <= a.bbox[2] && lat <= a.bbox[3]));

/** Outline as GeoJSON: the outer `edge` of all districts from venues.json, else from the areas. Overlapping boxes become one shape: only the edges between inside and outside are drawn. */
export function outline(areas, edge) {
  if (edge?.length) return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: edge } };
  const lines = areas.filter((a) => a.ring).map((a) => a.ring);
  const boxes = areas.filter((a) => !a.ring && a.bbox).map((a) => a.bbox);
  const xs = [...new Set(boxes.flatMap((b) => [b[0], b[2]]))].sort((a, b) => a - b), ys = [...new Set(boxes.flatMap((b) => [b[1], b[3]]))].sort((a, b) => a - b);
  const inside = (i, j) => i >= 0 && j >= 0 && i < xs.length - 1 && j < ys.length - 1
    && boxes.some((b) => b[0] <= xs[i] && b[2] >= xs[i + 1] && b[1] <= ys[j] && b[3] >= ys[j + 1]);
  for (let i = 0; i < xs.length; i++) for (let j = 0; j < ys.length; j++) {
    if (j < ys.length - 1 && inside(i - 1, j) !== inside(i, j)) lines.push([[xs[i], ys[j]], [xs[i], ys[j + 1]]]);
    if (i < xs.length - 1 && inside(i, j - 1) !== inside(i, j)) lines.push([[xs[i], ys[j]], [xs[i + 1], ys[j]]]);
  }
  return { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } };
}
