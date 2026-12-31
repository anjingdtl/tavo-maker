# SPEC.md

## 将 `tavo-mini` 笔记模块“仿写 / 资料库”及简化上下文预设移植到 `tavo-maker`

- **目标仓库**：`anjingdtl/tavo-maker`
- **参考仓库**：`anjingdtl/tavo-mini`
- **规格版本**：2.0
- **规格状态**：可直接交给开发 Agent 执行
- **编制日期**：2026-07-17
- **目标仓库基线**：`tavo-maker/master`
- **审阅时目标仓库 HEAD**：`6b81545ca39b8714a2c59393cbbbb5dc9ac70512`
- **审阅时移动端参考 HEAD**：`62327c6f133497168d787fa0a7b5498db9aa73d9`
- **移动端核心参考提交**：
  - `11a8e9cef300d1129d3267dbe442fd47080817ec`：首次引入笔记双模式
  - `fa4566ca5f3e41efa6495bfdecce9e5ca18ad2bf`：修复模式持久化与风格画像鲁棒注入
  - `b2ef01594f2bc056fda60363120ca7fd47e1f47c`：补强空值、部分更新、用户流程与 trace
- **目标读者**：能够读取仓库、修改代码、运行测试并提交变更的开发 Agent

---

# 0. 本规格的实施结论

本规格已经按当前公开的 `tavo-maker` 真实代码重新编制，不再使用“待确认技术栈”或数据库型应用的假设。

当前 `tavo-maker` 是：

- Electron 35 桌面应用；
- 原生 HTML、CSS、JavaScript；
- 无 TypeScript；
- 无打包器和前端构建步骤；
- 小说模块状态集中在 `src/renderer/novelist.js` 的 `nv` 对象；
- 小说项目自动保存在 `localStorage["tavo-novelist-project"]`；
- 项目文件导出为 `.tavo-novel.json`；
- LLM 配置保存在 `localStorage["tavo-llm-config"]`；
- 公共小说上下文入口为 `nvBuildContext()`；
- UI 行为通过 `src/renderer/ui.js` 的 `data-action` 委托；
- 测试使用 Node 内置 `node:test`。

因此，本功能应采用：

1. **项目 JSON 状态迁移**，而不是 SQL 数据库迁移；
2. **纯 JavaScript 服务模块 + `novelist.js` 集成**；
3. **`nvBuildContextEnvelope()` 单一上下文入口**；
4. **`localStorage` 和 `.tavo-novel.json` 同步持久化**；
5. **Node 内置测试，无额外测试框架依赖**。

---

# 1. 目标

将移动端已经成熟的笔记双模式能力移植到 PC 端，并降低新人使用“上下文配置”的门槛。

最终用户应能：

1. 在笔记模块选择：
   - 兼容模式；
   - 仿写模式；
   - 资料库模式。
2. 在仿写模式中：
   - 选择参考笔记；
   - 自动生成风格画像；
   - 调整五个风格维度的强弱；
   - 查看联合画像；
   - 在写作时只注入画像，不重复注入全文。
3. 在资料库模式中：
   - 选择参与检索的笔记；
   - 配置 Top K；
   - 配置片段长度；
   - 根据章节标题、概要、前文和用户指令检索相关资料；
   - LLM 检索失败时自动回退本地关键词匹配。
4. 在上下文配置中直接使用：
   - 自动匹配；
   - 200K 快速预设；
   - 512K 快速预设；
   - 1M 快速预设；
   - 高级自定义。
5. 当切换接入模型时，系统能够根据模型最大上下文自动选择不超过其能力的预设。
6. 在“预览本次上下文”中看到：
   - 预计输入 Token；
   - 模型最大上下文；
   - 输出预留；
   - 各部分预算和实际占用；
   - 笔记命中来源；
   - 是否发生裁剪或回退。

---

# 2. 非目标

本次不实现：

- 向量数据库；
- Embedding 服务；
- 云端 RAG；
- 多用户协作；
- 云同步；
- OCR；
- PDF、Word、Excel 解析；
- 全文重写引擎；
- 新的账号体系；
- 对 `tavo-mini` React Native UI 的逐像素复制；
- 大规模重构 Electron 主进程；
- 将项目全面迁移到 TypeScript；
- 引入 React、Vue、Webpack、Vite 等框架。

---

# 3. 目标仓库实际架构

## 3.1 核心文件

| 职责 | 当前实际文件 | 本次修改 |
|---|---|---|
| Electron 入口 | `src/main/main.js` | 通常不修改 |
| 页面结构 | `index.html` | 增加笔记模式 UI、上下文快速预设、模型最大上下文字段 |
| 角色卡与 LLM 配置 | `src/renderer/app.js` | 扩展 LLM 上下文能力配置、统一 Token 估算导出 |
| 小说模块状态与业务 | `src/renderer/novelist.js` | 集成配置迁移、上下文编排、笔记双模式 |
| UI 事件委托 | `src/renderer/ui.js` | 增加新的 `data-action` 路由 |
| 样式 | `src/renderer/styles.css` | 增加预设卡片、模式面板、画像和 trace 样式 |
| 纯上下文规划器 | `src/renderer/novelist-context-planner.js` | **新增** |
| 纯笔记引擎 | `src/renderer/novelist-note-engine.js` | **新增** |
| 单元测试 | `tests/unit/*.test.js` | 增加 planner、note engine、migration 测试 |
| UI 静态检查 | `scripts/verify-ui.js` | 增加元素 ID、action 和 script 顺序检查 |

## 3.2 当前上下文链路

当前小说生成主要链路：

```text
用户操作
  ↓
nvContinue / nvPolish / nvRewrite / nvFreeformContinue / Pipeline
  ↓
nvBuildContext()
  ↓
nvAppendContinuityMessages()
  ↓
callLLMStream() / nvCallLLM()
  ↓
OpenAI 兼容 API 或 Grok CLI
```

当前 `nvBuildContext()` 已经负责：

- 预设；
- 长记忆；
- 世界书关键词匹配；
- 角色；
- 原始笔记全文注入。

本次必须在这一公共层完成模式分发，不能在不同 Provider 中分别实现。

## 3.3 当前持久化链路

```text
defaultState()
  ↓
nv
  ├─ 自动保存 → localStorage["tavo-novelist-project"]
  └─ 项目导出 → .tavo-novel.json
```

项目加载时通过 `defaultState()` 和保存数据进行浅层合并。

本次新增字段必须同时处理：

- 新项目默认值；
- localStorage 老项目；
- `.tavo-novel.json` 老项目；
- 新版本项目再次导入；
- 缺失字段；
- `null`；
- 非法结构；
- 已删除笔记对应的过期 ID。

---

# 4. 强制实施原则

1. 不得添加 SQL 数据库。
2. 不得把笔记画像保存在全局 LLM 配置中。
3. 笔记模式、画像和上下文设置必须属于小说项目。
4. LLM 最大上下文能力属于 LLM 配置。
5. 模型切换后，仅在项目处于“自动管理”时重新应用预设。
6. 用户进入高级设置并修改任一预算后，项目自动切换为 `custom`，不得被后续自动检测静默覆盖。
7. 所有正文 Provider 必须使用同一份上下文 envelope。
8. 仿写模式不得同时注入原始笔记全文。
9. 资料库模式不得注入所有笔记全文。
10. 单篇笔记错误不得阻止人物、世界书或正文生成。
11. 检索 LLM 错误必须自动降级本地检索。
12. 最终消息发送前必须有全局 Token 上限保护。
13. 不得在页面初始化代码中写入测试模式或覆盖用户配置。
14. 动态 HTML 必须使用现有 `esc()`。
15. 新按钮必须使用 `data-action`，不得新增内联 `onclick`。
16. 不得在日志中记录 API Key 或完整笔记正文。

