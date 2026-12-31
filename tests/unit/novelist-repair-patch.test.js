const test = require('node:test');
const assert = require('node:assert/strict');
const patch = require('../../src/renderer/novelist-repair-patch.js');

// 测试正文：三段，UTF-16 下标 0-4 / 6-10 / 12-16，换行在 5、11，bodyLen=17。
const body = '第一段内容\n第二段内容\n第三段内容';
const bodyLen = body.length;

test('parse 接受顶层数组与 {patches} 信封，拒绝结构问题且不抛异常', () => {
  const okArray = patch.parse(JSON.stringify([{ start: 6, end: 11, replacement: '重写段' }]));
  assert.equal(okArray.ok, true);
  assert.equal(okArray.patches.length, 1);
  assert.deepEqual(okArray.patches[0], { start: 6, end: 11, replacement: '重写段' });

  const envelope = patch.parse(JSON.stringify({ patches: [{ start: 0, end: 5, replacement: '新开头' }] }));
  assert.equal(envelope.ok, true);

  const broken = patch.parse('not json');
  assert.equal(broken.ok, false);
  assert.deepEqual(broken.errors, ['json_parse']);

  const empty = patch.parse('[]');
  assert.equal(empty.ok, false);
  assert.deepEqual(empty.errors, ['empty_packet']);

  const floatOffset = patch.parse('[{"start":1.5,"end":2,"replacement":"x"}]');
  assert.equal(floatOffset.ok, false);
  assert.deepEqual(floatOffset.errors, ['invalid_offsets@0']);

  const blankReplacement = patch.parse('[{"start":0,"end":1,"replacement":"  "}]');
  assert.equal(blankReplacement.ok, false);
  assert.deepEqual(blankReplacement.errors, ['invalid_replacement@0']);

  const notObject = patch.parse('[5]');
  assert.equal(notObject.ok, false);
  assert.deepEqual(notObject.errors, ['patch_not_object@0']);
});

test('validate 接受合法区间与相邻接缝', () => {
  const valid = patch.validate([{ start: 0, end: 5, replacement: 'A' }, { start: 6, end: 11, replacement: 'B' }], bodyLen, body);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.errors, []);

  // 相邻接缝允许（prev.end === cur.start）；纯 \n 替换会被 trim 判空拒绝，接缝写实际文字。
  const adjacent = patch.validate([{ start: 0, end: 5, replacement: 'A' }, { start: 5, end: 6, replacement: '接' }], bodyLen, body);
  assert.equal(adjacent.ok, true);
});

test('validate 拒绝越界、逆序、重叠、非 SafeInteger', () => {
  const outOfBounds = patch.validate([{ start: 12, end: 20, replacement: 'x' }], bodyLen, body);
  assert.equal(outOfBounds.ok, false);
  assert.deepEqual(outOfBounds.errors, ['out_of_bounds@0']);

  const endBeforeStart = patch.validate([{ start: 7, end: 6, replacement: 'x' }], bodyLen, body);
  assert.equal(endBeforeStart.ok, false);
  assert.deepEqual(endBeforeStart.errors, ['end_before_start@0']);

  const negative = patch.validate([{ start: -1, end: 3, replacement: 'x' }], bodyLen, body);
  assert.equal(negative.ok, false);
  assert.deepEqual(negative.errors, ['start_negative@0']);

  const overlap = patch.validate([{ start: 6, end: 11, replacement: 'x' }, { start: 10, end: 12, replacement: 'y' }], bodyLen, body);
  assert.equal(overlap.ok, false);
  assert.deepEqual(overlap.errors, ['patches_overlap@1']);

  const unsorted = patch.validate([{ start: 6, end: 11, replacement: 'x' }, { start: 0, end: 5, replacement: 'y' }], bodyLen, body);
  assert.equal(unsorted.ok, false);
  assert.deepEqual(unsorted.errors, ['patches_unsorted@1']);

  const floatOffset = patch.validate([{ start: 3.5, end: 5, replacement: 'x' }], bodyLen, body);
  assert.equal(floatOffset.ok, false);
  assert.deepEqual(floatOffset.errors, ['invalid_offsets@0']);

  const badLen = patch.validate([{ start: 0, end: 1, replacement: 'x' }], 1.5, body);
  assert.equal(badLen.ok, false);
  assert.deepEqual(badLen.errors, ['body_len_invalid']);
});

