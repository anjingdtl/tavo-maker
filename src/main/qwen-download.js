'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { digest } = require('./qwen-runtime');

const model = Object.freeze({
  name: 'qwen2.5-0.5b-instruct-q4_k_m.gguf',
  url: 'https://modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/2e50b77b0eee3083842019e257b74854323d880a/qwen2.5-0.5b-instruct-q4_k_m.gguf',
  bytes: 491400032,
  sha: '74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db'
});

function isSource(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    /^(?:cdn-lfs-cn-\d+\.)?modelscope\.cn$/.test(u.hostname);
}

async function modelResponse(url, signal, request = fetch) {
  for (let hop = 0; hop < 4; hop++) {
    if (!isSource(url)) throw new Error('下载已停止：非预期魔搭地址');
    const response = await request(url, {
      signal, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'Accept-Encoding': 'identity' }
    });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const next = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !next) {
      throw new Error('魔搭下载失败（HTTP ' + response.status + '），请重新下载');
    }
    url = new URL(next, url).href;
  }
  throw new Error('下载重定向异常，请稍后重试');
}

async function checkFile(filename) {
  const entry = await fs.lstat(filename).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error('模型文件位置异常，未覆盖');
  return entry;
}

async function exists(filename, info = model) {
  return (await checkFile(filename))?.size === info.bytes;
}

// One model, one userData subdirectory. Neither URL nor path comes from IPC.
async function install(directory, signal, report, request = fetch, info = model) {
  await fs.mkdir(directory, { recursive: true });
  if ((await fs.lstat(directory)).isSymbolicLink()) throw new Error('模型目录异常，下载已停止');
  const target = path.join(directory, info.name);
  const temp = target + '.' + randomUUID() + '.part';
  if (await exists(target, info) && await digest(target, signal) === info.sha) return;
  signal.throwIfAborted();
  const timeout = new AbortController();
  const bounded = AbortSignal.any([signal, timeout.signal]);
  const hash = createHash('sha256');
  let total = 0, last = 0;
  const idle = setTimeout(() => timeout.abort(), 60000);
  const limit = setTimeout(() => timeout.abort(), 30 * 60 * 1000);
  const file = await fs.open(temp, 'wx').catch(error => {
    clearTimeout(idle);
    clearTimeout(limit);
    throw error;
  });
  try {
    const response = await modelResponse(info.url, bounded, request);
    const size = response.headers.get('content-length');
    if (size !== null && Number(size) !== info.bytes) {
      await response.body.cancel();
      throw new Error('文件大小不符，未安装');
    }
    const verify = new Transform({
      transform(chunk, _, next) {
        total += chunk.length;
        if (total > info.bytes) return next(new Error('下载超出预期大小，未安装'));
        hash.update(chunk);
        if (Date.now() - last >= 180 || total === info.bytes) {
          last = Date.now();
          idle.refresh();
          report(total);
        }
        next(null, chunk);
      }
    });
    await pipeline(Readable.fromWeb(response.body), verify, file.createWriteStream(), { signal: bounded });
    if (total !== info.bytes || hash.digest('hex') !== info.sha) {
      throw new Error('模型校验失败，未安装，请重新下载');
    }
    await checkFile(target);
    bounded.throwIfAborted();
    await fs.rename(temp, target);
  } catch (error) {
    await file.close().catch(() => {});
    await fs.unlink(temp).catch(() => {});
    if (timeout.signal.aborted && !signal.aborted) throw new Error('下载超时，请检查网络后重试');
    throw error;
  } finally {
    clearTimeout(idle);
    clearTimeout(limit);
  }
}

module.exports = { model, isSource, install, exists };
