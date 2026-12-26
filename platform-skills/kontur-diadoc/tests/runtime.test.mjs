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
// Exercise the package, not a separate test dispatcher. There is no browser
// here. URLs are inert strings and the only imported host records calls.
// Each test has a separate module instance so a failed operation cannot
// consume another test's queued responses.
async function fixture(t, { without = '' } = {}) {
  const built = buildRuntimePackage(root);
  const pkg = JSON.parse(built.packageBytes);
  const dir = await mkdtemp(path.join(tmpdir(), 'kontur-diadoc-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const file of pkg.files) {
    await writeFile(path.join(dir, file.path), Buffer.from(file.contentBase64, 'base64'));
  }
  const entry = path.join(dir, pkg.entrypoint.path);
  const hostUrl = pathToFileURL(path.join(dir, 'fixture.mjs'));
  const markers = [
    'presentation',
    'semantic-controls',
    'exact-document-read',
    'file-upload',
    'attachment-file',
    'audio-download',
  ];
  const exports = markers
    .filter((name) => name !== without)
    .map(
      (name) =>
        'export const VISUAL_' +
        name.replaceAll('-', '_').toUpperCase() +
        "_API = 'trelio.visual-" +
        name +
        "/v1';",
    );
  await writeFile(
    hostUrl,
    exports.join('\n') +
      `
    export const calls = [], replies = [];
    export function runVisualSession({ env, ...call }) {
      calls.push(call);
      if (env.THROW_NATIVE) throw new Error('synthetic private URL ' + call.args.url);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply ?? call;
    }
  `,
  );
  await writeFile(
    path.join(dir, 'trelio-browser-session.mjs'),
    `
    import { text } from 'node:stream/consumers';
    export const readSkillBrowserText = text;
    export async function readSkillInput(stream) { return JSON.parse(await text(stream)); }
  `,
  );
  const { calls, replies } = await import(hostUrl);
  const { runProvider, executeProvider } = await import(pathToFileURL(entry));
  const guest = {
    TRELIO_SKILL_ID: 'kontur-diadoc',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl.href,
    TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1',
  };
  const personal = {
    ...guest,
    TRELIO_SKILL_VISUAL_GUEST_PROFILE: undefined,
    TRELIO_SKILL_ACCOUNT_JSON: '{"id":"synthetic"}',
  };
  const run = (argv, input, env = guest) =>
    runProvider(argv, env, Readable.from(input === undefined ? [] : [Buffer.from(input)]));
  const execute = (argv, env = guest, data) =>
    executeProvider(argv, env, Readable.from(data ? [Buffer.from(JSON.stringify(data))] : []));
  const typed = (argv, data) => run([...argv, '--input-stdin'], JSON.stringify(data));
  const cli = (argv, env, input) =>
    spawnSync(process.execPath, [entry, ...argv], {
      env: { SystemRoot: process.env.SystemRoot, ...env },
      encoding: 'utf8',
      input,
      timeout: 15_000,
    });
  return { built, pkg, dir, calls, replies, guest, personal, run, typed, cli, execute };
}

test('package, discovery, catalog and local observations', async (t) => {
  const { built, pkg, cli, calls, guest, personal, execute } = await fixture(t);
  // The host checks the signed bytes before it dispatches a command.
  // Parsing and comparing objects would miss extra indentation inside
  // either marker, which disables guest selection or private text input.
  for (const name of ['trelio-visual-guest-profile.json', 'trelio-browser-text-input.json']) {
    const marker = pkg.files.find((file) => file.path === name);
    assert.equal(Buffer.from(marker.contentBase64, 'base64').toString().trim(), '{"schemaVersion":1}');
  }
  assert.deepEqual(await execute(['analyze', '--input-stdin'], guest, sample), analyze(sample));
  assert.deepEqual(buildRuntimePackage(root).packageBytes, built.packageBytes);
  assert.deepEqual(pkg.skill, { id: 'kontur-diadoc', runtimeVersion: '1.1.0' });
  const metadata = readAgentSkillSourceMetadata(
    await readFile(path.join(root, 'SKILL.md'), 'utf8'),
    pkg.skill.id,
  );
  assert.equal(metadata.title, 'Контур.Диадок');
  const requirements = normalizeCatalogRequirements(
    JSON.parse(await readFile(path.join(root, 'catalog-requirements.json'), 'utf8')),
  );
  assert.equal(requirements.personalAccount, 'required');
  for (const arg of ['commands', 'doctor', '__trelio_accounts_import'])
    assert.equal(cli([arg], {}).status, 0);
  assert.deepEqual(await execute(['analyze', '--input-stdin'], personal, sample), analyze(sample));
  assert.equal(
    (await execute(['analyze', '--input-stdin'], personal, {})).diagnostic.outcome,
    'not_dispatched',
  );
  assert.equal(calls.length, 0);
});

test('service boundary, private input and ambiguous writes', async (t) => {
  const { run, calls, replies, execute, guest, personal } = await fixture(t);
  // A local calculation may use the guest selector. Opening the
  // personal cabinet still requires its own selected account.
  await assert.rejects(run(['open'], undefined, guest), /PERSONAL_ACCOUNT_REQUIRED/);
  await assert.rejects(run(['setup']));
  await run(['open'], undefined, personal);
  assert.equal(calls[0].args.url, 'https://diadoc.kontur.ru/');
  assert.equal(
    (await execute(['navigate', '--input-stdin'], personal, { url: 'https://other.invalid/' })).diagnostic
      .outcome,
    'not_dispatched',
  );
  assert.equal(calls.length, 1);
  await run(['type-text', ...frame], 'фрагмент', personal);
  assert.equal(calls[1].args.text, 'фрагмент');
  replies.push(new Error('private failure'));
  const result = await execute(['click', ...point], personal);
  assert.deepEqual(calls[2].args, xy);
  assert.equal(result.diagnostic.outcome, 'unknown');
  assert.equal(result.diagnostic.recovery.retry, 'forbidden');
  assert.doesNotMatch(JSON.stringify(result), /private failure/);
});

import { analyze } from '../scripts/analysis.mjs';
const sample = {
  payments: [
    {
      id: 'p1',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref1',
      period: 'May',
      advance: false,
      amount: 10000,
    },
    {
      id: 'p2',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref2',
      period: 'May',
      advance: false,
      amount: 10000,
    },
    {
      id: 'p3',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref3',
      period: 'May',
      advance: false,
      amount: 5000,
    },
    {
      id: 'p4',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref4',
      period: 'May',
      advance: true,
      amount: 10000,
    },
    {
      id: 'p5',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref5',
      period: 'May',
      advance: false,
      amount: 10000,
    },
    {
      id: 'p6',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref6',
      period: 'May',
      advance: false,
      amount: 10000,
    },
  ],
  documents: [
    {
      id: 'd0',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref1',
      period: 'May',
      status: 'signed',
      amount: 10000,
    },
    {
      id: 'd1',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref2',
      period: 'May',
      status: 'pending',
      amount: 10000,
    },
    {
      id: 'd2',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref3',
      period: 'May',
      status: 'signed',
      amount: 10000,
    },
    {
      id: 'd3',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref6',
      period: 'May',
      status: 'signed',
      amount: 10000,
    },
    {
      id: 'd4',
      org: 'A',
      party: 'B',
      currency: 'RUB',
      basis: 'ref6',
      period: 'May',
      status: 'signed',
      amount: 10000,
    },
  ],
};

test('reconcile the requested scenario and isolate uncertain evidence', () => {
  const data = structuredClone(sample);
  const result = analyze(data);
  assert.deepEqual(
    result.rows.map((r) => r.state),
    ['matched', 'pending', 'partial_payment', 'advance', 'not_found', 'ambiguous'],
  );
  data.payments[0].basis = null;
  assert.equal(analyze(data).rows[0].state, 'ambiguous');
});

test('changed layout requires fresh coordinates on the same page', async (t) => {
  const { calls, replies, execute, personal } = await fixture(t);
  const newFrame = 'f481686e-c0f0-4615-a16e-423be2b440de';
  replies.push(
    { kind: 'trelio.visual-browser/v1', state: 'error', reason: 'stale_frame' },
    { kind: 'trelio.browser-text/v1', state: 'ready', frameId: newFrame, controls: [{ x: 40, y: 77 }] },
    { kind: 'trelio.visual-browser/v1', state: 'ready' },
  );
  const stale = await execute(['click', ...point], personal);
  assert.equal(stale.diagnostic.outcome, 'not_dispatched');
  const fresh = await execute(['read-text'], personal);
  const [{ x, y }] = fresh.controls;
  await execute(['click', '--frameId', fresh.frameId, '--x', String(x), '--y', String(y)], personal);
  assert.deepEqual(
    calls.map((c) => c.operation),
    ['click', 'read-text', 'click'],
  );
  assert.deepEqual(calls[2].args, { frameId: newFrame, x, y });
});
