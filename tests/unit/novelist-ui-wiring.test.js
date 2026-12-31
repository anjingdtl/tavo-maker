const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/renderer/ui.js'), 'utf8');
const novelist = fs.readFileSync(path.join(root, 'src/renderer/novelist.js'), 'utf8');

test('note mode and context preset controls exist', () => {
  for (const id of ['nvCtxModelName', 'nvCtxModelTokens', 'nvCtxModelSource', 'nvCtxPlannedInput', 'nvCtxMode', 'nvCtxPresetGrid', 'nvCtxAdvancedPanel', 'nvNotePickerModal', 'nvNotePickerContent', 'nvStyleProfileModal', 'nvStyleProfileContent']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  for (const preset of ['auto', '200k', '512k', '1m', 'custom']) assert.match(novelist, new RegExp(`['"]${preset}['"]`));
});

test('note actions are delegated and exposed on window', () => {
  const actions = ['nv_setNoteMode', 'nv_openNotePicker', 'nv_closeNotePicker', 'nv_toggleNoteSelection', 'nv_selectAllNotes', 'nv_resetNoteSelection', 'nv_setStyleWeight', 'nv_reanalyzeNoteStyles', 'nv_openStyleProfile', 'nv_closeStyleProfile', 'nv_setRetrievalTopK', 'nv_setRetrievalFragmentChars'];
  actions.forEach(action => {
    assert.match(ui, new RegExp(`${action}:`));
    assert.match(novelist, new RegExp(`window\\.${action}\\s*=`));
  });
  assert.doesNotMatch(html, /onclick\s*=/i);
});

test('reading theme controls use the brand palette and delegated actions', () => {
  assert.match(html, /data-action="nv_typoTheme"[^>]+data-theme="light"/);
  assert.match(html, /data-action="nv_typoTheme"[^>]+data-theme="dark"/);
  assert.match(ui, /nv_typoTheme:\s*\(target\)/);
  assert.match(novelist, /const NV_READING_THEMES/);
  assert.match(novelist, /canvas:\s*'#F5F1EB'/);
  assert.match(novelist, /canvas:\s*'#173735'/);
  assert.match(novelist, /nvResolveReadingTheme/);
});
