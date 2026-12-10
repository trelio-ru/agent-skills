import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { runGoogleChat } from '../scripts/trelio-google-chat.mjs';

const chat = 'https://chat.google.com/';
const gmailChat = 'https://mail.google.com/mail/u/0/#chat/home';

async function browserFixture(t, { compatible = true } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'trelio-chat-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const moduleUrl = pathToFileURL(join(directory, 'visual-host.mjs')).href;
  await writeFile(new URL(moduleUrl), [
    compatible && "export const VISUAL_EXACT_PAGE_ROUTE_API = 'trelio.visual-exact-page-route/v1';",
    'export const runVisualSession = options => options.env.run(options);',
  ].filter(Boolean).join('\n'));
  const calls = [], responses = [], sessionId = 'synthetic-selected-session';
  const env = {
    TRELIO_SKILL_ID: 'google-chat-web',
    TRELIO_VISUAL_SESSION_MODULE_URL: moduleUrl,
    run({ origins, externalNavigation, presentation, observationMode, operation, args, env: binding }) {
      assert.deepEqual(origins, ['https://chat.google.com', 'https://mail.google.com', 'https://accounts.google.com', 'https://google.com']);
      assert.equal(externalNavigation, false);
      assert.equal(presentation, 'hidden');
      assert.equal(observationMode, 'text');
      assert.equal(binding, env);
      calls.push({ operation, args });
      assert.ok(responses.length, 'unexpected browser operation');
      return { sessionId, ...responses.shift() };
    },
  };
  return { calls, responses, sessionId, invoke: (...args) => runGoogleChat(args, env) };
}

test('a refused direct entry reports the original cause and lets the caller select the Gmail route once', async t => {
  const { calls, responses, invoke, sessionId } = await browserFixture(t);
  responses.push({ state: 'preparing', reason: 'none' },
    { state: 'error', reason: 'navigation_origin_mismatch', pageUrl: 'https://unrelated.example.test/private' },
    { state: 'ready', reason: 'none', text: 'Incidental text' });
  assert.deepEqual(await invoke('open-chat'), {
    state: 'error', reason: 'navigation_origin_mismatch', sessionId, nextCommand: 'open-gmail-chat',
  });
  assert.deepEqual(calls, [
    { operation: 'navigate', args: { url: chat } }, { operation: 'wait', args: {} },
  ]);
  assert.deepEqual(await invoke('open-gmail-chat'), { state: 'ready', reason: 'none', sessionId });
  assert.deepEqual(calls.at(-1), { operation: 'navigate', args: { url: gmailChat } });
  assert.equal((await invoke('open-chat', 'https://unrelated.example.test/')).reason, 'invalid_input');
  assert.equal((await invoke('read-gmail-chat', '--offset', '100001')).reason, 'invalid_input');
  assert.equal((await invoke('click', '1', '2')).reason, 'invalid_input');
  assert.equal(calls.length, 3);
});

test('reads disclose text only on the provider surface and omit generic browser metadata', async t => {
  const { calls, responses, invoke, sessionId } = await browserFixture(t);
  responses.push({ state: 'ready', reason: 'none', pageUrl: 'https://mail.google.com/mail/u/0/', text: 'Wrong surface' },
    { state: 'ready', reason: 'none', pageUrl: chat, text: 'Chat rendering', nextOffset: 9 },
    { state: 'error', reason: 'stale_frame', text: 'Mailbox projection' },
    { state: 'ready', reason: 'none', text: 'Unconfirmed projection' },
    { state: 'ready', reason: 'none', pageVerified: true, text: 'Chat list', pageUrl: gmailChat, controls: [{}] },
    { state: 'ready', reason: 'none', pageUrl: chat, credentialContentOmitted: true, text: 'Protected view' });
  assert.deepEqual(await invoke('read-chat'), {
    state: 'error', reason: 'chat_document_unverified', sessionId, nextCommand: 'open-gmail-chat',
  });
  assert.deepEqual(await invoke('read-chat'), {
    state: 'ready', reason: 'none', sessionId, text: 'Chat rendering', nextOffset: 9, scanLimited: false,
  });
  assert.deepEqual(await invoke('read-gmail-chat'), { state: 'error', reason: 'stale_frame', sessionId });
  assert.deepEqual(await invoke('read-gmail-chat'), { state: 'error', reason: 'chat_document_unverified', sessionId });
  assert.deepEqual(await invoke('read-gmail-chat', '--offset', '9'), {
    state: 'ready', reason: 'none', sessionId, text: 'Chat list', nextOffset: null, scanLimited: false,
  });
  assert.deepEqual(calls.at(-1), {
    operation: 'read-text', args: { includeControls: false, offset: 9, expectedPageUrl: gmailChat },
  });
  assert.deepEqual(await invoke('read-chat'), { state: 'error', reason: 'credential_form_visible' });
});

test('status retains the original native diagnostic and old hosts are declined before browser I/O', async t => {
  const { invoke, responses, sessionId } = await browserFixture(t);
  const documentDiagnostic = { stage: 'response_rejected', frame: 'main', networkError: true };
  responses.push({ state: 'error', reason: 'document_blocked', documentDiagnostic });
  assert.deepEqual(await invoke('status'), { state: 'error', reason: 'document_blocked', sessionId, documentDiagnostic });
  const old = await browserFixture(t, { compatible: false });
  assert.equal((await old.invoke('open-chat')).reason, 'managed_host_upgrade_required');
  assert.deepEqual(old.calls, []);
});

test('the package includes only fixed read commands and isolates human input in setup', () => {
  const built = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const pkg = JSON.parse(built.packageBytes);
  const descriptor = name => JSON.parse(Buffer.from(pkg.files.find(file => file.path === name).contentBase64, 'base64'));
  const policy = descriptor('trelio-assistant-execution.json');
  assert.deepEqual(policy.taskCommands, [['commands'], ['status'], ['wait'], ['close'], ['open-chat'],
    ['open-gmail-chat'], ['read-chat'], ['read-gmail-chat']]);
  assert.deepEqual(policy.readOnlyCommands, policy.taskCommands);
  assert.deepEqual(descriptor('trelio-secret-setup.json'), { schemaVersion: 2, commands: [], humanInputCommands: [
    { id: 'login', purpose: 'authenticate_existing', arguments: ['setup'], maximumDurationMs: 600_000 },
  ] });
  assert.equal(pkg.browserSession.apiVersion, 1);
  assert.equal(pkg.browserSession.sessionClass, 'protected-snapshot');
  assert.equal(pkg.browserSession.manualAssist, true);
});
