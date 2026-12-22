// Single-thread Whisper.cpp. The app's offline cache serves all files beside this module.
import createWhisper from './whisper-node.js';

const languages = new Map([
  ['hk', ['zh', '以下係香港粵語嘅繁體中文字幕。']],
  ['zh', ['zh', '以下是繁體中文字幕。']],
  ['en', ['en', '']],
  ['auto', ['auto', '']]
]);
let recognizer;

async function loadModel() {
  const bytes = new Uint8Array(59707625);
  const partSize = 7602176;
  for (let offset = 0; offset < bytes.length; offset += partSize) {
    const url = new URL('./model-' + (offset / partSize) + '.bin', import.meta.url);
    const response = await fetch(url);
    if (!response.ok) throw new Error('字幕模型未備妥');
    const part = new Uint8Array(await response.arrayBuffer());
    if (part.length !== Math.min(partSize, bytes.length - offset))
      throw new Error('字幕模型不完整');
    bytes.set(part, offset);
  }
  return bytes;
}

async function init() {
  const api = await createWhisper({print() {}, printErr() {}});
  const file = '/model.bin';
  api.FS.writeFile(file, await loadModel(), {canOwn: true});
  try {
    // CPU only, with flash attention to reduce scratch memory.
    const model = await api.__wasm_init_whisper(file, false, true, '', -1);
    if (!model.ok) throw new Error('字幕模型載入失敗');
    return {api, id: model.id};
  } finally {
    api.FS.unlink(file);
  }
}

async function transcribe(samples, lang) {
  if (!languages.has(lang)) throw new Error('字幕語言不受支援');
  const [language, prompt] = languages.get(lang);
  if (!recognizer) recognizer = await init();
  const {api, id} = recognizer;
  const output = await api.__wasm_transcribe(id, samples, {
    language, prompt, audioCtx: 'auto', maxThreads: 1, temperature: 0,
    temperatureInc: 0, beamSize: 1, bestOf: 1
  });
  if (!output.ok || output.isAborted) throw new Error('字幕辨識失敗');
  const rows = [];
  const duration = samples.length / 16000;
  for (const segment of output.segments) {
    const text = segment.text.trim();
    if (!text || text === prompt || /^(?:\[.*\]|\(.*\)|（.*）)$/.test(text)) continue;
    const start = Math.max(0, Number(segment.t0) / 1000);
    const end = Math.min(duration, Number(segment.t1) / 1000);
    if (end > start) rows.push({start, end, text});
  }
  return rows;
}

self.onmessage = async ({data: {samples, lang}}) => {
  try {
    self.postMessage({rows: await transcribe(samples, lang)});
  } catch (error) {
    self.postMessage({error: error.message || '離線字幕暫時無法使用'});
  }
};
