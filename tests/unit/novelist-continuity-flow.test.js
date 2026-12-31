const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const RENDERER = path.join(root, 'src/renderer');

const SCRIPTS = [
  'ui.js', 'app.js',
  'novelist-context-planner.js', 'novelist-note-engine.js', 'novelist-project-state.js',
  'novelist-digest.js', 'novelist-story-memory.js', 'novelist-canon.js',
  'novelist-style-analytics.js', 'novelist-elastic-budget.js', 'novelist-batch.js',
  'novelist-governor.js', 'novelist-quality-gates.js', 'novelist-repair-patch.js',
  'novelist.js'
];

// 记录 DOM 写入的最小桩：能断言「面板里写了什么」。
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

function createElement(store) {
  const noop = () => {};
  const el = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    style: createStyle(), dataset: {}, value: '', textContent: '', innerHTML: '', checked: false,
    appendChild: noop, removeChild: noop, addEventListener: noop,
    querySelector: () => null, querySelectorAll: () => [], focus: noop,
    setAttribute: noop, getAttribute: () => null, children: [], options: []
  };
  if (store) {
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._html || ''; },
      set(value) { el._html = String(value); if (store) store.push(el._html); }
    });
  }
  return el;
}

function loadRenderer(elements, presetStorage) {
  const noop = () => {};
  const writes = [];
  const sandbox = {
    console, setTimeout, clearTimeout, Date, Math, JSON, Promise, Map, Set,
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }),
    localStorage: {
      store: presetStorage ? { ...presetStorage } : {},
      getItem(key) { return Object.prototype.hasOwnProperty.call(this.store, key) ? this.store[key] : null; },
      setItem(key, value) { this.store[key] = String(value); },
      removeItem(key) { delete this.store[key]; }
    },
    document: {
      getElementById: (id) => {
        if (!elements) return createElement();
        if (!elements[id]) elements[id] = createElement(writes);
        return elements[id];
      },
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
    vm.runInContext(fs.readFileSync(path.join(RENDERER, file), 'utf8'), sandbox, { filename: file });
  });
  return { sandbox, writes };
}

// —— 一条完整的章节正文，供状态提取 / 设定提取复用 ——
const CHAPTER_TEXT = '第一章\n\n林砚站在北城的钟楼下，抬头望着漆黑的夜。\n'
  + '“你迟到了。”他说。\n'
  + '她没有回答，只是把手里的铜钥匙攥得更紧。\n'
  + '林砚想起白天父亲说过的话，心里一阵发紧。\n'
  + '“走吧。”他说，然后转身走进了雨里。\n';

test('the renderer accepts a migrated project and keeps continuity blocks readable', async () => {
  const elements = {};
  const { sandbox } = loadRenderer(elements);
  const w = sandbox.window;

  // 模拟「载入一个 v1.1 老项目」
  const legacy = {
    version: '1.1',
    meta: { projectName: '旧项目', projectSchemaVersion: 2 },
    resources: { characters: [], worldBooks: [], notes: [], collections: [], presets: [] },
    outline: { chapters: [], plotlines: [], longMemories: [] },
    contextConfig: { resourceBudgets: { characters: 50000 } },
    pipelineConfig: {}, usage: {}, ui: {}, noteConfig: null, noteStyleProfiles: null
  };
  const normalized = w.TavoNovelistProjectState.normalizeProjectState(legacy, () => ({
    meta: { projectSchemaVersion: 3 }, resources: {}, outline: {}, contextConfig: {},
    pipelineConfig: {}, usage: {}, ui: {}, noteConfig: null, noteStyleProfiles: null
  }));
  assert.equal(normalized.meta.projectSchemaVersion, 3);
  // 老字符预算仍然可读，但没被静默当成 Token 预算
  assert.equal(normalized.contextConfig.resourceBudgets.characters, 50000);
  assert.equal(normalized.contextConfig.tokenBudgets, null);
  // 连续性块有安全的默认值（跨 vm 域比较用长度/取值，不比原型）
  assert.equal(normalized.storyMemory.metadata.status, 'empty');
  assert.equal(normalized.canonFacts.length, 0);
  assert.equal(normalized.styleProfileV2, null);
  assert.equal(normalized.batchState.mode, 'idle');
  assert.equal(normalized.postWritingOutbox.length, 0);
  assert.equal(Object.keys(normalized.governorProfiles).length, 0);
});

