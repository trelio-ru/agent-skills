import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { selectProviderRegressions } from "./select-provider-regressions.mjs";
import { readProviderRegistrations } from "./provider-ci.mjs";

test("VK Ads native credential regressions run on macOS and Windows alongside Linux fail-closed tests", () => {
  const selection = selectProviderRegressions(["platform-skills/vk-ads/scripts/storage.mjs"]);
  assert.deepEqual(selection.selfHostedSkills, ["vk-ads"]);
  assert.equal(selection.hostedMatrix.include.length, 3);
  assert.ok(selection.hostedMatrix.include.every(row => row.skill === "vk-ads" && row.test_file === "platform-skills/vk-ads/tests/runtime.test.mjs"));
});

test("a MAX-only change selects only MAX across the hosted OS matrix", () => {
  const selection = selectProviderRegressions([
    "platform-skills/max-web/scripts/trelio-max.mjs",
    "platform-skills/max-web/tests/trelio-max.test.mjs",
  ]);

  assert.equal(selection.full, false);
  assert.deepEqual(selection.selfHostedSkills, ["max-web"]);
  assert.deepEqual(
    selection.hostedMatrix.include.map(({ skill, os }) => `${skill}:${os}`),
    [
      "max-web:ubuntu-latest",
      "max-web:macos-latest",
      "max-web:windows-latest",
    ],
  );
  assert.equal(selection.runTelegramContract, false);
  assert.equal(selection.runDodoStats, false);
});

test("several provider changes select their union without unrelated skills", () => {
  const selection = selectProviderRegressions([
    "platform-skills/telegram-mtproto/scripts/trelio-telegram.py",
    "platform-skills/consultant-plus/SKILL.md",
  ]);

  assert.deepEqual(selection.selectedSkills, ["consultant-plus", "telegram-mtproto"]);
  assert.deepEqual(selection.selfHostedSkills, ["consultant-plus", "telegram-mtproto"]);
  assert.equal(selection.hostedMatrix.include.length, 6);
  assert.deepEqual([...new Set(selection.hostedMatrix.include.map(row => row.skill))],
    ["consultant-plus", "telegram-mtproto"]);
  assert.equal(selection.runTelegramContract, true);
  assert.equal(selection.runDodoStats, false);
});

test("a GAS Pravосудие change runs its runtime suite on every hosted OS", () => {
  const selection = selectProviderRegressions([
    "platform-skills/gas-pravosudie/scripts/worker.mjs",
  ]);

  assert.deepEqual(selection.selfHostedSkills, ["gas-pravosudie"]);
  assert.deepEqual(selection.hostedMatrix.include, [
    { os: "ubuntu-latest", skill: "gas-pravosudie", language: "node",
      test_file: "platform-skills/gas-pravosudie/tests/runtime.test.mjs" },
    { os: "macos-latest", skill: "gas-pravosudie", language: "node",
      test_file: "platform-skills/gas-pravosudie/tests/runtime.test.mjs" },
    { os: "windows-latest", skill: "gas-pravosudie", language: "node",
      test_file: "platform-skills/gas-pravosudie/tests/runtime.test.mjs" },
  ]);
});

test("dedicated provider changes stay in their dedicated workflows", () => {
  const selection = selectProviderRegressions([
    "platform-skills/email-imap-smtp/scripts/trelio_email.py",
    "platform-skills/t-bank/tests/runtime.test.mjs",
  ]);

  assert.deepEqual(selection.changedProviderIds, ["email-imap-smtp", "t-bank"]);
  assert.deepEqual(selection.selectedSkills, []);
  assert.deepEqual(selection.selfHostedSkills, []);
  assert.equal(selection.runSourceTests, false);
  assert.equal(selection.hasHostedMatrix, false);
});

test("a general and dedicated provider change do not duplicate the dedicated suite", () => {
  const selection = selectProviderRegressions([
    "platform-skills/max-web/SKILL.md",
    "platform-skills/whatsapp-web/SKILL.md",
  ]);

  assert.deepEqual(selection.changedProviderIds, ["max-web", "whatsapp-web"]);
  assert.deepEqual(selection.selfHostedSkills, ["max-web"]);
  assert.ok(selection.hostedMatrix.include.every(({ skill }) => skill === "max-web"));
});

