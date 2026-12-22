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
        self.path = self.root / "synthetic.bin"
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

    def make_large_file(self):
        # Unequal blocks and a short tail reveal off-by-one reads and a retry
        # that accidentally consumed new bytes from the shared file descriptor.
        self.path.write_bytes(b"".join(bytes([i]) * 524288 for i in range(21)) + b"tail")

    async def test_transient_big_part_reuses_same_bytes_then_sends_and_verifies_once(self):
        self.make_large_file()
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
        self.make_large_file()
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

    def camera_clip(self, width=320, height=180, fps=24):
        """Generate synthetic frames with a camera transform, no personal media."""
        import subprocess
        ffmpeg = M.import_attachment_tools().ffmpeg()
        original = self.root / "landscape.mp4"
        self.path = self.root / "camera test.MOV"
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                        f"testsrc2=size={width}x{height}:rate={fps}:duration=0.4",
                        "-c:v", "libx264", "-preset", "ultrafast", str(original)], check=True)
        subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-display_rotation", "-90",
                        "-i", str(original), "-c", "copy", str(self.path)], check=True)

    def returned_document(self, request):
        # Reflect the actual SDK request into the read-back, without helping
        # the sender by filling in a missing duration or correcting geometry.
        if isinstance(request, functions.messages.SendMediaRequest):
            payload = request.media
            document = NS(id=40, attributes=payload.attributes)
            self.message.document = document
            self.message.video = document if any(isinstance(a, types.DocumentAttributeVideo)
                                                 for a in document.attributes) else None
            self.message.media = types.MessageMediaDocument(document=document)

    def uploaded_bytes(self):
        handle = self.publications[0].media.file
        pieces = sorted((req.file_part, req.bytes) for req in self.requests if req.file_id == handle.id)
        return b"".join(data for _, data in pieces)

    async def test_default_rotated_video_has_native_metadata_thumbnail_and_no_upscaling(self):
        self.camera_clip()
        original = self.path.read_bytes()
        self.inject_failure = self.returned_document
        result = await self.send("--silent")
        media = self.publications[0].media
        self.assertEqual(len(self.publications), 1)
        self.assertEqual(result["mediaType"], "video")
        self.assertEqual((result["videoWidth"], result["videoHeight"]), (180, 320))
        self.assertAlmostEqual(result["videoDuration"], 10 / 24, delta=0.02)
        self.assertTrue(self.message.video.attributes[-1].supports_streaming)
        self.assertFalse(media.force_file)
        self.assertTrue(media.nosound_video)
        self.assertTrue(media.thumb.name.endswith(".jpg"))
        self.assertEqual(media.file.name, "camera test.mp4")
        self.assertEqual(self.path.read_bytes(), original)
        self.assertNotEqual(self.uploaded_bytes(), original)
        self.assertTrue(self.publications[0].silent)
        self.read.assert_awaited_once_with(self.peer, ids=315)

    async def test_document_profiles_never_advertise_inline_video(self):
        self.camera_clip(fps=60)
        original = self.path.read_bytes()
        self.inject_failure = self.returned_document
        for mode in ("1080p60", "4k60", "original"):
            with self.subTest(mode=mode):
                self.publications.clear()
                self.requests.clear()
                result = await self.send("--video-quality", mode)
                self.assertEqual(len(self.publications), 1)
                media = self.publications[0].media
                self.assertTrue(media.force_file)
                self.assertIsNone(self.message.video)
                self.assertIsNone(media.thumb)
                self.assertEqual(result["mediaType"], "document")
                self.assertEqual(self.uploaded_bytes() == original, mode == "original")
                self.assertEqual(media.file.name, self.path.name if mode == "original" else "camera test.mp4")

    async def test_video_readback_rejects_square_placeholder_without_replay(self):
        self.camera_clip()
        def wrong_size(request):
            self.returned_document(request)
            if isinstance(request, functions.messages.SendMediaRequest):
                self.message.video.attributes = [types.DocumentAttributeVideo(0, 1, 1)]
        self.inject_failure = wrong_size
        with self.assertRaises(M.TelegramRuntimeError) as caught:
            await self.send("--video-quality", "720p")
        self.assertEqual(caught.exception.code, "TELEGRAM_ACTION_OUTCOME_UNKNOWN")
        self.assertEqual(caught.exception.details["messageId"], 315)
        self.assertEqual(caught.exception.details["videoWidth"], 1)
        self.assertEqual(len(self.publications), 1)

    async def test_corrupt_video_stops_before_upload_and_is_not_silently_sent_as_original(self):
        self.path = self.root / "private.mp4"
        self.path.write_bytes(b"not video data")
        with self.assertRaises(M.FilePreparationError) as raised:
            await self.send()
        self.assertEqual(raised.exception.details, {"sendStage": "prepare_video", "deliveryState": "not_started"})
        self.assertNotIn(self.path.name, str(raised.exception))
        self.assertFalse(self.requests)
        self.assertFalse(self.publications)

    async def test_photo_default_uses_native_resize_and_document_keeps_identical_bytes(self):
        import io
        from PIL import Image
        self.path = self.root / "photo.jpg"
        Image.new("RGB", (3600, 1800), "blue").save(self.path)
        original = self.path.read_bytes()

        def photo(request):
            if isinstance(request, functions.messages.SendMediaRequest):
                self.assertIsInstance(request.media, types.InputMediaUploadedPhoto)
                self.message.photo = types.Photo(1, 2, b"", datetime.now(timezone.utc), [], 1)
                self.message.media = types.MessageMediaPhoto(photo=self.message.photo)

        self.inject_failure = photo
        self.assertEqual((await self.send())["mediaType"], "photo")
        with Image.open(io.BytesIO(self.uploaded_bytes())) as resized:
            self.assertEqual(resized.size, (2560, 1280))
        self.assertEqual(self.path.read_bytes(), original)
        self.publications.clear()
        self.requests.clear()
        self.message.photo = None
        self.inject_failure = self.returned_document
        self.assertEqual((await self.send("--as-file"))["mediaType"], "document")
        self.assertEqual(self.uploaded_bytes(), original)
        # For images Telethon selects the document constructor directly.
        # Its force_file flag is only set for non-image documents.
        self.assertIsInstance(self.publications[0].media, types.InputMediaUploadedDocument)

    async def test_reply_limits_height_rate_and_preserves_reply_target(self):
        import subprocess
        self.camera_clip(width=2048, height=1152, fps=60)
        self.message.reply_to_msg_id = 87
        self.message.date = datetime.now(timezone.utc)
        self.message.sender = None
        self.inject_failure = self.returned_document
        result = await self.send("--message-id", "87", command="reply")
        self.assertEqual(self.publications[0].reply_to.reply_to_msg_id, 87)
        self.assertEqual(result["message"]["videoWidth"], 1080)
        self.assertEqual(result["message"]["videoHeight"], 1920)
        prepared = self.root / "sent.mp4"
        prepared.write_bytes(self.uploaded_bytes())
        # Inspect the actual bytes which reached the wire, not the CLI flags.
        probe = subprocess.run([M.import_attachment_tools().ffmpeg(), "-nostdin", "-i", str(prepared),
                                "-frames:v", "1", "-f", "null", "-"], capture_output=True, check=True)
        self.assertIn(b"30 fps", probe.stderr)
        self.assertIn(b"h264", probe.stderr)
        self.assertIn(b"bt709", probe.stderr)
