"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  launchNewIdeWindow,
  resolveIdeWindowLauncher,
} = require("../src/ide-window-launcher");

test("resolveIdeWindowLauncher prefers Antigravity IDE CLI on macOS", () => {
  const target = resolveIdeWindowLauncher({
    homeDir: "/Users/test",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: (p) =>
      p === "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide"
      || p === "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    hasApp: () => false,
  });

  assert.deepEqual(target, {
    kind: "cli",
    executable: "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide",
  });
});

test("launchNewIdeWindow runs CLI with --new-window and folder", () => {
  const calls = [];
  const target = launchNewIdeWindow("/Users/test/WorkDesk/project", {
    homeDir: "/Users/test",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: (p) =>
      p === "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide",
    hasApp: () => false,
    execFile: (cmd, args) => calls.push({ cmd, args }),
  });

  assert.equal(target.kind, "cli");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide");
  assert.deepEqual(calls[0].args, ["--new-window", "/Users/test/WorkDesk/project"]);
});

test("launchNewIdeWindow opens empty window when folder is omitted", () => {
  const calls = [];
  launchNewIdeWindow(null, {
    homeDir: "/Users/test",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: (p) =>
      p === "/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide",
    hasApp: () => false,
    execFile: (cmd, args) => calls.push({ cmd, args }),
  });

  assert.deepEqual(calls[0].args, ["--new-window"]);
});

test("launchNewIdeWindow falls back to open -n -a on macOS when only .app bundle exists", () => {
  const calls = [];
  const target = launchNewIdeWindow("/Users/test/WorkDesk/project", {
    homeDir: "/Users/test",
    envPath: "/usr/bin:/bin",
    platform: "darwin",
    isExecutable: () => false,
    hasApp: (p) => p === "/Applications/Antigravity IDE.app",
    execFile: (cmd, args) => calls.push({ cmd, args }),
  });

  assert.equal(target.kind, "macos-app");
  assert.equal(calls[0].cmd, "open");
  assert.deepEqual(calls[0].args, ["-n", "-a", "/Applications/Antigravity IDE.app", "/Users/test/WorkDesk/project"]);
});
