// Exercise the same session implementation as the signed host.
process.env.TRELIO_BROWSER_SESSION_MODULE_URL = new URL('../../../_contracts/agent-workspaces-runtime/host-runtime/scripts/trelio-browser-session.mjs', import.meta.url).href;
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import readline from 'node:readline';
import { childEnvironment, guardianConfig } from '../scripts/core.mjs';
import { loadPlaywright } from '../scripts/browser.mjs';
import { nativeHelper } from '../scripts/native.mjs';
import { createEsiaAuthorization, observeEsiaAuthorization } from '../scripts/playwright-client.mjs';
import { readAuthorization, requestLocal } from '../scripts/transport.mjs';
import { EsiaAuthorizer } from '../scripts/esia-authorizer.mjs';
import { activeCredentialGate, credentialGate, recoveredCredentialGate } from '../scripts/auth-safety.mjs';
import { testPosSubmission } from './pos-submission-browser-fixture.mjs';

// Every network response and credential below is synthetic. The browser,
// native guardian, private descriptor and per-character permit are real.
const lines = readline.createInterface({ input: process.stdin });
const config = guardianConfig(await new Promise(resolve => lines.once('line', resolve)));
let sequence = 0, owned, current, callbackServer, stage = 'launch';
const waiting = new Map();
lines.on('line', line => { const packet = JSON.parse(line); waiting.get(packet.id)?.(); waiting.delete(packet.id); });
async function permit(op = 'permit', extra = {}) {
  const id = ++sequence, ack = new Promise(resolve => waiting.set(id, resolve));
  process.stdout.write(JSON.stringify({ id, op, ...extra }) + '\n'); await ack;
}
const identity = { company: '11111111-1111-4111-8111-111111111111', member: '22222222-2222-4222-8222-222222222222' };
async function markStage(value) {
  stage = value;
  // Only a fixed synthetic stage leaves the guarded worker. If native cleanup
  // fires, the parent reports where progress stopped instead of ENOENT. This
  // remains a failed result until the entire suite explicitly writes ok=true.
  await fs.writeFile(config.file, JSON.stringify({ ok: false, stage,
    diagnostic: 'synthetic_worker_interrupted' }), { mode: 0o600 });
}
try {
  // Run the guide's own interaction recipes against a real browser. Test-only
  // copies would miss regressions in the example shipped to callers.
  const guide = (await fs.readFile(new URL('../references/playwright-client.md', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const recipes = [...guide.matchAll(/```js\n([\s\S]*?)\n```/g)].map(match => match[1]);
  function loadRecipe(name) {
    const code = recipes.find(snippet => snippet.startsWith(`function ${name}(`) ||
      snippet.startsWith(`async function ${name}(`));
    assert.ok(code, `missing documented recipe: ${name}`);
    return new Function('fs', 'path', 'randomUUID', code + `\nreturn ${name};`)(fs, path, crypto.randomUUID);
  }
  const saveCurrentPageDownload = loadRecipe('saveCurrentPageDownload');
  await markStage('launch');
  const helper = await nativeHelper(config.root);
  const playwright = await loadPlaywright(config.root);
  const server = await playwright.chromium.launchServer({ headless: false,
    channel: process.platform === 'darwin' ? 'chrome' : 'msedge', env: childEnvironment() });
  owned = { server, browser: null };
  await permit('own', { pid: server.process().pid });
  owned.browser = await playwright.chromium.connect(server.wsEndpoint());
  const browserPid = owned.server.process().pid;
  let nativePermits = 0;
  const token = crypto.randomBytes(32).toString('hex'), leaseId = crypto.randomUUID();
  callbackServer = http.createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      let body = ''; for await (const chunk of req) body += chunk;
      assert.deepEqual(JSON.parse(body), { command: 'authorization-permit', sessionId: leaseId });
      await permit(); nativePermits++;
      res.end(JSON.stringify({ permitted: true }));
    } catch { res.writeHead(400); res.end(JSON.stringify({ error: 'test_permit_failed' })); }
  });
  await new Promise(resolve => callbackServer.listen(0, '127.0.0.1', resolve));
  const authorizerControl = { leaseId, port: callbackServer.address().port, token };
  for (const [index, origin] of ['https://first.example.org', 'https://unlisted.example.org', 'https://sso.example.org',
    'https://popup.example.org', 'https://popup-totp.example.org', 'https://popup-sso.example.org',
    'https://zakaznoe.pochta.ru', 'https://zakaznoe.pochta.ru', 'https://passport.pochta.ru',
    'https://qr-choice.example.org', 'https://role-choice.example.org', 'https://www.pochta.ru',
    'https://unknown-relying-party.example.net'].entries()) {
    await markStage(`site_${index}`);
    const tracking = index === 11;
    const popupFlow = index >= 3 && index !== 6 && index !== 8 && index !== 12 && !tracking,
      sso = index !== 9 && index !== 10 && !tracking && index % 3 === 2,
      withTotp = index !== 10 && index % 3 === 1;
    // Exercise both same-page and popup entry from the public letter service.
    // Passport-first SSO also returns to the general account after
    // the exact callback, without making that portal an OAuth redirect URI.
    const callbackOrigin = index === 12 ? 'https://unlisted-login-broker.example.net'
      : tracking || index >= 6 && index <= 8 ? 'https://passport.pochta.ru' : origin,
      returnOrigin = index === 8 ? 'https://pochta.ru' : callbackOrigin;
    const context = await owned.browser.newContext({ viewport: null, acceptDownloads: true });
    let callback = `${callbackOrigin}/callback?state=synthetic-state&code=synthetic-code`;
    const auth = new URL('https://esia.gosuslugi.ru/aas/oauth2/ac');
    auth.search = new URLSearchParams({ redirect_uri: callbackOrigin + '/callback', state: 'synthetic-state', client_id: 'SYNTHETIC', response_type: 'code' });
    // Exercise actual browser form serialization, not a reconstructed GET:
    // same-page password/TOTP and an early direct-popup SSO use body-only OAuth.
    const postEntry = index === 1 || index === 5;
    const authForm = `<form id="esia-entry" method="post" action="${auth.origin + auth.pathname}"${popupFlow ? ' target="esia-popup"' : ''}>` +
      [...auth.searchParams].map(([key, value]) => `<input type="hidden" name="${key}" value="${value.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`).join('') + '</form>';
    const postCallback = origin + '/api/auth/callback?state=synthetic-post-state&code=synthetic-post-code';
    const postAuth = new URL('https://passport.pochta.ru/oauth2/authorize');
    postAuth.search = new URLSearchParams({ redirect_uri: origin + '/api/auth/callback',
      state: 'synthetic-post-state', client_id: 'SYNTHETIC_POST', response_type: 'code' });
    let loginPosts = 0, personalRoleReturns = 0, consentPosts = 0;
    const withConsent = index === 0 || index === 9;
    const workingForm = '<form id="work"><input name="arbitrary"><input type="file"><input type="checkbox" name="consent"><button>Сохранить</button></form><a href="/download" role="button" download>Скачать всё</a><script>document.querySelector("#work").onsubmit=e=>{e.preventDefault();document.body.dataset.saved=document.querySelector("input").value}</script>';
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      let body, headers = {}, status = 200;
      if (url.origin === origin || url.origin === callbackOrigin || url.origin === returnOrigin) {
        if (url.pathname === '/download') return route.fulfill({ status: 200, headers: {
          'content-type': 'text/plain', 'content-disposition': 'attachment; filename=proof.txt' }, body: 'synthetic-download' });
        if (tracking && url.pathname === '/oauth2/authorize') {
          body = `<script>location.replace(${JSON.stringify(auth.href)})</script>`;
        } else if (tracking && url.pathname === '/api/auth/callback') {
          headers['set-cookie'] = 'synthetic_session=active; Secure; Path=/';
          body = '<h1>Кабинет</h1>' + workingForm;
        } else if (url.pathname === '/callback') {
          headers['set-cookie'] = 'synthetic_session=active; Secure; Path=/';
          if (index === 10) personalRoleReturns++;
          if (index === 12) status = 503;
          if (tracking) {
            // The ESIA return is a real intermediate document. Its delayed
            // site-owned continuation belongs to the caller after ESIA has
            // returned. The helper must detach before this new outer callback.
            body = `<p>Возврат в отслеживание</p><script>setTimeout(()=>location.replace(${JSON.stringify(postCallback)}),250)</script>`;
          } else if (index === 8) body = `<script>location.replace(${JSON.stringify(returnOrigin + '/account')})</script>`;
          else {
            // The popup runs the relying party's own callback and immediately
            // closes itself. The SDK must retain the verified document return,
            // keep the original form, and never synthesize this message/click.
            body = popupFlow ? `<script>opener.postMessage('synthetic-authorized', ${JSON.stringify(origin)});window.close()</script>`
              : (index === 12 ? '<h1>Ошибка внешнего сайта</h1>' : '<h1>Кабинет</h1>') + workingForm;
          }
        } else if (index === 8 && url.origin === returnOrigin && url.pathname === '/account') {
          body = '<h1>Кабинет</h1>' + workingForm;
        } else if (popupFlow) {
          body = workingForm + (postEntry ? authForm : '') + `<a href="#" id="login-popup">Вход через ЕСИА</a>
            ${index === 4 ? '<div id="login-modal" hidden><p>Чтобы продолжить, войдите</p><button id="modal-login">Вход через ЕСИА</button></div>' : ''}<script>
            function openAuth(){window.authPopup=window.open(${JSON.stringify(postEntry || withTotp ? 'about:blank' : auth.href)}, 'esia-popup');
              ${postEntry ? "document.querySelector('#esia-entry').submit();" : ''}
              ${withTotp ? `setTimeout(()=>window.authPopup.location.href=${JSON.stringify(auth.href)}, 100)` : ''}};
            document.querySelector('#login-popup').onclick=e=>{e.preventDefault();${index === 4 ? "document.querySelector('#login-modal').hidden=false" : 'openAuth()'}};
            ${index === 4 ? "document.querySelector('#modal-login').onclick=openAuth;" : ''}
            addEventListener('message',e=>{if(e.source===window.authPopup&&e.origin===${JSON.stringify(callbackOrigin)}&&e.data==='synthetic-authorized')document.body.dataset.authorized='yes'});
            </script>`;
        } else if (postEntry) body = authForm + '<a href="#" onclick="event.preventDefault();document.querySelector(\'#esia-entry\').submit()">Вход через ЕСИА</a>';
        else body = `<a href="${(tracking ? postAuth : auth).href.replaceAll('&', '&amp;')}">Вход через ЕСИА</a>`;
      } else if (url.origin === 'https://roles.gosuslugi.ru' && index === 10) {
        // The real app paints its h2 before loading cards from a separate
        // request. Keep that interval and the delayed post-click navigation
        // observable; an immediate synthetic card hid both regressions.
        body = `<h2>Войти как</h2><app-role-list>
          <button id="personal" hidden><h4>Тестовое лицо</h4><p>Частное лицо</p></button>
          <button id="organisation" hidden>Индивидуальный предприниматель</button>
          </app-role-list><script>
          setTimeout(()=>document.querySelectorAll('button').forEach(button=>button.hidden=false),750);
          document.querySelector('#personal').onclick=()=>setTimeout(()=>location.href=${JSON.stringify(callback)},1000);
          </script>`;
      } else if (url.origin === 'https://esia.gosuslugi.ru') {
        if (postEntry && url.pathname === '/aas/oauth2/ac') {
          assert.equal(request.method(), 'POST');
          assert.equal(url.search, '');
          assert.equal(request.headers()['content-type'], 'application/x-www-form-urlencoded');
          assert.deepEqual([...new URLSearchParams(request.postData())], [...auth.searchParams]);
        }
        // Some sites open an empty window before starting the OAuth request.
        // Its URL remains about:blank during the first network response; the
        // authorizer must wait for that document, not fail or read a key early.
        if (popupFlow && withTotp && url.pathname === '/aas/oauth2/ac') await new Promise(resolve => setTimeout(resolve, 1000));
        // Playwright routing does not fulfil every HTTP redirect hop. Use a
        // synthetic immediate page redirect so this fixture cannot accidentally
        // contact example.org and retry the callback. Transaction unit tests
        // separately cover a successful 302 response and callback replay.
        if (sso) return route.fulfill({ contentType: 'text/html; charset=utf-8',
          body: `<script>location.replace(${JSON.stringify(callback)})</script>` });
        if (withConsent && url.pathname === '/consent') {
          // One ordinary same-page flow and one QR/password popup flow must
          // accept the standard profile disclosure with the production broker.
          // The relying-party form consent below remains independently owned.
          body = `<h1>Разрешение на действия с персональными данными</h1>
            <h2>Информационная система, которая запрашивает разрешение</h2><p>Учебная система</p>
            <h3>Запрашиваемые действия</h3><ul><li>Просмотр списка ваших организаций</li>
            <li>Просмотр вашей фамилии, имени и отчества</li><li>Просмотр вашего адреса электронной почты</li>
            <li>Просмотр вашего СНИЛС</li></ul><h3>Согласие на выдачу разрешения</h3>
            <p>Нажимая «Выдать разрешение», вы предоставляете информационной системе права на указанные действия.</p>
            <button>Выдать разрешение</button><button>Отказать</button><script>
            document.querySelector('button').onclick=async()=>{await fetch('/consent-post',{method:'POST'});
              setTimeout(()=>location.href=${JSON.stringify(callback)},750)};</script>`;
        } else if (withConsent && url.pathname === '/consent-post') {
          consentPosts++; body = 'ok';
        } else if (index === 3 && url.pathname === '/manual-post') {
          // The browser's human challenge submits inside the same bound ESIA
          // popup. The authorizer must notice this POST and resume itself.
          body = 'ok';
        } else if (url.pathname === '/login-post') {
          loginPosts++;
          // Assertions inspect only synthetic request data in the test worker.
          const values = new URLSearchParams(request.postData());
          assert.equal(values.get('login'), '+70000000000');
          assert.equal(values.get('password'), 'synthetic-password');
          body = 'ok';
        } else if (url.pathname === '/totp') {
          body = `<p>Введите код из приложения для аутентификации</p><input autocomplete="one-time-code" inputmode="numeric"><script>document.querySelector('input').oninput=e=>{if(e.target.value.length===6)location.href=${JSON.stringify(callback)}};</script>`;
        } else if (index === 3 && url.pathname === '/aas/oauth2/ac') {
          body = `<h1>CAPTCHA</h1><button>Продолжить</button><script>document.querySelector('button').onclick=async()=>{await fetch('/manual-post',{method:'POST'});location.href='/login'};</script>`;
        } else if (index === 9 && url.pathname === '/aas/oauth2/ac') {
          // The live landing page can advertise other sign-in methods below
          // the password button. Such labels are not active challenges, even
          // though the page-wide text classifier correctly flags biometrics.
          body = '<h1>Вход по QR-коду</h1><p>Наведите камеру и подтвердите вход в приложении «Госуслуги»</p><button onclick="location.href=\'/login\'">Логин и пароль</button><button>Биометрия</button>';
        } else body = `<form><label>Телефон<input id="login" name="login"></label><label>Пароль<input id="password" name="password" type="password"></label><button>Войти</button></form><script>document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/login-post',{method:'POST',body:new URLSearchParams(new FormData(e.target))});location.href=${JSON.stringify(index === 10 ? 'https://roles.gosuslugi.ru/roles' : withConsent ? 'https://esia.gosuslugi.ru/consent' : withTotp ? 'https://esia.gosuslugi.ru/totp' : callback)}};</script>`;
      } else if (url.origin === 'https://another-workflow.example.org') body = '<h1>Следующий шаг произвольного сценария</h1>';
      else return route.abort();
      await route.fulfill({ status, headers, contentType: 'text/html; charset=utf-8', body: '<!doctype html><meta charset="utf-8">' + body });
    });
    const page = await context.newPage(); await page.goto(origin);
    const navigationEvidence = [], seenRequests = new WeakSet();
    context.on('request', request => {
      if (!request.isNavigationRequest()) return;
      navigationEvidence.push({ callback: new URL(request.url()).pathname === '/callback',
        sameObject: seenRequests.has(request), redirected: Boolean(request.redirectedFrom()), method: request.method() });
      seenRequests.add(request);
    });
    await assert.rejects(createEsiaAuthorization(page, { ...identity, configHome: config.root, origin }), /authorization_permission_required/);
    current = await createEsiaAuthorization(page, { ...identity, configHome: config.root, origin, confirm: true });
    const observer = observeEsiaAuthorization(current);
    assert.equal(current.page, page); assert.equal(current.context, context);
    if (popupFlow) {
      // In-memory form text and selected File objects must survive OAuth; a
      // replacement Page, reload or storageState round-trip would lose these.
      await page.locator('input[name=arbitrary]').fill('Черновик до авторизации');
      await page.locator('input[type=file]').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic-draft') });
    }
    // Use the same serialized command channel as a stepwise caller. Its first
    // handler returns after opening a modal; state and the second click must
    // run before the ESIA request exists, without a second helper or reload.
    let commandQueue = Promise.resolve();
    const command = action => (commandQueue = commandQueue.then(action));
    await command(() => page.getByRole('link', { name: 'Вход через ЕСИА' }).click());
    if (index === 4) {
      assert.equal((await command(() => observer.snapshot())).phase, 'esia_request_pending');
      assert.equal(context.pages().length, 1);
      await command(() => page.getByRole('button', { name: 'Вход через ЕСИА', exact: true }).click());
    }
    const info = await current.request;
    if (index === 4) assert.equal(observer.snapshot().phase, 'esia_authorization_required');
    assert.equal(info.origin, origin); assert.ok(info.arguments.includes('--confirm'));
    // Match a serialized port field, not the legitimate "passport" hostname.
    assert.doesNotMatch(JSON.stringify(info), /token|"port"\s*:|password|synthetic-state|synthetic-code/);
    const authorization = await readAuthorization(config.root, identity, info.sessionId, info.requestId, origin, helper);
    const authorizer = new EsiaAuthorizer({ identity, leaseId, guardPid: process.pid, authorization, authorizerControl },
      { permit, onPhase: async () => {} });
    // A request without the native callback must fail before claim or input.
    await assert.rejects(requestLocal(authorization, { command: 'claim', sessionId: info.sessionId,
      requestId: info.requestId, authorizationLease: leaseId, origin, ...identity, confirmed: true, guardPid: process.pid }), /native_permit_required/);
    if (sso) {
      // This case models cookie SSO finishing before the separate authorizer
      // invocation. Wait for the site's own completed callback, not a guessed
      // delay: an immediate same-process claim can legitimately arrive while
      // the synthetic ESIA document is still starting its redirect. The SDK
      // must independently retain HTTP/commit proof, including a closed popup.
      if (popupFlow) await page.waitForFunction(() => document.body.dataset.authorized === 'yes');
      else {
        try { await page.getByRole('heading', { name: 'Кабинет', exact: true }).waitFor(); }
        catch (error) {
          const location = new URL(page.url());
          throw new Error(`SSO did not reach a cabinet: origin=${location.origin}; path=${location.pathname}; navigation=${JSON.stringify(navigationEvidence)}`, { cause: error });
        }
      }
    }
    await markStage(`auth_${index}`);
    try { await authorizer.claim(); }
    catch (error) {
      const clientState = await Promise.race([current.authenticated.then(() => 'completed', failure => failure.code),
        new Promise(resolve => setTimeout(() => resolve('pending'), 100))]);
      throw new Error(`claim=${error.code}; client=${clientState}; navigation=${JSON.stringify(navigationEvidence)}`);
    }
    if (sso) assert.equal(authorizer.completed, true, 'SSO skips credential access');
    else if (index === 3) {
      const credentials = { login: '+70000000000', password: 'synthetic-password', totp: null };
      assert.equal(await authorizer.authenticate(credentials), false);
      assert.equal(authorizer.manualReason, 'challenge_required');
      const resumed = new Promise((resolve, reject) => authorizer.watchPeer({ isBusy: () => false,
        onReturned: async () => reject(new Error('callback returned before manual progress')),
        onProgress: async () => {
          try { resolve(await authorizer.authenticate(credentials)); }
          catch (error) { reject(error); }
        },
        onLost: async () => reject(new Error('manual challenge lost its browser')) }));
      const popup = context.pages().find(candidate => candidate !== page);
      await popup.getByRole('button', { name: 'Продолжить' }).click();
      assert.equal(await resumed, true);
    } else {
      const authenticated = await authorizer.authenticate({ login: '+70000000000', password: 'synthetic-password',
        totp: withTotp ? 'JBSWY3DPEHPK3PXP' : null });
      assert.equal(authenticated, true, `manual=${authorizer.manualReason}`);
    }
    const result = await current.authenticated;
    assert.equal(result.page, page); assert.equal(result.context, context); assert.equal(loginPosts, sso ? 0 : 1);
    assert.equal(consentPosts, withConsent ? 1 : 0, 'one profile grant, including delayed navigation without replay');
    if (index === 12) assert.deepEqual(result.serviceResponse, { httpStatus: 503, httpOrigin: callbackOrigin },
      'an unknown broker callback error is caller-owned, not an ESIA refusal');
    if (index === 10) {
      assert.equal(authorizer.roleSent, true, 'the official personal card is selected once');
      assert.equal(personalRoleReturns, 1, 'the role choice returns to the service once');
    }
    await authorizer.close(); await current.close(); current = null;
    assert.equal(page.isClosed(), false);
    if (popupFlow) {
      await page.waitForFunction(() => document.body.dataset.authorized === 'yes');
      assert.equal(await page.locator('input[name=arbitrary]').inputValue(), 'Черновик до авторизации');
      assert.equal(await page.locator('input[type=file]').evaluate(element => element.files[0].name), 'draft.txt');
      assert.equal(context.pages().length, 1, 'only the site closes its completed popup');
    }
    if (index === 4) {
      await markStage('next_procedure_same_page');
      // A completed login on another page/entry is not the widget's business
      // result. Start a distinct authorized procedure in the same caller Page;
      // prepare it first and never reload it after attaching the new helper.
      auth.searchParams.set('state', 'synthetic-next-state');
      callback = `${callbackOrigin}/callback?state=synthetic-next-state&code=synthetic-next-code`;
      await page.goto(origin + '/next-procedure');
      await page.locator('input[name=arbitrary]').fill('Подготовленная следующая форма');
      await page.locator('input[type=file]').setInputFiles({ name: 'next-draft.txt',
        mimeType: 'text/plain', buffer: Buffer.from('synthetic-next-draft') });
      await page.locator('input[name=consent]').check(); // Synthetic human acceptance.
      await page.locator('input[type=file]').evaluate(element => { window.preparedFile = element.files[0]; });
      current = await createEsiaAuthorization(page, { ...identity, configHome: config.root, origin, confirm: true });
      const nextObserver = observeEsiaAuthorization(current);
      await command(() => page.getByRole('link', { name: 'Вход через ЕСИА' }).click());
      assert.equal(nextObserver.snapshot().phase, 'esia_request_pending');
      await command(() => page.getByRole('button', { name: 'Вход через ЕСИА', exact: true }).click());
      const nextInfo = await current.request;
      assert.notEqual(nextInfo.sessionId, info.sessionId); assert.notEqual(nextInfo.requestId, info.requestId);
      const nextAuthorization = await readAuthorization(config.root, identity, nextInfo.sessionId, nextInfo.requestId, origin, helper);
      const nextAuthorizer = new EsiaAuthorizer({ identity, leaseId, guardPid: process.pid,
        authorization: nextAuthorization, authorizerControl }, { permit, onPhase: async () => {} });
      await nextAuthorizer.claim();
      assert.equal(await nextAuthorizer.authenticate({ login: '+70000000000', password: 'synthetic-password',
        totp: 'JBSWY3DPEHPK3PXP' }), true);
      const nextResult = await current.authenticated;
      assert.equal(nextResult.page, page); assert.equal(nextResult.context, context);
      await nextAuthorizer.close(); await current.close(); current = null;
      await page.waitForFunction(() => document.body.dataset.authorized === 'yes');
      assert.equal(await page.locator('input[name=arbitrary]').inputValue(), 'Подготовленная следующая форма');
      assert.equal(await page.locator('input[name=consent]').isChecked(), true);
      assert.equal(await page.locator('input[type=file]').evaluate(element => element.files[0] === window.preparedFile), true);
      assert.equal(loginPosts, 2); assert.equal(context.pages().length, 1); assert.equal(page.isClosed(), false);
    }
    await markStage(`scenario_${index}`);
    // These are ordinary Playwright operations, with no fixed command catalog.
    await page.locator('input[name=arbitrary]').fill('Свой сценарий');
    await page.locator('input[type=file]').setInputFiles({ name: 'attachment.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic-upload') });
    assert.equal(await page.locator('input[type=file]').evaluate(element => element.files[0].name), 'attachment.txt');
    await page.getByRole('button', { name: 'Сохранить' }).click();
    assert.equal(await page.evaluate(() => document.body.dataset.saved), 'Свой сценарий');
    // Chromium cancels some route.fulfill attachment navigations. A Blob
    // exercises the real download/save stream without a synthetic HTTP redirect
    // pretending to be a provider's file endpoint.
    // An anchor with an explicit button role must not be located as a link.
    // Inspect fresh semantics before clicking; no retry of the business form.
    assert.equal(await page.getByRole('link', { name: 'Скачать всё', exact: true }).count(), 0);
    const trigger = page.getByRole('button', { name: 'Скачать всё', exact: true });
    assert.equal(await trigger.count(), 1); assert.equal(await trigger.isEnabled(), true);
    assert.equal(await page.getByText('Скачать всё', { exact: true }).count(), 1);
    await trigger.evaluate(link => {
      link.href = URL.createObjectURL(new Blob(['synthetic-download'], { type: 'text/plain' })); link.download = 'proof.txt';
    });
    const downloadPath = path.join(config.root, `download-proof-${index}.txt`);
    await saveCurrentPageDownload(page, trigger, downloadPath);
    assert.equal(await fs.readFile(downloadPath, 'utf8'), 'synthetic-download');
    await fs.rm(downloadPath);
    assert.equal((await context.cookies()).some(cookie => cookie.name === 'synthetic_session'), true);
    await page.goto('https://another-workflow.example.org');
    assert.match(await page.locator('h1').innerText(), /Следующий шаг/);
    await context.close();
  }
  await markStage('coordinate_dialog');
  {
    const origin = 'https://coordinate-fixture.example.org';
    const context = await owned.browser.newContext({ viewport: { width: 640, height: 480 }, deviceScaleFactor: 2 });
    const scratch = await fs.mkdtemp(path.join(config.root, 'address-preview-'));
    try {
      await context.route(origin + '/', route => route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<main><h1>Кабинет</h1><input id="draft" value="Сохранённый черновик">
          <section id="address-row" style="position:absolute;left:79px;top:61px;width:256px;height:48px">
            <input id="home-address" value="Синтетический адрес" style="width:156px;height:20px">
            <i id="paint-noise" aria-hidden="true"
               style="position:absolute;left:200px;top:3px;width:4px;height:4px;background:rgb(200,201,202)"></i>
            <button type="button" style="position:absolute;right:5px;top:5px;width:32px;height:32px"
                    onclick="document.querySelector('dialog').showModal()">
              <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="5"/></svg>
            </button>
          </section></main>
          <dialog aria-label="Выбор адреса"><input aria-label="Найти адрес"></dialog>`,
      }));
      const page = await context.newPage();
      await page.goto(origin);
      const dialog = page.getByRole('dialog', { name: 'Выбор адреса', exact: true });
      const createAddressPreview = loadRecipe('createAddressPreview');
      const preview = createAddressPreview(page, {
        origin, ready: page.getByRole('heading', { name: 'Кабинет' }),
        area: page.locator('#address-row'), mask: [page.locator('#home-address')], dialog, scratch,
      });
      const first = await preview({ action: 'address_preview' });
      const png = await fs.readFile(first.filePath);
      // The visible region begins away from (0,0), and screenshot pixels follow
      // CSS coordinates even when the browser renders at device scale factor 2.
      assert.equal(png.readUInt32BE(16), 256);
      assert.equal(png.readUInt32BE(20), 48);
      // Inspect a pixel inside the private field in the PNG handed to the
      // caller. A paint change after capture can legitimately stale a frame.
      const maskedPixel = await page.evaluate(async base64 => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const pixels = canvas.getContext('2d');
        pixels.drawImage(image, 0, 0);
        return [...pixels.getImageData(10, 10, 1, 1).data];
      }, png.toString('base64'));
      assert.deepEqual(maskedPixel, [255, 0, 255, 255]);
      const point = { action: 'open_address_dialog', x: 235, y: 21 };
      await page.locator('button').evaluate(button => { button.style.backgroundColor = 'orange'; });
      assert.deepEqual(await preview({ ...point, frameId: first.frameId }), { state: 'fresh_preview_required' });
      assert.equal(await dialog.isVisible(), false);
      const emptyPoint = await preview({ action: 'address_preview' });
      assert.deepEqual(await preview({ ...point, frameId: emptyPoint.frameId, x: 200, y: 40 }),
        { state: 'dialog_unconfirmed' });
      assert.deepEqual(await preview({ action: 'address_dialog_state' }), { state: 'dialog_not_visible' });
      const current = await preview({ action: 'address_preview' });
      // Reproduce the small rounding differences between Chromium captures
      // even on runners where two ordinary captures happen to be identical.
      await page.locator('#paint-noise').evaluate(pixel => { pixel.style.backgroundColor = 'rgb(206,197,203)'; });
      assert.deepEqual(await preview({ ...point, frameId: current.frameId }), { state: 'dialog_opened' });
      assert.deepEqual(await preview({ action: 'address_dialog_state' }), { state: 'dialog_opened' });
      assert.equal(await dialog.isVisible(), true);
      assert.equal(await page.locator('#draft').inputValue(), 'Сохранённый черновик');
      assert.deepEqual(context.pages(), [page]);
      assert.deepEqual(await preview({ ...point, frameId: current.frameId }), { state: 'fresh_preview_required' });
    } finally {
      await context.close();
      await fs.rm(scratch, { recursive: true, force: true });
    }
  }
  await markStage('claim_during_sso_callback');
  {
    const context = await owned.browser.newContext(), origin = 'https://www.gosuslugi.ru';
    const callback = origin + '/callback?state=synthetic-state&code=synthetic-code';
    const auth = new URL('https://esia.gosuslugi.ru/aas/oauth2/ac');
    auth.search = new URLSearchParams({ redirect_uri: origin + '/callback', state: 'synthetic-state',
      client_id: 'SYNTHETIC', response_type: 'code' });
    let callbackStarted, releaseCallback;
    const started = new Promise(resolve => { callbackStarted = resolve; });
    const released = new Promise(resolve => { releaseCallback = resolve; });
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      assert.equal(route.request().method(), 'GET', 'SSO return must not submit any credentials');
      if (url.origin === origin && url.pathname === '/callback') {
        callbackStarted(); await released;
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<h1>Кабинет</h1>' });
      }
      if (url.origin === 'https://esia.gosuslugi.ru') return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<script>location.replace(${JSON.stringify(callback)})</script>` });
      if (url.origin === origin) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: `<a href="${auth.href.replaceAll('&', '&amp;')}">Вход через ЕСИА</a>` });
      return route.abort();
    });
    try {
      const page = await context.newPage(); await page.goto(origin);
      current = await createEsiaAuthorization(page, { ...identity, configHome: config.root, origin, confirm: true });
      const observer = observeEsiaAuthorization(current);
      // Do not await this click: its navigation intentionally waits for the
      // callback response. Claim through the real native-permit protocol while
      // callbackSeen has revoked inputs but HTTP/document proof is still absent.
      const clicked = page.getByRole('link', { name: 'Вход через ЕСИА' }).click();
      clicked.catch(() => {}); // A failed claim still closes the pending navigation in finally.
      // A click can settle at the intermediate ESIA document before its SSO
      // redirect starts. Only the callback event resolves this wait; a failed
      // click or bounded deadline rejects it, without relying on task ordering
      // or waiting for the native guardian's outer cap on a broken fixture.
      let callbackTimer;
      try {
        await Promise.race([started, new Promise((_resolve, reject) => {
          callbackTimer = setTimeout(() => reject(new Error('callback_request_not_observed')), 15000);
          clicked.catch(reject);
        })]);
      } finally { clearTimeout(callbackTimer); }
      const info = await current.request;
      const authorization = await readAuthorization(config.root, identity, info.sessionId, info.requestId, origin, helper);
      const authorizer = new EsiaAuthorizer({ identity, leaseId, guardPid: process.pid, authorization, authorizerControl },
        { permit, onPhase: async () => {} });
      assert.equal((await authorizer.claim()).returning, true);
      assert.equal(authorizer.completed, false);
      assert.equal(observer.snapshot().phase, 'esia_authorization_required');
      releaseCallback(); await clicked;
      assert.equal(await authorizer.authenticate(null), true);
      const result = await current.authenticated;
      assert.equal(result.page, page); assert.equal(result.context, context);
      assert.deepEqual(result.serviceResponse, { httpStatus: 200, httpOrigin: origin });
      await authorizer.close(); await current.close(); current = null;
      assert.equal(page.isClosed(), false);
    } finally { releaseCallback(); await context.close(); }
  }
  // Exercise actual Playwright main-document HTTP status propagation, including
  // failure before any OAuth binding. Only the ESIA response is a provider
  // failure: the entry error stays caller-owned and the verified callback error
  // hands back the context. No credentials, OS unlock or auth DOM are needed.
  for (const failureAt of ['entry', 'esia', 'callback']) {
    await markStage(`http_503_${failureAt}`);
    const context = await owned.browser.newContext();
    const origin = 'https://ej.sudrf.ru';
    const callback = origin + '/callback?state=synthetic-state&code=synthetic-code';
    const auth = new URL('https://esia.gosuslugi.ru/aas/oauth2/ac');
    auth.search = new URLSearchParams({ redirect_uri: origin + '/callback', state: 'synthetic-state',
      client_id: 'SYNTHETIC', response_type: 'code' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      const failed = failureAt === 'entry' && url.pathname === '/unavailable' ||
        failureAt === 'esia' && url.origin === 'https://esia.gosuslugi.ru' ||
        failureAt === 'callback' && url.pathname === '/callback';
      const next = url.origin === 'https://esia.gosuslugi.ru' ? callback : auth.href;
      return route.fulfill({ status: failed ? 503 : 200, contentType: 'text/html',
        body: failed ? '<h1>503 Service Unavailable</h1>' : url.pathname === '/'
          ? '<h1>Public entry</h1>' : `<script>location.replace(${JSON.stringify(next)})</script>` });
    });
    const page = await context.newPage(); await page.goto(origin);
    current = await createEsiaAuthorization(page, { ...identity, configHome: config.root, origin, confirm: true });
    await page.goto(failureAt === 'entry' ? origin + '/unavailable' : auth.href);
    if (failureAt === 'esia') {
      await assert.rejects(current.authenticated, error => {
        assert.equal(error.code, 'service_http_error'); assert.equal(error.httpStatus, 503);
        assert.equal(error.httpOrigin, 'https://esia.gosuslugi.ru');
        assert.doesNotMatch(JSON.stringify(error), /synthetic-state|synthetic-code/); return true;
      });
    } else if (failureAt === 'entry') {
      const result = await Promise.race([current.authenticated.then(() => 'completed', error => error.code),
        new Promise(resolve => setTimeout(() => resolve('pending'), 50))]);
      assert.equal(result, 'pending', 'a site error before OAuth is neither ESIA success nor ESIA refusal');
    } else {
      await page.getByRole('heading', { name: '503 Service Unavailable', exact: true }).waitFor();
      const info = await current.request;
      const authorization = await readAuthorization(config.root, identity, info.sessionId, info.requestId, origin, helper);
      const authorizer = new EsiaAuthorizer({ identity, leaseId, guardPid: process.pid, authorization, authorizerControl },
        { permit, onPhase: async () => {} });
      await authorizer.claim(); assert.equal(authorizer.completed, true, 'a completed ESIA return needs no credentials');
      const result = await current.authenticated;
      assert.equal(result.page, page); assert.equal(result.context, context);
      assert.deepEqual(result.serviceResponse, { httpStatus: 503, httpOrigin: origin });
      await authorizer.close();
    }
    assert.equal(page.isClosed(), false); assert.equal(page.context(), context);
    await current.close(); current = null;
    await context.close();
  }
  await markStage('account_block_recovery');
  {
    const context = await owned.browser.newContext();
    const origin = 'https://blocked.example.org', callback = origin + '/callback?state=synthetic-state&code=synthetic-code';
    const auth = new URL('https://esia.gosuslugi.ru/aas/oauth2/ac');
    auth.search = new URLSearchParams({ redirect_uri: origin + '/callback', state: 'synthetic-state',
      client_id: 'SYNTHETIC', response_type: 'code' });
    let loginPosts = 0, blocked = true, retainedGate = null;
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.fulfill({ contentType: 'text/html; charset=utf-8',
        body: url.pathname === '/callback'
          ? `<script>opener.postMessage('synthetic-authorized', ${JSON.stringify(origin)});window.close()</script>`
          : `<input name="draft"><a id="login">Вход через ЕСИА</a><script>document.querySelector('a').onclick=()=>window.open(${JSON.stringify(auth.href)})</script>` });
      if (url.origin !== 'https://esia.gosuslugi.ru') return route.abort();
      if (url.pathname === '/login-post') { loginPosts++; return route.fulfill({ body: 'ok' }); }
      const form = `<form><input id="login" name="login"><input type="password" id="password" name="password"><button>Войти</button></form>
        <script>document.querySelector('form').onsubmit=async e=>{e.preventDefault();await fetch('/login-post',{method:'POST'});location.href=${JSON.stringify(callback)}};</script>`;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: blocked
        ? '<h1>Доступ временно заблокирован</h1><p>Доступ будет разблокирован в течение 72 часов</p>' + form : form });
    });
    const page = await context.newPage(); await page.goto(origin);
    await page.locator('input[name=draft]').fill('Черновик остаётся после блокировки');
    current = await createEsiaAuthorization(page, { ...identity, configHome: config.root, origin, confirm: true });
    await page.getByText('Вход через ЕСИА', { exact: true }).click();
    const info = await current.request;
    const authorization = await readAuthorization(config.root, identity, info.sessionId, info.requestId, origin, helper);
    const authorizer = new EsiaAuthorizer({ identity, leaseId, guardPid: process.pid, authorization, authorizerControl },
      { permit, onPhase: async () => {}, getCredentialGate: () => activeCredentialGate(retainedGate),
        onAuthRefused: async (reason, hours) => { retainedGate ??= credentialGate(reason, hours); } });
    await authorizer.claim();
    const credentials = { login: '+70000000000', password: 'synthetic-password', totp: null };
    assert.equal(await authorizer.authenticate(credentials), false);
    assert.equal(authorizer.manualReason, 'account_temporarily_blocked');
    assert.equal(loginPosts, 0);
    const popup = context.pages().find(candidate => candidate !== page);
    for (const input of await popup.locator('input').all()) assert.equal(await input.inputValue(), '', 'block precedes every secret field');
    assert.equal(await authorizer.authenticate(credentials), false);
    assert.equal(loginPosts, 0, 'resume cannot retry a blocked account');
    blocked = false; await popup.reload();
    assert.equal(await authorizer.authenticate(credentials), false, 'a clean form alone cannot reset the retained block');
    retainedGate = recoveredCredentialGate(retainedGate, true); // Synthetic operator reports recovery.
    assert.equal(await authorizer.authenticate(credentials), true);
    const result = await current.authenticated;
    assert.equal(result.context, context); assert.equal(result.page, page);
    assert.equal(loginPosts, 1, 'exactly one credential submission after explicit recovery');
    assert.equal(await page.locator('input[name=draft]').inputValue(), 'Черновик остаётся после блокировки');
    await authorizer.close(); await current.close(); current = null; await context.close();
  }
  await markStage('pos_submission');
  await testPosSubmission(owned.browser);
  assert.ok(nativePermits > 40, 'secret characters need actual native permits');
  await fs.writeFile(config.file, JSON.stringify({ ok: true, browserPid }), { mode: 0o600 });
} catch (error) {
  await fs.writeFile(config.file, JSON.stringify({ ok: false, stage, diagnostic: error.stack }), { mode: 0o600 });
} finally {
  await current?.close().catch(() => {});
  callbackServer?.close(); callbackServer?.closeAllConnections();
  const fallback = setTimeout(() => process.exit(1), 2000); fallback.unref();
  await owned?.browser?.close().catch(() => {}); await owned?.server.close().catch(() => {});
  process.exit(0);
}
