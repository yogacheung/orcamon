#!/usr/bin/env node
"use strict";

/**
 * build-arceus-assets.mjs
 *
 * Deterministic animation pipeline for the Arceus desktop companion theme:
 * - Self-contained `arceus-idle-follow.svg` (embedded base64 PNG + #eyes-js,
 *   #body-js, #shadow-js, pulsing golden-emerald celestial aura).
 * - 30 smooth multi-frame transparent APNGs (`arceus-*.apng`) with flowing
 *   celestial tail & mane ripple, buoyant levitation pitch, orbiting Judgment
 *   elemental orbs, golden creation cubes, and 2x Retina Mini Mode sprites.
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

const SRC_IMAGE = path.join(ROOT, "character", "arceus.png");
const THEME_DIR = path.join(ROOT, "themes", "arceus");
const THEME_ASSETS_DIR = path.join(THEME_DIR, "assets");

const FRAME_W = 266;
const FRAME_H = 200;
const MINI_W = 532;
const MINI_H = 400;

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
    const { data, delayMs = 85 } = frames[i];
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt32BE(0, 12);
    fctl.writeUInt32BE(0, 16);
    fctl.writeUInt16BE(Math.max(10, Math.round(delayMs)), 20);
    fctl.writeUInt16BE(1000, 22);
    fctl[24] = 1;
    fctl[25] = 0;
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
    return (r > 238 && g > 238 && b > 236 && sat < 20) || (r > 248 && g > 248 && b > 248);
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
  // Soften 1px anti-aliased white border halo
  const alphaCopy = new Uint8Array(n);
  for (let i = 0; i < n; i++) alphaCopy[i] = data[i * 4 + 3];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (alphaCopy[idx] === 0) continue;
      if (alphaCopy[idx - 1] && alphaCopy[idx + 1] && alphaCopy[idx - width] && alphaCopy[idx + width]) continue;
      const p = idx * 4;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      if (lum > 225) {
        const factor = Math.max(0, Math.min(1, (250 - lum) / 35));
        data[p + 3] = Math.round(data[p + 3] * factor);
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

function cropImage(src, box) {
  const out = new Uint8Array(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const srcStart = ((box.y + y) * src.width + box.x) * 4;
    out.set(src.data.subarray(srcStart, srcStart + box.w * 4), y * box.w * 4);
  }
  return { width: box.w, height: box.h, data: out };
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

function fitOntoCanvas(src, canvasW, canvasH, { padX = 20, padTop = 18, padBottom = 20, alignBottom = false } = {}) {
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

function drawLine(buf, w, h, x0, y0, x1, y1, r, g, b, alpha, thickness = 1.4) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    drawCircle(buf, w, h, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thickness * 0.5, r, g, b, alpha);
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

function drawZzz(buf, w, h, x, y, size, alpha) {
  if (alpha <= 2) return;
  const th = Math.max(1.4, size * 0.22);
  drawLine(buf, w, h, x, y, x + size, y, 255, 224, 120, alpha, th);
  drawLine(buf, w, h, x + size, y, x, y + size, 245, 196, 72, alpha, th);
  drawLine(buf, w, h, x, y + size, x + size, y + size, 255, 224, 120, alpha, th);
}

function drawJudgmentOrb(buf, w, h, cx, cy, radius, rgb, alpha) {
  drawCircle(buf, w, h, cx, cy, radius * 1.65, rgb[0], rgb[1], rgb[2], Math.round(alpha * 0.26));
  drawCircle(buf, w, h, cx, cy, radius, rgb[0], rgb[1], rgb[2], Math.round(alpha * 0.85));
  drawCircle(buf, w, h, cx, cy, radius * 0.48, 255, 255, 255, Math.round(alpha * 0.92));
}

function drawCreationPlate(buf, w, h, cx, cy, size, alpha) {
  const hs = size * 0.5;
  const dx = size * 0.34;
  const dy = size * 0.22;
  drawRect(buf, w, h, cx - hs, cy - hs, size, size, 245, 200, 72, Math.round(alpha * 0.22));
  const f = [[cx - hs, cy - hs], [cx + hs, cy - hs], [cx + hs, cy + hs], [cx - hs, cy + hs]];
  const b = f.map(([x, y]) => [x + dx, y - dy]);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    drawLine(buf, w, h, f[i][0], f[i][1], f[j][0], f[j][1], 255, 218, 96, alpha, 1.4);
    drawLine(buf, w, h, b[i][0], b[i][1], b[j][0], b[j][1], 72, 232, 152, Math.round(alpha * 0.78), 1.2);
    drawLine(buf, w, h, f[i][0], f[i][1], b[i][0], b[i][1], 255, 228, 130, Math.round(alpha * 0.8), 1.2);
  }
}

function drawSweepArc(buf, w, h, cx, cy, radius, startAng, endAng, alpha) {
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = startAng + (endAng - startAng) * t;
    const fade = Math.sin(t * Math.PI);
    drawCircle(buf, w, h, cx + Math.cos(ang) * radius, cy + Math.sin(ang) * radius, 2.3 * fade + 0.6, 255, 216, 92, Math.round(alpha * fade));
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

function renderArceusFrame(
  sprite,
  {
    dx = 0,
    dy = 0,
    extraPitch = 0,
    brightness = 1,
    flowAmp = 0,
    phase = 0,
    bounds = null,
    glowRgb = [255, 212, 82],
    glowAlpha = 36,
    auraPulse = 0,
    overlay = null,
  } = {}
) {
  const w = sprite.width;
  const h = sprite.height;
  const out = new Uint8Array(w * h * 4);
  const sxScale = w / FRAME_W;
  const syScale = h / FRAME_H;
  const box = bounds || getOpaqueBounds(sprite);

  // Soft quadratic radial celestial glow aura behind the wheel (no hard edge)
  if (auraPulse > 0) {
    const wheelCx = box.x + box.w * 0.45 + dx;
    const wheelCy = box.y + box.h * 0.56 + dy;
    const auraR = box.w * (0.42 + 0.05 * Math.sin(phase));
    const peakA = auraPulse * (0.75 + 0.25 * Math.sin(phase));
    const x0 = Math.max(0, Math.floor(wheelCx - auraR));
    const x1 = Math.min(w - 1, Math.ceil(wheelCx + auraR));
    const y0 = Math.max(0, Math.floor(wheelCy - auraR));
    const y1 = Math.min(h - 1, Math.ceil(wheelCy + auraR));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const t = Math.hypot(x - wheelCx, y - wheelCy) / auraR;
        if (t >= 1) continue;
        const falloff = (1 - t) * (1 - t);
        blendPixel(out, w, h, x, y, glowRgb[0], glowRgb[1], glowRgb[2], Math.round(peakA * falloff));
      }
    }
  }

  // Soft floating shadow ellipse
  const shCx = 133 * sxScale;
  const shCy = 185 * syScale;
  const shRx = (56 - dy * 0.7) * sxScale;
  const shRy = 6.5 * syScale;
  for (let y = Math.round(177 * syScale); y <= Math.round(193 * syScale); y++) {
    for (let x = Math.round(70 * sxScale); x <= Math.round(196 * sxScale); x++) {
      const nx = (x - shCx) / Math.max(1, shRx);
      const ny = (y - shCy) / shRy;
      const d = nx * nx + ny * ny;
      if (d < 1) {
        blendPixel(out, w, h, x, y, glowRgb[0], glowRgb[1], glowRgb[2], Math.round((1 - d) * glowAlpha));
      }
    }
  }

  // Articulated celestial hover + flowing tail & mane ripple
  const bodyCx = box.x + box.w * 0.55;
  const bodyCy = box.y + box.h * 0.52;
  const tailCx = box.x + box.w * 0.27;
  const tailCy = box.y + box.h * 0.48;
  const bodyAngle = extraPitch + (flowAmp > 0 ? 0.032 * (flowAmp / 10) * Math.sin(phase) : 0);
  const tailAngle = flowAmp > 0 ? 0.16 * (flowAmp / 10) * Math.sin(phase - 0.5) : 0;
  const cosBody = Math.cos(-bodyAngle);
  const sinBody = Math.sin(-bodyAngle);
  const invW = 1 / Math.max(1, box.w);
  const invH = 1 / Math.max(1, box.h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tx = x - dx;
      const ty = y - dy;
      const [bx, by] = Math.abs(bodyAngle) > 0.0005
        ? rotateAround(tx, ty, bodyCx, bodyCy, cosBody, sinBody)
        : [tx, ty];

      let sx = bx;
      let sy = by;
      if (flowAmp > 0) {
        const u = (bx - box.x) * invW;
        const v = (by - box.y) * invH;
        // 1. Flowing tail on left (u < 0.30, v in [0.30, 0.62])
        if (u < 0.30 && v > 0.26 && v < 0.66) {
          const wTail = smoothstep(0.30, 0.08, u) * smoothstep(0.26, 0.36, v) * smoothstep(0.66, 0.54, v);
          if (wTail > 0.001) {
            const a = -wTail * tailAngle;
            [sx, sy] = rotateAround(bx, by, tailCx, tailCy, Math.cos(a), Math.sin(a));
          }
        }
        // 2. Flowing white mane & head crest (u in [0.34, 0.64], v in [0.06, 0.36])
        if (u > 0.32 && u < 0.66 && v > 0.04 && v < 0.38) {
          const wMane = smoothstep(0.66, 0.42, u) * smoothstep(0.32, 0.40, u) * smoothstep(0.38, 0.26, v);
          if (wMane > 0.001) {
            sy -= wMane * flowAmp * 0.42 * syScale * Math.sin(phase - u * 5.0);
          }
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

  if (overlay) overlay(out, w, h);
  return out;
}

function buildAnimApng(
  sprite,
  { frameCount = 12, delayMs = 80, numPlays = 0, flowAmp = 7, brightness = 1, auraPulse = 22, motion, glowRgb, glowAlpha, overlay }
) {
  const bounds = getOpaqueBounds(sprite);
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const phase = (i / frameCount) * Math.PI * 2;
    const { dx = 0, dy = 0, pitch = 0 } = motion ? motion(phase, i, frameCount) : {};
    const data = renderArceusFrame(sprite, {
      dx,
      dy,
      extraPitch: pitch,
      brightness,
      flowAmp,
      phase,
      bounds,
      glowRgb,
      glowAlpha,
      auraPulse,
      overlay: overlay ? (buf, w, h) => overlay(buf, w, h, phase, i, frameCount) : null,
    });
    frames.push({ data, delayMs });
  }
  return encodeApng(sprite.width, sprite.height, frames, { numPlays });
}

function buildSelfContainedIdleSvg(baseSprite) {
  const b64 = encodePng(baseSprite.width, baseSprite.height, baseSprite.data).toString("base64");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 266 200" width="266" height="200">
  <defs>
    <radialGradient id="arceusAura" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffe066" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#38e896" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#ffd452" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <style>
    .arceus-float { transform-origin: 133px 104px; animation: arceusFloat 3.0s ease-in-out infinite; }
    .arceus-aura { transform-origin: 126px 110px; animation: arceusAuraPulse 3.0s ease-in-out infinite; }
    @keyframes arceusFloat { 0%, 100% { transform: translateY(0px) rotate(0deg); } 50% { transform: translateY(-6px) rotate(-1.2deg); } }
    @keyframes arceusAuraPulse { 0%, 100% { opacity: 0.65; transform: scale(0.96); } 50% { opacity: 1; transform: scale(1.06); } }
  </style>
  <g id="shadow-js">
    <ellipse cx="133" cy="184" rx="58" ry="7.5" fill="#ffd452" opacity="0.22"/>
  </g>
  <ellipse class="arceus-aura" cx="126" cy="110" rx="76" ry="54" fill="url(#arceusAura)"/>
  <g id="body-js">
    <g class="arceus-float">
      <image href="data:image/png;base64,${b64}" x="0" y="0" width="266" height="200" preserveAspectRatio="xMidYMid meet"/>
      <g id="eyes-js">
        <circle cx="177" cy="60" r="2.2" fill="#ff3b5c" opacity="0.92"/>
        <circle cx="177.7" cy="59.4" r="0.85" fill="#ffffff" opacity="0.95"/>
      </g>
    </g>
  </g>
</svg>
`;
}

function writeThemeJson() {
  const themeJson = {
    schemaVersion: 1,
    name: "Arceus",
    author: "yogacheung",
    version: "1.0.0",
    description: "Celestial white-and-gold mythical companion with radiant aura, flowing mane/tail, and orbiting Judgment orbs",
    customization: { petTint: true },
    viewBox: { x: 0, y: 0, width: 266, height: 200 },
    layout: {
      contentBox: { x: 24, y: 14, width: 218, height: 170 },
      centerX: 133,
      baselineY: 184,
      visibleHeightRatio: 0.44,
      baselineBottomRatio: 0.05,
    },
    eyeTracking: {
      enabled: true,
      states: ["idle"],
      eyeRatioX: 0.665,
      eyeRatioY: 0.30,
      maxOffset: 4.5,
      bodyScale: 0.32,
      shadowStretch: 0.14,
      shadowShift: 0.26,
      ids: { eyes: "eyes-js", body: "body-js", shadow: "shadow-js" },
      shadowOrigin: "133px 184px",
    },
    states: {
      idle: ["arceus-idle-follow.svg"],
      roam: ["arceus-roam.apng"],
      yawning: ["arceus-yawning.apng"],
      dozing: ["arceus-dozing.apng"],
      collapsing: ["arceus-collapsing.apng"],
      thinking: ["arceus-thinking.apng"],
      working: ["arceus-working-typing.apng"],
      juggling: ["arceus-working-juggling.apng"],
      sweeping: ["arceus-working-sweeping.apng"],
      error: ["arceus-error.apng"],
      attention: ["arceus-happy.apng"],
      notification: ["arceus-notification.apng"],
      carrying: ["arceus-working-carrying.apng"],
      sleeping: ["arceus-sleeping.apng"],
      waking: ["arceus-waking.apng"],
    },
    sleepSequence: { mode: "full" },
    workingTiers: [
      { minSessions: 3, file: "arceus-working-building.apng" },
      { minSessions: 2, file: "arceus-working-juggling.apng" },
      { minSessions: 1, file: "arceus-working-typing.apng" },
    ],
    jugglingTiers: [
      { minSessions: 2, file: "arceus-working-conducting.apng" },
      { minSessions: 1, file: "arceus-working-juggling.apng" },
    ],
    idleAnimations: [
      { file: "arceus-idle-pulse.apng", duration: 4800 },
    ],
    hitBoxes: {
      default: { x: 24, y: 16, w: 218, h: 168 },
      sleeping: { x: 24, y: 32, w: 218, h: 152 },
    },
    sleepingHitboxFiles: ["arceus-sleeping.apng", "arceus-dozing.apng", "arceus-collapsing.apng"],
    reactions: {
      drag: { file: "arceus-react-drag.apng" },
      clickLeft: { file: "arceus-react-left.apng", duration: 1800 },
      clickRight: { file: "arceus-react-right.apng", duration: 1800 },
      double: { files: ["arceus-react-double.apng"], duration: 2200 },
    },
    miniMode: {
      supported: true,
      flipAssets: true,
      offsetRatio: 0.36,
      states: {
        "mini-idle": ["arceus-mini-idle.apng"],
        "mini-peek": ["arceus-mini-peek.apng"],
        "mini-working": ["arceus-mini-typing.apng"],
        "mini-alert": ["arceus-mini-alert.apng"],
        "mini-happy": ["arceus-mini-happy.apng"],
        "mini-sleep": ["arceus-mini-sleep.apng"],
        "mini-enter": ["arceus-mini-enter.apng"],
        "mini-enter-sleep": ["arceus-mini-enter-sleep.apng"],
        "mini-crabwalk": ["arceus-mini-swim.apng"],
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
  fs.rmSync(THEME_ASSETS_DIR, { recursive: true, force: true });
  fs.mkdirSync(THEME_ASSETS_DIR, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "arceus-build-"));
  try {
    const raw = removeWhiteBackground(decodeToPngViaSips(SRC_IMAGE, tmpDir, "arceus-raw"));
    const sBase = fitOntoCanvas(raw, FRAME_W, FRAME_H, { padX: 22, padTop: 16, padBottom: 20 });
    const sMiniBase = fitOntoCanvas(raw, MINI_W, MINI_H, {
      padX: 184, padTop: 184, padBottom: 34, alignBottom: true,
    });

    fs.writeFileSync(
      path.join(THEME_ASSETS_DIR, "arceus-idle-follow.svg"),
      buildSelfContainedIdleSvg(sBase),
      "utf8"
    );

    const drawFloatingZzz = (b, w, h, ph, baseX, baseY, scale = 1) => {
      const t1 = (ph / (Math.PI * 2)) % 1;
      const t2 = (t1 + 0.5) % 1;
      drawZzz(b, w, h, baseX + t1 * 10 * scale, baseY - t1 * 22 * scale, 7 * scale, Math.round(215 * Math.sin(t1 * Math.PI)));
      drawZzz(b, w, h, baseX + 10 * scale + t2 * 12 * scale, baseY - 6 * scale - t2 * 24 * scale, 9.5 * scale, Math.round(205 * Math.sin(t2 * Math.PI)));
    };

    const apngs = {
      "arceus-idle-pulse.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 80, flowAmp: 9, auraPulse: 34,
        motion: (ph) => ({ dy: Math.sin(ph) * 4.5, pitch: -0.025 * Math.sin(ph) }),
        overlay: (b, w, h, ph) => {
          drawSparkle(b, w, h, 64, 52 - Math.sin(ph) * 7, 7, 255, 224, 96, Math.round(150 + 95 * Math.abs(Math.sin(ph))));
          drawSparkle(b, w, h, 214, 44 - Math.cos(ph) * 6, 6, 72, 236, 156, Math.round(140 + 95 * Math.abs(Math.cos(ph))));
        },
      }),
      "arceus-thinking.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 85, flowAmp: 7, auraPulse: 28,
        motion: (ph) => ({ dy: Math.sin(ph) * 4, pitch: -0.03 }),
        overlay: (b, w, h, ph) => {
          drawCircle(b, w, h, 206, 30, 13, 255, 212, 82, 215, 2);
          drawJudgmentOrb(b, w, h, 206 + Math.cos(ph) * 13, 30 + Math.sin(ph) * 13, 3.6, [72, 238, 156], 245);
          drawCircle(b, w, h, 186, 48, 2.5, 255, 216, 92, Math.round(130 + 95 * Math.sin(ph)));
        },
      }),
      "arceus-working-typing.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 75, flowAmp: 8, auraPulse: 28,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }),
        overlay: (b, w, h, ph) => {
          drawRect(b, w, h, 174, 152, 66, 12, 255, 212, 82, 75);
          drawRect(b, w, h, 178, 156, 58, 2, 255, 234, 150, 220);
          drawRect(b, w, h, 184, 142 - Math.abs(Math.sin(ph)) * 10, 14, 2.5, 255, 218, 96, 230);
          drawRect(b, w, h, 206, 138 - Math.abs(Math.cos(ph)) * 10, 18, 2.5, 72, 236, 156, 225);
        },
      }),
      "arceus-working-building.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 80, flowAmp: 9, auraPulse: 32,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5, pitch: -0.04 }),
        overlay: (b, w, h, ph) => {
          drawCreationPlate(b, w, h, 222, 48 + Math.sin(ph) * 4, 16, 230);
          drawCreationPlate(b, w, h, 240, 72 - Math.cos(ph) * 3, 11, 190);
          drawSparkle(b, w, h, 210, 30, 6, 255, 224, 108, Math.round(150 + 95 * Math.abs(Math.sin(ph))));
        },
      }),
      "arceus-working-juggling.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 70, flowAmp: 10, auraPulse: 34,
        motion: (ph) => ({ dy: Math.sin(ph) * 4 }),
        overlay: (b, w, h, ph) => {
          const colors = [[255, 214, 78], [64, 236, 152], [96, 216, 255]];
          for (let k = 0; k < 3; k++) {
            const a = ph + (k * Math.PI * 2) / 3;
            drawJudgmentOrb(b, w, h, 196 + Math.cos(a) * 34, 48 + Math.sin(a) * 18, 6.2, colors[k], 240);
          }
        },
      }),
      "arceus-working-conducting.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 70, flowAmp: 11, auraPulse: 36,
        motion: (ph) => ({ dy: Math.sin(ph) * 4.5, pitch: -0.035 * Math.cos(ph) }),
        overlay: (b, w, h, ph) => {
          drawJudgmentOrb(b, w, h, 136 + Math.cos(ph) * 82, 86 + Math.sin(ph) * 34, 6.2, [255, 214, 78], 240);
          drawJudgmentOrb(b, w, h, 136 - Math.cos(ph) * 82, 86 - Math.sin(ph) * 34, 5.8, [64, 236, 152], 230);
          drawJudgmentOrb(b, w, h, 136 + Math.cos(ph + 2.1) * 60, 44 + Math.sin(ph + 2.1) * 18, 5.0, [255, 118, 156], 220);
        },
      }),
      "arceus-working-sweeping.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 70, flowAmp: 13, auraPulse: 32,
        motion: (ph) => ({ dx: Math.sin(ph) * 3.5, dy: Math.cos(ph) * 3 }),
        overlay: (b, w, h, ph) => {
          const swing = Math.sin(ph) * 0.45;
          drawSweepArc(b, w, h, 84, 110, 52, 2.0 + swing, 4.1 + swing, 220);
          drawSweepArc(b, w, h, 84, 110, 62, 2.2 + swing, 3.8 + swing, 145);
        },
      }),
      "arceus-working-carrying.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 80, flowAmp: 9, auraPulse: 30,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }),
        overlay: (b, w, h, ph) => {
          const cy = 36 + Math.sin(ph) * 3.5;
          drawCreationPlate(b, w, h, 112, cy, 20, 235);
          drawLine(b, w, h, 98, 68, 104, cy + 9, 255, 220, 96, 165, 1.2);
          drawLine(b, w, h, 126, 68, 120, cy + 9, 72, 236, 156, 165, 1.2);
        },
      }),
      "arceus-happy.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 65, flowAmp: 13, auraPulse: 42,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 11, pitch: -0.075 * Math.abs(Math.sin(ph)) }),
        overlay: (b, w, h, ph) => {
          const a = Math.round(145 + 110 * Math.abs(Math.sin(ph)));
          drawSparkle(b, w, h, 52, 42, 9, 255, 220, 88, a);
          drawSparkle(b, w, h, 218, 36, 10, 72, 238, 156, a);
        },
      }),
      "arceus-notification.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 80, flowAmp: 8, auraPulse: 30,
        motion: (ph) => ({ dy: -Math.max(0, Math.sin(ph)) * 6 }),
        overlay: (b, w, h, ph) => {
          const r = 13 + (ph / (Math.PI * 2)) * 16;
          const pingA = Math.round(225 * (1 - ph / (Math.PI * 2)));
          drawCircle(b, w, h, 212, 34, r, 255, 214, 78, pingA, 2);
          drawCircle(b, w, h, 212, 34, 12, 32, 26, 10, 235);
          drawCircle(b, w, h, 212, 34, 12, 255, 218, 92, 245, 2);
          drawRect(b, w, h, 210, 26, 4, 9, 255, 228, 120, 255);
          drawCircle(b, w, h, 212, 40, 2.2, 255, 228, 120, 255);
        },
      }),
      "arceus-error.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, flowAmp: 12, auraPulse: 24,
        motion: (ph) => ({ dx: Math.sin(ph * 2) * 3.5, pitch: 0.045 * Math.sin(ph * 2) }),
        glowRgb: [255, 87, 51],
        glowAlpha: 52,
        overlay: (b, w, h, ph) => {
          const pulse = Math.round(180 + 70 * Math.abs(Math.sin(ph)));
          drawCircle(b, w, h, 212, 34, 12, 42, 13, 10, 240);
          drawCircle(b, w, h, 212, 34, 12, 255, 87, 51, pulse, 2);
          drawRect(b, w, h, 210, 26, 4, 9, 255, 112, 67, 255);
          drawCircle(b, w, h, 212, 40, 2.2, 255, 112, 67, 255);
        },
      }),
      "arceus-yawning.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 125, flowAmp: 5, brightness: 0.92, auraPulse: 16,
        motion: (ph) => ({ dy: Math.sin(ph) * 2.5, pitch: -0.065 * Math.max(0, Math.sin(ph)) }),
        overlay: (b, w, h, ph) => {
          const rise = (ph / (Math.PI * 2)) * 18;
          drawCircle(b, w, h, 222, 76 - rise, 3, 255, 224, 120, Math.round(180 * Math.sin((ph / (Math.PI * 2)) * Math.PI)), 1.3);
        },
      }),
      "arceus-dozing.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 140, flowAmp: 4, brightness: 0.86, auraPulse: 12,
        motion: (ph) => ({ dy: 3 + Math.sin(ph) * 2, pitch: 0.03 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 210, 48, 0.9),
      }),
      "arceus-collapsing.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 105, flowAmp: 4, brightness: 0.88, auraPulse: 12,
        motion: (_ph, i, n) => {
          const t = i / (n - 1);
          return { dy: -2 + t * 9, pitch: t * 0.05 };
        },
      }),
      "arceus-sleeping.apng": buildAnimApng(sBase, {
        frameCount: 12, delayMs: 145, flowAmp: 4, brightness: 0.80, auraPulse: 10, glowAlpha: 20,
        motion: (ph) => ({ dy: 5 + Math.sin(ph) * 1.8, pitch: 0.045 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 208, 46, 1.05),
      }),
      "arceus-waking.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 85, flowAmp: 9, auraPulse: 32,
        motion: (_ph, i, n) => {
          const t = i / (n - 1);
          return { dy: 7 - t * 9, pitch: 0.04 * (1 - t) - 0.03 * t };
        },
      }),
      "arceus-roam.apng": buildAnimApng(sBase, {
        frameCount: 16, delayMs: 60, flowAmp: 14, auraPulse: 34,
        motion: (ph) => ({ dy: Math.sin(ph) * 5, pitch: -0.045 * Math.cos(ph) }),
        overlay: (b, w, h, ph) => {
          const drift = (ph / (Math.PI * 2)) * 22;
          drawSparkle(b, w, h, 38 - drift, 108 + Math.sin(ph) * 5, 5, 255, 220, 96, 205);
          drawCircle(b, w, h, 26 - drift * 0.7, 124 - Math.cos(ph) * 4, 2.4, 72, 238, 156, 180);
          drawCircle(b, w, h, 48 - drift * 0.5, 92, 1.8, 255, 238, 160, 165);
        },
      }),
      "arceus-react-drag.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 60, flowAmp: 14, auraPulse: 36,
        motion: (ph) => ({ dx: Math.sin(ph) * 2.5, dy: Math.cos(ph) * 3, pitch: -0.07 + Math.sin(ph) * 0.04 }),
        overlay: (b, w, h, ph) => {
          drawSparkle(b, w, h, 44, 118 - Math.sin(ph) * 8, 5, 255, 224, 102, 200);
          drawSparkle(b, w, h, 218, 62 + Math.cos(ph) * 6, 4.5, 72, 238, 156, 185);
        },
      }),
      "arceus-react-left.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, flowAmp: 12, auraPulse: 32,
        motion: (ph) => ({ dx: -Math.abs(Math.sin(ph)) * 9, pitch: 0.05 * Math.sin(ph) }),
      }),
      "arceus-react-right.apng": buildAnimApng(sBase, {
        frameCount: 10, delayMs: 70, flowAmp: 12, auraPulse: 32,
        motion: (ph) => ({ dx: Math.abs(Math.sin(ph)) * 9, pitch: -0.05 * Math.sin(ph) }),
      }),
      "arceus-react-double.apng": buildAnimApng(sBase, {
        frameCount: 14, delayMs: 65, flowAmp: 14, auraPulse: 44,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 15, pitch: -0.10 * Math.sin(ph) }),
        overlay: (b, w, h, ph) => {
          const a = Math.round(150 + 100 * Math.abs(Math.sin(ph)));
          drawSparkle(b, w, h, 133, 22, 9, 255, 224, 96, a);
          drawSparkle(b, w, h, 214, 42, 7, 72, 238, 156, a);
        },
      }),
      "arceus-mini-idle.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 95, flowAmp: 8, auraPulse: 24, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 4 }),
      }),
      "arceus-mini-peek.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 100, flowAmp: 7, auraPulse: 20, glowAlpha: 14,
        motion: (ph) => ({ dy: 12 - Math.abs(Math.sin(ph)) * 14, pitch: -0.05 * Math.abs(Math.sin(ph)) }),
      }),
      "arceus-mini-typing.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 80, flowAmp: 8, auraPulse: 24, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }),
      }),
      "arceus-mini-alert.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 85, flowAmp: 10, auraPulse: 26, glowAlpha: 14,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 8 }),
        overlay: (b, w, h) => {
          drawCircle(b, w, h, 344, 178, 14, 32, 26, 10, 235);
          drawCircle(b, w, h, 344, 178, 14, 255, 218, 92, 245, 2.4);
          drawRect(b, w, h, 341.5, 169, 5, 10, 255, 228, 120, 255);
          drawCircle(b, w, h, 344, 184, 2.6, 255, 228, 120, 255);
        },
      }),
      "arceus-mini-happy.apng": buildAnimApng(sMiniBase, {
        frameCount: 10, delayMs: 80, flowAmp: 11, auraPulse: 32, glowAlpha: 14,
        motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 10, pitch: -0.06 * Math.abs(Math.sin(ph)) }),
        overlay: (b, w, h) => drawSparkle(b, w, h, 348, 174, 10, 255, 220, 96, 240),
      }),
      "arceus-mini-sleep.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 145, flowAmp: 4, brightness: 0.80, auraPulse: 10, glowAlpha: 10,
        motion: (ph) => ({ dy: 4 + Math.sin(ph) * 2.5, pitch: 0.04 }),
        overlay: (b, w, h, ph) => drawFloatingZzz(b, w, h, ph, 326, 206, 1.35),
      }),
      "arceus-mini-enter.apng": buildAnimApng(sMiniBase, {
        frameCount: 8, delayMs: 90, numPlays: 1, flowAmp: 10, auraPulse: 24, glowAlpha: 12,
        motion: (_ph, i, n) => ({ dy: 34 - (i / (n - 1)) * 34 }),
      }),
      "arceus-mini-enter-sleep.apng": buildAnimApng(sMiniBase, {
        frameCount: 8, delayMs: 100, numPlays: 1, flowAmp: 5, brightness: 0.84, auraPulse: 12, glowAlpha: 10,
        motion: (_ph, i, n) => ({ dy: 30 - (i / (n - 1)) * 30, pitch: 0.03 }),
      }),
      "arceus-mini-swim.apng": buildAnimApng(sMiniBase, {
        frameCount: 12, delayMs: 70, flowAmp: 13, auraPulse: 28, glowAlpha: 14,
        motion: (ph) => ({ dy: Math.sin(ph) * 4 }),
      }),
    };

    for (const [filename, buf] of Object.entries(apngs)) {
      fs.writeFileSync(path.join(THEME_ASSETS_DIR, filename), buf);
    }

    writeThemeJson();
    console.log(`Built 1 self-contained Arceus idle SVG, ${Object.keys(apngs).length} animated APNGs, and theme.json.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
