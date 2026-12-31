# 小说连续性框架内化设计（tavo-mini → Tavo Maker）

日期：2026-12-11，2026-12-14 复核桌面实现
范围：Electron 小说家与连续性服务（`src/renderer/novelist*.js`），桌面启动和本地模型见 [使用与构建说明](../../ELECTRON_DESKTOP.md)。
来源：https://github.com/anjingdtl/tavo-mini （只读参考，未复制代码）

## 1. 目标与边界

把 tavo-mini 的「小说编写框架」内化到 Tavo Maker 的小说家模块，解决四个连续性短板：

1. 章节之间只有摘要串起来，没有结构化的角色状态与主线状态；
2. 事实核查结果只喂终审，不入库、不参与后续章节的基线；
3. 风格仿写只有 LLM 文字画像，没有量化指标；
4. 流水线是单章单轮，没有本地质量门、修复闭环、多章批量与输出治理。

**不搬的东西**：SQLite 仓储层、React Native transport、外部文件系统适配。本项目延续当前草稿的 localStorage 与项目文件；Electron 提供原生导入/导出，现有模型接口和按需本机推理共用小说家调用路径。

**搬的东西**：能落成纯函数的质量规则与算法。模型只输出「观察 / 事实 / 补丁」，所有确定性判定（字数、偏移回读、覆盖闭环、状态门、预算分配）都在客户端做。

## 2. 新增模块（全部 UMD 纯函数）

| 模块 | 挂载 | 职责 |
|------|------|------|
| `novelist-digest.js` | `TavoDigest` | 稳定序列化、hash32、指纹、漂移检测、token 估算统一口径 |
| `novelist-story-memory.js` | `TavoStoryMemory` | 故事记忆：观察解析 → patch 编译 → 合并 → checkpoint 资格 → 渲染块 |
| `novelist-canon.js` | `TavoCanon` | 设定台账：8 类事实、证据回读校验、实体归一、五维门、定向补扫 |
| `novelist-style-analytics.js` | `TavoStyleAnalytics` | 本地统计、8 类分层确定性取样、V2-lite 画像校验与渲染 |
| `novelist-elastic-budget.js` | `TavoElasticBudget` | 10 步弹性分配 + 4 块层级分配（软目标释放 / 借还） |
| `novelist-quality-gates.js` | `TavoQualityGates` | 本地终稿门（坍缩 / 截断 / 协议泄漏 / 重复退化）+ 门分类清单 |
| `novelist-repair-patch.js` | `TavoRepairPatch` | 定点修复四件套：parse / validate / coverage / apply |
| `novelist-batch.js` | `TavoBatch` | 源锚点、批量计划、七项状态门、下一动作决策 |
| `novelist-governor.js` | `TavoGovernor` | 输出治理学习曲线（stage × model × contract 独立） |

模块顺序见 `index.html` 中只由 Electron 主文档 preload 按序启动的 `desktopModules` 模板：`ui.js → local-qwen.js → app.js → novelist-context-planner.js → novelist-note-engine.js → novelist-project-state.js` → 以上 9 个纯函数模块 → `workspace.js → novelist.js`。单独打开 HTML 不会创建工作区。

## 3. 记忆分层

```
Canon（设定事实，8 类，证据偏移回读校验）
  ↓ 抽取（证据不合格直接拒）
StoryMemory（角色状态 / 关系 / 主线，结构化 patch 是唯一事实权威）
  ↓ checkpoint（默认每 3 章；也可在已完成提取后手动生成）
SlidingWindow（滑动策略最多前 10 章原文；全文/自定义策略独立）+ Episodic（章节摘要）
```

- 模型只出「观察」：`{kind, op, field, value, name, evidence[{chapterId, charStart, charEnd, quote}]}`；
  客户端编译成 patch 再合并，模型不能直接改状态。
