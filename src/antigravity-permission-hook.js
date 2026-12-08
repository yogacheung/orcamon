"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { resolveNodeBin } = require("../hooks/server-config");

const PERMISSION_GROUP_ID = "orcamon-permission";
const DEFAULT_HOOKS_PATH = path.join(os.homedir(), ".gemini", "config", "hooks.json");
const HOOK_SCRIPT = path.resolve(__dirname, "..", "hooks", "antigravity-hook.js");

function quoteShellSingleArg(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function buildPreToolUseCommand(options = {}) {
  const nodeBin = options.nodeBin || resolveNodeBin();
  const hookScript = options.hookScript || HOOK_SCRIPT;
  if (process.platform === "win32") {
    return `"${nodeBin}" "${hookScript}" PreToolUse`;
  }
  return `${quoteShellSingleArg(nodeBin)} ${quoteShellSingleArg(hookScript)} 'PreToolUse'`;
}

function isAntigravityPermissionHookInstalled(options = {}) {
  const hooksPath = options.hooksPath || DEFAULT_HOOKS_PATH;
  if (!fs.existsSync(hooksPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    const group = parsed && parsed[PERMISSION_GROUP_ID];
    return !!(group && Array.isArray(group.PreToolUse) && group.PreToolUse.length > 0);
  } catch {
    return false;
  }
}

function setAntigravityPermissionHookEnabled(enabled, options = {}) {
  const hooksPath = options.hooksPath || DEFAULT_HOOKS_PATH;
  const dir = path.dirname(hooksPath);
  let data = {};

  if (fs.existsSync(hooksPath)) {
    const parsed = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed;
    }
  } else if (!enabled) {
    return { path: hooksPath, action: "unchanged" };
  }

  if (!enabled) {
    if (!Object.prototype.hasOwnProperty.call(data, PERMISSION_GROUP_ID)) {
      return { path: hooksPath, action: "unchanged" };
    }
    delete data[PERMISSION_GROUP_ID];
    fs.writeFileSync(hooksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    return { path: hooksPath, action: "removed" };
  }

  fs.mkdirSync(dir, { recursive: true });
  data[PERMISSION_GROUP_ID] = {
    PreToolUse: [
      {
        matcher: "",
        hooks: [
          {
            type: "command",
            command: buildPreToolUseCommand(options),
            timeout: 600,
          },
        ],
      },
    ],
  };
  fs.writeFileSync(hooksPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return { path: hooksPath, action: "installed" };
}

module.exports = {
  DEFAULT_HOOKS_PATH,
  HOOK_SCRIPT,
  PERMISSION_GROUP_ID,
  buildPreToolUseCommand,
  isAntigravityPermissionHookInstalled,
  setAntigravityPermissionHookEnabled,
};
