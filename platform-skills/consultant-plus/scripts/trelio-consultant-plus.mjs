#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL_ID = 'consultant-plus';
const RUNTIME_VERSION = '1.3.0';
const MINIMUM_HOST_VERSION = '3.38.16';
const HOME = 'https://cloud.consultant.ru/';
const cloudOrigin = new URL(HOME).origin;
const loginOrigin = 'https://login.consultant.ru';
const origins = [cloudOrigin, loginOrigin];
const domains = ['consultant.ru'];

// An expired cloud session redirects to the vendor's exact login origin.
// Its ordinary POST preserves the vendor-supplied returnUrl query. Keep
// credentials in the host vault and let the existing form handle submission;
// no alternate sign-in endpoint or caller-supplied selector is needed.
const authentication = {
  steps: [{
    id: 'consultant-password',
    origin: loginOrigin,
    documentPath: '/',
    challenge: 'form#w0.form_login',
    fields: { login: '#loginform-login', password: '#loginform-password' },
    submit: '#buttonLogin',
    // The form normally keeps the license section hidden. A visible
    // agreement needs the person's decision before any protected input.
    manual: ['.login-form__confirmTOU-wrapper', 'input[autocomplete="one-time-code" i]'],
  }],
  success: [{
    origin: cloudOrigin,
    documentPath: '/cloud/cgi/online.cgi',
    // The Cloud CGI also serves the redirect and error pages. A visible
    // search field from the actual application distinguishes its workspace.
    selector: 'input.x-search-box__input.x-page-components-search-panel__filter',
  }],
};

// Lifecycle, ordinary navigation and paced submissions belong to the host.
// This adapter fixes the sign-in entry point and presents the skill commands.
const commands = {
  doctor: {}, status: {}, wait: {}, ready: {}, 'show-login': {}, close: {},
  open: {}, setup: {}, navigate: { url: 'string' },
  'credentials-setup': {}, 'credentials-status': {}, authenticate: {}, 'credentials-forget': {},
  'download-original': { frameId: 'string', x: 'number', y: 'number' },
  'read-text': { query: 'string?', offset: 'number?', controlQuery: 'string?', controlOffset: 'number?' },
  'read-search-controls': { controlOffset: 'number?' },
  screenshot: {}, click: { frameId: 'string', x: 'number', y: 'number' },
  scroll: { frameId: 'string', x: 'number', y: 'number', deltaY: 'number' },
  'type-text': { frameId: 'string', inputFile: 'string?' },
  key: { frameId: 'string', key: 'string' },
  submit: { frameId: 'string', x: 'number?', y: 'number?' },
  'answer-ready': { frameId: 'string' },
};
const fail = () => { throw new Error('MANAGED_SEARCH_INVALID_INPUT'); };
const COMMAND_REFUSED = 'MANAGED_SEARCH_UNSUPPORTED_COMMAND';

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation)) throw new Error(COMMAND_REFUSED);
  if (flags.length % 2) fail();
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
  // Enter stays behind the host's one-shot submission fence.
  if (operation === 'key' && !['Tab','Shift+Tab','Escape','Backspace','Delete','Home','End','PageUp','PageDown','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Control+A','Meta+A'].includes(args.key)) fail();
  return { operation, args };
}

async function queryFromFile(file, hostUrl) {
  if (!path.isAbsolute(file)) fail();
  // Read a private regular JSON file through the host's own path/ACL checks.
  // Only its path is sent in argv. The question never appears in diagnostics.
  const { readPrivateJsonFile } = await import(new URL('trelio-workspace.mjs', hostUrl));
  const input = await readPrivateJsonFile(file, { maximumBytes: 24_576, fatalUtf8: true }).catch(fail);
  if (!input || Object.keys(input).length !== 1 || typeof input.text !== 'string'
    || !input.text.trim() || input.text.length > 4000) fail();
  return input.text;
}

