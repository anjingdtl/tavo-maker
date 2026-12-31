/**
 * TavoRepairPatch — 修复 patch 完整性四件套（纯函数、确定性、不抛异常）。
 *
 * LLM 工作包格式：[{start, end, replacement}]，UTF-16 半开区间 [start, end)。
 * 四件套：parse（解析工作包）→ validate（区间校验）→ coverageClosure（严重
 * issue 覆盖闭环）→ apply（按区间倒序应用）。精神源自参考仓库
 * continuationRepairPatch.ts / anchoredSegmentRepair.ts：模型只提替换文本，
 * 区间下标由本地校验，非法项跳过，未覆盖的严重 issue 不得进终稿（调用方负责）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoRepairPatch = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  // 章节级长度 issue 子类型：不参与 patch 覆盖闭环，走 localLengthRecheck 复验。
  const LENGTH_ISSUE_SUBTYPE = 'chapter_length';

  function asText(value) {
    return typeof value === 'string' ? value : (value == null ? '' : String(value));
  }

  // 篇幅统计口径与质量门一致：按码点统计非空白字符。
  function countBodyChars(text) {
    let count = 0;
    for (const ch of asText(text)) {
      if (!/\s/.test(ch)) count += 1;
    }
    return count;
  }

  // 零长插入（start===end）只允许落在段落边界：文本首、文本尾、该位置前后是 \n。
  function isParagraphBoundary(body, position) {
    const str = asText(body);
    if (position === 0 || position === str.length) return true;
    return str[position - 1] === '\n' || str[position] === '\n';
  }

  /**
   * 解析 LLM 工作包：接受顶层数组 [{start,end,replacement}]，也兼容
   * {patches:[...]} 信封。任何结构问题返回 {ok:false, patches:[], errors[]}，
   * 不抛异常。start/end 必须是 SafeInteger，replacement 必须是去掉首尾空白
   * 后非空的字符串（零长插入也必须写实际插入内容）。
   */
  function parse(jsonText) {
    let parsed;
    try {
      parsed = JSON.parse(asText(jsonText));
    } catch (e) {
      return { ok: false, patches: [], errors: ['json_parse'] };
    }
    let raw = parsed;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      raw = Array.isArray(parsed.patches) ? parsed.patches : null;
    }
    if (!Array.isArray(raw)) {
      return { ok: false, patches: [], errors: ['packet_not_array'] };
    }
    if (raw.length === 0) {
      return { ok: false, patches: [], errors: ['empty_packet'] };
    }
    const errors = [];
    const patches = [];
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push(`patch_not_object@${i}`);
        continue;
      }
      if (!Number.isSafeInteger(item.start) || !Number.isSafeInteger(item.end)) {
        errors.push(`invalid_offsets@${i}`);
        continue;
      }
      if (typeof item.replacement !== 'string' || !item.replacement.trim()) {
        errors.push(`invalid_replacement@${i}`);
        continue;
      }
      patches.push({ start: item.start, end: item.end, replacement: item.replacement });
    }
    if (errors.length > 0) return { ok: false, patches: [], errors };
    return { ok: true, patches, errors: [] };
  }

  /**
   * 区间校验：SafeInteger、0≤start≤end≤bodyLen、按 start（同 start 按 end）
   * 升序、不重叠（相邻 prev.end===cur.start 允许）、零长插入必须落在段落边界。
   * 第三参 body 可选：提供时检查插入边界；省略时只做结构校验（边界复验由
   * 调用方带 body 再跑一次）。全部问题收集进 errors，不抛异常。
   */
  function validate(patches, bodyLen, body) {
    if (!Array.isArray(patches)) return { ok: false, errors: ['packet_not_array'] };
    if (patches.length === 0) return { ok: false, errors: ['empty_packet'] };
    if (!Number.isSafeInteger(bodyLen) || bodyLen < 0) {
      return { ok: false, errors: ['body_len_invalid'] };
    }
    const errors = [];
    for (let i = 0; i < patches.length; i += 1) {
      const p = patches[i];
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        errors.push(`patch_not_object@${i}`);
        continue;
      }
      if (!Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.end)) {
        errors.push(`invalid_offsets@${i}`);
        continue;
      }
      if (p.start < 0) { errors.push(`start_negative@${i}`); continue; }
      if (p.end < p.start) { errors.push(`end_before_start@${i}`); continue; }
      if (p.end > bodyLen) { errors.push(`out_of_bounds@${i}`); continue; }
      if (typeof body === 'string' && [p.start, p.end].some(at =>
        at > 0 && at < body.length && /[\uD800-\uDBFF]/.test(body[at - 1]) && /[\uDC00-\uDFFF]/.test(body[at]))) {
        errors.push('split_surrogate@' + i);
      }
      if (typeof p.replacement !== 'string' || !p.replacement.trim()) {
        errors.push(`invalid_replacement@${i}`);
      }
      if (p.start === p.end && typeof body === 'string' && !isParagraphBoundary(body, p.start)) {
        errors.push(`insertion_not_paragraph_boundary@${i}`);
      }
    }
    // 区间顺序与重叠：cur.start 必须 ≥ prev.end 且 > prev.start；
    // 零长插入落在前一条的 end 处允许（段落/patch 接缝），零长前项同点再插判重叠。
    for (let i = 1; i < patches.length; i += 1) {
      const prev = patches[i - 1];
      const cur = patches[i];
      if (!prev || typeof prev !== 'object' || Array.isArray(prev)) continue;
      if (!cur || typeof cur !== 'object' || Array.isArray(cur)) continue;
      if (!Number.isSafeInteger(prev.start) || !Number.isSafeInteger(prev.end) || !Number.isSafeInteger(cur.start)) {
        continue;
      }
      if (cur.start < prev.start) {
        errors.push(`patches_unsorted@${i}`);
        continue;
      }
      if (cur.start > prev.end) continue;
      if (cur.start === prev.end) {
        if (prev.start === prev.end) errors.push(`patches_overlap@${i}`);
        continue;
      }
      errors.push(`patches_overlap@${i}`);
    }
    return { ok: errors.length === 0, errors };
  }

  function isSevereIssue(issue) {
    return Boolean(issue && (issue.severity === 'error' || issue.severity === 'blocking'));
  }

  // patch 与 issue [start,end) 相交判定。零长纯插入只在 issue.start 位置算
  // 定点编辑（issue 半开区间右端之后的插入不算覆盖）。
  function patchIntersectsIssue(patch, issueStart, issueEnd) {
    if (patch.start === patch.end) {
      return patch.start >= issueStart && patch.start < issueEnd;
    }
    return patch.start < issueEnd && patch.end > issueStart;
  }

  /**
   * 覆盖闭环：severity ∈ error|blocking 为严重；严重 issue 必须被与其
   * [start,end) 相交的合法 patch 覆盖才算闭环。章节级长度 issue（subtype
   * = chapter_length）走 localLengthRecheck 本地复验，不走 patch 覆盖，
   * 不计入 uncovered；无可定位区间的严重 issue 无法被任何 patch 覆盖，
   * 计入 uncovered。uncovered 非空 → 调用方不得进终稿。不抛异常。
   */
  function coverageClosure(issues, patches) {
    const issueList = Array.isArray(issues) ? issues : [];
    const patchList = Array.isArray(patches) ? patches : [];
    const uncovered = [];
    for (const issue of issueList) {
      if (!isSevereIssue(issue)) continue;
      if (issue.subtype === LENGTH_ISSUE_SUBTYPE) continue;
      const start = issue.start;
      const end = issue.end;
      const hasRange = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start;
      if (!hasRange) {
        uncovered.push(issue);
        continue;
      }
      const covered = patchList.some(patch =>
        patch && Number.isSafeInteger(patch.start) && Number.isSafeInteger(patch.end) &&
        patchIntersectsIssue(patch, start, end));
      if (!covered) uncovered.push(issue);
    }
    return { closed: uncovered.length === 0, uncovered };
  }

  /**
   * 章节级长度 issue 的本地复验：按非空白字符数与 {minChars,maxChars} 比较。
   * ok=false 时调用方不得进终稿（复验失败与 patch 未覆盖同语义）。
   */
  function localLengthRecheck(body, range) {
    const obj = range && typeof range === 'object' ? range : {};
    const chars = countBodyChars(body);
    const min = Number.isSafeInteger(obj.minChars) ? obj.minChars : 0;
    const max = Number.isSafeInteger(obj.maxChars) ? obj.maxChars : Number.MAX_SAFE_INTEGER;
    return { ok: chars >= min && chars <= max, chars, minChars: min, maxChars: max };
  }

  /**
   * 按区间倒序应用：倒序保证每个 patch 的下标始终针对原始正文，互不干扰。
   * 非法项（区间越界 / 非 SafeInteger / replacement 空白 / 零长插入不在段落
   * 边界）记入 skipped 并跳过，不抛异常。应用后可用新 body 长度再 validate。
   */
  function apply(body, patches) {
    let str = asText(body);
    const list = Array.isArray(patches) ? patches.slice() : [];
    // 倒序：start 降序，同 start 按 end 降序；非数值项排在尾部，随后被跳过。
    list.sort((a, b) => {
      const as = Number(a && a.start);
      const bs = Number(b && b.start);
      const ae = Number(a && a.end);
      const be = Number(b && b.end);
      return (bs - as) || (be - ae);
    });
    const applied = [];
    const skipped = [];
    for (const p of list) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        skipped.push({ start: null, end: null, replacement: '', reason: 'patch_not_object' });
        continue;
      }
      const start = p.start;
      const end = p.end;
      const replacement = p.replacement;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
        skipped.push({ start, end, replacement, reason: 'invalid_range' });
        continue;
      }
      if (end > str.length) {
        skipped.push({ start, end, replacement, reason: 'out_of_bounds' });
        continue;
      }
      if (typeof replacement !== 'string' || !replacement.trim()) {
        skipped.push({ start, end, replacement, reason: 'invalid_replacement' });
        continue;
      }
      if (start === end && !isParagraphBoundary(str, start)) {
        skipped.push({ start, end, replacement, reason: 'insertion_not_paragraph_boundary' });
        continue;
      }
      str = str.slice(0, start) + replacement + str.slice(end);
      applied.push({ start, end, replacement });
    }
    return { body: str, applied, skipped };
  }

  return {
    LENGTH_ISSUE_SUBTYPE,
    parse,
    validate,
    coverageClosure,
    localLengthRecheck,
    apply,
    isParagraphBoundary
  };
});
