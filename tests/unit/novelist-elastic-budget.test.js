const test = require('node:test');
const assert = require('node:assert/strict');
const budget = require('../../src/renderer/novelist-elastic-budget.js');

// 基线输入：C=1000 → soft=800，burstTop=950，burst 区=150，自动借上限=floor(150×0.75)=112。
const baselineModules = [
  { id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 600 },
  { id: 'o1', mandatory: false, priority: 10, relevance: 0.9, need: 500 },
  { id: 'o2', mandatory: false, priority: 5, relevance: 0.5, need: 200 }
];

test('mandatory modules get full need first and stay intact through every step', () => {
  const r = budget.allocate(baselineModules, 1000);
  assert.equal(r.status, 'ok');
  // s2 保底：m1 拿满 need=600。
  assert.equal(r.allocations.m1, 600);
  // s3 baseMin = min(need, floor(800/2)) = 400，软池剩 200 全给最高分 o1；s7 自动借 112。
  assert.equal(r.allocations.o1, 312);
  assert.equal(r.allocations.o2, 0);
  assert.equal(r.totalAllocated, 912);
  assert.ok(r.notes.some(n => n.startsWith('s2 保底 m1 +600')));
  assert.ok(r.notes.some(n => n.startsWith('s7 借入 o1 +112')));
});

test('burst borrowing is gated by relevance ≥ 0.7 and capped at 75% of the burst band', () => {
  const r = budget.allocate(baselineModules, 1000);
  const burstBand = r.burstTop - r.softPool; // 950-800=150
  const borrowed = r.allocations.o1 - 200; // 312 减去软池内的 200
  assert.equal(burstBand, 150);
  assert.equal(borrowed, Math.floor(burstBand * 0.75));
  // o2 relevance 0.5 < 0.7：一分 burst 都不能借。
  assert.equal(r.allocations.o2, 0);
  assert.ok(!r.notes.some(n => n.startsWith('s7 借入 o2')));

  // 单独验证：relevance 0.6 的模块在软池吃满后借不到 burst。
  const r2 = budget.allocate([
    { id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 100 },
    { id: 'o1', mandatory: false, priority: 10, relevance: 0.6, need: 700 }
  ], 1000);
  assert.equal(r2.allocations.o1, 700); // 软池剩余 700 全给它，burst 一分不借
  assert.equal(r2.totalAllocated, 800);
  assert.ok(!r2.notes.some(n => n.startsWith('s7 借入 o1')));
});

test('above 95 percent only optional shrinks, mandatory is never touched by shrink', () => {
  // softRatio=1.0 制造软池吃满、总量 1000 > 95%·1000=950 的局面。
  const r = budget.allocate([
    { id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 700 },
    { id: 'o1', mandatory: false, priority: 10, relevance: 0.9, need: 400 },
    { id: 'o2', mandatory: false, priority: 1, relevance: 0.2, need: 300 }
  ], 1000, { softRatio: 1.0, burstRatio: 0.95 });
  assert.equal(r.allocations.m1, 700); // mandatory 永不进 optional 收缩
  assert.equal(r.allocations.o1, 250); // 高分 optional 少削
  assert.equal(r.allocations.o2, 0); // 低分 optional 先削到 0
  assert.equal(r.totalAllocated, 950);
  const trims = r.notes.filter(n => n.startsWith('s8 收缩 optional'));
  assert.ok(trims.length > 0);
  assert.ok(trims.every(n => !n.includes('m1')));
});

test('mandatory exceeding the hard limit reports blocked and keeps its allocations', () => {
  const r = budget.allocate([
    { id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 400 },
    { id: 'm2', mandatory: true, priority: 5, relevance: 1, need: 300 },
    { id: 'o1', mandatory: false, priority: 8, relevance: 0.9, need: 100 }
  ], 500);
  assert.equal(r.status, 'blocked'); // mandatory 700 > C 500
  assert.equal(r.allocations.m1, 400);
  assert.equal(r.allocations.m2, 300);
  assert.equal(r.allocations.o1, 0);
  assert.ok(r.notes.some(n => n.startsWith('s2 保底 m1 +400')));
  assert.ok(r.notes.some(n => n.includes('mandatory超出硬限')));
  assert.ok(r.notes.at(-1).startsWith('s10 状态判定 status=blocked'));
});

test('same input produces byte-identical output for allocate and hierarchicalAllocate', () => {
  const a = budget.allocate(baselineModules, 1000);
  const b = budget.allocate(baselineModules, 1000);
  assert.equal(JSON.stringify(a), JSON.stringify(b));

  const blocks = {
    storyState: { softTarget: 300, priority: 9, relevance: 0.9, elasticCeiling: 400, need: 300 },
    resources: { softTarget: 300, priority: 8, relevance: 0.85, elasticCeiling: 500, need: 500 },
    slidingWindow: { softTarget: 200, priority: 6, relevance: 0.7, elasticCeiling: 300, need: 100 },
    episodic: { softTarget: 200, priority: 4, relevance: 0.6, elasticCeiling: 200, need: 100 }
  };
  assert.equal(JSON.stringify(budget.hierarchicalAllocate(blocks, 1000)),
    JSON.stringify(budget.hierarchicalAllocate(blocks, 1000)));
});

