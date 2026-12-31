# Команды WhatsApp

JSON передаётся через `request --session ID --input ABSOLUTE_FILE`.
`limit` – целое 1..100 (по умолчанию 20). ID чата берётся из результата
навыка (для собственного чата – `me`): телефонный `…@s.whatsapp.net`, непрозрачный `…@lid` или группа `…@g.us`.
Не конструируй телефон из LID и не приравнивай похожие имена к одному человеку.

| command | Поля |
| --- | --- |
| me | без полей; возвращает chatId подключённого аккаунта и isSelf=true |
| dialogs | optional query, limit, cursor, order=newest/oldest, since/until=RFC 3339 с offset |
| contacts | query, optional limit, cursor |
| read | chat, optional limit, before=message ID |
| unread | optional limit (не больше 20 сообщений на выбранный чат) |
| search | optional query, chat, limit, cursor, order=newest/oldest, since/until=RFC 3339 с offset |
| resolve | phone=точный международный номер +…; возвращает подтверждённый chatId |
| history-fetch | chat, optional before=известный message ID, limit |
| history-status | requestId из history-fetch |
| receipts | chat группы, messageId собственного сообщения, optional limit, cursor |
| blocklist | optional limit, cursor |
| group-invite | chat группы |
| group-invite-info | invite=код либо ссылка https://chat.whatsapp.com/… |
| members | chat группы, optional limit |
| download | chat, messageId, output – новый абсолютный файл |
| result | requestId – проверка поданной операции и server acknowledgement |
| policy | без mode читает; mode=`confirm/read-only` + confirm=true меняет |
| send | chat, text; либо file + mimeType + fileName + optional mediaType, text как допустимая подпись; либо contact={name,phone} |
| reply | chat, messageId исходного сообщения, text |
| react | chat, messageId, text=emoji; пустая строка снимает реакцию |
| edit | chat, messageId собственного сообщения, text |
| delete | chat, messageId собственного сообщения |
| forward | chat источника, messageId, target=exact чат назначения |
| create-group | title, participants=[exact individual IDs] |
| member-add / member-remove / member-promote / member-demote | chat группы, participants=[exact individual IDs] |
| chat-update | chat группы, ровно одно из title / description |
| chat-settings | chat, ровно одно archive=boolean / pin=boolean / muteUntil=Unix milliseconds либо null для отмены mute |
| mark-read | точный chat ID из dialogs, один известный личный чат или группа, только в протокольном режиме |
| block | chat человека, blocked=boolean |
| group-invite-revoke | chat группы; возвращает новую ссылку |
| group-join | invite=код либо ссылка; preview проверяет группу |

`me` читает только нормализованный chat ID текущего подключённого аккаунта.
Device ID, credentials и сырой SDK-профиль не возвращаются. Без соединения или
достоверного account ID команда завершается ошибкой; контакты по имени не
используются как fallback. Этот exact ID разрешён для чтения/отправки себе
даже до появления собственного чата в локальной синхронизации.

Все mutations требуют `requestId` – новый UUID для одного логического
действия. `dryRun:true` возвращает payload и `approvalHash`; исполнение
использует исходный requestId и `confirm:true,approvalHash:HASH`.
Хеш действует пять минут в той же рабочей сессии; изменение target/body/file
отменяет подтверждение. Preview нужен для каждой mutation. `confirm:true`
подтверждает полномочия этого вызова: согласованное содержимое либо прямое
разрешение на отправку в текущем разговоре оператора с агентом. Оно не
сохраняется в policy; другие разговоры его не наследуют. Для structural
mutations требуется отдельное согласование действия. Агент не предлагает
отправку без согласования по своей инициативе.

Пример чтения: `{"command":"read","chat":"ID_FROM_DIALOGS","limit":10}`.
Пример preview: `{"command":"send","chat":"ID_FROM_DIALOGS","text":"Текст пользователя","requestId":"UUID","dryRun":true}`.
Пример исполнения: тот же JSON без dryRun, с `confirm:true,approvalHash:HASH`.

`resolve` проверяет номер у WhatsApp и сохраняет разрешение на exact chat ID
на десять минут в текущей сессии. Контакт в адресную книгу не добавляется.
Проверка не разрешает отправку сама по себе.

