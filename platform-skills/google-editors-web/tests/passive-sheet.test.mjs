import assert from 'node:assert/strict';
import { visualHostMarker } from './fixture-browser-host.mjs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';

const url = 'https://docs.google.com/spreadsheets/d/synthetic_spreadsheet/edit#gid=12';
const spec = { url, title: 'Fixture', sheet: 'Example', range: 'A2:B2' };
const csv = 'header,value\r\n001,"12,4"\r\nprivate-outside-the-range,x\r\n';

// Reproduce only the browser's native contract. The fixture has no filesystem
// API for inline transport. An uncertain click or stale file receipt cannot
// be mistaken for the selected cells.
function sheetBrowser({ csvText, address, downloadKind, replySession, changedAfter, expectedInline = true, targetSheet, targetAddress }) {
  let view = 'sheet', frame = 0, received = 0;
  const base = { state: 'ready', reason: 'none', sessionId: 'fixture-session', kind: 'trelio.browser-text/v1',
    title: 'Fixture - Google Sheets', documentReference: address, scanLimited: false, nextControlsOffset: null };
  const perform = async (op, args) => {
    if (op === 'navigate') return base;
    if (op === 'read-text') {
      const item = view === 'sheet' ? { label: 'File', x: 1 } : view === 'file'
        ? { label: 'Download ►', x: 2 } : { label: 'Comma-separated values (.csv)', x: 3 };
      const controls = [];
      if (view === 'sheets') controls.push({ role: 'menuitem', label: targetSheet, x: 5, y: 1 });
      else controls.push({ role: 'menuitem', y: 1, ...item });
      if (targetSheet && view === 'sheet') controls.push(
        { role: 'button', label: 'All sheets', x: 4, y: 1 },
        ...(base.documentReference === targetAddress ? [{ role: 'option', label: targetSheet, selected: true }] : []));
      return { ...base, frameId: String(++frame), controls };
    }
    if (args.frameId !== String(frame)) throw Error('stale fixture frame');
    if (targetSheet && op === 'click' && view === 'sheet' && args.x === 4) {
      view = 'sheets';
      return base;
    }
    if (targetSheet && op === 'click' && view === 'sheets' && args.x === 5) {
      view = 'sheet';
      base.documentReference = targetAddress;
      return base;
    }
    if (op === 'click' && (view === 'sheet' && args.x === 1 || view === 'file' && args.x === 2)) {
      view = view === 'sheet' ? 'file' : 'formats';
      return base;
    }
    if (op !== 'download-attachment' || view !== 'formats' || args.x !== 3) throw Error('unexpected browser operation');
    if (expectedInline !== (args.inlineMimeType === 'text/csv')) throw Error('wrong export mode');
    received++;
    view = 'sheet';
    if (changedAfter) base.documentReference = changedAfter;
    return { state: 'ready', reason: 'none', kind: downloadKind, sessionId: replySession, mimeType: 'text/csv',
      ...(downloadKind === 'trelio.browser-inline-text/v1' ? { text: csvText } : { filePath: 'synthetic-fixture.csv' }) };
  };
  return { perform, received: () => received };
}

const normal = { csvText: csv, address: url, replySession: 'fixture-session', downloadKind: 'trelio.browser-inline-text/v1' };

test('inspection from an exact link discovers only its visible editor title and current sheet reference', async () => {
  const command = 'inspect-file', base = url.split('#')[0];
  const inspect = (input, observed) => executeWorkflow(command, parseWorkflow(command, JSON.stringify(input)),
    sheetBrowser({ ...normal, address: observed }).perform);
  assert.deepEqual(await inspect({ url: base }, url), { kind: 'spreadsheets', title: 'Fixture', url });
  await assert.rejects(inspect({ url: base }, url.replace('synthetic_spreadsheet','different_spreadsheet')), /EDITORS_TARGET_UNVERIFIED/);
  await assert.rejects(inspect({ url }, url.replace('gid=12','gid=13')), /EDITORS_TARGET_UNVERIFIED/);
  await assert.rejects(inspect({ url, title: 'Other' }, url), /EDITORS_TARGET_UNVERIFIED/);
});