test('hierarchical release feeds the global pool and borrowing runs to elastic ceiling', () => {
  const blocks = {
    storyState: { softTarget: 300, priority: 9, relevance: 0.9, elasticCeiling: 400, need: 300 },
    resources: { softTarget: 300, priority: 8, relevance: 0.85, elasticCeiling: 500, need: 500 },
    slidingWindow: { softTarget: 200, priority: 6, relevance: 0.7, elasticCeiling: 300, need: 100 },
    episodic: { softTarget: 200, priority: 4, relevance: 0.6, elasticCeiling: 200, need: 100 }
  };
  const r = budget.hierarchicalAllocate(blocks, 1000);
  // slidingWindow/episodic 需求低于 softTarget，各释放 100 进全局池。
  assert.equal(r.released, 200);
  // resources 缺口 200 按 priority×relevance 借满，到 elasticCeiling=500 为止。
  assert.deepEqual(r.alloc, { storyState: 300, resources: 500, slidingWindow: 100, episodic: 100 });
  assert.deepEqual(r.borrowLog, [{ block: 'resources', tokens: 200, poolLeft: 0 }]);
  assert.equal(r.alloc.storyState + r.alloc.resources + r.alloc.slidingWindow + r.alloc.episodic, 1000);
});

test('hierarchical borrowing stops at the elastic ceiling', () => {
  const blocks = {
    storyState: { softTarget: 300, priority: 9, relevance: 0.9, elasticCeiling: 400, need: 300 },
    resources: { softTarget: 300, priority: 8, relevance: 0.85, elasticCeiling: 420, need: 500 },
    slidingWindow: { softTarget: 200, priority: 6, relevance: 0.7, elasticCeiling: 300, need: 100 },
    episodic: { softTarget: 200, priority: 4, relevance: 0.6, elasticCeiling: 200, need: 100 }
  };
  const r = budget.hierarchicalAllocate(blocks, 1000);
  assert.equal(r.alloc.resources, 420); // 借到 ceiling 就停
  assert.equal(r.borrowLog[0].tokens, 120); // 只借 120，不是 200
  assert.equal(r.poolLeft, 80); // 池剩 80 无人可借
  assert.ok(r.totalAllocated <= 1000);
});

test('resources board grant is split by item-level competition reusing allocate', () => {
  const blocks = {
    storyState: { softTarget: 100, priority: 5, relevance: 0.8, elasticCeiling: 100, need: 100 },
    resources: {
      softTarget: 400, priority: 10, relevance: 0.9, elasticCeiling: 400, need: 400,
      items: [
        { id: 'i1', mandatory: true, priority: 10, relevance: 1, need: 100 },
        { id: 'i2', mandatory: false, priority: 10, relevance: 0.9, need: 200 },
        { id: 'i3', mandatory: false, priority: 1, relevance: 0.3, need: 300 }
      ]
    },
    slidingWindow: { softTarget: 100, priority: 6, relevance: 0.7, elasticCeiling: 100, need: 50 },
    episodic: { softTarget: 100, priority: 4, relevance: 0.6, elasticCeiling: 100, need: 50 }
  };
  const r = budget.hierarchicalAllocate(blocks, 600);
  assert.equal(r.alloc.resources, 400);
  assert.ok(r.resourceItems, '资源块带 items 时应返回条目级分配结果');
  assert.equal(r.resourceItems.status, 'ok');
  // 条目级：i1 mandatory 100 保底；i2 软池 160 + burst 借 40（r0.9）；i3 r0.3 借不到。
  assert.deepEqual(r.resourceItems.allocations, { i1: 100, i2: 200, i3: 60 });
  const sum = Object.values(r.resourceItems.allocations).reduce((s, v) => s + v, 0);
  assert.ok(sum <= r.alloc.resources, '条目分配总和不得超过资源块授权');
  assert.ok(r.resourceItems.notes.some(n => n.startsWith('s7 借入 i2 +40')));
  assert.ok(!r.resourceItems.notes.some(n => n.startsWith('s7 借入 i3')));
});

test('hierarchical handles missing blocks defensively', () => {
  const r = budget.hierarchicalAllocate({
    resources: { softTarget: 50, priority: 10, relevance: 1, elasticCeiling: 50, need: 50 }
  }, 100);
  assert.deepEqual(r.alloc, { storyState: 0, resources: 50, slidingWindow: 0, episodic: 0 });
  assert.equal(r.released, 0);
  assert.deepEqual(r.borrowLog, []);
  assert.equal(r.totalAllocated, 50);
});

test('duplicate module ids keep the first occurrence', () => {
  const r = budget.allocate([
    { id: 'x', mandatory: true, priority: 10, relevance: 1, need: 100 },
    { id: 'x', mandatory: false, priority: 1, relevance: 1, need: 500 }
  ], 1000);
  assert.equal(r.allocations.x, 100); // 首个（mandatory）生效
  assert.ok(r.notes.some(n => n.startsWith('s1 去重')));
});

