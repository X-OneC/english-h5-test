'use strict';
// 诊断：handle=0 到底卡在哪一项配置。逐级加配置创建引擎，并收集底层 stderr 日志。
const HOTWORDS = [
  '▁I ▁HAVE ▁A ▁NEW ▁SC HO OL B A G',
  '▁IT ▁IS ▁B L U E ▁AND ▁B IG',
  '▁I ▁P UT ▁MY ▁BO O K S ▁IN ▁IT',
  '▁I ▁P UT ▁MY ▁P EN CI L S ▁IN ▁IT ▁TO O',
  '▁I ▁TAKE ▁IT ▁TO ▁SC HO OL ▁EVERY ▁DAY',
  '▁SC HO OL B A G', '▁B L U E', '▁B IG', '▁BO O K S', '▁P EN CI L S', '▁EVERY',
].join('\n');

function baseCfg() {
  return {
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: './encoder.onnx', decoder: './decoder.onnx', joiner: './joiner.onnx' },
      paraformer: { encoder: '', decoder: '' },
      zipformer2Ctc: { model: '' },
      nemoCtc: { model: '' },
      toneCtc: { model: '' },
      tokens: './tokens.txt', numThreads: 1, provider: 'cpu', debug: 1,
      modelType: '', modelingUnit: 'cjkchar', bpeVocab: '',
    },
    decodingMethod: 'greedy_search',
    maxActivePaths: 4,
    enableEndpoint: 0,
    rule1MinTrailingSilence: 2.4,
    rule2MinTrailingSilence: 1.2,
    rule3MinUtteranceLength: 20,
    hotwordsFile: '',
    hotwordsScore: 1.5,
    hotwordsBuf: '',
    hotwordsBufSize: 0,
    ctcFstDecoderConfig: { graph: '', maxActive: 3000 },
    ruleFsts: '',
    ruleFars: '',
  };
}

const statusEl = document.getElementById('status');
function line(s) {
  statusEl.textContent += '\n' + s;
  if (window.__logs) window.__logs.push(s);
}

Module.onRuntimeInitialized = async function () {
  statusEl.textContent = '运行时已初始化，开始逐级创建…';
  const variants = [];
  const a = baseCfg(); variants.push(['A-default-greedy', a]);
  const b = baseCfg(); b.decodingMethod = 'modified_beam_search'; variants.push(['B-beam-search', b]);
  const c = baseCfg(); c.decodingMethod = 'modified_beam_search';
  c.hotwordsBuf = HOTWORDS; c.hotwordsBufSize = new TextEncoder().encode(HOTWORDS).length;
  c.hotwordsScore = 2.5; variants.push(['C-beam+hotwords', c]);

  let kept = null; let keptName = '';
  for (const [name, cfg] of variants) {
    let rec = null;
    try {
      rec = createOnlineRecognizer(Module, cfg);
      line(name + ' => handle=' + rec.handle);
    } catch (e) {
      line(name + ' => THROW ' + (e && e.message ? e.message : e));
    }
    if (rec && rec.handle) {
      if (!kept) { kept = rec; keptName = name; } else { try { rec.free(); } catch (e) {} }
    }
  }
  if (kept) {
    try {
      const buf = await (await fetch('selftest-s01.wav')).arrayBuffer();
      const v = new DataView(buf);
      const n = (buf.byteLength - 44) / 2;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i++) samples[i] = v.getInt16(44 + i * 2, true) / 32768;
      const stream = kept.createStream();
      const step = 1600;
      for (let i = 0; i < samples.length; i += step) {
        stream.acceptWaveform(16000, samples.subarray(i, Math.min(samples.length, i + step)));
      }
      stream.acceptWaveform(16000, new Float32Array(8000));
      stream.inputFinished();
      while (kept.isReady(stream)) kept.decode(stream);
      const text = kept.getResult(stream).text || '';
      line('RECOGNIZE with ' + keptName + ' => "' + text + '"');
    } catch (e) {
      line('RECOGNIZE THROW ' + (e && e.name ? e.name + ' ' : '') + (e && e.message ? e.message : e));
    }
  }
  line('DIAG-DONE');
};
