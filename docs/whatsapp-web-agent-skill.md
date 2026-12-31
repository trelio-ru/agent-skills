# WhatsApp Web runtime

Канонический source – `platform-skills/whatsapp-web/`. Подход MAX применяется к
chat-only границе, exact target, policy и preview; транспорт отдельный:
Baileys 7.0.0-rc14 работает по протоколу WhatsApp Web как связанное устройство.
Отдельный browser mode управляет `web.whatsapp.com` через screenshot/ref/координаты.
Протокольное устройство и browser имеют независимые QR-привязки; переноса
cookies или auth keys между ними либо из пользовательского Chrome нет.

## Хранение и срок

При первом `account list` в компании без legacy connection импорт возвращает
пустой список старых подключений без доступа к файловой системе. Затем host
показывает имеющиеся личные аккаунты. Выбранный host-ом аккаунт работает и без
старого connection/config env. Его UUID либо проверенный `providerRef` задаёт
прежний storage, а текущие company/member и `companyBinding` управляют
сессией. Чужие старые каталоги не сканируются. Неверный ID, неверная привязка,
явно переданный неверный config и ошибка чтения существующего каталога остаются
закрытыми отказами.

`session.json` – AES-256-GCM envelope с 96-bit random nonce, 128-bit tag и AAD для
exact skill/company/member/connection. Внутри находятся Signal credentials,
keys, ограниченная история, контакты, policy и журнал исходящих requests.
SDK BufferJSON сохраняет бинарные keys. `keys.set` ждёт атомарную encrypted
запись; последовательная очередь не допускает поздней перезаписи новым снимком
старого состояния. В protocol mode plaintext session/profile, `useMultiFileAuthState`, secret
env/argv/logging и экспорт сырого SDK state отсутствуют.
Worker изолирует console/stdout/stderr до загрузки SDK: вывод libsignal
отбрасывается без форматирования объектов, а отдельный закрытый writer
передаёт native guardian только permit/own с числовыми id/pid. Диагностика
не интерпретируется как guardian protocol и не переносится в логи.

В macOS связка проверяет подпись исполняемого файла даже при доступном
хранилище. При одновременном первом запуске сохраняется первая готовая
программа Fippo. Только при `errSecAuthFailed` во время чтения ключа
навык может один раз прочитать ту же запись через исходную программу
Trelio из закрытого каталога версии 2.3.5 для этой архитектуры.
Если файла нет, сохраняется исходный отказ. Навык не пересобирает его,
не меняет права записи и не повторяет создание или удаление ключа.
Общая проверка `doctor` не читает ключ и не подтверждает доступ к записи.

Native primitives адаптированы из Т‑Банка с отдельной identity. Protocol mode
использует login Keychain на macOS и DPAPI CurrentUser на Windows.
Для подписок на Windows разрешены привязка и управление её сроком, `me`,
`dialogs`, `contacts`, `members`, `read`, `unread`, `search`, `monitor` и
`read-reference`. Worker отклоняет остальные запросы протокольного клиента.
Browser mode сохраняет отдельный постоянный профиль. Windows helper проверяет
owner-only DACL точного текущего SID, процессы входят в Job Object.
Windows helper использует long-path режим .NET Framework 4.6.2+ и extended
Win32 paths для UUID namespace и atomic filenames; системные настройки и ACL
не ослабляются. Ошибки длины/отсутствующего каталога возвращают безопасный код
без исходного пути.
Создание приватного compiler cache запускает только включённый в signed package
PowerShell script с `-ExecutionPolicy Bypass` для одного процесса: пользовательская
и машинная policy не меняются. Сбой этого шага возвращает фиксированный
`native_cache_create_failed` без compiler stderr или приватного пути.
WhatsApp – нефинансовый навык: отдельного LocalAuthentication/CredUI
prompt перед каждой сессией нет. Штатные запросы самой ОС на доступ к
хранилищу не обходятся. macOS key создаётся в собственном namespace с
доступом процессов текущего пользователя без per-app confirmation; runtime
отключает Keychain UI и при недоступности хранилища возвращает ошибку.
Это не защита от других процессов того же OS user. ACL существующих записей
не меняется; другие форматы/прототипы не читаются и не мигрируются автоматически. Native guardian
применяет mach_continuous_time / QueryInterruptTime и owned-process cleanup /
Job Object. Предел 30 минут включает открытие хранилища и QR-вход; reconnect его не меняет.
Linux не поддерживается. Тесты на другой OS не заменяют настоящую OS-проверку.

