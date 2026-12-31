const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mem = require('../../src/renderer/novelist-story-memory.js');

// 测试夹具：章节带内容与显式文本长度（按码点），便于证据边界校验。
function chapter(id, position, content) {
  return { id, position, content, textLength: Array.from(content).length };
}

function ctx(chapters, through) {
  return { entityNames: [], chapters, throughPosition: through };
}

function fenced(value) {
  return '```json\n' + JSON.stringify(value) + '\n```';
}

test('createEmptyState 返回固定骨架与状态枚举', () => {
  const s = mem.createEmptyState();
  assert.equal(s.schemaVersion, 1);
  assert.equal(s.throughPosition, null);
  assert.deepEqual(s.characters, []);
  assert.deepEqual(s.relationships, []);
  assert.deepEqual(Object.keys(s.mainline), [
    'currentArc', 'currentObjective', 'activeConflicts', 'openThreads',
    'foreshadowing', 'timelineAnchors', 'recentCompletedBeats', 'recentResolvedThreads', 'archiveDigest'
  ]);
  assert.equal(s.metadata.status, 'empty');
  assert.equal(s.metadata.stateFingerprint, '');
  assert.equal(s.metadata.estimatedTokens, 0);
  assert.equal(s.metadata.dirtyFromPosition, null);
  assert.deepEqual(mem.STATUSES, ['empty', 'clean', 'dirty', 'rebuilding', 'failed']);
});

test('normalizeState 修复非法字段并逐项记录 fixes', () => {
  const raw = {
    schemaVersion: 2,
    throughPosition: -3,
    characters: { a: 1 },
    relationships: [],
    mainline: { currentArc: 'x', activeConflicts: 'no', archiveDigest: 'dig'.repeat(2000) },
    metadata: { status: 'weird', stateFingerprint: 'zzz', estimatedTokens: 5, dirtyFromPosition: 2 }
  };
  const { state, fixes } = mem.normalizeState(raw);
  assert.equal(state.schemaVersion, 1);
  assert.equal(state.throughPosition, null);
  assert.deepEqual(state.characters, []);
  assert.deepEqual(state.mainline.activeConflicts, []);
  assert.ok(state.mainline.archiveDigest.length <= mem.ARCHIVE_DIGEST_MAX_CHARS);
  assert.ok(fixes.includes('schema_version_normalized'));
  assert.ok(fixes.includes('through_position_invalid'));
  assert.ok(fixes.includes('characters_reset'));
  assert.ok(fixes.includes('mainline_array_reset'));
  assert.ok(fixes.includes('archive_digest_truncated'));
  assert.ok(fixes.includes('status_normalized'));
  assert.ok(fixes.includes('status_reset_clean'));
  assert.ok(fixes.includes('clean_with_dirty_marked'));
  assert.equal(state.metadata.status, 'dirty');
  assert.ok(fixes.includes('fingerprint_recomputed'));
});

test('normalizeState 按名字/别名归并角色并保留稳定 ID', () => {
  const raw = {
    schemaVersion: 1,
    throughPosition: 1,
    characters: [
      { id: 'char_x', canonicalName: '林岚', aliases: ['小岚'], status: 'active' },
      { id: 'char_y', canonicalName: '小岚', aliases: [], status: 'active' }
    ],
    relationships: [],
    mainline: mem.createEmptyState().mainline,
    metadata: { status: 'clean', stateFingerprint: '', estimatedTokens: 0, dirtyFromPosition: null }
  };
  const { state, fixes } = mem.normalizeState(raw);
  assert.equal(state.characters.length, 1);
  assert.equal(state.characters[0].id, 'char_x');
  assert.ok(state.characters[0].aliases.includes('小岚'));
  assert.ok(fixes.includes('character_merged_by_name'));
});

