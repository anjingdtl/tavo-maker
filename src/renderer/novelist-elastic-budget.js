/*
 * 弹性预算分配（从 Tavo Mini 的 elasticBudgetAllocator / hierarchicalContextAllocator 移植为纯 JS）。
 * 10 步确定性分配：mandatory 保底 → 软池最小分配 → 按 priority×relevance 分配 → 回收 → 重分配
 * → burst 借入（relevance≥0.7，自动 ≤75%）→ 超 95% 只削 optional → 超硬限 Blocked。
 * 层级 4 块（storyState/resources/slidingWindow/episodic）：低于 softTarget 释放进全局池，
 * 缺口按 priority×relevance 借到 elasticCeiling 为止；资源块内部条目级复用 allocate。
 * 指纹链：digest 由调用方注入（lead 的 TavoDigest），缺省时走内置 FNV-1a 32 位回退。
 * 纯函数；无 Date.now / Math.random；同输入同输出；不抛异常（一律返回 {…} 结构）。
 * UMD：浏览器挂 root.TavoElasticBudget，Node 测走 module.exports（照抄 novelist-note-engine 尾部写法）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoElasticBudget = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // —— 水位常量 ——
  const DEFAULT_SOFT_RATIO = 0.8; // 软池 80%
  const DEFAULT_BURST_RATIO = 0.95; // 硬顶 95%
  const BURST_AUTO_USE_RATIO = 0.75; // 自动最多借 burst 区 75%（余量留给包装误差）
  const BURST_RELEVANCE_THRESHOLD = 0.7; // relevance ≥ 0.7 才允许借 burst
  const BLOCK_ORDER = ['storyState', 'resources', 'slidingWindow', 'episodic']; // 层级 4 块固定顺序

  function floorInt(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.floor(n));
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }

  function clampRatio(value, fallback, min) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(1, n));
  }

  function normalizeModule(raw, index) {
    const m = raw && typeof raw === 'object' ? raw : {};
    return {
      id: String(m.id === null || m.id === undefined ? 'm' + index : m.id),
      mandatory: Boolean(m.mandatory),
      priority: clampInt(m.priority, 1, 10, 5),
      relevance: clampRatio(m.relevance, 0, 0),
      need: floorInt(m.need, 0),
      index
    };
  }

  function scoreOf(m) { return m.priority * m.relevance; }

  // 确定性排序：分数降序，输入次序升序（不依赖 Map 插入序、字典序）。
  function sortedByScore(list) {
    return list.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || a.index - b.index);
  }

  // 共享注水分配：按 order 把 pool 发给各模块，上限由 capOf 给出（cap = need）。
  // 每轮按剩余均分（floor），余数按排序逐 +1，保证确定性且永不超发。
  function distribute(order, pool, alloc, capOf, notes, tag) {
    let remaining = pool;
    while (remaining > 0) {
      const hungry = order.filter(m => alloc[m.id] < capOf(m));
      if (hungry.length === 0) break;
      const per = Math.floor(remaining / hungry.length);
      if (per <= 0) {
        for (const m of hungry) {
          if (remaining <= 0) break;
          if (alloc[m.id] < capOf(m)) {
            alloc[m.id] += 1;
            remaining -= 1;
            notes.push(tag + ' ' + m.id + ' +1');
          }
        }
        break;
      }
      let any = false;
      for (const m of hungry) {
        const unmet = capOf(m) - alloc[m.id];
        if (unmet <= 0) continue;
        const grant = Math.min(unmet, per);
        if (grant <= 0) continue;
        alloc[m.id] += grant;
        remaining -= grant;
        any = true;
        notes.push(tag + ' ' + m.id + ' +' + grant);
      }
      if (!any) break;
    }
    return remaining;
  }

  function totalOf(alloc) {
    let total = 0;
    for (const key in alloc) total += alloc[key];
    return total;
  }

  // —— allocate：10 步弹性分配（s1..s10，notes 顺序固定）——
  function allocateInner(modules, C, opts) {
    const notes = [];
    const opt = opts && typeof opts === 'object' ? opts : {};
    const rawList = Array.isArray(modules) ? modules : [];
    const softRatio = clampRatio(opt.softRatio, DEFAULT_SOFT_RATIO, 0);
    // 允许 burstRatio < softRatio（人为施加软池压力时 95% 硬顶仍需独立生效，收缩照常执行）。
    const burstRatio = clampRatio(opt.burstRatio, DEFAULT_BURST_RATIO, 0);
    const capacity = floorInt(C, 0);

    // s1：归一化输入；同 id 去重（首个生效），记录中文注释。
    const mods = [];
    const seen = new Set();
    for (let i = 0; i < rawList.length; i += 1) {
      const m = normalizeModule(rawList[i], i);
      if (seen.has(m.id)) {
        notes.push('s1 去重 忽略重复 id ' + m.id);
        continue;
      }
      seen.add(m.id);
      mods.push(m);
    }
    const softPool = Math.floor(capacity * softRatio);
    const burstTop = Math.floor(capacity * burstRatio);
    const burstPool = Math.max(0, burstTop - softPool);
    notes.push('s1 归一化 C=' + capacity + ' soft=' + softPool + ' burstTop=' + burstTop);

    const alloc = {};
    for (const m of mods) alloc[m.id] = 0;
    const mand = mods.filter(m => m.mandatory);
    const optional = sortedByScore(mods.filter(m => !m.mandatory));

    // s2：保护 mandatory，先按 need 保底（超 C 由 s10 判 blocked，mandatory 永不收缩）。
    let mandatoryTotal = 0;
    for (const m of mand) {
      alloc[m.id] = m.need;
      mandatoryTotal += m.need;
      notes.push('s2 保底 ' + m.id + ' +' + m.need);
    }

    // s3：软池内给每个 optional 最小分配 baseMin = min(need, floor(软池/optional数))。
    let softRemaining = Math.max(0, softPool - mandatoryTotal);
    const baseMin = optional.length > 0 ? Math.floor(softPool / optional.length) : 0;
    notes.push('s3 软池最小分配 baseMin=' + baseMin + ' 池=' + softRemaining);
    for (const m of optional) {
      const grant = Math.min(m.need, baseMin, softRemaining);
      if (grant > 0) {
        alloc[m.id] += grant;
        softRemaining -= grant;
        notes.push('s3 最小分配 ' + m.id + ' +' + grant);
      }
    }

    // s4：按 priority×relevance 分配软池剩余。
    notes.push('s4 软池剩余分配 池=' + softRemaining);
    softRemaining = distribute(optional, softRemaining, alloc, m => m.need, notes, 's4 分配');

    // s5：回收 need=0 模块的分配进全局池。
    let globalPool = softRemaining;
    for (const m of mods) {
      if (m.need === 0 && alloc[m.id] > 0) {
        const back = alloc[m.id];
        alloc[m.id] = 0;
        globalPool += back;
        notes.push('s5 回收 ' + m.id + ' -' + back);
      }
    }
    notes.push('s5 回收后全局池=' + globalPool);

    // s6：池内重分配（同序，cap = need）。
    notes.push('s6 全局池重分配 池=' + globalPool);
    globalPool = distribute(optional, globalPool, alloc, m => m.need, notes, 's6 重分配');

    // s7：burst 借入，relevance ≥ 0.7 才可借，自动最多借 burst 区 75%。
    const totalBeforeBurst = totalOf(alloc);
    const autoCap = Math.floor(burstPool * BURST_AUTO_USE_RATIO);
    const burstGrant = Math.min(autoCap, Math.max(0, burstTop - totalBeforeBurst));
    const burstCandidates = optional.filter(m => m.relevance >= BURST_RELEVANCE_THRESHOLD && alloc[m.id] < m.need);
    notes.push('s7 burst 借入 上限=' + burstGrant + ' 候选=' + burstCandidates.map(m => m.id).join(','));
    distribute(burstCandidates, burstGrant, alloc, m => m.need, notes, 's7 借入');

    // s8：总量 > 95%·C 只削 optional（mandatory 永不削），从低分先削。
    let total = totalOf(alloc);
    notes.push('s8 超 95% 收缩 总量=' + total + ' 硬顶=' + burstTop);
    if (total > burstTop) {
      let excess = total - burstTop;
      const trimOrder = optional.slice().sort((a, b) => scoreOf(a) - scoreOf(b) || a.index - b.index);
      for (const m of trimOrder) {
        if (excess <= 0) break;
        const cut = Math.min(alloc[m.id], excess);
        if (cut > 0) {
          alloc[m.id] -= cut;
          excess -= cut;
          notes.push('s8 收缩 optional ' + m.id + ' -' + cut);
        }
      }
      if (excess > 0) notes.push('s8 收缩不足 剩余=' + excess + ' mandatory永不收缩');
    }

    // s9：校验钳制，总量不得超 C；mandatory 依旧不动。
    total = totalOf(alloc);
    notes.push('s9 校验钳制 总量=' + total + ' C=' + capacity);
    if (total > capacity) {
      let excess = total - capacity;
      const trimOrder = optional.slice().sort((a, b) => scoreOf(a) - scoreOf(b) || a.index - b.index);
      for (const m of trimOrder) {
        if (excess <= 0) break;
        const cut = Math.min(alloc[m.id], excess);
        if (cut > 0) {
          alloc[m.id] -= cut;
          excess -= cut;
          notes.push('s9 钳制 optional ' + m.id + ' -' + cut);
        }
      }
      if (excess > 0) notes.push('s9 缺口 ' + excess + ' mandatory超出硬限');
    }

    // s10：状态判定。mandatory 超硬限（C）→ blocked；其余 ok。
    const finalTotal = totalOf(alloc);
    const status = mandatoryTotal > capacity ? 'blocked' : 'ok';
    notes.push('s10 状态判定 status=' + status + ' 总量=' + finalTotal + ' mandatory=' + mandatoryTotal);

    const allocations = {};
    for (const m of mods) allocations[m.id] = alloc[m.id];
    return {
      allocations,
      status,
      notes,
      capacity,
      softPool,
      burstTop,
      mandatoryTotal,
      totalAllocated: finalTotal
    };
  }

  // —— hierarchicalAllocate：层级 4 块分配 ——
  function hierarchicalInner(blocks, C, opts) {
    const obj = blocks && typeof blocks === 'object' ? blocks : {};
    const opt = opts && typeof opts === 'object' ? opts : {};
    const policy = opt.policy && typeof opt.policy === 'object' ? opt.policy : {};
    const softRatio = clampRatio(policy.softRatio, DEFAULT_SOFT_RATIO, 0);
    const burstRatio = clampRatio(policy.burstRatio, DEFAULT_BURST_RATIO, 0);
    const capacity = floorInt(C, 0);

    const entries = BLOCK_ORDER.map(key => {
      const b = obj[key] && typeof obj[key] === 'object' ? obj[key] : {};
      const softTarget = floorInt(b.softTarget, 0);
      return {
        key,
        softTarget,
        priority: clampInt(b.priority, 1, 10, 5),
        relevance: clampRatio(b.relevance, 0.8, 0),
        elasticCeiling: floorInt(b.elasticCeiling, 0),
        // need（实际需求）缺省视为 softTarget：目标即需求，不释放。
        need: b.need === undefined || b.need === null ? softTarget : floorInt(b.need, 0)
      };
    });

    // 确定性借还序：priority×relevance 降序，平分按 BLOCK_ORDER 固定次序。
    const ordered = entries.slice().sort(
      (a, b) => (b.priority * b.relevance) - (a.priority * a.relevance)
        || BLOCK_ORDER.indexOf(a.key) - BLOCK_ORDER.indexOf(b.key)
    );

    // 初始发放：min(need, softTarget, elasticCeiling, 剩余池)；低于 softTarget 的释放记入 released。
    const alloc = { storyState: 0, resources: 0, slidingWindow: 0, episodic: 0 };
    let pool = capacity;
    let released = 0;
    for (const e of ordered) {
      const grant = Math.min(e.need, e.softTarget, e.elasticCeiling, pool);
      alloc[e.key] = grant;
      pool -= grant;
      released += Math.max(0, e.softTarget - e.need);
    }

    // 缺口按 priority×relevance 从全局弹性池借到 elasticCeiling 为止。
    const borrowLog = [];
    for (const e of ordered) {
      const shortfall = e.need - alloc[e.key];
      const headroom = e.elasticCeiling - alloc[e.key];
      if (shortfall <= 0 || headroom <= 0 || pool <= 0) continue;
      const take = Math.min(shortfall, headroom, pool);
      alloc[e.key] += take;
      pool -= take;
      borrowLog.push({ block: e.key, tokens: take, poolLeft: pool });
    }

    // 资源块内部按条目竞争：条目级复用 allocate（同一确定性算法）。
    const items = obj.resources && Array.isArray(obj.resources.items) ? obj.resources.items : null;
    const resourceItems = items && items.length > 0
      ? allocate(items, alloc.resources, { softRatio, burstRatio })
      : null;

    let total = 0;
    for (const key of BLOCK_ORDER) total += alloc[key];

    return {
      alloc,
      borrowLog,
      released,
      poolLeft: pool,
      capacity,
      totalAllocated: total,
      resourceItems
    };
  }

  // —— 指纹链：digest 注入（{stableStringify, hash}），缺省内置 FNV-1a 32 位回退 ——
  // 回退仅供 fingerprint 内部使用，不对外暴露 hash API（对外只有 fingerprint / checkDrift）。
  function stableStringifyLocal(value) {
    const encode = v => {
      if (v === null || typeof v === 'function' || typeof v === 'undefined') return 'null';
      if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
      if (typeof v === 'string') return JSON.stringify(v);
      if (typeof v === 'boolean') return v ? 'true' : 'false';
      if (Array.isArray(v)) return '[' + v.map(encode).join(',') + ']';
      const keys = Object.keys(v).sort();
      return '{' + keys.map(k => JSON.stringify(k) + ':' + encode(v[k])).join(',') + '}';
    };
    return encode(value);
  }

  function fnv1a32(text) {
    let hash = 2166136261 >>> 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      hash ^= code & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
      hash ^= (code >>> 8) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function fingerprint(digest, obj) {
    const d = digest && typeof digest === 'object' ? digest : null;
    if (d && typeof d.stableStringify === 'function' && typeof d.hash === 'function') {
      try {
        const serialized = d.stableStringify(obj);
        const hashed = d.hash(serialized);
        if (typeof hashed === 'string') return hashed;
        const n = Number(hashed);
        if (Number.isFinite(n)) return String(n >>> 0);
      } catch (e) {
        // 注入 digest 异常时回落内置实现。
      }
    }
    return fnv1a32(stableStringifyLocal(obj));
  }

  function checkDrift(expected, actual) {
    const e = expected === null || expected === undefined ? '' : String(expected);
    const a = actual === null || actual === undefined ? '' : String(actual);
    return { drift: e !== a, expected: e, actual: a };
  }

  function allocate(modules, C, opts) {
    try {
      return allocateInner(modules, C, opts);
    } catch (error) {
      // 红线：不抛异常，一律返回 {…} 结构。
      return {
        allocations: {},
        status: 'blocked',
        notes: ['s10 异常兜底 ' + (error && error.message ? error.message : String(error))],
        capacity: 0,
        softPool: 0,
        burstTop: 0,
        mandatoryTotal: 0,
        totalAllocated: 0
      };
    }
  }

  function hierarchicalAllocate(blocks, C, opts) {
    try {
      return hierarchicalInner(blocks, C, opts);
    } catch (error) {
      return {
        alloc: { storyState: 0, resources: 0, slidingWindow: 0, episodic: 0 },
        borrowLog: [],
        released: 0,
        poolLeft: 0,
        capacity: 0,
        totalAllocated: 0,
        resourceItems: null,
        status: 'blocked',
        notes: ['层级分配异常兜底 ' + (error && error.message ? error.message : String(error))]
      };
    }
  }

  return {
    DEFAULT_SOFT_RATIO,
    DEFAULT_BURST_RATIO,
    BURST_AUTO_USE_RATIO,
    BURST_RELEVANCE_THRESHOLD,
    BLOCK_ORDER,
    allocate,
    hierarchicalAllocate,
    fingerprint,
    checkDrift
  };
});
