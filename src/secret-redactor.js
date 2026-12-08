"use strict";

/**
 * secret-redactor.js
 *
 * Deterministic secret scrubber for Orcamon HUD titles, permission previews,
 * diagnostic logs, and local recap entries. Replaces common API keys, tokens,
 * JWTs, and inline secret assignments with `[REDACTED]`.
 */

const SECRET_PATTERNS = [
  // OpenAI / Anthropic / Stripe-style sk- keys
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  // Google / Gemini API keys
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  // GitHub classic & fine-grained PATs
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  // AWS access key IDs
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  // Slack tokens
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  // Telegram bot tokens
  /\b[0-9]{8,10}:AA[A-Za-z0-9_-]{20,}\b/g,
  // JWTs (header.payload.signature)
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // Authorization Bearer tokens
  /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi,
  // Inline KEY=VALUE assignments for common secret variable names
  /(\b[A-Z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|BOT_TOKEN|PRIVATE_KEY|PASSWORD|PASSWD)\s*[:=]\s*['"]?)([^\s'",;]{8,})(['"]?)/gi,
];

function redactSecrets(input) {
  if (typeof input !== "string" || !input) return input;
  let out = input;
  for (let i = 0; i < SECRET_PATTERNS.length; i++) {
    const pattern = SECRET_PATTERNS[i];
    if (i === SECRET_PATTERNS.length - 2) {
      out = out.replace(pattern, "$1[REDACTED]");
    } else if (i === SECRET_PATTERNS.length - 1) {
      out = out.replace(pattern, "$1[REDACTED]$3");
    } else {
      out = out.replace(pattern, "[REDACTED]");
    }
  }
  return out;
}

function containsPotentialSecret(input) {
  if (typeof input !== "string" || !input) return false;
  return redactSecrets(input) !== input;
}

module.exports = {
  redactSecrets,
  containsPotentialSecret,
};
