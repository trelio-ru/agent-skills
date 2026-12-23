# Проверки перед выпуском

## Единый движок Audio2TXT

Обновляй оба навыка вместе из одной проверенной рабочей копии
[Audio2TXT](https://github.com/ivaschru/audio2txt). Сайт, сервер, приложения
и навыки используют один порядок обработки. Меняй нарезку, разметку,
обработку наложений и сборку реплик в Audio2TXT. В пакеты входят
самодостаточные копии для автономной установки. Общий адаптер меняй в
`audio-transcription`. Параметры, словари и результаты личного кабинета
остаются в отдельной части `audio2txt`.

Из каталога `platform-skills/audio-transcription` выполни

```sh
uv run --no-project --with onnx==1.19.1 --python 3.12 python -IB development/sync-engine.py "$AUDIO2TXT"
uv run --no-project --with onnx==1.19.1 --python 3.12 python -IB development/sync-engine.py "$AUDIO2TXT" --check
node development/prepare-ci.mjs
node --test tests/runtime.test.mjs ../audio2txt/tests/remote-mcp-contract.test.mjs
node development/check-parity.mjs "$(node -p 'require("./.ci-state.json").root')" "$MAC_CLI" "$MODELS"
```

Скрипт синхронизации запускает из указанной копии генератор графов Windows.
Сверь происхождение и изменения этой копии до запуска. Проверь ревизию и
SHA-256 в `development/engine-origin.json`. Для версии Sherpa из
`shared/transcription/sherpa.version` обновляй оба пакета в `engine/v4/pyproject.toml`
и пересобирай lock через `uv lock --no-build`. Файлы `.onnx.gz` содержат только
описания графов с внешними тензорами. Веса скачивает установщик по манифесту.
Проверка на Mac сравнивает установочные пакеты и приложение на публичных
записях с одним голосом, двумя голосами и перебиваниями. Требуется совпадение
текста, таймкодов, длительности и говорящих с разметкой и без неё.
Версия локального runtime одна на оба пакета. Версии карточек независимы.

## Публикация зеркала для старых заданий GigaAM-v3

Maintainer публикует только проверенную byte-identical копию с её license notice.
Private staging под `/opt/trelio-media/.model-staging/`
проверяется целиком до атомарного create-only rename в
`/opt/trelio-media/public/model-artifacts/gigaam/<sha256>/`; прежний каталог
никогда не перезаписывается. После публикации обязательны обычный HTTPS,
Range и полное публичное size/SHA read-back. Новый checkpoint получает иной
путь и отдельную reviewed публикацию, а не замену bytes под старым URL.

## Проверка распознавания

CPU gate исполняется нативно на GitHub-hosted macOS/Windows/Linux, включая
first setup без ambient переменных архитектуры, реальный checkpoint и длинный
искусственный PCM stream. Windows regression отдельно проверяет настоящую
цепочку Node → managed Python с host-filtered environment.
Speech inference uses the unchanged official public `example.wav` (361324 bytes,
SHA-256 `d8aaaa18a5098d7c6de0595ae7ac1e64cacd0d4022af3595213bdaf23be77e69`).
These development-only bytes are checked before each native test and excluded
from the signed package. Provenance is in `fixture.json`; inference
no longer depends on the upstream CDN's sample-audio TLS availability. Real
model installation/inference, original durations and assertions remain mandatory.
Whisper uses an additional public-domain English fixture pinned in
`english-fixture.json` and the same Russian fixture. Native gates
check explicit English, automatic language detection and Whisper on Russian speech.
