#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SKILL_ID = 'google-ai-search';
const RUNTIME_VERSION = '1.0.3';
const MINIMUM_HOST_VERSION = '3.40.22';
const targets = { search: 'https://www.google.com/', ai: 'https://g.ai/' };
const origins = ['https://www.google.com', 'https://g.ai', 'https://accounts.google.com', 'https://consent.google.com'];
const captchaSelector = '#captcha-form, form[action="/sorry/index"] .g-recaptcha';
const manualCompletion = {
  success: [{ origin: origins[0], pathPrefix: '/search',
    selectors: ['#rso'], blocked: [captchaSelector] }],
  publicSearch: {
    parameter: 'q', field: 'input[name="q"], textarea[name="q"]',
    captcha: ['/sorry/index', '/sorry/'].map(pathPrefix => ({ origin: origins[0], pathPrefix, selector: captchaSelector })),
  },
};
const keys = new Set(['Tab', 'Shift+Tab', 'Escape', 'Backspace', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Control+A', 'Meta+A']);
const commands = {
  doctor: {}, status: {}, wait: {}, ready: {}, close: {}, 'show-login': {},
  open: { target: 'string?' }, setup: { target: 'string?' },
  'read-text': { offset: 'number?', controlQuery: 'string?', controlOffset: 'number?' },
  screenshot: {}, click: { frameId: 'string', x: 'number', y: 'number' },
  scroll: { frameId: 'string', x: 'number', y: 'number', deltaY: 'number' },
  'type-text': { frameId: 'string' }, key: { frameId: 'string', key: 'string' },
  submit: { frameId: 'string', x: 'number?', y: 'number?' },
  'answer-ready': { frameId: 'string' },
};
const fail = () => { throw new Error('GOOGLE_SEARCH_INVALID_INPUT'); };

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
  if (args.target && !Object.hasOwn(targets, args.target)) fail();
  if (operation === 'submit' && (args.x === undefined) !== (args.y === undefined)) fail();
  // Enter for ordinary search and AI follow-ups belongs to the same host
  // clock. Ordinary keys can edit or move focus without dispatching a query.
  if (operation === 'key' && !keys.has(args.key)) fail();
  return { operation, args };
}

export async function runGoogleSearch(argv, env = process.env, stdin = process.stdin) {
  // Existing browser-tool sessions do not belong to this signed provider.
  // Guest and personal profiles are selected and managed by the host.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  const typed = argv.at(-1) === '--input-stdin';
  let { operation, args } = parse(typed ? argv.slice(0, -1) : argv);
  if (typed && (operation !== 'setup' || args.target !== 'search')) fail();
  if (operation === 'doctor') return { schemaVersion: 1, runtimeVersion: RUNTIME_VERSION,
    minimumHostVersion: MINIMUM_HOST_VERSION, hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL) };
  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (hostUrl.protocol !== 'file:' || env.TRELIO_SKILL_ID !== SKILL_ID) throw new Error('GOOGLE_SEARCH_HOST_REQUIRED');
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || host.VISUAL_PUBLIC_SEARCH_RECOVERY_API !== 'trelio.visual-public-search-recovery/v1'
    || typeof host.runVisualSession !== 'function') throw new Error('GOOGLE_SEARCH_HOST_UPGRADE_REQUIRED');

  if (operation === 'open' || operation === 'setup') {
    const url = new URL(targets[args.target ?? 'search']);
    if (typed) {
      // Recovery addresses the exact public query once. Ordinary requests and
      // AI submissions still use the observed form and its shared pacing.
      const { readSkillInput } = await import(new URL('trelio-browser-session.mjs', hostUrl));
      const input = await readSkillInput(stdin).catch(fail);
      if (!input || Object.keys(input).length !== 1 || typeof input.text !== 'string'
        || !input.text.trim() || !input.text.isWellFormed() || input.text.includes('\0') || input.text.length > 4000) fail();
      url.pathname = '/search';
      url.searchParams.set('q', input.text);
    }
    args = { url: url.href };
    if (operation === 'open') operation = 'navigate';
  } else if (operation === 'type-text') {
    const { readSkillBrowserText } = await import(new URL('trelio-browser-session.mjs', hostUrl));
    args = { frameId: args.frameId, text: await readSkillBrowserText(stdin).catch(fail) };
  } else if (operation === 'submit') {
    args = args.x === undefined ? { ...args, action: 'key', key: 'Enter' } : { ...args, action: 'click' };
  } else if (operation === 'answer-ready') {
    operation = 'request-ready';
  }
  // The host exposes rendered link targets with normal web navigation. The
  // Google profile still owns only the declared service and sign-in origins.
  return host.runVisualSession({ origins, externalNavigation: true, observationMode: 'text', manualCompletion,
    presentation: 'hidden', semanticControls: true, operation, args, env });
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.write(JSON.stringify(await runGoogleSearch(process.argv.slice(2))) + '\n');
  } catch (error) {
    // Provider exceptions can contain a search URL. The public diagnostic is
    // fixed vocabulary and a failed dispatch never causes a second request.
    const safe = ['GOOGLE_SEARCH_INVALID_INPUT', 'GOOGLE_SEARCH_HOST_REQUIRED', 'GOOGLE_SEARCH_HOST_UPGRADE_REQUIRED'];
    process.stdout.write(JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error',
      code: safe.includes(error.message) ? error.message : 'GOOGLE_SEARCH_RUNTIME_FAILED' }, error)) + '\n');
    process.exitCode = 1;
  }
}
