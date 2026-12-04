import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runWordstat } from '../scripts/trelio-yandex-wordstat.mjs';

const root = new URL('../', import.meta.url);
const entrypoint = fileURLToPath(new URL('../scripts/trelio-yandex-wordstat.mjs', import.meta.url));
const home = 'https://wordstat.yandex.ru/';
const frameId = '20bbde89-1b1b-498c-84a4-722cf48d15e6';
const point = ['--frameId', frameId, '--x', '21', '--y', '42'];
const noHost = new Proxy({}, { get() { throw new Error('unexpected host access'); } });

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'wordstat-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const adapter = path.join(directory, 'adapter.mjs');
  await writeFile(adapter, `
export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
export const VISUAL_ATTACHMENT_FILE_API = 'trelio.visual-attachment-file/v1';
export function runVisualSession({ env, ...request }) {
  return { ...request, account: JSON.parse(env.TRELIO_SKILL_ACCOUNT_JSON).id };
}
`);
  await writeFile(path.join(directory, 'trelio-browser-session.mjs'), `
export async function readSkillBrowserText(stdin) {
  const buffers = [];
  for await (const chunk of stdin) buffers.push(Buffer.from(chunk));
  return Buffer.concat(buffers).toString('utf8');
}
`);
  const env = {
    TRELIO_SKILL_ID: 'yandex-wordstat',
    TRELIO_SKILL_ACCOUNT_JSON: '{"id":"fixture-account"}',
    TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(adapter).href,
  };
  return env;
}

test('account discovery and command errors do not launch the browser', async () => {
  assert.deepEqual(await runWordstat(['__trelio_accounts_import'], noHost), { schemaVersion: 1, accounts: [] });
  assert.ok((await runWordstat(['commands'], noHost)).commands.open);
  for (const command of [
    ['setup', '--url', home],
    ['type-text', '--frameId', frameId, '--text', 'phrase'],
    ['click', '--frameId', frameId],
    ['click', ...point, '--x', '47'],
  ]) await assert.rejects(runWordstat(command, noHost), /WORDSTAT_COMMAND_INVALID/);
  await assert.rejects(runWordstat(['open'], {}), /WORDSTAT_PERSONAL_ACCOUNT_REQUIRED/);
  await assert.rejects(runWordstat(['open'], {
    TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1', TRELIO_SKILL_ACCOUNT_JSON: '{}',
  }), /WORDSTAT_PERSONAL_ACCOUNT_REQUIRED/);
});

test('setup, save, reopen and read use the same local-account policy', async t => {
  const env = await fixture(t);
  for (const [command, operation, args] of [
    [['setup'], 'setup', { url: 'https://passport.yandex.ru/auth?retpath=https%3A%2F%2Fwordstat.yandex.ru%2F' }],
    [['show-login'], 'show-login', {}],
    [['ready'], 'ready', {}],
    [['open'], 'navigate', { url: home }],
    [['read-text', '--controlOffset', '5'], 'read-text', { controlOffset: 5 }],
    [['close'], 'close', {}],
  ]) {
    assert.deepEqual(await runWordstat(command, env), {
      origins: [new URL(home).origin], domains: ['yandex.ru'], presentation: 'hidden',
      observationMode: 'text', semanticControls: true, attachmentDownloads: true,
      account: 'fixture-account', operation, args,
    });
  }
});

test('CLI pipes the exact phrase and sends CSV download to the original browser control', async t => {
  const env = await fixture(t);
  const phrase = '"!зелёный чай" -купить';
  const result = JSON.parse(execFileSync(process.execPath, [entrypoint, 'type-text', '--frameId', frameId],
    { env: { ...process.env, ...env }, input: phrase, encoding: 'utf8' }));
  assert.deepEqual(result.args, { frameId, text: phrase });
  const attachment = await runWordstat(['download-attachment', ...point], env);
  assert.equal(attachment.operation, 'download-attachment');
  assert.deepEqual(attachment.args, { frameId, x: 21, y: 42 });
});

test('release metadata binds the actual CLI and signed browser-text input', async () => {
  const descriptor = JSON.parse(await readFile(new URL('release.json', root)));
  const account = JSON.parse(await readFile(new URL('catalog-requirements.json', root)));
  assert.equal(account.personalAccount, 'required');
  assert.equal(account.authorization, 'browser');
  assert.deepEqual(descriptor.runtime.browserSession, {
    apiVersion: 1, sessionClass: 'protected-snapshot', manualAssist: true,
  });
  const files = Object.fromEntries(descriptor.runtime.files.map(({ path, source }) => [path, source]));
  const doctor = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL(files[descriptor.runtime.entrypoint.path], root)), 'doctor',
  ], { encoding: 'utf8' }));
  assert.equal(doctor.version, descriptor.runtime.version);
  assert.equal(doctor.minimumHostVersion, descriptor.runtime.minimumHostVersion);
  assert.deepEqual(JSON.parse(await readFile(new URL(files['trelio-browser-text-input.json'], root))),
    { schemaVersion: 1 });
});
