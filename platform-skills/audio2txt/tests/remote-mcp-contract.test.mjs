import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const remoteMcp = JSON.parse(readFileSync(new URL("../trelio-remote-mcp.json", import.meta.url), "utf8"));

test("Audio2TXT uses the public server and personal OAuth, with no shared credential", () => {
  assert.equal(remoteMcp.endpoint, "https://audio2txt.ru/mcp");
  assert.equal(remoteMcp.transport, "streamable_http");
  assert.equal(remoteMcp.protocolVersion, "2025-03-26");
  assert.deepEqual(remoteMcp.authentication, {
    type: "oauth2_pkce", clientRegistration: "dynamic", scopes: ["cabinet:read", "cabinet:write"],
  });
  assert.deepEqual(remoteMcp.headers, {});
});

test("Editing stays separate from reading and destructive commands keep their local review", () => {
  assert.equal(remoteMcp.schemaVersion, 5);
  const { mode, readTools, writeTools, confirmationTools } = remoteMcp.toolPolicy;
  assert.equal(mode, "exact_with_selective_confirmation");
  assert.equal(new Set([...readTools, ...writeTools]).size, readTools.length + writeTools.length);
  for (const name of ["list_recordings", "get_transcript", "get_settings", "get_export", "preview_catalogue"]) {
    assert.ok(readTools.includes(name));
  }
  for (const name of ["import_transcript", "edit_transcript", "update_settings", "rename_recording", "set_sharing", "finish_upload", ...confirmationTools]) {
    assert.ok(writeTools.includes(name));
  }
  // An irreversible audio deletion and an application for public release
  // have consequences beyond the reversible, revision-bound text edits.
  assert.deepEqual(confirmationTools, ["delete_audio", "submit_catalogue"]);
});

test("The published conversion keeps timing and anonymous speakers without leaking job metadata", async () => {
  // Exercise the actual user-facing example, so the snippet cannot drift from
  // the two supported JSON formats. Only this tracked source is executable.
  const markdown = readFileSync(new URL("../references/audio2txt.md", import.meta.url), "utf8");
  // Git for Windows can check out SKILL.md with CRLF line endings.
  const code = markdown.replaceAll("\r\n", "\n").split("```js\n")[1].split("\n```")[0];
  const { transcript } = await import("data:text/javascript," + encodeURIComponent("export " + code));
  const raw = { complete: true, sampleRate: 16000, durationSeconds: 1.5006, segments: [
    { startSample: 0, endSample: 12000, text: " " },
    { startSample: 12000, endSample: 24010, text: "Тест", source: "private" },
  ] };
  const labels = { activity: [{}], turns: [
    { startSample: 12000, endSample: 16000, speaker: 1, text: "Раз" },
    { startSample: 16000, endSample: 24010, speaker: null, text: "Два" },
  ] };
  const title = "Проверка";
  const import_id = "a".repeat(32);
  assert.deepEqual(transcript(raw, labels, title, import_id), {
    import_id, title, duration_ms: 1501, speaker_names: {s1: "Говорящий 1"},
    cues: [
      { start_ms: 750, end_ms: 1000, speaker: "s1", text: "Раз" },
      { start_ms: 1000, end_ms: 1501, speaker: null, text: "Два" },
    ],
  });
  assert.deepEqual(transcript(raw, null, title, import_id), {
    import_id, title, duration_ms: 1501, speaker_names: {},
    cues: [{ start_ms: 750, end_ms: 1501, speaker: null, text: "Тест" }],
  });
  assert.throws(() => transcript({ ...raw, complete: false }, labels, title, import_id));
  assert.throws(() => transcript({ ...raw, segments: [] }, null, title, import_id));
});

import { realpathSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildRuntimePackage } from "../../tools/build-runtime-package.mjs";

test("An isolated Audio2TXT package runs without another skill or an OAuth session", async t => {
  // Reconstruct the exact .skillpkg under an unrelated temp directory. Importing
  // scripts from the source tree could mask missing files or sibling imports.
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "audio2txt-package-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const built = buildRuntimePackage(fileURLToPath(new URL("../", import.meta.url)));
  const pkg = JSON.parse(built.packageBytes);
  assert.equal(pkg.skill.id, "audio2txt");
  for (const file of pkg.files) {
    const target = path.join(root, "package", file.path);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(file.contentBase64, "base64"));
  }
  const entry = path.join(root, "package", pkg.entrypoint.path);
  const { run } = await import(pathToFileURL(entry).href);
  const empty = {root: path.join(root, "fresh")};
  assert.equal((await run(["guides"], empty)).guides.length, 4);
  // Локальный движок не должен принимать старые поля словаря даже
  // при включённом доступе к кабинету. Проверяем собранный пакет.
  await assert.rejects(run(["start", "--hints", "термин"], empty), /AUDIO_ARGUMENTS_INVALID/u);
  const doctor = await run(["doctor"], empty);
  assert.equal(doctor.ready, false);
  assert.equal(doctor.runtimeVersion, pkg.skill.runtimeVersion);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, "package", "trelio-remote-mcp.json"))), remoteMcp);

  // Optional native smoke uses an existing local model cache and a public
  // speech sample. CI's offline package check never fetches personal material.
  if (!process.env.AUDIO2TXT_TEST_SAMPLE) return;
  const output = path.join(root, "result");
  const start = await run(["start", "--input", process.env.AUDIO2TXT_TEST_SAMPLE,
    "--output-dir", output, "--language", "ru"]);
  assert.equal(start.state, "queued");
  let status;
  const deadline = Date.now() + 120000;
  do {
    await delay(500);
    status = await run(["status", "--job-dir", output]);
  } while (["queued", "validating", "loading", "transcribing", "diarizing"].includes(status.state)
    && Date.now() < deadline);
  assert.equal(status.state, "completed", JSON.stringify(status));
  assert.equal(status.files.length, 3);
  assert.match(readFileSync(status.files[0], "utf8"), /[а-я]{4}/iu);
  assert.ok(JSON.parse(readFileSync(status.diarization.files[1])).turns.length);
});
