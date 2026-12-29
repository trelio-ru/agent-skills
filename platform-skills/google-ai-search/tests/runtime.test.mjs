import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { assertSearchScroll } from '../../../scripts/test-support/search-scroll.mjs';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function packaged(t) {
  const built = buildRuntimePackage(root);
  const pkg = JSON.parse(built.packageBytes);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-google-search-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  for (const file of pkg.files) {
    await fs.writeFile(path.join(directory, file.path), Buffer.from(file.contentBase64, 'base64'));
  }
  const visual = path.join(directory, 'visual.mjs');
  await fs.writeFile(visual, `
    export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
    export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
    export const VISUAL_PUBLIC_SEARCH_RECOVERY_API = 'trelio.visual-public-search-recovery/v1';
    export function runVisualSession({ env, ...call }) { return call; }
  `);
  await fs.writeFile(path.join(directory, 'trelio-browser-session.mjs'), `
    export async function readSkillBrowserText(stream) {
      const parts = [];
      for await (const part of stream) parts.push(part);
      return Buffer.concat(parts).toString('utf8');
    }
    export const readSkillInput = async stream => JSON.parse(await readSkillBrowserText(stream));
  `);
  const exec = (arguments_, input) => {
    const result = spawnSync(process.execPath, [path.join(directory, 'trelio-google-ai-search.mjs'), ...arguments_], {
      env: { ...process.env, TRELIO_SKILL_ID: 'google-ai-search', TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(visual).href },
      encoding: 'utf8', input, timeout: 15_000,
    });
    assert.equal(result.stderr, '');
    return { exit: result.status, ...JSON.parse(result.stdout) };
  };
  return { exec, pkg, directory };
}

test('scrolls the observed area using the documented command', async t => {
  const { exec } = await packaged(t);
  await assertSearchScroll(new URL('../SKILL.md', import.meta.url), exec);
});

test('published files admit guest and typed input; the actual entrypoint delegates both modes to one host', async t => {
  const { exec, directory, pkg } = await packaged(t);
  const read = async file => JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
  assert.equal((await read('trelio-visual-guest-profile.json')).schemaVersion, 1);
  assert.equal((await read('trelio-browser-text-input.json')).schemaVersion, 1);
  assert.deepEqual((await read('trelio-skill-input.json')).commands, [{ prefix: ['setup', '--target', 'search'], kind: 'json' }]);
  assert.deepEqual(exec(['__trelio_accounts_import']).accounts, []);
  assert.equal(exec(['doctor']).runtimeVersion, pkg.skill.runtimeVersion);
  const home = exec(['open', '--target', 'search']);
  assert.equal(home.operation, 'navigate');
  assert.equal(home.presentation, 'hidden');
  assert.equal(home.observationMode, 'text');
  assert.equal(home.semanticControls, true);
  assert.equal(home.externalNavigation, true);
  assert.equal(home.args.url, 'https://www.google.com/');
  const ai = exec(['open', '--target', 'ai']);
  assert.deepEqual(ai, { ...home, args: { url: 'https://g.ai/' } });
  assert.deepEqual(exec(['setup', '--target', 'ai']), { ...ai, operation: 'setup' });

  const text = 'Кэширование RFC & примеры';
  const recovery = exec(['setup', '--target', 'search', '--input-stdin'], JSON.stringify({ text }));
  const url = new URL(recovery.args.url);
  assert.equal(recovery.operation, 'setup');
  assert.equal(url.origin + url.pathname, 'https://www.google.com/search');
  assert.equal(url.searchParams.get('q'), text);
  assert.equal(recovery.manualCompletion.publicSearch.parameter, 'q');
  assert.deepEqual(recovery.manualCompletion, home.manualCompletion);
  assert.deepEqual(exec(['type-text', '--frameId', 'frame'], text).args, { frameId: 'frame', text });
  assert.deepEqual(exec(['submit', '--frameId', 'fresh']).args, { action: 'key', key: 'Enter', frameId: 'fresh' });
  assert.deepEqual(exec(['submit', '--frameId', 'fresh', '--x', '21', '--y', '5']).args,
    { action: 'click', frameId: 'fresh', x: 21, y: 5 });
  assert.equal(exec(['answer-ready', '--frameId', 'result']).operation, 'request-ready');
  assert.equal(exec(['show-login']).operation, 'show-login');
  assert.equal(exec(['ready']).operation, 'ready');
});

test('refuses argv query text and unpaced Enter; bad input has no echoed private data', async t => {
  const { exec } = await packaged(t);
  for (const args of [
    ['scroll', '--frameId', 'frame', '--deltaY', '745'],
    ['search'], ['search', '--query', 'private'], ['type-text', '--frameId', 'frame', '--text', 'private'],
    ['key', '--frameId', 'frame', '--key', 'Enter'], ['submit', '--frameId', 'frame', '--x', '1'],
    ['setup', '--target', 'outside'], ['open', '--input-stdin'], ['setup', '--target', 'ai', '--input-stdin'],
  ]) {
    const { diagnostic, ...frame } = exec(args);
    assert.deepEqual(frame, { exit: 1, ok: false, schemaVersion: 1, state: 'error', code: 'GOOGLE_SEARCH_INVALID_INPUT' });
    assert.equal(diagnostic.code, frame.code);
    assert.equal(diagnostic.outcome, 'not_dispatched');
  }
});
