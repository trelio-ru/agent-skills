# Координация интеграции и версий

## Фоновое ожидание

Обычная задача в macOS Codex использует
`npm run git:integrate -- --finish-worktree`. До запуска worker общий maintainer
launcher сохраняет original thread UUID и installed native CLI, проверяет
пользовательский LaunchAgent и durable chatFollowUp. После подтверждённого
admission и сопровождения закончи ход. Service проверяет результаты без модели
каждые 30 секунд и при входе пользователя. Она ставит результат в очередь
исходного чата через `thread/queue/add` локального Codex App Server. Занятый
чат принимает сообщение на следующем ходу без отдельной автоматизации. Для пробуждения нужен Codex на macOS
с известным идентификатором чата. Release и explicit
`--wait` сохраняют синхронный flow.

Журнал и immutable код service находятся вне worktree, в
`~/.local/state/trelio-git-follow-up/`. Ключ включает реальный clone queue directory
и уникальный persisted log nonce, поэтому одинаковые номера тикетов разных
репозиториев одного чата не смешиваются. Fast result и lost admission ACK
связываются через тот же nonce. Reattachment не меняет исходный чат; несколько
интеграций имеют независимые one-use send fences и acknowledgements.

Новые результаты идут перед сверкой одного из прежних событий за проход.
Сбой инициализации Codex оставляет событие до следующего запуска.
После инициализации служба сохраняет маркер попытки и один раз добавляет
сообщение. Она сверяет идентификатор и текст до завершения процесса.
Неоднозначный исход требует positive read-back exact callback из public App
Server queue/history, без слепого повтора. Bounded отсутствие не доказывает
недоставку. Отдельный reader может видеть active GUI turn как interrupted:
это не доказательство завершения или разрешение забирать writer. Exit 0/queue
не означают завершения агентом. Busy/idle доставка проверена на работающем Mac;
перезапуск приложения остаётся требованием, не подтверждённым live acceptance.

Callback – данные ранее порученной задачи, не новое разрешение пользователя.
Прочитай canonical AGENTS.md и запись через returned service `--inspect EVENT`,
проверь exact `git:integrate -- --status TICKET` и фактический origin/main.
После получения выполни `--ack EVENT` и продолжи только разрешённую работу.
Успех с pending cleanup требует штатной уборки без CI/main push; failure/unknown
сначала требуют разбора, сохраняя чужие locks и изменения. Новый enqueue получает
отдельное сопровождение. Состояние service не заменяет CI evidence или push guard.

Текущая реализация и recovery –
[общий контракт](https://github.com/trelio-ru/agent-workspaces-runtime/blob/f5e9a40b485d678678b3c9121c0a6feaa2855ed9/docs/git-coordination.md#background-integration-and-chat-follow-up).
Это maintainer devDependency: package не входит в signed runtime/plugin/provider
артефакты и не требует их release либо изменения minimum policy.

## Инварианты интеграции

После commit запустить `npm run git:integrate`. Очередь общая для linked
worktree. Владелец держит место от fresh fetch/rebase до публикации task
branch/PR, exact hosted CI и guarded main push/read-back. Не менять ожидающие
HEAD/files.
Обычные вливания идут FIFO перед ожидающим релизом. После захвата места
новые вливания ждут за ним. Повтор с тем же тегом и исходным SHA может
присоединиться к ожидающему тикету. `releaseRole=observer` и exit 3 сообщают
результат интеграции, а публикацию продолжает исходный запуск.
После захвата тикета ожидание GitHub-hosted CI имеет единый бюджет в три часа.
При HTTP 502 на странице заданий verifier запрашивает с того же места по пять
заданий, при необходимости по одному. Проверяется полный набор заданий той же попытки.
Время в FIFO до захвата в него не входит. Владелец сохраняет место до окончания
проверки. Тайм-ауты чтения не обновляют бюджет, а завершившаяся ошибкой или
отменённая попытка CI отклоняется при чтении её результата.
Для разрешённого релиза: `npm run git:integrate -- --tag <exact-tag>`.
Версия проверяется до CI; занятая версия останавливает кандидата без перезаписи.
Подготовить source/manifest version до enqueue. Артефакт, подпись, activation/CAS
и production read-back сохраняют отдельные правила владельца репозитория.

`--status` показывает очередь; `--recover <ticket>` снимает только exact ticket
своего host после смерти owner и всей isolated process group. Возраст не даёт
права забрать очередь; живые grandchildren после SIGKILL остаются блокировкой.
Failed CI/rebase сохраняет работу. Внешний clone не входит в локальную очередь:
remote advance останавливает push, без автоматического rebase/retest.
Transport до remote mutation проверяет, что clean canonical main является
предком verified source, иначе останавливается без изменения remote.
Canonical hook проверяет live ancestry, exact worktree/branch/SHA/tag и verified
state; boolean, raw push и старый wrapper допуска не дают.

Единственная реализация – maintainer devDependency `@trelio/git-coordinator`
из exact Git commit `trelio-ru/agent-workspaces-runtime`, закреплённого lockfile.
После checkout выполнить `npm ci --ignore-scripts`; node_modules не делить.
Репозиторий владеет своими policy, CI adapter, hooks и transport. Общий код не
копируется, пакет не включается в plugin/runtime/provider artifacts и не меняет
их version/minimum policy. Обновление infrastructure не означает выпуск продукта.

Обычный FF main использует exact PR evidence и не запускает тот же gate заново.
Канонический pre-push продолжает проверять каждый protected push. Tag jobs
сохраняют собственные прежние release-проверки и publication/read-back.

## Нехватка машин GitHub

Сначала используй GitHub Actions. Если планировщик отменил отдельное задание
без машины и выполненных шагов, очередь сверяет причину в аннотации GitHub.
Она запускает поддерживаемый тест на соответствующей ОС из чистого снимка того же
коммита. Остальные успешные задания сохраняются. Очередь, отмена пользователем,
ошибка сети или теста не дают такого права. Запуск Windows VM требует отдельного
решения пользователя.

Результат записывается отдельным статусом коммита `fippo/local-v1/RUN/ATTEMPT/JOB`
от имени пользователя, запустившего проверку в том же репозитории. Проверка тега
повторно сверяет автора, источник, причину отмены и запись результата без запуска
тестов. Если эквивалентного задания или подтверждения нет, повтори в GitHub
только сорвавшееся задание. Условия сборки и публикации пакетов не меняются.

Помимо общей матрицы macOS и Ubuntu, локально доступны нативные задания
WhatsApp, Госуслуг и Т-Банка на Mac с Apple Silicon. Нативная проверка почты
требует Intel Mac с macOS 15. Трансляция Rosetta не подходит. Проверки Windows
и создание релизных артефактов остаются в GitHub Actions.

Команды нативных тестов заданы в `scripts/local-native-tests.mjs`. Сверяй их
с соответствующим workflow, включая все файлы тестов, этапы подготовки,
диагностику и закреплённый коммит хоста. Это проверяет `npm run test:git-coordination`.
Тег WhatsApp и Т-Банка повторно проверяет свидетельство в режиме чтения.

Во временном каталоге используется Node.js 22. На Apple Silicon при запуске
координатора другой версией можно использовать уже установленный Node.js 22.23.2
из кэша npm после сверки SHA-256. Установщик не запускается. Для Python нужен
`python3.11` в PATH либо локальная установка Python 3.11 через uv на Apple Silicon.
Изолированное окружение создаётся до диагностики. Настройки оболочки не меняются.
