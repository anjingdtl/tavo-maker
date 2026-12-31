'use strict';

const { ipcMain, app } = require('electron');
const path = require('path');
const { GrokProviderService } = require('./provider-service');
const { toIpcError, GrokError } = require('./errors');
const { DEFAULT_GROK_CONFIG } = require('./constants');

const CHANNELS = {
  detect: 'grok:detect',
  loginBrowser: 'grok:login-browser',
  loginDevice: 'grok:login-device',
  loginCancel: 'grok:login-cancel',
  logout: 'grok:logout',
  connect: 'grok:connect',
  disconnect: 'grok:disconnect',
  prompt: 'grok:prompt',
  cancel: 'grok:cancel',
  status: 'grok:status',
  testConnection: 'grok:test-connection',
  diagnostics: 'grok:diagnostics',
  updateConfig: 'grok:update-config',
  // events
  statusEvent: 'grok:status-event',
  streamEvent: 'grok:stream-event',
  loginOutput: 'grok:login-output',
};

/** @type {GrokProviderService | null} */
let service = null;
/** @type {import('electron').BrowserWindow | null} */
let boundWindow = null;

function getService() {
  if (!service) {
    service = new GrokProviderService({
      trustedCwd: app.isReady() ? app.getPath('userData') : process.cwd(),
    });
    wireServiceEvents(service);
  }
  return service;
}

function wireServiceEvents(svc) {
  svc.on('status', (status) => {
    send(CHANNELS.statusEvent, status);
  });
  svc.on('stream', (ev) => {
    send(CHANNELS.streamEvent, ev);
  });
  svc.on('login-output', (line) => {
    send(CHANNELS.loginOutput, { line });
  });
}

function send(channel, payload) {
  if (boundWindow && !boundWindow.isDestroyed()) {
    boundWindow.webContents.send(channel, payload);
  }
}

function bindWindow(win) {
  boundWindow = win;
}

function registerGrokIpc() {
  const svc = getService();

  // Trusted cwd: app userData (not user prompt paths)
  try {
    svc.setTrustedCwd(app.getPath('userData'));
  } catch {
    svc.setTrustedCwd(path.resolve(process.cwd()));
  }

  safeHandle(CHANNELS.detect, async (_e, force) => svc.detect(!!force));
  safeHandle(CHANNELS.status, async () => svc.getStatus());
  safeHandle(CHANNELS.updateConfig, async (_e, partial) => {
    validateConfigPartial(partial);
    svc.updateConfig(partial || {});
    return svc.getStatus();
  });
  safeHandle(CHANNELS.loginBrowser, async () => {
    await svc.loginBrowser();
    return svc.getStatus();
  });
  safeHandle(CHANNELS.loginDevice, async () => {
    await svc.loginDevice();
    return svc.getStatus();
  });
  safeHandle(CHANNELS.loginCancel, async () => {
    await svc.cancelLogin();
    return { ok: true };
  });
  safeHandle(CHANNELS.logout, async () => {
    await svc.logout();
    return svc.getStatus();
  });
  safeHandle(CHANNELS.connect, async () => {
    const hs = await svc.connect();
    return { handshake: hs, status: svc.getStatus() };
  });
  safeHandle(CHANNELS.disconnect, async () => {
    await svc.disconnect();
    return svc.getStatus();
  });
  safeHandle(CHANNELS.prompt, async (_e, input) => {
    validatePromptInput(input);
    const result = await svc.prompt({
      requestId: input.requestId,
      agentThreadId: String(input.agentThreadId || 'default'),
      projectId: String(input.projectId || 'default'),
      messages: Array.isArray(input.messages) ? input.messages : [],
      maxTokens: input.maxTokens,
    }, {
      onEvent: (ev) => send(CHANNELS.streamEvent, ev),
    });
    return result;
  });
  safeHandle(CHANNELS.cancel, async (_e, requestId) => svc.cancel(requestId));
  safeHandle(CHANNELS.testConnection, async () => svc.testConnection());
  safeHandle(CHANNELS.diagnostics, async () => svc.getDiagnostics());
}

function safeHandle(channel, fn) {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await fn(event, ...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: toIpcError(err) };
    }
  });
}

function validateConfigPartial(partial) {
  if (partial == null) return;
  if (typeof partial !== 'object' || Array.isArray(partial)) {
    throw new GrokError('UNKNOWN', '无效的配置对象');
  }
  const allowed = new Set([
    'provider', 'enabled', 'executablePath', 'model', 'reasoningEffort',
    'browserLoginEnabled', 'deviceLoginEnabled',
    'disableWebSearch', 'disableSubagents', 'disableMemory',
    'requestTimeoutMs', 'idleTimeoutMs',
  ]);
  for (const key of Object.keys(partial)) {
    if (!allowed.has(key)) {
      throw new GrokError('UNKNOWN', `不允许的配置字段: ${key}`);
    }
  }
  if (partial.executablePath != null && typeof partial.executablePath !== 'string') {
    throw new GrokError('UNKNOWN', 'executablePath 必须是字符串');
  }
  if (partial.provider != null && !['openai_compat', 'grok_cli'].includes(partial.provider)) {
    throw new GrokError('UNKNOWN', '无效的 provider');
  }
  // Reject shell metacharacters in path-like fields (no command injection vector)
  if (partial.executablePath && /[\r\n\0]/.test(partial.executablePath)) {
    throw new GrokError('UNKNOWN', 'executablePath 含非法字符');
  }
}

function validatePromptInput(input) {
  if (!input || typeof input !== 'object') {
    throw new GrokError('PROMPT_FAILED', '无效的 prompt 参数');
  }
  if (input.messages != null && !Array.isArray(input.messages)) {
    throw new GrokError('PROMPT_FAILED', 'messages 必须是数组');
  }
  if (Array.isArray(input.messages)) {
    for (const m of input.messages) {
      if (!m || typeof m !== 'object') throw new GrokError('PROMPT_FAILED', '无效消息');
      if (m.role != null && typeof m.role !== 'string') throw new GrokError('PROMPT_FAILED', '无效 role');
      if (m.content != null && typeof m.content !== 'string') throw new GrokError('PROMPT_FAILED', '无效 content');
    }
  }
}

async function shutdownGrok() {
  if (service) {
    await service.shutdown();
    service = null;
  }
}

module.exports = {
  CHANNELS,
  DEFAULT_GROK_CONFIG,
  registerGrokIpc,
  bindWindow,
  getService,
  shutdownGrok,
};
