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

Для Документа по точной ссылке начни с `read-document --spec` с полем `url` и
`--local-guest`. `tabId` задаёт вкладку. Гость доступен при привязках.
Для `read-document-section` сохрани ссылку и селекторы, передай `nextOffset`
как `offset`. Без TXT навык возвращает видимый кадр. Листай в той же команде
через `spec.view` со значением `"next"` или `"previous"`. Явно выбранный
аккаунт используй сразу. Свою гостевую сессию закрой `close --local-guest`
после чтения или перед проверкой привязанных аккаунтов.

Форма `document_id` или `document_url` читает все вкладки без селектора.
На простой точной вкладке `startIndex` и `endIndex` подтверждаются TXT и DOCX.
`nextOffset` считает символы Unicode и передаётся как `offset`, вместе с `limit`.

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
- `read-workbook-structure` читает области, закрепления и объединения.
  `includeSheetIds` — ссылки видимых листов, `limit` — размер страницы,
  `view: "named-ranges"` — имена из XLSX.
- `read-workbook-format-rules` читает условное форматирование.
- `read-workbook-charts` читает встроенные диаграммы и отдельные вкладки XLSX.
  `exportId` локален для выгрузки. В обеих командах `sheet` фильтрует лист.
- `read-sheet-cells` — `sheet` + `range` или `ranges` с листами.
  `cell_fields`: `userEnteredValue,userEnteredFormat` по умолчанию коннектора;
  отдельно доступна `note`. Старые флаги: `includeAnnotations`, `includeValidation`, `includeFormatting`.
- `read-document-structure` читает DOCX по ссылке или ID и `tabId`.
  Виды `blocks`, `text`, `tables`, `footnotes`, `headers-footers`, `text-runs`, `sections`.
  Для `tables` с `document_id` или `document_url` читай все вкладки, если
  `tab_id` и селектор в ссылке опущены.
  Абзац задаёт `paragraph` либо `exportedIndexWithin`. Для точной вкладки
  простого документа `index_within` использует индексы Google Docs.
  `find-exported-document-range` — `search`, `instance`, `nativeIndices`.
- `read-presentation-structure` по `url`, `slideId` или `slide` читает
  `slides`, `outline`, `tables`, `elements`, `notes`, `properties` (фон, пропуск),
  `layout` (имя, тип, заполнители). `includeSlideIds` — ссылки,
  `includePageSize` — EMU, `exportId` — в PPTX.
  `presentation_url` — все таблицы с нативными ссылками слайдов.
- Передавай `nextOffset` в `spec.offset` с теми же аргументами.
  После изменения файла начни чтение заново.
- `list-drive-folder-page` читает папку или `root` («Мой диск»).
  `includeLinks: true` добавляет типы, ID и ссылки, `includeDetails: true` —
  видимые свойства. `resolve-drive-folder-item` даёт ссылку по имени и позиции.
- `search-drive` и `recent-drive-files` читают поиск и «Недавние» с именами,
  позициями, типами, ID и ссылками. `list-shared-drives` даёт имена, ID и ссылки
  видимых общих дисков. Для этих списков и папок передавай `nextCursor` как
  `cursor` в той же сессии с неизменными папкой или запросом.
- `download-drive-original` скачивает оригинал по точной `/file/d/…/view`
  и выдаёт файловую квитанцию.
- `read-drive-metadata` принимает ID или ссылку файла, редактора или папки.
  `view: "access"` сверяет «Доступно только вам». Роли — в панели доступа.
  `view: "trash"` сверяет ID в личной Корзине.
  Тип, размер, папка, владелец и даты — из панели Google. Для `sizeBytes`
  нужно точное число байтов в панели.
- `read-drive-profile` без параметров читает имя и адрес текущего аккаунта.
- `rename-file` принимает `{url, newTitle, title?}` или `{fileId, name}`.
  ID сверяется до ввода и после сохранения. При `unknown` перечитай тот же файл.
- `move-drive-file` принимает `{url, sourceFolderUrl, destinationFolderUrl}`.
  Источник может быть `root`.
