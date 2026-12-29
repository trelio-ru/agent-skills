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

Нужны локальный Mac, уже сопряжённый iPhone рядом с Bluetooth/Wi-Fi и ранее
выданные «Универсальный доступ»/«Запись экрана». Runtime не запрашивает TCC сам;
при отсутствии разрешения сообщи точное ограничение. Другие OS/cloud получают
`IPHONE_MIRRORING_UNSUPPORTED_PLATFORM`. Computer Use оставь для внешней
диагностики: в скрытой сессии его PiP может показать виртуальный курсор.

## Экономный рабочий цикл

Используй `--compact`; `--ocr` добавляй только для чтения текста.
Без `--compact` остаётся полный диагностический формат.

`--observe` сохраняет итоговый снимок в `observation.output`; открой встроенным
просмотрщиком, без повторного screenshot того же кадра. `screenshot --compact`
возвращает `output`. PNG — приватные временные файлы вне Git. Для экспорта:
`--output ABSOLUTE_PATH`, без перезаписи чужих файлов.

1. Начни с `status --compact --no-ocr`. Для одного read-only снимка достаточно
   `screenshot --compact`; серия действий требует скрытую сессию.
2. Выполни `session start --compact --observe`, сохрани точный `sessionID`
   и открой снимок. При исходном `app_not_running` запускай `session start`
   напрямую: не вызывай перед ним `focus` или `center`. Ожидаются
   `mirrorWasRunning=false`, `mirrorLaunchedBySupervisor=true`.
3. Каждое действие выбирай по свежему проверенному изображению. Снимок после
   предыдущего шага может быть исходным кадром следующего в непрерывной серии.
   После паузы, смены окна или неожиданного состояния получи новый
   `screenshot --session SESSION_ID --compact`. Координаты — доли рабочего
   окна 0...1, а не старые экранные пиксели. AX обычно видит только внешнее окно.
4. Одно действие: `--session SESSION_ID --compact --observe`, затем просмотр
   и проверка изменения. Действие и просмотр можно объединить в tool call;
   следующее выбирай после просмотра, без слепых цепочек.
5. После завершения или отмены поручения выполни
   `session stop --session SESSION_ID --compact`, затем `session status --compact`.
   Требуются `active=false`, `exitReason=explicit_stop`. Если сессия сама
   запустила Видеоповтор, дополнительно вызови `status --compact --no-ocr`
   и проверь `app_running=false`, если stop не вернул `sharedServiceActive=true`. Уже работавшее до сессии приложение
   возвращается на прежнее место и остаётся открытым.

`--session` обязателен для управления. `focus --visible` и `center --visible`
допустимы только вне hidden session по прямому запросу видимой диагностики.
Ошибка скрытого режима не разрешает visible/Computer Use fallback или остановку
lease ради клика. Не закрывай и не активируй посторонние приложения ради доступа.

Сессии чатов имеют разные `sessionID`, команды идут в очередь. Stop с
`sharedServiceActive=true` оставляет экран другим чатам. При
`BROWSER_SESSION_OBSERVATION_STALE` нужен свежий screenshot и новый выбор
действия. Второй start не продлевает общий hard deadline.

## Ожидание и сессия

Перед HID runtime ждёт 3 секунды покоя Mac, максимум 10 минут, сохраняя
фокус и курсор. Жди тот же вызов без опроса, досрочной отмены или просьб
отложить Mac. При `input_idle_timeout` ввод не начался. Сообщи причину и
следующий шаг, не запускай ожидание заново.

Гонка до отправки возвращает к ожиданию. Ввод пользователя прерывает операцию,
его события во время защиты могут потеряться. Не обещай незаметности или
отката. Отмена прекращает ожидание и отложенный ввод.

Простой сессии по умолчанию — 30 минут. Команды и
`session keepalive --session SESSION_ID --compact` продлевают его, `session status`
нет. Сохраняй сессию между шагами. Keepalive нужен лишь при долгой паузе
незавершённой работы. Через два часа сессия истекает. Для продолжения создай
новую со свежим снимком без нового разрешения. Lock/sleep, смена дисплеев,
потеря приложения и авария завершают lease.

## Результат и ошибки

- `ok=true`/`events_posted=true` доказывают отправку, а не выполнение на iPhone.
  `verification_required=true` требует просмотра результата. Частичный ввод,
  ошибка, crash или отсутствие этих полей не разрешают слепой повтор.
- `observation_error` означает сбой снимка; исходные сведения о вводе остаются
  действительными. Получи только новый screenshot. Не повторяй действие ради
  картинки. Неизменный экран сам по себе не доказывает успех нажатия.
- `input_not_idle`/`input_user_active` в окончательном ответе — операция, которую
  runtime не смог безопасно вернуть к ожиданию; проверь экран.
- `input_target_changed`, `input_focus_unavailable`, `input_window_not_ready`,
  `input_handoff_expired`, `input_focus_restore_failed`, `input_guard_interrupted`
  требуют read-back. Ошибки `input_guard_unavailable`/`input_guard_disabled`
  запрещают ввод без защиты. `AXError -25205` означает неподдерживаемый атрибут,
  а не доказанную потерю TCC.
- `session_runtime_changed`: останови exact старую сессию, проверь cleanup,
  создай новую. Истёкшая lease не разрешает повтор неизвестного результата.

## Подключение

`session start`, `retry`, `wait-connected` ждут от 3 до 30 секунд и два кадра
с доступной AX-навигацией. При `connection_candidate=true` проверь кадр
`--observe`. Одного OCR `connected_or_unknown`, серого кадра или фона Apple
недостаточно. Тёмный фон приложения допустим. При `blocked` смотри причину Apple,
при `timed_out`/`observation_failed` — `connection_error`. Сохрани `sessionID` для
cleanup. Не повторяй команды ради снимка или при неизвестном исходе.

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
