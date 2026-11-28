/**
 * 网页级冒烟测试（jsdom）：
 * 在无浏览器环境下加载 vite build 产物，模拟“试排 → 改休止 → 旧样标红 → 再试排 → 恢复”完整流程。
 * 运行前需先 npm run build。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');

let dom: JSDOM;
let document: Document;
let window: Window & typeof globalThis;

function click(selector: string): void {
  const el = document.querySelector<HTMLButtonElement>(selector)!;
  assert.ok(el, `找不到按钮 ${selector}`);
  assert.equal(el.disabled, false, `${selector} 不应被禁用`);
  el.click();
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
}

before(() => {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const jsFile = readFileSync(join(distDir, 'assets', readAssetsJsName()), 'utf8');
  dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  window = dom.window as unknown as Window & typeof globalThis;
  document = window.document;
  window.localStorage.clear();
  // 打印方法 jsdom 未实现，打桩
  (window as unknown as { print: () => void }).print = () => {};
  // jsdom 的 window 域没有 structuredClone（pretendToBeVisual 已提供 rAF/perf.now）
  if (typeof (window as unknown as { structuredClone?: unknown }).structuredClone !== 'function') {
    (window as unknown as { structuredClone: <T>(v: T) => T }).structuredClone = <T,>(v: T): T =>
      JSON.parse(JSON.stringify(v)) as T;
  }
  window.eval(jsFile);
});

function readAssetsJsName(): string {
  const files = readdirSync(join(distDir, 'assets'));
  const name = files.find((f) => f.endsWith('.js'));
  if (!name) throw new Error('dist/assets 下未找到构建产物 JS，请先运行 npm run build');
  return name;
}

after(() => {
  dom.window.close();
});

test('首次渲染：四个区块齐全，初始无校样', () => {
  assert.ok(document.querySelector('h1')?.textContent?.includes('纸谱排版'));
  const cards = document.querySelectorAll('.card');
  assert.equal(cards.length, 4);
  assert.match(document.querySelector('.proof-card')?.textContent ?? '', /尚未生成校样/);
  // 无校样时练习区只提示先试排
  assert.match(document.querySelector('.practice-card')?.textContent ?? '', /先在上面试排成功/);
  // 演奏次序默认 7 个行号 → 6 步休止输入
  assert.equal(document.querySelectorAll('.rest-table tbody tr').length, 6);
});

test('试排成功：生成 2 组校样，打印按钮可用', () => {
  click('button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
  const spreads = document.querySelectorAll('.spread');
  assert.equal(spreads.length, 2); // 6 行、每组上限 4 → 2 组
  // 第二组仅 2 行 → 右页留空
  assert.ok(document.querySelectorAll('.page.blank').length >= 1);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, false);
  // 跳转表：6→1 一步，需 4 拍、休止 4 拍，判定够用
  const rows = [...document.querySelectorAll('.jump-table tbody tr')].map((r) => r.textContent);
  assert.equal(rows.length, 1);
  assert.match(rows[0]!, /够用/);
});

test('把休止从 4 改成 0：旧校样保留并标红，打印被禁用', () => {
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  assert.equal(restInputs.length, 6);
  setInputValue(restInputs[5]!, '0'); // 最后一步 6→1 的休止
  const banner = document.querySelector('.proof-card .banner')?.textContent ?? '';
  assert.match(banner, /旧校样，不可打印/);
  assert.match(banner, /6 行 → 第 1 行|1 行/);
  // 跳转表对应行标红
  const failRow = document.querySelector('.jump-table tr.fail');
  assert.ok(failRow, '应有一行标红的失败跳转');
  assert.match(failRow.textContent ?? '', /来不及/);
  // 跨页上的红色提示
  assert.ok(document.querySelector('.jump-flag'));
  // 打印按钮禁用
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, true);
});

test('用新拍数重排：无解时提示且旧样保留', () => {
  click('section:nth-child(2) button.primary');
  const msg = document.querySelectorAll('.hint.error');
  assert.ok(msg.length >= 1);
  assert.match(msg[msg.length - 1]!.textContent ?? '', /无解/);
  // 旧校样仍在，仍是不可打印状态
  assert.equal(document.querySelectorAll('.spread').length, 2);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, true);
});

test('把休止恢复为 4 并重新试排：成功后才可打印', () => {
  const restInputs = document.querySelectorAll<HTMLInputElement>('.rest-table input');
  setInputValue(restInputs[5]!, '4');
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
  const printBtn = document.querySelector<HTMLButtonElement>('.proof-card button.primary')!;
  assert.equal(printBtn.disabled, false);
  assert.equal(document.querySelector('.jump-table tr.fail'), null);
});

test('改动行数后旧样同样判定为过期', () => {
  const nInput = document.querySelector<HTMLInputElement>('.grid3 input');
  setInputValue(nInput!, '8');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /旧校样，不可打印/);
});

/* ---------------- 跟拍练习（区块四） ---------------- */

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pressArrow(key: 'ArrowLeft' | 'ArrowRight'): void {
  // 真实浏览器中按键事件目标为当前焦点元素；jsdom 手动派发需显式指定
  const active = window.document.activeElement;
  const target = active instanceof window.HTMLElement ? active : document;
  target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function prepareFreshProof(): void {
  // 恢复示例数据并重新试排，得到可打印的 2 组校样
  const resetBtn = [...document.querySelectorAll('section:nth-child(2) button')].find(
    (b) => b.textContent?.includes('恢复示例数据'),
  ) as HTMLButtonElement;
  resetBtn.click();
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
}

test('练习参数校验：非正整数无法开练并提示', () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '0');
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  assert.match(document.querySelector('.practice-card')?.textContent ?? '', /正整数/);
  setInputValue(bpm, '600'); // 后续用例使用高速拍
});

