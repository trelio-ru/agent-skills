# Runtime и данные локальной расшифровки

## Архитектура

Подписанный Node entrypoint использует literal argv и `shell=false`. Симлинк
или Windows junction к тому же физическому entrypoint запускает обычный CLI.
GigaAM-v4 RNN-T использует raw-голову, закреплённые исходники, конфигурацию
и токенизаторы из подписанного пакета. Ревизии и SHA-256 исходников записаны
в `engine/vendor/v4/origin.json`. Веса в Safetensors проверяются по
`scripts/gigaam-v4-artifacts.json` перед загрузкой. Импорт кода с сервера модели
для inference запрещён. Старый decoder GigaAM-v3 закреплён отдельно, его
checkpoint проверяется по SHA-256 до `torch.load`.

Whisper Small использует hash-locked faster-whisper и CTranslate2 (CPU int8).
Commit Systran, размеры и SHA-256 в `scripts/whisper-artifacts.json`. Inference
получает PCM из общего FFmpeg и каталог проверенных весов с tokenizer.

## Разметка по говорящим

Для обычного файла `start` по умолчанию включает Nemotron. Пользователь может
выбрать текст без разбивки через `--diarization off`. Этот режим не читает и
не готовит кеш Nemotron. Явное `--diarization nemotron-3` требует разметку.
Тот же GigaAM-v4 либо Whisper Small распознаёт текст и сохраняет таймкоды слов
в закрытом checkpoint. Nemotron 3 Diarization (OpenMDW 1.1) получает тот же
mono PCM 16 кГц через потоковый C API NeMo-Speech.cpp (Apache-2.0). Режим
`v3-offline` сохраняет состояние голосов между порциями PCM и годится для
длинных записей. Ревизия GGUF, версия CPU-библиотек, размер и SHA-256 каждого
скачиваемого файла закреплены в `scripts/nemotron-artifacts.json`. Перед
загрузкой в процесс worker сверяет архив, веса и содержимое локальных библиотек.
Библиотеки извлекаются как обычные файлы в закрытый кеш навыка. Сеть нужна
для скачивания публичных артефактов. Аккаунт не требуется.

Подготовка Nemotron выполняется обычными `doctor/ensure/setup --model nemotron-3`
в отдельном каталоге и не устанавливает ещё одну Python-среду. `start` сначала
готовит выбранный ASR, затем Nemotron. Поддерживаются macOS Apple Silicon 13.3+,
Windows x64 и Linux x64 с glibc 2.29+. Остальные ограничения ASR сохраняются.
Ответ установки содержит `preparingModel`. На неподдерживаемой платформе или
после подтверждённого отказа подготовки Nemotron обычный `start` расшифровывает
аудио и сообщает `diarization.state=unavailable` с кодом. При явно выбранном
Nemotron такой отказ завершает подготовку. `unknown` остаётся наблюдением той
же попытки, без автоматического повторного скачивания.

Исходные `transcript.txt`, `transcript.srt`, `transcript.json` сохраняют свой
формат. Дополнительно `transcript.speakers.txt` группирует слова в реплики,
а `transcript.speakers.json` содержит интервалы активности и реплики, включая
неопределённого говорящего. До восьми голосов получают анонимные номера.
Если слово заметно перекрывается двумя голосами или таймкоды нельзя надёжно сопоставить
с текстом, слово сохраняется без номера. Разметка не меняет порядок слов.

Сбой разметки сохраняет готовую обычную расшифровку и отдельный `AUDIO_DIARIZATION_*`
код. `resume` сверяет исходник и те же версии моделей, восстанавливает состояние
голосов с начала записи и переиспользует готовые фрагменты ASR. Полный комплект
файлов с разметкой доступен через `diarization.files` после `completed`.
Защищённый `source-original` явно вызывает ASR без разметки и возвращает
исходный TXT по своему контракту. `resume` старых заданий сохраняет их режим.

## Работа цифрового ассистента в задаче

`trelio-assistant-execution.json` v1 допускает exact prefixes `guides`, `doctor`,
`ensure`, `setup`, `start`, `status`, `resume`, `cancel`. Host проверяет их до
account/bootstrap и исполнения. Setup готовит закреплённую среду без входа,
credentials или подтверждения от имени владельца. `cancel` требует прямой
просьбы остановить job. Unknown start – только наблюдение.

