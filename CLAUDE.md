# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

Tavo Maker v1.0.3 — 以小说家为主工作区的 Electron 桌面应用。角色卡（CCv1/v2/v3）、独立世界书和正则辅助写作，不隐式覆盖手稿。见 `docs/ELECTRON_DESKTOP.md`；打包 Windows 版本需先按 `docs/LOCAL_QWEN.md` 整备 CPU 组件。

无 bundler、无 TypeScript、无前端框架、无数据库。仅 Electron 主文档的 preload 挂载工作区，按 `desktopModules` 模板中的顺序加载脚本。

## 常用命令

- `npm run dev` — 开发模式（`dev.js` 清除 `ELECTRON_RUN_AS_NODE` 后 spawn Electron）
- `npm run build` — 打包 Windows NSIS 安装包（electron-builder → `dist/`）
- `npm run build:dir` — 打包未安装目录（快速验证）
- `npm test` — 跑全部 unit + integration（Node 内置 `node:test`）
- `npm run test:unit` — 仅 unit
- `npm run test:integration` — 仅 integration（Grok 用 `tests/fixtures/fake-grok-cli.js`，不访问真实网络）
- 单测：`node --test tests/unit/novelist-context-planner.test.js`
- `node scripts/verify-ui.js` — 静态校验 HTML/CSS/JS 接线与关键 UI 契约（非 npm script）

无 lint 配置。

## 架构

### 进程与入口

| 路径 | 职责 |
|------|------|
| `src/main/main.js` | Electron 主进程：创建 BrowserWindow、注册原生保存、Grok 与可选 Qwen IPC；退出时回收本应用启动的模型与 Grok |
| `src/preload/preload.js` | 窄桥：`window.tavoGrok` + `window.tavoDesktop` + `window.tavoQwen`；`contextIsolation: true`，`nodeIntegration: false` |
| `src/main/grok/` | Grok 官方 CLI OAuth + ACP（JSON-RPC/NDJSON）适配层 |
| `index.html` | 单页 UI 壳（角色卡 / 世界书 / 正则 / 小说家 + 设置弹窗） |
| `src/renderer/app.js` | 角色卡核心：state、字段绑定、导入导出、CCv3、OpenAI/Grok LLM 调用、独立世界书/正则 |
| `src/renderer/ui.js` | `data-action` → `window.*` 事件委托 |
| `src/renderer/novelist.js` | 小说家 IIFE：大纲/自由续写、流水线、上下文组装、章节摘要、连续性服务层（质量门/修复/后写作队列/批量/治理） |
| `src/renderer/novelist-context-planner.js` | 纯函数：上下文预设、Token 预算、裁剪、硬上限、弹性分配（UMD：`TavoContextPlanner`） |
| `src/renderer/novelist-note-engine.js` | 纯函数：笔记模式/风格画像/中英预筛/检索校验/cache key（UMD：`TavoNoteEngine`） |
| `src/renderer/novelist-project-state.js` | 纯函数：项目 v1.0→v1.2 迁移与导出（UMD：`TavoNovelistProjectState`） |
| `src/renderer/novelist-digest.js` | 纯函数：稳定序列化、hash32、指纹与漂移检测、token 估算口径（UMD：`TavoDigest`） |
| `src/renderer/novelist-story-memory.js` | 纯函数：故事记忆 观察→patch→合并、checkpoint 资格、渲染块（UMD：`TavoStoryMemory`） |
| `src/renderer/novelist-canon.js` | 纯函数：设定台账 8 类事实、证据回读、实体归一、五维门、补扫（UMD：`TavoCanon`） |
| `src/renderer/novelist-style-analytics.js` | 纯函数：本地风格统计、分层确定性取样、V2-lite 画像校验（UMD：`TavoStyleAnalytics`） |
| `src/renderer/novelist-elastic-budget.js` | 纯函数：10 步弹性分配 + 4 块层级分配（UMD：`TavoElasticBudget`） |
| `src/renderer/novelist-quality-gates.js` | 纯函数：本地终稿门与门分类清单（UMD：`TavoQualityGates`） |
| `src/renderer/novelist-repair-patch.js` | 纯函数：定点修复 parse/validate/coverage/apply（UMD：`TavoRepairPatch`） |
| `src/renderer/novelist-batch.js` | 纯函数：源锚点、批量计划、七项状态门、下一动作决策（UMD：`TavoBatch`） |
| `src/renderer/novelist-governor.js` | 纯函数：输出治理学习曲线（UMD：`TavoGovernor`） |
| `dev.js` | 开发启动器 |

**脚本加载顺序**（`index.html` 末尾，勿乱序）：

`ui.js` → `local-qwen.js` → `app.js` → `novelist-context-planner.js` → `novelist-note-engine.js` → `novelist-project-state.js` → `novelist-digest.js` → `novelist-story-memory.js` → `novelist-canon.js` → `novelist-style-analytics.js` → `novelist-elastic-budget.js` → `novelist-batch.js` → `novelist-governor.js` → `novelist-quality-gates.js` → `novelist-repair-patch.js` → `workspace.js` → `novelist.js`

纯小说模块用 UMD：渲染进程挂 `root.Tavo*`，Node 测走 `module.exports`。`novelist.js` / `app.js` 主要挂 `window`。

### 关键设计模式

**全局函数 + data-action**：`app.js` / `novelist.js` 把动作挂到 `window`（小说家前缀 `nv_`）；`ui.js` 的 actionMap 按 `data-action` 路由。改 UI 行为时同步改接线与 `window.*` 暴露。

