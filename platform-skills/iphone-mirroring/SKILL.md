---
name: iphone-mirroring
description: "Control a paired physical iPhone through Apple's iPhone Mirroring app on a local Mac: screenshots, clicks, long presses, scrolling, text and system navigation. Not for iOS Simulator, Finder sync or QuickTime capture."
metadata:
  catalog_title: "Видеоповтор iPhone"
  catalog_description: "Управление уже сопряжённым физическим iPhone через системное приложение «Видеоповтор iPhone» на локальном Mac: диагностика подключения, снимки экрана, клики, прокрутка и системная навигация."
---

# Видеоповтор iPhone

Используй exact `runtimeExecution.localAction` из успешного `get_agent_skill`,
команды — массивом в `parameters.arguments` через объявленный Fippo tool.
Read действует до новой сессии/compaction/утраты текста, 12 часов, смены
release/context, снятия setup/access blocker или `AGENT_SKILL_RELEASE_CHANGED`.
Host admission не продлевается чтением. Source/личная копия/cache запрещены;
legacy `runtimeExecution.command` требует recovery по контракту plugin.

Нужны локальный Mac, сопряжённый iPhone рядом, Bluetooth/Wi-Fi,
«Универсальный доступ» и «Запись экрана». Сообщи, какого права не хватает.
Навык не запрашивает их. Другие ОС/cloud — `IPHONE_MIRRORING_UNSUPPORTED_PLATFORM`.
Computer Use только для внешней диагностики (PiP показывает курсор).

## Рабочий цикл

Используй `--compact`, для текста добавь `--ocr`. Открой `observation.output`
после `--observe` или `output` после screenshot встроенным просмотрщиком.
Не переснимай тот же кадр. Временные PNG приватны, вне Git.
Экспорт — `--output ABSOLUTE_PATH`, без перезаписи чужих файлов.

1. Начни с `status --compact --no-ocr`. При `user_message` см. «Настройка Видеоповтора».
   Для одного снимка достаточно `screenshot --compact`.
2. Для управления — `session start --compact --observe`. Сохрани выданный
   `sessionID`, проверь результат даже без кадра.
   При исходном `app_not_running` запускай `session start`
   напрямую: не вызывай перед ним `focus` или `center`. Ожидаются
   `mirrorWasRunning=false`, `mirrorLaunchedBySupervisor=true`.
3. Выбирай действие по свежему кадру. После паузы, смены окна или неожиданного
   состояния нужен `screenshot --session SESSION_ID --compact`. Координаты —
   доли окна 0...1. AX обычно видит только внешнее окно.
4. Выполни одно действие с `--session SESSION_ID --compact --observe`.
   Проверь изменение по снимку до следующего шага. В непрерывной серии
   используй этот же кадр для выбора действия.
5. После завершения или отмены поручения выполни
   `session stop --session SESSION_ID --compact`, затем `session status --compact`.
   Требуются `active=false`, `exitReason=explicit_stop`. Если сессия сама
   запустила Видеоповтор, дополнительно вызови `status --compact --no-ocr`
   и проверь `app_running=false`, если stop не вернул `sharedServiceActive=true`.
   Ранее открытое окно остаётся на месте.

`--session` обязателен для управления. `focus --visible` и `center --visible`
допустимы только вне hidden session по прямому запросу видимой диагностики.
Ошибка скрытого режима не разрешает visible/Computer Use fallback или остановку
lease ради клика. Не закрывай и не активируй посторонние приложения ради доступа.

У чатов разные `sessionID` и общая очередь. `sharedServiceActive=true`
оставляет экран другим чатам. При `BROWSER_SESSION_OBSERVATION_STALE`
заново выбери действие по свежему screenshot.

## Ожидание и сессия

Для ввода нужны 3 секунды покоя Mac. Жди тот же вызов до 10 минут без опроса,
досрочной отмены и просьб отложить Mac. При `input_idle_timeout` ввод не начался.
Объясни причину и следующий шаг без повтора. Ввод пользователя прерывает
действие, события могут потеряться. Не обещай незаметности или отката.

Сохраняй сессию между шагами. Простой 30 минут продлевают команды кроме
`session status`. При долгой паузе — `session keepalive --session SESSION_ID --compact`.
Предел 2 часа, включая повторный start. Блокировка, сон, смена дисплеев,
потеря приложения и сбой завершают сессию. Продолжай в новой со свежим кадром.

## Результат и ошибки

- `ok=true`/`events_posted=true` доказывают лишь отправку.
  `verification_required=true` требует сверки. После ошибки, частичного ввода
  или потери ответа не повторяй вслепую. Неизменный экран не доказывает успех.
- При `observation_error` сохрани сведения о вводе. Если есть `user_message`,
  перейди к настройке. Иначе повтори только screenshot.
  При `input_not_idle`/`input_user_active` проверь экран.
