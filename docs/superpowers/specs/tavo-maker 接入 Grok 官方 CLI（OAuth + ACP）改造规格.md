# tavo-maker 接入 Grok 官方 CLI（OAuth + ACP）改造规格

> 文件：`spec.md`  
> 目标仓库：`anjingdtl/tavo-maker`  
> 文档状态：可执行规格  
> 编制日期：2026-07-17  
> 目标能力：在 PC 端 `tavo-maker` 中，通过 **官方 Grok CLI 的 OAuth 登录与 ACP stdio 协议**接入 Grok，支持安全、可取消、可恢复的流式小说生成。  
> 默认目标模型：`grok-4.5`

---

## 0. Agent 执行指令

本规格用于交给代码 Agent 直接实施。执行 Agent 必须遵守以下规则：

1. **先审计仓库，再修改代码。** 不得假定 `tavo-maker` 使用 Electron、Tauri、Python、Node.js 或任何特定目录结构。
2. **不得复制 OpenCode 的 xAI OAuth 客户端 ID、PKCE、回调端口或 Token 刷新代码。**
3. **不得读取、解析、复制或迁移 `~/.grok` 中的 OAuth Token 文件。**
4. OAuth 登录、Token 缓存、Token 刷新和退出登录统一交给官方 Grok CLI。
5. `tavo-maker` 只负责：
   - 检测 Grok CLI；
   - 启动官方登录流程；
   - 启动 `grok agent stdio`；
   - 通过 ACP JSON-RPC 与其通信；
   - 将 ACP 流式事件适配到项目现有 Agent/LLM 接口。
6. V1 不向 Grok 开放终端、任意文件读写或操作系统工具权限。
7. V1 中 Grok 是**文本推理和生成后端**，不是 `tavo-maker` 的总调度器。
8. 所有变更必须包含自动化测试、错误处理、日志脱敏、用户文档和回滚开关。
9. 不得在 CI 中使用真实 OAuth、真实账号或真实 Grok 网络请求。
10. 遇到仓库结构与本规格示例不一致时，应适配现有架构，不得平行创建第二套重复的 Provider、Store、IPC 或日志系统。

---

## 1. 背景与目标

`tavo-maker` 是 PC 端小说 Agent。此次改造不使用 xAI API Key，也不在应用内部实现 OAuth，而是将官方 Grok CLI 作为本地外部 Agent 进程：

```text
tavo-maker UI
    │
    ▼
tavo-maker Agent / Provider 抽象
    │
    ▼
Grok ACP Adapter
    │ JSON-RPC 2.0 / NDJSON / stdin + stdout
    ▼
grok --no-auto-update ... agent stdio
    │
    ├── OAuth 登录与刷新：官方 Grok CLI 管理
    ├── 推理与流式输出：官方 Grok 服务
    └── 本地会话：官方 Grok CLI 管理
```

### 1.1 核心目标

实现以下用户体验：

1. 用户在设置页选择“Grok（官方 CLI OAuth）”。
2. 应用检测本机是否已安装官方 Grok CLI。
3. 未安装时展示可信的官方安装说明。
4. 未登录时，用户可点击：
   - “浏览器登录”；
   - “设备码登录”。
5. 登录后，应用通过 ACP `cached_token` 完成认证。
6. 用户可将 Grok 设为小说 Agent 的模型后端。
7. Grok 输出以增量方式进入现有编辑器或 Agent 对话界面。
8. 用户可随时停止生成。
9. 应用重启、Grok CLI 崩溃或 OAuth 失效时，给出明确、可恢复的状态。
10. `tavo-maker` 不保存任何 xAI OAuth Token。

### 1.2 非目标

V1 不实现以下能力：

- 不自行实现 xAI OAuth。
- 不直接调用 `api.x.ai`。
- 不支持 API Key 回退。
- 不读取 Grok CLI 的 Token 或认证文件。
- 不允许 Grok 任意运行终端命令。
- 不允许 Grok任意读写用户磁盘。
- 不把 Grok CLI 当成小说数据库或唯一会话存储。
- 不将 Grok 的工具调用直接映射为 `tavo-maker` 的高权限工具调用。
- 不自动静默安装或更新 Grok CLI。
- 不依赖 OpenCode 私有实现细节。
- 不承诺 V1 支持图片、文件附件、结构化输出或 MCP 工具透传。

---

## 2. 强制架构决策

### ADR-001：使用官方 Grok CLI，而不是内嵌 OAuth

**决策：**

使用：

```bash
grok login
grok login --device-auth
grok logout
grok --no-auto-update agent stdio
```

不使用：

- OpenCode 的 OAuth 插件代码；
- 固定 OAuth `client_id`；
- 固定 `127.0.0.1` 回调端口；
- 应用自行保存 access token / refresh token；
- 应用自行刷新 Token。

**理由：**

- 官方 CLI 已负责浏览器 OAuth、设备码 OAuth、凭据缓存和刷新。
- 避免绑定未经 `tavo-maker` 注册的 OAuth 客户端。
- 降低 xAI OAuth 协议变化造成的维护风险。
- 避免敏感 Token 进入应用数据库、日志、崩溃报告和备份。

### ADR-002：使用 ACP stdio，而不是解析 TUI

**决策：**

使用官方提供的：

```bash
grok --no-auto-update agent stdio
```

通过 stdin/stdout 发送 newline-delimited JSON-RPC 2.0 消息。

不得：

- 自动化控制 Grok TUI；
- 解析 ANSI 终端画面；
- 通过剪贴板抓取结果；
- 依赖人类可读命令输出作为生成协议。

### ADR-003：`tavo-maker` 保持总编排权

**决策：**

- 小说资料、世界书、角色卡、章节、上下文压缩、版本管理和文件落盘仍由 `tavo-maker` 管理。
- Grok ACP 只负责接收已构建的上下文和生成文本。
- V1 的 Provider 能力标记为：
  - `streaming = true`
  - `cancellation = true`
  - `oauth = external_cli`
  - `toolCalling = false`
  - `structuredOutput = false`，除非仓库已有可靠的文本 JSON 约束和修复层
  - `fileAccess = false`
  - `terminalAccess = false`

### ADR-004：OAuth-only

**决策：**

ACP 初始化后，仅接受 `cached_token` 认证方式。

