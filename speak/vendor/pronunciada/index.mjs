// Pronunciada in the browser and in Node: scores a recording against the sounds it should contain.
//
//   import { createScorer } from 'pronunciada';
//   const scorer = await createScorer({ lang: 'en' });
//   const result = scorer.score(samples, target);      // Float32Array at 16 kHz, target from the Python package
//   scorer.free();
import createPronunciadaModule from './pronunciada-module.mjs';

export const LANGUAGES = ['de', 'en', 'es', 'fr', 'it', 'ja', 'ko', 'pt', 'ru', 'zh'];
export const FILES = 'https://huggingface.co/spaces/kimitonatsu/pronunciada/resolve/main/models/';

const CACHE = 'pronunciada-1';

// A file as bytes: from Cache Storage when the browser has it, else downloaded and kept.
async function download(url, onProgress) {
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  } catch (e) {
    cache = null;                                      // Node, private mode: plain download
  }
  const resp = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!resp.ok) throw new Error(`cannot download ${url} (${resp.status})`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const parts = [];
  let got = 0;
  const reader = resp.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (onProgress) onProgress({ url, loaded: got, total });
  }
  const out = new Uint8Array(got);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  if (cache && (!total || got >= total)) { // patched: gzip content-length is compressed size, stream yields decoded bytes (got>total on GitHub Pages); === made the cache write unreachable
    try {
      await cache.put(url, new Response(out.slice()));
    } catch (e) {
      // no room: the file is used without being kept
    }
  }
  return out;
}

async function bytes(source, onProgress) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  return download(String(source), onProgress);
}

let modulePromise = null;

// options:
//   lang        one of LANGUAGES (required unless `bundle` is given as bytes)
//   model       URL or bytes of the speech model (default: FILES + 'model.onnx', 52 MB)
//   bundle      URL or bytes of the language file (default: FILES + 'pronunciada-<lang>.bin', 3 to 11 MB)
//   threads     threads for the speech model (default 1; more needs a cross-origin isolated page)
//   onProgress  called with {url, loaded, total} while a file downloads
//   locateFile  where pronunciada-module.wasm is, if your bundler moves it: (name) => url
export async function createScorer(options = {}) {
  const { lang, threads = 1, onProgress, locateFile } = options;
  if (!options.bundle && !LANGUAGES.includes(lang)) {
    throw new Error(`lang must be one of ${LANGUAGES.join(', ')}`);
  }
  if (!modulePromise) {
    modulePromise = createPronunciadaModule(locateFile ? { locateFile } : {});
    modulePromise.catch(() => { modulePromise = null; });
  }
  const [Module, model, bundle] = await Promise.all([
    modulePromise,
    bytes(options.model || FILES + 'model.onnx', onProgress),
    bytes(options.bundle || `${FILES}pronunciada-${lang}.bin`, onProgress),
  ]);

  const alloc = (n) => {
    const p = Module._malloc(n);
    if (!p) throw new Error('out of memory');
    return p;
  };
  const copyIn = (b) => {
    const p = alloc(b.length);
    Module.HEAPU8.set(b, p);
    return p;
  };
  const pm = copyIn(model);
  const pb = copyIn(bundle);
  let handle;
  try {
    handle = Module._PronunciadaWasmCreateFromBuffers(pm, model.length, pb, bundle.length, threads);
  } finally {
    Module._free(pm);
    Module._free(pb);
  }
  if (!handle) throw new Error('could not load the model and the language file');
  let freed = false;

  return {
    language: Module.UTF8ToString(Module._PronunciadaWasmLanguage(handle)),

    // samples: Float32Array, mono, 16 kHz, in [-1, 1].
    // target: what `pronunciada.core.phones_for(text, lang)` returns in Python (object or JSON text).
    // strictness: 0 to 1, as in the Python package (default 0.5).
    // Returns {prob, words: [{text, prob, start, end, phones: [...]}], ...}. Throws on a bad target.
    score(samples, target, strictness = 0.5) {
      if (freed) throw new Error('this scorer was freed');
      if (!(samples instanceof Float32Array)) throw new TypeError('samples must be a Float32Array');
      if (typeof strictness !== 'number' || Number.isNaN(strictness)) throw new TypeError('strictness must be a number from 0 to 1');
      const text = typeof target === 'string' ? target : JSON.stringify(target);
      const n = Module.lengthBytesUTF8(text) + 1;
      const pt = alloc(n);
      Module.stringToUTF8(text, pt, n);
      let ps = 0;
      try {
        ps = alloc(Math.max(samples.length, 1) * 4);
        Module.HEAPF32.set(samples, ps / 4);
        const out = Module._PronunciadaWasmScore(handle, ps, samples.length, 16000, pt, strictness);
        const json = Module.UTF8ToString(out);
        Module._free(out);
        const result = JSON.parse(json);
        if (result.error) throw new Error(result.error);
        delete result.nativeness;                      // not part of the public result
        return result;
      } finally {
        if (ps) Module._free(ps);
        Module._free(pt);
      }
    },

    free() {
      if (!freed) Module._PronunciadaWasmDestroy(handle);
      freed = true;
    },
  };
}

// Mono Float32Array at 16 kHz from an AudioBuffer (browser), for score().
export async function to16k(audioBuffer) {
  if (audioBuffer.sampleRate === 16000 && audioBuffer.numberOfChannels === 1) {
    return audioBuffer.getChannelData(0).slice();
  }
  const length = Math.ceil(audioBuffer.duration * 16000);
  const ctx = new OfflineAudioContext(1, Math.max(length, 1), 16000);
  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(ctx.destination);
  src.start();
  return (await ctx.startRendering()).getChannelData(0).slice();
}
