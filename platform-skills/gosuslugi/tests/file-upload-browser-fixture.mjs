import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const formUrl = 'https://www.gosuslugi.ru/600373/1/form';
const markup = `<!doctype html><meta charset="utf-8"><form>
<button id="choose" type="button">Выбрать файл</button>
<input id="hidden-file" type="file" hidden>
<label for="labelled-file">Добавить приложение</label>
<input id="labelled-file" type="file" hidden>
<button>Далее</button>
<button type="button">Отправить</button>
<output></output>
</form><script>
document.querySelector('#choose').onclick = () => document.querySelector('#hidden-file').click();
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  document.querySelector('output').value = 'unexpected submit';
};
document.querySelector('form').onchange = async event => {
  const [file] = event.target.files;
  document.querySelector('output').value = JSON.stringify({
    name: file.name,
    bytes: Array.from(new Uint8Array(await file.arrayBuffer()))
  });
};
</script>`;

export async function fileUploadBrowserSmoke(portal, root) {
  const filePath = path.join(root, 'Синтетическое вложение.bin');
  const bytes = [0, 43, 255, 17];
  await fs.writeFile(filePath, Buffer.from(bytes), { mode: 0o600 });
  const route = request => request.fulfill({ contentType: 'text/html; charset=utf-8', body: markup });
  await portal.page.route(formUrl, route);
  const ref = async label => {
    const state = await portal.snapshot(text => text);
    const control = state.controls.find(item => item.label === label);
    assert.ok(control, `missing upload fixture control: ${label}`);
    return control.ref;
  };
  const upload = (controlRef, file = filePath) => portal.action({ action: 'upload', ref: controlRef, filePath: file });
  try {
    await portal.page.goto(formUrl);
    await assert.rejects(upload(await ref('Далее')), /upload_control_required/);
    await assert.rejects(upload(await ref('Отправить')), /manual_confirmation_required/);
    await assert.rejects(upload(await ref('Выбрать файл'), root), /upload_file_invalid/);
    assert.equal(await portal.page.locator('output').textContent(), '');

    const chooseRef = await ref('Выбрать файл');
    assert.deepEqual(await upload(chooseRef), { fileAttached: true });
    await assert.rejects(upload(chooseRef), /fresh_snapshot_required/);
    await portal.page.waitForFunction(() => document.querySelector('output').value.startsWith('{'));
    assert.deepEqual(JSON.parse(await portal.page.locator('output').textContent()), { name: path.basename(filePath), bytes });
    assert.equal(portal.page.url(), formUrl);

    // A replacement input with the same id must get its own observation,
    // even when the visible label and every HTML attribute stay the same.
    const labelRef = await ref('Добавить приложение');
    await portal.page.locator('#labelled-file').evaluate(input => input.replaceWith(input.cloneNode()));
    await assert.rejects(upload(labelRef), /fresh_snapshot_required/);
    assert.deepEqual(await upload(await ref('Добавить приложение')), { fileAttached: true });
    assert.equal(await portal.page.locator('#labelled-file').evaluate(input => input.files.length), 1);
  } finally {
    await portal.page.unroute(formUrl, route);
    await fs.rm(filePath, { force: true });
  }
}