test('typed same-session CSV is bounded and verified against the exact editor before and after reading', async () => {
  const command = 'read-sheet-range', input = parseWorkflow(command, JSON.stringify(spec));
  assert.deepEqual((await executeWorkflow(command, input, sheetBrowser({ ...normal, csvText: '' }).perform)).values, [['','']]);
  for (const [patch, code] of [
    [{ address: url.replace('gid=12', 'gid=1') }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ changedAfter: url.replace('synthetic_spreadsheet','different_spreadsheet') }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ changedAfter: url.replace('gid=12','gid=13') }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ downloadKind: 'trelio.browser-file/v1' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ replySession: 'other-session' }, 'EDITORS_SESSION_CHANGED'],
    [{ csvText: '\uD800' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ csvText: 'я'.repeat(1024 * 1024 + 1) }, 'EDITORS_CSV_INVALID'],
  ]) {
    const browser = sheetBrowser({ ...normal, ...patch });
    await assert.rejects(executeWorkflow(command, input, browser.perform), new RegExp(code));
    assert.equal(browser.received(), patch.address ? 0 : 1);
  }
  const file = sheetBrowser({ ...normal, downloadKind: 'trelio.browser-file/v1', expectedInline: false });
  assert.equal((await executeWorkflow('export-file', parseWorkflow('export-file', JSON.stringify({
    url, title: spec.title, format: 'csv',
  })), file.perform)).kind, 'trelio.browser-file/v1');
});

test('a bare spreadsheet link binds the active gid and does not require the displayed name', async () => {
  const command = 'read-sheet-range';
  const input = parseWorkflow(command, JSON.stringify({ url: url.split('#')[0], range: 'A2:B2' }));
  const current = sheetBrowser(normal);
  assert.deepEqual((await executeWorkflow(command, input, current.perform)).values, [['001','12,4']]);
  const changed = sheetBrowser({ ...normal, changedAfter: url.replace('gid=12','gid=13') });
  await assert.rejects(executeWorkflow(command, input, changed.perform), /EDITORS_TARGET_UNVERIFIED/);
  const position = parseWorkflow(command, JSON.stringify({ url: url + '&range=Z9', range: 'A2:B2' }));
  assert.equal(position.navigationUrl, url);
});

test('range read routes quoted sheet names, A1 and absolute R1C1 through one exact CSV slice', async () => {
  const command = 'read-sheet-range';
  const targetAddress = url.replace('gid=12', 'gid=13');
  const targetSheet = "Test! O'Reilly";
  const spec = { spreadsheet_url: url, spreadsheet_id: 'synthetic_spreadsheet', sheet_name: "'Test! O''Reilly'" };
  for (const [range, normalized, values] of [
    ["'Test! O''Reilly'!r2c1:R2C2", 'A2:B2', [['001', '12,4']]],
    ['A$2:$B2', 'A$2:$B2', [['001', '12,4']]],
    ["'Test! O''Reilly'!B2:B", 'B2:B', [['12,4'], ['x']]],
  ]) {
    const browser = sheetBrowser({ ...normal, targetAddress, targetSheet });
    const input = parseWorkflow(command, JSON.stringify({ ...spec, range, value_render_option: 'FORMATTED_VALUE' }));
    assert.deepEqual(await executeWorkflow(command, input, browser.perform), {
      sheet: targetSheet, range: normalized, representation: 'displayed_values', values,
    });
    assert.equal(browser.received(), 1);
  }
  const qualifiedOnly = parseWorkflow(command, JSON.stringify({ spreadsheet_url: url, range: "'Test! O''Reilly'!R2C1" }));
  assert.equal(qualifiedOnly.sheetName, targetSheet);
  const wrongTab = sheetBrowser({ ...normal, targetAddress, targetSheet, changedAfter: url });
  await assert.rejects(executeWorkflow(command, qualifiedOnly, wrongTab.perform), /EDITORS_TARGET_UNVERIFIED/u);
  const rawId = parseWorkflow(command, JSON.stringify({ spreadsheet_id: 'synthetic_spreadsheet', sheet_name: null, range: 'R2C2' }));
  assert.equal(rawId.url, url.split('#')[0]);
  assert.equal(rawId.firstSheet, true);
  assert.equal(rawId.range, 'B2');
  for (const [changes, code] of [
    [{ range: 'Other!R2C1' }, /EDITORS_TARGET_INVALID/u],
    [{ spreadsheet_id: 'different_spreadsheet', range: 'A2' }, /EDITORS_TARGET_INVALID/u],
    [{ range: 'A2', value_render_option: 'RAW' }, /EDITORS_SPEC_INVALID/u],
    ...['', 'R[1]C2', 'R0C1', 'R2C18279', 'R10000001C1', 'R3C1:R2C2',
      'R2C2:A3', 'R1C1:R51C50', 'A0:A'].map(range => [{ range }, /EDITORS_RANGE_INVALID/u]),
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify({ ...spec, ...changes })), code);
});

