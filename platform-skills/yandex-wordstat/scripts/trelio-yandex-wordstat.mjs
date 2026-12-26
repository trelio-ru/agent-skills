#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const skillId = 'yandex-wordstat';
const version = '1.0.1';
const minimumHostVersion = '3.36.7';
const home = 'https://wordstat.yandex.ru/';
const origin = new URL(home).origin;
const signIn = new URL('https://passport.yandex.ru/auth');
signIn.searchParams.set('retpath', home);
const point = { frameId: 'string', x: 'integer', y: 'integer' };
const commands = {
  commands: {}, doctor: {}, status: {}, wait: {}, setup: {}, 'show-login': {}, ready: {}, close: {},
  open: {},
  'read-text': { query: 'string?', offset: 'integer?', controlQuery: 'string?', controlOffset: 'integer?' },
  screenshot: {},
  click: point,
  scroll: { ...point, deltaY: 'integer', deltaX: 'integer?' },
  // The host pipes the phrase via browserText. The command carries only
  // the fresh frame, so keyword text stays out of argv.
  'type-text': { frameId: 'string' },
  key: { frameId: 'string', key: 'string' },
  'download-attachment': point,
};

function invalidCommand() {
  throw new Error('WORDSTAT_COMMAND_INVALID');
}

function parseCommand([operation, ...flags]) {
  if (!Object.hasOwn(commands, operation) || flags.length % 2) invalidCommand();
  const fields = commands[operation];
  const args = {};
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const value = flags[index + 1];
    const field = flag.startsWith('--') ? flag.slice(2) : '';
    if (!Object.hasOwn(fields, field) || Object.hasOwn(args, field)) invalidCommand();
    if (fields[field].startsWith('integer')) {
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) invalidCommand();
      args[field] = Number(value);
    } else {
      args[field] = value;
    }
  }
  if (Object.entries(fields).some(([field, type]) => !type.endsWith('?') && !Object.hasOwn(args, field))) {
    invalidCommand();
  }
  return { operation, args };
}

export async function runWordstat(argv, env = process.env, stdin = process.stdin) {
  // Account discovery must work before the host binds a personal account.
  // Wordstat has no legacy profile to import from another Yandex skill.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  let { operation, args } = parseCommand(argv);
  if (operation === 'commands') return { schemaVersion: 1, commands };
  if (operation === 'doctor') return { schemaVersion: 1, version, minimumHostVersion };
  if (env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1' || !env.TRELIO_SKILL_ACCOUNT_JSON) {
    throw new Error('WORDSTAT_PERSONAL_ACCOUNT_REQUIRED');
  }
  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (env.TRELIO_SKILL_ID !== skillId || hostUrl.protocol !== 'file:') throw new Error('WORDSTAT_HOST_REQUIRED');
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
      || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
      || (operation === 'download-attachment' && host.VISUAL_ATTACHMENT_FILE_API !== 'trelio.visual-attachment-file/v1')
      || typeof host.runVisualSession !== 'function') throw new Error('WORDSTAT_HOST_UPGRADE_REQUIRED');

  if (operation === 'setup') {
    // The public Wordstat landing page can hide the sign-in entry behind a
    // promo. Open the provider's actual login form with a fixed return URL.
    args = { url: signIn.href };
  } else if (operation === 'open') {
    args = { url: home };
    operation = 'navigate';
  } else if (operation === 'type-text') {
    const { readSkillBrowserText } = await import(new URL('trelio-browser-session.mjs', hostUrl));
    args.text = await readSkillBrowserText(stdin);
  }

  // Only setup/show-login may hand the profile to the user. The same host
  // owns the stopped-profile save and the next hidden launch. The domain
  // includes Yandex ID's parent-domain cookies needed after the return.
  return host.runVisualSession({
    origins: [origin], domains: ['yandex.ru'],
    presentation: 'hidden', observationMode: 'text', semanticControls: true,
    attachmentDownloads: true, operation, args, env,
  });
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    const result = await runWordstat(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result) + '\n');
    if (result.state === 'error') process.exitCode = 1;
  } catch (error) {
    // Native errors can contain private URLs or paths; expose only known codes.
    const codes = ['WORDSTAT_COMMAND_INVALID', 'WORDSTAT_PERSONAL_ACCOUNT_REQUIRED',
      'WORDSTAT_HOST_REQUIRED', 'WORDSTAT_HOST_UPGRADE_REQUIRED', 'SKILL_BROWSER_TEXT_INVALID'];
    const code = codes.includes(error.message) ? error.message : 'WORDSTAT_RUNTIME_FAILED';
    process.stdout.write(JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error', code }, error)) + '\n');
    process.exitCode = 1;
  }
}
