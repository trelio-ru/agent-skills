import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { runOneC } from '../scripts/trelio-1c-enterprise.mjs';

const noHost = new Proxy({}, { get() { throw new Error('unexpected host access'); } });
const base = 'https://one-c.example.test/warehouse/ru_RU/';

async function fixture(t, { sessionApi = 'trelio.visual-account-queue/v1', documentApi = 'trelio.protected-browser-auth-document/v1', respond } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'trelio-one-c-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'host.mjs');
  await writeFile(file, `
export const VISUAL_ACCOUNT_QUEUE_API = ${JSON.stringify(sessionApi)};
export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
export const VISUAL_ATTACHMENT_FILE_API = 'trelio.visual-attachment-file/v1';
export const VISUAL_AUTHENTICATION_DOCUMENT_API = ${JSON.stringify(documentApi)};
export function visualSessionBinding(env) {
  const { id, storageProfile } = JSON.parse(env.TRELIO_SKILL_ACCOUNT_JSON);
  return { scope: id, storageProfile };
}
export function runVisualSession({ env, ...request }) { return env.respond?.(request) ?? request; }
`);
  await writeFile(join(directory, 'trelio-workspace.mjs'), `
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export const resolveSkillVisualStorageDirectory = profile => join(${JSON.stringify(directory)}, profile || 'default');
export const readPrivateJsonFile = async file => {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
};
export const writePrivateJsonFile = (file, value) => writeFile(file, JSON.stringify(value));
`);
  await writeFile(join(directory, 'trelio-browser-session.mjs'), `
export const withBrowserAccountState = (_directory, action) => action();
`);
  await writeFile(join(directory, 'trelio-visual-bootstrap.mjs'), `
import { mkdir } from 'node:fs/promises';
export const prepareVisualPrivateDirectory = directory => mkdir(directory, { recursive: true });
`);
  const env = {
    respond,
    TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(file).href,
    TRELIO_SKILL_ID: '1c-enterprise', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"fixture"}',
  };
  const run = (args, override) => runOneC(args, { ...env, ...override });
  run.saved = async () => JSON.parse(await readFile(join(directory, 'default', 'visual-browser', 'fixture',
    'one-c-publication.json'), 'utf8'));
  return run;
}

test('publication and custom entry are canonical and reject argument-side credentials', async () => {
  for (const address of [
    'http://one-c.example.test/', 'https://user:password@one-c.example.test/',
    `${base}?ticket=opaque`, `${base}#session`, `${base}../other/`, `${base}%2fthing/`,
    'https://one-c.example.test/warehouse/ru_RU', 'https://one-c.example.test/warehouse//ru_RU/',
  ]) await assert.rejects(runOneC(['navigate', '--base', address], noHost), /ONE_C_COMMAND_INVALID/u);
  for (const entry of ['/warehouse-test/login', '/warehouse/ru_RU/../login', '/warehouse/ru_RU/auth?code=private',
    '/warehouse/ru_RU/%5cother', '//foreign.example.test/warehouse/ru_RU/login',
  ]) for (const flag of ['--entry', '--post-path'])
    await assert.rejects(runOneC(['authenticate', '--base', base, flag, entry], noHost), /ONE_C_COMMAND_INVALID/u);
  for (const operation of ['authenticate', 'credentials-setup'])
    await assert.rejects(runOneC([operation, '--base', base, '--password', 'not-an-argument'], noHost), /ONE_C_COMMAND_INVALID/u);
});

