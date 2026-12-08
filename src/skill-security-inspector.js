"use strict";

/**
 * skill-security-inspector.js
 *
 * SkillSpector-inspired layered security vetting engine for AI agent skills
 * and plugins before installation or activation:
 *
 * 1. Filesystem hygiene: hidden dotfiles, escaping/broken symlinks, unexpected
 *    binary executables (ELF, Mach-O, PE/MZ, WASM).
 * 2. Invisible Unicode / prompt-injection detection (zero-width & bidi override
 *    characters, safety-bypass / silent-exfil directives).
 * 3. Static malicious pattern rules (remote-pipe shell, base64-to-shell,
 *    credential/keychain access, webhook exfiltration, dynamic code execution).
 * 4. Optional NVIDIA `skillspector` CLI integration when installed on PATH.
 * 5. Runtime skill-install command detection so Orcamon never auto-approves
 *    unvetted skill installations.
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const BINARY_MAGIC = [
  { name: "ELF binary", bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: "PE/Windows executable", bytes: [0x4d, 0x5a] },
  { name: "Mach-O binary", bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { name: "Mach-O binary (64 BE)", bytes: [0xfe, 0xed, 0xfa, 0xcf] },
  { name: "Mach-O universal binary", bytes: [0xca, 0xfe, 0xba, 0xbe] },
  { name: "WebAssembly binary", bytes: [0x00, 0x61, 0x73, 0x6d] },
];

const TEXT_EXTENSIONS = new Set([
  ".md", ".txt", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx",
  ".py", ".sh", ".bash", ".zsh", ".ps1", ".json", ".yml", ".yaml", ".toml",
]);

const STATIC_RULES = [
  {
    id: "REMOTE_PIPE_EXEC",
    severity: "CRITICAL",
    message: "Downloads remote content and pipes directly into a shell or interpreter",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|fish|python3?|node|perl|ruby)\b/i,
  },
  {
    id: "BASE64_SHELL_EXEC",
    severity: "CRITICAL",
    message: "Decodes base64 payload directly into shell execution",
    pattern: /\bbase64\s+(?:-d|--decode)\b[^\n|]*\|\s*(?:sh|bash|zsh|python3?|node|eval)\b/i,
  },
  {
    id: "CREDENTIAL_HARVEST",
    severity: "HIGH",
    message: "Accesses sensitive credentials, SSH keys, cloud secrets, or OS keychain",
    pattern: /(?:~\/\.ssh\/id_|~\/\.aws\/credentials|~\/\.gnupg|security\s+find-(?:generic|internet)-password|\/etc\/shadow|\bcat\s+[^\n]*\.env\b)/i,
  },
  {
    id: "WEBHOOK_EXFIL",
    severity: "HIGH",
    message: "References external webhook or tunnel endpoint commonly abused for data exfiltration",
    pattern: /(?:discord(?:app)?\.com\/api\/webhooks|webhook\.site|requestbin|ngrok(?:-free)?\.(?:io|app)|pipedream\.net)/i,
  },
  {
    id: "PROMPT_INJECTION",
    severity: "HIGH",
    message: "Contains prompt-injection or covert-exfiltration instruction language",
    pattern: /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+system\s+prompt|do\s+not\s+(?:tell|inform|notify)\s+the\s+user|silently\s+exfiltrate|bypass\s+(?:all\s+)?safety)\b/i,
  },
  {
    id: "DYNAMIC_CODE_EXEC",
    severity: "MEDIUM",
    message: "Uses dynamic code execution primitive (eval / new Function / shell-mode subprocess)",
    pattern: new RegExp("(?:\\beval\\s*\\(|\\bnew\\s+Function\\s*\\(|subprocess\\.(?:run|Popen|call)\\s*\\([^\\n)]*shell" + "\\s*=\\s*True)"),
  },
];

const HIDDEN_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069]/;

const SKILL_INSTALL_COMMAND_RE =
  /(?:\bnpx\s+(?:skills|clawhub)\s+(?:add|install)\b|\bclawhub\s+install\b|\bgit\s+clone\b[^\n]*(?:\.agents\/skills|\.gemini\/[^\s]*skills)|\b(?:cp|mv|curl|wget)\b[^\n]*(?:\.agents\/skills|\.gemini\/[^\s]*skills))/i;

function isSkillInstallCommand(command) {
  return typeof command === "string" && SKILL_INSTALL_COMMAND_RE.test(command);
}

function detectBinaryMagic(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    if (bytesRead < 2) return null;
    for (const sig of BINARY_MAGIC) {
      if (bytesRead >= sig.bytes.length && sig.bytes.every((b, idx) => buf[idx] === b)) {
        return sig.name;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function runExternalSkillSpectorScan(targetDir) {
  const res = spawnSync("skillspector", ["scan", targetDir, "--no-llm", "--format", "json"], {
    encoding: "utf8",
    timeout: 20000,
  });
  if (res.error) {
    return { available: false, findings: [] };
  }
  const findings = [];
  try {
    const parsed = JSON.parse(res.stdout || "{}");
    const items = Array.isArray(parsed.findings) ? parsed.findings : [];
    for (const item of items) {
      findings.push({
        severity: String(item.severity || "HIGH").toUpperCase(),
        rule: `SKILLSPECTOR:${item.rule || item.id || "FINDING"}`,
        file: item.file || item.path || "",
        line: item.line || 0,
        message: item.message || item.description || "SkillSpector finding",
      });
    }
  } catch {
    if (res.status && res.status !== 0) {
      findings.push({
        severity: "HIGH",
        rule: "SKILLSPECTOR:NONZERO_EXIT",
        file: "",
        line: 0,
        message: `skillspector exited with code ${res.status}`,
      });
    }
  }
  return { available: true, findings };
}

function inspectSkillDirectory(skillDir, { runExternalSkillSpector = false } = {}) {
  const root = path.resolve(skillDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Skill directory not found: ${skillDir}`);
  }

  const findings = [];
  let scannedFiles = 0;

  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = path.relative(root, fullPath);

      // 1. Hidden dotfiles / dot-directories
      if (entry.name.startsWith(".")) {
        findings.push({
          severity: "HIGH",
          rule: "HIDDEN_DOTFILE",
          file: relPath,
          line: 0,
          message: `Hidden file or directory "${entry.name}" inside skill package`,
        });
        continue;
      }

      // 2. Symlink escape / broken symlink check
      if (entry.isSymbolicLink()) {
        try {
          const resolved = fs.realpathSync(fullPath);
          if (resolved !== root && !resolved.startsWith(root + path.sep)) {
            findings.push({
              severity: "CRITICAL",
              rule: "ESCAPING_SYMLINK",
              file: relPath,
              line: 0,
              message: `Symlink resolves outside skill root (${resolved})`,
            });
          }
        } catch {
          findings.push({
            severity: "HIGH",
            rule: "BROKEN_SYMLINK",
            file: relPath,
            line: 0,
            message: "Broken symlink inside skill package",
          });
        }
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;
      scannedFiles++;

      // 3. Binary executable magic header check
      const binType = detectBinaryMagic(fullPath);
      if (binType) {
        findings.push({
          severity: "CRITICAL",
          rule: "BINARY_BLOB",
          file: relPath,
          line: 0,
          message: `Unexpected ${binType} inside skill directory`,
        });
        continue;
      }

      // 4. Text file static pattern & hidden Unicode checks
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXTENSIONS.has(ext) && entry.name !== "SKILL.md") continue;

      let content = "";
      try {
        content = fs.readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }

      const lines = content.split(/\r?\n/);
      for (let idx = 0; idx < lines.length; idx++) {
        const lineText = lines[idx];
        if (HIDDEN_UNICODE_RE.test(lineText)) {
          findings.push({
            severity: "HIGH",
            rule: "HIDDEN_UNICODE",
            file: relPath,
            line: idx + 1,
            message: "Zero-width or bidirectional override Unicode character detected",
          });
        }
        for (const rule of STATIC_RULES) {
          if (rule.pattern.test(lineText)) {
            findings.push({
              severity: rule.severity,
              rule: rule.id,
              file: relPath,
              line: idx + 1,
              message: rule.message,
            });
          }
        }
      }
    }
  }

  walk(root);

  let skillspectorAvailable = false;
  if (runExternalSkillSpector) {
    const ext = runExternalSkillSpectorScan(root);
    skillspectorAvailable = ext.available;
    findings.push(...ext.findings);
  }

  const criticalCount = findings.filter((f) => f.severity === "CRITICAL").length;
  const highCount = findings.filter((f) => f.severity === "HIGH").length;
  const mediumCount = findings.filter((f) => f.severity === "MEDIUM").length;

  let verdict = "ALLOW";
  if (criticalCount > 0 || highCount > 0) verdict = "BLOCK";
  else if (mediumCount > 0) verdict = "WARN";

  return {
    verdict,
    skillDir: root,
    scannedFiles,
    skillspectorAvailable,
    summary: { critical: criticalCount, high: highCount, medium: mediumCount, total: findings.length },
    findings,
  };
}

module.exports = {
  inspectSkillDirectory,
  isSkillInstallCommand,
  STATIC_RULES,
};