`mediaType` по умолчанию `document`. Поддерживаются document (64 MiB), image
(JPEG/PNG/WebP, 16 MiB), video (MP4, 64 MiB), audio (MP3/MP4/Ogg/WAV, 16 MiB),
voice (Ogg Opus, 16 MiB), sticker (WebP, 1 MiB), contact (name и phone=+…).
Runtime проверяет заголовок формата и hash содержимого; перекодирования нет.
Подпись разрешена у document/image/video. Несколько файлов отправляются
отдельными разрешёнными действиями. Download ограничен 32 MiB и не
перезаписывает файл. View-once media не экспортируются и не пересылаются.
На Windows protocol mode поддерживает вход, `me`, `dialogs`, `contacts`,
`members`, `read`, `unread`, `search` и подписки. Экспорт вложений и изменения
через протокол закрыты. Звонки, статусы, каналы, опросы, геолокация, отложенная
отправка и Linux не поддерживаются.

Windows native cache создаётся через прямые Framework APIs без discovery
filesystem cmdlets. Явные owner/DACL применяются при создании, до компиляции
helper; существующий target и отсутствующий parent остаются ошибками.

`submitted` означает подачу. Ответ отправки и `result` содержат отдельные
`serverAcknowledged`, `delivered`, `read`, `providerRejected` и числовой nullable
`providerStatus`: 0 – ошибка, 1 – ожидание, 2 – сервер принял, 3 – доставлено,
4 – прочитано, 5 – воспроизведено. `verified=true` в ответе отправки означает
только приём сервером. Подтверждение ожидается до трёх секунд, без повторной
отправки; timeout сохраняет неизвестный результат. Отказ не считается успехом,
даже если SDK успел вернуть `state=submitted`. Отправка и обычное чтение
сохраняют счётчик непрочитанного.

`mark-read` синхронизирует состояние только указанного чата через WhatsApp
app state. Команда не вызывает `readMessages` и доступна только по прямой
просьбе пометить этот чат прочитанным. `read-only` блокирует preview и
исполнение. Preview фиксирует последнее известное сообщение. Если синхронизация
не дала достоверной границы, команда возвращает `chat_history_required_for_mark_read`;
если после preview пришло новое сообщение, прежний hash больше не подходит.
Ответ и `result` показывают `readThrough.messageId` и `readThrough.timestamp`
в Unix seconds. `submitted` означает, что WhatsApp принял изменение;
`verified:false` означает, что навык не наблюдал его на телефоне. При обрыве
проверь `result` с тем же requestId и состояние чата на телефоне. Не повторяй
изменение с новым UUID и не переключайся на браузер при неизвестном результате.

`receipts` отдельно возвращает наблюдения по участникам группы, время доставки
и прочтения, известный состав на момент отправки и counts. Отсутствующий receipt
остаётся unknown; более поздний состав группы не заменяет исходный.
PN/LID объединяются только по локальному подтверждённому mapping WhatsApp.

SDK отдаёт ограниченную синхронизацию устройства. `before` листает уже имеющуюся
локальную историю, а не запрашивает произвольную старую историю у WhatsApp.
Имена, счётчики и отсутствие результатов могут отражать неполную синхронизацию.
Страницы ограничены также размером JSON без обрезания текста сообщений:
`read.coverage.nextBeforeId` продолжает предыдущую страницу. `unread` отдельно
показывает число чатов с неизвестным счётчиком и покрытие истории каждого чата.

## Последние чаты и сообщения

`dialogs` по умолчанию сортирует последние известные чаты по времени активности,
новые первыми (`order:newest`); `order:oldest` меняет направление. Время – Unix
seconds, неизвестное null находится после известных значений в обоих направлениях.
`lastActivityTimestamp` – максимум provider `conversationTimestamp` и timestamp
сохранённых сообщений. `lastMessageTimestamp` и `lastMessageId` относятся только
к последнему известному сохранённому сообщению; при одинаковой секунде ID – один
из сообщений этого времени, не доказательство их внутреннего порядка. Более
новая activity без тела сообщения не выдаётся за его успешную синхронизацию.
since/until фильтруют activity; ID/имя/unreadCount не определяют порядок.

