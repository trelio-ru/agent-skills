#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { analyze } from './analysis.mjs';

const SKILL_ID = 'yandex-direct-metrika';
const RUNTIME_VERSION = '1.1.0';
// The native select-option API needs a host that verifies the visible label.
// Older hosts can display those controls but cannot verify the selected label.
const MINIMUM_HOST_VERSION = '3.40.13';
const origins = ['https://direct.yandex.ru', 'https://metrika.yandex.ru'];
const home = origins[0] + '/';
const frame = { frameId: 'string' };
const point = { ...frame, x: 'integer', y: 'integer' };

// This is both the discoverable CLI and the parser schema. Keep working text,
// links and observations out of process arguments. Only the signed host
// appends --input-stdin after matching the command in trelio-skill-input.json.
const commands = {
  doctor: {},
  open: {},
  setup: {},
  'show-login': {},
  status: {},
  wait: {},
  ready: {},
  close: {},
  disconnect: {},
  navigate: {},
  analyze: {},
  'read-text': {
    query: 'string?',
    offset: 'integer?',
    includeControls: 'boolean?',
    controlQuery: 'string?',
    controlOffset: 'integer?',
  },
  screenshot: {},
  click: point,
  'follow-link': point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  'select-option': { ...point, optionIndex: 'integer', optionLabel: 'string' },
  'type-text': frame,
  key: { ...frame, key: 'string' },
  'submit-search': { ...frame, x: 'integer?', y: 'integer?' },
  'search-ready': frame,
  'download-attachment': point,
};
const skillInput = {
  navigate: { url: 'string' },
  analyze: { period: 'string', model: 'string', spend: 'array', leads: 'array', orders: 'array' },
};
// Distinguish provider decisions from arbitrary text thrown by an imported
// module. Even a matching native error message is not a dispatch receipt.
class ProviderError extends Error {}
const invalid = () => {
  throw new ProviderError('YANDEX_DIRECT_METRIKA_COMMAND_INVALID');
};

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation)) invalid();
  const fields = commands[operation];
  if (Object.hasOwn(skillInput, operation) && flags.pop() !== '--input-stdin') invalid();
  if (flags.length % 2) invalid();
  const args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index],
      value = flags[index + 1];
    const field = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(fields, field) || Object.hasOwn(args, field) || !value)
      invalid();
    if (fields[field].startsWith('integer')) {
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid();
      args[field] = Number(value);
    } else if (fields[field].startsWith('boolean')) {
      if (value !== 'true' && value !== 'false') invalid();
      args[field] = value === 'true';
    } else args[field] = value;
  }
  for (const [field, type] of Object.entries(fields)) {
    if (!type.endsWith('?') && !Object.hasOwn(args, field)) invalid();
  }
  // Omitting both coordinates means Enter. A missing coordinate must never
  // change the intended click into an accidental keyboard submission.
  if (operation === 'submit-search' && 'x' in args !== 'y' in args) invalid();
  return { operation, args };
}

