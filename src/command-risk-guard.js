"use strict";

/**
 * command-risk-guard.js
 *
 * Deterministic high-risk shell command analyzer for Orcamon permission
 * automation guardrails. Flags destructive filesystem, git, database,
 * remote-execution, and credential-exfiltration commands so unattended
 * auto-approve never silently runs them.
 */

const { isSkillInstallCommand } = require("./skill-security-inspector");

const HIGH_RISK_RULES = [
  {
    id: "destructive-rm",
    label: "Recursive force delete",
    pattern: /\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive)\b/i,
  },
  {
    id: "git-force-push",
    label: "Git force push",
    pattern: /\bgit\s+push\b[^\n]*(?:\s-f\b|\s--force\b|\s--force-with-lease\b)/i,
  },
  {
    id: "sql-destroy",
    label: "Destructive SQL statement",
    pattern: /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA)|TRUNCATE\s+TABLE)\b/i,
  },
  {
    id: "pipe-to-shell",
    label: "Remote script piped to shell",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|fish|pwsh|powershell)\b/i,
  },
  {
    id: "disk-format",
    label: "Low-level disk write/format",
    pattern: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=|diskutil\s+eraseDisk)\b/i,
  },
  {
    id: "world-writable-chmod",
    label: "World-writable permission change",
    pattern: /\bchmod\s+(?:-R\s+)?0?777\b/i,
  },
  {
    id: "credential-access",
    label: "Sensitive credential file access",
    pattern: /(?:~\/\.ssh\/id_[a-z0-9_]+|\/etc\/shadow|~\/\.aws\/credentials|\bcat\s+[^\n]*\.env(?:\.local|\.production)?\b)/i,
  },
];

function assessCommandRisk(command) {
  if (typeof command !== "string" || !command.trim()) {
    return { risk: "low", reasons: [] };
  }
  const reasons = [];
  for (const rule of HIGH_RISK_RULES) {
    if (rule.pattern.test(command)) {
      reasons.push({ id: rule.id, label: rule.label });
    }
  }
  if (isSkillInstallCommand(command)) {
    reasons.push({
      id: "unvetted-skill-install",
      label: "Skill installation requires security vetting (run npm run vet:skill)",
    });
  }
  return {
    risk: reasons.length > 0 ? "high" : "low",
    reasons,
  };
}

function isHighRiskCommand(command) {
  return assessCommandRisk(command).risk === "high";
}

module.exports = {
  HIGH_RISK_RULES,
  assessCommandRisk,
  isHighRiskCommand,
};
