// 浏览器点击级回归（真实点击，不是只测 judge 函数）
// 运行：node tests/regression.mjs —— 脚本自起本地 http 服务（english-h5-test 根目录，端口 8931）
// 依赖：~/workspace/e2e-tools 的 playwright-core + chrome-headless-shell；
//       假麦克风音频 /tmp/kidtest/k3.wav（真人读 schoolbag 句）、/tmp/kidtest/wrongword.wav（第 2 句片段，全错词）
import { chromium } from '/home/hatch/workspace/e2e-tools/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';

const EXE = process.env.HOME + '/workspace/e2e-tools/browsers/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = process.env.HOME + '/workspace/english-h5-test';
const BASE = 'http://127.0.0.1:8931/speak-demo/';
const K3 = '/tmp/kidtest/k3.wav';
// 错词样本用去头尾静音的版本：原 wrongword.wav 有约 1.75s 头部静音和多处长死区，
// 短时单词录音窗口落进死区会被「没录上」分流（产品行为正确），使跟读路径用例不确定。
// 去静音后任何录音窗口都含足够语音，判定结果确定。生成失败则退回原文件。
const WRONG_TRIM = '/tmp/kidtest/wrongword-trim.wav';
if (!existsSync(WRONG_TRIM)) {
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', '/tmp/kidtest/wrongword.wav',
      '-af', 'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.3,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.3,areverse',
      WRONG_TRIM]);
  } catch (e) { /* 退回原文件 */ }
}
const WRONG = existsSync(WRONG_TRIM) ? WRONG_TRIM : '/tmp/kidtest/wrongword.wav';
const SILENCE = '/tmp/kidtest/silence.wav';
// 静音样本（3 秒全零，16kHz 单声道 16-bit WAV）：不存在则生成
if (!existsSync(SILENCE)) {
  const n = 16000 * 3;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24); buf.writeUInt32LE(32000, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  writeFileSync(SILENCE, buf);
}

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
  const kind = await page.evaluate(() => window.__speakDemo.captureKind);
  check('T1 走 Web Audio 直采（非 MediaRecorder）', kind === 'worklet' || kind === 'script', 'kind=' + kind);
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
  await page.click(wordBtn); // 跟读录音（录满 5s：错词样本含静音段，短窗口可能落进静音区被判没录上）
  await page.waitForTimeout(5000);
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

// ---------- T4：MediaRecorder 不可用 → Web Audio 直采仍可录音判定（证明主路不依赖 MediaRecorder） ----------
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
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  const kind = await page.evaluate(() => window.__speakDemo.captureKind);
  check('T4 MediaRecorder 损坏时 Web Audio 直采仍完成判定', (await cardText(page)).includes('schoolbag'), 'kind=' + kind);
  check('T4 采集路径为 worklet/script（非 mediarecorder）', kind === 'worklet' || kind === 'script', 'kind=' + kind);
  await close();
}

// ---------- T4b：Web Audio 与 MediaRecorder 双路皆坏 → 录音启动失败可见提示 + 回滚 + 可重试 ----------
{
  const init = () => {
    window.AudioContext = undefined;
    window.webkitAudioContext = undefined;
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
  check('T4b 双路皆坏时启动失败有可见提示且按钮复位', btnText.includes('录音'), btnText + ' / ' + (await liveMsg(page)));
  await page.click('#card-0 .rec-btn'); // 再点一次：应再次干净报错，不许楔死
  await page.waitForTimeout(600);
  check('T4b 失败后可再次尝试（不卡死）', (await liveMsg(page)).includes('录音启动失败'));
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

// ---------- T6：带句重读（点「放回句子里读」→ 整句摆出、目标词高亮 → 整句再读 → 合并收尾） ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  const hasBoth = await page.evaluate(() => ({
    word: !!document.querySelector('#card-0 .word-rec[data-word="schoolbag"]'),
    ctx: !!document.querySelector('#card-0 .word-ctx[data-word="schoolbag"]'),
  }));
  check('T6 红词双入口并存（只读词 + 放回句子里读）', hasBoth.word && hasBoth.ctx, JSON.stringify(hasBoth));
  await page.click('#card-0 .word-ctx');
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
  await page.click('#card-0 .word-ctx'); // 停止 → 整句判定仍卡 schoolbag → 词级判定（scoop back 音近）收尾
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
  await page.waitForTimeout(4000);
  await page.click(wordBtn); // 停止 → 重读首败（4s 窗口避开错词样本的静音段）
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