test('continuity center renders the current state without unescaped content', () => {
  // 预置一个带脚本标签的项目：IIFE 初始化时会从 localStorage 载入
  const preset = {
    'tavo-novelist-project': JSON.stringify({
      version: '1.2',
      meta: { projectName: '注入测试', projectSchemaVersion: 3 },
      resources: { characters: [], worldBooks: [], notes: [], collections: [], presets: [] },
      outline: { chapters: [], plotlines: [], longMemories: [] },
      storyMemory: {
        characters: [{ canonicalName: '<img src=x onerror=alert(1)>', currentState: { location: '<b>x</b>' } }],
        mainline: { currentArc: '<script>bad()</script>' }
      },
      canonFacts: [{
        id: 1, projectId: 1, kind: 'world_rule', canonicalName: '<i>规则</i>', summary: '<u>摘要</u>',
        constraintLevel: 'hard', validFromPosition: 0, reviewStatus: 'confirmed',
        charStart: 0, charEnd: 4, quotePreview: '北城'
      }]
    })
  };
  const { sandbox, writes } = loadRenderer({}, preset);
  const w = sandbox.window;

  // 小说家模块是懒初始化的：切到标签时 app.js 才会调 nvInit（这里显式触发）
  w.nvInit();
  w.nv_openContinuity();
  const html = writes.join('\n');
  assert.ok(html.length > 0, 'continuity center should render something');
  // 面板必须真的画出了记忆与台账内容（转义后的形态）
  assert.ok(/&lt;img src=x/.test(html), 'malicious character name should appear escaped');
  assert.ok(/&lt;i&gt;规则&lt;\/i&gt;/.test(html), 'malicious canon name should appear escaped');
  // 但绝不能出现未转义的可执行标记
  assert.ok(!/<img src=x/.test(html), 'user content must be escaped');
  assert.ok(!/<script>bad/.test(html), 'user content must be escaped');
  assert.ok(!/<i>规则<\/i>/.test(html), 'user content must be escaped');
});

test('the batch state gate refuses to open the next chapter while the outbox is dirty', () => {
  const { sandbox } = loadRenderer({});
  const w = sandbox.window;
  const tool = w.TavoBatch;
  assert.ok(tool);

  // 直接验证模块契约：outbox 未清空 → stateProposalDone 为 false → 门不过 → 下一章零调用
  const anchor = tool.captureAnchor({
    chapters: [{ id: 'ch1', body: '第一章内容。', finalized: true }],
    canonSnapshotId: 'local-snapshot', canonRevision: 0
  });
  assert.equal(anchor.ok, true);

  const dirtyView = {
    anchor: { ok: true, ...anchor },
    chapterFinalized: true,
    stateProposalDone: false,   // outbox 里还有状态提取任务
    rebuildTaskDone: true,
    memoryOutboxDone: false,
    openFailures: 0,
    sourceHash: anchor.sourceHash,
    canonSnapshotId: anchor.canonSnapshotId,
    canonRevision: anchor.canonRevision,
    bodyHash: 'h', finalHash: 'h'
  };
  const gate = tool.stateGate(dirtyView);
  assert.equal(gate.pass, false);
  const action = tool.determineNextBatchAction({
    taskStatus: 'running', plannedChapters: 2, completedChapters: 0, prevGate: gate
  }, { ok: true, ...anchor });
  assert.equal(action.action, 'wait_gate');
  assert.equal(action.llmCalls, 0);
});

test('the repair loop never lets an uncovered severe issue reach the final body', () => {
  const { sandbox } = loadRenderer({});
  const patch = sandbox.window.TavoRepairPatch;
  const gates = sandbox.window.TavoQualityGates;

  // 一个严重问题，模型给的 patch 根本没覆盖到它
  const issues = [{ severity: 'error', start: 100, end: 120, message: '人称不一致' }];
  const patches = [{ start: 0, end: 10, replacement: '无关的修改' }];
  const closure = patch.coverageClosure(issues, patches);
  assert.equal(closure.closed, false);
  assert.equal(closure.uncovered.length, 1);

  // 覆盖后才闭环
  const covering = [{ start: 100, end: 120, replacement: '正确的修改' }];
  assert.equal(patch.coverageClosure(issues, covering).closed, true);

  // 门对截断的正文是硬拦，篇幅问题只是提示
  const body = '短';
  assert.equal(gates.localFinalGate({ body, revisionApplied: true, finishReason: 'stop' }).verdict, 'hard_block');
  assert.equal(gates.localFinalGate({ body, revisionApplied: true, finishReason: 'length' }).verdict, 'hard_block');
});

test('a project export round-trips through the envelope without losing continuity blocks', () => {
  const { sandbox } = loadRenderer({});
  const state = sandbox.window.TavoNovelistProjectState;
  const payload = {
    meta: { projectName: '测试', projectSchemaVersion: 3 },
    resources: { characters: [], worldBooks: [], notes: [], collections: [], presets: [] },
    outline: { chapters: [] },
    storyMemory: { characters: [{ canonicalName: '林砚' }], metadata: { status: 'clean' } },
    canonFacts: [{ id: 1, projectId: 1, kind: 'character', canonicalName: '林砚', summary: '主角', reviewStatus: 'confirmed', constraintLevel: 'hard', validFromPosition: 0 }],
    batchState: { mode: 'planned', plan: [{ index: 1, targetChapterId: 'ch2' }] },
    postWritingOutbox: [{ id: 'o1', kind: 'checkpoint', status: 'pending' }],
    governorProfiles: {}
  };
  const envelope = state.buildProjectEnvelope(payload);
  assert.equal(envelope.spec, 'tavo-novelist-v1');
  assert.equal(envelope.version, '1.2');

  const reloaded = state.normalizeProjectState(envelope, () => ({
    meta: { projectSchemaVersion: 3 }, resources: {}, outline: {}, contextConfig: {},
    pipelineConfig: {}, usage: {}, ui: {}, noteConfig: null, noteStyleProfiles: null
  }));
  assert.equal(reloaded.storyMemory.characters[0].canonicalName, '林砚');
  assert.equal(reloaded.storyMemory.metadata.status, 'clean');
  assert.equal(reloaded.canonFacts[0].canonicalName, '林砚');
  assert.equal(reloaded.batchState.plan[0].targetChapterId, 'ch2');
  assert.equal(reloaded.postWritingOutbox[0].kind, 'checkpoint');
});