即使发现：

```text
xai.api_key
```

也不得自动选择 API Key。

认证选择逻辑：

```text
authMethods 包含 cached_token
    → authenticate(methodId = cached_token)
否则
    → 返回 AUTH_REQUIRED，提示运行 grok login
```

### ADR-005：`tavo-maker` 数据是唯一业务事实源

Grok 会话仅用于模型上下文连续性，不得取代：

- 小说正文；
- 章节版本；
- 角色设定；
- 世界观资料；
- 任务状态；
- 审核结果；
- 用户历史记录。

进程重启或 Grok 会话无法恢复时，必须能从 `tavo-maker` 自身数据重建上下文。

---

## 3. Phase 0：仓库审计与映射

任何功能代码提交前，执行 Agent 必须完成本阶段。

### 3.1 基础检查

执行：

```bash
git status --short
git branch --show-current
git log -5 --oneline
```

确认：

- 工作区是否干净；
- 当前分支；
- 最近架构变更；
- 是否已有未提交用户修改。

不得覆盖或回退用户现有修改。

### 3.2 技术栈识别

至少检查：

```text
package.json
pnpm-lock.yaml
yarn.lock
package-lock.json
bun.lock / bun.lockb
Cargo.toml
src-tauri/
electron/
main/
preload/
renderer/
pyproject.toml
requirements.txt
go.mod
README*
AGENTS.md
CONTRIBUTING*
```

输出内部仓库映射：

```text
应用框架：
主进程入口：
渲染进程入口：
Provider 抽象：
Agent 调度入口：
流式事件接口：
配置存储：
安全存储：
IPC/RPC：
日志系统：
测试框架：
构建命令：
校验命令：
```

### 3.3 代码搜索

使用仓库现有搜索工具或 `rg`：

```bash
rg -n "provider|Provider|LLM|model|agent|stream|delta|token|abort|cancel" .
rg -n "electron|ipcMain|ipcRenderer|preload|tauri|invoke|command" .
rg -n "settings|config|store|database|sqlite|keychain|credential" .
rg -n "OpenAI|Anthropic|Gemini|DeepSeek|Ollama|Claude" .
```

### 3.4 路径适配规则

后续章节中的路径为逻辑模块名。执行 Agent 必须：

1. 优先扩展现有 Provider 抽象。
2. 优先复用现有配置、Store、IPC、日志和测试设施。
3. 若仓库没有相应抽象，才创建新模块。
4. 在 PR 描述或实施报告中列出“规格路径 → 实际路径”映射。

### 3.5 Phase 0 完成标准

- [ ] 已识别项目技术栈。
- [ ] 已识别所有 Agent/LLM Provider 接口。
- [ ] 已识别桌面主进程或后端进程边界。
- [ ] 已识别配置和持久化方案。
- [ ] 已识别测试与构建命令。
- [ ] 已确认不会在渲染进程直接启动系统子进程。
- [ ] 已形成实际文件改造清单。

---

## 4. 功能需求

### FR-001：Grok CLI 检测

应用必须能够检测：

- 是否找到 `grok` 可执行文件；
- 解析后的绝对路径；
- `grok version` 是否正常退出；
- CLI 版本文本；
- ACP 是否可用；
- OAuth 是否可用。

建议状态：

```ts
type GrokCliStatus =
  | { state: "checking" }
  | { state: "not_installed" }
  | { state: "installed"; executablePath: string; version: string }
  | { state: "unsupported"; executablePath: string; version?: string; reason: string }
  | { state: "error"; message: string };
```

#### Windows

优先使用：

```powershell
where.exe grok
```

#### macOS / Linux / WSL

优先使用：

```bash
command -v grok
```

实现时不得使用含用户输入的字符串拼接 Shell 命令。应使用：

- 参数数组；
- `shell: false`；
- 解析得到的绝对可执行路径。

### FR-002：安装引导

未安装时展示官方安装方式。

Windows PowerShell：

```powershell
irm https://x.ai/cli/install.ps1 | iex
```

macOS / Linux / WSL：

```bash
curl -fsSL https://x.ai/cli/install.sh | bash
```

可选 npm 安装：

```bash
npm install -g @xai-official/grok
```

V1 默认只提供：

- 复制命令；
- 打开官方文档；
- 重新检测。

不得在用户无明确确认时执行远程安装脚本。

### FR-003：浏览器 OAuth 登录

点击“浏览器登录”时，在桌面主进程/后端进程运行：

```bash
grok login
```

要求：

- 不使用隐藏 Shell；
- 允许 CLI 打开系统浏览器；
- 捕获退出码和 stderr；
- 登录进程结束后自动执行 ACP 认证验证；
- 仅在 `cached_token` 认证成功后显示“已登录”。

### FR-004：设备码 OAuth 登录

点击“设备码登录”时运行：

```bash
grok login --device-auth
```

要求：

- 将 stdout/stderr 以安全方式展示在登录对话框中；
- 用户能够复制验证 URL 和短代码；
- 不依赖固定文本格式解析才能完成登录；
- 可选做保守解析以增强 UI，但原始安全输出始终可见；
- 用户可取消登录进程；
- 成功退出后执行 ACP 认证验证。

### FR-005：退出登录

点击“退出登录”时运行：

```bash
grok logout
```

完成后：

- 关闭当前 Grok ACP 进程；
- 清除应用内 Grok 会话绑定；
- 将状态切换为“未登录”；
- 不删除用户小说数据；
- 不直接操作 `~/.grok`。

### FR-006：ACP 进程管理

启动命令基础形式：

```bash
grok --no-auto-update agent stdio
```

建议根据实际能力加入：

```text
--cwd <当前项目工作目录>
-m grok-4.5
--rules <tavo-maker 小说 Agent 附加规则>
--no-subagents
--no-memory
--disable-web-search
```

注意：

1. 参数是否适用于当前 CLI 版本，必须通过 `grok --help` 或启动验证确认。
2. 不得因某个可选参数不支持而让整个 Provider 永久不可用。
3. 必须始终启用 `--no-auto-update`，避免外部进程在应用运行期间自行更新。
4. 不得使用 `--always-approve` 或 `--yolo`。
5. 不得使用 `--system-prompt-override` 取代官方 Agent 基础规则。
6. 小说规则优先使用 `--rules` 追加。
7. 如果可选限制参数不被支持，仍必须通过 ACP 能力和权限处理器保持 fail-closed。

