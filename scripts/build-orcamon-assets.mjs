#!/usr/bin/env node
"use strict";

/**
 * build-orcamon-assets.mjs
 *
 * Deterministic asset pipeline for Orcamon:
 * 1. Decodes source poses in character/ into crisp transparent RGBA PNG sprites
 *    using border-connected flood-fill background removal (preserving Orcamon's
 *    interior white eye-patch and dorsal saddle markings) + soft alpha feathering.
 * 2. Generates all 30 compositor-safe animated SVG states in themes/orcamon/assets/.
 * 3. Generates all OS icons (icon.png, dock-icon.png, icon.ico, Linux/PWA icons,
 *    macOS monochrome template tray icons + flash variants) in assets/.
 * 4. Writes themes/orcamon/theme.json.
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

const SPRITE_W = 532;
const SPRITE_H = 400;

// ── Minimal Pure-Node PNG Reader / Writer ──

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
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
  if (!buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`Not a PNG file: ${filePath}`);
  }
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

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (depth=${bitDepth}, type=${colorType}) in ${filePath}`);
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

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride)
      .copy(raw, y * (stride + 1) + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function writePng(filePath, width, height, rgba) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encodePng(width, height, rgba));
}

// ── Image Processing Helpers ──

function decodeToPngViaSips(srcPath, tmpDir, name) {
  const outPath = path.join(tmpDir, `${name}.png`);
  execFileSync("sips", ["-s", "format", "png", srcPath, "--out", outPath], {
    stdio: "ignore",
  });
  return readPng(outPath);
}

/**
 * Removes solid white exterior background via 4-connected border flood-fill.
 * Preserves enclosed white markings (Orcamon's white eye-patch & dorsal saddle)
 * and keeps smooth translucent cyan bioluminescent glow on the perimeter.
 */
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
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC - minC;
    // Near-white or very light neutral gray/cyan-tinted white halo
    return (r > 236 && g > 238 && b > 238 && sat < 24)
      || (r > 246 && g > 246 && b > 246);
  };

  const enqueue = (x, y) => {
    const idx = y * width + x;
    if (bg[idx] || !isBgCandidate(idx)) return;
    bg[idx] = 1;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) {
    enqueue(x, 0);
    enqueue(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    enqueue(0, y);
    enqueue(width - 1, y);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) enqueue(x - 1, y);
    if (x < width - 1) enqueue(x + 1, y);
    if (y > 0) enqueue(x, y - 1);
    if (y < height - 1) enqueue(x, y + 1);
  }

  // Zero out background alpha
  for (let i = 0; i < n; i++) {
    if (bg[i]) {
      data[i * 4 + 3] = 0;
    }
  }

  // Soft 2-pass anti-aliased edge de-fringing (removes white halo around silhouette)
  for (let pass = 0; pass < 2; pass++) {
    const alphaCopy = new Uint8Array(n);
    for (let i = 0; i < n; i++) alphaCopy[i] = data[i * 4 + 3];

    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const idx = y * width + x;
        const p = idx * 4;
        if (alphaCopy[idx] === 0) continue;
        const hasTransparentNeighbor =
          alphaCopy[idx - 1] === 0
          || alphaCopy[idx + 1] === 0
          || alphaCopy[idx - width] === 0
          || alphaCopy[idx + width] === 0;
        if (!hasTransparentNeighbor) continue;

        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const cyanTint = b - r;

        if (lum > 210 && cyanTint < 22) {
          // Neutral light fringe pixel — attenuate alpha smoothly
          const factor = Math.max(0, Math.min(1, (245 - lum) / 45));
          data[p + 3] = Math.round(data[p + 3] * factor);
        } else if (lum > 185 && cyanTint >= 22) {
          // Soft cyan glow fringe — preserve cyan color with smooth alpha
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

      // Premultiplied-alpha interpolation avoids dark borders on transparent edges
      const a00 = src.data[i00 + 3];
      const a10 = src.data[i10 + 3];
      const a01 = src.data[i01 + 3];
      const a11 = src.data[i11 + 3];
      const aOut = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;

      const outIdx = (y * dstW + x) * 4;
      if (aOut < 0.5) {
        dst[outIdx] = dst[outIdx + 1] = dst[outIdx + 2] = dst[outIdx + 3] = 0;
      } else {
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
  }
  return { width: dstW, height: dstH, data: dst };
}

function cropImage(src, box) {
  const out = new Uint8Array(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const srcStart = ((box.y + y) * src.width + box.x) * 4;
    const dstStart = y * box.w * 4;
    out.set(src.data.subarray(srcStart, srcStart + box.w * 4), dstStart);
  }
  return { width: box.w, height: box.h, data: out };
}

function fitOntoCanvas(src, canvasW, canvasH, { padX = 36, padTop = 36, padBottom = 36, alignBottom = false } = {}) {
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
      if (dist > r + 0.75) {
        out[(y * width + x) * 4 + 3] = 0;
      } else if (dist > r - 0.75) {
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
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries = [];
  let offset = 6 + count * 16;
  for (const { size, buf } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);  // color planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(buf.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += buf.length;
  }
  return Buffer.concat([header, ...dirEntries, ...pngBuffers.map((p) => p.buf)]);
}

// ── Animated SVG Generators (Compositor-Friendly CSS @keyframes) ──

function wrapSvg({
  spriteFile,
  css = "",
  extraDefs = "",
  underLayer = "",
  bodyClass = "orca-float",
  overLayer = "",
  includeEyeTrackIds = false,
  imgX = 0,
  imgY = 0,
  imgW = 266,
  imgH = 200,
}) {
  const shadowMarkup = includeEyeTrackIds
    ? `<g id="shadow-js"><ellipse cx="133" cy="182" rx="68" ry="9" fill="#00e5ff" opacity="0.18"/></g>`
    : `<ellipse class="orca-shadow" cx="133" cy="182" rx="66" ry="8.5" fill="#00e5ff" opacity="0.16"/>`;

  const eyeTrackOverlay = includeEyeTrackIds
    ? `<g id="eyes-js">
        <circle cx="195" cy="94" r="3.4" fill="#00f0ff" opacity="0.92"/>
        <circle cx="196.2" cy="92.8" r="1.3" fill="#ffffff" opacity="0.95"/>
      </g>`
    : "";

  const bodyOpen = includeEyeTrackIds
    ? `<g id="body-js"><g class="${bodyClass}">`
    : `<g class="${bodyClass}">`;
  const bodyClose = includeEyeTrackIds ? `</g></g>` : `</g>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 266 200" width="266" height="200">
  <defs>
    <radialGradient id="orcaGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#00f0ff" stop-opacity="0.34"/>
      <stop offset="65%" stop-color="#009dff" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#009dff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="warnGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ff5733" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#ff5733" stop-opacity="0"/>
    </radialGradient>
    ${extraDefs}
  </defs>
  <style>
    .orca-float {
      transform-origin: 133px 104px;
      animation: orcaFloat 3.4s ease-in-out infinite;
    }
    .orca-shadow {
      transform-origin: 133px 182px;
      animation: orcaShadow 3.4s ease-in-out infinite;
    }
    @keyframes orcaFloat {
      0%, 100% { transform: translateY(0px) rotate(0deg); }
      50% { transform: translateY(-5px) rotate(-1.2deg); }
    }
    @keyframes orcaShadow {
      0%, 100% { transform: scaleX(1); opacity: 0.18; }
      50% { transform: scaleX(0.90); opacity: 0.11; }
    }
    ${css}
  </style>
  ${shadowMarkup}
  ${underLayer}
  ${bodyOpen}
    <image href="${spriteFile}" x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" preserveAspectRatio="xMidYMid meet"/>
    ${eyeTrackOverlay}
  ${bodyClose}
  ${overLayer}
</svg>
`;
}

function generateAllThemeSvgs() {
  const files = {};

  // 1. Idle (with real cursor eye-tracking IDs)
  files["orcamon-idle-follow.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    includeEyeTrackIds: true,
    underLayer: `<ellipse class="aura" cx="136" cy="108" rx="92" ry="54" fill="url(#orcaGlow)"/>`,
    css: `
      .aura { animation: auraPulse 4s ease-in-out infinite; }
      @keyframes auraPulse { 0%, 100% { opacity: 0.45; } 50% { opacity: 0.85; } }
    `,
  });

  // 2. Idle secondary ambient pulse
  files["orcamon-idle-pulse.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    underLayer: `<ellipse class="aura" cx="136" cy="108" rx="96" ry="56" fill="url(#orcaGlow)"/>`,
    overLayer: `
      <g class="bubbles">
        <circle cx="222" cy="84" r="3" fill="none" stroke="#5cf2ff" stroke-width="1.4"/>
        <circle cx="232" cy="68" r="2" fill="none" stroke="#8ff7ff" stroke-width="1.2"/>
        <circle cx="216" cy="58" r="1.8" fill="#5cf2ff" opacity="0.7"/>
      </g>
    `,
    css: `
      .aura { animation: auraPulse 2.8s ease-in-out infinite; }
      .bubbles { animation: riseBubbles 2.6s ease-in-out infinite; }
      @keyframes auraPulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 0.9; } }
      @keyframes riseBubbles {
        0% { transform: translateY(6px); opacity: 0; }
        30% { opacity: 0.9; }
        100% { transform: translateY(-16px); opacity: 0; }
      }
    `,
  });

  // 3. Thinking — holographic cyan circuit ring & pulsing thought nodes
  files["orcamon-thinking.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-think",
    overLayer: `
      <g class="holo-ring">
        <circle cx="196" cy="34" r="16" fill="none" stroke="#00e5ff" stroke-width="1.8" stroke-dasharray="10 5"/>
        <circle cx="196" cy="34" r="10" fill="none" stroke="#80f4ff" stroke-width="1.3" stroke-dasharray="4 4"/>
        <circle cx="196" cy="34" r="3.2" fill="#00f0ff"/>
      </g>
      <circle class="dot1" cx="176" cy="56" r="2.6" fill="#5cf2ff"/>
      <circle class="dot2" cx="184" cy="48" r="3.4" fill="#00e5ff"/>
    `,
    css: `
      .orca-think { transform-origin: 133px 104px; animation: thinkBob 2.6s ease-in-out infinite; }
      .holo-ring { transform-origin: 196px 34px; animation: spinRing 4s linear infinite; }
      .dot1 { animation: dotPulse 1.5s ease-in-out infinite; }
      .dot2 { animation: dotPulse 1.5s ease-in-out 0.35s infinite; }
      @keyframes thinkBob {
        0%, 100% { transform: translateY(0px) rotate(-3deg); }
        50% { transform: translateY(-6px) rotate(-5.5deg); }
      }
      @keyframes spinRing {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
      @keyframes dotPulse {
        0%, 100% { opacity: 0.3; }
        50% { opacity: 1; }
      }
    `,
  });

  // 4. Working / Typing — energetic coding bounce + cyan holo-keyboard & code pulses
  files["orcamon-working-typing.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-type",
    overLayer: `
      <g class="holo-kb">
        <polygon points="154,158 232,146 244,166 164,178" fill="#00e5ff" fill-opacity="0.18" stroke="#00e5ff" stroke-width="1.5"/>
        <line x1="168" y1="161" x2="224" y2="152" stroke="#7bf6ff" stroke-width="1.4" stroke-dasharray="6 4"/>
        <line x1="173" y1="168" x2="230" y2="159" stroke="#7bf6ff" stroke-width="1.4" stroke-dasharray="5 5"/>
      </g>
      <g class="code-sparks">
        <rect class="k1" x="180" y="136" width="12" height="2.4" rx="1.2" fill="#00f0ff"/>
        <rect class="k2" x="196" y="131" width="16" height="2.4" rx="1.2" fill="#80f4ff"/>
        <rect class="k3" x="186" y="124" width="10" height="2.4" rx="1.2" fill="#00e5ff"/>
      </g>
    `,
    css: `
      .orca-type { transform-origin: 133px 110px; animation: typeBounce 0.65s ease-in-out infinite; }
      .holo-kb { animation: kbGlow 1.1s ease-in-out infinite; }
      .k1 { animation: codeFloat 1.2s ease-out infinite; }
      .k2 { animation: codeFloat 1.2s ease-out 0.35s infinite; }
      .k3 { animation: codeFloat 1.2s ease-out 0.7s infinite; }
      @keyframes typeBounce {
        0%, 100% { transform: translateY(0px) rotate(1.5deg); }
        50% { transform: translateY(-4px) rotate(3.2deg); }
      }
      @keyframes kbGlow { 0%, 100% { opacity: 0.75; } 50% { opacity: 1; } }
      @keyframes codeFloat {
        0% { transform: translateY(8px); opacity: 0; }
        30% { opacity: 0.95; }
        100% { transform: translateY(-12px); opacity: 0; }
      }
    `,
  });

  // 5. Building (3+ sessions) — custom sprite-building.png
  files["orcamon-working-building.svg"] = wrapSvg({
    spriteFile: "sprite-building.png",
    bodyClass: "orca-build",
    underLayer: `<ellipse class="aura" cx="148" cy="108" rx="94" ry="58" fill="url(#orcaGlow)"/>`,
    css: `
      .orca-build { transform-origin: 133px 104px; animation: buildHover 1.4s ease-in-out infinite; }
      .aura { animation: auraPulse 1.4s ease-in-out infinite; }
      @keyframes buildHover {
        0%, 100% { transform: translateY(0px) scale(1); }
        50% { transform: translateY(-5px) scale(1.018); }
      }
      @keyframes auraPulse { 0%, 100% { opacity: 0.55; } 50% { opacity: 0.95; } }
    `,
  });

  // 6. Juggling (1 subagent) — custom sprite-juggling.png
  files["orcamon-working-juggling.svg"] = wrapSvg({
    spriteFile: "sprite-juggling.png",
    bodyClass: "orca-juggle",
    css: `
      .orca-juggle { transform-origin: 133px 108px; animation: juggleBob 1.1s ease-in-out infinite; }
      @keyframes juggleBob {
        0%, 100% { transform: translateY(0px) rotate(-1.5deg); }
        50% { transform: translateY(-6px) rotate(1.5deg); }
      }
    `,
  });

  // 7. Conducting (2+ subagents) — twin orbital sonar rings
  files["orcamon-working-conducting.svg"] = wrapSvg({
    spriteFile: "sprite-juggling.png",
    bodyClass: "orca-conduct",
    underLayer: `
      <g class="orbit1">
        <ellipse cx="145" cy="96" rx="96" ry="34" fill="none" stroke="#00e5ff" stroke-width="1.4" stroke-dasharray="14 8" opacity="0.7"/>
        <circle cx="241" cy="96" r="3.5" fill="#00f0ff"/>
      </g>
      <g class="orbit2">
        <ellipse cx="145" cy="96" rx="76" ry="52" fill="none" stroke="#60d5ff" stroke-width="1.2" stroke-dasharray="8 8" opacity="0.55"/>
        <circle cx="145" cy="44" r="3" fill="#80f4ff"/>
      </g>
    `,
    css: `
      .orca-conduct { transform-origin: 133px 104px; animation: conductSway 1.8s ease-in-out infinite; }
      .orbit1 { transform-origin: 145px 96px; animation: spinOrbit 5s linear infinite; }
      .orbit2 { transform-origin: 145px 96px; animation: spinOrbitRev 6.5s linear infinite; }
      @keyframes conductSway {
        0%, 100% { transform: translateY(0px) rotate(-2deg); }
        50% { transform: translateY(-7px) rotate(2.5deg); }
      }
      @keyframes spinOrbit { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
      @keyframes spinOrbitRev { 0% { transform: rotate(360deg); } 100% { transform: rotate(0deg); } }
    `,
  });

  // 8. Happy / Attention — celebratory breach + glowing stars
  files["orcamon-happy.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-happy",
    overLayer: `
      <g class="star1" transform="translate(52, 46)">
        <path d="M0,-9 L2.2,-2.2 L9,0 L2.2,2.2 L0,9 L-2.2,2.2 L-9,0 L-2.2,-2.2 Z" fill="#00f0ff"/>
      </g>
      <g class="star2" transform="translate(216, 40)">
        <path d="M0,-11 L2.6,-2.6 L11,0 L2.6,2.6 L0,11 L-2.6,2.6 L-11,0 L-2.6,-2.6 Z" fill="#7bf6ff"/>
      </g>
      <g class="star3" transform="translate(148, 22)">
        <path d="M0,-7 L1.8,-1.8 L7,0 L1.8,1.8 L0,7 L-1.8,1.8 L-7,0 L-1.8,-1.8 Z" fill="#ffffff"/>
      </g>
    `,
    css: `
      .orca-happy { transform-origin: 133px 115px; animation: happyLeap 1.15s ease-in-out infinite; }
      .star1 { animation: twinkle 1.0s ease-in-out infinite; }
      .star2 { animation: twinkle 1.0s ease-in-out 0.3s infinite; }
      .star3 { animation: twinkle 1.0s ease-in-out 0.6s infinite; }
      @keyframes happyLeap {
        0%, 100% { transform: translateY(2px) rotate(0deg); }
        45% { transform: translateY(-16px) rotate(-6deg); }
      }
      @keyframes twinkle { 0%, 100% { opacity: 0.25; } 50% { opacity: 1; } }
    `,
  });

  // 9. Notification — sonar ping rings + bright cyan '!' badge
  files["orcamon-notification.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-alert",
    overLayer: `
      <g class="sonar-ping">
        <circle cx="204" cy="36" r="16" fill="none" stroke="#00f0ff" stroke-width="2"/>
      </g>
      <g class="badge">
        <circle cx="204" cy="36" r="13" fill="#06192e" stroke="#00f0ff" stroke-width="2"/>
        <rect x="202" y="28" width="4" height="10" rx="2" fill="#00f0ff"/>
        <circle cx="204" cy="42.5" r="2.2" fill="#00f0ff"/>
      </g>
    `,
    css: `
      .orca-alert { transform-origin: 133px 104px; animation: alertHop 1.0s ease-in-out infinite; }
      .sonar-ping { transform-origin: 204px 36px; animation: sonarExpand 1.3s ease-out infinite; }
      @keyframes alertHop {
        0%, 100% { transform: translateY(0px); }
        35% { transform: translateY(-7px); }
      }
      @keyframes sonarExpand {
        0% { transform: scale(0.8); opacity: 0.95; }
        100% { transform: scale(1.9); opacity: 0; }
      }
    `,
  });

  // 10. Error — red/amber alert triangle & shake
  files["orcamon-error.svg"] = wrapSvg({
    spriteFile: "sprite-drag.png",
    bodyClass: "orca-err",
    underLayer: `<ellipse class="err-glow" cx="136" cy="108" rx="90" ry="52" fill="url(#warnGlow)"/>`,
    overLayer: `
      <g class="err-badge">
        <polygon points="204,22 220,50 188,50" fill="#2a0d0a" stroke="#ff5733" stroke-width="2.2" stroke-linejoin="round"/>
        <rect x="202.3" y="31" width="3.4" height="9" rx="1.5" fill="#ff7043"/>
        <circle cx="204" cy="44.2" r="2" fill="#ff7043"/>
      </g>
    `,
    css: `
      .orca-err { transform-origin: 133px 104px; animation: errShake 0.45s ease-in-out infinite; }
      .err-glow { animation: errFlash 0.9s ease-in-out infinite; }
      @keyframes errShake {
        0%, 100% { transform: translateX(0px) rotate(0deg); }
        25% { transform: translateX(-3.5px) rotate(-1.8deg); }
        75% { transform: translateX(3.5px) rotate(1.8deg); }
      }
      @keyframes errFlash { 0%, 100% { opacity: 0.35; } 50% { opacity: 0.95; } }
    `,
  });

  // 11-15. Sleep Sequence (yawning, dozing, collapsing, sleeping, waking)
  files["orcamon-yawning.svg"] = wrapSvg({
    spriteFile: "sprite-yawning.png",
    bodyClass: "orca-yawn",
    css: `
      .orca-yawn { transform-origin: 133px 110px; animation: yawnStretch 2.4s ease-in-out infinite; }
      @keyframes yawnStretch {
        0%, 100% { transform: translateY(0px) scale(1); }
        50% { transform: translateY(-4px) scale(1.03, 0.98); }
      }
    `,
  });

  files["orcamon-dozing.svg"] = wrapSvg({
    spriteFile: "sprite-sleeping.png",
    bodyClass: "orca-doze",
    css: `
      .orca-doze { transform-origin: 133px 112px; animation: dozeNod 3.6s ease-in-out infinite; opacity: 0.94; }
      @keyframes dozeNod {
        0%, 100% { transform: translateY(2px) rotate(0deg); }
        50% { transform: translateY(6px) rotate(2deg); }
      }
    `,
  });

  files["orcamon-collapsing.svg"] = wrapSvg({
    spriteFile: "sprite-sleeping.png",
    bodyClass: "orca-collapse",
    css: `
      .orca-collapse { transform-origin: 133px 118px; animation: settleSleep 1.6s ease-in-out infinite; }
      @keyframes settleSleep {
        0% { transform: translateY(-4px) rotate(-2deg); }
        100% { transform: translateY(7px) rotate(2deg); }
      }
    `,
  });

  files["orcamon-sleeping.svg"] = wrapSvg({
    spriteFile: "sprite-sleeping.png",
    bodyClass: "orca-sleep",
    overLayer: `
      <g class="zzz" fill="#6bf0ff" font-family="ui-sans-serif, system-ui, sans-serif" font-weight="700">
        <text x="200" y="54" font-size="11" opacity="0.85">z</text>
        <text x="212" y="42" font-size="14" opacity="0.9">z</text>
        <text x="225" y="28" font-size="18">Z</text>
      </g>
    `,
    css: `
      .orca-sleep { transform-origin: 133px 120px; animation: sleepBreath 4.2s ease-in-out infinite; }
      .zzz { animation: zzzFloat 3.4s ease-in-out infinite; }
      @keyframes sleepBreath {
        0%, 100% { transform: translateY(6px) scale(1, 0.98); }
        50% { transform: translateY(3px) scale(1.015, 1.015); }
      }
      @keyframes zzzFloat {
        0% { transform: translate(0px, 6px); opacity: 0.15; }
        50% { transform: translate(4px, -4px); opacity: 0.95; }
        100% { transform: translate(8px, -12px); opacity: 0.1; }
      }
    `,
  });

  files["orcamon-waking.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-wake",
    underLayer: `<ellipse class="wake-glow" cx="136" cy="108" rx="96" ry="56" fill="url(#orcaGlow)"/>`,
    css: `
      .orca-wake { transform-origin: 133px 110px; animation: wakeUp 1.1s ease-out infinite; }
      .wake-glow { animation: wakeFlash 1.1s ease-out infinite; }
      @keyframes wakeUp {
        0% { transform: translateY(8px) scale(0.96); }
        60% { transform: translateY(-6px) scale(1.03); }
        100% { transform: translateY(0px) scale(1); }
      }
      @keyframes wakeFlash { 0% { opacity: 0.2; } 50% { opacity: 1; } 100% { opacity: 0.45; } }
    `,
  });

  // 16-18. Sweeping, Carrying, Roam
  files["orcamon-working-sweeping.svg"] = wrapSvg({
    spriteFile: "sprite-sweeping.png",
    bodyClass: "orca-sweep",
    css: `
      .orca-sweep { transform-origin: 133px 104px; animation: sweepMotion 1.2s ease-in-out infinite; }
      @keyframes sweepMotion {
        0%, 100% { transform: translateX(-4px) rotate(-2deg); }
        50% { transform: translateX(5px) rotate(2.5deg); }
      }
    `,
  });

  files["orcamon-working-carrying.svg"] = wrapSvg({
    spriteFile: "sprite-carrying.png",
    bodyClass: "orca-carry",
    css: `
      .orca-carry { transform-origin: 133px 104px; animation: carryGlide 2.2s ease-in-out infinite; }
      @keyframes carryGlide {
        0%, 100% { transform: translateY(0px) rotate(-0.8deg); }
        50% { transform: translateY(-5px) rotate(1.2deg); }
      }
    `,
  });

  files["orcamon-roam.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-swim",
    overLayer: `
      <g class="trail">
        <circle cx="28" cy="128" r="3" fill="none" stroke="#5cf2ff" stroke-width="1.3"/>
        <circle cx="16" cy="118" r="2.2" fill="none" stroke="#80f4ff" stroke-width="1.1"/>
        <circle cx="38" cy="140" r="2" fill="#5cf2ff" opacity="0.65"/>
      </g>
    `,
    css: `
      .orca-swim { transform-origin: 133px 106px; animation: swimCycle 1.4s ease-in-out infinite; }
      .trail { animation: trailDrift 1.4s linear infinite; }
      @keyframes swimCycle {
        0%, 100% { transform: translateY(0px) rotate(-2.5deg); }
        50% { transform: translateY(-7px) rotate(2.5deg); }
      }
      @keyframes trailDrift {
        0% { transform: translateX(6px); opacity: 0.9; }
        100% { transform: translateX(-14px); opacity: 0; }
      }
    `,
  });

  // 19-22. Click & Drag Reactions
  files["orcamon-react-drag.svg"] = wrapSvg({
    spriteFile: "sprite-drag.png",
    bodyClass: "orca-drag",
    css: `
      .orca-drag { transform-origin: 133px 82px; animation: dragWiggle 0.55s ease-in-out infinite; }
      @keyframes dragWiggle {
        0%, 100% { transform: rotate(-6deg); }
        50% { transform: rotate(6deg); }
      }
    `,
  });

  files["orcamon-react-left.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-nudge-l",
    css: `
      .orca-nudge-l { transform-origin: 133px 108px; animation: nudgeL 0.8s ease-in-out infinite; }
      @keyframes nudgeL {
        0%, 100% { transform: translateX(0px) rotate(0deg); }
        35% { transform: translateX(-9px) rotate(-7deg); }
      }
    `,
  });

  files["orcamon-react-right.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-nudge-r",
    css: `
      .orca-nudge-r { transform-origin: 133px 108px; animation: nudgeR 0.8s ease-in-out infinite; }
      @keyframes nudgeR {
        0%, 100% { transform: translateX(0px) rotate(0deg); }
        35% { transform: translateX(9px) rotate(7deg); }
      }
    `,
  });

  files["orcamon-react-double.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    bodyClass: "orca-spin",
    overLayer: `
      <g class="spark" transform="translate(133, 28)">
        <path d="M0,-9 L2.2,-2.2 L9,0 L2.2,2.2 L0,9 L-2.2,2.2 L-9,0 L-2.2,-2.2 Z" fill="#00f0ff"/>
      </g>
    `,
    css: `
      .orca-spin { transform-origin: 133px 104px; animation: barrelRoll 1.1s ease-in-out infinite; }
      .spark { animation: sparkPop 1.1s ease-in-out infinite; }
      @keyframes barrelRoll {
        0% { transform: translateY(0px) rotate(0deg); }
        50% { transform: translateY(-18px) rotate(-180deg); }
        100% { transform: translateY(0px) rotate(-360deg); }
      }
      @keyframes sparkPop { 0%, 100% { opacity: 0.2; } 50% { opacity: 1; } }
    `,
  });

  // 23-30. Mini Mode (8 states)
  files["orcamon-mini-idle.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 22,
    bodyClass: "mini-bob",
    css: `
      .mini-bob { transform-origin: 133px 140px; animation: miniBob 3.2s ease-in-out infinite; }
      @keyframes miniBob { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-5px); } }
    `,
  });

  files["orcamon-mini-peek.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 32,
    bodyClass: "mini-peek",
    css: `
      .mini-peek { transform-origin: 133px 150px; animation: miniPeek 2.0s ease-in-out infinite; }
      @keyframes miniPeek { 0%, 100% { transform: translateY(10px); } 50% { transform: translateY(-6px); } }
    `,
  });

  files["orcamon-mini-typing.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 18,
    bodyClass: "mini-type",
    overLayer: `<polygon points="154,174 226,164 236,180 164,190" fill="#00e5ff" fill-opacity="0.25" stroke="#00e5ff" stroke-width="1.4"/>`,
    css: `
      .mini-type { transform-origin: 133px 136px; animation: miniType 0.6s ease-in-out infinite; }
      @keyframes miniType { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }
    `,
  });

  files["orcamon-mini-alert.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 20,
    bodyClass: "mini-alert",
    overLayer: `
      <circle cx="204" cy="48" r="12" fill="#06192e" stroke="#00f0ff" stroke-width="2"/>
      <rect x="202" y="41" width="4" height="9" rx="2" fill="#00f0ff"/>
      <circle cx="204" cy="54" r="2" fill="#00f0ff"/>
    `,
    css: `
      .mini-alert { transform-origin: 133px 138px; animation: miniAlert 0.9s ease-in-out infinite; }
      @keyframes miniAlert { 0%, 100% { transform: translateY(0px); } 40% { transform: translateY(-8px); } }
    `,
  });

  files["orcamon-mini-happy.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 18,
    bodyClass: "mini-happy",
    overLayer: `
      <g transform="translate(208, 46)">
        <path d="M0,-9 L2.2,-2.2 L9,0 L2.2,2.2 L0,9 L-2.2,2.2 L-9,0 L-2.2,-2.2 Z" fill="#00f0ff"/>
      </g>
    `,
    css: `
      .mini-happy { transform-origin: 133px 136px; animation: miniHappy 1.0s ease-in-out infinite; }
      @keyframes miniHappy { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-10px); } }
    `,
  });

  files["orcamon-mini-sleep.svg"] = wrapSvg({
    spriteFile: "sprite-mini-sleep.png",
    imgY: 16,
    bodyClass: "mini-sleep",
    css: `
      .mini-sleep { transform-origin: 133px 144px; animation: miniSleep 4s ease-in-out infinite; }
      @keyframes miniSleep { 0%, 100% { transform: translateY(4px); } 50% { transform: translateY(0px); } }
    `,
  });

  files["orcamon-mini-enter.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 22,
    bodyClass: "mini-enter",
    css: `
      .mini-enter { transform-origin: 133px 140px; animation: miniEnter 0.8s ease-out 1 forwards; }
      @keyframes miniEnter { 0% { transform: translateY(28px); } 100% { transform: translateY(0px); } }
    `,
  });

  files["orcamon-mini-enter-sleep.svg"] = wrapSvg({
    spriteFile: "sprite-mini-sleep.png",
    imgY: 16,
    bodyClass: "mini-enter-sleep",
    css: `
      .mini-enter-sleep { transform-origin: 133px 144px; animation: miniEnterSleep 0.9s ease-out 1 forwards; }
      @keyframes miniEnterSleep { 0% { transform: translateY(26px); } 100% { transform: translateY(2px); } }
    `,
  });

  files["orcamon-mini-swim.svg"] = wrapSvg({
    spriteFile: "sprite-base.png",
    imgY: 16,
    bodyClass: "mini-swim",
    css: `
      .mini-swim { transform-origin: 133px 136px; animation: miniSwim 1.2s ease-in-out infinite; }
      @keyframes miniSwim { 0%, 100% { transform: translateY(0px) rotate(-2deg); } 50% { transform: translateY(-6px) rotate(2deg); } }
    `,
  });

  for (const [filename, svg] of Object.entries(files)) {
    fs.writeFileSync(path.join(THEME_ASSETS_DIR, filename), svg, "utf8");
  }
  return Object.keys(files).length;
}

