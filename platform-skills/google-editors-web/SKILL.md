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

Документ: `read-document --spec` с `url`, `tabId?` и `--local-guest`.
Явно выбранный аккаунт используй сразу. `document_id`/`document_url` без селектора
читает все вкладки. `tab_id` выбирает одну. TXT и DOCX сверяют индексы простой вкладки.
`read-document-section`: те же селекторы, `offset: nextOffset` и `limit`.
`get-document`: `document_id`/`document_url`, `fields: "title,documentId"`.
Маска `paragraphStyle` читает стили абзацев выбранной нативной вкладки.
`tabs(tabProperties(tabId))` читает вкладку из ссылки или весь раскрытый список.
Без TXT листай видимые кадры через `view: "next"` или `"previous"`.
После чтения или перед проверкой аккаунтов вызови `close --local-guest`.

Для открытой папки Диска начни с `read-drive-folder` и `--local-guest`, для открытой
презентации — с `read-presentation` и тем же селектором. Передай точную ссылку в
`spec.url`. При запросе доступа используй тот же порядок проверки привязанных
аккаунтов. Для поиска по Диску нужен выбранный личный аккаунт.

При `EDITORS_DOCUMENT_ACCESS_REQUIRED` проверь `account list` компании.
Читай ту же ссылку пассивно через `--local-account <UUID>` с `bound=true`,
от default до успеха. Сохраняй явный выбор. Закрой только свою неудачную
сессию. При техническом сбое доступ неизвестен. После сверки привязок
предложи вход или привязку, если работа заблокирована. Привязка и запрос
доступа требуют решения пользователя.

При сбое укажи команду, `stage`, точные `browser.operation`, `browser.reason`
и доступные `browser.httpStatus` и `browser.detail`. Без деталей `unknown` и
`operation_failed` означают общий сбой. Этап `document_read` идёт после проверки URL.

Сверь аккаунт, файл, вкладку и границы записи. Предпочитай команду навыка.
При сбое сам перечитай файл в той же сессии через `read-text` или PNG.
Продолжай по видимым элементам после подтверждения, что запись не началась.
После возможной записи только сверяй результат. Без подтверждения верни
`unknown`. `open-manual` — по просьбе. Закрой только сессию навыка.

## Структура файлов и операции в папке Диска

Передавай точный URL в JSON. Выгружай в той же сессии.

- `read-sheet-range` — `A:C`, `2:7`, `A5:B`, R1C1, имя диапазона или вкладка в кавычках.
  A1/R1C1 без имени и gid для `spreadsheet_id`/`spreadsheet_url` — первый видимый лист.
- `read-workbook-structure` — `spreadsheet_id`/`spreadsheet_url`, `charts_only`, `include_conditional_format_rules`.
  `includeSheetIds` — ссылки видимых листов, `limit` — размер страницы,
  `view: "named-ranges"` — имена из XLSX.
- `read-workbook-format-rules`: условные форматы.
- `read-workbook-charts`: диаграммы и их вкладки. `exportId` локален.
  В обеих командах `sheet` фильтрует лист.
- `read-sheet-cells`: `sheet` + `range` или `ranges` с листами.
  `cell_fields`: `userEnteredValue,userEnteredFormat` по умолчанию, также `note,effectiveValue,formattedValue`.
  Флаги: `includeAnnotations`, `includeValidation`, `includeFormatting`.
- `read-document-structure` читает DOCX по ссылке или ID и `tabId`.
  Виды `blocks`, `text`, `tables`, `footnotes`, `headers-footers`, `text-runs`, `sections`.
  Для `tables` с `document_id` или `document_url` читай все вкладки, если
  `tab_id` и селектор в ссылке опущены.
  Абзац задаёт `paragraph` или `exportedIndexWithin`, нативный — `index_within`.
  `find-exported-document-range` — `search`, `instance`, `nativeIndices`.
  Нативные индексы требуют точной вкладки и сверки DOCX с TXT.
- `read-presentation-structure` по `url`, `slideId` или `slide` читает
  `slides`, `outline`, `tables`, `elements`, `notes`, `properties` (фон, пропуск),
  `layout` (имя, тип, заполнители). `includeSlideIds` — ссылки,
  `includePageSize` — EMU, `exportId` — в PPTX.
  `presentation_url` — все таблицы с нативными ссылками слайдов.
- Передавай `nextOffset` в `spec.offset` с теми же аргументами.
  После изменения файла начни чтение заново.
- `list-drive-folder {url,top_k?}` и `list-drive-folder-page`: папка или `root`.
  `includeLinks` даёт ID и ссылки, `includeDetails` — свойства.
  `resolve-drive-folder-item`: точное имя и позиция.
- `search-drive` (`item_type: folder|document|image`), `recent-drive-files`,
  `list-shared-drives`: ID и ссылки.
  `special_filter_query_str` поддерживает точный MIME Docs, Sheets и Slides.
  `sharedWithMe` открывает список «Доступные мне» и сочетается с точным MIME.
  `nextCursor` передавай как `cursor` в той же сессии и области.
- `download-drive-original`: квитанция оригинала по `/file/d/…/view`.
- `fetch-drive-file {url}`: текст Docs/Sheets/Slides/TXT или до 100 потомков.
  Sheets: указанный gid или все видимые листы, значения XLSX с адресами.
  `download_raw_file: true`: Base64 до 28 КиБ, `include_base64: false` — квитанция.
  `raw_export_mime_type`: явный формат редактора.
