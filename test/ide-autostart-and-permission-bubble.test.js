"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const {
  TASK_LABEL,
  isIdeAutostartInstalled,
  setIdeAutostartEnabled,
} = require("../src/ide-autostart");
const {
  PERMISSION_GROUP_ID,
  isAntigravityPermissionHookInstalled,
  setAntigravityPermissionHookEnabled,
} = require("../src/antigravity-permission-hook");
const { handlePermissionPost } = require("../src/server-route-permission");

test("ide-autostart toggles Orcamon folderOpen task while preserving existing tasks", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-ide-autostart-"));
  const userDir = path.join(tmpDir, "Antigravity", "User");
  fs.mkdirSync(userDir, { recursive: true });
  const tasksPath = path.join(userDir, "tasks.json");
  fs.writeFileSync(
    tasksPath,
    JSON.stringify({ version: "2.0.0", tasks: [{ label: "My Custom Build", type: "shell", command: "npm test" }] }, null, 2),
    "utf8"
  );

  try {
    assert.equal(isIdeAutostartInstalled({ userDirs: [userDir] }), false);

    const enabledRes = setIdeAutostartEnabled(true, { userDirs: [userDir], nodePath: "/usr/local/bin/node" });
    assert.equal(enabledRes.enabled, true);
    assert.equal(isIdeAutostartInstalled({ userDirs: [userDir] }), true);

    const afterEnable = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
    assert.equal(afterEnable.tasks.length, 2);
    assert.equal(afterEnable.tasks[0].label, "My Custom Build");
    assert.equal(afterEnable.tasks[1].label, TASK_LABEL);
    assert.equal(afterEnable.tasks[1].runOptions.runOn, "folderOpen");

    const disabledRes = setIdeAutostartEnabled(false, { userDirs: [userDir] });
    assert.equal(disabledRes.enabled, false);
    assert.equal(isIdeAutostartInstalled({ userDirs: [userDir] }), false);

    const afterDisable = JSON.parse(fs.readFileSync(tasksPath, "utf8"));
    assert.equal(afterDisable.tasks.length, 1);
    assert.equal(afterDisable.tasks[0].label, "My Custom Build");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("antigravity-permission-hook toggles PreToolUse entry without touching clawd group", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orcamon-agy-hook-"));
  const hooksPath = path.join(tmpDir, "hooks.json");
  fs.writeFileSync(hooksPath, JSON.stringify({ clawd: { Stop: [] } }, null, 2), "utf8");

  try {
    assert.equal(isAntigravityPermissionHookInstalled({ hooksPath }), false);

    const on = setAntigravityPermissionHookEnabled(true, { hooksPath, nodeBin: "/usr/local/bin/node" });
    assert.equal(on.action, "installed");
    assert.equal(isAntigravityPermissionHookInstalled({ hooksPath }), true);

    const parsedOn = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.ok(parsedOn.clawd);
    assert.ok(parsedOn[PERMISSION_GROUP_ID]);
    assert.equal(parsedOn[PERMISSION_GROUP_ID].PreToolUse.length, 1);

    const off = setAntigravityPermissionHookEnabled(false, { hooksPath });
    assert.equal(off.action, "removed");
    assert.equal(isAntigravityPermissionHookInstalled({ hooksPath }), false);

    const parsedOff = JSON.parse(fs.readFileSync(hooksPath, "utf8"));
    assert.ok(parsedOff.clawd);
    assert.equal(parsedOff[PERMISSION_GROUP_ID], undefined);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("server-route-permission shows Allow/Deny popup bubble for antigravity-cli when enabled", async () => {
  const shown = [];
  const pending = [];
  const res = new EventEmitter();
  res.writableFinished = false;
  res.headersSent = false;
  res.writeHead = (code) => { res.statusCode = code; };
  res.end = (body) => { res.body = body; res.writableFinished = true; };

  const ctx = {
    doNotDisturb: false,
    pendingPermissions: pending,
    isAgentEnabled: () => true,
    isAntigravityPermissionBubbleEnabled: () => true,
    arePermissionBubblesEnabled: () => true,
    permissionBubblesEnabled: true,
    hideBubbles: false,
    permLog: () => {},
    addPendingPermission: (entry) => pending.push(entry),
    updateSession: () => {},
    showPermissionBubble: (entry) => shown.push(entry),
    resolvePermissionEntry: () => {},
    maybeStartRemoteApproval: () => {},
  };

  const payload = JSON.stringify({
    agent_id: "antigravity-cli",
    session_id: "antigravity:test-1",
    tool_name: "run_command",
    tool_input: { CommandLine: "npm test", Cwd: "/tmp/demo" },
    cwd: "/tmp/demo",
  });

  const req = new EventEmitter();
  req.headers = { "content-type": "application/json" };
  req.socket = { remoteAddress: "127.0.0.1" };
  req.destroy = () => {};
  const createRequestHookRecorder = () => ({
    accepted() {},
    droppedByDnd() {},
    droppedByDisabled() {},
    droppedUnsupported() {},
    droppedByHeadless() {},
    droppedByOverflow() {},
    droppedByValidation() {},
    failed() {},
  });
  handlePermissionPost(req, res, { ctx, createRequestHookRecorder });
  req.emit("data", Buffer.from(payload));
  req.emit("end");
  await new Promise((r) => setImmediate(r));

  assert.equal(shown.length, 1);
  assert.equal(shown[0].isAntigravity, true);
  assert.equal(shown[0].agentId, "antigravity-cli");
  assert.equal(shown[0].toolName, "run_command");
  assert.equal(res.writableFinished, false);
});
