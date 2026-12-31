'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawn } = require('child_process');
const { GrokProviderService } = require('../../src/main/grok/provider-service');
const { GrokAcpProcessManager } = require('../../src/main/grok/process-manager');
const { GrokCliResolver } = require('../../src/main/grok/resolver');

const fixture = path.join(__dirname, '../fixtures/fake-grok-cli.js');

function makeService(mode) {
  const resolver = new GrokCliResolver({
    pathOverride: process.execPath,
    cacheMs: 0,
    spawnImpl: (cmd, args, opts) => {
      // detect runs: node version / node --help / node agent --help
      // Map to fixture
      const env = { ...process.env, ...(opts.env || {}), FAKE_GROK_MODE: mode };
      return spawn(process.execPath, [fixture, ...args], { shell: false, env, windowsHide: true });
    },
    fsImpl: require('fs'),
  });

  // Force detect path: override detect to return synthetic cli pointing at node+fixture via process manager
  resolver.detect = async () => ({
    executablePath: process.execPath,
    versionText: 'grok 0.0.0-fake',
    supportsAcp: true,
    supportedFlags: new Set([
      'model', 'rules', 'no-subagents', 'no-memory', 'disable-web-search', 'cwd',
    ]),
    supportsLogin: true,
    supportsLogout: true,
  });

  const pm = new GrokAcpProcessManager({
    spawnImpl: (cmd, args, opts) => {
      assert.equal(opts.shell, false);
      assert.ok(!('XAI_API_KEY' in (opts.env || {})));
      const env = { ...(opts.env || {}), FAKE_GROK_MODE: mode };
      return spawn(process.execPath, [fixture, ...args], { ...opts, env, shell: false });
    },
  });

  const service = new GrokProviderService({
    resolver,
    processManager: pm,
    trustedCwd: process.cwd(),
    config: {
      provider: 'grok_cli',
      enabled: true,
      model: 'grok-4.5',
    },
    // login uses resolver.detect + spawn — provide login service spawn via overriding login after construct
  });

  // Patch login spawn for device/browser
  service.login._spawn = (cmd, args, opts) => {
    const env = { ...process.env, FAKE_GROK_MODE: mode };
    return spawn(process.execPath, [fixture, ...args], { shell: false, env, windowsHide: true });
  };

  return service;
}

describe('GrokProviderService integration (fake CLI)', () => {
  it('full flow: detect → connect → stream → complete', async () => {
    const svc = makeService('acp_happy_path');
    try {
      // bypass real detect path
      svc.status.cli = {
        state: 'installed',
        executablePath: process.execPath,
        version: 'grok 0.0.0-fake',
        supportsAcp: true,
      };

      const events = [];
      const result = await svc.prompt({
        requestId: 'r1',
        agentThreadId: 'thread-a',
        projectId: 'proj-1',
        messages: [
          { role: 'system', content: '你是小说助手' },
          { role: 'user', content: '写一句开场' },
        ],
      }, {
        onEvent: (ev) => events.push(ev),
      });

      assert.ok(result.text);
      assert.ok(events.some((e) => e.type === 'start'));
      assert.ok(events.some((e) => e.type === 'text_delta'));
      assert.ok(events.some((e) => e.type === 'complete'));
      const deltas = events.filter((e) => e.type === 'text_delta').map((e) => e.text).join('');
      assert.equal(deltas, result.text);
    } finally {
      await svc.shutdown();
    }
  });

  it('cancel stops generation', async () => {
    const svc = makeService('acp_hang_prompt');
    try {
      svc.status.cli = {
        state: 'installed',
        executablePath: process.execPath,
        version: 'fake',
        supportsAcp: true,
      };
      const p = svc.prompt({
        requestId: 'r-cancel',
        agentThreadId: 't-cancel',
        messages: [{ role: 'user', content: 'hang' }],
      }, { onEvent: () => {} });
      setTimeout(() => { svc.cancel('r-cancel'); }, 80);
      await assert.rejects(p, (e) => e.code === 'PROMPT_CANCELLED');
    } finally {
      await svc.shutdown();
    }
  });

  it('login device success path (fake)', async () => {
    const svc = makeService('device_auth_success');
    // Avoid real ACP verify — stub verifyOAuth
    svc.login.verifyOAuth = async () => ({ state: 'authenticated' });
    const lines = [];
    try {
      const result = await svc.loginDevice((line) => lines.push(line));
      assert.equal(result.state, 'authenticated');
      assert.ok(lines.some((l) => /ABCD-1234|example\.test|device/i.test(l)));
    } finally {
      await svc.shutdown();
    }
  });

  it('does not store tokens in diagnostics/config', async () => {
    const svc = makeService('acp_happy_path');
    try {
      svc.status.cli = { state: 'installed', version: 'fake', executablePath: process.execPath };
      await svc.prompt({
        requestId: 'r2',
        agentThreadId: 't2',
        messages: [{ role: 'user', content: 'secret novel body XYZ123' }],
      }, { onEvent: () => {} });
      const diag = svc.getDiagnostics();
      const blob = JSON.stringify(diag);
      assert.ok(!blob.includes('XYZ123'));
      assert.ok(!blob.includes('access_token'));
      assert.ok(!blob.includes('refresh_token'));
    } finally {
      await svc.shutdown();
    }
  });

  it('auth required when oauth methods missing', async () => {
    const svc = makeService('oauth_missing');
    try {
      svc.status.cli = { state: 'installed', version: 'fake', executablePath: process.execPath };
      await assert.rejects(
        () => svc.connect(),
        (e) => e.code === 'AUTH_REQUIRED',
      );
    } finally {
      await svc.shutdown();
    }
  });
});
