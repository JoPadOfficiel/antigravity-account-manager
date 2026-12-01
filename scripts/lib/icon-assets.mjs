import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MASTER_ICON_PATH = path.resolve(__dirname, '../../assets/icon.png');

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgba(pngBuf) {
  if (pngBuf.length < 24 || pngBuf.readUInt32BE(0) !== 0x89504e47) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatChunks = [];

  while (offset < pngBuf.length) {
    const length = pngBuf.readUInt32BE(offset);
    const type = pngBuf.toString('ascii', offset + 4, offset + 8);
    const data = pngBuf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth} colorType=${colorType}`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const inRow = y * (1 + stride);
    const outRow = y * stride;
    const filter = raw[inRow];
    for (let x = 0; x < stride; x += 1) {
      const val = raw[inRow + 1 + x];
      const a = x >= bpp ? recon[outRow + x - bpp] : 0;
      const b = y > 0 ? recon[outRow - stride + x] : 0;
      const c = y > 0 && x >= bpp ? recon[outRow - stride + x - bpp] : 0;
      let res = val;
      if (filter === 1) res = (val + a) & 0xff;
      else if (filter === 2) res = (val + b) & 0xff;
      else if (filter === 3) res = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) res = (val + paethPredictor(a, b, c)) & 0xff;
      recon[outRow + x] = res;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  if (colorType === 6) {
    rgba.set(recon);
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function encodePngRgba(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, rowStart + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Downsample RGBA image using premultiplied-alpha area averaging for crisp multi-resolution icons.
 */
function resizeRgbaArea(srcRgba, srcW, srcH, dstSize) {
  if (srcW === dstSize && srcH === dstSize) {
    return srcRgba;
  }
  const dst = new Uint8ClampedArray(dstSize * dstSize * 4);
  const scaleX = srcW / dstSize;
  const scaleY = srcH / dstSize;

  for (let dy = 0; dy < dstSize; dy += 1) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.floor(sy1 - 1e-6));

    for (let dx = 0; dx < dstSize; dx += 1) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.floor(sx1 - 1e-6));

      let sumA = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let totalArea = 0;

      for (let sy = iy0; sy <= iy1; sy += 1) {
        const wy = Math.min(sy1, sy + 1) - Math.max(sy0, sy);
        if (wy <= 0) continue;
        for (let sx = ix0; sx <= ix1; sx += 1) {
          const wx = Math.min(sx1, sx + 1) - Math.max(sx0, sx);
          if (wx <= 0) continue;
          const weight = wx * wy;
          const idx = (sy * srcW + sx) * 4;
          const a = srcRgba[idx + 3] / 255;
          sumR += srcRgba[idx] * a * weight;
          sumG += srcRgba[idx + 1] * a * weight;
          sumB += srcRgba[idx + 2] * a * weight;
          sumA += a * weight;
          totalArea += weight;
        }
      }

      const outIdx = (dy * dstSize + dx) * 4;
      if (totalArea > 0 && sumA > 1e-6) {
        const outA = sumA / totalArea;
        dst[outIdx] = Math.max(0, Math.min(255, Math.round(sumR / sumA)));
        dst[outIdx + 1] = Math.max(0, Math.min(255, Math.round(sumG / sumA)));
        dst[outIdx + 2] = Math.max(0, Math.min(255, Math.round(sumB / sumA)));
        dst[outIdx + 3] = Math.max(0, Math.min(255, Math.round(outA * 255)));
      }
    }
  }
  return dst;
}

let cachedMaster = null;
function loadMasterIcon() {
  if (cachedMaster) return cachedMaster;
  if (!fs.existsSync(MASTER_ICON_PATH)) return null;
  const rawBuf = fs.readFileSync(MASTER_ICON_PATH);
  const decoded = decodePngRgba(rawBuf);
  cachedMaster = { rawBuf, ...decoded };
  return cachedMaster;
}

function renderProceduralFallbackPng(size = 1024) {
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
      if (alphaBg <= 0) continue;

      const t = (x + y) / (2 * size);
      let r = 13 + t * 20;
      let g = 24 + t * 44;
      let b = 46 + t * 68;

      const dLeft = sdSegment(nx, ny, 0, -size * 0.23, -size * 0.19, size * 0.20);
      const dRight = sdSegment(nx, ny, 0, -size * 0.23, size * 0.19, size * 0.20);
      const stroke = Math.min(dLeft, dRight) - size * 0.036;
      const glyphAlpha = Math.max(0, Math.min(1, 0.5 - stroke));

      if (glyphAlpha > 0) {
        r = r * (1 - glyphAlpha) + 241 * glyphAlpha;
        g = g * (1 - glyphAlpha) + 248 * glyphAlpha;
        b = b * (1 - glyphAlpha) + 255 * glyphAlpha;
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
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function renderAppIconPng(size = 1024) {
  const master = loadMasterIcon();
  if (!master) {
    return renderProceduralFallbackPng(size);
  }
  if (size === master.width && size === master.height) {
    return master.rawBuf;
  }
  const resized = resizeRgbaArea(master.rgba, master.width, master.height, size);
  return encodePngRgba(size, size, resized);
}

/**
 * Render a multi-resolution Windows `.ico` wrapping PNG frames (16/32/48/64/128/256 px).
 */
export function renderAppIconIco() {
  const sizes = [16, 32, 48, 64, 128, 256];
  const frames = sizes.map((size) => ({ size, png: renderAppIconPng(size) }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const dirEntries = [];
  let offset = 6 + frames.length * 16;

  for (const frame of frames) {
    const entry = Buffer.alloc(16);
    entry[0] = frame.size >= 256 ? 0 : frame.size;
    entry[1] = frame.size >= 256 ? 0 : frame.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(frame.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += frame.png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...frames.map((f) => f.png)]);
}
