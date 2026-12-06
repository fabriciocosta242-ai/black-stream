/**
 * Generates official BLACK STREAM desktop icon assets:
 *   - electron/assets/icon.png (512x512 RGBA PNG)
 *   - electron/assets/icon.ico (multi-size Windows ICO: 16, 32, 48, 64, 128, 256)
 *
 * Uses only Node.js built-ins (node:fs, node:path, node:zlib) so icons can be
 * regenerated deterministically in any build environment without native tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'electron', 'assets');

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(pngEntries) {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;

  for (const entry of pngEntries) {
    const dir = Buffer.alloc(16);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // color palette
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    offset += entry.png.length;
    dirEntries.push(dir);
  }

  return Buffer.concat([
    header,
    ...dirEntries,
    ...pngEntries.map((e) => e.png),
  ]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sdRoundedBox(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay || 1;
  const h = clamp01((pax * bax + pay * bay) / denom);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const e0x = bx - ax;
  const e0y = by - ay;
  const e1x = cx - bx;
  const e1y = cy - by;
  const e2x = ax - cx;
  const e2y = ay - cy;

  const v0x = px - ax;
  const v0y = py - ay;
  const v1x = px - bx;
  const v1y = py - by;
  const v2x = px - cx;
  const v2y = py - cy;

  const t0 = clamp01((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y));
  const t1 = clamp01((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y));
  const t2 = clamp01((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y));

  const pq0x = v0x - e0x * t0;
  const pq0y = v0y - e0y * t0;
  const pq1x = v1x - e1x * t1;
  const pq1y = v1y - e1y * t1;
  const pq2x = v2x - e2x * t2;
  const pq2y = v2y - e2y * t2;

  const s = Math.sign(e0x * e2y - e0y * e2x) || 1;
  const d0 = pq0x * pq0x + pq0y * pq0y;
  const d1 = pq1x * pq1x + pq1y * pq1y;
  const d2 = pq2x * pq2x + pq2y * pq2y;

  const c0 = s * (v0x * e0y - v0y * e0x);
  const c1 = s * (v1x * e1y - v1y * e1x);
  const c2 = s * (v2x * e2y - v2y * e2x);

  const minD = Math.min(d0, d1, d2);
  const minC = Math.min(c0, c1, c2);
  return -Math.sqrt(minD) * Math.sign(minC);
}

function blendOver(dst, sr, sg, sb, sa) {
  const a = clamp01(sa);
  if (a <= 0) return dst;
  const inv = 1 - a;
  const outA = a + dst[3] * inv;
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (sr * a + dst[0] * dst[3] * inv) / outA,
    (sg * a + dst[1] * dst[3] * inv) / outA,
    (sb * a + dst[2] * dst[3] * inv) / outA,
    outA,
  ];
}

/**
 * Sample the BLACK STREAM emblem at normalized coordinates (nx, ny) in [-1, 1].
 */