建议的附加规则：

```text
你是 tavo-maker 的小说创作推理与文本生成后端。
严格依据客户端提供的小说设定、角色卡、世界观、章节上下文和用户要求工作。
默认输出可直接进入小说工作流的文本，不要自行操作用户文件、终端或外部系统。
不要假设你能读取客户端未提供的资料。
保持角色名称、专有名词、叙事人称、时态和文风一致。
当要求返回正文时，不输出实现说明、工具操作计划或代码修改建议。
```

### FR-007：ACP 初始化

首条请求必须是：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": 1,
    "clientCapabilities": {
      "fs": {
        "readTextFile": false,
        "writeTextFile": false
      },
      "terminal": false
    },
    "clientInfo": {
      "name": "tavo-maker",
      "version": "<应用版本>"
    }
  }
}
```

实现必须：

- 保存 `agentInfo`；
- 保存 `agentCapabilities`；
- 保存 `authMethods`；
- 校验协议版本；
- 不在初始化成功前发送认证或 Session 请求；
- 对未知额外字段保持前向兼容。

### FR-008：ACP OAuth 认证

初始化成功后：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "authenticate",
  "params": {
    "methodId": "cached_token",
    "_meta": {
      "headless": true
    }
  }
}
```

若 `authMethods` 不包含 `cached_token`：

- 关闭 ACP 进程；
- 返回 `AUTH_REQUIRED`；
- UI 显示“请先使用官方 Grok 登录”。

不得选择 `xai.api_key`。

### FR-009：创建会话

使用：

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "session/new",
  "params": {
    "cwd": "<当前小说项目受控工作目录>",
    "mcpServers": []
  }
}
```

要求：

- V1 的 `mcpServers` 必须为空数组。
- `cwd` 必须是应用确认过的项目工作目录。
- 不允许传入用户 Prompt 中出现的任意路径。
- 保存返回的 `sessionId`。
- 一个 `tavo-maker agentThreadId` 对应一个 Grok `sessionId`。
- 不得仅以 `projectId` 作为唯一映射，否则同项目的多个写作分支会互相污染。

建议绑定结构：

```ts
interface GrokSessionBinding {
  provider: "grok_cli";
  projectId: string;
  agentThreadId: string;
  grokSessionId: string;
  cliVersion: string;
  createdAt: number;
  lastUsedAt: number;
  restorable: boolean;
}
```

### FR-010：发送 Prompt

使用 xAI Grok CLI 官方 ACP 示例兼容的字段：

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "session/prompt",
  "params": {
    "sessionId": "<session-id>",
    "prompt": [
      {
        "type": "text",
        "text": "<已构建的小说任务上下文>"
      }
    ]
  }
}
```

约束：

- V1 仅发送文本块。
- Prompt 内容由 `tavo-maker` 现有上下文构建器生成。
- 不将文件系统路径代替正文或资料内容。
- 不将 OAuth、环境变量、应用日志或本机用户目录写入 Prompt。
- 同一 Session 同时最多一个进行中的 Prompt。
- 若现有 Agent 支持并发任务，应在 Grok Provider 内排队，或为不同线程建立独立进程；V1 优先排队。

### FR-011：流式输出

Grok 的文本通过 `session/update` 通知到达：

```json
{
  "jsonrpc": "2.0",
  "method": "session/update",
  "params": {
    "sessionId": "<session-id>",
    "update": {
      "sessionUpdate": "agent_message_chunk",
      "content": {
        "text": "增量文本"
      }
    }
  }
}
```

适配为项目现有流事件。若项目无统一接口，定义：

```ts
type GrokStreamEvent =
  | { type: "start"; sessionId: string }
  | { type: "text_delta"; sessionId: string; text: string }
  | { type: "status"; sessionId: string; message: string }
  | { type: "complete"; sessionId: string; text: string; stopReason?: string }
  | { type: "cancelled"; sessionId: string }
  | { type: "error"; sessionId?: string; code: GrokErrorCode; message: string };
```

必须处理：

- `agent_message_chunk`；
- 未知 `sessionUpdate` 类型；
- 工具调用事件；
- Permission 请求；
- Session 信息更新；
- malformed JSON；
- stderr 日志；
- Prompt 响应与最后一个文本块之间的短暂乱序。

完成判断：

1. 收到 `session/prompt` 响应；
2. 记录 `stopReason`；
3. 等待短暂 quiescence 窗口，建议 300–500ms；
4. 若仍收到当前 Session 的文本增量，重置窗口；
5. 最长 flush 窗口不得超过 2 秒；
6. 发出一次且仅一次 `complete`。

### FR-012：取消生成

用户点击停止时：

1. 标记本地请求为 cancelling；
2. 向 ACP 发送 `session/cancel`，按协议实现为通知；
3. 停止向 UI 提交后续正文增量；
4. 等待最多 5 秒；
5. 若进程仍未响应且无法恢复，终止 ACP 子进程；
6. 将未完成结果标记为 cancelled，不得误报为模型错误；
7. 后续请求可通过重启进程和重建 Session 恢复。

取消消息示意：

```json
{
  "jsonrpc": "2.0",
  "method": "session/cancel",
  "params": {
    "sessionId": "<session-id>"
  }
}
```

### FR-013：Session 恢复

V1 不得假定 Grok ACP 一定支持 `session/load` 或 `session/resume`。

实现规则：

- 只有初始化能力明确声明支持时，才尝试恢复。
- 恢复失败时创建新 Session。
- 新 Session 必须由 `tavo-maker` 重放必要的摘要、角色状态、世界书和近期上下文。
- 不因 Grok Session 丢失而丢失小说数据。
- 不直接扫描 `~/.grok/sessions`。

### FR-014：模型与推理强度

配置建议：

```ts
interface GrokCliProviderConfig {
  provider: "grok_cli";
  enabled: boolean;
  executablePath?: string;
  model?: string;             // 默认 grok-4.5
  reasoningEffort?: string;   // 由当前 CLI 支持情况决定
  browserLoginEnabled: boolean;
  deviceLoginEnabled: boolean;
  disableWebSearch: boolean;  // V1 默认 true
  disableSubagents: boolean;  // V1 默认 true
  disableMemory: boolean;     // V1 默认 true
  requestTimeoutMs: number;
  idleTimeoutMs: number;
}
```

