'use strict';

// ===== 词级判定（纯函数，浏览器与 node 单测共用） =====
// 设计：整句不再一刀切。转写与目标句做词级对齐，逐词给出 ok / missed：
//  - 全中 → pass
//  - 只差 1 个词 → word-retry（只重读那个词，词级判定放宽为音近/编辑距离）
//  - 差多个词 → partial（逐词标出，红词可逐个重读，不整句误杀）
// 词级重读把缺的词逐个补过后，整句即算过（app 层维护状态）。

const CONTRACTIONS = {
  "it's": 'it is', "i'm": 'i am', "don't": 'do not', "can't": 'cannot',
  "let's": 'let us', "i've": 'i have', "that's": 'that is', "there's": 'there is',
  "what's": 'what is', "isn't": 'is not', "aren't": 'are not', "didn't": 'did not',
  "doesn't": 'does not', "we're": 'we are', "you're": 'you are',
  "he's": 'he is', "she's": 'she is',
};

function normalize(text) {
  let t = (text || '').toLowerCase().replace(/[’‘]/g, "'");
  t = t.replace(/[a-z]+'[a-z]+/g, (m) => CONTRACTIONS[m] || m.replace("'", ''));
  return t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function tokens(text) {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

// 识别器常把复合词拆开输出（如 schoolbag → school bag）：
// 若干相邻 token 拼起来正好是目标句里的词，就先合并。
function canonicalize(tt, targetTokens) {
  const tset = new Set(targetTokens);
  const out = [];
  for (let i = 0; i < tt.length;) {
    let merged = null, len = 0;
    for (let L = 3; L >= 2; L--) {
      if (i + L <= tt.length) {
        const cat = tt.slice(i, i + L).join('');
        if (cat !== tt[i] && tset.has(cat)) { merged = cat; len = L; break; }
      }
    }
    if (merged) { out.push(merged); i += len; } else { out.push(tt[i]); i++; }
  }
  return out;
}

// 字符级编辑距离相似度（0..1），词级重读放宽判定用
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return 0;
  let prev = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
function charSim(a, b) {
  if (!a || !b) return 0;
  return 1 - lev(a, b) / Math.max(a.length, b.length);
}

// ===== 可配置阈值 =====
const JUDGE_CONFIG = {
  wordSim: 0.55,        // 标准档：词级重读放行相似度
  lenientSim: 0.45,     // 宽松档：整句单字音近放行 / 词级重读放行相似度
  lenientMinLenRatio: 0.7, // 宽松放行要求候选长度 ≥ 目标词长 × 0.7（防只读半个词蒙混）
};

// 框架词（结构词）：宽松放行不作用于框架词没读对的情况——框架词必须真实命中
const FRAMEWORK_WORDS = new Set(['i', 'it', 'is', 'a', 'an', 'the', 'my', 'in', 'on', 'to', 'and', 'too', 'this', 'that', 'we', 'you', 'he', 'she', 'are', 'am', 'do', 'does', 'at', 'of', 'for']);

// 已知复合词拆分：用于识别「读成了另一个词」——复合词前半读对、后半是另一个完整词
// （schoolbag → school bus）是读错词，不是发音偏差，宽松档也不放行
const COMPOUND_PARTS = { schoolbag: ['school', 'bag'] };

function isDifferentWordRead(candTokens, targetWord) {
  const parts = COMPOUND_PARTS[targetWord];
  if (!parts || candTokens.length !== 2) return false;
  return candTokens[0] === parts[0] && candTokens[1] !== parts[1];
}

// 宽松放行检查（只给发音偏差，不给瞎读），全部满足才放行：
//  1) 该词在对齐中消费了真实转写词（不是漏读）
//  2) 不是框架词（框架词由 missed.length===1 前提保证其余全中，此词本身若是内容词才谈宽松）
//  3) 候选长度比例达标（没只读半个词）
//  4) 不是「读成了另一个词」（复合词前半对+后半换词）
//  5) 拼接候选与目标词字符相似度 ≥ lenientSim
function lenientCheck(entry) {
  if (!entry || entry.ok) return false;
  if (!entry.heard || !entry.heard.length) return false;
  if (FRAMEWORK_WORDS.has(entry.word)) return false;
  const cand = entry.heard.join('');
  if (cand[0] !== entry.word[0]) return false; // 首字母必须一致（2026-12-20 堵瞎读蒙混：five→have 类）
  if (cand.length < JUDGE_CONFIG.lenientMinLenRatio * entry.word.length) return false;
  if (isDifferentWordRead(entry.heard, entry.word)) return false;
  return charSim(cand, entry.word) >= JUDGE_CONFIG.lenientSim;
}

// 词级对齐：DP 编辑距离。操作代价：
//  match（同词）0；merge（2 个转写词拼成 1 个目标词，拼对 0 / 拼错 1）；
//  substitute 1；miss（目标词没读出来）1；extra（多说的词）0.5。
// 返回目标词逐个状态：[{word, ok, heard}]，heard = 对齐到该词的转写词数组（漏读为 null）
function alignWords(heard, target) {
  const A = heard, B = target;
  const n = A.length, m = B.length;
  const INF = 1e9;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(INF));
  const op = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  dp[0][0] = 0;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (dp[i][j] === INF) continue;
      const c = dp[i][j];
      const relax = (ni, nj, cost, o) => {
        if (c + cost < dp[ni][nj]) { dp[ni][nj] = c + cost; op[ni][nj] = o; }
      };
      if (i < n && j < m) {
        relax(i + 1, j + 1, A[i] === B[j] ? 0 : 1, A[i] === B[j] ? 'match' : 'sub');
      }
      if (i + 1 < n && j < m) {
        const cat = A[i] + A[i + 1];
        relax(i + 2, j + 1, cat === B[j] ? 0 : 1, cat === B[j] ? 'merge' : 'merge-sub');
      }
      if (j < m) relax(i, j + 1, 1, 'miss');
      if (i < n) relax(i + 1, j, 0.5, 'extra');
    }
  }
  const status = new Array(m).fill(false);
  const heardFor = new Array(m).fill(null);
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const o = op[i][j];
    if (!o) break;
    if (o === 'match' || o === 'merge') {
      status[j - 1] = true;
      heardFor[j - 1] = o === 'merge' ? [A[i - 2], A[i - 1]] : [A[i - 1]];
      i -= (o === 'merge' ? 2 : 1); j -= 1;
    } else if (o === 'sub' || o === 'merge-sub') {
      status[j - 1] = false;
      heardFor[j - 1] = o === 'merge-sub' ? [A[i - 2], A[i - 1]] : [A[i - 1]];
      i -= (o === 'merge-sub' ? 2 : 1); j -= 1;
    } else if (o === 'miss') {
      status[j - 1] = false; j -= 1;
    } else { // extra
      i -= 1;
    }
  }
  return B.map((w, k) => ({ word: w, ok: status[k], heard: heardFor[k] }));
}

