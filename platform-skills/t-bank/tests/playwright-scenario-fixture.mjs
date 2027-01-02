import './http-host-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Portal } from '../scripts/browser.mjs';
import { compileScenario, executeScenario } from '../scripts/scenario.mjs';

// Настоящий фильтр Portal поверх подмены всех ответов. Проверяем оба сайта
// от открытия формы до передачи готовой вкладки, включая параметры и метод
// возврата. Повторное открытие исходного кабинета потеряло бы состояние банка.
export async function testCabinetReturn(browser, permit) {
  const entry = 'https://www.tbank.ru/mybank/';
  const reserve = 'https://www.tbank-online.com';
  for (const outcome of ['to-reserve', 'on-reserve', 'to-primary', 'post', 'challenge', 'foreign',
    'pin-route', 'pin-widget', 'pin-existing', 'pin-conflict']) {
    const requests = [], phases = [];
    let storage, skipped = 0, reason;
    const primaryLogin = ['to-reserve', 'foreign'].includes(outcome);
    const login = outcome === 'pin-route' ? 'https://id.tbank.ru/auth/set-pin/context' :
      outcome === 'pin-existing' ? 'https://id.tbank.ru/auth/step?return=/auth/set-pin/' :
      primaryLogin ? 'https://id.tbank.ru/auth/step' :
      outcome === 'on-reserve' ? reserve + '/auth/login/' : 'https://id.tbank-online.com/auth/step';
    const origin = outcome === 'to-primary' ? 'https://www.tbank.ru' : reserve;
    const destination = outcome === 'foreign' ? reserve + '.example/mybank/' :
      outcome === 'challenge' ? reserve + '/auth/security/' : origin + '/mybank/?return=synthetic-only';
    const asset = login.startsWith('https://id.tbank-online.com/')
      ? 'https://sso-forms-prod.t-static-online.com/login.js' : 'https://cdn.tbank-online.com/login.js';
    const fixture = {
      newBrowserCDPSession: () => browser.newBrowserCDPSession(),
      newContext: async options => {
        const context = await browser.newContext(options);
        await context.route('**/*', async route => {
          const request = route.request(), url = request.url();
          if (url === asset) return route.fulfill({ contentType: 'application/javascript',
            body: 'setTimeout(()=>detail.innerText="Для быстрого входа на этом устройстве",700)' });
          if (!request.isNavigationRequest()) return route.abort();
          requests.push([request.method(), url]);
          const html = body => route.fulfill({ contentType: 'text/html; charset=utf-8', body });
          if (url === entry) return html('<p>Вход</p>');
          if (url === destination && outcome !== 'foreign') {
            if (outcome === 'challenge') return html('<p>Подтвердите новое устройство</p>');
            return html('<h1>Счета</h1><a href="/mybank/operations/">Операции</a>' +
              '<a href="/mybank/bonus/">Кэшбэк и бонусы</a>' +
              '<script>localStorage.setItem("fixture","saved");document.cookie="fixture=one; Secure; Path=/"</script>');
          }
          if (url !== login) return route.abort();
          // Ни одного знакомого слова в заголовке или на кнопке. Проверяем
          // две независимые подсказки банка, смену порядка действий, позднее
          // появление кнопки, а также настоящее поле password под диалогом.
          if (outcome.startsWith('pin-')) {
            const decline = '<button type="button" id="decline" automation-id="cancel-button"><em>В другой раз</em></button>';
            const widget = '<section automation-id="pin-code-wrapper">' +
              '<input type="password" automation-id="pin-code-input-0"></section>';
            const install = '<button type="button" automation-id="button-submit">Продолжить</button>';
            const panel = outcome === 'pin-route'
              ? '<section><h2>Быстрее в следующий раз</h2><aside>' + decline + '</aside></section>'
              : '<input type="password" name="password"><div role="dialog">' +
                '<h2>Вход в одно касание</h2><p>Больше не нужен пароль или код из СМС</p>' +
                (outcome === 'pin-existing' ? '<form automation-id="pin-form">' + widget + '</form>' : widget) +
                (outcome === 'pin-conflict' ? '<input autocomplete="one-time-code">' : '') +
                '<footer>' + install + '<span id="actions"></span></footer></div>';
            return html(panel + '<script>' +
              'function connect(){document.getElementById("decline").onclick=async()=>{await witness();location.assign("' + destination + '")}}' +
              (outcome === 'pin-route' ? 'connect()' :
                'setTimeout(()=>{actions.innerHTML=' + JSON.stringify(decline) + ';connect()},' +
                (outcome === 'pin-widget' ? 800 : 0) + ')') +
              '</script>');
          }
          // У предложения может не быть пояснения и кнопки установки.
          // Прежде упоминание пароля или другая форма под диалогом
          // немедленно возвращали security_challenge. Контрол без href
          // дополнительно проверяет отказ без доступной роли link.
          if (outcome === 'on-reserve' || outcome === 'to-reserve') {
            const offer = outcome === 'on-reserve'
              ? '<input name="phone"><p>Введите пароль</p><div role="dialog"><h1>Придумайте код</h1>' +
                '<p>Вместо пароля и СМС</p><input name="password" type="password" maxlength="4">' +
                '<a id="decline"><span>Не сейчас</span></a></div>'
              : '<h1>Придумайте код</h1><button id="decline">Не сейчас</button>';
            return html(offer + '<script>decline.onclick=async()=>{await witness();location.assign("' + destination + '")}</script>');
          }
          // Остальные варианты используют загружаемый с CDN текст формы.
          return html('<h1>Придумайте код</h1><p id="detail"></p>' +
            '<input type="password" maxlength="4"><button>Установить</button>' +
            '<form method="post" action="' + destination + '"><button id="decline">Не сейчас</button></form>' +
            '<script src="' + asset + '"></script><script>' +
            'decline.onclick=async e=>{e.preventDefault();await witness();' +
            (outcome === 'post' ? 'document.forms[0].submit()' : 'location.assign("' + destination + '")') +
            '}</script>');
        });
        return context;
      },
    };
    const bank = new Portal(fixture, permit, {
      onPhase: (phase, why) => { phases.push(phase); reason = why; }, persist: async state => { storage = state; },
    });
    bank.typeSecret = () => assert.fail('never type a secret into a quick PIN offer');
    try {
      await bank.open(null);
      await bank.page.exposeFunction('witness', () => { skipped++; });
      await bank.page.goto(login);
      if (outcome === 'pin-existing' || outcome === 'pin-conflict') {
        // Здесь та же кнопка уже видна. Ввод старого PIN и смешанный запрос
        // одноразового кода не должны приводить ни к клику, ни к вводу.
        await bank.page.locator('#decline').waitFor();
        assert.equal(await bank.authenticate({}), false);
        assert.equal(reason, outcome === 'pin-existing' ? 'existing_pin_required' : 'quick_pin_other_prompt');
        assert.equal(skipped, 0);
        assert.equal(storage, undefined);
        continue;
      }
      if (outcome === 'foreign') {
        await assert.rejects(bank.authenticate({}), error => error.code === 'unexpected_provider_origin');
        assert.equal(bank.navigationBlocked, true);
        assert.deepEqual(phases, ['authenticating']);
      } else if (outcome === 'challenge') {
        assert.equal(await bank.authenticate({}), false);
        assert.deepEqual(phases, ['authenticating', 'user_required']);
      } else {
        assert.equal(await bank.authenticate({}), true, outcome);
        assert.deepEqual(phases, ['authenticating', 'ready']);
        assert.equal((await bank.playwrightContext()).page.url(), destination);
        assert.deepEqual(storage.origins.map(o => o.origin), [origin]);
        assert.deepEqual(storage.cookies.map(c => c.domain), [new URL(origin).hostname]);
      }
      if (!phases.includes('ready')) assert.equal(storage, undefined);
      assert.equal(skipped, 1);
      const expected = [['GET', entry], ['GET', login]];
      if (outcome !== 'foreign') expected.push([outcome === 'post' ? 'POST' : 'GET', destination]);
      assert.deepEqual(requests, expected, outcome);
    } finally { await bank.close(); }
  }
}

