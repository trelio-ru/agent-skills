#!/usr/bin/env python3
"""Private local Telegram MTProto runtime for the Trelio skill catalog.

The installation-wide Telegram app credential is part of the immutable signed
runtime package. It is distributable application identity, while the personal
MTProto session, login factors and read-only restriction stay local in the stable
skill/company/member/connection namespace.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import copy
import getpass
import hashlib
import hmac
import http.server
import io
import json
import importlib.util
import math
import os
import re
import secrets
import sqlite3
import stat
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.parse
import venv
import webbrowser
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


SKILL_ID = "telegram-mtproto"
APP_CREDENTIAL_FILE = Path(__file__).resolve().with_name("telegram-app-credentials.json")
MAX_APP_CREDENTIAL_FILE_BYTES = 4_096
HOST_COMPANY_ID_ENV = "TRELIO_SKILL_COMPANY_ID"
HOST_MEMBER_ID_ENV = "TRELIO_SKILL_MEMBER_ID"
HOST_CONNECTION_ID_ENV = "TRELIO_SKILL_CONNECTION_ID"
HOST_CONNECTION_CONFIG_ENV = "TRELIO_SKILL_CONNECTION_CONFIG_JSON"
LEGACY_API_HASH_FILE_NAME = "api_hash"
# Python dependency-cache schema, not the immutable skill/runtime release
# identity from release.json. Compatible provider releases reuse this SDK venv
# without migrating or reauthorizing the independent personal session.
RUNTIME_VERSION = "1"
POLICY_MODES = ("confirm", "read-only")
RUNTIME_PYTHON_LOCK = Path(__file__).resolve().with_name("runtime-requirements.txt")
MIN_TELETHON_WORKFLOW_VERSION = (1, 45)
RUNTIME_PYPI = "https://pypi.org/simple/"
RUNTIME_PYPI_MIRROR = "https://trelio.ru/media/dependency-artifacts/pypi/telegram-v1/simple/"
MAX_MESSAGE_CHARS = 4096
# Telethon's client default is Markdown today, but relying on that implicit
# default makes formatted output changeable by a dependency update or caller
# configuration. Keep the provider contract explicit for both new messages
# and edits. In particular, Telegram HTML such as ``<a href=...>`` is literal
# text in this mode; a rendered link is written as ``[label](https://...)``.
TELEGRAM_TEXT_PARSE_MODE = "md"
TELEGRAM_TEXT_PARSE_MODE_NAME = "telegram-markdown"
# Telegram captions have a lower provider limit than ordinary text messages.
# The edit command validates that distinction after loading the exact target.
MAX_CAPTION_CHARS = 1024
# Telegram already bounds ordinary messages, but keeping explicit output caps
# makes the JSON contract safe even when a future MTProto object or test double
# contains unexpectedly large values.
MAX_READ_TEXT_CHARS = 16_384
HISTORY_PAGE_ROWS = 20
HISTORY_PAGE_BYTES = 48 * 1024
MAX_REPLY_TEXT_CHARS = 4_096
MAX_ENTITY_TITLE_CHARS = 256
MAX_ENTITY_USERNAME_CHARS = 64
MAX_CHAT_REFERENCE_CHARS = 256
MAX_FILE_NAME_CHARS = 512
CHANNEL_TOOLS_MODULE = None
COMMUNITY_TOOLS_MODULE = None
AUTHORING_TOOLS_MODULE = None
INTERACTION_TOOLS_MODULE = None
# Reaction metadata travels with every normalized message, including period
# exports. Bound it here rather than adding unbounded per-message RPC lookups.
MAX_REACTION_TYPES = 64
MAX_RECENT_REACTIONS = 32
MAX_REACTION_EMOJI_CHARS = 64
MAX_MEMBER_QUERY_CHARS = 128
MAX_SEARCH_QUERY_CHARS = 256
# Context expansion intentionally has a tighter result ceiling than snippet-only
# search. Ten matches with ten messages on either side already produce up to 210
# normalized messages, which is enough to reconstruct several discussions while
# keeping provider calls and JSON output predictably bounded.
MAX_SEARCH_CONTEXT_RADIUS = 10
MAX_SEARCH_CONTEXT_RESULTS = 10
MAX_SEARCH_CHATS = 20
MAX_SEARCH_PAGES = 10
DEFAULT_SEARCH_PAGES = 3
DEFAULT_SEARCH_PAGE_SIZE = 100
MAX_SELECTED_SEARCH_CURSOR_CHARS = 8_192
MAX_SELECTED_SEARCH_SCAN = 10_000
MAX_FOLDER_DIALOGS = 1_000
MAX_DIALOG_FILTERS = 100
# Telegram turns a schedule date less than ten seconds in the future into an
# immediate send. Requiring a full minute at the last pre-mutation check leaves
# room for peer resolution and ordinary network latency without silently
# changing the user's requested future delivery into a live message.
MIN_SCHEDULE_LEAD_SECONDS = 60
MAX_SCHEDULE_AT_CHARS = 64
DEFAULT_SCHEDULED_LIMIT = 20
MAX_SCHEDULED_LIMIT = 100
MESSAGE_WORKFLOW_VERSION = "2.5.2"
# Overview cursors contain metadata/offsets only. Authenticate them locally so a
# modified token cannot add peers, skip an unfinished chat or forge completeness.
# The key stays in the existing owner-only connection namespace, never in JSON.
OVERVIEW_CURSOR_TTL = 12 * 60 * 60
MAX_OVERVIEW_CURSOR_CHARS = 65_536
ARCHIVE_SCOPES = ("all", "active", "archived")
MAX_FILTERED_SEARCH_SCAN = 1_000
MAX_FILTERED_SEARCH_PAGES = 10
MAX_TRANSCRIPT_CHARS = 65_536
MESSAGE_APPROVAL_TTL_SECONDS = 300
SEARCH_MEDIA_FILTERS = {
    "any": "InputMessagesFilterEmpty",
    "photo": "InputMessagesFilterPhotos",
    "video": "InputMessagesFilterVideo",
    "document": "InputMessagesFilterDocument",
    "voice": "InputMessagesFilterVoice",
    "round-video": "InputMessagesFilterRoundVideo",
    "audio": "InputMessagesFilterMusic",
    "url": "InputMessagesFilterUrl",
}
RFC3339_SCHEDULE_PATTERN = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})"
)
# Global Telegram search uses a provider cursor made from offset rate, peer and
# message id. The public token carries only bounded numeric offsets plus a query
# digest; the peer access hash is resolved again from Telethon's private session
# cache and never leaves the runtime.
GLOBAL_SEARCH_BATCH_LIMIT = 100
MAX_GLOBAL_SEARCH_CURSOR_RESULTS = 10_000
MAX_GLOBAL_SEARCH_CURSOR_CHARS = 1_024
DEFAULT_MEMBER_LIMIT = 100
MAX_MEMBER_LIMIT = 200
MAX_LINK_ENTITIES = 32
MAX_LINK_TEXT_CHARS = 512
MAX_LINK_URL_CHARS = 2_048
MAX_REPLY_RESOLUTION_CONCURRENCY = 8
# Telegram explicitly requires client-side throttling for contacts.resolvePhone.
# Persisting the timestamp below the exact connection identity keeps separate
# runtime processes from accidentally exceeding the provider's one-call-per-
# three-seconds contract without storing the searched phone number itself.
RESOLVE_PHONE_MIN_INTERVAL_SECONDS = 3.0
RESOLVE_PHONE_RATE_STATE_VERSION = 1
MAX_RESOLVE_PHONE_RATE_STATE_BYTES = 256
MIN_INTERNATIONAL_PHONE_DIGITS = 5
MAX_INTERNATIONAL_PHONE_DIGITS = 15
# Period exports can cover many dialogs, so they need an aggregate ceiling in
# addition to the per-dialog history limits. The reserved metadata allowance
# keeps the final JSON wrapper, chat summaries and truncation warnings inside
# the advertised byte budget without retaining an unbounded message array.
DEFAULT_EXPORT_TIMEZONE = "Europe/Moscow"
DEFAULT_EXPORT_DIALOG_LIMIT = 500
DEFAULT_EXPORT_PER_CHAT_LIMIT = 2_000
DEFAULT_EXPORT_SCAN_LIMIT = 10_000
DEFAULT_EXPORT_TOTAL_MESSAGE_LIMIT = 10_000
DEFAULT_EXPORT_MAX_OUTPUT_BYTES = 8 * 1_024 * 1_024
MAX_EXPORT_OUTPUT_BYTES = 16 * 1_024 * 1_024
EXPORT_METADATA_RESERVE_BYTES = 1 * 1_024 * 1_024
DEFAULT_QR_LOGIN_TIMEOUT_SECONDS = 300
DEFAULT_QR_REFRESH_SECONDS = 25
MAX_PROMPT_BODY_BYTES = 4_096
MAX_PASSWORD_HINT_CHARS = 256
# A rejected factor may be corrected by the human in the SAME login attempt.
# Neither a new page nor another prompt renews the original authentication lease.
LOGIN_ERROR_SPECS = {
    "PasswordHashInvalidError": ("TELEGRAM_PASSWORD_INVALID", "password_invalid", "Неверный пароль двухэтапной аутентификации. Введите пароль ещё раз.", "enter_password_again"),
    "PhoneCodeInvalidError": ("TELEGRAM_CODE_INVALID", "code_invalid", "Неверный код входа Telegram. Проверьте код и введите его ещё раз.", "enter_code_again"),
    "PhoneCodeEmptyError": ("TELEGRAM_CODE_INVALID", "code_invalid", "Код входа Telegram не заполнен. Введите код ещё раз.", "enter_code_again"),
    "PhoneCodeExpiredError": ("TELEGRAM_CODE_EXPIRED", "code_expired", "Срок действия кода Telegram истёк. Начните вход заново, чтобы получить новый код.", "restart_login_explicitly"),
    "PhoneNumberInvalidError": ("TELEGRAM_PHONE_INVALID", "phone_invalid", "Некорректный номер телефона. Укажите номер с кодом страны.", "correct_phone_number"),
    "PhoneNumberBannedError": ("TELEGRAM_PHONE_BANNED", "phone_banned", "Telegram заблокировал этот номер телефона. Проверьте доступ в приложении Telegram.", "review_telegram_account"),
    "PhoneNumberUnoccupiedError": ("TELEGRAM_PHONE_UNREGISTERED", "phone_unregistered", "Для этого номера нет аккаунта Telegram. Создайте аккаунт в приложении Telegram.", "review_telegram_account"),
    "PhoneNumberFloodError": ("TELEGRAM_RATE_LIMITED", "rate_limit", "Telegram ограничил попытки входа. Подождите и начните вход позже.", "wait_before_explicit_login"),
    "PhonePasswordFloodError": ("TELEGRAM_RATE_LIMITED", "rate_limit", "Telegram ограничил попытки ввода пароля. Подождите и начните вход позже.", "wait_before_explicit_login"),
    "FloodWaitError": ("TELEGRAM_RATE_LIMITED", "rate_limit", "Telegram ограничил попытки входа. Подождите и начните вход позже.", "wait_before_explicit_login"),
    "AuthTokenExpiredError": ("TELEGRAM_QR_EXPIRED", "qr_expired", "Срок действия QR-кода Telegram истёк. Начните вход заново.", "restart_login_explicitly"),
    "AuthTokenInvalidError": ("TELEGRAM_QR_INVALID", "qr_invalid", "Telegram отклонил QR-код входа. Начните вход заново.", "restart_login_explicitly"),
    "AuthTokenAlreadyAcceptedError": ("TELEGRAM_QR_ALREADY_USED", "qr_already_used", "Этот QR-код Telegram уже использован. Проверьте состояние входа перед новой попыткой.", "verify_login_before_retry"),
    "ApiIdInvalidError": ("TELEGRAM_APP_INVALID", "application_invalid", "Telegram отклонил приложение навыка. Требуется исправление настройки навыка.", "contact_skill_maintainer"),
    "ApiIdPublishedFloodError": ("TELEGRAM_APP_RESTRICTED", "application_restricted", "Telegram ограничил приложение навыка. Требуется проверка со стороны разработчика.", "contact_skill_maintainer"),
    "SrpIdInvalidError": ("TELEGRAM_PASSWORD_CHECK_EXPIRED", "password_check_expired", "Проверка пароля Telegram устарела. Введите пароль ещё раз.", "enter_password_again"),
    "SrpPasswordChangedError": ("TELEGRAM_PASSWORD_CHANGED", "password_changed", "Пароль Telegram изменился во время входа. Введите актуальный пароль.", "enter_password_again"),
    "SessionRevokedError": ("TELEGRAM_SESSION_UNAVAILABLE", "session_revoked", "Сессия Telegram отозвана. Выполните вход заново.", "review_personal_connection"),
    "SessionExpiredError": ("TELEGRAM_SESSION_UNAVAILABLE", "session_expired", "Срок действия сессии Telegram истёк. Выполните вход заново.", "review_personal_connection"),
    "AuthKeyUnregisteredError": ("TELEGRAM_SESSION_UNAVAILABLE", "authorization_required", "Telegram не подтвердил авторизацию сессии. Выполните вход заново.", "review_personal_connection"),
    "UserDeactivatedError": ("TELEGRAM_ACCOUNT_DEACTIVATED", "account_deactivated", "Аккаунт Telegram деактивирован. Проверьте доступ в приложении Telegram.", "review_telegram_account"),
    "UserDeactivatedBanError": ("TELEGRAM_ACCOUNT_DEACTIVATED", "account_deactivated", "Telegram заблокировал аккаунт. Проверьте доступ в приложении Telegram.", "review_telegram_account"),
    "ServerError": ("TELEGRAM_SERVICE_UNAVAILABLE", "service_unavailable", "На стороне Telegram произошла ошибка. Попробуйте войти позже.", "check_service_before_explicit_login"),
    "RpcCallFailError": ("TELEGRAM_SERVICE_UNAVAILABLE", "service_unavailable", "На стороне Telegram произошла ошибка. Попробуйте войти позже.", "check_service_before_explicit_login"),
    "AuthRestartError": ("TELEGRAM_LOGIN_RESTART_REQUIRED", "login_restart_required", "Telegram запросил новый процесс входа. Начните вход заново.", "restart_login_explicitly"),
    "PhoneCodeHashEmptyError": ("TELEGRAM_LOGIN_RESTART_REQUIRED", "login_restart_required", "Telegram не подтвердил запрос кода. Начните вход заново.", "restart_login_explicitly"),
    "PhoneNumberAppSignupForbiddenError": ("TELEGRAM_PHONE_UNREGISTERED", "phone_unregistered", "Telegram не разрешает регистрацию номера через этот навык. Укажите существующий аккаунт или создайте его в приложении Telegram.", "review_telegram_account"),
    "PhonePasswordProtectedError": ("TELEGRAM_LOGIN_METHOD_UNAVAILABLE", "login_method_unavailable", "Для этого номера Telegram требует другой способ входа. Выберите вход по QR-коду.", "choose_qr_login"),
    "SmsCodeCreateFailedError": ("TELEGRAM_CODE_UNAVAILABLE", "code_unavailable", "Telegram не смог отправить SMS-код. Можно выбрать вход по QR-коду.", "choose_qr_login"),
    "UpdateAppToLoginError": ("TELEGRAM_APP_UPDATE_REQUIRED", "application_update_required", "Telegram требует обновления приложения навыка. Требуется обновление со стороны разработчика.", "contact_skill_maintainer"),
    "SignInFailedError": ("TELEGRAM_SERVICE_UNAVAILABLE", "service_unavailable", "На стороне Telegram произошла ошибка входа. Проверьте состояние перед новой попыткой.", "check_service_before_explicit_login"),
}
LOGIN_METHOD_CODE = "code"
LOGIN_METHOD_QR = "qr"
BROWSER_PROMPT_SESSION: "BrowserPromptSession | None" = None


class TelegramRuntimeError(RuntimeError):
    """Expected, user-safe configuration or protocol error.

    Most runtime failures need only a concise message. A few recovery paths are
    agent-facing protocols in their own right, so they may additionally expose
    a stable code, bounded public details and one explicit next action. Keeping
    that structure on the expected exception prevents raw Telethon diagnostics
    from leaking while still giving the caller enough information to recover.
    """

    def __init__(
        self,
        message: str,
        *,
        code: str | None = None,
        details: dict[str, Any] | None = None,
        next_action: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.details = dict(details) if details else None
        self.next_action = dict(next_action) if next_action else None

    def public_payload(self) -> dict[str, Any]:
        """Serialize only the explicitly allowlisted agent-visible fields."""

        payload: dict[str, Any] = {"ok": False, "error": str(self)}
        if self.code:
            payload["code"] = self.code
        if self.details:
            payload["details"] = self.details
        if self.next_action:
            payload["nextAction"] = self.next_action
        return payload


class PromptCancelled(TelegramRuntimeError):
    """Raised when the user intentionally cancels a local login prompt."""


class BrowserPromptUnavailable(TelegramRuntimeError):
    """Raised when a protected local browser prompt cannot be delivered."""


def monitor_failure(error: Exception, *, stage: str) -> TelegramRuntimeError:
    """Keep a fixed failure category without treating error prose as a code.

    Older expected errors can have no code at all. They must not become a
    success/empty page, nor leak a path or SDK message through a diagnostic.
    The stage is selected by this monitor's control flow, never provider text;
    it describes where execution stopped, not a presumed cause or retry grant.
    Existing gap/scope/unknown-outcome codes retain their original meaning.
    """
    if isinstance(error, TelegramRuntimeError) and error.code:
        return error
    if not isinstance(error, TelegramRuntimeError):
        # Preserve the monitor's established top-level UNAVAILABLE contract.
        # The shared classifier can add a fixed SDK diagnostic through the
        # causal chain; it cannot promote an unknown read to a retry/success.
        failure = TelegramRuntimeError("Telegram monitor failed; no cursor page was delivered.",
            code="TELEGRAM_MONITOR_UNAVAILABLE", details={"diagnostic": {
                "category": "unclassified", "stage": stage,
                "nextStep": "inspect_exact_operation", "automaticRetry": False}})
        failure.__cause__ = error
        return import_inbox_tools().safe_error(failure, sys.modules[__name__], stage=stage)
    projected = import_inbox_tools().safe_error(error, sys.modules[__name__], stage=stage)
    if projected.code:
        return projected
    return TelegramRuntimeError(
        "Telegram monitor could not deliver a complete page; retain the original checkpoint.",
        code="TELEGRAM_MONITOR_UNAVAILABLE",
        details={"diagnostic": {"category": "unclassified", "stage": stage,
                 "nextStep": "inspect_exact_operation", "automaticRetry": False}},
    )


@dataclass(frozen=True)
class Identity:
    company_id: str
    member_id: str
    connection_id: str | None
    account: dict[str, Any] | None = None


@dataclass(frozen=True)
class GlobalSearchCursor:
    seen: int = 0
    offset_rate: int = 0
    offset_peer_id: int | None = None
    offset_id: int = 0


def default_config_home() -> Path:
    override = os.environ.get("TRELIO_CONFIG_HOME")
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Trelio"
    return Path.home() / ".config" / "trelio"


def default_cache_home() -> Path:
    override = os.environ.get("TRELIO_CACHE_HOME")
    if override:
        return Path(override).expanduser()
    if os.name == "nt":
        return Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Trelio" / "cache"
    return Path.home() / ".cache" / "trelio"


def normalize_identity_part(value: str | None, label: str) -> str:
    normalized = str(value or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,127}", normalized):
        raise TelegramRuntimeError(f"{label} must contain only lowercase letters, digits and hyphens.")
    return normalized


def positive_message_id(value: str) -> int:
    """Reject zero/negative message ids before opening the MTProto session."""

    try:
        parsed = int(value)
    except (TypeError, ValueError) as error:
        raise argparse.ArgumentTypeError("message id must be a positive integer") from error
    if parsed <= 0:
        raise argparse.ArgumentTypeError("message id must be a positive integer")
    return parsed


def utc_now() -> datetime:
    """Return an aware clock value through one patchable test seam."""

    return datetime.now(timezone.utc)


def normalize_schedule_datetime(value: datetime) -> datetime:
    """Normalize a provider or user timestamp to whole UTC seconds."""

    if value.tzinfo is None or value.utcoffset() is None:
        raise TelegramRuntimeError("Scheduled message time must include an explicit UTC offset or Z.")
    return value.astimezone(timezone.utc).replace(microsecond=0)


def format_utc_datetime(value: datetime) -> str:
    """Serialize an aware timestamp in a stable RFC 3339 UTC form."""

    return normalize_schedule_datetime(value).isoformat().replace("+00:00", "Z")


def assert_schedule_lead_time(
    scheduled_at: datetime,
    *,
    now: datetime | None = None,
) -> None:
    """Prevent Telegram from converting a near-term schedule into an immediate send."""

    reference = normalize_schedule_datetime(now or utc_now())
    if scheduled_at < reference + timedelta(seconds=MIN_SCHEDULE_LEAD_SECONDS):
        raise TelegramRuntimeError(
            f"--schedule-at must be at least {MIN_SCHEDULE_LEAD_SECONDS} seconds in the future "
            "so Telegram cannot turn it into an immediate send."
        )


def parse_schedule_at(
    value: str,
    *,
    now: datetime | None = None,
) -> datetime:
    """Parse one unambiguous RFC 3339 delivery time without guessing a timezone."""

    normalized = unicodedata.normalize("NFKC", str(value or "")).strip()
    if len(normalized) > MAX_SCHEDULE_AT_CHARS or not RFC3339_SCHEDULE_PATTERN.fullmatch(
        normalized
    ):
        raise TelegramRuntimeError(
            "--schedule-at must be RFC 3339 with seconds and an explicit UTC offset or Z."
        )
    try:
        parsed = datetime.fromisoformat(
            normalized[:-1] + "+00:00" if normalized.endswith("Z") else normalized
        )
    except ValueError as error:
        raise TelegramRuntimeError("--schedule-at is not a valid calendar timestamp.") from error
    scheduled_at = normalize_schedule_datetime(parsed)
    assert_schedule_lead_time(scheduled_at, now=now)
    return scheduled_at


def normalize_phone_lookup(value: Any) -> str:
    """Normalize one explicit international number without echoing it.

    ``contacts.resolvePhone`` expects an international number. The runtime
    accepts common human formatting but never guesses a country code or turns a
    domestic leading digit into another country. Returning digits only matches
    Telegram's canonical phone representation and keeps the provider request
    deterministic.
    """

    if not isinstance(value, str):
        raise TelegramRuntimeError(
            "Phone lookup requires one international number beginning with +."
        )
    normalized = unicodedata.normalize("NFKC", value).strip()
    if not re.fullmatch(r"\+[0-9 ().-]+", normalized):
        raise TelegramRuntimeError(
            "Phone lookup requires one international number beginning with + and containing no extension."
        )
    digits = re.sub(r"[^0-9]", "", normalized)
    if not re.fullmatch(
        rf"[1-9][0-9]{{{MIN_INTERNATIONAL_PHONE_DIGITS - 1},{MAX_INTERNATIONAL_PHONE_DIGITS - 1}}}",
        digits,
    ):
        raise TelegramRuntimeError(
            f"Phone lookup requires from {MIN_INTERNATIONAL_PHONE_DIGITS} to "
            f"{MAX_INTERNATIONAL_PHONE_DIGITS} international digits after +."
        )
    return digits


def resolve_host_identity_part(
    cli_value: str | None,
    *,
    environment_name: str,
    label: str,
) -> str:
    """Prefer the live host identity and reject an attempted CLI override.

    Older instructions supplied these values as explicit arguments. Keeping
    matching arguments compatible avoids breaking an in-flight agent turn,
    while the signed host environment becomes authoritative for every current
    direct invocation and cannot be redirected to another local namespace.
    """

    host_value = os.environ.get(environment_name)
    normalized_host = (
        normalize_identity_part(host_value, environment_name)
        if host_value is not None
        else None
    )
    normalized_cli = (
        normalize_identity_part(cli_value, label)
        if cli_value is not None
        else None
    )
    if normalized_host is not None and normalized_cli not in (None, normalized_host):
        raise TelegramRuntimeError(f"{label} does not match the signed runtime host identity.")
    if normalized_host is not None:
        return normalized_host
    if normalized_cli is not None:
        return normalized_cli
    raise TelegramRuntimeError(f"{label} is missing from the signed runtime host identity.")


def selected_local_account() -> dict[str, Any] | None:
    """Read only host-supplied storage metadata; never replace live task scope."""
    raw = os.environ.get("TRELIO_SKILL_ACCOUNT_JSON")
    if not raw:
        return None
    account = json.loads(raw)
    normalize_identity_part(account.get("id"), "account id")
    if not re.fullmatch(r"[a-f0-9]{64}", account.get("companyBinding", "")):
        raise TelegramRuntimeError("Invalid host account binding.")
    if account.get("providerRef") is not None:
        owner = json.loads(account["providerRef"])
        if set(owner) != {"company_id", "member_id", "connection_id"}:
            raise TelegramRuntimeError("Invalid account storage reference.")
        for key, value in owner.items():
            normalize_identity_part(value, key)
    return account


def identity_from_args(args: argparse.Namespace, *, legacy_import: bool = False) -> Identity:
    account = selected_local_account()
    # A host-selected personal account owns its storage independently of the
    # current company's optional legacy connection. Keep that absence as None:
    # borrowing the imported owner's connection ID would replace live scope.
    # Only the fixed importer may inspect an unselected context without that
    # old ID. Ordinary legacy commands still fail before bootstrap/auth/IO.
    missing_connection = args.connection_id is None and HOST_CONNECTION_ID_ENV not in os.environ
    connection_id = None if missing_connection and (account is not None or legacy_import) else resolve_host_identity_part(
        args.connection_id,
        environment_name=HOST_CONNECTION_ID_ENV,
        label="connection-id",
    )
    return Identity(
        account=account,
        company_id=resolve_host_identity_part(
            args.company_id,
            environment_name=HOST_COMPANY_ID_ENV,
            label="company-id",
        ),
        member_id=resolve_host_identity_part(
            args.member_id,
            environment_name=HOST_MEMBER_ID_ENV,
            label="member-id",
        ),
        connection_id=connection_id,
    )


def connection_root(identity: Identity) -> Path:
    # Import preserves the original protected storage location and session lock.
    # New accounts use their stable UUID, independent of names and companies.
    if identity.account:
        if identity.account["providerRef"] is None:
            return default_config_home() / "integrations" / SKILL_ID / "accounts" / identity.account["id"]
        owner = json.loads(identity.account["providerRef"])
        return default_config_home() / "integrations" / SKILL_ID / owner["company_id"] / owner["member_id"] / owner["connection_id"]
    if identity.connection_id is None:
        raise TelegramRuntimeError("Legacy account storage requires a connection-id.")
    return (
        default_config_home()
        / "integrations"
        / SKILL_ID
        / identity.company_id
        / identity.member_id
        / identity.connection_id
    )


def runtime_root() -> Path:
    return default_cache_home() / "runtimes" / SKILL_ID / RUNTIME_VERSION


def runtime_python() -> Path:
    if os.name == "nt":
        return runtime_root() / "Scripts" / "python.exe"
    return runtime_root() / "bin" / "python"


def ensure_private_directory(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    file_stat = path.lstat()
    if not stat.S_ISDIR(file_stat.st_mode):
        raise TelegramRuntimeError(f"Unsafe local directory {path}: expected a real directory.")
    if os.name == "posix":
        if file_stat.st_uid != os.getuid():
            raise TelegramRuntimeError(f"Unsafe owner for local directory {path}.")
        path.chmod(0o700)


def ensure_private_file(path: Path) -> None:
    if not path.exists():
        return
    file_stat = path.lstat()
    if not stat.S_ISREG(file_stat.st_mode):
        raise TelegramRuntimeError(f"Unsafe local file {path}: expected a regular file.")
    if os.name != "posix":
        return
    if file_stat.st_uid != os.getuid():
        raise TelegramRuntimeError(f"Unsafe owner for local file {path}.")
    mode = file_stat.st_mode & 0o777
    if mode & 0o077:
        raise TelegramRuntimeError(f"Unsafe permissions on {path}: expected 600, got {mode:o}.")


def write_private_text(path: Path, value: str) -> None:
    """Atomically write one local credential or config without following links.

    The MTProto session already makes this per-user directory a machine trust
    root. The extra regular-file, owner and mode checks still prevent an
    accidental group/world-readable copy or a pre-created symlink from turning
    a local credential write into disclosure outside that namespace.
    """

    ensure_private_directory(path.parent)
    ensure_private_file(path)
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor: int | None = None
    try:
        descriptor = os.open(temporary, flags, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            descriptor = None
            stream.write(value)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        if os.name == "posix":
            path.chmod(0o600)
        ensure_private_file(path)
    finally:
        if descriptor is not None:
            os.close(descriptor)
        with contextlib.suppress(FileNotFoundError):
            temporary.unlink()


def write_private_json(path: Path, value: dict[str, Any]) -> None:
    write_private_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def policy_path(identity: Identity) -> Path:
    return connection_root(identity) / "config" / "policy.json"


def resolve_phone_rate_state_path(identity: Identity) -> Path:
    return connection_root(identity) / "state" / "resolve-phone-rate-limit.json"


def load_resolve_phone_last_attempt(identity: Identity) -> float | None:
    """Read only the bounded timestamp used for cross-process throttling."""

    path = resolve_phone_rate_state_path(identity)
    if not path.exists():
        return None
    ensure_private_file(path)
    if path.stat().st_size > MAX_RESOLVE_PHONE_RATE_STATE_BYTES:
        raise TelegramRuntimeError("Local Telegram phone lookup rate state is invalid.")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise TelegramRuntimeError(
            "Cannot read the local Telegram phone lookup rate state."
        ) from error
    timestamp = data.get("lastAttemptAt") if isinstance(data, dict) else None
    if (
        not isinstance(data, dict)
        or data.get("schemaVersion") != RESOLVE_PHONE_RATE_STATE_VERSION
        or isinstance(timestamp, bool)
        or not isinstance(timestamp, (int, float))
        or not math.isfinite(timestamp)
        or timestamp < 0
    ):
        raise TelegramRuntimeError("Local Telegram phone lookup rate state is invalid.")
    return float(timestamp)


def reserve_resolve_phone_slot(identity: Identity) -> float:
    """Reserve one provider lookup no sooner than three seconds after the last.

    The surrounding session lock serializes all processes for this exact local
    Telegram identity. The timestamp is written *before* the network request,
    so a failed or interrupted request still consumes its provider rate slot.
    No searched number or returned identity is ever persisted here.
    """

    last_attempt = load_resolve_phone_last_attempt(identity)
    now = time.time()
    waited = 0.0
    if last_attempt is not None:
        elapsed = max(0.0, now - last_attempt)
        waited = max(0.0, RESOLVE_PHONE_MIN_INTERVAL_SECONDS - elapsed)
        if waited > 0:
            time.sleep(waited)
            now = time.time()
    # If the wall clock moved backwards, retaining the later timestamp keeps
    # subsequent invocations conservative instead of accidentally bursting.
    attempted_at = max(now, last_attempt or 0.0)
    write_private_json(
        resolve_phone_rate_state_path(identity),
        {
            "schemaVersion": RESOLVE_PHONE_RATE_STATE_VERSION,
            "lastAttemptAt": attempted_at,
        },
    )
    return waited


def load_policy(identity: Identity) -> dict[str, Any]:
    path = policy_path(identity)
    if not path.exists():
        return {"sendMode": "confirm"}
    ensure_private_file(path)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise TelegramRuntimeError("Cannot read the local sending policy; preserve it and inspect its configuration.") from error
    mode = data.get("sendMode")
    # Old installations may retain a device-wide authorization. Reading it
    # must never authorize a new conversation; preserve the file for rollback
    # while reducing its effective behavior to per-invocation confirmation.
    if mode == "autonomous":
        mode = "confirm"
    if mode not in POLICY_MODES:
        raise TelegramRuntimeError(f"Local policy {path} has an unsupported sendMode.")
    return {"sendMode": mode}


def assert_send_allowed(
    identity: Identity,
    *,
    confirmed: bool,
) -> str:
    mode = str(load_policy(identity)["sendMode"])
    if mode == "read-only":
        raise TelegramRuntimeError("Local Telegram policy is read-only; sending and edits are disabled.")
    # The agent attests authorization for this invocation only: either the
    # exact message was approved or the operator explicitly authorized sending
    # within the current conversation's scope. Nothing is persisted here.
    if not confirmed:
        raise TelegramRuntimeError("Telegram send requires --confirm for this invocation.")
    return mode


@contextlib.contextmanager
def session_lock(identity: Identity, *, allow_removed: bool = False) -> Iterator[None]:
    """Serialize one local MTProto session without storing lock data in a Run."""

    lock_dir = connection_root(identity) / "locks"
    ensure_private_directory(lock_dir)
    lock_path = lock_dir / "session.lock"
    lock_file = lock_path.open("a+b")
    try:
        if os.name == "nt":
            import msvcrt

            try:
                msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                raise TelegramRuntimeError("This Telegram session is already used by another process.",
                    code="TELEGRAM_REQUEST_FAILED", details={"diagnostic": {
                        "category": "local_session_busy", "stage": "session_lock",
                        "nextStep": "wait_for_session_owner", "automaticRetry": False}}) from error
        else:
            import fcntl

            try:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise TelegramRuntimeError("This Telegram session is already used by another process.",
                    code="TELEGRAM_REQUEST_FAILED", details={"diagnostic": {
                        "category": "local_session_busy", "stage": "session_lock",
                        "nextStep": "wait_for_session_owner", "automaticRetry": False}}) from error
        # Fence under the SAME native lock as session use: a process selected
        # before catalogue removal must not recreate an erased SQLite login.
        if not allow_removed and (connection_root(identity) / "removed.json").exists():
            raise TelegramRuntimeError("This saved Telegram connection was removed. Create a new local account.",
                                       code="TELEGRAM_ACCOUNT_REMOVED")
        yield
    finally:
        if os.name == "nt":
            with contextlib.suppress(OSError):
                msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            with contextlib.suppress(OSError):
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
        lock_file.close()


def browser_prompt_app_page() -> bytes:
    """Render the self-contained local login page without external assets."""

    return """<!doctype html>
<html lang="ru">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fippo Telegram</title>
<style>
  :root { color-scheme: light; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    background: #eef0f2;
    color: #202124;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }
  main {
    width: min(620px, calc(100vw - 32px));
    box-sizing: border-box;
    background: #fff;
    border: 1px solid #d9dce1;
    border-radius: 12px;
    box-shadow: 0 18px 48px rgba(0,0,0,.18);
    padding: 24px;
  }
  h1 { margin: 0 0 16px; font-size: 20px; line-height: 1.35; font-weight: 650; }
  form { display: grid; gap: 14px; }
  input {
    box-sizing: border-box;
    width: 100%;
    min-height: 44px;
    border: 2px solid #1a73e8;
    border-radius: 8px;
    padding: 8px 10px;
    color: #202124;
    background: #fff;
    font-size: 18px;
  }
  input:focus { outline: 3px solid rgba(26,115,232,.2); }
  .actions { display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
  button {
    min-width: 120px;
    min-height: 40px;
    border: 1px solid #c9cdd3;
    border-radius: 8px;
    background: #eef0f2;
    color: #202124;
    font-size: 16px;
    cursor: pointer;
  }
  button.primary { border-color: #1a73e8; background: #1a73e8; color: #fff; }
  .error { margin: 0 0 12px; color: #b00020; font-size: 14px; }
  .prompt-hint { margin: 0 0 12px; color: #5f6368; font-size: 14px; line-height: 1.45; }
  .password-manager-warning {
    margin: 0;
    padding: 10px 12px;
    border-radius: 8px;
    background: #fff8e1;
    color: #5f4200;
    font-size: 14px;
    line-height: 1.4;
  }
  .muted { margin: 0; color: #5f6368; line-height: 1.45; }
  .small { margin: 10px 0 0; color: #5f6368; font-size: 14px; line-height: 1.4; }
  .qr-wrap { display: grid; place-items: center; margin: 4px 0 16px; }
  .qr {
    width: min(72vw, 440px);
    height: auto;
    image-rendering: pixelated;
    background: #fff;
    padding: 18px;
    border: 1px solid #d9dce1;
    border-radius: 8px;
  }
</style>
<main id="app">
  <h1>Fippo Telegram</h1>
  <p class="muted">Жду следующий шаг входа…</p>
</main>
<script>
const app = document.getElementById("app");
let currentPromptId = null;
let polling = true;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderWaiting() {
  currentPromptId = null;
  app.innerHTML = `<h1>Fippo Telegram</h1><p class="muted">Жду следующий шаг входа…</p>`;
}

function renderFinished(data) {
  currentPromptId = null;
  polling = false;
  app.innerHTML = `<h1>${escapeHtml(data.title || "Готово")}</h1>
    <p class="muted">${escapeHtml(data.message || "Можно закрыть вкладку и вернуться в Codex.")}</p>`;
}

function renderQr(data) {
  currentPromptId = "qr";
  const seconds = data.expires_in
    ? `<p class="small">QR обновится автоматически. Осталось примерно ${escapeHtml(data.expires_in)} сек.</p>`
    : "";
  app.innerHTML = `<h1>${escapeHtml(data.title || "Вход по QR-коду Telegram")}</h1>
    <div class="qr-wrap"><img class="qr" alt="Telegram QR" src="${escapeHtml(data.image_data_url)}"></div>
    <p class="muted">Telegram: Настройки → Устройства → Подключить устройство</p>
    <p class="small">Сканируйте QR только из приложения Telegram. Не пересылайте и не фотографируйте эту страницу.</p>
    ${seconds}`;
}

function renderPrompt(data) {
  currentPromptId = data.id;
  const error = data.error ? `<p id="prompt-error" class="error" role="alert">${escapeHtml(data.error)}</p>` : "";
  const hint = data.hint
    ? `<p class="prompt-hint"><strong>Подсказка Telegram:</strong> ${escapeHtml(data.hint)}</p>`
    : "";
  const cancelLabel = escapeHtml(data.cancel_label || "Отмена");
  let controls = "";
  if (data.choices && data.choices.length) {
    controls = `<div class="actions">
      <button type="button" data-cancel="1">${cancelLabel}</button>
      ${data.choices.map(([value, label]) =>
        `<button class="primary" type="submit" name="choice" value="${escapeHtml(value)}">${escapeHtml(label)}</button>`
      ).join("")}
    </div>`;
  } else {
    const inputType = data.hidden ? "password" : "text";
    const required = data.allow_empty ? "" : "required";
    const passwordManagerWarning = data.hidden
      ? `<p class="password-manager-warning">Сохранять данные в браузере не нужно – подключение будет сохранено отдельно на этом устройстве. Если браузер предложит сохранить данные, выберите «Нет, спасибо».</p>`
      : "";
    controls = `<input autofocus name="value" type="${inputType}" autocomplete="off" aria-label="${escapeHtml(data.prompt)}" ${data.error ? 'aria-invalid="true" aria-describedby="prompt-error"' : ''} ${required}>
      ${passwordManagerWarning}
      <div class="actions">
        <button type="button" data-cancel="1">${cancelLabel}</button>
        <button class="primary" type="submit">Продолжить</button>
      </div>`;
  }
  app.innerHTML = `<h1>${escapeHtml(data.prompt)}</h1>${hint}${error}<form id="prompt-form" autocomplete="off">${controls}</form>`;
  const form = document.getElementById("prompt-form");
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitter = event.submitter;
    const formData = new FormData(form);
    if (submitter && submitter.name) formData.set(submitter.name, submitter.value);
    formData.set("id", String(data.id));
    await submitPrompt(data, formData);
  });
  const cancelButton = form.querySelector("[data-cancel]");
  if (cancelButton) {
    cancelButton.addEventListener("click", async () => {
      const formData = new FormData();
      formData.set("id", String(data.id));
      formData.set("cancel", "1");
      await submitPrompt(data, formData);
    });
  }
  const input = form.querySelector("input");
  if (input) input.focus();
}

async function submitPrompt(data, formData) {
  // Freeze this one human submission and drop the secret from the DOM while
  // Telegram verifies it. The next prompt gets a fresh ID and an empty input.
  const form = document.getElementById("prompt-form");
  if (form?.dataset.submitting) return;
  if (form) {
    form.dataset.submitting = "true";
    for (const control of form.elements) {
      if (control.name === "value") control.value = "";
      control.disabled = true;
    }
  }
  const response = await fetch("submit", {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8"},
    body: new URLSearchParams(formData),
    cache: "no-store",
  });
  const payload = await response.json();
  if (!payload.ok && payload.error) {
    data.error = payload.error;
    renderPrompt(data);
    return;
  }
  renderWaiting();
}

async function poll() {
  try {
    const response = await fetch("state?t=" + Date.now(), {cache: "no-store"});
    const data = await response.json();
    if (data.status === "prompt") {
      if (data.id !== currentPromptId) renderPrompt(data);
    } else if (data.status === "qr") {
      renderQr(data);
    } else if (data.status === "finished") {
      renderFinished(data);
      return;
    } else if (currentPromptId !== null) {
      renderWaiting();
    }
  } catch (_error) {
    polling = false;
    app.innerHTML = `<h1>Локальная страница закрыта</h1>
      <p class="muted">Вернитесь в Codex и при необходимости запустите вход заново.</p>`;
  } finally {
    if (polling) setTimeout(poll, 350);
  }
}

poll();
</script>
""".encode("utf-8")


def open_browser_url(url: str) -> None:
    """Open one loopback URL without leaking it into process output."""

    if sys.platform == "darwin":
        try:
            completed = subprocess.run(
                ["/usr/bin/open", url],
                check=False,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=10,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise BrowserPromptUnavailable("Cannot open the protected local Telegram login page.") from error
        if completed.returncode != 0:
            raise BrowserPromptUnavailable("Cannot open the protected local Telegram login page.")
        return

    if sys.platform.startswith("win"):
        try:
            startfile = getattr(os, "startfile", None)
            if startfile is None:
                raise OSError("Windows shell opener is unavailable")
            startfile(url)
            return
        except OSError as error:
            raise BrowserPromptUnavailable(
                "Cannot open the protected local Telegram login page."
            ) from error

    try:
        if not webbrowser.open(url, new=2):
            raise BrowserPromptUnavailable("Cannot open the protected local Telegram login page.")
    except webbrowser.Error as error:
        raise BrowserPromptUnavailable("Cannot open the protected local Telegram login page.") from error


class BrowserPromptSession:
    """Serve one tokenized loopback page for a single login process."""

    def __init__(self) -> None:
        self.token = secrets.token_urlsafe(32)
        self.condition = threading.Condition()
        self.page_loaded = threading.Event()
        self.finished_seen = threading.Event()
        self.current_prompt: dict[str, Any] | None = None
        self.current_qr: dict[str, Any] | None = None
        self.response: dict[str, Any] | None = None
        self.finished: dict[str, str] | None = None
        self.next_prompt_id = 0
        self.opened = False
        try:
            self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), self._handler_class())
        except OSError as error:
            raise BrowserPromptUnavailable(
                "The protected Telegram login page cannot bind to 127.0.0.1."
            ) from error
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def port(self) -> int:
        return int(self.server.server_address[1])

    @property
    def origin(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def base_path(self) -> str:
        return f"/{self.token}"

    @property
    def url(self) -> str:
        return f"{self.origin}{self.base_path}/"

    def _handler_class(self) -> Any:
        session = self

        class PromptHandler(http.server.BaseHTTPRequestHandler):
            server_version = "TrelioLoopback/1"
            sys_version = ""

            def log_message(self, _format: str, *_args: Any) -> None:
                return

            def end_headers(self) -> None:
                self.send_header("Cache-Control", "no-store")
                self.send_header("Pragma", "no-cache")
                self.send_header("Referrer-Policy", "no-referrer")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("X-Frame-Options", "DENY")
                self.send_header("Cross-Origin-Resource-Policy", "same-origin")
                self.send_header(
                    "Content-Security-Policy",
                    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; "
                    "img-src data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
                )
                super().end_headers()

            def send_bytes(self, body: bytes, content_type: str, status: int = 200) -> None:
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
                self.close_connection = True

            def send_json(self, payload: dict[str, Any], status: int = 200) -> None:
                self.send_bytes(
                    json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                    "application/json; charset=utf-8",
                    status,
                )

            def request_is_local(self) -> bool:
                return (
                    self.client_address[0] == "127.0.0.1"
                    and self.headers.get("Host") == f"127.0.0.1:{session.port}"
                )

            def prompt_subpath(self) -> str | None:
                path = urllib.parse.urlparse(self.path).path
                if path == session.base_path:
                    return "/"
                prefix = session.base_path + "/"
                if not path.startswith(prefix):
                    return None
                return "/" + path[len(prefix):]

            def do_GET(self) -> None:  # noqa: N802 - stdlib callback name.
                if not self.request_is_local():
                    self.send_json({"ok": False, "error": "Forbidden."}, status=403)
                    return
                subpath = self.prompt_subpath()
                if subpath == "/":
                    session.page_loaded.set()
                    self.send_bytes(browser_prompt_app_page(), "text/html; charset=utf-8")
                    return
                if subpath == "/state":
                    with session.condition:
                        finished = dict(session.finished) if session.finished else None
                        qr = dict(session.current_qr) if session.current_qr else None
                        prompt = dict(session.current_prompt) if session.current_prompt else None
                    if finished:
                        self.send_json({"status": "finished", **finished})
                        session.finished_seen.set()
                    elif qr:
                        self.send_json({"status": "qr", **qr})
                    elif prompt:
                        self.send_json({"status": "prompt", **prompt})
                    else:
                        self.send_json({"status": "waiting"})
                    return
                self.send_json({"ok": False, "error": "Not found."}, status=404)

            def do_POST(self) -> None:  # noqa: N802 - stdlib callback name.
                if not self.request_is_local() or self.prompt_subpath() != "/submit":
                    self.send_json({"ok": False, "error": "Forbidden."}, status=403)
                    return
                if self.headers.get("Origin") != session.origin:
                    self.send_json({"ok": False, "error": "Forbidden."}, status=403)
                    return
                content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
                if content_type != "application/x-www-form-urlencoded":
                    self.send_json({"ok": False, "error": "Unsupported request."}, status=415)
                    return
                try:
                    length = int(self.headers.get("Content-Length", ""))
                except ValueError:
                    length = -1
                if length < 0 or length > MAX_PROMPT_BODY_BYTES:
                    self.send_json({"ok": False, "error": "Invalid request size."}, status=413)
                    return

                try:
                    raw_body = self.rfile.read(length).decode("utf-8", errors="strict")
                    fields = urllib.parse.parse_qs(
                        raw_body,
                        keep_blank_values=True,
                        max_num_fields=4,
                    )
                except (UnicodeError, ValueError):
                    self.send_json({"ok": False, "error": "Invalid request body."}, status=400)
                    return
                try:
                    prompt_id = int((fields.get("id") or [""])[0])
                except ValueError:
                    self.send_json({"ok": False, "error": "Этот шаг уже не актуален."}, status=409)
                    return

                with session.condition:
                    prompt = session.current_prompt
                    if not prompt or prompt["id"] != prompt_id:
                        self.send_json({"ok": False, "error": "Этот шаг уже не актуален."}, status=409)
                        return
                    if fields.get("cancel"):
                        session.response = {"cancelled": True}
                    else:
                        choices = prompt.get("choices") or []
                        if choices:
                            value = (fields.get("choice") or [""])[0]
                            allowed_values = {choice_value for choice_value, _label in choices}
                            if value not in allowed_values:
                                self.send_json(
                                    {"ok": False, "error": "Выберите один из вариантов."},
                                    status=400,
                                )
                                return
                        else:
                            value = (fields.get("value") or [""])[0]
                            # Whitespace may be part of the 2FA password. Only
                            # ordinary phone/text inputs are normalized here.
                            if not prompt.get("hidden"):
                                value = value.strip()
                            if not value and not prompt.get("allow_empty"):
                                self.send_json(
                                    {"ok": False, "error": "Нужно заполнить поле."},
                                    status=400,
                                )
                                return
                        session.response = {"cancelled": False, "value": value}
                    session.current_prompt = None
                    session.condition.notify_all()
                self.send_json({"ok": True})

        return PromptHandler

    def open(self) -> None:
        """Open the protected page and require the browser to fetch its exact URL."""

        if self.opened:
            return
        self.page_loaded.clear()
        open_browser_url(self.url)
        if not self.page_loaded.wait(timeout=8):
            raise BrowserPromptUnavailable(
                "The default browser did not load the protected local Telegram login page."
            )
        self.opened = True

    def ask(
        self,
        prompt: str,
        *,
        hidden: bool,
        allow_empty: bool = False,
        choices: Sequence[tuple[str, str]] | None = None,
        cancel_label: str = "Отмена",
        hint: str = "",
        error: str = "",
        deadline: float | None = None,
    ) -> str:
        with self.condition:
            self.next_prompt_id += 1
            self.response = None
            self.finished = None
            self.current_qr = None
            self.current_prompt = {
                "id": self.next_prompt_id,
                "prompt": prompt,
                "hidden": hidden,
                "allow_empty": allow_empty,
                "choices": list(choices or []),
                "cancel_label": cancel_label,
                "hint": hint,
                "error": error,
            }
            self.condition.notify_all()
        try:
            self.open()
        except BrowserPromptUnavailable:
            with self.condition:
                self.current_prompt = None
            raise

        with self.condition:
            while self.response is None:
                remaining = None if deadline is None else deadline - time.monotonic()
                if remaining is not None and remaining <= 0:
                    self.current_prompt = None
                    raise TelegramRuntimeError("Время входа в Telegram истекло. Начните вход заново.", code="TELEGRAM_LOGIN_EXPIRED")
                self.condition.wait(timeout=remaining)
            response = self.response
            self.response = None
        if response.get("cancelled"):
            raise PromptCancelled(f"Ввод отменён: {prompt}")
        return str(response.get("value") or "")

    def show_qr(self, *, image_data_url: str, expires_in: int) -> None:
        with self.condition:
            self.current_prompt = None
            self.finished = None
            self.current_qr = {
                "title": "Вход по QR-коду Telegram",
                "image_data_url": image_data_url,
                "expires_in": expires_in,
            }
            self.condition.notify_all()
        self.open()

    def clear_qr(self) -> None:
        with self.condition:
            self.current_qr = None
            self.condition.notify_all()

    def finish(self, *, title: str, message: str) -> None:
        with self.condition:
            self.finished_seen.clear()
            self.current_prompt = None
            self.current_qr = None
            self.response = None
            self.finished = {"title": title, "message": message}
            self.condition.notify_all()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


def ensure_browser_prompt_session() -> BrowserPromptSession:
    global BROWSER_PROMPT_SESSION
    if BROWSER_PROMPT_SESSION is None:
        BROWSER_PROMPT_SESSION = BrowserPromptSession()
    return BROWSER_PROMPT_SESSION


def shutdown_browser_prompt_session() -> None:
    global BROWSER_PROMPT_SESSION
    if BROWSER_PROMPT_SESSION is None:
        return
    BROWSER_PROMPT_SESSION.close()
    BROWSER_PROMPT_SESSION = None


def prompt_value_terminal(
    prompt: str,
    *,
    hidden: bool,
    allow_empty: bool = False,
    cancel_label: str = "Отмена",
) -> str:
    if not sys.stdin.isatty():
        raise BrowserPromptUnavailable(
            "The local browser login page is unavailable and no visible terminal is attached."
        )
    label = f"{prompt} (или {cancel_label}): "
    value = getpass.getpass(label) if hidden else input(label)
    if not hidden:
        value = value.strip()
    if value.casefold() == cancel_label.casefold():
        raise PromptCancelled(f"Ввод отменён: {prompt}")
    if not value and not allow_empty:
        raise TelegramRuntimeError(f"Нужно заполнить поле: {prompt}")
    return value


def prompt_choice_terminal(
    prompt: str,
    choices: Sequence[tuple[str, str]],
    *,
    cancel_label: str = "Отмена",
) -> str:
    if not sys.stdin.isatty():
        raise BrowserPromptUnavailable(
            "The local browser login page is unavailable and no visible terminal is attached."
        )
    print(prompt)
    for index, (_value, label) in enumerate(choices, start=1):
        print(f"  {index}. {label}")
    print(f"  0. {cancel_label}")
    while True:
        answer = input("Выбор: ").strip().casefold()
        if answer in {"0", "q", "quit", "cancel", "отмена", "назад"}:
            raise PromptCancelled(f"Ввод отменён: {prompt}")
        if answer.isdigit() and 1 <= int(answer) <= len(choices):
            return choices[int(answer) - 1][0]
        for value, label in choices:
            if answer in {value.casefold(), label.casefold()}:
                return value
        print("Введите номер варианта.")


def prompt_value(
    prompt: str,
    *,
    hidden: bool = False,
    allow_empty: bool = False,
    terminal_prompts: bool = False,
    cancel_label: str = "Отмена",
    browser_hint: str = "",
    error: str = "",
    deadline: float | None = None,
) -> str:
    if not terminal_prompts:
        try:
            extra = {"error": error, "deadline": deadline} if error or deadline is not None else {}
            return ensure_browser_prompt_session().ask(
                prompt,
                hidden=hidden,
                allow_empty=allow_empty,
                cancel_label=cancel_label,
                hint=browser_hint,
                **extra,
            )
        except BrowserPromptUnavailable:
            pass
    if error:
        print(error, file=sys.stderr)
    return prompt_value_terminal(
        prompt,
        hidden=hidden,
        allow_empty=allow_empty,
        cancel_label=cancel_label,
    )


def prompt_choice(
    prompt: str,
    choices: Sequence[tuple[str, str]],
    *,
    terminal_prompts: bool = False,
    cancel_label: str = "Отмена",
    deadline: float | None = None,
) -> str:
    if not terminal_prompts:
        try:
            return ensure_browser_prompt_session().ask(
                prompt,
                hidden=False,
                choices=choices,
                cancel_label=cancel_label,
                **({"deadline": deadline} if deadline is not None else {}),
            )
        except BrowserPromptUnavailable:
            pass
    return prompt_choice_terminal(prompt, choices, cancel_label=cancel_label)


def runtime_registry_unavailable(output: str) -> bool:
    # pip connects only to the declared index and its public file origin. A
    # hash, certificate, access or build error must never open the mirror.
    if re.search(r'hash(?:es)? do not match|hash mismatch|SSLError|certificate|\b40[13] (?:Client Error|Forbidden|Unauthorized)', output, re.I):
        return False
    return bool(re.search(r'NewConnectionError|ConnectTimeoutError|ReadTimeoutError|ConnectionResetError|NameResolutionError|Temporary failure in name resolution|too many (?:408|429|500|502|503|504) error responses', output, re.I))


def install_runtime_dependencies(python: Path, run=subprocess.run) -> None:
    argv = [str(python), "-I", "-m", "pip", "--isolated", "install",
            "--disable-pip-version-check", "--no-input", "--no-cache-dir", "--require-hashes",
            "--retries", "1", "--timeout", "12"]
    # Ignore ambient pip config and credentials. We install the hash-pinned
    # tools first so the source-only pyaes cannot resolve a nested build graph.
    allowed = {"HOME", "USERPROFILE", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "LOCALAPPDATA",
               "APPDATA", "TEMP", "TMP", "TMPDIR", "LANG", "LC_ALL", "PATH"}
    env = {name: value for name, value in os.environ.items() if name.upper() in allowed}
    env["PIP_CONFIG_FILE"] = os.devnull
    origin = RUNTIME_PYPI
    deadline = time.monotonic() + 180
    for stage, options in (
        ("build_tools", ["--no-deps", "--requirement", str(RUNTIME_PYTHON_LOCK.with_name("runtime-build-constraints.txt"))]),
        ("provider_sdk", ["--no-build-isolation", "--requirement", str(RUNTIME_PYTHON_LOCK)]),
    ):
        try:
            def attempt(index):
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(argv, 180)
                return run([*argv, *options, "--index-url", index], env=env, check=False, encoding="utf-8", errors="replace",
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=remaining)

            completed = attempt(origin)
            if origin == RUNTIME_PYPI and completed.returncode > 0 and runtime_registry_unavailable(completed.stderr):
                origin = RUNTIME_PYPI_MIRROR
                completed = attempt(origin)
            if completed.returncode != 0:
                reason = "registry_unavailable" if runtime_registry_unavailable(completed.stderr) else "install_failed"
                raise runtime_bootstrap_failure(stage, reason)
        except subprocess.TimeoutExpired as error:
            raise runtime_bootstrap_failure(stage, "timeout") from error
        except OSError as error:
            raise runtime_bootstrap_failure(stage, "launch_failed") from error


def runtime_bootstrap_failure(stage: str, reason: str) -> TelegramRuntimeError:
    # pip diagnostics can contain URLs, system paths and other local data.
    # Expose only the step and a category selected by this installer.
    return TelegramRuntimeError(f"Cannot prepare Telegram runtime ({stage}: {reason}).",
                               code="TELEGRAM_BOOTSTRAP_FAILED", details={"stage": stage, "reason": reason})


def command_bootstrap(_args: argparse.Namespace) -> dict[str, Any]:
    root = runtime_root()
    python = runtime_python()
    ensure_private_directory(root.parent)
    if not python.exists():
        try:
            venv.EnvBuilder(with_pip=True, clear=False).create(root)
        except (OSError, subprocess.SubprocessError) as error:
            raise runtime_bootstrap_failure("venv", "creation_failed") from error
    install_runtime_dependencies(python)
    return {"runtimeReady": True, "runtimePython": str(python)}


_WINDOWS_PROCESS_SCOPE_PATH = Path(__file__).resolve().with_name("windows_process_scope.py")


def install_windows_process_scope():
    """Load the signed sibling only on Windows, before any venv child IO."""
    try:
        spec = importlib.util.spec_from_file_location("trelio_telegram_process_scope", _WINDOWS_PROCESS_SCOPE_PATH)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.install_parent_bound_job()
    except Exception as error:
        # Native paths/handles/argv never become a diagnostic or a fallback.
        # A missing containment primitive must not run an unowned provider.
        raise TelegramRuntimeError("Windows process supervision is unavailable; no Telegram command was started.",
                                   code="TELEGRAM_WINDOWS_NATIVE_FAILURE",
                                   details={"stage": "process_scope"}) from error


def reexec_in_runtime_if_needed(command: str) -> None:
    if command in {"bootstrap", "doctor", "policy"}:
        return
    python = runtime_python()
    current_prefix = Path(sys.prefix).resolve()
    expected_prefix = runtime_root().resolve()
    if current_prefix == expected_prefix:
        return
    if not python.exists():
        if command != "login":
            raise TelegramRuntimeError("Telegram runtime is not installed. Run bootstrap first.")
        # A first explicit login includes preparation of its missing dependency
        # environment through the SAME bootstrap. Source setup intentionally
        # admits only the signed login command, not a second model-selected
        # bootstrap invocation. This runs before any Telegram connection or
        # credential input; it neither retries login nor repairs/resets an
        # existing environment/session after an uncertain attempt.
        command_bootstrap(argparse.Namespace())
        if not python.is_file():
            raise TelegramRuntimeError("Telegram runtime preparation did not complete.")
    arguments = [str(python), "-I", "-B", str(Path(__file__).resolve()), *sys.argv[1:]]
    environment = dict(os.environ)
    if sys.platform == "win32":
        # Windows has no POSIX execve. Its CRT overlay joins argv without the
        # quoting required for spaces/quotes and ends the supervised launcher
        # before the venv process finishes. Use CreateProcess via subprocess:
        # Python quotes each list item, streams stay attached to the same host
        # pipes, and this parent waits for the exact child result. Never build a
        # shell string or retry a session command after an uncertain outcome.
        # Preserve the host's isolated startup when switching interpreters;
        # the venv's own dependencies remain available, user-site hooks do not.
        # Contain the launcher BEFORE CreateProcess: timeout kills and abrupt
        # host death must not leave the venv child holding its session lock.
        # The scope owns only this fresh invocation, never a previous owner.
        finish_scope = install_windows_process_scope()
        try:
            completed = subprocess.run(arguments, env=environment, shell=False, check=False)
        finally:
            finish_scope()
        if completed.returncode & 0xFFFFFFFF == 0xC0000005:
            # This proves only that the venv process hit an access violation.
            # Do not blame Python/Telethon, infer denied Telegram access, reset
            # the session, or expose private paths/argv/native diagnostics.
            raise TelegramRuntimeError(
                "The Windows Telegram Python process stopped with an access violation; "
                "no complete result is available. Do not repeat a mutation automatically.",
                code="TELEGRAM_WINDOWS_NATIVE_FAILURE",
                details={"stage": "venv_process", "exitCode": 3221225477,
                         "windowsStatus": "0xC0000005"},
            )
        raise SystemExit(completed.returncode)
    # POSIX really replaces this PID, so it retains native supervision without
    # an extra process. Startup isolation must survive this path as well.
    os.execve(str(python), arguments, environment)


def import_telethon():
    try:
        from telethon import TelegramClient
        from telethon.errors import SessionPasswordNeededError
        from telethon.tl.functions.account import GetPasswordRequest
    except ImportError as error:
        raise TelegramRuntimeError("Telethon is unavailable. Run bootstrap first.") from error
    return TelegramClient, SessionPasswordNeededError, GetPasswordRequest


def import_telethon_phone_resolver():
    """Load only the fixed MTProto request and its conclusive miss error."""

    try:
        from telethon.errors import PhoneNotOccupiedError
        from telethon.tl.functions.contacts import ResolvePhoneRequest
    except ImportError as error:
        raise TelegramRuntimeError(
            "Telegram phone lookup is unavailable. Run bootstrap to repair the local runtime."
        ) from error
    return ResolvePhoneRequest, PhoneNotOccupiedError


def import_telethon_audience_count():
    """Load the one metadata RPC; counting never enumerates subscribers."""

    try:
        from telethon.tl.functions.channels import GetFullChannelRequest
    except ImportError as error:
        raise TelegramRuntimeError(
            "Telegram audience metadata is unavailable. Run bootstrap first."
        ) from error
    return GetFullChannelRequest


def import_channel_tools():
    """Load only the signature-verified sibling, including isolated Python."""

    global CHANNEL_TOOLS_MODULE
    if CHANNEL_TOOLS_MODULE is None:
        source = Path(__file__).resolve().with_name("channel_tools.py")
        spec = importlib.util.spec_from_file_location("trelio_telegram_channel_tools", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        CHANNEL_TOOLS_MODULE = module
    return CHANNEL_TOOLS_MODULE


def import_community_tools():
    """Keep the larger command family in a signed sibling, including -I mode."""
    global COMMUNITY_TOOLS_MODULE
    if COMMUNITY_TOOLS_MODULE is None:
        source = Path(__file__).resolve().with_name("community_tools.py")
        spec = importlib.util.spec_from_file_location("trelio_telegram_community_tools", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        COMMUNITY_TOOLS_MODULE = module
    return COMMUNITY_TOOLS_MODULE


def import_channel_setup():
    """Load channel setup from the same signed package in isolated Python."""
    source = Path(__file__).resolve().with_name("channel_setup.py")
    spec = importlib.util.spec_from_file_location("trelio_telegram_channel_setup", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def import_authoring_tools():
    """Load the closed signed sibling without SDK/storage access at import."""
    global AUTHORING_TOOLS_MODULE
    if AUTHORING_TOOLS_MODULE is None:
        source = Path(__file__).resolve().with_name("authoring_tools.py")
        spec = importlib.util.spec_from_file_location("trelio_telegram_authoring_tools", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        AUTHORING_TOOLS_MODULE = module
    return AUTHORING_TOOLS_MODULE


def import_interaction_tools():
    """Load the signed per-chat author/capability sibling without native IO."""
    global INTERACTION_TOOLS_MODULE
    if INTERACTION_TOOLS_MODULE is None:
        source = Path(__file__).resolve().with_name("interaction_tools.py")
        spec = importlib.util.spec_from_file_location("trelio_telegram_interaction_tools", source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        INTERACTION_TOOLS_MODULE = module
    return INTERACTION_TOOLS_MODULE


def import_conversation_tools():
    """Load only the closed signed sibling; import never opens SDK or storage."""
    name = "trelio_telegram_conversation_tools"
    if name not in sys.modules:
        source = Path(__file__).resolve().with_name("conversation_tools.py")
        spec = importlib.util.spec_from_file_location(name, source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sys.modules[name] = module
    return sys.modules[name]


def import_inbox_tools():
    """Resolve the signed sibling without SDK/account IO, including -I mode."""
    name = "trelio_telegram_inbox_tools"
    if name not in sys.modules:
        source = Path(__file__).resolve().with_name("inbox_tools.py")
        spec = importlib.util.spec_from_file_location(name, source)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        sys.modules[name] = module
    return sys.modules[name]


def import_telethon_global_search():
    """Load the fixed TL request and helpers used by resumable global search."""

    try:
        from telethon import utils
        from telethon.tl.functions.messages import SearchGlobalRequest
        from telethon.tl.types import (
            InputMessagesFilterEmpty,
            InputPeerEmpty,
            MessageEmpty,
        )
    except ImportError as error:
        raise TelegramRuntimeError(
            "Telegram global search is unavailable. Run bootstrap to repair the local runtime."
        ) from error
    return (
        SearchGlobalRequest,
        InputMessagesFilterEmpty,
        InputPeerEmpty,
        MessageEmpty,
        utils,
    )


def import_qrcode():
    """Load QR rendering only for QR login after bootstrap installed it."""

    try:
        import qrcode
        import PIL.Image  # noqa: F401 - validates the qrcode[pil] extra.
    except ImportError as error:
        raise TelegramRuntimeError(
            "Telegram QR dependencies are unavailable. Run bootstrap first."
        ) from error
    return qrcode


def import_telethon_workflows():
    """Require the TL layer that can prove scheduled delivery IDs after a send.

    An old local venv may survive many signed releases. Check its actual library
    before any new provider request instead of discovering a missing TL field
    after an irreversible send-now operation.
    """

    try:
        import telethon
        from telethon import events, functions, types, utils
        from telethon.extensions import markdown
        version = tuple(int(part) for part in telethon.__version__.split(".")[:2])
        if version < MIN_TELETHON_WORKFLOW_VERSION:
            raise ImportError
    except (ImportError, ValueError) as error:
        raise TelegramRuntimeError(
            "Telegram message workflows require Telethon >=1.45. Run bootstrap once."
        ) from error
    return functions.messages, types, utils, events, markdown


def session_path(identity: Identity) -> Path:
    state_dir = connection_root(identity) / "state"
    ensure_private_directory(state_dir)
    return state_dir / "telegram"


def legacy_api_hash_path(identity: Identity) -> Path:
    """Return the pre-managed-credential cache path without creating it."""

    return connection_root(identity) / "credentials" / LEGACY_API_HASH_FILE_NAME


def remove_legacy_api_hash_cache(identity: Identity) -> bool:
    """Delete the retired per-connection hash cache without reading its value.

    The parent must still be a real owner-only directory and the target a
    private regular file. This prevents migration cleanup from following a
    substituted symlink outside the stable integration namespace.
    """

    path = legacy_api_hash_path(identity)
    credentials_dir = path.parent
    if not credentials_dir.exists() and not credentials_dir.is_symlink():
        return False
    ensure_private_directory(credentials_dir)
    if not path.exists() and not path.is_symlink():
        return False
    ensure_private_file(path)
    path.unlink()
    with contextlib.suppress(OSError):
        credentials_dir.rmdir()
    return True


def normalize_api_id(value: str, *, source: str) -> int:
    normalized = value.strip()
    if not re.fullmatch(r"[1-9][0-9]{0,9}", normalized):
        raise TelegramRuntimeError(f"Telegram api_id from {source} is invalid.")
    api_id = int(normalized)
    if api_id > 2_147_483_647:
        raise TelegramRuntimeError(f"Telegram api_id from {source} is invalid.")
    return api_id


def normalize_api_hash(value: str, *, source: str) -> str:
    normalized = value.strip().lower()
    if not re.fullmatch(r"[a-f0-9]{32}", normalized):
        raise TelegramRuntimeError(f"Telegram api_hash from {source} is invalid.")
    return normalized


def require_app_credentials(identity: Identity) -> tuple[int, str, bool]:
    """Load the exact app identity bundled into this signed runtime release.

    The package is already content-addressed and signature-verified by the
    generic host. Rechecking file type and size here keeps direct or damaged
    invocations fail-closed without introducing a config, argv or environment
    fallback. The values are deliberately never returned by public commands.
    """

    try:
        file_stat = APP_CREDENTIAL_FILE.lstat()
        if APP_CREDENTIAL_FILE.is_symlink() or not stat.S_ISREG(file_stat.st_mode):
            raise TelegramRuntimeError(
                "Telegram app credential file in the signed runtime package is invalid."
            )
        if file_stat.st_size < 1 or file_stat.st_size > MAX_APP_CREDENTIAL_FILE_BYTES:
            raise TelegramRuntimeError(
                "Telegram app credential file in the signed runtime package is invalid."
            )
        delivered = APP_CREDENTIAL_FILE.read_text(encoding="utf-8")
        envelope = json.loads(delivered)
    except TelegramRuntimeError:
        raise
    except (OSError, UnicodeError, json.JSONDecodeError, TypeError) as error:
        raise TelegramRuntimeError(
            "Telegram app credentials are missing or invalid in the signed runtime package."
        ) from error
    if (
        not isinstance(envelope, dict)
        or set(envelope) != {"api_id", "api_hash"}
        or not isinstance(envelope.get("api_id"), str)
        or not isinstance(envelope.get("api_hash"), str)
    ):
        raise TelegramRuntimeError(
            "Telegram app credential file in the signed runtime package is invalid."
        )

    api_id = normalize_api_id(envelope["api_id"], source="the signed runtime package")
    api_hash = normalize_api_hash(envelope["api_hash"], source="the signed runtime package")
    legacy_cache_removed = remove_legacy_api_hash_cache(identity)
    return api_id, api_hash, legacy_cache_removed


def build_client(args: argparse.Namespace, identity: Identity):
    api_id, api_hash, _legacy_cache_removed = require_app_credentials(identity)
    TelegramClient, _, _ = import_telethon()
    # Telethon otherwise resubmits RPCs on selected server/flood errors. A
    # mutation or quota-consuming transcription must expose an uncertain
    # outcome to the caller instead of silently submitting it a second time.
    # Ordinary reads retain the library's safe retry behavior.
    request_policy = {}
    if getattr(args, "command", None) == "login":
        # Failed authentication is presented to the human once. The SDK must
        # not sleep/re-submit factors or code requests behind the local form.
        request_policy = {"request_retries": 0, "flood_sleep_threshold": 0,
                          "raise_last_call_error": True}
    if getattr(args, "command", None) in (import_community_tools().COMMANDS | import_authoring_tools().COMMANDS | import_interaction_tools().COMMANDS | import_conversation_tools().COMMANDS | import_inbox_tools().COMMANDS):
        request_policy = {"receive_updates": False}
    if getattr(args, "command", None) in {"monitor", "read-reference", "ack-reference", "audience-count", "channel-stats", "album"}:
        # The fixed poll owns its explicit cursor. Disable the SDK's parallel
        # passive update subscription; it must not create an invisible second
        # source reader or alter the meaning of a delivered difference page.
        # A standalone audience count likewise needs only the selected peer's
        # metadata, without an unrelated incoming-message subscription.
        request_policy = {"receive_updates": False}
    if getattr(args, "command", None) in {
        "send", "edit", "reply", "transcribe", "scheduled-edit",
        "scheduled-cancel", "scheduled-send-now",
        "send-album", "forward",
    }:
        request_policy = {"request_retries": 0, "flood_sleep_threshold": 0,
                          "raise_last_call_error": True}
    if getattr(args, "command", None) in {"ack-reference", "reply-reference"}:
        # Exact source writes are one-attempt operations. Neither an ACK nor
        # an owner reply may be resubmitted invisibly after a lost response.
        request_policy = {"receive_updates": False, "request_retries": 0,
                          "flood_sleep_threshold": 0, "raise_last_call_error": True}
    if getattr(args, "command", None) in (import_community_tools().MUTATIONS | import_authoring_tools().MUTATIONS | import_interaction_tools().MUTATIONS | import_conversation_tools().MUTATIONS | import_inbox_tools().MUTATIONS):
        # Even metadata writes (pins, reactions, admissions) are not safe to
        # re-submit after a lost reply. Read-only previews use the same client.
        request_policy = {"receive_updates": False, "request_retries": 0,
                          "flood_sleep_threshold": 0, "raise_last_call_error": True}
    if getattr(args, "command", None) == "channel-create":
        # Telethon's transport reconnect requeues outstanding RPCs on a
        # fresh MTProto session independently of request_retries. Creation
        # has no provider idempotency key. End the invocation on a broken
        # connection and let the existing durable receipt govern recovery.
        request_policy["auto_reconnect"] = False
    if getattr(args, "send_as", None) is not None or getattr(args, "quote_text", None) is not None:
        request_policy["receive_updates"] = False
    return TelegramClient(
        str(session_path(identity)),
        api_id,
        api_hash,
        device_model="Fippo Agent",
        system_version=sys.platform,
        app_version="1.0",
        **request_policy,
    )


async def ensure_authorized(client: Any) -> None:
    await client.connect()
    if not await client.is_user_authorized():
        raise TelegramRuntimeError("Local Telegram session is not authorized. Run login first.",
                                   code="TELEGRAM_SESSION_UNAVAILABLE")


def normalize_telegram_password_hint(value: Any) -> str:
    """Keep Telegram's display-only 2FA hint bounded and on one safe UI line."""

    if not isinstance(value, str):
        return ""
    return " ".join(value.split())[:MAX_PASSWORD_HINT_CHARS]


async def telegram_password_hint(client: Any, GetPasswordRequest: Any) -> str:
    """Read the optional hint without making login depend on hint availability."""

    try:
        password_state = await client(GetPasswordRequest())
    except Exception:
        return ""
    return normalize_telegram_password_hint(getattr(password_state, "hint", ""))


def login_method_for_args(args: argparse.Namespace) -> str:
    """Choose code or QR before Telegram sends any one-time credential."""

    if args.qr:
        return LOGIN_METHOD_QR
    if args.code:
        return LOGIN_METHOD_CODE
    return prompt_choice(
        "Как войти в Telegram на этом компьютере?",
        (
            (LOGIN_METHOD_CODE, "Код Telegram"),
            (LOGIN_METHOD_QR, "QR-код"),
        ),
        terminal_prompts=args.terminal_prompts,
        **({"deadline": args.login_deadline} if hasattr(args, "login_deadline") else {}),
    )


def telegram_login_error(error: Exception, *, stage: str = "login") -> TelegramRuntimeError:
    """Project reviewed SDK identities, never RPC text, request fields or args.

    The same fixed category drives the local page and the host's closed error
    projection. Unknown failures keep their uncertainty: an arbitrary message
    containing PASSWORD_HASH_INVALID must never invite another password submit.
    """
    if isinstance(error, TelegramRuntimeError):
        return error
    current, seen = error, set()
    for _ in range(8):
        if current is None or id(current) in seen:
            break
        seen.add(id(current))
        kind = type(current)
        spec = LOGIN_ERROR_SPECS.get(kind.__name__) if kind.__module__ in {
            "telethon.errors.rpcerrorlist", "telethon.errors.rpcbaseerrors",
        } else None
        if spec:
            code, category, message, next_step = spec
            diagnostic = {"category": category, "stage": stage,
                          "nextStep": next_step, "automaticRetry": False}
            seconds = getattr(current, "seconds", None)
            if code == "TELEGRAM_RATE_LIMITED" and type(seconds) is int and 0 <= seconds <= 86400 * 365:
                diagnostic["retryAfterSeconds"] = seconds
                message += f" Время ожидания: {seconds} с."
            return TelegramRuntimeError(message, code=code, details={"diagnostic": diagnostic})
        current = current.__cause__ or current.__context__
    projected = import_inbox_tools().safe_error(error, sys.modules[__name__], stage=stage)
    message = ("Не удалось связаться с Telegram. Проверьте соединение перед новой попыткой входа."
               if projected.code == "TELEGRAM_NETWORK_UNAVAILABLE" else
               "Telegram не завершил вход. Причина не установлена; проверьте состояние перед новой попыткой.")
    return TelegramRuntimeError(message, code=projected.code or "TELEGRAM_REQUEST_FAILED", details=projected.details)


def require_login_time(deadline: float) -> None:
    if time.monotonic() >= deadline:
        raise TelegramRuntimeError("Время входа в Telegram истекло. Начните вход заново.", code="TELEGRAM_LOGIN_EXPIRED")


async def authorize_with_password(client: Any, args: argparse.Namespace, GetPasswordRequest: Any,
                                  *, deadline: float, cancel_label: str) -> None:
    hint = await telegram_password_hint(client, GetPasswordRequest)
    error_message = ""
    while True:
        require_login_time(deadline)
        password = prompt_value("Пароль 2FA Telegram", hidden=True,
            terminal_prompts=args.terminal_prompts, cancel_label=cancel_label,
            browser_hint=hint, error=error_message, deadline=deadline)
        try:
            require_login_time(deadline)
            await client.sign_in(password=password)
            return
        except Exception as error:
            failure = telegram_login_error(error, stage="password_check")
            if failure.code not in {"TELEGRAM_PASSWORD_INVALID", "TELEGRAM_PASSWORD_CHECK_EXPIRED", "TELEGRAM_PASSWORD_CHANGED"}:
                raise failure from error
            error_message = str(failure)
        finally:
            # A rejected factor never prefills the next page or enters a retry
            # queue. Only a fresh human submission authorizes the next SDK call.
            password = None


async def authorize_with_code_login(
    client: Any,
    args: argparse.Namespace,
    SessionPasswordNeededError: Any,
    GetPasswordRequest: Any,
) -> None:
    deadline = getattr(args, "login_deadline", time.monotonic() + DEFAULT_QR_LOGIN_TIMEOUT_SECONDS)
    error_message = ""
    while True:
        require_login_time(deadline)
        phone = prompt_value("Телефон Telegram с кодом страны", terminal_prompts=args.terminal_prompts,
                             cancel_label="Назад", error=error_message, deadline=deadline)
        try:
            require_login_time(deadline)
            sent = await client.send_code_request(phone)
            break
        except Exception as error:
            failure = telegram_login_error(error, stage="send_code")
            if failure.code in {"TELEGRAM_CODE_UNAVAILABLE", "TELEGRAM_LOGIN_METHOD_UNAVAILABLE"}:
                prompt_choice(str(failure), (("qr", "Войти по QR-коду"),),
                    terminal_prompts=args.terminal_prompts, cancel_label="Отмена", deadline=deadline)
                require_login_time(deadline)
                await authorize_with_qr_login(client, args, SessionPasswordNeededError, GetPasswordRequest)
                return
            if failure.code not in {"TELEGRAM_PHONE_INVALID", "TELEGRAM_PHONE_BANNED", "TELEGRAM_PHONE_UNREGISTERED"}:
                raise failure from error
            error_message = str(failure)
    error_message = ""
    # The human, the original deadline and Telegram's own rate limit bound this
    # loop. An arbitrary local attempt counter must not disconnect a correctable
    # login or show "enter again" on a terminal page with no input control.
    while True:
        require_login_time(deadline)
        code = prompt_value("Код входа Telegram", hidden=True, terminal_prompts=args.terminal_prompts,
                            cancel_label="Назад", error=error_message, deadline=deadline).strip().replace(" ", "")
        try:
            require_login_time(deadline)
            await client.sign_in(phone=phone, code=code, phone_code_hash=sent.phone_code_hash)
            return
        except SessionPasswordNeededError:
            await authorize_with_password(client, args, GetPasswordRequest, deadline=deadline, cancel_label="Назад")
            return
        except Exception as error:
            failure = telegram_login_error(error, stage="code_check")
            if failure.code == "TELEGRAM_CODE_EXPIRED":
                # One explicit native button requests ONE new code. Polling,
                # page reload, a bad code and a network failure never send it.
                prompt_choice("Срок действия кода Telegram истёк. Получить новый код?",
                    (("resend", "Получить новый код"),), terminal_prompts=args.terminal_prompts,
                    cancel_label="Отмена", deadline=deadline)
                require_login_time(deadline)
                try:
                    sent = await client.send_code_request(phone)
                except Exception as send_error:
                    raise telegram_login_error(send_error, stage="send_code") from send_error
                error_message = ""
                continue
            if failure.code != "TELEGRAM_CODE_INVALID":
                raise failure from error
            error_message = str(failure)
        finally:
            code = None


def qr_image_data_url(qrcode_module: Any, url: str) -> str:
    """Render the short-lived Telegram login URL without writing it to disk."""

    qr_image = qrcode_module.QRCode(border=3, box_size=14)
    qr_image.add_data(url)
    qr_image.make(fit=True)
    rendered = qr_image.make_image(fill_color="black", back_color="white")
    buffer = io.BytesIO()
    rendered.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def terminal_qr_ascii(qrcode_module: Any, url: str) -> str:
    qr_image = qrcode_module.QRCode(border=2)
    qr_image.add_data(url)
    qr_image.make(fit=True)
    output = io.StringIO()
    qr_image.print_ascii(out=output, invert=True)
    return output.getvalue()


async def authorize_with_qr_login(
    client: Any,
    args: argparse.Namespace,
    SessionPasswordNeededError: Any,
    GetPasswordRequest: Any,
) -> None:
    qrcode_module = import_qrcode()
    use_browser = not args.terminal_prompts
    deadline = getattr(args, "login_deadline", time.monotonic() + args.qr_timeout)
    qr_login = await client.qr_login()

    while time.monotonic() < deadline:
        expires_in = max(
            1,
            int(qr_login.expires.timestamp() - time.time()),
        )
        if use_browser:
            try:
                ensure_browser_prompt_session().show_qr(
                    image_data_url=qr_image_data_url(qrcode_module, qr_login.url),
                    expires_in=expires_in,
                )
            except BrowserPromptUnavailable:
                use_browser = False
        if not use_browser:
            if not sys.stdin.isatty():
                raise BrowserPromptUnavailable(
                    "The local browser login page is unavailable and no visible terminal is attached."
                )
            print(terminal_qr_ascii(qrcode_module, qr_login.url))
            print("Telegram: Настройки → Устройства → Подключить устройство")

        wait_for = min(
            max(1, expires_in - 2),
            max(1, args.qr_refresh_seconds),
            max(1, int(deadline - time.monotonic())),
        )
        try:
            await asyncio.wait_for(qr_login.wait(), timeout=wait_for)
            if BROWSER_PROMPT_SESSION is not None:
                BROWSER_PROMPT_SESSION.clear_qr()
            return
        except SessionPasswordNeededError:
            if BROWSER_PROMPT_SESSION is not None:
                BROWSER_PROMPT_SESSION.clear_qr()
            await authorize_with_password(client, args, GetPasswordRequest, deadline=deadline,
                                          cancel_label="Назад" if not args.qr else "Отмена")
            return
        except asyncio.TimeoutError:
            if time.monotonic() >= deadline:
                break
            await qr_login.recreate()
        except Exception as error:
            failure = telegram_login_error(error, stage="qr_check")
            if failure.code not in {"TELEGRAM_QR_EXPIRED", "TELEGRAM_QR_INVALID"}:
                raise failure from error
            # A conclusive rejected/expired token can be replaced in this same
            # page by an explicit button. A timeout/unknown acceptance cannot.
            prompt_choice("QR-код Telegram истёк или отклонён. Показать новый QR-код?",
                (("refresh", "Показать новый QR-код"),), terminal_prompts=args.terminal_prompts,
                cancel_label="Отмена", deadline=deadline)
            require_login_time(deadline)
            await qr_login.recreate()

    raise TelegramRuntimeError(
        "Время входа по QR истекло. Запустите login ещё раз и отсканируйте новый код.", code="TELEGRAM_QR_EXPIRED"
    )


async def command_login_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    # Back/correction shares the first deadline; no new QR or factor grants a
    # fresh window. The host's outer signed-process deadline remains independent.
    args.login_deadline = time.monotonic() + getattr(args, "qr_timeout", DEFAULT_QR_LOGIN_TIMEOUT_SECONDS)
    _, SessionPasswordNeededError, GetPasswordRequest = import_telethon()
    client = build_client(args, identity)
    try:
        await client.connect()
        if not await client.is_user_authorized():
            while True:
                require_login_time(args.login_deadline)
                method = login_method_for_args(args)
                try:
                    if method == LOGIN_METHOD_QR:
                        await authorize_with_qr_login(
                            client,
                            args,
                            SessionPasswordNeededError,
                            GetPasswordRequest,
                        )
                    else:
                        await authorize_with_code_login(
                            client,
                            args,
                            SessionPasswordNeededError,
                            GetPasswordRequest,
                        )
                    break
                except PromptCancelled:
                    if args.qr or args.code:
                        raise
                    continue
        if not await client.is_user_authorized():
            raise TelegramRuntimeError("Telegram не подтвердил вход. Проверьте состояние сессии перед новой попыткой.",
                                       code="TELEGRAM_SESSION_UNAVAILABLE")
        me = await client.get_me()
        session_file = session_path(identity).with_suffix(".session")
        if session_file.exists() and os.name == "posix":
            session_file.chmod(0o600)
        if BROWSER_PROMPT_SESSION is not None:
            BROWSER_PROMPT_SESSION.finish(
                title="Telegram подключён",
                message="Личная авторизация сохранена. Можно закрыть вкладку и вернуться в Codex.",
            )
            await asyncio.sleep(0.7)
        return {"authorized": True, "userId": me.id, "username": me.username}
    except PromptCancelled as error:
        raise TelegramRuntimeError("Вход в Telegram отменён.", code="TELEGRAM_LOGIN_CANCELLED") from error
    except TelegramRuntimeError:
        raise
    except Exception as error:
        # Telethon exceptions may contain transport or RPC details that are not
        # part of the agent-visible contract. Keep the local UI actionable while
        # returning only a stable, secret-free category to Codex.
        raise telegram_login_error(error) from error
    finally:
        # Cleanup cannot replace the checked password/limit refusal, nor undo
        # a positively verified authorization. No raw disconnect error escapes.
        with contextlib.suppress(Exception):
            await client.disconnect()


def bounded_string(value: Any, limit: int) -> tuple[str, bool]:
    """Return a JSON-safe bounded string without leaking object structure."""

    if value is None:
        text = ""
    elif isinstance(value, str):
        text = value
    else:
        text = str(value)
    return text[:limit], len(text) > limit


def optional_bounded_string(value: Any, limit: int) -> str | None:
    if value is None:
        return None
    text, _ = bounded_string(value, limit)
    return text or None


def public_entity(entity: Any) -> dict[str, Any]:
    """Allowlist the public identity fields used by the CLI JSON contract.

    Telethon entities also contain phone numbers, access hashes and raw peer
    structures. Reading individual known scalar attributes instead of dumping
    the MTProto object keeps all of that state outside agent-visible output.
    """

    raw_id = getattr(entity, "id", None)
    entity_id = raw_id if isinstance(raw_id, int) and not isinstance(raw_id, bool) else None
    title = (
        optional_bounded_string(getattr(entity, "title", None), MAX_ENTITY_TITLE_CHARS)
        or optional_bounded_string(
            " ".join(
                filter(
                    None,
                    [
                        optional_bounded_string(
                            getattr(entity, "first_name", None),
                            MAX_ENTITY_TITLE_CHARS,
                        ),
                        optional_bounded_string(
                            getattr(entity, "last_name", None),
                            MAX_ENTITY_TITLE_CHARS,
                        ),
                    ],
                )
            ),
            MAX_ENTITY_TITLE_CHARS,
        )
        or optional_bounded_string(
            getattr(entity, "username", None),
            MAX_ENTITY_TITLE_CHARS,
        )
    )
    result = {
        "id": entity_id,
        "title": title,
        "username": optional_bounded_string(
            getattr(entity, "username", None),
            MAX_ENTITY_USERNAME_CHARS,
        ),
    }
    last_activity = public_last_activity(getattr(entity, "status", None))
    if last_activity is not None:
        result["lastActivity"] = last_activity
    return result


def normalize_member_query(value: Any) -> str:
    """Normalize one optional Telegram-side member search without echoing it.

    Telegram accepts a free-text name or username query. Bounding the normalized
    value before the provider call keeps both the request and the returned JSON
    predictable while still allowing ordinary human names and ``@username``.
    """

    if value is None:
        return ""
    if not isinstance(value, str):
        raise TelegramRuntimeError("Member search query must be text.")
    normalized = unicodedata.normalize("NFKC", value).strip()
    if not normalized:
        raise TelegramRuntimeError("Member search query cannot be empty.")
    if len(normalized) > MAX_MEMBER_QUERY_CHARS:
        raise TelegramRuntimeError(
            f"Member search query exceeds {MAX_MEMBER_QUERY_CHARS} characters."
        )
    return normalized


def normalize_message_search_query(value: Any) -> str:
    """Normalize one bounded server-side message search query.

    Global search reaches every cloud chat visible to the personal Telegram
    session, so an accidental empty or unbounded query would have a much wider
    scope than exact-chat search. Reusing this guard for both modes keeps their
    semantics aligned while preserving ordinary spaces and human text.
    """

    if not isinstance(value, str):
        raise TelegramRuntimeError("Message search query must be text.")
    normalized = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip()
    if not normalized:
        raise TelegramRuntimeError("Message search query cannot be empty.")
    if len(normalized) > MAX_SEARCH_QUERY_CHARS:
        raise TelegramRuntimeError(
            f"Message search query exceeds {MAX_SEARCH_QUERY_CHARS} characters."
        )
    return normalized


def global_search_query_digest(query: str) -> str:
    """Bind an opaque continuation token to one normalized search query."""

    return hashlib.sha256(query.encode("utf-8")).hexdigest()


def encode_global_search_cursor(query: str, cursor: GlobalSearchCursor) -> str:
    """Encode safe provider offsets without exposing an MTProto input peer."""

    if (
        cursor.seen < 1
        or cursor.seen > MAX_GLOBAL_SEARCH_CURSOR_RESULTS
        or cursor.offset_peer_id is None
        or cursor.offset_peer_id == 0
        or cursor.offset_id < 1
    ):
        raise TelegramRuntimeError("Telegram global search cursor state is invalid.")
    payload = {
        "offsetId": cursor.offset_id,
        "offsetPeerId": cursor.offset_peer_id,
        "offsetRate": cursor.offset_rate,
        "queryDigest": global_search_query_digest(query),
        "seen": cursor.seen,
        "v": 1,
    }
    encoded = base64.urlsafe_b64encode(
        json.dumps(
            payload,
            ensure_ascii=True,
            separators=(",", ":"),
            sort_keys=True,
        ).encode("ascii")
    ).decode("ascii").rstrip("=")
    if len(encoded) > MAX_GLOBAL_SEARCH_CURSOR_CHARS:
        raise TelegramRuntimeError("Telegram global search cursor is too large.")
    return encoded


def decode_global_search_cursor(query: str, value: Any) -> GlobalSearchCursor:
    """Validate a continuation token before it reaches Telegram or the cache."""

    if value in (None, ""):
        return GlobalSearchCursor()
    if (
        not isinstance(value, str)
        or len(value) > MAX_GLOBAL_SEARCH_CURSOR_CHARS
        or not re.fullmatch(r"[A-Za-z0-9_-]+", value)
    ):
        raise TelegramRuntimeError("Telegram global search cursor is invalid.")
    try:
        padding = "=" * (-len(value) % 4)
        payload = json.loads(
            base64.b64decode(
                value + padding,
                altchars=b"-_",
                validate=True,
            ).decode("ascii")
        )
    except (UnicodeError, ValueError, json.JSONDecodeError) as error:
        raise TelegramRuntimeError("Telegram global search cursor is invalid.") from error
    if not isinstance(payload, dict) or set(payload) != {
        "offsetId",
        "offsetPeerId",
        "offsetRate",
        "queryDigest",
        "seen",
        "v",
    }:
        raise TelegramRuntimeError("Telegram global search cursor is invalid.")

    def bounded_integer(key: str, minimum: int, maximum: int) -> int:
        item = payload.get(key)
        if (
            not isinstance(item, int)
            or isinstance(item, bool)
            or item < minimum
            or item > maximum
        ):
            raise TelegramRuntimeError("Telegram global search cursor is invalid.")
        return item

    if (
        not isinstance(payload.get("v"), int)
        or isinstance(payload.get("v"), bool)
        or payload.get("v") != 1
        or not secrets.compare_digest(
            str(payload.get("queryDigest") or ""),
            global_search_query_digest(query),
        )
    ):
        raise TelegramRuntimeError(
            "Telegram global search cursor does not belong to this query. Start from the first page."
        )
    offset_peer_id = bounded_integer(
        "offsetPeerId",
        -(1 << 63) + 1,
        (1 << 63) - 1,
    )
    if offset_peer_id == 0:
        raise TelegramRuntimeError("Telegram global search cursor is invalid.")
    return GlobalSearchCursor(
        seen=bounded_integer("seen", 1, MAX_GLOBAL_SEARCH_CURSOR_RESULTS),
        offset_rate=bounded_integer("offsetRate", 0, (1 << 63) - 1),
        offset_peer_id=offset_peer_id,
        offset_id=bounded_integer("offsetId", 1, (1 << 63) - 1),
    )


def search_context_radius(args: argparse.Namespace) -> int:
    """Validate optional bounded context expansion for a message search.

    ``argparse`` enforces this for ordinary CLI calls, but tests and future
    in-process callers may construct a namespace directly. Keeping the same
    checks beside the provider operation prevents those paths from silently
    creating a much larger account-wide history read.
    """

    value = getattr(args, "context", 0)
    if (
        not isinstance(value, int)
        or isinstance(value, bool)
        or value < 0
        or value > MAX_SEARCH_CONTEXT_RADIUS
    ):
        raise TelegramRuntimeError(
            f"Search context must be an integer from 0 to {MAX_SEARCH_CONTEXT_RADIUS}."
        )
    if value and args.limit > MAX_SEARCH_CONTEXT_RESULTS:
        raise TelegramRuntimeError(
            f"Search with context supports --limit 1..{MAX_SEARCH_CONTEXT_RESULTS}."
        )
    return value


def public_participant(user: Any, audience: str) -> dict[str, Any]:
    """Serialize one group member or channel subscriber through an allowlist.

    ``get_participants`` attaches a raw participant object to every Telethon
    ``User``. That object can contain inviter ids, rights and other MTProto
    details, so only a coarse role is derived from its constructor name. Phone,
    access hash and the raw participant object never enter agent-visible JSON.
    """

    participant = getattr(user, "participant", None)
    participant_type = type(participant).__name__ if participant is not None else ""
    if participant_type in {"ChannelParticipantCreator", "ChatParticipantCreator"}:
        role = "owner"
    elif participant_type in {"ChannelParticipantAdmin", "ChatParticipantAdmin"}:
        role = "admin"
    else:
        role = "subscriber" if audience == "subscribers" else "member"
    return {
        **public_entity(user),
        "role": role,
        "isBot": bool(getattr(user, "bot", False)),
    }


def nonnegative_integer(value: Any) -> int | None:
    """Return a safe provider count without accepting booleans or sentinels."""

    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def participant_access_reason(error: Exception) -> str | None:
    """Map known Telegram access failures without exposing raw RPC details."""

    reasons = {
        "ChatAdminRequiredError": "hidden_or_admin_required",
        "ChannelPrivateError": "not_joined_or_private",
        "UserNotParticipantError": "not_joined_or_private",
        "ChannelInvalidError": "chat_unavailable",
        "ChannelMonoforumUnsupportedError": "unsupported_chat",
    }
    return reasons.get(type(error).__name__)


def telegram_status_timestamp(value: Any) -> str | None:
    """Serialize only a real Telegram timestamp as normalized UTC ISO 8601."""

    if isinstance(value, datetime):
        timestamp = value
        if timestamp.tzinfo is None:
            timestamp = timestamp.replace(tzinfo=timezone.utc)
    elif isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        try:
            timestamp = datetime.fromtimestamp(value, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    else:
        return None
    return timestamp.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def public_last_activity(status: Any) -> dict[str, Any] | None:
    """Map Telegram's privacy-aware status union to a small safe contract.

    Telegram itself decides whether a precise timestamp is visible. Exact
    online/offline values are preserved only when present; privacy-obscured
    variants remain coarse categories and are never converted into guessed
    dates. Unknown future constructors fail closed by returning no field.
    """

    if status is None:
        return None
    status_type = status.__class__.__name__
    if status_type == "UserStatusOnline":
        result: dict[str, Any] = {"kind": "online", "exact": True}
        expires_at = telegram_status_timestamp(getattr(status, "expires", None))
        if expires_at is not None:
            result["expiresAt"] = expires_at
        return result
    if status_type == "UserStatusOffline":
        last_seen_at = telegram_status_timestamp(getattr(status, "was_online", None))
        if last_seen_at is None:
            return {"kind": "unknown", "exact": False}
        return {"kind": "offline", "exact": True, "lastSeenAt": last_seen_at}
    coarse_statuses = {
        "UserStatusRecently": "recently",
        "UserStatusLastWeek": "last_week",
        "UserStatusLastMonth": "last_month",
    }
    if status_type in coarse_statuses:
        return {"kind": coarse_statuses[status_type], "exact": False}
    if status_type == "UserStatusEmpty":
        return {"kind": "unknown", "exact": False}
    return None


def utf16_slice(text: str, offset: int, length: int) -> str:
    """Slice Telegram entity offsets, which are measured in UTF-16 units."""

    encoded = text.encode("utf-16-le", errors="surrogatepass")
    start = min(offset * 2, len(encoded))
    end = min((offset + length) * 2, len(encoded))
    return encoded[start:end].decode("utf-16-le", errors="replace")


def public_link_entities(
    text: str,
    entities: Any,
) -> tuple[list[dict[str, Any]], bool]:
    """Normalize only URL-bearing Telegram entities.

    The class-name allowlist is intentionally narrow. Other MTProto entity
    variants may carry mentions, custom emoji document ids or future fields
    that are not part of this read-only contract.
    """

    if not isinstance(entities, (list, tuple)):
        return [], False

    result: list[dict[str, Any]] = []
    supported_seen = 0
    for entity in entities:
        class_name = type(entity).__name__
        if class_name not in {"MessageEntityUrl", "MessageEntityTextUrl"}:
            continue
        supported_seen += 1
        if len(result) >= MAX_LINK_ENTITIES:
            continue

        offset = getattr(entity, "offset", None)
        length = getattr(entity, "length", None)
        if (
            not isinstance(offset, int)
            or isinstance(offset, bool)
            or not isinstance(length, int)
            or isinstance(length, bool)
            or offset < 0
            or length <= 0
        ):
            continue

        entity_text, text_truncated = bounded_string(
            utf16_slice(text, offset, length),
            MAX_LINK_TEXT_CHARS,
        )
        raw_url = (
            entity_text
            if class_name == "MessageEntityUrl"
            else getattr(entity, "url", None)
        )
        if not isinstance(raw_url, str) or not raw_url:
            continue
        url, url_truncated = bounded_string(raw_url, MAX_LINK_URL_CHARS)
        result.append({
            "type": "url" if class_name == "MessageEntityUrl" else "text_url",
            "offset": offset,
            "length": length,
            "text": entity_text,
            "url": url,
            "textTruncated": text_truncated,
            "urlTruncated": url_truncated,
        })

    return result, supported_seen > len(result)


async def optional_message_entity(message: Any, attribute: str, getter_name: str) -> Any | None:
    """Resolve sender/chat best-effort without exposing Telegram diagnostics."""

    entity = getattr(message, attribute, None)
    if entity is not None:
        return entity
    getter = getattr(message, getter_name, None)
    if not callable(getter):
        return None
    try:
        return await getter()
    except Exception:
        # Missing/deleted peers must not make an otherwise readable message
        # fail, and raw RPC diagnostics do not belong in normalized output.
        return None


async def public_reply_context(
    message: Any,
    current_chat: Any | None,
) -> dict[str, Any] | None:
    """Resolve one direct reply only; never recurse into the quoted message."""

    reply_header = getattr(message, "reply_to", None)
    reply_message_id = getattr(message, "reply_to_msg_id", None)
    if reply_message_id is None and reply_header is not None:
        reply_message_id = getattr(reply_header, "reply_to_msg_id", None)
    if (
        not isinstance(reply_message_id, int)
        or isinstance(reply_message_id, bool)
        or reply_message_id <= 0
    ):
        return None

    quote_text, quote_text_truncated = bounded_string(
        getattr(reply_header, "quote_text", None),
        MAX_REPLY_TEXT_CHARS,
    )
    quote_entities, quote_entities_truncated = public_link_entities(
        quote_text,
        getattr(reply_header, "quote_entities", None),
    )

    reply_message = None
    get_reply_message = getattr(message, "get_reply_message", None)
    if callable(get_reply_message):
        try:
            reply_message = await get_reply_message()
        except Exception:
            # A deleted message, an inaccessible cross-chat reply and a
            # transient MTProto lookup failure intentionally collapse to the
            # same non-sensitive unavailable state.
            reply_message = None

    if reply_message is None:
        return {
            "messageId": reply_message_id,
            "unavailable": True,
            "author": None,
            "chat": (
                None
                if getattr(reply_header, "reply_to_peer_id", None) is not None
                else (
                    public_entity(current_chat)
                    if current_chat is not None
                    else None
                )
            ),
            "text": quote_text,
            "textTruncated": quote_text_truncated,
            "linkEntities": quote_entities,
            "linkEntitiesTruncated": quote_entities_truncated,
            "quoteText": quote_text or None,
            "quoteTextTruncated": quote_text_truncated,
            "quoteLinkEntities": quote_entities,
            "quoteLinkEntitiesTruncated": quote_entities_truncated,
        }

    sender = await optional_message_entity(reply_message, "sender", "get_sender")
    reply_chat = await optional_message_entity(reply_message, "chat", "get_chat")
    if reply_chat is None and getattr(reply_header, "reply_to_peer_id", None) is None:
        reply_chat = current_chat

    reply_text, reply_text_truncated = bounded_string(
        getattr(reply_message, "message", None),
        MAX_REPLY_TEXT_CHARS,
    )
    reply_entities, reply_entities_truncated = public_link_entities(
        reply_text,
        getattr(reply_message, "entities", None),
    )
    return {
        "messageId": reply_message_id,
        "unavailable": False,
        "author": public_entity(sender) if sender is not None else None,
        "chat": public_entity(reply_chat) if reply_chat is not None else None,
        "text": reply_text,
        "textTruncated": reply_text_truncated,
        "linkEntities": reply_entities,
        "linkEntitiesTruncated": reply_entities_truncated,
        "quoteText": quote_text or None,
        "quoteTextTruncated": quote_text_truncated,
        "quoteLinkEntities": quote_entities,
        "quoteLinkEntitiesTruncated": quote_entities_truncated,
    }


def public_reaction(reaction: Any) -> dict[str, Any] | None:
    """Project only known reaction identities, never raw TL dictionaries.

    Custom emoji document IDs are public identities, not file references; use
    decimal strings so JavaScript consumers do not round Telegram's int64 IDs.
    Unknown future constructors remain unavailable instead of being mistaken
    for an empty emoji or leaking newly introduced fields.
    """

    kind = type(reaction).__name__
    if kind == "ReactionEmoji":
        emoji = getattr(reaction, "emoticon", None)
        if isinstance(emoji, str) and 0 < len(emoji) <= MAX_REACTION_EMOJI_CHARS:
            return {"type": "emoji", "emoji": emoji}
    elif kind == "ReactionCustomEmoji":
        document_id = nonnegative_integer(getattr(reaction, "document_id", None))
        if document_id is not None and 0 < document_id < 2**63:
            return {"type": "custom_emoji", "documentId": str(document_id)}
    elif kind == "ReactionPaid":
        return {"type": "paid"}
    return None


def public_reaction_peer(peer: Any, message: Any) -> dict[str, Any] | None:
    """Expose a typed marked peer ID and only already-loaded public names.

    The recent list can contain users, chats or channels. Never guess its type
    from a bare numeric ID, fetch an unrelated profile, or dump access hashes.
    Telethon hydrates response entities into the message's local dictionary;
    names absent from that snapshot stay null without extra network calls.
    """

    peer_kind = {
        "PeerUser": ("user", "user_id"),
        "PeerChat": ("chat", "chat_id"),
        "PeerChannel": ("channel", "channel_id"),
    }.get(type(peer).__name__)
    if peer_kind is None:
        return None
    kind, id_field = peer_kind
    peer_id = nonnegative_integer(getattr(peer, id_field, None))
    if peer_id is None or not 0 < peer_id < 2**63:
        return None
    marked_id = peer_id if kind == "user" else (
        -peer_id if kind == "chat" else -(1_000_000_000_000 + peer_id)
    )
    entities = getattr(message, "_entities", None)
    entity = entities.get(marked_id) if isinstance(entities, dict) else None
    identity = public_entity(entity) if entity is not None else {}
    return {"id": marked_id, "type": kind,
            "title": identity.get("title"), "username": identity.get("username")}


def public_message_reactions(message: Any) -> dict[str, Any] | None:
    """Preserve Telegram's reaction snapshot through every message read path.

    ``min`` snapshots contain aggregate counts but omit our own selection.
    ``recent_reactions`` is only a provider sample, even when every returned row
    fits our cap; can_see_list is a permission, not proof of list completeness.
    Malformed/unsupported rows make coverage partial rather than proving that
    nobody reacted. This projection performs no reads, receipts or mutations.
    """

    snapshot = getattr(message, "reactions", None)
    if snapshot is None:
        # Telegram omitted this metadata. Preserve that distinction from an
        # explicit empty MessageReactions.results snapshot.
        return None
    raw_results = getattr(snapshot, "results", None)
    results_available = isinstance(raw_results, (list, tuple))
    raw_results = raw_results if results_available else ()
    complete = results_available and len(raw_results) <= MAX_REACTION_TYPES
    is_min = bool(getattr(snapshot, "min", False))
    results = []
    for row in raw_results[:MAX_REACTION_TYPES]:
        reaction = public_reaction(getattr(row, "reaction", None))
        count = nonnegative_integer(getattr(row, "count", None))
        if reaction is None or count is None or count >= 2**31:
            complete = False
            continue
        raw_chosen_order = getattr(row, "chosen_order", None)
        chosen_order = nonnegative_integer(raw_chosen_order)
        if chosen_order is not None and chosen_order >= 2**31:
            chosen_order = None
        # chosen_order=0 is a valid selection, so truthiness would lose the
        # first reaction. Missing selection in min data must remain unknown.
        selection_unknown = is_min or (raw_chosen_order is not None and chosen_order is None)
        results.append({**reaction, "count": count,
                        "chosen": None if selection_unknown else (chosen_order is not None),
                        "chosenOrder": None if is_min else chosen_order})

    raw_recent = getattr(snapshot, "recent_reactions", None)
    recent_available = isinstance(raw_recent, (list, tuple))
    recent_truncated = recent_available and len(raw_recent) > MAX_RECENT_REACTIONS
    raw_recent = raw_recent if recent_available else ()
    recent = []
    for row in raw_recent[:MAX_RECENT_REACTIONS]:
        reaction = public_reaction(getattr(row, "reaction", None))
        peer = public_reaction_peer(getattr(row, "peer_id", None), message)
        if reaction is None or peer is None:
            recent_truncated = True
            continue
        date = getattr(row, "date", None)
        recent.append({"peer": peer, "reaction": reaction,
                       "date": date.isoformat() if isinstance(date, datetime) else None,
                       "my": bool(getattr(row, "my", False)),
                       "unread": bool(getattr(row, "unread", False))})
    return {"results": results,
            "totalCount": sum(row["count"] for row in results) if complete else None,
            "complete": complete, "min": is_min,
            "canSeeList": bool(getattr(snapshot, "can_see_list", False)),
            "asTags": bool(getattr(snapshot, "reactions_as_tags", False)),
            "recent": recent, "recentComplete": False,
            "recentTruncated": recent_truncated}


def public_message(
    message: Any,
    *,
    reply_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sender = getattr(message, "sender", None)
    text, text_truncated = bounded_string(
        getattr(message, "message", None),
        MAX_READ_TEXT_CHARS,
    )
    link_entities, link_entities_truncated = public_link_entities(
        text,
        getattr(message, "entities", None),
    )
    raw_file_size = getattr(getattr(message, "file", None), "size", None)
    file_size = (
        raw_file_size
        if isinstance(raw_file_size, int)
        and not isinstance(raw_file_size, bool)
        and raw_file_size >= 0
        else None
    )
    # Telegram includes the channel-post counter in the message snapshot.
    # Project it without getMessagesViews/increment or any other extra RPC:
    # inspecting a post must not register a view. Missing/invalid metadata is
    # unknown, whereas an explicit zero is meaningful. TL int is signed int32;
    # reject booleans, coercions and out-of-range values instead of guessing.
    views = nonnegative_integer(getattr(message, "views", None))
    if views is not None and views >= 2**31:
        views = None
    # All of these fields belong to the already fetched message. Do not issue
    # stats/history/reaction-list calls or register a view to fill absent data.
    def counter(value):
        count = nonnegative_integer(value)
        return count if count is not None and count < 2**31 else None

    replies = getattr(message, "replies", None)
    reply_count = counter(getattr(replies, "replies", None))
    grouped_id = getattr(message, "grouped_id", None)
    grouped_id = (str(grouped_id) if type(grouped_id) is int and grouped_id != 0
                  and -(2**63) <= grouped_id < 2**63 else None)
    return {
        "id": message.id,
        "date": message.date.isoformat() if message.date else None,
        "outgoing": bool(message.out),
        "sender": public_entity(sender) if sender else None,
        "text": text,
        "textTruncated": text_truncated,
        "hasMedia": message.media is not None,
        "mediaType": message_media_type(message),
        # Stickers are Telegram documents. Keep the existing document kind for
        # filters and clients, and expose the more specific provider attribute.
        **({"isSticker": True} if getattr(message, "sticker", None) else {}),
        "threadId": message_thread_id(message),
        "fileName": optional_bounded_string(
            getattr(getattr(message, "file", None), "name", None),
            MAX_FILE_NAME_CHARS,
        ),
        "fileSize": file_size,
        "linkEntities": link_entities,
        "linkEntitiesTruncated": link_entities_truncated,
        "replyContext": reply_context,
        "views": views,
        "forwards": counter(getattr(message, "forwards", None)),
        "replyCount": reply_count,
        "commentsCount": reply_count if getattr(replies, "comments", None) is True else None,
        "groupedId": grouped_id,
        "reactions": public_message_reactions(message),
    }


async def public_messages(
    messages: list[Any],
    current_chat: Any | None,
    *,
    include_chat: bool = False,
) -> list[dict[str, Any]]:
    """Serialize a bounded page while limiting peer and reply lookups.

    Exact-chat reads already know their chat once. A global Telegram search
    returns messages from different peers, so that mode resolves and emits an
    allowlisted chat independently for every result. Raw peers and access
    hashes remain outside the public payload in both modes.
    """

    semaphore = asyncio.Semaphore(MAX_REPLY_RESOLUTION_CONCURRENCY)

    async def serialize(message: Any) -> dict[str, Any]:
        async with semaphore:
            message_chat = current_chat
            if include_chat or message_chat is None:
                resolved_chat = await optional_message_entity(
                    message,
                    "chat",
                    "get_chat",
                )
                if resolved_chat is not None:
                    message_chat = resolved_chat
            reply_context = await public_reply_context(message, message_chat)
        result = public_message(message, reply_context=reply_context)
        result["link"] = message_link(message_chat, message.id) if message_chat is not None else None
        if include_chat:
            result["chat"] = (
                public_entity(message_chat) if message_chat is not None else None
            )
        return result

    return list(await asyncio.gather(*(serialize(message) for message in messages)))


async def public_search_context(
    client: Any,
    match: Any,
    radius: int,
    *,
    chat: Any | None = None,
) -> dict[str, Any]:
    """Read one chronological, bounded window around an exact search hit.

    Message ids are scoped to a Telegram peer. The chat attached to the search
    result is therefore resolved before history calls, and raw peer/access-hash
    data never enters the result. ``offset_id`` and reverse ``min_id`` are both
    exclusive, so the match can be inserted exactly once between the two pages.

    A provider failure on one side does not discard the successful search hit or
    the other side of its context. Instead the per-hit coverage remains explicit
    and contains only stable safe reasons, never raw RPC diagnostics.
    """

    if chat is None:
        chat = await optional_message_entity(match, "chat", "get_chat")
    requested = radius
    if chat is None:
        return {
            "available": False,
            "messages": [],
            "matchIndex": None,
            "coverage": {
                "requestedBefore": requested,
                "returnedBefore": 0,
                "requestedAfter": requested,
                "returnedAfter": 0,
                "historyStartReached": None,
                "historyEndReached": None,
                "complete": False,
                "incompleteReasons": ["chat_unavailable"],
            },
        }

    before: list[Any] = []
    after: list[Any] = []
    before_complete = True
    after_complete = True
    def validate_window(rows: list[Any], *, older: bool) -> None:
        # Grouping uses numeric IDs only after proving their peer namespace.
        # A foreign or out-of-window row must never become quoted context for
        # this hit, even when the provider returned an otherwise usable page.
        peer_key = search_message_key(match, chat)[:-1]
        if len(rows) > requested or any(
            type(item.id) is not int or item.id <= 0
            or search_message_key(item, chat)[:-1] != peer_key
            or (item.id >= match.id if older else item.id <= match.id)
            for item in rows
        ):
            raise TelegramRuntimeError("Telegram context does not belong to the selected message window.")
    try:
        # Default history order is newest-to-oldest. Reverse the bounded page
        # locally so the final context reads naturally from oldest to newest.
        before = [
            item
            async for item in client.iter_messages(
                chat,
                limit=requested,
                offset_id=match.id,
            )
        ]
        validate_window(before, older=True)
        before.reverse()
    except Exception:
        before = []
        before_complete = False

    try:
        # In reverse mode ``min_id`` is the exclusive lower boundary, so this
        # yields the first newer messages in chronological order.
        after = [
            item
            async for item in client.iter_messages(
                chat,
                limit=requested,
                min_id=match.id,
                reverse=True,
            )
        ]
        validate_window(after, older=False)
    except Exception:
        after = []
        after_complete = False

    chronological = [*before, match, *after]
    messages = await public_messages(chronological, chat)
    match_index = len(before)
    for index, message in enumerate(messages):
        message["isMatch"] = index == match_index

    incomplete_reasons = []
    if not before_complete:
        incomplete_reasons.append("before_unavailable")
    if not after_complete:
        incomplete_reasons.append("after_unavailable")
    return {
        "available": True,
        "messages": messages,
        "matchIndex": match_index,
        "coverage": {
            "requestedBefore": requested,
            "returnedBefore": len(before),
            "requestedAfter": requested,
            "returnedAfter": len(after),
            "historyStartReached": before_complete and len(before) < requested,
            "historyEndReached": after_complete and len(after) < requested,
            "complete": before_complete and after_complete,
            "incompleteReasons": incomplete_reasons,
        },
    }


async def attach_search_contexts(
    client: Any,
    raw_messages: list[Any],
    messages: list[dict[str, Any]],
    radius: int,
    *,
    chats: list[Any] | None = None,
) -> dict[str, Any] | None:
    """Merge overlapping windows without merging independent peer ID spaces.

    Search hits keep small references and their own per-side coverage. History
    bytes occur once in the grouped result, including transitive overlaps (A
    touches B, B touches C). Exact ``read`` keeps its original single window.
    No permanent message index is created and history requests remain sequential.
    """

    if radius == 0:
        return None
    complete = True
    available = 0
    groups = []
    contexts = []
    # Sequential history calls are deliberate. One global search may span many
    # peers, and a burst of concurrent GetHistory requests is more likely to hit
    # Telegram flood controls while providing no useful latency guarantee.
    for index, (raw_message, message) in enumerate(zip(raw_messages, messages, strict=True)):
        chat = chats[index] if chats is not None else await optional_message_entity(raw_message, "chat", "get_chat")
        context = await public_search_context(client, raw_message, radius, chat=chat)
        contexts.append(context)
        message["context"] = {"available": context["available"], "groupIndex": None,
                              "matchIndex": None, "coverage": context["coverage"]}
        if context["available"]:
            available += 1
        if not context["coverage"]["complete"]:
            complete = False
        if not context["available"]:
            continue
        peer_key = search_message_key(raw_message, chat)[:-1]
        rows = {row["id"]: row for row in context["messages"]}
        overlaps = [group for group in groups
                    if group["peerKey"] == peer_key and rows.keys() & group["rows"].keys()]
        group = {"peerKey": peer_key, "chat": public_entity(chat), "rows": rows, "hits": [index]}
        for previous in overlaps:
            # The newest serialization wins if history changed between bounded
            # reads; snapshotStable=false still applies to the entire search.
            group["rows"] = {**previous["rows"], **group["rows"]}
            group["hits"].extend(previous["hits"])
            groups.remove(previous)
        groups.append(group)
    public_groups = []
    for group_index, group in enumerate(groups):
        match_ids = {messages[index]["id"] for index in group["hits"]}
        rows = [dict(row, isMatch=row["id"] in match_ids)
                for _, row in sorted(group["rows"].items())]
        positions = {row["id"]: index for index, row in enumerate(rows)}
        reasons = sorted({reason for index in group["hits"]
                          for reason in contexts[index]["coverage"]["incompleteReasons"]})
        public_groups.append({"chat": group["chat"], "messages": rows,
                              "matchIds": sorted(match_ids),
                              "coverage": {"complete": not reasons, "incompleteReasons": reasons}})
        for index in group["hits"]:
            messages[index]["context"].update(groupIndex=group_index,
                                               matchIndex=positions[messages[index]["id"]])
    return {
        "radius": radius,
        "attempted": len(messages),
        "available": available,
        "complete": complete,
        "groups": public_groups,
    }


def search_message_key(message: Any, chat: Any | None = None) -> tuple:
    """Keep Telegram's independent peer namespaces when deduplicating results."""

    peer = getattr(message, "peer_id", None)
    if isinstance(peer, int) and not isinstance(peer, bool):
        return ("marked_peer", peer, message.id)
    for kind, field in (("channel", "channel_id"), ("group", "chat_id"), ("user", "user_id")):
        value = getattr(peer, field, None)
        if isinstance(value, int) and not isinstance(value, bool):
            return (kind, value, message.id)
    chat = chat or getattr(message, "chat", None)
    if chat is None or not isinstance(getattr(chat, "id", None), int):
        raise TelegramRuntimeError("Search result chat identity is unavailable.")
    return (type(chat).__name__, chat.id, message.id)


async def fetch_global_search_page(
    client: Any,
    query: str,
    limit: int,
    cursor_token: str | None,
    filters: dict[str, Any] | None = None,
    *,
    require_exhaustion: bool = False,
) -> dict[str, Any]:
    """Fetch one resumable provider page without replaying earlier results.

    Telegram's ``messages.searchGlobal`` continuation consists of an offset
    rate, input peer and message id. Only the marked safe peer id is serialized
    into our opaque token; Telethon resolves its private access hash from the
    existing local session on the next invocation.
    """

    (
        SearchGlobalRequest,
        InputMessagesFilterEmpty,
        InputPeerEmpty,
        MessageEmpty,
        telethon_utils,
    ) = import_telethon_global_search()
    cursor_key = query
    if filters is not None:
        cursor_key = json.dumps({"query": query, **filters["public"]}, sort_keys=True, separators=(",", ":"))
    cursor = decode_global_search_cursor(cursor_key, cursor_token)
    cursor_budget = MAX_GLOBAL_SEARCH_CURSOR_RESULTS - cursor.seen
    if cursor_budget <= 0:
        raise TelegramRuntimeError(
            "Telegram global search cursor reached its bounded result ceiling. Narrow the query."
        )
    effective_limit = min(limit, cursor_budget)
    if cursor.offset_peer_id is None:
        offset_peer = InputPeerEmpty()
    else:
        try:
            offset_peer = await client.get_input_entity(cursor.offset_peer_id)
        except Exception as error:
            raise TelegramRuntimeError(
                "Telegram global search cursor can no longer resolve its chat. Start from the first page."
            ) from error

    offset_rate = cursor.offset_rate
    offset_id = cursor.offset_id
    consumed = 0
    messages: list[Any] = []
    identities: set[tuple[int, int]] = set()
    reported_total: int | None = None
    provider_inexact = False
    duplicates_seen = False
    count_changed = False
    provider_exhausted = False
    cursor_available = True
    last_cursor: GlobalSearchCursor | None = None
    previous_provider_offset = (
        (cursor.offset_rate, cursor.offset_peer_id, cursor.offset_id)
        if cursor.offset_peer_id is not None
        else None
    )
    # Ordinary pages need at most two provider batches at the public 200-row
    # ceiling. Three extra iterations tolerate duplicate/empty normalized rows
    # without ever allowing a malformed provider response to loop forever.
    request_budget = math.ceil(effective_limit / GLOBAL_SEARCH_BATCH_LIMIT) + 3

    for _request_index in range(request_budget):
        if len(messages) >= effective_limit:
            break
        request_limit = min(GLOBAL_SEARCH_BATCH_LIMIT, effective_limit - len(messages), cursor_budget - consumed)
        if request_limit <= 0:
            break
        request = SearchGlobalRequest(
            q=query,
            filter=filters["mediaFilter"] if filters else InputMessagesFilterEmpty(),
            min_date=filters["minDate"] if filters else None,
            max_date=filters["maxDate"] if filters else None,
            offset_rate=offset_rate,
            offset_peer=offset_peer,
            offset_id=offset_id,
            limit=request_limit,
            **(filters.get("globalArguments", {}) if filters else {}),
        )
        response = await client(request)
        provider_inexact = provider_inexact or bool(getattr(response, "inexact", False))
        current_total = nonnegative_integer(getattr(response, "count", None))
        if reported_total is None:
            reported_total = current_total
        elif current_total is not None and current_total != reported_total:
            count_changed = True

        entities = {
            telethon_utils.get_peer_id(entity): entity
            for entity in [
                *list(getattr(response, "users", None) or []),
                *list(getattr(response, "chats", None) or []),
            ]
        }
        batch = []
        provider_rows = list(getattr(response, "messages", None) or [])
        if len(provider_rows) > request_limit:
            raise TelegramRuntimeError("Telegram global search exceeded its bounded provider page.")
        for message in provider_rows:
            if isinstance(message, MessageEmpty):
                continue
            finish = getattr(message, "_finish_init", None)
            if callable(finish):
                finish(client, entities, None)
            batch.append(message)
        if not batch:
            # Placeholder rows are not evidence that the requested scope is
            # empty. Without a real peer/message we cannot advance safely.
            provider_exhausted = not provider_rows
            if provider_rows:
                cursor_available = False
            break

        consumed += len(batch)
        last_message = batch[-1]
        try:
            marked_peer_id = telethon_utils.get_peer_id(last_message.peer_id)
            input_peer = last_message.input_chat
        except Exception:
            marked_peer_id = None
            input_peer = None
        next_rate = nonnegative_integer(getattr(response, "next_rate", None)) or 0
        if (
            not isinstance(marked_peer_id, int)
            or isinstance(marked_peer_id, bool)
            or marked_peer_id == 0
            or input_peer is None
        ):
            cursor_available = False
        else:
            next_cursor = GlobalSearchCursor(
                seen=cursor.seen + consumed,
                offset_rate=next_rate,
                offset_peer_id=marked_peer_id,
                offset_id=last_message.id,
            )
            provider_offset = (
                next_cursor.offset_rate,
                next_cursor.offset_peer_id,
                next_cursor.offset_id,
            )
            if provider_offset == previous_provider_offset:
                # A repeated provider offset cannot safely advance the next
                # invocation. Keep the allowlisted rows from this response but
                # expose the page as uncontinuable instead of looping or
                # claiming that Telegram history was exhausted.
                cursor_available = False
            previous_provider_offset = provider_offset
            last_cursor = next_cursor
            offset_rate = next_cursor.offset_rate
            offset_peer = input_peer
            offset_id = next_cursor.offset_id

        for message in batch:
            try:
                identity = (
                    telethon_utils.get_peer_id(message.peer_id),
                    int(message.id),
                )
            except Exception:
                continue
            if identity in identities:
                duplicates_seen = True
                continue
            identities.add(identity)
            messages.append(message)
            if len(messages) >= effective_limit:
                break
        if not cursor_available:
            break

    seen_through = cursor.seen + consumed
    has_more = (
        not provider_exhausted
        and cursor_available
        and bool(messages)
        and (
            reported_total is None
            or provider_inexact
            or require_exhaustion
            or duplicates_seen
            or count_changed
            or seen_through < reported_total
        )
    )
    cursor_limit_reached = has_more and seen_through >= MAX_GLOBAL_SEARCH_CURSOR_RESULTS
    next_cursor_token = None
    if has_more and not cursor_limit_reached and last_cursor is not None:
        next_cursor_token = encode_global_search_cursor(cursor_key, last_cursor)
    return {
        "messages": messages,
        "reportedTotal": reported_total,
        "seenBefore": cursor.seen,
        "seenThrough": seen_through,
        "hasMore": has_more,
        "nextCursor": next_cursor_token,
        "cursorAvailable": cursor_available,
        "cursorLimitReached": cursor_limit_reached,
        "providerExhausted": provider_exhausted,
        "providerInexact": provider_inexact,
        "duplicatesSeen": duplicates_seen,
        "providerCountChanged": count_changed,
        # Internal continuation can still prove exhaustion when duplicates
        # across successive pages made Telegram's count unreliable. It is not
        # exposed as a public 'has more' assertion on a complete response.
        "resumeCursor": encode_global_search_cursor(cursor_key, last_cursor)
            if last_cursor is not None and seen_through < MAX_GLOBAL_SEARCH_CURSOR_RESULTS else None,
    }


TELEGRAM_ENTITY_RESOLUTION_ERROR_NAMES = frozenset(
    {
        "ChannelInvalidError",
        "ChannelPrivateError",
        "ChatIdInvalidError",
        "PeerIdInvalidError",
        "UserIdInvalidError",
        "UsernameInvalidError",
        "UsernameNotOccupiedError",
    }
)


def is_telegram_entity_resolution_error(error: Exception) -> bool:
    """Recognize only provider errors that mean this peer was not resolved.

    Network, timeout and flood-control failures deliberately remain outside this
    set. Folding them into a reference error would misdiagnose a transient
    provider failure and could make an agent rewrite a valid chat target.
    """

    if isinstance(error, (ValueError, TypeError)):
        return True
    error_type = type(error)
    return (
        error_type.__module__.startswith("telethon.errors")
        and error_type.__name__ in TELEGRAM_ENTITY_RESOLUTION_ERROR_NAMES
    )


def unresolved_chat_error(reference: str) -> TelegramRuntimeError:
    """Build the stable, non-speculative recovery contract for one chat ref."""

    public_reference, reference_truncated = bounded_string(
        reference.strip(),
        MAX_CHAT_REFERENCE_CHARS,
    )
    return TelegramRuntimeError(
        f"Telegram could not resolve chat reference {public_reference!r} for the current session.",
        code="TELEGRAM_CHAT_RESOLUTION_FAILED",
        details={
            "reference": public_reference,
            "referenceTruncated": reference_truncated,
            "acceptedReferenceFormats": ["exact dialogs[].id", "@username"],
            "notProven": ["chat_absent", "access_denied"],
            "doNotGuessPeerPrefix": True,
        },
        next_action={
            "operation": "dialogs",
            "arguments": ["--query", "<chat title or username>", "--limit", "10"],
            "instruction": (
                "Find the chat by visible title or username, then retry with its exact "
                "dialogs[].id or @username. Do not add or remove '-' or '-100' to guess "
                "the Telegram peer type. An empty dialog search does not prove that the "
                "chat is absent."
            ),
        },
    )


async def resolve_entity(client: Any, reference: str, *, input_peer: Any | None = None):
    value = reference.strip()
    if not value:
        raise TelegramRuntimeError("Chat reference is required.")
    try:
        # A live folder definition already supplies InputPeer access data. Keep
        # it inside the local process instead of requiring an old numeric peer
        # to exist in the session cache or exposing its hash to the caller.
        return await client.get_entity(input_peer if input_peer is not None else
                                       int(value) if re.fullmatch(r"-?\d+", value) else value)
    except Exception as error:
        if not is_telegram_entity_resolution_error(error):
            raise
        # Never include the provider exception: it may carry RPC diagnostics,
        # access hashes or other session-specific data. The structured error is
        # sufficient for the agent to recover without guessing peer prefixes.
        raise unresolved_chat_error(value) from error


def parse_export_boundary(value: str, zone: ZoneInfo, label: str) -> datetime:
    """Parse one CLI boundary and normalize a naive value in the chosen zone."""

    normalized = value.strip()
    if normalized.endswith(("Z", "z")):
        normalized = normalized[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError as error:
        raise TelegramRuntimeError(
            f"{label} must be an ISO 8601 date or datetime."
        ) from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=zone)
    return parsed.astimezone(timezone.utc)


def export_period(args: argparse.Namespace) -> tuple[ZoneInfo, datetime, datetime]:
    """Resolve a strict half-open export interval with an explicit IANA zone."""

    try:
        zone = ZoneInfo(args.timezone)
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise TelegramRuntimeError(
            f"Unknown IANA timezone {args.timezone!r}."
        ) from error
    since = parse_export_boundary(args.since, zone, "--since")
    until = parse_export_boundary(args.until, zone, "--until")
    if since >= until:
        raise TelegramRuntimeError("--since must be earlier than --until.")
    return zone, since, until


def telegram_entity_type(entity: Any) -> str:
    """Classify only the broad chat kind needed by the export filter."""

    if bool(getattr(entity, "bot", False)):
        return "bot"
    class_name = type(entity).__name__
    if class_name == "User" or hasattr(entity, "first_name"):
        return "user"
    if class_name == "Chat" or bool(getattr(entity, "megagroup", False)):
        return "group"
    if class_name == "Channel" or bool(getattr(entity, "broadcast", False)):
        return "channel"
    # Telegram dialog entities are normally one of the classes above. An
    # unknown future peer is excluded from typed exports instead of being
    # guessed from its raw MTProto structure.
    return "unknown"


def export_message_without_links(message: dict[str, Any]) -> dict[str, Any]:
    """Remove normalized link metadata while retaining safe message text."""

    for key in ("linkEntities", "linkEntitiesTruncated"):
        message.pop(key, None)
    reply = message.get("replyContext")
    if isinstance(reply, dict):
        for key in (
            "linkEntities",
            "linkEntitiesTruncated",
            "quoteLinkEntities",
            "quoteLinkEntitiesTruncated",
        ):
            reply.pop(key, None)
    return message


def compact_json_bytes(value: Any) -> int:
    """Measure the UTF-8 bytes used by the compact machine-readable output."""

    return len(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )


def mark_export_chat_incomplete(chat: dict[str, Any], reason: str) -> None:
    """Add one stable incompleteness reason without duplicating warnings."""

    reasons = chat["incomplete_reasons"]
    if reason not in reasons:
        reasons.append(reason)
    chat["incomplete"] = True


def rebuild_export_summary(result: dict[str, Any]) -> None:
    """Recompute duplicated aggregate counters after any output truncation."""

    chats = result["chats"]
    message_count = sum(len(chat["messages"]) for chat in chats)
    scanned_count = sum(chat["scanned_count"] for chat in chats)
    incomplete = [
        {"chat": chat["chat"], "reasons": list(chat["incomplete_reasons"])}
        for chat in chats
        if chat["incomplete"]
    ]
    result["message_count"] = message_count
    result["scanned_count"] = scanned_count
    result["hit_per_chat_limit"] = any(chat["hit_per_chat_limit"] for chat in chats)
    result["hit_scan_limit"] = any(chat["hit_scan_limit"] for chat in chats)
    result["incomplete_chats"] = incomplete
    result["totals"].update({
        "chats_selected": len(chats),
        "chats_completed": len(chats) - len(incomplete),
        "messages": message_count,
        "scanned_messages": scanned_count,
    })


def import_telethon_inventory():
    """Load the read-only dialog methods; custom-folder IDs do not belong here."""

    try:
        from telethon import utils
        from telethon.tl.functions.messages import GetDialogsRequest, GetPinnedDialogsRequest, GetPeerDialogsRequest
        from telethon.tl.types import InputPeerEmpty, InputDialogPeer
    except ImportError as error:
        raise TelegramRuntimeError("Telegram dialog inventory is unavailable. Run bootstrap.") from error
    return GetDialogsRequest, GetPinnedDialogsRequest, GetPeerDialogsRequest, InputPeerEmpty, InputDialogPeer, utils


def overview_scope(args: argparse.Namespace) -> str:
    scope = getattr(args, "archive_scope", "all")
    if scope not in ARCHIVE_SCOPES:
        raise TelegramRuntimeError("Invalid --archive-scope.")
    return scope


def overview_digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


async def overview_binding(client: Any, identity: Identity, operation: str, scope: Any,
                           *, version: str | None = None) -> str:
    account = await client.get_me()
    if not account or isinstance(account.id, bool) or not isinstance(account.id, int) or account.id <= 0:
        raise TelegramRuntimeError("Cannot verify the Telegram account for this overview.")
    return overview_digest([version if version is not None else MESSAGE_WORKFLOW_VERSION, identity.company_id, identity.member_id,
                            identity.connection_id, account.id, operation, scope])


def overview_cursor_key(identity: Identity) -> bytes:
    path = connection_root(identity) / "overview-cursor-key.json"
    if not path.exists():
        write_private_json(path, {"key": secrets.token_hex(32)})
    ensure_private_file(path)
    try:
        if path.stat().st_size > 256:
            raise ValueError()
        key = bytes.fromhex(json.loads(path.read_text(encoding="utf-8"))["key"])
        if len(key) != 32:
            raise ValueError()
        return key
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise TelegramRuntimeError("The local overview cursor key is unavailable; start a new overview after recovery.") from error


def overview_cursor(identity: Identity, binding: str, *, state: dict | None = None,
                    token: str | None = None, purpose: str = "overview") -> dict | str:
    """Bind resumption to this device, account and normalized request.

    This authenticates our own progress record, not Telegram data. It gives no
    access: every continuation still resolves peers and checks live scope.
    Overview tokens retain their existing bounded lifetime. A model-free
    monitor checkpoint authenticates sequence counters, not an authorization:
    its distinct HMAC domain/format has no session TTL. Native authorization,
    current account and scope are still resolved before every continuation.
    """

    if purpose not in ("overview", "monitor"):
        raise TelegramRuntimeError("Cursor purpose is unavailable.")
    durable = purpose == "monitor"
    prefix = b"trelio-monitor-checkpoint/v1\x00" if durable else b""
    key = overview_cursor_key(identity)
    if state is not None:
        envelope = {"v": 2, "purpose": "monitor", "binding": binding, "state": state} if durable else {
            "v": 1, "binding": binding, "expires": state["expires"], "state": state}
        body = json.dumps(envelope, separators=(",", ":")).encode()
        encoded = base64.urlsafe_b64encode(body).decode().rstrip("=")
        result = encoded + "." + hmac.new(key, prefix + body, hashlib.sha256).hexdigest()
        if len(result) > MAX_OVERVIEW_CURSOR_CHARS:
            raise TelegramRuntimeError("Overview cursor is too large; reduce --dialog-limit.")
        return result
    try:
        if not isinstance(token, str) or len(token) > MAX_OVERVIEW_CURSOR_CHARS:
            raise ValueError()
        encoded, signature = token.split(".")
        body = base64.b64decode(encoded + "=" * (-len(encoded) % 4), altchars=b"-_", validate=True)
        if not hmac.compare_digest(signature, hmac.new(key, prefix + body, hashlib.sha256).hexdigest()):
            raise ValueError()
        value = json.loads(body)
        if durable:
            if (not isinstance(value, dict) or set(value) != {"v", "purpose", "binding", "state"}
                    or type(value["v"]) is not int or value["v"] != 2
                    or value["purpose"] != "monitor" or value["binding"] != binding):
                raise ValueError()
        elif (value["v"] != 1 or value["binding"] != binding
              or not time.time() < value["expires"] <= time.time() + OVERVIEW_CURSOR_TTL
              or value["state"]["expires"] != value["expires"]):
            raise ValueError()
        return value["state"]
    except (ValueError, KeyError, TypeError) as error:
        if durable:
            raise TelegramRuntimeError("Telegram monitor checkpoint is invalid or belongs to another source; preserve the position and review recovery.",
                                       code="TELEGRAM_MONITOR_INVALID_CURSOR") from error
        raise TelegramRuntimeError("Overview cursor is invalid, expired or belongs to another request/account. Start from the first page.") from error


def new_inventory_state() -> dict:
    return {"phase": "scan", "folder": 0, "pinned": True, "pinOffset": 0,
            "offset": None, "digest": "0" * 64, "count": 0, "expected": None,
            "verified": False, "reasons": [], "generation": None}


async def inventory_generation(client: Any) -> list[int]:
    """Read Telegram's update position without acknowledging messages.

    Two matching lists alone miss a peer removed before the first pass reaches
    it. The account update position additionally detects changes during/between
    pages. This deliberately rejects unrelated account changes conservatively;
    it still is not an atomic historical snapshot of Telegram.
    """

    from telethon.tl.functions.updates import GetStateRequest
    response = await client(GetStateRequest())
    position = [nonnegative_integer(getattr(response, name, None)) for name in ("pts", "qts", "seq")]
    if any(value is None for value in position):
        raise TelegramRuntimeError("Telegram inventory update position is unavailable.")
    return position


def inventory_coverage(state: dict) -> dict:
    scanned = state["expected"]["count"] if state["expected"] else state["count"]
    done = state["phase"] == "done"
    return {"source": "messages.getDialogs", "phase": state["phase"],
            "dialogsScanned": scanned, "enumerationComplete": state["expected"] is not None,
            "verificationComplete": done, "complete": done and state["verified"] and not state["reasons"],
            "hasMore": not done, "snapshotAtomic": False,
            "consistency": "matching_metadata_passes" if state["verified"] else "unverified",
            "incompleteReasons": list(state["reasons"])}


def is_dialog_folder(dialog: Any) -> bool:
    """Recognize Telegram's folder summary before interpreting its peer.

    DialogFolder carries the peer/top_message of the archive's latest chat,
    but these identify a folder preview, not ordinary dialog membership. Its
    absence of folder_id therefore must neither fail an inventory nor authorize
    history for that peer. Only this native constructor is exempt: a genuine
    dialog with missing folder metadata still fails closed below.
    """

    return type(dialog).__name__ == "DialogFolder"


def inventory_rows(response: Any, folder: int, pinned: bool, utils: Any) -> list[dict]:
    """Project metadata without serializing any preview/message text or hashes."""

    entities = {utils.get_peer_id(e): e for e in [*response.users, *response.chats]}
    messages = {(utils.get_peer_id(m.peer_id), m.id): m for m in response.messages
                if getattr(m, "peer_id", None) is not None}
    rows = []
    for dialog in response.dialogs:
        if is_dialog_folder(dialog) or not hasattr(dialog, "peer"):
            continue
        peer_id = utils.get_peer_id(dialog.peer)
        entity = entities.get(peer_id)
        if not hasattr(dialog, "folder_id"):
            raise TelegramRuntimeError("Telegram inventory archive metadata is unavailable.")
        folder_id = dialog.folder_id
        folder_id = 0 if folder_id is None else folder_id
        if entity is None or folder_id != folder:
            raise TelegramRuntimeError("Telegram inventory metadata does not match the requested folder.")
        top = nonnegative_integer(getattr(dialog, "top_message", None))
        message = messages.get((peer_id, top))
        date = getattr(message, "date", None)
        if top is None or (top and not isinstance(date, datetime)):
            raise TelegramRuntimeError("Telegram inventory cannot determine a safe pagination offset.")
        public = public_entity(entity)
        if any(row["id"] == peer_id for row in rows):
            raise TelegramRuntimeError("Telegram inventory returned duplicate peer metadata.")
        rows.append({"id": peer_id, "title": public["title"], "entity": public,
                     "chatType": telegram_entity_type(entity),
                     "unreadCount": nonnegative_integer(getattr(dialog, "unread_count", None)),
                     "archived": folder == 1, "folderId": folder, "pinned": pinned,
                     "lastMessageAt": format_utc_datetime(date) if date else None,
                     "topMessageId": top})
    return rows


async def inventory_page(client: Any, args: argparse.Namespace, state: dict, limit: int) -> list[dict]:
    """Walk pins and ordinary dialogs separately, then verify the whole walk.

    Pinned order is not chronological. A cursor derived from the last pin would
    skip newer ordinary dialogs. Each folder therefore has its own pinned
    stage, followed by getDialogs(exclude_pinned=True). An independent second
    pass detects reorder/add/remove/archive changes instead of trusting count
    or a short page as evidence of an immutable snapshot.
    """

    GetDialogs, GetPinned, _GetPeer, Empty, _InputDialog, utils = import_telethon_inventory()
    folders = {"all": [0, 1], "active": [0], "archived": [1]}[overview_scope(args)]
    rows = []
    scanned = 0
    phase = state["phase"]
    generation = await inventory_generation(client)
    if state["generation"] is None:
        state["generation"] = generation
    elif generation != state["generation"] and "inventory_changed" not in state["reasons"]:
        state["reasons"].append("inventory_changed")
    while scanned < limit and state["phase"] == phase and phase != "done":
        if state["folder"] >= len(folders):
            if phase == "scan":
                state["expected"] = {"count": state["count"], "digest": state["digest"]}
                state.update(phase="verify", folder=0, pinned=True, pinOffset=0,
                             offset=None, count=0, digest="0" * 64)
            else:
                state["verified"] = state["expected"] == {"count": state["count"], "digest": state["digest"]}
                if not state["verified"] and "inventory_changed" not in state["reasons"]:
                    state["reasons"].append("inventory_changed")
                state["phase"] = "done"
            break
        folder = folders[state["folder"]]
        if state["pinned"]:
            response = await client(GetPinned(folder_id=folder))
            page = inventory_rows(response, folder, True, utils)
            if len(page) > 1_000:
                raise TelegramRuntimeError("Telegram pinned dialog inventory exceeds its safe bound.")
            start = state["pinOffset"]
            selected = page[start:start + limit - scanned]
            state["pinOffset"] += len(selected)
            finished = state["pinOffset"] >= len(page)
        else:
            offset = state["offset"]
            remaining = limit - scanned
            offset_peer = await client.get_input_entity(offset[0]) if offset else Empty()
            # A folder summary may occupy one native limit slot. Look ahead by
            # one (still at most 100) so a one-chat page can advance past it.
            # Surplus ordinary rows are not delivered or included in the digest;
            # the offset remains on the last returned chat and rereads the rest.
            native_limit = min(100, remaining + 1)
            response = await client(GetDialogs(
                exclude_pinned=True, folder_id=folder, offset_peer=offset_peer,
                offset_id=offset[1] if offset else 0,
                offset_date=datetime.fromisoformat(offset[2]) if offset and offset[2] else None,
                limit=native_limit, hash=0))
            page = inventory_rows(response, folder, False, utils)
            if len(page) > native_limit:
                raise TelegramRuntimeError("Telegram inventory returned more dialogs than requested.")
            selected = page[:remaining]
            # A Slice is partial even when it contains fewer rows than requested.
            # A summary-only Slice cannot prove ordinary-dialog exhaustion or
            # supply a safe offset. Fail rather than claim complete or loop.
            terminal = type(response).__name__ == "Dialogs"
            if not page and not terminal and any(is_dialog_folder(d) for d in response.dialogs):
                raise TelegramRuntimeError("Telegram inventory cannot advance past its folder summary.")
            finished = (terminal and len(page) <= remaining) or not page
            if selected:
                last = selected[-1]
                next_offset = [last["id"], last["topMessageId"], last["lastMessageAt"]]
                if next_offset == offset:
                    raise TelegramRuntimeError("Telegram dialog inventory cursor did not advance.")
                state["offset"] = next_offset
        for row in selected:
            state["digest"] = overview_digest([state["digest"], row["id"], row["folderId"],
                                               row["pinned"], row["topMessageId"], row["lastMessageAt"]])
            state["count"] += 1
            scanned += 1
            if phase == "scan" and getattr(args, "chat_type", "any") in ("any", row["chatType"]):
                rows.append(row)
        if finished:
            if state["pinned"]:
                state.update(pinned=False, pinOffset=0, offset=None)
            else:
                state.update(folder=state["folder"] + 1, pinned=True, pinOffset=0, offset=None)
    if await inventory_generation(client) != state["generation"] and "inventory_changed" not in state["reasons"]:
        state["reasons"].append("inventory_changed")
    return rows


async def live_dialog_metadata(client: Any, entity: Any) -> dict | None:
    """Recheck an exact peer before history; missing folder metadata fails closed."""

    _Dialogs, _Pinned, GetPeer, _Empty, InputDialog, utils = import_telethon_inventory()
    peer_id = utils.get_peer_id(entity)
    response = await client(GetPeer(peers=[InputDialog(await client.get_input_entity(entity))]))
    # The folder preview can name the same peer as a real dialog. It must not
    # become a duplicate membership match or supply archive scope on its own.
    matches = [d for d in response.dialogs if not is_dialog_folder(d)
               and hasattr(d, "peer") and utils.get_peer_id(d.peer) == peer_id]
    if len(matches) != 1:
        return None
    if not hasattr(matches[0], "folder_id"):
        return None
    folder = getattr(matches[0], "folder_id", None)
    folder = 0 if folder is None else folder
    if folder not in (0, 1):
        return None
    return {"archived": folder == 1, "folderId": folder,
            "topMessageId": nonnegative_integer(getattr(matches[0], "top_message", None))}


def new_export_chat(entity: Any, reference: str | None, before: int) -> dict:
    return {"chat": public_entity(entity), "chat_type": telegram_entity_type(entity),
            "reference": reference, "message_count": 0, "scanned_count": 0,
            "hit_per_chat_limit": False, "hit_scan_limit": False,
            "stopped_older_than_since": False, "history_exhausted": False,
            "incomplete": False, "incomplete_reasons": [], "warnings": [],
            "messages": [], "coverage": {"beforeId": before, "nextBeforeId": before or None,
            "complete": False, "textComplete": True, "unreadInterval": None},
            "attachments": {"returnedMetadata": 0, "contentRead": 0}}


async def command_export_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    """Return one resumable period page with independent inventory/history coverage.

    Each invocation closes only the portions it actually returns. A cursor keeps
    the unfinished batch and an exclusive message ID, not message text. Finished
    chats are removed before the next invocation. Output truncation stops before
    advancing that ID, including when chronological presentation is requested.
    """

    zone, since, until = export_period(args)
    scope = overview_scope(args)
    references = list(dict.fromkeys(str(r).strip() for r in (args.chat or [])))
    if len(references) > 1_000:
        raise TelegramRuntimeError("Export accepts at most 1000 exact chat references per request.")
    request_scope = {"chats": sorted(references), "all": args.all_dialogs,
                     "archive": scope, "type": args.chat_type,
                     "since": since.isoformat(), "until": until.isoformat(),
                     "links": args.include_links, "chronological": args.chronological}
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        binding = await overview_binding(client, identity, "export", request_scope)
        token = getattr(args, "cursor", None)
        state = overview_cursor(identity, binding, token=token) if token else {
            "expires": time.time() + OVERVIEW_CURSOR_TTL,
            "inventory": new_inventory_state() if args.all_dialogs else None,
            "pending": [{"reference": r, "before": 0} for r in references],
            "completedChats": 0, "returnedMessages": 0, "gaps": []}
        inventory = state["inventory"]
        inventory_failed = False
        if inventory and not state["pending"] and inventory["phase"] != "done":
            previous_inventory = copy.deepcopy(inventory)
            try:
                rows = await inventory_page(client, args, inventory, args.dialog_limit)
                state["pending"] = [{"peer": r["id"], "before": 0} for r in rows]
            except Exception:
                # Do not turn a metadata transport/protocol failure into an empty
                # inventory. Retain the preceding offset and a retryable scope.
                state["inventory"] = inventory = previous_inventory
                inventory_failed = True
        _Dialogs, _Pinned, _GetPeer, _Empty, _InputDialog, utils = import_telethon_inventory()
        chats = []
        remaining = []
        retained = 0
        used_bytes = 0
        message_budget = args.max_output_bytes - min(EXPORT_METADATA_RESERVE_BYTES, args.max_output_bytes // 2)
        total_hit = False
        output_hit = False
        scanned_total = 0
        # A per-chat ceiling alone permits 1000 * 50000 reads. This second cap
        # bounds one invocation across the whole batch, including failed reads.
        scan_budget = args.scan_limit
        seen_peers = set()
        for pending in state["pending"]:
            entity = None
            complete = False
            chat = None
            try:
                reference = pending.get("reference")
                entity = await resolve_entity(client, str(pending.get("peer", reference)))
                peer_id = utils.get_peer_id(entity)
                if pending.get("peer") is not None and pending["peer"] != peer_id:
                    raise TelegramRuntimeError("Export peer identity changed.")
                pending["peer"] = peer_id
                if peer_id in seen_peers:
                    continue
                seen_peers.add(peer_id)
                if args.chat_type not in ("any", telegram_entity_type(entity)):
                    continue
                chat = new_export_chat(entity, reference, pending["before"])
                chat["coverage"]["unreadInterval"] = {
                    "since": since.isoformat(), "until": until.isoformat(),
                    "beforeId": pending["before"] or None}
                chat["chat"]["peerId"] = peer_id
                chats.append(chat)
                metadata = await live_dialog_metadata(client, entity)
                if metadata is None:
                    mark_export_chat_incomplete(chat, "archive_metadata_unavailable")
                    remaining.append(pending)
                    continue
                chat.update(archived=metadata["archived"], folderId=metadata["folderId"])
                if ((scope == "active" and metadata["archived"])
                        or (scope == "archived" and not metadata["archived"])):
                    # A previously saved ID never overrides today's archive rule.
                    # This is excluded before history, and keeps global coverage
                    # honest even for an exact selection without an inventory.
                    mark_export_chat_incomplete(chat, "archive_scope_mismatch")
                    if "archive_scope_changed" not in state["gaps"]:
                        state["gaps"].append("archive_scope_changed")
                    continue
                if retained >= args.total_message_limit or used_bytes >= message_budget or scanned_total >= scan_budget:
                    reason = ("total_message_limit" if retained >= args.total_message_limit else
                              "output_byte_limit" if used_bytes >= message_budget else "scan_limit")
                    mark_export_chat_incomplete(chat, reason)
                    total_hit |= reason == "total_message_limit"
                    output_hit |= reason == "output_byte_limit"
                    chat["hit_scan_limit"] = reason == "scan_limit"
                    remaining.append(pending)
                    continue
                before = pending["before"]
                # Ceil a fractional upper boundary so Telegram's second-precision
                # date offset cannot drop messages strictly below that boundary.
                provider_until = datetime.fromtimestamp(math.ceil(until.timestamp()), timezone.utc)
                async for message in client.iter_messages(entity, limit=scan_budget - scanned_total + 1,
                                                          offset_date=provider_until, offset_id=before):
                    message_id = nonnegative_integer(getattr(message, "id", None))
                    if not message_id or (pending["before"] and message_id >= pending["before"]):
                        mark_export_chat_incomplete(chat, "history_cursor_stalled")
                        break
                    message_peer = getattr(message, "peer_id", None)
                    if message_peer is not None and utils.get_peer_id(message_peer) != peer_id:
                        mark_export_chat_incomplete(chat, "foreign_history_peer")
                        break
                    if scanned_total >= scan_budget:
                        chat["hit_scan_limit"] = True
                        mark_export_chat_incomplete(chat, "scan_limit")
                        break
                    chat["scanned_count"] += 1
                    scanned_total += 1
                    date = getattr(message, "date", None)
                    if not isinstance(date, datetime):
                        mark_export_chat_incomplete(chat, "message_without_date")
                        if "message_without_date" not in state["gaps"]:
                            state["gaps"].append("message_without_date")
                        pending["before"] = message_id
                        continue
                    date = date.replace(tzinfo=timezone.utc) if date.tzinfo is None else date.astimezone(timezone.utc)
                    if date >= until:
                        pending["before"] = message_id
                        continue
                    if date < since:
                        chat["stopped_older_than_since"] = True
                        complete = True
                        break
                    if len(chat["messages"]) >= args.per_chat_limit:
                        chat["hit_per_chat_limit"] = True
                        mark_export_chat_incomplete(chat, "per_chat_limit")
                        break
                    if retained >= args.total_message_limit:
                        total_hit = True
                        mark_export_chat_incomplete(chat, "total_message_limit")
                        break
                    # Export deliberately does not dereference replies. Those
                    # additional reads could cross the selected period/peer or
                    # fetch an archived discussion through a cross-chat reply.
                    safe = public_message(message)
                    safe["link"] = message_link(entity, message_id)
                    if not args.include_links:
                        export_message_without_links(safe)
                    size = compact_json_bytes(safe) + 1
                    if used_bytes + size > message_budget:
                        output_hit = True
                        mark_export_chat_incomplete(chat, "output_byte_limit")
                        break
                    chat["messages"].append(safe)
                    used_bytes += size
                    retained += 1
                    pending["before"] = message_id
                    if safe["hasMedia"]:
                        chat["attachments"]["returnedMetadata"] += 1
                    if safe["textTruncated"]:
                        chat["coverage"]["textComplete"] = False
                        mark_export_chat_incomplete(chat, "text_truncated")
                        if "text_truncated" not in state["gaps"]:
                            state["gaps"].append("text_truncated")
                else:
                    complete = True
                    chat["history_exhausted"] = True
            except Exception:
                # Preserve known progress and the rest of the batch, never raw
                # RPC text. Failed references remain open and can be resumed.
                if chat is None:
                    chat = new_export_chat(entity, pending.get("reference"), pending["before"])
                    chats.append(chat)
                mark_export_chat_incomplete(chat, "chat_read_failed")
            if complete:
                state["completedChats"] += 1
            else:
                remaining.append(pending)
            if chat is not None:
                chat["message_count"] = len(chat["messages"])
                chat["coverage"].update(complete=complete and not chat["incomplete"],
                                        nextBeforeId=None if complete else pending["before"] or None,
                                        unreadInterval=None if complete else {
                                            "since": since.isoformat(), "until": until.isoformat(),
                                            "beforeId": pending["before"] or None})
                if args.chronological:
                    chat["messages"].reverse()
        state["pending"] = remaining
        state["returnedMessages"] += retained
        inv_coverage = inventory_coverage(inventory) if inventory else {
            "source": "exact_chats", "complete": True, "hasMore": False}
        more = bool(remaining) or inv_coverage["hasMore"]
        reasons = list(state["gaps"])
        if inventory_failed:
            reasons.append("inventory_read_failed")
        if not inv_coverage["complete"]:
            reasons += inv_coverage.get("incompleteReasons", []) or ["inventory_unfinished"]
        if remaining:
            reasons.append("history_unfinished")
        result = {
            "period": {"since": since.astimezone(zone).isoformat(), "until": until.astimezone(zone).isoformat(),
                       "since_utc": since.isoformat(), "until_utc": until.isoformat(),
                       "timezone": args.timezone, "semantics": "since <= message.date < until"},
            "read_at": utc_now().isoformat(), "parameters": {**request_scope,
                "selection": "all_dialogs" if args.all_dialogs else "exact_chats",
                "chat_type": args.chat_type,
                "include_links": args.include_links,
                "dialog_limit": args.dialog_limit, "per_chat_limit": args.per_chat_limit,
                "scan_limit": args.scan_limit, "total_message_limit": args.total_message_limit,
                "max_output_bytes": args.max_output_bytes},
            "chats": chats, "message_count": 0, "scanned_count": 0,
            "hit_dialog_limit": bool(inventory and not inv_coverage["enumerationComplete"]),
            "hit_per_chat_limit": False, "hit_scan_limit": False,
            "hit_total_message_limit": total_hit, "hit_output_byte_limit": output_hit,
            "incomplete_chats": [], "warnings": [],
            "totals": {"dialogs_scanned": inv_coverage.get("dialogsScanned", 0)},
            "coverage": {"complete": not more and inv_coverage["complete"] and not state["gaps"],
                "inventory": inv_coverage, "hasMore": more,
                "nextCursor": overview_cursor(identity, binding, state=state) if more else None,
                "completedChats": state["completedChats"], "returnedMessages": state["returnedMessages"],
                "incompleteReasons": reasons, "snapshotAtomic": False,
                "attachmentsContentRead": False, "textComplete": "text_truncated" not in state["gaps"]},
            "readState": {"readReceiptsSent": False, "archiveModified": False}}
        if total_hit:
            result["warnings"].append("total_message_limit_reached")
        if output_hit:
            result["warnings"].append("output_byte_limit_reached")
        rebuild_export_summary(result)
        # Never silently trim after cursor creation: doing so would advance past
        # omitted messages. The reserve bounds ordinary metadata; unusual batches
        # fail explicitly with no delivered page and can be retried more narrowly.
        if compact_json_bytes({"ok": True, **result}) > args.max_output_bytes:
            raise TelegramRuntimeError("Export metadata exceeds --max-output-bytes; reduce --dialog-limit or exact chats.")
        return result
    finally:
        await client.disconnect()


async def command_dialogs_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    if args.query is not None:
        if getattr(args, "cursor", None):
            raise TelegramRuntimeError("contacts.search does not support an inventory cursor.")
        return await command_dialog_search_async(args, identity)
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        binding = await overview_binding(client, identity, "dialogs", {"archive": overview_scope(args)})
        token = getattr(args, "cursor", None)
        state = overview_cursor(identity, binding, token=token) if token else {
            "expires": time.time() + OVERVIEW_CURSOR_TTL, "inventory": new_inventory_state()}
        rows = await inventory_page(client, args, state["inventory"], args.limit)
        coverage = inventory_coverage(state["inventory"])
        coverage.update(nextCursor=overview_cursor(identity, binding, state=state) if coverage["hasMore"] else None,
                        returned=len(rows), archiveScope=overview_scope(args),
                        unreadFilterApplied=False)
        return {"dialogs": rows, "coverage": coverage,
                "readState": {"readReceiptsSent": False, "archiveModified": False}}
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Telegram dialog inventory failed; this is not an empty inventory.") from error
    finally:
        await client.disconnect()


def import_telethon_dialog_search():
    try:
        from telethon import utils
        from telethon.tl.functions.contacts import SearchRequest
        from telethon.tl.functions.messages import GetPeerDialogsRequest
        from telethon.tl.types import InputDialogPeer
    except ImportError as error:
        raise TelegramRuntimeError("Telegram dialog search is unavailable. Run bootstrap.") from error
    return SearchRequest, GetPeerDialogsRequest, InputDialogPeer, utils


async def command_dialog_search_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    """Search the server's own-chat index, independently of dialog recency.

    contacts.search separates my_results from public results. Only the former
    determines membership; response.users/chats are entity dictionaries, not
    additional hits. In particular, never scan a recent dialog page to decide
    whether an old group is one of the user's chats.
    """

    query = normalize_message_search_query(args.query)
    SearchRequest, GetPeerDialogsRequest, InputDialogPeer, utils = import_telethon_dialog_search()
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        response = await client(SearchRequest(q=query, limit=args.limit))
        entities = {utils.get_peer_id(e): e for e in [*response.users, *response.chats]}
        own_peers = list(response.my_results)
        selected = []
        seen = set()
        unresolved = 0
        for peer in own_peers:
            peer_id = utils.get_peer_id(peer)
            if peer_id in seen:
                continue
            seen.add(peer_id)
            entity = entities.get(peer_id)
            if entity is None:
                unresolved += 1
                continue
            if len(selected) < args.limit:
                selected.append((peer_id, entity))

        unread = {}
        folders = {}
        unread_available = True
        if selected:
            try:
                # Preserve unreadCount via one exact metadata read for selected
                # hits. This is not a search or a scan of the first N dialogs.
                peers = [InputDialogPeer(await client.get_input_entity(e)) for _id, e in selected]
                metadata = await client(GetPeerDialogsRequest(peers=peers))
                unread = {utils.get_peer_id(d.peer): d.unread_count for d in metadata.dialogs}
                # An absent TL field is unknown, whereas an explicit None in
                # the optional field means the ordinary (non-archive) folder.
                folders = {utils.get_peer_id(d.peer): (d.folder_id or 0)
                           for d in metadata.dialogs
                           if hasattr(d, "peer") and hasattr(d, "folder_id")
                           and d.folder_id in (None, 0, 1)}
            except Exception:
                unread_available = False
        scope = overview_scope(args)
        dialogs = [{"id": peer_id, "title": public_entity(entity)["title"],
                    "unreadCount": unread.get(peer_id), "entity": public_entity(entity)}
                   for peer_id, entity in selected
                   if scope == "all" or folders.get(peer_id) == (0 if scope == "active" else 1)]
        # Missing metadata never admits a peer to an archive-restricted result.
        # Preserve the legacy all-scope result projection for search callers.
        if scope != "all":
            for row in dialogs:
                row.update(archived=folders[row["id"]] == 1, folderId=folders[row["id"]])
        reasons = ["provider_search_not_exhaustive"]
        if scope != "all" and any(i not in folders for i, _entity in selected):
            reasons.append("archive_metadata_unavailable")
        limit_reached = len(own_peers) >= args.limit
        if limit_reached:
            reasons.append("result_limit_reached")
        if unresolved:
            reasons.append("own_result_entity_unavailable")
        return {"dialogs": dialogs, "query": query,
                "coverage": {"source": "contacts.search", "scope": "my_results",
                             "returned": len(dialogs), "limit": args.limit,
                             "limitReached": limit_reached, "complete": False,
                             "hasMore": None, "publicResultsIncluded": False,
                             "incompleteReasons": reasons,
                             "unreadCountsComplete": unread_available and all(i in unread for i, _e in selected)}}
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Telegram server dialog search failed; this is not an empty search result.") from error
    finally:
        await client.disconnect()


def resolved_phone_user(result: Any) -> Any:
    """Select the exact resolved user without exposing raw peer structures."""

    peer = getattr(result, "peer", None)
    user_id = getattr(peer, "user_id", None)
    users = getattr(result, "users", None)
    if (
        isinstance(user_id, bool)
        or not isinstance(user_id, int)
        or not isinstance(users, (list, tuple))
    ):
        raise TelegramRuntimeError(
            "Telegram returned an unsupported phone lookup result."
        )
    matches = [
        user
        for user in users
        if not isinstance(getattr(user, "id", None), bool)
        and getattr(user, "id", None) == user_id
    ]
    if len(matches) != 1:
        raise TelegramRuntimeError(
            "Telegram returned an ambiguous phone lookup result."
        )
    return matches[0]


async def command_resolve_phone_async(
    args: argparse.Namespace,
    identity: Identity,
) -> dict[str, Any]:
    """Resolve one phone without importing it or returning private MTProto data."""

    normalized_phone = normalize_phone_lookup(args.phone)
    ResolvePhoneRequest, PhoneNotOccupiedError = import_telethon_phone_resolver()
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        # Reserve before the request so provider failures and process
        # interruptions cannot be retried immediately through a fresh process.
        reserve_resolve_phone_slot(identity)
        try:
            resolved = await client(ResolvePhoneRequest(phone=normalized_phone))
        except PhoneNotOccupiedError:
            # Telegram applies the target user's phone-discovery privacy before
            # returning a peer. Do not claim whether the number is unregistered
            # or simply unavailable to this account.
            return {
                "found": False,
                "reason": "not_found_or_private",
                "securityBoundary": "chat-only",
            }
        except Exception as error:
            raise TelegramRuntimeError(
                "Telegram phone lookup failed without a conclusive result. "
                "Do not retry automatically; the local rate limit still applies."
            ) from error

        user = resolved_phone_user(resolved)
        return {
            "found": True,
            "user": public_entity(user),
            "securityBoundary": "chat-only",
        }
    finally:
        await client.disconnect()


async def command_audience_count_async(
    args: argparse.Namespace,
    identity: Identity,
) -> dict[str, Any]:
    """Read one current audience counter, independently of list visibility.

    Broadcasts and supergroups share Telegram's Channel constructor. Their
    optional entity counter may be absent or older than full metadata; never
    fall back to it after a denied/missing full count. Basic groups already
    carry the count in the freshly resolved Chat, so they need no participant
    request at all. Neither path joins the chat or reads its message history.
    """

    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        entity = await resolve_entity(client, args.chat)
        chat_type = telegram_entity_type(entity)
        if type(entity).__name__ not in {"Chat", "Channel"} or chat_type not in {"group", "channel"}:
            raise TelegramRuntimeError(
                "audience-count requires an exact Telegram group, supergroup or channel."
            )
        basic_group = type(entity).__name__ == "Chat"
        result = {
            "available": False,
            "reason": None,
            "chat": public_entity(entity),
            "chatType": chat_type,
            "audience": "subscribers" if chat_type == "channel" else "members",
            "count": None,
            "countSource": "chat.participants_count" if basic_group else "channelFull.participants_count",
            "observedAt": None,
            "readState": {"mode": "metadata-only", "marksRead": False},
            "securityBoundary": "chat-only",
        }
        metadata = entity
        if not basic_group:
            GetFullChannelRequest = import_telethon_audience_count()
            try:
                response = await client(GetFullChannelRequest(channel=entity))
            except Exception as error:
                reason = participant_access_reason(error)
                if reason is None:
                    raise TelegramRuntimeError(
                        "Telegram audience lookup failed without a conclusive result."
                    ) from error
                result["reason"] = reason
                return result
            metadata = getattr(response, "full_chat", None)
            # Never attribute a count from another peer or an incomplete/wrong
            # response constructor to the requested channel. Auxiliary users,
            # invites, linked chats, access hashes and raw TL stay unprojected.
            metadata_id = getattr(metadata, "id", None)
            if (type(metadata).__name__ != "ChannelFull" or type(metadata_id) is not int
                    or metadata_id != entity.id):
                raise TelegramRuntimeError("Telegram returned mismatched audience metadata.")

        count = nonnegative_integer(getattr(metadata, "participants_count", None))
        # participants_count is a signed TL int. Preserve a real zero, but do
        # not coerce bool/string/float, an omitted flag or an invalid sentinel.
        if count is not None and count <= 2**31 - 1:
            result.update(available=True, count=count)
        else:
            result["reason"] = "count_unavailable"
        result["observedAt"] = datetime.now(timezone.utc).isoformat()
        return result
    except TelegramRuntimeError:
        raise
    except Exception as error:
        # Resolution/connection failures may contain private RPC diagnostics.
        # They are not evidence for an empty channel or permission denial.
        raise TelegramRuntimeError(
            "Telegram audience lookup failed without a conclusive result."
        ) from error
    finally:
        try:
            await client.disconnect()
        except Exception as error:
            raise TelegramRuntimeError("Telegram audience metadata cleanup failed.") from error


async def command_members_async(
    args: argparse.Namespace,
    identity: Identity,
) -> dict[str, Any]:
    """Return a bounded, privacy-safe participant page for one exact chat."""

    client = build_client(args, identity)
    await ensure_authorized(client)
    try:
        entity = await resolve_entity(client, args.chat)
        chat_type = telegram_entity_type(entity)
        if chat_type not in {"group", "channel"}:
            raise TelegramRuntimeError(
                "members requires an exact Telegram group, supergroup or channel."
            )

        query = normalize_member_query(args.query)
        audience = "subscribers" if chat_type == "channel" else "members"
        # Telegram represents broadcast channels and supergroups with the same
        # Channel entity. That type alone says only that Telegram *can* hide a
        # participant list; it does not prove that this particular response was
        # truncated. Keep the capability for unresolved/error paths, then
        # replace it below with evidence from the successful page.
        provider_can_hide_results = type(entity).__name__ != "Chat"
        reported_total = (
            nonnegative_integer(getattr(entity, "participants_count", None))
            if not query
            else None
        )
        try:
            participant_page = await client.get_participants(
                entity,
                limit=args.limit,
                search=query,
            )
        except Exception as error:
            reason = participant_access_reason(error)
            if reason is None:
                raise TelegramRuntimeError(
                    "Telegram participant lookup failed without a conclusive result."
                ) from error
            return {
                "available": False,
                "reason": reason,
                "chat": public_entity(entity),
                "chatType": chat_type,
                "audience": audience,
                "query": query or None,
                "participants": [],
                "coverage": {
                    "returned": 0,
                    "reportedTotal": reported_total,
                    "limit": args.limit,
                    "hasMore": None,
                    "limitReached": False,
                    "providerMayLimitResults": provider_can_hide_results,
                },
                "securityBoundary": "chat-only",
            }

        provider_total = nonnegative_integer(
            getattr(participant_page, "total", None)
        )
        if not query and provider_total is not None:
            reported_total = provider_total
        participants = [
            public_participant(user, audience) for user in participant_page
        ]
        returned = len(participants)

        # Telethon's TotalList.total for ChannelParticipantsSearch may contain
        # the whole chat size rather than the number of matching rows. Exposing
        # that value as a match total produced impossible coverage such as
        # "9 of 162 name matches". A filtered Channel result therefore keeps
        # total/continuation unknown; callers must not use it to prove absence.
        if query:
            reported_total = None

        if reported_total is None:
            limit_reached = returned >= args.limit
            coverage_unresolved = provider_can_hide_results or limit_reached
            has_more = None if coverage_unresolved else False
            provider_may_limit_results = coverage_unresolved
        elif returned > reported_total:
            # A participant change during pagination can make the two snapshots
            # disagree. Do not turn that race into a false exhaustive result.
            has_more = None
            limit_reached = returned >= args.limit
            provider_may_limit_results = True
        else:
            has_more = reported_total > returned
            limit_reached = returned >= args.limit and has_more
            # Equality is positive evidence for the unfiltered snapshot: the
            # provider returned every participant it reported, below the local
            # bound. A partial count remains explicitly non-exhaustive.
            provider_may_limit_results = has_more
        return {
            "available": True,
            "chat": public_entity(entity),
            "chatType": chat_type,
            "audience": audience,
            "query": query or None,
            "participants": participants,
            "coverage": {
                "returned": returned,
                "reportedTotal": reported_total,
                "limit": args.limit,
                "hasMore": has_more,
                "limitReached": limit_reached,
                "providerMayLimitResults": provider_may_limit_results,
            },
            "securityBoundary": "chat-only",
        }
    finally:
        await client.disconnect()


@dataclass(frozen=True)
class MessageReference:
    chat: str
    message_id: int
    thread_id: int | None = None
    comment_id: int | None = None


def message_reference(args: argparse.Namespace) -> MessageReference:
    """Parse only message links; never navigate a supplied URL or join a chat.

    A channel comment belongs to the linked discussion group, not to the
    channel's ID namespace. Preserve that distinction until the provider has
    resolved the discussion root. Reject conflicting selectors before login.
    """

    link = getattr(args, "link", None)
    if not link:
        chat = getattr(args, "chat", None)
        message_id = getattr(args, "message_id", None)
        if not chat or not isinstance(message_id, int) or not 0 < message_id < 2**31:
            raise TelegramRuntimeError("Select --link or both --chat and --message-id.")
        return MessageReference(chat, message_id)
    if getattr(args, "chat", None) or getattr(args, "message_id", None):
        raise TelegramRuntimeError("--link cannot be combined with --chat or --message-id.")
    if len(link) > MAX_LINK_URL_CHARS or any(unicodedata.category(c).startswith("C") for c in link):
        raise TelegramRuntimeError("Invalid Telegram message link.")
    if link.startswith(("t.me/", "telegram.me/")):
        link = "https://" + link
    try:
        parsed = urllib.parse.urlsplit(link)
        if parsed.username or parsed.password or parsed.port:
            raise ValueError
        pairs = urllib.parse.parse_qsl(parsed.query, keep_blank_values=True, max_num_fields=10)
        params = dict(pairs)
        if len(params) != len(pairs):
            raise ValueError
        parts = parsed.path.strip("/").split("/")
        path_thread = None
        if parsed.scheme in {"http", "https"} and parsed.hostname in {"t.me", "telegram.me"}:
            if parts[0] == "s":
                parts = parts[1:]
            if parts[0] == "c" and len(parts) in {3, 4}:
                if not re.fullmatch(r"[1-9][0-9]{0,12}", parts[1]):
                    raise ValueError
                chat = str(-(1_000_000_000_000 + int(parts[1])))
                ids = parts[2:]
            elif len(parts) in {2, 3} and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{3,31}", parts[0]):
                chat = "@" + parts[0]
                ids = parts[1:]
            else:
                raise ValueError
            if len(ids) == 2:
                path_thread = ids[0]
            raw_id = ids[-1]
        elif parsed.scheme == "tg" and parsed.netloc in {"resolve", "privatepost"} and not parsed.path:
            raw_id = params.pop("post")
            if parsed.netloc == "resolve":
                username = params.pop("domain")
                if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{3,31}", username):
                    raise ValueError
                chat = "@" + username
            else:
                channel = params.pop("channel")
                if not re.fullmatch(r"[1-9][0-9]{0,12}", channel):
                    raise ValueError
                chat = str(-(1_000_000_000_000 + int(channel)))
        else:
            raise ValueError
        if set(params) - {"thread", "comment", "single", "t"}:
            raise ValueError

        def parse_id(value):
            if value is None:
                return None
            if not re.fullmatch(r"[1-9][0-9]{0,9}", value) or int(value) >= 2**31:
                raise ValueError
            return int(value)

        thread_id = parse_id(params.get("thread", path_thread))
        if path_thread is not None and thread_id != parse_id(path_thread):
            raise ValueError
        return MessageReference(chat, parse_id(raw_id), thread_id, parse_id(params.get("comment")))
    except (ValueError, KeyError, IndexError) as error:
        raise TelegramRuntimeError("Unsupported or ambiguous Telegram message link.") from error


def message_media_type(message: Any) -> str:
    """Project semantic media kinds without returning document IDs/file refs."""

    for attr, kind in (("voice", "voice"), ("video_note", "round-video"),
                       ("photo", "photo"), ("video", "video"), ("audio", "audio"),
                       ("document", "document"), ("web_preview", "url")):
        if getattr(message, attr, None):
            return kind
    return "other" if getattr(message, "media", None) is not None else "text"


def message_thread_id(message: Any) -> int | None:
    header = getattr(message, "reply_to", None)
    top = getattr(header, "reply_to_top_id", None)
    if top is None and getattr(header, "forum_topic", False):
        top = getattr(header, "reply_to_msg_id", None)
    return top if isinstance(top, int) and not isinstance(top, bool) and top > 0 else None


def message_link(entity: Any, message_id: int) -> str | None:
    # A username/message link is valid for a channel/supergroup, not for a
    # user's private dialog, even when that user happens to have a username.
    if type(entity).__name__ not in {"Channel", "ChannelForbidden"}:
        return None
    username = getattr(entity, "username", None)
    if username and re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{3,31}", username):
        return f"https://t.me/{username}/{message_id}"
    return f"https://t.me/c/{entity.id}/{message_id}"


EXACT_MESSAGE_UNAVAILABLE = "The exact Telegram message is unavailable or belongs to another chat."


def exact_read_failure(*, category: str, stage: str) -> TelegramRuntimeError:
    # Empty native responses establish that this lookup produced no original,
    # but carry no evidence of deletion, access loss or external ID provenance.
    # A concrete mismatch only describes the returned candidate.
    return TelegramRuntimeError(
        EXACT_MESSAGE_UNAVAILABLE,
        code="TELEGRAM_EXACT_READ_UNAVAILABLE",
        details={"diagnostic": {
            "category": category,
            "stage": stage,
            "nextStep": ("verify_native_message_mapping" if category == "reference_mismatch"
                         else "verify_original_link_and_chat_access"),
            "automaticRetry": False,
        }},
    )


class ReferenceReadUnavailable(TelegramRuntimeError):
    """Internal marker for an already closed source-reader diagnostic."""


def reference_read_failure(error: Exception, *, stage: str) -> TelegramRuntimeError:
    """Keep the source-read refusal while exposing its closed execution stage.

    The source adapter must not mistake failed authorization, an empty native
    lookup, invalid identity, or failed cleanup for a deleted message. Reuse
    the ordinary exact-read and SDK classifiers without exporting exception
    prose/arguments or granting a retry. A proven version/scope conflict keeps
    its existing code; a cleanup failure never replaces the original failure.
    """
    if isinstance(error, ReferenceReadUnavailable):
        return error
    if isinstance(error, TelegramRuntimeError) and error.code in {
        "TELEGRAM_REFERENCE_CHANGED", "TELEGRAM_REFERENCE_INCOMPLETE", "TELEGRAM_REFERENCE_SCOPE_CHANGED",
    }:
        return error
    diagnostic = {"category": "unclassified", "stage": stage,
                  "nextStep": "inspect_exact_operation", "automaticRetry": False}
    if isinstance(error, TelegramRuntimeError):
        prior = (error.details or {}).get("diagnostic")
        # Only our two exact-read shapes may cross this boundary. Arbitrary
        # provider details cannot smuggle paths, message text, or new actions.
        if error.code == "TELEGRAM_EXACT_READ_UNAVAILABLE" and isinstance(prior, dict):
            if prior.get("category") in {"unknown", "reference_mismatch"}:
                diagnostic["category"] = prior["category"]
                diagnostic["nextStep"] = ("verify_native_message_mapping"
                    if prior["category"] == "reference_mismatch" else "verify_original_link_and_chat_access")
        elif error.code == "TELEGRAM_SESSION_UNAVAILABLE":
            diagnostic.update(category="authorization_required", nextStep="review_personal_connection")
    failure = ReferenceReadUnavailable("The exact Telegram message reference is unavailable.",
        code="TELEGRAM_REFERENCE_UNAVAILABLE", details={"diagnostic": diagnostic})
    failure.__cause__ = error
    return import_inbox_tools().safe_error(failure, sys.modules[__name__], stage=stage)


def exact_provider_message(message: Any, entity: Any, message_id: int, utils: Any, *, diagnose_read: bool = False) -> Any:
    empty = not message or type(message).__name__ == "MessageEmpty"
    peer = None if empty else getattr(message, "peer_id", None)
    returned_id = getattr(message, "id", None)
    if (empty or peer is None or type(returned_id) is not int or returned_id != message_id
            or utils.get_peer_id(peer) != utils.get_peer_id(entity)):
        if diagnose_read:
            if empty:
                raise exact_read_failure(category="unknown", stage="message_lookup")
            category = "unknown" if peer is None or type(returned_id) is not int else "reference_mismatch"
            raise exact_read_failure(category=category, stage="reference_validation")
        raise TelegramRuntimeError(EXACT_MESSAGE_UNAVAILABLE)
    return message


def hydrate_messages(client: Any, response: Any, utils: Any) -> list[Any]:
    entities = {utils.get_peer_id(e): e for e in [
        *list(getattr(response, "users", None) or []),
        *list(getattr(response, "chats", None) or []),
    ]}
    messages = list(getattr(response, "messages", None) or [])
    for message in messages:
        finish = getattr(message, "_finish_init", None)
        if callable(finish):
            finish(client, entities, None)
    return messages


async def discussion_root(client: Any, entity: Any, post_id: int) -> tuple[Any, Any]:
    functions, _types, utils, _events, _markdown = import_telethon_workflows()
    response = await client(functions.GetDiscussionMessageRequest(peer=entity, msg_id=post_id))
    messages = hydrate_messages(client, response, utils)
    # Do not choose a row by numerical ID: different peers have independent ID
    # sequences. Prove the forwarded channel post in the returned group instead.
    candidates = []
    for message in messages:
        forward = getattr(message, "fwd_from", None)
        source_peer = getattr(forward, "from_id", None)
        if (source_peer is not None and utils.get_peer_id(source_peer) == utils.get_peer_id(entity)
                and getattr(forward, "channel_post", None) == post_id
                and utils.get_peer_id(message.peer_id) != utils.get_peer_id(entity)):
            candidates.append(message)
    if len(candidates) != 1:
        raise TelegramRuntimeError("Telegram could not prove one linked discussion root.")
    root = candidates[0]
    group = next((e for e in response.chats if utils.get_peer_id(e) == utils.get_peer_id(root.peer_id)), None)
    if group is None:
        raise TelegramRuntimeError("The linked Telegram discussion group is unavailable.")
    return group, root


async def resolve_message_target(client: Any, reference: MessageReference, *, diagnose_read: bool = False,
                                 diagnose_reference: bool = False) -> tuple[Any, Any]:
    # The same exact lookup/order is used by reads and mutations. Only the
    # source-reader opts into staged diagnostics; other callers retain their
    # existing error and unknown-write contracts.
    stage = "native_api_preparation"
    try:
        _functions, _types, utils, _events, _markdown = import_telethon_workflows()
        stage = "peer_resolution"
        entity = await resolve_entity(client, reference.chat)
        stage = "message_lookup"
        candidate = await client.get_messages(entity, ids=reference.message_id)
        stage = "reference_validation"
        message = exact_provider_message(candidate, entity, reference.message_id, utils,
                                        diagnose_read=diagnose_read or diagnose_reference)
    except Exception as error:
        if diagnose_reference:
            # An empty response is a lookup absence, not an identity mismatch.
            # Preserve that implementation-selected stage from the validator.
            if (isinstance(error, TelegramRuntimeError) and error.code == "TELEGRAM_EXACT_READ_UNAVAILABLE"
                    and (error.details or {}).get("diagnostic", {}).get("stage") == "message_lookup"):
                stage = "message_lookup"
            failure = reference_read_failure(error, stage=stage)
            if failure is error:
                raise
            raise failure from error
        raise
    if reference.comment_id is not None:
        entity, root = await discussion_root(client, entity, reference.message_id)
        message = exact_provider_message(
            await client.get_messages(entity, ids=reference.comment_id), entity, reference.comment_id, utils,
            diagnose_read=diagnose_read,
        )
        header = getattr(message, "reply_to", None)
        if (message.id != root.id and getattr(header, "reply_to_top_id", None) != root.id
                and getattr(header, "reply_to_msg_id", None) != root.id):
            raise TelegramRuntimeError("The comment does not belong to the linked channel discussion.")
    if reference.thread_id is not None:
        if message.id != reference.thread_id and message_thread_id(message) != reference.thread_id:
            raise TelegramRuntimeError("The message does not belong to the selected Telegram thread.")
    return entity, message


def validate_reference_read(args: argparse.Namespace) -> None:
    """Only an exact native monitor reference, before credential/bootstrap I/O.

    A URL, username, context radius or human-readable sender is not a source
    identity. The expected digest binds semantic content including peer, native
    sender, topic, direction and media metadata; it does not authorize a write.
    """
    chat = getattr(args, "chat", None)
    message_id = getattr(args, "message_id", None)
    expected = getattr(args, "expected_revision", None)
    conversation = getattr(args, "expected_conversation_key", None)
    history = getattr(args, "history_page", False)
    before = getattr(args, "history_before_id", None)
    if (not isinstance(chat, str) or re.fullmatch(r"-?[1-9]\d{0,18}", chat) is None
            or not 0 < abs(int(chat)) < 2**63
            or type(message_id) is not int or not 0 < message_id < 2**31
            or not isinstance(expected, str) or re.fullmatch(r"[a-f0-9]{64}", expected) is None
            or conversation is not None and (not isinstance(conversation, str)
                or re.fullmatch(r"telegram-conversation/v1\.[a-f0-9]{64}", conversation) is None)
            or type(history) is not bool
            # The signed task command prefix also admits ordinary exact reads.
            # Only the protected host intake sets this process-only marker;
            # a caller adding flags cannot expand an exact read into history.
            or history and (conversation is None or os.environ.get("TRELIO_ASSISTANT_SOURCE_HISTORY") != "1"
                            or "TRELIO_ASSISTANT_SOURCE_MEDIA" in os.environ)
            or before is not None and (not history or type(before) is not int or not 0 < before < 2**31)
            or getattr(args, "link", None) is not None or getattr(args, "context", 0) != 0):
        raise TelegramRuntimeError("An exact native message reference and revision are required.", code="TELEGRAM_REFERENCE_INPUT_INVALID")


def original_media_directory(directory: str):
    """Fresh native path check before each file boundary, without repair."""
    selected = Path(directory)
    for part in (selected, *selected.parents):
        info = part.lstat()
        if (not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & 0x400):
            raise ValueError()
    info = selected.lstat()
    if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o777 != 0o700):
        raise ValueError()
    return info


def read_original_media_input() -> dict[str, Any] | None:
    """Optional HOST-private exact-read input; ordinary CLI keeps its old ABI.

    No CLI filename/URL or broader native selector is introduced. The signed
    host has already created this owner-private scratch directory and admits
    the SAME original/reference/account, independently of this local marker.
    """
    marker = os.environ.get("TRELIO_ASSISTANT_SOURCE_MEDIA")
    if marker is None:
        return None
    try:
        raw = sys.stdin.buffer.read(8193)
        value = json.loads(raw.decode("utf-8", errors="strict")) if len(raw) <= 8192 else None
        if (marker != "1" or not isinstance(value, dict)
                or set(value) != {"schemaVersion", "requestId", "directory", "maxBytes"}
                or type(value["schemaVersion"]) is not int or value["schemaVersion"] != 1
                or not isinstance(value["requestId"], str)
                or re.fullmatch(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", value["requestId"]) is None
                or type(value["maxBytes"]) is not int or value["maxBytes"] != 20 * 1024 * 1024
                or not isinstance(value["directory"], str) or "\x00" in value["directory"]
                or len(value["directory"].encode("utf-8")) > 4096):
            raise ValueError()
        selected = Path(value["directory"])
        if not selected.is_absolute():
            raise ValueError()
        original_media_directory(value["directory"])
        return value
    except (ValueError, UnicodeError, OSError, AttributeError) as error:
        raise TelegramRuntimeError("A bounded host-private original-media input is required.",
                                   code="TELEGRAM_REFERENCE_INPUT_INVALID") from error


async def read_original_audio(client, message, selected: dict[str, Any]) -> dict[str, Any]:
    """Stream one original audio, without transcription/quota/ACK side effects.

    Downloaded bytes are NOT understood content. Only a bounded structural
    receipt crosses stdout; the host verifies all file bytes before delivery.
    It owns retention/cleanup and never accepts a provider-returned pathname.
    """
    receipt = {"schemaVersion": 1, "requestId": selected["requestId"]}
    native = getattr(message, "document", None)
    audio = [a for a in getattr(native, "attributes", []) if type(a).__name__ == "DocumentAttributeAudio"]
    if native is None or len(audio) != 1:
        return {**receipt, "state": "not_audio"}
    size = getattr(native, "size", None)
    if type(size) is not int or size < 1:
        return {**receipt, "state": "unavailable"}
    if size > selected["maxBytes"]:
        return {**receipt, "state": "too_large"}
    destination = Path(selected["directory"]) / "original.bin"
    stream, created, complete = None, False, False
    try:
        before = original_media_directory(selected["directory"])
        # Exclusive fixed basename, no native filename or user-selected path.
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
        fd = os.open(destination, flags, 0o600)
        created = True
        with os.fdopen(fd, "wb") as output:
            count, digest = 0, hashlib.sha256()
            stream = client.iter_download(native, request_size=65_536)
            async for chunk in stream:
                if not isinstance(chunk, (bytes, memoryview)) or len(chunk) > 65_536:
                    raise ValueError()
                count += len(chunk)
                if count > size:
                    raise ValueError()
                digest.update(chunk)
                output.write(chunk)
            if count != size:
                raise ValueError()
            output.flush()
            os.fsync(output.fileno())
        ensure_private_file(destination)
        after = original_media_directory(selected["directory"])
        if (before.st_dev, before.st_ino) != (after.st_dev, after.st_ino):
            raise ValueError()
        complete = True
        return {**receipt, "state": "saved", "sizeBytes": count, "sha256": digest.hexdigest()}
    except Exception:
        # Preserve the original/caption and truthful unavailable coverage.
        # Never return exception text, a path, bytes, or a guessed transcript.
        return {**receipt, "state": "unavailable"}
    finally:
        if stream is not None:
            await stream.close()
        if created and not complete:
            destination.unlink(missing_ok=True)


async def reference_history_page(client, entity, utils, observed, before):
    """Read one page in the anchor's peer. Native offsets stay on the signed host.

    getHistory alone reads the page. Reply/forward headers never authorize a
    lookup in another peer. A short native vector, including one shortened by
    our output budget, still requires a subsequent exclusive-offset read.
    """
    def marked_peer_id(peer):
        field = {"User": "id", "Channel": "id", "Chat": "id", "PeerUser": "user_id",
                 "PeerChannel": "channel_id", "PeerChat": "chat_id"}.get(type(peer).__name__)
        identifier = getattr(peer, field, None) if field else None
        if type(identifier) is int and 0 < identifier < 2**63:
            marked = utils.get_peer_id(peer)
            if type(marked) is int and 0 < abs(marked) < 2**63:
                return marked
        return None

    peer_id = int(observed["chatId"])
    if marked_peer_id(entity) != peer_id:
        raise TelegramRuntimeError("The native peer changed before the history read.",
                                   code="TELEGRAM_REFERENCE_SCOPE_CHANGED")
    _dialogs, GetHistory, _dialog_peer = import_telethon_monitor_history()
    response = await client(GetHistory(peer=entity, offset_id=before or 0, offset_date=None,
        add_offset=0, limit=HISTORY_PAGE_ROWS, max_id=0, min_id=0, hash=0))
    rows = getattr(response, "messages", None)
    if (type(response).__name__ not in {"Messages", "MessagesSlice", "ChannelMessages"}
            or not isinstance(rows, list) or len(rows) > HISTORY_PAGE_ROWS):
        raise TelegramRuntimeError("Telegram did not return a bounded native history page.",
                                   code="TELEGRAM_REFERENCE_INCOMPLETE")
    previous = before or 2**31
    for row in rows:
        # Check the complete native vector before releasing its prefix. This
        # also fences service rows, duplicate offsets and crossed peer types.
        native_id = getattr(row, "id", None)
        peer = getattr(row, "peer_id", None)
        opaque_tombstone = type(row).__name__ == "MessageEmpty" and peer is None
        if (type(row).__name__ not in {"Message", "MessageService", "MessageEmpty"}
                or type(native_id) is not int or not 0 < native_id < previous
                or not opaque_tombstone and (type(peer).__name__ not in {"PeerUser", "PeerChat", "PeerChannel"}
                                             or marked_peer_id(peer) != peer_id)):
            raise TelegramRuntimeError("Telegram history crossed its peer or native offset.",
                                       code="TELEGRAM_REFERENCE_INCOMPLETE")
        previous = native_id

    # Project only exact authors supplied in THIS native page. A missing
    # entity remains unknown. Forwarded names, signatures and quote authors
    # are not evidence of who actually posted a message.
    authors = {}
    own = None
    for author in [*response.users, *response.chats]:
        marked = marked_peer_id(author)
        if type(author).__name__ not in {"User", "Chat", "Channel"} or marked is None:
            continue
        if marked in authors:
            raise TelegramRuntimeError("Telegram history returned an ambiguous author.",
                                       code="TELEGRAM_REFERENCE_INCOMPLETE")
        authors[marked] = author
        if type(author).__name__ == "User" and getattr(author, "is_self", False) is True:
            if own is not None:
                raise TelegramRuntimeError("Telegram history returned ambiguous account metadata.",
                                           code="TELEGRAM_REFERENCE_INCOMPLETE")
            own = author
    page = {"schemaVersion": 1, "protocol": "telegram-conversation-history/v1",
            "reference": {key: observed[key] for key in ("id", "revision", "conversationKey")},
            "messages": [], "nextBeforeId": None,
            "readState": {"mode": "history-only", "marksRead": False, "readReceiptsSent": False,
                          "viewsRegistered": False}}
    for row in rows:
        if type(row).__name__ == "MessageEmpty":
            # Telegram may keep an inaccessible/deleted slot without a peer or
            # body in this exact peer's raw vector. It advances only the local
            # offset. No sender, content, or cause of absence is inferred.
            page["nextBeforeId"] = str(row.id)
            continue
        service = type(row).__name__ == "MessageService"
        text = "" if service else getattr(row, "message", None)
        outgoing = getattr(row, "out", None)
        if type(outgoing) is not bool or not isinstance(text, str) or not isinstance(row.date, datetime):
            raise TelegramRuntimeError("Telegram history message metadata is incomplete.",
                                       code="TELEGRAM_REFERENCE_INCOMPLETE")
        peer = row.peer_id
        sender = getattr(row, "from_id", None)
        if sender is None and not outgoing and (type(peer).__name__ == "PeerUser"
                or type(peer).__name__ == "PeerChannel" and getattr(row, "post", False) is True):
            sender = peer
        author = None
        if type(sender).__name__ in {"PeerUser", "PeerChat", "PeerChannel"}:
            author = authors.get(marked_peer_id(sender))
            if author is None and type(entity).__name__ == "User" and not outgoing and marked_peer_id(sender) == peer_id:
                author = entity
        elif sender is None and outgoing and type(peer).__name__ == "PeerUser":
            author = own
        identity = public_entity(author) if author is not None else {}
        projected = {"text": text, "sentAt": format_utc_datetime(row.date), "outgoing": outgoing,
                     "mediaType": message_media_type(row),
                     "sender": ({"displayName": identity["title"], "username": identity["username"]}
                                if identity.get("title") or identity.get("username") else None),
                     "forwarded": getattr(row, "fwd_from", None) is not None}
        if service:
            projected["service"] = True
        # Match the exact compact stdout encoding, including the candidate
        # offset and the platform's line ending. The first row that
        # will not fit is fetched again from the last DELIVERED native ID.
        candidate = {**page, "messages": [*page["messages"], projected], "nextBeforeId": str(row.id)}
        encoded = json.dumps({"ok": True, **candidate}, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) + len(os.linesep) > HISTORY_PAGE_BYTES:
            if not page["messages"]:
                raise TelegramRuntimeError("One Telegram history message exceeds the page bound.",
                                           code="TELEGRAM_REFERENCE_INCOMPLETE")
            break
        page = candidate
    return page


async def command_message_read_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    exact_reference = getattr(args, "command", None) == "read-reference"
    if exact_reference:
        validate_reference_read(args)
    original_input = read_original_media_input() if exact_reference else None
    reference = message_reference(args)
    client = build_client(args, identity)
    failure = None
    stage = "authorization"
    try:
        await ensure_authorized(client)
        if exact_reference:
            # Validate account/company/device correlation BEFORE fetching the
            # private body. Native IDs can coincide in two different accounts;
            # an old task mapping must not silently read the replacement one.
            stage = "conversation_binding"
            conversation_key = await reference_conversation_key(client, identity, args)
        # Keep owner/assistant revision reads and all mutation callers on
        # their existing error contracts.
        entity, message = await resolve_message_target(client, reference, diagnose_read=not exact_reference,
                                                      diagnose_reference=exact_reference)
        if exact_reference:
            stage = "semantic_revision"
            _functions, _types, utils, _events, _markdown = import_telethon_workflows()
            observed = monitor_message(message, utils, kind="new", channel_peer=int(args.chat))
            observed["conversationKey"] = conversation_key
            if observed["revision"] != args.expected_revision:
                raise TelegramRuntimeError("The observed Telegram message changed; retain the original reference.", code="TELEGRAM_REFERENCE_CHANGED")
            if getattr(args, "history_page", False):
                if observed["outgoing"]:
                    raise TelegramRuntimeError("History requires the exact incoming Telegram original.",
                                               code="TELEGRAM_REFERENCE_SCOPE_CHANGED")
                stage = "message_projection"
                page = await reference_history_page(client, entity, utils, observed, getattr(args, "history_before_id", None))
                # A page request can race an account replacement, an edit or
                # loss of access. Recheck the original before exposing any row.
                stage = "conversation_binding"
                await reference_conversation_key(client, identity, args)
                stage = "semantic_revision"
                _entity, current = await resolve_message_target(client, reference, diagnose_reference=True)
                if monitor_message(current, utils, kind="new", channel_peer=int(args.chat))["revision"] != args.expected_revision:
                    raise TelegramRuntimeError("The original Telegram message changed during history read.",
                                               code="TELEGRAM_REFERENCE_CHANGED")
                return page
            # The ordinary safe field projection is shared, but its optional
            # reply/context resolver is deliberately NOT called: one queued
            # reference may not fetch a quoted message or neighboring history.
            stage = "message_projection"
            normalized = public_message(message)
            # Telegram can omit from_id (and the SDK sender cache) on a
            # private incoming message. The already resolved exact peer is
            # sufficient only when it is the frozen native user sender.
            if (normalized["sender"] is None and not observed["outgoing"] and type(entity).__name__ == "User"
                    and type(entity.id) is int and str(entity.id) == observed["senderUserId"] == args.chat
                    and type(message.peer_id).__name__ == "PeerUser"):
                normalized["sender"] = public_entity(entity)
            normalized["link"] = message_link(entity, message.id)
            if normalized["textTruncated"]:
                raise TelegramRuntimeError("The exact Telegram text exceeds its read bound; no complete read was delivered.", code="TELEGRAM_REFERENCE_INCOMPLETE")
            original_audio = None
            if original_input is not None:
                stage = "original_audio"
                original_audio = await read_original_audio(client, message, original_input)
                # The download may outlive an edit/delete. Re-resolve this SAME
                # native peer/ID and semantic revision before releasing either
                # caption or receipt. Do not silently adopt a new original.
                stage = "media_revalidation"
                _entity, current = await resolve_message_target(client, reference, diagnose_reference=True)
                if monitor_message(current, utils, kind="new", channel_peer=int(args.chat))["revision"] != args.expected_revision:
                    raise TelegramRuntimeError("The original Telegram message changed during media read.", code="TELEGRAM_REFERENCE_CHANGED")
            return {"schemaVersion": 1, "protocol": "telegram-message-read/v1",
                    "reference": {key: value for key, value in observed.items() if key != "kind"},
                    "message": normalized,
                    **({"originalAudio": original_audio} if original_input is not None else {}),
                    "coverage": {"textComplete": True, "attachmentsContentRead": False, "contextIncluded": False},
                    "readState": {"mode": "history-only", "marksRead": False, "readReceiptsSent": False, "viewsRegistered": False}}
        normalized = (await public_messages([message], entity))[0]
        result = {"chat": public_entity(entity), "message": normalized,
                  "readState": {"mode": "history-only", "marksRead": False}}
        if getattr(args, "context", 0):
            # get_messages already knows the exact peer. Pass it explicitly for
            # context even when Telethon has not populated the message cache.
            result["context"] = await public_search_context(client, message, args.context, chat=entity)
        return result
    except TelegramRuntimeError as error:
        failure = error
        if exact_reference and error.code not in {"TELEGRAM_REFERENCE_CHANGED", "TELEGRAM_REFERENCE_INCOMPLETE", "TELEGRAM_REFERENCE_SCOPE_CHANGED"}:
            failure = reference_read_failure(error, stage=stage)
            if failure is not error:
                raise failure from error
        raise
    except Exception as error:
        failure = (reference_read_failure(error, stage=stage) if exact_reference else
                   TelegramRuntimeError("Cannot read the selected Telegram message; no action was taken."))
        raise failure from error
    finally:
        try:
            await client.disconnect()
        except Exception as error:
            # Do not replace a proven changed/unavailable result with raw SDK
            # diagnostics. A failed cleanup also cannot publish a new success.
            if failure is None:
                if exact_reference:
                    raise reference_read_failure(error, stage="cleanup") from error
                raise TelegramRuntimeError("Telegram read cleanup failed; no result was delivered.",
                                           code="TELEGRAM_REFERENCE_UNAVAILABLE" if exact_reference else None) from error


def validate_reference_ack(args: argparse.Namespace) -> dict[int, str]:
    """An ACK needs exact host-attested revisions, never a guessed maximum ID.

    Native readHistory marks a RANGE. The host must durably attest each incoming
    reference (model delivery or the legacy committed-processing profile); this
    provider additionally proves that no unread incoming row is missing. Own
    outgoing rows never become incoming unread work. Neither CLI flags nor
    hashes replace the host's native read-proof/profile/ACK-lease checks.
    """
    validate_reference_read(args)
    entries = getattr(args, "covered_reference", None)
    if (type(getattr(args, "confirm", None)) is not bool
            or type(getattr(args, "verify_only", None)) is not bool
            or args.confirm == args.verify_only or not isinstance(entries, list)
            or len(entries) > 100 or args.message_id >= 2**31 - 1):
        raise TelegramRuntimeError("An exact ACK mode and bounded processed range are required.", code="TELEGRAM_ACK_INPUT_INVALID")
    covered = {}
    for entry in entries:
        match = re.fullmatch(r"([1-9]\d{0,9}):([a-f0-9]{64})", entry) if isinstance(entry, str) else None
        if not match or not 0 < int(match[1]) <= args.message_id or int(match[1]) in covered:
            raise TelegramRuntimeError("Processed range references are invalid.", code="TELEGRAM_ACK_INPUT_INVALID")
        covered[int(match[1])] = match[2]
    if args.confirm and covered.get(args.message_id) != args.expected_revision:
        raise TelegramRuntimeError("The target must be in the processed range.", code="TELEGRAM_ACK_INPUT_INVALID")
    return covered


def import_telethon_reference_ack():
    from telethon import utils
    from telethon.tl.functions.messages import GetPeerDialogsRequest, GetHistoryRequest, ReadHistoryRequest
    from telethon.tl.functions.channels import ReadHistoryRequest as ReadChannelHistoryRequest
    from telethon.tl.types import InputDialogPeer
    return GetPeerDialogsRequest, GetHistoryRequest, ReadHistoryRequest, ReadChannelHistoryRequest, InputDialogPeer, utils


async def command_reference_ack_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    covered = validate_reference_ack(args)
    client = None
    attempted, failure, observed = False, None, None
    def ack_error(code, message):
        return TelegramRuntimeError(message, code=code, details={"writeAttempted": attempted,
            "writeOutcome": "unknown" if attempted else "not_attempted", "automaticRetryAllowed": False})
    try:
        if args.confirm:
            assert_send_allowed(identity, confirmed=True)
        client = build_client(args, identity)
        await ensure_authorized(client)
        conversation_key = await reference_conversation_key(client, identity, args)
        Dialogs, History, Read, ReadChannel, InputDialog, utils = import_telethon_reference_ack()
        def exact_peer(value, constructors):
            # Verify native constructor AND integer identity before accepting a
            # counter. An alias, empty peer or Python bool is not proof of the
            # account-bound conversation retained by the original ACK attempt.
            field = constructors.get(type(value).__name__)
            identifier = getattr(value, field, None) if field else None
            if type(identifier) is not int or not 0 < identifier < 2**63:
                return False
            marked = utils.get_peer_id(value)
            return type(marked) is int and marked == int(args.chat)

        if args.verify_only:
            # Reconcile the historical range, not the current message body.
            # Edits/deletions do not rewind Telegram's native inbox counter.
            # The account/HMAC check above still precedes every peer/counter
            # read; this branch cannot fetch history or dispatch readHistory.
            entity = await resolve_entity(client, args.chat)
            if not exact_peer(entity, {"User": "id", "Chat": "id", "Channel": "id"}):
                raise ack_error("TELEGRAM_ACK_UNAVAILABLE", "The exact read boundary peer is unavailable.")
            # Echo only the original attempt's identity. In particular, do not
            # invent a current content revision, sender or successful body read.
            observed = {"id": f"message:{args.chat}:{args.message_id}",
                "revision": args.expected_revision, "chatId": args.chat,
                "messageId": str(args.message_id), "conversationKey": conversation_key}
        else:
            # A NEW write retains exact current-body revision and full unread
            # coverage checks. Verify-only recovery never weakens this admission.
            entity, native = await resolve_message_target(client, message_reference(args))
        # Forum topics have independent read counters; a dialog-wide range is
        # not a substitute. Keep them closed until their own native contract.
        if getattr(entity, "forum", False):
            raise ack_error("TELEGRAM_ACK_RANGE_UNSUPPORTED", "Topic read ranges require a separate native contract.")
        if not args.verify_only:
            observed = monitor_message(native, utils, kind="new", channel_peer=int(args.chat))
            observed["conversationKey"] = conversation_key
            if observed["revision"] != args.expected_revision:
                raise ack_error("TELEGRAM_REFERENCE_CHANGED", "The processed Telegram message changed.")
        peer = await client.get_input_entity(entity)
        if args.verify_only and not exact_peer(peer, {"InputPeerUser": "user_id",
                "InputPeerChat": "chat_id", "InputPeerChannel": "channel_id"}):
            raise ack_error("TELEGRAM_ACK_UNAVAILABLE", "The exact read boundary input peer is unavailable.")
        async def read_boundary():
            response = await client(Dialogs(peers=[InputDialog(peer=peer)]))
            rows = getattr(response, "dialogs", None)
            if (not isinstance(rows, list) or len(rows) != 1 or type(rows[0]).__name__ != "Dialog"
                    or not exact_peer(getattr(rows[0], "peer", None),
                        {"PeerUser": "user_id", "PeerChat": "chat_id", "PeerChannel": "channel_id"})):
                raise ack_error("TELEGRAM_ACK_UNAVAILABLE", "The exact read boundary is unavailable.")
            return monitor_int(getattr(rows[0], "read_inbox_max_id", None))
        before = await read_boundary()
        if before < args.message_id and args.confirm:
            # A short history page does NOT prove exhaustion. At most 100
            # processed rows are allowed, followed by one explicit empty
            # continuation probe. This bounds native work without skipping an
            # unseen/service/foreign row or trusting contiguous numeric IDs.
            offset, seen = args.message_id + 1, set()
            for page_index in range(2):
                result = await client(History(peer=peer, offset_id=offset, offset_date=None, add_offset=0,
                    limit=100 if page_index == 0 else 1, max_id=args.message_id + 1, min_id=before, hash=0))
                rows = getattr(result, "messages", None)
                if type(result).__name__ not in {"Messages", "MessagesSlice", "ChannelMessages"} or not isinstance(rows, list) or len(rows) > (100 if page_index == 0 else 1):
                    raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "The unread range cannot be proved complete.")
                if not rows:
                    break
                if page_index:
                    raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "The unread range exceeds the processed page.")
                for row in rows:
                    if type(row).__name__ != "Message":
                        raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "An unsupported unread row remains.")
                    ref = monitor_message(row, utils, kind="new", channel_peer=int(args.chat))
                    current = int(ref["messageId"])
                    if not before < current < offset:
                        raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "The unread history order or range changed.")
                    # The shared projector has already validated the exact
                    # peer, Message constructor, bounded content and BOOLEAN
                    # native out flag. Own replies may sit between incoming
                    # IDs but cannot be read_inbox work. Still advance/check
                    # every ID and the empty probe; never skip an uncovered
                    # incoming row, foreign peer or unknown direction.
                    if ref["outgoing"] is not True and covered.get(current) != ref["revision"]:
                        raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "An incoming unread message lacks its current host-attested revision.")
                    offset = current
                    seen.add(current)
            else:
                raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "The unread range has no verified end.")
            if args.message_id not in seen:
                raise ack_error("TELEGRAM_ACK_RANGE_INCOMPLETE", "The unread target is missing from history.")
            # Recheck local read-only policy immediately before the ONLY write.
            # New messages have higher IDs and stay outside this fixed range.
            assert_send_allowed(identity, confirmed=True)
            attempted = True
            reply = await client(ReadChannel(channel=entity, max_id=args.message_id) if type(entity).__name__ == "Channel"
                                 else Read(peer=peer, max_id=args.message_id))
            if type(entity).__name__ == "Channel":
                if reply is not True:
                    raise ack_error("TELEGRAM_ACK_OUTCOME_UNKNOWN", "The Telegram read receipt is unconfirmed.")
            elif type(reply).__name__ != "AffectedMessages":
                raise ack_error("TELEGRAM_ACK_OUTCOME_UNKNOWN", "The Telegram read receipt is unconfirmed.")
            after = await read_boundary()
            if after < args.message_id:
                raise ack_error("TELEGRAM_ACK_OUTCOME_UNKNOWN", "The native read boundary did not confirm the receipt.")
        else:
            after = before
        return {"schemaVersion": 1, "protocol": "telegram-message-ack/v1",
            "reference": {key: value for key, value in observed.items() if key != "kind"},
            "readState": {"acknowledged": after >= args.message_id, "writeAttempted": attempted,
                "writeOutcome": "confirmed" if attempted else "not_attempted", "automaticRetryAllowed": False,
                "viewsRegistered": False, "verifyOnly": args.verify_only, "snapshotAtomic": False}}
    except Exception as error:
        if isinstance(error, TelegramRuntimeError) and not attempted and error.code in {
                "TELEGRAM_REFERENCE_CHANGED", "TELEGRAM_REFERENCE_SCOPE_CHANGED", "TELEGRAM_ACK_RANGE_INCOMPLETE", "TELEGRAM_ACK_RANGE_UNSUPPORTED"}:
            failure = error
        else:
            failure = ack_error("TELEGRAM_ACK_OUTCOME_UNKNOWN" if attempted else "TELEGRAM_ACK_UNAVAILABLE",
                "Telegram read receipt outcome is unknown; reconcile without writing." if attempted else "Telegram read receipt preflight failed; no write was attempted.")
        if failure is error:
            raise
        raise failure from error
    finally:
        try:
            if client is not None:
                await client.disconnect()
        except Exception as error:
            if failure is None:
                raise ack_error("TELEGRAM_ACK_OUTCOME_UNKNOWN" if attempted else "TELEGRAM_ACK_UNAVAILABLE",
                    "Telegram read receipt cleanup failed; reconcile without writing.") from error


async def command_thread_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    reference = message_reference(args)
    functions, _types, utils, _events, _markdown = import_telethon_workflows()
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        entity, selected = await resolve_message_target(client, reference)
        if getattr(entity, "broadcast", False):
            entity, selected = await discussion_root(client, entity, selected.id)
        if type(entity).__name__ != "Channel":
            raise TelegramRuntimeError("Telegram threads require a supergroup; use read --context for a private dialog.")
        root_id = (message_thread_id(selected)
                   or getattr(getattr(selected, "reply_to", None), "reply_to_msg_id", None) or selected.id)
        root = exact_provider_message(await client.get_messages(entity, ids=root_id), entity, root_id, utils)
        request_limit = min(args.limit + 1, 100)
        response = await client(functions.GetRepliesRequest(
            peer=entity, msg_id=root_id, offset_id=args.before_id or 0,
            offset_date=None, add_offset=0, limit=request_limit, max_id=0, min_id=0, hash=0,
        ))
        raw = hydrate_messages(client, response, utils)
        for message in raw:
            exact_provider_message(message, entity, message.id, utils)
            header = getattr(message, "reply_to", None)
            if (message.id != root_id and message_thread_id(message) != root_id
                    and getattr(header, "reply_to_msg_id", None) != root_id):
                raise TelegramRuntimeError("Telegram returned a message outside the selected thread.")
        # The extra row proves whether another bounded page exists. Return a
        # chronological page, but continue from its oldest exclusive ID.
        unique = {m.id: m for m in raw if m.id != root_id}
        descending = sorted(unique.values(), key=lambda m: m.id, reverse=True)
        # Telegram caps one getReplies response at 100. A full provider page
        # without a look-ahead row is not evidence that the thread ended.
        has_more = len(descending) > args.limit or len(raw) >= request_limit
        chosen = descending[:args.limit]
        return {
            "chat": public_entity(entity), "root": (await public_messages([root], entity))[0],
            "messages": await public_messages(list(reversed(chosen)), entity),
            "coverage": {"returned": len(chosen), "limit": args.limit, "hasMore": has_more,
                         "nextBeforeId": chosen[-1].id if has_more else None,
                         "complete": not has_more and args.before_id is None,
                         "pageComplete": True, "snapshotStable": False},
            "readState": {"mode": "history-only", "marksRead": False},
        }
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Cannot read the Telegram thread; access or provider response is unavailable.") from error
    finally:
        await client.disconnect()


async def command_reply_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    exact_reference = getattr(args, "command", None) == "reply-reference"
    if exact_reference:
        validate_owner_reply_input(args)
    reference = message_reference(args)
    owner_payload = read_owner_reply_payload() if exact_reference else None
    text = owner_payload["text"] if exact_reference else outgoing_text(args)
    rich_owner = exact_reference and owner_payload.get("schemaVersion") == 2
    document = owner_payload.get("document") if rich_owner else None
    verify_message_id = getattr(args, "verify_message_id", None) if exact_reference else None
    if verify_message_id is not None and (not rich_owner or type(verify_message_id) is not int
            or not args.message_id < verify_message_id < 2**31):
        raise TelegramRuntimeError("Exact rich-reply verification requires one later candidate.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID")
    if rich_owner and owner_payload.get("legacyPlainVerification") and (verify_message_id is None or document is not None):
        raise TelegramRuntimeError("Legacy comparison is read-only and text-only.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID")
    _functions, _types, utils, _events, markdown = import_telethon_workflows()
    expected_text, expected_entities = (text, []) if exact_reference and not rich_owner else markdown.parse(text)
    if rich_owner and (not expected_text.strip() or len(expected_text.encode("utf-16-le")) // 2 > 4096
            or len(expected_entities) > 1000):
        raise TelegramRuntimeError("Rich reply exceeds its text/entity bound.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID")
    # A document and its caption are ONE provider mutation. Never silently
    # split an oversized answer into a text send followed by a second upload.
    if document and len(expected_text.encode("utf-16-le")) // 2 > 1024:
        raise TelegramRuntimeError("Document caption exceeds its bound.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID")
    photo_upload = None
    frozen_document = freeze_owner_reply_document(document) if document and verify_message_id is None else None
    selected_author = getattr(args, "send_as", None) is not None
    quoted = getattr(args, "quote_text", None) is not None
    if getattr(args, "quote_offset", None) is not None and not quoted:
        raise TelegramRuntimeError("--quote-offset requires --quote-text.")
    if not selected_author and not quoted and (getattr(args, "dry_run", False) or getattr(args, "approval_hash", None)):
        raise TelegramRuntimeError("--dry-run/--approval-hash on reply require --send-as or --quote-text.")
    mode = assert_send_allowed(identity, confirmed=args.confirm) if not (selected_author or quoted or verify_message_id is not None) else None
    schedule_at = parse_schedule_at(args.schedule_at) if args.schedule_at else None
    client = build_client(args, identity)
    started = False
    preparing_preview = False
    try:
        await ensure_authorized(client)
        if exact_reference:
            conversation_key = await reference_conversation_key(client, identity, args)
        entity, target = await resolve_message_target(client, reference)
        if exact_reference:
            observed = monitor_message(target, utils, kind="new", channel_peer=int(args.chat))
            if (type(entity).__name__ != "User" or utils.get_peer_id(entity) != int(args.expected_owner_id)
                    or observed["revision"] != args.expected_revision
                    or observed.get("senderNamespace") != "telegram_user_id"
                    or observed.get("senderUserId") != args.expected_owner_id
                    or observed.get("outgoing") is not False or observed.get("forwarded") is not False
                    or observed.get("viaBot") is not False):
                raise TelegramRuntimeError("The exact private owner message changed or is unavailable.", code="TELEGRAM_OWNER_REPLY_UNAVAILABLE")
        # A reply to a channel post is a comment in its discussion group.
        # Sending to the broadcast peer would publish an unrelated channel post.
        if getattr(entity, "broadcast", False):
            entity, target = await discussion_root(client, entity, target.id)
        # From here on the original (or its discussion root) is known. A
        # failed account lookup or preview must not suggest a different ID.
        preparing_preview = getattr(args, "dry_run", False)
        if quoted:
            f, t, u, md = import_interaction_tools().api(sys.modules[__name__])
            return await import_conversation_tools().delivery(client, entity, target, args, identity,
                       await client.get_me(), sys.modules[__name__], f, t, u, md)
        if selected_author:
            return await import_interaction_tools().explicit_send(client, entity, target, args, identity,
                       await client.get_me(), sys.modules[__name__], utils, markdown)
        def owner_matches(message):
            # The SAME SDK parser supplies both send and read-only comparison.
            # A raw Markdown string is not equal to Telegram's rendered text;
            # conversely equal labels with another TextUrl are not the same
            # answer. No native entities or private bodies cross the receipt.
            legacy_plain = (verify_message_id is not None and rich_owner
                            and owner_payload.get("legacyPlainVerification") is True
                            and getattr(message, "message", None) == text
                            and not (getattr(message, "entities", None) or []))
            if (getattr(message, "out", None) is not True
                    or getattr(message, "reply_to_msg_id", None) != target.id
                    or not legacy_plain and getattr(message, "message", None) != expected_text):
                return False
            if rich_owner and not legacy_plain and provider_content_digest(getattr(message, "entities", None) or []) != provider_content_digest(expected_entities):
                return False
            top = message_thread_id(target)
            return top is None or message_thread_id(message) == top

        def owner_receipt(protocol):
            return {"schemaVersion": 2 if rich_owner else 1, "protocol": protocol,
                    "reference": {"id": observed["id"], "revision": observed["revision"], "conversationKey": conversation_key},
                    "replyToMessageId": target.id, "automaticRetryAllowed": False}

        async def document_matches(message):
            # The filename/size and the actual downloaded bytes must agree.
            # A matching caption or a generic hasMedia flag is insufficient.
            # Reads remain memory-only, bounded by native document size, and
            # cannot upload or grant a retry after an unknown send.
            if document is None:
                return getattr(message, "media", None) is None
            native = getattr(message, "document", None)
            names = [getattr(a, "file_name", None) for a in getattr(native, "attributes", [])
                     if type(a).__name__ == "DocumentAttributeFilename"]
            if (native is None or getattr(native, "size", None) != document["sizeBytes"]
                    or names != [document["fileName"]]):
                return False
            # Stream and hash instead of trusting download_media's unbounded
            # BytesIO allocation. Even an inconsistent provider stops after
            # the admitted size plus one bounded chunk, with no temp file.
            count, digest = 0, hashlib.sha256()
            stream = client.iter_download(native, request_size=65_536)
            try:
                async for chunk in stream:
                    if not isinstance(chunk, (bytes, memoryview)) or len(chunk) > 65_536:
                        return False
                    count += len(chunk)
                    if count > document["sizeBytes"]:
                        return False
                    digest.update(chunk)
            finally:
                await stream.close()
            return count == document["sizeBytes"] and hmac.compare_digest(digest.hexdigest(), document["sha256"])

        if verify_message_id is not None:
            # Verification has no send, upload, presence, policy write or ACK.
            # Missing/mismatching history remains negative evidence only; even
            # verified=False cannot authorize the caller to resend the answer.
            candidate = await client.get_messages(entity, ids=verify_message_id)
            verified = False
            if candidate is not None:
                exact_provider_message(candidate, entity, verify_message_id, utils)
                verified = owner_matches(candidate) and await document_matches(candidate)
                if verified:
                    import_authoring_tools().verify_delivery(candidate, args, sys.modules[__name__])
            return {**owner_receipt("telegram-owner-reply-read/v2"), "verified": verified, "messageId": verify_message_id}

        options = {"reply_to": target.id, "file": args.file, "parse_mode": None if exact_reference else TELEGRAM_TEXT_PARSE_MODE,
                   **import_authoring_tools().delivery_options(args)}
        if getattr(args, "as_photo", False):
            photo_upload, _ = import_authoring_tools().freeze_file(args, sys.modules[__name__])
            options["file"] = photo_upload
        if rich_owner:
            # Parse exactly once, pass native entities to the existing SDK
            # sender. It must not parse the rendered text a second time.
            options["formatting_entities"] = expected_entities
            if frozen_document is not None:
                options["file"] = frozen_document
                options["force_document"] = True
        if schedule_at is not None:
            assert_schedule_lead_time(schedule_at)
            options["schedule"] = schedule_at
        if exact_reference:
            await publish_online_presence(client)
        started = True
        sent = await client.send_message(entity, (expected_text if rich_owner else text) or None, **options)
        exact_provider_message(sent, entity, sent.id, utils)
        sent = await import_authoring_tools().delivery_readback(client, entity, sent, args, sys.modules[__name__])
        if not sent.out or getattr(sent, "reply_to_msg_id", None) != target.id or sent.message != expected_text:
            raise TelegramRuntimeError("The provider did not prove the exact reply target.")
        if rich_owner and not owner_matches(sent):
            raise TelegramRuntimeError("The provider did not prove exact reply formatting.")
        if rich_owner and not await document_matches(sent):
            raise TelegramRuntimeError("The provider did not prove exact reply document bytes.")
        top = message_thread_id(target)
        if top is not None and message_thread_id(sent) != top:
            raise TelegramRuntimeError("The provider did not prove the exact reply thread.")
        if schedule_at is not None and normalize_schedule_datetime(sent.date) != schedule_at:
            raise TelegramRuntimeError("The provider did not prove the requested reply delivery time.")
        if exact_reference:
            # Only structural native evidence crosses the private host pipe.
            # The response cannot echo the answer, original text or recipient's
            # profile, and it grants neither processing nor read-history ACK.
            return {**owner_receipt("telegram-owner-reply/v2" if rich_owner else "telegram-owner-reply/v1"),
                    "sent": True, "messageId": sent.id}
        return {"sent": schedule_at is None, "scheduled": schedule_at is not None,
                "scheduledAt": format_utc_datetime(schedule_at) if schedule_at else None,
                "chat": public_entity(entity), "replyToMessageId": target.id,
                "message": (await public_messages([sent], entity))[0], "policyMode": mode,
                "retryPolicy": "Do not retry automatically after an ambiguous failure."}
    except Exception as error:
        if started:
            if isinstance(error, TelegramRuntimeError) and error.code == "TELEGRAM_ACTION_OUTCOME_UNKNOWN":
                raise
            raise TelegramRuntimeError("Telegram reply result is ambiguous. Read the exact chat/queue; do not retry or change transport.") from error
        if isinstance(error, TelegramRuntimeError):
            raise
        if preparing_preview:
            raise TelegramRuntimeError("The Telegram reply target was verified, but preview preparation failed. Nothing was sent.") from error
        raise TelegramRuntimeError("Cannot validate the Telegram reply target; nothing was sent.") from error
    finally:
        if photo_upload is not None:
            photo_upload.close()
        if frozen_document is not None:
            frozen_document.close()
        try:
            await client.disconnect()
        except Exception as error:
            if selected_author or quoted:
                raise TelegramRuntimeError("Telegram cleanup failed; verify exact chat/queue before retrying.",
                    code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if not args.dry_run else None) from error
            raise


async def command_read_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    if getattr(args, "link", None) or getattr(args, "message_id", None):
        return await command_message_read_async(args, identity)
    if not getattr(args, "chat", None) or getattr(args, "context", 0):
        raise TelegramRuntimeError("Recent read needs --chat; --context needs an exact --message-id or --link.")
    client = build_client(args, identity)
    await ensure_authorized(client)
    try:
        entity = await resolve_entity(client, args.chat)
        raw_messages = [item async for item in client.iter_messages(entity, limit=args.limit)]
        messages = await public_messages(raw_messages, entity)
        return {"chat": public_entity(entity), "messages": messages}
    finally:
        await client.disconnect()


async def command_scheduled_async(
    args: argparse.Namespace,
    identity: Identity,
) -> dict[str, Any]:
    """Read one exact chat's server-side scheduled queue without opening history."""

    client = build_client(args, identity)
    await ensure_authorized(client)
    try:
        entity = await resolve_entity(client, args.chat)
        # GetScheduledHistory has no pagination parameters and Telegram returns
        # the queue as one provider response. ``limit=None`` lets Telethon keep
        # its reported total intact; the runtime sorts and caps agent-visible
        # JSON only after that bounded provider queue has been materialized.
        provider_page = await client.get_messages(
            entity,
            limit=None,
            scheduled=True,
        )
        raw_messages = list(provider_page)
        scheduled_rows: list[tuple[datetime, Any]] = []
        for message in raw_messages:
            message_id = nonnegative_integer(getattr(message, "id", None))
            if message_id is None or message_id == 0:
                raise TelegramRuntimeError(
                    "Telegram returned a scheduled message without a stable queue id."
                )
            raw_scheduled_at = getattr(message, "date", None)
            if not isinstance(raw_scheduled_at, datetime):
                raise TelegramRuntimeError(
                    "Telegram returned a scheduled message without a valid delivery time."
                )
            scheduled_rows.append(
                (normalize_schedule_datetime(raw_scheduled_at), message)
            )

        # Telegram's raw ordering is provider-defined. Showing the next due
        # message first makes a capped response useful and deterministic.
        scheduled_rows.sort(
            key=lambda row: (row[0], int(getattr(row[1], "id")))
        )
        selected_rows = scheduled_rows[: args.limit]
        selected_messages = [message for _scheduled_at, message in selected_rows]
        messages = await public_messages(selected_messages, entity)
        for message, (scheduled_at, raw_message) in zip(messages, selected_rows):
            repeat_period = nonnegative_integer(
                getattr(raw_message, "schedule_repeat_period", None)
            )
            message["scheduled"] = True
            message["scheduledAt"] = format_utc_datetime(scheduled_at)
            # Telegram may return recurring queue entries created by another
            # client even though this runtime intentionally creates only
            # one-shot schedules. Exposing the interval prevents an agent from
            # presenting a recurring delivery as a one-time message.
            message["repeatPeriodSeconds"] = repeat_period or None

        provider_total = nonnegative_integer(getattr(provider_page, "total", None))
        reported_total = max(provider_total or 0, len(raw_messages))
        provider_complete = provider_total is None or provider_total <= len(raw_messages)
        has_more = reported_total > len(messages)
        limit_reached = len(raw_messages) > args.limit
        complete = provider_complete and not has_more
        incomplete_reason = None
        if not provider_complete:
            incomplete_reason = "provider_result_incomplete"
        elif has_more:
            incomplete_reason = "result_limit_reached"
        return {
            "scope": "exact_chat_scheduled_queue",
            "chat": public_entity(entity),
            "messages": messages,
            "coverage": {
                "returned": len(messages),
                "reportedTotal": reported_total,
                "limit": args.limit,
                "hasMore": has_more,
                "limitReached": limit_reached,
                "complete": complete,
                "incompleteReason": incomplete_reason,
            },
            "readState": {
                "mode": "scheduled-queue-only",
                "marksIncomingRead": False,
            },
            "securityBoundary": "chat-only",
        }
    finally:
        await client.disconnect()


def search_filter_spec(args: argparse.Namespace) -> dict[str, Any] | None:
    media = getattr(args, "media_type", "any")
    sender = getattr(args, "from_user", None)
    chat_type = getattr(args, "chat_type", None)
    folder_id = getattr(args, "folder_id", None)
    folder = getattr(args, "folder", None)
    if folder is not None and (not isinstance(folder, str) or not folder.strip() or len(folder) > MAX_ENTITY_TITLE_CHARS):
        raise TelegramRuntimeError("Folder reference is empty or too long.")
    if chat_type is not None and not (getattr(args, "global_search", False) or folder is not None):
        raise TelegramRuntimeError("--chat-type requires search --global or --folder.")
    if folder_id is not None and not getattr(args, "global_search", False):
        raise TelegramRuntimeError("--chat-type and --folder-id require search --global.")
    if chat_type not in (None, "user", "group", "channel"):
        raise TelegramRuntimeError("Unknown global search chat type.")
    if folder_id is not None and (type(folder_id) is not int or folder_id not in (0, 1)):
        raise TelegramRuntimeError("Global --folder-id accepts only 0 (main) or 1 (archive); custom folders use --folder.")
    if getattr(args, "before_id", None) and getattr(args, "global_search", False):
        raise TelegramRuntimeError("Global search continues only with --cursor, not --before-id.")
    since_value, until_value = getattr(args, "since", None), getattr(args, "until", None)
    if (media == "any" and not sender and not since_value and not until_value
            and chat_type is None and folder_id is None and folder is None):
        return None
    if sender and getattr(args, "global_search", False):
        # searchGlobal has no from_id parameter. Searching InputPeerEmpty would
        # silently drop supergroups/channels, so never substitute that API.
        raise TelegramRuntimeError("--from requires search --chat; Telegram global search has no sender filter.")
    if (getattr(args, "global_search", False) and media == "any"
            and not getattr(args, "query", None)):
        raise TelegramRuntimeError("Global search needs text or a media filter; dates alone require --chat.")
    try:
        zone = ZoneInfo(getattr(args, "timezone", DEFAULT_EXPORT_TIMEZONE))
    except (ZoneInfoNotFoundError, ValueError) as error:
        raise TelegramRuntimeError("Unknown search timezone.") from error
    since = parse_export_boundary(since_value, zone, "--since") if since_value else None
    until = parse_export_boundary(until_value, zone, "--until") if until_value else None
    if since is not None and until is not None and since >= until:
        raise TelegramRuntimeError("Search --since must be earlier than --until.")

    def provider_boundary(value, *, minimum):
        if value is None:
            return None
        # Telegram stores dates in whole seconds and both native bounds are
        # strict. Round the public half-open boundaries upward before making
        # min_date exclusive; truncating a fractional datetime would admit an
        # older hit at since and lose a valid hit immediately before until.
        seconds = math.ceil(value.timestamp()) - (1 if minimum else 0)
        if not (0 if minimum else 1) <= seconds < 2**31:
            # Telethon wraps out-of-range dates into a signed 32-bit value.
            # Reject them instead of searching a different historical period.
            raise TelegramRuntimeError("Search date is outside Telegram's supported timestamp range.")
        return datetime.fromtimestamp(seconds, tz=timezone.utc)

    _functions, types, _utils, _events, _markdown = import_telethon_workflows()
    global_arguments = {}
    public_scope = {}
    if chat_type is not None:
        if folder is None:
            global_arguments[{"user": "users_only", "group": "groups_only", "channel": "broadcasts_only"}[chat_type]] = True
        public_scope["chatType"] = chat_type
    if folder is not None:
        public_scope["folder"] = folder.strip()
    if folder_id is not None:
        global_arguments["folder_id"] = folder_id
        public_scope["folderId"] = folder_id
    return {"since": since, "until": until,
            "minDate": provider_boundary(since, minimum=True),
            "maxDate": provider_boundary(until, minimum=False),
            "mediaFilter": getattr(types, SEARCH_MEDIA_FILTERS[media])(),
            "globalArguments": global_arguments,
            "public": {"from": sender, "mediaType": media,
                       "since": format_utc_datetime(since) if since else None,
                       "until": format_utc_datetime(until) if until else None,
                       "timezone": str(zone), **public_scope}}


async def filtered_chat_search(client: Any, args: argparse.Namespace, query: str,
                               filters: dict[str, Any], radius: int, *,
                               entity: Any | None = None, raw_output: bool = False,
                               scan_budget: int = MAX_FILTERED_SEARCH_SCAN,
                               scan_progress: dict | None = None) -> dict[str, Any]:
    functions, _types, utils, _events, _markdown = import_telethon_workflows()
    if entity is None:
        entity = await resolve_entity(client, args.chat)
    sender = None
    sender_id = None
    if getattr(args, "from_user", None):
        # A bare numeric string is a phone/username lookup to Telethon. Use
        # the same exact-ID conversion as --chat before resolving InputPeer.
        author = await resolve_entity(client, args.from_user)
        sender_id = utils.get_peer_id(author)
        sender = await client.get_input_entity(author)
    private_chat = type(entity).__name__ == "User"
    # Telegram ignores from_id in private dialogs and can fail an RPC when
    # from_id is combined with a media filter, including in Saved Messages.
    # Keep the native media/text/date search and check the exact author over
    # its bounded result stream instead of retrying that unsupported request
    # or silently dropping the author's condition.
    local_author = sender is not None and (private_chat or filters["public"]["mediaType"] != "any")
    own_id = None
    if local_author and private_chat:
        me = await client.get_me()
        own_id = getattr(me, "id", None)
    raw = []
    seen = set()
    offset_id = getattr(args, "before_id", None) or 0
    provider_inexact = False
    provider_exhausted = False
    uncertain_row = False
    scanned = 0
    last_scanned_id = offset_id
    verify_locally = local_author or filters["since"] is not None or filters["until"] is not None
    for _page in range(MAX_FILTERED_SEARCH_PAGES):
        # Limit bounds matching results, not the number of native hits examined
        # by the local author/date check. A separate explicit ceiling bounds
        # work, and even an empty partial page has a resumable native offset.
        request_limit = min(100, scan_budget - scanned,
                            100 if verify_locally else args.limit + 1 - len(raw))
        if request_limit <= 0:
            break
        response = await client(functions.SearchRequest(
            peer=entity, q=query, filter=filters["mediaFilter"], min_date=filters["minDate"],
            max_date=filters["maxDate"], from_id=None if local_author else sender, offset_id=offset_id,
            add_offset=0, limit=request_limit, max_id=0, min_id=0, hash=0,
        ))
        batch = hydrate_messages(client, response, utils)
        if scan_progress is not None:
            # Count received work before validation: a failed peer/page must
            # not reset the shared budget and allow other chats to exceed it.
            scan_progress["scanned"] += min(len(batch), request_limit)
        provider_inexact = provider_inexact or bool(getattr(response, "inexact", False))
        if len(batch) > request_limit:
            raise TelegramRuntimeError("Telegram filtered search exceeded its bounded provider page.")
        for message in batch:
            exact_provider_message(message, entity, message.id, utils)
            if message.id in seen or (last_scanned_id and message.id >= last_scanned_id):
                raise TelegramRuntimeError("Telegram filtered search did not advance its result cursor.")
            seen.add(message.id)
            last_scanned_id = message.id
            scanned += 1
            if filters["since"] is not None or filters["until"] is not None:
                if not isinstance(getattr(message, "date", None), datetime):
                    uncertain_row = True
                    continue
                date = normalize_schedule_datetime(message.date)
                # Telegram may ignore max_date on media-only searches. Verify
                # both public half-open boundaries even when sent natively.
                if (filters["since"] is not None and date < filters["since"]
                        or filters["until"] is not None and date >= filters["until"]):
                    continue
            if local_author:
                actual_sender = getattr(message, "sender_id", None)
                if actual_sender is None and getattr(message, "from_id", None) is not None:
                    actual_sender = utils.get_peer_id(message.from_id)
                if actual_sender is None and private_chat:
                    actual_sender = own_id if getattr(message, "out", False) else utils.get_peer_id(entity)
                if actual_sender is None:
                    uncertain_row = True
                    continue
                if actual_sender != sender_id:
                    continue
            raw.append(message)
        provider_exhausted = len(batch) < request_limit
        if provider_exhausted or len(raw) > args.limit:
            break
        offset_id = last_scanned_id
    has_more = len(raw) > args.limit or not provider_exhausted
    selected = raw[:args.limit]
    messages = selected if raw_output else await public_messages(selected, entity)
    scan_limited = not provider_exhausted and len(raw) <= args.limit
    reasons = []
    if len(raw) > args.limit:
        reasons.append("result_limit_reached")
    if scan_limited:
        reasons.append("provider_scan_limit_reached")
    if provider_inexact:
        reasons.append("provider_result_inexact")
    if uncertain_row:
        reasons.append("result_author_or_date_unavailable")
    if getattr(args, "before_id", None):
        reasons.append("paginated_window")
    result = {"chat": public_entity(entity), "query": query, "messages": messages,
              "filters": filters["public"],
              "coverage": {"source": "messages.search", "returned": len(messages),
                           "limit": args.limit, "hasMore": has_more, "limitReached": len(raw) > args.limit,
                           "nextBeforeId": (selected[-1].id if selected else last_scanned_id) if has_more else None,
                           "complete": not has_more and not reasons,
                           "scanned": scanned, "scanLimit": scan_budget,
                           "scanLimitReached": scan_limited,
                           "authorFilter": "bounded_local" if local_author else "server" if sender is not None else "none",
                           "incompleteReasons": reasons,
                           "providerMayLimitResults": provider_inexact,
                           "snapshotStable": False}}
    context = None if raw_output else await attach_search_contexts(client, selected, messages, radius)
    if context is not None:
        result["contextCoverage"] = context
    return result


def search_budgets(args: argparse.Namespace) -> tuple[int, int]:
    """Validate bounds before authorization, including in-process callers."""

    values = (("--limit", args.limit, 200),
              ("--pages", getattr(args, "pages", DEFAULT_SEARCH_PAGES), MAX_SEARCH_PAGES),
              ("--page-size", getattr(args, "page_size", DEFAULT_SEARCH_PAGE_SIZE), 200))
    for label, value, maximum in values:
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= maximum:
            raise TelegramRuntimeError(f"Search {label} must be an integer from 1 to {maximum}.")
    return values[1][1], values[2][1]


def selected_search_references(args: argparse.Namespace) -> list[str]:
    value = getattr(args, "chat", None)
    values = [value] if isinstance(value, str) else value
    if not isinstance(values, list) or not 1 <= len(values) <= MAX_SEARCH_CHATS:
        raise TelegramRuntimeError(f"Search requires 1..{MAX_SEARCH_CHATS} exact chat references.")
    if any(not isinstance(item, str) or not item.strip() or len(item) > MAX_CHAT_REFERENCE_CHARS
           for item in values):
        raise TelegramRuntimeError("Search chat reference is empty or too long.")
    references = list(dict.fromkeys(item.strip() for item in values))
    if getattr(args, "before_id", None) and len(references) != 1:
        raise TelegramRuntimeError("--before-id requires one chat; multiple chats continue with --cursor.")
    if getattr(args, "before_id", None) and getattr(args, "cursor", None):
        raise TelegramRuntimeError("Use only one search continuation: --before-id or --cursor.")
    return references


def selected_cursor_key(query: str, references: list[str], filters: dict | None) -> str:
    return json.dumps({"query": query, "chats": sorted(references),
                       "filters": filters["public"] if filters else {}},
                      sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def selected_search_cursor(key: str, value: str | None = None, *, states: list | None = None,
                           seen: int = 0) -> dict | str | None:
    """Carry numeric progress only, bound to the complete selected scope.

    No query, message text, access hash or session credential is in the token.
    On resume every peer is resolved again and compared with the declared set;
    a cursor cannot add a chat or silently continue a different filter.
    """

    if states is not None:
        entries = [{"id": state["id"], "before": state["before"], "done": not state["hasMore"]}
                   for state in states if state["id"] is not None]
        payload = {"v": 2, "queryDigest": global_search_query_digest(key), "seen": seen, "chats": entries}
        token = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("ascii")).decode("ascii").rstrip("=")
        if len(token) > MAX_SELECTED_SEARCH_CURSOR_CHARS:
            raise TelegramRuntimeError("Selected-chat search cursor is too large.")
        return token
    if value is None:
        return None
    try:
        if not isinstance(value, str) or len(value) > MAX_SELECTED_SEARCH_CURSOR_CHARS or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
            raise ValueError()
        payload = json.loads(base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True).decode("ascii"))
        if not isinstance(payload, dict) or set(payload) != {"v", "queryDigest", "seen", "chats"} or type(payload["v"]) is not int or payload["v"] != 2:
            raise ValueError()
        if not secrets.compare_digest(str(payload["queryDigest"]), global_search_query_digest(key)):
            raise TelegramRuntimeError("Selected-chat search cursor does not belong to this query or chat set.")
        if type(payload["seen"]) is not int or not 0 <= payload["seen"] <= MAX_GLOBAL_SEARCH_CURSOR_RESULTS:
            raise ValueError()
        entries = payload["chats"]
        if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_SEARCH_CHATS:
            raise ValueError()
        ids = set()
        for entry in entries:
            if (not isinstance(entry, dict) or set(entry) != {"id", "before", "done"}
                    or type(entry["id"]) is not int or not 0 < abs(entry["id"]) < 2**63
                    or entry["id"] in ids or type(entry["before"]) is not int
                    or not 0 <= entry["before"] < 2**31 or type(entry["done"]) is not bool):
                raise ValueError()
            ids.add(entry["id"])
        return payload
    except TelegramRuntimeError:
        raise
    except (ValueError, TypeError, UnicodeError, KeyError) as error:
        raise TelegramRuntimeError("Selected-chat search cursor is invalid.") from error


def validate_owner_reply_input(args: argparse.Namespace) -> None:
    """A single original private peer, before bootstrap/credentials/network.

    The trusted host independently verifies the linked owner and durable
    one-attempt native receipt. CLI fields alone never supply that authority.
    Source writes never accept CLI body/file/format selectors, schedules,
    send-as, quote or arbitrary neighboring history. A signed host may supply
    the versioned caption and one independently admitted file via private stdin.
    """
    validate_reference_read(args)
    owner = getattr(args, "expected_owner_id", None)
    if (not isinstance(owner, str) or re.fullmatch(r"[1-9]\d{0,18}", owner) is None
            or owner != args.chat or getattr(args, "expected_conversation_key", None) is None
            or getattr(args, "confirm", False) is not True):
        raise TelegramRuntimeError("An exact private owner target is required.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID")


def read_owner_reply_input() -> str:
    """Compatibility accessor for the same bounded private stdin decoder."""
    return read_owner_reply_payload()["text"]


def read_owner_reply_payload() -> dict[str, Any]:
    """Versioned private stdin only, preserving the legacy plain-text ABI.

    Only the signed host may choose v2; no parser/recipient/path selector is
    exposed to the model or ordinary task CLI. Old hosts keep v1 exactly.
    """
    try:
        raw = sys.stdin.buffer.read(16_385)
        value = json.loads(raw.decode("utf-8", errors="strict")) if len(raw) <= 16_384 else None
        legacy = isinstance(value, dict) and set(value) == {"text"}
        rich = (isinstance(value, dict) and set(value) in ({"schemaVersion", "format", "text"},
                                                        {"schemaVersion", "format", "text", "document"},
                                                        {"schemaVersion", "format", "text", "legacyPlainVerification"})
                and type(value["schemaVersion"]) is int and value["schemaVersion"] == 2
                and value["format"] == "telegram-markdown"
                and ("legacyPlainVerification" not in value or value["legacyPlainVerification"] is True))
        text = value.get("text") if legacy or rich else None
        if (not isinstance(text, str) or not text.strip()
                or "\x00" in text or len(text.encode("utf-16-le", errors="strict")) // 2 > 4096):
            raise ValueError()
        if rich and "document" in value:
            doc = value["document"]
            if (not isinstance(doc, dict) or set(doc) not in ({"fileName", "sizeBytes", "sha256"},
                                                             {"filePath", "fileName", "sizeBytes", "sha256"})
                    or not isinstance(doc["fileName"], str) or not 1 <= len(doc["fileName"].encode("utf-8")) <= 255
                    or any(c in doc["fileName"] for c in ("/", "\\")) or any(ord(c) < 32 for c in doc["fileName"])
                    or doc["fileName"] in (".", "..")
                    or type(doc["sizeBytes"]) is not int or not 0 <= doc["sizeBytes"] <= 20 * 1024 * 1024
                    or not isinstance(doc["sha256"], str) or re.fullmatch(r"[0-9a-f]{64}", doc["sha256"]) is None
                    or "filePath" in doc and (not isinstance(doc["filePath"], str) or "\x00" in doc["filePath"]
                                              or not Path(doc["filePath"]).is_absolute())):
                raise ValueError()
        return value
    except (ValueError, UnicodeError, OSError, AttributeError) as error:
        raise TelegramRuntimeError("A bounded private reply body is required.", code="TELEGRAM_OWNER_REPLY_INPUT_INVALID") from error


def freeze_owner_reply_document(document: dict[str, Any]) -> io.BytesIO:
    """Open only the host-admitted original, then upload an immutable RAM copy.

    Local paths never become authority: the host binds ACL/head/source/receipt
    and exact bytes first. Reject links and special files before opening, and
    independently compare descriptor type, size and SHA-256 before any upload.
    Replacing the pathname after this read cannot replace the frozen bytes.
    """
    try:
        selected = Path(document["filePath"])
        for part in (selected, *selected.parents):
            info = part.lstat()
            # Windows junctions are reparse points but not necessarily Python
            # symlinks. The same refusal applies to every ancestor on all OSes.
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise ValueError()
        before = selected.lstat()
        if not stat.S_ISREG(before.st_mode) or before.st_size != document["sizeBytes"]:
            raise ValueError()
        fd = os.open(selected, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
        with os.fdopen(fd, "rb") as stream:
            actual = os.fstat(stream.fileno())
            if (not stat.S_ISREG(actual.st_mode) or actual.st_size != document["sizeBytes"]
                    or (before.st_dev, before.st_ino) != (actual.st_dev, actual.st_ino)):
                raise ValueError()
            body = stream.read(document["sizeBytes"] + 1)
        if (len(body) != document["sizeBytes"]
                or not hmac.compare_digest(hashlib.sha256(body).hexdigest(), document["sha256"])):
            raise ValueError()
        frozen = io.BytesIO(body)
        frozen.name = document["fileName"]
        return frozen
    except (OSError, KeyError, ValueError, TypeError) as error:
        raise TelegramRuntimeError("The admitted reply document is unavailable or changed.",
                                   code="TELEGRAM_OWNER_REPLY_DOCUMENT_INVALID") from error


async def publish_online_presence(client) -> bool:
    """Report actual activity; Telegram owns expiration/privacy visibility.

    No force-offline follows: it could hide a concurrently active human session.
    A status failure cannot discard an otherwise valid read or repeat a send.
    No provider exception/body is surfaced as a diagnostic.
    """
    try:
        functions, _types, _utils, _events, _markdown = import_telethon_workflows()
        return await client(functions.account.UpdateStatusRequest(offline=False)) is True
    except Exception:
        return False


def describe_search_coverage(coverage: dict, *, unavailable: bool = False) -> None:
    """A zero-row partial response is never translated to 'nothing found'."""

    complete = coverage["complete"]
    count = coverage["returned"]
    coverage["status"] = "complete" if complete else "unavailable" if unavailable else "partial"
    coverage["absenceProven"] = complete and count == 0
    if complete:
        summary = "Поиск завершён. Совпадений нет." if count == 0 else f"Поиск завершён. Найдено сообщений: {count}."
    elif unavailable:
        summary = "Не удалось проверить выбранную область. Отсутствие сообщений не доказано."
    else:
        summary = f"Поиск выполнен частично. Найдено сообщений: {count}."
        summary += " Есть продолжение." if coverage.get("nextCursor") or coverage.get("nextBeforeId") else " Полнота выдачи не подтверждена."
    coverage["summary"] = summary


async def plain_chat_search_page(client: Any, entity: Any, query: str, limit: int,
                                 before: int, scan_budget: int, *, scan_progress: dict | None = None) -> dict:
    # One extra row proves truncation; consuming only the returned rows keeps
    # the continuation before the look-ahead hit, which must not be lost.
    request_limit = min(limit + 1, scan_budget)
    kwargs = {"search": query, "limit": request_limit}
    if before:
        kwargs["offset_id"] = before
    rows = []
    async for row in client.iter_messages(entity, **kwargs):
        rows.append(row)
        if scan_progress is not None and len(rows) <= request_limit:
            scan_progress["scanned"] += 1
        if len(rows) > request_limit:
            raise TelegramRuntimeError("Telegram chat search exceeded its bounded provider page.")
    for index, row in enumerate(rows):
        if (type(row.id) is not int or row.id <= 0 or before and row.id >= before
                or index and row.id >= rows[index - 1].id):
            raise TelegramRuntimeError("Telegram chat search did not advance its result cursor.")
    selected = rows[:limit]
    scan_limited = request_limit <= limit and len(rows) == request_limit
    has_more = len(rows) > limit or scan_limited
    return {"messages": selected, "coverage": {"hasMore": has_more,
            "nextBeforeId": selected[-1].id if has_more else None, "scanned": len(rows),
            "scanLimitReached": scan_limited, "authorFilter": "none", "incompleteReasons": []}}


async def selected_chat_search(client: Any, args: argparse.Namespace, query: str,
                               filters: dict | None, references: list[str], pages: int,
                               page_size: int, radius: int, *, peer_hints: dict | None = None) -> dict:
    _functions, _types, utils, _events, _markdown = import_telethon_workflows()
    key = selected_cursor_key(query, references, filters)
    prior = selected_search_cursor(key, getattr(args, "cursor", None))
    seen_before = prior["seen"] if prior else 0
    if seen_before >= MAX_GLOBAL_SEARCH_CURSOR_RESULTS:
        raise TelegramRuntimeError("Search cursor reached its result ceiling. Narrow the query.")
    states = []
    for reference in references:
        state = {"reference": reference, "id": None, "entity": None, "before": 0,
                 "hasMore": True, "pagesRead": 0, "scanned": 0, "returned": 0,
                 "reasons": set(), "error": None, "last": {}}
        try:
            hint = (peer_hints or {}).get(int(reference)) if re.fullmatch(r"-?\d+", reference) else None
            entity = await resolve_entity(client, reference, input_peer=hint)
            chat_id = utils.get_peer_id(entity)
            if type(chat_id) is not int or not 0 < abs(chat_id) < 2**63:
                raise TelegramRuntimeError("Selected chat identity is unavailable.")
            if hint is not None and chat_id != int(reference):
                raise TelegramRuntimeError("Folder peer resolved outside its selected chat scope.")
            # Username and numeric references may resolve to the same exact
            # peer. Read it once without merging different peer namespaces.
            if any(previous["id"] == chat_id for previous in states):
                continue
            state.update(id=chat_id, entity=entity, before=getattr(args, "before_id", None) or 0)
        except Exception as error:
            if len(references) == 1:
                raise
            state["error"] = "chat_resolution_failed" if isinstance(error, TelegramRuntimeError) and error.code == "TELEGRAM_CHAT_RESOLUTION_FAILED" else "chat_unavailable"
            state["reasons"].add(state["error"])
        states.append(state)
    if prior:
        offsets = {entry["id"]: entry for entry in prior["chats"]}
        if set(offsets) != {state["id"] for state in states if state["id"] is not None}:
            raise TelegramRuntimeError("Selected-chat search cursor no longer resolves to the same chat set.")
        for state in states:
            if state["id"] is not None:
                state.update(before=offsets[state["id"]]["before"], hasMore=not offsets[state["id"]]["done"])
    total_limit = min(args.limit, MAX_GLOBAL_SEARCH_CURSOR_RESULTS - seen_before)
    selected = []
    identities = set()
    scanned_total = 0
    scan_progress = {"scanned": 0}
    for _round in range(pages):
        active = [state for state in states if state["hasMore"] and state["error"] is None]
        if not active or len(selected) >= total_limit or scanned_total >= MAX_SELECTED_SEARCH_SCAN:
            break
        # Give each selected chat a share before a busy first chat can consume
        # the entire result budget. This is a bounded sample, not an assertion
        # that it contains the globally newest matches from every chat.
        quota = max(1, math.ceil((total_limit - len(selected)) / len(active)))
        for state in active:
            remaining = total_limit - len(selected)
            scan_remaining = MAX_SELECTED_SEARCH_SCAN - scanned_total
            if not remaining or scan_remaining <= 0:
                break
            limit = min(page_size, quota, remaining)
            page_args = argparse.Namespace(**{**vars(args), "chat": state["reference"],
                                             "limit": limit, "before_id": state["before"] or None})
            scanned_before_page = scan_progress["scanned"]
            try:
                if filters is None:
                    page = await plain_chat_search_page(client, state["entity"], query, limit, state["before"], scan_remaining,
                                                        scan_progress=scan_progress)
                else:
                    page = await filtered_chat_search(client, page_args, query, filters, 0,
                                                      entity=state["entity"], raw_output=True,
                                                      scan_budget=min(MAX_FILTERED_SEARCH_SCAN, scan_remaining),
                                                      scan_progress=scan_progress)
                coverage = page["coverage"]
                for raw in page["messages"]:
                    exact_provider_message(raw, state["entity"], raw.id, utils)
                next_before = coverage["nextBeforeId"]
                if coverage["hasMore"] and (type(next_before) is not int or next_before <= 0
                                             or state["before"] and next_before >= state["before"]):
                    raise TelegramRuntimeError("Telegram chat search did not advance its result cursor.")
                state["pagesRead"] += 1
                state["last"] = coverage
                # Page/scan limits are temporary: successful automatic
                # continuation may exhaust the scope within this invocation.
                state["reasons"].update(set(coverage["incompleteReasons"]) - {
                    "result_limit_reached", "provider_scan_limit_reached", "paginated_window"})
                for raw in page["messages"]:
                    identity_key = (state["id"], raw.id)
                    if identity_key not in identities:
                        identities.add(identity_key)
                        selected.append((raw, state["entity"]))
                        state["returned"] += 1
                state.update(hasMore=coverage["hasMore"], before=next_before or state["before"])
            except Exception:
                if len(references) == 1:
                    raise
                state["error"] = "search_failed"
                state["reasons"].add("search_failed")
            finally:
                state["scanned"] += scan_progress["scanned"] - scanned_before_page
                scanned_total = scan_progress["scanned"]
    resumed = prior is not None or bool(getattr(args, "before_id", None))
    per_chat = []
    for state in states:
        reasons = set(state["reasons"])
        if state["hasMore"] and state["error"] is None:
            reasons.add("result_limit_reached" if len(selected) >= total_limit else
                        "scan_budget_reached" if scanned_total >= MAX_SELECTED_SEARCH_SCAN else "page_budget_reached")
            if state["last"].get("scanLimitReached"):
                reasons.add("provider_scan_limit_reached")
        if resumed:
            reasons.add("paginated_window")
        coverage = {"chat": public_entity(state["entity"]) if state["entity"] is not None else None,
                    "reference": state["reference"], "returned": state["returned"],
                    "pagesRead": state["pagesRead"], "scanned": state["scanned"],
                    "authorFilter": state["last"].get("authorFilter"),
                    "hasMore": state["hasMore"] if state["error"] is None else None,
                    "nextBeforeId": (state["before"] or None) if state["hasMore"] else None,
                    "complete": not state["hasMore"] and not reasons,
                    "incompleteReasons": sorted(reasons)}
        describe_search_coverage(coverage, unavailable=state["error"] is not None)
        per_chat.append(coverage)
    selected.sort(key=lambda pair: (getattr(pair[0], "date", None) or datetime.min.replace(tzinfo=timezone.utc), pair[0].id), reverse=True)
    raw_messages = [raw for raw, _entity in selected]
    chats = [entity for _raw, entity in selected]
    messages = []
    for raw, entity in selected:
        row = (await public_messages([raw], entity))[0]
        row["chat"] = public_entity(entity)
        messages.append(row)
    # An unresolved reference is an unknown scope, not a known next page. Only
    # resolved unfinished peers can carry a useful numeric continuation. Never
    # return an all-done cursor merely because another reference failed lookup.
    resolved_pending = any(state["id"] is not None and state["hasMore"] for state in states)
    has_more = True if resolved_pending else None if any(state["error"] is not None for state in states) else False
    cursor_limited = resolved_pending and seen_before + len(messages) >= MAX_GLOBAL_SEARCH_CURSOR_RESULTS
    cursor = selected_search_cursor(key, states=states, seen=seen_before + len(messages)) if resolved_pending and not cursor_limited else None
    reasons = sorted({reason for coverage in per_chat for reason in coverage["incompleteReasons"]})
    if cursor_limited:
        reasons.append("cursor_limit_reached")
    coverage = {**(states[0]["last"] if len(states) == 1 else {}), "returned": len(messages),
                "limit": total_limit, "pages": pages, "pagesRead": sum(state["pagesRead"] for state in states),
                "scanned": sum(state["scanned"] for state in states), "chats": per_chat,
                "scanLimit": MAX_SELECTED_SEARCH_SCAN, "seenBefore": seen_before,
                "seenThrough": seen_before + len(messages),
                "hasMore": has_more, "nextCursor": cursor, "complete": all(item["complete"] for item in per_chat),
                "cursorLimitReached": cursor_limited,
                "limitReached": bool(has_more and len(messages) >= total_limit),
                "incompleteReasons": reasons, "snapshotStable": False}
    describe_search_coverage(coverage, unavailable=all(state["error"] is not None for state in states))
    result = {"scope": "selected_chats" if len(references) > 1 else "chat", "query": query,
              "messages": messages, "coverage": coverage, "securityBoundary": "chat-only"}
    if len(states) == 1 and states[0]["entity"] is not None:
        result["chat"] = public_entity(states[0]["entity"])
        coverage["nextBeforeId"] = per_chat[0]["nextBeforeId"]
    if filters is not None:
        result["filters"] = filters["public"]
    context = await attach_search_contexts(client, raw_messages, messages, radius, chats=chats)
    if context is not None:
        result["contextGroups"] = context.pop("groups")
        result["contextCoverage"] = context
    return result


def public_dialog_filter(folder: Any) -> dict:
    title = getattr(folder, "title", None)
    title = getattr(title, "text", title)
    return {"id": getattr(folder, "id", None),
            "title": optional_bounded_string(title, MAX_ENTITY_TITLE_CHARS)}


async def read_dialog_filters(client: Any) -> list:
    functions, _types, _utils, _events, _markdown = import_telethon_workflows()
    response = await client(functions.GetDialogFiltersRequest())
    folders = response if isinstance(response, list) else getattr(response, "filters", None)
    if not isinstance(folders, list) or len(folders) > MAX_DIALOG_FILTERS:
        raise TelegramRuntimeError("Telegram folder list is unavailable or exceeds its bound.")
    return folders


async def command_folders_async(args: argparse.Namespace, identity: Identity) -> dict:
    """Expose folder identities, never raw peer lists or access hashes."""

    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        folders = await read_dialog_filters(client)
        rows = [public_dialog_filter(folder) for folder in folders
                if type(getattr(folder, "id", None)) is int and folder.id >= 2]
        return {"folders": rows, "coverage": {"complete": True, "returned": len(rows)},
                "securityBoundary": "chat-only"}
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Telegram folder list failed; this is not an empty folder list.") from error
    finally:
        await client.disconnect()


async def resolve_search_folder(client: Any, reference: str, chat_type: str | None, *,
                                peer_hints: dict | None = None) -> tuple[list[str], dict]:
    """Materialize a bounded custom folder scope from its live definition.

    searchGlobal.folder_id refers only to main/archive peer folders (0/1), not
    custom dialog filters. Include/pinned/exclude lists and dynamic category
    rules must be evaluated locally over bounded dialog metadata; no history
    is returned by this step. Missing metadata never broadens membership.
    """

    _functions, _types, utils, _events, _markdown = import_telethon_workflows()
    folders = await read_dialog_filters(client)
    normalized = unicodedata.normalize("NFKC", reference).strip().casefold()
    candidates = [folder for folder in folders
                  if type(getattr(folder, "id", None)) is int and folder.id >= 2
                  and (str(folder.id) == normalized or
                       unicodedata.normalize("NFKC", public_dialog_filter(folder)["title"] or "").casefold() == normalized)]
    if len(candidates) != 1:
        raise TelegramRuntimeError("Folder is missing or its name is ambiguous; use an exact ID from folders.")
    folder = candidates[0]
    if type(folder).__name__ not in ("DialogFilter", "DialogFilterChatlist"):
        raise TelegramRuntimeError("This Telegram folder definition is unsupported.")
    include_inputs = {utils.get_peer_id(peer): peer for field in ("include_peers", "pinned_peers")
                      for peer in (getattr(folder, field, None) or [])}
    include = set(include_inputs)
    exclude = {utils.get_peer_id(peer) for peer in (getattr(folder, "exclude_peers", None) or [])}
    fields = ("contacts", "non_contacts", "groups", "broadcasts", "bots",
              "exclude_muted", "exclude_read", "exclude_archived")
    definition = {field: bool(getattr(folder, field, False)) for field in fields}
    definition.update(include=sorted(include), exclude=sorted(exclude), id=folder.id)
    metadata = {**public_dialog_filter(folder), "definitionDigest": global_search_query_digest(
        json.dumps(definition, sort_keys=True, separators=(",", ":")))}
    references = []
    reasons = set()
    scanned = 0
    for_dialog_ids = set()
    if chat_type is None and not any(definition[field] for field in fields[:5]):
        # An explicit/shared folder does not need account-wide dialog metadata.
        # Its exact include list is already the complete membership definition.
        peers = sorted(include - exclude)
        if len(peers) > MAX_SEARCH_CHATS:
            reasons.add("folder_chat_limit_reached")
        references = [str(peer) for peer in peers[:MAX_SEARCH_CHATS]]
        if peer_hints is not None:
            peer_hints.update({int(ref): include_inputs[int(ref)] for ref in references})
        metadata["coverage"] = {"complete": not reasons, "selectedChats": len(references),
                                "scannedDialogs": 0, "dialogLimit": MAX_FOLDER_DIALOGS,
                                "chatLimit": MAX_SEARCH_CHATS, "incompleteReasons": sorted(reasons)}
        return references, metadata
    async for dialog in client.iter_dialogs(limit=MAX_FOLDER_DIALOGS + 1):
        scanned += 1
        if scanned > MAX_FOLDER_DIALOGS:
            reasons.add("folder_dialog_limit_reached")
            break
        entity = getattr(dialog, "entity", None)
        if entity is None:
            reasons.add("folder_membership_unavailable")
            continue
        peer_id = utils.get_peer_id(entity)
        if type(peer_id) is not int or peer_id == 0:
            reasons.add("folder_membership_unavailable")
            continue
        if peer_id in for_dialog_ids:
            continue
        for_dialog_ids.add(peer_id)
        if peer_id in exclude:
            continue
        kind = "group" if getattr(dialog, "is_group", False) else "channel" if getattr(dialog, "is_channel", False) else "user" if getattr(dialog, "is_user", False) else None
        if kind is None:
            reasons.add("folder_membership_unavailable")
            continue
        if chat_type is not None and kind != chat_type:
            continue
        explicit = peer_id in include
        if not explicit:
            category = "groups" if kind == "group" else "broadcasts" if kind == "channel" else "bots" if getattr(entity, "bot", False) else "contacts" if getattr(entity, "contact", False) else "non_contacts"
            if not definition[category]:
                continue
            info = getattr(dialog, "dialog", None)
            if definition["exclude_archived"]:
                if info is None:
                    reasons.add("folder_membership_unavailable")
                    continue
                if getattr(info, "folder_id", None) == 1:
                    continue
            if definition["exclude_read"] and not getattr(info, "unread_mark", False):
                unread = getattr(dialog, "unread_count", None)
                if type(unread) is not int:
                    reasons.add("folder_membership_unavailable")
                    continue
                if unread == 0:
                    continue
            if definition["exclude_muted"]:
                mute_until = getattr(getattr(info, "notify_settings", None), "mute_until", None)
                if mute_until is None:
                    # Absent settings may inherit account-wide notification
                    # preferences. Do not guess that such a chat is unmuted.
                    reasons.add("folder_membership_unavailable")
                    continue
                muted = mute_until > utc_now() if isinstance(mute_until, datetime) else mute_until > utc_now().timestamp() if type(mute_until) is int else None
                if muted is None:
                    reasons.add("folder_membership_unavailable")
                    continue
                if muted:
                    continue
        if len(references) >= MAX_SEARCH_CHATS:
            reasons.add("folder_chat_limit_reached")
            continue
        references.append(str(peer_id))
    # Explicit peers may have no entry in the bounded recent-dialog response.
    # They still belong to the selected folder; never silently drop them.
    for peer_id in sorted(include - exclude - for_dialog_ids):
        if len(references) >= MAX_SEARCH_CHATS:
            reasons.add("folder_chat_limit_reached")
            break
        if chat_type is not None:
            try:
                entity = await resolve_entity(client, str(peer_id), input_peer=include_inputs[peer_id])
            except Exception:
                reasons.add("folder_membership_unavailable")
                continue
            name = type(entity).__name__
            kind = "user" if name == "User" else "channel" if name == "Channel" and getattr(entity, "broadcast", False) else "group" if name in ("Chat", "Channel") else None
            if kind is None:
                reasons.add("folder_membership_unavailable")
                continue
            if kind != chat_type:
                continue
        references.append(str(peer_id))
    if peer_hints is not None:
        peer_hints.update({int(ref): include_inputs[int(ref)] for ref in references if int(ref) in include_inputs})
    metadata["coverage"] = {"complete": not reasons, "selectedChats": len(references),
                            "scannedDialogs": min(scanned, MAX_FOLDER_DIALOGS),
                            "dialogLimit": MAX_FOLDER_DIALOGS, "chatLimit": MAX_SEARCH_CHATS,
                            "incompleteReasons": sorted(reasons)}
    return references, metadata


async def command_search_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    pages, page_size = search_budgets(args)
    context_radius = search_context_radius(args)
    folder = getattr(args, "folder", None)
    if folder is not None and getattr(args, "before_id", None):
        raise TelegramRuntimeError("Folder search continues with --cursor, not --before-id.")
    references = None if getattr(args, "global_search", False) or folder is not None else selected_search_references(args)
    filters = search_filter_spec(args)
    if (args.query in (None, "") and filters is not None
            and not any((getattr(args, "from_user", None), getattr(args, "since", None),
                         getattr(args, "until", None), getattr(args, "media_type", "any") != "any"))):
        raise TelegramRuntimeError("Search requires text or an explicit sender/date/media filter.")
    query = "" if filters is not None and args.query in (None, "") else normalize_message_search_query(args.query)
    client = build_client(args, identity)
    try:
        await ensure_authorized(client)
        if folder is not None:
            # Private InputPeers stay in this invocation only. The returned
            # folder metadata and continuation carry safe IDs/digests only.
            peer_hints = {}
            references, metadata = await resolve_search_folder(client, folder, getattr(args, "chat_type", None), peer_hints=peer_hints)
            filters["public"]["folder"] = {key: value for key, value in metadata.items() if key != "coverage"}
            if references:
                result = await selected_chat_search(client, args, query, filters, references, pages, page_size, context_radius,
                                                    peer_hints=peer_hints)
            else:
                if getattr(args, "cursor", None):
                    raise TelegramRuntimeError("Folder search cursor no longer resolves to the same chat set.")
                result = {"query": query, "messages": [], "filters": filters["public"],
                          "coverage": {"returned": 0, "complete": True, "hasMore": False,
                                       "nextCursor": None, "incompleteReasons": []}, "securityBoundary": "chat-only"}
            result.update(scope="folder", folder=metadata)
            if not metadata["coverage"]["complete"]:
                result["coverage"]["complete"] = False
                result["coverage"]["incompleteReasons"] = sorted(set(result["coverage"]["incompleteReasons"]) | set(metadata["coverage"]["incompleteReasons"]))
            describe_search_coverage(result["coverage"])
            return result
        if getattr(args, "global_search", False):
            selected_messages = []
            identities = set()
            token = getattr(args, "cursor", None)
            seen_before = None
            provider_inexact = False
            duplicates_seen = False
            count_changed = False
            reported_total = None
            for page_index in range(pages):
                page = await fetch_global_search_page(client, query,
                    min(page_size, args.limit - len(selected_messages)), token,
                    **({"filters": filters} if filters is not None else {}),
                    **({"require_exhaustion": True} if duplicates_seen or count_changed else {}))
                if seen_before is None:
                    seen_before = page["seenBefore"]
                provider_inexact = provider_inexact or page.get("providerInexact", False)
                duplicates_seen = duplicates_seen or page.get("duplicatesSeen", False)
                count_changed = count_changed or page.get("providerCountChanged", False)
                if reported_total is not None and page["reportedTotal"] is not None and reported_total != page["reportedTotal"]:
                    count_changed = True
                reported_total = page["reportedTotal"]
                for raw in page["messages"]:
                    item_key = search_message_key(raw)
                    if item_key not in identities:
                        identities.add(item_key)
                        selected_messages.append(raw)
                    else:
                        duplicates_seen = True
                if (duplicates_seen or count_changed) and not page["providerExhausted"]:
                    # Counting repeated rows toward a stale provider total
                    # cannot prove completeness. Keep scanning from the exact
                    # offset, bounded by --pages and the global cursor cap.
                    page["hasMore"] = True
                    page["cursorLimitReached"] = page["seenThrough"] >= MAX_GLOBAL_SEARCH_CURSOR_RESULTS
                    page["nextCursor"] = (page["resumeCursor"]
                                          if page["cursorAvailable"] and not page["cursorLimitReached"] else None)
                next_token = page["nextCursor"]
                if next_token is not None and next_token == token:
                    raise TelegramRuntimeError("Telegram global search did not advance its result cursor.")
                token = next_token
                if len(selected_messages) >= args.limit or not page["hasMore"] or token is None:
                    break
            messages = await public_messages(
                selected_messages,
                None,
                include_chat=True,
            )
            context_coverage = await attach_search_contexts(
                client,
                selected_messages,
                messages,
                context_radius,
            )
            complete = (
                seen_before == 0
                and not page["hasMore"]
                and page["cursorAvailable"]
                and not provider_inexact
            )
            incomplete_reason = None
            if not complete:
                if page["cursorLimitReached"]:
                    incomplete_reason = "cursor_limit_reached"
                elif not page["cursorAvailable"]:
                    incomplete_reason = "provider_cursor_unavailable"
                elif page["hasMore"]:
                    incomplete_reason = "result_limit_reached" if len(messages) >= args.limit else "page_budget_reached"
                elif provider_inexact:
                    incomplete_reason = "provider_result_inexact"
                else:
                    incomplete_reason = "paginated_window"
            result = {
                "scope": "global",
                "query": query,
                "messages": messages,
                "coverage": {
                    "scope": "all_accessible_cloud_chats",
                    "returned": len(messages),
                    "reportedTotal": page["reportedTotal"],
                    "limit": args.limit,
                    "seenBefore": seen_before,
                    "seenThrough": page["seenThrough"],
                    "hasMore": page["hasMore"],
                    "nextCursor": page["nextCursor"],
                    "limitReached": page["hasMore"] and len(messages) >= args.limit,
                    "cursorLimitReached": page["cursorLimitReached"],
                    "pageComplete": page["cursorAvailable"],
                    "complete": complete,
                    "incompleteReason": incomplete_reason,
                    "incompleteReasons": [incomplete_reason] if incomplete_reason else [],
                    "pages": pages,
                    "pagesRead": page_index + 1,
                    "providerMayLimitResults": provider_inexact,
                    "duplicatesSeen": duplicates_seen,
                    "providerCountChanged": count_changed,
                    "snapshotStable": False,
                    "excludedChatTypes": ["secret"],
                },
                "securityBoundary": "chat-only",
            }
            if context_coverage is not None:
                result["contextGroups"] = context_coverage.pop("groups")
                result["contextCoverage"] = context_coverage
            if filters is not None:
                result["filters"] = filters["public"]
            describe_search_coverage(result["coverage"])
            return result

        return await selected_chat_search(client, args, query, filters, references, pages, page_size, context_radius)
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Telegram message search failed; this is not an empty search result.") from error
    finally:
        await client.disconnect()


async def command_download_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    client = build_client(args, identity)
    await ensure_authorized(client)
    try:
        entity = await resolve_entity(client, args.chat)
        message = await client.get_messages(entity, ids=args.message_id)
        if not message or not message.media:
            raise TelegramRuntimeError("The selected Telegram message has no downloadable media.")
        output = Path(args.output).expanduser().resolve()
        ensure_private_directory(output)
        downloaded = await client.download_media(message, file=str(output))
        if not downloaded:
            raise TelegramRuntimeError("Telegram did not return a downloaded file.")
        return {"chat": public_entity(entity), "messageId": message.id, "path": str(Path(downloaded).resolve())}
    finally:
        await client.disconnect()


def outgoing_text(args: argparse.Namespace) -> str:
    if args.message_file:
        path = Path(args.message_file).expanduser().resolve()
        ensure_private_file(path)
        text = path.read_text(encoding="utf-8")
    else:
        text = args.message or ""
    if len(text) > MAX_MESSAGE_CHARS:
        raise TelegramRuntimeError(f"Telegram text exceeds {MAX_MESSAGE_CHARS} characters.")
    if getattr(args, "as_photo", False) and not args.file:
        raise TelegramRuntimeError("--as-photo requires --file.")
    if not text and not args.file:
        raise TelegramRuntimeError("send requires --message, --message-file or --file.")
    return text


def text_delivery_id(value: str) -> str:
    """A stable operation key supplied by the caller that owns the send."""

    if not re.fullmatch(r"[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}", value):
        raise argparse.ArgumentTypeError("Choose the original delivery UUID.")
    return value


def text_send_failure(error: Exception, stage: str, delivery_state: str) -> TelegramRuntimeError:
    if delivery_state == "dispatch_unknown":
        failure = TelegramRuntimeError("Telegram did not confirm dispatch. Check the original chat before any retry.",
                                       code="TELEGRAM_ACTION_OUTCOME_UNKNOWN")
    elif delivery_state == "readback_required":
        failure = TelegramRuntimeError("Telegram returned a message ID. Verify that same delivery without sending again.",
                                       code="TELEGRAM_ACTION_OUTCOME_UNKNOWN")
    elif isinstance(error, TelegramRuntimeError) and (
        stage != "receipt_journal" or error.code == "TELEGRAM_DELIVERY_CONFLICT"
    ):
        failure = error
    else:
        failure = TelegramRuntimeError(f"Telegram send stopped before dispatch ({stage}).",
                                       code="TELEGRAM_SEND_PREPARATION_FAILED")
    failure.details = {**(failure.details or {}), "sendStage": stage, "deliveryState": delivery_state}
    return failure


async def send_text_with_receipt(client, entity, args, identity: Identity, text: str, mode: str) -> dict[str, Any]:
    """Use the ordinary MTProto sender and read-back behind a durable send fence.

    The CLI already holds the account's session lock. Persist the request hash,
    native ID and verification state. A reserved row without an ID is unknown
    even if the worker stops just before the RPC or after Telegram accepted it.
    Neither a lost process reply nor a new connection starts that send again.
    """

    runtime = sys.modules[__name__]
    stage, delivery_state = "prepare_message", "not_started"
    try:
        functions, types, utils, markdown = import_interaction_tools().api(runtime)
        account = await client.get_me()
        if type(account).__name__ != "User" or type(account.id) is not int or account.id <= 0:
            raise TelegramRuntimeError("Telegram did not confirm the actual personal account.")
        if getattr(entity, "send_paid_messages_stars", None):
            raise TelegramRuntimeError("Paid Telegram destinations are unsupported.")
        body, entities = markdown.parse(text)
        if not body or len(body.encode("utf-16-le")) // 2 > MAX_MESSAGE_CHARS:
            raise TelegramRuntimeError("Telegram needs a non-empty message of at most 4096 UTF-16 units.")
        request_hash = edit_approval_hash({
            "sender": account.id,
            "peer": utils.get_peer_id(entity),
            "text": text,
            "deliveryOptions": import_authoring_tools().delivery_options(args),
        })
        stage = "receipt_journal"
        path = connection_root(identity) / "config" / "text-send-receipts.sqlite"
        # A first send uses the same atomic creator as other local state.
        # An existing journal is checked once and never recreated on failure.
        if path.exists():
            ensure_private_file(path)
        else:
            write_private_text(path, "")
        conversation = import_conversation_tools()
        with contextlib.closing(sqlite3.connect(path)) as journal:
            journal.execute("""CREATE TABLE IF NOT EXISTS text_send_receipts (
                delivery_id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, message_id INTEGER,
                confirmed INTEGER NOT NULL DEFAULT 0
            )""")
            old = journal.execute(
                "SELECT request_hash, message_id, confirmed FROM text_send_receipts WHERE delivery_id=?",
                (args.delivery_id,),
            ).fetchone()
            if old and old[0] != request_hash:
                raise TelegramRuntimeError("This delivery UUID already belongs to different Telegram send arguments.",
                                           code="TELEGRAM_DELIVERY_CONFLICT")
            if old and old[1] is None:
                delivery_state = "dispatch_unknown"
                raise TelegramRuntimeError("The original Telegram send has no known native ID.")

            message_id, confirmed = old[1:] if old else (None, False)

            def reserve() -> None:
                nonlocal stage, delivery_state
                stage = "receipt_journal"
                with journal:
                    journal.execute("INSERT INTO text_send_receipts (delivery_id, request_hash) VALUES (?, ?)",
                                    (args.delivery_id, request_hash))
                # Only this invocation's committed reservation leads to the
                # native call. A previously reserved ID can never enter it.
                stage, delivery_state = "dispatch", "dispatch_unknown"

            def record_message_id(native_id: int) -> None:
                nonlocal stage, delivery_state
                stage = "receipt_journal"
                with journal:
                    journal.execute("UPDATE text_send_receipts SET message_id=? WHERE delivery_id=?",
                                    (native_id, args.delivery_id))
                stage, delivery_state = "readback", "readback_required"

            if not confirmed:
                if message_id is None:
                    stage = "prepare_request"
                    # The receipt binds the authenticated account, so the
                    # alternate-author catalogue has no decision to make.
                    # Use native self where a saved channel author could
                    # otherwise take precedence. DMs and basic groups already
                    # use the authenticated account without that field.
                    sender = types.InputPeerSelf() if isinstance(entity, types.Channel) else None
                    sent = await conversation.send_native(
                        client, entity, body, entities, None, sender, args, runtime, functions, types, utils,
                        sender_peer_id=account.id, before_send=reserve, record_message_id=record_message_id,
                    )
                    message_id = sent.id
                else:
                    stage, delivery_state = "readback", "readback_required"
                    await conversation.confirm_native_send(client, entity, message_id, body, entities, None,
                                                           account.id, args, runtime, utils)
                stage = "receipt_journal"
                with journal:
                    journal.execute("UPDATE text_send_receipts SET confirmed=1 WHERE delivery_id=?", (args.delivery_id,))
    except Exception as error:
        failure = text_send_failure(error, stage, delivery_state)
        if failure is error:
            raise
        raise failure from error
    return {
        "sent": True, "scheduled": False, "chat": public_entity(entity), "messageId": message_id,
        "link": message_link(entity, message_id),
        "parseMode": TELEGRAM_TEXT_PARSE_MODE_NAME, "policyMode": mode,
        "deliveryReceipt": {"deliveryId": args.delivery_id, "messageId": message_id, "state": "confirmed"},
    }


async def command_send_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    selected_author = getattr(args, "send_as", None) is not None
    delivery_id = getattr(args, "delivery_id", None)
    if delivery_id is not None and (selected_author or args.file or getattr(args, "schedule_at", None)
                                    or getattr(args, "conversation_reference", False)):
        raise TelegramRuntimeError("--delivery-id is for one immediate text message from the selected account.")
    if not selected_author and (getattr(args, "dry_run", False) or getattr(args, "approval_hash", None)):
        raise TelegramRuntimeError("--dry-run/--approval-hash on send require --send-as.")
    mode = assert_send_allowed(identity, confirmed=args.confirm) if not selected_author else None
    text = outgoing_text(args)
    schedule_at = (
        parse_schedule_at(args.schedule_at)
        if getattr(args, "schedule_at", None)
        else None
    )
    client = build_client(args, identity)
    if delivery_id is not None:
        try:
            try:
                await ensure_authorized(client)
                entity = await resolve_entity(client, args.chat)
            except Exception as error:
                failure = text_send_failure(error, "resolve_session_or_chat", "not_started")
                if failure is error:
                    raise
                raise failure from error
            return await send_text_with_receipt(client, entity, args, identity, text, mode)
        finally:
            # Closing the connection cannot invalidate a durable receipt or
            # give us better evidence about an earlier dispatch failure.
            with contextlib.suppress(Exception):
                await client.disconnect()
    photo_upload = None
    mutation_started = False
    try:
        await ensure_authorized(client)
        entity = await resolve_entity(client, args.chat)
        # Correlation is prepared before the single send. Failure to obtain a
        # hint is not sending failure and must never invite a repeated send.
        conversation = await outgoing_conversation_reference(client, identity, entity) if getattr(args, "conversation_reference", False) else None
        if selected_author:
            _f, _t, utils, _events, markdown = import_telethon_workflows()
            result = await import_interaction_tools().explicit_send(client, entity, None, args, identity,
                       await client.get_me(), sys.modules[__name__], utils, markdown)
            return {**result, **({"conversationReference": conversation} if conversation is not None else {})}
        send_options: dict[str, Any] = {
            "file": args.file,
            "parse_mode": TELEGRAM_TEXT_PARSE_MODE,
            **import_authoring_tools().delivery_options(args),
        }
        if getattr(args, "as_photo", False):
            photo_upload, _ = import_authoring_tools().freeze_file(args, sys.modules[__name__])
            send_options["file"] = photo_upload
        if schedule_at is not None:
            # Re-check immediately before the decisive RPC. A timestamp that
            # was safe before login/peer resolution may now be close enough
            # for Telegram to convert it into an immediate message.
            assert_schedule_lead_time(schedule_at)
            send_options["schedule"] = schedule_at
        mutation_started = True
        sent = await client.send_message(entity, text or None, **send_options)
        sent = await import_authoring_tools().delivery_readback(client, entity, sent, args, sys.modules[__name__])
        result = {
            "sent": schedule_at is None,
            "scheduled": schedule_at is not None,
            "chat": public_entity(entity),
            **({"conversationReference": conversation} if conversation is not None else {}),
            "messageId": sent.id,
            **({"mediaType": message_media_type(sent) if getattr(sent, "media", None) else None} if args.file else {}),
            "parseMode": TELEGRAM_TEXT_PARSE_MODE_NAME,
            "policyMode": mode,
            "retryPolicy": "Do not retry automatically after an ambiguous failure.",
        }
        if schedule_at is not None:
            returned_at = getattr(sent, "date", None)
            if (
                not isinstance(returned_at, datetime)
                or normalize_schedule_datetime(returned_at) != schedule_at
            ):
                raise TelegramRuntimeError(
                    "Telegram scheduled-message result is ambiguous: the provider did not return "
                    "the exact requested delivery time. Do not retry automatically."
                )
            result["scheduledAt"] = format_utc_datetime(schedule_at)
            result["message"] = public_message(sent)
        return result
    except TelegramRuntimeError as error:
        if mutation_started and not error.code:
            error.code = "TELEGRAM_ACTION_OUTCOME_UNKNOWN"
        raise
    except Exception as error:
        if selected_author:
            raise TelegramRuntimeError("Telegram selected-author send is unavailable; verify exact state before retrying.",
                code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if not args.dry_run else None) from error
        raise TelegramRuntimeError(
            "Telegram send failed or its result is ambiguous. Do not retry automatically.",
            code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if mutation_started else None,
        ) from error
    finally:
        if photo_upload is not None:
            photo_upload.close()
        try:
            await client.disconnect()
        except Exception as error:
            if selected_author:
                raise TelegramRuntimeError("Telegram cleanup failed; verify exact chat/queue before retrying.",
                    code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if not args.dry_run else None) from error
            raise TelegramRuntimeError("Telegram cleanup failed; verify exact live state before retrying.",
                code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if mutation_started else "TELEGRAM_CLEANUP_FAILED") from error


def edit_text(args: argparse.Namespace) -> str:
    """Read one exact replacement body without accepting attachment changes."""

    if args.message_file:
        path = Path(args.message_file).expanduser().resolve()
        ensure_private_file(path)
        text = path.read_text(encoding="utf-8")
    else:
        text = args.message or ""
    if not text:
        raise TelegramRuntimeError("edit requires a non-empty --message or --message-file.")
    if len(text) > MAX_MESSAGE_CHARS:
        raise TelegramRuntimeError(f"Telegram text exceeds {MAX_MESSAGE_CHARS} characters.")
    return text


def edit_approval_hash(operation: dict[str, Any]) -> str:
    """Bind content and host account/company; a preview cannot cross bindings."""

    account = selected_local_account()
    if account:
        operation = {"operation": operation, "localAccountId": account["id"],
                     "companyBinding": account["companyBinding"]}
    encoded = json.dumps(
        operation,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def edit_operation(
    args: argparse.Namespace,
    entity: Any,
    message: Any,
    replacement_text: str,
) -> dict[str, Any]:
    """Build the stable, public operation that an edit approval authorizes.

    The snapshot deliberately excludes mutable presence metadata and raw
    MTProto peers/access hashes. It includes the current body, supported link
    entities and edit timestamp so a concurrent change invalidates the prior
    approval before the decisive provider call.
    """

    raw_message_id = getattr(message, "id", None)
    if (
        not isinstance(raw_message_id, int)
        or isinstance(raw_message_id, bool)
        or raw_message_id <= 0
        or raw_message_id != args.message_id
    ):
        raise TelegramRuntimeError("Telegram did not return the exact message selected for editing.")
    if not bool(getattr(message, "out", False)):
        raise TelegramRuntimeError("Telegram edit is limited to the current account's own outgoing messages.")
    if getattr(message, "action", None) is not None:
        raise TelegramRuntimeError("Telegram service messages cannot be edited.")

    current_text, current_text_truncated = bounded_string(
        getattr(message, "message", None),
        MAX_READ_TEXT_CHARS,
    )
    if current_text_truncated:
        raise TelegramRuntimeError("The selected Telegram message is too large for a safe edit preview.")

    has_media = getattr(message, "media", None) is not None
    if has_media and len(replacement_text) > MAX_CAPTION_CHARS:
        raise TelegramRuntimeError(
            f"Telegram media captions cannot exceed {MAX_CAPTION_CHARS} characters."
        )
    link_entities, link_entities_truncated = public_link_entities(
        current_text,
        getattr(message, "entities", None),
    )
    if link_entities_truncated:
        raise TelegramRuntimeError(
            "The selected Telegram message has too many link entities for a safe edit preview."
        )

    chat = public_entity(entity)
    if chat["id"] is None:
        raise TelegramRuntimeError("Telegram did not return a stable chat id for the edit target.")
    edit_date = getattr(message, "edit_date", None)
    return {
        "approvalSchemaVersion": 1,
        "command": "edit",
        "chatReference": args.chat,
        "chatId": chat["id"],
        "chatType": telegram_entity_type(entity),
        "messageId": raw_message_id,
        "currentText": current_text,
        "currentLinkEntities": link_entities,
        "currentEditDate": edit_date.isoformat() if isinstance(edit_date, datetime) else None,
        "hasMedia": has_media,
        "newText": replacement_text,
        "parseMode": TELEGRAM_TEXT_PARSE_MODE_NAME,
    }


async def load_edit_preview(
    client: Any,
    args: argparse.Namespace,
    replacement_text: str,
) -> tuple[Any, Any, dict[str, Any]]:
    """Resolve and snapshot one exact editable message without marking it read."""

    entity = await resolve_entity(client, args.chat)
    message = await client.get_messages(entity, ids=args.message_id)
    if not message:
        raise TelegramRuntimeError("The selected Telegram message does not exist or is unavailable.")
    return entity, message, edit_operation(args, entity, message, replacement_text)


async def command_edit_preview_async(
    args: argparse.Namespace,
    identity: Identity,
) -> dict[str, Any]:
    """Read the live target and return the exact operation requiring approval."""

    if args.approval_hash:
        raise TelegramRuntimeError("--approval-hash is accepted only with edit --confirm.")
    replacement_text = edit_text(args)
    client = build_client(args, identity)
    await ensure_authorized(client)
    try:
        entity, _message, operation = await load_edit_preview(
            client,
            args,
            replacement_text,
        )
        return {
            "dryRun": True,
            "chat": public_entity(entity),
            "operation": operation,
            "approvalHash": edit_approval_hash(operation),
            "confirmationRequired": True,
            "policyMode": load_policy(identity)["sendMode"],
        }
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Cannot prepare Telegram edit preview; inspect the safe diagnostic.") from error
    finally:
        await client.disconnect()


async def command_edit_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    """Edit one own message after an unchanged live preview was confirmed."""

    if not args.confirm:
        raise TelegramRuntimeError(
            "Telegram edit always requires --confirm."
        )
    if not isinstance(args.approval_hash, str) or not re.fullmatch(
        r"[0-9a-f]{64}", args.approval_hash
    ):
        raise TelegramRuntimeError(
            "Telegram edit requires the exact --approval-hash returned by --dry-run."
        )
    mode = assert_send_allowed(
        identity,
        confirmed=True,
    )
    replacement_text = edit_text(args)
    client = build_client(args, identity)
    mutation_started = False
    try:
        await ensure_authorized(client)
        entity, target, operation = await load_edit_preview(
            client,
            args,
            replacement_text,
        )
        expected_hash = edit_approval_hash(operation)
        if not secrets.compare_digest(args.approval_hash, expected_hash):
            raise TelegramRuntimeError(
                "Telegram edit target or replacement changed after --dry-run; prepare a new preview."
            )

        # From this point a transport error is ambiguous: Telegram may have
        # committed the edit before the response was lost. Never retry this
        # call automatically with a fresh approval or another transport.
        mutation_started = True
        edited = await client.edit_message(
            entity,
            target,
            replacement_text,
            parse_mode=TELEGRAM_TEXT_PARSE_MODE,
        )
        if (
            not edited
            or getattr(edited, "id", None) != args.message_id
            or not bool(getattr(edited, "out", False))
        ):
            raise TelegramRuntimeError(
                "Telegram edit result is ambiguous: the provider did not return the exact outgoing message. "
                "Do not retry automatically."
            )
        return {
            "edited": True,
            "chat": public_entity(entity),
            "message": public_message(edited),
            "parseMode": TELEGRAM_TEXT_PARSE_MODE_NAME,
            "policyMode": mode,
            "retryPolicy": "Do not retry automatically after an ambiguous failure.",
        }
    except TelegramRuntimeError as error:
        if mutation_started and not error.code:
            error.code = "TELEGRAM_ACTION_OUTCOME_UNKNOWN"
        raise
    except Exception as error:
        if mutation_started:
            raise TelegramRuntimeError(
                "Telegram edit failed or its result is ambiguous. "
                "Read the exact message before deciding whether another edit is needed.",
                code="TELEGRAM_ACTION_OUTCOME_UNKNOWN",
            ) from error
        raise TelegramRuntimeError("Cannot validate Telegram edit target; inspect the safe diagnostic.") from error
    finally:
        try:
            await client.disconnect()
        except Exception as error:
            raise TelegramRuntimeError("Telegram cleanup failed; verify exact live state before retrying.",
                code="TELEGRAM_ACTION_OUTCOME_UNKNOWN" if mutation_started else "TELEGRAM_CLEANUP_FAILED") from error


def provider_content_digest(value: Any) -> str:
    """Hash provider content in memory; never expose raw TL objects or file refs.

    A refreshed file_reference is a transport credential, not a change to the
    attachment the user approved. Exclude only that field; retain document IDs,
    media attributes, formatting, buttons and other content in the digest.
    """

    def normalize(item):
        if hasattr(item, "to_dict"):
            item = item.to_dict()
        if isinstance(item, dict):
            return {key: normalize(val) for key, val in item.items() if key != "file_reference"}
        if isinstance(item, (list, tuple)):
            return [normalize(val) for val in item]
        if isinstance(item, bytes):
            return base64.b64encode(item).decode("ascii")
        if isinstance(item, datetime):
            return item.isoformat()
        if item is None or isinstance(item, (str, bool, int, float)):
            return item
        raise TelegramRuntimeError("Unsupported Telegram content in an approval snapshot.")
    return edit_approval_hash({"content": normalize(value)})


def scheduled_content(message: Any) -> dict[str, Any]:
    text, truncated = bounded_string(getattr(message, "message", None), MAX_READ_TEXT_CHARS)
    if truncated or getattr(message, "action", None) or not getattr(message, "out", False):
        raise TelegramRuntimeError("Only an exact own scheduled message with a complete preview can be changed.")
    if getattr(message, "rich_message", None) is not None:
        raise TelegramRuntimeError("This Telegram rich-message format cannot be safely changed.")
    return {"text": text,
            "formattingDigest": provider_content_digest(getattr(message, "entities", None) or []),
            "mediaDigest": provider_content_digest(getattr(message, "media", None)),
            "replyMarkupDigest": provider_content_digest(getattr(message, "reply_markup", None)),
            "replyDigest": provider_content_digest(getattr(message, "reply_to", None)),
            "repeatPeriodSeconds": getattr(message, "schedule_repeat_period", None)}


async def get_scheduled_target(client: Any, entity: Any, message_id: int, *, required=True) -> Any:
    functions, _types, utils, _events, _markdown = import_telethon_workflows()
    response = await client(functions.GetScheduledMessagesRequest(peer=entity, id=[message_id]))
    rows = [m for m in hydrate_messages(client, response, utils) if type(m).__name__ != "MessageEmpty"]
    if not rows and not required:
        return None
    if len(rows) != 1:
        raise TelegramRuntimeError("The exact scheduled message is unavailable; it may already have been sent.")
    return exact_provider_message(rows[0], entity, message_id, utils)


def scheduled_approval(identity: Identity, account_id: int, operation: dict[str, Any], token: str | None = None) -> str:
    """Issue/consume a short-lived, single-use local approval under session lock.

    Only opaque hashes and a deadline are stored, never message text. The live
    account, connection namespace, runtime version and current queue snapshot
    must still match. Consume before the mutation, including failed sends.
    """

    path = connection_root(identity) / "config" / "message-operation-approval.json"
    account_digest = hashlib.sha256(str(account_id).encode("ascii")).hexdigest()
    digest = edit_approval_hash(operation)
    now = time.time()
    if token is None:
        token = secrets.token_hex(32)
        write_private_json(path, {"token": token, "operationDigest": digest,
                                  "accountDigest": account_digest, "expiresAt": now + MESSAGE_APPROVAL_TTL_SECONDS})
        return token
    try:
        ensure_private_file(path)
        if path.stat().st_size > 2048:
            raise ValueError
        record = json.loads(path.read_text(encoding="utf-8"))
        expiry = record["expiresAt"]
        if (not isinstance(expiry, (int, float)) or isinstance(expiry, bool) or not math.isfinite(expiry)
                or not now < expiry <= now + MESSAGE_APPROVAL_TTL_SECONDS
                or not secrets.compare_digest(record["token"], token)
                or not secrets.compare_digest(record["operationDigest"], digest)
                or not secrets.compare_digest(record["accountDigest"], account_digest)):
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError, TelegramRuntimeError) as error:
        raise TelegramRuntimeError("Scheduled-message approval is missing, expired, used or changed; prepare a new --dry-run.") from error
    path.unlink()
    return token


async def command_scheduled_mutation_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    if args.dry_run and args.approval_hash:
        raise TelegramRuntimeError("--approval-hash belongs only to --confirm.")
    if not args.dry_run and (not args.confirm or not re.fullmatch(r"[0-9a-f]{64}", args.approval_hash or "")):
        raise TelegramRuntimeError("Scheduled-message changes require --dry-run then --confirm --approval-hash.")
    replacement = None
    requested_at = None
    if args.command == "scheduled-edit":
        if args.message is not None or args.message_file:
            replacement = edit_text(args)
        if args.schedule_at:
            requested_at = parse_schedule_at(args.schedule_at)
        if replacement is None and requested_at is None:
            raise TelegramRuntimeError("scheduled-edit needs a new --message/--message-file or --schedule-at.")
    mode = load_policy(identity)["sendMode"]
    if not args.dry_run:
        mode = assert_send_allowed(identity, confirmed=True)
    functions, _types, utils, _events, markdown = import_telethon_workflows()
    client = build_client(args, identity)
    started = False
    try:
        await ensure_authorized(client)
        entity = await resolve_entity(client, args.chat)
        target = await get_scheduled_target(client, entity, args.message_id)
        before = scheduled_content(target)
        old_at = normalize_schedule_datetime(target.date)
        new_at = requested_at or old_at
        new_text, new_entities = markdown.parse(replacement) if replacement is not None else (None, None)
        if replacement is not None and not new_text:
            raise TelegramRuntimeError("The replacement Telegram message cannot be empty after Markdown parsing.")
        if getattr(target, "media", None) is not None and new_text is not None and len(new_text) > MAX_CAPTION_CHARS:
            raise TelegramRuntimeError("The scheduled media caption exceeds the supported limit.")
        operation = {"runtimeVersion": MESSAGE_WORKFLOW_VERSION, "command": args.command,
                     "chatId": utils.get_peer_id(entity), "messageId": target.id,
                     "current": before, "currentScheduledAt": format_utc_datetime(old_at),
                     "newText": new_text, "newFormattingDigest": provider_content_digest(new_entities) if new_entities is not None else None,
                     "newScheduledAt": format_utc_datetime(new_at) if args.command == "scheduled-edit" else None}
        me = await client.get_me()
        if not me or not isinstance(me.id, int) or me.id <= 0:
            raise TelegramRuntimeError("Cannot bind approval to the current Telegram account.")
        if args.command == "scheduled-edit":
            # schedule_date is mandatory even for a body-only edit: normal
            # history and the queue may contain unrelated messages with the
            # same numeric ID. Never issue an ordinary history edit here.
            assert_schedule_lead_time(new_at)
        if args.dry_run:
            return {"dryRun": True, "chat": public_entity(entity), "operation": operation,
                    "approvalHash": scheduled_approval(identity, me.id, operation),
                    "approvalExpiresInSeconds": MESSAGE_APPROVAL_TTL_SECONDS,
                    "confirmationRequired": True, "policyMode": mode}
        scheduled_approval(identity, me.id, operation, args.approval_hash)
        if args.command == "scheduled-edit":
            assert_schedule_lead_time(new_at)
            request = functions.EditMessageRequest(peer=entity, id=target.id,
                                                   message=new_text, entities=new_entities, schedule_date=new_at,
                                                   schedule_repeat_period=before["repeatPeriodSeconds"])
        elif args.command == "scheduled-cancel":
            request = functions.DeleteScheduledMessagesRequest(peer=entity, id=[target.id])
        else:
            request = functions.SendScheduledMessagesRequest(peer=entity, id=[target.id])
        started = True
        response = await client(request)
        after = await get_scheduled_target(client, entity, target.id, required=False)
        result = {"chat": public_entity(entity), "scheduledMessageId": target.id,
                  "policyMode": mode, "retryPolicy": "Do not retry automatically after an ambiguous failure."}
        if args.command == "scheduled-edit":
            if after is None:
                raise TelegramRuntimeError("The edited message is no longer in the queue.")
            expected = {**before}
            if new_text is not None:
                expected["text"] = new_text
                expected["formattingDigest"] = provider_content_digest(new_entities)
            if scheduled_content(after) != expected or normalize_schedule_datetime(after.date) != new_at:
                raise TelegramRuntimeError("The scheduled message does not match the confirmed edit.")
            return {**result, "edited": True, "scheduledAt": format_utc_datetime(new_at),
                    "message": (await public_messages([after], entity))[0]}
        if after is not None:
            raise TelegramRuntimeError("The original message is still in the scheduled queue.")
        deletion = [u for u in getattr(response, "updates", [])
                    if type(u).__name__ == "UpdateDeleteScheduledMessages"
                    and utils.get_peer_id(u.peer) == utils.get_peer_id(entity) and target.id in u.messages]
        if len(deletion) != 1:
            raise TelegramRuntimeError("The provider did not prove removal of the exact queue entry.")
        sent_ids = getattr(deletion[0], "sent_messages", None) or []
        if args.command == "scheduled-cancel":
            if sent_ids:
                raise TelegramRuntimeError("The message was delivered while cancellation was in progress.")
            return {**result, "cancelled": True}
        index = deletion[0].messages.index(target.id)
        if len(sent_ids) != len(deletion[0].messages):
            raise TelegramRuntimeError("The provider did not map the queue ID to a delivered message ID.")
        delivered_id = sent_ids[index]
        delivered = exact_provider_message(await client.get_messages(entity, ids=delivered_id), entity, delivered_id, utils)
        delivered_content = scheduled_content(delivered)
        # Repetition belongs to the schedule, not to its delivered occurrence.
        delivered_content["repeatPeriodSeconds"] = before["repeatPeriodSeconds"]
        if delivered_content != before or not getattr(delivered, "from_scheduled", False):
            raise TelegramRuntimeError("The delivered message does not match the approved queue entry.")
        return {**result, "sent": True, "messageId": delivered_id,
                "message": (await public_messages([delivered], entity))[0]}
    except Exception as error:
        if started:
            raise TelegramRuntimeError("Scheduled-message result is ambiguous. Read the exact queue and chat; do not retry or switch transport.") from error
        if isinstance(error, TelegramRuntimeError):
            raise
        raise TelegramRuntimeError("Cannot prepare the exact scheduled-message operation; nothing was changed.") from error
    finally:
        await client.disconnect()


async def command_transcribe_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    """Start exactly one native transcription and await only its own updates.

    Telegram may consume a non-Premium quota when this request is submitted.
    Never turn a pending result into a polling loop of new transcribe requests,
    and never upload media to a second transcription provider automatically.
    """

    reference = message_reference(args)
    functions, types, utils, events, _markdown = import_telethon_workflows()
    client = build_client(args, identity)
    handler = None
    try:
        await ensure_authorized(client)
        entity, message = await resolve_message_target(client, reference)
        if message_media_type(message) not in {"voice", "round-video"}:
            raise TelegramRuntimeError("Select a Telegram voice message or round video for transcription.")
        updates: dict[int, Any] = {}
        changed = asyncio.Event()

        async def on_update(update):
            if (not isinstance(update, types.UpdateTranscribedAudio)
                    or update.msg_id != message.id
                    or utils.get_peer_id(update.peer) != utils.get_peer_id(entity)):
                return
            # A very early update may arrive before the RPC response; retain
            # only a small set for this exact peer/message, then select the
            # transcription ID returned by the authoritative initial request.
            if len(updates) < 4 or update.transcription_id in updates:
                updates[update.transcription_id] = update
                changed.set()

        handler = on_update
        client.add_event_handler(handler, events.Raw(types.UpdateTranscribedAudio))
        try:
            initial = await client(functions.TranscribeAudioRequest(peer=entity, msg_id=message.id))
        except Exception as error:
            code = getattr(error, "message", "")
            known = {"PREMIUM_ACCOUNT_REQUIRED": "premium_or_quota_required",
                     "MSG_VOICE_TOO_LONG": "voice_too_long", "TRANSCRIPTION_FAILED": "transcription_failed",
                     "MSG_VOICE_MISSING": "voice_unavailable"}
            if code in known or type(error).__name__ == "FloodWaitError":
                return {"available": False, "reason": known.get(code, "provider_rate_limit"),
                        "chat": public_entity(entity), "messageId": message.id,
                        "retryAfterSeconds": getattr(error, "seconds", None),
                        "automaticRetry": False}
            raise TelegramRuntimeError("Telegram transcription result is unknown; do not submit a duplicate request.") from error
        transcription_id = getattr(initial, "transcription_id", None)
        if (not isinstance(transcription_id, int) or isinstance(transcription_id, bool)
                or transcription_id == 0 or not -(1 << 63) <= transcription_id < (1 << 63)):
            raise TelegramRuntimeError("Telegram returned an invalid transcription result; do not repeat automatically.")
        current = initial
        deadline = asyncio.get_running_loop().time() + args.wait_seconds
        while bool(getattr(current, "pending", False)):
            current = updates.get(transcription_id, current)
            if not getattr(current, "pending", False):
                break
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                break
            changed.clear()
            try:
                await asyncio.wait_for(changed.wait(), timeout=remaining)
            except asyncio.TimeoutError:
                break
        transcript, truncated = bounded_string(getattr(current, "text", None), MAX_TRANSCRIPT_CHARS)
        return {"available": True, "source": "telegram", "chat": public_entity(entity),
                "messageId": message.id, "link": message_link(entity, message.id),
                "transcriptionId": transcription_id, "text": transcript, "textTruncated": truncated,
                "pending": bool(getattr(current, "pending", False)),
                "complete": not bool(getattr(current, "pending", False)) and not truncated,
                "remainingTrialCount": nonnegative_integer(getattr(initial, "trial_remains_num", None)),
                "trialResetsAt": telegram_status_timestamp(getattr(initial, "trial_remains_until_date", None)),
                "readState": {"mode": "transcription-only", "marksRead": False},
                "automaticRetry": False}
    except TelegramRuntimeError:
        raise
    except Exception as error:
        raise TelegramRuntimeError("Telegram transcription is unavailable; no external transcription provider was used.") from error
    finally:
        if handler is not None:
            client.remove_event_handler(handler)
        await client.disconnect()


def runtime_dependencies_ready(python: Path) -> bool:
    # A failed bootstrap can leave a Python executable behind. Probe the
    # libraries that the signed entrypoint actually uses in that interpreter,
    # without reading a Telegram session, preparing a venv or touching the network.
    try:
        result = subprocess.run(
            [str(python), "-I", "-B", "-c",
             "import runpy, sys; runtime = runpy.run_path(sys.argv[1]); "
             "runtime['import_telethon_workflows'](); runtime['import_qrcode']()",
             str(Path(__file__).resolve())],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            check=False, timeout=10,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0


def command_doctor(args: argparse.Namespace) -> dict[str, Any]:
    identity = identity_from_args(args)
    root = connection_root(identity)
    session_file = session_path(identity).with_suffix(".session")
    if session_file.exists():
        ensure_private_file(session_file)
    _api_id, _api_hash, legacy_cache_removed = require_app_credentials(identity)
    return {
        "runtimeReady": runtime_dependencies_ready(runtime_python()),
        "appCredentialsBundled": True,
        "appCredentialBoundary": "signed-runtime-package",
        "appCredentialsUserConfigRequired": False,
        "legacyApiHashCacheRemoved": legacy_cache_removed,
        "sessionPresent": session_file.exists(),
        "policy": load_policy(identity),
        "localRoot": str(root),
        "securityBoundary": "chat-only",
    }


# This interface returns update references only. It is useful to a model-free
# dispatcher, but is not a dispatcher, a task grant or a sending permission.
# The host must commit the returned page and cursor together; this provider
# never advances a separate progress file after an unconfirmed delivery.
MAX_MONITOR_EVENTS = 100


def monitor_int(value: Any, *, positive: bool = False) -> int:
    if type(value) is not int or value < (1 if positive else 0) or value >= 2**31:
        raise TelegramRuntimeError("Telegram monitor position is invalid.")
    return value


def monitor_date(value: Any) -> int:
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise TelegramRuntimeError("Telegram monitor state date is unavailable.")
    return monitor_int(int(value.timestamp()), positive=True)


def monitor_position(value: Any, *, channel: bool) -> dict:
    if channel:
        return {"pts": monitor_int(getattr(value, "pts", None), positive=True)}
    return {**{key: monitor_int(getattr(value, key, None)) for key in ("pts", "qts", "seq")},
            "date": monitor_date(getattr(value, "date", None))}


def monitor_account_scope(identity: Identity) -> dict:
    """The unchanged account-cloud monitor scope, shared with exact references."""
    return {"channel": None, "localAccountId": identity.account["id"] if identity.account else None,
            "companyBinding": identity.account["companyBinding"] if identity.account else None}


def monitor_conversation_key(identity: Identity, account_binding: str, peer_id: int) -> str:
    """Opaque correlation only, NOT sender identity, read proof or permission.

    Reuse the EXISTING private cursor key with a separate HMAC domain. Unlike a
    plain hash of a native peer ID, it cannot be enumerated by the backend, and
    another account/company/local binding cannot reuse it. Message text, edits,
    unread state and the human workflow version do not change conversation ID.
    """
    if (not isinstance(account_binding, str) or re.fullmatch(r"[a-f0-9]{64}", account_binding) is None
            or type(peer_id) is not int or not 0 < abs(peer_id) < 2**63):
        raise TelegramRuntimeError("Conversation correlation is unavailable.", code="TELEGRAM_REFERENCE_SCOPE_CHANGED")
    body = json.dumps([account_binding, str(peer_id)], separators=(",", ":")).encode("ascii")
    digest = hmac.new(overview_cursor_key(identity), b"trelio-telegram-conversation/v1\x00" + body, hashlib.sha256).hexdigest()
    return "telegram-conversation/v1." + digest


async def outgoing_conversation_reference(client: Any, identity: Identity, entity: Any) -> dict:
    """SAME account-cloud HMAC, not a model hash or permission to read/ACK.

    Marked peer identity comes from the resolved native entity, never the input
    username or a display name. No monitor cursor/history/body is read or saved.
    Only this optional metadata failure is swallowed; send failures stay intact.
    """
    try:
        _functions, _types, utils, _events, _markdown = import_telethon_workflows()
        binding = await overview_binding(client, identity, "monitor/v1", monitor_account_scope(identity), version="monitor-checkpoint/v1")
        return {"available": True, "conversationKey": monitor_conversation_key(identity, binding, utils.get_peer_id(entity))}
    except Exception:
        return {"available": False, "code": "TELEGRAM_CONVERSATION_REFERENCE_UNAVAILABLE"}


async def reference_conversation_key(client: Any, identity: Identity, args: argparse.Namespace) -> str:
    binding = await overview_binding(client, identity, "monitor/v1", monitor_account_scope(identity), version="monitor-checkpoint/v1")
    key = monitor_conversation_key(identity, binding, int(args.chat))
    expected = getattr(args, "expected_conversation_key", None)
    if expected is not None and not hmac.compare_digest(key, expected):
        raise TelegramRuntimeError("The observed Telegram conversation scope changed; preserve the original reference.",
                                   code="TELEGRAM_REFERENCE_SCOPE_CHANGED", details={"writeAttempted": False,
                                   "writeOutcome": "not_attempted", "automaticRetryAllowed": False})
    return key


def monitor_message(message: Any, utils: Any, *, kind: str, channel_peer: int | None) -> dict:
    """Project native author/peer identity; never serialize a TL object or body.

    A forwarded author and an account with a matching username cannot become
    the actual sender. Opaque string IDs also avoid JavaScript integer loss.
    The revision deliberately includes semantic content in a one-way digest,
    without unstable file_reference/access_hash transport credentials.
    """
    message_id = monitor_int(getattr(message, "id", None), positive=True)
    peer = getattr(message, "peer_id", None)
    if type(peer).__name__ not in {"PeerUser", "PeerChat", "PeerChannel"}:
        raise TelegramRuntimeError("Telegram monitor message peer is unavailable.")
    peer_id = utils.get_peer_id(peer)
    if type(peer_id) is not int or peer_id == 0 or abs(peer_id) >= 2**63 or channel_peer is not None and peer_id != channel_peer:
        raise TelegramRuntimeError("Telegram monitor response crossed its stream.")
    sender = getattr(message, "from_id", None)
    sender_id = getattr(sender, "user_id", None) if type(sender).__name__ == "PeerUser" else None
    # Telegram may omit from_id in an incoming private dialog. Its native
    # PeerUser is then the actual interlocutor, not a display-name inference.
    # Never apply this to outgoing messages or channel/anonymous senders.
    if sender is None and type(peer).__name__ == "PeerUser" and getattr(message, "out", None) is False:
        sender_id = getattr(peer, "user_id", None)
    if type(sender_id) is not int or not 0 < sender_id < 2**63:
        sender_id = None
    body = getattr(message, "message", None)
    if body is not None and (not isinstance(body, str) or len(body) > 65536):
        raise TelegramRuntimeError("Telegram monitor message exceeds its content bound.")
    entities = getattr(message, "entities", None) or []
    if not isinstance(entities, list) or len(entities) > 256:
        raise TelegramRuntimeError("Telegram monitor entity metadata exceeds its bound.")
    formatting = []
    for entity in entities:
        # Only stable semantic fields enter the digest. In particular an
        # InputUser embedded in a mention must not add its access hash.
        fields = {key: getattr(entity, key, None) for key in ("offset", "length", "url", "language")}
        mentioned = getattr(entity, "user_id", None)
        fields["user_id"] = getattr(mentioned, "user_id", mentioned)
        fields["document_id"] = getattr(entity, "document_id", None)
        if any(value is not None and type(value) not in {str, int} for value in fields.values()):
            raise TelegramRuntimeError("Telegram monitor entity metadata is invalid.")
        formatting.append([type(entity).__name__, fields])
    def timestamp(field):
        value = getattr(message, field, None)
        if value is None and field != "date":
            return None
        if not isinstance(value, datetime) or value.tzinfo is None:
            raise TelegramRuntimeError("Telegram monitor message date is invalid.")
        return value.isoformat()
    media = getattr(message, "media", None)
    media_object = getattr(message, "document", None) or getattr(message, "photo", None)
    media_id = getattr(media_object, "id", None)
    if media_id is not None and type(media_id) is not int:
        raise TelegramRuntimeError("Telegram monitor media identity is invalid.")
    topic_id = message_thread_id(message)
    outgoing = getattr(message, "out", None)
    if type(outgoing) is not bool:
        raise TelegramRuntimeError("Telegram monitor message direction is unavailable.")
    semantic = [str(peer_id), message_id, body, formatting, timestamp("date"), timestamp("edit_date"),
                str(sender_id) if sender_id is not None else None, outgoing, topic_id,
                getattr(getattr(message, "reply_to", None), "reply_to_msg_id", None),
                type(media).__name__ if media is not None else None, str(media_id) if media_id is not None else None,
                getattr(message, "fwd_from", None) is not None, getattr(message, "via_bot_id", None) is not None]
    return {"id": f"message:{peer_id}:{message_id}", "revision": overview_digest(semantic), "kind": kind,
            "chatId": str(peer_id), "messageId": str(message_id), "topicId": str(topic_id) if topic_id else None,
            "senderUserId": str(sender_id) if sender_id is not None else None,
            "senderNamespace": "telegram_user_id" if sender_id is not None else None,
            "outgoing": outgoing, "forwarded": getattr(message, "fwd_from", None) is not None,
            "viaBot": getattr(message, "via_bot_id", None) is not None,
            # This native flag refers to the authenticated account, including
            # ID mentions without a username. Display names, quoted/forwarded
            # text and an @ substring never establish an addressed message.
            "attention": "none" if outgoing else "direct" if type(peer).__name__ == "PeerUser"
            else "mention" if getattr(message, "mentioned", False) is True else "none"}


async def monitor_addressed_message(client, message, utils, *, kind, channel_peer):
    """Resolve a direct reply using only its exact native parent in this peer.

    Native `mentioned` already covers most addressed replies. The independent
    parent check also handles replies without that flag; no history scan,
    username matching, model invocation or read acknowledgement is introduced.
    The outer signed source process retains its original deadline and bound.
    """
    event = monitor_message(message, utils, kind=kind, channel_peer=channel_peer)
    reply = getattr(message, "reply_to", None)
    parent_id = getattr(reply, "reply_to_msg_id", None)
    if event["attention"] != "none" or event["outgoing"] or parent_id is None:
        return event
    # Cross-peer quotes and topic roots are not replies to this account.
    target_peer = getattr(reply, "reply_to_peer_id", None)
    if target_peer is not None and utils.get_peer_id(target_peer) != int(event["chatId"]):
        return event
    monitor_int(parent_id, positive=True)
    parent = await client.get_messages(message.peer_id, ids=parent_id)
    if parent is None:
        return event  # A deleted parent cannot prove who was addressed.
    me = await client.get_me()
    sender = getattr(parent, "from_id", None)
    if (type(parent).__name__ == "Message" and getattr(parent, "id", None) == parent_id
            and utils.get_peer_id(getattr(parent, "peer_id", None)) == int(event["chatId"])
            and getattr(parent, "out", None) is True and type(sender).__name__ == "PeerUser"
            and getattr(sender, "user_id", None) == getattr(me, "id", None)):
        event["attention"] = "reply"
    return event


def import_telethon_monitor():
    from telethon import utils
    from telethon.tl.functions.updates import GetStateRequest, GetDifferenceRequest, GetChannelDifferenceRequest
    from telethon.tl.functions.channels import GetFullChannelRequest
    from telethon.tl.types import ChannelMessagesFilterEmpty
    return GetStateRequest, GetDifferenceRequest, GetChannelDifferenceRequest, GetFullChannelRequest, ChannelMessagesFilterEmpty, utils


def validate_monitor_input(args):
    # Reject an attempted reset before venv/session/bootstrap I/O. This option
    # is an INITIAL unread catch-up, never recovery from an existing checkpoint.
    seed = getattr(args, "initial_account_cursor", None)
    unread = getattr(args, "unread_backfill", False)
    if (unread or seed is not None) and (getattr(args, "cursor", None) is not None
            or not re.fullmatch(r"-[1-9][0-9]{0,18}", str(getattr(args, "chat", ""))) or unread and seed is not None):
        raise TelegramRuntimeError("Initial history requires one exact channel ID, one mode and no channel cursor.", code="TELEGRAM_MONITOR_INVALID_INPUT")
    if seed is not None and (not isinstance(seed, str) or not 1 <= len(seed) <= 2048 or any(c.isspace() for c in seed)):
        raise TelegramRuntimeError("Initial account checkpoint is invalid.", code="TELEGRAM_MONITOR_INVALID_INPUT")


def import_telethon_monitor_history():
    from telethon.tl.functions.messages import GetPeerDialogsRequest, GetHistoryRequest
    from telethon.tl.types import InputDialogPeer
    return GetPeerDialogsRequest, GetHistoryRequest, InputDialogPeer


async def monitor_initial_history(client, channel, peer_id, utils, position, backfill, limit, since=None):
    """One bounded initial history page, then the ORIGINAL pts catch-up.

    Capture pts before inspecting the dialog/history. New messages/edits during
    pagination therefore remain in the later native difference. Frozen bounds
    do not follow another client's read marker or a moving last-message ID.
    Message content is hashed using the SAME monitor projection, not persisted.
    This does not recover earlier deleted messages or prove an atomic snapshot.
    """
    GetDialogs, GetHistory, InputDialogPeer = import_telethon_monitor_history()
    if backfill is None:
        response = await client(GetDialogs(peers=[InputDialogPeer(peer=await client.get_input_entity(channel))]))
        dialogs = getattr(response, "dialogs", None)
        if not isinstance(dialogs, list) or len(dialogs) != 1 or type(dialogs[0]).__name__ != "Dialog" \
                or utils.get_peer_id(dialogs[0].peer) != peer_id:
            raise TelegramRuntimeError("Initial unread dialog metadata is unavailable.", code="TELEGRAM_MONITOR_GAP")
        # A channel first seen in an account difference must include messages
        # already read on another device. Its authenticated old account date,
        # not the current unread flag, defines that initial interval.
        lower = 0 if since is not None else monitor_int(getattr(dialogs[0], "read_inbox_max_id", None))
        upper = monitor_int(getattr(dialogs[0], "top_message", None))
        # Native message offsets are signed TL int. Never wrap top+1 or replace
        # a missing read marker with zero (which would silently widen history).
        if upper >= 2**31 - 1 or lower >= 2**31:
            raise TelegramRuntimeError("Initial unread interval cannot be represented safely.", code="TELEGRAM_MONITOR_GAP")
        if lower >= upper:
            return [], {"position": position}, True
        backfill = {"lower": lower, "upper": upper, "before": upper + 1}
        if since is not None:
            backfill.update(since=since, beforeDate=2**31-1)
    lower, upper, before = (backfill[key] for key in ("lower", "upper", "before"))
    response = await client(GetHistory(peer=channel, offset_id=before, offset_date=None,
        add_offset=0, limit=limit, max_id=upper+1, min_id=lower, hash=0))
    rows = getattr(response, "messages", None)
    if type(response).__name__ not in {"Messages", "MessagesSlice", "ChannelMessages"} \
            or not isinstance(rows, list) or len(rows) > limit:
        raise TelegramRuntimeError("Initial unread history is unavailable.", code="TELEGRAM_MONITOR_GAP")
    events = []
    previous = before
    previous_date = backfill.get("beforeDate")
    finished = False
    for message in rows:
        message_id = monitor_int(getattr(message, "id", None), positive=True)
        if not lower < message_id < previous or message_id > upper \
                or type(message).__name__ not in {"Message", "MessageService"} \
                or utils.get_peer_id(message.peer_id) != peer_id:
            raise TelegramRuntimeError("Initial unread history changed scope or did not advance.", code="TELEGRAM_MONITOR_GAP")
        previous = message_id
        include = True
        if since is not None:
            native_date = monitor_date(getattr(message, "date", None))
            if native_date > previous_date:
                raise TelegramRuntimeError("Initial channel history date order is unavailable.", code="TELEGRAM_MONITOR_GAP")
            previous_date = native_date
            include = native_date >= since
            finished = finished or not include
        if include and type(message).__name__ == "Message":
            events.append(await monitor_addressed_message(client, message, utils, kind="new", channel_peer=peer_id))
    # A short page is not provider exhaustion. Continue until an exact empty
    # bounded history page; service-only pages still advance their native ID.
    # Even after exhaustion require the first original-pts difference before
    # the host may call this stream final or retire its triggering account hint.
    next_state = {"position": position}
    if rows and not finished:
        next_state["backfill"] = {"lower": lower, "upper": upper, "before": previous}
        if since is not None:
            next_state["backfill"].update(since=since, beforeDate=previous_date)
    return events, next_state, True


async def command_monitor_async(args: argparse.Namespace, identity: Identity) -> dict[str, Any]:
    """One bounded passive native difference. No unread-only position or ACK.

    The account sequence covers private/basic-group cloud messages; channels
    have independent pts and require their exact --chat stream. Secret chats
    are explicitly outside this interface. A gap/oversized response retains the
    old cursor; never jump to a server's new pts and pretend nothing was lost.
    """
    validate_monitor_input(args)
    limit = getattr(args, "limit", MAX_MONITOR_EVENTS)
    if type(limit) is not int or not 10 <= limit <= MAX_MONITOR_EVENTS:
        raise TelegramRuntimeError("Monitor --limit must be 10..100.")
    try:
        client = build_client(args, identity)
    except Exception as error:
        projected = monitor_failure(error, stage="client_preparation")
        if projected is error:
            raise
        raise projected from error
    failure = None
    stage = "authorization"
    try:
        await ensure_authorized(client)
        if getattr(args, "online_presence", False):
            await publish_online_presence(client)
        stage = "native_api_preparation"
        GetState, GetDifference, GetChannelDifference, GetFullChannel, Empty, utils = import_telethon_monitor()
        channel = None
        peer_id = None
        if getattr(args, "chat", None):
            channel = await resolve_entity(client, args.chat)
            if type(channel).__name__ != "Channel":
                raise TelegramRuntimeError("Monitor --chat requires an exact channel or supergroup; private/basic groups use the account stream.")
            peer_id = utils.get_peer_id(channel)
            if type(peer_id) is not int or peer_id >= 0:
                raise TelegramRuntimeError("Telegram monitor channel identity is invalid.")
        # Counters survive ordinary UI/message-workflow updates. This fixed
        # monitor protocol epoch is independent of the human preview epoch;
        # current local account/binding still invalidates an old source cursor,
        # even when two imported locators address the same provider session.
        stage = "account_binding"
        binding = await overview_binding(client, identity, "monitor/v1", {
            "channel": str(peer_id) if peer_id is not None else None,
            "localAccountId": identity.account["id"] if identity.account else None,
            "companyBinding": identity.account["companyBinding"] if identity.account else None,
        }, version="monitor-checkpoint/v1")
        stage = "cursor_validation"
        token = getattr(args, "cursor", None)
        state = overview_cursor(identity, binding, token=token, purpose="monitor") if token else None
        if state is not None:
            expected_keys = {"pts"} if channel is not None else {"pts", "qts", "seq", "date"}
            if not isinstance(state, dict) or set(state) not in ({"position"}, {"position", "backfill"}) \
                    or not isinstance(state["position"], dict) or set(state["position"]) != expected_keys:
                raise TelegramRuntimeError("Telegram monitor cursor state is invalid.")
            for key, value in state["position"].items():
                monitor_int(value, positive=key == "date" or channel is not None)
            if "backfill" in state:
                initial = state["backfill"]
                if channel is None or not isinstance(initial, dict) or set(initial) not in (
                        {"lower", "upper", "before"}, {"lower", "upper", "before", "since", "beforeDate"}) \
                        or any(type(value) is not int for value in initial.values()) \
                        or not 0 <= initial["lower"] < initial["before"] <= initial["upper"] + 1 < 2**31 \
                        or "since" in initial and (initial["lower"] != 0 or not 0 < initial["since"] < 2**31
                            or not 0 < initial["beforeDate"] < 2**31):
                    raise TelegramRuntimeError("Telegram monitor backfill cursor state is invalid.", code="TELEGRAM_MONITOR_INVALID_CURSOR")
        events = []
        channels_to_sync = set()
        unresolved_deletions = []
        more = False
        account_seed = getattr(args, "initial_account_cursor", None)
        since = state.get("backfill", {}).get("since") if state else None
        if account_seed is not None:
            # Decode the ORIGINAL account-cloud checkpoint under its own exact
            # native binding and monitor HMAC purpose. A model timestamp, a
            # channel/overview cursor or another account never supplies scope.
            account_binding = await overview_binding(client, identity, "monitor/v1", monitor_account_scope(identity), version="monitor-checkpoint/v1")
            account_state = overview_cursor(identity, account_binding, token=account_seed, purpose="monitor")
            if not isinstance(account_state, dict) or set(account_state) != {"position"} \
                    or not isinstance(account_state["position"], dict) or set(account_state["position"]) != {"pts", "qts", "seq", "date"}:
                raise TelegramRuntimeError("Initial account checkpoint is invalid.", code="TELEGRAM_MONITOR_INVALID_CURSOR")
            for key, value in account_state["position"].items():
                monitor_int(value, positive=key == "date")
            since = account_state["position"]["date"]
        initial_history = bool(getattr(args, "unread_backfill", False) or account_seed is not None or state is not None and "backfill" in state)
        stage = "native_difference"
        if initial_history:
            if channel is None:
                raise TelegramRuntimeError("Initial unread backfill needs a channel stream.", code="TELEGRAM_MONITOR_INVALID_INPUT")
            position = state["position"] if state is not None else monitor_position((await client(GetFullChannel(channel=channel))).full_chat, channel=True)
            events, next_state, more = await monitor_initial_history(client, channel, peer_id, utils,
                position, state.get("backfill") if state else None, limit, since=since)
        elif state is None:
            native = (await client(GetFullChannel(channel=channel))).full_chat if channel is not None else await client(GetState())
            position = monitor_position(native, channel=channel is not None)
        else:
            old = state["position"]
            if channel is not None:
                response = await client(GetChannelDifference(channel=channel, filter=Empty(), pts=old["pts"], limit=limit, force=False))
                constructors = {"ChannelDifference", "ChannelDifferenceEmpty"}
            else:
                # pts_total_limit is intentionally absent: its fast-update
                # semantics would turn a large recoverable backlog into a
                # synthetic TooLong. Page through the original position.
                response = await client(GetDifference(pts=old["pts"], qts=old["qts"], date=datetime.fromtimestamp(old["date"], timezone.utc), pts_limit=limit))
                constructors = {"Difference", "DifferenceSlice", "DifferenceEmpty"}
            stage = "project_updates"
            name = type(response).__name__
            if name not in constructors:
                # Includes native *TooLong: a resync needs explicit review and
                # historical backfill, never silent cursor reset/new baseline.
                raise TelegramRuntimeError("Telegram monitor has an update gap or unsupported response; retain the cursor and review backfill.", code="TELEGRAM_MONITOR_GAP")
            if channel is not None:
                position = monitor_position(response, channel=True)
                more = getattr(response, "final", None) is not True
            elif name == "DifferenceEmpty":
                position = {**old, "date": monitor_date(response.date), "seq": monitor_int(response.seq)}
            else:
                position = monitor_position(response.intermediate_state if name == "DifferenceSlice" else response.state, channel=False)
                more = name == "DifferenceSlice"
            if position["pts"] < old["pts"] or channel is None and position["qts"] < old["qts"] or more and position == old:
                raise TelegramRuntimeError("Telegram monitor position did not advance safely.", code="TELEGRAM_MONITOR_GAP")
            messages = getattr(response, "new_messages", [])
            updates = getattr(response, "other_updates", [])
            if not isinstance(messages, list) or not isinstance(updates, list) or len(messages) + len(updates) > 1000:
                raise TelegramRuntimeError("Telegram monitor page exceeds its bound; retain the cursor.", code="TELEGRAM_MONITOR_GAP")
            for message in messages:
                if type(message).__name__ == "Message":
                    events.append(await monitor_addressed_message(client, message, utils, kind="new", channel_peer=peer_id))
                elif type(message).__name__ != "MessageService":
                    raise TelegramRuntimeError("Telegram monitor message is unavailable; retain the cursor.", code="TELEGRAM_MONITOR_GAP")
            for update in updates:
                update_name = type(update).__name__
                if update_name in {"UpdateEditMessage", "UpdateEditChannelMessage", "UpdateNewMessage", "UpdateNewChannelMessage"}:
                    events.append(await monitor_addressed_message(client, update.message, utils, kind="edit" if update_name.startswith("UpdateEdit") else "new", channel_peer=peer_id))
                elif update_name in {"UpdateChannelTooLong", "UpdateChannel"} and channel is None:
                    channel_id = getattr(update, "channel_id", None)
                    if type(channel_id) is not int or channel_id <= 0:
                        raise TelegramRuntimeError("Telegram monitor channel update is invalid.")
                    channels_to_sync.add(str(channel_id))
                elif update_name in {"UpdateDeleteMessages", "UpdateDeleteChannelMessages"}:
                    ids = getattr(update, "messages", None)
                    if not isinstance(ids, list) or len(ids) > MAX_MONITOR_EVENTS:
                        raise TelegramRuntimeError("Telegram monitor deletion metadata exceeds its bound.")
                    if update_name == "UpdateDeleteChannelMessages":
                        if channel is None or getattr(update, "channel_id", None) != channel.id:
                            raise TelegramRuntimeError("Telegram monitor deletion crossed its channel stream.")
                        for message_id in ids:
                            message_id = monitor_int(message_id, positive=True)
                            events.append({"id": f"message:{peer_id}:{message_id}", "revision": overview_digest(["deleted", peer_id, message_id, position["pts"]]),
                                           "kind": "delete", "chatId": str(peer_id), "messageId": str(message_id)})
                    else:
                        # Account deletion IDs do not identify their peer. Do
                        # not invent a chat or wake it. A host may resolve only
                        # previously journaled exact account message references.
                        unresolved_deletions.extend(str(monitor_int(item, positive=True)) for item in ids)
            if len(events) > MAX_MONITOR_EVENTS or len(channels_to_sync) > MAX_MONITOR_EVENTS or len(unresolved_deletions) > MAX_MONITOR_EVENTS:
                raise TelegramRuntimeError("Telegram monitor page exceeds its bound; retain the cursor.", code="TELEGRAM_MONITOR_GAP")
        if not initial_history:
            next_state = {"position": position}
        stage = "conversation_binding"
        if events:
            # One native account binding per page, never a profile read for
            # every message. The monitor cursor/digest ABI itself is unchanged.
            routing_binding = binding if channel is None else await overview_binding(client, identity, "monitor/v1",
                monitor_account_scope(identity), version="monitor-checkpoint/v1")
            keys = {chat: monitor_conversation_key(identity, routing_binding, int(chat)) for chat in {event["chatId"] for event in events}}
            for event in events:
                event["conversationKey"] = keys[event["chatId"]]
        stage = "cursor_encoding"
        return {"schemaVersion": 1, "stream": {"kind": "channel" if channel is not None else "account_cloud", "chatId": str(peer_id) if peer_id is not None else None},
                "baselineOnly": state is None and not initial_history, "events": events, "channelsToSync": sorted(channels_to_sync),
                "unresolvedDeletionIds": sorted(set(unresolved_deletions)),
                "nextCursor": overview_cursor(identity, binding, state=next_state, purpose="monitor"), "hasMore": more,
                "coverage": {"historicalBackfill": initial_history, "secretChatsIncluded": False, "otherChannelStreamsIncluded": False,
                             **({("initialAccountInterval" if since is not None else "initialUnreadOnly"): True,
                                 "snapshotAtomic": False, **({"earlierEditsIncluded": False} if since is not None else {})} if initial_history else {})},
                "readState": {"readReceiptsSent": False, "viewsRegistered": False}}
    except TelegramRuntimeError as error:
        failure = error
        projected = monitor_failure(error, stage=stage)
        if projected is error:
            raise
        raise projected from error
    except Exception as error:
        failure = error
        raise monitor_failure(error, stage=stage) from error
    finally:
        try:
            await client.disconnect()
        except Exception as error:
            # A failed cleanup must neither leak raw SDK/session diagnostics
            # nor turn an undelivered page into success. Preserve an existing
            # gap/auth failure rather than replacing its recovery meaning.
            if failure is None:
                raise TelegramRuntimeError("Telegram monitor cleanup failed; no cursor page was delivered.", code="TELEGRAM_MONITOR_UNAVAILABLE") from error


def command_policy(args: argparse.Namespace) -> dict[str, Any]:
    identity = identity_from_args(args)
    if args.policy_command == "set":
        if args.send_mode not in POLICY_MODES:
            raise TelegramRuntimeError("Persistent policy supports only confirm or read-only.")
        write_private_json(policy_path(identity), {"sendMode": args.send_mode})
    return {
        "policy": load_policy(identity),
        "path": str(policy_path(identity)),
    }


def run_async_command(args: argparse.Namespace) -> dict[str, Any]:
    identity = identity_from_args(args)
    with session_lock(identity):
        if args.command == "login":
            return asyncio.run(command_login_async(args, identity))
        if args.command == "monitor":
            return asyncio.run(command_monitor_async(args, identity))
        if args.command == "read-reference":
            return asyncio.run(command_message_read_async(args, identity))
        if args.command == "reply-reference":
            return asyncio.run(command_reply_async(args, identity))
        if args.command == "ack-reference":
            return asyncio.run(command_reference_ack_async(args, identity))
        if args.command == "dialogs":
            return asyncio.run(command_dialogs_async(args, identity))
        if args.command == "folders":
            return asyncio.run(command_folders_async(args, identity))
        if args.command == "resolve-phone":
            return asyncio.run(command_resolve_phone_async(args, identity))
        if args.command == "audience-count":
            return asyncio.run(command_audience_count_async(args, identity))
        if args.command in {"channel-stats", "album", "send-album", "forward"}:
            return asyncio.run(import_channel_tools().run(args, identity, sys.modules[__name__]))
        if args.command in import_conversation_tools().COMMANDS:
            return asyncio.run(import_conversation_tools().run(args, identity, sys.modules[__name__]))
        if args.command in import_inbox_tools().COMMANDS:
            return asyncio.run(import_inbox_tools().run(args, identity, sys.modules[__name__]))
        if args.command in import_interaction_tools().COMMANDS:
            return asyncio.run(import_interaction_tools().run(args, identity, sys.modules[__name__]))
        if args.command in import_authoring_tools().COMMANDS:
            return asyncio.run(import_authoring_tools().run(args, identity, sys.modules[__name__]))
        if args.command in import_community_tools().COMMANDS:
            return asyncio.run(import_community_tools().run(args, identity, sys.modules[__name__]))
        if args.command == "members":
            return asyncio.run(command_members_async(args, identity))
        if args.command == "read":
            return asyncio.run(command_read_async(args, identity))
        if args.command == "thread":
            return asyncio.run(command_thread_async(args, identity))
        if args.command == "reply":
            return asyncio.run(command_reply_async(args, identity))
        if args.command == "transcribe":
            return asyncio.run(command_transcribe_async(args, identity))
        if args.command in {"scheduled-edit", "scheduled-cancel", "scheduled-send-now"}:
            return asyncio.run(command_scheduled_mutation_async(args, identity))
        if args.command == "scheduled":
            return asyncio.run(command_scheduled_async(args, identity))
        if args.command == "search":
            return asyncio.run(command_search_async(args, identity))
        if args.command in {"export", "daily-export"}:
            return asyncio.run(command_export_async(args, identity))
        if args.command == "download":
            return asyncio.run(command_download_async(args, identity))
        if args.command == "send":
            return asyncio.run(command_send_async(args, identity))
        if args.command == "edit":
            if args.dry_run:
                return asyncio.run(command_edit_preview_async(args, identity))
            return asyncio.run(command_edit_async(args, identity))
    raise TelegramRuntimeError(f"Unsupported Telegram command: {args.command}")


def add_connection_arguments(parser: argparse.ArgumentParser) -> None:
    # The generic signed-runtime host supplies these through protected
    # TRELIO_SKILL_* environment fields. Optional flags keep exact legacy
    # invocations working only when they match the host-owned values.
    parser.add_argument("--company-id")
    parser.add_argument("--member-id")
    parser.add_argument("--connection-id")


def add_export_arguments(parser: argparse.ArgumentParser) -> None:
    """Declare the shared bounded contract for export and daily-export."""

    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument(
        "--chat",
        action="append",
        help="Exact chat id or username; repeat to export several chats",
    )
    selection.add_argument(
        "--all-dialogs",
        action="store_true",
        help="Export a bounded page of dialogs",
    )
    parser.add_argument("--since", required=True, help="Inclusive ISO 8601 boundary")
    parser.add_argument("--until", required=True, help="Exclusive ISO 8601 boundary")
    parser.add_argument("--timezone", default=DEFAULT_EXPORT_TIMEZONE)
    parser.add_argument("--archive-scope", choices=ARCHIVE_SCOPES, default="all",
                        help="active excludes archive before history; archived selects only archive")
    parser.add_argument("--cursor", help="Resume the same period/selection using coverage.nextCursor")
    parser.add_argument(
        "--chat-type",
        choices=("any", "group", "channel", "user", "bot"),
        default="any",
    )
    parser.add_argument(
        "--dialog-limit",
        type=int,
        choices=range(1, 1_001),
        default=DEFAULT_EXPORT_DIALOG_LIMIT,
        metavar="1..1000",
    )
    parser.add_argument(
        "--per-chat-limit",
        type=int,
        choices=range(1, 5_001),
        default=DEFAULT_EXPORT_PER_CHAT_LIMIT,
        metavar="1..5000",
    )
    parser.add_argument(
        "--scan-limit",
        type=int,
        choices=range(1, 50_001),
        default=DEFAULT_EXPORT_SCAN_LIMIT,
        metavar="1..50000",
    )
    parser.add_argument(
        "--total-message-limit",
        type=int,
        choices=range(1, 50_001),
        default=DEFAULT_EXPORT_TOTAL_MESSAGE_LIMIT,
        metavar="1..50000",
    )
    parser.add_argument(
        "--max-output-bytes",
        type=int,
        choices=range(1_048_576, MAX_EXPORT_OUTPUT_BYTES + 1),
        default=DEFAULT_EXPORT_MAX_OUTPUT_BYTES,
        metavar="1048576..16777216",
    )
    parser.add_argument(
        "--chronological",
        action="store_true",
        help="Return oldest retained message first inside each chat",
    )
    parser.add_argument(
        "--include-links",
        action="store_true",
        help="Include normalized URL entities in addition to message text",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Compatibility flag; runtime output is always JSON",
    )


def add_message_target_arguments(parser: argparse.ArgumentParser) -> None:
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--chat", help="Exact peer, together with --message-id")
    target.add_argument("--link", help="Telegram message, forum-topic or channel-comment link")
    parser.add_argument("--message-id", type=positive_message_id)


def windows_upload_path(value: str) -> str:
    """Let Win32 open a deep local selection without a machine policy change."""
    import ntpath

    # Extended paths require an absolute spelling. Normalize dots and slashes
    # before adding the prefix, keeping symlinks for the existing file checks.
    # Do not reinterpret URLs or a caller's existing device namespace.
    if "://" in value or value.startswith(("\\\\?\\", "\\\\.\\")):
        return value
    absolute = ntpath.abspath(ntpath.expanduser(value))
    if len(absolute.encode("utf-16-le")) < 260 * 2:
        return value
    if absolute.startswith("\\\\"):
        return "\\\\?\\UNC\\" + absolute[2:]
    return "\\\\?\\" + absolute


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Fippo Telegram MTProto runtime")
    add_connection_arguments(parser)
    commands = parser.add_subparsers(dest="command", required=True)
    # All public --file consumers share this conversion, including the SDK
    # path mode. The message, account and delivery identity remain untouched.
    upload_path = windows_upload_path if sys.platform == "win32" else str
    import_channel_tools().add_parsers(commands, positive_message_id, upload_path)
    import_community_tools().add_parsers(commands, positive_message_id)
    import_channel_setup().add_parsers(commands, text_delivery_id)
    import_authoring_tools().add_parsers(commands, positive_message_id, upload_path)
    import_interaction_tools().add_parsers(commands, positive_message_id)
    import_conversation_tools().add_parsers(commands, positive_message_id)
    import_inbox_tools().add_parsers(commands, positive_message_id)
    commands.add_parser("bootstrap", help="Install the pinned local Telethon runtime")
    commands.add_parser("doctor", help="Check local runtime, policy and session without revealing secrets")
    commands.add_parser("__trelio_account_remove", help=argparse.SUPPRESS)
    policy = commands.add_parser("policy", help="Read or update local sending policy")
    policy_commands = policy.add_subparsers(dest="policy_command", required=True)
    policy_commands.add_parser("show")
    policy_set = policy_commands.add_parser("set")
    policy_set.add_argument("--send-mode", choices=POLICY_MODES, required=True)
    login = commands.add_parser(
        "login",
        help="Authorize the personal session through a protected local browser page",
    )
    login_method = login.add_mutually_exclusive_group()
    login_method.add_argument("--qr", action="store_true", help="Open QR login immediately")
    login_method.add_argument("--code", action="store_true", help="Open phone and code login immediately")
    login.add_argument(
        "--terminal-prompts",
        action="store_true",
        help="Use the current visible terminal instead of the protected local browser page",
    )
    login.add_argument(
        "--qr-timeout",
        type=int,
        choices=range(30, 601),
        default=DEFAULT_QR_LOGIN_TIMEOUT_SECONDS,
        metavar="30..600",
    )
    login.add_argument(
        "--qr-refresh-seconds",
        type=int,
        choices=range(5, 61),
        default=DEFAULT_QR_REFRESH_SECONDS,
        metavar="5..60",
    )
    monitor = commands.add_parser("monitor", help="Read one passive metadata-only native update page")
    monitor.add_argument("--chat", help="Exact channel/supergroup stream; omit for private/basic-group account updates")
    monitor.add_argument("--cursor", help="Exact previous monitor cursor, never an unread flag")
    monitor.add_argument("--unread-backfill", action="store_true", help="Initial exact channel unread interval; no cursor/reset")
    monitor.add_argument("--initial-account-cursor", help="Initial channel history since an exact original account checkpoint; no reset")
    monitor.add_argument("--online-presence", action="store_true", help="Report real polling activity; Telegram privacy and expiration still apply")
    monitor.add_argument("--limit", type=int, choices=range(10, 101), default=100, metavar="10..100")
    dialogs = commands.add_parser("dialogs", help="List or narrowly search dialogs")
    dialogs.add_argument("--query")
    dialogs.add_argument("--limit", type=int, choices=range(1, 101), default=20, metavar="1..100")
    dialogs.add_argument("--archive-scope", choices=ARCHIVE_SCOPES, default="all",
                         help="Inventory all, active (outside archive), or archived dialogs")
    dialogs.add_argument("--cursor", help="Resume metadata enumeration/verification with coverage.nextCursor")
    resolve_phone = commands.add_parser(
        "resolve-phone",
        help="Resolve one international phone number when Telegram privacy allows it",
    )
    resolve_phone.add_argument(
        "--phone",
        required=True,
        help="One international number beginning with +; never returned in JSON",
    )
    audience_count = commands.add_parser(
        "audience-count",
        help="Read the current subscriber/member count without listing people or messages",
    )
    audience_count.add_argument("--chat", required=True, help="Exact dialogs[].id or @username")
    members = commands.add_parser(
        "members",
        help="List a bounded page of visible group members or channel subscribers",
    )
    members.add_argument("--chat", required=True)
    members.add_argument(
        "--query",
        help="Optional Telegram-side search by visible name or username",
    )
    members.add_argument(
        "--limit",
        type=int,
        choices=range(1, MAX_MEMBER_LIMIT + 1),
        default=DEFAULT_MEMBER_LIMIT,
        metavar=f"1..{MAX_MEMBER_LIMIT}",
    )
    reference_read = commands.add_parser("read-reference", help="Read one exact monitor message revision without receipts or context")
    reference_read.add_argument("--chat", required=True, help="Exact native marked peer ID from the monitor reference")
    reference_read.add_argument("--message-id", type=positive_message_id, required=True)
    reference_read.add_argument("--expected-revision", required=True, help="Exact semantic SHA-256 from the observed reference")
    reference_read.add_argument("--expected-conversation-key", help="Exact opaque native conversation key from monitor; new task/source routing requires it")
    reference_read.add_argument("--history-page", action="store_true", help="Read one passive page in this incoming reference's bound conversation")
    reference_read.add_argument("--history-before-id", type=positive_message_id, help="Exclusive native offset from the preceding history page")
    reference_reply = commands.add_parser("reply-reference", help="One host-admitted answer to an exact private owner original; text is private stdin JSON")
    reference_reply.add_argument("--chat", required=True)
    reference_reply.add_argument("--message-id", type=positive_message_id, required=True)
    reference_reply.add_argument("--expected-revision", required=True)
    reference_reply.add_argument("--expected-conversation-key", required=True)
    reference_reply.add_argument("--expected-owner-id", required=True)
    reference_reply.add_argument("--confirm", action="store_true")
    reference_reply.add_argument("--verify-message-id", type=positive_message_id,
                                 help="Read back one already attempted rich reply; never send again")
    reference_reply.set_defaults(message=None, message_file=None, file=None, schedule_at=None, silent=False, no_link_preview=True)
    reference_ack = commands.add_parser("ack-reference", help="Acknowledge only a fully committed native unread range, or reconcile without writing")
    reference_ack.add_argument("--chat", required=True)
    reference_ack.add_argument("--message-id", type=positive_message_id, required=True)
    reference_ack.add_argument("--expected-revision", required=True)
    reference_ack.add_argument("--expected-conversation-key", help="Original native conversation key; checked before any message read or ACK")
    reference_ack.add_argument("--covered-reference", action="append", default=[], help="Committed native MESSAGE_ID:REVISION, repeat for every unread row")
    ack_mode = reference_ack.add_mutually_exclusive_group(required=True)
    ack_mode.add_argument("--confirm", action="store_true")
    ack_mode.add_argument("--verify-only", action="store_true")
    read = commands.add_parser("read", help="Read recent messages in one exact chat")
    add_message_target_arguments(read)
    read.add_argument("--context", type=int, choices=range(0, 11), default=0, metavar="0..10")
    read.add_argument("--limit", type=int, choices=range(1, 201), default=20, metavar="1..200")
    thread = commands.add_parser("thread", help="Read a bounded page of a message thread or channel comments")
    add_message_target_arguments(thread)
    thread.add_argument("--limit", type=int, choices=range(1, 101), default=50, metavar="1..100")
    thread.add_argument("--before-id", type=positive_message_id)
    reply = commands.add_parser("reply", help="Reply to one exact message, preserving its thread")
    add_message_target_arguments(reply)
    reply_body = reply.add_mutually_exclusive_group()
    reply_body.add_argument("--message")
    reply_body.add_argument("--message-file")
    reply.add_argument("--file", type=upload_path)
    reply.add_argument("--as-photo", action="store_true", help="Send a local JPEG, PNG or still WebP as a Telegram photo")
    reply.add_argument("--schedule-at")
    reply.add_argument("--confirm", action="store_true")
    import_authoring_tools().delivery_parsers(reply)
    import_interaction_tools().sender_parser(reply, simple=True)
    import_conversation_tools().quote_parser(reply)
    transcribe = commands.add_parser("transcribe", help="Transcribe one voice/round video through Telegram")
    add_message_target_arguments(transcribe)
    transcribe.add_argument("--wait-seconds", type=int, choices=range(0, 31), default=20, metavar="0..30")
    scheduled = commands.add_parser(
        "scheduled",
        help="Read the bounded scheduled-message queue of one exact chat",
    )
    scheduled.add_argument("--chat", required=True)
    scheduled.add_argument(
        "--limit",
        type=int,
        choices=range(1, MAX_SCHEDULED_LIMIT + 1),
        default=DEFAULT_SCHEDULED_LIMIT,
        metavar=f"1..{MAX_SCHEDULED_LIMIT}",
    )
    for name in ("scheduled-edit", "scheduled-cancel", "scheduled-send-now"):
        mutation = commands.add_parser(name, help="Change one exact queue entry after a live approved preview")
        mutation.add_argument("--chat", required=True)
        mutation.add_argument("--message-id", required=True, type=positive_message_id)
        approval = mutation.add_mutually_exclusive_group(required=True)
        approval.add_argument("--dry-run", action="store_true")
        approval.add_argument("--confirm", action="store_true")
        mutation.add_argument("--approval-hash")
        if name == "scheduled-edit":
            body = mutation.add_mutually_exclusive_group()
            body.add_argument("--message")
            body.add_argument("--message-file")
            mutation.add_argument("--schedule-at")
    search = commands.add_parser(
        "search",
        help="Search messages in selected chats or across accessible cloud chats",
    )
    search_scope = search.add_mutually_exclusive_group(required=True)
    search_scope.add_argument("--chat", action="append", help=f"Repeat for up to {MAX_SEARCH_CHATS} exact chats")
    search_scope.add_argument("--folder", help="Exact custom folder name or ID returned by folders")
    search_scope.add_argument(
        "--global",
        dest="global_search",
        action="store_true",
        help="Search every accessible Telegram cloud chat; secret chats are excluded",
    )
    search.add_argument("--query", help="Text, optional when an explicit sender/date/media filter is present")
    search.add_argument("--from", dest="from_user", help="Exact author in --chat scope; Telegram global search has no sender filter")
    search.add_argument("--since", help="Inclusive ISO date/time in --timezone")
    search.add_argument("--until", help="Exclusive ISO date/time in --timezone")
    search.add_argument("--timezone", default=DEFAULT_EXPORT_TIMEZONE)
    search.add_argument("--media-type", choices=tuple(SEARCH_MEDIA_FILTERS), default="any")
    search.add_argument("--chat-type", choices=("user", "group", "channel"), help="Global/folder search: private chats, groups or channels")
    search.add_argument("--folder-id", type=int, help="Global search only: 0 for main, 1 for archive; custom folders use --folder")
    search.add_argument("--pages", type=int, choices=range(1, MAX_SEARCH_PAGES + 1),
                        default=DEFAULT_SEARCH_PAGES, metavar=f"1..{MAX_SEARCH_PAGES}",
                        help="Automatic search pages per selected chat or global scope")
    search.add_argument("--page-size", type=int, choices=range(1, 201),
                        default=DEFAULT_SEARCH_PAGE_SIZE, metavar="1..200", help="Matching results per search page; --limit caps the combined output")
    search.add_argument("--before-id", type=positive_message_id, help="Continue an exact-chat filtered search from nextBeforeId")
    search.add_argument("--limit", type=int, choices=range(1, 201), default=20, metavar="1..200")
    search.add_argument(
        "--cursor",
        help="Opaque nextCursor from the previous global or selected-chat search",
    )
    search.add_argument(
        "--context",
        type=int,
        choices=range(0, MAX_SEARCH_CONTEXT_RADIUS + 1),
        default=0,
        metavar=f"0..{MAX_SEARCH_CONTEXT_RADIUS}",
        help=(
            "Merge overlapping chronological windows of this radius around hits; "
            f"a non-zero value requires --limit 1..{MAX_SEARCH_CONTEXT_RESULTS}"
        ),
    )
    commands.add_parser("folders", help="List custom folder IDs and names without exposing peer lists")
    export = commands.add_parser(
        "export",
        aliases=["daily-export"],
        help="Export a bounded half-open period from exact chats or dialogs",
    )
    add_export_arguments(export)
    download = commands.add_parser("download", help="Download media from one selected message")
    download.add_argument("--chat", required=True)
    download.add_argument("--message-id", required=True, type=int)
    download.add_argument("--output", required=True)
    send = commands.add_parser("send", help="Send one message authorized in the current conversation")
    send.add_argument("--chat", required=True)
    send.add_argument("--message")
    send.add_argument("--message-file")
    send.add_argument("--file", type=upload_path)
    send.add_argument("--as-photo", action="store_true", help="Send a local JPEG, PNG or still WebP as a Telegram photo")
    send.add_argument(
        "--schedule-at",
        help="Future RFC 3339 timestamp with seconds and an explicit UTC offset or Z",
    )
    send.add_argument("--confirm", action="store_true")
    send.add_argument("--delivery-id", type=text_delivery_id, help="Reuse the durable receipt of one immediate text send")
    send.add_argument("--conversation-reference", action="store_true", help="Return an opaque account-bound routing hint; no task/read authority")
    import_authoring_tools().delivery_parsers(send)
    import_interaction_tools().sender_parser(send, simple=True)
    edit = commands.add_parser(
        "edit",
        help="Edit one own outgoing message after a live dry-run preview",
    )
    edit.add_argument("--chat", required=True)
    edit.add_argument("--message-id", required=True, type=positive_message_id)
    edit_body = edit.add_mutually_exclusive_group(required=True)
    edit_body.add_argument("--message")
    edit_body.add_argument("--message-file")
    edit_approval = edit.add_mutually_exclusive_group(required=True)
    edit_approval.add_argument("--dry-run", action="store_true")
    edit_approval.add_argument("--confirm", action="store_true")
    edit.add_argument("--approval-hash")
    return parser


def import_existing_account() -> dict[str, Any]:
    # LEGACY: skill-personal-accounts-v1. Do not open SQLite or credentials.
    identity = identity_from_args(argparse.Namespace(company_id=None, member_id=None, connection_id=None), legacy_import=True)
    if identity.account:
        raise TelegramRuntimeError("Account import requires an unselected host context.")
    # No old company connection means no exact legacy namespace to inspect.
    # Return before filesystem access; never scan another company, fabricate a
    # locator or require a new login to list/bind an existing personal account.
    # Supplied invalid identity and real storage failures remain hard errors.
    if identity.connection_id is None:
        return {"schemaVersion": 1, "accounts": []}
    root = connection_root(identity)
    try:
        metadata = root.lstat()
    except FileNotFoundError:
        return {"schemaVersion": 1, "accounts": []}
    if root.is_symlink() or not root.is_dir():
        raise TelegramRuntimeError("Unsafe existing account directory.")
    if (root / "removed.json").exists():
        return {"schemaVersion": 1, "accounts": []}
    reference = {"company_id": identity.company_id, "member_id": identity.member_id, "connection_id": identity.connection_id}
    return {"schemaVersion": 1, "accounts": [{"sourceKey": identity.connection_id, "scope": "company",
        "name": "Основной аккаунт", "comment": "", "providerRef": json.dumps(reference)}]}


def remove_local_account(identity: Identity) -> dict[str, Any]:
    """Erase this provider's local login without SDK, bootstrap or network.

    Preflight the bounded tree before unlinking anything. Keep the native lock
    and a value-free tombstone: stale selected processes and legacy discovery
    must not resurrect this storage slot. Partial I/O failure retains that
    fence and the host catalogue so the exact local cleanup can be recovered.
    """
    if not identity.account:
        raise TelegramRuntimeError("Removal requires the host-selected local account.")
    root = connection_root(identity)

    def validate_location(path):
        # Windows junctions/mount points need not report is_symlink(). Check
        # every existing ancestor BEFORE the lock can create files there, and
        # again before traversal/unlink. Inspect from the filesystem root so a
        # replaced ancestor is refused before probing anything behind it.
        if os.name == "nt" and path.drive.startswith("\\\\"):
            raise TelegramRuntimeError("Removal requires local account storage.")
        for parent in reversed((path, *path.parents)):
            try:
                metadata = parent.lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(metadata.st_mode) or getattr(metadata, "st_file_attributes", 0) & 0x400:
                raise TelegramRuntimeError("Symbolic links and reparse points prevent local account removal.")

    validate_location(root)
    validate_location(root / "locks" / "session.lock")
    validate_location(root / "removed.json")
    with session_lock(identity, allow_removed=True):
        entries = []

        def inspect(directory):
            validate_location(directory)
            ensure_private_directory(directory)
            for child in directory.iterdir():
                if directory == root and child.name in {"locks", "removed.json"}:
                    continue
                validate_location(child)
                metadata = child.lstat()
                if not (stat.S_ISREG(metadata.st_mode) or stat.S_ISDIR(metadata.st_mode)):
                    raise TelegramRuntimeError("Unsafe entry prevents local account removal.")
                if len(entries) >= 256:
                    raise TelegramRuntimeError("Local account removal exceeds its file bound.")
                entries.append(child)
                if child.is_dir():
                    inspect(child)
                else:
                    ensure_private_file(child)

        inspect(root)
        write_private_json(root / "removed.json", {"schemaVersion": 1, "removed": True})
        for child in reversed(entries):
            # Recheck before deleting; recursive rm and symlink traversal could
            # erase another account if an entry changed after preflight.
            validate_location(child)
            parent = child.parent
            while True:
                ensure_private_directory(parent)
                if parent == root:
                    break
                parent = parent.parent
            if child.is_dir() and not child.is_symlink():
                ensure_private_directory(child)
                child.rmdir()
            else:
                ensure_private_file(child)
                child.unlink()
        return {"schemaVersion": 1, "removed": True, "accountId": identity.account["id"]}


def main() -> int:
    # The signed host decodes captured stdout/stderr as UTF-8. Windows Python
    # can instead select the ANSI code page for pipes, even when its console
    # supports Unicode. With ensure_ascii=False, an emoji in a successfully
    # read chat then raises UnicodeEncodeError at the final print; stderr can
    # also produce undecodable bytes or invalid JSON backslash escapes. Bind
    # both output streams before argparse, reexec and terminal prompts, keeping
    # the compact export's existing UTF-8 byte accounting and all text intact.
    # Reconfigure real text streams in place to retain their buffering/newline
    # behavior. Embedders/tests may use StringIO with no byte encoding; leave
    # those streams alone, and never change stdin or the user's system locale.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8")
    if sys.argv[1:] == ["guides"]:
        # Resolve only the signed sibling module, including Python -I mode.
        spec = importlib.util.spec_from_file_location("instruction_guides", Path(__file__).resolve().with_name("instruction_guides.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        print(json.dumps(module.get_instruction_guides(), ensure_ascii=True))
        return 0
    if sys.argv[1:] == ["__trelio_accounts_import"]:
        print(json.dumps(import_existing_account(), ensure_ascii=False))
        return 0
    parser = build_parser()
    args = parser.parse_args()
    try:
        if args.command == "read-reference":
            validate_reference_read(args)
        if args.command == "__trelio_account_remove":
            result = remove_local_account(identity_from_args(args))
            print(json.dumps(result))
            return 0
        if args.command != "bootstrap" and os.environ.get("TRELIO_SKILL_ACCOUNT_JSON"):
            identity = identity_from_args(args)
            if (connection_root(identity) / "removed.json").exists():
                raise TelegramRuntimeError("This saved Telegram connection was removed. Create a new local account.",
                                           code="TELEGRAM_ACCOUNT_REMOVED")
        if args.command == "monitor":
            validate_monitor_input(args)
        if args.command == "reply-reference":
            validate_owner_reply_input(args)
        if args.command == "ack-reference":
            validate_reference_ack(args)
        reexec_in_runtime_if_needed(args.command)
        if args.command == "bootstrap":
            result = command_bootstrap(args)
        elif args.command == "doctor":
            result = command_doctor(args)
        elif args.command == "policy":
            result = command_policy(args)
        else:
            result = run_async_command(args)
    except Exception as error:
        # Build the safe failure BEFORE finishing the local page: the human
        # should see the checked reason here, without having to inspect Codex.
        if args.command == "monitor":
            # Identity/session preflight happens before the async reader. Its
            # uncoded legacy failures need the same closed monitor envelope;
            # this boundary never starts a new client or repeats an operation.
            error = monitor_failure(error, stage="session_preflight")
            # The async reader already classified a known SDK cause using its
            # actual stage. Reclassification here would replace that stage
            # with provider_command and erase the useful execution location.
            error_payload = error.public_payload()
        elif args.command == "read-reference" and isinstance(error, ReferenceReadUnavailable):
            # The exact reader already classified the native stage. A second
            # generic pass would erase it with `provider_command`.
            error_payload = error.public_payload()
        else:
            send_stage = error.details.get("sendStage") if isinstance(error, TelegramRuntimeError) and error.details else None
            error_payload = import_inbox_tools().safe_error(
                error, sys.modules[__name__], stage=send_stage or "provider_command",
            ).public_payload()
        if BROWSER_PROMPT_SESSION is not None:
            BROWSER_PROMPT_SESSION.finish(
                title="Вход не завершён",
                message=error_payload["error"] if args.command == "login" else
                    "Вернитесь в Codex, проверьте сообщение об ошибке и запустите вход заново.",
            )
            # Keep the checked failure available until the page's next poll;
            # a fixed sleep shorter than the polling interval could hide it.
            BROWSER_PROMPT_SESSION.finished_seen.wait(timeout=2)
        # Never print arbitrary SDK/network/filesystem exception strings: they
        # can contain private paths, request bodies or connection credentials.
        # Existing recovery/outcome codes retain precedence over causal hints.
        print(json.dumps(error_payload, ensure_ascii=False), file=sys.stderr)
        return 2
    finally:
        shutdown_browser_prompt_session()
    output = {"ok": True, **result}
    if args.command in {"export", "daily-export"} or getattr(args, "history_page", False):
        # Period exports are potentially large machine-readable artifacts. A
        # compact encoding makes --max-output-bytes deterministic and avoids
        # spending most of that budget on indentation.
        print(json.dumps(output, ensure_ascii=False, separators=(",", ":")))
    else:
        print(json.dumps(output, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
