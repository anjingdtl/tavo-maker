# 0717 更新实施报告

## 基线

- 目标仓库 HEAD：6b81545ca39b8714a2c59393cbbbb5dc9ac70512
- tavo-mini 参考 HEAD：62327c6f133497168d787fa0a7b5498db9aa73d9
- 保留用户新增的 docs/superpowers/specs/0717-update.md，未覆盖或回滚。

## 修改文件

| 文件 | 改动 |
|---|---|
| src/renderer/novelist-context-planner.js | 新增自动/200K/512K/1M/custom-safe 预设、88% 安全预算、Token 裁剪和硬上限消息裁剪。 |
| src/renderer/novelist-note-engine.js | 新增笔记配置规范化、五维风格画像、hash 缓存辅助、中文/英文预筛、片段校验和检索上下文格式化。 |
| src/renderer/novelist-project-state.js | 新增项目 v1.0 → v1.1 / schema v2 迁移、旧字符预算兼容和导出封装。 |
| src/renderer/app.js | 增加统一 Token 估算、模型上下文自动识别/手工覆盖、Provider 元数据与内置映射、LLM options 支持。 |
| src/renderer/novelist.js | 集成项目迁移、上下文预设、三种笔记模式、风格/资料库检索、统一异步 nvBuildContextEnvelope()、上下文预览和所有写作入口。 |
| index.html / src/renderer/styles.css | 增加模型上下文设置、预设卡片、高级 Token 预算、笔记选择/画像弹窗、上下文 trace 预览及响应式样式。 |
| src/renderer/ui.js | 接入所有新 context/note action，并保留统一 delegated actionMap。 |
| scripts/verify-ui.js | 增加新脚本顺序、关键 UI、action map 和统一 envelope 的静态校验；清理原有静态 inline style。 |
| AGENTS.md / CLAUDE.md | 同步当前 Electron/preload、Node test、上下文与笔记模块架构说明。 |
| tests/unit/*.test.js | 增加上下文规划、模型识别、迁移、笔记模式、UI wiring、统一 envelope 回归覆盖。 |

## 项目迁移

- 旧项目：version 1.0、无 noteConfig / noteStyleProfiles / Token 上下文字段。
- 新项目：导出 spec tavo-novelist-v1、version 1.1，meta.projectSchemaVersion 2。
- localStorage["tavo-novelist-project"]：启动时规范化并补齐新字段。
- .tavo-novel.json：导入时走同一迁移逻辑，导出使用 1.1 封装。
- 旧 resourceBudgets 保留为兼容配置；当前 schema 不会在重新导入时错误退回 legacy advanced 模式。

## LLM 最大上下文

- 检测优先级：手工值 → Provider GET /v1/models/{model} 元数据 → 内置模型映射 → unknown。
- 支持字段：context_length、context_window、max_context_length、max_model_len、input_token_limit。
- 模型、Provider、URL 变化会使旧检测结果失效；unknown 不会静默选择 200K。
- OpenAI 兼容调用与 Grok CLI 共用最终消息裁剪规则；保留现有 Grok preload/main 窄桥接。

## 快速预设

| 预设 | 结果 |
|---|---|
| 200K | 通过；预算基线与 SPEC 一致，默认 memory Top-K 10、note Top-K 5、片段 1000。 |
| 512K | 通过；预算基线与 SPEC 一致，默认 memory Top-K 15、note Top-K 8、片段 2000。 |
| 1M | 通过；预算基线与 SPEC 一致，默认 memory Top-K 20、note Top-K 10、片段 4000。 |
| custom-safe | 通过；高级预算会校验总和并受模型硬限制约束。 |

所有已知模型计划使用 88% 输入安全比例，并额外保留 max(4096, context * 3%) 结构余量及动态输出预算。

## 笔记模式

### 兼容

保持原有行为，将已启用且被选择的笔记全文作为普通创作笔记注入；空选择表示全部已启用笔记。

### 仿写

按句式结构、语气与情感、词汇搭配、角色设定、叙事节奏五维分析。支持 0–3 权重、hash 缓存、Promise.allSettled 部分失败和“只注入画像、不重复注入全文”。

### 资料库

查询包含章节标题、概要、前文结尾和用户指令；先做本地中文/英文预筛，再由 LLM 最多精排 10 条，结果经过真实来源校验，失败或预览时使用本地回退，并使用 32 项 LRU 缓存。

## 上下文集成

- continue：统一 envelope，包含 userPrompt、前文、摘要、资源和当前任务。
- polish：统一 envelope，完整润色任务作为当前任务保留。
- rewrite：统一 envelope，保留章节概要和重写要求。
- freeform：统一 envelope，使用自由模式前文和 steer 指令。
- pipeline：初稿、审阅、核查、终审各阶段分别构建并硬裁剪上下文。
- Grok：复用裁剪后的 role/content 消息。
- OpenAI 兼容：复用同一消息和 max-output reserve；流式和非流式路径一致。
- context preview：不调用模型，显示模型能力、计划输入、实际估算、输出预留、来源 trace 和裁剪标记。

## 测试

| 命令/场景 | 结果 |
|---|---|
| 阶段 1 纯模块测试 | 52/52 通过 |
| 阶段 2 模型上下文测试 | 55/55 通过 |
| 阶段 3/4 预设与迁移测试 | 59/59 通过 |
| 阶段 5/6 笔记与 UI wiring | 修正 1 个 actionMap 缺口后通过 |
| npm test | 71/71 通过 |
| node scripts\verify-ui.js | 通过 |
| npm run dev | 项目范围 Electron 启动探针通过，已停止探针进程 |
| npm run build:dir | 退出码 0，生成 dist/win-unpacked/TavoMaker.exe |
| Provider-backed 200K/512K/1M E2E | 未执行真实请求；当前环境未配置可用 LLM Provider 凭据 |
| 仿写/资料库真实 LLM E2E | 未执行真实请求；本地预筛、回退、画像/检索校验已由单元和静态测试覆盖 |

## 未完成项

- 需要用户实际配置 OpenAI-compatible 或 Grok Provider 后，手工验证真实模型的 200K/512K/1M 上下文、仿写、资料库精排和项目重启恢复流程。
- 未新增 CHANGELOG；仓库当前没有既有 CHANGELOG 文件，本报告作为本次更新文档。

## 与 SPEC 的差异

1. 额外拆出 novelist-project-state.js，将迁移/导出规范化保持为纯模块，便于 Node 内置测试；不改变 Electron 原生架构。
2. 保留异步兼容包装 nvBuildContext()，实际所有写作入口和预览统一使用 nvBuildContextEnvelope()。
3. 保留既有 legacy resourceBudgets 字段以兼容旧项目；新 schema 的 Token 预算独立存储，不自动把旧字符值换算成 Token。
4. 为修复原有 verify-ui.js 基线失败，将固定 UI inline style 移入 CSS；未引入框架、数据库或额外运行时依赖。
