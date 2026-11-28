/**
 * 纸谱排版核心求解器
 *
 * 模型：
 * - 简谱共 n 行（n ≤ 24），按原谱顺序 1..n 整行排版，行不可拆分。
 * - 每页最多 L 行；两页摊成一组（一个跨页），每组最多 2L 行；右页可空（留空页）。
 * - 乐手按“演奏次序”依次到达各行；相邻两次到达若不是原谱相邻行，即为一次“跳转”，
 *   跳转处有若干拍休止。
 * - 从一组翻到相邻组需要 T 拍；顺翻/回跳相隔几组就要翻几次，
 *   即所需拍数 = |组号之差| × T。
 * - 求组数最少、且每次跳转所需翻页拍数都不超过该次休止拍数的排法。
 */

export interface SolverInput {
  /** 实际行数（行号 1..n），n ≤ 24 */
  n: number;
  /** 每页行数上限 L（≥1） */
  linesPerPage: number;
  /** 演奏次序：行号序列（1 起），长度 ≥ 2 */
  order: number[];
  /** 与 order 相邻步对应的休止拍数，长度 = order.length - 1 */
  rests: number[];
  /** 翻到相邻一组所需拍数 T（> 0） */
  turnBeats: number;
}

export interface Transition {
  /** 步序号（0 起） */
  index: number;
  from: number; // 1 起行号
  to: number;
  rest: number;
  /** 是否原谱相邻的顺序进行（同页/跨页顺序进行，无需翻页休止） */
  sequential: boolean;
}

export interface JumpReport {
  index: number;
  from: number;
  to: number;
  rest: number;
  fromGroup: number; // 1 起组号
  toGroup: number;
  turns: number; // 相隔组数 = 翻页次数
  neededBeats: number;
  ok: boolean;
}

export interface PageLayout {
  group: number; // 1 起
  side: 'left' | 'right';
  lines: number[]; // 1 起行号；空数组表示空页
  blank: boolean;
}

export interface Spread {
  group: number;
  left: PageLayout;
  right: PageLayout;
  lines: number[];
}

export interface Proof {
  id: number;
  createdAt: number;
  n: number;
  linesPerPage: number;
  turnBeats: number;
  order: number[];
  rests: number[];
  /** 每组包含的行（按原谱顺序） */
  groupLines: number[][];
  spreads: Spread[];
  jumps: JumpReport[];
  allOk: boolean;
  groups: number;
}

export interface SolveResult {
  ok: boolean;
  reason?: string;
  proof?: Proof;
  /** 搜索访问的节点数 */
  nodes: number;
  /** 是否触发了搜索预算上限（此时 no-solution 不可信） */
  truncated: boolean;
}

interface Constraint {
  a: number; // 0 起
  b: number; // 0 起，b > a
  d: number; // |g[b]-g[a]| ≤ d
}

const MAX_N = 24;
const NODE_BUDGET = 2_000_000;

/** 由演奏次序和休止拍数生成步骤描述，并标出顺序进行步 */
export function buildTransitions(input: SolverInput): Transition[] {
  const out: Transition[] = [];
  for (let i = 0; i < input.order.length - 1; i++) {
    const from = input.order[i];
    const to = input.order[i + 1];
    out.push({
      index: i,
      from,
      to,
      rest: input.rests[i] ?? 0,
      sequential: to === from + 1,
    });
  }
  return out;
}

function validate(input: SolverInput): string | null {
  if (!Number.isInteger(input.n) || input.n < 1 || input.n > MAX_N) {
    return `行数需为 1–${MAX_N} 之间的整数。`;
  }
  if (!Number.isInteger(input.linesPerPage) || input.linesPerPage < 1) {
    return '每页行数上限需为不小于 1 的整数。';
  }
  if (!(input.turnBeats > 0) || !Number.isFinite(input.turnBeats)) {
    return '翻一组所需拍数需为正数。';
  }
  if (!Array.isArray(input.order) || input.order.length < 2) {
    return '演奏次序至少需要 2 个行号。';
  }
  if (input.order.some((x) => !Number.isInteger(x) || x < 1 || x > input.n)) {
    return `演奏次序中的行号必须是 1–${input.n} 的整数。`;
  }
  if (input.rests.length !== input.order.length - 1) {
    return '休止拍数条目数必须比演奏次序少 1。';
  }
  if (input.rests.some((r) => !Number.isFinite(r) || r < 0)) {
    return '休止拍数不能为负数。';
  }
  return null;
}

