import { registerInstructionGuideContract } from "../../tools/instruction-guide-contract.mjs";
registerInstructionGuideContract(new URL("../", import.meta.url));
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { buildRuntimePackage } from "../../tools/build-runtime-package.mjs";
import { assertPackagedRefusals } from "../../../scripts/test-support/packaged-refusals.mjs";

const repositoryRoot = new URL("../../../", import.meta.url);
// Keep corpus assembly provider-owned. The public template and the backend
// materialization must deliver the same complete reviewed instruction corpus.
// The shared artifact contract above independently verifies the original hashes.
const skillRoot = new URL("../", import.meta.url);
const guideMap = JSON.parse(await readFile(new URL("scripts/instruction-guides/map.json", skillRoot), "utf8"));
const guideParts = await Promise.all(guideMap.sections.map(async section =>
  await readFile(new URL(`scripts/instruction-guides/${section.file}`, skillRoot), "utf8") + (section.sourceSuffix ?? "")));
const mainInstructions = await readFile(new URL("SKILL.md", skillRoot), "utf8");
const [
  connectionDocs,
  skillInstructions,
  releaseSource,
  runtimeSource,
] = await Promise.all([
  readFile(new URL("docs/telegram-mtproto-message-workflows.md", repositoryRoot), "utf8"),
  guideParts.join("") + "\n" + mainInstructions,
  readFile(new URL("platform-skills/telegram-mtproto/release.json", repositoryRoot), "utf8"),
  readFile(new URL("platform-skills/telegram-mtproto/scripts/trelio-telegram.py", repositoryRoot), "utf8"),
]);
const releaseManifest = JSON.parse(releaseSource);

test("packaged Telegram template diagnoses malformed references before credential resolution", t => {
  // Проверяем код в собранном CLI без учётных данных и без подмены провайдера.
  // Парсер не должен напечатать значение аргумента или перейти к авторизации.
  assertPackagedRefusals(t, skillRoot, [
    [["read-reference", "--message-id", "PRIVATE_CANARY"], "SKILL_ARGUMENTS_INVALID"],
    // The isolated template has neither the cached interpreter nor a session.
    // A valid read must fail at the dependency check without initiating login.
    [["read", "--chat", "PRIVATE_CANARY"], "SKILL_DEPENDENCY_MISSING"],
    [["policy", "show"], "SKILL_HOST_CONTEXT_INVALID"],
  ], scenarios => {
    // Устаревшая матрица соседнего релиза не доказывает исправность этого
    // шаблона даже при совпадении всех восьми кодов и структуры ответа.
    scenarios.access_denied.versions.skill = "0.0.1";
  });
});