---

# 5. 新增纯 JavaScript 模块

为避免继续扩大 `novelist.js`，同时便于使用 Node 内置测试，本次新增两个 UMD 风格纯模块。

## 5.1 `novelist-context-planner.js`

必须同时支持浏览器和 Node：

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoContextPlanner = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  return {
    CONTEXT_PRESETS,
    normalizeContextWindowTokens,
    resolveQuickPreset,
    buildContextPlan,
    clipTextToTokenBudget,
    trimMessagesToContextLimit,
    validateContextPlan
  };
});
```

禁止访问：

- DOM；
- `localStorage`；
- Electron API；
- `nv`；
- `window.callLLM`。

## 5.2 `novelist-note-engine.js`

同样采用 UMD：

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoNoteEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  return {
    DEFAULT_NOTE_CONFIG,
    DEFAULT_STYLE_WEIGHTS,
    normalizeNoteConfig,
    normalizeStyleProfileMap,
    computeNoteSourceHash,
    parseStyleProfile,
    mergeStyleProfiles,
    tokenizeRetrievalQuery,
    prefilterNoteFragments,
    validateRetrievedFragments,
    buildStyleContextText,
    buildRetrievalContextText
  };
});
```

LLM 调用、项目状态和 UI 仍由 `novelist.js` 管理。

## 5.3 Script 顺序

`index.html` 底部必须改为：

```html
<script src="src/renderer/ui.js"></script>
<script src="src/renderer/app.js"></script>
<script src="src/renderer/novelist-context-planner.js"></script>
<script src="src/renderer/novelist-note-engine.js"></script>
<script src="src/renderer/novelist.js"></script>
```

`verify-ui.js` 必须检查两个新脚本存在且位于 `novelist.js` 前。

---

# 6. 项目数据模型

## 6.1 项目版本

保留：

```js
spec: 'tavo-novelist-v1'
```

项目文件版本从：

```js
version: '1.0'
```

升级为：

```js
version: '1.1'
```

不要更改 `spec`，避免现有导入校验把新文件判定为非法。

## 6.2 `defaultState()` 新增字段

```js
function defaultState() {
  return {
    meta: {
      projectName: '',
      author: '',
      createdAt: null,
      updatedAt: null,
      mode: 'outline',
      projectSchemaVersion: 2
    },

    // 原有字段保持
    resources: { /* ... */ },
    outline: { /* ... */ },
    summaryConfig: { /* ... */ },
    longMemoryConfig: { /* ... */ },
    freeform: { /* ... */ },
    pipelineConfig: { /* ... */ },
    usage: { /* ... */ },
    ui: { /* ... */ },

    noteConfig: {
      mode: 'none',
      styleWeights: {
        sentence_structure: 2,
        tone_emotion: 2,
        vocabulary: 1,
        character_voice: 2,
        narrative_rhythm: 2
      },
      retrievalTopK: 5,
      retrievalFragmentChars: 1000,
      enabledNoteIds: [],
      updatedAt: null
    },

    noteStyleProfiles: {},

    contextConfig: {
      configMode: 'simple',
      quickPreset: 'auto',
      resolvedPreset: null,
      resolvedModelContextTokens: null,
      resolutionSource: 'unknown',
      autoManaged: true,

      strategy: 'sliding',
      slidingWindowSize: 50000,
      customRangeStart: 0,
      customRangeEnd: -1,
      includeResources: true,

      // 新内部 Token 预算
      tokenBudgets: null,

      // 保留用于读取旧项目
      resourceBudgets: {
        characters: 50000,
        worldBooks: 50000,
        notes: 30000,
        preset: 10000
      }
    }
  };
}
```

## 6.3 `noteStyleProfiles`

使用对象 Map，key 为 note ID：

```js
noteStyleProfiles: {
  "note-id": {
    noteId: "note-id",
    profileText: "……",
    profileJson: {
      sentence_structure: "……",
      tone_emotion: "……",
      vocabulary: "……",
      character_voice: "……",
      narrative_rhythm: "……"
    },
    analyzedAt: 1784300000000,
    sourceHash: "ab12cd34_1200"
  }
}
```

原因：

- 当前项目为单 JSON 状态；
- note ID 已是字符串；
- 查找和覆盖简单；
- 自动随项目文件导出；
- 无需新增数据库。

## 6.4 `enabledNoteIds = []` 的语义

必须统一定义为：

> 使用当前项目中所有 `nvIsResourceEnabled(note) === true` 的笔记。

空数组绝不能表示“不使用任何笔记”。

需要“不使用笔记”时，应选择：

```js
noteConfig.mode = 'none'
```

## 6.5 删除笔记

现有 `nvDeleteResource('notes', id)` 或等价删除逻辑必须同步：

```js
delete nv.noteStyleProfiles[id];
nv.noteConfig.enabledNoteIds =
  nv.noteConfig.enabledNoteIds.filter(noteId => noteId !== id);
nvClearNoteRetrievalCache();
```

## 6.6 修改笔记

修改笔记标题或正文后：

- 保留旧画像对象也可以；
- 下次读取时必须通过 `sourceHash` 判断失效；
- 清理当前项目检索缓存；
- 更新 `noteConfig.updatedAt`。

---

# 7. 项目迁移

## 7.1 统一归一化函数

在 `novelist.js` 增加：

```js
function nvNormalizeProjectState(raw) {
  const def = defaultState();

  const next = {
    meta: { ...def.meta, ...(raw?.meta || {}) },
    resources: { ...def.resources, ...(raw?.resources || {}) },
    outline: { ...def.outline, ...(raw?.outline || {}) },
    summaryConfig: { ...def.summaryConfig, ...(raw?.summaryConfig || {}) },
    longMemoryConfig: { ...def.longMemoryConfig, ...(raw?.longMemoryConfig || {}) },
    freeform: { ...def.freeform, ...(raw?.freeform || {}) },
    contextConfig: {
      ...def.contextConfig,
      ...(raw?.contextConfig || {})
    },
    pipelineConfig: { ...def.pipelineConfig, ...(raw?.pipelineConfig || {}) },
    usage: { ...def.usage, ...(raw?.usage || {}) },
    ui: { ...def.ui, ...(raw?.ui || {}) },
    noteConfig: TavoNoteEngine.normalizeNoteConfig(raw?.noteConfig),
    noteStyleProfiles:
      TavoNoteEngine.normalizeStyleProfileMap(raw?.noteStyleProfiles)
  };

  return nvRepairProjectState(next);
}
```

`nvLoadFromStorage()` 和 `nv_handleProjectLoad()` 必须调用同一个归一化函数，禁止继续维护两套不同迁移逻辑。

## 7.2 旧项目迁移规则

旧项目没有 `noteConfig`：

```js
mode = 'none'
enabledNoteIds = []
```

旧项目没有 `noteStyleProfiles`：

```js
noteStyleProfiles = {}
```