export async function runProvider(argv, env = process.env, stdin = process.stdin, progress = {}) {
  // A new installation has no legacy store. Discovery must not touch any
  // profile or start Chromium, even when other host accounts already exist.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') {
    return { schemaVersion: 1, commands, skillInput, browserText: ['type-text'] };
  }
  const { operation, args } = parse(argv);
  if (operation === 'doctor')
    return {
      schemaVersion: 1,
      runtimeVersion: RUNTIME_VERSION,
      minimumHostVersion: MINIMUM_HOST_VERSION,
      hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL),
      accountSelected: Boolean(env.TRELIO_SKILL_ACCOUNT_JSON),
      browser: 'not_checked',
      connection: 'not_checked',
      network: 'not_checked',
    };
  const moduleUrl = env.TRELIO_VISUAL_SESSION_MODULE_URL;
  if (
    env.TRELIO_SKILL_ID !== SKILL_ID ||
    !URL.canParse(moduleUrl) ||
    new URL(moduleUrl).protocol !== 'file:'
  ) {
    throw new ProviderError('YANDEX_DIRECT_METRIKA_HOST_REQUIRED');
  }
  const hostUrl = new URL(moduleUrl);
  // Never sign into a guest profile. A personal-only adapter needs an
  // account for browser operations, but analysis never touches a profile.
  if (
    operation !== 'analyze' &&
    (env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1' || !env.TRELIO_SKILL_ACCOUNT_JSON)
  ) {
    throw new ProviderError('YANDEX_DIRECT_METRIKA_PERSONAL_ACCOUNT_REQUIRED');
  }
  const host = await import(hostUrl).catch(() => {
    throw new ProviderError('YANDEX_DIRECT_METRIKA_HOST_REQUIRED');
  });
  if (
    typeof host.runVisualSession !== 'function' ||
    host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1' ||
    host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1' ||
    (operation === 'download-attachment' &&
      host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1')
  ) {
    throw new ProviderError('YANDEX_DIRECT_METRIKA_HOST_UPGRADE_REQUIRED');
  }
  // Host policy handles ordinary redirects for interactive sign-in. Only
  // the service domains below belong to the protected account snapshot.
  const invoke = (name, input = {}) => {
    // Cross the uncertainty boundary immediately before handing the input to
    // the browser. Parsing, module loading and private stdin precede it.
    progress.dispatched = true;
    return host.runVisualSession({
      origins,
      domains: ['direct.yandex.ru', 'metrika.yandex.ru'],
      externalNavigation: true,
      observationMode: 'text',
      semanticControls: true,
      presentation: 'hidden',
      attachmentDownloads: true,
      operation: name,
      args: input,
      env,
    });
  };
  if (operation === 'open' || operation === 'setup') {
    return invoke(operation === 'open' ? 'navigate' : 'setup', { url: home });
  }
  if (operation === 'submit-search') {
    return invoke(
      'submit',
      'x' in args ? { action: 'click', ...args } : { action: 'key', key: 'Enter', ...args },
    );
  }
  if (operation === 'search-ready') return invoke('request-ready', args);

  if (operation === 'type-text' || Object.hasOwn(skillInput, operation)) {
    // The host reads bounded UTF-8 from the private pipe. Only explicit data
    // fields reach Chromium. A JSON object cannot override the session,
    // action, selected frame or coordinates.
    const reader = await import(new URL('trelio-browser-session.mjs', hostUrl));
    if (operation === 'type-text') {
      args.text = await reader.readSkillBrowserText(stdin).catch(invalid);
    } else {
      const input = await reader.readSkillInput(stdin).catch(invalid);
      if (operation === 'analyze') {
        try {
          return analyze(input);
        } catch {
          invalid();
        }
      }
      if (typeof input?.url !== 'string' || !URL.canParse(input.url)) invalid();
      const url = new URL(input.url);
      if (url.username || url.password || !origins.includes(url.origin)) invalid();
      args.url = url.href;
    }
  }
  return invoke(operation, args);
}

// A visible gesture may immediately submit a form or update a session.
const writes = new Set([
  'click',
  'key',
  'type-text',
  'select-option',
  'download-attachment',
  'submit-search',
  'setup',
  'show-login',
  'ready',
  'close',
  'disconnect',
]);
const states = new Set([
  'not_configured',
  'preparing',
  'manual_input_required',
  'saved_unverified',
  'ready',
  'closed',
]);
const reasons = new Set([
  'invalid_input',
  'stale_frame',
  'request_not_reviewed',
  'request_not_ready',
  'session_closed',
  'session_busy',
  'lease_expired',
  'manual_control_active',
  'authentication_required',
  'authentication_timeout',
  'navigation_blocked',
  'document_blocked',
  'http_document_failure',
  'operation_failed',
  'browser_process_lost',
  'bootstrap_failed',
  'storage_unavailable',
  'storage_corrupt',
  'attachment_unsupported',
  'attachment_too_large',
  'attachment_limit_reached',
  'select_option_unavailable',
]);

// Keep the signed host's successful text, file and frame envelopes untouched.
// For failures project only known facts into the diagnostic contract. No raw
// exceptions, browser origins, reservation details or arguments are returned.
export async function executeProvider(argv, env = process.env, stdin = process.stdin) {
  const operation = Object.hasOwn(commands, argv[0]) ? argv[0] : 'unknown';
  const write = writes.has(operation);
  const progress = { dispatched: false };
  let code, reason, timedOut, httpStatus, cause;
  try {
    const result = await runProvider(argv, env, stdin, progress);
    if (!progress.dispatched) return result;
    if (
      ['trelio.visual-browser/v1', 'trelio.browser-text/v1', 'trelio.browser-file/v1'].includes(
        result?.kind,
      ) &&
      states.has(result.state)
    )
      return result;
    if (result?.kind === 'trelio.visual-browser/v1' && result.state === 'error') {
      code = 'YANDEX_DIRECT_METRIKA_BROWSER_ERROR';
      cause = result.diagnostic;
      if (reasons.has(result.reason)) reason = result.reason;
      const status = result.httpStatus ?? result.documentDiagnostic?.httpStatus;
      if (Number.isInteger(status) && status >= 400 && status <= 599) httpStatus = status;
      if (reason === 'authentication_timeout') timedOut = true;
    } else code = 'YANDEX_DIRECT_METRIKA_RESULT_INVALID';
  } catch (error) {
    code = error instanceof ProviderError ? error.message : 'YANDEX_DIRECT_METRIKA_RUNTIME_FAILED';
    cause = error;
    if (error?.code === 'ETIMEDOUT' || error?.name === 'TimeoutError') timedOut = true;
  }
  const setup = [
    'YANDEX_DIRECT_METRIKA_HOST_REQUIRED',
    'YANDEX_DIRECT_METRIKA_HOST_UPGRADE_REQUIRED',
    'YANDEX_DIRECT_METRIKA_PERSONAL_ACCOUNT_REQUIRED',
  ].includes(code);
  const access = httpStatus === 401 || httpStatus === 403 || reason === 'authentication_required';
  const invalidInput = code === 'YANDEX_DIRECT_METRIKA_COMMAND_INVALID' || reason === 'invalid_input';
  // Only an explicit pre-dispatch refusal can rule out an already submitted
  // write. A timeout, lost worker, malformed reply or HTTP error cannot.
  const refused = !progress.dispatched || reason === 'invalid_input' || reason === 'stale_frame';
  const outcome = refused ? 'not_dispatched' : write ? 'unknown' : 'confirmed_failed';
  const host = env.TRELIO_HOST_RUNTIME_VERSION;
  return skillFailure({
    schemaVersion: 1,
    state: 'error',
    code,
    ...(reason ? { reason } : {}),
    diagnostic: {
      contract: 'trelio.skill-diagnostic/v1',
      code,
      operation,
      operationKind: write ? 'write' : 'read',
      category: invalidInput
        ? 'validation'
        : setup
          ? 'setup'
          : access
            ? 'access'
            : httpStatus
              ? 'provider'
              : 'runtime',
      stage: !progress.dispatched
        ? 'preflight'
        : code === 'YANDEX_DIRECT_METRIKA_RUNTIME_FAILED'
          ? 'request'
          : 'response',
      outcome,
      checks: [{ check: 'HOST_DISPATCH', result: progress.dispatched ? 'passed' : 'not_checked' }],
      evidence: { ...(httpStatus ? { httpStatus } : {}), ...(timedOut ? { timedOut } : {}) },
      versions: {
        skill: RUNTIME_VERSION,
        host: /^\d+\.\d+\.\d+$/u.test(host ?? '') ? host : null,
        platform: ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : 'unknown',
      },
      recovery: {
        action:
          code === 'YANDEX_DIRECT_METRIKA_HOST_UPGRADE_REQUIRED'
            ? 'update'
            : setup
              ? 'configure'
              : invalidInput
                ? 'none'
                : 'read_status',
        retry: 'forbidden',
        diagnosticComplete: invalidInput,
      },
    },
  }, cause);
}

// A tool importing the module from stdin has "-" instead of a script path.
// Resolve actual files so the CLI still runs through a symlinked package root.
if (
  process.argv[1] &&
  (await realpath(process.argv[1]).catch(() => '')) === (await realpath(fileURLToPath(import.meta.url)))
) {
  const result = await executeProvider(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.state === 'error') process.exitCode = 1;
}
