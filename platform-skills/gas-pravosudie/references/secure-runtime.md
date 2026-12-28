# Защищённый browser runtime ГАС «Правосудие»

## Параллельные чаты

Каждый чат открывает собственный браузер без ожидания другого чата.
Общий рантайм сверяет версию зашифрованного состояния при сохранении.
Неизменённое состояние не занимает новую версию. При конфликте новая
сессия читает опубликованный снимок, а отдельная копия остаётся локальной.

Live supervisor/control/lease/status принадлежат observed runtime session через
общий host API; account vault/key/AAD и native unlock сохраняются.
[Общий контракт](../../../docs/agent-skill-connections.md#parallel-skill-sessions)
задаёт owner roots, base CAS, encrypted conflict candidates и shared-state
transaction. Новый start переиспользует только сессию текущего чата. Stop,
status и продолжения не выбирают чужой worker. Configure/forget/первичная
настройка требуют отсутствия других живых leases; они не закрывают их сами.
Поздний save не затирает новый вход. Native permit и deadline каждого worker
сохраняются; credential/ЕСИА flow по-прежнему принадлежит отдельному навыку.

`court_login_entry_unavailable` означает, что после проверки официального
документа runtime не нашёл единственную видимую ссылку `a[title="Вход"]` либо
штатное меню, которое должно её показать. Код сам по себе не доказывает
занятость сессии или потерю входа: так может выглядеть уже открытый кабинет,
публичная страница без точки входа либо изменившийся интерфейс портала.
Проверять нужно status собственной exact сессии и выбранную страницу входа.
Чужой resume/stop, повтор входа или перезапуск не являются диагностикой этого кода.

## Граница и lifecycle

Release 4.1.1 объявляет host `browserSession` v1 класса `protected-snapshot`,
30-минутный absolute lease и `manualAssist=false`. Runtime рассчитан только на
macOS/Windows и всегда запускает headed Chrome/Edge. Chromium, worker и control
plane принадлежат native guardian; он использует continuous clock и закрывает
свою process group/Windows Job при expiry, crash, потере worker или зависании.
Повторная команда и сон компьютера не продлевают исходный срок.

Окно и первая вкладка создаются через exact CDP target с `background=true` и
`focus=false`. Восстановление origin storage использует отдельную owned
background-tab без сетевого запроса. `status`, `snapshot`, `page`, `script` и
сохранение состояния не активируют и не сворачивают окно. Единственные штатные
пути активации – explicit `show`, `page.bringToFront()` доверенного сценария и
helper Госуслуг при реальном ручном auth challenge.

## Хранилище

Browser context всегда ephemeral. Durable state – только cookies и origin
storage официальных `sudrf.ru`, сериализованные pinned Playwright codec и
зашифрованные AES-256-GCM. AAD включает immutable skill/company/member identity.
На macOS 32-byte key хранится в login Keychain с отключённым UI для операций
runtime; на Windows key зашифрован DPAPI CurrentUser и exact owner-only DACL.
Plaintext profile/storageState fallback, перенос из другого навыка и миграция
ЕСИА cookies запрещены.

ГАС классифицирован как нефинансовый runtime: Keychain/DPAPI защищают ключ от
другой OS identity, но каждый `start` не вызывает LocalAuthentication, Touch ID
или CredUI. Locked/unavailable Keychain fail-closed возвращает bounded код. Не
разблокировать, не сбрасывать и не пересоздавать существующий системный store
автоматически. Госуслуги остаются отдельным sensitive runtime и сами применяют
Touch ID/пароль ОС при доступе к сохранённым ЕСИА credentials.

В macOS связка проверяет подпись исполняемого файла даже при доступном
хранилище. При одновременном первом запуске сохраняется первая готовая
программа Fippo. Только при `errSecAuthFailed` во время чтения ключа
навык может один раз прочитать ту же запись через исходную программу
Trelio из закрытого каталога версии 4.1.18 для этой архитектуры.
Если файла нет, сохраняется исходный отказ. Навык не пересобирает его,
не меняет права записи и не повторяет создание или удаление ключа.
Общая проверка `doctor` не читает ключ и не подтверждает доступ к записи.

На Windows создание приватного compiler cache запускает только проверенный
package script `private-directory.ps1` с process-only `-ExecutionPolicy Bypass`.
Он принимает один путь каталога, без credentials. Постоянная политика пользователя
или машины не меняется; Group Policy сохраняет приоритет. Native owner/DACL
проверки остаются обязательными до использования helper-а.

## Сеть и авторизация

В обычной фазе browser policy принимает только официальные HTTPS `sudrf.ru` и
поддомены. Во время exact helper transaction дополнительно разрешаются
официальные HTTPS `gosuslugi.ru` и фиксированные static-only ресурсы `gu-st.ru`.
`gu-st.ru` не становится navigation/auth origin и не сохраняется в vault.

`prepare-sign-in` до клика проверяет одну известную форму: один видимый
`#iAgree`, одна ссылка `/info/useragreement` с названием пользовательского
соглашения, одна штатная кнопка «Войти» и отсутствие другого видимого checkbox.
Только этот exact checkbox отмечается автоматически. Любое расхождение даёт
`court_consent_changed` до запуска ЕСИА.

Фоновое окно может получить компактную ширину, при которой live-сайт прячет
точную ссылку «Вход» в штатное свёрнутое меню. Runtime раскрывает только один
видимый `button.navbar-toggle` с подписью «Показать меню», повторно проверяет
единственную ссылку `a[title="Вход"]` и лишь затем нажимает её. Раскрытие меню и
клик не активируют вкладку и не заменяются прямой отправкой скрытой формы.

Helper импортируется только из exact `modulePath`, возвращённого текущей
verified командой `client` Госуслуг. Он создаётся до login click и связывает
реальный OAuth request/callback с исходными page/context. GAS runtime получает
только opaque request IDs/arguments; пароль, TOTP seed, текущий код и ESIA state
не сохраняются в GAS vault. Новый helper не восстанавливает уже начатую
transaction и login click после неизвестного результата не повторяется.

Кнопка «Войти» отправляет document POST ГАС перед переходом к ЕСИА. Рантайм
нажимает её один раз через Playwright с `noWaitAfter`, затем ждёт точный
запрос от уже запущенного helper. Ожидание навигации внутри клика могло
завершиться тайм-аутом после POST и преждевременно закрыть helper. Для
проверенного локального вызова `prepare-sign-in` действует прежний тайм-аут CLI
вместо дополнительного тайм-аута простоя сокета. Отмена вызова и исходная
native lease по-прежнему завершают операцию. Коды `court_login_page_*` и
`court_login_click_*` обозначают этап ГАС. Сообщения Playwright с URL и DOM
не возвращаются.

Descriptor принимает exact `options` с `company` и `member`, а для выбранного
локального аккаунта – также `accountId` в формате UUID. ГАС передаёт привязку
аккаунта helper-у без удаления или подмены; descriptor без `accountId` сохраняет
legacy company/member flow. Верхний optional `controller` текущего Госуслуги
client принимается только в закрытом формате host API v1: `apiVersion`, UUID
`sessionId`, абсолютный `ownerFile`, положительный целочисленный `deadlineAt`
и локальный `file:` `moduleUrl` без host/query/fragment. Это пассивные metadata
для отдельного Playwright caller: ГАС не читает owner file, не импортирует этот
модуль, не запускает controller и не передаёт его helper-у. Его срок не заменяет
собственную исходную lease ГАС. Прежний descriptor без `controller` поддерживается.
Неизвестные поля и неверные controller/account bindings дают
`gosuslugi_client_invalid` до обращения к странице, согласия и запуска ЕСИА.

Если обычный runtime Госуслуг уже находится в `ready`, exact `authorize`
передаёт transaction его существующему защищённому worker. Повторная системная
разблокировка и отдельный auth-only lease не нужны; текущая страница Госуслуг
остаётся открытой, а после callback worker снова возвращается в `ready`.
Профильный навык ГАС выбирает этот маршрут сам: пользователю не нужно отдельно
напоминать агенту про вход через Госуслуги или подтверждать обычный login ещё раз.

Ожидающий helper сохраняет `authorization_required`/`authorization_pending` и
запрещает вторую попытку. Ошибка helper-а, несовпавший context/page или неверный
возврат завершают попытку: helper закрывается, worker фиксирует
`authorization_failed`, исходный безопасный код и отдельный следующий шаг.
Ошибка не закрывает caller browser и не повторяет click/authorize. CLI сохраняет
этот код и фиксированные recovery metadata без raw message, auth URL или DOM.

В `authorization_failed` обычные `snapshot`, `page` и `script` остаются закрыты,
чтобы оставшаяся страница ЕСИА не стала рабочей поверхностью ГАС. Только отдельный
разрешённый `prepare-sign-in --confirm` возвращает ту же открытую страницу в
том же context на фиксированный `https://ej.sudrf.ru/`, заново проверяет форму
соглашения и создаёт helper до нового click. Ни helper, ни вкладка не
восстанавливаются автоматически после неизвестного исхода. Recovery проверяет
native permit и исходную страницу; context, foreground state и deadline не
меняются. Проверенный callback переводит worker в `ready` до сохранения
encrypted snapshot: ошибка storage после него не превращается в повтор входа.

## Полный Playwright context

`script` получает настоящие `context`/`page` и потому технически способен читать
DOM, сеть и cookies. Это доверенный agent code, а не sandbox; границы поручения
и необратимых действий остаются поведенческими. Source компилируется до выдачи
context, ограничен 128 KiB, результат – 48 KiB, console – 8 KiB. Код и входные
JSON передаются owner-only файлами вне Git/Workspace. Auth artifacts нельзя
возвращать даже если Playwright может их прочитать. Отмена активного caller
закрывает всю сессию, чтобы сценарий не продолжил внешнюю mutation невидимо.

## Обязательные проверки релиза

- deterministic runtime package и точное совпадение skill/runtime versions;
- AEAD roundtrip/tamper/identity binding и запрет чужих origins в snapshot;
- parse/authority contract: нет headless, secret argv, TTL/extend и скрытого
  согласия; `prepare-sign-in --confirm` принимает только private verified client;
- standard agreement auto-check и fail-closed при дополнительном checkbox;
- background target создаётся до навигации без foreground restore;
- реальный Keychain/DPAPI, owner ACL и native process cleanup на macOS/Windows;
- делегированный ЕСИА helper не переносит state в GAS vault и сохраняет exact
  caller page/context после callback;
- terminal helper error/cancel, context/page mismatch и неверный return очищают
  helper и фиксируют неудачную фазу; pending не очищается, отдельный retry
  сохраняет страницу/context/deadline без автоматического login или foreground;
- local HTTP/CLI error сохраняет только безопасный код и проверенные recovery
  metadata; ошибка snapshot после callback оставляет worker в `ready`;
- status/stop завершённого guardian не обращается к stale control port.
- основной `SKILL.md` сохраняет проверку любого судебного комплекта до подписи
  и подачи: применимые требования, точные подтверждающие страницы и их наличие
  в окончательных PDF и загруженных приложениях, затем отдельные документы,
  русские названия транслитом, проверенное
  количество листов, соответствие PDF/подписей и видимых названий в форме;
  сценарии — `../tests/document-preparation-scenarios.md`.

Проверка процессуальной комплектности находится в обязательном разделе
[подготовки](../scripts/instruction-guides/part-03.md#проверка-процессуальной-комплектности).
Это поведенческий контракт агента: runtime не определяет юридическую
достаточность подтверждений и не вводит новый автоматический запрет отправки.
Instruction/package regressions проверяют доставку правила и сохранение границ;
сценарии отдельно проверяют пропущенную страницу регистрации, скан без OCR,
расхождение адресов и неприменимость требования к конкретному обращению.

## Проверка движения иска

Канонический порядок проверки статуса находится в обязательной
[инструкции](../scripts/instruction-guides/part-02.md#проверка-статуса).
Синтетические [forward-сценарии](../tests/status-check-scenarios.md) проверяют
полноту источников, сопоставление найденного материала, различение номеров и
границы частичного результата, выбор официального канала запроса и отличие
доставки письма от регистрации обращения без входа, реальных данных и внешних изменений.
Эта правка меняет инструкции агента, а не вводит автоматический browser-checklist
или технический запрет ответа; зелёный package gate не доказывает поведение
модели на живом сайте.

## Безопасная диагностика HTTP-ошибок

`service_http_error` сохраняет `httpStatus` (целое 400–599) и `httpOrigin`
(только canonical HTTPS origin) наблюдённого main-frame ответа. Путь, query,
OAuth code/state, headers, сетевое тело и auth DOM не входят в ошибку. Metadata
проверяется заново на каждом private HTTP/CLI и межпроцессном переходе. Первый
ответ с ошибкой не заменяется последующим шумом; asset/XHR, subframe и чужая
вкладка не доказывают отказ текущего документа. Успешный callback и readiness
при такой ошибке не объявляются.

503 означает недоступность сервиса на указанном origin, а не отказ credentials.
Причина технических работ этим кодом не доказана. Ошибка не разрешает reset
хранилища, повтор setup, автоматический новый вход или повтор отправки.

ГАС также проверяет собственный документ до соглашения и login click, после
перехода в форму и callback. Начальная ошибка сохраняется в failed/closed
status; делегированная – в authorization_failed. HTTP evidence относится
к exact Page и текущей навигации и не снимает запрет на чтение auth DOM.

До начала ЕСИА стандартная публичная форма `https://ej.sudrf.ru` может иметь
HTTP 401. Только initial/recovery navigation и подготовка входа допускают этот
ответ после полной проверки единственного известного checkbox, exact подписи
согласия, ссылки пользовательского соглашения и единственной кнопки «Войти».
Это та же проверка, которая повторяется перед согласием и созданием helper-а;
не отдельный упрощённый признак страницы. При смене Page/URL или начале
авторизации во время проверки исключение не применяется. Изменённая форма,
другой origin/status, обычный рабочий документ и callback сохраняют HTTP-ошибку.
Исключение позволяет начать вход, но не доказывает готовность кабинета.

HTTP-ошибка рабочего документа блокирует его snapshot, полный script и действия
с controls, но не explicit `page --navigate` на проверенный read-only `sudrf.ru`
URL. Такой переход не требует DOM snapshot неработающей страницы. Он сохраняет
exact page/context, lease, auth-origin/password/OTP/active-helper guards и после
goto заново проверяет HTTP/status и auth boundary назначения. Writable navigation
сохраняет обычные snapshot/confirm gates. Ошибка не вызывает автоматический
переход, новый вход, повтор подачи или focus. После успешного перехода ordinary
script/snapshot снова доступен. 404 не доказывает удаления дела или отсутствия акта.


## Наблюдение завершения ввода

`wait --session ID --after-phase PHASE --timeout-seconds N` (N=1..30, default 30)
читает только штатный status exact сессии. Возвращает смену phase, terminal receipt
либо bounded pending с continuation.arguments. Исходная lease, account/company
binding и authenticated control path сохраняются. Timeout не означает отказ.
После cleanup бывшая live phase считается closed. Для ЕСИА caller выполняет
штатный resume той же ГАС сессии по verified результату helper-а, без повторного
согласования обычного входа.
Ожидание не вызывает resume, не продлевает lease, не открывает окно и не читает
credential fields. Отдельные human decisions и запрет replay сохраняются.
Regression: submit без chat input, pending, новый challenge, ошибка/expiry,
exact session и доставка wait module в signed package.
