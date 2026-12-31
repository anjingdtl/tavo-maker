const test = require('node:test');
const assert = require('node:assert/strict');
const gov = require('../../src/renderer/novelist-governor.js');

const C = gov.CONSTANTS;
const round6 = v => Math.round(v * 1e6) / 1e6;

// —— profileKey ——

test('profile key is stage x model x contract and QA and Revision profiles never inherit', () => {
  assert.equal(gov.profileKey('qa', 'model-x', 'shortform'), 'qa|model-x|shortform');
  assert.equal(gov.profileKey(' QA ', 'Model-X', 'SF'), 'qa|model-x|sf'); // 归一化
  const qaKey = gov.profileKey('qa', 'model-x', 'shortform');
  const revKey = gov.profileKey('revision', 'model-x', 'shortform');
  assert.notEqual(qaKey, revKey); // key 含 contract 维度，QA 与 Revision 独立
  // record 只基于传入 profile：在 QA 上记录不影响 Revision profile
  const qa = gov.record(gov.createProfile('qa', 'model-x', 'shortform'), { wire: 1000, used: 800, completed: true });
  const rev = gov.createProfile('revision', 'model-x', 'shortform');
  assert.equal(qa.ewma, 0.8);
  assert.equal(rev.ewma, 0);
  assert.equal(rev.sampleCount, 0);
  assert.equal(rev.state, 'BOOTSTRAP_SAFE');
});

// —— EWMA 数值 ——

test('EWMA alpha=0.2 updates utilization and recommendedScale = clamp(1/ewma, 0.75, 2.5)', () => {
  let p = gov.createProfile('qa', 'm', 'c');
  p = gov.record(p, { wire: 1000, used: 800, completed: true, outcome: 'ok' });
  assert.equal(C.EWMA_ALPHA, 0.2);
  assert.equal(p.ewma, 0.8); // 首样本直接取利用率
  assert.equal(p.recommendedScale, round6(1 / 0.8)); // 1.25
  p = gov.record(p, { wire: 1000, used: 700, completed: true, outcome: 'ok' });
  assert.equal(p.ewma, round6(0.8 + 0.2 * (0.7 - 0.8))); // 0.78
  assert.equal(p.recommendedScale, round6(1 / 0.78)); // 1.282051
});

// —— 状态机三段迁移 ——

test('state machine: BOOTSTRAP_SAFE -> PROBATION at 3 samples -> ACTIVE after 3 low-utilization completions in probation', () => {
  let p = gov.createProfile('rev', 'm', 'longform');
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // 1 样本
  assert.equal(p.state, 'BOOTSTRAP_SAFE');
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // 2 样本
  assert.equal(p.state, 'BOOTSTRAP_SAFE');
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // 3 样本 → PROBATION
  assert.equal(p.state, 'PROBATION');
  // bootstrap 阶段的低利用率不计入 ACTIVE 连续数：PROBATION 内重新攒 3 次
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  assert.equal(p.consecutiveLowUtil, 1);
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  assert.equal(p.consecutiveLowUtil, 2);
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  assert.equal(p.consecutiveLowUtil, 3);
  assert.equal(p.state, 'ACTIVE');
  // 低利用率定义：completed && used/wire < 0.9；未完成的低利用率打断连续数
  p = gov.record(p, { wire: 1000, used: 500, completed: false });
  assert.equal(p.consecutiveLowUtil, 0);
  assert.equal(p.state, 'ACTIVE'); // ACTIVE 不因一次未完成降级
});

// —— TRIPPED 恢复系数序列 ——