**状态**：
- `app.js`：`state.data`（CCv3）、`state.ui`；`data-field` 经 `ALLOWED_FIELDS` 白名单双向绑定
- `novelist.js`：独立 `nv` 对象；项目导出 `spec: 'tavo-novelist-v1'`，当前 `version: '1.2'`（schema 3）

**自动保存**：角色卡草稿 2 秒防抖写 `tavo-draft`；小说项目写 `tavo-novelist-project`。

**LLM 常用配置与本次会话覆盖**（`callLLM` / 流式路径在 `app.js`）：
- 默认 `openai_compat`：渲染进程 `fetch` OpenAI 兼容 API
- `grok_cli`：经 `window.tavoGrok` → 主进程 spawn 官方 CLI；OAuth Token 只在 CLI 侧，应用不读不存；子进程环境剥离 `XAI_API_KEY` 等密钥。说明见 `docs/GROK_CLI.md`
- `qwen_local`：用户按需下载并显式启用，仅覆盖本次会话，不修改常用模型，也不自动回落到远端。

**小说家上下文**（所有写作与预览统一入口）：
- `nvBuildSharedContextPrefix()` — 每 run 一次：base + summary + recent + notes + 连续性块（storyMemory/canonFacts/styleProfile，无 currentTask）
- `nvBuildContextEnvelope({ sharedPrefix, systemOverride, ... })` — 挂当前任务、按阶段 hard-trim
- 配置：自动/手工模型窗口、200K/512K/1M 快速预设、高级 Token 预算、弹性预算分配；未知模型不静默套大窗口，但用户显式选预设可用
- 笔记模式：`none` / `style`（仿写，只注入画像）/ `retrieval`（资料库，校验模型选段，失败回落本地预筛）
- 检索 cache key 经 `normalizeRetrievalCacheQuery` 去脚手架，跨流水线阶段复用

**连续性框架**（内化自 tavo-mini，见 `docs/superpowers/specs/2026-12-11-novel-continuity-framework-design.md`）：
- 模型只出「观察 / 事实 / 补丁」，确定性判定（字数、偏移回读、覆盖闭环、状态门、预算）全在客户端
- 记忆分层：Canon 设定事实 → StoryMemory 角色/关系/主线 → 滑窗 + 章节摘要
- 流水线终稿过本地质量门（坍缩/截断/协议泄漏/重复退化 = 硬拦；篇幅与 QA = advisory），严重问题走定点修复闭环（未覆盖不进终稿）
- 大纲流水线采纳或批量定稿持久化后运行 outbox，手动定稿只排队，导入不自动调用模型：状态提取 / 设定提取 / 记忆检查点；五维门缺维度定向补扫 ≤2 轮
- 批量：源锚点 fail-closed，逐章七项状态门，任一不过则下一章 LLM 调用数为 0
- 治理：stage×model×contract 独立的 wire 上限学习曲线，样本不足时不改产出

**小说家流水线**（质量红线，勿砍阶段）：完整模式 = 初稿 → 审阅 ∥ 核查 → 终审；核查失败可重试。性能优化是 sharedPrefix 复用 + stage2 预热并行，不是跳过阶段。大纲驱动与自由续写两条路径都要回归。

**导入导出**：
- 角色卡 JSON / PNG（`ccv3` + `chara` tEXt；`parsePngChunks` 有边界检查）/ `.charx`
- 世界书：`lorebook_v3`、SillyTavern `world_info`
- 小说项目：`.tavo-novel.json`；另有 MD/TXT 导出

### localStorage 键名

| 键名 | 用途 |
|------|------|
| `tavo-draft` | 角色卡草稿 |
| `tavo-novelist-project` | 小说家项目（含笔记/上下文/摘要） |
| `tavo-llm-config` | LLM Provider 与 API 配置 |
| `tavo-novelist-typography` | 小说家阅读排版（代码内 `NV_TYPOGRAPHY_KEY`） |

### Grok 主进程边界

- IPC 通道白名单在 `src/main/grok/index.js` 与 preload 对齐；不要扩大 bridge 面
- 可信 cwd 为 `app.getPath('userData')`，不接受用户 prompt 路径
- 禁止 `--always-approve` / `--yolo` / system-prompt-override
- 诊断与配置不得写入 OAuth Token 或小说正文默认内容

### 安全注意事项

2026-05 全量审计后必须保持：

- **XSS**：动态 HTML 经 `esc()`；禁止未转义用户输入进 `innerHTML`；事件只用 `data-action` 委托，不用 inline `onclick`
- **PNG**：保持 `parsePngChunks` 边界校验
- **data-field**：新增可绑定字段必须改 `ALLOWED_FIELDS`
- **API Key**：OpenAI 兼容 Key 仍明文存 localStorage（UI 需保持诚实提示）；Grok 走 CLI OAuth，不走 safeStorage 存 Token

### 版本号同步

硬编码三处，升版必须全改：
1. `package.json` → `version`
2. `index.html` → `<title>`
3. `src/main/main.js` → `BrowserWindow` `title`

### 设计文档与工作约定

- 规格/计划在 `docs/superpowers/`（章节摘要、prompt enrichment、笔记/上下文移植、流水线 session cache、Grok 规格）
- Grok 使用说明：`docs/GROK_CLI.md`
- 改项目持久化时：保留 `spec: 'tavo-novelist-v1'`，迁移到 `version: '1.2'`；旧 `resourceBudgets`（字符预算）可读，勿静默当成新 Token 预算
- 仓库可能含用户本地编辑与 release 产物；勿回滚无关变更
- 保持静态 Electron 结构，除非任务明确要求更大架构变更
)