// ---------- T8a：解码失败（Web Audio 被关 + 兜底路径解码抛错）→ 没录上：不标红、不计失败次数、不覆盖已有成绩 ----------
{
  const init = () => {
    window.__breakAC = false;
    window.__failDecode = false;
    const RealAC = window.AudioContext;
    window.AudioContext = function (...a) {
      if (window.__breakAC) throw new Error('AC unavailable');
      return new RealAC(...a);
    };
    const orig = OfflineAudioContext.prototype.decodeAudioData;
    OfflineAudioContext.prototype.decodeAudioData = function (buf) {
      if (window.__failDecode) return Promise.reject(new Error('Decoding failed'));
      return orig.call(this, buf);
    };
  };
  const { page, close } = await openPage({ fakeAudio: K3, initScript: init });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  const base = await page.evaluate(() => ({
    ok: document.querySelectorAll('#card-0 .w.ok').length,
    transcript: document.querySelector('#card-0 .result .transcript').textContent,
  }));
  check('T8a 基线 4 对 1 错', base.ok === 4, base.transcript);
  await page.evaluate(() => { window.__breakAC = true; window.__failDecode = true; });
  // 整句录音：走 MediaRecorder 兜底 → 解码抛错 → 应走没录上
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .rec-btn').textContent.includes('停止'), null, { timeout: 15000 });
  await page.waitForTimeout(400);
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('没录上'), null, { timeout: 30000 });
  const afterFail = await page.evaluate(() => ({
    ok: document.querySelectorAll('#card-0 .w.ok').length,
    miss: document.querySelectorAll('#card-0 .word-rec').length,
    transcript: document.querySelector('#card-0 .result .transcript').textContent,
    allText: document.querySelector('#card-0').textContent,
    kind: window.__speakDemo.captureKind,
  }));
  check('T8a 解码失败走没录上（经 MediaRecorder 兜底）、已有成绩不被覆盖',
    afterFail.ok === 4 && afterFail.miss === 1 && afterFail.transcript === base.transcript && afterFail.kind === 'mediarecorder',
    JSON.stringify(afterFail).slice(0, 200));
  check('T8a 用户可见文案无英文技术报错', !afterFail.allText.includes('Decoding failed'));
  // 单词录音连续两次解码失败 → 不计失败次数（不进跟读路径）
  for (let i = 0; i < 2; i++) {
    await page.click('#card-0 .word-rec');
    await page.waitForFunction(() => document.querySelector('#card-0 .word-rec').textContent.includes('停止'), null, { timeout: 15000 });
    await page.waitForTimeout(400);
    await page.click('#card-0 .word-rec');
    await page.waitForFunction(() => !document.querySelector('#card-0 .word-rec').classList.contains('recording'), null, { timeout: 30000 });
    await page.waitForTimeout(600);
  }
  const btnLabel = await page.evaluate(() => document.querySelector('#card-0 .word-rec').dataset.label);
  const cardTxt = await cardText(page);
  check('T8a 没录上不计失败次数（未进跟读路径）', !cardTxt.includes('读了两次还没过') && !(btnLabel || '').includes('跟读'), 'label=' + btnLabel);
  // 恢复后：单词重读可正常通过
  await page.evaluate(() => { window.__breakAC = false; window.__failDecode = false; });
  await page.click('#card-0 .word-rec');
  await page.waitForTimeout(5500);
  await page.click('#card-0 .word-rec');
  await waitResult(page, '过了');
  check('T8a 恢复后单词重读可正常通过', (await cardText(page)).includes('✓ 过了'));
  await close();
}

// ---------- T8b：静音录音 → 没录上（不进判定、无词标红）；静音转写标记识别；普通浏览器不显示环境提示 ----------
{
  const { page, close } = await openPage({ fakeAudio: SILENCE });
  await page.click('#card-0 .rec-btn');
  await page.waitForTimeout(2200);
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('没录上'), null, { timeout: 30000 });
  const st = await page.evaluate(() => ({
    miss: document.querySelectorAll('#card-0 .w.miss').length,
    resultShown: document.querySelector('#card-0 .result').style.display === 'block',
    envTip: document.getElementById('envTip').style.display === 'block',
    sil1: window.__speakDemo.isNoCaptureText('[ Silence ]'),
    sil2: window.__speakDemo.isNoCaptureText('(silence)'),
    sil3: window.__speakDemo.isNoCaptureText(''),
    sil4: window.__speakDemo.isNoCaptureText('[BLANK_AUDIO]'),
    real: window.__speakDemo.isNoCaptureText('I have a new schoolbag.'),
  }));
  check('T8b 静音录音走没录上、无词标红、无结果渲染', st.miss === 0 && st.resultShown === false, JSON.stringify(st));
  check('T8b 静音转写标记识别正确（含 [BLANK_AUDIO]）', st.sil1 && st.sil2 && st.sil3 && st.sil4 && !st.real);
  check('T8b 普通浏览器不显示环境提示', st.envTip === false);
  await close();
}

// ---------- T8c：超短录音（<0.4s）→ 没录上 ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .rec-btn').textContent.includes('停止'), null, { timeout: 15000 });
  await page.waitForTimeout(150);
  await page.click('#card-0 .rec-btn');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('没录上'), null, { timeout: 30000 });
  const miss = await page.evaluate(() => document.querySelectorAll('#card-0 .w.miss').length);
  check('T8c 超短录音走没录上、无词标红', miss === 0);
  await close();
}

