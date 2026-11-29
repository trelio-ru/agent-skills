# VK Ads API и сценарии

Runtime 1.7.4, host >=3.36.10, macOS/Windows. Фиксированный origin
`https://ads.vk.com`, redirect:error, v2 REST. Старый социальный VK API не
используется. Иерархия: UI кампания = ad_plan, группа = ad_group (либо campaign
в режиме совместимости), объявление = banner. Режим задаёт человек при
подключении; все операции текущего аккаунта используют одну выбранную структуру.

<a id="fallback-vk"></a>

## Fallback через навык ВКонтакте

Единственный допустимый fallback для действия, недоступного через рекламный
API runtime, – отдельный навык «ВКонтакте» (`vk`). Это переход к другому
подписанному навыку, а не разрешение агенту открыть сайт напрямую.
Используй действующий `integrationRouting`; вне него сначала объясни конкретную
границу `vk-ads` и получи явный выбор пользователя перейти к `vk`.
Загрузи текущие `instructions,execution` навыка `vk` через `get_agent_skill`
в той же компании/проекте. Работай только через возвращённую
`runtimeExecution.localAction` и разрешённые этим навыком команды.

Прямой доступ агента к VK/ads.vk.com через браузер запрещён даже для чтения
и диагностики: Browser/Computer Use, личный Chrome, Playwright/CDP, DOM,
selectors/evaluate, cookies, прямой HTTP или другой connector не заменяют `vk`.
У `vk` самостоятельные assignment, account, binding, вход, session и policy;
credentials/token/cookies из `vk-ads` не переносятся. Доступность конкретной
страницы и действия устанавливается по scope и живому интерфейсу `vk`,
а не по наличию исходников или общему VK ID. Если навык отсутствует,
недоступен либо не поддерживает действие, сообщи blocker без прямого браузера.

Timeout, временная ошибка API/каталога и неизвестный результат записи не
разрешают fallback. Сначала установи фактический результат прежней операции;
не повторяй её через `vk`, даже с новым operation ID. Чтение UI не погашает
receipt/fence `vk-ads`. Переход не расширяет поручение: создание на паузе,
запуск, бюджеты и остальные изменения сохраняют отдельное основание и
проверку результата. Локальная защищённая форма `configure` остаётся штатным
вводом runtime и не является доступом агента к сайту VK.

## Источники и границы подтверждения

