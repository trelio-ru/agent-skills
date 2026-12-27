# Полный Playwright context и защищённый вход ЕСИА

Это API существующего signed package Госуслуг, не отдельный навык браузера.
Клиент принимает обычный `Page` и возвращает те же `page`/`context`; сценарий
не ограничен каталогом команд `snapshot`/`page` и остаётся у вызывающего агента.

## Два живых процесса

1. Агент получает текущий навык Госуслуг и выполняет verified команду `client`.
   В ответе находятся `modulePath`, `options` с exact company/member и
   `configHome`, а также `controller` общего host >=3.24.0. Секретов,
   browser endpoint, transport bearer и OAuth URL в ответе нет.
2. Обычный Node.js Playwright-сценарий импортирует клиент по возвращённому пути,
   создаёт свой headed browser/context и открывает публичный сайт. Сценарий
   должен продолжать работать, пока отдельный auth-вызов находится в ожидании.
3. До штатного входа он создаёт `createEsiaAuthorization(page, options)`,
   затем сам выполняет наблюдённый login click. Создание помощника требует
   проверенное разрешение на вход и `confirm: true`. В Codex заголовок чата
   читает сам runtime; `requestTitle` остаётся необязательной короткой темой
   поручения и используется лишь когда точное чтение недоступно. ЕСИА может открыться
   в этой странице либо в новом popup с этой exact страницей как opener.
4. Сценарий выводит request отдельным событием `login.request.then(...)`: opaque session и
   request IDs, origin, expiresAt и готовый массив CLI arguments. Агент передаёт
   `arguments` тому же verified runtime, не запускает repository source и
   не подменяет identity. Во время этого вызова браузерный процесс остаётся живым.
5. `login.authenticated` возвращает `{ context, page, serviceResponse }`
   после точного callback/state и document commit внешнего ответа либо его
   наблюдённой HTTP redirect chain. Это возврат из ЕСИА, а не проверка кабинета.
   `serviceResponse` содержит только `httpStatus`/`httpOrigin`; HTTP-ошибка
   внешнего callback/сайта не является отказом ЕСИА. Агент отдельно разбирает
   её и проверяет результат нужного сайта. Если возврат ещё ведёт на официальный
   экран «Войти как», runtime один раз выбирает единственную карточку физлица
   и ждёт внешнего document commit. Fast SSO до чтения vault/OS key не требует
   новых credentials.

Callback берётся из реального запроса ЕСИА в exact странице или её новом direct
popup. Он может находиться на отдельном HTTPS broker origin; никакого каталога
внешних сайтов и callback-путей нет. Хост/path/fixed query и state этого callback
проверяются точно. Helper создаётся **до первого login click**, а не после
перехода на broker; утраченная transaction не восстанавливается задним числом.
Начальный OAuth запрос поддерживает GET query и HTML POST-форму
`application/x-www-form-urlencoded`, в том числе без параметров в URL.
Callback/state берутся из фактически наблюдённого запроса; дубликаты между
query/body отклоняются. Body/auth URL не выводятся в диагностику. Формат
ответа ЕСИА остаётся прежним: exact GET callback/state и document commit.
После verified external document return listeners сразу отключаются. Дальнейшие
outer OAuth/SSO, JS-переходы, токены, ошибки и закрытие popup принадлежат вызывающему
сценарию и не отзывают завершённый ответ ЕСИА. Доступ к credentials уже закрыт.

Используй обычный живой процесс Node.js для модуля клиента. В Codex VM
`node_repl` успешный `import()` ещё не доказывает работоспособность: вызов
клиента может завершиться `process is not defined`. Не подменяй globals и не
меняй проверенный package; запускай долгоживущий Node caller с управляющим
каналом, проверенным до входа. Авторизация и отдельный browser-шаг не должны
закрывать этот caller. В примере ниже cleanup выполняется отдельной командой
`finish` после окончания всего сценария.