test('range pages reassemble 680 physical rows and 11 columns on the exact named tab', async () => {
  const command = 'read-sheet-range';
  const targetAddress = url.replace('gid=12', 'gid=13');
  const targetSheet = 'Exact tab';
  const firstRow = 1129;
  const rows = Array.from({ length: 680 }, (_, row) =>
    Array.from({ length: 11 }, (_, column) => row % 19 === 0 || column % 2 === 0 ? '' : String(row + firstRow)));
  const csvText = 'prior\n'.repeat(firstRow - 1) + rows.map(row => 'before,' + row.join(',') + ',after').join('\n') + '\nnext';
  const request = { spreadsheet_url: url, sheet_name: targetSheet, range: 'R1129C2:R1808C12' };
  const actual = [];
  let offset = 0;
  while (offset !== null) {
    const browser = sheetBrowser({ ...normal, csvText, targetAddress, targetSheet });
    const page = await executeWorkflow(command, parseWorkflow(command, JSON.stringify({ ...request, offset })), browser.perform);
    const startRow = firstRow + offset;
    const endRow = startRow + page.values.length - 1;
    assert.equal(page.sheet, targetSheet);
    assert.equal(page.range, 'B1129:L1808');
    assert.equal(page.pageRange, `B${startRow}:L${endRow}`);
    assert.equal(page.nextOffset, endRow < 1808 ? endRow - firstRow + 1 : null);
    assert.ok(page.values.length > 0 && page.values.length <= 227);
    assert.equal(browser.received(), 1);
    actual.push(...page.values);
    offset = page.nextOffset;
  }
  assert.deepEqual(actual, rows);
  for (const [range, invalidOffset, code] of [
    ['B1129:L1808', 680, 'EDITORS_RANGE_INVALID'],
    ['A1:ZZZ2', 0, 'EDITORS_RANGE_INVALID'],
    ['2:7', 0, 'EDITORS_RANGE_INVALID'],
    ['A1:B2', -1, 'EDITORS_SPEC_INVALID'],
    ['A1:B2', 0.5, 'EDITORS_SPEC_INVALID'],
  ]) {
    assert.throws(() => parseWorkflow(command, JSON.stringify({ ...request, range, offset: invalidOffset })), new RegExp(code));
  }
});

test('range pages resume at the first whole row beyond the UTF-8 budget', async () => {
  const command = 'read-sheet-range';
  const text = 'я'.repeat(4_000);
  const read = (offset, csvText) => executeWorkflow(command, parseWorkflow(command, JSON.stringify({
    url, range: 'A1:B4', offset,
  })), sheetBrowser({ ...normal, csvText }).perform);
  const csvText = `first,${text}\nsecond,${text}\n,\n`;
  const first = await read(0, csvText);
  assert.deepEqual(first.values, [['first', text]]);
  assert.equal(first.pageRange, 'A1:B1');
  assert.equal(first.nextOffset, 1);
  const second = await read(first.nextOffset, csvText);
  assert.deepEqual(second.values, [['second', text], ['', ''], ['', '']]);
  assert.equal(second.pageRange, 'A2:B4');
  assert.equal(second.nextOffset, null);
  await assert.rejects(read(0, text.repeat(2)), /EDITORS_RESULT_TOO_LARGE/u);
});

