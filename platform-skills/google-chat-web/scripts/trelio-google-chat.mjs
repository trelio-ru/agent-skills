#!/usr/bin/env node
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const skillId = 'google-chat-web';
const chat = 'https://chat.google.com';
const gmail = 'https://mail.google.com';
const chatHome = chat + '/';
const gmailChat = gmail + '/mail/u/0/#chat/home';
const setupUrl = 'https://accounts.google.com/ServiceLogin?continue=' + encodeURIComponent(chatHome);
// The apex is the signed scope for shared session cookies. Listing exact
// origins avoids granting navigation to arbitrary Google subdomains.
const origins = [chat, gmail, 'https://accounts.google.com', 'https://google.com'];
const commands = [
  'commands', 'setup', 'show-login', 'ready', 'status', 'wait', 'close',
  'open-chat', 'open-gmail-chat', 'read-chat', 'read-gmail-chat',
];
const error = reason => ({ state: 'error', reason });

export async function runGoogleChat(argv, env = process.env) {
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  const [command, flag, position] = argv;
  const read = command === 'read-chat' || command === 'read-gmail-chat';
  const offset = read && argv.length === 3 && flag === '--offset' && /^(?:0|[1-9]\d{0,5})$/u.test(position)
    ? Number(position) : undefined;
  if (!commands.includes(command) || argv.length !== 1 && (offset === undefined || offset > 100_000))
    return error('invalid_input');
  if (command === 'commands') return { commands };

  const moduleUrl = env.TRELIO_VISUAL_SESSION_MODULE_URL;
  if (env.TRELIO_SKILL_ID !== skillId || !moduleUrl?.startsWith('file:')) return error('managed_host_required');
  const host = await import(moduleUrl);
  if (host.VISUAL_EXACT_PAGE_ROUTE_API !== 'trelio.visual-exact-page-route/v1'
    || typeof host.runVisualSession !== 'function') return error('managed_host_upgrade_required');

  let operation = command, args = {};
  if (command === 'setup') args = { url: setupUrl };
  else if (command === 'open-chat' || command === 'open-gmail-chat') {
    operation = 'navigate';
    args = { url: command === 'open-chat' ? chatHome : gmailChat };
  } else if (read) {
    operation = 'read-text';
    args = { includeControls: false, ...(offset === undefined ? {} : { offset }),
      ...(command === 'read-gmail-chat' ? { expectedPageUrl: gmailChat } : {}) };
  }
  const run = (operation, args) => host.runVisualSession({ origins, externalNavigation: false,
    presentation: 'hidden', semanticControls: true, observationMode: 'text', operation, args, env });
  let view = await run(operation, args);
  // Observe the original detached startup. A wait never dispatches that
  // navigation again or opens a fallback page on the user's behalf.
  if (operation === 'navigate' && view.state === 'preparing') view = await run('wait', {});
  const { state, sessionId, documentDiagnostic } = view;
  const reason = view.authenticationDiagnostic ?? view.reason;
  const receipt = { state, reason, ...(sessionId ? { sessionId } : {}),
    ...(documentDiagnostic ? { documentDiagnostic } : {}) };
  if (command === 'open-chat' && ['navigation_origin_mismatch', 'navigation_frame_unavailable'].includes(reason))
    return { ...receipt, nextCommand: 'open-gmail-chat' };
  if (command === 'setup' || command === 'show-login' || command === 'ready') return view;
  if (!read || state !== 'ready') {
    // The read-only task policy signs plain JSON outcomes, including refusals.
    // Navigation and status do not return incidental page text or the URL.
    return receipt;
  }
  const routeVerified = command === 'read-gmail-chat'
    ? view.pageVerified === true
    : typeof view.pageUrl === 'string' && URL.parse(view.pageUrl)?.origin === chat;
  if (view.credentialContentOmitted) return error('credential_form_visible');
  if (!routeVerified || typeof view.text !== 'string') {
    return { ...receipt, ...error('chat_document_unverified'),
      ...(command === 'read-chat' ? { nextCommand: 'open-gmail-chat' } : {}) };
  }
  return { ...receipt, text: view.text, nextOffset: view.nextOffset ?? null, scanLimited: view.scanLimited === true };
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  // Neither raw browser exceptions nor their private URLs reach stdout.
  const result = await runGoogleChat(process.argv.slice(2)).catch(() => error('managed_browser_failed'));
  process.stdout.write(JSON.stringify(result) + '\n');
}
