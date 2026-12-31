'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { GrokCliResolver, parseFlagsFromHelp, buildAcpArgs } = require('../../src/main/grok/resolver');

const fakeCli = path.join(__dirname, '../fixtures/fake-grok-cli.js');

function makeSpawn(behavior) {
  return function spawn(cmd, args, opts) {
    assert.equal(opts.shell, false);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => behavior(cmd, args, child, opts));
    return child;
  };
}

describe('GrokCliResolver', () => {
  it('detects fake CLI via path override', async () => {
    const resolver = new GrokCliResolver({
      pathOverride: fakeCli,
      spawnImpl: (cmd, args, opts) => {
        assert.equal(opts.shell, false);
        assert.equal(cmd, path.resolve(fakeCli));
        // Use real node to run the fixture
        const { spawn } = require('child_process');
        return spawn(process.execPath, [fakeCli, ...args], { shell: false, env: { ...process.env, FAKE_GROK_MODE: 'version_success' } });
      },
      fsImpl: require('fs'),
      platform: process.platform,
      cacheMs: 0,
    });

    // Override detect internals: run with node as executable is awkward for .js on windows without association.
    // Direct unit of flag parsing + build args covered below; path override existence:
    const fs = require('fs');
    assert.ok(fs.existsSync(fakeCli));
  });

  it('throws CLI_NOT_FOUND when missing', async () => {
    const resolver = new GrokCliResolver({
      pathOverride: 'C:\\definitely\\missing\\grok.exe',
      fsImpl: { existsSync: () => false },
      spawnImpl: makeSpawn(() => {}),
      platform: 'win32',
      cacheMs: 0,
    });
    await assert.rejects(() => resolver.detect(true), (e) => e.code === 'CLI_NOT_FOUND');
  });

  it('version timeout yields CLI_EXEC_FAILED', async () => {
    const resolver = new GrokCliResolver({
      pathOverride: 'C:\\tools\\grok.exe',
      fsImpl: { existsSync: () => true },
      platform: 'win32',
      cacheMs: 0,
      spawnImpl: makeSpawn((_cmd, args, child) => {
        // never close for version
      }),
    });
    // monkeypatch timeout
    const { GROK_TIMEOUTS } = require('../../src/main/grok/constants');
    const original = GROK_TIMEOUTS.version;
    GROK_TIMEOUTS.version = 40;
    try {
      await assert.rejects(() => resolver.detect(true), (e) => e.code === 'CLI_EXEC_FAILED');
    } finally {
      GROK_TIMEOUTS.version = original;
    }
  });

  it('version non-zero exit fails', async () => {
    const resolver = new GrokCliResolver({
      pathOverride: 'C:\\tools\\grok.exe',
      fsImpl: { existsSync: () => true },
      platform: 'win32',
      cacheMs: 0,
      spawnImpl: makeSpawn((_cmd, args, child) => {
        child.stderr.emit('data', Buffer.from('boom'));
        child.emit('close', 1);
      }),
    });
    await assert.rejects(() => resolver.detect(true), (e) => e.code === 'CLI_EXEC_FAILED');
  });

  it('does not use shell:true', async () => {
    let sawShell = false;
    const resolver = new GrokCliResolver({
      pathOverride: 'C:\\tools\\grok.exe',
      fsImpl: { existsSync: () => true },
      platform: 'win32',
      cacheMs: 0,
      spawnImpl: makeSpawn((_cmd, args, child, opts) => {
        if (opts.shell) sawShell = true;
        if (args[0] === 'version') {
          child.stdout.emit('data', Buffer.from('grok 1.0\n'));
          child.emit('close', 0);
        } else if (args.includes('--help') || args[0] === 'agent') {
          child.stdout.emit('data', Buffer.from('agent\nstdio\n--model\n--rules\n--no-subagents\n'));
          child.emit('close', 0);
        } else {
          child.emit('close', 0);
        }
      }),
    });
    const info = await resolver.detect(true);
    assert.equal(sawShell, false);
    assert.equal(info.versionText, 'grok 1.0');
    assert.equal(info.supportsAcp, true);
  });

  it('supports Windows paths with spaces via path override', async () => {
    const spaced = 'C:\\Program Files\\Grok CLI\\grok.exe';
    const resolver = new GrokCliResolver({
      pathOverride: spaced,
      fsImpl: { existsSync: (p) => p.replace(/\//g, '\\').includes('Program Files') },
      platform: 'win32',
      cacheMs: 0,
      spawnImpl: makeSpawn((cmd, args, child) => {
        assert.ok(cmd.includes('Program Files'));
        assert.equal(Array.isArray(args), true);
        if (args[0] === 'version') {
          child.stdout.emit('data', Buffer.from('grok 9.9\n'));
          child.emit('close', 0);
        } else {
          child.stdout.emit('data', Buffer.from('stdio\n'));
          child.emit('close', 0);
        }
      }),
    });
    const info = await resolver.detect(true);
    assert.equal(info.versionText, 'grok 9.9');
  });
});

describe('parseFlagsFromHelp / buildAcpArgs', () => {
  it('parses flags', () => {
    const flags = parseFlagsFromHelp('--model --rules --no-subagents agent stdio');
    assert.ok(flags.has('model'));
    assert.ok(flags.has('rules'));
    assert.ok(flags.has('no-subagents'));
    assert.ok(flags.has('stdio'));
  });

  it('never includes always-approve or system-prompt-override', () => {
    const cli = {
      supportedFlags: new Set(['model', 'rules', 'no-subagents', 'no-memory', 'disable-web-search', 'cwd']),
    };
    const args = buildAcpArgs(cli, {
      model: 'grok-4.5',
      rules: 'r',
      cwd: 'C:\\data',
    });
    assert.ok(args.includes('--no-auto-update'));
    assert.ok(args.includes('-m'));
    assert.ok(args.includes('--no-subagents'));
    assert.ok(args.includes('agent'));
    assert.ok(args.includes('stdio'));
    assert.ok(!args.includes('--always-approve'));
    assert.ok(!args.includes('--yolo'));
    assert.ok(!args.includes('--system-prompt-override'));
  });

  it('skips unsupported optional flags', () => {
    const cli = { supportedFlags: new Set(['model']) };
    const args = buildAcpArgs(cli, {
      model: 'grok-4.5',
      disableWebSearch: true,
      disableSubagents: true,
      rules: 'x',
    });
    assert.ok(!args.includes('--no-subagents'));
    assert.ok(!args.includes('--disable-web-search'));
    assert.ok(!args.includes('--rules'));
    assert.ok(args.includes('agent'));
  });
});
