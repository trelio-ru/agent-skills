"""Real subprocess/decoder tests with synthetic PCM, never personal recordings."""
from pathlib import Path
import array
import importlib.util
import io
import json
import math
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import uuid
import wave

ENGINE = Path(__file__).resolve().parents[1] / "engine"
sys.path.insert(0, str(ENGINE))
from diarization import speaker_turns

spec = importlib.util.spec_from_file_location("audio_worker", ENGINE / "worker.py")
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


class WorkerTests(unittest.TestCase):
    def test_first_word_after_sentence_attaches_to_right_without_swallowing_answers(self):
        def make(start, end, text):
            start, end = start * 16, end * 16
            return {"startSample": start, "endSample": end, "text": text,
                    "words": [{"startSample": 0, "endSample": end - start, "text": text}]}

        def voice(segment, speaker):
            return {**segment, "speaker": speaker}

        left = make(5000, 16160, "«Договорились.»")
        right = make(16760, 20840, "прямо здесь.")
        reply = make(21000, 21320, "Угу,")
        activity = [voice(left, 1), voice(right, 1), voice(reply, 2)]
        for prefix in ("Вот", "Тогда"):
            word = make(16600, 16640, prefix)
            segments = [left, word, right, reply]
            turns = speaker_turns(segments, activity)
            self.assertEqual([(t["speaker"], t["text"]) for t in turns],
                             [(1, left["text"]), (1, prefix + " прямо здесь."), (2, "Угу,")])
            self.assertEqual(turns[1]["startSample"], word["startSample"])
            self.assertEqual(turns[1]["endSample"], right["endSample"])
            self.assertEqual(word["text"], prefix)
        word = make(16600, 16640, "Вот")
        for middle, active in (
            (make(16600, 16640, "Угу"), activity),
            (word, activity + [voice(word, 1), voice(word, 2)]),
            ({**word, "words": []}, activity),
        ):
            self.assertEqual([turn["speaker"] for turn in speaker_turns([left, middle, right, reply], active)],
                             [1, None, 1, 2])

    def test_speakers_keep_raw_words_during_overlap_and_missing_alignment(self):
        segments = [{"startSample": 0, "endSample": 500, "text": "Есть 42 ответа.", "words": [
            worker.word_span("Есть", 20 / worker.RATE, 100 / worker.RATE),
            worker.word_span("42", 200 / worker.RATE, 300 / worker.RATE),
            worker.word_span("ответа.", 360 / worker.RATE, 450 / worker.RATE),
        ]}, {"startSample": 500, "endSample": 900, "text": "спасибо", "words": []}]
        turns = speaker_turns(segments, [
            {"startSample": 0, "endSample": 310, "speaker": 1},
            {"startSample": 190, "endSample": 470, "speaker": 2},
        ])
        self.assertEqual([(t["speaker"], t["text"]) for t in turns], [
            (1, "Есть"), (None, "42"), (2, "ответа."), (None, "спасибо"),
        ])

    def test_speaker_at_pause_edge_uses_only_uncontested_voice(self):
        def samples(milliseconds):
            return milliseconds * worker.RATE // 1000

        segments = [{
            "startSample": 0, "endSample": samples(2000), "text": "Реплика.",
            "words": [{"text": "Реплика.", "startSample": samples(300), "endSample": samples(1100)}],
        }]
        first = {"startSample": samples(100), "endSample": samples(620), "speaker": 1}
        later = {"startSample": samples(1400), "endSample": samples(1800), "speaker": 2}
        crossing = {**later, "startSample": samples(1000)}
        brief = {**first, "endSample": samples(330)}
        silence = {**first, "endSample": samples(290)}
        for activity, expected in (
            ([first], 1),
            ([later, first], 1),
            ([crossing, first], None),
            ([brief, later], None),
            ([silence, later], None),
        ):
            with self.subTest(activity=activity):
                self.assertEqual(speaker_turns(segments, activity), [{
                    "startSample": samples(300), "endSample": samples(1100),
                    "speaker": expected, "text": "Реплика.",
                }])

    def test_inference_keeps_small_assistant_computers_responsive(self):
        with mock.patch.object(worker.os, "sched_getaffinity", create=True, side_effect=OSError):
            for cpus, expected in [(None, 1), (1, 1), (2, 1), (3, 2), (32, 4)]:
                with mock.patch.object(worker.os, "cpu_count", return_value=cpus):
                    self.assertEqual(worker.inference_threads(), expected)
        with mock.patch.object(worker.os, "sched_getaffinity", create=True, return_value={1, 3}), \
                mock.patch.object(worker.os, "cpu_count", return_value=32):
            self.assertEqual(worker.inference_threads(), 1, "affinity, not the whole host, limits inference")

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.job = self.root / "результат"
        self.job.mkdir()
        self.source = self.root / "Длинная запись.wav"
        self.pcm = array.array("h", (int(math.sin(i / 27) * 1000) for i in range(65 * worker.RATE))).tobytes()
        with wave.open(str(self.source), "wb") as stream:
            stream.setparams((1, 2, worker.RATE, 0, "NONE", "not compressed"))
            stream.writeframes(self.pcm)
        stat = self.source.stat()
        worker.atomic_json(self.job / "job.json", {"schemaVersion": 1, "model": "v3_rnnt", "state": "queued", "runId": "first",
            "input": str(self.source), "originalSize": stat.st_size, "originalMtimeMs": stat.st_mtime * 1000,
            "segments": [], "processedSamples": 0})

    def tearDown(self):
        self.temporary.cleanup()

    def state(self):
        return json.loads((self.job / "job.json").read_text(encoding="utf-8"))

    def test_segmenter_preserves_every_sample_and_is_bounded(self):
        pieces = list(worker.segment_pcm(io.BytesIO(self.pcm)))
        self.assertEqual(b"".join(pieces), self.pcm)
        self.assertGreater(len(pieces), 2)
        self.assertTrue(all(len(p) <= 23 * worker.RATE * 2 for p in pieces))

    def test_cancel_resume_keeps_exact_cursor_and_unicode_files(self):
        calls = []
        def infer(model, torch, pcm):
            calls.append(pcm)
            if len(calls) == 1:
                worker.atomic_json(self.job / "cancel.json", {"runId": "first"})
            return "Русский текст № 1"
        worker.process_job(self.job, self.root, "first", model_loader=lambda *_: (None, None), infer=infer)
        self.assertEqual(self.state()["state"], "cancelled")
        self.assertEqual(len(self.state()["segments"]), 1)
        self.assertFalse(json.loads((self.job / "transcript.json").read_text(encoding="utf-8"))["complete"])
        worker.process_job(self.job, self.root, "second", resume=True, model_loader=lambda *_: (None, None), infer=infer)
        state = self.state()
        self.assertEqual(state["state"], "completed")
        self.assertEqual(state["processedSamples"], len(self.pcm) // 2)
        self.assertEqual(b"".join(calls), self.pcm)
        self.assertTrue((self.job / "transcript.txt").read_text(encoding="utf-8").startswith("[00:00:00"))
        self.assertIn("Русский текст № 1", (self.job / "transcript.srt").read_text(encoding="utf-8"))
        self.assertTrue(json.loads((self.job / "transcript.json").read_text(encoding="utf-8"))["complete"])

    def test_diarization_failure_keeps_completed_raw_asr_for_retry(self):
        state = self.state()
        model = worker.GIGAAM_V4
        state.update(model=model["model"], modelRevision=model["revision"], language="ru",
                     diarization={key: worker.NEMOTRON[key] for key in ("model", "revision", "runtimeVersion")})
        worker.atomic_json(self.job / "job.json", state)

        def decode(_pcm):
            return {"text": "Слова", "words": [worker.word_span("Слова", 0, 0.5)]}

        with mock.patch.object(worker, "gigaam_v4_decoder", return_value=decode), \
                mock.patch.object(worker, "start_diarizer", side_effect=OSError):
            worker.process_job(self.job, self.root, "first", model_name=model["model"], diarization_root=self.root)
        self.assertEqual(self.state()["errorCode"], "AUDIO_DIARIZATION_FAILED")
        self.assertTrue(self.state()["transcriptionComplete"])
        raw_path = self.job / "transcript.json"
        raw = raw_path.read_bytes()
        self.assertTrue(json.loads(raw)["complete"])
        self.assertFalse((self.job / "transcript.speakers.json").exists())
        diarizer = mock.Mock()
        diarizer.finish.return_value = [{"startSample": 0, "endSample": len(self.pcm) // 2, "speaker": 1}]
        with mock.patch.object(worker, "start_diarizer", return_value=diarizer), \
                mock.patch.object(worker, "gigaam_v4_decoder", side_effect=AssertionError("ASR already complete")):
            worker.process_job(self.job, self.root, "retry", resume=True, model_name=model["model"], diarization_root=self.root)
        self.assertEqual(self.state()["state"], "completed")
        self.assertEqual(raw_path.read_bytes(), raw)
        self.assertEqual(b"".join(call.args[0] for call in diarizer.push.call_args_list), self.pcm)
        self.assertIn("Спикер 1", (self.job / "transcript.speakers.txt").read_text(encoding="utf-8"))

    def test_queued_cancellation_is_not_lost_on_startup(self):
        worker.atomic_json(self.job / "cancel.json", {"runId": "first"})
        called = []
        def load(root, cancelled):
            if cancelled():
                raise worker.Cancelled()
            called.append(True)
            return None, None
        worker.process_job(self.job, self.root, "first", model_loader=load, infer=lambda *_: "unexpected")
        self.assertEqual(self.state()["state"], "cancelled")
        self.assertFalse(called)
        self.assertFalse(self.state()["segments"])

    def test_new_resume_cancellation_survives_startup(self):
        state = self.state()
        state["state"] = "cancelled"
        worker.atomic_json(self.job / "job.json", state)
        worker.atomic_json(self.job / "cancel.json", {"runId": "resumed"})
        called = []
        worker.process_job(self.job, self.root, "resumed", resume=True,
            model_loader=lambda *_: called.append(True), infer=lambda *_: "unexpected")
        self.assertEqual(self.state()["state"], "cancelled")
        self.assertFalse(called)

    def test_changed_source_cannot_resume_or_complete(self):
        state = self.state()
        state.update(state="cancelled", originalSize=0)
        worker.atomic_json(self.job / "job.json", state)
        worker.process_job(self.job, self.root, "next", resume=True, model_loader=lambda *_: (None, None), infer=lambda *_: "unexpected")
        self.assertEqual(self.state()["errorCode"], "AUDIO_SOURCE_CHANGED")
        self.assertEqual(self.state()["state"], "failed")

    def test_corrupt_audio_never_becomes_a_completed_empty_transcript(self):
        self.source.write_bytes(b"not an audio file")
        state = self.state()
        stat = self.source.stat()
        state.update(originalSize=stat.st_size, originalMtimeMs=stat.st_mtime * 1000)
        worker.atomic_json(self.job / "job.json", state)
        worker.process_job(self.job, self.root, "first", model_loader=lambda *_: (None, None), infer=lambda *_: "unexpected")
        self.assertEqual(self.state()["errorCode"], "AUDIO_DECODE_FAILED")
        self.assertEqual(self.state()["state"], "failed")

    def test_model_integrity_is_checked_before_loading_pickle(self):
        with self.assertRaisesRegex(RuntimeError, "AUDIO_MODEL_INTEGRITY_FAILED"):
            worker.load_model(self.root, lambda: False)

    def test_output_files_preserve_raw_words_numbers_and_missing_punctuation(self):
        state = self.state()
        raw = "он не вернул 3 000 рублей и не ответил"
        state.update(state="completed", processedSamples=16000,
            segments=[{"index": 0, "startSample": 0, "endSample": 16000, "text": raw}])
        worker.write_outputs(self.job, state)
        output = json.loads((self.job / "transcript.json").read_text(encoding="utf-8"))
        self.assertEqual(output["segments"][0]["text"], raw)
        self.assertEqual((self.job / "transcript.txt").read_text(encoding="utf-8").split("\n", 1)[1].strip(), raw)
        self.assertEqual((self.job / "transcript.srt").read_text(encoding="utf-8").splitlines()[2], raw)

    def test_resume_cannot_mix_old_e2e_segments_with_rnnt_or_mutate_the_job(self):
        state = self.state()
        state.update(model="v3_e2e_rnnt", state="cancelled", processedSamples=16000,
            segments=[{"index": 0, "startSample": 0, "endSample": 16000, "text": "Сохранённые слова"}])
        worker.atomic_json(self.job / "job.json", state)
        worker.write_outputs(self.job, state)
        originals = {name: (self.job / name).read_bytes()
            for name in ["job.json", "transcript.json", "transcript.txt", "transcript.srt"]}
        calls = []
        with self.assertRaisesRegex(RuntimeError, "AUDIO_JOB_MODEL_MISMATCH"):
            worker.process_job(self.job, self.root, "new-runtime", resume=True,
                model_loader=lambda *_: calls.append(True), infer=lambda *_: "unexpected")
        self.assertFalse(calls)
        for name, content in originals.items():
            self.assertEqual((self.job / name).read_bytes(), content)

    def test_completed_old_model_is_not_reopened_or_rewritten_by_worker(self):
        state = self.state()
        state.update(model="v3_e2e_rnnt", state="completed")
        worker.atomic_json(self.job / "job.json", state)
        before = (self.job / "job.json").read_bytes()
        calls = []
        worker.process_job(self.job, self.root, "new-runtime", resume=True,
            model_loader=lambda *_: calls.append(True))
        self.assertFalse(calls)
        self.assertEqual((self.job / "job.json").read_bytes(), before)

    def test_same_job_os_lock_is_exclusive_in_a_real_child(self):
        source = "import importlib.util,sys; from pathlib import Path; s=importlib.util.spec_from_file_location('w',sys.argv[1]);w=importlib.util.module_from_spec(s);s.loader.exec_module(w);\nwith w.job_lock(Path(sys.argv[2])): print('unexpected')"
        with worker.job_lock(self.job):
            result = subprocess.run([sys.executable, "-I", "-c", source, str(ENGINE / "worker.py"), str(self.job)], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn(b"unexpected", result.stdout)


if __name__ == "__main__":
    unittest.main()
