import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createPostCabinet, startPostBrowser } from '../scripts/post-cabinet.mjs';
import { observeEsiaAuthorization } from '../../gosuslugi/scripts/playwright-client.mjs';

const letters = 'https://zakaznoe.pochta.ru';
const tracking = 'https://www.pochta.ru';
const passport = 'https://passport.pochta.ru';
const client = { options: { company: 'selected', member: 'selected', accountId: 'chosen' } };

function fixture({
  target = 'letters', helperFailure, href, clickUncertain, signedIn, inboxOnly, latePassport, httpStatus = 200,
} = {}) {
  const events = [];
  const context = {};
  const origin = target === 'letters' ? letters : tracking;
  const accountChoice = origin + '/login/choose-account';
  let currentUrl = 'about:blank';
  const request = Promise.withResolvers();
  const authenticated = Promise.withResolvers();
  const authorization = {
    sessionId: 'opaque-session', requestId: 'opaque-request', origin,
    expiresAt: 1, arguments: ['authorize', '--browser-session', 'opaque-session'],
  };
  const esia = {
    observeEsiaAuthorization,
    safeAuthorizationFailure: error => ({ error: error.message }),
    async createEsiaAuthorization(page, options) {
      assert.equal(page, fakePage);
      assert.equal(options.origin, origin);
      assert.equal(options.confirm, true);
      assert.equal(options.accountId, 'chosen');
      events.push('bind_helper');
      if (helperFailure) throw new Error(helperFailure);
      return {
        request: request.promise, authenticated: authenticated.promise,
        close: async () => { events.push('close_helper'); },
      };
    },
  };
  const controls = {
    'link:Войти': { present: () => !signedIn && new URL(currentUrl).origin === origin },
    'button:Госуслуги': { present: () => new URL(currentUrl).origin === passport },
    'button:Тестовый личный аккаунт': { present: () => currentUrl === accountChoice },
    'button:Выйти': { present: () => !inboxOnly && signedIn && new URL(currentUrl).origin === origin },
    'link:Входящие': { present: () => inboxOnly && signedIn && new URL(currentUrl).origin === origin },
    'inboxPath': { present: () => inboxOnly && signedIn && new URL(currentUrl).origin === origin },
  };
  function locator(keys) {
    const present = () => keys.filter(key => key.split('&').every(part => controls[part]?.present()));
    const api = {
      keys, filter: () => api, first: () => api,
      or: other => locator([...keys, ...other.keys]),
      and: other => locator(keys.flatMap(key => other.keys.map(part => key + '&' + part))),
      waitFor: async () => { assert.ok(present().length); },
      count: async () => present().length,
      getAttribute: async name => {
        assert.equal(name, 'href');
        return href ?? (target === 'letters' ? '/api/v1/oauth' : '/api/auth/login');
      },
      async click() {
        assert.ok(events.includes('bind_helper'));
        assert.equal(present().length, 1);
        const key = present()[0];
        events.push(key);
        if (clickUncertain) throw new Error('uncertain');
        if (key === 'link:Войти' && target === 'tracking') {
          if (!latePassport) currentUrl = passport + '/';
        } else if (key !== 'button:Тестовый личный аккаунт') {
          currentUrl = 'https://esia.gosuslugi.ru/';
          request.resolve(authorization);
        }
      },
    };
    return api;
  }
  const fakePage = {
    url: () => currentUrl, context: () => context,
    locator(selector) {
      assert.equal(selector, 'a[href^="/inbox/"]');
      return locator(['inboxPath']);
    },
    getByRole(role, { name, exact }) {
      assert.equal(exact, true);
      return locator([role + ':' + name]);
    },
    async goto(url) {
      events.push('open:' + url);
      currentUrl = url;
      return { status: () => httpStatus, ok: () => httpStatus < 400 };
    },
  };
  return {
    events, fakePage, context, esia, authenticated,
    moveToPassport() { currentUrl = passport + '/'; },
    showPostIdError() { currentUrl = passport + '/return/error'; },
    showAccountChoice() { currentUrl = accountChoice; },
    showCabinet() { currentUrl = origin + '/account'; signedIn = true; },
    cabinet: createPostCabinet(fakePage, { target, confirm: true, client, esia }),
  };
}

test('cold letters login uses official Playwright even without an in-app browser', async () => {
  // The delivered caller uses only a full Page; the fixture never supplies a
  // Codex browser or wrapper. Verify the actual operation order and handoff.
  const f = fixture();
  const opened = await f.cabinet.open();
  assert.equal(opened.state, 'esia_authorization_required');
  assert.equal(opened.request.origin, letters);
  assert.deepEqual(f.events, ['open:' + letters + '/', 'bind_helper', 'link:Войти']);
  assert.equal((await f.cabinet.status()).state, 'esia_authorization_required');
  f.authenticated.resolve({ page: f.fakePage, context: f.context });
  await f.authenticated.promise;
  assert.equal((await f.cabinet.status()).state, 'cabinet_verification_required');
  f.showCabinet();
  assert.deepEqual(await f.cabinet.status(), { state: 'cabinet_ready', origin: letters });
  await f.cabinet.close();
  assert.equal(f.events.at(-1), 'close_helper');
});

