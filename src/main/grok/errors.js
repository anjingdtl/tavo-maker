'use strict';

const { ERROR_MESSAGES } = require('./constants');

class GrokError extends Error {
  /**
   * @param {string} code
   * @param {string} [message]
   * @param {{ cause?: unknown, details?: unknown }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message || ERROR_MESSAGES[code] || ERROR_MESSAGES.UNKNOWN);
    this.name = 'GrokError';
    this.code = code || 'UNKNOWN';
    this.details = opts.details;
    if (opts.cause !== undefined) this.cause = opts.cause;
  }

  toJSON() {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
    };
  }
}

function isGrokError(err) {
  return err instanceof GrokError || (err && err.name === 'GrokError' && err.code);
}

function toIpcError(err) {
  if (isGrokError(err)) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'UNKNOWN',
    message: err && err.message ? String(err.message) : ERROR_MESSAGES.UNKNOWN,
  };
}

module.exports = {
  GrokError,
  isGrokError,
  toIpcError,
};
