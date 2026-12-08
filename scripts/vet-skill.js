#!/usr/bin/env node
"use strict";

/**
 * vet-skill.js — SkillSpector-style pre-install security vetting CLI for Orcamon.
 *
 * Usage:
 *   npm run vet:skill -- /path/to/skill-folder
 *   npm run vet:skill -- /path/to/skill-folder --json
 */

const path = require("node:path");
const { inspectSkillDirectory } = require("../src/skill-security-inspector");

function main() {
  const args = process.argv.slice(2);
  let target = null;
  let jsonOut = false;
  let skipExternal = false;

  for (const a of args) {
    if (a === "--json") jsonOut = true;
    else if (a === "--skip-skillspector") skipExternal = true;
    else if (a === "--help" || a === "-h") {
      console.log("Usage: npm run vet:skill -- <skill-dir> [--json] [--skip-skillspector]");
      process.exit(0);
    } else if (!a.startsWith("-") && !target) {
      target = path.resolve(a);
    }
  }

  if (!target) {
    console.error("Usage: npm run vet:skill -- <skill-dir> [--json]");
    process.exit(2);
  }

  const report = inspectSkillDirectory(target, { runExternalSkillSpector: !skipExternal });

  if (jsonOut) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Orcamon Skill Security Inspector — ${report.verdict}`);
    console.log(`  Target:       ${report.skillDir}`);
    console.log(`  Files:        ${report.scannedFiles}`);
    console.log(`  SkillSpector: ${report.skillspectorAvailable ? "active" : "not on PATH (using built-in rules)"}`);
    console.log(`  Findings:     CRITICAL=${report.summary.critical} HIGH=${report.summary.high} MEDIUM=${report.summary.medium}`);
    for (const f of report.findings) {
      const loc = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "<root>";
      console.log(`  [${f.severity}][${f.rule}] ${loc} — ${f.message}`);
    }
  }

  process.exit(report.verdict === "BLOCK" ? 1 : 0);
}

main();
