#!/usr/bin/env node
"use strict";

/**
 * ensure-orcamon-running.js
 *
 * Idempotent launcher for IDE folder-open auto-start (.vscode/tasks.json).
 * Probes Orcamon's local state server; if already running, exits silently.
 * Otherwise launches `node launch.js` detached in the background.
 */

const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { getServerPortCandidates } = require("../hooks/server-config");

const ROOT = path.resolve(__dirname, "..");

function probePort(port, timeoutMs = 350) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port, path: "/state", timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      }
    );
    req.on("timeout", () => { req.destroy(); resolve(false); });
    req.on("error", () => resolve(false));
  });
}

async function isOrcamonRunning() {
  const ports = typeof getServerPortCandidates === "function"
    ? getServerPortCandidates()
    : [23333];
  for (const port of ports) {
    if (await probePort(port)) return port;
  }
  return null;
}

async function main() {
  const activePort = await isOrcamonRunning();
  if (activePort) {
    console.log(`Orcamon is already running (127.0.0.1:${activePort}).`);
    return;
  }
  const child = spawn(process.execPath, [path.join(ROOT, "launch.js")], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    env: { ...process.env },
  });
  child.unref();
  console.log(`Orcamon launched in background (pid ${child.pid}).`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Orcamon auto-start failed:", (err && err.message) || err);
    process.exit(1);
  });
}

module.exports = { isOrcamonRunning, probePort };
