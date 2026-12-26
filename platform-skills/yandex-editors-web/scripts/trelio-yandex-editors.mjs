#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillId = 'yandex-editors-web';
const version = '1.0.1';
const minimumHostVersion = '3.39.5';
const homes = { drive: 'https://disk.yandex.ru/', documents: 'https://docs.yandex.ru/' };
const sharedOrigins = ['https://disk.yandex.ru', 'https://disk.yandex.com', 'https://yadi.sk'];
const signIn = new URL('https://passport.yandex.ru/auth');
signIn.searchParams.set('retpath', 'https://disk.yandex.ru/client/disk');

const point = { frameId: 'string', x: 'integer', y: 'integer' };
const commands = {
  commands: {}, doctor: {}, status: {}, wait: {}, close: {}, setup: {}, 'show-login': {}, ready: {},
  'open-home': { editor: 'string' },
  'open-shared': { url: 'string' },
  navigate: { url: 'string' },
  'read-text': { query: 'string?', offset: 'integer?', controlQuery: 'string?', controlOffset: 'integer?' },
  screenshot: {},
  click: point,
  'follow-link': point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  key: { frameId: 'string', key: 'string' },
  // Work text is delivered by the shared host in a private stdin frame.
  'type-text': { frameId: 'string' },
  'download-attachment': point,
  'upload-file': { ...point, file: 'string' },
};
const guestCommands = new Set(['open-shared', 'read-text', 'screenshot', 'scroll',
  'click', 'download-attachment', 'status', 'wait', 'close']);
// File buttons may also dispatch a click. A lost reply still calls for a
// read-back of the current page or file receipt before another click.
const writeCommands = new Set(['setup', 'show-login', 'ready', 'click', 'key', 'type-text', 'upload-file', 'download-attachment']);
const preDispatchRefusals = new Set(['invalid_input', 'stale_frame', 'credential_form_visible', 'manual_control_active']);
const resultKinds = new Set(['trelio.visual-browser/v1', 'trelio.browser-text/v1', 'trelio.browser-file/v1']);
const resultStates = new Set(['not_configured', 'preparing', 'manual_input_required', 'saved_unverified', 'ready', 'closed', 'error']);
const browserReasons = new Set([...preDispatchRefusals, 'authentication_required', 'authentication_setup_required',
  'http_document_failure', 'navigation_blocked', 'navigation_origin_mismatch', 'document_blocked',
  'attachment_link_required', 'attachment_too_large', 'attachment_unsupported', 'upload_control_required',
  'lease_expired', 'session_closed', 'session_busy', 'observation_mode_mismatch', 'tab_limit_reached',
  'operation_failed', 'bootstrap_failed', 'browser_process_lost', 'storage_unavailable', 'storage_corrupt']);

class SkillFailure extends Error {}
const invalid = () => { throw new SkillFailure('YAE_COMMAND_INVALID'); };

function parseCommand([operation, ...flags]) {
  if (!Object.hasOwn(commands, operation) || flags.length % 2) invalid();
  const fields = commands[operation];
  const args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const [flag, value] = [flags[index], flags[index + 1]];
    const field = flag.startsWith('--') ? flag.slice(2) : '';
    if (!Object.hasOwn(fields, field) || Object.hasOwn(args, field)) invalid();
    if (fields[field].startsWith('integer')) {
      // Reject empty numeric input rather than silently clicking at zero.
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid();
      args[field] = Number(value);
    } else args[field] = value;
  }
  for (const [field, type] of Object.entries(fields)) {
    if (!type.endsWith('?') && !Object.hasOwn(args, field)) invalid();
  }
  return { operation, args };
}

function browserTarget(operation, args) {
  if (operation === 'setup') return { operation, args: { url: signIn.href } };
  if (operation === 'open-home') {
    if (!Object.hasOwn(homes, args.editor)) invalid();
    return { operation: 'navigate', args: { url: homes[args.editor] } };
  }
  if (operation === 'open-shared') {
    // Limit this guest entry point to links published by Disk. Keep the
    // original query, which can select a child of a shared folder.
    let target;
    try { target = new URL(args.url); } catch { invalid(); }
    if (!sharedOrigins.includes(target.origin) || target.username || target.password
      || !/^\/[id]\/[\w-]+\/?$/u.test(target.pathname)) invalid();
    return { operation: 'navigate', args: { url: target.href } };
  }
  if (operation === 'upload-file') {
    const { file, ...control } = args;
    if (!isAbsolute(file)) invalid();
    return { operation: 'upload-files', args: { ...control, files: [file] } };
  }
  return { operation, args };
}

