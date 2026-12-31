'use strict';

const { EventEmitter } = require('events');
const { APP_NAME, APP_VERSION, GROK_TIMEOUTS, NOVEL_AGENT_RULES, DEFAULT_MODEL } = require('./constants');
const { GrokError } = require('./errors');
const { GrokPermissionBroker } = require('./permission-broker');
const { diag } = require('./redactor');

class GrokAcpClient extends EventEmitter {
  /**
   * @param {{ processManager: import('./process-manager').GrokAcpProcessManager, logger?: Function }} options
   */
  constructor(options) {
    super();
    this.pm = options.processManager;
    this.logger = options.logger || (() => {});
    this.broker = new GrokPermissionBroker({ logger: this.logger });
    this.handshake = null;
    this._promptQueue = Promise.resolve();
    this._activePrompt = null;
  }

  get connected() {
    return this.pm.ready && !!this.handshake;
  }

  /**
   * Start ACP, initialize, authenticate with cached_token only.
   * @param {{ cliInfo: object, model?: string, cwd?: string, config?: object }} opts
   */
  async connect(opts) {
    const config = opts.config || {};
    const { transport } = await this.pm.start({
      cliInfo: opts.cliInfo,
      model: config.model || opts.model || DEFAULT_MODEL,
      cwd: opts.cwd,
      rules: NOVEL_AGENT_RULES,
      disableWebSearch: config.disableWebSearch !== false,
      disableSubagents: config.disableSubagents !== false,
      disableMemory: config.disableMemory !== false,
      reasoningEffort: config.reasoningEffort || undefined,
    });

    this.pm.markInitializing();
    transport.setRequestHandler((method, params) => this.broker.handle(method, params));

    transport.on('session/update', (params) => {
      this.emit('session/update', params);
      if (this._activePrompt && params && params.sessionId === this._activePrompt.sessionId) {
        this._activePrompt.onUpdate(params);
      }
    });

    let init;
    try {
      init = await transport.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {
          fs: {
            readTextFile: false,
            writeTextFile: false,
          },
          terminal: false,
        },
        clientInfo: {
          name: APP_NAME,
          version: APP_VERSION,
        },
      }, GROK_TIMEOUTS.initialize);
    } catch (err) {
      await this.pm.stop({ force: true });
      throw err instanceof GrokError
        ? err
        : new GrokError('ACP_INIT_FAILED', err.message, { cause: err });
    }

    if (init && init.protocolVersion != null && Number(init.protocolVersion) !== 1) {
      // Accept if agent returns same or compatible; hard fail only on explicit mismatch when provided as incompatible
      if (Number(init.protocolVersion) < 1) {
        await this.pm.stop({ force: true });
        throw new GrokError('ACP_PROTOCOL_MISMATCH');
      }
    }

    this.pm.markAuthenticating();
    const authMethods = init.authMethods || init.auth_methods || [];
    const hasCached = Array.isArray(authMethods)
      && authMethods.some((m) => (m && (m.id === 'cached_token' || m.methodId === 'cached_token')));

    // If authMethods empty, still try cached_token (some agents omit list until needed)
    if (Array.isArray(authMethods) && authMethods.length > 0 && !hasCached) {
      await this.pm.stop({ force: true });
      throw new GrokError('AUTH_REQUIRED');
    }

    // Never select xai.api_key even if present
    try {
      await transport.request('authenticate', {
        methodId: 'cached_token',
        _meta: { headless: true },
      }, GROK_TIMEOUTS.authenticate);
    } catch (err) {
      await this.pm.stop({ force: true });
      if (err instanceof GrokError) {
        if (err.code === 'AUTH_FAILED' || err.code === 'ACP_PROTOCOL_ERROR') {
          throw new GrokError('AUTH_REQUIRED', err.message, { cause: err });
        }
        throw err;
      }
      throw new GrokError('AUTH_FAILED', err.message, { cause: err });
    }

    this.handshake = {
      agentInfo: init.agentInfo || init.agent_info || null,
      agentCapabilities: init.agentCapabilities || init.agent_capabilities || null,
      authMethods,
      protocolVersion: init.protocolVersion,
      cliVersion: opts.cliInfo.versionText,
    };

    this.pm.markReady();
    this.logger('info', 'acp_connected', diag({
      cliVersion: opts.cliInfo.versionText,
      agentName: this.handshake.agentInfo && this.handshake.agentInfo.name,
    }));
    return this.handshake;
  }

  /**
   * Lightweight auth verification via temp connect (caller may reuse).
   */
  async verifyCachedToken(opts) {
    await this.connect(opts);
    return { state: 'authenticated', handshake: this.handshake };
  }

  /**
   * @param {{ cwd: string }} input
   * @returns {Promise<string>} sessionId
   */
  async createSession(input) {
    this._ensureReady();
    const cwd = input.cwd;
    if (!cwd || typeof cwd !== 'string') {
      throw new GrokError('SESSION_CREATE_FAILED', '无效的工作目录');
    }
    try {
      const result = await this.pm.transport.request('session/new', {
        cwd,
        mcpServers: [],
      }, GROK_TIMEOUTS.sessionNew);
      const sessionId = result && (result.sessionId || result.session_id);
      if (!sessionId) throw new GrokError('SESSION_CREATE_FAILED', '未返回 sessionId');
      return sessionId;
    } catch (err) {
      if (err instanceof GrokError) throw err;
      throw new GrokError('SESSION_CREATE_FAILED', err.message, { cause: err });
    }
  }

  /**
   * Queue prompts globally (V1 single active prompt).
   * @param {{ sessionId: string, text: string, idleTimeoutMs?: number, totalTimeoutMs?: number }} input
   * @param {{ onDelta?: (text: string, full: string) => void, onStatus?: (msg: string) => void }} handlers
   * @param {AbortSignal} [signal]
   */
  prompt(input, handlers = {}, signal) {
    const run = () => this._promptOnce(input, handlers, signal);
    const next = this._promptQueue.then(run, run);
    this._promptQueue = next.then(() => {}, () => {});
    return next;
  }

  async _promptOnce(input, handlers, signal) {
    this._ensureReady();
    const sessionId = input.sessionId;
    const idleTimeoutMs = input.idleTimeoutMs || GROK_TIMEOUTS.promptIdle;
    const totalTimeoutMs = input.totalTimeoutMs || GROK_TIMEOUTS.promptTotal;

    let fullText = '';
    let cancelled = false;
    let promptResolved = false;
    let lastChunkAt = Date.now();
    let idleTimer = null;
    let totalTimer = null;

    const clearTimers = () => {
      if (idleTimer) clearInterval(idleTimer);
      if (totalTimer) clearTimeout(totalTimer);
      idleTimer = null;
      totalTimer = null;
    };

    const onUpdate = (params) => {
      if (!params || params.sessionId !== sessionId) return;
      const update = params.update || {};
      const kind = update.sessionUpdate || update.type;
      if (kind === 'agent_message_chunk') {
        const text = extractChunkText(update);
        if (!text || cancelled) return;
        fullText += text;
        lastChunkAt = Date.now();
        handlers.onDelta?.(text, fullText);
      } else if (kind === 'agent_thought_chunk' || kind === 'status') {
        handlers.onStatus?.(String(update.message || kind));
      }
      // tool calls intentionally ignored / not executed
    };

    this._activePrompt = { sessionId, onUpdate };

    /** @type {((err: Error) => void) | null} */
    let rejectWait = null;
    const cancelWait = new Promise((_, reject) => {
      rejectWait = reject;
    });
    // prevent unhandled rejection if cancel never fires
    cancelWait.catch(() => {});

    const abort = (code = 'PROMPT_CANCELLED') => {
      cancelled = true;
      try {
        this.pm.transport.notify('session/cancel', { sessionId });
      } catch { /* ignore */ }
      if (rejectWait) {
        rejectWait(new GrokError(code));
        rejectWait = null;
      }
    };
    const onAbortSignal = () => abort('PROMPT_CANCELLED');
    if (signal) {
      if (signal.aborted) onAbortSignal();
      else signal.addEventListener('abort', onAbortSignal, { once: true });
    }

    idleTimer = setInterval(() => {
      if (Date.now() - lastChunkAt > idleTimeoutMs) {
        clearTimers();
        abort('PROMPT_IDLE_TIMEOUT');
      }
    }, 1000);

    totalTimer = setTimeout(() => {
      clearTimers();
      abort('PROMPT_TOTAL_TIMEOUT');
    }, totalTimeoutMs);

    try {
      handlers.onStatus?.('generating');
      lastChunkAt = Date.now();
      let response;
      try {
        response = await Promise.race([
          this.pm.transport.request('session/prompt', {
            sessionId,
            prompt: [{ type: 'text', text: input.text }],
          }, totalTimeoutMs),
          cancelWait,
        ]);
      } catch (err) {
        if (cancelled || (signal && signal.aborted) || (err instanceof GrokError && err.code === 'PROMPT_CANCELLED')) {
          throw new GrokError('PROMPT_CANCELLED');
        }
        if (err instanceof GrokError && err.code === 'PROMPT_IDLE_TIMEOUT') throw err;
        if (err instanceof GrokError && err.code === 'PROMPT_TOTAL_TIMEOUT') throw err;
        if (err instanceof GrokError && err.code === 'ACP_PROTOCOL_ERROR' && /超时/.test(err.message)) {
          throw new GrokError('PROMPT_TOTAL_TIMEOUT');
        }
        if (err instanceof GrokError) throw err;
        throw new GrokError('PROMPT_FAILED', err.message, { cause: err });
      }

      promptResolved = true;
      if (cancelled || (signal && signal.aborted)) {
        throw new GrokError('PROMPT_CANCELLED');
      }

      // Quiescence window for late chunks
      await waitQuiescence({
        getLastChunkAt: () => lastChunkAt,
        windowMs: GROK_TIMEOUTS.quiescenceMs,
        maxMs: GROK_TIMEOUTS.maxFlushMs,
        isCancelled: () => cancelled || !!(signal && signal.aborted),
      });

      if (cancelled || (signal && signal.aborted)) {
        throw new GrokError('PROMPT_CANCELLED');
      }

      // Idle timeout after response with no content ever?
      if (!fullText && Date.now() - lastChunkAt > idleTimeoutMs) {
        throw new GrokError('PROMPT_IDLE_TIMEOUT');
      }

      return {
        text: fullText,
        stopReason: response && (response.stopReason || response.stop_reason),
        sessionId,
      };
    } finally {
      clearTimers();
      if (signal) signal.removeEventListener('abort', onAbortSignal);
      // Drop late increments for this prompt after settle
      this._activePrompt = null;
      void promptResolved;
    }
  }

  async cancel(sessionId) {
    if (!this.pm.transport) return;
    this.pm.transport.notify('session/cancel', { sessionId });
    if (this._activePrompt && this._activePrompt.sessionId === sessionId) {
      // mark via local path: caller should also abort signal
    }
  }

  async close() {
    this.handshake = null;
    this._activePrompt = null;
    await this.pm.stop();
  }

  _ensureReady() {
    if (!this.pm.ready || !this.pm.transport) {
      throw new GrokError('ACP_PROCESS_EXITED', 'Grok ACP 未连接');
    }
  }
}

function extractChunkText(update) {
  if (!update) return '';
  if (typeof update.content === 'string') return update.content;
  if (update.content && typeof update.content.text === 'string') return update.content.text;
  if (typeof update.text === 'string') return update.text;
  if (Array.isArray(update.content)) {
    return update.content.map((c) => (c && c.text) || '').join('');
  }
  return '';
}

function waitQuiescence({ getLastChunkAt, windowMs, maxMs, isCancelled }) {
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = () => {
      if (isCancelled()) return resolve();
      const idle = Date.now() - getLastChunkAt();
      if (idle >= windowMs) return resolve();
      if (Date.now() - start >= maxMs) return resolve();
      setTimeout(tick, 50);
    };
    setTimeout(tick, Math.min(50, windowMs));
  });
}

module.exports = {
  GrokAcpClient,
  extractChunkText,
  waitQuiescence,
};
