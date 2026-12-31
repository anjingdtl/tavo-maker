'use strict';

const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');
const {
  DEFAULT_MODEL,
  DEFAULT_GROK_CONFIG,
  INSTALL_HINTS,
  GROK_TIMEOUTS,
  APP_VERSION,
} = require('./constants');
const { GrokError, toIpcError } = require('./errors');
const { GrokCliResolver } = require('./resolver');
const { GrokLoginService } = require('./login-service');
const { GrokAcpProcessManager } = require('./process-manager');
const { GrokAcpClient } = require('./acp-client');
const { GrokSessionRegistry } = require('./session-registry');
const { diag, redact } = require('./redactor');

/**
 * High-level Grok provider service for main process.
 */
class GrokProviderService extends EventEmitter {
  constructor(options = {}) {
    super();
    this.logger = options.logger || defaultLogger;
    this.resolver = options.resolver || new GrokCliResolver({
      pathOverride: options.pathOverride || '',
    });
    this.pm = options.processManager || new GrokAcpProcessManager({ logger: this.logger });
    this.client = options.client || new GrokAcpClient({
      processManager: this.pm,
      logger: this.logger,
    });
    this.sessions = options.sessionRegistry || new GrokSessionRegistry();
    this.login = options.loginService || new GrokLoginService({
      resolver: this.resolver,
      logger: this.logger,
      verifyOAuth: () => this._verifyOAuthInternal(),
    });

    this.config = { ...DEFAULT_GROK_CONFIG, ...(options.config || {}) };
    this.status = {
      cli: { state: 'checking' },
      auth: { state: 'unknown' },
      acp: { state: 'stopped' },
      model: this.config.model || DEFAULT_MODEL,
    };
    this._activeRequestId = null;
    this._activeAbort = null;
    this._trustedCwd = options.trustedCwd || path.resolve(process.cwd());
    this._diag = [];

    this.pm.on('state', (state) => {
      this.status.acp = { state };
      this.emit('status', this.getStatus());
    });
    this.pm.on('exit', () => {
      this.sessions.markUnrestorable();
      this.status.acp = { state: 'failed' };
      this.emit('status', this.getStatus());
    });
  }

  updateConfig(partial) {
    this.config = { ...this.config, ...partial };
    if (partial.executablePath != null) {
      this.resolver.setPathOverride(partial.executablePath);
    }
    if (partial.model) this.status.model = partial.model;
  }

  setTrustedCwd(cwd) {
    if (cwd && typeof cwd === 'string') {
      this._trustedCwd = path.resolve(cwd);
    }
  }

  getStatus() {
    return {
      ...this.status,
      appVersion: APP_VERSION,
      installHints: INSTALL_HINTS,
      config: sanitizeConfig(this.config),
      loggingIn: this.login.isLoggingIn,
      connected: this.client.connected,
    };
  }

  async detect(force = false) {
    this.status.cli = { state: 'checking' };
    this.emit('status', this.getStatus());
    try {
      if (this.config.executablePath) {
        this.resolver.setPathOverride(this.config.executablePath);
      }
      const info = await this.resolver.detect(force);
      this.status.cli = {
        state: 'installed',
        executablePath: info.executablePath,
        version: info.versionText,
        supportsAcp: info.supportsAcp,
      };
      this.emit('status', this.getStatus());
      return this.status.cli;
    } catch (err) {
      if (err instanceof GrokError && err.code === 'CLI_NOT_FOUND') {
        this.status.cli = { state: 'not_installed', installHints: INSTALL_HINTS };
      } else if (err instanceof GrokError && err.code === 'CLI_UNSUPPORTED') {
        this.status.cli = {
          state: 'unsupported',
          reason: err.message,
          ...(err.details || {}),
        };
      } else {
        this.status.cli = {
          state: 'error',
          message: err.message || String(err),
        };
      }
      this.emit('status', this.getStatus());
      return this.status.cli;
    }
  }