// 整句判定：sentence = {en, keywords, hard}；opts.lenient 开宽松档（默认标准档）。
// 宽松档：框架词全中、仅剩一个内容词、且该词过 lenientCheck（位置对位+骨架音近）→ 直接判过，
// 该词标记 lenient=true（与自己读过分开标记，仍属判定通过、非跟读/跳过）。
function judgeSentence(transcript, s, opts) {
  const target = tokens(s.en);
  const heard = canonicalize(tokens(transcript), target);
  const words = alignWords(heard, target);
  let missedEntries = words.filter((w) => !w.ok);
  let lenientWord = null;
  if (opts && opts.lenient && missedEntries.length === 1 && lenientCheck(missedEntries[0])) {
    missedEntries[0].ok = true;
    missedEntries[0].lenient = true;
    lenientWord = missedEntries[0].word;
    missedEntries = [];
  }
  const missed = missedEntries.map((w) => w.word);
  let verdict = 'pass';
  if (missed.length === 1) verdict = 'word-retry';
  else if (missed.length > 1) verdict = 'partial';
  return { verdict, words, missed, heard, lenientWord };
}

// ===== 词尾辅音宽容（final-lenient） =====
// 背景（2026-12-18 真人复测）：孩子读词尾塞音不爆破，big 实际发音接近 "bi(k)"，
// 单词重读 6 段录音被 tiny/base 听成 beak / beek / peak / beagle 等，
// 字符相似度只有 0–0.33，纯相似度判定赢不了；但整句里引擎能听对，说明音是读对了的。
// 规则（独立函数 finalLenient）：目标词是「首辅音 + 元音 + 单个塞音词尾」的简单词时，
// 听到的词同时满足三条才判过：
//  1) 首辅音与目标严格一致（红线：peak 的 p ≠ big 的 b，不过）
//  2) 元音同类（VOWEL_CLASS 按常见混淆分组：I=/ɪ iː/、E=/e/、A=/æ eɪ ə/、O=/oʊ ɔː/、U=/ʊ uː ʌ/；
//     banana 的 a 属 A 类、big 的 i 属 I 类，不同一类，不过）
//  3) 词尾为：与目标相同 / 缺失（没爆破没读出）/ 与目标互为清浊对应塞音（g↔k、d↔t、b↔p）
// 其余一律不放行（如 beeth 的词尾 th 不是塞音，不过，走跟读兜底）。
const STOP_FINALS = new Set(['b', 'd', 'g', 'p', 't', 'k']);
const VOICING_PAIR = { g: 'k', k: 'g', d: 't', t: 'd', b: 'p', p: 'b' };
const VOWEL_GRAPHEMES = ['ee', 'ea', 'ie', 'ei', 'ai', 'ay', 'oa', 'ow', 'ou', 'oo', 'au', 'aw', 'ue', 'a', 'e', 'i', 'o', 'u'];
const VOWEL_CLASS = {
  ee: 'I', ea: 'I', ie: 'I', ei: 'I', i: 'I',
  e: 'E',
  a: 'A', ai: 'A', ay: 'A',
  o: 'O', oa: 'O', ow: 'O', ou: 'O', au: 'O', aw: 'O',
  u: 'U', oo: 'U', ue: 'U',
};

