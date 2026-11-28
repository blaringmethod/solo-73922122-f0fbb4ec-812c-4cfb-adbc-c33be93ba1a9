import './style.css';
import { solve, evaluateProof, buildTransitions, type JumpReport, type Proof } from './solver.ts';
import { AppState, defaultState, loadState, saveState, buildInput, signatureOf, parseOrder } from './state.ts';
import {
  PracticeEngine,
  buildPracticeSnapshot,
  validatePracticeConfig,
  type PracticeConfig,
  type PracticeSnapshot,
  type PracticeStatus,
  type TurnDirection,
} from './practice.ts';

const MAX_N = 24;
const app = document.querySelector<HTMLDivElement>('#app')!;
let state: AppState = loadState();

/** 进行中的练习会话：快照在开练时冻结，改谱/重新试排不影响本轮 */
interface PracticeSession {
  engine: PracticeEngine;
  snapshot: PracticeSnapshot;
  /** 起练墙钟时刻（performance.now()，毫秒） */
  originMs: number;
  /** 暂停时冻结的练习拍数；未暂停为 null */
  pausedAt: number | null;
}
let session: PracticeSession | null = null;
let rafId = 0;
/** 上一轮练习的核对报告（跨重绘保留，开新一轮或恢复示例时清除） */
let lastReport: { status: PracticeStatus; mismatches: ReturnType<PracticeEngine['getMismatches']> } | null = null;

function h(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'className') el.className = v;
    else el.setAttribute(k, v);
  }
  for (const c of children) el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  return el;
}

/** 当前演奏次序解析结果（非法时为 null） */
function currentOrder(): number[] | null {
  const { order, error } = parseOrder(state.orderText, state.n);
  return error ? null : order;
}

function isStale(): boolean {
  if (!state.proof || !state.proofSignature) return false;
  const parsed = buildInput(state);
  if (!parsed.input) return true;
  return signatureOf(state, parsed.input.order, parsed.input.rests) !== state.proofSignature;
}

/** 旧校样在当前参数下的复评（用于红色标注） */
function staleReports(): JumpReport[] | null {
  if (!state.proof) return null;
  const order = currentOrder();
  if (!order || order.some((x) => x < 1 || x > state.proof!.n)) return null;
  const rests = state.restInputs.slice(0, order.length - 1).map(Number);
  if (rests.some((r) => !Number.isFinite(r))) return null;
  return evaluateProof(state.proof, order, rests, state.turnBeats);
}

function render(): void {
  app.innerHTML = '';
  app.append(renderSetup(), renderSequence(), renderProofArea(), renderPracticeArea());
}

/* ---------------- 区块 1：行数与每页上限 ---------------- */

function renderSetup(): HTMLElement {
  const block = h('section', { className: 'card' });
  block.append(h('h2', {}, '一、谱面参数'));

  const row = h('div', { className: 'grid3' });

  const nWrap = h('label', {}, h('span', {}, '简谱行数（1–24）'));
  const nInput = h('input', { type: 'number', min: '1', max: String(MAX_N), value: String(state.n) }) as HTMLInputElement;
  nInput.addEventListener('change', () => {
    const v = Math.min(MAX_N, Math.max(1, Number(nInput.value) || 1));
    state.n = v;
    if (state.lineText.length < v) {
      state.lineText.push(...Array.from({ length: v - state.lineText.length }, () => ''));
    } else {
      state.lineText.length = v;
    }
    if (state.practiceLineBeatText.length < v) {
      state.practiceLineBeatText.push(
        ...Array.from({ length: v - state.practiceLineBeatText.length }, () => '4'),
      );
    } else {
      state.practiceLineBeatText.length = v;
    }
    commit();
  });
  nWrap.append(nInput);

  const lWrap = h('label', {}, h('span', {}, '每页行数上限 L'));
  const lInput = h('input', { type: 'number', min: '1', max: '24', value: String(state.linesPerPage) }) as HTMLInputElement;
  lInput.addEventListener('change', () => {
    state.linesPerPage = Math.max(1, Number(lInput.value) || 1);
    commit();
  });
  lWrap.append(lInput);

  const tWrap = h('label', {}, h('span', {}, '翻一组所需拍数 T'));
  const tInput = h('input', { type: 'number', min: '0.1', step: '0.5', value: String(state.turnBeats) }) as HTMLInputElement;
  tInput.addEventListener('change', () => {
    state.turnBeats = Math.max(0.1, Number(tInput.value) || 4);
    commit();
  });
  tWrap.append(tInput);

  row.append(nWrap, lWrap, tWrap);
  block.append(row);

  // 每行简谱文本
  const linesBox = h('div', { className: 'line-editor' });
  state.lineText.forEach((text, idx) => {
    const lab = h('label', { className: 'line-row' }, h('span', { className: 'line-no' }, `第 ${idx + 1} 行`));
    const inp = h('input', { type: 'text', value: text, placeholder: '简谱内容（可选），如 1 2 3 5 |' }) as HTMLInputElement;
    inp.addEventListener('input', () => {
      state.lineText[idx] = inp.value;
      saveState(state);
    });
    lab.append(inp);
    linesBox.append(lab);
  });
  block.append(linesBox);
  return block;
}

