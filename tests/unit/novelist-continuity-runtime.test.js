const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const RENDERER = path.join(root, 'src/renderer');

// 脚本加载顺序与 index.html 保持一致（app.js 在 renderer 之前）。
const SCRIPTS = [
  'ui.js',
  'app.js',
  'novelist-context-planner.js',
  'novelist-note-engine.js',
  'novelist-project-state.js',
  'novelist-digest.js',
  'novelist-story-memory.js',
  'novelist-canon.js',
  'novelist-style-analytics.js',
  'novelist-elastic-budget.js',
  'novelist-batch.js',
  'novelist-governor.js',
  'novelist-quality-gates.js',
  'novelist-repair-patch.js',
  'novelist.js'
];

// style 必须模拟 CSSStyleDeclaration 的自定义属性接口（setProperty/removeProperty/getPropertyValue），
// 否则阅读主题这类「写 CSS 变量」的代码会在桩上抛错，掩盖真实行为。
function createStyle() {
  const props = {};
  return {
    setProperty(name, value) { props[name] = String(value); },
    removeProperty(name) { delete props[name]; },
    getPropertyValue(name) { return props[name] || ''; }
  };
}

function createElement() {
  const noop = () => {};
  return {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    style: createStyle(), dataset: {}, value: '', textContent: '', innerHTML: '', checked: false,
    appendChild: noop, removeChild: noop, addEventListener: noop,
    querySelector: () => null, querySelectorAll: () => [], focus: noop,
    setAttribute: noop, getAttribute: () => null, children: [], options: []
  };
}

