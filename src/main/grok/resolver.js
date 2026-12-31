'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const { GROK_TIMEOUTS, INSTALL_HINTS } = require('./constants');
const { GrokError } = require('./errors');
const { redact } = require('./redactor');

/**
 * @typedef {{ executablePath: string, versionText: string, supportsAcp: boolean, supportedFlags: Set<string>, supportsLogin: boolean, supportsLogout: boolean }} GrokCliInfo
 */

class GrokCliResolver {
  constructor(options = {}) {
    this._cache = null;
    this._cacheAt = 0;
    this._cacheMs = options.cacheMs ?? GROK_TIMEOUTS.detectCacheMs;
    this._spawn = options.spawnImpl || spawn;
    this._fs = options.fsImpl || fs;
    this._platform = options.platform || process.platform;
    this._pathOverride = options.pathOverride || '';
  }

  setPathOverride(p) {
    this._pathOverride = (p || '').trim();
    this._cache = null;
  }

  /**
   * @param {boolean} [force]
   * @returns {Promise<GrokCliInfo>}
   */
  async detect(force = false) {
    const now = Date.now();
    if (!force && this._cache && now - this._cacheAt < this._cacheMs) {
      return this._cache;
    }

    const executablePath = await this._resolveExecutable();
    if (!executablePath) {
      throw new GrokError('CLI_NOT_FOUND', undefined, {
        details: { install: INSTALL_HINTS },
      });
    }

    const versionText = await this._runText(executablePath, ['version'], GROK_TIMEOUTS.version);
    let helpText = '';
    let supportedFlags = new Set();
    try {
      helpText = await this._runText(executablePath, ['--help'], GROK_TIMEOUTS.help);
      supportedFlags = parseFlagsFromHelp(helpText);
    } catch {
      // help failure is non-fatal
    }

    let supportsAcp = true;
    try {
      const agentHelp = await this._runText(executablePath, ['agent', '--help'], GROK_TIMEOUTS.help);
      supportsAcp = /stdio/i.test(agentHelp);
      parseFlagsFromHelp(agentHelp).forEach((f) => supportedFlags.add(f));
    } catch {
      supportsAcp = supportedFlags.has('agent') || /agent/i.test(helpText);
    }

    const supportsLogin = /login/i.test(helpText) || true;
    const supportsLogout = /logout/i.test(helpText) || true;

    if (!supportsAcp) {
      throw new GrokError('CLI_UNSUPPORTED', undefined, {
        details: { executablePath, versionText, reason: 'ACP stdio not available' },
      });
    }

    const info = {
      executablePath,
      versionText: versionText.trim().split(/\r?\n/)[0] || versionText.trim(),
      supportsAcp: true,
      supportedFlags,
      supportsLogin,
      supportsLogout,
    };
    this._cache = info;
    this._cacheAt = now;
    return info;
  }

  async _resolveExecutable() {
    if (this._pathOverride) {
      if (this._fs.existsSync(this._pathOverride)) return path.resolve(this._pathOverride);
      throw new GrokError('CLI_NOT_FOUND', `指定路径不存在: ${redact(this._pathOverride)}`);
    }

    if (this._platform === 'win32') {
      const fromWhere = await this._whereWindows('grok');
      if (fromWhere) return fromWhere;
    } else {
      const fromWhich = await this._commandV('grok');
      if (fromWhich) return fromWhich;
    }

    // Common install locations (no shell)
    const home = process.env.USERPROFILE || process.env.HOME || '';
    const candidates = [];
    if (home) {
      candidates.push(
        path.join(home, '.grok', 'bin', this._platform === 'win32' ? 'grok.exe' : 'grok'),
        path.join(home, '.local', 'bin', 'grok'),
      );
    }
    if (this._platform === 'win32') {
      candidates.push(
        path.join(process.env.LOCALAPPDATA || '', 'grok', 'grok.exe'),
        path.join(process.env.ProgramFiles || '', 'grok', 'grok.exe'),
      );
    } else {
      candidates.push('/usr/local/bin/grok', '/usr/bin/grok');
    }

    for (const c of candidates) {
      if (c && this._fs.existsSync(c)) return path.resolve(c);
    }
    return null;
  }

