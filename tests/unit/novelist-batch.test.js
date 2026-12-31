const test = require('node:test');
const assert = require('node:assert/strict');
const batch = require('../../src/renderer/novelist-batch.js');
const digest = require('../../src/renderer/novelist-digest.js');

// 基线源：两章定稿（ch1 500 字 / ch2 300 字），canon snapshot r7。
function baselineChapters() {
  return [
    { id: 'ch1', body: '甲'.repeat(500), finalized: true },
    { id: 'ch2', body: '乙'.repeat(300), finalized: true }
  ];
}

function baselineAnchor() {
  return batch.captureAnchor({ chapters: baselineChapters(), canonSnapshotId: 'snap-7', canonRevision: 7 });
}

function passView(anchor) {
  return {
    chapterFinalized: true,
    stateProposalDone: true,
    rebuildTaskDone: true,
    memoryOutboxDone: true,
    openFailures: 0,
    sourceHash: anchor.sourceHash,
    canonSnapshotId: anchor.canonSnapshotId,
    canonRevision: anchor.canonRevision,
    bodyHash: 'hash-body-10',
    finalHash: 'hash-body-10',
    anchor
  };
}

// —— captureAnchor：fail-closed ——

test('captureAnchor fails closed when there are no finalized chapters (batch cannot start)', () => {
  assert.equal(batch.captureAnchor({ chapters: [], canonSnapshotId: 's', canonRevision: 1 }).ok, false);
  const noFinal = batch.captureAnchor({
    chapters: [{ id: 'ch1', body: '正文', finalized: false }],
    canonSnapshotId: 's',
    canonRevision: 1
  });
  assert.equal(noFinal.ok, false);
  assert.match(noFinal.reason, /no finalized chapters/);
  // 输入畸形也不抛异常
  assert.equal(batch.captureAnchor(null).ok, false);
  assert.equal(batch.captureAnchor({ chapters: 'not-a-list' }).ok, false);
  assert.equal(batch.captureAnchor({ chapters: [null, { body: '' }, {}] }).ok, false);
});

test('captureAnchor hashes the full finalized bodies with 32-bit djb2 and matches TavoDigest.hash32', () => {
  const anchor = baselineAnchor();
  const concat = '甲'.repeat(500) + '乙'.repeat(300);
  assert.equal(anchor.ok, true);
  assert.equal(anchor.sourceHash, digest.hash32(concat)); // 内置回退与 lead 的 TavoDigest 同式
  assert.equal(anchor.boundary, 300); // 末定稿章正文长度
  assert.equal(anchor.tailPosition, 0); // 缺省尾文 = 末章全部 300 字
  assert.equal(anchor.finalizedCount, 2);
  assert.deepEqual(anchor.finalizedIds, ['ch1', 'ch2']);
  assert.equal(anchor.lastFinalizedId, 'ch2');
  assert.equal(anchor.canonSnapshotId, 'snap-7');
  assert.equal(anchor.canonRevision, 7);
  // digest 注入路径与内置回退结果一致
  const injected = batch.captureAnchor({
    chapters: baselineChapters(), canonSnapshotId: 'snap-7', canonRevision: 7, digest
  });
  assert.equal(injected.sourceHash, anchor.sourceHash);
});

test('anchor source hash changes when body changes and tail text is clipped to 800 chars', () => {
  const anchor = baselineAnchor();
  const changed = batch.captureAnchor({
    chapters: [{ id: 'ch1', body: '甲'.repeat(501), finalized: true }, { id: 'ch2', body: '乙'.repeat(300), finalized: true }],
    canonSnapshotId: 'snap-7',
    canonRevision: 7
  });
  assert.notEqual(changed.sourceHash, anchor.sourceHash); // 正文变 → hash 必变
  // 确定性：同输入同 hash
  assert.equal(baselineAnchor().sourceHash, anchor.sourceHash);
  // 显式尾文超长 → 截到 800；尾长超过 boundary 时 tailPosition 不为负
  const longTail = batch.captureAnchor({
    chapters: baselineChapters(), canonSnapshotId: 'snap-7', canonRevision: 7, tailText: 'a'.repeat(900)
  });
  assert.equal(longTail.tailText.length, 800);
  assert.equal(longTail.tailPosition, 0);
  const shortTail = batch.captureAnchor({
    chapters: baselineChapters(), canonSnapshotId: 'snap-7', canonRevision: 7, tailText: 'x'.repeat(100)
  });
  assert.equal(shortTail.tailText.length, 100);
  assert.equal(shortTail.tailPosition, 200); // 300 - 100
});

