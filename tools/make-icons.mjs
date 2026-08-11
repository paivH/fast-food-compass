/**
 * make-icons.mjs — generates the PWA icon set with no dependencies.
 *
 * Run: node tools/make-icons.mjs
 *
 * Committing generated PNGs is deliberate: GitHub Pages serves the repo as-is,
 * so the icons must exist in the tree. This script is here so they can be
 * regenerated rather than being unexplained binaries.
 */

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'icons');

const BG = [0x12, 0x12, 0x1a];
const RING = [0x2e, 0x2e, 0x3d];
const ARROW_TOP = [0xff, 0xd5, 0x4a];
const ARROW_BOTTOM = [0xff, 0x9f, 0x1c];

/* -------------------------------------------------------------------------- */
/* PNG encoding                                                               */
/* -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Encode an RGBA pixel buffer (size*size*4) as a PNG. */
function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // Each scanline is prefixed with its filter byte (0 = none).
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * size * 4, (y + 1) * size * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* -------------------------------------------------------------------------- */
/* Drawing                                                                    */
/* -------------------------------------------------------------------------- */

/** Arrow outline in a 100x100 design box — same geometry as the inline SVG. */
const ARROW = [
  [50, 8],
  [78, 76],
  [50, 62],
  [22, 76],
];

function pointInPolygon(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => c1.map((channel, i) => Math.round(lerp(channel, c2[i], t)));

/**
 * Render one icon.
 *
 * `arrowScale` shrinks the arrow for maskable icons, whose outer ~20% can be
 * cropped to any shape by the launcher.
 */
function renderIcon(size, { arrowScale = 0.72, ring = true } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const SS = 3; // supersampling factor per axis, for cheap antialiasing
  const centre = size / 2;
  const ringRadius = size * 0.44;
  const ringWidth = Math.max(1, size * 0.012);

  // Map design-box coordinates onto the canvas, centred on the arrow's bounds.
  const boxSize = size * arrowScale;
  const originX = centre - boxSize / 2;
  const originY = centre - (boxSize * 0.42) - boxSize * 0.08;
  const toBox = (px, py) => [((px - originX) / boxSize) * 100, ((py - originY) / boxSize) * 100];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let arrowHits = 0;
      let ringHits = 0;
      let gradientAccum = 0;

      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;

          const [bx, by] = toBox(px, py);
          if (pointInPolygon(bx, by, ARROW)) {
            arrowHits++;
            gradientAccum += Math.min(1, Math.max(0, (by - 8) / 68));
          }

          if (ring) {
            const distance = Math.hypot(px - centre, py - centre);
            if (Math.abs(distance - ringRadius) < ringWidth) ringHits++;
          }
        }
      }

      const samples = SS * SS;
      let colour = BG;

      if (ringHits) colour = mix(colour, RING, ringHits / samples);

      if (arrowHits) {
        const t = gradientAccum / arrowHits;
        colour = mix(colour, mix(ARROW_TOP, ARROW_BOTTOM, t), arrowHits / samples);
      }

      const offset = (y * size + x) * 4;
      rgba[offset] = colour[0];
      rgba[offset + 1] = colour[1];
      rgba[offset + 2] = colour[2];
      rgba[offset + 3] = 255;
    }
  }

  return encodePng(rgba, size);
}

/* -------------------------------------------------------------------------- */

mkdirSync(OUT_DIR, { recursive: true });

const targets = [
  ['icon-192.png', 192, { arrowScale: 0.72, ring: true }],
  ['icon-512.png', 512, { arrowScale: 0.72, ring: true }],
  ['icon-180.png', 180, { arrowScale: 0.72, ring: true }],
  // Maskable: no ring (it would be cropped) and a smaller arrow inside the
  // 80% safe zone every launcher shape is guaranteed to keep.
  ['icon-maskable-512.png', 512, { arrowScale: 0.52, ring: false }],
];

for (const [name, size, options] of targets) {
  const png = renderIcon(size, options);
  writeFileSync(join(OUT_DIR, name), png);
  console.log(`wrote icons/${name} (${size}x${size}, ${png.length} bytes)`);
}
