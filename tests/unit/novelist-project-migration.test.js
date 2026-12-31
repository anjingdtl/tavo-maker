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

test('v1.0 projects migrate to note defaults and simple auto context', () => {
  const migrated = state.normalizeProjectState({ version: '1.0', resources: { notes: [] } }, defaultFixture);
  assert.equal(migrated.meta.projectSchemaVersion, 3);
  assert.equal(migrated.noteConfig.mode, 'none');
  assert.deepEqual(migrated.noteStyleProfiles, {});
  assert.equal(migrated.contextConfig.quickPreset, 'auto');
  assert.equal(migrated.contextConfig.autoManaged, true);
});

test('legacy character budgets remain advanced custom and are not rewritten as Token budgets', () => {
  const migrated = state.normalizeProjectState({
    contextConfig: {
      resourceBudgets: { characters: 1234, worldBooks: 2345, notes: 3456, preset: 4567 },
      slidingWindowSize: 7654
    }
  }, defaultFixture);
  assert.equal(migrated.contextConfig.configMode, 'advanced');
  assert.equal(migrated.contextConfig.quickPreset, 'custom');
  assert.equal(migrated.contextConfig.autoManaged, false);
  assert.equal(migrated.contextConfig.resourceBudgets.characters, 1234);
  assert.equal(migrated.contextConfig.tokenBudgets, null);
});

test('profile cache and enabled IDs are repaired against existing notes', () => {
  const migrated = state.normalizeProjectState({
    resources: { notes: [{ id: 'note-a', title: 'A', content: '' }] },
    noteConfig: { mode: 'style', enabledNoteIds: ['note-a', 'missing', 'note-a'] },
    noteStyleProfiles: {
      'note-a': { noteId: 'note-a', profileText: '画像', profileJson: { sentence_structure: '短句' }, sourceHash: 'hash' },
      missing: { noteId: 'missing', profileText: '不应保留' }
    }
  }, defaultFixture);
  assert.deepEqual(migrated.noteConfig.enabledNoteIds, ['note-a']);
  assert.equal(migrated.noteStyleProfiles['note-a'].profileText, '画像');
  assert.equal(migrated.noteStyleProfiles.missing.profileText, '不应保留');
});

test('project export is version 1.2 and keeps note fields', () => {
  const envelope = state.buildProjectEnvelope({ noteConfig: { mode: 'style' }, noteStyleProfiles: { a: {} } });
  assert.equal(envelope.spec, 'tavo-novelist-v1');
  assert.equal(envelope.version, '1.2');
  assert.equal(envelope.noteConfig.mode, 'style');
});

test('current-schema exports do not regress to legacy advanced character budgets on reload', () => {
  const current = {
    meta: { projectSchemaVersion: 3 },
    contextConfig: {
      configMode: 'simple',
      quickPreset: 'auto',
      autoManaged: true,
      tokenBudgets: null,
      resourceBudgets: { characters: 50000, worldBooks: 50000, notes: 30000, preset: 10000 }
    }
  };
  const normalized = state.normalizeProjectState(current, defaultFixture);
  assert.equal(normalized.contextConfig.configMode, 'simple');
  assert.equal(normalized.contextConfig.quickPreset, 'auto');
  assert.equal(normalized.contextConfig.autoManaged, true);
});
