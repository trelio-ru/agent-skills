// Maintainer smoke. The public mirror remains reachable while the two
// registries and PyPI's file origin are blackholed for these processes only.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {installLockedNpm, playwrightNpmFiles} from './dependency-mirror-npm.mjs';

const [npm, python, visual] = process.argv.slice(2);
assert.ok([npm, python, visual].every(value => value && path.isAbsolute(value)));
const scratch = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'trelio-dependency-smoke-'));
const project = fileURLToPath(new URL('../', import.meta.url));
const hits = new Map();
const blocked = new Set(['registry.npmjs.org:443', 'pypi.org:443', 'files.pythonhosted.org:443']);
const reset = createServer((_req, res) => res.writeHead(503).end());
reset.on('connect', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  hits.set(req.url, (hits.get(req.url) ?? 0) + 1);
  if (!blocked.has(req.url)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
  if (head.length) socket.resetAndDestroy();
  else socket.once('data', () => socket.resetAndDestroy());
});
await new Promise(resolve => reset.listen(0, '127.0.0.1', resolve));
const proxy = `http://127.0.0.1:${reset.address().port}`;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  ['HOME', 'USERPROFILE', 'SYSTEMROOT', 'PATH', 'TMP', 'TEMP', 'TMPDIR', 'LANG'].includes(key.toUpperCase())));
Object.assign(env, {HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: 'trelio.ru'});

async function readNpm(directory) {
  return {packageJson: await fs.readFile(path.join(directory, 'package.json'), 'utf8'),
    packageLock: await fs.readFile(path.join(directory, 'package-lock.json'), 'utf8')};
}

async function smokeNpm(name, files, check) {
  const directory = await fs.mkdtemp(path.join(scratch, `${name}-`));
  assert.deepEqual(await fs.readdir(directory), []);
  const before = hits.get('registry.npmjs.org:443') ?? 0;
  await installLockedNpm({npm, directory, ...files, env});
  assert.ok((hits.get('registry.npmjs.org:443') ?? 0) > before);
  await check(createRequire(path.join(directory, 'package.json')));
  process.stdout.write(`${name} installed from Trelio with npm registry blocked.\n`);
}

const run = promisify(execFile);
try {
  // Госуслуги, Т-Банк and the host's ordinary browser bootstrap share this
  // exact single-package dependency. Verify the real module exports.
  await smokeNpm('playwright', playwrightNpmFiles(), require => assert.ok(require('playwright-core').chromium));
  await smokeNpm('whatsapp', await readNpm(path.join(project, 'whatsapp-web')), async require => {
    assert.ok(require('sharp').versions.vips);
    assert.ok(require('playwright-core').chromium);
  });
  await smokeNpm('visual', await readNpm(visual), require => {
    assert.ok(require('playwright-core').chromium);
    assert.ok(require('@napi-rs/keyring').AsyncEntry);
    assert.ok(require('ws').WebSocketServer);
  });
  const {stdout} = await run(python, [fileURLToPath(new URL('check-dependency-mirror-telegram.py', import.meta.url)),
    scratch, proxy], {env, timeout: 240000, maxBuffer: 65536});
  assert.ok((hits.get('pypi.org:443') ?? 0) > 0);
  assert.ok([...hits.keys()].every(origin => blocked.has(origin)), 'no undeclared proxy destination');
  process.stdout.write(stdout);
  process.stdout.write(`Blocked connections were observed to ${[...hits.keys()].join(', ')}.\n`);
} finally {
  reset.close();
  await fs.rm(scratch, {recursive: true, force: true});
}
