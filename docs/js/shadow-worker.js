// Worker of shadow-layer.js: fetches one height tile, decodes it bit-exactly and
// prepares what the GPU needs.
//
// The PNG is decoded here by hand and not by the browser's image decoder: image
// decoders may apply colour management or premultiply alpha, and one wrong bit in
// the high byte is an error of 25 m. It also works in fixed buffers: a decoder that
// makes 2 MB of garbage per tile lets the memory of WebKit grow by hundreds of MB.
//
// in : {id, url, buffer?}            buffer = one that the layer has finished with
// out: {id, ok:true, buffer, extent} buffer: see LAYOUT
//      {id, ok:false, missing:bool, error, buffer?}

const S = 512;
// LAYOUT of the result, shared with shadow-layer.js:
const HEIGHT = S * S;                  // Uint16 packed height, bit 15 = vegetation
const GROUND = (S / 4) ** 2;           // Uint16 terrain height, one per 4x4 pixels, 0.1 m
const COARSE = (S / 8) ** 2 * 2;       // Uint16 per 8x8 pixels: max of solids and ground, max of everything
const BYTES = (HEIGHT + GROUND + COARSE) * 2;

const raw = new Uint8Array((S * 4 + 1) * S);   // inflated rows, also the place where the filters are undone

self.onmessage = async (e) => {
  const { id, url } = e.data;
  let buffer = e.data.buffer || null;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      self.postMessage({ id, ok: false, missing: res.status === 404 || res.status === 403, error: `HTTP ${res.status}`, buffer }, buffer ? [buffer] : []);
      return;
    }
    const channels = decodePng(new Uint8Array(await res.arrayBuffer()));
    if (!buffer) buffer = new ArrayBuffer(BYTES);
    const extent = arrange(buffer, channels);
    self.postMessage({ id, ok: true, buffer, extent }, [buffer]);
  } catch (err) {
    self.postMessage({ id, ok: false, missing: false, error: String(err && err.message || err) });
  }
};

/** Fills the buffer. Returns the box of the pixels above ground as fractions of the tile, or null:
 *  the pipeline fills the part of a tile outside its raster with bare ground, so this box tells the
 *  layer where the data really ends. */
function arrange(buffer, channels) {
  const v = new Uint16Array(buffer, 0, HEIGHT);
  const ground = new Uint16Array(buffer, HEIGHT * 2, GROUND);
  const coarse = new Uint16Array(buffer, (HEIGHT + GROUND) * 2, COARSE);
  coarse.fill(0);
  // Terrain below a cell of 4x4 pixels: mean of the pixels that are no roof (the height above
  // ground of a roof is only rough, see pipeline/tiles.py); all of them if there are only roofs.
  const sum = new Int32Array(S / 4), count = new Int32Array(S / 4), roofs = new Int32Array(S / 4);
  let x0 = S, y0 = S, x1 = 0, y1 = 0;
  for (let y = 0, i = 0, j = 0; y < S; y++) {
    const row = (y >> 3) * (S / 8);
    j++;                                       // the filter byte
    for (let x = 0; x < S; x++, i++, j += channels) {
      const w = (raw[j] << 8) | raw[j + 1], above = raw[j + 2], h = w & 0x7fff;
      v[i] = w;
      if (w < 0x8000 && above >= 4) roofs[x >> 2] += h - above * 5;   // above is in 0.5 m, h in 0.1 m
      else { sum[x >> 2] += h - above * 5; count[x >> 2]++; }
      const k = (row + (x >> 3)) * 2;
      if (h > coarse[k + 1]) coarse[k + 1] = h;
      if (w < 0x8000 && h > coarse[k]) coarse[k] = h;
      if (above) {
        if (x < x0) x0 = x;
        if (x >= x1) x1 = x + 1;
        if (y < y0) y0 = y;
        y1 = y + 1;
      }
    }
    if ((y & 3) === 3) {
      const r = (y >> 2) * (S / 4);
      for (let x = 0; x < S / 4; x++) {
        ground[r + x] = Math.max(0, Math.round(count[x] ? sum[x] / count[x] : roofs[x] / 16));
        sum[x] = count[x] = roofs[x] = 0;
      }
    }
  }
  return x1 ? [x0 / S, y0 / S, x1 / S, y1 / S] : null;
}

// ---- PNG ---------------------------------------------------------------------------

