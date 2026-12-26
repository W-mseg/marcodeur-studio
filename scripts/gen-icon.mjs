import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const size = 512;
const raw = Buffer.alloc((size * 4 + 1) * size);

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function insideRoundedRect(x, y, rx, ry, rw, rh, r) {
  const dx = Math.max(rx + r - x, 0, x - (rx + rw - r));
  const dy = Math.max(ry + r - y, 0, y - (ry + rh - r));
  return dx * dx + dy * dy <= r * r;
}

function distToSegment(px, py, x1, y1, x2, y2) {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const wx = px - x1;
  const wy = py - y1;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - x1, py - y1);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - x2, py - y2);
  const b = c1 / c2;
  const bx = x1 + b * vx;
  const by = y1 + b * vy;
  return Math.hypot(px - bx, py - by);
}

for (let y = 0; y < size; y++) {
  const rowStart = y * (size * 4 + 1);
  raw[rowStart] = 0; // filter none
  for (let x = 0; x < size; x++) {
    const idx = rowStart + 1 + x * 4;
    if (!insideRoundedRect(x, y, 24, 24, 464, 464, 108)) {
      raw[idx] = 0;
      raw[idx + 1] = 0;
      raw[idx + 2] = 0;
      raw[idx + 3] = 0;
      continue;
    }

    // Diagonal violet-to-cyan dark background gradient
    const t = (x + y) / (size * 2);
    let r = Math.round(18 + 38 * t);
    let g = Math.round(16 + 22 * (1 - t));
    let b = Math.round(38 + 70 * (1 - t * 0.4));

    // Soft radial glow in center
    const distCenter = Math.hypot(x - 256, y - 240);
    const glow = clamp(1 - distCenter / 240, 0, 1);
    r = clamp(Math.round(r + glow * 58), 0, 255);
    g = clamp(Math.round(g + glow * 32), 0, 255);
    b = clamp(Math.round(b + glow * 120), 0, 255);

    // Subtle glowing border
    if (!insideRoundedRect(x, y, 32, 32, 448, 448, 100)) {
      r = clamp(Math.round(139 * (1 - t) + 34 * t), 0, 255);
      g = clamp(Math.round(92 * (1 - t) + 211 * t), 0, 255);
      b = clamp(Math.round(246 * (1 - t) + 238 * t), 0, 255);
    }

    // Stylized geometric "M" monogram for Marcodeur Studio
    const stroke = 28;
    const d1 = distToSegment(x, y, 132, 358, 132, 168);
    const d2 = distToSegment(x, y, 132, 168, 256, 286);
    const d3 = distToSegment(x, y, 256, 286, 380, 168);
    const d4 = distToSegment(x, y, 380, 168, 380, 358);
    const dm = Math.min(d1, d2, d3, d4);

    if (dm < stroke) {
      const mT = clamp((x - 132) / (380 - 132), 0, 1);
      r = Math.round(196 + (34 - 196) * mT);
      g = Math.round(181 + (211 - 181) * mT);
      b = Math.round(253 + (238 - 253) * mT);
    } else if (dm < stroke + 12) {
      // Soft halo around M
      const h = (1 - (dm - stroke) / 12) * 0.45;
      r = clamp(Math.round(r * (1 - h) + 139 * h), 0, 255);
      g = clamp(Math.round(g * (1 - h) + 92 * h), 0, 255);
      b = clamp(Math.round(b * (1 - h) + 246 * h), 0, 255);
    }

    // Small play triangle accent dot below center
    const playDist = distToSegment(x, y, 240, 366, 272, 366);
    if (playDist < 9) {
      r = 52;
      g = 211;
      b = 153;
    }

    raw[idx] = r;
    raw[idx + 1] = g;
    raw[idx + 2] = b;
    raw[idx + 3] = 255;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let j = 0; j < 8; j++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crcBuf = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, t, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const compressed = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", compressed),
  chunk("IEND", Buffer.alloc(0)),
]);

const outPath = path.join(process.cwd(), "app-icon.png");
fs.writeFileSync(outPath, png);
console.log("Generated icon at:", outPath, `(${png.length} bytes)`);