test('零长插入只在段落边界；段内插入被拒，结构模式跳过边界检查', () => {
  // 位置 5：body[5] 是 \n → 边界，允许。位置 6：body[5] 是 \n → 边界，允许。
  assert.equal(patch.isParagraphBoundary(body, 0), true);
  assert.equal(patch.isParagraphBoundary(body, 5), true);
  assert.equal(patch.isParagraphBoundary(body, 6), true);
  assert.equal(patch.isParagraphBoundary(body, bodyLen), true);
  assert.equal(patch.isParagraphBoundary(body, 2), false);

  const atBoundary = patch.validate([{ start: 6, end: 6, replacement: '插入句' }], bodyLen, body);
  assert.equal(atBoundary.ok, true);

  const midParagraph = patch.validate([{ start: 2, end: 2, replacement: 'X' }], bodyLen, body);
  assert.equal(midParagraph.ok, false);
  assert.deepEqual(midParagraph.errors, ['insertion_not_paragraph_boundary@0']);

  // 省略 body 第三参：只做结构校验，边界复验留给带 body 的调用。
  const structural = patch.validate([{ start: 2, end: 2, replacement: 'X' }], bodyLen);
  assert.equal(structural.ok, true);

  // 零长前项同点再插入判重叠。
  const duplicateInsert = patch.validate([
    { start: 6, end: 6, replacement: 'A' },
    { start: 6, end: 6, replacement: 'B' }
  ], bodyLen, body);
  assert.equal(duplicateInsert.ok, false);
  assert.deepEqual(duplicateInsert.errors, ['patches_overlap@1']);
});

test('coverageClosure：相交 patch 覆盖严重 issue 即闭环', () => {
  const issues = [{ id: 'i1', severity: 'blocking', start: 6, end: 11 }];
  const closed = patch.coverageClosure(issues, [{ start: 6, end: 11, replacement: 'X' }]);
  assert.equal(closed.closed, true);
  assert.deepEqual(closed.uncovered, []);

  // 部分相交也算覆盖。
  assert.equal(patch.coverageClosure(issues, [{ start: 0, end: 7, replacement: 'X' }]).closed, true);

  // 无相交 patch → 未覆盖。语义：uncovered 非空时调用方不得进终稿。
  const uncovered = patch.coverageClosure(issues, [{ start: 12, end: 16, replacement: 'X' }]);
  assert.equal(uncovered.closed, false);
  assert.deepEqual(uncovered.uncovered, [issues[0]]);
});

test('纯插入只在 issue 首字符算定点编辑，issue 右端之后的插入不算覆盖', () => {
  const issue = { id: 'i2', severity: 'error', start: 6, end: 11 };
  assert.equal(patch.coverageClosure([issue], [{ start: 6, end: 6, replacement: 'X' }]).closed, true);
  assert.equal(patch.coverageClosure([issue], [{ start: 7, end: 7, replacement: 'X' }]).closed, true);
  const afterEnd = patch.coverageClosure([issue], [{ start: 11, end: 11, replacement: 'X' }]);
  assert.equal(afterEnd.closed, false);
});

test('非严重 issue 与章节级长度 issue 不计入覆盖闭环', () => {
  const minor = patch.coverageClosure([{ id: 'm', severity: 'warning', start: 0, end: 3 }], []);
  assert.equal(minor.closed, true);

  // 章节级长度 issue 走 localLengthRecheck 本地复验（调用方负责），不走 patch 覆盖。
  const lengthIssue = { id: 'len', severity: 'blocking', subtype: patch.LENGTH_ISSUE_SUBTYPE };
  const viaRecheck = patch.coverageClosure([lengthIssue], []);
  assert.equal(viaRecheck.closed, true);
  assert.deepEqual(viaRecheck.uncovered, []);

  // 无可定位区间的严重 issue 无法被任何 patch 覆盖。
  const noRange = patch.coverageClosure([{ id: 'n', severity: 'error' }], [{ start: 0, end: 5, replacement: 'X' }]);
  assert.equal(noRange.closed, false);
  assert.equal(noRange.uncovered.length, 1);
});

