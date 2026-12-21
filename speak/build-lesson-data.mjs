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
const t = LESSON.timing.normal;
const wpWords = (LESSON.timing.wp && LESSON.timing.wp.words) || [];
// 逐词段时间片（现成资产，老师同一声线）：wp 逐词版与整课同源，段数必须与每句词数对齐，对不齐直接报错不许带病生成
LESSON.sentences.forEach((s, i) => {
  const nw = s.en.replace(/[.!?]/g, '').split(/\s+/).filter(Boolean).length;
  if (!wpWords[i] || wpWords[i].length !== nw) {
    throw new Error(`timing.wp.words[${i}] 段数 ${wpWords[i] ? wpWords[i].length : '无'} 与句词数 ${nw} 不对齐：${s.en}`);
  }
});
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
const out =
  '// 自动生成，请勿手改。数据源：../' + lessonId + '/index.html 的 LESSON（与跟读版同源）。\n' +
  '// 重新生成：node build-lesson-data.mjs ' + lessonId + '\n' +
  'window.SPK_LESSON_DATA = window.SPK_LESSON_DATA || {};\n' +
  'window.SPK_LESSON_DATA[' + JSON.stringify(lessonId) + '] = ' + JSON.stringify(data, null, 2) + ';\n';
writeFileSync(`${here}/lesson-${lessonId}.js`, out);
console.log('已生成 lesson-' + lessonId + '.js：' + data.sentences.length + ' 句，refFull=' + data.refFull);
