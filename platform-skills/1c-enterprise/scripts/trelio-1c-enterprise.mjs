#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const skillId = '1c-enterprise';
const runtimeVersion = '1.2.0';
const minimumHostVersion = '3.47.0';
const frame = { frameId: 'string' };
const point = { ...frame, x: 'integer', y: 'integer' };
const browserCommands = {
  'open-and-sign-in': {}, navigate: {}, setup: {}, authenticate: {}, 'credentials-setup': {},
  'credentials-status': {}, 'credentials-forget': {}, status: {}, wait: {},
  'show-login': {}, ready: {}, close: {}, screenshot: {}, click: point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  'type-text': { ...frame, text: 'string' }, key: { ...frame, key: 'string' },
  'download-attachment': point,
};
const commands = Object.fromEntries(Object.entries(browserCommands)
  .map(([command, fields]) => [command, { base: command === 'credentials-setup' ? 'string' : 'string?',
    entry: 'string?', 'post-path': 'string?', ...fields }]));
const fail = code => { throw new Error(code); };
const badCommand = () => fail('ONE_C_COMMAND_INVALID');

function publication(input) {
  if (typeof input !== 'string' || input.length > 960
    || /[\s?#\\]|%(?:2f|5c|2e)/iu.test(input)
    || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(input)) badCommand();
  let url;
  try { url = new URL(input); } catch { badCommand(); }
  // The endpoint is a publication directory. A copied session link or a
  // subdocument is never a credential identity. Require a canonical HTTPS
  // address so the setup label and destination describe the same site, and
  // do not collapse distinct publication prefixes on the same origin.
  if (url.protocol !== 'https:' || url.username || url.password
    || url.href !== input || !url.pathname.endsWith('/') || url.pathname.includes('//')) badCommand();
  return url;
}

function publicationPath(value, base) {
  if (value === undefined) return undefined;
  // Keep the locally reviewed entry and POST target inside this publication.
  // No path can carry a query, token, sibling prefix or configured selector.
  if (value.length > 960 || /[\s?#\\]|%(?:2f|5c|2e)/iu.test(value)
    || !value.startsWith(base.pathname) || value.includes('//')
    || new URL(value, base).pathname !== value) badCommand();
  return value;
}

function publicationRoute(address, entry, postPath) {
  const base = publication(address);
  return { base: base.href, entry: publicationPath(entry, base), postPath: publicationPath(postPath, base) };
}

function parseCommand([operation, ...flags]) {
  if (!Object.hasOwn(commands, operation) || flags.length % 2) badCommand();
  const fields = commands[operation], input = {};
  for (let index = 0; index < flags.length; index += 2) {
    const [option, value] = flags.slice(index, index + 2);
    if (typeof option !== 'string' || !option.startsWith('--') || typeof value !== 'string') badCommand();
    const key = option.slice(2);
    if (!Object.hasOwn(fields, key) || Object.hasOwn(input, key)) badCommand();
    if (fields[key].startsWith('integer')) {
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) badCommand();
      input[key] = Number(value);
    } else {
      input[key] = value;
    }
  }
  for (const [key, type] of Object.entries(fields))
    if (!type.endsWith('?') && !Object.hasOwn(input, key)) badCommand();
  const { base: address, entry, 'post-path': postPath, ...args } = input;
  // A path override without the reviewed base could accidentally combine
  // parameters from two different publications on the same server.
  if (address === undefined && (entry !== undefined || postPath !== undefined)) badCommand();
  return { operation, route: address === undefined ? undefined : publicationRoute(address, entry, postPath), args };
}

async function publicationSettings(host, moduleUrl, env) {
  // Resolve the same device account as the browser, including accounts
  // created by another client. A display name or shared catalogue comment
  // never selects a destination. Only non-secret, canonical paths live here.
  const local = await import(new URL('./trelio-workspace.mjs', moduleUrl));
  const sessions = await import(new URL('./trelio-browser-session.mjs', moduleUrl));
  const { prepareVisualPrivateDirectory } = await import(new URL('./trelio-visual-bootstrap.mjs', moduleUrl));
  const binding = host.visualSessionBinding(env);
  const directory = join(local.resolveSkillVisualStorageDirectory(binding.storageProfile), 'visual-browser', binding.scope);
  const file = join(directory, 'one-c-publication.json');
  async function read() {
    await prepareVisualPrivateDirectory(directory);
    const record = await local.readPrivateJsonFile(file, { maximumBytes: 8192, fatalUtf8: true });
    if (Object.keys(record).length === 0) return undefined;
    if (record.schemaVersion !== 1) fail('ONE_C_RUNTIME_FAILED');
    return publicationRoute(record.base, record.entry, record.postPath);
  }
  // Never hold the account mutex while calling the worker. It owns the same
  // lock for encrypted state. A late result from an older chat cannot replace
  // a different routing decision made while the worker was busy.
  const initial = await sessions.withBrowserAccountState(directory, read);
  return {
    initial,
    async save(route) {
      await sessions.withBrowserAccountState(directory, async () => {
        if (JSON.stringify(await read()) !== JSON.stringify(initial)) return;
        await local.writePrivateJsonFile(file, route ? { schemaVersion: 1, ...route } : {});
      });
    },
  };
}

function passwordRecipe(base, entryPath, postPath) {
  const standardPath = new URL('authform.html', base).pathname;
  // The modern platform form has two controls that default to type=submit,
  // including a QR action. Its signed positive match selects only the
  // password sign-in. Other layouts use native field semantics. Requiring
  // one visible matched field/button keeps ambiguous controls out of scope.
  const ordinaryForm = 'form:not(#authWindow_basic):has(input[type="password"])';
  const namedLogin = 'input:is([autocomplete="username" i],[name="username" i],[name="login" i],[name="user" i])';
  const plainLogin = 'input:is(:not([type]),[type="text" i],[type="email" i],[type="tel" i]):not([autocomplete="one-time-code" i],[inputmode="numeric" i])';
  const paths = [...new Set([standardPath, base.pathname, entryPath].filter(Boolean))];
  const steps = paths.flatMap((documentPath, index) => {
    const binding = { origin: base.origin, documentPath, protectedPasswordPost: true,
      ...(postPath ? { postActionPath: postPath } : {}),
      manual: ['#authWindow_twoFactor', '#authWindow_emailCode', '#authWindow_passwordChange', '#authWindow_passwordRecovery'] };
    return [{
      ...binding, id: `platform-form-${index}`, challenge: '#authWindow_basic',
      fields: { login: '#authWindow_basic_login', password: '#authWindow_basic_password' },
      submit: '#authWindow_basic_okButton',
    }, {
      ...binding, id: `standard-form-${index}`, challenge: ordinaryForm,
      fields: {
        // A wrapper may use generated field names. In the absence of a
        // semantic login field, the host requires a single visible text
        // candidate in the same form as the only password and submit.
        login: `${ordinaryForm} ${namedLogin},${ordinaryForm}:not(:has(${namedLogin})) ${plainLogin}`,
        password: `${ordinaryForm} input[type="password"]:not([autocomplete="new-password" i])`,
      },
      submit: `${ordinaryForm} :is(button[type="submit" i],button:not([type]),input[type="submit" i])`,
    }];
  });
  const successPaths = [...new Set([new URL('mainform.html', base).pathname, base.pathname])];
  // The platform mounts its real application inside mainSurface. The older
  // surface selector matched a splash/error layer that 1C hides on startup.
  // Require the rendered application, not the empty shell served before login.
  const workspace = 'body.main-form #mainSurface:has(> :not([hidden]))';
  return {
    steps,
    // The 1C platform can take several minutes to initialize the workspace
    // after accepting the form. All supported layouts use the same wait.
    postSubmitTimeoutMs: 300_000,
    success: successPaths.map(documentPath => ({
      origin: base.origin, documentPath, selector: workspace,
    })),
    setup: { paragraphs: [
      `Веб-публикация 1С: ${base.href}`,
      ...(entryPath ? [`Дополнительный путь формы входа: ${entryPath}`] : []),
      ...(postPath ? [`Адрес отправки формы (POST): ${postPath}`] : []),
      'Сохранённые данные используются только для формы входа этой базы. Если сайт переведёт на внешний сервис или попросит подтверждение, завершите этот шаг штатным способом.',
    ], links: [] },
  };
}

// All layouts above use just login and password. The host checks both for
// presence before filling and reports a missing pair as setup_required.
// With no mail/OTP steps, authentication_required therefore means that the
// initial probe matched neither a workspace nor one usable signed form.
// A timeout is possible only after the browser acknowledged the submit click.
// It says nothing about HTTP delivery or the server's decision. An unknown
// outcome can include a lost acknowledgement, so never infer a safe retry.
const loginDiagnostics = new Map([
  ['authentication_required', { stage: 'form_not_recognized', submission: 'not_attempted' }],
  ['authentication_timeout', { stage: 'workspace_timeout', submission: 'click_confirmed' }],
  ['authentication_unknown', { stage: 'outcome_unknown', submission: 'unknown' }],
]);

function loginStatus(operation, result) {
  if (result.state !== 'manual_input_required' || !['authenticate', 'wait', 'status'].includes(operation))
    return result;
  const diagnostic = loginDiagnostics.get(result.reason);
  if (!diagnostic) return result;

  // Visual envelopes have a closed host schema. Return an ordinary provider
  // receipt for these three outcomes only, with the original status and
  // session metadata. No second probe or screenshot while input is gated.
  const { state, reason, sessionId, hasStoredSession } = result;
  return { schemaVersion: 1, state, reason, sessionId, hasStoredSession, loginDiagnostic: { ...diagnostic } };
}

export async function runOneC(argv, env = process.env) {
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  if (argv.length === 1 && argv[0] === 'doctor')
    return { schemaVersion: 1, runtimeVersion, minimumHostVersion, hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL) };

  const { route: supplied, operation, args } = parseCommand(argv);
  const moduleUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (env.TRELIO_SKILL_ID !== skillId || moduleUrl.protocol !== 'file:') fail('ONE_C_HOST_REQUIRED');
  if (!env.TRELIO_SKILL_ACCOUNT_JSON || env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1')
    fail('ONE_C_ACCOUNT_REQUIRED');
  const host = await import(moduleUrl.href);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_AUTHENTICATION_DOCUMENT_API !== 'trelio.protected-browser-auth-document/v1'
    // Older hosts silently ignore unknown options. Without this contract
    // simultaneous chats could open several licensed clients on one account.
    || host.VISUAL_ACCOUNT_QUEUE_API !== 'trelio.visual-account-queue/v1'
    || host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1'
    || typeof host.runVisualSession !== 'function' || typeof host.visualSessionBinding !== 'function')
    fail('ONE_C_HOST_UPGRADE_REQUIRED');

  const canRemember = ['credentials-status', 'wait', 'status'].includes(operation);
  const settings = !supplied || canRemember || operation === 'credentials-forget'
    ? await publicationSettings(host, moduleUrl, env) : undefined;
  const route = supplied ?? settings?.initial;
  // A pre-upgrade account has only a one-way credential fingerprint. Return
  // this ordinary setup result through the successful JSON pipe: the host
  // discards failed-process stdout and the operator needs the precise next step.
  if (!route) return { schemaVersion: 1, state: 'publication_required', code: 'ONE_C_PUBLICATION_REQUIRED' };
  const base = new URL(route.base);

  // Bind normal actions and the vault to the same personal account/worker.
  // Normal links (including manual SSO) can navigate, but the only protected
  // password delivery is the signed form at this exact publication path.
  const options = {
    origins: [base.origin], externalNavigation: true, profileAuthentication: true,
    // One account represents one publication. The detached host owns the
    // reservation from the first browser launch through close, including
    // manual sign-in. A waiting chat advances only on a live wait.
    // The host queues the page opening, never the password or an action.
    singleAccountSession: 'queue', presentation: 'hidden', attachmentDownloads: true,
    // 1C exports native MXL and can use configuration-specific formats.
    // Reuse the host's opaque attachment receipt for explicit file responses.
    // An empty list adds no file-only origins to normal browser navigation.
    attachmentFilePolicy: { origins: [] },
    authentication: passwordRecipe(base, route.entry, route.postPath), env,
  };
  // Loading the entry page alone can register an anonymous server session.
  // For an explicitly requested sign-in, continue in the same invocation
  // instead of parking a new client on the login screen between model turns.
  // Ordinary navigate remains observation-only, including on an expired login.
  const signIn = operation === 'open-and-sign-in';
  const command = signIn ? 'navigate' : operation;
  const result = await host.runVisualSession({ ...options, operation: command,
    args: command === 'setup' || command === 'navigate' ? { url: new URL(route.entry || base.href, base).href } : args });
  if (signIn && result.state === 'error' && result.reason === 'manual_control_active'
      && result.authenticationDiagnostic === 'credential_form_visible') {
    // Only the protected observer's positive result authorizes this transition.
    // The host still matches the exact publication and form before input.
    // Busy, manual input, pending or unknown outcomes never cause a retry.
    return loginStatus('authenticate', await host.runVisualSession({ ...options, operation: 'authenticate', args: {} }));
  }
  if (operation === 'credentials-forget' && result.state === 'not_configured') await settings.save(undefined);
  if (supplied && canRemember && result.state === 'saved_unverified'
    && (result.sessionId || !result.hasStoredSession)
    && JSON.stringify(settings.initial) !== JSON.stringify(route)) {
    // wait/status can describe just a saved browser snapshot and may observe
    // an existing worker with another recipe. Only credentials-status pins
    // the exact route and checks the saved pair. A session-bearing response
    // is a busy worker's state, never its credential verification receipt.
    const proof = operation === 'credentials-status' ? result
      : await host.runVisualSession({ ...options, operation: 'credentials-status', args: {} });
    if (proof.state === 'saved_unverified' && !proof.sessionId && !proof.hasStoredSession)
      await settings.save(route);
  }
  return loginStatus(operation, result);
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(`${JSON.stringify(await runOneC(process.argv.slice(2)))}\n`); }
  catch (error) {
    // Error messages from the browser, host or filesystem can contain
    // private addresses or session state. Only fixed provider codes leave.
    const codes = ['ONE_C_COMMAND_INVALID', 'ONE_C_HOST_REQUIRED', 'ONE_C_ACCOUNT_REQUIRED', 'ONE_C_HOST_UPGRADE_REQUIRED'];
    const code = codes.includes(error?.message) ? error.message : 'ONE_C_RUNTIME_FAILED';
    process.stdout.write(`${JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error', code }, error))}\n`);
    process.exitCode = 1;
  }
}
