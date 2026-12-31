'use strict';

const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { checkRuntime, digest } = require('./qwen-runtime');
const { model, install, exists } = require('./qwen-download');

const host = '127.0.0.1';
const alias = 'Qwen2.5-0.5B-Instruct-Q4_K_M';
const windowSize = 16384;
const unavailable = '本地模型尚未启用，未转发到其他服务';

async function freePort() {
  return new Promise((resolve, reject) => {
    const reservation = net.createServer();
    reservation.on('error', reject);
    reservation.listen({ host, port: 0, exclusive: true }, () => {
      const port = reservation.address().port;
      reservation.close(error => error ? reject(error) : resolve(port));
    });
  });
}

// Never forward a caller-provided URL, authorization, template, control argument or local path.
function requestBody(input) {
  if (!Array.isArray(input?.messages) || !input.messages.length || input.messages.length > 512) {
    throw new Error('本地模型缺少有效上下文');
  }
  let length = 0;
  const messages = input.messages.map(message => {
    if (!['system', 'assistant', 'user'].includes(message?.role) || typeof message.content !== 'string') {
      throw new Error('内置模型仅接受文字消息');
    }
    length += message.content.length;
    if (length > 131072) throw new Error('输入过长，请缩短本地任务');
    return { role: message.role, content: message.content };
  });
  const body = {
    model: alias, messages,
    max_tokens: Math.min(8192, Math.max(1, Math.floor(Number(input.maxTokens) || 1024))),
    temperature: Number.isFinite(input.temperature) ? Math.min(2, Math.max(0, input.temperature)) : 0.7,
    stream: !!input.stream
  };
  if (body.stream) body.stream_options = { include_usage: true };
  if (input.json === true) body.response_format = { type: 'json_object' };
  return body;
}

async function resultFrom(response, stream, onDelta) {
  if (!response.ok) throw new Error(response.status === 400 ?
    '本地模型无法处理该请求，请检查上下文是否超过 16,384 Token' : '本地推理失败，请在 AI 设置中重试');
  let text = '', finishReason, usage;
  const consume = packet => {
    if (packet.error) throw new Error('本地生成异常，未采纳内容');
    const choice = packet.choices?.[0];
    const token = choice?.delta?.content ?? choice?.message?.content;
    if (typeof token === 'string' && token) {
      text += token;
      if (stream) onDelta(token);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (packet.usage) {
      const { prompt_tokens, completion_tokens, total_tokens } = packet.usage;
      usage = { prompt_tokens, completion_tokens, total_tokens };
    }
  };
  if (stream && response.headers.get('content-type')?.includes('text/event-stream')) {
    let buffer = '';
    const consumeLine = line => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (data && data !== '[DONE]') consume(JSON.parse(data));
    };
    for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + part).split('\n');
      buffer = lines.pop();
      for (const line of lines) consumeLine(line);
    }
    if (buffer) consumeLine(buffer);
  } else consume(await response.json());
  if (!text || !finishReason) throw new Error('本地返回为空或传输未完成');
  return { text, finishReason, usage };
}

function messageFor(error) {
  if (error.code === 'ENOSPC') return '磁盘空间不足，请预留约 500 MB 后重试';
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return '操作已取消或超时';
  // Never include filesystem locations, signed redirects or child diagnostics in IPC errors.
  return /^[\u3400-\u9fff]/.test(error.message) ? error.message : '本机操作失败，请检查网络、磁盘或安装文件后重试';
}

class QwenEngine {
  constructor(directory, runtime, notify = () => {}) {
    this.directory = directory;
    this.runtime = runtime;
    this.notify = notify;
    this.file = path.join(directory, model.name);
    this.pending = new Map();
    this.state = { alias, windowSize, bytes: model.bytes, received: 0, installed: false,
      selected: false, phase: 'idle', error: '', supported: process.platform === 'win32' && process.arch === 'x64' };
  }

  snapshot() { return { ...this.state }; }
  update(values) {
    this.state = { ...this.state, ...values };
    this.notify(this.snapshot());
  }
  async init() {
    try { this.state.installed = await exists(this.file); }
    catch (error) { this.state.error = messageFor(error); }
  }

