"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const {
  buildCharacterTheme,
  getCharacterPromptTemplate,
  sanitizeCharacterId,
} = require("../src/character-builder");
const themeLoader = require("../src/theme-loader");

test("sanitizeCharacterId avoids reserved ids and path traversal", () => {
  assert.equal(sanitizeCharacterId("Fox Bot!"), "fox-bot");
  assert.equal(sanitizeCharacterId("orcamon"), "orcamon-custom");
  assert.equal(sanitizeCharacterId("../evil/path"), "evil-path");
  assert.equal(sanitizeCharacterId("   "), "custom-pet");
});

test("getCharacterPromptTemplate includes white-background and pose guidance", () => {
  const prompt = getCharacterPromptTemplate({ name: "Foxbot", style: "cyber fox" });
  assert.match(prompt, /Foxbot/);
  assert.match(prompt, /cyber fox/);
  assert.match(prompt, /#FFFFFF/);
  assert.match(prompt, /building\.png/);
});

test("buildCharacterTheme creates a valid switchable 31-state user theme", () => {
  const tmpUserData = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-char-test-"));
  try {
    const userThemesDir = path.join(tmpUserData, "themes");
    const result = buildCharacterTheme({
      imagePath: path.join(ROOT, "character", "orcamon.png"),
      name: "Cyber Fox",
      targetThemesDir: userThemesDir,
    });

    assert.equal(result.status, "ok");
    assert.equal(result.themeId, "cyber-fox");
    assert.equal(result.name, "Cyber Fox");
    assert.equal(result.svgCount, 31);
    assert.ok(fs.existsSync(path.join(result.themeDir, "theme.json")));
    assert.ok(fs.existsSync(path.join(result.themeDir, "assets", "cyber-fox-idle.apng")));

    // Must pass validate-theme.js with 0 errors and 0 warnings
    const valOutput = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "validate-theme.js"), result.themeDir],
      { encoding: "utf8" }
    );
    assert.match(valOutput, /All checks passed!.*Theme "Cyber Fox" is ready\./);

    // Must be discoverable & switchable alongside built-in orcamon
    themeLoader.init(path.join(ROOT, "src"), tmpUserData);
    const ids = themeLoader.discoverThemes().map((t) => t.id);
    assert.ok(ids.includes("orcamon"));
    assert.ok(ids.includes("cyber-fox"));

    const loaded = themeLoader.loadTheme("cyber-fox", { strict: true });
    assert.equal(loaded._id, "cyber-fox");
    assert.equal(loaded._builtin, false);
    assert.equal(loaded._capabilities.eyeTracking, false);
    assert.equal(loaded._capabilities.miniMode, true);
  } finally {
    fs.rmSync(tmpUserData, { recursive: true, force: true });
  }
});