// —— planBatch ——

test('planBatch budgets are floor-divided, fields clipped to 160, first seam tail clipped to 800', () => {
  const anchor = baselineAnchor();
  const r = batch.planBatch(2, { seamTailChars: 800, canonDigestMaxTokens: 3500, fieldClipChars: 160 }, anchor);
  assert.equal(r.ok, true);
  assert.equal(r.plan.length, 2);
  assert.equal(r.plan[0].index, 1);
  assert.equal(r.plan[0].canonDigestBudget, 1750); // floor(3500/2)
  assert.equal(r.plan[1].canonDigestBudget, 1750);
  assert.equal(r.canonDigestTotal, 3500);
  // 首章 seam = anchor 尾文（300 字 ≤800）
  assert.equal(r.plan[0].seamTail.length, 300);
  assert.equal(r.plan[0].runtimeSeamFill, false);
  // 后续章尾文由运行时回填（未写出的章没有尾文可预取）
  assert.equal(r.plan[1].seamTail, '');
  assert.equal(r.plan[1].runtimeSeamFill, true);
  assert.equal(r.plan[0].prevChapterId, 'ch2');
  assert.equal(r.plan[1].prevChapterId, r.plan[0].targetChapterId);
  assert.equal(r.plan[0].targetChapterId, 'ch003'); // ch + padStart(3)：finalizedCount+1
  assert.equal(r.plan[1].targetChapterId, 'ch004');
});

test('planBatch clips oversized ids and seam tails to the configured limits', () => {
  const anchor = baselineAnchor();
  anchor.nextChapterIds = ['i'.repeat(200), 'j'.repeat(200)];
  anchor.tailText = 't'.repeat(900);
  const r = batch.planBatch(2, {}, anchor); // 用默认 800/3500/160
  assert.equal(r.plan[0].targetChapterId.length, 160); // 字段截 160
  assert.equal(r.plan[0].seamTail.length, 800); // seam 尾 ≤800
  assert.equal(r.plan[1].targetChapterId.length, 160);
  assert.equal(r.plan[0].canonDigestBudget, 1750);
});

test('planBatch fails closed without a ready anchor and rejects invalid batch size', () => {
  const r1 = batch.planBatch(3, {}, null);
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.plan, []);
  const r2 = batch.planBatch(3, {}, { ok: false, reason: 'no finalized chapters' });
  assert.equal(r2.ok, false);
  const r3 = batch.planBatch(0, {}, baselineAnchor());
  assert.equal(r3.ok, false);
  assert.equal(r3.plan.length, 0);
  const r3b = batch.planBatch('abc', {}, baselineAnchor());
  assert.equal(r3b.ok, false);
  const r3c = batch.planBatch(-2, {}, baselineAnchor());
  assert.equal(r3c.ok, false);
  const r4 = batch.planBatch(100, {}, baselineAnchor()); // N 超 64 → 钳到 64（显式上限，非补成合法值）
  assert.equal(r4.ok, true);
  assert.equal(r4.plan.length, 64);
  assert.equal(r4.plan[0].canonDigestBudget, Math.floor(3500 / 64));
});

// —— stateGate 七项逐项 ——

test('stateGate passes when all seven checks are clean', () => {
  const anchor = baselineAnchor();
  const gate = batch.stateGate(passView(anchor));
  assert.equal(gate.pass, true);
  assert.deepEqual(gate.blockers, []);
});

test('stateGate reports each of the seven checks individually', () => {
  const anchor = baselineAnchor();
  const cases = [
    [{ chapterFinalized: false }, 'gate1_not_finalized'],
    [{ stateProposalDone: false }, 'gate2_state_rebuild'],
    [{ rebuildTaskDone: false }, 'gate2_state_rebuild'],
    [{ memoryOutboxDone: false }, 'gate3_memory_outbox'],
    [{ openFailures: 2 }, 'gate4_open_failures'],
    [{ sourceHash: 'drifted' }, 'gate5_source_hash'],
    [{ canonRevision: 6 }, 'gate6_canon_version'],
    [{ canonSnapshotId: 'snap-8' }, 'gate6_canon_version'],
    [{ finalHash: 'other' }, 'gate7_hash_mismatch'],
    [{ bodyHash: '' }, 'gate7_hash_mismatch']
  ];
  for (const [patch, expectedId] of cases) {
    const view = Object.assign(passView(anchor), patch);
    const gate = batch.stateGate(view);
    assert.equal(gate.pass, false, 'should fail: ' + JSON.stringify(patch));
    assert.ok(gate.blockers.some(b => b.id === expectedId), 'blocker ' + expectedId + ' missing for ' + JSON.stringify(patch));
  }
  // 缺失 anchor 也 fail-closed
  const noAnchor = Object.assign(passView(anchor), { anchor: null });
  const g = batch.stateGate(noAnchor);
  assert.equal(g.pass, false);
  assert.ok(g.blockers.some(b => b.id === 'gate5_source_hash'));
  assert.ok(g.blockers.some(b => b.id === 'gate6_canon_version'));
});