// Exercise the public renderer entry points with the real OpenAI wire parser.
// No model credentials, network or private project data are used.
const BODY = '林砚' + Array.from({ length: 1140 }, (_, n) => String.fromCharCode(0x5200 + n)).join('') + '。';
const planned = n => ({ id: 'ch' + n, title: '章' + n, content: '', status: 'planned' });
const finalized = (n, content = BODY) => ({ ...planned(n), status: 'final', content });
function runtime(options = {}) {
  const elements = {}, calls = [], notices = [];
  const project = {
    version: '1.2', meta: { projectName: '演练', mode: options.mode || 'outline', projectSchemaVersion: 3 },
    outline: { activeChapterId: 'ch1', chapters: [planned(1), planned(2), planned(3)], plotlines: [], longMemories: [] },
    longMemoryConfig: { autoGenerate: false }, pipelineConfig: { mode: 'full', repairMaxRounds: 1 },
    ...options.project
  };
  if (options.chapters) project.outline.chapters = options.chapters;
  const { sandbox: w, writes } = loadRenderer(elements, {
    'tavo-novelist-project': JSON.stringify(project),
    'tavo-llm-config': JSON.stringify({ provider: 'openai', url: 'http://127.0.0.1/v1', apiKey: 'unit-fixture', model: 'local-fixture' })
  });
  w.TextDecoder = TextDecoder;
  w.showToast = msg => notices.push(msg);
  w.setTimeout = (fn, ms) => { if (ms === 2000) fn(); return 1; };
  w.fetch = async (_, request) => {
    const body = JSON.parse(request.body);
    const systems = body.messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    const stage = /故事状态观察员/.test(systems) ? 'state'
      : /设定事实提取员/.test(systems) ? 'canon' : /replacement/.test(systems) ? 'repair'
      : /终审校对员/.test(systems) ? 'proof' : /事实核查员/.test(systems) ? 'fact'
      : /小说审阅编辑/.test(systems) ? 'review' : 'draft';
    calls.push({ stage, body });
    const fallback = { draft: BODY, review: '{"issues":[]}', fact: '{"errors":[]}', proof: BODY,
      state: '{"observations":[]}', canon: '{"facts":[]}', repair: '{"patches":[]}' };
    const content = (await options.answer?.(stage, body, calls)) ?? fallback[stage];
    const finish_reason = stage === 'proof' && options.truncated ? 'length' : 'stop';
    if (body.stream) {
      // Separate finish chunk, CRLF, optional space after data:, and no LF at EOF.
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] })
        + '\r\n\r\ndata:' + JSON.stringify({ choices: [{ delta: {}, finish_reason }] }));
    }
    return Response.json({ choices: [{ message: { content }, finish_reason }] });
  };
  w.nvInit();
  const read = () => JSON.parse(w.localStorage.getItem('tavo-novelist-project'));
  return { w, calls, read, elements, notices, writes };
}

for (const mode of ['outline', 'freeform']) {
  test(mode + ' never accepts a streamed length stop; draft remains available', async () => {
    const { w, calls, read, elements, notices } = runtime({ mode, truncated: true });
    await (mode === 'outline' ? w.nv_pipeline() : w.nv_freeformPipeline());
    await w.nv_pipelineAccept();
    assert.deepEqual(calls.map(c => c.stage), ['draft', 'review', 'fact', 'proof'], notices.join('; '));
    assert.equal(read().usage.pipelineTasks[0].status, 'failed');
    assert.match(read().usage.pipelineTasks[0].error, /截断|length/);
    assert.equal(read().outline.chapters[0].content, '');
    assert.equal(read().freeform.segments.length, 0);
    assert.equal(elements.nvPipelineDraft.textContent, BODY);
  });
}

test('free continuation alone may accept a short result, not blank or leaking prose', async () => {
  for (const [mode, content, accepted] of [
    ['freeform', '她看向窗外。', true], ['freeform', '', false], ['freeform', '【人设】林砚', false],
    ['outline', '她看向窗外。', false]
  ]) {
    const { w, read, notices } = runtime({ mode, answer: stage => stage === 'proof' ? content : null });
    await (mode === 'outline' ? w.nv_pipeline() : w.nv_freeformPipeline());
    await w.nv_pipelineAccept();
    assert.equal(read().freeform.segments.length, accepted ? 1 : 0, notices.join('; '));
    assert.equal(read().outline.chapters[0].content, '');
    if (!accepted) assert.equal(read().usage.pipelineTasks[0].status, 'failed');
  }
});

test('a failed or noop repair cannot stand in for the severe issue, even if it returns different issues', async () => {
  for (const patches of [[], [{ start: 0, end: 2, replacement: '林砚' }], [{ start: 8, end: 12, replacement: '远处' }]]) {
    const { w, calls, read, notices } = runtime({ answer: stage => stage === 'fact'
      ? JSON.stringify({ errors: [{ severity: 'error', message: '姓名错', start: 0, end: 2, quote: '林砚' }] })
      : stage === 'repair' ? JSON.stringify({ issues: [], patches }) : null });
    await w.nv_pipeline();
    await w.nv_pipelineAccept();
    assert.equal(read().outline.chapters[0].content, '', notices.join('; '));
    assert.equal(read().usage.pipelineTasks[0].status, 'failed');
    assert.equal(calls.filter(c => c.stage === 'repair').length, 1);
  }
});

