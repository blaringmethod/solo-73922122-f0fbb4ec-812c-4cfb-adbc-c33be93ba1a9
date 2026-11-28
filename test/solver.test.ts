import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve, buildTransitions, evaluateProof, type SolverInput } from '../src/solver.ts';

function base(partial: Partial<SolverInput>): SolverInput {
  return {
    n: 6,
    linesPerPage: 2,
    order: [1, 2, 3, 4, 5, 6],
    rests: [0, 0, 0, 0, 0],
    turnBeats: 4,
    ...partial,
  };
}

test('顺序进行、无跳转：最紧分组且组数最少', () => {
  const r = solve(base({}));
  assert.equal(r.ok, true);
  assert.equal(r.proof!.groups, 2); // 6 行，每组上限 4
  assert.deepEqual(r.proof!.groupLines, [[1, 2, 3, 4], [5, 6]]);
  assert.equal(r.proof!.allOk, true);
  // 第二组只有 2 行：左页 2 行，右页留空
  assert.equal(r.proof!.spreads[1].right.blank, true);
  assert.equal(r.proof!.jumps.length, 0);
});

test('顺序进行步被识别为非跳转，零休止也可跨组', () => {
  const t = buildTransitions(base({ order: [1, 2, 3], rests: [0, 0] }));
  assert.deepEqual(t.map((x) => x.sequential), [true, true]);
});

test('同组约束与容量共同决定组数（Kmin=3 的可解构造）', () => {
  // n=9、cap=4，Kmin=ceil(9/4)=3。零休止跳转段 4↔1（1..4 同组）与 9↔6（6..9 同组），
  // 中间以顺序进行 4→5→6 衔接，不产生跨段约束。
  // 解：[1..4][5][6..9]，所有跳转组距为 0。
  const input = {
    n: 9,
    linesPerPage: 2,
    order: [4, 1, 4, 5, 6, 9, 6],
    rests: [0, 0, 0, 0, 0, 0],
    turnBeats: 4,
  };
  const r = solve(base(input));
  assert.equal(r.ok, true);
  assert.equal(r.proof!.groups, 3);
  assert.deepEqual(r.proof!.groupLines, [[1, 2, 3, 4], [5], [6, 7, 8, 9]]);
  assert.equal(r.proof!.allOk, true);
  for (const j of r.proof!.jumps) {
    assert.equal(j.turns, 0);
    assert.equal(j.neededBeats, 0);
    assert.equal(j.ok, true);
  }
  // 休止放宽到 4 拍（允许隔 1 组）后排版更紧，但受行数限制组数仍为 3
  const relaxed = solve(base({ ...input, rests: [4, 4, 4, 4, 4, 4] }));
  assert.equal(relaxed.ok, true);
  assert.equal(relaxed.proof!.groups, 3);
  assert.deepEqual(relaxed.proof!.groupLines, [[1, 2, 3, 4], [5, 6, 7, 8], [9]]);
});

test('休止放宽让组数从 3 降到 2（行数本身允许 K=2）', () => {
  // n=8、cap=4，Kmin=2。d=0 对 (1,4) 与 (5,8)：K=2 紧排即满足，
  // 用 (1,4)d0 与 (6,8)d0 且加入顺序衔接 4→5→6。
  // 零休止时 K=2 紧排 [1..4][5..8]：(6,8) 同组 ✓、(1,4) 同组 ✓ → 已可解。
  // 改为 (1,5)d0：前 5 行须同组超 cap → 无解（预检）。
  // 可解的增组场景：(1,5)d1，零休止 d=0 无解；给 4 拍后 d=1，K=2 切点 4 满足。
  const zero = solve(
    base({
      n: 8,
      linesPerPage: 2,
      order: [5, 1, 5],
      rests: [0, 0],
      turnBeats: 4,
    }),
  );
  assert.equal(zero.ok, false); // 5 行同组超 cap，预检无解
  const four = solve(
    base({
      n: 8,
      linesPerPage: 2,
      order: [5, 1, 5],
      rests: [4, 4],
      turnBeats: 4,
    }),
  );
  assert.equal(four.ok, true);
  assert.equal(four.proof!.groups, 2);
  assert.equal(four.proof!.jumps[0].turns, 1);
  assert.equal(four.proof!.allOk, true);
});

