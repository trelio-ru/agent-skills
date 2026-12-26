import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function packaged(t) {
  const built = buildRuntimePackage(root);
  const pkg = JSON.parse(built.packageBytes);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-ozon-buyer-'));
  t.after(() => fs.rm(directory, { force: true, recursive: true }));
  for (const file of pkg.files) {
    await fs.writeFile(path.join(directory, file.path), Buffer.from(file.contentBase64, 'base64'));
  }
  const visual = path.join(directory, 'visual.mjs');
  await fs.writeFile(visual, `
    export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
    export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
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
    const result = spawnSync(process.execPath, [path.join(directory, 'trelio-ozon-buyer-search.mjs'), ...arguments_], {
      env: { ...process.env, TRELIO_SKILL_ID: 'ozon-buyer-search', TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(visual).href },
      encoding: 'utf8', input, timeout: 15_000,
    });
    assert.equal(result.stderr, '');
    return { exit: result.status, ...JSON.parse(result.stdout) };
  };
  return { exec, pkg, directory };
}

test('published package admits guest and typed input and routes buyer work through the same browser', async t => {
  const { exec, directory, pkg } = await packaged(t);
  const read = async file => JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));
  assert.equal((await read('trelio-visual-guest-profile.json')).schemaVersion, 1);
  assert.equal((await read('trelio-browser-text-input.json')).schemaVersion, 1);
  assert.deepEqual((await read('trelio-skill-input.json')).commands, [{ prefix: ['navigate'], kind: 'json' }]);
  assert.deepEqual(exec(['__trelio_accounts_import']).accounts, []);
  assert.equal(exec(['doctor']).runtimeVersion, pkg.skill.runtimeVersion);
  const opened = exec(['open']);
  assert.equal(opened.exit, 0);
  assert.equal(opened.operation, 'navigate');
  assert.equal(opened.args.url, 'https://www.ozon.ru/');
  assert.equal(opened.presentation, 'hidden');
  assert.equal(opened.observationMode, 'text');
  assert.equal(opened.semanticControls, true);
  assert.equal(opened.externalNavigation, true);
  assert.deepEqual(exec(['setup']), { ...opened, operation: 'setup' });
  for (const action of ['show-login', 'ready', 'close']) {
    assert.deepEqual(exec([action]), { ...opened, operation: action, args: {} });
  }
  const url = 'https://www.ozon.ru/my/orderdetails/?order=synthetic';
  assert.deepEqual(exec(['navigate', '--input-stdin'], JSON.stringify({ url })), { ...opened, args: { url } });
  const text = 'блокнот А5';
  assert.deepEqual(exec(['type-text', '--frameId', 'fresh'], text).args, { frameId: 'fresh', text });
  const receipt = exec(['download-attachment', '--frameId', 'fresh', '--x', '5', '--y', '10']);
  assert.equal(receipt.attachmentDownloads, true);
  assert.deepEqual(receipt.args, { frameId: 'fresh', x: 5, y: 10 });
});

test('no argv private URL or text; direct navigation stays on the Ozon buyer storefront', async t => {
  const { exec } = await packaged(t);
  const refused = { exit: 1, ok: false, schemaVersion: 1, state: 'error', code: 'OZON_BUYER_INVALID_INPUT' };
  const checkRefusal = (...args) => {
    const { diagnostic, ...frame } = exec(...args);
    assert.equal(diagnostic.code, frame.code);
    assert.equal(diagnostic.outcome, 'not_dispatched');
    assert.deepEqual(frame, refused);
  };
  for (const url of ['https://seller.ozon.ru/', 'https://id.ozon.ru/', 'https://www.ozon.ru.example/', 'https://a@www.ozon.ru/']) {
    checkRefusal(['navigate', '--input-stdin'], JSON.stringify({ url }));
  }
  checkRefusal(['navigate', '--url', 'https://www.ozon.ru/my/orderdetails/']);
  checkRefusal(['type-text', '--frameId', 'fresh', '--text', 'private']);
});
