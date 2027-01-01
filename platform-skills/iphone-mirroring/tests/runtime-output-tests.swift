import Foundation

@main
enum RuntimeOutputTests {
    static func main() throws {
        // Новые режимы включаются только реальными флагами. Строка пользователя
        // и значение другого параметра не могут поменять поведение команды.
        let legacy = RuntimeOutputOptions(arguments: ["status"])
        assert(!legacy.compact && !legacy.observe && !legacy.includeOCR)
        let quoted = RuntimeOutputOptions(arguments: ["type-text", "--text", "--observe", "--compact"])
        assert(quoted.compact && !quoted.observe)
        let sessionValue = RuntimeOutputOptions(arguments: ["click", "--session", "--observe", "--x", "0.5"])
        assert(!sessionValue.observe)
        let durationValue = RuntimeOutputOptions(arguments: ["long-press", "--duration-ms", "--observe", "--compact"])
        assert(durationValue.compact && !durationValue.observe)
        let enabled = RuntimeOutputOptions(arguments: ["scroll", "--direction", "down", "--compact", "--observe", "--ocr"])
        assert(enabled.compact && enabled.observe && enabled.includeOCR)

        let action: [String: Any] = [
            "action": "scroll", "ok": true, "events_posted": true,
            "verification_required": true, "restored_front_app": true,
            "handoff_started": true, "input_wait_seconds": 10.37356,
            "previous_pid": 42, "window": ["id": 9, "pid": 55],
        ]
        let original: [String: Any] = [
            "action_result": action,
            "status": ["app_running": true, "screen_state": "connected_or_unknown",
                       "frontmost": false, "ax_text": [], "recognized_text": ["Тестовый экран"],
                       "working_window": ["id": 9], "welcome_windows": [["id": 8]]],
        ]
        let compact = compactRuntimeOutput(original)
        let result = compact["action_result"] as! [String: Any]
        assert(result["events_posted"] as? Bool == true)
        assert(result["verification_required"] as? Bool == true)
        assert(result["restored_front_app"] as? Bool == true)
        assert(result["input_wait_seconds"] as? Double == 10.4)
        assert(result["window"] == nil && result["previous_pid"] == nil)
        let status = compact["status"] as! [String: Any]
        assert(status["frontmost"] as? Bool == false)
        assert(status["screen_state"] as? String == "connected_or_unknown")
        assert(status["recognized_text"] == nil && status["welcome_windows"] == nil)
        let withOCR = compactRuntimeOutput(original, includeOCR: true)["status"] as! [String: Any]
        assert(withOCR["recognized_text"] as? [String] == ["Тестовый экран"])
        let held = compactRuntimeOutput(["action_result": ["action": "long-press", "duration_ms": 800,
            "events_posted": true, "verification_required": true]])["action_result"] as! [String: Any]
        assert(held["action"] as? String == "long-press" && held["duration_ms"] as? Int == 800)
        assert(held["events_posted"] as? Bool == true && held["verification_required"] as? Bool == true)

        let connection = compactRuntimeOutput([
            "action": "session_start", "sessionID": "exact-lease",
            "mirrorLaunchedBySupervisor": true, "connection_candidate": false,
            "connection_outcome": "timed_out", "connection_wait_seconds": 30.1,
            "connection_error": ["error_code": "connection_timeout"],
            "observation": ["output": "/tmp/final.png", "connection_controls_ready": false, "screen_state": "connecting"],
        ])
        assert(connection["sessionID"] as? String == "exact-lease")
        assert(connection["connection_candidate"] as? Bool == false)
        assert(connection["connection_outcome"] as? String == "timed_out")
        assert(connection["connection_wait_seconds"] as? Double == 30.1)
        assert((connection["connection_error"] as? [String: Any])?["error_code"] as? String == "connection_timeout")
        let lastFrame = connection["observation"] as! [String: Any]
        assert(lastFrame["output"] as? String == "/tmp/final.png")
        assert(lastFrame["connection_controls_ready"] as? Bool == false)
        let busy = compactRuntimeOutput([
            "action": "check-available", "next_check_seconds": 0,
            "observation": ["screen_state": "iphone_in_use", "captured_at": 1_800_000_000_000],
        ])
        assert(busy["next_check_seconds"] as? Int == 0)
        assert((busy["observation"] as? [String: Any])?["captured_at"] as? Int == 1_800_000_000_000)
        assert(connection["next_check_seconds"] == nil)

        // Compact не фабрикует отрицание отправки, когда старый/аварийный
        // исполнитель не оставил такого доказательства.
        let unknown = compactRuntimeOutput(["action": "scroll"])
        assert(unknown["events_posted"] == nil && unknown["verification_required"] == nil)
        let partial: [String: Any] = [
            "error_code": "input_user_active", "error": "Операция прервана",
            "events_posted": true, "verification_required": true, "restored_front_app": false,
            "new_diagnostic_field": ["phase": "return_focus"],
        ]
        assert(NSDictionary(dictionary: compactRuntimeOutput(partial)).isEqual(to: partial))
        let nested = compactRuntimeOutput(["action_result": partial])["action_result"] as! [String: Any]
        assert(NSDictionary(dictionary: nested).isEqual(to: partial))

        var captures = 0
        let observed = addingRuntimeObservation(to: ["action_result": action]) {
            captures += 1
            return ["output": "/tmp/example.png", "screen_state": "connected_or_unknown"]
        }
        assert(captures == 1 && observed["observation"] != nil)
        let failedCapture = addingRuntimeObservation(to: partial) {
            captures += 1
            throw NSError(domain: "test", code: 1, userInfo: [NSLocalizedDescriptionKey: "Capture failed"])
        }
        assert(captures == 2)
        assert(failedCapture["events_posted"] as? Bool == true)
        assert(failedCapture["restored_front_app"] as? Bool == false)
        assert(failedCapture["verification_required"] as? Bool == true)
        assert(failedCapture["observation"] == nil)
        assert((failedCapture["observation_error"] as? [String: Any])?["verification_required"] as? Bool == true)

        // Подсказка доходит до чата даже без снимка. Не заменяем ею исход
        // уже отправленного действия и не придумываем ID или успешный кадр.
        let lostWindow = addingRuntimeObservation(to: partial) { throw MirrorSetup.welcome }
        for response: [String: Any] in [
            ["screen_state": "welcome_only", "app_running": true],
            ["screen_state": "pairing_required", "connection_outcome": "blocked", "sessionID": "lease"],
            ["status": ["screen_state": "welcome_only"]],
            ["observation": ["screen_state": "pairing_required"]],
            lostWindow,
        ] {
            let advised = withMirrorSetupAdvice(response)
            for output in [advised, compactRuntimeOutput(advised)] {
                let message = output["user_message"] as! String
                assert(message.contains("Видеоповтор iPhone") && message.contains("на Mac"))
                assert(message.contains("на самом телефоне") && message.contains("заблокируйте"))
                assert(output["sessionID"] as? String == response["sessionID"] as? String)
                assert(output["events_posted"] as? Bool == response["events_posted"] as? Bool)
                assert(output["verification_required"] as? Bool == response["verification_required"] as? Bool)
                assert(output["output"] == nil)
            }
        }
        for state in ["working_window_not_found", "app_not_running", "iphone_in_use", "physical_unlock_required"] {
            assert(withMirrorSetupAdvice(["screen_state": state])["user_message"] == nil)
        }

        var unusedDirectory: URL?
        let noFrame = try withPrivateRuntimeObservation(allowMissingOutput: true) { output in
            unusedDirectory = output.deletingLastPathComponent()
            return ["connection_outcome": "timed_out"]
        }
        assert(noFrame["output"] == nil)
        assert(!FileManager.default.fileExists(atPath: unusedDirectory!.path))

        for command in ["type-text", "screenshot", "scroll"] {
            let screenshot = runtimeScreenshotPayload(
                command: command, output: "/tmp/example.png", capturedAt: 123,
                screenState: "connected_or_unknown", window: ["id": 9], recognizedText: ["PRIVATE TEST TEXT"]
            )
            for projected in [screenshot, compactRuntimeOutput(screenshot, includeOCR: true)] {
                assert(projected["output"] as? String == "/tmp/example.png")
                assert((projected["recognized_text"] != nil) == (command != "type-text"))
                if command == "type-text" {
                    let encoded = String(data: try JSONSerialization.data(withJSONObject: projected), encoding: .utf8)!
                    assert(!encoded.contains("PRIVATE TEST TEXT"))
                }
            }
        }

        let lease = compactRuntimeOutput([
            "action": "session_start", "sessionID": "lease", "mirrorWasRunning": false,
            "mirrorLaunchedBySupervisor": true, "idleTimeout": 1800, "hardTimeout": 7200,
            "idle_remaining": 1798.938, "hard_remaining": 7198.938, "virtualDisplayID": 14,
        ])
        assert(lease["mirrorWasRunning"] as? Bool == false)
        assert(lease["mirrorLaunchedBySupervisor"] as? Bool == true)
        assert(lease["idleTimeout"] as? Int == 1800 && lease["hardTimeout"] as? Int == 7200)
        assert(lease["idle_remaining"] as? Double == 1798)
        let stopped = compactRuntimeOutput(["active": false, "exitReason": "explicit_stop", "process_alive": false])
        assert(stopped["active"] as? Bool == false && stopped["exitReason"] as? String == "explicit_stop")

        // Проверяем реальные права/уникальность файлов, но capture подменён
        // безопасной записью: тест не читает экран и не запускает Видеоповтор.
        var directories: [URL] = []
        defer { for directory in directories { try? FileManager.default.removeItem(at: directory) } }
        for _ in 0..<2 {
            let artifact = try withPrivateRuntimeObservation { output in
                directories.append(output.deletingLastPathComponent())
                try Data([1, 2, 3]).write(to: output)
                return ["output": output.path]
            }
            let path = artifact["output"] as! String
            let file = try FileManager.default.attributesOfItem(atPath: path)
            let directory = try FileManager.default.attributesOfItem(atPath: directories.last!.path)
            assert((file[.posixPermissions] as! NSNumber).intValue == 0o600)
            assert((directory[.posixPermissions] as! NSNumber).intValue == 0o700)
        }
        assert(directories[0] != directories[1])
        var failedDirectory: URL?
        do {
            _ = try withPrivateRuntimeObservation { output in
                failedDirectory = output.deletingLastPathComponent()
                try Data([4]).write(to: output)
                throw NSError(domain: "test", code: 2)
            }
            assertionFailure("Capture failure must escape after removing its private artifact")
        } catch {
            assert(failedDirectory != nil && !FileManager.default.fileExists(atPath: failedDirectory!.path))
        }
        print("Runtime output regressions passed")
    }
}