`search` по умолчанию возвращает новые сообщения первыми, по числовому timestamp,
с устойчивым порядком chat/message ID для одинаковых секунд. `order:oldest`
возвращает старые первыми. query необязателен: отсутствующий, пустой либо
состоящий из пробелов query означает чтение всей доступной выборки, включая
вложения без подписи. Непустой query ищет подстроку в тексте и имени вложения.
since/until включительны, задаются RFC 3339 с offset; без достоверного timestamp
сообщение/чат не включается в выборку с датами. Свежая сохранённая версия
сообщения имеет приоритет над старым on-demand snapshot.

Последние чаты: `{"command":"dialogs","limit":20}`.
Последние сообщения: `{"command":"search","limit":20}`.
Все типы сообщений за выбранный день:
`{"command":"search","since":"2026-01-15T00:00:00+03:00","until":"2026-01-15T23:59:59.999+03:00","limit":20}`.
Для следующей страницы передай coverage.nextCursor с прежними фильтрами/order.
coverage.hasMore не означает полный архив; при изменении live данных snapshot
не фиксируется. Смена order/дат/query с прежним cursor даёт cursor_context_mismatch.

Предполагаемое имя/слово – гипотеза: после пустого совпадения убери query и
проверь период, последние чаты и exact историю кандидата. Сначала используй
доступные данные, затем уточняй оставшуюся неоднозначность. `unread` показывает
непрочитанное, а не последнюю переписку всего аккаунта. historyReceivedThisSession
и syncedAt относятся только к пакетному messaging-history.set текущей сессии;
false/null совместимы со свежими сохранёнными и live-сообщениями. Нельзя выводить
устаревание всего аккаунта из даты одного unread-чата либо флага batch history.

query_required (у contacts), invalid_input/invalid_order, ошибки дат/cursor –
ошибки запроса. Исправь их по help. Пустая/неполная выборка и ошибки поиска не
означают logout, не считаются основанием browser fallback и не разрешают
предлагать новый QR/сброс привязки. history-fetch получает более старые страницы,
не является командой гарантированного обновления последних сообщений.

После сбоя сначала используй `result` с исходным requestId. Новые попытки
сохраняют chatId/messageId до provider call, включая ambiguous outcome.
`serverAcknowledged` проверяется по exact исходящему сообщению в локальной
синхронизации. `false` не доказывает неотправку. Старые записи без ID остаются
неопределёнными; журнал не очищается и новый UUID ради повтора не создаётся.

`cursor` непрозрачен и связан с командой, query, chat/message, датами и order; передавай
его без изменений с теми же фильтрами. При изменившемся наборе возможна ошибка
курсора – начни чтение заново. `history-fetch` запрашивает у телефона страницу
старше before (по умолчанию самого старого известного сообщения). Если нет
якоря, запрос недоступен. Возвращённый requestId проверяется через history-status;
телефон может быть offline. Повтор того же pending-запроса в течение минуты
не создаёт новый; после минуты допустим новый явный запрос чтения. Хранятся
не больше десяти дополнительных страниц по 100 сообщений. Короткая страница
не доказывает начало полного архива. Для следующей используй nextBeforeId.

## Браузер

`start --mode browser` открывает отдельный связанный браузер; первый QR нужен
отдельно от протокольного устройства. Перед сменой режима выполни stop и
проверь closed. По явной просьбе после первого успешного входа допускается
`start --mode browser --headless`; профиль и исходный 30-минутный deadline
защищены так же. `browser_loading` не означает потерю авторизации. При
`browser_headed_login_required` останови сессию и выполняй ручной вход в новом
headed browser. `forget --mode browser --confirm` удаляет только браузерную
локальную привязку; обычный forget – только протокольную.

| command | Поля |
| --- | --- |
| browser-snapshot | output=новый абсолютный приватный PNG; возвращает snapshotId и controls с ref/box |
| browser-scroll | snapshotId, deltaY=-1500..1500 кроме 0, optional x/y |
| browser-click | snapshotId, x/y=координаты свежего PNG |
| browser-type | snapshotId, ref редактируемого поля, text; заменяет содержимое без Enter |
| browser-key | snapshotId, key из списка ниже |
| browser-upload | snapshotId, ref file input, file=абсолютный путь, до 64 MiB |