test('parseObservations 解析 fenced JSON，逐条剔除越界证据并记 error', () => {
  const ch1 = chapter(1, 0, '林岚抵达钟楼，雨夜。');
  const baseCtx = ctx([ch1], 0);

  const good = {
    kind: 'character', op: 'new', field: '', value: '林岚',
    evidence: [{ chapterId: 1, charStart: 0, charEnd: 4, quote: '林岚抵达' }]
  };
  const okRun = mem.parseObservations(fenced([good]), baseCtx);
  assert.equal(okRun.ok, true);
  assert.equal(okRun.observations.length, 1);
  assert.equal(okRun.errors.length, 0);

  // 每 patch 项证据 ≤3：第 4 条被截断并记 error。
  const many = {
    kind: 'mainline', op: 'beat', field: '', value: '抵达钟楼',
    evidence: [
      { chapterId: 1, charStart: 0, charEnd: 2, quote: '林岚' },
      { chapterId: 1, charStart: 2, charEnd: 4, quote: '抵达' },
      { chapterId: 1, charStart: 4, charEnd: 6, quote: '钟楼' },
      { chapterId: 1, charStart: 6, charEnd: 8, quote: '，雨' }
    ]
  };
  const overflow = mem.parseObservations(fenced([many]), baseCtx);
  assert.equal(overflow.observations[0].evidence.length, mem.MAX_PATCH_ITEM_EVIDENCE);
  assert.ok(overflow.errors.some(e => e.includes('证据超过')));

  // 未知章 / charEnd>文本长度 / quote 不匹配，逐条剔除。
  const bad = {
    kind: 'mainline', op: 'beat', field: '', value: '事件',
    evidence: [
      { chapterId: 9, charStart: 0, charEnd: 2, quote: '事件' },
      { chapterId: 1, charStart: 0, charEnd: 20, quote: '林岚抵达' },
      { chapterId: 1, charStart: 0, charEnd: 2, quote: '岚抵' }
    ]
  };
  const dropped = mem.parseObservations(fenced([bad]), baseCtx);
  assert.equal(dropped.ok, false);
  assert.equal(dropped.observations.length, 0);
  assert.ok(dropped.errors.some(e => e.includes('未知章节')));
  assert.ok(dropped.errors.some(e => e.includes('越界')));
  assert.ok(dropped.errors.some(e => e.includes('quote 与原文不匹配')));
  assert.ok(dropped.errors.some(e => e.includes('无有效证据')));

  // 非法 JSON / 非法 kind 均为结构化错误，不抛异常。
  const broken = mem.parseObservations('```json\n{ oops\n```', baseCtx);
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.includes('invalid_json'));
  const wrongKind = mem.parseObservations(fenced([{ kind: 'object', op: 'new', value: 'x', evidence: [] }]), baseCtx);
  assert.ok(wrongKind.errors.some(e => e.includes('非法 kind')));
});

test('compilePatch 拒收时间边界倒灌（证据章节位置必须 ≤ through）', () => {
  const chapters = [chapter(1, 0, 'A章内容'), chapter(2, 1, 'B章内容')];
  const futureObs = {
    kind: 'mainline', op: 'beat', field: '', value: '未来事件',
    evidence: [{ chapterId: 2, charStart: 0, charEnd: 3, quote: 'B章内容', position: 1 }],
    minPos: 1, maxPos: 1, index: 0
  };
  const result = mem.compilePatch([futureObs], ctx(chapters, 0));
  assert.equal(result.ok, false);
  assert.equal(result.patch.items.length, 0);
  assert.ok(result.warnings.some(w => w.includes('倒灌')));

  // 规格 §3：只删未来引文仍会把由将来事件推导的结论写入历史，整条必须丢弃。
  const mixed = {
    kind: 'mainline', op: 'beat', field: '', value: '抵达',
    evidence: [
      { chapterId: 1, charStart: 0, charEnd: 3, quote: 'A章内', position: 0 },
      { chapterId: 2, charStart: 0, charEnd: 3, quote: 'B章内', position: 1 }
    ],
    minPos: 0, maxPos: 1, index: 1
  };
  const mixedResult = mem.compilePatch([mixed], ctx(chapters, 0));
  assert.equal(mixedResult.ok, false);
  assert.equal(mixedResult.patch.items.length, 0);
  assert.ok(mixedResult.warnings.some(w => w.includes('倒灌')));
});

