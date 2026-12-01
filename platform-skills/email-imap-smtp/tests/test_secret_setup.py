"""One-use Agent Secret setup stays inside the native-owned OS-vault path."""

import contextlib
import io
import json
import os
from pathlib import Path
import unittest
import uuid
from unittest import mock

import test_browser_configure as browser

MODULE = browser.MODULE
LOAD_PASSWORD = MODULE.load_password
PASSWORD = " synthetic checkout password "
SETUP = ["configure", "--account", "work", "--smtp-only", "--from-agent-secret",
         "--email", "sender@example.com", "--display-name", "Synthetic support",
         "--smtp-host", "smtp.example.com", "--smtp-port", "587", "--smtp-security", "starttls"]


class SecretSetupTests(unittest.TestCase):
    setUp = browser.BrowserConfigureTests.setUp

    def checkout(self, value=PASSWORD.encode()):
        directory = MODULE.CONFIG_DIR / "checkout"
        # Each delivery is a new bridge-owned file; Windows CreateNew must not
        # be weakened merely to reuse a fixture path across malformed inputs.
        location = directory / f"value-{uuid.uuid4().hex}"
        if MODULE.sys.platform == "win32":
            # Python mkdir inherits the Windows DACL. Let the native writer
            # create the directory with its owner-only descriptor from the start;
            # private-directory deliberately refuses to repair an existing one.
            helper = MODULE.native_runtime()
            native = helper.native_helper(MODULE.CONFIG_DIR)
            helper.run_private(native, ["private-directory", str(directory)])
            helper.run_private(native, ["write-private", str(location)], value=value)
        else:
            directory.mkdir(mode=0o700, exist_ok=True)
            location.write_bytes(value)
            location.chmod(0o600)
        return location

    def run_setup(self, location, argv=SETUP):
        args = MODULE.build_parser().parse_args(argv)
        with mock.patch.object(MODULE, "SETUP_SECRET_FILE", str(location)), \
             mock.patch.object(MODULE, "require_credential_lease") as permit:
            result = args.handler(args)
        permit.assert_called()
        return result

    def test_configures_vault_without_browser_and_preserves_exact_password(self):
        location = self.checkout()
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            result = self.run_setup(location)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(result["passwordInput"], "agent_secret_file")
        self.assertEqual(result["connectionMode"], "smtp_only")
        self.assertEqual(self.store.call_args.args[1], PASSWORD)
        account = MODULE.load_account("work")
        self.assertEqual((account.email_address, account.smtp_host, account.smtp_port),
                         ("sender@example.com", "smtp.example.com", 587))
        self.assertEqual(account.imap_host, "")
        self.assertNotIn(PASSWORD, MODULE.CONFIG_PATH.read_text(encoding="utf-8"))
        # The bridge owns cleanup of its file; the provider must not delete or
        # move an input it does not own, including after successful persistence.
        self.assertTrue(location.is_file())

    def test_permit_precedes_file_access_and_missing_checkout_is_closed(self):
        with mock.patch.object(MODULE, "SETUP_SECRET_FILE", None), \
             mock.patch.object(MODULE, "require_credential_lease", side_effect=MODULE.MailboxError("expired")), \
             mock.patch.object(Path, "open", side_effect=AssertionError("Unexpected file read")):
            with self.assertRaisesRegex(MODULE.MailboxError, "^expired$"):
                MODULE.read_setup_secret_file()
        with mock.patch.object(MODULE, "SETUP_SECRET_FILE", None), mock.patch.object(MODULE, "require_credential_lease"):
            with self.assertRaisesRegex(MODULE.MailboxError, "agent_secret_setup_file_required"):
                MODULE.read_setup_secret_file()
        self.store.assert_not_called()

    def test_bad_metadata_is_rejected_before_secret_read(self):
        location = self.checkout()
        for suffix in (["--email", "bad-address"], ["--smtp-host", "https://bad.invalid/path"], ["--smtp-port", "0"]):
            with self.subTest(suffix=suffix), mock.patch.object(MODULE, "read_setup_secret_file", side_effect=AssertionError("Unexpected secret read")):
                with self.assertRaises(MODULE.MailboxError):
                    self.run_setup(location, [*SETUP, *suffix])
        with self.assertRaisesRegex(MODULE.MailboxError, "requires_smtp_only"):
            self.run_setup(location, [item for item in SETUP if item != "--smtp-only"])
        self.store.assert_not_called()

    def test_bad_files_never_echo_value_or_path_and_never_save(self):
        for raw in (b"", b"\xffprivate", b"private" * 2048, b"private\x00"):
            with self.subTest(size=len(raw)):
                location = self.checkout(raw)
                with self.assertRaises(MODULE.MailboxError) as error:
                    self.run_setup(location)
                self.assertNotIn(str(location), str(error.exception))
                self.assertNotIn("private", str(error.exception))
        self.store.assert_not_called()

    @unittest.skipUnless(os.name == "posix", "POSIX owner/mode and symlink fixture")
    def test_broad_permissions_and_symlinks_fail_closed(self):
        location = self.checkout()
        location.chmod(0o644)
        with self.assertRaisesRegex(MODULE.MailboxError, "file_invalid"):
            self.run_setup(location)
        location.chmod(0o600)
        alias = location.with_name("alias")
        alias.symlink_to(location)
        with self.assertRaisesRegex(MODULE.MailboxError, "file_invalid"):
            self.run_setup(alias)
        self.store.assert_not_called()

    def test_public_cli_passes_only_reference_to_native_owner(self):
        native = MODULE.native_runtime()
        location = self.checkout()
        with mock.patch.dict(MODULE.os.environ, {"TRELIO_SECRET_FILE": str(location)}), \
             mock.patch.object(MODULE.sys, "argv", ["email", *SETUP]), \
             mock.patch.object(native, "supervise", return_value=0) as supervise:
            self.assertEqual(MODULE.main(), 0)
        self.assertEqual(supervise.call_args.kwargs["setup_secret_file"], str(location))
        self.assertNotIn(PASSWORD, repr(supervise.call_args))
        self.store.assert_not_called()

    def test_portable_account_checks_both_protocols_and_takes_current_password(self):
        account_id = str(uuid.uuid4())
        args = MODULE.build_parser().parse_args(["doctor", "--account", account_id])
        binding = {"id": account_id, "providerRef": None, "companyBinding": "a" * 64}
        imap = mock.MagicMock()
        imap.__enter__.return_value.noop.return_value = ("OK", [])
        with mock.patch.dict(MODULE.os.environ, {"TRELIO_SKILL_ACCOUNT_JSON": json.dumps(binding)}), \
             mock.patch.object(MODULE, "require_credential_lease"), \
             mock.patch.object(MODULE, "load_raw_config", side_effect=AssertionError("Read of device account")), \
             mock.patch.object(MODULE, "imap_connection", return_value=imap) as check_imap, \
             mock.patch.object(MODULE, "probe_smtp", return_value=True) as check_smtp:
            for value in ("synthetic-password-one", "synthetic-password-two"):
                location = self.checkout(json.dumps({"username": "work@ya.ru", "password": value}).encode())
                account, _, _ = delivery = MODULE.open_secret_account(args, str(location))
                with mock.patch.object(MODULE, "SECRET_ACCOUNT", delivery):
                    self.assertEqual(LOAD_PASSWORD(account), value)
                    result = args.handler(args)
                self.assertTrue(result["imap"])
                self.assertTrue(result["smtp"])
                self.assertEqual(check_imap.call_args.args[0].imap_host, "imap.yandex.ru")
                self.assertEqual(check_smtp.call_args.args[0].smtp_host, "smtp.yandex.ru")
        self.store.assert_not_called()

    def test_portable_account_refuses_unrecognized_destination_and_local_setup(self):
        account_id = str(uuid.uuid4())
        binding = {"id": account_id, "providerRef": None, "companyBinding": "a" * 64}
        with mock.patch.dict(MODULE.os.environ, {"TRELIO_SKILL_ACCOUNT_JSON": json.dumps(binding)}), \
             mock.patch.object(MODULE, "require_credential_lease"):
            for fields in ({"username": "work@example.com", "password": "unprintable-synthetic"},
                           {"username": "work@ya.ru", "password": "unprintable-synthetic", "smtp_host": "https://example.com"}):
                args = MODULE.build_parser().parse_args(["doctor", "--account", account_id])
                with self.assertRaisesRegex(MODULE.MailboxError, "^secret_account_configuration_invalid$"):
                    MODULE.open_secret_account(args, str(self.checkout(json.dumps(fields).encode())))
            args = MODULE.build_parser().parse_args(["configure", "--account", account_id])
            with mock.patch.object(MODULE, "read_private_secret_file", side_effect=AssertionError("Read before approval")):
                with self.assertRaisesRegex(MODULE.MailboxError, "^secret_account_command_unavailable$"):
                    MODULE.open_secret_account(args, "ignored")
        self.store.assert_not_called()

    def test_portable_account_uses_custom_endpoints_from_credential_version(self):
        account_id = str(uuid.uuid4())
        binding = {"id": account_id, "providerRef": None, "companyBinding": "a" * 64}
        fields = {"username": "login", "password": "synthetic", "email": "work@example.com",
                  "imap_host": "imap.example.com", "imap_port": "1993",
                  "smtp_host": "smtp.example.net", "smtp_port": "587", "smtp_security": "starttls"}
        args = MODULE.build_parser().parse_args(["doctor", "--account", account_id])
        with mock.patch.dict(MODULE.os.environ, {"TRELIO_SKILL_ACCOUNT_JSON": json.dumps(binding)}), \
             mock.patch.object(MODULE, "require_credential_lease"):
            account, _, _ = MODULE.open_secret_account(args, str(self.checkout(json.dumps(fields).encode())))
        self.assertEqual((account.email_address, account.username), ("work@example.com", "login"))
        self.assertEqual((account.imap_host, account.imap_port), ("imap.example.com", 1993))
        self.assertEqual((account.smtp_host, account.smtp_port, account.smtp_security), ("smtp.example.net", 587, "starttls"))
        self.store.assert_not_called()


    def test_portable_smtp_only_keeps_sending_policy_and_signature_in_card(self):
        account_id = str(uuid.uuid4())
        binding = {"id": account_id, "providerRef": None, "companyBinding": "a" * 64}
        fields = {"username": "work@example.com", "password": "synthetic",
                  "connection_mode": "smtp_only", "smtp_host": "smtp.example.net",
                  "send_mode": "read-only", "signature": "Synthetic signatures"}
        parser = MODULE.build_parser()
        parse = lambda *argv: parser.parse_args([*argv, "--account", account_id])
        doctor = parse("doctor")
        with mock.patch.dict(MODULE.os.environ, {"TRELIO_SKILL_ACCOUNT_JSON": json.dumps(binding)}), \
             mock.patch.object(MODULE, "require_credential_lease"), \
             mock.patch.object(MODULE, "imap_connection", side_effect=AssertionError("IMAP is disabled")), \
             mock.patch.object(MODULE, "probe_smtp", return_value=True), \
             mock.patch.object(MODULE, "write_email_policy") as write_policy:
            delivery = MODULE.open_secret_account(doctor, str(self.checkout(json.dumps(fields).encode())))
            with mock.patch.object(MODULE, "SECRET_ACCOUNT", delivery):
                self.assertEqual(MODULE.command_doctor(doctor)["imapStatus"], "disabled")
                self.assertEqual(MODULE.command_policy(parse("policy", "show"))["policy"]["sendMode"], "read-only")
                signature = MODULE.command_signature(parse("signature", "show"))
                self.assertEqual(signature["signatureSha256"], MODULE.signature_sha256(fields["signature"]))
                send = parse("send", "--to", "recipient@example.com", "--subject", "synthetic", "--confirm")
                with self.assertRaisesRegex(MODULE.MailboxError, "read-only"):
                    MODULE.command_send(send)
            for args in (parse("policy", "set", "--send-mode", "confirm"),
                         parse("signature", "set", "--text", "overwrite")):
                with self.assertRaisesRegex(MODULE.MailboxError, "secret_account_command_unavailable"):
                    MODULE.open_secret_account(args, "ignored")
        write_policy.assert_not_called()
        self.store.assert_not_called()


if __name__ == "__main__":
    unittest.main()