test('a real located repair passes only after re-gating, then runs FIFO state and bounded canon work', async () => {
  const { w, calls, read, notices } = runtime({ answer: stage => stage === 'review'
    ? JSON.stringify({ issues: [{ severity: 'blocking', message: '改名', start: 0, end: 2, quote: '林砚' }] })
    : stage === 'repair' ? JSON.stringify({ patches: [{ start: 0, end: 2, replacement: '江禾' }] }) : null });
  await w.nv_pipeline();
  await w.nv_pipelineAccept();
  await w.nv_runOutboxNow();
  const accepted = read().outline.chapters[0];
  assert.equal(accepted.content.slice(0, 2), '江禾', notices.join('; '));
  assert.equal(accepted.status, 'final');
  assert.ok(accepted.finalHash);
  assert.deepEqual(calls.map(c => c.stage), ['draft', 'review', 'fact', 'proof', 'repair', 'state', 'canon', 'canon', 'canon']);
  assert.equal(read().canonMeta.revision, 0);
  assert.ok(read().postWritingOutbox.every(t => t.status === 'done'));
});

test('batch requires a real final anchor and never dispatches work from a blocked or drifted plan', async () => {
  const draft = runtime({ chapters: [{ ...finalized(1), status: 'draft' }, planned(2)] });
  assert.equal(draft.w.nv_batchPrepare(3), null);
  const first = runtime({ chapters: [finalized(1), planned(2)] });
  first.w.nv_batchPrepare(3);
  const saved = first.read();
  assert.equal(saved.batchState.plan.length, 1);
  for (const mutate of [
    p => { p.outline.chapters[0].content += '有变'; }, p => { p.outline.chapters[0].status = 'draft'; },
    p => { p.outline.chapters[1].content = '人写的'; }, p => { p.outline.chapters.splice(1, 1); },
    p => { p.postWritingOutbox = [{ id: 'queued', kind: 'canonExtract', status: 'pending', position: 0, payload: { chapterId: 'ch1' } }]; },
    p => { p.canonMeta.revision++; }
  ]) {
    const p = structuredClone(saved);
    mutate(p);
    const { w, calls, read } = runtime({ project: p });
    await w.nv_batchStart();
    assert.equal(calls.length, 0, String(mutate));
    assert.equal(read().batchState.mode, 'blocked', String(mutate));
    assert.deepEqual(read().batchState.anchor.finalizedIds, ['ch1']);
    assert.equal(read().outline.chapters[1]?.content, p.outline.chapters[1]?.content);
  }
});

test('batch never writes a truncated nonstream proof or starts a next chapter after it', async () => {
  const { w, calls, read, notices } = runtime({ chapters: [finalized(1), planned(2), planned(3)], truncated: true });
  w.nv_batchPrepare(2);
  await w.nv_batchStart();
  assert.deepEqual(calls.map(c => c.stage), ['draft', 'review', 'fact', 'proof'], notices.join('; '));
  assert.equal(read().batchState.mode, 'blocked');
  assert.equal(read().outline.chapters[1].content, '');
  assert.equal(read().outline.chapters[2].content, '');
});

function storyAnswer(stage, body) {
  const text = body.messages.at(-1).content;
  const chapterId = Number(/第 (\d+) 章/.exec(text)?.[1]) || 1;
  if (stage === 'state') return JSON.stringify({ observations: [
    { kind: 'character', op: 'new', name: '林砚', initialState: { location: '港口' },
      evidence: [{ chapterId, charStart: 0, charEnd: 2, quote: '林砚' }] }
  ] });
  if (stage === 'canon') {
    const kinds = ['character', 'world_rule', 'relationship', 'plot_thread', 'experience'];
    const facts = kinds.map((kind, i) => ({ kind, canonicalName: '项' + i, summary: '林砚', constraintLevel: 'hard',
      quotePreview: '林砚', charStart: 0, charEnd: 2 }));
    return JSON.stringify({ facts: chapterId > 1 ? [] : text.includes('本轮重点补扫') ? facts.slice(3) : facts.slice(0, 3) });
  }
}

