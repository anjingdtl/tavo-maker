# 可选本机模型：Qwen2.5-0.5B-Instruct（Q4_K_M）

## 给作者

Windows x64 完整桌面包自带经过校验的 CPU 运行器，不带模型权重。启动时不会自动下载模型或常驻后台。

1. 「AI 设置」→「本机轻量模型」→「从魔搭下载」。下载约 491.4 MB（468.64 MiB），会显示进度。取消会丢弃本次临时文件；重试是重新下载，不是断点续传。地址固定，失败不会自动切换到海外源。
2. 显示「已下载」时，当前模型仍不变。点「本次启用 Qwen」，校验后等到「本次使用中」。可点「试写一句」，或在小说家「自由续写」写一句指令，再点「续写」。本机试写不需要提供远端凭据。
3. 写作任务结束后点「停用并切回原模型」，或正常退出。重载同一窗口仍是本次会话；退出后再开不会自动启用。进程意外退出不会偷偷把未发出的正文转给远端。

适合取名、短句、构思和轻量润色。0.5B 会重复、误判或漏掉格式约束，不建议用作长篇连续写作、事实核查或复杂修订的唯一模型。使用小模型也不放宽终稿判定。

## 发布与来源

- 权重：[Qwen 官方魔搭仓库](https://modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF)，Apache-2.0；固定 [国内下载地址](https://modelscope.cn/models/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/2e50b77b0eee3083842019e257b74854323d880a/qwen2.5-0.5b-instruct-q4_k_m.gguf)。
- 文件 `qwen2.5-0.5b-instruct-q4_k_m.gguf`，491,400,032 B，SHA-256 `74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db`。文件与许可由 [官方对照页](https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/blob/9217f5db79a29953eb74d5343926648285ec7e67/qwen2.5-0.5b-instruct-q4_k_m.gguf) 复核，应用不从该站下载。实际可达性受网络环境影响。
- 下载由主进程完成，只接收指定魔搭 HTTPS 域名和国内文件 CDN。临时文件在 `userData/local-models/qwen-0.5b/` 下，整文件长度和 SHA-256 一致才改名。启动时复核哈希；若文件损坏，按提示重新下载。网络空闲上限 60 秒、全程上限 30 分钟。
- 推理由 Electron 主进程管理的 llama.cpp CPU 子进程执行，仅绑定 `127.0.0.1` 的动态端口；每次随机认证，关闭 Web UI。每个上下文 16,384 Token，两个槽位。使用完只回收自己的进程。组件许可见 [qwen-licenses.txt](../src/main/qwen-licenses.txt) 及发行目录内的原始许可文本。

## 仅供构建维护者

运行器来自 [llama.cpp b13171 官方发布](https://github.com/ggml-org/llama.cpp/releases/tag/b13171)，Windows CPU x64。此发布页只给维护者参考，不是应用的模型下载链接。将原版 `llama-b13171-bin-win-cpu-x64.zip` 放在仓库外；ZIP SHA-256 为 `5d91f747a77f5418ba825ec7f6b7a51c31fdbada720a51ad6ba3c3982525fbef`。

使用已安装的仓库依赖，在仓库根目录执行一次（替换为实际本机路径）：

```powershell
node scripts/bundle-qwen.cjs "..\llama-b13171-bin-win-cpu-x64.zip"
npm.cmd run build:dir -- --publish never
```

脚本校验原 ZIP，按 [固定文件清单](../src/main/qwen-runtime.json) 提取并校验，不从网络安装。开发目录为 `node_modules/.cache/qwen-runtime-b13171`；源码分发和打包版使用 `resources/qwen-runtime-b13171`。已有该版本时无需重复安装，重建依赖后可能需重新整备。缺失时仍可手写或使用常用模型，但不会白下权重；Windows 打包会明确报告组件缺失，防止发行一个无法推理的版本。不要将 ZIP、运行包、GGUF 或用户目录加入 Git。