- `read-drive-metadata` — `{url}` или `{fileId,fields?}` для ID/ссылки.
  `view: "access"` сверяет «Доступно только вам». `general_access` читает режим диалога.
  `share-drive-file` и `verify-drive-share` используют приватный stdin с точным адресом.
  `view: "trash"` сверяет ID в личной Корзине. `sizeBytes` — точный размер в байтах.
- `read-drive-profile`: имя и адрес текущего аккаунта.
- `rename-file` принимает `{url, newTitle, title?}` или `{fileId, name}`.
  ID сверяется до ввода и после сохранения. При `unknown` перечитай тот же файл.
- `move-drive-file` — `{fileId, addParents, removeParents}` или
  `{url, sourceFolderUrl, destinationFolderUrl}`. Источник — папка или `root`.
- `trash-drive-file {url, folderUrl?}` отправляет точный файл в Корзину.
- `create-file` — `{mime_type, title, parent_folder_id?}`. В папке сверяет новый ID.
- `copy-file` — `{url, new_title?, parent_folder?}`. Вложенный обычный файл — `sourceFolderUrl` или `Show file location`.
- `create-presentation-from-template` — `template_presentation_id`/`template_presentation_url`,
  `title?`, `parent_folder_id?`. При `unknown` сверь `reference` и обе папки.
- `duplicate-sheet-in-new-spreadsheet` — `{url, sheet, newTitle, newSheetName?}`
  или `spreadsheet_id`/`spreadsheet_url`, `source_sheet_name`, `new_file_name`,
  `new_sheet_name?`. При `null` сохраняется имя вкладки.
- `copy-sheet-to-spreadsheet` — `{url, sheetId?, destinationUrl}` или
  `{spreadsheet_id, sheet_id, destination_spreadsheet_id}`. Результат — новый gid.
- `upload-drive-file` через `parameters.skillInput` принимает `{url,file,newTitle?}`
  или `{file_uri,file_name?,parent_folder_id?}`. Имя задаётся после сверки байтов нового ID.
  `import-office-file {url,file,newTitle?}` преобразует DOCX, XLSX, PPTX
  и сохраняет оригинал. `upload_mode:"keep_source_file_type"` с
  `{source_file,parent_folder_id?,title?}` загружает оригинал. При `unknown`
  перечитай папку.
  `convert-office-file {url, originalUrl, originalName, newTitle?}`
  преобразует уже загруженный оригинал без новой загрузки.
- `export-file` всех вкладок Docs — `documentTabScope: "all"`.
- `export-slide-thumbnail` — `presentation_id`/`presentation_url`, `slide_object_id`,
  `thumbnail_size` (`SMALL`/`MEDIUM`/`LARGE`). `url` без размера — оригинал.
- Версии файла Диска — `list-drive-file-versions`, `fetch-drive-file-version`,
  `upload-drive-file-version` с `{fileId, file_uri, folderUrl?}` или `{url, file, folderUrl?}`.
- `read-file-comments` — `url`, `id` или поля коннектора из `guides`.
- `bulk-update-file-comments` для Sheets: `parameters.skillInput` с `url` или
  `id` и до 20 `comments:[{content,sheet_cell_range:"'Лист 1'!C7"}]`.
  Одна ячейка и одна строка до 512 символов. Сверка — `read-file-comments`.
- `list-file-revisions` принимает `{fileId, pageSize?, pageToken?}`.
  `select-file-revision` открывает карточку редактора.
- `create-drive-folder`: `{name, parent_folder?}` или `{newTitle, url?}`.
  Родитель — ссылка, ID, `root` или `null` («Мой диск»). Результат — `parentUrl`, `url`.
  При `unknown` перечитай родителя без повтора.

`parameters.skillInput`
- `batch-update-spreadsheet` — `spreadsheet_id`/`spreadsheet_url`, `requests`.
  `appendCells`, `updateCells`, `repeatCell` (`bold/italic/underline/strikethrough`),
  `insertDimension`, `appendDimension` (`ROWS`/`COLUMNS`), `addSheet`, `updateSheetProperties` (`title`, `hidden`, закрепление), `updateSpreadsheetProperties.title`,
  `mergeCells`, `unmergeCells`.
  Формулы и литералы совместимы. `start` сохраняет пропуски, `range` очищает.
- `search-sheet-rows` — поля коннектора.
- `replace-document-text-batch` — `replacements` или `requests` с
  `replaceAllText` либо позиционными `insertText`/`deleteContentRange` одной вкладки.
  Вставка в начале непустого абзаца требует проверяемого стиля.
- `delete-document-range` — `{url, tabId?, range:{startIndex,endIndex}, expectedText}`.
  Один простой абзац, UTF-16 с 1.
  `tabId` или `?tab=` обязателен. При `unknown` перечитай вкладку.
- `insert-document-text` — `{url, tabId?, index, anchor, text}`.
  Точная вкладка и индекс UTF-16 с 1 сразу после уникального `anchor` одного стиля.
- `write-sheet-range`: `{url, sheet, range, rows}`. Одна вставка строк, чисел
  и `true`/`false`. `""` очищает ячейку. Сверяются значения и типы.
- `format-sheet-range`: `{url, sheet, range, bold}`. Однородный формат, сверка XLSX.
