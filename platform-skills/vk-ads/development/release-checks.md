# Проверки перед выпуском

## Тестовый кабинет

Синтетические
регрессии подтверждают логику runtime, но не доступность этих методов в
реальном кабинете. Перед platform publication обязателен live smoke с
тестовым кабинетом: чтение → approved создание paused дерева → read-back →
approved обновление → read-back → approved очистка. Production keys/данные
не входят в tests/source/package. Запуск с расходом не нужен для smoke.

## Нативные проверки

Синтетические tests выполняются на Linux/macOS/Windows; native tests реально
проверяют Keychain/DPAPI, wrong account и ACL; Windows negative test открывает
inheritance synthetic файла и проверяет отказ до расшифровки. Fixture codec доступен только
через constructor в tests, отсутствует в CLI/env. До платформенной публикации
нужны зелёный exact hosted gate и отдельный реальный VK API smoke.
Windows fixture bootstrap имеет отдельный watchdog 120 секунд и сообщает
только фиксированную стадию: зависание не превращается в бесконечный CI job,
private paths, packets и native stderr в diagnostic не включаются.
Отдельный native control за 10 секунд проверяет private stdin/EOF штатного
PowerShell процесса до ACL/DPAPI; observer выдаёт только фиксированные имена
стадий и не позволяет пропустить guards. Observation tests используют полный
30-секундный wait и lease 120 секунд, чтобы проверять переход, а не скорость OS.
Native roundtrip сообщает фиксированные стадии wrong-account, ACL и policy,
без значений/путей. Синтетическая проверка Process policy использует Framework
JSON/serialization и exact security cmdlet; discovery посторонних utility
модулей не должен расходовать native deadline. Проверка неизменности policy
до/после и все ACL/DPAPI assertions остаются обязательными.
