const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const planner = require('../../src/renderer/novelist-context-planner.js');
const engine = require('../../src/renderer/novelist-note-engine.js');
const novelistSource = fs.readFileSync(path.join(__dirname, '../../src/renderer/novelist.js'), 'utf8');

const notes = [
  { id: 'a', title: '钟楼', content: '雨夜里，钟楼的门缓缓打开。' },
  { id: 'b', title: '沙漠', content: '商队穿过干燥的沙漠。' }
];

test('fixture context modes keep their injection contracts', () => {
  const raw = notes.map(note => note.content).join('\n');
  const style = engine.buildStyleContextText([{ profileJson: { sentence_structure: '短句推进', tone_emotion: '克制' } }], {
    sentence_structure: 3, tone_emotion: 2, vocabulary: 0, character_voice: 0, narrative_rhythm: 0
  });
  const candidates = engine.prefilterNoteFragments(notes, { chapterTitle: '雨夜抵达钟楼' }, 500);
  const retrieval = engine.buildRetrievalContextText(engine.validateRetrievedFragments([], candidates, 5));
  assert.match(raw, /钟楼/);
  assert.match(style, /短句推进/);
  assert.doesNotMatch(style, /雨夜里/);
  assert.ok(candidates.some(candidate => candidate.noteId === 'a'));
  assert.equal(retrieval, '');
});

test('retrieval fallback and global budget fixture stay within plan limits', () => {
  const candidates = engine.prefilterNoteFragments(notes, { chapterTitle: '雨夜抵达钟楼', userPrompt: '衔接钟楼场景' }, 500);
  const fallback = candidates.slice(0, 10).map(candidate => ({ noteId: candidate.noteId, noteTitle: candidate.noteTitle, fragment: candidate.fragments[0], relevance: '关键词匹配回退' }));
  const text = engine.buildRetrievalContextText(fallback);
  const clipped = planner.clipTextToTokenBudget(text, 40, value => Math.ceil(String(value || '').length / 2));
  assert.match(text, /钟楼/);
  assert.ok(clipped.estimatedTokens <= 40);
  assert.doesNotMatch(text, /沙漠/);
});

test('planner hard limit applies to every supported model preset', () => {
  for (const maxContextTokens of [200000, 512000, 1000000]) {
    const plan = planner.buildContextPlan({ maxContextTokens, preset: planner.resolveQuickPreset(maxContextTokens), maxOutputTokens: 8000 });
    assert.ok(plan.effectiveInputLimit + plan.outputReserveTokens + plan.structuralReserveTokens <= maxContextTokens);
  }
});

test('novelist allows manual preset apply when model context is unknown', () => {
  assert.match(novelistSource, /function nvGetDetectedModelContextTokens\(/);
  assert.match(novelistSource, /function nvGetModelContextTokens\(/);
  assert.match(novelistSource, /resolutionSource = preset === 'auto'/);
  assert.match(novelistSource, /'预设套用'/);
  assert.match(novelistSource, /可直接套用/);
  assert.match(novelistSource, /nvRefreshContextConfigSummary/);
  // 自动匹配在未识别时仍必须短路，不能静默套用
  assert.match(novelistSource, /if \(!detectedTokens && preset === 'auto'\)/);
  // 手选已知预设时允许在无识别值下继续 buildContextPlan
  assert.match(novelistSource, /knownPresetTokens/);
});

test('all writing paths use the unified async context envelope', () => {
  assert.match(novelistSource, /async function nvBuildContextEnvelope\(options = \{\}\)/);
  assert.match(novelistSource, /async function nvBuildSharedContextPrefix\(options = \{\}\)/);
  assert.match(novelistSource, /nvBuildStyleNoteContext/);
  assert.match(novelistSource, /nvBuildRetrievedNoteContext/);
  assert.match(novelistSource, /trimMessagesToContextLimit/);
  assert.match(novelistSource, /preview: true/);
  assert.doesNotMatch(novelistSource, /const messages = nvBuildContext\(\);/);
  assert.ok((novelistSource.match(/await nvBuildContextEnvelope\(/g) || []).length >= 5);
});

test('context envelope owns its context config and preview reports failures', () => {
  const sharedStart = novelistSource.indexOf('async function nvBuildSharedContextPrefix(options = {})');
  const sharedEnd = novelistSource.indexOf('\nfunction nvCloneContextMessages(', sharedStart);
  const sharedSource = novelistSource.slice(sharedStart, sharedEnd);
  assert.match(sharedSource, /const config = nv\.contextConfig;/);
  assert.match(sharedSource, /config\.includeResources/);

  const envelopeStart = novelistSource.indexOf('async function nvBuildContextEnvelope(options = {})');
  const envelopeEnd = novelistSource.indexOf('\nasync function nvBuildContext(', envelopeStart);
  const envelopeSource = novelistSource.slice(envelopeStart, envelopeEnd);
  assert.match(envelopeSource, /sharedPrefix/);
  assert.match(envelopeSource, /systemOverride/);
  assert.match(envelopeSource, /trimMessagesToContextLimit/);

  const previewStart = novelistSource.indexOf('async function nvOpenContextPreview()');
  const previewEnd = novelistSource.indexOf('\nfunction nvOpenPipelineTasks()', previewStart);
  const previewSource = novelistSource.slice(previewStart, previewEnd);
  assert.ok(previewSource.indexOf("modal.classList.add('open')") < previewSource.indexOf('await nvBuildContextEnvelope'));
  assert.match(previewSource, /catch \(error\)/);
  assert.match(previewSource, /上下文预览生成失败/);
});

test('pipeline reuses one sharedPrefix and keeps full quality stages', () => {
  const outlineStart = novelistSource.indexOf('async function nvPipelineRun()');
  const outlineEnd = novelistSource.indexOf('\nasync function nvFreeformPipeline()', outlineStart);
  const outlineSource = novelistSource.slice(outlineStart, outlineEnd);
  assert.match(outlineSource, /nvBuildSharedContextPrefix/);
  assert.equal((outlineSource.match(/nvBuildSharedContextPrefix/g) || []).length, 1);
  assert.match(outlineSource, /sharedPrefix/);
  assert.match(outlineSource, /stage2Prep/);
  assert.match(outlineSource, /流水线审阅/);
  assert.match(outlineSource, /流水线核查/);
  assert.match(outlineSource, /流水线终审|proofing/);
  assert.match(outlineSource, /Promise\.allSettled/);
  // Stage2 message assembly is parallel before LLM fan-out
  assert.match(outlineSource, /const \[reviewMessages, factMessages\] = await Promise\.all\(/);
  // Quality red line: no draft-only / skip-proof shortcuts
  assert.doesNotMatch(outlineSource, /skipProof|draftOnly|跳过终审/);

  const freeformStart = novelistSource.indexOf('async function nvFreeformPipeline()');
  const freeformEnd = novelistSource.indexOf('\nfunction nvPipelineAccept()', freeformStart);
  const freeformSource = novelistSource.slice(freeformStart, freeformEnd);
  assert.match(freeformSource, /nvBuildSharedContextPrefix/);
  assert.equal((freeformSource.match(/nvBuildSharedContextPrefix/g) || []).length, 1);
  assert.match(freeformSource, /sharedPrefix/);
  assert.match(freeformSource, /stage2Prep/);
  assert.match(freeformSource, /const \[reviewMsgs, factMsgs\] = await Promise\.all\(/);
  assert.match(freeformSource, /Promise\.allSettled/);
});