Связанное устройство переиспользуется до отзыва WhatsApp или explicit local
forget. Forget стирает local key/ciphertext; устройство отдельно отзывается
в приложении WhatsApp. Same-user malware, administrator, OS swap и crash dumps
не входят в обещание локального шифрования.

QR-handoff открывается самим worker в одном headed browser с временным
in-memory context. Loopback listener проверяет exact Host/socket/Origin,
Fetch Metadata, одноразовую навигацию/nonce, deadline и CSP без сторонних
ресурсов. QR передаётся только этой странице, не CLI/status. Success очищает
код; stop/cancel/expiry закрывают listener и owned browser. Cookies страницы
не являются WhatsApp credentials. SDK-сессия работает в native-supervised worker.

Кнопка «Обновить QR-код» заменяет только ещё не привязанный SDK transport.
Старый QR сразу скрывается; новый приходит от WhatsApp в ту же страницу.
POST проверяет Origin и текущую revision; одновременные/повторные запросы
отклоняются. Ошибка оставляет возможность повторить обновление, а успешная
привязка запрещает refresh в runtime. Deadline, encrypted state и браузер
сохраняются; запоздавшие события старого socket игнорируются.

## Чтение и изменения

### Диагностика соединения

Перед открытием протокольного socket для новой или сохранённой привязки
Baileys читает актуальную ревизию из публичного `https://web.whatsapp.com/sw.js`.
Это отдельный HTTPS GET без данных аккаунта и переходов по redirect, до шести
секунд и с отменой при stop. После него worker снова проверяет исходный native
permit. Если живую ревизию получить не удалось, socket использует версию,
встроенную в SDK. Остальные параметры socket и привязка устройства сохраняются.

`status`, `wait` и `doctor` возвращают `connectionDiagnostics` protocol-сессии.
Один bounded снимок содержит stage, фактическое число socket attempts,
reconnectAttempts/maxReconnectAttempts, отдельный pairingRestartUsed,
everConnected/lastConnectedAt и последние пять причин разрыва. Каждая причина
сохраняет numeric statusCode либо null, фиксированные reason/category,
allowlisted transportCode либо null, source=connection/initialization/operation,
время, attempt, willRetry/retryDelayMs
и фиксированный nextAction. Для 408 SDK не различает lost/timedOut:
`connection_lost_or_timed_out` сохраняет эту неоднозначность. Неизвестный код
не становится logout, сетевым сбоем либо доказательством устаревшей версии.
Известный network code внутри Boom wrapper имеет приоритет над общим 500.
Provider message, stack, data/packet, URL, QR, credentials и account/chat ID
не входят в диагностику; сохранённый снимок повторно проецируется на CLI boundary.

До трёх фактических transport retries и одного pairing restart остаются
в исходной lease, без resend, нового login либо сброса хранилища. Повторный
close старого socket не создаёт параллельный reconnect и не заменяет причину.
`disconnected`/`relink_required` завершают wait без новой continuation.
После cleanup status сохраняет снимок exact сессии; doctor читает последний
protocol-снимок без открытия credentials, сети или автоматического start.
Наличие старой причины не доказывает текущий live отказ: stage/everConnected
и состояние lease оцениваются отдельно. После успешного reconnect история
причин остаётся доступной. `session_not_ready` также переносит этот safe снимок.