  async loginBrowser() {
    this.status.auth = { state: 'logging_in', method: 'browser' };
    this.emit('status', this.getStatus());
    try {
      const result = await this.login.loginBrowser();
      this.status.auth = { state: 'authenticated', method: 'browser' };
      this.emit('status', this.getStatus());
      return result;
    } catch (err) {
      this.status.auth = { state: 'logged_out', error: toIpcError(err) };
      this.emit('status', this.getStatus());
      throw err;
    }
  }

  async loginDevice(onOutput) {
    this.status.auth = { state: 'logging_in', method: 'device' };
    this.emit('status', this.getStatus());
    try {
      const result = await this.login.loginDevice((line) => {
        onOutput?.(line);
        this.emit('login-output', line);
      });
      this.status.auth = { state: 'authenticated', method: 'device' };
      this.emit('status', this.getStatus());
      return result;
    } catch (err) {
      this.status.auth = { state: 'logged_out', error: toIpcError(err) };
      this.emit('status', this.getStatus());
      throw err;
    }
  }

  async cancelLogin() {
    await this.login.cancel();
    this.status.auth = { state: 'logged_out' };
    this.emit('status', this.getStatus());
  }

  async logout() {
    try {
      await this.client.close();
    } catch { /* ignore */ }
    this.sessions.clearAll();
    try {
      await this.login.logout();
    } finally {
      this.status.auth = { state: 'logged_out' };
      this.status.acp = { state: 'stopped' };
      this.emit('status', this.getStatus());
    }
  }

  async connect() {
    const cli = await this._requireCli();
    this.status.acp = { state: 'connecting' };
    this.emit('status', this.getStatus());
    try {
      const handshake = await this.client.connect({
        cliInfo: cli,
        cwd: this._trustedCwd,
        config: this.config,
      });
      this.status.auth = { state: 'authenticated' };
      this.status.acp = { state: 'ready', agentInfo: handshake.agentInfo };
      this.emit('status', this.getStatus());
      return handshake;
    } catch (err) {
      if (err instanceof GrokError && (err.code === 'AUTH_REQUIRED' || err.code === 'AUTH_FAILED')) {
        this.status.auth = { state: 'logged_out' };
      }
      this.status.acp = { state: 'failed', error: toIpcError(err) };
      this.emit('status', this.getStatus());
      throw err;
    }
  }

  async disconnect() {
    await this.client.close();
    this.sessions.markUnrestorable();
    this.status.acp = { state: 'stopped' };
    this.emit('status', this.getStatus());
  }

  /**
   * Stream a prompt for an agent thread.
   * @param {{ requestId: string, agentThreadId: string, projectId?: string, messages: Array<{role:string,content:string}>, maxTokens?: number }} input
   * @param {{ onEvent: (ev: object) => void }} handlers
   */
  async prompt(input, handlers) {
    if (!this.config.enabled && this.config.provider !== 'grok_cli') {
      // Allow explicit provider routing even if flag not set when called directly
    }

    const requestId = input.requestId || `req_${Date.now()}`;
    const agentThreadId = input.agentThreadId || 'default';
    const projectId = input.projectId || 'default';
    const ac = new AbortController();
    this._activeRequestId = requestId;
    this._activeAbort = ac;

    const emit = (ev) => {
      handlers.onEvent?.({ requestId, ...ev });
      this.emit('stream', { requestId, ...ev });
    };

    try {
      if (!this.client.connected) {
        emit({ type: 'status', message: 'connecting' });
        await this.connect();
      }

      let binding = this.sessions.get(agentThreadId);
      let sessionId = binding && binding.restorable ? binding.grokSessionId : null;

      if (!sessionId) {
        sessionId = await this.client.createSession({ cwd: this._trustedCwd });
        binding = this.sessions.bind({
          agentThreadId,
          projectId,
          grokSessionId: sessionId,
          cliVersion: (this.status.cli && this.status.cli.version) || '',
        });
      }

      if (this.sessions.isBusy(agentThreadId)) {
        throw new GrokError('PROMPT_FAILED', '该会话已有进行中的生成任务');
      }
      this.sessions.setBusy(agentThreadId, true);
      this.sessions.touch(agentThreadId);

      emit({ type: 'start', sessionId });

      const textEnvelope = buildPromptEnvelope(input.messages || []);
      const result = await this.client.prompt(
        {
          sessionId,
          text: textEnvelope,
          idleTimeoutMs: this.config.idleTimeoutMs || GROK_TIMEOUTS.promptIdle,
          totalTimeoutMs: this.config.requestTimeoutMs || GROK_TIMEOUTS.promptTotal,
        },
        {
          onDelta: (delta, full) => {
            if (ac.signal.aborted) return;
            emit({ type: 'text_delta', sessionId, text: delta, fullText: full });
          },
          onStatus: (message) => emit({ type: 'status', sessionId, message }),
        },
        ac.signal,
      );

      emit({
        type: 'complete',
        sessionId,
        text: result.text,
        stopReason: result.stopReason,
      });
      return { requestId, text: result.text, sessionId, stopReason: result.stopReason };
    } catch (err) {
      if (err instanceof GrokError && err.code === 'PROMPT_CANCELLED') {
        emit({ type: 'cancelled', sessionId: this.sessions.get(agentThreadId)?.grokSessionId });
        throw err;
      }
      if (err instanceof GrokError && err.code === 'ACP_PROCESS_EXITED') {
        this.sessions.markUnrestorable();
        // try one reconnect for next request only
        try { await this.pm.maybeAutoRestart(); } catch { /* ignore */ }
      }
      emit({
        type: 'error',
        code: err.code || 'UNKNOWN',
        message: err.message || String(err),
      });
      throw err;
    } finally {
      this.sessions.setBusy(agentThreadId, false);
      if (this._activeRequestId === requestId) {
        this._activeRequestId = null;
        this._activeAbort = null;
      }
    }
  }

