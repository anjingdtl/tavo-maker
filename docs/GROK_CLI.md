# Grok 官方 CLI（OAuth + ACP）接入说明

## 概述

Tavo Maker 支持通过 **官方 Grok CLI** 接入 Grok，作为小说 Agent / AI 的后端：

- 认证：官方 `grok login` / `grok login --device-auth`（OAuth）
- 通信：`grok agent stdio`（ACP JSON-RPC / NDJSON）
- 认证方式：仅 `cached_token`（不使用 API Key）
- Token：由官方 CLI 管理；**tavo-maker 不读取、不保存 OAuth Token**

默认 Provider 仍是「OpenAI 兼容 API」，现有流程不受影响。

## 安装 Grok CLI

应用**不会**自动执行远程安装脚本。请自行安装后在设置中「重新检测」。

### Windows（PowerShell）

```powershell
irm https://x.ai/cli/install.ps1 | iex
```

### macOS / Linux / WSL

```bash
curl -fsSL https://x.ai/cli/install.sh | bash
```

### npm（可选）

```bash
npm install -g @xai-official/grok
```

官方文档：https://docs.x.ai/build/overview

## 在 Tavo Maker 中使用

1. 打开 **AI 设置**
2. Provider 选择 **Grok（官方 CLI OAuth）**
3. 点击 **重新检测**，确认 CLI 已安装
4. 使用 **浏览器登录** 或 **设备码登录**
5. 可选填写模型（默认 `grok-4.5`）
6. 点击 **测试连接**
7. **保存设置** 后即可在角色卡 AI 优化与小说家中使用

## 隐私与安全

- OAuth Token 仅由官方 Grok CLI 管理
- 应用不读取 `~/.grok` 中的凭据文件
- 应用配置 / localStorage / 诊断日志中不保存 Token
- 小说正文默认不会写入诊断日志
- V1 不向 Grok 开放终端或任意文件读写
- 不会使用 `--always-approve` / `--yolo`
- 子进程环境会剥离 `XAI_API_KEY` 等模型密钥，强制 OAuth-only

小说上下文会发送到你已登录的 Grok 云端服务。企业网络需允许访问 xAI 官方认证与推理域名。

## 故障排查

| 现象 | 处理 |
|------|------|
| 未安装 | 按上方命令安装 CLI 后重新检测 |
| 未登录 / AUTH_REQUIRED | 浏览器或设备码登录 |
| 登录失效 | 重新登录；或 CLI 侧 `grok logout` 后再登 |
| 版本不兼容 | 更新 Grok CLI：`grok update` |
| 连接异常 | 查看「高级诊断」；确认网络；重启应用 |
| 生成卡住 | 点停止；检查网络；重启应用 |

## 回滚

1. AI 设置 → Provider 改回 **OpenAI 兼容 API**
2. 保存设置

或删除 localStorage 键 `tavo-llm-config` 中的 `provider: "grok_cli"`（默认即关闭 Grok）。

## 开发与测试

```bash
npm test
```

测试使用 `tests/fixtures/fake-grok-cli.js`，**不访问真实 xAI 网络**，不读取本机 OAuth。

## 已验证 CLI（实施时）

- Windows 11
- `grok 0.2.102`（以你本机 `grok version` 为准）