规则：

- 默认模型：`grok-4.5`。
- 模型留空时可使用 CLI 默认模型，但 UI 必须明确显示。
- 可通过 `grok models`提供“刷新模型”功能。
- 若 `grok models` 没有稳定 JSON 输出，不得把人类可读输出解析失败当成 Provider 不可用。
- 模型列表失败时保留手工模型 ID 输入。
- `reasoningEffort` 仅在 CLI 帮助或实际能力确认后传入。
- 修改模型或进程级参数后，应安全重启 ACP 进程。

### FR-015：Provider 状态

UI 至少显示：

```text
未安装
已安装，未登录
正在登录
已登录，未连接
正在连接
已连接
连接异常
版本不兼容
```

状态不得仅根据配置字段推断，必须来自实际检测或 ACP 握手。

---

## 5. 模块设计

以下为逻辑模块。执行 Agent应映射到仓库实际结构。

### 5.1 `GrokCliResolver`

职责：

- 跨平台定位可执行文件；
- 运行 `grok version`；
- 读取 `grok --help`；
- 返回版本和能力；
- 缓存短期检测结果；
- 提供手工路径覆盖。

接口示意：

```ts
interface GrokCliInfo {
  executablePath: string;
  versionText: string;
  supportsAcp: boolean;
  supportedFlags: Set<string>;
}

interface GrokCliResolver {
  detect(force?: boolean): Promise<GrokCliInfo>;
}
```

### 5.2 `GrokLoginService`

职责：

- 浏览器登录；
- 设备码登录；
- 退出登录；
- 登录进程取消；
- 登录完成后的 ACP 验证。

接口示意：

```ts
interface GrokLoginService {
  loginBrowser(signal?: AbortSignal): Promise<void>;
  loginDevice(
    onOutput: (line: string) => void,
    signal?: AbortSignal
  ): Promise<void>;
  logout(): Promise<void>;
  verifyOAuth(): Promise<GrokAuthState>;
}
```

### 5.3 `GrokAcpProcessManager`

职责：

- 启动/关闭子进程；
- 处理 stdin/stdout/stderr；
- 进程生命周期；
- 单次自动重启；
- 并发保护；
- 应用退出时清理；
- Provider 配置变化时重启。

状态机：

```text
stopped
  → starting
  → initializing
  → authenticating
  → ready
  → stopping
  → stopped

任何状态
  → failed
```

禁止：

- 在 UI/渲染进程中直接 `spawn`；
- `shell: true` 拼接命令；
- 将 Prompt 放入命令行参数；
- 将 stderr 直接作为用户错误全文展示；
- 无限自动重启。

### 5.4 `JsonRpcLineTransport`

职责：

- NDJSON 分帧；
- partial chunk 拼接；
- UTF-8 解码；
- Request ID；
- pending Promise；
- 请求超时；
- 通知分发；
- Agent → Client 请求分发；
- 进程退出时拒绝所有 pending 请求。

要求：

```ts
interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}
```

安全限制：

- 单行最大长度建议 8–16 MiB，超限则终止进程并报协议错误。
- JSON 解析失败需记录脱敏诊断，但不得记录整段 Prompt。
- stdout 只按协议处理；stderr 作为日志流。
- 未知通知不应导致崩溃。
- 未知 Agent → Client Request 应返回标准 `Method not found`，不能永久挂起。

### 5.5 `GrokAcpClient`

职责：

- `initialize`
- `authenticate`
- `session/new`
- `session/prompt`
- `session/cancel`
- 可选 Session 恢复
- 事件路由
- 能力缓存

接口示意：

```ts
interface GrokAcpClient {
  connect(): Promise<GrokAcpHandshake>;
  createSession(input: CreateGrokSessionInput): Promise<string>;
  prompt(
    input: GrokPromptInput,
    handlers: GrokPromptHandlers,
    signal?: AbortSignal
  ): Promise<GrokPromptResult>;
  cancel(sessionId: string): Promise<void>;
  close(): Promise<void>;
}
```

### 5.6 `GrokProviderAdapter`

职责：

- 实现仓库已有 Provider/Model 接口；
- 将现有 Message/Context 转为 ACP Prompt；
- 将 ACP 增量转为现有流式事件；
- 将错误映射为现有错误类型；
- 提供 capability metadata；
- 接入现有任务取消机制。

V1 不得在此模块执行：

- 文件写入；
- 终端命令；
- OAuth Token 读取；
- 上下文数据库读取之外的任意系统访问。

### 5.7 `GrokSessionRegistry`

职责：

- `agentThreadId ↔ grokSessionId` 映射；
- 进程重启后标记 Session 需恢复；
- 清除失效绑定；
- 控制每个 Session 仅一个 Prompt；
- 不保存 OAuth Token。

### 5.8 `GrokPermissionBroker`

即使 V1 宣告：

```json
{
  "fs": {
    "readTextFile": false,
    "writeTextFile": false
  },
  "terminal": false
}
```

仍必须实现 fail-closed 处理器。

对于：

- `session/request_permission`
- `fs/read_text_file`
- `fs/write_text_file`
- `terminal/*`
- 未知高权限请求

V1 行为：

```text
明确拒绝
记录脱敏安全事件
继续保持 ACP 进程可用
```

不得：

- 自动批准；
- 弹窗后默认倒计时批准；
- 允许访问当前项目目录以外的路径；
- 将权限请求转成系统 Shell。

---

## 6. Prompt 与小说上下文适配

### 6.1 上下文所有权

`tavo-maker` 现有上下文构建器继续负责：

- 系统写作规则；
- 小说标题与类型；
- 角色卡；
- 世界书；
- 章节摘要；
- 前文；
- 当前场景；
- 用户要求；
- 输出长度；
- 文风约束；
- 禁止项。

Grok Provider 不得绕过现有 Token/长度预算。

### 6.2 Prompt Envelope

若现有 Provider 使用标准消息数组，应转换为单个受控文本块：

