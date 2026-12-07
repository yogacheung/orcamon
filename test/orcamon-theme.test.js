"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const themeLoader = require("../src/theme-loader");
const { sanitizeSvg } = require("../src/theme-sanitizer");

test("built-in orcamon theme loads cleanly as default and fallback", () => {
  themeLoader.init(path.join(ROOT, "src"));
  const theme = themeLoader.loadTheme("orcamon", { strict: true });
  assert.equal(theme._id, "orcamon");
  assert.equal(theme.name, "Orcamon");
  assert.equal(theme._builtin, true);
  assert.equal(theme._capabilities.eyeTracking, true);
  assert.equal(theme._capabilities.miniMode, true);
  assert.equal(theme._capabilities.sleepMode, "full");
  assert.equal(theme._capabilities.idleMode, "tracked");

  const fallback = themeLoader.loadTheme("non-existent-theme-id");
  assert.equal(fallback._id, "orcamon");
});

test("validate-theme.js passes on themes/orcamon with zero errors", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(ROOT, "scripts", "validate-theme.js"), path.join(ROOT, "themes", "orcamon")],
    { encoding: "utf8" }
  );
  assert.match(output, /Theme "Orcamon" is usable/);
});

test("all orcamon SVG assets pass sanitizer without stripping animations or raster refs", () => {
  const assetsDir = path.join(ROOT, "themes", "orcamon", "assets");
  const svgFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".svg"));
  assert.ok(svgFiles.length >= 30, `Expected at least 30 SVGs, got ${svgFiles.length}`);

  for (const file of svgFiles) {
    const raw = fs.readFileSync(path.join(assetsDir, file), "utf8");
    const sanitized = sanitizeSvg(raw);
    assert.ok(sanitized.includes("<image"), `${file} lost <image> during sanitization`);
    assert.ok(!sanitized.includes("<script"), `${file} must not contain <script>`);
  }
});

test("required OS and tray brand icons exist and are non-empty", () => {
  const requiredIcons = [
    "assets/icon.png",
    "assets/icon.ico",
    "assets/dock-icon.png",
    "assets/icons/256x256.png",
    "assets/icons/512x512.png",
    "assets/tray-iconTemplate.png",
    "assets/tray-iconTemplate@2x.png",
    "assets/tray-icon-flash.png",
    "assets/tray-icon-flashTemplate.png",
    "assets/tray-icon-flashTemplate@2x.png",
  ];
  for (const rel of requiredIcons) {
    const abs = path.join(ROOT, rel);
    assert.ok(fs.existsSync(abs), `Missing icon: ${rel}`);
    assert.ok(fs.statSync(abs).size > 0, `Empty icon: ${rel}`);
  }
});

test("proprietary upstream built-in themes are absent", () => {
  for (const removed of ["clawd", "calico", "cloudling"]) {
    assert.equal(
      fs.existsSync(path.join(ROOT, "themes", removed)),
      false,
      `Proprietary upstream theme themes/${removed} should not exist`
    );
  }
});
