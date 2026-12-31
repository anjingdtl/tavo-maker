# 流水线会话缓存加速 — 实施报告

**日期**: 2026-07-17  
**PLAN**: `docs/superpowers/plans/2026-07-17-pipeline-session-cache.md`

## 目标

在不砍流水线质量阶段的前提下，消除重复上下文构建与重复资料库精排，缩短墙钟时间。

## 质量红线（已遵守）

- 完整模式仍为：初稿 → 审阅 ∥ 核查 → 终审
- 未引入 draft-only / 跳过终审 / 单 prompt 冒充流水线
- 核查失败重试保留

## 变更摘要

### Phase 1 — 检索 cache key 归一化

- `novelist-note-engine.js`: `normalizeRetrievalCacheQuery` / `buildNoteRetrievalCacheKey`
- `novelist.js`: `nvNoteRetrievalCacheKey` 委托纯函数
- 精排 LLM 仍使用原始 query；仅 cache key 去脚手架

### Phase 2 — sharedPrefix 复用

- `nvBuildSharedContextPrefix`: base + summary + recent + notes（无 currentTask）
- `nvBuildContextEnvelope`: 支持 `sharedPrefix` + `systemOverride` + 每阶段 hard-trim
- outline / freeform 流水线每 run 仅构建一次 sharedPrefix

### Phase 3 — stage2 预热与并行组包

- 草稿流式前写入 `stage2Prep`
- 草稿完成后 `Promise.all` 并行组装审阅/核查消息，再 `Promise.allSettled` 调 LLM

## 回归

| 检查 | 结果 |
|------|------|
| `npm test` | 78/78 通过 |
| `node scripts/verify-ui.js` | 通过 |

## Commits

1. `perf: normalize note retrieval cache key across pipeline stages`
2. `perf: reuse pipeline shared context prefix across stages`
3. `perf: prefetch pipeline stage2 setup during draft stream`
4. （本报告与 PLAN 勾选收口）
