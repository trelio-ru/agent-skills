import assert from 'node:assert/strict';

// The organization UI renders repeated pairs of spans without href or ARIA.
// Clicking "join" opens a picker. Only confirming a selection would write.
// Simulate the site's stuck loader on a failed list read, without contacting
// ESIA or using any real organization, group, employee or login data.
const origin = 'https://esia.gosuslugi.ru';
const groups = origin + '/profile/org/42/perms_grp';
const endpoint = origin + '/profile/rs/orgs/42/emps/';
const join = 'Присоединить нового сотрудника';
const view = 'Посмотреть сотрудников в группе';
const markup = `<!doctype html><meta charset="utf-8">
  <div class="system"><h4 class="system-header">Система</h4>
  ${['Первая группа', 'Вторая группа'].map((name, index) => `
    <div class="group-wrapper">
      <div class="group-info row"><div class="name span_6">${name}</div></div>
      <div class="actions">
        <div><span class="pseudo-link" onclick="loadList(${index}, 'out')">${join}</span></div>
        <div><span class="pseudo-link" onclick="loadList(${index}, 'in')">${view}</span></div>
      </div>
    </div>`).join('')}
  </div><output></output>
  <script>
    function loadList(group, kind) {
      const result = document.querySelector('output');
      result.textContent = 'Загрузка';
      const request = new XMLHttpRequest();
      request.open('GET', '/profile/rs/prns/../orgs/42/emps/' + group + '/' + kind + '?embed=(person.elements)&pageIndex=1');
      request.responseType = 'json';
      request.onload = () => {
        if (request.status === 200 && request.response) result.textContent = request.response.title;
      };
      request.send();
    }
  </script>`;

export function organizationRoute(route, url) {
  if (route.request().method() !== 'GET') return route.abort();
  if (url.href === groups) return route.fulfill({ contentType: 'text/html', body: markup });
  if (url.pathname === '/idp/rlogin') return route.fulfill({ contentType: 'text/html', body: '<p>Login</p>' });
  if (url.href.startsWith(endpoint + '2/in?')) return route.abort('blockedbyclient');
  if (url.href.startsWith(endpoint + '0/in?')) return route.fulfill({ status: 503, json: { message: 'private-error' } });
  if (url.href.startsWith(endpoint + '0/out?')) return route.fulfill({ contentType: 'text/html', body: 'private-page' });
  if (url.href.startsWith(endpoint + '1/in?')) return route.fulfill({ json: { title: 'Состав группы' } });
  if (url.href.startsWith(endpoint + '1/out?')) return route.fulfill({ json: { title: 'Выбор сотрудника' } });
  return route.abort();
}

export async function organizationGroupsSmoke(portal, delivered) {
  const snapshot = () => portal.snapshot(value => value);
  const click = async (group, label) => {
    const item = (await snapshot()).controls.find(control => control.label === label && control.group === group);
    assert.ok(item, 'both actions are addressable within each group');
    await portal.action({ action: 'click', ref: item.ref });
  };
  // The organization namespace belongs to the portal, not to login or
  // personal security settings on the very same origin.
  for (const url of [origin + '/idp/rlogin', origin + '/profile/user/settings', origin + '/profile/organization',
    origin + '/profile/org/../../idp/rlogin', 'https://roles.gosuslugi.ru/profile/org/42/perms_grp']) {
    await assert.rejects(portal.action({ action: 'navigate', url }), /provider_url_rejected/);
  }
  await portal.action({ action: 'navigate', url: groups });
  assert.equal(portal.reviewContext().pageKind, 'official_public');
  await assert.rejects(portal.typeSecret(null, 'unused'), /secret_origin_rejected/);
  await click('Вторая группа', view);
  await portal.page.getByText('Состав группы', { exact: true }).waitFor();
  await click('Вторая группа', join);
  await portal.page.getByText('Выбор сотрудника', { exact: true }).waitFor();
  assert.deepEqual(delivered.filter(url => url.startsWith(endpoint)), [endpoint + '1/in', endpoint + '1/out']);
  assert.equal(portal.context.pages().length, 1);
  assert.deepEqual((await snapshot()).groupList, { list: 'out', state: 'response', httpStatus: 200 });

  // The same requests can be triggered by a human in the visible window.
  // A failed response must be distinguishable from an empty list. No response
  // text, query, raw route or group ID belongs in the diagnostic.
  for (const [index, expected] of [
    [1, { list: 'in', state: 'http_error', httpStatus: 503 }],
    [0, { list: 'out', state: 'unexpected_content', httpStatus: 200 }],
  ]) {
    const response = portal.page.waitForResponse(r => r.url().startsWith(endpoint));
    await portal.page.locator('.group-wrapper').first().locator('.pseudo-link').nth(index).click();
    await (await response).finished();
    const state = await snapshot();
    assert.deepEqual(state.groupList, expected);
    assert.doesNotMatch(JSON.stringify(state), /private-error|private-page|embed=|\/rs\/orgs/);
  }
  // Client cancellation has no HTTP response. Do not reuse the previous
  // successful status or conflate an intercepted request with a site refusal.
  const failure = portal.page.waitForEvent('requestfailed', request => request.url().startsWith(endpoint));
  await portal.page.evaluate(() => window.loadList(2, 'in'));
  await failure;
  assert.deepEqual((await snapshot()).groupList, { list: 'in', state: 'blocked_by_client' });
  const ref = (await snapshot()).controls.find(control => control.label === join).ref;
  await portal.page.locator('.name').first().evaluate(node => node.textContent = 'Новая группа');
  await assert.rejects(portal.action({ action: 'click', ref }), /fresh_snapshot_required/);
  await portal.page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input autocomplete="one-time-code">'));
  await assert.rejects(snapshot(), /authentication_is_private/);
  await portal.page.reload();
  assert.equal((await snapshot()).groupList, undefined);
  await portal.page.goto(origin + '/idp/rlogin');
  assert.equal(portal.reviewContext().pageKind, 'official_auth');
  await assert.rejects(snapshot(), /authentication_is_private/);
  await assert.rejects(portal.action({ action: 'navigate', url: groups }), /authentication_is_private/);
}
