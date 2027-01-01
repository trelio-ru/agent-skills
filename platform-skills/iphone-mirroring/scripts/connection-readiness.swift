import Foundation

func normalized(_ value: String) -> String {
    let replaced = value
        .replacingOccurrences(of: "\u{00A0}", with: " ")
        .replacingOccurrences(of: "\u{202F}", with: " ")
        .lowercased()
    return replaced.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
}

// У Apple есть два разных признака одной ручной настройки. При первом
// отказе ещё видно рабочее окно с предложением включить iPhone. При
// следующем запуске может остаться только отдельное окно приветствия.
// Оба случая возможны и на новом Mac, поэтому причину сброса не угадываем.
enum MirrorSetup: String, LocalizedError {
    case welcome = "welcome_only"
    case enable = "pairing_required"

    var message: String {
        "Нужно настроить сопряжение iPhone с Mac для Видеоповтора. Откройте «Видеоповтор iPhone» на Mac и завершите настройку по подсказкам Apple. Если потребуется код-пароль iPhone, введите его на самом телефоне. Затем заблокируйте iPhone, оставьте рядом с Mac и дождитесь экрана телефона на Mac."
    }

    var errorDescription: String? { message }

    static func isWelcomeTitle(_ title: String) -> Bool {
        let value = normalized(title)
        return value.contains("добро пожаловать") || value.contains("welcome")
    }

    // Окно приветствия иногда сосуществует с рабочим. Для диагностики
    // берём только заголовки окон ScreenContinuity текущего запуска.
    // Вспомогательные панели и пустой список сами по себе ничего не доказывают.
    static func windowState(titles: [String]) -> MirrorSetup? {
        let names = titles.map(normalized)
        guard !names.contains("видеоповтор iphone"), !names.contains("iphone mirroring"),
              titles.contains(where: isWelcomeTitle) else { return nil }
        return .welcome
    }

    // Локализованные заголовки и кнопка Apple. Отдельное слово «включить»,
    // запрос разблокировки и обычный обрыв связи не означают потерю пары.
    static func prompt(_ lines: [String]) -> MirrorSetup? {
        for line in lines {
            switch normalized(line) {
            case "iphone not enabled", "iphone не включен", "iphone не включён",
                 "enable iphone", "включить iphone":
                return .enable
            case "welcome to iphone mirroring", "добро пожаловать в видеоповтор iphone!",
                 "добро пожаловать в видеоповтор iphone":
                return .welcome
            default: continue
            }
        }
        return nil
    }
}

func classifyScreen(_ lines: [String], controlsReady: @autoclosure () -> Bool? = nil) -> String {
    // В работающем приложении на телефоне могут встретиться те же слова.
    // Для обычного снимка меню AX читаем только при совпадении с подсказкой,
    // при ожидании соединения используем уже полученный результат проверки.
    if let setup = MirrorSetup.prompt(lines), controlsReady() != true { return setup.rawValue }
    let text = normalized(lines.joined(separator: " "))
    if text.contains("введите код-парол")
        || text.contains("код-пароль на iphone")
        || text.contains("разблокируйте iphone")
        || text.contains("passcode required")
        || text.contains("enter your passcode")
        || text.contains("unlock your iphone")
        || lines.contains(where: { normalized($0) == "unlock iphone" }) {
        return "physical_unlock_required"
    }
    // При перехвате заголовок может сообщать лишь об обрыве или тайм-ауте.
    // Причина в пояснении Apple важнее заголовка. Отдельная строка заголовка
    // отличает занятый телефон от «На iPhone используется камера/микрофон».
    if lines.contains(where: { normalized($0) == "iphone используется" })
        || text.hasPrefix("iphone используется ")
        || text.contains("iphone сейчас используется")
        || text.contains("iphone использовался во время подключения")
        || text.contains("iphone перестанет использоваться")
        || text.contains("iphone in use")
        || text.contains("iphone is in use")
        || text.contains("due to iphone use")
        || text.contains("when iphone is no longer in use") {
        return "iphone_in_use"
    }
    if text.contains("подключение прервано") || text.contains("connection interrupted") {
        return "interrupted"
    }
    if text.contains("iphone не найден") || text.contains("iphone not found") {
        return "iphone_not_found"
    }
    if text.contains("время истекло") || text.contains("timed out") {
        return "timed_out"
    }
    if text.contains("не удалось подключ") || text.contains("unable to connect") || text.contains("could not connect") {
        return "error"
    }
    if text.contains("подключение:") || text.contains("connecting to") {
        return "connecting"
    }

    // В подключённом режиме на экране может не быть распознаваемого текста
    // (например, только обои). Поэтому отсутствие известных системных экранов
    // является кандидатом на подключение, а не доказанным состоянием.
    return "connected_or_unknown"
}