test("shared tooling and workflow changes retain the full regression gate", () => {
  for (const filePath of [
    "platform-skills/tools/build-runtime-package.mjs",
    ".github/workflows/platform-skill-runtimes.yml",
  ]) {
    const selection = selectProviderRegressions([filePath]);
    assert.equal(selection.full, true, filePath);
    // Ten historical matrix providers plus every provider-owned registration.
    // A new ci.json must extend full gates and retain all three OS per skill.
    const registrations = Object.entries(readProviderRegistrations())
      .filter(([, registration]) => registration.matrix)
      .map(([skill]) => skill);
    assert.equal(selection.hostedMatrix.include.length, (10 + registrations.length) * 3, filePath);
    for (const skill of registrations) {
      assert.deepEqual(selection.hostedMatrix.include.filter(row => row.skill === skill).map(row => row.os),
        ['ubuntu-latest', 'macos-latest', 'windows-latest'], `${filePath}: ${skill}`);
    }
    assert.ok(selection.selfHostedSkills.includes("vk-ads"), filePath);
    assert.ok(selection.selfHostedSkills.includes("document-facsimile"), filePath);
    assert.ok(selection.selfHostedSkills.includes("gosuslugi"), filePath);
    assert.ok(selection.selfHostedSkills.includes("dodostats-drinkitstats"), filePath);
    assert.ok(selection.selfHostedSkills.includes("gigachat"), filePath);
    assert.ok(selection.selfHostedSkills.includes("perplexity-search"), filePath);
    assert.ok(selection.selfHostedSkills.includes("deepseek-search"), filePath);
    assert.equal(selection.runTelegramContract, true, filePath);
    assert.equal(selection.runDodoStats, true, filePath);
  }
});

test("instruction-only providers still run the shared instruction contracts", () => {
  for (const skill of ["giga-concierge", "pravo-rf-open-sources"]) {
    const selection = selectProviderRegressions([
      `platform-skills/${skill}/SKILL.md`,
    ]);

    const narrow = skill === "pravo-rf-open-sources";
    assert.deepEqual(selection.selectedSkills, [skill]);
    assert.equal(selection.instructionOnly, narrow);
    assert.equal(selection.hasHostedMatrix, false);
    assert.deepEqual(selection.selfHostedSkills, narrow ? [] : [skill]);
    assert.equal(selection.runSourceTests, !narrow);
    assert.equal(selection.runPackageTool, !narrow);
  }
});

test("a text skill never removes checks for the other paths in a mixed change", () => {
  const instruction = "platform-skills/pravo-rf-open-sources/SKILL.md";
  const runtime = selectProviderRegressions([instruction, "platform-skills/max-web/SKILL.md"]);
  assert.equal(runtime.instructionOnly, false);
  assert.deepEqual(runtime.selfHostedSkills, ["max-web"]);
  assert.equal(runtime.hostedMatrix.include.length, 3);
  assert.ok(runtime.hostedMatrix.include.every(({ skill }) => skill === "max-web"));
  assert.equal(runtime.runPackageTool, true);

  const shared = selectProviderRegressions([instruction, "platform-skills/tools/prepare-provider.mjs"]);
  assert.equal(shared.instructionOnly, false);
  assert.equal(shared.full, true);
  assert.ok(shared.hostedMatrix.include.some(({ skill }) => skill === "max-web"));
  assert.equal(selectProviderRegressions([instruction, "scripts/verify-integration-ci.mjs"]).instructionOnly, false);
});

test("Google Search and Ozon use the hosted signed-provider checks", () => {
  for (const skill of ["google-ai-search", "ozon-buyer-search"]) {
    const selection = selectProviderRegressions([`platform-skills/${skill}/SKILL.md`]);

    assert.deepEqual(selection.selectedSkills, [skill]);
    assert.equal(selection.instructionOnly, false);
    assert.deepEqual(selection.selfHostedSkills, [skill]);
    assert.deepEqual(
      selection.hostedMatrix.include.map(({ os, skill: provider, test_file }) => [os, provider, test_file]),
      ["ubuntu-latest", "macos-latest", "windows-latest"].map((os) =>
        [os, skill, `platform-skills/${skill}/tests/runtime.test.mjs`]),
    );
  }
});

test("an unregistered provider fails closed instead of silently skipping CI", () => {
  assert.throws(
    () => selectProviderRegressions(["platform-skills/new-provider/SKILL.md"]),
    /Unknown provider directories require an explicit CI route: new-provider/u,
  );
});

test("facsimile storage and DOCX regressions run on all three hosted operating systems", () => {
  const selection = selectProviderRegressions(["platform-skills/document-facsimile/scripts/trelio-facsimile.py"]);
  assert.deepEqual(selection.selfHostedSkills, ["document-facsimile"]);
  assert.deepEqual(selection.hostedMatrix.include, [
    { os: "ubuntu-latest", skill: "document-facsimile", language: "python" },
    { os: "macos-latest", skill: "document-facsimile", language: "python" },
    { os: "windows-latest", skill: "document-facsimile", language: "python" },
  ]);
});


test("a verified retired provider keeps shared contracts without scheduling missing suites", () => {
  const files = ["platform-skills/retired-fixture/ci.json"];
  const selection = selectProviderRegressions(files, { registrations: {}, removedProviderIds: ["retired-fixture"] });
  assert.deepEqual(selection.removedProviderIds, ["retired-fixture"]);
  assert.deepEqual(selection.selectedSkills, []);
  assert.equal(selection.hasHostedMatrix, false);
  assert.equal(selection.runPackageTool, true);
  assert.equal(selection.runSourceTests, true);
  assert.throws(() => selectProviderRegressions(files, { registrations: {} }), /Unknown provider/u);
  assert.throws(() => selectProviderRegressions(["platform-skills/max-web/SKILL.md"], {
    registrations: {}, removedProviderIds: ["max-web"],
  }), /no current CI route/u);
});

