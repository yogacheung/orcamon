#!/usr/bin/env node
"use strict";

/**
 * orcamon-run — Universal shell command wrapper for Orcamon.
 *
 * Runs any command with full stdio passthrough and streams its live lifecycle
 * (`working` -> `attention` on exit 0, or `error` on non-zero exit) to
 * Orcamon's local HTTP server so Orcamon animates and tracks it in the HUD.
 *
 * Usage:
 *   orcamon-run npm test
 *   orcamon-run --title "Docker Build" -- docker build .
 */

const crypto = require("node:crypto");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { findActivePort, postState } = require("./monitor-tasks");

function parseArgs(argv) {
  let title = null;
  let agentId = "antigravity-cli";
  const cmdArgs = [];
  let inCmd = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (inCmd) {
      cmdArgs.push(a);
    } else if (a === "--") {
      inCmd = true;
    } else if (a === "--title" && argv[i + 1]) {
      title = argv[++i];
    } else if (a === "--agent" && argv[i + 1]) {
      agentId = argv[++i];
    } else if (a === "--help" || a === "-h") {
      return { help: true };
    } else {
      inCmd = true;
      cmdArgs.push(a);
    }
  }
  return { help: false, title, agentId, cmdArgs };
}

async function safePost(port, payload) {
  if (!port) return;
  try {
    await postState(port, payload);
  } catch {
    // Never fail the user's command if Orcamon is offline or restarts mid-run.
  }
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help || !parsed.cmdArgs || parsed.cmdArgs.length === 0) {
    console.log("Usage: orcamon-run [--title \"Task Name\"] [--] <command> [args...]");
    process.exit(parsed.help ? 0 : 2);
  }

  const [command, ...args] = parsed.cmdArgs;
  const project = path.basename(process.cwd());
  const displayTitle = parsed.title || `${project}: ${[command, ...args].join(" ").slice(0, 48)}`;
  const sessionId = `orcamon-run-${crypto.randomBytes(4).toString("hex")}`;
  const port = await findActivePort();

  const send = (state, event) => safePost(port, {
    session_id: sessionId,
    session_title: displayTitle,
    agent_id: parsed.agentId,
    state,
    event,
    cwd: process.cwd(),
  });

  await send("working", "PreToolUse");
  const heartbeat = setInterval(() => {
    send("working", "PreToolUse");
  }, 15000);
  heartbeat.unref();

  const child = spawn(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });

  child.on("error", async (err) => {
    clearInterval(heartbeat);
    console.error(`orcamon-run: failed to start "${command}": ${err.message}`);
    await send("error", "PostToolUseFailure");
    process.exit(127);
  });

  child.on("close", async (code, signal) => {
    clearInterval(heartbeat);
    const exitCode = code === null ? (signal ? 128 : 1) : code;
    if (exitCode === 0) {
      await send("attention", "Stop");
    } else {
      await send("error", "PostToolUseFailure");
    }
    setTimeout(async () => {
      await send("idle", "SessionEnd");
      process.exit(exitCode);
    }, 300);
  });
}

if (require.main === module) {
  main();
}

module.exports = { parseArgs };
