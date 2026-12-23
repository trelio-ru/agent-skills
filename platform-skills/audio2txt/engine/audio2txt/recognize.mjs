// Generated from Audio2TXT EngineHost/host.js by sync-engine.py.
export function engine({Worker, request, once}) {
  const assets = "";
  async function recognize(pcm, speakers, meter) {
    const asr = new Worker(assets + "worker-pcm-v3.js");
    const diarizer = speakers ? new Worker(assets + "diarizer/worker-pcm-v3.js", {type: "module"}) : null;
    // Оба обработчика читают один PCM. Учитываем только их счётчики аудио.
    // События загрузки файлов модели тоже содержат loaded и total, но в байтах.
    async function pass(worker, options, key, label) {
      const result = await request(worker, options, data => {
        if (data.label === label) meter.step(key, data);
      });
      meter.completed(key);
      return result;
    }
    try {
      const [draft, activity] = await Promise.all([
        pass(asr, {pcm, diarize: speakers}, "speech", "Распознаю речь"),
        diarizer && pass(diarizer, {pcm, turnsOnly: true}, "voices", "Размечаю говорящих")
          .finally(() => diarizer.terminate()),
      ]);
      if (!draft.document.cues.length) throw new Error("В записи не обнаружена речь.");
      if (!speakers) return draft.document;

      // Nemotron has released its heap. The assembly worker loads Conv-TasNet
      // lazily and transfers only separated PCM to the existing ASR worker.
      // The port carries no samples at all on a recording without overlaps.
      const {port1, port2} = new MessageChannel();
      port1.onmessage = async ({data: samples}) => {
        try {
          const {words} = await request(asr, {samples, diarize: true, returnSamples: false},
            () => {}, [samples.buffer]);
          port1.postMessage({words});
        } catch (error) {
          port1.postMessage({error: error.message});
        }
      };
      try {
        const result = await once("diarizer/worker-pcm-v3.js",
          {type: "separate-overlaps", pcm, words: draft.words, turns: activity.turns, asrPort: port2},
          data => {
            if (data.label === "Разделяю наложения голосов") meter.overlaps(data);
          }, [port2]);
        return result.document;
      } finally {
        port1.close();
      }
    } finally {
      // Also stop a sibling pass if the other one failed or returned no text.
      asr.terminate();
      diarizer?.terminate();
    }
  }
  return recognize;
}
