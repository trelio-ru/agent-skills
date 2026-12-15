import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { verifyPrivate } from '../scripts/native.mjs';
import { validatedPagePacket } from '../scripts/trelio-gosuslugi.mjs';

const origin = 'https://lk.gosuslugi.ru';
// The portal concatenates title, date, status and sender without separators.
// Exercise both layouts, with fictional dates, numbers and file bytes only.
const notification = 'Документы подписаны ПодписаниеСегодня в 09:00Документы подписаныПортал Госуслуг Не прочитано';
const order = 'Документы подписаны № 123Сегодня в 09:00Документы подписаныПортал Госуслуг';
const bytes = Buffer.from([80, 75, 3, 4, 255, 0, 1]);
const card = `<!doctype html><meta charset="utf-8"><h1>Документы подписаны</h1>
  <a role="button" href="/file">Скачать всё</a>
  <button type="button" onclick="saveBlob()">Скачать все</button>
  <button type="button" onclick="saveBlob(true)">Скачать</button>
  <button type="button">Подписать</button>
  <form><button>Скачать всё</button></form>
  <a href="https://other.example/file" download>Скачать всё</a>
  <script>
    function saveBlob(empty) {
      const link = document.createElement('a');
      link.download = 'untrusted.zip';
      link.href = URL.createObjectURL(new Blob(empty ? [] : [new Uint8Array(${JSON.stringify([...bytes])})]));
      link.click();
    }
  </script>`;

