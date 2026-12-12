---
name: google-editors-web
description: Search Google Drive, read shared folders, and work with Google Docs, Sheets, and Slides in managed Chromium without Google APIs.
metadata:
  catalog_title: "Google Диск, Документы, Таблицы и Презентации"
  catalog_description: "Поиск файлов на Диске, чтение папок и работа с Документами, Таблицами и Презентациями через браузер. Открытые папки, документы и презентации можно читать по ссылке без входа."
---

# Google Диск, Документы, Таблицы и Презентации

Используй только подписанный рантайм навыка. Вход вручную в видимом Chromium,
работа в headless той же личной сессии. Без других браузеров, Google API,
приватных HTTP endpoints и импорта сессий.

До работы полностью прочитай все части `guides` по порядку. Гость использует `guides --local-guest`.
Если часть недоступна, обрезана или пропущена, перечитай её. Команды — `commands`.

`read-document --spec`: `url`, `tabId?`, `--local-guest` или выбранный аккаунт.
`document_id`/`document_url` — все вкладки, с `tab_id` — одна.
`read-document-section`: `offset: nextOffset`, `limit`.
`get-document`: тот же ID/URL, `fields` (`title,documentId`,
`tabs(tabProperties(tabId))`, маска тела с `paragraphStyle`).
При сбое сверь ID и порядок вкладок по `show-document-tabs`, `read-text` и снимку.
`document_tab_inventory`: читай `documentReference` с `?tab=`, `view: "current"`.
Без TXT листай `view: "next"`/`"previous"`. До проверки аккаунтов или
после чтения — `close --local-guest`.

Открытая папка — `read-drive-folder`, презентация — `read-presentation`.
Начни с `--local-guest` и точного `spec.url`. Поиск Диска требует личного аккаунта.

При `EDITORS_DOCUMENT_ACCESS_REQUIRED` проверь `account list` компании.
Читай ту же ссылку пассивно через `--local-account <UUID>` с `bound=true`,
от default до успеха. Сохраняй явный выбор. Закрой только свою неудачную
сессию. При техническом сбое доступ неизвестен. После сверки привязок
предложи вход или привязку, если работа заблокирована. Привязка и запрос
доступа требуют решения пользователя.

При сбое укажи команду, `stage`, точные `browser.operation`, `browser.reason`
и доступные `browser.httpStatus` и `browser.detail`. Без деталей `unknown` и
`operation_failed` означают общий сбой. Этап `document_read` идёт после проверки URL.

Для типовых операций используй готовые команды. В остальных случаях и при сбое
до записи работай в той же сессии по свежему `read-text` или снимку.
Сверяй аккаунт, ID, вкладку и границы записи. После возможной записи только сверяй
итог. Без сверки верни `unknown`. `open-manual` по просьбе передаёт окно человеку.
Закрой только свою сессию.

## Файлы и папки

Точный URL — в JSON. Выгружай в той же сессии.

- `read-sheet-range`: A1/R1C1, `A:C`, `A5:B` — `offset: 0` → `nextOffset`.
  Также `2:7`, имя диапазона, вкладка в кавычках.
  A1/R1C1 без имени и gid для `spreadsheet_id`/`spreadsheet_url` — первый видимый лист.
- `read-workbook-structure` — `spreadsheet_id`/`spreadsheet_url`, `charts_only`, `include_conditional_format_rules`.
  `includeSheetIds` — ссылки видимых листов, `limit` — размер страницы,
  `view: "named-ranges"` — имена XLSX.
- `read-workbook-format-rules` — условные правила, `read-workbook-charts` —
  диаграммы с листами и локальным `exportId`. Фильтр — `sheet`.
- `read-sheet-cells` — `sheet` + `range` или `ranges` с именами листов.
  Для `ranges` по умолчанию `cell_fields: "userEnteredValue,userEnteredFormat"`.
  Также `note,effectiveValue,formattedValue,hyperlink` (внешний URL),
  `effectiveFormat(textFormat,numberFormat)` без условных правил и
  `dataValidation(condition,strict,showCustomUi,inputMessage)`.
  Без маски — `includeValidation` (правила XLSX), `includeAnnotations`, `includeFormatting`.
