# Работа с общими Agent Skills

Обозначай платформу в карточках, инструкциях и формах входа как Fippo.
Проверяй имя Fippo также в системных окнах и названиях устройств.
Сохраняй идентификаторы хранилищ и доверенных системных компонентов.
В Госуслугах и Т-Банке проверяй [перенос доступа](platform-skills/gosuslugi/references/secure-runtime.md)
и отмену на прежних версиях. Swift-программы, которым доверяет связка ключей,
сохраняй побайтно. В окне macOS продолжай системную фразу инфинитивом.
Для [ГАС](platform-skills/gas-pravosudie/references/secure-runtime.md#хранилище)
и [WhatsApp](docs/whatsapp-web-agent-skill.md#хранение-и-срок) проверяй обе
версии программы на одноразовой связке macOS. Сверяй чтение после смены имени,
отказ без старого файла и одновременный первый запуск. Пересборка из тех же
исходников может изменить подпись, которой доверяет связка.
После правки составных инструкций сверяй исходный текст и хеши всех частей.
При удалении служебного файла из состава подписанного пакета выпускай
новые версии каталога и рантайма, даже если обычные команды не изменились.

При создании и обновлении навыка береги контекст агента. В `SKILL.md` и
загружаемых руководствах оставляй только то, что влияет на выбор действия,
правильность результата или безопасность. Убирай повторы общих правил,
историю разработки и версий, отчёты о тестах, разовые наблюдения и отладочные
записи. Оставляй пример, только если он снимает конкретную неоднозначность.
Лимит размера – верхняя граница. До выпуска [проверь каждый раздел](docs/release-process.md#проверка-контекста).
Проверки выпуска конкретного навыка смотри в его `development/release-checks.md`,
если файл есть. Сокращённые примеры расчётов сверяй с функцией `analyze`.

В [Home Assistant](platform-skills/home-assistant/SKILL.md#сборка-прошивок-esphome)
проверяй выбор места сборки ESPHome с доступным Device Builder, без него
и при ошибке доступа. Для предложения установки отдельно проверь согласие,
отказ и отсутствие ответа.

[Edits на Mac](platform-skills/edits-mac/SKILL.md) подключается только через
защищённую форму. Человек сам включает сервер и копирует данные из Edits.
`doctor` проверяет сохранённое подключение. Не меняй настройки Edits и
конфигурацию MCP из навыка. Для ручного ввода `configure` один раз вызывает
`host.openBrowser` на переднем плане. Порт выделяет ОС. Адрес формы и nonce
не выходят в чат. При ошибке ввода или смене режима оставляй ту же вкладку.
Проверяй точный проект и не повторяй правку с неизвестным исходом.
Живую проверку проводи в отдельном черновике с синтетическим роликом.
В форме подключения Edits каждое поле принимает один вид данных. На первом
экране только команда из Edits. На отдельном экране ручного ввода ключ и адрес
разнесены по полям. Переходы между экранами не вызывают MCP и не сохраняют ввод.

[Audio2TXT](platform-skills/audio2txt/SKILL.md) и
[Локальная расшифровка аудио](platform-skills/audio-transcription/SKILL.md)
используют единый движок и единый порядок расшифровки со всеми клиентами
Audio2TXT. Оба подписанных пакета обновляй вместе из одной ревизии
[по инструкции](platform-skills/audio-transcription/development/release-checks.md).
Вноси исправления в общий движок. В навыках оставляй только адаптер ввода,
запуска и выдачи результата. Для кабинета используй общий MCP с личным OAuth.
Словарь кабинета содержит только автозамены «Точное написание». При их
обновлении сохраняй остальные строки, порядок и ревизию. Локальный движок
обоих навыков работает независимо от персонального словаря.
Проверяй собранный пакет отдельно от исходников
и без входа. Файл trelio-remote-mcp.json содержит канонический JSON действующей
политики кабинета без завершающего переноса строки. Его SHA-256 должен совпадать
с configFingerprint. Проверяй преобразование
завершённого результата с разметкой и без неё. Для проверки import_transcript
используй синтетическую запись, повтор с тем же ID и чтение после правки.
Проверяй список разрешённых команд и признаки чтения
по действующему серверу. Для правок используй отдельные версии текста,
метаданных и настроек. Проверяй конфликт версий на синтетической записи.
Платный запуск и публикацию в открытом каталоге не используй как проверку входа.

«База знаний Додо» использует только российский Remote MCP с публичным
OAuth client ID и проверенным списком методов чтения. В Remote MCP v4
`allowedTools` содержит только методы, необходимые для работы навыка.
Предпросмотр статей может отсутствовать, поиск и чтение используют
`search_content` и `get_content`. Проверять список через личный вход Dodo IS
и не переносить содержимое Базы знаний в публичные fixtures.
Декларации Remote MCP проверяет provider matrix по [контракту CI](docs/github-actions-execution.md#выбор-provider-проверок).
[m-c-p.ru](platform-skills/m-c-p-ru/SKILL.md) использует live каталог выбранного
OAuth-аккаунта. Новые команды не требуют правки декларации или выпуска навыка.

Для m-c-p.ru перед выпуском сверяй live `tools/list` после личного OAuth-входа.
Проверяй точный сайт и версию через предпросмотр перед публикацией по поручению
пользователя. `confirmationTools` пуст. При неизвестном результате записи
перечитывай состояние сайта.
Контракт и восстановление — [инструкция навыка](platform-skills/m-c-p-ru/SKILL.md).

Apple Calendar: до правки читать полный [CalDAV workflow](platform-skills/apple-calendar/references/workflow.md).
Сохранять выбранный scope, ETag CAS, organizer/RSVP identity и encrypted unknown
fence до записи; только GET reconciliation, без replay. Keychain/DPAPI проверяются
native gates; реальный iCloud smoke 1.0.0 отменён прямым решением заказчика.
Подключение ведёт прямо на account.apple.com и к «Паролям приложений»;
пароль готовят до пятиминутной формы. Справочная статья не является обязательным шагом.
Одна форма Apple Account и пароля подключает все доступные календари и берёт
пояс из ОС. Reconnect сохраняет прежний набор и пояс, включая pending unknown.
Фоновые запросы браузера не закрывают форму. Проверки отправки сохраняются.
Apple Calendar и ВК Реклама проверяют общие Trelio и integrations без смены
существующих прав. Windows допускает штатное наследование после проверки
владельца, прав записи и reparse points. На POSIX допускай чтение и обход
общих папок без прав записи у посторонних, включая общий native-кэш.
Папка навыка, его helper и vault остаются owner-only. Native bootstrap
проверяй с чистыми и существующими каталогами.
1С ЭДО проверяет общий integrations без смены прав и ограничивает запись
ACL и chmod собственным namespace. Проверяй реальную запись личного состояния
и неизменность разрешений общей папки.
1С ЭДО `download-pdf` использует штатные read-only каталоги и файловый сервис.
Сверяй владельца по обеим схемам. Автоматический выбор требует единственного
PDF в полной выборке. При явном выборе перепроверь схему и UUID вложения.
Проверяй границы PDF и длину до атомарной записи. Сохраняй исходные байты.
Готовое вложение не подтверждает штатную печатную форму или подпись PDF.

Навык «1С:Предприятие» работает через штатный интерфейс веб-клиента.
Сверяй базу, конфигурацию, версию, организацию и видимые команды. Маршрут из
одной базы не становится правилом для другой. Сохранённый пароль привязан к
личному аккаунту и точному адресу публикации. Навык использует локальные
настройки проверенной публикации выбранного аккаунта. Проверяй восстановление
полного пути с языковым каталогом и специальных путей формы и POST. Адрес
подтверждает только проверка пары для точного маршрута. Снимок браузера,
название и комментарий аккаунта для этого недостаточны. Подписанный рецепт 1С ждёт
рабочий экран до пяти минут после подтверждения отправки формы.
Готовность подтверждает видимая, заполненная рабочая область `#mainSurface`.
Слой загрузки и стартовых ошибок `#surface` не подтверждает вход.
Для `loginDiagnostic` сверяй исходный ответ `authenticate`, `wait` и `status`.
Вывод об остановке до ввода при `authentication_required` применим только
к сценарию с обязательными логином и паролем без других факторов.
Подтверждение нажатия не доказывает ответ сервера. Сохраняй неизвестный исход
без повторного ввода и без передачи содержимого страницы.
Для одной базы используй отдельный локальный аккаунт с `singleAccountSession: 'queue'`.
Проверка сохранённой пары не открывает базу. Для явного автовхода сверяй
`open-and-sign-in` с положительным признаком формы. Обычный `navigate`
не вводит пароль. Ручной вход начинай сразу с видимого `setup`.
При `session_queued` продолжай ожидание через `wait`. Не запускай новый вход.
Проверь пять чатов, повторное открытие без перезагрузки, отмену ожидающего
и передачу места только после закрытия владельцем. Очередь хранит порядок
доступа к браузеру. Команды записи и пароль в неё не передаются.
Штатный выход проверь по экрану 1С перед `close`. Завершение серверного сеанса
и освобождение лицензии подтверждай отдельно в администрировании базы.
Штатные файлы в родных форматах, включая MXL, используют receipt исходных
байтов для ответов с `Content-Disposition: attachment`. Этот маршрут не
добавляет сторонних файловых адресов. Навык применяет скачивание к финальной
кнопке после выбора формата в диалоге «Сохранить как».
Подписанные варианты формы
не разрешают повторный ввод после неизвестного результата. В цикле выпуска
проверь разные пути базы, защищённый повторный вход, чтение в headless,
получение штатного файла и выход из своего сеанса после серии действий. Не публикуй
рабочие адреса, данные или артефакты smoke. [Контракт навыка](platform-skills/1c-enterprise/SKILL.md).

Ошибки входа Telegram и исправление факторов на локальной странице следуют
[контракту](docs/telegram-mtproto-message-workflows.md#вход-и-ошибки-локальной-формы):
только fresh human submit, fixed SDK codes, прежняя lease и никакого auth replay.
Локальный счётчик попыток не заменяет исходный срок и ограничения Telegram.

Signed human-input setup uses the existing protected provider login only:
`trelio-secret-setup.json` v2, host >=3.18.0, literal argv and SAME account selector.
It never imports a human session or supplies secrets.
See [setup contract](docs/agent-skill-connections.md#signed-human-input-setup).

Метаданные каталога: [source-поля и catalog-requirements.json](README.md#метаданные-каталога).
В карточках (catalog_title, catalog_description) и подсказках подключения
(connectionLabel) используй публичное имя Fippo. При правке метаданных
сохраняй technical description и body.
Связи между публичными навыками задавай в release.catalogRouting и инструкциях
участников по [контракту каталога](README.md#метаданные-каталога). Для отдельной
операции сохраняй локальный выбор без глобального приоритета. До настройки
аккаунта объясняй выбор в SKILL.md. Проверяй согласованность объявлений и
запрет повторной отправки после неизвестного результата.
Новая публикация задаёт reviewed English `release.routingSummary` в release.json:
12–180 ASCII-символов о возможностях, отдельно от карточки и поисковых слов.

Для UniDraw читай [контракт и живые проверки](platform-skills/unidraw/development/browser-findings.md).
Штатный импорт используется только для создания новой доски в каталоге.
Подготовленные спецификации передавай через signed `parameters.skillInput`.
Правки существующей доски сверяются экспортом, сохранёнными ID и концами
связей. Вставка группы использует штатный HTML-буфер только для скомпилированных
объектов. Выбранный объект сверяется его ссылкой, группа – полным составом и
геометрией из штатного копирования. Управляемый браузер не читает системный
буфер. При сверке после перезагрузки сохраняй ID и относительный порт стрелки,
отделяй кэш вычисленных координат и авторазмер шрифта стикера.
Не повторяй запись после неизвестного исхода. Видимая рамка и
подтверждённое `frame.children` различаются. Реальные ссылки на QA-доски,
выгрузки, снимки и профиль Chrome не входят в публичный исходник.
Редактор запускается в полноценном фоновом сеансе Chrome. Экспорт активирует
видимую кнопку клавишей Enter и различает нажатие, событие Chrome и чтение файла.
При отсутствии события один раз перечитывает ту же доску после перезагрузки.
Шаблон проверяет доступность клика до записи квитанции,
а после возможной записи сохраняет обнаруженный адрес доски для сверки.

Рабочие параметры навыков передавай типизированным вводом. См.
[правила передачи рабочих данных](docs/release-process.md#передача-рабочих-данных).

[Право РФ — открытые источники](platform-skills/pravo-rf-open-sources/SKILL.md)
проверяй без подписки по [сценариям для разработчика](platform-skills/pravo-rf-open-sources/tests/scenarios.md).
Сверяй применимость нормы, исход каждого требования и пределы вывода по копии.
Ответы к заданиям оставляй вне инструкции.

Этот репозиторий содержит только общие provider-инструкции, runtime-код,
синтетические тесты и безопасные инструменты разработки. Корпоративные навыки,
реальные данные компаний, credentials, sessions, application identity и signing
keys сюда не добавляются. Перед правкой прочитай README.md и полный контракт
из references/ затронутого навыка; для релиза – docs/release-process.md.
Для браузерных навыков различай текст страницы и доступные для ввода элементы.
Если обязательный элемент может оказаться вне экрана, используй общий поиск
внутри навыка с перекрытием экранов, свежим кадром и проверкой цели и сеанса
после прокрутки. Тестируй появление после прокрутки и отказ при подмене цели.
Прокручивай только известную область. Поиск необязательного элемента не должен
самопроизвольно сдвигать страницу.

Для Windows/native bootstrap прочитай полный
[windows-native-runtime.md](docs/windows-native-runtime.md). Общий статический
gate обходит все provider-ы; native gate выполняется на реальной Windows.
Личные профили Telegram следуют [контракту карточки](docs/telegram-mtproto-message-workflows.md#карточка-чата).
`chat-info` показывает канал и активные username. Телефон и дата рождения доступны
только через отдельный `profile-details` с явно выбранным полем. Используй одну свежую карточку выбранного аккаунта.

Для Telegram views/reactions, search, folder scope, cursor и context grouping читай полный
[контракт сообщений](docs/telegram-mtproto-message-workflows.md). Обзор всех чатов
использует отдельные проходы закреплённых/обычных диалогов и проверку
метаданных; export cursor продвигается только после возвращённого сообщения.
Обычный exact `read` сохраняет отдельный код для пустого lookup и проверку
identity возвращённой строки по тому же контракту. Причина пустого ответа
остаётся `unknown`; диагностика не открывает автоматический повтор.
Archive scope повторно проверяется до history, включая exact сохранённый ID.
Пассивный `monitor` хранит durable checkpoint отдельно от unread/session TTL;
initial channel `--unread-backfill` freezes the native unread interval, pages
metadata under the pre-history pts, then requires its difference catch-up.
New account hints use `--initial-account-cursor` instead: authenticate the old
account checkpoint date and include messages already read on another device.
Never use it to reset an existing cursor or claim historical edit recovery.
`read-reference` сверяет exact native ID/revision без context/ACK и требует полный текст;
его отказ сохраняет closed category/stage через native resolver и CLI pipes.
Пустой lookup не доказывает удаление; stage не разрешает replay/reset или ACK.
`ack-reference` uses native range coverage, one non-retried write and read-back;
only native host-attested exact incoming refs may cover unread history; own
outgoing rows retain peer/order/end checks but need no incoming coverage. Verify-only reconciles an
unknown result without writing: revalidate account/HMAC and exact native
peer/InputPeer/dialog counter without fetching the historical message body.
Echo its original reference only; edits/deletions never become fresh body-read
proof. Confirm retains current revision/full unread coverage. Generic task/source
read admission never grants ACK.
Host-only owner `reply-reference` reuses SAME send/read-back with native private
peer/owner/revision proof and stdin-only text.
Its additive v2 private payload uses the SAME actual Telethon Markdown parser
and native entities for send and read-only lost-result verification. V1 stays
plain. Test real SDK UTF-16/TextUrl identity on every OS; equal label text with
another URL is not a verified answer, and a negative read never permits replay.
V2 may carry one host-admitted original document through the SAME private pipe:
freeze regular bytes before upload, reject symlink/reparse ancestors, compare
name/size/SHA-256 and stream-check exact provider bytes. One document+caption
(1024 UTF-16) is one send; never split or upload again after an unknown result.
Read-only verification needs no source path and may compare a historical v1
literal body after upgrade; that compatibility flag cannot send a new message.
Explicit monitor presence never forces offline or changes Telegram privacy.
Monitor failures use fixed codes and implementation-selected stages, never
classification by error text. Session contention keeps the native owner lock;
test it with real separate processes/pipes, without a personal session or SDK.

В Windows все обычные варианты Telegram `--file` используют один разбор
длинных путей до обращения к файлу. Проверяй реальное чтение PNG во вложенной
папке и тип отправленной фотографии без изменения политики Windows.
В Telegram `send` и `reply` используют [общие режимы вложений](docs/telegram-mtproto-message-workflows.md#одиночные-фото-и-видео).
Проверяй на настоящем SDK тип медиа, исходные байты документа, поворот
камеры, частоту и размеры кадра после обработки. Используй FFmpeg из
закреплённого wheel. Не меняй файл выбранного автора после согласования.
Сверяй новые режимы с результатом однократной отправки и чтением по ID.

Для [одиночных вложений Telegram](docs/telegram-mtproto-message-workflows.md#загрузка-одного-вложения)
проверяй сбой одного фрагмента и такую же ошибку при публикации через настоящий
SDK с подменой сети. Повтор допустим только для тех же байтов временной части.
Проверяй завершение остальных загрузок при отказе и время перед публикацией.

Telegram `send --delivery-id` supports one immediate own text send under the
existing session lock and send policy. Persist the exact request digest before
MTProto and the returned message ID before read-back. Only read the same ID when
recovering that attempt. Keep unknown attempts without an ID fenced across
process restart. The caller retains the original operation UUID.
See the [send receipt contract](docs/telegram-mtproto-message-workflows.md#квитанции-отправки-текста).
Private chats and basic groups send as the authenticated account. An
immediate text send with a receipt uses native `InputPeerSelf` for channels
and supergroups without calling the alternate-author catalogue. Telegram
checks send permissions and the receipt verifies the actual author.
For an unquoted supergroup `reply --send-as self`, bind the current account
directly to the preview and use `InputPeerSelf` even when the alternate-author
list is unavailable. Keep the one-use approval, exact target and author
read-back. Other explicit selections still use the destination catalogue.
Cleanup cannot erase a verified text receipt.
Test dependency paths from the actual package entrypoint. A venv executable
alone does not establish `doctor.runtimeReady`.

No diagnostic permits login/reset, a cursor change or replay.
First-send `--conversation-reference` uses the SAME provider monitor scope;
no hint failure may replay a positive send. [Contract](docs/agent-skill-connections.md#first-outgoing-routing).
Opaque conversation keys reuse the private cursor HMAC in a separate domain;
mapped reference reads/ACK verify the original key before body/native effects.
Keys correlate account-bound peers, never sender identity or processing authority.
baseline/gap/ACK и отдельный HMAC purpose – в том же контракте сообщений.
Signed `guides` читает страницы из `trelio-instruction-guides.json` без
аккаунта и Python. Классификация `read`, `thread`, `search` и `export`
в подписанном пакете разрешает проверенный следующий интервал в режиме чтения.
Границы неизвестных результатов и отдельный допуск записи сохраняются.
Тест публикации сверяет первую команду каталога с подписанным пакетом:
добавление `--local-account` к `guides` не проходит штатный host.
Просмотры постов возвращаются как nullable `views` из полученного Message:
неизвестное значение не становится нулём, чтение не регистрирует просмотр.
`audience-count` читает число подписчиков/участников из exact live metadata,
без списка людей/истории. Missing/denied count остаётся неизвестным; cached
Channel counter не заменяет `channelFull.participants_count`.
`chat-info` читает bio одного пользователя через exact `users.getFullUser`.
Проверяй переход из `members` по числовому ID через новую клиентскую сессию
того же аккаунта. Отсутствующее поле, явный отказ и сбой сохраняют разные
статусы. [Контракт](docs/telegram-mtproto-message-workflows.md#карточка-чата).
Аналитика каналов и album/forward commands следуют тому же контракту сообщений:
фактический provider period/DC, bounded graphs без tokens и nullable counters.
Bulk preview привязан к account/source/destination/bytes; одноразовый approval
погашается до отправки. Неизвестный/частичный результат не разрешает replay.
`channel_tools.py`, `community_tools.py`, `authoring_tools.py`,
`interaction_tools.py`, `conversation_tools.py`, `inbox_tools.py` и все обязательные guides входят в signed package.
Темы/реакции/опросы/закрепы/admin commands и scheduled bulk следуют тому же
[контракту сообщений](docs/telegram-mtproto-message-workflows.md): exact peer/thread,
own choice, send-as и queue namespace проверяются отдельно. Для первой и последней
реакции нужны два сигнала отсутствия: полное exact сообщение без `reactions` и
пустой вектор свежих обновлений. Обычное чтение сохраняет `null`. Новые metadata
writes используют existing one-use preview journal и post-read, не replay.
Исчезновение pending заявки с первой страницы не доказывает решение; approve
проверяет membership, неполная pagination не доказывает отсутствие.
Черновики – cloud mutations: exact chat/topic, fresh preflight и read-back без
обещания atomic CAS. Замена media замораживает bytes, после upload перечитывает
оригинал и сохраняет caption/entities. Invite lifecycle не ротирует permanent
links; topic lifecycle не удаляет историю. Готовые сценарии чтения сохраняют
coverage и самостоятельную sending authority.
Карточка возможностей использует fresh exact metadata без participant/history
projection. Per-call send-as выбирается из каталога exact destination и входит
в one-use preview; saved default не меняется. Сверку личного автора проверяй
с настоящим Telethon InputPeerSelf, включая предпросмотр ответа с файлом.
Delete требует personally
attributed outgoing, exact single ID и explicit scope; admin permission не
доказывает авторство. Native affected-state и exact absence проверяются вместе.
Цитата сверяется с полным оригиналом по UTF-16 offset; series парсится один раз,
сохраняет entities и останавливается после uncertain части без replay. Личные
archive/mute writes выбирают один own dialog, сохраняют прочие настройки и
проверяют fresh state; inherited mute не означает включённые уведомления.
Native DialogFolder исключается по constructor до чтения peer/folder metadata:
сводная строка архива не является чатовой принадлежностью либо history target.

Inbox reads сохраняют общий лимит и partial coverage; cloud drafts по умолчанию
возвращают metadata. Folder writes сохраняют полную native definition, shared/unknown
типы закрыты; mark-read имеет exact message boundary и отдельное согласование.
Личная unread mark не отменяет receipts. Safe diagnostics не выводят provider text
и не ослабляют unknown outcome/no-replay; новые parser leaves не открывают task ACL.

Telegram `channel-create` отделяет one-use approval от долговечной квитанции.
UUID исходного поручения и native channel ID сохраняются в выбранном аккаунте.
Повтор настройки использует тот же ID, создание без native подтверждения не
повторяется. Публичный username назначается после подготовки канала. Пригласительная
ссылка возвращается по явному запросу и не сохраняется в квитанции.
Контракт — [создание каналов](docs/telegram-mtproto-message-workflows.md#создание-и-настройка-канала).

Telegram `group-create`/`member-add` используют прежний one-use journal, native
creation evidence и exact membership read-back; missing invitees не разрешают
повтор создания. Local account remove сохраняет session lock/tombstone и не
удаляет Telegram account. Перед lock/traversal/unlink очистка проверяет все
ancestors, включая Windows junction/reparse points.

Параллельные чаты/private skills используют [общий runtime-контракт](docs/agent-skill-connections.md#parallel-skill-sessions): отдельный live owner, общий auth/CAS, resource queue без replay. Алгоритмы не копируются в provider.
Браузеры разных чатов работают параллельно по умолчанию. Только явный выбор навыка включает очередь. Проверяй одновременный запуск и сохранение входа при закрытии соседнего чата.
Диагноз сохранения профиля даёт только host. При правке assist проверяй передачу ошибки и после подтверждения stop, включая завершившийся процесс.
1С ЭДО и ВК Реклама используют signed account resource policy: HTTP reads могут менять access state/OAuth cache, а прежние receipt/recovery fences сохраняются. Stateless mail reads остаются параллельными без общего invocation mutex.
Windows owner roots и atomic temp files проверяются native helpers также за MAX_PATH; exact SID/DACL и reparse guards сохраняются.

Для нескольких личных аккаунтов читай [общий контракт](docs/agent-skill-connections.md#общий-каталог-личных-аккаунтов): каталог и company bindings принадлежат host, protected storage и вход – provider-у.
[MAX](docs/max-web-agent-skill.md#identity-и-запуск) и
[Telegram Web](docs/telegram-web-agent-skill.md#вход) без legacy connection
возвращают пустой импорт до файловой системы. После выбора аккаунта CLI и
assist используют точную host-привязку, импортированный профиль остаётся по
старому providerRef. Проверяй cold import и запуск выбранного аккаунта реальным
CLI. MAX, Telegram Web, Apple Calendar и Audio Transcription сверяют физический
entrypoint для запуска через симлинк/junction, сохраняя инертный module import.
Telegram legacy import и выбранный личный account допускают отсутствие старого
company connection по тому же контракту; проверяй настоящий isolated CLI до/после выбора.
В MAX для сверки после прерывания подписаны только `guides` и пассивный
`read` с обычной защитой read receipts. Изменение этого списка требует проверки
реального parser и эффекта команды.
Для WhatsApp discovery, recency, date-only поиска, coverage и browser fallback
читай [контракт WhatsApp](docs/whatsapp-web-agent-skill.md#поиск-последней-переписки).
WhatsApp без legacy connection возвращает пустой импорт до файловой системы.
После host selection аккаунт запускается с прежним UUID/providerRef и live
company/member binding. Проверяй importer и выбранный аккаунт через настоящий CLI.
Диагностика WhatsApp сохраняет только numeric disconnect, закрытые network enums и признаки этапов очереди;
terminal wait и doctor после cleanup сохраняют причину без raw SDK error/packets.
Перед протокольным socket WhatsApp читает текущую ревизию публичного service
worker через Baileys, даже для сохранённой привязки. Запрос ограничен по времени,
не передаёт данные аккаунта и отменяется при stop. При недоступной ревизии
действует default SDK. После чтения перепроверь исходный permit и поколение
socket. Регрессия сохраняет привязку и пределы reconnect.
Протокольный `mark-read` использует тот же [контракт WhatsApp](docs/whatsapp-web-agent-skill.md#чтение-и-изменения):
один точный чат, граница в preview, durable claim и отдельная проверка счётчика
на телефоне. Пассивное чтение сохраняет unread, `read-only` блокирует изменение.
Для управления локальными сессиями WhatsApp, Госуслуг, Т-Банка, ГАС,
MAX и Telegram Web используй API подписанного хоста от 3.58.0 через
`TRELIO_BROWSER_SESSION_MODULE_URL`. Хост открывает новое соединение
для каждой команды. В ожидании допускается повтор только `status` той же
сессии при потере связи до ответа. Завершение, выбор действия и проверка
полномочий остаются в навыке. Внешний клиент Playwright без хоста вызывает
только `authorization-permit` у нативного процесса. Никогда не загружай
код по пути из пакета собеседника. Для [общего теста](platform-skills/tools/session-wait.test.mjs)
размести исходники хоста из `public-source.yml` в `_contracts/agent-workspaces-runtime`.
Проверяй обрыв, чужую сессию и однократное исполнение действий.
Для `watch` WhatsApp соблюдай [контракт подписок](docs/whatsapp-web-agent-skill.md#пассивные-подписки).
Только связанное устройство Baileys, без QR или перехода в браузер при опросе.
Сохраняй общую блокировку аккаунта, шифрованную позицию, явные удаления и
проверку точной ревизии. На Windows открыты только нужные для подписок чтения.
Нативный тест `passive-messages.test.mjs` запускай из корня с CI-пином хоста.
Для чтения приватного состояния в обоих маршрутах CI ставь зависимости
хоста из его lock-файла. При выпуске их включает сборщик хоста.
После `stop` проверь продолжение с прежней позиции без временного результата
`resolve` и после вытеснения диалога из кеша. Явное удаление чата по-прежнему
аннулирует позицию. Проверь пустой опрос и однократную выдачу нового входящего.
При обрыве первого локального запроса `status` проверь, что опрос дожидается
готовности того же процесса в исходный срок. Потеря ответа на команду
чтения или изменения не разрешает автоматически повторить саму команду.
При изменениях синхронизации проверь первое и вложенное уведомления об очереди,
позднее уведомление после запроса, отказ или таймаут активации, повторные
опросы одного соединения, несколько страниц с уведомлением и без него,
ошибку запроса следующей страницы, нулевую очередь, служебные события без
`messages.upsert`, задержку расшифровки и удаление сообщения. Состояние
`ready` подтверждает соединение. Для начала чтения отдельно нужны завершение
доставки накопленных событий и обработка очереди. При неполной истории
не сдвигай позицию и не сбрасывай привязку. В диагностику передавай только
код ожидания и разрешённые признаки этапов текущего соединения без идентификаторов,
содержимого пакетов и исходных ошибок SDK.
Protocol DNS recovery – только exact публичный endpoint, bounded DoH и обычный TLS;
system settings, other hosts, auth/mutation retries не расширяются.
Для VK Рекламы читай полный [workflow](platform-skills/vk-ads/references/workflow.md)
и [security](platform-skills/vk-ads/references/security.md): paused creation,
scoped планы, persisted receipts, read-back и запрет replay неизвестной записи.
Спецификацию `plan` передавай через signed `parameters.skillInput` по workflow.
POST/PUT и структуру групп нельзя менять как fallback после ошибки API.
Единственный fallback – отдельный signed навык `vk` по
[контракту перехода](platform-skills/vk-ads/references/workflow.md#fallback-vk);
прямой браузер запрещён даже для чтения, а unknown-write fence сохраняется.
Status-only recovery existing parent следует
[узкому контракту](platform-skills/vk-ads/references/status-recovery.md):
независимая launch authority, полный fresh tree/caps/dates review, один новый
dispatch active после optimistic preflight, persisted claim до сети. Outcome
первого HTTP запроса остаётся unknown; только полный read-back разрешает
связанный fence. Create, mixed patch, другие unknown и второй recovery закрыты;
GET-only reconcile новой операции не отправляет повторную запись.
VK read-back принимает campaigns как response alias ad_groups; недостающие
child IDs читает лишь под известным созданным родителем, проверяя его связь,
полные scalar значения и однозначность. Новый POST и поиск по имени запрещены.
Справочники VK используют штатный размер страницы своего endpoint, а не
campaign-list limit=200; одна страница не означает полный каталог.
VK receipts сохраняют bounded HTTP/field-code diagnostics без raw response и
credentials; вложенные path/code проходят тот же bounded projection и
повторную проверку у receipt boundary. Обход только fields/items/errors,
без message/body; причина отказа не разрешает повтор записи или fallback.
HTTP requestStage различает только oauth_token/advertising_api и задаётся
веткой запроса, не ответом VK; неизвестная причина/старый receipt не угадываются.
OAuth refresh сохраняется зашифрованно и обновляется под account lock до GET;
readiness failure не теряет выданную пару. Ошибка refresh не разрешает mint
fallback/массовый revoke. Причины – закрытые документированные codes, не message;
один403 не подтверждает token-limit, утраченный refresh не восстанавливается догадкой.
Точный token_limit_exceeded распознаётся только в OAuth-ответе; код не открывает
token/delete, mint fallback или reset. Username/user_id выбирают пользователя,
не один токен/устройство; граница client_id и другие потребители требуют проверки.
Отдельное решение на все grants пользователя допускает только reviewed
[auth recovery](platform-skills/vk-ads/references/auth-recovery.md): один revoke,
одна initial выдача, encrypted pair до GET, durable unknown-fence. Ни reset,
ни configure/обычный auth не обходят pending recovery; это не per-device revoke.
Новый max_goals проверяет дневной бюджет либо общий бюджет с конечной датой;
частичный update и package-specific availability не заменяются догадкой.
Read-back mismatch сообщает только static field identity без сравниваемых
значений; подробность diagnostic не снимает unresolved-write fence.
Для targetings.sex и targetings.geo.local_geo.loc_type допускается смена
порядка уникальных male/female и home/work при read-back и before/preflight.
Direct content flags известных image/video roles также сравниваются как наборы
уникальных известных autogen flags по [контракту](platform-skills/vk-ads/references/security.md).
Roles/IDs/variants/types и неизвестные/nested flags остаются exact; завершение
генерации новых variants является реальным изменением и требует fresh plan.
Состав, duplicates, неизвестные значения, остальные массивы и полный
optimistic snapshot остаются exact. Только пустой targetings.segments и
отсутствующий ключ segments эквивалентны после очистки фильтра; null, другие
типы, непустой массив и отсутствующие остальные ключи не нормализуются.
Диагностика аудиторий/размещений следует [контракту](platform-skills/vk-ads/references/diagnostics.md):
Faststat читает только рекламные objects через fixed v3 GET: groups использует
документированный campaigns path, без fallback. До 20 ID/60 значений; missing
не заполняется нулями. Форма/свежесть/нефильтрованный трафик различаются.
delivering не подтверждает показ; uniques.reach устарел. ProjectionTargetings
не описывает segments, поэтому прогноз широкой аудитории не заменяет ретаргетинг.
source metadata повторно проецируется без users/upload history/идентификаторов
людей; nested segments не обходятся рекурсивно. Карта pads не доказывает
фактическую дистрибуцию. Missing count/неизвестные IDs остаются явными.
Source counter id и internal relation id различаются; priced_goal сверяется
с condition:substr, а не display name. Родительская цель не становится
предполагаемой effective целью группы. Отсутствующее поле priced_goal – пробел
чтения, не пустая настройка. Не возвращённое дерево не скрывает независимые
имена площадок; partial coverage остаётся явным. Недокументированные device/pad breakdowns
не заменяются totals и не угадываются. Existing group/banner plan/apply writes
не объявляются read-only из-за добавления диагностических команд.
Counter relation lookup использует scalar params.source_id → Counter.counter_id
в полном уникальном каталоге; relation.object_id и Counter.id не взаимозаменяемы.
RemarketingCounters имеет документированный непагинированный items без count:
один bounded GET без offset/limit, с проверкой IDs, обрезания и неожиданной
пагинации. Generic collection остальных ресурсов не ослабляется. Exact --id
регистрации выбирается из того же каталога, не подставляется в URL counter_id.
Missing/partial/ambiguous metadata остаются явными. Пустой goal_id не получает
угаданную pageView-семантику; полнота проекции полей не подтверждает её смысл.
Ограничения частоты читаются по uniq_shows_limit/uniq_shows_period и
banner_uniq_shows_limit; поле frequency не подставляется вместо контракта AdGroup.
Search phrase rules читаются по explicit params.source_id, не внутреннему
object_id/названию. Положительные и stop-фразы остаются per-phrase; unknown
параметры, bare expires unit и expansion не интерпретируются. Metadata snapshot
проверяется повторно, CSV/error lines не читаются; bounds и partial coverage
сохраняются по диагностическому контракту.
Общие stop_phrases источника и per-phrase stops не смешиваются; root поле
проецируется отдельно и сверяется с declared count. Empty per-phrase rows
не доказывают отсутствие общих исключений; missing/unknown/bounded coverage
сохраняет явное состояние без title inference или нового угаданного endpoint.
Audience/goal writes следуют [управлению](platform-skills/vk-ads/references/audience-management.md):
closed specs, complete parent snapshot, safe projection/opaque params digest,
один dispatch и GET-only recovery. Source IDs/goal IDs не выбираются по имени;
async deletion/403/partial list не превращаются в verified absence. Потерянный
create ID не угадывается. Hosted VK entrypoint регистрирует все отдельные
diagnostics/audience regression suites на каждой обязательной OS.
VK-сообщество разрешается только по exact public id/shortname из рекламного
справочника. `remarketing_vk_group.params.source_id` равен публичному
RemarketingVkGroup.object_id, не внутреннему id источника. relation.object_id
остаётся opaque ссылкой вложенного объекта. Diagnostic source lookup идёт по
scalar params.source_id
через полный уникальный каталог; ID/имя не подставляются при его отсутствии.
Регистрация/удаление источника используют тот же scoped journal; неполный
каталог не доказывает
отсутствие/удаление. Loading и неизвестный размер не становятся готовностью
рекламы; live совместимость нового endpoint проверяется отдельно от fixtures.
Lookup разделяет bounded сканирование и preview: exact resolved сохраняется
за пределами первых 20 кандидатов, весь ответ до 14 000 bytes. Полнота поиска
не подменяется сокращением показанного списка и наоборот.
VK Windows storage использует прямые Framework APIs и один bootstrap всех
каталогов с полными guards. Bounded watchdog и safe stages из security-контракта
не включают private paths, packets или native stderr.
Windows cold-cache bootstrap WhatsApp также использует прямые Framework APIs
без filesystem module discovery; owner/DACL до компиляции остаются обязательными.
Native regression stages показывают только fixed names, не paths или pipe data.
Для факсимиле читай [контракт](platform-skills/document-facsimile/references/workflow.md):
один account на вариант подписи, обязательное ФИО, локальный PNG, atomic CAS,
отдельное основание применения и визуальная проверка итогового документа.
Из выбранного локального PNG агент настраивает факсимиле без формы; свободный
комментарий формы завершает штатным host account update с read-back, без второй
provider-копии и без повторного сохранения PNG после catalogue conflict.

Локальная расшифровка следует [контракту](platform-skills/audio-transcription/references/workflow.md):
план установки до сети, автоматическая подготовка закреплённых model/runtime bytes,
проверка SHA-256 перед загрузкой весов, закрытое локальное хранение.
Вероятный русский из контекста – GigaAM-v4 через Sherpa-ONNX без вопроса. Английский,
автоопределение, другие языки и обоснованная повторная попытка – Whisper Small.
У каждой модели свой план установки. Resume держит модель/ревизию/язык,
включая старый v3. Повтор с другой моделью создаёт отдельную job.
Выход содержит raw text выбранной модели без обязательного редактирования.
Отдельно запрошенное оформление сохраняет исходник и последовательность слов.
Обычный `start` добавляет локальные реплики с анонимными метками в отдельные
файлы. `--diarization off` по запросу пропускает
разметку и её установку. Сохраняй исходный текст и общие PCM samples.
Resume хранит выбор задания, восстанавливает состояние
говорящих с начала записи и переиспользует сохранённый ASR. Установку и native
проверки см. в [контракте разметки](platform-skills/audio-transcription/references/workflow.md#разметка-по-говорящим).
Старые job другой модели не продолжаются новым decoder-ом; mismatch проверяют
Node launcher и Python worker до inference, без изменения сохранённых результатов.
Потоковый decoder сохраняет все samples; cursor продвигается после durable
segment. Resume не теряет cancellation нового run и не меняет исходник.
Проверяй совпадение с Audio2TXT по тексту, таймкодам, репликам и говорящим.
При перебиваниях общий движок повторно распознаёт разделённые голоса.
В итоговых репликах могут появиться слова, отсутствовавшие в исходном проходе.
На границе предложений проверяй короткое первое слово без метки, ответ
собеседника и пересечение с активным голосом. Восстановление метки влияет
только на размеченные реплики, исходные слова, таймкоды и активность хранятся отдельно.
Перед `interrupted` перечитывай terminal snapshot того же job/run после
потери PID; исчезновение процесса само по себе не доказывает прерывание.
CAF проверяется через обычный CLI с расширениями `.caf` и `.m4a`.
Подсказка о встрече доступна после полной обычной ASR job. Право сохранения
определяет исходный запрос и сценарий встреч Trelio. См. [результат ASR](platform-skills/audio-transcription/references/workflow-source.md#результат-и-ограничения).
Обязательны нативные first-install/inference gates на всех заявленных OS;
синтетический decoder не заменяет проверку настоящей официальной модели.
The signed guide manifest points to all three ordered ASR guide pages. The
ordinary diagnostic CLI lists those same bytes without preparing model state.
The package regression checks the index links and the catalogue continuation
so opening only the first page cannot silently replace the complete guide.
Fresh host-source reads may reuse complete, byte-identical original/model results
inside the SAME private scratch root; never borrow an old grant or decoder claim.
Conflicts, incomplete jobs and current unknown starts remain fail-closed. See the
workflow's completed-result recovery and native reuse regressions.
First authorized use prepares the fixed signed environment without an owner question; offline doctor stays read-only. One durable setup dispatch is separate from the SAME private source/inference binding; unknown is status-only. No Telegram quota/new task. Native cold-install/inference/reparse/file-integrity gates are mandatory. Atomic progress rotation is pending only; original/final identity and ACL refusals stay strict.
Windows first-install проверяется без ambient `PROCESSOR_*`, как после signed
host: provider сам задаёт архитектуру поддерживаемого managed Python.
Python and npm cold bootstrap use the [shared dependency mirror](docs/dependency-mirror.md)
after a terminal package-origin transport failure. Preserve the original
dependency graph, download hashes, private state and bounded deadline.
Integrity, TLS verification, authorization and unknown process exits stay closed.
Publish exact static mirror bytes before signing a consumer release. Verify real
empty caches with package registries blocked for the test process only.
GigaAM v3 and v4 use fixed digest-addressed Trelio mirrors only after upstream
unavailability, with ONE deadline and unchanged full size/SHA checks. Integrity,
origin, range, ACL and authorization errors never fail over; see ASR workflow.
Native ASR gates use the SAME full hash-pinned upstream public speech from the
development-only fixture, never package it or replace actual model inference.
Its scoped binary Git attribute preserves exact bytes against inherited EOL conversion.
Windows source refusal exposes only a closed verification stage, never path/SID/ACL or repair authority.
File default-owner admission derives from the current OS token and requires a protected user-owned private parent; foreign ACL/owner and directories remain strict. No blanket admin exception or repair.

Канонический main остаётся чистым. Новая работа выполняется в отдельном
физическом worktree и ветке codex/* от свежего origin/main. Перед правкой:
git fetch --prune origin, git status -sb, сравнение HEAD с upstream.
Не перезаписывай чужие изменения и не дели node_modules между worktree.

Для проверки движения иска и выбора канала обращения в ГАС читай обязательный раздел
[проверки статуса](platform-skills/gas-pravosudie/scripts/instruction-guides/part-02.md#проверка-статуса)
и его [forward-сценарии](platform-skills/gas-pravosudie/tests/status-check-scenarios.md).
При изменении этого раздела сверяй полную проверку с письмами и вложениями
в Госпочте и узкую проверку одного источника без обращения к остальным.
Для подготовки судебного комплекта читай обязательную
[проверку требований и подтверждений](platform-skills/gas-pravosudie/scripts/instruction-guides/part-03.md#проверка-процессуальной-комплектности)
и её [forward-сценарии](platform-skills/gas-pravosudie/tests/document-preparation-scenarios.md).
[Форму подачи и вид подписи](platform-skills/gas-pravosudie/scripts/instruction-guides/part-03.md#выбор-формы-подачи-и-подписи)
проверяй до Госключа. Для обращения предпочитай доступное факсимиле по правилам
навыка. Если его нет, предложи подготовить факсимиле или скан с собственноручной подписью.

Комментируй неочевидные инварианты, права, состояния, retries и восстановление.

Для [Booking.com](platform-skills/booking-web/SKILL.md) используй тот же
браузерный API, что у Авито. Хост от 3.40.13 поддерживает выбор по индексу
и подписи в списке. Разделяй гостевой просмотр и вход в личный аккаунт.
Ссылки с параметрами поездки передавай целиком через `skillInput`.
При точном чтении публичной карточки проверяй адрес каждой части, в том
числе после холодного запуска. Проверки пакета идут на локальном адаптере.
Проверяй ошибки через `executeBooking` и упакованный CLI. Передача ввода
браузеру не доказывает отправку. После потери ответа нужна сверка без повтора.
Перед выпуском проверь на сайте поиск, условия тарифа и восстановление входа
по [сценариям проверки](platform-skills/booking-web/development/browser-smoke.md).

Для Avito, включая диалоги и ограничения первого контакта, читай
[визуальный контракт](platform-skills/avito/references/workflow.md),
[вложения и голосовые](platform-skills/avito/references/attachments.md)
и [защиту сессии](platform-skills/avito/references/security.md). Только
host bounded text/image/input API, без прямого HTTP, DOM/AX-дерева, code extraction
или fallback. Локальный fixed link router может обработать href exact click
для same-tab навигации; модель не получает код или DOM. Active private profile
и stopped AEAD archive различаются; crash не перезаписывает durable snapshot.
Private Cookie API host сохраняет session-only overlay в том же AEAD snapshot;
MCP его не возвращает. Explicit logout не восстанавливается, legacy snapshot
не требует сброса входа; restore выполняется до provider navigation.
Закрытие окна и «готово» сохраняют попытку в OS-protected snapshot;
`saved_unverified` требует визуальной проверки кабинета. Native совместимость
host проверяется отдельно на macOS, Windows и Linux до публичного выпуска.
Подписанный `read-listing` для квартиры сверяет точный адрес отрисованной
страницы до и после чтения.
Первый host account flow Avito обязан проходить реальный packaged
`__trelio_accounts_import`: отсутствие legacy store даёт пустой bounded envelope
без native/browser/credential IO, не ошибку и не сброс существующих snapshots.
Обычная команда `guides` отдаёт все три signed части в порядке чтения.
Packaged CLI test сверяет точные файлы, размеры, SHA-256 и лимит 24 КиБ
для каждой части: превышение в любой части блокирует весь ответ.
Avito minimum host >=3.17.0 включает исходящие через signed `fileUploads` и
native chooser с frozen originals: [контракт](platform-skills/avito/references/attachments.md#исходящие-вложения).
Проверка первого входящего ответа и поручения на передачу остаётся обязательной;
допустимые форматы определяет Авито, unknown outcome не разрешает replay.
Документы выбираются только через «Отправить файл», не через фото/видео.
Отсутствие control и статус подтверждения профиля проверяются раздельно;
входящий DOCX не доказывает право текущего аккаунта на отправку документов.
Голосовые используют отдельный signed `audioDownloads`/API marker и
host >=3.28.3 для аудио; минимум всего пакета в release/doctor должен совпадать. Команда
`download-audio`: [контракт](platform-skills/avito/references/attachments.md#голосовое-в-диалоге).
Native player/blob original не заменять обычным play, system recording или HTTP.
После получения – отдельный доступный local ASR с его штатной подготовкой;
неподдержанный host/плеер не означает общий запрет Авито на аудио.
Bounded входящие вложения идут через browser
stream/local receipt, без URL/body в MCP и без popup focus; обычный navigate
файлов остаётся запрещённым. Также сохраняются безопасные headerless HTTP redirects,
text-first, pacing и лимит пяти вкладок;
старый долгоживущий bridge обновляется через signed admission до browser IO.
Диагностический minimum provider должен совпадать с release.json. Новые поиски
проходят submit-search/search-ready: тот же completion-based интервал 2–15с
с зачётом размышлений; обычное чтение и открытие источника не задерживаются.
Пять вкладок за browser lifetime, close при завершении; overflow onCreated
не обещает предотвратить transient появление popup.
ВКонтакте следует отдельным [workflow](platform-skills/vk/references/workflow.md)
и [security](platform-skills/vk/references/security.md) на том же visual host API.
Проверенный вход обязателен до рабочих действий; гостевой режим не поддерживается.
Переходы по ссылкам и файловые команды используют стандартный HTTP(S)-режим
Chromium Trelio. Разделы VK выбираются по задаче. При техническом отказе
конкретного control укажи наблюдаемую причину.
vk-ads и его credentials остаются отдельно. Перед записью сверяются account,
автор (профиль/сообщество), получатель и текст. Чтение диалога не обещает passive
PEEK, а synthetic dispatch не доказывает live VK compatibility.
Исходящие файлы VK требуют host >=3.17.0: signed `fileUploads`, native chooser
и frozen originals по [контракту](platform-skills/vk/references/uploads.md).
Для старых host версий сохраняй файловые origins `psv4.userapi.com` и
`psv4.vkuserphoto.ru`, включая редирект расшифровок звонков.
Сохраняй исходные байты явно выданных вложений и закрытый этап
отказа по [контракту](platform-skills/vk/references/security.md).
Форматы не запрещаются; source/его ACL не меняются, input не повторяется.
Изменение поведения одновременно обновляет контракт и содержательные тесты.
Google (`google-ai-search`) использует [контракт навыка](platform-skills/google-ai-search/SKILL.md).
Обычная выдача и AI Mode идут через подписанный Chromium Trelio. Первый запрос
выдачи и уточнения AI используют один `submit` общего worker. Неизвестная
отправка блокирует оба режима до наблюдения точного результата.
Обычный гостевой поиск не требует личного аккаунта. Рабочий текст передавай
через typed input, AI Mode после `g.ai` подтверждай по наблюдаемому UI.
Live smoke проверяет выдачу, Web, источники и два хода в одной AI-беседе.
Account/history/session-параметры непубличны.
Ozon (`ozon-buyer-search`) использует [контракт покупателя](platform-skills/ozon-buyer-search/SKILL.md).
Гость читает публичную витрину, адреса и заказы используют выбранный личный
профиль. Ссылку на заказ и рабочий текст передавай через typed input. Ручная
проверка сохраняет профиль и lease. Не распространяй buyer команды на Seller.
Проверяй карточку, отзывы, выбранное место доставки и личное чтение. Отдельная
mutation требует прямого поручения и проверки исхода перед повтором.
Google Календарь (`google-calendar-web`) использует [свой контракт](platform-skills/google-calendar-web/SKILL.md):
signed visual runtime Trelio со скрытой работой и видимым human setup; Browser Codex
и retired API skill не подставляются. Recipes используют semantic labels и
private fieldCheckPolicy comparisons, не значения полей/DOM/saved coordinates.
Пакет требует host 3.35.0 для чтения двух частей `guides` из подписанного
манифеста до выбора аккаунта. Рабочие команды используют прежние
presentation/semantic/form-checks/manual-completion API.
Автозакрытие использует signed exact-origin UI evidence и общий stopped-profile save;
не читает поля входа и не снимает gate при неизвестной странице или challenge.
Shared host отключает browser-level sign-in. Общий browser recovery и unknown-write
read-back сохраняются; live события проверяются только в разрешённом scope.
После единственного Save create/move наблюдают сетку того же аккаунта до
появления целевого события. При междневном переносе допустима подтверждённая
полным чтением исходной даты потеря прежнего слота. Затем заново открывают
целевой день и exact карточку. Одна видимая сетка без доступного Save не
разрешает навигацию: host может скрыть отключённую кнопку. Unknown сохраняет
запрет повтора; `manual_control_active` не доказывает запрос входа.
Карточка проверяется по полной метке события или её собственной дате и времени;
перед переносом и удалением исходные поля отдельно сверяются в редакторе.
После Delete полный текущий день должен показать отсутствие цели до перехода
к проверке сохранённого дня и Корзины.
Task-политика Google Календаря допускает чтение и проверяемые create/move
recipes. Delete, координатный ввод, disconnect и обычный setup закрыты.
Human login открывается только из signed accountSetup для точного уже
созданного managed аккаунта; штатный UI read-back отдельно подтверждает вход.
Google Диск, Документы, Таблицы и Презентации (`google-editors-web`) используют отдельное личное
подключение, signed headless Chromium и визуальное продолжение в той же сессии.
При переходе на страницу входа Диска отличай готовность Chromium от входа
в аккаунт. После отказа проверки адреса списка используй заголовок текущей
страницы только для диагностики входа. При `setup` проверяй ссылку аккаунта
на «Моём диске». Открытую рабочую вкладку оставляй на месте. Первый вход и
подтверждённая страница входа открывают окно. Данные и действия требуют проверенной цели.
Готовые сценарии поддерживай для повседневных операций и пакетных правок с
точной сверкой. Для редких вариантов используй общие команды того же браузера
и фиксируй проверенный маршрут и результат в матрице.
Для защищённого JSON сверяй каталог с `trelio-skill-input.json` собранного
пакета. Хост принимает до 16 префиксов и сам добавляет `--input-stdin`.
В CLI Google 2.x точечные правки Документов и Таблиц идут через `edit` и имя
подкоманды отдельным аргументом. При переносе вызовов из 1.x меняется только
массив аргументов, JSON остаётся в `parameters.skillInput`. Этот префикс
доступен только интерактивно.
Видимый признак «Доступно только вам» читай по точной кнопке в нативном
редакторе. Подписанная проверка связывает наблюдение с точным файлом.
Представляй результат как видимую аудиторию, адресные роли требуют панели доступа.
`view: "general_access"` открывает «Поделиться» на том же ID и читает
согласованные заголовок, секцию и активный режим целого видимого диалога.
После `controlMatch` отправляй только `frameId`, `x` и `y`. Хост повторно
сверяет найденный элемент. Для обычного кадра панели передавай `expectedButtonLabel`.
Если диалог виден только на снимке, агент читает «Общий доступ» в той же
сессии после сверки файла и вкладки. Подпись кнопки не подтверждает, можно
ли найти файл в интернете. Визуальное чтение не подтверждает запись.
Список адресатов и источник прав по этому режиму не определяются.
`share-drive-file` и `verify-drive-share` используют исходный диалог
точного редактора или просмотрщика Диска. При потере ответа перечитай
тот же файл и сравни список адресатов с состоянием до записи.
`remove-public-link-access {url}` подтверждает отсутствие публичного общего
доступа, когда точный нативный файл показывает «Доступно только вам», а свежий
диалог подтверждает «Ограниченный доступ». Сама команда права не меняет.
Для активной ссылки используй `edit restrict-drive-link` по прямому поручению
для собственного файла в корне «Моего диска». Сверь ID строки, владельца,
источник права на самом файле и остальные права до и после одного выбора.
При пустом диалоге до записи продолжай по снимку в той же сессии. Этапы
`drive_link_visual_review` и `drive_share_visual_review` оставляют диалог открытым.
При неопределённом исходе только перечитай.
Права папки, адресные права и публикацию не затрагивай.
После сверки возможной записи `open-manual` по просьбе пользователя открывает
точную ссылку в видимом Chromium выбранного аккаунта через общий ручной режим.
После возврата управления перечитай тот же файл. В гостевом режиме ручное окно не открывается.
Признаки меню «Файл», «Правка» и «Скачать» принадлежат навыку. Передавай их
через общий `controlMatch` в рантайм с этой возможностью. Выбирай формат по
видимому обозначению и сверяй точный объект по результату штатной выгрузки.
Выравнивание Таблиц использует отдельное меню нужной оси. Сверяй эту ось
в каждой целевой ячейке и сохраняй другую ось и остальное оформление.
Сверка после вставки в Таблицах сохраняет структурную диагностику Chromium.
После возможной записи исход `unknown` требует проверки того же диапазона.
При чтении TXT всех вкладок подтверждай область в штатном диалоге. Страницы
сохраняют эту область и используют смещения в общей выгрузке.
Параметры коннектора для чтения текста при отсутствии селектора включают все
вкладки. Для указанной простой вкладки нативные границы UTF-16 выдаются после
сверки TXT и DOCX. При сложной структуре возвращай текст с курсором выгрузки.
Для `read-document-structure` с `document_id` или `document_url` и `view: "text"`
выдавай целые абзацы с нативным ID вкладки и границами UTF-16. При обходе
вкладок каждый отсчёт начинается с 1, курсор считает абзацы по всему документу.
Для `title` требуется узнаваемый суффикс редактора. Признак `isListItem`
выводи по единственному явно заданному `w:numId`. Ноль отменяет нумерацию.
При отсутствии прямого признака список может задаваться стилем.
Форма `url` сохраняет локальные смещения DOCX.
Для таблиц в Google Документах параметры коннектора с точной вкладкой
используют её DOCX. Если вкладка опущена, подтверждай «Все вкладки» в том же
диалоге. Общий DOCX задаёт порядок таблиц без привязки к нативным ID вкладок.
`get-document` читает `documentId`, видимый `title` и `tabs(tabProperties(tabId))`.
Без селектора вложенные маски `tabs`, поиск текста и диапазон абзаца используют
подписанное наблюдение всего раскрытого дерева, включая вложенные вкладки.
Активный ID должен совпасть с адресом браузера. По каждому нативному ID
границы абзацев сверяй по TXT и DOCX той же вкладки. После обхода проверяй
тот же порядок и исходный выбор. Для верхнего `body` требуется явная вкладка.
При неполном дереве сохрани ошибку `document_tab_inventory`. Для ручной
сверки верни в `reference` адрес текущей вкладки из проверенного наблюдения,
если выбор в дереве ему не противоречит. Агент сверяет единственную вкладку
по полностью видимой раскрытой панели и адресу того же Документа. Чтение по
этой ссылке сохраняет область `current`. Не подставляй ID по умолчанию.
Для `paragraph.elements`
допускается один однородный фрагмент с тем же стилем завершающего знака.
Для `paragraph.paragraphStyle` подтверди нативный MIME по панели Диска того
же ID и вернись к запрошенной вкладке. Именованный стиль сопоставляй с
единственным встроенным определением связанной части DOCX, используемым
абзацем. Для отсутствующего `pStyle` сверяй объявленный `Normal` по
умолчанию. Прямые поля возвращай из тех же свойств абзаца.
Результат отмечает фактический `documentTabScope`. Полную маску, сложные
блоки и нативное разбиение нескольких фрагментов не восстанавливай из DOCX.
`get-document` читает `documentStyle.documentFormat.documentMode` в меню
«Вид» выбранной вкладки. Без селектора верхнее поле относится к первой
вкладке по нативному дереву. Для каждой вкладки используй вложенную маску
с её ID. Ширину текста и предпросмотр не переключай.
История версий открывается для целого файла. Курсор привязан к браузерной
сессии, ID файла и порядку карточек. Ссылки на карточки принадлежат навыку.
По `fileId` выбирай историю редактора или обычного файла только после проверки
типа и ID на странице штатного перехода.
Даты и авторы берутся из панели Google в исходном отображении.
Выбор версии сверяет префикс карточек и позицию по свежему кадру, затем
проверяет отметку выбора. Команда оставляет редактор в истории той же версии.
В истории Таблиц включает показ неизменённых строк, если флажок доступен.
Копирование версии открывает меню выбранной карточки и сверяет папку «Мой диск»,
имя и выключенный перенос доступа в свежем диалоге перед одним сохранением.
После потери окна ищи уникальное временное имя и проверяй отдельный ID копии.
При чтении Google Документа по прямой ссылке сначала явно выбирается guest
через `--local-guest`. С версии навыка 1.4.2 требуется host 3.40.34+ с общим
контрактом `document-reference/v2`. Правила `tab`, `gid` и `slide` задаёт
сам навык. При запросе доступа агент может
пассивно проверить привязанные аккаунты в компании по той же ссылке, сохраняя
явный выбор пользователя. Если Google открывает документ без пункта «Скачать»,
чтение возвращает текущий видимый кадр и продолжает прокрутку в той же сессии.
При `stale_frame` снимка перечитай кадр той же вкладки и повтори только
снимок один раз. Уже отправленная прокрутка не повторяется.
Параметры ссылки для общего доступа и позиции используются при навигации;
проверка цели использует идентификатор файла и селектор. Заголовок проверяется
один раз при открытии и только при явном указании. Ссылка без селектора
использует активную вкладку, которую подтвердил браузер. Длинный TXT читается
по смещениям, недоступный TXT открывается видимыми кадрами. Host подтверждает
файловые redirects, ссылки на редактор, встроенный picker и чтение CSV в памяти.
`read-sheet-range` сохраняет прямоугольник конечного A1 и абсолютного R1C1.
Вкладку по имени выбирает `sheet_name` или имя в самом диапазоне.
`sheet` в запросе со ссылкой задаёт подпись результата. Для чтения вкладки
по ссылке укажи её нативный gid.
Для конечного прямоугольника или открытых вниз колонок (`A:C`, `A5:B`,
в том числе по имени из XLSX) начни с `offset: 0` и передавай
`nextOffset` с тем же диапазоном, вкладкой и представлением до `null`.
`pageRange` показывает фактически возвращённые строки. Страница заканчивается
по лимиту ячеек или байтов и сохраняет пустые строки и полный порядок колонок.
Каждая страница заново читает штатную выгрузку из подтверждённой книги.
У открытой области полный экспорт определяет последнюю непустую строку и
ширину всех страниц. Полностью пустая область возвращает `pageRange: null`.
Для `A:C`, `2:7` и `A5:B` ограничивай результат непустыми значениями внутри
запроса, сохраняя физический порядок и пустоты между ними. CSV даёт отображаемые
строки, штатный XLSX даёт типы и формулы. Сверяй книгу и вкладку; браузерный gid
остаётся отдельным от XLSX `sheetId`. Открытые адреса относятся только к чтению.
Имя диапазона имеет приоритет над одноимённой вкладкой. Кавычки выбирают
вкладку целиком. Разрешай только одиночную локальную ссылку из XLSX. XLSX даёт
определение и типизированные значения одним снимком. Для CSV сверяй видимую
вкладку после выбора. Координаты коннектора без имени и gid используют
первый видимый лист. Штатный экспорт CSV всей книги выбирает по своим правилам.
Корневой комментарий Sheets сейчас привязывается к имени листа и одной
ячейке A1. Диапазон с совпадающими концами (`$C$8:C8`) передавай в поле адреса как `C8`.
«Вставка → Комментарий» открывает форму для проверенного gid.
Если нет выбранной кнопки вкладки и её пункта в меню, сверь видимые листы
по штатной XLSX-выгрузке и полному списку остальных вкладок. Активный gid
подтверждает браузер. Для единственного видимого листа достаточно выгрузки.
Сверь поле адреса и текст формы до одного сохранения. После него сравни
видимую привязку новой ветки и сохранность прежних обсуждений всей книги.
Если панель ещё не показала запись, один раз перечитай тот же gid через
штатное открытие редактора. Противоречащий снимок останавливает пакет.
Замена использует открытую вкладку по свежему подтверждённому адресу.
Отказ браузера до записи сохраняет этап наблюдения,
навигации, чтения исходного текста или подготовки формы. Рядом с ним храни
точную браузерную операцию, закрытую причину и доступное HTTP/служебное
уточнение. Проекция навыка не передаёт адреса, данные страницы или сессии
и сохраняет прежний исход операции. При отзыве наблюдения допустимо одно свежее чтение в той же
сессии с повторной сверкой файла и селектора. Навигация и ввод не повторяются.
При холодной навигации общий saved_unverified допускает одно чтение только
по идентификатору живой сессии; не подменяет текущий отказ браузера.
Режим Find сверяется вместе с полями и одним совпадением до записи.
Замена может удалить фрагмент, содержать его или повторять имеющийся текст.
При `insert-document-text` задай точную вкладку, абсолютный индекс UTF-16
и уникальный фрагмент `anchor` непосредственно перед индексом. Разрешай
одну строку текста и неизменный стиль во всём фрагменте. Для сверки результата
читай полный TXT и прямые свойства текста и абзацев в DOCX. При `unknown`
перечитывай исходную вкладку без повторной вставки.
После возможной записи действует только read-back. Docs сравнивает полный TXT до
и после замены без перезагрузки при автосохранении. При точном совпадении с исходником
допустима ограниченная повторная выгрузка. Иной текст оставляет исход неизвестным.
`replace-document-text-batch` получает упорядоченные `replacements` или
`requests` через приватный JSON stdin. Проверь весь план на исходном TXT.
Для старого входа сверь текущую точную вкладку и единственное совпадение.
Для `replaceAllText` сверь область одной вкладки или всего документа и полное
число совпадений. Подтверждённый TXT той же области служит исходником следующего шага.
Без учёта регистра используй простое Unicode-свёртывание без нормализации.
Сверяй счётчик нативного Find даже при нулевом результате или отсутствии правки.
Если правила регистра дают одинаковое число совпадений в разных позициях,
остановись до записи.
В «Найти и заменить» сверь значение поля «Поиск». Когда штатная форма не
показывает это поле, подтверди в полном нативном дереве единственную вкладку
с активным ID редактора и сверь форму перед кликом. Для чтения вкладок достаточно
единственного видимого дерева с нативными узлами вкладок и проверенным
выделением, даже если у панели нет кнопки сворачивания. Такой же результат
подтверждает область «Все вкладки» при прямом скачивании TXT без диалога.
При скачивании язык выбора вкладок и язык
кнопки «Экспорт» могут различаться, поэтому сверяй их независимо.
`replaceAllText.containsText.searchByRegex` требует одну указанную вкладку, `matchCase: true`,
один ASCII-класс с литеральными частями и буквальную замену. Перед `Replace all`
сверяй включённый режим и число совпадений, после — полный TXT той же вкладки.
При отказе верни номер остановки и число подтверждённых шагов. Не повторяй
клик, не откатывай проверенные изменения и не продолжай пакет после сбоя.
Для `delete-document-range` передавай точную вкладку, границы UTF-16 внутри
одного простого абзаца и ожидаемый фрагмент через приватный JSON stdin.
Предыдущие абзацы учитывают по одному завершающему переводу строки. Сверяй
полные DOCX и TXT до записи, требуй одно буквальное совпадение в текущей
вкладке и проверяй обе выгрузки после одного клика.
Для пакета `insertText` и `deleteContentRange` требуй одну явную вкладку и
основное тело. Проверь весь план на DOCX и TXT до ввода. Индексы относятся к
тексту после предыдущих шагов. `endOfSegmentLocation` вставляет перед последним
переводом строки текущего тела и требует непустой последний абзац.
Для вставки найди единственный суффикс перед
индексом внутри одного стиля. В начале непустого абзаца используй его
уникальный префикс, когда стиль следующего текста совпадает со стилем
границы абзацев. Сверяй свежие обе выгрузки перед следующим шагом и после
каждой записи, включая свойства абзацев и текста.
После добавления листа Sheets подтверждает новый gid при повторном открытии после
сохранения. Одиночный `add-sheet` возвращает `sheet: null`: выбранная опция
общего интерфейса может обозначать шрифт. Для имени сверь ссылку вкладки
через `read-workbook-structure` с `includeSheetIds`. Пакетный `addSheet`
сверяет новое имя по XLSX до и после создания. При чтении диапазона
или поиске строк Sheets сверяет книгу и gid до и после получения CSV в памяти,
включая пустой лист. Внутренние выгрузки редакторов освобождают созданную
квитанцию после сверки байтов, чтобы постраничное чтение не исчерпывало
локальную квоту скачиваний. Обычный экспорт сохраняет файловую квитанцию.
Поле адреса Sheets связывается с точными штатными подписями соседнего меню.
Рантайм подтверждает единственность, видимость и положение поля и возвращает
результат сравнения адреса. При смене подписи сверяй её на живом интерфейсе.
Размер видимой сетки для метаданных Sheets читай из заголовка расширенной
сортировки после выделения всего листа. При `usedRange: null` нажми
«Выделить всё» один раз. Второе нажатие на пустом листе возвращает A1.
Закрывай диалог через «Отмена» и сверяй адрес целых строк на том же gid.
Размер добавляется при согласованности
с использованной областью XLSX. После обхода верни исходную вкладку.
`read-sheet-cells` получает `effectiveValue` из сохранённых типизированных
значений XLSX, включая результаты массива без собственного введённого значения.
Код ошибки в XLSX не доказывает нативный Google ErrorValue с его сообщением.
Для `formattedValue` читай штатный CSV каждого выбранного gid в памяти.
XLSX до и после связывает вывод с теми же ячейками, включая отображаемую пустую
строку формулы. Неподтверждённый или скрытый лист останавливает такой запрос.
На хосте с `VISUAL_TEMPORARY_DOWNLOAD_API` проверка TXT, DOCX, XLSX и PPTX
передаёт ожидаемый MIME и потребляет квитанцию в текущем запуске. Явная выдача
файла сохраняет обычную квитанцию. Старому хосту передавай прежний маршрут.
При выгрузке по ID или ссылке на просмотрщик открой файл через интерфейс
Диска. Сверь ID открытого редактора и допустимость MIME до команды меню.
HTML Документов и Таблиц скачивай из меню как исходный ZIP с ресурсами.
Таблицы могут показывать только пункт «Веб-страница» с расширением HTML.
Он допускает только штатную скачанную квитанцию ZIP. При наличии явного
пункта архива выбирай его. EPUB Документов ищи по полному токену формата
после устранения пробелов от буквы быстрого доступа и проверяй квитанцию EPUB.
Если выбор формата в Документах открыл диалог вкладок, проверь область и
кнопку «Экспорт» в одном кадре. По умолчанию выгружай текущую вкладку.
`documentTabScope: "all"` требует подтверждения выбора всех вкладок.
При отсутствии квитанции продолжай только из этого отдельного диалога,
без повторного нажатия пункта формата.
Сноски читай по ссылкам в теле выбранной вкладки из связанной части DOCX.
Идентификаторы и UTF-16 смещения действуют внутри выгрузки.
Колонтитулы связывай с разделом, типом страницы и объявлением в DOCX.
Для фактического размещения на страницах нужна отдельная сверка.
`sections` читает явные параметры разделов DOCX. Размеры в твипах,
`endBlock` — последняя позиция блока тела по тем же правилам, что `text-runs`.
Разметка выгрузки не определяет режим «Страницы» или «Без страниц» в редакторе.
`text-runs` читает фрагменты тела и ячеек в порядке DOCX. Путь состоит из
позиций с единицы: блок тела, затем три позиции для каждого вложенного
уровня таблицы — строка, физическая ячейка, блок в ячейке. Смещения UTF-16
локальны для абзаца. Возвращай прямые свойства текста и ссылки как данные
из выгрузки. Стили по ссылке и цвета темы остаются ссылками.
`list-shared-drives` без аргументов читает оба каталога целиком. Для каждого
диска возвращай `hidden`. Если один ID встретился дважды или второй раздел
не удалось проверить, не выдавай частичный список. Явный `--spec` запрашивает
одну страницу выбранного раздела, по умолчанию видимого.
Оба адреса проверяет сам навык. В браузер передавай фактический адрес
открытого каталога. Переходи в «Скрытые общие диски» через единственную
видимую ссылку или кнопку в проверенном каталоге.
Подтверждай адрес и заголовок раздела в одном кадре. Если таблицы нет,
пустой список подтверждает сообщение Google для этого раздела. Сверяй ID
по открытому корню, привязывай курсор к фактическому разделу и не меняй
видимость диска. В высокой области списка хост может вернуть видимые строки
несколькими порциями. Перед открытием сверяй единственное выделение по всем
порциям при неизменных числе строк и позиции прокрутки.
Для `text/csv` и TSV проверь первый лист по порядку нативной XLSX-выгрузки.
Скрытый первый лист останавливает экспорт. `format: "csv"` сохраняет
выгрузку выбранной вкладки, включая заданный gid.
При выборе вкладки вне видимой части меню «Все листы» прокручивай само
меню с перекрытием видимых строк. Выбирай только прочитанный пункт с точным
именем и проверяй выбор по адресу и состоянию вкладки перед выгрузкой.
PDF Таблиц выбирает всю книгу в штатных настройках печати. Бумагу,
ориентацию и кнопку сверяй по одному свежему кадру до скачивания.
При поддержке host внутренние DOCX/XLSX/PPTX читаются из папки текущего
запуска Chromium. Для точных ID слайдов сверяй порядок ленты до и после
штатной выгрузки PPTX и сопоставляй позиции только при совпадении числа слайдов.
`export-slide-thumbnail` сверяет нативный ID презентации и слайда из ссылки
и отдельных полей до и после скачивания PNG текущего слайда. `SMALL` и `MEDIUM`
используют общий `VISUAL_PNG_THUMBNAIL_API` и требуют 200 или 800 пикселей по
длинной стороне. `LARGE` выбирает штатный SVG текущего слайда и требует PNG
на 1 600 пикселей через общий `VISUAL_SVG_THUMBNAIL_API`. Ссылка `url` без
размера сохраняет исходный PNG.
Размер слайда читай из `p:sldSz` в той же выгрузке. При отсутствии размера
оставляй его неизвестным.
Для свойств слайда читай `show` и первую объявленную заливку самого слайда,
связанного макета или мастера. Сохраняй исходный RGB или ключ темы и отмечай
преобразования базового цвета.
Для надписи сверяй нативный ID слайда и исходные объекты по PPTX, затем
выбирай «Вставка → Надпись». Клик в рабочей области и ввод выполняются один
раз с проверкой свежего кадра. Сверяй новую рамку и неизменность прежних
объектов по полной повторной выгрузке слайдов.
Файловый CDN разрешён только для native
redirect штатного скачивания. CSV импорт использует exact same-origin `/picker`
и однократный ввод с визуальной проверкой режима. [Проверки совместимости](platform-skills/google-editors-web/development/browser-smoke.md)
не заменяют проверку готового пакета на Google.
[Покрытие коннектора Codex](platform-skills/google-editors-web/development/connector-parity.md).
Перемещение файла Диска сверяет исходную и целевую папки по ID и после
ввода читает обе папки. Подписанный навык описывает нативный picker для
`VISUAL_EMBEDDED_ITEM_ACTION_API`: точный ключ строки и ячейки, затем та же
единственная выбранная строка для подтверждения. Старый host использует
сохранённый маршрут `VISUAL_DRIVE_MOVE_FOLDER_API`.
Форма `{fileId, addParents, removeParents}` принимает одну точную пару папок.
`name` применяй после подтверждения перемещения и сверяй имя по тому же ID.
При неподтверждённом переименовании квитанция сохраняет подтверждённое
перемещение и запрошенное имя. `mime_type` и `file_uri` допустимы только как `null`.
При `unknown` перечитай `reference` и обе папки без повторной записи.
Для источника `root` используй подтверждённую страницу «Мой диск» того же
личного сеанса и нативную ссылку строки с точным ID файла.
При подгрузке строк «Моего диска» перечитай уже собранный префикс с начала.
Последняя видимая строка считается концом списка после достижения низа.
Курсор корня связан с префиксом строк в том же личном сеансе.
Для одной ссылки в `root` команда `resolve-drive-folder-item` подгружает
строки тем же способом, сверяет имя и позицию и копирует ссылку только
выбранной строки. Для проверки размещения в папке или `root` передай
`fileId` вместо `rowIndex`. Результат `native_drive_row` с `parentUrl`
требует совпадения ID ссылки и выбранной строки в этой папке.
Ярлык с тем же именем и ссылкой подтверждает только цель перехода.
Форма `list-drive-folder-page` с `page_size` или `page_token` использует
тот же проверенный курсор по папке и сессии, добавляет нативные ссылки строк
и возвращает курсор в `next_page_token`.
`list-drive-folder {url,top_k?}` использует тот же список прямых потомков
и возвращает до 100 строк. Продолжение — `page_token` в `list-drive-folder-page`.
`fetch-drive-file` использует тот же список для ссылки папки и выгрузку текста
для ссылок редакторов. Ссылка Диска в текстовом режиме открывает нативный
редактор по подтверждённому перенаправлению на тот же ID в той же сессии.
Выбранная при открытии вкладка привязывает наблюдение, но не ограничивает
чтение файла. Sheets выводит значения XLSX с физическими адресами
ячеек. Явный gid связан с активной видимой вкладкой. Без gid читай сетки
видимых листов в порядке книги, пропускай скрытые листы и вкладки диаграмм.
Оригиналы TXT, DOCX, XLSX и PPTX требуют точного просмотрщика Диска, видимого
расширения имени и сверки квитанции. TXT декодируй строгим UTF-8. Если Диск
открыл Word, Excel или PowerPoint в редакторе Office, штатный пункт сохранения
в формате Google позволяет вернуться в просмотрщик того же ID с исходным
ключом ресурса. Для оригинала Office сверяй связь основной части и её
content type. Текст DOCX читай в порядке абзацев и ячеек, включая вложенные
таблицы. Встроенный altChunk требует отдельного чтения; неполный текст
не выдавай. Для PPTX читай текст слайдов по ссылкам списка презентации.
Заметки докладчика и текст на изображениях в этот результат не входят.
В оригинальном XLSX читай видимые сетки в порядке книги, исходные A1,
обычные формулы и их сохранённый результат, если он есть. Ведущие нули
текста, точность числа и явную пустую строку сохраняй. Путь основной части
может быть произвольным, а тип задан через Override или Default из OPC.
Связи листов и таблицы строк разрешай от основной части. Скрытые листы и
вкладки диаграмм учитывай только количеством. Общие, массивные и табличные
формулы требуют отдельной реализации.
В режиме `download_raw_file: true, include_base64: false`
выдаёт квитанцию оригинала или нативной выгрузки. По ссылке редактора без MIME
используй DOCX, XLSX или PPTX. DOCX должен содержать все вкладки, даже если
ссылка открывает одну из них. Обычная ссылка просмотрщика без указанного MIME
идёт на скачивание оригинала. С `include_base64: true`
или без этого поля кодирует только полные файлы до 28 КиБ из временной квитанции.
Для PDF Таблиц требуется поддержка временной выгрузки штатной формы печати.
Кодирование следует за проверкой области «Книга» и исходной вкладки.
В визуальном маршруте проверь «Все листы» и страницы предпросмотра.
В режиме «Книга» нативный список допускает выбор части листов.
Для нативного экспорта сохраняй допуск `export-file`. Снимок не заменяет текст.
TXT Презентаций выгружает весь файл через «Файл → Скачать → Обычный текст».
Для квитанции `application/octet-stream` сверь SHA-256 и строгий UTF-8 без NUL
до выдачи `text/plain`. Явная выгрузка сохраняет файл для пользователя.
Копирование обычного файла сверяет точный адрес исходной папки, выбранный
ID строки и новую ссылку. В пункте «Создать копию» Google может показать
сочетание клавиш как часть имени. Проверяй SHA-256 исходных и новых байтов до
переименования. Другую явно заданную папку сверь до копирования. Перемещай
только подтверждённый новый ID, затем проверь обе папки и исходный файл.
При неизвестном размещении используй ссылку копии для сверки без повтора.
При `clipboard_empty` заново открой тот же список и повтори только чтение
ссылки строки после сверки её имени, позиции и числа строк.
Копирование редактора использует штатный диалог, проверяет «Мой диск»,
имя и выключенные флажки доступа и комментариев в одном наблюдении.
`create-file` выбирает нативный редактор по MIME и сверяет ID файла в заданной папке.
`copy-file` принимает `new_title` и `parent_folder`. Без `sourceFolderUrl`
сверяй ID файла в «Моём диске». Если корневой список недоступен, неполон
или в нём нет файла, используй «Информация о файле → Показать путь к файлу» или
`File information → Show file location` на выделенной строке с тем же ID.
Открытая папка должна содержать исходный файл и принадлежать той же сессии.
Если команды нет в интерфейсе, передай точную исходную папку. Из вложенной
папки в корень обычный файл пока не копируется.
Копирование шаблона сверяет согласованность ID и ссылки до открытия.
В Slides выбирай всю презентацию. Результат подтверждается новым ID того же
типа, открытым Chromium. При неизвестном результате повтор копирования закрыт.
В Sheets на хосте с точным поиском создавай копию с уникальным временным именем,
сверяй эту книгу по нативной ссылке и только тогда присваивай запрошенное имя.
Ошибка открытия дочернего окна допускает поиск только в той же сессии.
При неподтверждённом сохранении сохрани фактическую ссылку и оба имени для сверки.
Копирование в точную папку сначала сверяет её ID. Копию создавай с временным
именем в «Мой диск» и перемещай по новому ID штатной командой Диска.
После закрытия пикера дождись поля имени и «Моего диска» в одном кадре.
Сверяй тот же ID в целевой папке. У новой копии единственного родителя
подтверждает нативный ID строки в точной папке. Ссылка ярлыка не подходит.
Хост без сверки нативной строки использует прежнее чтение обеих папок.
При отдельном решении Google об изменении доступа сохрани адрес копии для сверки.
Копирование одного листа открывает его собственное меню после сверки gid.
Если «Подождите…» закрыло кнопку «Все листы», перечитай ту же книгу с
ограниченным ожиданием и открой меню по свежей видимой кнопке. После
постраничного снимка смотри уведомление в последнем точечном чтении.
Если кнопка вкладки и её пункт в «Все листы» недоступны, вводи `'Имя'!A1`
в подтверждённое поле адреса. Удваивай апострофы в имени. После Enter
сверяй адрес A1, имя вкладки, книгу и нативный gid до открытия меню действий.
Форма коннектора для новой книги сверяет ID или ссылку источника и имя листа.
Для существующей книги оба ID и числовой gid обязательны в форме коннектора.
Новая книга идентифицируется кнопкой «Открыть» из результата копирования.
Переименование вкладки указывает на поле с фокусом в строке листов, затем
названия книги и вкладки сверяются по новому ID и gid после сохранения.
В существующей книге сверяй её точный ID, адрес в нативном `/picker`
и единственную выбранную таблицу. Google может выбрать единственный
результат сразу. После команды копирования найди новый gid рядом со старыми
листами в целевой книге. Ссылка «Открыть» может содержать прежний gid.
Читай «Все листы» до и после копирования с одного gid целевой книги.
Если у другой книги нет кнопки или меню пусто, возьми оба списка из XLSX
с учётом скрытых листов. Новый gid подтверди в браузере. Внутри одной книги используй
исходный gid. Между книгами открой вкладку из ссылки назначения. Если
передана только книга, используй подтверждённый Chromium активный gid.
Свойства обычного файла и файлов Docs, Sheets и Slides берутся из
видимой панели Диска по точному ID. Ссылка редактора открывает просмотрщик
того же файла, свойства относятся к файлу целиком. Для папки открывай
«Сведения» по её точной ссылке. Заголовок панели должен совпасть с папкой,
а выделенного потомка быть не должно. Открытие панели использует свежую
метку кнопки после паузы ввода браузера. По одному ID открывай штатную
страницу перехода Диска и сверяй ID адреса, подтверждённого Chromium.
Переход к другому ID прекращает чтение свойств.
`read-drive-metadata` с `fileId` и `fields` ограничивает вывод запрошенными
`id`, `name`, `webViewLink`, `size`, `mimeType`, `parents`, `trashed`. Состояние
файла в Корзине сверяй по просмотрщику его ID. Число байтов берётся из точной
видимой величины. MIME нативного объекта сверяй по типу панели свойств.
При `stale_frame` в меню свойств и истории версий проверь следующий пункт
или панель в той же сессии и файле. Если перехода нет, заново найди
элемент меню. Это восстановление применяй только при чтении.
`parents` для файла открывает «Показать путь к файлу» на строке с точным ID
и сверяет этот же ID в открытой папке. Имя местоположения и «Мой диск»
без ID папки не дают значения `parents`. Содержимое файла не скачивается.
Для `read-file-comments` по ID или ссылке Диска (`/open?id=…`, `/file/d/…/view`)
открывай файл по ID в том же аккаунте. После перехода сверь ID и читай
обсуждения в панели открывшегося редактора или просмотрщика.
Типизированные параметры Docs, Sheets и Slides сверяют также вид редактора.
Курсор `nextPageToken` продолжает тот же файл и список в личной сессии.
В Презентациях панель «Все слайды» показывает ветку и при выборе другой
страницы. Для привязки открой однозначную карточку, сопоставь ID слайда
в адресе с оглавлением и проверь ту же ветку с фильтром «Этот слайд».
В просмотрщике Диска используй «Ещё → Показать комментарии». Если столбец
уже открыт, закрой только меню с обычного кадра. Собирай карточки обоих языков
из одной области прокрутки. Отсутствие пункта или карточек оставляет результат
непроверенным. Удалённые ветки UI не подтверждает.
В `read-workbook-structure` с `spreadsheet_url` или `spreadsheet_id`
`includeSheetIds` по умолчанию включён. При false сохрани схему ответа без
нативных ID, ссылок и размеров сетки, используя один XLSX без выбора листов.
Для `formattedValue` разбирай CSV каждого листа один раз на все диапазоны,
сохраняя сверку XLSX до и после.
Профиль Диска читай из видимой метки аккаунта на подтверждённой странице
«Мой диск» в той же личной сессии, без открытия меню аккаунтов.
В настройках Диска и для поля добавления строк Таблиц используй
`findInScrollablePage`. Отдельные меню и списки сохраняют свои области прокрутки.
`read-office-import-mode` и загрузки Office читают один и тот же флажок.
В режиме «Сохранить как» до загрузки проверь выключенное преобразование.
Формы импорта и конвертации с `url` принимают `root` и адрес «Моего диска».
При пустой квитанции Copy link перед повтором сверь выделение заново.
Для загрузки в `root` сверяй страницу «Мой диск» до выбора файла и при
поиске новой строки. Папки по ссылке по-прежнему сверяй по их ID.
При поддержке точного выделения читай список до конца до и после загрузки.
Сопоставляй подходящие строки по нативному ID, чтобы найти новую строку вне
видимой области и отличить её от одноимённого исходника или ярлыка.
В `upload-drive-file` форма `file_uri` принимает `file_name` и ID
`parent_folder_id`, отсутствие родителя выбирает `root`. Явный MIME
отклоняется до выбора файла.
Заданное имя загруженного файла присваивай только после сверки байтов
по новому ID. При `attachment_unsupported` временного скачивания используй
штатное скачивание оригинала по тому же ID в том же сеансе. Сверяй размер
и SHA-256 с квитанцией отправки и освобождай прочитанный файл.
При неизвестном результате переименования сохрани этот ID и SHA-256 для сверки.
`import-office-file` с полями коннектора и `keep_source_file_type` загружает
один оригинал и сверяет байты в просмотрщике Диска по тому же ID.
Для `upload-drive-file` и режима `keep_source_file_type` с исходником DOCX, XLSX
или PPTX до выбора файла подтверди выключенное преобразование загрузок
в том же сеансе. Нативный импорт использует включённое преобразование
загрузок, сверяет новую строку и MIME в свойствах файла. В обоих режимах
заголовок без `title` берётся из имени исходника без расширения.
Создание папки в `root` сверяет «Мой диск» перед вводом и перед открытием
новой строки. Родителя по ID принимает только после подтверждения Chromium
типа папки и того же ID. Неверный родитель завершает команду до создания.
Переименование использует нативный диалог и проверяет имя по прежнему ID
после повторного открытия. Для `fileId` сверяй ID после штатного перехода
Диска и до ввода. При неопределённом исходе перечитай точную ссылку без повтора.
В форме коннектора `null` для файла, MIME и папок означает отсутствие правки.
Для версий обычного файла сверяй ID выделенной строки по штатной ссылке
перед открытием «Управление версиями». Имя используется для поиска строки.
Скачивание старой версии связывает ссылку с сессией, ID файла и порядком
истории. Перед «Скачать» сверяй карточку и номер на нативной кнопке.
Для DOCX/PPTX определи формат по имени карточки и MIME квитанции.
Читай основной документ из проверенных байтов этой версии. В DOCX сохраняй
порядок абзацев и ячеек тела, в PPTX — порядок слайдов и их абзацев.
Для обеих проекций используй те же символьные страницы, что и у TXT.
Загрузка версии использует один файловый выбор из этого диалога. Сверяй
новую запись истории и байты актуального файла по прежнему ID.
Форма `{fileId, file_uri, folderUrl?, name?, addParents?, removeParents?}`
работает через приватный JSON stdin. Без пары родителей используй штатный
поиск или `folderUrl` и сверь ID строки. До загрузки с перемещением
подтверди целевую папку и нативный ID строки в исходной. После сверки
байтов перемести тот же ID, сверь обе папки и примени имя. При сбое
квитанция сохраняет ID, размер, SHA-256 и состояние перемещения.
Явный `mime_type` отклоняется до выбора файла.
`read-drive-metadata` с `view: "trash"` сверяет признак Корзины в просмотрщике,
собственную Корзину того же аккаунта и кнопку для одного выбранного ID. Имя
служит для поиска строки. `prepare-delete-file` через `skillInput` принимает
`{url}` и возвращает предзаписную квитанцию при доступной команде выбранной
строки. Квитанция не содержит координат, а приватный stdin передаёт ссылку.
Для безвозвратного удаления одного файла по прямому поручению пользователя
используй `edit delete-file` с `{url,title}` через приватный stdin. Сверь
точный ID единственного выделения перед открытием и подтверждением, имя
в предупреждении и индивидуальную кнопку. Успех требует квитанции Google
в ответе на единственный финальный клик и повторного чтения Корзины.
[Визуальная инструкция](platform-skills/google-editors-web/scripts/instruction-guides/drive-deletion.md)
применима только до записи. При неизвестном исходе повтор запрещён.
Список папки Диска в подключённом аккаунте читает текущий viewport или
прокручивает штатный список с явным ARIA-числом строк. Курсор страницы
связан с папкой, сессией и последовательностью уже выданных имён и позиций.
Страница с `includeLinks` возвращает ID и штатную ссылку каждой строки.
`includeDetails` берёт свойства только из отрисованных колонок этой же
строки. Отображаемые дата, владелец и размер сохраняют формат Google.
`root` требует точной страницы «Мой диск» личной сессии. Пустую папку
подтверждает явное состояние Google после загрузки.
Разрешение адреса использует точное имя и позицию, повторно сверяет выделение
и читает ссылку штатной кнопки Chromium. Изменения привязываются к ID файла.
Корзина передаёт общему механизму Chromium признаки кнопки и атрибут `data-id`
выделенной строки Диска. Хост сверяет единственное выделение с ID исходного
файла перед нажатием. Точный просмотрщик подтверждает сохранённое состояние
файла в Корзине. Для папки сначала сверяй её штатный адрес, а после одного
перемещения подтверждай тот же `data-id` в Корзине по доступному действию
«Восстановить». `read-drive-metadata` с `view: "trash"` может сверить эту строку,
даже когда папка больше не открывается. Само восстановление при чтении не
нажимается. При ошибке чтения повторного нажатия нет.
Обычные `search-drive` и `recent-drive-files` по умолчанию читают пять строк.
Каждый ID требует отдельного получения ссылки. Для `recent_documents` сначала
отбери файлы по просмотру, затем упорядочь выбранные ID по времени изменения.
`recent-drive-files {inspectRow:{id,name,rowIndex}}` выделяет строку по
видимой позиции и точному `data-id`, затем открывает «Свойства» для
снимка в той же сессии. Переход к файлу изменил бы историю просмотра.
Часы без заголовка в «Недавних» не подтверждают ни просмотр, ни изменение.
В папке «Дата просмотра мной» даёт `openedDisplay` только для её строк.
В «Доступных мне» ту же сортировку подтверждает отметка в меню. ID сверяй
через `search-drive` с `sharedWithMe` и прежним курсором. В обеих областях
верни исходную сортировку. Для даты правки проверь колонку поиска или
«Изменено» в свойствах строки. Покрытие этих списков остаётся локальным.
Курсор учитывает страницу, запрос, сессию и порядок. Рантайм сверяет адрес списка
до наблюдения, после него и перед вводом, чтобы не выбрать строку другой выдачи.
Форма `search-drive` с `topn` и `page_token` сохраняет курсор исходной страницы.
Строгие границы `modifiedTime` с точностью до секунды проходят через
`after:` и `before:` поиска Диска в UTC. Сверяй такой же временной интервал
на страницах. Равенство и доли секунды требуют отдельного подтверждения UI.
На первой странице без `item_type` параметр `best_effort_fetch: true` дополняет
результаты проверенным текстом по точной штатной ссылке того же аккаунта.
Курсор вычисляется до чтения файлов. Временные выгрузки не возвращаются
вызывающему. Истечение `fetch_ttl` прекращает открытие новых файлов после
завершения текущего чтения и освобождения его квитанции. Смена сессии
останавливает следующие чтения. Продолжение страницы остаётся метаданными.
`item_type` использует нативные фильтры `folder`, `document`, `image`,
возвращая метаданные одной страницы. API q принимает точную конъюнкцию MIME
нативных Docs, Sheets, Slides, PDF или папки, одного владельца и одного статуса
`starred = true` или `trashed = true`. Для `name = '…'` общий поиск
сначала использует `title:`, затем сравнивает точное видимое имя строки.
Папка и «Доступные мне» используют только сравнение строк. Курсор считает
все строки исходной выдачи и привязан к точному имени.
При точном MIME файла сверь выбранный
`data-id` со штатной ссылкой перед чтением его панели свойств. Совместимый
файл Office может открываться в том же редакторе. Для PDF используй метку
`PDF` в свойствах, поскольку расширение может быть произвольным.
`'ID' in parents` читает
прямых потомков точной папки и сочетается с MIME. Для `item_type` папку
подтверждает её нативная ссылка, документ — точный MIME. Курсор относится к
исходному порядку и точному MIME даже на пустой странице. `sharedWithMe`
открывает штатный список «Доступные мне», допускает точный MIME и ограничивает курсор
этим списком в той же сессии. Пустую выдачу возвращай по подтверждённому
числу строк. Неподдержанные условия
останавливают запрос до навигации.
Чтение обсуждений редакторов использует панель точного файла. Связь между
сообщениями берётся из границ видимой карточки и числа ответов из ARIA.
Даты остаются в отображении Google. Черновики закрыты.
В панели всех листов Таблиц `sheetCellRange` собирается из имени и адреса
в самой карточке. Для gid сопоставь имя с единственным листом той же книги
через `read-workbook-structure` с `includeSheetIds`. Активный gid может
относиться к другому листу.
`share-drive-file` запускай по прямому поручению на точный файл, адрес и роль.
Приватный JSON stdin передаёт адрес и явный выбор уведомления. Сверяй адрес
в одном предложении Google и в единственном выбранном получателе, роль и
флажок перед одним сохранением. Открывай диалог по панели редактора и не
нажимай одноимённую кнопку в черновике. Свежий диалог сверяет добавленную
роль, остальные видимые роли и режим общего доступа. Для сверки после
`unknown` используй `verify-drive-share` с тем же адресом и файлом.
Оригинал обычного файла Диска скачивается из подтверждённого viewer URL
штатной кнопкой. Сохраняй право на файл, видимый допуск скачивания и
файловую квитанцию. Если Google сменил кадр, переобнаруживай кнопку
только в том же файле и сессии.
Для оригинала и выбранной версии в личной сессии используй доступную
подписанную подготовку скачивания. Временное чтение сохраняет отдельный
режим хоста. Страница `/drive/preload` без файла не подтверждает скачивание
и не даёт основания повторять клик.
При загрузке оригинала сверяй папку до выбора локального файла.
Импорт DOCX/XLSX/PPTX сверяет принятие исходника и его новую строку,
использует штатное «Сохранить как» и проверяет новый ID и нативный тип в той же папке.
В Презентациях дождись загрузки пункта сохранения PPTX и формы замены
после открытия соответствующих меню. Повторно открывать можно только меню
до записи. При отказе новой вкладки ищи результат в той же папке по имени и списку
прежних ID. Загрузку и преобразование не повторяй по ошибке чтения.
Коллизия имён допускает отдельный файл через «Сохранить оба файла».
Квитанция chooser связывает замороженные байты с последующим скачиванием
по ID нового элемента. Несовпадение или неизвестный исход не повторяют upload.
Пакетное добавление Sheets использует точный gid и имя листа. Исходная
позиция следует за последней занятой строкой из XLSX, включая формулы с
пустым результатом. Одна нативная вставка в headless Chromium получает
литеральные строки через приватный JSON stdin. До вставки проверь пересечение
с объединёнными ячейками. По свежему XLSX сверь значения и типы новых ячеек,
сохранность прежних строк и остальных листов. При неизвестном результате
повторяй только чтение. CSV-импорт
остаётся отдельной командой с загрузкой файла только по поручению.
`insert-sheet-rows` сверяет gid, выбранный диапазон и точный пункт вставки
выше с запрошенным числом строк перед одним кликом. Русский интерфейс
может указывать число после команды «Вставить строки выше: 2».
Выгрузки всей книги подтверждают сдвиг исходных ячеек и прямых ссылок формул
на целевой лист.
`appendDimension` для `ROWS` подтверждает край и наличие нижней панели
до записи. На том же gid проверяй число в поле и подписанный маркер кнопки.
После одного клика сверяй увеличение сетки по строкам и прежние ячейки
и объединения всей книги из XLSX. Потеря ответа разрешает только сверку.
`appendDimension` для `COLUMNS` использует стандартную конфигурацию листа.
Выделяй прямоугольник у подтверждённого правого края и сверяй его адрес и
полную подпись вставки справа с точным числом. После клика целевой gid
подтверждает прирост ширины и прежнюю высоту, а XLSX — сохранность книги.
`insert-sheet-columns` сверяет адрес и число столбцов в пункте вставки слева.
XLSX подтверждает сдвиг столбцов и ссылок, включая диапазоны целых столбцов.
Без различимого результата в исходной выгрузке остановись до клика. При
`attachment_unsupported` после вставки один раз повтори только штатную
выгрузку в той же сессии и на том же gid.
`write-sheet-range` использует тот же приватный ввод и точную A1-область.
Сверяй размеры блока до браузера и обрабатывай пересечение объединённых
ячеек до вставки, чтобы Google не расширил область изменений.
Числа и логические значения `write-sheet-range` передавай как типизированные
значения HTML-таблицы Sheets и сверяй их тип из XLSX. Строки остаются текстом
даже с ведущими нулями или знаком `=`.
`write-sheet-formula` получает точную ячейку и формулу через приватный JSON.
Сверяй адрес перед одной штатной вставкой нетипизированной HTML-ячейки и
подтверждай по формуле из XLSX. При неизвестном результате вставку не повторяй.
`write-sheet-formulas` сверяет размеры прямоугольника формул до открытия
браузера. Одна вставка в точный диапазон. XLSX подтверждает каждую формулу
и сохранность наблюдаемых ячеек вне диапазона, включая соседние листы.
Изменение кеша вычисления допустимо при неизменной формуле.
`batch-update-spreadsheet` принимает через приватный JSON `appendCells`,
`updateCells` и оформление `repeatCell`. В `updateCells.start` строки
разной длины меняют только явно переданные ячейки, включая очистку через
пустой CellData. Пустая строка сохраняет физическое смещение. Пропуски
закрытого `range` очищаются. Для строк разной длины проверяй объединения
только в фактических областях записи. Формулы и литералы разбивай на
непересекающиеся блоки по типу ввода.
Сверяй каждый блок по XLSX, включая заметки, правила ввода и состояние
остальных ячеек. Для добавления вычисляй исходную строку один раз.
При сбое возвращай подтверждённый префикс блоков. Литеральное добавление
680 строк использует одну вставку.
Для редкого `findReplace` в Таблицах используй «Правка → Найти и заменить»
того же Chromium. Сверяй выбранный лист или диапазон и все флажки по кадру.
Проверяй совпадения кнопкой «Найти». Шесть отображаемых `#REF!` из CSV
не дали совпадения в этом диалоге. Перед заменой и после неё сверяй
содержимое точной области и сохранность ячеек за её пределами по XLSX.
При неопределённом исходе перечитывай книгу без повторной замены.
[Проверка поиска с указанным диапазоном](platform-skills/google-editors-web/development/browser-smoke.md#поиск-и-замена-в-указанном-диапазоне-таблиц).
`insertDimension` использует точный gid и закрытые индексы с нуля для строк
или столбцов. Принимает базовую сетку с одинаковым наследованием с обеих сторон.
Перед вставкой сверяй её структуру, после проверяй полную проекцию XLSX со
сдвинутыми ячейками, прямыми ссылками и доступными метаданными ячеек.
`deleteDimension` удаляет целые строки или столбцы на точном gid через
«Правка → Удалить». До клика сверь полный адрес выделения и оба конца
в подписи однообъектной команды. Проецируй удаления по порядку до других
изменений сетки. Для каждой позиции требуй различимую XLSX-сверку сдвига
и формул, включая соседние вкладки. Ссылка с концом внутри удаляемой
области требует отдельной проекции. После возможного клика только перечитывай.
`addSheet` создаёт пустой лист в конце с назначенным Google gid. Проверяй
позицию и доступность запрошенного имени до клика. Переименовывай только
подтверждённый новый gid через штатное меню вкладки. XLSX подтверждает порядок,
пустой лист и сохранность содержимого прежних вкладок. После возможной записи
возвращай проверенную ссылку для сверки и не повторяй создание.
`duplicateSheet` копирует одну видимую вкладку с точным `sourceSheetId`.
Сверяй явный конечный `insertSheetIndex` и путь через видимые сетки до ввода.
Меню открывай после одиночного выбора. Google назначает новый gid рядом с
исходной вкладкой. Подтверди копию по XLSX, затем перемещай тот же gid по
одной позиции со сверкой порядка и содержимого книги после каждого клика.
Запрошенное имя применяй после подтверждения конечной позиции. При сбое
возвращай ссылку и последнюю подтверждённую позицию, возможный ввод не повторяй.
`updateSheetProperties` с маской `title` переименовывает существующий gid.
Учитывай новые имена во всём плане. Сверяй порядок, сетку, прямые ссылки,
именованные диапазоны и наблюдаемые правила в свежем XLSX. После возможной
записи только перечитывай тот же gid.
`updateSheetProperties.index` использует индексы до перемещения. Сверяй
позиции во всём плане, используй меню точного gid и проверяй порядок
и сохранность содержимого XLSX после каждого перемещения на одну позицию.
Пересечение скрытого или объектного листа требует другого нативного маршрута.
При неизвестном результате сохрани последнюю подтверждённую позицию.
`updateSheetProperties.hidden` скрывает проверенный видимый gid через
его меню. До клика подтверди другой видимый gid по браузерной ссылке.
Свежий XLSX с этого листа сверяет видимость, значения и правила всей книги.
`hidden: false` подтверждает только уже видимый gid без записи.
Маски `gridProperties.frozenRowCount` и `gridProperties.frozenColumnCount`
используют «Вид → Закрепить» на точном gid. Для значений больше двух сверяй
и адрес последней закрепляемой ячейки, и границу в подписи пункта.
Подтверждай каждую ось отдельно по XLSX, включая неизменность другой оси
и содержимого книги. Пункт снятия закрепления задаёт ноль.
`mergeCells` и `unmergeCells` сверяют ограниченный A1 на точном gid перед
действием в меню «Формат». Учитывай геометрию предыдущих шагов. Частичное
пересечение и потеря данных в дополнительных ячейках прекращают запись.
Свежий XLSX подтверждает геометрию книги и содержимое диапазона.
`updateSpreadsheetProperties` с маской `title` меняет заголовок всей книги
через штатное поле редактора. Сохраняй активный gid и ключ общей ссылки.
После ввода сверяй сохранённый заголовок по тому же ID и неизменный XLSX.
Совпавший заголовок пропускает ввод. После потерянного ответа только перечитывай.
Литеральный `updateCells.range` с маской `userEnteredValue` очищает пропуски
одной вставкой в закрытый диапазон. До вставки проверь размер типизированного
HTML. XLSX подтверждает отсутствие значений и формул, сохранность наблюдаемого
формата, заметок, правил ввода и ячеек вне области.
Проверяй весь план и нативные gid до записи. Снимок после шага сверяй с
исходником следующего. При сбое фиксируй подтверждённые операции и исход
шага остановки. Повтор и откат из браузерного пакета не запускаются.
`format-sheet-range` и `repeatCell` применяют явные логические `bold`,
`italic`, `underline`, `strikethrough`. До первого клика проверь исходный
однородный формат для каждого меняющегося поля. На каждое поле сверяй
выделение и штатную команду. XLSX подтверждает состояние поля, все значения,
формулы и наблюдаемое соседнее оформление, включая предыдущие изменения.
При сбое внутри шага возвращай подтверждённые поля и точный диапазон.
В одном `repeatCell` совмещай текстовые флаги с горизонтальным и вертикальным
выравниванием. Маска перечисляет ровно заданные поля полными путями или группами.
Проверь исходные флаги до кликов, затем используй меню каждой запрошенной оси.
Для горизонтали доступны `LEFT`, `CENTER`, `RIGHT`, для вертикали — `TOP`,
`MIDDLE`, `BOTTOM`. Сверяй следующий клик с последним подтверждённым XLSX. Пакет засчитывает
целый запрос только после сверки всех полей. При `partial` или `unknown`
останови пакет и передай `reference.appliedFormatting` с уже подтверждёнными
изменениями, если они есть. После возможной записи допускается только сверка.
Общие формулы XLSX в чтении ячеек и сверке записи восстанавливай от исходной
формулы той же вкладки с учётом относительных и абсолютных ссылок. Если
исходная формула недоступна или её синтаксис не разобран, значение из кэша
ячейки не подтверждает текст формулы.
`search-sheet-rows` получает критерий через защищённый JSON и проверяет все
отображаемые ячейки диапазона. Проекция и лимит выдачи не меняют область поиска.
Перед выгрузкой сверяй выбранный лист и сохраняй физические номера строк.
Без `header_row` заголовок — строка 1 при `include_header_row: true`, иначе
первая строка сканирования. Возвращай заголовок только внутри диапазона.
При ограничении числа строк или размера ответа начинай `next_page` с первого
пропущенного совпадения. Сохраняй вкладку, ширину поиска, последнюю строку
и исходный `header_row`, включая `null`.
При сокращении выдачи укажи число пропущенных совпадений без заголовка
и отдельно число столбцов, отсечённых `max_columns` (по умолчанию 100).
Явный выбор столбцов задаёт полную запрошенную проекцию. Переход на следующую
страницу восстанавливает только строки.
Структурные операции редакторов используют полученные браузером DOCX, XLSX
и PPTX. Сохраняй координаты ячеек, исходные типы, порядок и границы таблиц.
Если после готовой штатной квитанции Chromium возвращает
`navigation_origin_mismatch`, команда чтения один раз открывает тот же
проверенный адрес в исходной сессии и сверяет документ и селектор.
Клик скачивания не повторяется. Маршрут сверки после записи не меняется.
В `elements` отличай надпись от обычной фигуры с текстом по явному `txBox`
в свойствах фигуры PPTX. Имя фигуры зависит от языка редактора.
Отдельный `tabId` чтения Документа должен совпадать с селектором ссылки.
Возвращай нативный ID только из повторно проверенного адреса. Смещения DOCX
относятся к верхнеуровневым абзацам. Разделитель занимает одну единицу UTF-16
и принадлежит предшествующему абзацу. Таблицы не сдвигают последовательность.
Для `read-document-structure` с `view: "tables"` и `includeTabIds: true`
выгружай каждую подтверждённую вкладку отдельно. Верхнеуровневая таблица
получает её `tabId`, точную ссылку и номер в выбранной области. Считай
смещение по таблицам и сверяй исходный выбор и порядок после обхода.
Для чтения только содержимого всех вкладок используй общую выгрузку DOCX.
Если подписанная версия ещё не принимает `includeTabIds`, читай таблицы
по отдельным подтверждённым `tab_id`. Связывай результат с вкладкой по
совпадающим `tabId` и ссылке из ответа. Общая выгрузка годится для
сверки содержимого, а принадлежность подтверждает чтение выбранной вкладки.
Для нативного `index_within` требуй точную вкладку и совпадение текста
абзацев в DOCX и TXT. Первый абзац начинается с индекса 1, граница включает
перенос строки. `instance` считает совпадения в абзацах вкладки до пагинации.
Для `find-exported-document-range` с `nativeIndices` или `text_to_find` сверяй
DOCX и TXT каждой читаемой вкладки. Возвращай полуоткрытые UTF-16
индексы тела от 1, включая совпадения через границы абзацев. В форме
коннектора `resolvedRange` выбирает первое или заданное через `instance`
совпадение. Когда нужно одно совпадение, передавай его номер
(`instance: 1` для первого). Обход останавливается после найденного
вхождения и сверяет исходный выбор и порядок вкладок. Для запроса с
`instance` до первой сложной структуры сверяй DOCX с точным началом TXT
до конца абзаца с искомым вхождением. При отсутствии в этой части не
переходи на следующую вкладку. Пустая смежная пара закладок в DOCX с
одинаковым ID не меняет диапазоны чтения. Для `index_within` требуется
единственный подходящий абзац среди всех запрошенных вкладок.
Совпадение DOCX и TXT до конца искомого абзаца подтверждает его границы
перед сложным блоком. Если индекс не попал в проверенное начало неполной
вкладки, её вклад в результат неизвестен.
При неоднозначности сохрани варианты в
`items`, при отсутствии верни `resolvedRange: null`. Продолжение страницы
не устанавливает единственность. При нехватке места оставь границы без
текста. Поиск в выгрузке не вводит строку в поле поиска браузера. Для чтения
`w:numPr` задаёт оформление списка, `w:tab` — одну единицу UTF-16. Если TXT
добавил маркер или заменил табуляцию пробелами, индексы не подтверждены.
У `w:hyperlink` сверяй видимый текст прямых `w:r` с TXT. Адрес ссылки
остаётся данными. Границы абзаца подтверждают его текст и индексы чтения.
Для нативных `paragraph.elements` и позиционной правки нужна отдельная
гарантия сегментации и форматирования.
В присутствии таблиц и рисунков позиция в TXT не доказывает нативный
индекс. Для текста в таблице проверь ячейку из `view: "tables"` точной вкладки.
Заметки и ссылки `read-sheet-cells` бери из частей XLSX, связанных с точным
листом. Цели ссылок остаются данными. Учитывай заметки на пустых ячейках.
Служебную legacy-запись обсуждения исключай только при совпадении UUID
автора и адреса с нитью из родной XLSX-части этого листа.
Пакет `ranges` читает одну XLSX-выгрузку на страницу. Сверяй все имена
листов до выдачи, сохраняй порядок диапазонов и метки пустых областей.
В `ranges` маска `cell_fields` выбирает запрошенные поля до пагинации.
Вложенные поля значений, оформления и правил ввода разбирай тем же
способом, что в Документах и Презентациях. Сохраняй `false` и ноль. Ячейка без выбранных
полей не занимает позицию в выдаче. Для `effectiveFormat` сверяй отличия
от стандартного стиля XLSX, включая формат результата формулы и пустые
ячейки со стилем строки или столбца. При пересечении с условным правилом
выгрузка не доказывает итоговый вид. При чтении с `formattedValue` сверяй
также унаследованное оформление до и после CSV.
`hyperlink` читает единственный адрес из внешней связи точной ячейки XLSX
или из `HYPERLINK` с подтверждённым текстовым результатом. Для формулы
бери HTTP(S) из литерала или одной ячейки того же листа. Учитывай общий
шаблон формулы и относительную позицию. Для внутреннего Office-адреса
и сложных формул проверяй ссылку по карточке выбранной ячейки. При
сочетании с `formattedValue` адрес сверяется до и после CSV. Для формы коннектора
пропущенная маска и явный `null` выбирают `userEnteredValue` и
`userEnteredFormat`. Старая форма с `url` или флагами без маски
сохраняет прежние поля. Введённую формулу подтверждает её выражение.
Текст ошибки в строковом кэше формулы Google не подтверждает
`effectiveValue.stringValue`. Для прямого строкового литерала сверяй
выражение формулы. `formattedValue` передаёт отображаемое значение из CSV.
Для редкого `errorValue` выбери центр точной ячейки в Chromium.
Свяжи текст с текущей ячейкой по свежему снимку адреса, значения и видимой
карточки ошибки. Текстовый кадр может сохранить закрытое сообщение.
Значение ячейки, заполненной результатом формулы массива, не выдавай как
введённое. Для `userEnteredFormat` проецируй подтверждённые отличия стиля
точной ячейки от базового, строкового и столбцового стилей. Сохраняй формат
пустой ячейки. Условное оформление и числовой формат формулы из XLSX не
выдавай как введённые. Тема, цвета и свойства без точного аналога остаются
в исходной проекции `includeFormatting`.
`includeValidation` читает правила XLSX с исходными формулами, ограничивает
области запрошенным диапазоном и сохраняет правила для пустых ячеек.
Для `cell_fields` проецируй `dataValidation` на каждую ячейку пересечения.
Смещай относительные ссылки от начала первой исходной области правила.
При запросе `formattedValue` сверяй выбранные поля правила до и после CSV.
Если XLSX не подтверждает условие, оставь доступными независимые поля
и исходное правило через `includeValidation`.
`includeFormatting` читает явные стили ячеек XLSX. Сохраняй ссылки на
тематические цвета. Не подставляй их вместо вычисленного оформления.
В XLSX Google хранит число закреплённых строк и столбцов в атрибутах
дробного типа. Целое значение вроде `1.0` сохраняет число закреплений.
Без `dimension` метаданные XLSX выводят границы из сохранённых ячеек и
объединений. Проверка объединений перед записью не вычисляет эту область.
Индекс выгрузки не является Google ID. Пагинация не подменяет источник.
Форма `get_spreadsheet_metadata` использует один исходный XLSX для свойств,
диаграмм и условных правил. Нативный `sheetId` берётся из подтверждённого gid.
`charts_only` возвращает свойства и краткий вид диаграмм без разбора серий.
`includeSheetIds` сверяет имя видимого листа и его gid в браузере. После
переходов проверь порядок и видимость листов по XLSX, верни исходную вкладку.
`view: "named-ranges"` читает определения из XLSX без смены листа. Область
имени определяется позицией листа в книге. Формулу возвращай как текст.
Поля листа и диапазона заполняй только для одной локальной A1-ссылки.
`read-workbook-format-rules` возвращает правила XLSX с исходными областями,
формулами и стилями. Вычисление оформления остаётся у Google Таблиц.
`read-workbook-charts` следует по внутренним связям листа, его рисунка и
диаграммы в XLSX. ID рисунка действует в выгрузке. Формулы серий возвращай
как данные. Позиции ячеек выдавай с единицы, смещения сохраняй в EMU.
Отдельная `chartsheet` сохраняет порядок вкладок. Она даёт диаграмму, но
не имеет сетки для чтения диапазона, вставки или CSV первого листа.
Создание через меню Диска связывает одну команду с подтверждённым URL
родительской папки. Фильтруй пункт меню и кнопку подтверждения до пагинации
контролов, сохраняя проверку имени и исходной папки в кадре подтверждения.
Папку после сохранения открывают только из выделенного
результата и сверяют её новую ссылку. Неизвестный Save не повторяется.
При создании редакторского файла по `folderUrl` используй меню указанной
папки и одну команду пустого редактора. После открытия и сохранения имени
сверяй точный ID файла по штатной ссылке в списке этой папки.
Слайдам с точным `#slide=id.<objectId>` соответствуют штатный PNG и нативный
маршрут `slide`. Сверяй ID до и после скачивания PNG, сохраняй гостевой
режим и чтение презентации целиком без указания слайда.
Для структуры с нативными ID используй подписанный общий список миниатюр
через `VISUAL_ORDERED_ITEMS_API`. Google-специфичные маркеры ленты и формат
ID задаёт навык. Сверяй порядок, выделение и нативную ссылку до и после
получения PPTX. `VISUAL_ORDERED_NUMBER_API` читает список по видимым номерам.
При визуальной сверке полной ленты выбирай номера по очереди и считывай
якорь каждого кадра. Сверь ID презентации и верни исходное выделение.
На хосте с `VISUAL_ORDERED_SELECTION_MARKER_API` выбор слайда также
подтверждает видимый дочерний маркер миниатюры. Он остаётся при фокусе в
ленте и открытом подменю переноса, когда класс выделенного номера пропадает.
Имена параметров `tab`, `gid` и `slide`, разметка истории, кнопки
выбора папки и адреса подготовки скачивания и печати задаются здесь в
подписанных `referenceRoutes` и `attachmentFilePolicy`. Рантайм проверяет наблюдаемый документ, ввод
и скачивание по общему контракту. При несовместимом `document-reference`
навык возвращает `EDITORS_HOST_UPGRADE_REQUIRED` до открытия браузера.
Метки текущей версии и меню определяет навык. Для клика по меню передавай
кадр выбранной карточки в `controlMatch.withinSelectedItem` и кликай по новому
кадру. Временное получение оригинала с неизвестным типом использует
`temporaryMimeType: null` при `trelio.visual-temporary-download/v2`.
Для чтения при `VISUAL_SCROLLPORT_MATCH_API` число слайдов из PPTX определяет,
нужно ли подгрузить ленту. Прокручивай только подтверждённую область ленты,
сохраняй выделение и верни исходную позицию прокрутки. После подгрузки
сверяй полный список с новой выгрузкой. Этот путь применяется к чтению.
Если начальный порядок и область прокрутки недоступны, в режиме «Только
просмотр. Режим» чтение может сверить якоря клавишами Home и ArrowDown.
Порядок до и после одной выгрузки PPTX должен совпасть, включая последний
слайд. Возвращай исходное выделение в том же файле и сеансе.
`insert-presentation-slides` применяет упорядоченные вставки по нативной ленте.
До первого ввода проверь все позиции. Перед кликом подтверди выбранный слайд
и тот же порядок. После клика сверяй единственный новый ID и все прежние ID.
При неопределённом исходе сохрани подтверждённые вставки и не повторяй клик.
Для `requests.createSlide` подтверди единственный пустой макет мастера
в PPTX. При другом макете опорного слайда выбери «Blank» в меню нового
слайда. Разрешены служебные поля даты, колонтитула и номера в макете.
Сверь тот же пустой макет и отсутствие объектов у созданного слайда.
ID, заданные вызывающим, требуют отдельного маршрута.
Для `createSlide.insertionIndex: 0` до записи проверь штатный пункт переноса
на непервом слайде. После создания после первого слайда сверь новый BLANK и
ID, затем перемести только его через меню. Подтверди полный порядок и PPTX.
Верхнее меню «Слайд» открывай по видимой метке на точном слайде.
Отмеченный Chromium элемент нужен для действия внутри открытого меню.
Для маски `slides.pageProperties.pageBackgroundFill` читай собственную
заливку слайда из той же выгрузки, что сверена с порядком нативных ID.
Заливку макета или мастера не выдавай как собственную.
Для отдельного `propertyState` используй подтверждённый тип заливки слайда.
У собственного фонового изображения возвращай `RENDERED` по запросу состояния.
Поля `solidFill` в этом случае отсутствуют. URL фонового файла из PPTX не выводи.
Для прямого sRGB используй один абсолютный `a:alpha` как долю непрозрачности.
`batch-update-presentation` меняет `isSkipped` у единственного выбранного
слайда через отмеченный пункт меню. Проверяй все ID и все флаги `show`
в штатном PPTX. При совпадении состояния не нажимай пункт повторно.
Для пакета `replaceAllText` используй «Правка → Найти и заменить» всей
презентации. До ввода рассчитай зависимые замены в тексте фигур и ячеек PPTX.
Сверь поля, регистр и число совпадений по кадру с кнопкой «Заменить все».
После одного клика перечитай PPTX и сверяй порядок, текст, таблицы и заметки.
После потерянного ответа повторяй только чтение при неизменной выгрузке.
`deleteObject` удаляет целый слайд по нативному ID через меню «Слайд».
После открытия меню перепроверь единственное выделение, затем одним кликом
удали слайд. По ленте и новому PPTX сверь порядок, флаги пропуска и доступные
свойства фона оставшихся слайдов. При неизвестном результате сохрани ссылку
цели и не повторяй удаление. Фигуры и последний слайд требуют отдельного маршрута.
`duplicateObject` выбирает один слайд по нативному ID и подтверждает его после
открытия меню. После одного клика «Дублировать слайд» сверь новый ID
сразу после исходного и доступное содержимое в штатном PPTX. Идентификаторы
объектов внутри выгрузки не входят в сравнение копии. Имя фигуры таблицы
исключай только для новой копии. Для исходных слайдов сверяй полную проекцию.
Экспорт связывай с проверенным порядком, даже если выделен исходный слайд.
При неизвестном результате повторно не дублируй.
`updateSlidesPosition` принимает нативные ID в текущем порядке без повторов.
Собирай группу у границы из исходной нумерации запроса, сохраняя порядок
выбранных слайдов и соседей. Для края используй один пункт «Слайд», для
промежуточной позиции — соседние шаги вверх или вниз. Если подтверждённая
выделенная миниатюра видна, кликни по ней для фокуса ленты. Подменю открывай
по точной видимой метке. Перед каждым переносом подтверждай выделение и порядок
после открытия меню. После каждого клика
сверяй всю ленту и доступные объекты PPTX. При переносе допускай перенумерацию
`Google Shape;<id>;p<N>`, если `<id>` совпадает с локальным ID объекта внутри
каждого PPTX. Прочие имена, альтернативный текст, геометрию,
текст, таблицы и заметки сверяй по-прежнему. Тот же подтверждённый снимок
используй для следующего шага. При остановке внутри запроса сохраняй число
перемещённых слайдов и последний подтверждённый индекс отдельно от завершённых
запросов. Если чтение на месте не подтвердило изменение, один раз открой тот
же файл без якоря слайда. Сверь весь ожидаемый порядок и PPTX до следующего
клика. Если порядок подтверждён, а штатная выгрузка недоступна, при повторном
открытии ещё раз сверь порядок и один раз запусти только выгрузку. При
неизвестном исходе не повторяй клик. Оставляй время на сверку до переданного
браузерного срока.
В смешанном пакете до первого клика вычисляй все позиции, проверяй цели
и BLANK-якоря. После каждого шага сохраняй проверенный префикс. Новые ID
назначает Google, обновления ссылаются только на уже известные ID.
Диск использует штатный поиск по браузерному URL и сверяет ID папки по native
reference. Текст папки ограничен видимой страницей. Для Презентаций native
reference сверяет файл целиком. Позиция слайда используется только для навигации.
Гостевой Chromium допускает чтение и штатную выгрузку открытых объектов.
Подготовка скачивания Диска через `auth_warmup` относится к личной сессии.
При проверке гостевого режима на новом host с этой возможностью проверяй
открытие публичной ссылки и получение файла через меню. Текст слайдов
читается из PPTX в порядке презентации. Заголовок слайда берётся из
заполненного поля заголовка. Макет может подтвердить роль поля по индексу.
`elements` читает объекты из дерева слайда и сохраняет уровни групп.
Координаты PPTX в EMU локальны для родителя. `exportId` относится к PPTX.
`read-presentation-outline {presentation_url}` принимает ссылку или нативный ID
и возвращает `slides` с нативными `objectId`, номерами, ссылками и заголовками.
Якорь ссылки фиксирует выделение. Текст, число объектов верхнего уровня
и число таблиц, включая вложенные в группы, бери из того же PPTX.
Для страницы без дерева объектов опускай счётчики. Крупный текст опускай
только когда даже одна запись не помещается на пустой странице ответа.
Краткий `view: "outline"` команды `read-presentation-structure` сохраняет `items`.
`read-presentation-text` принимает `presentation_id` или `presentation_url` и
возвращает текст всех слайдов с нативными ID в порядке презентации. Якорь
сверяет открытый слайд. `nextOffset` считает слайды.
С `includeSlideIds: false` возвращай весь текст по позициям одного PPTX.
Якорь и ID презентации по-прежнему сверяются браузером.
Маска `fields` для `read-presentation-structure` берёт `presentationId` и
видимое имя из проверки файла, ID страниц из ленты, `pageSize` из PPTX.
Для `slides.slideProperties.isSkipped` связывай `show` из штатного PPTX
с нативным порядком и не вычисляй признак по фону или мастеру.
Поля нативного API без подтверждённого источника не подставляй.
`tables` связывает строки и объединения с их фигурой PPTX. Ширины столбцов
и высоты строк возвращаются в EMU, когда выгрузка содержит все значения ряда.
`presentation_url` с `view: "table-cells"` даёт плоские ячейки с координатами
от 1, размеры сетки и нативный ID слайда. Для объединения возвращай ведущую
ячейку на её позиции. `nextOffset` считает таблицы в порядке PPTX.
Для большой таблицы передавай `nextCellOffset` как `cellOffset` вместе с
`nextOffset` и прежней ссылкой. Части сохраняют размеры сетки, ID слайда
и координаты ячеек. После изменения презентации начинай чтение заново.
`read-presentation-structure` по `presentation_id` без маски или по
`presentation_url` с `fields: null` читает страницы по порядку. Ссылка
без маски и без ID файла сохраняет режим таблиц. Якорь сверяет выделение.
С `slide_object_id` без `view` возвращай одну страницу по двум нативным ID.
Оба варианта берут свойства, объекты и ячейки из одного сверенного PPTX.
`nextOffset` считает слайды всей презентации или объекты выбранного слайда.
В `pageElements` связывай таблицу с её рамкой внутри одного слайда, включая
группы. У слайда есть нативный `objectId`, у фигур — локальный `exportId`.
`view: "slides"` даёт текст и таблицы, `view: "page"` — свойства и список
объектов без раскрытия ячеек.
`notes` читает текст поля заметок в связанной части слайда. Мастер подтверждает
роль по индексу поля. Текст мастера, номер слайда и колонтитулы вне результата.
Пустые заметки возвращаются как пустая строка. Если заполненное поле с
неустановленной ролью мешает подтвердить отсутствие заметок, верни `notesText: null`.
PPTX и PDF получаются через меню Google. Создание Презентаций требует
личной сессии и сохраняет действующий запрет повтора при неизвестном результате.
Новые и обновляемые браузерные навыки используют Chromium Trelio через
signed localAction во всех поддерживаемых клиентах. Переходы по HTTP(S) и
штатные файловые команды используют общий браузерный режим без перечня рабочих
доменов. Этот стандарт распространяется и на приватные навыки. Проверенный обычный
сценарий работает headless, защищённый ввод проходит в отдельном видимом
окне с той же lease. После сохранения проверяй доступ живым чтением.
Используй windowed Trelio для сценариев с доказанной несовместимостью
headless. Не сбрасывай вход или неизвестную отправку сменой режима.
Проверка российского юрлица следует [контракту навыка](platform-skills/check-russian-company/SKILL.md).
Для ФНС сохраняй скрытый запуск, для КАД и Федресурса — оконный по результатам
проверок. При изменении формы продолжай по свежему снимку в той же гостевой
сессии, сверяя ИНН. Отказ источника и неподтверждённый поиск всегда отличаются
от результата «совпадений нет». Все реестры восстанавливают один гостевой снимок
с одинаковым scope cookies. Проверка поля КАД остаётся привязана к КАД.
Проверяй CLI и package с публичной identity и последовательный запуск реестров.
GigaChat, Perplexity и DeepSeek передают вопрос через `parameters.browserText`
того же signed действия. Локальный runtime сам доставляет рабочий текст по stdin.
GigaChat, Perplexity, DeepSeek и Яндекс используют общий controller host:
`submit` отделён от ввода, `answer-ready` подтверждает новый полный ответ.
Живой smoke проверяет два хода в одной беседе и фактическое чтение нужного
первоисточника. Ссылки Perplexity и DeepSeek связывай с конкретным ходом.
У DeepSeek проверяй выбранное состояние «Умного поиска» и «Глубокого мышления»;
конец мышления не означает готовый ответ. В Яндексе отдельно проверяй выдачу,
чат Алисы и восстановление после ручной CAPTCHA. Одобрение и лимит попыток
задают общие инструкции рантайма. Минимум этого навыка учитывает первую
версию хоста с общим лимитом. Проверка выдачи и передача исходного запроса
в ручное окно описаны в [инструкции Яндекс Поиска](platform-skills/yandex-search/SKILL.md).
У GigaChat доступность режима
проверяется по новому ответу. Ссылки бесед, профили и параметры сессии непубличны.
КонсультантПлюс подтверждает доступ свежим поиском или документом после
входа. При истечении сессии защищённая локальная форма предлагает сохранить
логин и пароль для штатного POST на `login.consultant.ru`. Ручное окно
остаётся доступно при отмене, после неопределённого результата или когда
провайдер требует участия пользователя. Подписанный рецепт сохраняет
`returnUrl` сайта и требует рабочее поле поиска на `cloud.consultant.ru`.
Перед выпуском проверить с реальной учётной записью ручной и повторный вход,
пропуск сохранения и чтение после восстановления. Текст запроса передаётся
в `parameters.browserText` штатного signed
действия. Рантайм доставляет его по stdin. Старый путь в CLI сохраняется для
совместимости с существующими вызывающими кодами. Неизвестная команда
направляет к `commands` в том же signed runtime с прежним кодом отказа.
Проверяй редакцию, состав оригинальной выгрузки и повторное открытие
выдачи по [правилам навыка](platform-skills/consultant-plus/SKILL.md).
Пустой фильтр снимка проверяй через [сценарий открытия статьи](platform-skills/consultant-plus/SKILL.md#open-a-provision-inside-a-document)
в том же браузере. `read-search-controls` получает поле и кнопку в одном
кадре подписанного браузера, без значений полей. Используй поле активной
панели и отправляй запрос после ввода. В live smoke подтверждай чтение тела
статьи после перехода.
Для iPhone Mirroring читай [контракт](docs/iphone-mirroring-agent-skill.md):
`long-press` проходит тот же guardian, удерживает 500–1000 мс и не увеличивает
двухсекундный handoff. Отмена всегда отпускает собственную кнопку; ошибка или
отправленные события требуют снимка перед любым повтором.
Start/retry/wait-connected используют общий алгоритм ожидания: минимум три
секунды, два кадра exact окна с доступной AX-навигацией, единый bounded deadline.
Отсутствие OCR не доказывает подключение; проверяй серые переходы и отмену
production алгоритмом с внедрёнными часами, без HID/retry в observer.
При `iphone_in_use` проверь [ожидание в чате](docs/iphone-mirroring-agent-skill.md#iphone-in-use)
на виртуальных часах. Срок идёт от первого занятого кадра. Между проверками
освобождай очередь. Различай автоматическое подключение, кнопку Apple,
перехват во время действия и запрос код-пароля. Ввод не повторяй.
При [настройке Видеоповтора](docs/iphone-mirroring-agent-skill.md#mirror-setup)
проверяй первый запрос Apple и холодный старт без рабочего окна. Причина
и подсказка должны дойти до чата после очистки. Отдельно проверь отсутствие
окна без признаков настройки и одновременное присутствие двух окон.
Чтение названия Codex-чата в системном prompt проверяй с ограниченным host PATH:
тест должен пройти executable discovery и реальный subprocess protocol, а не
только получить подставленный заголовок. Сохраняй exact thread ID, общий deadline
и frozen native helper identity; путь CLI разрешается без расширения PATH.
Для session-bound запуска ID чата задаёт текущая hook-сессия host >=3.7.1,
не окружение persistent MCP. Provider minimum фиксирует эту зависимость,
чтобы старый bridge обновился штатным recovery до запуска пакета.
Для MAX чтение пустого личного диалога следует разделу «Пассивное чтение»
в [SKILL.md](platform-skills/max-web/SKILL.md): найденный телефон и отсутствие
распознанных сообщений сами по себе не доказывают пустую историю.
Вложенные `.history` в MAX образуют одну routed историю; выбор единственного
внутреннего контейнера не должен скрывать загрузку внешней оболочки.
Пассивный MAX `monitor` следует [контракту](docs/max-monitoring.md): один exact чат,
перекрытие native message ID, явный gap; display name не доказывает владельца.
Telegram/MAX native monitors выдают attention по аккаунту/mention/direct reply;
групповой текст и display name не определяют wake. Scheduled review cursor —
отдельный per-task WORK.md bookmark; source polling/ACK его не заменяют.
MAX `read-reference` сверяет native ID/revision и source scope в том же bounded DOM; source readers отклоняют дубли IDs/скрытое усечение media, обычное чтение сохраняет прежний ABI.
MAX source2.11 opt-in follows the SAME monitoring contract: native history49,
bounded v10/LZ4/MessagePack sender join and one-use browser-emitted read-state50.
Committed ACK needs full native unread coverage, including equal-time rows;
unknown outcomes are verify-only. Legacy v1 does not acquire owner identity.
No vendor source/real packet fixture, direct socket request or human session import.
MAX account discovery requires the browser's native full-sync19 + complete53 marker chain; each conversation retains its OWN cursor and original seed. Partial/unread/DOM lists never advance an account checkpoint. Source2.13 starts with zero hints; original server time selects only newer rows, never old unread. Full unread coverage remains independently required for ACK. See [monitoring](docs/max-monitoring.md).
MAX task policy v2 additionally denies model browser executable/window/budget
overrides. Legacy host refusal is preserved until common enforcement is verified;
the descriptor alone does not prove readiness or native owner identity.
Автоотписка email – host-only one-attempt RFC8058 после модельного разбора, по тому же [контракту](docs/email-monitoring.md#автономная-отписка-от-рекламной-почты).
В email-imap-smtp, telegram-mtproto и whatsapp-web файл `trelio-subscription.json` в подписанном
`runtime.files` объявляет совместимость с `trelio-passive-messages/v1`. Сохраняй
его при совместимых обновлениях. Host должен продолжать `monitor` с прежнего
cursor и читать `read-reference` с прежней семантикой revision и conversationKey
в пределах того же аккаунта и источника, без ACK и изменения прочитанности.
При несовместимости убери декларацию или согласуй новую версию протокола и тесты.
Декларация не даёт разрешения на наблюдение или действия по входящим сообщениям.
Для пассивного IMAP `monitor` читай [контракт](docs/email-monitoring.md): UIDVALIDITY, scoped checkpoint, finite readonly range; без ACK/новых задач.
Initial unread opt-in creates a separate bounded v2 stream under the original UID ceiling;
forward v1 remains independent of UNSEEN. Never reset an existing cursor or claim an atomic historical unread snapshot.
Opt-in conversation refs reuse bounded PEEK identity headers and the reply parser;
scope-bound hashes are routing hints, never sender/owner or task authority.
IMAP `read-reference` сверяет scoped identity до/после PEEK и exact UID/полный literal; общий literal budget списывается до allocation, metadata lines тоже суммарно ограничены. Отказ прекращает connection без LOGOUT; оба reader восстанавливаются, partial result не выдаётся.
IMAP exact ACK uses the same native guardian/account engine: identity/full-byte hash,
one additive Seen write, native FLAGS read-back and readonly reconciliation. Host
committed processing/ACK lease remain separate authority; see email-monitoring.
Коды входа и восстановления доступа следуют [защищённому почтовому контракту](docs/email-browser-authentication.md).
Для кода подтверждения контактного адреса в рабочей форме используй
[штатное чтение письма](platform-skills/email-imap-smtp/scripts/instruction-guides/part-07.md).
Чтение письма включает относящиеся к вопросу вложения. `read-attachment` сверяет
хеш исходного письма и кладёт файл в приватный временный каталог. После разбора
`release-attachment` удаляет копию по ID в том же контексте. Постоянное сохранение
остаётся отдельным действием. См. [почтовый сценарий](platform-skills/email-imap-smtp/scripts/instruction-guides/part-03.md).
No provider/site selectors belong in mail. Readonly UID baseline precedes any
browser input; exact sender/recipient/UIDVALIDITY and one code stay in private
pipes. Positive browser evidence and the SAME host ACK fence are required for
exact additive Seen. Lost delivery/STORE never grants replay or another mailbox.
Authoring profile uses ASCII SEARCH without CHARSET, Unicode synchronizing
literals and bounded metadata. Failures expose only implementation-selected
CONNECT/SELECT/POSITION/SEARCH/CANDIDATES/SIZE/FETCH/PARSE/VERIFY/CLOSE/RESULT stages;
never native exception text, mail content or a reason inferred from a stage.
Profile discovery validates the complete bounded UID result, then samples only
the newest 20 matches with explicit partial coverage and exact SIZE preflight.
Oversized mail is skipped without BODY; source-code delivery remains strict and
does not inherit this sampling or its relaxed evidence completeness.
Для почтовой отправки сохраняй исходные байты вложений, различай отказ SMTP
и неизвестный результат, не выводи raw reply; читай
[контракт диагностики](docs/email-send-diagnostics.md).
Почтовый браузерный резерв использует protected snapshot того же выбранного
ящика без списков сайтов, SSO и обязательной подписи кнопки аккаунта. Известный маршрут выбирается
автоматически; при сомнении агент ищет официальный адрес до вопроса владельцу.
При холодном запуске `preparing` сохраняет ожидание. Просьба войти следует
только после ручного handoff от `setup` или `open`, который показывает своё окно.
`view` сохраняет промежуточный статус, причину ручного режима и техническую
ошибку независимо от наличия сохранённого снимка. Навигация в этих состояниях
не выполняется.
Полный profile-auth snapshot и обычные browser controls –
[контракт](docs/email-webmail-fallback.md).
В защищённой форме почты проверяй введённые данные до сохранения.
Общий для формы и `doctor` код проверяет вход и NOOP без чтения и отправки.
При отказе оставляй форму открытой и сохраняй прежнее подключение. Передавай
только этап, разрешённые коды и безопасную подсказку по
[контракту диагностики](docs/email-send-diagnostics.md#проверка-подключения).
После успешного подключения через форму повторная проверка не требуется.
Восстановление SMTP выполняется в том же защищённом аккаунте через
`configure --repair-smtp` и сохраняет проверенную пару под общей блокировкой
конфигурации. Адрес сервера и контракт отправки сохраняются.
Явный SMTP-only режим почты задаётся в защищённой форме и сохраняется per-account:
читай [контракт подключения](docs/agent-skill-connections.md#режим-почты-только-для-отправки).
Не выводи его из ошибки IMAP; отключённые копии не являются сбоем или поводом
повторять SMTP. Протокольное чтение/reply блокируются до native unlock. Браузерный резерв
того же адреса доступен и без IMAP.
При выборе источника аккаунта агент объясняет локальное хранение и Agent
Secret, ведёт подключение из чата и проверяет вход. Переносимый аккаунт
использует актуальную карточку через signed `--agent-secret-account`.
Разовый импорт SMTP-only в локальное хранилище сохраняет one-use Run-bound
`secret-exec`. Значения получает только native worker через защищённый файл.
[Сценарий](platform-skills/email-imap-smtp/scripts/instruction-guides/part-09.md).
Для ответов в цепочке читай [контракт reply](docs/email-replies.md): provider
вычисляет адресатов/заголовки и связывает preview с source UIDVALIDITY, точными
bytes и account/company. Digest не разрешает отправку или повтор неизвестного
SMTP-результата; malformed source не исправляется догадкой.
Подпись ящика следует [контракту](docs/email-signatures.md): полный текст
проверяется с сохранённой подписью, её изменение блокирует отправку до нового
review; настройка не меняет credentials, company bindings или sending policy.
Готовность отдельной provider-сессии не доказывает результат другой попытки
авторизации. Сохраняй причину отказа и исключай автоматический повтор.
В Госуслугах новый запрошенный вход после системной разблокировки снимает
только `credentials_rejected` от предыдущей попытки. Проверяй старую запись,
новый отказ в параллельной сессии и сохранение `account_temporarily_blocked`.
Повтор команды в живой сессии и `resume` не снимают отказ.
Для входа по ссылке на организацию ЕСИА сопоставляй ID со штатным списком ролей
и одной видимой карточкой. Проверяй тёзок, смену порядка, запоздалый ответ,
выбор по названию и обычный вход физлица.
В Госуслугах различай [профиль организации и вход в ЕСИА](platform-skills/gosuslugi/references/secure-runtime.md#organization-profile).
Проверяй путь от карточки «Группы доступа» в личном кабинете до поиска по ФИО
в той же вкладке через snapshot, click и fill. Проверяй выбор системы, расширенный
поиск, обе ссылки в строке и ошибки после ручного клика. За пределами текста
различай загрузку, состав группы, пустую выдачу кандидатов и сообщение об
истечении сессии. В поиске сотрудников проверяй строку пустой выдачи
в скрытом меню, смену её подписи и обычный вариант с прежней подписью.
При загрузке и в соседнем фильтре такая строка не означает пустую выдачу
сотрудников. В инструкции сверяй имена фильтров
независимо от разбиения строк и окончаний LF или CRLF.
В проверках входа отличай лимит попыток от ошибки переадресации браузера.
Транспортная ошибка не должна сохранять отказ в данных входа.
Для делегированного выбора роли Госуслуг сначала используй свежий bounded
`review-role` той же auth-сессии. Загрузка карточек и ожидание после одного
клика не становятся ручным выбором; ошибка чужой command surface не доказывает
challenge. Осмотр не возвращает auth DOM/имена/поля и не повторяет вход.
`auth_submit_ambiguous` ordinary portal продолжай без вопроса только по live
`authRecovery=resume_available` и exact continuation того же session ID.
Один resume сохраняет unlocked record/sent-флаги/deadline; exhausted, closed,
credential gate и failed delegated transaction не открывают автоматический цикл.
Подготовительный выбор категории ФССП отличай от финальной подачи по
[контракту формы](platform-skills/gosuslugi/references/portal-applications.md):
exact origin/path, native non-submit button, отсутствие полей, полный экран
и actual container binding повторно проверяются перед кликом. Нельзя снимать
общий dangerous-label gate по одному слову «Подать» или разрешать отправку.
Ссылки на список начислений открывай прямым переходом по проверенному адресу.
Различие между переходом и оплатой проверяй в headed browser по
[контракту Госуслуг](platform-skills/gosuslugi/references/secure-runtime.md#переход-к-списку-начислений).
В тесте Госуслуг `browser-smoke.test.mjs` синтетический сценарий портала
проходит в одном браузере до проверки завершения процесса. Срок теста
не меняет время рабочей сессии.
На формах Госуслуг связывай варианты по ARIA. При отсутствии декларативной
связи проверяй один открытый combobox и его единственный listbox в общем
виджете. Не привязывайся к номеру услуги, тексту поля или CSS-классу.
[Контракт выбора](platform-skills/gosuslugi/references/secure-runtime.md#выбор-значений-формы).
Вложения на Госуслугах передавай через `page` с типизированным `upload`
по свежему ref поля или кнопки выбора файла. Проверяй реальный chooser той же
страницы и отдельно приём вложения формой. Финальные действия сохраняют
[действующие ограничения](platform-skills/gosuslugi/references/secure-runtime.md#самостоятельная-отправка-в-госключ).
Спорный клик на Госуслугах возвращает [текст для решения](platform-skills/gosuslugi/references/runtime-commands.md).
Проверяй переход к результату, отдельное разрешение на отправку, смену
назначения и однократность. Скачивание результата проверяй в той же вкладке
через HTTP и Blob с побайтовой сверкой и закрытыми правами файла. Сверяй
источник каждой загрузки по `Download.page()` и отслеживай popup карточки.
Общее число страниц Edge не определяет, какая вкладка скачала файл.
Редактор ходатайства проверяй на настоящем Quill той же версии, что публичный
компонент портала: native fill → user change → form model → переход → review.
Один textarea fixture не доказывает rich-text ввод. `contenteditable` ref
связан с actual editing host/owner; текст не становится label/metadata,
`inputVerified` подтверждает только ввод, mismatch не разрешает его повтор.
Символы проверяй по правилам конкретного поля: native pattern/maxLength до
input, скрытые backend validators по фактической валидации. Наблюдавшийся
отказ одного вида тире не становится общим алфавитом всех форм Госуслуг.
Подсказка ручного восстановления должна содержать официальный маршрут из
trusted source и сохраняться в закрытом статусе; provider text не задаёт её URL.
Нормальный cleanup и аварийный выход используют одну bounded projection receipt.
Причину отказа callback уточняй фиксированным кодом, без OAuth URL/параметров.
Стандартное согласие ЕСИА на просмотр профиля входит в уже разрешённый вход
на exact сайт: используй fixed private grant с полной повторной проверкой
экрана и одноразовым dispatch, без вопроса или ручного клика пользователя.
Неизвестные права/другие согласия сохраняют отдельное основание; generic click
не расширяется. Контракт – secure-runtime.md навыка Госуслуг.
Регистр `response_type=code` у Госуслуг допускает только четыре ASCII-буквы,
без trim/повторного decode/переписывания запроса. Другие OAuth modes и все
callback/state/method/duplicate/replay guards проверяются независимо.
Начальный OAuth request принимается как GET query либо наблюдённая HTML
POST-форма `application/x-www-form-urlencoded` в том же main frame/direct popup.
Query и body объединяются с сохранением дубликатов, body ограничен 64 КиБ;
значения остаются в RAM. Callback по-прежнему требует GET и exact state/path.
Делегированный helper реализует только ЕСИА: callback берётся из реального
request без карты внешних сайтов. После exact callback/state и внешнего
HTTP document commit он сразу отключает observation и возвращает те же
context/page. Request ancestry связывает redirect-параметры/токены сайта;
ошибки внешнего HTTP идут caller-у отдельно и не означают отказ ЕСИА.
Caller ГАС сохраняет optional UUID `accountId` verified Госуслуги descriptor
до helper-а и принимает optional host-v1 `controller` как проверенные пассивные
metadata, без чтения owner file, импорта модуля или смены собственного browser
lifecycle/lease; неизвестные/неверные bindings отклоняет до browser/consent IO.
Для входа в ГАС ждёт точный запрос helper после одного клика по форме.
Тайм-аут навигации Playwright после document POST не должен прерывать
наблюдение. Коды этапов ГАС и ЕСИА различаются.
[Контракт](platform-skills/gas-pravosudie/references/secure-runtime.md#сеть-и-авторизация).
Готовность кабинета проверяет вызывающий сценарий. Доступ к credentials
отзывается на callback, повтор transaction не разрешается.
Пошаговый caller Госуслуг не ждёт request/authenticated внутри очереди
browser-команд. Первый click может открыть только modal: observer сохраняет
доступность state и следующего разрешённого click в той же Page/helper.
Подачу ПОС ведёт provider-owned `createPosSubmission` по
[контракту формы](platform-skills/gosuslugi/references/pos-submission.md):
одна подготовленная Page, одноразовые clicks, HTTP stages без bodies и
связанный регистрационный номер. Возврат формы/успешный ЕСИА не разрешают
новый вход; preflight исправляется без потери файлов и принятой галочки.
Разрешение на exact подачу включает стандартный check-agree по этому контракту;
readonly controls меняются через связанные label, неизвестные согласия закрыты.
Advisory wait без запроса требует осмотра промежуточного экрана, а не повторного
входа, нового helper или выдуманного ручного challenge.
Для кнопки, которую потерял текстовый снимок рабочей формы, используй
[пример локального снимка и клика в той же Page](platform-skills/gosuslugi/references/playwright-client.md#caller-coordinate-dialog).
Ошибки caller/download не проходят через `safeAuthorizationFailure` и не меняют
verified callback. Оба concurrent promise сразу наблюдаются; `saveAs` завершается
до cleanup всех собственных ресурсов даже при отказе одного close. Проверяй
исполняемый пример из playwright-client.md, включая timeout раньше click и
общий close/expiry callback. Caller-owned Playwright использует signed opt-in
общего host controller >=3.24.0 через SAME admitted skill_run; terminal stdin
не является межходовым протоколом. Input JSON передаётся по physical realpath
собственного regular файла: guard проверяет все ancestors, в том числе macOS
`/var`/`/tmp` aliases. Полный JSON result ограничивается UTF-8 bytes, не symbols;
проверки private-file/reparse и unknown-outcome/no-replay не ослабляются.
Unknown response читается по прежнему UUID,
без нового submit, изменения auth proof или подключения к denied terminal.
Завершённый ESIA helper не владеет жизненным циклом browser. Следующая отдельно
разрешённая процедура может подключить новый helper к той же подготовленной Page
после verified callback и оценки прежнего бизнес-результата. Pending/failure либо
неизвестная подача не превращаются в replay; файлы/consent не пересоздаются.
Поздний claim после наблюдённого callback Госуслуг получает только return-only
доступ: ожидание verified HTTP/document и разрешённая роль без vault/key unlock.
Callback не открывает credentials повторно; worker без record сохраняет resume
и исходную lease. Проверяй настоящий worker без vault и задержанный browser return.
Для protected input обязателен [контракт продолжения](docs/agent-skill-connections.md#human-input-completion):
безопасный result/continuation без обязательного chat acknowledgement, с исходной
lease и отдельной mutation authority; тестируется submit и cleanup.
Тесты Markdown-контрактов сравнивают смысл после нормализации LF/CRLF:
переводы строк checkout не меняют инструкции и не должны ломать Windows gate.
При правке Python CLI проверяй кодировку настоящих stdout/stderr pipes:
StringIO и UTF-8 locale не воспроизводят ошибки Windows code page. Для Telegram
действует [контракт CLI](docs/telegram-mtproto-message-workflows.md#кодировка-cli).
Переход в provider venv проверяется настоящими процессами на каждой OS:
Windows не использует CRT exec overlay; argv, ожидание и результат ребёнка
сохраняются. Для Telegram – [контракт перехода](docs/telegram-mtproto-message-workflows.md#переход-в-локальный-python).
На POSIX после аварийного выхода bridge проверяй освобождение прежнего
файла блокировки из нового процесса, сохранение входа, независимость второго
аккаунта и единственность попытки отправки с неизвестным результатом.
Windows venv handoff удерживает только новую цепочку в parent-bound kill-on-close
Job Object; native parent-death/timeout regression проверяет освобождение lock.
Первый explicit Telegram login готовит только отсутствующий venv тем же bootstrap
до provider auth; existing sessions и read/task/ACK admission не расширяются.
GitHub запускает проверки на нужных ОС. Если машина не назначена, применяй
[частичный локальный прогон](docs/git-coordination.md#нехватка-машин-github).
Переключение всего CI требует подтверждённой проблемы оплаты или квоты.
Запуск Windows VM требует отдельного решения пользователя.

Теги skill-<skill-id>-vX.Y.Z и выпущенные package bytes неизменяемы.
Каждый release tag резервируй через `npm run git:integrate -- --tag <tag>` и подтверждай запуск его workflow
по [контракту выпуска](docs/release-process.md).
Межкомпонентный stand выбирай до CI по [влиянию diff](docs/release-process.md#выбор-межкомпонентного-стенда-до-выпуска):
совместимый provider patch не требует нового backend pin/deploy; неизвестный риск – full.
MAX принимает ссылки Fippo на задачи и сохраняет старый ключ журнала при откате.
MAX фото/альбомы следуют [контракту](docs/max-web-agent-skill.md#история-и-состояние-чтения):
read-only downloadRef связывает exact аккаунт/чат/сообщение с thumbnail bytes,
не с позицией или меняющимся CDN URL. При сверке оригинала просмотрщик
допускает только отличие параметра ширины плитки `fn=w_<число>`; остальной
адрес сверяется целиком. Ручное скачивание по ref открывает выбранную плитку
для визуальной сверки и не повторяет автоматическое сравнение адресов.
После фонового чтения для ручного скачивания получай ref через `read --headed`:
MAX может показывать разные миниатюры в фоновом и видимом окнах.
Refs не открывают mutation/ACK. V2 повторов связывает полную
упорядоченную последовательность проверенных миниатюр и точное вхождение.
При одинаковых миниатюрах и разных CDN URL одного альбома разрешено один раз
пассивно переоткрыть exact чат и заново проверить тот же ref до viewer click.
Постоянное расхождение остаётся неоднозначным, даже если thumbnail bytes равны.
Проверяй lazy tiles, ротацию URL, дубли и исходный OGG голосового по тому же
контракту. Удерживай passive read guard и прежние source/ACK проекции.
Выбор сообщения MAX сравнивает обе стороны в NFC и сохраняет исходный read.
Индекс обычного файла начинается с 1 внутри сообщения. См.
[контракт](docs/max-web-agent-skill.md#история-и-состояние-чтения).
MAX голосовые сначала расшифровывает штатным контролом exact сообщения.
`transcribe` сохраняет passive guard и допускает один click, без повторного
запроса при ожидании. Скачивание и локальная ASR – отдельные операции.
MAX read-only assist сохраняет штатный phone lookup для cold контакта;
точная home-search кнопка проверяется и host gate, и browser event fence.
Для Госключа в MAX проверяй оба варианта поля «Ссылка» в карточке бота –
кнопку и статический текст. Проверка адресата и живой тест описаны
в [контракте Госключа](docs/max-web-agent-skill.md#госключ).
Для каждой новой signed-runtime публикации нужна уникальная runtime version,
даже при изменении только инструкций; порядок — docs/release-process.md.
В Т-Банке различай настройку PIN и вход по нему по шагу и automation-id.
Один cancel-button встречается на обоих шагах. Проверяй смену заголовка,
подписи и порядка кнопок, разметку без отдельного маршрута, прежний PIN
и OTP при такой же кнопке. Для форм без меток проверяй «Придумайте код»
с единственным «Не сейчас» без кнопки установки, диалог поверх старой формы,
варианты для устройства и браузера, поздние подсказки и кнопки,
отдельно ввод существующего кода и смешанные запросы. При прямом входе число
полей не определяет назначение формы. После «Не сейчас» и resume повторного
нажатия быть не должно. В headed fixture проверь вход на основном и резервном
сайтах, переходы в обе стороны с сохранением адреса банка, готовность кабинета,
хранение по origin и отклонение похожих имён. При отмене загрузки
стартового документа проверь текущий адрес без второго перехода.
Блокировка перехода
и неизвестный экран не доказывают запрос подтверждения. См.
[контракт](platform-skills/t-bank/references/secure-runtime.md#контур-автоматического-входа).
Catalog `release.version` и executable `runtime.version` независимы. Patch
каталога не понижает реализованный protocol SemVer: перед выпуском проверь
готовый package на действующих native backend/host admission gates.
Provider-релиз не повышает версию Trelio, plugin или generic host.
В Telegram Web готовность определяется теми же явными элементами входа
или авторизованного приложения, что и проверка сессии. Общий видимый контрол
не подтверждает готовность. Неопознанный экран не открывает повторный login.
Signing остаётся на production backend. Публикация – guarded plan/apply с exact
artifact, digest, CAS и read-back. Сетевые ошибки: минимум три безопасных повтора;
перед повтором неоднозначной записи сначала проверь фактическое состояние.

До commit: узкие проверки, git diff --check, полный diff и аудит публичности.
Commit на русском, только файлы задачи. Запусти `npm run git:integrate`: очередь
публикует branch/PR и проверяет exact hosted CI перед main. Затем обнови чистый canonical main и удали только свой
clean merged worktree и ветку. Новая лицензия без решения пользователя не вводится.

`Public source boundary` и check-public-source.mjs проверяют tracked snapshot
перед каждым push. Корпоративные исходники не копируются даже как fixtures.
Публикация исходников не разрешает перенос application identity. Telegram CI
собирает только credential-free `.skilltmpl`, не читая release environment.
Backend добавляет exact supported input перед подписью; template не может
устанавливаться как обычный package. Контракт — docs/release-process.md.

Новый Node provider регистрирует ci.json внутри своей папки; подготовка и
полный тестовый entrypoint принадлежат provider. Изменения такой регистрации
выбирают только его OS. Изменение общего selector/workflow/executor сохраняет
полный gate; [контракт](docs/github-actions-execution.md#выбор-provider-проверок).

[Редактор статей](platform-skills/article-editor/SKILL.md) содержит полный
процесс написания, редактуры и разбора без своего runtime. При изменении
проверяй написание по разрозненным источникам, расходящиеся измерения,
оговорки и авторские ограничения при редактуре. Для обзора проверь неполные
замеры и известную связь автора с участником. Для плана по запросу и текста
для площадки с ограничениями проверь точный формат результата. Примеры
в SKILL.md должны объяснять редакторское решение. Реальные рабочие черновики, пробы на
корпоративных материалах и копия книги остаются за пределами публичного исходника.

[SEO для Яндекса](platform-skills/seo/SKILL.md) использует опубликованные навыки
Вордстата и поиска. Перед выпуском сверь доставку двух пустых XLSX и двух
справок: исходник использует относительные ссылки, каталог — ссылки на один
принятый коммит. Измеряй байты проекции с этими ссылками и полный MCP ответ.
Рабочие снимки, адреса таблиц и данные сайтов остаются вне публичного исходника.

В [замере Яндекса](platform-skills/seo/references/yandex-serp.md) проверь две
полностью прочитанные страницы с 9 + 9 органическими результатами и доступной
третьей. Ожидается полный снимок из 18 позиций без перехода на третью страницу,
`>18` при отсутствии домена и те же данные для кластеризации. Непрочитанная
вторая страница оставляет замер неполным. В шаблоне различай число страниц
в настройках и фактическую глубину в результатах.

Для Вордстата сверь заголовок операторного отчёта, ноль и незамеренные
значения, разные регионы и возобновление очереди. Для кластеризации проверь
попарный порог на трёх запросах, где крайние не проходят, и переиспользование
выдачи при смене порога. В недельных позициях дополняй прежний срез без
дублирования недели и проверяй формулы после добавления среза. Сверяй формат
пустых XLSX и облачной книги.

В [техническом аудите](platform-skills/seo/references/technical-audit.md)
проверь старт с трёх кабинетов до обхода даже при замерах только в Яндексе.
Если Яндекс уже подключён, в Google нет доступа, а в Bing карта импортирована,
ожидай в начале отчёта рекомендацию получить доступ к Search Console у владельца
сайта. Не отправляй карту повторно в Bing. Продолжай публичные проверки.
Различай подтверждение прав, обработку Sitemap и индексацию. Подключение,
отправка карты и публикация правок требуют поручения пользователя.

Для текстового навыка используй `ci.json` с `kind: instruction-only`.
Изменения только в папках таких навыков проходят проверки инструкции и
публичных исходников. При изменении рантайма или общего CI сохраняй их
штатные проверки.

Основная инструкция новой публикации ограничена 16 КиБ UTF-8 после trim;
подробные сценарии остаются доступными в signed package. `guides` возвращает
точные native пути/размеры/SHA-256 до provider credential/native/browser IO;
host admission и общий выбор account выполняются отдельно. Все части обязательны
до рабочих команд, читаются отдельно и целиком. Неполный текст блокирует действие.
Gosuslugi использует сценарную карту, остальные разделённые инструкции – все
части по порядку. Регрессии реконструируют исходный SHA-256 с учётом только
переноса относительных ссылок и LF/CRLF; проверяют материализованный package
с настоящим CLI без identity/credentials, включая Python isolated mode.
Markdown-навыки без package содержат полный компактный контракт в SKILL.md;
сокращение проверяет каждый прежний safety/evidence/approval/replay сценарий.
`giga-concierge` использует существующий Telegram/MAX через его текущий signed
контракт: нет собственного connection/runtime либо автоматической установки
зависимости. Exact bot/account и исходный диалог сохраняются; timeout не
разрешает повтор звонка/брони или смену мессенджера. Source и live readiness
различаются; полный контракт находится в platform-skills/giga-concierge/SKILL.md.
Почта России выбирает заголовок до оплаты. На карточке нового исходящего
`complete-sent-letter` связывает точный видимый трек с переименованием и
сверкой после reload до скачивания и передачи работы. Tracking открывается
в том же browser context. Исходная карточка сохраняется для скачивания.
Непроверенное название остаётся отдельным результатом с причиной и
переносится через checkpoint. Неизвестный Save сначала сверяется через
`verifyOnly` без записи. Чек требует проверки новой вкладки либо скачивания
и сохранения файла через общий browser-controller.
Для нового входа Почта выбирает подписанную команду кабинета с полноценным
Playwright и допущенным Госуслуги client до обычного визуального браузера.
Почтовый caller владеет страницей, Госуслуги – ЕСИА и её сроком. Ошибка iab
сама по себе не открывает ручной вход. Запасной ручной путь требует выбранного
пользователем режима либо подтверждённого ограничения до отправки команды
входа. Human challenge продолжается на той же странице, неизвестный исход
не открывает повтор. После callback проверь кабинет в видимом окне, затем
в headless Chromium того же caller. Состояние Почты переносится только в памяти.
На `/login/choose-account` после подтверждённого ЕСИА callback выбирай один
точный видимый аккаунт Почты через `cabinet-advance`. После возможного клика
только перечитывай результат в той же сессии.
При переключении открой адрес «Входящих» из рабочего кабинета, если он
показан. Публичная главная Почты может остаться страницей входа.
Рабочие команды идут на новую страницу после проверки. При отказе переключения
исходное окно сохраняется; новый логин не запускается. До релиза проверь живой
кабинет после переключения, а не только возврат ЕСИА.
Вход в tracking проходит через ссылку «Войти», отдельную страницу Почта ID и
явный выбор Госуслуг в том же browser context. Отсутствие запроса ЕСИА проверяют
по текущему этапу и результату той же команды до решения о повторе. Перед выпуском
проверять реальный публичный переход до запроса ЕСИА без доступа к credentials.
Для известного трека после возврата на `/account` переходить прямо в tracking
в прежней вкладке. `rename_tracking_card` выполняет поиск, один Save и read-back
в подписанном модуле. Тесты проходят через фактический обработчик команд
и проверяют прежнюю карточку, точный трек и результат записи после reload.
Общий CI блокирует превышение у любого текущего provider source. Полный MCP
результат независимо ограничен 40 000 байтами на final backend/host boundary;
offline envelope fixture не заменяет live проверку personal layers при выпуске.
Основная инструкция и файлы `scripts/instruction-guides/*.md` навыка
`google-editors-web` сохраняют LF на всех checkout. CRLF расходуют бюджет
ответа MCP и лимит каждой инструкции в пакете без изменения текста.

## Сравнение по данным сервисов

[wildberries-buyer](platform-skills/wildberries-buyer/SKILL.md), [2gis](platform-skills/2gis/SKILL.md), [apple-photos](platform-skills/apple-photos/SKILL.md), [yandex-go](platform-skills/yandex-go/SKILL.md), [cdek](platform-skills/cdek/SKILL.md), [fns-receipts](platform-skills/fns-receipts/SKILL.md), [kinopoisk](platform-skills/kinopoisk/SKILL.md), [kontur-diadoc](platform-skills/kontur-diadoc/SKILL.md), [yandex-direct-metrika](platform-skills/yandex-direct-metrika/SKILL.md)
используют визуальный браузер и локальную команду `analyze`. Проверяй
упакованный ввод, повторное чтение после смены вёрстки и спорные строки
на обезличенных примерах. Хост сравнивает содержимое подписанных файлов
`trelio-visual-guest-profile.json` и `trelio-browser-text-input.json` с
`{"schemaVersion":1}` после trim. Сохраняй компактную запись и проверяй её
внутри пакета. Во всех девяти навыках `analyze --local-guest` принимает
данные без входа. Гостевой браузер доступен только для Wildberries,
2ГИС, СДЭК и Кинопоиска. Остальные требуют личный аккаунт для браузера.
В живой проверке различай доступ к сайту,
вход и доступ к нужным данным. Не включай реальные документы в тесты.

[ГИС ЖКХ](platform-skills/gis-zhkh/SKILL.md) делегирует ЕСИА клиенту
«Госуслуг». Перед доступом к документам сверяй возврат в то же окно
и роль гражданина. Проверяй расчёт на двух квитанциях одного счёта.
Живая проверка входа сама по себе не разрешает отправить показания.

## Координация Git и релизных версий

Instagram Web использует управляемый Chromium и доверенное сравнение адреса
до и после чтения по точной ссылке. Direct, навигация, ввод и штатные файловые
действия используют тот же browser owner и выбранный аккаунт. Не добавляй
provider-ограничения на разделы, действия или форматы без требования пользователя
или проверенного технического контракта. Сохранённый снимок и адрес не доказывают
вход или наличие контента. Ручной вход сохраняется только в выбранный личный
аккаунт, отдельно от гостевой сессии. До выпуска нужен живой browser smoke.
Instagram использует общий переход Chromium по HTTP(S), в том числе на Facebook
при ручном входе. Снимок cookies и проверка документа сохраняют область Instagram.
Ручной вход открывает главную страницу Instagram. При прямом открытии
`/accounts/login/` во время проверки сайт вернул HTTP 429.
Для [голосовых в Direct](platform-skills/instagram-web/SKILL.md#голосовые-в-direct)
проверяй, что агент читает встроенную расшифровку без отдельного вопроса
о Meta даже при недоступной выгрузке. Проверь локальное распознавание через
плеер того же сообщения и отказ обоих способов без обращения к собеседнику.

Проверка доменов Рег.ру использует гостевой браузер. Статус привязан к точному
имени, доступность требует предложения регистрации, лимит останавливает список.
[Рабочий сценарий](platform-skills/regru-domain-check/SKILL.md).

Для [обычного веб-поиска](README.md#public-web-search) сверяй общую формулировку
в подсказках с гостевым режимом собранных пакетов. Проверяй выбор по задаче
без заданного порядка и сохранение явного выбора пользователя.
Проверяй команду прокрутки из каждой инструкции через обработчик навыка.
Точка внутри нужной области и её кадр берутся из одного свежего снимка.

Яндекс Поиск использует подписанный guest-profile opt-in общего host.
Проверяй запуск с пустым списком привязок и сохраняй выбор существующего
аккаунта. Minimum host должен поддерживать этот opt-in.
Регион и номер страницы передавай в типизированном вводе Яндекс Поиска.
Одинаковые параметры должны приводить к одному обычному адресу при поиске,
ручной проверке и восстановлении. Проверяй паузу для новой страницы и
первую страницу без `p`. Значения запроса, региона и страницы должны
оставаться отдельными параметрами. `rstr` и `within` не входят в адрес.
Сетевой сбой с `documentDiagnostic.recovery=resume_browser` обслуживает общий
`resume-browser` с исходным browser sessionId. Проверка региона, номера
страницы и полной органической выдачи остаётся в
[навыке Яндекс Поиска](platform-skills/yandex-search/SKILL.md).
`read-search-page` сверяет фактический адрес из браузерного рантайма и
возвращает только основной заголовок и ссылку каждой органической карточки.
Выбирай карточки обычных веб-результатов по разметке Яндекса, а основную ссылку —
по заголовку самой карточки. Ссылки спецблоков, рекламы, быстрых ответов ИИ и
вложенных разделов не получают органическую позицию. Разметка «Промо»
может не содержать ARIA-метку и рекламный редирект. В таком случае используй
маркеры рекламного компонента Яндекса. Запасную форму заголовка рассматривай,
только если в этой карточке нет основной формы. Заголовочная ссылка
`tr-page.yandex.ru/translate` уступает видимой заголовочной ссылке на оригинал
в той же карточке. Проверяй, что карточка с одним переводом остаётся доступной,
а две разные ссылки на оригиналы остаются неоднозначными. У распознанной карточки без
единственной основной ссылки снимок остаётся неполным. Нулевую выдачу
подтверждает явное сообщение Яндекса.
Проверять фильтры, неверный регион и страницу, порядок карточек, рекламу,
неполный результат и подтверждение готового запроса перед переходом.

Яндекс и Google продолжают обычный поиск в уже открытой вкладке, когда host
подтвердил выдачу по исходному запросу. Просьба пройти CAPTCHA опирается на
свежий видимый признак. Сетевой отказ и состояние ручного управления сами по
себе его не дают. Публичный сценарий закреплён в инструкциях обоих навыков.

[DuckDuckGo](platform-skills/duckduckgo-search/SKILL.md) и
[Bing](platform-skills/bing-search/SKILL.md) используют отдельные гостевые
профили и тот же браузерный контроллер. Host передаёт типизированный текст
запроса по stdin.
Выдача подтверждается по свежему кадру с запросом и результатами. Переход
к публичному источнику использует обычную навигацию в той же сессии.
При выпуске проверяй гостевое открытие, два разных запроса и чтение
первоисточника через каждый подписанный навык.

[Яндекс Диск и редакторы](platform-skills/yandex-editors-web/SKILL.md) используют
signed Chromium Trelio и отдельное подключение Яндекс ID. Открытая ссылка Диска
доступна в гостевом сеансе. Для таблиц и слайдов различай текст, видимый холст
и полное содержимое скачанного XLSX/PPTX. Ввод доставляется через
`parameters.browserText`. После возможной правки перечитывай тот же файл.
Сценарии живой проверки описаны в
[проверках браузера](platform-skills/yandex-editors-web/development/browser-smoke.md).

Яндекс Вордстат использует выделенный личный профиль и штатный ручной вход
в видимом Chromium Трелио. После сохранения подлинный доступ подтверждает
новая статистика в headless. До выпуска проверь с тем же профилем повторный
запуск и штатный CSV. Сохраняй операторы запроса и активные фильтры.
[Контракт навыка](platform-skills/yandex-wordstat/SKILL.md).

Первый выпуск нового публичного или приватного навыка — `1.0.0`.
Для новых публикаций используй версию от `1.0.0`. Для оставшихся `0.y.z`
подготовь следующую версию `1.y.z` с сохранением старой в истории.
См. [порядок выпуска](docs/release-process.md#номер-первого-выпуска).

Повторяй упавшие задания в том же GitHub run. Интеграция и tagged workflow
принимают последнюю запись каждого обязательного задания того же SHA.
Успешные задания других OS сохраняют силу, пока их собственный результат
не изменился. Отдельный более новый запуск с ошибкой блокирует публикацию.

Для незапущенного задания используй [правило нехватки машин](docs/git-coordination.md#нехватка-машин-github).
При изменении нативного workflow синхронизируй его с `scripts/local-native-tests.mjs`
и запусти `npm run test:git-coordination`. Сохраняй выбор реальной архитектуры,
полный состав проверок и привязку доказательства к попытке конкретного задания.
Теги могут только проверить уже записанный локальный результат.
В обоих маршрутах тестов WhatsApp и в проверке Apple Calendar используй
одноразовую связку из `scripts/local-vault-tests.mjs`. Не переноси личную
связку в CI. Для Apple Calendar сохрани стандартное расположение npm рядом
с выбранным Node.js во временном каталоге. Не дописывай файлы в кэш npx.

После commit – `npm run git:integrate`: очередь до fresh fetch/rebase, final CI
и guarded push/read-back. Вливания идут FIFO перед ожидающим релизом.
`releaseRole=observer` читает результат исходного тикета. `git:push-main` служит
внутренним transport. Разрешённый релиз резервирует exact tag до CI через
`npm run git:integrate -- --tag <tag>`. Старые wrappers/boolean не дают admission.
После checkout установить pinned maintainer dependency через `npm ci --ignore-scripts`.
Контракт, recovery и границы общего кода – [git-coordination](docs/git-coordination.md).
Очередь и GitHub Actions используют общий [выбор CI-проверок](docs/github-actions-execution.md#выбор-provider-проверок),
включая проверку полного удаления навыка по дереву точного коммита.
Временный отказ GitHub GET и точный TCP dial timeout до HTTP-ответа обрабатывает
общий hosted verifier в том же тикете. Новый проход заново проверяет весь attempt.
При HTTP 502 на странице заданий verifier дочитывает с того же места
меньшими страницами и проверяет полный набор заданий.
Ожидание hosted CI в agent-skills имеет общий бюджет три часа после начала
проверки. Время в FIFO до захвата тикета учитывается отдельно.
В macOS Codex обычная задача использует `git:integrate -- --finish-worktree`.
До worker общий maintainer service сохраняет chatFollowUp исходного чата. После
подтверждённого admission и сопровождения заверши ход; terminal result придёт
в native-очередь. Если служба не запустила Codex, она повторит запуск сама.
После попытки записи проверяй доставку без повторной отправки.
Exact status/remote read-back и --ack получения обязательны,
callback не даёт нового push/release authority. Один чат может сопровождать
несколько clone/ticket независимо. Model heartbeat не создаётся. Без native
context автоматического возврата нет; release/explicit --wait синхронны.

Факсимиле использует выбранный локальный аккаунт или файловый секрет.
[Контракт](platform-skills/document-facsimile/references/workflow.md#карточка-agent-secrets).

## Обязательная диагностика отказа

Каждый исполняемый навык подключает общий сериализатор из `platform-skills/tools`.
Обновляй его закрытые причины в `diagnostic-codes.json` вместе с обработчиком.
Возвращай один документ с кодом и `diagnostic`. Сохраняй прежний регистр
публичного кода и известный результат записи. Для неверного аргумента сохраняй
закрытый код проверки, не печатай argv. На Windows нормализуй обе стороны
сравнения пути CLI (включая короткие имена 8.3). Почта обязана вернуть один
закрытый отказ уже при разборе привязки аккаунта, до запуска worker. Занятость
сеанса Telegram подтверждай только на этапе session_lock. Разбирай только типизированные
свидетельства. Не угадывай причину по тексту исключения и не повторяй запись
при неизвестном исходе. `diagnose` сверяет сериализатор с подписанными восемью
сценариями и явно оставляет соединение с провайдером непроверенным.

Для Markdown и Remote MCP используй один блок `trelio-diagnostics` с read-only
проверками в SKILL.md. Для совмещённого навыка нужны обе проверки.
После штатной подготовки пакета и до публикации запускай
`node platform-skills/tools/verify-skill-diagnostics.mjs <skill-id>`.
Проверка использует чистое окружение и синтетический ввод. Не подставляй
действующие данные подключения. Для Telegram проверяй только template.
В тестах пакетов Telegram, Т-Банка и WhatsApp проверяй также ранний отказ
CLI с неверными аргументами и отказ `diagnose` при неполной или отсутствующей
матрице. Проверяй, что подмена версии, причины HTTP-ошибки или разрешения
на повтор операции обнаруживается даже при сохранении всех восьми сценариев.
[Общая проверка](scripts/test-support/packaged-refusals.mjs)
изменяет только распакованную тестовую копию.
