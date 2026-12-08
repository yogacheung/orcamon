"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

function isExecutableFile(filePath, platform = process.platform) {
  if (!filePath || typeof filePath !== "string") return false;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function isExistingAppBundle(appPath) {
  if (!appPath || typeof appPath !== "string") return false;
  try {
    return fs.existsSync(appPath);
  } catch {
    return false;
  }
}

function buildIdeCliCandidates(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const envPath = options.envPath !== undefined ? options.envPath : (process.env.PATH || "");
  const pathDirs = envPath
    .split(platform === "win32" ? ";" : ":")
    .map((dir) => dir.trim())
    .filter(Boolean);

  const seen = new Set();
  const candidates = [];
  const push = (p) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    candidates.push(p);
  };

  if (platform === "darwin") {
    push("/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide");
    push(path.join(homeDir, ".antigravity-ide", "antigravity-ide", "bin", "agy-ide"));
    push("/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity");
    push("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code");
    push("/Applications/Cursor.app/Contents/Resources/app/bin/cursor");
  }

  const names = platform === "win32"
    ? ["agy-ide.cmd", "antigravity-ide.cmd", "antigravity.cmd", "code.cmd", "cursor.cmd"]
    : ["agy-ide", "antigravity-ide", "antigravity", "code", "cursor"];

  for (const name of names) {
    for (const dir of pathDirs) {
      push(path.join(dir, name));
    }
  }

  return candidates;
}

function resolveIdeWindowLauncher(options = {}) {
  const platform = options.platform || process.platform;
  const checkExec = options.isExecutable || ((p) => isExecutableFile(p, platform));
  const checkApp = options.hasApp || isExistingAppBundle;

  for (const cli of buildIdeCliCandidates(options)) {
    if (checkExec(cli)) {
      return { kind: "cli", executable: cli };
    }
  }

  if (platform === "darwin") {
    const apps = [
      "/Applications/Antigravity IDE.app",
      "/Applications/Antigravity.app",
      "/Applications/Visual Studio Code.app",
      "/Applications/Cursor.app",
    ];
    for (const appPath of apps) {
      if (checkApp(appPath)) {
        return { kind: "macos-app", appPath };
      }
    }
  }

  return { kind: "missing" };
}

function launchNewIdeWindow(folder = null, options = {}) {
  const runExecFile = options.execFile || execFile;
  const onError = options.onError || ((err) => {
    if (err) console.warn("Orcamon: failed to open new IDE window:", err.message);
  });

  const target = resolveIdeWindowLauncher(options);
  if (target.kind === "cli") {
    const args = ["--new-window"];
    if (folder) args.push(folder);
    runExecFile(target.executable, args, onError);
    return target;
  }

  if (target.kind === "macos-app") {
    const args = ["-n", "-a", target.appPath];
    if (folder) args.push(folder);
    runExecFile("open", args, onError);
    return target;
  }

  onError(new Error("No supported IDE (Antigravity IDE, VS Code, Cursor) found."));
  return target;
}

module.exports = {
  buildIdeCliCandidates,
  launchNewIdeWindow,
  resolveIdeWindowLauncher,
};