旧项目只有字符预算：

- 保留原字段；
- 标记 `contextConfig.configMode = 'advanced'`；
- 标记 `quickPreset = 'custom'`；
- 不自动覆盖原有数值；
- 第一次打开上下文配置时显示：
  - “该项目使用旧版自定义配置”；
  - “可点击自动匹配转换为新版预设”。

## 7.3 空值防御

必须处理：

- `noteConfig = null`
- `styleWeights = null`
- `enabledNoteIds = null`
- `noteStyleProfiles = null`
- `contextConfig.tokenBudgets = null`
- 数值为字符串
- 非法模式值
- 不存在的 note ID
- 重复 note ID
- `NaN`
- 负数
- 超出范围的 Top K 或片段长度

## 7.4 导出

`nvSaveProject()` 导出的 JSON 必须包含：

- `noteConfig`
- `noteStyleProfiles`
- 新版 `contextConfig`
- `meta.projectSchemaVersion`

画像可以随项目导出，避免用户在另一台 PC 上重新分析全部笔记。

---

# 8. LLM 最大上下文配置

## 8.1 当前问题

当前 `tavo-llm-config` 只保存：

- Provider；
- URL；
- API Key；
- model；
- Grok CLI 参数。

它没有模型最大上下文字段，因此无法可靠自动规划上下文。

OpenAI 兼容接口也没有统一规定一定返回上下文长度，因此自动识别必须是“尽力检测 + 明确来源 + 可手工修正”，不能假装所有 Provider 都能自动发现。

## 8.2 LLM 配置新增字段

`getDefaultLLMConfig()` 增加：

```js
{
  provider: 'openai_compat',
  url: '',
  apiKey: '',
  model: '',

  contextWindow: {
    mode: 'auto',          // auto | manual
    manualTokens: null,
    detectedTokens: null,
    detectionSource: 'unknown',
    detectedModel: null,
    detectedAt: null
  },

  grok: {
    // 原有字段
  }
}
```

## 8.3 AI 设置 UI

在 `index.html` 的 AI 设置 Modal 中，OpenAI 和 Grok 公共区域增加：

```text
模型最大上下文
[ 自动识别 ] [ 手工填写 ]

自动识别结果：512K
识别来源：Provider 元数据 / 内置模型表 / 手工确认
```

手工输入：

```html
<input
  type="number"
  id="llmContextWindowTokens"
  min="16000"
  max="4000000"
  step="1000"
>
```

增加按钮：

```html
<button data-action="detectModelContextWindow">
  重新识别
</button>
```

`ui.js` 增加 action：

```js
detectModelContextWindow:
  () => window.detectModelContextWindow?.()
```

## 8.4 自动识别顺序

```text
1. 用户手工值
2. Provider 模型元数据
3. 内置模型上下文映射
4. 无法识别
```

### Provider 元数据

可以尝试调用：

```text
GET /v1/models/{model}
```

或已知 Provider 的模型列表接口。

允许识别字段：

```text
context_length
context_window
max_context_length
max_model_len
input_token_limit
```

要求：

- 请求失败不得影响正常 LLM 连接；
- 不发送聊天内容；
- 不覆盖手工值；
- 不把错误弹成阻断式异常；
- 只记录简短诊断。

### 内置模型映射

允许新增保守的本地映射，但必须：

- 独立为常量；
- 易于更新；
- 按精确模型 ID 或明确模式匹配；
- 不使用过于宽泛的字符串；
- 不确定时返回 unknown；
- 不得因为模型名包含 “gpt” 就猜 1M。

## 8.5 无法识别

若自动模式无法识别：

- 不静默套用 200K；
- 保留当前项目设置；
- 显示“未识别模型最大上下文”；
- 引导用户选择 200K、512K、1M 或填写自定义值。

## 8.6 模型变化

当以下任一字段变化时，检测结果失效：

- Provider；
- URL；
- model；
- Grok model。

若小说项目：

```js
contextConfig.autoManaged === true
```

则下一次打开上下文配置或开始生成前重新解析并应用匹配预设。

若：

```js
autoManaged === false
```

只显示提示，不覆盖高级配置。

---

# 9. 简化上下文预设

## 9.1 UI 模式

上下文配置 Modal 顶部改为：

```text
配置方式
● 简化预设
○ 高级设置
```

默认新项目：

```js
configMode = 'simple'
quickPreset = 'auto'
autoManaged = true
```

## 9.2 快速预设

显示四张卡片：

### 自动匹配（推荐）

```text
根据当前 LLM 最大上下文自动选择
当前识别：512K
已应用：512K 超长上下文
```

### 200K 标准长上下文

适用于最大上下文至少 200,000 Token 的模型。

### 512K 超长上下文

适用于最大上下文至少 512,000 Token 的模型。

### 1M 百万上下文

适用于最大上下文至少 1,000,000 Token 的模型。

另提供：

```text
高级自定义
```

## 9.3 自动选择规则

```js
function resolveQuickPreset(maxContextTokens) {
  if (maxContextTokens >= 1_000_000) return '1m';
  if (maxContextTokens >= 512_000) return '512k';
  if (maxContextTokens >= 200_000) return '200k';
  if (maxContextTokens >= 16_000) return 'custom-safe';
  return null;
}
```

规则：

- 只能选择不超过模型容量的预设；
- 800K 模型选择 512K；
- 300K 模型选择 200K；
- 128K 模型生成 128K 安全自定义计划；
- 未识别时不自动更改；
- 用户手工点选大于已知模型能力的预设时显示确认警告；
- 即使用户确认，最终发送前的硬限制仍以模型最大上下文为准。

## 9.4 全局安全系数

预设按模型最大上下文的 88% 规划输入：

```js
plannedInputTokens = floor(maxContextTokens * 0.88)
```

其余 12% 用于：

- 模型输出；
- 消息结构开销；
- tokenizer 偏差；
- Provider 隐藏开销；
- 临时写作指令；
- pipeline 阶段附加文本。

每次调用仍必须动态检查：

```js
hardInputLimit =
  modelContextTokens
  - requestedMaxOutputTokens
  - structuralReserveTokens;
```

其中：

```js
structuralReserveTokens =
  max(4096, floor(modelContextTokens * 0.03));
```

最终输入限制：

```js
effectiveInputLimit =
  min(plannedInputTokens, hardInputLimit);
```

## 9.5 预算比例

快速预设的输入预算按以下比例分配：

| 部分 | 比例 |
|---|---:|
| 最近前文 | 50% |
| 故事进展概况 | 10% |
| 长记忆检索 | 8% |
| 角色设定 | 9% |
| 世界书 | 11% |
| 笔记 | 9% |
| 预设与系统提示 | 3% |
| **合计** | **100%** |

## 9.6 三组预设数值

以下数值均为 Token，不是字符。

### 200K

```js
{
  id: '200k',
  modelContextTokens: 200000,
  plannedInputTokens: 176000,
  budgets: {
    recentText: 88000,
    summary: 17600,
    longMemory: 14080,
    characters: 15840,
    worldBooks: 19360,
    notes: 15840,
    preset: 5280
  },
  defaults: {
    strategy: 'sliding',
    memoryTopK: 10,
    noteRetrievalTopK: 5,
    noteFragmentChars: 1000
  }
}
```

### 512K

