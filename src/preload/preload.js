'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const INVOKE = {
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
};

const EVENTS = {
  statusEvent: 'grok:status-event',
  streamEvent: 'grok:stream-event',
  loginOutput: 'grok:login-output',
};

async function invoke(channel, ...args) {
  const result = await ipcRenderer.invoke(channel, ...args);
  if (!result || result.ok === false) {
    const err = new Error((result && result.error && result.error.message) || 'Grok IPC 失败');
    err.code = result && result.error && result.error.code;
    err.ipcError = result && result.error;
    throw err;
  }
  return result.data;
}

const grokApi = {
  detect: (force) => invoke(INVOKE.detect, !!force),
  getStatus: () => invoke(INVOKE.status),
  updateConfig: (partial) => invoke(INVOKE.updateConfig, partial || {}),
  loginBrowser: () => invoke(INVOKE.loginBrowser),
  loginDevice: () => invoke(INVOKE.loginDevice),
  cancelLogin: () => invoke(INVOKE.loginCancel),
  logout: () => invoke(INVOKE.logout),
  connect: () => invoke(INVOKE.connect),
  disconnect: () => invoke(INVOKE.disconnect),
  /**
   * @param {{ requestId?: string, agentThreadId?: string, projectId?: string, messages: Array, maxTokens?: number }} input
   */
  prompt: (input) => invoke(INVOKE.prompt, input || {}),
  cancel: (requestId) => invoke(INVOKE.cancel, requestId),
  testConnection: () => invoke(INVOKE.testConnection),
  getDiagnostics: () => invoke(INVOKE.diagnostics),

  onStatus: (handler) => {
    const fn = (_e, data) => handler(data);
    ipcRenderer.on(EVENTS.statusEvent, fn);
    return () => ipcRenderer.removeListener(EVENTS.statusEvent, fn);
  },
  onStream: (handler) => {
    const fn = (_e, data) => handler(data);
    ipcRenderer.on(EVENTS.streamEvent, fn);
    return () => ipcRenderer.removeListener(EVENTS.streamEvent, fn);
  },
  onLoginOutput: (handler) => {
    const fn = (_e, data) => handler(data);
    ipcRenderer.on(EVENTS.loginOutput, fn);
    return () => ipcRenderer.removeListener(EVENTS.loginOutput, fn);
  },
};

// No HTTP entry point. Without this preload the two templates are inert: no UI,
// renderer scripts, local drafts, provider config or network calls are initialized.
if (process.isMainFrame && location.protocol === 'file:' && location.pathname.endsWith('/index.html')) {
  contextBridge.exposeInMainWorld('tavoGrok', grokApi);
  contextBridge.exposeInMainWorld('tavoDesktop', {
    isElectron: true,
    platform: process.platform,
    saveExport: (filename, contents) => ipcRenderer.invoke('desktop:save-export', filename, contents),
  });
  const subscribe = (channel, handler) => {
    const listener = (_event, value) => handler(value);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  };

  window.addEventListener('DOMContentLoaded', async () => {
    try {
      // A renderer reload must know the selected route before it can resume writing.
      const initial = await ipcRenderer.invoke('local-qwen:status');
      contextBridge.exposeInMainWorld('tavoQwen', {
        initial,
        download: () => ipcRenderer.invoke('local-qwen:download'),
        cancel: () => ipcRenderer.invoke('local-qwen:cancel'),
        activate: () => ipcRenderer.invoke('local-qwen:activate'),
        stop: () => ipcRenderer.invoke('local-qwen:stop'),
        generate: input => ipcRenderer.invoke('local-qwen:generate', input),
        cancelGeneration: id => ipcRenderer.invoke('local-qwen:cancel-generation', id),
        getStatus: () => ipcRenderer.invoke('local-qwen:status'),
        onState: handler => subscribe('local-qwen:state', handler),
        onDelta: handler => subscribe('local-qwen:delta', handler)
      });
      const shell = document.getElementById('desktopWorkspace').content;
      const modules = document.getElementById('desktopModules').content;
      const scripts = Array.from(modules.querySelectorAll('script[src]'), node => node.getAttribute('src'));
      if (!scripts.length || scripts.some(src => !/^src\/renderer\/[\w-]+\.js$/.test(src))) {
        throw new Error('无效的桌面组件清单');
      }
      document.body.replaceChildren(shell);
      for (const src of scripts) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          script.src = src;
          script.onload = resolve;
          script.onerror = () => reject(new Error('无法载入 ' + src));
          document.body.appendChild(script);
        });
      }
      document.dispatchEvent(new Event('tavo-desktop-ready'));
    } catch (error) {
      document.body.textContent = '桌面工作台启动失败，请重启客户端或检查安装文件。';
      console.error(error);
    }
  }, { once: true });
}