/* ---------------- 区块 2：演奏次序与休止拍数 ---------------- */

function renderSequence(): HTMLElement {
  const block = h('section', { className: 'card' });
  block.append(h('h2', {}, '二、演奏次序与每次跳转的休止拍数'));

  const orderWrap = h('label', { className: 'order-label' }, h('span', {}, '按实际演奏次序输入行号（逗号或空格分隔）'));
  const orderInput = h('textarea', { rows: '2' }) as HTMLTextAreaElement;
  orderInput.value = state.orderText;
  orderInput.addEventListener('input', () => {
    state.orderText = orderInput.value;
    const order = currentOrder();
    const need = order ? order.length - 1 : 0;
    if (state.restInputs.length < need) {
      state.restInputs.push(...Array.from({ length: need - state.restInputs.length }, () => '0'));
    } else {
      state.restInputs.length = need;
    }
    saveState(state);
    render();
    // 恢复焦点到末尾
    const ta = app.querySelector<HTMLTextAreaElement>('.order-label textarea');
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
  });
  orderWrap.append(orderInput);
  block.append(orderWrap);

  const order = currentOrder();
  if (!order) {
    block.append(h('p', { className: 'hint warn' }, '演奏次序格式有误，请先修正。'));
  } else {
    const transitions = buildTransitions({
      n: state.n,
      linesPerPage: state.linesPerPage,
      order,
      rests: state.restInputs.map(Number),
      turnBeats: state.turnBeats,
    });

    const table = h('table', { className: 'rest-table' });
    table.append(h('thead', {}, h('tr', {},
      h('th', {}, '步'), h('th', {}, '从'), h('th', {}, '到'), h('th', {}, '类型'), h('th', {}, '休止拍数'))));
    const tbody = h('tbody');
    transitions.forEach((tr, i) => {
      const trEl = h('tr', { className: tr.sequential ? 'seq' : 'jump' });
      trEl.append(h('td', {}, String(i + 1)), h('td', {}, String(tr.from)), h('td', {}, String(tr.to)));
      trEl.append(h('td', {}, tr.sequential ? '顺序进行' : '跳转'));
      const tdRest = h('td');
      const restInp = h('input', {
        type: 'number',
        min: '0',
        step: '0.5',
        value: state.restInputs[i] ?? '0',
        'aria-label': `第 ${i + 1} 步休止拍数`,
      }) as HTMLInputElement;
      restInp.addEventListener('input', () => {
        state.restInputs[i] = restInp.value;
        saveState(state);
        // 不整页重绘以免打断输入；仅刷新旧样标注区
        refreshStaleMarks();
      });
      tdRest.append(restInp);
      trEl.append(tdRest);
      tbody.append(trEl);
    });
    table.append(tbody);
    block.append(h('p', { className: 'hint' }, '顺序进行（原谱相邻行）不需要翻页休止；跳转步的休止将用于翻页校验。'));
    block.append(table);
  }

  const btnRow = h('div', { className: 'btn-row' });
  const solveBtn = h('button', { className: 'primary' }, '试排（求最少组数）') as HTMLButtonElement;
  solveBtn.addEventListener('click', onSolve);
  const resetBtn = h('button', {}, '恢复示例数据') as HTMLButtonElement;
  resetBtn.addEventListener('click', () => {
    cancelAnimationFrame(rafId);
    session = null;
    lastReport = null;
    state = defaultState();
    commit();
  });
  btnRow.append(solveBtn, resetBtn);
  block.append(btnRow);

  if (state.lastMessage) {
    block.append(h('p', { className: `hint ${state.lastMessage.kind}` }, state.lastMessage.text));
  }
  return block;
}

