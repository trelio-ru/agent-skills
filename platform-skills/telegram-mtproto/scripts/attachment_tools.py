"""Single local attachments for send/reply, including the selected-author path.

Album, edit-media and private reference uploads have independent byte/approval
contracts. Keep their constructors and frozen originals outside this policy.
"""
import asyncio
import io
import os
import re
import subprocess
import tempfile
from pathlib import Path


# Short edge, long edge, frame rate ceiling, video bitrate (kbit/s). The two
# 60 fps presets are downloads, even when the source itself is small or silent.
PRESETS = {
    "480p": (480, 854, 30, 950),
    "720p": (720, 1280, 30, 2000),
    "1080p": (1080, 1920, 30, 5000),
    "1080p60": (1080, 1920, 60, 9800),
    "4k60": (2160, 3840, 60, 25000),
}
VIDEOS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".3g2", ".mts", ".m2ts", ".mpg", ".mpeg", ".wmv"}


def add_options(parser):
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--as-photo", action="store_true", help="Send a JPEG, PNG or still WebP as a Telegram photo")
    mode.add_argument("--as-file", action="store_true", help="Upload the unchanged original as a document")
    mode.add_argument("--video-quality", choices=(*PRESETS, "original"),
                      help="Default 1080p30 video. 1080p60, 4k60 and original are documents.")


def select(args, r):
    """Select the same delivery for preview and execution, before consuming approval."""
    quality = getattr(args, "video_quality", None)
    if not args.file:
        if getattr(args, "as_file", False) or getattr(args, "as_photo", False) or quality:
            raise r.TelegramRuntimeError("Attachment options require --file.")
        return
    suffix = Path(args.file).suffix.lower()
    # Ordinary JPEG/PNG paths keep Telethon's automatic Pillow resizer,
    # including large-camera inputs outside the explicit photo buffer limit.
    args.expect_photo = not (args.as_file or quality) and suffix in {".jpg", ".jpeg", ".png"}
    if args.as_file or quality == "original":
        args.as_file = True
    elif quality or (not args.as_photo and suffix in VIDEOS):
        args.video_quality = quality or "1080p"
        args.as_file = args.video_quality in ("1080p60", "4k60")
    elif suffix == ".webp":
        # Telegram treats the untouched WebP as a sticker. Reuse the still
        # image decoder and the exact native-photo read-back of --as-photo.
        args.as_photo = True


def ffmpeg():
    # Resolve only the executable in the hash-pinned SDK environment. The
    # standard imageio helper may accept an environment override or use PATH.
    import imageio_ffmpeg
    folder = Path(imageio_ffmpeg.__file__).parent / "binaries"
    for path in folder.glob("ffmpeg-*"):
        if path.is_file() and not path.is_symlink():
            return str(path)
    raise ImportError("Bundled video encoder unavailable.")


async def run_codec(executable, source, *output):
    # Telegram input can be untrusted. Do not follow playlists, URLs or
    # external references, inherit stdin, or expose private FFmpeg diagnostics.
    # Encoding may take longer than the MTProto keepalive interval. Keep
    # the event loop responsive and reap the child before removing its output
    # on cancellation (especially important with Windows file sharing).
    # Do not pass SDK credentials, logging overrides (FFREPORT) or other
    # ambient configuration to the codec. Its executable path is absolute.
    system = {k: v for k, v in os.environ.items() if k.upper() in {"SYSTEMROOT", "WINDIR", "TMP", "TEMP", "TMPDIR"}}
    process = await asyncio.create_subprocess_exec(
        executable, "-nostdin", "-hide_banner", "-xerror", "-protocol_whitelist", "file",
        "-format_whitelist", "mov,matroska,webm,avi,mpeg,mpegts,asf", "-i", str(source), *output,
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=system,
    )
    try:
        stdout, stderr = await process.communicate()
    except asyncio.CancelledError:
        if process.returncode is None:
            process.kill()
        await process.communicate()
        raise
    if process.returncode:
        raise OSError("FFmpeg could not process the local video.")
    return stdout, stderr


