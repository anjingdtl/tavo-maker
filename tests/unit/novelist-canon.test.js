const test = require('node:test');
const assert = require('node:assert/strict');
const canon = require('../../src/renderer/novelist-canon.js');

// 测试夹具：一条治理字段齐全的事实与匹配的证据链接。
function mkFact(id, kind, overrides) {
  return Object.assign({
    id,
    projectId: 1,
    snapshotId: 'snap1',
    analysisRunId: 'run1',
    validFromPosition: 0,
    reviewStatus: 'pending',
    constraintLevel: 'reference',
    charStart: 0,
    charEnd: 4,
    quotePreview: '原文片段',
    canonicalName: 'name' + id,
    summary: 'summary' + id,
    kind
  }, overrides || {});
}

function mkLink(factId, ownerType, overrides) {
  return Object.assign({
    evidenceId: 100 + factId,
    ownerType,
    ownerId: factId,
    snapshotId: 'snap1',
    analysisRunId: 'run1'
  }, overrides || {});
}

test('事实类别枚举为 8 类且冻结', () => {
  assert.deepEqual(canon.FACT_KINDS, [
    'world_rule', 'character', 'state', 'relationship',
    'plot_thread', 'experience', 'knowledge', 'timeline_event'
  ]);
  assert.ok(Object.isFrozen(canon.FACT_KINDS));
  assert.deepEqual(canon.REVIEW_STATUSES, ['pending', 'confirmed', 'locked', 'ignored', 'superseded']);
  assert.deepEqual(canon.CONSTRAINT_LEVELS, ['hard', 'strong', 'reference']);
});

test('coerceFact 通过合法事实并把非法枚举归入保守默认', () => {
  const r = canon.coerceFact({
    id: 1, projectId: 1, snapshotId: 'snap1', analysisRunId: 'run1',
    validFromPosition: 3, reviewStatus: '贯穿全书的叙事线', constraintLevel: '很强',
    charStart: 0, charEnd: 4, quotePreview: '原文片段',
    kind: 'plot_thread', canonicalName: '林凡', summary: '主角登场'
  });
  assert.equal(r.ok, true);
  assert.equal(r.fact.reviewStatus, 'pending');
  assert.equal(r.fact.constraintLevel, 'reference');
  assert.ok(r.coerced.includes('reviewStatus_fallback_pending'));
  assert.ok(r.coerced.includes('constraintLevel_fallback_reference'));
});

test('coerceFact 截断超长字符串字段到 160 码元', () => {
  const long = '甲'.repeat(200);
  const r = canon.coerceFact({
    id: 2, projectId: 1, snapshotId: 'snap1', analysisRunId: 'run1',
    validFromPosition: 0, reviewStatus: 'confirmed', constraintLevel: 'hard',
    charStart: 0, charEnd: 4, quotePreview: long,
    kind: 'world_rule', canonicalName: '规则', summary: long
  });
  assert.equal(r.ok, true);
  assert.equal(r.fact.quotePreview.length, 160);
  assert.equal(r.fact.summary.length, 160);
  assert.ok(r.coerced.includes('quotePreview_truncated'));
  assert.ok(r.coerced.includes('summary_truncated'));
});

test('coerceFact 拒绝非 SafeInteger 数值与非法 kind', () => {
  const r1 = canon.coerceFact({
    id: 1.5, projectId: 1, snapshotId: 's', analysisRunId: 'r',
    validFromPosition: 0, reviewStatus: 'pending', constraintLevel: 'hard',
    charStart: 0, charEnd: 4, quotePreview: 'x', kind: 'character',
    canonicalName: 'a', summary: 'b'
  });
  assert.equal(r1.ok, false);
  assert.equal(r1.fact, null);
  assert.ok(r1.errors.includes('id_not_safe_integer'));

  const r2 = canon.coerceFact({
    id: 1, projectId: 1, snapshotId: 's', analysisRunId: 'r',
    validFromPosition: 0, reviewStatus: 'pending', constraintLevel: 'hard',
    charStart: 0, charEnd: Number.MAX_SAFE_INTEGER + 1, quotePreview: 'x',
    kind: 'character', canonicalName: 'a', summary: 'b'
  });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.includes('charEnd_not_safe_integer'));

  const r3 = canon.coerceFact({
    id: 1, projectId: 1, snapshotId: 's', analysisRunId: 'r',
    validFromPosition: 0, reviewStatus: 'pending', constraintLevel: 'hard',
    charStart: 0, charEnd: 4, quotePreview: 'x', kind: '金手指',
    canonicalName: 'a', summary: 'b'
  });
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.includes('kind_invalid'));

  assert.equal(canon.coerceFact(null).ok, false);
  assert.equal(canon.coerceFact([]).ok, false);
});

