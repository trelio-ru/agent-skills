import { registerInstructionGuideContract } from "../../tools/instruction-guide-contract.mjs";
registerInstructionGuideContract(new URL("../", import.meta.url));

import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { RUNTIME_VERSION } from '../scripts/core.mjs';

test('the signed package exposes the passive protocol, the complete host guide inventory and the matching worker', () => {
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  const files = new Map(artifact.files.map(file => [file.path, Buffer.from(file.contentBase64, 'base64')]));
  const guides = JSON.parse(files.get('trelio-instruction-guides.json'));
  assert.deepEqual(guides, { schemaVersion: 1, files: Array.from(files.keys()).filter(path => path.startsWith('scripts/instruction-guides/')).sort() });
  assert.ok(guides.files.length > 0);
  assert.match(files.get(guides.files[0]).toString(), /hostSubscription/);
  assert.deepEqual(JSON.parse(files.get('trelio-subscription.json')), {
    schemaVersion: 1, skillId: 'whatsapp-web', protocol: 'trelio-passive-messages/v1',
  });
  assert.ok(files.has('scripts/passive-messages.mjs'));
  assert.equal(artifact.skill.runtimeVersion, RUNTIME_VERSION);
});
