// TavoStyleAnalytics：风格量化——本地统计（中文标点感知，UTF-16 精确）、
// 分层 8 类确定性取样（xmur3 字符串种子 → mulberry32，只存引用 + hash32 + ≤240 字摘录）、
// V2-lite 画像校验（coercion + 仅 1 次修复重试语义 + 20 字防复制）、注入渲染、画像偏差比较。
// 纯函数；禁 Math.random / Date.now；同输入字节级同输出；校验返回 {ok, errors} 不抛异常。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoStyleAnalytics = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------- 常量启发表（全部固定，保证可复现） ----------
  const TERMINAL_PUNCTUATION = new Set(['。', '！', '？', '.', '!', '?', '…']);
  const EMOTIONAL_TERMINAL = new Set(['！', '!', '？', '?']);
  const INTERNAL_PUNCTUATION = new Set([
    '，', ',', '、', '；', ';', '：', ':', '——',
    '“', '”', '‘', '’', '「', '」', '『', '』',
    '（', '）', '(', ')', '《', '》',
  ]);
  const QUOTE_OPEN = new Set(['“', '「', '『', '"']);
  const QUOTE_CLOSE = new Set(['”', '」', '』', '"']);

  // 小工具：文本是否含任一发/收引号（Set 没有 .some，统一走这里）。
  function hasAnyQuote(text) {
    for (let i = 0; i < text.length; i++) {
      if (QUOTE_OPEN.has(text[i]) || QUOTE_CLOSE.has(text[i])) return true;
    }
    return false;
  }
  const FIRST_PERSON_TOKENS = ['我', '咱们', '我们', '俺', '鄙人', '本人'];
  const PSYCHOLOGICAL_CUES = ['心想', '想道', '暗想', '觉得', '感到', '知道', '明白', '担心', '害怕', '回忆', '记得'];
  const ACTION_CUES = ['走', '跑', '跳', '抓', '挥', '推', '拉', '打', '踢', '冲', '扑', '拔'];
  const ENVIRONMENT_CUES = ['天空', '阳光', '风', '雨', '雪', '树', '山', '街道', '房间', '气味', '声音', '光线'];
  const EXPOSITORY_CUES = ['因为', '所以', '因此', '也就是说', '换句话说', '简单来说', '据', '根据', '原本', '本来', '据说'];
  const TRANSITION_CUES = ['随后', '不久', '第二天', '几天后', '数日后', '一夜过去', '这时', '此时', '与此同时', '转眼', '后来', '翌日'];
  // 章首识别常量表：命中则开新章，否则全书视为一章。
  const CHAPTER_HEADING = /^第[0-9一二三四五六七八九十百千零两]+章/;

  // V2-lite 画像结构常量
  const GLOBAL_DIMS = ['narrative', 'syntax', 'diction', 'tone', 'rhythm', 'description', 'dialogue', 'informationReveal'];
  const SCENE_TYPES = ['combat', 'emotional', 'everyday', 'suspense', 'transition'];
  const SAMPLE_KINDS = ['opening', 'middle', 'boundary', 'dialogue', 'action', 'emotion', 'description', 'transition'];
  const DIM_LABELS = {
    narrative: '叙事', syntax: '句法', diction: '用词', tone: '语气',
    rhythm: '节奏', description: '描写', dialogue: '对话', informationReveal: '信息揭示',
  };
  const SCENE_LABELS = { combat: '战斗', emotional: '情感', everyday: '日常', suspense: '悬念', transition: '过场' };

  // 偏差比较权重（常量，保证确定性）
  const COMPARE_WEIGHTS = { textDistance: 1, confidence: 0.5 };
  // 防复制红线：与样本 excerpt 连续重合 >20 字符即拒绝
  const MAX_COPY_OVERLAP = 20;
  const PRECISION = 4;
  const SAMPLE_TARGET_CHARS = 240;
  const SAMPLE_MIN_CHARS = 40;
  const MAX_PER_KIND_PER_CHAPTER = 2;
  const KIND_TARGETS = {
    dialogue: 4, action: 4, emotion: 4, description: 4, transition: 4,
    opening: 2, middle: 2, boundary: 2,
  };

  // 数值四舍五入到固定精度：统计输出字节级可复现。
  function round(v, d) {
    const p = Math.pow(10, d == null ? PRECISION : d);
    return Math.round(v * p) / p;
  }

  // djb2 32 位哈希（与 TavoDigest.hash32 同口径），无随机、无时间源。
  function hash32(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) {
      h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    }
    return h >>> 0;
  }

  function cjkCount(text) {
    const s = String(text == null ? '' : text);
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) n++;
    }
    return n;
  }

  // token 估算统一口径：汉字按 1 token，其余字符按 4 字符 1 token。
  function tokenEstimate(text) {
    const s = String(text == null ? '' : text);
    const c = cjkCount(s);
    return c + Math.ceil((s.length - c) / 4);
  }

  // xmur3 字符串种子 → 32 位无符号数；mulberry32 PRNG。两者皆确定性。
  function xmur3(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    return function () {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return h >>> 0;
    };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function createSeededRng(seed) {
    return mulberry32(xmur3(String(seed == null ? '' : seed))());
  }

  function bump(hist, key, by) {
    hist[key] = (hist[key] || 0) + (by == null ? 1 : by);
  }

  // 直方图按键排序：保证 JSON 序列化字节级一致。
  function sortHist(hist) {
    const out = {};
    Object.keys(hist).sort().forEach(function (k) { out[k] = hist[k]; });
    return out;
  }

  const EMPTY_DIST = { count: 0, min: 0, max: 0, mean: 0, median: 0, p25: 0, p75: 0 };

  function computeDistribution(samples) {
    if (samples.length === 0) return Object.assign({}, EMPTY_DIST);
    const sorted = samples.slice().sort(function (a, b) { return a - b; });
    const sum = sorted.reduce(function (acc, v) { return acc + v; }, 0);
    const pick = function (q) {
      if (sorted.length === 1) return sorted[0];
      return sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1))))];
    };
    return {
      count: sorted.length,
      min: sorted[0],
      max: sorted[sorted.length - 1],
      mean: round(sum / sorted.length),
      median: pick(0.5),
      p25: pick(0.25),
      p75: pick(0.75),
    };
  }

  // 按中文+ASCII 句末标点分句；连续标点（。。。/？！/……）折叠为一个句界。
  function splitSentences(text) {
    const sentences = [];
    let start = 0;
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (TERMINAL_PUNCTUATION.has(ch)) {
        let end = i + 1;
        while (end < text.length && TERMINAL_PUNCTUATION.has(text[end])) end += 1;
        const seg = text.slice(start, end).trim();
        if (seg.length > 0) sentences.push(seg);
        start = end;
        i = end;
      } else {
        i += 1;
      }
    }
    const tail = text.slice(start).trim();
    if (tail.length > 0) sentences.push(tail);
    return sentences;
  }

  function splitParagraphs(text) {
    return text.split(/\r?\n/).map(function (p) { return p.trim(); }).filter(function (p) { return p.length > 0; });
  }

  function countOccurrences(haystack, needle) {
    if (!needle) return 0;
    let count = 0;
    let idx = haystack.indexOf(needle);
    while (idx !== -1) {
      count += 1;
      idx = haystack.indexOf(needle, idx + needle.length);
    }
    return count;
  }

  function sumCueOccurrences(text, cues) {
    let total = 0;
    for (const cue of cues) total += countOccurrences(text, cue);
    return total;
  }

  // 章节切分：以章首标题常量表识别，无命中则全书一章。
  function splitChapters(paragraphs) {
    const chapters = [];
    let current = [];
    for (const p of paragraphs) {
      if (CHAPTER_HEADING.test(p) && current.length > 0) {
        chapters.push(current);
        current = [p];
      } else {
        current.push(p);
      }
    }
    if (current.length > 0) chapters.push(current);
    return chapters;
  }

  function ratioOrZero(numer, denom) {
    return denom === 0 ? 0 : round(numer / denom);
  }

  // ---------- 1. 本地统计 ----------
  // 输入整本文本（UTF-16 精确），输出四舍五入到固定精度的确定性指标。
  function computeStatistics(text) {
    const s = String(text == null ? '' : text);
    const paragraphs = splitParagraphs(s);

    // 句子只收集一次：句长分布与「我」开头句占比共用同一序列，保证一致。
    const sentences = [];
    for (const para of paragraphs) {
      for (const sent of splitSentences(para)) {
        sentences.push(sent);
      }
    }
    const sentenceLengths = sentences.map(function (x) { return x.length; });
    const paragraphLengths = paragraphs.map(function (p) { return p.length; });

    const sentenceBreaking = {};
    const frequent = {};
    let emotionalTerminal = 0;
    let totalTerminal = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (TERMINAL_PUNCTUATION.has(c)) {
        bump(sentenceBreaking, c);
        totalTerminal += 1;
        if (EMOTIONAL_TERMINAL.has(c)) emotionalTerminal += 1;
      }
      if (INTERNAL_PUNCTUATION.has(c)) bump(frequent, c);
    }

    // 对话占比：引号配对逐字符扫描；轮次 run = 连续含引号的段落数。
    let inQuote = false;
    let openIdx = -1;
    let quotedChars = 0;
    let turnCount = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (QUOTE_OPEN.has(c) && !inQuote) {
        inQuote = true;
        openIdx = i;
      } else if (QUOTE_CLOSE.has(c) && inQuote) {
        inQuote = false;
        if (openIdx >= 0) {
          quotedChars += i - openIdx + 1;
          turnCount += 1;
        }
        openIdx = -1;
      }
    }
    const runs = [];
    let currentRun = 0;
    for (const para of paragraphs) {
      const hasQuote = hasAnyQuote(para);
      if (hasQuote) {
        currentRun += 1;
      } else {
        if (currentRun > 0) runs.push(currentRun);
        currentRun = 0;
      }
    }
    if (currentRun > 0) runs.push(currentRun);

    // 第一人称比：以「我」开头的句占比（任务书口径），并附信号计数。
    let firstPersonSentences = 0;
    for (const sent of sentences) {
      if (sent.charAt(0) === '我') firstPersonSentences += 1;
    }
    const firstPersonSignals = sumCueOccurrences(s, FIRST_PERSON_TOKENS);

    const psychHits = sumCueOccurrences(s, PSYCHOLOGICAL_CUES);
    const actHits = sumCueOccurrences(s, ACTION_CUES);
    const envHits = sumCueOccurrences(s, ENVIRONMENT_CUES);
    const expHits = sumCueOccurrences(s, EXPOSITORY_CUES);
    const functionalTotal = psychHits + actHits + envHits + expHits;

    // 章首/章尾/过场模式直方图（常量启发表，逐章累计）。
    const opening = {};
    const ending = {};
    const transition = {};
    const chapters = splitChapters(paragraphs);
    for (const ch of chapters) {
      const firstPara = ch[0];
      const lastPara = ch[ch.length - 1];
      const hasEnv = ENVIRONMENT_CUES.some(function (c) { return firstPara.indexOf(c) !== -1; });
      const hasDialogue = hasAnyQuote(firstPara);
      const hasAction = ACTION_CUES.some(function (c) { return firstPara.indexOf(c) !== -1; });
      if (hasEnv) bump(opening, 'environment');
      if (hasDialogue) bump(opening, 'dialogue');
      if (hasAction) bump(opening, 'action');
      if (!hasEnv && !hasDialogue && !hasAction) bump(opening, 'narrative');

      const trimmedEnd = lastPara.trimEnd();
      if (trimmedEnd.endsWith('…')) bump(ending, 'ellipsis_hook');
      else if (trimmedEnd.endsWith('？') || trimmedEnd.endsWith('?')) bump(ending, 'question_hook');
      else if (trimmedEnd.endsWith('！') || trimmedEnd.endsWith('!')) bump(ending, 'exclamation_hook');
      else bump(ending, 'closed');

      for (const para of ch) {
        for (const cue of TRANSITION_CUES) {
          if (para.startsWith(cue)) {
            bump(transition, cue);
            break;
          }
        }
      }
    }

    return {
      schemaVersion: 1,
      totalChars: s.length,
      chapterCount: chapters.length,
      sentenceLength: computeDistribution(sentenceLengths),
      paragraphLength: computeDistribution(paragraphLengths),
      dialogue: {
        ratio: ratioOrZero(quotedChars, s.length),
        turnCount: turnCount,
        turnRunDistribution: computeDistribution(runs),
      },
      punctuation: {
        sentenceBreaking: sortHist(sentenceBreaking),
        frequent: sortHist(frequent),
        emotionalTerminalRatio: ratioOrZero(emotionalTerminal, totalTerminal),
      },
      person: {
        firstPersonSentences: firstPersonSentences,
        firstPersonSignals: firstPersonSignals,
        sentenceCount: sentences.length,
        firstPersonRatio: ratioOrZero(firstPersonSentences, sentences.length),
      },
      functionalRatios: {
        psychological: ratioOrZero(psychHits, functionalTotal),
        action: ratioOrZero(actHits, functionalTotal),
        environment: ratioOrZero(envHits, functionalTotal),
        expository: ratioOrZero(expHits, functionalTotal),
      },
      chapterSignals: {
        opening: sortHist(opening),
        ending: sortHist(ending),
        transition: sortHist(transition),
      },
    };
  }

  // ---------- 2. 分层 8 类确定性取样 ----------
  // 只输出引用 {kind, chapterId, charStart, charEnd, hash, excerpt≤240}，不存全文副本。
  function splitParagraphSlices(content) {
    const out = [];
    let start = 0;
    for (let i = 0; i <= content.length; i++) {
      if (i === content.length || content[i] === '\n') {
        const seg = content.slice(start, i).trim();
        if (seg.length > 0) out.push({ start: start, end: i, text: seg });
        start = i + 1;
      }
    }
    return out;
  }

  const EMOTION_CUES = ['心想', '觉得', '感到', '担心', '害怕', '愤怒', '悲伤', '笑', '哭', '怒', '惊'];
  const SAMPLER_DESCRIPTION_CUES = ENVIRONMENT_CUES;
  const SAMPLER_ACTION_CUES = ACTION_CUES;

  function paragraphsMatchingKind(paras, kind) {
    if (kind === 'dialogue') {
      return paras.filter(function (p) { return hasAnyQuote(p.text); });
    }
    if (kind === 'action') {
      return paras.filter(function (p) { return SAMPLER_ACTION_CUES.some(function (c) { return p.text.indexOf(c) !== -1; }); });
    }
    if (kind === 'emotion') {
      return paras.filter(function (p) { return EMOTION_CUES.some(function (c) { return p.text.indexOf(c) !== -1; }); });
    }
    if (kind === 'description') {
      return paras.filter(function (p) { return SAMPLER_DESCRIPTION_CUES.some(function (c) { return p.text.indexOf(c) !== -1; }); });
    }
    if (kind === 'transition') {
      return paras.filter(function (p) { return TRANSITION_CUES.some(function (c) { return p.text.startsWith(c); }); });
    }
    return paras;
  }

  function sampleChapters(chapters, seedFingerprint, opts) {
    const options = opts && typeof opts === 'object' ? opts : {};
    const target = Number(options.targetChars) > 0 ? Math.min(Number(options.targetChars), SAMPLE_TARGET_CHARS) : SAMPLE_TARGET_CHARS;
    const minChars = Math.min(Number(options.minChars) > 0 ? Number(options.minChars) : SAMPLE_MIN_CHARS, target);
    const targets = options.kindTargets && typeof options.kindTargets === 'object' ? options.kindTargets : KIND_TARGETS;
    const rng = createSeededRng(seedFingerprint);
    const list = (Array.isArray(chapters) ? chapters : []).filter(function (ch) {
      return ch && typeof ch.content === 'string' && ch.content.length > 0;
    });
    const refs = [];
    const seen = new Set();
    const chapterIdOf = function (ch) { return ch.id != null ? ch.id : ch.chapterId; };

    function makeRef(ch, localStart, localEnd, kind) {
      const passage = ch.content.slice(localStart, localEnd);
      if (passage.trim().length === 0) return null;
      const hash = hash32(passage);
      if (seen.has(hash)) return null;
      seen.add(hash);
      return {
        kind: kind,
        chapterId: chapterIdOf(ch),
        charStart: localStart,
        charEnd: localEnd,
        hash: hash,
        excerpt: passage.slice(0, target),
      };
    }

    // 段落对齐取样：词汇集合命中段落，clipped 到 target，短段向后延长到 minChars。
    function buildRef(ch, slice, kind) {
      const contentLen = ch.content.length;
      const localStart = Math.max(0, Math.min(slice.start, contentLen - 1));
      let len = Math.min(slice.end - slice.start, target);
      if (len < minChars) len = Math.min(minChars, contentLen - localStart);
      if (len <= 0) return null;
      const localEnd = Math.min(localStart + len, contentLen);
      return makeRef(ch, localStart, localEnd, kind);
    }

    // 位置窗口取样：任意 UTF-16 窗口，保证位置类（opening/middle/boundary）总能出样。
    function buildWindowRef(ch, kind) {
      const contentLen = ch.content.length;
      const len = Math.min(target, contentLen);
      const maxStart = contentLen - len;
      const localStart = maxStart <= 0 ? 0 : Math.floor(rng() * (maxStart + 1));
      return makeRef(ch, localStart, localStart + len, kind);
    }

    if (list.length === 0) return [];

    // 词汇层先跑：稀缺集合优先占标签，hash 去重防止同段双标签。
    const lexicalKinds = ['dialogue', 'action', 'emotion', 'description', 'transition'];
    for (const kind of lexicalKinds) {
      const order = list.map(function (_, i) { return i; });
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = order[i]; order[i] = order[j]; order[j] = tmp;
      }
      const cap = targets[kind] == null ? 4 : Number(targets[kind]);
      let added = 0;
      for (const idx of order) {
        if (added >= cap) break;
        const ch = list[idx];
        const cid = chapterIdOf(ch);
        const perChapter = refs.filter(function (r) { return r.chapterId === cid && r.kind === kind; }).length;
        if (perChapter >= MAX_PER_KIND_PER_CHAPTER) continue;
        const paras = splitParagraphSlices(ch.content);
        const matching = paragraphsMatchingKind(paras, kind);
        if (matching.length === 0) continue;
        const shuffled = matching.slice();
        for (let p = shuffled.length - 1; p > 0; p--) {
          const q = Math.floor(rng() * (p + 1));
          const t2 = shuffled[p]; shuffled[p] = shuffled[q]; shuffled[q] = t2;
        }
        for (const slice of shuffled) {
          if (added >= cap) break;
          const ref = buildRef(ch, slice, kind);
          if (ref) {
            refs.push(ref);
            added += 1;
          }
        }
      }
    }

    // 位置层：opening（前 20%）、middle（中间）、boundary（最后两章）。
    const n = list.length;
    const openingEnd = Math.max(1, Math.ceil(n * 0.2));
    const boundaryStart = Math.max(0, n - 2);
    const collectPositional = function (pool, kind) {
      if (pool.length === 0) return;
      const cap = targets[kind] == null ? 2 : Number(targets[kind]);
      let added = 0;
      let guard = 0;
      while (added < cap && guard < pool.length * 6) {
        const pick = pool[Math.floor(rng() * pool.length)];
        const ref = buildWindowRef(pick, kind);
        if (ref) {
          refs.push(ref);
          added += 1;
        }
        guard += 1;
      }
    };
    collectPositional(list.slice(0, openingEnd), 'opening');
    const middlePool = boundaryStart > openingEnd ? list.slice(openingEnd, boundaryStart) : list;
    collectPositional(middlePool, 'middle');
    collectPositional(list.slice(boundaryStart), 'boundary');

    return refs;
  }

  // ---------- 3. V2-lite 画像校验 ----------
  function isObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
  }

  // coercion：数值转数字、confidence 夹钳到 [0,1]、去空白；不可转换返回 null。
  function coerceNumber(v) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v.trim());
      if (Number.isFinite(n)) return n;
    }
    return null;
  }

  function clamp01(n) {
    return n < 0 ? 0 : n > 1 ? 1 : n;
  }

  function coerceConfidence(v) {
    const n = coerceNumber(v);
    return n === null ? null : clamp01(n);
  }

  function coerceString(v) {
    if (typeof v === 'string') {
      const t = v.trim();
      return t === '' ? null : t;
    }
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return String(v);
    return null;
  }

  function coerceStringArray(v) {
    if (Array.isArray(v)) {
      const out = [];
      for (const item of v) {
        if (item == null) continue;
        if (typeof item === 'object') return null; // 对象/嵌套数组不可转换
        const s = coerceString(item);
        if (s !== null) out.push(s);
      }
      return out;
    }
    const single = coerceString(v);
    return single === null ? null : [single];
  }

  // 收集画像中所有 instruction/avoid 类文本（用于 20 字防复制检查）。
  function collectProfileStrings(p) {
    const texts = [];
    const g = isObject(p.global) ? p.global : {};
    for (const dim of GLOBAL_DIMS) {
      const d = isObject(g[dim]) ? g[dim] : null;
      if (d && typeof d.instruction === 'string') texts.push(d.instruction);
    }
    if (isObject(p.boundaryLocalDelta) && typeof p.boundaryLocalDelta.instruction === 'string') {
      texts.push(p.boundaryLocalDelta.instruction);
    }
    (Array.isArray(p.sceneVariants) ? p.sceneVariants : []).forEach(function (sv) {
      if (!isObject(sv)) return;
      (Array.isArray(sv.instructions) ? sv.instructions : []).forEach(function (x) { texts.push(String(x)); });
      (Array.isArray(sv.avoid) ? sv.avoid : []).forEach(function (x) { texts.push(String(x)); });
    });
    (Array.isArray(p.characterVoices) ? p.characterVoices : []).forEach(function (cv) {
      if (!isObject(cv)) return;
      if (typeof cv.speechRegister === 'string') texts.push(cv.speechRegister);
      (Array.isArray(cv.habits) ? cv.habits : []).forEach(function (x) { texts.push(String(x)); });
      (Array.isArray(cv.avoid) ? cv.avoid : []).forEach(function (x) { texts.push(String(x)); });
    });
    (Array.isArray(p.globalAvoid) ? p.globalAvoid : []).forEach(function (x) { texts.push(String(x)); });
    return texts;
  }

  // 连续重合超过 MAX_COPY_OVERLAP 字符 → true。滑动窗口取 21 字检查。
  function hasCopyOverlap(text, excerpts) {
    const t = String(text == null ? '' : text);
    if (t.length <= MAX_COPY_OVERLAP) return false;
    const win = MAX_COPY_OVERLAP + 1;
    for (let i = 0; i + win <= t.length; i++) {
      const sub = t.slice(i, i + win);
      for (const e of excerpts) {
        if (e.length >= win && e.indexOf(sub) !== -1) return true;
      }
    }
    return false;
  }

  // 校验：coercion 后聚合全部结构错误；retried=true 表示这是唯一一次修复重试，仍 fail 即拒。
  // 返回 {ok, errors, coerced, coercedApplied, retried}，不抛异常。
  function validateProfile(profile, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const retried = opts.retried === true;
    const samples = Array.isArray(opts.samples) ? opts.samples : [];
    const errors = [];
    if (!isObject(profile)) {
      return { ok: false, errors: ['顶层必须是一个对象'], coerced: null, coercedApplied: false, retried: retried };
    }
    let working;
    try {
      working = JSON.parse(JSON.stringify(profile));
    } catch (e) {
      return { ok: false, errors: ['画像必须是可序列化的纯 JSON 对象'], coerced: null, coercedApplied: false, retried: retried };
    }

    let coercedApplied = false;
    function setField(obj, key, value) {
      if (JSON.stringify(obj[key]) !== JSON.stringify(value)) coercedApplied = true;
      obj[key] = value;
    }

    if (working.schemaVersion !== 2) {
      const v = Number(working.schemaVersion);
      if (v === 2) setField(working, 'schemaVersion', 2);
      else errors.push('schemaVersion 必须为 2');
    }

    // global 8 维：instruction 非空 + confidence∈[0,1]
    if (!isObject(working.global)) {
      errors.push('global 必须是对象');
    } else {
      for (const dim of GLOBAL_DIMS) {
        const path = 'global.' + dim;
        if (!isObject(working.global[dim])) {
          errors.push(path + ' 必须是对象');
          continue;
        }
        const d = working.global[dim];
        const instr = coerceString(d.instruction);
        if (instr === null) {
          errors.push(path + '.instruction 必须是非空字符串');
          continue;
        }
        setField(d, 'instruction', instr);
        const conf = coerceConfidence(d.confidence);
        if (conf === null) {
          errors.push(path + '.confidence 必须是可转换为 [0,1] 的数字');
          continue;
        }
        setField(d, 'confidence', conf);
      }
    }

    // boundaryLocalDelta
    if (!isObject(working.boundaryLocalDelta)) {
      errors.push('boundaryLocalDelta 必须是对象');
    } else {
      const b = working.boundaryLocalDelta;
      const instr = coerceString(b.instruction);
      if (instr === null) errors.push('boundaryLocalDelta.instruction 必须是非空字符串');
      else setField(b, 'instruction', instr);
      const conf = coerceConfidence(b.confidence);
      if (conf === null) errors.push('boundaryLocalDelta.confidence 必须是可转换为 [0,1] 的数字');
      else setField(b, 'confidence', conf);
    }

    // sceneVariants：5 场景型必须齐全，各型 instructions 非空、avoid 数组、confidence
    if (!Array.isArray(working.sceneVariants)) {
      errors.push('sceneVariants 必须是数组');
    } else {
      const seenTypes = {};
      working.sceneVariants.forEach(function (sv, i) {
        const path = 'sceneVariants[' + i + ']';
        if (!isObject(sv)) {
          errors.push(path + ' 必须是对象');
          return;
        }
        const st = coerceString(sv.sceneType);
        if (st === null || SCENE_TYPES.indexOf(st) === -1) {
          errors.push(path + '.sceneType 必须是 combat|emotional|everyday|suspense|transition 之一');
          return;
        }
        setField(sv, 'sceneType', st);
        if (seenTypes[st]) {
          errors.push('sceneVariants 场景型重复：' + st);
          return;
        }
        seenTypes[st] = true;
        const ins = coerceStringArray(sv.instructions);
        if (ins === null || ins.length === 0) errors.push(path + '.instructions 必须是非空字符串数组');
        else setField(sv, 'instructions', ins);
        const av = coerceStringArray(sv.avoid);
        if (av === null) errors.push(path + '.avoid 必须是字符串数组');
        else setField(sv, 'avoid', av);
        const conf = coerceConfidence(sv.confidence);
        if (conf === null) errors.push(path + '.confidence 必须是可转换为 [0,1] 的数字');
        else setField(sv, 'confidence', conf);
      });
      for (const st of SCENE_TYPES) {
        if (!seenTypes[st]) errors.push('sceneVariants 缺少场景型：' + st);
      }
    }

    // characterVoices：只写抽象说话习惯；禁复制在下方统一检查
    if (!Array.isArray(working.characterVoices)) {
      errors.push('characterVoices 必须是数组');
    } else {
      working.characterVoices.forEach(function (cv, i) {
        const path = 'characterVoices[' + i + ']';
        if (!isObject(cv)) {
          errors.push(path + ' 必须是对象');
          return;
        }
        const name = coerceString(cv.sourceName);
        if (name === null) errors.push(path + '.sourceName 必须是非空字符串');
        else setField(cv, 'sourceName', name);
        const reg = coerceString(cv.speechRegister);
        if (reg === null) errors.push(path + '.speechRegister 必须是非空字符串');
        else setField(cv, 'speechRegister', reg);
        const habits = coerceStringArray(cv.habits);
        if (habits === null) errors.push(path + '.habits 必须是字符串数组');
        else setField(cv, 'habits', habits);
        const av = coerceStringArray(cv.avoid);
        if (av === null) errors.push(path + '.avoid 必须是字符串数组');
        else setField(cv, 'avoid', av);
        const conf = coerceConfidence(cv.confidence);
        if (conf === null) errors.push(path + '.confidence 必须是可转换为 [0,1] 的数字');
        else setField(cv, 'confidence', conf);
      });
    }

    const ga = coerceStringArray(working.globalAvoid);
    if (ga === null) errors.push('globalAvoid 必须是字符串数组');
    else setField(working, 'globalAvoid', ga);

    // coverage：采样覆盖统计
    if (!isObject(working.coverage)) {
      errors.push('coverage 必须是对象');
    } else {
      const c = working.coverage;
      const scc = coerceNumber(c.sourceChapterCount);
      const smc = coerceNumber(c.sampledChapterCount);
      if (scc === null) errors.push('coverage.sourceChapterCount 必须是数字');
      else setField(c, 'sourceChapterCount', scc);
      if (smc === null) errors.push('coverage.sampledChapterCount 必须是数字');
      else setField(c, 'sampledChapterCount', smc);
      if (scc !== null && smc !== null && smc > scc) errors.push('coverage.sampledChapterCount 不能超过 sourceChapterCount');
      const kinds = coerceStringArray(c.sampledKinds);
      if (kinds === null) errors.push('coverage.sampledKinds 必须是字符串数组');
      else setField(c, 'sampledKinds', kinds);
    }

    // 20 字防复制红线（本地校验，用传入样本列表）
    const excerpts = samples
      .map(function (s) { return String(s && s.excerpt != null ? s.excerpt : ''); })
      .filter(function (e) { return e.length > 0; });
    if (excerpts.length > 0) {
      const texts = collectProfileStrings(working);
      for (const t of texts) {
        if (hasCopyOverlap(t, excerpts)) {
          errors.push('画像文本与原著样本连续重合超过 ' + MAX_COPY_OVERLAP + ' 字符：' + t.slice(0, 40) + '…');
          break;
        }
      }
    }

    return { ok: errors.length === 0, errors: errors, coerced: working, coercedApplied: coercedApplied, retried: retried };
  }

  // ---------- 4. 注入渲染 ----------
  // 顺序：global → scene → voices → avoid；超预算尾部截断。
  function renderProfile(profile, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const budget = Number(opts.budgetTokens);
    const lines = [];
    if (isObject(profile)) {
      lines.push('【风格画像·全局】');
      for (const dim of GLOBAL_DIMS) {
        const d = isObject(profile.global) ? profile.global[dim] : null;
        if (d && typeof d.instruction === 'string' && d.instruction.trim()) {
          lines.push(DIM_LABELS[dim] + '：' + d.instruction.trim());
        }
      }
      const b = isObject(profile.boundaryLocalDelta) ? profile.boundaryLocalDelta : null;
      if (b && typeof b.instruction === 'string' && b.instruction.trim()) {
        lines.push('【边界偏移】');
        lines.push('偏移：' + b.instruction.trim());
      }
      if (Array.isArray(profile.sceneVariants) && profile.sceneVariants.length > 0) {
        lines.push('【场景变体】');
        for (const st of SCENE_TYPES) {
          let found = null;
          for (const v of profile.sceneVariants) {
            if (v && v.sceneType === st) { found = v; break; }
          }
          if (!found) continue;
          const ins = (Array.isArray(found.instructions) ? found.instructions : [])
            .filter(function (x) { return typeof x === 'string' && x.trim(); })
            .map(function (x) { return x.trim(); });
          const av = (Array.isArray(found.avoid) ? found.avoid : [])
            .filter(function (x) { return typeof x === 'string' && x.trim(); })
            .map(function (x) { return x.trim(); });
          if (ins.length > 0) {
            lines.push(SCENE_LABELS[st] + '：' + ins.join('；') + (av.length > 0 ? '；避免：' + av.join('；') : ''));
          }
        }
      }
      if (Array.isArray(profile.characterVoices) && profile.characterVoices.length > 0) {
        lines.push('【角色说话习惯】');
        for (const cv of profile.characterVoices) {
          if (!isObject(cv) || typeof cv.sourceName !== 'string' || !cv.sourceName.trim()) continue;
          const parts = [];
          if (typeof cv.speechRegister === 'string' && cv.speechRegister.trim()) parts.push(cv.speechRegister.trim());
          const hab = (Array.isArray(cv.habits) ? cv.habits : [])
            .filter(function (x) { return typeof x === 'string' && x.trim(); })
            .map(function (x) { return x.trim(); });
          if (hab.length > 0) parts.push('习惯：' + hab.join('；'));
          const av = (Array.isArray(cv.avoid) ? cv.avoid : [])
            .filter(function (x) { return typeof x === 'string' && x.trim(); })
            .map(function (x) { return x.trim(); });
          if (av.length > 0) parts.push('避免：' + av.join('；'));
          if (parts.length > 0) lines.push(cv.sourceName.trim() + '：' + parts.join('，'));
        }
      }
      const ga = (Array.isArray(profile.globalAvoid) ? profile.globalAvoid : [])
        .filter(function (x) { return typeof x === 'string' && x.trim(); })
        .map(function (x) { return x.trim(); });
      if (ga.length > 0) {
        lines.push('【全局禁忌】');
        lines.push('忌：' + ga.join('；'));
      }
    }

    if (!(budget > 0)) {
      return { text: '', estimatedTokens: 0, truncated: lines.length > 0 };
    }
    let used = 0;
    const out = [];
    let truncated = false;
    for (const line of lines) {
      const t = tokenEstimate(line);
      if (used + t <= budget) {
        out.push(line);
        used += t;
      } else {
        truncated = true;
        const remaining = budget - used;
        if (remaining > 0) {
          // 二分找最大可容纳字符数，保证尾部截断确定
          let lo = 0;
          let hi = line.length;
          while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (tokenEstimate(line.slice(0, mid)) <= remaining) lo = mid;
            else hi = mid - 1;
          }
          if (lo > 0) out.push(line.slice(0, lo));
        }
        break;
      }
    }
    const text = out.join('\n');
    return { text: text, estimatedTokens: tokenEstimate(text), truncated: truncated };
  }

  // ---------- 5. 画像偏差比较 ----------
  // Levenshtein 文本距离（UTF-16，截 512 字防爆炸），归一化后按常量权重加权。
  function levenshtein(a, b) {
    const A = a.slice(0, 512);
    const B = b.slice(0, 512);
    if (A === B) return 0;
    const prev = new Array(B.length + 1);
    const cur = new Array(B.length + 1);
    for (let j = 0; j <= B.length; j++) prev[j] = j;
    for (let i = 1; i <= A.length; i++) {
      cur[0] = i;
      for (let j = 1; j <= B.length; j++) {
        const cost = A.charCodeAt(i - 1) === B.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      for (let j = 0; j <= B.length; j++) prev[j] = cur[j];
    }
    return prev[B.length];
  }

  function textDistance(a, b) {
    const A = String(a == null ? '' : a).trim();
    const B = String(b == null ? '' : b).trim();
    if (A === B) return 0;
    const den = Math.max(A.length, B.length, 1);
    return round(levenshtein(A, B) / den);
  }

  function joinStrings(arr) {
    return (Array.isArray(arr) ? arr : [])
      .filter(function (x) { return typeof x === 'string' && x.trim(); })
      .map(function (x) { return x.trim(); })
      .join('；');
  }

  // 同维 instruction 文本距离 + confidence 差的加权（权重常量），确定性输出。
  function compareProfile(a, b) {
    const perDimension = {};
    let sum = 0;
    let n = 0;
    const g1 = isObject(a) && isObject(a.global) ? a.global : {};
    const g2 = isObject(b) && isObject(b.global) ? b.global : {};
    for (const dim of GLOBAL_DIMS) {
      const d1 = isObject(g1[dim]) ? g1[dim] : null;
      const d2 = isObject(g2[dim]) ? g2[dim] : null;
      if (!d1 || !d2) continue;
      const dist = textDistance(d1.instruction, d2.instruction);
      const cd = Math.abs(clamp01(coerceConfidence(d1.confidence) || 0) - clamp01(coerceConfidence(d2.confidence) || 0));
      const c = round(COMPARE_WEIGHTS.textDistance * dist + COMPARE_WEIGHTS.confidence * cd);
      perDimension[dim] = c;
      sum += c;
      n += 1;
    }
    const s1 = isObject(a) && Array.isArray(a.sceneVariants) ? a.sceneVariants : [];
    const s2 = isObject(b) && Array.isArray(b.sceneVariants) ? b.sceneVariants : [];
    for (const st of SCENE_TYPES) {
      let v1 = null;
      let v2 = null;
      for (const v of s1) { if (v && v.sceneType === st) { v1 = v; break; } }
      for (const v of s2) { if (v && v.sceneType === st) { v2 = v; break; } }
      if (!v1 || !v2) continue;
      const dist = textDistance(joinStrings(v1.instructions), joinStrings(v2.instructions));
      const cd = Math.abs(clamp01(coerceConfidence(v1.confidence) || 0) - clamp01(coerceConfidence(v2.confidence) || 0));
      const c = round(COMPARE_WEIGHTS.textDistance * dist + COMPARE_WEIGHTS.confidence * cd);
      perDimension['scene.' + st] = c;
      sum += c;
      n += 1;
    }
    const v1s = isObject(a) && Array.isArray(a.characterVoices) ? a.characterVoices : [];
    const v2s = isObject(b) && Array.isArray(b.characterVoices) ? b.characterVoices : [];
    for (const v of v1s) {
      const key = String(v && v.sourceName != null ? v.sourceName : '').trim();
      if (!key) continue;
      let w = null;
      for (const x of v2s) {
        if (x && String(x.sourceName != null ? x.sourceName : '').trim() === key) { w = x; break; }
      }
      if (!w) continue;
      const dist = textDistance(joinStrings(v.habits) + '；' + joinStrings(v.avoid), joinStrings(w.habits) + '；' + joinStrings(w.avoid));
      const cd = Math.abs(clamp01(coerceConfidence(v.confidence) || 0) - clamp01(coerceConfidence(w.confidence) || 0));
      const c = round(COMPARE_WEIGHTS.textDistance * dist + COMPARE_WEIGHTS.confidence * cd);
      perDimension['voice.' + key] = c;
      sum += c;
      n += 1;
    }
    const ga1 = joinStrings(isObject(a) ? a.globalAvoid : []);
    const ga2 = joinStrings(isObject(b) ? b.globalAvoid : []);
    perDimension.globalAvoid = textDistance(ga1, ga2);
    sum += perDimension.globalAvoid;
    n += 1;

    return { deviation: n > 0 ? round(sum / n) : 0, perDimension: perDimension, comparableCount: n };
  }

  return {
    GLOBAL_DIMS,
    SCENE_TYPES,
    SAMPLE_KINDS,
    COMPARE_WEIGHTS,
    MAX_COPY_OVERLAP,
    hash32,
    cjkCount,
    tokenEstimate,
    createSeededRng,
    computeStatistics,
    sampleChapters,
    validateProfile,
    renderProfile,
    compareProfile,
  };
});