test('证据回读一致时放行', () => {
  const src = '林凡握剑，雨夜登钟楼。';
  const r = canon.validateEvidence(
    { charStart: 0, charEnd: 2, quotePreview: '林凡' }, src, src.length
  );
  assert.equal(r.ok, true);
  assert.equal(r.reason, null);
});

test('证据回读与 quotePreview 不匹配时拒收', () => {
  const src = '林凡握剑，雨夜登钟楼。';
  const r = canon.validateEvidence(
    { charStart: 3, charEnd: 5, quotePreview: '林凡' }, src, src.length
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'quote_mismatch');
});

test('quotePreview 去首尾空白后参与回读匹配', () => {
  const src = '林凡握剑，雨夜登钟楼。';
  const r = canon.validateEvidence(
    { charStart: 0, charEnd: 2, quotePreview: '  林凡  ' }, src, src.length
  );
  assert.equal(r.ok, true);
});

test('charEnd 越过续写边界判 future_leakage 直接拒', () => {
  const src = '林凡握剑，雨夜登钟楼。未来章节原文原文';
  // 证据内容本身在原文中真实存在，但区间越过 boundary，仍必须拒收。
  const r = canon.validateEvidence(
    { charStart: 2, charEnd: 14, quotePreview: '握剑，雨夜登钟楼。未来章节' }, src, 10
  );
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'future_leakage');
});

test('证据范围负数/倒序/越界一律拒收', () => {
  const src = '林凡握剑，雨夜登钟楼。';
  assert.equal(canon.validateEvidence({ charStart: -1, charEnd: 2, quotePreview: '林凡' }, src, src.length).reason, 'invalid_range');
  assert.equal(canon.validateEvidence({ charStart: 2, charEnd: 2, quotePreview: '林凡' }, src, src.length).reason, 'invalid_range');
  assert.equal(canon.validateEvidence({ charStart: 2, charEnd: 1, quotePreview: '林凡' }, src, src.length).reason, 'invalid_range');
  assert.equal(canon.validateEvidence({ charStart: 0, charEnd: src.length + 3, quotePreview: '林凡' }, src, src.length + 10).reason, 'out_of_range');
  assert.equal(canon.validateEvidence({ charStart: 0, charEnd: 2, quotePreview: '   ' }, src, src.length).reason, 'missing_quote');
  assert.equal(canon.validateEvidence({ charStart: 0.5, charEnd: 2, quotePreview: '林凡' }, src, src.length).reason, 'invalid_range');
});

test('normalizeName 去空白标点并小写', () => {
  assert.equal(canon.normalizeName(' 老 林 '), '老林');
  assert.equal(canon.normalizeName('林·凡'), '林凡');
  assert.equal(canon.normalizeName('Ｔｏｍ'), 'tom');
  assert.equal(canon.normalizeName(null), '');
});

test('实体索引同名指向两人时整名剔除（宁缺勿错）', () => {
  const r = canon.buildEntityResolver([
    { canonicalId: 1, name: '林凡', aliases: [] },
    { canonicalId: 2, name: '林凡', aliases: [] }
  ]);
  assert.equal(r.index.has('林凡'), false);
  assert.deepEqual(r.resolve('林凡来了'), []);
});

