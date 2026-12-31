const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const batch = require('../../src/renderer/novelist-batch.js');
const governor = require('../../src/renderer/novelist-governor.js');

const root = path.resolve(__dirname, '../..');
const novelist = fs.readFileSync(path.join(root, 'src/renderer/novelist.js'), 'utf8');

function anchorFixture() {
  return batch.captureAnchor({
    chapters: [
      { id: 'ch1', body: '第一章正文内容。', finalized: true },
      { id: 'ch2', body: '第二章正文内容。', finalized: true }
    ],
    canonSnapshotId: 'local-snapshot',
    canonRevision: 0
  });
}

test('captureAnchor is fail-closed without a finalized source', () => {
  assert.equal(batch.captureAnchor({ chapters: [] }).ok, false);
  assert.equal(batch.captureAnchor({ chapters: [{ id: 'a', body: 'x', finalized: false }] }).ok, false);
  assert.equal(batch.captureAnchor({}).ok, false);
  const ok = anchorFixture();
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.finalizedIds, ['ch1', 'ch2']);
  assert.equal(ok.lastFinalizedId, 'ch2');
});

test('planBatch rejects an invalid batch size instead of clamping it up', () => {
  assert.equal(batch.planBatch(0, {}, anchorFixture()).ok, false);
  assert.equal(batch.planBatch(-1, {}, anchorFixture()).ok, false);
  assert.equal(batch.planBatch(NaN, {}, anchorFixture()).ok, false);
  assert.equal(batch.planBatch(2, {}, null).ok, false);
  const ok = batch.planBatch(2, {}, anchorFixture());
  assert.equal(ok.ok, true);
  assert.equal(ok.plan.length, 2);
  assert.equal(ok.plan[0].canonDigestBudget, 1750);
});

test('stateGate blocks when any of the seven checks fails', () => {
  const anchor = anchorFixture();
  const passing = {
    anchor: { ok: true, ...anchor },
    chapterFinalized: true,
    stateProposalDone: true,
    rebuildTaskDone: true,
    memoryOutboxDone: true,
    openFailures: 0,
    sourceHash: anchor.sourceHash,
    canonSnapshotId: anchor.canonSnapshotId,
    canonRevision: anchor.canonRevision,
    bodyHash: 'h1',
    finalHash: 'h1'
  };
  assert.equal(batch.stateGate(passing).pass, true);

  const cases = [
    ['chapterFinalized', false],
    ['stateProposalDone', false],
    ['rebuildTaskDone', false],
    ['memoryOutboxDone', false]
  ];
  cases.forEach(([key, value]) => {
    const view = { ...passing, [key]: value };
    assert.equal(batch.stateGate(view).pass, false, key + ' should block');
  });

  // 源快照漂移（连续修订复用 snapshot）
  const drifted = batch.stateGate({ ...passing, sourceHash: 'other' });
  assert.equal(drifted.pass, false);
  assert.ok(drifted.blockers.some(b => b.id === 'gate5_source_hash'));

  // canon 版本漂移
  const canonDrift = batch.stateGate({ ...passing, canonRevision: 9 });
  assert.equal(canonDrift.pass, false);
  assert.ok(canonDrift.blockers.some(b => b.id === 'gate6_canon_version'));

  // 正文 hash 与定稿 hash 不一致
  const hashDrift = batch.stateGate({ ...passing, bodyHash: 'a', finalHash: 'b' });
  assert.equal(hashDrift.pass, false);
  assert.ok(hashDrift.blockers.some(b => b.id === 'gate7_hash_mismatch'));
});

test('a failed gate means the next chapter issues zero LLM calls', () => {
  const anchor = anchorFixture();
  const failed = batch.stateGate({ anchor: { ok: true, ...anchor } });
  const action = batch.determineNextBatchAction({
    taskStatus: 'running',
    plannedChapters: 3,
    completedChapters: 0,
    prevGate: failed
  }, { ok: true, ...anchor });
  assert.equal(action.action, 'wait_gate');
  assert.equal(action.llmCalls, 0);
});

test('a cleared gate with remaining chapters allows exactly one call', () => {
  const anchor = anchorFixture();
  const action = batch.determineNextBatchAction({
    taskStatus: 'running',
    plannedChapters: 3,
    completedChapters: 1,
    prevGate: { pass: true, blockers: [] }
  }, { ok: true, ...anchor });
  assert.equal(action.action, 'run_chapter');
  assert.equal(action.llmCalls, 1);
});

test('governor profiles stay independent per stage and contract', () => {
  const qa = governor.createProfile('qa', 'model-x', 'qa');
  const revision = governor.createProfile('revision', 'model-x', 'revision');
  assert.notEqual(qa.key, revision.key);
  let qaProfile = qa;
  for (let i = 0; i < 5; i++) qaProfile = governor.record(qaProfile, { wire: 2000, used: 500, completed: true, outcome: 'ok' });
  assert.ok(qaProfile.state === 'ACTIVE' || qaProfile.state === 'PROBATION');
  // QA 的学习结果不会影响 revision
  assert.equal(revision.state, 'BOOTSTRAP_SAFE');
  assert.equal(revision.recommendedScale, 1);
});

test('governor only exposes numeric governance, never request creation', () => {
  const exported = Object.keys(governor).filter(key => key !== 'CONSTANTS');
  exported.forEach(key => {
    assert.equal(typeof governor[key], 'function');
  });
  // 治理只改数值：不提供任何「造请求」的面
  assert.deepEqual(exported.sort(), ['createProfile', 'profileKey', 'record', 'wireMaxTokens']);
  ['request', 'queue', 'dispatch', 'send', 'buildRequest', 'enqueue'].forEach(word => {
    assert.ok(!exported.some(key => key.toLowerCase().includes(word)), `${word} must not be exposed`);
  });
});

test('novelist.js wires the governor with the scale range, not the base value', () => {
  // 硬上限必须是 base × SCALE_MAX，否则学习曲线永远被钳回原值
  assert.match(novelist, /wireMaxTokens\(profile, base, Math\.floor\(base \* scaleMax\)\)/);
  assert.match(novelist, /SCALE_MAX \|\| 2\.5/);
  assert.match(novelist, /SCALE_MIN \|\| 0\.75/);
});

test('novelist.js blocks a batch chapter when the state gate fails', () => {
  assert.match(novelist, /if \(!gate\.pass \|\| action\.action !== 'run_chapter'\)/);
  assert.match(novelist, /nv\.batchState\.mode = 'blocked'/);
});

test('novelist.js pins the batch source anchor so new chapters do not count as drift', () => {
  // 源快照只锚定批量开始时已存在的章节
  assert.match(novelist, /anchor\.finalizedIds/);
  assert.match(novelist, /filter\(c => pinned\.includes\(c\.id\)\)/);
});
