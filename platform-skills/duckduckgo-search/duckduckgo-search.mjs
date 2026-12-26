import { prepareDiagnostics } from '../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const skillId = 'duckduckgo-search';
const searchPage = 'https://duckduckgo.com/';
const origin = new URL(searchPage).origin;
const minimumHostVersion = '3.40.22';

const commands = {
  doctor: {},
  open: {},
  search: {},
  status: {},
  wait: {},
  'read-text': { query: 'string?', offset: 'integer?', controlQuery: 'string?', controlOffset: 'integer?' },
  screenshot: {},
  click: { frameId: 'string', x: 'integer', y: 'integer' },
  scroll: { frameId: 'string', x: 'integer', y: 'integer', deltaY: 'integer' },
  'type-text': { frameId: 'string' },
  'answer-ready': { frameId: 'string' },
  'open-source': { url: 'string' },
  'show-login': {},
  ready: {},
  close: {},
};

const invalidInput = () => { throw new Error('MANAGED_SEARCH_INVALID_INPUT'); };

function parse(argv) {
  const [operation, ...flags] = argv;
  if (!Object.hasOwn(commands, operation) || flags.length % 2 !== 0) invalidInput();
  const specification = commands[operation];
  const args = {};

  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index];
    const value = flags[index + 1];
    const name = flag.slice(2);
    if (!flag.startsWith('--') || !Object.hasOwn(specification, name) || !value
      || Object.hasOwn(args, name)) invalidInput();

    if (specification[name].startsWith('integer')) {
      const number = Number(value);
      if (!/^-?\d+$/u.test(value) || !Number.isSafeInteger(number)) invalidInput();
      args[name] = number;
    } else {
      args[name] = value;
    }
  }

  for (const [name, field] of Object.entries(specification)) {
    if (!field.endsWith('?') && !Object.hasOwn(args, name)) invalidInput();
  }
  return { operation, args };
}

function searchUrl(input) {
  // URLSearchParams keeps operators, Unicode and literal ampersands in one q
  // value. Query data can never replace the signed provider origin or path.
  const text = input?.text;
  if (typeof text !== 'string' || Object.keys(input).length !== 1 || !text.trim()
    || !text.isWellFormed() || text.includes('\0') || text.length > 4000) invalidInput();
  const url = new URL(searchPage);
  url.searchParams.set('q', text);
  return url.href;
}

export async function run(argv, env = process.env, stdin = process.stdin) {
  // The host can discover accounts before a browser exists. There is no
  // legacy provider store to touch or migrate, even on a previously used device.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') {
    return { schemaVersion: 1, accounts: [] };
  }
  if (argv.length === 1 && argv[0] === 'commands') {
    return { schemaVersion: 1, commands };
  }

  const typed = argv.at(-1) === '--input-stdin';
  let { operation, args } = parse(typed ? argv.slice(0, -1) : argv);
  if (typed !== (operation === 'search')) invalidInput();
  if (operation === 'doctor') {
    return { schemaVersion: 1, hostVisualAvailable: Boolean(env.TRELIO_VISUAL_SESSION_MODULE_URL), minimumHostVersion };
  }

  const hostUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL || 'about:blank');
  if (hostUrl.protocol !== 'file:' || env.TRELIO_SKILL_ID !== skillId) {
    throw new Error('MANAGED_SEARCH_HOST_REQUIRED');
  }
  const host = await import(hostUrl);
  if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
    || host.VISUAL_EXTERNAL_NAVIGATION_API !== 'trelio.visual-external-navigation/v1'
    || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
    || typeof host.runVisualSession !== 'function') {
    throw new Error('MANAGED_SEARCH_HOST_UPGRADE_REQUIRED');
  }

  if (operation === 'search' || operation === 'type-text') {
    // The host supplies payloads on stdin. Query and form text stay out of argv
    // and never travel through fallback files, shell commands or error messages.
    const browserInput = await import(new URL('trelio-browser-session.mjs', hostUrl));
    if (operation === 'search') {
      const value = await browserInput.readSkillInput(stdin).catch(invalidInput);
      operation = 'submit';
      args = { action: 'navigate', url: searchUrl(value) };
    } else {
      args.text = await browserInput.readSkillBrowserText(stdin).catch(invalidInput);
    }
  } else if (operation === 'open' || operation === 'open-source') {
    // The host validates HTTP(S) destination and redirects. A source visit is
    // ordinary navigation and does not reset or consume the search interval.
    args = { url: operation === 'open' ? new URL('/', searchPage).href : args.url };
    operation = 'navigate';
  } else if (operation === 'answer-ready') {
    // Only the fresh result frame can confirm a pending submission. Chromium
    // and the host own its lifecycle, pacing and all observed error states.
    operation = 'request-ready';
  }

  return host.runVisualSession({
    origins: [origin],
    externalNavigation: true,
    presentation: 'hidden',
    observationMode: 'text',
    semanticControls: true,
    operation,
    args,
    env,
  });
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.write(JSON.stringify(await run(process.argv.slice(2))) + '\n');
  } catch (error) {
    // Native errors may carry an input URL or page text. Only these stable
    // adapter codes can cross the CLI boundary.
    const codes = ['MANAGED_SEARCH_INVALID_INPUT', 'MANAGED_SEARCH_HOST_REQUIRED', 'MANAGED_SEARCH_HOST_UPGRADE_REQUIRED'];
    const code = codes.includes(error.message) ? error.message : 'MANAGED_SEARCH_RUNTIME_FAILED';
    process.stdout.write(JSON.stringify(skillFailure({ schemaVersion: 1, state: 'error', code }, error)) + '\n');
    process.exitCode = 1;
  }
}