test("the real CLI selects text-only changes and accounts for renames and retirements", () => {
  // macOS aliases /var to /private/var; the CLI's direct-entry comparison must
  // receive the same physical path that Node resolves for import.meta.url.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "provider-removal-")));
  try {
    const tools = path.join(root, "platform-skills", "tools");
    const hooks = path.join(root, "empty-hooks");
    fs.mkdirSync(tools, { recursive: true });
    fs.mkdirSync(hooks);
    for (const file of ["select-provider-regressions.mjs", "provider-ci.mjs"]) {
      fs.copyFileSync(fileURLToPath(new URL(file, import.meta.url)), path.join(tools, file));
    }
    for (const skill of ["retired-fixture", "partial-fixture"]) {
      const directory = path.join(root, "platform-skills", skill);
      fs.mkdirSync(path.join(directory, "tests"), { recursive: true });
      fs.mkdirSync(path.join(directory, "development"));
      fs.writeFileSync(path.join(directory, "SKILL.md"), "Fixture instruction\n");
      fs.writeFileSync(path.join(directory, "tests/ci.mjs"), "// fixture\n");
      fs.writeFileSync(path.join(directory, "development/prepare.mjs"), "// fixture\n");
      fs.writeFileSync(path.join(directory, "ci.json"), JSON.stringify({
        schemaVersion: 1, language: "node", testFile: "tests/ci.mjs", prepareFile: "development/prepare.mjs",
      }));
    }
    const textSkill = path.join(root, "platform-skills", "text-fixture");
    fs.mkdirSync(textSkill);
    fs.writeFileSync(path.join(textSkill, "ci.json"), '{"schemaVersion":1,"kind":"instruction-only"}\n');
    fs.writeFileSync(path.join(textSkill, "SKILL.md"), "# Fixture\n");
    const runtimeNotes = path.join("platform-skills", "partial-fixture", "README.md");
    fs.writeFileSync(path.join(root, runtimeNotes), "# Runtime notes\n");
    // Use isolated hooks and explicit fixture identity: the regression must not
    // invoke a developer's signing hooks or depend on their global Git config.
    const git = (...args) => {
      const result = spawnSync("git", [
        "-c", `core.hooksPath=${hooks}`, "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false",
        "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args,
      ], { cwd: root, encoding: "utf8", windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const commit = () => { git("add", "-A"); git("commit", "-qm", "Fixture snapshot"); return git("rev-parse", "HEAD"); };
    const select = (base, head) => spawnSync(process.execPath, [
      path.join(tools, "select-provider-regressions.mjs"), "--base", base, "--head", head,
    ], { cwd: root, encoding: "utf8", windowsHide: true });
    git("init", "--quiet");
    const base = commit();
    fs.appendFileSync(path.join(textSkill, "SKILL.md"), "\nA text-only revision.\n");
    const textHead = commit();
    const textPlan = select(base, textHead);
    assert.equal(textPlan.status, 0, textPlan.stderr);
    assert.equal(JSON.parse(textPlan.stdout).instructionOnly, true);

    // Git's rename detection normally returns only the target in --name-only.
    // A runtime change must remain in scope when a file moves to a text skill.
    git("mv", runtimeNotes, "platform-skills/text-fixture/README.md");
    const rename = commit();
    const renamePlan = select(textHead, rename);
    assert.equal(renamePlan.status, 0, renamePlan.stderr);
    assert.equal(JSON.parse(renamePlan.stdout).instructionOnly, false);
    assert.deepEqual(JSON.parse(renamePlan.stdout).selfHostedSkills, ["partial-fixture"]);

    fs.rmSync(path.join(root, "platform-skills/retired-fixture"), { recursive: true });
    const retired = commit();
    const accepted = select(rename, retired);
    assert.equal(accepted.status, 0, accepted.stderr);
    const plan = JSON.parse(accepted.stdout);
    assert.deepEqual(plan.removedProviderIds, ["retired-fixture"]);
    assert.equal(plan.runSourceTests, true);
    assert.equal(plan.hasHostedMatrix, false);
    fs.unlinkSync(path.join(root, "platform-skills/partial-fixture/ci.json"));
    const partial = commit();
    const denied = select(retired, partial);
    assert.equal(denied.status, 1);
    assert.match(denied.stderr, /Unknown provider directories require an explicit CI route: partial-fixture/u);
    // Even a locally missing directory is not proof of retirement when the
    // exact PR head still contains source after its registration was removed.
    fs.rmSync(path.join(root, "platform-skills/partial-fixture"), { recursive: true });
    const locallyMissing = select(retired, partial);
    assert.equal(locallyMissing.status, 1);
    assert.match(locallyMissing.stderr, /explicit CI route: partial-fixture/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
