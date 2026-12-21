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
const t = LESSON.timing.normal;
const data = {
  id: LESSON.id,
  title: LESSON.title,
  cnTitle: LESSON.cnTitle,
  illustration: LESSON.illustration || null,
  refFull: '../' + lessonId + '/' + fullMatch[1],
  sentences: LESSON.sentences.map((s, i) => ({ cn: s.cn, en: s.en, seg: [t.starts[i], t.ends[i]] })),
};
const out =
  '// 自动生成，请勿手改。数据源：../' + lessonId + '/index.html 的 LESSON（与跟读版同源）。\n' +
  '// 重新生成：node build-lesson-data.mjs ' + lessonId + '\n' +
  'window.SPK_LESSON_DATA = window.SPK_LESSON_DATA || {};\n' +
  'window.SPK_LESSON_DATA[' + JSON.stringify(lessonId) + '] = ' + JSON.stringify(data, null, 2) + ';\n';
writeFileSync(`${here}/lesson-${lessonId}.js`, out);
console.log('已生成 lesson-' + lessonId + '.js：' + data.sentences.length + ' 句，refFull=' + data.refFull);
