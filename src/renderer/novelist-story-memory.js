(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoStoryMemory = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ================= 常量（移植自 tavo-mini-ref storyMemory 各模块） =================
  const MAX_PATCH_ITEM_EVIDENCE = 3;
  const MAX_EVIDENCE_CHAPTERS = 20;
  const MAX_COMPLETED_BEATS = 20;
  const MAX_RESOLVED_THREADS = 30;
  const ARCHIVE_DIGEST_MAX_CHARS = 3000;
  const PROTOCOL_SAFETY_TOKENS = 256;
  const MIN_CHECKPOINT_OUTPUT_TOKENS = 2400;
  const MAX_RAW_CHAPTERS = 10;
  const MAX_PHYSICAL_REQUESTS = 3;
  const DEFAULT_BATCH_SIZE = 3;
  const DEFAULT_MAX_BATCH_SIZE = 10;
  const DEFAULT_INTERVAL = 10;

  const STATUSES = ['empty', 'clean', 'dirty', 'rebuilding', 'failed'];
  const OBS_KINDS = ['character', 'relationship', 'mainline'];
  const KIND_OPS = {
    character: ['new', 'state', 'add', 'remove', 'alias'],
    relationship: ['new', 'update'],
    mainline: ['arc', 'objective', 'conflict', 'thread', 'foreshadowing', 'timeline', 'beat']
  };
  const CHAR_STATE_FIELDS = ['location', 'physicalState', 'emotionalState', 'currentGoal', 'status'];
  const CHAR_SET_FIELDS = ['knowledge', 'possessions', 'secrets'];
  const CHARACTER_STATUSES = ['active', 'inactive', 'missing', 'dead', 'unknown'];
  const TRUST_LEVELS = ['hostile', 'low', 'uncertain', 'medium', 'high', 'absolute', 'unknown'];
  const THREAD_PRIORITIES = ['critical', 'high', 'normal', 'low'];
  const THREAD_PRIORITY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };

  // ================= 基础工具 =================
  function asText(value) {
    if (typeof value === 'string') return value;
    if (value == null) return '';
    return String(value);
  }

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }

  // 合法章节位置：有限非负整数（与参考仓库 isValidChapterPosition 一致）。
  function isValidPos(value) {
    return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
  }

  // 角色名归一：去空白与标点、转小写（参考 normalizeName 的强化版）。
  function normalizeName(value) {
    return asText(value).replace(/[\s\p{P}]/gu, '').toLowerCase();
  }

  function uniqueSorted(values) {
    return [...new Set((Array.isArray(values) ? values : []).map(v => asText(v).trim()).filter(Boolean))].sort();
  }

  function uniqueInts(values) {
    const seen = new Set();
    const out = [];
    for (const v of Array.isArray(values) ? values : []) {
      const n = Number(v);
      if (!Number.isInteger(n) || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
  }

  function recentEvidence(existing, newIds) {
    return uniqueInts([...(Array.isArray(existing) ? existing : []), ...newIds]).slice(-MAX_EVIDENCE_CHAPTERS);
  }

  // djb2 稳定指纹（禁随机，同输入恒同输出），用作角色/关系/主线实体 ID。
  function djb2(text) {
    let hash = 5381;
    for (let i = 0; i < text.length; i += 1) {
      hash = ((hash << 5) + hash) ^ text.charCodeAt(i);
    }
    return (hash >>> 0).toString(36);
  }

  // 双质数 FNV 变体，移植自 storyMemoryFingerprint.ts stableTextFingerprint。
  const PRIME_A = 4294967291;
  const PRIME_B = 4294967279;

  function stableTextFingerprint(text) {
    let first = 2166136261;
    let second = 2246822519;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      first = (first * 16777619 + code + i) % PRIME_A;
      second = (second * 3266489917 + code * 131) % PRIME_B;
    }
    return first.toString(36).padStart(7, '0') + second.toString(36).padStart(7, '0');
  }

  // canonical 序列化：对象键排序 + 集合型数组排序，保证字节级确定性。
  const SET_ARRAY_KEYS = new Set([
    'aliases', 'stableTraits', 'affiliations', 'knowledge', 'possessions', 'secrets',
    'evidenceChapterIds', 'parties', 'ownerCharacterIds', 'keywords'
  ]);

  function canonicalize(value, parentKey) {
    if (Array.isArray(value)) {
      const items = value.map(item => canonicalize(item, ''));
      if (SET_ARRAY_KEYS.has(parentKey)) {
        return [...new Set(items.map(item => JSON.stringify(item)))].sort().map(t => JSON.parse(t));
      }
      return items;
    }
    if (value && typeof value === 'object') {
      const result = {};
      Object.keys(value).sort().forEach(key => {
        result[key] = canonicalize(value[key], key);
      });
      return result;
    }
    return value;
  }

  function canonicalStringify(value) {
    return JSON.stringify(canonicalize(value, ''));
  }

  // token 估算统一约定：汉字每字 1 token，其余按码点 4 字符折 1（向上取整）。
  const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|[\uD840-\uD869][\uDC00-\uDD70]/g;

  function estimateTokens(text) {
    const str = asText(text);
    const total = Array.from(str).length;
    const hits = str.match(CJK_RE);
    const cjk = hits ? hits.length : 0;
    return cjk + Math.ceil((total - cjk) / 4);
  }

  function cloneState(state) {
    return JSON.parse(canonicalStringify(state));
  }

  function businessFingerprint(state) {
    return stableTextFingerprint(canonicalStringify({
      schemaVersion: 1,
      throughPosition: state.throughPosition,
      characters: state.characters,
      relationships: state.relationships,
      mainline: state.mainline
    }));
  }

  function resolveAvailableId(baseId, list) {
    const used = new Set(list.map(x => x.id));
    if (!used.has(baseId)) return baseId;
    let suffix = 2;
    while (used.has(baseId + '_' + suffix)) suffix += 1;
    return baseId + '_' + suffix;
  }

  function listText(values) {
    return (Array.isArray(values) ? values.filter(Boolean) : []).join('、') || '无';
  }

  // ================= 1. createEmptyState =================
  function createEmptyState() {
    return {
      schemaVersion: 1,
      throughPosition: null,
      characters: [],
      relationships: [],
      mainline: {
        currentArc: '',
        currentObjective: '',
        activeConflicts: [],
        openThreads: [],
        foreshadowing: [],
        timelineAnchors: [],
        recentCompletedBeats: [],
        recentResolvedThreads: [],
        archiveDigest: ''
      },
      metadata: {
        status: 'empty',
        stateFingerprint: '',
        estimatedTokens: 0,
        dirtyFromPosition: null
      }
    };
  }

  function mainlineContentEmpty(mainline) {
    return !asText(mainline.currentArc).trim()
      && !asText(mainline.currentObjective).trim()
      && mainline.activeConflicts.length === 0
      && mainline.openThreads.length === 0
      && mainline.foreshadowing.length === 0
      && mainline.timelineAnchors.length === 0
      && mainline.recentCompletedBeats.length === 0
      && mainline.recentResolvedThreads.length === 0
      && !asText(mainline.archiveDigest).trim();
  }

  function normalizeCurrentState(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
      location: asText(src.location).trim(),
      physicalState: asText(src.physicalState).trim(),
      emotionalState: asText(src.emotionalState).trim(),
      currentGoal: asText(src.currentGoal).trim(),
      knowledge: uniqueSorted(src.knowledge),
      possessions: uniqueSorted(src.possessions),
      secrets: uniqueSorted(src.secrets)
    };
  }

  // ================= 2. normalizeState =================
  function normalizeState(raw) {
    const fixes = [];
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      fixes.push('state_not_object');
      return { state: createEmptyState(), fixes };
    }
    const s = cloneState(raw);
    if (s.schemaVersion !== 1) {
      s.schemaVersion = 1;
      fixes.push('schema_version_normalized');
    }
    if (s.throughPosition !== null && !isValidPos(s.throughPosition)) {
      s.throughPosition = null;
      fixes.push('through_position_invalid');
    }

    // 角色：按名字/别名归并，别名去重排序，ID 稳定（djb2）。
    if (!Array.isArray(s.characters)) {
      s.characters = [];
      fixes.push('characters_reset');
    }
    const characters = [];
    for (const item of s.characters) {
      if (!item || typeof item !== 'object') {
        fixes.push('character_entry_dropped');
        continue;
      }
      const name = asText(item.canonicalName).trim();
      const key = normalizeName(name);
      if (!key) {
        fixes.push('character_entry_dropped');
        continue;
      }
      const entry = {
        id: asText(item.id).trim() || ('char_' + djb2(key)),
        canonicalName: name,
        aliases: uniqueSorted(item.aliases),
        role: asText(item.role).trim(),
        status: CHARACTER_STATUSES.includes(item.status) ? item.status : 'unknown',
        currentState: normalizeCurrentState(item.currentState),
        firstPosition: isValidPos(item.firstPosition) ? item.firstPosition : 0,
        lastPosition: isValidPos(item.lastPosition) ? item.lastPosition : 0,
        evidenceChapterIds: uniqueInts(item.evidenceChapterIds)
      };
      const newKeys = new Set([key, ...entry.aliases.map(normalizeName)]);
      const existing = characters.find(c => {
        const existingKeys = new Set([normalizeName(c.canonicalName), ...c.aliases.map(normalizeName)]);
        for (const k of newKeys) {
          if (existingKeys.has(k)) return true;
        }
        return false;
      });
      if (existing) {
        existing.aliases = uniqueSorted([...existing.aliases, ...entry.aliases, entry.canonicalName]);
        existing.evidenceChapterIds = uniqueInts([...existing.evidenceChapterIds, ...entry.evidenceChapterIds]);
        fixes.push('character_merged_by_name');
      } else {
        characters.push(entry);
      }
    }
    s.characters = characters;

    // 关系：按规范化角色对归并（双向关系互为镜像）。
    if (!Array.isArray(s.relationships)) {
      s.relationships = [];
      fixes.push('relationships_reset');
    }
    const relationships = [];
    for (const item of s.relationships) {
      if (!item || typeof item !== 'object') {
        fixes.push('relationship_entry_dropped');
        continue;
      }
      const from = asText(item.from).trim();
      const to = asText(item.to).trim();
      if (!from || !to) {
        fixes.push('relationship_entry_dropped');
        continue;
      }
      const entry = {
        id: asText(item.id).trim() || ('rel_' + djb2(normalizeName(from) + '|' + normalizeName(to))),
        from,
        to,
        direction: item.direction === 'directed' ? 'directed' : 'bidirectional',
        type: asText(item.type).trim(),
        state: asText(item.state).trim(),
        trust: TRUST_LEVELS.includes(item.trust) ? item.trust : 'unknown',
        position: isValidPos(item.position) ? item.position : 0,
        lastPosition: isValidPos(item.lastPosition) ? item.lastPosition : 0,
        evidenceChapterIds: uniqueInts(item.evidenceChapterIds)
      };
      const pair = normalizeName(from) + '|' + normalizeName(to);
      const revPair = normalizeName(to) + '|' + normalizeName(from);
      const existing = relationships.find(r => {
        const k = normalizeName(r.from) + '|' + normalizeName(r.to);
        return k === pair || (r.direction === 'bidirectional' && k === revPair);
      });
      if (existing) {
        existing.type = entry.type || existing.type;
        existing.state = entry.state || existing.state;
        existing.trust = entry.trust;
        existing.lastPosition = Math.max(existing.lastPosition, entry.lastPosition);
        existing.evidenceChapterIds = uniqueInts([...existing.evidenceChapterIds, ...entry.evidenceChapterIds]);
        fixes.push('relationship_merged_by_pair');
      } else {
        relationships.push(entry);
      }
    }
    s.relationships = relationships;

    // 主线：结构字段归一 + archiveDigest 截断。
    if (s.mainline === null || typeof s.mainline !== 'object' || Array.isArray(s.mainline)) {
      s.mainline = {};
      fixes.push('mainline_reset');
    }
    const m = s.mainline;
    const cleanArray = (value, test) => {
      if (!Array.isArray(value)) {
        fixes.push('mainline_array_reset');
        return [];
      }
      const kept = value.filter(item => {
        if (!item || typeof item !== 'object') return false;
        return test(item);
      });
      if (kept.length !== value.length) fixes.push('mainline_entries_dropped');
      return kept;
    };
    const fixedMainline = {
      currentArc: asText(m.currentArc).trim(),
      currentObjective: asText(m.currentObjective).trim(),
      activeConflicts: cleanArray(m.activeConflicts, item => asText(item.title).trim()),
      openThreads: cleanArray(m.openThreads, item => asText(item.title).trim()),
      foreshadowing: cleanArray(m.foreshadowing, item => asText(item.setup).trim()),
      timelineAnchors: cleanArray(m.timelineAnchors, item => asText(item.label).trim() || asText(item.event).trim()),
      recentCompletedBeats: cleanArray(m.recentCompletedBeats, item => asText(item.summary).trim()),
      recentResolvedThreads: cleanArray(m.recentResolvedThreads, item => asText(item.title).trim()),
      archiveDigest: asText(m.archiveDigest)
    };
    if (fixedMainline.archiveDigest.length > ARCHIVE_DIGEST_MAX_CHARS) {
      fixedMainline.archiveDigest = fixedMainline.archiveDigest.slice(-ARCHIVE_DIGEST_MAX_CHARS);
      fixes.push('archive_digest_truncated');
    }
    for (const c of fixedMainline.activeConflicts) c.lastPosition = isValidPos(c.lastPosition) ? c.lastPosition : 0;
    for (const t of fixedMainline.openThreads) {
      t.openedPosition = isValidPos(t.openedPosition) ? t.openedPosition : 0;
      t.lastPosition = isValidPos(t.lastPosition) ? t.lastPosition : 0;
      t.priority = THREAD_PRIORITIES.includes(t.priority) ? t.priority : 'normal';
    }
    for (const f of fixedMainline.foreshadowing) {
      f.openedPosition = isValidPos(f.openedPosition) ? f.openedPosition : 0;
      f.lastPosition = isValidPos(f.lastPosition) ? f.lastPosition : 0;
      f.status = ['open', 'partially_paid', 'paid'].includes(f.status) ? f.status : 'open';
    }
    for (const a of fixedMainline.timelineAnchors) a.position = isValidPos(a.position) ? a.position : 0;
    for (const b of fixedMainline.recentCompletedBeats) b.position = isValidPos(b.position) ? b.position : 0;
    for (const r of fixedMainline.recentResolvedThreads) {
      r.openedPosition = isValidPos(r.openedPosition) ? r.openedPosition : 0;
      r.resolvedPosition = isValidPos(r.resolvedPosition) ? r.resolvedPosition : 0;
    }
    s.mainline = fixedMainline;

    // metadata：status 白名单、一致性、指纹与 token 重算。
    const meta = s.metadata && typeof s.metadata === 'object' && !Array.isArray(s.metadata) ? s.metadata : {};
    const emptyContent = s.throughPosition == null
      && s.characters.length === 0
      && s.relationships.length === 0
      && mainlineContentEmpty(s.mainline);
    let status = STATUSES.includes(meta.status) ? meta.status : 'empty';
    if (meta.status !== status) fixes.push('status_normalized');
    if (emptyContent && status !== 'empty' && status !== 'rebuilding') {
      status = 'empty';
      fixes.push('status_reset_empty');
    }
    if (!emptyContent && status === 'empty') {
      status = 'clean';
      fixes.push('status_reset_clean');
    }
    const dirtyValid = isValidPos(meta.dirtyFromPosition) ? meta.dirtyFromPosition : null;
    if (meta.dirtyFromPosition != null && dirtyValid === null) fixes.push('dirty_position_invalid');
    if (status === 'clean' && dirtyValid !== null) {
      status = 'dirty';
      fixes.push('clean_with_dirty_marked');
    }
    s.metadata = {
      status,
      stateFingerprint: asText(meta.stateFingerprint),
      estimatedTokens: Number.isFinite(Number(meta.estimatedTokens)) && Number(meta.estimatedTokens) >= 0
        ? Math.floor(Number(meta.estimatedTokens))
        : 0,
      dirtyFromPosition: status === 'clean' ? null : dirtyValid
    };

    const fingerprint = businessFingerprint(s);
    if (s.metadata.stateFingerprint !== fingerprint) {
      s.metadata.stateFingerprint = fingerprint;
      fixes.push('fingerprint_recomputed');
    }
    const tokens = estimateTokens(canonicalStringify(s));
    if (s.metadata.estimatedTokens !== tokens) {
      s.metadata.estimatedTokens = tokens;
      fixes.push('estimated_tokens_recomputed');
    }
    return { state: s, fixes };
  }

  // ================= 3. parseObservations =================
  function extractFencedJson(text) {
    const str = asText(text);
    const fence = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) return fence[1].trim();
    return str.trim();
  }

  function normalizeContext(ctx) {
    const context = ctx && typeof ctx === 'object' ? ctx : {};
    const chaptersById = new Map();
    const lengthById = new Map();
    const contentById = new Map();
    const chapters = Array.isArray(context.chapters) ? context.chapters : [];
    for (const c of chapters) {
      if (!c || typeof c !== 'object') continue;
      const id = Number(c.id);
      if (!Number.isInteger(id)) continue;
      const position = isValidPos(c.position) ? c.position : -1;
      chaptersById.set(id, { id, position });
      let length = null;
      if (typeof c.textLength === 'number' && Number.isFinite(c.textLength)) length = Math.floor(c.textLength);
      else if (typeof c.length === 'number' && Number.isFinite(c.length)) length = Math.floor(c.length);
      else if (typeof c.content === 'string') length = Array.from(c.content).length;
      if (length !== null) lengthById.set(id, length);
      if (typeof c.content === 'string') contentById.set(id, c.content);
    }
    const through = isValidPos(context.throughPosition) ? context.throughPosition : Number.MAX_SAFE_INTEGER;
    return { chaptersById, lengthById, contentById, through };
  }

  function validateEvidence(rawEvidence, idx, ctx, errors) {
    const list = Array.isArray(rawEvidence) ? rawEvidence : [];
    // Check *all* source references before dropping invalid ones or displaying at most three.
    if (list.some(ev => ctx.chaptersById.get(Number(ev?.chapterId))?.position > ctx.through)) {
      errors.push('observation#' + idx + '：含未来证据，时间边界倒灌，整条丢弃');
      return [];
    }
    const kept = [];
    list.forEach((ev, j) => {
      if (!ev || typeof ev !== 'object') {
        errors.push(`observation#${idx} evidence#${j}：非对象，已剔除`);
        return;
      }
      const chapterId = Number(ev.chapterId);
      const chapter = ctx.chaptersById.get(chapterId);
      if (!chapter) {
        errors.push(`observation#${idx} evidence#${j}：未知章节(${chapterId})，已剔除`);
        return;
      }
      const start = Number(ev.charStart);
      const end = Number(ev.charEnd);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
        errors.push(`observation#${idx} evidence#${j}：非法区间(${start},${end})，已剔除`);
        return;
      }
      const length = ctx.lengthById.get(chapterId);
      if (length != null && end > length) {
        errors.push(`observation#${idx} evidence#${j}：越界(end=${end}>${length})，已剔除`);
        return;
      }
      const content = ctx.contentById.get(chapterId);
      const quote = asText(ev.quote);
      if (content != null && (quote === '' || Array.from(content).slice(start, end).join('') !== quote)) {
        errors.push(`observation#${idx} evidence#${j}：quote 与原文不匹配，已剔除`);
        return;
      }
      kept.push({ chapterId, charStart: start, charEnd: end, quote, position: chapter.position });
    });
    if (kept.length > MAX_PATCH_ITEM_EVIDENCE) {
      errors.push('observation#' + idx + '：证据超过上限，保留首末章等关键证据');
      return mergeEvidencePreservingTemporalBoundary(kept);
    }
    return kept;
  }

  function parseObservations(text, ctx) {
    const errors = [];
    const context = normalizeContext(ctx);
    const json = extractFencedJson(text);
    let parsed = null;
    try {
      parsed = JSON.parse(json);
    } catch {
      errors.push('invalid_json');
      return { ok: false, observations: [], errors };
    }
    let rawList = null;
    if (Array.isArray(parsed)) rawList = parsed;
    else if (parsed && typeof parsed === 'object') {
      if (Array.isArray(parsed.observations)) rawList = parsed.observations;
      else if (Array.isArray(parsed.patches)) rawList = parsed.patches;
    }
    if (!rawList) {
      errors.push('missing_observation_list');
      return { ok: false, observations: [], errors };
    }
    const observations = [];
    rawList.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        errors.push(`observation#${idx}：不是对象，已丢弃`);
        return;
      }
      const kind = asText(raw.kind);
      if (!OBS_KINDS.includes(kind)) {
        errors.push(`observation#${idx}：非法 kind(${kind || '空'})，已丢弃`);
        return;
      }
      const op = asText(raw.op);
      if (!KIND_OPS[kind].includes(op)) {
        errors.push(`observation#${idx}：非法 op(${kind}:${op || '空'})，已丢弃`);
        return;
      }
      const field = asText(raw.field).trim();
      const value = asText(raw.value).trim();
      // 必填校验：按 kind/op 检查关键字段。
      if (kind === 'character') {
        if (op === 'new' && !(asText(raw.name).trim() || value)) {
          errors.push(`observation#${idx}：character new 缺少名称，已丢弃`);
          return;
        }
        if (op === 'state' && !CHAR_STATE_FIELDS.includes(field)) {
          errors.push(`observation#${idx}：非法 state field(${field || '空'})，已丢弃`);
          return;
        }
        if ((op === 'add' || op === 'remove') && !CHAR_SET_FIELDS.includes(field)) {
          errors.push(`observation#${idx}：非法 set field(${field || '空'})，已丢弃`);
          return;
        }
        if (op === 'alias' && !value) {
          errors.push(`observation#${idx}：alias 缺少 value，已丢弃`);
          return;
        }
      }
      if (kind === 'relationship' && (!asText(raw.from).trim() || !asText(raw.to).trim())) {
        errors.push(`observation#${idx}：relationship 缺少 from/to，已丢弃`);
        return;
      }
      if (kind === 'mainline' && ['beat', 'timeline', 'conflict', 'thread', 'foreshadowing'].includes(op) && !value) {
        errors.push(`observation#${idx}：mainline ${op} 缺少 value，已丢弃`);
        return;
      }
      const evidence = validateEvidence(raw.evidence, idx, context, errors);
      if (evidence.length === 0) {
        errors.push(`observation#${idx}：无有效证据，已丢弃`);
        return;
      }
      observations.push({
        kind,
        op,
        field,
        value,
        name: asText(raw.name).trim(),
        aliases: Array.isArray(raw.aliases) ? raw.aliases.map(t => asText(t).trim()).filter(Boolean) : [],
        role: asText(raw.role).trim(),
        status: asText(raw.status).trim(),
        direction: asText(raw.direction).trim(),
        from: asText(raw.from).trim(),
        to: asText(raw.to).trim(),
        state: asText(raw.state).trim(),
        payoff: asText(raw.payoff).trim(),
        priority: asText(raw.priority).trim(),
        label: asText(raw.label).trim(),
        pinned: raw.pinned === true,
        trust: asText(raw.trust).trim(),
        initialState: raw.initialState && typeof raw.initialState === 'object' && !Array.isArray(raw.initialState)
          ? normalizeCurrentState(raw.initialState)
          : null,
        evidence,
        index: idx
      });
    });
    return { ok: observations.length > 0, observations, errors };
  }

  // ================= 4. compilePatch =================
  // 证据合并：去重、按章节时间序排列、超限时保留首章/末章（移植自
  // storyMemoryObservationCompiler.ts mergeEvidencePreservingTemporalBoundary）。
  function mergeEvidencePreservingTemporalBoundary(evidence) {
    const seen = new Set();
    const merged = [];
    for (const item of evidence) {
      const key = item.chapterId + '\u0000' + item.quote;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    const groups = new Map();
    merged.forEach((item, i) => {
      const group = groups.get(item.chapterId);
      if (group) group.items.push(item);
      else groups.set(item.chapterId, { items: [item], firstIndex: i });
    });
    const orderedGroups = [...groups.entries()].sort((a, b) => {
      const left = a[1].items[0].position;
      const right = b[1].items[0].position;
      if (left != null && right != null) return left - right;
      if (left != null) return -1;
      if (right != null) return 1;
      return a[1].firstIndex - b[1].firstIndex;
    });
    const ordered = orderedGroups.flatMap(([, group]) => group.items);
    if (ordered.length <= MAX_PATCH_ITEM_EVIDENCE) return ordered;
    if (orderedGroups.length === 1) return ordered.slice(0, MAX_PATCH_ITEM_EVIDENCE);

    const selected = new Set();
    const pick = item => {
      if (item) selected.add(item);
    };
    const firstGroup = orderedGroups[0][1];
    const lastGroup = orderedGroups[orderedGroups.length - 1][1];
    pick(firstGroup.items[0]);
    pick(lastGroup.items[lastGroup.items.length - 1]);
    if (orderedGroups.length === 2) {
      const fills = [...orderedGroups[0][1].items.slice().reverse(), ...orderedGroups[1][1].items];
      for (const item of fills) {
        pick(item);
        if (selected.size === MAX_PATCH_ITEM_EVIDENCE) break;
      }
    } else {
      const mid = Math.floor((orderedGroups.length - 1) / 2);
      pick(orderedGroups[mid][1].items[orderedGroups[mid][1].items.length - 1]);
    }
    return ordered.filter(item => selected.has(item));
  }

  function compilePatch(observations, ctx) {
    const warnings = [];
    const context = normalizeContext(ctx);
    const through = context.through;
    const items = [];
    const list = Array.isArray(observations) ? observations : [];
    list.forEach((obs, idx) => {
      if (!obs || typeof obs !== 'object') return;
      const inBound = Array.isArray(obs.evidence) ? obs.evidence : [];
      if (!inBound.length || inBound.some(e => !isValidPos(e?.position) || e.position > through ||
          (context.chaptersById.has(e.chapterId) && context.chaptersById.get(e.chapterId).position !== e.position))) {
        warnings.push('observation#' + idx + '：缺少有效位置或时间边界倒灌，整条丢弃');
        return;
      }
      const merged = mergeEvidencePreservingTemporalBoundary(inBound);
      if (merged.length < inBound.length) {
        warnings.push(`observation#${idx}：证据合并保留首章/末章，共 ${merged.length} 条`);
      }
      const positions = inBound.map(e => e.position);
      items.push({
        kind: obs.kind,
        op: obs.op,
        field: obs.field,
        value: obs.value,
        name: obs.name,
        aliases: obs.aliases,
        role: obs.role,
        status: obs.status,
        direction: obs.direction,
        from: obs.from,
        to: obs.to,
        state: obs.state,
        payoff: obs.payoff,
        priority: obs.priority,
        label: obs.label,
        pinned: obs.pinned,
        trust: obs.trust,
        initialState: obs.initialState,
        evidence: merged,
        minPos: Math.min(...positions),
        maxPos: Math.max(...positions),
        index: obs.index == null ? idx : obs.index
      });
    });
    items.sort((a, b) => a.minPos - b.minPos || a.index - b.index);
    const throughOut = items.length > 0 ? Math.max(...items.map(i => i.maxPos)) : -1;
    const patch = { schemaVersion: 1, throughPosition: throughOut, items };
    return { ok: items.length > 0, patch, warnings };
  }

  // ================= 5. applyPatch =================
  function findCharacter(state, name, aliases) {
    const key = normalizeName(name);
    const names = new Set([key, ...(Array.isArray(aliases) ? aliases.map(normalizeName) : [])]);
    return state.characters.find(c => {
      const existingKeys = new Set([normalizeName(c.canonicalName), ...c.aliases.map(normalizeName)]);
      for (const k of names) {
        if (existingKeys.has(k)) return true;
      }
      return false;
    }) || null;
  }

  function applyCharacterPatch(s, item, pos, ids) {
    if (item.op === 'new') {
      const name = (item.name || item.value).trim();
      if (!name) return;
      const key = normalizeName(name);
      const existing = findCharacter(s, name, item.aliases);
      if (existing) {
        // 别名归并：新名并入已有角色的 aliases，不新建重复角色。
        existing.aliases = uniqueSorted([...existing.aliases, ...item.aliases, existing.canonicalName === name ? '' : name]);
        existing.lastPosition = pos;
        existing.evidenceChapterIds = recentEvidence(existing.evidenceChapterIds, ids);
        return;
      }
      const init = item.initialState || {};
      s.characters.push({
        id: resolveAvailableId('char_' + djb2(key), s.characters),
        canonicalName: name,
        aliases: uniqueSorted(item.aliases),
        role: item.role,
        status: CHARACTER_STATUSES.includes(item.status) ? item.status : 'active',
        currentState: {
          location: asText(init.location).trim(),
          physicalState: asText(init.physicalState).trim(),
          emotionalState: asText(init.emotionalState).trim(),
          currentGoal: asText(init.currentGoal).trim(),
          knowledge: uniqueSorted(init.knowledge),
          possessions: uniqueSorted(init.possessions),
          secrets: uniqueSorted(init.secrets)
        },
        firstPosition: pos,
        lastPosition: pos,
        evidenceChapterIds: uniqueInts(ids).slice(-MAX_EVIDENCE_CHAPTERS)
      });
      return;
    }
    const target = findCharacter(s, (item.name || '').trim(), []);
    if (!target) return;
    if (item.op === 'state') {
      if (item.field === 'status') {
        target.status = CHARACTER_STATUSES.includes(item.value) ? item.value : 'unknown';
      } else if (CHAR_STATE_FIELDS.includes(item.field)) {
        target.currentState[item.field] = asText(item.value).trim();
      }
    }
    if (item.op === 'alias') {
      const alias = asText(item.value).trim();
      if (alias) target.aliases = uniqueSorted([...target.aliases, alias]);
    }
    if (item.op === 'add' && CHAR_SET_FIELDS.includes(item.field)) {
      const v = asText(item.value).trim();
      if (v) target.currentState[item.field] = uniqueSorted([...target.currentState[item.field], v]);
    }
    if (item.op === 'remove' && CHAR_SET_FIELDS.includes(item.field)) {
      const key = normalizeName(item.value);
      target.currentState[item.field] = target.currentState[item.field].filter(x => normalizeName(x) !== key);
    }
    target.lastPosition = pos;
    target.evidenceChapterIds = recentEvidence(target.evidenceChapterIds, ids);
  }

  function applyRelationshipPatch(s, item, pos, ids) {
    const from = asText(item.from).trim();
    const to = asText(item.to).trim();
    if (!from || !to) return;
    const keyFrom = normalizeName(from);
    const keyTo = normalizeName(to);
    const pair = keyFrom + '|' + keyTo;
    const revPair = keyTo + '|' + keyFrom;
    const existing = s.relationships.find(r => {
      const k = normalizeName(r.from) + '|' + normalizeName(r.to);
      return k === pair || (r.direction === 'bidirectional' && k === revPair);
    });
    if (item.op === 'new') {
      if (existing) {
        // 同一角色对：字段更新而非新建，保留首章时间。
        if (item.value) existing.type = asText(item.value).trim();
        if (item.state) existing.state = asText(item.state).trim();
        if (TRUST_LEVELS.includes(item.trust)) existing.trust = item.trust;
        existing.lastPosition = Math.max(existing.lastPosition, pos);
        existing.evidenceChapterIds = recentEvidence(existing.evidenceChapterIds, ids);
        return;
      }
      s.relationships.push({
        id: resolveAvailableId('rel_' + djb2(pair), s.relationships),
        from,
        to,
        direction: item.direction === 'directed' ? 'directed' : 'bidirectional',
        type: asText(item.value).trim(),
        state: asText(item.state).trim(),
        trust: TRUST_LEVELS.includes(item.trust) ? item.trust : 'unknown',
        position: pos,
        lastPosition: pos,
        evidenceChapterIds: uniqueInts(ids).slice(-MAX_EVIDENCE_CHAPTERS)
      });
      return;
    }
    if (!existing) return;
    if (item.value) existing.type = asText(item.value).trim();
    if (item.state) existing.state = asText(item.state).trim();
    if (TRUST_LEVELS.includes(item.trust)) existing.trust = item.trust;
    existing.lastPosition = Math.max(existing.lastPosition, pos);
    existing.evidenceChapterIds = recentEvidence(existing.evidenceChapterIds, ids);
  }

  function ensureMarkArrays(m) {
    if (!Array.isArray(m.mutationPositions)) m.mutationPositions = [];
    if (!Array.isArray(m.threadOpenPositions)) m.threadOpenPositions = [];
    if (!Array.isArray(m.closurePositions)) m.closurePositions = [];
  }

  function markPosition(list, p) {
    if (!list.includes(p)) list.push(p);
    list.sort((a, b) => a - b);
  }

  function applyMainlinePatch(s, item, pos, ids) {
    const m = s.mainline;
    ensureMarkArrays(m);
    const sub = asText(item.field).toLowerCase();

    if (item.op === 'arc') {
      m.currentArc = asText(item.value).trim();
      markPosition(m.mutationPositions, pos);
      return;
    }
    if (item.op === 'objective') {
      m.currentObjective = asText(item.value).trim();
      markPosition(m.mutationPositions, pos);
      return;
    }
    if (item.op === 'conflict') {
      const title = asText(item.value).trim();
      const key = normalizeName(title);
      const find = () => m.activeConflicts.find(c => normalizeName(c.title) === key);
      if (sub === 'resolve') {
        const found = find();
        if (!found) return;
        m.activeConflicts = m.activeConflicts.filter(x => x !== found);
        const resolution = asText(item.state).trim() || asText(item.payoff).trim();
        m.recentCompletedBeats.push({
          id: 'beat_' + djb2(`conflict|${found.id}|${pos}`),
          summary: `冲突「${found.title}」解决：${resolution}`,
          position: pos
        });
        markPosition(m.closurePositions, pos);
        markPosition(m.mutationPositions, pos);
        return;
      }
      if (!title) return;
      let c = find();
      if (!c) {
        c = {
          id: resolveAvailableId('conflict_' + djb2(key), m.activeConflicts),
          title,
          state: asText(item.state).trim(),
          lastPosition: pos,
          evidenceChapterIds: []
        };
        m.activeConflicts.push(c);
      } else {
        c.title = title;
        if (asText(item.state).trim()) c.state = asText(item.state).trim();
        c.lastPosition = pos;
      }
      c.evidenceChapterIds = recentEvidence(c.evidenceChapterIds, ids);
      markPosition(m.mutationPositions, pos);
      return;
    }
    if (item.op === 'thread') {
      const title = asText(item.value).trim();
      const key = normalizeName(title);
      const find = () => m.openThreads.find(t => normalizeName(t.title) === key);
      if (sub === 'resolve') {
        const found = find();
        if (!found) return;
        m.openThreads = m.openThreads.filter(x => x !== found);
        m.recentResolvedThreads.push({
          id: found.id,
          title: found.title,
          resolution: asText(item.state).trim(),
          openedPosition: found.openedPosition,
          resolvedPosition: pos
        });
        markPosition(m.closurePositions, pos);
        return;
      }
      if (!title) return;
      let t = find();
      if (!t) {
        t = {
          id: resolveAvailableId('thread_' + djb2(key), m.openThreads),
          title,
          description: asText(item.state).trim(),
          priority: THREAD_PRIORITIES.includes(item.priority) ? item.priority : 'normal',
          openedPosition: pos,
          lastPosition: pos,
          evidenceChapterIds: []
        };
        m.openThreads.push(t);
        markPosition(m.threadOpenPositions, pos);
      } else {
        t.title = title;
        if (asText(item.state).trim()) t.description = asText(item.state).trim();
        t.lastPosition = pos;
      }
      t.evidenceChapterIds = recentEvidence(t.evidenceChapterIds, ids);
      markPosition(m.mutationPositions, pos);
      return;
    }
    if (item.op === 'foreshadowing') {
      const setup = asText(item.value).trim();
      const key = normalizeName(setup);
      const find = () => m.foreshadowing.find(f => normalizeName(f.setup) === key);
      const requested = (asText(item.status).trim() === 'paid' || sub === 'paid') ? 'paid' : (asText(item.status).trim() || 'open');
      let f = find();
      if (!f) {
        if (!setup) return;
        f = {
          id: resolveAvailableId('foreshadow_' + djb2(key), m.foreshadowing),
          setup,
          expectedPayoff: asText(item.state).trim(),
          status: requested === 'paid' ? 'paid' : 'open',
          openedPosition: pos,
          lastPosition: pos,
          evidenceChapterIds: []
        };
        m.foreshadowing.push(f);
      } else {
        if (f.status !== 'paid') f.status = requested; // paid 粘滞，不回退
        if (asText(item.state).trim()) f.expectedPayoff = asText(item.state).trim();
        f.lastPosition = pos;
      }
      f.evidenceChapterIds = recentEvidence(f.evidenceChapterIds, ids);
      markPosition(m.mutationPositions, pos);
      return;
    }
    if (item.op === 'timeline') {
      const label = asText(item.label).trim() || asText(item.field).trim();
      const event = asText(item.value).trim();
      const id = 'time_' + djb2(`${normalizeName(label)}|${pos}`);
      if (!m.timelineAnchors.some(a => a.id === id)) {
        m.timelineAnchors.push({ id, label, event, position: pos, pinned: item.pinned === true });
      }
      return;
    }
    if (item.op === 'beat') {
      const summary = asText(item.value).trim();
      if (!summary) return;
      const id = 'beat_' + djb2(`${normalizeName(summary)}|${pos}`);
      if (!m.recentCompletedBeats.some(b => b.id === id)) {
        m.recentCompletedBeats.push({ id, summary, position: pos });
      }
    }
  }

  // 溢出归档：beats>20、resolvedThreads>30，archiveDigest 拼接后截断 ≤3000 字。
  function archiveOverflow(s, archived) {
    const m = s.mainline;
    if (m.recentCompletedBeats.length > MAX_COMPLETED_BEATS) {
      const overflow = m.recentCompletedBeats.splice(0, m.recentCompletedBeats.length - MAX_COMPLETED_BEATS);
      archived.push(...overflow.map(b => `完成：${b.summary}`));
    }
    if (m.recentResolvedThreads.length > MAX_RESOLVED_THREADS) {
      const overflow = m.recentResolvedThreads.splice(0, m.recentResolvedThreads.length - MAX_RESOLVED_THREADS);
      archived.push(...overflow.map(t => `解决：${t.title}—${t.resolution}`));
    }
    if (archived.length > 0) {
      m.archiveDigest = [m.archiveDigest, ...archived].filter(Boolean).join('\n').slice(-ARCHIVE_DIGEST_MAX_CHARS);
    }
  }

  function applyPatch(state, patch) {
    const s = cloneState(state);
    const archived = [];
    if (!patch || typeof patch !== 'object' || !Array.isArray(patch.items) || patch.items.length === 0) {
      return { state: s, archived };
    }
    const items = patch.items.slice().sort((a, b) => a.minPos - b.minPos || a.index - b.index);
    for (const item of items) {
      const pos = Math.max(0, Math.floor(item.maxPos));
      const ids = uniqueInts(item.evidence.map(e => e.chapterId));
      if (item.kind === 'character') applyCharacterPatch(s, item, pos, ids);
      else if (item.kind === 'relationship') applyRelationshipPatch(s, item, pos, ids);
      else applyMainlinePatch(s, item, pos, ids);
    }
    archiveOverflow(s, archived);
    const seenMax = Math.max(...items.map(i => i.maxPos));
    const through = Math.max(
      isValidPos(s.throughPosition) ? s.throughPosition : -1,
      isValidPos(patch.throughPosition) ? patch.throughPosition : -1,
      seenMax
    );
    s.throughPosition = through >= 0 ? through : null;
    s.metadata.status = 'clean';
    s.metadata.dirtyFromPosition = null;
    s.metadata.stateFingerprint = businessFingerprint(s);
    s.metadata.estimatedTokens = estimateTokens(canonicalStringify(s));
    return { state: s, archived };
  }

  // ================= 6. reconcileMainline =================
  // 结构化 patch 是唯一事实权威：只出现在摘要里的叙述降级为 events（保留可检索，
  // 但绝不进 mainline 结构字段，也不从摘要反造长期状态）。
  function reconcileMainline(state, summaries) {
    const s = cloneState(state);
    const m = s.mainline;
    const events = Array.isArray(s.events) ? s.events.slice() : [];
    const downgraded = [];
    const mutationSet = new Set(Array.isArray(m.mutationPositions) ? m.mutationPositions : []);
    const openSet = new Set(Array.isArray(m.threadOpenPositions) ? m.threadOpenPositions : []);
    const closureSet = new Set(Array.isArray(m.closurePositions) ? m.closurePositions : []);
    for (const c of m.activeConflicts) {
      if (isValidPos(c.lastPosition)) mutationSet.add(c.lastPosition);
    }
    for (const t of m.openThreads) {
      if (isValidPos(t.lastPosition)) mutationSet.add(t.lastPosition);
    }
    for (const f of m.foreshadowing) {
      if (isValidPos(f.lastPosition)) mutationSet.add(f.lastPosition);
    }
    const ordered = (Array.isArray(summaries) ? summaries : []).slice()
      .sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0));
    const move = (items, pos, label) => {
      const texts = (Array.isArray(items) ? items : []).map(t => asText(t).trim()).filter(Boolean);
      for (const text of texts) {
        const tagged = `[${label}] ${text}`;
        if (!events.some(e => e.text === tagged && e.position === pos)) {
          events.push({ text: tagged, position: pos });
        }
        downgraded.push({ text, label, position: pos });
      }
    };
    for (const summary of ordered) {
      if (!summary || typeof summary !== 'object') continue;
      const pos = Number(summary.position);
      if (!isValidPos(pos)) continue;
      if (!mutationSet.has(pos)) move(summary.mainlineChanges, pos, '主线');
      if (!openSet.has(pos)) move(summary.newThreads, pos, '新线索');
      if (!closureSet.has(pos)) move(summary.resolvedThreads, pos, '已解决');
    }
    s.events = events;
    s.metadata.stateFingerprint = businessFingerprint(s);
    s.metadata.estimatedTokens = estimateTokens(canonicalStringify(s));
    return { state: s, downgraded };
  }

  // ================= 7. checkpointEligibility =================
  // V2.5.15/16 红线：位置合法性先查；targetPos 非法 = 硬拦；checkpoint 侧非法 = 安全降级。
  function checkpointEligibility(cp, targetPos) {
    if (!isValidPos(targetPos)) {
      return { eligible: false, reason: 'invalid_target_position', hardBlock: true, throughPosition: -1 };
    }
    if (cp === null || cp === undefined || typeof cp !== 'object') {
      return { eligible: false, reason: 'missing', hardBlock: false, throughPosition: -1 };
    }
    if (cp.status !== 'clean') {
      const through = isValidPos(cp.throughPosition) ? cp.throughPosition : -1;
      return { eligible: false, reason: 'not_clean', hardBlock: false, throughPosition: through };
    }
    if (!isValidPos(cp.throughPosition)) {
      return { eligible: false, reason: 'invalid_checkpoint_position', hardBlock: false, throughPosition: -1 };
    }
    if (cp.throughPosition >= targetPos) {
      return { eligible: false, reason: 'future_or_same_position', hardBlock: false, throughPosition: cp.throughPosition };
    }
    return { eligible: true, reason: 'usable', hardBlock: false, throughPosition: cp.throughPosition };
  }

  // ================= 8. selectCheckpoints =================
  function selectCheckpoints(cps, targetPos) {
    const list = Array.isArray(cps) ? cps : [];
    const usable = [];
    for (const cp of list) {
      if (checkpointEligibility(cp, targetPos).eligible) usable.push(cp);
    }
    usable.sort((a, b) => a.throughPosition - b.throughPosition || String(a.id || '').localeCompare(String(b.id || '')));
    return usable;
  }

  // ================= 9. planCheckpointBatches =================
  // 批大小（默认 3，上限 10）与触发间隔（默认 10 章）解耦：interval 决定何时触发，
  // size 决定一次 LLM 提取处理多少章。
  function planCheckpointBatches(chapters, policy) {
    const p = policy && typeof policy === 'object' ? policy : {};
    const maxBatch = clampInt(p.maxSize, 1, 1000, DEFAULT_MAX_BATCH_SIZE);
    const size = clampInt(p.size, 1, maxBatch, DEFAULT_BATCH_SIZE);
    const interval = clampInt(p.interval, 1, 1000, DEFAULT_INTERVAL);
    const usable = (Array.isArray(chapters) ? chapters : [])
      .filter(c => c && typeof c === 'object' && isValidPos(c.position) && asText(c.content).trim() !== '')
      .slice()
      .sort((a, b) => a.position - b.position);
    const batches = [];
    for (let i = 0; i < usable.length; i += size) {
      const group = usable.slice(i, i + size);
      const from = group[0].position;
      const to = group[group.length - 1].position;
      batches.push({
        index: batches.length,
        chapterIds: group.map(c => c.id),
        fromPosition: from,
        throughPosition: to,
        size: group.length,
        // 触发收束点：该批在 interval 章窗口内的最晚合法触发位置。
        dueAtPosition: Math.min(to, from + interval - 1)
      });
    }
    return { batches, size, interval, maxBatchSize: maxBatch };
  }

  // ================= 10. coveragePlan =================
  // 滑窗 raw ≤ maxRaw 章，更早历史回退摘要（raw 硬上限 10，与参考一致）。
  function coveragePlan(chapters, options) {
    const maxRaw = clampInt(options && options.maxRaw, 1, 1000, MAX_RAW_CHAPTERS);
    const usable = (Array.isArray(chapters) ? chapters : [])
      .filter(c => c && typeof c === 'object' && c.id != null && isValidPos(c.position) && asText(c.content).trim() !== '')
      .slice()
      .sort((a, b) => a.position - b.position);
    const summaryIds = usable.slice(0, Math.max(0, usable.length - maxRaw)).map(c => c.id);
    const rawIds = usable.slice(-maxRaw).map(c => c.id);
    return { rawIds, useSummaryFallback: usable.length > maxRaw, summaryIds };
  }

  // ================= 11. safeOutputMax =================
  // safeOutputMax = min(maxOutput, window - input - 256)；低于 2400 协议下限 = 不发 doomed 请求。
  function safeOutputMax(window, inputTokens, maxOutput) {
    const w = Number(window);
    if (!Number.isFinite(w) || w <= 0) {
      return { ok: false, maxOutput: 0, minProtocol: MIN_CHECKPOINT_OUTPUT_TOKENS };
    }
    const input = Number.isFinite(Number(inputTokens)) ? Math.max(0, Math.floor(Number(inputTokens))) : 0;
    const headroom = Math.max(0, Math.floor(w) - input - PROTOCOL_SAFETY_TOKENS);
    const configured = Number.isFinite(Number(maxOutput)) && Number(maxOutput) > 0
      ? Math.floor(Number(maxOutput))
      : headroom;
    const cap = Math.min(configured, headroom);
    if (cap < MIN_CHECKPOINT_OUTPUT_TOKENS) {
      return { ok: false, maxOutput: cap, minProtocol: MIN_CHECKPOINT_OUTPUT_TOKENS };
    }
    return { ok: true, maxOutput: cap, minProtocol: MIN_CHECKPOINT_OUTPUT_TOKENS };
  }

  // ================= 12. attemptMatrix =================
  // 空响应恢复矩阵（§6.2）：reasoning_only 关 thinking 重试；length 加预算/缩批；
  // content_filter 永不重试且不消耗额度；429/5xx 与空响应可重试、消耗额度。
  function attemptMatrix(resp, attempt, maxAttempts) {
    const src = resp && typeof resp === 'object' ? resp : {};
    const reason = asText(src.reason) || 'empty';
    const status = Number(src.httpStatus || src.status || 0);
    const attemptN = Math.max(1, Math.floor(Number(attempt) || 1));
    const maxN = Math.max(1, Math.floor(Number(maxAttempts) || MAX_PHYSICAL_REQUESTS));
    const atLimit = attemptN >= maxN;
    if (reason === 'content_filter') {
      return { retry: false, action: 'fail_no_retry', consumesQuota: false };
    }
    if (status === 429 || status >= 500) {
      return {
        retry: !atLimit,
        action: atLimit ? 'fail_after_backoff' : 'retry_after_backoff',
        consumesQuota: true
      };
    }
    if (reason === 'reasoning_only') {
      return atLimit
        ? { retry: false, action: 'fail', consumesQuota: true }
        : { retry: true, action: 'retry_thinking_disabled', consumesQuota: true };
    }
    if (reason === 'length') {
      const current = Number(src.currentBudget) || 0;
      const next = Number(src.nextBudget) || 0;
      if (atLimit || next <= current) {
        return { retry: false, action: 'shrink_batch', consumesQuota: true };
      }
      return { retry: true, action: 'raise_budget', consumesQuota: true };
    }
    // empty / no_choices / 其它未知空因：一次 fresh retry，耗尽后 fail。
    return atLimit
      ? { retry: false, action: 'fail', consumesQuota: true }
      : { retry: true, action: 'fresh_retry', consumesQuota: true };
  }

  // ================= 13. renderBlock =================
  // 三段文本（角色状态/人物关系/故事主线）；超预算按 角色>主线>关系 优先级截断。
  function charLine(c) {
    const st = c.currentState || {};
    return `- [${c.id}] ${c.canonicalName}（别名：${listText(c.aliases)}）：${c.role || '身份未知'}；位置：${st.location || '未知'}；身体/情绪：${st.physicalState || '未知'}/${st.emotionalState || '未知'}；目标：${st.currentGoal || '无'}；已知：${listText(st.knowledge)}；持有：${listText(st.possessions)}；秘密：${listText(st.secrets)}；状态：${c.status}`;
  }

  function relLine(r) {
    return `- [${r.id}] ${r.from} ${r.direction === 'bidirectional' ? '↔' : '→'} ${r.to}：${r.type}；${r.state}；信任：${r.trust}`;
  }

  function byString(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
  }

  function buildMainlineItems(s) {
    const m = s.mainline;
    const items = [];
    items.push({ id: 'mainline:arc', kind: 'mainline', line: `- 当前剧情弧：${m.currentArc || '无'}` });
    items.push({ id: 'mainline:objective', kind: 'mainline', line: `- 当前目标：${m.currentObjective || '无'}` });
    const conflicts = m.activeConflicts.slice().sort((a, b) => a.lastPosition - b.lastPosition || byString(String(a.id), String(b.id)));
    for (const c of conflicts) {
      items.push({ id: `conflict:${c.id}`, kind: 'mainline', line: `- 活跃冲突：[${c.id}] ${c.title}：${c.state || '无'}` });
    }
    const threads = m.openThreads.slice().sort((a, b) => {
      const rank = (THREAD_PRIORITY_RANK[a.priority] || 2) - (THREAD_PRIORITY_RANK[b.priority] || 2);
      return rank || byString(String(a.id), String(b.id));
    });
    for (const t of threads) {
      items.push({ id: `thread:${t.id}`, kind: 'mainline', line: `- 未解决线索：[${t.id}] ${t.title}：${t.description || '无'}` });
    }
    const fore = m.foreshadowing.filter(f => f.status !== 'paid').sort((a, b) => a.openedPosition - b.openedPosition || byString(String(a.id), String(b.id)));
    for (const f of fore) {
      items.push({ id: `foreshadow:${f.id}`, kind: 'mainline', line: `- 未兑现伏笔：[${f.id}] ${f.setup}→${f.expectedPayoff || '无'}` });
    }
    const anchors = m.timelineAnchors.filter(a => a.pinned).sort((a, b) => a.position - b.position || byString(String(a.id), String(b.id)));
    for (const a of anchors) {
      items.push({ id: `anchor:${a.id}`, kind: 'mainline', line: `- 关键时间锚点：[${a.id}] ${a.label}：${a.event || '无'}` });
    }
    const beats = m.recentCompletedBeats.slice().sort((a, b) => a.position - b.position || byString(String(a.id), String(b.id)));
    for (const b of beats) {
      items.push({ id: `beat:${b.id}`, kind: 'mainline', line: `- 最近完成节点：${b.summary}` });
    }
    return items;
  }

  function renderBlock(state, options) {
    const budget = Math.max(0, Math.floor(Number(options && options.budgetTokens) || 0));
    const s = cloneState(state);
    const header = '【故事全局状态】';
    const charItems = s.characters.slice()
      .sort((a, b) => byString(normalizeName(a.canonicalName), normalizeName(b.canonicalName)) || byString(String(a.id), String(b.id)))
      .map(c => ({ id: c.id, kind: 'character', line: charLine(c) }));
    const relItems = s.relationships.slice()
      .sort((a, b) => byString(normalizeName(a.from), normalizeName(b.from)) || byString(normalizeName(a.to), normalizeName(b.to)) || byString(String(a.id), String(b.id)))
      .map(r => ({ id: r.id, kind: 'relationship', line: relLine(r) }));
    const mainItems = buildMainlineItems(s);

    const includedChar = [];
    const includedRel = [];
    const includedMain = [];
    const assemble = () => [
      header,
      '一、角色状态',
      includedChar.length > 0 ? includedChar.map(x => x.line).join('\n') : '无',
      '二、人物关系',
      includedRel.length > 0 ? includedRel.map(x => x.line).join('\n') : '无',
      '三、故事主线',
      includedMain.length > 0 ? includedMain.map(x => x.line).join('\n') : '无'
    ].join('\n');

    if (budget <= 0 || estimateTokens(assemble()) > budget) {
      return { text: '', estimatedTokens: 0, included: [], truncated: true };
    }
    let truncated = false;
    const tryAdd = (list, item) => {
      list.push(item);
      if (estimateTokens(assemble()) > budget) {
        list.pop();
        truncated = true;
      }
    };
    // 优先级：角色 > 主线 > 关系 —— 低优先级的行最先被挤掉。
    for (const item of charItems) tryAdd(includedChar, item);
    for (const item of mainItems) tryAdd(includedMain, item);
    for (const item of relItems) tryAdd(includedRel, item);

    const text = assemble();
    return {
      text,
      estimatedTokens: estimateTokens(text),
      included: [...includedChar, ...includedMain, ...includedRel].map(x => ({ kind: x.kind, id: x.id })),
      truncated
    };
  }

  return {
    MAX_PATCH_ITEM_EVIDENCE,
    MAX_COMPLETED_BEATS,
    MAX_RESOLVED_THREADS,
    ARCHIVE_DIGEST_MAX_CHARS,
    MIN_CHECKPOINT_OUTPUT_TOKENS,
    MAX_PHYSICAL_REQUESTS,
    MAX_RAW_CHAPTERS,
    DEFAULT_BATCH_SIZE,
    DEFAULT_MAX_BATCH_SIZE,
    DEFAULT_INTERVAL,
    STATUSES,
    estimateTokens,
    canonicalStringify,
    stableTextFingerprint,
    normalizeName,
    createEmptyState,
    normalizeState,
    parseObservations,
    compilePatch,
    applyPatch,
    reconcileMainline,
    checkpointEligibility,
    selectCheckpoints,
    planCheckpointBatches,
    coveragePlan,
    safeOutputMax,
    attemptMatrix,
    renderBlock
  };
});