test('row search scans the whole rectangle and projects cells in requested order after selecting the named sheet', async () => {
  const command = 'search-sheet-rows';
  const targetAddress = url.replace('gid=12', 'gid=13');
  const base = { spreadsheet_url: url, spreadsheet_id: 'synthetic_spreadsheet', query: 'статус',
    sheet_name: "'Test! O''Reilly'", range: "'Test! O''Reilly'!B2:D902", include_header_row: true, header_row: 2,
    return_columns: ['D', 'B'], max_matching_rows: 1 };
  const csvText = 'skip\nunused,Код,статус,Примечание\nunused,001,До СТАТУСа,"A,B\r\nC"\n'
    + '\n'.repeat(898) + 'unused,002,статус,конец\n';
  const input = parseWorkflow(command, JSON.stringify(base));
  const browser = sheetBrowser({ ...normal, csvText, targetAddress, targetSheet: "Test! O'Reilly" });
  const page = await executeWorkflow(command, input, browser.perform);
  assert.deepEqual(page, {
    url: targetAddress, sheet: "Test! O'Reilly", range: 'B2:D902', representation: 'displayed_values', columns: ['D','B'],
    includedHeaderRow: 2, matchingRows: 2, rows: [
      { row: 2, values: ['Примечание','Код'] }, { row: 3, values: ['A,B\r\nC','001'] },
    ],
    truncated: true, truncated_rows: true, truncated_row_count: 1,
    next_page: { sheet_name: base.sheet_name, range: 'B902:D902', header_row: 2 },
  });
  assert.equal(browser.received(), 1);
  const next = sheetBrowser({ ...normal, csvText, targetAddress, targetSheet: "Test! O'Reilly" });
  const resumed = parseWorkflow(command, JSON.stringify({ ...base, ...page.next_page }));
  assert.deepEqual(await executeWorkflow(command, resumed, next.perform), {
    url: targetAddress, sheet: "Test! O'Reilly", range: 'B902:D902', representation: 'displayed_values', columns: ['D','B'],
    includedHeaderRow: null, matchingRows: 1, rows: [{ row: 902, values: ['конец','002'] }], next_page: null,
  });
  assert.equal(next.received(), 1);
  const wrongTab = sheetBrowser({ ...normal, csvText, targetAddress, targetSheet: "Test! O'Reilly", changedAfter: url });
  await assert.rejects(executeWorkflow(command, input, wrongTab.perform), /EDITORS_TARGET_UNVERIFIED/);
});

test('row search honors relative legacy projection, explicit bounds and the scan cap', async () => {
  const name = 'search-sheet-rows';
  const bounded = { spreadsheet_url: url, query: '12,4', start_column: 'B', end_column: 'B', end_row: 3,
    header_row: null, column_numbers: [1], max_rows: 1 };
  const parsed = parseWorkflow(name, JSON.stringify(bounded));
  assert.deepEqual(await executeWorkflow(name, parsed, sheetBrowser(normal).perform), {
    url, sheet: null, range: 'B1:B3', representation: 'displayed_values', columns: ['B'],
    includedHeaderRow: null, matchingRows: 1, rows: [{ row: 2, values: ['12,4'] }], next_page: null,
  });
  const bounds = { spreadsheet_url: 'synthetic_spreadsheet', range: 'A1:J5000', query: 'test' };
  assert.equal(parseWorkflow(name, JSON.stringify(bounds)).id, 'synthetic_spreadsheet');
  for (const [invalid, code] of [
    [{ ...bounds, range: 'A1:J5001' }, 'EDITORS_RANGE_INVALID'],
    [{ ...bounded, column_numbers: [2] }, 'EDITORS_RANGE_INVALID'],
    [{ ...bounds, range: 'Another!A1:B5', sheet_name: 'Target' }, 'EDITORS_TARGET_INVALID'],
    [{ ...bounds, spreadsheet_id: 'different_spreadsheet' }, 'EDITORS_TARGET_INVALID'],
  ]) assert.throws(() => parseWorkflow(name, JSON.stringify(invalid)), new RegExp(code));
});