/** 生成去重后的跳转约束（同一对行只保留最紧的 d） */
function buildConstraints(input: SolverInput): Constraint[] {
  const map = new Map<string, Constraint>();
  for (let k = 0; k < input.order.length - 1; k++) {
    const a = input.order[k] - 1;
    const b = input.order[k + 1] - 1;
    if (a === b) continue; // 重复同一行，无翻页
    if (b === a + 1) continue; // 顺序进行：原谱相邻行，跨组也不需要休止
    const rest = input.rests[k] ?? 0;
    const d = Math.floor(rest / input.turnBeats);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const key = `${lo}_${hi}`;
    const prev = map.get(key);
    if (!prev || d < prev.d) {
      map.set(key, { a: lo, b: hi, d });
    }
  }
  return [...map.values()];
}

/** 固定组数 K 的深度优先搜索；最紧排布（尽量不切组）优先，先找到即该 K 下最紧解 */
function searchK(
  n: number,
  cap: number,
  K: number,
  constraints: Constraint[],
  forbidden: boolean[],
): { found: boolean; groups: number[]; nodes: number; truncated: boolean } {
  const g = new Array<number>(n).fill(0);
  let nodes = 0;
  let truncated = false;

  function dfs(i: number, lastBoundary: number): boolean {
    if (++nodes > NODE_BUDGET) {
      truncated = true;
      return false;
    }
    // 当前组容量：组内行数 = i - lastBoundary + 1，不得超过 cap
    if (i - lastBoundary + 1 > cap) return false;
    // 全局：从最后一个组边界到末行所需的最小组号（0 基）不得超过 K-1
    const minLastGroup = Math.ceil((n - lastBoundary) / cap) - 1;
    if (minLastGroup > K - 1) return false;

    // 已完全落位的约束
    for (const c of constraints) {
      if (c.b <= i && Math.abs(g[c.b] - g[c.a]) > c.d) return false;
    }
    // 至少一端尚未落位：用组号可达上下界剪枝
    for (const c of constraints) {
      if (c.a > i) {
        // 两端都在未来
        const minA = g[i] + Math.ceil((c.a - lastBoundary + 1) / cap) - 1;
        const maxA = g[i] + (c.a - i);
        const minB = g[i] + Math.ceil((c.b - lastBoundary + 1) / cap) - 1;
        const maxB = g[i] + (c.b - i);
        if (minA - maxB > c.d) return false; // g[a]-g[b] ≤ d（g[b] ≥ g[a]）
        if (minB - maxA > c.d) return false; // g[b]-g[a] ≤ d
      } else if (c.b > i) {
        const minB = g[i] + Math.ceil((c.b - lastBoundary + 1) / cap) - 1;
        if (minB - g[c.a] > c.d) return false;
      }
    }

    if (i === n - 1) return true;

    // 选项 1：不切组（最紧优先）
    g[i + 1] = g[i];
    if (dfs(i + 1, lastBoundary)) return true;

    // 选项 2：在 i 与 i+1 之间切组
    if (!forbidden[i] && g[i] + 1 <= K - 1) {
      g[i + 1] = g[i] + 1;
      if (dfs(i + 1, i + 1)) return true;
    }
    return false;
  }

  const found = dfs(0, 0);
  return { found, groups: g, nodes, truncated };
}

