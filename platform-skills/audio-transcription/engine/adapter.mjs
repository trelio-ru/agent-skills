// Node transport for the same coordinator and workers as the desktop app.
// stdin/stdout are private pipes to the job owner. Never log model inputs,
// user paths or transcripts. Each worker awaits at most one native call.
import {Worker as Thread} from 'node:worker_threads';
import {createInterface} from 'node:readline';
import {joinedCues} from './audio2txt/joined-cues.mjs';
import {engine} from './audio2txt/recognize.mjs';

const pending = [];
const input = createInterface({input: process.stdin, crlfDelay: Infinity});
input.on('line', line => pending.shift()(JSON.parse(line)));
// A terminated Python owner cannot acknowledge a checkpoint. Do not leave
// any threads waiting on a dead port or holding the temporary file open.
input.on('close', () => process.exit(1));
function rpc(job) {
  return new Promise(resolve => {
    pending.push(resolve);
    process.stdout.write(JSON.stringify(job) + '\n');
  });
}
const {path, config, resume, speakers} = await rpc({kind: 'open'});
const encode = data => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
async function infer(port, job) {
  if (job.kind === 'speech') job.samples = encode(job.samples);
  else for (const input of job.inputs) input.data = encode(input.data);
  const reply = await rpc(job);
  if (reply.result && job.inputs) {
    for (const output of reply.result) {
      const bytes = Buffer.from(output.data, 'base64');
      output.data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    }
  }
  port.postMessage(reply);
}

const threads = [];
class Worker {
  constructor(name) {
    const speech = name === 'worker-pcm-v3.js';
    this.worker = new Thread(new URL('./worker-host.mjs', import.meta.url), {workerData: {speech, path, config}});
    threads.push(this);
    // Handle startup errors even before the first message is received.
    this.worker.on('error', error => this.reject(error));
    this.worker.on('exit', () => {
      if (!this.stopped) this.reject(Error('AUDIO_ENGINE_INTERRUPTED'));
    });
  }
  terminate() {
    return this.stopped ??= this.worker.terminate();
  }
}

let activity;
let speech;
function request(worker, data, report, transfer = []) {
  const primary = data.pcm && !data.turnsOnly && !data.type;
  if (primary) data.resume = {offset: resume.offset};
  const {port1, port2} = new MessageChannel();
  port1.onmessage = ({data}) => infer(port1, data);
  const pass = new Promise((resolve, reject) => {
    worker.reject = reject;
    worker.worker.on('message', async function receive(message) {
      if (message.type === 'progress') return report(message);
      if (message.type === 'checkpoint') {
        // Never move the shared ASR cursor ahead of the durable job file.
        await rpc({kind: 'checkpoint', ...message});
        worker.worker.postMessage({type: 'checkpoint-committed'});
        return;
      }
      worker.worker.off('message', receive);
      if (message.type === 'error') return reject(Error('AUDIO_ENGINE_FAILED'));
      if (primary) {
        message.document.cues = resume.cues.concat(message.document.cues);
        message.words = resume.words.concat(message.words);
      }
      if (data.turnsOnly) activity = message.turns;
      resolve(message);
    });
    worker.worker.postMessage({...data, inference: port2}, [...transfer, port2]);
  }).finally(() => port1.close());
  if (primary) speech = pass;
  // Keep the raw transcript available if the independent speaker pass
  // fails. A retry replays voices on the same PCM and reuses ASR words.
  if (data.turnsOnly) return pass.catch(async error => { await speech; throw error; });
  return pass;
}

async function once(name, data, report, transfer) {
  const worker = new Worker(name);
  try { return await request(worker, data, report, transfer); }
  finally { await worker.terminate(); }
}
const recognize = engine({Worker, request, once});
try {
  const document = await recognize(true, speakers, {step() {}, completed() {}, overlaps() {}});
  await rpc({kind: 'result', document, activity, display: speakers ? joinedCues(document.cues) : undefined});
} catch {
  await rpc({kind: 'failure'});
  process.exitCode = 1;
} finally {
  await Promise.all(threads.map(worker => worker.terminate()));
  process.stdin.pause();
  input.removeAllListeners('close');
  input.close();
}
