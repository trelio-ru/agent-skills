import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { normalizeCatalogRequirements } from "../../tools/catalog-requirements.mjs";
import { readAgentSkillSourceMetadata } from "../../tools/skill-source-metadata.mjs";

const readSource = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const { release } = JSON.parse(readSource("release.json"));
const markdown = readSource("SKILL.md");
const metadata = readAgentSkillSourceMetadata(markdown, release.skillId);
assert.equal(metadata.title, "Audio2TXT");
assert.match(metadata.description, /на устройстве без входа/u);
assert.match(markdown, /runtimeExecution\.localAction/u);
assert.doesNotMatch(markdown + release.routingSummary, /audio-transcription/u);
assert.ok(Buffer.byteLength(markdown) <= 16384);
const requirements = normalizeCatalogRequirements(JSON.parse(readSource("catalog-requirements.json")));
assert.equal(requirements.companySetup, false);
assert.equal(requirements.personalAccount, "optional");
assert.equal(requirements.authorization, "browser");

// The signed package opts into the existing OAuth policy. A changed tool,
// scope or endpoint needs a separate reviewed Remote MCP release first.
assert.equal(createHash("sha256").update(readSource("trelio-remote-mcp.json")).digest("hex"),
  "1a955beeea6ea3b62f13acfa88b64bf533d72006cad9d4699384a56b5803c65c");

// Compare the exact signed file sets even when CI selects this provider
// alone. Account-specific routes and guide indexes have their own contract.
const local = new URL('../../audio-transcription/', import.meta.url);
const common = manifest => manifest.runtime.files.filter(file =>
  /^(engine|scripts)\//u.test(file.path) || file.path.startsWith('references/workflow'));
const expected = JSON.parse(readFileSync(new URL('release.json', local)));
const actual = JSON.parse(readSource('release.json'));
assert.equal(actual.runtime.version, expected.runtime.version);
assert.deepEqual(actual.runtime.entrypoint, expected.runtime.entrypoint);
assert.deepEqual(common(actual), common(expected));
for (const file of common(expected)) {
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha(readFileSync(new URL('../' + file.source, import.meta.url))),
    sha(readFileSync(new URL(file.source, local))), file.path);
}
