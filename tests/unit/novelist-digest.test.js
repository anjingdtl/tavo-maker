const test = require('node:test');
const assert = require('node:assert/strict');
const digest = require('../../src/renderer/novelist-digest.js');

test('stableStringify sorts keys and is byte-stable', () => {
  const a = digest.stableStringify({ b: 1, a: 2, c: { z: 1, y: [3, 2] } });
  const b = digest.stableStringify({ c: { y: [3, 2], z: 1 }, a: 2, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":2,"b":1,"c":{"y":[3,2],"z":1}}');
});

test('stableStringify survives cycles and drops undefined', () => {
  const obj = { a: 1, b: undefined };
  obj.self = obj;
  const out = digest.stableStringify(obj);
  assert.ok(out.includes('[cycle]'));
  assert.ok(!out.includes('"b"'));
});

test('hash32 is deterministic and unsigned', () => {
  const h1 = digest.hash32('tavo');
  assert.equal(h1, digest.hash32('tavo'));
  assert.ok(h1 >= 0 && h1 <= 0xffffffff);
});

test('fingerprintOf ignores key order but reacts to values', () => {
  const f1 = digest.fingerprintOf({ a: 1, b: 2 });
  const f2 = digest.fingerprintOf({ b: 2, a: 1 });
  assert.equal(f1, f2);
  assert.notEqual(f1, digest.fingerprintOf({ a: 1, b: 3 }));
});

test('driftCheck reports drift only on mismatch', () => {
  assert.equal(digest.driftCheck('x', 'x').drift, false);
  const d = digest.driftCheck('x', 'y');
  assert.equal(d.drift, true);
  assert.equal(d.expected, 'x');
  assert.equal(d.actual, 'y');
});

test('cjkCount and tokenEstimate use the shared token rule', () => {
  assert.equal(digest.cjkCount('你好世界'), 4);
  assert.equal(digest.tokenEstimate('你好世界'), 4);
  assert.equal(digest.tokenEstimate('abcd'), 1);
  assert.equal(digest.tokenEstimate('你好abcd'), 3);
});
