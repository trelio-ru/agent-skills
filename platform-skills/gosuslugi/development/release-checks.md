# Проверки и выпуск Госуслуг

Минимальный gate: `node --test platform-skills/gosuslugi/tests/runtime.test.mjs platform-skills/gosuslugi/tests/services.test.mjs`
на macOS и Windows и `browser-smoke.test.mjs` на обеих OS. Последний использует
отдельный headed browser и полностью synthetic intercepted provider pages,
проверяет login/password/SMS, отсутствие преждевременного OTP запроса, одну
форму, одинаковый PID, snapshot без localStorage и пустую mobile/desktop форму.
Delegated regression `playwright-client.test.mjs` проверяет настоящий headed
browser с synthetic transport для двух несвязанных сайтов, password/TOTP,
native permits, permission, callback и возврат тех же context/page. Те же
password/TOTP/SSO сценарии проверяют direct popup, собственные postMessage/close
сайта и сохранение текста/выбранного файла в исходной форме. Отдельный
сценарий с двумя кнопками проверяет промежуточную modal, доступность state
в последовательной очереди и появление ESIA popup только после второго click.
Regression проверяет новый helper для отдельной процедуры в той же Page после
завершённого callback, сохранение полей/files/consent и запрет перехода из pending,
failure, неизвестной подачи или повторного step. Unit gate проверяет advisory
wait, поздний request, failure/cleanup precedence
и отсутствие Page/Context/raw errors в snapshot. Затем
выполняются arbitrary JS, заполнение, upload, browser Blob download и переход
к следующему сайту. HTTP скачивание реального provider этим fixture не моделируется. Tests не
выполняют реальный ЕСИА-вход. Native crash/hang tests реально запускают
процессы и доказывают, что unrelated sentinel не завершается; Windows DPAPI
test исполняется только на настоящей Windows, не подменой process.platform.
Завершение headed smoke повторяет двухсекундный fallback production worker:
при зависшем Chrome close native guardian закрывает принадлежащий ему browser.
Headed regression проверяет обычное состояние окна до и после автоматического
входа, а на macOS также сравнивает только foreground PID с owned browser PID
через read-only `lsappinfo`, без чтения чужих окон.
Родительский тест принимает успех только после проверки отсутствия этого PID,
а не по одному результату функциональных assertions.

Тот же headed smoke запускает настоящий `Portal.open` с production request
policy и synthetic network transport: внешние CSS/JS и HTML-шаблон обязаны
отрисовать страницу, а CDN POST/API/navigation и analytics scripts блокируются.
Unit gate отдельно проверяет XHR-path allowlist, URL parsing и прежние границы
auth/storage. Публичная maintainer-проверка
`node platform-skills/gosuslugi/development/run-public-bootstrap.mjs`
открывает только фиксированную главную в пустом headed context под native guardian
с лимитом одна минута. Она не читает vault, не вводит credentials и не вызывает
authenticate; вывод ограничен счётчиками рендера, origins, публичными static
paths, request types/status и фиксированными кодами. Query/fragment, non-static
paths, response bodies, raw DOM, screenshots и browser errors не возвращаются.
Категория `not_found` проверяет и путь `/404`, и фактическую формулировку ошибки.
Для видимого «Войти» допустимы только тип элемента, origin и фиксированная
категория пути из allowlist; OAuth query/fragment не возвращаются.

Перед публикацией требуется успешный cross-platform CI exact source SHA.
При исчерпанной hosted-квоте `gosuslugi-security.yml` использует тот же
`TRELIO_ACTIONS_RUNNER_MODE=self-hosted`, сохраняя весь набор проверок на двух
соответствующих OS. Для macOS нужен repo-scoped label
`trelio-agent-skills-release`, для Windows – `trelio-agent-skills-windows`.
Windows runner исполняет один job в интерактивной desktop-сессии, чтобы headed
browser regression проверял настоящий браузер. Допустима Windows VM;
runner/Node соответствуют её нативной архитектуре, которая фиксируется в CI,
а Windows API остаются настоящими. Это не расширяет заявленные архитектуры
пользовательского runtime и не подменяет обычную hosted-матрицу после её возврата.
Отсутствие одного runner не разрешает пропустить его leg либо считать другую
OS достаточной. После восстановления квоты обычная hosted-матрица возвращается
без изменения tests или release gate.
Source-only maintainer runner
`node platform-skills/gosuslugi/development/run-live-login.mjs --confirm-live-login`
допускается на macOS только по явной просьбе владельца проверить живое
подключение. Перед запуском exact company/member разрешаются через
авторизованный Fippo context и передаются штатным nonsecret identity transport.
Runner требует существующий vault и завершённую прежнюю сессию, не принимает
альтернативное хранилище/URL/credentials и не импортирует данные.
Штатный worker выполняет OS unlock, decrypt, вход и cleanup под неизменным
native deadline. Диагностика возвращает только fixed page/challenge категории,
boolean evidence, bounded counts (включая фиксированные controls личного
кабинета), page/host categories, sent-флаги и browser source SHA; raw text,
labels, имена, URL/query, input values и network bodies не сохраняются.
Во время одной проверки maintainer `resume --session ID` может перечитать
только fixed `scripts/browser.mjs`: Portal/context и флаги отправки сохраняются.
Для управления используются штатные `status`, `resume`, `stop` того же source
и identity. `credentials_required` требует остановки без нового setup;
после результата обязательны `stop --session ID` и проверка `closed`.
Эта source-проверка не заменяет fresh signed-package read-back после публикации.

Guarded publication сопровождается ручными OS unlock + ESIA smoke на
macOS/Windows через возвращённый signed runtime. До этих smoke нельзя
объявлять интеграцию проверенной на реальных аккаунтах. Источник и release
manifest сами по себе не меняют live current catalog. Не выполнять реальный
вход, импорт или системное подтверждение без участия пользователя.