test('共享别名同样剔除，唯一别名正常命中', () => {
  const r = canon.buildEntityResolver([
    { canonicalId: 1, name: '甲', aliases: ['师兄'] },
    { canonicalId: 2, name: '乙', aliases: ['师兄'] },
    { canonicalId: 2, name: '小乙', aliases: [] }
  ]);
  assert.equal(r.index.has('师兄'), false);
  assert.deepEqual(r.resolve('师兄来了'), []);
  assert.deepEqual(r.resolve('小乙来了'), [{ canonicalId: 2, name: '小乙', start: 0, end: 2 }]);
});

test('最长匹配优先且占用区间防歧义', () => {
  const r = canon.buildEntityResolver([
    { canonicalId: 1, name: '队长', aliases: [] },
    { canonicalId: 2, name: '长', aliases: [] }
  ]);
  const hits = r.resolve('李队长很忙');
  // 「队长」占住 [1,3)，「长」的首次出现落在同一区间内被拒绝，不得双命中。
  assert.deepEqual(hits, [{ canonicalId: 1, name: '队长', start: 1, end: 3 }]);
});

test('最长匹配在独立区间仍可命中短名', () => {
  const r = canon.buildEntityResolver([
    { canonicalId: 1, name: '队长', aliases: [] },
    { canonicalId: 2, name: '长', aliases: [] }
  ]);
  const hits = r.resolve('队长与长都忙碌');
  assert.deepEqual(hits, [
    { canonicalId: 1, name: '队长', start: 0, end: 2 },
    { canonicalId: 2, name: '长', start: 3, end: 4 }
  ]);
});

test('去重按 (kind, 归一化名称, 归一化摘要) 合并并保留最新快照', () => {
  const d1 = mkFact(1, 'character', { canonicalName: '林凡', summary: '少年剑客', validFromPosition: 0 });
  const d2 = mkFact(2, 'character', { canonicalName: ' 林凡 ', summary: '少年 剑客', validFromPosition: 5 });
  const d3 = mkFact(3, 'world_rule', { canonicalName: '', summary: '少年剑客', validFromPosition: 0 });
  const out = canon.dedupeFacts([d1, d2, d3]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map(f => f.id), [2, 3]);
});

test('去重在相同快照位置取更大 id，且输出保持原相对顺序', () => {
  const d1 = mkFact(7, 'plot_thread', { canonicalName: 'A线', summary: '主线', validFromPosition: 2 });
  const d2 = mkFact(3, 'plot_thread', { canonicalName: 'a线', summary: ' 主线', validFromPosition: 2 });
  const out = canon.dedupeFacts([d2, d1]);
  assert.deepEqual(out.map(f => f.id), [7]);
});

test('五维门全维达标放行', () => {
  const facts = [
    mkFact(1, 'character'), mkFact(2, 'world_rule'), mkFact(3, 'relationship'),
    mkFact(4, 'plot_thread'), mkFact(5, 'experience')
  ];
  const links = facts.map(f => mkLink(f.id, canon.KIND_TO_DIMENSION && canon.DIMENSION_OWNER[canon.KIND_TO_DIMENSION[f.kind]].ownerType));
  const g = canon.fiveDimGate(facts, { runId: 'run1', snapshotId: 'snap1', links });
  assert.equal(g.pass, true);
  assert.deepEqual(g.missing, []);
  assert.deepEqual(g.counts, { characters: 1, worldRules: 1, relationships: 1, plotThreads: 1, experiences: 1 });
});

test('五维门孤儿事实（无证据链接）不计数', () => {
  const facts = [
    mkFact(1, 'world_rule'), mkFact(2, 'world_rule'), mkFact(3, 'world_rule'),
    mkFact(4, 'character'), mkFact(5, 'relationship'), mkFact(6, 'plot_thread'), mkFact(7, 'experience')
  ];
  const links = [
    mkLink(1, 'world_rule'), mkLink(2, 'world_rule'),
    mkLink(4, 'character'), mkLink(5, 'relationship'), mkLink(6, 'plot_thread'), mkLink(7, 'experience')
  ];
  // 事实 3 是孤儿（evidence-resolution 被丢弃后仅落行），不得计入。
  const g = canon.fiveDimGate(facts, { runId: 'run1', snapshotId: 'snap1', links });
  assert.equal(g.counts.worldRules, 2);
  assert.equal(g.pass, true);
  const orphanGate = canon.fiveDimGate([mkFact(1, 'world_rule')], { runId: 'run1', snapshotId: 'snap1', links: [] });
  assert.equal(orphanGate.counts.worldRules, 0);
  assert.equal(orphanGate.pass, false);
  assert.ok(orphanGate.missing.includes('worldRules'));
});