```js
{
  id: '512k',
  modelContextTokens: 512000,
  plannedInputTokens: 450560,
  budgets: {
    recentText: 225280,
    summary: 45056,
    longMemory: 36045,
    characters: 40550,
    worldBooks: 49562,
    notes: 40550,
    preset: 13517
  },
  defaults: {
    strategy: 'sliding',
    memoryTopK: 15,
    noteRetrievalTopK: 8,
    noteFragmentChars: 2000
  }
}
```

### 1M

```js
{
  id: '1m',
  modelContextTokens: 1000000,
  plannedInputTokens: 880000,
  budgets: {
    recentText: 440000,
    summary: 88000,
    longMemory: 70400,
    characters: 79200,
    worldBooks: 96800,
    notes: 79200,
    preset: 26400
  },
  defaults: {
    strategy: 'sliding',
    memoryTopK: 20,
    noteRetrievalTopK: 10,
    noteFragmentChars: 4000
  }
}
```

因整数取整产生的 1～2 Token 差异由 `buildContextPlan()` 归入 `recentText`。

## 9.7 低于 200K 的模型

例如检测到 128K：

```js
buildContextPlan({
  maxContextTokens: 128000,
  preset: 'custom-safe'
})
```

继续使用 88% 输入规划和同一分配比例，不显示为 200K。

## 9.8 高级设置

高级设置显示：

- 模型最大上下文；
- 当前规划输入上限；
- 输出预留；
- 上下文策略；
- 最近前文预算；
- 故事概况预算；
- 长记忆预算；
- 角色预算；
- 世界书预算；
- 笔记预算；
- 预设预算；
- 自定义章节范围；
- 是否包含资料；
- 长记忆 Top K；
- pipeline 各阶段输出 Token。

任意手工修改后：

```js
configMode = 'advanced'
quickPreset = 'custom'
autoManaged = false
```

提供按钮：

```text
恢复自动匹配
```

## 9.9 旧字符配置

当前 UI 使用“字符数”。

新版内部预算必须使用 Token。

旧字段：

```js
resourceBudgets
slidingWindowSize
summaryBudget
```

不应直接当作 Token。

迁移策略：

1. 旧项目继续以高级兼容模式读取原数值；
2. 在旧模式下保留原字符裁剪结果；
3. 用户点击任意快速预设后，切换到新版 Token 规划；
4. 不在项目加载时强制转换，避免改变旧项目输出；
5. 新项目直接使用 Token 规划。

---

# 10. Token 估算和全局裁剪

## 10.1 统一估算

当前存在两套估算：

- `app.js` 的 `estimateTokens()`；
- `novelist.js` 的 `nvEstimateTokens()`。

本次必须统一。

在 `app.js` 暴露：

```js
window.estimateTokens = estimateTokens;
```

在 `novelist.js`：

```js
function nvEstimateTokens(text) {
  return window.estimateTokens
    ? window.estimateTokens(text)
    : Math.max(1, Math.ceil(String(text || '').length / 2));
}
```

不得继续使用 `/ 2.5` 与另一算法并存。

## 10.2 Token 裁剪

`novelist-context-planner.js` 提供：

```js
clipTextToTokenBudget(text, maxTokens, estimateTokens)
```

建议实现：

- 空文本直接返回空；
- 未超限直接返回原文；
- 使用二分查找字符边界；
- 添加裁剪说明时，把说明本身计算在预算内；
- 尽量在换行或句号处截断；
- 返回：

```js
{
  text,
  estimatedTokens,
  clipped,
  originalEstimatedTokens
}
```

## 10.3 消息硬限制

所有调用前执行：

```js
trimMessagesToContextLimit({
  messages,
  maxContextTokens,
  maxOutputTokens,
  estimateTokens,
  priorities
})
```

裁剪优先级从先保留到先裁剪：

1. 当前用户任务；
2. 当前章节概要；
3. 当前章节尾部；
4. 系统提示；
5. 命中的世界书；
6. 命中的资料库片段；
7. 角色设定；
8. 长记忆；
9. 故事概况；
10. 更早前文。

不得简单从最后一个 message 开始粗暴截断。

---

# 11. 笔记模式数据模型

## 11.1 枚举

```js
const NOTE_MODES = new Set([
  'none',
  'style',
  'retrieval'
]);
```

## 11.2 配置

```js
const DEFAULT_NOTE_CONFIG = {
  mode: 'none',
  styleWeights: {
    sentence_structure: 2,
    tone_emotion: 2,
    vocabulary: 1,
    character_voice: 2,
    narrative_rhythm: 2
  },
  retrievalTopK: 5,
  retrievalFragmentChars: 1000,
  enabledNoteIds: [],
  updatedAt: null
};
```

## 11.3 范围过滤

候选笔记：

```js
function nvGetCandidateNotes() {
  const enabled = nv.resources.notes
    .filter(note => nvIsResourceEnabled(note));

  const selected = nv.noteConfig.enabledNoteIds;

  if (!selected.length) return enabled;

  const selectedSet = new Set(selected);
  return enabled.filter(note => selectedSet.has(note.id));
}
```

必须同时尊重：

- 笔记自身 enabled；
- 所属 collection enabled；
- `enabledNoteIds`；
- 笔记是否仍存在。

---

# 12. 仿写模式

## 12.1 功能定义

仿写模式：

1. 对候选笔记提取风格画像；
2. 缓存到 `noteStyleProfiles`；
3. 根据 source hash 判断缓存有效性；
4. 按五个维度合并多篇画像；
5. 根据权重生成联合风格指令；
6. 只注入联合画像。

不得在仿写模式继续执行当前 `nvBuildContext()` 的原始笔记全文注入。

## 12.2 五个维度

| key | UI |
|---|---|
| `sentence_structure` | 句式结构 |
| `tone_emotion` | 语气与情感 |
| `vocabulary` | 常用词汇搭配 |
| `character_voice` | 角色设定 |
| `narrative_rhythm` | 叙事节奏 |

## 12.3 权重

| 值 | UI | Prompt 语义 |
|---:|---|---|
| 0 | 关 | 不注入 |
| 1 | 弱 | 适当参考 |
| 2 | 中 | 遵循 |
| 3 | 强 | 严格遵循 |

## 12.4 分析 Prompt

```text
你是文学风格分析专家。分析以下文本的写作风格，从五个维度提取特征：句式结构、语气与情感倾向、常用词汇与搭配、角色设定（叙述视角/口吻/身份）、叙事节奏。每个维度给出具体、可操作的描述，便于另一作者据此仿写。

只返回 JSON，格式如下：
{"sentence_structure":"...","tone_emotion":"...","vocabulary":"...","character_voice":"...","narrative_rhythm":"..."}
```

调用：

```js
await nvCallLLM(messages, 2000, '风格分析');
```

参数：

- temperature 需要允许覆盖为 `0.4`；
- 如果现有 `nvCallLLM` 不能传 temperature，扩展 options；
- 空正文不调用 LLM；
- 单篇输入最多 50,000 字符，并受 Token 上限保护；
- 非法 JSON 不写缓存；
- 支持 Markdown JSON code fence。

## 12.5 hash

```js
computeNoteSourceHash(content)
```

要求：

- 同内容稳定；
- 内容变化后不同；
- 非加密用途；
- 可以沿用移动端简单 hash；
- hash 包含长度，降低碰撞影响。

## 12.6 缓存读取

