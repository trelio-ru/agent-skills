import { prepareDiagnostics } from '../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpathSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { domainToASCII, domainToUnicode, pathToFileURL } from 'node:url';

const sourceUrl = 'https://www.reg.ru/whois/';
const availableZones = new Set(['ru', 'xn--p1ai', 'com']);
const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const inputLimit = 8;
const minHost = '3.36.9';
const searchField = /^Введите (?:имя )?домен(?:ное имя)?(?: или IP(?:-адрес)?)?$/iu;
const searchButton = /^Проверить(?: домен(?: на занятость)?)?$/iu;
const rateLimit = /you have exceeded allowed connection rate|превышено (?:допустимое )?количество запросов/iu;
const captcha = /подтвердите,? что вы не робот|проверка безопасности|captcha/iu;
const retryableObservations = new Set(['stale_frame', 'navigation_pending', 'not_started']);
const diagnosticPolicy = {
  INPUT_INVALID: ['validation', 'preflight', 'not_dispatched', 'none', 'forbidden'],
  HOST_UNAVAILABLE: ['runtime', 'startup', 'not_dispatched', 'update', 'forbidden'],
  BROWSER_UNAVAILABLE: ['runtime', 'response', 'confirmed_failed', 'retry_read', 'read_only'],
  PROVIDER_UNAVAILABLE: ['provider', 'response', 'confirmed_failed', 'retry_read', 'read_only'],
  PROVIDER_RATE_LIMITED: ['provider', 'response', 'confirmed_failed', 'none', 'forbidden'],
  CAPTCHA_REQUIRED: ['access', 'verification', 'confirmed_failed', 'none', 'forbidden'],
  RESULT_UNCONFIRMED: ['unknown', 'verification', 'unknown', 'read_status', 'read_only'],
  FORM_UNAVAILABLE: ['provider', 'preflight', 'not_dispatched', 'read_status', 'read_only'],
};

function error(code, evidence) {
  return Object.assign(new Error(code), { code, evidence });
}

function diagnostic(code, operation, env, evidence = {}) {
  const [category, stage, outcome, action, retry] = diagnosticPolicy[code];
  // The host/browser can include page text or private URLs in errors. Serialize
  // controlled codes and bounded numeric evidence only, never native exceptions.
  const host = env.TRELIO_RUNTIME_VERSION;
  return {
    contract: 'trelio.skill-diagnostic/v1', code, category, operationKind: 'read',
    operation, stage, outcome, checks: [],
    evidence: Number.isInteger(evidence?.httpStatus) && evidence.httpStatus >= 400 && evidence.httpStatus <= 599
      ? {httpStatus: evidence.httpStatus} : {},
    versions: {skill: '1.0.1', host: /^\d+\.\d+\.\d+$/u.test(host || '') ? host : null,
      platform: ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : 'unknown'},
    recovery: {action, retry, diagnosticComplete: code !== 'RESULT_UNCONFIRMED'},
  };
}

function canonicalName(value) {
  if (typeof value !== 'string' || value.length > 254) return null;
  const normalized = value.trim().normalize('NFC').replace(/\.$/u, '');
  // UTS #46 conversion is only applied to domain tokens. URL metacharacters,
  // ports, wildcard labels and control characters must never enter navigation.
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(normalized)) return null;
  const ascii = domainToASCII(normalized);
  return ascii.length <= 253 && ascii.split('.').every(part => dnsLabel.test(part)) ? ascii : null;
}

function boundedStrings(items) {
  return Array.isArray(items) && items.length > 0 && items.length <= inputLimit
    && items.every(item => typeof item === 'string' && item.length > 0 && item.length <= 254);
}

export function normalizeInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('INPUT_INVALID');
  const keys = Object.keys(input).sort().join(',');
  let domains;
  if (keys === 'domains' && boundedStrings(input.domains)) {
    domains = input.domains;
  } else if (keys === 'names,zones' && boundedStrings(input.names) && boundedStrings(input.zones)) {
    const zones = [...new Set(input.zones.map(zone => canonicalName(zone.replace(/^\./u, ''))))];
    if (zones.some(zone => !availableZones.has(zone)) || input.names.some(name => name.includes('.'))) {
      throw error('INPUT_INVALID');
    }
    domains = input.names.flatMap(name => zones.map(zone => `${name}.${zone}`));
  } else {
    throw error('INPUT_INVALID');
  }
  const seen = new Set();
  const result = [];
  for (const [inputIndex, original] of domains.entries()) {
    const value = canonicalName(original);
    // Never echo malformed URLs or other raw strings from the input. The index
    // is enough to map an invalid result back to its original element.
    if (!value) {
      result.push({inputIndex, status: 'invalid', reason: 'invalid_domain_name'});
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    const [label, zone, extra] = value.split('.');
    const domain = domainToUnicode(value);
    if (!zone || extra) result.push({domain, status: 'invalid', reason: 'expected_second_level_domain'});
    else if (!availableZones.has(zone)) result.push({domain, status: 'invalid', reason: 'unsupported_zone'});
    else if (zone === 'ru' && label.length < 2) result.push({domain, status: 'invalid', reason: 'invalid_domain_name'});
    else result.push({domain, ascii: value});
  }
  if (result.length > inputLimit) throw error('INPUT_INVALID');
  return result;
}