function failure(code, { operation, hostVersion, stage, write, checks, outcome, category = 'runtime', action = 'read_status', result }) {
  const { reason, httpStatus } = result ?? {};
  // Only provider-defined codes and bounded native metadata are safe to
  // report. Exceptions and host replies may contain private links or text.
  return { schemaVersion: 1, state: 'error', code,
    ...(browserReasons.has(reason) ? { browserReason: reason } : {}),
    diagnostic: { contract: 'trelio.skill-diagnostic/v1', code, category, stage,
      operationKind: write ? 'write' : 'read', operation, outcome, checks,
      evidence: Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599 ? { httpStatus } : {},
      versions: { skill: version, host: /^\d+\.\d+\.\d+$/u.test(hostVersion ?? '') ? hostVersion : null,
        platform: ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : 'unknown' },
      recovery: { action, retry: 'forbidden', diagnosticComplete: code === 'YAE_COMMAND_INVALID' } },
  };
}

export async function runYandexEditors(argv, env = process.env, stdin = process.stdin) {
  // Cold discovery precedes account selection. This provider never imports
  // a session from Wordstat, another skill or the user's Chrome profile.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  let operation = 'unknown', write = false, dispatched = false;
  const checks = [];
  const fail = (code, options = {}) => failure(code, { operation, write, checks,
    hostVersion: env.TRELIO_HOST_RUNTIME_VERSION, stage: dispatched ? 'response' : 'preflight',
    outcome: write && dispatched ? 'unknown' : 'not_dispatched', ...options });
  try {
    const parsed = parseCommand(argv);
    operation = parsed.operation;
    if (operation === 'commands') return { schemaVersion: 1, commands };
    if (operation === 'doctor') return { schemaVersion: 1, version, minimumHostVersion,
      hostModuleAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL), browser: 'not_checked', connection: 'not_checked' };
    write = writeCommands.has(operation);
    const target = browserTarget(operation, parsed.args);
    checks.push({ check: 'COMMAND_VALIDATION', result: 'passed' });

    const guest = env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1';
    if (guest ? !guestCommands.has(operation) : !env.TRELIO_SKILL_ACCOUNT_JSON) {
      return fail('YAE_PERSONAL_ACCOUNT_REQUIRED', { category: 'setup', action: 'configure' });
    }
    let adapter;
    try { adapter = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL); } catch {}
    if (env.TRELIO_SKILL_ID !== skillId || adapter?.protocol !== 'file:') {
      return fail('YAE_HOST_REQUIRED', { category: 'setup', action: 'configure' });
    }
    const host = await import(adapter.href);
    const supported = typeof host.runVisualSession === 'function'
      && host.VISUAL_PRESENTATION_API === 'trelio.visual-presentation/v1'
      && host.VISUAL_SEMANTIC_CONTROLS_API === 'trelio.visual-semantic-controls/v1'
      && host.VISUAL_ATTACHMENT_REDIRECT_API === 'trelio.visual-attachment-redirect/v1'
      && (guest || host.VISUAL_FILE_UPLOAD_API === 'trelio.visual-file-upload/v1');
    checks.push({ check: 'HOST_INTERFACE', result: supported ? 'passed' : 'failed' });
    if (!supported) return fail('YAE_HOST_UPGRADE_REQUIRED', { category: 'setup', action: 'update' });

    if (operation === 'type-text') {
      const { readSkillBrowserText } = await import(new URL('trelio-browser-session.mjs', adapter));
      target.args.text = await readSkillBrowserText(stdin);
    }
    dispatched = true;
    const result = await host.runVisualSession({
      // The visible login and subsequent headless run share the same host-owned
      // account. Guest navigation is confined to the supported Yandex surfaces.
      origins: [...sharedOrigins, 'https://docs.yandex.ru', 'https://docviewer.yandex.ru', 'https://passport.yandex.ru'],
      domains: ['yandex.ru', 'yandex.com'], externalNavigation: !guest,
      presentation: 'hidden', observationMode: 'text', semanticControls: true,
      // File redirects have a separate, download-only boundary in the host.
      attachmentDownloads: true, attachmentRedirectDomains: ['yandex.net'],
      fileUploads: !guest, ...target, env,
    });
    if (!resultKinds.has(result?.kind) || !resultStates.has(result.state)) return fail('YAE_RESULT_INVALID');
    if (result.state !== 'error') return result;
    const rejectedBeforeInput = preDispatchRefusals.has(result.reason);
    if (write && !rejectedBeforeInput) return skillFailure(fail('YAE_ACTION_UNKNOWN', { result }), result.diagnostic);
    const denied = [401, 403].includes(result.httpStatus) || result.reason === 'authentication_required';
    return skillFailure(fail('YAE_BROWSER_REFUSED', { result, category: denied ? 'access' : 'runtime',
      outcome: rejectedBeforeInput ? 'not_dispatched' : 'confirmed_failed' }), result.diagnostic);
  } catch (error) {
    if (error instanceof SkillFailure || error?.message === 'SKILL_BROWSER_TEXT_INVALID') {
      return fail(error.message, { category: 'validation', action: 'none' });
    }
    return skillFailure(fail(dispatched && write ? 'YAE_ACTION_UNKNOWN' : 'YAE_RUNTIME_FAILED'), error);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  const result = await runYandexEditors(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result.state === 'error' ? skillFailure(result) : result) + '\n');
  if (result.state === 'error') process.exitCode = 1;
}
