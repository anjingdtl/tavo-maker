const test = require('node:test');
const assert = require('node:assert/strict');
const notes = require('../../src/renderer/novelist-note-engine.js');

test('note config normalizes invalid values, null weights and duplicate IDs', () => {
  const config = notes.normalizeNoteConfig({
    mode: 'invalid',
    styleWeights: null,
    retrievalTopK: '999',
    retrievalFragmentChars: -1,
    enabledNoteIds: ['a', 'a', null, ' b ']
  });
  assert.equal(config.mode, 'none');
  assert.equal(config.styleWeights.sentence_structure, 2);
  assert.equal(config.retrievalTopK, 20);
  assert.equal(config.retrievalFragmentChars, 200);
  assert.deepEqual(config.enabledNoteIds, ['a', 'b']);
});

test('source hashes are stable and change with content', () => {
  assert.equal(notes.computeNoteSourceHash('同一篇笔记'), notes.computeNoteSourceHash('同一篇笔记'));
  assert.equal(notes.computeNoteSourceHash('  同一篇笔记\r\n'), notes.computeNoteSourceHash('同一篇笔记'));
  assert.notEqual(notes.computeNoteSourceHash('同一篇笔记'), notes.computeNoteSourceHash('另一篇笔记'));
});

test('style profiles parse JSON code fences and reject invalid JSON', () => {
  const parsed = notes.parseStyleProfile('```json\n{"sentence_structure":"短句","tone_emotion":"克制"}\n```');
  assert.equal(parsed.sentence_structure, '短句');
  assert.equal(parsed.tone_emotion, '克制');
  assert.equal(notes.parseStyleProfile('not json'), null);
});

test('style aggregation respects zero weights', () => {
  const text = notes.buildStyleContextText([
    { profileJson: { sentence_structure: '短句', vocabulary: '书面语' } }
  ], { sentence_structure: 3, vocabulary: 0 });
  assert.match(text, /短句/);
  assert.doesNotMatch(text, /书面语/);
});

test('retrieval tokenization and prefilter support Chinese and English', () => {
  const tokens = notes.tokenizeRetrievalQuery('雨夜抵达钟楼 Rainy Night');
  assert.ok(tokens.includes('雨夜'));
  assert.ok(tokens.includes('rainy'));
  const candidates = notes.prefilterNoteFragments([
    { id: 'a', title: '钟楼', content: '雨夜里，钟楼的门缓缓打开。' },
    { id: 'b', title: '沙漠', content: '商队穿过干燥的沙漠。' }
  ], { chapterTitle: '雨夜抵达钟楼' }, 200);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].noteId, 'a');
  assert.ok(candidates[0].fragments.length <= 3);
});

test('retrieval validation rejects unknown sources and replaces fictional fragments', () => {
  const candidates = [{ noteId: 'a', noteTitle: '钟楼', fragments: ['真实片段'] }];
  const result = notes.validateRetrievedFragments([
    { noteId: 'unknown', fragment: '虚构' },
    { noteId: 'a', fragment: '虚构片段' }
  ], candidates, 5);
  assert.deepEqual(result.map(item => item.fragment), ['真实片段']);
  assert.match(notes.buildRetrievalContextText(result), /真实片段/);
});

test('retrieval cache key ignores pipeline stage scaffolding and draft bodies', () => {
  const base = {
    chapterTitle: '雨夜抵达钟楼',
    chapterSynopsis: '主角推开钟楼的门',
    previousEnding: '雨越下越大。'
  };
  const draft = '主角推开沉重的木门，钟声回荡。';
  const reviewQuery = {
    ...base,
    userPrompt: '请审阅以下章节草稿：\n\n---BEGIN---\n' + draft + '\n---END---\n\n请严格按 JSON 格式输出审阅意见。'
  };
  const factQuery = {
    ...base,
    userPrompt: '请核查以下章节草稿中的事实性问题：\n\n---BEGIN---\n' + draft + '\n---END---\n\n请严格按 JSON 格式输出核查结果。'
  };
  const proofQuery = {
    ...base,
    userPrompt: '以下是需要校对修改的初稿：\n\n---BEGIN---\n' + draft + '\n---END---\n\n【审阅编辑意见】\n节奏偏慢\n\n请输出修改后的完整文本。'
  };
  const notesMeta = [{ id: 'n1', hash: 'abc' }];
  const keyReview = notes.buildNoteRetrievalCacheKey({ project: 'demo', notes: notesMeta, updatedAt: 1, query: reviewQuery, fragmentChars: 1000 });
  const keyFact = notes.buildNoteRetrievalCacheKey({ project: 'demo', notes: notesMeta, updatedAt: 1, query: factQuery, fragmentChars: 1000 });
  const keyProof = notes.buildNoteRetrievalCacheKey({ project: 'demo', notes: notesMeta, updatedAt: 1, query: proofQuery, fragmentChars: 1000 });
  assert.equal(keyReview, keyFact);
  assert.equal(keyReview, keyProof);

  const otherChapter = notes.buildNoteRetrievalCacheKey({
    project: 'demo',
    notes: notesMeta,
    updatedAt: 1,
    query: { ...base, chapterTitle: '沙漠商队', userPrompt: reviewQuery.userPrompt },
    fragmentChars: 1000
  });
  assert.notEqual(keyReview, otherChapter);

  const creativeA = notes.buildNoteRetrievalCacheKey({
    project: 'demo', notes: notesMeta, updatedAt: 1,
    query: { ...base, userPrompt: '续写钟楼内的秘密机关' },
    fragmentChars: 1000
  });
  const creativeB = notes.buildNoteRetrievalCacheKey({
    project: 'demo', notes: notesMeta, updatedAt: 1,
    query: { ...base, userPrompt: '改写为沙漠逃亡线' },
    fragmentChars: 1000
  });
  assert.notEqual(creativeA, creativeB);

  const normalized = notes.normalizeRetrievalCacheQuery(reviewQuery);
  assert.equal(normalized.chapterTitle, '雨夜抵达钟楼');
  assert.doesNotMatch(normalized.taskHint, /BEGIN/);
  assert.doesNotMatch(normalized.taskHint, /主角推开沉重/);
});
