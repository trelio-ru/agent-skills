import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { assertSearchScroll } from '../../../scripts/test-support/search-scroll.mjs';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { run } from '../scripts/trelio-yandex-search.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skillId = 'yandex-search';
const manifest = JSON.parse(await fs.readFile(new URL('../release.json', import.meta.url), 'utf8'));

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-search-test-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const host = path.join(dir, 'visual.mjs');
  await fs.writeFile(host, `
    export const VISUAL_PRESENTATION_API = 'trelio.visual-presentation/v1';
    export const VISUAL_EXTERNAL_NAVIGATION_API = 'trelio.visual-external-navigation/v1';
    export const VISUAL_SEMANTIC_CONTROLS_API = 'trelio.visual-semantic-controls/v1';
    export const VISUAL_PUBLIC_SEARCH_RECOVERY_API = 'trelio.visual-public-search-recovery/v1';
    export const VISUAL_LINKED_ITEMS_API = 'trelio.visual-linked-items/v1';
    export function runVisualSession({env,...input}) {
      if (input.operation === 'read-text' && input.args.readLinkedItems) {
        return JSON.parse(env.TRELIO_TEST_SEARCH_PAGE);
      }
      if (input.operation === 'read-text' && input.args.query === 'ничего не нашлось') {
        return JSON.parse(env.TRELIO_TEST_EMPTY_PAGE || '{}');
      }
      return input;
    }
  `);
  await fs.writeFile(path.join(dir, 'trelio-workspace.mjs'), `
    import fs from 'node:fs/promises';
    export async function readPrivateJsonFile(file, opts) {
      if (opts.maximumBytes !== 24576 || opts.fatalUtf8 !== true) throw Error('fixture guard failed');
      return JSON.parse(await fs.readFile(file,'utf8'));
    }
  `);
  await fs.writeFile(path.join(dir, 'trelio-browser-session.mjs'), `
    async function read(stream) { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8'); }
    export const readSkillInput = async stream => JSON.parse(await read(stream));
    export const readSkillBrowserText = read;
  `);
  const question = path.join(dir, 'question.json');
  await fs.writeFile(question, JSON.stringify({text:'RFC 9110 и пробел'}), {mode:0o600});
  const hostUrl = pathToFileURL(host).href;
  const env = { TRELIO_SKILL_ID: skillId, TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };
  return { dir, env, question };
}

test('Yandex follows shared CAPTCHA guidance and retains its exact search handoff', async () => {
  const instructions = await fs.readFile(new URL('../SKILL.md', import.meta.url), 'utf8');
  // Shared instructions cover approval and the attempt budget. The skill
  // keeps the search query through manual handoff and reverifies the results.
  const policy = instructions.slice(instructions.indexOf('При видимой CAPTCHA Яндекса'), instructions.indexOf('## Отправка'));
  assert.match(policy, /следуй общим инструкциям рантайма по одобрению и\s+решению CAPTCHA/u);
  assert.match(policy, /проверь выдачу в исходной вкладке/u);
  assert.match(policy, /При неизвестном исходе перечитай её без повторной отправки/u);
  assert.match(policy, /Для ручной\s+проверки один раз открой исходный запрос через\s+`setup --target search` с тем же `parameters\.skillInput`/u);
  assert.match(policy, /Проси пройти CAPTCHA только при свежем\s+`reason=captcha_visible`/u);
  assert.match(policy, /При `ready` прочитай\s+текущую вкладку/u);
  assert.match(policy, /При `saved_unverified` открой исходный\s+запрос через `resume-search`/u);
});

test('scrolls the observed area using the documented command', async t => {
  const { env } = await fixture(t);
  await assertSearchScroll(new URL('../SKILL.md', import.meta.url), args => run(args, env));
});