Popup поддерживается тем же вызовом, без нового helper-а на второй странице.
Помощник заранее слушает context и связывает первый реальный OAuth request
с новым direct popup. Исходные форма и выбранные файлы остаются в первой
странице. Callback может штатно отправить `postMessage` и закрыть popup:
возврат требует exact callback/state, наблюдённого HTTP ответа и document commit
именно в связанном окне. Одни сообщение или закрытие окна не доказывают вход.
Сценарий проверяет кабинет/номер обращения на исходной странице самостоятельно.
Помощник не отправляет сообщения окну, не повторяет login click/submit и не
закрывает страницы. Ручной challenge показывается в том же связанном ESIA popup.

`modulePath` действует только для текущего проверенного immutable release.
Сохранённый bootstrap JSON не заменяет `get_agent_skill` при смене release,
context или новой сессии. Результат `client` можно передать сценарию через
owner-only локальный JSON вне Git/Workspace: он содержит только nonsecret
bindings и machine paths, не bearer и не данные входа.

## Подключение к подготовленной форме

Для ПОС начинай с точного публичного `/form/?opaId=...`, а не с главной `/`:
главная открывает отдельный рабочий вход и не авторизует виджет подачи.
Заполни и сверь форму, сохрани исходную Page и файлы. Стандартную галочку правил
ПОС ставит `createPosSubmission.start` при уже разрешённой конкретной подаче.
Дополнительные/неизвестные согласия остаются отдельным решением. Когда подача согласована,
агент сам создаёт helper на этой форме, нажимает нижнюю кнопку и кнопку входа
в modal, вызывает verified authorize и проверяет номер обращения.
Поддерживаемый ЕСИА-вход не передаётся человеку из-за совмещённой кнопки.

Если ранее в этом же caller был успешно проверен другой ЕСИА callback,
старый helper закончен: `await login.close()` отключает только его, сохраняя
Page/context, поля, файлы и принятую пользователем галочку. До ещё не нажатой
кнопки новой, отдельно разрешённой процедуры подключи новый helper к этой же
Page. Это новая transaction для следующего действия, а не повтор старого входа.
Не перезапускай caller, не пересоздавай форму и не проси повторную галочку.
Безусловный `if (login) throw helper_already_created` в самописном caller надо
исправить; это ограничение caller, а не SDK или обязательный ручной шаг.

Сначала оцени предыдущий бизнес-результат: `completed` означает проверенный
результат завершённой процедуры; `no_business_submission` — что предыдущая
transaction была только входом и не могла отправить заявление/платёж/подпись.
Неизвестный исход подачи, прежний failure, pending и начатое без helper окно
не разрешают этот переход. Ошибку callback/сайта нельзя обходить новым входом.
Разрешение на следующий вход/подачу берётся из разговора, не из названия
команды. Уже согласованную конкретную отправку не согласовывай повторно.

## Пример сценария

Управление новым caller выполняется общим `browser-controller`, без `readline`,
TTY и nonempty `write_stdin`. Импортируй `controller.moduleUrl` exact ответа
`client` и передай весь `controller` без изменений в `openBrowserController`.
Host хранит только временный owner-only transport record; callbacks, page,
формы, команды и результаты остаются в процессе caller. Это не sandbox для
произвольного кода и не дополнительное разрешение на действия сайта.

Все последующие команды передавай **тому же verified `runtimeExecution.localAction`**
в его `parameters.arguments` (с прежним `--local-account`, если он выбран):

- `browser-controller status SESSION_ID [--after-sequence N]` – готовность и
  события. До `nextSequence=sequence` читай следующие страницы с nextSequence;
  `eventOverflow=true` требует отдельного state/read-back, без повтора действий
- `browser-controller submit SESSION_ID REQUEST_UUID` – передать одну команду.
  В том же локальном вызове положи JSON-объект в `parameters.skillInput`.
  Сохраняй указанные session ID и request UUID. Пакет до 64 КиБ. Данные входа
  и URL авторизации используют защищённый маршрут.
- `browser-controller poll SESSION_ID REQUEST_UUID` – результат этой команды.
  `queued`/`running` требуют чтения; `completed` содержит result. При потере
  ответа сначала poll **того же UUID**, без нового submit/click. `outcome_unknown`,
  `unknown_request` и transport refusal не доказывают неотправку: установи
  фактический результат в живой Page. Тот же UUID не исполняется повторно;
  другой payload с ним даёт `request_conflict`
