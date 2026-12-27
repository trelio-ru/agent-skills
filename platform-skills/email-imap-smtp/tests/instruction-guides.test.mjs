import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildRuntimePackage } from "../../tools/build-runtime-package.mjs";
import { registerInstructionGuideContract } from "../../tools/instruction-guide-contract.mjs";

const skillRoot = new URL("../", import.meta.url);
registerInstructionGuideContract(skillRoot);

test("IMAP advertises passive subscriptions in the delivered package and instructions", async () => {
  // A source file omitted from runtime.files cannot authorize the host to
  // reuse an existing cursor. Verify the actual bytes that will be signed.
  const built = buildRuntimePackage(fileURLToPath(skillRoot), { environment: {} });
  const marker = JSON.parse(built.packageBytes).files.find(file => file.path === "trelio-subscription.json");
  assert.ok(marker);
  assert.equal(marker.mode, 420);
  assert.deepEqual(JSON.parse(Buffer.from(marker.contentBase64, "base64")),
    { schemaVersion: 1, skillId: "email-imap-smtp", protocol: "trelio-passive-messages/v1" });
  const instructions = await readFile(new URL("SKILL.md", skillRoot), "utf8");
  assert.match(instructions, /hostSubscription\.helpArguments/u);
});