export function classifyResult(text, requested) {
  const lines = String(text || '').split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.includes('Whois-сервис')) return null;
  const formEnd = lines.indexOf('Проверить');
  if (formEnd < 0) return null;
  // The service can display ads and suggestions after the actual answer. The
  // first line immediately after the public form must be the exact queried name.
  // A match anywhere else (including the footer) is deliberately insufficient.
  const result = lines.slice(formEnd + 1, formEnd + 10);
  if (canonicalName(result[0]) !== requested) return null;
  const status = (result[1] || '').toLocaleLowerCase('ru');
  if (status === 'занят' || status === 'домен занят') return {status: 'taken'};
  if (['зарезервирован', 'недоступен для регистрации', 'домен недоступен для регистрации'].includes(status)) {
    return {status: 'unavailable'};
  }
  if (status !== 'свободен' && status !== 'домен свободен') return null;
  const offer = result.slice(2, 6).join(' ');
  if (!/зарегистрируйте домен прямо сейчас/iu.test(offer) || !result.slice(2, 8).includes('Зарегистрировать')) {
    return null;
  }
  const price = offer.match(/^([\d ]+) ₽\s*[—–-]/u)?.[1]?.replaceAll(' ', '');
  return {status: 'available', ...(price ? {registrationPrice: {amount: Number(price), currency: 'RUB'}} : {})};
}

function checkBrowser(out) {
  if (captcha.test(out?.text || '') || out?.reason === 'captcha_required') throw error('CAPTCHA_REQUIRED');
  const httpStatus = out?.diagnostic?.evidence?.httpStatus ?? out?.httpStatus;
  if (httpStatus === 429 || rateLimit.test(out?.text || '')) throw error('PROVIDER_RATE_LIMITED', {httpStatus});
  if (Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus <= 599) {
    throw error('PROVIDER_UNAVAILABLE', {httpStatus});
  }
  if (out?.state === 'error' && !retryableObservations.has(out.reason)) throw error('BROWSER_UNAVAILABLE');
  return out;
}

function control(out, role, pattern) {
  const matches = (out?.controls || []).filter(item => item.role === role && pattern.test(item.label));
  return matches.length === 1 ? matches[0] : null;
}

function click(runBrowser, out, item, operation = 'click') {
  return runBrowser(operation, {frameId: out.frameId, x: item.x, y: item.y,
    ...(operation === 'submit' ? {action: 'click'} : {})});
}

async function observe(runBrowser, first, pick, maxMs = 6500) {
  const deadline = Date.now() + maxMs;
  let out = checkBrowser(first);
  do {
    const value = pick(out);
    if (value) return value;
    // Startup and page hydration are independent. Refresh only the observation;
    // an empty view or stale frame never triggers a second provider submission.
    if (out?.state === 'preparing') checkBrowser(await runBrowser('wait'));
    await wait(350);
    out = checkBrowser(await runBrowser('read-text'));
  } while (Date.now() < deadline);
  return pick(out);
}

async function submitForm(runBrowser, domain) {
  const initial = await runBrowser('navigate', {url: sourceUrl});
  const pickForm = (out) => control(out, 'textbox', searchField) && control(out, 'button', searchButton) && out;
  const form = await observe(runBrowser, initial, pickForm);
  if (!form) throw error('FORM_UNAVAILABLE');
  const focused = checkBrowser(await click(runBrowser, form, control(form, 'textbox', searchField)));
  if (!focused?.frameId) throw error('FORM_UNAVAILABLE');
  const filled = checkBrowser(await runBrowser('type-text', {frameId: focused.frameId, text: domain}));
  const button = control(filled, 'button', searchButton);
  if (!filled?.frameId || !button) throw error('FORM_UNAVAILABLE');
  return click(runBrowser, filled, button, 'submit');
}

