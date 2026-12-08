import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseRange, parseValueRange, readTextExport, sliceCsv } from '../scripts/editor-data.mjs';

test('only one bounded, physical A1 range is admitted', () => {
  assert.deepEqual(parseRange('$aa$2:$AB$3'), { startColumn: 27, startRow: 2, endColumn: 28, endRow: 3 });
  for (const range of ['A0', 'A:A', 'A1:B', 'A2:A1', 'B1:A1', 'Data!A1', 'Ａ1', 'K1', 'A1,C2', 'A1:ZZZ1']) {
    assert.throws(() => parseRange(range), /EDITORS_RANGE_INVALID/u);
  }
});

test('CSV keeps sheet coordinates, empties, displayed strings and multiline cells', () => {
  const exported = 'A,B,C,D\r\n001,"line 1\r\nline 2, ""quoted""",,0\r\n\r\nFALSE,only two';
  assert.deepEqual(sliceCsv(exported, 'B2:E4'), [
    ['line 1\r\nline 2, "quoted"', '', '0', ''],
    ['', '', '', ''],
    ['only two', '', '', ''],
  ]);
  assert.deepEqual(sliceCsv(exported, 'A2'), [['001']]);
  for (const input of ['"unclosed', '"bad"literal', 'bare"quote', 'a\0b']) {
    assert.throws(() => sliceCsv(input, 'A1'), /EDITORS_CSV_INVALID/u);
  }
  // Validation applies to all exported input, even beyond the requested range.
  assert.throws(() => sliceCsv('ok\n"unclosed', 'A1'), /EDITORS_CSV_INVALID/u);
});

test('open value ranges keep gaps, trim trailing empties and bound the sparse result', () => {
  const csv = 'top,unused,text\r\n001,"one\r\ntwo",,outside\r\n\r\n0,\r\n,,,\r\n';
  const read = (range, source = csv) => sliceCsv(source, range, { openRange: parseValueRange(range) });
  assert.deepEqual(read('$A$2:$C'), [['001', 'one\r\ntwo'], ['', ''], ['0', '']]);
  assert.deepEqual(read('B:B'), [['unused'], ['one\r\ntwo']]);
  assert.deepEqual(read('$3:$4'), [[''], ['0']]);
  assert.deepEqual(read('C2:C'), []);
  assert.deepEqual(read('A2:B3'), [['001', 'one\r\ntwo'], ['', '']]);
  assert.throws(() => read('A2:B', 'ok\n"unclosed'), /EDITORS_CSV_INVALID/u);
  assert.throws(() => read('A:A', '\n'.repeat(2500) + 'far'), /EDITORS_RESULT_TOO_LARGE/u);
  for (const range of ['B2:A', '4:3', 'A10000001:B', '1:10000001', 'A:A\n', 'A:A,B:B']) {
    assert.throws(() => parseValueRange(range), /EDITORS_RANGE_INVALID/u);
  }
});

test('the original receipt is bound to the session, media and exact bytes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-artifact-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'fixture.csv');
  const bytes = Buffer.from('first,second\nzero,0');
  await writeFile(path, bytes);
  const receipt = {
    kind: 'trelio.browser-file/v1', state: 'ready', mimeType: 'text/csv', sessionId: 'fixture',
    filePath: path, expiresAt: Date.now() + 60_000, sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  assert.equal(await readTextExport(receipt, 'text/csv', 'fixture'), bytes.toString());
  await assert.rejects(readTextExport(receipt, 'text/plain', 'fixture'), /EDITORS_EXPORT_UNVERIFIED/u);
  await assert.rejects(readTextExport(receipt, 'text/csv', 'other'), /EDITORS_EXPORT_UNVERIFIED/u);
  await assert.rejects(readTextExport({ ...receipt, expiresAt: Date.now() - 1 }, 'text/csv', 'fixture'), /EDITORS_EXPORT_UNVERIFIED/u);
  await writeFile(path, Buffer.alloc(bytes.length, 0x61));
  await assert.rejects(readTextExport(receipt, 'text/csv', 'fixture'), /EDITORS_EXPORT_UNVERIFIED/u);
});

test('reading an internal receipt releases only its verified host copy', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-artifact-cleanup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cache = join(directory, 'attachments-by-extension');
  await mkdir(cache);
  const filePath = join(cache, '40f0fe0a-5a25-4b28-a1cb-d24788299216.txt');
  const sibling = join(cache, 'cd661475-9bb4-49e3-8db6-b111bcda8c5a.txt');
  const text = 'fixture text';
  const current = {
    kind: 'trelio.browser-file/v1', state: 'ready', mimeType: 'text/plain', sessionId: 'fixture',
    filePath, expiresAt: Date.now() + 60_000, sizeBytes: Buffer.byteLength(text),
    sha256: createHash('sha256').update(text).digest('hex'),
  };
  await writeFile(filePath, text);
  await writeFile(sibling, text);
  await assert.rejects(readTextExport({ ...current, sha256: '0'.repeat(64) }, 'text/plain', 'fixture'),
    /EDITORS_EXPORT_UNVERIFIED/u);
  assert.equal(await readFile(filePath, 'utf8'), text);
  assert.equal(await readTextExport(current, 'text/plain', 'fixture'), text);
  await assert.rejects(readFile(filePath), { code: 'ENOENT' });
  assert.equal(await readFile(sibling, 'utf8'), text);
});