- `browser-controller close SESSION_ID` – cleanup только ресурсов caller;
  `closed` подтверждает завершение callback, `cleanup_unconfirmed` – явный пробел

Возвращай из handle только выбранные сведения до 8 КиБ; события до 4 КиБ.
Большой/несериализуемый результат даёт outcome_unknown после выполненного
действия, поэтому его нельзя повторять ради меньшего ответа.

Размер результата считай по полному `Buffer.byteLength(JSON.stringify(result),
'utf8')`, с запасом под envelope. Лимит символов не гарантирует 8 КиБ: кириллица
занимает несколько bytes. Ограничивай read-only snapshot до возврата из handler;
после outcome_unknown сначала выясни исход прежней команды, без replay действия.

Сохрани session ID и UUID операций в уже разрешённых рабочих заметках до ожидания.
Смена хода/cwd и polling не продлевают исходные 30 минут с `client`. Истечение
канала закрывает свои ресурсы через callback; native credential deadline действует
независимо. Это cooperative lifecycle caller, не watchdog против зависшего
произвольного JS. Не подключай этот канал к прежнему терминалу после его отказа
политики. Не повторяй неизвестную подачу и не сбрасывай verified callback.
Результат `client` без `controller` требует штатного обновления host/provider
до нового запуска; не изобретай поле, transport или путь в cache.

Адрес и селекторы ниже иллюстрируют порядок; реальный сценарий получает их
из публичной страницы нужного сайта. Playwright устанавливается штатными
средствами среды вызывающего агента, а не новым Agent Skill. Для пошаговой
работы используй приведённую очередь: `authorize` создаёт один helper и
заканчивается после первого click. Следующий `click_login` проходит наблюдённую
промежуточную кнопку в той же странице. Request появляется независимым событием,
после которого агент вызывает verified `authorize`. Не добавляй ожидание
request/authenticated в `handle`: оно заблокирует `state` и второй click.