test('tracking waits for Post ID and never repeats the provider click', async () => {
  const f = fixture({ target: 'tracking', latePassport: true });
  assert.equal((await f.cabinet.open()).state, 'esia_request_pending');
  f.moveToPassport();
  const status = await f.cabinet.status();
  assert.equal(status.origin, passport);
  assert.equal(status.state, 'esia_request_pending');
  assert.deepEqual(f.events, ['open:' + tracking + '/tracking', 'bind_helper', 'link:Войти']);
  assert.equal((await f.cabinet.advance()).request.origin, tracking);
  await f.cabinet.advance();
  await f.cabinet.open();
  assert.equal(f.events.filter(event => event === 'button:Госуслуги').length, 1);
});

test('manual fallback is available before dispatch after a concrete blocker', async () => {
  const f = fixture({ helperFailure: 'client_not_available' });
  assert.deepEqual(await f.cabinet.open(), {
    state: 'manual_fallback_available', code: 'client_not_available', stage: 'helper_pending',
  });
  assert.deepEqual(f.events, ['open:' + letters + '/', 'bind_helper']);
  const changedLink = fixture({ href: 'https://elsewhere.example/' });
  assert.equal((await changedLink.cabinet.open()).code, 'post_sign_in_control_unavailable');
  assert.equal(changedLink.events.includes('bind_helper'), false);
});

test('an uncertain click remains status-only and cannot become manual fallback', async () => {
  const f = fixture({ clickUncertain: true });
  const blocked = await f.cabinet.open();
  assert.deepEqual(blocked, {
    state: 'sign_in_unresolved', code: 'post_sign_in_click_outcome_unknown', stage: 'login_dispatched',
  });
  assert.deepEqual(await f.cabinet.advance(), blocked);
  assert.deepEqual(await f.cabinet.open(), blocked);
  assert.equal(f.events.filter(event => event === 'link:Войти').length, 1);
});

test('an HTTP error on the public page is never reported as a sign-in challenge', async () => {
  const f = fixture({ httpStatus: 503 });
  assert.deepEqual(await f.cabinet.open(), {
    state: 'post_unavailable', code: 'post_page_http_error', stage: 'public_page', httpStatus: 503,
  });
  assert.deepEqual(f.events, ['open:' + letters + '/']);
});

test('ready requires exact visible cabinet evidence and callback identity', async () => {
  const ready = fixture({ signedIn: true });
  assert.equal((await ready.cabinet.open()).state, 'cabinet_ready');
  assert.deepEqual(ready.events, ['open:' + letters + '/']);
  const f = fixture();
  await f.cabinet.open();
  f.showCabinet();
  f.authenticated.resolve({ page: f.fakePage, context: {} });
  await f.authenticated.promise;
  assert.equal((await f.cabinet.status()).code, 'post_callback_context_changed');
  assert.throws(() => createPostCabinet(f.fakePage, { target: 'letters', client, esia: f.esia }),
    /post_sign_in_not_authorized/);
});

test('a verified ESIA return can still fail on Post ID before any headless launch', async () => {
  const f = fixture();
  await f.cabinet.open();
  f.showPostIdError();
  const serviceResponse = { httpStatus: 200, httpOrigin: passport };
  f.authenticated.resolve({ page: f.fakePage, context: f.context, serviceResponse });
  await f.authenticated.promise;
  assert.deepEqual(await f.cabinet.status(), {
    state: 'post_unavailable', code: 'post_id_return_error', serviceResponse,
  });
  assert.equal(f.events.filter(event => event === 'link:Войти').length, 1);
});

test('the verified letters callback can choose one exact Post account before opening the cabinet', async () => {
  const f = fixture();
  const label = 'Тестовый личный аккаунт';
  await f.cabinet.open();
  f.showAccountChoice();
  assert.equal((await f.cabinet.advance(label)).state, 'esia_authorization_required');
  f.authenticated.resolve({ page: f.fakePage, context: f.context });
  await f.authenticated.promise;
  assert.equal((await f.cabinet.status()).state, 'post_account_selection_required');
  assert.equal((await f.cabinet.advance('Другой аккаунт')).code, 'post_account_choice_unavailable');
  assert.equal((await f.cabinet.advance(label)).state, 'post_account_selection_pending');
  assert.equal((await f.cabinet.advance(label)).state, 'post_account_selection_pending');
  assert.equal(f.events.filter(event => event === 'button:' + label).length, 1);
  f.showCabinet();
  assert.equal((await f.cabinet.status()).state, 'cabinet_ready');
});

