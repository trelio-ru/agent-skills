import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import {mirrorNpmLock, playwrightNpmFiles} from './dependency-mirror-npm.mjs';

test('signed npm copies match the canonical downloader', async () => {
  const canonical = await fs.readFile(new URL('dependency-mirror-npm.mjs', import.meta.url), 'utf8');
  for (const provider of ['gosuslugi', 't-bank', 'whatsapp-web']) {
    const source = await fs.readFile(new URL(`../${provider}/scripts/dependency-mirror-npm.mjs`, import.meta.url), 'utf8');
    assert.equal(source.slice(source.indexOf('\n') + 1), canonical);
  }
});

test('npm mirrors only locked registry URLs and preserves all installation selectors', async () => {
  const lock = JSON.parse(await fs.readFile(new URL('../whatsapp-web/package-lock.json', import.meta.url), 'utf8'));
  const rewritten = mirrorNpmLock(lock);
  let npmFiles = 0;
  for (const [name, before] of Object.entries(lock.packages)) {
    if (!name) continue;
    const {resolved, ...after} = rewritten.packages[name];
    assert.match(resolved, /^https:\/\/trelio\.ru\/media\/dependency-artifacts\/npm\/sha512\/[a-f0-9]{128}\//u);
    const {resolved: _registry, ...original} = before;
    assert.deepEqual(after, original);
    npmFiles++;
  }
  assert.ok(npmFiles > 100);
  const malicious = JSON.parse(playwrightNpmFiles().packageLock);
  malicious.packages['node_modules/playwright-core'].resolved = 'https://registry.npmjs.org.example/foo.tgz';
  assert.throws(() => mirrorNpmLock(malicious), /NPM_MIRROR_INVALID_LOCK/u);
});