// ---------- T9：成绩只进不退（带句重读转写里目标词对了、已对的 have 被听错 → 合并后全绿判过，have 不翻案） ----------
{
  const { page, close } = await openPage({ fakeAudio: K3 });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  const before = await page.evaluate(() => [...document.querySelectorAll('#card-0 .w.ok')].map((e) => e.textContent));
  check('T9 首判 4 对 1 错', before.length === 4, before.join(','));
  // 模拟带句重读的转写：schoolbag 读对了，但已判对的 have 被引擎听成 has
  await page.evaluate(() => window.__speakDemo.applyCtxTranscript(0, 'I has a new schoolbag'));
  const after = await page.evaluate(() => {
    const chips = [...document.querySelectorAll('#card-0 .words .w')];
    const have = chips.find((e) => e.textContent === 'have');
    return {
      ok: document.querySelectorAll('#card-0 .w.ok').length,
      missBtns: document.querySelectorAll('#card-0 .word-rec').length,
      haveOk: !!have && have.classList.contains('ok'),
      text: document.querySelector('#card-0 .result').textContent,
    };
  });
  check('T9 合并后 5 词全绿、整句判过', after.ok === 5 && after.missBtns === 0 && after.text.includes('✓ 过了'),
    JSON.stringify({ ok: after.ok, missBtns: after.missBtns }));
  check('T9 已判对的 have 未被翻案', after.haveOk === true);
  await close();
}

// ---------- T10：环境提示（App 内置浏览器 UA + 录音能力不完整 → 显示；只提示不拦截） ----------
{
  const browser = await chromium.launch({ executablePath: EXE, args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Aweme/28.0.0',
  });
  const page = await ctx.newPage();
  await page.addInitScript(() => { try { window.MediaRecorder = undefined; } catch (e) { /* 忽略 */ } });
  await page.goto(BASE);
  await page.waitForTimeout(1500);
  const shown = await page.evaluate(() => document.getElementById('envTip').style.display === 'block');
  check('T10 抖音内置浏览器且能力不完整时显示环境提示', shown === true);
  await browser.close();
}

// ---------- T11：同句交替「正常 / 空白」——空白那次不标红不计失败，正常那次照常判过 ----------
// 空白用打桩实现：__blankCapture 时 createMediaStreamSource 返回零信号源，模拟 WebView 间歇交白卷（死流）。
{
  const init = () => {
    window.__blankCapture = false;
    const orig = AudioContext.prototype.createMediaStreamSource;
    AudioContext.prototype.createMediaStreamSource = function (stream) {
      if (window.__blankCapture) {
        const g = this.createGain();
        const c = this.createConstantSource();
        c.offset.value = 0;
        c.connect(g);
        c.start();
        return g;
      }
      return orig.call(this, stream);
    };
  };
  const { page, close } = await openPage({ fakeAudio: K3, initScript: init });
  await page.selectOption('#modeSel', 'standard');
  await recordSentence(page, 5000);
  await waitResult(page, '就差一个词');
  const base = await page.evaluate(() => ({
    ok: document.querySelectorAll('#card-0 .w.ok').length,
    transcript: document.querySelector('#card-0 .result .transcript').textContent,
  }));
  check('T11 基线正常录音 4 对 1 错', base.ok === 4, base.transcript);
  // 空白那次：单词录音交白卷 → 没录上
  await page.evaluate(() => { window.__blankCapture = true; });
  await page.click('#card-0 .word-rec');
  await page.waitForFunction(() => document.querySelector('#card-0 .word-rec').textContent.includes('停止'), null, { timeout: 15000 });
  await page.waitForTimeout(1500);
  await page.click('#card-0 .word-rec');
  await page.waitForFunction(() => document.querySelector('#card-0 .live-msg').textContent.includes('没录上'), null, { timeout: 30000 });
  const afterBlank = await page.evaluate(() => ({
    ok: document.querySelectorAll('#card-0 .w.ok').length,
    transcript: document.querySelector('#card-0 .result .transcript').textContent,
    label: document.querySelector('#card-0 .word-rec').dataset.label,
    text: document.querySelector('#card-0 .result').textContent,
  }));
  check('T11 空白那次不标红、不覆盖成绩', afterBlank.ok === 4 && afterBlank.transcript === base.transcript, JSON.stringify(afterBlank).slice(0, 160));
  check('T11 空白那次不计失败次数（未进跟读）', !(afterBlank.label || '').includes('跟读') && !afterBlank.text.includes('读了两次还没过'), 'label=' + afterBlank.label);
  // 再切回正常：照常判过（交替互不影响）
  await page.evaluate(() => { window.__blankCapture = false; });
  await page.click('#card-0 .word-rec');
  await page.waitForTimeout(5500);
  await page.click('#card-0 .word-rec');
  await waitResult(page, '过了');
  check('T11 空白之后正常那次照常判过', (await cardText(page)).includes('✓ 过了'));
  await close();
}

if (server) server.kill();
console.log(fail ? ('\n共 ' + fail + ' 条 FAIL') : '\n全部 PASS');
process.exit(fail ? 1 : 0);
