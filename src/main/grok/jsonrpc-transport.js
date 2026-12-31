'use strict';

const { EventEmitter } = require('events');
const { GROK_TIMEOUTS } = require('./constants');
const { GrokError } = require('./errors');
const { redact, diag } = require('./redactor');

class JsonRpcLineTransport extends EventEmitter {
  /**
   * @param {{ stdin: NodeJS.WritableStream, stdout: NodeJS.ReadableStream, generation?: number, maxLineBytes?: number, logger?: (level: string, msg: string, meta?: object) => void }} io
   */
  constructor(io) {
    super();
    this.stdin = io.stdin;
    this.stdout = io.stdout;
    this.generation = io.generation || 1;
    this.maxLineBytes = io.maxLineBytes || GROK_TIMEOUTS.maxLineBytes;
    this.logger = io.logger || (() => {});
    this._nextId = 1;
    this._pending = new Map();
    this._buffer = Buffer.alloc(0);
    this._closed = false;
    this._requestHandler = null;

    this._onData = (chunk) => this._handleData(chunk);
    this._onEnd = () => this._failAll(new GrokError('ACP_PROCESS_EXITED'));
    this.stdout.on('data', this._onData);
    this.stdout.on('end', this._onEnd);
    this.stdout.on('error', this._onEnd);
  }

  setRequestHandler(handler) {
    this._requestHandler = handler;
  }

