import { test } from 'node:test';
import assert from 'node:assert/strict';
import { solve, type SolverInput } from '../src/solver.ts';

/** 暴力枚举所有把 n 个有序元素切成若干组（每组 ≤ cap）的分区，返回最小可行组数 */
function bruteForceMinGroups(input: SolverInput): number | null {
  const { n, linesPerPage, order, rests, turnBeats } = input;
  const cap = 2 * linesPerPage;
  const groupOf = new Array<number>(n).fill(0);
  let best: number | null = null;

  function feasible(): boolean {
    for (let k = 0; k < order.length - 1; k++) {
      const a = order[k];
      const b = order[k + 1];
      if (a === b || b === a + 1) continue;
      const turns = Math.abs(groupOf[a - 1] - groupOf[b - 1]);
      if (turns * turnBeats > rests[k]) return false;
    }
    return true;
  }

  function rec(i: number, group: number, size: number): void {
    if (best !== null && group + 1 >= best) return;
    if (i === n) {
      if (feasible()) best = group + 1;
      return;
    }
    // 放进当前组
    if (size + 1 <= cap) {
      groupOf[i] = group;
      rec(i + 1, group, size + 1);
    }
    // 新开一组
    groupOf[i] = group + 1;
    rec(i + 1, group + 1, 1);
  }

  groupOf[0] = 0;
  rec(1, 0, 1);
  return best;
}

// 伪随机生成器，保证用例可复现
function mulberry32(seed: number) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('随机用例对拍：求解结果与暴力枚举的最小组数一致', () => {
  const rand = mulberry32(20261128);
  let checked = 0;
  for (let trial = 0; trial < 300; trial++) {
    const n = 2 + Math.floor(rand() * 7); // 2..8
    const L = 1 + Math.floor(rand() * 3); // 每页 1..3 行
    const steps = 1 + Math.floor(rand() * 6);
    const order: number[] = [1 + Math.floor(rand() * n)];
    for (let s = 0; s < steps; s++) {
      // 一半概率顺序进行，一半随机跳转
      const prev = order[order.length - 1];
      if (rand() < 0.4 && prev < n) order.push(prev + 1);
      else order.push(1 + Math.floor(rand() * n));
    }
    const turnBeats = [2, 4, 6][Math.floor(rand() * 3)];
    const rests = Array.from({ length: order.length - 1 }, () =>
      [0, 0, 4, 8, 12][Math.floor(rand() * 5)],
    );
    const input: SolverInput = { n, linesPerPage: L, order, rests, turnBeats };
    const expected = bruteForceMinGroups(input);
    const r = solve(input);
    if (expected === null) {
      assert.equal(r.ok, false, `trial ${trial} 应为无解: ${JSON.stringify(input)}`);
    } else {
      assert.equal(r.ok, true, `trial ${trial} 应有解: ${JSON.stringify(input)} ${r.reason}`);
      assert.equal(
        r.proof!.groups,
        expected,
        `trial ${trial} 组数不符: ${JSON.stringify(input)}`,
      );
      assert.equal(r.proof!.allOk, true);
    }
    checked++;
  }
  assert.ok(checked >= 300);
});
