const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const analytics = require('../../src/renderer/novelist-style-analytics.js');

const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'src/renderer/novelist-style-analytics.js'), 'utf8');

const SAMPLE_TEXT = '第一章\n\n林砚站在钟楼下，抬头望着漆黑的夜。\n'
  + '“你迟到了。”他说。\n'
  + '她没有回答，只是把手里的铜钥匙攥得更紧。\n\n'
  + '风从长街尽头吹来，卷起地上的枯叶。\n'
  + '林砚想起白天父亲说过的话，心里一阵发紧。\n'
  + '“走吧。”他说，然后转身走进了雨里。\n';

const CHAPTERS = [
  { id: 'c1', content: SAMPLE_TEXT },
  { id: 'c2', content: '第二章\n\n第二天清晨，雨停了。\n' + '她沿着长街一直走，走过卖豆浆的摊子，走过空荡的学堂。\n'.repeat(6) }
];

function baseProfile(overrides) {
  const profile = {
    schemaVersion: 2,
    global: {
      narrative: { instruction: '以场景推进叙事', confidence: 0.6 },
      syntax: { instruction: '短句为主', confidence: 0.5 },
      diction: { instruction: '用词平实', confidence: 0.5 },
      tone: { instruction: '基调清冷', confidence: 0.5 },
      rhythm: { instruction: '节奏均匀', confidence: 0.5 },
      description: { instruction: '重视环境', confidence: 0.5 },
      dialogue: { instruction: '对话推动情节', confidence: 0.6 },
      informationReveal: { instruction: '逐步揭示', confidence: 0.5 }
    },
    boundaryLocalDelta: { instruction: '章首略收束', confidence: 0.4 },
    sceneVariants: analytics.SCENE_TYPES.map(sceneType => ({
      sceneType, instructions: ['按常规节奏推进'], avoid: [], confidence: 0.4
    })),
    characterVoices: [],
    globalAvoid: [],
    coverage: { sourceChapterCount: CHAPTERS.length, sampledChapterCount: 2, sampledKinds: ['dialogue'] }
  };
  return Object.assign(profile, overrides || {});
}

test('module source never uses a non-existent Set.some for quote detection', () => {
  // Set 没有 .some：模块必须走 hasAnyQuote 之类的正确用法
  assert.doesNotMatch(source, /QUOTE_(?:OPEN|CLOSE)\.some\(/);
  assert.doesNotMatch(source, /Math\.random\(/);
  assert.doesNotMatch(source, /Date\.now\(/);
});

test('statistics report sentence, paragraph, dialogue and register distributions', () => {
  const stats = analytics.computeStatistics(SAMPLE_TEXT);
  assert.ok(stats.sentenceLength.mean > 0);
  assert.ok(stats.paragraphLength.mean > 0);
  assert.ok(stats.sentenceLength.min <= stats.sentenceLength.max);
  assert.ok(stats.dialogue.ratio > 0, 'quoted dialogue should be detected');
  assert.ok(stats.person.firstPersonRatio >= 0);
  assert.ok(Math.abs(stats.functionalRatios.psychological + stats.functionalRatios.action
    + stats.functionalRatios.environment + stats.functionalRatios.expository - 1) < 0.05);
});

test('statistics are byte-stable across repeated calls', () => {
  const a = JSON.stringify(analytics.computeStatistics(SAMPLE_TEXT));
  const b = JSON.stringify(analytics.computeStatistics(SAMPLE_TEXT));
  assert.equal(a, b);
});

test('sampling is deterministic per seed and stores references only', () => {
  const first = analytics.sampleChapters(CHAPTERS, 'seed-alpha');
  const second = analytics.sampleChapters(CHAPTERS, 'seed-alpha');
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  const other = analytics.sampleChapters(CHAPTERS, 'seed-beta');
  assert.notEqual(JSON.stringify(first), JSON.stringify(other));

  assert.ok(first.length > 0);
  first.forEach(sample => {
    assert.ok(analytics.SAMPLE_KINDS.includes(sample.kind));
    assert.ok(typeof sample.hash === 'number' || typeof sample.hash === 'string');
    assert.ok(String(sample.hash).length > 0);
    assert.ok(sample.excerpt.length <= 240, 'excerpt must not store the full passage');
    assert.ok(Number.isInteger(sample.charStart) && Number.isInteger(sample.charEnd));
  });
});

test('sampled excerpts never exceed the chapter text', () => {
  const samples = analytics.sampleChapters(CHAPTERS, 'seed-alpha');
  samples.forEach(sample => {
    const chapter = CHAPTERS.find(c => c.id === sample.chapterId);
    assert.ok(chapter, 'sample chapter id must exist');
    assert.ok(sample.charEnd <= chapter.content.length);
  });
});

test('profile validation rejects a missing global dimension', () => {
  const profile = baseProfile();
  delete profile.global.rhythm;
  const result = analytics.validateProfile(profile, { samples: [] });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => String(e).includes('rhythm')));
});

test('profile validation clamps confidence and coerces numeric strings', () => {
  const profile = baseProfile();
  profile.global.tone.confidence = '0.8';
  profile.global.rhythm.confidence = 5;
  const result = analytics.validateProfile(profile, { samples: [] });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.coerced.global.tone.confidence, 0.8);
  assert.equal(result.coerced.global.rhythm.confidence, 1);
  assert.equal(result.coercedApplied, true);
});

test('profile validation rejects copying more than 20 characters from a sample', () => {
  const excerpt = '林砚站在钟楼下，抬头望着漆黑的夜，她没有回答，只是把手里的铜钥匙攥得更紧';
  assert.ok(excerpt.length > analytics.MAX_COPY_OVERLAP);
  const samples = [{ kind: 'opening', chapterId: 'c1', charStart: 0, charEnd: excerpt.length, hash: 'h', excerpt }];
  const profile = baseProfile();
  profile.global.narrative.instruction = '仿照「' + excerpt + '」的写法来推进';
  const result = analytics.validateProfile(profile, { samples });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => String(e).includes('重合')));
});

test('profile validation accepts the retried flag and reports it', () => {
  const profile = baseProfile();
  profile.schemaVersion = 1;
  const first = analytics.validateProfile(profile, { samples: [] });
  assert.equal(first.ok, false);
  const retried = analytics.validateProfile(first.coerced, { samples: [], retried: true });
  assert.equal(retried.retried, true);
});

test('render profile respects the token budget and truncates deterministically', () => {
  const profile = baseProfile();
  const full = analytics.renderProfile(profile, { budgetTokens: 100000 });
  assert.ok(full.text.includes('风格画像'));
  assert.ok(full.estimatedTokens > 0);

  const clipped = analytics.renderProfile(profile, { budgetTokens: 30 });
  assert.ok(clipped.estimatedTokens <= 30, `estimated ${clipped.estimatedTokens} exceeds 30`);
  assert.equal(clipped.truncated, true);

  const zero = analytics.renderProfile(profile, { budgetTokens: 0 });
  assert.equal(zero.text, '');
});

test('compareProfile returns a deterministic deviation score', () => {
  const a = baseProfile();
  const b = baseProfile();
  assert.equal(analytics.compareProfile(a, b).deviation, 0);
  b.global.narrative.instruction = '以内心独白推进叙事';
  const diff = analytics.compareProfile(a, b);
  assert.ok(diff.deviation > 0);
  assert.equal(JSON.stringify(diff), JSON.stringify(analytics.compareProfile(a, b)));
});
