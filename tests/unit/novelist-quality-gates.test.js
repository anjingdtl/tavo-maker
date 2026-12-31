const test = require('node:test');
const assert = require('node:assert/strict');
const gates = require('../../src/renderer/novelist-quality-gates.js');

// 构造无重复正文：每个字符唯一（U+4E00 起顺排），滑窗 n-gram 全不重复。
const uniqueBody = n => Array.from({ length: n }, (_, i) => String.fromCharCode(0x4e00 + i)).join('');

test('countCjk 统计统一表意、扩展 A、兼容区与扩展 B（代理对）', () => {
  assert.equal(gates.countCjk('甲乙丙'), 3);
  assert.equal(gates.countCjk('a中b中'), 2);
  assert.equal(gates.countCjk('㐀'), 1);          // U+3400 扩展 A
  assert.equal(gates.countCjk('龰'), 1);          // U+FA64 兼容表意区
  assert.equal(gates.countCjk('𠀀𠀁'), 2);        // U+20000 扩展 B（代理对）
  assert.equal(gates.countCjk('🐶abc ,'), 0);
  assert.equal(gates.countCjk(null), 0);
});

test('token 估算：汉字 1 token，其余 4 字符折 1 token 向上取整', () => {
  assert.equal(gates.estimateTokens('甲乙丙'), 3);
  assert.equal(gates.estimateTokens('abcdefgh'), 2);
  assert.equal(gates.estimateTokens('甲abcd'), 2);
  assert.equal(gates.estimateTokens('甲ab'), 2);
  assert.equal(gates.estimateTokens(''), 0);
});

test('detectRepetition 滑窗统计：短文本为 0，重复合并 span', () => {
  const short = gates.detectRepetition('甲乙');
  assert.equal(short.ratio, 0);
  assert.deepEqual(short.spans, []);

  const unique = gates.detectRepetition(uniqueBody(1000));
  assert.equal(unique.ratio, 0);
  assert.equal(unique.spans.length, 0);

  const repeating = gates.detectRepetition('雨夜钟楼'.repeat(50));
  assert.ok(repeating.ratio > 0.15);
  assert.equal(repeating.spans.length, 1);
  assert.deepEqual(repeating.spans[0], { start: 0, end: 200 });

  const tail = gates.detectRepetition('甲乙甲乙', { ngram: 2 });
  // 4 字串有 3 个 2-gram（甲乙×2、乙甲×1）：ratio = (3-2)/3，重复合并成整段。
  assert.equal(tail.ratio, 1 / 3);
  assert.deepEqual(tail.spans, [{ start: 0, end: 4 }]);
});

test('detectRepetition 确定性：同输入两次结果完全一致', () => {
  const text = uniqueBody(300) + '雨夜钟楼'.repeat(30);
  const first = JSON.stringify(gates.detectRepetition(text));
  const second = JSON.stringify(gates.detectRepetition(text));
  assert.equal(first, second);
});

test('坍缩正文（汉字<1000）与空正文硬拦', () => {
  const collapsed = gates.localFinalGate({ body: uniqueBody(999) });
  assert.equal(collapsed.verdict, 'hard_block');
  assert.deepEqual(collapsed.reasons, ['body_collapse']);
  assert.ok(collapsed.hardReasons.includes('body_collapse'));

  const empty = gates.localFinalGate({ body: '   \n  ' });
  assert.equal(empty.verdict, 'hard_block');
  assert.deepEqual(empty.reasons, ['body_empty', 'body_collapse']);

  const pass = gates.localFinalGate({ body: uniqueBody(1000) });
  assert.equal(pass.verdict, 'pass');
  assert.deepEqual(pass.reasons, []);
});

test('finishReason=length 截断正文永不落库（硬拦）', () => {
  const gated = gates.localFinalGate({ body: uniqueBody(1000), finishReason: 'length' });
  assert.equal(gated.verdict, 'hard_block');
  assert.ok(gated.hardReasons.includes('finish_length'));
});

test('协议泄漏标记硬拦并回报命中标记', () => {
  const withCard = gates.localFinalGate({ body: `${uniqueBody(1000)}【设定】：冷峻` });
  assert.equal(withCard.verdict, 'hard_block');
  assert.ok(withCard.reasons.includes('protocol_leak'));
  assert.deepEqual(withCard.leakMarkers, ['【设定】']);

  const withSystem = gates.localFinalGate({ body: `${uniqueBody(1000)} SYSTEM: 你是小说家` });
  assert.ok(withSystem.hardReasons.includes('protocol_leak'));
  assert.ok(withSystem.leakMarkers.includes('SYSTEM:'));

  const clean = gates.localFinalGate({ body: uniqueBody(1000) });
  assert.equal(gates.detectProtocolLeak(clean.body).leaked, false);
});

test('两条桌面流水线使用的分隔符和编辑标签同属协议泄漏，普通叙事词不算', () => {
  for (const marker of ['---BEGIN---','---END---','【审阅编辑意见】','【事实核查结果】','【审阅意见】','【核查结果】']) {
    const result = gates.localFinalGate({ body: uniqueBody(1002) + '\n' + marker });
    assert.deepEqual(result.hardReasons, ['protocol_leak']);
    assert.deepEqual(result.leakMarkers, [marker]);
  }
  assert.equal(gates.detectProtocolLeak('她打开回信，里面夹着一张审阅意见和一份核查结果。').leaked, false);
});

