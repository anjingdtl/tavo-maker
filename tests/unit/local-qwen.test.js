'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const os = require('node:os');
const vm = require('node:vm');
const { model, isSource, install, exists } = require('../../src/main/qwen-download');
const { requestBody, resultFrom, QwenEngine, messageFor } = require('../../src/main/qwen-engine');
const { manifest } = require('../../src/main/qwen-runtime');

const sample = Buffer.from('artifact-bytes');
const info = { ...model, name: 'test.gguf', bytes: sample.length, sha: createHash('sha256').update(sample).digest('hex') };
const temp = async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tavo-weight-'));
  t.after(async () => fs.rm(dir, { recursive: true, force: true }));
  return dir;
};
const read = filename => fs.readFile(path.join(__dirname, '../..', filename), 'utf8');

test('model is pinned to a domestic release and runtime manifest contains neither weights nor unrelated executables', () => {
  assert.equal(model.bytes, 491400032);
  assert.equal(model.sha, '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db');
  assert.match(new URL(model.url).pathname, /Qwen2\.5-0\.5B-Instruct-GGUF\/resolve\/[0-9a-f]{40}\//);
  assert.ok(isSource(model.url));
  assert.ok(isSource('https://cdn-lfs-cn-1.modelscope.cn/file'));
  for (const address of ['https://example.org/file', 'http://modelscope.cn/file', 'https://modelscope.cn:444/file']) {
    assert.equal(isSource(address), false);
  }
  assert.deepEqual(manifest.files.filter(([name]) => /\.exe$|\.gguf$/i.test(name)).map(([name]) => name), ['llama-server.exe']);
  assert.equal(new Set(manifest.files.map(x => x[0])).size, manifest.files.length);
});

test('download follows only official redirects and publishes a complete verified file exactly once', async t => {
  const dir = await temp(t);
  const requests = [], reported = [];
  const request = async (url, options) => {
    requests.push(url);
    assert.equal(options.redirect, 'manual');
    assert.equal(options.credentials, 'omit');
    if (url === info.url) return Response.redirect('https://cdn-lfs-cn-1.modelscope.cn/file');
    return new Response(sample);
  };
  const run = () => install(dir, new AbortController().signal, n => reported.push(n), request, info);
  await run();
  await run();
  assert.equal(requests.length, 2);
  assert.equal(reported.at(-1), sample.length);
  assert.deepEqual(await fs.readdir(dir), ['test.gguf']);
  assert.deepEqual(await fs.readFile(path.join(dir, 'test.gguf')), sample);
});

test('wrong hash, redirect, total size, incomplete transfer or cancellation leaves no part and preserves an older file', async t => {
  const dir = await temp(t);
  const filename = path.join(dir, info.name);
  await fs.writeFile(filename, 'previous');
  for (const response of [
    Response.redirect('https://example.org/other'),
    new Response(Buffer.alloc(sample.length)),
    new Response('short'), new Response('oversized body and trailing text'),
    new Response(null, { status: 503 }), new Response(sample, { headers: { 'Content-Length': '1' } })
  ]) {
    await assert.rejects(install(dir, new AbortController().signal, () => {}, async () => response, info));
    assert.deepEqual(await fs.readdir(dir), ['test.gguf']);
    assert.equal(await fs.readFile(filename, 'utf8'), 'previous');
  }
  const abort = new AbortController();
  await assert.rejects(install(dir, abort.signal, () => abort.abort(), async () => new Response(sample), info));
  assert.deepEqual(await fs.readdir(dir), [info.name]);
  assert.equal(await fs.readFile(filename, 'utf8'), 'previous');
  assert.equal(await exists(filename, info), false);
});

test('model stays opt-in and corrupted files do not start an inference process', async t => {
  const dir = await temp(t);
  const modelPath = path.join(dir, model.name);
  const engine = new QwenEngine(dir, dir);
  await engine.init();
  assert.equal(engine.snapshot().selected, false);
  assert.deepEqual(await fs.readdir(dir), []);
  await fs.writeFile(modelPath, 'bad');
  await engine.operate('start');
  assert.match(engine.snapshot().error, /重新下载/);
  assert.equal(engine.snapshot().installed, false);
  assert.equal(engine.snapshot().selected, false);
  assert.equal(engine.child, undefined);
  await assert.rejects(engine.generate({}), /未转发/);
  await engine.stop(true);
});

test('inference body is local text only; no primary endpoint, key or provider controls are inherited', () => {
  const messages = [{ role: 'user', content: '写一句' }];
  const body = requestBody({ messages, model: 'prior', key: 'marker', base: 'other', temperature: 0, maxTokens: 20000 });
  assert.deepEqual(body, { messages, model: 'Qwen2.5-0.5B-Instruct-Q4_K_M', temperature: 0, max_tokens: 8192, stream: false });
  assert.throws(() => requestBody({ messages: [{ role: 'other', content: '非文字消息' }] }), /文字/);
  assert.throws(() => requestBody({ messages: [{ role: 'user', content: '甲'.repeat(131073) }] }), /输入过长/);
  assert.doesNotMatch(messageFor(new Error('private filename marker')), /marker/);
});

test('stream and non-stream return actual usage and finish reason to the same final gate', async () => {
  const usage = { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 };
  const expected = { text: '天晴', finishReason: 'length', usage };
  const chunks = ['天', '晴'].map(content => ({ choices: [{ delta: { content } }] }));
  const packets = [...chunks, { choices: [{ finish_reason: 'length' }] }, { choices: [], usage }];
  const stream = values => new Response(values.map(v => 'data: ' + JSON.stringify(v) + '\n\n').join(''),
    { headers: { 'Content-Type': 'text/event-stream' } });
  const seen = [];
  assert.deepEqual(await resultFrom(stream(packets), true, value => seen.push(value)), expected);
  assert.equal(seen.join(''), expected.text);
  assert.deepEqual(await resultFrom(Response.json({ choices: [{ message: { content: expected.text }, finish_reason: 'length' }], usage }), false), expected);
  const withoutEol = new Response(packets.map(item => 'data:' + JSON.stringify(item)).join('\r\n'),
    { headers: { 'Content-Type': 'text/event-stream' } });
  assert.deepEqual(await resultFrom(withoutEol, true, () => {}), expected);
  await assert.rejects(resultFrom(stream(chunks), true, () => {}), /未完成/);
});

test('session local route survives renderer init, explicitly stops without saving settings, and fails closed if the child exits', async () => {
  const elements = new Map();
  const make = id => {
    if (!elements.has(id)) elements.set(id, { classList: { toggle() {} }, dataset: {} });
    return elements.get(id);
  };
  let update, seen, remoteWrites = 0;
  const active = { selected: true, installed: true, phase: 'ready', alias: 'local', supported: true, windowSize: 16384 };
  const bridge = {
    initial: active, getStatus: async () => active, onState: fn => { update = fn; },
    generate: async payload => { seen = payload; return { text: '雨停。', finishReason: 'stop' }; },
    stop: async () => ({ ...active, selected: false, phase: 'idle' })
  };
  const window = { tavoQwen: bridge };
  vm.runInNewContext(await read('src/renderer/local-qwen.js'), {
    window, document: { getElementById: make }, localStorage: { setItem: () => remoteWrites++ }, crypto
  });
  const api = window.localQwen;
  assert.equal(api.config().provider, 'qwen_local');
  assert.equal(api.config().contextWindow.manualTokens, 16384);
  assert.equal(await api.generate([{ role: 'user', content: '续写' }], 40, { apiKey: 'marker' }), '雨停。');
  assert.equal(Object.hasOwn(seen, 'apiKey'), false);
  update({ ...active, phase: 'idle', error: '断开' });
  assert.equal(api.config().provider, 'qwen_local');
  await assert.rejects(api.generate([], 20), /未运行/);
  await api.stop();
  assert.equal(api.config(), null);
  assert.equal(remoteWrites, 0);
});

test('while the user explicitly starts Qwen the renderer must not fall through to a network provider', async () => {
  const initial = { selected: false, installed: true, phase: 'idle', alias: 'local', supported: true, windowSize: 16384 };
  let ready;
  const window = {tavoQwen: {
    initial, getStatus: async () => initial, onState() {},
    activate: () => new Promise(resolve => { ready = resolve; })
  }};
  const el = {classList: {toggle() {}}, dataset: {}};
  vm.runInNewContext(await read('src/renderer/local-qwen.js'), {
    window, document: { getElementById: () => el }, crypto
  });
  const api = window.localQwen;
  assert.equal(api.config(), null);
  const activation = api.action();
  assert.equal(api.config().provider, 'qwen_local');
  await assert.rejects(api.generate([], 1), /尚未发送/);
  ready({...initial, selected: true, phase: 'ready'});
  await activation;
  assert.equal(api.config().provider, 'qwen_local');
});

test('an incomplete developer runtime cannot initiate a model download', async t => {
  const dir = await temp(t);
  const engine = new QwenEngine(dir, dir);
  // Exercise the Windows preflight on any host, without installing or executing the Windows binary.
  engine.state.supported = true;
  await engine.operate('install');
  assert.match(engine.snapshot().error, /CPU 运行组件/);
  assert.deepEqual(await fs.readdir(dir), []);
  assert.equal(engine.snapshot().selected, false);
});