```text
[TAVO_MAKER_TASK]
任务类型：<续写/改写/审校/大纲/角色推演等>
输出语言：<语言>
输出格式：<纯正文/分析+建议/JSON 等>
[/TAVO_MAKER_TASK]

[GLOBAL_RULES]
<现有系统规则>
[/GLOBAL_RULES]

[NOVEL_CONTEXT]
<角色、世界观、章节摘要、前文等>
[/NOVEL_CONTEXT]

[USER_REQUEST]
<用户要求>
[/USER_REQUEST]
```

要求：

- 标签为应用内部约定，不依赖 Grok 私有语法。
- 对正文中的同名标签进行转义或明确边界。
- 不在日志中完整记录 Envelope。
- 对超长上下文使用现有压缩和裁剪策略。
- 不在 Provider 内偷偷二次改变用户的文风参数。

### 6.3 历史消息

- 同一 Grok Session 内，不重复发送完整历史，除非现有 Agent 逻辑要求。
- 新 Session 或恢复失败时，由 `tavo-maker` 提供必要摘要和近期历史。
- 不依赖 Grok 本地 Session 作为唯一历史。
- 不把多个 Agent Thread 合并进同一 Grok Session。

### 6.4 输出处理

- 增量文本应尽快进入现有流式 UI。
- 不因分块边界破坏 UTF-8、多字节字符或 Markdown。
- 不在 Provider 层自动删除模型文本，除非复用项目已有清理规则。
- 最终文本与所有增量拼接结果必须一致。
- 取消后的迟到增量不得写入编辑器。
- 若任务要求纯正文，应由 Prompt 约束；不要用脆弱的正则大规模删除前后说明。

---

## 7. 桌面进程与 IPC 边界

### 7.1 Electron 类架构

若项目为 Electron：

- `spawn`、ACP Transport、OAuth 命令必须位于 main process。
- renderer 通过受限 preload IPC 调用。
- 不向 renderer 暴露任意命令执行接口。
- IPC 输入必须进行 schema 校验。
- `contextIsolation` 保持开启。
- 不允许 renderer 传入 executablePath 之外的任意命令和参数。

建议 IPC：

```text
grok:detect
grok:login-browser
grok:login-device
grok:login-cancel
grok:logout
grok:connect
grok:disconnect
grok:prompt
grok:cancel
grok:status
```

### 7.2 Tauri 类架构

若项目为 Tauri：

- 子进程与 ACP 客户端放在 Rust backend。
- 前端仅调用固定 command。
- 使用 Tauri allowlist/capability 限制。
- 不提供通用 Shell command。
- stdout/stderr 通过事件向前端传递时必须脱敏和限速。

### 7.3 Python 桌面架构

若项目为 Python：

- 使用 `asyncio.create_subprocess_exec` 或等价安全 API。
- 不使用 `shell=True`。
- JSON-RPC Transport 与 UI 线程解耦。
- 使用线程安全/事件循环安全的增量回调。
- 应用退出时优雅终止子进程。

### 7.4 Web-only 架构

若审计发现 `tavo-maker` 实际是纯浏览器应用：

- 浏览器无法安全启动本地 Grok CLI。
- 必须增加本地桌面桥接/sidecar 服务，或迁移到 Electron/Tauri。
- 不得通过浏览器直接请求 localhost 通用命令执行服务。
- 在完成受控桌面桥接前，本规格不得伪装为已完成。

---

## 8. 安全与隐私

### 8.1 凭据

必须：

- 让官方 CLI 管理 OAuth Token。
- 不读取 `~/.grok` Token 文件。
- 不将 Token 写入应用配置、数据库、日志或备份。
- 不向错误追踪平台发送认证输出。
- 不把 `XAI_API_KEY` 作为 fallback。

### 8.2 进程安全

必须：

- 使用绝对可执行路径。
- 使用参数数组。
- `shell: false`。
- 对可执行文件路径进行用户确认或可信解析。
- Prompt 只通过 stdin JSON-RPC 发送。
- 不把小说正文写入命令行参数。
- 应用退出时终止子进程。
- 限制自动重启次数，建议每次用户操作最多 1 次。

### 8.3 环境变量

传递给 Grok CLI 的环境变量应基于受控白名单或安全继承。

允许保留：

```text
PATH
HOME / USERPROFILE
TMP / TEMP
LANG / LC_*
HTTPS_PROXY
HTTP_PROXY
NO_PROXY
系统必要变量
```

不得主动注入：

```text
XAI_API_KEY
OPENAI_API_KEY
ANTHROPIC_API_KEY
其他模型密钥
应用数据库凭据
```

如父进程环境已有 `XAI_API_KEY`，OAuth-only 模式建议从 Grok 子进程环境中删除，防止 CLI 优先选择 API Key。

### 8.4 网络说明

设置页应说明：

- 官方 CLI OAuth 需要访问 xAI/Grok 的认证与推理服务。
- 小说上下文会发送到用户已登录的 Grok 服务。
- `tavo-maker` 不保管 OAuth Token。
- 用户可以随时执行退出登录。
- 企业网络可能需要允许 HTTPS 访问官方认证和推理域名。

### 8.5 日志脱敏

默认日志只记录：

```text
CLI 版本
进程状态
ACP 方法名
Request ID
Session ID 的截断或哈希
耗时
错误码
退出码
增量字节数
```

默认不得记录：

```text
完整 Prompt
小说正文
角色卡
OAuth 输出全文
环境变量
Token
Authorization Header
用户主目录完整路径
```

实现统一 redactor，至少遮蔽：

```text
Bearer <...>
xai-...
access_token
refresh_token
id_token
authorization
```

---

## 9. 错误模型

定义稳定错误码：

```ts
type GrokErrorCode =
  | "CLI_NOT_FOUND"
  | "CLI_EXEC_FAILED"
  | "CLI_UNSUPPORTED"
  | "AUTH_REQUIRED"
  | "AUTH_FAILED"
  | "AUTH_CANCELLED"
  | "ACP_START_FAILED"
  | "ACP_INIT_FAILED"
  | "ACP_PROTOCOL_MISMATCH"
  | "ACP_PROTOCOL_ERROR"
  | "ACP_MALFORMED_MESSAGE"
  | "ACP_PROCESS_EXITED"
  | "SESSION_CREATE_FAILED"
  | "SESSION_NOT_FOUND"
  | "MODEL_UNAVAILABLE"
  | "PROMPT_FAILED"
  | "PROMPT_IDLE_TIMEOUT"
  | "PROMPT_TOTAL_TIMEOUT"
  | "PROMPT_CANCELLED"
  | "PERMISSION_DENIED"
  | "NETWORK_UNAVAILABLE"
  | "UNKNOWN";
```

