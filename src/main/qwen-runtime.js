'use strict';

const fs = require('node:fs');
const file = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');
const manifest = require('./qwen-runtime.json');

const relativeDir = 'qwen-runtime-' + manifest.version;
function developmentDir(root) {
  const packagedSource = path.join(root, 'resources', relativeDir);
  return fs.existsSync(packagedSource) ? packagedSource : path.join(root, 'node_modules', '.cache', relativeDir);
}

async function digest(filename, signal) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(filename), hash, { signal });
  return hash.digest('hex');
}

// A backend can load its DLLs dynamically. Check the whole shipped directory, not just the .exe.
async function checkRuntime(dir, signal) {
  const entries = await file.readdir(dir, { withFileTypes: true });
  const names = new Set(manifest.files.map(([name]) => name).concat('NOTICE.txt'));
  if ((await file.lstat(dir)).isSymbolicLink() || entries.some(entry => !entry.isFile() || !names.has(entry.name))) {
    throw new Error('运行组件目录与发行清单不符');
  }
  for (const [name, bytes, sha] of manifest.files) {
    const filename = path.join(dir, name);
    const info = await file.lstat(filename);
    if (!info.isFile() || info.nlink !== 1 || info.size !== bytes || await digest(filename, signal) !== sha) {
      throw new Error('运行组件校验未通过');
    }
  }
  return path.join(dir, 'llama-server.exe');
}

module.exports = { checkRuntime, digest, relativeDir, developmentDir, manifest };