test("packaged Telegram bootstrap resolves both exact dependency locks from its entrypoint", async () => {
  const built = buildRuntimePackage(fileURLToPath(skillRoot), {
    environment: { TRELIO_TELEGRAM_APP_CREDENTIAL_JSON: JSON.stringify({ api_id: "12345", api_hash: "a".repeat(32) }) },
  });
  const directory = await mkdtemp(join(tmpdir(), "telegram-bootstrap-contract-"));
  try {
    const artifact = JSON.parse(built.packageBytes);
    for (const file of artifact.files) {
      const target = join(directory, file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(file.contentBase64, "base64"));
    }
    // Keep the actual packaged entrypoint and pip argv. The stand-in pip
    // reads the shipped locks without downloading or installing anything.
    const driver = `
import pathlib, runpy, subprocess, sys
entrypoint = pathlib.Path(sys.argv[1])
runtime = runpy.run_path(str(entrypoint))
locks = []
def run(argv, **kwargs):
    lock = pathlib.Path(argv[argv.index("--requirement") + 1])
    assert lock.read_bytes()
    locks.append(lock.name)
    return subprocess.CompletedProcess(argv, 0, "", "")
runtime["install_runtime_dependencies"](pathlib.Path(sys.executable), run=run)
assert locks == ["runtime-build-constraints.txt", "runtime-requirements.txt"]
`;
    execFileSync(process.platform === "win32" ? "python" : "python3", [
      "-I", "-B", "-c", driver, join(directory, releaseManifest.runtime.entrypoint.path),
    ], { cwd: directory, timeout: 15_000 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Telegram MTProto release preserves privacy, search, scheduled-message, edit and Markdown contracts", async () => {
  assert.match(skillInstructions, /members --chat ID_OR_USERNAME/u);
  for (const source of [skillInstructions, connectionDocs]) {
    for (const command of ["channel-stats", "send-album", "forward", "commentsCount", "groupedId", "TELEGRAM_BULK_DELIVERY_UNKNOWN", "topic-send", "poll-create", "poll-vote", "join-request", "message-stats", "TELEGRAM_ACTION_OUTCOME_UNKNOWN", "draft-save", "draft-clear", "invite-edit", "invite-revoke", "topic-create", "topic-rename", "topic-close", "topic-reopen", "edit-media", "group-create", "member-add", "channel-create", "channel-create-status", "--silent", "--no-link-preview", "chat-info", "send-as", "delete --chat", "--scope", "from_id"]) {
      assert.ok(source.includes(command), `Missing delivered channel contract: ${command}`);
    }
  }
  for (const source of [skillInstructions, connectionDocs]) {
    assert.match(source, /audience-count --chat ID_OR_USERNAME/u);
    assert.match(source, /countSource/u);
    assert.match(source, /observedAt/u);
    assert.match(source, /count=null/u);
  }
  // Generic product policy belongs to Trelio. Public provider tests bind the
  // delivered instruction and provider workflow, without importing a private
  // product document or weakening the runtime/manifest assertions below.
  for (const source of [skillInstructions]) {
    assert.match(source, /audience=members/u);
    assert.match(source, /audience=subscribers/u);
    assert.match(source, /providerMayLimitResults/u);
    assert.match(source, /Phone|телефон/iu);
    assert.match(source, /access_hash|access hash/iu);
  }

  assert.match(skillInstructions, /`--limit 1\.\.200`/u);
  assert.match(skillInstructions, /не обходи отказ через Telegram Web\/UI/u);
  for (const source of [skillInstructions]) {
    assert.match(source, /search --global|`--global`/u);
    assert.match(source, /nextCursor|`--cursor`/u);
    assert.match(source, /--context|contextCoverage/u);
    assert.match(source, /secret\s+chats/iu);
    assert.match(source, /coverage/u);
    assert.match(source, /complete/u);
  }
  for (const source of [skillInstructions]) {
    assert.match(source, /edit --chat|`edit`/u);
    assert.match(source, /собствен|own outgoing/iu);
    assert.match(source, /--dry-run/u);
    assert.match(source, /--approval-hash/u);
    assert.match(source, /Telegram Markdown|Telethon(?: parse mode)? `md`/u);
    assert.match(source, /HTML/iu);
    assert.match(source, /\[.*\]\(https:\/\//u);
  }
  for (const source of [skillInstructions]) {
    assert.match(source, /scheduled --chat|`scheduled`/u);
    assert.match(source, /--schedule-at/u);
    assert.match(source, /RFC ?3339/u);
    assert.match(source, /60 секунд|60 seconds/u);
    assert.match(source, /scheduled queue|scheduled-queue|очеред/u);
    assert.match(source, /Telegram Web fallback|Telegram Web/u);
  }
  assert.match(runtimeSource, /scheduled=True/u);
  for (const source of [skillInstructions, connectionDocs]) {
    assert.match(source, /--archive-scope/u);
    assert.match(source, /verificationComplete/u);
    assert.match(source, /attachmentsContentRead/u);
    assert.match(source, /snapshotAtomic/u);
  }
  assert.match(runtimeSource, /MESSAGE_WORKFLOW_VERSION = "2\.5\.2"/u);
  for (const source of [skillInstructions, connectionDocs]) {
    assert.match(source, /reactions/u);
    assert.match(source, /recentComplete=false/u);
    assert.match(source, /chosenOrder/u);
  }
  assert.match(connectionDocs, /--context/u);
  assert.match(connectionDocs, /--approval-hash/u);
  assert.match(connectionDocs, /schedule-at/u);
  assert.match(connectionDocs, /providerMayLimitResults/u);
  assert.match(runtimeSource, /MIN_SCHEDULE_LEAD_SECONDS = 60/u);
  assert.match(runtimeSource, /"scheduled"/u);
  assert.match(runtimeSource, /"--schedule-at"/u);
  for (const source of [skillInstructions, connectionDocs]) {
    assert.match(source, /`views`/u);
    assert.match(source, /views=null|`null`/u);
  }
  for (const source of [skillInstructions, connectionDocs]) {
    for (const field of ["users.getFullUser", "aboutStatus", "not_returned", "access_denied", "personalChannel", "usernames", "profile-details", "profileDetails", "--field phone", "--field birthday"]) {
      assert.ok(source.includes(field), `Missing delivered Telegram profile contract: ${field}`);
    }
  }
  assert.equal(releaseManifest.release.version, "2.24.1");
  // Publication binds this reviewed source summary to the immutable release;
  // the catalog title/description must not become an inferred routing fallback.
  assert.match(releaseManifest.release.routingSummary, /^[\x20-\x7e]{12,180}$/u);
  assert.match(releaseManifest.release.routingSummary, /Telegram messages, files, and chats/u);
  assert.equal(Object.hasOwn(releaseManifest.release, "state"), false);
  // Catalog and executable versions advance independently. The common host's
  // original-audio admission starts at runtime 2.17.0.
  assert.equal(releaseManifest.runtime.version, "2.25.1");
  for (const source of [skillInstructions, connectionDocs]) {
    assert.match(source, /send --confirm --delivery-id UUID/u);
    assert.match(source, /deliveryReceipt/u);
    assert.match(source, /sendStage=upload_file/u);
    assert.match(source, /schedule_after_upload/u);
  }
  assert.ok(releaseManifest.runtime.files.some(file => file.path === "attachment_tools.py"));
  for (const source of [skillInstructions, connectionDocs]) {
    for (const option of ["--video-quality", "--as-file", "1080p60", "4k60", "videoWidth", "videoHeight", "videoDuration"]) {
      assert.ok(source.includes(option), `Missing Telegram attachment contract: ${option}`);
    }
  }
  assert.ok(releaseManifest.runtime.files.some(file => file.path === "conversation_tools.py"));
  assert.ok(releaseManifest.runtime.files.some(file => file.path === "channel_setup.py"));
  for (const source of [skillInstructions, connectionDocs]) {
    for (const feature of ["--quote-text", "--quote-offset", "send-series", "chat-settings", "archive --chat", "unmute", "muteInherited", "TELEGRAM_SERIES_DELIVERY_UNKNOWN", "confirmedParts", "uncertainPart", "notAttemptedParts"]) {
      assert.ok(source.includes(feature), `Missing conversation contract: ${feature}`);
    }
  }
  assert.ok(releaseManifest.runtime.files.some(file => file.path === "inbox_tools.py"));
  assert.equal(releaseManifest.runtime.minimumHostVersion, "3.35.0");
  assert.deepEqual(
    releaseManifest.connection.configFields.map((field) => field.key),
    [],
  );
  assert.deepEqual(releaseManifest.connection.deprecatedConfigKeys, ["apiId", "allowAutonomous"]);
  assert.deepEqual(releaseManifest.connection.secretFields, []);
  assert.deepEqual(releaseManifest.runtime.capabilities, ["local-session", "network", "local-accounts-v1"]);
  const identityDeclarations = releaseManifest.runtime.files.filter(file => file.path === 'telegram-app-credentials.json');
  assert.equal(identityDeclarations.length, 1);
  assert.deepEqual(identityDeclarations[0], {
    sourceEnvironment: "TRELIO_TELEGRAM_APP_CREDENTIAL_JSON",
    releaseInputExposure: "package-recipient",
    backendBinding: "telegram_application_identity_v1",
    path: "telegram-app-credentials.json",
    mode: 420,
  });
  assert.match(skillInstructions, /входят в exact\s+подписанный runtime package/u);
  assert.match(skillInstructions, /может извлечь пару/u);
  assert.match(skillInstructions, /runtimeExecution\.localAction/u);
  assert.match(skillInstructions, /parameters\.arguments/u);
  assert.match(skillInstructions, /legacy-ответ[^.]+не содержит `localAction`/u);
  assert.match(skillInstructions, /без shell/u);
  assert.doesNotMatch(skillInstructions, /approval_policy|ask-for-approval|on-request/u);
  assert.match(skillInstructions, /Managed credential checkout и активный Agent Run[^.]+не нужны/u);
  assert.match(skillInstructions, /Не добавляй `--company-id`, `--member-id`/u);
  assert.doesNotMatch(skillInstructions, /prepare_agent_skill_managed_credential_checkout/u);
  assert.doesNotMatch(skillInstructions, /TRELIO_TELEGRAM_APP_CREDENTIAL_JSON/u);
  assert.doesNotMatch(skillInstructions, /prepare_agent_secret_checkout/u);
  assert.doesNotMatch(runtimeSource, /TRELIO_TELEGRAM_APP_CREDENTIAL_JSON/u);
  assert.doesNotMatch(runtimeSource, /TRELIO_TELEGRAM_API_(?:ID|HASH)/u);
  assert.match(runtimeSource, /TELEGRAM_CHAT_RESOLUTION_FAILED/u);
  assert.match(runtimeSource, /doNotGuessPeerPrefix/u);
  assert.match(skillInstructions, /TELEGRAM_CHAT_RESOLUTION_FAILED/u);
  assert.match(skillInstructions, /TELEGRAM_WINDOWS_NATIVE_FAILURE/u);
  assert.match(connectionDocs, /TELEGRAM_WINDOWS_NATIVE_FAILURE/u);
  assert.match(skillInstructions, /Не добавляй и не удаляй\s+`-` \/ `-100`/u);
  for (const hostField of [
    "TRELIO_SKILL_COMPANY_ID",
    "TRELIO_SKILL_MEMBER_ID",
    "TRELIO_SKILL_CONNECTION_ID",
    "TRELIO_SKILL_CONNECTION_CONFIG_JSON",
  ]) {
    assert.match(runtimeSource, new RegExp(hostField, "u"));
  }
});

test("Telegram package embeds only the declared distributable release input", () => {
  const distributableInput = JSON.stringify({
    api_id: "12345",
    api_hash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  const result = buildRuntimePackage(
    fileURLToPath(new URL("../", import.meta.url)),
    { environment: { TRELIO_TELEGRAM_APP_CREDENTIAL_JSON: distributableInput } },
  );
  const runtimePackage = JSON.parse(result.packageBytes.toString("utf8"));
  const credentialFile = runtimePackage.files.find(
    (file) => file.path === "telegram-app-credentials.json",
  );

  assert.ok(credentialFile);
  assert.equal(
    Buffer.from(credentialFile.contentBase64, "base64").toString("utf8"),
    distributableInput,
  );
  assert.equal(runtimePackage.files.length, releaseManifest.runtime.files.length + 1);
  assert.ok(runtimePackage.files.some(file => file.path === 'trelio-diagnostics.json'));
  assert.deepEqual(runtimePackage.capabilities, ["local-session", "network", "local-accounts-v1"]);
  // Assembly injects a distributable Telegram identity. The passive protocol
  // declaration must survive that step unchanged for every compatible release.
  const marker = runtimePackage.files.find(file => file.path === "trelio-subscription.json");
  assert.ok(marker);
  assert.equal(marker.mode, 420);
  assert.deepEqual(JSON.parse(Buffer.from(marker.contentBase64, "base64")),
    { schemaVersion: 1, skillId: "telegram-mtproto", protocol: "trelio-passive-messages/v1" });
  const template = buildRuntimePackage(fileURLToPath(skillRoot), { templateReleaseInputs: true, environment: {} });
  assert.deepEqual(JSON.parse(template.packageBytes).files.find(file => file.path === marker.path), marker);
  assert.match(mainInstructions, /hostSubscription\.helpArguments/u);
  // The host rejects an account selector on a static guide request. Check the
  // catalogue's first instructions, since the agent cannot read the packaged
  // pages before it makes this call.
  assert.match(mainInstructions, /вызови `guides` без указания аккаунта/u);
  assert.doesNotMatch(mainInstructions, /`guides\s+--local-account\b/u);
  const guideDeclaration = runtimePackage.files.find(file => file.path === "trelio-instruction-guides.json");
  assert.ok(guideDeclaration, "guides must be declared in the signed package");
  const expectedGuides = guideMap.sections.map(section => `instruction-guides/${section.file}`);
  assert.deepEqual(JSON.parse(Buffer.from(guideDeclaration.contentBase64, "base64").toString("utf8")),
    { schemaVersion: 1, files: expectedGuides });
  for (const guidePath of expectedGuides) {
    const guide = runtimePackage.files.find(file => file.path === guidePath);
    assert.ok(guide, guidePath);
    assert.equal(guide.mode, 420);
    assert.ok(Buffer.from(guide.contentBase64, "base64").length <= 16 * 1024, guidePath);
  }
});


test('Telegram declares its indivisible protocol session to the common runtime queue', () => {
  assert.equal(releaseManifest.runtime.minimumHostVersion, '3.35.0');
  const marker = releaseManifest.runtime.files.find(file => file.path === 'trelio-execution-resource.json');
  assert.ok(marker);
  assert.equal(marker.mode, 420);
});
