'use strict';

const { spawn } = require('child_process');
const { GROK_TIMEOUTS } = require('./constants');
const { GrokError } = require('./errors');
const { buildOAuthOnlyEnvironment } = require('./env');
const { redact } = require('./redactor');

class GrokLoginService {
  /**
   * @param {{ resolver: import('./resolver').GrokCliResolver, spawnImpl?: typeof spawn, logger?: Function, verifyOAuth?: () => Promise<any> }} options
   */
  constructor(options) {
    this.resolver = options.resolver;
    this._spawn = options.spawnImpl || spawn;
    this.logger = options.logger || (() => {});
    this.verifyOAuth = options.verifyOAuth || (async () => ({ state: 'unknown' }));
    this._active = null;
  }

  get isLoggingIn() {
    return !!this._active;
  }

  /**
   * Browser OAuth: grok login
   * @param {AbortSignal} [signal]
   */
  async loginBrowser(signal) {
    return this._runLogin(['login'], { signal, captureOutput: false });
  }

  /**
   * Device code OAuth: grok login --device-auth
   * @param {(line: string) => void} onOutput
   * @param {AbortSignal} [signal]
   */
  async loginDevice(onOutput, signal) {
    return this._runLogin(['login', '--device-auth'], {
      signal,
      captureOutput: true,
      onOutput,
    });
  }

  async logout() {
    await this.cancel();
    const cli = await this.resolver.detect();
    await this._runOnce(cli.executablePath, ['logout'], GROK_TIMEOUTS.login);
  }

  async cancel() {
    if (!this._active) return;
    const { child, reject } = this._active;
    try { child.kill(); } catch { /* ignore */ }
    this._active = null;
    if (reject) reject(new GrokError('AUTH_CANCELLED'));
  }

  /**
   * @returns {Promise<{ state: string, message?: string }>}
   */
  async verifyLogin() {
    try {
      return await this.verifyOAuth();
    } catch (err) {
      if (err && err.code === 'AUTH_REQUIRED') {
        return { state: 'logged_out', message: err.message };
      }
      if (err && err.code === 'AUTH_FAILED') {
        return { state: 'auth_failed', message: err.message };
      }
      throw err;
    }
  }

  async _runLogin(args, { signal, captureOutput, onOutput }) {
    if (this._active) {
      throw new GrokError('AUTH_FAILED', '已有登录流程正在进行');
    }
    const cli = await this.resolver.detect();
    const env = buildOAuthOnlyEnvironment(process.env);

    return new Promise((resolve, reject) => {
      const child = this._spawn(cli.executablePath, args, {
        shell: false,
        windowsHide: false, // allow browser open / visible interaction
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let settled = false;
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        this._active = null;
        fn(value);
      };

      this._active = {
        child,
        reject: (err) => settle(reject, err),
      };

      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        settle(reject, new GrokError('AUTH_FAILED', '登录超时'));
      }, GROK_TIMEOUTS.login);

      const onAbort = () => {
        try { child.kill(); } catch { /* ignore */ }
        settle(reject, new GrokError('AUTH_CANCELLED'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }

      let stdout = '';
      let stderr = '';
      const handleChunk = (chunk, isErr) => {
        const text = chunk.toString('utf8');
        if (isErr) stderr += text;
        else stdout += text;
        if (captureOutput && onOutput) {
          // stream raw lines safely redacted for UI
          const redacted = redact(text);
          for (const line of redacted.split(/\r?\n/)) {
            if (line) onOutput(line);
          }
        }
      };

      child.stdout.on('data', (d) => handleChunk(d, false));
      child.stderr.on('data', (d) => handleChunk(d, true));
      child.on('error', (err) => {
        settle(reject, new GrokError('CLI_EXEC_FAILED', err.message, { cause: err }));
      });
      child.on('close', async (code) => {
        if (settled) return;
        if (code !== 0) {
          settle(reject, new GrokError('AUTH_FAILED', redact(stderr || stdout || `login exit ${code}`).slice(0, 300)));
          return;
        }
        try {
          const auth = await this.verifyOAuth();
          if (auth && (auth.state === 'authenticated' || auth.state === 'logged_in')) {
            settle(resolve, auth);
          } else {
            // Some CLIs exit 0 after login; re-verify may need ACP. Treat success exit as logged-in candidate.
            settle(resolve, auth || { state: 'logged_in' });
          }
        } catch (err) {
          // Login process succeeded but verify failed
          settle(reject, err instanceof GrokError ? err : new GrokError('AUTH_FAILED', err.message));
        }
      });
    });
  }

  _runOnce(executablePath, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const child = this._spawn(executablePath, args, {
        shell: false,
        windowsHide: true,
        env: buildOAuthOnlyEnvironment(process.env),
      });
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill(); } catch { /* ignore */ }
        reject(new GrokError('CLI_EXEC_FAILED', '命令超时'));
      }, timeoutMs);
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
          reject(new GrokError('AUTH_FAILED', redact(stderr || `exit ${code}`).slice(0, 300)));
          return;
        }
        resolve();
      });
    });
  }
}

module.exports = {
  GrokLoginService,
};