test('休止只够隔 1 组时，最优解保持 2 组并让两端分居两组', () => {
  const r = solve(
    base({
      order: [1, 2, 3, 4, 5, 6, 1],
      rests: [0, 0, 0, 0, 0, 4],
      linesPerPage: 2,
    }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.proof!.groups, 2);
  const j = r.proof!.jumps[0];
  assert.equal(j.turns, 1);
  assert.equal(j.neededBeats, 4);
  assert.equal(j.ok, true);
});

test('同组跳转（隔 0 组）零休止也通过', () => {
  const r = solve(
    base({
      n: 4,
      linesPerPage: 2,
      order: [1, 2, 4, 3, 4],
      rests: [0, 0, 0, 0],
    }),
  );
  assert.equal(r.ok, true);
  assert.equal(r.proof!.groups, 1);
  assert.equal(r.proof!.allOk, true);
});

test('无解：零休止跳转的两端被容量挤到不同组（预检）', () => {
  const r = solve(
    base({
      n: 5,
      linesPerPage: 1, // 每组 2 行
      order: [1, 2, 3, 4, 5, 1],
      rests: [0, 0, 0, 0, 0],
    }),
  );
  assert.equal(r.ok, false);
  assert.match(r.reason!, /必须同组/);
});

test('无解：搜索穷尽后的通用提示（不触发预检）', () => {
  const r = solve(
    base({
      n: 5,
      linesPerPage: 1, // 每组 2 行
      order: [1, 2, 3, 4, 5, 1],
      rests: [0, 0, 0, 0, 4], // 1↔5 最多隔 1 组，但至少隔 2 组
    }),
  );
  assert.equal(r.ok, false);
  assert.match(r.reason!, /无解/);
});

test('输入校验：非法行号/负数休止/拍数', () => {
  assert.equal(solve(base({ order: [1, 7], rests: [0] })).ok, false);
  assert.equal(solve(base({ rests: [-1, 0, 0, 0, 0] })).ok, false);
  assert.equal(solve(base({ turnBeats: 0 })).ok, false);
  assert.equal(solve(base({ n: 25 })).ok, false);
});

test('旧校样复评：改小休止后把来不及的跳转标出来', () => {
  const first = solve(
    base({
      order: [1, 2, 3, 4, 5, 6, 1],
      rests: [0, 0, 0, 0, 0, 4], // 旧排版：两端分居 2 组，需 4 拍
    }),
  );
  assert.equal(first.ok, true);
  assert.equal(first.proof!.jumps[0].turns, 1);
  // 新参数：休止从 4 改成 0，旧排版上该跳转需要 4 拍 → 来不及
  const reports = evaluateProof(first.proof!, [1, 2, 3, 4, 5, 6, 1], [0, 0, 0, 0, 0, 0], 4);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].ok, false);
  assert.equal(reports[0].neededBeats, 4);
  assert.equal(reports[0].rest, 0);
});

test('恢复休止后重排成功，结果确定且可打印', () => {
  const input = base({
    order: [1, 2, 3, 4, 5, 6, 1],
    rests: [0, 0, 0, 0, 0, 4],
  });
  const r1 = solve(input);
  const r2 = solve(input);
  assert.deepEqual(r1.proof!.groupLines, r2.proof!.groupLines);
  assert.equal(r1.proof!.allOk && r2.proof!.allOk, true);
});

test('24 行规模在预算内快速求解', () => {
  const n = 24;
  const order = Array.from({ length: n + 1 }, (_, k) => (k < n ? k + 1 : 1));
  const rests = new Array(n).fill(0);
  rests[n - 1] = 99;
  const r = solve(base({ n, linesPerPage: 3, order, rests }));
  assert.equal(r.ok, true);
  assert.equal(r.truncated, false);
  assert.ok(r.nodes < 2_000_000);
});

test('重复行号（原地反复）不产生跳转', () => {
  const r = solve(base({ n: 3, linesPerPage: 2, order: [1, 1, 2, 3], rests: [0, 0, 0] }));
  assert.equal(r.ok, true);
  assert.equal(r.proof!.jumps.length, 0);
});