test('consecutive revision reusing snapshot fails closed: same canon revision, body changed', () => {
  const anchor = baselineAnchor();
  // 连续修订：正文已变（ch1 加字），源快照 hash 漂移，但 canon snapshot/revision 复用旧值
  const revised = batch.captureAnchor({
    chapters: [{ id: 'ch1', body: '甲'.repeat(501), finalized: true }, { id: 'ch2', body: '乙'.repeat(300), finalized: true }],
    canonSnapshotId: 'snap-7',
    canonRevision: 7
  });
  const view = Object.assign(passView(anchor), { sourceHash: revised.sourceHash });
  const gate = batch.stateGate(view);
  assert.equal(gate.pass, false);
  assert.ok(gate.blockers.some(b => b.id === 'gate5_source_hash'));
});

// —— determineNextBatchAction ——

test('next batch action runs a chapter only when the previous gate passed', () => {
  const anchor = baselineAnchor();
  const gate = batch.stateGate(passView(anchor));
  const view = { taskStatus: 'running', plannedChapters: 4, completedChapters: 1, prevGate: gate };
  const d = batch.determineNextBatchAction(view, anchor);
  assert.equal(d.action, 'run_chapter');
  assert.equal(d.llmCalls, 1);
});

test('next batch action never runs a chapter while the previous gate has not passed', () => {
  const anchor = baselineAnchor();
  const brokenGate = batch.stateGate(Object.assign(passView(anchor), { memoryOutboxDone: false }));
  const scenarios = [
    { taskStatus: 'running', plannedChapters: 4, completedChapters: 1, prevGate: brokenGate },
    { taskStatus: 'paused', plannedChapters: 4, completedChapters: 0, prevGatePass: false },
    { taskStatus: 'idle', plannedChapters: 4, completedChapters: 0 }, // 无 gate 结果 → 视为未过
    { taskStatus: 'running', plannedChapters: 4, completedChapters: 1, prevGate: { pass: false, blockers: [{ id: 'gate4_open_failures', reason: 'x' }] } }
  ];
  for (const view of scenarios) {
    const d = batch.determineNextBatchAction(view, anchor);
    assert.notEqual(d.action, 'run_chapter', 'must not run chapter: ' + JSON.stringify(view));
    assert.equal(d.llmCalls, 0, 'llm calls must be 0 while gate not passed');
    assert.ok(d.action === 'wait_gate' || d.action === 'blocked');
  }
  // blockers 透传给调度方
  const d = batch.determineNextBatchAction(
    { taskStatus: 'running', plannedChapters: 4, completedChapters: 1, prevGate: brokenGate }, anchor);
  assert.equal(d.action, 'wait_gate');
  assert.ok(d.blockers.some(b => b.id === 'gate3_memory_outbox'));
});

test('next batch action blocks on hard failures, missing anchor, and completed batch', () => {
  const anchor = baselineAnchor();
  const gate = batch.stateGate(passView(anchor));
  const base = { taskStatus: 'running', plannedChapters: 4, completedChapters: 1, prevGate: gate };
  const aborted = batch.determineNextBatchAction(Object.assign({}, base, { taskStatus: 'aborted' }), anchor);
  assert.equal(aborted.action, 'blocked');
  assert.equal(aborted.llmCalls, 0);
  const crashed = batch.determineNextBatchAction(Object.assign({}, base, { taskStatus: 'crashed' }), anchor);
  assert.equal(crashed.action, 'blocked');
  const noAnchor = batch.determineNextBatchAction(base, null);
  assert.equal(noAnchor.action, 'blocked');
  assert.equal(noAnchor.llmCalls, 0);
  const done = batch.determineNextBatchAction(Object.assign({}, base, { completedChapters: 4 }), anchor);
  assert.equal(done.action, 'blocked');
  assert.match(done.reason, /batch complete/);
  assert.equal(batch.determineNextBatchAction(null, anchor).action, 'blocked');
});
