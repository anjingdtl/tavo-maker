# 规格模块 → 实际文件映射

编制日期：2026-07-17  
目标：`tavo-maker 接入 Grok 官方 CLI（OAuth + ACP）改造规格.md`

## 仓库技术栈（Phase 0 审计）

| 项 | 实际 |
|----|------|
| 应用框架 | Electron 35 + 纯静态 HTML/CSS/JS |
| 主进程入口 | `src/main/main.js` |
| 渲染进程入口 | `index.html` + `src/renderer/app.js` / `novelist.js` / `ui.js` |
| Provider 抽象 | **原无**；原为 `callLLM` / `callLLMStream` 直连 OpenAI 兼容 API |
| Agent 调度 | `src/renderer/novelist.js`（小说家）+ `app.js` AI 优化 |
| 流式事件 | 原 SSE `fetch` stream；Grok 走 IPC `grok:stream-event` |
| 配置存储 | `localStorage` key `tavo-llm-config` |
| 安全存储 | 无（API Key 明文 localStorage；Grok Token 不进应用） |
| IPC/RPC | **原无**；新增 preload + `ipcMain.handle` |
| 日志 | 主进程 `console` + redactor；`TAVO_GROK_DEBUG` |
| 测试框架 | 原无；新增 Node.js 内置 `node:test` |
| 构建 | `npm run build` / `build:dir` |
| 校验 | `npm test` |

## 规格逻辑模块 → 实际路径

| 规格模块 | 实际路径 |
|----------|----------|
| GrokCliResolver | `src/main/grok/resolver.js` |
| GrokLoginService | `src/main/grok/login-service.js` |
| GrokAcpProcessManager | `src/main/grok/process-manager.js` |
| JsonRpcLineTransport | `src/main/grok/jsonrpc-transport.js` |
| GrokAcpClient | `src/main/grok/acp-client.js` |
| GrokProviderAdapter | `src/main/grok/provider-service.js` + 渲染层 `callGrokLLM` / `callLLMStream` 路由 |
| GrokSessionRegistry | `src/main/grok/session-registry.js` |
| GrokPermissionBroker | `src/main/grok/permission-broker.js` |
| 环境变量清理 | `src/main/grok/env.js` |
| 日志脱敏 | `src/main/grok/redactor.js` |
| 错误码 | `src/main/grok/errors.js` + `constants.js` |
| IPC 注册 | `src/main/grok/index.js` |
| Preload 桥 | `src/preload/preload.js` |
| UI 设置卡片 | `index.html`（AI 设置弹窗）+ `app.js` + `ui.js` + `styles.css` |
| Fake Grok CLI | `tests/fixtures/fake-grok-cli.js` |
| 单元测试 | `tests/unit/*.test.js` |
| 集成测试 | `tests/integration/grok-provider.test.js` |
| 用户文档 | `docs/GROK_CLI.md` |

## 适配说明

1. **无既有 Provider 接口**：在 `callLLM` / `callLLMStream` 增加 `provider === 'grok_cli'` 分支，避免平行第二套小说流程。
2. **原无 preload**：新增受限 `window.tavoGrok` API；`spawn` 仅在主进程。
3. **配置**：扩展 `tavo-llm-config` JSON，默认 `provider: openai_compat`，Grok 默认关闭。
4. **cwd**：ACP `session/new` 使用 `app.getPath('userData')` 受控目录，不接受用户 Prompt 中的任意路径。
5. **`--no-auto-update`**：始终尝试传入；CLI 若不识别则通常忽略（0.2.102 实测可带该参数启动 version）。
6. **可选 flags**：按 `grok --help` 解析结果附加；缺失不导致 Provider 永久不可用。