test('未来证据即使排在三条展示上限后，也不能洗掉整条观察的时间边界', () => {
  const chapters = [chapter(1, 0, '甲乙丙'), chapter(2, 1, '丁')];
  const evidence = ['甲', '乙', '丙', '丁'].map((quote, i) => ({
    chapterId: i === 3 ? 2 : 1, charStart: i % 3, charEnd: i % 3 + 1, quote
  }));
  const list = [{ kind: 'mainline', op: 'beat', value: '后文结论', evidence }];
  const rejected = mem.parseObservations(JSON.stringify(list), ctx(chapters, 0));
  assert.equal(rejected.ok, false);
  assert.ok(rejected.errors.some(e => e.includes('倒灌')));
  const wide = mem.parseObservations(JSON.stringify(list), ctx(chapters, 1));
  assert.equal(wide.ok, true);
  assert.equal(mem.compilePatch(wide.observations, ctx(chapters, 0)).ok, false);
});

test('compilePatch 按时间序排列并保留首章/末章证据', () => {
  const chapters = [
    chapter(1, 0, '甲乙'), chapter(2, 1, '丙丁'),
    chapter(3, 2, '戊己'), chapter(4, 3, '庚辛')
  ];
  const obs = {
    kind: 'mainline', op: 'beat', field: '', value: '长途跋涉',
    evidence: [
      { chapterId: 4, charStart: 0, charEnd: 2, quote: '庚辛', position: 3 },
      { chapterId: 1, charStart: 0, charEnd: 2, quote: '甲乙', position: 0 },
      { chapterId: 2, charStart: 0, charEnd: 2, quote: '丙丁', position: 1 },
      { chapterId: 3, charStart: 0, charEnd: 2, quote: '戊己', position: 2 }
    ],
    minPos: 0, maxPos: 3, index: 0
  };
  const result = mem.compilePatch([obs], ctx(chapters, 3));
  assert.equal(result.ok, true);
  const evidence = result.patch.items[0].evidence;
  assert.equal(evidence.length, mem.MAX_PATCH_ITEM_EVIDENCE);
  assert.equal(evidence[0].chapterId, 1); // 首章保留
  assert.equal(evidence[2].chapterId, 4); // 末章保留

  // 多观察按章节时间序排列。
  const later = {
    kind: 'mainline', op: 'beat', field: '', value: '后进',
    evidence: [{ chapterId: 3, charStart: 0, charEnd: 2, quote: '戊己', position: 2 }],
    minPos: 2, maxPos: 2, index: 1
  };
  const earlier = {
    kind: 'mainline', op: 'beat', field: '', value: '先行',
    evidence: [{ chapterId: 2, charStart: 0, charEnd: 2, quote: '丙丁', position: 1 }],
    minPos: 1, maxPos: 1, index: 2
  };
  const ordered = mem.compilePatch([later, earlier], ctx(chapters, 3));
  assert.deepEqual(ordered.patch.items.map(i => i.value), ['先行', '后进']);
  // patch 的 through = 全部证据的最大章节位置（≤ ctx.through），不是 ctx 值本身。
  assert.equal(ordered.patch.throughPosition, 2);
});