```js
async function nvGetOrAnalyzeNoteStyle(note) {
  const cached = nv.noteStyleProfiles[note.id];
  const currentHash = computeNoteSourceHash(note.content || '');

  if (
    cached &&
    cached.sourceHash === currentHash &&
    cached.profileText
  ) {
    return cached;
  }

  return nvAnalyzeNoteStyle(note);
}
```

## 12.7 批量分析

必须使用：

```js
Promise.allSettled()
```

不得使用会因一篇失败导致全部失败的 `Promise.all()`。

## 12.8 聚合

输出示例：

```text
以下是本次写作必须遵循的风格画像，请按照各维度权重进行仿写：

【句式结构】（严格遵循）短句推进 / 长短句交替
【语气与情感】（遵循）克制、冷峻
【角色设定】（适当参考）第三人称限知视角
【叙事节奏】（遵循）冲突前慢铺垫，冲突后快速推进
```

若权重全部为 0：

- 返回空上下文；
- trace 说明；
- 不回退笔记全文。

若所有画像失败：

- 返回空上下文；
- trace 说明；
- 不阻塞正文生成；
- 不回退笔记全文。

## 12.9 trace

```js
{
  kind: 'note',
  mode: 'style',
  sourceId: null,
  title: '风格画像（仿写）',
  reason: '仿写模式：2/3 篇笔记联合风格（1 篇失败）',
  estimatedTokens: 500,
  included: true,
  clipped: false,
  preview: '……'
}
```

---

# 13. 资料库模式

## 13.1 查询对象

```js
{
  chapterTitle: '',
  chapterSynopsis: '',
  previousEnding: '',
  userPrompt: ''
}
```

来源：

- 当前章节标题；
- 当前章节概要；
- 最近前文结尾 500 字；
- 当前用户真实写作指令。

## 13.2 当前生成入口透传

以下入口必须传递 userPrompt：

- `nvContinue`
- `nvPolish`
- `nvRewrite`
- `nvFreeformContinue`
- outline pipeline draft
- freeform pipeline draft
- review
- fact-check
- proofread

对 review/fact-check/proofread，可使用对应阶段任务描述作为 userPrompt。

## 13.3 本地分词

英文：

- 小写；
- 按空格和标点；
- 长度 >= 2。

中文：

- 对连续中文文本额外生成 2～6 字子串；
- 去重。

## 13.4 预筛

- 每篇笔记最多 3 个片段；
- 命中不区分英文大小写；
- 片段长度由 `retrievalFragmentChars` 控制；
- 合法范围 200～4000；
- UI 选项 500、1000、2000、4000；
- 先批量在内存处理已有 `nv.resources.notes`，无需数据库 round-trip。

## 13.5 LLM 精排

系统提示词：

```text
你是写作素材检索助手。根据当前章节的生成需求，从提供的笔记片段中选择最相关、最值得引用的片段。只返回 JSON，不要解释。
```

返回格式：

```json
{
  "selected": [
    {
      "noteId": "note-id",
      "noteTitle": "标题",
      "fragment": "原文片段",
      "relevance": "相关性说明"
    }
  ]
}
```

要求：

- 最多向 LLM 请求 10 条；
- 缓存完整 10 条；
- 最终按 Top K 截取；
- 温度 `0.3`；
- max output 2000；
- 不接受未知 note ID；
- 不接受不属于候选片段的虚构原文；
- 模型返回 fragment 应与候选原文校验；
- 校验失败时使用原候选片段替换。

## 13.6 回退

以下情况回退本地：

- 请求错误；
- 超时；
- 空响应；
- 非法 JSON；
- 结构非法；
- 所有模型结果被校验丢弃。

```js
{
  noteId,
  noteTitle,
  fragment: candidate.fragments[0],
  relevance: '关键词匹配回退'
}
```

## 13.7 LRU 缓存

在 `novelist.js` 模块内维护：

```js
const nvNoteRetrievalCache = new Map();
const NV_NOTE_RETRIEVAL_CACHE_MAX = 32;
```

缓存 key 包含：

- projectName 或稳定项目标识；
- note IDs；
- note source hashes；
- noteConfig.updatedAt；
- chapterTitle；
- chapterSynopsis；
- previousEnding；
- userPrompt；
- fragmentChars。

不得只用章节标题做 key。

## 13.8 失效

以下事件清理缓存：

- 修改笔记；
- 删除笔记；
- 导入笔记；
- 修改参与笔记；
- 修改 Top K；
- 修改片段长度；
- 修改模式；
- 切换/载入项目；
- collection 开关变化；
- note 自身开关变化。

## 13.9 注入格式

```text
以下是本次写作可参考的资料片段，请结合上下文合理引用：

[笔记「王都地理」] ……
[笔记「第三纪元年表」] ……
```

---

# 14. 上下文 Envelope

## 14.1 新入口

新增：

```js
async function nvBuildContextEnvelope(options = {}) {
  return {
    messages: [],
    trace: [],
    budget: {},
    estimatedInputTokens: 0,
    modelContextTokens: null,
    maxOutputTokens: options.maxOutputTokens || 4000,
    presetResolution: null
  };
}
```

参数：

```js
{
  userPrompt: '',
  scenario: 'continue',
  maxOutputTokens: 4000,
  includeContinuity: false
}
```

## 14.2 兼容包装

可暂时保留：

```js
async function nvBuildContext(options) {
  const envelope = await nvBuildContextEnvelope(options);
  return envelope.messages;
}
```

但所有现有调用必须改为 `await`。

当前 `nvBuildContext()` 是同步函数；接入风格分析和 LLM 检索后必须变为异步。

## 14.3 构建顺序

建议：

```text
1. 解析模型最大上下文
2. 解析快速预设或高级配置
3. 生成预算计划
4. 预设与系统提示
5. 长记忆
6. 世界书
7. 角色
8. 笔记模式分发
9. 故事进展概况
10. 最近前文
11. 当前任务
12. 全局硬限制裁剪
13. 生成 trace
```

## 14.4 笔记分发

```js
switch (nv.noteConfig.mode) {
  case 'style':
    noteResult = await nvBuildStyleNoteContext(...);
    break;

  case 'retrieval':
    noteResult = await nvBuildRetrievedNoteContext(...);
    break;

  case 'none':
  default:
    noteResult = nvBuildLegacyNoteContext(...);
    break;
}
```

## 14.5 `none` 的真实语义

当前 PC 端会把启用笔记全文注入 `【创作笔记】`。

因此 `none` 应命名为：

```text
兼容
```

帮助文本：

```text
沿用当前 PC 版行为：按预算加入已启用笔记正文。
```

不能把内部 `none` 误解释为完全不使用笔记。

## 14.6 世界书

当前 `nvMatchWorldInfoEntries()` 使用字符预算。

新版 preset 模式下：

- 仍保持 constant 优先；
- 再按 insertion_order；
- 使用 Token 预算；
- trace 记录触发关键词和是否 constant；
- 不改变 before_char / after_char 语义。

## 14.7 最近前文

`nvGetPreviousContent()` 需要支持：

```js
nvGetPreviousContent({
  maxTokens,
  strategy,
  customRangeStart,
  customRangeEnd
})
```

不再仅依赖字符长度。

## 14.8 Pipeline

Pipeline 每阶段为独立模型调用，不需要把四阶段输出预算相加后从上下文容量一次扣除。

