// Worker of shadow-layer.js: fetches one height tile, decodes it bit-exactly and
// prepares what the GPU needs.
//
// The PNG is decoded here by hand and not by the browser's image decoder: image
// decoders may apply colour management or premultiply alpha, and one wrong bit in
// the high byte is an error of 25 m.
//
// in : {id, url, lod}
// out: {id, ok:true, v:Uint16Array(S*S), g:Uint8Array(S*S), c:Uint16Array((S/8)^2*2)}
//       extent: [x0,y0,x1,y1] of the pixels above ground as fractions of the tile, or null
//      {id, ok:false, missing:bool, error}
//   S = 512 >> lod. v = packed height (bit 15 = vegetation), g = height above ground * 2,
//   c = per 8x8 cell: max height of solids and ground, max height of everything (0.1 m).

const CELL = 8;

self.onmessage = async (e) => {
  const { id, url, lod } = e.data;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      self.postMessage({ id, ok: false, missing: res.status === 404 || res.status === 403, error: `HTTP ${res.status}` });
      return;
    }
    const { width, height, channels, data } = await decodePng(await res.arrayBuffer());
    if (width !== height) throw new Error(`tile is not square: ${width}x${height}`);
    const n = width * height;
    let v = new Uint16Array(n);
    let g = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += channels) {
      v[i] = (data[j] << 8) | data[j + 1];
      g[i] = data[j + 2];
    }
    const ext = extent(g, width);
    let size = width;
    for (let l = 0; l < lod; l++) {
      [v, g] = halve(v, g, size);
      size >>= 1;
    }
    const c = coarse(v, size);
    self.postMessage({ id, ok: true, size, v, g, c, extent: ext }, [v.buffer, g.buffer, c.buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, missing: false, error: String(err && err.message || err) });
  }
};

// The pipeline fills the part of a tile outside its raster with bare ground (g = 0). This box
// tells the layer where the data really ends.
function extent(g, size) {
  let x0 = size, y0 = size, x1 = 0, y1 = 0;
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i++) {
      if (!g[i]) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      y1 = y + 1;
    }
  }
  return x1 ? [x0 / size, y0 / size, x1 / size, y1 / size] : null;
}

// 2x2 -> 1: keep the second highest of the four samples (value, vegetation flag and
// height above ground stay together). A mean would invent heights at walls, the
// maximum would make every building one texel fatter.
function halve(v, g, size) {
  const s = size >> 1;
  const v2 = new Uint16Array(s * s);
  const g2 = new Uint8Array(s * s);
  for (let y = 0, k = 0; y < s; y++) {
    let i = y * 2 * size;
    for (let x = 0; x < s; x++, k++, i += 2) {
      let a = i, b = i + 1;
      if ((v[b] & 0x7fff) > (v[a] & 0x7fff)) { a = i + 1; b = i; }
      for (let q = 0, j = i + size; q < 2; q++, j++) {
        const h = v[j] & 0x7fff;
        if (h > (v[a] & 0x7fff)) { b = a; a = j; } else if (h > (v[b] & 0x7fff)) b = j;
      }
      v2[k] = v[b];
      g2[k] = g[b];
    }
  }
  return [v2, g2];
}

function coarse(v, size) {
  const s = size / CELL;
  const c = new Uint16Array(s * s * 2);
  for (let y = 0, i = 0; y < size; y++) {
    const row = (y >> 3) * s;
    for (let x = 0; x < size; x++, i++) {
      const k = (row + (x >> 3)) * 2;
      const h = v[i] & 0x7fff;
      if (h > c[k + 1]) c[k + 1] = h;
      if (v[i] < 0x8000 && h > c[k]) c[k] = h;
    }
  }
  return c;
}

// ---- PNG ---------------------------------------------------------------------------

async function decodePng(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8, width = 0, height = 0, channels = 0;
  const idat = [];
  while (pos < buf.byteLength) {
    const len = dv.getUint32(pos);
    const type = dv.getUint32(pos + 4);
    if (type === 0x49484452) { // IHDR
      width = dv.getUint32(pos + 8);
      height = dv.getUint32(pos + 12);
      const depth = dv.getUint8(pos + 16), color = dv.getUint8(pos + 17), interlace = dv.getUint8(pos + 20);
      channels = color === 2 ? 3 : color === 6 ? 4 : 0;
      if (depth !== 8 || !channels || interlace) throw new Error(`PNG type not supported (depth ${depth}, colour ${color})`);
    } else if (type === 0x49444154) { // IDAT
      idat.push(new Uint8Array(buf, pos + 8, len));
    } else if (type === 0x49454e44) break; // IEND
    pos += 12 + len;
  }
  const raw = new Uint8Array(await new Response(
    new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate')),
  ).arrayBuffer());
  return { width, height, channels, data: unfilter(raw, width * channels, height, channels) };
}

function unfilter(raw, stride, height, bpp) {
  const out = new Uint8Array(stride * height);
  let r = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[r++];
    const o = y * stride, up = o - stride;
    switch (filter) {
      case 0: out.set(raw.subarray(r, r + stride), o); break;
      case 1:
        for (let i = 0; i < stride; i++) out[o + i] = raw[r + i] + (i >= bpp ? out[o + i - bpp] : 0);
        break;
      case 2:
        for (let i = 0; i < stride; i++) out[o + i] = raw[r + i] + (y ? out[up + i] : 0);
        break;
      case 3:
        for (let i = 0; i < stride; i++) {
          out[o + i] = raw[r + i] + (((i >= bpp ? out[o + i - bpp] : 0) + (y ? out[up + i] : 0)) >> 1);
        }
        break;
      case 4:
        for (let i = 0; i < stride; i++) {
          const a = i >= bpp ? out[o + i - bpp] : 0;
          const b = y ? out[up + i] : 0;
          const c = i >= bpp && y ? out[up + i - bpp] : 0;
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          out[o + i] = raw[r + i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
        break;
      default: throw new Error(`PNG filter ${filter}`);
    }
    r += stride;
  }
  return out;
}
