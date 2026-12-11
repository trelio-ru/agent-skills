import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { normalizeCatalogRequirements } from '../../tools/catalog-requirements.mjs';
import { readAgentSkillSourceMetadata } from '../../tools/skill-source-metadata.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const frame = ['--frameId', 'a54bfaaf-b33e-4b1b-9087-72106d74552c'];
const point = [...frame, '--x', '0', '--y', '42'];
const xy = { frameId: frame[1], x: 0, y: 42 };
const url = 'https://www.booking.com/hotel/xx/synthetic-stay.ru.html';
const status = (state, reason = 'none') => ({ kind: 'trelio.visual-browser/v1', state, reason });
const page = { kind: 'trelio.browser-text/v1', state: 'ready', verifiedDocumentUrl: url,
  title: 'Synthetic stay', text: 'Две ночи', nextOffset: 6000, scanLimited: true };

// Exercise the package, not a separate test dispatcher. There is no browser
// here. URLs are inert strings and the only imported host records calls.
// Each test has a separate module instance so a failed operation cannot
// consume another test's queued responses.
async function fixture(t, { without = '' } = {}) {
  const built = buildRuntimePackage(root);
  const pkg = JSON.parse(built.packageBytes);
  const dir = await mkdtemp(path.join(tmpdir(), 'booking-web-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of pkg.files) {
    await writeFile(path.join(dir, file.path), Buffer.from(file.contentBase64, 'base64'));
  }
  const entry = path.join(dir, pkg.entrypoint.path);
  const hostUrl = pathToFileURL(path.join(dir, 'fixture.mjs'));
  const markers = ['presentation', 'semantic-controls', 'exact-document-read', 'file-upload', 'attachment-file', 'audio-download'];
  const exports = markers.filter(name => name !== without).map(name =>
    "export const VISUAL_" + name.replaceAll('-', '_').toUpperCase() + "_API = 'trelio.visual-" + name + "/v1';");
  await writeFile(hostUrl, exports.join('\n') + `
    export const calls = [], replies = [];
    export function runVisualSession({ env, ...call }) {
      calls.push(call);
      if (env.THROW_NATIVE) throw new Error('synthetic private URL ' + call.args.url);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? call;
    }
  `);
  await writeFile(path.join(dir, 'trelio-browser-session.mjs'), `
    import { text } from 'node:stream/consumers';
    export const readSkillBrowserText = text;
    export async function readSkillInput(stream) { return JSON.parse(await text(stream)); }
  `);
  const { calls, replies } = await import(hostUrl);
  const { runBooking, executeBooking } = await import(pathToFileURL(entry));
  const guest = { TRELIO_SKILL_ID: 'booking-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl.href,
    TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' };
  const personal = { ...guest, TRELIO_SKILL_VISUAL_GUEST_PROFILE: undefined, TRELIO_SKILL_ACCOUNT_JSON: '{"id":"synthetic"}' };
  const run = (argv, input, env = guest) => runBooking(argv, env, Readable.from(input === undefined ? [] : [Buffer.from(input)]));
  const execute = (argv, env = guest, data) => executeBooking(argv, env,
    Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []));
  const typed = (argv, data) => run([...argv, '--input-stdin'], JSON.stringify(data));
  const cli = (argv, env, input) => spawnSync(process.execPath, [entry, ...argv], {
    env: { SystemRoot: process.env.SystemRoot, ...env }, encoding: 'utf8', input, timeout: 15_000,
  });
  return { built, pkg, dir, calls, replies, guest, personal, run, typed, cli, execute };
}

test('cold discovery, catalog and signed input declarations match the materialized CLI', async t => {
  const { built, pkg, cli, dir, calls } = await fixture(t);
  assert.deepEqual(buildRuntimePackage(root).packageBytes, built.packageBytes);
  assert.deepEqual(pkg.skill, { id: 'booking-web', runtimeVersion: '1.0.0' });
  assert.equal(pkg.browserSession.sessionClass, 'protected-snapshot');
  assert.equal(pkg.browserSession.manualAssist, true);
  const metadata = readAgentSkillSourceMetadata(await readFile(path.join(root, 'SKILL.md'), 'utf8'), pkg.skill.id);
  assert.equal(metadata.title, 'Booking.com');
  const requirements = normalizeCatalogRequirements(JSON.parse(await readFile(path.join(root, 'catalog-requirements.json'), 'utf8')));
  assert.equal(requirements.personalAccount, 'optional');
  const cold = argv => {
    const result = cli([argv], { TRELIO_VISUAL_SESSION_MODULE_URL: 'file:///must-not-import.mjs' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(cold('__trelio_accounts_import'), { schemaVersion: 1, accounts: [] });
  const doctor = cold('doctor');
  assert.equal(doctor.minimumHostVersion, built.minimumHostVersion);
  assert.equal(doctor.runtimeVersion, pkg.skill.runtimeVersion);
  assert.equal(doctor.accountSelected, false);
  const declaration = cold('commands');
  assert.deepEqual(declaration.browserText, ['type-text']);
  for (const marker of ['trelio-visual-guest-profile.json', 'trelio-browser-text-input.json']) {
    assert.equal((await readFile(path.join(dir, marker), 'utf8')).trim(), '{"schemaVersion":1}');
  }
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'trelio-skill-input.json'), 'utf8')), {
    schemaVersion: 1, commands: Object.keys(declaration.skillInput).map(name => ({ prefix: [name], kind: 'json' })),
  });
  assert.deepEqual(calls, []);
});