test('applyPatch 按名字/别名归并角色，ID 稳定可复现', () => {
  const base = mem.createEmptyState();
  const p1 = {
    schemaVersion: 1, throughPosition: 0,
    items: [{ kind: 'character', op: 'new', field: '', value: '林岚', name: '林岚', aliases: ['小岚'],
      evidence: [{ chapterId: 1, position: 0 }], minPos: 0, maxPos: 0, index: 0 }]
  };
  const first = mem.applyPatch(base, p1);
  assert.equal(first.state.characters.length, 1);
  assert.match(first.state.characters[0].id, /^char_/);

  // 用别名「小岚」再报新角色：归并进已有角色，不新建重复。
  const p2 = {
    schemaVersion: 1, throughPosition: 1,
    items: [{ kind: 'character', op: 'new', field: '', value: '小岚', name: '小岚', aliases: [],
      evidence: [{ chapterId: 2, position: 1 }], minPos: 1, maxPos: 1, index: 0 }]
  };
  const second = mem.applyPatch(first.state, p2);
  assert.equal(second.state.characters.length, 1);
  const kept = second.state.characters[0];
  assert.equal(kept.canonicalName, '林岚');
  assert.equal(kept.id, first.state.characters[0].id);
  assert.ok(kept.aliases.includes('小岚'));
  assert.equal(kept.lastPosition, 1);

  // 状态字段与集合字段操作。
  const p3 = {
    schemaVersion: 1, throughPosition: 2,
    items: [
      { kind: 'character', op: 'state', field: 'location', value: '钟楼顶层', name: '林岚',
        evidence: [{ chapterId: 3, position: 2 }], minPos: 2, maxPos: 2, index: 0 },
      { kind: 'character', op: 'add', field: 'knowledge', value: '钟鸣规律', name: '林岚',
        evidence: [{ chapterId: 3, position: 2 }], minPos: 2, maxPos: 2, index: 1 }
    ]
  };
  const third = mem.applyPatch(second.state, p3);
  const c = third.state.characters[0];
  assert.equal(c.currentState.location, '钟楼顶层');
  assert.deepEqual(c.currentState.knowledge, ['钟鸣规律']);
  assert.equal(third.state.metadata.status, 'clean');
  assert.equal(third.state.metadata.dirtyFromPosition, null);
});

test('applyPatch beats>20 溢出归档，archiveDigest 拼接截断 ≤3000', () => {
  const state = mem.createEmptyState();
  const items = [];
  for (let i = 0; i < 22; i += 1) {
    items.push({
      kind: 'mainline', op: 'beat', field: '', value: `节点${i}`,
      evidence: [{ chapterId: i + 1, position: i }], minPos: i, maxPos: i, index: i
    });
  }
  const patch = { schemaVersion: 1, throughPosition: 21, items };
  const applied = mem.applyPatch(state, patch);
  assert.equal(applied.state.mainline.recentCompletedBeats.length, mem.MAX_COMPLETED_BEATS);
  assert.equal(applied.archived.length, 2);
  assert.equal(applied.archived[0], '完成：节点0');
  assert.ok(applied.state.mainline.archiveDigest.includes('完成：节点0'));
  assert.ok(applied.state.mainline.archiveDigest.length <= mem.ARCHIVE_DIGEST_MAX_CHARS);
  assert.equal(applied.state.throughPosition, 21);

  // 拼接超 3000 字时截断，保留最新内容（尾部）。
  const heavy = mem.createEmptyState();
  heavy.mainline.archiveDigest = '旧'.repeat(2900);
  const heavyItems = [];
  for (let i = 0; i < 22; i += 1) {
    heavyItems.push({
      kind: 'mainline', op: 'beat', field: '', value: `节点${i}` + '长'.repeat(190),
      evidence: [{ chapterId: i + 1, position: i }], minPos: i, maxPos: i, index: i
    });
  }
  // 拼接超 3000 字时截断：溢出的是最老的 beats（节点0/节点1 进 archive），尾部保留最新归档行。
  const heavyApplied = mem.applyPatch(heavy, { schemaVersion: 1, throughPosition: 21, items: heavyItems });
  assert.equal(heavyApplied.state.mainline.archiveDigest.length, mem.ARCHIVE_DIGEST_MAX_CHARS);
  assert.ok(heavyApplied.state.mainline.archiveDigest.includes(`完成：节点1${'长'.repeat(190)}`));
  // slice(-3000) 保尾：截断从头部发生，旧摘要尾部与最新归档行都保留。
  assert.ok(heavyApplied.state.mainline.archiveDigest.startsWith('旧'));
  // 节点21 留在 recentCompletedBeats（20 窗口）内，不进 archive。
  assert.ok(heavyApplied.state.mainline.recentCompletedBeats.some(b => b.summary.startsWith('节点21')));

  // resolvedThreads>30 同理归档：直接注入 32 条 resolvedThreads，再应用一个 patch 触发归档检查。
  const threadState = mem.createEmptyState();
  for (let i = 0; i < 32; i += 1) {
    threadState.mainline.recentResolvedThreads.push({
      id: `t${i}`, title: `线索${i}`, resolution: `已解决${i}`, openedPosition: i, resolvedPosition: i
    });
  }
  const threadApplied = mem.applyPatch(threadState, { schemaVersion: 1, throughPosition: 31, items: [{
    kind: 'mainline', op: 'beat', field: '', value: '收尾',
    evidence: [{ chapterId: 32, position: 31 }], minPos: 31, maxPos: 31, index: 0
  }] });
  assert.equal(threadApplied.state.mainline.recentResolvedThreads.length, mem.MAX_RESOLVED_THREADS);
  assert.equal(threadApplied.archived.length, 2);
  assert.ok(threadApplied.state.mainline.archiveDigest.includes('解决：线索0—已解决0'));
});

