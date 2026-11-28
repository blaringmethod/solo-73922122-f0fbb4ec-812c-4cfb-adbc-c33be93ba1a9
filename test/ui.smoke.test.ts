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

test('首次渲染：三个区块齐全，初始无校样', () => {
  assert.ok(document.querySelector('h1')?.textContent?.includes('纸谱排版'));
  const cards = document.querySelectorAll('.card');
  assert.equal(cards.length, 3);
  assert.match(document.querySelector('.proof-card')?.textContent ?? '', /尚未生成校样/);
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
