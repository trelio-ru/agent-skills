#!/usr/bin/env node
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const skillId = '1c-enterprise';
const runtimeVersion = '1.1.3';
const minimumHostVersion = '3.38.22';
const frame = { frameId: 'string' };
const point = { ...frame, x: 'integer', y: 'integer' };
const browserCommands = {
  navigate: {}, setup: {}, authenticate: {}, 'credentials-setup': {},
  'credentials-status': {}, 'credentials-forget': {}, status: {}, wait: {},
  'show-login': {}, ready: {}, close: {}, screenshot: {}, click: point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  'type-text': { ...frame, text: 'string' }, key: { ...frame, key: 'string' },
  'download-attachment': point,
};
const commands = Object.fromEntries(Object.entries(browserCommands)
  .map(([command, fields]) => [command, { base: 'string', entry: 'string?', 'post-path': 'string?', ...fields }]));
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
  const base = publication(address);
  return { operation, base, entryPath: publicationPath(entry, base),
    postPath: publicationPath(postPath, base), args };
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

export async function runOneC(argv, env = process.env) {
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  if (argv.length === 1 && argv[0] === 'commands') return { schemaVersion: 1, commands };
  if (argv.length === 1 && argv[0] === 'doctor')
    return { schemaVersion: 1, runtimeVersion, minimumHostVersion, hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL) };

  const { base, entryPath, postPath, operation, args } = parseCommand(argv);
  const moduleUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (env.TRELIO_SKILL_ID !== skillId || moduleUrl.protocol !== 'file:') fail('ONE_C_HOST_REQUIRED');
  if (!env.TRELIO_SKILL_ACCOUNT_JSON || env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1')
    fail('ONE_C_ACCOUNT_REQUIRED');
  const host = await import(moduleUrl.href);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_AUTHENTICATION_DOCUMENT_API !== 'trelio.protected-browser-auth-document/v1'
    || host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1'
    || typeof host.runVisualSession !== 'function') fail('ONE_C_HOST_UPGRADE_REQUIRED');

  // Bind normal actions and the vault to the same personal account/worker.
  // Normal links (including manual SSO) can navigate, but the only protected
  // password delivery is the signed form at this exact publication path.
  return host.runVisualSession({
    origins: [base.origin], externalNavigation: true, profileAuthentication: true,
    presentation: 'hidden', attachmentDownloads: true,
    // 1C exports native MXL and can use configuration-specific formats.
    // Reuse the host's opaque attachment receipt for explicit file responses.
    // An empty list adds no file-only origins to normal browser navigation.
    attachmentFilePolicy: { origins: [] },
    authentication: passwordRecipe(base, entryPath, postPath),
    operation, args: operation === 'setup' || operation === 'navigate' ? { url: new URL(entryPath || base.href, base).href } : args, env,
  });
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try { process.stdout.write(`${JSON.stringify(await runOneC(process.argv.slice(2)))}\n`); }
  catch (error) {
    // Error messages from the browser, host or filesystem can contain
    // private addresses or session state. Only fixed provider codes leave.
    const codes = ['ONE_C_COMMAND_INVALID', 'ONE_C_HOST_REQUIRED', 'ONE_C_ACCOUNT_REQUIRED', 'ONE_C_HOST_UPGRADE_REQUIRED'];
    const code = codes.includes(error?.message) ? error.message : 'ONE_C_RUNTIME_FAILED';
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, state: 'error', code })}\n`);
    process.exitCode = 1;
  }
}
