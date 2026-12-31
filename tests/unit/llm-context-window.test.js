const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const app = fs.readFileSync(path.join(root, 'src/renderer/app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/renderer/ui.js'), 'utf8');

test('LLM config has auto/manual context-window state and conservative model mappings', () => {
  assert.match(app, /contextWindow:\{/);
  assert.match(app, /mode:'auto'/);
  assert.match(app, /manualTokens:null/);
  assert.match(app, /detectedTokens:null/);
  assert.match(app, /detectionSource:'unknown'/);
  assert.match(app, /gpt-4\\\.1/);
  assert.match(app, /deepseek-\(\?:chat\|reasoner\)/);
});

test('model detection prefers metadata, then builtin mapping, and preserves manual values', () => {
  assert.match(app, /extractContextWindowFromMetadata/);
  assert.match(app, /Provider 元数据/);
  assert.match(app, /lookupBuiltinModelContext/);
  assert.match(app, /cfg\.contextWindow\.mode === 'manual'/);
  assert.match(app, /未识别模型最大上下文/);
  assert.match(app, /detectionKey/);
});

test('AI settings UI and delegated action expose context-window controls', () => {
  for (const id of ['llmContextWindowMode', 'llmContextWindowTokens', 'llmContextWindowDetected', 'llmContextWindowSource']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /data-action="detectModelContextWindow"/);
  assert.match(ui, /detectModelContextWindow:/);
});