test('reconcileMainline：仅摘要叙述降级为 events，结构化 patch 是唯一权威', () => {
  const state = mem.createEmptyState();
  const summaries = [{ position: 0, mainlineChanges: ['新剧情弧开启'], newThreads: ['神秘玉佩'], resolvedThreads: [] }];
  const first = mem.reconcileMainline(state, summaries);
  assert.equal(first.downgraded.length, 2);
  assert.equal(first.state.mainline.currentArc, '');
  assert.equal(first.state.mainline.openThreads.length, 0);
  assert.ok(first.state.events.some(e => e.text === '[主线] 新剧情弧开启' && e.position === 0));
  assert.ok(first.state.events.some(e => e.text === '[新线索] 神秘玉佩' && e.position === 0));

  // 有结构化 mutation 的章节不降级。
  const applied = mem.applyPatch(state, {
    schemaVersion: 1, throughPosition: 0,
    items: [{ kind: 'mainline', op: 'arc', field: '', value: '新剧情弧开启',
      evidence: [{ chapterId: 1, position: 0 }], minPos: 0, maxPos: 0, index: 0 }]
  });
  const second = mem.reconcileMainline(applied.state, [
    { position: 0, mainlineChanges: ['新剧情弧开启'], newThreads: [], resolvedThreads: [] }
  ]);
  assert.equal(second.downgraded.length, 0);
  assert.equal(second.state.mainline.currentArc, '新剧情弧开启');
});

test('checkpointEligibility：非法位置=硬拦，非 clean / 通过位置≥目标=安全降级', () => {
  const clean = { id: 'cp1', status: 'clean', throughPosition: 4 };
  assert.deepEqual(mem.checkpointEligibility(clean, 5),
    { eligible: true, reason: 'usable', hardBlock: false, throughPosition: 4 });

  for (const badTarget of [-1, 2.5, NaN, Infinity, 'x', null]) {
    const r = mem.checkpointEligibility(clean, badTarget);
    assert.equal(r.eligible, false);
    assert.equal(r.reason, 'invalid_target_position');
    assert.equal(r.hardBlock, true);
  }

  const dirty = { id: 'cp2', status: 'dirty', throughPosition: 4 };
  const dirtyResult = mem.checkpointEligibility(dirty, 5);
  assert.equal(dirtyResult.reason, 'not_clean');
  assert.equal(dirtyResult.hardBlock, false);

  const future = { id: 'cp3', status: 'clean', throughPosition: 5 };
  const futureResult = mem.checkpointEligibility(future, 5);
  assert.equal(futureResult.reason, 'future_or_same_position');
  assert.equal(futureResult.hardBlock, false);

  const missing = mem.checkpointEligibility(null, 5);
  assert.equal(missing.reason, 'missing');

  // checkpoint 侧非法位置 = 安全降级（非硬拦）。
  const brokenCp = { id: 'cp4', status: 'clean', throughPosition: -2 };
  const brokenResult = mem.checkpointEligibility(brokenCp, 5);
  assert.equal(brokenResult.reason, 'invalid_checkpoint_position');
  assert.equal(brokenResult.hardBlock, false);
});