test('accepted chapter, partial canon rescan, checkpoint, style and restored plan drive two real renderer iterations', async () => {
  const first = runtime({ answer: storyAnswer });
  await first.w.nv_pipeline();
  first.w.nv_pipelineAccept();
  await first.w.nv_runOutboxNow();
  await first.w.nv_runCheckpoint();
  await first.w.nv_buildStyleProfileV2();
  first.w.nv_batchPrepare(2);
  const saved = first.read();
  assert.equal(saved.canonFacts.length, 5);
  assert.equal(saved.canonMeta.revision, 0);
  assert.equal(saved.storyMemory.metadata.status, 'clean');
  assert.equal(saved.styleProfileV2.coverage.sourceChapterCount, 1);
  assert.equal(first.calls.filter(x => x.stage === 'canon').length, 2);
  assert.match(first.elements.nvContinuityMemory.innerHTML, /覆盖到第 1 章/);
  const { w, calls, read, notices } = runtime({ project: saved, answer: storyAnswer });
  w.nv_openContinuity();
  assert.equal(w.document.getElementById('nvBatchCount').value, '2');
  assert.match(w.document.getElementById('nvContinuityStyle').innerHTML, /采样 1 章 \/ \d+ 段/);
  await w.nv_batchStart();
  const result = read();
  assert.equal(result.batchState.mode, 'finished', notices.join('; ') + ' ' + result.batchState.error);
  assert.deepEqual(result.outline.chapters.map(c => c.status), ['final', 'final', 'final']);
  assert.deepEqual(calls.map(c => c.stage), [...Array(2)].flatMap(() => ['draft', 'review', 'fact', 'proof', 'state', 'canon']));
  const lines = calls.filter(c => c.stage === 'draft').map(c => c.body.messages.map(m => m.content).join('\n'));
  for (const text of lines) for (const tag of ['【故事记忆】', '【设定事实】', '【风格画像】']) assert.ok(text.includes(tag), tag);
  assert.equal(result.canonMeta.revision, 0);
  assert.equal(result.canonMeta.analyzedChapterCount, 3);
  assert.equal(result.storyMemory.throughPosition, 2);
  assert.equal(result.storyMemory.metadata.status, 'clean');
  assert.equal(result.storyMemory.characters.length, 1);
  assert.ok(result.postWritingOutbox.every(x => x.status === 'done'));
  assert.equal(result.postWritingOutbox.at(-1).kind, 'checkpoint');
  const reloaded = runtime({ project: result });
  reloaded.w.nv_openContinuity();
  assert.match(reloaded.elements.nvContinuityMemory.innerHTML, /覆盖到第 3 章/);
  await reloaded.w.nv_batchStart();
  assert.equal(reloaded.calls.length, 0);
});

test('all state blockers cut off dispatch, including incomplete imported anchors and stale final hashes', async () => {
  const first = runtime({ chapters: [finalized(1), planned(2), planned(3)] });
  first.w.nv_batchPrepare(2);
  const queued = (kind, status) => ({ id: 'q', kind, status, targetPosition: 0, payload: { chapterId: 'ch1' } });
  for (const change of [
    p => { p.outline.chapters[0].status = 'revised'; },
    p => { p.postWritingOutbox = [queued('stateExtraction', 'pending')]; },
    p => { p.postWritingOutbox = [queued('checkpoint', 'pending')]; },
    p => { p.postWritingOutbox = [queued('canonExtract', 'pending')]; },
    p => { p.postWritingOutbox = [queued('canonExtract', 'failed')]; },
    p => { p.batchState.anchor.sourceHash = 'other'; },
    p => { p.canonMeta.snapshotId = 'other'; },
    p => { p.outline.chapters[0].finalHash = 'other'; },
    p => { delete p.batchState.anchor.finalizedHashes; }
  ]) {
    const p = first.read();
    change(p);
    const { w, calls, read } = runtime({ project: p });
    await w.nv_batchStart();
    assert.equal(calls.length, 0, String(change));
    assert.equal(read().batchState.mode, 'blocked', String(change));
    assert.equal(read().outline.chapters[1].content, '');
  }
});

test('failed outbox persists the accepted chapter; explicit retry resumes without rewriting or skipping it', async () => {
  const first = runtime({ chapters: [finalized(1), planned(2), planned(3)], answer: s => s === 'state' ? '无效观察' : null });
  first.w.nv_batchPrepare(2);
  await first.w.nv_batchStart();
  const blocked = first.read();
  assert.equal(blocked.outline.chapters[1].status, 'final');
  assert.equal(blocked.outline.chapters[2].content, '');
  assert.equal(blocked.batchState.mode, 'blocked');
  assert.equal(blocked.postWritingOutbox[0].status, 'failed');
  const resumed = runtime({ project: blocked });
  await resumed.w.nv_batchStart();
  assert.equal(resumed.calls.length, 0);
  await resumed.w.nv_runOutboxNow();
  assert.equal(resumed.calls[0].stage, 'state');
  assert.equal(resumed.calls.filter(x => x.stage === 'draft').length, 0);
  await resumed.w.nv_batchStart();
  assert.equal(resumed.read().batchState.mode, 'finished', resumed.read().batchState.error);
  assert.equal(resumed.calls.filter(x => x.stage === 'draft').length, 1);
});

test('advanced controls refresh on first click; explicit zero and elastic survive save and reopen', () => {
  const { w, elements, read } = runtime();
  w.nv_openContextConfig();
  const toggles = [];
  elements.nvCtxAdvancedPanel.classList.toggle = (kind, v) => toggles.push([kind, v]);
  elements.nvCtxPipeModeSimple.value = 'review';
  w.nv_setQuickPreset('200k');
  w.nv_setQuickPreset('custom');
  assert.deepEqual(toggles.at(-1), ['hidden', false]);
  assert.equal(elements.nvCtxPipeMode.value, 'review');
  elements.nvCtxElasticAllocation.checked = true;
  elements.nvCtxCanonFactsBudget.value = '0';
  w.nv_saveContextConfig();
  assert.equal(read().contextConfig.tokenBudgets.canonFacts, 0);
  const reopened = runtime({ project: read() });
  reopened.w.nv_openContextConfig();
  assert.equal(reopened.elements.nvCtxElasticAllocation.checked, true);
  assert.equal(Number(reopened.elements.nvCtxCanonFactsBudget.value), 0);
});