test('a diagnostic script on stdin can import the packaged module without launching its CLI', async t => {
  const { dir, pkg } = await fixture(t);
  const entry = pathToFileURL(path.join(dir, pkg.entrypoint.path));
  // A stdin script has no filesystem path. A mistaken CLI launch here would
  // parse the diagnostic script's arguments as a browser command.
  const result = spawnSync(process.execPath, ['--input-type=module', '-', entry.href], {
    input: `const { runBooking } = await import(process.argv[2]);
      console.log((await runBooking(['doctor'], {})).runtimeVersion);`,
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), pkg.skill.runtimeVersion);
});

test('guest browsing and personal setup use separate identities and the same protected worker policy', async t => {
  const { run, guest, personal, calls, replies } = await fixture(t);
  for (const operation of ['setup', 'disconnect']) {
    await assert.rejects(run([operation]), /BOOKING_PERSONAL_ACCOUNT_REQUIRED/);
  }
  await assert.rejects(run(['open'], undefined, { ...guest, TRELIO_SKILL_ID: 'avito' }), /BOOKING_HOST_REQUIRED/);
  assert.equal(calls.length, 0);
  const opened = await run(['open']);
  assert.deepEqual(opened, {
    origins: ['https://www.booking.com', 'https://booking.com'], domains: ['booking.com'],
    externalNavigation: true, observationMode: 'text', semanticControls: true, presentation: 'hidden',
    attachmentDownloads: true, audioDownloads: true, fileUploads: true,
    operation: 'navigate', args: { url: 'https://www.booking.com/' },
  });
  await run(['close']);
  assert.deepEqual(await run(['setup'], undefined, personal), { ...opened, operation: 'setup' });
  for (const [operation, state] of [['show-login', 'manual_input_required'], ['wait', 'manual_input_required'],
    ['ready', 'saved_unverified'], ['status', 'saved_unverified']]) {
    replies.push(status(state));
    assert.deepEqual(await run([operation], undefined, personal), status(state));
  }
  assert.deepEqual(calls.map(call => call.operation), ['navigate', 'close', 'setup', 'show-login', 'wait', 'ready', 'status']);
});

test('search retains typed text, UI selection, pacing and result review in the original worker', async t => {
  const { run, typed, calls, replies } = await fixture(t);
  const text = 'Санкт-Петербург & область';
  assert.deepEqual((await run(['type-text', ...frame], text)).args, { frameId: frame[1], text });
  const select = await run(['select-option', ...point, '--optionIndex', '3', '--optionLabel', '2 года']);
  assert.deepEqual(select.args, { ...xy, optionIndex: 3, optionLabel: '2 года' });
  const submit = await run(['submit-search', ...point]);
  assert.equal(submit.operation, 'submit');
  assert.deepEqual(submit.args, { action: 'click', ...xy });
  replies.push(status('error', 'request_not_reviewed'));
  assert.equal((await run(['submit-search', ...frame])).reason, 'request_not_reviewed');
  assert.deepEqual(calls.at(-1).args, { action: 'key', frameId: frame[1], key: 'Enter' });
  const read = await run(['read-text', '--offset', '6000', '--controlQuery', 'Отмена', '--controlOffset', '40']);
  assert.deepEqual(read.args, { offset: 6000, controlQuery: 'Отмена', controlOffset: 40 });
  assert.equal((await run(['search-ready', ...frame])).operation, 'request-ready');
  const stay = url + '?checkin=2030-01-13&checkout=2030-01-15&group_adults=2#availability';
  assert.deepEqual((await typed(['navigate'], { url: stay })).args, { url: stay });
  assert.deepEqual(calls.map(c => c.operation), ['type-text', 'select-option', 'submit', 'submit', 'read-text', 'request-ready', 'navigate']);
});

