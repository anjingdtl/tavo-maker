(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoNoteEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const DIMENSIONS = [
    'sentence_structure',
    'tone_emotion',
    'vocabulary',
    'character_voice',
    'narrative_rhythm'
  ];
  const DIMENSION_LABELS = {
    sentence_structure: '句式结构',
    tone_emotion: '语气与情感',
    vocabulary: '常用词汇与搭配',
    character_voice: '角色设定（叙述视角/口吻/身份）',
    narrative_rhythm: '叙事节奏'
  };
  const WEIGHT_LABELS = { 1: '适当参考', 2: '遵循', 3: '严格遵循' };
  const DEFAULT_STYLE_WEIGHTS = Object.freeze({
    sentence_structure: 2,
    tone_emotion: 2,
    vocabulary: 1,
    character_voice: 2,
    narrative_rhythm: 2
  });
  const DEFAULT_NOTE_CONFIG = Object.freeze({
    mode: 'none',
    styleWeights: DEFAULT_STYLE_WEIGHTS,
    retrievalTopK: 5,
    retrievalFragmentChars: 1000,
    enabledNoteIds: [],
    updatedAt: null
  });

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }

  function normalizeNoteConfig(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const weights = input.styleWeights && typeof input.styleWeights === 'object' ? input.styleWeights : {};
    const enabled = Array.isArray(input.enabledNoteIds) ? input.enabledNoteIds : [];
    return {
      mode: new Set(['none', 'style', 'retrieval']).has(input.mode) ? input.mode : 'none',
      styleWeights: DIMENSIONS.reduce((result, key) => {
        result[key] = clampInt(weights[key], 0, 3, DEFAULT_STYLE_WEIGHTS[key]);
        return result;
      }, {}),
      retrievalTopK: clampInt(input.retrievalTopK, 1, 20, DEFAULT_NOTE_CONFIG.retrievalTopK),
      retrievalFragmentChars: clampInt(input.retrievalFragmentChars, 200, 4000, DEFAULT_NOTE_CONFIG.retrievalFragmentChars),
      enabledNoteIds: [...new Set(enabled.map(value => String(value || '').trim()).filter(Boolean))],
      updatedAt: Number.isFinite(Number(input.updatedAt)) ? Number(input.updatedAt) : null
    };
  }

  function emptyProfile(noteId) {
    return {
      noteId: String(noteId || ''),
      profileText: '',
      profileJson: DIMENSIONS.reduce((result, key) => { result[key] = ''; return result; }, {}),
      analyzedAt: null,
      sourceHash: ''
    };
  }

  function normalizeProfileJson(value) {
    let parsed = value;
    if (typeof value === 'string') {
      try { parsed = JSON.parse(value); } catch { parsed = {}; }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};
    return DIMENSIONS.reduce((result, key) => {
      result[key] = typeof parsed[key] === 'string' ? parsed[key].trim() : String(parsed[key] || '').trim();
      return result;
    }, {});
  }

  function normalizeStyleProfileMap(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const entries = Array.isArray(raw) ? raw.map(item => [item?.noteId, item]) : Object.entries(raw);
    const result = {};
    entries.forEach(([key, value]) => {
      if (!value || typeof value !== 'object') return;
      const noteId = String(value.noteId ?? key ?? '').trim();
      if (!noteId) return;
      const profile = emptyProfile(noteId);
      profile.profileText = typeof value.profileText === 'string' ? value.profileText.trim() : '';
      profile.profileJson = normalizeProfileJson(value.profileJson);
      profile.analyzedAt = Number.isFinite(Number(value.analyzedAt)) ? Number(value.analyzedAt) : null;
      profile.sourceHash = typeof value.sourceHash === 'string' ? value.sourceHash : '';
      result[noteId] = profile;
    });
    return result;
  }

  function computeNoteSourceHash(content) {
    // Style analysis trims surrounding whitespace before sending content to the
    // model. Hash the same canonical form so imported trailing newlines do not
    // make a freshly generated profile look stale immediately.
    const text = String(content || '').replace(/\r\n?/g, '\n').trim();
    let hash = 0;
    for (let index = 0; index < text.length; index += 1) {
      hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
    }
    return Math.abs(hash).toString(16).padStart(8, '0') + '_' + text.length.toString(16);
  }

  function parseStyleProfile(text) {
    let source = String(text || '').trim();
    const fence = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) source = fence[1].trim();
    const start = source.indexOf('{');
    const end = source.lastIndexOf('}');
    if (start >= 0 && end > start) source = source.slice(start, end + 1);
    try {
      const parsed = JSON.parse(source);
      return normalizeProfileJson(parsed);
    } catch {
      return null;
    }
  }

  function mergeStyleProfiles(profiles, weights) {
    const normalizedWeights = normalizeNoteConfig({ styleWeights: weights }).styleWeights;
    const values = DIMENSIONS.reduce((result, key) => { result[key] = []; return result; }, {});
    (Array.isArray(profiles) ? profiles : []).forEach(profile => {
      const json = normalizeProfileJson(profile?.profileJson);
      DIMENSIONS.forEach(key => { if (json[key]) values[key].push(json[key]); });
    });
    return DIMENSIONS
      .filter(key => normalizedWeights[key] > 0 && values[key].length > 0)
      .map(key => `【${DIMENSION_LABELS[key]}】（${WEIGHT_LABELS[normalizedWeights[key]]}）${values[key].join(' / ')}`)
      .join('\n');
  }

  function tokenizeRetrievalQuery(text) {
    const source = String(text || '').toLowerCase();
    const words = source
      .replace(/[\s，。、！？；：“”‘’（）【】《》\-—…,.!?;:"'()[\]{}]/g, ' ')
      .split(/\s+/)
      .map(value => value.trim())
      .filter(value => value.length >= 2);
    const chineseTerms = [];
    words.forEach(word => {
      if (!/^[\u4e00-\u9fff]+$/.test(word)) return;
      for (let length = 2; length <= Math.min(6, word.length); length += 1) {
        for (let start = 0; start <= word.length - length; start += 1) {
          chineseTerms.push(word.slice(start, start + length));
        }
      }
    });
    return [...new Set([...words, ...chineseTerms])];
  }

  function buildQueryText(query) {
    return typeof query === 'string' ? query : [
      query?.chapterTitle,
      query?.chapterSynopsis,
      query?.previousEnding,
      query?.userPrompt
    ].filter(Boolean).join('\n');
  }

  function prefilterNoteFragments(notes, query, fragmentChars) {
    const maxChars = clampInt(fragmentChars, 200, 4000, 1000);
    const keywords = tokenizeRetrievalQuery(buildQueryText(query));
    const results = [];
    (Array.isArray(notes) ? notes : []).forEach(note => {
      if (!note || note.enabled === false || !note.id) return;
      const content = String(note.content || '');
      if (!content) return;
      const lowerContent = content.toLowerCase();
      const fragments = [];
      keywords.forEach(keyword => {
        if (fragments.length >= 3) return;
        const index = lowerContent.indexOf(keyword.toLowerCase());
        if (index < 0) return;
        const radius = Math.max(0, Math.floor((maxChars - keyword.length) / 2));
        const fragment = content.slice(Math.max(0, index - radius), Math.min(content.length, index + keyword.length + radius));
        if (fragment && !fragments.includes(fragment)) fragments.push(fragment);
      });
      if (fragments.length) results.push({ noteId: String(note.id), noteTitle: String(note.title || '无标题'), fragments });
    });
    return results;
  }

  function validateRetrievedFragments(selected, candidates, topK) {
    const candidateMap = new Map();
    (Array.isArray(candidates) ? candidates : []).forEach(candidate => {
      candidateMap.set(String(candidate.noteId), candidate);
    });
    const limit = clampInt(topK, 1, 20, 5);
    const accepted = [];
    (Array.isArray(selected) ? selected : []).forEach(item => {
      if (accepted.length >= limit || !item) return;
      const candidate = candidateMap.get(String(item.noteId));
      if (!candidate) return;
      const rawFragment = String(item.fragment || '');
      const exact = candidate.fragments.find(fragment => fragment === rawFragment);
      const contained = exact || candidate.fragments.find(fragment => fragment.includes(rawFragment) || rawFragment.includes(fragment));
      const fragment = contained || candidate.fragments[0];
      if (!fragment) return;
      if (accepted.some(existing => existing.noteId === String(item.noteId) && existing.fragment === fragment)) return;
      accepted.push({
        noteId: String(item.noteId),
        noteTitle: String(item.noteTitle || candidate.noteTitle || '无标题'),
        fragment,
        relevance: String(item.relevance || '模型筛选')
      });
    });
    return accepted;
  }

  function buildStyleContextText(profiles, weights) {
    const merged = mergeStyleProfiles(profiles, weights);
    return merged ? '以下是本次写作必须遵循的联合风格画像，请按照各维度权重进行仿写：\n\n' + merged : '';
  }

  function buildRetrievalContextText(fragments) {
    const items = Array.isArray(fragments) ? fragments.filter(item => item && item.fragment) : [];
    if (!items.length) return '';
    return '以下是本次写作可参考的资料片段，请结合上下文合理引用：\n\n' + items
      .map(item => `[笔记「${item.noteTitle || '无标题'}」] ${item.fragment}`)
      .join('\n');
  }

  /**
   * Normalize retrieval query for cache keys only.
   * Strips pipeline stage scaffolding and draft bodies so review/fact/proof
   * share the same cache entry while real creative intents stay distinct.
   * Ranking LLM calls should still use the original query.
   */
  function normalizeRetrievalCacheQuery(query) {
    const input = query && typeof query === 'object' ? query : {};
    let taskHint = String(input.userPrompt || input.taskHint || '');
    taskHint = taskHint
      .replace(/---BEGIN---[\s\S]*?---END---/gi, ' ')
      .replace(/【审阅(?:编辑)?意见】[\s\S]*?(?=【|$)/g, ' ')
      .replace(/【事实核查结果】[\s\S]*?(?=【|$)/g, ' ')
      .replace(/【核查结果】[\s\S]*?(?=【|$)/g, ' ')
      .replace(/请(?:严格按\s*JSON\s*格式输出)?(?:审阅|核查|校对)[^。\n]{0,80}[。\n]?/g, ' ')
      .replace(/请输出修改后的完整文本[。\n]?/g, ' ')
      .replace(/以下是需要校对修改的初稿[：:\s]*/g, ' ')
      .replace(/初稿[：:]\s*/g, ' ')
      .replace(/请审阅[：:\s]*/g, ' ')
      .replace(/请核查[：:\s]*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    return {
      chapterTitle: String(input.chapterTitle || '').trim(),
      chapterSynopsis: String(input.chapterSynopsis || '').trim(),
      previousEnding: String(input.previousEnding || '').trim().slice(-500),
      taskHint
    };
  }

  function buildNoteRetrievalCacheKey(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const notes = Array.isArray(opts.notes) ? opts.notes : [];
    const normalizedQuery = normalizeRetrievalCacheQuery(opts.query);
    return JSON.stringify({
      project: String(opts.project || 'novel'),
      notes: notes.map(note => ({
        id: String(note?.id ?? note?.noteId ?? ''),
        hash: String(note?.hash || '')
      })),
      updatedAt: opts.updatedAt == null ? null : opts.updatedAt,
      query: normalizedQuery,
      fragmentChars: Number(opts.fragmentChars) || 0
    });
  }

  return {
    DEFAULT_NOTE_CONFIG,
    DEFAULT_STYLE_WEIGHTS,
    normalizeNoteConfig,
    normalizeStyleProfileMap,
    computeNoteSourceHash,
    parseStyleProfile,
    mergeStyleProfiles,
    tokenizeRetrievalQuery,
    prefilterNoteFragments,
    validateRetrievedFragments,
    buildStyleContextText,
    buildRetrievalContextText,
    normalizeRetrievalCacheQuery,
    buildNoteRetrievalCacheKey
  };
});