/** Decodes into `raw` (each row starts with one byte that has no meaning any more). Returns the channels. */
function decodePng(png) {
  const u32 = (p) => ((png[p] << 24) | (png[p + 1] << 16) | (png[p + 2] << 8) | png[p + 3]) >>> 0;
  if (u32(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8, channels = 0, from = 0, end = 0;
  while (pos + 12 <= png.length) {
    const len = u32(pos), type = u32(pos + 4), data = pos + 8;
    if (type === 0x49484452) {                 // IHDR
      const depth = png[data + 8], color = png[data + 9];
      if (u32(data) !== S || u32(data + 4) !== S) throw new Error(`tile is not ${S} x ${S}`);
      channels = color === 2 ? 3 : color === 6 ? 4 : 0;
      if (depth !== 8 || !channels || png[data + 12]) throw new Error(`PNG type not supported (depth ${depth}, colour ${color})`);
    } else if (type === 0x49444154) {          // IDAT: move the parts together
      if (!from) { from = data; end = data + len; } else { png.copyWithin(end, data, data + len); end += len; }
    } else if (type === 0x49454e44) break;     // IEND
    pos = data + len + 4;
  }
  const stride = S * channels + 1;
  const n = inflate(png, from + 2, end, raw, stride * S);
  if (n !== stride * S) throw new Error('PNG data incomplete');
  for (let y = 0; y < S; y++) unfilter(raw[y * stride], y * stride + 1, stride - 1, y ? stride : 0, channels);
  return channels;
}

function unfilter(filter, o, len, stride, bpp) {
  const d = raw, end = o + len;
  if (filter === 1 || (filter === 4 && !stride)) {
    for (let i = o + bpp; i < end; i++) d[i] += d[i - bpp];
  } else if (filter === 2) {
    if (stride) for (let i = o; i < end; i++) d[i] += d[i - stride];
  } else if (filter === 3) {
    for (let i = o; i < end; i++) d[i] += ((i >= o + bpp ? d[i - bpp] : 0) + (stride ? d[i - stride] : 0)) >> 1;
  } else if (filter === 4) {
    for (let i = o; i < o + bpp; i++) d[i] += d[i - stride];
    for (let i = o + bpp; i < end; i++) {
      const a = d[i - bpp], b = d[i - stride], c = d[i - stride - bpp], p = a + b - c;
      const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      d[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
  } else if (filter) throw new Error(`PNG filter ${filter}`);
}

// ---- inflate (RFC 1951) ------------------------------------------------------------

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const litTable = new Uint16Array(1 << 15), distTable = new Uint16Array(1 << 15), codeTable = new Uint16Array(1 << 7);
const lengths = new Uint8Array(320);

/** Fills a table: next bits of the stream -> symbol << 4 | code length. Returns the longest length. */
function huffman(table, lens, from, n) {
  const count = new Uint16Array(16), next = new Uint16Array(16);
  let max = 0;
  for (let i = 0; i < n; i++) { const l = lens[from + i]; if (l) { count[l]++; if (l > max) max = l; } }
  for (let l = 1, code = 0; l < 16; l++) { code = (code + count[l - 1]) << 1; next[l] = code; }
  const size = 1 << max;
  table.fill(0, 0, size);
  for (let i = 0; i < n; i++) {
    const l = lens[from + i];
    if (!l) continue;
    let code = next[l]++, rev = 0;
    for (let b = 0; b < l; b++) { rev = (rev << 1) | (code & 1); code >>= 1; }
    for (let k = rev; k < size; k += 1 << l) table[k] = (i << 4) | l;
  }
  return max;
}

function inflate(src, pos, end, out, limit) {
  let bits = 0, n = 0, o = 0, last = 0;       // n = number of valid bits in `bits`
  const need = (k) => { while (n < k) { bits |= (pos < end ? src[pos] : 0) << n; pos++; n += 8; } };
  const take = (k) => { need(k); const v = bits & ((1 << k) - 1); bits >>>= k; n -= k; return v; };
  while (!last) {
    if (pos > end + 8) throw new Error('PNG data cut off');
    last = take(1);
    const type = take(2);
    if (type === 0) {
      take(n & 7);
      const len = take(16); take(16);
      pos -= n >> 3;                           // give back the bytes that were read ahead
      bits = n = 0;
      if (o + len > limit || pos + len > end) throw new Error('bad stored block');
      out.set(src.subarray(pos, pos + len), o);
      pos += len;
      o += len;
      continue;
    }
    if (type === 3) throw new Error('bad deflate block');
    let litMax, distMax;
    if (type === 1) {
      lengths.fill(8, 0, 144); lengths.fill(9, 144, 256); lengths.fill(7, 256, 280); lengths.fill(8, 280, 288);
      litMax = huffman(litTable, lengths, 0, 288);
      lengths.fill(5, 0, 30);
      distMax = huffman(distTable, lengths, 0, 30);
    } else {
      const nl = take(5) + 257, nd = take(5) + 1, nc = take(4) + 4;
      lengths.fill(0, 0, 19);
      for (let i = 0; i < nc; i++) lengths[ORDER[i]] = take(3);
      const cm = huffman(codeTable, lengths, 0, 19);
      for (let i = 0; i < nl + nd;) {
        need(cm);
        const e = codeTable[bits & ((1 << cm) - 1)], sym = e >> 4;
        take(e & 15);
        if (sym < 16) lengths[i++] = sym;
        else {
          const v = sym === 16 ? lengths[i - 1] : 0;
          for (let r = sym === 16 ? 3 + take(2) : sym === 17 ? 3 + take(3) : 11 + take(7); r > 0 && i < 320; r--) lengths[i++] = v;
        }
      }
      litMax = huffman(litTable, lengths, 0, nl);
      distMax = huffman(distTable, lengths, nl, nd);
    }
    const litMask = (1 << litMax) - 1, distMask = (1 << distMax) - 1;
    for (;;) {
      while (n < 16) { bits |= (pos < end ? src[pos] : 0) << n; pos++; n += 8; }
      const e = litTable[bits & litMask], l = e & 15;
      if (!l || pos > end + 8) throw new Error('bad deflate code');
      bits >>>= l; n -= l;
      const sym = e >> 4;
      if (sym < 256) {
        if (o >= limit) throw new Error('PNG data too long');
        out[o++] = sym;
        continue;
      }
      if (sym === 256) break;
      const len = LEN_BASE[sym - 257] + take(LEN_EXTRA[sym - 257]);
      need(distMax);
      const d = distTable[bits & distMask];
      bits >>>= d & 15; n -= d & 15;
      const ds = d >> 4;
      const dist = DIST_BASE[ds] + take(ds < 4 ? 0 : (ds >> 1) - 1);
      if (dist > o || o + len > limit) throw new Error('bad deflate distance');
      for (let k = 0; k < len; k++, o++) out[o] = out[o - dist];
    }
  }
  return o;
}