  /**
   * @param {string} method
   * @param {unknown} [params]
   * @param {number} [timeoutMs]
   */
  request(method, params, timeoutMs = 60_000) {
    if (this._closed) {
      return Promise.reject(new GrokError('ACP_PROCESS_EXITED'));
    }
    const id = this._nextId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method,
      ...(params !== undefined ? { params } : {}),
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new GrokError('ACP_PROTOCOL_ERROR', `请求超时: ${method}`, {
          details: { method, id },
        }));
      }, timeoutMs);

      this._pending.set(id, {
        resolve,
        reject,
        timer,
        method,
        generation: this.generation,
      });

      try {
        this._write(payload);
        this.logger('debug', 'rpc_request', diag({ method, id, generation: this.generation }));
      } catch (err) {
        clearTimeout(timer);
        this._pending.delete(id);
        reject(err instanceof GrokError ? err : new GrokError('ACP_PROTOCOL_ERROR', err.message, { cause: err }));
      }
    });
  }

  /**
   * @param {string} method
   * @param {unknown} [params]
   */
  notify(method, params) {
    if (this._closed) return;
    const payload = {
      jsonrpc: '2.0',
      method,
      ...(params !== undefined ? { params } : {}),
    };
    try {
      this._write(payload);
      this.logger('debug', 'rpc_notify', diag({ method, generation: this.generation }));
    } catch (err) {
      this.logger('warn', 'rpc_notify_failed', diag({ method, error: err.message }));
    }
  }

  /**
   * Respond to agent→client request.
   * @param {number|string} id
   * @param {unknown} result
   */
  respond(id, result) {
    this._write({ jsonrpc: '2.0', id, result });
  }

  /**
   * @param {number|string} id
   * @param {{ code: number, message: string, data?: unknown }} error
   */
  respondError(id, error) {
    this._write({ jsonrpc: '2.0', id, error });
  }

  close() {
    if (this._closed) return;
    this._closed = true;
    this.stdout.off('data', this._onData);
    this.stdout.off('end', this._onEnd);
    this.stdout.off('error', this._onEnd);
    this._failAll(new GrokError('ACP_PROCESS_EXITED'));
  }

  _write(obj) {
    if (this._closed) throw new GrokError('ACP_PROCESS_EXITED');
    const line = JSON.stringify(obj) + '\n';
    if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) {
      throw new GrokError('ACP_MALFORMED_MESSAGE', '出站消息超过长度限制');
    }
    this.stdin.write(line, 'utf8');
  }

  _handleData(chunk) {
    if (this._closed) return;
    this._buffer = Buffer.concat([this._buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);

    while (true) {
      const idx = this._buffer.indexOf(0x0a); // \n
      if (idx === -1) {
        if (this._buffer.length > this.maxLineBytes) {
          this.logger('error', 'line_too_long', { bytes: this._buffer.length });
          this._failAll(new GrokError('ACP_MALFORMED_MESSAGE', '协议消息行过长'));
          this.emit('protocol_error', new GrokError('ACP_MALFORMED_MESSAGE', '协议消息行过长'));
        }
        break;
      }

      const lineBuf = this._buffer.subarray(0, idx);
      this._buffer = this._buffer.subarray(idx + 1);
      if (lineBuf.length === 0) continue;
      if (lineBuf.length > this.maxLineBytes) {
        this._failAll(new GrokError('ACP_MALFORMED_MESSAGE', '协议消息行过长'));
        this.emit('protocol_error', new GrokError('ACP_MALFORMED_MESSAGE', '协议消息行过长'));
        break;
      }

      const line = lineBuf.toString('utf8').replace(/\r$/, '');
      if (!line.trim()) continue;
      this._dispatchLine(line);
    }
  }

  _dispatchLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.logger('warn', 'malformed_json', { bytes: Buffer.byteLength(line, 'utf8') });
      this.emit('malformed', { bytes: Buffer.byteLength(line, 'utf8') });
      return;
    }

    if (!msg || msg.jsonrpc !== '2.0') {
      this.logger('warn', 'invalid_jsonrpc', { hasId: msg && msg.id != null });
      return;
    }

    // Response
    if (Object.prototype.hasOwnProperty.call(msg, 'id') && (Object.prototype.hasOwnProperty.call(msg, 'result') || Object.prototype.hasOwnProperty.call(msg, 'error')) && !msg.method) {
      const pending = this._pending.get(msg.id);
      if (!pending) {
        this.logger('debug', 'orphan_response', { id: msg.id });
        return;
      }
      if (pending.generation !== this.generation) {
        this._pending.delete(msg.id);
        clearTimeout(pending.timer);
        pending.reject(new GrokError('ACP_PROCESS_EXITED', '进程世代已切换'));
        return;
      }
      this._pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        const code = mapRpcError(msg.error);
        pending.reject(new GrokError(code, redact(msg.error.message || 'RPC error'), {
          details: { method: pending.method, rpcCode: msg.error.code },
        }));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // Request from agent → client
    if (msg.method && Object.prototype.hasOwnProperty.call(msg, 'id')) {
      this._handleIncomingRequest(msg);
      return;
    }

    // Notification
    if (msg.method) {
      this.emit('notification', msg.method, msg.params, msg);
      this.emit(msg.method, msg.params, msg);
      return;
    }
  }

  async _handleIncomingRequest(msg) {
    try {
      if (typeof this._requestHandler === 'function') {
        const result = await this._requestHandler(msg.method, msg.params, msg);
        if (result && result.__error) {
          this.respondError(msg.id, result.__error);
        } else {
          this.respond(msg.id, result === undefined ? {} : result);
        }
        return;
      }
      this.respondError(msg.id, { code: -32601, message: 'Method not found' });
    } catch (err) {
      this.respondError(msg.id, {
        code: -32000,
        message: redact(err && err.message ? err.message : 'Internal error'),
      });
    }
  }

  _failAll(err) {
    for (const [id, pending] of this._pending) {
      clearTimeout(pending.timer);
      pending.reject(err);
      this._pending.delete(id);
    }
  }

  get pendingCount() {
    return this._pending.size;
  }
}

function mapRpcError(error) {
  const msg = String((error && error.message) || '').toLowerCase();
  if (msg.includes('auth') || msg.includes('login') || msg.includes('unauthorized')) return 'AUTH_FAILED';
  if (msg.includes('session')) return 'SESSION_NOT_FOUND';
  if (msg.includes('model')) return 'MODEL_UNAVAILABLE';
  if (msg.includes('cancel')) return 'PROMPT_CANCELLED';
  if (msg.includes('timeout')) return 'PROMPT_IDLE_TIMEOUT';
  if (msg.includes('network')) return 'NETWORK_UNAVAILABLE';
  return 'ACP_PROTOCOL_ERROR';
}

module.exports = {
  JsonRpcLineTransport,
};
