const test = require('node:test');
const assert = require('node:assert/strict');
const state = require('../../src/renderer/novelist-project-state.js');

function defaultFixture() {
  return {
    meta: { projectName: '', projectSchemaVersion: 3 },
    resources: { characters: [], worldBooks: [], notes: [], collections: [], presets: [] },
    outline: { plotlines: [], longMemories: [], chapters: [] },
    summaryConfig: { enableSummaryContext: true, summaryBudget: 20000, autoSummary: false },
    longMemoryConfig: { perChapterLength: 200, topK: 10, autoGenerate: true },
    freeform: { segments: [] },
    contextConfig: {
      configMode: 'simple', quickPreset: 'auto', resolvedPreset: null,
      resolvedModelContextTokens: null, resolutionSource: 'unknown', autoManaged: true,
      strategy: 'sliding', slidingWindowSize: 50000, customRangeStart: 0,
      customRangeEnd: -1, includeResources: true, tokenBudgets: null,
      resourceBudgets: { characters: 50000, worldBooks: 50000, notes: 30000, preset: 10000 }
    },
    pipelineConfig: {}, usage: { calls: [], pipelineTasks: [] }, ui: {}, noteConfig: null, noteStyleProfiles: null
  };
}

test('schema 3 migration keeps legacy budgets and fills new blocks', () => {
  const migrated = state.normalizeProjectState({ version: '1.1' }, defaultFixture);
  assert.equal(migrated.meta.projectSchemaVersion, 3);
  assert.equal(migrated.contextConfig.tokenBudgets, null);
  assert.equal(migrated.contextConfig.resourceBudgets.characters, 50000);
  assert.equal(migrated.storyMemory.metadata.status, 'empty');
  assert.deepEqual(migrated.canonFacts, []);
  assert.equal(migrated.styleProfileV2, null);
  assert.equal(migrated.batchState.mode, 'idle');
  assert.deepEqual(migrated.postWritingOutbox, []);
  assert.deepEqual(migrated.governorProfiles, {});
});

test('story memory normalization repairs enums and drops invalid entries', () => {
  const migrated = state.normalizeProjectState({
    storyMemory: {
      throughPosition: -3,
      characters: [
        { id: 'c1', canonicalName: '林砚', aliases: ['砚哥'], currentState: { location: '北城' } },
        { id: 'no-name' }
      ],
      relationships: [{ fromName: '林砚', toName: '沈知', trustLevel: 1.7 }],
      mainline: { currentArc: '主线', recentCompletedBeats: ['beat-1'], archiveDigest: 'x'.repeat(4000) },
      metadata: { status: 'bogus', estimatedTokens: -4 }
    }
  }, defaultFixture);
  assert.equal(migrated.storyMemory.throughPosition, null);
  assert.equal(migrated.storyMemory.characters.length, 1);
  assert.equal(migrated.storyMemory.characters[0].currentState.knowledge.length, 0);
  assert.equal(migrated.storyMemory.relationships[0].trustLevel, 1);
  assert.equal(migrated.storyMemory.mainline.archiveDigest.length, 3000);
  assert.equal(migrated.storyMemory.metadata.status, 'empty');
  assert.equal(migrated.storyMemory.metadata.estimatedTokens, 0);
});

test('canon facts keep only known kinds and clamp governance enums', () => {
  const migrated = state.normalizeProjectState({
    canonFacts: [
      { id: 'f1', kind: 'world_rule', canonicalName: '灵力体系', reviewStatus: 'confirmed', constraintLevel: 'hard', validFromPosition: 2 },
      { id: 'f2', kind: 'not_a_kind', canonicalName: '丢弃' },
      { id: 'f3', kind: 'character', reviewStatus: 'weird', constraintLevel: 'extreme' }
    ],
    canonMeta: { snapshotId: 'snap-1', revision: 3, analyzedChapterCount: 4 }
  }, defaultFixture);
  assert.equal(migrated.canonFacts.length, 2);
  assert.equal(migrated.canonFacts[0].reviewStatus, 'confirmed');
  assert.equal(migrated.canonFacts[1].reviewStatus, 'pending');
  assert.equal(migrated.canonFacts[1].constraintLevel, 'reference');
  assert.equal(migrated.canonMeta.snapshotId, 'snap-1');
  assert.equal(migrated.canonMeta.revision, 3);
});

test('style profile v2 normalization fills every global dimension', () => {
  const migrated = state.normalizeProjectState({
    styleProfileV2: { global: { narrative: { instruction: '冷峻', confidence: 2 } } },
    styleSamples: [{ kind: 'opening', chapterId: 'ch1', charStart: 0, charEnd: 10, hash: 'h', excerpt: 'x'.repeat(500) }]
  }, defaultFixture);
  const g = migrated.styleProfileV2.global;
  assert.equal(Object.keys(g).length, 8);
  assert.equal(g.narrative.confidence, 1);
  assert.equal(g.narrative.instruction, '冷峻');
  assert.equal(g.rhythm.instruction, '');
  assert.equal(migrated.styleProfileV2.sceneVariants.length, 5);
  assert.equal(migrated.styleSamples[0].excerpt.length, 240);
});

test('batch state, outbox and governor profiles normalize safely', () => {
  const migrated = state.normalizeProjectState({
    batchState: {
      mode: 'running',
      plan: [{ index: 1, targetChapterId: 'ch2', seamTail: 'y'.repeat(1200) }, { index: 2 }],
      anchor: { sourceHash: 'h', boundary: 100, canonSnapshotId: 'snap', canonRevision: 2, tailPosition: 3 },
      gateLog: [{ chapterId: 'ch1', pass: true, blockers: ['x'] }]
    },
    postWritingOutbox: [
      { id: 'o1', kind: 'checkpoint', status: 'pending', attempts: 1 },
      { id: 'o2', kind: 'unknown', status: 'pending' }
    ],
    governorProfiles: {
      'draft|gpt|default': {
        key: 'draft|gpt|default', stage: 'draft', model: 'gpt', contract: 'default',
        state: 'ACTIVE', sampleCount: 5, tripCount: 1, consecutiveLowUtil: 2,
        ewma: 0.4, recommendedScale: 9
      }
    }
  }, defaultFixture);
  assert.equal(migrated.batchState.mode, 'running');
  assert.equal(migrated.batchState.plan.length, 1);
  assert.equal(migrated.batchState.plan[0].seamTail.length, 800);
  assert.equal(migrated.batchState.anchor.canonRevision, 2);
  assert.equal(migrated.postWritingOutbox.length, 1);
  const profile = migrated.governorProfiles['draft|gpt|default'];
  assert.equal(profile.recommendedScale, 2.5);
  assert.equal(profile.state, 'ACTIVE');
  assert.equal(profile.sampleCount, 5);
  assert.equal(profile.tripCount, 1);
});

test('project export keeps spec tavo-novelist-v1 and version 1.2', () => {
  const envelope = state.buildProjectEnvelope({ noteConfig: { mode: 'style' }, storyMemory: { metadata: { status: 'clean' } } });
  assert.equal(envelope.spec, 'tavo-novelist-v1');
  assert.equal(envelope.version, '1.2');
  assert.equal(envelope.storyMemory.metadata.status, 'clean');
});
