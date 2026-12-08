"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const ENSURE_SCRIPT = path.join(ROOT, "scripts", "ensure-orcamon-running.js");
const TASK_LABEL = "Orcamon: Auto-Start on IDE Open";

function getIdeUserDirs(options = {}) {
  const home = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  if (platform === "darwin") {
    const base = path.join(home, "Library", "Application Support");
    return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
  }
  if (platform === "win32") {
    const base = env.APPDATA || path.join(home, "AppData", "Roaming");
    return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
  }
  const base = env.XDG_CONFIG_HOME || path.join(home, ".config");
  return ["Antigravity", "Code", "Cursor"].map((app) => path.join(base, app, "User"));
}

function resolveNodeExecutable(options = {}) {
  if (options.nodePath) return options.nodePath;
  // When running inside Electron, process.execPath is the Electron binary, not node.
  // Prefer a real `node` binary if available on PATH / common locations, falling back to `node`.
  const isElectron = !!(process.versions && process.versions.electron);
  if (!isElectron && process.execPath) return process.execPath;
  const candidates = process.platform === "win32"
    ? ["node.exe"]
    : [
        path.join(os.homedir(), ".nvm", "versions", "node", process.version, "bin", "node"),
        "/opt/homebrew/bin/node",
        "/usr/local/bin/node",
        "/usr/bin/node",
      ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  }
  return "node";
}

function buildOrcamonIdeTask(options = {}) {
  return {
    label: TASK_LABEL,
    type: "shell",
    command: resolveNodeExecutable(options),
    args: [options.ensureScript || ENSURE_SCRIPT],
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

function isIdeAutostartInstalled(options = {}) {
  const dirs = options.userDirs || getIdeUserDirs(options);
  for (const dir of dirs) {
    const tasksPath = path.join(dir, "tasks.json");
    if (!fs.existsSync(tasksPath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
      if (parsed && Array.isArray(parsed.tasks) && parsed.tasks.some((t) => t && t.label === TASK_LABEL)) {
        return true;
      }
    } catch {}
  }
  return false;
}

function updateIdeTasksJson(userDir, enabled, options = {}) {
  if (!fs.existsSync(userDir)) return null;
  const tasksPath = path.join(userDir, "tasks.json");
  let data = { version: "2.0.0", tasks: [] };

  if (fs.existsSync(tasksPath)) {
    const parsed = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
    if (parsed && typeof parsed === "object") {
      data = parsed;
      if (!Array.isArray(data.tasks)) data.tasks = [];
    }
  }

  const filtered = data.tasks.filter((t) => !t || t.label !== TASK_LABEL);
  if (!enabled) {
    if (filtered.length === data.tasks.length) {
      return { path: tasksPath, action: "unchanged" };
    }
    data.tasks = filtered;
    fs.writeFileSync(tasksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return { path: tasksPath, action: "removed" };
  }

  filtered.push(buildOrcamonIdeTask(options));
  data.version = data.version || "2.0.0";
  data.tasks = filtered;
  fs.writeFileSync(tasksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return { path: tasksPath, action: "installed" };
}

function setIdeAutostartEnabled(enabled, options = {}) {
  const dirs = options.userDirs || getIdeUserDirs(options);
  const results = [];
  for (const dir of dirs) {
    const res = updateIdeTasksJson(dir, !!enabled, options);
    if (res) results.push(res);
  }
  return { enabled: !!enabled, results };
}

module.exports = {
  ENSURE_SCRIPT,
  TASK_LABEL,
  buildOrcamonIdeTask,
  getIdeUserDirs,
  isIdeAutostartInstalled,
  resolveNodeExecutable,
  setIdeAutostartEnabled,
  updateIdeTasksJson,
};
