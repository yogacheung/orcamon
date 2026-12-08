"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildTerminalShellCommand,
  launchGeminiSession,
  resolveGeminiLaunchTarget,
} = require("../src/gemini-session-launcher");

test("resolveGeminiLaunchTarget finds ~/.gemini/bin/agy when PATH lacks it", () => {
  const target = resolveGeminiLaunchTarget({
    homeDir: "/Users/testuser",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: (p) => p === "/Users/testuser/.gemini/bin/agy",
    hasApp: () => false,
  });

  assert.deepEqual(target, {
    kind: "cli",
    executable: "/Users/testuser/.gemini/bin/agy",
  });
});

test("resolveGeminiLaunchTarget prefers gemini on PATH over agy", () => {
  const target = resolveGeminiLaunchTarget({
    homeDir: "/Users/testuser",
    envPath: "/opt/homebrew/bin:/usr/bin",
    platform: "darwin",
    isExecutable: (p) =>
      p === "/opt/homebrew/bin/gemini" || p === "/Users/testuser/.gemini/bin/agy",
    hasApp: () => false,
  });

  assert.deepEqual(target, {
    kind: "cli",
    executable: "/opt/homebrew/bin/gemini",
  });
});

test("resolveGeminiLaunchTarget falls back to Antigravity.app on macOS when no CLI is installed", () => {
  const target = resolveGeminiLaunchTarget({
    homeDir: "/Users/testuser",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: () => false,
    hasApp: (p) => p === "/Applications/Antigravity.app",
  });

  assert.deepEqual(target, {
    kind: "macos-app",
    appPath: "/Applications/Antigravity.app",
  });
});

test("buildTerminalShellCommand safely quotes folder and executable paths", () => {
  const cmd = buildTerminalShellCommand("/Users/testuser/my 'ai' repo", {
    kind: "cli",
    executable: "/Users/testuser/.gemini/bin/agy",
  });
  assert.equal(
    cmd,
    `cd '/Users/testuser/my '\\''ai'\\'' repo' && '/Users/testuser/.gemini/bin/agy'`
  );
});

test("launchGeminiSession invokes osascript with resolved absolute CLI path on macOS", () => {
  const calls = [];
  const target = launchGeminiSession("/Users/testuser/WorkDesk/ai-git", {
    homeDir: "/Users/testuser",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: (p) => p === "/Users/testuser/.gemini/bin/agy",
    hasApp: () => false,
    execFile: (cmd, args) => calls.push({ cmd, args }),
  });

  assert.equal(target.kind, "cli");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "osascript");
  assert.match(
    calls[0].args[1],
    /cd '\/Users\/testuser\/WorkDesk\/ai-git' && '\/Users\/testuser\/\.gemini\/bin\/agy'/
  );
});

test("launchGeminiSession opens Antigravity.app via open -a when no CLI exists on macOS", () => {
  const calls = [];
  const target = launchGeminiSession("/Users/testuser/WorkDesk/ai-git", {
    homeDir: "/Users/testuser",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: () => false,
    hasApp: (p) => p === "/Applications/Antigravity.app",
    execFile: (cmd, args) => calls.push({ cmd, args }),
  });

  assert.equal(target.kind, "macos-app");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "open");
  assert.deepEqual(calls[0].args, [
    "-a",
    "/Applications/Antigravity.app",
    "/Users/testuser/WorkDesk/ai-git",
  ]);
});
