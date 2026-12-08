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

Для чтения Google Документа по точной ссылке начни с `read-document` и host-селектора `--local-guest`:
`["read-document","--spec","{\"url\":\"<точная ссылка>\"}","--local-guest"]`.
Гостевой режим действует и при привязках. `tabId` задаёт вкладку.
Передавай `nextOffset` как `offset` в `read-document-section` с теми же ссылкой и селекторами.
Если TXT-выгрузка отсутствует в интерфейсе Google, чтение возвращает
видимую страницу браузера. Продолжай через `read-document-section` с той же
ссылкой и селектором, передавая `view: "next"` или `view: "previous"` в `spec`.
Явно выбранный пользователем аккаунт используй сразу. После чтения либо перед
проверкой привязанных аккаунтов закрой свою гостевую сессию через `close --local-guest`.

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

- `read-workbook-structure` читает области, закрепления и объединения.
  `includeSheetIds` даёт ссылки видимых листов, `limit` — размер страницы.
  Вид `named-ranges` читает именованные диапазоны XLSX.
- `read-workbook-format-rules` читает условное форматирование.
- `read-workbook-charts` читает встроенные диаграммы и отдельные вкладки XLSX.
  `exportId` локален для выгрузки. В обеих командах `sheet` фильтрует лист.
- `read-sheet-cells` принимает `sheet` и `range` или `ranges` с именами листов.
  `includeAnnotations` — заметки и ссылки, `includeValidation` — правила, `includeFormatting` — оформление.
- `read-document-structure` читает DOCX по ссылке или ID и `tabId`.
  Виды `blocks`, `text`, `tables`, `footnotes`, `headers-footers`, `text-runs`, `sections`.
  В `blocks` и `text` абзац задаёт `paragraph` или `exportedIndexWithin`.
  `find-exported-document-range` ищет `search` по тем же смещениям.
- `read-presentation-structure` по `url`, `slideId` или `slide` читает `slides`,
  `outline`, `tables`, `elements`, `notes`, `properties` (фон и пропуск).
  `includeSlideIds` даёт ссылки, `includePageSize` — размер в EMU.
  `exportId` действует в PPTX.
- Для надписи в Slides сверь `slideId` и `elements` до записи. Открой
  «Вставка → Надпись», кликни один раз по свободной области свежего кадра.
  Введи текст после проверки новой рамки и её фокуса. Свежий PPTX должен
  подтвердить надпись и сохранность прежних объектов.
- Передавай `nextOffset` в `spec.offset` с теми же аргументами.
  После изменения файла начни чтение заново.
- `list-drive-folder-page` читает папку или `root` («Мой диск»).
  `includeLinks: true` добавляет типы, ID и ссылки, `includeDetails: true` —
  видимые свойства. `resolve-drive-folder-item` даёт ссылку по имени и позиции.
- `search-drive` и `recent-drive-files` читают поиск и «Недавние» с именами,
  позициями, типами, ID и ссылками. `list-shared-drives` даёт имена, ID и ссылки
  видимых общих дисков. Для этих списков и папок передавай `nextCursor` как
  `cursor` в той же сессии с неизменными папкой или запросом.
- `download-drive-original` скачивает оригинал обычного файла Диска по
  точной ссылке `/file/d/…/view` и возвращает файловую квитанцию браузера.
- `read-drive-metadata` принимает ID или ссылку файла, редактора или папки.
  `view: "access"` по нативной ссылке сверяет видимый признак «Доступно только
  вам». Адресные роли требуют панели доступа.
  Тип, размер, папка, владелец и даты — из панели Google. Для `sizeBytes`
  нужно точное число байтов в панели.
- `read-drive-profile` без параметров читает имя и адрес текущего аккаунта.
- `rename-file` принимает `{url, newTitle, title?}`. Для обычного файла
  Диска команда проверяет сохранённое имя по прежнему ID.
- `move-drive-file` принимает `{url, sourceFolderUrl, destinationFolderUrl}`.
  Источник может быть `root`.