// 把单词粗解析成 {initial, vclass, coda}：initial=首字母，vclass=首个元音字素的类别，
// coda=元音之后的部分（去掉词尾静音 e；'ck' 归一为 'k'）。解析不了返回 null。
function parseCVC(w) {
  if (!w || !/^[a-z]+$/.test(w)) return null;
  let vi = -1, vg = null;
  for (let i = 0; i < w.length && !vg; i++) {
    for (const g of VOWEL_GRAPHEMES) {
      if (w.startsWith(g, i)) { vi = i; vg = g; break; }
    }
    if (!vg && w[i] === 'y' && i > 0) { vi = i; vg = 'y'; }
  }
  if (vi <= 0 || !vg) return null; // 没有首辅音或找不到元音
  let rest = w.slice(vi + vg.length);
  if (rest.length > 1 && rest.endsWith('e')) rest = rest.slice(0, -1); // 静音 e
  if (rest === 'ck') rest = 'k';
  return { initial: w[0], vclass: vg === 'y' ? 'I' : VOWEL_CLASS[vg], coda: rest };
}

function finalLenient(heardWord, targetWord) {
  const t = parseCVC(targetWord);
  const h = parseCVC(heardWord);
  if (!t || !h) return false;
  // 只管「词尾是单个塞音」的简单词（如 big/bag/book），复合词等不走这条
  if (!(t.coda.length === 1 && STOP_FINALS.has(t.coda))) return false;
  if (h.initial !== t.initial) return false; // 红线：首辅音必须严格一致
  if (h.vclass !== t.vclass) return false; // 元音必须同类
  if (h.coda === t.coda) return true;
  if (h.coda === '') return true; // 词尾没爆破、没读出
  return h.coda.length === 1 && VOICING_PAIR[t.coda] === h.coda; // 清浊对应塞音
}

// 词级重读判定（放宽）：转写里出现该词（含拆开的合并形式）即过；
// 否则先过词尾辅音宽容规则（finalLenient，命中标记 via='final-lenient'）；
// 再否则任一转写词或相邻两词拼接与目标词字符相似度 ≥ 0.55 即过。
// 门槛依据：真人样本里孩子读 schoolbag 被 tiny.en 听成 "scoop back"，
// 拼接后相似度 0.56——这正是重试要放行的典型音近结果，故定 0.55。
// 数字词/纯数字不算任何目标词的发音（2026-12-20 真人实测：读「123456789」被判过，
// 根因是 five→have、nine→new、two→too 这类字符相似度在低阈值下蒙混）。
// 数字转写在词级判定里直接剔除；同音词（too 听写成 two/to，耳朵分不出）单独放行。
const NUMBER_WORDS = new Set(['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']);
const HOMOPHONES = { too: ['two', 'to'] };

function judgeWord(transcript, word, simMin) {
  const min = typeof simMin === 'number' ? simMin : JUDGE_CONFIG.wordSim;
  const w = normalize(word);
  const raw = tokens(transcript);
  if (!raw.length || !w) return { pass: false, sim: 0 };
  if (raw.includes(w)) return { pass: true, sim: 1 };
  if ((HOMOPHONES[w] || []).some((h) => raw.includes(h))) return { pass: true, sim: 1, via: 'homophone' };
  const tt = raw.filter((t) => !NUMBER_WORDS.has(t) && !/^\d+$/.test(t));
  if (!tt.length) return { pass: false, sim: 0 };
  const cands = [...tt];
  for (let i = 0; i + 1 < tt.length; i++) cands.push(tt[i] + tt[i + 1]);
  for (const c of cands) {
    if (finalLenient(c, w)) return { pass: true, sim: charSim(c, w), via: 'final-lenient' };
  }
  // 短词（≤3 字母）没有音近蒙混空间：只认原词/同音词/词尾宽容，字符相似度一律不放行
  // （new 被 nine、以 two 冒充别的短词都死在这里；big 靠 finalLenient 仍可过）
  if (w.length <= 3) return { pass: false, sim: 0 };
  // 模糊放行加两道闸：首字母一致 + 候选长度 ≥ 目标词长 × 0.7（与整句宽松同一口径）
  let best = 0;
  for (const c of cands) {
    if (c[0] !== w[0]) continue;
    if (c.length < JUDGE_CONFIG.lenientMinLenRatio * w.length) continue;
    best = Math.max(best, charSim(c, w));
  }
  return { pass: best >= min, sim: best };
}

const SpeakJudge = { normalize, tokens, canonicalize, charSim, alignWords, judgeSentence, judgeWord, lenientCheck, isDifferentWordRead, finalLenient, parseCVC, JUDGE_CONFIG, FRAMEWORK_WORDS, COMPOUND_PARTS };
if (typeof globalThis !== 'undefined') globalThis.SpeakJudge = SpeakJudge;
if (typeof module !== 'undefined' && module.exports) module.exports = SpeakJudge;
