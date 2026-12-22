"""Run the signed entrypoint's send path through Telethon with a synthetic wire."""

import asyncio
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace as NS
from unittest import mock

from telethon import TelegramClient, errors, functions, types


SCRIPT = pathlib.Path(__file__).parents[1] / "scripts" / "trelio-telegram.py"
SPEC = importlib.util.spec_from_file_location("telegram_file_upload_test", SCRIPT)
M = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = M
SPEC.loader.exec_module(M)


class FileUploadTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = pathlib.Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.path = self.root / "synthetic.mov"
        self.path.write_bytes(b"PRIVATE_BYTES")
        self.peer = types.InputPeerUser(91, 7)
        self.message = NS(id=315, out=True, message="caption", silent=True, peer_id=types.PeerUser(91))
        self.requests = []
        self.publications = []
        self.in_flight = self.peak = 0
        self.inject_failure = lambda request: None
        self.enterContext(mock.patch.object(M, "require_app_credentials", return_value=(1, "synthetic", False)))
        self.enterContext(mock.patch.object(M, "session_path", return_value=self.root / "test"))
        self.enterContext(mock.patch.object(M, "load_policy", return_value={"sendMode": "confirm"}))
        self.enterContext(mock.patch.object(M, "ensure_authorized", new=mock.AsyncMock()))
        self.enterContext(mock.patch.object(M, "resolve_entity", return_value=self.peer))
        self.enterContext(mock.patch.object(M, "resolve_message_target", return_value=(self.peer, NS(id=87))))
        # Keep the SDK's real send_message, media conversion, uploader and final
        # RPC construction. Only replace the network and native update decoding.
        self.enterContext(mock.patch.object(TelegramClient, "_call", side_effect=self.wire))
        self.enterContext(mock.patch.object(TelegramClient, "_get_response_message", return_value=self.message))
        self.read = self.enterContext(mock.patch.object(TelegramClient, "get_messages", return_value=self.message))
        self.pause = self.enterContext(mock.patch.object(M.asyncio, "sleep", new=mock.AsyncMock()))

    async def wire(self, sender, request, **kwargs):
        if isinstance(request, functions.messages.SendMediaRequest):
            self.publications.append(request)
            self.inject_failure(request)
            return True
        self.assertIsInstance(request, (functions.upload.SaveFilePartRequest, functions.upload.SaveBigFilePartRequest))
        self.requests.append(request)
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        try:
            # Let other requests start without a real network delay or timer.
            await self.yield_wire()
            self.inject_failure(request)
            return True
        finally:
            self.in_flight -= 1

    async def yield_wire(self):
        event = asyncio.Event()
        asyncio.get_running_loop().call_soon(event.set)
        await event.wait()

    async def send(self, *options, command="send"):
        args = M.build_parser().parse_args([command, "--chat", "91", "--message", "caption",
                                            "--file", str(self.path), "--confirm", *options])
        handler = M.command_send_async if command == "send" else M.command_reply_async
        return await handler(args, M.Identity("test", "test", "test"))

    def make_video(self):
        # Unequal blocks and a short tail reveal off-by-one reads and a retry
        # that accidentally consumed new bytes from the shared file descriptor.
        self.path.write_bytes(b"".join(bytes([i]) * 524288 for i in range(21)) + b"tail")

    async def test_transient_big_part_reuses_same_bytes_then_sends_and_verifies_once(self):
        self.make_video()
        def fail_once(request):
            if getattr(request, "file_part", None) == 2 and sum(r.file_part == 2 for r in self.requests) == 1:
                raise errors.RpcCallFailError(request)
        self.inject_failure = fail_once
        result = await self.send("--silent")
        self.assertEqual(result["messageId"], 315)
        self.read.assert_awaited_once_with(self.peer, ids=315)
        self.assertEqual(len(self.publications), 1)
        media = self.publications[0]
        self.assertTrue(media.silent)
        self.assertEqual(media.message, "caption")
        handle = media.media.file
        self.assertIsInstance(handle, types.InputFileBig)
        self.assertEqual((handle.parts, handle.name), (22, self.path.name))
        self.assertTrue(1 < self.peak <= 4)
        self.assertEqual(self.in_flight, 0)
        self.assertEqual(len(self.requests), 23)
        repeated = [r for r in self.requests if r.file_part == 2]
        self.assertIs(repeated[0], repeated[1])
        self.assertTrue(all((r.file_id, r.file_total_parts) == (handle.id, 22) for r in self.requests))
        parts = {r.file_part: r.bytes for r in self.requests}
        self.assertEqual(b"".join(parts[i] for i in range(handle.parts)), self.path.read_bytes())

    async def test_exhausted_part_never_reaches_send_or_leaves_workers(self):
        self.make_video()
        def fail_part(request):
            if getattr(request, "file_part", None) == 0:
                raise errors.RpcCallFailError(request)
        self.inject_failure = fail_part
        with self.assertRaises(M.TelegramRuntimeError) as raised:
            await self.send()
        self.assertEqual(len([r for r in self.requests if r.file_part == 0]), 4)
        self.assertEqual(self.pause.await_args_list, [mock.call(1), mock.call(2), mock.call(4)])
        self.assertEqual(self.in_flight, 0)
        self.assertFalse(self.publications)
        self.assertEqual(raised.exception.details["deliveryState"], "not_started")
        self.assertEqual(raised.exception.details["sendStage"], "upload_file")
        self.assertNotIn(self.path.name, json.dumps(raised.exception.public_payload()))

    async def test_small_reply_flood_is_not_retried_and_does_not_disclose_file(self):
        def flood(request):
            raise errors.FloodWaitError(request, capture=42)
        self.inject_failure = flood
        with self.assertRaises(M.TelegramRuntimeError) as raised:
            await self.send("--message-id", "87", command="reply")
        self.assertEqual(len(self.requests), 1)
        self.assertIsInstance(self.requests[0], functions.upload.SaveFilePartRequest)
        self.assertFalse(self.publications)
        error = M.import_inbox_tools().safe_error(raised.exception, M, stage="upload_file")
        self.assertEqual(error.code, "TELEGRAM_SEND_PREPARATION_FAILED")
        self.assertEqual(error.details["deliveryState"], "not_started")
        self.assertEqual(error.details["diagnostic"]["retryAfterSeconds"], 42)
        self.assertNotIn("PRIVATE_BYTES", json.dumps(error.public_payload()))

    async def test_identical_rpc_failure_during_publication_stays_unknown(self):
        def fail_send(request):
            if isinstance(request, functions.messages.SendMediaRequest):
                raise errors.RpcCallFailError(request)
        self.inject_failure = fail_send
        with self.assertRaises(M.TelegramRuntimeError) as raised:
            await self.send()
        self.assertEqual(raised.exception.code, "TELEGRAM_ACTION_OUTCOME_UNKNOWN")
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(len(self.publications), 1)
        self.pause.assert_not_awaited()

    async def test_lost_silent_readback_does_not_restart_upload_or_send(self):
        self.read.side_effect = errors.RpcCallFailError(None)
        with self.assertRaises(M.TelegramRuntimeError) as raised:
            await self.send("--silent")
        self.assertEqual(raised.exception.code, "TELEGRAM_ACTION_OUTCOME_UNKNOWN")
        self.read.assert_awaited_once_with(self.peer, ids=315)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(len(self.publications), 1)
        self.pause.assert_not_awaited()

    async def test_slow_upload_cannot_turn_schedule_into_immediate_send(self):
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        with mock.patch.object(M, "utc_now", side_effect=lambda: start + timedelta(seconds=90 if self.requests else 0)):
            with self.assertRaises(M.TelegramRuntimeError) as raised:
                await self.send("--schedule-at", "2030-01-01T00:02:00Z")
        self.assertEqual(len(self.requests), 1)
        self.assertFalse(self.publications)
        self.assertEqual(raised.exception.details["deliveryState"], "not_started")