function onSolve(): void {
  const parsed = buildInput(state);
  if (parsed.error || !parsed.input) {
    state.lastMessage = { kind: 'error', text: parsed.error ?? '输入有误。' };
    commit();
    return;
  }
  const result = solve(parsed.input);
  if (!result.ok || !result.proof) {
    state.lastMessage = {
      kind: 'error',
      text: `无解：${result.reason ?? '当前休止拍数下找不到可行排法。'}（旧校样保留，可对照核对）`,
    };
    commit();
    return;
  }
  state.proof = result.proof;
  state.proofSignature = signatureOf(state, parsed.input.order, parsed.input.rests);
  state.lastMessage = {
    kind: 'ok',
    text: `试排成功：共 ${result.proof.groups} 组（${result.proof.groups * 2} 个版面），所有跳转的休止都够用，可打印。搜索节点 ${result.nodes}。`,
  };
  commit();
}

/* ---------------- 区块 3：校样 ---------------- */

function renderProofArea(): HTMLElement {
  const wrap = h('section', { className: 'card proof-card' });
  wrap.append(h('h2', {}, '三、校样（两页一组摊开）'));

  if (!state.proof) {
    wrap.append(h('p', { className: 'hint' }, '尚未生成校样。填好参数后点击“试排”。'));
    return wrap;
  }

  const stale = isStale();
  if (stale) {
    const reports = staleReports();
    const failed = reports?.filter((r) => !r.ok) ?? [];
    const banner = h('div', { className: 'banner warn' });
    banner.append(h('strong', {}, '参数已改动，这是旧校样，不可打印。'));
    if (reports === null) {
      banner.append(h('span', {}, ' 当前演奏次序无法在旧排版上复评，请先修正输入后重新试排。'));
    } else if (failed.length === 0) {
      banner.append(h('span', {}, ' 旧排版上所有跳转在新拍数下仍来得及，但仍需重新试排确认后才可打印。'));
    } else {
      banner.append(h('span', {}, ` 以下 ${failed.length} 处跳转在旧排版上来不及翻（已在下表与版面中标红）：`));
      const ul = h('ul', { className: 'fail-list' });
      for (const f of failed) {
        ul.append(h('li', {}, `第 ${f.index + 1} 步：第 ${f.from} 行 → 第 ${f.to} 行，需翻 ${f.turns} 次共 ${f.neededBeats} 拍，休止只有 ${f.rest} 拍。`));
      }
      banner.append(ul);
    }
    wrap.append(banner);
  } else {
    wrap.append(h('div', { className: 'banner ok' }, '当前校样与参数一致，全部跳转通过，可打印。'));
  }

  wrap.append(renderJumpTable(stale));
  wrap.append(renderSpreads(stale));

  const btnRow = h('div', { className: 'btn-row' });
  const printBtn = h('button', { className: 'primary' }, '打印 / 另存 PDF') as HTMLButtonElement;
  if (stale) {
    printBtn.setAttribute('disabled', 'true');
    printBtn.title = '参数改动后必须重新试排成功才能打印';
  } else {
    printBtn.addEventListener('click', () => window.print());
  }
  btnRow.append(printBtn);
  wrap.append(btnRow);
  return wrap;
}

