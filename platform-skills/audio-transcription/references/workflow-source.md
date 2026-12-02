# Голосовые сообщения и результаты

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
обычный `start` также готовит [разметку по говорящим](workflow.md#разметка-по-говорящим).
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