test('two publications on the same host have different bound routes and human setup labels', async t => {
  const run = await fixture(t);
  const first = await run(['credentials-setup', '--base', base]);
  const secondBase = 'https://one-c.example.test/sales/en_US/';
  const second = await run(['authenticate', '--base', secondBase, '--entry', '/sales/en_US/login.html',
    '--post-path', '/sales/en_US/session']);
  assert.deepEqual(first.origins, second.origins);
  assert.equal(first.presentation, 'hidden');
  assert.deepEqual(first.args, {});
  assert.equal(first.authentication.postSubmitTimeoutMs, 300_000);
  assert.equal(second.authentication.postSubmitTimeoutMs, 300_000);
  for (const [plan, address] of [[first, base], [second, secondBase]]) {
    const publication = new URL(address);
    // Both addresses can host the platform's mounted application. The
    // startup/error overlay at #surface never witnesses an authenticated UI.
    assert.deepEqual(plan.authentication.success, [
      new URL('mainform.html', publication).pathname, publication.pathname,
    ].map(documentPath => ({
      origin: publication.origin, documentPath,
      selector: 'body.main-form #mainSurface:has(> :not([hidden]))',
    })));
  }
  assert.deepEqual(new Set(first.authentication.steps.map(step => step.documentPath)),
    new Set(['/warehouse/ru_RU/', '/warehouse/ru_RU/authform.html']));
  assert.deepEqual(new Set(second.authentication.steps.map(step => step.documentPath)),
    new Set(['/sales/en_US/', '/sales/en_US/authform.html', '/sales/en_US/login.html']));
  assert.match(first.authentication.setup.paragraphs[0], /warehouse\/ru_RU/u);
  assert.ok(second.authentication.setup.paragraphs.some(paragraph => paragraph.includes('/sales/en_US/login.html')));
  assert.ok(second.authentication.setup.paragraphs.some(paragraph => paragraph.includes('/sales/en_US/session')));
  for (const path of ['/sales/en_US/', '/sales/en_US/login.html']) {
    const variants = second.authentication.steps.filter(step => step.documentPath === path);
    assert.equal(variants.length, 2);
    assert.ok(variants.every(step => step.protectedPasswordPost && step.postActionPath === '/sales/en_US/session'
      && step.fields.login && step.fields.password));
    assert.ok(variants.some(step => step.challenge.includes('input[type="password"]')));
  }
});

test('navigation, manual handoff and download keep the same signed browser policy', async t => {
  const run = await fixture(t);
  const commands = await runOneC(['commands'], noHost);
  assert.equal(commands.commands['download-attachment'].frameId, 'string');
  const navigate = await run(['navigate', '--base', base]);
  const setup = await run(['setup', '--base', base]);
  assert.deepEqual(navigate.args, { url: base });
  assert.deepEqual(setup.args, navigate.args);
  const alternate = await run(['navigate', '--base', base, '--entry', '/warehouse/ru_RU/sign-in.html']);
  assert.equal(alternate.args.url, `${base}sign-in.html`);
  const download = await run(['download-attachment', '--base', base, '--frameId',
    '00000000-0000-4000-8000-000000000001', '--x', '28', '--y', '32']);
  assert.equal(download.attachmentDownloads, true);
  // An opaque original such as MXL uses the same browser owner and adds no
  // separate CDN, origin or account to the reviewed download.
  assert.deepEqual(navigate.attachmentFilePolicy, { origins: [] });
  assert.deepEqual(download.attachmentFilePolicy, navigate.attachmentFilePolicy);
  assert.deepEqual(setup.attachmentFilePolicy, navigate.attachmentFilePolicy);
  assert.deepEqual(download.authentication, navigate.authentication);
  assert.deepEqual(download.authentication, setup.authentication);
  assert.equal(download.args.x, 28);
  assert.equal(download.args.url, undefined, 'file delivery accepts only a fresh visible control');
});