每次分别计算：

```text
该阶段输入 + 该阶段 max output <= 模型最大上下文
```

proof 阶段会额外包含：

- 初稿；
- review；
- fact-check。

因此必须经过硬限制裁剪，不得沿用与 draft 完全相同的未经检查消息集合。

---

# 15. 笔记 UI

## 15.1 位置

当前笔记列表位于小说模块资源 Popup。

在 `notes` tab 顶部增加“笔记写作用途”面板，位于：

```text
合集控制
↓
笔记模式配置
↓
笔记列表
↓
导入/添加按钮
```

## 15.2 模式选择

```text
[ 兼容 ] [ 仿写 ] [ 资料库 ]
```

文案：

### 兼容

```text
按原有方式将已启用笔记加入上下文。
```

### 仿写

```text
提取参考笔记的写作风格，只注入联合风格画像。
```

### 资料库

```text
生成时从笔记中检索与当前任务相关的片段。
```

## 15.3 仿写配置

显示：

- 参与仿写：X/Y；
- 选择笔记；
- 句式结构：关/弱/中/强；
- 语气与情感；
- 常用词汇搭配；
- 角色设定；
- 叙事节奏；
- 重新分析风格；
- 查看联合画像；
- 分析进度；
- 成功/失败数量；
- 最近分析时间。

## 15.4 资料库配置

显示：

- 参与检索：X/Y；
- 选择笔记；
- Top K：3/5/8/10；
- 片段长度：500/1000/2000/4000；
- 提示：
  - “生成正文时自动从笔记中检索相关内容”；
  - “检索服务失败时自动使用本地关键词匹配”。

## 15.5 笔记选择器

支持：

- 全选；
- 恢复默认全部；
- 搜索标题；
- 显示 collection；
- 显示 enabled 状态；
- 显示已选数量；
- 不允许选择 collection 已禁用的笔记；
- disabled 笔记显示原因。

## 15.6 画像查看器

至少显示：

```text
联合画像
单篇画像
分析时间
缓存状态
source hash 是否有效
```

## 15.7 action

`ui.js` 增加：

```js
nv_setNoteMode
nv_openNotePicker
nv_closeNotePicker
nv_toggleNoteSelection
nv_selectAllNotes
nv_resetNoteSelection
nv_setStyleWeight
nv_reanalyzeNoteStyles
nv_openStyleProfile
nv_closeStyleProfile
nv_setRetrievalTopK
nv_setRetrievalFragmentChars
```

动态元素使用现有 data attributes：

```html
<button
  data-action="nv_setNoteMode"
  data-mode="style"
>
```

---

# 16. 上下文配置 UI

## 16.1 新版顶部

```text
上下文窗口配置

当前模型：xxx
模型最大上下文：512K
识别来源：Provider 元数据
预计本次输入：约 180K / 450K 可用
```

## 16.2 简化视图

只展示：

- 自动匹配；
- 200K；
- 512K；
- 1M；
- 包含资料开关；
- 自动摘要开关；
- pipeline 模式；
- 高级设置入口。

新人不需要首先看到：

- 角色预算；
- 世界书预算；
- 笔记预算；
- 预设预算；
- summary budget；
- sliding window 字符数；
- 自定义章节范围。

## 16.3 高级视图

展示全部预算和策略。

高级值单位统一为 Token。

## 16.4 预设卡状态

每张卡显示：

- 名称；
- 适用模型；
- 预计可用输入；
- 最近前文比例；
- 资料比例；
- 是否超过当前模型。

状态：

```text
推荐
可用
超过模型能力
当前
```

## 16.5 保存

保存时：

1. 校验所有预算；
2. 校验预算总和；
3. 校验模型最大上下文；
4. 校验 output reserve；
5. 保存；
6. 刷新上下文预览；
7. 显示保存成功。

若失败，不关闭 Modal。

---

# 17. 上下文预览升级

当前预览只显示 messages、summary、previous 的粗略 Token。

新版必须使用 envelope：

```js
const envelope = await nvBuildContextEnvelope({
  userPrompt: nvGetPreviewUserPrompt(),
  scenario: 'preview',
  maxOutputTokens: nvGetCurrentOutputBudget()
});
```

显示：

## 总览

```text
模型最大上下文：512,000
计划输入上限：450,560
本次预计输入：182,340
输出预留：8,000
结构与误差预留：15,360
状态：安全
```

## 分类

| 类型 | 预算 | 实际 | 状态 |
|---|---:|---:|---|
| 预设 | 13,517 | 3,200 | 正常 |
| 角色 | 40,550 | 12,340 | 正常 |
| 世界书 | 49,562 | 49,562 | 已裁剪 |
| 笔记 | 40,550 | 8,400 | 正常 |
| 长记忆 | 36,045 | 20,000 | 正常 |
| 故事概况 | 45,056 | 30,500 | 正常 |
| 最近前文 | 225,280 | 58,338 | 正常 |

## trace

每项显示：

- kind；
- title；
- reason；
- estimatedTokens；
- included；
- clipped；
- preview。

不得在预览中触发实际风格分析或 LLM 检索费用。

预览规则：

- 已有缓存则显示真实画像；
- 无画像时显示“生成时将分析”；
- 资料库使用本地预筛结果；
- 不在预览时调用 LLM 精排。

---

# 18. LLM 调用扩展

## 18.1 `callLLM`

扩展为：

```js
async function callLLM(messages, maxTokens, options = {})
```

options：

```js
{
  temperature: 0.7,
  scenario: '',
  responseFormat: null
}
```

保持旧调用兼容。

## 18.2 `nvCallLLM`

```js
async function nvCallLLM(
  messages,
  maxTokens,
  scenario,
  options = {}
)
```

usage 记录：

- scenario；
- input tokens；
- output tokens；
- model context；
- preset；
- 是否裁剪；
- note mode；
- 是否 retrieval fallback。

## 18.3 Grok CLI

Grok CLI 路径也必须接受：

- maxTokens；
- 已裁剪 messages；
- 同一 envelope。

若 CLI 不支持 temperature，可忽略，但不得绕过上下文硬限制。

---

# 19. 错误处理

| 场景 | 行为 |
|---|---|
| 无法识别模型上下文 | 不自动覆盖，提示用户选择 |
| 用户选的预设高于模型容量 | 警告并要求确认 |
| 最终消息仍超限 | 自动按优先级裁剪 |
| 单篇风格分析失败 | 保留其他结果 |
| 所有画像失败 | 空笔记上下文 + trace |
| 全部权重关闭 | 空笔记上下文 + trace |
| 检索 LLM 失败 | 本地关键词回退 |
| 本地也无命中 | 不注入 + trace |
| 配置结构非法 | 归一化默认值 |
| 画像 JSON 非法 | 视为缓存失效 |
| 保存 localStorage 失败 | Toast 错误，不声称成功 |
| 项目文件非法 | 保持现有项目不变 |
| 新文件版本较高 | 提示兼容风险，不直接破坏状态 |

当前 `nvAutoSave()` 静默吞掉异常。

本次应增加：

```js
function nvPersistNow() {
  try {
    localStorage.setItem(...);
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}
```

关键配置保存失败时必须显示错误。

---

# 20. 日志与隐私

允许记录：

