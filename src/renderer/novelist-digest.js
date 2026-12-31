// TavoDigest：稳定序列化与指纹（漂移检测），供弹性预算/冻结上下文/批量锚点使用。
// 纯函数，无依赖；确定性：同输入字节级同输出。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.TavoDigest = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MAX_DEPTH = 12;

  // 键排序的稳定序列化：Map/Set 转数组并排序，循环引用安全标记。
  function stableStringify(value, depth, seen) {
    if (depth > MAX_DEPTH) return '"[depth]"';
    if (value === undefined) return 'null';
    if (value === null) return 'null';
    const type = typeof value;
    if (type === 'number') {
      return Number.isFinite(value) ? String(value) : 'null';
    }
    if (type === 'string') return JSON.stringify(value);
    if (type === 'boolean') return value ? 'true' : 'false';
    if (type !== 'object') return 'null';
    seen = seen || new Set();
    if (seen.has(value)) return '"[cycle]"';
    seen.add(value);
    if (Array.isArray(value)) {
      return '[' + value.map(v => stableStringify(v, depth + 1, seen)).join(',') + ']';
    }
    const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
    const parts = keys.map(k => JSON.stringify(k) + ':' + stableStringify(value[k], depth + 1, seen));
    return '{' + parts.join(',') + '}';
  }

  // djb2 32 位哈希（无随机、无时间源）。
  function hash32(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) {
      h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
    }
    return h >>> 0;
  }

  function fingerprintOf(obj) {
    return hash32(stableStringify(obj)).toString(36);
  }

  function driftCheck(expected, actual) {
    return { drift: String(expected) !== String(actual), expected, actual };
  }

  function cjkCount(text) {
    const s = String(text == null ? '' : text);
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0x4e00 && c <= 0x9fff) n++;
    }
    return n;
  }

  // token 估算统一口径：汉字按 1 token，其余字符按 4 字符 1 token。
  function tokenEstimate(text) {
    const s = String(text == null ? '' : text);
    const cjk = cjkCount(s);
    return cjk + Math.ceil((s.length - cjk) / 4);
  }

  return { stableStringify, hash32, fingerprintOf, driftCheck, cjkCount, tokenEstimate };
});
