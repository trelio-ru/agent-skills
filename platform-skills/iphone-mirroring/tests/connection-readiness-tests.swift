import Foundation

private enum TestFailure: Error { case cancelled, capture }

@main
enum ConnectionReadinessTests {
    static func main() throws {
        func frame(_ state: String = "connected_or_unknown", ready: Bool? = true, id: String = "42:7") -> MirrorConnectionSample {
            MirrorConnectionSample(screenState: state, controlsReady: ready, windowIdentity: id, observation: ["output": id])
        }
        // Однотонный тёмный экран реального приложения допустим. Его отличает
        // AX ready, а не яркость или обязательное наличие OCR/часов iPhone.
        assert(frame(ready: true).effectiveState == "connected_or_unknown")
        assert(frame(ready: false).effectiveState == "connecting")
        assert(frame(ready: nil).effectiveState == "readiness_unavailable")
        assert(frame("iphone_in_use", ready: true).effectiveState == "iphone_in_use")

        // На Mac, пока человек пользуется телефоном, встречаются и состояние
        // автоподключения, и завершение сеанса. Общие заголовки без причины
        // не должны превращать любой обрыв связи в получасовую паузу.
        for lines in [
            ["iPhone используется"], ["iPhone in Use"], ["iPhone is in use"],
            ["Подключение прервано", "Видеоповтор iPhone завершен, так как iPhone сейчас используется."],
            ["Connection Interrupted", "iPhone Mirroring ended due to iPhone use."],
            ["Время истекло", "iPhone использовался во\u{00A0}время подключения."],
            ["Timed Out", "iPhone Mirroring timed out due to iPhone use while connecting."],
            ["Видеоповтор iPhone начнется, когда iPhone перестанет использоваться."],
            ["iPhone Mirroring will connect when iPhone is no longer in use."],
        ] { assert(classifyScreen(lines) == "iphone_in_use") }
        assert(classifyScreen(["Connection Interrupted"]) == "interrupted")
        assert(classifyScreen(["Время истекло"]) == "timed_out")
        assert(classifyScreen(["На iPhone используется камера"]) != "iphone_in_use")
        assert(classifyScreen(["iPhone Microphone in Use"]) != "iphone_in_use")
        assert(classifyScreen(["iPhone in Use", "Passcode Required"]) == "physical_unlock_required")
        assert(classifyScreen(["Unlock iPhone"]) == "physical_unlock_required")

        // Первый отказ ещё виден в рабочем окне. Такое же сообщение внутри
        // уже открытого приложения iPhone не должно останавливать работу.
        for lines in [
            ["iPhone не\u{00A0}включен", "Включить iPhone"],
            ["iPhone Not Enabled"], ["Enable iPhone"], ["Включить iPhone"],
        ] {
            assert(classifyScreen(lines, controlsReady: false) == "pairing_required")
            assert(classifyScreen(lines, controlsReady: true) == "connected_or_unknown")
        }
        assert(classifyScreen(["Turn on Mac Bluetooth to connect."]) == "connected_or_unknown")
        assert(classifyScreen(["Включить микрофон iPhone"]) == "connected_or_unknown")
        assert(classifyScreen(["Unable to Connect to iPhone"]) == "error")
        // При повторном старте supervisor видит заголовок до закрытия
        // приложения. Одновременно открытое рабочее окно важнее приветствия.
        for title in ["Добро пожаловать в\u{00a0}Видеоповтор iPhone!", "Welcome to iPhone Mirroring"] {
            assert(MirrorSetup.windowState(titles: [title]) == .welcome)
            assert(MirrorSetup.windowState(titles: [title, "Видеоповтор iPhone"]) == nil)
            assert(MirrorSetup.windowState(titles: ["iPhone Mirroring", title]) == nil)
            assert(classifyScreen([title], controlsReady: false) == "welcome_only")
        }
        assert(MirrorSetup.windowState(titles: []) == nil)
        assert(MirrorSetup.windowState(titles: ["", "Settings"]) == nil)

        func blocked(_ state: String, ready: Bool = false) -> MirrorConnectionWaitResult {
            MirrorConnectionWaitResult(outcome: "blocked", elapsed: 3, sample: frame(state, ready: ready))
        }
        let busy = blocked("iphone_in_use")
        let connected = MirrorConnectionWaitResult(outcome: "candidate", elapsed: 4, sample: frame())
        let since = 1_800_000_000_000
        func delay(_ result: MirrorConnectionWaitResult, after ms: Int) -> Int? {
            nextInUseCheckSeconds(for: result, since: since, now: since + ms)
        }
        // Виртуальный таймер учитывает по семь секунд на проверку и повторное
        // наблюдение. Последний запрос всё равно стартует в исходные 30 минут.
        var elapsed = 0
        var checks: [Int] = []
        while let seconds = delay(busy, after: elapsed), seconds > 0 {
            elapsed += seconds * 1_000
            checks.append(elapsed)
            elapsed += 7_000
        }
        assert(checks == [1, 2, 3, 4, 5, 10, 15, 20, 25, 30].map { $0 * 60_000 })
        assert(delay(busy, after: 299_990) == 1)
        assert(delay(busy, after: 620_000) == 280)
        assert(delay(busy, after: 1_800_000) == 0)
        assert(delay(busy, after: elapsed) == 0)
        assert(delay(connected, after: 1_800_000) == nil)
        assert(delay(blocked("physical_unlock_required"), after: 30_000) == nil)

        // Повтор разрешён только для подтверждённой занятости. Даже если
        // на втором кадре та же кнопка, дважды за одну проверку её не нажать.
        for final in [connected, busy, blocked("physical_unlock_required"), blocked("pairing_required")] {
            var reads = 0, presses = 0
            let result = try checkMirrorAvailability(observe: {
                reads += 1
                return reads == 1 ? busy : final
            }, reconnect: { _ in presses += 1; return true })
            assert(reads == 2 && presses == 1)
            assert(result.sample?.screenState == final.sample?.screenState)
        }
        for current in [connected, blocked("physical_unlock_required"), blocked("interrupted"),
                        blocked("welcome_only"), blocked("pairing_required"),
                        blocked("iphone_in_use", ready: true),
                        MirrorConnectionWaitResult(outcome: "timed_out", elapsed: 30, sample: busy.sample)] {
            let result = try checkMirrorAvailability(observe: { current }, reconnect: { _ in
                assertionFailure("Unexpected reconnect")
                return true
            })
            assert(result.outcome == current.outcome)
            assert(delay(result, after: 60_000) == nil || current.sample?.screenState == "iphone_in_use")
        }
        var passiveReads = 0
        let passive = try checkMirrorAvailability(observe: { passiveReads += 1; return busy },
                                                  reconnect: { _ in false })
        assert(passiveReads == 1 && delay(passive, after: 60_000) == 60)
        var attempts = 0
        do {
            _ = try checkMirrorAvailability(observe: {
                if attempts > 0 { throw TestFailure.capture }
                return busy
            }, reconnect: { _ in attempts += 1; return true })
            assertionFailure("Failed read-back became a retry")
        } catch TestFailure.capture { assert(attempts == 1) }

        var clock = 0.0
        var samples = 0
        var sampleTimes: [Double] = []
        let result = try waitForMirrorConnection(
            now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                samples += 1; sampleTimes.append(clock)
                // Реальная последовательность retry: gray → connecting →
                // wallpaper без текста → рабочий экран. Текстовая эвристика
                // раньше завершалась уже на первых двух пустых кадрах.
                switch samples {
                case 1, 2: return frame(ready: false)
                case 3: return frame("connecting", ready: false)
                case 4: return frame(ready: false)
                default: return frame()
                }
            }
        )
        assert(result.outcome == "candidate" && samples == 6)
        assert(sampleTimes.first! >= 3 && result.elapsed >= 8)
        assert(result.sample?.observation["output"] as? String == "42:7")
        assert(result.json["connection_candidate"] as? Bool == true)
        assert(result.json["verification_required"] as? Bool == true)