- Provider；
- model；
- resolved context tokens；
- preset；
- note mode；
- 候选笔记数量；
- 画像成功/失败数量；
- 预筛数量；
- LLM 精排数量；
- fallback；
- Token 预算和裁剪。

禁止记录：

- API Key；
- OAuth Token；
- 完整笔记；
- 完整章节；
- 完整 prompt；
- 用户隐私资料。

---

# 21. 测试

使用：

```bash
npm test
npm run test:unit
npm run test:integration
```

不引入 Jest。

## 21.1 `tests/unit/novelist-context-planner.test.js`

覆盖：

- 200K 自动选择；
- 512K 自动选择；
- 1M 自动选择；
- 300K 选择 200K；
- 800K 选择 512K；
- 128K 生成 custom-safe；
- unknown 返回 null；
- 三组预算合计正确；
- 88% 安全输入；
- output reserve 动态扣除；
- 单项预算不为负；
- Token 裁剪不超过预算；
- 消息硬裁剪不删除当前任务；
- 高优先级内容最后裁剪；
- 选大于模型能力的预设产生 validation warning。

## 21.2 `tests/unit/novelist-note-engine.test.js`

覆盖：

- 配置归一化；
- invalid mode 回退 none；
- null weights 防御；
- enabled IDs 去重；
- hash 稳定；
- 内容变化 hash 变化；
- JSON code fence；
- 非法 JSON；
- 五维画像文本；
- 权重 0；
- 多篇聚合；
- 中文 2～6 字分词；
- 英文大小写；
- 片段窗口；
- 每篇最多 3 片段；
- 未知 note ID 过滤；
- 虚构 fragment 校验；
- 本地 fallback 格式。

## 21.3 `tests/unit/novelist-project-migration.test.js`

需要把归一化核心提取为可测试纯函数，或导出测试 API。

覆盖：

- v1.0 项目；
- localStorage 旧项目；
- `noteConfig = null`；
- `noteStyleProfiles = null`；
- 旧字符预算不被强制覆盖；
- 新项目默认自动预设；
- 删除不存在 note ID；
- 新项目导出包含新增字段；
- 导入后再次导出不丢画像。

## 21.4 `tests/unit/novelist-context-integration.test.js`

通过纯 fixture 调用上下文构建核心：

- none 注入原始笔记；
- style 只注入画像；
- retrieval 只注入命中片段；
- style 不重复原文；
- retrieval 不重复全文；
- 单篇画像失败；
- 所有画像失败；
- LLM retrieval fallback；
- 世界书和角色不受笔记失败影响；
- userPrompt 进入 query；
- 预算裁剪；
- trace；
- 200K/512K/1M 均不超限。

## 21.5 `tests/unit/novelist-ui-wiring.test.js`

读取静态文件验证：

- 所有新 ID 存在；
- 所有 `data-action` 在 `ui.js` 有 handler；
- 所有 `window.nv_*` 在 `novelist.js` 暴露；
- 新脚本顺序正确；
- 没有 inline onclick；
- 模型最大上下文字段存在；
- 四个快速预设存在。

## 21.6 `scripts/verify-ui.js`

增加检查：

- 重复 ID；
- action 丢失；
- script 丢失；
- note modal 元素；
- context preset 元素；
- advanced panel 元素；
- context preview 元素。

---

# 22. 人工端到端验收

## 22.1 仓库启动

```bash
npm install
npm run dev
```

## 22.2 200K 预设

1. AI 设置中设置最大上下文 200000。
2. 上下文配置选择自动。
3. 自动解析为 200K。
4. 预览显示计划输入 176000。
5. 实际输入 + 输出预留不超过 200000。

## 22.3 512K 预设

1. 设置 512000。
2. 自动应用 512K。
3. 笔记资料库默认 Top K=8。
4. 片段长度默认 2000。
5. 预览显示各部分 Token。

## 22.4 1M 预设

1. 设置 1000000。
2. 自动应用 1M。
3. 长记忆 Top K=20。
4. 笔记 Top K=10。
5. 全局硬限制仍启用。

## 22.5 模型降级

1. 项目处于 1M 自动模式。
2. 模型改为 200K。
3. 再次打开上下文配置。
4. 自动降为 200K。
5. 不保留超过模型能力的预算。

## 22.6 高级配置保护

1. 选择自动。
2. 进入高级设置修改世界书预算。
3. 状态变为 custom。
4. 切换模型。
5. 不静默覆盖。
6. 显示“模型已变化，建议重新匹配”。

## 22.7 仿写

1. 导入 3 篇笔记。
2. 选择其中 2 篇。
3. 设置：
   - 句式：强；
   - 情感：中；
   - 词汇：关；
   - 角色：弱；
   - 节奏：中。
4. 分析。
5. 查看联合画像。
6. 续写。
7. 上下文 trace 显示 2/2。
8. 最终 prompt 不含两篇笔记全文。
9. 词汇维度未注入。

## 22.8 仿写部分失败

1. 2 篇正常笔记；
2. 1 篇空笔记；
3. 分析并生成；
4. 正常完成；
5. trace 显示 2/3；
6. 不回退全文注入。

## 22.9 资料库

1. A 含“钟楼”“雨夜”；
2. B 含“沙漠”“商队”；
3. 当前章节为“雨夜抵达钟楼”；
4. 命中 A；
5. 不无理由命中 B；
6. 模拟 LLM 错误；
7. 本地回退仍命中 A。

## 22.10 持久化

1. 保存项目；
2. 重启应用；
3. 模式、权重、笔记选择、上下文预设恢复；
4. 导出项目；
5. 新窗口导入；
6. 配置和画像恢复。

---

# 23. 分阶段实施

## Phase 1：纯模块和测试骨架

新增：

- `novelist-context-planner.js`
- `novelist-note-engine.js`
- 基础 unit tests
- script 引入

提交建议：

```text
feat(novelist): add testable context planner and note engine
```

退出条件：

- UMD 浏览器可用；
- Node require 可用；
- 基础测试通过。

## Phase 2：LLM 最大上下文

修改：

- `app.js`
- `index.html`
- `ui.js`
- `styles.css`

实现：

- 配置字段；
- 手工值；
- 尽力检测；
- 识别来源；
- 模型变化失效。

提交建议：

```text
feat(llm): add model context-window detection and overrides
```

退出条件：

- OpenAI 兼容和 Grok 配置均可保存；
- 未识别不误配；
- 手工值优先。

## Phase 3：简化上下文预设

实现：

- 自动；
- 200K；
- 512K；
- 1M；
- advanced/custom；
- 预算 planner；
- global trim；
- 预览升级。

提交建议：

```text
feat(novelist): add automatic 200k 512k and 1m context presets
```

退出条件：

- 三组计划测试通过；
- 模型降级测试通过；
- 任何调用不超模型上限。

## Phase 4：项目迁移

实现：

- `nvNormalizeProjectState`；
- noteConfig；
- profiles；
- contextConfig v2；
- localStorage；
- 项目导入导出；
- v1.0 兼容。

提交建议：

```text
feat(novelist): migrate project state for note modes and context profiles
```

退出条件：

- 老项目不丢数据；
- 旧预算不被静默重写；
- 新项目默认自动配置。

## Phase 5：仿写服务

实现：

- hash；
- analysis；
- cache；
- weights；
- merge；
- trace；
- UI。

提交建议：

```text
feat(novelist): add note style imitation mode
```

退出条件：

