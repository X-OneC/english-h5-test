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

// 词级对齐：DP 编辑距离。操作代价：
//  match（同词）0；merge（2 个转写词拼成 1 个目标词，拼对 0 / 拼错 1）；
//  substitute 1；miss（目标词没读出来）1；extra（多说的词）0.5。
// 返回目标词逐个状态：[{word, ok}]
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
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const o = op[i][j];
    if (!o) break;
    if (o === 'match' || o === 'merge') {
      status[j - 1] = true;
      i -= (o === 'merge' ? 2 : 1); j -= 1;
    } else if (o === 'sub' || o === 'merge-sub') {
      status[j - 1] = false;
      i -= (o === 'merge-sub' ? 2 : 1); j -= 1;
    } else if (o === 'miss') {
      status[j - 1] = false; j -= 1;
    } else { // extra
      i -= 1;
    }
  }
  return B.map((w, k) => ({ word: w, ok: status[k] }));
}

// 整句判定：sentence = {en, keywords, hard}
function judgeSentence(transcript, s) {
  const target = tokens(s.en);
  const heard = canonicalize(tokens(transcript), target);
  const words = alignWords(heard, target);
  const missed = words.filter((w) => !w.ok).map((w) => w.word);
  let verdict = 'pass';
  if (missed.length === 1) verdict = 'word-retry';
  else if (missed.length > 1) verdict = 'partial';
  return { verdict, words, missed, heard };
}

// 词级重读判定（放宽）：转写里出现该词（含拆开的合并形式）即过；
// 否则任一转写词或相邻两词拼接与目标词字符相似度 ≥ 0.55 即过。
// 门槛依据：真人样本里孩子读 schoolbag 被 tiny.en 听成 "scoop back"，
// 拼接后相似度 0.56——这正是重试要放行的典型音近结果，故定 0.55。
function judgeWord(transcript, word) {
  const w = normalize(word);
  const tt = tokens(transcript);
  if (!tt.length) return { pass: false, sim: 0 };
  if (tt.includes(w)) return { pass: true, sim: 1 };
  const cands = [...tt];
  for (let i = 0; i + 1 < tt.length; i++) cands.push(tt[i] + tt[i + 1]);
  let best = 0;
  for (const c of cands) best = Math.max(best, charSim(c, w));
  return { pass: best >= 0.55, sim: best };
}

const SpeakJudge = { normalize, tokens, canonicalize, charSim, alignWords, judgeSentence, judgeWord };
if (typeof globalThis !== 'undefined') globalThis.SpeakJudge = SpeakJudge;
if (typeof module !== 'undefined' && module.exports) module.exports = SpeakJudge;