        // Уже готовое окно всё равно проходит начальную паузу и два разных
        // захвата. Переход на другое окно сбрасывает первый кандидат.
        clock = 0; samples = 0
        let changed = try waitForMirrorConnection(
            now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                samples += 1
                return frame(id: samples == 1 ? "old-window" : "new-window")
            }
        )
        assert(changed.outcome == "candidate" && samples == 3 && changed.elapsed >= 5)

        // Disabled между двумя ready не сохраняет прежний кандидат.
        clock = 0; samples = 0
        let flapped = try waitForMirrorConnection(
            now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                samples += 1
                return frame(ready: samples != 2)
            }
        )
        assert(flapped.outcome == "candidate" && samples == 4)

        for ready: Bool? in [false, nil] {
            clock = 0; samples = 0
            let unavailable = try waitForMirrorConnection(
                timeout: 6, now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                    samples += 1; return frame(ready: ready)
                }
            )
            assert(unavailable.outcome == "timed_out" && samples == 3)
            assert(unavailable.elapsed == 6)
            assert(unavailable.json["connection_candidate"] as? Bool == false)
        }

        for state in ["iphone_in_use", "physical_unlock_required", "interrupted", "iphone_not_found", "timed_out", "error", "app_not_running", "welcome_only", "pairing_required"] {
            clock = 0; samples = 0
            let blocked = try waitForMirrorConnection(
                now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                    samples += 1; return frame(state, ready: false)
                }
            )
            assert(blocked.outcome == "blocked" && samples == 1)
            assert(blocked.sample?.effectiveState == state)
        }

        clock = 0; samples = 0
        let short = try waitForMirrorConnection(
            timeout: 1, now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                samples += 1; return frame()
            }
        )
        assert(short.outcome == "timed_out" && samples == 0 && short.sample == nil)

        // Долгий захват не продлевает бюджет и не выдаёт late success.
        clock = 0; samples = 0
        let slow = try waitForMirrorConnection(
            timeout: 5, now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                samples += 1; clock += 3; return frame()
            }
        )
        assert(slow.outcome == "timed_out" && samples == 1)

        clock = 0; samples = 0
        do {
            _ = try waitForMirrorConnection(
                now: { clock }, sleep: { clock += $0 }, check: {
                    if clock >= 1 { throw TestFailure.cancelled }
                }, sample: { samples += 1; return frame() }
            )
            assertionFailure("Cancelled caller was allowed to capture")
        } catch TestFailure.cancelled { assert(samples == 0) }

        clock = 0; samples = 0
        do {
            _ = try waitForMirrorConnection(
                now: { clock }, sleep: { clock += $0 }, check: {}, sample: {
                    samples += 1; throw TestFailure.capture
                }
            )
            assertionFailure("Capture error became connection success")
        } catch TestFailure.capture { assert(samples == 1) }
        print("Connection readiness regressions passed")
    }
}