Допустимые key: Enter, Escape, Tab, Backspace, Delete, ArrowUp/Down/Left/Right,
ControlOrMeta+A. Click/type/key/upload требуют UUID requestId, dryRun preview,
затем exact confirm/approvalHash. Browser preview действует две минуты и
связан со снимком, расположением controls и содержимым страницы. Снимок
погашается действием. Изменившаяся страница требует нового наблюдения.
Посмотри PNG перед действием; не угадывай координаты. QR/login screenshot
блокируется, cookies/IndexedDB/CDP и произвольный JavaScript не выдаются.

`result` возвращает журнал этого режима. `applied` означает исполнение UI
действия, а не доказанную отправку; нужен свежий снимок. `ambiguous` не
повторяется. Смена режима не разрешает повторить неизвестную отправку.
Обычный WhatsApp Web может помечать открытые чаты прочитанными. Browser
read-only допускает только snapshot/scroll/result и чтение policy.

## Наблюдение завершения ввода

`status`/`wait` возвращают `connectionDiagnostics` protocol-клиента: stage,
attempts, reconnectAttempts/maxReconnectAttempts, pairingRestartUsed,
everConnected/lastConnectedAt, lastFailure и последние пять recentFailures.
Failure содержит numeric statusCode или null, reason/category, известный
transportCode или null, source=connection/initialization/operation,
observedAt/attempt, willRetry/retryDelayMs и nextAction.
Код 408 означает lost либо timeout без возможности их различить. Unknown
не доказывает logout, неисправность сети или несовместимую версию. Сырые ошибки,
provider text/packets/URLs, credentials и идентификаторы людей не выдаются.
`doctor` показывает последний сохранённый protocol-снимок даже после stop;
это историческое наблюдение, а не новая проверка сети. После успешного reconnect
stage=ready, прежние причины сохраняются. `disconnected`/`relink_required` –
terminal receipt без continuation; одинаковые wait/start не уточняют причину.
Следуй nextAction, не сбрасывай привязку и не меняй транспорт из-за unknown.
`connectionDiagnostics.dns` показывает strategy=system_then_https и fixed state.
При ENOTFOUND/EAI_AGAIN только адрес протокольного WhatsApp разрешается через
ограниченный резервный HTTPS DNS. Системные настройки, TLS-проверка и журнал
операций сохраняются; отказ резерва возвращает исходную ошибку без resend.

`wait --session ID --after-phase PHASE --timeout-seconds N` (N=1..30, default 30)
читает только штатный status exact сессии. Возвращает смену phase, terminal receipt
либо bounded pending с continuation.arguments. Исходная lease, account/company
binding и authenticated control path сохраняются. Timeout не означает отказ.
Status после cleanup сохраняет configured/forgotten/authorized как результат
завершённой операции, а бывшую live phase считает closed.
Ожидание не вызывает resume, не продлевает lease, не открывает окно и не читает
credential fields. Отдельные human decisions и запрет replay сохраняются.

## Пассивные подписки

Расписание, фильтры и отмена принадлежат хосту. Используй справку `watch`
из `hostSubscription`. Только ранее связанное устройство Baileys, без перехода
в browser mode. Служебные команды принимают аргументы напрямую, без `request`.

- `monitor --chat JID [--limit 1..100] [--cursor TOKEN]`. Первый вызов возвращает
  начальную позицию без старых сообщений. Продолжай по точному `nextCursor`.
  После `stop` для продолжения по курсору повторять `resolve` не нужно.
  При удалении чата его прежний курсор перестаёт действовать.
  Учитывай `hasMore` и сохраняй курсор даже при пустой странице после удаления.
  Пропуск в локальной истории или несовпадение позиции прерывает чтение.
- `read-reference [--chat JID] --message-id HEX --expected-revision REV --expected-conversation-key KEY`
  читает строго указанную версию из последней синхронизированной истории.
  В `message:HEX` идентификатором является только HEX. При `unavailable` тело
  отсутствует. Устройство могло ещё не получить более позднее изменение.
  Служебный HEX не является идентификатором для отправки, удаления или ответа.
