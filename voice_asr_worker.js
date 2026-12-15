// 语音识别（SenseVoice，sherpa-onnx）跑在单独的线程里：识别一句要几百毫秒，放主线程会卡住网页和其它会话。
// 主线程发 { id, samples: Float32Array, rate }，这里回 { id, text } 或 { id, error }。
import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let rec = null;
try {
  const sherpa = require('sherpa-onnx-node');
  rec = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: path.join(workerData.dir, 'model.int8.onnx'), language: ['zh', 'en', 'ja', 'ko', 'yue'].includes(workerData.lang) ? workerData.lang : 'auto', useInverseTextNormalization: 1 },
      tokens: path.join(workerData.dir, 'tokens.txt'),
      numThreads: workerData.threads || 4, provider: 'cpu', debug: 0,
    },
  });
  parentPort.postMessage({ ready: true });
} catch (e) {
  parentPort.postMessage({ ready: false, error: String(e?.message || e) });
}

parentPort.on('message', ({ id, samples, rate }) => {
  try {
    const s = rec.createStream();
    s.acceptWaveform({ sampleRate: rate, samples }); // 采样率不是 16k 也行，库里会自己重采样
    rec.decode(s);
    parentPort.postMessage({ id, text: String(rec.getResult(s).text || '').trim() });
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message || e) });
  }
});