export async function executeCheck(input, runBrowser, env = {}, formOnly = false) {
  const operation = formOnly ? 'check-form' : 'check';
  const entries = normalizeInput(input);
  if (formOnly && entries.length !== 1) throw error('INPUT_INVALID');
  const results = [];
  let stopped;
  let previousDispatchAt = 0;
  for (const {ascii, ...entry} of entries) {
    if (!ascii) { results.push(entry); continue; }
    let answer;
    try {
      if (stopped) throw stopped;
      // A short, sequential scan for a single user request. Give the service
      // time between dispatches and stop the batch at its first rate warning.
      const delay = 1500 - (Date.now() - previousDispatchAt);
      if (delay > 0) await wait(delay);
      previousDispatchAt = Date.now();
      const url = new URL(sourceUrl);
      url.searchParams.set('dname', entry.domain);
      const initial = formOnly ? await submitForm(runBrowser, entry.domain) : await runBrowser('navigate', {url: url.href});
      answer = await observe(runBrowser, initial, out => classifyResult(out?.text, ascii));
      if (!answer) throw error('RESULT_UNCONFIRMED');
    } catch (failure) {
      const code = Object.hasOwn(diagnosticPolicy, failure?.code) ? failure.code : 'BROWSER_UNAVAILABLE';
      if (['CAPTCHA_REQUIRED', 'PROVIDER_RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'BROWSER_UNAVAILABLE'].includes(code)) {
        stopped = error(code, failure.evidence);
      }
      answer = {status: 'unknown', reason: code, ...(results.some(row => row.reason === code) ? {}
        : {diagnostic: diagnostic(code, operation, env, failure.evidence)})};
    }
    results.push({...entry, ...answer, ...(answer.status === 'unknown' ? {} : {checkedAt: new Date().toISOString()})});
  }
  return {schemaVersion: 1, source: {name: 'Рег.ру', url: sourceUrl}, results};
}

async function modules(env) {
  try {
    const visualUrl = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL);
    const executionUrl = new URL(env.TRELIO_EXECUTION_SESSION_MODULE_URL);
    if (visualUrl.protocol !== 'file:' || executionUrl.protocol !== 'file:') throw error('HOST_UNAVAILABLE');
    const [visual, execution] = await Promise.all([import(visualUrl.href), import(executionUrl.href)]);
    if (visual.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
        || visual.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
        || execution.BROWSER_EXECUTION_SESSIONS_API !== 'trelio.browser-execution-sessions/v1'
        || typeof execution.browserExecutionDirectory !== 'function') throw error('HOST_UNAVAILABLE');
    return {visual, execution};
  } catch { throw error('HOST_UNAVAILABLE'); }
}

const commands = ['commands', 'doctor', 'check', 'check-form', 'inspect', 'close'];
export async function run(argv, env = process.env, stdin = process.stdin) {
  const [operation, ...args] = argv;
  if (operation === '__trelio_accounts_import' && !args.length) return {schemaVersion: 1, accounts: []};
  const usesInput = ['check', 'check-form'].includes(operation);
  if (!commands.includes(operation) || (usesInput ? args.join(' ') !== '--input-stdin' : args.length > 0)) {
    throw error('INPUT_INVALID');
  }
  if (operation === 'commands') return {schemaVersion: 1, commands};
  const {visual, execution} = await modules(env);
  if (operation === 'doctor') return {schemaVersion: 1, hostApi: 'available', minimumHostVersion: minHost, provider: 'not_checked'};
  // The signed visual host owns browserExecutionDirectory, identity, lifetime
  // and cleanup. Use its selected guest profile only; never load credentials.
  if (env.TRELIO_SKILL_VISUAL_GUEST_PROFILE !== '1') throw error('HOST_UNAVAILABLE');
  const browser = (command, input = {}) => visual.runVisualSession({
    origins: ['https://www.reg.ru', 'https://reg.ru'], externalNavigation: false,
    observationMode: 'text', semanticControls: true, presentation: 'hidden',
    operation: command, args: input, env,
  });
  if (operation === 'close') {
    const result = await browser('close');
    return {schemaVersion: 1, state: result.state};
  }
  if (operation === 'inspect') {
    const out = checkBrowser(await browser('read-text'));
    // Do not return the full WHOIS view, which may contain contact data.
    const controls = (out.controls || []).filter(item => item.role === 'textbox' && searchField.test(item.label)
      || item.role === 'button' && searchButton.test(item.label)).map(item => ({role: item.role, label: item.label}));
    return {schemaVersion: 1, state: out.state, controls};
  }
  const input = await execution.readSkillInput(stdin).catch(() => { throw error('INPUT_INVALID'); });
  const result = await executeCheck(input, browser, env, operation === 'check-form');
  // Preserve the live owner for a CAPTCHA or layout recovery. Ordinary success
  // leaves no browser open. Trelio still owns cleanup when a lease expires.
  if (result.results.every(row => row.status !== 'unknown')) await browser('close').catch(() => {});
  return result;
}

// macOS может передать /var вместо /private/var в argv. Сверяем реальную
// точку входа, чтобы отказ не превратился в пустой успешный ответ.
if (process.argv[1] && process.argv[1] !== '-' && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.stdout.write(`${JSON.stringify(await run(process.argv.slice(2)))}\n`);
  } catch (failure) {
    const operation = commands.includes(process.argv[2]) ? process.argv[2] : 'check';
    const code = Object.hasOwn(diagnosticPolicy, failure?.code) ? failure.code : 'BROWSER_UNAVAILABLE';
    process.stdout.write(`${JSON.stringify(skillFailure({schemaVersion: 1, state: 'error', diagnostic: diagnostic(code, operation, process.env, failure.evidence)}, failure))}\n`);
    process.exitCode = 1;
  }
}
