'use strict';

const ALLOW_PREFIXES = ['LC_', 'LANG'];
const ALLOW_KEYS = new Set([
  'PATH',
  'Path',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'LANGUAGE',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'NO_PROXY',
  'https_proxy',
  'http_proxy',
  'no_proxy',
  'ALL_PROXY',
  'all_proxy',
  'SystemRoot',
  'SYSTEMROOT',
  'ComSpec',
  'COMSPEC',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'USERNAME',
  'USERDOMAIN',
  'windir',
  'WINDIR',
]);

const STRIP_KEYS = new Set([
  'XAI_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'CLAUDE_API_KEY',
  'MINIMAX_API_KEY',
]);

/**
 * Build a sanitized environment for Grok CLI (OAuth-only, no API keys).
 * @param {NodeJS.ProcessEnv} [source]
 * @returns {NodeJS.ProcessEnv}
 */
function buildOAuthOnlyEnvironment(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (value == null) continue;
    if (STRIP_KEYS.has(key)) continue;
    if (ALLOW_KEYS.has(key) || ALLOW_PREFIXES.some((p) => key.startsWith(p))) {
      env[key] = value;
    }
  }
  // Explicitly ensure stripped keys are absent even if inherited later
  for (const k of STRIP_KEYS) {
    delete env[k];
  }
  return env;
}

module.exports = {
  buildOAuthOnlyEnvironment,
  STRIP_KEYS,
  ALLOW_KEYS,
};