test('trip recovery coefficients: 1.25 / 1.35 / 1.12 then tighten 0.97 per trip; TRIPPED returns to PROBATION', () => {
  let p = gov.createProfile('qa', 'm', 'c');
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // PROBATION
  assert.equal(p.state, 'PROBATION');
  p = gov.record(p, { wire: 1000, used: 1000, completed: true }); // 第 1 次越线（used ≥ wire）
  assert.equal(p.state, 'TRIPPED');
  assert.equal(p.tripCount, 1);
  assert.equal(p.recommendedScale, 1.25);
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // 越线后回到观察期
  assert.equal(p.state, 'PROBATION');
  p = gov.record(p, { wire: 1000, used: 1100, completed: true }); // 第 2 次越线
  assert.equal(p.tripCount, 2);
  assert.equal(p.recommendedScale, 1.35);
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  p = gov.record(p, { wire: 1000, used: 1200, completed: true }); // 第 3 次越线
  assert.equal(p.tripCount, 3);
  assert.equal(p.recommendedScale, 1.12);
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  p = gov.record(p, { wire: 1000, used: 1200, completed: true }); // 第 4 次：1.12 × 0.97
  assert.equal(p.tripCount, 4);
  assert.equal(p.recommendedScale, round6(1.12 * 0.97)); // 1.0864
  p = gov.record(p, { wire: 1000, used: 500, completed: true });
  p = gov.record(p, { wire: 1000, used: 1200, completed: true }); // 第 5 次：1.12 × 0.97^2
  assert.equal(p.tripCount, 5);
  assert.equal(p.recommendedScale, round6(1.12 * 0.97 * 0.97)); // 1.053808
});

// —— 钳制 ——

test('recommendedScale clamps to [0.75, 2.5] and wireMaxTokens clamps to [1, hardLimit]', () => {
  // 零利用率 → 1/ewma 无定义 → 钳到上限 2.5
  let p = gov.record(gov.createProfile('qa', 'm', 'c'), { wire: 1000, used: 0, completed: false });
  assert.equal(p.recommendedScale, 2.5);
  // 高 EWMA（越线样本拉高均值）→ 1/ewma < 0.75 → 钳到下限
  p = gov.record(gov.createProfile('qa', 'm', 'c'), { wire: 1000, used: 1800, completed: true }); // 越线，ewma=1.8
  assert.equal(p.state, 'TRIPPED');
  p = gov.record(p, { wire: 1000, used: 500, completed: true }); // ewma=1.8-0.26=1.54 → 0.649 → 0.75
  assert.equal(p.ewma, round6(1.8 - 0.2 * 1.3));
  assert.equal(p.recommendedScale, 0.75);

  // wireMaxTokens = clamp(floor(base × scale), 1, hardLimit)
  const scale125 = { recommendedScale: 1.25 };
  assert.equal(gov.wireMaxTokens(scale125, 1000, 5000), 1250);
  assert.equal(gov.wireMaxTokens(scale125, 1000, 1200), 1200); // 硬限钳制
  assert.equal(gov.wireMaxTokens({ recommendedScale: 0.0004 }, 1, 5000), 1); // 下限 1
  assert.equal(gov.wireMaxTokens(null, 800, 5000), 800); // 缺省 scale=1
});

// —— 纯函数 ——

test('record is pure: input profile is never mutated', () => {
  const p0 = gov.createProfile('qa', 'm', 'c');
  const snapshot = JSON.stringify(p0);
  const p1 = gov.record(p0, { wire: 1000, used: 800, completed: true, outcome: 'ok' });
  assert.equal(JSON.stringify(p0), snapshot); // 入参未改
  assert.notEqual(p0, p1);
  assert.equal(p0.ewma, 0);
  assert.equal(p1.ewma, 0.8);
  assert.equal(p1.lastRecord.outcome, 'ok');
  // 畸形 sample 也不抛异常
  const p2 = gov.record(p1, null);
  assert.equal(p2.sampleCount, p1.sampleCount + 1);
});

// —— 治理只改数值不造请求 ——

test('governor exposes no request-creation API (only numeric governance surface)', () => {
  const keys = Object.keys(gov).sort();
  assert.deepEqual(keys, ['CONSTANTS', 'createProfile', 'profileKey', 'record', 'wireMaxTokens'].sort());
  for (const k of keys) {
    if (k === 'CONSTANTS') continue; // 常量表是数据，不是行为
    assert.equal(typeof gov[k], 'function', k + ' must be a function');
  }
  // 明确无「新建请求」类 API
  for (const k of ['createRequest', 'newRequest', 'buildRequest', 'queue', 'dispatch', 'scheduleRequest']) {
    assert.equal(gov[k], undefined, k + ' must not exist');
  }
});
