// Exercise the two independently assembled packages against the native Mac
// CLI. Inputs are the two tracked public examples and their synthetic mixes.
// The CLI never touches a library or a user account. No downloads here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {buildRuntimePackage} from '../../tools/build-runtime-package.mjs';
import {gigaamV4, modelDirectory, nemotron, providerRoot, pythonPath, ready} from '../scripts/bootstrap.mjs';

const [root, binary, models] = process.argv.slice(2);
assert.ok(root && binary && models, 'Pass the prepared CI cache, Audio2TXT binary, and native model directory');
for (const {model} of [gigaamV4, nemotron]) assert.ok(ready(modelDirectory(root, model), model), model);
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'audio2txt-parity-'));
try {
  const clients = [];
  for (const base of [providerRoot, fileURLToPath(new URL('../../audio2txt/', import.meta.url))]) {
    const pkg = JSON.parse(buildRuntimePackage(base).packageBytes);
    const folder = path.join(tmp, pkg.skill.id);
    for (const file of pkg.files) {
      const target = path.join(folder, file.path);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.writeFileSync(target, Buffer.from(file.contentBase64, 'base64'));
    }
    const {run} = await import(pathToFileURL(path.join(folder, pkg.entrypoint.path)));
    clients.push({name: pkg.skill.id, run});
  }
  const example = path.join(providerRoot, 'development/public-example.wav');
  const alternating = path.join(tmp, 'voices.wav'), mixed = path.join(tmp, 'overlap.wav');
  const python = pythonPath(modelDirectory(root, gigaamV4.model));
  execFileSync(python, ['-IB', '-c', `
import numpy as np
import subprocess, sys, wave
sys.path.insert(0, sys.argv[1])
import worker
a, b = [np.frombuffer(subprocess.check_output(worker.ffmpeg_arguments(worker.ffmpeg_executable(), f)), "<i2")
        for f in sys.argv[2:4]]
for name, data in zip(sys.argv[4:], [np.concatenate([a, b, a, b]), np.concatenate([a,
                       (a[:min(len(a), len(b))] // 2 + b[:min(len(a), len(b))] // 2), b])]):
    with wave.open(name, "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", ""))
        stream.writeframes(data.tobytes())
`, path.join(providerRoot, 'engine'), example, path.join(providerRoot, 'development/public-jfk.wav'), alternating, mixed]);

  for (const input of [example, alternating, mixed]) {
    for (const speakers of [false, true]) {
      const reference = JSON.parse(execFileSync(binary, ['--transcribe-local', models, input,
        ...(speakers ? [] : ['--no-speakers'])], {timeout: 120000}));
      const expected = reference.cues.map(({start, end, text, speaker}) =>
        [start, end, text, speaker === null ? null : Number(speaker)]);
      for (const {name, run} of clients) {
        const job = path.join(tmp, name, path.basename(input) + speakers);
        const launched = await run(['start', '--input', input, '--output-dir', job,
          ...(speakers ? [] : ['--diarization', 'off'])], {root});
        assert.equal(launched.state, 'queued');
        let status;
        const deadline = Date.now() + 120000;
        do {
          await delay(100);
          status = await run(['status', '--job-dir', job], {root});
        } while (['queued', 'validating', 'loading', 'transcribing', 'diarizing'].includes(status.state)
          && Date.now() < deadline);
        assert.equal(status.state, 'completed', status.errorCode ?? status.state);
        const data = JSON.parse(fs.readFileSync(speakers ? status.diarization.files[1] : status.files[2]));
        const actual = (speakers ? data.turns : data.segments).map(s =>
          [s.startSample / 16, s.endSample / 16, s.text, s.speaker ?? null]);
        assert.equal(Math.round(data.durationSeconds * 1000), reference.duration_ms);
        assert.deepEqual(actual, expected, name + ' ' + path.basename(input));
      }
      console.log(path.basename(input), speakers ? 'speakers' : 'raw', expected.length, 'OK');
    }
  }
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}
