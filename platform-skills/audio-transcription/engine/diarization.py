"""Local NeMo-Speech.cpp v0.3.0 streaming diarization and word attribution."""

import array
from bisect import bisect_right
import contextlib
import ctypes as c
from hashlib import file_digest, sha256
import math
import os
from pathlib import Path
import re
import stat
import sys
import tarfile
import tempfile
import zipfile


RATE = 16000
# One 40 ms frame on the GigaAM timing grid. A shorter trace is too weak
# to rescue a word whose timestamp extends well into a pause.
EDGE_EVIDENCE_SAMPLES = RATE * 40 // 1000
SPEAKER_COUNT = 8
FAILED = "AUDIO_DIARIZATION_FAILED"
SHORT_ANSWERS = frozenset(
    "да нет ага угу неа ок окей ладно хорошо понятно конечно спасибо yes no yeah yep nope okay ok thanks".split()
)


def native_library(root, artifact, cancelled):
    # The worker verifies the entire signed archive before opening it. Copy
    # only library contents under controlled basenames. Unix soname links in
    # the archive become ordinary files, so they cannot escape the cache.
    filename = artifact["name"]
    folder, library = artifact["library"].split("/")
    models = root / "models"
    archive_path = models / filename
    if filename.endswith(".zip"):
        prefix = filename.removesuffix(".zip") + f"/{folder}/"
        with zipfile.ZipFile(archive_path) as archive:
            files = {name.removeprefix(prefix): archive.read(name) for name in archive.namelist()
                     if name.startswith(prefix) and re.fullmatch(r"[\w.-]+\.dll", name.removeprefix(prefix))}
    else:
        prefix = filename.removesuffix(".tar.gz") + f"/{folder}/"
        with tarfile.open(archive_path, "r:gz") as archive:
            files = {member.name.removeprefix(prefix): archive.extractfile(member).read()
                     for member in archive.getmembers() if member.name.startswith(prefix)
                     and re.fullmatch(r"lib[\w.-]+(?:\.dylib|\.so(?:\.[0-9.]+)?)", member.name.removeprefix(prefix))}
    if library not in files:
        raise RuntimeError(FAILED)

    directory = models / ("native-" + artifact["sha256"])
    if not directory.exists():
        # Publish one full immutable library set. Two jobs may prepare it at
        # once, but no reader may load a partly materialized DLL dependency.
        with tempfile.TemporaryDirectory(prefix="native-staging-", dir=models) as staging:
            complete = Path(staging) / "libraries"
            complete.mkdir(mode=0o700)
            for name, data in files.items():
                if cancelled():
                    return None
                (complete / name).write_bytes(data)
            try:
                complete.rename(directory)
            except OSError:
                if not directory.is_dir():
                    raise
    # Revalidate the installed files as well as the archive. A DLL already on
    # disk or an extra library in the search directory is not release evidence.
    if not safe_local_entry(directory, stat.S_ISDIR) or set(os.listdir(directory)) != set(files):
        raise RuntimeError("AUDIO_DIARIZATION_INTEGRITY_FAILED")
    for name, data in files.items():
        item = directory / name
        if cancelled():
            return None
        if not safe_local_entry(item, stat.S_ISREG) or item.stat().st_size != len(data):
            raise RuntimeError("AUDIO_DIARIZATION_INTEGRITY_FAILED")
        with item.open("rb") as stream:
            if sha256(data).digest() != file_digest(stream, "sha256").digest():
                raise RuntimeError("AUDIO_DIARIZATION_INTEGRITY_FAILED")
    return directory / library


