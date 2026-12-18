// 浏览器点击级回归（真实点击，不是只测 judge 函数）
// 运行：node tests/regression.mjs —— 脚本自起本地 http 服务（english-h5-test 根目录，端口 8931）
// 依赖：~/workspace/e2e-tools 的 playwright-core + chrome-headless-shell；
//       假麦克风音频 /tmp/kidtest/k3.wav（真人读 schoolbag 句）、/tmp/kidtest/wrongword.wav（第 2 句片段，全错词）
import { chromium } from '/home/hatch/workspace/e2e-tools/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import http from 'node:http';

const EXE = process.env.HOME + '/workspace/e2e-tools/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = process.env.HOME + '/workspace/english-h5-test';
const BASE = 'http://127.0.0.1:8931/speak-demo/';
const K3 = '/tmp/kidtest/k3.wav';
const WRONG = '/tmp/kidtest/wrongword.wav';

let fail = 0;
function check(name, cond, extra = '') {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (extra ? ' | ' + extra : ''));
  if (!cond) fail++;
}

// 起静态服务（若 8931 已有服务则复用）
async function ensureServer() {
  const up = await new Promise((res) => {
    const req = http.get(BASE, (r) => { r.resume(); res(r.statusCode === 200); });
    req.on('error', () => res(false));
    req.setTimeout(1500, () => { req.destroy(); res(false); });
  });
  if (up) return null;
  const p = spawn('python3', ['-m', 'http.server', '8931'], { cwd: ROOT, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1200));
  return p;
}

// 假麦克风是浏览器启动参数，每个场景单独启一个浏览器实例
async function openPage({ fakeAudio = K3, initScript = null, fakeMic = true } = {}) {
  const args = ['--autoplay-policy=no-user-gesture-required'];
  if (fakeMic) {
    args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + fakeAudio);
  }
  const browser = await chromium.launch({ executablePath: EXE, args });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 200)));
  if (initScript) await page.addInitScript(initScript);
  await page.goto(BASE);
  await page.waitForFunction(() => window.__speakDemo && window.__speakDemo.ready, null, { timeout: 180000 });
  return { ctx, page, close: () => browser.close() };
}

async function recordSentence(page, ms) {
  await page.click('#card-0 .rec-btn');
  await page.waitForTimeout(ms);
  await page.click('#card-0 .rec-btn');
}
const cardText = (page) => page.evaluate(() => document.querySelector('#card-0 .result').textContent);
const liveMsg = (page) => page.evaluate(() => document.querySelector('#card-0 .live-msg').textContent);
async function waitResult(page, substr, timeout = 90000) {
  await page.waitForFunction((s) => {
    const b = document.querySelector('#card-0 .result');
    return b && b.textContent.includes(s);
  }, substr, { timeout });
}

const server = await ensureServer();

// ---------- T0：页面内 judgetest（宽松档正/负例 + 标准档 6 条，跑真实 judge.js） ----------
{
  const { page, close } = await openPage({});
  await page.goto(BASE + '?judgetest=1');
  await page.waitForFunction(() => document.getElementById('selftest-result').textContent.startsWith('DONE'), null, { timeout: 60000 });
  const out = await page.evaluate(() => document.getElementById('selftest-result').textContent.slice(5));
  const r = JSON.parse(out).judge;
  check('T0 标准 tiny3 仍 word-retry', r.tiny3.verdict === 'word-retry');
  check('T0 标准 base1 pass', r.base1.verdict === 'pass');
  check('T0 宽松 scoop back 整句过', r.lenientScoopBack.verdict === 'pass' && r.lenientScoopBack.lenientWord === 'schoolbag', JSON.stringify(r.lenientScoopBack));
  check('T0 宽松负例 banana 不过', r.lenientBanana.verdict !== 'pass');
  check('T0 宽松负例 school bus 不过', r.lenientSchoolBus.verdict !== 'pass');
  check('T0 宽松负例 漏读一半不过', r.lenientHalf.verdict !== 'pass');
  await close();
}

