#!/usr/bin/env node
"use strict";

/**
 * monitor-tasks.js
 *
 * Report one or more live tasks directly to Orcamon's local HTTP state server
 * so Orcamon animates state transitions and displays every concurrent task in
 * its floating Session HUD and Sessions Dashboard.
 *
 * Usage:
 *   npm run demo:tasks
 *   npm run monitor:tasks -- --id build-api --title "Build API" --state working
 *   npm run monitor:tasks -- --id build-api --state done
 */

const http = require("node:http");
const { getServerPortCandidates } = require("../hooks/server-config");
const { probePort } = require("./ensure-orcamon-running");

async function findActivePort() {
  const ports = typeof getServerPortCandidates === "function"
    ? getServerPortCandidates()
    : [23333];
  for (const port of ports) {
    if (await probePort(port)) return port;
  }
  return null;
}

function postState(port, payload) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/state",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": body.length,
        },
        timeout: 1500,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      }
    );
    req.on("timeout", () => { req.destroy(); reject(new Error("Request timed out")); });
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runDemo(port) {
  const tasks = [
    { id: "orcamon-task-api", title: "Refactor Auth API", agentId: "claude-code" },
    { id: "orcamon-task-tests", title: "Run Unit Tests", agentId: "codex" },
    { id: "orcamon-task-ui", title: "Build Theme Assets", agentId: "antigravity-cli" },
    { id: "orcamon-task-audit", title: "Security & CVE Audit", agentId: "gemini-cli" },
  ];

  console.log(`Streaming 4 concurrent tasks to Orcamon on 127.0.0.1:${port}...`);
  const send = (task, state, event) => postState(port, {
    session_id: task.id,
    session_title: task.title,
    agent_id: task.agentId,
    state,
    event,
    cwd: process.cwd(),
  });

  // Phase 1: Task 1 thinking
  console.log("  [1/5] Task 1 thinking: Refactor Auth API");
  await send(tasks[0], "thinking", "UserPromptSubmit");
  await sleep(2200);

  // Phase 2: Task 1 working (typing)
  console.log("  [2/5] Task 1 working: Refactor Auth API");
  await send(tasks[0], "working", "PreToolUse");
  await sleep(2200);

  // Phase 3: Task 2 joins -> 2 concurrent tasks (juggling!)
  console.log("  [3/5] 2 concurrent tasks (juggling): + Run Unit Tests");
  await send(tasks[1], "working", "PreToolUse");
  await sleep(2600);

  // Phase 4: Task 3 & Task 4 join -> 4 concurrent tasks (building!)
  console.log("  [4/5] 4 concurrent tasks (building): + Build Theme Assets, + Security & CVE Audit");
  await send(tasks[2], "working", "PreToolUse");
  await send(tasks[3], "thinking", "UserPromptSubmit");
  await sleep(3200);

  // Phase 5: Tasks complete -> attention celebration
  console.log("  [5/5] All tasks complete -> attention celebration");
  for (const t of tasks) {
    await send(t, "attention", "Stop");
  }
  await sleep(1800);
  for (const t of tasks) {
    await send(t, "idle", "SessionEnd");
  }
  console.log("Multi-task monitor demo complete.");
}

async function main() {
  const args = process.argv.slice(2);
  let demo = false;
  let id = "custom-task-1";
  let title = "Workspace Task";
  let state = "working";
  let agentId = "antigravity-cli";

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--demo") demo = true;
    else if (a === "--id" && args[i + 1]) id = args[++i];
    else if (a === "--title" && args[i + 1]) title = args[++i];
    else if (a === "--state" && args[i + 1]) state = args[++i];
    else if (a === "--agent" && args[i + 1]) agentId = args[++i];
  }

  const port = await findActivePort();
  if (!port) {
    console.error("Orcamon is not running. Start it first with `npm start` or `node scripts/ensure-orcamon-running.js`.");
    process.exit(1);
  }

  if (demo) {
    await runDemo(port);
    return;
  }

  const eventMap = {
    thinking: "UserPromptSubmit",
    working: "PreToolUse",
    juggling: "SubagentStart",
    notification: "Notification",
    error: "PostToolUseFailure",
    attention: "Stop",
    done: "SessionEnd",
    idle: "SessionEnd",
  };
  const resolvedState = state === "done" ? "idle" : state;
  const code = await postState(port, {
    session_id: id,
    session_title: title,
    agent_id: agentId,
    state: resolvedState,
    event: eventMap[state] || "PreToolUse",
    cwd: process.cwd(),
  });
  console.log(`Reported task "${title}" (${id}) -> ${resolvedState} [HTTP ${code}]`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("monitor-tasks failed:", (err && err.message) || err);
    process.exit(1);
  });
}

module.exports = { findActivePort, postState };