// OCR не отличает серый кадр и фон Apple без текста от приложения iPhone.
// Поэтому кандидат требует независимого положительного AX-сигнала: системные
// пункты навигации включены до и после захвата exact рабочего окна.
struct MirrorConnectionSample {
    let screenState: String
    let controlsReady: Bool?
    let windowIdentity: String
    let observation: [String: Any]

    var effectiveState: String {
        guard screenState == "connected_or_unknown" else { return screenState }
        if controlsReady == nil { return "readiness_unavailable" }
        return controlsReady == true ? screenState : "connecting"
    }
}

struct MirrorConnectionWaitResult {
    let outcome: String
    let elapsed: TimeInterval
    let sample: MirrorConnectionSample?

    var json: [String: Any] {
        [
            "connection_outcome": outcome,
            "connection_candidate": outcome == "candidate",
            "connection_wait_seconds": (elapsed * 10).rounded() / 10,
            "screen_state": sample?.effectiveState ?? "not_checked",
            // Даже доступные команды Apple доказывают только transport-ready,
            // а не исполнение бизнес-действия или смысл содержимого экрана.
            "verification_required": true,
        ]
    }
}

// Одно ожидание принадлежит уже выполненному start/retry. Оно никогда не
// нажимает кнопку, не перезапускает приложение и не продлевает свой deadline.
// Clock, sleep и sample внедряются для проверки настоящего алгоритма без
// телефона/TCC; production использует только монотонные systemUptime-часы.
func waitForMirrorConnection(
    timeout: TimeInterval = 30,
    interval: TimeInterval = 1,
    minimumDelay: TimeInterval = 3,
    now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
    sleep: (TimeInterval) -> Void = { Thread.sleep(forTimeInterval: $0) },
    check: () throws -> Void,
    sample: () throws -> MirrorConnectionSample
) throws -> MirrorConnectionWaitResult {
    let started = now()
    let deadline = started + timeout
    let terminalStates: Set<String> = [
        "interrupted", "iphone_in_use", "iphone_not_found", "timed_out", "error",
        "physical_unlock_required", "app_not_running", MirrorSetup.welcome.rawValue, MirrorSetup.enable.rawValue,
    ]
    var last: MirrorConnectionSample?
    var candidateIdentity: String?
    var nextSampleAt = started + minimumDelay

    while now() < deadline {
        // Проверка caller/lease выполняется и во время начальной паузы.
        // Stop другой команды не оставляет CLI ждать и затем читать новую lease.
        try check()
        if now() < nextSampleAt {
            sleep(max(0, min(0.1, min(nextSampleAt, deadline) - now())))
            continue
        }
        let current = try sample()
        last = current
        try check()
        // Время OCR входит в тот же бюджет; кадр, завершившийся после deadline,
        // нельзя объявлять успешным на основании старого начала проверки.
        guard now() < deadline else { break }
        if terminalStates.contains(current.effectiveState) {
            return MirrorConnectionWaitResult(outcome: "blocked", elapsed: now() - started, sample: current)
        }
        if current.effectiveState == "connected_or_unknown", current.controlsReady == true,
           !current.windowIdentity.isEmpty {
            if candidateIdentity == current.windowIdentity {
                return MirrorConnectionWaitResult(outcome: "candidate", elapsed: now() - started, sample: current)
            }
            candidateIdentity = current.windowIdentity
        } else {
            candidateIdentity = nil
        }
        nextSampleAt = now() + interval
    }
    return MirrorConnectionWaitResult(outcome: "timed_out", elapsed: now() - started, sample: last)
}

// Каждая проверка занимает очередь только на время наблюдения и, если нужно,
// одного AXPress. Пока чат ждёт, Apple или другой владелец сессии уже могли
// восстановить соединение. Решение принимаем по новому кадру под той же
// блокировкой. Повторное наблюдение никогда не инициирует ещё одно нажатие.
func checkMirrorAvailability(
    observe: () throws -> MirrorConnectionWaitResult,
    reconnect: (MirrorConnectionSample) throws -> Bool
) throws -> MirrorConnectionWaitResult {
    let current = try observe()
    guard current.outcome == "blocked", let frame = current.sample,
          frame.screenState == "iphone_in_use", frame.controlsReady != true,
          try reconnect(frame) else { return current }
    return try observe()
}

// captured_at передаётся между отдельными вызовами в миллисекундах Unix.
// Таймер чата освобождает очередь устройства и может проснуться по сообщению.
// Пропущенные точки не догоняем серией запросов. Ноль означает, что телефон
// всё ещё занят после последней проверки. Другая причина завершает этот цикл.
func nextInUseCheckSeconds(
    for result: MirrorConnectionWaitResult, since: Int, now: Int
) -> Int? {
    guard result.outcome == "blocked", result.sample?.screenState == "iphone_in_use" else { return nil }
    let elapsed = max(0, now - since)
    for minute in [1, 2, 3, 4, 5, 10, 15, 20, 25, 30] {
        let remaining = minute * 60_000 - elapsed
        if remaining > 0 { return (remaining + 999) / 1_000 }
    }
    return 0
}
