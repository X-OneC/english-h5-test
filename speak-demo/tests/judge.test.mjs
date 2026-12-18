// 判定层回归（node）：node tests/judge.test.mjs
// 覆盖：原 6 条真人转写（标准档期望不变）+ 宽松档正例 + 宽松档三条负例（红线）
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const J = require('../judge.js');

const S1 = { en: 'I have a new schoolbag.', keywords: ['have', 'new', 'schoolbag'], hard: 'schoolbag' };
let fail = 0;
function check(name, cond, detail) {
  console.log((cond ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''));
  if (!cond) fail++;
}
const marks = (r) => r.words.map((w) => (w.ok ? '✓' : '✗') + w.word + (w.lenient ? '(音近)' : '')).join(' ');

// ---- 标准档：原 6 条真人实测转写，期望与上线版一致 ----
let r = J.judgeSentence('I have a new school bag!', S1);
check('标准 base#1 整句过', r.verdict === 'pass' && r.missed.length === 0, marks(r));
for (const [name, t] of [
  ['tiny#2', 'I have a new scuba bat'],
  ['tiny#3', 'I have a new scoop back'],
  ['base#2', 'I have a new Suge bag'],
  ['base#3', 'I have a new scoop back'],
]) {
  r = J.judgeSentence(t, S1);
  check('标准 ' + name + ' 只卡 schoolbag 走词级重试',
    r.verdict === 'word-retry' && r.missed.length === 1 && r.missed[0] === 'schoolbag' && r.words.filter((w) => w.ok).length === 4,
    marks(r));
}
r = J.judgeSentence('I have onions to goop back', S1);
check('标准 tiny#1 partial（a/new/schoolbag 三词未过）',
  r.verdict === 'partial' && r.missed.join(',') === 'a,new,schoolbag', marks(r));

// ---- 宽松档正例：位置对位、骨架音近的单字发音偏差 → 整句直接过 ----
r = J.judgeSentence('I have a new scoop back', S1, { lenient: true });
check('宽松 scoop back 整句直接过（lenient 标记）',
  r.verdict === 'pass' && r.missed.length === 0 && r.lenientWord === 'schoolbag' &&
  r.words.find((w) => w.word === 'schoolbag').lenient === true, marks(r));

// ---- 宽松档负例（红线：必须判不过） ----
r = J.judgeSentence('banana banana banana', S1, { lenient: true });
check('宽松负例1 完全无关内容不过', r.verdict !== 'pass' && r.lenientWord === null, marks(r) + ' missed=' + r.missed.join(','));

r = J.judgeSentence('I have a new school bus', S1, { lenient: true });
check('宽松负例2 读成另一个真词 school bus 不过',
  r.verdict !== 'pass' && r.missed.includes('schoolbag') && r.lenientWord === null, marks(r));

r = J.judgeSentence('I have a', S1, { lenient: true });
check('宽松负例3 漏读一半不过', r.verdict !== 'pass' && r.lenientWord === null, marks(r) + ' missed=' + r.missed.join(','));

// ---- 词级判定 ----
check('judgeWord scoop back 标准档过（0.56≥0.55）', J.judgeWord('scoop back', 'schoolbag').pass === true);
check('judgeWord banana 不过', J.judgeWord('banana', 'schoolbag').pass === false);
check('judgeWord 宽松阈值参数生效', J.judgeWord('scoop back', 'schoolbag', J.JUDGE_CONFIG.lenientSim).pass === true);

console.log(fail ? ('\n共 ' + fail + ' 条 FAIL') : '\n全部 PASS');
process.exit(fail ? 1 : 0);
