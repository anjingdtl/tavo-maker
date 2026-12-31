(function (root, factory) {
  const dependency = typeof module === 'object' && module.exports
    ? require('./novelist-note-engine')
    : root.TavoNoteEngine;
  // Browser scripts attach StoryMemory after ProjectState. Resolve it when loading, not during script evaluation.
  const api = factory(dependency, () => typeof module === 'object' && module.exports
    ? require('./novelist-story-memory') : root.TavoStoryMemory);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoNovelistProjectState = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (noteEngine, storyModule) {
  const fallbackNoteEngine = noteEngine || {
    normalizeNoteConfig: value => value || {},
    normalizeStyleProfileMap: value => value || {}
  };
  const PROJECT_VERSION = '1.2';
  const PROJECT_SCHEMA_VERSION = 3;
  const DEFAULT_CONTEXT_CONFIG = Object.freeze({
    configMode: 'simple',
    quickPreset: 'auto',
    resolvedPreset: null,
    resolvedModelContextTokens: null,
    resolutionSource: 'unknown',
    autoManaged: true,
    strategy: 'sliding',
    slidingWindowSize: 50000,
    customRangeStart: 0,
    customRangeEnd: -1,
    includeResources: true,
    tokenBudgets: null,
    resourceBudgets: {
      characters: 50000,
      worldBooks: 50000,
      notes: 30000,
      preset: 10000
    }
  });

  function asNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function normalizeTokenBudgets(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const keys = ['recentText', 'summary', 'longMemory', 'characters', 'worldBooks', 'notes', 'preset', 'storyMemory', 'canonFacts', 'styleProfile'];
    const result = {};
    keys.forEach(key => {
      if (value[key] != null && value[key] !== '' && Number.isFinite(Number(value[key]))) {
        result[key] = Math.max(0, Math.floor(Number(value[key])));
      }
    });
    return result;
  }

  function normalizeContextConfig(raw, options = {}) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const hasLegacyBudget = input.resourceBudgets && typeof input.resourceBudgets === 'object';
    const hasNewBudget = input.tokenBudgets && typeof input.tokenBudgets === 'object';
    const legacy = hasLegacyBudget && !hasNewBudget && options.isCurrentSchema !== true;
    const mode = input.configMode === 'advanced' || legacy ? 'advanced' : 'simple';
    const quickPreset = ['auto', '200k', '512k', '1m', 'custom'].includes(input.quickPreset)
      ? input.quickPreset
      : (legacy ? 'custom' : 'auto');
    const resolvedPreset = ['200k', '512k', '1m', 'custom-safe'].includes(input.resolvedPreset)
      ? input.resolvedPreset
      : null;
    return {
      ...DEFAULT_CONTEXT_CONFIG,
      ...input,
      configMode: mode,
      quickPreset,
      resolvedPreset,
      resolvedModelContextTokens: input.resolvedModelContextTokens == null
        ? null
        : Math.max(0, Math.floor(asNumber(input.resolvedModelContextTokens, 0))),
      resolutionSource: typeof input.resolutionSource === 'string' ? input.resolutionSource : 'unknown',
      autoManaged: legacy ? false : input.autoManaged !== false,
      strategy: ['sliding', 'full', 'custom'].includes(input.strategy) ? input.strategy : 'sliding',
      slidingWindowSize: Math.max(500, Math.floor(asNumber(input.slidingWindowSize, 50000))),
      customRangeStart: Math.max(0, Math.floor(asNumber(input.customRangeStart, 0))),
      customRangeEnd: Math.floor(asNumber(input.customRangeEnd, -1)),
      includeResources: input.includeResources !== false,
      tokenBudgets: normalizeTokenBudgets(input.tokenBudgets),
      resourceBudgets: {
        ...DEFAULT_CONTEXT_CONFIG.resourceBudgets,
        ...(input.resourceBudgets && typeof input.resourceBudgets === 'object' ? input.resourceBudgets : {})
      }
    };
  }

  const MEMORY_STATUSES = ['empty', 'clean', 'dirty', 'rebuilding', 'failed'];
  const CANON_KINDS = ['world_rule', 'character', 'state', 'relationship', 'plot_thread', 'experience', 'knowledge', 'timeline_event'];
  const CANON_REVIEW = ['pending', 'confirmed', 'locked', 'ignored', 'superseded'];
  const CANON_LEVELS = ['hard', 'strong', 'reference'];
  const STYLE_GLOBAL_KEYS = ['narrative', 'syntax', 'diction', 'tone', 'rhythm', 'description', 'dialogue', 'informationReveal'];
  const STYLE_SCENE_KINDS = ['combat', 'emotional', 'everyday', 'suspense', 'transition'];
  const STYLE_SAMPLE_KINDS = ['opening', 'middle', 'boundary', 'dialogue', 'action', 'emotion', 'description', 'transition'];
  const BATCH_MODES = ['idle', 'planned', 'running', 'finished', 'blocked'];
  const OUTBOX_KINDS = ['stateExtraction', 'checkpoint', 'canonExtract'];
  const OUTBOX_STATUSES = ['pending', 'done', 'failed', 'applied'];
  const GOVERNOR_STATES = ['BOOTSTRAP_SAFE', 'PROBATION', 'ACTIVE', 'TRIPPED'];
  function safeInt(value, fallback) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
  }

  function clamp01(value) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
  }

  function stringList(value, maxLen) {
    return Array.isArray(value) ? value.map(v => String(v == null ? '' : v).slice(0, maxLen)).filter(Boolean) : [];
  }

  function normalizeStoryMemory(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    // V1 patch state owns stable IDs, alias lists and structured plots. Only pre-schema
    // imports use the older renderer representation (fromName, trustLevel, string lists).
    if (input.schemaVersion === 1 && (input.metadata?.stateFingerprint ||
        input.relationships?.some?.(item => item?.from != null) ||
        Object.values(input.mainline || {}).some(list => Array.isArray(list) && list.some(x => x && typeof x === 'object')))) {
      const memory = storyModule();
      if (memory?.normalizeState) return memory.normalizeState(input).state;
    }
    return {
      schemaVersion: 1,
      throughPosition: input.throughPosition == null ? null : safeInt(input.throughPosition, null),
      characters: Array.isArray(input.characters) ? input.characters.filter(c => c && typeof c === 'object' && c.canonicalName).map(c => ({
        id: String(c.id || ''),
        canonicalName: String(c.canonicalName),
        aliases: stringList(c.aliases, 40),
        role: String(c.role || '').slice(0, 160),
        currentState: {
          location: String(c.currentState?.location || '').slice(0, 160),
          physicalState: String(c.currentState?.physicalState ?? c.currentState?.physical ?? '').slice(0, 160),
          emotionalState: String(c.currentState?.emotionalState ?? c.currentState?.emotional ?? '').slice(0, 160),
          currentGoal: String(c.currentState?.currentGoal ?? c.currentState?.goal ?? '').slice(0, 160),
          knowledge: stringList(c.currentState?.knowledge, 160),
          possessions: stringList(c.currentState?.possessions, 160),
          secrets: stringList(c.currentState?.secrets, 160)
        },
        status: String(c.status || '').slice(0, 160),
        firstSeen: safeInt(c.firstSeen, null),
        lastChanged: safeInt(c.lastChanged, null),
        evidenceChapterIds: stringList(c.evidenceChapterIds, 64)
      })) : [],
      relationships: Array.isArray(input.relationships) ? input.relationships.filter(r => r && typeof r === 'object').map(r => ({
        id: String(r.id || ''),
        fromName: String(r.fromName || ''),
        toName: String(r.toName || ''),
        direction: String(r.direction || 'one-way').slice(0, 32),
        relationType: String(r.relationType || '').slice(0, 160),
        trustLevel: clamp01(r.trustLevel),
        publicStatus: String(r.publicStatus || '').slice(0, 160),
        hiddenStatus: String(r.hiddenStatus || '').slice(0, 160),
        evidenceChapterIds: stringList(r.evidenceChapterIds, 64)
      })) : [],
      mainline: {
        currentArc: String(input.mainline?.currentArc || '').slice(0, 160),
        currentObjective: String(input.mainline?.currentObjective || '').slice(0, 160),
        activeConflicts: stringList(input.mainline?.activeConflicts, 160),
        openThreads: stringList(input.mainline?.openThreads, 160),
        foreshadowing: stringList(input.mainline?.foreshadowing, 160),
        timelineAnchors: stringList(input.mainline?.timelineAnchors, 160),
        recentCompletedBeats: stringList(input.mainline?.recentCompletedBeats, 160),
        recentResolvedThreads: stringList(input.mainline?.recentResolvedThreads, 160),
        archiveDigest: String(input.mainline?.archiveDigest || '').slice(-3000)
      },
      metadata: {
        status: MEMORY_STATUSES.includes(input.metadata?.status) ? input.metadata.status : 'empty',
        stateFingerprint: String(input.metadata?.stateFingerprint || ''),
        estimatedTokens: Math.max(0, Math.floor(asNumber(input.metadata?.estimatedTokens, 0))),
        dirtyFromPosition: input.metadata?.dirtyFromPosition == null ? null : safeInt(input.metadata.dirtyFromPosition, null)
      }
    };
  }

  function normalizeCanonFacts(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(f => f && typeof f === 'object' && CANON_KINDS.includes(f.kind)).map(f => ({
      id: String(f.id || ''),
      projectId: String(f.projectId || ''),
      snapshotId: String(f.snapshotId || ''),
      analysisRunId: String(f.analysisRunId || ''),
      kind: f.kind,
      canonicalName: String(f.canonicalName || '').slice(0, 160),
      summary: String(f.summary || '').slice(0, 160),
      detail: String(f.detail || '').slice(0, 160),
      validFromPosition: safeInt(f.validFromPosition, 0),
      reviewStatus: CANON_REVIEW.includes(f.reviewStatus) ? f.reviewStatus : 'pending',
      constraintLevel: CANON_LEVELS.includes(f.constraintLevel) ? f.constraintLevel : 'reference',
      charStart: Number.isSafeInteger(f.charStart) && f.charStart >= 0 ? f.charStart : null,
      charEnd: Number.isSafeInteger(f.charEnd) && f.charEnd >= 0 ? f.charEnd : null,
      quotePreview: String(f.quotePreview || '').slice(0, 160),
      evidenceId: String(f.evidenceId || '')
    }));
  }

  function normalizeCanonMeta(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    return {
      snapshotId: String(input.snapshotId || ''),
      revision: safeInt(input.revision, 0),
      analyzedChapterCount: safeInt(input.analyzedChapterCount, 0),
      analyzedRanges: Array.isArray(input.analyzedRanges) ? input.analyzedRanges.map(r => ({
        fromChapterId: String(r?.fromChapterId || ''), toChapterId: String(r?.toChapterId || '')
      })).filter(r => r.fromChapterId) : []
    };
  }

  function normalizeStyleProfileV2(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const global = {};
    STYLE_GLOBAL_KEYS.forEach(k => {
      const dim = raw.global?.[k];
      global[k] = { instruction: String(dim?.instruction || '').slice(0, 240), confidence: clamp01(dim?.confidence) };
    });
    const boundary = raw.boundaryLocalDelta;
    return {
      schemaVersion: 2,
      global,
      boundaryLocalDelta: {
        instruction: String(boundary?.instruction || '').slice(0, 240),
        confidence: clamp01(boundary?.confidence)
      },
      sceneVariants: STYLE_SCENE_KINDS.map(sceneType => {
        const entry = Array.isArray(raw.sceneVariants)
          ? raw.sceneVariants.find(v => v?.sceneType === sceneType)
          : null;
        return {
          sceneType,
          instructions: stringList(entry?.instructions, 240),
          avoid: stringList(entry?.avoid, 240),
          confidence: clamp01(entry?.confidence)
        };
      }),
      characterVoices: Array.isArray(raw.characterVoices) ? raw.characterVoices.filter(v => v && typeof v === 'object').map(v => ({
        sourceName: String(v.sourceName || '').slice(0, 160),
        speechRegister: String(v.speechRegister || '').slice(0, 240),
        habits: stringList(v.habits, 240),
        avoid: stringList(v.avoid, 240),
        confidence: clamp01(v.confidence)
      })) : [],
      globalAvoid: stringList(raw.globalAvoid, 240),
      coverage: {
        sourceChapterCount: safeInt(raw.coverage?.sourceChapterCount, 0),
        sampledChapterCount: safeInt(raw.coverage?.sampledChapterCount, 0),
        sampledKinds: stringList(raw.coverage?.sampledKinds, 32)
      }
    };
  }

  function normalizeStyleSamples(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(s => s && typeof s === 'object' && STYLE_SAMPLE_KINDS.includes(s.kind)).map(s => ({
      kind: s.kind,
      chapterId: String(s.chapterId || ''),
      charStart: safeInt(s.charStart, null),
      charEnd: safeInt(s.charEnd, null),
      hash: String(s.hash || ''),
      excerpt: String(s.excerpt || '').slice(0, 240)
    }));
  }

  function normalizeBatchState(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    return {
      mode: BATCH_MODES.includes(input.mode) ? input.mode : 'idle',
      error: String(input.error || '').slice(0, 300),
      plan: Array.isArray(input.plan) ? input.plan.map(p => ({
        index: safeInt(p?.index, 0),
        targetChapterId: String(p?.targetChapterId || ''),
        completed: p?.completed === true,
        finalHash: String(p?.finalHash ?? ''),
        ...(typeof p?.draft === 'string' && p.draft ? { draft: p.draft } : {}),
        seamTail: String(p?.seamTail || '').slice(0, 800),
        canonDigestBudget: safeInt(p?.canonDigestBudget, 3500)
      })).filter(p => p.targetChapterId) : [],
      anchor: input.anchor && typeof input.anchor === 'object' ? {
        finalizedIds: stringList(input.anchor.finalizedIds, 256),
        finalizedHashes: stringList(input.anchor.finalizedHashes, 64),
        sourceHash: String(input.anchor.sourceHash ?? ''),
        boundary: safeInt(input.anchor.boundary, null),
        canonSnapshotId: String(input.anchor.canonSnapshotId || ''),
        canonRevision: safeInt(input.anchor.canonRevision, 0),
        tailPosition: safeInt(input.anchor.tailPosition, null)
      } : null,
      gateLog: Array.isArray(input.gateLog) ? input.gateLog.map(g => ({
        chapterId: String(g?.chapterId || ''),
        pass: g?.pass === true,
        blockers: stringList(g?.blockers, 64)
      })).filter(g => g.chapterId) : []
    };
  }

  function normalizePostWritingOutbox(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(o => o && typeof o === 'object' && OUTBOX_KINDS.includes(o.kind) && OUTBOX_STATUSES.includes(o.status)).map(o => ({
      id: String(o.id || ''),
      kind: o.kind,
      status: o.status,
      attempts: safeInt(o.attempts, 0),
      createdAt: safeInt(o.createdAt, null),
      lastError: String(o.lastError || '').slice(0, 300),
      targetPosition: o.targetPosition == null ? null : safeInt(o.targetPosition, null),
      payload: o.payload && typeof o.payload === 'object' ? o.payload : null
    }));
  }

  function normalizeGovernorProfiles(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const result = {};
    Object.keys(raw).forEach(key => {
      const p = raw[key];
      if (!p || typeof p !== 'object') return;
      result[key] = {
        key: String(p.key || key),
        stage: String(p.stage || ''),
        model: String(p.model || ''),
        contract: String(p.contract || ''),
        state: GOVERNOR_STATES.includes(p.state) ? p.state : 'BOOTSTRAP_SAFE',
        sampleCount: safeInt(p.sampleCount, 0),
        tripCount: safeInt(p.tripCount, 0),
        consecutiveLowUtil: safeInt(p.consecutiveLowUtil, 0),
        ewma: clamp01(p.ewma),
        recommendedScale: Math.min(2.5, Math.max(0.75, asNumber(p.recommendedScale, 1))),
        lastTrip: p.lastTrip && typeof p.lastTrip === 'object'
          ? { index: safeInt(p.lastTrip.index, 0), recovery: asNumber(p.lastTrip.recovery, 1), util: clamp01(p.lastTrip.util) }
          : null,
        lastRecord: p.lastRecord && typeof p.lastRecord === 'object'
          ? {
            wire: safeInt(p.lastRecord.wire, 0),
            used: safeInt(p.lastRecord.used, 0),
            completed: p.lastRecord.completed === true,
            outcome: String(p.lastRecord.outcome || 'ok'),
            util: clamp01(p.lastRecord.util)
          }
          : null
      };
    });
    return result;
  }

  function normalizeProjectState(raw, defaultState) {
    const def = defaultState();
    const input = raw && typeof raw === 'object' ? raw : {};
    const resources = { ...def.resources, ...(input.resources && typeof input.resources === 'object' ? input.resources : {}) };
    ['characters', 'worldBooks', 'notes', 'collections', 'presets'].forEach(type => {
      if (!Array.isArray(resources[type])) resources[type] = Array.isArray(def.resources[type]) ? [...def.resources[type]] : [];
    });
    const next = {
      ...def,
      meta: { ...def.meta, ...(input.meta && typeof input.meta === 'object' ? input.meta : {}), projectSchemaVersion: PROJECT_SCHEMA_VERSION },
      resources,
      outline: { ...def.outline, ...(input.outline && typeof input.outline === 'object' ? input.outline : {}) },
      summaryConfig: { ...def.summaryConfig, ...(input.summaryConfig && typeof input.summaryConfig === 'object' ? input.summaryConfig : {}) },
      longMemoryConfig: { ...def.longMemoryConfig, ...(input.longMemoryConfig && typeof input.longMemoryConfig === 'object' ? input.longMemoryConfig : {}) },
      freeform: { ...def.freeform, ...(input.freeform && typeof input.freeform === 'object' ? input.freeform : {}) },
      contextConfig: normalizeContextConfig(input.contextConfig, { isCurrentSchema: Number(input.meta?.projectSchemaVersion) >= PROJECT_SCHEMA_VERSION }),
      pipelineConfig: { ...def.pipelineConfig, ...(input.pipelineConfig && typeof input.pipelineConfig === 'object' ? input.pipelineConfig : {}) },
      usage: { ...def.usage, ...(input.usage && typeof input.usage === 'object' ? input.usage : {}) },
      ui: { ...def.ui, ...(input.ui && typeof input.ui === 'object' ? input.ui : {}) },
      noteConfig: fallbackNoteEngine.normalizeNoteConfig(input.noteConfig),
      noteStyleProfiles: fallbackNoteEngine.normalizeStyleProfileMap(input.noteStyleProfiles),
      storyMemory: normalizeStoryMemory(input.storyMemory),
      canonFacts: normalizeCanonFacts(input.canonFacts),
      canonMeta: normalizeCanonMeta(input.canonMeta),
      styleProfileV2: normalizeStyleProfileV2(input.styleProfileV2),
      styleSamples: normalizeStyleSamples(input.styleSamples),
      batchState: normalizeBatchState(input.batchState),
      postWritingOutbox: normalizePostWritingOutbox(input.postWritingOutbox),
      governorProfiles: normalizeGovernorProfiles(input.governorProfiles)
    };
    if (!Array.isArray(next.outline.plotlines)) next.outline.plotlines = [];
    if (!Array.isArray(next.outline.longMemories)) next.outline.longMemories = [];
    if (!Array.isArray(next.outline.chapters)) next.outline.chapters = [];
    if (!Array.isArray(next.freeform.segments)) next.freeform.segments = [];
    if (!Array.isArray(next.usage.calls)) next.usage.calls = [];
    if (!Array.isArray(next.usage.pipelineTasks)) next.usage.pipelineTasks = [];
    const noteIds = new Set(next.resources.notes.map(note => String(note?.id || '')).filter(Boolean));
    next.noteConfig.enabledNoteIds = next.noteConfig.enabledNoteIds.filter(id => noteIds.has(String(id)));
    return next;
  }

  function buildProjectEnvelope(state) {
    return { ...state, spec: 'tavo-novelist-v1', version: PROJECT_VERSION,
      meta: { ...state?.meta, projectSchemaVersion: PROJECT_SCHEMA_VERSION } };
  }

  return {
    PROJECT_VERSION,
    PROJECT_SCHEMA_VERSION,
    DEFAULT_CONTEXT_CONFIG,
    CANON_KINDS,
    CANON_REVIEW,
    CANON_LEVELS,
    MEMORY_STATUSES,
    STYLE_GLOBAL_KEYS,
    STYLE_SAMPLE_KINDS,
    normalizeContextConfig,
    normalizeProjectState,
    buildProjectEnvelope
  };
});