test('localLengthRecheck 按非空白字符数复验篇幅区间', () => {
  const recheck = patch.localLengthRecheck(body, { minChars: 12, maxChars: 20 });
  assert.equal(recheck.ok, true);
  assert.equal(recheck.chars, 15);

  const tooLong = patch.localLengthRecheck(body, { minChars: 1, maxChars: 14 });
  assert.equal(tooLong.ok, false);

  const tooShort = patch.localLengthRecheck(body, { minChars: 16, maxChars: 100 });
  assert.equal(tooShort.ok, false);
});

test('apply 按区间倒序应用，非法项 skipped 不抛异常', () => {
  const applied = patch.apply(body, [
    { start: 0, end: 5, replacement: '甲' },
    { start: 6, end: 11, replacement: '乙' }
  ]);
  assert.equal(applied.body, '甲\n乙\n第三段内容');
  assert.equal(applied.applied.length, 2);
  assert.equal(applied.skipped.length, 0);

  const outOfBounds = patch.apply(body, [{ start: 10, end: 30, replacement: 'X' }]);
  assert.equal(outOfBounds.body, body);
  assert.equal(outOfBounds.skipped.length, 1);
  assert.equal(outOfBounds.skipped[0].reason, 'out_of_bounds');

  const blankReplacement = patch.apply(body, [{ start: 0, end: 2, replacement: ' ' }]);
  assert.equal(blankReplacement.skipped[0].reason, 'invalid_replacement');

  const midInsert = patch.apply(body, [{ start: 2, end: 2, replacement: 'X' }]);
  assert.equal(midInsert.skipped[0].reason, 'insertion_not_paragraph_boundary');

  const boundaryInsert = patch.apply(body, [{ start: 6, end: 6, replacement: '插入句' }]);
  assert.equal(boundaryInsert.skipped.length, 0);
  assert.equal(boundaryInsert.body, '第一段内容\n插入句第二段内容\n第三段内容');
});

test('apply 后可用新 body 再 validate 后续插入', () => {
  const first = patch.apply(body, [
    { start: 0, end: 5, replacement: '甲' },
    { start: 6, end: 11, replacement: '乙' }
  ]);
  const nextInsert = { start: 2, end: 2, replacement: '补一句' };
  const recheck = patch.validate([nextInsert], first.body.length, first.body);
  assert.equal(recheck.ok, true);
});

test('确定性：同输入两次一致，乱序输入倒序应用结果相同', () => {
  const patches = [
    { start: 0, end: 5, replacement: '甲' },
    { start: 6, end: 11, replacement: '乙' }
  ];
  const asc = JSON.stringify(patch.apply(body, patches));
  const desc = JSON.stringify(patch.apply(body, patches.slice().reverse()));
  assert.equal(asc, desc);
  assert.equal(JSON.stringify(patch.apply(body, patches)), asc);
  assert.equal(
    JSON.stringify(patch.coverageClosure([{ id: 'i', severity: 'error', start: 6, end: 11 }], patches)),
    JSON.stringify(patch.coverageClosure([{ id: 'i', severity: 'error', start: 6, end: 11 }], patches))
  );
});

test('parse → validate → apply → coverageClosure 全链路闭环', () => {
  const packet = JSON.stringify([{ start: 6, end: 11, replacement: '第二段重写' }]);
  const parsed = patch.parse(packet);
  assert.equal(parsed.ok, true);
  const validated = patch.validate(parsed.patches, bodyLen, body);
  assert.equal(validated.ok, true);
  const result = patch.apply(body, parsed.patches);
  assert.equal(result.body, '第一段内容\n第二段重写\n第三段内容');
  const closure = patch.coverageClosure(
    [
      { id: 'i1', severity: 'blocking', start: 6, end: 11 },
      { id: 'i2', severity: 'blocking', subtype: patch.LENGTH_ISSUE_SUBTYPE }
    ],
    parsed.patches
  );
  assert.equal(closure.closed, true);
  const recheck = patch.localLengthRecheck(result.body, { minChars: 12, maxChars: 20 });
  assert.equal(recheck.ok, true);
});
