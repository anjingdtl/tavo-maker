const test = require('node:test');
const assert = require('node:assert/strict');
const planner = require('../../src/renderer/novelist-context-planner.js');

const estimate = text => Math.ceil(String(text || '').length / 2);

test('context planner resolves the supported quick presets', () => {
  assert.equal(planner.resolveQuickPreset(200000), '200k');
  assert.equal(planner.resolveQuickPreset(300000), '200k');
  assert.equal(planner.resolveQuickPreset(512000), '512k');
  assert.equal(planner.resolveQuickPreset(800000), '512k');
  assert.equal(planner.resolveQuickPreset(1000000), '1m');
  assert.equal(planner.resolveQuickPreset(128000), 'custom-safe');
  assert.equal(planner.resolveQuickPreset(null), null);
});

test('context plans keep the 88 percent safety limit and exact budgets', () => {
  for (const [preset, context] of [['200k', 200000], ['512k', 512000], ['1m', 1000000]]) {
    const plan = planner.buildContextPlan({ maxContextTokens: context, preset });
    assert.equal(plan.plannedInputTokens, Math.floor(context * 0.88));
    assert.equal(Object.values(plan.budgets).reduce((sum, value) => sum + value, 0), plan.effectiveInputLimit);
    assert.ok(Object.values(plan.budgets).every(value => value >= 0));
  }
});

test('output reserve dynamically reduces the effective input limit', () => {
  const plan = planner.buildContextPlan({ maxContextTokens: 128000, preset: 'custom-safe', maxOutputTokens: 16000 });
  assert.equal(plan.effectiveInputLimit, Math.min(128000 * 0.88, 128000 - 16000 - Math.max(4096, Math.floor(128000 * 0.03))));
});

test('oversized preset reports a validation warning', () => {
  const plan = planner.buildContextPlan({ maxContextTokens: 200000, preset: '1m' });
  assert.ok(plan.warnings.includes('preset_exceeds_model_context'));
});

test('unknown model context still fails for auto without an explicit preset', () => {
  const plan = planner.buildContextPlan({ maxContextTokens: null, maxOutputTokens: 4000 });
  assert.equal(plan.valid, false);
  assert.ok(plan.errors.includes('model_context_unknown'));
  assert.equal(plan.modelContextTokens, null);
  assert.equal(plan.assumedFromPreset, false);
});

test('unknown model context can apply an explicit user-selected preset', () => {
  for (const [preset, tokens] of [['200k', 200000], ['512k', 512000], ['1m', 1000000]]) {
    const plan = planner.buildContextPlan({ maxContextTokens: null, preset, maxOutputTokens: 4000 });
    assert.equal(plan.valid, true);
    assert.equal(plan.assumedFromPreset, true);
    assert.equal(plan.modelContextTokens, tokens);
    assert.equal(plan.plannedInputTokens, Math.floor(tokens * 0.88));
    assert.ok(plan.warnings.some(item => item.includes('已按所选预设套用')));
    assert.equal(Object.values(plan.budgets).reduce((sum, value) => sum + value, 0), plan.effectiveInputLimit);
  }
});

test('text clipping stays within the requested token budget', () => {
  const clipped = planner.clipTextToTokenBudget('甲'.repeat(5000), 100, estimate);
  assert.equal(clipped.clipped, true);
  assert.ok(clipped.estimatedTokens <= 100);
  assert.ok(clipped.text.length < 5000);
});

test('hard message trimming preserves the current task', () => {
  const result = planner.trimMessagesToContextLimit({
    messages: [
      { role: 'system', kind: 'storyOverview', content: '早期概况'.repeat(500) },
      { role: 'system', kind: 'character', content: '角色设定'.repeat(500) },
      { role: 'user', kind: 'currentTask', content: '请继续写雨夜抵达钟楼。' }
    ],
    maxContextTokens: 16000,
    maxOutputTokens: 4000,
    estimateTokens: estimate
  });
  assert.equal(result.messages.at(-1).content, '请继续写雨夜抵达钟楼。');
  assert.ok(result.estimatedInputTokens <= result.limit);
});