test('an inert title marker is text, including batch plans, task status and governor values', () => {
  const marker = '<纸笺> & “章末”';
  const { w, elements } = runtime({ project: {
    outline: { chapters: [{ ...planned(1), title: marker }], activeChapterId: 'ch1' },
    batchState: { mode: 'blocked', plan: [{ targetChapterId: 'ch1', index: 1, draft: marker }],
      gateLog: [{ chapterId: 'ch1', pass: false, blockers: [marker] }] },
    governorProfiles: { [marker]: { key: marker, state: 'ACTIVE' } }
  } });
  w.nv_openContinuity();
  for (const html of [elements.nvContinuityBatch.innerHTML, elements.nvContinuityGovernor.innerHTML]) {
    assert.ok(html.includes('&lt;纸笺&gt; &amp;'));
    assert.ok(!html.includes(marker));
  }
});


test('real-provider wrapper, duplicate JSON or malformed severity markers cannot hide an unresolved error', async () => {
  const issue = JSON.stringify({ errors: [{ severity: 'error', start: 0, end: 5, quote: '原文', message: '说明' }] });
  for (const fact of [
    issue + '\n\n核查结果：' + issue, '核查：' + issue, '{}\n' + issue, issue.slice(0, -8),
    '{"issues":[{"severity":"BLOCKING","quote":"没有出处"}]}',
    '[{"severity":"error","quote":"没有出处"}]', '{"errors":{"severity":"error","message":"需核对"}}'
  ]) {
    const { w, read, calls, elements } = runtime({ mode: 'freeform', answer: s => s === 'fact' ? fact : null });
    await w.nv_freeformPipeline();
    w.nv_pipelineAccept();
    assert.equal(read().freeform.segments.length, 0, fact);
    assert.equal(read().usage.pipelineTasks[0].status, 'failed');
    assert.equal(calls.filter(c => c.stage === 'repair').length, 0);
    assert.equal(elements.nvPipelineCancelAction.textContent, '关闭');
    w.nv_cancelPipeline();
    assert.equal(read().usage.pipelineTasks[0].status, 'failed');
  }
});

test('wrapped or prose-only non-severe advice stays advisory, never a new acceptance gate', async () => {
  const notes = ['本次无问题。', '核查：{"errors":[],"warnings":["句末可收短"]}', '{"warnings":[{"message":"再看一下"}]}', ''];
  for (const fact of notes) {
    const { w, read, notices } = runtime({ mode: 'freeform', answer: s => s === 'fact' ? fact : null });
    await w.nv_freeformPipeline();
    w.nv_pipelineAccept();
    assert.equal(read().freeform.segments.length, 1, notices.join('; '));
  }
});

test('a patch that covers the error but collapses the body is rejected on recheck', async () => {
  const { w, read } = runtime({ answer: stage => stage === 'fact'
    ? JSON.stringify({ errors: [{ severity: 'error', message: '改片段', start: 0, end: 2, quote: '林砚' }] })
    : stage === 'repair' ? JSON.stringify({ patches: [{ start: 0, end: BODY.length - 2, replacement: '她' }] }) : null });
  await w.nv_pipeline();
  w.nv_pipelineAccept();
  assert.equal(read().outline.chapters[0].content, '');
  assert.match(read().usage.pipelineTasks[0].error, /1000/);
});


test('editing a source suspends its memory and facts; refinalizing replays only current exact evidence', async () => {
  let revised = false;
  const t = runtime({ answer: (stage, body) => revised ? undefined : storyAnswer(stage, body) });
  const {w, elements, notices, calls, read} = t;
  await w.nv_pipeline();
  w.nv_pipelineAccept();
  await w.nv_runOutboxNow();
  await w.nv_runCheckpoint();
  const previous = read();
  assert.equal(previous.canonFacts.length, 5);
  const before = calls.length;
  elements.nvChapterContent.value = BODY.replace('林砚', '江澄');
  w.nv_applyEdit();
  w.nv_openContinuity();
  assert.match(elements.nvContinuityMemory.textContent, /重新定稿/);
  assert.doesNotMatch(elements.nvContinuityCanon.innerHTML, /项0/);
  const shared = await w.nvBuildSharedContextPrefix({targetPosition: 1});
  assert.doesNotMatch(JSON.stringify(shared.messages), /【故事记忆】|【设定事实】/);
  await w.nv_runCheckpoint();
  assert.match(notices.at(-1), /重新定稿/);
  revised = true;
  w.nv_markFinal();
  assert.equal(calls.length, before);
  const reloaded = runtime({project: read()});
  reloaded.w.nv_openContinuity();
  assert.match(reloaded.elements.nvContinuityMemory.textContent, /重新定稿/);
  await reloaded.w.nv_runOutboxNow();
  await reloaded.w.nv_runCheckpoint();
  const after = reloaded.read();
  assert.equal(after.storyMemory.characters.length, 0);
  assert.equal(after.storyMemory.metadata.status, 'clean');
  assert.equal(after.canonFacts.length, 0);
  assert.equal(after.canonMeta.revision, 0);
  assert.deepEqual(reloaded.calls.map(c => c.stage), ['state','canon','canon','canon']);
});

