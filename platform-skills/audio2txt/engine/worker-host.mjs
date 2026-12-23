// A worker sees the same Blob and MessagePort API as in Audio2TXT. PCM
// stays on disk, and only the requested window enters this worker's heap.
import {openAsBlob} from 'node:fs';
import {parentPort, workerData} from 'node:worker_threads';

globalThis.self = globalThis;
// The browser bundle resolves URLs against location.origin. A file: URL
// has an opaque origin. Use the reserved .invalid domain without network I/O.
globalThis.location = new URL("https://audio2txt.invalid/");
globalThis.postMessage = (data, transfer) => parentPort.postMessage(data, transfer);
await import('./audio2txt/model-cache-v2.js');
await import('./audio2txt/pcm.js');

// The signed native environment has verified the two JSON files by hash.
// Never let a worker start the browser's network or WASM fallback.
Audio2TXTModelCache.load = async ({files, store}) => {
  for (const [name] of files) store(name, Buffer.from(workerData.config[name], 'base64'));
};
if (workerData.speech) {
  // The classic ASR worker imports the two dependencies preloaded above.
  globalThis.importScripts = (...names) => {
    if (names.join() !== './model-cache-v2.js,./pcm.js') throw Error('AUDIO_ENGINE_IMPORT_FAILED');
  };
  await import('./audio2txt/worker-pcm-v3.js');
} else {
  await import('./audio2txt/diarizer/worker.mjs');
}
const pcm = await openAsBlob(workerData.path);
parentPort.on('message', data => {
  if (data.pcm) data.pcm = pcm;
  self.onmessage({data});
});
