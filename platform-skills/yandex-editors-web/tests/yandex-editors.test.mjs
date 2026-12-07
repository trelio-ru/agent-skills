import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runYandexEditors } from '../scripts/trelio-yandex-editors.mjs';

const cli = fileURLToPath(new URL('../scripts/trelio-yandex-editors.mjs', import.meta.url));
const frame = ['--frameId', 'fixture-frame', '--x', '10', '--y', '20'];
const sharedFile = 'https://disk.yandex.ru/i/SyntheticFile01';
const hostApis = `
export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
export const VISUAL_ATTACHMENT_REDIRECT_API = 'trelio.visual-attachment-redirect/v1';
export const VISUAL_FILE_UPLOAD_API = 'trelio.visual-file-upload/v1';
`;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'yandex-editors-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const module = join(dir, 'trelio-visual-session.mjs');
  await writeFile(module, hostApis + `
    export async function runVisualSession({ env, ...call }) {
      if (env.FIXTURE_THROW) throw new Error('private stack https://private.test/?token=hidden');
      if (env.FIXTURE_RESPONSE) return JSON.parse(env.FIXTURE_RESPONSE);
      return { kind: 'trelio.visual-browser/v1', state: 'ready', call };
    }
  `);
  await writeFile(join(dir, 'trelio-browser-session.mjs'), `
    export async function readSkillBrowserText(input) {
      if (typeof input !== 'string') throw new Error('SKILL_BROWSER_TEXT_INVALID');
      return input;
    }
  `);
  const env = {
    TRELIO_SKILL_ID: 'yandex-editors-web', TRELIO_HOST_RUNTIME_VERSION: '3.39.5',
    TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(module).href,
    TRELIO_SKILL_ACCOUNT_JSON: '{"id":"synthetic"}',
  };
  return { env, dir, guest: { ...env, TRELIO_SKILL_ACCOUNT_JSON: '', TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' } };
}

test('published runtime declaration matches the real executable and cold account import', async () => {
  const manifest = JSON.parse(await readFile(new URL('../release.json', import.meta.url), 'utf8'));
  const invoke = operation => {
    const processResult = spawnSync(process.execPath, [cli, operation], { encoding: 'utf8', env: {} });
    assert.equal(processResult.status, 0, processResult.stderr);
    return JSON.parse(processResult.stdout);
  };
  assert.deepEqual(invoke('__trelio_accounts_import'), { schemaVersion: 1, accounts: [] });
  const result = invoke('doctor');
  assert.equal(result.version, manifest.runtime.version);
  assert.equal(result.minimumHostVersion, manifest.runtime.minimumHostVersion);
  assert.equal(result.connection, 'not_checked');
  assert.equal(result.browser, 'not_checked');
  assert.ok(invoke('commands').commands['type-text']);
});

test('public files and folders keep their link and share a guest worker with viewing controls', async t => {
  const { guest } = await fixture(t);
  const folder = 'https://disk.yandex.ru/d/SyntheticFolder01?path=%2Fchild';
  for (const url of [sharedFile, folder, 'https://yadi.sk/i/SyntheticFile02']) {
    const { call } = await runYandexEditors(['open-shared', '--url', url], guest);
    assert.deepEqual(call.args, { url });
    assert.equal(call.operation, 'navigate');
    assert.equal(call.presentation, 'hidden');
    assert.equal(call.observationMode, 'text');
    assert.equal(call.externalNavigation, false);
    assert.equal(call.fileUploads, false);
  }
  for (const argv of [['read-text'], ['screenshot'], ['click', ...frame], ['download-attachment', ...frame], ['close']]) {
    const { call } = await runYandexEditors(argv, guest);
    assert.equal(call.operation, argv[0]);
    assert.equal(call.attachmentDownloads, true);
    assert.deepEqual(call.attachmentRedirectDomains, ['yandex.net']);
  }
  for (const url of ['http://disk.yandex.ru/i/public', 'https://disk.yandex.ru.example/i/public',
    'https://user@disk.yandex.ru/i/public', 'https://disk.yandex.ru/client/disk']) {
    const result = await runYandexEditors(['open-shared', '--url', url], guest);
    assert.equal(result.code, 'YAE_COMMAND_INVALID');
    assert.equal(result.diagnostic.outcome, 'not_dispatched');
  }
  for (const argv of [['setup'], ['open-home', '--editor', 'drive'], ['navigate', '--url', sharedFile],
    ['type-text', '--frameId', 'fixture-frame'], ['upload-file', ...frame, '--file', resolve('fixture.xlsx')]]) {
    assert.equal((await runYandexEditors(argv, guest)).code, 'YAE_PERSONAL_ACCOUNT_REQUIRED');
  }
});

test('login return URL, search text, file upload and controls stay in the selected personal worker', async t => {
  const { env } = await fixture(t);
  for (const [editor, url] of [['drive', 'https://disk.yandex.ru/'], ['documents', 'https://docs.yandex.ru/']]) {
    const { call } = await runYandexEditors(['open-home', '--editor', editor], env);
    assert.deepEqual(call.args, { url });
    assert.equal(call.externalNavigation, true);
  }
  const login = await runYandexEditors(['setup'], env);
  assert.equal(login.call.operation, 'setup');
  assert.equal(new URL(login.call.args.url).origin, 'https://passport.yandex.ru');
  assert.equal(new URL(login.call.args.url).searchParams.get('retpath'), 'https://disk.yandex.ru/client/disk');
  const text = 'Типовой запрос или содержимое ячейки';
  const typed = await runYandexEditors(['type-text', '--frameId', 'fixture-frame'], env, text);
  assert.deepEqual(typed.call.args, { frameId: 'fixture-frame', text });
  assert.equal((await runYandexEditors(['type-text', '--frameId', 'fixture-frame', '--text', text], env)).code, 'YAE_COMMAND_INVALID');
  assert.equal((await runYandexEditors(['type-text', '--frameId', 'fixture-frame'], env, null)).code, 'SKILL_BROWSER_TEXT_INVALID');
  const file = resolve('fixture with spaces.xlsx');
  const upload = await runYandexEditors(['upload-file', ...frame, '--file', file], env);
  assert.equal(upload.call.operation, 'upload-files');
  assert.deepEqual(upload.call.args, { frameId: 'fixture-frame', x: 10, y: 20, files: [file] });
  assert.equal((await runYandexEditors(['upload-file', ...frame, '--file', 'relative.xlsx'], env)).code, 'YAE_COMMAND_INVALID');
  assert.equal((await runYandexEditors(['click', '--frameId', 'f', '--x', '', '--y', '1'], env)).code, 'YAE_COMMAND_INVALID');
});

test('readonly doctor avoids host I/O and failures include bounded evidence and an explicit dispatch boundary', async t => {
  const { env, dir } = await fixture(t);
  const missing = await runYandexEditors(['read-text'], { ...env, TRELIO_VISUAL_SESSION_MODULE_URL: '' });
  assert.equal(missing.code, 'YAE_HOST_REQUIRED');
  const old = pathToFileURL(join(dir, 'old.mjs')).href;
  await writeFile(new URL(old), "export const runVisualSession = () => { throw Error('unexpected dispatch'); };");
  assert.equal((await runYandexEditors(['doctor'], { ...env, TRELIO_VISUAL_SESSION_MODULE_URL: old })).connection, 'not_checked');
  const incompatible = await runYandexEditors(['read-text'], { ...env, TRELIO_VISUAL_SESSION_MODULE_URL: old });
  assert.equal(incompatible.code, 'YAE_HOST_UPGRADE_REQUIRED');
  assert.equal(incompatible.diagnostic.checks.at(-1).result, 'failed');

  function reply(argv, value) {
    return runYandexEditors(argv, { ...env, FIXTURE_RESPONSE: JSON.stringify(value) });
  }
  const browserError = { kind: 'trelio.visual-browser/v1', state: 'error' };
  const denied = await reply(['read-text'], { ...browserError, reason: 'http_document_failure', httpStatus: 403 });
  assert.equal(denied.diagnostic.category, 'access');
  assert.deepEqual(denied.diagnostic.evidence, { httpStatus: 403 });
  const expired = await reply(['read-text'], { ...browserError, reason: 'lease_expired' });
  assert.equal(expired.browserReason, 'lease_expired');
  assert.equal(expired.diagnostic.recovery.action, 'read_status');
  const unavailable = await reply(['read-text'], { ...browserError, reason: 'http_document_failure', httpStatus: 503 });
  assert.deepEqual(unavailable.diagnostic.evidence, { httpStatus: 503 });
  const stale = await reply(['click', ...frame], { ...browserError, reason: 'stale_frame' });
  assert.equal(stale.diagnostic.outcome, 'not_dispatched');

  for (const result of [
    await reply(['click', ...frame], { ...browserError, reason: 'provider timeout https://private.test', httpStatus: 504, text: 'secret' }),
    await runYandexEditors(['click', ...frame], { ...env, FIXTURE_THROW: '1' }),
    await reply(['click', ...frame], { kind: 'unrecognized', state: 'ready', untrusted: 'secret' }),
  ]) {
    assert.equal(result.diagnostic.outcome, 'unknown');
    assert.equal(result.diagnostic.operationKind, 'write');
    assert.equal(result.diagnostic.recovery.retry, 'forbidden');
    assert.doesNotMatch(JSON.stringify(result), /secret|private\.test|fixture-frame|synthetic/u);
  }
});

test('preserves actual text, screenshots, and file receipts for the host to deliver', async t => {
  const { guest } = await fixture(t);
  for (const [argv, response] of [
    [['read-text'], { kind: 'trelio.browser-text/v1', state: 'ready', title: 'Preview', text: '' }],
    [['screenshot'], { kind: 'trelio.visual-browser/v1', state: 'ready', image: { mimeType: 'image/png', data: 'fixture' } }],
    [['download-attachment', ...frame], { kind: 'trelio.browser-file/v1', state: 'ready', sizeBytes: 123, sha256: 'a'.repeat(64) }],
  ]) {
    assert.deepEqual(await runYandexEditors(argv, { ...guest, FIXTURE_RESPONSE: JSON.stringify(response) }), response);
  }
});