- `read-document-structure` по `url` и `tabId?` читает DOCX.
  `blocks`, `text`, `tables`, `footnotes`, `headers-footers`, `text-runs`, `sections`.
  С `document_id`/`document_url` — `tables` (ID вкладок по `includeTabIds`) и `text`
  (`paragraphs` с `tabId` и границами UTF-16, курсор по абзацам).
  Если `includeTabIds` отклонён, сверь ID по панели и адресам. Читай `tables`
  по `tab_id` до `nextOffset: null`, сверяя `tabId` и `url`.
  Общим чтением сверь структуру и текст.
  `title` и `isListItem` — при наличии данных.
  Абзац DOCX — `paragraph`/`exportedIndexWithin`, нативный — `index_within`.
  `find-exported-document-range` — `search`, `instance`, `nativeIndices`.
  `text_to_find`/`index_within` с `document_id`/`document_url`: `resolvedRange`
  по DOCX и TXT. Первое совпадение — `instance: 1`, выбор `tab_id` — из `items`.
  Для текста таблицы сверь ячейку через `view: "tables"` по `tab_id`.
- `read-presentation-structure`: `url`, `slideId` или `slide`.
  `slides`, `outline`, `tables`, `elements`, `notes`, `properties` (фон, пропуск),
  `layout` (имя, тип, заполнители). `includeSlideIds` — ссылки,
  `includePageSize` — EMU, `exportId` — в PPTX.
  `presentation_id` без маски, `presentation_url` с `fields: null` — страницы с объектами.
  По `presentation_url` — все таблицы. `table-cells` — ячейки, курсор по таблицам.
  `slide_object_id` — страница, `view: "slides"` — текст и таблицы слайда.
  `nextOffset` — слайды/объекты.
- `nextOffset` → `spec.offset` при тех же аргументах. После правок читай заново.
- Папка или `root` — `list-drive-folder-page {url,limit}`, ссылки — `list-drive-folder {url,top_k?}`.
  `resolve-drive-folder-item {url,name,rowIndex}` даёт ссылку. Для сверки объекта вместо `rowIndex` задай `fileId`.
- `search-drive` (`item_type: folder|document|image`), `recent-drive-files`.
  `special_filter_query_str`: MIME Docs/Sheets/Slides, `sharedWithMe`, `name = '…'`, `modifiedTime` (`<`, `>`, RFC 3339).
- `list-shared-drives` — все общие диски, включая скрытые (`hidden: true`).
  Страница — `--spec` с `visibility` (`visible|hidden`), `limit`, `cursor`.
- `nextCursor` → `cursor` в той же сессии и области.
- `download-drive-original` — квитанция по `/file/d/…/view`.
- `fetch-drive-file {url}`: текст Docs/Sheets/Slides/TXT/DOCX/XLSX/PPTX или до 100 потомков.
  Sheets: указанный gid или все видимые листы, значения XLSX с адресами.
  `download_raw_file: true`: Base64 до 28 КиБ, `include_base64: false` — квитанция.
  `raw_export_mime_type`: явный формат редактора.
- `read-drive-metadata` — `{url}` или `{fileId,fields?}` для ID/ссылки.
  `view: "access"` сверяет «Доступно только вам». `general_access` читает режим диалога.
  `share-drive-file` и `verify-drive-share` используют приватный stdin с точным адресом.
  `fields: "trashed"` — статус. `view: "trash"` — ID в Корзине. `sizeBytes` — байты.
- `read-drive-profile` — имя и адрес аккаунта.
- `rename-file`, `move-drive-file` — ID или ссылка, сверка по `guides`.
- В Корзину — `trash-drive-file {url, folderUrl?}`.
- `create-file {mime_type, title, parent_folder_id?}` сверяет новый ID в папке.
- `copy-file {url, new_title?, parent_folder?}`. Папка файла — `sourceFolderUrl` или «Показать путь к файлу».
- `create-presentation-from-template` — `template_presentation_id`/`template_presentation_url`,
  `title?`, `parent_folder_id?`. При `unknown` сверь `reference` и обе папки.
