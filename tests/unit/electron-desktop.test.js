const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { normalizeExport, saveExport } = require('../../src/main/desktop-files');

const root = path.resolve(__dirname, '../..');
const expected = 'file:///Tavo/index.html';
function makeWindow() {
  const mainFrame = { url: expected };
  const webContents = { mainFrame };
  return { win: { webContents, isDestroyed: () => false }, event: { sender: webContents, senderFrame: mainFrame } };
}

test('desktop renderer is inert without preload and needs neither a web host nor a browser download path', async () => {
  const read = file => fs.readFile(path.join(root, file), 'utf8');
  const html = await read('index.html');
  const inert = html.replace(/<template id="desktop(?:Workspace|Modules)">[\s\S]*?<\/template>/g, '');
  assert.doesNotMatch(inert, /<script\b|data-action=|id="appShell"/);
  assert.match(html, /<template id="desktopWorkspace">[\s\S]*id="appShell"/);
  assert.match(html, /<template id="desktopModules">[\s\S]*src="src\/renderer\/novelist\.js"/);
  const main = await read('src/main/main.js');
  assert.match(main, /loadFile\(workspace\)/);
  assert.match(main, /sandbox:\s*true/);
  assert.match(main, /contextIsolation:\s*true/);
  assert.match(main, /nodeIntegration:\s*false/);
  assert.doesNotMatch(main, /loadURL\(|createServer\(|webSecurity:\s*false/);
  const preload = await read('src/preload/preload.js');
  assert.match(preload, /process\.isMainFrame && location\.protocol === 'file:'/);
  assert.match(preload, /desktop:save-export/);
  assert.match(preload, /tavo-desktop-ready/);
  for (const file of ['app', 'novelist']) {
    const js = await read('src/renderer/' + file + '.js');
    assert.doesNotMatch(js, /\.download\s*=/);
    assert.match(js, /saveDesktopExport/);
  }
});

test('filename suggestions remain leaves with a supported document suffix and matching payload', () => {
  assert.equal(normalizeExport('南巷\\渡口:三.tavo-novel.json', '{}').filename, '渡口_三.tavo-novel.json');
  assert.equal(normalizeExport('NUL.txt', '字').filename, '_NUL.txt');
  assert.ok(normalizeExport('长'.repeat(260) + '.tavo-novel.json', '{}').filename.endsWith('.tavo-novel.json'));
  assert.throws(() => normalizeExport('试稿.zip', '字'), /格式/);
  assert.throws(() => normalizeExport('试稿.png', '字'), /PNG/);
  assert.throws(() => normalizeExport('试稿.md', new Uint8Array()), /文本/);
});

test('a different window or frame cannot initiate the save dialog, and cancel does not write', async () => {
  const { win, event } = makeWindow();
  let calls = 0;
  const dialog = { async showSaveDialog(parent, options) {
    assert.equal(parent, win);
    assert.equal(options.defaultPath, '文件.md');
    calls++;
    return { canceled: true };
  }};
  for (const source of [{ ...event, sender: {} }, { ...event, senderFrame: { url: expected } }]) {
    await assert.rejects(saveExport(source, win, expected, dialog, '文件.md', '正文'), /工作台/);
  }
  await assert.rejects(saveExport(event, win, 'file:///other.html', dialog, '文件.md', '正文'), /工作台/);
  assert.equal(calls, 0);
  assert.deepEqual(await saveExport(event, win, expected, dialog, '文件.md', '正文'), { canceled: true });
  assert.equal(calls, 1);
});

test('internal editor anchors still save; page, query and frame checks remain exact', async () => {
  const { win, event } = makeWindow();
  const open = () => saveExport(event, win, expected,
    { showSaveDialog: async () => ({ canceled: true }) }, '书稿.txt', '字');
  event.senderFrame.url = expected + '#sec-desc';
  assert.deepEqual(await open(), { canceled: true });
  for (const suffix of ['?mode=other#sec-desc', '.other#sec-desc', '/#sec-desc']) {
    event.senderFrame.url = expected + suffix;
    await assert.rejects(open(), /工作台/);
  }
});

test('native export preserves UTF-8, optional BOM and binary card bytes, and refuses mismatched destinations', async () => {
  const { win, event } = makeWindow();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tavo-native-export-'));
  const save = (leaf, data, output = leaf) => saveExport(event, win, expected,
    { showSaveDialog: async () => ({ canceled: false, filePath: path.join(dir, output) }) }, leaf, data);
  try {
    await assert.rejects(save('文件.txt', '试稿', '文件.json'), /txt/);
    assert.deepEqual(await fs.readdir(dir), []);
    for (const [leaf, data] of [['原件.tavo-novel.json', '{"标题":"渡口"}'], ['书稿.txt', '\uFEFF旧码头'],
      ['章节.md', '\uFEFF# 旧码头'], ['角色.png', Uint8Array.from([137,80,78,71,13,10,26,10,0,1,2])]]) {
      assert.deepEqual(await save(leaf, data), { canceled: false, filename: leaf });
      assert.deepEqual(await fs.readFile(path.join(dir, leaf)), Buffer.from(data));
      await fs.unlink(path.join(dir, leaf));
    }
    assert.deepEqual(await fs.readdir(dir), []);
  } finally {
    await fs.rmdir(dir);
  }
});