- `trash-drive-file {url, folderUrl?}` отправляет точный файл в Корзину.
- `create-document`, `create-spreadsheet` и `create-presentation` принимают
  `{title, folderUrl?}`. По ссылке на папку команда создаёт файл из её меню
  «Создать» и сверяет новый ID в списке этой папки.
- `copy-file` копирует целый Документ, Таблицу или Презентацию.
  Для обычного файла задай `sourceFolderUrl`. Копия остаётся в той же папке,
  команда сверяет её ID и байты.
  `create-presentation-from-template` копирует презентацию по ссылке или ID.
  Обе команды принимают `{url, newTitle?, destinationFolderUrl?}`.
  Для папки укажи ссылку, ID или `root`. Решение Google о доступе требует
  отдельного подтверждения. При сбое сверь `reference` и обе папки.
- `duplicate-sheet-in-new-spreadsheet` копирует указанный лист в отдельную
  книгу. Передай `{url, sheet, newTitle, newSheetName?}`. В `url` можно дать
  ссылку или нативный ID книги. При `null` сохраняется имя исходной вкладки.
- `copy-sheet-to-spreadsheet` копирует лист в существующую книгу и возвращает
  ссылку с новым gid. Передай `{url, sheetId?, destinationUrl}`. Оба адреса
  принимают ссылку или нативный ID. Для источника укажи gid в ссылке или
  числовой `sheetId`.
- `upload-drive-file` принимает `{url, file, newTitle?}` через `parameters.skillInput`.
  Цель — папка или `root`. Сохраняет одноимённые файлы и сверяет байты
  новой копии по её ID перед переименованием.
  `import-office-file` принимает там же `{url, file, newTitle?}`.
  `url` — папка, `file` — абсолютный путь DOCX, XLSX или PPTX. Оригинал
  сохраняется. При неизвестном результате перечитай папку.
  `convert-office-file {url, originalUrl, originalName, newTitle?}`
  преобразует уже загруженный оригинал без новой загрузки.
- `export-file` для всех вкладок Документа принимает `documentTabScope: "all"`.
- Версии файла Диска — `list-drive-file-versions`, `fetch-drive-file-version`,
  `upload-drive-file-version`.
- `read-file-comments` читает карточки обсуждений Документов, Таблиц и
  Презентаций. Для продолжения передай `nextCursor` в той же сессии.
- `bulk-update-file-comments` для Sheets: `parameters.skillInput` с `url` или
  `id` и до 20 `comments:[{content,sheet_cell_range:"'Лист 1'!C7"}]`.
  Одна ячейка и одна строка до 512 символов. Сверка — `read-file-comments`.
- История редакторов — `list-file-revisions`, `select-file-revision`.
- `create-drive-folder` принимает `{name, parent_folder?}` или `{newTitle, url?}`.
  Родитель — ссылка, ID папки или `root`. Если он опущен или равен `null`,
  используется «Мой диск». Команда возвращает `parentUrl` и проверенный `url`.
  При `EDITORS_ACTION_UNKNOWN` перечитай родителя без повторного создания.

`parameters.skillInput`
- `search-sheet-rows` — поля коннектора.
- `replace-document-text-batch` — `{url, tabId, replacements:[{search,replacement}]}`. См. `batch`.
- `delete-document-range` — `{url, tabId?, range:{startIndex,endIndex}, expectedText}`.
  Один простой абзац, UTF-16 с 1.
  `tabId` или `?tab=` обязателен. При `unknown` перечитай вкладку.
- `write-sheet-range`: `{url, sheet, range, rows}`. Одна вставка строк, чисел
  и `true`/`false`. `""` очищает ячейку. Сверяются значения и типы.
- `write-sheet-formula`: `{url, sheet, cell, formula}`. Сверка формулы по XLSX.
- `format-sheet-range`: `{url, sheet, range, bold}`. Однородный формат, сверка XLSX.
