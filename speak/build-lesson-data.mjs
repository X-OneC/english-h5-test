// 口语页课文数据生成器（数据同源规则，2026-12-21 l 定）
// 用法：node build-lesson-data.mjs [课号，默认 p001]
// 从跟读版 ../<课号>/index.html 里的 LESSON 数据抽取，生成 lesson-<课号>.js。
// 口语页不许手写课文：中文提示 = 同课 cn、英文答案 = 同课 en、
// 老师整课音频 = 同课 FULL.normal、逐句切分 = 同课 timing.normal。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const lessonId = process.argv[2] || 'p001';
const html = readFileSync(`${here}/../${lessonId}/index.html`, 'utf8');

function extractJson(source, marker) {
  const at = source.indexOf(marker);
  if (at < 0) throw new Error('找不到 ' + marker);
  const start = source.indexOf('{', at);
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return JSON.parse(source.slice(start, i + 1)); }
  }
  throw new Error(marker + ' JSON 不完整');
}

const LESSON = extractJson(html, 'const LESSON');
const fullMatch = html.match(/FULL\s*=\s*\{[^}]*normal:\s*"([^"]+)"/);
if (!fullMatch) throw new Error('找不到 FULL.normal');
const slowMatch = html.match(/FULL\s*=\s*\{[^}]*slow:\s*"([^"]+)"/);
if (!slowMatch) throw new Error('找不到 FULL.slow');

// ===== 课程数据契约校验（《课程数据契约-2026-12-22》§6，校验不过不许产出） =====
const isSeg = s => Array.isArray(s) && s.length === 2 && s.every(v => typeof v === 'number' && Number.isFinite(v)) && s[0] < s[1];
const monoNoOverlap = segs => segs.every((s, i) => i === 0 || s[0] >= segs[i - 1][1]);
const wordCount = en => en.replace(/[.!?]/g, '').split(/\s+/).filter(Boolean).length;
function fail(problems) { throw new Error('契约校验不过，拒绝产出：\n  - ' + problems.join('\n  - ')); }
function validateLesson(L) {
  const p = [];
  if (L.id !== lessonId) p.push(`id=${L.id} 与课号 ${lessonId} 不一致`);
  for (const k of ['title', 'cnTitle']) if (typeof L[k] !== 'string' || !L[k]) p.push(`缺 ${k}`);
  if (!Array.isArray(L.sentences) || !L.sentences.length) { p.push('sentences 为空'); return fail(p); }
  L.sentences.forEach((s, i) => { for (const k of ['en', 'cn', 'audio', 'audioSlow']) if (typeof s[k] !== 'string' || !s[k]) p.push(`sentences[${i}] 缺 ${k}`); });
  const t = L.timing || {};
  const n = L.sentences.length;
  if (!t.normal || !Array.isArray(t.normal.starts) || t.normal.starts.length !== n || !Array.isArray(t.normal.ends) || t.normal.ends.length !== n) p.push('timing.normal 长度与句数不对齐');
  else { const segs = L.sentences.map((_, i) => [t.normal.starts[i], t.normal.ends[i]]); if (!segs.every(isSeg)) p.push('timing.normal 有非法段'); if (!monoNoOverlap(segs)) p.push('timing.normal 非单调或重叠'); }
  const wpw = (t.wp && t.wp.words) || [];
  L.sentences.forEach((s, i) => {
    if (!wpw[i] || wpw[i].length !== wordCount(s.en)) p.push(`timing.wp.words[${i}] 段数 ${wpw[i] ? wpw[i].length : '无'} 与句词数 ${wordCount(s.en)} 不对齐：${s.en}`);
    else { if (!wpw[i].every(isSeg)) p.push(`timing.wp.words[${i}] 有非法段`); if (!monoNoOverlap(wpw[i])) p.push(`timing.wp.words[${i}] 非单调或重叠`); }
  });
  const tw = t.words || {};
  const keys = Object.keys(tw);
  if (!keys.length) p.push('timing.words 为空');
  if (!Object.values(tw).every(isSeg)) p.push('timing.words 有非法段');
  if (!monoNoOverlap(keys.map(k => tw[k]).sort((a, b) => a[0] - b[0]))) p.push('timing.words 排序后重叠');
  const slugs = (L.words || []).map(w => String(w.audio || '').split('/').pop().replace('.mp3', ''));
  const missing = slugs.filter(s => !(s in tw)); if (missing.length) p.push('timing.words 缺键：' + missing.join(','));
  const extra = keys.filter(k => !slugs.includes(k)); if (extra.length) p.push('timing.words 多键：' + extra.join(','));
  if (p.length) fail(p);
}
function validateData(d) {
  const p = [];
  for (const k of ['refFull', 'refSlow', 'refWords']) if (typeof d[k] !== 'string' || !d[k]) p.push(`产出缺 ${k}`);
  if (!d.sentences.every(s => isSeg(s.seg))) p.push('产出 seg 有非法段');
  if (!monoNoOverlap(d.sentences.map(s => s.seg))) p.push('产出 seg 非单调或重叠');
  d.sentences.forEach((s, i) => { if (!Array.isArray(s.wseg) || !s.wseg.every(isSeg) || !monoNoOverlap(s.wseg)) p.push(`产出 wseg[${i}] 非法`); });
  if (!Object.values(d.vocabSeg || {}).every(isSeg)) p.push('产出 vocabSeg 有非法段');
  if (p.length) fail(p);
}
validateLesson(LESSON);

const t = LESSON.timing.normal;
const wpWords = (LESSON.timing.wp && LESSON.timing.wp.words) || [];
const data = {
  id: LESSON.id,
  title: LESSON.title,
  cnTitle: LESSON.cnTitle,
  illustration: LESSON.illustration || null,
  refFull: '../' + lessonId + '/' + fullMatch[1],
  // 逐词示范资产（弱词 chip 只读单字用）：refSlow = 逐词停顿版整课音频，wseg[i] = 第 i 句逐词 [start,end]；
  // refWords + vocabSeg = 生词表音频里每个生词的 [start,end]（键 'w-<词>'）。
  refSlow: '../' + lessonId + '/' + slowMatch[1],
  refWords: '../' + lessonId + '/audio/words.mp3',
  vocabSeg: LESSON.timing.words || {},
  sentences: LESSON.sentences.map((s, i) => ({ cn: s.cn, en: s.en, seg: [t.starts[i], t.ends[i]], wseg: wpWords[i] })),
};
validateData(data);
const out =
  '// 自动生成，请勿手改。数据源：../' + lessonId + '/index.html 的 LESSON（与跟读版同源）。\n' +
  '// 重新生成：node build-lesson-data.mjs ' + lessonId + '\n' +
  'window.SPK_LESSON_DATA = window.SPK_LESSON_DATA || {};\n' +
  'window.SPK_LESSON_DATA[' + JSON.stringify(lessonId) + '] = ' + JSON.stringify(data, null, 2) + ';\n';
writeFileSync(`${here}/lesson-${lessonId}.js`, out);
console.log('已生成 lesson-' + lessonId + '.js：' + data.sentences.length + ' 句，refFull=' + data.refFull);
