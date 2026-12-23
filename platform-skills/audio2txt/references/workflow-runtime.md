# Подготовка и выполнение

## Автоматическая подготовка при использовании

`doctor` и `setup` без `--approve` работают без сети. Разрешённый вызов
`ensure/start/resume` готовит закреплённые bytes без вопроса.
Явный запрет загрузки действует и при смене модели.

`downloadPlan.planHash` связывает платформу, каталог, uv/Python, lock и
size/SHA-256 модели. Новый автоматический dispatch отмечен `skill-use`;
старый `download-consent.json` только читается. `__setup` сверяет plan и
receipt до сети. URL и веса из окружения, argv и чата запрещены.

Fsynced dispatch предшествует spawn; parent claim и worker lock разделены.
Polling наблюдает прежнюю попытку. Потерянный старт остаётся `unknown` даже без
живого PID. После диагностированного terminal failure и устранения причины
допустим `setup --approve <актуальный planHash>` с той же моделью.

Whisper готовится через `doctor/ensure/setup --model whisper-small`.
В закрытой папке `whisper-small` свой кеш, receipts и lock. Используются
только закреплённые wheels и примерно 486 МБ весов Hugging Face по exact revision.
Setup проверяет импорт Whisper в том же закрытом окружении до статуса ready.
Разрешены лишь отдельные cache/Xet redirects, без зеркала.

GigaAM-v4 использует закрытую папку `v4_rnnt-onnx` и около 248 МБ весов.
Разметка и разделение голосов добавляют около 141 МБ в `nemotron-3-onnx`.
При первом запуске после перехода потребуются новые файлы моделей.
Старый кеш v3 и его receipt остаются доступными для продолжения заданий.
Дополнительная среда может
потребовать до 1,5 ГиБ загрузки; перед началом нужен запас 4 ГиБ на диске.
uv скачивается как закреплённый binary с проверкой SHA-256. Он устанавливает
отдельный managed CPython 3.11.14 и hash-locked CPU dependencies из `uv.lock`.
Системные установки и PATH не меняются; pip/uv config и ambient credentials
не наследуются. FFmpeg берётся только из закреплённого wheel imageio-ffmpeg,
никогда из переменной окружения или случайного PATH.

При явном терминальном сетевом сбое пакетного источника установщик один раз
повторяет тот же `uv sync --frozen`, заменяя только адреса архивов на пути
с теми же хешами на Fippo. Для сборки пакетов из исходников применяется
фиксированный индекс тех же инструментов. TLS и хеши проверяет uv.
Обе попытки делят один лимит времени и одну
заявку на установку. Ошибки целостности, сертификата, прав доступа и неизвестный
исход дочернего процесса не открывают повтор. Системный DNS не меняется.

Для поддерживаемого Windows x64 runtime сам задаёт маркер архитектуры
`AMD64` по архитектуре запущенного Node: общий host не передаёт ambient
`PROCESSOR_*`. Это нужно managed Python 3.11 и uv; чужой
`PROCESSOR_ARCHITEW6432` не наследуется и не меняет выбранную среду.

Установщик использует GitHub Releases, PyPI и Hugging Face. Резервные
копии моделей GigaAM-v4, Nemotron и Conv-TasNet находятся на audio2txt.ru.
Для старого GigaAM-v3 используются PyTorch и резервная копия на Fippo.
Резервный источник допустим при недоступности основного и только для тех же
байтов с проверкой размера и SHA-256. Ошибки целостности останавливают загрузку.

Кеш на устройстве:

- macOS: `~/Library/Application Support/Trelio/audio-transcription`;
- Windows: `%LOCALAPPDATA%/Trelio/audio-transcription`;
- Linux: `$XDG_DATA_HOME/trelio/audio-transcription` либо
  `~/.local/share/trelio/audio-transcription`.

Unix directories принадлежат текущему uid и закрыты mode 0700. На Windows
до записи выполняется fixed PowerShell helper с Process-only Bypass;
owner/DACL/reparse checks обязательны, постоянные execution policies сохраняются.
Unknown/denied policy останавливает работу без fallback storage.
Windows refusal содержит только fixed stage IDENTITY/OWNER/ACL/VERIFY:
чужой owner не присваивается автоматически, даже в тестовом elevated process.

После `setup --approve HASH` возвращается `installing`, затем `doctor` показывает
`disk`, `runtime-download`, `runtime-install`, `model-download`, `ready` либо
безопасный errorCode. Сохраняй текущий setup при ожидании, не запускай много
копий. Повтор после failure использует тот же актуальный план и исходное
основание разрешённого использования, пока модель, зависимости и условия плана не изменились.

## Длинные записи и восстановление

`start --input FILE --output-dir NEW_EMPTY_DIR` создаёт отдельную job и сразу
возвращает её папку. Фоновый worker держит настоящий OS file lock. Нельзя
запускать два inference workers для одной job; PID из state никогда не
используется как разрешение убить произвольный процесс.

Исходник читается FFmpeg по локальному пути, только первая звуковая дорожка.
Поддерживаются WAV, MP3, M4A, AAC, CAF, FLAC, OGG, OPUS, AIFF, MP4, MOV, MKV и
WebM при наличии декодируемой звуковой дорожки. Launcher проверяет расширение,
FFmpeg определяет контейнер по содержимому файла. Записи CAF с расширением
`.caf` или `.m4a` передаются напрямую без конвертации в WAV.
Network protocols и playlist demuxers запрещены. Для совместного чтения
движок создаёт временный моно PCM 16 кГц в закрытой папке задания.
Нужно около 115 МБ на час звука. Воркеры читают его по частям. При завершении
и штатной отмене временный файл удаляется. Границы распознавания выбирает
общий воркер Audio2TXT в окнах до 22 секунд.

Каждый результат атомарно сохраняется до продвижения cursor. `job.json`
содержит private state, source fingerprint и готовые raw-ASR фрагменты;
`transcript.json` отдельно указывает `complete`. TXT/SRT обновляются по мере
работы, но промежуточный файл не объявляется полным результатом.

`cancel` сохраняет уже готовое. `resume` проверяет тот же source SHA-256,
размер и mtime; декодирует с начала, пропускает уже обработанные точные samples
и продолжает inference с checkpoint. Это избегает разницы codec seek/resampling.
Новый source, другой segmentation boundary или decoder failure не становятся
успешным окончанием. После `failed`/`interrupted` сначала оцени errorCode:
изменение исходника/целостности требует устранения причины, а не слепого retry.

Node и Python отклоняют чужую модель/ревизию до inference (`AUDIO_JOB_MODEL_MISMATCH`).
`status` читает старые job. Для другой модели нужна отдельная пустая папка;
receipt установки привязан к точному плану.

[Голосовые и результаты](workflow-source.md)