function writeThemeJson() {
  const themeJson = {
    schemaVersion: 1,
    name: "Orcamon",
    author: "yogacheung",
    version: "1.0.0",
    description: "Biomechanical cyber-orca desktop companion with glowing cyan circuits and animated SVG states",
    customization: {
      petTint: true,
    },
    viewBox: {
      x: 0,
      y: 0,
      width: 266,
      height: 200,
    },
    layout: {
      contentBox: {
        x: 24,
        y: 16,
        width: 218,
        height: 164,
      },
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
      ids: {
        eyes: "eyes-js",
        body: "body-js",
        shadow: "shadow-js",
      },
      shadowOrigin: "133px 182px",
    },
    states: {
      idle: ["orcamon-idle-follow.svg"],
      roam: ["orcamon-roam.svg"],
      yawning: ["orcamon-yawning.svg"],
      dozing: ["orcamon-dozing.svg"],
      collapsing: ["orcamon-collapsing.svg"],
      thinking: ["orcamon-thinking.svg"],
      working: ["orcamon-working-typing.svg"],
      juggling: ["orcamon-working-juggling.svg"],
      sweeping: ["orcamon-working-sweeping.svg"],
      error: ["orcamon-error.svg"],
      attention: ["orcamon-happy.svg"],
      notification: ["orcamon-notification.svg"],
      carrying: ["orcamon-working-carrying.svg"],
      sleeping: ["orcamon-sleeping.svg"],
      waking: ["orcamon-waking.svg"],
    },
    sleepSequence: {
      mode: "full",
    },
    workingTiers: [
      { minSessions: 3, file: "orcamon-working-building.svg" },
      { minSessions: 2, file: "orcamon-working-juggling.svg" },
      { minSessions: 1, file: "orcamon-working-typing.svg" },
    ],
    jugglingTiers: [
      { minSessions: 2, file: "orcamon-working-conducting.svg" },
      { minSessions: 1, file: "orcamon-working-juggling.svg" },
    ],
    idleAnimations: [
      { file: "orcamon-idle-pulse.svg", duration: 5400 },
    ],
    displayHintMap: {
      "clawd-working-building.svg": "orcamon-working-building.svg",
      "clawd-working-typing.svg": "orcamon-working-typing.svg",
      "clawd-headphones-groove.svg": "orcamon-working-juggling.svg",
      "clawd-working-juggling.svg": "orcamon-working-juggling.svg",
      "clawd-working-conducting.svg": "orcamon-working-conducting.svg",
      "clawd-working-thinking.svg": "orcamon-thinking.svg",
      "clawd-working-sweeping.svg": "orcamon-working-sweeping.svg",
      "clawd-working-carrying.svg": "orcamon-working-carrying.svg",
      "clawd-happy.svg": "orcamon-happy.svg",
      "clawd-notification.svg": "orcamon-notification.svg",
      "clawd-error.svg": "orcamon-error.svg",
    },
    hitBoxes: {
      default: { x: 24, y: 18, w: 218, h: 164 },
      sleeping: { x: 24, y: 34, w: 218, h: 148 },
    },
    sleepingHitboxFiles: ["orcamon-sleeping.svg", "orcamon-dozing.svg", "orcamon-collapsing.svg"],
    reactions: {
      drag: { file: "orcamon-react-drag.svg" },
      clickLeft: { file: "orcamon-react-left.svg", duration: 1800 },
      clickRight: { file: "orcamon-react-right.svg", duration: 1800 },
      double: { files: ["orcamon-react-double.svg"], duration: 2200 },
    },
    miniMode: {
      supported: true,
      offsetRatio: 0.486,
      states: {
        "mini-idle": ["orcamon-mini-idle.svg"],
        "mini-peek": ["orcamon-mini-peek.svg"],
        "mini-working": ["orcamon-mini-typing.svg"],
        "mini-alert": ["orcamon-mini-alert.svg"],
        "mini-happy": ["orcamon-mini-happy.svg"],
        "mini-sleep": ["orcamon-mini-sleep.svg"],
        "mini-enter": ["orcamon-mini-enter.svg"],
        "mini-enter-sleep": ["orcamon-mini-enter-sleep.svg"],
        "mini-crabwalk": ["orcamon-mini-swim.svg"],
      },
      timings: {
        minDisplay: {
          "mini-alert": 4000,
          "mini-happy": 4000,
        },
        autoReturn: {
          "mini-alert": 4000,
          "mini-happy": 4000,
        },
      },
      hitBox: { x: 24, y: 32, w: 218, h: 168 },
    },
  };

  fs.writeFileSync(
    path.join(THEME_DIR, "theme.json"),
    `${JSON.stringify(themeJson, null, 2)}\n`,
    "utf8"
  );
}