function renderJumpTable(stale: boolean): HTMLElement {
  const reports = stale ? staleReports() : state.proof!.jumps;
  const table = h('table', { className: 'jump-table' });
  table.append(h('thead', {}, h('tr', {},
    h('th', {}, '步'), h('th', {}, '从（组）'), h('th', {}, '到（组）'),
    h('th', {}, '翻页次数'), h('th', {}, '所需拍数'), h('th', {}, '休止拍数'), h('th', {}, '判定'))));
  const tbody = h('tbody');
  if (!reports) {
    tbody.append(h('tr', {}, h('td', { colspan: '7', className: 'hint warn' }, '无法复评')));
  } else if (reports.length === 0) {
    tbody.append(h('tr', {}, h('td', { colspan: '7', className: 'hint' }, '没有跳转步（全部顺序进行）。')));
  } else {
    for (const j of reports) {
      const trEl = h('tr', { className: j.ok ? '' : 'fail' });
      trEl.append(
        h('td', {}, String(j.index + 1)),
        h('td', {}, `${j.from}（第${j.fromGroup}组）`),
        h('td', {}, `${j.to}（第${j.toGroup}组）`),
        h('td', {}, String(j.turns)),
        h('td', {}, String(j.neededBeats)),
        h('td', {}, String(j.rest)),
        h('td', {}, j.ok ? '够用' : '来不及'),
      );
      tbody.append(trEl);
    }
  }
  table.append(tbody);
  return table;
}

function renderSpreads(stale: boolean): HTMLElement {
  const reports = stale ? staleReports() : state.proof!.jumps;
  const failSteps = new Set<number>((reports ?? []).filter((r) => !r.ok).map((r) => r.index));
  const box = h('div', { className: 'spreads' });

  state.proof!.spreads.forEach((spread) => {
    const spreadEl = h('div', { className: 'spread' });
    spreadEl.append(h('div', { className: 'spread-title' }, `第 ${spread.group} 组`));
    const pages = h('div', { className: 'pages' });
    for (const page of [spread.left, spread.right]) {
      const pageEl = h('div', { className: `page ${page.blank ? 'blank' : ''}` });
      pageEl.append(h('div', { className: 'page-side' }, page.side === 'left' ? '左页' : '右页'));
      if (page.blank) {
        pageEl.append(h('div', { className: 'blank-mark' }, '空 页'));
      } else {
        const ol = h('ol', { className: 'staff-lines' });
        for (const lineNo of page.lines) {
          const li = h('li', {}, h('span', { className: 'line-tag' }, `第${lineNo}行`));
          li.append(h('span', { className: 'staff-text' }, state.lineText[lineNo - 1] || '（无内容）'));
          ol.append(li);
        }
        pageEl.append(ol);
      }
      pages.append(pageEl);
    }
    spreadEl.append(pages);

    // 标出与本跨页相关的失败跳转
    const related = (reports ?? []).filter(
      (r) => !r.ok && (r.fromGroup === spread.group || r.toGroup === spread.group) && failSteps.has(r.index),
    );
    for (const f of related) {
      spreadEl.append(h('div', { className: 'jump-flag' },
        `⚠ 第${f.index + 1}步 ${f.from}→${f.to}：需 ${f.neededBeats} 拍，仅 ${f.rest} 拍`));
    }
    box.append(spreadEl);
  });
  return box;
}

/** 休止拍数输入时局部刷新标注，避免整页重绘抢走焦点 */
function refreshStaleMarks(): void {
  if (!state.proof) return;
  const card = app.querySelector('.proof-card');
  if (!card) return;
  const fresh = renderProofArea();
  card.replaceWith(fresh);
}

function commit(): void {
  saveState(state);
  render();
}

