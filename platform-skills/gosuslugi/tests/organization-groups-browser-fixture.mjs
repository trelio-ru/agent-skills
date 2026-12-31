import assert from 'node:assert/strict';

// The organization UI renders repeated pairs of spans without href or ARIA.
// Clicking "join" opens a picker. Only confirming a selection would write.
// Simulate the site's stuck loader on a failed list read, without contacting
// ESIA or using any real organization, group, employee or login data.
const origin = 'https://esia.gosuslugi.ru';
export const accessPage = 'https://lk.gosuslugi.ru/org-profile/proxies/list/current';
const groups = origin + '/profile/org/42/perms_grp';
const endpoint = origin + '/profile/rs/orgs/42/emps/';
const join = 'Присоединить нового сотрудника';
const view = 'Посмотреть сотрудников в группе';
const markup = `<!doctype html><meta charset="utf-8">
  <div class="groups-list"><ul class="items">
    <li class="item"><div class="name" onclick="this.classList.add('chosen')">Быстрый выбор</div></li>
  </ul></div>
  <a onclick="document.querySelector('section').hidden = false">расширенным поиском</a>
  <section hidden>
    ${['orgsFilter', 'sysFilter', 'groupsFilter'].map(id => `
      <ngx-select id="${id}">
        <div class="ngx-select__toggle" onclick="this.nextElementSibling.hidden = false">Все</div>
        <div hidden>
          <input class="ngx-select__search">
          <a class="ngx-select__item" href="#" onclick="this.parentElement.hidden = true;
            this.parentElement.previousElementSibling.textContent = this.textContent; return false">Вариант</a>
        </div>
      </ngx-select>`).join('')}
  </section>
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
  // The portal displays the link as an Angular card, without an anchor or
  // button role. Start one step before ESIA so a missing ref cannot be
  // hidden by the fixture navigating directly to the destination.
  if (url.href === accessPage) return route.fulfill({ contentType: 'text/html', body: `
    <!doctype html><meta charset="utf-8">
    <h4>Группы доступа</h4>
    <lk-proxies-accesses>
      <div class="proxies-accesses__card" onclick="location.href='${groups}'"><h4>Группы доступа</h4></div>
    </lk-proxies-accesses>` });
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
  await portal.action({ action: 'navigate', url: accessPage });
  const cards = async () => (await snapshot()).controls.filter(c => c.label === 'Группы доступа');
  const entry = await cards();
  assert.equal(entry.length, 1, 'only the access card, not a plain heading, opens the groups');
  const card = portal.page.locator('lk-proxies-accesses div');
  await card.evaluate(node => node.removeAttribute('class'));
  await assert.rejects(portal.action({ action: 'click', ref: entry[0].ref }), /fresh_snapshot_required/);
  await card.evaluate(node => node.className = 'proxies-accesses__card');
  await portal.action({ action: 'click', ref: (await cards())[0].ref });
  await portal.page.waitForURL(groups);
  assert.equal(delivered.filter(url => url === groups).length, 1);
  assert.equal(portal.reviewContext().pageKind, 'official_public');
  await assert.rejects(portal.typeSecret(null, 'unused'), /secret_origin_rejected/);
  const find = async (tag, label, filter) => {
    const item = (await snapshot()).controls.find(c => c.tag === tag && c.label === label && c.filter === filter);
    assert.ok(item, 'the visible control is identified by its own filter');
    return item.ref;
  };
  const choose = async (...args) => portal.action({ action: 'click', ref: await find(...args) });
  await choose('div', 'Быстрый выбор');
  assert.equal(await portal.page.locator('.item .chosen').count(), 1);
  await choose('a', 'расширенным поиском');
  for (const id of ['orgsFilter', 'sysFilter', 'groupsFilter']) {
    await choose('div', 'Все', id);
    await find('input', '', id);
    await choose('a', 'Вариант', id);
    await find('div', 'Вариант', id);
  }
  // The preceding download fixture can leave a browser-internal tab in
  // Edge. Watch popups from this page during the actions (even ones that
  // close immediately), then verify the result in the original document.
  const page = portal.page;
  let popups = 0;
  const countPopup = () => { popups++; };
  page.on('popup', countPopup);
  try {
    await click('Вторая группа', view);
    await page.getByText('Состав группы', { exact: true }).waitFor();
    await click('Вторая группа', join);
    await page.getByText('Выбор сотрудника', { exact: true }).waitFor();
  } finally {
    page.off('popup', countPopup);
  }
  assert.equal(popups, 0);
  assert.ok(portal.page === page && !page.isClosed());
  assert.equal(page.url(), groups);
  assert.deepEqual(delivered.filter(url => url.startsWith(endpoint)), [endpoint + '1/in', endpoint + '1/out']);
  assert.equal(portal.context.pages().filter(tab => /^https?:/.test(tab.url())).length, 1);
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
  // Keep the visible outcome even when the page text cuts off before the
  // selected row. The join dialog must not erase the previous member view.
  await portal.page.evaluate(() => {
    document.body.prepend('x'.repeat(17000));
    document.querySelector('.group-wrapper').insertAdjacentHTML('beforeend',
      '<div hidden class="emps-wrapper">Старый список</div><div class="loader"><my-trobber>Загрузка</my-trobber></div>');
    document.body.insertAdjacentHTML('beforeend', `
      <my-modal-join-emps>
        <ngx-select id="joinEmps" class="loading">
          <input type="text" class="ngx-select__search" placeholder="Введите ФИО участника">
        </ngx-select>
        <button type="button" disabled>Добавить</button>
      </my-modal-join-emps>`);
    // ngx-select mounts the menu on focus. With an empty source collection
    // the component still builds the no-match row, but keeps the menu out of
    // layout. Its text therefore exists in textContent and not in innerText.
    const picker = document.querySelector('#joinEmps');
    document.querySelector('#orgsFilter').insertAdjacentHTML('beforeend', `
      <ul class="ngx-select__choices"><li class="ngx-select__item_no-found">Нет ведомств</li></ul>`);
    const input = picker.querySelector('input');
    input.onfocus = () => picker.insertAdjacentHTML('beforeend', `
      <ul class="ngx-select__choices dropdown-menu" role="menu" style="display:none">
        <li class="ngx-select__item ngx-select__item_no-found dropdown-header">Результатов не найдено</li>
      </ul>`);
    input.onblur = () => picker.querySelector('ul').remove();
    input.focus();
  });
  const loading = await snapshot();
  assert.deepEqual(loading.groupView, { members: { group: 'Первая группа', state: 'loading' }, picker: 'loading' });
  assert.equal(loading.groupList.state, 'blocked_by_client', 'a stuck spinner cannot conceal the failed request');
  await portal.page.evaluate(() => {
    const row = document.querySelector('.group-wrapper .loader');
    row.className = 'no-emps';
    row.textContent = 'Пусто';
  });
  const empty = await snapshot();
  assert.doesNotMatch(empty.text, /Пусто/);
  assert.deepEqual(empty.groupView, { members: { group: 'Первая группа', state: 'empty' }, picker: 'loading' });
  await portal.page.evaluate(() => {
    document.querySelector('.no-emps').className = 'emps-wrapper';
    document.querySelector('#joinEmps input').blur();
    document.querySelector('#joinEmps').classList.remove('loading');
  });
  const shown = await portal.snapshot(value => value.replaceAll('Первая группа', 'Группа'));
  assert.deepEqual(shown.groupView, { members: { group: 'Группа', state: 'shown' }, picker: 'shown' });
  // Exercise an actual search, not just opening the modal. The displayed
  // membership survives a local search returning no eligible candidates.
  const search = shown.controls.find(c => c.filter === 'joinEmps' && c.tag === 'input');
  assert.ok(search);
  await portal.action({ action: 'fill', ref: search.ref, text: 'Тестов' });
  const menu = page.locator('#joinEmps .ngx-select__choices');
  assert.equal(await menu.isVisible(), false);
  assert.equal(await menu.locator('li').textContent(), 'Результатов не найдено');
  const filtered = await snapshot();
  assert.deepEqual(filtered.groupView, { members: { group: 'Первая группа', state: 'shown' },
    picker: 'shown', candidates: 'empty' });
  assert.doesNotMatch(JSON.stringify(filtered), /Тестов|Результатов не найдено/);
  assert.equal(await page.getByRole('button', { name: 'Добавить' }).isDisabled(), true);
  // A local filter can change the row without any new GET. A different
  // caption must still work, and an ordinary option with the old caption
  // must immediately clear the empty state.
  await menu.evaluate(list => {
    list.style.display = 'block';
    list.querySelector('li').textContent = 'No matches';
  });
  assert.equal((await snapshot()).groupView.candidates, 'empty');
  await menu.evaluate(list => {
    list.innerHTML = '<li><a class="ngx-select__item">Результатов не найдено</a></li>';
  });
  assert.equal((await snapshot()).groupView.candidates, undefined);
  await page.locator('#joinEmps input').blur();
  assert.equal((await snapshot()).groupView.candidates, undefined);
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<h2>Истек срок действия сессии</h2>'));
  assert.equal((await snapshot()).groupView.sessionExpired, true);
  await page.locator('h2').evaluate(node => node.hidden = true);
  assert.equal((await snapshot()).groupView.sessionExpired, undefined);
  const ref = (await snapshot()).controls.find(control => control.label === join).ref;
  await portal.page.locator('.group-info .name').first().evaluate(node => node.textContent = 'Новая группа');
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