test('deleting a processed chapter replays the remaining chapters without a model request or orphaned job', async () => {
  const t = runtime({ answer: storyAnswer });
  await t.w.nv_pipeline();
  t.w.nv_pipelineAccept();
  await t.w.nv_runOutboxNow();
  t.w.nv_batchPrepare(1);
  await t.w.nv_batchStart();
  const project = t.read();
  assert.equal(project.storyMemory.throughPosition, 1);
  project.postWritingOutbox.push({ id: 'old', status: 'pending', kind:'canonExtract', targetPosition:0, payload:{chapterId:'ch1'} });
  const edit = runtime({project});
  edit.w.confirm = () => true;
  edit.w.nv_deleteChapter('ch1');
  edit.w.nv_openContinuity();
  assert.match(edit.elements.nvContinuityMemory.innerHTML, /覆盖到第 1 章/);
  assert.match(edit.elements.nvContinuityMemory.innerHTML, /港口/);
  assert.doesNotMatch(edit.elements.nvContinuityCanon.innerHTML, /项0/);
  await edit.w.nv_runCheckpoint();
  assert.equal(edit.read().postWritingOutbox.filter(i=> i.payload?.chapterId === 'ch1').length, 0);
  assert.equal(edit.calls.length, 0);
});

test('desktop proof echo is not silently stripped or accepted, including short prose', async () => {
  for (const mode of ['outline','freeform']) {
    const sample = mode === 'outline' ? BODY : '雨停了。她拆开纸封。';
    const echo = '---BEGIN---\n' + sample + '\n---END---\n【审阅意见】\n没有修改意见。';
    const {w, read, elements} = runtime({ mode, answer: stage => stage === 'proof' ? echo : null });
    await (mode === 'outline' ? w.nv_pipeline() : w.nv_freeformPipeline());
    await w.nv_pipelineAccept();
    assert.equal(read().freeform.segments.length, 0);
    assert.equal(read().outline.chapters[0].content, '');
    assert.equal(read().postWritingOutbox.length, 0);
    assert.equal(elements.nvPipelineDraft.textContent, BODY);
    assert.match(read().usage.pipelineTasks[0].error, /协议标记/);
  }
});

test('desktop startup is read-only until the first paragraph; closing flushes a pending edit', () => {
  const elements = {};
  const {sandbox: w} = loadRenderer(elements);
  w.nvInit();
  assert.equal(w.localStorage.getItem('tavo-novelist-project'), null);
  assert.equal(elements.novelSaveState.textContent, '尚未编辑');
  assert.equal(elements.novelStart.textContent, '创建第一章');
  w.nv_beginChapter();
  elements.nvChapterContent.value = '门木上有一道褪色的刻痕。';
  w.nv_applyEdit();
  assert.match(elements.novelSaveState.textContent, /正在暂存/);
  assert.equal(w.nv_flushDraft(), true);
  const stored = JSON.parse(w.localStorage.getItem('tavo-novelist-project'));
  assert.equal(stored.outline.chapters.length, 1);
  assert.equal(stored.outline.chapters[0].content, elements.nvChapterContent.value);
  assert.equal(stored.outline.chapters[0].status, 'draft');
  assert.match(elements.novelSaveState.textContent, /未另存/);
});

test('cancel or failed native save before replacement keeps the draft; only successful save clears it', async () => {
  const {w, read, elements} = runtime();
  w.TavoWorkspace = {confirmReplace: async () => 'save', setMode() {}, focusText() {}};
  elements.nvChapterContent.value = '桥上长灯初亮。';
  w.nv_applyEdit();
  const original = read();
  w.saveDesktopExport = async () => false;
  await w.nv_newProject();
  assert.deepEqual(read(), original);
  w.saveDesktopExport = async () => { throw new Error('storage unavailable'); };
  await w.nv_newProject();
  assert.deepEqual(read(), original);
  let saved;
  w.saveDesktopExport = async (name, body) => { saved = JSON.parse(body); return true; };
  await w.nv_newProject();
  assert.equal(saved.outline.chapters[0].content, '桥上长灯初亮。');
  assert.equal(saved.spec, 'tavo-novelist-v1');
  assert.equal(read().outline.chapters.length, 0);
  assert.equal(elements.novelSaveState.textContent, '尚未编辑');
});

test('native save does not mark edits made while the dialog is open as saved', async () => {
  const {w, read, elements, notices} = runtime();
  let complete;
  w.saveDesktopExport = () => new Promise(resolve => { complete = resolve; });
  const writing = w.nv_saveProject();
  assert.equal(await w.nv_saveProject(), false);
  elements.nvChapterContent.value = '水声还在。';
  w.nv_applyEdit();
  complete(true);
  assert.equal(await writing, false);
  assert.match(notices.at(-1), /还有新改动/);
  assert.equal(read().outline.chapters[0].content, '水声还在。');
});