### 用户提示示例

| 错误码 | 用户提示 |
|---|---|
| `CLI_NOT_FOUND` | 未检测到官方 Grok CLI，请先安装后重新检测。 |
| `AUTH_REQUIRED` | Grok 尚未登录，请使用浏览器登录或设备码登录。 |
| `AUTH_FAILED` | Grok 登录状态无效，请重新登录。 |
| `ACP_PROTOCOL_MISMATCH` | 当前 Grok CLI 与应用协议不兼容，请更新 CLI 或应用。 |
| `ACP_PROCESS_EXITED` | Grok 后台进程已退出，应用将尝试重新连接一次。 |
| `PROMPT_IDLE_TIMEOUT` | Grok 长时间没有返回新内容，请检查网络后重试。 |
| `PROMPT_TOTAL_TIMEOUT` | 本次生成超过允许时长，已停止。 |
| `PROMPT_CANCELLED` | 已停止生成。 |
| `PERMISSION_DENIED` | Grok 请求了当前版本未开放的系统权限，已拒绝。 |

错误提示不得直接展示未经清理的 stderr 全文。

---

## 10. 超时、并发与恢复

### 10.1 建议超时

```ts
const GROK_TIMEOUTS = {
  version: 10_000,
  help: 10_000,
  login: 5 * 60_000,
  initialize: 15_000,
  authenticate: 60_000,
  sessionNew: 30_000,
  promptIdle: 180_000,
  promptTotal: 15 * 60_000,
  cancelGrace: 5_000,
  shutdownGrace: 3_000,
};
```

应与仓库已有超时策略合并，不要重复实现。

### 10.2 并发

V1 默认：

- 一个 ACP 进程；
- 多个逻辑 Session；
- 全局最多一个活跃 `session/prompt`，其余排队；
- 同一 Session 永远最多一个活跃 Prompt；
- 登录、退出、进程重启与 Prompt 互斥。

若仓库已有成熟调度器，应接入现有调度器。

### 10.3 进程崩溃恢复

- 无活跃任务时：可自动重启一次。
- 有活跃任务时：
  - 当前任务返回 `ACP_PROCESS_EXITED`；
  - 不自动重放可能产生重复正文的 Prompt；
  - 下一次用户请求前重启。
- 连续失败：停止重启，提示用户检查 CLI。
- 重启后旧的 pending Request 必须全部 reject。
- 使用 process generation ID，防止旧进程迟到事件污染新任务。

### 10.4 应用退出

退出顺序：

1. 停止接受新 Prompt；
2. 取消活跃 Session；
3. 关闭 stdin；
4. 等待退出；
5. 超时后 terminate；
6. 必要时强制 kill；
7. 清理所有监听器和 pending Promise。

---

## 11. UI/UX 规格

### 11.1 Provider 入口

新增 Provider：

```text
Grok（官方 CLI OAuth）
```

说明：

```text
使用官方 Grok CLI 登录。OAuth 凭据由 Grok CLI 管理，tavo-maker 不保存 Token。
```

### 11.2 设置卡片

至少包括：

- CLI 状态；
- CLI 路径；
- CLI 版本；
- OAuth 状态；
- ACP 连接状态；
- 当前模型；
- 推理强度；
- 浏览器登录；
- 设备码登录；
- 退出登录；
- 重新检测；
- 测试连接；
- 高级诊断。

### 11.3 登录对话框

浏览器登录：

```text
正在等待 Grok 浏览器授权……
完成授权后，本窗口会自动更新。
```

设备码登录：

```text
请按 Grok CLI 输出的地址和代码完成授权。
```

支持：

- 复制输出；
- 取消；
- 重新尝试；
- 安全日志展开/收起。

### 11.4 测试连接

测试连接不得写入小说项目。

流程：

1. ACP 初始化；
2. `cached_token` 认证；
3. 创建临时 Session；
4. 发送短 Prompt；
5. 接收到非空 `agent_message_chunk`；
6. 显示：
   - CLI 版本；
   - Agent 版本；
   - 模型；
   - 首字节耗时；
   - 总耗时；
7. 关闭临时 Session或进程。

测试 Prompt：

```text
请仅回复：Grok 连接成功
```

### 11.5 生成界面

必须支持：

- 正在连接；
- 已开始生成；
- 实时增量；
- 停止；
- 取消后保留或丢弃已生成内容，遵循项目现有交互；
- 后台进程异常提示；
- 登录失效提示；
- 重试。

---

## 12. 数据与迁移

### 12.1 允许保存

可保存：

```text
provider 类型
CLI 可执行路径
模型 ID
推理强度
功能开关
超时配置
agentThreadId ↔ grokSessionId 映射
CLI 版本
最近连接状态
```

### 12.2 禁止保存

不得保存：

```text
access token
refresh token
id token
OAuth code
API Key
Authorization Header
完整登录输出
```

### 12.3 数据库迁移

若项目使用数据库：

- 新增 Provider 配置迁移；
- 默认 disabled；
- 不影响现有 Provider；
- 可安全回滚；
- 老版本读取新增字段时不崩溃；
- 备份不包含任何 Grok OAuth 凭据。

若项目使用 JSON/TOML 配置：

- 增加 schema version；
- 提供默认值；
- 容忍未知字段；
- 原子写入。

---

## 13. 测试方案

### 13.1 Fake Grok CLI

必须创建测试夹具，不调用真实网络。

建议提供一个可执行 Node/Python 测试脚本：

```text
tests/fixtures/fake-grok-cli
```

支持以下模式：

```text
version_success
help_success
login_success
login_failure
device_auth_success
oauth_missing
acp_happy_path
acp_chunked_stdout
acp_malformed_json
acp_unknown_notification
acp_permission_request
acp_prompt_error
acp_hang_initialize
acp_hang_prompt
acp_exit_during_prompt
acp_late_chunk_after_cancel
```

Fake CLI 必须：

