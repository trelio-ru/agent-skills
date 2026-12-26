#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_ID = 'yandex-search';
// The skill defers CAPTCHA attempts to the host instructions. Older hosts
// could run the search controller but did not deliver the shared limit.
const MINIMUM_HOST_VERSION = '3.40.46';
const targets = {"search": "https://yandex.ru/search/", "chat": "https://alice.yandex.ru/"};
const origins = ["https://yandex.ru", "https://alice.yandex.ru", "https://ya.ru"];
const referenceRoutes = [{ origin: 'https://alice.yandex.ru', prefix: '/chat/', suffix: '', selector: 'none' }];
// Only the public search page can hand itself back. Alice, sign-in and
// search setup without an exact term keep the normal manual boundary.
const searchOrigins = ['https://yandex.ru', 'https://ya.ru'];
const captchaSelector = '#checkbox-captcha-form, .CheckboxCaptcha, .AdvancedCaptcha, form[action*="/checkcaptcha"]';
const searchPaths = ['/search/', '/search'];
const manualCompletion = {
  success: searchOrigins.flatMap(origin => searchPaths.map(pathPrefix => ({
    origin, pathPrefix, selectors: ['#search-result, [aria-label="Результаты поиска"]'], blocked: [captchaSelector],
  }))),
  publicSearch: {
    parameter: 'text', field: 'input[name="text"], textarea[name="text"]',
    captcha: searchOrigins.flatMap(origin => ['/showcaptcha', '/showcaptcha/'].map(pathPrefix => ({
      origin, pathPrefix, selector: captchaSelector,
    }))),
  },
};
const primaryTitleLink = 'a.OrganicTitle-Link[href]';
const translationProxyLink = '[href^="https://tr-page.yandex.ru/translate?"]';
const originalTitleLink = `${primaryTitleLink}:not(${translationProxyLink})`;

// The result list also contains service widgets and related searches. Use the
// provider's web-result containers, then select only the primary title link.
// The host still marks a recognized card with a missing or ambiguous link as
// partial. A body heading, sitelink or recommendation cannot become its rank.
const linkedItemPolicy = {
  origin: new URL(targets.search).origin,
  paths: searchPaths,
  root: '#search-result',
  item: ':scope > li.serp-item:has(.Organic,.OrganicTitle,.OrganicTitle-Link,.organic__title-wrapper)',
  // The generic and legacy patterns are fallbacks within the same card.
  // If a primary title is present, a secondary link from the same heading
  // must not make that card ambiguous.
  link: [
    // A translated result can display the translated heading and the original
    // heading in the same card. Retain the original when it is present in
    // this card and leave a translation-only card readable.
    `${primaryTitleLink}:not(:scope:has(${originalTitleLink}) ${translationProxyLink})`,
    `:scope:not(:has(${primaryTitleLink})) .OrganicTitle a.Link[href]`,
    `:scope:not(:has(${primaryTitleLink},.OrganicTitle a.Link[href])) .organic__title-wrapper > a[href]`,
  ].join(','),
  // Ads can use the organic layout. Keep the existing destination and label
  // checks, and exclude Yandex's explicitly typed widgets even when they have
  // an organic-looking title link.
  exclude: [
    '[data-fast-name=neuro_answer]',
    '[data-fast-name=related_discovery]',
    '[data-fast-name^=adv_]',
    '[data-fast-name=direct]',
    '[data-fast-name=serp-adv]',
    '[data-fast-name=PromoOffer]',
    // Promo captions can be plain visible text in a typed ad component, with
    // neither an ARIA label nor a click-through redirect on the card.
    ':has(a[href^="https://yabs.yandex.ru/"],a[href^="https://yandex.ru/an/count/"],[aria-label="Промо"],[aria-label="Реклама"],[class*="AdvRsyaOrganic"],.PromoOffer,.AdvLabel,.AdvCaption,[data-baobab-name=adv])',
  ].join(','),
  nextLink: 'a[aria-label="Следующая страница"], a[rel="next"]',
};

