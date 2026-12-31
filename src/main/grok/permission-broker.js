'use strict';

const { diag } = require('./redactor');

/**
 * Fail-closed permission broker for V1.
 * Denies fs / terminal / session permission requests.
 */
class GrokPermissionBroker {
  constructor(options = {}) {
    this.logger = options.logger || (() => {});
    this.events = [];
  }

  /**
   * Handle agent→client requests.
   * @param {string} method
   * @param {unknown} params
   * @returns {unknown | { __error: { code: number, message: string } }}
   */
  handle(method, params) {
    const name = String(method || '');

    if (name === 'session/request_permission') {
      this._record('session/request_permission', params);
      // ACP-style: return cancelled / rejected outcome without approving tools
      return {
        outcome: { outcome: 'cancelled' },
      };
    }

    if (
      name === 'fs/read_text_file' ||
      name === 'fs/write_text_file' ||
      name.startsWith('fs/') ||
      name.startsWith('terminal/')
    ) {
      this._record(name, params);
      return {
        __error: {
          code: -32000,
          message: 'PERMISSION_DENIED: tavo-maker V1 does not allow this capability',
        },
      };
    }

    // Unknown high-privilege-looking methods: method not found (not hang)
    if (looksPrivileged(name)) {
      this._record(name, params);
      return {
        __error: {
          code: -32601,
          message: 'Method not found',
        },
      };
    }

    return {
      __error: {
        code: -32601,
        message: 'Method not found',
      },
    };
  }

  _record(method, params) {
    const entry = {
      at: Date.now(),
      method,
      // never log full paths/content
      meta: diag({
        method,
        keys: params && typeof params === 'object' ? Object.keys(params).slice(0, 20) : [],
      }),
    };
    this.events.push(entry);
    if (this.events.length > 100) this.events.shift();
    this.logger('warn', 'permission_denied', entry.meta);
  }

  getEvents() {
    return this.events.slice();
  }
}

function looksPrivileged(method) {
  return /permission|terminal|fs\/|shell|exec|file|write|read/i.test(method);
}

module.exports = {
  GrokPermissionBroker,
};
