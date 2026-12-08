#!/usr/bin/env node
"use strict";

/**
 * build-orcamon-assets.mjs
 *
 * Deterministic asset pipeline for Orcamon:
 * 1. Decodes source poses in character/ into crisp transparent RGBA buffers
 *    using border-connected flood-fill background removal (preserving Orcamon's
 *    interior white eye-patch and dorsal saddle markings).
 * 2. Generates:
 *    - Self-contained `orcamon-idle-follow.svg` (embedded base64 PNG + #eyes-js,
 *      #body-js, #shadow-js) so it renders visibly in BOTH <img> previews and
 *      <object> cursor eye-tracking.
 *    - 30 true multi-frame transparent APNG animations (`orcamon-*.apng`) for
 *      every active, lifecycle, reaction, and Mini Mode state.
 * 3. Generates all OS icons (icon.png, dock-icon.png, icon.ico, Linux/PWA icons,
 *    macOS monochrome template tray icons + flash variants) in assets/.
 * 4. Writes themes/orcamon/theme.json (0 errors, 0 warnings in validate-theme.js).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const CHAR_DIR = path.join(ROOT, "character");
const POSES_DIR = path.join(CHAR_DIR, "poses");
const THEME_DIR = path.join(ROOT, "themes", "orcamon");
const THEME_ASSETS_DIR = path.join(THEME_DIR, "assets");
const ASSETS_DIR = path.join(ROOT, "assets");
const ICONS_DIR = path.join(ASSETS_DIR, "icons");

const FRAME_W = 266;
const FRAME_H = 200;
const MINI_W = 532;
const MINI_H = 400;

// ── Minimal Pure-Node PNG / APNG Reader & Writer ──

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const combined = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function readPng(filePath) {
  const buf = fs.readFileSync(filePath);
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error(`Not a PNG: ${filePath}`);
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatChunks = [];

  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const data = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[dstRow - stride + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[dstRow - stride + x - bpp] : 0;
      let out;
      if (filter === 0) out = val;
      else if (filter === 1) out = (val + a) & 0xff;
      else if (filter === 2) out = (val + b) & 0xff;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff;
      else throw new Error(`Unknown PNG filter ${filter}`);
      recon[dstRow + x] = out;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (bpp === 4) {
    rgba.set(recon);
  } else {
    for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
      rgba[j] = recon[i];
      rgba[j + 1] = recon[i + 1];
      rgba[j + 2] = recon[i + 2];
      rgba[j + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function deflateRgba(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride)
      .copy(raw, y * (stride + 1) + 1);
  }
  return zlib.deflateSync(raw, { level: 6 });
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateRgba(width, height, rgba)),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function encodeApng(width, height, frames, { numPlays = 0 } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(frames.length, 0);
  actl.writeUInt32BE(numPlays, 4);

  const chunks = [PNG_SIG, makeChunk("IHDR", ihdr), makeChunk("acTL", actl)];
  let seq = 0;

  for (let i = 0; i < frames.length; i++) {
    const { data, delayMs = 120 } = frames[i];
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(Math.max(10, Math.round(delayMs)), 20);
    fctl.writeUInt16BE(1000, 22);
    fctl[24] = 1; // APNG_DISPOSE_OP_BACKGROUND
    fctl[25] = 0; // APNG_BLEND_OP_SOURCE
    chunks.push(makeChunk("fcTL", fctl));

    const compressed = deflateRgba(width, height, data);
    if (i === 0) {
      chunks.push(makeChunk("IDAT", compressed));
    } else {
      const seqBuf = Buffer.alloc(4);
      seqBuf.writeUInt32BE(seq++, 0);
      chunks.push(makeChunk("fdAT", Buffer.concat([seqBuf, compressed])));
    }
  }

  chunks.push(makeChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function writePng(filePath, width, height, rgba) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encodePng(width, height, rgba));
}

// ── Image Processing Helpers ──

function decodeToPngViaSips(srcPath, tmpDir, name) {
  const outPath = path.join(tmpDir, `${name}.png`);
  execFileSync("sips", ["-s", "format", "png", srcPath, "--out", outPath], { stdio: "ignore" });
  return readPng(outPath);
}

function removeWhiteBackground(img) {
  const { width, height, data } = img;
  const n = width * height;
  const bg = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  const isBgCandidate = (idx) => {
    const p = idx * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    return (r > 236 && g > 238 && b > 238 && sat < 24) || (r > 246 && g > 246 && b > 246);
  };

  const enqueue = (x, y) => {
    const idx = y * width + x;
    if (bg[idx] || !isBgCandidate(idx)) return;
    bg[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) { enqueue(x, 0); enqueue(x, height - 1); }
  for (let y = 0; y < height; y++) { enqueue(0, y); enqueue(width - 1, y); }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) enqueue(x - 1, y);
    if (x < width - 1) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y < height - 1) enqueue(x, y + 1);
  }

  for (let i = 0; i < n; i++) {
    if (bg[i]) data[i * 4 + 3] = 0;
  }

  for (let pass = 0; pass < 2; pass++) {
    const alphaCopy = new Uint8Array(n);
    for (let i = 0; i < n; i++) alphaCopy[i] = data[i * 4 + 3];
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        if (alphaCopy[idx] === 0) continue;
        if (
          alphaCopy[idx - 1] !== 0
          && alphaCopy[idx + 1] !== 0
          && alphaCopy[idx - width] !== 0
          && alphaCopy[idx + width] !== 0
        ) continue;
        const p = idx * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const cyanTint = b - r;
        if (lum > 210 && cyanTint < 22) {
          const factor = Math.max(0, Math.min(1, (245 - lum) / 45));
          data[p + 3] = Math.round(data[p + 3] * factor);
        } else if (lum > 185 && cyanTint >= 22) {
          const alpha = Math.max(40, Math.min(255, Math.round((255 - r) * 2.2)));
          data[p + 3] = Math.min(data[p + 3], alpha);
        }
      }
    }
  }
  return img;
}

function getOpaqueBounds(img, alphaThreshold = 16) {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) return { x: 0, y: 0, w: width, h: height };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

function resizeBilinear(src, dstW, dstH) {
  const dst = new Uint8Array(dstW * dstH * 4);
  const scaleX = src.width / dstW;
  const scaleY = src.height / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(src.height - 1, y0 + 1));
    const fy = Math.max(0, Math.min(1, sy - y0));
    for (let x = 0; x < dstW; x++) {
      const sx = (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(src.width - 1, x0 + 1));
      const fx = Math.max(0, Math.min(1, sx - x0));
      const i00 = (y0 * src.width + x0) * 4;
      const i10 = (y0 * src.width + x1) * 4;
      const i01 = (y1 * src.width + x0) * 4;
      const i11 = (y1 * src.width + x1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const a00 = src.data[i00 + 3];
      const a10 = src.data[i10 + 3];
      const a01 = src.data[i01 + 3];
      const a11 = src.data[i11 + 3];
      const aOut = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
      const outIdx = (y * dstW + x) * 4;
      if (aOut < 0.5) continue;
      for (let c = 0; c < 3; c++) {
        const premul =
          src.data[i00 + c] * a00 * w00
          + src.data[i10 + c] * a10 * w10
          + src.data[i01 + c] * a01 * w01
          + src.data[i11 + c] * a11 * w11;
        dst[outIdx + c] = Math.max(0, Math.min(255, Math.round(premul / aOut)));
      }
      dst[outIdx + 3] = Math.max(0, Math.min(255, Math.round(aOut)));
    }
  }
  return { width: dstW, height: dstH, data: dst };
}

function cropImage(src, box) {
  const out = new Uint8Array(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const srcStart = ((box.y + y) * src.width + box.x) * 4;
    out.set(src.data.subarray(srcStart, srcStart + box.w * 4), y * box.w * 4);
  }
  return { width: box.w, height: box.h, data: out };
}

function fitOntoCanvas(src, canvasW, canvasH, { padX = 18, padTop = 16, padBottom = 18, alignBottom = false } = {}) {
  const box = getOpaqueBounds(src);
  const cropped = cropImage(src, box);
  const availW = canvasW - padX * 2;
  const availH = canvasH - padTop - padBottom;
  const scale = Math.min(availW / cropped.width, availH / cropped.height);
  const targetW = Math.max(1, Math.round(cropped.width * scale));
  const targetH = Math.max(1, Math.round(cropped.height * scale));
  const resized = resizeBilinear(cropped, targetW, targetH);

  const canvas = new Uint8Array(canvasW * canvasH * 4);
  const offsetX = Math.round((canvasW - targetW) / 2);
  const offsetY = alignBottom
    ? canvasH - padBottom - targetH
    : Math.round(padTop + (availH - targetH) / 2);

  for (let y = 0; y < targetH; y++) {
    const dy = offsetY + y;
    if (dy < 0 || dy >= canvasH) continue;
    for (let x = 0; x < targetW; x++) {
      const dx = offsetX + x;
      if (dx < 0 || dx >= canvasW) continue;
      const si = (y * targetW + x) * 4;
      const di = (dy * canvasW + dx) * 4;
      canvas[di] = resized.data[si];
      canvas[di + 1] = resized.data[si + 1];
      canvas[di + 2] = resized.data[si + 2];
      canvas[di + 3] = resized.data[si + 3];
    }
  }
  return { width: canvasW, height: canvasH, data: canvas };
}

// ── Frame Compositor for Smooth APNG Animations ──

function blendPixel(buf, width, height, x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= width || y >= height || a <= 0) return;
  const i = (y * width + x) * 4;
  const srcA = a / 255;
  const dstA = buf[i + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA < 0.001) return;
  buf[i] = Math.round((r * srcA + buf[i] * dstA * (1 - srcA)) / outA);
  buf[i + 1] = Math.round((g * srcA + buf[i + 1] * dstA * (1 - srcA)) / outA);
  buf[i + 2] = Math.round((b * srcA + buf[i + 2] * dstA * (1 - srcA)) / outA);
  buf[i + 3] = Math.round(outA * 255);
}

function drawCircle(buf, w, h, cx, cy, radius, r, g, b, alpha, ringWidth = 0) {
  const x0 = Math.max(0, Math.floor(cx - radius - 2));
  const x1 = Math.min(w - 1, Math.ceil(cx + radius + 2));
  const y0 = Math.max(0, Math.floor(cy - radius - 2));
  const y1 = Math.min(h - 1, Math.ceil(cy + radius + 2));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (ringWidth > 0) {
        const diff = Math.abs(d - radius);
        if (diff <= ringWidth) {
          const aa = Math.max(0, 1 - diff / ringWidth);
          blendPixel(buf, w, h, x, y, r, g, b, Math.round(alpha * aa));
        }
      } else if (d <= radius) {
        const aa = Math.min(1, (radius - d) * 1.2 + 0.2);
        blendPixel(buf, w, h, x, y, r, g, b, Math.round(alpha * aa));
      }
    }
  }
}

function drawRect(buf, w, h, rx, ry, rw, rh, r, g, b, alpha) {
  const x0 = Math.max(0, Math.floor(rx));
  const x1 = Math.min(w - 1, Math.ceil(rx + rw));
  const y0 = Math.max(0, Math.floor(ry));
  const y1 = Math.min(h - 1, Math.ceil(ry + rh));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      blendPixel(buf, w, h, x, y, r, g, b, alpha);
    }
  }
}

function drawSparkle(buf, w, h, cx, cy, size, r, g, b, alpha) {
  for (let i = -size; i <= size; i++) {
    const falloff = 1 - Math.abs(i) / (size + 1);
    blendPixel(buf, w, h, Math.round(cx + i), Math.round(cy), r, g, b, Math.round(alpha * falloff));
    blendPixel(buf, w, h, Math.round(cx), Math.round(cy + i), r, g, b, Math.round(alpha * falloff));
  }
  drawCircle(buf, w, h, cx, cy, Math.max(1.5, size * 0.28), 255, 255, 255, alpha);
}

function drawLine(buf, w, h, x0, y0, x1, y1, r, g, b, alpha, thickness = 1.4) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    drawCircle(buf, w, h, x, y, thickness * 0.5, r, g, b, alpha);
  }
}

function drawZzz(buf, w, h, x, y, size, alpha) {
  if (alpha <= 2) return;
  const s = size;
  const th = Math.max(1.4, s * 0.22);
  drawLine(buf, w, h, x, y, x + s, y, 120, 244, 255, alpha, th);
  drawLine(buf, w, h, x + s, y, x, y + s, 0, 229, 255, alpha, th);
  drawLine(buf, w, h, x, y + s, x + s, y + s, 120, 244, 255, alpha, th);
}

function drawHoloOrb(buf, w, h, cx, cy, radius, alpha) {
  drawCircle(buf, w, h, cx, cy, radius * 1.5, 0, 229, 255, Math.round(alpha * 0.22));
  drawCircle(buf, w, h, cx, cy, radius, 12, 42, 68, Math.round(alpha * 0.85));
  drawCircle(buf, w, h, cx, cy, radius, 0, 240, 255, alpha, 1.5);
  drawCircle(buf, w, h, cx, cy, radius * 0.45, 160, 252, 255, Math.round(alpha * 0.9), 1.0);
}

function drawHoloCube(buf, w, h, cx, cy, size, alpha) {
  const hs = size * 0.5;
  const dx = size * 0.35;
  const dy = size * 0.22;
  // Front face
  drawRect(buf, w, h, cx - hs, cy - hs, size, size, 0, 229, 255, Math.round(alpha * 0.18));
  const f = [
    [cx - hs, cy - hs], [cx + hs, cy - hs],
    [cx + hs, cy + hs], [cx - hs, cy + hs],
  ];
  const b = f.map(([x, y]) => [x + dx, y - dy]);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    drawLine(buf, w, h, f[i][0], f[i][1], f[j][0], f[j][1], 0, 240, 255, alpha, 1.4);
    drawLine(buf, w, h, b[i][0], b[i][1], b[j][0], b[j][1], 128, 248, 255, Math.round(alpha * 0.72), 1.2);
    drawLine(buf, w, h, f[i][0], f[i][1], b[i][0], b[i][1], 90, 240, 255, Math.round(alpha * 0.8), 1.2);
  }
}

function drawSweepArc(buf, w, h, cx, cy, radius, startAng, endAng, alpha) {
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = startAng + (endAng - startAng) * t;
    const fade = Math.sin(t * Math.PI);
    const x = cx + Math.cos(ang) * radius;
    const y = cy + Math.sin(ang) * radius;
    drawCircle(buf, w, h, x, y, 2.2 * fade + 0.6, 80, 244, 255, Math.round(alpha * fade));
  }
}

function sampleBilinearRgba(sprite, sx, sy) {
  const { width, height, data } = sprite;
  if (sx < 0 || sy < 0 || sx > width - 1 || sy > height - 1) return null;
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const a00 = data[i00 + 3];
  const a10 = data[i10 + 3];
  const a01 = data[i01 + 3];
  const a11 = data[i11 + 3];
  const aOut = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;
  if (aOut < 1) return null;

  const r = (data[i00] * a00 * w00 + data[i10] * a10 * w10 + data[i01] * a01 * w01 + data[i11] * a11 * w11) / aOut;
  const g = (data[i00 + 1] * a00 * w00 + data[i10 + 1] * a10 * w10 + data[i01 + 1] * a01 * w01 + data[i11 + 1] * a11 * w11) / aOut;
  const b = (data[i00 + 2] * a00 * w00 + data[i10 + 2] * a10 * w10 + data[i01 + 2] * a01 * w01 + data[i11 + 2] * a11 * w11) / aOut;
  return [
    Math.max(0, Math.min(255, Math.round(r))),
    Math.max(0, Math.min(255, Math.round(g))),
    Math.max(0, Math.min(255, Math.round(b))),
    Math.max(0, Math.min(255, Math.round(aOut))),
  ];
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function rotateAround(x, y, cx, cy, cosA, sinA) {
  const rx = x - cx;
  const ry = y - cy;
  return [cx + rx * cosA - ry * sinA, cy + rx * sinA + ry * cosA];
}

function renderSpriteFrame(
  sprite,
  {
    dx = 0,
    dy = 0,
    extraPitch = 0,
    brightness = 1,
    swimAmp = 0,
    swimPhase = 0,
    bounds = null,
    glowRgb = [0, 229, 255],
    glowAlpha = 34,
    overlay = null,
  } = {}
) {
  const w = sprite.width;
  const h = sprite.height;
  const out = new Uint8Array(w * h * 4);

  // Subtle underwater shadow ellipse (scales proportionally with canvas size)
  const sxScale = w / FRAME_W;
  const syScale = h / FRAME_H;
  const shY0 = Math.round(175 * syScale);
  const shY1 = Math.round(190 * syScale);
  const shX0 = Math.round(68 * sxScale);
  const shX1 = Math.round(198 * sxScale);
  const shCx = 133 * sxScale;
  const shCy = 183 * syScale;
  const shRx = 62 * sxScale;
  const shRy = 7 * syScale;
  for (let y = shY0; y <= shY1; y++) {
    for (let x = shX0; x <= shX1; x++) {
      const nx = (x - shCx) / shRx;
      const ny = (y - shCy) / shRy;
      const d = nx * nx + ny * ny;
      if (d < 1) {
        const a = Math.round((1 - d) * glowAlpha);
        blendPixel(out, w, h, x, y, glowRgb[0], glowRgb[1], glowRgb[2], a);
      }
    }
  }

  // Blit sprite with articulated 2-joint cetacean (orca) dorsoventral tail stroke:
  // - Anterior body & dorsal fin remain anatomically solid with subtle counter-pitch.
  // - Joint 1 (peduncle behind dorsal fin) rotates the tail stock smoothly up & down.
  // - Joint 2 (mechanical fluke joint) feathers the tail fluke with natural water-drag lag.
  if (swimAmp > 0 || Math.abs(extraPitch) > 0.001 || brightness !== 1) {
    const box = bounds || getOpaqueBounds(sprite);
    const strength = Math.min(1.15, swimAmp / 14);

    // Anatomical pivots derived from opaque bounds (works for both 266x200 and 532x400 Mini Mode)
    const bodyCx = box.x + box.w * 0.58;
    const bodyCy = box.y + box.h * 0.50;
    const peduncleCx = box.x + box.w * 0.34;
    const peduncleCy = box.y + box.h * 0.52;
    const flukeCx = box.x + box.w * 0.145;
    const flukeCy = box.y + box.h * 0.755;

    // Angles: positive = clockwise -> left-facing tail sweeps UP; negative -> sweeps DOWN
    // Slight upward rest-bias (+0.045) balances the source pose's natural downward arch so
    // the upstroke glides sleekly upward and the downstroke delivers a crisp power stroke.
    const bodyAngle = -0.042 * strength * Math.sin(swimPhase) + extraPitch;
    const peduncleAngle = swimAmp > 0 ? (0.21 * Math.sin(swimPhase) + 0.045) * strength : 0;
    const flukeAngle = swimAmp > 0 ? (0.25 * Math.sin(swimPhase - 0.68) + 0.03) * strength : 0;
    const heaveDy = swimAmp > 0 ? -2.2 * strength * syScale * Math.sin(swimPhase) : 0;

    const cosBody = Math.cos(-bodyAngle);
    const sinBody = Math.sin(-bodyAngle);
    const invW = 1 / Math.max(1, box.w);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        // 1. Undo translation and subtle whole-body counter-pitch
        const tx = x - dx;
        const ty = y - dy - heaveDy;
        const [bx, by] = rotateAround(tx, ty, bodyCx, bodyCy, cosBody, sinBody);

        // 2. Inverse Joint 1 (peduncle bend behind dorsal fin: u <= 0.42)
        let qx = bx;
        let qy = by;
        if (peduncleAngle !== 0) {
          const u1 = (bx - box.x) * invW;
          if (u1 < 0.42) {
            const w1 = smoothstep(0.42, 0.20, u1);
            const a1 = -w1 * peduncleAngle;
            [qx, qy] = rotateAround(bx, by, peduncleCx, peduncleCy, Math.cos(a1), Math.sin(a1));
          }
        }

        // 3. Inverse Joint 2 (fluke feathering around mechanical tail joint: u <= 0.22)
        let sx = qx;
        let sy = qy;
        if (flukeAngle !== 0) {
          const u2 = (qx - box.x) * invW;
          if (u2 < 0.22) {
            const w2 = smoothstep(0.22, 0.11, u2);
            const a2 = -w2 * flukeAngle;
            [sx, sy] = rotateAround(qx, qy, flukeCx, flukeCy, Math.cos(a2), Math.sin(a2));
          }
        }

        const px = sampleBilinearRgba(sprite, sx, sy);
        if (px) {
          const r = brightness === 1 ? px[0] : Math.round(px[0] * brightness);
          const g = brightness === 1 ? px[1] : Math.round(px[1] * brightness);
          const b = brightness === 1 ? px[2] : Math.round(px[2] * brightness);
          blendPixel(out, w, h, x, y, r, g, b, px[3]);
        }
      }
    }
  } else {
    const ix = Math.round(dx);
    const iy = Math.round(dy);
    for (let y = 0; y < h; y++) {
      const sy = y - iy;
      if (sy < 0 || sy >= h) continue;
      for (let x = 0; x < w; x++) {
        const sx = x - ix;
        if (sx < 0 || sx >= w) continue;
        const si = (sy * w + sx) * 4;
        const a = sprite.data[si + 3];
        if (a > 0) {
          blendPixel(out, w, h, x, y, sprite.data[si], sprite.data[si + 1], sprite.data[si + 2], a);
        }
      }
    }
  }

  if (overlay) overlay(out, w, h);
  return out;
}

function buildAnimApng(
  sprite,
  { frameCount = 8, delayMs = 120, numPlays = 0, swimAmp = 0, brightness = 1, motion, glowRgb, glowAlpha, overlay }
) {
  const bounds = getOpaqueBounds(sprite);
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const phase = (i / frameCount) * Math.PI * 2;
    const { dx = 0, dy = 0, pitch = 0 } = motion ? motion(phase, i, frameCount) : {};
    const data = renderSpriteFrame(sprite, {
      dx,
      dy,
      extraPitch: pitch,
      brightness,
      swimAmp,
      swimPhase: phase,
      bounds,
      glowRgb,
      glowAlpha,
      overlay: overlay ? (buf, w, h) => overlay(buf, w, h, phase, i, frameCount) : null,
    });
    frames.push({ data, delayMs });
  }
  return encodeApng(sprite.width, sprite.height, frames, { numPlays });
}

function applySquircleMask(img, radiusRatio = 0.22) {
  const { width, height, data } = img;
  const out = new Uint8Array(data);
  const r = width * radiusRatio;
  const cx = width / 2;
  const cy = height / 2;
  const halfW = width / 2 - r;
  const halfH = height / 2 - r;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = Math.max(0, Math.abs(x + 0.5 - cx) - halfW);
      const dy = Math.max(0, Math.abs(y + 0.5 - cy) - halfH);
      const dist = Math.hypot(dx, dy);
      if (dist > r + 0.75) out[(y * width + x) * 4 + 3] = 0;
      else if (dist > r - 0.75) {
        const factor = Math.max(0, Math.min(1, (r + 0.75 - dist) / 1.5));
        out[(y * width + x) * 4 + 3] = Math.round(out[(y * width + x) * 4 + 3] * factor);
      }
    }
  }
  return { width, height, data: out };
}

function buildTraySilhouette(spriteImg, size, colorRgba) {
  const fitted = fitOntoCanvas(spriteImg, size, size, {
    padX: Math.max(1, Math.round(size * 0.08)),
    padTop: Math.max(1, Math.round(size * 0.12)),
    padBottom: Math.max(1, Math.round(size * 0.12)),
  });
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const a = fitted.data[i * 4 + 3];
    if (a > 24) {
      out[i * 4] = colorRgba[0];
      out[i * 4 + 1] = colorRgba[1];
      out[i * 4 + 2] = colorRgba[2];
      out[i * 4 + 3] = Math.min(255, Math.round(a * 1.15));
    }
  }
  return { width: size, height: size, data: out };
}

function encodeIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, buf } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }
  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.buf)]);
}

function buildSelfContainedIdleSvg(baseSprite) {
  const b64 = encodePng(baseSprite.width, baseSprite.height, baseSprite.data).toString("base64");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 266 200" width="266" height="200">
  <defs>
    <radialGradient id="orcaGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#00f0ff" stop-opacity="0.30"/>
      <stop offset="100%" stop-color="#009dff" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <style>
    .orca-float { transform-origin: 133px 104px; animation: orcaFloat 3.4s ease-in-out infinite; }
    @keyframes orcaFloat { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-5px); } }
  </style>
  <g id="shadow-js">
    <ellipse cx="133" cy="182" rx="64" ry="8.5" fill="#00e5ff" opacity="0.18"/>
  </g>
  <ellipse cx="133" cy="108" rx="90" ry="52" fill="url(#orcaGlow)"/>
  <g id="body-js">
    <g class="orca-float">
      <image href="data:image/png;base64,${b64}" x="0" y="0" width="266" height="200" preserveAspectRatio="xMidYMid meet"/>
      <g id="eyes-js">
        <circle cx="195" cy="94" r="3.2" fill="#00f0ff" opacity="0.9"/>
        <circle cx="196.2" cy="92.8" r="1.2" fill="#ffffff" opacity="0.95"/>
      </g>
    </g>
  </g>
</svg>
`;
}

function writeThemeJson() {
  const themeJson = {
    schemaVersion: 1,
    name: "Orcamon",
    author: "yogacheung",
    version: "1.0.0",
    description: "Biomechanical cyber-orca desktop companion with glowing cyan circuits and smooth APNG animations",
    customization: { petTint: true },
    viewBox: { x: 0, y: 0, width: 266, height: 200 },
    layout: {
      contentBox: { x: 24, y: 16, width: 218, height: 164 },
      centerX: 133,
      baselineY: 182,
      visibleHeightRatio: 0.42,
      baselineBottomRatio: 0.05,
    },
    eyeTracking: {
      enabled: true,
      states: ["idle"],
      eyeRatioX: 0.73,
      eyeRatioY: 0.47,
      maxOffset: 6,
      bodyScale: 0.35,
      shadowStretch: 0.14,
      shadowShift: 0.28,
      ids: { eyes: "eyes-js", body: "body-js", shadow: "shadow-js" },
      shadowOrigin: "133px 182px",
    },
    states: {
      idle: ["orcamon-idle-follow.svg"],
      roam: ["orcamon-roam.apng"],
      yawning: ["orcamon-yawning.apng"],
      dozing: ["orcamon-dozing.apng"],
      collapsing: ["orcamon-collapsing.apng"],
      thinking: ["orcamon-thinking.apng"],
      working: ["orcamon-working-typing.apng"],
      juggling: ["orcamon-working-juggling.apng"],
      sweeping: ["orcamon-working-sweeping.apng"],
      error: ["orcamon-error.apng"],
      attention: ["orcamon-happy.apng"],
      notification: ["orcamon-notification.apng"],
      carrying: ["orcamon-working-carrying.apng"],
      sleeping: ["orcamon-sleeping.apng"],
      waking: ["orcamon-waking.apng"],
    },
    sleepSequence: { mode: "full" },
    workingTiers: [
      { minSessions: 3, file: "orcamon-working-building.apng" },
      { minSessions: 2, file: "orcamon-working-juggling.apng" },
      { minSessions: 1, file: "orcamon-working-typing.apng" },
    ],
    jugglingTiers: [
      { minSessions: 2, file: "orcamon-working-conducting.apng" },
      { minSessions: 1, file: "orcamon-working-juggling.apng" },
    ],
    idleAnimations: [
      { file: "orcamon-idle-pulse.apng", duration: 4800 },
    ],
    displayHintMap: {
      "clawd-working-building.svg": "orcamon-working-building.apng",
      "clawd-working-typing.svg": "orcamon-working-typing.apng",
      "clawd-headphones-groove.svg": "orcamon-working-juggling.apng",
      "clawd-working-juggling.svg": "orcamon-working-juggling.apng",
      "clawd-working-conducting.svg": "orcamon-working-conducting.apng",
      "clawd-working-thinking.svg": "orcamon-thinking.apng",
      "clawd-working-sweeping.svg": "orcamon-working-sweeping.apng",
      "clawd-working-carrying.svg": "orcamon-working-carrying.apng",
      "clawd-happy.svg": "orcamon-happy.apng",
      "clawd-notification.svg": "orcamon-notification.apng",
      "clawd-error.svg": "orcamon-error.apng",
    },
    hitBoxes: {
      default: { x: 24, y: 18, w: 218, h: 164 },
      sleeping: { x: 24, y: 34, w: 218, h: 148 },
    },
    sleepingHitboxFiles: ["orcamon-sleeping.apng", "orcamon-dozing.apng", "orcamon-collapsing.apng"],
    reactions: {
      drag: { file: "orcamon-react-drag.apng" },
      clickLeft: { file: "orcamon-react-left.apng", duration: 1800 },
      clickRight: { file: "orcamon-react-right.apng", duration: 1800 },
      double: { files: ["orcamon-react-double.apng"], duration: 2200 },
    },
    miniMode: {
      supported: true,
      flipAssets: true,
      offsetRatio: 0.36,
      states: {
        "mini-idle": ["orcamon-mini-idle.apng"],
        "mini-peek": ["orcamon-mini-peek.apng"],
        "mini-working": ["orcamon-mini-typing.apng"],
        "mini-alert": ["orcamon-mini-alert.apng"],
        "mini-happy": ["orcamon-mini-happy.apng"],
        "mini-sleep": ["orcamon-mini-sleep.apng"],
        "mini-enter": ["orcamon-mini-enter.apng"],
        "mini-enter-sleep": ["orcamon-mini-enter-sleep.apng"],
        "mini-crabwalk": ["orcamon-mini-swim.apng"],
      },
      timings: {
        minDisplay: { "mini-alert": 4000, "mini-happy": 4000 },
        autoReturn: { "mini-alert": 4000, "mini-happy": 4000 },
      },
      hitBox: { x: 86, y: 92, w: 94, h: 90 },
    },
  };

  fs.writeFileSync(path.join(THEME_DIR, "theme.json"), `${JSON.stringify(themeJson, null, 2)}\n`, "utf8");
}

function main() {
  // Clean previous theme assets so zero stale/unreferenced files remain
  fs.rmSync(THEME_ASSETS_DIR, { recursive: true, force: true });
  fs.mkdirSync(THEME_ASSETS_DIR, { recursive: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-build-"));
  try {
    const loadPose = (name, src, opts = {}) => {
      const resolved = fs.existsSync(src) ? src : path.join(CHAR_DIR, "orcamon.png");
      const raw = decodeToPngViaSips(resolved, tmpDir, name);
      removeWhiteBackground(raw);
      return fitOntoCanvas(raw, opts.canvasW ?? FRAME_W, opts.canvasH ?? FRAME_H, {
        padX: opts.padX ?? 16,
        padTop: opts.padTop ?? 16,
        padBottom: opts.padBottom ?? 18,
        alignBottom: !!opts.alignBottom,
      });
    };

    // Use the single canonical Orcamon sprite across every state (full-size and 2x Retina Mini)
    // so dragging, sleeping, working, and reactions always show the exact same cyber-orca.
    const sBase = loadPose("base", path.join(CHAR_DIR, "orcamon.png"), {
      padX: 20, padTop: 18, padBottom: 22,
    });
    const sMiniBase = loadPose("mini-base", path.join(CHAR_DIR, "orcamon.png"), {
      canvasW: MINI_W, canvasH: MINI_H, padX: 184, padTop: 188, padBottom: 34, alignBottom: true,
    });

    // 1. Self-contained eye-tracking idle SVG (embedded base64 PNG)
    fs.writeFileSync(
      path.join(THEME_ASSETS_DIR, "orcamon-idle-follow.svg"),
      buildSelfContainedIdleSvg(sBase),
      "utf8"
    );

    const drawFloatingZzz = (b, w, h, ph, baseX, baseY, scale = 1) => {
      const t1 = (ph / (Math.PI * 2)) % 1;
      const t2 = (t1 + 0.5) % 1;
      drawZzz(b, w, h, baseX + t1 * 10 * scale, baseY - t1 * 22 * scale, 7 * scale, Math.round(215 * Math.sin(t1 * Math.PI)));
      drawZzz(b, w, h, baseX + 10 * scale + t2 * 12 * scale, baseY - 6 * scale - t2 * 24 * scale, 9.5 * scale, Math.round(205 * Math.sin(t2 * Math.PI)));
    };

    // 2. Multi-frame transparent APNGs — all derived from canonical sBase / sMiniBase
    //    with smooth 2-joint articulated tail swimming and crisp holographic overlays.
    const apngs = {
      "orcamon-idle-pulse.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 85, swimAmp: 9,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5 }),
        overlay: (b, w, h, ph) => {
          drawCircle(b, w, h, 222, 82 - Math.sin(ph) * 8, 3, 100, 244, 255, 190, 1.5);
          drawCircle(b, w, h, 232, 66 - Math.cos(ph) * 6, 2, 140, 248, 255, 160, 1.2);
        },
      }),
      "orcamon-thinking.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 90, swimAmp: 7,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5, pitch: -0.025 }),
        overlay: (b, w, h, ph) => {
          drawCircle(b, w, h, 198, 34, 14, 0, 229, 255, 210, 2);
          drawCircle(b, w, h, 198 + Math.cos(ph) * 14, 34 + Math.sin(ph) * 14, 3.2, 160, 252, 255, 245);
          drawCircle(b, w, h, 178, 54, 2.5, 0, 229, 255, Math.round(130 + 90 * Math.sin(ph)));
        },
      }),
      "orcamon-working-typing.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 75, swimAmp: 8,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5 }),
        overlay: (b, w, h, ph) => {
          drawRect(b, w, h, 162, 152, 72, 14, 0, 229, 255, 80);
          drawRect(b, w, h, 166, 156, 64, 2, 128, 248, 255, 210);
          drawRect(b, w, h, 174, 142 - Math.abs(Math.sin(ph)) * 10, 14, 2.5, 0, 240, 255, 220);
          drawRect(b, w, h, 196, 138 - Math.abs(Math.cos(ph)) * 10, 18, 2.5, 128, 248, 255, 220);
        },
      }),
      "orcamon-working-building.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 85, swimAmp: 9,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5, pitch: -0.04 }),
        overlay: (b, w, h, ph) => {
          drawHoloCube(b, w, h, 224, 52 + Math.sin(ph) * 4, 16, 220);
          drawHoloCube(b, w, h, 242, 74 - Math.cos(ph) * 3, 11, 180);
          drawSparkle(b, w, h, 212, 34, 5, 128, 248, 255, Math.round(140 + 90 * Math.abs(Math.sin(ph))));
        },
      }),
      "orcamon-working-juggling.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 75, swimAmp: 10,
        motion: (ph) => ({ dy: Math.sin(ph) * 3 }),
        overlay: (b, w, h, ph) => {
          for (let k = 0; k < 3; k++) {
            const a = ph + (k * Math.PI * 2) / 3;
            const ox = 196 + Math.cos(a) * 34;
            const oy = 46 + Math.sin(a) * 18;
            drawHoloOrb(b, w, h, ox, oy, 7.5, 235);
          }
        },
      }),
      "orcamon-working-conducting.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 75, swimAmp: 11,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5, pitch: -0.03 * Math.cos(ph) }),
        overlay: (b, w, h, ph) => {
          drawHoloOrb(b, w, h, 140 + Math.cos(ph) * 78, 86 + Math.sin(ph) * 34, 6.5, 235);
          drawHoloOrb(b, w, h, 140 - Math.cos(ph) * 78, 86 - Math.sin(ph) * 34, 6, 220);
          drawHoloOrb(b, w, h, 140 + Math.cos(ph + 2.1) * 56, 48 + Math.sin(ph + 2.1) * 20, 5, 200);
        },
      }),
      "orcamon-working-sweeping.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 70, swimAmp: 13,
        motion: (ph) => ({ dx: Math.sin(ph) * 3, dy: Math.cos(ph) * 2.5 }),
        overlay: (b, w, h, ph) => {
          const swing = Math.sin(ph) * 0.45;
          drawSweepArc(b, w, h, 78, 118, 52, 2.0 + swing, 4.1 + swing, 210);
          drawSweepArc(b, w, h, 78, 118, 62, 2.2 + swing, 3.8 + swing, 140);
        },
      }),
      "orcamon-working-carrying.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 85, swimAmp: 10,
        motion: (ph) => ({ dy: Math.sin(ph) * 3 }),
        overlay: (b, w, h, ph) => {
          const cy = 44 + Math.sin(ph) * 3.5;
          drawHoloCube(b, w, h, 168, cy, 22, 235);
          drawLine(b, w, h, 152, 74, 158, cy + 10, 0, 240, 255, 160, 1.2);
          drawLine(b, w, h, 184, 72, 178, cy + 10, 0, 240, 255, 160, 1.2);
        },
      }),
      "orcamon-happy.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 70, swimAmp: 13,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 9, pitch: -0.07 * Math.abs(Math.sin(ph)) }),
        overlay: (b, w, h, ph) => {
          const a = Math.round(140 + 115 * Math.abs(Math.sin(ph)));
          drawSparkle(b, w, h, 52, 46, 8, 0, 240, 255, a);
          drawSparkle(b, w, h, 216, 38, 10, 128, 248, 255, a);
        },
      }),
      "orcamon-notification.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 85, swimAmp: 8,
        motion: (ph) => ({ dy: -Math.max(0, Math.sin(ph)) * 5 }),
        overlay: (b, w, h, ph) => {
          const r = 13 + ((ph / (Math.PI * 2)) * 16);
          const pingA = Math.round(220 * (1 - ph / (Math.PI * 2)));
          drawCircle(b, w, h, 204, 36, r, 0, 240, 255, pingA, 2);
          drawCircle(b, w, h, 204, 36, 12, 6, 25, 46, 235);
          drawCircle(b, w, h, 204, 36, 12, 0, 240, 255, 245, 2);
          drawRect(b, w, h, 202, 28, 4, 9, 0, 240, 255, 255);
          drawCircle(b, w, h, 204, 42, 2.2, 0, 240, 255, 255);
        },
      }),
      "orcamon-error.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, swimAmp: 12,
        motion: (ph) => ({ dx: Math.sin(ph * 2) * 3.5, pitch: 0.04 * Math.sin(ph * 2) }),
        glowRgb: [255, 87, 51],
        glowAlpha: 55,
        overlay: (b, w, h, ph) => {
          const pulse = Math.round(180 + 70 * Math.abs(Math.sin(ph)));
          drawCircle(b, w, h, 204, 36, 12, 42, 13, 10, 240);
          drawCircle(b, w, h, 204, 36, 12, 255, 87, 51, pulse, 2);
          drawRect(b, w, h, 202, 28, 4, 9, 255, 112, 67, 255);
          drawCircle(b, w, h, 204, 42, 2.2, 255, 112, 67, 255);
        },
      }),
      "orcamon-yawning.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 130, swimAmp: 5, brightness: 0.92,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5, pitch: -0.075 * Math.max(0, Math.sin(ph)) }),
        overlay: (b, w, h, ph) => {
          const rise = (ph / (Math.PI * 2)) * 18;
          drawCircle(b, w, h, 232, 92 - rise, 3, 120, 244, 255, Math.round(180 * Math.sin((ph / (Math.PI * 2)) * Math.PI)), 1.3);
        },
      }),
      "orcamon-dozing.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 145, swimAmp: 4.5, brightness: 0.86,
        motion: (ph) => ({ dy: 3 + Math.sin(ph) * 2, pitch: 0.03 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 212, 58, 0.9),
      }),
      "orcamon-collapsing.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 105, swimAmp: 4, brightness: 0.88,
        motion: (_ph, i, n) => {
          const t = i / (n - 1);
          return { dy: -2 + t * 9, pitch: t * 0.05 };
        },
      }),
      "orcamon-sleeping.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 150, swimAmp: 4, brightness: 0.80,
        glowAlpha: 22,
        motion: (ph) => ({ dy: 5 + Math.sin(ph) * 1.8, pitch: 0.045 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 210, 56, 1.05),
      }),
      "orcamon-waking.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 90, swimAmp: 9,
        motion: (_ph, i, n) => {
          const t = i / (n - 1);
          return { dy: 7 - t * 9, pitch: 0.04 * (1 - t) - 0.03 * t };
        },
      }),
      "orcamon-roam.apng": buildAnimApng(sBase, {
        frameCount: 16, delayMs: 65, swimAmp: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }),
        overlay: (b, w, h, ph) => {
          const drift = (ph / (Math.PI * 2)) * 20;
          drawCircle(b, w, h, 34 - drift, 124 + Math.sin(ph) * 4, 3.2, 92, 242, 255, 195, 1.4);
          drawCircle(b, w, h, 24 - drift * 0.7, 138 - Math.cos(ph) * 3, 2.2, 140, 248, 255, 165, 1.2);
          drawCircle(b, w, h, 46 - drift * 0.5, 114, 1.8, 180, 252, 255, 145);
        },
      }),
      "orcamon-react-drag.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 60, swimAmp: 15,
        motion: (ph) => ({ dx: Math.sin(ph) * 2.5, dy: Math.cos(ph) * 2.5, pitch: -0.075 + Math.sin(ph) * 0.035 }),
        overlay: (b, w, h, ph) => {
          drawCircle(b, w, h, 36, 128 - Math.sin(ph) * 8, 2.5, 110, 245, 255, 185, 1.2);
          drawCircle(b, w, h, 26, 146 + Math.cos(ph) * 6, 2.0, 150, 250, 255, 165, 1.1);
        },
      }),
      "orcamon-react-left.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, swimAmp: 12,
        motion: (ph) => ({ dx: -Math.abs(Math.sin(ph)) * 8, pitch: 0.05 * Math.sin(ph) }),
      }),
      "orcamon-react-right.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, swimAmp: 12,
        motion: (ph) => ({ dx: Math.abs(Math.sin(ph)) * 8, pitch: -0.05 * Math.sin(ph) }),
      }),
      "orcamon-react-double.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 65, swimAmp: 14,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 14, pitch: -0.11 * Math.sin(ph) }),
        overlay: (b, w, h, ph) => {
          const a = Math.round(150 + 100 * Math.abs(Math.sin(ph)));
          drawSparkle(b, w, h, 133, 24, 9, 0, 240, 255, a);
          drawSparkle(b, w, h, 212, 42, 6, 140, 248, 255, a);
        },
      }),
      "orcamon-mini-idle.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 105, swimAmp: 8, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 3 }),
      }),
      "orcamon-mini-peek.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 110, swimAmp: 7, glowAlpha: 14,
        motion: (ph) => ({ dy: 12 - Math.abs(Math.sin(ph)) * 14, pitch: -0.05 * Math.abs(Math.sin(ph)) }),
      }),
      "orcamon-mini-typing.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 85, swimAmp: 8, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 3 }),
      }),
      "orcamon-mini-alert.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 85, swimAmp: 10, glowAlpha: 14,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 8 }),
        overlay: (b, w, h) => {
          drawCircle(b, w, h, 344, 178, 14, 6, 25, 46, 235);
          drawCircle(b, w, h, 344, 178, 14, 0, 240, 255, 245, 2.4);
          drawRect(b, w, h, 341.5, 169, 5, 10, 0, 240, 255, 255);
          drawCircle(b, w, h, 344, 184, 2.6, 0, 240, 255, 255);
        },
      }),
      "orcamon-mini-happy.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 85, swimAmp: 11, glowAlpha: 14,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 10, pitch: -0.06 * Math.abs(Math.sin(ph)) }),
        overlay: (b, w, h) => drawSparkle(b, w, h, 348, 174, 10, 0, 240, 255, 240),
      }),
      "orcamon-mini-sleep.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 150, swimAmp: 4, brightness: 0.80, glowAlpha: 10,
        motion: (ph) => ({ dy: 4 + Math.sin(ph) * 2.5, pitch: 0.04 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 326, 212, 1.35),
      }),
      "orcamon-mini-enter.apng": buildAnimApng(sMiniBase, {
        frameCount: 8, delayMs: 95, numPlays: 1, swimAmp: 10, glowAlpha: 12,
        motion: (_ph, i, n) => ({ dy: 34 - (i / (n - 1)) * 34 }),
      }),
      "orcamon-mini-enter-sleep.apng": buildAnimApng(sMiniBase, {
        frameCount: 8, delayMs: 105, numPlays: 1, swimAmp: 5, brightness: 0.84, glowAlpha: 10,
        motion: (_ph, i, n) => ({ dy: 30 - (i / (n - 1)) * 30, pitch: 0.03 }),
      }),
      "orcamon-mini-swim.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 75, swimAmp: 13, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }),
      }),
    };

    for (const [filename, buf] of Object.entries(apngs)) {
      fs.writeFileSync(path.join(THEME_ASSETS_DIR, filename), buf);
    }

    writeThemeJson();

    // 3. OS & Brand Icons
    const appIconSrc = fs.existsSync(path.join(POSES_DIR, "orcamon-app-icon.jpg"))
      ? path.join(POSES_DIR, "orcamon-app-icon.jpg")
      : path.join(CHAR_DIR, "orcamon.png");
    const appIconRaw = decodeToPngViaSips(appIconSrc, tmpDir, "app-icon-raw");

    const icon512 = applySquircleMask(resizeBilinear(appIconRaw, 512, 512), 0.22);
    const icon256 = applySquircleMask(resizeBilinear(appIconRaw, 256, 256), 0.22);
    const icon128 = applySquircleMask(resizeBilinear(appIconRaw, 128, 128), 0.22);
    const icon64 = applySquircleMask(resizeBilinear(appIconRaw, 64, 64), 0.22);
    const icon48 = applySquircleMask(resizeBilinear(appIconRaw, 48, 48), 0.22);
    const icon32 = applySquircleMask(resizeBilinear(appIconRaw, 32, 32), 0.22);
    const icon16 = applySquircleMask(resizeBilinear(appIconRaw, 16, 16), 0.22);

    writePng(path.join(ASSETS_DIR, "icon.png"), 512, 512, icon512.data);
    writePng(path.join(ASSETS_DIR, "dock-icon.png"), 512, 512, icon512.data);
    writePng(path.join(ICONS_DIR, "512x512.png"), 512, 512, icon512.data);
    writePng(path.join(ICONS_DIR, "256x256.png"), 256, 256, icon256.data);
    writePng(path.join(ICONS_DIR, "128x128.png"), 128, 128, icon128.data);
    writePng(path.join(ICONS_DIR, "64x64.png"), 64, 64, icon64.data);
    writePng(path.join(ICONS_DIR, "48x48.png"), 48, 48, icon48.data);
    writePng(path.join(ICONS_DIR, "32x32.png"), 32, 32, icon32.data);
    writePng(path.join(ICONS_DIR, "16x16.png"), 16, 16, icon16.data);

    const icoBuf = encodeIco([
      { size: 16, buf: encodePng(16, 16, icon16.data) },
      { size: 32, buf: encodePng(32, 32, icon32.data) },
      { size: 48, buf: encodePng(48, 48, icon48.data) },
      { size: 256, buf: encodePng(256, 256, icon256.data) },
    ]);
    fs.writeFileSync(path.join(ASSETS_DIR, "icon.ico"), icoBuf);

    const tray22 = buildTraySilhouette(sBase, 22, [0, 0, 0]);
    const tray44 = buildTraySilhouette(sBase, 44, [0, 0, 0]);
    const trayFlash22 = buildTraySilhouette(sBase, 22, [0, 229, 255]);
    const trayFlashTpl22 = buildTraySilhouette(sBase, 22, [0, 0, 0]);
    const trayFlashTpl44 = buildTraySilhouette(sBase, 44, [0, 0, 0]);

    writePng(path.join(ASSETS_DIR, "tray-iconTemplate.png"), 22, 22, tray22.data);
    writePng(path.join(ASSETS_DIR, "tray-iconTemplate@2x.png"), 44, 44, tray44.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flash.png"), 22, 22, trayFlash22.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flashTemplate.png"), 22, 22, trayFlashTpl22.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flashTemplate@2x.png"), 44, 44, trayFlashTpl44.data);

    console.log(`Built 1 self-contained idle SVG, ${Object.keys(apngs).length} animated APNGs, theme.json, and all OS/tray icons.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
