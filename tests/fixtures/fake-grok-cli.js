#!/usr/bin/env node
'use strict';

/**
 * Fake Grok CLI for automated tests (no network).
 *
 * Modes via env FAKE_GROK_MODE:
 *   version_success | help_success | login_success | login_failure
 *   device_auth_success | oauth_missing | acp_happy_path
 *   acp_chunked_stdout | acp_malformed_json | acp_unknown_notification
 *   acp_permission_request | acp_prompt_error | acp_hang_initialize
 *   acp_hang_prompt | acp_exit_during_prompt | acp_late_chunk_after_cancel
 */

const mode = process.env.FAKE_GROK_MODE || 'acp_happy_path';
const args = process.argv.slice(2);

function writeOut(s) {
  process.stdout.write(s);
}
function writeErr(s) {
  process.stderr.write(s);
}
function line(obj) {
  writeOut(JSON.stringify(obj) + '\n');
}

// version
if (args[0] === 'version' || args.includes('--version')) {
  if (mode === 'version_fail') {
    writeErr('version failed\n');
    process.exit(1);
  }
  writeOut('grok 0.0.0-fake (test)\n');
  process.exit(0);
}

// help
if (args.includes('--help') || args[0] === 'help') {
  writeOut(`
Grok Build TUI (fake)
Usage: grok [OPTIONS] [COMMAND]
Options:
  --no-auto-update
  -m, --model <MODEL>
  --cwd <CWD>
  --rules <RULES>
  --no-subagents
  --no-memory
  --disable-web-search
  --reasoning-effort <EFFORT>
Commands:
  agent        Run Grok without the interactive UI
  login        Sign in to Grok
  logout       Sign out
  models       List models
`);
  process.exit(0);
}

if (args[0] === 'agent' && (args[1] === '--help' || args.includes('--help'))) {
  writeOut(`
Usage: grok agent [OPTIONS] [COMMAND]
Commands:
  stdio     Run the agent over stdio
`);
  process.exit(0);
}

// login
if (args[0] === 'login') {
  if (mode === 'login_failure') {
    writeErr('login failed\n');
    process.exit(1);
  }
  if (args.includes('--device-auth')) {
    writeOut('To sign in, visit https://example.test/device\n');
    writeOut('Enter code: ABCD-1234\n');
    writeOut('Waiting for authorization...\n');
    if (mode === 'device_auth_success' || mode === 'login_success' || mode === 'acp_happy_path') {
      setTimeout(() => {
        writeOut('Login successful\n');
        process.exit(0);
      }, 30);
      return;
    }
  }
  writeOut('Opening browser for login...\n');
  setTimeout(() => {
    writeOut('Login successful\n');
    process.exit(0);
  }, 20);
  return;
}

// logout
if (args[0] === 'logout') {
  writeOut('Logged out\n');
  process.exit(0);
}

// agent stdio
const isStdio = args.includes('stdio') || (args[0] === 'agent' && args[1] === 'stdio');
if (isStdio) {
  runAcp(mode);
} else {
  writeErr(`fake-grok-cli: unknown args ${args.join(' ')}\n`);
  process.exit(2);
}

function runAcp(modeName) {
  let buf = '';
  let sessionId = 'sess-fake-1';
  let cancelled = false;
  let authMethods;

  if (modeName === 'oauth_missing') {
    authMethods = [{ id: 'xai.api_key', name: 'API Key' }];
  } else {
    authMethods = [
      { id: 'cached_token', name: 'Cached OAuth Token' },
      { id: 'xai.api_key', name: 'API Key' },
    ];
  }

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 1);
      if (!raw.trim()) continue;
      handleMessage(raw);
    }
  });

  function handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const { id, method, params } = msg;

    if (method === 'initialize') {
      if (modeName === 'acp_hang_initialize') {
        return; // never respond
      }
      line({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'fake-grok', version: '0.0.0-fake' },
          agentCapabilities: { loadSession: false },
          authMethods,
        },
      });
      if (modeName === 'acp_unknown_notification') {
        line({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: 'pre',
            update: { sessionUpdate: 'totally_unknown_kind', foo: 1 },
          },
        });
      }
      return;
    }

    if (method === 'authenticate') {
      if (params && params.methodId === 'xai.api_key') {
        line({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'API key auth not allowed in fake oauth-only tests' },
        });
        return;
      }
      if (params && params.methodId === 'cached_token') {
        if (modeName === 'oauth_missing') {
          line({
            jsonrpc: '2.0',
            id,
            error: { code: -32000, message: 'cached_token not available' },
          });
          return;
        }
        line({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      line({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: 'unsupported auth method' },
      });
      return;
    }

    if (method === 'session/new') {
      sessionId = 'sess-fake-' + Date.now();
      line({ jsonrpc: '2.0', id, result: { sessionId } });
      return;
    }

    if (method === 'session/cancel') {
      cancelled = true;
      // notification — no response required; optionally still send nothing
      return;
    }

    if (method === 'session/prompt') {
      if (modeName === 'acp_hang_prompt') {
        return;
      }
      if (modeName === 'acp_prompt_error') {
        line({
          jsonrpc: '2.0',
          id,
          error: { code: -32000, message: 'prompt failed deliberately' },
        });
        return;
      }

      if (modeName === 'acp_permission_request') {
        // agent → client request
        line({
          jsonrpc: '2.0',
          id: 9001,
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { title: 'run shell', kind: 'execute' },
          },
        });
        // also try fs
        line({
          jsonrpc: '2.0',
          id: 9002,
          method: 'fs/read_text_file',
          params: { path: '/etc/passwd' },
        });
      }

      if (modeName === 'acp_exit_during_prompt') {
        line({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { text: 'partial' },
            },
          },
        });
        setTimeout(() => process.exit(99), 20);
        return;
      }

      const chunks = modeName === 'acp_chunked_stdout'
        ? ['你', '好', '，', '这是', '流式', '小说', '片段。']
        : ['Grok 连接成功', '——', '续写正文示例。'];

      let i = 0;
      const sendNext = () => {
        if (cancelled && modeName === 'acp_late_chunk_after_cancel') {
          // send late chunk then respond
          line({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { text: 'LATE_AFTER_CANCEL' },
              },
            },
          });
          line({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
          return;
        }
        if (cancelled) {
          line({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
          return;
        }
        if (i < chunks.length) {
          const text = chunks[i++];
          if (modeName === 'acp_chunked_stdout') {
            // split JSON across multiple writes to simulate partial TCP-like chunks
            const payload = JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { text },
                },
              },
            }) + '\n';
            const mid = Math.floor(payload.length / 2);
            writeOut(payload.slice(0, mid));
            setTimeout(() => {
              writeOut(payload.slice(mid));
              setTimeout(sendNext, 5);
            }, 5);
          } else {
            if (modeName === 'acp_malformed_json' && i === 2) {
              writeOut('{not-json\n');
            }
            line({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { text },
                },
              },
            });
            setTimeout(sendNext, 5);
          }
        } else {
          line({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
        }
      };
      setTimeout(sendNext, 10);
      return;
    }

    // unknown request from client
    if (id != null && method) {
      line({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Method not found' },
      });
    }
  }
}
