"""Audio2TXT inference port. Segmentation, timing, speaker attribution and
overlap handling belong exclusively to the portable engine, including retries.
"""
import base64
import contextlib
import gzip
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time


@contextlib.contextmanager
def graph(directory, name):
    # ORT resolves external tensor offsets relative to the graph. A unique
    # sibling avoids editing weights or racing another job in the same cache.
    # The OS closes the writer before ORT opens the file, including on Windows.
    data = gzip.decompress((Path(__file__).with_name("audio2txt") / (name + ".onnx.gz")).read_bytes())
    file = tempfile.NamedTemporaryFile(dir=directory, suffix=".onnx", delete=False)
    try:
        with file:
            file.write(data)
        yield file.name
    finally:
        Path(file.name).unlink()


def gigaam(directory):
    import sherpa_onnx

    # Match the no-dictionary configuration of NativeInference/Inference.mm.
    # A new stream per waveform also isolates a separated voice from the mix.
    with graph(directory, "gigaam") as encoder:
        model = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=encoder, decoder=str(directory / "decoder.onnx"),
            joiner=str(directory / "joiner.onnx"), tokens=str(directory / "tokens.txt"),
            sample_rate=16000, feature_dim=64, num_threads=3, model_type="nemo_transducer",
        )

    def recognize(samples):
        stream = model.create_stream()
        stream.accept_waveform(16000, samples)
        model.decode_stream(stream)
        result = stream.result
        return dict(text=result.text, timestamps=list(result.timestamps), tokens=list(result.tokens))

    return recognize


class Voices:
    # Only the two graphs verified by the parent may run. Tensor names,
    # positions and element types follow the desktop inference port.
    def __init__(self, directory):
        self.directory = directory
        self.session = None
        self.kind = None

    def run(self, kind, inputs):
        import numpy as np
        import onnxruntime as ort

        separate = kind == "separate"
        if self.kind != kind:
            self.session = None
            options = ort.SessionOptions()
            options.intra_op_num_threads = 3 if separate else 2
            options.add_session_config_entry("session.intra_op.allow_spinning", "0")
            source = (contextlib.nullcontext(str(self.directory / "convtasnet_16k.onnx")) if separate
                      else graph(self.directory, "nemotron"))
            with source as file:
                self.session = ort.InferenceSession(file, options, providers=["CPUExecutionProvider"])
            self.kind = kind
        names = ["mixture"] if separate else ["input_features", "cached_embeds", "attention_mask"]
        outputs = ["sources"] if separate else ["logits", "chunk_embeds", "silence_embeds"]
        values = {name: np.frombuffer(base64.b64decode(item["data"]),
                  dtype="<i8" if name == "attention_mask" else "<f4").reshape(item["dims"])
                  for name, item in zip(names, inputs, strict=True)}
        return [dict(dims=value.shape, data=base64.b64encode(value.tobytes()).decode())
                for value in self.session.run(outputs, values)]


def exchange(child, opening, decoder, voices, checkpoint, check):
    import numpy as np

    # One private pipe in each direction. Respond in order even when ASR and
    # diarization are both outstanding. Do not put audio in argv, logs or JSON
    # on disk. Only the signed Node worker reads the temporary PCM file.
    metadata = {}
    result = None
    for line in child.stdout:
        check()
        message = json.loads(line)
        kind = message["kind"]
        if kind == "open":
            response = opening
        elif kind == "checkpoint":
            checkpoint(message, metadata)
            metadata = {}
            response = {}
        elif kind == "speech":
            samples = np.frombuffer(base64.b64decode(message["samples"]), dtype="<f4")
            prediction = decoder(samples)
            metadata = {k: prediction[k] for k in ("detectedLanguage", "languageProbability") if k in prediction}
            response = {"result": prediction}
        elif kind in ("diarize", "separate"):
            try:
                response = {"result": voices.run(kind, message["inputs"])}
            except Exception:
                # Let the common coordinator finish raw ASR before returning
                # the speaker error. No inference details leave this process.
                response = {"error": "AUDIO_DIARIZATION_FAILED"}
        elif kind in ("result", "failure"):
            result = message
            response = {}
        else:
            raise RuntimeError("AUDIO_ENGINE_PROTOCOL_FAILED")
        child.stdin.write(json.dumps(response, separators=(",", ":")).encode() + b"\n")
        child.stdin.flush()
    check()
    if child.wait() or not result or result["kind"] != "result":
        raise RuntimeError("AUDIO_DIARIZATION_FAILED" if opening["speakers"] else "AUDIO_TRANSCRIPTION_FAILED")
    return result


def run(directory, node, command, state, save, publish, decoder, speaker_dir, check, watch):
    # Both workers need random access to exactly the same samples. Decode
    # once into private storage and close every handle before Windows cleanup.
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        path = Path(folder) / "input.pcm"
        options = dict(stderr=subprocess.DEVNULL, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
        with path.open("xb") as pcm, subprocess.Popen(command, stdout=pcm, **options) as child:
            with watch(child):
                code = child.wait()
                check()
                if code:
                    raise RuntimeError("AUDIO_DECODE_FAILED")
        total = path.stat().st_size // 2
        if state["processedSamples"] > total:
            raise RuntimeError("AUDIO_RESUME_BOUNDARY_MISMATCH")
        if not total:
            raise RuntimeError("AUDIO_DECODE_FAILED")
        state.update(state="diarizing" if state.get("transcriptionComplete") else "transcribing", totalSeconds=total/16000)
        save()
        config = {}
        if speaker_dir:
            for name in ("config.json", "processor_config.json"):
                config[name] = base64.b64encode((speaker_dir / name).read_bytes()).decode()
        cues = [dict(start=s["startSample"] // 16, end=s["endSample"] // 16, speaker=None, text=s["text"])
                for s in state["segments"]]
        words = [word for s in state["segments"] for word in s.get("words", [])]
        opening = dict(path=str(path), config=config, speakers=bool(speaker_dir),
                       resume=dict(offset=state["processedSamples"], cues=cues, words=words))
        started = time.monotonic()

        def checkpoint(block, metadata):
            nonlocal started
            check()
            for cue in block["cues"]:
                segment = dict(index=len(state["segments"]), startSample=cue["start"] * 16,
                               endSample=cue["end"] * 16, text=cue["text"], **metadata)
                if speaker_dir:
                    segment["words"] = block["words"]
                state["segments"].append(segment)
            # The cursor includes silent samples outside the timed cues.
            # Persist both atomically before acknowledging the worker.
            state["processedSamples"] = block["end"]
            state["processingSeconds"] = state.get("processingSeconds", 0) + time.monotonic() - started
            started = time.monotonic()
            if speaker_dir and block["end"] == total and state["segments"]:
                state.update(state="diarizing", transcriptionComplete=True)
            publish()
            save()

        with subprocess.Popen([node, str(Path(__file__).with_name("adapter.mjs"))],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, **options) as child:
            with watch(child):
                return exchange(child, opening, decoder, Voices(speaker_dir), checkpoint, check)
