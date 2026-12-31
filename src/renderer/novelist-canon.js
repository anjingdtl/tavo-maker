/**
 * TavoCanon：Canon 设定事实台账（纯函数 UMD 模块）。
 *
 * 移植自 tavo-mini-ref 的 src/services/continuation/canon/（types.ts、
 * canonEvidenceService.ts、canonFiveDimensionGate.ts、canonEntityResolver.ts、
 * canonFactUpsert.ts、canonJsonValidators.ts），去掉 SQLite 依赖，纯内存纯函数。
 *
 * 红线：
 * - 无 Date.now / Math.random；所有输出确定性字节级（排序键固定、无时间戳）。
 * - 校验一律返回 {ok, ...} 结果对象，不抛异常。
 * - Token 估算：tokens = cjkCount + ceil(nonCjk / 4)。
 *
 * UMD：浏览器挂 root.TavoCanon，Node 测试走 module.exports（照抄
 * novelist-note-engine.js 尾部写法）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoCanon = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // 事实 8 类（参考 canonJsonValidators.ts 的抽取类别）。
  const FACT_KINDS = Object.freeze([
    'world_rule',
    'character',
    'state',
    'relationship',
    'plot_thread',
    'experience',
    'knowledge',
    'timeline_event'
  ]);

  // 治理枚举（参考 types.ts：CanonReviewStatus / CanonConstraintLevel）。
  const REVIEW_STATUSES = Object.freeze(['pending', 'confirmed', 'locked', 'ignored', 'superseded']);
  const CONSTRAINT_LEVELS = Object.freeze(['hard', 'strong', 'reference']);

  // 字符串治理字段截断上限（参考 canonEvidenceService.ts 的 QUOTE_PREVIEW_MAX=160
  // 与 canonJsonValidators.ts 的 quotePreview.slice(0,160)）。
  const QUOTE_PREVIEW_MAX = 160;
  const STRING_FIELD_MAX = 160;

  // 五维门（参考 canonFiveDimensionGate.ts §7/§12）。
  const REQUIRED_DIMENSIONS = Object.freeze(['characters', 'worldRules', 'relationships', 'plotThreads', 'experiences']);
  const REQUIRED_MIN_COUNT = 1;
  const MAX_TARGETED_RESCAN_ROUNDS = 2;

  // 维度 → 事实类别 / 证据 owner_type / 补扫请求组（参考 DIMENSION_TABLE 与
  // DIMENSION_TO_REQUEST_GROUP）。
  const DIMENSION_OWNER = Object.freeze({
    characters: { kind: 'character', ownerType: 'character', label: '人物资料', requestGroup: 'character_state' },
    worldRules: { kind: 'world_rule', ownerType: 'world_rule', label: '世界观规则', requestGroup: 'world_plot' },
    relationships: { kind: 'relationship', ownerType: 'relationship', label: '人物关系', requestGroup: 'character_state' },
    plotThreads: { kind: 'plot_thread', ownerType: 'plot_thread', label: '剧情线', requestGroup: 'world_plot' },
    experiences: { kind: 'experience', ownerType: 'experience', label: '人物经历', requestGroup: 'character_state' }
  });

  // 事实类别 → 五维维度（state/knowledge/timeline_event 不参与门计数）。
  const KIND_TO_DIMENSION = Object.freeze({
    character: 'characters',
    world_rule: 'worldRules',
    relationship: 'relationships',
    plot_thread: 'plotThreads',
    experience: 'experiences'
  });

  const CJK_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\ud840-\ud869][\udc00-\udfff]/;
  const PUNCT_RE = /[\p{P}\p{S}]+/gu;

  function isSafeInt(v) {
    return Number.isSafeInteger(v);
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  /**
   * Token 估算（本模块红线口径）：CJK 字符按 1 token，其余按 4 字符 1 token 向上取整。
   * 按码点遍历、按 UTF-16 码元计数，双确定。
   */
  function estimateTokens(text) {
    const s = String(text == null ? '' : text);
    let cjk = 0;
    let other = 0;
    for (const ch of s) {
      const units = ch.length;
      if (CJK_RE.test(ch)) {
        cjk += units;
      } else {
        other += units;
      }
    }
    return cjk + Math.ceil(other / 4);
  }

  /**
   * 归一化名称：NFKC、去首尾空白、去全部空白、去标点与符号、小写。
   * （参考 canonEntityResolver.ts 的 normalizeCanonicalName。）
   */
  function normalizeName(name) {
    const s = String(name == null ? '' : name);
    return s.normalize('NFKC').trim().replace(/\s+/g, '').replace(PUNCT_RE, '').toLowerCase();
  }

  /**
   * 事实安全强制化（参考 canonJsonValidators.ts 的 enumOrFallback 思路）：
   * - 枚举（reviewStatus/constraintLevel）非法值归入保守默认（pending / reference），
   *   整条事实不丢，记入 coerced。
   * - kind 非法无法归一 → 整条拒绝。
   * - 字符串治理字段截 160 UTF-16 码元；非字符串归 ''（均记入 coerced）。
   * - id/projectId/validFromPosition/charStart/charEnd 必须是 SafeInteger，否则拒绝。
   * 返回 {ok, fact, coerced, errors}，不抛异常。
   */
  function coerceFact(json) {
    if (!isPlainObject(json)) {
      return { ok: false, fact: null, coerced: [], errors: ['fact_not_object'] };
    }
    const errors = [];
    const coerced = [];
    const fact = {};

    const intFields = ['id', 'projectId', 'validFromPosition', 'charStart', 'charEnd'];
    for (const f of intFields) {
      const v = json[f];
      if (!isSafeInt(v)) {
        errors.push(f + '_not_safe_integer');
        fact[f] = 0;
      } else {
        fact[f] = v;
      }
    }

    const strFields = ['snapshotId', 'analysisRunId', 'canonicalName', 'summary', 'quotePreview'];
    for (const f of strFields) {
      const v = json[f];
      if (typeof v !== 'string') {
        coerced.push(f + '_defaulted');
        fact[f] = '';
      } else if (v.length > STRING_FIELD_MAX) {
        coerced.push(f + '_truncated');
        fact[f] = v.slice(0, STRING_FIELD_MAX);
      } else {
        fact[f] = v;
      }
    }

    const kind = json.kind;
    if (FACT_KINDS.indexOf(kind) < 0) {
      errors.push('kind_invalid');
    }
    fact.kind = kind;

    if (REVIEW_STATUSES.indexOf(json.reviewStatus) < 0) {
      coerced.push('reviewStatus_fallback_pending');
      fact.reviewStatus = 'pending';
    } else {
      fact.reviewStatus = json.reviewStatus;
    }

    if (CONSTRAINT_LEVELS.indexOf(json.constraintLevel) < 0) {
      coerced.push('constraintLevel_fallback_reference');
      fact.constraintLevel = 'reference';
    } else {
      fact.constraintLevel = json.constraintLevel;
    }

    const ok = errors.length === 0;
    return { ok, fact: ok ? fact : null, coerced, errors };
  }

  /**
   * 证据回读校验（参考 canonEvidenceService.ts 的 validateEvidenceRange +
   * readBackVerifier：落库前按 [charStart, charEnd) 回读原文，与 quotePreview 比对，
   * 不一致拒绝，防止偏移错误仅靠边界检查就落库）。
   * 规则顺序：范围合法 → future_leakage（charEnd > boundary 直接拒）→ 越界 → 回读比对。
   * 返回 {ok, reason}，不抛异常。
   */
  function validateEvidence(fact, sourceText, boundary) {
    if (!isPlainObject(fact)) {
      return { ok: false, reason: 'fact_not_object' };
    }
    const src = String(sourceText == null ? '' : sourceText);
    const cs = fact.charStart;
    const ce = fact.charEnd;
    if (!isSafeInt(cs) || !isSafeInt(ce)) {
      return { ok: false, reason: 'invalid_range' };
    }
    if (cs < 0 || ce <= cs) {
      return { ok: false, reason: 'invalid_range' };
    }
    if (isSafeInt(boundary) && ce > boundary) {
      return { ok: false, reason: 'future_leakage' };
    }
    if (ce > src.length) {
      return { ok: false, reason: 'out_of_range' };
    }
    const quote = String(fact.quotePreview == null ? '' : fact.quotePreview).trim();
    if (!quote) {
      return { ok: false, reason: 'missing_quote' };
    }
    const readBack = src.slice(cs, ce);
    if (readBack === quote || readBack === fact.quotePreview) {
      return { ok: true, reason: null };
    }
    return { ok: false, reason: 'quote_mismatch' };
  }

  /**
   * 实体别名归一索引（参考 canonEntityResolver.ts §17.4）：
   * - normalizeName 后建唯一名索引；同一归一名指向多个 canonicalId（同名两人 /
   *   别名冲突）→ 整名剔除，宁缺勿错，绝不猜。
   * - resolve(text)：最长匹配优先 + 占用区间防歧义（「队长」命中后「长」
   *   不能再命中同一区间；「长」在独立区间仍可命中），与参考全 occurrence
   *   扫描保真。结果按 (start 升序, end 降序, canonicalId 码元序) 确定性输出。
   * 返回 {index, resolve}。
   */
  function buildEntityResolver(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const owners = new Map(); // normalizedName -> Set(canonicalId)
    for (const entry of list) {
      if (!isPlainObject(entry)) continue;
      const cid = entry.canonicalId;
      if (cid == null) continue;
      const names = [entry.name].concat(Array.isArray(entry.aliases) ? entry.aliases : []);
      for (const raw of names) {
        const n = normalizeName(raw);
        if (!n) continue;
        if (!owners.has(n)) owners.set(n, new Set());
        owners.get(n).add(cid);
      }
    }
    const index = new Map(); // normalizedName -> canonicalId（唯一）
    for (const n of Array.from(owners.keys()).sort()) {
      const ids = owners.get(n);
      if (ids.size === 1) {
        index.set(n, Array.from(ids)[0]);
      }
      // 同名多人 → 整名剔除（宁缺勿错）
    }

    // 按长度降序排好候选名，最长优先是确定性的。
    const candidates = Array.from(index.keys()).sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));

    function resolve(text) {
      const hay = String(text == null ? '' : text).toLowerCase();
      // 占用区间标记（参考 occupied 数组）：长名先占位，被占住的短名区间直接封死。
      const occupied = new Array(hay.length).fill(false);
      const accepted = [];
      // 最长优先逐名扫描全部出现位置（与参考 while 全扫描一致）；每个出现位置
      // 独立判定，被占用区间封死的不收。确定性来自 candidates 预排序与结果排序。
      for (const n of candidates) {
        let from = 0;
        while (from < hay.length) {
          const start = hay.indexOf(n, from);
          if (start < 0) break;
          const end = start + n.length;
          let blocked = false;
          for (let i = start; i < end; i++) {
            if (occupied[i]) {
              blocked = true;
              break;
            }
          }
          if (!blocked) {
            for (let i = start; i < end; i++) occupied[i] = true;
            accepted.push({ canonicalId: index.get(n), name: n, start, end });
          }
          from = start + 1;
        }
      }
      accepted.sort((a, b) =>
        a.start - b.start
        || b.end - a.end
        || (String(a.canonicalId) < String(b.canonicalId) ? -1 : String(a.canonicalId) > String(b.canonicalId) ? 1 : 0)
      );
      return accepted;
    }

    return { index, resolve };
  }

  /**
   * 事实去重：按 (kind, 归一化 canonicalName, 归一化摘要文本) 合并；保留「最新
   * snapshot」的快照事实——以 validFromPosition 为快照时序，同位置取更大 id。
   * 输出保持原输入中胜者的相对顺序，确定性。
   */
  function dedupeFacts(facts) {
    const list = Array.isArray(facts) ? facts : [];
    const best = new Map(); // key -> index of winner
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (!isPlainObject(f)) continue;
      const key = String(f.kind) + '\u0000' + normalizeName(f.canonicalName) + '\u0000' + normalizeName(f.summary);
      const prev = best.get(key);
      if (prev === undefined) {
        best.set(key, i);
        continue;
      }
      const p = list[prev];
      const newer = f.validFromPosition > p.validFromPosition
        || (f.validFromPosition === p.validFromPosition && f.id > p.id);
      if (newer) best.set(key, i);
    }
    const winners = Array.from(best.values()).sort((a, b) => a - b);
    return winners.map(i => list[i]);
  }

  /**
   * 五维硬验收门（参考 canonFiveDimensionGate.ts，2026-08-04 修复 #4）：
   * - 计数只来自当前 run + 当前 snapshot 的事实；
   * - 排除 superseded / ignored（与 UI 浏览过滤一致）；
   * - 每条必须「有有效证据链接」：存在 owner_type 与该维度匹配、owner_id = 事实
   *   id、且证据属于同一 snapshot + run 的 evidenceId；孤儿事实不计数。
   * opts.links = [{evidenceId, ownerType, ownerId, snapshotId, analysisRunId}]。
   * 返回 {counts, missing, pass}，不抛异常。
   */
  function fiveDimGate(facts, opts) {
    const o = isPlainObject(opts) ? opts : {};
    const runId = o.runId;
    const snapshotId = o.snapshotId;
    const links = Array.isArray(o.links) ? o.links : [];

    const counts = { characters: 0, worldRules: 0, relationships: 0, plotThreads: 0, experiences: 0 };
    const list = Array.isArray(facts) ? facts : [];
    for (const f of list) {
      if (!isPlainObject(f)) continue;
      if (f.snapshotId !== snapshotId || f.analysisRunId !== runId) continue;
      if (f.reviewStatus === 'superseded' || f.reviewStatus === 'ignored') continue;
      const dim = KIND_TO_DIMENSION[f.kind];
      if (!dim) continue;
      const ownerType = DIMENSION_OWNER[dim].ownerType;
      let hasEvidence = false;
      for (const l of links) {
        if (!isPlainObject(l)) continue;
        if (!isSafeInt(l.evidenceId)) continue;
        if (l.ownerType !== ownerType) continue;
        if (l.ownerId !== f.id) continue;
        if (l.snapshotId !== snapshotId || l.analysisRunId !== runId) continue;
        hasEvidence = true;
        break;
      }
      if (hasEvidence) counts[dim] += 1;
    }

    const missing = REQUIRED_DIMENSIONS.filter(d => counts[d] < REQUIRED_MIN_COUNT);
    return { counts, missing, pass: missing.length === 0 };
  }

  /**
   * 定向补扫计划（参考 canonFiveDimensionGate.ts §12.3 的 MAX_TARGETED_RESCAN_ROUNDS=2）：
   * 只针对缺失维度，按声明顺序映射回产生它的请求组；轮次上限防无界消耗。
   * 返回 {targets, allowed}。
   */
  function planRescan(missing, roundsUsed, opts) {
    const o = isPlainObject(opts) ? opts : {};
    const maxRounds = isSafeInt(o.maxRounds) ? o.maxRounds : MAX_TARGETED_RESCAN_ROUNDS;
    const used = isSafeInt(roundsUsed) ? roundsUsed : 0;
    const seen = new Set();
    const dims = [];
    const list = Array.isArray(missing) ? missing : [];
    for (const d of REQUIRED_DIMENSIONS) {
      if (list.indexOf(d) >= 0 && !seen.has(d)) {
        seen.add(d);
        dims.push(d);
      }
    }
    const targets = dims.map(d => ({
      dimension: d,
      requestGroup: DIMENSION_OWNER[d].requestGroup,
      label: DIMENSION_OWNER[d].label
    }));
    const allowed = targets.length > 0 && used < maxRounds;
    return { targets, allowed };
  }

  /**
   * 事实块渲染（参考 CanonContextBundle 的选择渲染路径）：
   * - 只取 validFromPosition <= targetPos、reviewStatus ∈ confirmed|locked 的事实
   *   （confirmed 优先，locked 其次）；
   * - 同级内按 constraintLevel hard > strong > reference 排序；再按
   *   validFromPosition、id 升序，保证字节级确定性；
   * - 按 token 预算逐条装入，超预算丢弃并记入 dropped。
   * 返回 {text, estimatedTokens, includedIds, dropped}。
   */
  function renderFactsBlock(facts, targetPos, opts) {
    const o = isPlainObject(opts) ? opts : {};
    const budget = isSafeInt(o.budgetTokens) ? Math.max(0, o.budgetTokens) : 0;
    const pos = isSafeInt(targetPos) ? targetPos : 0;

    const statusRank = s => (s === 'confirmed' ? 0 : s === 'locked' ? 1 : 2);
    const constraintRank = s => (s === 'hard' ? 0 : s === 'strong' ? 1 : 2);

    const eligible = (Array.isArray(facts) ? facts : []).filter(f => {
      if (!isPlainObject(f)) return false;
      if (!isSafeInt(f.validFromPosition) || f.validFromPosition > pos) return false;
      return f.reviewStatus === 'confirmed' || f.reviewStatus === 'locked';
    });

    const sorted = eligible.slice().sort((a, b) =>
      statusRank(a.reviewStatus) - statusRank(b.reviewStatus)
      || constraintRank(a.constraintLevel) - constraintRank(b.constraintLevel)
      || a.validFromPosition - b.validFromPosition
      || a.id - b.id
    );

    const lines = [];
    const includedIds = [];
    const dropped = [];
    let used = 0;
    for (const f of sorted) {
      const name = f.canonicalName || '(无名称)';
      const summary = f.summary || '';
      let line = '[' + f.constraintLevel + '][' + f.kind + '] ' + name + ': ' + summary;
      const quote = String(f.quotePreview || '').trim();
      if (quote) line += ' 证据「' + quote + '」';
      const t = estimateTokens(line);
      if (used + t <= budget) {
        lines.push(line);
        used += t;
        includedIds.push(f.id);
      } else {
        dropped.push(f.id);
      }
    }

    const text = lines.join('\n');
    return { text, estimatedTokens: used, includedIds, dropped };
  }

  return {
    FACT_KINDS,
    REVIEW_STATUSES,
    CONSTRAINT_LEVELS,
    QUOTE_PREVIEW_MAX,
    STRING_FIELD_MAX,
    REQUIRED_DIMENSIONS,
    REQUIRED_MIN_COUNT,
    MAX_TARGETED_RESCAN_ROUNDS,
    DIMENSION_OWNER,
    KIND_TO_DIMENSION,
    estimateTokens,
    normalizeName,
    coerceFact,
    validateEvidence,
    buildEntityResolver,
    dedupeFacts,
    fiveDimGate,
    planRescan,
    renderFactsBlock
  };
});