test('invariants hold across sampled inputs and notes keep fixed step order', () => {
  const cases = [
    { C: 100, modules: [{ id: 'm', mandatory: true, priority: 1, relevance: 1, need: 150 }] },
    { C: 0, modules: [] },
    { C: 10, modules: [{ id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 10 }] },
    {
      C: 2000,
      modules: [
        { id: 'm1', mandatory: true, priority: 10, relevance: 1, need: 500 },
        { id: 'm2', mandatory: true, priority: 1, relevance: 0.1, need: 200 },
        { id: 'o1', mandatory: false, priority: 10, relevance: 0.7, need: 800 },
        { id: 'o2', mandatory: false, priority: 3, relevance: 0.9, need: 300 },
        { id: 'o3', mandatory: false, priority: 8, relevance: 0.2, need: 600 },
        { id: 'o4', mandatory: false, priority: 5, relevance: 0.7, need: 1000 }
      ]
    },
    { C: 300, modules: [{ id: 'x', mandatory: false, priority: 10, relevance: 0.8, need: 500 }] }
  ];
  for (const c of cases) {
    const r = budget.allocate(c.modules, c.C);
    const byId = new Map(c.modules.map(m => [m.id, m]));
    const mandatoryTotal = c.modules.filter(m => m.mandatory).reduce((s, m) => s + m.need, 0);
    assert.equal(r.status, mandatoryTotal > c.C ? 'blocked' : 'ok');
    for (const id in r.allocations) {
      assert.ok(r.allocations[id] >= 0, '分配非负');
      assert.ok(r.allocations[id] <= byId.get(id).need, '分配不超 need');
      if (byId.get(id).mandatory) {
        assert.equal(r.allocations[id], byId.get(id).need, 'mandatory 恒为 full need');
      }
    }
    if (r.status === 'ok') {
      assert.ok(r.totalAllocated <= c.C, 'ok 状态总量不超 C');
    }
    assert.ok(r.notes[0].startsWith('s1'), 'notes 首条是 s1');
    assert.ok(r.notes.at(-1).startsWith('s10'), 'notes 末条是 s10');
    assert.equal(JSON.stringify(r), JSON.stringify(budget.allocate(c.modules, c.C)));
  }
  // 手工推导的大样本结果（确定性注水）：
  const big = budget.allocate(cases[3].modules, 2000);
  // 软池 1600-700=900 全部分掉（400/400/100），burst 区 300 自动借 min(225, 1900-1600)=225。
  assert.equal(big.totalAllocated, 1825);
  assert.ok(big.totalAllocated <= 1900, 'ok 状态不越 95% 硬顶');
});

test('never throws on garbage input', () => {
  assert.equal(budget.allocate(null, 100).status, 'ok');
  assert.equal(budget.allocate([{ id: 'a', priority: 'x', relevance: 'y', need: -5 }], 'z').status, 'ok');
  const h = budget.hierarchicalAllocate(null, null, null);
  assert.deepEqual(h.alloc, { storyState: 0, resources: 0, slidingWindow: 0, episodic: 0 });
});

test('injected digest is used for fingerprint when provided', () => {
  const digest = { stableStringify: v => JSON.stringify(v), hash: s => 'H' + s.length };
  // JSON.stringify({a:1,b:2}) = '{"a":1,"b":2}' 长度 13
  assert.equal(budget.fingerprint(digest, { a: 1, b: 2 }), 'H13');
});

test('fallback fingerprint is deterministic, key-order stable and 8 hex chars', () => {
  const fp1 = budget.fingerprint(null, { a: 1, b: 2 });
  const fp2 = budget.fingerprint(null, { b: 2, a: 1 });
  assert.match(fp1, /^[0-9a-f]{8}$/);
  assert.equal(fp1, fp2); // 稳定序列化：键序无关
  const zh = { 名: '夜雨抵达钟楼' };
  assert.equal(budget.fingerprint(null, zh), budget.fingerprint(null, { ...zh }));
  assert.notEqual(budget.fingerprint(null, { a: 1 }), budget.fingerprint(null, { a: 2 }));
  // 注入 digest（H11）与回退（8 位 hex）各测各的，互不干扰
  const digest = { stableStringify: v => JSON.stringify(v), hash: s => 'H' + s.length };
  assert.notEqual(budget.fingerprint(digest, { a: 1, b: 2 }), fp1);
});

test('checkDrift flags fingerprint mismatches', () => {
  assert.equal(budget.checkDrift('abc', 'abc').drift, false);
  const d = budget.checkDrift('abc', 'abd');
  assert.equal(d.drift, true);
  assert.equal(d.expected, 'abc');
  assert.equal(d.actual, 'abd');
  assert.equal(budget.checkDrift(null, 'x').drift, true);
  assert.equal(budget.checkDrift(fp(), fp()).drift, false);
  function fp() { return budget.fingerprint(null, { 名: '钟楼' }); }
});
