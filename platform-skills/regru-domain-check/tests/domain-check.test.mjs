import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { domainToASCII, fileURLToPath } from 'node:url';
import { classifyResult, executeCheck, normalizeInput } from '../regru-domain-check.mjs';

// Keep the rendered text node splits used by the shared host. Real WHOIS
// contacts, session identifiers and provider response bodies are not fixtures.
const resultText = (...lines) => ['Whois-сервис', 'Проверить', ...lines, 'Подробнее о Whois'].join('\n');
const ready = text => ({state: 'ready', text});

test('requires the requested name and an explicit new-registration offer', () => {
  const free = ['свободен', '169', '₽', '— зарегистрируйте домен прямо сейчас', 'Зарегистрировать'];
  assert.deepEqual(classifyResult(resultText('мёд.рф', ...free), domainToASCII('мёд.рф')),
    {status: 'available', registrationPrice: {amount: 169, currency: 'RUB'}});
  assert.equal(classifyResult(resultText('аналог.рф', ...free, 'мёд.рф'), domainToASCII('мёд.рф')), null);
  assert.equal(classifyResult(resultText('мёд.рф', 'свободен', 'Регистрация не подтверждена'), domainToASCII('мёд.рф')), null);
  assert.deepEqual(classifyResult(resultText('example.com', 'занят', 'Доменный брокер', '3 658 ₽'), 'example.com'), {status: 'taken'});
  assert.deepEqual(classifyResult(resultText('example.com', 'зарезервирован'), 'example.com'), {status: 'unavailable'});
});

test('normalizes IDN and deduplicates before the per-request bound', () => {
  assert.deepEqual(normalizeInput({domains: ['МЁД.рф.', domainToASCII('мёд.рф'), 'https://example.com/', 'example.invalid']}), [
    {domain: 'мёд.рф', ascii: domainToASCII('мёд.рф')},
    {inputIndex: 2, status: 'invalid', reason: 'invalid_domain_name'},
    {domain: 'example.invalid', status: 'invalid', reason: 'unsupported_zone'},
  ]);
  assert.deepEqual(normalizeInput({names: ['plum'], zones: ['.ru', '.com']}), [
    {domain: 'plum.ru', ascii: 'plum.ru'}, {domain: 'plum.com', ascii: 'plum.com'},
  ]);
  assert.throws(() => normalizeInput({names: ['aaa', 'bbb', 'ccc'], zones: ['ru', 'рф', 'com']}), {code: 'INPUT_INVALID'});
});

test('stops at a provider rate limit without navigating for later names', async () => {
  for (const warning of [{state: 'error', httpStatus: 429}, ready('You have exceeded allowed connection rate.')]) {
    const calls = [];
    const result = await executeCheck({domains: ['example.com', 'example.ru']}, (operation, args) => {
      calls.push({operation, args});
      return warning;
    });
    assert.deepEqual(calls, [{operation: 'navigate', args: {url: 'https://www.reg.ru/whois/?dname=example.com'}}]);
    assert.deepEqual(result.results.map(row => row.reason), ['PROVIDER_RATE_LIMITED', 'PROVIDER_RATE_LIMITED']);
    assert.equal(result.results[0].diagnostic.contract, 'trelio.skill-diagnostic/v1');
    assert.equal(result.results[1].diagnostic, undefined);
  }
});

test('recovery observes stale navigation again without resubmitting', async () => {
  const operations = [];
  const result = await executeCheck({domains: ['example.com']}, operation => {
    operations.push(operation);
    if (operation === 'navigate') return {state: 'error', reason: 'stale_frame'};
    return ready(resultText('example.com', 'занят'));
  });
  assert.deepEqual(operations, ['navigate', 'read-text']);
  assert.equal(result.results[0].status, 'taken');
});

test('uses the freshly observed controls when the search labels move', async () => {
  const calls = [];
  const controls = {
    state: 'ready', frameId: 'fresh', controls: [
      {role: 'textbox', label: 'Введите домен', x: 42, y: 120},
      {role: 'button', label: 'Проверить домен на занятость', x: 110, y: 20},
      {role: 'button', label: 'Зарегистрировать', x: 42, y: 280},
    ],
  };
  const result = await executeCheck({domains: ['example.com']}, (operation, args) => {
    calls.push({operation, args});
    return operation === 'submit' ? ready(resultText('example.com', 'занят')) : controls;
  }, {}, true);
  assert.deepEqual(calls, [
    {operation: 'navigate', args: {url: 'https://www.reg.ru/whois/'}},
    {operation: 'click', args: {frameId: 'fresh', x: 42, y: 120}},
    {operation: 'type-text', args: {frameId: 'fresh', text: 'example.com'}},
    {operation: 'submit', args: {frameId: 'fresh', x: 110, y: 20, action: 'click'}},
  ]);
  assert.equal(result.results[0].status, 'taken');
});

test('the CLI account seed and failure output stay bounded and value-free', () => {
  const entrypoint = fileURLToPath(new URL('../regru-domain-check.mjs', import.meta.url));
  const seed = spawnSync(process.execPath, [entrypoint, '__trelio_accounts_import'], {encoding: 'utf8'});
  assert.equal(seed.status, 0, seed.stderr);
  assert.deepEqual(JSON.parse(seed.stdout), {schemaVersion: 1, accounts: []});

  const noHost = spawnSync(process.execPath, [entrypoint, 'check', '--input-stdin'], {
    env: {...process.env, TRELIO_VISUAL_SESSION_MODULE_URL: '', TRELIO_EXECUTION_SESSION_MODULE_URL: ''},
    encoding: 'utf8', input: JSON.stringify({domains: ['demo.example.com']}),
  });
  assert.equal(noHost.status, 1, noHost.stderr);
  assert.equal(JSON.parse(noHost.stdout).diagnostic.code, 'HOST_UNAVAILABLE');
  assert.doesNotMatch(noHost.stdout, /demo\.example\.com|\.(?:mjs|js)\b/u);
});
