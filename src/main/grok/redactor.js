'use strict';

const SENSITIVE_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._\-+=\/]+/gi,
  /\bxai-[A-Za-z0-9_\-]+/gi,
  /"(access_token|refresh_token|id_token|authorization)"\s*:\s*"[^"]*"/gi,
  /(access_token|refresh_token|id_token|authorization)\s*[:=]\s*\S+/gi,
  /sk-[A-Za-z0-9]{10,}/gi,
];

/**
 * Redact sensitive tokens from diagnostic strings.
 * @param {unknown} input
 * @returns {string}
 */
function redact(input) {
  if (input == null) return '';
  let text = typeof input === 'string' ? input : safeStringify(input);
  for (const re of SENSITIVE_PATTERNS) {
    text = text.replace(re, '[REDACTED]');
  }
  // Truncate home-like absolute paths somewhat
  text = text.replace(/([A-Za-z]:\\|\/)Users[\\/][^\\/\s]+/gi, '$1Users/[user]');
  text = text.replace(/\/home\/[^/\s]+/gi, '/home/[user]');
  return text;
}

function safeStringify(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Build a short diagnostic object safe for logs.
 * @param {object} info
 */
function diag(info) {
  const out = {};
  for (const [k, v] of Object.entries(info || {})) {
    if (v == null) continue;
    if (typeof v === 'string') out[k] = redact(v).slice(0, 500);
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else out[k] = redact(safeStringify(v)).slice(0, 500);
  }
  return out;
}

module.exports = {
  redact,
  diag,
};