```js
import fs from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// client.json — точный nonsecret ответ verified команды client.
const client = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const { createEsiaAuthorization, observeEsiaAuthorization, safeAuthorizationFailure } =
  await import(pathToFileURL(client.modulePath).href);
const { openBrowserController } = await import(client.controller.moduleUrl);
const browser = await chromium.launch({ channel: 'chrome', headless: false });
const context = await browser.newContext({ acceptDownloads: true });
const page = await context.newPage();
const origin = 'https://service.example.org';
await page.goto(origin);
const emit = value => { controller?.publish(value); return value; };
let login, observer, step, stopped = false, transitionFailed = false;
let controller;
const usedSteps = new Set();
function reportCallerFailure() {
  // A locator, download or command error is not an ESIA rejection. Keep the
  // helper's independent proof, and never publish raw Playwright exceptions:
  // their messages/stacks can contain private URLs, selectors and form data.
  emit({ phase: 'caller_action_failed',
    ...(observer ? { authorization: observer.snapshot(), step } : {}) });
}
async function handle(command) {
  if (stopped) return;
  if (command.action === 'state') return emit(observer ? { ...observer.snapshot(), step } : { phase: 'caller_ready' });
  if (command.action === 'finish') {
    stopped = true;
    // Attempt every owned resource even if an earlier close rejects. This
    // example created the browser; a caller attached to somebody else's
    // browser must close only its own helper/context, never that browser.
    let cleanupFailed = false;
    for (const close of [() => login?.close(), () => context.close(), () => browser.close()]) {
      try { await close(); } catch { cleanupFailed = true; }
    }
    const result = emit({ phase: cleanupFailed ? 'caller_cleanup_failed' : 'caller_closed' });
    setImmediate(() => { void controller.close(); });
    return result;
  }
  // Only inspected, authorized login controls on the public source page.
  // Do not use this command to inspect/click auth fields or accept consent.
  if (new URL(page.url()).origin !== origin) throw new Error('public_page_required');
  if (['authorize', 'authorize_next_step'].includes(command.action)) {
    if (transitionFailed) throw new Error('previous_authorization_unresolved');
    // A helper is single-transaction, not single-browser. A different authorized
    // procedure can attach to the same prepared Page after verified completion.
    // An unresolved submission/failure must never be converted into a retry.
    if (!/^[a-z][a-z0-9_-]{0,79}$/.test(command.step ?? '') || usedSteps.has(command.step)) {
      throw new Error('distinct_authorization_step_required');
    }
    if (login) {
      if (command.action !== 'authorize_next_step' || observer.snapshot().phase !== 'esia_callback_verified' ||
        !['completed', 'no_business_submission'].includes(command.previousOutcome)) {
        throw new Error('previous_authorization_unresolved');
      }
      transitionFailed = true;
      await login.close(); // Keeps this Page, its selected files and consent.
    } else if (command.action !== 'authorize') throw new Error('initial_authorization_required');
    transitionFailed = true; // A failed close/create cannot be retried by a new step ID.
    step = command.step;
    usedSteps.add(step); // Consume before click: an ambiguous click is not replayed.
    login = await createEsiaAuthorization(page, {
      ...client.options,
      configHome: client.configHome,
      origin,
      confirm: true, // Разрешение пользователя уже проверено агентом.
    });
    observer = observeEsiaAuthorization(login);
    transitionFailed = false;
    // Capture the generation: late cleanup of a completed helper must not
    // publish the new helper's state as the old transaction's result.
    const activeObserver = observer, activeStep = step;
    login.request.then(request => emit({ phase: 'esia_authorization_required', request, step: activeStep }),
      error => emit({ phase: 'authorization_failed', ...safeAuthorizationFailure(error), step: activeStep }));
    login.authenticated.then(() => emit({ ...activeObserver.snapshot(), step: activeStep }),
      error => emit({ phase: 'authorization_failed', ...safeAuthorizationFailure(error), step: activeStep }));
  } else if (command.action !== 'click_login' || !observer ||
    !['esia_request_pending', 'esia_request_not_observed'].includes(observer.snapshot().phase)) {
    throw new Error('login_step_not_available');
  }
  await page.locator(command.selector).click();
  emit({ ...observer.snapshot(), step }); // Не await request: modal ещё может требовать click.
}
controller = await openBrowserController(client.controller, {
  handle: async command => {
    try { return await handle(command); }
    catch { reportCallerFailure(); throw new Error('caller_action_failed'); }
  },
  onClose: async () => {
    const result = await handle({ action: 'finish' });
    if (result?.phase === 'caller_cleanup_failed') throw new Error('caller_cleanup_failed');
  },
});
emit({ phase: 'caller_ready' });
// After verified callback, add the site's business steps to handle() and check
// its actual result. The shared close command or original lease invokes onClose.
```

Первая команда входа, после проверки полномочий:
`{"action":"authorize","step":"application","selector":"наблюдённая кнопка"}`.
`click_login` продолжает эту же попытку и не принимает новый step. Только для
следующей отдельной процедуры после оценки прежнего результата используется
`{"action":"authorize_next_step","step":"next_application","previousOutcome":"completed","selector":"наблюдённая кнопка"}`.
Для ошибочно выбранного предварительного входа без бизнес-отправки допустим
`previousOutcome="no_business_submission"`; исправляется привязка к подготовленной
форме, а не повторяется старый вход. Оба step и outcome задаёт проверивший
контекст caller, не сайт. Эта команда не снимает native permission/credential gate.

На Windows выбирается установленный `msedge` либо Chrome; собственный
Playwright runner может иметь другой штатный способ создания headed context.
Не заменяй прежнюю живую вкладку новой ради входа и не закрывай браузер после
каждого промежуточного шага. Не открывай задачу в новом агенте ради этой схемы:
два локальных процесса можно координировать в текущем разговоре.