// Lifecycle and paced submissions belong to the host. This adapter pins the
// site and presentation, and exposes only the arguments needed by this skill.
const commands = {
  doctor: {}, status: {}, wait: {}, ready: {}, 'show-login': {}, close: {},
  open: { target: 'string?' }, setup: { target: 'string?', inputFile: 'string?' },
  'open-source': { url: 'string' }, 'return-to-chat': { url: 'string' },
  'read-text': { query: 'string?', offset: 'number?', controlQuery: 'string?', controlOffset: 'number?' },
  screenshot: {}, click: { frameId: 'string', x: 'number', y: 'number' },
  scroll: { frameId: 'string', x: 'number', y: 'number', deltaY: 'number' },
  'type-text': { frameId: 'string', inputFile: 'string?' },
  key: { frameId: 'string', key: 'string' },
  submit: { frameId: 'string', x: 'number?', y: 'number?' },
  'answer-ready': { frameId: 'string' },
  search: { inputFile: 'string?' }, 'resume-search': { inputFile: 'string?' },
  'read-search-page': { inputFile: 'string?' },
};
const fail = () => { throw new Error('MANAGED_SEARCH_INVALID_INPUT'); };

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation) || flags.length % 2) fail();
  const spec = commands[operation], args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const field = flags[index].slice(2), value = flags[index + 1];
    if (!flags[index].startsWith('--') || !Object.hasOwn(spec, field) || Object.hasOwn(args, field) || !value) fail();
    const number = spec[field].startsWith('number');
    if (number && (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value)))) fail();
    args[field] = number ? Number(value) : value;
  }
  for (const [field, type] of Object.entries(spec)) if (!type.endsWith('?') && !Object.hasOwn(args, field)) fail();
  if (operation === 'submit' && Object.hasOwn(args, 'x') !== Object.hasOwn(args, 'y')) fail();
  if (args.target && !Object.hasOwn(targets, args.target)) fail();
  // Enter always uses the host's paced submission, even for a follow-up.
  if (operation === 'key' && !['Tab','Shift+Tab','Escape','Backspace','Delete','Home','End','PageUp','PageDown','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Control+A','Meta+A'].includes(args.key)) fail();
  return { operation, args };
}

async function readLegacyQueryPacket(file, hostUrl) {
  if (!path.isAbsolute(file)) fail();
  // Read a private regular JSON file through the host's own path/ACL checks.
  // Only its path is sent in argv. The question never appears in diagnostics.
  const { readPrivateJsonFile } = await import(new URL('trelio-workspace.mjs', hostUrl));
  return readPrivateJsonFile(file, { maximumBytes: 24_576, fatalUtf8: true }).catch(fail);
}

function queryText(text) {
  if (typeof text !== 'string' || !text.trim() || !text.isWellFormed()
    || text.includes('\0') || text.length > 4000) fail();
  return text;
}

function searchUrl(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['text', 'regionId', 'page'].includes(key))) fail();
  const { text, regionId, page } = input;
  for (const number of [regionId, page]) {
    if (number !== undefined && (!Number.isSafeInteger(number) || number < 1)) fail();
  }
  // The regional location and pagination belong to the URL. The query stays
  // literal even when it contains characters that could look like filters.
  const url = new URL(targets.search);
  url.searchParams.set('text', queryText(text));
  if (regionId !== undefined) url.searchParams.set('lr', String(regionId));
  // Yandex numbers subsequent pages from zero. The first page keeps the
  // original address so an omitted page preserves existing callers' URLs.
  if (page > 1) url.searchParams.set('p', String(page - 1));
  return url.href;
}

function observedSearchPage(value, requested) {
  if (!value) return null;
  const url = new URL(value), expected = new URL(requested);
  if (url.origin !== expected.origin || !searchPaths.includes(url.pathname) || url.hash
    || url.searchParams.has('rstr') || url.searchParams.has('within')) return null;
  const [text, ...otherTexts] = url.searchParams.getAll('text');
  const [lr, ...otherRegions] = url.searchParams.getAll('lr');
  const [p = '0', ...otherPages] = url.searchParams.getAll('p');
  const regionId = lr === undefined ? null : Number(lr);
  const page = Number(p) + 1, expectedRegion = expected.searchParams.get('lr');
  if (otherTexts.length || otherRegions.length || otherPages.length || text !== expected.searchParams.get('text')
    || expectedRegion !== null && lr !== expectedRegion || lr !== undefined && (!/^[1-9]\d*$/u.test(lr) || !Number.isSafeInteger(regionId))
    || !/^(?:0|[1-9]\d*)$/u.test(p) || !Number.isSafeInteger(page) || p !== (expected.searchParams.get('p') ?? '0')) return null;
  return { page, regionId };
}