async def encode(executable, source, destination, quality):
    short, long, fps, bitrate = PRESETS[quality]
    # FFmpeg autorotates camera video before filtering. Fit the displayed
    # aspect ratio into the portrait/landscape box, including anamorphic
    # pixels. The two ceilings never invent detail or duplicate 24/25 fps
    # footage to hit 30. Convert HLG/PQ to SDR before dropping HDR metadata.
    filters = (
        f"fps='min(source_fps,{fps})',"
        f"scale=w='min(iw*sar,if(gte(dar,1),{long},{short}))':"
        f"h='min(ih,if(gte(dar,1),{short},{long}))':"
        "force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1:"
        "out_primaries=bt709:out_transfer=bt709:out_color_matrix=bt709:"
        "out_range=tv:flags=lanczos:intent=perceptual,format=yuv420p"
    )
    await run_codec(executable, source, "-loglevel", "error", "-map", "0:V:0", "-map", "0:a:0?",
              "-map_metadata", "-1", "-map_chapters", "-1", "-vf", filters,
              "-c:v", "libx264", "-preset", "fast", "-threads", "8", "-profile:v", "high",
              "-b:v", f"{bitrate}k", "-maxrate", f"{round(bitrate * 1.35)}k",
              "-bufsize", f"{bitrate * 2}k", "-g", str(fps * 2),
              "-colorspace", "bt709", "-color_trc", "bt709", "-color_primaries", "bt709",
              "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", str(destination))


async def video_options(executable, path, r):
    # Read the completed MP4, not the camera's unrotated stream. The bundled
    # FFmpeg reports container duration and decodes the first displayed frame.
    # This file was just muxed without input tags. Do not parse source metadata
    # or derive geometry from the JPEG preview after it has been reduced.
    from PIL import Image
    from telethon import types

    jpeg, metadata = await run_codec(executable, path, "-map", "0:v:0", "-frames:v", "1",
                      "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1")
    clock = re.search(rb"(?m)^\s*Duration: (\d+):(\d+):([\d.]+),", metadata)
    if not clock:
        raise r.FilePreparationError("Cannot determine the prepared video duration.", "prepare_video")
    hours, minutes, seconds = map(float, clock.groups())
    duration = hours * 3600 + minutes * 60 + seconds
    thumb = io.BytesIO()
    with Image.open(io.BytesIO(jpeg)) as frame:
        width, height = frame.size
        frame.thumbnail((320, 320))
        frame.save(thumb, "JPEG", quality=78)
    thumb.name = "preview.jpg"
    thumb.seek(0)
    # Without these explicit fields Telethon may send 1x1 / zero seconds.
    # Telegram does not repair these placeholders reliably on large uploads.
    video = types.DocumentAttributeVideo(duration, width, height, supports_streaming=True)
    return dict(attributes=[video], supports_streaming=True, nosound_video=True, thumb=thumb)


async def prepare(args, options, stack, r, *, frozen=None):
    """Keep local files alive until the single upload and read-back have ended."""
    if not args.file:
        return
    if args.as_file:
        options["force_document"] = True
    if args.as_photo and frozen is None:
        photo, _ = r.import_authoring_tools().freeze_file(args, r)
        options["file"] = stack.enter_context(photo)
    if args.video_quality not in PRESETS:
        return

    try:
        # Only the signed preview uses a frozen stream. Never reopen the
        # operator's path after comparing its hash to a one-use approval.
        executable = ffmpeg()
        directory = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="telegram-media-")))
        source = Path(args.file).expanduser().absolute()
        dest = directory / source.with_suffix(".mp4").name
        if frozen is not None:
            source = directory / "source"
            source.write_bytes(frozen.getbuffer())
        await encode(executable, source, dest, args.video_quality)
        options["file"] = str(dest)
        if not args.as_file:
            options.update(await video_options(executable, dest, r))
            stack.enter_context(options["thumb"])
            video = options["attributes"][0]
            args.video_size = (video.w, video.h)
    except ImportError as error:
        raise r.FilePreparationError("Video tools are missing. Run bootstrap and doctor.", "prepare_video") from error
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        raise r.FilePreparationError("Cannot prepare the local video. Check the source and available space.",
                                     "prepare_video") from error


async def deliver(client, entity, body, **options):
    # send_message delegates files to send_file but does not forward metadata.
    # Only an inline video needs the lower-level SDK call. Keep reply, sender,
    # schedule and markdown options and the same surrounding publication fence.
    if "attributes" in options:
        return await client.send_file(entity, caption=body or "", **options)
    return await client.send_message(entity, body, **options)


def video_fields(message):
    # Report what the provider actually stored, including defective historical
    # 1x1 entries. Never substitute a desired preset for a server measurement.
    for attr in getattr(getattr(message, "video", None), "attributes", ()):
        if type(attr).__name__ == "DocumentAttributeVideo":
            return {"videoWidth": attr.w, "videoHeight": attr.h, "videoDuration": attr.duration}
    return {}