test('signed provider preserves shared headless, pacing, manual handoff and references', async t => {
  const {env,question} = await fixture(t);
  const opened = await run(['open'], env);
  assert.equal(opened.operation, 'navigate');
  assert.equal(opened.args.url, 'https://alice.yandex.ru/');
  assert.equal(opened.presentation, 'hidden');
  assert.equal(opened.observationMode, 'text');
  assert.equal(opened.semanticControls, true);
  assert.equal(opened.externalNavigation, true);
  assert.equal(opened.referenceRoutes.length >= 1, true);
  assert.deepEqual((await run(['setup'], env)).args, opened.args);
  assert.equal((await run(['show-login'], env)).operation, 'show-login');
  assert.equal((await run(['ready'], env)).operation, 'ready');
  assert.equal((await run(['close'], env)).operation, 'close');
  assert.deepEqual((await run(['type-text','--frameId','fresh','--inputFile',question],env)).args,
    {frameId:'fresh',text:'RFC 9110 и пробел'});
  assert.deepEqual((await run(['submit','--frameId','fresh'],env)).args,
    {action:'key',key:'Enter',frameId:'fresh'});
  assert.deepEqual((await run(['submit','--frameId','fresh','--x','74','--y','45'],env)).args,
    {action:'click',frameId:'fresh',x:74,y:45});
  assert.equal((await run(['answer-ready','--frameId','fresh'],env)).operation,'request-ready');
  assert.deepEqual((await run(['open-source','--url','https://www.rfc-editor.org/rfc/rfc9110.html'],env)).args,
    {url:'https://www.rfc-editor.org/rfc/rfc9110.html'});
  await assert.rejects(run(['return-to-chat','--url','https://www.rfc-editor.org/'],env),/MANAGED_SEARCH_INVALID_INPUT/);
  await assert.rejects(run(['open-source','--url','file:///private/secret'],env),/MANAGED_SEARCH_INVALID_INPUT/);
  const searched = await run(['search','--inputFile',question],env);
  assert.equal(searched.operation,'submit');
  assert.equal(searched.args.action,'navigate');
  assert.equal(new URL(searched.args.url).searchParams.get('text'),'RFC 9110 и пробел');
  const setup = await run(['setup','--target','search','--inputFile',question],env);
  const resume = await run(['resume-search','--inputFile',question],env);
  assert.equal(setup.operation,'setup');
  assert.equal(resume.operation,'navigate');
  assert.equal(setup.args.url,searched.args.url);
  assert.equal(resume.args.url,searched.args.url);
  assert.equal(setup.manualCompletion.publicSearch.parameter, 'text');
  assert.ok(setup.manualCompletion.success.every(route => route.pathPrefix.startsWith('/search')));
  assert.deepEqual(setup.manualCompletion, opened.manualCompletion);
});

test('typed query retains pacing, handoff and the same URL without staging a file', async t => {
  const {env, question} = await fixture(t);
  const text = 'RFC 9110 и пробел';
  const invoke = (args, input) => spawnSync(process.execPath,
    [path.join(root, 'scripts/trelio-yandex-search.mjs'), ...args],
    {env, input, encoding: 'utf8', timeout: 15000});
  for (const command of [['search'], ['setup', '--target', 'search'], ['resume-search']]) {
    const legacy = await run([...command, '--inputFile', question], env);
    const result = invoke([...command, '--input-stdin'], JSON.stringify({text}));
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), legacy);
  }
  const entered = invoke(['type-text', '--frameId', 'fresh'], text);
  assert.equal(entered.status, 0);
  assert.deepEqual(JSON.parse(entered.stdout).args, {frameId:'fresh', text});
  for (const args of [['search'], ['setup', '--target', 'chat', '--input-stdin'],
    ['search', '--inputFile', question, '--input-stdin']]) {
    const rejected = invoke(args, JSON.stringify({text}));
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(rejected.stdout).code, 'MANAGED_SEARCH_INVALID_INPUT');
  }
});

test('regional pages keep the same unfiltered URL in search, setup and resume', async t => {
  const { env } = await fixture(t);
  // Ampersands in a query are user text, never URL parameters.
  const text = 'конвертер &rstr=-2';
  const query = { text, regionId: 2, page: 2 };
  const packet = input => Readable.from([Buffer.from(JSON.stringify(input))]);
  const commands = [
    { args: ['search'], operation: 'submit' },
    { args: ['setup', '--target', 'search'], operation: 'setup' },
    { args: ['resume-search'], operation: 'navigate' },
  ];
  for (const { args, operation } of commands) {
    const result = await run([...args, '--input-stdin'], env, packet(query));
    assert.equal(result.operation, operation);
    const url = new URL(result.args.url);
    assert.equal(url.origin, 'https://yandex.ru');
    assert.equal(url.pathname, '/search/');
    assert.deepEqual(Object.fromEntries(url.searchParams), { text, lr: '2', p: '1' });
    assert.deepEqual(result.linkedItemPolicy.paths, ['/search/', '/search']);
  }
  const first = await run(['search', '--input-stdin'], env, packet({ text, regionId: 213, page: 1 }));
  assert.deepEqual(Object.fromEntries(new URL(first.args.url).searchParams), { text, lr: '213' });
  for (const patch of [{ regionId: '2' }, { regionId: -2 }, { page: 0 }, { rstr: -2 }, { within: 0 }]) {
    await assert.rejects(run(['search', '--input-stdin'], env,
      packet({ ...query, ...patch })), /MANAGED_SEARCH_INVALID_INPUT/);
  }
});

