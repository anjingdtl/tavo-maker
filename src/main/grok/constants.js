'use strict';

const APP_NAME = 'tavo-maker';
const APP_VERSION = require('../../../package.json').version;

const DEFAULT_MODEL = 'grok-4.5';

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
  detectCacheMs: 30_000,
  quiescenceMs: 400,
  maxFlushMs: 2_000,
  maxLineBytes: 12 * 1024 * 1024,
};

const NOVEL_AGENT_RULES = [
  '你是 tavo-maker 的小说创作推理与文本生成后端。',
  '严格依据客户端提供的小说设定、角色卡、世界观、章节上下文和用户要求工作。',
  '默认输出可直接进入小说工作流的文本，不要自行操作用户文件、终端或外部系统。',
  '不要假设你能读取客户端未提供的资料。',
  '保持角色名称、专有名词、叙事人称、时态和文风一致。',
  '当要求返回正文时，不输出实现说明、工具操作计划或代码修改建议。',
].join('\n');

const DEFAULT_GROK_CONFIG = {
  provider: 'openai_compat',
  enabled: false,
  executablePath: '',
  model: DEFAULT_MODEL,
  reasoningEffort: '',
  browserLoginEnabled: true,
  deviceLoginEnabled: true,
  disableWebSearch: true,
  disableSubagents: true,
  disableMemory: true,
  requestTimeoutMs: GROK_TIMEOUTS.promptTotal,
  idleTimeoutMs: GROK_TIMEOUTS.promptIdle,
};

const INSTALL_HINTS = {
  windows: 'irm https://x.ai/cli/install.ps1 | iex',
  unix: 'curl -fsSL https://x.ai/cli/install.sh | bash',
  npm: 'npm install -g @xai-official/grok',
  docsUrl: 'https://docs.x.ai/build/overview',
};

const ERROR_MESSAGES = {
  CLI_NOT_FOUND: '未检测到官方 Grok CLI，请先安装后重新检测。',
  CLI_EXEC_FAILED: '无法执行 Grok CLI，请检查路径与权限。',
  CLI_UNSUPPORTED: '当前 Grok CLI 版本不支持所需能力，请更新 CLI。',
  AUTH_REQUIRED: 'Grok 尚未登录，请使用浏览器登录或设备码登录。',
  AUTH_FAILED: 'Grok 登录状态无效，请重新登录。',
  AUTH_CANCELLED: '已取消登录。',
  ACP_START_FAILED: '无法启动 Grok ACP 进程。',
  ACP_INIT_FAILED: 'Grok ACP 初始化失败。',
  ACP_PROTOCOL_MISMATCH: '当前 Grok CLI 与应用协议不兼容，请更新 CLI 或应用。',
  ACP_PROTOCOL_ERROR: 'Grok ACP 协议错误。',
  ACP_MALFORMED_MESSAGE: '收到无法解析的 Grok 协议消息。',
  ACP_PROCESS_EXITED: 'Grok 后台进程已退出，应用将尝试重新连接一次。',
  SESSION_CREATE_FAILED: '无法创建 Grok 会话。',
  SESSION_NOT_FOUND: 'Grok 会话不存在或已失效。',
  MODEL_UNAVAILABLE: '所选 Grok 模型不可用。',
  PROMPT_FAILED: 'Grok 生成失败。',
  PROMPT_IDLE_TIMEOUT: 'Grok 长时间没有返回新内容，请检查网络后重试。',
  PROMPT_TOTAL_TIMEOUT: '本次生成超过允许时长，已停止。',
  PROMPT_CANCELLED: '已停止生成。',
  PERMISSION_DENIED: 'Grok 请求了当前版本未开放的系统权限，已拒绝。',
  NETWORK_UNAVAILABLE: '网络不可用，无法连接 Grok 服务。',
  UNKNOWN: '发生未知错误。',
};

module.exports = {
  APP_NAME,
  APP_VERSION,
  DEFAULT_MODEL,
  GROK_TIMEOUTS,
  NOVEL_AGENT_RULES,
  DEFAULT_GROK_CONFIG,
  INSTALL_HINTS,
  ERROR_MESSAGES,
};
