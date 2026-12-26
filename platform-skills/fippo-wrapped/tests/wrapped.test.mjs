import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { normalizeReport, wrappedDocument } from "../scripts/wrapped.mjs";

const runtime = fileURLToPath(new URL("../scripts/wrapped.mjs", import.meta.url));

const report = () => ({
  company: { name: "Компания </script><script>window.injected = true</script>", slug: "non-exported" },
  name: "Тестовый участник",
  year: 2024,
  timeZone: "Europe/Moscow",
  through: "2024-12-31",
  coverage: "visible-task-feed",
  runDays: [["2024-03-08", 2], ["2024-02-29", 1]],
  hours: Array.from({ length: 24 }, (_, hour) => hour === 11 ? 2 : hour === 1 ? 1 : 0),
  top: [{ name: "Проект", count: 2 }],
  counts: { runs: 3, tasksWithRuns: 1, created: 3, comments: 4, extra: "non-exported" },
  privateText: "non-exported",
});

test("export keeps exact personal totals and emits no source identity fields or executable HTML from data", () => {
  const clean = normalizeReport(report());
  assert.deepEqual(clean.runDays, [["2024-02-29", 1], ["2024-03-08", 2]]);
  assert.equal(clean.company.slug, undefined);
  assert.equal(clean.counts.extra, undefined);
  const html = wrappedDocument(clean, "data:image/webp;base64,abc");
  assert.doesNotMatch(html, /non-exported|<script>window.injected/u);
  const data = /<script type="application\/json" id="wrapped-data">(.*?)<\/script>/u.exec(html)?.[1];
  assert.ok(data);
  assert.deepEqual(JSON.parse(data).report, clean);
  assert.match(html, /default-src 'none'/u);
  assert.match(html, /Комментариев опубликовано/u);
  assert.match(html, /Дни с Fippo/u);
  assert.match(html, /Часть доступных событий задач/u);
});

test("report rejects duplicate or out-of-period buckets and contradictory totals", () => {
  assert.throws(() => normalizeReport({ ...report(), through: "2024-02-30" }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), through: "2024-02-29" }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), runDays: [["2024-02-29", 1], ["2024-02-29", 2]] }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), hours: Array(24).fill(0) }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), counts: { ...report().counts, tasksWithRuns: 4 } }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), top: [{ name: "Проект", count: 4 }] }), /WRAPPED_INPUT_INVALID/u);
  assert.throws(() => normalizeReport({ ...report(), coverage: "unknown" }), /WRAPPED_INPUT_INVALID/u);
});

test("a successful empty read can produce an honest zero-activity report", () => {
  const input = {
    ...report(),
    coverage: "partial-task-feed",
    name: "",
    runDays: [],
    hours: Array(24).fill(0),
    top: [],
    counts: { runs: 0, tasksWithRuns: 0, created: 0, comments: 0 },
  };
  assert.deepEqual(normalizeReport(input).counts, input.counts);
  assert.match(wrappedDocument(normalizeReport(input), "data:image/webp;base64,abc"), /Нет запусков/u);
});

test("the signed stdin command writes portable files without replacing a previous report", async t => {
  const root = await mkdtemp(join(tmpdir(), "wrapped-fixture-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const payload = JSON.stringify({ outputDirectory: root, report: report() });
  const invoke = () => spawnSync(process.execPath, [runtime, "build", "--input-stdin"], { input: payload, encoding: "utf8" });
  const first = invoke();
  const second = invoke();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  const before = JSON.parse(first.stdout);
  const after = JSON.parse(second.stdout);
  assert.equal(before.state, "ready");
  assert.equal(after.state, "ready");
  assert.notEqual(before.outputPath, after.outputPath);
  const oldBytes = await readFile(before.outputPath, "utf8");
  assert.equal(oldBytes, await readFile(after.outputPath, "utf8"));
  assert.match(oldBytes, /data:image\/webp;base64,[a-z0-9+/]+/iu);
  assert.doesNotMatch(first.stdout, /Тестовый участник|non-exported/u);
  const unsupported = spawnSync(process.execPath, [runtime, "build"], { input: payload, encoding: "utf8" });
  assert.equal(unsupported.status, 1);
  const { diagnostic, ...body } = JSON.parse(unsupported.stdout);
  assert.deepEqual(body, { ok: false, state: "error", code: "WRAPPED_INPUT_INVALID" });
  assert.equal(diagnostic.code, body.code);
  assert.equal(diagnostic.stage, "preflight");
  assert.doesNotMatch(unsupported.stdout, /Тестовый участник|non-exported/u);
});