`observeEsiaAuthorization(login, { requestWaitMs: 15000 })` только наблюдает
promises, не делает browser/credential actions. `snapshot()` синхронный:
`esia_request_pending` → `esia_request_not_observed` при отсутствии request;
поздний request той же попытки переводит его в `esia_authorization_required`.
Диагностический бюджет допускает целые 1–60000 ms и не меняет native lease.
После 15 секунд проверь доступность command channel и текущий промежуточный
экран на публичном origin. Не снимай ЕСИА auth DOM/screenshot; распознанный
challenge разбирается по штатному безопасному `status`. Обычная modal-кнопка
сама по себе не означает CAPTCHA/SMS/consent и не требует передачи управления
человеку. Совмещённая с отправкой кнопка требует права на конкретную подачу.
`esia_callback_verified` содержит только optional `serviceResponse`, не Page/
Context; `authorization_failed` сохраняет точный безопасный error и HTTP
evidence. Verified callback проверяется ещё на сайте. Состояние копируется,
его изменение не меняет handoff. Terminal failure сохраняется; поздний cleanup
не отменяет verified callback. Observer не повторяет и не закрывает helper.

<a id="caller-coordinate-dialog"></a>

## Когда текстовый снимок не показывает кнопку

Если после клика по подписи экран остался прежним или в текстовом снимке
потерялась кнопка-иконка, посмотри на небольшой участок рабочей формы в той же
`Page`. Для уже разрешённого действия можно выбрать точку по свежему
изображению. Открытие окна подтверждай по появлению самого окна.

Этот пример открывает выбор адреса на условной форме. Передай проверенные
селекторы кабинета, области вокруг кнопки, закрываемых на снимке полей и
самого диалога. Бери их с текущего сайта. Покажи модели только этот участок с
замаскированными личными данными через разрешённое локальное чтение изображения.
Не снимай страницы входа и согласия. Если на участке нельзя надёжно закрыть
приватные данные, останови визуальный шаг.

```js
function createAddressPreview(page, { origin, ready, area, mask, dialog, scratch }) {
  let preview;
  const filePath = path.join(scratch, 'address-preview.png');

  async function workingUrl() {
    const url = page.url();
    if (new URL(url).origin !== origin || !await ready.isVisible() || page.url() !== url) {
      throw new Error('working_page_required');
    }
    return url;
  }

  async function capture() {
    const url = await workingUrl();
    const box = await area.boundingBox({ timeout: 2000 });
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    // Clip и mouse.click используют CSS-пиксели одного viewport, даже на Retina.
    // Ограничиваем crop видимой частью, чтобы Chromium не обрезал его сам.
    if (!box) throw new Error('address_area_unavailable');
    const x = Math.max(0, Math.ceil(box.x));
    const y = Math.max(0, Math.ceil(box.y));
    const width = Math.min(viewport.width, Math.floor(box.x + box.width)) - x;
    const height = Math.min(viewport.height, Math.floor(box.y + box.height)) - y;
    if (width <= 0 || height <= 0) throw new Error('address_area_unavailable');
    const clip = { x, y, width, height };
    const png = await page.screenshot({ clip, scale: 'css', mask, timeout: 3000 });
    if (await workingUrl() !== url) throw new Error('working_page_changed');
    return { url, clip, png };
  }

  async function sameImage(before, after) {
    if (before.equals(after)) return true;
    return page.evaluate(async images => {
      async function pixels(base64) {
        const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
      }
      const [oldPixels, newPixels] = await Promise.all(images.map(pixels));
      // При масштабе 2× Chromium может слегка менять оттенки на сглаженных краях.
      // Сравниваем каждый канал, поэтому видимое смещение или перекрытие
      // кнопки нельзя усреднить с остальной областью.
      return oldPixels.length === newPixels.length &&
        oldPixels.every((channel, index) => Math.abs(channel - newPixels[index]) <= 8);
    }, [before.toString('base64'), after.toString('base64')]);
  }

  return async function addressPreview(command) {
    if (command.action === 'address_dialog_state') {
      await workingUrl();
      return { state: await dialog.isVisible() ? 'dialog_opened' : 'dialog_not_visible' };
    }
    if (command.action === 'address_preview') {
      preview = undefined;
      await fs.rm(filePath, { force: true });
      const frame = await capture();
      await fs.writeFile(filePath, frame.png, { flag: 'wx', mode: 0o600 });
      preview = { ...frame, frameId: randomUUID() };
      return { frameId: preview.frameId, filePath, width: frame.clip.width, height: frame.clip.height };
    }

    if (command.action !== 'open_address_dialog') throw new Error('address_action_unsupported');
    const { frameId, x, y } = command;
    const frame = preview;
    if (!frame || frame.frameId !== frameId) return { state: 'fresh_preview_required' };
    preview = undefined; // Один снимок разрешает только одну попытку клика.
    if (!Number.isInteger(x) || !Number.isInteger(y) ||
        x < 0 || y < 0 || x >= frame.clip.width || y >= frame.clip.height) {
      return { state: 'point_outside_preview' };
    }
    if (await workingUrl() !== frame.url) return { state: 'fresh_preview_required' };
    if (await dialog.isVisible()) return { state: 'dialog_opened' };
    const current = await capture();
    // Та же геометрия может скрывать заменённую кнопку или появившееся перекрытие.
    if (current.url !== frame.url || JSON.stringify(current.clip) !== JSON.stringify(frame.clip) ||
        !await sameImage(frame.png, current.png) || await workingUrl() !== frame.url) {
      return { state: 'fresh_preview_required' };
    }

    await page.mouse.click(frame.clip.x + x, frame.clip.y + y);
    try { await dialog.waitFor({ state: 'visible', timeout: 2000 }); }
    catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      return { state: 'dialog_unconfirmed' };
    }
    if (await workingUrl() !== frame.url) return { state: 'dialog_unconfirmed' };
    return { state: 'dialog_opened' };
  };
}
```