Task использует разрешённый локальный файл и пустую папку writable Run.
`source-original`, `__setup` и process-only source marker остаются вне task
policy. Native read-confirm, owner/source admission и one-start независимы.

## Модель и язык обычного файла

`start --language <код|auto>` выбирает GigaAM-v4 RNN-T при `ru` (или без
указания языка), Whisper Small при английском, другом коде или `auto`.
`--model whisper-small` позволяет повторить русский. GigaAM-v4 принимает
только `ru`. Whisper выполняет transcription без
перевода и отклоняет неизвестный код (`AUDIO_LANGUAGE_UNSUPPORTED`).

При `auto` язык определяется по фрагментам. Шум и короткие реплики ухудшают
оценку. Повтор с другой моделью использует тот же файл и новую папку; условия
перехода см. в SKILL.md. Для оценки сличай проблемные места с аудио. Длинные
бессмысленные повторы, слышимые пропуски или замечание пользователя о словах
– основания для повторной попытки. Ошибка доступа, повреждённый исходник и
ожидание установки не свидетельствуют о качестве ASR. Если сверка не снимает
сомнений, укажи таймкоды.

GigaAM-v4 и Whisper записывают в JSON `modelRevision` и выбранный `language`.
При `auto` Whisper также записывает оценки `detectedLanguage` и
`languageProbability` по фрагментам с текстом. Resume сохраняет модель,
ревизию и язык. Уже начатые задания `v3_rnnt` продолжаются прежним decoder-ом.

## Автоматическая подготовка при использовании

`doctor` и `setup` без `--approve` работают без сети. Разрешённый вызов
`ensure/start/resume/source-original` готовит закреплённые bytes без вопроса.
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

GigaAM-v4 использует отдельную закрытую папку `v4_rnnt`. В ней свой plan,
окружение и веса из публичного Hugging Face, 486 276 070 байт. Для установки
разрешены только закреплённая ревизия, указанные cache/Xet redirects и
резервная неизменяемая копия тех же весов на Trelio.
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
с теми же хешами на Trelio. Для сборки пакетов из исходников применяется
фиксированный индекс тех же инструментов. TLS и хеши проверяет uv.
Обе попытки делят один лимит времени и одну
заявку на установку. Ошибки целостности, сертификата, прав доступа и неизвестный
исход дочернего процесса не открывают повтор. Системный DNS не меняется.

Для поддерживаемого Windows x64 runtime сам задаёт маркер архитектуры
`AMD64` по архитектуре запущенного Node: общий host не передаёт ambient
`PROCESSOR_*`. Это нужно managed Python 3.11 и uv; чужой
`PROCESSOR_ARCHITEW6432` не наследуется и не меняет выбранную среду.

Источники установки: публичные GitHub releases Astral uv/Python standalone,
PyPI, CPU wheels PyTorch и Hugging Face. Модели GigaAM-v3 и GigaAM-v4
имеют резервные копии на Trelio. Порядок для этих моделей:
проверенный локальный файл → официальный источник → закреплённое
HTTPS-зеркало при недоступности сети/TLS, HTTP 404/410, 429 или 5xx. Transient
ошибки сохраняют максимум три прежних попытки на источник; один исходный
deadline охватывает все источники, redirects, ожидания и bytes. Ошибка TLS не
разрешает `--insecure`. Digest/размер/range/origin/ACL и HTTP 401/403 завершают
загрузку без переключения. `.part` можно продолжить только для тех же size/SHA;
исполнение разрешено лишь после проверки полного файла и исходного deadline.

Зеркала GigaAM входят в подписанные манифесты по полному SHA-256.
Предыдущие точные квитанции установки с теми же weights/deps/платформой/каталогом
остаются валидными. Новый setup требует hash текущего плана.

Публичные копии находятся под `https://trelio.ru/media/model-artifacts/gigaam/`
в каталогах по SHA-256 исходного файла. Имена, размер, digest и первичные
источники указаны в `scripts/artifacts.json` и `scripts/gigaam-v4-artifacts.json`.
Рядом с каждой копией есть `LICENSE` и `provenance.json`.
Это статические файлы вне product releases и company storage.
Maintainer публикует только проверенную byte-identical копию с её license notice.
Private staging под `/opt/trelio-media/.model-staging/`
проверяется целиком до атомарного create-only rename в
`/opt/trelio-media/public/model-artifacts/gigaam/<sha256>/`; прежний каталог
никогда не перезаписывается. После публикации обязательны обычный HTTPS,
Range и полное публичное size/SHA read-back. Новый checkpoint получает иной
путь и отдельную reviewed публикацию, а не замену bytes под старым URL.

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
Network protocols и playlist demuxers запрещены. PCM обрабатывается потоком:
не более 23 секунд mono 16 kHz в памяти segmentation. Все исходные отсчёты
сохраняются в сегментах без пропусков/перекрытий, границы выбираются по тишине
в диапазоне 16–23 секунд. В непрерывной речи остаётся жёсткая граница.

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