/* ---------------- 区块 4：翻谱员跟拍练习 ---------------- */

function practiceConfigError(): string | null {
  if (!state.proof) return '请先生成可打印校样（试排成功）后再开练。';
  const bpm = Number(state.practiceBpmText);
  const beats = state.practiceLineBeatText.slice(0, state.n).map(Number);
  return validatePracticeConfig(state.n, bpm, beats);
}

function readPracticeConfig(): PracticeConfig | null {
  const err = practiceConfigError();
  if (err) return null;
  return {
    bpm: Number(state.practiceBpmText),
    lineBeats: state.practiceLineBeatText.slice(0, state.n).map(Number),
  };
}

function renderPracticeArea(): HTMLElement {
  const wrap = h('section', { className: 'card practice-card', 'data-testid': 'practice-card' });
  wrap.append(h('h2', {}, '四、翻谱员跟拍练习'));

  if (!state.proof) {
    wrap.append(h('p', { className: 'hint' }, '尚未生成可打印校样。先在上面试排成功，再到这里开练。'));
    return wrap;
  }

  const stale = isStale();
  if (stale) {
    wrap.append(h('p', { className: 'hint warn' }, '校样已过期：练习只在重新试排成功、可打印的校样上进行（旧样改参数后不允许开练）。'));
  }

  // 练习参数录入
  const cfg = h('div', { className: 'practice-config' });
  const bpmLab = h('label', { className: 'practice-bpm' }, h('span', {}, '每分钟拍数（正整数）'));
  const bpmInput = h('input', {
    type: 'number',
    min: '1',
    step: '1',
    value: state.practiceBpmText,
    'data-testid': 'practice-bpm',
    'aria-label': '每分钟拍数',
  }) as HTMLInputElement;
  bpmInput.addEventListener('input', () => {
    state.practiceBpmText = bpmInput.value;
    saveState(state);
  });
  bpmLab.append(bpmInput);
  cfg.append(bpmLab);

  const beatsBox = h('div', { className: 'practice-beats' });
  state.practiceLineBeatText.slice(0, state.n).forEach((text, idx) => {
    const lab = h('label', { className: 'beat-row' }, h('span', { className: 'line-no' }, `第 ${idx + 1} 行`));
    const inp = h('input', {
      type: 'number',
      min: '1',
      step: '1',
      value: text,
      'aria-label': `第 ${idx + 1} 行演奏拍数`,
    }) as HTMLInputElement;
    inp.addEventListener('input', () => {
      state.practiceLineBeatText[idx] = inp.value;
      saveState(state);
    });
    lab.append(inp);
    beatsBox.append(lab);
  });
  cfg.append(beatsBox);
  wrap.append(cfg);
  wrap.append(h('p', { className: 'hint' }, '每行的演奏拍数与每分钟拍数均为正整数；起拍后按校样的演奏次序逐行走拍，休止拍数也按时间轴照常走过。'));

  // 进行中的练习：冻结快照提示
  if (session) {
    wrap.append(h('div', { className: 'banner info', 'data-testid': 'practice-frozen' },
      '本轮练习已按开练时的校样与拍数冻结；此时改谱或重新试排不影响本轮，练完后可再开新一轮。'));
  }

  const btnRow = h('div', { className: 'btn-row' });
  const startBtn = h('button', { className: 'primary', 'data-testid': 'practice-start' }, '开始练习') as HTMLButtonElement;
  const pauseBtn = h('button', { 'data-testid': 'practice-pause' }, '暂停') as HTMLButtonElement;
  const stopBtn = h('button', { 'data-testid': 'practice-stop' }, '提前结束') as HTMLButtonElement;
  const active = session !== null && session.engine.status !== 'finished' && session.engine.status !== 'terminated';
  if (active) {
    startBtn.setAttribute('disabled', 'true');
    startBtn.title = '本轮练习进行中';
  } else {
    startBtn.addEventListener('click', onStartPractice);
  }
  pauseBtn.addEventListener('click', onTogglePause);
  stopBtn.addEventListener('click', onStopPractice);
  if (!active) {
    pauseBtn.setAttribute('disabled', 'true');
    stopBtn.setAttribute('disabled', 'true');
  }
  if (stale && !active) {
    startBtn.setAttribute('disabled', 'true');
    startBtn.title = '校样过期，重新试排成功后才能开练';
  }
  btnRow.append(startBtn, pauseBtn, stopBtn);
  wrap.append(btnRow);

  // 练习实况
  const live = h('div', { className: 'practice-live', 'data-testid': 'practice-live' });
  if (session) {
    live.append(renderLive(session));
  } else {
    live.append(h('p', { className: 'hint' }, '未在练习。点“开始练习”后，用键盘 ← / → 翻一组（← 上一组、→ 下一组）。'));
  }
  wrap.append(live);

  // 上一轮报告
  if (lastReport) wrap.append(renderReport(lastReport));
  return wrap;
}

