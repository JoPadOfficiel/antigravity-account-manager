import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function renderAppIconPng(size = 1024) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const half = size / 2;
  const cornerRadius = size * 0.225;
  const boxHalf = size * 0.44;

  function sdRoundedBox(px, py, bx, by, r) {
    const dx = Math.abs(px) - bx + r;
    const dy = Math.abs(py) - by + r;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  }

  function sdSegment(px, py, ax, ay, bx, by) {
    const pax = px - ax;
    const pay = py - ay;
    const bax = bx - ax;
    const bay = by - ay;
    const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
    return Math.hypot(pax - bax * h, pay - bay * h);
  }

  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * (1 + size * 4);
    raw[rowOffset] = 0;
    const ny = y - half + 0.5;
    for (let x = 0; x < size; x += 1) {
      const nx = x - half + 0.5;
      const distBg = sdRoundedBox(nx, ny, boxHalf, boxHalf, cornerRadius);
      const alphaBg = Math.max(0, Math.min(1, 0.5 - distBg));
      if (alphaBg <= 0) {
        continue;
      }

      const t = (x + y) / (2 * size);
      let r = 13 + t * 20;
      let g = 24 + t * 44;
      let b = 46 + t * 68;

      const glowDist = Math.hypot(nx + size * 0.14, ny + size * 0.16) / (size * 0.55);
      const glow = Math.max(0, 1 - glowDist);
      r += glow * 26;
      g += glow * 88;
      b += glow * 135;

      const borderAlpha = Math.max(0, Math.min(1, 1 - Math.abs(distBg + 2) / 3)) * 0.25;
      r = r * (1 - borderAlpha) + 125 * borderAlpha;
      g = g * (1 - borderAlpha) + 211 * borderAlpha;
      b = b * (1 - borderAlpha) + 252 * borderAlpha;

      const ringDist = Math.abs(Math.hypot(nx, ny) - size * 0.27) - size * 0.022;
      const ringAlpha = Math.max(0, Math.min(1, 0.5 - ringDist)) * 0.35;
      r = r * (1 - ringAlpha) + 94 * ringAlpha;
      g = g * (1 - ringAlpha) + 234 * ringAlpha;
      b = b * (1 - ringAlpha) + 212 * ringAlpha;

      const dLeft = sdSegment(nx, ny, 0, -size * 0.23, -size * 0.19, size * 0.20);
      const dRight = sdSegment(nx, ny, 0, -size * 0.23, size * 0.19, size * 0.20);
      const dBar = sdSegment(nx, ny, -size * 0.11, size * 0.06, size * 0.11, size * 0.06);
      const stroke = Math.min(dLeft, dRight, dBar) - size * 0.036;
      const glyphAlpha = Math.max(0, Math.min(1, 0.5 - stroke));

      const dotDist = Math.hypot(nx - size * 0.20, ny + size * 0.20) - size * 0.052;
      const dotAlpha = Math.max(0, Math.min(1, 0.5 - dotDist));

      if (glyphAlpha > 0) {
        r = r * (1 - glyphAlpha) + 241 * glyphAlpha;
        g = g * (1 - glyphAlpha) + 248 * glyphAlpha;
        b = b * (1 - glyphAlpha) + 255 * glyphAlpha;
      }
      if (dotAlpha > 0) {
        r = r * (1 - dotAlpha) + 56 * dotAlpha;
        g = g * (1 - dotAlpha) + 189 * dotAlpha;
        b = b * (1 - dotAlpha) + 248 * dotAlpha;
      }

      const pxOffset = rowOffset + 1 + x * 4;
      raw[pxOffset] = Math.max(0, Math.min(255, Math.round(r)));
      raw[pxOffset + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[pxOffset + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[pxOffset + 3] = Math.max(0, Math.min(255, Math.round(alphaBg * 255)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Render a multi-resolution Windows `.ico` wrapping PNG frames (16/32/48/64/128/256 px).
 */
export function renderAppIconIco() {
  const sizes = [16, 32, 48, 64, 128, 256];
  const frames = sizes.map((size) => ({ size, png: renderAppIconPng(size) }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0; // palette count
    entry[3] = 0; // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}
