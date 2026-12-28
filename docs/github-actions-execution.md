# GitHub Actions

Если GitHub подтвердил нехватку машин, [запусти только недостающее задание](git-coordination.md#нехватка-машин-github).
Оставь общий режим `hosted`. Для такого случая не нужна регистрация раннера или смена режима репозитория.

При подтверждённой отмене без машины для нативного задания используй тот же
`git:integrate`. Он проверит доступность конкретной архитектуры Mac и выполнит
только отсутствующие тесты. Список платформ и условия описаны в
[порядке локальной проверки](git-coordination.md#нехватка-машин-github).
Не регистрируй рабочий Mac как постоянный runner публичного репозитория.

Общие provider gates исполняются на GitHub-hosted runners. Переменная
`TRELIO_ACTIONS_RUNNER_MODE=hosted` либо её отсутствие выбирает этот режим.
Обязательные OS и native gates не сокращаются из-за локальной платформы.
Зелёный exact SHA/OS не дублируется локальным полным прогоном.

Node suites с native watchdog/headed browser исполняются последовательно по
файлам (`--test-concurrency=1`) и в общей matrix, и в fallback. Они разделяют
реальный desktop и часы внутри job; параллельные browser/native fixtures не
должны искажать deadline proof. Набор assertions, тайм-ауты и native limits
при этом не ослабляются.

Почтовый native gate использует hosted `macos-15-intel` и `windows-latest`.
Exact verifier требует соответствующие имена jobs. Native OS/architecture,
Keychain/DPAPI, ACL и lifecycle assertions выполняются полностью на этих OS.

Tagged workflow собирает один artifact на `ubuntu-latest`; production signing
не выполняется в GitHub. Telegram MTProto имеет отдельную приватную сборочную
границу по [release-process.md](release-process.md).

Self-hosted fallback допустим только после явного GitHub quota/billing blocker
с exact run URL и diagnostic. Queue delay, 5xx и failed tests не доказывают
исчерпание лимита. Существующий repo-scoped runner запускается только на один
ожидаемый job; постоянная service и новая регистрация не требуются. Запуск
Windows VM требует отдельного прямого разрешения на конкретный запуск.
После реального успешного hosted gate возвращается `hosted` с read-back,
локальные runners остаются offline, поднятая для CI VM выключается.

Network errors проходят минимум три безопасных повтора с растущей паузой.
Перед повтором неоднозначной mutation проверяется её фактический результат.
Подмена artifact локальной сборкой, изменение immutable tag и обход CAS запрещены.

## Выбор provider проверок

Текстовый навык регистрируется файлом `platform-skills/<id>/ci.json` рядом с
`SKILL.md`.

```json
{
  "schemaVersion": 1,
  "kind": "instruction-only"
}
```

Для этого режима требуются непустой обычный файл `SKILL.md` и отсутствие
`release.json` и `remote-mcp.json`. Регистрация не принимает команды, пути к
тестам или параметры подготовки рантайма.

Если PR меняет только файлы зарегистрированных текстовых навыков,
`public-source.yml` проверяет публичность отслеживаемых исходников, лимиты
инструкции и ответа MCP, схему метаданных каталога. Сборка пакетов и матрица ОС
не запускаются. Смешанный PR сохраняет проверки всех остальных изменённых
файлов. Обе стороны переименования учитываются в плане.

У существующих навыков с отдельными проверками поведения сохраняется их
маршрут. Например, у Google AI Search проверяется REPL-контроллер браузера.

Изменения внутри provider выбирают только его обязательные OS и shared
instruction/package contracts. Новые Node providers регистрируют `ci.json`
в своей папке: schemaVersion, language=node, testFile под tests/ и prepareFile
под development/. Общие selector/workflow/executor для добавления не меняются.
Регистрация не может переопределить прежний маршрут или выбрать соседний
provider, symlink, shell command либо внешний path. Preparation выполняется
exact Node argv с shell=false. Package mode не устанавливает browser fixtures.

Декларативные Remote MCP providers с `remote-mcp.json` проходят свои
prepare и regression steps на всех OS. Builder и проверка детерминизма
пакета остаются для providers с исполняемым `release.json`.

Изменение `ci.json` или provider-owned preparation остаётся в scope этого
provider. Изменение общей логики в `platform-skills/tools/**` или общего
workflow запускает полный набор, включая новые регистрации. Это сохраняет
защиту от незаметного отключения чужих проверок без полного прогона на каждый
новый навык. Unknown provider и malformed registration завершаются fail-closed.

При полном удалении провайдера GitHub Actions и очередь интеграции используют
общий селектор. Он подтверждает отсутствие всего каталога в точном коммите PR.
Проверки удалённого провайдера исключаются, общие проверки инструкций и пакетов
остаются обязательными. Если в коммите удалён только `ci.json` и в каталоге
остался исходный код, селектор останавливает интеграцию.
