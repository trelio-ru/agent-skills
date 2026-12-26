import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildRuntimePackage } from './build-runtime-package.mjs';
import { checkInstructions, verifyPackage } from './verify-skill-diagnostics.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const skill = '2gis';

test('builder refuses a CLI without the diagnostic implementation or with a prewritten declaration', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'diagnostic-rejection-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const directory = path.join(tmp, skill);
  mkdirSync(directory);
  const definition = JSON.parse(readFileSync(path.join(root, skill, 'release.json')));
  const entry = definition.runtime.entrypoint;
  definition.runtime.files = [{ source: entry.path, path: entry.path, mode: 493 }];
  writeFileSync(path.join(directory, entry.path), 'print("trelio.skill-diagnostic/v1")\n');
  const release = path.join(directory, 'release.json');
  writeFileSync(release, JSON.stringify(definition));
  assert.throws(() => buildRuntimePackage(directory), /Missing (?:Node|Python) skill diagnostics/u);
  const declared = 'trelio-diagnostics.json';
  definition.runtime.files.push({ path: declared, source: declared, mode: 420 });
  writeFileSync(path.join(directory, declared), '{}');
  writeFileSync(release, JSON.stringify(definition));
  assert.throws(() => buildRuntimePackage(directory), /Reserved trelio-diagnostics.json/u);
});

test('exact package replays serializer, rejects removed/mismatched evidence and never reports the canary', () => {
  const pkg = JSON.parse(buildRuntimePackage(path.join(root, skill)).packageBytes);
  verifyPackage(pkg);
  const index = pkg.files.findIndex(f => f.path === 'trelio-diagnostics.json');
  const [file] = pkg.files.splice(index, 1);
  assert.throws(() => verifyPackage(pkg), /trelio-diagnostics.json/u);
  pkg.files.push(file);
  const declaration = JSON.parse(Buffer.from(file.contentBase64, 'base64'));
  for (const scenario of Object.keys(declaration.tests)) {
    const broken = structuredClone(declaration);
    delete broken.tests[scenario];
    file.contentBase64 = Buffer.from(JSON.stringify(broken)).toString('base64');
    assert.throws(() => verifyPackage(pkg), /incorrect skill diagnostic scenario/u);
  }
  // Формально допустимая, но не выданная этим сериализатором матрица
  // отклоняется непосредственно материализованной командой diagnose.
  declaration.tests.timeout.evidence.exitCode = 123;
  file.contentBase64 = Buffer.from(JSON.stringify(declaration)).toString('base64');
  assert.throws(() => verifyPackage(pkg), /read-only diagnose/u);
});

test('Markdown and Remote MCP require an unambiguous read-only procedure', () => {
  const block = value => '\x60\x60\x60trelio-diagnostics\n' + JSON.stringify(value) + '\n\x60\x60\x60\n';
  const valid = { contract: 'trelio.skill-diagnostic/v1', mode: 'markdown', readOnly: true, checks: ['Read status'] };
  checkInstructions(block(valid), false);
  for (const invalid of ['', block(valid) + block(valid), block({ ...valid, readOnly: false }), block({ ...valid, checks: [] })])
    assert.throws(() => checkInstructions(invalid, false));
  assert.throws(() => checkInstructions(block(valid), true));
  const remote = { contract: valid.contract, mode: 'remote_mcp', readOnly: true, host: ['Connection check'], provider: ['Read status'] };
  checkInstructions(block(remote), true);
  assert.throws(() => checkInstructions(block({ ...remote, provider: [' '] }), true));
});
