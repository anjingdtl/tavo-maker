'use strict';

// No downloads during npm install, startup, or packaging. Only a maintainer supplies the pinned ZIP.
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { checkRuntime, digest, relativeDir, developmentDir, manifest } = require('../src/main/qwen-runtime');
const root = path.resolve(__dirname, '..');
const dir = developmentDir(root);
const notice = path.join(root, 'src/main/qwen-licenses.txt');

async function prepare(archive) {
  if (process.platform !== 'win32' || !archive) throw new Error('请指定 ' + manifest.archive + ' 的本机路径');
  const parent = path.dirname(dir);
  await fs.mkdir(parent, { recursive: true });
  const stage = await fs.mkdtemp(path.join(parent, 'qwen-prepare-'));
  // Copy then verify exactly the snapshot passed to tar; no user-provided archive paths become switches.
  const zip = path.join(stage, 'verified.zip'), payload = path.join(stage, 'payload');
  try {
    await fs.copyFile(path.resolve(archive), zip, fs.constants.COPYFILE_EXCL);
    if (await digest(zip) !== manifest.archiveSHA256) throw new Error('运行包 SHA-256 不符，未展开');
    await fs.mkdir(payload);
    await promisify(execFile)(path.join(process.env.SystemRoot, 'System32', 'tar.exe'),
      ['-xf', zip, '-C', payload, ...manifest.files.map(([name]) => name)], { windowsHide: true });
    await fs.copyFile(notice, path.join(payload, 'NOTICE.txt'));
    await checkRuntime(payload);
    await fs.rename(payload, dir);
    console.log('Qwen CPU 运行组件已校验：' + manifest.version);
  } finally {
    await fs.unlink(zip).catch(() => {});
    await fs.rmdir(stage).catch(() => {}); // keep a partially extracted tree for investigation
  }
}

async function afterPack({ appOutDir, electronPlatformName }) {
  if (electronPlatformName !== 'win32') return;
  try { await checkRuntime(dir); }
  catch { throw new Error('内置模型运行包缺失或未通过校验。先执行 node scripts/bundle-qwen.cjs ' + manifest.archive); }
  const output = path.join(appOutDir, 'resources', relativeDir);
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.mkdir(output);
  for (const [name] of manifest.files) await fs.copyFile(path.join(dir, name), path.join(output, name), fs.constants.COPYFILE_EXCL);
  await fs.copyFile(notice, path.join(output, 'NOTICE.txt'), fs.constants.COPYFILE_EXCL);
  await checkRuntime(output);
}

async function prepareSource(staging) {
  const output = path.resolve(staging);
  const parent = path.resolve(root, '..', 'TavoMaker-Release');
  const relative = path.relative(parent, output);
  if (!/^(?:build_\d+_\d+[\\/])?TavoMaker$/.test(relative) || await fs.realpath(output) !== output) {
    throw new Error('无法确认源码分发目录');
  }
  await afterPack({ appOutDir: output, electronPlatformName: 'win32' });
  await fs.mkdir(path.join(output, 'scripts'));
  await fs.copyFile(__filename, path.join(output, 'scripts', path.basename(__filename)), fs.constants.COPYFILE_EXCL);
}

module.exports = afterPack;
if (require.main === module) {
  const action = process.argv[2] === '--source-release' ? prepareSource(process.argv[3]) : prepare(process.argv[2]);
  action.catch(error => { console.error(error.message); process.exitCode = 1; });
}
