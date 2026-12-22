// Classic script. Only start a recognizer when the user needs captions.
(() => {
  'use strict';
  const workerURL = new URL('./worker.js', document.currentScript.src);
  const queue = [];
  let worker, active, timer, idleSignal;

  function clearIdle() {
    clearTimeout(timer);
    idleSignal?.removeEventListener('abort', dispose);
    idleSignal = null;
  }

  function dispose() {
    clearIdle();
    worker?.terminate();
    worker = null;
  }

  function finish(error, rows) {
    clearTimeout(timer);
    const job = active;
    active = null;
    if (error) dispose();
    if (job) {
      job.signal?.removeEventListener('abort', job.abort);
      if (error) job.reject(error);
      else job.resolve(rows);
    }
    if (queue.length) pump();
    else if (worker) {
      idleSignal = job?.signal;
      idleSignal?.addEventListener('abort', dispose, {once:true});
      timer = setTimeout(dispose, 15000);
    }
  }

  function pump() {
    if (active || !queue.length) return;
    clearIdle();
    active = queue.shift();
    try {
      if (!worker) {
        const instance = new Worker(workerURL.href, {type: 'module'});
        worker = instance;
        instance.onmessage = ({data}) => {
          if (worker !== instance) return;
          finish(data.error ? new Error(data.error) : null, data.rows);
        };
        instance.onerror = instance.onmessageerror = () => {
          if (worker === instance) finish(new Error('離線字幕載入失敗'));
        };
      }
      const {samples, lang} = active;
      timer = setTimeout(() => finish(new Error('離線字幕逾時')), 75000);
      worker.postMessage({samples, lang}, [samples.buffer]);
    } catch (error) {
      finish(error);
    }
  }

  window.ipadTranscribe = (samples, lang, signal) => new Promise((resolve, reject) => {
    const cancelled = () => new DOMException('字幕辨識已取消', 'AbortError');
    if (signal?.aborted) return reject(cancelled());
    if (!(samples instanceof Float32Array) || samples.length > 32 * 16000)
      return reject(new TypeError('字幕需要 16 kHz 單聲道短音訊'));
    if (lang === 'off' || samples.length < 1600) return resolve([]);
    // The caller still uses the source length for timeline and subtitle cues.
    const job = {samples: samples.slice(), lang, signal, resolve, reject};
    job.abort = () => {
      // WASM is synchronous during inference. Terminating its worker cancels it immediately.
      if (active === job) return finish(cancelled());
      const i = queue.indexOf(job);
      if (i !== -1) queue.splice(i, 1);
      reject(cancelled());
    };
    signal?.addEventListener('abort', job.abort, {once:true});
    queue.push(job);
    pump();
  });

  window.ipadTranscribe.release = () => {
    for (const job of queue.splice(0)) {
      job.signal?.removeEventListener('abort', job.abort);
      job.abort();
    }
    if (active) active.abort();
    else dispose();
  };
})();
