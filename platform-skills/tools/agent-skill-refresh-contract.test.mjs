import { stripAgentSkillCatalogMetadata } from "./skill-source-metadata.mjs";
import { reportInstructionBudget } from "./report-instruction-budget.mjs";
import { fileURLToPath } from "node:url";
import { readSkillInstructions } from "./read-skill-instructions.mjs";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";

const repositoryRoot = new URL("../../", import.meta.url);
const platformSkillsDirectory = new URL("platform-skills/", repositoryRoot);

/**
 * Read every current provider instruction from the canonical repository.
 * Release packages are immutable, so catching a stale cadence before tagging
 * is the only reliable way to keep all newly published skills consistent with
 * the generic Agent Workspaces routing contract.
 */
const readCurrentSkillInstructions = async () => {
  const entries = await readdir(platformSkillsDirectory, { withFileTypes: true });
  const sources = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const sourceUrl = new URL(`${entry.name}/SKILL.md`, platformSkillsDirectory);
    try {
      sources.push({
        skillId: entry.name,
        source: readSkillInstructions(new URL(`${entry.name}/`, platformSkillsDirectory)),
      });
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }
    }
  }

  return sources;
};

test("provider instructions never require a fresh get_agent_skill before each subcommand", async () => {
  const instructions = await readCurrentSkillInstructions();
  assert.ok(instructions.length > 0);

  for (const { skillId, source } of instructions) {
    assert.doesNotMatch(
      source,
      /(?:перед\s+кажд(?:ой\s+командой|ым\s+запуском)|before\s+(?:each|every)\s+(?:command|run))[\s\S]{0,160}`?get_agent_skill`?/iu,
      `${skillId} must not refresh get_agent_skill before every runtime subcommand`,
    );
    assert.doesNotMatch(
      source,
      /Не переиспользуй старый command/iu,
      `${skillId} must reuse the exact command across related user turns`,
    );
  }
});

test("affected connected-service skills state the bounded session reuse contract", async () => {
  const instructions = new Map(
    (await readCurrentSkillInstructions()).map(({ skillId, source }) => [skillId, source]),
  );

  for (const skillId of [
    "email-imap-smtp",
    "max-web",
    "telegram-mtproto",
    "telegram-web",
  ]) {
    const source = instructions.get(skillId);
    assert.ok(source, `missing ${skillId}/SKILL.md`);
    assert.match(source, /Один раз перед первой командой сессии/u);
    assert.match(source, /не повторяй `get_agent_skill` перед каждой\s+подкомандой/u);
    assert.match(
      source,
      /Host управляет допуском до 12 часов без продления при чтении/u,
    );
    assert.match(source, /один раз при `AGENT_SKILL_RELEASE_CHANGED`/u);
    assert.match(source, /утрате полного текста или compaction/u);
    assert.match(source, /через 12 часов/u);
    assert.doesNotMatch(source, /Перечитай skill в следующем пользовательском ходе/u);
  }
});

test("gosuslugi keeps one headed browser session for the whole procedure", async () => {
  const instructions = new Map(
    (await readCurrentSkillInstructions()).map(({ skillId, source }) => [skillId, source]),
  );
  const main = instructions.get("gosuslugi");
  const source = main + "\n" + await readFile(new URL("gosuslugi/references/browser-lifecycle.md", platformSkillsDirectory), "utf8");

  assert.ok(source, "missing gosuslugi/SKILL.md");
  assert.match(source, /С первого перехода[^\n]+headed local browser/u);
  assert.match(source, /Не запускай предварительный headless probe/u);
  assert.match(source, /одну основную agent-owned вкладку[^\n]+до завершения всей связанной процедуры/u);
  assert.match(source, /Не закрывай вкладку, context или browser между промежуточными/u);
  assert.match(source, /оставляй браузер в фоне без закрытия вкладки или сессии/u);
  assert.match(source, /При ручном blocker оставь текущую вкладку открытой/u);
});

// This is a context-size guard, not a billing estimate. UTF-8 bytes are stable
// without a network tokenizer dependency; changes to the budgets must explain
// which always-loaded operational requirement needs the extra context.
test("provider instructions keep history and unused workflow detail out of the hot context", async () => {
  const instructions = new Map(
    (await readCurrentSkillInstructions()).map(({ skillId, source }) => [skillId, source]),
  );
  for (const [skillId, maximumBytes] of [["t-bank", 15500]]) {
    assert.ok(Buffer.byteLength(stripAgentSkillCatalogMetadata(await readFile(new URL(`${skillId}/SKILL.md`, platformSkillsDirectory), "utf8")), "utf8") <= maximumBytes,
      `${skillId}: move supporting detail into references before raising the context budget`);
  }
});

