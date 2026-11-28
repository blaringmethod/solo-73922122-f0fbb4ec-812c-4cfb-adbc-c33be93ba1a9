/**
 * 翻谱员跟拍练习核心引擎（纯逻辑，不依赖 DOM）
 *
 * 时间模型：
 * - 内部一律使用“练习拍数”作为时间轴（beat time），与墙钟解耦：
 *   beat = (wallTime - originMs) * bpm / 60000，暂停期间停表。
 * - 每个演奏位置 k（0 起）的起拍时刻 = 前 k 行演奏拍数之和，
 *   即第 k 次起拍时开始演奏 order[k] 这一行。
 * - 翻组键在网页收到按键的墙钟时刻换算成练习拍数后入队，
 *   页面卡顿期间错过的帧在恢复后由 update() 一次性补判（逐次起拍都不漏）。
 * - 同一拍数上既有翻组又有起拍时，先判起拍（翻组事件在同刻起拍之后才生效）。
 */
import type { Proof } from './solver.ts';

export interface PracticeSnapshot {
  /** 来源校样（冻结副本，练习期间改谱不影响本轮） */
  proof: Proof;
  /** 冻结的演奏次序 */
  order: number[];
  /** 冻结的各行演奏拍数，长度 = proof.n */
  lineBeats: number[];
  bpm: number;
  /** 每行所在组号（1 起），由校样 groupLines 展开 */
  groupOf: number[];
  /** 每次起拍的练习拍数时刻，长度 = order.length */
  attackBeats: number[];
  /** 每个演奏位置应在的组号（1 起） */
  expectedGroups: number[];
  /** 全部演奏结束的练习拍数时刻 */
  endBeat: number;
}

export interface PracticeConfig {
  /** 每分钟拍数（正整数） */
  bpm: number;
  /** 各行（按行号 1..n）的演奏拍数（正整数） */
  lineBeats: number[];
}

export type PracticeStatus = 'idle' | 'running' | 'paused' | 'finished' | 'terminated';

export interface Mismatch {
  /** 第几次演奏（1 起，即演奏次序中的位置） */
  position: number;
  /** 该行行号 */
  line: number;
  /** 应到组号 */
  expected: number;
  /** 实到（翻谱员当前所翻）组号 */
  actual: number;
}

export type TurnDirection = -1 | 1;

interface TurnEvent {
  /** 网页收到按键的练习拍数时刻 */
  at: number;
  dir: TurnDirection;
}

/** 校验练习输入：每分钟拍数与各行演奏拍数均为正整数 */
export function validatePracticeConfig(n: number, bpm: number, lineBeats: number[]): string | null {
  if (!Number.isInteger(bpm) || bpm <= 0) return '每分钟拍数需为正整数。';
  if (lineBeats.length !== n) return `需要为全部 ${n} 行填写演奏拍数。`;
  if (lineBeats.some((b) => !Number.isInteger(b) || b <= 0)) {
    return '各行的演奏拍数均需为正整数。';
  }
  return null;
}

/** 从校样与练习配置冻结本轮练习快照 */
export function buildPracticeSnapshot(proof: Proof, config: PracticeConfig): PracticeSnapshot {
  const groupOf = new Array<number>(proof.n).fill(0);
  proof.groupLines.forEach((lines, gi) => {
    for (const line of lines) groupOf[line - 1] = gi + 1;
  });
  const order = [...proof.order];
  const lineBeats = [...config.lineBeats];
  const attackBeats: number[] = [];
  const expectedGroups: number[] = [];
  let t = 0;
  for (const line of order) {
    attackBeats.push(t);
    expectedGroups.push(groupOf[line - 1]!);
    t += lineBeats[line - 1]!;
  }
  return {
    proof,
    order,
    lineBeats,
    bpm: config.bpm,
    groupOf,
    attackBeats,
    expectedGroups,
    endBeat: t,
  };
}

