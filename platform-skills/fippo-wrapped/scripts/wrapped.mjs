import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mountWrapped, wrappedCss } from "./renderer.mjs";

const MAX_INPUT_BYTES = 128 * 1024;
const invalid = () => Object.assign(new Error("WRAPPED_INPUT_INVALID"), { code: "WRAPPED_INPUT_INVALID" });
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const label = (value, { optional = false } = {}) => {
  if (typeof value !== "string" || value.length > 255 || (!optional && !value.trim())) throw invalid();
  return value.trim();
};

const dateKey = (value, year) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || !value.startsWith(`${year}-`)) {
    throw invalid();
  }
  const instant = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== value) throw invalid();
  return value;
};

const sum = numbers => numbers.reduce((total, value) => total + value, 0);

// Enumerate the only fields the offline HTML needs. IDs, task and comment
// bodies, links, provider markers and extra properties never enter the file.
export function normalizeReport(input) {
  if (!record(input) || !record(input.company) || !record(input.counts)) throw invalid();
  const year = input.year;
  if (!Number.isInteger(year) || year < 1900 || year > 9998) throw invalid();
  const through = dateKey(input.through, year);
  const timeZone = label(input.timeZone);
  try {
    new Intl.DateTimeFormat("ru", { timeZone });
  } catch {
    throw invalid();
  }
  if (!["company-history", "visible-task-feed", "partial-task-feed"].includes(input.coverage)) throw invalid();
  const counts = Object.fromEntries(
    ["runs", "tasksWithRuns", "created", "comments"].map(key => {
      if (!nonnegative(input.counts[key])) throw invalid();
      return [key, input.counts[key]];
    }),
  );
  if (!Array.isArray(input.runDays) || input.runDays.length > 366 || counts.tasksWithRuns > counts.runs) throw invalid();
  const days = new Map();
  for (const pair of input.runDays) {
    if (!Array.isArray(pair) || pair.length !== 2) throw invalid();
    const [day, value] = pair;
    dateKey(day, year);
    if (day > through || days.has(day) || !nonnegative(value) || value === 0) throw invalid();
    days.set(day, value);
  }
  if (!Array.isArray(input.hours) || input.hours.length !== 24 || !input.hours.every(nonnegative)
      || sum(input.hours) !== counts.runs || sum([...days.values()]) !== counts.runs) throw invalid();
  if (!Array.isArray(input.top) || input.top.length > 5) throw invalid();
  const top = input.top.map(project => {
    if (!record(project) || !nonnegative(project.count) || project.count === 0) throw invalid();
    return { name: label(project.name), count: project.count };
  }).sort((a, b) => b.count - a.count);
  if (sum(top.map(project => project.count)) > counts.runs) throw invalid();
  return {
    company: { name: label(input.company.name) },
    name: label(input.name ?? "", { optional: true }),
    year, through, timeZone, counts, top, coverage: input.coverage,
    runDays: Array.from(days).sort(([a], [b]) => a.localeCompare(b)),
    hours: [...input.hours],
  };
}

export function wrappedDocument(report, mascotData) {
  // A company name is untrusted text, even when received from a first-party
  // API. Escaping "<" protects the script-data boundary without changing the
  // decoded name. No requests can leave the downloaded document.
  const data = JSON.stringify({ report, mascotData }).replaceAll("<", "\\u003c");
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
  <title>Fippo Wrapped</title>
  <style>${wrappedCss}</style>
</head>
<body>
  <section id="wrapped" aria-label="Fippo Wrapped"></section>
  <script type="application/json" id="wrapped-data">${data}</script>
  <script>
    const seed = JSON.parse(document.getElementById("wrapped-data").textContent);
    (${mountWrapped.toString()})(document.getElementById("wrapped"), seed.report, seed.mascotData);
  </script>
</body>
</html>`;
}

export async function build(input) {
  if (!record(input) || typeof input.outputDirectory !== "string" || !isAbsolute(input.outputDirectory)) throw invalid();
  const report = normalizeReport(input.report);
  // The chosen output folder must already exist. A per-report directory gives
  // retries their own file and avoids overwriting a previous report or symlink.
  const directory = resolve(input.outputDirectory);
  if (!(await stat(directory)).isDirectory()) throw invalid();
  const mascot = await readFile(new URL("../assets/fippi.webp", import.meta.url));
  const html = wrappedDocument(report, `data:image/webp;base64,${mascot.toString("base64")}`);
  const destination = await mkdtemp(join(directory, `fippo-wrapped-${report.year}-`));
  const outputPath = join(destination, `fippo-wrapped-${report.year}.html`);
  const staging = join(destination, ".report.tmp");
  try {
    await writeFile(staging, html, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(staging, outputPath);
  } catch (error) {
    // Clean only the new staging path and the directory created for this run.
    await unlink(staging).catch(() => {});
    await rmdir(destination).catch(() => {});
    throw error;
  }
  return { state: "ready", outputPath };
}

async function run(argv, stdin) {
  if (argv.length === 1 && argv[0] === "doctor") return { state: "ready", runtimeVersion: "1.0.0" };
  if (argv.length !== 2 || argv[0] !== "build" || argv[1] !== "--input-stdin") throw invalid();
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > MAX_INPUT_BYTES) throw invalid();
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid();
  }
  return build(input);
}

// macOS может передать /var вместо /private/var в argv. Сверяем реальную
// точку входа, чтобы отказ не превратился в пустой успешный ответ.
if (process.argv[1] && process.argv[1] !== '-' && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await run(process.argv.slice(2), process.stdin)));
  } catch (error) {
    // An OS error can contain a private path. Keep transport output short and
    // leave the report values out of logs even on failure.
    console.log(JSON.stringify(skillFailure({ state: "error", code: error.code === "WRAPPED_INPUT_INVALID"
      ? "WRAPPED_INPUT_INVALID"
      : "WRAPPED_OUTPUT_UNAVAILABLE" }, error)));
    process.exitCode = 1;
  }
}