// Source publication gate: no oversized provider can silently return as debt.
// The delivery envelope is independently guarded by backend/host at read time.
test("all public main instructions fit the UTF-8 publication budget", async () => {
  const rows = await reportInstructionBudget(fileURLToPath(platformSkillsDirectory));
  // Compare the actual source inventories instead of hardcoding the catalogue
  // size: a new provider must be budgeted without editing this shared gate.
  assert.deepEqual(rows.map(row => row.skillId).sort(),
    (await readCurrentSkillInstructions()).map(row => row.skillId).sort());
  assert.deepEqual(rows.filter(row => row.exceedsLimit || row.envelopeFixtureExceedsLimit), []);
});

// This guards delivery of the completion questions, not an agent's obedience.
// The forward scenarios separately describe the required choices when another
// skill or compaction interrupts Post; live rename still needs card read-back.
test("Post keeps completion questions and action boundaries in its main text", async () => {
  const text = (await readFile(new URL('russian-post-registered-mail/SKILL.md', platformSkillsDirectory), 'utf8')).replace(/\s+/gu, ' ');
  const decisions = [
    /does not replace required paper original, enclosure inventory, declared-value letter or paper delivery notice/u,
    /If legal sufficiency\/method is unclear, ask before payment or sending/u,
    /Reuse this conversation's verified signed-in tab/u,
    /Never search personal browser profiles/u,
    /relogin merely to rename/u,
    /Do not inspect\/copy cookies, tokens, storageState or profiles/u,
    /Post's cabinet command with Gosuslugi in full Playwright/u,
    /generic visual wrapper or missing rename CLI is not a reason/u,
    /Automatic cabinet requires Gosuslugi >=4\.6\.3 and host >=3\.36\.9/u,
    /attaches the ESIA helper before clicking the visible «Войти»/u,
    /separate «Госуслуги» button on Post ID in the same Page/u,
    /pass `request\.arguments` once/u,
    /No unconditional root reload after callback/u,
    /Never pass a visual browser wrapper as a full Playwright Page/u,
    /Never expose auth DOM\/screenshots, passwords, OTP, OAuth code\/state or network bodies/u,
    /requires read-back of that attempt, never a fresh login, transport switch or another click/u,
    /manual_fallback_available` before dispatch/u,
    /request only that step in the same bound window/u,
    /Keep the caller and helper alive across intermediate reads and human checks, within their original deadlines/u,
    /Use the connected Gosuslugi skill in visible Chromium/u,
    /opens the working cabinet in headless Chromium and checks access again before closing the original window/u,
    /Start work on `cabinet_ready` with `presentation=headless`/u,
    /`cabinet_headless_unavailable` leaves the verified login window open/u,
    /silence is not consent/u,
    /If unavailable, explain and ask how to proceed; never silently omit it/u,
    /up to \*\*300 ₽\*\*; higher price or any changed field needs new confirmation/u,
    /no automatic payment\/submit retry/u,
    /Before another letter, signing\/court filing, handoff or browser cleanup/u,
    /ask \*\*yourself, not the user\*\*/u,
    /Все ли отправленные письма переименованы и проверены после перезагрузки карточек\?/u,
    /Without title read-back, mark renaming incomplete/u,
    /After lost context, reload this skill and reconcile that full set/u,
    /reload exact card and read persisted title/u,
    /PDF name, input or toast alone proves nothing/u,
    /old title permits retry only after establishing current state and no pending save/u,
    /Never resend\/pay to rename/u,
    /Reconcile all original numbers including failures/u,
  ];
  for (const decision of decisions) assert.match(text, decision);
  // The main instructions for these browser surfaces must survive the
  // duplicated transport even when a ready-to-run helper is delivered separately.
  for (const skill of ['consultant-plus', 'russian-post-registered-mail']) {
    // Model delivery projects out catalog-only fields before the unchanged envelope guard.
    const main = stripAgentSkillCatalogMetadata(await readFile(new URL(`${skill}/SKILL.md`, platformSkillsDirectory), 'utf8'));
    const data = { instructions: main, context: 'x'.repeat(4096) };
    assert.ok(Buffer.byteLength(JSON.stringify({ structuredContent: data,
      content: [{ type: 'text', text: JSON.stringify(data) }] })) <= 40000);
  }
});