test('漏翻后接着练：不翻组走完全程，报告列出每次不符的演奏位置与应到/实到组号', async () => {
  // 校样：行 1-4 在第 1 组、行 5-6 在第 2 组；次序 1,2,3,4,5,6,1
  // 默认每行 4 拍、bpm=600 → 一拍 0.1s，全程 28 拍 = 2.8s
  const startBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-start"]')!;
  assert.equal(startBtn.disabled, false);
  startBtn.click();
  // 实况区出现，实际组号从首个演奏行所在组（第 1 组）开始
  const live = document.querySelector('[data-testid="practice-live"]')!;
  assert.match(live.textContent ?? '', /实际组号：第 1 组/);
  assert.match(live.textContent ?? '', /当前演奏行：第 1 行/);
  assert.match(document.querySelector('[data-testid="practice-status"]')?.textContent ?? '', /进行中/);
  // 全程不按方向键 → 漏翻
  await sleep(3200);
  const report = document.querySelector('[data-testid="practice-report"]')!;
  assert.match(report.textContent ?? '', /练习完成/);
  const failRows = report.querySelectorAll('tr.fail');
  assert.equal(failRows.length, 2); // 第 5、6 次演奏应到第 2 组、实到第 1 组
  const cells0 = [...failRows[0]!.querySelectorAll('td')].map((c) => c.textContent);
  assert.deepEqual(cells0, ['第 5 次', '第 5 行', '第 2 组', '第 1 组']);
  const cells1 = [...failRows[1]!.querySelectorAll('td')].map((c) => c.textContent);
  assert.deepEqual(cells1, ['第 6 次', '第 6 行', '第 2 组', '第 1 组']);
});

test('暂停停表并忽略翻组键，恢复后继续走拍', async () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '600');
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  const pauseBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-pause"]')!;
  pauseBtn.click();
  assert.match(document.querySelector('[data-testid="practice-status"]')?.textContent ?? '', /已暂停/);
  const groupBefore = document.querySelector('[data-testid="practice-group"]')?.textContent ?? '';
  pressArrow('ArrowRight'); // 暂停期间应被忽略
  await sleep(60);
  assert.equal(
    document.querySelector('[data-testid="practice-group"]')?.textContent,
    groupBefore,
  );
  pauseBtn.click(); // 继续
  assert.match(document.querySelector('[data-testid="practice-status"]')?.textContent ?? '', /进行中/);
  pressArrow('ArrowRight'); // 恢复后翻组生效
  assert.match(document.querySelector('[data-testid="practice-group"]')?.textContent ?? '', /第 2 组/);
  (document.querySelector('[data-testid="practice-stop"]') as HTMLButtonElement).click();
  assert.match(document.querySelector('[data-testid="practice-report"]')?.textContent ?? '', /提前结束/);
});