export async function goskeyResultBrowserSmoke(portal, helper) {
  const page = portal.page;
  let fileRequests = 0;
  const fixture = async route => {
    const url = new URL(route.request().url());
    // Serve a normal navigation with an attachment response. A native
    // <a download href="/file"> may skip Playwright request interception.
    // The separate Blob case exercises the download attribute offline.
    if (url.pathname === '/file') {
      fileRequests++;
      return route.fulfill({ body: bytes, contentType: 'application/zip',
        headers: { 'Content-Disposition': 'attachment; filename=untrusted.zip' } });
    }
    if (url.pathname === '/orders/123') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: card });
    const list = `<!doctype html><meta charset="utf-8">
      <a id="order" href="/orders/123">${order}</a>
      <div role="button" onclick="location.href='/orders/123'">${notification}</div>
      <form><button>${order}</button></form>
      <a href="/orders/123">${order} Подписать</a>
      <a href="/orders/123">Документы подписаны № 123 Отправить Документы подписаныПортал Госуслуг</a>
      <a href="https://other.example/orders/123">${order}</a>
      <button type="button">Подписание</button>
      <a href="/orders/123">${"Статус ".repeat(25)}Подтвердить</a>
      <a href="/orders/123">Заказать</a>
      <a href="/orders/123">Оплатить заказ</a>
      <a href="/orders/123">Удалить</a>
      <a href="/orders/123">Подпишите документ</a>`;
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: list });
  };
  const snapshot = async () => (await portal.snapshot(value => value)).controls;
  const act = (action, ref, fields = {}) => portal.action(
    validatedPagePacket({ action, ref, ...fields }), value => value.replaceAll('synthetic-secret', '[redacted]'));
  const review = async ref => {
    const first = await act('click', ref);
    assert.equal(first.code, 'click_review_required');
    assert.equal(first.clicked, false);
    assert.equal(first.ref, ref);
    let part = first, text = first.text;
    while (part.nextOffset !== null) {
      part = await act('review', ref, { offset: part.nextOffset });
      text += part.text;
    }
    return text;
  };
  await page.route(origin + '/**', fixture);
  // Edge reported two Playwright targets after a successful download on
  // Windows. A target count alone cannot identify the sender. Observe every
  // download in the context, including one from a different tab, and count
  // popups from the card even if the portal guard closes them immediately.
  const downloadPages = [];
  const onDownload = file => downloadPages.push(file.page());
  let popups = 0;
  const onPopup = () => { popups++; };
  page.context().on('download', onDownload);
  page.on('popup', onPopup);
  try {
    for (const [list, index, button] of [['orders', 0, 0], ['notifications', 1, 1]]) {
      await portal.action({ action: 'navigate', url: origin + '/' + list });
      let controls = await snapshot();
      for (const control of controls.slice(2)) {
        const text = await review(control.ref);
        assert.ok(text.startsWith(control.label));
        assert.equal(page.url(), origin + '/' + list);
      }
      if (list === 'orders') {
        // Keeping the same text while replacing the target cannot reuse a ref.
        await review(controls[0].ref);
        await page.locator('#order').evaluate(node => node.href = '/orders/456');
        await assert.rejects(act('click', controls[0].ref, { decision: 'navigation' }), /fresh_snapshot_required/);
        await page.locator('#order').evaluate(node => node.href = '/orders/123');
        controls = await snapshot();
      }
      const selected = controls[index];
      const text = await review(selected.ref);
      assert.ok(text.startsWith(selected.label));
      assert.equal(page.url(), origin + '/' + list);
      await act('click', selected.ref, { decision: 'navigation' });
      await page.waitForURL(origin + '/orders/123');
      await assert.rejects(act('click', selected.ref), /fresh_snapshot_required/);
      const actions = await snapshot();
      await review(actions[3].ref);
      for (const action of actions.slice(3, 5))
        await assert.rejects(act('download', action.ref), /download_control_required/);
      await assert.rejects(act('download', actions[5].ref), /download_origin_rejected/);
      const { download } = await act('download', actions[button].ref);
      try {
        assert.deepEqual(Object.keys(download).sort(), ['filePath', 'sizeBytes']);
        assert.equal(download.sizeBytes, bytes.length);
        assert.equal(path.basename(download.filePath), 'document.bin');
        await verifyPrivate(download.filePath, helper);
        assert.deepEqual(await fs.readFile(download.filePath), bytes);
        await assert.rejects(act('download', actions[button].ref), /fresh_snapshot_required/);
      } finally {
        await fs.rm(download.filePath);
        await fs.rmdir(path.dirname(download.filePath));
      }
      assert.equal(downloadPages.length, 1, 'one download per card action');
      assert.ok(downloadPages.pop() === page, 'download belongs to the original portal tab');
      assert.equal(popups, 0, 'the card must not open another window');
      assert.ok(portal.page === page && !page.isClosed());
      assert.equal(page.url(), origin + '/orders/123');
      assert.equal(page.context().pages().filter(tab => /^https?:/.test(tab.url())).length, 1,
        'only the original card may remain open on the web');
    }
    assert.equal(fileRequests, 1);
    const empty = (await snapshot())[2];
    await assert.rejects(act('download', empty.ref), /download_empty/);
    await assert.rejects(act('download', empty.ref), /fresh_snapshot_required/);
    // A row is still navigation when another sender, a different timestamp
    // or a different completed status replaces the original caption.
    await page.goto(origin + '/orders');
    await page.evaluate(() => {
      document.body.innerHTML = '<a href="/orders/123">Заказы</a>' +
        '<a href="/orders/123">Заявление отправлено</a>' +
        '<a href="/orders/123">Документы подписаны</a>';
      for (const link of document.links) link.onclick = event => {
        event.preventDefault();
        document.title = link.textContent;
      };
    });
    for (const label of ['Заказы', 'Заявление отправлено', 'Документы подписаны']) {
      const { ref } = (await snapshot()).find(item => item.label === label);
      await review(ref);
      await act('click', ref, { decision: 'navigation' });
      assert.equal(await page.title(), label);
    }
    // This form has no Goskey route or status keywords. A real implicit
    // submit still needs a separate decision bound to the same review.
    await page.goto(origin + '/profile');
    await page.evaluate(() => {
      document.body.innerHTML = '<form><p>Адресат А</p><input value="input-private">' +
        '<textarea>textarea-private</textarea><div contenteditable>editor-private</div>' +
        '<button>' + 'Текст '.repeat(40) + 'Отправить в Госключ</button></form>' +
        '<p>synthetic-secret ' + 'д'.repeat(16500) + ' конец</p>';
      window.submits = 0;
      document.querySelector('form').onsubmit = event => { event.preventDefault(); window.submits++; };
    });
    const send = (await snapshot()).find(control => control.tag === 'button');
    assert.doesNotMatch(send.label, /Отправить/);
    const confirm = () => act('click', send.ref, { decision: 'user_confirmed' });
    await assert.rejects(confirm(), /click_review_required/);
    const screen = await review(send.ref);
    assert.match(screen.split('\n')[0], /Отправить в Госключ/);
    assert.ok(screen.includes('[redacted]') && screen.endsWith('конец'));
    assert.doesNotMatch(screen, /synthetic-secret|private/);
    await assert.rejects(act('click', send.ref, { decision: 'navigation' }), /user_confirmation_required/);
    await page.locator('form textarea').fill('changed-private');
    await assert.rejects(confirm(), /fresh_snapshot_required/);
    await page.locator('form textarea').fill('textarea-private');
    await page.locator('form p').evaluate(node => node.textContent = 'Адресат Б');
    await assert.rejects(confirm(), /fresh_snapshot_required/);
    assert.equal(await page.evaluate(() => window.submits), 0);
    const fresh = (await snapshot()).find(control => control.tag === 'button');
    assert.match(await review(fresh.ref), /Адресат Б/);
    await page.evaluate(() => document.body.append('Unrelated clock tick'));
    await act('click', fresh.ref, { decision: 'user_confirmed' });
    await assert.rejects(act('click', fresh.ref, { decision: 'user_confirmed' }), /fresh_snapshot_required/);
    assert.equal(await page.evaluate(() => window.submits), 1);
    // The agent may inspect even an unflagged card before its first click.
    // Its nested field must be absent from both the preview and review.
    await page.evaluate(() => {
      document.body.innerHTML = '<div role="button" onclick="document.title=\'opened\'">Подробнее' +
        '<textarea>private-draft</textarea><span hidden>hidden-private</span></div>';
    });
    const [card] = await snapshot();
    assert.equal(card.label, 'Подробнее');
    const preview = await act('review', card.ref);
    assert.doesNotMatch(preview.text, /private/);
    assert.equal(preview.clicked, false);
    await act('click', card.ref, { decision: 'navigation' });
    assert.equal(await page.title(), 'opened');

    // The POS footer launches an authorization flow that can itself file a
    // request. Its dedicated adapter must observe the whole operation.
    const pos = 'https://pos.gosuslugi.ru/form/';
    await page.route(pos, route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<button class="esia-auth-button" onclick="document.title=\'submitted\'">Войти через Госуслуги</button>' }));
    try {
      await page.goto(pos);
      const [entry] = await snapshot();
      await review(entry.ref);
      for (const decision of ['navigation', 'user_confirmed'])
        await assert.rejects(act('click', entry.ref, { decision }), /pos_submission_required/);
      assert.equal(await page.title(), '');
    } finally { await page.unroute(pos); }
  } finally {
    page.off('popup', onPopup);
    page.context().off('download', onDownload);
    await page.unroute(origin + '/**', fixture);
  }
}
