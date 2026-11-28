import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PracticeEngine,
  buildPracticeSnapshot,
  validatePracticeConfig,
  type PracticeConfig,
} from '../src/practice.ts';
import { solve, type Proof, type SolverInput } from '../src/solver.ts';

function makeProof(): Proof {
  const input: SolverInput = {
    n: 6,
    linesPerPage: 2, // 每组上限 4 行 → 两组：[1..4] 第1组、[5,6] 第2组
    order: [1, 2, 3, 4, 5, 6, 1],
    rests: [0, 0, 0, 0, 0, 4],
    turnBeats: 4,
  };
  const r = solve(input);
  assert.equal(r.ok, true);
  return r.proof!;
}

const cfg: PracticeConfig = { bpm: 60, lineBeats: [4, 4, 4, 4, 4, 4] };

function makeEngine(): PracticeEngine {
  return new PracticeEngine(buildPracticeSnapshot(makeProof(), cfg));
}

test('输入校验：每分钟拍数与各行演奏拍数均为正整数', () => {
  assert.equal(validatePracticeConfig(3, 60, [1, 2, 3]), null);
  assert.match(validatePracticeConfig(3, 0, [1, 2, 3])!, /正整数/);
  assert.match(validatePracticeConfig(3, 60.5, [1, 2, 3])!, /正整数/);
  assert.match(validatePracticeConfig(3, 60, [1, 0, 3])!, /正整数/);
  assert.match(validatePracticeConfig(3, 60, [1, -2, 3])!, /正整数/);
  assert.match(validatePracticeConfig(3, 60, [1, 2.5, 3])!, /正整数/);
  assert.match(validatePracticeConfig(3, 60, [1, 2])!, /全部 3 行/);
});

test('快照：起拍时刻、应到组号与结束时刻正确', () => {
  const snap = buildPracticeSnapshot(makeProof(), cfg);
  assert.deepEqual(snap.attackBeats, [0, 4, 8, 12, 16, 20, 24]);
  assert.deepEqual(snap.expectedGroups, [1, 1, 1, 1, 2, 2, 1]);
  assert.equal(snap.endBeat, 28);
  assert.equal(snap.groupOf[0], 1);
  assert.equal(snap.groupOf[4], 2);
});

test('初始实际组号从首个演奏行所在组开始', () => {
  const e = makeEngine();
  assert.equal(e.actualGroup, 1);
  assert.equal(e.status, 'running');
  assert.equal(e.remainingBeats, 0); // 首个起拍就在第 0 拍
});

test('全程不翻组：起拍逐次核对，应到组号变化处记为不符，之后从实际组号接着判', () => {
  const e = makeEngine();
  e.update(28);
  assert.equal(e.status, 'finished');
  // 期望组号序列 1,1,1,1,2,2,1；实际始终 1 → 第5、6 次不符
  const m = e.getMismatches();
  assert.equal(m.length, 2);
  assert.deepEqual(m, [
    { position: 5, line: 5, expected: 2, actual: 1 },
    { position: 6, line: 6, expected: 2, actual: 1 },
  ]);
});

test('翻过头也从实际组号接着练，并被钳制在组数范围内', () => {
  const e = makeEngine(); // 共 2 组
  e.pushTurn(1, 1); // 第 1 拍翻到第 2 组
  e.pushTurn(1, 1); // 再翻 → 钳制仍为第 2 组
  e.update(3);
  assert.equal(e.actualGroup, 2);
  e.update(28);
  const m = e.getMismatches();
  // 第 2/3/4 次应在第 1 组却已翻过头到第 2 组；第 5/6 次恰在第 2 组相符；
  // 第 7 次应回到第 1 组但仍停在第 2 组（漏翻回去）→ 共 4 次不符
  assert.deepEqual(m.map((x) => x.position), [2, 3, 4, 7]);
  assert.deepEqual(m[0], { position: 2, line: 2, expected: 1, actual: 2 });
  assert.deepEqual(m[3], { position: 7, line: 1, expected: 1, actual: 2 });
});

test('按时翻一组：所有起拍核对一致，无不符记录', () => {
  const e = makeEngine();
  // 期望：第 5 次（拍 16）前到第 2 组；第 7 次（拍 24）前回到第 1 组
  e.pushTurn(15, 1);
  e.pushTurn(23, -1);
  e.update(28);
  assert.equal(e.status, 'finished');
  assert.equal(e.getMismatches().length, 0);
});

test('同刻先判起拍后翻组：起拍时刻收到的翻键不影响本次核对', () => {
  const e = makeEngine();
  // 第 16 拍既是第 5 次起拍（应到第 2 组），又按下翻组键
  e.pushTurn(16, 1);
  e.update(16);
  // 起拍先判：此刻实际仍是第 1 组 → 记一次不符；翻组随后生效
  const m = e.getMismatches();
  assert.equal(m.length, 1);
  assert.equal(m[0].position, 5);
  assert.equal(e.actualGroup, 2);
});

test('页面卡顿后补判：一次 update 补走错过的多次起拍，逐次都不漏', () => {
  const e = makeEngine();
  // 直到第 24 拍才刷新（错过 4、8、12、16、20 共 5 次起拍）
  e.update(24);
  assert.equal(e.currentStep, 6); // 已判定到第 7 次起拍（0 基 6）
  const m = e.getMismatches();
  // 第 5、6 次（行 5、6 应在第 2 组）不符；第 7 次回到第 1 组相符
  assert.deepEqual(m.map((x) => x.position), [5, 6]);
});

test('暂停停表：暂停期间推进墙钟不走拍，且翻组键被忽略', () => {
  const e = makeEngine();
  e.update(8);
  e.pause();
  e.pushTurn(9, 1); // 暂停状态登记无效
  e.update(99); // 暂停时 update 不动
  assert.equal(e.beat, 8);
  assert.equal(e.actualGroup, 1);
  e.resume();
  e.update(9);
  assert.equal(e.actualGroup, 1); // 暂停时的翻键未生效
});

test('提前结束保留已发生的不符记录', () => {
  const e = makeEngine();
  e.update(17);
  e.terminate();
  assert.equal(e.status, 'terminated');
  const m = e.getMismatches();
  assert.equal(m.length, 1);
  assert.equal(m[0].position, 5);
  // 结束后翻组与推进均无效
  e.pushTurn(18, 1);
  e.update(30);
  assert.equal(e.status, 'terminated');
  assert.equal(e.getMismatches().length, 1);
});

test('剩余拍数随走拍递减且不为负', () => {
  const e = makeEngine();
  e.update(2);
  assert.equal(e.remainingBeats, 2); // 距拍 4 的起拍
  e.update(4);
  assert.equal(e.remainingBeats, 4); // 距拍 8
  e.update(28);
  assert.equal(e.remainingBeats, 0);
});

test('练习快照冻结：开练后改动校样不影响本轮', () => {
  const proof = makeProof();
  const snap = buildPracticeSnapshot(proof, cfg);
  const e = new PracticeEngine(snap);
  proof.groupLines[0] = [999]; // 篡改原校样对象
  e.update(28);
  // 引擎持有的快照不变，判定照常完成
  assert.equal(e.status, 'finished');
  assert.equal(e.snapshot.groupOf[0], 1);
});
