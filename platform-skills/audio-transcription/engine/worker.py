"""Bounded, resumable local ASR; no network transport and no transcript stdout.

Node owns the fixed first-use setup. This worker only reads hash-pinned installed artifacts
and writes the exact user-selected job directory. An OS lock prevents two
workers from advancing the same durable transcript concurrently.
"""
from __future__ import annotations

import argparse
import array
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading
import time
import uuid

RATE = 16000
ENGINE = Path(__file__).resolve().parent
MANIFESTS = ENGINE.parent / "scripts"
ARTIFACTS = json.loads((MANIFESTS / "artifacts.json").read_text(encoding="utf-8"))
GIGAAM_V4 = json.loads((MANIFESTS / "gigaam-v4-artifacts.json").read_text(encoding="utf-8"))
WHISPER = json.loads((MANIFESTS / "whisper-artifacts.json").read_text(encoding="utf-8"))
NEMOTRON = json.loads((MANIFESTS / "nemotron-artifacts.json").read_text(encoding="utf-8"))


class Cancelled(Exception):
    pass


def atomic_json(path, value):
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


@contextlib.contextmanager
def job_lock(directory):
    fd = os.open(directory / ".worker.lock", os.O_RDWR | os.O_CREAT, 0o600)
    stream = os.fdopen(fd, "r+b")
    try:
        if os.name == "nt":
            import msvcrt
            stream.write(b"0")
            stream.flush()
            stream.seek(0)
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        stream.close()


def clock(samples, subtitles=False):
    milliseconds = round(samples * 1000 / RATE)
    hours, milliseconds = divmod(milliseconds, 3600000)
    minutes, milliseconds = divmod(milliseconds, 60000)
    seconds, milliseconds = divmod(milliseconds, 1000)
    return f"{hours:02}:{minutes:02}:{seconds:02}" + (f",{milliseconds:03}" if subtitles else "")


