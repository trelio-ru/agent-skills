#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const SKILL_ID = 'booking-web';
const RUNTIME_VERSION = '1.1.0';
// Native select-option is used for visible form lists, e.g. the age of a child.
// Older hosts can display those controls but cannot verify the selected label.
const MINIMUM_HOST_VERSION = '3.40.13';
const origins = ['https://www.booking.com', 'https://booking.com'];
const home = origins[0] + '/';
const frame = { frameId: 'string' };
const point = { ...frame, x: 'integer', y: 'integer' };

// This is both the discoverable CLI and the parser schema. Keep working text,
// travel links and file paths out of process arguments. Only the signed host
// appends --input-stdin after matching the command in trelio-skill-input.json.
const commands = {
  doctor: {}, open: {}, setup: {}, 'show-login': {}, status: {}, wait: {}, ready: {},
  close: {}, disconnect: {}, navigate: {}, 'read-property': { offset: 'integer?' },
  'read-text': { query: 'string?', offset: 'integer?', includeControls: 'boolean?',
    controlQuery: 'string?', controlOffset: 'integer?' },
  screenshot: {}, click: point, 'follow-link': point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  'select-option': { ...point, optionIndex: 'integer', optionLabel: 'string' },
  'type-text': frame, key: { ...frame, key: 'string' },
  'submit-search': { ...frame, x: 'integer?', y: 'integer?' }, 'search-ready': frame,
  'download-attachment': point, 'download-audio': point, 'upload-files': point,
};
const skillInput = {
  navigate: { url: 'string' }, 'read-property': { url: 'string' }, 'upload-files': { files: 'string[]' },
};
// Distinguish provider decisions from arbitrary text thrown by an imported
// module. Even a matching native error message is not a dispatch receipt.
class BookingError extends Error {}
const invalid = () => { throw new BookingError('BOOKING_COMMAND_INVALID'); };

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation)) invalid();
  const fields = commands[operation];
  if (Object.hasOwn(skillInput, operation) && flags.pop() !== '--input-stdin') invalid();
  if (flags.length % 2) invalid();
  const args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index], value = flags[index + 1];
    const field = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(fields, field) || Object.hasOwn(args, field) || !value) invalid();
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
  if (operation === 'submit-search' && ('x' in args) !== ('y' in args)) invalid();
  return { operation, args };
}

