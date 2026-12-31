'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildOAuthOnlyEnvironment } = require('../../src/main/grok/env');
const { redact } = require('../../src/main/grok/redactor');
const { GrokSessionRegistry } = require('../../src/main/grok/session-registry');

describe('buildOAuthOnlyEnvironment', () => {
  it('strips API keys including XAI_API_KEY', () => {
    const env = buildOAuthOnlyEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/u',
      XAI_API_KEY: 'xai-secret',
      OPENAI_API_KEY: 'sk-test',
      ANTHROPIC_API_KEY: 'ant',
      FOO_CUSTOM: 'nope',
    });
    assert.equal(env.PATH, '/usr/bin');
    assert.equal(env.XAI_API_KEY, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.FOO_CUSTOM, undefined);
  });
});

describe('redactor', () => {
  it('redacts bearer and tokens', () => {
    const s = redact('Authorization: Bearer abc.def.ghi access_token=zzz xai-abc123');
    assert.ok(!s.includes('abc.def.ghi'));
    assert.ok(!s.includes('zzz'));
    assert.ok(s.includes('[REDACTED]'));
  });
});

describe('GrokSessionRegistry', () => {
  it('binds thread to session without tokens', () => {
    const reg = new GrokSessionRegistry();
    reg.bind({ agentThreadId: 't1', projectId: 'p1', grokSessionId: 's1', cliVersion: '1' });
    assert.equal(reg.get('t1').grokSessionId, 's1');
    const json = reg.toJSON();
    assert.equal(json.length, 1);
    assert.ok(!JSON.stringify(json).includes('token'));
  });

  it('marks unrestorable after process crash', () => {
    const reg = new GrokSessionRegistry();
    reg.bind({ agentThreadId: 't1', projectId: 'p', grokSessionId: 's' });
    reg.markUnrestorable();
    assert.equal(reg.get('t1').restorable, false);
  });
});