test('selectCheckpoints 只保留可用序列并按 throughPosition 升序', () => {
  const cps = [
    { id: 'cp3', status: 'clean', throughPosition: 8 },
    { id: 'cp1', status: 'clean', throughPosition: 2 },
    { id: 'cp2', status: 'dirty', throughPosition: 4 },
    { id: 'cp4', status: 'clean', throughPosition: 10 },
    { id: 'cp5', status: 'clean', throughPosition: 6 }
  ];
  const picked = mem.selectCheckpoints(cps, 7);
  assert.deepEqual(picked.map(c => c.id), ['cp1', 'cp5']);
  assert.deepEqual(mem.selectCheckpoints([], 7), []);
});

test('planCheckpointBatches 每批默认 3 章、上限 10、间隔 10 章一批', () => {
  const chapters = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, position: i, content: '内容' + i }));
  const plan = mem.planCheckpointBatches(chapters, { size: 3, maxSize: 10, interval: 10 });
  assert.equal(plan.batches.length, 3);
  assert.deepEqual(plan.batches.map(b => b.chapterIds), [[1, 2, 3], [4, 5, 6], [7]]);
  assert.equal(plan.size, 3);
  assert.equal(plan.interval, 10);
  assert.equal(plan.batches[0].fromPosition, 0);
  assert.equal(plan.batches[0].throughPosition, 2);
  assert.equal(plan.batches[0].dueAtPosition, 2);

  // size 超上限被钳到 maxSize。
  const clamped = mem.planCheckpointBatches(chapters, { size: 12, maxSize: 10, interval: 10 });
  assert.equal(clamped.size, 10);
  assert.equal(clamped.batches.length, 1);

  // 空章节/非法位置不参与批划分。
  const dirtyChapters = [{ id: 1, position: 'a', content: 'x' }, { id: 2, position: 1, content: '' }];
  assert.deepEqual(mem.planCheckpointBatches(dirtyChapters, {}).batches, []);
});

test('coveragePlan 滑窗 raw ≤10 章，超出回退摘要', () => {
  const chapters = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, position: i, content: 'x' }));
  const plan = mem.coveragePlan(chapters, { maxRaw: 10 });
  assert.equal(plan.rawIds.length, 10);
  assert.deepEqual(plan.rawIds, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(plan.useSummaryFallback, true);
  assert.deepEqual(plan.summaryIds, [1, 2]);

  const small = mem.coveragePlan(chapters.slice(0, 5), { maxRaw: 10 });
  assert.equal(small.useSummaryFallback, false);
  assert.equal(small.rawIds.length, 5);

  // 默认 maxRaw=10。
  const dflt = mem.coveragePlan(chapters, {});
  assert.equal(dflt.rawIds.length, 10);
  assert.equal(mem.MAX_RAW_CHAPTERS, 10);
});

test('safeOutputMax = min(maxOutput, window−input−256)，低于 2400 协议下限拒发', () => {
  assert.deepEqual(mem.safeOutputMax(32000, 20000, 4000), { ok: true, maxOutput: 4000, minProtocol: 2400 });
  assert.deepEqual(mem.safeOutputMax(32000, 29000, 4000), { ok: true, maxOutput: 2744, minProtocol: 2400 });
  const doomed = mem.safeOutputMax(32000, 29500, 4000);
  assert.equal(doomed.ok, false);
  assert.equal(doomed.maxOutput, 2244);
  // 恰为 2400 时放行。
  assert.equal(mem.safeOutputMax(32000, 29344, 4000).ok, true);
  assert.equal(mem.safeOutputMax(0, 100, 4000).ok, false);
  assert.equal(mem.MIN_CHECKPOINT_OUTPUT_TOKENS, 2400);
});

