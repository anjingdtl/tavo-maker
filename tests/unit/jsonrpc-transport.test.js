'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { JsonRpcLineTransport } = require('../../src/main/grok/jsonrpc-transport');

function mockIo() {
  const stdinChunks = [];
  const stdout = new EventEmitter();
  stdout.setEncoding = () => {};
  const stdin = {
    write(s) { stdinChunks.push(s); return true; },
  };
  return { stdin, stdout, stdinChunks };
}

describe('JsonRpcLineTransport', () => {
  let io;
  let transport;

  beforeEach(() => {
    io = mockIo();
    transport = new JsonRpcLineTransport({
      stdin: io.stdin,
      stdout: io.stdout,
      generation: 1,
      maxLineBytes: 1024,
    });
  });

  it('parses single-line JSON response', async () => {
    const p = transport.request('ping', { a: 1 }, 1000);
    assert.match(io.stdinChunks[0], /"method":"ping"/);
    const sent = JSON.parse(io.stdinChunks[0]);
    io.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0', id: sent.id, result: { ok: true },
    }) + '\n'));
    const result = await p;
    assert.equal(result.ok, true);
  });

  it('handles multiple lines in one chunk', async () => {
    const p1 = transport.request('a', {}, 1000);
    const p2 = transport.request('b', {}, 1000);
    const id1 = JSON.parse(io.stdinChunks[0]).id;
    const id2 = JSON.parse(io.stdinChunks[1]).id;
    io.stdout.emit('data', Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: id1, result: 1 }) + '\n' +
      JSON.stringify({ jsonrpc: '2.0', id: id2, result: 2 }) + '\n',
    ));
    assert.equal(await p1, 1);
    assert.equal(await p2, 2);
  });

  it('reassembles a line split across chunks', async () => {
    const p = transport.request('split', {}, 1000);
    const id = JSON.parse(io.stdinChunks[0]).id;
    const full = JSON.stringify({ jsonrpc: '2.0', id, result: 'ok' }) + '\n';
    const mid = Math.floor(full.length / 2);
    io.stdout.emit('data', Buffer.from(full.slice(0, mid)));
    io.stdout.emit('data', Buffer.from(full.slice(mid)));
    assert.equal(await p, 'ok');
  });

  it('handles UTF-8 multibyte characters across chunks', async () => {
    const p = transport.request('utf8', {}, 1000);
    const id = JSON.parse(io.stdinChunks[0]).id;
    const full = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: { t: '你好世界' } }) + '\n', 'utf8');
    io.stdout.emit('data', full.subarray(0, 20));
    io.stdout.emit('data', full.subarray(20));
    const r = await p;
    assert.equal(r.t, '你好世界');
  });

  it('rejects error responses', async () => {
    const p = transport.request('err', {}, 1000);
    const id = JSON.parse(io.stdinChunks[0]).id;
    io.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0', id, error: { code: -1, message: 'auth required' },
    }) + '\n'));
    await assert.rejects(p, (e) => e.code === 'AUTH_FAILED' || e.code === 'ACP_PROTOCOL_ERROR');
  });

  it('dispatches notifications', async () => {
    let got = null;
    transport.on('notification', (method, params) => { got = { method, params }; });
    io.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'x' } } },
    }) + '\n'));
    assert.equal(got.method, 'session/update');
    assert.equal(got.params.sessionId, 's1');
  });

  it('ignores unknown notifications without crash', () => {
    assert.doesNotThrow(() => {
      io.stdout.emit('data', Buffer.from(JSON.stringify({
        jsonrpc: '2.0', method: 'totally/unknown', params: {},
      }) + '\n'));
    });
  });

  it('records malformed JSON without rejecting pending', async () => {
    let malformed = 0;
    transport.on('malformed', () => { malformed += 1; });
    const p = transport.request('keep', {}, 1000);
    const id = JSON.parse(io.stdinChunks[0]).id;
    io.stdout.emit('data', Buffer.from('{bad\n'));
    io.stdout.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result: 1 }) + '\n'));
    assert.equal(await p, 1);
    assert.equal(malformed, 1);
  });

  it('fails on overlong lines', async () => {
    let protocolError = null;
    transport.on('protocol_error', (e) => { protocolError = e; });
    const huge = 'x'.repeat(2000);
    io.stdout.emit('data', Buffer.from(huge)); // no newline yet but over max when buffering...
    // force over max without newline
    transport.maxLineBytes = 100;
    transport._buffer = Buffer.alloc(0);
    io.stdout.emit('data', Buffer.from('y'.repeat(200)));
    assert.ok(protocolError);
    assert.equal(protocolError.code, 'ACP_MALFORMED_MESSAGE');
  });

  it('times out pending requests', async () => {
    await assert.rejects(transport.request('slow', {}, 30), (e) => /超时/.test(e.message));
  });

  it('rejects all pending on process end', async () => {
    const p = transport.request('x', {}, 5000);
    io.stdout.emit('end');
    await assert.rejects(p, (e) => e.code === 'ACP_PROCESS_EXITED');
    assert.equal(transport.pendingCount, 0);
  });

  it('responds Method not found for unknown agent requests', async () => {
    io.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0', id: 42, method: 'unknown/thing', params: {},
    }) + '\n'));
    // allow microtask
    await new Promise((r) => setTimeout(r, 10));
    const last = io.stdinChunks[io.stdinChunks.length - 1];
    const msg = JSON.parse(last);
    assert.equal(msg.id, 42);
    assert.equal(msg.error.code, -32601);
  });

  it('isolates process generation on late responses', async () => {
    const p = transport.request('old', {}, 1000);
    const id = JSON.parse(io.stdinChunks[0]).id;
    transport.generation = 2; // simulate generation bump without clearing pending properly
    // pending still has generation 1
    io.stdout.emit('data', Buffer.from(JSON.stringify({
      jsonrpc: '2.0', id, result: 'late',
    }) + '\n'));
    // Because pending.generation is 1 and transport.generation is 2, should reject
    await assert.rejects(p, (e) => e.code === 'ACP_PROCESS_EXITED');
  });
});
