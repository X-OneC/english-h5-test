// 词级判定离线单测：node test-judge.mjs
// 用例 = 小朋友真人读第一句的 6 条实测转写（tiny.en × 3 + base.en × 3）
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const J = require('./judge.js');

const S1 = { en: 'I have a new schoolbag.', keywords: ['have', 'new', 'schoolbag'], hard: 'schoolbag' };

let fail = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) fail++;
}
function marks(r) { return r.words.map((w) => (w.ok ? '✓' : '✗') + w.word).join(' '); }

// 1) base #1：school bag 合并 → 整句过
let r = J.judgeSentence('I have a new school bag!', S1);
check('base#1 整句过', r.verdict === 'pass' && r.missed.length === 0, marks(r));

// 2) tiny #2 / #3、base #2 / #3：框架词全对，只卡 schoolbag → word-retry
for (const [name, t] of [
  ['tiny#2', 'I have a new scuba bat'],
  ['tiny#3', 'I have a new scoop back'],
  ['base#2', 'I have a new Suge bag'],
  ['base#3', 'I have a new scoop back'],
]) {
  r = J.judgeSentence(t, S1);
  check(name + ' 只卡 schoolbag 走词级重试',
    r.verdict === 'word-retry' && r.missed.length === 1 && r.missed[0] === 'schoolbag' &&
    r.words.filter((w) => w.ok).length === 4,
    marks(r));
}

// 3) tiny #1：连 "a new" 都糊了 → partial（i/have 记对，逐词标出，不整句误杀）
//    注：此条转写本身把 a/new 也读糊了，达不到「只卡 schoolbag」，按 partial 验。
r = J.judgeSentence('I have onions to goop back', S1);
check('tiny#1 partial 且 i/have 记对、schoolbag 在缺词内',
  r.verdict === 'partial' && r.words[0].ok && r.words[1].ok && r.missed.includes('schoolbag'),
  marks(r));

// 4) 词级重读判定（放宽：合并/音近）
check('词重读 school bag → 过', J.judgeWord('school bag', 'schoolbag').pass === true);
check('词重读 schoolbag → 过', J.judgeWord('schoolbag', 'schoolbag').pass === true);
let jw = J.judgeWord('scoop back', 'schoolbag');
check('词重读 scoop back → 过（音近）', jw.pass === true, 'sim=' + jw.sim.toFixed(2));
jw = J.judgeWord('banana', 'schoolbag');
check('词重读 banana → 不过', jw.pass === false, 'sim=' + jw.sim.toFixed(2));
check('词重读 空转写 → 不过', J.judgeWord('', 'schoolbag').pass === false);

// 5) 其余四句各来一条正常转写，确认不误判
for (const [en, t] of [
  ['It is blue and big.', 'It is blue and big.'],
  ['I put my books in it.', 'I put my books in it.'],
  ['I put my pencils in it too.', 'I put my pencils in it too.'],
  ['I take it to school every day.', 'I take it to school every day.'],
]) {
  r = J.judgeSentence(t, { en, keywords: [], hard: '' });
  check('正常转写整句过: ' + en, r.verdict === 'pass', marks(r));
}

console.log(fail ? `\n${fail} 条未过` : '\n全部通过');
process.exit(fail ? 1 : 0);