/** Real Playwright, synthetic bank/partner/download responses only. */
export async function testPlaywrightScenarios(browser, nativePermit, root) {
  let expired = false, phase, foreignRequests = 0;
  const fixtureBrowser = {
    newBrowserCDPSession: () => browser.newBrowserCDPSession(),
    newContext: async options => {
      const context = await browser.newContext(options);
      // Portal.open adds its real auth policy above this route. Allowed
      // requests fall through to our fixture, never to an actual bank.
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === 'https://bank-partner.example') {
          foreignRequests++;
          await route.fulfill({ contentType: 'text/html; charset=utf-8', body:
            '<h1>Синтетический партнёр</h1><script>localStorage.setItem("partner-session","synthetic-only")</script>' });
        } else if (url.origin === 'https://www.tbank.ru' && url.pathname === '/statement.txt') {
          await route.fulfill({ contentType: 'text/plain', headers: { 'Content-Disposition': 'attachment; filename="statement.txt"' }, body: 'synthetic statement' });
        } else if (url.origin === 'https://www.tbank.ru') {
          await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
            <h1>Мои счета</h1><button>Выйти</button><button>Полные реквизиты</button>
            <div contenteditable="true" aria-label="Сообщение"></div>
            <input type="file" aria-label="Приложить файл">
            <button id="send">Отправить</button><p id="result"></p>
            <a href="https://bank-partner.example/confirm" target="_blank">Открыть партнёра</a>
            <a href="/statement.txt">Выписка</a>
            <iframe src="https://bank-partner.example/frame"></iframe>
            <script>window.sends=0;document.getElementById('send').onclick=()=>{
              sends++;document.getElementById('result').textContent='Отправлено '+sends;
            };localStorage.setItem('bank-session','synthetic-only');</script>` });
        } else await route.abort();
      });
      return context;
    },
  };
  const bank = new Portal(fixtureBrowser, async (...args) => {
    if (expired) throw Error('synthetic_expired');
    return nativePermit(...args);
  }, { onPhase: value => { phase = value; }, persist: async () => {} });
  try {
    await bank.open(null);
    await assert.rejects(bank.playwrightContext(), /session_not_ready/);
    await bank.page.frameLocator('iframe').locator('h1').waitFor();
    assert.equal(foreignRequests, 1, 'the cabinet loads its partner frame before handoff');
    assert.equal(await bank.authenticate({}), true); assert.equal(phase, 'ready');
    await bank.page.locator('body').evaluate(body => { const input = document.createElement('input'); input.type = 'password'; input.id = 'renewed-login'; body.append(input); });
    await assert.rejects(bank.playwrightContext(), /authentication_is_private/);
    assert.equal(bank.handedOff, false, 'a returned login screen must not be handed over');
    await bank.page.locator('#renewed-login').evaluate(input => input.remove());
    const originalContext = bank.context, originalPage = bank.page;
    const handles = await bank.playwrightContext();
    assert.equal(handles.context, originalContext); assert.equal(handles.page, originalPage);
    assert.equal(bank.handedOff, true);
    const readonly = await executeScenario(compileScenario('return { heading: await page.locator("h1").innerText(), sends: await page.evaluate(() => window.sends) };'), handles);
    assert.deepEqual(readonly.result, { heading: 'Мои счета', sends: 0 });

    // This uses locators, evaluation, upload, a popup, a cross-origin frame
    // and a native download. It is impossible through the old fixed actions.
    const downloadPath = path.join(root, 'synthetic-statement.txt');
    const result = await executeScenario(compileScenario(`
      await page.getByRole('textbox').count();
      await page.locator('[contenteditable]').fill('Синтетический вопрос');
      await page.getByLabel('Приложить файл').setInputFiles({ name: 'question.txt', mimeType: 'text/plain', buffer: Buffer.from('synthetic upload') });
      await page.getByRole('button', { name: 'Отправить', exact: true }).click();
      const popupPromise = context.waitForEvent('page');
      await page.getByRole('link', { name: 'Открыть партнёра' }).click();
      const popup = await popupPromise;
      await popup.waitForLoadState('domcontentloaded');
      const partner = await popup.locator('h1').innerText();
      // Edge can still expose the previous blocked-page h1 until the new
      // cross-process frame navigation commits. Await that exact document.
      const frame = await (await page.locator('iframe').elementHandle()).contentFrame();
      await Promise.all([
        frame.waitForURL('https://bank-partner.example/frame?after=handoff', { waitUntil: 'domcontentloaded' }),
        page.locator('iframe').evaluate(frame => { frame.src = 'https://bank-partner.example/frame?after=handoff'; })
      ]);
      const frameHeading = await page.frameLocator('iframe').locator('h1').innerText();
      const downloadPromise = page.waitForEvent('download');
      await page.getByRole('link', { name: 'Выписка' }).click();
      const download = await downloadPromise;
      await download.saveAs(${JSON.stringify(downloadPath)});
      return { result: await page.locator('#result').innerText(), partner, frameHeading,
        file: await page.getByLabel('Приложить файл').evaluate(input => input.files[0].name),
        download: download.suggestedFilename(), originalOpen: context.pages().includes(page),
        popupOpen: context.pages().includes(popup) && !popup.isClosed() };
    `), handles);
    assert.deepEqual(result.result, { result: 'Отправлено 1', partner: 'Синтетический партнёр',
      frameHeading: 'Синтетический партнёр', file: 'question.txt', download: 'statement.txt', originalOpen: true, popupOpen: true });
    assert.equal(await fs.readFile(downloadPath, 'utf8'), 'synthetic statement');
    const saved = await bank.storage();
    assert.ok(saved.origins.some(origin => origin.origin === 'https://www.tbank.ru'));
    assert.ok(!saved.origins.some(origin => origin.origin === 'https://bank-partner.example'), 'external state is not imported into the bank vault');
    const again = await bank.playwrightContext();
    assert.equal(again.context, originalContext); assert.equal(again.page, originalPage);
    assert.equal((await executeScenario(compileScenario('return await page.evaluate(() => window.sends);'), again)).result, 1);
    await assert.rejects(executeScenario(compileScenario(`
      await page.getByRole('button', { name: 'Отправить', exact: true }).click();
      throw Error('synthetic failure after sending');
    `), again), /script_result_unknown/);
    assert.equal((await executeScenario(compileScenario('return await page.evaluate(() => window.sends);'), again)).result, 2,
      'unknown outcome is read back without replaying the script');
    await assert.rejects(bank.authenticate({ password: 'synthetic-only' }), /new_session_required_after_handoff/);
    // Closing the initial window is supported by the full-context contract.
    // Persistence must bind the surviving popup, not the original window ID.
    await originalPage.close();
    const surviving = await bank.playwrightContext();
    assert.equal(surviving.context, originalContext);
    assert.equal(surviving.page.isClosed(), false);
    await bank.storage();
    expired = true;
    await assert.rejects(bank.playwrightContext(), /synthetic_expired/);
    expired = false;
    await bank.close(); assert.equal(originalPage.isClosed(), true);
  } finally { await bank.close().catch(() => {}); }

  // A main document may return valid HTML with a failing HTTP status. The
  // shared observer must stop login/context handoff before reading that DOM;
  // the private query string and response body must never reach the error.
  const unavailableBrowser = {
    newBrowserCDPSession: () => browser.newBrowserCDPSession(),
    newContext: async options => {
      const context = await browser.newContext(options);
      await context.route('**/*', route => route.fulfill({ status: 503,
        contentType: 'text/html', body: '<h1>Private fixture body</h1>' }));
      return context;
    },
  };
  const unavailable = new Portal(unavailableBrowser, nativePermit, {
    onPhase: () => assert.fail('HTTP failure must not enter a login phase'),
    persist: async () => assert.fail('HTTP failure must not save bank state'),
  });
  try {
    await assert.rejects(unavailable.open(null), error => error.code === 'service_http_error'
      && error.httpStatus === 503 && error.httpOrigin === 'https://www.tbank.ru');
    await assert.rejects(unavailable.playwrightContext(), error => error.code === 'service_http_error');
    assert.equal(unavailable.handedOff, false);
  } finally { await unavailable.close(); }
}
