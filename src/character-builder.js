"use strict";

/**
 * character-builder.js
 *
 * Converts any single character image (PNG/JPG/WebP) — plus optional pose
 * variants in a sibling `poses/` folder — into a complete, schema-validated
 * 31-state animated desktop pet theme (eye-tracking idle, thinking, typing,
 * building, juggling, conducting, happy, notification, error, full sleep cycle,
 * sweeping, carrying, roam, click/drag reactions, and 9-state Mini Mode).
 *
 * Works both inside Electron (using nativeImage cross-platform) and from Node
 * CLI (using macOS sips or direct PNG decoding).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");

const SPRITE_W = 532;
const SPRITE_H = 400;
const RESERVED_IDS = new Set([
  "orcamon",
  "clawd",
  "calico",
  "cloudling",
  "hash-sage",
  "whale-chan",
  "template",
]);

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

function readPngBuffer(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Input buffer is not a valid PNG");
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
    throw new Error(`Unsupported PNG format (depth=${bitDepth}, colorType=${colorType})`);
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
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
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

function decodeImageFile(filePath, { nativeImage } = {}) {
  const rawBuf = fs.readFileSync(filePath);
  if (rawBuf.length >= 8 && rawBuf.subarray(0, 8).equals(PNG_SIG)) {
    try {
      return readPngBuffer(rawBuf);
    } catch {
      // Fall through to nativeImage/sips for indexed/grayscale PNGs
    }
  }
  if (nativeImage && typeof nativeImage.createFromPath === "function") {
    const img = nativeImage.createFromPath(filePath);
    if (!img.isEmpty()) {
      return readPngBuffer(img.toPNG());
    }
  }
  if (process.platform === "darwin") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-char-"));
    try {
      const outPath = path.join(tmpDir, "decoded.png");
      execFileSync("sips", ["-s", "format", "png", filePath, "--out", outPath], { stdio: "ignore" });
      return readPngBuffer(fs.readFileSync(outPath));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  throw new Error(`Could not decode image "${path.basename(filePath)}". Please supply a standard 8-bit RGB/RGBA PNG.`);
}

function hasExistingTransparency(img) {
  const { width, height, data } = img;
  let transparentCorners = 0;
  const corners = [
    0,
    width - 1,
    (height - 1) * width,
    height * width - 1,
  ];
  for (const idx of corners) {
    if (data[idx * 4 + 3] < 20) transparentCorners++;
  }
  return transparentCorners >= 3;
}

function removeWhiteBackground(img) {
  if (hasExistingTransparency(img)) return img;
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
        if (lum > 210 && (b - r) < 22) {
          const factor = Math.max(0, Math.min(1, (245 - lum) / 45));
          data[p + 3] = Math.round(data[p + 3] * factor);
        }
      }
    }
  }
  return img;
}

function getOpaqueBounds(img) {
  const { width, height, data } = img;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] >= 16) {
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

function fitOntoCanvas(src, canvasW, canvasH, { padX = 30, padTop = 28, padBottom = 28 } = {}) {
  const box = getOpaqueBounds(src);
  const cropped = new Uint8Array(box.w * box.h * 4);
  for (let y = 0; y < box.h; y++) {
    const srcStart = ((box.y + y) * src.width + box.x) * 4;
    cropped.set(src.data.subarray(srcStart, srcStart + box.w * 4), y * box.w * 4);
  }
  const availW = canvasW - padX * 2;
  const availH = canvasH - padTop - padBottom;
  const scale = Math.min(availW / box.w, availH / box.h);
  const targetW = Math.max(1, Math.round(box.w * scale));
  const targetH = Math.max(1, Math.round(box.h * scale));
  const resized = resizeBilinear({ width: box.w, height: box.h, data: cropped }, targetW, targetH);

  const canvas = new Uint8Array(canvasW * canvasH * 4);
  const offsetX = Math.round((canvasW - targetW) / 2);
  const offsetY = Math.round(padTop + (availH - targetH) / 2);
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

function sanitizeCharacterId(raw) {
  let slug = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (!slug || !/^[a-z0-9]/.test(slug)) slug = "custom-pet";
  if (RESERVED_IDS.has(slug)) slug = `${slug}-custom`;
  return slug;
}

function toDisplayName(raw) {
  const cleaned = String(raw || "").trim();
  if (!cleaned) return "Custom Pet";
  return cleaned
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .slice(0, 60);
}

function getCharacterPromptTemplate({ name = "MyCharacter", style = "cyberpunk biomechanical creature with glowing neon accents" } = {}) {
  return [
    `# AI Character Prompt Template (${name})`,
    ``,
    `## 1. Base Character Image (Required — save as \`character/${sanitizeCharacterId(name)}.png\`)`,
    `> A charming, crisp 2D/3D stylized desktop pet mascot of ${name} (${style}),`,
    `> facing right in a friendly hovering/standing pose, clean silhouette, vibrant`,
    `> readable details, centered with generous padding on a PURE FLAT SOLID WHITE`,
    `> (#FFFFFF) background. NO floor shadow, NO gradients, NO text, NO borders.`,
    ``,
    `## 2. Optional Pose Variants (save in \`character/${sanitizeCharacterId(name)}-poses/\`)`,
    `Keep the exact same character design, proportions, facing right, pure #FFFFFF background:`,
    `- \`building.png\`: assembling floating holographic wireframe cubes and gears`,
    `- \`juggling.png\`: happily juggling 3 glowing energy orbs`,
    `- \`sleeping.png\`: resting peacefully with eyes closed and soft glowing Zzz`,
    `- \`yawning.png\`: stretching with a cute sleepy yawn`,
    `- \`sweeping.png\`: sweeping away digital dust with a bright energy wave`,
    `- \`carrying.png\`: carrying a glowing holographic data crate`,
    `- \`drag.png\`: playfully surprised while lifted in mid-air`,
    `- \`mini-sleep.png\`: close-up peeking up from the bottom edge with eyes closed`,
    ``,
    `## 3. Turn It Into a Switchable Character`,
    `- **In-App**: Open **Settings -> Theme -> Create Character...** and select your saved image.`,
    `- **CLI**: \`npm run create-character -- character/${sanitizeCharacterId(name)}.png --name "${name}"\``,
  ].join("\n");
}

function wrapSvg({ spriteFile, css = "", underLayer = "", bodyClass = "pet-float", overLayer = "", includeEyeTrackIds = false, imgY = 0 }) {
  const shadow = includeEyeTrackIds
    ? `<g id="shadow-js"><ellipse cx="133" cy="182" rx="64" ry="8.5" fill="#00e5ff" opacity="0.18"/></g>`
    : `<ellipse class="pet-shadow" cx="133" cy="182" rx="62" ry="8" fill="#00e5ff" opacity="0.16"/>`;
  const eyes = includeEyeTrackIds
    ? `<g id="eyes-js"><circle cx="190" cy="94" r="3" fill="#00f0ff" opacity="0.75"/></g>`
    : "";
  const bodyOpen = includeEyeTrackIds ? `<g id="body-js"><g class="${bodyClass}">` : `<g class="${bodyClass}">`;
  const bodyClose = includeEyeTrackIds ? `</g></g>` : `</g>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 266 200" width="266" height="200">
  <defs>
    <radialGradient id="petGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#00f0ff" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#009dff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="warnGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ff5733" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#ff5733" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <style>
    .pet-float { transform-origin: 133px 104px; animation: petFloat 3.2s ease-in-out infinite; }
    .pet-shadow { transform-origin: 133px 182px; animation: petShadow 3.2s ease-in-out infinite; }
    @keyframes petFloat { 0%, 100% { transform: translateY(0px); } 50% { transform: translateY(-5px); } }
    @keyframes petShadow { 0%, 100% { transform: scaleX(1); opacity: 0.18; } 50% { transform: scaleX(0.9); opacity: 0.11; } }
    ${css}
  </style>
  ${shadow}
  ${underLayer}
  ${bodyOpen}
    <image href="${spriteFile}" x="0" y="${imgY}" width="266" height="200" preserveAspectRatio="xMidYMid meet"/>
    ${eyes}
  ${bodyClose}
  ${overLayer}
</svg>
`;
}

function buildCharacterTheme({
  imagePath,
  name,
  id,
  author = "custom",
  targetThemesDir,
  posesDir = null,
  nativeImage = null,
}) {
  if (!imagePath || !fs.existsSync(imagePath)) {
    throw new Error(`Character image not found: ${imagePath}`);
  }
  if (!targetThemesDir) {
    throw new Error("targetThemesDir is required");
  }

  const baseName = path.basename(imagePath, path.extname(imagePath));
  const themeId = sanitizeCharacterId(id || name || baseName);
  const displayName = toDisplayName(name || baseName);
  const themeDir = path.join(targetThemesDir, themeId);
  const assetsDir = path.join(themeDir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });

  // Decode and normalize base sprite
  const baseImg = removeWhiteBackground(decodeImageFile(imagePath, { nativeImage }));
  const baseFitted = fitOntoCanvas(baseImg, SPRITE_W, SPRITE_H);
  fs.writeFileSync(path.join(assetsDir, "sprite-base.png"), encodePng(SPRITE_W, SPRITE_H, baseFitted.data));

  // Optional pose variants (if posesDir exists or sibling `<name>-poses/` exists)
  const resolvedPosesDir = posesDir
    || (fs.existsSync(path.join(path.dirname(imagePath), `${baseName}-poses`))
      ? path.join(path.dirname(imagePath), `${baseName}-poses`)
      : null);

  const poseMap = {};
  const optionalPoses = ["building", "juggling", "sleeping", "yawning", "sweeping", "carrying", "drag", "mini-sleep"];
  let spriteCount = 1;

  if (resolvedPosesDir && fs.existsSync(resolvedPosesDir)) {
    for (const pose of optionalPoses) {
      const candidates = [
        `${pose}.png`, `${pose}.jpg`, `${pose}.jpeg`, `${pose}.webp`,
        `${baseName}-${pose}.png`, `${baseName}-${pose}.jpg`,
      ];
      const found = candidates.map((c) => path.join(resolvedPosesDir, c)).find((p) => fs.existsSync(p));
      if (!found) continue;
      const poseImg = removeWhiteBackground(decodeImageFile(found, { nativeImage }));
      const poseFitted = fitOntoCanvas(poseImg, SPRITE_W, SPRITE_H);
      const outName = `sprite-${pose}.png`;
      fs.writeFileSync(path.join(assetsDir, outName), encodePng(SPRITE_W, SPRITE_H, poseFitted.data));
      poseMap[pose] = outName;
      spriteCount++;
    }
  }

  const spriteFor = (pose) => poseMap[pose] || "sprite-base.png";
  const p = themeId;

  const svgs = {
    [`${p}-idle-follow.svg`]: wrapSvg({ spriteFile: "sprite-base.png", includeEyeTrackIds: true, underLayer: `<ellipse cx="133" cy="108" rx="90" ry="52" fill="url(#petGlow)"/>` }),
    [`${p}-idle-pulse.svg`]: wrapSvg({ spriteFile: "sprite-base.png", underLayer: `<ellipse cx="133" cy="108" rx="94" ry="54" fill="url(#petGlow)"/>` }),
    [`${p}-thinking.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      bodyClass: "pet-think",
      overLayer: `<g class="ring"><circle cx="196" cy="34" r="15" fill="none" stroke="#00e5ff" stroke-width="1.8" stroke-dasharray="10 5"/><circle cx="196" cy="34" r="3" fill="#00f0ff"/></g>`,
      css: `.pet-think { transform-origin: 133px 104px; animation: tBob 2.4s ease-in-out infinite; } .ring { transform-origin: 196px 34px; animation: spin 4s linear infinite; } @keyframes tBob { 0%,100% { transform: translateY(0px) rotate(-2deg); } 50% { transform: translateY(-6px) rotate(-4deg); } } @keyframes spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`,
    }),
    [`${p}-working-typing.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      bodyClass: "pet-type",
      overLayer: `<polygon points="154,158 232,146 244,166 164,178" fill="#00e5ff" fill-opacity="0.18" stroke="#00e5ff" stroke-width="1.5"/>`,
      css: `.pet-type { transform-origin: 133px 110px; animation: typ 0.65s ease-in-out infinite; } @keyframes typ { 0%,100% { transform: translateY(0px); } 50% { transform: translateY(-4px); } }`,
    }),
    [`${p}-working-building.svg`]: wrapSvg({ spriteFile: spriteFor("building") }),
    [`${p}-working-juggling.svg`]: wrapSvg({ spriteFile: spriteFor("juggling") }),
    [`${p}-working-conducting.svg`]: wrapSvg({
      spriteFile: spriteFor("juggling"),
      underLayer: `<g class="orb"><ellipse cx="140" cy="96" rx="92" ry="34" fill="none" stroke="#00e5ff" stroke-width="1.4" stroke-dasharray="12 8"/></g>`,
      css: `.orb { transform-origin: 140px 96px; animation: orbSpin 5s linear infinite; } @keyframes orbSpin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }`,
    }),
    [`${p}-working-sweeping.svg`]: wrapSvg({ spriteFile: spriteFor("sweeping") }),
    [`${p}-working-carrying.svg`]: wrapSvg({ spriteFile: spriteFor("carrying") }),
    [`${p}-happy.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      bodyClass: "pet-hop",
      overLayer: `<path d="M210,28 L213,36 L221,39 L213,42 L210,50 L207,42 L199,39 L207,36 Z" fill="#00f0ff"/>`,
      css: `.pet-hop { transform-origin: 133px 115px; animation: hop 1.1s ease-in-out infinite; } @keyframes hop { 0%,100% { transform: translateY(2px); } 50% { transform: translateY(-14px); } }`,
    }),
    [`${p}-notification.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      overLayer: `<circle cx="204" cy="36" r="13" fill="#06192e" stroke="#00f0ff" stroke-width="2"/><rect x="202" y="28" width="4" height="10" rx="2" fill="#00f0ff"/><circle cx="204" cy="42.5" r="2.2" fill="#00f0ff"/>`,
    }),
    [`${p}-error.svg`]: wrapSvg({
      spriteFile: spriteFor("drag"),
      bodyClass: "pet-err",
      underLayer: `<ellipse cx="133" cy="108" rx="88" ry="50" fill="url(#warnGlow)"/>`,
      css: `.pet-err { transform-origin: 133px 104px; animation: shk 0.45s ease-in-out infinite; } @keyframes shk { 0%,100% { transform: translateX(0px); } 25% { transform: translateX(-3px); } 75% { transform: translateX(3px); } }`,
    }),
    [`${p}-yawning.svg`]: wrapSvg({ spriteFile: spriteFor("yawning") }),
    [`${p}-dozing.svg`]: wrapSvg({ spriteFile: spriteFor("sleeping") }),
    [`${p}-collapsing.svg`]: wrapSvg({ spriteFile: spriteFor("sleeping") }),
    [`${p}-sleeping.svg`]: wrapSvg({
      spriteFile: spriteFor("sleeping"),
      overLayer: `<g fill="#6bf0ff" font-family="ui-sans-serif, system-ui, sans-serif" font-weight="700"><text x="200" y="52" font-size="12">z</text><text x="214" y="38" font-size="16">Z</text></g>`,
    }),
    [`${p}-waking.svg`]: wrapSvg({ spriteFile: "sprite-base.png" }),
    [`${p}-roam.svg`]: wrapSvg({ spriteFile: "sprite-base.png" }),
    [`${p}-react-drag.svg`]: wrapSvg({
      spriteFile: spriteFor("drag"),
      bodyClass: "pet-drag",
      css: `.pet-drag { transform-origin: 133px 82px; animation: drg 0.55s ease-in-out infinite; } @keyframes drg { 0%,100% { transform: rotate(-6deg); } 50% { transform: rotate(6deg); } }`,
    }),
    [`${p}-react-left.svg`]: wrapSvg({ spriteFile: "sprite-base.png" }),
    [`${p}-react-right.svg`]: wrapSvg({ spriteFile: "sprite-base.png" }),
    [`${p}-react-double.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      bodyClass: "pet-spin",
      css: `.pet-spin { transform-origin: 133px 104px; animation: spn 1.1s ease-in-out infinite; } @keyframes spn { 0% { transform: rotate(0deg); } 100% { transform: rotate(-360deg); } }`,
    }),
    [`${p}-mini-idle.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 22 }),
    [`${p}-mini-peek.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 30 }),
    [`${p}-mini-typing.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 18 }),
    [`${p}-mini-alert.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 20 }),
    [`${p}-mini-happy.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 18 }),
    [`${p}-mini-sleep.svg`]: wrapSvg({ spriteFile: spriteFor("mini-sleep"), imgY: 18 }),
    [`${p}-mini-enter.svg`]: wrapSvg({
      spriteFile: "sprite-base.png",
      imgY: 22,
      bodyClass: "m-ent",
      css: `.m-ent { animation: mEnt 0.8s ease-out 1 forwards; } @keyframes mEnt { 0% { transform: translateY(26px); } 100% { transform: translateY(0px); } }`,
    }),
    [`${p}-mini-enter-sleep.svg`]: wrapSvg({
      spriteFile: spriteFor("mini-sleep"),
      imgY: 18,
      bodyClass: "m-ent-s",
      css: `.m-ent-s { animation: mEntS 0.9s ease-out 1 forwards; } @keyframes mEntS { 0% { transform: translateY(26px); } 100% { transform: translateY(2px); } }`,
    }),
    [`${p}-mini-swim.svg`]: wrapSvg({ spriteFile: "sprite-base.png", imgY: 16 }),
  };

  for (const [filename, content] of Object.entries(svgs)) {
    fs.writeFileSync(path.join(assetsDir, filename), content, "utf8");
  }

  const themeJson = {
    schemaVersion: 1,
    name: displayName,
    author,
    version: "1.0.0",
    description: `Custom character theme generated from ${path.basename(imagePath)}`,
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
      eyeRatioX: 0.72,
      eyeRatioY: 0.47,
      maxOffset: 6,
      bodyScale: 0.35,
      shadowStretch: 0.14,
      shadowShift: 0.28,
      ids: { eyes: "eyes-js", body: "body-js", shadow: "shadow-js" },
      shadowOrigin: "133px 182px",
    },
    states: {
      idle: [`${p}-idle-follow.svg`],
      roam: [`${p}-roam.svg`],
      yawning: [`${p}-yawning.svg`],
      dozing: [`${p}-dozing.svg`],
      collapsing: [`${p}-collapsing.svg`],
      thinking: [`${p}-thinking.svg`],
      working: [`${p}-working-typing.svg`],
      juggling: [`${p}-working-juggling.svg`],
      sweeping: [`${p}-working-sweeping.svg`],
      error: [`${p}-error.svg`],
      attention: [`${p}-happy.svg`],
      notification: [`${p}-notification.svg`],
      carrying: [`${p}-working-carrying.svg`],
      sleeping: [`${p}-sleeping.svg`],
      waking: [`${p}-waking.svg`],
    },
    sleepSequence: { mode: "full" },
    workingTiers: [
      { minSessions: 3, file: `${p}-working-building.svg` },
      { minSessions: 2, file: `${p}-working-juggling.svg` },
      { minSessions: 1, file: `${p}-working-typing.svg` },
    ],
    jugglingTiers: [
      { minSessions: 2, file: `${p}-working-conducting.svg` },
      { minSessions: 1, file: `${p}-working-juggling.svg` },
    ],
    idleAnimations: [{ file: `${p}-idle-pulse.svg`, duration: 5400 }],
    hitBoxes: {
      default: { x: 24, y: 18, w: 218, h: 164 },
      sleeping: { x: 24, y: 34, w: 218, h: 148 },
    },
    sleepingHitboxFiles: [`${p}-sleeping.svg`, `${p}-dozing.svg`, `${p}-collapsing.svg`],
    reactions: {
      drag: { file: `${p}-react-drag.svg` },
      clickLeft: { file: `${p}-react-left.svg`, duration: 1800 },
      clickRight: { file: `${p}-react-right.svg`, duration: 1800 },
      double: { files: [`${p}-react-double.svg`], duration: 2200 },
    },
    miniMode: {
      supported: true,
      offsetRatio: 0.486,
      states: {
        "mini-idle": [`${p}-mini-idle.svg`],
        "mini-peek": [`${p}-mini-peek.svg`],
        "mini-working": [`${p}-mini-typing.svg`],
        "mini-alert": [`${p}-mini-alert.svg`],
        "mini-happy": [`${p}-mini-happy.svg`],
        "mini-sleep": [`${p}-mini-sleep.svg`],
        "mini-enter": [`${p}-mini-enter.svg`],
        "mini-enter-sleep": [`${p}-mini-enter-sleep.svg`],
        "mini-crabwalk": [`${p}-mini-swim.svg`],
      },
      timings: {
        minDisplay: { "mini-alert": 4000, "mini-happy": 4000 },
        autoReturn: { "mini-alert": 4000, "mini-happy": 4000 },
      },
      hitBox: { x: 24, y: 32, w: 218, h: 168 },
    },
  };

  fs.writeFileSync(path.join(themeDir, "theme.json"), `${JSON.stringify(themeJson, null, 2)}\n`, "utf8");

  return {
    status: "ok",
    themeId,
    name: displayName,
    themeDir,
    spriteCount,
    svgCount: Object.keys(svgs).length,
  };
}

module.exports = {
  buildCharacterTheme,
  getCharacterPromptTemplate,
  sanitizeCharacterId,
  toDisplayName,
};
