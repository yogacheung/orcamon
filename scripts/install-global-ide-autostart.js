#!/usr/bin/env node
"use strict";

/**
 * install-global-ide-autostart.js
 *
 * Configures Orcamon to auto-launch when opening ANY project in Antigravity IDE,
 * VS Code, or Cursor (via User-level tasks.json with `runOn: "folderOpen"`),
 * and optionally registers a macOS LaunchAgent so Orcamon is always available
 * across all workspaces.
 *
 * Usage:
 *   npm run install:ide-autostart
 *   npm run uninstall:ide-autostart
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const ENSURE_SCRIPT = path.join(ROOT, "scripts", "ensure-orcamon-running.js");
const TASK_LABEL = "Orcamon: Auto-Start on IDE Open";
const PLIST_LABEL = "com.yogacheung.orcamon";

function getIdeUserDirs() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    const base = path.join(home, "Library", "Application Support");
    return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
  }
  if (process.platform === "win32") {
    const base = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
}

function buildOrcamonTask() {
  return {
    label: TASK_LABEL,
    type: "shell",
    command: process.execPath,
    args: [ENSURE_SCRIPT],
    presentation: {
      reveal: "silent",
      panel: "dedicated",
      close: true,
    },
    problemMatcher: [],
    runOptions: {
      runOn: "folderOpen",
    },
  };
}

function updateTasksJson(userDir, uninstall) {
  if (!fs.existsSync(userDir)) return null;
  const tasksPath = path.join(userDir, "tasks.json");
  let data = { version: "2.0.0", tasks: [] };

  if (fs.existsSync(tasksPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
      if (parsed && typeof parsed === "object") {
        data = parsed;
        if (!Array.isArray(data.tasks)) data.tasks = [];
      }
    } catch (err) {
      throw new Error(`Could not parse existing ${tasksPath}: ${err.message}`);
    }
  }

  const filtered = data.tasks.filter((t) => !t || t.label !== TASK_LABEL);
  if (uninstall) {
    if (filtered.length === data.tasks.length) return { path: tasksPath, action: "unchanged" };
    data.tasks = filtered;
    fs.writeFileSync(tasksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return { path: tasksPath, action: "removed" };
  }

  filtered.push(buildOrcamonTask());
  data.version = data.version || "2.0.0";
  data.tasks = filtered;
  fs.writeFileSync(tasksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return { path: tasksPath, action: "installed" };
}

function updateMacLaunchAgent(uninstall) {
  if (process.platform !== "darwin") return null;
  const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
  const plistPath = path.join(agentsDir, `${PLIST_LABEL}.plist`);

  if (uninstall) {
    if (!fs.existsSync(plistPath)) return { path: plistPath, action: "unchanged" };
    fs.unlinkSync(plistPath);
    return { path: plistPath, action: "removed" };
  }

  fs.mkdirSync(agentsDir, { recursive: true });
  const xmlEscape = (v) => String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(process.execPath)}</string>
    <string>${xmlEscape(ENSURE_SCRIPT)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>WorkingDirectory</key>
  <string>${xmlEscape(ROOT)}</string>
</dict>
</plist>
`;
  fs.writeFileSync(plistPath, plist, "utf8");
  return { path: plistPath, action: "installed" };
}

function main() {
  const uninstall = process.argv.includes("--uninstall");
  const results = [];

  for (const dir of getIdeUserDirs()) {
    const res = updateTasksJson(dir, uninstall);
    if (res) results.push(res);
  }
  const agentRes = updateMacLaunchAgent(uninstall);
  if (agentRes) results.push(agentRes);

  for (const r of results) {
    console.log(`[${r.action}] ${r.path}`);
  }
  if (results.length === 0) {
    console.log("No supported IDE user directories found.");
  }
}

if (require.main === module) {
  main();
}

module.exports = { updateTasksJson, updateMacLaunchAgent, buildOrcamonTask };