function statusLabel(s: PracticeStatus): string {
  switch (s) {
    case 'running':
      return '进行中';
    case 'paused':
      return '已暂停';
    case 'finished':
      return '练完';
    case 'terminated':
      return '已提前结束';
    default:
      return '未开始';
  }
}

function renderLive(s: PracticeSession): HTMLElement {
  const e = s.engine;
  const box = h('div', { className: 'live-box' });
  const stateLine = h('div', { className: 'live-state', 'data-testid': 'practice-status' },
    `状态：${statusLabel(e.status)}`);
  const lineLine = h('div', { className: 'live-line', 'data-testid': 'practice-line' },
    `当前演奏行：第 ${e.currentLine} 行（演奏次序第 ${Math.max(0, e.currentStep) + 1}/${e.snapshot.order.length} 次）`);
  const remainLine = h('div', { className: 'live-remain', 'data-testid': 'practice-remain' },
    `距下一次起拍：${e.remainingBeats.toFixed(1)} 拍`);
  const groupLine = h('div', { className: 'live-group', 'data-testid': 'practice-group' },
    `实际组号：第 ${e.actualGroup} 组（共 ${e.totalGroups} 组）`);
  box.append(stateLine, lineLine, remainLine, groupLine);
  if (e.status === 'paused') {
    box.append(h('div', { className: 'banner warn' }, '已停表：走拍暂停，期间 ← / → 翻组键被忽略。'));
  }
  return box;
}

/** 墙钟 → 练习拍数；暂停期间停表 */
function wallToBeat(s: PracticeSession, nowMs: number): number {
  if (s.pausedAt !== null) return s.pausedAt;
  return ((nowMs - s.originMs) * s.engine.snapshot.bpm) / 60000;
}

function onStartPractice(): void {
  const cfg = readPracticeConfig();
  if (!cfg) {
    const err = practiceConfigError() ?? '练习参数有误。';
    appendPracticeMessage(err, 'error');
    return;
  }
  // 冻结本轮校样与拍数（深拷贝，练习期间外部改谱不影响本轮）
  const frozenProof: Proof =
    typeof structuredClone === 'function'
      ? (structuredClone(state.proof!) as Proof)
      : (JSON.parse(JSON.stringify(state.proof)) as Proof);
  const snapshot = buildPracticeSnapshot(frozenProof, cfg);
  const engine = new PracticeEngine(snapshot);
  const origin = performance.now();
  session = { engine, snapshot, originMs: origin, pausedAt: null };
  lastReport = null;
  saveState(state);
  render();
  scheduleTick();
}

function onTogglePause(): void {
  if (!session) return;
  const e = session.engine;
  if (e.status === 'running') {
    session.pausedAt = wallToBeat(session, performance.now());
    e.pause();
  } else if (e.status === 'paused') {
    // 平移起练时刻，使暂停墙钟不计入走拍
    const frozenBeat = session.pausedAt ?? e.beat;
    session.originMs = performance.now() - (frozenBeat * 60000) / e.snapshot.bpm;
    session.pausedAt = null;
    e.resume();
    scheduleTick();
  }
  refreshLiveOnly();
}