- 在客户端逐字回读 `quote`，越界或错引即剔除。沿用协议原有口径：状态观察用 Unicode 码点，设定事实与修复补丁用 JS UTF-16 偏移，区间一律左闭右开。
- 时间边界倒灌：证据章节位置晚于 `throughPosition` 的观察整条丢弃。
- 别名归并：同名/别名归一到同一角色，生成稳定 ID，不产生重复角色。
- 溢出归档：完成 beat > 20、已解决线索 > 30 归档，`archiveDigest` 截断到 3000 字。
- 修改已处理章节立即解除定稿，并暂停受影响的记忆与自动事实；重定稿并提取后按本章来源重放可验证的观察。没有对应原文证据的旧档不伪造历史。

## 4. 上下文装配

`nvBuildSharedContextPrefix()` 现在除 base / 概要 / 前文 / 笔记外，还注入三块结构化真相：

| kind | 来源 | 裁剪优先级 |
|------|------|-----------|
| `storyMemory` | `TavoStoryMemory.renderBlock` | 88 |
| `canonFacts` | `TavoCanon.renderFactsBlock`（只取当前位置之前生效的条目） | 86 |
| `styleProfile` | `TavoStyleAnalytics.renderProfile` | 65 |

优先级：`currentTask 1000 > chapterSummary 90 > storyMemory 88 > canonFacts 86 > recentText 70 > styleProfile 65 > note 55 > worldbook 50 > character 30 > memory 20 > storyOverview 10`。
故事记忆和设定事实排在前文之前，风格画像在前文之后。以上是裁剪优先级，不是对所有材料都入模或必然提高写作品质的保证。

### 弹性预算分配

`novelist-context-planner.js` 的 `buildContextPlan` 新增 `allocationMode`：

- `ratio`（默认）：沿用固定比例，新增三类目后预设预算重新配平（`recentText` 0.50 → 0.37，让出 13% 给结构化真相）。
- `elastic`：调用 `TavoElasticBudget.allocate`。各类别的 `need` 来自素材实际规模（提示 hint），
  上限为软目标的 2 倍；没有素材的类别 `need=0`，额度让给其他类别；
  分配器不超发，剩余额度回灌 `recentText`。用户显式预算（高级模式）始终是硬上限。

开关在上下文配置弹窗：`#nvCtxElasticAllocation`。

## 5. 本地质量门与修复闭环

流水线（大纲 / 自由续写两条路径都走）终审后：

```
终审文本 → localFinalGate
   ├─ hard_block：正文坍缩(<1000 汉字) / finishReason=length / 协议泄漏 / 重复退化 / 空正文
   │    → 终稿不落库，保留初稿供手动取用，任务标记失败
   └─ advisory：篇幅区间、QA 非安全 finding → 只提示，不否决正文
```

修复闭环：审阅/核查反馈里 `severity=error` 的问题 → 模型输出定点工作包
`{issues:[{severity,start,end,message}], patches:[{start,end,replacement}]}` →
客户端 `parse → validate → coverageClosure → apply`：

- 区间必须是 UTF-16 半开区间、有序、不重叠；零长插入只允许落在段落边界；
- 覆盖对象来自原审阅和核查，不允许补丁回复另报一份问题替换它。空补丁、原样替换、未全覆盖、截断或未完整应用都不算闭环；应用后再走同一个终稿判定。

自由续写模式下允许短片段：正文坍缩降级为 advisory（`allowShortBody`）。

## 6. 后写作队列（outbox）

大纲流水线采纳或批量定稿先落正文和任务，保存成功后处理本章；手写「设为定稿」只排队，由作者在连续性中心明确执行。导入/恢复不自动发请求，自由片段不伪造大纲章节。`nvRunPostWritingOutbox()` 每项目单消费者，按章节与下列顺序处理：

1. `stateExtraction`：抽取本章观察 → 编译 patch → 合并进 `storyMemory`；
2. `canonExtract`：抽取设定事实 → 证据回读校验 → 入 `canonFacts` → 五维门检查；
3. `checkpoint`：到默认批次边界（每 3 章）才入队，依据已有状态和原文位置生成检查点。失败项保留，用户重试前不跨越它，不把旧任务套到新正文。