test('attemptMatrix 空响应矩阵：reasoning_only 关思考、length 加预算、content_filter 永不重试', () => {
  const reasoning = mem.attemptMatrix({ reason: 'reasoning_only' }, 1, 3);
  assert.equal(reasoning.retry, true);
  assert.equal(reasoning.action, 'retry_thinking_disabled');
  assert.equal(reasoning.consumesQuota, true);

  const lengthUp = mem.attemptMatrix({ reason: 'length', currentBudget: 2400, nextBudget: 4800 }, 1, 3);
  assert.equal(lengthUp.retry, true);
  assert.equal(lengthUp.action, 'raise_budget');
  assert.equal(lengthUp.consumesQuota, true);

  const lengthStuck = mem.attemptMatrix({ reason: 'length', currentBudget: 4000, nextBudget: 4000 }, 1, 3);
  assert.equal(lengthStuck.retry, false);
  assert.equal(lengthStuck.action, 'shrink_batch');

  const filtered = mem.attemptMatrix({ reason: 'content_filter' }, 1, 3);
  assert.equal(filtered.retry, false);
  assert.equal(filtered.consumesQuota, false);

  const rateLimited = mem.attemptMatrix({ status: 429 }, 1, 3);
  assert.equal(rateLimited.retry, true);
  assert.equal(rateLimited.consumesQuota, true);
  const serverError = mem.attemptMatrix({ status: 503 }, 1, 3);
  assert.equal(serverError.retry, true);
  assert.equal(serverError.consumesQuota, true);

  const lastEmpty = mem.attemptMatrix({ reason: 'empty' }, 3, 3);
  assert.equal(lastEmpty.retry, false);
  const firstEmpty = mem.attemptMatrix({ reason: 'empty' }, 1, 3);
  assert.equal(firstEmpty.retry, true);
  assert.equal(firstEmpty.action, 'fresh_retry');
  assert.equal(mem.MAX_PHYSICAL_REQUESTS, 3);
});

