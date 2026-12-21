'use strict';
/*
 * Generates the PWA PNG icons from the logo (public/icons/logo.svg), with no dependencies.
 * The logo: two people talking (saffron: the one who speaks, blue: the one who listens).
 * The shapes below are the same as in logo.svg, in 512 × 512 coordinates.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'public', 'icons');
const SAFFRON = [240, 180, 76];
const BG_TOP = [26, 32, 70]; // #1A2046
const BG_BOTTOM = [18, 23, 51]; // #121733

/* ----- Shapes (logo.svg coordinates) ----- */
const BLUE = [142, 155, 230]; // #8E9BE6, the one who listens
const LINE = [23, 29, 64]; // #171D40, the outline that separates the two people
const inCircle = (x, y, cx, cy, r) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
// Shoulders: rectangle topped with a half-circle, flat at the bottom (y = 384)
const inDome = (x, y, cx, cy, r, grow = 0) =>
  y <= 384 && ((y >= cy && Math.abs(x - cx) <= r + grow) || inCircle(x, y, cx, cy, r + grow));
function inRoundBox(x, y, x1, y1, x2, y2, r) {
  const cx = Math.min(Math.max(x, x1 + r), x2 - r);
  const cy = Math.min(Math.max(y, y1 + r), y2 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function inTriangle(x, y, [ax, ay], [bx, by], [cx, cy]) {
  const s1 = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
  const s2 = (cx - bx) * (y - by) - (cy - by) * (x - bx);
  const s3 = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}
const listener = (x, y) => inCircle(x, y, 318, 252, 42) || inDome(x, y, 318, 368, 72);
const speaker = (x, y, g = 0) => inCircle(x, y, 196, 238, 47 + g) || inDome(x, y, 196, 364, 82, g);
const bubble = (x, y) =>
  inRoundBox(x, y, 204, 118, 324, 178, 28) || inTriangle(x, y, [262, 177], [234, 200], [236, 177]);
const dot = (x, y) => [238, 264, 290].some((cx) => inCircle(x, y, cx, 148, 7.5));

function inRoundRect(x, y, size, radius) {
  if (radius <= 0) return x >= 0 && y >= 0 && x <= size && y <= size;
  const cx = Math.min(Math.max(x, radius), size - radius);
  const cy = Math.min(Math.max(y, radius), size - radius);
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
}

const over = (dst, rgb, a) => {
  dst[0] = rgb[0] * a + dst[0] * (1 - a);
  dst[1] = rgb[1] * a + dst[1] * (1 - a);
  dst[2] = rgb[2] * a + dst[2] * (1 - a);
};

/** Color (RGBA) of a point of the 512 × 512 logo. markScale shrinks the drawing around the center. */
function sample(X, Y, { rounded, markScale }) {
  if (!inRoundRect(X, Y, 512, rounded ? 114 : 0)) return null;
  const t = Y / 512;
  const c = [0, 1, 2].map((i) => BG_TOP[i] * (1 - t) + BG_BOTTOM[i] * t);
  // Drawing coordinates (scaled down around the center if requested)
  const x = 256 + (X - 256) / markScale;
  const y = 256 + (Y - 256) / markScale;
  if (listener(x, y)) over(c, BLUE, 1);
  if (speaker(x, y, 6)) over(c, LINE, 1);
  if (speaker(x, y)) over(c, SAFFRON, 1);
  // Outline between the head and the shoulders of the one who speaks
  if (inDome(x, y, 196, 364, 82) && inCircle(x, y, 196, 238, 53) && !inCircle(x, y, 196, 238, 47)) over(c, LINE, 1);
  if (bubble(x, y)) over(c, dot(x, y) ? LINE : SAFFRON, 1);
  return c;
}

function render(size, opts) {
  const SS = 4;
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(size * stride);
  for (let py = 0; py < size; py++) {
    raw[py * stride] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const X = ((px + (sx + 0.5) / SS) / size) * 512;
          const Y = ((py + (sy + 0.5) / SS) / size) * 512;
          const c = sample(X, Y, opts);
          if (c) { r += c[0]; g += c[1]; b += c[2]; a += 1; }
        }
      }
      const o = py * stride + 1 + px * 4;
      raw[o] = a ? Math.round(r / a) : 0;
      raw[o + 1] = a ? Math.round(g / a) : 0;
      raw[o + 2] = a ? Math.round(b / a) : 0;
      raw[o + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  return png(size, raw);
}

/* ----- Minimal PNG encoder ----- */
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8 bits
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.mkdirSync(OUT, { recursive: true });
// Classic icons: rounded tile, as in logo.svg
fs.writeFileSync(path.join(OUT, 'icon-192.png'), render(192, { rounded: true, markScale: 1 }));
fs.writeFileSync(path.join(OUT, 'icon-512.png'), render(512, { rounded: true, markScale: 1 }));
// Android "maskable" icon: full frame, drawing shrunk to stay within the safe zone
fs.writeFileSync(path.join(OUT, 'maskable-512.png'), render(512, { rounded: false, markScale: 0.8 }));
// iPhone icon: full frame (iOS rounds the corners itself)
fs.writeFileSync(path.join(OUT, 'apple-touch-icon.png'), render(180, { rounded: false, markScale: 0.92 }));
console.log('Icons generated in public/icons');