test('explicit sign-in continues only a positively observed login in the same application', async t => {
  const calls = [];
  const login = { state: 'error', reason: 'manual_control_active', authenticationDiagnostic: 'credential_form_visible' };
  let observed = login;
  const run = await fixture(t, { respond(request) {
    calls.push(request);
    if (request.operation === 'navigate') return observed;
    assert.equal(request.operation, 'authenticate');
    return { state: 'manual_input_required', reason: 'authentication_unknown' };
  } });
  const open = ['open-and-sign-in', '--base', base];
  assert.equal((await run(open)).loginDiagnostic.submission, 'unknown');
  assert.deepEqual(calls.map(call => call.operation), ['navigate', 'authenticate']);
  assert.equal(calls[0].args.url, base);
  assert.equal(calls[0].singleAccountSession, 'queue');
  assert.deepEqual(calls[0].authentication, calls[1].authentication);
  assert.deepEqual(calls[1].args, {});
  calls.length = 0;
  assert.deepEqual(await run(['navigate', '--base', base]), login);
  for (observed of [{ state: 'ready' }, { state: 'preparing' }, { state: 'error', reason: 'session_busy' },
    { state: 'error', reason: 'manual_control_active' }, { state: 'manual_input_required', reason: 'authentication_unknown' }])
    assert.deepEqual(await run(open), observed);
  assert.deepEqual(calls.map(call => call.operation), Array(6).fill('navigate'));
});

test('waiting for an account preserves position and never submits credentials on its own', async t => {
  const calls = [];
  const queued = { state: 'preparing', reason: 'session_queued', queuePosition: 2 };
  const login = { state: 'error', reason: 'manual_control_active', authenticationDiagnostic: 'credential_form_visible' };
  const run = await fixture(t, { respond({ operation, singleAccountSession }) {
    assert.equal(singleAccountSession, 'queue');
    calls.push(operation);
    return operation === 'wait' ? login : operation === 'close' ? { state: 'closed' } : queued;
  } });
  const invoke = command => run([command, '--base', base]);
  assert.deepEqual(await invoke('open-and-sign-in'), queued);
  assert.deepEqual(await invoke('status'), queued);
  assert.deepEqual(await invoke('wait'), login);
  assert.equal((await invoke('close')).state, 'closed');
  assert.deepEqual(calls, ['navigate', 'status', 'wait', 'close']);
});

test('one application per account stays opt-in across the full browser lifecycle', async t => {
  const calls = [];
  const run = await fixture(t, { respond({ operation, singleAccountSession }) {
    assert.equal(singleAccountSession, 'queue');
    calls.push(operation);
    // Keep the original refusal and never fall back to another login,
    // a different account or closing an occupied browser.
    return operation === 'navigate' ? { state: 'error', reason: 'session_busy' } : { state: 'closed' };
  } });
  assert.deepEqual(await run(['navigate', '--base', base]), { state: 'error', reason: 'session_busy' });
  assert.deepEqual(calls, ['navigate']);
  for (const command of ['credentials-status', 'setup', 'ready', 'status', 'wait', 'screenshot', 'close'])
    await run([command, '--base', base]);
  assert.deepEqual(calls, ['navigate', 'credentials-status', 'setup', 'ready', 'status', 'wait', 'screenshot', 'close']);
  const older = await fixture(t, { sessionApi: '', respond() { assert.fail('must not launch on an older host'); } });
  await assert.rejects(older(['navigate', '--base', base]), /ONE_C_HOST_UPGRADE_REQUIRED/u);
});