  async cancel(requestId) {
    if (requestId && this._activeRequestId && requestId !== this._activeRequestId) {
      return { ok: false, reason: 'request_mismatch' };
    }
    if (this._activeAbort) {
      this._activeAbort.abort();
    }
    // also notify current session if known
    const sessions = this.sessions.toJSON();
    for (const s of sessions) {
      if (s) {
        try { await this.client.cancel(s.grokSessionId); } catch { /* ignore */ }
      }
    }
    return { ok: true };
  }

  async testConnection() {
    const started = Date.now();
    let firstByteAt = null;
    await this.connect();
    const sessionId = await this.client.createSession({ cwd: this._trustedCwd });
    const result = await this.client.prompt(
      {
        sessionId,
        text: '请仅回复：Grok 连接成功',
        idleTimeoutMs: 60_000,
        totalTimeoutMs: 120_000,
      },
      {
        onDelta: () => {
          if (firstByteAt == null) firstByteAt = Date.now();
        },
      },
    );
    const ended = Date.now();
    if (!result.text || !String(result.text).trim()) {
      throw new GrokError('PROMPT_FAILED', '测试连接未收到文本响应');
    }
    return {
      ok: true,
      cliVersion: this.status.cli.version,
      agentInfo: this.client.handshake && this.client.handshake.agentInfo,
      model: this.config.model || DEFAULT_MODEL,
      firstByteMs: firstByteAt != null ? firstByteAt - started : null,
      totalMs: ended - started,
      sample: String(result.text).slice(0, 80),
    };
  }

  getDiagnostics() {
    return {
      status: this.getStatus(),
      sessions: this.sessions.toJSON(),
      permissionEvents: this.client.broker.getEvents(),
      stderrTail: this.pm.getStderrTail(),
      // never include prompts or tokens
      notes: 'Diagnostics exclude prompts, novel text, and OAuth tokens.',
    };
  }

  async shutdown() {
    try { await this.login.cancel(); } catch { /* ignore */ }
    try { await this.client.close(); } catch { /* ignore */ }
  }

  async _requireCli() {
    if (this.status.cli.state !== 'installed') {
      await this.detect(true);
    }
    if (this.status.cli.state !== 'installed') {
      throw new GrokError(
        this.status.cli.state === 'unsupported' ? 'CLI_UNSUPPORTED' : 'CLI_NOT_FOUND',
      );
    }
    return this.resolver.detect();
  }