test('row search pages at UTF-8 boundaries without splitting or replaying a matching row', async () => {
  const name = 'search-sheet-rows';
  const base = { spreadsheet_url: url, range: 'A1:B6', query: 'needle', return_columns: ['B'], header_row: null };
  const content = 'я'.repeat(4000);
  const csvText = `needle,${content}\nskip,x\nNeedle,${content}\nskip,y\nneedle,last\n`;
  const read = (input, text = csvText) => executeWorkflow(name, parseWorkflow(name, JSON.stringify(input)),
    sheetBrowser({ ...normal, csvText: text }).perform);
  const page = await read(base);
  assert.equal(page.matchingRows, 3);
  assert.equal(page.truncated_rows, true);
  assert.equal(page.truncated_row_count, 2);
  assert.equal(page.truncated_columns, undefined);
  assert.deepEqual(page.rows, [{ row: 1, values: [content] }]);
  assert.deepEqual(page.next_page, { sheet_name: null, range: 'A3:B6', header_row: null });
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 14_000);
  const next = await read({ ...base, ...page.next_page });
  assert.deepEqual(next.rows, [{ row: 3, values: [content] }, { row: 5, values: ['last'] }]);
  assert.equal(next.truncated, undefined);
  assert.equal(next.next_page, null);
  assert.equal((await read(base, 'no matches')).next_page, null);
  // Fit two rows exactly, counting the outstanding third match and cursor.
  // One extra byte must move the entire second row to the next page.
  const boundary = { ...base, max_matching_rows: 2 };
  const sample = value => read(boundary, `needle,a\nneedle,${value}\nneedle,last\n`);
  const room = 14_000 - Buffer.byteLength(JSON.stringify(await sample('')));
  const fitting = await sample('x'.repeat(room));
  assert.equal(Buffer.byteLength(JSON.stringify(fitting)), 14_000);
  assert.equal(fitting.truncated_row_count, 1);
  const overflow = await sample('x'.repeat(room + 1));
  assert.equal(overflow.truncated_row_count, 2);
  assert.equal(overflow.next_page.range, 'A2:B6');
  // Never return an empty page pointing back at the row that cannot fit.
  await assert.rejects(read(base, 'needle,' + content.repeat(2)), /EDITORS_RESULT_TOO_LARGE/);
});

