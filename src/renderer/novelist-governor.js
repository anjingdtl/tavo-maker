/*
 * TavoGovernor：profile 级 wire 上限治理（stage × model × contract）。
 * 治理只改数值、不造请求：不提供任何「新建请求」API（无 queue / request builder / 派发函数）。
 * 纯函数；无 Date.now / Math.random；record 不改入参（返回新 profile）。
 * UMD：浏览器挂 root.TavoGovernor，Node 测走 module.exports（照抄 novelist-note-engine 尾部写法）。
 *
 * 状态机：
 *   BOOTSTRAP_SAFE（样本 <3）→ PROBATION（样本 ≥3）→ ACTIVE（PROBATION 期内连续 3 次
 *   「低利用率完成」：completed && used/wire < LOW_UTIL_RATIO=0.9）→ TRIPPED（used ≥ wire 越线）。
 *   TRIPPED 恢复系数按第 1/2/3 次越线 = 1.25 / 1.35 / 1.12；第 4 次起每次收紧 0.97
 *   （1.12 × 0.97^(tripCount-3)）。TRIPPED 后下一条未越线记录回到 PROBATION 重新观察。
 * EWMA：α=0.2 更新利用率 ewma；非越线记录 recommendedScale = clamp(1/ewma, 0.75, 2.5)；
 *   越线记录 recommendedScale = 恢复系数（同样钳制 [0.75, 2.5]）。
 * QA 与 Revision 的 profile 各自独立：key 含 contract；record 只基于传入 profile，不跨 key 继承。
 *
 * 契约（自定并写明）：
 * profile = {key, stage, model, contract, state, sampleCount, tripCount, consecutiveLowUtil,
 *   ewma, recommendedScale, lastTrip:{index,recovery,util}|null, lastRecord:{wire,used,completed,outcome,util}|null}
 * record(profile, {wire, used, completed, outcome}) → 新 profile（outcome: 'ok'|'fail'|'abort'，缺省 'ok'）。
 * wireMaxTokens(profile, base, hardLimit) = clamp(floor(base × recommendedScale), 1, hardLimit)。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoGovernor = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // —— 治理常量（写明，测试直接引用） ——
  const EWMA_ALPHA = 0.2; // EWMA 平滑系数
  const LOW_UTIL_RATIO = 0.9; // 低利用率完成阈值：used/wire < 0.9
  const PROBATION_MIN_SAMPLES = 3; // BOOTSTRAP_SAFE → PROBATION 所需样本数
  const ACTIVE_CONSECUTIVE_LOW = 3; // PROBATION → ACTIVE：连续 3 次低利用率完成
  const TRIP_RECOVERY = Object.freeze([1.25, 1.35, 1.12]); // 第 1/2/3 次越线恢复系数
  const TRIP_TIGHTEN = 0.97; // 第 4 次起每次收紧
  const SCALE_MIN = 0.75; // recommendedScale 下限
  const SCALE_MAX = 2.5; // recommendedScale 上限

  function toText(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function floorInt(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.floor(n));
  }

  function clampNum(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function round6(value) {
    return Math.round(value * 1e6) / 1e6;
  }

  // —— 1. profileKey：stage × model × contract（QA 与 Revision 各自独立，不互继承） ——
  function profileKey(stage, model, contract) {
    return [
      toText(stage).trim().toLowerCase(),
      toText(model).trim().toLowerCase(),
      toText(contract).trim().toLowerCase()
    ].join('|');
  }

  function createProfile(stage, model, contract) {
    return {
      key: profileKey(stage, model, contract),
      stage: toText(stage).trim(),
      model: toText(model).trim(),
      contract: toText(contract).trim(),
      state: 'BOOTSTRAP_SAFE',
      sampleCount: 0,
      tripCount: 0,
      consecutiveLowUtil: 0,
      ewma: 0,
      recommendedScale: 1,
      lastTrip: null,
      lastRecord: null
    };
  }

  // —— 2/3. record：状态机 + EWMA 更新，返回新 profile（纯函数，不改入参） ——
  function record(profile, sample) {
    const p = profile && typeof profile === 'object' ? profile : null;
    const next = p ? Object.assign({}, p) : createProfile('', '', '');
    const s = sample && typeof sample === 'object' ? sample : {};
    const wire = floorInt(s.wire, 0);
    const used = floorInt(s.used, 0);
    const completed = Boolean(s.completed);
    const outcomeRaw = toText(s.outcome).toLowerCase();
    const outcome = outcomeRaw === 'fail' || outcomeRaw === 'abort' ? outcomeRaw : 'ok';
    const util = wire > 0 ? used / wire : 0;
    const ewmaRaw = next.sampleCount === 0 ? util : next.ewma + EWMA_ALPHA * (util - next.ewma);
    next.sampleCount += 1;
    next.ewma = round6(ewmaRaw);
    next.lastRecord = { wire, used, completed, outcome, util: round6(util) };

    const trip = wire > 0 && used >= wire;
    if (trip) {
      // TRIPPED：按越线次数取恢复系数，第 4 次起每次收紧 0.97。
      next.tripCount += 1;
      const recovery = next.tripCount <= 3
        ? TRIP_RECOVERY[next.tripCount - 1]
        : TRIP_RECOVERY[2] * Math.pow(TRIP_TIGHTEN, next.tripCount - 3);
      next.lastTrip = { index: next.tripCount, recovery: round6(recovery), util: round6(util) };
      next.recommendedScale = clampNum(recovery, SCALE_MIN, SCALE_MAX);
      next.state = 'TRIPPED';
      next.consecutiveLowUtil = 0;
    } else {
      const lowUtilCompletion = completed && util < LOW_UTIL_RATIO;
      if (next.state === 'TRIPPED') {
        // 越线后下一条未越线记录回到观察期重新攒样本。
        next.state = 'PROBATION';
        next.consecutiveLowUtil = 0;
      } else if (next.state === 'BOOTSTRAP_SAFE') {
        // bootstrap 阶段的低利用率样本不计入 ACTIVE 连续数。
        next.consecutiveLowUtil = 0;
        if (next.sampleCount >= PROBATION_MIN_SAMPLES) next.state = 'PROBATION';
      } else if (next.state === 'PROBATION') {
        next.consecutiveLowUtil = lowUtilCompletion ? next.consecutiveLowUtil + 1 : 0;
        if (next.consecutiveLowUtil >= ACTIVE_CONSECUTIVE_LOW) next.state = 'ACTIVE';
      } else {
        next.consecutiveLowUtil = lowUtilCompletion ? next.consecutiveLowUtil + 1 : 0;
      }
      // EWMA → 推荐 scale：利用率低 → scale 放大；利用率高 → scale 收缩；钳制 [0.75, 2.5]。
      next.recommendedScale = ewmaRaw > 0 ? clampNum(1 / ewmaRaw, SCALE_MIN, SCALE_MAX) : SCALE_MAX;
      next.recommendedScale = round6(next.recommendedScale);
    }
    return next;
  }

  // —— 4. wireMaxTokens：base × recommendedScale，钳制 [1, hardLimit] ——
  function wireMaxTokens(profile, base, hardLimit) {
    const p = profile && typeof profile === 'object' ? profile : createProfile('', '', '');
    const scale = Number(p.recommendedScale);
    const s = Number.isFinite(scale) ? scale : 1;
    const value = Math.floor(Math.max(1, floorInt(base, 1)) * s);
    const cap = Math.max(1, floorInt(hardLimit, value));
    return Math.min(cap, Math.max(1, value));
  }

  return {
    profileKey,
    createProfile,
    record,
    wireMaxTokens,
    CONSTANTS: Object.freeze({
      EWMA_ALPHA,
      LOW_UTIL_RATIO,
      PROBATION_MIN_SAMPLES,
      ACTIVE_CONSECUTIVE_LOW,
      TRIP_RECOVERY,
      TRIP_TIGHTEN,
      SCALE_MIN,
      SCALE_MAX,
      STATES: Object.freeze(['BOOTSTRAP_SAFE', 'PROBATION', 'ACTIVE', 'TRIPPED'])
    })
  };
});