  async _verifyOAuthInternal() {
    // Temporary ACP handshake for auth verification only
    const wasConnected = this.client.connected;
    if (wasConnected) {
      return { state: 'authenticated' };
    }
    try {
      const cli = await this.resolver.detect(true);
      await this.client.connect({
        cliInfo: cli,
        cwd: this._trustedCwd,
        config: this.config,
      });
      // keep connection for subsequent use
      this.status.auth = { state: 'authenticated' };
      this.status.cli = {
        state: 'installed',
        executablePath: cli.executablePath,
        version: cli.versionText,
        supportsAcp: true,
      };
      this.status.acp = { state: 'ready' };
      return { state: 'authenticated' };
    } catch (err) {
      try { await this.client.close(); } catch { /* ignore */ }
      throw err;
    }
  }
}

/**
 * Convert chat messages into controlled text envelope.
 * @param {Array<{role:string,content:string}>} messages
 */
function buildPromptEnvelope(messages) {
  const parts = [];
  parts.push('[TAVO_MAKER_TASK]');
  parts.push('任务类型：文本生成');
  parts.push('输出语言：遵循用户与上下文');
  parts.push('输出格式：按用户要求返回纯文本');
  parts.push('[/TAVO_MAKER_TASK]');
  parts.push('');

  const system = [];
  const history = [];
  let lastUser = '';

  for (const m of messages || []) {
    if (!m || !m.content) continue;
    const content = escapeEnvelope(String(m.content));
    if (m.role === 'system') system.push(content);
    else if (m.role === 'user') {
      lastUser = content;
      history.push(`User: ${content}`);
    } else if (m.role === 'assistant') {
      history.push(`Assistant: ${content}`);
    }
  }

  if (system.length) {
    parts.push('[GLOBAL_RULES]');
    parts.push(system.join('\n\n'));
    parts.push('[/GLOBAL_RULES]');
    parts.push('');
  }

  if (history.length) {
    parts.push('[NOVEL_CONTEXT]');
    // Avoid duplicating last user in context if we put it in USER_REQUEST
    const ctx = history.slice(0, -1);
    parts.push(ctx.length ? ctx.join('\n\n') : '(无额外历史)');
    parts.push('[/NOVEL_CONTEXT]');
    parts.push('');
  }

  parts.push('[USER_REQUEST]');
  parts.push(lastUser || '(空)');
  parts.push('[/USER_REQUEST]');
  return parts.join('\n');
}

function escapeEnvelope(text) {
  return text
    .replace(/\[\/?TAVO_MAKER_TASK\]/g, (m) => m.replace('[', '［').replace(']', '］'))
    .replace(/\[\/?GLOBAL_RULES\]/g, (m) => m.replace('[', '［').replace(']', '］'))
    .replace(/\[\/?NOVEL_CONTEXT\]/g, (m) => m.replace('[', '［').replace(']', '］'))
    .replace(/\[\/?USER_REQUEST\]/g, (m) => m.replace('[', '［').replace(']', '］'));
}

function sanitizeConfig(cfg) {
  return {
    provider: cfg.provider || 'openai_compat',
    enabled: !!cfg.enabled,
    executablePath: cfg.executablePath || '',
    model: cfg.model || DEFAULT_MODEL,
    reasoningEffort: cfg.reasoningEffort || '',
    browserLoginEnabled: cfg.browserLoginEnabled !== false,
    deviceLoginEnabled: cfg.deviceLoginEnabled !== false,
    disableWebSearch: cfg.disableWebSearch !== false,
    disableSubagents: cfg.disableSubagents !== false,
    disableMemory: cfg.disableMemory !== false,
    requestTimeoutMs: cfg.requestTimeoutMs || GROK_TIMEOUTS.promptTotal,
    idleTimeoutMs: cfg.idleTimeoutMs || GROK_TIMEOUTS.promptIdle,
  };
}

function defaultLogger(level, msg, meta) {
  // Minimal main-process log; never dump full meta if huge
  const line = `[grok] ${level} ${msg}${meta ? ' ' + JSON.stringify(diag(meta)) : ''}`;
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (process.env.TAVO_GROK_DEBUG) console.log(line);
}

module.exports = {
  GrokProviderService,
  buildPromptEnvelope,
  escapeEnvelope,
  sanitizeConfig,
};