test('the packaged CLI exposes only declared passive commands and never returns the inline transfer or its other rows', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'trelio-editors-passive-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  for (const item of artifact.files) {
    const target = join(directory, item.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors, parseCommand } = await import(pathToFileURL(join(directory, 'trelio-google-editors.mjs')));
  const descriptor = JSON.parse(await readFile(join(directory,'trelio-assistant-execution.json'),'utf8'));
  const catalog = await runEditors(['commands'], {});
  // Releasing new package bytes also changes the runtime version reported by
  // its entrypoint. Check the packed executable, which is what the host runs.
  const doctor = await runEditors(['doctor'], {});
  assert.equal(doctor.skillVersion, artifact.skill.runtimeVersion);
  assert.equal(descriptor.schemaVersion, 3);
  // The host rejects the whole policy above 64 prefixes. The interactive CLI
  // can still offer its longer catalog without admitting it to autonomous tasks.
  const allowed = descriptor.taskCommands.flat();
  assert.ok(allowed.length <= 64);
  assert.equal(new Set(allowed).size, allowed.length);
  assert.ok(allowed.every(command => Object.hasOwn(catalog.commands, command)));
  assert.ok(descriptor.readOnlyCommands.every(([command]) => allowed.includes(command)));
  for (const command of ['read-text', 'click', 'type-text', 'add-sheet', 'export-file', 'replace-document-text',
    'append-sheet-rows', 'batch-update-spreadsheet']) assert.ok(allowed.includes(command), command);
  for (const command of ['setup', 'show-login', 'open-manual', 'disconnect', 'bulk-update-file-comments',
    'share-drive-file', 'copy-file-revision', 'convert-office-file', 'batch-update-presentation']) {
    assert.ok(Object.hasOwn(catalog.commands, command), command);
    assert.ok(!allowed.includes(command), command);
  }
  // Fetch can run an explicitly requested native file export. The signed
  // read classification matches literal prefixes, so it cannot attest that
  // only the text or folder arguments ran.
  assert.ok(descriptor.taskCommands.some(args => args[0] === 'fetch-drive-file'));
  assert.ok(!descriptor.readOnlyCommands.some(args => args[0] === 'fetch-drive-file'));
  assert.deepEqual(descriptor.readOnlyCommands.flat().sort(),
    ['commands','guides','doctor','export-slide-thumbnail','inspect-file','get-document','select-sheet','read-sheet-range','find-sheet-rows','search-sheet-rows','read-drive-folder','read-presentation','read-document-structure','find-exported-document-range',
      'read-drive-profile','list-shared-drives','prepare-delete-file','verify-drive-share',
      'read-presentation-structure','read-presentation-outline','read-presentation-text','read-workbook-structure','read-workbook-format-rules','read-workbook-charts','read-sheet-cells','list-drive-folder','list-drive-folder-items','list-drive-folder-page','resolve-drive-folder-item','download-drive-original','read-file-comments','list-file-revisions','select-file-revision','read-drive-metadata','search-drive','recent-drive-files','list-drive-file-versions','fetch-drive-file-version'].sort());

  // Feed the same materialized entrypoint an old and a new host. The old
  // host would persist a normal download if called; reject it before any I/O.
  const markers = ['PRESENTATION','SEMANTIC_CONTROLS','FORM_CHECKS','ATTACHMENT_REDIRECT','EMBEDDED_PICKER','DOCUMENT_REFERENCE']
    .map(name => visualHostMarker(name)).join('\n');
  const oldHost = join(directory,'old.mjs'), host = join(directory,'host.mjs');
  // CW is column 101. The only matches in these rows are just beyond
  // the default projection. Their contents must stay out of a capped page.
  const searchFixture = { ...normal, csvText: csv
    + 'outside needle,before\nfirst Needle,first\nother,middle\nsecond needle,second\nlast,none\noutside needle,after\n'
    + 'code' + ','.repeat(100) + 'details\n'
    + '001' + ','.repeat(100) + 'hidden-hit-one\n'
    + '002' + ','.repeat(100) + 'hidden-hit-two\n' };
  await writeFile(oldHost, markers + "\nexport function runVisualSession(){throw Error('old host should receive no operation')}");
  await writeFile(host, markers + "\nexport const VISUAL_INLINE_TEXT_API='trelio.browser-inline-text/v1';\n" + sheetBrowser.toString()
    + '\nexport const runVisualSession=({operation,args})=>browser.perform(operation,args);\nconst browser=sheetBrowser(' + JSON.stringify(searchFixture) + ');');
  const env = file => ({ TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(file).href, TRELIO_SKILL_ID: 'google-editors-web' });
  const inputModule = join(directory, 'protected-input.mjs');
  await writeFile(inputModule, 'export const readSkillInput = async input => input;');
  const before = await readdir(directory);
  const search = ['search-sheet-rows', '--input-stdin'];
  const searchInput = { spreadsheet_url: url, range: 'A2:B2', query: '001', header_row: null, return_columns: ['B'] };
  assert.equal((await runEditors(search, env(oldHost), searchInput)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.equal((await runEditors(['search-sheet-rows', '--spec', JSON.stringify(searchInput)], env(host))).code, 'EDITORS_COMMAND_INVALID');
  const searchOutput = await runEditors(search, { ...env(host), TRELIO_BROWSER_SESSION_MODULE_URL: pathToFileURL(inputModule).href }, searchInput);
  assert.equal(searchOutput.state, 'ready');
  assert.deepEqual(searchOutput.rows, [{ row: 2, values: ['12,4'] }]);
  assert.ok(!JSON.stringify(searchOutput).includes(searchInput.query));
  const wide = options => runEditors(search, { ...env(host), TRELIO_BROWSER_SESSION_MODULE_URL: pathToFileURL(inputModule).href },
    { spreadsheet_url: url, range: 'A10:CW12', query: 'hidden-hit', include_header_row: true, header_row: 10, ...options });
  const limited = await wide({ max_matching_rows: 1 });
  assert.deepEqual(limited.rows.map(entry => [entry.row, entry.values[0], entry.values.length]),
    [[10, 'code', 100], [11, '001', 100]]);
  assert.equal(limited.truncated, true);
  assert.equal(limited.truncated_columns, true);
  assert.equal(limited.truncated_column_count, 1);
  assert.equal(limited.truncated_rows, true);
  assert.equal(limited.truncated_row_count, 1);
  assert.equal(limited.matchingRows, 2);
  assert.equal(limited.columns.at(-1), 'CV');
  assert.ok(!JSON.stringify(limited).includes('hidden-hit'));
  assert.deepEqual(limited.next_page, { sheet_name: null, header_row: 10, range: 'A12:CW12' });
  const tail = await wide({ ...limited.next_page, max_columns: 2 });
  assert.deepEqual(tail.rows, [{ row: 12, values: ['002', ''] }]);
  assert.equal(tail.next_page, null);
  assert.equal(tail.truncated, true);
  assert.equal(tail.truncated_column_count, 99);
  assert.equal(tail.truncated_rows, undefined);
  for (const selection of [{ return_columns: ['CW','A'] }, { column_numbers: [101,1] }]) {
    const selected = await wide({ ...selection, max_columns: 1 });
    assert.deepEqual(selected.columns, ['CW', 'A']);
    assert.deepEqual(selected.rows.map(entry => entry.values),
      [['details','code'], ['hidden-hit-one','001'], ['hidden-hit-two','002']]);
    assert.equal(selected.truncated, undefined);
    assert.equal(selected.truncated_columns, undefined);
  }
  const first = { row: 5, values: ['first'] }, second = { row: 7, values: ['second'] };
  for (const [options, includedHeaderRow, matchingRows, rows] of [
    [{ include_header_row: true }, null, 2, [first, second]],
    [{ include_header_row: true, header_row: 5 }, 5, 1, [first, second]],
    [{ include_header_row: true, header_row: 3 }, null, 2, [first, second]],
    [{ include_header_row: true, header_row: 9 }, null, 2, [first, second]],
    [{ include_header_row: true, header_row: null }, null, 2, [first, second]],
    [{}, null, 1, [second]],
  ]) {
    const result = await runEditors(search, { ...env(host), TRELIO_BROWSER_SESSION_MODULE_URL: pathToFileURL(inputModule).href }, {
      spreadsheet_url: url, range: 'A5:B8', query: 'needle', return_columns: ['B'], ...options,
    });
    assert.deepEqual(result, { schemaVersion: 1, state: 'ready', url, sheet: null, range: 'A5:B8',
      representation: 'displayed_values', columns: ['B'], includedHeaderRow, matchingRows, rows, next_page: null }, JSON.stringify(options));
  }
  for (const [range, options, header] of [
    ['A4:B8', {}, 4], ['A5:B8', { include_header_row: true }, 1], ['A5:B8', { header_row: null }, null],
  ]) {
    const input = { spreadsheet_url: url, range, query: 'needle', return_columns: ['B'],
      max_matching_rows: 1, ...options };
    const read = extra => runEditors(search, { ...env(host), TRELIO_BROWSER_SESSION_MODULE_URL: pathToFileURL(inputModule).href },
      { ...input, ...extra });
    const page = await read({});
    assert.deepEqual(page.next_page, { sheet_name: null, range: 'A7:B8', header_row: header });
    const last = await read(page.next_page);
    assert.deepEqual([...page.rows, ...last.rows], [first, second]);
    assert.equal(last.next_page, null);
  }
  const comment = ['bulk-update-file-comments', '--input-stdin'];
  const commentInput = { url, comments: [{ content: 'synthetic comment', sheet_cell_range: 'Example!A2' }] };
  const signedInput = JSON.parse(await readFile(join(directory, 'trelio-skill-input.json'), 'utf8'));
  // A single excess entry disables the entire input channel in the host.
  // Exercise the shipped declaration, including commands outside task mode.
  assert.equal(signedInput.schemaVersion, 1);
  assert.ok(signedInput.commands.length <= 16);
  assert.ok((await readFile(join(directory, 'trelio-skill-input.json'))).length <= 2048);
  const inputs = Object.keys(catalog.commands).filter(key => catalog.commands[key].inputStdin === 'json');
  assert.deepEqual(signedInput.commands.map(({ prefix, kind }) => {
    assert.equal(kind, 'json');
    assert.equal(prefix.length, 1);
    return prefix[0];
  }).sort(), inputs.sort());
  assert.ok(!allowed.includes('edit'));
  for (const subcommand of catalog.commands.edit.subcommands) {
    assert.deepEqual(parseCommand(['edit', subcommand, '--input-stdin']), { operation: subcommand, inputStdin: true });
    assert.throws(() => parseCommand([subcommand, '--spec', '{}']), /EDITORS_COMMAND_INVALID/);
    assert.throws(() => parseCommand([subcommand, '--input-stdin']), /EDITORS_COMMAND_INVALID/);
  }
  for (const args of [['edit'], ['edit', 'share-drive-file'], ['edit', 'search-sheet-rows'], ['search-sheet-rows', 'insert-document-text']]) {
    assert.throws(() => parseCommand([...args, '--input-stdin']), /EDITORS_COMMAND_INVALID/);
  }
  assert.ok(signedInput.commands.some(({ prefix, kind }) => prefix.length === 1 && prefix[0] === comment[0] && kind === 'json'));
  assert.equal((await runEditors(comment, { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal((await runEditors(comment, env(oldHost), commentInput)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.equal((await runEditors([comment[0], '--spec', JSON.stringify(commentInput)], env(host))).code, 'EDITORS_COMMAND_INVALID');
  const tsv = ['export-file', '--spec', JSON.stringify({ url, mime_type: 'text/tab-separated-values' })];
  assert.equal((await runEditors(tsv, env(oldHost))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  const epub = ['export-file', '--spec', JSON.stringify({ id: 'synthetic_document_1234', format: 'epub' })];
  assert.equal((await runEditors(epub, env(oldHost))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.equal((await runEditors(['list-shared-drives', '--spec', '{}'], env(oldHost))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  for (const [name, input, key, expected] of [
    ['read-sheet-range', spec, 'values', [['001','12,4']]],
    ['find-sheet-rows', { ...spec, column: 1, value: '001' }, 'matches', [{ row: 2, values: ['001','12,4'] }]],
  ]) {
    const argv = [name, '--spec', JSON.stringify(input)];
    assert.equal((await runEditors(argv, env(oldHost))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
    assert.deepEqual(await runEditors(argv, env(host)), {
      schemaVersion: 1, state: 'ready', sheet: 'Example', range: 'A2:B2', representation: 'displayed_values', [key]: expected,
    });
    assert.equal((await runEditors([...argv,'--operation','download-attachment'], env(host))).code, 'EDITORS_COMMAND_INVALID');
    assert.equal((await runEditors([name,'--spec',JSON.stringify({ ...input, operation: 'click' })], env(host))).code, 'EDITORS_SPEC_INVALID');
  }
  assert.deepEqual(await readdir(directory), before);
});

test('sheet selection accepts only an exact menu item exposed by All sheets and checks its gid or active option', async () => {
  const name = 'select-sheet';
  const input = parseWorkflow(name, JSON.stringify({ url, title: 'Fixture', sheet: 'Example' }));
  const other = url.replace('gid=12', 'gid=13');
  async function select({ unrelatedMenu = false, active = false, next = other }) {
    let view = 'sheet', address = url;
    return executeWorkflow(name, input, async (operation, args) => {
      const base = { kind: 'trelio.browser-text/v1', state: 'ready', reason: 'none', sessionId: 'fixture',
        title: 'Fixture - Google Sheets', documentReference: address };
      if (operation === 'navigate') return base;
      if (operation === 'click') {
        if (args.x === 1 && view === 'sheet') view = 'menu';
        else if (args.x === 2 && view === 'menu') { view = 'selected'; address = next; }
        else assert.fail('unexpected click');
        return base;
      }
      assert.equal(operation, 'read-text');
      const tab = { role: active ? 'option' : 'button', label: 'Example', x: 0, ...(active ? { selected: true } : {}) };
      const controls = [tab, { role: 'button', label: 'All sheets', x: 1 }];
      if (unrelatedMenu || view === 'menu') controls.push({ role: 'menuitem', label: 'Example', x: 2 });
      return { ...base, frameId: 'fresh', scanLimited: false, nextControlsOffset: null, controls };
    });
  }
  assert.deepEqual(await select({}), { sheet: 'Example', url: other });
  assert.deepEqual(await select({ next: url, active: true }), { sheet: 'Example', url });
  await assert.rejects(select({ unrelatedMenu: true }), /EDITORS_TARGET_AMBIGUOUS/);
  await assert.rejects(select({ next: url }), /EDITORS_TARGET_UNVERIFIED/);
  await assert.rejects(select({ next: url.replace('synthetic_spreadsheet','other_spreadsheet') }), /EDITORS_TARGET_UNVERIFIED/);
});