## Защищённый оригинал входящего голосового

`source-original` доступен только fixed host profile с process-only
`TRELIO_ASSISTANT_SOURCE_AUDIO=1`, без дополнительного argv. Обычный CLI не
получает такой команды. Единственный <=8KiB private stdin содержит nonce,
путь/размер/SHA-256 оригинала и fixed job directory в уже закрытой папке host.
Нативные owner/source/intake/recipient права проверяет host/backend, а provider
повторно проверяет целые локальные bytes, EOF, identity, права и отсутствие
symlink/junction/hardlink. Windows использует read-only native attributes/ACL
helper, а не несуществующее поле FileAttributes в Node Stats.
Windows file ownership uses the actual caller's OS token: a new file may have
its default-owner SID rather than TokenUser. That alternate owner is accepted
only for a file inside a protected directory owned by TokenUser, with the SAME
user/SYSTEM-only allowed audience on both parent and leaf. No blanket group or
administrator exception, foreign owner, ACL repair or ownership change exists;
directory ownership remains TokenUser-only. Native CI exercises genuine token-
created files, full ASR and rejection after adding an unrelated allowed reader.
Его отказ сохраняет только закрытую стадию IDENTITY/PATH/KIND/ACL/OWNER/AUDIENCE;
пути, SID, ACL и native exception не выдаются. Стадия не разрешает repair/replay.

Offline doctor не устанавливает зависимости/модель. Если среда не готова,
provider вызывает тот же `ensure` и возвращает существующее host state `queued`
до готовности. Host продолжает читать тот же intake; нет owner setup question
или нового ABI. Failed/unknown подготовка сохраняет свой отказ/неопределённость.
Atomic замена worker progress `job.json` во время его проверки даёт только
`queued` без bytes и нового start; следующий read наблюдает ту же job. ACL/link
отказ, original и terminal transcript сохраняют строгую проверку identity.
Только после ready exclusive fsynced `.source-attempt.json` предшествует одному ordinary
`start`. Повторное чтение делает только `status` той же job. До start эти же проверенные bytes один раз фиксируются
в закрытой папке job: часовой таймер исходной local-file receipt не удалит input
работающего decoder. Эта копия живёт вместе с той же job, не в новом хранилище.
Потерянный start без job остаётся `unknown`, никогда не resume/restart. Исходный source SHA/size,
модель и полные выходные файлы проверяются заново. Начатый v3 source-original
наблюдается на прежней модели, даже пока v4 ещё не установлен. Для новой
заявки на те же байты переиспользуется только результат текущей модели.
Завершённый результат v3 сохраняется, а частичный или неизвестный старт
по-прежнему блокирует новый декодер. Changed package/model/source
не разрешает второй decoder либо смешивание текста.

Receipt не содержит audio/transcript/path: только closed state и размер/hash
завершённого TXT с точной моделью. Даже completed receipt оставляет
`contentRead:false` — host самостоятельно читает и проверяет весь UTF-8 перед
передачей текста модели. ASR остаётся машинной расшифровкой. Нет Telegram quota,
облака, нового аккаунта, Task/Run/ACK или права публикации. Native CI отдельно
прогоняет этот source protocol с настоящей официальной моделью на каждой OS;
синтетические start/status tests не заменяют inference.

## Результат и ограничения

### Повторное разрешённое чтение готового оригинала

Новый host-only source request может прочитать готовую расшифровку тех же
полных bytes без ещё одного inference. Нативный host сначала заново разрешает
и читает текущий оригинал; прежний pass, job и private путь не дают доступа.
Provider проверяет только source claims в том же private scratch root:
не более 256 entries и 8 совпадений по точным SHA-256/размеру. Ordinary task
папки не участвуют. Для готового результата обязательны та же модель,
completed job и transcript JSON, целый frozen original, полный UTF-8 TXT и
все прежние owner/ACL/link/EOF guards. Несколько результатов допустимы лишь
при одинаковых текстовых bytes; выбор по времени/имени запрещён.

