"""Channel setup regressions with actual Telethon TL requests and a persistent fake server."""
import copy
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import test_message_workflows as base

try:
    from telethon import errors, functions, types, utils
except ImportError:
    types = None

M = base.M
OPERATION = "26ca8aa2-ee0f-40c3-85e0-3fcf051bcd8a"
CHANNEL = 777
PREFIX = ("--operation-id", OPERATION)
NOW = datetime(2026, 12, 10, tzinfo=timezone.utc)
TEST_LINK = "https://t.me/+SyntheticLinkOnly"


@unittest.skipIf(types is None, "Telethon is required for native channel setup requests")
class ChannelSetupTests(unittest.TestCase):
    def setUp(self):
        base.MessageWorkflowsTests.setUp(self)
        self.enterContext(mock.patch.object(M, "identity_from_args", return_value=self.identity))
        self.enterContext(mock.patch.object(M.import_community_tools(), "api",
                                            return_value=(functions, types, utils, None)))
        self.server_channel = None
        self.about = None
        self.calls = []
        self.failure = None
        self.invite = None
        self.client.account = types.User(id=1, first_name="Synthetic")
        self.connect_new_client(self.client)

    def connect_new_client(self, client=None):
        # The next invocation can have a new client and no cached chat object.
        # Only the protected receipt and synthetic provider state carry over.
        if client is None:
            client = base.Client(None)
            client.account = types.User(id=1, first_name="Synthetic")
            self.enterContext(mock.patch.object(M, "build_client", return_value=client))
        client.dispatch = self.dispatch
        client.session = SimpleNamespace(save=mock.Mock())
        client.upload_file = mock.AsyncMock(return_value=types.InputFile(id=400, parts=1, name="photo.png", md5_checksum="0"*32))
        self.client = client

    def dispatch(self, request):
        name = type(request).__name__
        self.calls.append(name)
        if isinstance(request, functions.channels.CreateChannelRequest):
            assert request.broadcast and not request.megagroup
            assert self.server_channel is None, "a second native creation is a test failure"
            self.server_channel = types.Channel(id=CHANNEL, title=request.title, creator=True, broadcast=True,
                                                photo=types.ChatPhotoEmpty(), date=NOW, access_hash=100)
            self.about = request.about
            if self.failure == "create":
                raise TimeoutError("SYNTHETIC_FAILED_RESPONSE")
            event = types.MessageService(id=1, peer_id=types.PeerChannel(CHANNEL), date=NOW,
                                         action=types.MessageActionChannelCreate(request.title))
            return types.Updates(updates=[types.UpdateNewChannelMessage(event, 1, 1)],
                                 users=[], chats=[copy.copy(self.server_channel)], date=NOW, seq=1)
        if hasattr(request, "channel"):
            channel_id = getattr(request.channel, "channel_id", None) or request.channel.id
            assert channel_id == CHANNEL
        if isinstance(request, functions.channels.GetFullChannelRequest):
            if self.failure == "readback":
                raise TimeoutError("SYNTHETIC_FAILED_RESPONSE")
            return SimpleNamespace(full_chat=base.tl_type("ChannelFull")(id=CHANNEL, about=self.about, participants_count=1),
                                   chats=[copy.copy(self.server_channel)])
        if isinstance(request, functions.channels.UpdateUsernameRequest):
            if request.username == "occupied_name":
                raise errors.UsernameOccupiedError(request)
            self.server_channel.username = request.username
            if self.failure == "username":
                raise TimeoutError("SYNTHETIC_FAILED_RESPONSE")
            return True
        if isinstance(request, functions.channels.EditPhotoRequest):
            self.server_channel.photo = types.ChatPhoto(photo_id=101, dc_id=2)
            return types.Updates(updates=[], users=[], chats=[copy.copy(self.server_channel)], date=NOW, seq=2)
        if isinstance(request, functions.messages.ExportChatInviteRequest):
            assert self.invite is None, "a second invitation link is a test failure"
            self.invite = types.ChatInviteExported(link=TEST_LINK, admin_id=1, date=NOW, title=request.title)
            if self.failure == "invite":
                raise TimeoutError("SYNTHETIC_FAILED_RESPONSE")
            return self.invite
        if isinstance(request, functions.messages.GetExportedChatInvitesRequest):
            return SimpleNamespace(invites=[self.invite] if self.invite else [])
        raise AssertionError(name)

    def preview(self, *settings):
        return self.invoke("channel-create", *PREFIX, "--title", "Test Fixture", *settings, "--dry-run")

    def confirm(self, preview, *settings):
        return self.invoke("channel-create", *PREFIX, "--title", "Test Fixture", *settings,
                           "--confirm", "--approval-hash", preview["approvalHash"])

    def invoke(self, *argv):
        return M.run_async_command(M.build_parser().parse_args(argv))

    def status(self):
        return self.invoke("channel-create-status", *PREFIX)

    def assert_one_create(self):
        self.assertEqual(self.calls.count("CreateChannelRequest"), 1)

    def test_private_with_avatar_and_invite_checks_same_channel_and_never_redispatches(self):
        avatar = Path(self.temp) / "photo.png"
        avatar.write_bytes(b"\x89PNG\r\n\x1a\nsynthetic")
        args = ("--about", "Test description", "--avatar", str(avatar), "--invite-link")
        preview = self.preview(*args)
        self.assertEqual(self.calls, [])
        self.assertEqual(preview["preview"]["visibility"], "private")
        result = self.confirm(preview, *args)
        self.assertTrue(result["setupComplete"])
        self.assertTrue(result["hasAvatar"])
        self.assertEqual(result["participantCount"], 1)
        self.assertEqual(result["about"], "Test description")
        self.assertEqual(result["usernames"], [])
        self.assertEqual(result["inviteLink"], TEST_LINK)
        self.assertEqual(result["channelId"], utils.get_peer_id(types.PeerChannel(CHANNEL)))
        self.connect_new_client()
        self.assertEqual(self.status()["inviteLink"], TEST_LINK)
        self.assertTrue(self.preview(*args)["setupComplete"])
        self.assert_one_create()
        self.assertEqual(self.calls.count("ExportChatInviteRequest"), 1)
        self.assertEqual(self.calls.count("EditPhotoRequest"), 1)
        receipt = (Path(self.temp) / "config" / ("channel-setup-" + OPERATION + ".json")).read_text()
        self.assertNotIn(TEST_LINK, receipt)
        self.assertNotIn("Test description", receipt)

    def test_public_channel_returns_verified_public_url_and_does_not_export_invites(self):
        args = ("--visibility", "public", "--username", "@public_fixture")
        result = self.confirm(self.preview(*args), *args)
        self.assertTrue(result["setupComplete"])
        self.assertEqual(result["visibility"], "public")
        self.assertEqual(result["publicUrl"], "https://t.me/public_fixture")
        self.assertEqual(self.calls, ["CreateChannelRequest", "GetFullChannelRequest",
                                     "UpdateUsernameRequest", "GetFullChannelRequest"])

    def test_rejected_public_name_resumes_same_channel_with_new_reviewed_name(self):
        bad = ("--visibility", "public", "--username", "occupied_name")
        result = self.confirm(self.preview(*bad), *bad)
        self.assertFalse(result["setupComplete"])
        self.assertEqual(result["usernameRejected"], "UsernameOccupiedError")
        self.assertEqual(result["visibility"], "private")
        self.connect_new_client()
        self.assertEqual(self.status()["channelId"], result["channelId"])
        self.assertEqual(self.status()["usernameRejected"], "UsernameOccupiedError")
        good = ("--visibility", "public", "--username", "next_fixture")
        resumed = self.confirm(self.preview(*good), *good)
        self.assertEqual(resumed["channelId"], result["channelId"])
        self.assertEqual(resumed["usernames"], ["next_fixture"])
        self.assert_one_create()

    def test_after_create_readback_failure_continues_with_original_native_id(self):
        args = ("--visibility", "public", "--username", "next_fixture")
        self.failure = "readback"
        with self.assertRaises(M.TelegramRuntimeError) as failed:
            self.confirm(self.preview(*args), *args)
        self.assertEqual(failed.exception.details["createdChatId"], utils.get_peer_id(types.PeerChannel(CHANNEL)))
        self.failure = None
        self.connect_new_client()
        resumed = self.confirm(self.preview(*args), *args)
        self.assertTrue(resumed["setupComplete"])
        self.assertEqual(resumed["channelId"], failed.exception.details["createdChatId"])
        self.assert_one_create()

    def test_lost_create_response_fences_same_operation_across_restart(self):
        self.failure = "create"
        preview = self.preview()
        with self.assertRaises(M.TelegramRuntimeError) as failed:
            self.confirm(preview)
        self.assertEqual(failed.exception.code, "TELEGRAM_ACTION_OUTCOME_UNKNOWN")
        self.assertNotIn("createdChatId", failed.exception.details)
        self.connect_new_client()
        with self.assertRaises(M.TelegramRuntimeError):
            self.status()
        with self.assertRaises(M.TelegramRuntimeError):
            self.preview()
        with self.assertRaises(M.TelegramRuntimeError):
            self.confirm(preview)
        self.assert_one_create()

    def test_lost_username_response_is_reconciled_without_redispatch(self):
        args = ("--visibility", "public", "--username", "public_fixture")
        self.failure = "username"
        with self.assertRaises(M.TelegramRuntimeError):
            self.confirm(self.preview(*args), *args)
        self.connect_new_client()
        self.assertEqual(self.status()["visibility"], "public")
        self.assertTrue(self.confirm(self.preview(*args), *args)["setupComplete"])
        self.assertEqual(self.calls.count("UpdateUsernameRequest"), 1)
        self.assert_one_create()

    def test_lost_invite_reply_is_reconciled_without_exporting_another_link(self):
        self.failure = "invite"
        args = ("--invite-link",)
        with self.assertRaises(M.TelegramRuntimeError):
            self.confirm(self.preview(*args), *args)
        self.connect_new_client()
        self.assertEqual(self.status()["inviteLink"], TEST_LINK)
        self.assertEqual(self.confirm(self.preview(*args), *args)["inviteLink"], TEST_LINK)
        self.assertEqual(self.calls.count("ExportChatInviteRequest"), 1)
        self.assert_one_create()

    def test_approval_scope_blocks_changed_arguments_and_read_only_policy(self):
        preview = self.preview()
        with self.assertRaises(M.TelegramRuntimeError):
            self.confirm(preview, "--about", "unauthorized change")
        with mock.patch.object(M, "load_policy", return_value={"sendMode": "read-only"}):
            with self.assertRaises(M.TelegramRuntimeError):
                self.confirm(preview)
        self.assertEqual(self.calls, [])