- `input_target_changed`, `input_focus_unavailable`, `input_window_not_ready`,
  `input_handoff_expired`, `input_focus_restore_failed`, `input_guard_interrupted`
  требуют read-back. Ошибки `input_guard_unavailable`/`input_guard_disabled`
  запрещают ввод без защиты. `AXError -25205` означает неподдерживаемый атрибут,
  а не доказанную потерю TCC.
- `session_runtime_changed`: останови exact старую сессию, проверь cleanup,
  создай новую. Истёкшая lease не разрешает повтор неизвестного результата.

## Настройка Видеоповтора

Если `screen_state` равен `welcome_only` или `pairing_required`, даже в ошибке старта,
сразу передай пользователю `user_message` на его языке, в том числе по расписанию.
Назови прерванную операцию. Если связь работала, объясни, что нужно повторное
сопряжение. Причину сброса не угадывай. Шаги — открыть «Видеоповтор iPhone»
на Mac, пройти настройку Apple, код вводить только на телефоне, заблокировать
iPhone рядом с Mac и дождаться его экрана на Mac. Код в чате не запрашивай.

Не нажимай `retry`, не жди 30 минут. Закрой свою сессию по п. 5.
Без `sessionID` не вызывай stop. После подтверждения перечитай навык и статус,
проверь по свежему кадру связь и результат прерванного действия.

Отсутствие окна не доказывает сброс. Проверь `status --compact --no-ocr`.
При неясной причине попроси открыть приложение на Mac и пройти настройку,
только если её предложит Apple.

## Подключение

`session start`, `retry`, `wait-connected` ждут 3–30 секунд и два кадра
с AX-навигацией. При `connection_candidate=true` проверь кадр. Фон Apple
недостаточен, тёмный экран приложения допустим. При `blocked` смотри причину
Apple, при `timed_out`/`observation_failed` — `connection_error`.

- `connecting` вне ожидания — `wait-connected --session SESSION_ID --compact --observe`.
- `interrupted`/`iphone_not_found`/`timed_out`/`error` — после свежей ошибки Apple
  `retry --session SESSION_ID --compact --observe` (до трёх попыток).
- `iphone_in_use` при старте или перехвате, в том числе в `observation` —
  прекрати ввод и сверь экран Apple. Не завершай ход и не проси ответа.
  Сохрани `captured_at` первого занятого кадра как MS. Без сессии начни её.
  Пока занят, жди до первой минуты таймером чата (в Codex `clock.sleep`, мс).
  Затем выполни
  `check-available --session SESSION_ID --since MS --compact --observe`.
  Команда сама проверяет экран и при необходимости нажимает «Подключиться».
  При `next_check_seconds` > 0 жди столько секунд и повторяй с исходным MS.
  Проверки на 1, 2, 3, 4, 5, 10, 15, 20, 25, 30-й минутах, без сброса срока.
  По сообщению об освобождении проверь сразу, при отмене остановись.
  При `connection_outcome=candidate` проверь новый кадр и результат прерванного
  шага. Продолжи без слепого повтора. При другой причине перейди к ней. Только если
  `next_check_seconds=0` и iPhone всё ещё занят, закрой свою сессию по п. 5
  и попроси сообщить, когда iPhone будет свободен и заблокирован.
- `physical_unlock_required` — сразу попроси ввести код-пароль на самом iPhone
  и заблокировать его. После подтверждения получи свежий снимок,
  выполни один `retry --session ID` с `--compact --observe`
  и проверь итоговый кадр и `connection_outcome`.
- `connected_or_unknown` — проверь готовность и снимок.

`retry` нажимает AX-кнопку «Подключиться»/Connect или «Повторить попытку»/Try Again/Retry.

## Действия

```text
click --x 0.50 --y 0.72 --session SESSION_ID --compact --observe
long-press --x 0.50 --y 0.72 --duration-ms 800 --session SESSION_ID --compact --observe
scroll --direction down --pixels 480 --session SESSION_ID --compact --observe
type-text --x X --y Y --text TEXT --session SESSION_ID --compact --observe
home --session SESSION_ID --compact --observe
app-switcher --session SESSION_ID --compact --observe
spotlight --session SESSION_ID --compact --observe
```

Для прокрутки используй scroll, не drag. Просьба «закрыть приложение» на iPhone
обычно означает `home`; force quit через App Switcher — только по прямой просьбе.

`long-press`: одна точка, 800 мс по умолчанию; `--duration-ms` — целое 500...1000.
Только скрытая сессия, без `--count`. Handoff остаётся двухсекундным, отмена
отпускает кнопку. `duration_ms` — запрос, не доказательство исполнения.
Проверь изменение по снимку; после прерывания также нельзя повторять вслепую.

`type-text` сам кликает по полю и вводит однострочный текст до 128 UTF-16 единиц
без clipboard, AppleScript, Computer Use и Enter. Пароли/OTP/секреты через argv
запрещены. Текст не повторяется в JSON/OCR ответа даже с `--ocr`; проверяй снимок.
Для замены сначала очисти поле его видимой кнопкой и проверь результат;
`⌘A` не является универсальным выделением на iPhone. Отправка, удаление,
подтверждение и оплата сохраняют обычные границы пользовательского поручения.