- 接受 `version`；
- 接受 `login`；
- 接受 `logout`；
- 接受 `agent stdio`；
- 输出 NDJSON；
- 模拟 partial stdout chunk；
- 模拟 stderr；
- 不依赖网络。

### 13.2 单元测试

至少覆盖：

#### Resolver

- [ ] 找不到 CLI。
- [ ] Windows 路径含空格。
- [ ] `version` 超时。
- [ ] 版本命令非零退出。
- [ ] 手工路径覆盖。
- [ ] 不使用 `shell: true`。

#### JSON-RPC Transport

- [ ] 单行完整 JSON。
- [ ] 一个 chunk 含多行。
- [ ] 一行拆成多个 chunk。
- [ ] UTF-8 多字节字符跨 chunk。
- [ ] Response 匹配 pending Request。
- [ ] Error Response。
- [ ] Notification 分发。
- [ ] 未知 Notification。
- [ ] malformed JSON。
- [ ] 超长行。
- [ ] 请求超时。
- [ ] 进程退出时 reject 全部 pending。
- [ ] 新旧 process generation 隔离。

#### ACP Client

- [ ] initialize 是首条消息。
- [ ] 协议版本不兼容。
- [ ] `cached_token` 登录成功。
- [ ] 无 `cached_token` 返回 `AUTH_REQUIRED`。
- [ ] 不选择 `xai.api_key`。
- [ ] session/new。
- [ ] session/prompt。
- [ ] 文本增量拼接。
- [ ] Prompt 响应后迟到增量。
- [ ] cancel。
- [ ] Permission 请求拒绝。
- [ ] 工具调用不被执行。
- [ ] Session 并发保护。

#### Provider Adapter

- [ ] 现有 Context 转换。
- [ ] 增量事件映射。
- [ ] 最终文本一致。
- [ ] 取消后迟到增量不写入。
- [ ] 认证错误映射。
- [ ] 进程崩溃错误映射。
- [ ] Prompt 不进入日志。

### 13.3 集成测试

使用 Fake CLI 完成：

```text
设置 Provider
→ 检测 CLI
→ OAuth 状态验证
→ ACP 启动
→ 创建 Session
→ 流式生成
→ 停止
→ 再次生成
→ 退出应用
```

### 13.4 手工验收

真实 Grok CLI 环境：

- [ ] Windows 11。
- [ ] 至少一个 macOS 或 Linux 环境；若项目仅支持 Windows，记录为不适用。
- [ ] 浏览器 OAuth。
- [ ] 设备码 OAuth。
- [ ] 应用重启后仍能通过 `cached_token` 认证。
- [ ] 退出登录后 Provider 立即失效。
- [ ] Grok CLI 未安装。
- [ ] 网络断开。
- [ ] OAuth 过期或失效。
- [ ] 长文本流式生成。
- [ ] 中途停止。
- [ ] CLI 进程被手工结束。
- [ ] 小说正文不出现在默认日志。
- [ ] `tavo-maker` 数据库中不存在 OAuth Token。

### 13.5 CI

CI 必须：

- 使用 Fake CLI；
- 不访问 xAI；
- 不要求真实 OAuth；
- 不读取开发机 `~/.grok`；
- 覆盖 Linux runner；
- 若项目支持 Windows，增加 Windows runner 的路径和进程测试；
- 执行现有 lint、typecheck、test、build；
- 不降低现有覆盖率门禁。

---

## 14. 分阶段实施计划

### Phase 1：Provider 骨架与 Feature Flag

任务：

- [ ] 完成仓库映射。
- [ ] 新增 `grok_cli` Provider 类型。
- [ ] 新增配置 schema。
- [ ] 新增 feature flag，默认关闭。
- [ ] 在 UI 显示 Provider，但不启用生成。
- [ ] 确保现有 Provider 无回归。

退出标准：

- 应用可正常构建；
- Provider 可配置；
- 默认用户行为不变。

### Phase 2：CLI 检测与 OAuth UI

任务：

- [ ] 实现 Resolver。
- [ ] 实现浏览器登录。
- [ ] 实现设备码登录。
- [ ] 实现退出登录。
- [ ] 实现登录状态验证。
- [ ] 实现官方安装引导。
- [ ] 添加 Fake CLI 登录测试。

退出标准：

- 可以可靠区分未安装、未登录和已登录；
- 应用不接触 Token。

### Phase 3：ACP Transport

任务：

- [ ] 实现子进程管理。
- [ ] 实现 NDJSON Transport。
- [ ] 实现 JSON-RPC pending map。
- [ ] 实现初始化和 OAuth 认证。
- [ ] 实现 Session 创建。
- [ ] 实现错误与超时。
- [ ] 添加 Transport/ACP 单元测试。

退出标准：

- Fake CLI happy path 全部通过；
- malformed/timeout/exit 测试通过；
- 无 pending Promise 泄漏。

### Phase 4：流式小说生成

任务：

- [ ] 接入现有 Context Builder。
- [ ] 实现 `session/prompt`。
- [ ] 实现 `agent_message_chunk`。
- [ ] 实现完成判定。
- [ ] 实现取消。
- [ ] 接入现有 UI 流式状态。
- [ ] 接入现有用量/任务日志，但不伪造 Token 统计。

退出标准：

- 可在 Fake CLI 中完整生成与停止；
- 最终文本与增量一致；
- 取消后无迟到写入。

### Phase 5：安全、恢复与诊断

任务：

- [ ] Permission Broker fail-closed。
- [ ] 环境变量清理。
- [ ] 日志脱敏。
- [ ] 进程崩溃恢复。
- [ ] Session 失效重建。
- [ ] 测试连接页面。
- [ ] 高级诊断导出，默认不含正文。

退出标准：

- 安全测试通过；
- 真实 CLI 可连续完成多次生成；
- 无 Token、正文或角色卡泄漏到默认日志。

### Phase 6：发布准备

任务：

- [ ] 更新 README。
- [ ] 增加 Grok 安装和登录说明。
- [ ] 增加隐私说明。
- [ ] 增加故障排查。
- [ ] 完成 Windows 真实验收。
- [ ] 运行全量测试和构建。
- [ ] 记录已验证的 Grok CLI 版本。
- [ ] 保留关闭 feature flag 的回滚方案。

---

## 15. 验收标准

以下条件全部满足才算完成。

### 功能