test('页面卡顿后逐次补判：长时间不刷新后一次走完，不符记录仍逐次完整', async () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '6000'); // 一拍 10ms，全程 280ms
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  // 阻塞主线程模拟卡顿：整个练习在阻塞期间结束
  const blockUntil = Date.now() + 500;
  while (Date.now() < blockUntil) {
    // 忙等
  }
  await sleep(20);
  const report = document.querySelector('[data-testid="practice-report"]')!;
  const failRows = report.querySelectorAll('tr.fail');
  // 全程未翻组：第 5、6 次（行 5、6）应到第 2 组而实到第 1 组，补判不漏
  assert.equal(failRows.length, 2);
  assert.match(failRows[0]!.textContent ?? '', /第 5 次/);
  assert.match(failRows[1]!.textContent ?? '', /第 6 次/);
});

test('本轮按开练时的校样冻结：练习中改动行数，本轮仍按旧校样走完', async () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '600');
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  assert.ok(document.querySelector('[data-testid="practice-frozen"]'));
  // 练习进行中改动谱面参数（旧校样变过期）
  const nInput = document.querySelector<HTMLInputElement>('.grid3 input')!;
  setInputValue(nInput, '7');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /旧校样，不可打印/);
  // 冻结提示仍在，练习实况仍在更新
  assert.ok(document.querySelector('[data-testid="practice-frozen"]'));
  assert.match(document.querySelector('[data-testid="practice-status"]')?.textContent ?? '', /进行中/);
  await sleep(3200);
  const report = document.querySelector('[data-testid="practice-report"]')!;
  // 仍按开练时 6 行 2 组校样判定：漏翻 → 第 5、6 次不符
  assert.equal(report.querySelectorAll('tr.fail').length, 2);
});

test('练习中重新试排：本轮仍按开练时校样走，练完后才允许开新一轮', async () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '600');
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  // 练习中再次试排（新校样生成）
  click('section:nth-child(2) button.primary');
  assert.match(document.querySelector('.proof-card .banner')?.textContent ?? '', /可打印/);
  // 冻结提示与实况仍在，开始按钮保持禁用
  assert.ok(document.querySelector('[data-testid="practice-frozen"]'));
  const startBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-start"]')!;
  assert.equal(startBtn.disabled, true);
  await sleep(3200);
  // 仍按开练时的 2 组校样判定：漏翻 → 第 5、6 次不符
  const report = document.querySelector('[data-testid="practice-report"]')!;
  assert.equal(report.querySelectorAll('tr.fail').length, 2);
  // 练完后开始按钮恢复可用
  assert.equal(
    document.querySelector<HTMLButtonElement>('[data-testid="practice-start"]')!.disabled,
    false,
  );
});

test('正确翻组时报告全对；输入框聚焦时方向键不触发翻组', async () => {
  prepareFreshProof();
  const bpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  setInputValue(bpm, '600');
  (document.querySelector('[data-testid="practice-start"]') as HTMLButtonElement).click();
  // 开练会整卡重绘，需重新拿到输入框引用；焦点放在输入框上按方向键不应翻组
  const focusedBpm = document.querySelector<HTMLInputElement>('[data-testid="practice-bpm"]')!;
  focusedBpm.focus();
  pressArrow('ArrowRight');
  assert.match(document.querySelector('[data-testid="practice-group"]')?.textContent ?? '', /第 1 组/);
  focusedBpm.blur();
  // 第 5 次起拍在 16 拍（1.6s）前翻到第 2 组；第 7 次起拍在 24 拍（2.4s）前翻回第 1 组
  await sleep(1200);
  pressArrow('ArrowRight');
  await sleep(1000);
  assert.match(document.querySelector('[data-testid="practice-group"]')?.textContent ?? '', /第 2 组/);
  await sleep(150);
  pressArrow('ArrowLeft');
  await sleep(1200);
  const report = document.querySelector('[data-testid="practice-report"]')!;
  assert.match(report.textContent ?? '', /组号一致/);
  assert.equal(report.querySelectorAll('tr.fail').length, 0);
});