test('修订标记未应用只在配合严重项时硬拦', () => {
  const severe = gates.localFinalGate({
    body: uniqueBody(1000),
    revisionApplied: false,
    issues: [{ id: 'f1', severity: 'blocking' }]
  });
  assert.equal(severe.verdict, 'hard_block');
  assert.ok(severe.hardReasons.includes('revision_not_applied'));

  const minorOnly = gates.localFinalGate({
    body: uniqueBody(1000),
    revisionApplied: false,
    issues: [{ id: 'f2', severity: 'warning' }]
  });
  assert.equal(minorOnly.verdict, 'advisory');
  assert.ok(minorOnly.advisoryReasons.includes('qa_advisory'));

  const applied = gates.localFinalGate({
    body: uniqueBody(1000),
    revisionApplied: true,
    issues: [{ id: 'f3', severity: 'error' }]
  });
  assert.equal(applied.verdict, 'advisory');
  assert.ok(applied.advisoryReasons.includes('qa_severe_advisory'));
});

test('n-gram 重复退化在正文达标时仍硬拦', () => {
  const degenerated = gates.localFinalGate({ body: uniqueBody(1000) + '雨夜钟楼'.repeat(60) });
  assert.equal(degenerated.verdict, 'hard_block');
  assert.deepEqual(degenerated.reasons, ['repetition_degeneration']);
  assert.ok(degenerated.repetitionRatio > 0.15);
});

test('篇幅超范围与 QA 非安全 finding 只 advisory 不否决', () => {
  const short = gates.localFinalGate({
    body: uniqueBody(1200),
    lengthRange: { minChars: 1400, maxChars: 2000 }
  });
  assert.equal(short.verdict, 'advisory');
  assert.ok(short.advisoryReasons.includes('length_out_of_range'));

  const inRange = gates.localFinalGate({
    body: uniqueBody(1500),
    lengthRange: { minChars: 1400, maxChars: 2000 }
  });
  assert.equal(inRange.verdict, 'pass');

  const qaMinor = gates.localFinalGate({
    body: uniqueBody(1000),
    issues: [{ id: 'f4', severity: 'warning' }, { id: 'f5', severity: 'info' }]
  });
  assert.equal(qaMinor.verdict, 'advisory');
});

test('硬拦优先于 advisory：混合场景 verdict 为 hard_block', () => {
  const mixed = gates.localFinalGate({
    body: uniqueBody(1000),
    finishReason: 'length',
    lengthRange: { minChars: 1200, maxChars: 2000 }
  });
  assert.equal(mixed.verdict, 'hard_block');
  assert.ok(mixed.hardReasons.includes('finish_length'));
  assert.ok(mixed.advisoryReasons.includes('length_out_of_range'));
  assert.ok(mixed.reasons.includes('finish_length'));
});

test('GATE_MANIFEST 是显式清单（≥13 项，四种分类齐全）', () => {
  assert.ok(gates.GATE_MANIFEST.length >= 13);
  const ids = gates.GATE_MANIFEST.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length, '门 id 不允许重复');
  for (const item of gates.GATE_MANIFEST) {
    assert.ok(['hard_block', 'advisory', 'merge', 'remove'].includes(item.disposition));
    assert.ok(item.name);
  }
  const hard = new Set(gates.GATE_MANIFEST.filter(item => item.disposition === 'hard_block').map(item => item.id));
  for (const must of ['frozen_context_fingerprint', 'mandatory_truth', 'finish_reason_length', 'body_collapse', 'protocol_leakage']) {
    assert.ok(hard.has(must), `硬拦红线项缺失：${must}`);
  }
  const advisory = new Set(gates.GATE_MANIFEST.filter(item => item.disposition === 'advisory').map(item => item.id));
  assert.ok(advisory.has('length_range'));
  assert.ok(advisory.has('qa_report_shape'));
  assert.ok(advisory.has('style_tone'));
  const merge = new Set(gates.GATE_MANIFEST.filter(item => item.disposition === 'merge').map(item => item.id));
  assert.ok(merge.has('final_candidate_authority'));
  const remove = new Set(gates.GATE_MANIFEST.filter(item => item.disposition === 'remove').map(item => item.id));
  assert.ok(remove.has('model_side_fingerprint'));
  assert.ok(remove.has('formatter_rescue_call'));
});

test('classifyFinding：清单查表，新项默认 advisory（门不能悄悄变硬拦）', () => {
  assert.equal(gates.classifyFinding('finish_reason_length'), 'hard_block');
  assert.equal(gates.classifyFinding({ id: 'body_collapse' }), 'hard_block');
  assert.equal(gates.classifyFinding({ gateId: 'length_range' }), 'advisory');
  assert.equal(gates.classifyFinding({ id: 'final_candidate_authority' }), 'merge');
  assert.equal(gates.classifyFinding({ id: 'model_side_fingerprint' }), 'remove');
  assert.equal(gates.classifyFinding('brand_new_gate'), 'advisory');
  assert.equal(gates.classifyFinding(null), 'advisory');
});

test('localFinalGate 确定性：同输入两次返回一致', () => {
  const input = {
    body: uniqueBody(1000) + '雨夜钟楼'.repeat(60),
    finishReason: 'stop',
    revisionApplied: true,
    issues: [{ id: 'f6', severity: 'warning' }],
    lengthRange: { minChars: 100, maxChars: 1500 }
  };
  assert.equal(JSON.stringify(gates.localFinalGate(input)), JSON.stringify(gates.localFinalGate(input)));
});