test('renderBlock 三段文本、优先级截断（角色>主线>关系）与确定性', () => {
  const state = mem.createEmptyState();
  state.throughPosition = 1;
  state.characters.push(
    { id: 'char_a', canonicalName: '林岚', aliases: ['小岚'], role: '剑客', status: 'active',
      currentState: { location: '钟楼', physicalState: '轻伤', emotionalState: '警惕', currentGoal: '查明钟楼', knowledge: ['钟楼传闻'], possessions: ['玉佩'], secrets: ['真实身份'] },
      firstPosition: 0, lastPosition: 1, evidenceChapterIds: [1] },
    { id: 'char_b', canonicalName: '沈公', aliases: [], role: '钟守', status: 'active',
      currentState: { location: '钟楼顶层', physicalState: '平静', emotionalState: '阴郁', currentGoal: '守住钟', knowledge: [], possessions: [], secrets: [] },
      firstPosition: 1, lastPosition: 1, evidenceChapterIds: [2] }
  );
  state.relationships.push(
    { id: 'rel_1', from: '林岚', to: '沈公', direction: 'bidirectional', type: '敌对', state: '互相试探', trust: 'hostile', position: 1, lastPosition: 1, evidenceChapterIds: [2] },
    { id: 'rel_2', from: '林岚', to: '小翠', direction: 'directed', type: '救助', state: '受恩', trust: 'high', position: 1, lastPosition: 1, evidenceChapterIds: [2] }
  );
  state.mainline.currentArc = '钟楼弧';
  state.mainline.currentObjective = '进入钟楼顶层';
  state.mainline.activeConflicts.push({ id: 'conflict_1', title: '与沈公对峙', state: '僵持', lastPosition: 1 });

  const full = mem.renderBlock(state, { budgetTokens: 5000 });
  assert.ok(full.text.includes('一、角色状态'));
  assert.ok(full.text.includes('二、人物关系'));
  assert.ok(full.text.includes('三、故事主线'));
  assert.ok(full.text.includes('林岚') && full.text.includes('钟楼弧'));
  assert.ok(full.estimatedTokens <= 5000);
  assert.equal(full.truncated, false);
  // 2 角色 + 3 主线（剧情弧/目标/冲突）+ 2 关系。
  assert.equal(full.included.length, 7);
  // included 顺序 = 角色 → 主线 → 关系（填充优先级）。
  assert.deepEqual(full.included.map(i => i.kind),
    ['character', 'character', 'mainline', 'mainline', 'mainline', 'relationship', 'relationship']);

  // 预算收紧：低优先级（关系）先被挤掉，且输出永不超预算。
  const tightBudget = full.estimatedTokens - 12;
  const tight = mem.renderBlock(state, { budgetTokens: tightBudget });
  assert.ok(tight.estimatedTokens <= tightBudget);
  assert.ok(tight.truncated);
  const relKept = tight.included.filter(i => i.kind === 'relationship').length;
  const charKept = tight.included.filter(i => i.kind === 'character').length;
  assert.ok(charKept >= relKept);

  // 零预算 = 安全降级为空。
  const emptyBlock = mem.renderBlock(state, { budgetTokens: 0 });
  assert.equal(emptyBlock.text, '');
  assert.equal(emptyBlock.included.length, 0);

  // 确定性：同输入两次字节一致。
  const again = mem.renderBlock(state, { budgetTokens: 5000 });
  assert.equal(again.text, full.text);
  assert.equal(again.estimatedTokens, full.estimatedTokens);
  assert.deepEqual(again.included, full.included);
});

test('端到端确定性：同输入两次输出字节级一致（含角色 ID 稳定）', () => {
  const chapters = [chapter(1, 0, '林岚抵达钟楼'), chapter(2, 1, '小岚离开钟楼')];
  const text = fenced([
    { kind: 'character', op: 'new', value: '林岚', aliases: ['小岚'],
      evidence: [{ chapterId: 1, charStart: 0, charEnd: 4, quote: '林岚抵达' }] },
    { kind: 'mainline', op: 'thread', field: 'open', value: '钟楼之谜', state: '钟楼的来历不明',
      evidence: [{ chapterId: 1, charStart: 0, charEnd: 2, quote: '林岚' }] },
    { kind: 'relationship', op: 'new', from: '林岚', to: '沈公', value: '敌对',
      evidence: [{ chapterId: 2, charStart: 0, charEnd: 2, quote: '小岚' }] }
  ]);
  const run = () => {
    const parsed = mem.parseObservations(text, ctx(chapters, 1));
    const compiled = mem.compilePatch(parsed.observations, ctx(chapters, 1));
    const applied = mem.applyPatch(mem.createEmptyState(), compiled.patch);
    const rendered = mem.renderBlock(applied.state, { budgetTokens: 2000 });
    const reconciled = mem.reconcileMainline(applied.state, [
      { position: 1, mainlineChanges: ['沈公现身钟楼'], newThreads: [], resolvedThreads: [] }
    ]);
    return mem.canonicalStringify({ parsed, compiled, applied, rendered, reconciled });
  };
  const a = run();
  const b = run();
  assert.equal(a, b);
  // 别名归并：小岚是林岚别名，只有一条角色记录。
  const ids = JSON.parse(a).applied.state.characters.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('红线：源码不含 Date.now / Math.random / DOM / localStorage / fetch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'novelist-story-memory.js'), 'utf8');
  for (const banned of ['Date.now', 'Math.random', 'localStorage', 'sessionStorage', 'document.', 'fetch(', 'window.']) {
    assert.ok(!src.includes(banned), `禁止出现 ${banned}`);
  }
});
