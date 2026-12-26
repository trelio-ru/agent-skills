# Этот модуль не импортирует провайдера. Он используется и в исходном CLI,
# и при сборке подписанного пакета. Установленный пакет не читает дерево Git.
def prepare_diagnostics(entrypoint, module, config=None, *, probe=False):
    import argparse
    import json
    import os
    import re
    import sys
    from pathlib import Path

    installed = config is not None
    if config is None:
        root = Path(entrypoint).resolve().parents[1]
        release = json.loads((root / "release.json").read_text(encoding="utf-8"))
        table = json.loads((root.parent / "tools" / "diagnostic-codes.json").read_text(encoding="utf-8"))
        config = {"skill": release["runtime"]["version"], "codes": table[root.name]}
    host = "" if probe else os.environ.get("TRELIO_HOST_RUNTIME_VERSION", "")
    versions = {"skill": config["skill"], "host": host if re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", host) else None,
                "platform": sys.platform if not probe and sys.platform in ("win32", "darwin", "linux") else "unknown"}
    contract = "trelio.skill-diagnostic/v1"

    # В monitor/read-reference верхний код может обозначать только
    # операцию. Уточнять его разрешено по закрытой категории SDK и при
    # наличии целевого кода в словаре именно этого адаптера.
    telegram_categories = {
        "session_revoked": "TELEGRAM_SESSION_REVOKED",
        "rate_limit": "TELEGRAM_RATE_LIMITED", "slowmode": "TELEGRAM_RATE_LIMITED",
        "chat_unavailable": "TELEGRAM_ACCESS_DENIED",
        "admin_required": "TELEGRAM_PERMISSION_REQUIRED", "write_forbidden": "TELEGRAM_PERMISSION_REQUIRED",
        "text_forbidden": "TELEGRAM_PERMISSION_REQUIRED", "media_forbidden": "TELEGRAM_PERMISSION_REQUIRED",
    }

    def failure(frame, cause=None):
        # Протокольный код берём только из закрытого списка. Строки
        # исключений, argv, адреса и содержимое сообщений не являются кодами.
        nested = frame.get("error")
        nested = nested if isinstance(nested, dict) else {}
        details = frame.get("details") or nested.get("details") or {}
        observed = details.get("diagnostic") or {}
        raw = frame.get("code") or nested.get("code")
        token = raw.upper() if isinstance(raw, str) and re.fullmatch(r"[a-z0-9_]+|[A-Z0-9_]+", raw) else ""
        code = token if token in config["codes"] else None
        status = details.get("httpStatus", getattr(cause, "status", None))
        evidence = {"httpStatus": status} if type(status) is int and 400 <= status <= 599 else {}
        reason = observed.get("category")
        if not code and frame.get("reason") == "invalid_input":
            code = "SKILL_ARGUMENTS_INVALID"
        elif not code and frame.get("reason") == "invalid_host_context":
            code = "SKILL_HOST_CONTEXT_INVALID"
        elif not code and reason == "session_expired":
            code = "SKILL_SESSION_EXPIRED"
        elif not code and reason == "authorization_required":
            code = "SKILL_AUTHENTICATION_REQUIRED"
        elif not code and reason == "local_session_busy" and observed.get("stage") == "session_lock" and (
                "TELEGRAM_LOCAL_SESSION_BUSY" in config["codes"]):
            code = "TELEGRAM_LOCAL_SESSION_BUSY"
        elif not code and isinstance(reason, str) and telegram_categories.get(reason) in config["codes"]:
            code = telegram_categories[reason]
        elif not code and evidence:
            code = ("SKILL_HTTP_401" if status == 401 else "SKILL_HTTP_403" if status == 403
                    else "SKILL_HTTP_5XX" if status >= 500 else "SKILL_HTTP_4XX")
        elif not code and frame.get("reason") == "invalid_response":
            code = "SKILL_RESULT_MALFORMED"
        elif not code and frame.get("reason") == "process_start_failed":
            code = "SKILL_PROCESS_START_FAILED"
        elif not code and (isinstance(cause, TimeoutError) or reason == "timeout"):
            code = "SKILL_REQUEST_TIMEOUT"
            evidence["timedOut"] = True
        elif not code and (isinstance(cause, ConnectionResetError) or reason == "connection_reset"):
            code = "SKILL_MUTATION_REPLY_LOST" if frame.get("writeAttempted") is True else "SKILL_CONNECTION_RESET"
        elif not code and (isinstance(cause, ConnectionRefusedError) or reason == "connection_refused"):
            code = "SKILL_CONNECTION_REFUSED"
        elif not code:
            for kind, label in ((ModuleNotFoundError, "SKILL_DEPENDENCY_MISSING"),
                                (PermissionError, "SKILL_ACCESS_DENIED"), (FileNotFoundError, "SKILL_FILE_NOT_FOUND")):
                if isinstance(cause, kind):
                    code = label
                    break
        if not code:
            return frame
        invalid = code in ("SKILL_ARGUMENTS_INVALID", "SKILL_HOST_CONTEXT_INVALID") or frame.get("reason") == "invalid_input"
        startup = code in ("SKILL_PROCESS_START_FAILED", "SKILL_DEPENDENCY_MISSING")
        authentication = code in ("SKILL_AUTHENTICATION_REQUIRED", "SKILL_SESSION_EXPIRED", "TELEGRAM_SESSION_REVOKED")
        access = authentication or code in ("SKILL_ACCESS_DENIED", "TELEGRAM_ACCESS_DENIED", "TELEGRAM_PERMISSION_REQUIRED")
        response = "httpStatus" in evidence or code == "SKILL_RESULT_MALFORMED"
        stage = ("preflight" if invalid or code == "TELEGRAM_LOCAL_SESSION_BUSY" else "startup" if startup
                 else "response" if response else "authentication" if authentication else "request")
        diagnostic = {
            "contract": contract, "code": code, "category": "validation" if invalid else "access" if access else "provider" if response else "runtime",
            "operationKind": "read" if invalid or startup else "write", "operation": "skill_run", "stage": stage,
            "outcome": "not_dispatched" if stage in ("preflight", "startup") else "unknown",
            "checks": [{"check": "SKILL_EXECUTION", "result": "failed", "code": code}],
            "evidence": evidence, "versions": versions,
            "recovery": {"action": "none" if invalid else "report" if startup else "read_status",
                         "retry": "forbidden", "diagnosticComplete": True},
        }
        # Сохраняем старый регистр только для того же точного кода.
        public_code = frame["code"] if frame.get("code") == code.lower() else code
        return {**frame, "ok": False, "code": public_code, "diagnostic": diagnostic}

    class SkillArgumentParser(argparse.ArgumentParser):
        @staticmethod
        def reject_argument(code=None):
            # Не разбираем текст ArgumentError. Проверка типа может передать
            # свой закрытый код явно, до чтения аккаунта или сети.
            frame = {"reason": "invalid_input"}
            if code in config["codes"]:
                frame["code"] = code
            print(json.dumps(failure(frame)), file=sys.stderr)
            raise SystemExit(2)

        def error(self, message):
            # Штатный argparse печатает неизвестный аргумент вместе со справкой
            # до входа в обработчик. Возвращаем один JSON и прежний статус 2.
            self.reject_argument()

    if probe or (module == "__main__" and sys.argv[1:] == ["diagnose"]):
        # Диагностические сценарии подаются напрямую в рабочий сериализатор
        # до импорта бизнес-модулей, доступа к профилю и разбора секретов.
        samples = {
            "missing_dependency": ({}, ModuleNotFoundError()),
            "access_denied": ({}, PermissionError()),
            "expired_session": ({"details": {"diagnostic": {"category": "session_expired"}}},),
            "provider_5xx": ({"details": {"httpStatus": 503}},),
            "timeout": ({}, TimeoutError()),
            "malformed_result": ({"reason": "invalid_response"},),
            "process_failure": ({"reason": "process_start_failed"},),
            "ambiguous_mutation": ({"writeAttempted": True}, ConnectionResetError()),
        }
        tests = {name: failure(*args)["diagnostic"] for name, args in samples.items()}
        proof = {"contract": contract, "mode": "diagnose", "readOnly": True,
                 "bounded": True, "redaction": True, "tests": tests}
        if probe:
            print(json.dumps(proof, separators=(",", ":")))
            raise SystemExit(0)
        if installed:
            # Версии хоста и ОС появляются только в настоящем запуске.
            # Сравниваем повторно полученную матрицу с подписанными байтами.
            for test in tests.values():
                test["versions"] = {"skill": config["skill"], "host": None, "platform": "unknown"}
            try:
                expected = Path(entrypoint).resolve().parent / config["evidencePath"]
                verified = json.loads(expected.read_text(encoding="utf-8")) == proof
            except (ValueError, OSError):
                verified = False
            if not verified:
                print(json.dumps(failure({"reason": "invalid_response"})))
                raise SystemExit(2)
        print(json.dumps({"ok": True, "contract": contract, "operation": "diagnose", "versions": versions,
                          "checks": [{"check": "DIAGNOSTIC_SERIALIZER", "result": "passed"},
                                     {"check": "PROVIDER", "result": "not_checked"}]}))
        raise SystemExit(0)
    return failure, SkillArgumentParser