Для кода выше нужны `fs` из `node:fs/promises`, `path` из `node:path` и
`randomUUID` из `node:crypto`. Создай `scratch` в отдельной временной папке
caller вне Git и Workspace, с доступом только владельца. На POSIX подходит
`fs.mkdtemp(path.join(os.tmpdir(), 'address-preview-'))` с `os` из `node:os`.
На Windows используй защищённую временную папку caller с DACL владельца.
Удали `scratch` в существующем `onClose` вместе с другими ресурсами caller.

После проверенного входа подключи к существующему `handle(command)` только
`address_preview`, `open_address_dialog` и `address_dialog_state`. Передай
помощнику ту же `page` и, например, `area: page.locator('#address-row')`,
`mask: [page.locator('#home-address')]`,
`dialog: page.getByRole('dialog', { name: 'Выбор адреса', exact: true })`.
Здесь `ready` – локатор видимого признака готовности рабочего кабинета.
Агент вызывает `address_preview` через обычный `submit/poll`, открывает
возвращённый локальный PNG и передаёт
`{ "action": "open_address_dialog", "frameId": "ID_снимка", "x": 235, "y": 21 }`
с точкой в исходных пикселях PNG. `poll` возвращает путь и размер вместо
байтов изображения, чтобы PNG не занимал лимит JSON контроллера.

При `fresh_preview_required` получи новый снимок до клика. При
`dialog_unconfirmed` или `outcome_unknown` сначала прочитай состояние окна
через `address_dialog_state`. Не повторяй клик с новыми координатами, пока
исход прежнего действия не установлен. Для новой вкладки отдельно наблюдай
Playwright `popup` до клика и проверяй ожидаемый экран в открывшейся странице.

## Скачивание в caller-owned context

Селектор выбирается по свежей странице: HTML-тег `a` с `role="button"`
совпадает с ролью `button`, а не `link`. Для «Скачать всё» сначала проверь
фактическую роль либо уникальный точный текстовый locator и его доступность.
Не закрепляй selector по одному внешнему виду и не увеличивай timeout вместо
проверки элемента.

Для загрузки в текущей Page можно использовать такой helper. Он получает уже
проверенный locator и явный путь задачи; загрузка завершается только после
успешного `saveAs`, а не по одному событию `download`.

