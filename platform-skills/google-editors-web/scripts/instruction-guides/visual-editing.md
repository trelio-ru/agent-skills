## Визуальное продолжение

`read-presentation-structure`: `slideId` без `id.` или `url` с `#slide=id.…`.
`includeSlideIds` сверяет ссылки по ленте и PPTX.
`tables` даёт геометрию EMU и ID PPTX.

Для надписи в Slides сверь `slideId` и `elements`. Открой «Вставка →
Надпись», кликни один раз по свободной области свежего кадра. Подтверди
новую рамку и фокус, введи текст. Сверь надпись и прежние объекты по PPTX.

`commands` описывает `read-text`, `screenshot`, `click`, `type-text`, `key`,
`scroll`, `download-attachment`. После изменения обнови кадр того же аккаунта,
файла и вкладки. Приглашение, публикация, перенос и удаление требуют
отдельного поручения.

Для `errorValue` сверь ID книги и gid и кликни в центр ячейки. Свежий
снимок должен показать адрес, код и карточку ошибки. `read-text` может
сохранить прежнее сообщение. `#REF!` с карточкой даёт `REF`
([типы Google](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/other#ErrorType)).

`read-file-comments` читает точный файл в личной сессии. Адрес — `id`/`url`
(включая `/open?id=…`, `/file/d/…/view`) или `*_id`/`*_url` с префиксом
`document`, `spreadsheet` или `presentation`. `page_size` — 10, до 20.
В том же файле и сеансе передавай `nextPageToken` как `page_token` (сначала
`null`). Прежние поля — `limit` и `cursor` из `nextCursor`.
`include_deleted: true` недоступно. Карточка даёт привязку, текст, ответы,
время Google либо `displayText` с `textLimited`. В Таблицах панель включает
другие листы. `sheetCellRange` даёт имя и A1, gid сверь по
`read-workbook-structure {url,includeSheetIds:true}` той же книги.

`list-file-revisions {fileId,pageSize?,pageToken?}` или `{url,limit?,cursor?}`
сверяет ID и открывает историю редактора или файла. Продолжай по `nextCursor`
в той же сессии. Размер страницы 10, максимум 20. `label` — название или дата
Google, `authors` — видимые имена, `authorsLimited` — усечение.
`previousRevisionRef` указывает на предыдущую видимую версию.
`select-file-revision {url,revisionRef}` проверяет файл и порядок карточек,
открывает версию в той же сессии. Смотри холст через `screenshot`. Для другой
версии бери её `revisionRef`. В Таблицах включается показ неизменённых строк,
если есть флажок. Для отдельной копии по просьбе пользователя —
`copy-file-revision` с `{url,revisionRef,newTitle}` в `parameters.skillInput`.
До сохранения навык сверяет «Мой диск» и отключённый перенос доступа,
возвращает ID копии и ссылку исходной версии.

`read-drive-metadata {url}` или `{fileId,fields?}` сверяет ID и опускает
невидимые поля. Маска `id,name,webViewLink,size,mimeType,parents,trashed`
выбирает свойства. `parents` сверяет ID папки и файла через «Показать путь
к файлу». Для отсутствующего `size` обычного файла возьми байты строкой из
`download-drive-original.sizeBytes` того же ID. Смена ID даёт
`EDITORS_TARGET_UNVERIFIED`.

При отказе `general_access` до записи сверь сессию, ID и вкладку. Открой
закрытый диалог через настройки доступа. При пустом `read-text` читай «Общий
доступ» по снимку.
Видимость в поиске по кнопке неизвестна. Закрой Escape без изменений,
сверь цель.

`remove-public-link-access {url}` только проверяет уже закрытый режим.
Для снятия активной ссылки по прямому поручению сверь
`resolve-drive-folder-item {url:"root",name,fileId}` с `native_drive_row`
и `parentUrl` «Моего диска». Открой тот же ID и свежий диалог. Убедись,
что текущий аккаунт владеет файлом, сверь остальные права и источник ссылки.
При наследовании, доменном доступе, другой аудитории, переходе к папке
или неполных данных остановись. Только для «Все, у кого есть ссылка»
на самом файле выбери «Доступ ограничен» один раз. Сохрани один раз,
если свежий кадр подтверждает выбор и Google ждёт сохранения. Публикацию
не меняй. При сбое прекрати запись. Не повторяй клики. Заново открой файл
и диалог, сверь ограниченный режим и сохранность остальных прав.
Без подтверждения верни `unknown`.

`rename-file` с `{url, newTitle, title?}` использует диалог
просмотра файла и проверяет имя по прежнему ID. При неопределённой записи
перечитай свойства того же файла.
`move-drive-file`: `{fileId,addParents,removeParents,name?}` или
`{url, sourceFolderUrl, destinationFolderUrl, title?}`. Укажи обе папки.
Навык сверяет ID в picker и обе папки после клика. Затем меняет имя, если задано.
При `unknown` сверь
`reference` и обе папки. Вопрос Google о доступе решает пользователь.

`list-drive-file-versions` открывает «Управление версиями» по ссылке или
ID обычного файла. `folderUrl` ограничивает поиск. Сверяй ID по ссылке строки.
Даты и авторы — из Google. `nextCursor` для того же файла и сессии.
`fetch-drive-file-version` принимает `{url, revisionRef, folderUrl?, view?, offset?, limit?}`.
`revisionRef` учитывает ID, порядок истории и сессию. `view: "original"`
даёт файл с SHA-256. По умолчанию `"text"` читает TXT/CSV (UTF-8), тело DOCX или текст
слайдов PPTX с датой и автором версии. При `drive_download_preload`
сверь историю по ID в новой сессии.
`upload-drive-file-version`: `{url,file,folderUrl?}` или
`{fileId,file_uri,folderUrl?,name?,addParents?,removeParents?}` через
`parameters.skillInput`. Путь абсолютный. Для нового файла — `upload-drive-file`.
Укажи обе папки для перемещения после сверки байтов. Затем меняется имя.
При сбое сверь `reference`, историю и обе папки без повтора.

Для пустого файла Docs, Sheets или Slides задай `folderUrl` и `title`
при создании. Навык задаёт имя и сверяет новый ID в папке.
При `unknown` проверь папку и доступную `reference`. Повтор может создать дубль.

`copy-file` и `create-presentation-from-template` принимают
`{url, newTitle?, destinationFolderUrl?}`. Шаблон можно задать по ID.
Папку задай ссылкой, ID или `root`. Копия редактора создаётся в «Мой диск»
без переноса доступа и комментариев. Навык сверяет ID в целевой папке.
Отдельное решение Google о доступе передай пользователю.
При заданной папке навык использует временное имя и переименовывает
копию по подтверждённому ID. В Таблицах это же помогает найти копию
после сбоя открытия. При неизвестном исходе сверь `reference`,
`copy.temporaryTitle`, `copy.targetTitle` и обе папки.

Для обычного файла сверяй SHA-256 и новый ID.

`duplicate-sheet-in-new-spreadsheet {url, sheet, newTitle, newSheetName?}`
копирует лист в новую книгу. `url` — ссылка или ID книги. Если задан gid,
он должен соответствовать `sheet`. Пропусти `newSheetName` или передай `null`
для сохранения имени листа. Результат — новый ID книги и URL с gid.
При `unknown` сохрани полученную ссылку и сверь файл без повтора.

Чтобы скопировать лист в существующую книгу, вызови
`copy-sheet-to-spreadsheet {url, sheetId?, destinationUrl}`. Обе книги можно
указать ссылкой или ID. Исходный gid можно передать числовым `sheetId` или
в ссылке. При двух указаниях они должны совпасть. Команда сверяет точный
адрес в окне выбора Google и ищет новый лист в целевой книге рядом с
прежними. Для копии в той же книге используется «Создать копию». Пакет может
перечитать панель и нажать кнопку заново только после подтверждённого отказа
до первого нажатия. При `EDITORS_ACTION_UNKNOWN` проверь вкладки по
возвращённой ссылке перед дальнейшими правками.

`search-drive {query, limit?, cursor?}` принимает `title:"Название"`.
`recent-drive-files {limit?, cursor?}` читает «Недавние». Обе команды
дают ID по ссылкам строк, 1–20 (по умолчанию 5). Курсор для той же
сессии и порядка.

Для свойств кандидата вызови `recent-drive-files {inspectRow:{id,name,rowIndex}}`
по результату списка. Проверь «Открыто» текущим аккаунтом и «Изменено»
на `screenshot` панели. Файл остаётся закрытым. Часы без заголовка
недостаточны для `require_viewed_by_user`. В «Моём диске» и «Доступных мне»
сверь «Дату просмотра мной» от новых к старым. Для «Доступных мне» читай
ID через `search-drive` с `sharedWithMe` в `special_filter_query_str`,
при сбое используй `topn: 1`. Курсор `next_page_token` передавай в
`page_token`. Выбери до `top_k` по просмотру, затем отсортируй по правкам.
При равных датах сверь порядок ID в поиске по «Дате изменения». Верни
сортировку. Отметь частично подтверждённый отбор или порядок.

В Sheets сверь адрес ячейки на свежем кадре, введи значение в строку формул,
нажми Enter один раз. Перечитай через `read-sheet-range`, формулу также через
`read-sheet-formulas`. До правки блока сверь область и влияющие на адреса строки.
После неясного ввода только читай. Для оформления, вкладок Docs, комментариев
и копий шаблонов нужны видимые контролы и отдельная сверка результата.

Импорт CSV загружает оригинал в «Мой диск» при выборе файла. Только с разрешения
на загрузку сверь файл и `gid`, вызови `open-sheet-import` и по PNG выбери
«Добавить». В `upload-file` передай `frameId`, `x`, `y` кнопки «Обзор» из нового
кадра и `file` с абсолютным путём к оригиналу. Сверь режим и разделитель.
Для добавления строк выбери «Добавить на текущий лист», для текста отключи
преобразование в числа, даты и формулы. Нажми «Импортировать данные» один раз,
перечитай диапазон. При неясном результате не повторяй загрузку или импорт.

При `EDITORS_TARGET_AMBIGUOUS` уточни цель. После `EDITORS_UI_UNSUPPORTED`
или другого отказа до записи продолжай визуально в той же сессии при
сохранении прав, цели и контролов. Не обходи `document_blocked`, отказ
аккаунта, CAPTCHA, закрытые формы и запрет выгрузки. Внешний HTTP, скрытый
DOM и чтение буфера обмена запрещены.

При `EDITORS_ACTION_UNKNOWN` переоткрой только для сверки, укажи непроверенное.
`close` — только своя сессия. `disconnect` — по прямой команде.

`get-document` читает `documentStyle/documentFormat/documentMode` по меню
«Вид». Без селектора верхнее поле относится к первой вкладке. Для всех
вкладок вложи поле в `tabs(tabProperties/tabId,documentTab(...))`.

`replace-document-text-batch`: `{url, tabId, replacements:[{search,replacement}]}`.
Форма коннектора принимает `document_id`/`document_url`
и `requests:[{replaceAllText:{containsText:{text,matchCase:true},replaceText,tabsCriteria?}}]`.
`tabsCriteria:{tabIds:[tabId]}` задаёт одну вкладку. Без него — все вкладки.
Область едина для пакета. Перед кликом сверь число совпадений, после — полный TXT.
`insertText.endOfSegmentLocation:{tabId}` вставляет в конец тела той же вкладки.

При отказе сохраняй код и этап. `document_observation` сверяет вкладку,
`document_navigation` открывает её, `baseline_export` читает исходный текст,
`replace_dialog` готовит форму. `not_dispatched` означает, что клика не было.
`readback` сверяет сохранение.

`batch-update-presentation` через `skillInput` — `presentation_url`/`presentation_id`,
`requests`: `createSlide` и `updateSlideProperties:{objectId,fields:"isSkipped",slideProperties:{isSkipped}}`.
`updateSlidesPosition`: ID по порядку, индекс до переноса.
Сверяй `batch`, после `unknown` перечитай порядок.