- `duplicate-sheet-in-new-spreadsheet` — `{url, sheet, newTitle, newSheetName?}`
  или `spreadsheet_id`/`spreadsheet_url`, `source_sheet_name`, `new_file_name`,
  `new_sheet_name?`. При `null` сохраняется имя вкладки.
- `copy-sheet-to-spreadsheet` — `{url, sheetId?, destinationUrl}` или
  `{spreadsheet_id, sheet_id, destination_spreadsheet_id}`. Результат — новый gid.
- `upload-drive-file` — защищённый ввод и сверка байтов по `guides`.
  `import-office-file {source_file,parent_folder_id?,title?}` — загрузка
  с автоконвертацией Диска. `upload_mode:"keep_source_file_type"` — оригинал.
  `{url,file,newTitle?}` — DOCX, XLSX, PPTX с копией. При `unknown` перечитай папку.
  `convert-office-file {url, originalUrl, originalName, newTitle?}`
  преобразует уже загруженный оригинал без новой загрузки.
- `export-file` всех вкладок Docs — `documentTabScope: "all"`.
- `export-slide-thumbnail` — `presentation_id`/`presentation_url`, `slide_object_id`,
  `thumbnail_size` (`SMALL`/`MEDIUM`/`LARGE`). `url` без размера — оригинал.
- История версий и `read-file-comments` — по `guides`.
- `bulk-update-file-comments` для Sheets: `parameters.skillInput` с `url` или
  `id` и до 20 `comments:[{content,sheet_cell_range:"'Лист 1'!C7"}]`.
  Одна ячейка и одна строка до 512 символов. Сверка — `read-file-comments`.
- `create-drive-folder`: `{name, parent_folder?}` или `{newTitle, url?}`.
  Родитель — ссылка, ID, `root` или `null` («Мой диск»). Результат — `parentUrl`, `url`.
  При `unknown` перечитай родителя без повтора.

JSON — в `parameters.skillInput`. В CLI 2.x добавь `edit` перед именем точечной
правки: `["edit","insert-document-text"]`. Хост добавляет `--input-stdin`.
- `batch-update-presentation`: `replaceAllText` всей презентации.
- `batch-update-spreadsheet` — `spreadsheet_id`/`spreadsheet_url`, `requests`.
  `appendCells`, `updateCells`, `repeatCell` (поля `userEnteredFormat` вместе:
  `textFormat(bold,italic,underline,strikethrough)`, `horizontalAlignment`, `verticalAlignment`),
  `insertDimension`, `appendDimension` (`ROWS`/`COLUMNS`), `addSheet`, `updateSheetProperties` (`title`, `hidden`, закрепление), `updateSpreadsheetProperties.title`,
  `mergeCells`, `unmergeCells`.
  Формулы и литералы совместимы. `start` сохраняет пропуски, `range` очищает.
- `search-sheet-rows` — повторяй запрос с полями `next_page` (включая `header_row`)
  до `null`. При `truncated_columns` укажи `return_columns`.
- `replace-document-text-batch` — `replacements` или `requests` с
  `replaceAllText` либо позиционными `insertText`/`deleteContentRange` одной вкладки.
  В начале непустого абзаца сверь стиль.
- `edit delete-document-range` — `{url, tabId?, range:{startIndex,endIndex}, expectedText}`.
  Один простой абзац, UTF-16 с 1, `tabId` или `?tab=`. При `unknown` перечитай вкладку.
- `edit insert-document-text` — `{url, tabId?, index, anchor, text}`.
  Точная вкладка и индекс UTF-16 с 1 сразу после уникального `anchor` одного стиля.
- `write-sheet-range`: `{url, sheet, range, rows}`. Одна вставка строк, чисел
  и `true`/`false`. `""` очищает ячейку. Сверяются значения и типы.
- `edit format-sheet-range` — `{url, sheet, range, bold}`. Однородный формат, сверка XLSX.