test('exact reading waits for a cold browser once and continues without navigation, including offset zero', async t => {
  const { typed, calls, replies } = await fixture(t);
  const read = (...flags) => typed(['read-property', ...flags], { url });
  replies.push(status('preparing'), status('ready'), { ...page, controls: ['unrelated'] });
  assert.deepEqual(await read(), { schemaVersion: 1, state: 'observed', propertyUrl: url,
    title: page.title, text: page.text, nextOffset: 6000, scanLimited: true });
  replies.push({ ...page, text: 'Ещё часть', nextOffset: null });
  assert.equal((await read('--offset', '6000')).nextOffset, null);
  replies.push(page);
  await read('--offset', '0');
  assert.deepEqual(calls.map(({ operation, args }) => [operation, args]), [
    ['navigate', { url, expectedDocumentUrl: url }], ['wait', {}],
    ...[0, 6000, 0].map(offset => ['read-text', { offset, expectedDocumentUrl: url }]),
  ]);
});

test('a redirect, login, incomplete startup or stale page never establishes a usable property observation', async t => {
  const { typed, replies, calls } = await fixture(t);
  const read = () => typed(['read-property'], { url });
  for (const reply of [status('error', 'stale_frame'), status('manual_input_required'), status('preparing')]) {
    replies.push(status('preparing'), reply);
    assert.deepEqual(await read(), reply);
  }
  assert.deepEqual(calls.map(call => call.operation), Array(3).fill(['navigate', 'wait']).flat());
  for (const reply of [{ ...page, verifiedDocumentUrl: url + '/other', text: 'unrelated' },
    { ...page, nextOffset: 0 }, status('ready')]) {
    replies.push(reply);
    await assert.rejects(read(), /BOOKING_PROPERTY_UNVERIFIED/);
  }
  const before = calls.length;
  for (const value of [url + '?checkin=2030-01-01', url + '#details', url.replace('.com/', '.com.example/'),
    url.replace('www.', 'user@www.'), url.replace('/hotel/', '/account/'), url.replace('/hotel/', '/other/../hotel/')]) {
    await assert.rejects(typed(['read-property'], { url: value }), /BOOKING_COMMAND_INVALID/);
  }
  assert.equal(calls.length, before);
});

test('file controls stay tied to one frame and unknown outcomes never repeat a click', async t => {
  const { run, typed, calls, replies, dir } = await fixture(t);
  const files = [path.join(dir, 'synthetic document.pdf')];
  assert.deepEqual((await typed(['upload-files', ...point], { files })).args, { ...xy, files });
  for (const operation of ['download-attachment', 'download-audio']) {
    replies.push(status('error', 'operation_failed'));
    assert.equal((await run([operation, ...point])).reason, 'operation_failed');
    assert.deepEqual(calls.at(-1).args, xy);
  }
  replies.push(new Error('lost response'));
  await assert.rejects(run(['click', ...point]), /lost response/);
  assert.deepEqual(calls.map(c => c.operation), ['upload-files', 'download-attachment', 'download-audio', 'click']);
});