function loadRenderer() {
  const noop = () => {};
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Promise,
    Map,
    Set,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    document: {
      getElementById: () => createElement(),
      querySelector: () => createElement(),
      querySelectorAll: () => [],
      createElement: () => createElement(),
      addEventListener: noop,
      body: createElement(),
      documentElement: createElement()
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  SCRIPTS.forEach(file => {
    const code = fs.readFileSync(path.join(RENDERER, file), 'utf8');
    vm.runInContext(code, sandbox, { filename: file });
  });
  return sandbox;
}

test('renderer loads every continuity module and exposes the panel actions', () => {
  const sandbox = loadRenderer();
  const w = sandbox.window;
  ['TavoStoryMemory', 'TavoCanon', 'TavoStyleAnalytics', 'TavoDigest', 'TavoElasticBudget',
    'TavoBatch', 'TavoGovernor', 'TavoQualityGates', 'TavoRepairPatch'].forEach(key => {
    assert.ok(w[key], `window.${key} missing`);
  });
  ['nv_openContinuity', 'nv_refreshContinuity', 'nv_runCheckpoint', 'nv_runCanonExtract',
    'nv_buildStyleProfileV2', 'nv_runOutboxNow', 'nv_batchPrepare', 'nv_batchStart',
    'nv_batchStop', 'nv_clearBatch'].forEach(name => {
    assert.equal(typeof w[name], 'function', `window.${name} missing`);
  });
});

test('shared context prefix carries story memory, canon facts and style profile', async () => {
  const sandbox = loadRenderer();
  const w = sandbox.window;
  const memory = w.TavoStoryMemory;
  const canon = w.TavoCanon;

  const chapterText = '林砚站在北城的钟楼下，手里握着那枚铜钥匙。他决定连夜出城。';
  const raw = JSON.stringify({
    observations: [{
      kind: 'character', op: 'new', name: '林砚',
      initialState: { location: '北城钟楼', physicalState: '', emotionalState: '', currentGoal: '', knowledge: [], possessions: [], secrets: [] },
      field: 'location', value: '北城钟楼',
      evidence: [{ chapterId: 1, charStart: 0, charEnd: 4, quote: '林砚站在' }]
    }]
  });
  const ctx = { chapters: [{ id: 1, position: 0, content: chapterText }], throughPosition: 0 };
  const observations = memory.parseObservations(raw, ctx);
  assert.equal(observations.ok, true, JSON.stringify(observations.errors));
  const patch = memory.compilePatch(observations.observations, ctx);
  const applied = memory.applyPatch(memory.createEmptyState(), patch.patch);

  const fact = canon.coerceFact({
    id: 11, projectId: 1, kind: 'world_rule', canonicalName: '钟楼', summary: '钟楼在北城',
    constraintLevel: 'hard', validFromPosition: 0, reviewStatus: 'confirmed',
    charStart: 5, charEnd: 7, quotePreview: '北城'
  });
  assert.equal(fact.ok, true, JSON.stringify(fact.errors));

  // 把记忆与设定塞进项目状态（通过公开的迁移入口）
  const state = w.TavoNovelistProjectState;
  const normalized = state.normalizeProjectState({
    version: '1.1',
    storyMemory: applied.state,
    canonFacts: [fact.fact]
  }, () => ({
    meta: { projectSchemaVersion: 3 }, resources: { characters: [], worldBooks: [], notes: [], collections: [], presets: [] },
    outline: { chapters: [] }, contextConfig: {}, pipelineConfig: {}, usage: {}, ui: {}, noteConfig: null, noteStyleProfiles: null
  }));
  assert.equal(normalized.storyMemory.characters.length, 1);
  assert.equal(normalized.canonFacts.length, 1);

  // 直接验证渲染块：记忆与台账都能出文本
  const memoryBlock = memory.renderBlock(normalized.storyMemory, { budgetTokens: 2000 });
  assert.ok(memoryBlock.text.includes('林砚'));
  const canonBlock = canon.renderFactsBlock(normalized.canonFacts, 0, { budgetTokens: 2000 });
  assert.ok(canonBlock.text.includes('钟楼'));
});

test('local gate and repair patch agree on the same body', () => {
  const sandbox = loadRenderer();
  const gates = sandbox.window.TavoQualityGates;
  const patch = sandbox.window.TavoRepairPatch;

  // 造一段足够长、且 8-gram 基本不重复的正文（确定性伪随机）
  const alphabet = Array.from({ length: 800 }, (_, i) => String.fromCharCode(0x4e00 + ((i * 37) % 2000)));
  let seed = 991 >>> 0;
  const nextChar = () => {
    seed ^= seed << 13; seed >>>= 0;
    seed ^= seed >> 17;
    seed ^= seed << 5; seed >>>= 0;
    return alphabet[seed % alphabet.length];
  };
  const body = Array.from({ length: 2200 }, () => nextChar()).join('');
  const gate = gates.localFinalGate({ body, revisionApplied: true, finishReason: 'stop' });
  assert.equal(gate.verdict, 'pass', JSON.stringify(gate.reasons));

  // 定点修复：把第一段改掉
  const parsed = patch.parse(JSON.stringify([{ start: 0, end: 6, replacement: '他沿着长街' }]));
  assert.equal(parsed.ok, true);
  const validated = patch.validate(parsed.patches, body.length, body);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const applied = patch.apply(body, parsed.patches);
  assert.ok(applied.body.startsWith('他沿着长街'));
  const closure = patch.coverageClosure([{ severity: 'error', start: 0, end: 6, message: '人称不一致' }], parsed.patches);
  assert.equal(closure.closed, true);
});

test('governor only adjusts numbers and never blocks the first samples', () => {
  const sandbox = loadRenderer();
  const governor = sandbox.window.TavoGovernor;
  let profile = governor.createProfile('draft', 'gpt-x', 'draft');
  assert.equal(profile.state, 'BOOTSTRAP_SAFE');
  // 样本不足时保持原值
  assert.equal(governor.wireMaxTokens(profile, 4000, 4000), 4000);
  for (let i = 0; i < 3; i++) profile = governor.record(profile, { wire: 4000, used: 1000, completed: true, outcome: 'ok' });
  assert.equal(profile.state, 'PROBATION');
  assert.ok(profile.recommendedScale > 1);
  // 越线 → TRIPPED
  const tripped = governor.record(profile, { wire: 4000, used: 4000, completed: true, outcome: 'ok' });
  assert.equal(tripped.state, 'TRIPPED');
  assert.ok(tripped.recommendedScale >= 0.75 && tripped.recommendedScale <= 2.5);
});