test('an existing pair restores the complete verified publication across commands and chats', async t => {
  const entry = '/warehouse/ru_RU/login.html', postPath = '/warehouse/ru_RU/session';
  const flags = ['--base', base, '--entry', entry, '--post-path', postPath];
  const calls = [];
  const run = await fixture(t, { respond(request) {
    calls.push(request.operation);
    if (request.operation === 'credentials-status' || request.operation === 'wait')
      return { state: calls.length === 1 ? 'preparing' : 'saved_unverified', reason: 'none' };
    if (request.operation === 'credentials-forget') return { state: 'not_configured', reason: 'none' };
    return request;
  } });
  assert.deepEqual(await run(['credentials-status']), {
    schemaVersion: 1, state: 'publication_required', code: 'ONE_C_PUBLICATION_REQUIRED',
  });
  assert.equal((await run(['credentials-status', ...flags])).state, 'preparing');
  assert.equal((await run(['navigate'])).code, 'ONE_C_PUBLICATION_REQUIRED');
  await run(['wait', ...flags]);
  assert.deepEqual(calls, ['credentials-status', 'wait', 'credentials-status']);
  assert.deepEqual(await run.saved(), { schemaVersion: 1, base, entry, postPath });
  const next = await run(['navigate'], { TRELIO_SKILL_ACCOUNT_JSON: '{"id":"fixture","name":"Renamed"}' });
  assert.equal(next.args.url, new URL(entry, base).href);
  assert.deepEqual((await run(['authenticate'])).authentication, (await run(['authenticate', ...flags])).authentication);
  await assert.rejects(run(['credentials-setup']), /ONE_C_COMMAND_INVALID/u);
  await assert.rejects(run(['navigate', '--entry', entry]), /ONE_C_COMMAND_INVALID/u);
  for (const account of [{ id: 'different', comment: base }, { id: 'fixture', storageProfile: 'other' }])
    assert.equal((await run(['navigate'], { TRELIO_SKILL_ACCOUNT_JSON: JSON.stringify(account) })).code, 'ONE_C_PUBLICATION_REQUIRED');
  await run(['credentials-forget']);
  assert.equal((await run(['navigate'])).code, 'ONE_C_PUBLICATION_REQUIRED');
});

test('a shorter URL, generic snapshot or unverified session cannot replace the account route', async t => {
  const short = 'https://one-c.example.test/warehouse/';
  const calls = [];
  let observation = { state: 'saved_unverified', reason: 'none' };
  const run = await fixture(t, { respond(request) {
    calls.push(request.operation);
    if (request.operation === 'wait') return { state: 'saved_unverified', reason: 'none', hasStoredSession: true };
    if (request.operation === 'status') return { state: 'saved_unverified', reason: 'none', sessionId: 'fixture' };
    return request.operation === 'credentials-status' ? observation : request;
  } });
  await run(['credentials-status', '--base', base]);
  await run(['wait', '--base', short]);
  assert.deepEqual(calls, ['credentials-status', 'wait']);
  for (const reason of ['authentication_setup_required', 'storage_unavailable', 'observation_mode_mismatch']) {
    observation = { state: 'error', reason };
    assert.deepEqual(await run(['credentials-status', '--base', short]), observation);
    await run(['status', '--base', short]);
    assert.equal((await run(['navigate'])).args.url, base);
  }
  observation = { state: 'saved_unverified', reason: 'none', sessionId: 'busy' };
  await run(['credentials-status', '--base', short]);
  assert.equal((await run(['navigate'])).args.url, base);
  assert.equal((await run(['navigate', '--base', short])).args.url, short);
  assert.equal(calls.includes('authenticate'), false);
  assert.equal(calls.includes('setup'), false);
});

test('a late status from a second chat preserves a newer verified route', async t => {
  const fresh = 'https://one-c.example.test/sales/';
  let first = true;
  const run = await fixture(t, { async respond(request) {
    if (request.operation !== 'credentials-status') return request;
    if (first) {
      first = false;
      await run(['credentials-status', '--base', fresh]);
    }
    return { state: 'saved_unverified', reason: 'none' };
  } });
  await run(['credentials-status', '--base', base]);
  assert.equal((await run(['navigate'])).args.url, fresh);
});

