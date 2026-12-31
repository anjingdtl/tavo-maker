'use strict';

// The main process owns the chosen path. The renderer can only suggest a leaf name
// and supply one of the existing Tavo export formats; never accept a renderer path.
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

const FORMATS = new Map([
  ['.json', 'JSON'], ['.txt', '文本'], ['.md', 'Markdown'], ['.png', 'PNG 角色卡']
]);

function normalizeExport(filename, contents) {
  if (typeof filename !== 'string') throw new Error('无效的导出文件名');
  const leaf = path.win32.basename(filename);
  const ext = path.extname(leaf).toLowerCase();
  if (!FORMATS.has(ext)) throw new Error('不支持的导出格式');
  const suffix = /\.tavo-novel\.json$/i.test(leaf) ? '.tavo-novel.json' : ext;
  let stem = Array.from(leaf.slice(0, -suffix.length).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_'))
    .slice(0, 100).join('').trim().replace(/[. ]+$/, '') || 'Tavo';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = '_' + stem;
  if (ext === '.png') {
    if (!(contents instanceof Uint8Array) ||
        !Buffer.from(contents.subarray(0, 8)).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
      throw new Error('无效的 PNG 角色卡');
    }
  } else if (typeof contents !== 'string') {
    throw new Error('导出内容不是文本');
  }
  return { filename: stem + suffix, ext, contents };
}

// Sidebar links only change the fragment. A query, another file/frame or window is not this workspace.
function isWorkspaceUrl(url, expectedUrl) {
  return typeof url === 'string' && !!expectedUrl && url.split('#', 1)[0] === expectedUrl;
}

function assertWorkspace(event, win, expectedUrl) {
  if (!win || win.isDestroyed() || event.sender !== win.webContents ||
      !event.senderFrame || event.senderFrame !== win.webContents.mainFrame ||
      !isWorkspaceUrl(event.senderFrame.url, expectedUrl)) {
    throw new Error('请求不来自当前工作台');
  }
}

async function saveExport(event, win, expectedUrl, dialog, filename, contents) {
  assertWorkspace(event, win, expectedUrl);
  const file = normalizeExport(filename, contents);
  const result = await dialog.showSaveDialog(win, {
    title: '另存为', defaultPath: file.filename,
    filters: [{ name: FORMATS.get(file.ext), extensions: [file.ext.slice(1)] }]
  });
  if (result.canceled || !result.filePath) return { canceled: true };
  const destination = result.filePath;
  if (!path.isAbsolute(destination) || path.extname(destination).toLowerCase() !== file.ext) {
    throw new Error('请选择 ' + file.ext + ' 文件');
  }
  // Failure must not truncate an existing project. Stage next to the chosen file.
  const tmp = path.join(path.dirname(destination), '.tavo-' + randomUUID() + '.tmp');
  const handle = await fs.open(tmp, 'wx');
  try {
    try {
      await handle.writeFile(file.contents);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmp, destination);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
  return { canceled: false, filename: path.basename(destination) };
}

module.exports = { normalizeExport, saveExport, isWorkspaceUrl, assertWorkspace };