test('五维门 owner_type 错配、superseded/ignored、跨 run/snapshot 全部排除', () => {
  const f = mkFact(1, 'world_rule');
  const gates = [
    canon.fiveDimGate([f], { runId: 'run1', snapshotId: 'snap1', links: [mkLink(1, 'character')] }),
    canon.fiveDimGate([mkFact(2, 'world_rule', { reviewStatus: 'superseded' })],
      { runId: 'run1', snapshotId: 'snap1', links: [mkLink(2, 'world_rule')] }),
    canon.fiveDimGate([mkFact(3, 'world_rule', { reviewStatus: 'ignored' })],
      { runId: 'run1', snapshotId: 'snap1', links: [mkLink(3, 'world_rule')] }),
    canon.fiveDimGate([mkFact(4, 'world_rule', { analysisRunId: 'run2' })],
      { runId: 'run1', snapshotId: 'snap1', links: [mkLink(4, 'world_rule', { analysisRunId: 'run2' })] }),
    canon.fiveDimGate([mkFact(5, 'world_rule', { snapshotId: 'snapX' })],
      { runId: 'run1', snapshotId: 'snap1', links: [mkLink(5, 'world_rule', { snapshotId: 'snapX' })] })
  ];
  for (const g of gates) {
    assert.equal(g.counts.worldRules, 0);
    assert.ok(g.missing.includes('worldRules'));
  }
});

test('补扫计划只针对缺失维度且最多 2 轮', () => {
  const p1 = canon.planRescan(['worldRules', 'experiences'], 0, { maxRounds: 2 });
  assert.deepEqual(p1.targets.map(t => t.dimension), ['worldRules', 'experiences']);
  assert.deepEqual(p1.targets.map(t => t.requestGroup), ['world_plot', 'character_state']);
  assert.equal(p1.allowed, true);

  const p2 = canon.planRescan(['worldRules', 'experiences'], 2, { maxRounds: 2 });
  assert.equal(p2.allowed, false);
  assert.equal(p2.targets.length, 2);

  const p3 = canon.planRescan([], 0, { maxRounds: 2 });
  assert.equal(p3.allowed, false);
  assert.deepEqual(p3.targets, []);

  // 去重且按声明顺序输出，防无界消耗。
  const p4 = canon.planRescan(['characters', 'characters', 'worldRules'], 1);
  assert.deepEqual(p4.targets.map(t => t.dimension), ['characters', 'worldRules']);
  assert.equal(p4.allowed, true);
});

test('renderFactsBlock 过滤 validFrom 与 pending，confirmed 优先、hard>strong>reference', () => {
  const facts = [
    mkFact(1, 'character', { canonicalName: '林凡', summary: '主角', constraintLevel: 'strong', reviewStatus: 'confirmed', validFromPosition: 0 }),
    mkFact(2, 'world_rule', { canonicalName: '灵气', summary: '修炼规则', constraintLevel: 'hard', reviewStatus: 'locked', validFromPosition: 0 }),
    mkFact(3, 'relationship', { canonicalName: '苏婉', summary: '师徒', constraintLevel: 'reference', reviewStatus: 'confirmed', validFromPosition: 1 }),
    mkFact(4, 'plot_thread', { constraintLevel: 'hard', reviewStatus: 'pending', validFromPosition: 0 }),
    mkFact(5, 'experience', { constraintLevel: 'hard', reviewStatus: 'confirmed', validFromPosition: 40 })
  ];
  const r = canon.renderFactsBlock(facts, 10, { budgetTokens: 4000 });
  // 4 是 pending、5 的 validFromPosition>10，都不进块；confirmed 先于 locked，
  // 同级内 hard > strong > reference。
  assert.deepEqual(r.includedIds, [1, 3, 2]);
  assert.deepEqual(r.dropped, []);
  assert.ok(r.text.startsWith('[strong][character] 林凡: 主角'));
  assert.ok(r.text.includes('[reference][relationship] 苏婉: 师徒'));
  assert.ok(r.text.includes('[hard][world_rule] 灵气: 修炼规则'));
  assert.ok(r.estimatedTokens > 0);
});