function searchPageResult(result, requested) {
  if (result.state !== 'ready') return result;
  const { pageUrl, linkedItems, frameId, sessionId } = result;
  const identity = { schemaVersion: 1, sessionId, frameId, ...(pageUrl ? { pageUrl } : {}) };
  if (!pageUrl || !linkedItems || linkedItems.state === 'unavailable') {
    return { ...identity, state: 'incomplete', reason: 'search_page_unavailable' };
  }
  const observed = observedSearchPage(pageUrl, requested);
  if (!observed) return { ...identity, state: 'incomplete', reason: 'search_scope_mismatch' };
  // Some layouts put the quick AI answer into a web-result-shaped card.
  // Match its label and provider route together so articles about Alice
  // and ordinary search results hosted by Yandex remain eligible.
  const organicResults = linkedItems.items.filter(({ title, url }) =>
    !(/^(?:Быстрый ответ ИИ|Ответ Алисы)$/iu.test(title)
      && /^https:\/\/(?:www\.)?(?:yandex\.ru|ya\.ru)\/alice(?:[/?#]|$)/iu.test(url)))
    .map((item, index) => ({ positionOnPage: index + 1, ...item }));
  const evidence = { ...identity, page: observed.page, regionId: observed.regionId, device: 'desktop', organicResults };
  const next = new URL(requested);
  next.searchParams.set('p', String(observed.page));
  if (observed.regionId !== null) next.searchParams.set('lr', String(observed.regionId));
  if (linkedItems.state !== 'complete' || !organicResults.length
    || linkedItems.nextUrl && !observedSearchPage(linkedItems.nextUrl, next.href)) {
    return { ...evidence, state: 'incomplete', reason: 'search_page_incomplete' };
  }
  return { ...evidence, state: 'ready', reason: 'none',
    ...(linkedItems.nextUrl ? { nextPage: observed.page + 1, nextPageUrl: linkedItems.nextUrl } : {}) };
}

export async function run(argv, env = process.env, stdin = process.stdin) {
  // First-time account discovery is structural. It cannot open Chromium or
  // inspect a native profile, including when another client already has one.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  // The host appends this flag only for signed commands with structured input.
  const typed = argv.at(-1) === '--input-stdin';
  let { operation, args } = parse(typed ? argv.slice(0, -1) : argv);
  const queryCommand = ['search', 'resume-search', 'read-search-page'].includes(operation);
  const acceptsTypedQuery = queryCommand
    || operation === 'setup' && args.target === 'search';
  if (typed && (!acceptsTypedQuery || args.inputFile)) fail();
  if (queryCommand && !typed && !args.inputFile) fail();
  if (operation === 'doctor') return { schemaVersion: 1,
    hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL), minimumHostVersion: MINIMUM_HOST_VERSION };
  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (hostUrl.protocol !== 'file:' || env.TRELIO_SKILL_ID !== SKILL_ID) throw new Error('MANAGED_SEARCH_HOST_REQUIRED');
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_EXTERNAL_NAVIGATION_API !== 'trelio.visual-external-navigation/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || host.VISUAL_PUBLIC_SEARCH_RECOVERY_API !== 'trelio.visual-public-search-recovery/v1'
    || host.VISUAL_LINKED_ITEMS_API !== 'trelio.visual-linked-items/v1'
    || typeof host.runVisualSession !== 'function') throw new Error('MANAGED_SEARCH_HOST_UPGRADE_REQUIRED');
  const browserInput = () => import(new URL('trelio-browser-session.mjs', hostUrl));
  const readInput = async () => typed
    ? await (await browserInput()).readSkillInput(stdin).catch(fail)
    : await readLegacyQueryPacket(args.inputFile, hostUrl);
  const runVisual = (operation, args) => host.runVisualSession({ origins, externalNavigation: true, observationMode: 'text',
    manualCompletion, presentation: 'hidden', semanticControls: true, referenceRoutes, linkedItemPolicy, operation, args, env });
  if (operation === 'read-search-page') {
    const requested = searchUrl(await readInput());
    // Read the current committed page without dispatching another query.
    // A redirect, expanded filter, blocked page or missing results cannot
    // attest ranks for the requested region and page.
    const observation = await runVisual('read-text', { readLinkedItems: true });
    const parsed = searchPageResult(observation, requested);
    const { linkedItems, pageUrl, sessionId } = observation;
    const scope = observation.state === 'ready' && observedSearchPage(pageUrl, requested);
    if (!scope || !sessionId || !linkedItems || linkedItems.items.length || linkedItems.nextUrl
      || linkedItems.state === 'partial') return parsed;

    // The host's linked-item projection deliberately has no body text.
    // Read the explicit empty-state label on the same public search page
    // before treating zero recognized cards as a legitimate empty result.
    const empty = await runVisual('read-text', { query: 'ничего не нашлось' });
    if (empty.state !== 'ready' || empty.sessionId !== sessionId || !empty.frameId
      || !observedSearchPage(empty.pageUrl, requested)
      || !/по вашему запросу ничего не нашлось|ничего не нашлось по вашему запросу/iu.test(empty.text ?? '')) {
      return parsed;
    }
    return { schemaVersion: 1, sessionId, frameId: empty.frameId, pageUrl: empty.pageUrl,
      ...scope, device: 'desktop', organicResults: [], state: 'ready', reason: 'none' };
  } else if (operation === 'open' || operation === 'setup') {
    const target = args.target || 'chat';
    let url = targets[target];
    if (args.inputFile || typed) {
      if (target !== 'search') fail();
      url = searchUrl(await readInput());
    }
    args = { url };
    if (operation === 'open') operation = 'navigate';
  } else if (operation === 'open-source' || operation === 'return-to-chat') {
    const url = new URL(args.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048) fail();
    if (operation === 'return-to-chat' && !origins.includes(url.origin)) fail();
    operation = 'navigate';
    args = { url: url.href };
  } else if (operation === 'type-text') {
    const readLegacyText = async () => {
      const input = await readInput();
      if (!input || Object.keys(input).length !== 1) fail();
      return queryText(input.text);
    };
    args = { frameId: args.frameId, text: args.inputFile
      ? await readLegacyText() : await (await browserInput()).readSkillBrowserText(stdin).catch(fail) };
  } else if (operation === 'submit') {
    args = Object.hasOwn(args, 'x') ? { action: 'click', ...args } : { action: 'key', key: 'Enter', ...args };
  } else if (operation === 'answer-ready') {
    operation = 'request-ready';
  } else if (operation === 'search' || operation === 'resume-search') {
    const url = searchUrl(await readInput());
    const restore = operation === 'resume-search';
    args = restore ? { url } : { action: 'navigate', url };
    operation = restore ? 'navigate' : 'submit';
  }
  // The signed opt-in projects actual visible source links and allows the
  // provider's redirects. Cookies still belong to the listed site origins.
  return runVisual(operation, args);
}

if (process.argv[1] && await fs.realpath(process.argv[1]) === await fs.realpath(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(JSON.stringify(await run(process.argv.slice(2))) + '\n'); }
  catch (error) {
    // Unknown native failures may contain private page data. Keep a closed
    // diagnostic vocabulary and never retry an input from the CLI.
    const safe = ['MANAGED_SEARCH_INVALID_INPUT', 'MANAGED_SEARCH_HOST_REQUIRED', 'MANAGED_SEARCH_HOST_UPGRADE_REQUIRED'];
    process.stdout.write(JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error',
      code: safe.includes(error.message) ? error.message : 'MANAGED_SEARCH_RUNTIME_FAILED' }, error)) + '\n');
    process.exitCode = 1;
  }
}
