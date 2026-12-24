// The five states as shapes (not only colours). Used in the list, in the legend and, as pictures, on the map.
const INK = '#14224d';
const rays = Array.from({ length: 16 }, (_, i) => {
  const r = i % 2 ? 7.6 : 11.2, a = (i * Math.PI) / 8;
  return `${(12 + r * Math.sin(a)).toFixed(2)},${(12 - r * Math.cos(a)).toFixed(2)}`;
}).join(' ');

export const STATE_NAMES = ['shade', 'partial', 'tree', 'sun', 'set', 'grey'];
export const GREY_SUN = 5; // free of shade, but clouds are expected
const shapes = {
  sun: `<polygon points="${rays}" fill="#ffc91f" stroke="${INK}" stroke-width="1.5" stroke-linejoin="round"/><circle cx="12" cy="12" r="3.6" fill="#fff3b8"/>`,
  grey: `<polygon points="${rays}" fill="#eef0f6" stroke="#5a678f" stroke-width="1.5" stroke-linejoin="round"/><path d="M8.6 15a2.3 2.3 0 0 1 0-4.6 3.6 3.6 0 0 1 6.8-.2A2.5 2.5 0 0 1 15.3 15z" fill="#8d9cc8"/>`,
  partial: `<circle cx="12" cy="12" r="8" fill="#6f83bd"/><path d="M12 4a8 8 0 0 0 0 16z" fill="#ffc91f"/><circle cx="12" cy="12" r="8" fill="none" stroke="${INK}" stroke-width="1.5"/><path d="M12 4v16" stroke="${INK}" stroke-width="1.5"/>`,
  tree: `<circle cx="12" cy="12" r="8" fill="#e6efb0" stroke="#1f5b42" stroke-width="1.5"/><path d="M8 15.5C7.6 10.5 11 8 16 8c.3 5-2.6 8.2-8 7.5zM8 15.5l4.5-4" fill="#2f7a57" stroke="#1f5b42" stroke-width="1" stroke-linecap="round"/>`,
  shade: '<circle cx="12" cy="12" r="6.5" fill="#5b6fae" stroke="#fff" stroke-width="1.8"/>',
  set: `<path d="M14.5 5.2a7.2 7.2 0 1 0 4.3 10.6 6 6 0 0 1-4.3-10.6z" fill="#dfe4f6" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>`,
};
export const stateSvg = (code) => `<svg class="st" viewBox="0 0 24 24" aria-hidden="true">${shapes[STATE_NAMES[code]]}</svg>`;

/** Adds the shapes to the map as pictures st0 … st5, and gives them back. */
export function addStateImages(map) {
  return Promise.all(STATE_NAMES.map((name, code) => new Promise((done) => {
    const img = new Image(72, 72);
    img.onload = () => { if (!map.hasImage(`st${code}`)) map.addImage(`st${code}`, img, { pixelRatio: 3 }); done(img); };
    img.onerror = () => done(null);
    img.src = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 24 24">${shapes[name]}</svg>`);
  })));
}

const line = (d) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICONS = {
  back: line('<path d="M15 5l-7 7 7 7"/>'),
  share: line('<path d="M12 15V4M8 7.5 12 3.5l4 4M5 12v7a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-7"/>'),
  cube: line('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  close: line('<path d="M6 6l12 12M18 6L6 18"/>'),
};
const cloud = '<path d="M7 18a4 4 0 0 1-.4-8A5.5 5.5 0 0 1 17.2 9.5 4.3 4.3 0 0 1 17 18z" fill="#fff"/>';
export const SKY = {
  night: `<svg class="sky" viewBox="0 0 24 24" aria-hidden="true">${shapes.set}</svg>`,
  clear: '<svg class="sky" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5" fill="#ffc91f"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2" stroke="#ffc91f" stroke-width="2" stroke-linecap="round"/></svg>',
  mixed: `<svg class="sky" viewBox="0 0 24 24" aria-hidden="true"><circle cx="16" cy="8" r="5" fill="#ffc91f"/>${cloud}</svg>`,
  cloudy: `<svg class="sky" viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="7" r="3.5" fill="#ffc91f"/>${cloud}</svg>`,
  overcast: `<svg class="sky" viewBox="0 0 24 24" aria-hidden="true">${cloud}</svg>`,
};