def segment_pcm(stream, cancelled=lambda: False):
    """Keep every sample exactly once, cutting in the quietest 200 ms window.

    GigaAM's ordinary inference is bounded to 25 seconds. At most 23 seconds
    of PCM are retained, even for multi-hour input. Continuous speech still
    needs a hard boundary; we never silently omit samples to make a pause.
    """
    pending = bytearray()
    end = False
    while pending or not end:
        if cancelled():
            raise Cancelled()
        while len(pending) < 23 * RATE * 2 and not end:
            chunk = stream.read(min(65536, 23 * RATE * 2 - len(pending)))
            if not chunk:
                end = True
            else:
                pending.extend(chunk)
        if not pending:
            return
        if len(pending) % 2:
            raise RuntimeError("AUDIO_DECODE_FAILED")
        samples = len(pending) // 2
        stop = samples
        if not end and samples == 23 * RATE:
            audio = array.array("h", pending)
            if sys.byteorder != "little":
                audio.byteswap()
            choices = ((sum(value * value for value in audio[at:at + RATE // 5]), at + RATE // 10)
                       for at in range(16 * RATE, 23 * RATE - RATE // 5, RATE // 20))
            stop = min(choices)[1]
        yield bytes(pending[:stop * 2])
        del pending[:stop * 2]


def ffmpeg_executable():
    # Select only the hash-locked wheel's bundled executable. get_ffmpeg_exe()
    # would also accept an ambient override or an unrelated PATH executable.
    import imageio_ffmpeg
    folder = Path(imageio_ffmpeg.__file__).parent / "binaries"
    files = [p for p in folder.iterdir() if p.is_file() and p.name.startswith("ffmpeg-") and not p.is_symlink()]
    if len(files) != 1:
        raise RuntimeError("AUDIO_DECODER_MISSING")
    return str(files[0])


def ffmpeg_arguments(executable, input_path):
    # Detect the container from the file bytes, including CAF exported as .m4a.
    # Keep the demuxer list explicit so playlist formats cannot open other files.
    return [executable, "-nostdin", "-hide_banner", "-loglevel", "error",
            "-protocol_whitelist", "file,pipe", "-format_whitelist", "wav,mp3,mov,matroska,webm,ogg,flac,aac,aiff,caf",
            "-i", str(input_path), "-map", "0:a:0", "-vn", "-ac", "1", "-ar", str(RATE),
            "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"]


def inference_threads():
    # Background speech must leave a small assistant computer responsive.
    # Four fixed OpenMP threads oversubscribe two-vCPU Windows machines and
    # can starve the native read/verification processes observing this job.
    # Prefer the process's actual affinity where available; no model/env
    # override or system scheduling configuration is introduced.
    try:
        available = len(os.sched_getaffinity(0))
    except (AttributeError, OSError):
        available = os.cpu_count() or 1
    return max(1, min(4, available - 1))


def verify_model_files(directory, artifacts, cancelled):
    for item in artifacts["models"]:
        file = directory / item["name"]
        if file.is_symlink() or not file.is_file() or file.stat().st_size != item["bytes"]:
            raise RuntimeError("AUDIO_MODEL_INTEGRITY_FAILED")
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            while chunk := stream.read(4 * 1024 * 1024):
                if cancelled():
                    raise Cancelled()
                digest.update(chunk)
        if digest.hexdigest() != item["sha256"]:
            raise RuntimeError("AUDIO_MODEL_INTEGRITY_FAILED")


def load_model(state_root, cancelled):
    # A PyTorch checkpoint contains pickle. Check the exact published bytes
    # before torch.load; never accept a user-selected checkpoint or remote code.
    verify_model_files(state_root / "models", ARTIFACTS, cancelled)
    sys.path.insert(0, str(ENGINE / "vendor"))
    import torch
    from gigaam.model import GigaAMASR
    torch.set_num_threads(inference_threads())
    checkpoint = torch.load(state_root / "models" / "v3_rnnt.ckpt", map_location="cpu", weights_only=False)
    config = checkpoint["cfg"]
    config.encoder.flash_attn = False
    # Plain RNNT decodes the alphabet embedded in its official configuration.
    # It has no separate SentencePiece artifact; carrying over the E2E tokenizer
    # would change the decoder rather than merely format the recognized words.
    model = GigaAMASR(config)
    model.load_state_dict(checkpoint["state_dict"])
    return model.float().eval(), torch


def gigaam_v4_decoder(state_root, cancelled, *, word_times=False):
    directory = state_root / "models"
    verify_model_files(directory, GIGAAM_V4, cancelled)
    vendor = ENGINE / "vendor" / "v4"
    # A worker handles exactly one job. Give Hydra's signed gigaam.* targets
    # only the source revision for this decoder, independently of the v3 cache.
    sys.path.insert(0, str(vendor))
    import torch
    from gigaam.model import GigaAMDualASR
    from omegaconf import OmegaConf
    from safetensors.torch import load_file

    torch.set_num_threads(inference_threads())
    config = OmegaConf.create(json.loads((vendor / "config.json").read_text(encoding="utf-8"))["cfg"])
    for decoding in config.decodings.values():
        decoding.model_path = str(vendor / decoding.model_path)
    model = GigaAMDualASR(config)
    # This distribution wraps parameters in model.*. Use the pinned tensor
    # file and require the complete state, with no pickle or repository code.
    weights = load_file(str(directory / "model.safetensors"), device="cpu")
    if not all(key.startswith("model.") for key in weights):
        raise RuntimeError("AUDIO_MODEL_INTEGRITY_FAILED")
    model.load_state_dict({key.removeprefix("model."): value for key, value in weights.items()}, strict=True)
    del weights
    model.eval()

    def decode_raw(encoded, lengths, audio_lengths):
        # The raw RNN-T head is the benchmarked verbatim decoder; the other
        # head in the same published checkpoint reformats recognized speech.
        return model._decode_head(model.heads["raw"], model.decodings["raw"], encoded, lengths, audio_lengths, word_times)

    def decode(pcm):
        if word_times:
            text, words = transcribe_pcm(model, torch, pcm, decode_raw, minimum_samples=1600, include_words=True)
            return {"text": text, "words": [word_span(word.text, word.start, word.end) for word in words]}
        return {"text": transcribe_pcm(model, torch, pcm, decode_raw, minimum_samples=1600)}

    return decode


def transcribe_pcm(model, torch, pcm, decode=None, *, minimum_samples=320, include_words=False):
    if not any(pcm):
        return ("", []) if include_words else ""
    # Pad only very short final fragments. The legacy model needs one 20 ms
    # analysis window; v4's causal convolution also needs room to downsample.
    # Stored timestamps still describe the original, unpadded source samples.
    pcm = pcm + b"\0" * max(0, minimum_samples * 2 - len(pcm))
    with torch.inference_mode():
        audio = torch.frombuffer(bytearray(pcm), dtype=torch.int16).float().div_(32768).unsqueeze(0)
        lengths = torch.tensor([audio.shape[-1]], dtype=torch.long)
        encoded, encoded_lengths = model.forward(audio, lengths)
        result = (decode or model._decode)(encoded, encoded_lengths, lengths)
    return result[0] if include_words else result[0][0]


def word_span(text, start, end):
    return {"text": text, "startSample": round(start * RATE), "endSample": round(end * RATE)}


def whisper_decoder(state_root, cancelled, language, *, word_times=False):
    from faster_whisper import WhisperModel
    import numpy as np

    directory = state_root / "models"
    # Supplying the signed directory and its tokenizer prevents library
    # downloads during inference. Only this model's own installer uses HTTPS.
    # CTranslate2/faster-whisper can read optional config files when present.
    # Refuse an unexpected file instead of letting it alter the signed decoder.
    if directory.is_symlink() or {item.name for item in directory.iterdir()} != {
        item["name"] for item in WHISPER["models"]
    }:
        raise RuntimeError("AUDIO_MODEL_INTEGRITY_FAILED")
    verify_model_files(directory, WHISPER, cancelled)
    model = WhisperModel(str(directory), device="cpu", compute_type="int8",
                         cpu_threads=inference_threads(), local_files_only=True)
    if language != "auto" and language not in model.supported_languages:
        raise RuntimeError("AUDIO_LANGUAGE_UNSUPPORTED")

    def decode(pcm):
        if not any(pcm):
            return {"text": ""}
        audio = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        segments, info = model.transcribe(
            audio, language=None if language == "auto" else language,
            task="transcribe", multilingual=language == "auto",
            vad_filter=True, condition_on_previous_text=False, word_timestamps=word_times,
        )
        if word_times:
            segments = list(segments)
        text = "".join(segment.text for segment in segments).strip()
        result = {"text": text}
        if word_times:
            result["words"] = [word_span(word.word, word.start, word.end)
                               for segment in segments for word in segment.words or ()]
        # Each durable PCM chunk has its own language estimate. Ignore VAD
        # silence and forced-language probabilities when reporting evidence.
        if text and language == "auto":
            result.update(detectedLanguage=info.language, languageProbability=info.language_probability)
        return result

    return decode


def write_text(directory, name, body):
    temporary = directory / (name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
        stream.write(body)
    os.replace(temporary, directory / name)


def write_outputs(directory, state):
    # These are raw ASR segments, not diarization or precise word alignment.
    # Empty results stay in JSON; omitting them from TXT/SRT changes no audio.
    segments = state["segments"]
    text = "\n\n".join(f"[{clock(s['startSample'])} – {clock(s['endSample'])}]\n{s['text']}" for s in segments if s["text"])
    subtitles = []
    for segment in segments:
        if segment["text"]:
            subtitles.append(f"{len(subtitles) + 1}\n{clock(segment['startSample'], True)} --> {clock(segment['endSample'], True)}\n{segment['text']}\n")
    for name, body in [("transcript.txt", text + "\n"), ("transcript.srt", "\n".join(subtitles))]:
        write_text(directory, name, body)
    if state.get("diarization"):
        segments = [{key: value for key, value in segment.items() if key != "words"} for segment in segments]
    output = {"model": state["model"], "complete": state["state"] == "completed" or state.get("transcriptionComplete", False),
              "sampleRate": RATE, "durationSeconds": state["processedSamples"] / RATE, "segments": segments}
    if state["model"] in (WHISPER["model"], GIGAAM_V4["model"]):
        output.update(modelRevision=state["modelRevision"], language=state["language"])
    atomic_json(directory / "transcript.json", output)


def write_speaker_outputs(directory, state, activity, turns):
    rows = []
    for turn in turns:
        label = f"Спикер {turn['speaker']}" if turn["speaker"] is not None else "Говорящий не определён"
        rows.append(f"[{clock(turn['startSample'])} – {clock(turn['endSample'])}] {label}\n{turn['text']}")
    write_text(directory, "transcript.speakers.txt", "\n\n".join(rows) + "\n")
    atomic_json(directory / "transcript.speakers.json", {**state["diarization"], "sampleRate": RATE,
                "durationSeconds": state["processedSamples"] / RATE, "activity": activity, "turns": turns})


def start_diarizer(resources, root, cancelled):
    # Isolated Python omits the script directory; resolve only our signed
    # provider implementation, never a module alongside the user's audio.
    sys.path.insert(0, str(ENGINE))
    from diarization import native_library, open_diarizer

    platform = {"darwin": "darwin-arm64", "linux": "linux-x64", "win32": "win32-x64"}[sys.platform]
    archive = NEMOTRON["platforms"][platform]
    model = NEMOTRON["modelArtifact"]
    models = root / "models"
    verify_model_files(models, {"models": [archive, model]}, cancelled)
    library = native_library(root, archive, cancelled)
    if library is None or cancelled():
        raise Cancelled()
    return resources.enter_context(open_diarizer(library, models / model["name"]))


def diarization_error(error):
    code = str(error)
    if code in {"AUDIO_MODEL_INTEGRITY_FAILED", "AUDIO_DIARIZATION_INTEGRITY_FAILED"}:
        return "AUDIO_DIARIZATION_INTEGRITY_FAILED"
    return "AUDIO_DIARIZATION_FAILED"


def process_job(directory, state_root, run_id, resume=False, model_loader=load_model, infer=transcribe_pcm,
                *, model_name=ARTIFACTS["model"], diarization_root=None):
    with job_lock(directory), contextlib.ExitStack() as diarization_resources:
        job_file = directory / "job.json"
        state = json.loads(job_file.read_text(encoding="utf-8"))
        if state["state"] == "completed":
            return
        # Validate the decoder before source I/O. V3 predates revision/language
        # fields; v4 and Whisper only resume with their exact signed revision.
        use_whisper = model_name == WHISPER["model"]
        use_v4 = model_name == GIGAAM_V4["model"]
        if state.get("model") != model_name or model_name not in (ARTIFACTS["model"], GIGAAM_V4["model"], WHISPER["model"]):
            raise RuntimeError("AUDIO_JOB_MODEL_MISMATCH")
        if ((use_v4 and (state.get("modelRevision") != GIGAAM_V4["revision"] or state.get("language") != "ru"))
                or (use_whisper and state.get("modelRevision") != WHISPER["revision"])):
            raise RuntimeError("AUDIO_JOB_MODEL_MISMATCH")
        if use_whisper and not re.fullmatch(r"auto|[a-z]{2,3}", state.get("language") or ""):
            raise RuntimeError("AUDIO_LANGUAGE_INVALID")
        word_times = "diarization" in state
        if word_times != (diarization_root is not None) or (word_times and (
                not (use_v4 or use_whisper) or state["diarization"] != {
                    key: NEMOTRON[key] for key in ("model", "revision", "runtimeVersion")})):
            raise RuntimeError("AUDIO_DIARIZATION_JOB_MISMATCH")
        if state["segments"] and not resume:
            return
        # Cancellation is fenced by run identity. Ignore an older request on
        # resume without deleting the file: a newly requested cancellation may
        # already be waiting while this interpreter acquires its OS lock.
        state.update(state="validating", pid=os.getpid(), runId=run_id, errorCode=None)
        atomic_json(job_file, state)

        def cancelled():
            file = directory / "cancel.json"
            try:
                return json.loads(file.read_text(encoding="utf-8")).get("runId") == run_id
            except FileNotFoundError:
                return False

        def save():
            state["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            atomic_json(job_file, state)

        decoder = None
        stderr_thread = None
        monitor_stop = threading.Event()
        monitor = None
        diarizer = None
        diarization_failure = None
        raw_complete = word_times and state.get("transcriptionComplete") is True
        started = time.monotonic()
        try:
            source = Path(state["input"])
            stat = source.stat()
            if source.is_symlink() or stat.st_size != state["originalSize"] or abs(stat.st_mtime * 1000 - state["originalMtimeMs"]) > 1:
                raise RuntimeError("AUDIO_SOURCE_CHANGED")
            source_hash = hashlib.sha256()
            with source.open("rb") as stream:
                while chunk := stream.read(4 * 1024 * 1024):
                    if cancelled():
                        raise Cancelled()
                    source_hash.update(chunk)
            fingerprint = source_hash.hexdigest()
            if state.get("sourceSha256") and state["sourceSha256"] != fingerprint:
                raise RuntimeError("AUDIO_SOURCE_CHANGED")
            state.update(sourceSha256=fingerprint, state="loading")
            save()
            if word_times:
                try:
                    diarizer = start_diarizer(diarization_resources, diarization_root, cancelled)
                except Cancelled:
                    raise
                except Exception as error:
                    diarization_failure = diarization_error(error)
            if not raw_complete:
                if use_whisper:
                    decode = whisper_decoder(state_root, cancelled, state["language"], word_times=word_times)
                elif use_v4:
                    decode = gigaam_v4_decoder(state_root, cancelled, word_times=word_times)
                else:
                    model, torch = model_loader(state_root, cancelled)

                    def decode(pcm):
                        return {"text": infer(model, torch, pcm)}
            elif diarization_failure:
                raise RuntimeError(diarization_failure)

            state["state"] = "transcribing"
            save()
            decoder = subprocess.Popen(ffmpeg_arguments(ffmpeg_executable(), source), shell=False,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            # Drain stderr without retaining source metadata or unbounded input
            # errors. No decoder exception, source text or transcript is logged.
            stderr_thread = threading.Thread(target=lambda: drain(decoder.stderr), daemon=True)
            stderr_thread.start()
            def cancel_decoder():
                while not monitor_stop.wait(0.2):
                    if cancelled() and decoder.poll() is None:
                        try:
                            decoder.kill()
                        except ProcessLookupError:
                            pass
                        return
            monitor = threading.Thread(target=cancel_decoder, daemon=True)
            monitor.start()
            offset = 0
            completed = state["processedSamples"]
            for pcm in segment_pcm(decoder.stdout, cancelled):
                end = offset + len(pcm) // 2
                if diarizer is not None:
                    # Resume replays PCM to rebuild the speaker cache from
                    # sample zero. Durable ASR words are reused unchanged.
                    try:
                        diarizer.push(pcm)
                    except Exception as error:
                        diarization_failure = diarization_error(error)
                        diarizer = None
                if end <= completed:
                    offset = end
                    continue
                if offset != state["processedSamples"]:
                    raise RuntimeError("AUDIO_RESUME_BOUNDARY_MISMATCH")
                before = source.stat()
                if before.st_size != stat.st_size or before.st_mtime_ns != stat.st_mtime_ns:
                    raise RuntimeError("AUDIO_SOURCE_CHANGED")
                if cancelled():
                    raise Cancelled()
                recognized = decode(pcm)
                state["segments"].append({"index": len(state["segments"]), "startSample": offset,
                                          "endSample": end, **recognized})
                state["processedSamples"] = end
                state["processingSeconds"] = state.get("processingSeconds", 0) + time.monotonic() - started
                started = time.monotonic()
                save()
                write_outputs(directory, state)
                offset = end
            if cancelled():
                raise Cancelled()
            if offset != state["processedSamples"]:
                raise RuntimeError("AUDIO_RESUME_BOUNDARY_MISMATCH")
            if decoder.wait(timeout=30) != 0:
                raise RuntimeError("AUDIO_DECODE_FAILED")
            after = source.stat()
            if after.st_size != stat.st_size or after.st_mtime_ns != stat.st_mtime_ns:
                raise RuntimeError("AUDIO_SOURCE_CHANGED")
            if cancelled():
                raise Cancelled()
            if word_times:
                state.update(state="diarizing", totalSeconds=offset / RATE)
                # Publish the full raw ASR as soon as EOF is verified. A
                # later native failure or cancel can retry the speaker pass
                # without discarding or rerunning the successful recognizer.
                if not raw_complete:
                    write_outputs(directory, {**state, "transcriptionComplete": True})
                    state["transcriptionComplete"] = raw_complete = True
                save()
                if diarization_failure:
                    raise RuntimeError(diarization_failure)
                from diarization import speaker_turns
                try:
                    activity = diarizer.finish(offset)
                    if cancelled():
                        raise Cancelled()
                    write_speaker_outputs(directory, state, activity, speaker_turns(state["segments"], activity))
                except Cancelled:
                    raise
                except Exception as error:
                    raise RuntimeError(diarization_error(error)) from None
            state.update(state="completed", totalSeconds=state["processedSamples"] / RATE)
        except Cancelled:
            state["state"] = "cancelled"
        except Exception as error:
            state["state"] = "failed"
            state["errorCode"] = str(error) if re.fullmatch(r"AUDIO_[A-Z_]+", str(error)) else "AUDIO_TRANSCRIPTION_FAILED"
        finally:
            monitor_stop.set()
            if decoder and decoder.poll() is None:
                decoder.kill()
                decoder.wait(timeout=15)
            if stderr_thread:
                stderr_thread.join(timeout=5)
            if monitor:
                monitor.join(timeout=1)
            if decoder:
                decoder.stdout.close()
                decoder.stderr.close()
            # Publish the terminal job state only after every deliverable is
            # durable. Otherwise status could expose completed while JSON
            # still says complete=false or Windows still has a file open.
            if not raw_complete:
                write_outputs(directory, state)
            save()


def drain(stream):
    while stream.read(8192):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--job-dir", type=Path, required=True)
    parser.add_argument("--state-dir", type=Path, required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--model", choices=(ARTIFACTS["model"], GIGAAM_V4["model"], WHISPER["model"]), default=ARTIFACTS["model"])
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--diarization-root", type=Path)
    args = parser.parse_args()
    try:
        process_job(args.job_dir, args.state_dir, args.run_id, args.resume, model_name=args.model,
                    diarization_root=args.diarization_root)
    except Exception:
        # An occupied OS lock or invalid private job cannot overwrite another
        # worker's state. The caller observes the original durable status.
        sys.exit(1)