function sampleIconPixel(nx, ny, aa) {
  let color = [0, 0, 0, 0];

  // 1. Rounded obsidian dark squircle base (#060608 -> #14090C subtle depth)
  const boxDist = sdRoundedBox(nx, ny, 0.90, 0.90, 0.24);
  const boxAlpha = 1 - smoothstep(-aa, aa, boxDist);
  if (boxAlpha > 0) {
    const radial = Math.hypot(nx * 0.95, (ny + 0.12) * 0.95);
    const crimsonAura = Math.exp(-radial * radial * 2.4);
    const diag = clamp01((nx + ny + 1.6) / 3.2);
    const bgR = 8 + crimsonAura * 34 + (1 - diag) * 6;
    const bgG = 7 + crimsonAura * 5 + (1 - diag) * 4;
    const bgB = 11 + crimsonAura * 10 + (1 - diag) * 6;
    color = blendOver(color, bgR, bgG, bgB, boxAlpha);

    // Subtle crimson inner rim glow
    const rimDist = Math.abs(boxDist + 0.032) - 0.016;
    const rimAlpha = (1 - smoothstep(-aa, aa, rimDist)) * boxAlpha;
    if (rimAlpha > 0) {
      const topHighlight = clamp01(0.65 - ny * 0.45);
      color = blendOver(
        color,
        220 + topHighlight * 25,
        34 + topHighlight * 30,
        42 + topHighlight * 24,
        rimAlpha * 0.92,
      );
    }

    // Inner dark recessed frame
    const innerRingDist = Math.abs(sdRoundedBox(nx, ny, 0.78, 0.78, 0.17)) - 0.008;
    const innerRingAlpha = (1 - smoothstep(-aa, aa, innerRingDist)) * boxAlpha;
    if (innerRingAlpha > 0) {
      color = blendOver(color, 239, 68, 68, innerRingAlpha * 0.22);
    }
  }

  // 2. Crimson broadcast halo glow behind central play emblem
  const centerDist = Math.hypot(nx + 0.02, ny);
  if (boxAlpha > 0) {
    const glow = Math.exp(-centerDist * centerDist * 5.2) * 0.36;
    color = blendOver(color, 220, 38, 38, glow * boxAlpha);
  }

  // 3. Outer crimson dynamic ring arc (broadcast energy)
  const ringR = Math.hypot(nx, ny);
  const angle = Math.atan2(ny, nx); // -PI..PI
  const ringDist = Math.abs(ringR - 0.56) - 0.044;
  // Open gap on the right side for broadcast signal arcs
  const inMainArc = Math.abs(angle) > 0.52;
  if (inMainArc) {
    const arcAlpha = 1 - smoothstep(-aa, aa, ringDist);
    if (arcAlpha > 0) {
      const grad = clamp01((0.6 - ny) / 1.2);
      color = blendOver(
        color,
        220 + grad * 28,
        32 + grad * 36,
        38 + grad * 24,
        arcAlpha,
      );
    }
  }

  // Broadcast wave arcs on the right side (2 crisp curved arcs)
  const waveAngleOk = Math.abs(angle) < 0.52;
  if (waveAngleOk) {
    const w1 = Math.abs(ringR - 0.50) - 0.032;
    const w2 = Math.abs(ringR - 0.66) - 0.028;
    const endFade = smoothstep(0.52, 0.44, Math.abs(angle));
    const a1 = (1 - smoothstep(-aa, aa, w1)) * endFade;
    const a2 = (1 - smoothstep(-aa, aa, w2)) * endFade;
    if (a1 > 0) color = blendOver(color, 248, 113, 113, a1);
    if (a2 > 0) color = blendOver(color, 220, 38, 38, a2 * 0.9);
  }

  // 4. Crisp white geometric Stream Play Emblem in center
  const playDist = sdTriangle(
    nx,
    ny,
    -0.22,
    -0.30,
    -0.22,
    0.30,
    0.31,
    0.0,
  ) - 0.045; // rounded corners
  const playAlpha = 1 - smoothstep(-aa, aa, playDist);
  if (playAlpha > 0) {
    const sheen = clamp01((0.35 - ny) / 0.7);
    color = blendOver(
      color,
      244 + sheen * 11,
      244 + sheen * 11,
      247 + sheen * 8,
      playAlpha,
    );
  }

  // 5. Inner crimson precision slash inside the play emblem for distinctive BLACK STREAM mark
  const slashDist = sdSegment(nx, ny, -0.14, 0.14, 0.08, -0.05) - 0.036;
  const slashAlpha = (1 - smoothstep(-aa, aa, slashDist)) * playAlpha;
  if (slashAlpha > 0) {
    color = blendOver(color, 220, 38, 38, slashAlpha);
  }

  // 6. Live crimson pulse dot at bottom-left of inner badge
  const dotDist = Math.hypot(nx - 0.58, ny + 0.58) - 0.068;
  const dotAlpha = 1 - smoothstep(-aa, aa, dotDist);
  if (dotAlpha > 0) {
    color = blendOver(color, 239, 68, 68, dotAlpha);
  }

  return color;
}

function renderIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const aa = 2.2 / size;
  const supersample = size <= 64 ? 3 : 2;
  const invSub = 1 / supersample;
  const invWeight = 1 / (supersample * supersample);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < supersample; sy += 1) {
        const py = y + (sy + 0.5) * invSub;
        const ny = (py / size) * 2 - 1;
        for (let sx = 0; sx < supersample; sx += 1) {
          const px = x + (sx + 0.5) * invSub;
          const nx = (px / size) * 2 - 1;
          const [r, g, b, a] = sampleIconPixel(nx, ny, aa);
          accR += r * a;
          accG += g * a;
          accB += b * a;
          accA += a;
        }
      }

      const finalA = accA * invWeight;
      const idx = (y * size + x) * 4;
      if (finalA > 0.0001) {
        rgba[idx] = Math.round(clamp01((accR * invWeight) / finalA / 255) * 255);
        rgba[idx + 1] = Math.round(clamp01((accG * invWeight) / finalA / 255) * 255);
        rgba[idx + 2] = Math.round(clamp01((accB * invWeight) / finalA / 255) * 255);
        rgba[idx + 3] = Math.round(clamp01(finalA) * 255);
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }

  return rgba;
}

fs.mkdirSync(OUT_DIR, { recursive: true });

const png512 = encodePng(512, 512, renderIconRgba(512));
const pngOutPath = path.join(OUT_DIR, 'icon.png');
fs.writeFileSync(pngOutPath, png512);

const icoSizes = [16, 32, 48, 64, 128, 256];
const icoEntries = icoSizes.map((size) => ({
  size,
  png: encodePng(size, size, renderIconRgba(size)),
}));
const icoBuf = encodeIco(icoEntries);
const icoOutPath = path.join(OUT_DIR, 'icon.ico');
fs.writeFileSync(icoOutPath, icoBuf);

console.log(
  `[BLACK STREAM] Desktop icons generated: ${pngOutPath} (${png512.length} bytes), ${icoOutPath} (${icoBuf.length} bytes, sizes: ${icoSizes.join(',')})`,
);