// ── Main ──

function main() {
  fs.mkdirSync(THEME_ASSETS_DIR, { recursive: true });
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-build-"));
  try {
    const spriteSpecs = [
      { name: "sprite-base", src: path.join(CHAR_DIR, "orcamon.png"), alignBottom: false },
      { name: "sprite-building", src: path.join(POSES_DIR, "orcamon-building.jpg"), alignBottom: false },
      { name: "sprite-juggling", src: path.join(POSES_DIR, "orcamon-juggling.jpg"), alignBottom: false },
      { name: "sprite-sleeping", src: path.join(POSES_DIR, "orcamon-sleeping.jpg"), alignBottom: false },
      { name: "sprite-yawning", src: path.join(POSES_DIR, "orcamon-yawning.jpg"), alignBottom: false },
      { name: "sprite-sweeping", src: path.join(POSES_DIR, "orcamon-sweeping.jpg"), alignBottom: false },
      { name: "sprite-carrying", src: path.join(POSES_DIR, "orcamon-carrying.jpg"), alignBottom: false },
      { name: "sprite-drag", src: path.join(POSES_DIR, "orcamon-drag.jpg"), alignBottom: false },
      { name: "sprite-mini-sleep", src: path.join(POSES_DIR, "orcamon-mini-sleep.jpg"), alignBottom: true },
    ];

    let baseSpriteImg = null;
    for (const spec of spriteSpecs) {
      const sourcePath = fs.existsSync(spec.src) ? spec.src : path.join(CHAR_DIR, "orcamon.png");
      const raw = decodeToPngViaSips(sourcePath, tmpDir, spec.name);
      removeWhiteBackground(raw);
      const fitted = fitOntoCanvas(raw, SPRITE_W, SPRITE_H, {
        padX: 30,
        padTop: spec.alignBottom ? 24 : 28,
        padBottom: spec.alignBottom ? 0 : 28,
        alignBottom: spec.alignBottom,
      });
      writePng(path.join(THEME_ASSETS_DIR, `${spec.name}.png`), fitted.width, fitted.height, fitted.data);
      if (spec.name === "sprite-base") baseSpriteImg = fitted;
    }

    // Generate all animated SVGs + theme.json
    const svgCount = generateAllThemeSvgs();
    writeThemeJson();

    // Generate OS & Brand Icons from orcamon-app-icon.jpg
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

    // Windows multi-resolution .ico
    const icoBuf = encodeIco([
      { size: 16, buf: encodePng(16, 16, icon16.data) },
      { size: 32, buf: encodePng(32, 32, icon32.data) },
      { size: 48, buf: encodePng(48, 48, icon48.data) },
      { size: 256, buf: encodePng(256, 256, icon256.data) },
    ]);
    fs.writeFileSync(path.join(ASSETS_DIR, "icon.ico"), icoBuf);

    // macOS Template Tray Icons (black silhouette with alpha; macOS auto-inverts in Dark Mode)
    const tray22 = buildTraySilhouette(baseSpriteImg, 22, [0, 0, 0]);
    const tray44 = buildTraySilhouette(baseSpriteImg, 44, [0, 0, 0]);
    const trayFlash22 = buildTraySilhouette(baseSpriteImg, 22, [0, 229, 255]);
    const trayFlashTpl22 = buildTraySilhouette(baseSpriteImg, 22, [0, 0, 0]);
    const trayFlashTpl44 = buildTraySilhouette(baseSpriteImg, 44, [0, 0, 0]);

    writePng(path.join(ASSETS_DIR, "tray-iconTemplate.png"), 22, 22, tray22.data);
    writePng(path.join(ASSETS_DIR, "tray-iconTemplate@2x.png"), 44, 44, tray44.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flash.png"), 22, 22, trayFlash22.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flashTemplate.png"), 22, 22, trayFlashTpl22.data);
    writePng(path.join(ASSETS_DIR, "tray-icon-flashTemplate@2x.png"), 44, 44, trayFlashTpl44.data);

    console.log(`Built ${spriteSpecs.length} transparent sprites, ${svgCount} animated SVGs, theme.json, and all OS/tray icons.`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