async function readProperty(invoke, url, offset) {
  // Only a plain public property link can serve as exact document evidence.
  // Query parameters may select different dates, prices or a private booking.
  // Keep such links intact for ordinary navigation instead of silently
  // converting them to evidence for a different stay.
  let target;
  try { target = new URL(url); } catch { invalid(); }
  if (!origins.includes(target.origin) || target.username || target.password || target.href !== url
    || !target.pathname.startsWith('/hotel/') || /[?#]/u.test(url)) invalid();

  // The host checks the committed main frame before AND after rendering.
  // Presence of offset, including zero, means resume the current document.
  // A cold start owns its initial navigation, so wait without replaying it.
  const read = () => invoke('read-text', { expectedDocumentUrl: url, offset: offset ?? 0 });
  let result = offset === undefined ? await invoke('navigate', { url, expectedDocumentUrl: url }) : await read();
  if (result?.state === 'preparing') {
    const status = await invoke('wait');
    result = status?.state === 'ready' ? await read() : status;
  }
  // Preserve the host's bounded recovery details. A redirect, a status-only
  // success or a mismatched page must not expose unrelated rendered content.
  if (result?.kind === 'trelio.visual-browser/v1' && result.state !== 'ready') return result;
  if (result?.kind !== 'trelio.browser-text/v1' || result.state !== 'ready' || result.verifiedDocumentUrl !== url
    || typeof result.title !== 'string' || typeof result.text !== 'string' || typeof result.scanLimited !== 'boolean'
    || (result.nextOffset !== null && (!Number.isSafeInteger(result.nextOffset)
      || result.nextOffset <= (offset ?? 0) || result.nextOffset > 100_000))) {
    throw new BookingError('BOOKING_PROPERTY_UNVERIFIED');
  }
  return { schemaVersion: 1, state: 'observed', propertyUrl: url, title: result.title,
    text: result.text, nextOffset: result.nextOffset, scanLimited: result.scanLimited };
}

export async function runBooking(argv, env = process.env, stdin = process.stdin, progress = {}) {
  // A new installation has no legacy store. Discovery must not touch any
  // profile or start Chromium, even when other host accounts already exist.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') {
    return { schemaVersion: 1, commands, skillInput, browserText: ['type-text'] };
  }
  const { operation, args } = parse(argv);
  if (operation === 'doctor') return {
    schemaVersion: 1, runtimeVersion: RUNTIME_VERSION, minimumHostVersion: MINIMUM_HOST_VERSION,
    hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL), accountSelected: Boolean(env.TRELIO_SKILL_ACCOUNT_JSON),
    browser: 'not_checked', connection: 'not_checked', network: 'not_checked',
  };
  const moduleUrl = env.TRELIO_VISUAL_SESSION_MODULE_URL;
  if (env.TRELIO_SKILL_ID !== SKILL_ID || !URL.canParse(moduleUrl) || new URL(moduleUrl).protocol !== 'file:') {
    throw new BookingError('BOOKING_HOST_REQUIRED');
  }
  const hostUrl = new URL(moduleUrl);
  // A guest can browse without an account. Personal sign-in and removal must
  // target a selected account, never the membership-scoped guest snapshot.
  if (['setup', 'disconnect'].includes(operation)
    && (env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1' || !env.TRELIO_SKILL_ACCOUNT_JSON)) {
    throw new BookingError('BOOKING_PERSONAL_ACCOUNT_REQUIRED');
  }
  const host = await import(hostUrl).catch(() => { throw new BookingError('BOOKING_HOST_REQUIRED'); });
  if (typeof host.runVisualSession !== 'function'
    || host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || (operation === 'read-property' && host.VISUAL_EXACT_DOCUMENT_READ_API !== 'trelio.visual-exact-document-read/v1')
    || (operation === 'upload-files' && host.VISUAL_FILE_UPLOAD_API !== 'trelio.visual-file-upload/v1')
    || (operation === 'download-attachment' && host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1')
    || (operation === 'download-audio' && host.VISUAL_AUDIO_DOWNLOAD_API !== 'trelio.visual-audio-download/v1')) {
    throw new BookingError('BOOKING_HOST_UPGRADE_REQUIRED');
  }
  // Use the same visual host API as Avito, with a separate Booking account,
  // lease and search pacing clock. HTTP(S) links and redirects use the host's
  // ordinary browser policy. They do not expand the saved cookie scope.
  const invoke = (name, input = {}) => {
    // Cross the uncertainty boundary immediately before handing the input to
    // the browser. Parsing, module loading and private stdin precede it.
    progress.dispatched = true;
    return host.runVisualSession({
      origins, domains: ['booking.com'], externalNavigation: true, observationMode: 'text',
      semanticControls: true, presentation: 'hidden', attachmentDownloads: true,
      audioDownloads: true, fileUploads: true, operation: name, args: input, env,
    });
  };
  if (operation === 'open' || operation === 'setup') {
    return invoke(operation === 'open' ? 'navigate' : 'setup', { url: home });
  }
  if (operation === 'submit-search') {
    return invoke('submit', 'x' in args ? { action: 'click', ...args } : { action: 'key', key: 'Enter', ...args });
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
      if (!input || Object.keys(input).length !== 1) invalid();
      if (operation === 'upload-files') {
        // The host validates paths and freezes originals before the chooser.
        if (!Array.isArray(input.files)) invalid();
        args.files = input.files;
      } else {
        if (typeof input.url !== 'string' || !input.url) invalid();
        if (operation === 'read-property') return readProperty(invoke, input.url, args.offset);
        args.url = input.url;
      }
    }
  }
  return invoke(operation, args);
}

// Input can submit a message or commit a change immediately. Even choosing a
// file can transfer it. Treat session changes as writes for the same reason.
const writes = new Set(['click', 'key', 'type-text', 'select-option', 'upload-files',
  'submit-search', 'setup', 'show-login', 'ready', 'close', 'disconnect']);
const states = new Set(['not_configured', 'preparing', 'manual_input_required', 'saved_unverified', 'ready', 'closed']);
const reasons = new Set(['invalid_input', 'stale_frame', 'request_not_reviewed', 'request_not_ready',
  'session_closed', 'session_busy', 'lease_expired', 'manual_control_active', 'authentication_required',
  'authentication_timeout', 'navigation_blocked', 'document_blocked', 'http_document_failure',
  'operation_failed', 'browser_process_lost', 'bootstrap_failed', 'storage_unavailable', 'storage_corrupt',
  'attachment_unsupported', 'attachment_too_large', 'attachment_limit_reached', 'select_option_unavailable']);

// Keep the signed host's successful text, file and frame envelopes untouched.
// For failures project only known facts into the diagnostic contract. No raw
// exceptions, browser origins, reservation details or arguments are returned.
export async function executeBooking(argv, env = process.env, stdin = process.stdin) {
  const operation = Object.hasOwn(commands, argv[0]) ? argv[0] : 'unknown';
  const write = writes.has(operation);
  const progress = { dispatched: false };
  let code, reason, timedOut, httpStatus, cause;
  try {
    const result = await runBooking(argv, env, stdin, progress);
    if (!progress.dispatched || (operation === 'read-property' && result?.state === 'observed'
      && result.propertyUrl && !result.kind)) return result;
    if (['trelio.visual-browser/v1', 'trelio.browser-text/v1', 'trelio.browser-file/v1'].includes(result?.kind)
      && states.has(result.state)) return result;
    if (result?.kind === 'trelio.visual-browser/v1' && result.state === 'error') {
      code = 'BOOKING_BROWSER_ERROR';
      cause = result.diagnostic;
      if (reasons.has(result.reason)) reason = result.reason;
      const status = result.httpStatus ?? result.documentDiagnostic?.httpStatus;
      if (Number.isInteger(status) && status >= 400 && status <= 599) httpStatus = status;
      if (reason === 'authentication_timeout') timedOut = true;
    } else code = 'BOOKING_RESULT_INVALID';
  } catch (error) {
    code = error instanceof BookingError ? error.message : 'BOOKING_RUNTIME_FAILED';
    cause = error;
    if (error?.code === 'ETIMEDOUT' || error?.name === 'TimeoutError') timedOut = true;
  }
  const setup = ['BOOKING_HOST_REQUIRED', 'BOOKING_HOST_UPGRADE_REQUIRED', 'BOOKING_PERSONAL_ACCOUNT_REQUIRED'].includes(code);
  const access = httpStatus === 401 || httpStatus === 403 || reason === 'authentication_required';
  const invalidInput = code === 'BOOKING_COMMAND_INVALID' || reason === 'invalid_input';
  const verification = code === 'BOOKING_PROPERTY_UNVERIFIED';
  // Only an explicit pre-dispatch refusal can rule out an already submitted
  // write. A timeout, lost worker, malformed reply or HTTP error cannot.
  const refused = !progress.dispatched || reason === 'invalid_input' || reason === 'stale_frame';
  const outcome = refused ? 'not_dispatched' : write ? 'unknown' : 'confirmed_failed';
  const host = env.TRELIO_HOST_RUNTIME_VERSION;
  return skillFailure({ schemaVersion: 1, state: 'error', code, ...(reason ? { reason } : {}),
    diagnostic: {
      contract: 'trelio.skill-diagnostic/v1', code, operation, operationKind: write ? 'write' : 'read',
      category: invalidInput ? 'validation' : setup ? 'setup' : access ? 'access' : httpStatus ? 'provider' : 'runtime',
      stage: !progress.dispatched ? 'preflight' : verification ? 'verification'
        : code === 'BOOKING_RUNTIME_FAILED' ? 'request' : 'response',
      outcome, checks: [{ check: 'HOST_DISPATCH', result: progress.dispatched ? 'passed' : 'not_checked' }],
      evidence: { ...(httpStatus ? { httpStatus } : {}), ...(timedOut ? { timedOut } : {}) },
      versions: { skill: RUNTIME_VERSION, host: /^\d+\.\d+\.\d+$/u.test(host ?? '') ? host : null,
        platform: ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : 'unknown' },
      recovery: { action: code === 'BOOKING_HOST_UPGRADE_REQUIRED' ? 'update' : setup ? 'configure'
        : invalidInput ? 'none' : 'read_status', retry: 'forbidden', diagnosticComplete: invalidInput || verification },
    } }, cause);
}

// A tool importing the module from stdin has "-" instead of a script path.
// Resolve actual files so the CLI still runs through a symlinked package root.
if (process.argv[1] && await realpath(process.argv[1]).catch(() => '') === await realpath(fileURLToPath(import.meta.url))) {
  const result = await executeBooking(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result) + '\n');
  if (result.state === 'error') process.exitCode = 1;
}
