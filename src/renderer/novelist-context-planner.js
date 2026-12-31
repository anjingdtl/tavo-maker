(function (root, factory) {
  // The browser loads the pure allocator after this module; look it up when building an elastic plan.
  const api = factory(() => typeof module === 'object' && module.exports
    ? require('./novelist-elastic-budget') : root.TavoElasticBudget);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoContextPlanner = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (resolveElasticBudget) {
  const MIN_CONTEXT_TOKENS = 16000;
  const MAX_CONTEXT_TOKENS = 4000000;
  const INPUT_SAFETY_RATIO = 0.88;
  const STRUCTURAL_RESERVE_RATIO = 0.03;
  const MIN_STRUCTURAL_RESERVE = 4096;

  const BUDGET_RATIOS = Object.freeze({
    recentText: 0.37,
    summary: 0.10,
    longMemory: 0.08,
    characters: 0.09,
    worldBooks: 0.11,
    notes: 0.09,
    preset: 0.03,
    storyMemory: 0.05,
    canonFacts: 0.05,
    styleProfile: 0.03
  });

  // 弹性分配的类别画像：priority 决定抢预算的顺序，relevance 决定借 burst 的资格。
  // mandatory=硬真相（永远先保底），optional 可被回收。
  const CATEGORY_META = Object.freeze({
    preset: Object.freeze({ priority: 10, relevance: 1.0, mandatory: true }),
    storyMemory: Object.freeze({ priority: 9, relevance: 0.95, mandatory: false }),
    canonFacts: Object.freeze({ priority: 9, relevance: 0.9, mandatory: false }),
    summary: Object.freeze({ priority: 8, relevance: 0.85, mandatory: false }),
    characters: Object.freeze({ priority: 8, relevance: 0.8, mandatory: false }),
    recentText: Object.freeze({ priority: 7, relevance: 0.8, mandatory: false }),
    worldBooks: Object.freeze({ priority: 7, relevance: 0.75, mandatory: false }),
    notes: Object.freeze({ priority: 6, relevance: 0.7, mandatory: false }),
    styleProfile: Object.freeze({ priority: 5, relevance: 0.6, mandatory: false }),
    longMemory: Object.freeze({ priority: 5, relevance: 0.5, mandatory: false })
  });

  // 弹性模式下，某类别的实际素材最多可膨胀到软目标的倍数（防止单块吃掉整窗）。
  const ELASTIC_CEILING_MULTIPLIER = 2;

  const CONTEXT_PRESETS = Object.freeze({
    '200k': Object.freeze({
      id: '200k',
      label: '200K 标准长上下文',
      modelContextTokens: 200000,
      plannedInputTokens: 176000,
      budgets: Object.freeze({
        recentText: 65120,
        summary: 17600,
        longMemory: 14080,
        characters: 15840,
        worldBooks: 19360,
        notes: 15840,
        preset: 5280,
        storyMemory: 8800,
        canonFacts: 8800,
        styleProfile: 5280
      }),
      defaults: Object.freeze({ strategy: 'sliding', memoryTopK: 10, noteRetrievalTopK: 5, noteFragmentChars: 1000 })
    }),
    '512k': Object.freeze({
      id: '512k',
      label: '512K 超长上下文',
      modelContextTokens: 512000,
      plannedInputTokens: 450560,
      budgets: Object.freeze({
        recentText: 166707,
        summary: 45056,
        longMemory: 36045,
        characters: 40550,
        worldBooks: 49562,
        notes: 40550,
        preset: 13517,
        storyMemory: 22528,
        canonFacts: 22528,
        styleProfile: 13517
      }),
      defaults: Object.freeze({ strategy: 'sliding', memoryTopK: 15, noteRetrievalTopK: 8, noteFragmentChars: 2000 })
    }),
    '1m': Object.freeze({
      id: '1m',
      label: '1M 百万上下文',
      modelContextTokens: 1000000,
      plannedInputTokens: 880000,
      budgets: Object.freeze({
        recentText: 325600,
        summary: 88000,
        longMemory: 70400,
        characters: 79200,
        worldBooks: 96800,
        notes: 79200,
        preset: 26400,
        storyMemory: 44000,
        canonFacts: 44000,
        styleProfile: 26400
      }),
      defaults: Object.freeze({ strategy: 'sliding', memoryTopK: 20, noteRetrievalTopK: 10, noteFragmentChars: 4000 })
    })
  });

  function asFiniteNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeContextWindowTokens(value) {
    const number = asFiniteNumber(value);
    if (number === null) return null;
    const normalized = Math.floor(number);
    if (normalized < MIN_CONTEXT_TOKENS || normalized > MAX_CONTEXT_TOKENS) return null;
    return normalized;
  }

  function resolveQuickPreset(maxContextTokens) {
    const normalized = normalizeContextWindowTokens(maxContextTokens);
    if (normalized === null) return null;
    if (normalized >= 1000000) return '1m';
    if (normalized >= 512000) return '512k';
    if (normalized >= 200000) return '200k';
    return 'custom-safe';
  }

  function normalizeBudgetValue(value) {
    const number = asFiniteNumber(value);
    return number === null ? 0 : Math.max(0, Math.floor(number));
  }

  function allocateBudgets(inputTokens, overrides) {
    const total = Math.max(0, Math.floor(inputTokens || 0));
    const budgets = {};
    let allocated = 0;
    const keys = Object.keys(BUDGET_RATIOS);
    keys.forEach((key, index) => {
      if (overrides && overrides[key] !== undefined) {
        budgets[key] = normalizeBudgetValue(overrides[key]);
      } else if (index === keys.length - 1) {
        budgets[key] = Math.max(0, total - allocated);
      } else {
        budgets[key] = Math.floor(total * BUDGET_RATIOS[key]);
      }
      allocated += budgets[key];
    });
    if (!overrides || overrides.recentText === undefined) {
      const difference = total - Object.values(budgets).reduce((sum, value) => sum + value, 0);
      budgets.recentText = Math.max(0, budgets.recentText + difference);
    }
    return budgets;
  }

  // 弹性分配：按素材实际规模重排预算份额。
  // - need：某类别的真实诉求（提示给的是实际 token；没有提示时退回软目标份额）
  // - 上限：need 最多到软目标的 ELASTIC_CEILING_MULTIPLIER 倍，防止单块吃掉整窗
  // - 分配器永远不超发 C；剩余额度回灌 recentText（滑窗是最宽容的落点）
  function allocateBudgetsElastic(inputTokens, overrides, hints) {
    const total = Math.max(0, Math.floor(inputTokens || 0));
    const keys = Object.keys(BUDGET_RATIOS);
    const modules = [];
    keys.forEach(key => {
      const meta = CATEGORY_META[key] || { priority: 5, relevance: 0.5, mandatory: false };
      const share = Math.floor(total * BUDGET_RATIOS[key]);
      const userCap = overrides && overrides[key] !== undefined ? normalizeBudgetValue(overrides[key]) : null;
      const hint = hints && hints[key] != null ? Math.max(0, Math.floor(Number(hints[key]))) : null;
      let need;
      if (userCap !== null) {
        need = hint != null ? Math.min(hint, userCap) : userCap;
      } else if (hint != null) {
        need = Math.min(hint, share * ELASTIC_CEILING_MULTIPLIER);
      } else {
        need = share;
      }
      modules.push({
        id: key,
        mandatory: meta.mandatory,
        priority: meta.priority,
        relevance: need > 0 ? meta.relevance : 0,
        need
      });
    });

    const allocator = resolveElasticBudget()?.allocate ? resolveElasticBudget() : null;
    if (!allocator) return allocateBudgets(total, overrides);

    const result = allocator.allocate(modules, total, { softRatio: 0.8, burstRatio: 0.95 });
    if (!result || result.status === 'blocked') return allocateBudgets(total, overrides);

    const budgets = {};
    let allocated = 0;
    keys.forEach(key => {
      budgets[key] = Math.max(0, Math.floor(result.allocations?.[key] || 0));
      allocated += budgets[key];
    });
    const leftover = total - allocated;
    if (leftover > 0) {
      const cap = overrides?.recentText == null ? total : normalizeBudgetValue(overrides.recentText);
      const extra = Math.min(Math.max(0, cap - budgets.recentText), leftover);
      budgets.recentText += extra;
      // Never exceed a user cap. If recent text is full, only categories with unknown
      // demand can borrow more (up to twice their soft share). Unusable space stays idle.
      let spare = leftover - extra;
      const borrowers = keys.filter(k => k !== 'recentText' && overrides?.[k] == null && hints?.[k] == null)
        .sort((a, b) => CATEGORY_META[b].priority - CATEGORY_META[a].priority);
      for (const k of borrowers) {
        if (spare <= 0) break;
        const ceiling = Math.floor(total * BUDGET_RATIOS[k]) * ELASTIC_CEILING_MULTIPLIER;
        const slice = Math.min(spare, Math.max(0, ceiling - budgets[k]));
        budgets[k] += slice;
        spare -= slice;
      }
    } else if (leftover < 0) {
      // 理论上不会发生（分配器不超发），保险起见从低优先级回收
      let remain = -leftover;
      const reducible = keys
        .filter(key => !(CATEGORY_META[key]?.mandatory))
        .sort((a, b) => (CATEGORY_META[a]?.priority || 0) - (CATEGORY_META[b]?.priority || 0));
      for (const key of reducible) {
        if (remain <= 0) break;
        const cut = Math.min(budgets[key], remain);
        budgets[key] -= cut;
        remain -= cut;
      }
    }
    return budgets;
  }

  function buildContextPlan(options) {
    const input = options || {};
    let modelContextTokens = normalizeContextWindowTokens(input.maxContextTokens ?? input.modelContextTokens);
    const requestedPreset = input.preset || input.quickPreset || null;
    const preset = CONTEXT_PRESETS[requestedPreset] || null;
    const warnings = [];
    const errors = [];
    let assumedFromPreset = false;
    const elasticMode = input.allocationMode === 'elastic';
    const contentHints = input.contentHints && typeof input.contentHints === 'object' ? input.contentHints : null;

    // 模型上下文未识别时，不静默自动套用；但若用户明确点选了 200k/512k/1m，
    // 按该预设声明的窗口套用（用户通常比检测更清楚自己模型的上限）。
    if (modelContextTokens === null && preset) {
      modelContextTokens = preset.modelContextTokens;
      assumedFromPreset = true;
      warnings.push('模型上下文未识别，已按所选预设套用');
    }

    if (modelContextTokens === null) {
      return {
        preset: requestedPreset || null,
        modelContextTokens: null,
        plannedInputTokens: 0,
        effectiveInputLimit: 0,
        outputReserveTokens: normalizeBudgetValue(input.maxOutputTokens || 4000),
        structuralReserveTokens: 0,
        budgets: allocateBudgets(0, input.budgets),
        assumedFromPreset: false,
        warnings: ['未识别模型最大上下文'],
        errors: ['model_context_unknown'],
        valid: false
      };
    }

    if (!assumedFromPreset && preset && preset.modelContextTokens > modelContextTokens) {
      warnings.push('所选预设超过当前模型能力，将按模型硬限制裁剪');
    }

    const outputReserveTokens = Math.max(0, normalizeBudgetValue(input.maxOutputTokens || 4000));
    const structuralReserveTokens = Math.max(
      MIN_STRUCTURAL_RESERVE,
      Math.floor(modelContextTokens * STRUCTURAL_RESERVE_RATIO)
    );
    const plannedInputTokens = Math.floor(modelContextTokens * INPUT_SAFETY_RATIO);
    const hardInputLimit = Math.max(0, modelContextTokens - outputReserveTokens - structuralReserveTokens);
    const effectiveInputLimit = Math.min(plannedInputTokens, hardInputLimit);
    const requestedBudgets = input.budgets || (preset && preset.modelContextTokens <= modelContextTokens ? preset.budgets : null);
    const budgets = elasticMode
      ? allocateBudgetsElastic(effectiveInputLimit, input.budgets, contentHints)
      : allocateBudgets(effectiveInputLimit, requestedBudgets);
    const plan = {
      preset: requestedPreset || resolveQuickPreset(modelContextTokens),
      modelContextTokens,
      plannedInputTokens,
      effectiveInputLimit,
      outputReserveTokens,
      structuralReserveTokens,
      hardInputLimit,
      budgets,
      allocationMode: elasticMode ? 'elastic' : 'ratio',
      defaults: preset ? preset.defaults : {},
      assumedFromPreset,
      warnings,
      errors,
      valid: true
    };
    const validation = validateContextPlan(plan);
    plan.warnings = [...new Set([...warnings, ...validation.warnings])];
    plan.errors = [...new Set([...errors, ...validation.errors])];
    plan.valid = plan.errors.length === 0;
    return plan;
  }

  function estimateWith(text, estimateTokens) {
    const fn = typeof estimateTokens === 'function'
      ? estimateTokens
      : value => Math.max(0, Math.ceil(String(value || '').length / 2));
    return Math.max(0, Number(fn(String(text || ''))) || 0);
  }

  function findReadableBoundary(text, length) {
    if (length >= text.length) return length;
    const start = Math.max(0, length - Math.min(80, length));
    for (let index = length; index >= start; index -= 1) {
      if (/\s|[。！？；：.!?;:\n]/.test(text[index - 1] || '')) return index;
    }
    return length;
  }

  function clipTextToTokenBudget(text, maxTokens, estimateTokens) {
    const original = String(text || '');
    const budget = normalizeBudgetValue(maxTokens);
    const originalEstimatedTokens = estimateWith(original, estimateTokens);
    if (!original || budget <= 0) {
      return { text: '', estimatedTokens: 0, clipped: Boolean(original), originalEstimatedTokens };
    }
    if (originalEstimatedTokens <= budget) {
      return { text: original, estimatedTokens: originalEstimatedTokens, clipped: false, originalEstimatedTokens };
    }

    const suffix = '\n...（内容已裁剪）';
    let low = 0;
    let high = original.length;
    let best = '';
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const boundary = findReadableBoundary(original, middle);
      const candidate = original.slice(0, boundary).trimEnd() + suffix;
      if (estimateWith(candidate, estimateTokens) <= budget) {
        best = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (!best && estimateWith(suffix, estimateTokens) <= budget) best = suffix;
    if (!best) best = '';
    return {
      text: best,
      estimatedTokens: estimateWith(best, estimateTokens),
      clipped: true,
      originalEstimatedTokens
    };
  }

  function getMessagePriority(message, index, messages, priorities) {
    if (message && Number.isFinite(Number(message.priority))) return Number(message.priority);
    if (Array.isArray(priorities) && Number.isFinite(Number(priorities[index]))) return Number(priorities[index]);
    if (priorities && typeof priorities === 'object') {
      const key = message?.kind || message?.role;
      if (key && Number.isFinite(Number(priorities[key]))) return Number(priorities[key]);
    }
    if (message?.kind === 'currentTask') return 1000;
    if (!message?.kind && index === messages.length - 1 && message?.role === 'user') return 1000;
    if (message?.kind === 'chapterSummary') return 90;
    if (message?.kind === 'storyMemory') return 88;
    if (message?.kind === 'canonFacts') return 86;
    if (message?.kind === 'recentText') return 70;
    if (message?.kind === 'styleProfile') return 65;
    if (message?.kind === 'system') return 60;
    if (message?.kind === 'note') return 55;
    if (message?.kind === 'worldbook') return 50;
    if (message?.kind === 'character') return 30;
    if (message?.kind === 'memory') return 20;
    if (message?.kind === 'storyOverview') return 10;
    return message?.role === 'system' ? 55 : 35;
  }

  function trimMessagesToContextLimit(options) {
    const input = options || {};
    const messages = Array.isArray(input.messages) ? input.messages : [];
    const maxContextTokens = normalizeContextWindowTokens(input.maxContextTokens);
    const maxOutputTokens = normalizeBudgetValue(input.maxOutputTokens || 0);
    const estimateTokens = input.estimateTokens;
    const structuralReserveTokens = maxContextTokens === null
      ? 0
      : Math.max(MIN_STRUCTURAL_RESERVE, Math.floor(maxContextTokens * STRUCTURAL_RESERVE_RATIO));
    const limit = maxContextTokens === null
      ? Number.MAX_SAFE_INTEGER
      : Math.max(0, maxContextTokens - maxOutputTokens - structuralReserveTokens);
    const working = messages.map(message => ({ ...message, content: String(message?.content || '') }));
    let estimatedInputTokens = working.reduce((sum, message) => sum + estimateWith(message.content, estimateTokens), 0);
    const clippedKinds = [];
    const candidates = working
      .map((message, index) => ({ message, index, priority: getMessagePriority(message, index, working, input.priorities) }))
      .sort((a, b) => a.priority - b.priority || a.index - b.index);

    for (const candidate of candidates) {
      if (estimatedInputTokens <= limit) break;
      const message = candidate.message;
      const currentTokens = estimateWith(message.content, estimateTokens);
      if (currentTokens <= 0) continue;
      const excess = estimatedInputTokens - limit;
      const target = Math.max(0, currentTokens - excess);
      const clipped = clipTextToTokenBudget(message.content, target, estimateTokens);
      if (clipped.text !== message.content) clippedKinds.push(message.kind || message.role || 'message');
      message.content = clipped.text;
      estimatedInputTokens -= currentTokens - clipped.estimatedTokens;
    }

    if (estimatedInputTokens > limit && working.length > 0) {
      const lastIndex = working.length - 1;
      const message = working[lastIndex];
      const currentTokens = estimateWith(message.content, estimateTokens);
      const clipped = clipTextToTokenBudget(message.content, Math.max(0, currentTokens - (estimatedInputTokens - limit)), estimateTokens);
      const wasClipped = clipped.text !== message.content;
      message.content = clipped.text;
      estimatedInputTokens -= currentTokens - clipped.estimatedTokens;
      if (wasClipped) clippedKinds.push(message.kind || message.role || 'currentTask');
    }

    return {
      messages: working.filter(message => message.content || message.role === 'system'),
      estimatedInputTokens,
      limit,
      clipped: clippedKinds.length > 0,
      clippedKinds: [...new Set(clippedKinds)]
    };
  }

  function validateContextPlan(plan) {
    const warnings = [];
    const errors = [];
    if (!plan || !plan.modelContextTokens) {
      errors.push('model_context_unknown');
      return { valid: false, warnings, errors };
    }
    if (plan.preset && CONTEXT_PRESETS[plan.preset] && CONTEXT_PRESETS[plan.preset].modelContextTokens > plan.modelContextTokens) {
      warnings.push('preset_exceeds_model_context');
    }
    const budgets = plan.budgets || {};
    const total = Object.keys(BUDGET_RATIOS).reduce((sum, key) => sum + normalizeBudgetValue(budgets[key]), 0);
    if (Object.keys(BUDGET_RATIOS).some(key => normalizeBudgetValue(budgets[key]) < 0)) errors.push('negative_budget');
    if (total > Math.max(0, Number(plan.effectiveInputLimit || 0))) errors.push('budget_total_exceeds_limit');
    if (Number(plan.outputReserveTokens || 0) + Number(plan.structuralReserveTokens || 0) > plan.modelContextTokens) {
      errors.push('reserve_exceeds_model_context');
    }
    return { valid: errors.length === 0, warnings: [...new Set(warnings)], errors: [...new Set(errors)] };
  }

  return {
    CONTEXT_PRESETS,
    normalizeContextWindowTokens,
    resolveQuickPreset,
    buildContextPlan,
    clipTextToTokenBudget,
    trimMessagesToContextLimit,
    validateContextPlan
  };
});
