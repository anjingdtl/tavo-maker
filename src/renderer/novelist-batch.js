/*
 * TavoBatch：多章批量规划与状态门（从 Tavo Mini 的 continuationBatchPlanner /
 * continuationBatchStateGate / determineNextBatchAction 移植为纯 JS）。
 * 纯函数；无 Date.now / Math.random；同输入同输出；不抛异常（输入异常一律 fail-closed 返回）。
 * UMD：浏览器挂 root.TavoBatch，Node 测走 module.exports（照抄 novelist-note-engine 尾部写法）。
 *
 * 自定契约（写明）：
 * - captureAnchor 输入 {chapters:[{id, body, finalized}], canonSnapshotId, canonRevision, tailText?, digest?}
 *   chapters 按持久化顺序；仅 finalized truthy 且 body 非空的章节参与源快照。
 *   tailText 可选（上一批量已用尾文），缺省取末定稿章末尾 ≤800 字。
 *   digest 可选注入（lead 的 TavoDigest {hash32, tokenEstimate}）；缺省走内置 djb2（与 TavoDigest.hash32 同式）。
 * - captureAnchor 输出（成功）：
 *   {ok:true, sourceHash, boundary, canonSnapshotId, canonRevision, tailPosition, tailText,
 *    finalizedCount, finalizedIds, lastFinalizedId}
 *   sourceHash = 32 位 djb2（全定稿章正文按序拼接）；boundary = 末定稿章正文长度；
 *   tailPosition = boundary - 尾文长度（≥0）。
 *   无已定稿章节 / chapters 缺失 → {ok:false, reason}（未备源不可开批量）。
 * - planBatch(N, opts, anchor)：opts {seamTailChars:800, canonDigestMaxTokens:3500, fieldClipChars:160}；
 *   anchor 必须为 captureAnchor 的 ok:true 产物，否则 fail-closed；N 非数或 <1 一律 fail-closed
 *   （绝不向上钳成合法批量），N > 64 钳到上限 64。
 *   plan[i] = {index(1..N), targetChapterId(截 160), seamTail(首章=anchor 尾 ≤800，其余='' 待运行时回填),
 *   seamTailChars, canonDigestBudget(=floor(3500/N)), prevChapterId, runtimeSeamFill}。
 *   targetChapterId 缺省按 'ch' + padStart(3) 生成；anchor.nextChapterIds 提供时用之（同样截 160）。
 * - stateGate(view) 七项检查 → {pass, blockers:[{id, reason}]}：
 *   ①已定稿 ②状态提案+重建任务 ③memory outbox ④无未处理失败 ⑤源快照与 anchor 一致
 *   ⑥canon 版本一致 ⑦正文 hash 与定稿 hash 一致。
 *   连续修订复用 snapshot（canonRevision 与 anchor 相同但正文已变）→ ⑤ hash 漂移，fail-closed。
 * - determineNextBatchAction(taskView, anchor)：
 *   taskView（从持久化读出）= {taskStatus:'idle'|'running'|'paused'|'aborted'|'crashed',
 *   plannedChapters, completedChapters, prevGate?:{pass,blockers}, prevGatePass?:bool, hardFailure?:bool}
 *   → {action:'run_chapter'|'wait_gate'|'blocked', reason, llmCalls, blockers}
 *   前章 gate 未过时下一章 LLM 调用数必须为 0（action 绝不会是 run_chapter）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoBatch = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // —— 批量常量 ——
  const SEAM_TAIL_CHARS = 800; // 章间 seam 尾文上限（≤800 字）
  const CANON_DIGEST_MAX_TOKENS = 3500; // canon 摘要总预算（按章 floor 均分）
  const FIELD_CLIP_CHARS = 160; // 计划字段截断（字符）
  const MAX_BATCH_N = 64; // 单批章数硬上限

  const GATE_CHECKS = Object.freeze([
    'gate1_not_finalized',
    'gate2_state_rebuild',
    'gate3_memory_outbox',
    'gate4_open_failures',
    'gate5_source_hash',
    'gate6_canon_version',
    'gate7_hash_mismatch'
  ]);

  function toText(value) {
    return value === null || value === undefined ? '' : String(value);
  }

  function clipText(value, maxChars) {
    const s = toText(value);
    return s.length > maxChars ? s.slice(0, maxChars) : s;
  }

  function floorInt(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.floor(n));
  }

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }

  // —— djb2 32 位哈希：digest 注入优先，缺省内置回退（与 TavoDigest.hash32 同式，结果一致） ——
  function djb2(text) {
    let h = 5381;
    for (let i = 0; i < text.length; i += 1) {
      h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
    }
    return h >>> 0;
  }

  function hash32Of(digest, text) {
    const d = digest && typeof digest === 'object' ? digest : null;
    if (d && typeof d.hash32 === 'function') {
      try {
        const n = Number(d.hash32(text));
        if (Number.isFinite(n)) return n >>> 0;
      } catch (e) {
        // 注入 digest 异常时回落内置 djb2。
      }
    }
    return djb2(text);
  }

  // —— 1. captureAnchor：源快照（fail-closed，无定稿章不可开批量） ——
  function captureAnchor(input) {
    const raw = input && typeof input === 'object' ? input : {};
    const chapters = Array.isArray(raw.chapters) ? raw.chapters : null;
    if (!chapters) return { ok: false, reason: 'chapters missing' };
    const finalized = [];
    for (const ch of chapters) {
      const c = ch && typeof ch === 'object' ? ch : null;
      if (!c) continue;
      const body = toText(c.body);
      if (Boolean(c.finalized) && body.length > 0) finalized.push({ id: toText(c.id), body });
    }
    if (finalized.length === 0) return { ok: false, reason: 'no finalized chapters' };
    const concat = finalized.map(c => c.body).join('');
    const lastBody = finalized[finalized.length - 1].body;
    const rawTail = toText(raw.tailText);
    const tailText = rawTail.length > 0
      ? rawTail.slice(0, SEAM_TAIL_CHARS)
      : lastBody.slice(Math.max(0, lastBody.length - SEAM_TAIL_CHARS));
    const boundary = lastBody.length;
    return {
      ok: true,
      sourceHash: hash32Of(raw.digest, concat),
      boundary,
      canonSnapshotId: toText(raw.canonSnapshotId),
      canonRevision: floorInt(raw.canonRevision, 0),
      tailPosition: Math.max(0, boundary - tailText.length),
      tailText,
      finalizedCount: finalized.length,
      finalizedIds: finalized.map(c => c.id),
      lastFinalizedId: finalized[finalized.length - 1].id
    };
  }

  // —— 2. planBatch：N 章计划（seam 尾 ≤800 / canon 预算均分 / 字段截 160） ——
  function planBatch(N, opts, anchor) {
    const o = opts && typeof opts === 'object' ? opts : {};
    const seamChars = clampInt(o.seamTailChars, 1, SEAM_TAIL_CHARS, SEAM_TAIL_CHARS);
    const canonMax = clampInt(o.canonDigestMaxTokens, 1, 1000000, CANON_DIGEST_MAX_TOKENS);
    const clip = clampInt(o.fieldClipChars, 1, 1000, FIELD_CLIP_CHARS);
    // N 显式校验：非法（非数、<1）一律 fail-closed，绝不向上钳成合法批量
    const nRaw = Number(N);
    if (!Number.isFinite(nRaw) || Math.floor(nRaw) < 1) {
      return { ok: false, plan: [], reason: 'invalid batch size' };
    }
    const n = Math.min(MAX_BATCH_N, Math.floor(nRaw));
    const a = anchor && typeof anchor === 'object' ? anchor : null;
    if (!a || a.ok !== true) return { ok: false, plan: [], reason: 'anchor not ready' };
    const finalizedCount = floorInt(a.finalizedCount, 0);
    const ids = Array.isArray(a.nextChapterIds) ? a.nextChapterIds : [];
    const perBudget = Math.floor(canonMax / n);
    const plan = [];
    for (let i = 0; i < n; i += 1) {
      const rawId = ids[i] !== null && ids[i] !== undefined
        ? ids[i]
        : 'ch' + String(finalizedCount + i + 1).padStart(3, '0');
      const targetChapterId = clipText(rawId, clip);
      const seamTail = i === 0 ? clipText(toText(a.tailText), seamChars) : '';
      plan.push({
        index: i + 1,
        targetChapterId,
        seamTail,
        seamTailChars: seamTail.length,
        canonDigestBudget: perBudget,
        prevChapterId: i === 0 ? toText(a.lastFinalizedId) : plan[i - 1].targetChapterId,
        runtimeSeamFill: i !== 0
      });
    }
    return {
      ok: true,
      plan,
      canonDigestTotal: perBudget * n,
      seamTailChars: seamChars,
      canonDigestMaxTokens: canonMax,
      fieldClipChars: clip
    };
  }

  // —— 3. stateGate：七项检查（连续修订复用 snapshot → ⑤ fail-closed） ——
  function stateGate(view) {
    const v = view && typeof view === 'object' ? view : {};
    const a = v.anchor && typeof v.anchor === 'object' ? v.anchor : null;
    const anchorReady = Boolean(a && a.ok === true);
    const blockers = [];
    // ① 已定稿
    if (!Boolean(v.chapterFinalized)) blockers.push({ id: 'gate1_not_finalized', reason: 'current chapter not finalized' });
    // ② 状态提案 + 重建任务
    if (!Boolean(v.stateProposalDone)) blockers.push({ id: 'gate2_state_rebuild', reason: 'state proposal not done' });
    if (!Boolean(v.rebuildTaskDone)) blockers.push({ id: 'gate2_state_rebuild', reason: 'rebuild task not done' });
    // ③ memory outbox 完成
    if (!Boolean(v.memoryOutboxDone)) blockers.push({ id: 'gate3_memory_outbox', reason: 'memory outbox not drained' });
    // ④ 无未处理失败（无冻结依赖的失败计数）
    const openFailures = floorInt(v.openFailures, 0);
    if (openFailures > 0) blockers.push({ id: 'gate4_open_failures', reason: 'open failures: ' + openFailures });
    // ⑤ 源快照与 anchor 一致（正文已变 → hash 漂移，fail-closed）
    if (!anchorReady) blockers.push({ id: 'gate5_source_hash', reason: 'anchor not ready' });
    else if (toText(v.sourceHash) !== toText(a.sourceHash)) blockers.push({ id: 'gate5_source_hash', reason: 'source hash drift vs anchor' });
    // ⑥ canon 版本一致
    if (!anchorReady) blockers.push({ id: 'gate6_canon_version', reason: 'anchor not ready' });
    else if (toText(v.canonSnapshotId) !== toText(a.canonSnapshotId)
      || floorInt(v.canonRevision, -1) !== floorInt(a.canonRevision, -1)) {
      blockers.push({ id: 'gate6_canon_version', reason: 'canon snapshot/revision mismatch' });
    }
    // ⑦ 正文 hash 与定稿 hash 一致
    const bodyHash = toText(v.bodyHash);
    const finalHash = toText(v.finalHash);
    if (bodyHash.length === 0 || finalHash.length === 0 || bodyHash !== finalHash) {
      blockers.push({ id: 'gate7_hash_mismatch', reason: 'body hash != finalized hash' });
    }
    return { pass: blockers.length === 0, blockers };
  }

  // —— 4. determineNextBatchAction：纯决策（前章 gate 未过 → LLM 调用数必须为 0） ——
  function determineNextBatchAction(taskView, anchor) {
    const t = taskView && typeof taskView === 'object' ? taskView : null;
    const a = anchor && typeof anchor === 'object' ? anchor : null;
    if (!t) return { action: 'blocked', reason: 'task view missing', llmCalls: 0, blockers: [] };
    if (!a || a.ok !== true) return { action: 'blocked', reason: 'anchor not ready', llmCalls: 0, blockers: [] };
    const status = toText(t.taskStatus) || 'idle';
    if (status === 'aborted' || status === 'crashed' || Boolean(t.hardFailure)) {
      return { action: 'blocked', reason: 'task hard failure (' + status + ')', llmCalls: 0, blockers: [] };
    }
    const gate = t.prevGate && typeof t.prevGate === 'object' ? t.prevGate : null;
    const gatePass = gate ? Boolean(gate.pass) : Boolean(t.prevGatePass);
    const blockers = gate && Array.isArray(gate.blockers) ? gate.blockers : [];
    if (!gatePass) return { action: 'wait_gate', reason: 'previous chapter gate not passed', llmCalls: 0, blockers };
    const planned = floorInt(t.plannedChapters, 0);
    const completed = floorInt(t.completedChapters, 0);
    if (planned <= 0) return { action: 'blocked', reason: 'no planned chapters', llmCalls: 0, blockers: [] };
    if (completed >= planned) return { action: 'blocked', reason: 'batch complete', llmCalls: 0, blockers: [] };
    return {
      action: 'run_chapter',
      reason: 'gate cleared, next chapter ready (' + (completed + 1) + '/' + planned + ')',
      llmCalls: 1,
      blockers: []
    };
  }

  return {
    captureAnchor,
    planBatch,
    stateGate,
    determineNextBatchAction,
    CONSTANTS: Object.freeze({
      SEAM_TAIL_CHARS,
      CANON_DIGEST_MAX_TOKENS,
      FIELD_CLIP_CHARS,
      MAX_BATCH_N,
      GATE_CHECKS
    })
  };
});
