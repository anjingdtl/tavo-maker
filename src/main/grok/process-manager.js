'use strict';

const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { GROK_TIMEOUTS } = require('./constants');
const { GrokError } = require('./errors');
const { buildOAuthOnlyEnvironment } = require('./env');
const { buildAcpArgs } = require('./resolver');
const { JsonRpcLineTransport } = require('./jsonrpc-transport');
const { diag, redact } = require('./redactor');

/**
 * States: stopped → starting → initializing → authenticating → ready → stopping → stopped
 * any → failed
 */
class GrokAcpProcessManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this._spawn = options.spawnImpl || spawn;
    this.logger = options.logger || (() => {});
    this.state = 'stopped';
    this.generation = 0;
    this.child = null;
    this.transport = null;
    this.cliInfo = null;
    this.startOpts = null;
    this._restartCount = 0;
    this._maxAutoRestarts = 1;
    this._stderrBuf = '';
  }

  get ready() {
    return this.state === 'ready' && this.transport && !this.transport._closed;
  }

  /**
   * @param {{ cliInfo: object, model?: string, cwd?: string, rules?: string, disableWebSearch?: boolean, disableSubagents?: boolean, disableMemory?: boolean, reasoningEffort?: string }} opts
   */
  async start(opts) {
    if (this.state === 'ready' || this.state === 'starting' || this.state === 'initializing' || this.state === 'authenticating') {
      return { transport: this.transport, generation: this.generation, cliInfo: this.cliInfo };
    }

    this.startOpts = opts;
    this.cliInfo = opts.cliInfo;
    this._setState('starting');
    this.generation += 1;
    const generation = this.generation;

    const args = buildAcpArgs(opts.cliInfo, {
      model: opts.model,
      cwd: opts.cwd,
      rules: opts.rules,
      disableWebSearch: opts.disableWebSearch,
      disableSubagents: opts.disableSubagents,
      disableMemory: opts.disableMemory,
      reasoningEffort: opts.reasoningEffort,
    });

    const env = buildOAuthOnlyEnvironment(process.env);
    let child;
    try {
      child = this._spawn(opts.cliInfo.executablePath, args, {
        shell: false,
        windowsHide: true,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: opts.cwd || undefined,
      });
    } catch (err) {
      this._setState('failed');
      throw new GrokError('ACP_START_FAILED', err.message, { cause: err });
    }

    this.child = child;
    this._stderrBuf = '';

    child.stderr.on('data', (d) => {
      const text = d.toString('utf8');
      this._stderrBuf = (this._stderrBuf + text).slice(-8000);
      this.logger('debug', 'acp_stderr', { bytes: Buffer.byteLength(text), generation });
      this.emit('stderr', text, generation);
    });

    child.on('error', (err) => {
      this.logger('error', 'acp_spawn_error', diag({ message: err.message, generation }));
      if (this.generation === generation) {
        this._setState('failed');
        this.emit('exit', { code: null, error: err, generation });
      }
    });

    child.on('close', (code, signal) => {
      this.logger('info', 'acp_exit', { code, signal, generation });
      if (this.generation !== generation) return;
      if (this.transport) this.transport.close();
      this.child = null;
      this.transport = null;
      if (this.state !== 'stopping' && this.state !== 'stopped') {
        this._setState('failed');
      } else {
        this._setState('stopped');
      }
      this.emit('exit', { code, signal, generation });
    });

    const transport = new JsonRpcLineTransport({
      stdin: child.stdin,
      stdout: child.stdout,
      generation,
      logger: this.logger,
    });
    this.transport = transport;
    transport.on('protocol_error', () => {
      // force terminate on protocol hard failures
      this.stop({ force: true }).catch(() => {});
    });

    return { transport, generation, cliInfo: opts.cliInfo, args };
  }

  /**
   * @param {{ force?: boolean }} [opts]
   */
  async stop(opts = {}) {
    if (!this.child && this.state === 'stopped') return;
    this._setState('stopping');
    const child = this.child;
    const transport = this.transport;

    if (transport) {
      try { transport.close(); } catch { /* ignore */ }
    }

    if (!child) {
      this._setState('stopped');
      this.transport = null;
      return;
    }

    try {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.end();
      }
    } catch { /* ignore */ }

    const exited = await waitForExit(child, opts.force ? 100 : GROK_TIMEOUTS.shutdownGrace);
    if (!exited) {
      try { child.kill(); } catch { /* ignore */ }
      const hard = await waitForExit(child, 1000);
      if (!hard) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }

    this.child = null;
    this.transport = null;
    this._setState('stopped');
  }

  markReady() {
    this._setState('ready');
    this._restartCount = 0;
  }

  markInitializing() {
    this._setState('initializing');
  }

  markAuthenticating() {
    this._setState('authenticating');
  }

  markFailed() {
    this._setState('failed');
  }

  /**
   * Single automatic restart for idle failures.
   */
  async maybeAutoRestart() {
    if (this._restartCount >= this._maxAutoRestarts) return false;
    if (!this.startOpts) return false;
    this._restartCount += 1;
    await this.stop({ force: true });
    await this.start(this.startOpts);
    return true;
  }

  getStderrTail() {
    return redact(this._stderrBuf).slice(-1000);
  }

  _setState(state) {
    if (this.state === state) return;
    const prev = this.state;
    this.state = state;
    this.emit('state', state, prev);
    this.logger('info', 'acp_state', { state, prev, generation: this.generation });
  }
}

function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (!child || child.exitCode != null || child.killed) return resolve(true);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.removeListener('close', onClose);
      resolve(ok);
    };
    const onClose = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('close', onClose);
  });
}

module.exports = {
  GrokAcpProcessManager,
};
