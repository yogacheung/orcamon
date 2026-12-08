"use strict";

/**
 * character-builder.js
 *
 * Converts any single character image (PNG/JPG/WebP) — plus optional pose
 * variants in a sibling `<name>-poses/` folder — into a complete,
 * schema-validated 31-state animated APNG desktop pet theme.
 *
 * Because APNGs are native raster animations with full 24-bit RGBA alpha,
 * they render 100% crisply in Settings Theme preview cards, Animation Preview,
 * and the live desktop pet window without Chromium SVG-in-<img> restrictions
 * or external-theme SVG sanitizer stripping.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { execFileSync } = require("node:child_process");

const FRAME_W = 266;
const FRAME_H = 200;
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

function readPngBuffer(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error("Input buffer is not a valid PNG");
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
    } else if (type === "IEND") break;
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
  if (bpp === 4) rgba.set(recon);
  else {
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
    const { data, delayMs = 130 } = frames[i];
    const fctl = Buffer.alloc(26);
    fctl.writeUInt32BE(seq++, 0);
    fctl.writeUInt32BE(width, 4);
    fctl.writeUInt32BE(height, 8);
    fctl.writeUInt16BE(Math.max(10, Math.round(delayMs)), 20);
    fctl.writeUInt16BE(1000, 22);
    fctl[24] = 1;
    fctl[25] = 0;
    chunks.push(makeChunk("fcTL", fctl));
    const compressed = deflateRgba(width, height, data);
    if (i === 0) chunks.push(makeChunk("IDAT", compressed));
    else {
      const seqBuf = Buffer.alloc(4);
      seqBuf.writeUInt32BE(seq++, 0);
      chunks.push(makeChunk("fdAT", Buffer.concat([seqBuf, compressed])));
    }
  }
  chunks.push(makeChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function decodeImageFile(filePath, { nativeImage } = {}) {
  const rawBuf = fs.readFileSync(filePath);
  if (rawBuf.length >= 8 && rawBuf.subarray(0, 8).equals(PNG_SIG)) {
    try { return readPngBuffer(rawBuf); } catch {}
  }
  if (nativeImage && typeof nativeImage.createFromPath === "function") {
    const img = nativeImage.createFromPath(filePath);
    if (!img.isEmpty()) return readPngBuffer(img.toPNG());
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
  throw new Error(`Could not decode image "${path.basename(filePath)}". Please supply a standard PNG/JPG.`);
}

function hasExistingTransparency(img) {
  const { width, height, data } = img;
  const corners = [0, width - 1, (height - 1) * width, height * width - 1];
  return corners.filter((idx) => data[idx * 4 + 3] < 20).length >= 3;
}

function removeWhiteBackground(img) {
  if (hasExistingTransparency(img)) return img;
  const { width, height, data } = img;
  const n = width * height;
  const bg = new Uint8Array(n);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const isBg = (idx) => {
    const p = idx * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    return (r > 236 && g > 238 && b > 238 && sat < 24) || (r > 246 && g > 246 && b > 246);
  };
  const enqueue = (x, y) => {
    const idx = y * width + x;
    if (bg[idx] || !isBg(idx)) return;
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
  for (let i = 0; i < n; i++) if (bg[i]) data[i * 4 + 3] = 0;
  return img;
}

function fitOntoCanvas(src, canvasW, canvasH, { padX = 16, padTop = 16, padBottom = 18 } = {}) {
  const { width, height, data } = src;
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
  const bx = maxX < minX ? 0 : minX;
  const by = maxX < minX ? 0 : minY;
  const bw = maxX < minX ? width : maxX - minX + 1;
  const bh = maxX < minX ? height : maxY - minY + 1;

  const availW = canvasW - padX * 2;
  const availH = canvasH - padTop - padBottom;
  const scale = Math.min(availW / bw, availH / bh);
  const dstW = Math.max(1, Math.round(bw * scale));
  const dstH = Math.max(1, Math.round(bh * scale));
  const ox = Math.round((canvasW - dstW) / 2);
  const oy = Math.round(padTop + (availH - dstH) / 2);

  const canvas = new Uint8Array(canvasW * canvasH * 4);
  for (let y = 0; y < dstH; y++) {
    const sy = by + Math.min(bh - 1, Math.floor((y + 0.5) * (bh / dstH)));
    const dy = oy + y;
    if (dy < 0 || dy >= canvasH) continue;
    for (let x = 0; x < dstW; x++) {
      const sx = bx + Math.min(bw - 1, Math.floor((x + 0.5) * (bw / dstW)));
      const dx = ox + x;
      if (dx < 0 || dx >= canvasW) continue;
      const si = (sy * width + sx) * 4;
      const di = (dy * canvasW + dx) * 4;
      canvas[di] = data[si];
      canvas[di + 1] = data[si + 1];
      canvas[di + 2] = data[si + 2];
      canvas[di + 3] = data[si + 3];
    }
  }
  return { width: canvasW, height: canvasH, data: canvas };
}

function buildMotionApng(sprite, { frameCount = 6, delayMs = 140, numPlays = 0, motion }) {
  const { width, height, data } = sprite;
  const frames = [];
  for (let i = 0; i < frameCount; i++) {
    const phase = (i / frameCount) * Math.PI * 2;
    const { dx = 0, dy = 0 } = motion ? motion(phase, i, frameCount) : {};
    const out = new Uint8Array(width * height * 4);
    const ix = Math.round(dx);
    const iy = Math.round(dy);
    for (let y = 0; y < height; y++) {
      const sy = y - iy;
      if (sy < 0 || sy >= height) continue;
      for (let x = 0; x < width; x++) {
        const sx = x - ix;
        if (sx < 0 || sx >= width) continue;
        const si = (sy * width + sx) * 4;
        const di = (y * width + x) * 4;
        out[di] = data[si];
        out[di + 1] = data[si + 1];
        out[di + 2] = data[si + 2];
        out[di + 3] = data[si + 3];
      }
    }
    frames.push({ data: out, delayMs });
  }
  return encodeApng(width, height, frames, { numPlays });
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
  if (!targetThemesDir) throw new Error("targetThemesDir is required");

  const baseName = path.basename(imagePath, path.extname(imagePath));
  const themeId = sanitizeCharacterId(id || name || baseName);
  const displayName = toDisplayName(name || baseName);
  const themeDir = path.join(targetThemesDir, themeId);
  const assetsDir = path.join(themeDir, "assets");
  fs.rmSync(assetsDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  const decodedBase = removeWhiteBackground(decodeImageFile(imagePath, { nativeImage }));
  const sBase = fitOntoCanvas(decodedBase, FRAME_W, FRAME_H);
  const sMiniBase = fitOntoCanvas(decodedBase, FRAME_W, FRAME_H, { padX: 62, padTop: 58, padBottom: 14 });
  const resolvedPosesDir = posesDir
    || (fs.existsSync(path.join(path.dirname(imagePath), `${baseName}-poses`))
      ? path.join(path.dirname(imagePath), `${baseName}-poses`)
      : null);

  const poseSprites = {};
  let spriteCount = 1;
  if (resolvedPosesDir && fs.existsSync(resolvedPosesDir)) {
    for (const pose of ["building", "juggling", "sleeping", "yawning", "sweeping", "carrying", "drag", "mini-sleep"]) {
      const candidates = [`${pose}.png`, `${pose}.jpg`, `${pose}.jpeg`, `${pose}.webp`, `${baseName}-${pose}.png`, `${baseName}-${pose}.jpg`];
      const found = candidates.map((c) => path.join(resolvedPosesDir, c)).find((p) => fs.existsSync(p));
      if (!found) continue;
      poseSprites[pose] = fitOntoCanvas(removeWhiteBackground(decodeImageFile(found, { nativeImage })), FRAME_W, FRAME_H);
      spriteCount++;
    }
  }
  const sp = (pose) => poseSprites[pose] || sBase;
  const p = themeId;

  const files = {
    [`${p}-idle.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 200, motion: (ph) => ({ dy: Math.sin(ph) * 4 }) }),
    [`${p}-idle-pulse.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 180, motion: (ph) => ({ dy: Math.sin(ph) * 5 }) }),
    [`${p}-thinking.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 160, motion: (ph) => ({ dy: Math.sin(ph) * 5 }) }),
    [`${p}-working-typing.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 110, motion: (ph) => ({ dy: Math.sin(ph) * 3.5 }) }),
    [`${p}-working-building.apng`]: buildMotionApng(sp("building"), { frameCount: 6, delayMs: 140, motion: (ph) => ({ dy: Math.sin(ph) * 4 }) }),
    [`${p}-working-juggling.apng`]: buildMotionApng(sp("juggling"), { frameCount: 6, delayMs: 120, motion: (ph) => ({ dx: Math.cos(ph) * 2, dy: Math.sin(ph) * 5 }) }),
    [`${p}-working-conducting.apng`]: buildMotionApng(sp("juggling"), { frameCount: 6, delayMs: 130, motion: (ph) => ({ dy: Math.sin(ph) * 6 }) }),
    [`${p}-working-sweeping.apng`]: buildMotionApng(sp("sweeping"), { frameCount: 6, delayMs: 130, motion: (ph) => ({ dx: Math.sin(ph) * 5 }) }),
    [`${p}-working-carrying.apng`]: buildMotionApng(sp("carrying"), { frameCount: 6, delayMs: 150, motion: (ph) => ({ dy: Math.sin(ph) * 4 }) }),
    [`${p}-happy.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 110, motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 12 }) }),
    [`${p}-notification.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 120, motion: (ph) => ({ dy: -Math.max(0, Math.sin(ph)) * 6 }) }),
    [`${p}-error.apng`]: buildMotionApng(sp("drag"), { frameCount: 6, delayMs: 90, motion: (ph) => ({ dx: Math.sin(ph * 2) * 4 }) }),
    [`${p}-yawning.apng`]: buildMotionApng(sp("yawning"), { frameCount: 6, delayMs: 220, motion: (ph) => ({ dy: Math.sin(ph) * 3 }) }),
    [`${p}-dozing.apng`]: buildMotionApng(sp("sleeping"), { frameCount: 6, delayMs: 260, motion: (ph) => ({ dy: 3 + Math.sin(ph) * 2 }) }),
    [`${p}-collapsing.apng`]: buildMotionApng(sp("sleeping"), { frameCount: 6, delayMs: 180, motion: (_ph, i, n) => ({ dy: -3 + (i / (n - 1)) * 10 }) }),
    [`${p}-sleeping.apng`]: buildMotionApng(sp("sleeping"), { frameCount: 6, delayMs: 260, motion: (ph) => ({ dy: 5 + Math.sin(ph) * 2 }) }),
    [`${p}-waking.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 140, motion: (_ph, i, n) => ({ dy: 8 - (i / (n - 1)) * 10 }) }),
    [`${p}-roam.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 120, motion: (ph) => ({ dy: Math.sin(ph) * 6 }) }),
    [`${p}-react-drag.apng`]: buildMotionApng(sp("drag"), { frameCount: 6, delayMs: 95, motion: (ph) => ({ dx: Math.sin(ph) * 5, dy: Math.cos(ph) * 3 }) }),
    [`${p}-react-left.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 110, motion: (ph) => ({ dx: -Math.abs(Math.sin(ph)) * 9 }) }),
    [`${p}-react-right.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 110, motion: (ph) => ({ dx: Math.abs(Math.sin(ph)) * 9 }) }),
    [`${p}-react-double.apng`]: buildMotionApng(sBase, { frameCount: 6, delayMs: 100, motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 16 }) }),
    [`${p}-mini-idle.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 220, motion: (ph) => ({ dy: Math.sin(ph) * 3 }) }),
    [`${p}-mini-peek.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 180, motion: (ph) => ({ dy: 8 - Math.abs(Math.sin(ph)) * 10 }) }),
    [`${p}-mini-typing.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 110, motion: (ph) => ({ dy: Math.sin(ph) * 3 }) }),
    [`${p}-mini-alert.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 130, motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 6 }) }),
    [`${p}-mini-happy.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 130, motion: (ph) => ({ dy: -Math.abs(Math.sin(ph)) * 8 }) }),
    [`${p}-mini-sleep.apng`]: buildMotionApng(poseSprites["mini-sleep"] || sMiniBase, { frameCount: 6, delayMs: 260, motion: (ph) => ({ dy: Math.sin(ph) * 2 }) }),
    [`${p}-mini-enter.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 130, numPlays: 1, motion: (_ph, i, n) => ({ dy: 24 - (i / (n - 1)) * 24 }) }),
    [`${p}-mini-enter-sleep.apng`]: buildMotionApng(poseSprites["mini-sleep"] || sMiniBase, { frameCount: 6, delayMs: 140, numPlays: 1, motion: (_ph, i, n) => ({ dy: 22 - (i / (n - 1)) * 22 }) }),
    [`${p}-mini-swim.apng`]: buildMotionApng(sMiniBase, { frameCount: 6, delayMs: 140, motion: (ph) => ({ dy: Math.sin(ph) * 4 }) }),
  };

  for (const [filename, buf] of Object.entries(files)) {
    fs.writeFileSync(path.join(assetsDir, filename), buf);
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
    eyeTracking: { enabled: false, states: [] },
    states: {
      idle: [`${p}-idle.apng`],
      roam: [`${p}-roam.apng`],
      yawning: [`${p}-yawning.apng`],
      dozing: [`${p}-dozing.apng`],
      collapsing: [`${p}-collapsing.apng`],
      thinking: [`${p}-thinking.apng`],
      working: [`${p}-working-typing.apng`],
      juggling: [`${p}-working-juggling.apng`],
      sweeping: [`${p}-working-sweeping.apng`],
      error: [`${p}-error.apng`],
      attention: [`${p}-happy.apng`],
      notification: [`${p}-notification.apng`],
      carrying: [`${p}-working-carrying.apng`],
      sleeping: [`${p}-sleeping.apng`],
      waking: [`${p}-waking.apng`],
    },
    sleepSequence: { mode: "full" },
    workingTiers: [
      { minSessions: 3, file: `${p}-working-building.apng` },
      { minSessions: 2, file: `${p}-working-juggling.apng` },
      { minSessions: 1, file: `${p}-working-typing.apng` },
    ],
    jugglingTiers: [
      { minSessions: 2, file: `${p}-working-conducting.apng` },
      { minSessions: 1, file: `${p}-working-juggling.apng` },
    ],
    idleAnimations: [{ file: `${p}-idle-pulse.apng`, duration: 4800 }],
    hitBoxes: {
      default: { x: 24, y: 18, w: 218, h: 164 },
      sleeping: { x: 24, y: 34, w: 218, h: 148 },
    },
    sleepingHitboxFiles: [`${p}-sleeping.apng`, `${p}-dozing.apng`, `${p}-collapsing.apng`],
    reactions: {
      drag: { file: `${p}-react-drag.apng` },
      clickLeft: { file: `${p}-react-left.apng`, duration: 1800 },
      clickRight: { file: `${p}-react-right.apng`, duration: 1800 },
      double: { files: [`${p}-react-double.apng`], duration: 2200 },
    },
    miniMode: {
      supported: true,
      offsetRatio: 0.4,
      states: {
        "mini-idle": [`${p}-mini-idle.apng`],
        "mini-peek": [`${p}-mini-peek.apng`],
        "mini-working": [`${p}-mini-typing.apng`],
        "mini-alert": [`${p}-mini-alert.apng`],
        "mini-happy": [`${p}-mini-happy.apng`],
        "mini-sleep": [`${p}-mini-sleep.apng`],
        "mini-enter": [`${p}-mini-enter.apng`],
        "mini-enter-sleep": [`${p}-mini-enter-sleep.apng`],
        "mini-crabwalk": [`${p}-mini-swim.apng`],
      },
      timings: {
        minDisplay: { "mini-alert": 4000, "mini-happy": 4000 },
        autoReturn: { "mini-alert": 4000, "mini-happy": 4000 },
      },
      hitBox: { x: 56, y: 56, w: 154, h: 132 },
    },
  };

  fs.writeFileSync(path.join(themeDir, "theme.json"), `${JSON.stringify(themeJson, null, 2)}\n`, "utf8");

  return {
    status: "ok",
    themeId,
    name: displayName,
    themeDir,
    spriteCount,
    svgCount: Object.keys(files).length,
  };
}

function writeZipStore(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const content = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const crc = crc32(content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // method 0 = STORE
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(content.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, content);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(content.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + content.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function exportCharacterThemeZip(themeDir, outputZipPath) {
  if (!themeDir || !fs.existsSync(path.join(themeDir, "theme.json"))) {
    throw new Error(`Valid character theme directory not found: ${themeDir}`);
  }
  const folderName = path.basename(themeDir);
  const entries = [];
  function collect(dir, relPrefix) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) collect(full, rel);
      else if (entry.isFile()) {
        entries.push({ name: `${folderName}/${rel}`, data: fs.readFileSync(full) });
      }
    }
  }
  collect(themeDir, "");
  const zipBuf = writeZipStore(entries);
  fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });
  fs.writeFileSync(outputZipPath, zipBuf);
  return { status: "ok", outputZipPath, fileCount: entries.length, bytes: zipBuf.length };
}

function deleteUserCharacterTheme(themeId, userThemesDir) {
  if (typeof themeId !== "string" || !themeId || RESERVED_IDS.has(themeId)) {
    throw new Error(`Cannot delete built-in or reserved theme "${themeId}"`);
  }
  if (!userThemesDir) throw new Error("userThemesDir is required");
  const root = path.resolve(userThemesDir);
  const target = path.resolve(root, themeId);
  if (target === root || !target.startsWith(root + path.sep)) {
    throw new Error("Invalid theme path");
  }
  if (!fs.existsSync(target)) {
    return { status: "not-found", themeId };
  }
  fs.rmSync(target, { recursive: true, force: true });
  return { status: "ok", themeId };
}

module.exports = {
  buildCharacterTheme,
  exportCharacterThemeZip,
  deleteUserCharacterTheme,
  getCharacterPromptTemplate,
  sanitizeCharacterId,
  toDisplayName,
};