test('unbound accounts and older hosts fail before browser or credential I/O', async t => {
  const current = await fixture(t), old = await fixture(t, { documentApi: '' });
  await assert.rejects(current(['authenticate', '--base', base], { TRELIO_SKILL_ACCOUNT_JSON: '' }), /ONE_C_ACCOUNT_REQUIRED/u);
  await assert.rejects(current(['credentials-setup', '--base', base], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' }), /ONE_C_ACCOUNT_REQUIRED/u);
  await assert.rejects(old(['authenticate', '--base', base]), /ONE_C_HOST_UPGRADE_REQUIRED/u);
});

test('one sign-in attempt keeps its stage on wait and status without another browser action', async t => {
  const calls = [];
  const sessionId = '00000000-0000-4000-8000-000000000002';
  const preparing = { kind: 'trelio.visual-browser/v1', state: 'preparing', reason: 'none', sessionId };
  let outcome;
  const run = await fixture(t, { respond({ operation, authentication }) {
    calls.push(operation);
    // The pre-input diagnosis depends on the entire signed recipe being
    // password-only. A future mail or OTP step needs its own interpretation.
    for (const step of authentication.steps) {
      assert.equal(step.protectedPasswordPost, true);
      assert.deepEqual(Object.keys(step.fields).sort(), ['login', 'password']);
    }
    return operation === 'authenticate' ? preparing : outcome;
  } });
  for (const [reason, stage, submission] of [
    ['authentication_required', 'form_not_recognized', 'not_attempted'],
    ['authentication_timeout', 'workspace_timeout', 'click_confirmed'],
    ['authentication_unknown', 'outcome_unknown', 'unknown'],
  ]) {
    outcome = { ...preparing, state: 'manual_input_required', reason, hasStoredSession: true };
    calls.length = 0;
    assert.deepEqual(await run(['authenticate', '--base', base]), preparing);
    const result = await run(['wait', '--base', base]);
    assert.deepEqual(result, { schemaVersion: 1, state: outcome.state, reason, sessionId, hasStoredSession: true,
      loginDiagnostic: { stage, submission } });
    assert.deepEqual(await run(['status', '--base', base]), result);
    assert.deepEqual(calls, ['authenticate', 'wait', 'status']);
  }
});

test('normal visual results, unrelated failures and the manual observation gate stay native', async t => {
  const run = await fixture(t);
  for (const [operation, state, reason] of [
    ['wait', 'saved_unverified', 'none'], ['status', 'manual_input_required', 'none'],
    ['status', 'manual_input_required', 'authentication_setup_required'],
    ['status', 'error', 'storage_unavailable'], ['screenshot', 'error', 'manual_control_active'],
    ['wait', 'error', 'authentication_required'], ['ready', 'manual_input_required', 'authentication_required'],
  ]) {
    const native = { kind: 'trelio.visual-browser/v1', state, reason };
    assert.deepEqual(await run([operation, '--base', base], { respond: () => native }), native);
  }
});

test('CLI returns a closed provider receipt without page details on the first probe refusal', async t => {
  // Run the actual entry point. The bridge rejects additional fields on a
  // native visual envelope, so check the serialized provider output exactly.
  const dir = await mkdtemp(join(tmpdir(), 'one-c-probe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'host.mjs');
  await writeFile(file, `
export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
export const VISUAL_ATTACHMENT_FILE_API = 'trelio.visual-attachment-file/v1';
export const VISUAL_AUTHENTICATION_DOCUMENT_API = 'trelio.protected-browser-auth-document/v1';
export const VISUAL_ACCOUNT_QUEUE_API = 'trelio.visual-account-queue/v1';
export function visualSessionBinding() {}
export function runVisualSession() {
  return { kind: 'trelio.visual-browser/v1', state: 'manual_input_required',
    reason: 'authentication_required', extra: 'private-page-marker' };
}`);
  const script = fileURLToPath(new URL('../scripts/trelio-1c-enterprise.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [script, 'authenticate', '--base', base], {
    encoding: 'utf8', env: { ...process.env, TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(file).href,
      TRELIO_SKILL_ID: '1c-enterprise', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"fixture"}' },
  });
  assert.deepEqual(JSON.parse(output), { schemaVersion: 1, state: 'manual_input_required',
    reason: 'authentication_required', loginDiagnostic: { stage: 'form_not_recognized', submission: 'not_attempted' } });
});