test('renderFactsBlock 超预算丢弃并记入 dropped', () => {
  const facts = [
    mkFact(1, 'character', { canonicalName: '林凡', summary: '主角登场于雨夜', constraintLevel: 'hard', reviewStatus: 'confirmed' }),
    mkFact(2, 'world_rule', { canonicalName: '灵气', summary: '修炼规则细则', constraintLevel: 'strong', reviewStatus: 'confirmed' })
  ];
  const full = canon.renderFactsBlock(facts, 10, { budgetTokens: 4000 });
  assert.deepEqual(full.includedIds, [1, 2]);
  const tight = canon.renderFactsBlock(facts, 10, { budgetTokens: full.estimatedTokens - 1 });
  assert.equal(tight.includedIds.length, 1);
  assert.ok(tight.dropped.includes(2));
  assert.ok(tight.estimatedTokens <= full.estimatedTokens - 1);
});

test('renderFactsBlock estimatedTokens 与文本自洽', () => {
  const facts = [mkFact(1, 'character', { canonicalName: '林凡', summary: '主角', reviewStatus: 'confirmed', quotePreview: '原文片段' })];
  const r = canon.renderFactsBlock(facts, 10, { budgetTokens: 4000 });
  assert.equal(r.estimatedTokens, canon.estimateTokens(r.text));
});

test('token 估算为 cjkCount + ceil(nonCjk/4)', () => {
  assert.equal(canon.estimateTokens('甲乙丙'), 3);
  assert.equal(canon.estimateTokens('abcd'), 1);
  assert.equal(canon.estimateTokens('abcde'), 2);
  assert.equal(canon.estimateTokens('甲乙 abcd'), 4); // cjk=2, 非cjk=5 → ceil(5/4)=2
  assert.equal(canon.estimateTokens(''), 0);
});

test('确定性：同输入两次调用字节级一致', () => {
  const facts = [
    mkFact(1, 'character', { canonicalName: '林凡', summary: '主角', reviewStatus: 'confirmed', constraintLevel: 'strong', validFromPosition: 0 }),
    mkFact(2, 'world_rule', { canonicalName: '灵气', summary: '规则', reviewStatus: 'locked', constraintLevel: 'hard', validFromPosition: 1 }),
    mkFact(3, 'character', { canonicalName: '苏婉', summary: '徒弟', reviewStatus: 'confirmed', constraintLevel: 'hard', validFromPosition: 0 })
  ];
  const opts = { runId: 'run1', snapshotId: 'snap1', links: facts.map(f => mkLink(f.id, 'character')) };
  const g1 = canon.fiveDimGate(facts, opts);
  const g2 = canon.fiveDimGate(facts.slice().reverse(), opts);
  assert.equal(JSON.stringify(g1), JSON.stringify(g2));

  const r1 = canon.renderFactsBlock(facts, 10, { budgetTokens: 300 });
  const r2 = canon.renderFactsBlock(facts.slice().reverse(), 10, { budgetTokens: 300 });
  assert.equal(r1.text, r2.text);
  assert.deepEqual(r1.includedIds, r2.includedIds);

  const resolver = canon.buildEntityResolver([
    { canonicalId: 2, name: '长', aliases: [] },
    { canonicalId: 1, name: '队长', aliases: [] }
  ]);
  assert.equal(JSON.stringify(resolver.resolve('李队长与长')), JSON.stringify(resolver.resolve('李队长与长')));
});