五维门统计的是**台账整体覆盖面**（一个项目 = 一个快照 + 一个滚动分析轮），
缺维度时定向补扫，**最多 2 轮**（`planRescan`），防止无界消耗。
日常提取不动 canon 修订号，这样批量写作期间 canon 版本稳定、状态门才有判定意义。

## 7. 多章批量

```
规划：captureAnchor（fail-closed，无已定稿章不可开批）→ planBatch
执行：逐章 stateGate（七项）→ 通过才写这一章 → 写作后队列清空 → 下一章
```

状态门七项：①前章已定稿 ②状态提案完成 ③重建任务完成 ④memory outbox 已清空
⑤源快照与锚点一致 ⑥canon 版本一致 ⑦正文 hash == 定稿 hash。
**任一不过，下一章 LLM 调用数为 0。**

源快照锚定规划时已定稿来源与其正文；计划指向末次定稿后连续的空章 ID，批次自己完成的章也必须维持其定稿哈希与位置。来源变化、目标替换或状态未就绪会暂停，不重写已入库的章。输入只接受 1 至 10 的整数，规划本身不调用模型；重开未完成批次不会自动恢复调用。

## 8. 输出治理

`TavoGovernor` 只改数值、不造请求：profileKey = `stage × model × contract`（QA 与 Revision 各自独立），
EWMA(α=0.2) 推出 `recommendedScale`（钳制 0.75–2.5），状态机
`BOOTSTRAP_SAFE → PROBATION(≥3 样本) → ACTIVE(连续 3 次低利用率) → TRIPPED(恢复 1.25/1.35/1.12，收紧 0.97)`。

**样本不足（BOOTSTRAP_SAFE / PROBATION）时不改 wire 上限**，避免影响既有产出。

## 9. 持久化

项目信封仍是 `spec: 'tavo-novelist-v1'`，`version` 1.1 → 1.2，`projectSchemaVersion` 2 → 3。
新增字段：`storyMemory` / `canonFacts` / `canonMeta` / `styleProfileV2` / `styleSamples` /
`batchState` / `postWritingOutbox` / `governorProfiles`。
旧 `resourceBudgets`（字符预算）照旧可读，**不静默当成 Token 预算**。

## 10. UI

Electron 启动即「小说家」。连续性中心（`#nvContinuityModal`）从上到下为状态条、故事记忆（含后写作任务）、批量写作、设定台账、风格画像、治理与用量。模型设置不全时原批次暂停并显示缺项，设置窗口置顶；补齐后返回同一计划手动继续。
事件全部走 `data-action` 委托（`nv_openContinuity`、`nv_runCheckpoint`、`nv_runCanonExtract`、
`nv_buildStyleProfileV2`、`nv_runOutboxNow`、`nv_batchPrepare`、`nv_batchStart`、`nv_batchStop`、
`nv_clearBatch`、`nv_refreshContinuity`），无 inline onclick。

## 11. 回归（2026-12-14 本机快照）

- `npm.cmd test`：283 通过，失败、取消、跳过均为 0；分别运行单元 278、集成 5（同一集合，不叠加）。
- `node scripts/verify-ui.js`：通过。`tests/unit/novelist-continuity-flow.test.js` 包含真实 renderer + 隔离模型回包、漂移停批、来源重放、本机草稿和原生保存回执；`electron-desktop.test.js`、`local-qwen.test.js` 分别覆盖桌面与本机模型边界。
- 实机补验：Windows x64 Electron 独立配置，原生打开/保存、重载、两条写作路线、第三章改稿后第四章未发单、模型未配置时修正后恢复。复杂审校/修复回包采用可控环回夹具；真实 0.5B 另验下载、加载、短句、退出，不作为长篇审校验收。