test('only working cabinet commands observe the Page, with a compatible legacy handler', async () => {
  const f = fixture({ signedIn: true });
  const working = fixture({ signedIn: true, inboxOnly: true });
  const observed = [];
  const lifecycle = [];
  f.context.storageState = async options => {
    assert.deepEqual(options, { indexedDB: true });
    return {
      cookies: [{ domain: '.pochta.ru' }, { domain: 'esia.gosuslugi.ru' }],
      origins: [{ origin: letters }, { origin: 'https://esia.gosuslugi.ru' }],
    };
  };
  f.fakePage.evaluate = async () => [];
  const controller = await startPostBrowser({
    chromium: { async launch({ headless }) {
      lifecycle.push(['launch', headless]);
      return {
        async newContext({ storageState }) {
          assert.deepEqual(storageState, headless ? {
            cookies: [{ domain: '.pochta.ru' }], origins: [{ origin: letters }],
          } : undefined);
          return { newPage: async () => headless ? working.fakePage : f.fakePage };
        },
        async close() { lifecycle.push(['close', headless]); },
      };
    } },
    client: {
      ...client,
      ownership: 'caller',
      browserAccess: 'full_playwright_context',
      modulePath: fileURLToPath(new URL('../../gosuslugi/scripts/playwright-client.mjs', import.meta.url)),
      controller: { moduleUrl: 'data:text/javascript,export const openBrowserController=(_, options)=>options' },
    },
    target: 'letters',
    confirm: true,
    async handleSiteCommand() { observed.push('action'); return { state: 'clicked' }; },
  });
  const browser = { observeBrowserPage(page) {
    assert.equal(page, working.fakePage);
    observed.push('observe');
  } };
  const command = { action: 'open_receipt' };
  try {
    assert.equal((await controller.handle(command, browser)).state, 'post_cabinet_unavailable');
    assert.deepEqual(await controller.handle({ action: 'cabinet-open' }, browser), {
      state: 'cabinet_ready', origin: letters, presentation: 'headless',
    });
    assert.deepEqual(lifecycle, [['launch', false], ['launch', true], ['close', false]]);
    assert.equal((await controller.handle({ action: 'cabinet-status' }, browser)).state, 'cabinet_ready');
    // An absent tracking link must fail in the signed handler before it opens
    // another tab. It must never fall through to a caller-provided handler.
    assert.deepEqual(await controller.handle({
      action: 'complete-sent-letter', track: 'RA123456785RU', title: 'Заголовок',
    }, browser), { state: 'sent_card_unverified' });
    assert.deepEqual(observed, []);
    assert.equal((await controller.handle(command, browser)).state, 'clicked');
    assert.equal((await controller.handle(command)).state, 'clicked');
    assert.deepEqual(observed, ['observe', 'action', 'action']);
  } finally {
    await controller.onClose();
  }
  assert.deepEqual(lifecycle.at(-1), ['close', true]);
});

test('a failed headless read-back leaves the original login open without dispatching again', async () => {
  const f = fixture({ signedIn: true });
  const missing = fixture();
  const closed = [];
  f.context.storageState = async () => ({ cookies: [], origins: [] });
  f.fakePage.evaluate = async () => [];
  const controller = await startPostBrowser({
    chromium: { launch: async ({ headless }) => ({
      newContext: async () => ({ newPage: async () => headless ? missing.fakePage : f.fakePage }),
      close: async () => { closed.push(headless); },
    }) },
    client: {
      ...client,
      ownership: 'caller', browserAccess: 'full_playwright_context',
      modulePath: fileURLToPath(new URL('../../gosuslugi/scripts/playwright-client.mjs', import.meta.url)),
      controller: { moduleUrl: 'data:text/javascript,export const openBrowserController=(_, options)=>options' },
    },
    target: 'letters', confirm: true,
  });
  try {
    const unavailable = { state: 'cabinet_headless_unavailable', presentation: 'windowed' };
    assert.deepEqual(await controller.handle({ action: 'cabinet-open' }), unavailable);
    assert.deepEqual(await controller.handle({ action: 'cabinet-status' }), unavailable);
    assert.deepEqual(await controller.handle({ action: 'complete-sent-letter' }), { state: 'post_cabinet_unavailable' });
    assert.deepEqual(closed, [true]);
    assert.deepEqual(f.events, ['open:' + letters + '/']);
    assert.deepEqual(missing.events, ['open:' + letters + '/']);
  } finally {
    await controller.onClose();
  }
  assert.deepEqual(closed, [true, false]);
});

test('the packaged CLI returns its exact caller module and one cabinet action', () => {
  const url = new URL('../scripts/post-cabinet.mjs', import.meta.url);
  const reply = execFileSync(process.execPath, [fileURLToPath(url), 'client'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(reply), { moduleUrl: url.href, cabinetAction: 'cabinet-open' });
});