function onStopPractice(): void {
  if (!session) return;
  const e = session.engine;
  if (e.status === 'running' || e.status === 'paused') {
    e.update(wallToBeat(session, performance.now()));
    e.terminate();
  }
  finishSession();
}

function scheduleTick(): void {
  cancelAnimationFrame(rafId);
  const tick = (): void => {
    if (!session) return;
    const e = session.engine;
    if (e.status !== 'running') return;
    e.update(wallToBeat(session, performance.now()));
    if ((e.status as PracticeStatus) === 'finished') {
      finishSession();
      return;
    }
    refreshLiveOnly();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

/** 卡顿恢复后逐次补判：update 内按时间轴顺序处理，这里只做局部刷新 */
function refreshLiveOnly(): void {
  if (!session) return;
  const live = app.querySelector('[data-testid="practice-live"]');
  if (live) live.replaceChildren(renderLive(session));
}

function finishSession(): void {
  cancelAnimationFrame(rafId);
  const s = session!;
  lastReport = { status: s.engine.status, mismatches: s.engine.getMismatches() };
  session = null;
  render();
}

/** 翻一组：按网页收到按键的时刻计；暂停时忽略 */
function handleTurn(dir: TurnDirection): void {
  if (!session) return;
  const e = session.engine;
  if (e.status !== 'running') return; // 暂停/结束时忽略翻组键
  const at = wallToBeat(session, performance.now());
  e.pushTurn(at, dir);
  // 立即消化，保证同刻先起拍后翻组的顺序仍由引擎决定
  e.update(at);
  if ((e.status as PracticeStatus) === 'finished') {
    finishSession();
    return;
  }
  refreshLiveOnly();
}

function renderReport(
  report: { status: PracticeStatus; mismatches: ReturnType<PracticeEngine['getMismatches']> },
): HTMLElement {
  const box = h('div', { className: 'practice-report', 'data-testid': 'practice-report' });
  const title = report.status === 'finished' ? '练习完成' : '练习已提前结束';
  box.append(h('h3', {}, `${title}：组号核对报告`));
  const mismatches = report.mismatches;
  if (mismatches.length === 0) {
    box.append(h('p', { className: 'hint ok' }, '全部演奏位置的实际组号与应到组号一致，没有漏翻或翻过头。'));
    return box;
  }
  box.append(h('p', { className: 'hint warn' }, `共 ${mismatches.length} 次演奏位置的组号不符（漏翻或翻过头；后续均从实际组号接着练）：`));
  const table = h('table', { className: 'report-table' });
  table.append(h('thead', {}, h('tr', {},
    h('th', {}, '演奏位置（次序第几次）'), h('th', {}, '行号'),
    h('th', {}, '应到组号'), h('th', {}, '实到组号'))));
  const tbody = h('tbody');
  for (const m of mismatches) {
    tbody.append(h('tr', { className: 'fail' },
      h('td', {}, `第 ${m.position} 次`),
      h('td', {}, `第 ${m.line} 行`),
      h('td', {}, `第 ${m.expected} 组`),
      h('td', {}, `第 ${m.actual} 组`)));
  }
  table.append(tbody);
  box.append(table);
  return box;
}

function appendPracticeMessage(text: string, kind: 'error' | 'info'): void {
  const card = app.querySelector('.practice-card');
  if (!card) return;
  card.append(h('p', { className: `hint ${kind}`, 'data-testid': 'practice-msg' }, text));
}

/** 键盘翻组：焦点在输入控件上时不拦截，避免影响录入 */
function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

document.addEventListener('keydown', (ev: KeyboardEvent) => {
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  if (isTypingTarget(ev.target)) return;
  if (!session || session.engine.status !== 'running') return;
  ev.preventDefault();
  handleTurn(ev.key === 'ArrowRight' ? 1 : -1);
});

render();
