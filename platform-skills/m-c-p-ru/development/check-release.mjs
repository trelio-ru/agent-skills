import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeCatalogRequirements } from "../../tools/catalog-requirements.mjs";
import { readAgentSkillSourceMetadata } from "../../tools/skill-source-metadata.mjs";

const readSource = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const manifest = JSON.parse(readSource("remote-mcp.json"));
const { release } = manifest;

// One tagged snapshot supplies the declaration and both copies of the display
// metadata. Fail before publication if a source edit makes them disagree.
assert.equal(manifest.schemaVersion, 1);
assert.equal(release.catalogVisibility, "platform");
assert.equal(release.skillId, release.catalogSlug);
assert.deepEqual(readAgentSkillSourceMetadata(readSource("SKILL.md"), release.skillId), {
  title: release.title,
  description: release.description,
});

const requirements = normalizeCatalogRequirements(JSON.parse(readSource("catalog-requirements.json")));
assert.equal(requirements.companySetup, false);
assert.equal(requirements.personalAccount, "required");
assert.equal(requirements.authorization, "browser");