  async operate(action) {
    if (this.closed || this.operation || !this.state.supported || this.child ||
        (action === 'install' && this.state.installed)) return this.snapshot();
    const controller = new AbortController();
    this.operation = controller;
    const signal = controller.signal;
    this.update({ phase: action === 'install' ? 'downloading' : 'checking', error: '', received: 0 });
    this.operationDone = (async () => {
      try {
        if (action === 'install') {
          // Incomplete source installations must not waste a user's model download.
          await checkRuntime(this.runtime, signal).catch(() => {
            throw new Error('缺少已验证的 CPU 运行组件，请使用完整桌面包或先整备开发环境');
          });
          await install(this.directory, signal, received => this.update({ received }));
          this.update({ installed: true, phase: 'idle' });
        } else {
          await this.start(signal);
          this.update({ installed: true, phase: 'ready', selected: true });
        }
      } catch (error) {
        await this.endChild();
        this.update({ phase: 'idle', error: signal.aborted ? '已取消' : messageFor(error), received: 0 });
      } finally {
        this.operation = null;
      }
    })();
    await this.operationDone;
    return this.snapshot();
  }

  async start(signal) {
    if (!await exists(this.file) || await digest(this.file, signal) !== model.sha) {
      this.update({ installed: false });
      throw new Error('模型文件缺失或校验失败，请重新下载');
    }
    const exe = await checkRuntime(this.runtime, signal).catch(() => {
      throw new Error('内置 CPU 组件缺失或校验失败，请重新安装完整桌面包');
    });
    const port = await freePort();
    signal.throwIfAborted();
    this.update({ phase: 'starting' });
    const key = randomBytes(32).toString('hex');
    const url = 'http://' + host + ':' + port;
    const { SystemRoot, TEMP, TMP } = process.env;
    const args = ['--offline', '--no-ui', '--no-ui-mcp-proxy', '--no-slots', '--no-mmproj',
      '--host', host, '--port', String(port), '--alias', alias, '-m', this.file,
      '--cache-ram', '0', '-c', String(windowSize * 2), '-np', '2', '-ngl', '0'];
    const child = spawn(exe, args, { cwd: this.runtime, shell: false, windowsHide: true, stdio: 'ignore',
      env: { SystemRoot, TEMP, TMP, PATH: path.join(SystemRoot, 'System32'), LLAMA_API_KEY: key } });
    this.child = child;
    this.exited = new Promise(resolve => {
      const finish = () => {
        if (this.child === child) {
          this.child = null;
          this.session = null;
          if (this.state.phase === 'ready') {
            // Fail closed until the user explicitly stops or retries. Never switch a story to a remote service.
            this.cancelRequests();
            this.update({ phase: 'idle', selected: true, error: '本地模型意外退出，未改用其他服务' });
          }
        }
        resolve();
      };
      child.once('exit', finish);
      child.once('error', finish);
    });
    const deadline = Date.now() + 90000;
    const headers = { Authorization: 'Bearer ' + key };
    while (Date.now() < deadline && this.child === child) {
      const attempt = AbortSignal.any([signal, AbortSignal.timeout(1800)]);
      const result = await fetch(url + '/health', { headers, redirect: 'error', signal: attempt })
        .catch(() => null);
      await result?.body?.cancel();
      if (result?.ok) {
        // A startup failure or missing authentication must never expose prompts on a local socket.
        const probe = await fetch(url + '/v1/chat/completions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', redirect: 'error', signal: attempt
        });
        await probe.body?.cancel();
        if (probe.status !== 401 || this.child !== child) throw new Error('无法验证本地会话，已停止');
        signal.throwIfAborted();
        this.session = { url, headers };
        return;
      }
      await delay(180, null, { signal });
    }
    throw new Error('CPU 模型启动失败，请检查可用内存或运行组件');
  }

  async generate(input, send) {
    if (!this.session || !this.child || this.state.phase !== 'ready') throw new Error(unavailable);
    const id = input?.id;
    if (!/^[a-z0-9_-]{1,90}$/i.test(id) || typeof id !== 'string' || this.pending.has(id) || this.pending.size >= 4) {
      throw new Error('本机任务繁忙，请稍后再试');
    }
    const body = requestBody(input);
    const controller = new AbortController();
    this.pending.set(id, controller);
    try {
      const { url, headers } = this.session;
      const response = await fetch(url + '/v1/chat/completions', {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(600000)])
      });
      const result = await resultFrom(response, body.stream, text => send({ id, text }));
      controller.signal.throwIfAborted();
      return result;
    } catch (error) { throw new Error(messageFor(error)); }
    finally { this.pending.delete(id); }
  }

  cancelRequests() { for (const request of this.pending.values()) request.abort(); }
  async endChild() {
    this.cancelRequests();
    this.session = null;
    const child = this.child;
    if (child && child.exitCode === null && !child.killed) child.kill();
    if (child) await this.exited;
  }
  async stop(shutdown = false) {
    if (shutdown) this.closed = true;
    this.operation?.abort();
    await this.operationDone;
    this.update({ phase: 'stopping' });
    await this.endChild();
    this.update({ phase: 'idle', selected: false, error: '', received: 0 });
    return this.snapshot();
  }
}

module.exports = { QwenEngine, requestBody, resultFrom, messageFor };
