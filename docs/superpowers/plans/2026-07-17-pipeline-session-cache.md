# 小说家流水线加速 — 执行方案 PLAN

**日期**: 2026-07-17  
**目标**: 在**不砍阶段、不降质量门槛**的前提下，消除流水线内重复上下文构建与重复资料库检索，缩短墙钟时间。  
**质量红线**: 完整模式仍为 **初稿 → 审阅 ∥ 核查 → 终审**；不引入 draft-only、不跳过终审、不合并为单次大 prompt。

---

## 背景与问题

当前 `nvPipelineRun` / `nvFreeformPipeline` 每阶段独立调用 `nvBuildContextEnvelope`：

1. 角色/世界书/前文/摘要反复拼装  
2. **资料库模式**下检索 cache key 含完整 `userPrompt`，审阅/核查/终审 prompt 不同 → 缓存几乎必 miss → 额外 2～3 次精排 LLM  
3. 初稿流式结束后才开始组 stage2 消息 → 本地串行空档  

审阅 ∥ 核查已并行，主生成次数保持不变；优化点是 **重复劳动**。

---

## 方案总览

| Phase | 内容 | 质量影响 | 预期提速 | 状态 |
|-------|------|----------|----------|------|
| 1 | 资料库检索 cache key 与阶段脚手架解耦 | 中性～正向（阶段间资料一致） | 资料库模式高 | ✅ done |
| 2 | `pipelineSession`：共享前缀上下文 + 笔记，阶段只换任务/system | 中性（上下文来源一致） | 全模式中～高 | ✅ done |
| 3 | 初稿流式期间预热 session；草稿结束立刻开火 stage2 | 无 | 低～中（去本地空档） | ✅ done |
| 4 | 全量回归 + 文档收口 + push | — | — | ✅ done |

---

## Phase 1 — 检索缓存意图归一化

### 改动

1. 在 `novelist-note-engine.js` 增加纯函数：
   - `normalizeRetrievalCacheQuery(query)`  
     - 去掉 `---BEGIN---...---END---` 草稿块  
     - 去掉阶段脚手架（审阅/核查/终审引导语、反馈块等）  
     - 保留 `chapterTitle` / `chapterSynopsis` / `previousEnding` + 短 `taskHint`  
   - `buildNoteRetrievalCacheKey({ project, notes, updatedAt, query, fragmentChars })` 基于归一化 query  
2. `novelist.js` 的 `nvNoteRetrievalCacheKey` 改为委托上述纯函数（或内联调用 normalize）  
3. **精排 LLM 仍使用原始 query**（不降检索质量）；仅 cache key 使用归一化结果  

### 测试

- `tests/unit/novelist-note-engine.test.js`：  
  - 审阅 vs 核查（同草稿、不同脚手架）→ **同一 cache key**  
  - 不同章节标题 → **不同 key**  
  - 真正不同的创作意图（无脚手架）→ **不同 key**

### 验收

- `npm test` 相关单测通过  
- 源码静态断言：流水线仍调用四类阶段  

### Commit

`perf: normalize note retrieval cache key across pipeline stages`

---

## Phase 2 — pipelineSession 共享前缀

### 改动

1. 拆分上下文构建：
   - `nvBuildSharedContextPrefix(options)`：base + summary + recent + notes（**不含** currentTask，**不做**最终 hard-trim 或 trim 到可复用形态）  
   - `nvBuildContextEnvelope(options)`：若传入 `sharedPrefix` 则复用；否则现建；追加 task → hard-trim  
   - 支持 `systemOverride`（替换 messages[0] 的审阅/核查/终审 system，与现行为一致）  
2. 流水线入口：
   - 用**初稿意图**建一次 `sharedPrefix`（笔记检索意图稳定）  
   - 初稿 / 审阅 / 核查 / 终审均 `sharedPrefix` 复用  
   - outline + freeform 两条路径一致  
3. 非流水线路径（续写/润色/重写）行为不变  

### 测试

- 集成/静态：`nvBuildSharedContextPrefix` 存在；pipeline 使用 `sharedPrefix`  
- envelope 仍 hard-trim；preview 路径不破坏  
- 既有 context 相关测试全部绿  

### 验收

- 质量链：四阶段 LLM 调用仍在  
- 同一 run 内 notes 只解析一次（代码路径可证）  

### Commit

`perf: reuse pipeline shared context prefix across stages`

---

## Phase 3 — 预热与立刻并行 stage2

### 改动

1. 初稿 **stream 开始前** 完成 `sharedPrefix`（Phase 2）  
2. 初稿 stream **进行中** 可预计算：审阅/核查 system 文案常量、maxTokens 配置（纯本地）  
3. 初稿结束后：
   - **不再** `await` 二次 shared 构建  
   - 立即 `Promise.allSettled([审阅, 核查])`  
4. 核查失败重试逻辑保留（质量）；不砍阶段  

### 测试

- 静态/单测：pipeline 在 draft 完成后直接并行，无二次 `nvBuildSharedContextPrefix`  
- `npm test` 全绿  

### Commit

`perf: prefetch pipeline stage2 setup during draft stream`

---

## Phase 4 — 全量回归与发布

1. `npm test`  
2. `node scripts/verify-ui.js`（若存在）  
3. 源码审查：无阶段删除、无跳过终审  
4. 更新本 PLAN 勾选状态；必要时补 implementation note  
5. 最终 commit（若有收尾）+ `git push origin master`  

---

## 明确不做

- 跳过终审 / draft-only / 合并四角色为单次 prompt  
- 改变 CCv3 / 项目持久化 schema（session 仅内存）  
- 拓宽 preload/main 桥接  

---

## 风险与回滚

| 风险 | 缓解 |
|------|------|
| sharedPrefix 与 trim 预算不一致 | 每阶段仍按本阶段 `maxOutputTokens` hard-trim |
| systemOverride 误删角色消息 | 仅替换 `messages[0]`，与现逻辑一致 |
| 归一化过激导致无关请求撞缓存 | taskHint 保留短创作意图；章节字段参与 key |

回滚：按 phase commit 逐个 `git revert`。

---

## 执行节奏

每个 Phase：实现 → review → 测试 → commit。  
全部完成后 Phase 4 全量回归 → push master。