export async function run(argv, env = process.env, stdin = process.stdin) {
  // First-time account discovery is structural. It cannot open Chromium or
  // inspect a native profile, including when another client already has one.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  let { operation, args } = parse(argv);
  if (operation === 'doctor') return {
    schemaVersion: 1, runtimeVersion: RUNTIME_VERSION, minimumHostVersion: MINIMUM_HOST_VERSION,
    hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL),
  };
  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (hostUrl.protocol !== 'file:' || env.TRELIO_SKILL_ID !== SKILL_ID) throw new Error('MANAGED_SEARCH_HOST_REQUIRED');
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || host.VISUAL_AUTHENTICATION_DOCUMENT_API !== 'trelio.protected-browser-auth-document/v1'
    || typeof host.runVisualSession !== 'function') throw new Error('MANAGED_SEARCH_HOST_UPGRADE_REQUIRED');
  if (operation === 'open' || operation === 'setup') {
    args = { url: HOME };
    if (operation === 'open') operation = 'navigate';
  } else if (operation === 'download-original') {
    operation = 'download-attachment';
  } else if (operation === 'read-search-controls') {
    // The toolbar and a document panel may each have a search button. Keep
    // buttons and visible form fields in the same observation, including
    // native fields without a label. The host never exports their values.
    if (host.VISUAL_UNLABELLED_TEXTBOXES_API !== 'trelio.visual-unlabelled-textboxes/v1') {
      throw new Error('MANAGED_SEARCH_HOST_UPGRADE_REQUIRED');
    }
    operation = 'read-text';
    args = { ...args, includeUnlabelledTextboxes: true };
  } else if (operation === 'type-text') {
    // The typed MCP action pipes the query to this process after checking the
    // signed opt-in. Keep the older file option for existing local callers.
    const text = args.inputFile
      ? await queryFromFile(args.inputFile, hostUrl)
      : await (await import(new URL('trelio-browser-session.mjs', hostUrl))).readSkillBrowserText(stdin);
    args = { frameId: args.frameId, text };
  } else if (operation === 'submit') {
    args = Object.hasOwn(args, 'x') ? { action: 'click', ...args } : { action: 'key', key: 'Enter', ...args };
  } else if (operation === 'answer-ready') {
    operation = 'request-ready';
  }
  // The added origin is for sign-in. Original-file exports still belong
  // exclusively to Cloud, and every command uses the selected account.
  return host.runVisualSession({ origins, domains, observationMode: 'text',
    presentation: 'hidden', semanticControls: true, attachmentDownloads: true,
    attachmentFilePolicy: { origins: [cloudOrigin] }, authentication, operation, args, env });
}

if (process.argv[1] && await fs.realpath(process.argv[1]) === await fs.realpath(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(JSON.stringify(await run(process.argv.slice(2))) + '\n'); }
  catch (error) {
    // Unknown native failures may contain private page data. Keep a closed
    // diagnostic vocabulary and never retry an input from the CLI.
    const safe = ['MANAGED_SEARCH_INVALID_INPUT', 'MANAGED_SEARCH_HOST_REQUIRED', 'MANAGED_SEARCH_HOST_UPGRADE_REQUIRED', 'SKILL_BROWSER_TEXT_INVALID'];
    // Keep the existing failure code and exit status. The static recovery
    // hint can safely cross the bridge even when argv contained a query.
    const result = {
      schemaVersion: 1,
      state: 'error',
      code: safe.includes(error.message) ? error.message : 'MANAGED_SEARCH_RUNTIME_FAILED',
    };
    if (error.message === COMMAND_REFUSED) {
      result.code = 'MANAGED_SEARCH_INVALID_INPUT';
      result.reason = 'unsupported_command';
      result.message = 'Неизвестная команда КонсультантПлюс. Вызовите commands через runtimeExecution.localAction с тем же аккаунтом. Для поиска откройте браузер навыка через open, проверьте поле через read-text, передайте запрос через type-text с parameters.browserText и отправьте через submit.';
      result.nextArguments = ['commands'];
    }
    process.stdout.write(JSON.stringify(skillFailure(result, error)) + '\n');
    process.exitCode = 1;
  }
}
