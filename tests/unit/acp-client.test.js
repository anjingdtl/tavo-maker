'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawn } = require('child_process');
const { GrokAcpProcessManager } = require('../../src/main/grok/process-manager');
const { GrokAcpClient } = require('../../src/main/grok/acp-client');
const { GrokPermissionBroker } = require('../../src/main/grok/permission-broker');
const { buildPromptEnvelope } = require('../../src/main/grok/provider-service');

const fixture = path.join(__dirname, '../fixtures/fake-grok-cli.js');

function cliInfo() {
  return {
    executablePath: process.execPath,
    versionText: 'grok 0.0.0-fake',
    supportsAcp: true,
    supportedFlags: new Set([
      'model', 'rules', 'no-subagents', 'no-memory', 'disable-web-search', 'cwd', 'no-auto-update',
    ]),
  };
}

function makeClient(mode) {
  const pm = new GrokAcpProcessManager({
    spawnImpl: (cmd, args, opts) => {
      // cmd is node; we need node fixture.js <args without confusing>
      // process-manager spawns executablePath with acp args.
      // We set executablePath to node and rewrite: inject fixture as first arg.
      assert.equal(opts.shell, false);
      const env = { ...opts.env, FAKE_GROK_MODE: mode };
      // args from buildAcpArgs end with agent stdio; fake cli needs those.
      return spawn(process.execPath, [fixture, ...args], { ...opts, env, shell: false });
    },
  });
  // Trick: start() uses cliInfo.executablePath as cmd. We pass node path.
  const client = new GrokAcpClient({ processManager: pm });
  return { client, pm };
}

describe('GrokAcpClient', () => {
  it('initialize is first message and cached_token succeeds', async () => {
    const { client, pm } = makeClient('acp_happy_path');
    try {
      const hs = await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: { model: 'grok-4.5' } });
      assert.ok(hs);
      assert.ok(Array.isArray(hs.authMethods));
      assert.equal(client.connected, true);
      const sid = await client.createSession({ cwd: process.cwd() });
      assert.ok(sid);
      const result = await client.prompt({ sessionId: sid, text: 'hello' }, {});
      assert.ok(result.text.includes('Grok') || result.text.length > 0);
    } finally {
      await client.close();
    }
  });

  it('returns AUTH_REQUIRED when cached_token missing', async () => {
    const { client } = makeClient('oauth_missing');
    try {
      await assert.rejects(
        () => client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} }),
        (e) => e.code === 'AUTH_REQUIRED',
      );
    } finally {
      await client.close();
    }
  });

  it('streams and concatenates chunks', async () => {
    const { client } = makeClient('acp_chunked_stdout');
    try {
      await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} });
      const sid = await client.createSession({ cwd: process.cwd() });
      const deltas = [];
      const result = await client.prompt(
        { sessionId: sid, text: '写一段' },
        { onDelta: (d) => deltas.push(d) },
      );
      assert.ok(deltas.length > 1);
      assert.equal(result.text, deltas.join(''));
    } finally {
      await client.close();
    }
  });

  it('cancels prompt', async () => {
    const { client } = makeClient('acp_hang_prompt');
    try {
      await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} });
      const sid = await client.createSession({ cwd: process.cwd() });
      const ac = new AbortController();
      const p = client.prompt(
        { sessionId: sid, text: 'hang', totalTimeoutMs: 10_000, idleTimeoutMs: 10_000 },
        {},
        ac.signal,
      );
      setTimeout(() => ac.abort(), 50);
      await assert.rejects(p, (e) => e.code === 'PROMPT_CANCELLED');
    } finally {
      await client.close();
    }
  });

  it('denies permission requests fail-closed', async () => {
    const { client } = makeClient('acp_permission_request');
    try {
      await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} });
      const sid = await client.createSession({ cwd: process.cwd() });
      const result = await client.prompt({ sessionId: sid, text: 'x' }, {});
      assert.ok(result.text.length >= 0);
      const events = client.broker.getEvents();
      assert.ok(events.some((e) => e.method.includes('permission') || e.method.startsWith('fs/')));
    } finally {
      await client.close();
    }
  });

  it('survives malformed JSON mid-stream', async () => {
    const { client } = makeClient('acp_malformed_json');
    try {
      await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} });
      const sid = await client.createSession({ cwd: process.cwd() });
      const result = await client.prompt({ sessionId: sid, text: 'x' }, {});
      assert.ok(typeof result.text === 'string');
    } finally {
      await client.close();
    }
  });

  it('maps process exit during prompt', async () => {
    const { client } = makeClient('acp_exit_during_prompt');
    try {
      await client.connect({ cliInfo: cliInfo(), cwd: process.cwd(), config: {} });
      const sid = await client.createSession({ cwd: process.cwd() });
      await assert.rejects(
        () => client.prompt({ sessionId: sid, text: 'x', totalTimeoutMs: 5000 }, {}),
        (e) => e.code === 'ACP_PROCESS_EXITED' || e.code === 'PROMPT_FAILED' || e.code === 'ACP_PROTOCOL_ERROR',
      );
    } finally {
      await client.close();
    }
  });
});

describe('GrokPermissionBroker', () => {
  it('rejects fs and terminal', () => {
    const b = new GrokPermissionBroker();
    const r1 = b.handle('fs/read_text_file', { path: '/tmp/a' });
    assert.ok(r1.__error);
    const r2 = b.handle('terminal/create', {});
    assert.ok(r2.__error);
    const r3 = b.handle('session/request_permission', { toolCall: {} });
    assert.equal(r3.outcome.outcome, 'cancelled');
  });
});

describe('buildPromptEnvelope', () => {
  it('builds controlled envelope from messages', () => {
    const text = buildPromptEnvelope([
      { role: 'system', content: '规则A' },
      { role: 'user', content: '前文' },
      { role: 'assistant', content: '回复' },
      { role: 'user', content: '请续写' },
    ]);
    assert.match(text, /\[TAVO_MAKER_TASK\]/);
    assert.match(text, /\[GLOBAL_RULES\]/);
    assert.match(text, /规则A/);
    assert.match(text, /\[USER_REQUEST\]/);
    assert.match(text, /请续写/);
  });

  it('escapes envelope tags in content', () => {
    const text = buildPromptEnvelope([
      { role: 'user', content: '含 [USER_REQUEST] 标签' },
    ]);
    assert.ok(!text.includes('\n[USER_REQUEST]\n含 [USER_REQUEST]'));
    assert.match(text, /［USER_REQUEST］/);
  });
});