- `trash-drive-file {url, folderUrl?}` отправляет точный файл в Корзину.
- `create-file` — `{mime_type, title, parent_folder_id?}`. В папке сверяет новый ID.
- `copy-file` — `{url, new_title?, parent_folder?}`. Для обычного файла добавь `sourceFolderUrl`.
- `create-presentation-from-template` — `template_presentation_id`/`template_presentation_url`,
  `title?`, `parent_folder_id?`. При `unknown` сверь `reference` и обе папки.
- `duplicate-sheet-in-new-spreadsheet` — `{url, sheet, newTitle, newSheetName?}`
  или `spreadsheet_id`/`spreadsheet_url`, `source_sheet_name`, `new_file_name`,
  `new_sheet_name?`. При `null` сохраняется имя вкладки.
- `copy-sheet-to-spreadsheet` — `{url, sheetId?, destinationUrl}` или
  `{spreadsheet_id, sheet_id, destination_spreadsheet_id}`. Результат — новый gid.
- `upload-drive-file` принимает `{url, file, newTitle?}` через `parameters.skillInput`.
  Цель — папка или `root`. Сохраняет одноимённые файлы и сверяет байты
  новой копии по её ID перед переименованием.
  `import-office-file` принимает там же `{url, file, newTitle?}`.
  `url` — папка, `file` — абсолютный путь DOCX, XLSX или PPTX. Оригинал
  сохраняется. При неизвестном результате перечитай папку.
  `convert-office-file {url, originalUrl, originalName, newTitle?}`
  преобразует уже загруженный оригинал без новой загрузки.
- `export-file` всех вкладок Docs — `documentTabScope: "all"`.
- `export-slide-thumbnail` — `presentation_id`/`presentation_url`, `slide_object_id`,
  `thumbnail_size` (`SMALL`/`MEDIUM`/`LARGE`). `url` без размера — оригинал.
- Версии файла Диска — `list-drive-file-versions`, `fetch-drive-file-version`,
  `upload-drive-file-version` с `{fileId, file_uri, folderUrl?}` или `{url, file, folderUrl?}`.
- `read-file-comments` читает обсуждения по `url` или `id`.
  Для продолжения передай `nextCursor` в той же сессии.
- `bulk-update-file-comments` для Sheets: `parameters.skillInput` с `url` или
  `id` и до 20 `comments:[{content,sheet_cell_range:"'Лист 1'!C7"}]`.
  Одна ячейка и одна строка до 512 символов. Сверка — `read-file-comments`.
- `list-file-revisions` принимает `{fileId, pageSize?, pageToken?}`.
  `select-file-revision` открывает карточку редактора.
- `create-drive-folder` принимает `{name, parent_folder?}` или `{newTitle, url?}`.
  Родитель — ссылка, ID папки или `root`. Если он опущен или равен `null`,
  используется «Мой диск». Команда возвращает `parentUrl` и проверенный `url`.
  При `EDITORS_ACTION_UNKNOWN` перечитай родителя без повторного создания.

`parameters.skillInput`
- `batch-update-spreadsheet` — `spreadsheet_id`/`spreadsheet_url`, `requests`.
  `appendCells`, `updateCells`, `repeatCell` для `bold`. Шаги сверяются по XLSX.
- `search-sheet-rows` — поля коннектора.
- `replace-document-text-batch` — `{url, tabId, replacements:[{search,replacement}]}`. См. `batch`.
- `delete-document-range` — `{url, tabId?, range:{startIndex,endIndex}, expectedText}`.
  Один простой абзац, UTF-16 с 1.
  `tabId` или `?tab=` обязателен. При `unknown` перечитай вкладку.
- `insert-document-text` — `{url, tabId?, index, anchor, text}`.
  Точная вкладка и индекс UTF-16 с 1 сразу после уникального `anchor` одного стиля.
- `write-sheet-range`: `{url, sheet, range, rows}`. Одна вставка строк, чисел
  и `true`/`false`. `""` очищает ячейку. Сверяются значения и типы.
- `format-sheet-range`: `{url, sheet, range, bold}`. Однородный формат, сверка XLSX.