```js
async function saveCurrentPageDownload(page, trigger, filePath) {
  // Attach rejection handlers to BOTH operations before the click starts.
  // A missing locator may still be waiting when the download times out.
  // Wait for both to settle so the command queue cannot race a late click.
  const [downloaded, clicked] = await Promise.allSettled([
    page.waitForEvent('download', { timeout: 20000 }),
    Promise.resolve().then(() => trigger.click({ timeout: 20000 })),
  ]);
  if (clicked.status === 'rejected') throw clicked.reason;
  if (downloaded.status === 'rejected') throw downloaded.reason;
  await downloaded.value.saveAs(filePath);
}
```

Не создавай `waitForEvent('download')` с отложенным `await` без немедленного
обработчика отказа: timeout может завершить Node caller, пока click ещё ждёт.
Если сайт открывает новую страницу, до клика подпишись на `context.on('page')`
и `page.on('download')` существующих и новых страниц. У каждого запущенного
`saveAs` сразу должны быть success/error handlers; перед `finish` дождись всех
сохранений. Пример выше рассчитан только на текущую Page и один download.

Ошибка click/download/save не отменяет verified callback, не доказывает отказ
ЕСИА и не разрешает новый вход, повтор заявки или подписи. Сохраняй её как
`caller_action_failed` отдельно от `observer.snapshot()`, не пропускай через
`safeAuthorizationFailure`. Проверь текущий бизнес-результат в той же сессии.
После окончания либо невосстановимого сбоя выполни `finish`; cleanup закрывает
только ресурсы этого caller. Наличие ZIP/PDF/SIG ещё не доказывает валидность
подписи: проверка комплекта следует [сценарию Госключа](goskey-signing.md).

## Границы и ошибки

`authorization.status` относится к exact origin/browserSessionId/requestId:
`pending`/`user_required` не доказывают вход, `callback_verified` требует ещё
проверки кабинета, `failed` сохраняет неуспех. `portalReady` и ready отдельной
Госуслуги-сессии не заменяют этот результат. После `authorization_failed`
resume не возвращается к собственному порталу и не сбрасывает ошибку.
В долгоживущем caller сохраняй исход `authenticated` как отдельный settled result
с `safeAuthorizationFailure(error)`, а не только boolean/`auth_not_completed`.
Не выводи произвольные exception properties. После terminal failure новый helper
возможен только после разбора причины и нового основания для попытки.
Для обычного OAuth callback коды `service_callback_rejected_target|method|fragment|state|query`
называют точный нарушенный invariant, не раскрывая URL, параметры либо значения
сравнения. Ни один из них не разрешает ослабить привязку или считать вход пройденным.
После принятого callback внешняя HTTP redirect chain может содержать собственные
параметры/токены сайта и перейти на другой HTTPS origin. Привязка строится по
exact Request objects, а не по списку token names, похожему URL или бренду сайта.
Новая несвязанная навигация до document return не создаёт proof. Исходный callback
по-прежнему требует exact path/fixed query/state и не допускает replay, fragment,
дубликаты code/state либо token payload вместо ответа ЕСИА.

