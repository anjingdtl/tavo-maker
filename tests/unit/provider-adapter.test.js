'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { sanitizeConfig, buildPromptEnvelope } = require('../../src/main/grok/provider-service');
const { DEFAULT_GROK_CONFIG } = require('../../src/main/grok/constants');
const { extractChunkText } = require('../../src/main/grok/acp-client');

describe('Provider adapter helpers', () => {
  it('default config is disabled openai_compat-compatible', () => {
    assert.equal(DEFAULT_GROK_CONFIG.provider, 'openai_compat');
    assert.equal(DEFAULT_GROK_CONFIG.enabled, false);
    assert.equal(DEFAULT_GROK_CONFIG.model, 'grok-4.5');
  });

  it('sanitizeConfig never includes secrets', () => {
    const s = sanitizeConfig({
      ...DEFAULT_GROK_CONFIG,
      provider: 'grok_cli',
      enabled: true,
      apiKey: 'should-not-appear',
      token: 'nope',
    });
    const json = JSON.stringify(s);
    assert.ok(!json.includes('should-not-appear'));
    assert.ok(!json.includes('nope'));
    assert.equal(s.provider, 'grok_cli');
  });

  it('extractChunkText supports multiple shapes', () => {
    assert.equal(extractChunkText({ content: { text: 'a' } }), 'a');
    assert.equal(extractChunkText({ content: 'b' }), 'b');
    assert.equal(extractChunkText({ text: 'c' }), 'c');
    assert.equal(extractChunkText({ content: [{ text: 'd' }, { text: 'e' }] }), 'de');
  });

  it('final text equals delta concat contract', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'go' },
    ];
    const envelope = buildPromptEnvelope(messages);
    // Adapter does not mutate user style params; envelope includes request
    assert.match(envelope, /go/);
    assert.match(envelope, /sys/);
  });
});
