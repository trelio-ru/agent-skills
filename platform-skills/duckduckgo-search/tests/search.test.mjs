import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertSearchScroll } from '../../../scripts/test-support/search-scroll.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { run } from '../duckduckgo-search.mjs';

const root = new URL('../', import.meta.url);
const searchPage = 'https://duckduckgo.com/';
const skillId = 'duckduckgo-search';
const frameId = 'c0e0add2-aa03-46e6-8520-ff969d6cd56a';

async function fixture(t) {
  const local = await fs.mkdtemp(path.join(tmpdir(), 'public-search-test-'));
  t.after(() => fs.rm(local, { recursive: true, force: true }));
  const host = path.join(local, 'host.mjs');
  await fs.writeFile(host, `
    export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
    export const VISUAL_EXTERNAL_NAVIGATION_API = 'trelio.visual-external-navigation/v1';
    export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
    export function runVisualSession({ env, ...request }) {
      if (request.args.url?.startsWith('file:')) return { state: 'error', reason: 'navigation_blocked' };
      return request;
    }
  `);
  await fs.writeFile(path.join(local, 'trelio-browser-session.mjs'), `
    async function read(stream) {
      const parts = [];
      for await (const chunk of stream) parts.push(Buffer.from(chunk));
      return Buffer.concat(parts).toString('utf8');
    }
    export const readSkillInput = async stream => JSON.parse(await read(stream));
    export const readSkillBrowserText = read;
  `);
  return {
    ...process.env,
    TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(host).href,
    TRELIO_SKILL_ID: skillId,
  };
}

function cli(args, env, input) {
  // Exercise the real packaged entrypoint and stdin/argv boundary on every OS.
  const entrypoint = fileURLToPath(new URL(`${skillId}.mjs`, root));
  const result = spawnSync(process.execPath, [entrypoint, ...args], { env, input, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.stderr, '');
  return { status: result.status, body: JSON.parse(result.stdout) };
}

test('scrolls the observed area using the documented command', async t => {
  const env = await fixture(t);
  await assertSearchScroll(new URL('../SKILL.md', import.meta.url), args => run(args, env));
});

test('opens the public home and sends one paced query, preserving operators and Unicode', async t => {
  const env = await fixture(t);
  const opened = await run(['open'], env);
  assert.equal(opened.operation, 'navigate');
  assert.equal(opened.args.url, new URL('/', searchPage).href);
  assert.equal(opened.presentation, 'hidden');
  assert.equal(opened.observationMode, 'text');
  assert.equal(opened.semanticControls, true);
  assert.deepEqual(opened.origins, [new URL(searchPage).origin]);

  const query = 'site:example.org "тест" a&safe=off?+😀';
  const submitted = cli(['search', '--input-stdin'], env, JSON.stringify({ text: query }));
  assert.equal(submitted.status, 0);
  assert.equal(submitted.body.operation, 'submit');
  assert.equal(submitted.body.args.action, 'navigate');
  const url = new URL(submitted.body.args.url);
  assert.equal(url.origin + url.pathname, searchPage);
  assert.deepEqual([...url.searchParams], [['q', query]]);
  assert.deepEqual((await run(['answer-ready', '--frameId', frameId], env)).args, { frameId });
  assert.equal((await run(['answer-ready', '--frameId', frameId], env)).operation, 'request-ready');
});

test('retrieves controls and opens an observed source through the original host', async t => {
  const env = await fixture(t);
  const read = await run(['read-text', '--offset', '6000', '--controlQuery', 'Result'], env);
  assert.deepEqual(read.args, { offset: 6000, controlQuery: 'Result' });
  const click = await run(['click', '--frameId', frameId, '--x', '25', '--y', '70'], env);
  assert.deepEqual(click.args, { frameId, x: 25, y: 70 });
  const url = 'https://example.org/source';
  const source = await run(['open-source', '--url', url], env);
  assert.equal(source.operation, 'navigate');
  assert.equal(source.externalNavigation, true);
  assert.deepEqual(source.args, { url });
  assert.deepEqual(await run(['open-source', '--url', 'file:///example'], env),
    { state: 'error', reason: 'navigation_blocked' });
  assert.equal((await run(['close'], env)).operation, 'close');
});

test('rejects invalid input without echoing it and supports the signed text input', async t => {
  const env = await fixture(t);
  for (const [args, input] of [
    [['search'], undefined],
    [['search', '--input-stdin'], '{"text":"sentinel","extra":"data"}'],
    [['search', '--input-stdin'], '{"text":"  "}'],
    [['search', '--text', 'sentinel'], undefined],
    [['open', '--input-stdin'], '{"text":"sentinel"}'],
  ]) {
    const { status, body: { diagnostic, ...body } } = cli(args, env, input);
    assert.equal(status, 1);
    assert.deepEqual(body, { ok: false, schemaVersion: 1, state: 'error', code: 'MANAGED_SEARCH_INVALID_INPUT' });
    assert.equal(diagnostic.code, body.code);
    assert.equal(diagnostic.stage, 'preflight');
    assert.doesNotMatch(JSON.stringify(diagnostic), /sentinel/u);
  }
  const typed = cli(['type-text', '--frameId', frameId], env, 'synthetic input');
  assert.equal(typed.status, 0);
  assert.deepEqual(typed.body.args, { frameId, text: 'synthetic input' });

  assert.deepEqual(await run(['__trelio_accounts_import'], {}), { schemaVersion: 1, accounts: [] });
  // Match the host's marker check, which ignores the checkout's LF or CRLF.
  const browserTextMarker = await fs.readFile(new URL('trelio-browser-text-input.json', root), 'utf8');
  assert.equal(browserTextMarker.trim(), '{"schemaVersion":1}');
  assert.deepEqual(JSON.parse(await fs.readFile(new URL('trelio-skill-input.json', root), 'utf8')),
    { schemaVersion: 1, commands: [{ prefix: ['search'], kind: 'json' }] });
  const manifest = JSON.parse(await fs.readFile(new URL('release.json', root), 'utf8'));
  assert.equal((await run(['doctor'], {})).minimumHostVersion, manifest.runtime.minimumHostVersion);
});
