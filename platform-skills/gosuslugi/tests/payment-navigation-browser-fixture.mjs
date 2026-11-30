import assert from 'node:assert/strict';

const origin = 'https://www.gosuslugi.ru';
const historyUrl = `${origin}/pay/paymentHistory`;
const listPath = '/pay/forPayment';
// Use the two list routes from the public payment app. All documents and
// effects are synthetic. The tab handler deliberately prevents navigation to
// prove that the runtime opens the destination without dispatching a click.
const markup = `<!doctype html><html lang="ru"><body>
<a id="tab" href="${listPath}">К оплате</a>
<a href="/pay">Неоплаченные начисления</a>
<a href="https://pay.gosuslugi.ru/pay/?billIds=123" target="_blank" data-charge>Оплатить штраф</a>
<a href="/pay" data-charge>Оплатить</a>
<a href="${listPath}?action=pay" data-charge>Другие начисления к оплате</a>
<form><button type="submit">Далее</button></form>
<script>
for (const control of document.querySelectorAll('#tab,[data-charge],form')) {
  control.addEventListener(control.tagName === 'FORM' ? 'submit' : 'click', event => {
    event.preventDefault();
    sessionStorage.setItem('payment-handler-ran', 'true');
  });
}
</script></body></html>`;

export async function paymentNavigationBrowserSmoke(portal) {
  const requestMethods = [];
  const intercept = route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || !['/pay/paymentHistory', '/pay', listPath].includes(url.pathname)) return route.abort();
    if (!request.isNavigationRequest()) return route.abort();
    requestMethods.push(request.method());
    return route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: url.href === historyUrl ? markup : '<!doctype html><h1>Список начислений</h1>' });
  };
  await portal.page.route('**/*', intercept);
  const snapshot = () => portal.snapshot(value => value);
  const click = ref => portal.action({ action: 'click', ref });
  const control = (state, label) => {
    const found = state.controls.find(item => item.label === label);
    assert.ok(found, `missing payment control: ${label}`);
    return found;
  };
  try {
    await portal.page.goto(historyUrl);
    let state = await snapshot();
    const tab = control(state, 'К оплате');
    assert.deepEqual(Object.keys(tab).sort(), ['label', 'ref', 'tag', 'type'], 'the destination stays private to the adapter');
    await click(tab.ref);
    assert.equal(portal.page.url(), origin + listPath);
    assert.equal(await portal.page.locator('h1').textContent(), 'Список начислений');
    assert.equal(await portal.page.evaluate(() => sessionStorage.getItem('payment-handler-ran')), null);
    await assert.rejects(click(tab.ref), /fresh_snapshot_required/);

    await portal.page.goto(historyUrl);
    state = await snapshot();
    for (const label of ['Оплатить штраф', 'Оплатить', 'Другие начисления к оплате', 'Далее']) {
      await assert.rejects(click(control(state, label).ref), /manual_confirmation_required/, label);
    }
    assert.equal(portal.page.url(), historyUrl);
    assert.equal(await portal.page.evaluate(() => sessionStorage.getItem('payment-handler-ran')), null);

    const staleTab = control(state, 'К оплате');
    await portal.page.locator('#tab').evaluate(node => node.setAttribute('href', '/pay'));
    await assert.rejects(click(staleTab.ref), /fresh_snapshot_required/);
    state = await snapshot();
    await click(control(state, 'Неоплаченные начисления').ref);
    assert.equal(portal.page.url(), origin + '/pay');
    assert.deepEqual(requestMethods, ['GET', 'GET', 'GET', 'GET']);
  } finally {
    await portal.page.unroute('**/*', intercept);
  }
}
