#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SKILL_ID = 'ozon-buyer-search';
const RUNTIME_VERSION = '1.1.0';
const MINIMUM_HOST_VERSION = '3.36.9';
const home = 'https://www.ozon.ru/';
const origins = ['https://www.ozon.ru', 'https://ozon.ru', 'https://id.ozon.ru'];
const commands = {
  doctor: {}, open: {}, setup: {}, wait: {}, status: {}, 'show-login': {}, ready: {}, close: {},
  navigate: {}, screenshot: {},
  'read-text': { offset: 'number?', controlQuery: 'string?', controlOffset: 'number?' },
  click: { frameId: 'string', x: 'number', y: 'number' },
  scroll: { frameId: 'string', x: 'number', y: 'number', deltaY: 'number' },
  key: { frameId: 'string', key: 'string' }, 'type-text': { frameId: 'string' },
  'download-attachment': { frameId: 'string', x: 'number', y: 'number' },
};
const fail = () => { throw new Error('OZON_BUYER_INVALID_INPUT'); };

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation) || flags.length % 2) fail();
  const schema = commands[operation];
  const args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const field = flags[index].slice(2);
    const value = flags[index + 1];
    if (!flags[index].startsWith('--') || !Object.hasOwn(schema, field) || Object.hasOwn(args, field) || !value) fail();
    if (schema[field].startsWith('number')) {
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) fail();
      args[field] = Number(value);
    } else {
      args[field] = value;
    }
  }
  for (const [field, type] of Object.entries(schema)) {
    if (!type.endsWith('?') && !Object.hasOwn(args, field)) fail();
  }
  return { operation, args };
}

export async function runOzonBuyer(argv, env = process.env, stdin = process.stdin) {
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  const typed = argv.at(-1) === '--input-stdin';
  let { operation, args } = parse(typed ? argv.slice(0, -1) : argv);
  if (typed !== (operation === 'navigate')) fail();
  if (operation === 'doctor') return { schemaVersion: 1, runtimeVersion: RUNTIME_VERSION,
    minimumHostVersion: MINIMUM_HOST_VERSION, hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL) };
  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (hostUrl.protocol !== 'file:' || env.TRELIO_SKILL_ID !== SKILL_ID) throw new Error('OZON_BUYER_HOST_REQUIRED');
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || typeof host.runVisualSession !== 'function') throw new Error('OZON_BUYER_HOST_UPGRADE_REQUIRED');

  if (operation === 'open' || operation === 'setup') {
    args = { url: home };
    if (operation === 'open') operation = 'navigate';
  } else if (operation === 'navigate') {
    // Exact order references may be private. Validate the typed payload
    // before navigation and limit direct calls to the buyer storefront.
    const { readSkillInput } = await import(new URL('trelio-browser-session.mjs', hostUrl));
    const input = await readSkillInput(stdin).catch(fail);
    if (!input || Object.keys(input).length !== 1 || typeof input.url !== 'string') fail();
    let url;
    try { url = new URL(input.url); } catch { fail(); }
    if (!origins.slice(0, 2).includes(url.origin) || url.username || url.password) fail();
    args = { url: url.href };
  } else if (operation === 'type-text') {
    // Product searches, delivery labels and review text belong to the typed
    // local action. The credential guard still owns login and code inputs.
    const { readSkillBrowserText } = await import(new URL('trelio-browser-session.mjs', hostUrl));
    args.text = await readSkillBrowserText(stdin).catch(fail);
  }
  // One buyer profile owns the page, address selection, checkout state and
  // handoff. Normal web navigation exposes canonical links; the selected
  // profile still persists cookies only for the declared buyer/login origins.
  return host.runVisualSession({ origins, externalNavigation: true, presentation: 'hidden',
    observationMode: 'text', semanticControls: true, attachmentDownloads: true, operation, args, env });
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.write(JSON.stringify(await runOzonBuyer(process.argv.slice(2))) + '\n');
  } catch (error) {
    // Order references, addresses and native errors are not public diagnostics.
    const safe = ['OZON_BUYER_INVALID_INPUT', 'OZON_BUYER_HOST_REQUIRED', 'OZON_BUYER_HOST_UPGRADE_REQUIRED'];
    process.stdout.write(JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error',
      code: safe.includes(error.message) ? error.message : 'OZON_BUYER_RUNTIME_FAILED' }, error)) + '\n');
    process.exitCode = 1;
  }
}
