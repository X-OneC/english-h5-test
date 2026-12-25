// 生成服务端权威课程文本清单 courses.json：数据源 = speak/lesson-pXXX.js
// （与跟读/口语页同源，由 build-lesson-data.mjs 从课程 HTML 生成）。
// 服务端只认这份清单里的句子文本，客户端传来的 text 只作一致性校验。
// 用法：node gen_courses.mjs  （在 server/judge/ 目录下运行，输出 ./courses.json）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const speakDir = path.join(here, '..', '..', 'speak');
globalThis.window = {};
const files = fs.readdirSync(speakDir).filter(f => /^lesson-p\d+\.js$/.test(f)).sort();
const courses = {};
for (const f of files) {
  eval(fs.readFileSync(path.join(speakDir, f), 'utf8'));
}
for (const [id, d] of Object.entries(window.SPK_LESSON_DATA || {})) {
  courses[id] = (d.sentences || []).map(s => s.en);
}
const ids = Object.keys(courses).sort();
if (!ids.length) { console.error('no courses found'); process.exit(1); }
for (const id of ids) {
  if (!courses[id].length || courses[id].some(t => typeof t !== 'string' || !t.trim())) {
    console.error('bad course', id); process.exit(1);
  }
}
fs.writeFileSync(path.join(here, 'courses.json'), JSON.stringify(courses, null, 1) + '\n');
console.log('courses:', ids.length, 'sentences:', ids.reduce((a, id) => a + courses[id].length, 0));
