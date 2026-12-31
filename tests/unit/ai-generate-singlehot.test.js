const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('aiGenerateAll has a single-flight guard to prevent concurrent generations', () => {
  // #noscan: the guard variable is module-scoped
  assert.match(app, /let _aiGenInFlight\s*=\s*false/);
  // guard check at the top of aiGenerateAll
  assert.match(app, /if\(_aiGenInFlight\)\{showToast\('生成进行中，请稍候'[^)]*\);return;\}/);
  assert.match(app, /_aiGenInFlight=true;/);
  // guard reset in finally block
  assert.match(app, /_aiGenInFlight=false/);
});

test('开始生成 button is disabled while a generation is in flight', () => {
  assert.match(app, /document\.getElementById\('aiGenStartBtn'\)/);
  assert.match(app, /startBtn\.disabled=true/);
  assert.match(app, /startBtn\.disabled=false/);
});

test('开始生成 button has a stable id for the guard to reference', () => {
  assert.match(html, /id="aiGenStartBtn"[^>]*data-action="aiGenerateAll"/);
});

test('closeAIGenerate also resets the in-flight guard so the modal is reusable', () => {
  // closeAIGenerate is the path taken when the user dismisses mid-flight
  const closeFn = app.match(/function closeAIGenerate\(\)\{[\s\S]*?\n\}/);
  assert.ok(closeFn, 'closeAIGenerate function must exist');
  assert.match(closeFn[0], /_aiGenInFlight=false/);
  assert.match(closeFn[0], /startBtn\.disabled=false/);
});

test('aiGenerateAll awaits the dispatched helper so the result lands before the caller continues', () => {
  // The TXT auto-trigger was previously returning the promise without await,
  // which let the modal close before applyGeneratedCard finished. Now awaits.
  assert.match(app, /return await aiGenerateTxtToCard\(desc,status\)/);
  assert.match(app, /return await aiOptimizeAllFields\(status\)/);
});