test('invalid flags and typed overrides fail before dispatch, and native errors are redacted by the CLI', async t => {
  const { run, typed, calls, guest, cli } = await fixture(t);
  for (const args of [['evaluate'], ['click', '--selector', '#pay'], ['setup', '--url', url],
    ['navigate', '--url', url], ['type-text', ...frame, '--text', 'private'], ['submit-search', ...frame, '--x', '1'],
    ['key', ...frame, '--key', 'Enter', '--key', 'Tab'], ['read-text', '--includeControls', 'maybe'],
    ['click', ...frame, '--x', '1.5', '--y', '0'], ['download-attachment', ...point, '--url', url],
    ['__trelio_accounts_import', '--extra'], ['read-property', '--offset', '3', '--input-stdin', '--extra']]) {
    await assert.rejects(run(args), /BOOKING_COMMAND_INVALID/);
  }
  await assert.rejects(typed(['navigate'], { url, operation: 'setup' }), /BOOKING_COMMAND_INVALID/);
  await assert.rejects(typed(['upload-files', ...point], { files: [], x: 1 }), /BOOKING_COMMAND_INVALID/);
  assert.equal(calls.length, 0);
  const result = cli(['navigate', '--input-stdin'], { ...guest, THROW_NATIVE: '1' }, JSON.stringify({ url }));
  assert.equal(result.status, 1);
  assert.equal(result.stderr, '');
  const failure = JSON.parse(result.stdout);
  assert.equal(failure.code, 'BOOKING_RUNTIME_FAILED');
  assert.equal(failure.diagnostic.stage, 'request');
  assert.doesNotMatch(result.stdout, /private|booking\.com|synthetic-stay|file:\/\//u);
});

test('diagnostics distinguish local refusal, denied access and a failed page without exporting raw evidence', async t => {
  const { execute, guest, replies, calls } = await fixture(t);
  const cold = await execute(['doctor']);
  assert.equal(cold.connection, 'not_checked');
  assert.equal(cold.network, 'not_checked');
  const missing = await execute(['click', ...point], { ...guest, TRELIO_VISUAL_SESSION_MODULE_URL: 'file:///missing-host.mjs' });
  assert.equal(missing.code, 'BOOKING_HOST_REQUIRED');
  assert.equal(missing.diagnostic.outcome, 'not_dispatched');
  assert.equal(missing.diagnostic.operationKind, 'write');
  assert.equal((await execute(['private argument'])).diagnostic.operation, 'unknown');
  assert.equal(calls.length, 0);
  for (const httpStatus of [401, 403, 503]) {
    replies.push({ ...status('error', 'http_document_failure'), httpStatus, origin: url, private: 'sensitive' });
    const failure = await execute(['read-text'], { ...guest, TRELIO_HOST_RUNTIME_VERSION: '3.40.13' });
    const { diagnostic } = failure;
    assert.equal(diagnostic.contract, 'trelio.skill-diagnostic/v1');
    assert.equal(diagnostic.versions.host, '3.40.13');
    assert.equal(diagnostic.category, httpStatus === 503 ? 'provider' : 'access');
    assert.deepEqual(diagnostic.evidence, { httpStatus });
    assert.equal(diagnostic.outcome, 'confirmed_failed');
    assert.doesNotMatch(JSON.stringify(failure), /booking\.com|sensitive/u);
  }
  // The host requesting manual sign-in is actionable, not evidence that
  // restoring the personal profile or renewing a session succeeded.
  const login = status('manual_input_required', 'authentication_required');
  replies.push(login, status('error', 'session_closed'));
  assert.deepEqual(await execute(['status']), login);
  assert.equal((await execute(['status'])).reason, 'session_closed');
});

test('lost or malformed write replies never authorize replay or expose a booking link', async t => {
  const { execute, replies, calls, guest } = await fixture(t);
  const timeout = Object.assign(new Error(url), { code: 'ETIMEDOUT' });
  for (const reply of [timeout, new Error('BOOKING_COMMAND_INVALID'), status('error', 'browser_process_lost'),
    { ...status('error', url), httpStatus: 200 }, { result: url }, { ...status('error'), httpStatus: 500 }]) {
    replies.push(reply);
    const before = calls.length;
    const failure = await execute(['click', ...point], { ...guest, TRELIO_HOST_RUNTIME_VERSION: url });
    assert.equal(calls.length, before + 1);
    assert.equal(failure.diagnostic.operationKind, 'write');
    assert.equal(failure.diagnostic.outcome, 'unknown');
    assert.equal(failure.diagnostic.recovery.retry, 'forbidden');
    assert.equal(failure.diagnostic.recovery.action, 'read_status');
    assert.equal(failure.diagnostic.versions.host, null);
    assert.equal(failure.diagnostic.evidence.timedOut, reply === timeout ? true : undefined);
    assert.ok(JSON.stringify(failure).length < 1024);
    assert.doesNotMatch(JSON.stringify(failure), /booking\.com|synthetic-stay/u);
  }
  replies.push(status('error', 'stale_frame'), { ...page, verifiedDocumentUrl: url + '/other' }, page);
  assert.equal((await execute(['key', ...frame, '--key', 'Enter'])).diagnostic.outcome, 'not_dispatched');
  const read = () => execute(['read-property', '--input-stdin'], guest, { url });
  assert.equal((await read()).diagnostic.stage, 'verification');
  assert.equal((await read()).state, 'observed');
  for (const kind of ['trelio.browser-text/v1', 'trelio.visual-browser/v1', 'trelio.browser-file/v1']) {
    const success = { kind, state: 'ready', reason: 'none' };
    replies.push(success);
    assert.deepEqual(await execute(['read-text']), success);
  }
});

test('missing exact-read support refuses before navigation and leaves normal cleanup available', async t => {
  const { typed, run, calls } = await fixture(t, { without: 'exact-document-read' });
  await assert.rejects(typed(['read-property'], { url }), /BOOKING_HOST_UPGRADE_REQUIRED/);
  assert.equal(calls.length, 0);
  assert.equal((await run(['close'])).operation, 'close');
});