- [ ] 能检测官方 Grok CLI。
- [ ] 能通过 `grok login` 完成浏览器 OAuth。
- [ ] 能通过 `grok login --device-auth` 完成设备码 OAuth。
- [ ] 能通过 ACP `cached_token` 完成认证。
- [ ] 不使用 API Key。
- [ ] 能创建 ACP Session。
- [ ] 能流式生成中文小说文本。
- [ ] 能停止生成。
- [ ] 能处理登录失效。
- [ ] 能处理 CLI 崩溃。
- [ ] 能在应用重启后重新连接。
- [ ] 现有 Provider 不受影响。

### 安全

- [ ] 不读取 Grok Token 文件。
- [ ] 不保存 OAuth Token。
- [ ] 不把 OAuth Token 写入日志。
- [ ] 不把小说正文写入默认日志。
- [ ] 不使用 `shell: true`。
- [ ] 不使用 `--always-approve`。
- [ ] 不向 Grok 开放终端。
- [ ] 不向 Grok 开放任意文件读写。
- [ ] 不传递 `XAI_API_KEY`。
- [ ] Permission 请求默认拒绝。

### 质量

- [ ] lint 通过。
- [ ] typecheck 通过。
- [ ] 单元测试通过。
- [ ] 集成测试通过。
- [ ] 构建通过。
- [ ] 无新增高危依赖。
- [ ] 无未处理 Promise rejection。
- [ ] 无子进程泄漏。
- [ ] 无监听器泄漏。
- [ ] 文档完成。

---

## 16. 完成后 Agent 必须提交的实施报告

执行 Agent 完成后应输出：

```markdown
## 实施摘要

### 仓库技术栈
- ...

### 实际修改文件
- ...

### 规格路径映射
- GrokCliResolver → ...
- GrokAcpClient → ...
- GrokProviderAdapter → ...

### 架构决策
- ...

### 安全措施
- ...

### 测试结果
- lint:
- typecheck:
- unit:
- integration:
- build:

### 真实环境验证
- Grok CLI 版本：
- 操作系统：
- 浏览器 OAuth：
- 设备码 OAuth：
- 流式输出：
- 取消：
- 重启恢复：

### 已知限制
- ...

### 回滚方式
- ...
```

---

## 17. 参考实现伪代码

以下仅用于表达协议流程，不要求照抄。

```ts
async function connectGrok(): Promise<GrokConnection> {
  const cli = await resolver.detect();

  const process = await processManager.start({
    executablePath: cli.executablePath,
    args: buildSafeArgs({
      noAutoUpdate: true,
      model: settings.model || "grok-4.5",
      rules: NOVEL_AGENT_RULES,
      disableSubagents: true,
      disableMemory: true,
      disableWebSearch: true,
    }),
    env: buildOAuthOnlyEnvironment(process.env),
  });

  const rpc = new JsonRpcLineTransport(process);

  const init = await rpc.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {
      fs: {
        readTextFile: false,
        writeTextFile: false,
      },
      terminal: false,
    },
    clientInfo: {
      name: "tavo-maker",
      version: APP_VERSION,
    },
  }, GROK_TIMEOUTS.initialize);

  const cachedToken = init.authMethods?.find(
    (method: { id?: string }) => method.id === "cached_token",
  );

  if (!cachedToken) {
    await processManager.stop();
    throw new GrokError(
      "AUTH_REQUIRED",
      "请先使用官方 Grok CLI 完成登录。",
    );
  }

  await rpc.request("authenticate", {
    methodId: "cached_token",
    _meta: { headless: true },
  }, GROK_TIMEOUTS.authenticate);

  return { process, rpc, init };
}
```

```ts
async function generateWithGrok(
  thread: AgentThread,
  context: BuiltNovelContext,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<string> {
  const connection = await connectionManager.getReadyConnection();

  const sessionId = await sessionRegistry.getOrCreate(
    thread.id,
    async () => {
      const result = await connection.rpc.request("session/new", {
        cwd: resolveTrustedProjectDirectory(thread.projectId),
        mcpServers: [],
      }, GROK_TIMEOUTS.sessionNew);

      return result.sessionId;
    },
  );

  let text = "";
  let promptResolved = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;

  const unsubscribe = connection.events.subscribe(
    sessionId,
    (update) => {
      if (
        update.sessionUpdate === "agent_message_chunk" &&
        typeof update.content?.text === "string"
      ) {
        if (signal?.aborted) return;
        text += update.content.text;
        handlers.onDelta(update.content.text);
        if (promptResolved) resetFlushWindow();
      }
    },
  );

  const abort = () => {
    connection.rpc.notify("session/cancel", { sessionId });
  };
  signal?.addEventListener("abort", abort, { once: true });

  try {
    const response = await connection.rpc.request("session/prompt", {
      sessionId,
      prompt: [
        {
          type: "text",
          text: buildPromptEnvelope(context),
        },
      ],
    }, GROK_TIMEOUTS.promptTotal);

    promptResolved = true;
    await waitForChunkQuiescence(500, 2_000);

    handlers.onComplete({
      text,
      stopReason: response.stopReason,
    });

    return text;
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort", abort);
    if (flushTimer) clearTimeout(flushTimer);
  }
}
```

---

## 18. 官方资料

实施时以官方文档和当前安装的 `grok --help` 为准：

1. Grok Build 安装与概览  
   https://docs.x.ai/build/overview

2. Grok CLI Reference  
   https://docs.x.ai/build/cli/reference

3. Grok Headless & Scripting / ACP 示例  
   https://docs.x.ai/build/cli/headless-scripting

4. Grok Enterprise Deployments / OAuth 与网络要求  
   https://docs.x.ai/build/enterprise

5. Agent Client Protocol  
   https://agentclientprotocol.com/

---

## 19. 最终交付定义

完成本规格后，用户应能在 `tavo-maker` 中：

```text
安装官方 Grok CLI
→ 使用官方 OAuth 登录
→ 选择 Grok 4.5
→ 启动小说 Agent 任务
→ 实时看到生成内容
→ 随时停止
→ 安全退出登录
```

同时满足：

```text
OAuth Token 不进入 tavo-maker
Grok 不获得任意终端权限
Grok 不获得任意文件权限
小说数据仍由 tavo-maker 管理
现有 Provider 与写作流程保持兼容
```