  _whereWindows(name) {
    return new Promise((resolve) => {
      const child = this._spawn('where.exe', [name], {
        shell: false,
        windowsHide: true,
        env: process.env,
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d.toString('utf8'); });
      child.on('error', () => resolve(null));
      child.on('close', (code) => {
        if (code !== 0) return resolve(null);
        const line = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        resolve(line || null);
      });
    });
  }

  _commandV(name) {
    return new Promise((resolve) => {
      const child = this._spawn('sh', ['-c', 'command -v "$1"', 'sh', name], {
        shell: false,
        env: process.env,
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d.toString('utf8'); });
      child.on('error', () => resolve(null));
      child.on('close', (code) => {
        if (code !== 0) return resolve(null);
        const line = out.trim().split(/\r?\n/)[0];
        resolve(line || null);
      });
    });
  }

  /**
   * @param {string} executablePath
   * @param {string[]} args
   * @param {number} timeoutMs
   */
  _runText(executablePath, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = this._spawn(executablePath, args, {
        shell: false,
        windowsHide: true,
        env: process.env,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill(); } catch { /* ignore */ }
        reject(new GrokError('CLI_EXEC_FAILED', `命令超时: grok ${args.join(' ')}`));
      }, timeoutMs);

      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
      child.on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new GrokError('CLI_EXEC_FAILED', err.message, { cause: err }));
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          reject(new GrokError('CLI_EXEC_FAILED', redact(stderr || stdout || `exit ${code}`)));
          return;
        }
        resolve(stdout || stderr);
      });
    });
  }
}

/**
 * @param {string} helpText
 * @returns {Set<string>}
 */
function parseFlagsFromHelp(helpText) {
  const flags = new Set();
  const re = /--([a-z0-9][a-z0-9-]*)/gi;
  let m;
  while ((m = re.exec(helpText || '')) !== null) {
    flags.add(m[1]);
  }
  // also short flags we care about
  if (/\s-m[,\s]/m.test(helpText || '')) flags.add('model');
  if (/\bagent\b/i.test(helpText || '')) flags.add('agent');
  if (/\blogin\b/i.test(helpText || '')) flags.add('login');
  if (/\blogout\b/i.test(helpText || '')) flags.add('logout');
  if (/\bstdio\b/i.test(helpText || '')) flags.add('stdio');
  return flags;
}

/**
 * Build safe argv for ACP process. Unsupported optional flags are skipped.
 * @param {GrokCliInfo} cli
 * @param {{ model?: string, cwd?: string, rules?: string, disableWebSearch?: boolean, disableSubagents?: boolean, disableMemory?: boolean, reasoningEffort?: string, forceNoAutoUpdate?: boolean }} opts
 * @returns {string[]}
 */
function buildAcpArgs(cli, opts = {}) {
  const flags = cli.supportedFlags || new Set();
  const args = [];

  // Spec requires --no-auto-update when available; tolerate unknown on older CLIs.
  if (opts.forceNoAutoUpdate !== false) {
    args.push('--no-auto-update');
  }

  if (opts.model && (flags.has('model') || true)) {
    args.push('-m', opts.model);
  }
  if (opts.cwd && flags.has('cwd')) {
    args.push('--cwd', opts.cwd);
  }
  if (opts.rules && flags.has('rules')) {
    args.push('--rules', opts.rules);
  }
  if (opts.disableSubagents !== false && flags.has('no-subagents')) {
    args.push('--no-subagents');
  }
  if (opts.disableMemory !== false && flags.has('no-memory')) {
    args.push('--no-memory');
  }
  if (opts.disableWebSearch !== false && flags.has('disable-web-search')) {
    args.push('--disable-web-search');
  }
  if (opts.reasoningEffort && (flags.has('reasoning-effort') || flags.has('effort'))) {
    args.push('--reasoning-effort', opts.reasoningEffort);
  }

  // Never pass these:
  // --always-approve, --yolo, --system-prompt-override

  args.push('agent', 'stdio');
  return args;
}

module.exports = {
  GrokCliResolver,
  parseFlagsFromHelp,
  buildAcpArgs,
};