def safe_local_entry(path, kind):
    entry = path.lstat()
    reparse = getattr(entry, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    return kind(entry.st_mode) and not reparse


class ModelConfig(c.Structure):
    # Size-prefixed ABI in NeMo-Speech.cpp include/nemo_speech/diar.h. Pass
    # only the prefix through preset and let the release set its frame geometry.
    _fields_ = [("size", c.c_size_t), ("path", c.c_char_p), ("gpu", c.c_int32), ("preset", c.c_char_p)]


class Segment(c.Structure):
    _fields_ = [("start", c.c_double), ("end", c.c_double), ("speaker", c.c_int32)]


class Diarizer:
    def __init__(self, library, stream):
        self.library = library
        self.stream = stream

    def push(self, pcm):
        audio = array.array("h", pcm)
        if sys.byteorder != "little":
            audio.byteswap()
        floats = array.array("f", (sample / 32768 for sample in audio))
        buffer = (c.c_float * len(floats)).from_buffer(floats)
        check(self.library.nemo_speech_diar_stream_push_f32(self.stream, buffer, len(floats), RATE))

    def finish(self, samples):
        check(self.library.nemo_speech_diar_stream_finish(self.stream))
        count = c.c_size_t()
        segments = self.library.nemo_speech_diar_segments
        check(segments(self.stream, None, None, 0, c.byref(count)))
        # At most eight 10-ms tracks can become final segments. This also
        # bounds allocation if the native ABI returns an implausible count.
        if count.value > SPEAKER_COUNT * ((samples + 159) // 160 + 1):
            raise RuntimeError(FAILED)
        output = (Segment * count.value)()
        check(segments(self.stream, None, output, len(output), c.byref(count)))
        activity = []
        for item in output:
            if not (math.isfinite(item.start) and math.isfinite(item.end)
                    and 1 <= item.speaker <= SPEAKER_COUNT):
                raise RuntimeError(FAILED)
            start = max(0, round(item.start * RATE))
            end = min(samples, round(item.end * RATE))
            if start < end:
                activity.append({"startSample": start, "endSample": end, "speaker": item.speaker})
        return activity


def check(status):
    if status != 0:
        raise RuntimeError(FAILED)


@contextlib.contextmanager
def open_diarizer(library_path, model_file):
    # Search only the exact binary's directory and system DLLs on Windows.
    # Unix dependencies resolve relative to the verified release libraries.
    options = {"winmode": 0x900} if os.name == "nt" else {}
    library = c.CDLL(str(library_path), **options)
    pointer = c.c_void_p
    size = c.c_size_t
    status = c.c_int
    signatures = {
        "create": ([c.POINTER(ModelConfig), c.POINTER(pointer)], status),
        "destroy": ([pointer], None),
        "stream_open": ([pointer, c.POINTER(pointer)], status),
        "stream_push_f32": ([pointer, c.POINTER(c.c_float), size, c.c_int32], status),
        "stream_finish": ([pointer], status),
        "stream_close": ([pointer], None),
        "segments": ([pointer, pointer, c.POINTER(Segment), size, c.POINTER(size)], status),
    }
    for name, (arguments, result) in signatures.items():
        function = getattr(library, "nemo_speech_diar_" + name)
        function.argtypes = arguments
        function.restype = result
    # This preset carries speaker state while using larger chunks convenient
    # for recordings. It is not the length-limited full-attention path.
    config = ModelConfig(c.sizeof(ModelConfig), os.fsencode(model_file), -1, b"v3-offline")
    model = pointer()
    check(library.nemo_speech_diar_create(c.byref(config), c.byref(model)))
    try:
        stream = pointer()
        check(library.nemo_speech_diar_stream_open(model, c.byref(stream)))
        try:
            yield Diarizer(library, stream)
        finally:
            library.nemo_speech_diar_stream_close(stream)
    finally:
        library.nemo_speech_diar_destroy(model)


def speaker_turns(segments, activity):
    # Bucket by anonymous speaker and merge same-speaker overlaps. The
    # resulting endpoints are ordered, so each word only visits its neighbors.
    tracks = [[] for _ in range(SPEAKER_COUNT)]
    for segment in sorted(activity, key=lambda item: item["startSample"]):
        track = tracks[segment["speaker"] - 1]
        start, end = segment["startSample"], segment["endSample"]
        if track and start <= track[-1][1]:
            track[-1][1] = max(track[-1][1], end)
        else:
            track.append([start, end])
    ends = [[end for _, end in track] for track in tracks]

    def attribute(start, end):
        duration = end - start
        if duration <= 0:
            return None
        overlaps = []
        for voice, (track, endpoints) in enumerate(zip(tracks, ends), 1):
            overlap = 0
            for index in range(bisect_right(endpoints, start), len(track)):
                left, right = track[index]
                if left >= end:
                    break
                overlap += min(end, right) - max(start, left)
            if overlap:
                overlaps.append((overlap, voice))
        # Keep the existing confidence rule when multiple voices touch the
        # word. A competing voice is not evidence that the short match should
        # win just because the other voice covers less than one fifth.
        candidates = [(overlap, voice) for overlap, voice in overlaps if 5 * overlap >= duration]
        if len(candidates) == 1 and 2 * candidates[0][0] >= duration:
            return candidates[0][1]
        # At a pause boundary an ASR word may span more silence than speech.
        # Let the sole overlapping voice supply the label if it has enough
        # actual coverage. Other voices elsewhere in the recording do not
        # compete for this word, and silence by itself still yields no label.
        if len(overlaps) == 1 and overlaps[0][0] >= EDGE_EVIDENCE_SAMPLES:
            return overlaps[0][1]
        return None

    turns = []
    unaligned = set()
    for segment in segments:
        if not segment["text"]:
            continue
        words = segment.get("words", [])
        raw = segment["text"]
        # Recover slices of the original text so letter case, punctuation and
        # languages without spaces do not depend on the ASR token boundaries.
        characters = [index for index, character in enumerate(raw) if not character.isspace()]
        def comparable(value):
            return "".join(value.split())
        if comparable(raw) != "".join(comparable(word["text"]) for word in words):
            unaligned.add(len(turns))
            turns.append({"startSample": segment["startSample"], "endSample": segment["endSample"],
                          "speaker": None, "text": raw})
            continue
        start_sample, end_sample = segment["startSample"], segment["endSample"]
        index = 0
        segment_turns = []
        for word in words:
            width = len(comparable(word["text"]))
            if not width:
                continue
            previous_index = 0 if index == 0 else characters[index - 1] + 1
            index += width
            end_index = len(raw) if index == len(characters) else characters[index - 1] + 1
            start = max(start_sample, min(end_sample, start_sample + word["startSample"]))
            end = max(start, min(end_sample, start_sample + word["endSample"]))
            speaker = attribute(start, end)
            fragment = raw[previous_index:end_index]
            if segment_turns and segment_turns[-1]["speaker"] == speaker:
                segment_turns[-1]["endSample"] = max(segment_turns[-1]["endSample"], end)
                segment_turns[-1]["text"] += fragment
            else:
                segment_turns.append({"startSample": start, "endSample": end, "speaker": speaker, "text": fragment})
        for turn in segment_turns:
            turn["text"] = turn["text"].strip()
        turns.extend(segment_turns)
    # Первое слово следующего предложения иногда целиком попадает в
    # паузу разметки. Восстанавливаем только итоговую размеченную реплику.
    # Участки, где уже есть свидетельство другого голоса, не угадываем.
    repaired = []
    latest_end = 0
    index = 0
    while index < len(turns):
        part = turns[index]
        if (0 < index < len(turns) - 1 and part["speaker"] is None and index not in unaligned
                and latest_end <= part["startSample"]):
            left, right = turns[index - 1], turns[index + 1]
            word = part["text"]
            tail = left["text"].rstrip("»”’\"')]").rstrip()
            if (left["speaker"] is not None and left["speaker"] == right["speaker"]
                    and 0 < part["endSample"] - part["startSample"] <= RATE // 4
                    and 0 <= right["startSample"] - part["endSample"] <= RATE // 5
                    and right["startSample"] - left["endSample"] <= RATE * 3
                    and tail.endswith((".", "!", "?", "…"))
                    and word.isalpha() and word[:1].isupper() and word.casefold() not in SHORT_ANSWERS
                    and right["text"][:1].islower()):
                # Даже короткое наложение внутри самого слова является
                # основанием оставить метку неопределённой.
                first_overlaps = (bisect_right(endpoints, part["startSample"]) for endpoints in ends)
                if not any(i < len(track) and track[i][0] < part["endSample"]
                           for i, track in zip(first_overlaps, tracks)):
                    part = dict(right, startSample=part["startSample"], text=word + " " + right["text"])
                    index += 1
        repaired.append(part)
        latest_end = max(latest_end, part["endSample"])
        index += 1
    return repaired