test('unreadable recoveries stay untouched; malformed imports never replace a good manuscript', async () => {
  const key = 'tavo-novelist-project';
  const original = JSON.stringify({outline: {chapters: {bad: true}}});
  const {sandbox: bad} = loadRenderer({}, {[key]: original});
  bad.nvInit();
  bad.nv_addChapter();
  assert.equal(bad.nv_flushDraft(), false);
  assert.equal(bad.localStorage.getItem(key), original);
  const {w, read, notices} = runtime();
  const prior = read();
  let finished;
  w.FileReader = class { readAsText(data) { finished = this.onload({target: {result: data}}); } };
  w.nv_handleProjectLoad({target: {files: [JSON.stringify({spec: 'tavo-novelist-v1', freeform: {segments: [null]}})]}});
  await finished;
  assert.match(notices.at(-1), /书稿内容格式错误/);
  assert.deepEqual(read(), prior);
});

test('free writing adds hand-written prose in one action and does not issue a model call', async () => {
  const {w, elements, read, calls} = runtime({mode: 'freeform', project: {ui: {freeformDraft: '一声铜铃，满街春水。'}}});
  assert.equal(elements.nvSteerInput.value, '一声铜铃，满街春水。');
  await w.nv_freeformAddUser();
  assert.equal(elements.nvSteerInput.value, '');
  assert.equal(read().freeform.segments[0].content, '一声铜铃，满街春水。');
  assert.equal(read().ui.freeformDraft, undefined);
  assert.equal(calls.length, 0);
});

test('a title without an author survives TXT export, and summary inclusion never changes the saved project', () => {
  const ch = {...finalized(1), chapterSummary: {brief: '演练用章节摘要'}};
  const {w, read, elements} = runtime({chapters: [ch]});
  const prior = read(), exported = [];
  w.saveDesktopExport = (name, body) => exported.push({name, body});
  w.document.getElementById('novelWithSummary').checked = true;
  w.nv_exportTxt();
  w.nv_exportMd();
  elements.novelWithSummary.checked = false;
  w.nv_exportTxt();
  w.nv_exportMd();
  for (const [i, {body}] of exported.entries()) {
    assert.match(body, /演练/);
    assert.equal(body.includes('演练用章节摘要'), i < 2);
    assert.ok(body.includes(ch.content));
  }
  assert.equal(exported.length, 4);
  assert.deepEqual(read(), prior);
});

test('invalid quantities never replace a plan and interrupted batches are paused on restore', () => {
  const {w, read, calls, elements} = runtime({chapters: [finalized(1), planned(2), planned(3)]});
  w.nv_openContinuity();
  elements.nvBatchCount.value = '1';
  assert.equal(w.nv_batchPrepare().plan.length, 1);
  const previous = read();
  for (const count of ['', '0', '-1', '1.5', '11']) {
    elements.nvBatchCount.value = count;
    assert.equal(w.nv_batchPrepare(), null);
    assert.deepEqual(read(), previous);
  }
  previous.batchState.mode = 'running';
  const restored = runtime({project: previous});
  restored.w.nv_openContinuity();
  assert.match(restored.elements.nvContinuityBatch.innerHTML, /上次批量未完成/);
  assert.match(restored.elements.nvContinuityStatus.textContent, /已暂停/);
  assert.equal(calls.length + restored.calls.length, 0);
});

test('continuity actions follow pending work and the existing consumer without issuing requests on open', async () => {
  const {w, calls} = runtime({answer: storyAnswer});
  const selected = Object.create(null);
  const original = w.document.querySelector;
  w.document.querySelector = selector => {
    const action = selector.match(/^\[data-action="(nv_runOutboxNow|nv_runCheckpoint)"\]$/)?.[1];
    if (!action) return original(selector);
    return selected[action] ||= createElement();
  };
  w.nv_openContinuity();
  assert.equal(calls.length, 0);
  assert.ok(selected.nv_runOutboxNow.disabled && selected.nv_runCheckpoint.disabled);
  await w.nv_pipeline();
  w.nv_pipelineAccept();
  assert.ok(selected.nv_runOutboxNow.disabled && selected.nv_runCheckpoint.disabled);
  await w.nv_runOutboxNow();
  assert.equal(calls.filter(c => c.stage === 'state').length, 1);
  assert.ok(selected.nv_runOutboxNow.disabled);
  assert.equal(selected.nv_runCheckpoint.disabled, false);
});

test('an empty credential opens setup with a precise reason and no batch model calls; resume still works', async () => {
  const { w, read, calls } = runtime({ chapters: [finalized(1), planned(2)] });
  const key = 'tavo-llm-config', config = JSON.parse(w.localStorage.getItem(key));
  w.localStorage.setItem(key, JSON.stringify({ ...config, apiKey: '' }));
  let opens = 0;
  w.document.getElementById('aiSettingsModal').classList.add = kind => { if (kind === 'open') opens++; };
  w.nv_openContinuity();
  w.nv_batchPrepare(1);
  await w.nv_batchStart();
  assert.match(read().batchState.error, /AI 设置.*API Key/);
  assert.equal(read().batchState.mode, 'blocked');
  assert.equal(read().outline.chapters[1].content, '');
  assert.equal(calls.length, 0);
  assert.equal(opens, 1);
  w.localStorage.setItem(key, JSON.stringify(config));
  await w.nv_batchStart();
  assert.equal(read().batchState.mode, 'finished');
  assert.equal(calls.filter(c => c.stage === 'draft').length, 1);
});
