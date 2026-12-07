#!/usr/bin/env node
"use strict";

/**
 * create-character.js — CLI to generate a switchable Orcamon character theme
 * from any single image (plus optional poses folder) or print the AI prompt template.
 *
 * Usage:
 *   node scripts/create-character.js --prompt [--name "Foxbot"] [--style "cyber fox"]
 *   node scripts/create-character.js <image-path> [--name "Foxbot"] [--id foxbot] [--poses <dir>] [--out <themes-dir>]
 */

const os = require("node:os");
const path = require("node:path");
const { buildCharacterTheme, getCharacterPromptTemplate } = require("../src/character-builder");

function getDefaultUserThemesDir() {
  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", "orcamon", "themes");
  }
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "orcamon", "themes");
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "orcamon", "themes");
}

function main() {
  const args = process.argv.slice(2);
  let imagePath = null;
  let name = null;
  let id = null;
  let style = null;
  let posesDir = null;
  let outDir = null;
  let showPrompt = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--prompt") showPrompt = true;
    else if (arg === "--name" && args[i + 1]) name = args[++i];
    else if (arg === "--id" && args[i + 1]) id = args[++i];
    else if (arg === "--style" && args[i + 1]) style = args[++i];
    else if (arg === "--poses" && args[i + 1]) posesDir = path.resolve(args[++i]);
    else if (arg === "--out" && args[i + 1]) outDir = path.resolve(args[++i]);
    else if (arg === "--help" || arg === "-h") {
      console.log([
        "Usage:",
        "  npm run create-character -- --prompt [--name \"Foxbot\"] [--style \"cyber fox\"]",
        "  npm run create-character -- character/foxbot.png [--name \"Foxbot\"] [--poses character/foxbot-poses] [--out themes]",
      ].join("\n"));
      process.exit(0);
    } else if (!arg.startsWith("-") && !imagePath) {
      imagePath = path.resolve(arg);
    }
  }

  if (showPrompt || !imagePath) {
    console.log(getCharacterPromptTemplate({
      name: name || "MyCharacter",
      ...(style ? { style } : {}),
    }));
    process.exit(0);
  }

  const targetThemesDir = outDir || getDefaultUserThemesDir();
  const result = buildCharacterTheme({
    imagePath,
    name,
    id,
    posesDir,
    targetThemesDir,
  });

  console.log(`Created character theme "${result.name}" (${result.themeId})`);
  console.log(`  Location: ${result.themeDir}`);
  console.log(`  Assets:   ${result.spriteCount} transparent sprite(s), ${result.svgCount} animated SVGs`);
  console.log(`  Switch:   Open Orcamon -> Settings -> Theme -> select "${result.name}"`);
}

main();