export class PracticeEngine {
  readonly snapshot: PracticeSnapshot;
  status: PracticeStatus = 'running';
  /** 翻谱员实际翻到的组号（1 起），从首个演奏行所在组开始 */
  actualGroup: number;
  /** 最近一次已判定的演奏位置（0 起），-1 表示尚未起拍 */
  currentStep = -1;
  /** 当前练习拍数时刻 */
  beat = 0;
  private turnQueue: TurnEvent[] = [];
  private nextTurnIdx = 0;
  private mismatches: Mismatch[] = [];

  constructor(snapshot: PracticeSnapshot) {
    this.snapshot = snapshot;
    this.actualGroup = snapshot.expectedGroups[0]!;
  }

  get totalGroups(): number {
    return this.snapshot.proof.groups;
  }

  /**
   * 翻一组：按网页收到按键的时刻（练习拍数）登记。
   * 仅练习进行中有效；暂停/结束时按键直接忽略（不入队，恢复后也不补）。
   */
  pushTurn(at: number, dir: TurnDirection): void {
    if (this.status !== 'running') return;
    this.turnQueue.push({ at, dir });
  }

  /** 暂停：停表（冻结当前练习拍数时刻） */
  pause(): void {
    if (this.status === 'running') this.status = 'paused';
  }

  /** 继续：时刻基准由 UI 层平移，引擎只需恢复状态 */
  resume(): void {
    if (this.status === 'paused') this.status = 'running';
  }

  /** 提前结束：已发生的不符仍然保留在报告里 */
  terminate(): void {
    if (this.status === 'running' || this.status === 'paused') this.status = 'terminated';
  }

  getMismatches(): Mismatch[] {
    return this.mismatches;
  }

  /** 当前正在演奏的行号（尚未起拍时为首行） */
  get currentLine(): number {
    const idx = this.currentStep < 0 ? 0 : this.currentStep;
    return this.snapshot.order[idx]!;
  }

  /** 下一次起拍的剩余拍数；已全部起拍时为 0 */
  get remainingBeats(): number {
    const next = this.currentStep + 1;
    if (next >= this.snapshot.attackBeats.length) return 0;
    return Math.max(0, this.snapshot.attackBeats[next]! - this.beat);
  }

  /**
   * 推进到练习拍数 now。
   * 页面卡顿后调用会按时间顺序补走所有错过的翻组与起拍判定：
   * 同一拍数先判起拍，再处理该刻的翻组。
   */
  update(now: number): void {
    if (this.status !== 'running') return;
    if (now < this.beat) now = this.beat;
    this.beat = now;

    let attackIdx = this.currentStep + 1;
    const attacks = this.snapshot.attackBeats;
    const turns = this.turnQueue;

    while (true) {
      const nextAttack = attackIdx < attacks.length ? attacks[attackIdx]! : Infinity;
      const nextTurn = this.nextTurnIdx < turns.length ? turns[this.nextTurnIdx]!.at : Infinity;
      if (!Number.isFinite(nextAttack) && !Number.isFinite(nextTurn)) break;

      if (nextAttack <= nextTurn) {
        // 先判起拍（同刻时翻组在起拍之后才生效）
        if (nextAttack > now) break;
        this.currentStep = attackIdx;
        const expected = this.snapshot.expectedGroups[attackIdx]!;
        if (this.actualGroup !== expected) {
          this.mismatches.push({
            position: attackIdx + 1,
            line: this.snapshot.order[attackIdx]!,
            expected,
            actual: this.actualGroup,
          });
        }
        attackIdx++;
        // 同刻的翻组随后处理（循环下一轮比较时 turn.at == beat，攻击已耗尽）
      } else {
        if (nextTurn > now) break;
        const ev = turns[this.nextTurnIdx]!;
        this.actualGroup = Math.min(
          this.totalGroups,
          Math.max(1, this.actualGroup + ev.dir),
        );
        this.nextTurnIdx++;
      }
    }

    if (this.currentStep >= attacks.length - 1 && this.beat >= this.snapshot.endBeat) {
      this.status = 'finished';
    }
  }
}
