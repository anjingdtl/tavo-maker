/**
 * TavoQualityGates — 小说家本地终稿质量门（纯函数、零请求、确定性）。
 *
 * 精神源自参考仓库 phase4GatePolicy.ts：显式门清单，红线是「门不能悄悄变成
 * 硬拦」——清单外的新项一律 advisory。本模块只做本地判定，不抛异常，
 * 所有校验返回结构化结果；禁用 Date.now / Math.random，同输入必同输出。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoQualityGates = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 清单版本：随请求冻结，新门必须先进清单才被评审。
  const GATE_MANIFEST_VERSION = 'tavo-gates-v1';

  // 坍缩红线：正文汉字数低于该值判正文坍缩，永不落库。
  const COLLAPSE_MIN_CJK = 1000;
  // 重复退化：8 字滑窗 n-gram，重复率超过该阈值判退化。
  const REPEAT_NGRAM = 8;
  const REPEAT_RATIO_MAX = 0.15;

  // 协议泄漏标记常量表：正文命中任一标记即硬拦，协议内容不许混入稿子。
  const LEAK_MARKERS = Object.freeze([
    'SYSTEM:',
    '[SYSTEM]',
    '[/SYSTEM]',
    '<system>',
    '</system>',
    '<assistant>',
    '</assistant>',
    '<user>',
    '</user>',
    'FROZEN_CONTEXT_BEGIN',
    'FROZEN_CONTEXT_END',
    '---BEGIN---',
    '---END---',
    '【审阅编辑意见】',
    '【事实核查结果】',
    '【审阅意见】',
    '【核查结果】',
    'Edit Work Packet',
    '```',
    '【设定】',
    '【人设】',
    '【世界观】',
    '【角色卡】'
  ]);

  // 显式门清单：每项 {id, name, disposition}。硬拦只允许安全边界；
  // 质量建议类一律 advisory，合并/删除类不参与拦截。
  const GATE_MANIFEST = Object.freeze([
    Object.freeze({ id: 'frozen_context_fingerprint', name: '冻结上下文与指纹绑定', disposition: 'hard_block' }),
    Object.freeze({ id: 'mandatory_truth', name: '强制真相与 Canon 边界', disposition: 'hard_block' }),
    Object.freeze({ id: 'provider_hard_boundary', name: '模型窗口硬能力边界', disposition: 'hard_block' }),
    Object.freeze({ id: 'finish_reason_length', name: 'finishReason=length 截断正文', disposition: 'hard_block' }),
    Object.freeze({ id: 'body_empty', name: '正文空', disposition: 'hard_block' }),
    Object.freeze({ id: 'body_collapse', name: '正文坍缩（汉字数低于红线）', disposition: 'hard_block' }),
    Object.freeze({ id: 'protocol_leakage', name: '协议标记泄漏进正文', disposition: 'hard_block' }),
    Object.freeze({ id: 'unapplied_revision', name: 'pipeline 标记修订未应用', disposition: 'hard_block' }),
    Object.freeze({ id: 'repetition_degeneration', name: '重复退化（n-gram 滑窗超阈值）', disposition: 'hard_block' }),
    Object.freeze({ id: 'qa_report_shape', name: 'QA 报告形状', disposition: 'advisory' }),
    Object.freeze({ id: 'style_tone', name: '风格与语气建议', disposition: 'advisory' }),
    Object.freeze({ id: 'length_range', name: '篇幅区间', disposition: 'advisory' }),
    Object.freeze({ id: 'final_candidate_authority', name: '终稿 candidate 单一权威合并', disposition: 'merge' }),
    Object.freeze({ id: 'compact_qa_stage', name: '三报告阶段合并为单一 QA', disposition: 'merge' }),
    Object.freeze({ id: 'model_side_fingerprint', name: '模型自报指纹', disposition: 'remove' }),
    Object.freeze({ id: 'formatter_rescue_call', name: 'formatter 救场调用', disposition: 'remove' }),
    Object.freeze({ id: 'duplicate_diagnostics', name: '重复诊断复制', disposition: 'remove' })
  ]);

  function escapeRegExp(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // 预编译泄漏标记（ASCII 标记大小写不敏感，中文标记按字面）。
  const LEAK_RES = LEAK_MARKERS.map(marker => ({
    marker,
    re: new RegExp(escapeRegExp(marker), 'i')
  }));

  function clampInt(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(number)));
  }

  function asText(value) {
    return typeof value === 'string' ? value : (value == null ? '' : String(value));
  }

  // 汉字计数：统一表意文字 + 扩展 A + 兼容表意区 + 扩展 B（代理对，U+20000–U+2A6DF）。
  const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|[\uD840-\uD869][\uDC00-\uDD70]/g;

  function countCjk(text) {
    const hits = asText(text).match(CJK_RE);
    return hits ? hits.length : 0;
  }

  // token 估算约定：汉字每字 1 token，其余字符按 4 字符折 1 token（向上取整）。
  function estimateTokens(text) {
    const str = asText(text);
    const total = Array.from(str).length;
    const cjk = countCjk(str);
    return cjk + Math.ceil((total - cjk) / 4);
  }

  // 篇幅统计口径：按码点统计非空白字符；min/max 比较与本地复验共用此口径。
  function countBodyChars(text) {
    let count = 0;
    for (const ch of asText(text)) {
      if (!/\s/.test(ch)) count += 1;
    }
    return count;
  }

  // 协议泄漏检测：返回命中的标记（按常量表顺序），不抛异常。
  function detectProtocolLeak(body) {
    const str = asText(body);
    const markers = LEAK_RES.filter(item => item.re.test(str)).map(item => item.marker);
    return { leaked: markers.length > 0, markers };
  }

  // 8 字滑窗重复率：ratio =（滑窗总数 - 去重数）/ 滑窗总数；
  // spans 为所有重复窗口的覆盖区间（按码点位合并后），start/end 为码点下标。
  function detectRepetition(text, options) {
    const n = clampInt(options && options.ngram, 2, 64, REPEAT_NGRAM);
    const chars = Array.from(asText(text));
    if (chars.length < n) return { ratio: 0, spans: [] };
    const total = chars.length - n + 1;
    const counts = new Map();
    for (let i = 0; i < total; i += 1) {
      const gram = chars.slice(i, i + n).join('');
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
    const ratio = (total - counts.size) / total;
    const spans = [];
    for (let i = 0; i < total; i += 1) {
      const gram = chars.slice(i, i + n).join('');
      if (counts.get(gram) < 2) continue;
      const end = i + n;
      if (spans.length > 0 && i <= spans[spans.length - 1].end) {
        if (end > spans[spans.length - 1].end) spans[spans.length - 1].end = end;
      } else {
        spans.push({ start: i, end });
      }
    }
    return { ratio, spans };
  }

  function isSevereIssue(issue) {
    return Boolean(issue && (issue.severity === 'error' || issue.severity === 'blocking'));
  }

  // 门分类：按清单查 disposition；清单外的新项默认 advisory（红线：不拦）。
  function classifyFinding(finding) {
    const id = typeof finding === 'string'
      ? finding
      : asText(finding && (finding.id || finding.gateId));
    const entry = GATE_MANIFEST.find(item => item.id === id);
    return entry ? entry.disposition : 'advisory';
  }

  /**
   * 本地终稿门。硬拦：正文空 / 坍缩 / finishReason=length / 修订标记未应用
   * （revisionApplied===false 且含严重项）/ 协议泄漏 / 重复退化。
   * advisory：篇幅区间超范围只警告不否决；QA 非安全 finding 只 advisory。
   * verdict 优先级 hard_block > advisory > pass。不抛异常，返回结构。
   */
  function localFinalGate(input) {
    const obj = input && typeof input === 'object' ? input : {};
    const body = asText(obj.body);
    const issues = Array.isArray(obj.issues) ? obj.issues : [];
    const severe = issues.filter(isSevereIssue);
    const minor = issues.filter(issue => issue && !isSevereIssue(issue));
    const hardReasons = [];
    const advisoryReasons = [];

    if (!body.trim()) hardReasons.push('body_empty');
    if (countCjk(body) < COLLAPSE_MIN_CJK) hardReasons.push('body_collapse');
    if (obj.finishReason === 'length') hardReasons.push('finish_length');
    if (obj.revisionApplied === false && severe.length > 0) {
      hardReasons.push('revision_not_applied');
    }
    const leak = detectProtocolLeak(body);
    if (leak.leaked) hardReasons.push('protocol_leak');
    const repetition = detectRepetition(body);
    if (repetition.ratio > REPEAT_RATIO_MAX) hardReasons.push('repetition_degeneration');

    const range = obj.lengthRange;
    if (range && typeof range === 'object') {
      const chars = countBodyChars(body);
      const min = Number.isSafeInteger(range.minChars) ? range.minChars : null;
      const max = Number.isSafeInteger(range.maxChars) ? range.maxChars : null;
      if ((min !== null && chars < min) || (max !== null && chars > max)) {
        advisoryReasons.push('length_out_of_range');
      }
    }
    if (minor.length > 0) advisoryReasons.push('qa_advisory');
    if (severe.length > 0 && obj.revisionApplied !== false) {
      advisoryReasons.push('qa_severe_advisory');
    }

    const verdict = hardReasons.length > 0
      ? 'hard_block'
      : (advisoryReasons.length > 0 ? 'advisory' : 'pass');
    return {
      verdict,
      reasons: hardReasons.concat(advisoryReasons),
      hardReasons,
      advisoryReasons,
      leakMarkers: leak.markers,
      repetitionRatio: repetition.ratio
    };
  }

  return {
    GATE_MANIFEST_VERSION,
    GATE_MANIFEST,
    LEAK_MARKERS,
    COLLAPSE_MIN_CJK,
    REPEAT_NGRAM,
    REPEAT_RATIO_MAX,
    countCjk,
    estimateTokens,
    countBodyChars,
    detectProtocolLeak,
    detectRepetition,
    classifyFinding,
    localFinalGate
  };
});