// ---------- T1：标准档词级重试全程（卡死回归：录音中停止控件必须存活） ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  check('T1 整句判定 word-retry（只卡 schoolbag）', (await cardText(page)).includes('schoolbag'));
  await page.click('#card-0 .word-rec');
  await page.waitForTimeout(700);
  const during = await page.evaluate(() => {
    const b = document.querySelector('#card-0 .word-rec');
    return {
      btnAlive: !!b,
      isRecording: !!b && b.classList.contains('recording'),
      btnText: b ? b.textContent : null,
      resultKept: !!document.querySelector('#card-0 .result .words'),
      msg: document.querySelector('#card-0 .live-msg').textContent,
    };
  });
  check('T1 点红词后停止控件存活（根因回归）', during.btnAlive && during.isRecording, JSON.stringify(during));
  check('T1 录音中结果区未被冲掉', during.resultKept === true);
  await page.waitForTimeout(5500); // 录满一整遍，让转写含 schoolbag 区
  await page.click('#card-0 .word-rec'); // 再点 = 停止
  await waitResult(page, '过了');
  const t = await cardText(page);
  check('T1 词级重试通过、整句过', t.includes('✓ 过了'), t.replace(/\s+/g, ' ').slice(0, 120));
  await close();
}

// ---------- T2：标准档跟读通过路径（同词两次不过 → 带读跟读即过，单独标记） ----------
{
  const { page, close } = await openPage({ fakeAudio: WRONG });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 3000);
  await waitResult(page, '你说的是');
  check('T2 错词音频整句不过（partial）', (await cardText(page)).includes('还没读对'));
  const wordBtn = '#card-0 .word-rec[data-word="schoolbag"]';
  // 等一次完整的「停止→识别→重渲染」周期：旧结果节点被 innerHTML 替换即视为完成，避免被上一轮的旧文案骗过
  const waitRenderCycle = async () => {
    await page.evaluate(() => { window.__rcMarker = document.querySelector('#card-0 .result .transcript'); });
    await page.waitForFunction(() => !window.__rcMarker || !window.__rcMarker.isConnected, null, { timeout: 90000 });
  };
  for (let attempt = 1; attempt <= 2; attempt++) {
    await page.click(wordBtn);
    await page.waitForTimeout(2600);
    await page.click(wordBtn); // 停止
    await waitRenderCycle();
  }
  const t2 = await cardText(page);
  check('T2 两次不过后进入跟读路径', t2.includes('跟读') && t2.includes('读了两次还没过'), t2.replace(/\s+/g, ' ').slice(0, 160));
  await page.click(wordBtn); // 跟读录音
  await page.waitForTimeout(2200);
  await page.click(wordBtn); // 停止 → 跟读通过
  await page.waitForFunction(() => !!document.querySelector('#card-0 .w.shadow'), null, { timeout: 90000 });
  const chip = await page.evaluate(() => document.querySelector('#card-0 .w.shadow').textContent);
  check('T2 跟读通过单独标记（蓝 chip）', chip.includes('schoolbag') && chip.includes('跟读'), chip);
  await close();
}

// ---------- T3：跳过出口（记为跳过，不算通过，整句可完成） ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  await page.click('#card-0 .skip-btn');
  await page.waitForFunction(() => !!document.querySelector('#card-0 .w.skipped'), null, { timeout: 15000 });
  const t = await cardText(page);
  check('T3 跳过单独标记且整句完成', t.includes('（跳过）') && t.includes('✓ 过了') && t.includes('跳过了'), t.replace(/\s+/g, ' ').slice(0, 140));
  await close();
}

// ---------- T4：录音启动失败 → 可见提示 + 状态回滚 + 可重试 ----------
{
  const init = () => {
    const Orig = window.MediaRecorder;
    window.MediaRecorder = function (...a) {
      const mr = new Orig(...a);
      mr.start = () => { throw new Error('forced start failure'); };
      return mr;
    };
  };
  const { page, close } = await openPage({ initScript: init });
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('录音启动失败'), null, { timeout: 30000 });
  const btnText = await page.evaluate(() => document.querySelector('#card-0 .rec-btn').textContent);
  check('T4 启动失败有可见提示且按钮复位', btnText.includes('录音'), btnText + ' / ' + (await liveMsg(page)));
  await page.click('#card-0 .rec-btn'); // 再点一次：应再次干净报错，不许楔死
  await page.waitForTimeout(600);
  check('T4 失败后可再次尝试（不卡死）', (await liveMsg(page)).includes('录音启动失败'));
  await close();
}

