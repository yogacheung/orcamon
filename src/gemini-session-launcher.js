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

function quotePosixShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function escapeAppleScriptString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildCandidatePaths(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const envPath = options.envPath !== undefined ? options.envPath : (process.env.PATH || "");
  const pathDirs = envPath
    .split(platform === "win32" ? ";" : ":")
    .map((dir) => dir.trim())
    .filter(Boolean);

  const names = platform === "win32"
    ? ["gemini.cmd", "gemini.exe", "agy.exe", "agy.cmd"]
    : ["gemini", "agy"];

  const wellKnownDirs = platform === "win32"
    ? [
        path.join(homeDir, ".gemini", "bin"),
        path.join(homeDir, ".local", "bin"),
      ]
    : [
        path.join(homeDir, ".gemini", "bin"),
        path.join(homeDir, ".gemini", "antigravity", "bin"),
        path.join(homeDir, ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        path.join(homeDir, ".antigravity", "antigravity", "bin"),
      ];

  const seen = new Set();
  const candidates = [];
  const pushCandidate = (candidate) => {
    if (!candidate || seen.has(candidate)) return;
    seen.add(candidate);
    candidates.push(candidate);
  };

  // Prefer PATH matches first (gemini before agy)
  for (const name of names) {
    for (const dir of pathDirs) {
      pushCandidate(path.join(dir, name));
    }
  }

  // Then check well-known install directories (including ~/.gemini/bin/agy)
  for (const dir of wellKnownDirs) {
    for (const name of names) {
      pushCandidate(path.join(dir, name));
    }
  }

  return candidates;
}

function resolveGeminiLaunchTarget(options = {}) {
  const platform = options.platform || process.platform;
  const checkExec = options.isExecutable || ((p) => isExecutableFile(p, platform));
  const checkApp = options.hasApp || isExistingAppBundle;

  const candidates = buildCandidatePaths(options);
  for (const candidate of candidates) {
    if (checkExec(candidate)) {
      return { kind: "cli", executable: candidate };
    }
  }

  if (platform === "darwin") {
    const appCandidates = [
      "/Applications/Antigravity.app",
      "/Applications/Antigravity IDE.app",
      "/Applications/Gemini.app",
    ];
    for (const appPath of appCandidates) {
      if (checkApp(appPath)) {
        return { kind: "macos-app", appPath };
      }
    }
  }

  return { kind: "missing" };
}

function buildTerminalShellCommand(folder, target) {
  const cdPart = `cd ${quotePosixShell(folder)}`;
  if (target && target.kind === "cli" && target.executable) {
    return `${cdPart} && ${quotePosixShell(target.executable)}`;
  }
  const msg = "Gemini/Antigravity CLI not found. Install Gemini CLI (npm i -g @google/gemini-cli) or Antigravity CLI (~/.gemini/bin/agy).";
  return `${cdPart} && printf '%s\\n' ${quotePosixShell(msg)}`;
}

function launchGeminiSession(folder, options = {}) {
  const targetFolder = folder || os.homedir();
  const platform = options.platform || process.platform;
  const runExecFile = options.execFile || execFile;
  const onError = options.onError || ((err) => {
    if (err) console.warn("Orcamon: failed to launch Gemini session:", err.message);
  });

  const target = resolveGeminiLaunchTarget(options);

  if (platform === "darwin") {
    if (target.kind === "macos-app") {
      runExecFile("open", ["-a", target.appPath, targetFolder], onError);
      return target;
    }
    const shellCmd = buildTerminalShellCommand(targetFolder, target);
    const appleScriptCmd = escapeAppleScriptString(shellCmd);
    runExecFile(
      "osascript",
      [
        "-e",
        `tell application "Terminal" to do script "${appleScriptCmd}"`,
        "-e",
        'tell application "Terminal" to activate',
      ],
      onError
    );
    return target;
  }

  if (target.kind === "cli") {
    runExecFile(target.executable, [], { cwd: targetFolder }, onError);
  }
  return target;
}

module.exports = {
  buildCandidatePaths,
  buildTerminalShellCommand,
  escapeAppleScriptString,
  isExecutableFile,
  launchGeminiSession,
  quotePosixShell,
  resolveGeminiLaunchTarget,
};
