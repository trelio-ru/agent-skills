// Maintainer fault smoke: real frozen dependencies and both public origins.
// Test-only dependency injection cannot be reached from the signed CLI.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {fileDigest, gigaamV4, installationPlan, modelDirectory, performSetup, ready} from '../scripts/bootstrap.mjs';
import {installPythonRuntime, runUv} from '../scripts/python-install.mjs';
import {run} from '../scripts/audio-transcription.mjs';
import {atomicJson, privateDirectory} from '../scripts/storage.mjs';

const directInstallerHosts = ['releases.astral.sh', 'github.com', '.githubusercontent.com',
  'download.pytorch.org', 'download-r2.pytorch.org'].join(',');
const parent = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'trelio-audio-recovery-'));
const root = privateDirectory(path.join(parent, 'private'));
assert.deepEqual(fs.readdirSync(root), []);
const v4Root = privateDirectory(modelDirectory(root, gigaamV4.model));
const plan = installationPlan(v4Root, gigaamV4.model);
const artifact = gigaamV4.models[0];
const counts = {resetConnections: 0, uvCalls: 0, modelOrigin: 0, modelMirror: 0};
const resetter = createServer((_request, response) => response.writeHead(405).end());
resetter.on('connect', (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (!/^(?:files\.pythonhosted\.org|pypi\.org):443$/u.test(request.url)) {
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    return;
  }
  counts.resetConnections++;
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  // Break the real uv TLS handshake, leaving non-PyPI downloads direct.
  if (head.length) socket.resetAndDestroy();
  else socket.once('data', () => socket.resetAndDestroy());
});
await new Promise(resolve => resetter.listen(0, '127.0.0.1', resolve));
const failingProxy = `http://127.0.0.1:${resetter.address().port}`;
atomicJson(path.join(v4Root, 'setup-dispatch.json'),
  {schemaVersion: 1, reason: 'skill-use', planHash: plan.planHash});
assert.equal(fs.existsSync(path.join(v4Root, 'uv-cache')), false);
process.stdout.write('Starting without a dependency or model cache.\n');
try {
  await performSetup(plan.planHash, v4Root, {
    model: gigaamV4.model,
    installRuntime: (executable, args, env, options) => installPythonRuntime(executable, args, env, {
      ...options,
      launch: async (program, parameters, childEnv, timeout) => {
        counts.uvCalls++;
        if (counts.uvCalls === 1) {
          const result = await runUv(program, parameters,
            {...childEnv, HTTPS_PROXY: failingProxy, NO_PROXY: directInstallerHosts, UV_HTTP_RETRIES: '0'}, timeout);
          assert.equal(result.status, 2, result.stderr?.slice(-2500));
          assert.ok(counts.resetConnections > 0);
          assert.match(result.stderr, /connection reset|unexpected eof/iu);
          process.stdout.write('Observed a real TCP reset from the first uv process.\n');
          return result;
        }
        assert.match(childEnv.UV_DEFAULT_INDEX, /^https:\/\/trelio\.ru\/media\/dependency-artifacts\//u);
        const faults = counts.resetConnections;
        const result = await runUv(program, parameters,
          {...childEnv, HTTPS_PROXY: failingProxy, NO_PROXY: `${directInstallerHosts},trelio.ru`, UV_HTTP_RETRIES: '0'}, timeout);
        assert.equal(result.status, 0, result.stderr?.slice(-2500));
        assert.equal(counts.resetConnections, faults, 'the mirror attempt must be independent of PyPI');
        process.stdout.write('Installed the frozen Python dependencies from Trelio while PyPI was blocked.\n');
        return result;
      },
    }),
    fetcher: (url, options) => {
      // Fail only the model origin. The actual HTTPS mirror response must
      // carry the complete official bytes and pass the normal digest check.
      if (url.href === artifact.url) {
        counts.modelOrigin++;
        return new Response(null, {status: 404});
      }
      if (url.href === artifact.fallbackUrls[0]) {
        counts.modelMirror++;
        process.stdout.write('Downloading the exact model from the public Audio2TXT mirror.\n');
      }
      return fetch(url, options);
    },
  });
} finally {
  resetter.close();
}
assert.equal(ready(v4Root, gigaamV4.model), true, JSON.stringify((await run(['doctor'], {root})).setup));
assert.ok(counts.resetConnections > 0);
assert.equal(counts.uvCalls, 2);
assert.equal(counts.modelOrigin, 1);
assert.ok(counts.modelMirror > 0);
assert.equal(await fileDigest(path.join(v4Root, 'models', artifact.name)), artifact.sha256);

const output = path.join(root, 'job');
const input = fileURLToPath(new URL('./public-example.wav', import.meta.url));
const started = await run(['start', '--input', input, '--output-dir', output, '--language', 'ru'], {root});
assert.equal(started.state, 'queued');
const deadline = Date.now() + 160000;
for (;;) {
  const status = await run(started.nextCommand, {root});
  if (status.state === 'completed') break;
  assert.ok(Date.now() < deadline && ['queued', 'validating', 'loading', 'transcribing'].includes(status.state),
    JSON.stringify({state: status.state, errorCode: status.errorCode}));
  await delay(500);
}
const transcript = JSON.parse(fs.readFileSync(path.join(output, 'transcript.json'), 'utf8'));
assert.equal(transcript.complete, true);
assert.equal(transcript.model, gigaamV4.model);
assert.equal(transcript.modelRevision, gigaamV4.revision);
assert.equal(transcript.durationSeconds, 11.29);
assert.match(transcript.segments.map(segment => segment.text).join(' '), /у лукоморья дуб зел[её]ный/iu);
process.stdout.write(JSON.stringify({completed: true, model: transcript.model, seconds: transcript.durationSeconds, counts, output}) + '\n');