Схемы сопоставлены с исходниками
[BugzBunnyViber](https://github.com/BugzBunnyViber/vk-ads-skill),
[askads](https://github.com/askads/mcp-vk-ads),
[ai-hub-open](https://github.com/ai-hub-open/vk-ads-manager) и
[снимком документации](https://github.com/metapeka/vk-ads-api-docs).
Сторонний код в runtime не скопирован, зависимости/MCP servers не установлены.
Снимок документации – secondary источник, не гарантия текущего API.
Официальный источник: [VK Ads API](https://ads.vk.com/doc/api).

Создание баннеров отдельным POST и методы обновления расходятся в community
реализациях. Этот runtime использует описанные в снимке nested banners и POST
обновления; не пробует альтернативную запись после ошибки. Синтетические
регрессии подтверждают логику runtime, но не доступность этих методов в
реальном кабинете. Перед platform publication обязателен live smoke с
тестовым кабинетом: чтение → approved создание paused дерева → read-back →
approved обновление → read-back → approved очистка. Production keys/данные
не входят в tests/source/package. Запуск с расходом не нужен для smoke.

## Команды

Аргументы ниже добавляются в подписанную localAction, не shell command.

| Команда | Результат |
| --- | --- |
| `doctor` | configured/ready и точная структура групп |
| `auth-recovery-plan` / `auth-recovery-apply` | отдельное решение на отзыв всех grants пользователя и одну новую пару; обязательный [контракт](auth-recovery.md) |
| `auth-recovery-status` / `auth-recovery-check` | receipt без сети либо GET-only проверка уже сохранённой пары |
| `configure` | одна локальная форма, safe operation/status continuation |
| `setup-status --operation UUID --wait-ms 30000` | read-only наблюдение текущего setup |
| `list --entity plans --limit 1000 --status blocked` | максимум 5000, страницы 200, `count/truncated` |
| `list --entity groups --parent 123` | группы одной кампании |
| `list --entity banners --parent 456` | объявления одной группы |
| `get --entity plans --id 123 --fields id,name,status,budget_limit_day` | выбранные поля exact объекта |
| `catalog --name packages` | первая страница штатного размера API; не полный каталог |
| `catalog --name patterns` | форматы объявлений |
| `catalog --name fields` | роли/ограничения полей |
| `catalog --name regions` / `interests` | справочники targeting |
| `stats --entity plans --ids 123 --from 2026-01-01 --to 2026-01-31` | daily base, до 200 ID, период до 365 дней |
| `faststat --entity groups --ids 456` | GET поминутных shows/clicks за последние 60 минут, до 20 exact ID; обязательны ограничения из diagnostics.md |
| `audiences --id 123` / `audiences --limit 500` | состав источников и условия сегмента либо bounded список, без персональных идентификаторов |
| `sources --type counters|users-lists|search-phrases --id 123` | метаданные exact источника; без id – bounded список |
| `vk-groups --query example_group` | поиск в рекламном справочнике, exact shortname/публичный ID отдельно от похожих результатов |
| `sources --type vk-groups --id 123` | внутренний ID источника, публичный object_id и состояние загрузки подписчиков |
| `counter-goals --id 123` | цели exact Top@Mail.ru counter_id, не внутреннего ID источника |
| `placements --group 123` | автоматическая карта выбранных pads по exact пакету и дереву площадок |
| `optimization --group 123` | группа/родитель/пакет, проверка явной Top goal привязки, без предположения о наследовании |
| `plan` с объектом в `parameters.skillInput` | exact scoped hash; срок 30 минут |
| `apply --plan UUID --hash HASH --operation stable-operation-id` | один dispatch, persisted receipt, read-back |
| `receipt --operation stable-operation-id` | сохранённый результат без новой записи/API |
| `reconcile --operation stable-operation-id` | только чтение для неизвестной записи/непроверенного результата |
| `accept-unknown --operation … --confirm keep-result-without-replay` | отдельное человеческое принятие unverified; сохраняет историю |
| `recover-lock --confirm recover-dead-process` | проверка мёртвого PID, cleanup без replay |
| `reset --confirm delete-local-credentials` | удаление локальных credentials, сохранение receipts |

Каждый справочник задаёт собственный максимальный размер страницы. Runtime
не передаёт campaign-list limit=200 в справочники, а получает одну страницу
с размером по умолчанию конкретного endpoint. Не выдавай её за полный каталог;
для вывода о полноте сравни items и count, если count возвращён API.
Справочники/статистика зависят от прав и версии API конкретного кабинета;
404/405 возвращаются как blocker. Чтение catalog не утверждает completeness.
Поля `ad_groups`/`campaigns` – create-only children и не запрашиваются как
обычные scalar fields. Баннеры существующей группы перечисляются отдельно.
В этой версии нет счетов, пополнений, платежей, refunds, автоматического бюджета,
PII лидов, пикселей, генерации изображений или фонового scheduler.
Аудиторная диагностика, ограничения статистики и текущая граница управления
описаны в [контракте диагностики](diagnostics.md). Таргетинг с положительными/
отрицательными ID сегментов (исключениями) и список pads уже можно менять через
обычный groups update с полной сохранённой секцией targetings; banners update
также является записью. Scoped CRUD сегментов/relations, rename/delete списков
и явная Top goal привязка описаны в [управлении аудиторией](audience-management.md).
Перед первой такой записью прочитай `reference --name audience-management`.
Загрузка людей не поддержана. Доступность нового метода в конкретном кабинете
не объявляется подтверждённой до его разрешённой операции и read-back.

## Спецификации

Создать paused дерево (package/content/url IDs возьми из текущего кабинета):

```json
{
  "kind": "create",
  "entity": "plans",
  "payload": {
    "name": "Название кампании",
    "objective": "traffic",
    "ad_groups": [{
      "name": "Название группы",
      "package_id": 1,
      "autobidding_mode": "max_goals",
      "budget_limit_day": "1000",
      "targetings": {},
      "banners": [{
        "name": "Название объявления",
        "content": {"primary": {"id": 1}},
        "urls": {"primary": {"id": 1}},
        "textblocks": {"title": {"text": "Согласованный текст"}}
      }]
    }]
  }
}
```

Пример показывает форму, а не пригодные для реального кабинета значения.
Цель, package, roles, targeting и required поля берутся из текущего API.
Для нового объекта `max_goals` нужен дневной бюджет либо общий бюджет вместе
с датой окончания (у вложенной группы она может наследоваться от кампании).
Runtime проверяет это до dispatch. Частичный update может сохранять прежний
бюджет/период и не требует повторять их в patch.
Не выбирай стратегию из устаревшего примера: сопоставь текущие package options
и работающую группу. Строка `second_price` в старом примере не доказывает её
доступность для конкретной цели/package. `bad_value` бюджета не подтверждает
минимум, единицы или необходимость смены token. `max_goals_not_available` и
`bad_items` требуют точного поля/схемы, а не произвольного изменения параметров.
Для paused копии используй проверенную структуру и явно согласованные новые
суммы. Отказ не доказывает совместимость следующего payload; новая комбинация
проверяется лишь отдельной разрешённой записью.
В legacy режиме используется `campaigns` вместо `ad_groups`. Создание новой
группы в существующей кампании: `entity:groups`, обязательные `ad_plan_id`,
`package_id`, `name`, `banners`. Баннеры – create-only, обновление списка
баннеров существующей группы запрещено.

```json
{"kind":"update","entity":"plans","id":123,"payload":{"budget_limit_day":"1200"}}
```

`update` поддерживает name/status/dates/budgets/autobidding; groups добавляют
package_id/ad_plan_id/targetings/price/mixing/age_restrictions/frequency/UTM;
banners – name/status/content/urls/textblocks. Вложенные sections заменяются
VK целиком, поэтому перед patch сохрани все нужные роли исходной секции.
Положительные budgets/price до 100000000; -1/unlimited запрещены. Currency
и реалистичный верхний предел согласуются по кабинету/брифу, без конвертации.
Запуск/остановка/удаление: update `status:active|blocked|deleted`. API policy
финально проверяет допустимость полей/перехода; ошибка не вызывает fallback.

```json
{"kind":"url","url":"https://example.com/offer"}
```

Создание и чтение `/api/v2/urls/{id}.json`. Пустой url_types означает, что
проверка VK ещё не завершена; `verified` не является одобрением URL.

```json
{"kind":"upload","file":"/absolute/creative.png","width":1080,"height":1080}
```

Локальные PNG/JPEG/GIF/MP4, sniff bytes, максимум 100 MiB, dimensions 1–20000.
Upload: multipart file + data {width,height} на content/static или content/video.
План сохраняет hash/size/type файла; apply перечитывает и проверяет hash.
Remote URL download/HTML5 upload не реализованы. Ответ content upload не
имеет отдельного GET в этом контракте: `uploaded_unverified`, затем проверка
content ID в объявлении. Изменение файла требует нового плана.

## Отказ и конкуренция

GET повторяется до трёх попыток с паузами 500/1000 мс при network/429/5xx.
Advertising POST никогда не повторяется автоматически. Access/refresh token
сохраняются зашифрованно; при expiry используется grant_type=refresh_token,
а не выдача дополнительного токена. Начальная выдача нужна только при отсутствии
сохранённого refresh. OAuth обновление и сохранение идут под account lock;
подписанный host 3.31.0 ставит конкурентные invocation одного аккаунта в очередь
до credential/provider IO. После ожидания команда перечитывает сохранённый токен.
Provider lock и unknown/recovery fences сохраняются; setup в detached worker
по-прежнему требует завершить текущий вход. Ожидание не продлевает исходные
deadlines и не повторяет dispatch. Прямой legacy вызов вне host очереди может
вернуть busy и не получает права сбрасывать живой lock. Setup сохраняет выданную пару до readiness GET, даже если
чтение рекламного API затем отклонено. Ошибка refresh не вызывает fallback
на новую выдачу, удаление токенов или reset. 401/403 не доказывают logout.
`expires_in` переводится из секунд (включая числовую строку API) в epoch-миллисекунды
`expires_at`. Уже сохранённый access используется только при остатке более
60 секунд. Нет флага игнорировать expiry, вручную продлевать его или извлекать
токен для обхода OAuth. Корректная единица времени не восстанавливает потерянный refresh.
HTTP-отказы содержат фиксированный `requestStage`: `oauth_token` означает
ответ endpoint выдачи токена VK, `advertising_api` – ответ рекламного API.
Например, 403 с `oauth_token` возникает до рекламного GET. Это устанавливает
место отказа, но не доказывает его причину (права, блокировку, отзыв или иное
ограничение VK). Host admission/grant errors возникают вне этой классификации;
обёртка `TRELIO_SKILL_RUNTIME_EXIT_1` с provider stdout означает, что provider
уже запущен. `account list` и packaged `reference` сами по себе не проверяют VK.
Стадия задаётся кодом запроса, не удалённым JSON; raw URL/response не выводятся.
Старые receipts без стадии не дополняются догадкой и не требуют повторять запись.
OAuth HTTP error дополнительно возвращает `oauthReason`: только шесть кодов
[RFC 6749 §5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2)
и известные VK invalid_token/expired_token/invalid_user/revoked_token/
token_limit_exceeded. Последний означает лимит токенов для пары clientId/user
только при точном коде в OAuth-ответе, не по статусу 403 или описанию ошибки.
Читаются лишь root error string, root code либо error.code из JSON до 16 КиБ.
Неизвестный код → not_recognized, отсутствие → not_returned, недоступный/
слишком большой/не-JSON ответ → not_available. Message/error_description,
HTML и заголовки не интерпретируются. Invalid_client не отличает неверный ключ
от блокировки API-клиента; not_recognized не подтверждает лимит токенов.

### Утрачен refresh и выдача отклонена

[Официальная авторизация VK](https://ads.vk.com/doc/api/info/Авторизация%20в%20API)
описывает максимум пять токенов для clientId/user и HTTP 403 при превышении.
Обновление существующего refresh не создаёт новый экземпляр. Точный OAuth-код
token_limit_exceeded подтверждает этот лимит. Один 403 без такого кода не
доказывает превышение: не угадывай код/причину по message и не дополняй старый
not_recognized новой причиной задним числом без самостоятельного источника.
Ранее утраченный refresh нельзя восстановить из access token этим runtime.
В проверенном контракте нет чтения текущего счётчика/списка токенов либо отзыва
одного выбранного токена; документированный token/delete удаляет все токены
конкретного пользователя. Он требует client_id/client_secret и допускает
username/user_id; без username указан аккаунт, для которого выдан API-доступ.
Текст не устанавливает однозначно, ограничивает ли client_id удаление только
этой парой clientId/user: параметр аутентификации сам по себе не доказывает
такого фильтра.
Параметры username/user_id выбирают пользователя, а не конкретный токен или
локальный host account. Документированного параметра выбора одного access/
refresh token либо устройства у этого метода нет. Даже если VK подтвердит
границу одной пары, все её grant-ы других программ/устройств попадут под отзыв.
Локальный host descriptor/binding не является серверным inventory токенов и не
доказывает отсутствие других потребителей. Scope массового отзыва сначала
уточняется у VK, если требуется сохранить другие подключения. Не подменяй
точечное восстановление массовым отзывом, новым UUID/кабинетом, reset или сменой
секретов. Отдельное решение оператора отозвать ВСЕ grants выбранного пользователя
допускает [управляемое восстановление](auth-recovery.md). До него обязательно
прочитай reference --name auth-recovery; это не автоматический fallback.
Если закрытая причина не устанавливает решение,
минимальный внешний шаг – через поддержку кабинета VK установить причину 403
выдачи API-токена и запросить способ освободить ровно нужный устаревший grant
без отзыва остальных. Передавай дату/время, стадию и безопасный код; секреты,
токены и raw response не посылай. Любой предложенный VK отзыв/смена доступа
оценивается отдельно по точным последствиям и authority рабочего чата.

### Сохранённые результаты рекламных записей

Receipt сохраняет безопасные `errorDetails.httpStatus` и до 32 кодов
`errorDetails.fields`, когда API их вернул. Вложенные validation containers
`fields`, `items`, `errors` дают `errorDetails.fieldErrors` с `path` и `code`,
например `campaigns[0].banners[0].urls.primary`. Индекс берётся из позиции,
числового ключа либо exact `index`. Общий предел – 32 записи; путь до 8
вложенных частей/400 символов, поле и code – canonical tokens до 80 символов,
индекс – 0–9999. Обход ограничен 256 узлами и 64 элементами контейнера.
Другие структуры ошибок не угадываются, полнота diagnostic не обещается.
Raw message/body, credentials и
произвольные строки не сохраняются и не выводятся. Код поля объясняет отказ,
но не разрешает fallback или повтор записи. Исторический receipt без деталей
не восстанавливает причину; не повторяй POST лишь ради диагностики.
При readback_mismatch те же bounded field-code diagnostics называют только
уровень объекта и static несовпавшее поле, например groups_targetings.
Запрошенные и прочитанные значения в diagnostic не выводятся; несовпадение
сохраняет блокировку и требует сверки исходного плана с exact GET.
`targetings.sex` и `targetings.geo.local_geo.loc_type` сравниваются как наборы
уникальных `male`/`female` и `home`/`work` соответственно: VK может менять их
порядок без изменения аудитории. Состав, duplicates,
неизвестные значения и остальные массивы не нормализуются. Та же узкая
нормализация применяется к before/preflight; весь snapshot, включая ключи
и типы остальных полей, по-прежнему сравнивается целиком.
При очистке фильтра `targetings.segments: []` VK может убрать ключ `segments`
из GET. Только этот пустой массив и отсутствующий ключ считаются эквивалентными
при read-back и before/preflight. Непустые списки (включая их порядок), null,
другие типы и отсутствие любого другого поля сохраняют строгую проверку.
Direct content.<role>.flags у известных медиаролей допускает перестановку только
уникальных известных autogen flags по [точным границам](security.md).
ID, состав roles, типы и все variant fields остаются exact. Асинхронное
добавление video variants требует fresh plan даже при прежнем content ID.
Уже сохранённый `written_unverified` с этой причиной проверяется обычным
`reconcile` по прежнему operation ID: только GET, без повторной отправки записи.

Apply сохраняет `unknown` до сети, затем object ID/ответ до read-back. Crash,
timeout или malformed response не стирают receipt. Один operation ID и один
planHash не отправляются повторно, даже после restart или с другим ID.
`unknown` и `written_unverified` блокируют новую запись всего аккаунта.
Отдельное узкое исключение для известного status-only update родителя описано
в [status recovery](status-recovery.md); до подготовки нужен
`reference --name status-recovery`. Это новый reviewed plan, один дополнительный
dispatch того же active и полный tree read-back, а не автоматический HTTP retry.
Исходный unknown не принимается человеком автоматически и не объявляется
успешным: resolved_by_status_recovery сохраняет originalRequestOutcome:unknown.
Путь не применяется к create, другим полям или второму unknown recovery.
Ответ создания может называть группы `campaigns` при настроенном `ad_groups`:
это только alias ответа, структура запросов не меняется. Если ответ не вернул
ID дочерних объектов, сверка читает полный bounded список лишь внутри exact
созданного родителя с известным ID. Каждый ребёнок проверяется по своей связи
с родителем и всем запрошенным scalar полям. Порядок списка не угадывается:
неоднозначность, лишние дети, duplicate IDs и truncated сохраняют blocker.
Успешная сверка сохраняет exact дерево child IDs в receipt.children.
`reconcile`
не ищет похожие объекты для lost create ID и не повторяет POST. Человек может
отдельно принять unknown, сохраняя явное отсутствие evidence.

Scope включает host company/member/account/companyBinding; подтверждение
другой компании не используется. На одном account одновременно одна запись;
живой lock не сбрасывается. PID reuse блокирует recovery консервативно.
Сравнение before перед update не atomic CAS VK: конкурентное изменение после
preflight всё ещё возможно; runtime не обещает транзакционную изоляцию сервиса.
