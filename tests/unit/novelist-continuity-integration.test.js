const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const novelist = fs.readFileSync(path.join(root, 'src/renderer/novelist.js'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/renderer/ui.js'), 'utf8');
const planner = require('../../src/renderer/novelist-context-planner.js');

const MODULES = [
  'novelist-digest.js',
  'novelist-story-memory.js',
  'novelist-canon.js',
  'novelist-style-analytics.js',
  'novelist-elastic-budget.js',
  'novelist-batch.js',
  'novelist-governor.js',
  'novelist-quality-gates.js',
  'novelist-repair-patch.js'
];

test('all continuity modules are loaded before novelist.js', () => {
  const novelistIndex = html.indexOf('src/renderer/novelist.js');
  assert.ok(novelistIndex > 0, 'novelist.js script tag missing');
  MODULES.forEach(name => {
    const tag = `src/renderer/${name}`;
    const index = html.indexOf(tag);
    assert.ok(index > 0, `${name} not loaded`);
    assert.ok(index < novelistIndex, `${name} must load before novelist.js`);
  });
});

test('continuity panels and actions are wired end to end', () => {
  ['nvContinuityModal', 'nvContinuityContent', 'nvContinuityStatus', 'nvContinuityMemory',
    'nvContinuityCanon', 'nvContinuityStyle', 'nvContinuityBatch', 'nvContinuityGovernor',
    'nvBatchCount', 'nvCtxElasticAllocation'].forEach(id => {
    assert.match(html, new RegExp(`id="${id}"`), `missing #${id}`);
  });
  ['nv_openContinuity', 'nv_refreshContinuity', 'nv_runCheckpoint', 'nv_runCanonExtract',
    'nv_buildStyleProfileV2', 'nv_runOutboxNow', 'nv_batchPrepare', 'nv_batchStart',
    'nv_batchStop', 'nv_clearBatch', 'nv_markFinal'].forEach(action => {
    assert.match(html, new RegExp(`data-action="${action}"`), `missing data-action ${action}`);
    assert.match(ui, new RegExp(`\\b${action}:\\s*[^\\r\\n]*?=>\\s*window\\.${action}\\?\\.\\(`), `missing route ${action}`);
    assert.match(novelist, new RegExp(`window\\.${action}\\s*=`), `missing window.${action}`);
  });
});

test('structured continuity blocks enter the shared context prefix', () => {
  assert.match(novelist, /function nvBuildContinuityBlocks/);
  assert.match(novelist, /kind: 'storyMemory'/);
  assert.match(novelist, /kind: 'canonFacts'/);
  assert.match(novelist, /kind: 'styleProfile'/);
  assert.match(novelist, /nvBuildContinuityBlocks\(options\.targetPosition\)/);
});

test('continuity kinds outrank sliding window text when trimming', () => {
  const match = novelist.match(/priorities: \{([^}]*)\}/);
  assert.ok(match, 'trim priorities not found');
  const priorities = match[1];
  const value = key => {
    const found = priorities.match(new RegExp(key + ':\\s*(\\d+)'));
    return found ? Number(found[1]) : -1;
  };
  assert.ok(value('storyMemory') > value('recentText'));
  assert.ok(value('canonFacts') > value('recentText'));
  assert.ok(value('styleProfile') > value('note'));
  assert.ok(value('currentTask') > value('storyMemory'));
});

test('pipeline runs the local gate and the repair loop before accepting', () => {
  assert.match(novelist, /function nvRunLocalFinalGate/);
  assert.match(novelist, /function nvRunRepairLoop/);
  assert.match(novelist, /function nvCollectSevereIssues/);
  assert.match(novelist, /localGateEnabled/);
  assert.match(novelist, /repairLoopEnabled/);
  // 大纲路径与自由续写路径都要过门
  const gateCalls = novelist.match(/nvRunLocalFinalGate\(/g) || [];
  assert.ok(gateCalls.length >= 3, `expected gate in both pipelines, got ${gateCalls.length}`);
});

test('post writing outbox, batch engine and governor are implemented', () => {
  assert.match(novelist, /function nvSchedulePostWriting/);
  assert.match(novelist, /function nvRunPostWritingOutbox/);
  assert.match(novelist, /function nvBatchPrepare/);
  assert.match(novelist, /function nvBatchStart/);
  assert.match(novelist, /function nvBatchGateView/);
  assert.match(novelist, /function nvGovernorWireMaxTokens/);
  assert.match(novelist, /function nvGovernorRecord/);
  // 批量：前章状态门未过就不许开写（调用数为 0）
  assert.match(novelist, /action\.action !== 'run_chapter'/);
});

test('planner keeps ratio budgets by default and supports elastic mode', () => {
  const ratio = planner.buildContextPlan({ maxContextTokens: 200000, preset: '200k' });
  assert.equal(ratio.allocationMode, 'ratio');
  assert.equal(Object.values(ratio.budgets).reduce((sum, value) => sum + value, 0), ratio.effectiveInputLimit);

  const elastic = planner.buildContextPlan({
    maxContextTokens: 200000,
    preset: '200k',
    allocationMode: 'elastic',
    contentHints: { storyMemory: 200, canonFacts: 0, styleProfile: 0 }
  });
  assert.equal(elastic.allocationMode, 'elastic');
  assert.equal(Object.values(elastic.budgets).reduce((sum, value) => sum + value, 0), elastic.effectiveInputLimit);
  // 没有素材的类别不应占预算
  assert.equal(elastic.budgets.canonFacts, 0);
  assert.equal(elastic.budgets.styleProfile, 0);
  // 有素材的类别拿到比软目标更多的额度（允许借 burst）
  assert.ok(elastic.budgets.storyMemory > 0);
});

test('elastic mode respects user caps in advanced mode', () => {
  const plan = planner.buildContextPlan({
    maxContextTokens: 200000,
    preset: 'custom-safe',
    allocationMode: 'elastic',
    budgets: { notes: 100, recentText: 5000 },
    contentHints: { notes: 5000 }
  });
  assert.ok(plan.budgets.notes <= 100, `notes budget ${plan.budgets.notes} should respect the user cap`);
  assert.equal(plan.budgets.recentText, 5000, 'leftover must not override the user’s explicit recent-text cap');
  assert.equal(Object.values(plan.budgets).reduce((sum, value) => sum + value, 0), plan.effectiveInputLimit);
});

test('project state keeps continuity blocks readable after migration', () => {
  const state = require('../../src/renderer/novelist-project-state.js');
  const def = () => ({ meta: { projectSchemaVersion: 3 }, resources: {}, outline: {}, contextConfig: {}, pipelineConfig: {}, usage: {}, ui: {} });
  const migrated = state.normalizeProjectState({ version: '1.1', storyMemory: { characters: [{ canonicalName: '林砚' }] } }, def);
  assert.equal(migrated.meta.projectSchemaVersion, 3);
  assert.equal(migrated.storyMemory.characters[0].canonicalName, '林砚');
  assert.deepEqual(migrated.canonFacts, []);
  assert.equal(migrated.batchState.mode, 'idle');
});

test('story memory observation pipeline turns model output into memory state', () => {
  const memory = require('../../src/renderer/novelist-story-memory.js');
  const chapterText = '林砚站在北城的钟楼下，手里握着那枚铜钥匙。他决定连夜出城。';
  const raw = JSON.stringify({
    observations: [
      {
        kind: 'character', op: 'new', name: '林砚',
        initialState: { location: '北城钟楼', physicalState: '', emotionalState: '', currentGoal: '', knowledge: [], possessions: [], secrets: [] },
        field: 'location', value: '北城钟楼',
        evidence: [{ chapterId: 1, charStart: 0, charEnd: 4, quote: '林砚站在' }]
      },
      {
        kind: 'mainline', op: 'objective', field: 'objective', value: '连夜出城',
        evidence: [{ chapterId: 1, charStart: 21, charEnd: 28, quote: '他决定连夜出城' }]
      }
    ]
  });
  const ctx = { chapters: [{ id: 1, position: 0, content: chapterText }], throughPosition: 0 };
  const parsed = memory.parseObservations(raw, ctx);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  const patch = memory.compilePatch(parsed.observations, ctx);
  assert.equal(patch.ok, true);
  const applied = memory.applyPatch(memory.createEmptyState(), patch.patch);
  assert.equal(applied.state.characters.length, 1);
  assert.equal(applied.state.characters[0].canonicalName, '林砚');
  assert.equal(applied.state.mainline.currentObjective, '连夜出城');
  const rendered = memory.renderBlock(applied.state, { budgetTokens: 2000 });
  assert.ok(rendered.text.includes('林砚'));
});

test('canon evidence is rejected when the quote does not match the source', () => {
  const canon = require('../../src/renderer/novelist-canon.js');
  const source = '灵力以经脉运行，境界分为炼气与筑基。';
  const good = canon.coerceFact({
    id: 1, projectId: 1, kind: 'world_rule', canonicalName: '灵力体系', summary: '灵力沿经脉运行',
    constraintLevel: 'hard', validFromPosition: 0, charStart: 0, charEnd: 7, quotePreview: '灵力以经脉运行'
  });
  assert.equal(good.ok, true, JSON.stringify(good.errors));
  assert.equal(canon.validateEvidence(good.fact, source, source.length).ok, true);

  const bad = canon.coerceFact({
    id: 2, projectId: 1, kind: 'world_rule', canonicalName: '错误事实', summary: '对不上',
    constraintLevel: 'hard', validFromPosition: 0, charStart: 0, charEnd: 7, quotePreview: '完全不同的原文'
  });
  assert.equal(canon.validateEvidence(bad.fact, source, source.length).ok, false);
  // 越界（未来泄漏）直接拒
  assert.equal(canon.validateEvidence(good.fact, source, 3).reason, 'future_leakage');
});

test('local quality gate blocks a collapsed body but only warns on length', () => {
  const gates = require('../../src/renderer/novelist-quality-gates.js');
  const collapsed = gates.localFinalGate({ body: '太短了', revisionApplied: true, finishReason: 'stop' });
  assert.equal(collapsed.verdict, 'hard_block');

  // 内容不重复的正文，长度超出建议区间只作 advisory
  const alphabet = '天地玄黄宇宙洪荒日月盈昃辰宿列张寒来暑往秋收冬藏闰余成岁律吕调阳云腾致雨露结为霜金生丽水玉出昆冈剑号巨阙珠称夜光果珍李柰菜重芥姜海咸河淡鳞潜羽翔龙师火帝鸟官人皇始制文字乃服衣裳推位让国有虞陶唐吊民伐罪周发殷汤坐朝问道垂拱平章爱育黎首臣伏戎羌遐迩壹体率宾归王鸣凤在竹白驹食场化被草木赖及万方盖此身发四大五常恭惟鞠养岂敢毁伤女慕贞洁男效才良知过必改得能莫忘罔谈彼短靡恃己长信使可覆器欲难量墨悲丝染诗赞羔羊景行维贤克念作圣德建名立形端表正空谷传声虚堂习听祸因恶积福缘善庆尺璧非宝寸阴是竞资父事君曰严与敬孝当竭力忠则尽命临深履薄夙兴温凊似兰斯馨如松之盛川流不息渊澄取映容止若思言辞安定笃初诚美慎终宜令荣业所基籍甚无竟学优登仕摄职从政存以甘棠去而益咏乐殊贵贱礼别尊卑上和下睦夫唱妇随外受傅训入奉母仪诸姑伯叔犹子比儿孔怀兄弟同气连枝交友投分切磨箴规仁慈隐恻造次弗离节义廉退颠沛匪亏性静情逸心动神疲守真志满逐物意移坚持雅操好爵自縻都邑华夏东西二京背邙面洛浮渭据泾宫殿盘郁楼观飞惊图写禽兽画彩仙灵丙舍傍启甲帐对楹肆筵设席鼓瑟吹笙升阶纳陛弁转疑星右通广内左达承明既集坟典亦聚群英杜稿钟隶漆书壁经府罗将相路侠槐卿户封八县家给千兵高冠陪辇驱毂振缨世禄侈富车驾肥轻策功茂实勒碑刻铭磻溪伊尹佐时阿衡奄宅曲阜微旦孰营桓公匡合济弱扶倾绮回汉惠说感武丁俊乂密勿多士寔宁晋楚更霸赵魏困横假途灭虢践土会盟何遵约法韩弊烦刑起翦颇牧用军最精宣威沙漠驰誉丹青九州禹迹百郡秦并岳宗泰岱禅主云亭雁门紫塞鸡田赤城昆池碣石钜野洞庭旷远绵邈岩岫杳冥治本于农务兹稼穑俶载南亩我艺黍稷税熟贡新劝赏黜陟孟轲敦素史鱼秉直庶几中庸劳谦谨敕聆音察理鉴貌辨色贻厥嘉猷勉其祗植省躬讥诫宠增抗极殆辱近恥林皋幸即两疏见机解组谁逼索居闲处沉默寂寥求古寻论散虑逍遥欣奏累遣戚谢欢招渠荷的历园莽抽条枇杷晚翠梧桐蚤凋陈根委翳落叶飘摇游鵾独运凌摩绛霄耽读玩市寓目囊箱易輶攸畏属耳垣墙具膳餐饭适口充肠饱饫烹宰饥厌糟糠亲戚故旧老少异粮妾御绩纺侍巾帷房纨扇圆絜银烛炜煌昼眠夕寐蓝笋象床弦歌酒宴接杯举觞矫手顿足悦豫且康嫡后嗣续祭祀烝尝稽颡再拜悚惧恐惶笺牒简要顾答审详骸垢想浴执热愿凉驴骡犊特骇跃超骧诛斩贼盗捕获叛亡布射僚丸嵇琴阮啸恬笔伦纸钧巧任钓释纷利俗并皆佳妙毛施淑姿工颦妍笑年矢每催曦晖朗曜璇玑悬斡晦魄环照指薪修祜永绥吉劭矩步引领俯仰廊庙束带矜庄徘徊瞻眺孤陋寡闻愚蒙等诮谓语助者焉哉乎也'.split('');
  let seed = 20260911;
  const nextChar = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return alphabet[seed % alphabet.length];
  };
  const varied = Array.from({ length: 4000 }, () => nextChar()).join('');
  const warned = gates.localFinalGate({ body: varied, revisionApplied: true, finishReason: 'stop', lengthRange: { minChars: 200000, maxChars: 300000 } });
  assert.equal(warned.verdict, 'advisory', JSON.stringify(warned.reasons));
  assert.equal(warned.hardReasons.length, 0);
});
