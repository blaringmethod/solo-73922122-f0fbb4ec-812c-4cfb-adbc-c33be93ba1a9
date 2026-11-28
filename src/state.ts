import type { Proof, SolverInput } from './solver.ts';

export interface AppState {
  n: number;
  linesPerPage: number;
  turnBeats: number;
  /** 每行简谱文本，长度 n，可为空字符串 */
  lineText: string[];
  /** 演奏次序（1 起行号，字符串形式便于输入框绑定，提交时解析） */
  orderText: string;
  /** 每一步的休止拍数，长度随 orderText 动态调整；编辑中途允许空串 */
  restInputs: string[];
  /** 最近一次试排成功留下的校样（旧样） */
  proof: Proof | null;
  /** 旧样对应的输入签名，用于判断参数是否已被改动 */
  proofSignature: string | null;
  /** 最近一次试排的提示信息 */
  lastMessage: { kind: 'ok' | 'error' | 'info'; text: string } | null;
}

const STORAGE_KEY = 'zhipu-paiban-state-v1';

export function defaultState(): AppState {
  return {
    n: 6,
    linesPerPage: 2,
    turnBeats: 4,
    lineText: ['1 2 3 5 |', '1· 0 0 0 |', '5 6 5 3 |', '2 1 2 3 |', '1· 0 0 0 |', '0 0 0 0 |'],
    orderText: '1,2,3,4,5,6,1',
    restInputs: ['0', '0', '0', '0', '0', '4'],
    proof: null,
    proofSignature: null,
    lastMessage: null,
  };
}

export function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw) as AppState;
    const d = defaultState();
    return { ...d, ...parsed };
  } catch {
    return defaultState();
  }
}

export function saveState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存储不可用时静默忽略，不影响排版功能
  }
}

export function parseOrder(orderText: string, n: number): { order: number[]; error: string | null } {
  const tokens = orderText
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (tokens.length < 2) return { order: [], error: '演奏次序至少需要 2 个行号。' };
  const order: number[] = [];
  for (const t of tokens) {
    if (!/^\d+$/.test(t)) return { order: [], error: `“${t}” 不是有效行号。` };
    const v = Number(t);
    if (v < 1 || v > n) return { order: [], error: `行号 ${v} 超出 1–${n} 范围。` };
    order.push(v);
  }
  return { order, error: null };
}

export function buildInput(state: AppState): { input: SolverInput | null; error: string | null } {
  const { order, error } = parseOrder(state.orderText, state.n);
  if (error) return { input: null, error };
  const rests = state.restInputs.slice(0, order.length - 1).map((s) => Number(s));
  if (rests.some((r) => !Number.isFinite(r) || r < 0)) {
    return { input: null, error: '每一步休止拍数需为不小于 0 的数字。' };
  }
  return {
    input: {
      n: state.n,
      linesPerPage: state.linesPerPage,
      order,
      rests,
      turnBeats: state.turnBeats,
    },
    error: null,
  };
}

/** 输入签名：仅与影响排版结果的参数有关（不含简谱文本与提示信息） */
export function signatureOf(state: AppState, order: number[], rests: number[]): string {
  return JSON.stringify({
    n: state.n,
    L: state.linesPerPage,
    T: state.turnBeats,
    order,
    rests,
  });
}