Результат копируется в новую закрытую папку текущего source request после его
обычного fsynced claim. Отдельный source-result receipt подтверждает только
эту копию – новая inference job/launch не создаётся. Host по-прежнему сам
проверяет и читает полный TXT. Повтор текущего unknown start остаётся
status-only даже при наличии чужого готового результата. Незавершённое,
противоречивое или повреждённое совпадение не разрешает второй decoder.
Новый native source grant и late recipient/source checks сохраняются.

ASR использует максимум четыре CPU-потока и оставляет один доступный
процессу CPU для остальных компонентов; на одном/двух CPU использует один
поток. Affinity имеет приоритет над общим числом ядер. Модель, её bytes и
результаты прежних jobs не меняются; системные priority/affinity не изменяются.
Фактическое время распознавания проверяется отдельно, лимит не обещает скорость.
Дополнительный NeMo использует до четырёх CPU-потоков подписанной сборки и
обрабатывает каждый фрагмент последовательно с ASR.

`status` возвращает только readiness/progress/coverage и пути результатов;
audio/transcript не печатаются в runtime stdout. `completed` означает, что
декодер дошёл до EOF без ошибки и исходник не изменился. Размеры/длительность
записи сами по себе не доказывают качество распознавания.
Terminal state публикуется после готовых файлов; snapshot `completed` уже
показывает JSON с `complete=true`. Если worker завершился во время проверки
его PID, `status` один раз перечитывает терминальный snapshot того же задания
и запуска перед выводом `interrupted`. В результат обычной job также входит
`completionGuidance`. Это напоминание проверить ранее выбранное назначение
записи перед ответом. Оно не классифицирует запись, не даёт полномочий записи
и не меняет закрытый ответ `source-original`. Если пользователь обозначил
рабочую встречу, агент продолжает её по правилам Trelio с полным исходным TXT.
При «только расшифруй» результатом остаются локальные файлы.

JSON содержит startSample/endSample и raw text выбранной модели. GigaAM
выдаёт слова без пунктуации, Whisper может выдавать пунктуацию в своём тексте.
Обязательной постобработки нет.
Только по отдельной просьбе агент создаёт оформленную копию, сохраняя исходные
TXT/SRT/JSON. Последовательность слов и чисел должна совпасть с raw text без
учёта только пунктуации и регистра; форматирование не исправляет ASR-ошибки.
Исходные SRT и TXT используют таймкоды сегментов. Для более удобного чтения
обычный `start` также готовит [разметку по говорящим](#разметка-по-говорящим).
Не превращай ASR в проверенный протокол разговора без сверки. Для сравнения
моделей нужен независимый ручной эталон; межмодельное расхождение не является WER.

Поддерживаемые targets: darwin-arm64 (macOS 11+), win32-x64
(Windows 10+), linux-x64 (glibc 2.28+). Для Whisper на Apple Silicon нужен
macOS 14+ из-за PyAV wheel. Другие architectures возвращают
`AUDIO_PLATFORM_UNSUPPORTED` до сети.
CPU gate исполняется нативно на GitHub-hosted macOS/Windows/Linux, включая
first setup без ambient переменных архитектуры, реальный checkpoint и длинный
искусственный PCM stream. Windows regression отдельно проверяет настоящую
цепочку Node → managed Python с host-filtered environment.
Speech inference uses the unchanged official public `example.wav` (361324 bytes,
SHA-256 `d8aaaa18a5098d7c6de0595ae7ac1e64cacd0d4022af3595213bdaf23be77e69`).
These development-only bytes are checked before each native test and excluded
from the signed package. Provenance is in `development/fixture.json`; inference
no longer depends on the upstream CDN's sample-audio TLS availability. Real
model installation/inference, original durations and assertions remain mandatory.
Whisper uses an additional public-domain English fixture pinned in
`development/english-fixture.json` and the same Russian fixture. Native gates
check explicit English, automatic language detection and Whisper on Russian speech.

Локальная ASR не открывает право последующей публикации. Task/Workspace/meeting
выбираются и сохраняются отдельными обычными инструментами, с сохранением
company/E2EE/источниковых ACL. Сам навык не содержит Trelio credentials и не
делает внешних mutations.
