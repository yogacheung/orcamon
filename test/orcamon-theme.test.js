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

test("validate-theme.js passes on themes/orcamon with zero errors and zero warnings", () => {
  const output = execFileSync(
    process.execPath,
    [path.join(ROOT, "scripts", "validate-theme.js"), path.join(ROOT, "themes", "orcamon")],
    { encoding: "utf8" }
  );
  assert.match(output, /All checks passed!.*Theme "Orcamon" is ready\./);
});

test("orcamon ships self-contained idle SVG plus 30 transparent APNG states", () => {
  const assetsDir = path.join(ROOT, "themes", "orcamon", "assets");
  const idleSvg = fs.readFileSync(path.join(assetsDir, "orcamon-idle-follow.svg"), "utf8");
  assert.ok(idleSvg.includes("data:image/png;base64,"), "idle SVG must embed sprite so <img> previews render");
  assert.ok(idleSvg.includes('id="eyes-js"'), "idle SVG must include #eyes-js");
  assert.ok(!idleSvg.includes("<script"), "idle SVG must not contain <script>");

  const apngFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".apng"));
  assert.equal(apngFiles.length, 30, `Expected 30 APNG files, got ${apngFiles.length}`);
  for (const file of apngFiles) {
    const buf = fs.readFileSync(path.join(assetsDir, file));
    assert.ok(buf.includes(Buffer.from("acTL")), `${file} must contain APNG acTL chunk`);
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