При `account_temporarily_blocked` пароль, TOTP и смена метода входа остановлены.
Ограничение может касаться внешнего ЕСИА-входа при работающем портале Госуслуг.
Агент явно сообщает пользователю ссылку на самостоятельную
[проверку для разблокировки доступа](https://www.gosuslugi.ru/679557/1/form)
и просит сообщить о снятии ограничения. Runtime возвращает фиксированную
подсказку `accountRecovery` и после закрытия попытки, в том числе по старому
receipt без lease/control после обновления runtime. Она не разрешает агенту
пройти биометрию, принять согласие либо начать ещё один вход ради проверки.
Причина/известный deadline сохраняются в encrypted vault; новый request не
обнуляет запрет. После прямого сообщения оператора о разблокировке используй
`resume --session AUTH_SESSION_ID --account-recovered --confirm` для живой
попытки. При истёкшей lease/caller нужна одна новая штатная transaction в том
же сохранённом caller context, если он ещё доступен, и `--account-recovered`
у verified authorize. Одни чистая login form, истечение caller lease, transport
failure или готовность собственного портала не означают снятия блокировки.
Не нажимай биометрию, не сбрасывай vault и не повторяй ввод за пользователя.
`credentials_rejected` останавливает текущую попытку. Если пользователь
поручил войти заново, новый запуск с системной разблокировкой снимает
прежнюю отметку. Подключение к живой сессии и `resume` её сохраняют.
Восстановление аккаунта не меняет пароль/TOTP.

- Runtime хранит пароль и optional TOTP seed в прежнем encrypted vault с
  OS-protected key. Seed/key не передаются клиенту; login/password/текущий код
  проходят через его private RAM для ввода только в bound ESIA document.
- Произвольный caller-код обладает полным browser context и технически может
  наблюдать cookies, auth fields и сеть. Прежняя изоляция от этого кода не
  заявляется. Auth DOM/скриншоты, cookies, password/OTP и сетевые тела нельзя
  помещать в stdout, prompt, логи, Workspace или Git.
- Клиент не сохраняет и не переносит browser profile. Используй отдельный
  непостоянный context, не plaintext persistent profile/storageState export.
  Скачанные по поручению документы принадлежат сценарию и сохраняются по
  правилам задачи; helper не обещает шифрование произвольных файлов.
- Native deadline до 30 минут ограничивает доступ Госуслуг к данным входа.
  Перед каждым секретным символом/action выполняется private native permit.
  `login.close()` отключает только auth-помощник; браузер и черновик сохраняются.
  Их закрывает создавший сценарий в `finally`; lifecycle собственного браузера
  обычного `start` остаётся прежним, с independent native cleanup.
- Стандартное согласие ЕСИА на просмотр данных профиля этим сайтом входит в уже
  разрешённый вход: runtime выдаёт его сам без повторного вопроса или ручного клика.
  При CAPTCHA, SMS/push, неподдерживаемом consent или неожиданной роли пользователь продолжает
  в той же вкладке. `status`/`resume` работают с **auth session ID**, который
  вернул `authorize`, а не с browser session ID из `login.request`.
  При непонятном выборе роли агент сначала сам выполняет свежий `review-role`
  этой auth-сессии: только категория и число карточек, без auth DOM/имён/полей.
  `personal_available` продолжает default вход через `resume`,
  `choice_dispatched` ждёт callback без повтора. `missing_card` требует
  ограниченного ожидания/осмотра, а не ручного выбора отсутствующей карточки.
  `roles`/`choose-role` принадлежат браузеру `start`; ошибка
  `external_browser_owned_by_caller` не доказывает обязательный ручной шаг.
- При `credentials_required` используй отдельный штатный setup Госуслуг только
  по соответствующему запросу; не собирай пароль через сценарий/чат. Повреждённый
  vault и transport failure не разрешают повторную настройку.
- Helper поддерживает same-page и новый direct-popup OAuth code flow с exact
  HTTPS callback/state из наблюдённого запроса, включая отдельный broker origin.
  Дальнейший protocol внешнего сайта не реализуется внутри Госуслуг. Уже открытое
  до helper-а окно, `noopener`, вложенный/второй popup или form-post ESIA callback
  не принимаются автоматически; причина требует отдельного разбора.
- `service_http_error` содержит `httpStatus` (400–599) и `httpOrigin` из ошибки
  документа ЕСИА/официального role chooser. Path/query/code/state, headers, тело
  и auth DOM остаются приватными. HTTP-ответ внешнего документа после verified
  ESIA callback возвращается отдельно через `serviceResponse`, включая ошибки;
  он не разрешает повторный вход или повтор внешней подачи.
- `.request` и `.authenticated` отклоняются при cancellation/expiry/ошибке;
  обрабатывай их через `try/finally`. Runtime не повторяет credential submit
  после неизвестного результата. Crash клиента может оставить просроченную
  owner-only capability; она не содержит provider secrets и не принимается
  новым authorizer. Её нельзя использовать для восстановления старого входа.

Полные guarantees и release gates: [secure-runtime.md](secure-runtime.md).