- 部分失败不拖垮；
- 全权重 0 不注入全文；
- UI 持久化。

## Phase 6：资料库服务

实现：

- query；
- local prefilter；
- LLM ranking；
- validation；
- fallback；
- LRU；
- UI。

提交建议：

```text
feat(novelist): add note retrieval mode with local fallback
```

退出条件：

- 不跨候选笔记；
- LLM 失败可生成；
- 缓存正确失效。

## Phase 7：统一上下文

实现：

- async envelope；
- 所有生成入口；
- pipeline；
- hard trim；
- trace；
- preview。

提交建议：

```text
refactor(novelist): unify generation through context envelope
```

退出条件：

- 所有 Provider；
- 所有生成路径；
- 无重复注入；
- 不超限。

## Phase 8：回归与文档

执行：

```bash
npm test
npm run dev
npm run build:dir
```

更新：

- `AGENTS.md`
- `CLAUDE.md`
- 项目文档/CHANGELOG
- UI verify

提交建议：

```text
test(novelist): complete note-mode and context-preset regression coverage
```

---

# 24. Agent 必须修改的具体位置

## `src/renderer/app.js`

- `getDefaultLLMConfig`
- `getLLMConfig`
- `readAISettingsFromForm`
- `saveAISettings`
- `openAISettings`
- `testAIConnection`
- `callLLM`
- 暴露 `window.estimateTokens`
- 新增 `detectModelContextWindow`

## `src/renderer/novelist.js`

- `defaultState`
- `nvLoadFromStorage`
- `nv_handleProjectLoad`
- `nvSaveProject`
- `nvNewProject`
- `nvRenderResources`
- note 新建/导入/删除/修改
- collection toggle
- resource toggle
- `nvBuildContext`
- `nvGetPreviousContent`
- `nvBuildSummaryContext`
- 所有生成入口
- context config open/save
- context preview
- window action 暴露区

## `index.html`

- AI 设置最大上下文；
- 笔记模式面板；
- note picker；
- style profile modal；
- context simple/advanced；
- preset cards；
- script 顺序。

## `src/renderer/ui.js`

- 所有新 action；
- context mode change；
- note mode action；
- picker；
- detect model context。

## `src/renderer/styles.css`

- `.nv-context-preset-grid`
- `.nv-context-preset-card`
- `.nv-context-preset-card.active`
- `.nv-context-preset-card.warning`
- `.nv-context-budget-grid`
- `.nv-note-mode-panel`
- `.nv-note-picker`
- `.nv-style-profile-viewer`
- `.nv-context-trace`
- 响应式宽度。

---

# 25. Definition of Done

只有全部满足，任务才完成：

- [ ] 公开仓库真实架构已遵循，无数据库假设。
- [ ] 新项目默认显示简化预设。
- [ ] 支持自动、200K、512K、1M。
- [ ] 最大上下文可检测、可手工填写。
- [ ] 无法检测时不误配。
- [ ] 自动选择不超过模型容量。
- [ ] 旧项目保留原自定义配置。
- [ ] 高级修改不会被自动覆盖。
- [ ] 所有预算使用统一 Token 估算。
- [ ] 最终发送前有硬上限裁剪。
- [ ] 笔记支持兼容、仿写、资料库。
- [ ] 仿写有五维画像和权重。
- [ ] 仿写不重复注入全文。
- [ ] 单篇分析失败不影响整体。
- [ ] 资料库有本地预筛。
- [ ] 资料库有 LLM 精排。
- [ ] LLM 失败有本地回退。
- [ ] 检索结果校验真实来源。
- [ ] 所有生成入口传递 userPrompt。
- [ ] OpenAI 兼容和 Grok CLI 共用 envelope。
- [ ] pipeline 每阶段不超模型上下文。
- [ ] context preview 显示预算、实际和 trace。
- [ ] localStorage 重启恢复。
- [ ] `.tavo-novel.json` 导入导出恢复。
- [ ] `npm test` 通过。
- [ ] `npm run build:dir` 通过。
- [ ] 人工 E2E 全部通过。
- [ ] `AGENTS.md` 和 `CLAUDE.md` 更新。

---

# 26. 最终实施报告模板

```md
# 实施报告

## 基线
- tavo-maker HEAD：
- tavo-mini 参考 HEAD：

## 修改文件
| 文件 | 改动 |
|---|---|

## 项目迁移
- 旧版本：
- 新版本：
- localStorage：
- .tavo-novel.json：

## LLM 最大上下文
- 检测方式：
- 手工覆盖：
- 未识别行为：

## 快速预设
| 预设 | 测试结果 |
|---|---|
| 200K | |
| 512K | |
| 1M | |
| custom-safe | |

## 笔记模式
### 兼容
### 仿写
### 资料库

## 上下文集成
- continue：
- polish：
- rewrite：
- freeform：
- pipeline：
- Grok：
- OpenAI 兼容：

## 测试
| 命令/场景 | 结果 |
|---|---|
| npm test | |
| npm run build:dir | |
| 200K E2E | |
| 512K E2E | |
| 1M E2E | |
| 仿写 E2E | |
| 部分失败 E2E | |
| 资料库回退 E2E | |
| 项目持久化 E2E | |

## 已知限制

## 与 tavo-mini 的差异
```

---

# 27. 移动端参考索引

| 移动端文件 | 参考内容 |
|---|---|
| `src/screens/ResourceLibrary.tsx` | 模式 UI、权重、Top K、片段长度、笔记选择 |
| `src/data/repositories/noteConfigRepository.ts` | 配置部分更新、安全 JSON、画像缓存 |
| `src/data/repositories/noteRepository.ts` | 笔记读取和长文本处理 |
| `src/services/styleAnalyzer.ts` | 五维风格分析、hash 缓存、聚合 |
| `src/services/noteRetriever.ts` | 中文切片、预筛、精排、回退、LRU |
| `src/services/contextBuilder.ts` | 模式分发、预算、trace |
| `__tests__/noteModePersistence.test.ts` | 持久化、部分失败、全权重 0 |
| `__tests__/userFlowNoteMode.test.ts` | 页面切换、部分更新、空值防御 |

---

# 28. PC 端参考索引

| PC 文件/函数 | 本次作用 |
|---|---|
| `src/renderer/novelist.js::defaultState` | 新增项目配置 |
| `nvLoadFromStorage` | localStorage 迁移 |
| `nv_handleProjectLoad` | 项目文件迁移 |
| `nvSaveProject` | 导出新版项目 |
| `nvRenderResources` | 笔记模式 UI |
| `nvBuildContext` | 上下文单一接入点 |
| `nvMatchWorldInfoEntries` | 世界书预算改造 |
| `nvGetPreviousContent` | 最近前文 Token 预算 |
| `nvBuildSummaryContext` | 概况 Token 预算 |
| `nvOpenContextConfig` | 快速预设回显 |
| `nvSaveContextConfig` | 快速/高级配置保存 |
| `nvOpenContextPreview` | envelope 与 trace 预览 |
| `src/renderer/app.js::getLLMConfig` | 模型最大上下文 |
| `src/renderer/app.js::callLLM` | options 与统一限制 |
| `src/renderer/ui.js::actionMap` | 新增 action |
| `index.html::nvContextModal` | 简化上下文 UI |
| `index.html::aiSettingsModal` | 模型上下文设置 |