test('signed Yandex policy selects web cards and their primary links, excluding typed widgets and ads', async t => {
  const { env } = await fixture(t);
  const { linkedItemPolicy: policy } = await run(['open', '--target', 'search'], env);
  assert.match(policy.item, /li\.serp-item:has\(\.Organic,/u);
  assert.match(policy.link, /a\.OrganicTitle-Link\[href\]/u);
  assert.match(policy.link, /:not\(:scope:has\(a\.OrganicTitle-Link\[href\]:not\(\[href\^="https:\/\/tr-page\.yandex\.ru\/translate\?"\]\)\) \[href\^="https:\/\/tr-page\.yandex\.ru\/translate\?"\]\)/u);
  assert.match(policy.link, /\.organic__title-wrapper > a\[href\]/u);
  assert.match(policy.link, /:scope:not\(:has\(a\.OrganicTitle-Link\[href\]\)\) \.OrganicTitle a\.Link\[href\]/u);
  assert.doesNotMatch(policy.link, /\bh[23]\b/u);
  for (const selector of [
    '[data-fast-name=neuro_answer]', '[data-fast-name=related_discovery]',
    '[data-fast-name^=adv_]', '[aria-label="Промо"]', 'https://yabs.yandex.ru/',
    '[data-fast-name=PromoOffer]', '.PromoOffer', '.AdvLabel', '.AdvCaption', '[data-baobab-name=adv]',
  ]) assert.ok(policy.exclude.includes(selector), selector);
  // The host validates every signed CSS selector against this bound.
  for (const key of ['root', 'item', 'link', 'exclude', 'nextLink']) {
    assert.ok(policy[key].length <= 384, key);
  }
});

test('ordered hits are returned only for the requested committed search page', async t => {
  const { env } = await fixture(t);
  const url = 'https://yandex.ru/search/?text=audio+test&lr=2&p=1';
  const rows = [
    { title: 'First', url: 'https://results.example/one' },
    { title: 'Second', url: 'https://results.example/two' },
  ];
  const baseline = { state: 'ready', sessionId: 'session', frameId: 'frame', pageUrl: url,
    linkedItems: { state: 'complete', items: rows, nextUrl: url.replace('p=1', 'p=2') } };
  const read = (observation, empty) => run(['read-search-page', '--input-stdin'],
    { ...env, TRELIO_TEST_SEARCH_PAGE: JSON.stringify(observation), TRELIO_TEST_EMPTY_PAGE: JSON.stringify(empty) },
    Readable.from([Buffer.from(JSON.stringify({ text: 'audio test', regionId: 2, page: 2 }))]));
  const received = await read(baseline);
  assert.equal(received.state, 'ready');
  assert.equal(received.pageUrl, url);
  assert.equal(received.page, 2);
  assert.equal(received.regionId, 2);
  assert.equal(received.nextPage, 3);
  assert.equal(received.frameId, 'frame');
  assert.deepEqual(received.organicResults, rows.map((row, i) => ({ positionOnPage: i + 1, ...row })));
  const quickAnswer = { title: 'Быстрый ответ ИИ', url: 'https://yandex.ru/alice/?example=1' };
  const article = { title: quickAnswer.title, url: 'https://results.example/interview' };
  const mixed = await read({ ...baseline, linkedItems: {
    ...baseline.linkedItems, items: [rows[0], quickAnswer, rows[1], article],
  } });
  assert.equal(mixed.state, 'ready');
  assert.deepEqual(mixed.organicResults, [...rows, article].map((row, i) => ({ positionOnPage: i + 1, ...row })));
  const emptyList = { state: 'complete', items: [] };
  assert.equal((await read({ ...baseline, linkedItems: emptyList })).state, 'incomplete');
  assert.equal((await read({ ...baseline, linkedItems: { ...emptyList, items: [quickAnswer] } })).state, 'incomplete');
  const emptyLabel = { ...baseline, frameId: 'visible-empty', text: 'По вашему запросу ничего не нашлось' };
  const withoutLinks = { ...baseline, linkedItems: emptyList };
  const emptyResults = await read(withoutLinks, emptyLabel);
  assert.equal(emptyResults.state, 'ready');
  assert.equal(emptyResults.frameId, 'visible-empty');
  assert.deepEqual(emptyResults.organicResults, []);
  for (const patch of [{ sessionId: 'other' }, { pageUrl: url.replace('lr=2', 'lr=213') }]) {
    assert.equal((await read(withoutLinks, { ...emptyLabel, ...patch })).state, 'incomplete');
  }
  assert.equal((await read({ ...withoutLinks, linkedItems: { ...emptyList, state: 'partial' } }, emptyLabel)).state, 'incomplete');
  for (const pageUrl of [url + '&rstr=-2', url + '&within=0', url.replace('lr=2', 'lr=98546'),
    url.replace('&lr=2', ''), url.replace('audio+test', 'another+query'), url.replace('&p=1', ''),
    url + '&p=1', url.replace('yandex.ru', 'other.example')]) {
    const rejected = await read({ ...baseline, pageUrl });
    assert.equal(rejected.reason, 'search_scope_mismatch');
    assert.equal(rejected.organicResults, undefined);
  }
  assert.equal((await read({ ...baseline, pageUrl: undefined })).reason, 'search_page_unavailable');
  assert.equal((await read({ ...baseline, linkedItems: { ...baseline.linkedItems, state: 'partial' } })).state, 'incomplete');
  assert.equal((await read({ ...baseline, linkedItems: { ...baseline.linkedItems, nextUrl: url } })).state, 'incomplete');
  assert.equal((await read({ state: 'error', reason: 'http_document_failure', httpStatus: 429 })).httpStatus, 429);
});

test('rejects client overrides and unpaced Enter, while the exact package can discover accounts', async () => {
  for (const args of [['key','--frameId','fresh','--key','Enter'], ['open','--presentation','windowed'],
    ['navigate','--url','https://example.test/'], ['submit','--frameId','fresh','--x','25'],
    ['type-text','--frameId','fresh','--text','closed'],['setup','--url','https://other-provider.test/']]) {
    await assert.rejects(run(args, {}), /MANAGED_SEARCH_INVALID_INPUT/);
  }
  await assert.rejects(run(['open'],{}), /MANAGED_SEARCH_HOST_REQUIRED/);
  assert.equal((await run(['doctor'],{})).minimumHostVersion,manifest.runtime.minimumHostVersion);
  assert.equal((await run(['doctor'],{})).hostVisualAvailable,false);
  assert.deepEqual(await run(['__trelio_accounts_import'],new Proxy({},{
    get(){throw Error('account import must not consult the environment');}
  })),{schemaVersion:1,accounts:[]});
  const built = buildRuntimePackage(root);
  const { files } = JSON.parse(built.packageBytes);
  // The host uses the marker from the actual package to admit an unbound
  // browser. Instructions or a marker left out of packaging cannot do that.
  const guestMarker = files.find(file => file.path === 'trelio-visual-guest-profile.json');
  assert.equal(Buffer.from(guestMarker.contentBase64, 'base64').toString('utf8').trim(), '{"schemaVersion":1}');
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'trelio-search-package-')));
  try {
    for (const file of files) await fs.writeFile(path.join(dir,file.path),Buffer.from(file.contentBase64,'base64'));
    const result = spawnSync(process.execPath,
      [path.join(dir,manifest.runtime.entrypoint.path),'__trelio_accounts_import'],{encoding:'utf8',timeout:15000});
    assert.equal(result.stderr,'');
    assert.equal(result.status,0);
    assert.deepEqual(JSON.parse(result.stdout),{schemaVersion:1,accounts:[]});
  } finally { await fs.rm(dir, {recursive:true,force:true}); }
});

test('search CLI projects a typed failure only, without inspecting the private message', async t => {
  const { env } = await fixture(t);
  for (const [code, expected] of [['ETIMEDOUT', 'SKILL_REQUEST_TIMEOUT'], ['EACCES', 'SKILL_ACCESS_DENIED'],
    ['UNREVIEWED', 'MANAGED_SEARCH_RUNTIME_FAILED']]) {
    const file = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL);
    const source = await fs.readFile(file, 'utf8');
    await fs.writeFile(file, source.replace('return input;', "throw Object.assign(new Error('EACCES PRIVATE_TEXT'), { code: env.SYNTHETIC });"));
    const child = spawnSync(process.execPath, [path.join(root, 'scripts/trelio-yandex-search.mjs'), 'status'],
      { env: { ...env, SYNTHETIC: code }, input: '', encoding: 'utf8', timeout: 15000 });
    assert.equal(child.status, 1);
    assert.doesNotMatch(child.stdout + child.stderr, /PRIVATE_TEXT/u);
    const result = JSON.parse(child.stdout);
    assert.equal(result.code, expected);
    if (code === 'UNREVIEWED') assert.equal(result.diagnostic, undefined);
    else assert.equal(result.diagnostic.code, expected);
  }
});