// ---------- T5：麦克风不可用 → 可见提示 + 状态回滚 ----------
{
  const init = () => { if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = undefined; };
  const { page, close } = await openPage({ initScript: init });
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('麦克风打不开'), null, { timeout: 30000 });
  const btnText = await page.evaluate(() => document.querySelector('#card-0 .rec-btn').textContent);
  check('T5 麦克风不可用有可见提示且按钮可用', btnText.includes('录音'), btnText + ' / ' + (await liveMsg(page)));
  await close();
}

// ---------- T6：带句重读（点红词 → 整句摆出、目标词高亮 → 整句再读 → 词级判定收尾） ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  await page.click('#card-0 .word-rec');
  await page.waitForFunction(() => {
    const el = document.querySelector('#card-0 .retry-ctx');
    return el && el.style.display === 'block';
  }, null, { timeout: 30000 });
  const ctx = await page.evaluate(() => {
    const el = document.querySelector('#card-0 .retry-ctx');
    return { html: el.innerHTML, text: el.textContent };
  });
  check('T6 带句重读显示整句且目标词高亮', ctx.html.includes('<mark>schoolbag</mark>'), ctx.text);
  await page.waitForTimeout(5500); // 整句录满一遍
  await page.click('#card-0 .word-rec'); // 停止 → 整句判定仍卡 schoolbag → 词级判定（scoop back 音近）收尾
  await waitResult(page, '过了');
  const t = await cardText(page);
  check('T6 带句重读后整句过', t.includes('✓ 过了'), t.replace(/\s+/g, ' ').slice(0, 120));
  await close();
}

// ---------- T7：失败辅导只给分解带读（小学版无文字讲解；整句首错不弹、词重读首败才出现、跟读路径保留） ----------
{
  const { page, close } = await openPage({ fakeAudio: WRONG });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 3000);
  await waitResult(page, '你说的是');
  const early = await page.evaluate(() => ({
    coach: !!document.querySelector('#card-0 .coach'),
    tipEls: document.querySelectorAll('#card-0 .tip, #card-0 .tip-zh, #card-0 [data-tip]').length,
  }));
  check('T7 整句第一次判错不弹辅导（无分解带读区）', early.coach === false);
  check('T7 小学版无文字讲解元素', early.tipEls === 0);
  const wordBtn = '#card-0 .word-rec[data-word="schoolbag"]';
  const waitCycle = async () => {
    await page.evaluate(() => { window.__rc7 = document.querySelector('#card-0 .result .transcript'); });
    await page.waitForFunction(() => !window.__rc7 || !window.__rc7.isConnected, null, { timeout: 90000 });
  };
  await page.click(wordBtn);
  await page.waitForTimeout(2600);
  await page.click(wordBtn); // 停止 → 带句重读首败
  await waitCycle();
  const mid = await page.evaluate(() => {
    const c = document.querySelector('#card-0 .coach[data-word="schoolbag"]');
    return {
      coach: !!c,
      steps: c ? c.querySelector('.coach-steps').textContent.replace(/\s+/g, ' ').trim() : '',
      hasPlay: !!document.querySelector('#card-0 .coach-play[data-word="schoolbag"]'),
      tipEls: document.querySelectorAll('#card-0 .tip, #card-0 .tip-zh, #card-0 [data-tip]').length,
    };
  });
  check('T7 词重读首败后分解带读出现（拼读段对应目标词）',
    mid.coach && mid.steps.includes('school') && mid.steps.includes('bag') && mid.steps.includes('schoolbag') && mid.hasPlay,
    JSON.stringify(mid));
  check('T7 出现辅导时仍无文字讲解元素', mid.tipEls === 0);
  await page.click(wordBtn);
  await page.waitForTimeout(2600);
  await page.click(wordBtn); // 停止 → 两次不过进跟读路径
  await waitCycle();
  const late = await page.evaluate(() => ({
    coach: !!document.querySelector('#card-0 .coach[data-word="schoolbag"]'),
    verdict: document.querySelector('#card-0 .result').textContent,
  }));
  check('T7 跟读兜底路径里分解带读仍可见', late.coach && late.verdict.includes('跟读'), late.verdict.replace(/\s+/g, ' ').slice(0, 140));
  await close();
}

if (server) server.kill();
console.log(fail ? ('\n共 ' + fail + ' 条 FAIL') : '\n全部 PASS');
process.exit(fail ? 1 : 0);