/** 求解：迭代加深，返回组数最少的排法 */
export function solve(input: SolverInput): SolveResult {
  const invalid = validate(input);
  if (invalid) return { ok: false, reason: invalid, nodes: 0, truncated: false };

  const n = input.n;
  const cap = 2 * input.linesPerPage;
  const constraints = buildConstraints(input);

  // d = 0 的约束：两端之间任何位置都不能切组
  const forbidden = new Array<boolean>(n - 1).fill(false);
  for (const c of constraints) {
    if (c.d === 0) {
      for (let p = c.a; p < c.b; p++) forbidden[p] = true;
    }
  }
  // 被禁止切分位置隔开的连续段不能超过组容量
  let run = 1;
  for (let i = 0; i < n - 1; i++) {
    if (forbidden[i]) {
      run++;
      if (run > cap) {
        const segStart = i - run + 2; // 1 起行号
        return {
          ok: false,
          reason: `第 ${segStart}–${i + 1} 行之间存在必须同组的跳转，但 ${run} 行超过每组上限 ${cap} 行（每页 ${input.linesPerPage} 行 × 2 页），无解。`,
          nodes: 0,
          truncated: false,
        };
      }
    } else {
      run = 1;
    }
  }
  const kMin = Math.ceil(n / cap);
  let totalNodes = 0;
  for (let K = kMin; K <= n; K++) {
    const r = searchK(n, cap, K, constraints, forbidden);
    totalNodes += r.nodes;
    if (r.truncated) {
      return {
        ok: false,
        reason: '搜索量超过预算上限仍未找到排法，请减少行数或跳转数后再试。',
        nodes: totalNodes,
        truncated: true,
      };
    }
    if (r.found) {
      return {
        ok: true,
        proof: buildProof(input, r.groups),
        nodes: totalNodes,
        truncated: false,
      };
    }
  }

  // 找出最先失败的跳转用于提示
  const worst = constraints
    .filter((c) => c.d === 0)
    .map((c) => {
      const step = input.order.findIndex(
        (_, k) =>
          k < input.order.length - 1 &&
          Math.min(input.order[k], input.order[k + 1]) === c.a + 1 &&
          Math.max(input.order[k], input.order[k + 1]) === c.b + 1,
      );
      return { c, step };
    })[0];
  let reason = '在当前休止拍数下，任何分组都至少有一次跳转来不及翻页，无解。请增加休止拍数或调整每页行数。';
  if (worst) {
    reason = `第 ${worst.step + 1} 次跳转（第 ${worst.c.a + 1} 行 ↔ 第 ${worst.c.b + 1} 行）休止不足 ${input.turnBeats} 拍、却必须分在不同组，无解。`;
  }
  return { ok: false, reason, nodes: totalNodes, truncated: false };
}

/** 由每行的组号构造校样（含跨页、空页与逐跳转报告） */
export function buildProof(input: SolverInput, groupOf: number[]): Proof {
  const n = input.n;
  const L = input.linesPerPage;
  const groupCount = groupOf[n - 1] + 1;
  const groupLines: number[][] = Array.from({ length: groupCount }, () => []);
  for (let i = 0; i < n; i++) groupLines[groupOf[i]].push(i + 1);

  const spreads: Spread[] = groupLines.map((lines, gi) => {
    const leftLines = lines.slice(0, L);
    const rightLines = lines.slice(L, 2 * L);
    const left: PageLayout = { group: gi + 1, side: 'left', lines: leftLines, blank: leftLines.length === 0 };
    const right: PageLayout = { group: gi + 1, side: 'right', lines: rightLines, blank: rightLines.length === 0 };
    return { group: gi + 1, left, right, lines };
  });

  const jumps: JumpReport[] = [];
  for (let k = 0; k < input.order.length - 1; k++) {
    const from = input.order[k];
    const to = input.order[k + 1];
    if (from === to) continue; // 原地反复，不产生翻页
    if (to === from + 1) continue; // 顺序进行不是跳转
    const fromGroup = groupOf[from - 1] + 1;
    const toGroup = groupOf[to - 1] + 1;
    const turns = Math.abs(toGroup - fromGroup);
    const neededBeats = turns * input.turnBeats;
    jumps.push({
      index: k,
      from,
      to,
      rest: input.rests[k],
      fromGroup,
      toGroup,
      turns,
      neededBeats,
      ok: neededBeats <= input.rests[k],
    });
  }

  return {
    id: Date.now(),
    createdAt: Date.now(),
    n,
    linesPerPage: L,
    turnBeats: input.turnBeats,
    order: [...input.order],
    rests: [...input.rests],
    groupLines,
    spreads,
    jumps,
    allOk: jumps.every((j) => j.ok),
    groups: groupCount,
  };
}

/** 用新参数重新评估旧校样：返回每条跳转在旧排版上的通过情况（供“标出”用） */
export function evaluateProof(proof: Proof, order: number[], rests: number[], turnBeats: number): JumpReport[] {
  const groupOf = new Array<number>(proof.n).fill(0);
  proof.groupLines.forEach((lines, gi) => {
    for (const line of lines) groupOf[line - 1] = gi;
  });
  const out: JumpReport[] = [];
  for (let k = 0; k < order.length - 1; k++) {
    const from = order[k];
    const to = order[k + 1];
    if (from === to) continue;
    if (to === from + 1) continue;
    if (from < 1 || from > proof.n || to < 1 || to > proof.n) continue;
    const fromGroup = groupOf[from - 1] + 1;
    const toGroup = groupOf[to - 1] + 1;
    const turns = Math.abs(toGroup - fromGroup);
    const neededBeats = turns * turnBeats;
    out.push({
      index: k,
      from,
      to,
      rest: rests[k],
      fromGroup,
      toGroup,
      turns,
      neededBeats,
      ok: neededBeats <= rests[k],
    });
  }
  return out;
}