Protocol WebSocket сначала использует системный DNS. Только `ENOTFOUND` или
`EAI_AGAIN` exact `web.whatsapp.com` запускают credential-free DNS-over-HTTPS
Google, затем Cloudflare: по одному запросу, общий deadline 6 секунд внутри
прежней native lease. Запрашивается только фиксированный публичный hostname,
`edns_client_subnet=0.0.0.0/0`; личные данные и WhatsApp credentials не передаются.
IPv4 A принимается только для exact Question и bounded provider CNAME chain;
private/reserved адреса, redirect, malformed/truncated и body >16 KiB закрыты.
Cache учитывает TTL с максимумом 60 секунд и живёт только в памяти worker.
Concurrent lookup делит один запрос; stop отменяет запрос и уничтожает Agent.
Явный IPv6-only lookup не использует IPv4 fallback.

Меняется только DNS lookup HTTPS Agent протокольного socket: исходный WebSocket
URL, Host, TLS SNI и обязательная проверка сертификата сохраняются. IP не
подставляется в URL и не закрепляется в source. Системные DNS/VPN/proxy,
browser mode и resolver других hostname не меняются. HTTP/TLS/auth отказ,
socket timeout/reset не запускают этот fallback; при его отказе возвращается
исходная DNS-ошибка без повторной mutation. `connectionDiagnostics.dns`
показывает только fixed strategy/state без IP, ответов DNS или URL. Подробности
DoH JSON: [Google](https://developers.google.com/speed/public-dns/docs/doh/json),
[Cloudflare](https://developers.cloudflare.com/1.1.1.1/encryption/dns-over-https/make-api-requests/dns-json/).

Чтение использует локально синхронизированное ограниченное окно, не создаёт
свой полнотекстовый постоянный индекс и не вызывает readMessages/read receipts.
`markOnlineOnConnect=false`. Partial coverage возвращается всегда; limit и
короткий результат не доказывают полноту аккаунта. Unread неизвестного чата –
null, не ноль. Group participants читаются живым metadata-запросом.

### Пассивные подписки

Пакет включает корневые `trelio-instruction-guides.json` и `trelio-subscription.json`.
Для пакета 2.5.8 нужен хост от 3.58.0. Он читает подписанные инструкции. Для `watch` нужна отдельная
поддержка WhatsApp самим хостом, которую агент определяет по `hostSubscription`
в первой части. Хост управляет подписками, общим курсором потока, расписанием,
фильтрами по автору и тексту и пробуждением чатов. Навык выполняет одиночные
`monitor` и `read-reference` по контракту `trelio-passive-messages/v1`.

Команды требуют выбранного аккаунта со связанной протокольной сессией.
Общий `withBrowserAccountState` сериализует вызов с обычными операциями.
Монитор использует активный зарегистрированный Baileys worker той же компании
и версии, сохраняя его владельцев и срок. Когда нет сессии, запускает
временный worker с native guard до трёх минут и закрывает его после операции.
В фоне не создаются ключи или привязка, окно QR, browser fallback или
постоянный процесс. При занятом браузере проверку откладывают. Настройку,
смену аккаунта и повторную привязку выполняют отдельно.

После `stop` первому фоновому опросу нужно дождаться запуска временного
процесса. CLI вызывает `readSessionStatus` из подписанного модуля
`trelio-browser-session.mjs`. Хост открывает новое локальное соединение для
каждой команды через `requestSessionControl`.
Если при запросе `status` связь оборвалась до получения ответа
(`session_unreachable`), опрос может повторить запрос состояния до трёх
раз с паузами 250, 500 и 750 мс. Каждый раз проверяется та же сессия.
Общий срок синхронизации 120 секунд и срок работы процесса не продлеваются.
Повтор не применяется к частичному ответу, отказу в доступе, самому чтению
или отправке. Неудачный опрос не подтверждает продвижение позиции.

`monitor --chat JID --limit 100` охватывает один известный личный чат
(`s.whatsapp.net` или `lid`) или группу (`g.us`). В группе `senderUserId`
содержит нормализованный JID автора. Отметки прочитанности не отправляются.
Монитор ждёт маркер завершения offline-синхронизации и обработки сообщений.
Первое чтение фиксирует исходную позицию без исторической выдачи. Повторное
чтение с `--cursor` перечисляет новые входящие в порядке доставки на устройство.
Импорт истории, исходящие, квитанции и дубли сохранённых сообщений не создают
новое событие. Номера и поколение потока сохраняются в зашифрованном vault
до возврата страницы. Привязка позиции включает аккаунт, компанию и чат.
Изменение версии пакета не сбрасывает позицию.

При запуске подписки навык проверяет точный адрес чата. После `stop`
временный результат `resolve` теряется, а сведения о диалоге могут исчезнуть
из ограниченного кеша. Для продолжения достаточно совпадения курсора
с сохранённым потоком того же устройства, аккаунта, компании и чата.
Удаление чата через `chats.delete` удаляет и поток. Старый курсор не создаёт
его заново и не даёт доступа к другим командам.

Открытое соединение ещё не гарантирует полноту первой страницы. Baileys
может получить последний кадр очереди до завершения расшифровки, объединить
сообщение с импортом истории или закончить обработку служебного кадра
без отдельного события `messages.upsert`. Проверяй результат по исходному
адресу сообщения и подтверждённому исходу обработки в той же сессии.
Одинаковый ID в другом чате сам по себе ничего не подтверждает. В уже
отслеживаемом потоке отсутствие ожидаемого тела нельзя выдавать за удаление.

Baileys 7.0.0-rc14 запрашивает очередь при первом дочернем элементе
`offline_preview`. Если уведомления нет или при активации произошла ошибка,
первый разрешённый опрос однократно
повторяет служебную активацию текущего устройства (`passive/active`). Библиотека
может открыть соединение даже после ошибки этого шага. Активация не меняет
видимость в сети и не помечает сообщения прочитанными. Если уведомление так
и не пришло, следующий опрос один раз запрашивает `offline_batch`.
Если `offline_preview` идёт после другого элемента, навык отвечает на него
при опросе, в том числе когда сервер прислал уведомление уже после запроса.
Один запрос охватывает до 100 событий, включая служебные. После первой
порции сервер может ждать нового запроса без повторного уведомления
([наблюдение в Baileys](https://github.com/WhiskeySockets/Baileys/issues/2810)).
Очередь подтверждает как `offline_preview`, так и поступление событий
с признаком `offline`, даже если это только служебные квитанции. Пока
разрешённый опрос активен и такая очередь не завершилась, навык запрашивает
следующую порцию после пяти секунд без событий этой очереди.
При поступлении очередного события отсчёт начинается заново. Это интервал
между запросами. Он не ограничивает ожидание ответа и не сдвигает позицию.
Отдельного фонового таймера нет. Ошибка отправки останавливает опрос.
Если маркер
`offline` идёт не первым, исходный пакет передаётся обработчику библиотеки
для завершения буферизации. Отправка запроса, пустое предварительное
уведомление, подтверждение активации и истечение времени ожидания не подтверждают
завершение очереди.

В `status` поле `connectionDiagnostics.queue` показывает, какие этапы прошёл
текущий сеанс. `initialActivationFailed` отмечает предупреждение библиотеки
при подготовке устройства. `activation` показывает исход повторной активации,
`batch` – этап запроса. `preview` и `marker` отражают уведомление и конец
очереди. При переподключении эти признаки сбрасываются.

Если первая проверка не завершилась, у прямой команды `monitor` уточни
причину. Код `monitor_offline_marker_pending` означает, что устройство ещё
не получило маркер конца очереди, `monitor_buffer_pending` – что библиотека
ещё собирает события в пакет, `monitor_delivery_pending` – что не установлен
результат обработки одного из входящих кадров. Эти коды не подтверждают
потерю доступа и не требуют повторной привязки. Не увеличивай позицию чтения
по таймеру. Не записывай в диагностику адреса и содержимое сообщений.

Устройство хранит ограниченный синхронизированный фрагмент, до 10 000 сообщений
и до 20 МиБ сериализованных данных при наличии удаляемых записей. При нехватке
истории или нерасшифрованном входящем `monitor_history_gap` запрещает
продвигать курсор. Доказанное удаление занимает пустую позицию. Удаление всего
чата или смена привязки не разрешают продолжить старое поколение как пустое.
Доставку сообщений, которые WhatsApp не синхронизировал с устройством,
гарантировать нельзя.

`read-reference` использует ту же историю. При активном worker он видит
полученные им правки, при холодном чтении сверяет последний сохранённый
снимок без нового сетевого подключения на каждое сообщение. Проверка относится
к последней синхронизации, а последующая правка на телефоне может ещё не
отобразиться. В уведомлении передаются непрозрачные `message:HEX`, `revision`
и `conversationKey` без текста, телефона или provider ID. Для ранее выданной
точной ссылки с `--chat` изменение или удаление возвращает `unavailable`
без тела. Неизвестная ссылка, чужая область и потеря истории завершаются
отказом. Отрицательная квитанция никогда не считается совпадением.

## Поиск последней переписки

`dialogs` по умолчанию возвращает новые известные чаты первыми, по числовому
`lastActivityTimestamp`: максимум provider conversationTimestamp и времени
сохранённых сообщений. `lastMessageTimestamp`/`lastMessageId` отдельно описывают
только известное сохранённое сообщение, без обещания загрузки более нового тела.
При одинаковой секунде message ID представляет одно из сообщений этого времени.
Неизвестные timestamp остаются null и идут после известных в обоих направлениях.
`order:newest|oldest` выбирает направление; since/until фильтруют activity.

`search` допускает отсутствующий/пустой/whitespace query: date-only просмотр
включает все типы сообщений, в том числе вложения без подписи. Непустой query
проверяет текст и имя вложения. По умолчанию порядок newest; timestamp сравнивается
численно, одинаковое время имеет устойчивый chat/message tie-breaker. Даты RFC
3339 включительны; неизвестное время не попадает в датированный диапазон.
Текущий recent snapshot имеет приоритет над older on-demand копией того же ID.
Cursor связан с направлением, датами и фильтрами и использует тот же sort key,
что страница; live updates сохраняют snapshotStable=false. Смена порядка/query/
дат с прежним cursor отклоняется. Полные тела не обрезаются ради страницы.

Инструкции требуют после неудачного поиска по предполагаемому имени/слову
проверить последние чаты и сообщения периода без query, продолжить нужные
страницы и прочитать exact кандидата. `unread` не заменяет recency discovery.
historyReceivedThisSession/syncedAt описывают только получение batch history
текущим соединением; false/null не доказывают отсутствие свежих cached/live
сообщений. Пустой результат означает лишь отсутствие совпадений в проверенной
локальной выборке. Непройденная пагинация и дата одного unread-чата не доказывают
устаревание всего аккаунта. Больше контекста запрашивается только после доступной
проверки, с сохранением неоднозначных идентичностей и неполного покрытия.

Ошибка параметров/query_required/дат/cursor исправляется как запрос и не
считается сбоем исполнения для browser fallback. Неуспешный поиск, неполная
выборка и history flags не дают основания предлагать второй QR или сбрасывать
protocol-привязку. Подтверждённое relink/login соответствующего транспорта и
необходимость восстановить именно его вход проверяются отдельно от оснований
работать в browser; ошибка поиска не разрешает менять транспорт.

Message projection исключает media URLs/keys, credentials, device identity и
raw protobuf. View-once attachments не экспортируются. Одинаковые имена
сохраняются для ambiguity checks; LID не преобразуется в телефон догадкой.

`me` проецирует только нормализованный individual chat ID текущего
authenticated socket и `isSelf=true`, без device suffix, credentials и raw
user object. Отсутствующий/невалидный ID и disconnected state fail closed.
Exact собственный ID допускается для read/send без записи в partial history;
Для нового номера `resolve` проверяет exact E.164 через onWhatsApp и даёт
десятиминутный per-session proof для возвращённого ID без записи в адресную
книгу. Остальные адресаты требуют existing synced-chat ambiguity guard.
Имена контактов и локальный профиль не служат доказательством своего аккаунта.

Каждая mutation требует preview exact target/body/file hash и one-use approval
в той же сессии не старше пяти минут. `confirm:true` подтверждает полномочия
текущего вызова по [единому контракту](agent-skill-connections.md#sending-authorization),
а не сохраняет разрешение. Старый encrypted `autonomous` читается как
`confirm`, сохраняя credentials, history и журнал. Установить постоянный
`autonomous` нельзя; `read-only` блокирует все mutations. Runtime version в
lease блокирует исполнение через ещё живой старый worker до его штатного
stop/read-back и нового start с сохранённым аккаунтом. Журнал claim по UUID
записывается вместе с exact chatId и заранее созданным provider messageId
до provider call и переживает перезапуск. `result` сопоставляет этот ID с
исходящим сообщением после синхронизации; отсутствие ACK не доказывает
неотправку. Старые claims без ID не дополняются догадками. После ambiguous result
нельзя менять UUID ради повтора. SDK retry/recent-message resending отключены;
транспорт переподключается ограниченно без replay пользовательской операции.
Submitted не равно delivered; факт и степень проверки остаются раздельными.
Успешный `CB:ack,class:message` того же authenticated SDK socket подтверждает
приём сервером отдельно от `messages.update` о доставке/прочтении. Подтверждение
сопоставляется с exact исходящими chatId/messageId и сохраняется в encrypted
journal до ответа. PN/LID alias принимается только по локальному reverse mapping
SDK; имена и совпадение одного ID без peer не являются доказательством.
Ранний ACK/receipt не теряется из-за позднего PENDING echo, snapshots либо
перезапуска; protobuf enum names нормализуются в те же числовые статусы.
Ответ message mutation и `result` ждут ACK максимум три секунды без resend.
`serverAcknowledged`, `delivered`, `read` различают этапы; `verified` в ответе
отправки означает только приём сервером. Negative ACK даёт
`providerRejected=true`, даже при `state=submitted`; отсутствие подтверждения
остаётся unknown. Group participant receipt не выдаётся за доставку всей группе. `receipts`
показывает observations по участникам, nullable исходный состав и counts;
PN/LID связывается только existing local mapping SDK. ACK проецируется также
в status исходящего сообщения при чтении истории.
Размер страниц ограничен также encoded JSON bytes с сохранением целых тел
сообщений и курсора `read`. Unknown unread указывается отдельно. Оборванный
control response завершает команду явной ошибкой без повторной отправки.
`help` читает reference из самого подписанного пакета; private source агенту
для работы не требуется.

Пагинация dialogs/contacts/search/blocklist/receipts использует непрозрачный
cursor, связанный с командой и фильтрами. Search принимает RFC 3339 since/until.
`history-fetch`/`history-status` коррелируют on-demand страницу по provider
request ID, включая ответ до завершения RPC; timestamp в SDK передаётся в ms.
Не больше десяти дополнительных страниц по 100 сообщений сохраняются отдельно
от recent retention. Pending/unknown блокирует новые запросы одну минуту;
поздний ответ сохраняет точную корреляцию. Полный архив не обещается.

Send принимает native image/video/audio/voice/sticker/document/contact.
Формат, размер и hash проверяются до preview и исполнения, без автоконвертации.
Chat settings поддерживает archive/pin/mute, block меняет блокировку человека,
group commands – роли и invite get/info/revoke/join. Все изменения требуют
отдельного exact approval, provider permissions и явной степени read-back.
Звонки, статусы, каналы, опросы, геолокация и отложенная отправка исключены.

Протокольная `mark-read` помечает один точный личный или групповой чат
прочитанным только по прямой просьбе. Использует Baileys `chatModify` с
`markRead:true` и последним синхронизированным ключом/временем сообщения;
`readMessages` не вызывается. Более новая известная активность без сообщения
либо неполный ключ закрывают действие. Изменение границы между preview и
исполнением требует свежего preview. Действуют прежние `read-only`, one-use
approval и durable claim; `result` возвращает состояние и точную границу
без сетевой записи. Собственное событие SDK не подтверждает состояние телефона.

## Browser profile и управление

Первый `start --mode browser` использует headed Chrome/Edge. После успешного
входа explicit `--headless` переиспользует тот же профиль в новой сессии;
обычные команды не пересоздают browser. `browser_loading` не является
доказательством logout. Видимый QR/security input даёт login required;
в headless требуется stop и ручной headed-вход. Одновременно допускается
только одна lease любого режима. Общий Keychain helper остаётся стабильным;
browser lifecycle использует его существующий native supervisor без вызовов
key-store. Поэтому обычный профиль не зависит от состояния login Keychain.

Browser хранит полный native Chromium profile в обычной постоянной папке
`<connection>/state/chrome-profile`, как Telegram Web. JSON storageState не
используется: он теряет opaque IndexedDB CryptoKey, нужные для повторного входа.
Дополнительного шифрования Trelio, encrypted image, browser vault key и
Keychain/DPAPI-вызовов нет. POSIX mode/Windows ACL ограничивают доступ другими
пользователями, но не шифруют файлы и не защищают от процесса того же OS user.
`state/browser-state.json` – обычный atomic JSON journal с policy, claims и
фактом прежней авторизации. Identity binding обнаруживает ошибочно подложенный
журнал, но не является криптографической защитой. `browserStorage` честно
возвращает `mechanism=local_profile`, `encryptedByTrelio=false`.

Native supervisor сохраняет исходный continuous 30-minute deadline и владение
worker/Chrome: process group на macOS, Job Object на Windows. Штатный stop
сначала просит Chromium завершиться и сохранить профиль, затем подтверждает
закрытие; deadline ограничивает зависший процесс. Файлы остаются на диске для
reuse. `doctor --mode browser`/`bootstrap --mode browser` не проверяют Keychain
и сообщают `encryption=none`; отсутствие профиля требует первого QR-входа.
Первый headed launch на Windows использует Edge, на macOS – Chrome;
`--channel chrome|msedge` выбирает конкретный установленный браузер.

Версия 2 использует новый QR-вход без миграции старого encrypted browser store.
`browser/session.json`, `browser/profile.sparseimage` и прежний OS key не
читаются, не копируются и не удаляются. Прежний журнал не переносится: это
не разрешает повтор неизвестной отправки, её результат устанавливают в чате.
Активная старая сессия сначала останавливается штатно. `forget --mode browser
--confirm` удаляет только новый обычный профиль и журнал; protocol session и
старое browser-хранилище сохраняются. Отзыв устройства выполняется отдельно
в WhatsApp.
Блокировка файлов после остановки на Windows допускает короткие ограниченные
повторы удаления; они не продлевают lease и не повторяют browser-действия.
Полный контракт –
[локальные профили мессенджеров](agent-skill-connections.md#local-messenger-browser-profiles).

После authenticated guard browser-snapshot сохраняет приватный PNG и refs.
Guard проверяется до и после screenshot; QR/secret frame не сохраняется.
Click/type/key/upload имеют двухминутный preview, fingerprint текста/полей/
geometry, одноразовый snapshot и durable UUID claim до dispatch. UI outcome
проверяется свежим снимком; ambiguous не повторяется. Browser не экспортирует
CDP, cookies или raw auth state и не принимает произвольный JavaScript.
Разрешена только навигация exact web.whatsapp.com, popups закрываются.
Открытие чата имеет обычную WhatsApp Web read-receipt semantics. Это явно
отличается от protocol reads. Unknown protocol send никогда не повторяется
через UI. Режим не создаёт фоновые задачи или автоматический resend.

После трёх фактических несетевых ошибок одной exact protocol-операции в
текущей работе агент может перейти к ручным browser-командам. Сетевые timeout,
DNS/reset и HTTP 5xx не засчитываются; отсутствие login, ACL, разрешения на
изменение или запрет `read-only` не являются дефектом исполнения. Пустая выборка,
ошибки параметров/query/дат/cursor, непройденная пагинация и batch-history flags
также не засчитываются. Неоднозначную
mutation нельзя повторять ради счётчика: сначала `result` с исходным requestId
и live read-back exact чата. Достигнутый результат завершает действие, а
неизвестный разрешает в браузере только проверку. Новое исполнение через UI
допустимо после доказанного отсутствия результата, с теми же exact адресатом,
payload и полномочиями, но с новым browser snapshot, preview/claim и подтверждением
вызова. Protocol session сначала останавливают с `closed` read-back; browser
mode имеет отдельную QR-привязку и не наследует credentials, journal и
одноразовый protocol approval. Если браузер ещё не привязан,
вход выполняет владелец. В browser mode ручные команды уже доступны напрямую;
порог относится только к переходу из protocol mode по ошибке навыка.

HTTP-код основной страницы проверяется общим host observer до UI/login и
сохраняется в safe diagnostics по [общему контракту](agent-skill-connections.md#http-диагностика-браузерных-навыков).
503 не запускает recovery reload, повторный QR/login или смену транспорта.
Для общих HTTP exports требуется host runtime >=3.4.0.

На Windows `EBUSY` при чтении записываемого Edge `DevToolsActivePort` означает
ещё неготовый endpoint. Чтение повторяется только в прежнем bounded startup
loop того же owned процесса с проверкой permit/deadline. Permissions/format
errors блокируют запуск; профиль и browser process не подменяются.

## Проверки и maintainer smoke

- `npm ci --prefix platform-skills/whatsapp-web --ignore-scripts`
- `node --test platform-skills/whatsapp-web/tests/*.test.mjs`
- `node --test platform-skills/tools/agent-skill-refresh-contract.test.mjs`
- `node platform-skills/tools/build-runtime-package.mjs --skill-dir platform-skills/whatsapp-web --check`

Тесты выполняются из корня с контрактом хоста, закреплённым в
`.github/workflows/whatsapp-browser.yml`. В `passive-messages.test.mjs`
синтетический сокет подаёт сообщения в реальный CLI. Проверяются служба,
блокировка, запись и повторное открытие зашифрованного vault, совместное
использование сессии, рестарт, дубли, удаление и сверка ревизии. На Windows
штатный CI отдельно проверяет нативный worker, DPAPI и отказ изменения.

Для явно разрешённого владельцем live login используется source-only
`development/live.mjs --confirm-live-login` с `bootstrap/start/status/request/stop`.
Он не входит в package, не вызывает MCP и не обходит catalog admission.
Отдельные fixture identities и root `trelio/development/whatsapp-web` не
представляют настоящую компанию и не читают существующее подключение.
QR-тест требует сканирования владельцем. Source smoke проверяет live список,
поиск, выбранную историю, неизменный unread и повторное использование
encrypted session. Реальная отправка требует отдельного exact разрешения.
Для `mark-read` с отдельного аккаунта подготовь непрочитанные сообщения в
личном и групповом чатах. Сверь счётчики на телефоне после `read` и после
отдельной `mark-read`: обнуляется только выбранный чат, следующее входящее
снова непрочитано. На стороне отправителя зафиксируй, изменились ли квитанции.
Синтетические тесты не доказывают live login или доставку. Browser acceptance
проверяет повторный headed-вход без QR, headless reuse, snapshot/поиск/очистку
и stop/closed на реальном WhatsApp. Native/browser regressions на macOS и
Windows проверяют сохранение usable non-extractable CryptoKey и journal в
обычном профиле, повторный запуск, закрытие при потере guardian и зависании
worker до deadline. Storage tests доказывают отсутствие миграции/изменения
старого encrypted store и отдельный browser forget. Эти synthetic проверки
не доказывают настоящий QR-вход или доставку сообщения на другой OS.

После merge обычный source change не становится доступным в каталоге сам:
нужны independent skill tag, package CI и guarded публикация Trelio с read-back.
