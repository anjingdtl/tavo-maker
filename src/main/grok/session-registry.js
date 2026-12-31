'use strict';

/**
 * Maps tavo-maker agentThreadId ↔ Grok sessionId.
 * Never stores OAuth tokens.
 */
class GrokSessionRegistry {
  constructor() {
    /** @type {Map<string, { provider: string, projectId: string, agentThreadId: string, grokSessionId: string, cliVersion: string, createdAt: number, lastUsedAt: number, restorable: boolean, busy: boolean }>} */
    this._byThread = new Map();
    /** @type {Map<string, string>} sessionId → threadId */
    this._bySession = new Map();
  }

  get(agentThreadId) {
    return this._byThread.get(agentThreadId) || null;
  }

  getBySession(sessionId) {
    const threadId = this._bySession.get(sessionId);
    return threadId ? this._byThread.get(threadId) || null : null;
  }

  bind(binding) {
    const record = {
      provider: 'grok_cli',
      projectId: binding.projectId || '',
      agentThreadId: binding.agentThreadId,
      grokSessionId: binding.grokSessionId,
      cliVersion: binding.cliVersion || '',
      createdAt: binding.createdAt || Date.now(),
      lastUsedAt: Date.now(),
      restorable: binding.restorable !== false,
      busy: false,
    };
    this._byThread.set(record.agentThreadId, record);
    this._bySession.set(record.grokSessionId, record.agentThreadId);
    return record;
  }

  touch(agentThreadId) {
    const rec = this._byThread.get(agentThreadId);
    if (rec) rec.lastUsedAt = Date.now();
  }

  setBusy(agentThreadId, busy) {
    const rec = this._byThread.get(agentThreadId);
    if (rec) rec.busy = !!busy;
  }

  isBusy(agentThreadId) {
    const rec = this._byThread.get(agentThreadId);
    return !!(rec && rec.busy);
  }

  markUnrestorable() {
    for (const rec of this._byThread.values()) {
      rec.restorable = false;
    }
  }

  clearThread(agentThreadId) {
    const rec = this._byThread.get(agentThreadId);
    if (!rec) return;
    this._bySession.delete(rec.grokSessionId);
    this._byThread.delete(agentThreadId);
  }

  clearAll() {
    this._byThread.clear();
    this._bySession.clear();
  }

  /** Serializable snapshot without secrets */
  toJSON() {
    return Array.from(this._byThread.values()).map((r) => ({
      provider: r.provider,
      projectId: r.projectId,
      agentThreadId: r.agentThreadId,
      grokSessionId: r.grokSessionId,
      cliVersion: r.cliVersion,
      createdAt: r.createdAt,
      lastUsedAt: r.lastUsedAt,
      restorable: r.restorable,
    }));
  }
}

module.exports = {
  GrokSessionRegistry,
};
