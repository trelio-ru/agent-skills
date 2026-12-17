import assert from 'node:assert/strict';
import { visualHostMarker } from './fixture-browser-host.mjs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { fixtureArchive } from './fixture-archive.mjs';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';
import { parseCommand, runEditors } from '../scripts/trelio-google-editors.mjs';
import { selectExportedFormulas, selectExportedHeadings, selectExportedSlideText } from '../scripts/office-export.mjs';
import { translateFormulaAfterColumnInsertion, translateFormulaAfterDimensionDeletion, translateFormulaAfterRowInsertion,
  translateFormulaAfterSheetRename } from '../scripts/xlsx-formula-translation.mjs';
import { exportedDocumentFootnotes, exportedDocumentHeadersFooters, exportedDocumentSections, exportedDocumentStructure, exportedDocumentTextRuns,
  exportedPlainDocumentLayout,
  exportedPresentationPageSize, exportedPresentationStructure,
  exportedSheetCells, exportedSheetCellRanges, exportedWorkbookMetadata,
  exportedWorkbookCharts, exportedWorkbookFormatRules, exportedWorkbookNamedRanges, exportedWorkbookTabOrder } from '../scripts/office-structures.mjs';

test('Sheets comment target verifies an omitted active tab against one workbook export', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-comment-tab-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_comments_1234/edit#gid=99';
  const command = 'bulk-update-file-comments';
  const comment = { content: 'Private fixture', sheet_cell_range: 'Current!A1' };
  const spec = parseWorkflow(command, JSON.stringify({ url, comments: [comment, comment] }));
  for (const [mode, code, stage] of [
    ['only_visible', 'EDITORS_UI_UNSUPPORTED', 'sheet_comment_selection'],
    ['active_omitted', 'EDITORS_UI_UNSUPPORTED', 'sheet_comment_selection'],
    ['different_name', 'EDITORS_TARGET_UNVERIFIED', 'sheet_comment_target'],
    ['second_visible', 'EDITORS_UI_UNSUPPORTED', 'sheet_comment_target'],
    ['unexpected_neighbor', 'EDITORS_TARGET_UNVERIFIED', 'sheet_comment_target'],
    ['changed_gid', 'EDITORS_TARGET_UNVERIFIED', 'sheet_comment_target'],
  ]) {
    const showMenu = ['active_omitted', 'unexpected_neighbor'].includes(mode);
    const bytes = fixtureArchive({
      'xl/workbook.xml': `<workbook><sheets><sheet name="${mode === 'different_name' ? 'Other' : 'Current'}" sheetId="5" r:id="main"/>`
        + `<sheet name="Neighbor" state="${showMenu || mode === 'second_visible' ? 'visible' : 'hidden'}" sheetId="9" r:id="other"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
        + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
    });
    const filePath = join(directory, `${mode}.xlsx`);
    await writeFile(filePath, bytes);
    let view = 'editor', panel = false, downloaded = 0, address = url;
    const clicks = [];
    const identity = () => ({ state: 'ready', reason: 'none', sessionId: 'native-test', documentReference: address });
    const controls = {
      editor: [{ label: 'File', role: 'menuitem', x: 1 }, { label: 'Show all comments', role: 'button', x: 4 },
        ...(showMenu ? [{ label: 'All sheets', role: 'button', x: 5 }] : [])],
      file: [{ label: 'Download ►', role: 'menuitem', x: 2 }],
      download: [{ label: 'Microsoft Excel (.xlsx)', role: 'menuitem', x: 3 }],
      tabs: [{ label: mode === 'unexpected_neighbor' ? 'Elsewhere' : 'Neighbor', role: 'menuitem', x: 6 }],
    };
    const perform = async (op, params) => {
      if (op === 'read-text') return { ...identity(), frameId: 'frame', kind: 'trelio.browser-text/v1',
        title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null,
        text: panel ? 'All comments\nFor you\nAll types\nAll sheets\nStart a discussion' : '',
        controls: params.controlView === 'list-items' ? [] : controls[view]
          .filter(item => !params.controlQuery || item.label.includes(params.controlQuery)).map(item => ({ ...item, y: 1 })) };
      if (op === 'click') {
        clicks.push(params.x);
        if (params.x === 4) panel = !panel;
        else view = { 1: 'file', 2: 'download', 5: 'tabs' }[params.x];
        return identity();
      }
      if (op === 'key') {
        assert.equal(view, 'tabs');
        assert.equal(params.key, 'Escape');
        view = 'editor';
        return identity();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(params.x, 3);
      downloaded++;
      view = 'editor';
      if (mode === 'changed_gid') address = url.replace('#gid=99', '#gid=5');
      return { ...identity(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        expiresAt: Date.now() + 60_000, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    await assert.rejects(executeWorkflow(command, spec, perform), error => error.code === code
      && error.stage === stage && error.outcome === 'not_dispatched');
    assert.equal(downloaded, 1, mode);
    const expectedClicks = {
      only_visible: [1, 2, 4, 4], active_omitted: [5, 1, 2, 5, 4, 5, 5, 4], unexpected_neighbor: [5, 1, 2, 5],
    };
    assert.deepEqual(clicks, expectedClicks[mode] ?? [1, 2], mode);
    assert.equal(view, 'editor', 'even an unverified tab roster should be closed');
  }
});

test('range reads select an exact XLSX tab and preserve formula text, scalar types and blanks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-range-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_range_1234/edit#gid=99';
  const parts = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="First" r:id="main"/><sheet name="Current" r:id="second"/>'
      + '<sheet name="Archive" r:id="archive" state="hidden"/></sheets><definedNames>'
      + '<definedName name="First">Current!$A$2:$C$2</definedName>'
      + '<definedName name="First" localSheetId="0">First!$A$2</definedName>'
      + '<definedName name="Current" localSheetId="0">First!$A$2</definedName>'
      + '<definedName name="Starting_At_Two">Current!$A$2:$E</definedName>'
      + '<definedName name="Long_Finite_Range">Current!$A$2:$E$681</definedName>'
      + '<definedName name="Restricted_To_Archive">Archive!$B$2</definedName>'
      + '<definedName name="Union">First!A1,Current!A1</definedName>'
      + '</definedNames></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="second" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="archive" Type="ooxml/worksheet" Target="worksheets/sheet3.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A2"><v>99</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A2"><v>7</v></c><c r="B2"><f>A2+3</f><v>10</v></c>'
      + '<c r="C2" t="inlineStr"><is><t>001</t></is></c><c r="E2" t="b"><v>0</v></c>'
      + '<c r="F2"><f>A2+4</f></c><c r="G2"><f t="shared" si="9"/><v>11</v></c></row>'
      + '<row r="4"><c r="C4" t="inlineStr"><is><t>tail</t></is></c></row><row r="6"><c r="E6" s="1"/></row>'
      + '<row r="9000"><c r="Z9000"><v>77</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet3.xml': '<worksheet><sheetData><row><c r="B2"><v>23</v></c></row></sheetData></worksheet>',
    'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="0"/></cellXfs></styleSheet>',
  };
  const bytes = fixtureArchive(parts);
  const hiddenFirst = fixtureArchive({ ...parts, 'xl/workbook.xml': parts['xl/workbook.xml']
    .replace('name="First" r:id="main"', 'name="First" r:id="main" state="hidden"') });
  const filePath = join(directory, 'example.xlsx');
  const hiddenFirstPath = join(directory, 'hidden-first.xlsx');
  await writeFile(filePath, bytes);
  await writeFile(hiddenFirstPath, hiddenFirst);
  const command = 'read-sheet-range';
  const execute = (args, { showSelected = true, changeAfter = false, changeAfterCsv = false, actions = [],
    firstHidden = false, revealAt, blockRedirectAfter, csvText } = {}) => {
    let view = 'editor', serial = 0, address = url, active = 'Current', revealed = false, redirectBlocked = false;
    const identity = () => ({ state: 'ready', reason: 'none', sessionId: 'native-test', documentReference: address });
    const controls = {
      editor: [{ label: 'File', role: 'menuitem', x: 1 }, { label: 'All sheets', role: 'button', x: 4 }],
      file: [{ label: 'Download ►', role: 'menuitem', x: 2 }],
      download: [{ label: 'Microsoft Excel (.xlsx)', role: 'menuitem', x: 3 },
        { label: 'Comma-separated values (.csv)', role: 'menuitem', x: 6 }],
      tabs: [{ label: 'First', role: 'menuitem', x: 5 }],
    };
    const perform = async (op, params) => {
      if (op === 'navigate') {
        if (redirectBlocked) {
          assert.equal(params.url, address, 'reopen the selected source tab');
          actions.push('reopen:' + active);
          redirectBlocked = false;
        }
        return identity();
      }
      if (op === 'read-text' && redirectBlocked) {
        return { ...identity(), state: 'error', reason: 'navigation_origin_mismatch', documentReference: undefined };
      }
      if (op === 'read-text') return { ...identity(), frameId: String(++serial), kind: 'trelio.browser-text/v1',
        title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null,
        controls: [...(view === 'tabs' && revealAt !== undefined && !revealed
          ? [{ label: 'File', role: 'menuitem', x: 1 }, { label: 'Current', role: 'menuitem', x: 7, y: 30 },
            { label: 'Midway', role: 'menuitem', x: 7, y: 60 }] : controls[view]), ...(view === 'editor' && showSelected
          ? [{ label: active, role: 'option', selected: true }] : [])]
          .filter(item => !params.controlQuery || item.label.includes(params.controlQuery)).map(item => ({ y: 1, ...item })) };
      assert.equal(params.frameId, String(serial));
      if (op === 'scroll') {
        assert.equal(view, 'tabs');
        assert.equal(params.x, 7, 'wheel only over a chooser row, not the File menu');
        const direction = Math.sign(params.deltaY);
        actions.push('scroll:' + direction);
        revealed = direction === revealAt;
        return identity();
      }
      if (op === 'click') {
        if (view === 'tabs' && params.x === 5) {
          actions.push('select:First');
          active = 'First';
          address = url.replace('gid=99', 'gid=40');
          view = 'editor';
          return identity();
        }
        assert.ok(view === 'editor' && [1, 4].includes(params.x) || view === 'file' && params.x === 2);
        view = { 1: 'file', 2: 'download', 4: 'tabs' }[params.x];
        return identity();
      }
      if (op === 'key') {
        assert.equal(view, 'tabs');
        assert.equal(params.key, 'Escape');
        view = 'editor';
        return identity();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(view, 'download');
      if (params.x === 6) {
        assert.equal(params.inlineMimeType, 'text/csv');
        actions.push('csv:' + active);
        view = 'editor';
        if (changeAfterCsv) address = url.replace('gid=99', 'gid=25');
        redirectBlocked = blockRedirectAfter === 'csv';
        return { ...identity(), kind: 'trelio.browser-inline-text/v1', mimeType: 'text/csv',
          text: csvText ?? (active === 'First' ? '\n99\n' : 'header,ignore,extra\n"007","a\nb",,far-right\n\n0\n,,\n') };
      }
      assert.equal(params.x, 3);
      assert.equal(params.inlineMimeType, undefined);
      actions.push('xlsx');
      view = 'editor';
      if (changeAfter) address = url.replace('gid=99', 'gid=40');
      redirectBlocked = blockRedirectAfter === 'xlsx';
      const archive = firstHidden ? hiddenFirst : bytes;
      return { ...identity(), kind: 'trelio.browser-file/v1', filePath: firstHidden ? hiddenFirstPath : filePath,
        sizeBytes: archive.length, expiresAt: Date.now() + 60_000, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sha256: createHash('sha256').update(archive).digest('hex') };
    };
    return executeWorkflow(command, parseWorkflow(command, JSON.stringify(args)), perform);
  };
  const named = { spreadsheet_url: url, sheet_name: 'Current', range: 'R2C1:R2C5' };
  assert.deepEqual(await execute({ ...named, value_render_option: 'UNFORMATTED_VALUE' }), {
    sheet: 'Current', range: 'A2:E2', representation: 'xlsx_values', values: [[7, 10, '001', '', false]],
  });
  const active = { spreadsheet_url: url, range: 'A2:E2', value_render_option: 'FORMULA' };
  for (const showSelected of [true, false]) {
    assert.deepEqual(await execute(active, { showSelected }), {
      sheet: 'Current', range: 'A2:E2', representation: 'xlsx_formulas', values: [[7, '=A2+3', '001', '', false]],
    });
  }
  assert.deepEqual((await execute({ ...active, spreadsheet_url: url.split('#')[0], range: 'A2' })).values, [[99]]);
  const noGid = { spreadsheet_url: url.split('#')[0], range: 'A2' };
  assert.deepEqual((await execute({ ...noGid, value_render_option: 'UNFORMATTED_VALUE' }, { firstHidden: true })).values, [[7]]);
  assert.deepEqual((await execute(noGid, { firstHidden: true, showSelected: false })).values, [['007']]);
  assert.deepEqual((await execute({ ...active, url, spreadsheet_url: null, range: 'A2' })).values, [[7]]);
  assert.deepEqual((await execute({ ...named, range: 'F2', value_render_option: 'FORMULA' })).values, [['=A2+4']]);
  await assert.rejects(execute({ ...named, range: 'F2', value_render_option: 'UNFORMATTED_VALUE' }), /EDITORS_EXPORT_UNVERIFIED/u);
  await assert.rejects(execute({ ...named, range: 'G2', value_render_option: 'FORMULA' }), /EDITORS_EXPORT_UNVERIFIED/u);
  await assert.rejects(execute({ ...active, sheet_name: 'Unknown' }), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(execute(active, { changeAfter: true }), /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(await execute({ ...named, range: 'A2:E', value_render_option: 'UNFORMATTED_VALUE' }), {
    sheet: 'Current', range: 'A2:E', representation: 'xlsx_values',
    values: [[7, 10, '001', '', false], ['', '', '', '', ''], ['', '', 'tail', '', '']],
  });
  assert.deepEqual((await execute({ ...active, range: 'B:B' })).values, [[''], ['=A2+3']]);
  assert.deepEqual((await execute({ ...active, range: '4:4' })).values, [['', '', 'tail']]);
  assert.deepEqual((await execute({ ...active, range: 'E5:E' })).values, []);
  assert.deepEqual((await execute({ url, range: 'A2:C', value_render_option: 'FORMATTED_VALUE' })).values,
    [['007', 'a\nb'], ['', ''], ['0', '']]);
  await assert.rejects(execute({ ...active, range: 'Z:Z' }), /EDITORS_RESULT_TOO_LARGE/u);
  await assert.rejects(execute({ ...active, range: 'A:E' }, { changeAfter: true }), /EDITORS_TARGET_UNVERIFIED/u);
  const typedActions = [];
  assert.deepEqual(await execute({ ...active, range: 'first' }, { actions: typedActions }), {
    sheet: 'Current', range: 'first', resolvedRange: 'A2:C2', representation: 'xlsx_formulas',
    values: [[7, '=A2+3', '001']],
  });
  assert.deepEqual(typedActions, ['xlsx']);
  const pageActions = [];
  const firstPage = await execute({ ...active, range: 'Long_Finite_Range', offset: 0 }, { actions: pageActions });
  assert.equal(firstPage.sheet, 'Current');
  assert.equal(firstPage.resolvedRange, 'A2:E681');
  assert.equal(firstPage.pageRange, 'A2:E501');
  assert.equal(firstPage.nextOffset, 500);
  assert.equal(firstPage.values.length, 500);
  assert.deepEqual(firstPage.values.slice(0, 3), [[7, '=A2+3', '001', '', false], ['', '', '', '', ''], ['', '', 'tail', '', '']]);
  assert.deepEqual(pageActions, ['xlsx']);
  const lastPage = await execute({ ...active, range: 'Long_Finite_Range', offset: firstPage.nextOffset });
  assert.equal(lastPage.pageRange, 'A502:E681');
  assert.equal(lastPage.nextOffset, null);
  assert.deepEqual(lastPage.values, Array.from({ length: 180 }, () => ['', '', '', '', '']));
  const openActions = [];
  assert.deepEqual(await execute({ ...active, range: 'Starting_At_Two', offset: 0 }, { actions: openActions }), {
    sheet: 'Current', range: 'Starting_At_Two', resolvedRange: 'A2:E', representation: 'xlsx_formulas',
    values: [[7, '=A2+3', '001', '', false], ['', '', '', '', ''], ['', '', 'tail', '', '']],
    pageRange: 'A2:E4', nextOffset: null,
  });
  assert.deepEqual(openActions, ['xlsx']);
  // Only Z9000 is occupied. The page must still include column Y and every
  // blank physical row from the requested start, while AA stays trimmed.
  const sparse = await execute({ ...active, range: 'Y:AA', offset: 0 });
  assert.equal(sparse.pageRange, 'Y1:Z833');
  assert.equal(sparse.nextOffset, 833);
  assert.deepEqual(sparse.values, Array.from({ length: 833 }, () => ['', '']));
  const tail = await execute({ ...active, range: 'Y:AA', offset: 8998, value_render_option: 'UNFORMATTED_VALUE' });
  assert.equal(tail.pageRange, 'Y8999:Z9000');
  assert.equal(tail.nextOffset, null);
  assert.deepEqual(tail.values, [['', ''], ['', 77]]);
  await assert.rejects(execute({ ...active, range: 'Y:AA', offset: 9000 }), /EDITORS_RANGE_INVALID/u);
  const empty = await execute({ ...active, range: 'E5:E', offset: 0 });
  assert.deepEqual([empty.values, empty.pageRange, empty.nextOffset], [[], null, null]);
  // One long displayed row per output page. Resume at the next physical row
  // even when the cell count would have allowed the whole range in one page.
  const displayedRange = { url, range: 'B2:D', offset: 0 };
  const cell = 'ab'.repeat(3600);
  const csvText = 'ignored\n,' + cell + '\n,,' + cell + '\n,,,,outside\n';
  const displayStart = await execute(displayedRange, { csvText });
  assert.deepEqual([displayStart.pageRange, displayStart.nextOffset, displayStart.values], ['B2:C2', 1, [[cell, '']]]);
  const displayEnd = await execute({ ...displayedRange, offset: displayStart.nextOffset }, { csvText });
  assert.deepEqual([displayEnd.pageRange, displayEnd.nextOffset, displayEnd.values], ['B3:C3', null, [['', cell]]]);
  const displayedActions = [];
  assert.deepEqual(await execute({ url, range: "'First'" }, { actions: displayedActions }), {
    sheet: 'First', range: "'First'", representation: 'displayed_values', values: [[''], ['99']],
  });
  assert.deepEqual(displayedActions, ['xlsx', 'select:First', 'csv:First']);
  const recoveredCsv = [];
  assert.deepEqual(await execute({ url, range: "'First'" }, { actions: recoveredCsv, blockRedirectAfter: 'csv' }), {
    sheet: 'First', range: "'First'", representation: 'displayed_values', values: [[''], ['99']],
  });
  assert.deepEqual(recoveredCsv, ['xlsx', 'select:First', 'csv:First', 'reopen:First']);
  const recoveredXlsx = [];
  assert.deepEqual(await execute({ ...named, value_render_option: 'UNFORMATTED_VALUE' }, {
    actions: recoveredXlsx, blockRedirectAfter: 'xlsx',
  }), { sheet: 'Current', range: 'A2:E2', representation: 'xlsx_values', values: [[7, 10, '001', '', false]] });
  assert.deepEqual(recoveredXlsx, ['xlsx', 'reopen:Current']);
  assert.deepEqual(await execute({ url, range: 'First', sheet_name: 'First' }), {
    sheet: 'First', range: 'First', resolvedRange: 'A2', representation: 'displayed_values', values: [['99']],
  });
  for (const revealAt of [1, -1]) {
    const actions = [];
    assert.deepEqual(await execute({ url, range: 'First', sheet_name: 'First' }, { revealAt, actions }), {
      sheet: 'First', range: 'First', resolvedRange: 'A2', representation: 'displayed_values', values: [['99']],
    });
    assert.deepEqual(actions, ['xlsx', 'scroll:1', ...(revealAt < 0 ? ['scroll:-1'] : []), 'select:First', 'csv:First']);
  }
  assert.deepEqual((await execute({ ...active, range: 'Current', sheet_name: 'First' })).values, [[99]]);
  assert.deepEqual((await execute({ ...active, range: 'Starting_At_Two' })).values,
    [[7, '=A2+3', '001', '', false], ['', '', '', '', ''], ['', '', 'tail', '', '']]);
  assert.deepEqual(await execute({ ...active, range: 'Restricted_To_Archive' }), {
    sheet: 'Archive', range: 'Restricted_To_Archive', resolvedRange: 'B2', representation: 'xlsx_formulas', values: [[23]],
  });
  const hiddenActions = [];
  await assert.rejects(execute({ url, range: 'Restricted_To_Archive' }, { actions: hiddenActions }),
    /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(hiddenActions, ['xlsx']);
  for (const range of ['Current', 'Union', 'Missing', "'Archive'"]) {
    await assert.rejects(execute({ ...active, range }), /EDITORS_TARGET_UNVERIFIED/u);
  }
  await assert.rejects(execute({ ...active, range: 'Starting_At_Two', sheet_name: 'First' }), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(execute({ url, range: "'First'" }, { changeAfterCsv: true }), /EDITORS_TARGET_UNVERIFIED/u);
});

test('a Sheets formula is pasted once at the verified cell and checked as a formula in XLSX', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'formula-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_formula_1234/edit#gid=99';
  const operation = 'write-sheet-formula';
  const input = { url, sheet: 'Rows', cell: '$b$2', formula: '=A2+3' };
  const parse = change => parseWorkflow(operation, JSON.stringify({ ...input, ...change }));
  assert.equal(parse().cell, 'B2');
  for (const change of [{ cell: 'B2:B2' }, { formula: 'A2+3' }, { formula: '= ' }, { formula: '=A2\n+3' }]) {
    assert.throws(() => parse(change), { code: 'EDITORS_SPEC_INVALID' });
  }
  assert.throws(() => parseCommand(['edit', operation, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal(parseCommand(['edit', operation, '--input-stdin']).inputStdin, true);
  assert.equal((await runEditors(['edit', operation, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');

  function fixture({ losePaste = false, changeAddress = false, literal = false, shared = false } = {}) {
    const state = { pastes: 0, downloads: 0 };
    const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
    let sheetAddress = 'A1', selectedAddress, frameId, serial = 0, menu = 'editor';
    const perform = async (op, args) => {
      if (op === 'navigate') return identity;
      if (op === 'read-text') {
        frameId = 'formula-' + ++serial;
        const controls = [];
        const control = (label, role, x, extra = {}) => controls.push({ label, role, x, y: 1, ...extra });
        if (menu === 'editor') {
          control('File', 'menuitem', 0);
          control('Rows', 'option', 1, { selected: true });
          control('Sheet address', 'textbox', 2);
        }
        if (menu === 'file') control('Download ►', 'menuitem', 4);
        if (menu === 'download') control('Microsoft Excel (.xlsx)', 'menuitem', 5);
        return { ...identity, frameId, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          scanLimited: false, nextControlsOffset: null,
          controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(sheetAddress) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, frameId);
      frameId = undefined;
      if (op === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 4) menu = 'download';
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Control+A') return identity;
        assert.equal(args.key, 'Enter');
        selectedAddress = sheetAddress;
        if (changeAddress) sheetAddress = 'B3';
        return identity;
      }
      if (op === 'type-text') {
        sheetAddress = args.text;
        return identity;
      }
      if (op === 'paste-table') {
        assert.equal(selectedAddress, 'B2');
        assert.equal(args.html, '<table><tbody><tr><td>=A2+3</td></tr></tbody></table>');
        state.pastes += 1;
        if (losePaste) return { ...identity, state: 'error', reason: 'response_lost' };
        return identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      state.downloads += 1;
      const enteredCell = literal ? '<c r="B2" t="inlineStr"><is><t>=A2+3</t></is></c>'
        : shared ? '<c r="B2"><f t="shared" si="0"/><v>10</v></c>'
          : '<c r="B2"><f>A2+3</f><v>10</v></c>';
      const master = shared ? '<row><c r="B1"><f t="shared" si="0" ref="B1:B2">A1+3</f></c></row>' : '';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${master}<row><c r="A2"><v>7</v></c>${state.pastes ? enteredCell : ''}</row></sheetData><mergeCells><mergeCell ref="A4:B4"/></mergeCells></worksheet>`,
      });
      const filePath = join(directory, 'fixture.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    return { state, run: change => executeWorkflow(operation, parse(change), perform, { platform: 'linux' }) };
  }

  for (const options of [{}, { losePaste: true }, { shared: true, losePaste: true }]) {
    const browser = fixture(options);
    assert.deepEqual(await browser.run(), { outcome: 'verified', sheet: 'Rows', url, cell: 'B2', verification: 'xlsx_formulas' });
    assert.deepEqual(browser.state, { pastes: 1, downloads: 2 });
  }
  const literal = fixture({ literal: true });
  const unknown = { code: 'EDITORS_ACTION_UNKNOWN', range: 'B2', outcome: 'unknown' };
  await assert.rejects(literal.run(), { ...unknown, stage: 'formula_readback' });
  assert.deepEqual(literal.state, { pastes: 1, downloads: 2 });
  const wrongCell = fixture({ changeAddress: true });
  await assert.rejects(wrongCell.run(), { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
  assert.deepEqual(wrongCell.state, { pastes: 0, downloads: 1 });
  const merged = fixture();
  await assert.rejects(merged.run({ cell: 'B4' }), { code: 'EDITORS_RANGE_MERGED', outcome: 'not_dispatched' });
  assert.deepEqual(merged.state, { pastes: 0, downloads: 1 });
});

test('the protected Sheets formula grid command checks every paste cell and the rest of the workbook', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'formula-grid-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const command = 'write-sheet-formulas';
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_formula_grid_1234/edit#gid=99';
  const input = { url, sheet: 'Rows', range: '$b$2:$c$3',
    formulas: [['=A2+$A$1', '=B2+1'], ['=A3+$A$1', '=IF(B3<40,"a&b","")']] };

  assert.throws(() => parseCommand(['edit', command, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal(parseCommand(['edit', command, '--input-stdin']).inputStdin, true);
  assert.equal((await runEditors(['edit', command, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');

  const fakeHost = join(directory, 'protected-host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(fakeHost, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let runVisualSession;
      export function useBrowser(perform) { runVisualSession = perform; }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(fakeHost);
  const host = await import(hostUrl.href);
  const run = spec => runEditors(['edit', command, '--input-stdin'], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl.href,
    TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl.href,
  }, Readable.from([JSON.stringify(spec)]));
  host.useBrowser(() => assert.fail('invalid private input must fail before Chromium'));
  for (const formulas of [[], [['=1']], [['=1', '=2'], ['=3']], [[1, '=2'], ['=3', '=4']],
    [['=1', ''], ['=3', '=4']], [['=1', '=\n2'], ['=3', '=4']]]) {
    assert.equal((await run({ ...input, formulas })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal((await run({ ...input, range: 'Other!B2:C3' })).code, 'EDITORS_RANGE_INVALID');

  function fixture(mode) {
    const counts = { pastes: 0, downloads: 0 };
    const urlAfterSelect = mode === 'wrong_gid' ? url.replace('=99', '=9') : url;
    const identity = { state: 'ready', sessionId: 'native-formula-grid', documentReference: url };
    let address = 'A1', selectedAddress, frameId, serial = 0, menu = 'editor', selected = false;
    const filePath = join(directory, mode + '.xlsx');
    const perform = async ({ operation, args, tablePaste }) => {
      assert.equal(tablePaste, true);
      if (operation === 'navigate') return identity;
      if (operation === 'read-text') {
        frameId = 'formula-grid-' + ++serial;
        const controls = [];
        const control = (label, role, x) => controls.push({ label, role, x, y: 1 });
        if (menu === 'editor') {
          control('File', 'menuitem', 0);
          control('Rows', 'button', 1);
          control('Sheet address', 'textbox', 2);
        }
        if (menu === 'file') control('Download ►', 'menuitem', 4);
        if (menu === 'download') control('Microsoft Excel (.xlsx)', 'menuitem', 5);
        return { ...identity, documentReference: selected ? urlAfterSelect : url, frameId,
          kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null,
          controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, frameId);
      frameId = undefined;
      if (operation === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 1) selected = true;
        if (args.x === 4) menu = 'download';
        return identity;
      }
      if (operation === 'key') {
        if (['Control+A', 'Meta+A'].includes(args.key)) return identity;
        assert.equal(args.key, 'Enter');
        selectedAddress = address;
        if (mode === 'wrong_selection') address = 'B2:C4';
        return identity;
      }
      if (operation === 'type-text') {
        address = args.text;
        return identity;
      }
      if (operation === 'paste-table') {
        assert.equal(selectedAddress, 'B2:C3');
        assert.equal(args.html, '<table><tbody><tr><td>=A2+$A$1</td><td>=B2+1</td></tr>'
          + '<tr><td>=A3+$A$1</td><td>=IF(B3&lt;40,&quot;a&amp;b&quot;,&quot;&quot;)</td></tr></tbody></table>');
        counts.pastes++;
        if (mode === 'reply_lost') return { ...identity, state: 'error', reason: 'response_lost' };
        return identity;
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      counts.downloads++;
      if (mode === 'export_refused' && counts.downloads === 2) {
        return { ...identity, state: 'error', reason: 'attachment_unsupported' };
      }
      const after = counts.pastes > 0 || mode === 'unchanged';
      const b2 = '<c r="B2"><f t="shared" si="0" ref="B2:B3">A2+$A$1</f><v>11</v></c>';
      const b3 = '<c r="B3"><f t="shared" si="0"/><v>12</v></c>';
      const c2 = mode === 'written_literal' ? '<c r="C2" t="inlineStr"><is><t>=B2+1</t></is></c>'
        : '<c r="C2"><f>B2+1</f><v>12</v></c>';
      const c3 = mode === 'partial' ? '' : '<c r="C3" t="str"><f>IF(B3&lt;40,"a&amp;b","")</f><v>a&amp;b</v></c>';
      const a2 = after && mode === 'outside_changed' ? '99' : '10';
      const format = after && mode === 'outside_style' ? 1 : 0;
      const neighbor = after && mode === 'neighbor_changed' ? '16' : '15';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Neighbor" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
          + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"><v>1</v></c></row>'
          + `<row><c r="A2" s="${format}"><v>${a2}</v></c>${after ? b2 + c2 : ''}<c r="D2"><f>B2+1</f><v>${after ? 12 : 1}</v></c></row>`
          + `<row><c r="A3"><v>11</v></c>${after ? b3 + c3 : ''}</row></sheetData>`
          + (mode === 'merged' ? '<mergeCells><mergeCell ref="A2:B2"/></mergeCells>' : '') + '</worksheet>',
        'xl/worksheets/sheet2.xml': `<worksheet><sheetData><row><c r="B2"><v>${neighbor}</v></c></row></sheetData></worksheet>`,
        'xl/styles.xml': '<styleSheet><fonts><font/><font><b/></font></fonts>'
          + '<cellXfs><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>',
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length, expiresAt: Date.now() + 60_000,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    return { counts, perform };
  }

  for (const mode of ['ok', 'reply_lost', 'export_refused', 'unchanged', 'written_literal', 'partial', 'outside_changed',
    'outside_style', 'neighbor_changed', 'merged', 'wrong_selection', 'wrong_gid']) {
    const { counts, perform } = fixture(mode);
    host.useBrowser(perform);
    const result = await run(input);
    if (['ok', 'reply_lost', 'export_refused', 'unchanged'].includes(mode)) {
      const unchanged = mode === 'unchanged';
      assert.deepEqual(result, { schemaVersion: 1, state: 'ready', outcome: unchanged ? 'unchanged' : 'verified', sheet: 'Rows',
        url, range: 'B2:C3', cellsWritten: unchanged ? 0 : 4, verification: 'xlsx_workbook_formulas' }, mode);
      assert.deepEqual(counts, { pastes: unchanged ? 0 : 1, downloads: unchanged ? 1 : mode === 'export_refused' ? 3 : 2 }, mode);
    } else if (['merged', 'wrong_selection', 'wrong_gid'].includes(mode)) {
      assert.equal(result.outcome, 'not_dispatched', mode);
      assert.equal(result.code, mode === 'merged' ? 'EDITORS_RANGE_MERGED' : 'EDITORS_TARGET_UNVERIFIED', mode);
      assert.deepEqual(counts, { pastes: 0, downloads: mode === 'wrong_gid' ? 0 : 1 }, mode);
    } else {
      assert.equal(result.outcome, 'unknown', mode);
      assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN', mode);
      assert.equal(result.stage, 'formulas_readback', mode);
      assert.equal(result.range, 'B2:C3', mode);
      assert.deepEqual(counts, { pastes: 1, downloads: 2 }, mode);
    }
  }
});

// Exercise the shipped stdin entry point with a table-paste host. These
// workflows only need whole-workbook downloads, so it has no inline CSV API.
async function packagedSheetBrowser(directory) {
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const output = join(directory, 'package');
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(directory, 'protected-host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let runVisualSession;
      export function useBrowser(perform) { runVisualSession = perform; }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(hostFile).href, host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  return { runPackaged, host, env };
}

test('Sheets connector batches bind the native gid and stop after verified writes when a later step is uncertain', async t => {
  const command = 'batch-update-spreadsheet';
  const id = 'synthetic_ordered_batch_01';
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`;
  const value = userEnteredValue => ({ userEnteredValue });
  const fields = 'userEnteredValue';
  const requests = [
    { appendCells: { sheetId: 0, fields, rows: [{ values: [value({ numberValue: 11 }), value({ boolValue: true })] }] } },
    { updateCells: { start: { sheetId: 0, rowIndex: 1, columnIndex: 1 }, fields,
      rows: [{ values: [value({ formulaValue: '=A2+1' })] }] } },
    { repeatCell: { range: { sheetId: 0, startRowIndex: 1, endRowIndex: 2, endColumnIndex: 1 },
      fields: 'userEnteredFormat.textFormat.bold', cell: { userEnteredFormat: { textFormat: { bold: true } } } } },
  ];
  const input = { spreadsheet_id: id, requests };
  const parse = spec => parseWorkflow(command, JSON.stringify(spec));
  const plan = parse(input);
  assert.equal(parseCommand([command, '--input-stdin']).inputStdin, true);
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  for (const invalid of [
    { ...input, include_spreadsheet_in_response: true },
    { ...input, requests: [requests[0], { appendCells: { ...requests[0].appendCells, tableId: 'native-table' } }] },
    { ...input, requests: [requests[0], { updateCells: { ...requests[1].updateCells,
      rows: [{ values: [value({ formulaValue: 'not a formula' }), value({ stringValue: 'literal' })] }] } }] },
    { ...input, requests: [requests[0], { repeatCell: { ...requests[2].repeatCell, fields: 'userEnteredFormat' } }] },
    { ...input, requests: [requests[0], { updateCells: { fields,
      range: { sheetId: 0, endRowIndex: 2, endColumnIndex: 1 }, rows: [{ values: [value({ formulaValue: '=A1+1' }), {}] }] } }] },
  ]) assert.throws(() => parse(invalid), { code: 'EDITORS_SPEC_INVALID' });

  const bulkRows = Array.from({ length: 680 }, (_, row) => Array.from({ length: 11 }, (_, column) =>
    `${row + 1}.${column + 1}`));
  bulkRows[0][0] = '001';
  bulkRows[340][4] = 'line 1\nline 2';
  bulkRows[679][10] = '=literal';
  const bulkRequest = { appendCells: { sheetId: 0, fields,
    rows: bulkRows.map(row => ({ values: row.map(stringValue => value({ stringValue })) })) } };

  const directory = await mkdtemp(join(tmpdir(), 'sheet-ordered-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { runPackaged, host, env } = await packagedSheetBrowser(directory);
  const bulkModes = ['bulk_ok', 'bulk_tail_changed', 'bulk_prior_changed', 'bulk_neighbor_changed',
    'bulk_readback_offline', 'bulk_readback_redirect_blocked', 'bulk_duplicate', 'bulk_formula',
    'bulk_lost_reply', 'bulk_export_refused'];
  for (const scenario of ['ok', 'concurrent_before', 'concurrent_after', 'inside_style_changed',
    'wrong_gid', 'wrong_second_gid', 'merged_target', ...bulkModes, ...bulkModes.map(mode => 'direct_' + mode)]) await t.test(scenario, async () => {
    const direct = scenario.startsWith('direct_');
    const mode = direct ? scenario.slice('direct_'.length) : scenario;
    const bulk = mode.startsWith('bulk_');
    const identity = { state: 'ready', sessionId: 'ordered-batch-owner',
      documentReference: mode === 'wrong_gid' ? url.replace('=0', '=4') : url };
    const nameBox = 'Sheet address', button = 'Bold (Ctrl+B)';
    let serial = 0, frameId, menu = 'editor', address = 'A1', selected = 'A1', downloads = 0;
    let pastes = 0, clicks = 0, external = false, afterPasteDownloads = 0;
    let pastedRows;
    const filePath = join(directory, scenario + '.xlsx');
    const control = (label, role, x, extra) => ({ label, role, x, y: 1, ...extra });
    const views = {
      editor: [control('File', 'menuitem', 0), control('Rows', 'option', 1, { selected: true }),
        control(nameBox, 'textbox', 2), control(button, 'button', 3)],
      file: [control('Download ►', 'menuitem', 4)], download: [control('Microsoft Excel (.xlsx)', 'menuitem', 5)],
    };
    const perform = async (op, args) => {
      if (op === 'navigate') {
        if (mode === 'bulk_readback_redirect_blocked') assert.equal(afterPasteDownloads, 0,
          'receipt recovery must not reopen an editor after the batch writes');
        assert.ok(args.url === url || mode === 'wrong_second_gid' && args.url === url.replace('=0', '=44'));
        return identity;
      }
      if (op === 'read-text') {
        if (afterPasteDownloads && mode === 'bulk_readback_redirect_blocked') {
          return { ...identity, state: 'error', reason: 'navigation_origin_mismatch', documentReference: undefined };
        }
        if (pastedRows && mode === 'bulk_readback_offline') {
          return { ...identity, state: 'error', reason: 'document_blocked',
            documentDiagnostic: { stage: 'response_rejected', frame: 'main', networkError: true } };
        }
        frameId = 'batch-' + ++serial;
        return { ...identity, frameId, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          scanLimited: false, nextControlsOffset: null,
          controls: views[menu].filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === nameBox && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, frameId);
      if (op === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 4) menu = 'download';
        if (args.x === 3) {
          assert.equal(pastes, 2);
          assert.equal(args.expectedButtonLabel, button);
          assert.equal(selected, 'A2');
          clicks++;
        }
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Enter') selected = address;
        else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
        return identity;
      }
      if (op === 'type-text') { address = args.text; return identity; }
      if (op === 'paste-table') {
        pastes++;
        if (bulk) {
          assert.equal(selected, 'A1129');
          // Build the next XLSX from the actual clipboard values. A fixture
          // that always exports the requested values cannot catch a broken paste.
          const observedRows = Array.from(args.html.matchAll(/<tr>(.*?)<\/tr>/gu), ([, row]) =>
            Array.from(row.matchAll(/<td data-sheets-value='([^']+)'>/gu), ([, data]) => JSON.parse(data)));
          assert.deepEqual(observedRows, bulkRows.map(row => row.map(cell => ({ 1: 2, 2: cell }))));
          pastedRows = observedRows.map(row => row.map(cell => cell[2]));
          if (mode === 'bulk_lost_reply') return { ...identity, state: 'error', reason: 'operation_failed' };
          return identity;
        }
        assert.equal(selected, pastes === 1 ? 'A2' : 'B2');
        if (pastes === 1) assert.match(args.html, /data-sheets-value='[^']+'>11<\/td><td data-sheets-value='[^']+'>TRUE<\/td>/u);
        else assert.match(args.html, /<td>=A2\+1<\/td>/u);
        return identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      downloads++;
      assert.equal(args.inlineMimeType, undefined);
      if (pastedRows) afterPasteDownloads++;
      if (mode === 'bulk_export_refused' && afterPasteDownloads === 1) {
        return { ...identity, state: 'error', reason: 'attachment_unsupported' };
      }
      if (mode === 'concurrent_before' && downloads === 4) external = true;
      const neighborChanged = mode === 'concurrent_after' && pastes >= 2 || mode === 'bulk_neighbor_changed' && pastedRows;
      const neighbor = neighborChanged ? 31 : 30;
      const newBold = mode === 'inside_style_changed' ? 1 : 0;
      const before = bulk ? Array.from({ length: 1127 }, (_, index) => {
        const row = index + 1;
        const cell = row === 1 && mode === 'bulk_prior_changed' && pastedRows ? -1 : row;
        return `<row r="${row}"><c r="A${row}"><v>${cell}</v></c></row>`;
      }).join('') + '<row r="1128"><c r="A1128" t="str"><f>""</f><v></v></c></row>' : '<row><c r="A1"><v>7</v></c></row>';
      const added = bulk ? (pastedRows ?? []).map((cells, index) => {
        const row = 1129 + index;
        return `<row r="${row}">` + cells.map((cell, column) => {
          // A formula with the same displayed result is not the literal input.
          if (mode === 'bulk_formula' && row === 1129 && column === 0) {
            return '<c r="A1129" t="str"><f>"001"</f><v>001</v></c>';
          }
          const stored = mode === 'bulk_tail_changed' && row === 1808 && column === 10 ? '=wrong' : cell;
          return `<c r="${String.fromCharCode(65 + column)}${row}" t="inlineStr"><is><t xml:space="preserve">${stored}</t></is></c>`;
        }).join('') + '</row>';
      }).join('') : pastes ? `<row><c r="A2" s="${clicks ? 1 : 0}"><v>11</v></c>`
        + (pastes === 1 ? '<c r="B2" t="b"><v>1</v></c>' : `<c r="B2" s="${newBold}"><f>A2+1</f><v>12</v></c>`) + '</row>' : '';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="rows"/><sheet name="Other" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rows" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
          + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><fonts><font><name val="Arial"/></font><font><name val="Arial"/><b/></font></fonts>'
          + '<cellXfs><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + before + added
          + (mode === 'bulk_duplicate' && pastedRows ? '<row r="1809"><c r="A1809"><v>1</v></c></row>' : '')
          + (external ? '<row><c r="A4"><v>901</v></c></row>' : '') + '</sheetData>'
          + (mode === 'merged_target' ? '<mergeCells><mergeCell ref="A2:B2"/></mergeCells>' : '') + '</worksheet>',
        'xl/worksheets/sheet2.xml': `<worksheet><sheetData><row><c r="A1"><v>${neighbor}</v></c></row></sheetData></worksheet>`,
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const verified = ['bulk_ok', 'bulk_lost_reply', 'bulk_export_refused'].includes(mode);
    if (direct) {
      host.useBrowser(({ operation, args }) => perform(operation, args));
      const result = await runPackaged(['append-sheet-rows', '--input-stdin'], env,
        Readable.from([JSON.stringify({ url, sheet: 'Rows', rows: bulkRows })]));
      if (verified) {
        assert.deepEqual(result, { schemaVersion: 1, state: 'ready', outcome: 'verified', sheet: 'Rows',
          url, range: 'A1129:K1808', rowsAdded: 680 });
      } else {
        assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
        assert.equal(result.outcome, 'unknown');
        assert.equal(result.stage, 'append_readback');
        assert.equal(result.range, 'A1129:K1808');
        if (mode === 'bulk_readback_offline') assert.equal(result.browser.reason, 'document_blocked');
        if (mode === 'bulk_readback_redirect_blocked') assert.equal(result.browser.reason, 'navigation_origin_mismatch');
      }
      assert.equal(pastes, 1);
      assert.deepEqual(pastedRows, bulkRows);
      if (verified) assert.equal(afterPasteDownloads, mode === 'bulk_export_refused' ? 2 : 1);
      return;
    }
    let request = plan;
    if (bulk) request = parse({ ...input, requests: [bulkRequest] });
    if (mode === 'wrong_second_gid') request = parse({ ...input, requests: [requests[0],
      { updateCells: { ...requests[1].updateCells, start: { ...requests[1].updateCells.start, sheetId: 44 } } }, requests[2]] });
    const result = executeWorkflow(command, request, perform);
    if (bulk) {
      if (verified) {
        assert.deepEqual((await result).batch, { requested: 1, verified: 1, applied: 1, steps: [
          { request: 'appendCells', sheetId: 0, range: 'A1129:K1808', outcome: 'verified' },
        ] });
      } else {
        await assert.rejects(result, error => {
          assert.equal(error.code, 'EDITORS_ACTION_UNKNOWN');
          assert.equal(error.outcome, 'unknown');
          assert.equal(error.batch.verified, 0);
          assert.equal(error.batch.stoppedAt, 1);
          if (mode === 'bulk_readback_offline') assert.deepEqual(error.browser, {
            operation: 'read-text', reason: 'document_blocked',
            detail: { stage: 'response_rejected', frame: 'main', networkError: true },
          });
          if (mode === 'bulk_readback_redirect_blocked') assert.deepEqual(error.browser, {
            operation: 'read-text', reason: 'navigation_origin_mismatch',
          });
          return true;
        });
      }
      assert.equal(pastes, 1);
      if (mode === 'bulk_readback_redirect_blocked') assert.equal(afterPasteDownloads, 1);
      assert.deepEqual(pastedRows, bulkRows);
    } else if (mode === 'ok') {
      assert.deepEqual((await result).batch, { requested: 3, verified: 3, applied: 3, steps: [
        { request: 'appendCells', sheetId: 0, range: 'A2:B2', outcome: 'verified' },
        { request: 'updateCells', sheetId: 0, range: 'B2', outcome: 'verified' },
        { request: 'repeatCell', sheetId: 0, range: 'A2', outcome: 'verified' },
      ] });
      assert.deepEqual([pastes, clicks], [2, 1]);
    } else {
      const changed = ['concurrent_after', 'inside_style_changed'].includes(mode);
      const applied = changed || mode === 'concurrent_before';
      const outcome = changed ? 'unknown' : applied ? 'partial' : 'not_dispatched';
      await assert.rejects(result, error => error.outcome === outcome && error.batch.verified === Number(applied)
        && error.batch.stoppedAt === (applied || ['merged_target', 'wrong_second_gid'].includes(mode) ? 2 : 1));
      assert.deepEqual([pastes, clicks], [changed ? 2 : applied ? 1 : 0, 0]);
      assert.equal(external, mode === 'concurrent_before');
    }
  });
});

test('Sheets assigns mixed values, formulas and clears with ordered nonoverlapping native pastes', async t => {
  const command = 'batch-update-spreadsheet';
  const spreadsheet_id = 'synthetic_mixed_batch_123';
  const url = `https://docs.google.com/spreadsheets/d/${spreadsheet_id}/edit#gid=0`;
  const directory = await mkdtemp(join(tmpdir(), 'sheet-mixed-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const field = (kind, value) => ({ userEnteredValue: { [kind + 'Value']: value } });
  const rows = [
    { values: [field('formula', '=A1+1'), field('number', 7), field('string', '=literal')] },
    { values: [field('formula', '=C3+1'), field('string', '001')] },
  ];
  const update = { updateCells: { fields: 'userEnteredValue', rows, range: {
    sheetId: 0, startRowIndex: 2, endRowIndex: 5, startColumnIndex: 1, endColumnIndex: 4,
  } } };
  const append = { appendCells: { sheetId: 0, fields: 'userEnteredValue', rows: [
    { values: [field('number', 2), field('formula', '=A3+10'), field('string', '=literal')] },
    { values: [field('number', 3), field('formula', '=A4+10'), field('bool', true)] },
  ] } };
  const start = { updateCells: { fields: 'userEnteredValue', start: { sheetId: 0, rowIndex: 2, columnIndex: 1 }, rows: [
    { values: [field('number', 17), {}, field('formula', '=B3+1')] },
    {},
    { values: [field('bool', false), field('string', 'end')] },
    { values: [] },
  ] } };
  const skip = { updateCells: { ...start.updateCells, rows: [{}, { values: [] }] } };
  const shorterAppend = { appendCells: { ...append.appendCells, rows: [
    append.appendCells.rows[0], { values: append.appendCells.rows[1].values.slice(0, 2) },
  ] } };
  const updateBlocks = [
    ['B3:B4', { B3: ['formula', '=A1+1'], B4: ['formula', '=C3+1'] }],
    ['C3:D4', { C3: ['number', 7], D3: ['string', '=literal'], C4: ['string', '001'], D4: ['blank', ''] }],
    ['B5:D5', { B5: ['blank', ''], C5: ['blank', ''], D5: ['blank', ''] }],
  ];
  const appendBlocks = [
    ['A3:A4', { A3: ['number', 2], A4: ['number', 3] }],
    ['B3:B4', { B3: ['formula', '=A3+10'], B4: ['formula', '=A4+10'] }],
    ['C3:C4', { C3: ['string', '=literal'], C4: ['bool', true] }],
  ];
  const startBlocks = [
    ['B3:C3', { B3: ['number', 17], C3: ['blank', ''] }],
    ['D3', { D3: ['formula', '=B3+1'] }],
    ['B5:C5', { B5: ['bool', false], C5: ['string', 'end'] }],
  ];
  const shorterAppendBlocks = [...appendBlocks.slice(0, 2), ['C3', { C3: ['string', '=literal'] }]];
  const plan = request => parseWorkflow(command, JSON.stringify({ spreadsheet_id, requests: [request] }));
  const archiveRows = cells => {
    const data = Object.entries(cells).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b));
    const cell = ([address, [kind, value]]) => {
      if (kind === 'formula' && value === '=""') return `<c r="${address}" t="str"><f>""</f><v></v></c>`;
      if (kind === 'formula') return `<c r="${address}"><f>${value.slice(1)}</f><v>9</v></c>`;
      if (kind === 'string') return `<c r="${address}" t="inlineStr"><is><t>${value}</t></is></c>`;
      if (kind === 'bool') return `<c r="${address}" t="b"><v>${Number(value)}</v></c>`;
      return `<c r="${address}"><v>${value}</v></c>`;
    };
    return '<worksheet><sheetData>' + data.map(entry => '<row>' + cell(entry) + '</row>').join('') + '</sheetData></worksheet>';
  };
  for (const mode of ['update', 'append', 'formula_as_text', 'formula_validation_lost', 'concurrent', 'merged', 'ragged_start',
    'ragged_append', 'ragged_touched_merge', 'all_omitted']) await t.test(mode, async () => {
    const appending = ['append', 'ragged_append'].includes(mode);
    const raggedStart = ['ragged_start', 'ragged_touched_merge'].includes(mode);
    const expected = mode === 'all_omitted' ? [] : raggedStart ? startBlocks
      : mode === 'ragged_append' ? shorterAppendBlocks : appending ? appendBlocks : updateBlocks;
    const request = mode === 'all_omitted' ? skip : raggedStart ? start
      : mode === 'ragged_append' ? shorterAppend : appending ? append : update;
    const book = { A1: ['number', 3], B2: ['formula', '=""'],
      ...(!appending && { D4: ['formula', '=A1'], B5: ['number', 9], C5: ['string', 'old'], D5: ['formula', '=A1+3'] }),
      ...(raggedStart && { C3: ['number', 99], B4: ['number', 23] }) };
    const identity = { state: 'ready', sessionId: 'mixed-workbook-fixture', documentReference: url };
    const calls = [];
    let neighbor = 900, serial = 0, modeView = 'editor', address = 'A1', selected = 'A1', downloads = 0;
    const path = join(directory, mode + '.xlsx');
    const control = (label, role, x, selected = false) => ({ label, role, x, y: 1, selected });
    const menus = { editor: [control('File', 'menuitem', 0), control('Rows', 'option', 1, true), control('Sheet address', 'textbox', 2)],
      file: [control('Download ►', 'menuitem', 3)], download: [control('Microsoft Excel (.xlsx)', 'menuitem', 4)] };
    const fake = async (op, args) => {
      if (op === 'navigate') return identity;
      if (op === 'read-text') return { ...identity, frameId: String(++serial), kind: 'trelio.browser-text/v1',
        title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null,
        controls: menus[modeView].filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
          state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      assert.equal(args.frameId, String(serial));
      if (op === 'click') { modeView = { 0: 'file', 2: 'editor', 3: 'download' }[args.x]; return identity; }
      if (op === 'key') {
        if (args.key === 'Enter') selected = address;
        else assert.equal(args.key, 'Control+A');
        return identity;
      }
      if (op === 'type-text') { address = args.text; return identity; }
      if (op === 'paste-table') {
        const [range, values] = expected[calls.length];
        assert.equal(selected, range);
        const htmlCells = [...args.html.matchAll(/<td(?: data-sheets-value='([^']+)')?>(.*?)<\/td>/gu)];
        assert.equal(htmlCells.length, Object.keys(values).length);
        for (const [[cell, [kind, value]], [, typed, label]] of Object.entries(values).map((cell, index) => [cell, htmlCells[index]])) {
          if (kind === 'formula') {
            assert.equal(typed, undefined);
            assert.equal(label, value);
          } else {
            const type = { blank: 2, string: 2, number: 3, bool: 4 }[kind];
            assert.deepEqual(JSON.parse(typed), { 1: type, [type]: kind === 'bool' ? Number(value) : value });
          }
          if (kind === 'blank') delete book[cell];
          else book[cell] = [mode === 'formula_as_text' && calls.length === 0 ? 'string' : kind, value];
        }
        calls.push(range);
        return calls.length === 2 ? { ...identity, state: 'error', reason: 'response_lost' } : identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(modeView, 'download');
      modeView = 'editor';
      if (++downloads === 4 && mode === 'concurrent') neighbor++;
      const current = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Other" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': archiveRows(book).replace('</worksheet>',
          (mode === 'merged' ? '<mergeCells><mergeCell ref="D4:D5"/></mergeCells>' : '')
          + (mode === 'ragged_start' ? '<mergeCells><mergeCell ref="B4:C4"/></mergeCells>' : '')
          + (mode === 'ragged_touched_merge' ? '<mergeCells><mergeCell ref="B5:C5"/></mergeCells>' : '')
          + (mode === 'formula_validation_lost' && calls.length === 0
            ? '<dataValidations><dataValidation type="whole" sqref="B3"><formula1>7</formula1></dataValidation></dataValidations>' : '')
          + '</worksheet>'),
        'xl/worksheets/sheet2.xml': archiveRows({ A1: ['number', neighbor] }),
      });
      await writeFile(path, current);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath: path, sizeBytes: current.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(current).digest('hex') };
    };
    const result = executeWorkflow(command, plan(request), fake, { platform: 'linux' });
    if (['update', 'append', 'ragged_start', 'ragged_append'].includes(mode)) {
      const range = appending ? 'A3:C4' : 'B3:D5';
      assert.deepEqual((await result).batch.steps, [{ request: appending ? 'appendCells' : 'updateCells', sheetId: 0, range, outcome: 'verified' }]);
      assert.deepEqual(calls, expected.map(([range]) => range));
      assert.deepEqual([book.B2, neighbor], [['formula', '=""'], 900]);
      if (mode === 'ragged_start') {
        assert.deepEqual([book.B4, book.D4, book.D5], [['number', 23], ['formula', '=A1'], ['formula', '=A1+3']]);
        assert.equal(book.C3, undefined);
      } else if (mode === 'ragged_append') assert.equal(book.C4, undefined);
      else if (appending) assert.deepEqual(book.C4, ['bool', true]);
      else assert.ok(!book.D4 && !book.B5 && !book.C5 && !book.D5);
    } else if (mode === 'all_omitted') {
      assert.equal((await result).batch.steps[0].outcome, 'unchanged');
      assert.deepEqual(book.D4, ['formula', '=A1']);
      assert.deepEqual(calls, []);
      assert.equal(downloads, 1);
    } else if (['merged', 'ragged_touched_merge'].includes(mode)) {
      await assert.rejects(result, { code: 'EDITORS_RANGE_MERGED', outcome: 'not_dispatched' });
      assert.deepEqual(calls, []);
    } else {
      const concurrent = mode === 'concurrent';
      await assert.rejects(result, {
        code: concurrent ? 'EDITORS_EXPORT_UNVERIFIED' : 'EDITORS_ACTION_UNKNOWN', outcome: concurrent ? 'partial' : 'unknown',
        reference: { kind: 'spreadsheets', url, sheet: 'Rows', range: 'B3:D5', verifiedBlocks: Number(concurrent),
          appliedBlocks: Number(concurrent), ...(concurrent && { lastVerifiedRange: 'B3:B4' }) },
      });
      assert.deepEqual(calls, ['B3:B4']);
    }
  });
});

test('Sheets updateCells clears uncovered literal positions with one bounded native paste', async t => {
  const command = 'batch-update-spreadsheet';
  const id = 'synthetic_ordered_clear_02';
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=8`;
  const range = { sheetId: 8, startRowIndex: 1, startColumnIndex: 1, endRowIndex: 4, endColumnIndex: 4 };
  const fields = 'userEnteredValue';
  const write = userEnteredValue => ({ userEnteredValue });
  const rows = [{ values: [write({ numberValue: 17 })] },
    { values: [write({ boolValue: false }), {}, write({ stringValue: '=literal' })] }];
  const update = { range, fields, rows };
  const input = (...edits) => ({ spreadsheet_id: id, requests: edits.map(updateCells => ({ updateCells })) });
  const directory = await mkdtemp(join(tmpdir(), 'sheet-ordered-clear-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fakeHost = join(directory, 'protected-host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(fakeHost, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
    export let runVisualSession;
    export function useBrowser(perform) { runVisualSession = perform; }
    export async function readSkillInput(stdin) { let body = ''; for await (const chunk of stdin) body += chunk; return JSON.parse(body); }
  `);
  const hostUrl = pathToFileURL(fakeHost);
  const host = await import(hostUrl.href);
  const run = (...edits) => runEditors([command, '--input-stdin'], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl.href,
    TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl.href,
  }, Readable.from([JSON.stringify(input(...edits))]));
  host.useBrowser(() => assert.fail('invalid later updateCells must fail before Chromium'));
  for (const invalid of [
    { ...update, range: { ...range, endColumnIndex: undefined } },
    { ...update, range: { ...range, endColumnIndex: 2 } },
    { ...update, range: { ...range, endRowIndex: 100_000 }, rows: [] },
    { ...update, rows: [{ values: [write({ stringValue: '&'.repeat(120_000) })] }] },
    { ...update, rows: [{ values: [write({ formulaValue: 'not a formula' })] }] },
    { ...update, rows: [{ values: [write({ stringValue: '' })] }] },
  ]) assert.equal((await run(update, invalid)).code, 'EDITORS_SPEC_INVALID');
  for (const tooFar of [{ startRowIndex: 1_048_576, endRowIndex: 1_048_577 }, { startColumnIndex: 16_384, endColumnIndex: 16_385 }]) {
    assert.equal((await run(update, { fields, range: { ...range, ...tooFar } })).code, 'EDITORS_RANGE_INVALID');
  }

  for (const mode of ['padded_lost_ack', 'padded_first_export_refused', 'all_blank', 'empty_string', 'formula_left',
    'note_lost', 'validation_lost', 'other_tab', 'unreadable_baseline']) await t.test(mode, async () => {
    const identity = { state: 'ready', sessionId: 'native-clear-owner', documentReference: url };
    const filePath = join(directory, mode + '.xlsx');
    let serial = 0, frameId, menu = 'editor', address = 'A1', selected, pastes = 0, readbacks = 0, verifiedClipboard = false;
    const control = (label, role, x, extra) => ({ label, role, x, y: 1, ...extra });
    const controls = {
      editor: [control('File', 'menuitem', 0), control('Rows', 'option', 1, { selected: true }),
        control('Sheet address', 'textbox', 2)],
      file: [control('Download ►', 'menuitem', 4)], download: [control('Microsoft Excel (.xlsx)', 'menuitem', 5)],
    };
    host.useBrowser(async ({ operation, args, tablePaste }) => {
      if (operation === 'navigate') { assert.equal(args.url, url); return identity; }
      if (operation === 'read-text') {
        frameId = 'range-clear-' + ++serial;
        return { ...identity, frameId, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          scanLimited: false, nextControlsOffset: null,
          controls: controls[menu].filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, frameId);
      if (operation === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 4) menu = 'download';
        return identity;
      }
      if (operation === 'type-text') { address = args.text; return identity; }
      if (operation === 'key') { if (args.key === 'Enter') selected = address; return identity; }
      if (operation === 'paste-table') {
        assert.equal(++pastes, 1, 'a lost or conflicting read-back never replays paste or starts the next step');
        assert.equal(tablePaste, true);
        assert.equal(selected, 'B2:D4');
        const cells = [...args.html.matchAll(/<td data-sheets-value='([^']+)'/gu)].map(match => JSON.parse(match[1]));
        assert.equal(cells.length, 9);
        const blank = { 1: 2, 2: '' };
        assert.deepEqual(cells, mode === 'all_blank' ? Array(9).fill(blank)
          : [{ 1: 3, 3: 17 }, blank, blank, { 1: 4, 4: 0 }, blank, { 1: 2, 2: '=literal' }, blank, blank, blank]);
        verifiedClipboard = true;
        if (mode === 'padded_lost_ack') return { ...identity, state: 'error', reason: 'operation_failed' };
        return identity;
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      if (pastes && ++readbacks === 1 && mode === 'padded_first_export_refused') {
        return { ...identity, state: 'error', reason: 'attachment_unsupported' };
      }
      const output = !pastes ? '<row r="2"><c r="B2"><v>5</v></c><c r="C2" s="1"><v>6</v></c><c r="D2"><f>""</f><v/></c></row>'
        + '<row r="4"><c r="D4"><v>10</v></c></row>'
        : '<row r="2"><c r="C2" s="1"/>' + (mode === 'all_blank' ? '' : '<c r="B2"><v>17</v></c>')
          + (mode === 'empty_string' ? '<c r="D2" t="inlineStr"><is><t></t></is></c>' : '')
          + (mode === 'formula_left' ? '<c r="D2" t="str"><f>""</f><v/></c>' : '') + '</row>'
          + (mode === 'all_blank' ? '' : '<row r="3"><c r="B3" t="b"><v>0</v></c><c r="D3" t="inlineStr"><is><t>=literal</t></is></c></row>');
      const validation = pastes && mode === 'validation_lost' ? ''
        : '<dataValidations><dataValidation type="whole" sqref="D4"><formula1>1</formula1></dataValidation></dataValidations>';
      const comments = mode === 'unreadable_baseline' ? '<comments/>'
        : '<comments><commentList>' + (pastes && mode === 'note_lost' ? ''
          : '<comment ref="C2"><text><t>Keep this note</t></text></comment>') + '</commentList></comments>';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Other" state="hidden" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
          + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><fonts><font/><font><b/></font></fonts>'
          + '<cellXfs><xf numFmtId="0" fontId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>9</v></c></row>' + output
          + '</sheetData>' + validation + '</worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="2"><c r="B2"><v>'
          + (pastes && mode === 'other_tab' ? 100 : 99) + '</v></c></row></sheetData></worksheet>',
        'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="note" Type="ooxml/comments" Target="../comments1.xml"/></Relationships>',
        'xl/comments1.xml': comments,
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    if (mode.startsWith('padded_') || mode === 'all_blank') {
      const result = await run(mode === 'all_blank' ? { range, fields } : update);
      assert.equal(result.outcome, 'verified');
      assert.deepEqual(result.batch.steps, [{ request: 'updateCells', sheetId: 8, range: 'B2:D4', outcome: 'verified' }]);
    } else {
      const result = await run(update, update);
      assert.equal(result.outcome, mode === 'unreadable_baseline' ? 'not_dispatched' : 'unknown');
      assert.equal(result.batch.stoppedAt, 1);
      assert.equal(result.batch.verified, 0);
    }
    assert.equal(pastes, mode === 'unreadable_baseline' ? 0 : 1);
    assert.equal(readbacks, mode === 'unreadable_baseline' ? 0 : mode === 'padded_first_export_refused' ? 2 : 1);
    assert.equal(verifiedClipboard, mode !== 'unreadable_baseline');
  });
});

test('Sheets text formatting verifies each requested toggle and preserves every other observed property', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-bold-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'bold.xlsx');
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_format_1234/edit#gid=99';
  const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
  const button = 'Полужирный (⌘B)';
  const nameBox = 'Sheet address';
  const operation = 'format-sheet-range';
  const input = { url, sheet: 'Rows', range: '$B$2', bold: true };
  const batchCommand = 'batch-update-spreadsheet';
  const mask = 'userEnteredFormat.textFormat';
  const parseBatchFormat = (userEnteredFormat, fields, endRowIndex = 2) => parseWorkflow(batchCommand, JSON.stringify({
    spreadsheet_url: url, requests: [{ repeatCell: { range: {
      sheetId: 99, startRowIndex: 1, endRowIndex, startColumnIndex: 1, endColumnIndex: 2,
    }, fields, cell: { userEnteredFormat } } }],
  }));
  const parseBatch = (textFormat, fields, endRowIndex) => parseBatchFormat({ textFormat }, fields, endRowIndex);
  assert.throws(() => parseBatch({ bold: true }, mask), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseBatch({ italic: true }, mask + '.bold'), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseBatch({ italic: true, fontSize: 14 }, mask + '(italic,fontSize)'), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseBatch({ italic: true, bold: true }, mask + '(italic,italic)'), { code: 'EDITORS_SPEC_INVALID' });
  assert.deepEqual(parseBatch({ italic: true, bold: false }, 'userEnteredFormat(textFormat(italic,bold))').steps[0].spec.font,
    { italic: true, bold: false });
  assert.throws(() => parseCommand(['edit', operation, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal(parseCommand(['edit', operation, '--input-stdin']).inputStdin, true);
  assert.throws(() => parseWorkflow(operation, JSON.stringify({ ...input, bold: 'true' })), { code: 'EDITORS_SPEC_INVALID' });

  function fixture({ alreadyBold = false, initial = {}, changeNeighbor = false, missingItalic = false, mixedItalic = false,
    wrongUnderline = false, missingVertical = false, verticalChangesBold = false, boldDropsNote = false } = {}) {
    const format = { bold: alreadyBold, italic: false, underline: false, strikethrough: false, ...initial };
    const fields = Object.keys(format), applied = [];
    let clicks = 0, downloads = 0, serial = 0, address = 'A1', selected, menu = 'editor';
    const alignment = { horizontal: 'left', vertical: 'top' };
    const control = (label, role, x, extra) => ({ label, role, x, y: 1, ...extra });
    const views = {
      editor: [control('File', 'menuitem', 0), control('Rows', 'option', 1, { selected: true }),
        control(nameBox, 'textbox', 2), control(button, 'button', 3), control('Format', 'menuitem', 7),
        ...(!missingItalic ? [control('Italic (Ctrl+I)', 'button', 6)] : []),
        control('Horizontal align', 'button', 11), ...(!missingVertical ? [control('Vertical align', 'button', 12)] : [])],
      file: [control('Download ►', 'menuitem', 4)],
      download: [control('Microsoft Excel (.xlsx)', 'menuitem', 5)],
      format: [control('Text ►', 'menuitem', 8)],
      text: [control('Underline (Ctrl+U)', 'menuitemcheckbox', 9), control('Strikethrough', 'menuitem', 10)],
      horizontal: [control('Right', 'button', 13)],
      vertical: [control('Bottom', 'button', 14)],
    };
    const perform = async (op, args) => {
      if (op === 'navigate') return identity;
      if (op === 'read-text') {
        return { ...identity, frameId: String(++serial), kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          scanLimited: false, nextControlsOffset: null,
          controls: views[menu].filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === nameBox && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(serial));
      if (op === 'click') {
        if (args.x === 13 || args.x === 14) {
          assert.equal(selected, 'B2');
          const [axis, label] = args.x === 13 ? ['horizontal', 'Right'] : ['vertical', 'Bottom'];
          assert.equal(menu, axis);
          assert.equal(args.expectedButtonLabel, label);
          alignment[axis] = label.toLowerCase();
          clicks++;
          applied.push(axis);
          if (verticalChangesBold && axis === 'vertical') format.bold = false;
          menu = 'editor';
          return { ...identity, state: 'error', reason: 'response_lost' };
        }
        const field = { 3: 'bold', 6: 'italic', 9: 'underline', 10: 'strikethrough' }[args.x];
        if (field) {
          assert.equal(args.expectedButtonLabel, { bold: button, italic: 'Italic (Ctrl+I)' }[field]);
          assert.equal(selected, 'B2');
          clicks++;
          applied.push(field);
          format[field] = !format[field];
          if (wrongUnderline && field === 'underline') format.italic = false;
          menu = 'editor';
          return { ...identity, state: 'error', reason: 'response_lost' };
        }
        menu = { 0: 'file', 2: 'editor', 4: 'download', 7: 'format', 8: 'text', 11: 'horizontal', 12: 'vertical' }[args.x];
        assert.ok(menu);
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Enter') selected = address;
        else assert.equal(args.key, 'Control+A');
        return identity;
      }
      if (op === 'type-text') {
        address = args.text;
        return identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      downloads++;
      const neighbor = changeNeighbor && clicks ? 43 : 42;
      const fontIds = Object.fromEntries(fields.map((name, bit) => [name, 2 ** bit]));
      const style = fields.reduce((id, name) => format[name] ? id + fontIds[name] : id, 0);
      const styles = Array.from({ length: 16 }, (_, id) => id);
      const fonts = styles.map(id => '<font><name val="Arial"/>'
        + fields.map((name, bit) => id & 2 ** bit ? '<' + ['b', 'i', 'u', 'strike'][bit] + '/>' : '').join('')
        + '</font>').join('');
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Neighbor" r:id="neighbor"/><sheet name="Empty" r:id="empty"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="neighbor" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="empty" Type="ooxml/worksheet" Target="worksheets/sheet3.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><fonts>' + fonts + '</fonts><cellXfs>'
          + styles.map(id => `<xf numFmtId="0" fontId="${id}"/>`).join('')
          + `<xf numFmtId="0" fontId="${style}"><alignment horizontal="${alignment.horizontal}" vertical="${alignment.vertical}"/></xf>`
          + '</cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row><c r="A2"><v>7</v></c><c r="B2" s="${styles.length}"><f>A2+3</f><v>10</v></c></row>`
          + (mixedItalic ? '<row r="3"><c r="B3" s="2"><v>9</v></c></row>' : '') + '</sheetData></worksheet>',
        'xl/worksheets/sheet2.xml': `<worksheet><sheetData><row><c r="A1"><v>${neighbor}</v></c></row></sheetData></worksheet>`,
        'xl/worksheets/sheet3.xml': '<worksheet><sheetData/></worksheet>',
        ...(!boldDropsNote || !applied.includes('bold') ? {
          'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="note" Type="ooxml/comments" Target="../comments1.xml"/></Relationships>',
          'xl/comments1.xml': '<comments><commentList><comment ref="B2"><text><t>Keep this note</t></text></comment></commentList></comments>',
        } : {}),
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    return { counts: () => ({ clicks, downloads }), applied,
      run: (command = operation, spec = parseWorkflow(operation, JSON.stringify(input))) =>
        executeWorkflow(command, spec, perform, { platform: 'linux' }) };
  }

  const changed = fixture();
  assert.deepEqual(await changed.run(), { sheet: 'Rows', url, range: 'B2', bold: true,
    verification: 'xlsx_workbook_formatting', outcome: 'verified' });
  assert.deepEqual(changed.counts(), { clicks: 1, downloads: 2 });
  const already = fixture({ alreadyBold: true });
  assert.equal((await already.run()).outcome, 'unchanged');
  assert.deepEqual(already.counts(), { clicks: 0, downloads: 1 });
  const otherSheet = fixture({ changeNeighbor: true });
  await assert.rejects(otherSheet.run(), { code: 'EDITORS_ACTION_UNKNOWN', range: 'B2', outcome: 'unknown' });
  assert.deepEqual(otherSheet.counts(), { clicks: 1, downloads: 2 });
  const combined = fixture({ initial: { strikethrough: true } });
  const change = parseBatch({ bold: true, italic: true, underline: true, strikethrough: false },
    [`${mask}.bold`, `${mask}.italic`, `${mask}.underline`, `${mask}.strikethrough`].join(', '));
  assert.equal((await combined.run(batchCommand, change)).batch.verified, 1);
  assert.deepEqual(combined.applied, ['bold', 'italic', 'underline', 'strikethrough']);
  const unsupported = fixture({ missingItalic: true });
  await assert.rejects(unsupported.run(batchCommand, parseBatch({ bold: true, italic: true }, mask + '(bold,italic)')), {
    code: 'EDITORS_UI_UNSUPPORTED', outcome: 'partial',
    reference: { kind: 'spreadsheets', url, sheet: 'Rows', range: 'B2', appliedFormatting: { bold: true } },
  });
  assert.deepEqual(unsupported.applied, ['bold']);
  const mixed = fixture({ mixedItalic: true });
  await assert.rejects(mixed.run(batchCommand, parseBatch({ bold: true, italic: true }, mask + '(bold,italic)', 3)), {
    code: 'EDITORS_UI_UNSUPPORTED', stage: 'format_range_baseline', outcome: 'not_dispatched',
  });
  assert.deepEqual(mixed.applied, []);
  const unverified = fixture({ wrongUnderline: true });
  await assert.rejects(unverified.run(batchCommand, parseBatch({ italic: true, underline: true }, mask + '(italic,underline)')), {
    code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown',
    reference: { kind: 'spreadsheets', url, sheet: 'Rows', range: 'B2', appliedFormatting: { italic: true } },
  });
  assert.deepEqual(unverified.applied, ['italic', 'underline']);

  const grouped = 'userEnteredFormat(horizontalAlignment,textFormat(bold),verticalAlignment)';
  const dotted = 'userEnteredFormat.textFormat.bold, userEnteredFormat.horizontalAlignment, userEnteredFormat.verticalAlignment';
  const targetFormat = { horizontalAlignment: 'RIGHT', textFormat: { bold: true }, verticalAlignment: 'BOTTOM' };
  for (const fields of [grouped, dotted]) {
    const request = parseBatchFormat(targetFormat, fields);
    const browser = fixture();
    const result = await browser.run(batchCommand, request);
    assert.deepEqual(result.batch, { requested: 1, applied: 1, verified: 1,
      steps: [{ request: 'repeatCell', sheetId: 99, range: 'B2', outcome: 'verified' }] });
    assert.deepEqual(browser.counts(), { clicks: 3, downloads: 5 }, 'the three controls reuse each verified XLSX');
    assert.deepEqual(browser.applied, ['bold', 'horizontal', 'vertical']);
    const repeated = await browser.run(batchCommand, request);
    assert.equal(repeated.batch.steps[0].outcome, 'unchanged');
    assert.deepEqual(browser.applied, ['bold', 'horizontal', 'vertical']);
  }
  assert.throws(() => parseBatchFormat(targetFormat, grouped + ',userEnteredFormat.verticalAlignment'), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseBatchFormat(targetFormat, 'userEnteredFormat(horizontalAlignment,verticalAlignment)'), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseBatchFormat({ ...targetFormat, verticalAlignment: undefined }, grouped), { code: 'EDITORS_SPEC_INVALID' });

  const lostNote = fixture({ boldDropsNote: true });
  await assert.rejects(lostNote.run(batchCommand, parseBatchFormat(targetFormat, grouped)), {
    code: 'EDITORS_ACTION_UNKNOWN', range: 'B2', outcome: 'unknown',
    batch: { requested: 1, applied: 0, verified: 0, steps: [], stoppedAt: 1, stepOutcome: 'unknown' },
  });
  assert.deepEqual(lostNote.applied, ['bold'], 'a damaged export cannot become the baseline for alignment');

  for (const [options, expected, dispatched] of [
    [{ missingVertical: true }, ['EDITORS_UI_UNSUPPORTED', 'partial'], ['bold', 'horizontal']],
    [{ verticalChangesBold: true }, ['EDITORS_ACTION_UNKNOWN', 'unknown'], ['bold', 'horizontal', 'vertical']],
  ]) {
    const browser = fixture(options);
    const plan = parseBatchFormat(targetFormat, grouped);
    // The following request must not run after any partial or uncertain
    // field in the original connector request.
    plan.steps.push(parseBatch({ italic: true }, mask + '.italic').steps[0]);
    await assert.rejects(browser.run(batchCommand, plan), {
      code: expected[0], outcome: expected[1],
      reference: { kind: 'spreadsheets', url, sheet: 'Rows', range: 'B2',
        appliedFormatting: { bold: true, horizontalAlignment: 'RIGHT' } },
      batch: { requested: 2, applied: 0, verified: 0, steps: [], stoppedAt: 1, stepOutcome: expected[1] },
    });
    assert.deepEqual(browser.applied, dispatched);
  }
});

test('the packaged Sheets alignment verifies each axis without repeating an uncertain click', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-alignment-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const output = join(directory, 'package');
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(directory, 'host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let VISUAL_LABELLED_BUTTON_API;
      export let runVisualSession;
      export function useFixture(perform, labelled = true) {
        runVisualSession = perform;
        VISUAL_LABELLED_BUTTON_API = labelled ? 'trelio.visual-labelled-button/v1' : null;
      }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(hostFile).href, host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const id = 'synthetic_alignment_1234';
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=99`;
  const mask = 'userEnteredFormat.horizontalAlignment';
  const alignmentRequest = (field, alignment, fields, extra) => ({ repeatCell: {
    range: { sheetId: 99, startRowIndex: 1, endRowIndex: 3, startColumnIndex: 1, endColumnIndex: 2 }, fields,
    cell: { userEnteredFormat: { [field]: alignment, ...extra } },
  } });
  const request = (alignment, fields = mask, extra) => alignmentRequest('horizontalAlignment', alignment, fields, extra);
  const verticalMask = 'userEnteredFormat.verticalAlignment';
  const verticalRequest = (alignment, fields = verticalMask, extra) => alignmentRequest('verticalAlignment', alignment, fields, extra);
  const run = (...requests) => runPackaged(['batch-update-spreadsheet', '--input-stdin'], env,
    Readable.from([JSON.stringify({ spreadsheet_id: id, requests })]));
  host.useFixture(() => assert.fail('invalid request reached the browser'));
  for (const invalid of [request(['LEFT']), request('HORIZONTAL_ALIGN_UNSPECIFIED'), request('RIGHT', 'userEnteredFormat'),
    request('RIGHT', mask, { verticalAlignment: 'TOP' }), request('RIGHT', mask + ',userEnteredFormat.textFormat.bold'),
    verticalRequest('CENTER'), verticalRequest('TOP', mask), verticalRequest('BOTTOM', verticalMask, { horizontalAlignment: 'LEFT' })]) {
    assert.equal((await run(invalid)).code, 'EDITORS_SPEC_INVALID');
  }
  host.useFixture(() => assert.fail('unlabelled host reached the browser'), false);
  assert.equal((await run(request('CENTER'))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');

  function fixture({ russian, vertical, lost, partial, wrongSelection, wrongGid, changedNeighbor, changedOtherAlignment,
    changedRule, ambiguous } = {}) {
    const axis = vertical ? 'vertical' : 'horizontal';
    const otherAxis = vertical ? 'horizontal' : 'vertical';
    const values = vertical ? ['top', 'center', 'bottom'] : ['left', 'center', 'right'];
    const labels = vertical
      ? russian ? ['По верхнему краю', 'По центру', 'По нижнему краю'] : ['Top', 'Middle', 'Bottom']
      : russian ? ['По левому краю', 'По центру', 'По правому краю'] : ['Left', 'Center', 'Right'];
    const horizontal = russian ? 'Горизонтальное выравнивание' : 'Horizontal align';
    const verticalLabel = russian ? 'Вертикальное выравнивание' : 'Vertical align';
    const toolbar = vertical ? verticalLabel : horizontal;
    const identity = { state: 'ready', sessionId: 'native-alignment-test', documentReference: url };
    const clicks = [];
    let panel = 'editor', address = 'A1', selected, serial = 0, downloads = 0;
    let first = values[0], second;
    const control = (label, role, x, extra) => ({ label, role, x, y: 1, ...extra });
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') {
        assert.equal(args.url, url);
        panel = 'editor';
        return identity;
      }
      if (operation === 'read-text') {
        const editor = [control('File', 'menuitem', 0), control('Rows', 'option', 1, { selected: true }),
          control('Sheet address', 'textbox', 2), control(horizontal, 'button', 3), control(verticalLabel, 'button', 4)];
        const controls = {
          editor, file: [control('Download ►', 'menuitem', 5)], download: [control('Microsoft Excel (.xlsx)', 'menuitem', 6)],
          alignment: labels.map((label, index) => control(label, index === 1 ? 'button' : 'menuitem', 7 + index)),
        }[panel];
        if (panel === 'alignment' && ambiguous) controls.push(control(labels[1], 'menuitem', 10));
        const documentReference = panel === 'alignment' && wrongGid ? url.replace('=99', '=9') : url;
        return { ...identity, documentReference, frameId: String(++serial), kind: 'trelio.browser-text/v1',
          title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null,
          controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address)
              && !(panel === 'alignment' && wrongSelection) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'click') {
        if (args.x >= 7) {
          assert.equal(panel, 'alignment');
          assert.equal(selected, 'B2:B3');
          assert.equal(args.expectedButtonLabel, args.x === 8 ? labels[1] : undefined);
          first = values[args.x - 7];
          if (!partial) second = first;
          clicks.push(first);
          panel = 'editor';
          return lost ? { ...identity, state: 'error', reason: 'response_lost' } : identity;
        }
        assert.notEqual(args.x, vertical ? 3 : 4, 'the picker for the other axis is never used');
        const toolbarX = vertical ? 4 : 3;
        if (args.x === toolbarX) assert.equal(args.expectedButtonLabel, toolbar);
        panel = { 0: 'file', 2: 'editor', [toolbarX]: 'alignment', 5: 'download' }[args.x];
        assert.ok(panel);
        return identity;
      }
      if (operation === 'key') {
        if (args.key === 'Enter') selected = address;
        else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
        return identity;
      }
      if (operation === 'type-text') { address = args.text; return identity; }
      assert.equal(operation, 'download-attachment');
      assert.equal(panel, 'download');
      panel = 'editor';
      downloads++;
      const xf = (alignment, other = '') => `<xf numFmtId="0"><alignment ${axis}="${alignment}"${other}/></xf>`;
      const styles = values.map(alignment => xf(alignment));
      const other = changedOtherAlignment && clicks.length ? 'center' : vertical ? 'left' : 'top';
      const styledFormula = values.indexOf(first) + 1 + styles.length;
      const blank = second ? `<row r="3"><c r="B3" s="${values.indexOf(second) + 1}"/></row>` : '';
      const rule = '<dataValidations><dataValidation type="whole" operator="greaterThan" sqref="B3"><formula1>'
        + (changedRule && clicks.length ? '1' : '0') + '</formula1></dataValidation></dataValidations>';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="rows"/><sheet name="Neighbor" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rows" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/>' + styles.join('')
          + values.map(alignment => xf(alignment, ` ${otherAxis}="${other}"`)).join('') + '</cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="2"><c r="A2"><v>7</v></c><c r="B2" s="${styledFormula}"><f>A2+3</f><v>10</v></c></row>${blank}</sheetData>${rule}</worksheet>`,
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>'
          + (changedNeighbor && clicks.length ? '43' : '42') + '</v></c></row></sheetData></worksheet>',
      });
      const filePath = join(directory, 'book.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    return { clicks, downloads: () => downloads };
  }

  const changed = fixture({ russian: true, lost: true });
  const result = await run(request('RIGHT', 'userEnteredFormat(horizontalAlignment)'), request('RIGHT'), request('LEFT'), request('CENTER'));
  assert.equal(result.state, 'ready', JSON.stringify(result));
  assert.deepEqual(result.batch.steps.map(({ range, outcome }) => [range, outcome]),
    [['B2:B3', 'verified'], ['B2:B3', 'unchanged'], ['B2:B3', 'verified'], ['B2:B3', 'verified']]);
  assert.deepEqual(changed.clicks, ['right', 'left', 'center']);
  assert.ok(changed.downloads() >= 4);
  const english = fixture();
  assert.equal((await run(request('CENTER'))).batch?.verified, 1);
  assert.deepEqual(english.clicks, ['center']);
  for (const options of [{ wrongSelection: true }, { wrongGid: true }, { ambiguous: true }]) {
    const browser = fixture(options);
    assert.equal((await run(request('CENTER'))).outcome, 'not_dispatched');
    assert.deepEqual(browser.clicks, []);
  }
  for (const options of [{ partial: true, lost: true }, { changedNeighbor: true }, { changedOtherAlignment: true }, { changedRule: true }]) {
    const browser = fixture(options);
    const stopped = await run(request('RIGHT'), request('LEFT'));
    assert.equal(stopped.code, 'EDITORS_ACTION_UNKNOWN', JSON.stringify(stopped));
    assert.equal(stopped.stage, 'sheet_alignment_readback');
    assert.equal(stopped.batch.stoppedAt, 1);
    assert.deepEqual(browser.clicks, ['right']);
  }
  const verticalRussian = fixture({ vertical: true, russian: true, lost: true });
  const verticalResult = await run(verticalRequest('MIDDLE', 'userEnteredFormat(verticalAlignment)'),
    verticalRequest('MIDDLE'), verticalRequest('BOTTOM'), verticalRequest('TOP'));
  assert.equal(verticalResult.state, 'ready', JSON.stringify(verticalResult));
  assert.deepEqual(verticalResult.batch.steps.map(({ outcome }) => outcome), ['verified', 'unchanged', 'verified', 'verified']);
  assert.deepEqual(verticalRussian.clicks, ['center', 'bottom', 'top']);
  const verticalEnglish = fixture({ vertical: true });
  assert.equal((await run(verticalRequest('BOTTOM'))).batch?.verified, 1);
  assert.deepEqual(verticalEnglish.clicks, ['bottom']);
  const changedHorizontal = fixture({ vertical: true, changedOtherAlignment: true });
  const stopped = await run(verticalRequest('BOTTOM'), verticalRequest('TOP'));
  assert.equal(stopped.code, 'EDITORS_ACTION_UNKNOWN', JSON.stringify(stopped));
  assert.equal(stopped.batch.stoppedAt, 1);
  assert.deepEqual(changedHorizontal.clicks, ['bottom']);
});

test('the packaged Sheets freeze step verifies each selected pane and preserves both worksheets', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-freeze-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { runPackaged, host, env } = await packagedSheetBrowser(directory);
  const id = 'synthetic_sheet_freeze_book_01';
  const url = `https://docs.google.com/spreadsheets/d/${id}/edit#gid=99`;
  const rows = 'frozenRowCount', cols = 'frozenColumnCount';
  const request = (gridProperties, fields = Object.keys(gridProperties).map(field => 'gridProperties.' + field).join(',')) =>
    ({ updateSheetProperties: { fields, properties: { sheetId: 99, gridProperties } } });
  const run = (...requests) => runPackaged(['batch-update-spreadsheet', '--input-stdin'], env, Readable.from([JSON.stringify({
    spreadsheet_id: id, requests,
  })]));
  host.useBrowser(() => assert.fail('invalid field masks must stop before Chromium'));
  for (const invalid of [request({ [rows]: -1 }), request({ [rows]: '2' }), request({ [rows]: 0.5 }),
    request({ [rows]: 1_048_577 }), request({ [cols]: 16_385 }), request({}, 'gridProperties.' + rows),
    request({ [rows]: 1, [cols]: 2 }, 'gridProperties.' + rows), request({ [rows]: 1 }, '*'),
    request({ [rows]: 1 }, 'gridProperties.' + rows + ',' + rows),
    request({ [rows]: 2 }, 'gridProperties.' + rows + ',gridProperties.' + rows)]) {
    assert.equal((await run(invalid)).code, 'EDITORS_SPEC_INVALID');
  }

  function fixture({ start = [1, 1], russian, lost, wrongNumber, wrongSelection, wrongBook,
    changedNeighbor, changedOtherAxis, unchanged, missingColumns, initialMerge } = {}) {
    const writes = [], selections = [];
    let [frozenRows, frozenColumns] = start;
    let address = 'A1', selected = 'A1', menu = 'editor', serial = 0, downloads = 0;
    const foreign = url.replace(id, 'synthetic_foreign_freeze_book');
    const state = () => ({ state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-owner',
      title: 'Workbook - Google Sheets', scanLimited: false, nextControlsOffset: null,
      documentReference: wrongBook && writes.length ? foreign : url });
    const actions = new Map();
    const apply = (axis, count) => {
      writes.push([axis, count]);
      if (!unchanged) {
        if (axis === rows) frozenRows = count;
        else frozenColumns = count;
        if (changedOtherAxis && axis === rows) frozenColumns = 0;
      }
      menu = 'editor';
      return lost ? { ...state(), state: 'error', reason: 'response_lost' } : undefined;
    };
    const pane = (x, y) => x || y ? `<sheetViews><sheetView><pane state="frozen" xSplit="${x}.0" ySplit="${y}.0"/></sheetView></sheetViews>` : '';
    host.useBrowser(async ({ operation, args }) => {
      if (operation === 'navigate') { assert.equal(args.url, url); return state(); }
      if (operation === 'read-text') {
        actions.clear();
        const controls = [];
        const item = (role, label, action, attrs = {}) => {
          const x = controls.length + 10;
          if (action) actions.set(x, action);
          controls.push({ role, label, x, y: 1, ...attrs });
        };
        if (menu === 'file') item('menuitem', 'Download', () => { menu = 'download'; });
        else if (menu === 'download') item('menuitem', 'Microsoft Excel (.xlsx)');
        else if (menu === 'view') item('menuitem', russian ? 'Закрепить ►' : 'Freeze ►', () => {
          if (wrongSelection) address = 'B1';
          menu = 'freeze';
        });
        else if (menu === 'freeze') {
          const row = Number(/\d+$/u.exec(selected)[0]);
          const column = /^[A-Z]+/u.exec(selected)[0];
          for (const [count, label] of (russian ? ['Не закреплять строки', '1 строку', 'Несколько строк (2)']
            : ['No rows', '1 row', '2 rows']).entries()) {
            item('menuitemradio', label, () => apply(rows, count));
          }
          item('menuitem', (russian ? 'До строки ' : 'Up to row ') + (wrongNumber ? row * 10 : row),
            () => apply(rows, wrongNumber ? row * 10 : row));
          if (!(missingColumns && writes.length)) {
            for (const [count, label] of (russian ? ['Не закреплять столбцы', '1 столбец', 'Несколько столбцов (2)']
              : ['No columns', '1 column', '2 columns']).entries()) {
              item('menuitemradio', label, () => apply(cols, count));
            }
            item('menuitem', russian ? 'До столбца ' + column : 'Up to current column (' + column + ')',
              () => apply(cols, [...column].reduce((count, char) => count * 26 + char.charCodeAt(0) - 64, 0)));
          }
        } else {
          item('menuitem', 'File', () => { menu = 'file'; });
          item('menuitem', russian ? 'Вид' : 'View', () => { menu = 'view'; });
          item('option', 'Rows', undefined, { selected: true });
          item('textbox', 'Sheet address', () => {});
        }
        return { ...state(), frameId: String(++serial),
          controls: controls.filter(control => !args.controlQuery || control.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'click') return actions.get(args.x)() ?? state();
      if (operation === 'key') {
        if (args.key === 'Enter') { selected = address; selections.push(selected); }
        else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
        return state();
      }
      if (operation === 'type-text') { address = args.text; return state(); }
      assert.equal(operation, 'download-attachment', 'no other protected input is needed');
      assert.equal(menu, 'download');
      menu = 'editor';
      downloads++;
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Neighbor" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet>' + pane(frozenColumns, frozenRows)
          + '<sheetData><row r="1"><c r="A1"><v>7</v></c></row><row r="2"><c r="A2"><f>INDIRECT("A1")</f><v>7</v></c></row></sheetData>'
          + (initialMerge ? '<mergeCells><mergeCell ref="A2:A4"/></mergeCells>' : '') + '</worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet>' + pane(0, 2) + '<sheetData><row r="1"><c r="A1"><v>'
          + (writes.length && changedNeighbor ? '65' : '64') + '</v></c></row></sheetData></worksheet>',
      });
      const filePath = join(directory, 'book.xlsx');
      await writeFile(filePath, bytes);
      return { ...state(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    return { writes, selections, downloads: () => downloads };
  }

  const fixed = fixture({ russian: true });
  const result = await run(request({ [rows]: 0 }), request({ [cols]: 2 }), request({ [cols]: 2 }), request({ [cols]: 0 }));
  assert.equal(result.state, 'ready', JSON.stringify(result));
  assert.deepEqual(result.batch.steps.map(({ gridProperties, outcome }) => [gridProperties, outcome]), [
    [{ [rows]: 0, [cols]: 1 }, 'verified'], [{ [rows]: 0, [cols]: 2 }, 'verified'],
    [{ [rows]: 0, [cols]: 2 }, 'unchanged'], [{ [rows]: 0, [cols]: 0 }, 'verified'],
  ]);
  assert.deepEqual(fixed.writes, [[rows, 0], [cols, 2], [cols, 0]]);
  assert.deepEqual(fixed.selections, [], 'fixed native options need no name-box selection');

  const dynamic = fixture({ lost: true });
  const combined = await run(request({ [cols]: 28, [rows]: 12 }));
  assert.equal(combined.state, 'ready', JSON.stringify(combined));
  assert.deepEqual(combined.batch.steps[0].gridProperties, { [rows]: 12, [cols]: 28 });
  assert.deepEqual(dynamic.selections, ['AB1', 'A12']);
  assert.deepEqual(dynamic.writes, [[cols, 28], [rows, 12]], 'each lost reply allows read-back, never a repeated click');
  assert.equal(dynamic.downloads(), 4, 'each axis has its own XLSX read-back');

  for (const options of [{ wrongNumber: true }, { wrongSelection: true }, { initialMerge: true }]) {
    const browser = fixture(options);
    const stopped = await run(request({ [rows]: 3 }));
    assert.equal(stopped.outcome, 'not_dispatched');
    assert.deepEqual(browser.writes, []);
  }
  const partial = fixture({ missingColumns: true });
  const partialResult = await run(request({ [rows]: 2, [cols]: 3 }));
  assert.equal(partialResult.outcome, 'partial');
  assert.deepEqual(partialResult.reference.appliedGridProperties, { [rows]: 2 });
  assert.deepEqual(partial.writes, [[rows, 2]]);
  for (const options of [{ lost: true, unchanged: true }, { changedNeighbor: true }, { changedOtherAxis: true }, { wrongBook: true }]) {
    const browser = fixture(options);
    const stopped = await run(request({ [rows]: 2, [cols]: 3 }));
    assert.equal(stopped.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(stopped.stage, 'sheet_freeze_readback');
    assert.equal(stopped.reference.pendingGridProperty, rows);
    assert.deepEqual(browser.writes, [[rows, 2]]);
  }
  const geometry = fixture({ start: [0, 0] });
  const insert = { insertDimension: { range: { sheetId: 99, dimension: 'ROWS', startIndex: 1, endIndex: 2 } } };
  const refusesInsert = await run(request({ [rows]: 1 }), insert);
  assert.equal(refusesInsert.batch.stoppedAt, 2);
  assert.equal(refusesInsert.outcome, 'not_dispatched');
  assert.deepEqual(geometry.writes, []);
});

test('the packaged Sheets tab move obeys connector indices and checks each native adjacent move', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-tab-order-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const output = join(directory, 'package');
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(directory, 'host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let VISUAL_ALT_SHIFT_S_API;
      export let runVisualSession;
      export function useFixture(perform, nativeMenu = true) {
        runVisualSession = perform;
        VISUAL_ALT_SHIFT_S_API = nativeMenu ? 'trelio.visual-alt-shift-s/v1' : null;
      }
      export async function readSkillInput(stdin) { let text = ''; for await (const chunk of stdin) text += chunk; return JSON.parse(text); }
    `);
  const hostUrl = pathToFileURL(hostFile).href;
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_exact_tab_order/edit';
  const url = book + '#gid=0';
  const move = (index, sheetId = 0) => ({ updateSheetProperties: { fields: 'index', properties: { sheetId, index } } });
  const run = (...requests) => runPackaged(['batch-update-spreadsheet', '--input-stdin'], env,
    Readable.from([JSON.stringify({ spreadsheet_url: book + '?resourcekey=synthetic-key#gid=99', requests })]));
  host.useFixture(() => assert.fail('invalid input reached Chromium'));
  for (const input of [move(-1), move('1'), move(1, -6), move(null),
    { updateSheetProperties: { fields: 'title,index', properties: { sheetId: 0, index: 1, title: 'Other' } } }]) {
    assert.equal((await run(input)).code, 'EDITORS_SPEC_INVALID');
  }

  function fixture({ lost = false, foreign = false, badOrder = false, hiddenMiddle = false, changedCell = false,
    badScope = false, badFirstNeighbor = false, wrongRule = false, missingSecond = false, nativeMenu = true, russian = false,
    archiveVisible = false } = {}) {
    const tabs = [{ gid: 0, name: 'Source', part: 1 }, { gid: 14, name: 'Middle', part: 2, hidden: hiddenMiddle },
      { gid: 28, name: 'End', part: 3 }, { gid: 99, name: 'Archive', part: 4, hidden: !archiveVisible }];
    const order = [...tabs];
    const writes = [], navigations = [];
    let active = tabs[2], menu = 'editor', serial = 0, exports = 0;
    const identity = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-owner',
      title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null };
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') {
        const address = new URL(args.url);
        assert.equal(address.searchParams.get('resourcekey'), 'synthetic-key');
        active = tabs.find(tab => address.hash === '#gid=' + tab.gid && !tab.hidden) ?? tabs[2];
        navigations.push(active.gid);
        return { ...identity, documentReference: book + '#gid=' + active.gid };
      }
      if (operation === 'read-text') {
        const controls = [];
        const item = (label, role, x, selected = false) => controls.push({ label, role, x, y: 1, selected });
        if (menu === 'editor') {
          item('File', 'menuitem', 0);
          for (const tab of order.filter(tab => !tab.hidden)) item(tab.name, 'option', tab.part + 6, tab === active);
        }
        if (menu === 'file') item('Download ►', 'menuitem', 1);
        if (menu === 'download') item('Microsoft Excel (.xlsx)', 'menuitem', 2);
        if (menu === 'sheet' && !(missingSecond && writes.length)) {
          item(russian ? 'Сдвинуть вправо' : 'Move right', 'menuitem', 3);
          item(russian ? 'Сдвинуть влево' : 'Move left', 'menuitem', 4);
          item('Hide sheet', 'menuitem', 5);
        }
        const gid = (foreign && menu === 'sheet') ? 28 : active.gid;
        return { ...identity, frameId: String(++serial), documentReference: book + '#gid=' + gid,
          controls: controls.filter(control => !args.controlQuery || control.label.includes(args.controlQuery)) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'key') {
        assert.equal(args.key, 'Alt+Shift+S');
        assert.ok(nativeMenu);
        assert.equal(menu, 'editor');
        menu = 'sheet';
        return identity;
      }
      if (operation === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 1) menu = 'download';
        if (args.x === 3 || args.x === 4) {
          assert.equal(menu, 'sheet');
          assert.equal(active, tabs[0], 'another tab must never be moved');
          const direction = args.x === 3 ? 1 : -1;
          const previous = order.indexOf(active);
          writes.push(direction);
          if (!badOrder) {
            const next = previous + direction;
            assert.ok(order[next] && !order[next].hidden);
            [order[previous], order[next]] = [order[next], order[previous]];
            if (badFirstNeighbor) [order[2], order[3]] = [order[3], order[2]];
          }
          menu = 'editor';
          if (lost) return { ...identity, state: 'error', reason: 'response_lost' };
        }
        assert.notEqual(args.x, 5);
        return identity;
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(menu, 'download');
      assert.equal(args.x, 2);
      menu = 'editor';
      exports++;
      const worksheetNames = order.map(tab => `<sheet name="${tab.name}" r:id="r${tab.part}"
        ${tab.hidden ? 'state="hidden"' : ''}/>`).join('');
      // The exporter emits a sheet-local name indexed by the current
      // physical order. Moving must preserve the bound sheet and its formula.
      const names = order.map((tab, i) => `<definedName name="Local" localSheetId="${badScope && writes.length ? (i + 1) % order.length : i}">${tab.name}!$A$1</definedName>`).join('');
      const files = {
        'xl/workbook.xml': '<workbook><sheets>' + worksheetNames + '</sheets><definedNames>' + names + '</definedNames></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>' + tabs.map(tab =>
          `<Relationship Id="r${tab.part}" Type="ooxml/worksheet" Target="worksheets/sheet${tab.part}.xml"/>`).join('') + '</Relationships>',
      };
      for (const tab of tabs) {
        const value = changedCell && writes.length && tab.gid === 99 ? 42 : tab.part;
        const rule = wrongRule && writes.length && tab.gid === 14 ? '0' : '3';
        files[`xl/worksheets/sheet${tab.part}.xml`] = `<worksheet><sheetViews><sheetView><pane state="frozen" xSplit="${tab.part}"/></sheetView></sheetViews>
          <sheetData><row r="1"><c r="A1"><v>${value}</v></c><c r="B1"><f>Source!A1+Middle!A1</f><v>${exports}</v></c></row></sheetData>
          <conditionalFormatting sqref="A1"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>${rule}</formula></cfRule></conditionalFormatting>
          </worksheet>`;
      }
      const bytes = fixtureArchive(files);
      const filePath = join(directory, 'order.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    }, nativeMenu);
    return { writes, navigations, get exports() { return exports; } };
  }

  const ordered = fixture({ lost: true, russian: true });
  const receipt = await run(move(3), move(1), move(2));
  assert.equal(receipt.state, 'ready', JSON.stringify(receipt));
  assert.deepEqual(receipt.batch.steps, [2, 1, 1].map((index, i) => ({
    request: 'updateSheetProperties', sheetId: 0, sheet: 'Source', url, index, outcome: i === 2 ? 'unchanged' : 'verified',
  })));
  assert.deepEqual(ordered.writes, [1, 1, -1]);
  assert.deepEqual(ordered.navigations, [0]);
  assert.equal(ordered.exports, 7);
  const end = fixture({ archiveVisible: true });
  assert.equal((await run(move(4))).batch.steps[0].index, 3);
  assert.deepEqual(end.writes, [1, 1, 1]);
  const old = fixture({ nativeMenu: false });
  assert.equal((await run(move(0), move(1))).state, 'ready');
  assert.deepEqual(old.writes, []);
  for (const [options, requests, code] of [
    [{ nativeMenu: false }, [move(2)], 'EDITORS_HOST_UPGRADE_REQUIRED'],
    [{ hiddenMiddle: true }, [move(3)], 'EDITORS_UI_UNSUPPORTED'],
    [{}, [move(2), move(5)], 'EDITORS_SPEC_INVALID'],
    [{ foreign: true }, [move(2)], 'EDITORS_TARGET_UNVERIFIED'],
    [{}, [move(2, 99)], 'EDITORS_TARGET_UNVERIFIED'],
  ]) {
    const browser = fixture(options);
    const failure = await run(...requests);
    assert.equal(failure.code, code, JSON.stringify(failure));
    assert.equal(failure.outcome, 'not_dispatched');
    assert.deepEqual(browser.writes, []);
  }
  for (const options of [{ lost: true, badOrder: true }, { badScope: true }, { wrongRule: true },
    { changedCell: true }, { badFirstNeighbor: true }]) {
    const browser = fixture(options);
    const failure = await run(move(3));
    assert.equal(failure.code, 'EDITORS_ACTION_UNKNOWN', JSON.stringify(failure));
    assert.equal(failure.reference.index, 0);
    assert.equal(failure.reference.pendingIndex, 1);
    assert.deepEqual(browser.writes, [1]);
  }
  const partial = fixture({ missingSecond: true });
  const failure = await run(move(3));
  assert.equal(failure.outcome, 'partial', JSON.stringify(failure));
  assert.equal(failure.reference.index, 1);
  assert.equal(failure.reference.destinationIndex, 2);
  assert.deepEqual(partial.writes, [1]);
});

test('the packaged Sheets visibility step verifies the native gid change and every XLSX tab', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-visibility-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const output = join(directory, 'package');
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(directory, 'protected-host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let VISUAL_ALT_SHIFT_S_API = 'trelio.visual-alt-shift-s/v1';
      export let runVisualSession;
      export function useBrowser(perform, supportsMenu = true) {
        runVisualSession = perform;
        VISUAL_ALT_SHIFT_S_API = supportsMenu ? 'trelio.visual-alt-shift-s/v1' : null;
      }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(hostFile).href;
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const command = 'batch-update-spreadsheet';
  const id = 'synthetic_visibility_book_01';
  const book = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const link = gid => book + '#gid=' + gid;
  const step = (sheetId, hidden) => ({ updateSheetProperties: { fields: 'hidden', properties: { sheetId, hidden } } });
  const run = (...requests) => runPackaged([command, '--input-stdin'], env, Readable.from([JSON.stringify({
    spreadsheet_url: book + '?resourcekey=fixture-link#gid=55', requests,
  })]));
  host.useBrowser(() => assert.fail('invalid visibility inputs must fail before Chromium'));
  for (const request of [step(55, 'true'), step(55, null), step(-1, true),
    { updateSheetProperties: { fields: 'hidden,title', properties: { sheetId: 55, title: 'Hidden', hidden: true } } },
    { updateSheetProperties: { fields: 'hidden', properties: { sheetId: 55, hidden: true, index: 1 } } }]) {
    assert.equal((await run(request)).code, 'EDITORS_SPEC_INVALID');
  }
  host.useBrowser(() => assert.fail('a host without the signed key must not open the file for a hide'), false);
  assert.equal((await run(step(55, true))).code, 'EDITORS_HOST_UPGRADE_REQUIRED');

  function fixture({ lost, unchanged, wrongWorkbook, changedRule, changedCell, lastVisible, autoThird, disabled, supportsMenu = true } = {}) {
    const tabs = [{ gid: 55, name: 'Target' }, { gid: 101, name: 'Anchor', hidden: lastVisible },
      { gid: 502, name: 'Neighbor', hidden: lastVisible }, { gid: 703, name: 'Previously hidden', hidden: true }];
    const navigated = [], writes = [], exported = [];
    let active = tabs[0], mode = 'editor', serial = 0, hiddenMenuOpened = 0;
    const actions = new Map();
    const browser = () => ({ state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-owner',
      title: 'Workbook - Google Sheets', scanLimited: false, nextControlsOffset: null,
      documentReference: wrongWorkbook && writes.length ? link(active.gid).replace(id, 'synthetic_wrong_book_01') : link(active.gid) });
    host.useBrowser(async ({ operation, args }) => {
      if (operation === 'navigate') {
        const destination = new URL(args.url);
        assert.equal(destination.searchParams.get('resourcekey'), 'fixture-link');
        const gid = Number(destination.hash.slice('#gid='.length));
        navigated.push(gid);
        const selected = tabs.find(tab => tab.gid === gid && !tab.hidden);
        if (selected) active = selected;
        mode = 'editor';
        return browser();
      }
      if (operation === 'read-text') {
        actions.clear();
        const controls = [];
        const item = (role, label, action, attrs = {}) => {
          const x = controls.length + 10;
          if (action) actions.set(x, action);
          controls.push({ role, label, x, y: 1, ...attrs });
        };
        if (mode === 'file') item('menuitem', 'Download', () => { mode = 'export'; });
        else if (mode === 'export') item('menuitem', 'Microsoft Excel (.xlsx)');
        else if (mode === 'hide') item('menuitem', 'Hide sheet', () => {
          assert.equal(active, tabs[0], 'the selected alternate tab must never receive the hide action');
          writes.push(active.gid);
          if (!unchanged) active.hidden = true;
          if (!unchanged) active = tabs[autoThird ? 2 : 1];
          mode = 'editor';
          if (lost) return { ...browser(), state: 'error', reason: 'response_lost' };
        }, { disabled: Boolean(disabled) });
        else {
          item('menuitem', 'File', () => { mode = 'file'; });
          item('button', 'All sheets', () => { mode = 'sheets'; });
          item('option', active.name, undefined, { selected: true });
          if (mode === 'sheets') {
            for (const tab of tabs.filter(tab => tab !== active && !tab.hidden)) {
              item('menuitem', tab.name, () => { active = tab; mode = 'editor'; });
            }
          }
        }
        return { ...browser(), frameId: String(++serial),
          controls: controls.filter(control => !args.controlQuery || control.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'click') return actions.get(args.x)() ?? browser();
      if (operation === 'key') {
        assert.equal(args.key, 'Alt+Shift+S');
        assert.equal(active.gid, 55);
        hiddenMenuOpened++;
        mode = 'hide';
        return browser();
      }
      assert.equal(operation, 'download-attachment', 'no other protected input is needed');
      assert.equal(mode, 'export');
      mode = 'editor';
      exported.push(active.gid);
      const worksheet = index => 'worksheets/sheet' + (index + 1) + '.xml';
      const files = {
        'xl/workbook.xml': '<workbook><sheets>' + tabs.map((tab, index) => `<sheet name="${tab.name}" sheetId="${index + 1}"
          r:id="t${index}"${tab.hidden ? ' state="hidden"' : ''}/>`).join('') + '</sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>' + tabs.map((tab, index) =>
          `<Relationship Id="t${index}" Type="ooxml/worksheet" Target="${worksheet(index)}"/>`).join('') + '</Relationships>',
      };
      for (const [index, tab] of tabs.entries()) {
        const change = writes.length && tab.gid === 502;
        const data = tab.gid === 55 ? '<c r="A1"><f>INDIRECT("B1")</f><v>7</v></c><c r="B1"><v>7</v></c>'
          : '<c r="A1"><v>' + (change && changedCell ? '900' : '41') + '</v></c>';
        const rules = tab.gid === 502 ? '<dataValidations><dataValidation type="whole" sqref="A1"><formula1>'
          + (change && changedRule ? '3' : '0') + '</formula1></dataValidation></dataValidations>' : '';
        files['xl/' + worksheet(index)] = '<worksheet><sheetData><row r="1">' + data + '</row></sheetData>' + rules + '</worksheet>';
      }
      const bytes = fixtureArchive(files);
      const filePath = join(directory, 'book.xlsx');
      await writeFile(filePath, bytes);
      return { ...browser(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    }, supportsMenu);
    return { writes, navigated, exported, hiddenMenuOpened: () => hiddenMenuOpened };
  }

  for (const options of [{}, { lost: true }, { autoThird: true }]) {
    const browser = fixture(options);
    const result = await run(step(55, true), step(101, false));
    assert.equal(result.state, 'ready', JSON.stringify(result));
    assert.deepEqual(result.batch, { requested: 2, verified: 2, applied: 1, steps: [
      { request: 'updateSheetProperties', sheetId: 55, sheet: 'Target', url: link(55), hidden: true, readbackUrl: link(101), outcome: 'verified' },
      { request: 'updateSheetProperties', sheetId: 101, sheet: 'Anchor', url: link(101), hidden: false, outcome: 'unchanged' },
    ] });
    assert.deepEqual(browser.writes, [55]);
    assert.equal(browser.hiddenMenuOpened(), 1);
    assert.equal(browser.exported.at(-1), 101, 'the read-back is pinned to a previously verified native gid');
    assert.equal(browser.navigated.includes(703), false, 'no opaque worksheet ID is guessed');
  }
  const already = fixture({ supportsMenu: false });
  assert.equal((await run(step(55, false))).batch.steps[0].outcome, 'unchanged');
  assert.deepEqual(already.writes, []);
  assert.equal(already.hiddenMenuOpened(), 0);
  const planned = fixture();
  const cannotUnhide = await run(step(55, true), step(55, false));
  assert.equal(cannotUnhide.code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal(cannotUnhide.batch.stoppedAt, 2);
  assert.deepEqual(planned.writes, []);
  const hidden = fixture();
  assert.equal((await run(step(703, false))).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(hidden.writes, []);
  for (const options of [{ lastVisible: true }, { disabled: true }]) {
    const browser = fixture(options);
    const error = await run(step(55, true));
    assert.equal(error.code, 'EDITORS_UI_UNSUPPORTED');
    assert.equal(error.outcome, 'not_dispatched');
    assert.deepEqual(browser.writes, []);
  }
  for (const options of [{ unchanged: true, lost: true }, { wrongWorkbook: true }, { changedCell: true }, { changedRule: true }]) {
    const browser = fixture(options);
    const error = await run(step(55, true));
    assert.equal(error.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(error.stage, 'sheet_visibility_readback');
    assert.deepEqual(error.reference, { kind: 'spreadsheets', sheetId: 55, sheet: 'Target', hidden: true, url: link(55), readbackUrl: link(101) });
    assert.deepEqual(browser.writes, [55]);
  }
});

test('Sheets batch changes the workbook title in order and reconciles a lost response without retyping', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'sheet-title-batch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'book.xlsx');
  const id = 'synthetic_book_title_batch', book = `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const command = 'batch-update-spreadsheet';
  const url = book + '#gid=99';
  const title = 'Updated workbook';
  const rename = { updateSpreadsheetProperties: { properties: { title }, fields: 'title' } };
  const merge = { mergeCells: {
    range: { sheetId: 99, startRowIndex: 1, endRowIndex: 2, startColumnIndex: 0, endColumnIndex: 2 }, mergeType: 'MERGE_ALL',
  } };
  const parse = (...requests) => parseWorkflow(command, JSON.stringify({
    spreadsheet_id: id, spreadsheet_url: book + '?resourcekey=fixture-link#gid=7', requests,
  }));
  assert.equal(parseCommand([command, '--input-stdin']).inputStdin, true);
  for (const invalid of [
    { fields: 'properties.title', properties: { title } }, { fields: '*', properties: { title } },
    { fields: 'title', properties: { title, locale: 'ru' } }, { fields: 'title', properties: {} },
    { fields: 'title', properties: { title: '' } }, { fields: 'title', properties: { title: 'Two  spaces' } },
    { fields: 'title', properties: { title: 'x'.repeat(240) } },
  ]) assert.throws(() => parse(merge, { updateSpreadsheetProperties: invalid }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseWorkflow(command, JSON.stringify({
    spreadsheet_id: 'different_book_native_01', spreadsheet_url: book, requests: [rename],
  })), { code: 'EDITORS_TARGET_INVALID' });

  function fixture({ start = 'Original workbook', lost = false, applyTitle = true,
    changedCells = false, changedGeometry = false, differentBook = false } = {}) {
    const writes = [], typedTitles = [], navigated = [];
    let activeTitle = start, focus, pendingTitle, nameBox = 'A1', selected, frameId = 0, merged = false, menu = 'editor';
    const state = () => ({ state: 'ready', sessionId: 'native-owner', kind: 'trelio.browser-text/v1',
      documentReference: differentBook && navigated.length ? url.replace(id, 'synthetic_other_title_book') : url,
      title: activeTitle + ' - Google Sheets', scanLimited: false, nextControlsOffset: null });
    const controls = {
      editor: [[0, 'File', 'menuitem'], [1, 'Rows', 'option'], [2, 'Rename', 'textbox'],
        [3, 'Document status: Saved to Drive', 'button'], [4, 'Sheet address', 'textbox'], [5, 'Format', 'menuitem']],
      file: [[6, 'Download', 'menuitem']],
      download: [[7, 'Microsoft Excel (.xlsx)', 'menuitem']],
      format: [[8, 'Merge cells ►', 'menuitem']],
      merge: [[9, 'Merge all', 'menuitem']],
    };
    const perform = async (op, args) => {
      if (op === 'navigate') {
        assert.equal(args.url, book + '?resourcekey=fixture-link#gid=99',
          'reopen the confirmed active gid in the original shared book');
        navigated.push(args.url);
        menu = 'editor';
        return state();
      }
      if (op === 'read-text') {
        return { ...state(), frameId: String(++frameId),
          controls: controls[menu].filter(([, label]) => !args.controlQuery || label.includes(args.controlQuery))
            .map(([x, label, role]) => ({ x, label, role, y: 1, ...(role === 'option' ? { selected: true } : {}) })),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.values.includes(check.label === 'Rename' ? pendingTitle : nameBox) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(frameId));
      if (op === 'click') {
        if (args.x === 2 || args.x === 4) focus = args.x === 2 ? 'title' : 'address';
        else if (args.x === 9) {
          assert.equal(menu, 'merge');
          assert.equal(selected, 'A2:B2');
          writes.push('merge');
          merged = true;
          menu = 'editor';
        } else {
          menu = { 0: 'file', 5: 'format', 6: 'download', 8: 'merge' }[args.x];
          assert.ok(menu);
        }
        return state();
      }
      if (op === 'key') {
        if (args.key === 'Enter' && focus === 'title') {
          writes.push('rename');
          if (applyTitle) activeTitle = pendingTitle;
          focus = undefined;
          if (lost) return { ...state(), state: 'error', reason: 'response_lost' };
        } else if (args.key === 'Enter' && focus === 'address') selected = nameBox;
        else assert.equal(args.key, 'Control+A');
        return state();
      }
      if (op === 'type-text') {
        if (focus === 'title') {
          typedTitles.push(args.text);
          pendingTitle = args.text;
        } else {
          assert.equal(focus, 'address');
          nameBox = args.text;
        }
        return state();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      const renamed = writes.includes('rename');
      const mainMerge = merged ? '<mergeCells><mergeCell ref="A2:B2"/></mergeCells>' : '';
      const otherMerge = '<mergeCells><mergeCell ref="' + (renamed && changedGeometry ? 'C2:E2' : 'C2:D2') + '"/></mergeCells>';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Other" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"><v>7</v></c></row></sheetData>'
          + mainMerge + '</worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1"><v>'
          + (renamed && changedCells ? '43' : '42') + '</v></c></row></sheetData>' + otherMerge + '</worksheet>',
      });
      await writeFile(filePath, bytes);
      return { ...state(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    return { writes, typedTitles, navigated, run: (...requests) => executeWorkflow(command, parse(...requests), perform, { platform: 'linux' }) };
  }

  for (const lost of [false, true]) {
    const browser = fixture({ lost });
    const result = await browser.run(rename, merge, rename);
    assert.deepEqual(result.batch, { requested: 3, verified: 3, applied: 2, steps: [
      { request: 'updateSpreadsheetProperties', title, url: book, outcome: 'verified' },
      { request: 'mergeCells', sheetId: 99, range: 'A2:B2', outcome: 'verified' },
      { request: 'updateSpreadsheetProperties', title, url: book, outcome: 'unchanged' },
    ] });
    assert.deepEqual(browser.writes, ['rename', 'merge']);
    assert.deepEqual(browser.typedTitles, [title], 'a lost response and repeated title never retype a name');
    assert.equal(browser.navigated.length, 1);
  }
  const existing = fixture({ start: title });
  assert.equal((await existing.run(rename)).batch.applied, 0);
  assert.deepEqual(existing.writes, []);
  assert.deepEqual(existing.typedTitles, []);
  for (const options of [{ lost: true, applyTitle: false }, { changedCells: true }, { changedGeometry: true },
    { lost: true, differentBook: true }]) {
    const browser = fixture(options);
    await assert.rejects(browser.run(rename, merge), error => error.code === 'EDITORS_ACTION_UNKNOWN'
      && error.stage === 'spreadsheet_title_readback' && error.outcome === 'unknown'
      && error.reference.url === book && error.reference.requestedTitle === title && error.batch.stoppedAt === 1);
    assert.deepEqual(browser.writes, ['rename']);
    assert.deepEqual(browser.typedTitles, [title]);
  }
});

test('Sheets batch merge and unmerge pin one native range and verify the resulting workbook geometry', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-merge-batch-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'merge.xlsx');
  const command = 'batch-update-spreadsheet';
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_merge_batch_1234/edit';
  const url = book + '#gid=99', address = 'B2:D3', outside = 'F2:G2';
  const range = { sheetId: 99, startRowIndex: 1, endRowIndex: 3, startColumnIndex: 1, endColumnIndex: 4 };
  const merge = (mergeType, gridRange = range) => ({ mergeCells: { range: gridRange, mergeType } });
  const unmerge = { unmergeCells: { range } };
  const parse = (...requests) => parseWorkflow(command, JSON.stringify({ spreadsheet_url: book, requests }));
  const geometry = {
    MERGE_ALL: [address],
    MERGE_ROWS: ['B2:D2', 'B3:D3'],
    MERGE_COLUMNS: ['B2:B3', 'C2:C3', 'D2:D3'],
  };
  const mergeXml = ranges => ranges.length
    ? '<mergeCells>' + ranges.map(ref => '<mergeCell ref="' + ref + '"/>').join('') + '</mergeCells>' : '';
  for (const request of [merge('MERGE_BOTH'), merge('MERGE_ALL', { ...range, endColumnIndex: undefined }),
    merge('MERGE_ROWS', { ...range, startRowIndex: -1 }), merge('MERGE_ALL', { ...range, sheetId: undefined }),
    merge('MERGE_COLUMNS', { ...range, endRowIndex: 1 }), { unmergeCells: { range, mergeType: 'MERGE_ALL' } }]) {
    assert.throws(() => parse(request), /EDITORS_(?:SPEC|RANGE)_INVALID/u);
  }

  function fixture({ initial = [outside], anchorMode, destructiveValue, lostReply, unchanged,
    changedAnchor, changedRule, changedNeighbor, changedNeighborMerge, wrongGeometry, wrongSelection } = {}) {
    const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
    const applied = [];
    let active = [...initial], downloads = 0, serial = 0, menu = 'editor', entered = 'A1', selected;
    const controls = {
      editor: [[0, 'File', 'menuitem'], [1, 'Rows', 'option'], [2, 'Sheet address', 'textbox'], [3, 'Format', 'menuitem']],
      file: [[4, 'Download ►', 'menuitem']],
      download: [[5, 'Microsoft Excel (.xlsx)', 'menuitem']],
      format: [[6, 'Merge cells ►', 'menuitem']],
      merge: [[7, 'Merge all', 'menuitem'], [8, 'Merge horizontally', 'menuitem'],
        [9, 'Merge vertically', 'menuitem'], [10, 'Unmerge', 'menuitem']],
    };
    async function perform(op, args) {
      if (op === 'navigate') {
        assert.equal(args.url, url);
        menu = 'editor';
        return identity;
      }
      if (op === 'read-text') {
        return { ...identity, frameId: String(++serial), kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          scanLimited: false, nextControlsOffset: null,
          controls: controls[menu].filter(([, label]) => !args.controlQuery || label.includes(args.controlQuery))
            .map(([x, label, role]) => ({ x, y: 1, label, role, ...(role === 'option' ? { selected: true } : {}) })),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(entered) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(serial));
      if (op === 'click') {
        const action = { 7: 'MERGE_ALL', 8: 'MERGE_ROWS', 9: 'MERGE_COLUMNS', 10: 'UNMERGE' }[args.x];
        if (action) {
          assert.equal(menu, 'merge');
          assert.equal(selected, address, 'the requested rectangle must be selected before any mutation');
          assert.equal(entered, address, 'a stale name box must not authorize the final click');
          applied.push(action);
          if (!unchanged) active = active.filter(ref => ref === outside)
            .concat(action === 'UNMERGE' ? [] : wrongGeometry ? geometry.MERGE_ROWS : geometry[action]);
          menu = 'editor';
          if (lostReply) return { ...identity, state: 'error', reason: 'response_lost' };
        } else {
          menu = { 0: 'file', 2: 'editor', 3: 'format', 4: 'download', 6: 'merge' }[args.x];
          assert.ok(menu, 'only the exact native menu and name box controls are supported');
          if (menu === 'merge' && wrongSelection) entered = 'C2:E3';
        }
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Enter') selected = entered;
        else if (args.key === 'Escape') menu = 'editor';
        else assert.equal(args.key, 'Control+A');
        return identity;
      }
      if (op === 'type-text') {
        assert.equal(args.text, address);
        entered = args.text;
        return identity;
      }
      assert.equal(op, 'download-attachment', 'native merge is the only permitted write');
      assert.equal(menu, 'download');
      menu = 'editor';
      downloads++;
      const after = applied.length > 0;
      const below = anchorMode === 'MERGE_ROWS' ? '<c r="B3" t="inlineStr"><is><t>Keep row anchor</t></is></c>' : '';
      const beside = anchorMode === 'MERGE_COLUMNS' ? '<c r="C2" t="b"><v>1</v></c>' : '';
      const obscured = destructiveValue && !after ? '<c r="C3"><v>81</v></c>' : '';
      const rule = '<dataValidations><dataValidation sqref="B2" type="whole" operator="greaterThan"><formula1>'
        + (after && changedRule ? '3' : '0') + '</formula1></dataValidation></dataValidations>';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Neighbor" r:id="other"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>7</v></c></row>'
          + '<row r="2"><c r="B2"><f>A1+' + (after && changedAnchor ? '4' : '3') + '</f><v>10</v></c>'
          + beside + '<c r="E2"><v>44</v></c><c r="F2"><v>5</v></c></row>'
          + '<row r="3">' + below + obscured + '</row></sheetData>' + mergeXml([...active].sort()) + rule + '</worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>'
          + (after && changedNeighbor ? '43' : '42') + '</v></c></row></sheetData>'
          + mergeXml(after && changedNeighborMerge ? ['J1:L1'] : ['J1:K1']) + '</worksheet>',
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    return { applied, downloads: () => downloads, run: (...requests) =>
      executeWorkflow(command, parse(...requests), perform, { platform: 'linux' }) };
  }

  for (const mode of Object.keys(geometry)) {
    const browser = fixture({ anchorMode: mode, lostReply: mode === 'MERGE_COLUMNS' });
    const result = await browser.run(merge(mode));
    assert.equal(result.batch.verified, 1);
    assert.deepEqual(result.batch.steps, [{ request: 'mergeCells', sheetId: 99, range: address, outcome: 'verified' }]);
    assert.deepEqual(browser.applied, [mode], 'a lost browser response must never repeat the final click');
    assert.ok(browser.downloads() >= 2, 'confirmation needs both XLSX snapshots');
  }
  const reversible = fixture();
  assert.deepEqual((await reversible.run(merge('MERGE_ALL'), unmerge)).batch.steps, [
    { request: 'mergeCells', sheetId: 99, range: address, outcome: 'verified' },
    { request: 'unmergeCells', sheetId: 99, range: address, outcome: 'verified' },
  ]);
  assert.deepEqual(reversible.applied, ['MERGE_ALL', 'UNMERGE']);
  const separated = fixture({ initial: [outside, ...geometry.MERGE_ROWS], anchorMode: 'MERGE_ROWS', lostReply: true });
  assert.deepEqual((await separated.run(unmerge)).batch.steps,
    [{ request: 'unmergeCells', sheetId: 99, range: address, outcome: 'verified' }]);
  assert.deepEqual(separated.applied, ['UNMERGE']);

  for (const [browser, request] of [[fixture({ initial: [outside, address] }), merge('MERGE_ALL')],
    [fixture({ initial: [outside, ...geometry.MERGE_ROWS] }), merge('MERGE_ROWS')], [fixture(), unmerge]]) {
    const result = await browser.run(request);
    assert.equal(result.batch.applied, 0);
    assert.equal(result.batch.steps[0].outcome, 'unchanged');
    assert.deepEqual(browser.applied, []);
  }
  for (const [browser, request, code, stage] of [
    [fixture({ initial: [outside, 'D3:E3'] }), merge('MERGE_ALL'), 'EDITORS_RANGE_MERGED', 'sheet_batch_preflight'],
    [fixture({ initial: [outside, 'D3:E3'] }), unmerge, 'EDITORS_RANGE_MERGED', 'sheet_batch_preflight'],
    [fixture({ destructiveValue: true }), merge('MERGE_ALL'), 'EDITORS_UI_UNSUPPORTED', 'sheet_merge_baseline'],
    [fixture({ wrongSelection: true }), merge('MERGE_ALL'), 'EDITORS_TARGET_UNVERIFIED', 'sheet_merge_selection'],
  ]) {
    await assert.rejects(browser.run(request), error => error.code === code && error.stage === stage
      && error.outcome === 'not_dispatched' && error.batch.stoppedAt === 1 && error.batch.applied === 0);
    assert.deepEqual(browser.applied, [], 'partial coverage, cell loss and a stale address must block the write');
  }
  const futurePartial = fixture();
  await assert.rejects(futurePartial.run(merge('MERGE_ALL'), { unmergeCells: { range: { ...range, endColumnIndex: 2 } } }),
    error => error.code === 'EDITORS_RANGE_MERGED' && error.stage === 'sheet_batch_preflight'
      && error.outcome === 'not_dispatched' && error.batch.stoppedAt === 2 && error.batch.applied === 0);
  assert.deepEqual(futurePartial.applied, [], 'preflight must check the merge geometry projected by earlier requests');
  for (const changes of [{ changedAnchor: true }, { changedRule: true }, { changedNeighbor: true }, { changedNeighborMerge: true },
    { wrongGeometry: true }, { lostReply: true, unchanged: true }]) {
    const browser = fixture(changes);
    await assert.rejects(browser.run(merge('MERGE_ALL')),
      { code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown' });
    assert.deepEqual(browser.applied, ['MERGE_ALL']);
    assert.ok(browser.downloads() >= 2);
  }
});

test('a Sheets row insertion preserves literals and projects all workbook formula references', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'row-insertion-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_row_insert_1234/edit#gid=194';
  const operation = 'insert-sheet-rows';
  const input = { url, sheet: 'Data rows', beforeRow: 3, rowCount: 2 };
  const parse = change => parseWorkflow(operation, JSON.stringify({ ...input, ...change }));
  const batchCommand = 'batch-update-spreadsheet';
  const dimension = { sheetId: 194, dimension: 'ROWS', startIndex: 2, endIndex: 4 };
  const batchSpec = (range = dimension, inheritFromBefore = true) => parseWorkflow(batchCommand, JSON.stringify({
    spreadsheet_url: url, requests: [{ insertDimension: { range, inheritFromBefore } }],
  }));
  assert.equal(batchSpec().steps[0].spec.address, 'A3:A4');
  assert.equal(batchSpec({ ...dimension, sheetId: 0, startIndex: 0 }, false).steps[0].spec.url, url.replace('194', '0'));
  for (const range of [
    { ...dimension, startIndex: 0 }, { ...dimension, startIndex: -1 }, { ...dimension, endIndex: 2 },
    { ...dimension, endIndex: 1_048_577 }, { ...dimension, dimension: 'DIMENSION_UNSPECIFIED' },
  ]) {
    assert.throws(() => batchSpec(range), { code: 'EDITORS_SPEC_INVALID' });
  }
  assert.throws(() => batchSpec(dimension, 'true'), { code: 'EDITORS_SPEC_INVALID' });
  assert.equal(parse().address, 'A3:A4');
  assert.equal(parse({ rowCount: 1 }).address, 'A3');
  assert.equal(parse({ url: 'synthetic_row_insert_1234' }).url, url.replace('#gid=194', ''));
  for (const change of [{ beforeRow: 0 }, { rowCount: -1 }, { rowCount: '2' }, { rowCount: 1.5 }]) {
    assert.throws(() => parse(change), { code: 'EDITORS_SPEC_INVALID' });
  }
  assert.throws(() => parseCommand(['edit', operation, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal(parseCommand(['edit', operation, '--input-stdin']).inputStdin, true);
  assert.equal((await runEditors(['edit', operation, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');

  function fixture({ loseClick = false, changeAddress = false, wrongControl = false, alterNeighbor = false,
    alterFormula = false, nothingMoves = false, noMutation = false, russian = false, wrongSheet = false,
    styled = false, changedStyleAfterClick = false, changedNeighborStyle = false, concurrentEdit = false, merged = false } = {}) {
    const state = { writes: 0, downloads: 0 };
    const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
    let address = 'A1', selectedAddress, frameId, serial = 0, menu = 'editor';
    const perform = async (op, args) => {
      if (op === 'navigate') return identity;
      if (op === 'read-text') {
        frameId = 'insert-rows-' + ++serial;
        const controls = [];
        const control = (label, role, x, extra = {}) => controls.push({ label, role, x, y: 1, ...extra });
        if (menu === 'editor') {
          control('File', 'menuitem', 0);
          control('Data rows', 'option', 1, { selected: true });
          control('Sheet address', 'textbox', 2);
          control(russian ? 'Вставка' : 'Insert', 'menuitem', 3);
        }
        if (menu === 'file') control('Download ►', 'menuitem', 4);
        if (menu === 'download') control('Microsoft Excel (.xlsx)', 'menuitem', 5);
        if (menu === 'insert') control(russian ? 'Строки ►' : 'Rows ►', 'menuitem', 6);
        if (menu === 'rows') {
          const count = wrongControl ? 12 : 2;
          control(russian ? `Вставить строки выше: ${count}` : `Insert ${count} rows above`, 'menuitem', 7);
          control(russian ? 'Вставить строки ниже: 2' : 'Insert 2 rows below', 'menuitem', 8);
        }
        return { ...identity, frameId, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          documentReference: wrongSheet && menu === 'rows' ? url.replace('#gid=194', '#gid=195') : url,
          scanLimited: false, nextControlsOffset: null,
          controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, frameId);
      frameId = undefined;
      if (op === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 4) menu = 'download';
        if (args.x === 3) menu = 'insert';
        if (args.x === 6) {
          menu = 'rows';
          if (changeAddress) address = 'A4:A5';
        }
        if (args.x === 7) {
          assert.equal(menu, 'rows');
          assert.equal(selectedAddress, 'A3:A4');
          assert.equal(address, selectedAddress);
          menu = 'editor';
          state.writes += 1;
          if (loseClick) return { ...identity, state: 'error', reason: 'response_lost' };
        }
        assert.notEqual(args.x, 8, 'inserting rows below would change a different range');
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Control+A') return identity;
        assert.equal(args.key, 'Enter');
        selectedAddress = address;
        return identity;
      }
      if (op === 'type-text') {
        address = args.text;
        return identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      state.downloads += 1;
      const applied = state.writes && !noMutation;
      const first = applied ? 3 + 2 * state.writes : 3, second = first + 1;
      const data = nothingMoves ? '' : '<row><c r="D1"><f>SUM(A3:A4)+Summary!$C$3</f><v>12</v></c></row>'
        .replace('A3:A4', 'A' + first + ':A' + second)
        + '<row r="' + first + '"><c r="A' + first + '"><v>7</v></c><c r="B' + first
        + '"><f>$A$' + (applied && alterFormula ? 3 : first) + '*2</f><v>14</v></c><c r="C' + first
        + '" t="b"><v>1</v></c><c r="D' + first + '" t="str"><f>CONCAT("A3",A' + first
        + ')</f><v>A37</v></c></row><row r="' + second + '"><c r="A' + second + '" t="inlineStr"><is><t>001</t></is></c></row>';
      const neighbor = '<c r="C3"><v>' + (applied && (alterNeighbor || concurrentEdit && state.downloads > 3) ? '19' : '5') + '</v></c>'
        + (nothingMoves ? '' : '<c r="D3"><f>\'Data rows\'!$A$' + first + ':A' + second + '</f></c>');
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Data rows" r:id="main"/><sheet name="Summary" r:id="summary"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="summary" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="2"/></cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"'
          + (styled || applied && changedStyleAfterClick ? ' s="1"' : '') + ' t="inlineStr"><is><t>header</t></is></c></row>'
          + data + '</sheetData>' + (merged ? '<mergeCells><mergeCell ref="A1:B1"/></mergeCells>' : '') + '</worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="3">'
          + (applied && changedNeighborStyle ? neighbor.replace('r="C3"', 'r="C3" s="1"') : neighbor) + '</row></sheetData></worksheet>',
      });
      const filePath = join(directory, 'fixture.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const run = (command = operation, spec = parse()) => executeWorkflow(command, spec, perform, { platform: 'linux' });
    return { state, run };
  }

  const insertion = fixture({ loseClick: true });
  assert.deepEqual((await insertion.run(batchCommand, batchSpec())).batch, {
    requested: 1, applied: 1, verified: 1, steps: [{ request: 'insertDimension', sheetId: 194, range: '3:4', outcome: 'verified' }],
  });
  assert.deepEqual(insertion.state, { writes: 1, downloads: 3 });
  const orderedPlan = () => parseWorkflow(batchCommand, JSON.stringify({
    spreadsheet_url: url, requests: [true, false].map(inheritFromBefore => ({ insertDimension: { range: dimension, inheritFromBefore } })),
  }));
  const ordered = fixture();
  assert.equal((await ordered.run(batchCommand, orderedPlan())).batch.verified, 2);
  assert.deepEqual(ordered.state, { writes: 2, downloads: 5 });
  const concurrent = fixture({ concurrentEdit: true });
  await assert.rejects(concurrent.run(batchCommand, orderedPlan()), error => {
    assert.equal(error.stage, 'insert_rows_baseline');
    assert.equal(error.outcome, 'partial');
    assert.equal(error.batch.applied, 1);
    assert.equal(error.batch.stoppedAt, 2);
    return true;
  });
  assert.deepEqual(concurrent.state, { writes: 1, downloads: 4 });
  for (const options of [{ styled: true }, { merged: true }]) {
    const unsupported = fixture(options);
    await assert.rejects(unsupported.run(batchCommand, batchSpec()), {
      stage: 'sheet_batch_preflight', code: 'EDITORS_EXPORT_UNVERIFIED', outcome: 'not_dispatched',
    });
    assert.deepEqual(unsupported.state, { writes: 0, downloads: 1 });
  }
  for (const options of [{ changedStyleAfterClick: true }, { changedNeighborStyle: true }]) {
    const changed = fixture(options);
    await assert.rejects(changed.run(batchCommand, batchSpec()), {
      stage: 'insert_rows_readback', code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown',
    });
    assert.deepEqual(changed.state, { writes: 1, downloads: 3 });
  }

  for (const options of [{}, { loseClick: true }, { russian: true }]) {
    const browser = fixture(options);
    assert.deepEqual(await browser.run(), {
      outcome: 'verified', sheet: 'Data rows', url, range: '3:4', rowsInserted: 2, verification: 'xlsx_workbook_cells',
    });
    assert.deepEqual(browser.state, { writes: 1, downloads: 2 });
  }
  for (const options of [{ alterNeighbor: true }, { alterFormula: true }, { noMutation: true }]) {
    const browser = fixture(options);
    await assert.rejects(browser.run(), { code: 'EDITORS_ACTION_UNKNOWN', range: '3:4', outcome: 'unknown' });
    assert.deepEqual(browser.state, { writes: 1, downloads: 2 });
  }
  for (const [options, code] of [
    [{ changeAddress: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ wrongSheet: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ wrongControl: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ wrongControl: true, russian: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ nothingMoves: true }, 'EDITORS_EXPORT_UNVERIFIED'],
  ]) {
    const browser = fixture(options);
    await assert.rejects(browser.run(), { code, outcome: 'not_dispatched' });
    assert.deepEqual(browser.state, { writes: 0, downloads: 1 });
  }
});

test('dimension deletion translates only surviving direct references to the affected grid', () => {
  const rows = { sheet: 'Data rows', axis: 'row', first: 2, count: 2 };
  const columns = { sheet: 'Data rows', axis: 'column', first: 2, count: 2 };
  const translate = (formula, change = rows, sheet = 'Data rows') =>
    translateFormulaAfterDimensionDeletion(formula, sheet, change);
  assert.equal(translate('SUM(A$1:$A5)+$D$4+Other!A2&"D4"'), 'SUM(A$1:$A3)+$D$2+Other!A2&"D4"');
  assert.equal(translate("SUM('Data rows'!$1:5)+'Data rows'!D$4", rows, 'Other'),
    "SUM('Data rows'!$1:3)+'Data rows'!D$2");
  assert.equal(translate('SUM($A:E)+SUM(4:5)+$D2', columns), 'SUM($A:C)+SUM(4:5)+$B2');
  for (const formula of ['A2', 'SUM(A1:A3)', 'SUM(3:6)', 'Other!A1+INDIRECT("A5")',
    'OFFSET(A1,1,1)', '[Other.xlsx]Sheet!A6', "'Start:End'!A6", "Other!A2:'Data rows'!A5"]) {
    assert.equal(translate(formula), null, formula);
  }
});

test('packaged Sheets dimension deletion attests each native span and reconciles the ordered workbook', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'sheet-delete-dimension-fixture-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const output = join(temp, 'package');
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(temp, 'host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let runVisualSession;
      export function useFixture(perform) { runVisualSession = perform; }
      export async function readSkillInput(stdin) { let text = ''; for await (const chunk of stdin) text += chunk; return JSON.parse(text); }
    `);
  const hostUrl = pathToFileURL(hostFile).href;
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_dimension_delete/edit#gid=194';
  const command = 'batch-update-spreadsheet';
  const deletion = (dimension, startIndex, endIndex, sheetId = 194) =>
    ({ deleteDimension: { range: { sheetId, dimension, startIndex, endIndex } } });
  const removeRows = deletion('ROWS', 1, 3);
  const removeColumns = deletion('COLUMNS', 1, 3);
  const noOp = { updateCells: { start: { sheetId: 194 }, rows: [], fields: 'userEnteredValue' } };
  const otherWrite = { updateCells: { start: { sheetId: 194 }, rows: [{ values: [{ userEnteredValue: { stringValue: 'new' } }] }],
    fields: 'userEnteredValue' } };
  const run = (...requests) => runPackaged([command, '--input-stdin'], env,
    Readable.from([JSON.stringify({ spreadsheet_url: url, requests })]));
  host.useFixture(() => assert.fail('invalid deleteDimension must never reach Chromium'));
  for (const request of [deletion('ALL', 1, 3), deletion('ROWS', -1, 3), deletion('ROWS', 3, 3),
    deletion('COLUMNS', 1, 16_385), deletion('COLUMNS', 0), deletion('ROWS', 0, 2, -1),
    { deleteDimension: { ...removeRows.deleteDimension, inheritFromBefore: false } }]) {
    assert.equal((await run(request)).code, 'EDITORS_SPEC_INVALID');
  }

  function fixture({ lost = false, foreign = false, noMutation = false, changedAddress = false, changedNeighbor = false,
    wrongAction = false, russian = false, unsupportedFormula = false, styled = false, laterConcurrent = false,
    lateFormula = false, wrongFormula = false, extraMerge = false, bareMenu = false } = {}) {
    const writes = [];
    let mode = 'editor', serial = 0, downloads = 0, phase = 0, address = 'A1', selected = 'A1';
    const identity = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-dimensions',
      title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null };
    const values = { '2:3': russian ? 'Удалить строки 2–3' : 'Rows 2 - 3', 'B:C': russian ? 'Столбцы B–C' : 'Delete columns B – C' };
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') return identity;
      if (operation === 'read-text') {
        const controls = [];
        const item = (label, role, x, selected = false) => controls.push({ label, role, x, y: 1, selected });
        if (mode === 'editor') {
          item('File', 'menuitem', 0);
          item(russian ? 'Правка' : 'Edit', 'menuitem', 1);
          item('Data rows', 'option', 2, true);
          item('Sheet address', 'textbox', 3);
        }
        if (mode === 'file') item('Download ►', 'menuitem', 4);
        if (mode === 'download') item('Microsoft Excel (.xlsx)', 'menuitem', 5);
        if (mode === 'edit') item(bareMenu ? 'Delete' : russian ? 'Удалить ►' : 'Delete ►', 'menuitem', 6);
        if (mode === 'delete') {
          item(wrongAction ? 'Rows 12 - 13' : values[selected], 'menuitem', 7);
          item('Clear rows 2 - 3', 'menuitem', 8);
        }
        const liveUrl = foreign && mode === 'delete' ? url.replace('gid=194', 'gid=195') : url;
        return { ...identity, frameId: String(++serial), documentReference: liveUrl, text: '',
          controls: controls.filter(control => !args.controlQuery || control.label?.includes(args.controlQuery)),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'click') {
        if (args.x === 0) mode = 'file';
        if (args.x === 1) mode = 'edit';
        if (args.x === 4) mode = 'download';
        if (args.x === 6) {
          assert.equal(bareMenu, false, 'a bare Delete control might act immediately');
          mode = 'delete';
          if (changedAddress) address = '3:4';
        }
        if (args.x === 7) {
          assert.equal(mode, 'delete');
          assert.equal(address, selected);
          assert.ok(!foreign && !wrongAction && !changedAddress);
          writes.push(selected);
          if (!noMutation) phase = selected === '2:3' ? 1 : 2;
          mode = 'editor';
          if (lost) return { ...identity, state: 'error', reason: 'response_lost' };
        }
        assert.notEqual(args.x, 8, 'clear cells cannot replace native dimension deletion');
        return identity;
      }
      if (operation === 'key') {
        if (args.key === 'Enter') selected = address;
        else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
        return identity;
      }
      if (operation === 'type-text') { address = args.text; return identity; }
      assert.equal(operation, 'download-attachment');
      assert.equal(mode, 'download');
      assert.equal(args.x, 5);
      mode = 'editor';
      downloads++;
      const position = phase ? '3' : '5', end = phase === 2 ? 'B' : 'D';
      const expression = unsupportedFormula ? 'A2' : lateFormula ? '$D$5+$C$6'
        : `$${end}$${phase && wrongFormula ? '5' : position}+SUM(A1:A${position})`;
      const grid = '<row r="1"><c r="A1" t="inlineStr"><is><t>header</t></is></c>'
        + `<c r="${end}1"${styled ? ' s="1"' : ''}><f>${expression}</f><v>9</v></c></row>`
        + (phase ? '' : '<row r="2"><c r="A2"><v>7</v></c><c r="B2"><f>INDIRECT("D5")</f></c></row>'
          + '<row r="3"><c r="A3" t="inlineStr"><is><t>removed</t></is></c></row>')
        + `<row r="${phase ? '2' : '4'}"><c r="A${phase ? '2' : '4'}" t="b"><v>1</v></c></row>`
        + `<row r="${position}"><c r="${end}${position}"><v>17</v></c></row>`
        + (phase === 2 ? '' : `<row r="${phase ? '4' : '6'}"><c r="C${phase ? '4' : '6'}" t="inlineStr"><is><t>001</t></is></c></row>`);
      const neighbor = '<row r="1"><c r="A1"><v>'
        + (phase && changedNeighbor || laterConcurrent && downloads > 3 ? '99' : '5')
        + `</v></c><c r="B1"><f>'Data rows'!$${end}$${position}</f><v>17</v></c></row>`;
      const merge = phase && extraMerge ? '<mergeCells><mergeCell ref="C1:D1"/></mergeCells>' : '';
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Data rows" r:id="main"/><sheet name="Summary" r:id="next"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="next" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/styles.xml': '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="2"/></cellXfs></styleSheet>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' + grid + '</sheetData></worksheet>',
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData>' + neighbor + '</sheetData>' + merge + '</worksheet>',
      });
      const filePath = join(temp, 'current.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    return { writes, get downloads() { return downloads; } };
  }

  for (const options of [{}, { lost: true, russian: true }]) {
    const browser = fixture(options);
    const receipt = await run(noOp, removeRows, removeColumns);
    assert.equal(receipt.state, 'ready', JSON.stringify(receipt));
    assert.deepEqual(receipt.batch, { requested: 3, applied: 2, verified: 3, steps: [
      { request: 'updateCells', sheetId: 194, range: undefined, outcome: 'unchanged' },
      { request: 'deleteDimension', sheetId: 194, range: '2:3', outcome: 'verified' },
      { request: 'deleteDimension', sheetId: 194, range: 'B:C', outcome: 'verified' },
    ] });
    assert.deepEqual(browser.writes, ['2:3', 'B:C']);
    assert.equal(browser.downloads, 5);
  }
  for (const [options, requests, stage] of [
    [{ wrongAction: true }, [removeRows], 'sheet_delete_dimension_menu'],
    [{ bareMenu: true }, [removeRows], 'sheet_delete_dimension_menu'],
    [{ changedAddress: true }, [removeRows], 'sheet_delete_dimension_menu'],
    [{ foreign: true }, [removeRows], 'sheet_delete_dimension_menu'],
    [{ unsupportedFormula: true }, [removeRows], 'sheet_batch_preflight'],
    [{ styled: true }, [removeRows], 'sheet_batch_preflight'],
    [{ lateFormula: true }, [removeRows, removeColumns], 'sheet_batch_preflight'],
    [{}, [removeRows, deletion('ROWS', 20, 21)], 'sheet_batch_preflight'],
    [{}, [otherWrite, removeRows], 'sheet_batch_preflight'],
  ]) {
    const browser = fixture(options);
    const receipt = await run(...requests);
    assert.equal(receipt.outcome, 'not_dispatched', JSON.stringify(receipt));
    assert.equal(receipt.stage, stage);
    assert.deepEqual(browser.writes, []);
  }
  for (const options of [{ lost: true, noMutation: true }, { changedNeighbor: true }, { wrongFormula: true }, { extraMerge: true }]) {
    const browser = fixture(options);
    const receipt = await run(removeRows, removeColumns);
    assert.equal(receipt.code, 'EDITORS_ACTION_UNKNOWN', JSON.stringify(receipt));
    assert.equal(receipt.batch.stoppedAt, 1);
    assert.deepEqual(browser.writes, ['2:3']);
  }
  const concurrent = fixture({ laterConcurrent: true });
  const receipt = await run(removeRows, removeColumns);
  assert.equal(receipt.outcome, 'partial');
  assert.equal(receipt.batch.stoppedAt, 2);
  assert.deepEqual(concurrent.writes, ['2:3']);
});

test('Sheets batch adds blank tabs and renames exact gids while preserving dependent formulas', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-batch-add-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_add_book_1234/edit';
  const input = book + '?resourcekey=fixture-link#gid=0';
  const command = 'batch-update-spreadsheet';
  const add = properties => ({ addSheet: properties === undefined ? {} : { properties } });
  const rename = (sheetId, title) => ({ updateSheetProperties: { properties: { sheetId, title }, fields: 'title' } });
  const named = add({ title: 'Result', index: 2, sheetType: 'GRID', hidden: false });
  const parse = (...requests) => parseWorkflow(command, JSON.stringify({ spreadsheet_url: input, requests }));
  for (const props of [{ sheetId: 99 }, { gridProperties: { rowCount: 10 } }, { sheetType: 'OBJECT' }, { hidden: true },
    { title: '' }, { title: ' Leading space' }, { index: '2' }]) {
    assert.throws(() => parse(add(props)), { code: 'EDITORS_SPEC_INVALID' });
  }
  for (const request of [{ updateSheetProperties: { ...rename(5, 'Good').updateSheetProperties, fields: '*' } },
    rename(-1, 'Good'), rename(5, ' '), rename('5', 'Good')]) {
    assert.throws(() => parse(request), { code: 'EDITORS_SPEC_INVALID' });
  }

  function fixture({ loseAdd = false, loseRename = false, renameNotApplied = false, hiddenLast = false, changedPrevious = false,
    wrongPosition = false, newNotBlank = false, switchOnly = false, linkedFormula = false,
    staleFormula = false, changedLiteral = false, staleRule = false } = {}) {
    const tabs = [{ gid: 0, name: 'Original' }, { gid: 5, name: 'Last', hidden: hiddenLast }];
    const actions = new Map(), writes = [];
    let active = tabs[0], mode = 'editor', serial = 0, entered = '', adds = 0;
    const reference = () => `${book}#gid=${active.gid}`;
    const state = () => ({ state: 'ready', sessionId: 'native-add-fixture', documentReference: reference(),
      title: 'Book - Google Sheets', kind: 'trelio.browser-text/v1', scanLimited: false, nextControlsOffset: null });
    const lost = () => ({ ...state(), state: 'error', reason: 'response_lost' });
    const perform = async (op, args) => {
      if (op === 'navigate') {
        const destination = new URL(args.url);
        assert.equal(destination.searchParams.get('resourcekey'), 'fixture-link');
        active = tabs.find(tab => tab.gid === Number(new URLSearchParams(destination.hash.slice(1)).get('gid')));
        assert.ok(active && !active.hidden);
        mode = 'editor';
        return state();
      }
      if (op === 'read-text') {
        actions.clear();
        const controls = [];
        const item = (role, label, action, attrs = {}) => {
          const x = controls.length + 10;
          if (action) actions.set(x, action);
          controls.push({ role, label, x, y: 1, ...attrs });
        };
        if (mode === 'file') item('menuitem', 'Download', () => { mode = 'export'; });
        else if (mode === 'export') item('menuitem', 'Microsoft Excel (.xlsx)');
        else if (mode === 'renameMenu') item('menuitem', 'Rename', () => { mode = 'rename'; });
        else if (mode === 'rename') item('textbox', '', undefined, { focused: true });
        else {
          item('menuitem', 'File', () => { mode = 'file'; });
          item('button', 'All sheets', () => { mode = 'sheets'; });
          item('button', 'Document status: Saved to Drive');
          item('option', active.name, undefined, { selected: true });
          item('button', 'Add sheet', () => {
            assert.equal(active, tabs.at(-1), 'start from the last physical tab');
            writes.push(['add', active.gid]);
            if (switchOnly) {
              active = tabs[0];
              return lost();
            }
            active = { gid: 10 + adds, name: 'Sheet' + (3 + adds++) };
            if (wrongPosition) tabs.splice(1, 0, active);
            else tabs.push(active);
            return loseAdd ? lost() : undefined;
          });
          if (mode === 'sheets') {
            for (const tab of tabs.filter(tab => tab !== active && !tab.hidden)) {
              item('menuitem', tab.name, () => { active = tab; mode = 'editor'; });
            }
          }
        }
        return { ...state(), frameId: String(++serial),
          controls: controls.filter(control => !args.controlQuery || control.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      }
      assert.equal(args.frameId, String(serial));
      if (op === 'click') return actions.get(args.x)() ?? state();
      if (op === 'key') {
        if (args.key === 'Alt+Shift+S') mode = 'renameMenu';
        else if (args.key === 'Enter' && mode === 'rename') {
          writes.push(['rename', active.gid, entered]);
          if (!renameNotApplied) active.name = entered;
          mode = 'editor';
          if (loseRename) return lost();
        } else assert.equal(args.key, 'Control+A');
        return state();
      }
      if (op === 'type-text') {
        assert.equal(mode, 'rename');
        entered = args.text;
        return state();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(mode, 'export');
      mode = 'editor';
      const renamed = writes.some(([verb, gid]) => verb === 'rename' && gid === 5);
      const linkedName = staleFormula ? 'Last' : tabs.find(tab => tab.gid === 5).name;
      const link = name => `'${name.replaceAll("'", "''")}'!$A$1`;
      const linkedCell = link(linkedName);
      const crossTab = `<c r="B1"><f>${linkedCell}+N("Last!A1")</f><v>99</v></c>`;
      const validation = `<dataValidations><dataValidation type="custom" sqref="B1"><formula1>${link(staleRule ? 'Last' : linkedName)}=6</formula1></dataValidation></dataValidations>`;
      const archive = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets>' + tabs.map(({ gid, name, hidden }) =>
          `<sheet name="${name}" r:id="tab${gid}"${hidden ? ' state="hidden"' : ''}/>`).join('') + '</sheets>'
          + (linkedFormula ? `<definedNames><definedName name="Anchor">${linkedCell}</definedName></definedNames>` : '') + '</workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>' + tabs.map(({ gid }) =>
          `<Relationship Id="tab${gid}" Type="ooxml/worksheet" Target="worksheets/sheet${gid + 1}.xml"/>`).join('') + '</Relationships>',
        ...Object.fromEntries(tabs.map(({ gid }) => [`xl/worksheets/sheet${gid + 1}.xml`,
          '<worksheet><sheetData>' + (gid < 10 || newNotBlank
            ? `<row r="1"><c r="A1"><v>${(changedPrevious && adds || changedLiteral && renamed) && gid === 0 ? 99 : 1 + gid}</v></c>`
              + (linkedFormula && gid === 0 ? crossTab : '') + '</row>' : '')
            + '</sheetData>' + (linkedFormula && gid === 0 ? validation : '') + '</worksheet>'])),
      });
      const path = join(directory, 'fixture.xlsx');
      await writeFile(path, archive);
      return { ...state(), kind: 'trelio.browser-file/v1', filePath: path, sizeBytes: archive.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(archive).digest('hex') };
    };
    return { writes, run: (...requests) => executeWorkflow(command, parse(...requests), perform, { platform: 'linux' }) };
  }

  const browser = fixture({ loseAdd: true, loseRename: true });
  const result = await browser.run(named, add());
  assert.deepEqual(result.batch.steps, [
    { request: 'addSheet', outcome: 'verified', sheetId: 10, sheet: 'Result', url: book + '#gid=10' },
    { request: 'addSheet', outcome: 'verified', sheetId: 11, sheet: 'Sheet4', url: book + '#gid=11' },
  ]);
  assert.deepEqual(browser.writes, [['add', 5], ['rename', 10, 'Result'], ['add', 10]]);
  for (const [options, requests, code] of [
    [{}, [add(), add({ index: 2 })], 'EDITORS_TARGET_UNVERIFIED'],
    [{ hiddenLast: true }, [add()], 'EDITORS_TARGET_UNVERIFIED'],
    [{}, [add({ title: 'last' })], 'EDITORS_TARGET_AMBIGUOUS'],
    [{}, [named, add({ title: 'Result' })], 'EDITORS_TARGET_AMBIGUOUS'],
  ]) {
    const refused = fixture(options);
    await assert.rejects(refused.run(...requests), { code, stage: 'sheet_batch_preflight', outcome: 'not_dispatched' });
    assert.deepEqual(refused.writes, []);
  }
  for (const options of [{ changedPrevious: true }, { wrongPosition: true }, { newNotBlank: true }, { switchOnly: true }]) {
    const uncertain = fixture(options);
    await assert.rejects(uncertain.run(named, add()), { code: 'EDITORS_ACTION_UNKNOWN', stage: 'sheet_add_readback', outcome: 'unknown' });
    assert.deepEqual(uncertain.writes, [['add', 5]]);
  }
  const renameUncertain = fixture({ loseRename: true, renameNotApplied: true });
  await assert.rejects(renameUncertain.run(named, add()), {
    code: 'EDITORS_ACTION_UNKNOWN', stage: 'sheet_add_tab_rename',
    reference: { kind: 'spreadsheets', url: book + '#gid=10', sheetId: 10, sheet: 'Sheet3' },
  });
  assert.deepEqual(renameUncertain.writes, [['add', 5], ['rename', 10, 'Result']]);
  // The same native tab menu also applies to an existing gid. The fixture
  // models Google updating references in another tab without editing text literals.
  const existing = fixture({ linkedFormula: true, loseRename: true });
  const renamed = await existing.run(rename(5, "Bob's review"), rename(5, "Bob's review"), rename(5, 'Final'));
  assert.deepEqual(renamed.batch.steps, [
    { request: 'updateSheetProperties', sheetId: 5, url: book + '#gid=5', outcome: 'verified', sheet: "Bob's review" },
    { request: 'updateSheetProperties', sheetId: 5, url: book + '#gid=5', outcome: 'unchanged', sheet: "Bob's review" },
    { request: 'updateSheetProperties', sheetId: 5, url: book + '#gid=5', outcome: 'verified', sheet: 'Final' },
  ]);
  assert.equal(renamed.batch.applied, 2);
  assert.deepEqual(existing.writes, [['rename', 5, "Bob's review"], ['rename', 5, 'Final']]);
  const conflict = fixture();
  await assert.rejects(conflict.run(rename(5, 'Result'), add({ title: 'Result' })), {
    code: 'EDITORS_TARGET_AMBIGUOUS', stage: 'sheet_batch_preflight', outcome: 'not_dispatched',
  });
  assert.deepEqual(conflict.writes, []);
  for (const options of [{ staleFormula: true }, { changedLiteral: true }, { staleRule: true }]) {
    const suspicious = fixture({ linkedFormula: true, ...options });
    await assert.rejects(suspicious.run(rename(5, 'Result'), add()), error => error.outcome === 'unknown'
      && error.stage === 'sheet_rename_readback' && error.reference.url === book + '#gid=5' && error.batch.stoppedAt === 1);
    assert.deepEqual(suspicious.writes, [['rename', 5, 'Result']]);
  }
});

test('packaged Sheets duplicate verifies the copy and each move to its final index', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-duplicate-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, 'package');
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const hostFile = join(directory, 'host.mjs');
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'TABLE_PASTE'];
  await writeFile(hostFile, features.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let VISUAL_ALT_SHIFT_S_API;
      export let runVisualSession;
      export function useFixture(perform, nativeMenu = true) {
        runVisualSession = perform;
        VISUAL_ALT_SHIFT_S_API = nativeMenu ? 'trelio.visual-alt-shift-s/v1' : null;
      }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(hostFile).href, host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_exact_duplicate/edit';
  const req = (insertSheetIndex = 1, extra = {}) => ({ duplicateSheet: { sourceSheetId: 99, insertSheetIndex, ...extra } });
  const run = (...requests) => runPackaged(['batch-update-spreadsheet', '--input-stdin'], env, Readable.from([JSON.stringify({
    spreadsheet_url: book + '?resourcekey=fixture-link#gid=99', requests,
  })]));
  host.useFixture(() => assert.fail('invalid input reached Chromium'));
  for (const invalid of [req(1, { newSheetId: 81 }), req(1, { sourceSheetId: '99' }), req(-1), req(null),
    req(1, { newSheetName: ' Bad ' }), { duplicateSheet: { sourceSheetId: 99 } }]) {
    assert.equal((await run(invalid)).code, 'EDITORS_SPEC_INVALID');
  }

  function fixture({ lost, stayOnSource, wrongPosition, badCopy, badNeighbor, badRule, selectedMultiple, wrongGid,
    hideSource, hideOther, unsupportedMenu, changeRename, useRussian, nativeMenu = true,
    unavailableMoveAt, noMoveAt, changedOnMoveAt } = {}) {
    const tabs = [{ gid: 99, part: 1, name: 'Source', value: 7 }, { gid: 25, part: 2, name: 'Other', value: 42 }];
    const writes = [], actions = new Map();
    let active = tabs[0], panel = 'editor', serial = 0, duplicates = 0, moves = 0, entered = '', narrowed = false;
    const copyLabel = useRussian ? 'Создать копию' : 'Duplicate';
    const state = () => ({ state: 'ready', sessionId: 'native-duplicate-fixture',
      documentReference: `${book}#gid=${wrongGid && narrowed ? 87 : active.gid}`,
      kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets', scanLimited: false, nextControlsOffset: null });
    const lostReply = () => ({ ...state(), state: 'error', reason: 'response_lost' });
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') {
        const url = new URL(args.url);
        assert.equal(url.searchParams.get('resourcekey'), 'fixture-link');
        active = tabs.find(tab => url.hash === '#gid=' + tab.gid);
        assert.ok(active);
        panel = 'editor';
        return state();
      }
      if (operation === 'read-text') {
        actions.clear();
        const controls = [];
        const item = (role, label, action, attrs = {}) => {
          const x = controls.length + 10;
          if (action) actions.set(x, action);
          controls.push({ role, label, x, y: 1, ...attrs });
        };
        if (panel === 'file') item('menuitem', 'Download', () => { panel = 'download'; });
        else if (panel === 'download') item('menuitem', 'Microsoft Excel (.xlsx)');
        else if (panel === 'menu') {
          item('menuitem', 'Rename', () => { panel = 'rename'; });
          if (active.copy && unavailableMoveAt !== moves + 1) {
            for (const [direction, offset] of [['left', -1], ['right', 1]]) {
              const from = tabs.indexOf(active), to = from + offset;
              if (!tabs[to]) continue;
              const label = useRussian ? (offset < 0 ? 'Сдвинуть влево' : 'Сдвинуть вправо') : `Move ${direction}`;
              item('menuitem', label, () => {
                moves++;
                writes.push([direction, active.gid]);
                if (noMoveAt !== moves) [tabs[from], tabs[to]] = [tabs[to], tabs[from]];
                panel = 'editor';
                return lost ? lostReply() : undefined;
              });
            }
          }
          if (!unsupportedMenu) item('menuitem', copyLabel, () => {
            assert.equal(panel, 'menu');
            writes.push(['duplicate', active.gid]);
            const copy = { ...active, gid: 700 + duplicates, part: 3 + duplicates++, name: `Copy ${duplicates}`, copy: true };
            tabs.splice(wrongPosition ? tabs.length : tabs.indexOf(active) + 1, 0, copy);
            if (!stayOnSource) active = copy;
            panel = 'editor';
            return lost ? lostReply() : undefined;
          });
        } else if (panel === 'rename') item('textbox', '', undefined, { focused: true });
        else {
          item('menuitem', 'File', () => { panel = 'file'; });
          item('button', 'Document status: Saved to Drive');
          for (const tab of tabs) {
            // After a successful duplication the current tab may be the
            // source or the copy. A plain click selects only one tab.
            item(tab === active ? 'option' : 'button', tab.name, () => {
              active = tab;
              narrowed = true;
            }, tab === active ? { selected: true } : {});
          }
          if (selectedMultiple && narrowed) item('option', 'Other selected tab', undefined, { selected: true });
        }
        return { ...state(), frameId: String(++serial), controls: controls.filter(control => !args.controlQuery
          || control.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      }
      assert.equal(args.frameId, String(serial));
      if (operation === 'click') return actions.get(args.x)() ?? state();
      if (operation === 'key') {
        if (args.key === 'Alt+Shift+S') panel = 'menu';
        else if (args.key === 'Enter' && panel === 'rename') {
          assert.ok(active.copy, 'rename never targets the source');
          writes.push(['rename', active.gid, entered]);
          if (!changeRename) active.name = entered;
          panel = 'editor';
          if (lost) return lostReply();
        } else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
        return state();
      }
      if (operation === 'type-text') { assert.equal(panel, 'rename'); entered = args.text; return state(); }
      assert.equal(operation, 'download-attachment');
      assert.equal(panel, 'download');
      panel = 'editor';
      const archive = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets>' + tabs.map(({ name, part }) =>
          `<sheet name="${name}" sheetId="${part}" r:id="tab${part}"${part === 1 && hideSource || part === 2 && hideOther ? ' state="hidden"' : ''}/>`).join('')
          + '</sheets><definedNames><definedName name="Input">Source!$A$1</definedName></definedNames></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships>' + tabs.map(({ part }) =>
          `<Relationship Id="tab${part}" Type="ooxml/worksheet" Target="worksheets/sheet${part}.xml"/>`).join('') + '</Relationships>',
        ...Object.fromEntries(tabs.map(({ part, value, copy }) => [`xl/worksheets/sheet${part}.xml`,
          '<worksheet><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" state="frozen"/></sheetView></sheetViews>'
          + `<sheetData><row r="1"><c r="A1"><v>${part === 2 && (badNeighbor && duplicates || changedOnMoveAt === moves) ? 11 : value}</v></c>`
          + `<c r="B1"><f>A1+${copy && badCopy ? '2' : '1'}</f><v>${value + 1}</v></c></row></sheetData>`
          + '<mergeCells><mergeCell ref="A4:A5"/></mergeCells><dataValidations><dataValidation type="whole" operator="greaterThan" sqref="B2">'
          + `<formula1>${copy && badRule ? '1' : '0'}</formula1></dataValidation></dataValidations></worksheet>`])),
      });
      const filePath = join(directory, 'copy.xlsx');
      await writeFile(filePath, archive);
      return { ...state(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: archive.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(archive).digest('hex') };
    }, nativeMenu);
    return writes;
  }

  const writes = fixture({ lost: true, useRussian: true });
  const success = await run(req(1, { newSheetName: 'Result' }), req(3, { sourceSheetId: 25 }));
  assert.equal(success.state, 'ready', JSON.stringify(success));
  assert.deepEqual(success.batch.steps, [
    { request: 'duplicateSheet', sourceSheetId: 99, index: 1, sheet: 'Result', sheetId: 700, url: book + '#gid=700', outcome: 'verified' },
    { request: 'duplicateSheet', sourceSheetId: 25, index: 3, sheet: 'Copy 2', sheetId: 701, url: book + '#gid=701', outcome: 'verified' },
  ]);
  assert.deepEqual(writes, [['duplicate', 99], ['rename', 700, 'Result'], ['duplicate', 25]]);

  const repositioned = fixture({ lost: true, useRussian: true });
  const positions = await run(req(0, { sourceSheetId: 25, newSheetName: 'Front' }), req(3, { newSheetName: 'Tail' }));
  assert.equal(positions.state, 'ready', JSON.stringify(positions));
  assert.deepEqual(positions.batch.steps.map(({ index, sheet, sheetId }) => [index, sheet, sheetId]),
    [[0, 'Front', 700], [3, 'Tail', 701]]);
  assert.deepEqual(repositioned, [['duplicate', 25], ['left', 700], ['left', 700], ['rename', 700, 'Front'],
    ['duplicate', 99], ['right', 701], ['rename', 701, 'Tail']]);

  const stays = fixture({ stayOnSource: true });
  assert.equal((await run(req())).batch?.steps[0].sheetId, 700);
  assert.deepEqual(stays, [['duplicate', 99]]);
  for (const [options, requests] of [[{}, [req(1), req(4)]], [{}, [req(1, { newSheetName: 'oTheR' })]],
    [{ selectedMultiple: true }, [req()]], [{ wrongGid: true }, [req()]], [{ hideSource: true }, [req()]],
    [{ hideOther: true }, [req(2)]],
    [{ unsupportedMenu: true }, [req()]], [{ nativeMenu: false }, [req()]]]) {
    const refused = fixture(options);
    assert.equal((await run(...requests)).outcome, 'not_dispatched');
    assert.deepEqual(refused, []);
  }
  for (const options of [{ wrongPosition: true }, { badCopy: true }, { badNeighbor: true }, { badRule: true }]) {
    const dispatched = fixture({ lost: true, ...options });
    const uncertain = await run(req(1, { newSheetName: 'Result' }), req(3, { sourceSheetId: 25 }));
    assert.equal(uncertain.outcome, 'unknown', JSON.stringify(uncertain));
    assert.equal(uncertain.stage, 'sheet_duplicate_readback');
    assert.equal(uncertain.batch.stoppedAt, 1);
    assert.deepEqual(dispatched, [['duplicate', 99]], 'do not repeat or rename an unverified copy');
  }
  for (const options of [{ noMoveAt: 2 }, { changedOnMoveAt: 2 }, { unavailableMoveAt: 2 }]) {
    const interrupted = fixture({ lost: true, ...options });
    const result = await run(req(0, { sourceSheetId: 25, newSheetName: 'Front' }), req());
    assert.equal(result.outcome, options.unavailableMoveAt ? 'partial' : 'unknown', JSON.stringify(result));
    assert.equal(result.batch.stoppedAt, 1);
    assert.equal(result.reference.url, book + '#gid=700');
    assert.equal(result.reference.index, 1, 'return the last verified index of the exact copy');
    assert.equal(result.reference.destinationIndex, 0);
    assert.equal(result.reference.pendingIndex, options.unavailableMoveAt ? undefined : 0);
    assert.deepEqual(interrupted, [['duplicate', 25], ['left', 700], ...(options.unavailableMoveAt ? [] : [['left', 700]])],
      'the failed move is never repeated and no rename or later request is dispatched');
  }
  const renamed = fixture({ lost: true, changeRename: true });
  const stopped = await run(req(0, { newSheetName: 'Result' }));
  assert.equal(stopped.outcome, 'unknown');
  assert.equal(stopped.reference?.url, book + '#gid=700');
  assert.equal(stopped.reference.index, 0);
  assert.deepEqual(renamed, [['duplicate', 99], ['left', 700], ['rename', 700, 'Result']]);
});

test('row insertion follows relative, absolute and qualified references without rewriting quoted text', () => {
  const adjust = (formula, current = 'Data rows') => translateFormulaAfterRowInsertion(formula, current, 'Data rows', 3, 2);
  assert.equal(adjust('=SUM($A$1:B4)+$3:$4+LOG10(A4)+N("A4")'), '=SUM($A$1:B6)+$5:$6+LOG10(A6)+N("A4")');
  assert.equal(adjust('=LOG10 (A4)'), '=LOG10 (A6)');
  assert.equal(adjust('=SUM(\'Data rows\'!$A$3:B4, Book!B3:B4)+C4', 'Summary'),
    '=SUM(\'Data rows\'!$A$5:B6, Book!B3:B4)+C4');
  assert.equal(adjust('=SUM(A:A)'), '=SUM(A:A)');
  assert.equal(adjust('=SUM(Orders[@Amount])'), null);
});

test('sheet rename projects direct references and normalizes XLSX qualifiers on both sides', () => {
  const before = `=SUM(Input!$A$2:B5,'Input'!$A:$B,INPUT!$1:3,'Neighbor'!A5:A,Neighbor!Local_Total,Input!Local_Total)`
    + `+N("Input!A1 ""quoted""")+A1+Input_Total`;
  const after = `=SUM(Renamed!$A$2:B5,'renamed'!$A:$B,RENAMED!$1:3,Neighbor!A5:A,'NEIGHBOR'!Local_Total,Renamed!Local_Total)`
    + `+N("Input!A1 ""quoted""")+A1+Input_Total`;
  const expected = `=SUM('renamed'!$A$2:B5,'renamed'!$A:$B,'renamed'!$1:3,'neighbor'!A5:A,'neighbor'!Local_Total,'renamed'!Local_Total)`
    + `+N("Input!A1 ""quoted""")+A1+Input_Total`;
  assert.equal(translateFormulaAfterSheetRename(before, 'Input', 'Renamed'), expected);
  assert.equal(translateFormulaAfterSheetRename(after, 'Renamed', 'Renamed'), expected);
  assert.notEqual(translateFormulaAfterSheetRename(before, 'Renamed', 'Renamed'), expected);
  assert.notEqual(translateFormulaAfterSheetRename(after.replace('Neighbor!A5:A', 'Neighbor!B5:B'), 'Renamed', 'Renamed'), expected);
  assert.equal(translateFormulaAfterSheetRename("='O''Brien'!B2+'O''Brien Archive'!B2", "O'Brien", "Новый 'Лист'"),
    "='новый ''лист'''!B2+'o''brien archive'!B2");
  assert.equal(translateFormulaAfterSheetRename('=SHEET()+N("INDIRECT(Input!A1)")+Library.INDIRECT_LIMIT', 'Input', 'Renamed'),
    '=SHEET()+N("INDIRECT(Input!A1)")+Library.INDIRECT_LIMIT');
});

test('sheet rename refuses opaque, external and ambiguous qualifiers before comparing formulas', () => {
  for (const formula of [
    '=INDIRECT("Input!A1")', '=_xlfn.Indirect ("A1")', '=INDIRECT.EXT(A1)', '=IMPORTRANGE(A1, B1)', '=SHEET("Input")', '=SHEET(A1)',
    '=SUM(Input:Neighbor!A1)', '=SUM(Input : Neighbor!A1)', "=SUM('Input:Neighbor'!A1)", "=SUM(Input:'Other sheet'!A1)",
    '=SUM([other.xlsx]Input!A1)', "=SUM('[other.xlsx]Input'!A1)", "=SUM('Input'!A1:'Neighbor'!A2)",
    '=SUM(Orders[Total])', '=Input!Orders[@Total]', '=Input!R[-1]C[1]', '=Input!Other!A1', '=Input!SUM(A1)',
    '=Input!$Total', '=Input!', '=Input!#REF!', '="unclosed', '',
  ]) assert.equal(translateFormulaAfterSheetRename(formula, 'Input', 'Renamed'), null, formula);
  assert.equal(translateFormulaAfterSheetRename('=Input!A1', 'Input', 'Renamed:External'), null);
});

test('column insertion moves only references on the affected axis and sheet', () => {
  const adjust = (formula, sheet = 'Data columns') => translateFormulaAfterColumnInsertion(formula, sheet, 'Data columns', 2, 2);
  assert.equal(adjust('=SUM($A$1:B4)+SUM($B:C)+SUM(3:4)+LOG10(B4)+N("B4")'),
    '=SUM($A$1:D4)+SUM($D:E)+SUM(3:4)+LOG10(D4)+N("B4")');
  assert.equal(adjust('=SUM(\'Data columns\'!$B$3:C4, Other!B3:C4, B4)', 'Summary'),
    '=SUM(\'Data columns\'!$D$3:E4, Other!B3:C4, B4)');
  assert.equal(adjust('=SUM(\'Data columns\'!$B:C)', 'Summary'), '=SUM(\'Data columns\'!$D:E)');
  assert.equal(adjust('=$XFD$1'), null);
  assert.equal(adjust('=SUM(Orders[@Amount])'), null);
});

test('a Sheets column insertion binds direction and width to the same selection and reconciles the full workbook', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'column-insertion-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_column_insert_1234/edit#gid=194';
  const operation = 'insert-sheet-columns';
  const input = { url, sheet: 'Data columns', beforeColumn: 2, columnCount: 2 };
  const parse = change => parseWorkflow(operation, JSON.stringify({ ...input, ...change }));
  assert.equal(parse().address, 'B1:C1');
  assert.equal(parse({ beforeColumn: 26, columnCount: 3 }).address, 'Z1:AB1');
  assert.equal(parse({ columnCount: 1 }).address, 'B1');
  assert.equal(parse({ url: 'synthetic_column_insert_1234' }).url, url.replace('#gid=194', ''));
  for (const change of [{ beforeColumn: 0 }, { columnCount: 1.5 }, { columnCount: '2' }]) {
    assert.throws(() => parse(change), { code: 'EDITORS_SPEC_INVALID' });
  }
  assert.throws(() => parse({ beforeColumn: 18_278 }), /EDITORS_RANGE_INVALID/u);
  assert.throws(() => parseCommand(['edit', operation, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal(parseCommand(['edit', operation, '--input-stdin']).inputStdin, true);
  assert.equal((await runEditors(['edit', operation, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');

  function fixture({ lostReply, wrongDirection, wrongCount, wrongAddress, wrongGid, changedNeighbor, unchanged, russian, exportRefusals = 0 } = {}) {
    const state = { writes: 0, downloads: 0 };
    const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
    let menu = 'editor', address = 'A1', selectedAddress, serial = 0, lastFrame;
    const perform = async (op, args) => {
      if (op === 'navigate') return identity;
      if (op === 'read-text') {
        const shownCount = wrongCount ? 12 : 2;
        const byMenu = {
          editor: [[0, 'File', 'menuitem'], [1, 'Data columns', 'option'], [2, 'Sheet address', 'textbox'],
            [3, russian ? 'Вставка' : 'Insert', 'menuitem']],
          file: [[4, 'Download ►', 'menuitem']],
          download: [[5, 'Microsoft Excel (.xlsx)', 'menuitem']],
          insert: [[6, russian ? 'Столбцы ►' : 'Columns ►', 'menuitem']],
          columns: [...(wrongDirection ? [] : [[7, russian ? `Вставить слева: ${shownCount}` : `Insert ${shownCount} columns left`, 'menuitem']]),
            [8, russian ? 'Вставить справа: 2' : 'Insert 2 columns right', 'menuitem']],
        };
        lastFrame = 'columns-' + ++serial;
        return { ...identity, frameId: lastFrame, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
          documentReference: wrongGid && menu === 'columns' ? url.replace('#gid=194', '#gid=195') : url,
          scanLimited: false, nextControlsOffset: null,
          controls: byMenu[menu].filter(([, label]) => !args.controlQuery || label.includes(args.controlQuery))
            .map(([x, label, role]) => ({ x, y: 1, label, role, ...(role === 'option' ? { selected: true } : {}) })),
          fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
            state: check.label === 'Sheet address' && check.values.includes(address) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, lastFrame);
      lastFrame = undefined;
      if (op === 'click') {
        if (args.x === 0) menu = 'file';
        if (args.x === 4) menu = 'download';
        if (args.x === 3) menu = 'insert';
        if (args.x === 6) {
          menu = 'columns';
          if (wrongAddress) address = 'C1:D1';
        }
        if (args.x === 7) {
          assert.equal(menu, 'columns');
          assert.equal(selectedAddress, 'B1:C1');
          assert.equal(address, selectedAddress);
          menu = 'editor';
          state.writes++;
          if (lostReply) return { ...identity, state: 'error', reason: 'response_lost' };
        }
        assert.notEqual(args.x, 8, 'inserting to the right affects a different range');
        return identity;
      }
      if (op === 'key') {
        if (args.key === 'Enter') selectedAddress = address;
        else assert.equal(args.key, 'Control+A');
        return identity;
      }
      if (op === 'type-text') {
        address = args.text;
        return identity;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 'download');
      menu = 'editor';
      state.downloads++;
      if (state.writes && state.downloads - 1 <= exportRefusals) {
        return { ...identity, state: 'error', reason: 'attachment_unsupported' };
      }
      const applied = state.writes && !unchanged;
      const [first, second, formula] = applied ? ['D', 'E', 'F'] : ['B', 'C', 'D'];
      const bytes = fixtureArchive({
        'xl/workbook.xml': '<workbook><sheets><sheet name="Data columns" r:id="main"/><sheet name="Summary" r:id="summary"/></sheets></workbook>',
        'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="summary" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
        'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>001</t></is></c>'
          + `<c r="${first}1"><v>7</v></c><c r="${second}1" t="b"><v>1</v></c>`
          + `<c r="${formula}1"><f>$${first}$1+${second}1+SUM(${first}:${first})+N("B1")</f></c></row></sheetData></worksheet>`,
        'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1"><v>' + (applied && changedNeighbor ? '19' : '5') + '</v></c>'
          + `<c r="B1"><f>SUM('Data columns'!$${first}$1:${second}1)</f></c></row></sheetData></worksheet>`,
      });
      const filePath = join(directory, 'fixture.xlsx');
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex') };
    };
    const run = (command = operation, spec = parse()) => executeWorkflow(command, spec, perform, { platform: 'linux' });
    return { state, run };
  }

  const batchCommand = 'batch-update-spreadsheet';
  const batch = parseWorkflow(batchCommand, JSON.stringify({ spreadsheet_id: 'synthetic_column_insert_1234', requests: [
    { insertDimension: { range: { sheetId: 194, dimension: 'COLUMNS', startIndex: 1, endIndex: 3 } } },
  ] }));
  const nativeBatch = fixture();
  assert.deepEqual((await nativeBatch.run(batchCommand, batch)).batch.steps,
    [{ request: 'insertDimension', sheetId: 194, range: 'B:C', outcome: 'verified' }]);
  assert.deepEqual(nativeBatch.state, { writes: 1, downloads: 3 });

  for (const options of [{}, { lostReply: true }, { russian: true }]) {
    const browser = fixture(options);
    assert.deepEqual(await browser.run(), { outcome: 'verified', sheet: 'Data columns', url, range: 'B:C',
      columnsInserted: 2, verification: 'xlsx_workbook_cells' });
    assert.deepEqual(browser.state, { writes: 1, downloads: 2 });
  }
  const oneRefusal = fixture({ exportRefusals: 1 });
  assert.equal((await oneRefusal.run()).outcome, 'verified');
  assert.deepEqual(oneRefusal.state, { writes: 1, downloads: 3 });
  const twoRefusals = fixture({ exportRefusals: 2 });
  await assert.rejects(twoRefusals.run(), { code: 'EDITORS_ACTION_UNKNOWN', range: 'B:C', stage: 'insert_columns_readback' });
  assert.deepEqual(twoRefusals.state, { writes: 1, downloads: 3 });
  for (const options of [{ changedNeighbor: true }, { unchanged: true }]) {
    const browser = fixture(options);
    await assert.rejects(browser.run(), { code: 'EDITORS_ACTION_UNKNOWN', range: 'B:C', stage: 'insert_columns_readback' });
    assert.deepEqual(browser.state, { writes: 1, downloads: 2 });
  }
  for (const [options, code] of [[{ wrongDirection: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ wrongCount: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ wrongAddress: true }, 'EDITORS_TARGET_UNVERIFIED'], [{ wrongGid: true }, 'EDITORS_TARGET_UNVERIFIED']]) {
    const browser = fixture(options);
    await assert.rejects(browser.run(), { code, outcome: 'not_dispatched' });
    assert.deepEqual(browser.state, { writes: 0, downloads: 1 });
  }
});

test('exact workbook sheet relationship and physical range preserve exported formulas', () => {
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Parts &amp; stock" r:id="sheet1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="sheet1" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1"><f>1&lt;2</f></c><c r="A2"><f t="shared" si="2"/></c><c r="B2"><f>SUM(A1,A2)</f><v>3</v></c></row></sheetData></worksheet>',
  };
  assert.deepEqual(selectExportedFormulas(fixtureArchive(files), 'Parts & stock', 'A2:B2'), {
    cells: [{ cell: 'A2', formula: null }, { cell: 'B2', formula: '=SUM(A1,A2)' }],
    complete: false,
    representation: 'xlsx_formulas',
  });
  assert.throws(() => selectExportedFormulas(fixtureArchive(files), 'Other', 'A1'), /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['xl/_rels/workbook.xml.rels'] = '<Relationships><Relationship Id="sheet1" Type="ooxml/worksheet" Target="../outside.xml"/></Relationships>';
  assert.throws(() => selectExportedFormulas(fixtureArchive(files), 'Parts & stock', 'A1'), /EDITORS_OFFICE_EXPORT_INVALID/u);
});

test('both XLSX readers recover shared formulas from the exact worksheet outside the requested slice', () => {
  const expression = `IF(A1=1E-5,LOG10($B1+C$2+$D$4),"A1""B2")+'O''Brien'!D3+A1!F4+SUM(A:$C,$1:3,B2:C3)+Итого_A1`;
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="rows"/><sheet name="Other" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rows" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="2"><c r="B2"><f t="shared" si="0" ref="B2:D4">${expression}</f></c></row>
      <row r="3"><c r="B3"><f t="shared" si="1" ref="B3:C3">Sales[A1]</f></c><c r="C3"><f t="shared" si="1"/><v>8</v></c></row>
      <row r="4"><c r="B4"><f>3+5</f><v>8</v></c><c r="C4"><f t="shared" si="2"/><v>8</v></c>
        <c r="D4"><f t="shared" si="0">9</f><v>8</v></c><c r="E4"><f t="shared" si="0"/><v>8</v></c></row>
      <row r="5"><c r="B5"><f t="shared" si="3" ref="B5:C5">7+1</f></c><c r="C5"><f t="shared" si="3"/><v>8</v></c></row>
      <row r="6"><c r="B6"><f t="shared" si="3" ref="B6:C6">6+2</f></c></row>
    </sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="B4"><f t="shared" si="2" ref="B4:C4">7+1</f></c></row></sheetData></worksheet>',
  });
  const formula = `=IF(C3=1E-5,LOG10($B3+E$2+$D$4),"A1""B2")+'O''Brien'!F5+A1!H6+SUM(C:$C,$1:5,D4:E5)+Итого_A1`;
  assert.deepEqual(selectExportedFormulas(archive, 'Rows', 'D4'), {
    cells: [{ cell: 'D4', formula }], complete: true, representation: 'xlsx_formulas',
  });
  const cells = [
    { cell: 'C3', formula: null },          // Unhandled structured reference.
    { cell: 'B4', formula: '=3+5' },        // Ordinary formula inside the shared rectangle.
    { cell: 'C4', formula: null },          // Its index only has a master on another sheet.
    { cell: 'D4', formula },
    { cell: 'E4', formula: null },          // Outside the declared rectangle.
    { cell: 'C5', formula: null },          // Duplicate master.
  ];
  assert.deepEqual(selectExportedFormulas(archive, 'Rows', 'B3:E5'), {
    cells: [
      { cell: 'B3', formula: '=Sales[A1]' },
      ...cells.slice(0, -1),
      { cell: 'B5', formula: '=7+1' },
      cells.at(-1),
    ], complete: false, representation: 'xlsx_formulas',
  });
  assert.deepEqual([...exportedSheetCells(archive, 'Rows', 'C4:E4')], cells.slice(2, 5).map(cell => ({ ...cell, value: 8 })));
});

test('named ranges preserve workbook and sheet scopes without reading grid parts or evaluating formulas', () => {
  const sheets = '<sheets><sheet name="Rows" sheetId="29" r:id="main"/><sheet name="O&apos;Brien" sheetId="82" r:id="other" state="hidden"/></sheets>';
  const names = `<definedNames>
    <definedName name="Prices">'O''Brien'!$B$2:$C$5</definedName>
    <definedName name="Prices" localSheetId="1">Rows!$d:$f</definedName>
    <definedName name="Header">Rows!$1:$2</definedName>
    <definedName name="_xlnm.Print_Area" localSheetId="0">Rows!$A$1:$F$8</definedName>
    <definedName name="Pair">Rows!A1,Rows!B2</definedName>
    <definedName name="Computed">IF(1&lt;2,1,0)</definedName>
    <definedName name="External">'[External.xlsx]Rows'!$A$1</definedName>
    <definedName name="Bad">Rows!A$$1</definedName>
    </definedNames>`;
  const files = {
    'xl/workbook.xml': `<workbook>${sheets}${names}</workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
  };
  const workbook = { type: 'workbook' };
  const read = () => [...exportedWorkbookNamedRanges(fixtureArchive(files))];
  assert.deepEqual(read(), [
    { name: 'Prices', scope: workbook, expression: "'O''Brien'!$B$2:$C$5", target: { sheet: "O'Brien", range: 'B2:C5' } },
    { name: 'Prices', scope: { type: 'sheet', sheet: "O'Brien", sheetIndex: 1 }, expression: 'Rows!$d:$f', target: { sheet: 'Rows', range: 'D:F' } },
    { name: 'Header', scope: workbook, expression: 'Rows!$1:$2', target: { sheet: 'Rows', range: '1:2' } },
    { name: 'Pair', scope: workbook, expression: 'Rows!A1,Rows!B2', target: null },
    { name: 'Computed', scope: workbook, expression: 'IF(1<2,1,0)', target: null },
    { name: 'External', scope: workbook, expression: "'[External.xlsx]Rows'!$A$1", target: null },
    { name: 'Bad', scope: workbook, expression: 'Rows!A$$1', target: null },
  ]);
  files['xl/workbook.xml'] = `<workbook>${sheets}${names.replace('localSheetId="1"', 'localSheetId="82"')}</workbook>`;
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['xl/workbook.xml'] = `<workbook>${sheets}${names.replace('name="Header"', 'name="prices"')}</workbook>`;
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['xl/workbook.xml'] = `<workbook>${sheets}</workbook>`;
  delete files['xl/_rels/workbook.xml.rels'];
  assert.deepEqual(read(), []);
});

test('append text below a formula with an empty display result and verify offset writes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-paste-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'fixture.xlsx');
  const workbook = (added = '') => fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Other" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"><v>7</v></c><c r="A3"><f>""</f><v></v></c></row>'
      + added + '<row r="52"><c r="A52" s="1"/></row></sheetData><mergeCells><mergeCell ref="A52:B52"/></mergeCells></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row><c r="A1"><v>9</v></c></row></sheetData></worksheet>',
  });
  const bytes = workbook();
  await writeFile(filePath, bytes);
  const chartTabPath = join(directory, 'chart-tab.xlsx');
  const chartTabBytes = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="chart"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="chart" Type="ooxml/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>',
    'xl/chartsheets/sheet1.xml': '<chartsheet/>',
  });
  await writeFile(chartTabPath, chartTabBytes);
  const afterPath = join(directory, 'after-write.xlsx');
  let afterCells = '<c r="B1" t="inlineStr"><is><t>001</t></is></c><c r="C1" t="inlineStr"><is><t>=literal</t></is></c>'
    + '<c r="B2" t="inlineStr"><is><t>new</t></is></c>';
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_paste_1234/edit#gid=99';
  const values = [['001', '=literal'], ['new', '']];
  let appended = false;
  let menu = 'editor', coordinate = 'A1', selected = 'A1', frameId, serial = 0, writes = 0;
  let loseResult = false, changeTarget = false, justOverwrote = false;
  let typedWrite = false, chartTab = false;
  const identity = { state: 'ready', sessionId: 'native-test', documentReference: url };
  async function perform(operation, args) {
    if (operation === 'navigate') return identity;
    if (operation === 'read-text') {
      frameId = 'grid-' + ++serial;
      const controls = [];
      const control = (label, role, x, extra = {}) => controls.push({ label, role, x, y: 1, ...extra });
      if (menu === 'editor') {
        control('File', 'menuitem', 0);
        control('Rows', 'option', 1, { selected: true });
        control('Sheet address', 'textbox', 2);
      }
      if (menu === 'file') control('Download ►', 'menuitem', 3);
      if (menu === 'download') {
        control('Microsoft Excel (.xlsx)', 'menuitem', 4);
        control('Comma Separated Values (.csv)', 'menuitem', 5);
      }
      return { ...identity, frameId, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets',
        scanLimited: false, nextControlsOffset: null,
        controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        fieldChecks: (args.checks ?? []).map(check => ({ id: check.id,
          state: check.values.includes(coordinate) ? 'matches' : 'different' })) };
    }
    assert.equal(args.frameId, frameId);
    frameId = undefined;
    if (operation === 'click') {
      if (args.x === 0) menu = 'file';
      if (args.x === 3) menu = 'download';
      return identity;
    }
    if (operation === 'key') {
      if (args.key === 'Enter') { selected = coordinate; if (changeTarget) coordinate = 'C4'; }
      return identity;
    }
    if (operation === 'type-text') { coordinate = args.text; return identity; }
    if (operation === 'download-attachment') {
      assert.equal(menu, 'download');
      menu = 'editor';
      assert.equal(args.inlineMimeType, undefined);
      let archive = chartTab ? chartTabBytes : bytes, receiptPath = chartTab ? chartTabPath : filePath;
      if (appended) {
        appended = false;
        archive = workbook('<row r="4"><c r="B4" t="inlineStr"><is><t>001</t></is></c>'
          + '<c r="C4" t="inlineStr"><is><t>=literal</t></is></c></row>'
          + '<row r="5"><c r="B5" t="inlineStr"><is><t>new</t></is></c></row>');
        receiptPath = afterPath;
        await writeFile(receiptPath, archive);
      } else if (justOverwrote) {
        justOverwrote = false;
        archive = fixtureArchive({
          'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/></sheets></workbook>',
          'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
          'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row>${afterCells}</row></sheetData></worksheet>`,
        });
        receiptPath = afterPath;
        await writeFile(receiptPath, archive);
      }
      return { ...identity, kind: 'trelio.browser-file/v1',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filePath: receiptPath,
        sizeBytes: archive.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(archive).digest('hex') };
    }
    assert.equal(operation, 'paste-table');
    writes++;
    if (selected === 'B1:C2') {
      assert.equal([...args.html.matchAll(/<tr>/gu)].length, 2);
      if (typedWrite) {
        for (const cell of [
          `data-sheets-value='{"1":3,"3":18.25}'>18.25</td>`,
          `data-sheets-value='{"1":4,"4":0}'>FALSE</td>`,
          `data-sheets-value='{"1":2,"2":"001"}'>001</td>`,
          `data-sheets-value='{"1":4,"4":1}'>TRUE</td>`,
        ]) assert.ok(args.html.includes(cell));
        assert.equal(args.html.includes('data-sheets-formula'), false);
      } else {
        assert.match(args.html, /data-sheets-value='\{"1":2,"2":"=literal"\}'/u);
      }
      justOverwrote = true;
      return identity;
    }
    assert.equal(selected, 'B4');
    assert.equal([...args.html.matchAll(/<tr>/gu)].length, 2);
    assert.match(args.html, /data-sheets-value='\{"1":2,"2":"001"\}'/u);
    if (loseResult) return { state: 'error', reason: 'operation_failed' };
    appended = true;
    return identity;
  }
  const spec = parseWorkflow('append-sheet-rows', JSON.stringify({ url, sheet: 'Rows', rows: values, column: 'B' }));
  assert.deepEqual(await executeWorkflow('append-sheet-rows', spec, perform), {
    outcome: 'verified', sheet: 'Rows', url, range: 'B4:C5', rowsAdded: 2,
  });
  assert.equal(writes, 1);
  loseResult = true;
  await assert.rejects(executeWorkflow('append-sheet-rows', spec, perform), {
    code: 'EDITORS_ACTION_UNKNOWN', range: 'B4:C5', outcome: 'unknown',
  });
  assert.equal(writes, 2, 'the unknown native result was never replayed');
  const overlap = parseWorkflow('append-sheet-rows', JSON.stringify({
    url, sheet: 'Rows', column: 'B', rows: Array.from({ length: 49 }, () => ['row']),
  }));
  await assert.rejects(executeWorkflow('append-sheet-rows', overlap, perform), {
    code: 'EDITORS_RANGE_MERGED', outcome: 'not_dispatched',
  });
  assert.equal(writes, 2, 'the blank merge at the end of the append would redirect the paste');
  changeTarget = true;
  await assert.rejects(executeWorkflow('append-sheet-rows', spec, perform), {
    code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched',
  });
  assert.equal(writes, 2, 'a mismatched range receives no input');

  changeTarget = false;
  const rectangle = { url, sheet: 'Rows', range: '$b$1:$c$2', rows: [['001', '=literal'], ['new', '']] };
  const writeRange = input => executeWorkflow('write-sheet-range', parseWorkflow('write-sheet-range', JSON.stringify(input)), perform);
  assert.deepEqual(await writeRange(rectangle), { outcome: 'verified', sheet: 'Rows', url, range: 'B1:C2', rowsWritten: 2 });
  assert.equal(writes, 3);
  assert.throws(() => parseWorkflow('write-sheet-range', JSON.stringify({ ...rectangle, rows: [['short']] })), /EDITORS_SPEC_INVALID/u);
  await assert.rejects(writeRange({ ...rectangle, range: 'B52', rows: [['overlap']] }), {
    code: 'EDITORS_RANGE_MERGED', outcome: 'not_dispatched',
  });
  assert.equal(writes, 3, 'a selection cannot expand outside the requested rectangle');
  afterCells += '<c r="C2" t="str"><f>""</f><v></v></c>';
  await assert.rejects(writeRange(rectangle), { code: 'EDITORS_ACTION_UNKNOWN', range: 'B1:C2', outcome: 'unknown' });
  assert.equal(writes, 4, 'identical displayed text cannot pass verification for a retained formula');

  typedWrite = true;
  const typed = { ...rectangle, rows: [[18.25, false], ['001', true]] };
  // The standalone append contract accepts only text.
  assert.throws(() => parseWorkflow('append-sheet-rows', JSON.stringify({ url, sheet: 'Rows', rows: [[18.25]] })),
    { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseWorkflow('write-sheet-range', JSON.stringify({ ...rectangle, range: 'B1', rows: [[{ formula: '=1+2' }]] })),
    { code: 'EDITORS_SPEC_INVALID' });
  const result = { outcome: 'verified', sheet: 'Rows', url, range: 'B1:C2', rowsWritten: 2 };
  afterCells = '<c r="B1"><v>18.25</v></c><c r="C1" t="b"><v>0</v></c>'
    + '<c r="B2" t="inlineStr"><is><t>001</t></is></c><c r="C2" t="b"><v>1</v></c>';
  assert.deepEqual(await writeRange(typed), result);
  assert.equal(writes, 5);

  const storedTyped = afterCells;
  for (const [part, textCell] of [
    ['<c r="B1"><v>18.25</v></c>', '<c r="B1" t="inlineStr"><is><t>18.25</t></is></c>'],
    ['<c r="C1" t="b"><v>0</v></c>', '<c r="C1" t="inlineStr"><is><t>FALSE</t></is></c>'],
  ]) {
    afterCells = storedTyped.replace(part, textCell);
    await assert.rejects(writeRange(typed), { code: 'EDITORS_ACTION_UNKNOWN', range: 'B1:C2', outcome: 'unknown' });
  }
  assert.equal(writes, 7, 'a persisted value of the wrong type never triggers another paste');

  chartTab = true;
  await assert.rejects(writeRange(typed), { code: 'EDITORS_TARGET_UNVERIFIED', stage: 'range_baseline', outcome: 'not_dispatched' });
  assert.equal(writes, 7, 'a chart-only tab cannot receive a rectangle paste');
});

test('exported heading style joins styled runs without including ordinary paragraphs', () => {
  const archive = fixtureArchive({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Ordinary</w:t></w:r></w:p>'
    + '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Stock &amp; </w:t></w:r><w:r><w:t>Prices</w:t></w:r></w:p></w:body></w:document>' });
  assert.deepEqual(selectExportedHeadings(archive), {
    headings: [{ level: 2, text: 'Stock & Prices', paragraph: 2 }], complete: true, representation: 'docx_heading_styles',
  });
  assert.throws(() => selectExportedHeadings(archive.subarray(0, -1)), /EDITORS_OFFICE_EXPORT_INVALID/u);
});

const presentationUrl = 'https://docs.google.com/presentation/d/synthetic_deck_1234/edit';
const parsePresentation = spec => parseWorkflow('read-presentation', JSON.stringify(spec));

test('read Slides through the localized browser export with the deck pinned through read-back', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-slides-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'release.pptx');
  const bytes = fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="7" r:id="summary"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="summary" Type="ooxml/slide" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Первый слайд</a:t></a:r></a:p></p:sld>',
  });
  await writeFile(filePath, bytes);
  let page = 'editor';
  let exportRefusal;
  let serial = 0;
  let lastFrame;
  let differentLocale = false;
  const markerReads = [];
  const calls = [];
  const identity = { state: 'ready', sessionId: 'slides', documentReference: presentationUrl };
  const perform = async (operation, args) => {
    calls.push(operation);
    if (operation === 'navigate') {
      assert.equal(args.url, presentationUrl);
      return identity;
    }
    if (operation === 'read-text') {
      const label = (differentLocale
        ? { editor: 'Archivo', file: 'Descargar', download: 'Präsentation (.pptx)' }
        : { editor: 'Файл', file: 'Скачать ►', download: 'Microsoft PowerPoint (.ppt x )' })[page];
      if (args.controlMatch) {
        assert.deepEqual(args.controlMatch, page === 'editor'
          ? { role: 'menuitem', id: 'docs-file-menu' }
          : { role: 'menuitem', descendantClass: 'docs-icon-editors-ia-download' });
        markerReads.push(page);
      }
      lastFrame = 'slides-' + ++serial;
      return { ...identity, kind: 'trelio.browser-text/v1', title: 'Материалы - Google Презентации', frameId: lastFrame,
        controls: [{ role: 'menuitem', label, x: 1, y: 1 }], text: 'Текст видимой презентации',
        scanLimited: false, nextControlsOffset: null, nextOffset: null };
    }
    assert.equal(args.frameId, lastFrame);
    if (operation === 'click') {
      page = { editor: 'file', file: 'download' }[page];
      return identity;
    }
    assert.equal(operation, 'download-attachment');
    assert.equal(page, 'download');
    page = 'editor';
    if (exportRefusal) return { state: 'error', reason: exportRefusal };
    return { ...identity, kind: 'trelio.browser-file/v1',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', filePath, sizeBytes: bytes.length,
      expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
  };
  assert.deepEqual(await executeWorkflow('read-presentation', parsePresentation({
    url: presentationUrl, offset: 7, limit: 5,
  }), perform), { text: 'слайд', offset: 7, nextOffset: null, representation: 'pptx_slide_text' });
  assert.equal(calls.filter(operation => operation === 'download-attachment').length, 1);
  for (const reason of ['attachment_unsupported', 'attachment_link_required']) {
    exportRefusal = reason;
    assert.deepEqual(await executeWorkflow('read-presentation', parsePresentation({ url: presentationUrl }), perform), {
      text: 'Текст видимой презентации', nextOffset: null, scanLimited: false, representation: 'visible_presentation_page',
    });
  }
  assert.equal(calls.filter(operation => operation === 'download-attachment').length, 3);

  await writeFile(filePath, bytes);
  exportRefusal = undefined;
  differentLocale = true;
  const before = calls.length;
  const marked = await executeWorkflow('read-presentation', parsePresentation({ url: presentationUrl }), perform,
    { controlMatchEnabled: true });
  assert.equal(marked.text, 'Первый слайд');
  assert.equal(marked.representation, 'pptx_slide_text');
  assert.deepEqual(markerReads, ['editor', 'file']);
  assert.equal(calls.slice(before).filter(operation => operation === 'download-attachment').length, 1);
});

test('ordered Slides insertions use one button click per verified anchor and return native slide references', async () => {
  const command = 'insert-presentation-slides';
  const deck = 'https://docs.google.com/presentation/d/synthetic_slide_batch_123/edit';
  const reference = id => `${deck}#slide=id.${id}`;
  const parse = insertions => parseWorkflow(command, JSON.stringify({ url: deck, insertions }));
  assert.equal(parseCommand([command, '--input-stdin']).inputStdin, true);
  assert.throws(() => parseCommand([command, '--spec', '{"ignored":true}']), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal((await runEditors([command, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');
  for (const invalid of [[], [null], [{ insertionIndex: 0 }], [{ insertionIndex: 1.5 }], [{ layout: 'TITLE' }]]) {
    assert.throws(() => parse(invalid), { code: 'EDITORS_SPEC_INVALID' });
  }

  function fixture({ lostReply = false, changeOrder = false, wrongAnchor = false, delayedSelection = false,
    undrawnThumbnail = false } = {}) {
    const stack = ['first', 'second'];
    let active = stack[1], clicks = 0, serial = 0, frameId, pendingSelection, anchorPageReads = 0;
    let blockedFilmstrip = false, reopens = 0;
    const anchorHistory = [];
    const identity = () => ({ state: 'ready', sessionId: 'native-slides', documentReference: reference(active) });
    async function perform(operation, args) {
      if (operation === 'navigate') {
        const slide = new URL(args.url).hash.slice('#slide=id.'.length);
        if (!slide) {
          blockedFilmstrip = false;
          reopens++;
        }
        active = wrongAnchor ? 'second' : slide || stack[0];
        return identity();
      }
      if (operation === 'read-text') {
        // Both pages of the first observation still show the anchor selected.
        // The next filmstrip read observes the new selection on the same IDs.
        if (args.readOrderedItems && pendingSelection && anchorPageReads-- === 0) {
          active = pendingSelection;
          pendingSelection = undefined;
        }
        frameId = 'slide-frame-' + ++serial;
        const view = { ...identity(), frameId, kind: 'trelio.browser-text/v1', title: 'Deck - Google Slides', nextControlsOffset: null,
          scanLimited: false, controls: [{ role: 'button', label: 'Nueva diapositiva (Ctrl+M)', x: 7, y: 8 }] };
        if (!args.readOrderedItems) return view;
        if (blockedFilmstrip) return { ...view, controls: [], nextOffset: null, orderedItems: null };
        const offset = args.offset;
        return { ...view, controls: [], nextOffset: offset + 2 < stack.length ? offset + 2 : null,
          orderedItems: { offset, total: stack.length, selectedId: active, ids: stack.slice(offset, offset + 2),
            orderSha256: createHash('sha256').update(JSON.stringify(stack)).digest('hex') } };
      }
      assert.equal(operation, 'click');
      assert.equal(args.frameId, frameId);
      assert.equal(args.expectedButtonLabel, 'Nueva diapositiva (Ctrl+M)');
      anchorHistory.push(active);
      const newId = 'inserted-' + ++clicks;
      stack.splice(stack.indexOf(active) + 1, 0, newId);
      if (delayedSelection) {
        pendingSelection = newId;
        anchorPageReads = Math.ceil(stack.length / 2);
      } else active = newId;
      blockedFilmstrip = undrawnThumbnail;
      if (changeOrder) stack.reverse();
      if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
      return identity();
    }
    return { stack, anchorHistory, get reopens() { return reopens; },
      run: insertions => executeWorkflow(command, parse(insertions), perform, { orderedItemsEnabled: true }) };
  }

  const batch = fixture({ lostReply: true });
  assert.deepEqual(await batch.run([{}, { insertionIndex: 1 }]), {
    url: deck, outcome: 'verified', verification: 'native_slide_order', batch: { requested: 2, verified: 2, inserted: [
      { slideId: 'inserted-1', insertionIndex: 2, url: reference('inserted-1') },
      { slideId: 'inserted-2', insertionIndex: 1, url: reference('inserted-2') },
    ] },
  });
  assert.deepEqual(batch.anchorHistory, ['second', 'first']);
  assert.deepEqual(batch.stack, ['first', 'inserted-2', 'second', 'inserted-1']);

  const delayed = fixture({ delayedSelection: true });
  const verified = await delayed.run([{}]);
  assert.equal(verified.batch.verified, 1);
  assert.deepEqual(delayed.anchorHistory, ['second']);

  const undrawn = fixture({ undrawnThumbnail: true });
  const recovered = await undrawn.run([{}]);
  assert.deepEqual(recovered.batch.inserted, [{ slideId: 'inserted-1', insertionIndex: 2, url: reference('inserted-1') }]);
  assert.deepEqual(undrawn.anchorHistory, ['second']);
  assert.equal(undrawn.reopens, 1);

  const invalidPlan = fixture();
  await assert.rejects(invalidPlan.run([{}, { insertionIndex: 4 }]), {
    code: 'EDITORS_RANGE_INVALID', outcome: 'not_dispatched', stage: 'slide_insert_plan',
  });
  assert.deepEqual(invalidPlan.anchorHistory, []);

  const incorrect = fixture({ wrongAnchor: true });
  await assert.rejects(incorrect.run([{ insertionIndex: 1 }]), {
    code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched', stage: 'slide_insert_anchor',
  });
  assert.deepEqual(incorrect.anchorHistory, []);
  const interrupted = fixture({ wrongAnchor: true });
  await assert.rejects(interrupted.run([{}, { insertionIndex: 1 }]), {
    code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'partial', stage: 'slide_insert_anchor',
    batch: { requested: 2, verified: 1, stoppedAt: 2, stepOutcome: 'not_dispatched', inserted: [
      { slideId: 'inserted-1', insertionIndex: 2, url: reference('inserted-1') },
    ] },
  });
  assert.deepEqual(interrupted.anchorHistory, ['second']);

  const changed = fixture({ changeOrder: true });
  await assert.rejects(changed.run([{}, {}]), {
    code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown', stage: 'slide_insert_readback',
    batch: { requested: 2, verified: 0, inserted: [], stoppedAt: 1, stepOutcome: 'unknown' },
  });
  assert.deepEqual(changed.anchorHistory, ['second']);
});

test('protected connector createSlide verifies blank layout and native identity without repeating edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'blank-slide-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const command = 'insert-presentation-slides';
  const id = 'synthetic_slide_batch_123';
  const deck = `https://docs.google.com/presentation/d/${id}/edit`;
  const reference = slide => `${deck}#slide=id.${slide}`;
  const makeSlide = (spec = {}) => ({ createSlide: spec });
  const input = { presentation_id: id, requests: [makeSlide(), makeSlide({ insertionIndex: 2,
    slideLayoutReference: { predefinedLayout: 'BLANK' } })] };
  const fakeHost = join(directory, 'protected-host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'LABELLED_BUTTON', 'ORDERED_ITEMS'];
  await writeFile(fakeHost, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let runVisualSession;
      export function useBrowser(perform) { runVisualSession = perform; }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const hostUrl = pathToFileURL(fakeHost).href;
  const host = await import(hostUrl);
  const run = spec => runEditors([command, '--input-stdin'], { TRELIO_SKILL_ID: 'google-editors-web',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl,
  }, Readable.from([JSON.stringify(spec)]));
  host.useBrowser(() => assert.fail('unsupported requests must fail before Chromium'));
  const parse = spec => parseWorkflow(command, JSON.stringify(spec));
  const sharedLink = `${deck}?resourcekey=0-shared#slide=id.second`;
  assert.equal(parse({ ...input, presentation_url: sharedLink }).navigationUrl, sharedLink);
  assert.deepEqual(parse({ presentation_url: id, requests: input.requests }), parse(input));
  assert.equal((await run({ ...input, presentation_url: deck.replace(id, 'synthetic_other_deck_1') })).code, 'EDITORS_TARGET_INVALID');
  for (const spec of [makeSlide({ objectId: 'provided_id' }),
    makeSlide({ slideLayoutReference: { predefinedLayout: 'TITLE' } }),
    makeSlide({ slideLayoutReference: { layoutId: 'native_layout' } }),
    makeSlide({ placeholderIdMappings: [{ objectId: 'provided_placeholder' }] })]) {
    assert.equal((await run({ ...input, requests: [input.requests[0], spec] })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal((await run({ ...input, write_control: { requiredRevisionId: 'now' } })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal((await run({ ...input, requests: [makeSlide(), { deleteObject: { objectId: 'existing' } }] })).code, 'EDITORS_SPEC_INVALID');

  function fixture({ nonblank = false, secondBlank = false, newShape = false, lostReply = false, reordered = false } = {}) {
    const stack = [{ id: 'first', layout: nonblank ? 2 : 1, shape: true }, { id: 'second', layout: 1, shape: true }];
    const writes = [], counters = { downloads: 0, browserCalls: 0 };
    let target = stack[1], page = 'editor', serial = 0, frameId;
    const identity = () => ({ state: 'ready', sessionId: 'blank-slide-browser', documentReference: reference(target.id) });
    const relation = (kind, position, path) => `<Relationship Id="r${position}" Type="ooxml/${kind}" Target="${path}"/>`;
    const relationships = (...parts) => '<Relationships>' + parts.join('') + '</Relationships>';
    const tree = shape => '<p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>' + (shape ? '<p:sp/>' : '') + '</p:spTree></p:cSld>';
    function pptx() {
      const files = {
        'ppt/presentation.xml': '<p:presentation><p:sldIdLst>' + stack.map((_, n) => `<p:sldId r:id="r${n + 1}"/>`).join('')
          + '</p:sldIdLst></p:presentation>',
        'ppt/_rels/presentation.xml.rels': relationships(...stack.map((_, n) => relation('slide', n + 1, `slides/slide${n + 1}.xml`))),
        'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster><p:sldLayoutIdLst><p:sldLayoutId r:id="r1"/>'
          + '<p:sldLayoutId r:id="r2"/></p:sldLayoutIdLst></p:sldMaster>',
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': relationships(relation('slideLayout', 1, '../slideLayouts/slideLayout1.xml'),
          relation('slideLayout', 2, '../slideLayouts/slideLayout2.xml')),
      };
      for (const layout of [1, 2]) {
        files[`ppt/slideLayouts/slideLayout${layout}.xml`] = `<p:sldLayout type="${layout === 1 || secondBlank ? 'blank' : 'title'}">`
          + tree(false) + '</p:sldLayout>';
        files[`ppt/slideLayouts/_rels/slideLayout${layout}.xml.rels`] = relationships(relation('slideMaster', 1, '../slideMasters/slideMaster1.xml'));
      }
      for (const [n, slide] of stack.entries()) {
        files[`ppt/slides/slide${n + 1}.xml`] = '<p:sld>' + tree(slide.shape) + '</p:sld>';
        files[`ppt/slides/_rels/slide${n + 1}.xml.rels`] = relationships(relation('slideLayout', 1, `../slideLayouts/slideLayout${slide.layout}.xml`));
      }
      return fixtureArchive(files);
    }
    async function perform({ operation, args, referenceRoutes }) {
      counters.browserCalls++;
      if (operation === 'navigate') {
        const slide = new URL(args.url).hash.slice('#slide=id.'.length);
        target = slide ? stack.find(entry => entry.id === slide) : stack[1];
        return identity();
      }
      if (operation === 'read-text') {
        assert.ok(!args.readGoogleSlideMap, 'New connector flow uses generic signed order when available');
        frameId = 'layout-frame-' + ++serial;
        if (args.readOrderedItems) {
          assert.ok(referenceRoutes.some(route => route.selector?.name === 'slide' && route.orderedItems));
          const ids = stack.map(slide => slide.id);
          return { ...identity(), frameId, nextOffset: null, orderedItems: { ids, offset: args.offset, total: ids.length,
            selectedId: target.id, orderSha256: createHash('sha256').update(JSON.stringify(ids)).digest('hex') } };
        }
        const controls = {
          editor: [{ role: 'menuitem', label: 'Файл', x: 1, y: 1 }, { role: 'button', label: 'Nueva diapositiva (Ctrl+M)', x: 7, y: 8 }],
          file: [{ role: 'menuitem', label: 'Скачать ►', x: 1, y: 1 }],
          download: [{ role: 'menuitem', label: 'Microsoft PowerPoint (.ppt x )', x: 1, y: 1 }],
        }[page];
        return { ...identity(), kind: 'trelio.browser-text/v1', title: 'Deck - Google Slides', frameId, controls,
          scanLimited: false, nextControlsOffset: null, nextOffset: null };
      }
      assert.equal(args.frameId, frameId);
      if (operation === 'click') {
        if (args.expectedButtonLabel) {
          assert.equal(args.expectedButtonLabel, 'Nueva diapositiva (Ctrl+M)');
          assert.equal(page, 'editor');
          writes.push(target.id);
          const created = { id: 'new-' + writes.length, layout: target.layout, shape: newShape };
          stack.splice(stack.indexOf(target) + 1, 0, created);
          if (reordered) stack.reverse();
          target = created;
          if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
        } else page = { editor: 'file', file: 'download' }[page];
        return identity();
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(page, 'download');
      page = 'editor';
      const filePath = join(directory, 'blank-' + ++counters.downloads + '.pptx');
      const bytes = pptx();
      await writeFile(filePath, bytes);
      return { ...identity(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex'),
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
    host.useBrowser(perform);
    return { writes, counters };
  }
  const ok = fixture({ lostReply: true });
  const result = await run(input);
  assert.equal(result.state, 'ready');
  assert.equal(result.verification, 'native_slide_order_and_pptx_blank_layout');
  assert.deepEqual(result.batch, { requested: 2, verified: 2, inserted: [
    { slideId: 'new-1', insertionIndex: 2, url: reference('new-1') },
    { slideId: 'new-2', insertionIndex: 2, url: reference('new-2') },
  ] });
  assert.deepEqual(ok.writes, ['second', 'second']);
  assert.equal(ok.counters.downloads, 3);

  const nonblank = fixture({ nonblank: true });
  const denied = await run({ ...input, requests: [makeSlide(), makeSlide({ insertionIndex: 1 })] });
  assert.equal(denied.code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(denied.batch, { requested: 2, verified: 0, inserted: [], stoppedAt: 2, stepOutcome: 'not_dispatched' });
  assert.deepEqual(nonblank.writes, []);
  const ambiguous = fixture({ secondBlank: true });
  assert.equal((await run(input)).code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(ambiguous.writes, []);
  const wrongResult = fixture({ newShape: true });
  const unknown = await run(input);
  assert.equal(unknown.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(unknown.reference, reference('new-1'));
  assert.equal(unknown.batch.verified, 0);
  assert.deepEqual(wrongResult.writes, ['second']);
  const reordered = fixture({ reordered: true });
  assert.equal((await run(input)).code, 'EDITORS_ACTION_UNKNOWN');
  assert.deepEqual(reordered.writes, ['second']);
});

test('packaged Slides batches preflight mixed steps, verify the prefix and reconcile native slides', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'skip-native-slide-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const command = 'batch-update-presentation';
  const presentationId = 'synthetic_deck_1234';
  const link = id => `${presentationUrl}#slide=id.${id}`;
  const step = (objectId, isSkipped) => ({ updateSlideProperties: { objectId, fields: 'isSkipped',
    ...(isSkipped !== undefined && { slideProperties: { isSkipped } }) } });
  const remove = objectId => ({ deleteObject: { objectId } });
  const duplicate = (objectId, objectIds) => ({ duplicateObject: { objectId, objectIds } });
  const replaceText = (text, replacement, matchCase = true) => ({
    replaceAllText: { containsText: { text, matchCase }, replaceText: replacement },
  });
  const reposition = (objectId, insertionIndex) => ({ updateSlidesPosition: { slideObjectIds: [objectId], insertionIndex } });
  const repositionGroup = (slideObjectIds, insertionIndex) => ({ updateSlidesPosition: { slideObjectIds, insertionIndex } });
  const input = { presentation_id: presentationId, presentation_url: link('second'),
    requests: [step('second', true), step('second', true), step('first')] };
  const fakeHost = join(directory, 'protected-host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ORDERED_ITEMS', 'CONTROL_MATCH', 'LABELLED_BUTTON',
    'ORDERED_SELECTION_MARKER'];
  await writeFile(fakeHost, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
      export let runVisualSession;
      export function useBrowser(perform) { runVisualSession = perform; }
      export async function readSkillInput(stdin) {
        let body = '';
        for await (const chunk of stdin) body += chunk;
        return JSON.parse(body);
      }
    `);
  const url = pathToFileURL(fakeHost).href;
  const host = await import(url);
  const environment = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: url,
    TRELIO_BROWSER_SESSION_MODULE_URL: url };
  const signedRoot = join(directory, 'package');
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  for (const file of artifact.files) {
    const path = join(signedRoot, file.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(file.contentBase64, 'base64'));
  }
  const { runEditors: runSigned } = await import(pathToFileURL(join(signedRoot, 'trelio-google-editors.mjs')).href);
  const inputPolicy = JSON.parse(await readFile(join(signedRoot, 'trelio-skill-input.json'), 'utf8'));
  assert.ok(inputPolicy.commands.some(entry => entry.prefix[0] === command && entry.kind === 'json'));
  const run = (spec = input, env = environment, operation = command) =>
    runSigned([operation, '--input-stdin'], env, Readable.from([JSON.stringify(spec)]));
  host.useBrowser(() => assert.fail('invalid private input must fail before Chromium'));
  assert.equal((await run(input, { ...environment, TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(input)]), { code: 'EDITORS_COMMAND_INVALID' });
  assert.equal((await run({ ...input, write_control: { requiredRevisionId: 'native-revision' } })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal((await run({ ...input, presentation_id: 'other_synthetic_deck_1' })).code, 'EDITORS_TARGET_INVALID');
  assert.equal((await run({ ...input, requests: [step('first', true), { deleteObject: { objectId: 'second', permanent: true } }] })).code,
    'EDITORS_SPEC_INVALID');
  assert.equal((await run({ ...input, requests: [remove('second')] }, environment, 'insert-presentation-slides')).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ ...input, requests: [step('first', false), duplicate('second', { second: 'client-id' })] })).code,
    'EDITORS_UI_UNSUPPORTED');
  assert.equal((await run({ ...input, requests: [duplicate('second', [])] })).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ ...input, requests: [reposition('second', -1)] })).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ ...input, requests: [repositionGroup(['first', 'first'], 0)] })).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ ...input, requests: [{ updateSlideProperties: { ...step('first').updateSlideProperties, fields: '*' } }] })).code,
    'EDITORS_UI_UNSUPPORTED');
  assert.equal((await run({ ...input, requests: [replaceText('First', 'New'), step('first', false)] })).code,
    'EDITORS_UI_UNSUPPORTED');
  const scoped = replaceText('First', 'New');
  scoped.replaceAllText.pageObjectIds = ['first'];
  assert.equal((await run({ ...input, requests: [scoped] })).code, 'EDITORS_UI_UNSUPPORTED');

  function fixture({ locale = 'ru', lostReply = false, delayedPublication = false, neighborAt, badOrder = false,
    ambiguousItem = false, wrongMenuTarget = false, invalidExport = false, nonblankFirst = false, wrongNewLayout = false,
    singleSlide = false, unavailableMove = false, unavailableAfterCreate = false, changedPreviousOrder = false,
    thirdSlide = false, deleteConflict, copyConflict, keepCopySourceSelected = false, delayedCopyReference = false, changedSelectionAfterOpening = false,
    fiveSlides = false, nestedMoveMenu = false, moveConflict, moveConflictAt = 1, unavailableAfterMoves,
    wrongMoveShortcut = false, focusRequired = false, delayedMoveReference = false, requiresFreshDeck = false,
    unavailableMoveExport = false, generatedObjectNames = false, replaceMode, googleLayout } = {}) {
    const stack = ['first', 'second', 'third', 'fourth', 'fifth'].slice(0, singleSlide ? 1 : fiveSlides ? 5 : thirdSlide ? 3 : 2);
    const states = new Map([['first', true], ['second', false], ['third', true]]);
    const backgrounds = new Map([['first', '102030'], ['second', '405060'], ['third', '708090']]);
    const layouts = new Map(stack.map(id => [id, googleLayout || id === 'first' && nonblankFirst ? 2 : 1]));
    const texts = new Map([['first', 'First'], ['second', 'Second 📊'], ['third', 'Third']]);
    const notes = new Map([['second', 'Speaker notes']]);
    const tableTexts = new Map([['second', 'Table cell']]);
    const tableNames = new Map([['second', moveConflict === 'lookalike-name' ? 'Google Shape;999;p13' : 'Table']]);
    const toggles = [], insertions = [], moves = [], moveCommands = [], submenus = [], exportedOrders = [];
    const deletions = [], copies = [], dismissed = [], focuses = [], freshReadbacks = [], exportRefusals = [];
    const counts = { downloads: 0, menus: 0 };
    const replacements = [];
    const fields = { find: '', replacement: '' };
    let activeField, matchCase = true;
    let selected = 'first', page = 'editor', serial = 0, frameId, seenLabel, marked, oldStates, referencePending;
    let filmstripFocused = false, awaitingReopen = false, refusePendingExport = false;
    const english = locale === 'en';
    const edit = english ? 'Edit' : 'Правка';
    const findReplace = (english ? 'Find and replace' : 'Найти и заменить') + (replaceMode === 'slides-menu' ? ' ⌘+Shift+H' : '');
    const formControls = [
      { name: 'find', role: 'textbox', label: english ? 'Find' : 'Найти' },
      { name: 'replacement', role: 'textbox', label: english ? 'Replace with' : 'Заменить на' },
      { name: 'case', role: 'checkbox', label: english ? 'Match case' : 'Учитывать регистр' },
      { name: 'submit', role: 'button', label: english ? 'Replace all' : 'Заменить все' },
      { name: 'done', role: 'button', label: english ? 'Done' : 'Закрыть' },
    ].map((item, index) => ({ ...item, x: index + 10, y: 20 }));
    const replaceValue = value => {
      const source = matchCase ? value : value.toLowerCase();
      const query = matchCase ? fields.find : fields.find.toLowerCase();
      let output = '', from = 0, count = 0;
      for (let at = query ? source.indexOf(query) : -1; at !== -1; at = source.indexOf(query, from)) {
        output += value.slice(from, at) + fields.replacement;
        from = at + query.length;
        count++;
      }
      return { result: output + value.slice(from), count };
    };
    const slideMenu = english ? 'Slide' : 'Слайд';
    const newSlide = english ? 'New slide (Ctrl+M)' : 'Новый слайд (Ctrl+M)';
    const movements = [
      ['first', 'Move slide to beginning', 'Переместить слайд в начало', '↑', true],
      ['last', 'Move slide to end', 'Переместить слайд в конец', '↓', true],
      ['up', 'Move slide up', 'Переместить слайд вверх', '↑', false],
      ['down', 'Move slide down', 'Переместить слайд вниз', '↓', false],
    ].map(([kind, en, ru, arrow, edge]) => {
      const caption = english ? en : ru;
      const shortcut = english ? (edge ? '⇧⌘' : '⌘') : (edge ? 'Ctrl+Shift+' : 'Ctrl+');
      return { kind, caption, label: caption + ' ' + shortcut + (wrongMoveShortcut ? 'Q' : arrow) };
    });
    const moveSubmenu = english ? 'Move slide ►' : 'Переместить слайд ►';
    const deleteLabel = english ? 'Delete slide' : 'Удалить слайд';
    const duplicateLabel = english ? 'Duplicate slide' : 'Дублировать слайд';
    const identity = () => ({ state: 'ready', sessionId: 'slide-visibility-session', documentReference: link(selected) });
    async function perform({ operation, args, referenceRoutes }) {
      if (operation === 'navigate') {
        const address = new URL(args.url);
        if (awaitingReopen && !address.hash) {
          assert.equal(args.url, presentationUrl);
          freshReadbacks.push(selected);
          awaitingReopen = false;
        }
        selected = address.hash ? address.hash.slice('#slide=id.'.length) : selected;
        assert.ok(stack.includes(selected));
        page = 'editor';
        filmstripFocused = false;
        return identity();
      }
      if (operation === 'read-text') {
        frameId = 'visibility-' + ++serial;
        assert.equal(args.readGoogleSlideMap, undefined);
        if (args.readOrderedItems) {
          assert.ok(referenceRoutes.some(route => route.selector?.name === 'slide'
            && route.orderedItems?.selectionMarkerPath?.[0].className === 'punch-filmstrip-thumbnail-drag-overlay'));
          const { offset } = args;
          const documentReference = referencePending || awaitingReopen
            ? link(stack.find(id => id !== selected)) : link(selected);
          referencePending = false;
          return { ...identity(), documentReference, frameId, nextOffset: offset + 1 < stack.length ? offset + 1 : null,
            orderedItems: { ids: [stack[offset]], offset, total: stack.length, selectedId: selected,
              orderSha256: createHash('sha256').update(JSON.stringify(stack)).digest('hex') } };
        }
        if (args.controlMatch?.role === 'rendered-item') {
          assert.deepEqual(args.controlMatch, { role: 'rendered-item', className: 'punch-filmstrip-thumbnail',
            descendantClass: 'punch-filmstrip-thumbnail-drag-overlay' });
          marked = true;
          seenLabel = 'selected-thumbnail';
          return { ...identity(), frameId, scanLimited: false, nextControlsOffset: null,
            controls: focusRequired ? [{ role: 'rendered-item', label: '', x: 10, y: 20 }] : [] };
        }
        if (page === 'replace') {
          const count = [...texts.values(), ...tableTexts.values()].reduce((sum, value) => sum + replaceValue(value).count, 0)
            + Number(replaceMode === 'wrong-count');
          const current = replaceMode === 'slides-menu' ? 0 : 1;
          return { ...identity(), kind: 'trelio.browser-text/v1', frameId, text: count ? `${current} ${english ? 'of' : 'из'} ${count}` : '',
            controls: formControls.map(({ name, ...item }) => name === 'case' ? { ...item, checked: matchCase } : item),
            fieldChecks: args.checks?.map(({ id, values }) => ({ id, state: fields[id === 'search' ? 'find' : id] === values[0] ? 'matches' : 'mismatch' })),
            scanLimited: false, nextOffset: null, nextControlsOffset: null };
        }
        const move = movements.find(({ caption, label }) => args.controlQuery === caption || args.controlMatch?.labels?.includes(label));
        marked = Boolean(args.controlMatch);
        seenLabel = {
          editor: args.controlMatch?.id === 'docs-file-menu' ? english ? 'File' : 'Файл' : args.controlQuery === 'Ctrl+M' ? newSlide
            : replaceMode && (args.controlMatch?.id === 'docs-edit-menu' || !args.controlMatch) ? edit : slideMenu,
          edit: findReplace,
          layoutPicker: 'Blank',
          slide: move ? move.label : nestedMoveMenu && (!focusRequired || filmstripFocused)
            && !args.controlMatch ? moveSubmenu
            : args.controlMatch?.labels?.includes(deleteLabel) ? deleteLabel
            : args.controlMatch?.labels?.includes(duplicateLabel) ? duplicateLabel
            : states.get(selected) ? english ? 'Unskip slide' : 'Отменить пропуск слайда'
            : english ? 'Skip slide' : 'Пропускать слайд',
          file: english ? 'Download ►' : 'Скачать ►',
          download: 'Microsoft PowerPoint (.ppt x )',
          'move-submenu': move?.label,
        }[page];
        const available = seenLabel && (!move || !unavailableMove && !(unavailableAfterCreate && insertions.length)
          && (unavailableAfterMoves === undefined || moves.length < unavailableAfterMoves)
          && (!nestedMoveMenu || page === 'move-submenu'));
        const found = available && (!args.controlMatch?.labels || args.controlMatch.labels.includes(seenLabel));
        const hit = { role: seenLabel === newSlide ? 'button' : 'menuitem', label: seenLabel, x: 10, y: 20 };
        const controls = !found ? [] : page === 'slide' && ambiguousItem ? [hit, { ...hit, y: 30 }] : [hit];
        if (page === 'editor' && googleLayout && !args.controlMatch) {
          controls.push({ role: 'button', label: 'Выбрать макет нового слайда', x: 30, y: 20 });
        }
        if (page === 'layoutPicker' && googleLayout === 'duplicate') controls.push({ ...hit, y: 30 });
        return { ...identity(), kind: 'trelio.browser-text/v1', title: 'Deck - Google Slides', frameId, controls,
          ...(page === 'slide' && wrongMenuTarget ? { documentReference: link('first') } : {}),
          scanLimited: false, nextControlsOffset: null };
      }
      assert.equal(args.frameId, frameId);
      if (page === 'replace') {
        if (operation === 'key') {
          assert.ok(['Meta+A', 'Control+A', 'Backspace'].includes(args.key));
          if (args.key === 'Backspace') fields[activeField] = '';
        } else if (operation === 'type-text') fields[activeField] = args.text;
        else {
          assert.equal(operation, 'click');
          const control = formControls.find(item => item.x === args.x && item.y === args.y);
          assert.ok(control);
          if (control.name === 'case') matchCase = !matchCase;
          else if (control.name === 'done') page = 'editor';
          else if (control.name === 'submit') {
            replacements.push({ ...fields });
            for (const map of [texts, tableTexts]) {
              for (const [id, value] of map) map.set(id, replaceValue(value).result);
            }
            if (replaceMode === 'notes-change') notes.set('second', 'Concurrent change');
            if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
          } else activeField = control.name;
        }
        return identity();
      }
      if (operation === 'key') {
        assert.equal(args.key, 'Escape');
        assert.ok(page === 'slide' || page === 'move-submenu' || page === 'layoutPicker');
        dismissed.push(selected);
        page = 'editor';
        return identity();
      }
      if (operation === 'click') {
        if (page === 'editor' && googleLayout && args.x === 30) {
          page = 'layoutPicker';
          if (changedSelectionAfterOpening) selected = stack.find(id => id !== selected);
          return identity();
        }
        if (args.expectedButtonLabel || page === 'layoutPicker') {
          if (page === 'layoutPicker') {
            assert.equal(seenLabel, 'Blank');
            assert.equal(marked, true);
            assert.equal(args.expectedButtonLabel, undefined);
          } else {
            assert.equal(seenLabel, newSlide);
            assert.equal(args.expectedButtonLabel, newSlide);
          }
          const id = 'new-' + (insertions.length + 1);
          insertions.push({ anchor: selected, id });
          stack.splice(stack.indexOf(selected) + 1, 0, id);
          layouts.set(id, wrongNewLayout ? 2 : page === 'layoutPicker' ? 1 : layouts.get(selected));
          page = 'editor';
          states.set(id, false);
          selected = id;
          return lostReply ? { ...identity(), state: 'error', reason: 'response_lost' } : identity();
        }
        assert.deepEqual(Object.keys(args).sort(), ['frameId', 'x', 'y']);
        if (page === 'editor' && seenLabel === 'selected-thumbnail') {
          assert.equal(marked, true);
          focuses.push(selected);
          filmstripFocused = true;
          return identity();
        }
        if (page === 'slide' || page === 'move-submenu') assert.equal(marked, seenLabel !== moveSubmenu);
        const movement = movements.find(({ label }) => label === seenLabel);
        if ((page === 'slide' || page === 'move-submenu') && movement) {
          moves.push(selected);
          moveCommands.push(movement.kind);
          const conflict = moves.length === moveConflictAt ? moveConflict : undefined;
          if (conflict !== 'unchanged') {
            const from = stack.indexOf(selected);
            const to = { first: 0, last: stack.length - 1, up: from - 1, down: from + 1 }[movement.kind];
            stack.splice(from, 1);
            if (changedPreviousOrder) stack.reverse();
            stack.splice(to, 0, selected);
            referencePending = delayedMoveReference;
            awaitingReopen = requiresFreshDeck;
            refusePendingExport = unavailableMoveExport;
            if (conflict === 'text') texts.set(stack.find(id => id !== selected), 'Different');
            if (conflict === 'name') tableNames.set('second', 'Changed custom name');
            if (conflict === 'lookalike-name') tableNames.set('second', 'Google Shape;999;p14');
          }
          page = 'editor';
          filmstripFocused = false;
          if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
        } else if (page === 'slide' && seenLabel === moveSubmenu) {
          submenus.push(selected);
          page = 'move-submenu';
        } else if (page === 'slide' && seenLabel === deleteLabel) {
          deletions.push(selected);
          if (deleteConflict !== 'unchanged') {
            stack.splice(stack.indexOf(selected), 1);
            if (deleteConflict === 'order') stack.reverse();
            selected = stack[0];
            if (deleteConflict === 'flag') states.set(selected, !states.get(selected));
            if (deleteConflict === 'background') backgrounds.set(selected, '000000');
          }
          page = 'editor';
          if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
        } else if (page === 'slide' && seenLabel === duplicateLabel) {
          const source = selected, id = 'copy-' + (copies.length + 1);
          copies.push(source);
          if (copyConflict !== 'unchanged') {
            stack.splice(stack.indexOf(source) + 1, 0, id);
            for (const data of [states, backgrounds, layouts, texts, notes, tableTexts, tableNames]) data.set(id, data.get(source));
            if (copyConflict === 'order') stack.reverse();
            if (copyConflict === 'clone-text') texts.set(id, 'Different');
            if (copyConflict === 'clone-notes') notes.delete(id);
            if (copyConflict === 'clone-table') tableTexts.set(id, 'Different');
            if (copyConflict === 'clone-table-name') tableNames.set(id, 'New export table name');
            if (copyConflict === 'original-table-name') tableNames.set(source, 'Changed source table name');
            if (copyConflict === 'original-text') texts.set(source, 'Different');
            selected = keepCopySourceSelected ? source : id;
            referencePending = delayedCopyReference;
          }
          page = 'editor';
          if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
        } else if (page === 'slide') {
          toggles.push(selected);
          if (delayedPublication && toggles.length === 1) oldStates = new Map(states);
          states.set(selected, !states.get(selected));
          const other = stack.find(id => id !== selected);
          if (neighborAt === toggles.length) states.set(other, !states.get(other));
          if (badOrder) stack.reverse();
          page = 'editor';
          if (lostReply) return { ...identity(), state: 'error', reason: 'response_lost' };
        } else if (page === 'editor' && seenLabel === edit) {
          // A marked click on the Slides toolbar can acknowledge the click
          // without opening the submenu. Require a visible Edit menu here.
          if (!marked || replaceMode !== 'slides-menu') page = 'edit';
        } else if (page === 'edit' && seenLabel === findReplace) page = 'replace';
        else if (page === 'editor' && seenLabel === slideMenu) {
          counts.menus++;
          // The live editor acknowledged the marked top-level click without
          // exposing any submenu items. Mutating items still require a mark.
          if (marked) return identity();
          page = 'slide';
          if (changedSelectionAfterOpening) selected = stack.find(id => id !== selected);
        } else page = { editor: 'file', file: 'download' }[page];
        return identity();
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(page, 'download');
      page = 'editor';
      if (refusePendingExport) {
        refusePendingExport = false;
        exportRefusals.push(selected);
        return { ...identity(), state: 'error', reason: 'attachment_unsupported' };
      }
      exportedOrders.push([...stack]);
      const pptxStates = oldStates ?? states;
      oldStates = undefined;
      const rel = (id, type, target) => `<Relationship Id="${id}" Type="ooxml/${type}" Target="${target}"/>`;
      const wrap = entries => '<Relationships>' + entries.join('') + '</Relationships>';
      const tree = '<p:cSld><p:spTree/></p:cSld>';
      const shape = (text, id, type = 'title', name = 'Text') => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/>`
        + `<p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr>`
        + `<p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
      const table = (text, id, name) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${name}"/></p:nvGraphicFramePr>`
        + '<a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="250"/></a:tblGrid><a:tr h="80"><a:tc>'
        + `<a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
      const files = {
        'ppt/presentation.xml': '<p:presentation><p:sldIdLst>'
          + stack.map((id, i) => `<p:sldId r:id="r${i + 1}"/>`).join('') + '</p:sldIdLst></p:presentation>',
        'ppt/_rels/presentation.xml.rels': wrap(stack.map((id, i) => rel('r' + (i + 1), 'slide', `slides/slide${stack.length - i}.xml`))),
        'ppt/slideMasters/slideMaster1.xml': '<p:sldMaster><p:sldLayoutIdLst><p:sldLayoutId r:id="r1"/>'
          + '<p:sldLayoutId r:id="r2"/></p:sldLayoutIdLst></p:sldMaster>',
        'ppt/slideMasters/_rels/slideMaster1.xml.rels': wrap([1, 2].map(n => rel(`r${n}`, 'slideLayout', `../slideLayouts/slideLayout${n}.xml`))),
      };
      for (const [i, id] of stack.entries()) {
        const part = `slide${stack.length - i}.xml`;
        const color = backgrounds.get(id);
        const background = color ? '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="' + color + '"/>'
          + '</a:solidFill></p:bgPr></p:bg>' : '';
        const content = texts.get(id);
        const tableText = tableTexts.get(id);
        const notesText = notes.get(id);
        const relationships = [rel('layout', 'slideLayout', `../slideLayouts/slideLayout${layouts.get(id)}.xml`)];
        if (notesText) {
          const note = `notesSlide${i + 1}.xml`;
          relationships.push(rel('notes', 'notesSlide', '../notesSlides/' + note));
          files['ppt/notesSlides/' + note] = '<p:notes><p:cSld><p:spTree>'
            + shape(notesText, 2, 'body') + '</p:spTree></p:cSld></p:notes>';
        }
        // The native export renumbers both names when a page moves. The
        // generated-looking name with a different object ID is custom data.
        const generatedName = exportId => `Google Shape;${exportId};p${i + 13}`;
        const shapeName = generatedObjectNames ? generatedName(i + 2) : undefined;
        const tableName = generatedObjectNames ? generatedName(i + 10) : tableNames.get(id);
        files[`ppt/slides/${part}`] = `<p:sld show="${invalidExport && i === 0 ? 'unknown' : Number(!pptxStates.get(id))}">`
          + '<p:cSld>' + background + '<p:spTree>' + (content ? shape(content, i + 2, 'title', shapeName) : '')
          + (tableText ? table(tableText, i + 10, tableName) : '')
          + (googleLayout === 'slide-footer' && id.startsWith('new-') ? shape('', 9, 'ftr') : '') + '</p:spTree></p:cSld></p:sld>';
        files[`ppt/slides/_rels/${part}.rels`] = wrap(relationships);
      }
      for (const n of [1, 2]) {
        const slots = ['dt', 'ftr', 'sldNum'];
        if (n === 2 || googleLayout === 'body') slots.unshift('title', 'body');
        const template = googleLayout ? `<p:cSld name="${n === 1 ? 'BLANK' : 'OBJECT'}"><p:spTree>`
          + slots.map((type, i) => shape('', i + 2, type)).join('') + '</p:spTree></p:cSld>' : tree;
        files[`ppt/slideLayouts/slideLayout${n}.xml`] = `<p:sldLayout type="${n === 1 ? 'blank' : googleLayout ? 'obj' : 'title'}">`
          + template + '</p:sldLayout>';
        files[`ppt/slideLayouts/_rels/slideLayout${n}.xml.rels`] = wrap([rel('master', 'slideMaster', '../slideMasters/slideMaster1.xml')]);
      }
      const bytes = fixtureArchive(files);
      const filePath = join(directory, 'skip-' + ++counts.downloads + '.pptx');
      await writeFile(filePath, bytes);
      return { ...identity(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex'),
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
    host.useBrowser(perform);
    return { stack, toggles, insertions, moves, moveCommands, submenus, exportedOrders, deletions, copies, dismissed,
      focuses, freshReadbacks, exportRefusals, counts, states, replacements, texts, notes, tableTexts };
  }
  const replacementRequests = [replaceText('first', 'Phase $1', false), replaceText('Phase $1', 'Done'), replaceText('Table', 'Grid')];
  const replaceBrowser = fixture({ locale: 'en', replaceMode: 'ordinary', lostReply: true });
  const replaced = await run({ ...input, requests: replacementRequests });
  assert.equal(replaced.outcome, 'verified');
  assert.deepEqual(replaced.replies, replacementRequests.map(() => ({ replaceAllText: { occurrencesChanged: 1 } })));
  assert.deepEqual(replaceBrowser.stack, ['first', 'second']);
  assert.equal(replaceBrowser.texts.get('first'), 'Done');
  assert.equal(replaceBrowser.texts.get('second'), 'Second 📊');
  assert.equal(replaceBrowser.tableTexts.get('second'), 'Grid cell');
  assert.equal(replaceBrowser.notes.get('second'), 'Speaker notes');
  assert.equal(replaceBrowser.replacements.length, 3);
  const macDialog = fixture({ replaceMode: 'slides-menu', lostReply: true });
  const oneStep = await run({ ...input, requests: [replaceText('first', 'First pass', false)] });
  assert.equal(oneStep.outcome, 'verified');
  assert.deepEqual(oneStep.replies, [{ replaceAllText: { occurrencesChanged: 1 } }]);
  assert.equal(macDialog.texts.get('first'), 'First pass');
  assert.equal(macDialog.replacements.length, 1, 'a lost reply must not replace the new text again');
  const countMismatch = fixture({ replaceMode: 'wrong-count' });
  const mismatch = await run({ ...input, requests: replacementRequests });
  assert.equal(mismatch.code, 'EDITORS_TARGET_AMBIGUOUS');
  assert.equal(mismatch.batch.verified, 0);
  assert.deepEqual(countMismatch.replacements, []);
  const changedNotes = fixture({ replaceMode: 'notes-change' });
  const unknownReplacement = await run({ ...input, requests: replacementRequests });
  assert.equal(unknownReplacement.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(unknownReplacement.batch.stoppedAt, 1);
  assert.equal(changedNotes.replacements.length, 1);
  for (const locale of ['ru', 'en']) {
    const browser = fixture({ locale, lostReply: true, delayedPublication: locale === 'ru' });
    assert.deepEqual(await run(), { schemaVersion: 1, state: 'ready', url: presentationUrl, outcome: 'verified',
      verification: 'native_slide_order_and_pptx_skip_states', batch: { requested: 3, verified: 3, updated: [
        { objectId: 'second', url: link('second'), isSkipped: true, changed: true },
        { objectId: 'second', url: link('second'), isSkipped: true, changed: false },
        { objectId: 'first', url: link('first'), isSkipped: false, changed: true },
      ] } });
    assert.deepEqual(browser.toggles, ['second', 'first']);
    assert.deepEqual(browser.counts, { downloads: locale === 'ru' ? 4 : 3, menus: 2 });
  }
  const noop = fixture();
  assert.equal((await run({ ...input, requests: [step('first', true)] })).batch.updated[0].changed, false);
  assert.deepEqual(noop.counts, { downloads: 1, menus: 0 });
  const wrongPlan = fixture();
  assert.equal((await run({ ...input, requests: [step('second', true), step('wrong-slide', true)] })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(wrongPlan.counts, { downloads: 0, menus: 0 });
  for (const [options, code] of [[{ ambiguousItem: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ wrongMenuTarget: true }, 'EDITORS_TARGET_UNVERIFIED'], [{ invalidExport: true }, 'EDITORS_EXPORT_UNVERIFIED']]) {
    const denied = fixture(options);
    const result = await run();
    assert.equal(result.code, code);
    assert.deepEqual(denied.toggles, []);
  }
  for (const options of [{ neighborAt: 1 }, { badOrder: true }]) {
    const conflict = fixture(options);
    const result = await run();
    assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(result.reference, link('second'));
    assert.equal(result.batch.verified, 0);
    assert.deepEqual(conflict.toggles, ['second']);
  }
  const partial = fixture({ neighborAt: 2 });
  const stopped = await run({ ...input, requests: [...input.requests, step('first', true)] });
  assert.equal(stopped.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(stopped.reference, link('first'));
  assert.deepEqual(stopped.batch, { requested: 4, verified: 2, stoppedAt: 3, stepOutcome: 'unknown', updated: [
    { objectId: 'second', url: link('second'), isSkipped: true, changed: true },
    { objectId: 'second', url: link('second'), isSkipped: true, changed: false },
  ] });
  assert.deepEqual(partial.toggles, ['second', 'first']);

  const create = args => ({ createSlide: args ?? {} });
  const explicitBlank = create({ slideLayoutReference: { predefinedLayout: 'BLANK' } });
  for (const operation of ['batch-update-presentation', 'insert-presentation-slides']) {
    // Both initial slides use OBJECT. A lost reply to the marked Blank
    // item must not trigger the adjacent New slide button as a fallback.
    const picker = fixture({ googleLayout: 'normal', lostReply: true });
    const receipt = await run({ ...input, requests: [explicitBlank, create({ insertionIndex: 1 }), create()] },
      environment, operation);
    assert.equal(receipt.batch.verified, 3);
    assert.deepEqual(picker.stack, ['first', 'new-2', 'second', 'new-1', 'new-3']);
    assert.deepEqual(picker.insertions.map(step => step.anchor), ['second', 'first', 'new-1']);
  }
  const preflight = fixture({ googleLayout: 'normal' });
  assert.equal((await run({ ...input, requests: [step('first', false), create()] })).batch.verified, 2);
  assert.deepEqual(preflight.dismissed, ['second']);
  for (const googleLayout of ['duplicate', 'body']) {
    const rejected = fixture({ googleLayout });
    const result = await run({ ...input, requests: [step('first', false), create()] });
    assert.equal(result.code, 'EDITORS_UI_UNSUPPORTED');
    assert.equal(result.batch.stoppedAt, 2);
    assert.deepEqual(rejected.toggles, []);
    assert.deepEqual(rejected.insertions, []);
  }
  const selection = fixture({ googleLayout: 'normal', changedSelectionAfterOpening: true });
  assert.equal((await run({ ...input, requests: [create()] })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(selection.insertions, []);
  for (const googleLayout of ['wrong-layout', 'slide-footer']) {
    const unverified = fixture({ googleLayout, lostReply: true, wrongNewLayout: googleLayout === 'wrong-layout' });
    const failed = await run({ ...input, requests: [create(), explicitBlank] });
    assert.equal(failed.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(failed.reference, link('new-1'));
    assert.deepEqual(unverified.insertions, [{ anchor: 'second', id: 'new-1' }]);
  }
  const mixed = { ...input, requests: [create({ insertionIndex: 1 }), step('second', true), create({ insertionIndex: 2 }), step('first', false)] };
  const browser = fixture({ lostReply: true });
  const combined = await run(mixed);
  const firstCreated = { kind: 'createSlide', objectId: 'new-1', insertionIndex: 1, changed: true, url: link('new-1') };
  assert.deepEqual(combined, { schemaVersion: 1, state: 'ready', url: presentationUrl, outcome: 'verified',
    verification: 'native_slide_order_and_pptx_blank_layout_and_skip_states', batch: { requested: 4, verified: 4, steps: [
      firstCreated,
      { kind: 'updateSlideProperties', objectId: 'second', isSkipped: true, changed: true, url: link('second') },
      { kind: 'createSlide', objectId: 'new-2', insertionIndex: 2, changed: true, url: link('new-2') },
      { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    ] } });
  assert.deepEqual(browser.stack, ['first', 'new-1', 'new-2', 'second']);
  assert.deepEqual(browser.insertions, [{ anchor: 'first', id: 'new-1' }, { anchor: 'new-1', id: 'new-2' }]);
  assert.deepEqual(browser.toggles, ['second', 'first']);
  assert.equal(browser.counts.downloads, 5);

  const noLayout = fixture({ nonblankFirst: true });
  const inadmissible = await run({ ...input, requests: [step('second', true), create({ insertionIndex: 1 })] });
  assert.equal(inadmissible.code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal(inadmissible.batch.stoppedAt, 2);
  assert.deepEqual(noLayout.toggles, []);
  assert.deepEqual(noLayout.insertions, []);
  const wrongPosition = fixture();
  assert.equal((await run({ ...input, requests: [step('second', true), create({ insertionIndex: 9 })] })).code, 'EDITORS_RANGE_INVALID');
  assert.deepEqual(wrongPosition.counts, { downloads: 0, menus: 0 });
  host.useBrowser(() => assert.fail('caller IDs must fail before invoking Chromium'));
  assert.equal((await run({ ...input, requests: [step('second', true), create({ objectId: 'caller-slide-id' })] })).code,
    'EDITORS_UI_UNSUPPORTED');
  const wrongLayout = fixture({ wrongNewLayout: true });
  const failedCreation = await run(mixed);
  assert.equal(failedCreation.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(failedCreation.reference, link('new-1'));
  assert.deepEqual(failedCreation.batch.steps, []);
  assert.deepEqual(wrongLayout.insertions, [{ anchor: 'first', id: 'new-1' }]);
  assert.deepEqual(wrongLayout.toggles, []);
  const conflictAfterInsert = fixture({ neighborAt: 1 });
  const failedChange = await run(mixed);
  assert.equal(failedChange.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(failedChange.reference, link('second'));
  assert.deepEqual(failedChange.batch.steps, [firstCreated]);
  assert.deepEqual(conflictAfterInsert.insertions, [{ anchor: 'first', id: 'new-1' }]);
  assert.deepEqual(conflictAfterInsert.toggles, ['second']);

  const front = { ...input, requests: [create({ insertionIndex: 0 }), step('first', false)] };
  const firstPosition = { kind: 'createSlide', objectId: 'new-1', insertionIndex: 0, changed: true, url: link('new-1') };
  for (const locale of ['ru', 'en']) {
    const reordered = fixture({ locale, lostReply: true });
    const receipt = await run(front);
    assert.deepEqual(receipt.batch, { requested: 2, verified: 2, steps: [firstPosition,
      { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    ] });
    assert.deepEqual(reordered.dismissed, ['second']);
    assert.deepEqual(reordered.insertions, [{ anchor: 'first', id: 'new-1' }]);
    assert.deepEqual(reordered.moves, ['new-1']);
    assert.deepEqual(reordered.toggles, ['first']);
    assert.deepEqual(reordered.stack, ['new-1', 'first', 'second']);
    assert.equal(reordered.counts.downloads, 4);
  }
  const legacyConnector = fixture();
  const oldReceipt = await run({ ...input, requests: [create({ insertionIndex: 0 })] }, environment, 'insert-presentation-slides');
  assert.deepEqual(oldReceipt.batch, { requested: 1, verified: 1,
    inserted: [{ slideId: 'new-1', insertionIndex: 0, url: link('new-1') }] });
  assert.deepEqual(legacyConnector.moves, ['new-1']);
  const missingMove = fixture({ unavailableMove: true });
  const noFront = await run({ ...input, requests: [step('first', false), create({ insertionIndex: 0 })] });
  assert.equal(noFront.stage, 'slide_reorder_preflight');
  assert.equal(noFront.code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal(noFront.batch.stoppedAt, 2);
  assert.deepEqual(missingMove.insertions, []);
  assert.deepEqual(missingMove.toggles, []);
  const noSecond = fixture({ singleSlide: true });
  assert.equal((await run({ presentation_url: link('first'), requests: [create({ insertionIndex: 0 })] })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(noSecond.insertions, []);
  const preservedPrefix = fixture({ unavailableAfterCreate: true });
  const partialFront = await run({ ...input, requests: [step('second', true), create({ insertionIndex: 0 }), step('first', false)] });
  assert.equal(partialFront.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(partialFront.stage, 'slide_reorder_menu');
  assert.equal(partialFront.reference, link('new-1'));
  assert.deepEqual(partialFront.batch.steps,
    [{ kind: 'updateSlideProperties', objectId: 'second', isSkipped: true, changed: true, url: link('second') }]);
  assert.deepEqual(preservedPrefix.insertions, [{ anchor: 'first', id: 'new-1' }]);
  assert.deepEqual(preservedPrefix.moves, []);
  assert.deepEqual(preservedPrefix.toggles, ['second']);
  const wrongBlankBeforeMove = fixture({ wrongNewLayout: true });
  const wrongBlank = await run(front);
  assert.equal(wrongBlank.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(wrongBlank.reference, link('new-1'));
  assert.deepEqual(wrongBlankBeforeMove.moves, []);
  const wrongMove = fixture({ changedPreviousOrder: true });
  const displaced = await run(front);
  assert.equal(displaced.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(displaced.reference, link('new-1'));
  assert.deepEqual(wrongMove.moves, ['new-1']);
  assert.deepEqual(wrongMove.toggles, []);

  for (const locale of ['ru', 'en']) {
    const browser = fixture({ locale, thirdSlide: true, lostReply: true });
    const receipt = await run({ ...input, requests: [
      remove('first'), create({ insertionIndex: 1 }), step('third', false), remove('second'),
    ] });
    assert.deepEqual(receipt, { schemaVersion: 1, state: 'ready', url: presentationUrl, outcome: 'verified',
      verification: 'native_slide_order_and_pptx_remaining_slide_properties', batch: { requested: 4, verified: 4, steps: [
        { kind: 'deleteObject', objectId: 'first', changed: true },
        { ...firstCreated },
        { kind: 'updateSlideProperties', objectId: 'third', isSkipped: false, changed: true, url: link('third') },
        { kind: 'deleteObject', objectId: 'second', changed: true },
      ] } });
    assert.deepEqual(browser.deletions, ['first', 'second']);
    assert.deepEqual(browser.insertions, [{ anchor: 'second', id: 'new-1' }]);
    assert.deepEqual(browser.stack, ['new-1', 'third']);
  }
  for (const [requests, code] of [
    [[step('first', false), remove('first'), remove('second')], 'EDITORS_UI_UNSUPPORTED'],
    [[remove('second'), step('second', true)], 'EDITORS_TARGET_UNVERIFIED'],
    [[step('first', false), remove('element-id')], 'EDITORS_TARGET_UNVERIFIED'],
  ]) {
    const browser = fixture();
    const denied = await run({ ...input, requests });
    assert.equal(denied.code, code);
    assert.equal(denied.outcome, 'not_dispatched');
    assert.deepEqual(browser.deletions, []);
    assert.deepEqual(browser.toggles, []);
    assert.deepEqual(browser.counts, { downloads: 0, menus: 0 });
  }
  for (const [options, code] of [[{ changedSelectionAfterOpening: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ ambiguousItem: true }, 'EDITORS_UI_UNSUPPORTED'], [{ wrongMenuTarget: true }, 'EDITORS_TARGET_UNVERIFIED']]) {
    const browser = fixture(options);
    const denied = await run({ ...input, requests: [remove('second')] });
    assert.equal(denied.code, code);
    assert.equal(denied.stage, 'slide_delete_menu');
    assert.deepEqual(browser.deletions, []);
  }
  for (const conflict of ['order', 'flag', 'background', 'unchanged']) {
    const browser = fixture({ thirdSlide: true, lostReply: true, deleteConflict: conflict });
    const denied = await run({ ...input, requests: [step('first', false), remove('second'), step('third', false)] });
    assert.equal(denied.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(denied.stage, 'slide_delete_readback');
    assert.equal(denied.reference, link('second'));
    assert.deepEqual(denied.batch, { requested: 3, verified: 1, stoppedAt: 2, stepOutcome: 'unknown', steps: [
      { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    ] });
    assert.deepEqual(browser.deletions, ['second']);
    assert.deepEqual(browser.toggles, ['first']);
  }
  for (const locale of ['ru', 'en']) {
    const browser = fixture({ locale, thirdSlide: true, lostReply: true });
    const receipt = await run({ ...input, requests: [
      step('second', true), duplicate('second', {}), remove('first'), create({ insertionIndex: 2 }),
    ] });
    assert.deepEqual(receipt, { schemaVersion: 1, state: 'ready', url: presentationUrl, outcome: 'verified',
      verification: 'native_slide_order_and_pptx_copy_projection', batch: { requested: 4, verified: 4, steps: [
        { kind: 'updateSlideProperties', objectId: 'second', isSkipped: true, changed: true, url: link('second') },
        { kind: 'duplicateObject', objectId: 'copy-1', sourceObjectId: 'second', insertionIndex: 2, changed: true, url: link('copy-1') },
        { kind: 'deleteObject', objectId: 'first', changed: true },
        { kind: 'createSlide', objectId: 'new-1', insertionIndex: 2, changed: true, url: link('new-1') },
      ] } });
    assert.deepEqual(browser.copies, ['second']);
    assert.deepEqual(browser.stack, ['second', 'copy-1', 'new-1', 'third']);
    assert.deepEqual(browser.insertions, [{ anchor: 'copy-1', id: 'new-1' }]);
  }
  const invalidCopy = fixture();
  const missingSource = await run({ ...input, requests: [step('first', false), duplicate('not-a-slide')] });
  assert.equal(missingSource.code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(missingSource.stage, 'slide_duplicate_plan');
  assert.deepEqual(invalidCopy.counts, { downloads: 0, menus: 0 });
  const movedSelection = fixture({ changedSelectionAfterOpening: true });
  assert.equal((await run({ ...input, requests: [duplicate('second')] })).stage, 'slide_duplicate_menu');
  assert.deepEqual(movedSelection.copies, []);
  const republishedCopy = fixture({ copyConflict: 'clone-table-name', keepCopySourceSelected: true, delayedCopyReference: true });
  const copied = await run({ ...input, requests: [duplicate('second')] });
  assert.deepEqual(copied.batch, { requested: 1, verified: 1, steps: [
    { kind: 'duplicateObject', objectId: 'copy-1', sourceObjectId: 'second', insertionIndex: 2, changed: true, url: link('copy-1') },
  ] });
  assert.deepEqual(republishedCopy.copies, ['second']);
  assert.deepEqual(republishedCopy.stack, ['first', 'second', 'copy-1']);

  for (const conflict of ['order', 'clone-text', 'clone-notes', 'clone-table', 'original-table-name', 'original-text', 'unchanged']) {
    const browser = fixture({ lostReply: true, copyConflict: conflict });
    const result = await run({ ...input, requests: [step('first', false), duplicate('second'), remove('first')] });
    assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(result.stage, 'slide_duplicate_readback');
    assert.equal(result.reference, link(['order', 'unchanged'].includes(conflict) ? 'second' : 'copy-1'));
    assert.deepEqual(result.batch, { requested: 3, verified: 1, stoppedAt: 2, stepOutcome: 'unknown', steps: [
      { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    ] });
    assert.deepEqual(browser.copies, ['second']);
    assert.deepEqual(browser.deletions, []);
  }
  for (const locale of ['ru', 'en']) {
    const browser = fixture({ locale, fiveSlides: true, nestedMoveMenu: locale === 'en', lostReply: true });
    const moves = [reposition('third', 1), reposition('second', 4), reposition('fifth', 0),
      reposition('third', 5), reposition('second', 4)];
    const receipt = await run({ ...input, requests: [...moves, create({ insertionIndex: 4 })] });
    assert.equal(receipt.verification, 'native_slide_order_and_pptx_object_projection');
    assert.deepEqual(receipt.batch, { requested: 6, verified: 6,
      steps: [
        ['third', 1, true], ['second', 3, true], ['fifth', 0, true], ['third', 4, true], ['second', 3, false],
      ].map(([objectId, position, changed]) => ({ kind: 'updateSlidesPosition', objectId, position, changed, url: link(objectId) }))
        .concat({ kind: 'createSlide', objectId: 'new-1', insertionIndex: 4, changed: true, url: link('new-1') }) });
    assert.deepEqual(browser.moves, ['third', 'second', 'fifth', 'third']);
    assert.deepEqual(browser.moveCommands, ['up', 'down', 'first', 'last']);
    assert.deepEqual(browser.submenus, locale === 'en' ? browser.moves : []);
    assert.deepEqual(browser.stack, ['fifth', 'first', 'fourth', 'second', 'new-1', 'third']);
    assert.deepEqual(browser.insertions, [{ anchor: 'second', id: 'new-1' }]);
  }
  for (const [invalid, code] of [[reposition('first', 6), 'EDITORS_RANGE_INVALID'],
    [reposition('some-object', 0), 'EDITORS_TARGET_UNVERIFIED'],
    [repositionGroup(['fifth', 'first'], 3), 'EDITORS_SPEC_INVALID']]) {
    const browser = fixture({ fiveSlides: true });
    const result = await run({ ...input, requests: [step('first', false), invalid] });
    assert.equal(result.code, code);
    assert.equal(result.stage, 'slide_move_plan');
    assert.deepEqual(browser.counts, { downloads: 0, menus: 0 });
  }
  for (const [options, code] of [[{ changedSelectionAfterOpening: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ wrongMoveShortcut: true }, 'EDITORS_UI_UNSUPPORTED']]) {
    const browser = fixture(options);
    assert.equal((await run({ ...input, requests: [reposition('second', 0)] })).code, code);
    assert.deepEqual(browser.moves, []);
  }
  for (const options of [{ changedPreviousOrder: true }, ...['text', 'name', 'lookalike-name', 'unchanged'].map(moveConflict => ({ moveConflict }))]) {
    const browser = fixture({ ...options, thirdSlide: true, lostReply: true });
    const result = await run({ ...input, requests: [step('first', false), reposition('second', 0), remove('third')] });
    assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
    assert.equal(result.reference, link('second'));
    assert.equal(result.stage, 'slide_move_readback');
    assert.deepEqual(result.batch, { requested: 3, verified: 1, stoppedAt: 2, stepOutcome: 'unknown', steps: [
      { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    ] });
    assert.deepEqual(browser.moves, ['second']);
    assert.deepEqual(browser.deletions, []);
  }
  const compound = fixture({ fiveSlides: true, nestedMoveMenu: true, lostReply: true, delayedMoveReference: true });
  const middle = await run({ ...input, requests: [reposition('first', 4), reposition('fifth', 1)] });
  assert.deepEqual(middle.batch, { requested: 2, verified: 2, steps: [
    { kind: 'updateSlidesPosition', objectId: 'first', position: 3, url: link('first'), changed: true },
    { kind: 'updateSlidesPosition', objectId: 'fifth', position: 1, url: link('fifth'), changed: true },
  ] });
  assert.deepEqual(compound.moveCommands, ['down', 'down', 'down', 'up', 'up', 'up']);
  assert.deepEqual(compound.exportedOrders, [
    ['first', 'second', 'third', 'fourth', 'fifth'],
    ['second', 'first', 'third', 'fourth', 'fifth'],
    ['second', 'third', 'first', 'fourth', 'fifth'],
    ['second', 'third', 'fourth', 'first', 'fifth'],
    ['second', 'third', 'fourth', 'fifth', 'first'],
    ['second', 'third', 'fifth', 'fourth', 'first'],
    ['second', 'fifth', 'third', 'fourth', 'first'],
  ]);
  const group = fixture({ fiveSlides: true, nestedMoveMenu: true, lostReply: true, focusRequired: true, requiresFreshDeck: true,
    unavailableMoveExport: true, generatedObjectNames: true });
  const moved = await run({ ...input, requests: [
    repositionGroup(['first', 'fifth'], 3), step('first', false), repositionGroup(['first', 'fifth'], 3),
  ] });
  assert.deepEqual(moved.batch, { requested: 3, verified: 3, steps: [
    { kind: 'updateSlidesPosition', slideObjectIds: ['first', 'fifth'], position: 2, changed: true },
    { kind: 'updateSlideProperties', objectId: 'first', isSkipped: false, changed: true, url: link('first') },
    { kind: 'updateSlidesPosition', slideObjectIds: ['first', 'fifth'], position: 2, changed: false },
  ] });
  assert.deepEqual(group.stack, ['second', 'third', 'first', 'fifth', 'fourth']);
  assert.deepEqual(group.moves, ['first', 'first', 'fifth']);
  assert.deepEqual(group.focuses, group.moves);
  assert.deepEqual(group.freshReadbacks, group.moves);
  assert.deepEqual(group.exportRefusals, group.moves);
  assert.deepEqual(group.moveCommands, ['down', 'down', 'up']);

  const stoppedGroup = fixture({ fiveSlides: true, unavailableAfterMoves: 2 });
  const interruptedGroup = await run({ ...input, requests: [repositionGroup(['first', 'fifth'], 3), remove('second')] });
  assert.equal(interruptedGroup.outcome, 'partial');
  assert.equal(interruptedGroup.reference, link('fifth'));
  assert.deepEqual(interruptedGroup.batch, { requested: 2, verified: 0, stoppedAt: 1, stepOutcome: 'partial', steps: [],
    moveProgress: { completedMoves: 1, lastVerified: { objectId: 'first', position: 2 } } });
  assert.deepEqual(stoppedGroup.stack, ['second', 'third', 'first', 'fourth', 'fifth']);
  assert.deepEqual(stoppedGroup.deletions, []);

  for (const options of [{ moveConflict: 'text', moveConflictAt: 2 }, { moveConflict: 'unchanged', moveConflictAt: 2 },
    { unavailableAfterMoves: 1 }]) {
    const browser = fixture({ ...options, fiveSlides: true, lostReply: true });
    const result = await run({ ...input, requests: [step('second', true), reposition('first', 4), remove('third')] });
    const partial = options.unavailableAfterMoves !== undefined;
    assert.equal(result.code, partial ? 'EDITORS_UI_UNSUPPORTED' : 'EDITORS_ACTION_UNKNOWN');
    assert.equal(result.outcome, partial ? 'partial' : 'unknown');
    assert.equal(result.reference, link('first'));
    assert.deepEqual(result.batch, { requested: 3, verified: 1, stoppedAt: 2, stepOutcome: result.outcome, steps: [
      { kind: 'updateSlideProperties', objectId: 'second', isSkipped: true, changed: true, url: link('second') },
    ], moveProgress: { objectId: 'first', lastVerifiedPosition: 1, targetPosition: 3 } });
    assert.deepEqual(browser.moves, partial ? ['first'] : ['first', 'first']);
    assert.deepEqual(browser.deletions, []);
  }
  const expiring = fixture({ fiveSlides: true });
  const shortLease = { ...environment, TRELIO_BROWSER_SESSION_DEADLINE_AT: String(Date.now() + 59_000) };
  const budgetStop = await run({ ...input, requests: [reposition('first', 4)] }, shortLease);
  assert.equal(budgetStop.code, 'EDITORS_MOVE_BUDGET_EXHAUSTED');
  assert.equal(budgetStop.stage, 'slide_move_budget');
  assert.equal(budgetStop.outcome, 'not_dispatched');
  assert.deepEqual(expiring.moves, []);
  assert.equal(expiring.counts.menus, 0);
});

test('native slide links map to PPTX positions only while the browser order is unchanged', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-slide-identity-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'release.pptx');
  const table = (id, x) => `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Same table"/></p:nvGraphicFramePr>`
    + `<p:xfrm><a:off x="${x}" y="22"/><a:ext cx="90" cy="50"/></p:xfrm><a:graphic><a:graphicData>`
    + '<a:tbl><a:tblGrid><a:gridCol w="40"/><a:gridCol w="50"/></a:tblGrid><a:tr h="20">'
    + '<a:tc gridSpan="2" rowSpan="2" hMerge="false"><a:txBody><a:p><a:r><a:t>Merged</a:t></a:r></a:p></a:txBody></a:tc>'
    + '<a:tc hMerge="true"/></a:tr><a:tr h="30"><a:tc vMerge="1"/><a:tc hMerge="1" vMerge="true"/></a:tr>'
    + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
  const bytes = fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="early"/><p:sldId r:id="late"/></p:sldIdLst>'
      + '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="early" Type="ooxml/slide" Target="slides/slide2.xml"/>'
      + '<Relationship Id="late" Type="ooxml/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:t>First</a:t></a:p></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld show="0"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="225588"/>'
      + '</a:solidFill></p:bgPr></p:bg><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/></p:nvSpPr>'
      + '<p:txBody><a:p><a:r><a:t>Body comes first</a:t></a:r></a:p></p:txBody></p:sp>'
      + '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Heading"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
      + '<p:txBody><a:p><a:r><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp>'
      + table(4, -15) + '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5"/></p:nvGrpSpPr>'
      + table(6, 90) + '</p:grpSp></p:spTree></p:cSld></p:sld>',
    'ppt/slides/_rels/slide1.xml.rels': '<Relationships><Relationship Id="notes" Type="ooxml/notesSlide" Target="../notesSlides/notesSlide7.xml"/>'
      + '<Relationship Id="layout" Type="ooxml/slideLayout" Target="/ppt/slideLayouts/slideLayout3.xml"/></Relationships>',
    'ppt/slideLayouts/slideLayout3.xml': '<p:sldLayout type="picTx"><p:cSld name="Picture &amp; text"><p:spTree>'
      + '<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
      + '<p:txBody><a:p><a:r><a:t>Layout prompt</a:t></a:r></a:p></p:txBody></p:sp>'
      + '<p:pic><p:nvPicPr><p:nvPr><p:ph type="pic" idx="7"/></p:nvPr></p:nvPicPr></p:pic>'
      + '<p:graphicFrame><p:nvGraphicFramePr><p:nvPr><p:ph idx="3"/></p:nvPr></p:nvGraphicFramePr></p:graphicFrame>'
      + '<p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr></p:sp></p:spTree></p:cSld></p:sldLayout>',
    'ppt/notesSlides/notesSlide7.xml': '<p:notes><p:cSld><p:spTree><p:sp><p:nvSpPr>'
      + '<p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>'
      + '<p:txBody><a:p><a:r><a:t>Confirm &amp; introduce</a:t></a:r></a:p><a:p><a:r><a:t>Questions</a:t></a:r></a:p></p:txBody>'
      + '</p:sp></p:spTree></p:cSld></p:notes>',
  });
  await writeFile(filePath, bytes);
  const url = `${presentationUrl}#slide=id.second`;
  const command = 'read-presentation-structure';
  const parse = spec => parseWorkflow(command, JSON.stringify(spec));
  assert.equal(parse({ url: 'synthetic_deck_1234', slideId: 'second' }).slideReference, url);
  assert.throws(() => parse({ url, slideId: 'first' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ url, includePageSize: 'true' }), /EDITORS_SPEC_INVALID/u);
  const connector = { presentation_id: 'synthetic_deck_1234', slide_object_id: 'second' };
  assert.deepEqual(parse(connector), { kind: 'presentation', id: connector.presentation_id, url: presentationUrl,
    navigationUrl: url, slideReference: url, slideId: 'second', view: 'pages' });
  assert.deepEqual(parse({ presentation_url: connector.presentation_id, slide_object_id: 'second' }), parse(connector));
  const sharedLink = `${presentationUrl}?resourcekey=0-shared#slide=id.second`;
  assert.deepEqual(parse({ ...connector, presentation_url: sharedLink }), { ...parse(connector), navigationUrl: sharedLink });
  assert.deepEqual(parse({ presentation_id: null, presentation_url: url, slide_object_id: 'second' }), parse(connector));
  for (const invalid of [{ ...connector, presentation_url: `${presentationUrl}#slide=id.p` },
    { ...connector, presentation_url: `${presentationUrl.replace(connector.presentation_id, 'different_deck_1234')}` },
    { ...connector, presentation_url: `${url}&slide=id.second` }, { slide_object_id: 'second' }]) {
    assert.throws(() => parse(invalid), { code: 'EDITORS_TARGET_INVALID' });
  }
  for (const invalid of [{ ...connector, slide_object_id: 2 }, { ...connector, slide_object_id: 'id.second' },
    { ...connector, url }, { ...connector, slide: 2 }, { ...connector, view: 'all' }, { ...connector, view: 'page', offset: -1 }]) {
    assert.throws(() => parse(invalid), { code: 'EDITORS_SPEC_INVALID' });
  }

  assert.equal(parse({ ...connector, view: 'properties' }).view, 'properties');
  assert.equal(parse({ ...connector, view: 'elements' }).view, 'elements');
  let page = 'editor', downloads = 0, miscount = false, orderedFault;
  const orderedOffsets = [];
  const identity = { state: 'ready', sessionId: 'slide-identity', documentReference: url, title: 'Test deck – Google Slides' };
  async function perform(operation, args) {
    if (operation === 'navigate') {
      assert.ok([url, presentationUrl].includes(args.url));
      return identity;
    }
    if (operation === 'read-text') {
      if (args.readOrderedItems) {
        assert.deepEqual(args, { readOrderedItems: true, offset: args.offset });
        orderedOffsets.push(args.offset);
        if (orderedFault === 'unsupported') return { ...identity, state: 'error', reason: 'invalid_input' };
        const after = orderedOffsets.length === 3;
        const documentReference = orderedFault === 'page-link' && args.offset === 1
          || orderedFault === 'export-link' && after ? `${presentationUrl}#slide=id.p` : url;
        const orderSha256 = (orderedFault === 'export-order' && after ? 'b' : 'a').repeat(64);
        const ids = miscount ? ['p', 'second', 'another'] : ['p', 'second'];
        return { ...identity, documentReference, controls: [], text: '', nextOffset: args.offset + 1 < ids.length ? args.offset + 1 : null,
          orderedItems: { offset: args.offset, total: ids.length, ids: [ids[args.offset]],
            selectedId: 'second', orderSha256 } };
      }
      const label = { editor: 'Файл', file: 'Скачать ►', download: 'Microsoft PowerPoint (.ppt x )' }[page];
      return { ...identity, frameId: 'read', controls: [{ role: 'menuitem', label, x: 1, y: 1 }],
        scanLimited: false, nextControlsOffset: null };
    }
    if (operation === 'click') { page = { editor: 'file', file: 'download' }[page]; return identity; }
    assert.equal(operation, 'download-attachment');
    downloads++;
    page = 'editor';
    return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length, expiresAt: Date.now() + 60_000,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
  }
  const read = (options = {}) => executeWorkflow(command, parse({ url, view: 'outline', ...options }), perform,
    { orderedItemsEnabled: true });
  const rewriteFixture = () => writeFile(filePath, bytes);
  const background = { source: 'slide', kind: 'solid', baseColor: { rgb: '#225588' } };
  assert.deepEqual((await read()).items, [{ slide: 2, title: 'Second', slideId: 'second', url }]);
  await rewriteFixture();
  assert.deepEqual(await read({ includePageSize: true }), {
    representation: 'pptx_export', nextOffset: null,
    items: [{ slide: 2, title: 'Second', slideId: 'second', url }],
    pageSize: { width: { magnitude: 12192000, unit: 'EMU' }, height: { magnitude: 6858000, unit: 'EMU' } },
  });
  await rewriteFixture();
  assert.deepEqual((await read({ view: 'properties' })).items, [
    { slide: 2, isSkipped: true, background, slideId: 'second', url },
  ]);
  await rewriteFixture();
  assert.deepEqual(await executeWorkflow(command, parse({ url, view: 'elements' }), perform, { orderedItemsEnabled: true }), {
    representation: 'pptx_export', coordinateUnit: 'emu', nextOffset: null, items: [
      { slide: 2, kind: 'shape', exportId: '2', name: 'Body', text: 'Body comes first', slideId: 'second', url },
      { slide: 2, kind: 'shape', exportId: '3', name: 'Heading', text: 'Second', slideId: 'second', url },
      { slide: 2, kind: 'table', exportId: '4', name: 'Same table',
        transform: { offset: { x: -15, y: 22 }, size: { width: 90, height: 50 } }, slideId: 'second', url },
      { slide: 2, kind: 'group', exportId: '5', slideId: 'second', url },
      { slide: 2, kind: 'table', exportId: '6', parentExportId: '5', name: 'Same table',
        transform: { offset: { x: 90, y: 22 }, size: { width: 90, height: 50 } }, slideId: 'second', url },
    ],
  });
  await rewriteFixture();
  const pageCommand = parseCommand([command, '--spec', JSON.stringify({ ...connector, view: 'page', offset: 2 })]);
  const before = downloads;
  assert.deepEqual(await executeWorkflow(pageCommand.operation, pageCommand.spec, perform, { orderedItemsEnabled: true }), {
    representation: 'pptx_export', coordinateUnit: 'emu', nextOffset: null,
    slide: 2, objectId: 'second', pageType: 'SLIDE', url, slideProperties: { isSkipped: true }, exportedBackground: background,
    pageSize: { width: { magnitude: 12192000, unit: 'EMU' }, height: { magnitude: 6858000, unit: 'EMU' } },
    items: [
      { slide: 2, kind: 'table', exportId: '4', name: 'Same table',
        transform: { offset: { x: -15, y: 22 }, size: { width: 90, height: 50 } } },
      { slide: 2, kind: 'group', exportId: '5' },
      { slide: 2, kind: 'table', exportId: '6', parentExportId: '5', name: 'Same table',
        transform: { offset: { x: 90, y: 22 }, size: { width: 90, height: 50 } } },
    ],
  });
  assert.equal(downloads - before, 1);
  await rewriteFixture();
  assert.deepEqual(await executeWorkflow(command, parse({ url, view: 'notes' }), perform, { orderedItemsEnabled: true }), {
    representation: 'pptx_export', nextOffset: null,
    items: [{ slide: 2, title: 'Second', slideId: 'second', url, notesText: 'Confirm & introduce\nQuestions' }],
  });
  await rewriteFixture();
  orderedFault = 'export-order';
  orderedOffsets.length = 0;
  await assert.rejects(executeWorkflow(pageCommand.operation, pageCommand.spec, perform, { orderedItemsEnabled: true }), /EDITORS_EXPORT_UNVERIFIED/u);
  await rewriteFixture();
  orderedFault = undefined;
  miscount = true;
  await assert.rejects(read(), /EDITORS_EXPORT_UNVERIFIED/u);

  const allSlides = { url: presentationUrl, includeSlideIds: true };
  miscount = false;
  orderedOffsets.length = 0;
  await rewriteFixture();
  assert.deepEqual((await read()).items, [{ slide: 2, title: 'Second', slideId: 'second', url }]);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  await rewriteFixture();
  assert.deepEqual((await read(allSlides)).items, [
    { slide: 1, title: 'First', slideId: 'p', url: `${presentationUrl}#slide=id.p` },
    { slide: 2, title: 'Second', slideId: 'second', url },
  ]);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);

  const secondLayout = { name: 'Picture & text', type: 'picTx', placeholders: [
    { index: 0, type: 'title' }, { index: 7, type: 'pic' }, { index: 3 },
  ] };
  await rewriteFixture();
  assert.deepEqual((await read({ view: 'layout' })).items, [{ slide: 2, layout: secondLayout, slideId: 'second', url }]);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);

  await rewriteFixture();
  const tableRows = [
    [{ column: 1, columnSpan: 2, rowSpan: 2, text: 'Merged' },
      { column: 2, columnSpan: 1, rowSpan: 1, text: '', horizontalContinuation: true }],
    [{ column: 1, columnSpan: 1, rowSpan: 1, text: '', verticalContinuation: true },
      { column: 2, columnSpan: 1, rowSpan: 1, text: '', horizontalContinuation: true, verticalContinuation: true }],
  ];
  assert.deepEqual(await read({ view: 'tables' }), {
    representation: 'pptx_export', coordinateUnit: 'emu', nextOffset: null,
    items: [{ slide: 2, title: 'Second', slideId: 'second', url, tables: [
      { exportId: '4', transform: { offset: { x: -15, y: 22 }, size: { width: 90, height: 50 } },
        columnWidths: [40, 50], rowHeights: [20, 30], rows: tableRows },
      { exportId: '6', parentExportId: '5', transform: { offset: { x: 90, y: 22 }, size: { width: 90, height: 50 } },
        columnWidths: [40, 50], rowHeights: [20, 30], rows: tableRows },
    ] }],
  });
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  // The default result keeps its former table schema, including the grid
  // locations represented by continuation cells.
  assert.deepEqual([...exportedPresentationStructure(bytes, 2)][0].tables, [{ rows: tableRows }, { rows: tableRows }]);
  // Two shapes, one standalone table and one group containing another table.
  assert.deepEqual([...exportedPresentationStructure(bytes, 2, 'deckOutline')], [{
    slide: 2, title: 'Second', text: 'Body comes first\nSecond\nMerged\nMerged', pageElementCount: 4, tableCount: 2,
  }]);

  const adapter = pathToFileURL(join(directory, 'stock-slides-fixture.mjs'));
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ORDERED_ITEMS'];
  await writeFile(adapter, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
    let run;
    export function useFixture(value) { run = value; }
    export function runVisualSession({ operation, args }) { return run(operation, args); }
  `);
  (await import(adapter)).useFixture(perform);
  const connectorCall = input => runEditors([command, '--spec', JSON.stringify(input)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: adapter.href,
  });
  await rewriteFixture();
  const callsBeforePage = downloads;
  const single = await connectorCall(connector);
  assert.equal(downloads - callsBeforePage, 1);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  assert.equal(single.state, 'ready');
  assert.equal(single.objectId, connector.slide_object_id);
  assert.equal(single.pageType, 'SLIDE');
  assert.equal(single.url, url);
  assert.deepEqual(single.slideProperties, { isSkipped: true });
  assert.deepEqual(single.exportedBackground, background);
  assert.deepEqual(single.pageElements.map(item => item.exportId), ['2', '3', '4', '5', '6']);
  assert.equal(single.pageElements[0].text, 'Body comes first');
  assert.equal(single.pageElements[4].parentExportId, '5');
  for (const index of [2, 4]) {
    assert.deepEqual(single.pageElements[index].table, { rows: tableRows, columnWidths: [40, 50], rowHeights: [20, 30] });
  }
  assert.equal(single.nextOffset, null);
  await rewriteFixture();
  const part = await connectorCall({ presentation_url: url, slide_object_id: 'second', offset: 3 });
  assert.deepEqual(part, { ...single, pageElements: single.pageElements.slice(3) });
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  await rewriteFixture();
  const beforeDeck = downloads;
  const deck = await connectorCall({ presentation_id: connector.presentation_id });
  assert.equal(downloads - beforeDeck, 1);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  assert.equal(deck.presentationId, connector.presentation_id);
  assert.equal(deck.title, 'Test deck');
  assert.deepEqual(deck.pageSize, single.pageSize);
  assert.equal(deck.nextOffset, null);
  assert.deepEqual(deck.slides.map(item => item.objectId), ['p', 'second']);
  assert.deepEqual(deck.slides[0].pageElements, []);
  const { schemaVersion, state, representation, coordinateUnit, pageSize, nextOffset, ...second } = single;
  assert.deepEqual(deck.slides[1], second);
  await rewriteFixture();
  assert.deepEqual(await connectorCall({ presentation_url: url, fields: null, offset: 1 }), { ...deck, slides: [second] });
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  await rewriteFixture();
  assert.deepEqual(await connectorCall({ ...connector, view: 'slides' }), {
    schemaVersion: 1, state: 'ready', representation: 'pptx_export', nextOffset: null,
    items: [{ slide: 2, slideId: 'second', url, title: 'Second', text: 'Body comes first\nSecond\nMerged\nMerged',
      tables: [{ rows: tableRows }, { rows: tableRows }] }],
  });
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  await rewriteFixture();
  orderedFault = 'export-order';
  const changing = await connectorCall({ presentation_url: url, slide_object_id: 'second' });
  assert.equal(changing.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(changing.stage, 'document_read');
  assert.equal(changing.pageElements, undefined);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
  await rewriteFixture();
  const changingDeck = await connectorCall({ presentation_id: connector.presentation_id });
  assert.equal(changingDeck.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(changingDeck.slides, undefined);
  assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);


  const readsWithoutExport = downloads;
  orderedFault = 'page-link';
  await assert.rejects(read(allSlides), { code: 'EDITORS_TARGET_UNVERIFIED', stage: 'slide_order' });
  assert.deepEqual(orderedOffsets.splice(0), [0, 1]);
  orderedFault = 'unsupported';
  await assert.rejects(read(allSlides), { code: 'EDITORS_BROWSER_UNAVAILABLE', stage: 'slide_order' });
  assert.deepEqual(orderedOffsets.splice(0), [0]);
  assert.equal(downloads, readsWithoutExport);

  for (const fault of ['export-link', 'export-order']) {
    orderedFault = fault;
    for (const view of ['outline', 'layout', 'tables']) {
      await rewriteFixture();
      await assert.rejects(read({ ...allSlides, view }), { code: 'EDITORS_EXPORT_UNVERIFIED', stage: 'document_read' });
      assert.deepEqual(orderedOffsets.splice(0), [0, 1, 0]);
    }
  }
  await rewriteFixture();
  assert.deepEqual((await read({ url: presentationUrl })).items, [
    { slide: 1, title: 'First' }, { slide: 2, title: 'Second' },
  ]);
  await rewriteFixture();
  assert.deepEqual((await read({ url: presentationUrl, view: 'layout' })).items, [
    { slide: 1, layout: null }, { slide: 2, layout: secondLayout },
  ]);
  assert.deepEqual(orderedOffsets, []);
});

test('connector presentation tables, outline and text read the whole deck from a pinned slide URL', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-presentation-tables-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'tables.pptx');
  // Both slides deliberately reuse the exported object ID, title and cell
  // text. Only the PPTX order and the native filmstrip establish identity.
  const text = 'Same cell. '.repeat(700);
  const slide = (x, width, body) => '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="1"/>'
    + '<p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Same title</a:t>'
    + '</a:r></a:p></p:txBody></p:sp><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4"/>'
    + `</p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="22"/><a:ext cx="${width}" cy="60"/></p:xfrm>`
    + `<a:graphic><a:graphicData><a:tbl><a:tblGrid><a:gridCol w="${width}"/></a:tblGrid><a:tr h="60">`
    + `<a:tc><a:txBody><a:p><a:r><a:t>${body}</a:t></a:r></a:p></a:txBody></a:tc>`
    + '</a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame></p:spTree></p:cSld></p:sld>';
  const deckBytes = (body, firstSlide = slide(-15, 75, body), latePart = 'slide1.xml') => fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="early"/><p:sldId r:id="late"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="early" Type="ooxml/slide" Target="slides/slide2.xml"/>'
      + `<Relationship Id="late" Type="ooxml/slide" Target="slides/${latePart}"/></Relationships>`,
    'ppt/slides/slide2.xml': firstSlide,
    'ppt/slides/slide1.xml': slide(90, 120, body),
  });
  const defaultBytes = deckBytes(text);
  const firstUrl = `${presentationUrl}#slide=id.first`;
  const selectedUrl = `${presentationUrl}#slide=id.second`;
  const input = { presentation_url: `${presentationUrl}?resourcekey=0-tables#slide=id.second` };
  const command = 'read-presentation-structure';
  const parse = spec => parseWorkflow(command, JSON.stringify(spec));
  assert.deepEqual(parse(input), { kind: 'presentation', id: new URL(presentationUrl).pathname.split('/')[3],
    url: presentationUrl, navigationUrl: input.presentation_url, view: 'tables', includeSlideIds: true, slideReference: selectedUrl });
  assert.equal(parse({ ...input, view: 'tables', offset: 1 }).offset, 1);
  for (const invalid of [
    { ...input, url: presentationUrl }, { ...input, slideId: 'second' }, { ...input, view: 'outline' },
    { ...input, includeSlideIds: false }, { ...input, offset: -1 }, { presentation_url: null },
    { ...input, cellOffset: 1 }, { ...input, view: 'table-cells', cellOffset: 0 },
  ]) assert.throws(() => parse(invalid), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ presentation_url: selectedUrl + '&slide=id.first' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parse({ presentation_url: 'https://docs.google.com/spreadsheets/d/synthetic_sheet_1234/edit' }),
    { code: 'EDITORS_TARGET_INVALID' });

  function fixture({ wrongFile = false, changeOrder = false, virtualized = false, bytes = defaultBytes,
    title = 'Synthetic slide deck - Google Slides',
    moveSelection = false, selectedReference = selectedUrl, reorderAfterHydration = false } = {}) {
    let panel = 'editor', downloads = 0;
    let top = selectedReference === selectedUrl ? 120 : 0, complete = !virtualized, sawTop = top === 0;
    const offsets = [], navigated = [], wheels = [];
    async function perform(operation, args) {
      const identity = { state: 'ready', sessionId: 'connector-slides', title, documentReference: wrongFile
        ? 'https://docs.google.com/presentation/d/synthetic_different_deck/edit#slide=id.second'
        : moveSelection && wheels.length ? firstUrl : selectedReference };
      if (operation === 'navigate') {
        assert.ok([input.presentation_url, firstUrl, selectedUrl, presentationUrl].includes(args.url));
        navigated.push(args.url);
        return identity;
      }
      if (operation === 'read-text') {
        assert.equal(args.readGoogleSlideMap, undefined);
        if (args.readOrderedItems) {
          offsets.push(args.offset);
          const selectedId = selectedReference === selectedUrl ? 'second' : 'first';
          // A deep link initially supplies no usable ordered list. A link
          // at the top can attest a strict prefix with the same selection.
          if (!complete && selectedId === 'second') return { ...identity, controls: [], text: '', nextOffset: null };
          const changed = changeOrder && downloads || reorderAfterHydration && downloads === 2;
          const currentIds = !complete ? ['first'] : changed ? ['second', 'first'] : ['first', 'second'];
          return { ...identity, orderedItems: { ids: [currentIds[args.offset]], total: currentIds.length, offset: args.offset,
            selectedId, orderSha256: (changed ? 'b' : 'a').repeat(64) },
          controls: [], text: '', nextOffset: args.offset + 1 < currentIds.length ? 1 : null };
        }
        if (args.controlMatch) {
          assert.deepEqual(args.controlMatch, { role: 'scrollport', className: 'punch-filmstrip-scroll', descendantClass: 'punch-filmstrip-thumbnails' });
          return { ...identity, frameId: 'strip-' + top, controls: [
            { role: 'scrollport', label: '', x: 50, y: 60, viewport: { top, remaining: 200 - top, height: 200 } },
          ], scanLimited: false, nextControlsOffset: null };
        }
        return { ...identity, frameId: 'observed-control', controls: [
          { role: 'menuitem', label: { editor: 'Файл', file: 'Скачать ►', download: 'Microsoft PowerPoint (.ppt x )' }[panel], x: 1, y: 1 },
        ], scanLimited: false, nextControlsOffset: null };
      }
      if (operation === 'scroll') {
        assert.equal(panel, 'editor');
        assert.equal(args.frameId, 'strip-' + top);
        assert.deepEqual([args.x, args.y], [50, 60]);
        wheels.push(args.deltaY);
        top += args.deltaY;
        assert.ok(top >= 0 && top <= 200);
        sawTop ||= top === 0;
        complete ||= sawTop && top === 200;
        return identity;
      }
      if (operation === 'click') { panel = { editor: 'file', file: 'download' }[panel]; return identity; }
      assert.equal(operation, 'download-attachment');
      downloads++;
      panel = 'editor';
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length, expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
    return { perform, offsets, navigated, wheels, downloads: () => downloads,
      run: spec => executeWorkflow(command, parse(spec), perform, { orderedItemsEnabled: true }) };
  }
  const table = (x, width) => ({ exportId: '4', transform: { offset: { x, y: 22 }, size: { width, height: 60 } },
    columnWidths: [width], rowHeights: [60], rows: [[{ column: 1, columnSpan: 1, rowSpan: 1, text }]] });
  const browser = fixture();
  const first = await browser.run(input);
  assert.deepEqual(first, { representation: 'pptx_export', coordinateUnit: 'emu', nextOffset: 1,
    items: [{ slide: 1, slideId: 'first', url: firstUrl, title: 'Same title', tables: [table(-15, 75)] }] });
  assert.deepEqual(browser.offsets, [0, 1, 0]);
  // A continuation reads its own exact export and rechecks the full order.
  const second = fixture();
  assert.deepEqual(await second.run({ ...input, offset: first.nextOffset }), {
    representation: 'pptx_export', coordinateUnit: 'emu', nextOffset: null,
    items: [{ slide: 2, slideId: 'second', url: selectedUrl, title: 'Same title', tables: [table(90, 120)] }],
  });
  assert.deepEqual(second.offsets, [0, 1, 0]);

  // The same anchor pins the selection on both requests. For full pages
  // the offset is a slide count, even though each page contains two objects.
  const deckInput = { ...input, fields: null };
  const pageOne = await fixture().run(deckInput);
  assert.equal(pageOne.nextOffset, 1);
  assert.deepEqual(pageOne.slides.map(item => item.objectId), ['first']);
  const pageTwo = await fixture().run({ ...deckInput, offset: pageOne.nextOffset });
  assert.equal(pageTwo.nextOffset, null);
  assert.deepEqual(pageTwo.slides.map(item => item.objectId), ['second']);
  for (const [result, width] of [[pageOne, 75], [pageTwo, 120]]) {
    const [shape, frame] = result.slides[0].pageElements;
    assert.equal(shape.text, 'Same title');
    assert.equal(frame.exportId, '4');
    assert.deepEqual(frame.table.columnWidths, [width]);
    assert.equal(frame.table.rows[0][0].text, text);
  }

  const wrongFile = fixture({ wrongFile: true });
  await assert.rejects(wrongFile.run(input), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.equal(wrongFile.downloads(), 0);
  const wrongSlide = fixture();
  await assert.rejects(wrongSlide.run({ url: firstUrl, view: 'tables' }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  await assert.rejects(wrongSlide.run({ presentation_url: firstUrl }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.equal(wrongSlide.downloads(), 0);
  const changed = fixture({ changeOrder: true });
  await assert.rejects(changed.run(input), { code: 'EDITORS_EXPORT_UNVERIFIED', stage: 'document_read' });
  assert.equal(changed.downloads(), 1);

  const flatInput = { ...input, view: 'table-cells' };
  const flattened = fixture();
  const flatPage = await flattened.run(flatInput);
  const flatTable = (slideNumber, slideObjectId) => ({
    rowCount: 1, columnCount: 1, slideNumber, slideObjectId,
    cells: [{ rowNumber: 1, columnNumber: 1, text }],
  });
  assert.deepEqual(flatPage, { representation: 'pptx_export',
    presentationId: 'synthetic_deck_1234', presentation_url: presentationUrl, title: 'Synthetic slide deck',
    tables: [flatTable(1, 'first')], nextOffset: 1 });
  assert.equal(flattened.downloads(), 1);
  assert.deepEqual(flattened.offsets, [0, 1, 0]);
  assert.deepEqual(await fixture().run({ ...flatInput, offset: flatPage.nextOffset }), {
    ...flatPage, tables: [flatTable(2, 'second')], nextOffset: null,
  });
  await assert.rejects(fixture({ changeOrder: true }).run(flatInput),
    { code: 'EDITORS_EXPORT_UNVERIFIED', stage: 'document_read' });

  // One 2x2 merge inside a larger grid leaves an empty ordinary cell to
  // its right and a nonempty one immediately below that cell.
  const tableXml = '<a:tbl><a:tblGrid><a:gridCol/><a:gridCol/><a:gridCol/></a:tblGrid>'
    + '<a:tr><a:tc gridSpan="2" rowSpan="2"><a:txBody><a:p><a:r><a:t>Объединено 🧪</a:t></a:r></a:p></a:txBody></a:tc>'
    + '<a:tc hMerge="1" rowSpan="2"/><a:tc/></a:tr>'
    + '<a:tr><a:tc vMerge="1" gridSpan="2"/><a:tc hMerge="1" vMerge="1"/>'
    + '<a:tc><a:txBody><a:p><a:r><a:t>R2C3</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>';
  const mergedSlide = slide(-15, 75, '').replace(/<a:tbl>.*<\/a:tbl>/u, tableXml);
  const mergedDeck = await fixture({ bytes: deckBytes('Second slide', mergedSlide) }).run(flatInput);
  assert.deepEqual(mergedDeck.tables[0], {
    rowCount: 2, columnCount: 3, slideNumber: 1, slideObjectId: 'first',
    cells: [
      { rowNumber: 1, columnNumber: 1, text: 'Объединено 🧪' },
      { rowNumber: 1, columnNumber: 3, text: '' },
      { rowNumber: 2, columnNumber: 3, text: 'R2C3' },
    ],
  });
  assert.equal(mergedDeck.tables[1].cells[0].text, 'Second slide');
  assert.equal(mergedDeck.nextOffset, null);

  const mergedText = 'я'.repeat(2800);
  const rightText = 'R'.repeat(5600);
  const bottomText = '🧪'.repeat(1500);
  const largeTable = tableXml.replace('Объединено 🧪', mergedText).replace('R2C3', bottomText)
    .replace('<a:tc/></a:tr>', `<a:tc><a:txBody><a:p><a:r><a:t>${rightText}</a:t></a:r></a:p></a:txBody></a:tc></a:tr>`);
  const largeSlide = slide(-15, 75, '').replace(/<a:tbl>.*<\/a:tbl>/u, largeTable);
  const largeDeck = deckBytes('Second slide', largeSlide);
  const firstFragmentHost = fixture({ bytes: largeDeck });
  const firstFragment = await firstFragmentHost.run(flatInput);
  assert.equal(firstFragment.nextOffset, 0);
  assert.equal(firstFragment.nextCellOffset, 2);
  assert.equal(firstFragmentHost.downloads(), 1);
  assert.ok(Buffer.byteLength(JSON.stringify(firstFragment.tables)) <= 14_000);
  assert.deepEqual(firstFragment.tables, [{
    slideNumber: 1, slideObjectId: 'first', rowCount: 2, columnCount: 3, cellOffset: 0,
    cells: [
      { rowNumber: 1, columnNumber: 1, text: mergedText },
      { rowNumber: 1, columnNumber: 3, text: rightText },
    ],
  }]);

  const remainingHost = fixture({ bytes: largeDeck });
  const remaining = await remainingHost.run({ ...flatInput, offset: firstFragment.nextOffset, cellOffset: firstFragment.nextCellOffset });
  assert.equal(remaining.nextOffset, null);
  assert.equal(remaining.nextCellOffset, undefined);
  assert.equal(remainingHost.downloads(), 1);
  assert.deepEqual(remaining.tables, [{
    slideNumber: 1, slideObjectId: 'first', rowCount: 2, columnCount: 3, cellOffset: 2,
    cells: [{ rowNumber: 2, columnNumber: 3, text: bottomText }],
  }, {
    slideNumber: 2, slideObjectId: 'second', rowCount: 1, columnCount: 1,
    cells: [{ rowNumber: 1, columnNumber: 1, text: 'Second slide' }],
  }]);
  for (const cursor of [{ offset: 0, cellOffset: 3 }, { offset: 2, cellOffset: 1 }]) {
    await assert.rejects(fixture({ bytes: largeDeck }).run({ ...flatInput, ...cursor }), { code: 'EDITORS_RANGE_INVALID' });
  }
  const hugeFirstCell = deckBytes('Other', slide(-15, 75, 'x'.repeat(14_001)));
  await assert.rejects(fixture({ bytes: hugeFirstCell }).run(flatInput), { code: 'EDITORS_RESULT_TOO_LARGE' });

  const outlineCommand = 'read-presentation-outline';
  const outlineInput = { presentation_url: input.presentation_url };
  const parseOutline = spec => parseCommand([outlineCommand, '--spec', JSON.stringify(spec)]);
  assert.deepEqual(parseOutline(outlineInput), { operation: command, spec: { ...parse(input), view: 'deckOutline' } });
  assert.deepEqual(parseOutline({ presentation_url: 'synthetic_deck_1234', offset: 1 }), {
    operation: command, spec: { kind: 'presentation', id: 'synthetic_deck_1234', url: presentationUrl,
      view: 'deckOutline', includeSlideIds: true, offset: 1 },
  });
  for (const invalid of [{}, { presentation_url: null }, { ...outlineInput, url: presentationUrl },
    { ...outlineInput, presentation_id: 'synthetic_deck_1234' }, { ...outlineInput, slide_object_id: 'second' },
    { ...outlineInput, view: 'tables' }, { ...outlineInput, offset: -1 }]) {
    assert.throws(() => parseOutline(invalid), { code: 'EDITORS_SPEC_INVALID' });
  }
  assert.throws(() => parseOutline({ presentation_url: selectedUrl + '&slide=id.first' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parseOutline({ presentation_url: 'https://docs.google.com/document/d/synthetic_doc_1234/edit' }),
    { code: 'EDITORS_TARGET_INVALID' });

  const adapter = pathToFileURL(join(directory, 'stock-presentation-outline.mjs'));
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ORDERED_ITEMS', 'SCROLLPORT_MATCH'];
  await writeFile(adapter, markers.map(name =>
    visualHostMarker(name)).join('\n') + `
    let run;
    export function useFixture(value) { run = value; }
    export function runVisualSession({ operation, args }) { return run(operation, args); }
  `);
  const host = await import(adapter);
  const packageRoot = join(directory, 'stock-presentation-package');
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  for (const file of artifact.files) {
    const target = join(packageRoot, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, Buffer.from(file.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(packageRoot, 'trelio-google-editors.mjs')).href);
  const runConnector = async (nativeCommand, browser, spec) => {
    host.useFixture(browser.perform);
    return runPackaged([nativeCommand, '--spec', JSON.stringify(spec)], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: adapter.href,
    });
  };
  const runOutline = (browser, spec) => runConnector(outlineCommand, browser, spec);
  const presentationId = 'synthetic_deck_1234';
  const expectedText = 'Same title\n' + text;
  const targets = [
    { slideNumber: 1, objectId: 'first', url: firstUrl },
    { slideNumber: 2, objectId: 'second', url: selectedUrl },
  ].map(item => ({ ...item, title: 'Same title', pageElementCount: 2, tableCount: 1 }));
  const expectedOutline = { schemaVersion: 1, state: 'ready', representation: 'pptx_export', nextOffset: 1,
    presentationId, presentation_url: presentationUrl, title: 'Synthetic slide deck',
    slides: [{ ...targets[0], text: expectedText }] };
  const continuedOutline = { ...expectedOutline, nextOffset: null, slides: [{ ...targets[1], text: expectedText }] };
  const pinnedOutline = fixture();
  assert.deepEqual(await runOutline(pinnedOutline, outlineInput), expectedOutline);
  assert.equal(pinnedOutline.downloads(), 1);
  assert.deepEqual(pinnedOutline.offsets, [0, 1, 0]);
  assert.deepEqual(pinnedOutline.navigated, [input.presentation_url]);
  const rawIdOutline = fixture();
  assert.deepEqual(await runOutline(rawIdOutline, { presentation_url: presentationId, offset: expectedOutline.nextOffset }),
    continuedOutline);
  assert.deepEqual(rawIdOutline.navigated, [presentationUrl]);
  assert.deepEqual(rawIdOutline.offsets, [0, 1, 0]);
  const movedSelection = fixture();
  const movedResult = await runOutline(movedSelection, { presentation_url: firstUrl });
  assert.equal(movedResult.code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(movedSelection.downloads(), 0);
  const changedOutline = await runOutline(fixture({ changeOrder: true }), outlineInput);
  assert.equal(changedOutline.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(changedOutline.slides, undefined);

  const deepView = fixture({ virtualized: true });
  assert.deepEqual(await runOutline(deepView, outlineInput), expectedOutline);
  assert.deepEqual(deepView.wheels, [-120, 130, 70, -80]);
  assert.deepEqual(deepView.navigated, [input.presentation_url]);
  assert.equal(deepView.downloads(), 2);

  const prefixView = fixture({ virtualized: true, selectedReference: firstUrl });
  assert.deepEqual(await runOutline(prefixView, { presentation_url: firstUrl, offset: 1 }), continuedOutline);
  assert.deepEqual(prefixView.wheels, [130, 70, -200]);
  assert.equal(prefixView.downloads(), 2);

  const movedDuringScroll = fixture({ virtualized: true, moveSelection: true });
  assert.equal((await runOutline(movedDuringScroll, outlineInput)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(movedDuringScroll.wheels, [-120]);
  assert.equal(movedDuringScroll.downloads(), 1);

  const reordered = fixture({ virtualized: true, reorderAfterHydration: true });
  const mismatched = await runOutline(reordered, outlineInput);
  assert.equal(mismatched.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(mismatched.slides, undefined);

  const textCommand = 'read-presentation-text';
  const runText = (browser, spec) => runConnector(textCommand, browser, spec);
  // An individual body that cannot fit even on an empty page still has
  // useful outline metadata. The full-text operation cannot omit that body.
  const oversized = deckBytes(text.repeat(2));
  assert.deepEqual(await runOutline(fixture({ bytes: oversized, title: 'Unconfirmed' }), input), {
    ...expectedOutline, title: null, slides: [targets[0]],
  });
  assert.deepEqual(await runOutline(fixture({ bytes: oversized }), { ...input, offset: 1 }), {
    ...continuedOutline, slides: [targets[1]],
  });
  assert.equal((await runText(fixture({ bytes: oversized }), input)).code, 'EDITORS_RESULT_TOO_LARGE');
  const parseText = spec => parseCommand([textCommand, '--spec', JSON.stringify(spec)]);
  for (const invalid of [{}, { presentation_url: null }, { presentation_id: [] }, { ...input, offset: -1 },
    { ...input, presentation_id: 'synthetic_other_deck' }, { ...input, slide_object_id: 'second' },
    { ...input, includeSlideIds: null }, { ...input, includeSlideIds: 'false' }]) {
    assert.throws(() => parseText(invalid), /^Error: EDITORS_(?:SPEC|TARGET)_INVALID$/u);
  }
  const both = fixture();
  const firstText = await runText(both, { ...input, presentation_id: presentationId });
  assert.deepEqual(firstText, { schemaVersion: 1, state: 'ready', representation: 'pptx_export',
    presentationId, presentation_url: presentationUrl, title: 'Synthetic slide deck',
    slides: [{ objectId: 'first', slideNumber: 1, text: expectedText }], nextOffset: 1 });
  assert.deepEqual(both.navigated, [input.presentation_url]);
  const raw = fixture();
  assert.deepEqual(await runText(raw, { presentation_id: presentationId, offset: firstText.nextOffset }),
    { ...firstText, slides: [{ objectId: 'second', slideNumber: 2, text: expectedText }], nextOffset: null });
  assert.deepEqual(raw.navigated, [presentationUrl]);
  assert.equal((await runText(fixture({ changeOrder: true }), input)).code, 'EDITORS_EXPORT_UNVERIFIED');

  // A verified slide URL still pins the source during export. The PPTX
  // supplies the full deck, even when the viewer cannot expose its strip.
  const positions = { ...input, includeSlideIds: false };
  const withoutStrip = fixture({ virtualized: true });
  assert.deepEqual(await runText(withoutStrip, positions), {
    ...firstText, slides: [{ slideNumber: 1, text: expectedText }],
  });
  assert.deepEqual(withoutStrip.navigated, [input.presentation_url]);
  assert.deepEqual(withoutStrip.offsets, []);
  assert.deepEqual(withoutStrip.wheels, []);
  assert.equal(withoutStrip.downloads(), 1);
  assert.deepEqual(await runText(fixture({ virtualized: true }), { ...positions, offset: firstText.nextOffset }),
    { ...firstText, slides: [{ slideNumber: 2, text: expectedText }], nextOffset: null });
  const wrongPinnedSlide = fixture({ selectedReference: firstUrl });
  assert.equal((await runText(wrongPinnedSlide, positions)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(wrongPinnedSlide.downloads(), 0);
  assert.equal((await runText(fixture({ bytes: oversized }), positions)).code, 'EDITORS_RESULT_TOO_LARGE');
  const repeatedPart = fixture({ bytes: deckBytes(text, undefined, 'slide2.xml') });
  assert.equal((await runText(repeatedPart, positions)).code, 'EDITORS_OFFICE_EXPORT_INVALID');

  function viewerNavigation(pinned, fault) {
    const base = fixture(), keys = [], visits = [], observedAfterKey = [];
    const readOnly = 'Только просмотр. Режим';
    const original = pinned.replace('?resourcekey=0-tables', '');
    let reference = original, serial = 0, checkedFrame, stripReads = 0;
    const edgeReads = [], exportSelections = [];
    async function perform(op, args) {
      const sessionId = fault === 'other-session' && keys.length ? 'other-viewer' : 'connector-slides';
      if (op === 'navigate') {
        assert.equal(args.url, pinned, 'both entry and restoration retain the complete authorized URL');
        if (visits.length) assert.equal(observedAfterKey[keys.length], reference,
          'restoration requires an observation of the current selection after the last key');
        visits.push(args.url);
        reference = original;
        return { state: 'ready', sessionId, documentReference: reference };
      }
      const documentReference = fault === 'other-file' && keys.length
        ? `${presentationUrl.replace('synthetic_deck_1234', 'different_deck_1234')}#slide=id.first` : reference;
      const frame = { state: 'ready', sessionId, documentReference, frameId: 'viewer-' + ++serial,
        scanLimited: false, nextControlsOffset: null, nextOffset: null, controls: [], text: '' };
      if (op === 'read-text') {
        checkedFrame = undefined;
        if (args.readOrderedItems) {
          if (fault === 'prefix-reordered') return { ...frame, orderedItems: { ids: ['second'], total: 1,
            selectedId: 'second', offset: 0, orderSha256: 'a'.repeat(64) } };
          return frame;
        }
        if (args.controlMatch) {
          assert.equal(args.controlMatch.role, 'scrollport');
          stripReads++;
          if (fault === 'unavailable-strip') return { state: 'error', sessionId, reason: 'operation_failed' };
          if (fault === 'incomplete-strip') return { ...frame, scanLimited: true };
          return frame;
        }
        if (args.controlQuery === readOnly) {
          assert.ok(stripReads > 0);
          const editable = fault === 'editable' || fault === 'changed-mode' && keys.length > 0;
          const control = editable ? { role: 'button', label: 'Редактирование. Режим' }
            : fault === 'wrong-role' ? { role: 'link', label: readOnly }
            : { role: 'button', label: readOnly };
          checkedFrame = control.role === 'button' && control.label === readOnly ? frame.frameId : undefined;
          observedAfterKey[keys.length] = reference;
          if (keys.length === 3 || keys.length === 6) edgeReads.push({ at: keys.length, reference });
          return { ...frame, controls: [{ ...control, x: 8, y: 1 }] };
        }
      }
      if (op === 'key') {
        assert.ok(checkedFrame && args.frameId === checkedFrame, 'each key requires the latest verified viewer control');
        assert.equal(observedAfterKey[keys.length], reference, 'read the selection after the previous input');
        checkedFrame = undefined;
        keys.push(args.key);
        const changedOrder = fault === 'reorder' && exportSelections.length;
        if (args.key === 'Home') reference = changedOrder ? selectedUrl : firstUrl;
        else {
          assert.equal(args.key, 'ArrowDown');
          if (fault === 'extra-slide' && exportSelections.length && reference === selectedUrl) reference = `${presentationUrl}#slide=id.third`;
          else if (fault !== 'early-edge') reference = changedOrder ? firstUrl : selectedUrl;
          if (fault === 'lost-reply') return { state: 'error', reason: 'operation_failed', sessionId };
        }
        // Acknowledgement deliberately carries the old anchor. Only a
        // subsequent observation can establish where the viewer moved.
        return frame;
      }
      assert.notEqual(op, 'scroll', 'no scroll target was attested');
      if (op === 'download-attachment') {
        exportSelections.push({ afterKeys: keys.length, reference });
        if (fault === 'quota') return { state: 'error', sessionId, reason: 'attachment_limit_reached' };
      }
      const result = await base.perform(op, args);
      return { ...result, sessionId, documentReference };
    }
    return { perform, keys, visits, edgeReads, exportSelections, selected: () => reference, downloads: base.downloads };
  }
  const viewerFirst = input.presentation_url.replace('#slide=id.second', '#slide=id.first');
  for (const [run, wanted] of [[runText, firstText], [runOutline, expectedOutline]]) {
    const viewer = viewerNavigation(viewerFirst);
    assert.deepEqual(await run(viewer, { presentation_url: viewerFirst }), wanted);
    assert.deepEqual(viewer.keys, ['Home', 'ArrowDown', 'ArrowDown', 'Home', 'ArrowDown', 'ArrowDown']);
    for (const at of [3, 6]) assert.ok(viewer.edgeReads.some(read => read.at === at && read.reference === selectedUrl),
      'a fresh read proves the last ArrowDown stayed on the last slide on both sides of the export');
    assert.deepEqual(viewer.exportSelections, [{ afterKeys: 3, reference: firstUrl }]);
    assert.deepEqual(viewer.visits, [viewerFirst, viewerFirst, viewerFirst]);
    assert.equal(viewer.downloads(), 1);
  }
  for (const [fault, code] of [
    ['editable', 'EDITORS_UI_UNSUPPORTED'], ['wrong-role', 'EDITORS_UI_UNSUPPORTED'],
    ['unavailable-strip', 'EDITORS_BROWSER_UNAVAILABLE'], ['incomplete-strip', 'EDITORS_UI_UNSUPPORTED'],
  ]) {
    const viewer = viewerNavigation(input.presentation_url, fault);
    const result = await runText(viewer, input);
    assert.equal(result.code, code, fault);
    assert.equal(result.slides, undefined);
    assert.deepEqual(viewer.keys, []);
    assert.deepEqual(viewer.exportSelections, []);
  }
  const quota = viewerNavigation(viewerFirst, 'quota');
  const noExport = await runText(quota, { presentation_url: viewerFirst });
  assert.equal(noExport.code, 'EDITORS_BROWSER_UNAVAILABLE');
  assert.equal(noExport.slides, undefined);
  assert.deepEqual(quota.exportSelections, [{ afterKeys: 3, reference: firstUrl }]);
  assert.deepEqual(quota.keys, ['Home', 'ArrowDown', 'ArrowDown']);
  const reorderedViewer = viewerNavigation(viewerFirst, 'reorder');
  const changedAtExport = await runOutline(reorderedViewer, { presentation_url: viewerFirst });
  assert.equal(changedAtExport.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(changedAtExport.slides, undefined);
  assert.deepEqual(reorderedViewer.exportSelections, [{ afterKeys: 3, reference: firstUrl }]);
  assert.equal(reorderedViewer.selected(), firstUrl);
  const lostReply = viewerNavigation(viewerFirst, 'lost-reply');
  const uncertainKey = await runText(lostReply, { presentation_url: viewerFirst });
  assert.equal(uncertainKey.code, 'EDITORS_BROWSER_UNAVAILABLE');
  assert.equal(uncertainKey.slides, undefined);
  assert.deepEqual(lostReply.keys, ['Home', 'ArrowDown']);
  assert.deepEqual(lostReply.visits, [viewerFirst, viewerFirst], 'read the changed selection before restoring it');
  assert.deepEqual(lostReply.exportSelections, []);
  const knownPrefix = viewerNavigation(input.presentation_url, 'prefix-reordered');
  const shortOrder = await runText(knownPrefix, input);
  assert.equal(shortOrder.code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal(shortOrder.slides, undefined);
  assert.deepEqual(knownPrefix.keys, [], 'an initially usable orderedItems stays on the native filmstrip path');
  assert.equal(knownPrefix.downloads(), 1);
  for (const [fault, code, keys] of [
    ['early-edge', 'EDITORS_EXPORT_UNVERIFIED', ['Home', 'ArrowDown']],
    ['extra-slide', 'EDITORS_EXPORT_UNVERIFIED', ['Home', 'ArrowDown', 'ArrowDown', 'Home', 'ArrowDown', 'ArrowDown']],
    ['changed-mode', 'EDITORS_UI_UNSUPPORTED', ['Home']],
    ['other-session', 'EDITORS_SESSION_CHANGED', ['Home']],
    ['other-file', 'EDITORS_TARGET_UNVERIFIED', ['Home']],
  ]) {
    const viewer = viewerNavigation(input.presentation_url, fault);
    const result = await runOutline(viewer, input);
    assert.equal(result.code, code, fault);
    assert.equal(result.slides, undefined);
    assert.deepEqual(viewer.keys, keys, fault);
    if (fault === 'other-session' || fault === 'other-file') {
      assert.deepEqual(viewer.visits, [input.presentation_url], 'never restore into a different session or file');
    } else if (['early-edge', 'extra-slide'].includes(fault)) {
      assert.deepEqual(viewer.visits, [input.presentation_url, input.presentation_url],
        'a safe partial traversal restores the original anchor');
    }
  }
});

test('connector presentation fields return only projected evidence from the exact file and native filmstrip', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'presentation-fields-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const anchor = `${presentationUrl}#slide=id.second`;
  const shared = `${presentationUrl}?resourcekey=0-shared#slide=id.second`;
  const presentationId = 'synthetic_deck_1234';
  const fakeHost = join(directory, 'protected-host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ORDERED_ITEMS'];
  await writeFile(fakeHost, markers.map(name =>
    visualHostMarker(name)).join('\n')
    + '\nexport let runVisualSession; export function useBrowser(perform) { runVisualSession = perform; }');
  const url = pathToFileURL(fakeHost).href;
  const host = await import(url);
  const run = input => runEditors(['read-presentation-structure', '--spec', JSON.stringify(input)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: url,
  });
  host.useBrowser(() => assert.fail('unsupported selectors must fail before Chromium'));
  for (const fields of ['revisionId', 'locale', 'slides', 'slides(title)', 'slides(pageElements(objectId))',
    'slides.slideProperties', 'slides(slideProperties(layoutObjectId))']) {
    assert.equal((await run({ presentation_id: presentationId, fields })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal((await run({ presentation_id: presentationId, fields: '' })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal((await run({ presentation_id: 'unrelated_deck_123', presentation_url: shared })).code,
    'EDITORS_TARGET_INVALID');
  assert.equal((await run({ presentation_url: shared, fields: 'pageSize(width(unit),height,' })).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ presentation_id: 'unrelated_deck_123', presentation_url: shared, fields: 'title' })).code,
    'EDITORS_TARGET_INVALID');

  function fixture({ title = 'Roadmap – Google Slides', changedOrder = false, foreignFile = false, foreignSelection = false,
    showFirst = '0', duplicatePart = false, missingPosition = false, firstBackground, secondBackground } = {}) {
    const calls = [], orderedOffsets = [];
    let page = 'editor', serial = 0, downloads = 0;
    const identity = { state: 'ready', sessionId: 'native-presentation-fields', kind: 'trelio.browser-text/v1',
      documentReference: foreignFile ? anchor.replace(presentationId, 'unrelated_deck_123') : anchor };
    async function perform({ operation, args, referenceRoutes }) {
      calls.push(operation);
      if (operation === 'navigate') {
        assert.ok([shared, presentationUrl].includes(args.url));
        return { ...identity, title };
      }
      if (operation === 'read-text') {
        const frameId = 'field-frame-' + ++serial;
        if (args.readOrderedItems) {
          assert.ok(referenceRoutes.some(route => route.selector?.name === 'slide' && route.orderedItems));
          orderedOffsets.push(args.offset);
          const ids = foreignSelection ? ['native-first', 'not-the-selection'] : ['native-first', 'second'];
          return { ...identity, title: '', text: '', controls: [], frameId, nextOffset: args.offset === 0 ? 1 : null,
            orderedItems: { ids: [ids[args.offset]], total: 2, offset: args.offset, selectedId: 'second',
              orderSha256: (changedOrder && downloads ? 'b' : 'a').repeat(64) } };
        }
        assert.equal(args.readGoogleSlideMap, undefined);
        const label = { editor: 'Файл', file: 'Скачать ►', download: 'Microsoft PowerPoint (.ppt x )' }[page];
        return { ...identity, title, frameId, controls: [{ role: 'menuitem', label, x: 1, y: 1 }],
          scanLimited: false, nextControlsOffset: null };
      }
      assert.equal(args.frameId, 'field-frame-' + serial);
      if (operation === 'click') {
        assert.notEqual(page, 'download');
        page = { editor: 'file', file: 'download' }[page];
        return identity;
      }
      assert.equal(operation, 'download-attachment');
      assert.equal(page, 'download');
      page = 'editor';
      const filePath = join(directory, 'fields-' + ++downloads + '.pptx');
      const slide = (show, background) => `<p:sld${show}><p:cSld>`
        + (background ? `<p:bg><p:bgPr>${background}</p:bgPr></p:bg>` : '')
        + '</p:cSld></p:sld>';
      const bytes = fixtureArchive({
        'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="first"/>'
          + (missingPosition ? '' : '<p:sldId r:id="second"/>')
          + '</p:sldIdLst><p:sldSz cx="10160001" cy="5555555"/></p:presentation>',
        'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="first" Type="ooxml/slide" Target="slides/slide2.xml"/>'
          + `<Relationship Id="second" Type="ooxml/slide" Target="slides/slide${duplicatePart ? 2 : 1}.xml"/></Relationships>`,
        'ppt/slides/slide2.xml': slide(` show="${showFirst}"`, firstBackground),
        'ppt/slides/slide1.xml': slide('', secondBackground),
        // Visibility and direct background projections must not follow an
        // unrelated layout link, even when the slide declares no background.
        'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="layout" Type="ooxml/slideLayout"'
          + ' Target="https://example.invalid/blocked.xml" TargetMode="External"/></Relationships>',
      });
      await writeFile(filePath, bytes);
      return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
        expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex'),
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    }
    host.useBrowser(perform);
    return { calls, orderedOffsets, get downloads() { return downloads; } };
  }

  const brief = fixture();
  assert.deepEqual(await run({ presentation_id: presentationId, fields: 'title,presentationId' }),
    { schemaVersion: 1, state: 'ready', title: 'Roadmap', presentationId });
  assert.deepEqual(brief.orderedOffsets, []);
  assert.equal(brief.downloads, 0);
  const ids = fixture();
  assert.deepEqual(await run({ presentation_url: shared, fields: 'slides.objectId' }),
    { schemaVersion: 1, state: 'ready', slides: [{ objectId: 'native-first' }, { objectId: 'second' }] });
  assert.deepEqual(ids.orderedOffsets, [0, 1]);
  assert.equal(ids.downloads, 0);
  const skipInput = { presentation_url: shared, fields: 'slides(objectId,slideProperties/isSkipped)' };
  const skip = fixture();
  assert.deepEqual(await run(skipInput), { schemaVersion: 1, state: 'ready', slides: [
    { objectId: 'native-first', slideProperties: { isSkipped: true } },
    { objectId: 'second', slideProperties: { isSkipped: false } },
  ] });
  assert.deepEqual(skip.orderedOffsets, [0, 1, 0]);
  assert.equal(skip.downloads, 1);
  fixture({ showFirst: 'unrecognized' });
  assert.equal((await run(skipInput)).code, 'EDITORS_EXPORT_UNVERIFIED');
  fixture({ duplicatePart: true });
  assert.equal((await run(skipInput)).code, 'EDITORS_OFFICE_EXPORT_INVALID');
  fixture({ missingPosition: true });
  assert.equal((await run(skipInput)).code, 'EDITORS_EXPORT_UNVERIFIED');
  const exact = { presentation_id: presentationId, presentation_url: shared, offset: 1,
    fields: 'pageSize(width(unit),height/magnitude),slides(objectId,pageType,slideProperties(isSkipped)),slides/objectId' };
  const combined = fixture();
  assert.deepEqual(await run(exact), { schemaVersion: 1, state: 'ready',
    pageSize: { width: { unit: 'EMU' }, height: { magnitude: 5555555 } },
    slides: [{ objectId: 'second', pageType: 'SLIDE', slideProperties: { isSkipped: false } }] });
  assert.deepEqual(combined.orderedOffsets, [0, 1, 0]);
  assert.equal(combined.downloads, 1);
  fixture({ changedOrder: true });
  assert.equal((await run(exact)).code, 'EDITORS_EXPORT_UNVERIFIED');
  const wrongFile = fixture({ foreignFile: true });
  assert.equal((await run(exact)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(wrongFile.downloads, 0);
  const wrongSlide = fixture({ foreignSelection: true });
  assert.equal((await run(exact)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(wrongSlide.downloads, 0);
  const unknownTitle = fixture({ title: 'Roadmap – Google Presentaciones' });
  assert.equal((await run({ presentation_id: presentationId, fields: 'title' })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(unknownTitle.downloads, 0);

  const solid = '<a:solidFill><a:srgbClr val="1234AB"/></a:solidFill>';
  const noFill = '<a:noFill/>';
  const backgroundInput = { presentation_url: shared, fields: 'slides(objectId,pageProperties(pageBackgroundFill))' };
  const direct = fixture({ firstBackground: solid, secondBackground: noFill });
  assert.deepEqual(await run(backgroundInput), { schemaVersion: 1, state: 'ready', slides: [
    { objectId: 'native-first', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED',
      solidFill: { color: { rgbColor: { red: 18 / 255, green: 52 / 255, blue: 171 / 255 } }, alpha: 1 } } } },
    { objectId: 'second', pageProperties: { pageBackgroundFill: { propertyState: 'NOT_RENDERED' } } },
  ] });
  assert.deepEqual(direct.orderedOffsets, [0, 1, 0]);
  assert.equal(direct.downloads, 1);
  fixture({ secondBackground: solid });
  assert.deepEqual(await run({ ...backgroundInput,
    fields: 'slides(objectId,slideProperties/isSkipped,pageProperties/pageBackgroundFill/solidFill/color/rgbColor/red)' }), {
    schemaVersion: 1, state: 'ready', slides: [
      { objectId: 'native-first', slideProperties: { isSkipped: true } },
      { objectId: 'second', slideProperties: { isSkipped: false },
        pageProperties: { pageBackgroundFill: { solidFill: { color: { rgbColor: { red: 18 / 255 } } } } } },
    ],
  });
  const colorWith = transform => `<a:solidFill><a:srgbClr val="1234AB">${transform}</a:srgbClr></a:solidFill>`;
  fixture({ firstBackground: colorWith('<a:alpha val="65000"/>'), secondBackground: colorWith('<a:alpha val="0"/>') });
  assert.deepEqual(await run(backgroundInput), { schemaVersion: 1, state: 'ready', slides: [
    { objectId: 'native-first', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED',
      solidFill: { color: { rgbColor: { red: 18 / 255, green: 52 / 255, blue: 171 / 255 } }, alpha: 0.65 } } } },
    { objectId: 'second', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED',
      solidFill: { color: { rgbColor: { red: 18 / 255, green: 52 / 255, blue: 171 / 255 } }, alpha: 0 } } } },
  ] });
  const transformed = colorWith('<a:alpha val="65000"/><a:tint val="50000"/>');
  fixture({ firstBackground: transformed, secondBackground: noFill });
  assert.equal((await run(backgroundInput)).code, 'EDITORS_UI_UNSUPPORTED');
  const stateOnly = { ...backgroundInput, fields: 'slides(objectId,pageProperties/pageBackgroundFill/propertyState)' };
  const themed = '<a:solidFill><a:schemeClr val="accent1"/></a:solidFill>';
  const picture = '<a:blipFill><a:blip r:embed="image"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>';
  fixture({ firstBackground: picture, secondBackground: solid });
  assert.deepEqual(await run(backgroundInput), { schemaVersion: 1, state: 'ready', slides: [
    { objectId: 'native-first', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED' } } },
    { objectId: 'second', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED',
      solidFill: { color: { rgbColor: { red: 18 / 255, green: 52 / 255, blue: 171 / 255 } }, alpha: 1 } } } },
  ] });
  fixture({ firstBackground: picture, secondBackground: solid });
  assert.deepEqual(await run({ ...backgroundInput,
    fields: 'slides(objectId,pageProperties/pageBackgroundFill/solidFill/color/rgbColor/red)' }), {
    schemaVersion: 1, state: 'ready', slides: [
      { objectId: 'native-first' },
      { objectId: 'second', pageProperties: { pageBackgroundFill: { solidFill: { color: { rgbColor: { red: 18 / 255 } } } } } },
    ],
  });
  for (const firstBackground of [themed, transformed]) {
    fixture({ firstBackground, secondBackground: picture });
    assert.deepEqual(await run(stateOnly), { schemaVersion: 1, state: 'ready', slides: [
      { objectId: 'native-first', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED' } } },
      { objectId: 'second', pageProperties: { pageBackgroundFill: { propertyState: 'RENDERED' } } },
    ] });
    assert.equal((await run(backgroundInput)).code, 'EDITORS_UI_UNSUPPORTED');
  }
  fixture({ firstBackground: '<a:unknownFill/>', secondBackground: picture });
  assert.equal((await run(stateOnly)).code, 'EDITORS_UI_UNSUPPORTED');
  fixture({ firstBackground: colorWith('<a:alpha val="100001"/>'), secondBackground: noFill });
  assert.equal((await run(backgroundInput)).code, 'EDITORS_UI_UNSUPPORTED');
  fixture({ firstBackground: transformed, secondBackground: noFill });
  assert.deepEqual(await run({ ...backgroundInput, offset: 1 }), { schemaVersion: 1, state: 'ready', slides: [
    { objectId: 'second', pageProperties: { pageBackgroundFill: { propertyState: 'NOT_RENDERED' } } },
  ] });
  fixture({ firstBackground: solid, changedOrder: true });
  assert.equal((await run(backgroundInput)).code, 'EDITORS_EXPORT_UNVERIFIED');
});

test('the CLI gates exact Slides structure on the shared signed ordered reader', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-slide-capabilities-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const baseMarkers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE'];
  const run = async (label, capabilities, input, { command = 'read-presentation-structure', referenceVersion, guest = false } = {}) => {
    const file = join(directory, label + '.mjs');
    const source = `
      export const calls = [];
      export function runVisualSession({ operation, args, referenceRoutes, attachmentFilePolicy, externalNavigation }) {
        calls.push({ operation, args, referenceRoutes, attachmentFilePolicy, externalNavigation });
        const identity = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'slide-cli',
          documentReference: '${presentationUrl}#slide=id.second', title: '', text: '', controls: [],
          nextControlsOffset: null, scanLimited: false };
        if (operation === 'navigate' || operation === 'read-text' && !args.readGoogleSlideMap && !args.readOrderedItems) return identity;
        return { ...identity, state: 'error', reason: 'invalid_input' };
      }`;
    const markers = [...baseMarkers, ...capabilities].map(name =>
      visualHostMarker(name, name === 'DOCUMENT_REFERENCE' ? referenceVersion : undefined));
    await writeFile(file, markers.join('\n') + source);
    const module = pathToFileURL(file);
    const result = await runEditors([command, '--spec', JSON.stringify(input)], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: module.href,
      ...(guest && { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' }),
    });
    return { result, calls: (await import(module)).calls };
  };
  const exact = { url: presentationUrl, slideId: 'second', view: 'layout' };
  const ordered = await run('ordered', ['ORDERED_ITEMS', 'GOOGLE_SLIDE_MAP'], exact);
  assert.equal(ordered.result.code, 'EDITORS_BROWSER_UNAVAILABLE');
  assert.deepEqual(ordered.calls.at(-1).args, { readOrderedItems: true, offset: 0 });
  assert.ok(ordered.calls.every(call => !call.args.readGoogleSlideMap));
  const slideRoute = ordered.calls.at(-1).referenceRoutes.find(route => route.selector?.name === 'slide');
  assert.deepEqual(slideRoute.orderedItems, {
    root: [{ id: 'filmstrip' }, { tag: 'svg', className: 'punch-filmstrip-thumbnails' }],
    item: { tag: 'g', className: 'punch-filmstrip-thumbnail' },
    number: { tag: 'text', className: 'punch-filmstrip-thumbnail-pagenumber' },
    selectedClass: 'punch-filmstrip-selected-thumbnail-pagenumber',
    idPath: [{ tag: 'g' }, { tag: 'svg' }, { tag: 'g' }, { tag: 'g' }],
    idPrefix: 'filmstrip-slide-', indexSeparator: '-',
  });
  assert.ok(ordered.calls.every(call => JSON.stringify(call.referenceRoutes) === JSON.stringify(ordered.calls[0].referenceRoutes)));

  const orderedOnly = await run('ordered-only', ['ORDERED_ITEMS'], exact);
  assert.deepEqual(orderedOnly.calls.at(-1).args, { readOrderedItems: true, offset: 0 });
  const declared = await run('declared-reference', ['ORDERED_ITEMS', 'ATTACHMENT_FILE',
    'PDF_FORM_DOWNLOAD', 'PREPARED_ATTACHMENT', 'LIST_FIELDS', 'EMBEDDED_BUTTON'], exact);
  assert.deepEqual(declared.calls.at(-1).args, { readOrderedItems: true, offset: 0 });
  const routes = new Map(declared.calls.at(-1).referenceRoutes.map(route => [route.prefix, route]));
  assert.deepEqual(routes.get('/presentation/d/').selector,
    { name: 'slide', source: 'fragment', target: 'fragment', prefix: 'id.', format: 'opaque', maxLength: 120 });
  assert.equal(routes.get('/document/d/').selector.name, 'tab');
  assert.equal(routes.get('/document/d/').listFields.rootPath.at(-1).role, 'list');
  assert.equal(routes.get('/document/d/').embeddedButtons.length, 3);
  assert.equal(routes.get('/spreadsheets/d/').selector.name, 'gid');
  assert.equal(routes.get('/spreadsheets/d/').pdfForm.redirectDomain, 'googleusercontent.com');
  assert.equal(declared.calls.at(-1).attachmentFilePolicy.preparation.path, '/auth_warmup');
  const guest = await run('guest-reference', ['ORDERED_ITEMS', 'ATTACHMENT_FILE', 'PREPARED_ATTACHMENT'],
    exact, { guest: true });
  assert.equal(guest.calls[0].operation, 'navigate');
  assert.equal(guest.calls[0].externalNavigation, false);
  assert.deepEqual(guest.calls[0].attachmentFilePolicy, { origins: [] });
  const numbered = await run('numbered-filmstrip', ['ORDERED_ITEMS', 'ORDERED_NUMBER'], exact);
  assert.deepEqual(numbered.calls.at(-1).referenceRoutes.find(route => route.selector?.name === 'slide').orderedItems,
    { ...slideRoute.orderedItems, orderByNumber: true });
  const singleSlide = { presentation_id: 'synthetic_deck_1234', slide_object_id: 'second' };
  const singleSlideLegacy = await run('connector-single-legacy', ['GOOGLE_SLIDE_MAP'], singleSlide);
  assert.equal(singleSlideLegacy.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(singleSlideLegacy.calls, []);
  const singleSlideWithoutNativeIds = await run('connector-single-no-map', [], singleSlide);
  assert.equal(singleSlideWithoutNativeIds.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(singleSlideWithoutNativeIds.calls, []);
  const outlineInput = { presentation_url: presentationUrl };
  const outlineLegacy = await run('outline-legacy', ['GOOGLE_SLIDE_MAP'], outlineInput, { command: 'read-presentation-outline' });
  assert.equal(outlineLegacy.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(outlineLegacy.calls, []);
  const outlineNoMap = await run('outline-no-map', [], outlineInput, { command: 'read-presentation-outline' });
  assert.equal(outlineNoMap.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(outlineNoMap.calls, []);
  const connectorTables = await run('connector-tables', ['ORDERED_ITEMS'], { presentation_url: presentationUrl });
  assert.deepEqual(connectorTables.calls.at(-1).args, { readOrderedItems: true, offset: 0 });
  const connectorWithoutNativeIds = await run('connector-tables-no-map', [], { presentation_url: presentationUrl });
  assert.equal(connectorWithoutNativeIds.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(connectorWithoutNativeIds.calls, []);
  const legacy = await run('v1-reference', ['ORDERED_ITEMS'], exact, { referenceVersion: 1 });
  assert.equal(legacy.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(legacy.calls, []);
  const unsupported = await run('unsupported', [], { url: presentationUrl, includeSlideIds: true });
  assert.equal(unsupported.result.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(unsupported.calls, []);
  const viewer = await run('viewer', [], { url: presentationUrl });
  assert.ok(viewer.calls.some(call => call.operation === 'navigate'));
  assert.ok(viewer.calls.every(call => !call.args.readOrderedItems && !call.args.readGoogleSlideMap));
});

test('a thumbnail downloads one native PNG with the exact slide pinned before and after the click', async t => {
  const url = `${presentationUrl}#slide=id.synthetic_slide`;
  const parse = spec => parseWorkflow('export-slide-thumbnail', JSON.stringify(spec));
  const id = new URL(presentationUrl).pathname.split('/')[3];
  const connector = { presentation_id: id, slide_object_id: 'synthetic_slide' };
  const expected = parse({ url });
  const medium = { ...expected, pngThumbnail: 800 };
  assert.deepEqual(parse(connector), medium);
  assert.deepEqual(parse({ presentation_url: id, slide_object_id: 'synthetic_slide' }), medium);
  assert.deepEqual(parse({ ...connector, presentation_url: url }), medium);
  assert.equal(parse({ ...connector, presentation_url: `${presentationUrl}?resourcekey=0-test` }).navigationUrl,
    `${presentationUrl}?resourcekey=0-test#slide=id.synthetic_slide`);
  assert.throws(() => parse({ url: presentationUrl }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parse({ url: `${url}&slide=id.second` }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parse({ ...connector, presentation_url: `${presentationUrl}#slide=id.second` }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parse({ ...connector, presentation_id: 'other_presentation_id', presentation_url: url }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parse({ ...connector, presentation_url: 'https://other.invalid/presentation/d/' + id + '/edit' }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parse({ ...connector, slide_object_id: 1 }), /EDITORS_SPEC_INVALID/u);
  const large = parse({ ...connector, thumbnail_size: 'LARGE' });
  assert.deepEqual(large, { ...expected, svgThumbnail: 1600 });
  for (const format of [{ format: 'slide_svg' }, { mime_type: 'image/svg+xml' }]) {
    assert.throws(() => parseWorkflow('export-file', JSON.stringify({ url, ...format })), /EDITORS_SPEC_INVALID/u);
  }
  assert.throws(() => parse({ ...connector, thumbnail_size: 'TINY' }), /EDITORS_SPEC_INVALID/u);
  let page = 'editor', slide = url, changeAfter = false, originalInstead = false, tooSmall = false;
  const downloads = [];
  const directory = await mkdtemp(join(tmpdir(), 'editor-incomplete-thumbnail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const attachments = join(directory, 'attachments');
  await mkdir(attachments, { mode: 0o700 });
  const shortFile = join(attachments, '755a7ff1-990f-4611-a30a-ee71c3762fc0.png');
  const shortBytes = Buffer.from('synthetic host PNG receipt');
  const undelivered = { filePath: shortFile, sizeBytes: shortBytes.length, expiresAt: Date.now() + 60_000,
    sha256: createHash('sha256').update(shortBytes).digest('hex') };
  async function perform(operation, args) {
    const frame = { state: 'ready', sessionId: 'native', documentReference: slide };
    if (operation === 'navigate') { assert.equal(args.url, url); return frame; }
    if (operation === 'read-text') {
      const label = { editor: 'Файл', file: 'Скачать ►' }[page];
      const controls = label ? [{ role: 'menuitem', label, x: 1, y: 1 }] : [
        { role: 'menuitem', label: 'Изображение P N G (текущий слайд)', x: 3, y: 1 },
        { role: 'menuitem', label: 'Масштабируемая графика SVG (текущий слайд)', x: 4, y: 1 },
      ];
      return { ...frame, frameId: 'slide-frame', nextControlsOffset: null, scanLimited: false,
        title: 'Доклад - Google Презентации', controls };
    }
    if (operation === 'click') { page = { editor: 'file', file: 'download' }[page]; return frame; }
    assert.equal(operation, 'download-attachment');
    const requested = args.pngThumbnail ?? args.svgThumbnail;
    assert.equal(args.x, args.svgThumbnail === undefined ? 3 : 4);
    downloads.push(requested);
    page = 'editor';
    if (changeAfter) slide = `${presentationUrl}#slide=id.second`;
    const file = { ...frame, kind: 'trelio.browser-file/v1', mimeType: 'image/png' };
    if (requested === undefined || originalInstead) return file;
    const edge = tooSmall ? requested - 1 : requested;
    return { ...file, kind: 'trelio.browser-png-file/v1', width: Math.round(edge * 9 / 16), height: edge,
      ...(tooSmall ? undelivered : {}) };
  }
  const run = spec => executeWorkflow('export-slide-thumbnail', spec, perform);
  const defaultThumbnail = await run(parse(connector));
  assert.equal(defaultThumbnail.kind, 'trelio.browser-png-file/v1');
  assert.deepEqual([defaultThumbnail.width, defaultThumbnail.height], [450, 800]);
  const small = parse({ url, thumbnail_size: 'SMALL' });
  const portrait = await run(small);
  assert.deepEqual([portrait.width, portrait.height], [113, 200]);
  assert.equal((await run(expected)).kind, 'trelio.browser-file/v1');
  const vector = await run(large);
  assert.equal(vector.mimeType, 'image/png');
  assert.deepEqual([vector.width, vector.height], [900, 1600]);
  assert.deepEqual(downloads, [800, 200, undefined, 1600]);
  await writeFile(shortFile, shortBytes, { mode: 0o600 });
  tooSmall = true;
  await assert.rejects(run(small), /EDITORS_EXPORT_UNAVAILABLE/u);
  await assert.rejects(readFile(shortFile), { code: 'ENOENT' });
  tooSmall = false;
  originalInstead = true;
  await assert.rejects(run(small), /EDITORS_EXPORT_UNVERIFIED/u);
  originalInstead = false;
  changeAfter = true;
  await assert.rejects(run(small), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(run(medium), /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(downloads, [800, 200, undefined, 1600, 200, 200, 200], 'a neighboring slide must never receive the export click');
});

test('the CLI admits thumbnail presets only on a capable host and forwards its file receipt intact', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-slide-thumbnail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const url = `${presentationUrl}#slide=id.second`;
  const sessionId = 'c3284524-c0cd-494b-be70-75cf83b2ff03';
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE'].map(name =>
    visualHostMarker(name)).join('\n');
  const receipt = { state: 'ready', reason: 'none', kind: 'trelio.browser-png-file/v1', mimeType: 'image/png',
    sessionId, filePath: join(directory, 'fixture.png'), width: 200, height: 113,
    sizeBytes: 120, expiresAt: 12345, sha256: 'a'.repeat(64), sourceSha256: 'b'.repeat(64) };
  const largeReceipt = { ...receipt, width: 1600, height: 900 };
  const nativeHost = `
    export const calls = [];
    let menu = 0;
    const identity = { state: 'ready', sessionId: ${JSON.stringify(sessionId)}, documentReference: ${JSON.stringify(url)} };
    export function runVisualSession({ operation, args }) {
      calls.push({ operation, args });
      if (operation === 'navigate') return identity;
      if (operation === 'read-text') return { ...identity, frameId: 'frame', scanLimited: false,
        nextControlsOffset: null, controls: menu === 2 ? [{ role: 'menuitem', label: 'PNG (current slide)', x: 2, y: 3 },
          { role: 'menuitem', label: 'SVG (current slide)', x: 4, y: 3 }]
          : [{ role: 'menuitem', label: ['File', 'Download ►'][menu], x: 2, y: 3 }] };
      if (operation === 'click') { menu++; return identity; }
      if (operation !== 'download-attachment') throw Error('unexpected operation');
      menu = 0;
      if (args.svgThumbnail === 1600) return ${JSON.stringify(largeReceipt)};
      return args.pngThumbnail === undefined ? { ...identity, kind: 'trelio.browser-file/v1', mimeType: 'image/png' }
        : ${JSON.stringify(receipt)};
    }
  `;
  const host = async (label, capability) => {
    const file = join(directory, label + '.mjs');
    await writeFile(file, markers + '\n' + capability + nativeHost);
    const module = pathToFileURL(file);
    const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: module.href };
    const run = input => runEditors(['export-slide-thumbnail', '--spec', JSON.stringify(input)], env);
    return { run, calls: (await import(module)).calls };
  };
  const old = await host('original-only', '');
  const small = { presentation_url: presentationUrl, slide_object_id: 'second', thumbnail_size: 'SMALL' };
  assert.equal((await old.run(small)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(old.calls, []);
  assert.equal((await old.run({ url })).kind, 'trelio.browser-file/v1');
  const current = await host('fit-png', "export const VISUAL_PNG_THUMBNAIL_API='trelio.visual-png-thumbnail/v1';\n");
  assert.deepEqual(await current.run(small), receipt);
  const downloads = current.calls.filter(call => call.operation === 'download-attachment');
  assert.deepEqual(downloads.map(call => call.args), [{ frameId: 'frame', x: 2, y: 3, pngThumbnail: 200 }]);
  const large = { ...small, thumbnail_size: 'LARGE' };
  const before = current.calls.length;
  assert.equal((await current.run(large)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.equal(current.calls.length, before);
  const svgHost = await host('fit-svg', ['SVG_THUMBNAIL', 'ATTACHMENT_FILE'].map(name =>
    visualHostMarker(name)).join('\n'));
  assert.deepEqual(await svgHost.run(large), largeReceipt);
  assert.deepEqual(svgHost.calls.filter(call => call.operation === 'download-attachment').map(call => call.args),
    [{ frameId: 'frame', x: 4, y: 3, svgThumbnail: 1600 }]);
});

test('PPTX slide size preserves custom dimensions and ignores unrelated surface sizes', () => {
  const readSize = content => exportedPresentationPageSize(fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:notesSz cx="6858000" cy="9144000"/>'
      + '<p:extLst><p:sldSz cx="11" cy="22"/></p:extLst>' + content + '</p:presentation>',
  }));
  assert.deepEqual(readSize('<p:sldSz cx="7874000" cy="12230000" type="custom"/>'), {
    width: { magnitude: 7874000, unit: 'EMU' }, height: { magnitude: 12230000, unit: 'EMU' },
  });
  assert.equal(readSize(''), null);
  for (const invalidSize of ['<p:sldSz cx="0" cy="100"/>', '<p:sldSz cx="100"/>',
    '<p:sldSz cx="100" cy="100"/><p:sldSz cx="200" cy="200"/>']) {
    assert.throws(() => readSize(invalidSize), /EDITORS_OFFICE_EXPORT_INVALID/u);
  }
});

test('PPTX text follows presentation order and never resolves external parts', () => {
  const files = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="3" r:id="summary"/><p:sldId id="2" r:id="agenda"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="agenda" Type="ooxml/slide" Target="slides/slide1.xml"/>'
      + '<Relationship Id="summary" Type="ooxml/slide" Target="/ppt/slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Agenda</a:t></a:r></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Summary &amp; </a:t></a:r><a:r><a:t>notes</a:t></a:r></a:p></p:sld>',
  };
  assert.equal(selectExportedSlideText(fixtureArchive(files)), 'Summary & notes\n\nAgenda');
  files['ppt/_rels/presentation.xml.rels'] = files['ppt/_rels/presentation.xml.rels'].replace(
    'Target="/ppt/slides/slide2.xml"', 'Target="https://example.test/slide2.xml" TargetMode="External"');
  assert.throws(() => selectExportedSlideText(fixtureArchive(files)), /EDITORS_OFFICE_EXPORT_INVALID/u);
});


test('Sheets does not confirm an error-shaped formula cache as a string value', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Types" r:id="main"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" '
      + 'Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1">'
      + '<c r="A1" t="str"><f>INDIRECT(B2)</f><v>#REF!</v></c>'
      + '<c r="B1" t="str"><f>&quot;#REF!&quot;</f><v>#REF!</v></c>'
      + '<c r="C1" t="inlineStr"><is><t>#REF!</t></is></c><c r="D1"><v>4</v></c>'
      + '</row></sheetData></worksheet>',
  });
  const read = (range, fields, paths, displayedRanges) =>
    [...exportedSheetCellRanges(archive, [{ sheet: 'Types', range }], {
      cellFields: new Set(fields), cellPaths: new Set(paths), displayedRanges,
    })].map(({ rangeIndex, sheet, range, ...cell }) => cell);
  const stringValue = ['effectiveValue.stringValue'];
  assert.throws(() => read('A1', ['effectiveValue'], stringValue), /EDITORS_EXPORT_UNVERIFIED/u);
  assert.throws(() => read('A1', ['effectiveValue', 'userEnteredValue'],
    [...stringValue, 'userEnteredValue.formulaValue']), /EDITORS_EXPORT_UNVERIFIED/u);
  assert.deepEqual(read('B1:C1', ['effectiveValue'], stringValue), [
    { cell: 'B1', effectiveValue: { stringValue: '#REF!' } },
    { cell: 'C1', effectiveValue: { stringValue: '#REF!' } },
  ]);
  assert.deepEqual(read('A1:D1', ['effectiveValue'], ['effectiveValue.numberValue']),
    [{ cell: 'D1', effectiveValue: { numberValue: 4 } }]);
  assert.deepEqual(read('A1', ['formattedValue'], ['formattedValue'], [new Map([['A1', '#REF!']])]),
    [{ cell: 'A1', formattedValue: '#REF!' }]);
});

test('structured XLSX reads preserve physical positions, merged cells and native value types', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Types" r:id="main"/><sheet name="Hidden" r:id="other" state="hidden"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><r><t>00</t></r><r><t>1</t></r></si></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="165" formatCode="0.000"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="165"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetViews><sheetView><pane state="frozen" xSplit="2.0" ySplit="1.0"/></sheetView></sheetViews>'
      + '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" s="1"><v>2.5</v></c><c r="C1" t="b"><v>1</v></c>'
      + '<c r="D1" t="str"><f>&quot;&quot;</f><v></v></c><c r="E1" t="inlineStr"><is><t>=literal</t></is></c></row></sheetData>'
      + '<mergeCells><mergeCell ref="B3:C3"/></mergeCells></worksheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetViews><sheetView><pane state="split" xSplit="2.25"/></sheetView></sheetViews></worksheet>',
  });
  assert.deepEqual([...exportedWorkbookMetadata(archive)], [
    { name: 'Types', index: 0, state: 'visible', usedRange: 'A1:E3', frozenRows: 1, frozenColumns: 2, mergedRanges: ['B3:C3'] },
    { name: 'Hidden', index: 1, state: 'hidden', usedRange: null, frozenRows: 0, frozenColumns: 0, mergedRanges: [] },
  ]);
  assert.deepEqual(exportedWorkbookTabOrder(archive), [
    { name: 'Types', state: 'visible' }, { name: 'Hidden', state: 'hidden' },
  ]);
  const [mergePreflight] = exportedWorkbookMetadata(archive, { deriveUsedRange: false });
  assert.equal(mergePreflight.usedRange, null);
  assert.deepEqual(mergePreflight.mergedRanges, ['B3:C3']);
  assert.deepEqual([...exportedSheetCells(archive, 'Types', 'A1:E3')], [
    { cell: 'A1', value: '001' }, { cell: 'B1', value: 2.5, numberFormatId: 165, numberFormat: '0.000' },
    { cell: 'C1', value: true }, { cell: 'D1', formula: '=""', value: '' }, { cell: 'E1', value: '=literal' },
  ]);
});

test('Sheets hyperlink masks recover literal and shared-formula links within the same worksheet', () => {
  const formula = (address, expression, cache = 'Link', attributes = '') =>
    '<c r="' + address + '" t="str"><f' + attributes + '>' + expression + '</f><v>' + cache + '</v></c>';
  const book = refValue => fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Links" r:id="main"/><sheet name="Neighbor" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>' + refValue + '</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
      + '<row r="2"><c r="B2" t="s"><v>0</v></c>'
      + formula('C2', 'HYPERLINK($B2, A2)', 'First', ' t="shared" ref="C2:C3" si="1"')
      + formula('E2', 'HYPERLINK("https://example.test/guide?a=1&amp;b=2", "Read ""this""")', 'Read "this"')
      + '</row><row r="3"><c r="B3" t="inlineStr"><is><t>https://example.test/next</t></is></c>'
      + formula('C3', '', 'Second', ' t="shared" si="1"')
      + formula('E3', 'HYPERLINK("https://example.test/override")')
      + '</row><row r="4">'
      + formula('C4', 'HYPERLINK("https://example.test/bad-label", #REF!)', '#REF!')
      + formula('D4', 'HYPERLINK("https://example.test/missing")', '#REF!')
      + formula('E4', 'HYPERLINK("https://example.test/" &amp; B3)')
      + formula('F4', 'HYPERLINK("file:///local")')
      + formula('G4', 'HYPERLINK("https://example.test/not-a-link") &amp; LEFT(A2,1)')
      + '</row></sheetData><hyperlinks><hyperlink ref="E3" r:id="external"/></hyperlinks></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="external" Type="ooxml/hyperlink"'
      + ' Target="https://example.test/original-relationship" TargetMode="External"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="2"><c r="B2" t="inlineStr">'
      + '<is><t>https://example.test/different-tab</t></is></c></row></sheetData></worksheet>',
  });
  const ranges = [{ sheet: 'Links', range: 'C2:G4' }];
  const links = cellFields => ({ cellFields: new Set(cellFields.split(',')) });
  const result = (refValue, cellFields = 'hyperlink') => [...exportedSheetCellRanges(book(refValue), ranges, links(cellFields))];
  const item = (cell, hyperlink) => ({ rangeIndex: 1, sheet: 'Links', range: 'C2:G4', cell, hyperlink });
  const source = 'https://example.test/first';
  assert.deepEqual(result(source), [
    item('C2', source), item('E2', 'https://example.test/guide?a=1&b=2'),
    item('C3', 'https://example.test/next'), item('E3', 'https://example.test/original-relationship'),
  ]);
  assert.deepEqual(result(source, 'hyperlink,userEnteredValue').find(cell => cell.cell === 'C3'), {
    ...item('C3', 'https://example.test/next'), userEnteredValue: { formulaValue: '=HYPERLINK($B3, A3)' },
  });
  assert.equal(result('https://example.test/changed')[0].hyperlink, 'https://example.test/changed');
  assert.equal([...exportedSheetCells(book(source), 'Links', 'C2', { includeAnnotations: true })][0].hyperlink, undefined);
});

test('XLSX annotation reads bind relationships to the selected sheet and include empty cells', async t => {
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Other" r:id="other"/><sheet name="Notes" r:id="notes"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="notes" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="2"><c r="A2" t="inlineStr"><is><t>001</t></is></c></row></sheetData>'
      + '<hyperlinks><hyperlink ref="A1:A3" r:id="web" tooltip="Ссылка"/>'
      + '<hyperlink ref="B2" display="Лист" location="Other!B6"/><hyperlink ref="Z5" r:id="outside"/></hyperlinks></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="legacy" Type="ooxml/comments" Target="/xl/comments/comment1.xml"/></Relationships>',
    'xl/worksheets/_rels/sheet2.xml.rels': '<Relationships><Relationship Id="legacy" Type="ooxml/comments" Target="../comments2.xml"/>'
      + '<Relationship Id="web" Type="ooxml/hyperlink" Target="https://example.test/guide?a=1&amp;b=2" TargetMode="External"/></Relationships>',
    'xl/comments/comment1.xml': '<comments><commentList><comment ref="A2"><text><t>Другая вкладка</t></text></comment></commentList></comments>',
    'xl/comments2.xml': '<comments><commentList><comment ref="A2"><text><r><t>Первый &amp;</t></r><r><t> второй</t></r><rPh><t>Служебное чтение</t></rPh></text></comment>'
      + '<comment ref="C2"><text><t>Только заметка&#10;на пустой ячейке</t></text></comment>'
      + '<comment ref="A1"><text><t>За пределами диапазона</t></text></comment></commentList></comments>',
  };
  const archive = fixtureArchive(files);
  const options = { includeAnnotations: true };
  const expected = [
    { cell: 'A2', value: '001', note: 'Первый & второй', hyperlink: { target: 'https://example.test/guide?a=1&b=2', tooltip: 'Ссылка' } },
    { cell: 'B2', hyperlink: { location: 'Other!B6', display: 'Лист' } },
    { cell: 'C2', note: 'Только заметка\nна пустой ячейке' },
    { cell: 'A3', hyperlink: { target: 'https://example.test/guide?a=1&b=2', tooltip: 'Ссылка' } },
  ];
  assert.deepEqual([...exportedSheetCells(archive, 'Notes', 'A2:C3', options)], expected);
  assert.deepEqual([...exportedSheetCells(archive, 'Notes', 'A2:C3')], [{ cell: 'A2', value: '001' }]);
  assert.deepEqual([...exportedSheetCells(archive, 'Other', 'A2:C3', options)], [{ cell: 'A2', note: 'Другая вкладка' }]);

  const command = 'read-sheet-cells';
  const input = { url: 'synthetic_annotations_book', sheet: 'Notes', range: 'A2:C3', ...options };
  const spec = parseWorkflow(command, JSON.stringify(input));
  assert.throws(() => parseWorkflow(command, JSON.stringify({ ...input, includeAnnotations: 'true' })), /EDITORS_SPEC_INVALID/u);
  const directory = await mkdtemp(join(tmpdir(), 'editor-sheet-annotations-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'fixture.xlsx');
  await writeFile(filePath, archive);
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_annotations_book/edit';
  const ready = { state: 'ready', reason: 'none', sessionId: 'fixture', documentReference: url + '#gid=8',
    title: 'Fixture - Google Sheets', kind: 'trelio.browser-text/v1', scanLimited: false, nextControlsOffset: null };
  let menu = 0;
  const item = index => ({ label: ['File', 'Download', 'Microsoft Excel (.xlsx)'][index], role: 'menuitem', x: index + 10, y: 1 });
  const result = await executeWorkflow(command, spec, async (op, args) => {
    if (op === 'navigate') {
      assert.equal(args.url, url);
      return ready;
    }
    if (op === 'read-text') return { ...ready, frameId: String(menu), controls: [item(menu)] };
    assert.equal(args.frameId, String(menu));
    assert.equal(args.x, item(menu).x);
    if (op === 'click') { menu++; return ready; }
    assert.equal(op, 'download-attachment');
    assert.equal(menu, 2);
    menu = 0;
    return { ...ready, kind: 'trelio.browser-file/v1', expiresAt: Date.now() + 10_000, filePath, sizeBytes: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  });
  assert.deepEqual(result, { representation: 'xlsx_export', sheet: 'Notes', range: 'A2:C3', items: expected, nextOffset: null });

  const broken = fixtureArchive({ ...files, 'xl/worksheets/_rels/sheet2.xml.rels': files['xl/worksheets/_rels/sheet2.xml.rels']
    .replace('../comments2.xml', '../../../source.xml') });
  assert.deepEqual([...exportedSheetCells(broken, 'Notes', 'A2:C3')], [{ cell: 'A2', value: '001' }]);
  assert.throws(() => [...exportedSheetCells(broken, 'Notes', 'A2:C3', options)], /EDITORS_OFFICE_EXPORT_INVALID/u);
});

const threadRelationshipType = 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment';
const threadNamespace = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments';
const threadUuid = 'aaaa0000-0000-4000-8000-012345abcdef';
const differentThreadUuid = 'bbbb0000-0000-4000-8000-012345abcdef';

test('XLSX legacy placeholders require the same worksheet, cell and threaded author UUID', () => {
  const thread = (ref, id, prefix = '') => '<' + prefix + 'threadedComment ref="' + ref + '" id="' + id + '"/>';
  const legacy = (ref, authorId, note) => '<comment ref="' + ref + '" authorId="' + authorId + '"><text><t>'
    + note + '</t></text></comment>';
  const comments = (...records) => '<comments><authors><author>tc={' + threadUuid + '}</author><author>QA author</author>'
    + '<author>TC={' + threadUuid + '}</author></authors><commentList>' + records.join('') + '</commentList></comments>';
  const relationships = (number, threadTarget = '../threadedComments/thread' + number + '.xml') => '<Relationships>'
    + '<Relationship Id="legacy" Type="ooxml/comments" Target="../comments' + number + '.xml"/>'
    + '<Relationship Id="threads" Type="' + threadRelationshipType + '" Target="' + threadTarget + '"/></Relationships>';
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="One" r:id="main"/><sheet name="Two" r:id="adjacent"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="adjacent" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"><v>5</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': relationships(1),
    'xl/worksheets/_rels/sheet2.xml.rels': relationships(2, '/xl/threadedComments/thread2.xml'),
    'xl/comments1.xml': comments(
      legacy('A1', 0, 'Arbitrary fallback text'),
      legacy('B2', 1, 'Real note at a cell with a thread'),
      legacy('C2', 1, '[Threaded comment]'),
      legacy('D2', 0, 'Same UUID at another address'),
      legacy('E2', 0, 'Different thread at the same address'),
      legacy('F2', 2, 'Similar author marker'),
    ),
    'xl/comments2.xml': comments(legacy('A1', 0, 'Same UUID and address, different worksheet')),
    'xl/threadedComments/thread1.xml': '<tc:ThreadedComments xmlns:tc="' + threadNamespace + '">'
      + thread('A1', '{' + threadUuid.toUpperCase() + '}', 'tc:') + thread('B2', '{' + threadUuid + '}', 'tc:')
      + thread('E2', '{' + differentThreadUuid + '}', 'tc:') + thread('F2', '{' + threadUuid + '}', 'tc:')
      + '</tc:ThreadedComments>',
    'xl/threadedComments/thread2.xml': '<ThreadedComments xmlns="' + threadNamespace + '">'
      + thread('A1', '{' + differentThreadUuid + '}') + '</ThreadedComments>',
  };
  const archive = fixtureArchive(files);
  const options = { includeAnnotations: true };
  assert.deepEqual([...exportedSheetCells(archive, 'One', 'A1:F2', options)], [
    { cell: 'A1', value: 5 },
    { cell: 'B2', note: 'Real note at a cell with a thread' },
    { cell: 'C2', note: '[Threaded comment]' },
    { cell: 'D2', note: 'Same UUID at another address' },
    { cell: 'E2', note: 'Different thread at the same address' },
    { cell: 'F2', note: 'Similar author marker' },
  ]);
  assert.deepEqual([...exportedSheetCells(archive, 'Two', 'A1', options)], [
    { cell: 'A1', note: 'Same UUID and address, different worksheet' },
  ]);
  const areas = [{ sheet: 'One', range: 'A1' }, { sheet: 'Two', range: 'A1' }];
  assert.deepEqual([...exportedSheetCellRanges(archive, areas, { cellFields: new Set(['note']) })], [
    { rangeIndex: 1, sheet: 'One', range: 'A1', empty: true },
    { rangeIndex: 2, sheet: 'Two', range: 'A1', cell: 'A1', note: 'Same UUID and address, different worksheet' },
  ]);

  const unsafe = fixtureArchive({ ...files, 'xl/worksheets/_rels/sheet1.xml.rels': relationships(1, '../outside/../../foreign.xml') });
  assert.deepEqual([...exportedSheetCells(unsafe, 'One', 'B2', options)], [
    { cell: 'B2', note: 'Real note at a cell with a thread' },
  ], 'a normal author does not need the thread part');
  assert.throws(() => [...exportedSheetCells(unsafe, 'One', 'A1', options)], /EDITORS_OFFICE_EXPORT_INVALID/u);
});

test('the packaged Sheets CellData mask selects fields before pagination', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-sheet-cell-mask-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { packageBytes } = buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url)));
  const output = join(directory, 'package');
  for (const item of JSON.parse(packageBytes).files) {
    const file = join(output, item.path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, Buffer.from(item.contentBase64, 'base64'));
  }
  const { runEditors: runPackaged } = await import(pathToFileURL(join(output, 'trelio-google-editors.mjs')).href);
  const id = 'synthetic_cells_mask_book';
  const url = 'https://docs.google.com/spreadsheets/d/' + id + '/edit';
  const parts = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="O&apos;Reilly" r:id="main"/><sheet name="Adjacent" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="171" formatCode="0.000"/></numFmts>'
      + '<fonts><font><name val="Arial"/><sz val="11"/></font><font><name val="Arial"/><sz val="11"/><b/></font>'
      + '<font><name val="Arial"/><sz val="11"/><b/><i/></font></fonts>'
      + '<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid">'
      + '<fgColor rgb="FFFF0000"/></patternFill></fill></fills>'
      + '<borders><border/><border><bottom style="thin"><color rgb="FF000000"/></bottom></border></borders>'
      + '<cellStyleXfs><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1"/></cellStyleXfs>'
      + '<cellXfs><xf xfId="0" numFmtId="0" fontId="0" fillId="0" borderId="0"/>'
      + '<xf xfId="0" numFmtId="171" fontId="1" fillId="1" borderId="1">'
      + '<alignment horizontal="center" vertical="top" wrapText="1"/></xf>'
      + '<xf xfId="0" numFmtId="14" fontId="1"/>'
      + '<xf xfId="1" numFmtId="0" fontId="2"/>'
      + '<xf xfId="0" numFmtId="14" fontId="1" fillId="1" borderId="1" applyNumberFormat="false" applyFont="0"'
      + ' applyAlignment="false" applyBorder="0" applyFill="0"><alignment horizontal="center"/></xf>'
      + '<xf xfId="0" numFmtId="9"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="5" max="5" style="1"/></cols><sheetData>'
      + '<row r="1"><c r="B1"><f t="shared" si="0" ref="B1:B2">A1+1</f><v>4</v></c></row>'
      + '<row r="2"><c r="B2" s="2"><f t="shared" si="0"/><v>5</v></c><c r="C2" t="b"><v>0</v></c>'
      + '<c r="D2" t="inlineStr"><is><t>001</t></is></c></row>'
      + '<row r="3"><c r="B3"><v>7</v></c><c r="C3"><f t="array" ref="C3:C4">TRANSPOSE({1,2})</f><v>1</v></c></row>'
      + '<row r="4"><c r="C4" s="2"><v>2</v></c><c r="D4" s="1"/><c r="E4" s="1"/></row>'
      + '<row r="5" s="1" customFormat="1"><c r="A5" s="1"/><c r="B5" s="3"/></row>'
      + '<row r="6"><c r="A6" s="0"/><c r="B6" s="4"/><c r="C6" s="5"/></row></sheetData>'
      + '<conditionalFormatting sqref="D2"><cfRule type="expression" dxfId="0"><formula>TRUE</formula></cfRule></conditionalFormatting>'
      + '<dataValidations><dataValidation type="list" sqref="B2 D4:F4" showErrorMessage="1" showDropDown="true"'
      + ' showInputMessage="1" prompt="Select a value"><formula1>"Open,Closed"</formula1></dataValidation></dataValidations>'
      + '<hyperlinks><hyperlink ref="B2" r:id="web"/><hyperlink ref="H7" location="Adjacent!B2"/></hyperlinks></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="2"><c r="B2"><v>10</v></c></row>'
      + '<row r="8"><c r="H8"><f t="shared" si="9"/><v>17</v></c><c r="I8" t="e"><v>#N/A</v></c>'
      + '<c r="J8"><f>0</f></c><c r="K8" t="str"><f>""</f><v/></c>'
      + '<c r="L8" t="d"><v>2026-12-09</v></c></row></sheetData></worksheet>',
    'xl/worksheets/_rels/sheet1.xml.rels': '<Relationships><Relationship Id="legacy" Type="ooxml/comments" Target="../comments1.xml"/>'
      + '<Relationship Id="web" Type="ooxml/hyperlink" Target="https://example.test/guide" TargetMode="External"/>'
      + '<Relationship Id="thread" Type="' + threadRelationshipType + '" Target="../threadedComments/thread1.xml"/></Relationships>',
    'xl/worksheets/_rels/sheet2.xml.rels': '<Relationships><Relationship Id="legacy" Type="ooxml/comments" Target="../comments2.xml"/></Relationships>',
    'xl/comments1.xml': '<comments><authors><author>Test author</author><author>tc={' + threadUuid + '}</author></authors>'
      + '<commentList><comment ref="B2" authorId="0"><text><t>First tab</t></text></comment>'
      + '<comment ref="D2" authorId="1"><text><t>[Threaded comment]</t></text></comment>'
      + '<comment ref="C4"><text><t>Note on array follower</t></text></comment>'
      + '<comment ref="D4"><text><t>Note on empty cell</t></text></comment></commentList></comments>',
    'xl/threadedComments/thread1.xml': '<ThreadedComments xmlns="' + threadNamespace + '"><threadedComment ref="D2" id="{'
      + threadUuid + '}"/></ThreadedComments>',
    'xl/comments2.xml': '<comments><commentList><comment ref="B2"><text><t>Second tab</t></text></comment>'
      + '<comment ref="H8"><text><t>Unresolved mask-independent note</t></text></comment></commentList></comments>',
  };
  const archive = fixtureArchive(parts);
  const changedArchive = fixtureArchive({ ...parts, 'xl/worksheets/sheet2.xml':
    parts['xl/worksheets/sheet2.xml'].replace('<v>10</v>', '<v>12</v>') });
  const changedHyperlinkArchive = fixtureArchive({ ...parts, 'xl/worksheets/_rels/sheet1.xml.rels':
    parts['xl/worksheets/_rels/sheet1.xml.rels'].replace('https://example.test/guide', 'https://example.test/updated') });
  const changedColumnArchive = fixtureArchive({ ...parts, 'xl/worksheets/sheet1.xml':
    parts['xl/worksheets/sheet1.xml'].replace('max="5" style="1"', 'max="5" style="2"') });
  const filePath = join(directory, 'fixture.xlsx');
  await writeFile(filePath, archive);
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE'];
  const hostFile = join(directory, 'host.mjs');
  await writeFile(hostFile, markers.map(name => visualHostMarker(name)).join('\n')
    + '\nexport const VISUAL_INLINE_TEXT_API = "trelio.browser-inline-text/v1";'
    + '\nexport let runVisualSession; export function setBrowser(call) { runVisualSession = call; }');
  const hostUrl = pathToFileURL(hostFile);
  const host = await import(hostUrl.href);
  const run = spec => runPackaged(['read-sheet-cells', '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl.href,
  });
  let menu = 0, downloads = 0, gid = 8;
  let changeGidAfterCsv = false, workbookAfterCsv, extraCsvValue = false;
  let blockRedirectAfterCsv = false, redirectBlocked = false;
  const nav = [];
  const csvReads = [];
  const ready = () => ({ state: 'ready', reason: 'none', sessionId: 'native-cell-mask', documentReference: url + '#gid=' + gid,
    title: 'Fixture - Google Sheets', kind: 'trelio.browser-text/v1', scanLimited: false, nextControlsOffset: null });
  const label = () => gid === 8 ? "O'Reilly" : 'Adjacent';
  host.setBrowser(async ({ operation, args, referenceRoutes }) => {
    assert.ok(referenceRoutes.some(route => route.selector?.name === 'gid'));
    if (operation === 'navigate') {
      nav.push(args.url);
      gid = Number(new URLSearchParams(new URL(args.url).hash.slice(1)).get('gid') ?? 8);
      redirectBlocked = false;
      return ready();
    }
    if (operation === 'read-text') {
      if (redirectBlocked) return { ...ready(), documentReference: undefined, state: 'error', reason: 'navigation_origin_mismatch' };
      const controls = [[{ label: 'File', role: 'menuitem', x: 10 },
        { label: 'All sheets', role: 'button', x: 20 }, { label: label(), role: 'option', selected: true }],
      [{ label: 'Download', role: 'menuitem', x: 11 }],
      [{ label: 'Microsoft Excel (.xlsx)', role: 'menuitem', x: 12 },
        { label: 'Comma-separated values (.csv)', role: 'menuitem', x: 21 }],
      [{ label: gid === 8 ? 'Adjacent' : "O'Reilly", role: 'menuitem', x: 22 }]][menu];
      return { ...ready(), frameId: String(menu), controls: controls.map(item => ({ ...item, y: 1 })) };
    }
    assert.equal(args.frameId, String(menu));
    if (operation === 'click') {
      if (args.x === 22) {
        assert.equal(menu, 3);
        gid = gid === 8 ? 99 : 8;
        menu = 0;
      } else if (args.x === 20) {
        assert.equal(menu, 0);
        menu = 3;
      } else {
        assert.equal(args.x, menu + 10);
        menu++;
      }
      return ready();
    }
    assert.equal(operation, 'download-attachment');
    assert.equal(menu, 2);
    menu = 0;
    if (args.x === 21) {
      assert.equal(args.inlineMimeType, 'text/csv');
      csvReads.push(gid);
      const text = gid === 8 ? '\n,"5,00",FALSE,001\n,7,1\n,,2\n' : (extraCsvValue ? 'unexpected' : '') + '\n,10.00\n';
      if (changeGidAfterCsv) gid = gid === 8 ? 99 : 8;
      redirectBlocked = blockRedirectAfterCsv;
      return { ...ready(), kind: 'trelio.browser-inline-text/v1', mimeType: 'text/csv', text };
    }
    assert.equal(args.x, 12);
    downloads++;
    const bytes = csvReads.length && workbookAfterCsv ? workbookAfterCsv : archive;
    await writeFile(filePath, bytes);
    return { ...ready(), kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length, expiresAt: Date.now() + 60_000,
      sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  });

  const input = { spreadsheet_id: id, spreadsheet_url: url + '#gid=8&range=Z9',
    ranges: ["'O''Reilly'!B2:D4", 'Adjacent!B2', 'Adjacent!A1'], cell_fields: 'note, userEnteredValue' };
  const expected = [
    { cell: 'B2', note: 'First tab', userEnteredValue: { formulaValue: '=A2+1' } },
    { cell: 'C2', userEnteredValue: { boolValue: false } },
    { cell: 'D2', userEnteredValue: { stringValue: '001' } },
    { cell: 'B3', userEnteredValue: { numberValue: 7 } },
    { cell: 'C3', userEnteredValue: { formulaValue: '=TRANSPOSE({1,2})' } },
    { cell: 'C4', note: 'Note on array follower' },
    { cell: 'D4', note: 'Note on empty cell' },
  ].map(item => ({ rangeIndex: 1, sheet: "O'Reilly", range: 'B2:D4', ...item })).concat([
    { rangeIndex: 2, sheet: 'Adjacent', range: 'B2', cell: 'B2', note: 'Second tab', userEnteredValue: { numberValue: 10 } },
    { rangeIndex: 3, sheet: 'Adjacent', range: 'A1', empty: true },
  ]);
  const envelope = { schemaVersion: 1, state: 'ready', representation: 'xlsx_export', nextOffset: null };
  assert.deepEqual(await run(input), { ...envelope, rangeCount: 3, items: expected });
  assert.equal(downloads, 1, 'a page of disjoint ranges is one XLSX download');
  assert.deepEqual(nav, [url + '#gid=8'], 'the requested range comes from the spec and the native gid stays pinned');
  assert.deepEqual(await run({ ...input, offset: 5 }), { ...envelope, rangeCount: 3, items: expected.slice(5) });
  assert.deepEqual(await run({ spreadsheet_id: id, ranges: ["'O''Reilly'!C4"], cell_fields: 'userEnteredValue' }), {
    ...envelope, rangeCount: 1, items: [{ rangeIndex: 1, sheet: "O'Reilly", range: 'C4', empty: true }],
  }, 'a sliced array follower has no entered value, even with its master outside the slice');
  const cached = { spreadsheet_id: id, cell_fields: 'userEnteredValue,effectiveValue' };
  assert.deepEqual((await run({ ...cached, ranges: ["'O''Reilly'!B2:D4"] })).items.map(
    ({ cell, userEnteredValue, effectiveValue }) => [cell, userEnteredValue, effectiveValue]), [
    ['B2', { formulaValue: '=A2+1' }, { numberValue: 5 }],
    ['C2', { boolValue: false }, { boolValue: false }],
    ['D2', { stringValue: '001' }, { stringValue: '001' }],
    ['B3', { numberValue: 7 }, { numberValue: 7 }],
    ['C3', { formulaValue: '=TRANSPOSE({1,2})' }, { numberValue: 1 }],
    ['C4', undefined, { numberValue: 2 }],
  ]);
  const effective = { ...cached, cell_fields: 'effectiveValue' };
  const results = await run({ ...effective, ranges: ['Adjacent!H8', 'Adjacent!K8', 'Adjacent!Z8'] });
  assert.deepEqual(results.items.map(item => item.effectiveValue ?? item.empty), [
    { numberValue: 17 }, { stringValue: '' }, true,
  ]);
  for (const cell of ['I8', 'J8', 'L8']) {
    assert.equal((await run({ ...effective, ranges: ['Adjacent!' + cell] })).code, 'EDITORS_EXPORT_UNVERIFIED');
  }
  const formatted = { ...input, ranges: ["'O''Reilly'!B2:D2", 'Adjacent!B2', "'O''Reilly'!C4", 'Adjacent!K8', 'Adjacent!Z8'],
    cell_fields: 'effectiveValue,formattedValue' };
  const beforeDisplayDownloads = downloads;
  const display = await run(formatted);
  assert.equal(display.representation, 'xlsx_and_csv_exports');
  assert.deepEqual(csvReads, [8, 99], 'one native CSV per gid, even with repeated disjoint ranges');
  assert.equal(downloads - beforeDisplayDownloads, 2, 'the typed snapshot brackets the display reads');
  assert.deepEqual(display.items.map(({ cell, formattedValue, effectiveValue, empty }) => [cell, formattedValue, effectiveValue, empty]), [
    ['B2', '5,00', { numberValue: 5 }, undefined],
    ['C2', 'FALSE', { boolValue: false }, undefined],
    ['D2', '001', { stringValue: '001' }, undefined],
    ['B2', '10.00', { numberValue: 10 }, undefined],
    ['C4', '2', { numberValue: 2 }, undefined],
    ['K8', '', { stringValue: '' }, undefined],
    [undefined, undefined, undefined, true],
  ]);
  changeGidAfterCsv = true;
  assert.equal((await run(formatted)).code, 'EDITORS_TARGET_UNVERIFIED');
  changeGidAfterCsv = false;
  const navBeforeRedirect = nav.length;
  const csvBeforeRedirect = csvReads.length;
  blockRedirectAfterCsv = true;
  assert.deepEqual((await run({ ...formatted, ranges: ['Adjacent!B2'] })).items, [
    { rangeIndex: 1, sheet: 'Adjacent', range: 'B2', cell: 'B2', formattedValue: '10.00', effectiveValue: { numberValue: 10 } },
  ]);
  blockRedirectAfterCsv = false;
  assert.deepEqual(nav.slice(navBeforeRedirect), [url + '#gid=8', url + '#gid=99']);
  assert.deepEqual(csvReads.slice(csvBeforeRedirect), [99], 'recover the same native tab after the receipt without downloading CSV again');
  csvReads.length = 0;
  workbookAfterCsv = changedArchive;
  assert.equal((await run(formatted)).code, 'EDITORS_EXPORT_UNVERIFIED');
  workbookAfterCsv = undefined;
  extraCsvValue = true;
  assert.equal((await run({ ...formatted, ranges: ['Adjacent!A1'] })).code, 'EDITORS_EXPORT_UNVERIFIED');
  extraCsvValue = false;
  assert.deepEqual(await run({ spreadsheet_id: id, ranges: ['Adjacent!B2', 'Adjacent!H8:I8'], cell_fields: 'note' }), {
    ...envelope, rangeCount: 2, items: [
      { rangeIndex: 1, sheet: 'Adjacent', range: 'B2', cell: 'B2', note: 'Second tab' },
      { rangeIndex: 2, sheet: 'Adjacent', range: 'H8:I8', cell: 'H8', note: 'Unresolved mask-independent note' },
    ],
  });
  const linkSpec = { spreadsheet_id: id, ranges: ["'O''Reilly'!B2", 'Adjacent!B2'] };
  const linkCell = { rangeIndex: 1, sheet: "O'Reilly", range: 'B2', cell: 'B2', hyperlink: 'https://example.test/guide' };
  assert.deepEqual(await run({ ...linkSpec, cell_fields: 'hyperlink' }), {
    ...envelope, rangeCount: 2, items: [linkCell, { rangeIndex: 2, sheet: 'Adjacent', range: 'B2', empty: true }],
  });
  assert.deepEqual((await run({ ...linkSpec, cell_fields: 'hyperlink,note' })).items, [
    { ...linkCell, note: 'First tab' }, { rangeIndex: 2, sheet: 'Adjacent', range: 'B2', cell: 'B2', note: 'Second tab' },
  ]);
  assert.equal((await run({ ...linkSpec, ranges: ["'O''Reilly'!H7"], cell_fields: 'hyperlink' })).code,
    'EDITORS_EXPORT_UNVERIFIED', 'an Office-only location does not establish a Google hyperlink');
  const formattedLink = { ...linkSpec, ranges: ["'O''Reilly'!B2"], cell_fields: 'hyperlink,formattedValue' };
  assert.deepEqual((await run(formattedLink)).items, [{ ...linkCell, formattedValue: '5,00' }]);
  csvReads.length = 0;
  workbookAfterCsv = changedHyperlinkArchive;
  assert.equal((await run(formattedLink)).code, 'EDITORS_EXPORT_UNVERIFIED',
    'a relationship change invalidates paired XLSX and CSV evidence even when the displayed text matches');
  workbookAfterCsv = undefined;
  const bold = { textFormat: { bold: true } };
  const red = { rgbColor: { red: 1, green: 0, blue: 0 } };
  const styled = { textFormat: { bold: true }, backgroundColorStyle: red,
    horizontalAlignment: 'CENTER', verticalAlignment: 'TOP', wrapStrategy: 'WRAP',
    borders: { bottom: { style: 'SOLID', colorStyle: { rgbColor: { red: 0, green: 0, blue: 0 } } } },
    numberFormat: { pattern: '0.000' } };
  const formatsExpected = [
    { cell: 'B2', userEnteredFormat: bold },
    { cell: 'C4', userEnteredFormat: bold },
    { cell: 'D4', userEnteredFormat: styled },
  ].map(item => ({ rangeIndex: 1, sheet: "O'Reilly", range: 'B2:E4', ...item })).concat([
    { rangeIndex: 2, sheet: "O'Reilly", range: 'A5:C6', cell: 'B5', userEnteredFormat: { textFormat: { italic: true } } },
    { rangeIndex: 2, sheet: "O'Reilly", range: 'A5:C6', cell: 'C6', userEnteredFormat: { numberFormat: { type: 'PERCENT' } } },
    { rangeIndex: 3, sheet: 'Adjacent', range: 'B2', empty: true },
    { rangeIndex: 4, sheet: 'Adjacent', range: 'H8:I8', empty: true },
  ]);
  assert.deepEqual(await run({ spreadsheet_id: id, ranges: ["'O''Reilly'!B2:E4", "'O''Reilly'!A5:C6", 'Adjacent!B2', 'Adjacent!H8:I8'],
    cell_fields: 'userEnteredFormat' }), { ...envelope, rangeCount: 4, items: formatsExpected });
  const formatByCell = new Map(formatsExpected.slice(0, 3).map(item => [item.cell, item.userEnteredFormat]));
  const combined = expected.map(item => item.rangeIndex === 1 && formatByCell.has(item.cell)
    ? { ...item, userEnteredFormat: formatByCell.get(item.cell) } : item);
  assert.deepEqual(await run({ ...input, cell_fields: 'userEnteredFormat, note, userEnteredValue' }),
    { ...envelope, rangeCount: 3, items: combined });
  const partial = { ...input, cell_fields: 'userEnteredValue(formulaValue,boolValue),effectiveValue/numberValue,'
    + 'userEnteredFormat(textFormat.bold,backgroundColorStyle(rgbColor(green)),borders/bottom/style)' };
  const partialItems = [
    { cell: 'B2', userEnteredValue: { formulaValue: '=A2+1' }, effectiveValue: { numberValue: 5 }, userEnteredFormat: bold },
    { cell: 'C2', userEnteredValue: { boolValue: false } },
    { cell: 'B3', effectiveValue: { numberValue: 7 } },
    { cell: 'C3', userEnteredValue: { formulaValue: '=TRANSPOSE({1,2})' }, effectiveValue: { numberValue: 1 } },
    { cell: 'C4', effectiveValue: { numberValue: 2 }, userEnteredFormat: bold },
    { cell: 'D4', userEnteredFormat: { textFormat: { bold: true }, backgroundColorStyle: { rgbColor: { green: 0 } },
      borders: { bottom: { style: 'SOLID' } } } },
  ].map(item => ({ rangeIndex: 1, sheet: "O'Reilly", range: 'B2:D4', ...item })).concat([
    { rangeIndex: 2, sheet: 'Adjacent', range: 'B2', cell: 'B2', effectiveValue: { numberValue: 10 } },
    { rangeIndex: 3, sheet: 'Adjacent', range: 'A1', empty: true },
  ]);
  assert.deepEqual((await run(partial)).items, partialItems);
  assert.deepEqual((await run({ ...partial, offset: 2 })).items, partialItems.slice(2),
    'a cell containing only omitted leaves consumes no offset');
  for (const cell_fields of ['userEnteredFormat(textFormat)', 'userEnteredFormat.textFormat(bold),userEnteredFormat/textFormat']) {
    assert.deepEqual((await run({ ...input, ranges: ["'O''Reilly'!D4", "'O''Reilly'!B5"], cell_fields })).items
      .map(item => item.userEnteredFormat), [bold, { textFormat: { italic: true } }]);
  }
  const visible = { ...input, ranges: ["'O''Reilly'!B2"],
    cell_fields: 'formattedValue,userEnteredValue,effectiveFormat(textFormat,numberFormat)' };
  csvReads.length = 0;
  assert.deepEqual((await run(visible)).items, [{
    rangeIndex: 1, sheet: "O'Reilly", range: 'B2', cell: 'B2', formattedValue: '5,00',
    userEnteredValue: { formulaValue: '=A2+1' }, effectiveFormat: { ...bold, numberFormat: { type: 'DATE' } },
  }], 'the displayed formula can have a number format that is not proven to have been entered');
  assert.deepEqual(csvReads, [8]);
  csvReads.length = 0;
  const overlapping = { ...visible, ranges: ["'O''Reilly'!B2", "'O''Reilly'!B2:C2", 'Adjacent!B2'] };
  const overlappingValues = (await run(overlapping)).items;
  assert.deepEqual(overlappingValues.map(cell => [cell.rangeIndex, cell.formattedValue]), [[1, '5,00'], [2, '5,00'], [2, 'FALSE'], [3, '10.00']]);
  assert.deepEqual(csvReads, [8, 99]);
  const beforeTyped = downloads;
  const typed = await run({ ...overlapping, cell_fields: 'userEnteredValue,effectiveValue,effectiveFormat(textFormat,numberFormat)' });
  assert.equal(typed.representation, 'xlsx_export');
  assert.equal(downloads - beforeTyped, 1);
  assert.deepEqual(csvReads, [8, 99], 'typed values and formats do not require per-sheet CSV');
  const inherited = { ...input, ranges: ["'O''Reilly'!D4:E5", "'O''Reilly'!B6", "'O''Reilly'!E6"],
    cell_fields: 'effectiveFormat,userEnteredFormat.horizontalAlignment,note' };
  assert.deepEqual((await run(inherited)).items.map(({ cell, effectiveFormat, userEnteredFormat, note, empty }) =>
    [cell, effectiveFormat, userEnteredFormat, note, empty]), [
    ['D4', styled, { horizontalAlignment: 'CENTER' }, 'Note on empty cell', undefined],
    ['E4', styled, undefined, undefined, undefined],
    ['D5', styled, undefined, undefined, undefined],
    ['E5', styled, undefined, undefined, undefined],
    [undefined, undefined, undefined, undefined, true],
    ['E6', styled, undefined, undefined, undefined],
  ]);
  assert.equal((await run({ ...inherited, ranges: ["'O''Reilly'!D2"] })).code, 'EDITORS_EXPORT_UNVERIFIED',
    'a conditional rule cannot be resolved by copying the cell style');
  csvReads.length = 0;
  workbookAfterCsv = changedColumnArchive;
  assert.equal((await run({ ...visible, ranges: ["'O''Reilly'!E6"] })).code, 'EDITORS_EXPORT_UNVERIFIED',
    'the inherited format of an unstored cell changed between exports');
  workbookAfterCsv = undefined;
  const validation = { ...input, ranges: ["'O''Reilly'!B2", "'O''Reilly'!D4:F4", 'Adjacent!B2'],
    cell_fields: 'dataValidation,note,userEnteredValue.formulaValue' };
  const values = [{ userEnteredValue: 'Open' }, { userEnteredValue: 'Closed' }];
  const dataValidation = { condition: { type: 'ONE_OF_LIST', values }, strict: true, showCustomUi: false,
    inputMessage: 'Select a value' };
  assert.deepEqual((await run(validation)).items, [
    { rangeIndex: 1, sheet: "O'Reilly", range: 'B2', cell: 'B2', note: 'First tab',
      userEnteredValue: { formulaValue: '=A2+1' }, dataValidation },
    ...['D4', 'E4', 'F4'].map(cell => ({ rangeIndex: 2, sheet: "O'Reilly", range: 'D4:F4', cell,
      ...(cell === 'D4' && { note: 'Note on empty cell' }), dataValidation })),
    { rangeIndex: 3, sheet: 'Adjacent', range: 'B2', cell: 'B2', note: 'Second tab' },
  ]);
  assert.deepEqual((await run({ ...validation, offset: 3,
    cell_fields: 'dataValidation(condition(values/userEnteredValue),showCustomUi)' })).items, [
    { rangeIndex: 2, sheet: "O'Reilly", range: 'D4:F4', cell: 'F4',
      dataValidation: { condition: { values }, showCustomUi: false } },
    { rangeIndex: 3, sheet: 'Adjacent', range: 'B2', empty: true },
  ], 'the unstored cell counts once, and a missing rule on another sheet stays absent');
  const pairedRule = { ...visible, cell_fields: 'formattedValue,dataValidation.condition' };
  csvReads.length = 0;
  workbookAfterCsv = fixtureArchive({ ...parts, 'xl/worksheets/sheet1.xml':
    parts['xl/worksheets/sheet1.xml'].replace('Open,Closed', 'Changed,Closed') });
  assert.equal((await run(pairedRule)).code, 'EDITORS_EXPORT_UNVERIFIED', 'the list changed during the CSV download');
  csvReads.length = 0;
  assert.deepEqual((await run({ ...pairedRule, cell_fields: 'formattedValue,dataValidation.condition.type' })).items, [
    { rangeIndex: 1, sheet: "O'Reilly", range: 'B2', cell: 'B2', formattedValue: '5,00',
      dataValidation: { condition: { type: 'ONE_OF_LIST' } } },
  ], 'a type-only request is independent of the list contents');
  workbookAfterCsv = undefined;
  const defaultItems = combined.flatMap(({ note, ...item }) =>
    item.userEnteredValue || item.userEnteredFormat || item.empty ? [item] : []);
  const defaultResult = { ...envelope, rangeCount: 3, items: defaultItems };
  const { cell_fields, ...omittedMask } = input;
  assert.deepEqual(await run(omittedMask), defaultResult);
  assert.deepEqual(await run({ spreadsheet_url: input.spreadsheet_url, ranges: input.ranges }), defaultResult);
  assert.deepEqual(await run({ spreadsheet_id: id, ranges: input.ranges, cell_fields: null }), defaultResult);
  assert.deepEqual(await run({ url, ranges: input.ranges, cell_fields: null }), defaultResult);
  for (const cell of ['H8', 'I8']) {
    assert.equal((await run({ ...input, ranges: ['Adjacent!' + cell] })).code, 'EDITORS_EXPORT_UNVERIFIED');
  }
  const beforeInvalid = nav.length;
  for (const cell_fields of ['', 'note,', 'format', 'userEnteredFormat(textFormat()', 'effectiveFormat(textFormat(noSuchField))',
    'dataValidation(condition/values/numberValue)', 'dataValidation.errorStyle',
    'effectiveFormat(borders(right(colorStyle(rgbColor(blue,)))))', 'effectiveValue.formulaValue', 'note(stringValue)', ['note']]) {
    assert.equal((await run({ ...input, cell_fields })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal((await run({ ...input, spreadsheet_id: 'synthetic_wrong_cells_book' })).code, 'EDITORS_TARGET_INVALID');
  assert.equal(nav.length, beforeInvalid, 'invalid masks and conflicting identities fail before a browser read');
  const legacy = await run({ url, ranges: ["'O''Reilly'!B2", "'O''Reilly'!D2"], includeAnnotations: true });
  assert.deepEqual(legacy, { ...envelope, rangeCount: 2, items: [
    { rangeIndex: 1, sheet: "O'Reilly", range: 'B2', cell: 'B2', formula: '=A2+1', value: 5,
      note: 'First tab', hyperlink: { target: 'https://example.test/guide' }, numberFormatId: 14 },
    { rangeIndex: 2, sheet: "O'Reilly", range: 'D2', cell: 'D2', value: '001' },
  ] });
  assert.deepEqual(await run({ spreadsheet_id: id, ranges: ["'O''Reilly'!B2", "'O''Reilly'!D2"], includeAnnotations: true }), legacy);
});

test('Sheets effective format resolves resets and inherited styles before projecting an XLSX range', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Styles" r:id="main"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><fonts><font/><font><b/></font></fonts>'
      + '<cellStyleXfs><xf numFmtId="0" fontId="0"/><xf numFmtId="9" fontId="1"/></cellStyleXfs>'
      + '<cellXfs><xf xfId="0" numFmtId="0" fontId="0"/><xf xfId="1" numFmtId="0" fontId="0"/>'
      + '<xf xfId="1" numFmtId="0" applyNumberFormat="0" fontId="0" applyFont="false"/>'
      + '<xf xfId="0" fontId="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><cols><col min="2" max="4" style="3"/></cols><sheetData>'
      + '<row r="1" s="2" customFormat="true"><c r="A1" s="1"/><c r="B1" s="0"/><c r="C1"/></row>'
      + '<row r="2"><c r="A2" s="99"/></row></sheetData>'
      + '<extLst><ext><x14:conditionalFormattings><x14:conditionalFormatting><x14:cfRule type="expression"/>'
      + '<xm:sqref>F2 G3:H4</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>',
  });
  const read = range => [...exportedSheetCellRanges(archive, [{ sheet: 'Styles', range }],
    { cellFields: new Set(['effectiveFormat']) })];
  const inherited = { numberFormat: { type: 'PERCENT' }, textFormat: { bold: true } };
  assert.deepEqual(read('A1:D1').map(({ cell, effectiveFormat }) => [cell, effectiveFormat]),
    [['C1', inherited], ['D1', inherited]], 'the row supplies stored and unstored cells unless a cell resets it');
  assert.deepEqual(read('B2')[0].effectiveFormat, { textFormat: { bold: true } });
  for (const range of ['A2', 'F2', 'H4:I5']) {
    assert.throws(() => read(range), /EDITORS_EXPORT_UNVERIFIED/u);
  }
});

test('XLSX cell formatting preserves selected style records, theme colors and explicit overrides', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Styles" r:id="form"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="form" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="171" formatCode="0.000"/></numFmts>'
      + '<fonts><font/><font><name val="Arial"/><sz val="11.5"/><b/><i val="0"/><strike val="true"/>'
      + '<u val="double"/><color theme="4" tint="0.25"/><vertAlign val="superscript"/></font></fonts>'
      + '<fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="solid">'
      + '<fgColor rgb="FFFF0000"/><bgColor indexed="64"/></patternFill></fill></fills>'
      + '<borders><border/><border diagonalUp="1"><left style="thin"><color rgb="FF000000"/></left>'
      + '<right/><diagonal style="dotted"><color theme="2"/></diagonal></border></borders>'
      + '<cellXfs><xf numFmtId="0"/>'
      + '<xf numFmtId="171" fontId="1" fillId="1" borderId="1"><alignment horizontal="center" vertical="top" wrapText="1" textRotation="45"/></xf>'
      + '<xf numFmtId="0" fontId="1" fillId="1" borderId="1" applyFont="0" applyFill="false" applyBorder="0" applyAlignment="false">'
      + '<alignment horizontal="center"/></xf></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>12.5</v></c>'
      + '<c r="B1" s="2"><v>10</v></c><c r="C1" t="inlineStr"><is><t>Plain</t></is></c><c r="D1" s="1"/>'
      + '</row></sheetData></worksheet>',
  });
  const format = {
    font: { name: 'Arial', size: '11.5', bold: true, italic: false, strike: true, underline: 'double', verticalAlign: 'superscript',
      color: { theme: '4', tint: '0.25' } },
    fill: { patternType: 'solid', foreground: { rgb: 'FFFF0000' }, background: { indexed: '64' } },
    borders: { left: { style: 'thin', color: { rgb: 'FF000000' } }, diagonal: { style: 'dotted', color: { theme: '2' } }, diagonalUp: '1' },
    alignment: { horizontal: 'center', vertical: 'top', wrapText: '1', textRotation: '45' },
  };
  const basic = [
    { cell: 'A1', value: 12.5, numberFormatId: 171, numberFormat: '0.000' },
    { cell: 'B1', value: 10, numberFormatId: 0 }, { cell: 'C1', value: 'Plain' },
    { cell: 'D1', numberFormatId: 171, numberFormat: '0.000' },
  ];
  assert.deepEqual([...exportedSheetCells(archive, 'Styles', 'A1:D1')], basic);
  assert.deepEqual([...exportedSheetCells(archive, 'Styles', 'A1:D1', { includeFormatting: true })], [
    { ...basic[0], format }, basic[1], basic[2], { ...basic[3], format },
  ]);
});

test('XLSX validation rules clip disjoint areas and preserve both standard and extended formulas', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rules" r:id="rules"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rules" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData/><dataValidations>'
      + '<dataValidation type="list" sqref="A1:B3 D3:D8 X1:X8" allowBlank="1" showDropDown="0" prompt="Выбери вариант">'
      + '<formula1>&quot;Да,Нет&quot;</formula1></dataValidation>'
      + '<dataValidation type="whole" operator="between" sqref="C4:C8" errorStyle="warning" showErrorMessage="true">'
      + '<formula1>1</formula1><formula2>10</formula2></dataValidation>'
      + '<dataValidation type="list" sqref="Z1:Z2"><formula1>Вне выборки</formula1></dataValidation>'
      + '</dataValidations><extLst><ext><x14:dataValidations><x14:dataValidation type="custom">'
      + '<x14:formula1><xm:f>AND(B2&gt;1,B2&lt;8)</xm:f></x14:formula1><xm:sqref>B1:B2</xm:sqref>'
      + '</x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>',
  });
  assert.deepEqual([...exportedSheetCells(archive, 'Rules', 'B2:D5')], []);
  assert.deepEqual([...exportedSheetCells(archive, 'Rules', 'B2:D5', { includeValidation: true })], [
    { kind: 'dataValidation', ranges: ['B2:B3', 'D3:D5'], type: 'list', allowBlank: '1', showDropDown: '0',
      prompt: 'Выбери вариант', formula1: '"Да,Нет"' },
    { kind: 'dataValidation', ranges: ['C4:C5'], type: 'whole', operator: 'between', errorStyle: 'warning',
      showErrorMessage: 'true', formula1: '1', formula2: '10' },
    { kind: 'dataValidation', ranges: ['B2'], type: 'custom', formula1: 'AND(B2>1,B2<8)' },
  ]);
});

test('Sheets CellData validation keeps the original formula anchor across disjoint rectangles and slices', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rules" r:id="rules"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rules" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData/><dataValidations>'
      + '<dataValidation type="list" sqref="A1:A1048576 A3" showErrorMessage="1" errorStyle="warning">'
      + '<formula1>"Yes, No,""maybe"""</formula1></dataValidation>'
      + '<dataValidation type="decimal" sqref="B2:B5"><formula1>-3.50</formula1><formula2>$A2</formula2></dataValidation>'
      + '<dataValidation type="decimal" operator="greaterThanOrEqual" sqref="C3"><formula1>0</formula1></dataValidation>'
      + '<dataValidation type="list" sqref="D2:D5"><formula1>&apos;O&apos;&apos;Reilly&apos;!$E$1:$E$8</formula1></dataValidation>'
      + '<dataValidation type="whole" sqref="H2" showErrorMessage="true"><formula1>9</formula1></dataValidation>'
      + '<dataValidation type="list" sqref="I2"><formula1>INDIRECT("B2")</formula1></dataValidation>'
      + '<dataValidation type="custom" sqref="J2"><formula1>Table1[amount]</formula1></dataValidation>'
      + '<dataValidation type="custom" sqref="F4"><formula1>TRUE</formula1></dataValidation>'
      + '</dataValidations><extLst><ext><x14:dataValidations><x14:dataValidation type="custom">'
      + '<x14:formula1><xm:f>AND($B2&gt;1,C$2&lt;8)</xm:f></x14:formula1><xm:sqref>E2 F3:F4</xm:sqref>'
      + '</x14:dataValidation></x14:dataValidations></ext></extLst></worksheet>',
  });
  const read = (range, fields) => [...exportedSheetCellRanges(archive, [{ sheet: 'Rules', range }],
    { cellFields: new Set(['dataValidation']), cellPaths: fields && new Set(fields) })];
  const condition = (type, ...values) => ({ type, values: values.map(userEnteredValue => ({ userEnteredValue })) });
  assert.deepEqual(read('A3:F3').map(({ cell, dataValidation }) => [cell, dataValidation]), [
    ['A3', { condition: condition('ONE_OF_LIST', 'Yes', ' No', '"maybe"'), showCustomUi: true, strict: false }],
    ['B3', { condition: condition('NUMBER_BETWEEN', '-3.50', '=$A3'), strict: false }],
    ['C3', { condition: condition('NUMBER_GREATER_THAN_EQ', '0'), strict: false }],
    ['D3', { condition: condition('ONE_OF_RANGE', "='O''Reilly'!$E$1:$E$8"), showCustomUi: true, strict: false }],
    ['F3', { condition: condition('CUSTOM_FORMULA', '=AND($B3>1,D$2<8)'), strict: false }],
  ]);
  for (const cell of ['F4', 'H2', 'I2', 'J2']) assert.throws(() => read(cell), /EDITORS_EXPORT_UNVERIFIED/u);
  assert.deepEqual(read('H2', ['dataValidation.strict'])[0].dataValidation, { strict: true });
  assert.deepEqual(read('J2', ['dataValidation.condition.type'])[0].dataValidation, { condition: { type: 'CUSTOM_FORMULA' } });
  assert.equal(read('A3', ['dataValidation.inputMessage'])[0].empty, true);
});

test('XLSX conditional formatting preserves rule scopes, priorities, styles and color stops', () => {
  const archive = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rules" r:id="rules"/><sheet name="Other" r:id="other" state="hidden"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rules" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><dxfs><dxf><font><b/><color theme="2"/></font><fill><patternFill patternType="solid">'
      + '<fgColor rgb="FFFFFF00"/></patternFill></fill></dxf></dxfs></styleSheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><conditionalFormatting sqref="A1:B2 Z91:Z98">'
      + '<cfRule type="expression" priority="2" dxfId="0" stopIfTrue="1"><formula>A1&gt;5</formula></cfRule></conditionalFormatting>'
      + '<conditionalFormatting sqref="D2:D10"><cfRule type="colorScale" priority="1"><colorScale>'
      + '<cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/>'
      + '<color rgb="FFFF0000"/><color theme="3" tint="0.5"/><color rgb="FF00FF00"/>'
      + '</colorScale></cfRule></conditionalFormatting><extLst><ext><x14:conditionalFormattings><x14:conditionalFormatting>'
      + '<x14:cfRule priority="3" type="cellIs" operator="greaterThan"><xm:f>10</xm:f></x14:cfRule>'
      + '<xm:sqref>C1 C5:C8</xm:sqref></x14:conditionalFormatting></x14:conditionalFormattings></ext></extLst></worksheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><conditionalFormatting sqref="F1"><cfRule priority="1" type="containsText" text="Memo"/>'
      + '</conditionalFormatting></worksheet>',
  });
  const expected = [
    { sheet: 'Rules', sheetIndex: 0, ranges: ['A1:B2', 'Z91:Z98'], type: 'expression', priority: '2', dxfId: '0',
      stopIfTrue: '1', formulas: ['A1>5'], style: { font: { bold: true, color: { theme: '2' } },
        fill: { patternType: 'solid', foreground: { rgb: 'FFFFFF00' } } } },
    { sheet: 'Rules', sheetIndex: 0, ranges: ['D2:D10'], type: 'colorScale', priority: '1', colorScale: {
      thresholds: [{ type: 'min' }, { type: 'percentile', val: '50' }, { type: 'max' }],
      colors: [{ rgb: 'FFFF0000' }, { theme: '3', tint: '0.5' }, { rgb: 'FF00FF00' }],
    } },
    { sheet: 'Rules', sheetIndex: 0, ranges: ['C1', 'C5:C8'], type: 'cellIs', priority: '3', operator: 'greaterThan', formulas: ['10'] },
  ];
  assert.deepEqual([...exportedWorkbookFormatRules(archive, 'Rules')], expected);
  assert.deepEqual([...exportedWorkbookFormatRules(archive)], [...expected,
    { sheet: 'Other', sheetIndex: 1, ranges: ['F1'], type: 'containsText', priority: '1', text: 'Memo' },
  ]);
  assert.throws(() => [...exportedWorkbookFormatRules(archive, 'Missing')], /EDITORS_TARGET_UNVERIFIED/u);
});

function chartDrawingFixture() {
  const marker = (name, row, col) => `<xdr:${name}><xdr:col>${col}</xdr:col><xdr:colOff>200</xdr:colOff>`
    + `<xdr:row>${row}</xdr:row><xdr:rowOff>100</xdr:rowOff></xdr:${name}>`;
  const frame = (id, name, relation) => '<xdr:graphicFrame><xdr:nvGraphicFramePr>'
    + `<xdr:cNvPr id="${id}" name="${name}"/></xdr:nvGraphicFramePr>`
    + `<a:graphic><a:graphicData><c:chart rel:id="${relation}"/></a:graphicData></a:graphic></xdr:graphicFrame>`;
  return {
    'xl/worksheets/_rels/sheet2.xml.rels': '<Relationships><Relationship Id="drawing" Type="ooxml/drawing" Target="../drawings/drawing1.xml"/></Relationships>',
    'xl/drawings/drawing1.xml': '<xdr:wsDr><xdr:twoCellAnchor>' + marker('from', 0, 3) + marker('to', 12, 8)
      + frame('31', 'Chart 1', 'first') + '</xdr:twoCellAnchor>'
      + '<xdr:oneCellAnchor>' + marker('from', 14, 3) + '<xdr:ext cx="5000" cy="8000"/>'
      + frame('32', 'Chart 2', 'second') + '</xdr:oneCellAnchor></xdr:wsDr>',
    'xl/drawings/_rels/drawing1.xml.rels': '<Relationships><Relationship Id="first" Type="ooxml/chart" Target="/xl/charts/chart2.xml"/>'
      + '<Relationship Id="second" Type="ooxml/chart" Target="../charts/chart1.xml"/>'
      + '<Relationship Id="unrelated" Type="ooxml/hyperlink" Target="https://example.invalid" TargetMode="External"/></Relationships>',
    'xl/charts/chart2.xml': '<c:chartSpace><c:chart><c:title><c:tx><c:rich><d:p><d:r><d:t>Revenue &amp; cost</d:t></d:r>'
      + '<d:br/><d:r><d:t>2026</d:t></d:r></d:p></c:rich></c:tx></c:title>'
      + '<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="2"/>'
      + '<c:cat><c:strRef><c:f>Notes!$A$2:$A$5</c:f></c:strRef></c:cat>'
      + '<c:val><c:numRef><c:f>Notes!$B$2:$B$5</c:f></c:numRef></c:val></c:ser></c:barChart><c:catAx/>'
      + '<c:lineChart><c:ser><c:idx val="3"/><c:val><c:numRef><c:f>Notes!$C$2:$C$5</c:f></c:numRef></c:val></c:ser></c:lineChart>'
      + '</c:plotArea></c:chart></c:chartSpace>',
    'xl/charts/chart1.xml': '<chartSpace><chart><title><tx><strRef><f>Notes!$B$1</f><strCache>'
      + '<pt idx="0"><v>Monthly</v></pt></strCache></strRef></tx></title><plotArea><pieChart/></plotArea></chart></chartSpace>',
  };
}

test('chart reading follows the selected drawing chain and rejects external chart targets', () => {
  const parts = chartDrawingFixture();
  const archive = fixtureArchive({
    ...parts,
    'xl/workbook.xml': '<workbook><sheets><sheet name="Charts" r:id="main"/><sheet name="No charts" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><drawing r:id="drawing"/></worksheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>',
  });
  const expected = [
    { sheet: 'Charts', sheetIndex: 0, exportId: '31', exportName: 'Chart 1', title: 'Revenue & cost\n2026',
      anchor: { type: 'twoCellAnchor', start: { row: 1, column: 4, rowOffsetEmu: '100', columnOffsetEmu: '200' },
        end: { row: 13, column: 9, rowOffsetEmu: '100', columnOffsetEmu: '200' } },
      plots: [
        { type: 'barChart', barDirection: 'col', series: [{ exportIndex: '2', references: { cat: 'Notes!$A$2:$A$5', val: 'Notes!$B$2:$B$5' } }] },
        { type: 'lineChart', series: [{ exportIndex: '3', references: { val: 'Notes!$C$2:$C$5' } }] },
      ] },
    { sheet: 'Charts', sheetIndex: 0, exportId: '32', exportName: 'Chart 2', title: 'Monthly', titleReference: 'Notes!$B$1',
      anchor: { type: 'oneCellAnchor', start: { row: 15, column: 4, rowOffsetEmu: '100', columnOffsetEmu: '200' },
        sizeEmu: { cx: '5000', cy: '8000' } },
      plots: [{ type: 'pieChart', series: [] }] },
  ];
  assert.deepEqual([...exportedWorkbookCharts(archive)], expected);
  assert.deepEqual([...exportedWorkbookCharts(archive, 'Charts')], expected);
  assert.deepEqual([...exportedWorkbookCharts(archive, 'No charts')], []);
  assert.throws(() => [...exportedWorkbookCharts(archive, 'charts')], /EDITORS_TARGET_UNVERIFIED/u);
  const external = fixtureArchive({
    ...parts,
    'xl/workbook.xml': '<workbook><sheets><sheet name="Charts" r:id="main"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><drawing r:id="drawing"/></worksheet>',
    'xl/drawings/_rels/drawing1.xml.rels': '<Relationships><Relationship Id="first" Type="ooxml/chart" '
      + 'Target="https://example.invalid/chart.xml" TargetMode="External"/></Relationships>',
  });
  assert.throws(() => [...exportedWorkbookCharts(external)], /EDITORS_OFFICE_EXPORT_INVALID/u);
});

test('mixed workbooks retain chart tabs in order and leave grid reads on worksheets', () => {
  const archive = fixtureArchive({
    ...chartDrawingFixture(),
    'xl/workbook.xml': '<workbook><sheets><sheet name="Full page" r:id="chart"/>'
      + '<sheet name="Notes" r:id="sheet"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="chart" Type="ooxml/chartsheet" Target="chartsheets/sheet9.xml"/>'
      + '<Relationship Id="sheet" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/chartsheets/sheet9.xml': '<chartsheet><drawing r:id="picture"/></chartsheet>',
    'xl/chartsheets/_rels/sheet9.xml.rels': '<Relationships><Relationship Id="picture" Type="ooxml/drawing" Target="../drawings/drawing2.xml"/></Relationships>',
    'xl/drawings/drawing2.xml': '<xdr:wsDr><xdr:absoluteAnchor><xdr:pos x="12" y="34"/><xdr:ext cx="500" cy="900"/>'
      + '<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="31" name="Full page chart"/></xdr:nvGraphicFramePr>'
      + '<a:graphic><a:graphicData><c:chart r:id="pie"/></a:graphicData></a:graphic>'
      + '</xdr:graphicFrame></xdr:absoluteAnchor></xdr:wsDr>',
    'xl/drawings/_rels/drawing2.xml.rels': '<Relationships><Relationship Id="pie" Type="ooxml/chart" Target="../charts/chart1.xml"/></Relationships>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="2"><c r="B2"><v>12</v></c></row></sheetData>'
      + '<conditionalFormatting sqref="B2"><cfRule type="cellIs" priority="1" operator="greaterThan"><formula>10</formula></cfRule></conditionalFormatting>'
      + '<drawing r:id="drawing"/></worksheet>',
  });

  assert.deepEqual(exportedWorkbookTabOrder(archive), [
    { name: 'Full page', state: 'visible', chartSheet: true }, { name: 'Notes', state: 'visible' },
  ]);
  assert.deepEqual([...exportedWorkbookMetadata(archive)], [
    { name: 'Full page', index: 0, state: 'visible', chartSheet: true },
    { name: 'Notes', index: 1, state: 'visible', usedRange: 'B2', frozenRows: 0, frozenColumns: 0, mergedRanges: [] },
  ]);
  const [standalone, ...embedded] = exportedWorkbookCharts(archive);
  assert.deepEqual(standalone, {
    sheet: 'Full page', sheetIndex: 0, chartSheet: true, exportId: '31', exportName: 'Full page chart',
    title: 'Monthly', titleReference: 'Notes!$B$1',
    anchor: { type: 'absoluteAnchor', positionEmu: { x: '12', y: '34' }, sizeEmu: { cx: '500', cy: '900' } },
    plots: [{ type: 'pieChart', series: [] }],
  });
  assert.deepEqual(embedded.map(({ sheet, sheetIndex, exportId }) => ({ sheet, sheetIndex, exportId })), [
    { sheet: 'Notes', sheetIndex: 1, exportId: '31' }, { sheet: 'Notes', sheetIndex: 1, exportId: '32' },
  ]);
  assert.deepEqual([...exportedWorkbookCharts(archive, 'Full page')], [standalone]);
  assert.deepEqual([...exportedWorkbookFormatRules(archive)].map(({ sheetIndex }) => sheetIndex), [1]);
  assert.deepEqual([...exportedWorkbookFormatRules(archive, 'Full page')], []);
  assert.deepEqual([...exportedSheetCells(archive, 'Notes', 'B2')], [{ cell: 'B2', value: 12 }]);
  assert.throws(() => [...exportedSheetCells(archive, 'Full page', 'B2')], /EDITORS_OFFICE_EXPORT_INVALID/u);
  assert.throws(() => [...exportedSheetCellRanges(archive, [{ sheet: 'Notes', range: 'B2' }, { sheet: 'Full page', range: 'B2' }])],
    /EDITORS_TARGET_UNVERIFIED/u);
});

test('batch cell reads page ordered ranges from one exact workbook download at a time', async t => {
  const text = 'a'.repeat(8000), otherText = 'b'.repeat(7500);
  const archive = fixtureArchive({
    ...chartDrawingFixture(),
    'xl/workbook.xml': '<workbook><sheets><sheet name="Notes" r:id="note"/><sheet name="O&apos;Reilly!" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="note" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/styles.xml': '<styleSheet><fonts><font/><font><b/></font></fonts><cellXfs><xf numFmtId="0"/><xf numFmtId="0" fontId="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet2.xml': `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`
      + '<row r="10"><c r="Y10" s="1"/></row></sheetData>'
      + '<dataValidations><dataValidation type="list" sqref="Z10:Z20"><formula1>&quot;Open,Closed&quot;</formula1></dataValidation></dataValidations>'
      + '<conditionalFormatting sqref="A1:A5"><cfRule type="containsText" priority="1" text="Open"/></conditionalFormatting><drawing r:id="drawing"/></worksheet>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData><row r="1"><c r="B1" t="inlineStr"><is><t>${otherText}</t></is></c></row></sheetData></worksheet>`,
  });
  const target = 'synthetic_range_book';
  const ranges = ['Notes!A1', "'O''Reilly!'!B1:B1", 'Notes!Z10', 'Notes!A1'];
  const parse = (input = {}) => parseWorkflow('read-sheet-cells', JSON.stringify({ url: target, ranges, ...input }));
  assert.throws(() => parse({ ranges: ['A1:B1'] }), /EDITORS_RANGE_INVALID/u);
  assert.throws(() => parse({ sheet: 'Notes' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ includeValidation: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ includeFormatting: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ ranges: ['Notes!A1:AZ999'] }), /EDITORS_RANGE_INVALID/u);
  const directory = await mkdtemp(join(tmpdir(), 'editor-sheet-batch-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'fixture.xlsx');
  await writeFile(filePath, archive);
  const url = `https://docs.google.com/spreadsheets/d/${target}/edit`;
  const ready = { state: 'ready', reason: 'none', sessionId: 'fixture', documentReference: url + '#gid=8',
    title: 'Fixture - Google Sheets', kind: 'trelio.browser-text/v1', scanLimited: false, nextControlsOffset: null };
  let menu = 0, downloads = 0;
  const item = index => ({ label: ['File', 'Download', 'Microsoft Excel (.xlsx)'][index], role: 'menuitem', x: index + 10, y: 1 });
  const perform = async (op, args) => {
    if (op === 'navigate') {
      assert.equal(args.url, url);
      return ready;
    }
    if (op === 'read-text') return { ...ready, frameId: String(menu), controls: [item(menu)] };
    assert.equal(args.frameId, String(menu));
    assert.equal(args.x, item(menu).x);
    if (op === 'click') { menu++; return ready; }
    assert.equal(op, 'download-attachment');
    assert.equal(menu, 2);
    menu = 0;
    downloads++;
    return { ...ready, kind: 'trelio.browser-file/v1', expiresAt: Date.now() + 10_000, filePath, sizeBytes: archive.length,
      sha256: createHash('sha256').update(archive).digest('hex'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  };
  const run = input => executeWorkflow('read-sheet-cells', parse(input), perform);
  const first = await run();
  assert.deepEqual(first, { representation: 'xlsx_export', rangeCount: 4, nextOffset: 1,
    items: [{ rangeIndex: 1, sheet: 'Notes', range: 'A1', cell: 'A1', value: text }] });
  const second = await run({ offset: first.nextOffset });
  assert.deepEqual(second, { representation: 'xlsx_export', rangeCount: 4, nextOffset: 3, items: [
    { rangeIndex: 2, sheet: "O'Reilly!", range: 'B1:B1', cell: 'B1', value: otherText },
    { rangeIndex: 3, sheet: 'Notes', range: 'Z10', empty: true },
  ] });
  assert.deepEqual(await run({ offset: second.nextOffset }), { representation: 'xlsx_export', rangeCount: 4, nextOffset: null,
    items: [{ rangeIndex: 4, sheet: 'Notes', range: 'A1', cell: 'A1', value: text }] });
  assert.equal(downloads, 3);
  await assert.rejects(run({ ranges: [...ranges, 'Missing!A1'] }), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(downloads, 4);
  assert.deepEqual(await run({ ranges: ['Notes!Z10', 'Notes!Z12:Z14'], includeValidation: true }), {
    representation: 'xlsx_export', rangeCount: 2, nextOffset: null, items: [
      { rangeIndex: 1, sheet: 'Notes', range: 'Z10', kind: 'dataValidation', ranges: ['Z10'], type: 'list', formula1: '"Open,Closed"' },
      { rangeIndex: 2, sheet: 'Notes', range: 'Z12:Z14', kind: 'dataValidation', ranges: ['Z12:Z14'], type: 'list', formula1: '"Open,Closed"' },
    ],
  });
  assert.equal(downloads, 5);
  assert.deepEqual(await run({ ranges: ['Notes!Y10:Z10'], includeFormatting: true, includeValidation: true }), {
    representation: 'xlsx_export', rangeCount: 1, nextOffset: null, items: [
      { rangeIndex: 1, sheet: 'Notes', range: 'Y10:Z10', cell: 'Y10', numberFormatId: 0, format: { font: { bold: true } } },
      { rangeIndex: 1, sheet: 'Notes', range: 'Y10:Z10', kind: 'dataValidation', ranges: ['Z10'], type: 'list', formula1: '"Open,Closed"' },
    ],
  });
  assert.equal(downloads, 6);
  const rulesCommand = 'read-workbook-format-rules';
  const rulesInput = parseWorkflow(rulesCommand, JSON.stringify({ url: target, sheet: 'Notes' }));
  assert.deepEqual(await executeWorkflow(rulesCommand, rulesInput, perform), { representation: 'xlsx_export', nextOffset: null,
    items: [{ sheet: 'Notes', sheetIndex: 0, ranges: ['A1:A5'], type: 'containsText', priority: '1', text: 'Open' }] });
  assert.equal(downloads, 7);
  const chartCommand = 'read-workbook-charts';
  const input = parseWorkflow(chartCommand, JSON.stringify({ url: target, sheet: 'Notes', offset: 1 }));
  const charts = await executeWorkflow(chartCommand, input, perform);
  assert.equal(downloads, 8);
  assert.equal(charts.representation, 'xlsx_export');
  assert.equal(charts.nextOffset, null);
  assert.deepEqual(charts.items.map(({ sheet, title, exportId }) => ({ sheet, title, exportId })),
    [{ sheet: 'Notes', title: 'Monthly', exportId: '32' }]);
  assert.throws(() => parseWorkflow(chartCommand, JSON.stringify({ url: `https://docs.google.com/document/d/${target}/edit` })),
    /EDITORS_TARGET_INVALID/u);
});

test('workbook structure verifies native gids for visible tabs and restores the original address', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-sheet-native-gid-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const order = ['Morning', 'Archive', 'Budget', 'Summary'];
  const gids = { Morning: '77', Budget: '31', Summary: '0' };
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_gid_book/edit';
  const tabUrl = name => `${book}#gid=${gids[name]}`;
  const { 'xl/worksheets/_rels/sheet2.xml.rels': budgetRelationships, ...chartParts } = chartDrawingFixture();
  const exported = tabOrder => fixtureArchive({
    ...chartParts,
    [`xl/worksheets/_rels/sheet${tabOrder.indexOf('Budget') + 1}.xml.rels`]: budgetRelationships,
    'xl/workbook.xml': '<workbook><sheets>' + tabOrder.map((name, index) => `<sheet name="${name}" r:id="tab${index}" sheetId="${41 + index}"`
      + `${name === 'Archive' ? ' state="hidden"' : ''}/>`).join('')
      + '</sheets><definedNames><definedName name="Review">\'Morning\'!$A$2:$B$3</definedName>'
      + '<definedName name="Totals">Budget!$C$5</definedName></definedNames></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>' + tabOrder.map((_, index) =>
      `<Relationship Id="tab${index}" Type="ooxml/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('') + '</Relationships>',
    ...Object.fromEntries(tabOrder.map((name, index) => [`xl/worksheets/sheet${index + 1}.xml`,
      '<worksheet>' + (name === 'Budget' ? '<sheetData><row r="2"><c r="B2"><v>7</v></c></row></sheetData>'
        + '<conditionalFormatting sqref="D1:D3"><cfRule type="cellIs" priority="1" operator="greaterThan">'
        + '<formula>7</formula></cfRule></conditionalFormatting><drawing r:id="drawing"/>' : '<sheetData/>') + '</worksheet>'])),
  });
  const normal = exported(order), changed = exported(['Morning', 'Archive', 'Summary', 'Budget']);
  const filePath = join(directory, 'fixture.xlsx');
  const command = 'read-workbook-structure';
  const start = `${book}?resourcekey=fixture-link`;
  const parse = (input = {}) => parseWorkflow(command, JSON.stringify({ url: start, ...input }));
  assert.equal(parse({ url: 'synthetic_gid_book' }).url, book);
  assert.throws(() => parse({ includeSheetIds: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ limit: 3 }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ view: 'tables' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse({ view: 'named-ranges', includeSheetIds: true }), /EDITORS_SPEC_INVALID/u);

  function browser({ reorder = false, wrongTarget = false, grid = undefined, selectedRows = 1000 } = {}) {
    let active = 'Morning', mode = 'editor', frame = 0, downloads = 0;
    let gridSelection = 0;
    // On the empty sheet Google selects the entire grid immediately, then
    // returns to A1 on a second shortcut. On the populated sheet the first
    // press selects only the data region.
    const fullSelection = () => gridSelection === (active === 'Budget' ? 2 : 1);
    const navigations = [], selections = [];
    const dialogs = [];
    const gridUi = grid === 'ru'
      ? { data: 'Данные', range: 'Сортировать диапазон', advanced: 'Расширенные настройки сортировки диапазонов',
        cancel: 'Отмена', sort: 'Сортировать', heading: 'Сортировка диапазона A1 – AA1000' }
      : { data: 'Data', range: 'So r t range ►', advanced: 'Advanced range s orting options',
        cancel: 'Cancel', sort: 'Sort', heading: 'Sort range from A1 to AA1000' };
    const state = () => ({ state: 'ready', reason: 'none', sessionId: 'gid-fixture', documentReference: tabUrl(active),
      title: 'Book - Google Sheets', kind: 'trelio.browser-text/v1', scanLimited: false, nextControlsOffset: null });
    const perform = async (op, args) => {
      if (op === 'navigate') {
        navigations.push(args.url);
        assert.equal(args.url, navigations.length === 1 ? start : start + '#gid=77');
        active = 'Morning';
        gridSelection = 0;
        return state();
      }
      if (op === 'read-text') {
        const controls = [];
        if (mode === 'file') controls.push({ role: 'menuitem', label: 'Download', x: 2, y: 1 });
        else if (mode === 'export') controls.push({ role: 'menuitem', label: 'Microsoft Excel (.xlsx)', x: 3, y: 1 });
        else if (mode === 'grid_data') controls.push({ role: 'menuitem', label: gridUi.range, x: 24, y: 1 });
        else if (mode === 'grid_range') controls.push(
          { role: 'menuitem', label: gridUi.range + ' by column A', x: 25, y: 1 },
          { role: 'menuitem', label: gridUi.advanced, x: 26, y: 1 });
        else if (mode === 'grid_dialog') controls.push(
          { role: 'button', label: gridUi.sort, x: 27, y: 1 },
          { role: 'button', label: gridUi.cancel, x: 28, y: 1 });
        else {
          controls.push({ role: 'menuitem', label: 'File', x: 1, y: 1 }, { role: 'button', label: 'All sheets', x: 4, y: 2 },
            // Some layouts omit the actual active sheet from the All sheets
            // menu and report its visible tab without a selected flag.
            { role: 'button', label: active, x: 9, y: 2 });
          if (grid && mode === 'editor') controls.push(
            { role: 'textbox', label: 'Sheet address', x: 22, y: 1 },
            { role: 'menuitem', label: gridUi.data, x: 23, y: 1 });
          if (mode === 'sheets') controls.push(...Object.keys(gids).flatMap((name, index) => name === active ? []
            : [{ role: 'menuitem', label: name, x: index + 10, y: 2 }]));
        }
        const fieldChecks = args.checks?.map(check => ({ id: check.id,
          state: fullSelection() && check.values[0] === `1:${selectedRows}` ? 'matches' : 'different' }));
        return { ...state(), frameId: String(++frame), controls, nextOffset: null,
          text: mode === 'grid_dialog' ? gridUi.heading : '', ...(fieldChecks && { fieldChecks }) };
      }
      assert.equal(args.frameId, String(frame));
      if (op === 'key') {
        if (args.key === 'Meta+A' || args.key === 'Control+A') {
          assert.equal(mode, 'editor');
          gridSelection++;
        } else {
          assert.equal(args.key, 'Escape');
          assert.ok(mode === 'sheets' || mode === 'grid_address');
          mode = 'editor';
        }
        return state();
      }
      if (op === 'click') {
        if (args.x === 1 && mode === 'editor') mode = 'file';
        else if (args.x === 2 && mode === 'file') mode = 'export';
        else if (args.x === 4 && mode === 'editor') mode = 'sheets';
        else if (args.x === 22 && mode === 'editor') mode = 'grid_address';
        else if (args.x === 23 && mode === 'editor') {
          assert.ok(fullSelection(), `whole-grid selection on ${active}, select-all count ${gridSelection}`);
          mode = 'grid_data';
        }
        else if (args.x === 24 && mode === 'grid_data') mode = 'grid_range';
        else if (args.x === 26 && mode === 'grid_range') {
          dialogs.push(['open', active]);
          mode = 'grid_dialog';
        }
        else if (args.x === 28 && mode === 'grid_dialog') {
          dialogs.push(['cancel', active]);
          mode = 'editor';
        }
        else {
          assert.equal(mode, 'sheets');
          const name = Object.keys(gids)[args.x - 10];
          assert.ok(name && name !== active);
          selections.push(name);
          if (!wrongTarget) active = name;
          gridSelection = 0;
          mode = 'editor';
        }
        return state();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(mode, 'export');
      mode = 'editor';
      const bytes = ++downloads === 2 && reorder ? changed : normal;
      await writeFile(filePath, bytes);
      return { ...state(), kind: 'trelio.browser-file/v1', expiresAt: Date.now() + 10_000, filePath, sizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    };
    return { perform, navigations, selections, dialogs, active: () => active, downloads: () => downloads };
  }
  const known = browser();
  const run = (fixture, input) => executeWorkflow(command, parse(input), fixture.perform);
  const page = await run(known, { includeSheetIds: true, limit: 3 });
  assert.equal(page.nextOffset, 3);
  assert.deepEqual(page.items.map(({ name, index, state, gid, url }) => ({ name, index, state, gid, url })), [
    { name: 'Morning', index: 0, state: 'visible', gid: '77', url: tabUrl('Morning') },
    { name: 'Archive', index: 1, state: 'hidden', gid: undefined, url: undefined },
    { name: 'Budget', index: 2, state: 'visible', gid: '31', url: tabUrl('Budget') },
  ]);
  assert.deepEqual(known.selections, ['Budget']);
  assert.equal(known.active(), 'Morning');
  assert.equal(known.downloads(), 2);
  const next = await run(browser(), { includeSheetIds: true, limit: 3, offset: page.nextOffset });
  assert.equal(next.nextOffset, null);
  assert.deepEqual(next.items.map(({ name, gid }) => [name, gid]), [['Summary','0']]);
  await assert.rejects(run(browser({ reorder: true }), { includeSheetIds: true, limit: 3 }), /EDITORS_EXPORT_UNVERIFIED/u);
  await assert.rejects(run(browser({ wrongTarget: true }), { includeSheetIds: true, limit: 3 }), /EDITORS_TARGET_UNVERIFIED/u);
  const basic = browser();
  assert.equal((await run(basic)).items.some(item => Object.hasOwn(item, 'gid')), false);
  assert.equal(basic.downloads(), 1);
  assert.deepEqual(basic.selections, []);
  const named = browser();
  const ranges = await run(named, { view: 'named-ranges', offset: 1 });
  assert.equal(ranges.representation, 'xlsx_export');
  assert.equal(ranges.nextOffset, null);
  assert.deepEqual(ranges.items, [
    { name: 'Totals', scope: { type: 'workbook' }, expression: 'Budget!$C$5', target: { sheet: 'Budget', range: 'C5' } },
  ]);
  assert.equal(named.downloads(), 1);
  assert.deepEqual(named.selections, []);

  const connector = (input = {}) => parseWorkflow(command, JSON.stringify({
    spreadsheet_url: start, spreadsheet_id: 'synthetic_gid_book', ...input,
  }));
  assert.equal(connector().navigationUrl, start);
  assert.deepEqual(connector({ includeSheetIds: true }), connector());
  assert.throws(() => connector({ includeSheetIds: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.equal(connector({ spreadsheet_url: null }).url, book);
  assert.equal(connector({ spreadsheet_url: 'synthetic_gid_book' }).url, book);
  assert.throws(() => connector({ spreadsheet_id: 'wrong_workbook_123' }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => connector({ charts_only: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => connector({ include_conditional_format_rules: 1 }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => connector({ offset: -1 }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => connector({ url: book }), /EDITORS_SPEC_INVALID/u);
  const readConnector = (fixture, options) => executeWorkflow(command, connector(options), fixture.perform);
  const quick = browser();
  const brief = await readConnector(quick, { includeSheetIds: false, include_conditional_format_rules: true, limit: 3 });
  assert.deepEqual(quick.selections, []);
  assert.equal(quick.downloads(), 1);
  assert.equal(brief.nextOffset, 3);
  assert.ok(brief.sheets.every(sheet => !('sheetId' in sheet.properties) && !('url' in sheet)
    && !('rowCount' in (sheet.properties.gridProperties ?? {}))));
  const metadataFixture = browser();
  const metadata = await readConnector(metadataFixture, { include_conditional_format_rules: true, limit: 3 });
  assert.equal(metadata.representation, 'xlsx_export');
  assert.deepEqual(brief.sheets.map(s => [s.properties.title, s.conditionalFormats]),
    metadata.sheets.map(s => [s.properties.title, s.conditionalFormats]));
  assert.equal(metadata.spreadsheetId, 'synthetic_gid_book');
  assert.equal(metadata.spreadsheetUrl, book);
  assert.deepEqual(metadata.properties, { title: 'Book' });
  assert.equal(metadata.nextOffset, 3);
  assert.deepEqual(metadata.sheets.map(sheet => [sheet.properties.title, sheet.properties.sheetId, sheet.properties.hidden]),
    [['Morning', 77, false], ['Archive', undefined, true], ['Budget', 31, false]]);
  const budgetMetadata = metadata.sheets[2];
  assert.equal(budgetMetadata.url, tabUrl('Budget'));
  assert.equal(budgetMetadata.charts[0].title, 'Revenue & cost\n2026');
  assert.equal(budgetMetadata.charts[0].exportId, '31');
  assert.ok(budgetMetadata.charts[0].plots.length);
  assert.ok(!Object.hasOwn(budgetMetadata.charts[0], 'chartId'));
  assert.deepEqual(budgetMetadata.conditionalFormats,
    [{ ranges: ['D1:D3'], type: 'cellIs', priority: '1', operator: 'greaterThan', formulas: ['7'] }]);
  assert.deepEqual(metadata.sheets[1].conditionalFormats, []);
  assert.deepEqual(metadataFixture.selections, ['Budget']);
  assert.equal(metadataFixture.active(), 'Morning');

  const summary = await readConnector(browser(), { charts_only: true, include_conditional_format_rules: true, offset: 2, limit: 1 });
  const chartSheet = summary.sheets[0];
  assert.equal(chartSheet.properties.sheetId, 31);
  assert.deepEqual(chartSheet.charts.map(({ exportId, title }) => [exportId, title]),
    [['31', 'Revenue & cost\n2026'], ['32', 'Monthly']]);
  assert.ok(!Object.hasOwn(chartSheet.charts[0], 'plots'));
  assert.ok(!Object.hasOwn(chartSheet.charts[0], 'anchor'));
  assert.ok(!Object.hasOwn(chartSheet, 'conditionalFormats'));
  const connectorTail = await readConnector(browser(), { offset: summary.nextOffset });
  assert.equal(connectorTail.sheets[0].properties.sheetId, 0);
  assert.equal(connectorTail.nextOffset, null);
  await assert.rejects(readConnector(browser({ reorder: true }), { charts_only: true }), /EDITORS_EXPORT_UNVERIFIED/u);
  for (const language of ['en', 'ru']) {
    const fixture = browser({ grid: language });
    const gridPage = await readConnector(fixture, { limit: 3 });
    assert.deepEqual(gridPage.sheets.map(sheet => sheet.usedRange), [null, null, 'B2']);
    assert.deepEqual(gridPage.sheets.map(sheet => sheet.properties.gridProperties?.rowCount), [1000, undefined, 1000]);
    assert.deepEqual(gridPage.sheets.map(sheet => sheet.properties.gridProperties?.columnCount), [27, undefined, 27]);
    assert.deepEqual(fixture.dialogs, [['open', 'Morning'], ['cancel', 'Morning'], ['open', 'Budget'], ['cancel', 'Budget']]);
    assert.equal(fixture.active(), 'Morning');
    assert.deepEqual(fixture.navigations, [start, start + '#gid=77']);
  }
  const mismatched = browser({ grid: 'en', selectedRows: 1001 });
  const incomplete = await readConnector(mismatched, { limit: 1 });
  assert.equal(incomplete.sheets[0].properties.gridProperties?.rowCount, undefined);
  assert.deepEqual(mismatched.dialogs, [['open', 'Morning'], ['cancel', 'Morning']]);
  assert.deepEqual(mismatched.navigations, [start, start + '#gid=77']);
});

test('Sheets appendDimension verifies the native row footer or right-hand column action before one write', async t => {
  const command = 'batch-update-spreadsheet';
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_append_dimensions/edit';
  const url = book + '#gid=8';
  const request = (length = 3, dimension = 'ROWS') => ({ appendDimension: { sheetId: 8, dimension, length } });
  const parse = (...requests) => parseWorkflow(command, JSON.stringify({ spreadsheet_url: book, requests }));
  assert.throws(() => parse(request(0)), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse(request(18_279, 'COLUMNS')), { code: 'EDITORS_RANGE_INVALID' });
  const directory = await mkdtemp(join(tmpdir(), 'sheet-append-dimensions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workbook = (value, hiddenTail = false) => fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" sheetId="1" r:id="main"/><sheet name="Other" sheetId="2" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet>' + (hiddenTail ? '<cols><col min="26" max="26" hidden="1"/></cols>' : '')
      + '<sheetData><row r="1"><c r="A1"><v>41</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': `<worksheet><sheetData><row r="1"><c r="A1"><v>${value}</v></c></row></sheetData></worksheet>`,
  });
  const before = workbook(7), changed = workbook(8), hidden = workbook(7, true);
  for (const mode of ['ok', 'lost_reply', 'wrong_count', 'wrong_size', 'neighbor_changed',
    'columns_ok', 'columns_ru', 'columns_lost_reply', 'columns_wrong_count', 'columns_wrong_size',
    'columns_hidden_tail', 'columns_oversize']) await t.test(mode, async () => {
    const appendsColumns = mode.startsWith('columns_');
    const russian = mode === 'columns_ru';
    const wrongCount = mode === 'columns_wrong_count';
    const newColumns = mode === 'columns_oversize' ? 27 : 3;
    let rows = 100, selection = 'A1', fieldValue = '1000', focus, allCount = 0, atBottom = false, menu = 'editor';
    let columns = 26;
    let frameNumber = 0, clicks = 0;
    const identity = { state: 'ready', sessionId: 'grid-append-fixture', documentReference: url };
    const control = (label, role, x) => ({ label, role, x, y: 1 });
    const addressField = 'Sheet address', rowField = 'Number of rows to add';
    const file = control('File', 'menuitem', 1), add = control('Add', 'button', 9);
    const insert = control(russian ? 'Вставка' : 'Insert', 'menuitem', 12);
    const perform = async (op, args) => {
      if (op === 'navigate') { assert.equal(args.url, url); return identity; }
      if (op === 'read-text') {
        const views = {
          editor: [file, { ...control('Rows', 'option', 13), selected: true }, insert,
            control(addressField, 'textbox', 4), control(russian ? 'Данные' : 'Data', 'menuitem', 5),
            ...(atBottom ? [control(rowField, 'textbox', 8), add] : [])],
          file: [control('Download', 'menuitem', 2)], export: [control('Microsoft Excel (.xlsx)', 'menuitem', 3)],
          data: [control(russian ? 'Сортировать диапазон ►' : 'So r t range ►', 'menuitem', 6)],
          sort: [control(russian ? 'Расширенные настройки сортировки диапазонов' : 'Advanced range s orting options', 'menuitem', 7)],
          dialog: [control(russian ? 'Отмена' : 'Cancel', 'button', 10), control(russian ? 'Сортировать' : 'Sort', 'button', 11)],
          insert: [control(russian ? 'Столбцы ►' : 'C o lumns ►', 'menuitem', 14)],
          columns: [control('Insert 3 columns left', 'menuitem', 15), control(wrongCount ? 'Insert 1 column right'
            : russian ? 'Вставить столбцы справа: 3' : 'Insert 3 c olumns right', 'menuitem', 16)],
        };
        let controls = views[menu];
        if (args.controlMatch) {
          const marker = args.controlMatch;
          if (marker.className === 'addRowsButton-ltr') {
            assert.deepEqual(marker.labels, ['Add', 'Добавьте']);
            controls = controls.filter(item => item === add);
          } else if (marker.id === 'docs-file-menu') controls = controls.filter(item => item === file);
          else if (marker.id === 'docs-insert-menu') controls = controls.filter(item => item === insert);
          else if (marker.descendantClass === 'docs-icon-editors-ia-download') controls = controls.filter(item => item.x === 2);
          else if (marker.descendantClass === 'docs-icon-editors-ia-vertical-columns') controls = controls.filter(item => item.x === 14);
          else assert.fail(JSON.stringify(marker));
        }
        if (args.controlQuery) controls = controls.filter(item =>
          item.label.toLowerCase().includes(args.controlQuery.toLowerCase()));
        return { ...identity, kind: 'trelio.browser-text/v1', title: 'Book - Google Sheets', frameId: String(++frameNumber),
          width: 1400, height: 980, scanLimited: false, nextControlsOffset: null, nextOffset: null, controls,
          text: menu === 'dialog' ? (russian ? 'Сортировка диапазона A1 – ' : 'Sort range from A1 to ')
            + (columns === 26 ? 'Z' : 'AC') + rows : '',
          fieldChecks: args.checks?.map(check => ({ id: check.id,
            state: check.values.includes(check.label === addressField ? selection
              : mode === 'wrong_count' && fieldValue === '3' ? '4' : fieldValue) ? 'matches' : 'different' })) };
      }
      assert.equal(args.frameId, String(frameNumber));
      if (op === 'click') {
        switch (args.x) {
          case 1: menu = 'file'; break;
          case 2: menu = 'export'; break;
          case 4: focus = 'address'; allCount = 0; break;
          case 5: menu = 'data'; break;
          case 6: menu = 'sort'; break;
          case 7: menu = 'dialog'; break;
          case 8: focus = 'count'; break;
          case 9:
            assert.equal(selection, `A${rows}`);
            assert.equal(fieldValue, '3');
            clicks++;
            assert.equal(clicks, 1);
            if (mode !== 'wrong_size') rows += Number(fieldValue);
            if (mode === 'lost_reply') return { ...identity, state: 'error', reason: 'stale_frame' };
            break;
          case 10: menu = 'editor'; break;
          case 12: menu = 'insert'; break;
          case 14: menu = 'columns'; break;
          case 16:
            assert.equal(selection, 'X100:Z100');
            clicks++;
            assert.equal(clicks, 1);
            menu = 'editor';
            if (mode !== 'columns_wrong_size') columns += newColumns;
            if (mode === 'columns_lost_reply') return { ...identity, state: 'error', reason: 'stale_frame' };
            break;
          default: assert.fail('Unexpected click ' + args.x);
        }
      } else if (op === 'key') {
        if (args.key === 'Escape') {
          focus = undefined;
          if (menu === 'columns') menu = 'insert';
          else if (menu === 'insert') menu = 'editor';
        }
        else if (args.key === 'Enter') { assert.equal(focus, 'address'); focus = undefined; }
        else {
          assert.ok(['Control+A', 'Meta+A'].includes(args.key));
          if (!focus) selection = ++allCount === 1 ? 'A1' : `1:${rows}`;
        }
      } else if (op === 'type-text') {
        if (focus === 'address') { selection = args.text; atBottom = false; }
        else { assert.equal(focus, 'count'); fieldValue = args.text; }
      } else if (op === 'scroll') {
        assert.equal(selection, `A${rows}`);
        atBottom = true;
      } else {
        assert.equal(op, 'download-attachment');
        assert.equal(menu, 'export');
        menu = 'editor';
        const bytes = mode === 'columns_hidden_tail' ? hidden : mode === 'neighbor_changed' && clicks ? changed : before;
        const filePath = join(directory, mode + '.xlsx');
        await writeFile(filePath, bytes);
        return { ...identity, kind: 'trelio.browser-file/v1', filePath, sizeBytes: bytes.length,
          expiresAt: Date.now() + 10_000, sha256: createHash('sha256').update(bytes).digest('hex'),
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
      }
      return identity;
    };
    const run = () => executeWorkflow(command, parse(appendsColumns ? request(newColumns, 'COLUMNS') : request()),
      perform, { controlMatchEnabled: true });
    const notDispatched = ['wrong_count', 'columns_wrong_count', 'columns_hidden_tail', 'columns_oversize'].includes(mode);
    if (['columns_ok', 'columns_ru', 'columns_lost_reply'].includes(mode)) {
      const result = await run();
      assert.deepEqual(result.batch.steps, [{ request: 'appendDimension', sheetId: 8, range: 'AA:AC',
        outcome: 'verified', columnsAdded: 3, gridProperties: { rowCount: 100, columnCount: 29 } }]);
    } else if (mode === 'ok' || mode === 'lost_reply') {
      const result = await run();
      assert.deepEqual(result.batch.steps, [{ request: 'appendDimension', sheetId: 8, range: '101:103',
        outcome: 'verified', rowsAdded: 3, gridProperties: { rowCount: 103, columnCount: 26 } }]);
    } else {
      await assert.rejects(run, error => {
        assert.equal(error.outcome, notDispatched ? 'not_dispatched' : 'unknown');
        assert.equal(error.batch.stoppedAt, 1);
        return true;
      });
    }
    assert.equal(clicks, notDispatched ? 0 : 1);
  });
});

test('CSV MIME and TSV export the physical first tab while legacy CSV follows the supplied gid', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-delimited-first-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const book = 'https://docs.google.com/spreadsheets/d/synthetic_csv_book/edit';
  const firstUrl = book + '#gid=987';
  const secondUrl = book + '#gid=0';
  const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const first = 'First physical sheet', second = 'Selected sheet';
  for (const { request, openedUrl = secondUrl, firstState = 'visible', secondState = 'visible',
    currentMenuLabel = second, wanted = ['xlsx', firstUrl], errorCode, russian = false, firstIsChart = false } of [
    { request: { mime_type: 'text/csv' } },
    { request: { mime_type: 'text/csv' }, openedUrl: firstUrl },
    { request: { mime_type: 'text/csv' }, openedUrl: firstUrl, currentMenuLabel: 'Unexpected sheet',
      wanted: ['xlsx'], errorCode: 'EDITORS_TARGET_UNVERIFIED' },
    { request: { format: 'csv' }, wanted: [secondUrl] },
    { request: { mime_type: 'text/csv' }, firstState: 'hidden', wanted: ['xlsx'], errorCode: 'EDITORS_FIRST_SHEET_HIDDEN' },
    { request: { mime_type: 'text/csv' }, firstIsChart: true, wanted: ['xlsx'], errorCode: 'EDITORS_TARGET_UNVERIFIED' },
    { request: { mime_type: 'text/csv' }, openedUrl: firstUrl, secondState: 'hidden' },
    { request: { mime_type: 'text/tab-separated-values' } },
    { request: { format: 'tsv' }, russian: true },
    { request: { format: 'tsv' }, firstState: 'hidden', wanted: ['xlsx'], errorCode: 'EDITORS_FIRST_SHEET_HIDDEN' },
  ]) {
    const tsv = request.format === 'tsv' || request.mime_type === 'text/tab-separated-values';
    const expectedMime = tsv ? 'text/tab-separated-values' : 'text/csv';
    const archive = fixtureArchive({
      'xl/workbook.xml': `<workbook><sheets><sheet name="${first}" r:id="main" state="${firstState}"/><sheet name="${second}" r:id="other" state="${secondState}"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': '<Relationships>' + (firstIsChart
        ? '<Relationship Id="main" Type="ooxml/chartsheet" Target="chartsheets/sheet2.xml"/>'
        : '<Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/>')
        + '<Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    });
    const filename = join(directory, 'internal.xlsx');
    let url = openedUrl, view = 'editor';
    const transfers = [];
    const item = (label, x, role = 'menuitem') => ({ label, role, x, y: 1 });
    const perform = async (op, args) => {
      const observed = { state: 'ready', sessionId: 'csv-test', title: 'Book', frameId: 'frame',
        documentReference: url, nextControlsOffset: null, scanLimited: false, text: '' };
      if (op === 'navigate') { assert.equal(args.url, openedUrl); return observed; }
      if (op === 'key') {
        assert.equal(args.key, 'Escape');
        assert.equal(view, 'sheets');
        view = 'editor';
        return observed;
      }
      if (op === 'click') {
        switch (args.x) {
          case 1: view = 'file'; break;
          case 2: view = 'download'; break;
          case 3: assert.equal(secondState, 'visible'); view = 'sheets'; break;
          case 4: url = firstUrl; view = 'editor'; break;
          default: assert.fail('Unexpected editor input');
        }
        return observed;
      }
      if (op === 'download-attachment') {
        view = 'editor';
        if (args.x === 5) {
          assert.equal(args.temporaryMimeType, xlsxMime);
          transfers.push('xlsx');
          await writeFile(filename, archive);
          return { ...observed, kind: 'trelio.browser-file/v1', mimeType: xlsxMime, filePath: filename,
            expiresAt: Date.now() + 60_000, sizeBytes: archive.length, sha256: createHash('sha256').update(archive).digest('hex') };
        }
        assert.equal(args.x, tsv ? 8 : 6);
        transfers.push(url);
        return { ...observed, kind: 'trelio.browser-file/v1', mimeType: expectedMime };
      }
      assert.equal(op, 'read-text');
      const menus = {
        editor: [item(russian ? 'Файл' : 'File', 1), item('All sheets', 3, 'button'), item(first, 9, 'button')],
        file: [item(russian ? 'Скачать' : 'Download', 2)],
        // The localized TSV label can have a mnemonic split and no prefix.
        // Its fallback observation must not select the nearby CSV entry.
        download: [item('Microsoft Excel (.xlsx)', 5), item(russian ? 'Формат CSV' : 'Comma-separated values (.csv)', 6),
          item(russian ? 'T SV (текущий лист)' : 'Tab-separated values (.tsv)', 8)],
        sheets: url === firstUrl ? [item(currentMenuLabel, 7)] : [item(first, 4)],
      };
      return { ...observed, controls: menus[view].filter(control => !args.controlQuery
        || control.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
    };
    const spec = parseWorkflow('export-file', JSON.stringify({ url: openedUrl, ...request }));
    const output = executeWorkflow('export-file', spec, perform, { temporaryDownloads: true });
    if (errorCode) await assert.rejects(output, { code: errorCode, stage: tsv ? 'tsv_first_sheet' : 'csv_first_sheet' });
    else assert.equal((await output).mimeType, expectedMime);
    assert.deepEqual(transfers, wanted);
  }
});

test('an exact document tab supplies export ranges and verified native paragraph indices', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-document-tab-range-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'fixture.docx');
  const archive = fixtureArchive({
    'word/document.xml': '<w:document><w:body>'
      + '<w:p><w:bookmarkStart w:id="0" w:name="heading"/><w:bookmarkEnd w:id="0"/>'
      + '<w:r><w:rPr><w:b/></w:rPr><w:t>l😀</w:t></w:r></w:p>'
      + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Table text does not shift the paragraph sequence</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '<w:p/><w:p><w:r><w:t>last</w:t><w:footnoteReference w:id="4"/></w:r></w:p>'
      + '<w:sectPr><w:headerReference w:type="default" r:id="header"/>'
      + '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:body></w:document>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="linked" Type="ooxml/footnotes" Target="footnotes.xml"/>'
      + '<Relationship Id="header" Type="ooxml/header" Target="header1.xml"/></Relationships>',
    'word/footnotes.xml': '<w:footnotes><w:footnote w:id="4"><w:p><w:r><w:t>Source 📄</w:t></w:r></w:p></w:footnote></w:footnotes>',
    'word/header1.xml': '<w:hdr><w:p><w:r><w:t>Tab header</w:t></w:r></w:p></w:hdr>',
  });
  const plainArchive = fixtureArchive({
    'word/document.xml': '<w:document><w:body>'
      + '<w:p><w:r><w:t>l😀</w:t></w:r></w:p><w:p/>'
      + '<w:p><w:r><w:t>last</w:t></w:r></w:p></w:body></w:document>',
  });
  const id = 'synthetic_doc_tab_book', tabId = 't.check', command = 'read-document-structure';
  const base = `https://docs.google.com/document/d/${id}/edit`;
  const url = base + '?tab=' + tabId;
  const mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const parse = (input = {}, tool = command) => parseWorkflow(tool, JSON.stringify({ url: id, tabId, ...input }));
  const spec = parse({ url: base + '?resourcekey=synthetic#heading=h.check' });
  assert.equal(spec.url, url);
  assert.equal(spec.navigationUrl, url + '&resourcekey=synthetic#heading=h.check');
  assert.throws(() => parse({ url: base + '?tab=t.other' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parse({ tabId: 'other' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parse({ exportedIndexWithin: 0, paragraph: 1 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ exportedIndexWithin: -1 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ view: 'footnotes', paragraph: 1 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ view: 'headers-footers', exportedIndexWithin: 0 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ view: 'text-runs', paragraph: 1 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ view: 'sections', exportedIndexWithin: 0 }), { code: 'EDITORS_SPEC_INVALID' });

  function run(spec, tool = command, { wrongTab = false, changeAfter = 0, plainText, textArchive } = {}) {
    let menu = 0, frameId = 0, downloaded = 0;
    const nativeText = plainText === undefined ? undefined : Buffer.from(plainText);
    const textFirst = spec.connectorDocumentText === true;
    const sources = [
      { label: 'Microsoft Word (.docx)', mime: mimeType, bytes: textArchive ?? (nativeText ? plainArchive : archive) },
      ...(nativeText ? [{ label: 'Plain text (.txt)', mime: 'text/plain', bytes: nativeText }] : []),
    ];
    if (textFirst) sources.reverse();
    const perform = async (op, args) => {
      const current = { state: 'ready', sessionId: 'doc-tab', title: 'Fixture',
        documentReference: wrongTab || changeAfter && downloaded >= changeAfter ? base + '?tab=t.other' : url,
        nextControlsOffset: null, scanLimited: false };
      if (op === 'navigate') {
        assert.equal(args.url, spec.navigationUrl ?? url);
        return current;
      }
      if (op === 'read-text') {
        const labels = ['File', 'Download', sources[downloaded]?.label];
        return { ...current, frameId: String(++frameId),
          controls: [{ role: 'menuitem', label: labels[menu], x: menu + 1, y: 1 }] };
      }
      assert.equal(args.frameId, String(frameId));
      assert.equal(args.x, menu + 1);
      if (op === 'click') { menu++; return current; }
      assert.equal(op, 'download-attachment');
      assert.equal(menu, 2);
      assert.ok(downloaded < sources.length);
      const { mime, bytes: exported } = sources[downloaded];
      assert.equal(args.temporaryMimeType, mime);
      await writeFile(filePath, exported);
      downloaded++;
      menu = 0;
      return { ...current, kind: 'trelio.browser-file/v1', filePath, mimeType: mime, sizeBytes: exported.length,
        sha256: createHash('sha256').update(exported).digest('hex'), expiresAt: Date.now() + 10_000 };
    };
    return executeWorkflow(tool, spec, perform, { temporaryDownloads: true });
  }
  const paragraphs = [
    { kind: 'paragraph', text: 'l😀', offset: 0, endOffset: 3, paragraph: 1 },
    { kind: 'paragraph', text: '', offset: 4, endOffset: 4, paragraph: 2 },
    { kind: 'paragraph', text: 'last', offset: 5, endOffset: 9, paragraph: 3 },
  ];
  const envelope = { representation: 'docx_export', offsetUnit: 'utf16_paragraph_text', tabId, url, nextOffset: null };
  assert.deepEqual(await run({ ...spec, view: 'text' }), { ...envelope, items: paragraphs });
  const runs = parse({ view: 'text-runs' });
  const tableText = 'Table text does not shift the paragraph sequence';
  const runEnvelope = { ...envelope, offsetUnit: 'utf16_within_paragraph' };
  assert.deepEqual(await run(runs), { ...runEnvelope, items: [
    { path: [1], offset: 0, endOffset: 3, text: 'l😀', style: { bold: true } },
    { path: [2, 1, 1, 1], offset: 0, endOffset: tableText.length, text: tableText },
    { path: [4], offset: 0, endOffset: 4, text: 'last' },
  ] });
  assert.deepEqual(await run({ ...runs, offset: 2 }), { ...runEnvelope, items: [
    { path: [4], offset: 0, endOffset: 4, text: 'last' },
  ] });
  await assert.rejects(run(runs, command, { changeAfter: 1 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  const footnotes = parse({ view: 'footnotes' });
  const footnoteEnvelope = { ...envelope, offsetUnit: 'utf16_footnote_paragraph_text' };
  assert.deepEqual(await run(footnotes, command), { ...footnoteEnvelope, items: [{ exportId: '4', blocks: [
    { kind: 'paragraph', text: 'Source 📄', offset: 0, endOffset: 9 },
  ] }] });
  assert.deepEqual(await run({ ...footnotes, offset: 1 }), { ...footnoteEnvelope, items: [] });
  const headers = parse({ view: 'headers-footers' });
  assert.deepEqual(await run(headers), { ...envelope, offsetUnit: 'utf16_header_footer_paragraph_text', items: [
    { section: 1, kind: 'header', variant: 'default', exportId: 'header', blocks: [
      { kind: 'paragraph', text: 'Tab header', offset: 0, endOffset: 10 },
    ] },
  ] });
  const sections = parse({ view: 'sections' });
  const sectionEnvelope = { representation: 'docx_export', tabId, url, nextOffset: null };
  assert.deepEqual(await run(sections), { ...sectionEnvelope, items: [
    { section: 1, endBlock: 4, page: { widthTwips: 15840, heightTwips: 12240, orientation: 'landscape' } },
  ] });
  assert.deepEqual(await run({ ...sections, offset: 1 }), { ...sectionEnvelope, items: [] });
  await assert.rejects(run(sections, command, { changeAfter: 1 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  for (const [exportedIndexWithin, paragraph] of [[2, 0], [3, 0], [4, 1], [5, 2], [9, 2]]) {
    assert.deepEqual(await run(parse({ exportedIndexWithin })), { ...envelope, items: [paragraphs[paragraph]] });
  }
  await assert.rejects(run(parse({ exportedIndexWithin: 10 })), { code: 'EDITORS_RANGE_INVALID' });
  const find = 'find-exported-document-range';
  assert.deepEqual(await run(parse({ search: 'last' }, find), find), {
    ...envelope, items: [{ paragraph: 3, startOffset: 5, endOffset: 9 }],
  });
  const matches = [{ paragraph: 1, startOffset: 0, endOffset: 1 }, { paragraph: 3, startOffset: 5, endOffset: 6 }];
  assert.deepEqual(await run(parse({ search: 'l' }, find), find), { ...envelope, items: matches });
  assert.deepEqual(await run(parse({ search: 'l', instance: 2 }, find), find), { ...envelope, items: matches.slice(1) });
  assert.deepEqual(await run(parse({ search: 'l', instance: 3 }, find), find), { ...envelope, items: [] });
  assert.throws(() => parse({ search: 'l', instance: 0 }, find), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ search: 'l', instance: '2' }, find), { code: 'EDITORS_SPEC_INVALID' });

  assert.throws(() => parse({ index_within: 0 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ index_within: 5, exportedIndexWithin: 3 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ index_within: 5, view: 'tables' }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseWorkflow(command, JSON.stringify({ url: base, index_within: 5 })),
    { code: 'EDITORS_TARGET_INVALID' });
  const nativeEnvelope = { ...envelope, offsetUnit: 'utf16_google_docs_body' };
  const nativeParagraphs = [
    { kind: 'paragraph', paragraph: 1, text: 'l😀', startIndex: 1, endIndex: 5 },
    { kind: 'paragraph', paragraph: 2, text: '', startIndex: 5, endIndex: 6 },
    { kind: 'paragraph', paragraph: 3, text: 'last', startIndex: 6, endIndex: 11 },
  ];
  const plain = { plainText: 'l😀\r\n\r\nlast\r\n' };
  const nativeSearch = (search, options = {}) => parse({ search, nativeIndices: true, ...options }, find);
  const nativeMatches = [{ startIndex: 1, endIndex: 2 }, { startIndex: 6, endIndex: 7 }];
  assert.deepEqual(await run(nativeSearch('l'), find, plain), { ...nativeEnvelope, items: nativeMatches });
  assert.deepEqual(await run(nativeSearch('l', { instance: 2 }), find, plain), {
    ...nativeEnvelope, items: nativeMatches.slice(1),
  });
  assert.deepEqual(await run(nativeSearch('l', { instance: 3 }), find, plain), { ...nativeEnvelope, items: [] });
  assert.deepEqual(await run(nativeSearch('😀\n\nl'), find, plain), {
    ...nativeEnvelope, items: [{ startIndex: 2, endIndex: 7 }],
  });
  assert.deepEqual(await run(nativeSearch('last\n'), find, { plainText: 'l😀\n\nlast' }), {
    ...nativeEnvelope, items: [{ startIndex: 6, endIndex: 11 }],
  });
  const aliased = { document_id: id, document_url: url, tab_id: tabId, text_to_find: '😀' };
  const parseAlias = values => parseWorkflow(find, JSON.stringify(values));
  const resolved = (startIndex, endIndex, matchedText) => ({
    ...nativeEnvelope, documentId: id, document_url: url, resolvedRange: { tabId, startIndex, endIndex, matchedText },
  });
  const missing = { ...nativeEnvelope, documentId: id, document_url: url, resolvedRange: null, items: [] };
  assert.deepEqual(await run(parseAlias(aliased), find, plain), {
    ...resolved(2, 4, '😀'), items: [{ startIndex: 2, endIndex: 4 }],
  });
  assert.deepEqual(await run(parseAlias({ ...aliased, text_to_find: 'l' }), find, plain),
    { ...resolved(1, 2, 'l'), items: nativeMatches });
  assert.deepEqual(await run(parseAlias({ ...aliased, instance: 2 }), find, plain), missing);

  // The drawing/table can shift later native indices. An explicit occurrence
  // fully before the table is still verifiable from the two export prefixes.
  const mixed = { textArchive: archive, plainText: `l😀\r\n${tableText}\r\n\r\nlast\r\n` };
  const exactFirst = parseAlias({ ...aliased, instance: 1 });
  assert.deepEqual(await run(exactFirst, find, mixed), {
    ...resolved(2, 4, '😀'), items: [{ startIndex: 2, endIndex: 4 }],
  });
  for (const query of [
    parseAlias(aliased), parseAlias({ ...aliased, instance: 2 }),
    parseAlias({ ...aliased, instance: 1, text_to_find: tableText }),
    parseAlias({ ...aliased, instance: 1, text_to_find: '😀\nTable' }),
    parseAlias({ ...aliased, instance: 1, text_to_find: 'last' }),
  ]) {
    await assert.rejects(run(query, find, mixed), { code: 'EDITORS_UI_UNSUPPORTED' });
  }
  const laterDifference = { plainText: 'l😀\n\nSecond 😀\nTable', textArchive: fixtureArchive({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>l😀</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Second 😀</w:t></w:r></w:p><w:tbl/></w:body></w:document>',
  }) };
  assert.deepEqual(await run(exactFirst, find, laterDifference), {
    ...resolved(2, 4, '😀'), items: [{ startIndex: 2, endIndex: 4 }],
  });
  await assert.rejects(run(parseAlias({ ...aliased, instance: 2 }), find, laterDifference),
    { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(exactFirst, find, { ...mixed, plainText: 'x' + mixed.plainText }),
    { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(exactFirst, find, { ...mixed, changeAfter: 2 }),
    { code: 'EDITORS_TARGET_UNVERIFIED' });
  const uncertainBookmark = fixtureArchive({ 'word/document.xml': '<w:document><w:body>'
    + '<w:p><w:bookmarkStart w:id="0"/><w:bookmarkEnd w:id="2"/><w:r><w:t>l😀</w:t></w:r></w:p>'
    + '</w:body></w:document>' });
  await assert.rejects(run(exactFirst, find, { ...mixed, textArchive: uncertainBookmark }),
    { code: 'EDITORS_UI_UNSUPPORTED' });
  assert.throws(() => parse({ search: 'x', connectorRange: true }, find), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseAlias({ ...aliased, document_id: 'different_doc_id' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.equal(parseAlias({ ...aliased, document_url: base, tab_id: null }).allDocumentTabs, true);
  assert.throws(() => parseAlias({ ...aliased, tab_id: 't.other' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parseAlias({ ...aliased, search: 'other' }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => nativeSearch(''), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ search: 'l', nativeIndices: 'true' }, find), { code: 'EDITORS_SPEC_INVALID' });
  await assert.rejects(run(nativeSearch('last'), find), { code: 'EDITORS_UI_UNSUPPORTED' });
  await assert.rejects(run(nativeSearch('last'), find, { plainText: 'l😀\nlast' }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(nativeSearch('last'), find, { ...plain, changeAfter: 2 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  for (const [index_within, paragraph] of [[3, 0], [4, 0], [5, 1], [6, 2], [10, 2]]) {
    assert.deepEqual(await run(parse({ index_within }), command, plain), {
      ...nativeEnvelope, items: [nativeParagraphs[paragraph]],
    });
  }
  const structureAlias = options => parseWorkflow(command, JSON.stringify(options));
  const nativeTextPage = options => structureAlias({ document_id: id, tab_id: tabId, view: 'text', ...options });
  const expectedTextPage = { representation: 'docx_txt_export', documentId: id, document_url: url, tabId,
    documentTabScope: 'current', indexUnit: 'utf16_google_docs_body', nextOffset: null,
    paragraphs: nativeParagraphs.map(({ text, startIndex, endIndex }) => ({ tabId, text, startIndex, endIndex })) };
  assert.deepEqual(await run(nativeTextPage(), command, plain), expectedTextPage);
  assert.deepEqual(await run(structureAlias({ document_url: url, view: 'text', offset: 1 }), command, plain),
    { ...expectedTextPage, paragraphs: expectedTextPage.paragraphs.slice(1) });
  await assert.rejects(run(nativeTextPage(), command, { plainText: 'other tab' }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(nativeTextPage(), command, { ...plain, changeAfter: 2 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  await assert.rejects(run(nativeTextPage(), command), { code: 'EDITORS_UI_UNSUPPORTED' });
  assert.throws(() => nativeTextPage({ offset: -1 }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => nativeTextPage({ documentTabScope: 'all' }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parse({ view: 'text', nativeParagraphs: true }), { code: 'EDITORS_SPEC_INVALID' });
  assert.deepEqual(await run(structureAlias({ document_id: id, document_url: base, tab_id: tabId, index_within: 6 }), command, plain),
    { ...resolved(6, 11, 'last\n'), items: [nativeParagraphs[2]] });
  const containing = index_within => structureAlias({ document_url: url, index_within });
  assert.deepEqual(await run(containing(5), command, plain), { ...resolved(5, 6, '\n'), items: [nativeParagraphs[1]] });
  assert.deepEqual(await run(containing(11), command, plain), missing);
  // The terminating newline belongs to the paragraph before the table.
  // The very next native index is outside the corroborated prefix.
  for (const index of [3, 4]) {
    assert.deepEqual(await run(containing(index), command, mixed), {
      ...resolved(1, 5, 'l😀\n'), items: [nativeParagraphs[0]],
    });
  }
  const secondAgreement = { ...laterDifference, plainText: 'l😀\nSecond 😀\nTable' };
  assert.deepEqual(await run(containing(10), command, secondAgreement), {
    ...resolved(5, 15, 'Second 😀\n'),
    items: [{ kind: 'paragraph', paragraph: 2, startIndex: 5, endIndex: 15, text: 'Second 😀' }],
  });
  await assert.rejects(run(containing(5), command, mixed), { code: 'EDITORS_UI_UNSUPPORTED' });
  await assert.rejects(run(containing(10), command, laterDifference), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(containing(3), command, { ...mixed, changeAfter: 2 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  await assert.rejects(run(nativeTextPage(), command, mixed), { code: 'EDITORS_UI_UNSUPPORTED' });
  // An exported needle doesn't travel through Find. Verify a literal
  // match longer than its input and a paragraph larger than a result page.
  const longText = '文'.repeat(5000);
  const long = { plainText: longText + '\n', textArchive: fixtureArchive({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>' + longText + '</w:t></w:r></w:p></w:body></w:document>',
  }) };
  const largeRange = await run(containing(5001), command, long);
  assert.deepEqual(largeRange.resolvedRange, { tabId, startIndex: 1, endIndex: 5002 });
  assert.deepEqual(largeRange.items, [{ kind: 'paragraph', paragraph: 1, startIndex: 1, endIndex: 5002 }]);
  const longMatch = await run(parseAlias({ ...aliased, text_to_find: longText }), find, long);
  assert.deepEqual(longMatch.resolvedRange, { tabId, startIndex: 1, endIndex: 5001 });
  assert.throws(() => parseWorkflow('find-document-text', JSON.stringify({ url, search: 'a'.repeat(513) })),
    { code: 'EDITORS_SPEC_INVALID' });
  assert.equal(structureAlias({ document_id: id, document_url: null, tab_id: null }).documentTabScope, 'all');
  assert.equal(structureAlias({ document_url: base, tab_id: tabId }).url, url);
  assert.throws(() => structureAlias({ document_id: 'different_doc_id', document_url: url }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => structureAlias({ document_url: url, tab_id: 't.other' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.equal(structureAlias({ document_url: base, index_within: 5 }).allDocumentTabs, true);
  assert.throws(() => structureAlias({ document_url: base, documentTabScope: 'current' }), { code: 'EDITORS_SPEC_INVALID' });
  await assert.rejects(run(parse({ index_within: 11 }), command, plain), { code: 'EDITORS_RANGE_INVALID' });
  await assert.rejects(run(parse({ index_within: 5 }), command), { code: 'EDITORS_UI_UNSUPPORTED' });
  await assert.rejects(run(parse({ index_within: 5 }), command, { plainText: 'stale TXT' }),
    { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(parse({ index_within: 5 }), command, { ...plain, changeAfter: 2 }),
    { code: 'EDITORS_TARGET_UNVERIFIED' });

  const numbers = '<w:ilvl w:val="1"/><w:numId w:val="42"/>';
  const listWithTab = (numbering, tab) => fixtureArchive({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Title😀</w:t></w:r></w:p>'
      + '<w:p><w:pPr><w:numPr>' + numbering + '</w:numPr></w:pPr>'
      + '<w:r><w:t>Item</w:t>' + tab + '<w:t xml:space="preserve">😀 tail</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>tail</w:t></w:r></w:p></w:body></w:document>',
  });
  const rich = { textArchive: listWithTab(numbers, '<w:tab/>'), plainText: 'Title😀\nItem\t😀 tail\ntail\n' };
  const richQuery = (text_to_find, instance) => parseAlias({ ...aliased, text_to_find, instance });
  const listParagraph = structureAlias({ document_id: id, tab_id: tabId, index_within: 13 });
  assert.deepEqual((await run(nativeTextPage({ offset: 1 }), command, rich)).paragraphs, [
    { tabId, text: 'Item\t😀 tail', startIndex: 9, endIndex: 22, isListItem: true },
    { tabId, text: 'tail', startIndex: 22, endIndex: 27 },
  ]);
  for (const [numbering, expected] of [
    [numbers.replace('42', '0'), false], ['<w:ilvl w:val="1"/>', undefined],
    [numbers + '<w:numId w:val="0"/>', undefined], [numbers.replace('42', 'invalid'), undefined],
  ]) {
    const textArchive = listWithTab(numbering, '<w:tab/>');
    const { paragraphs } = await run(nativeTextPage(), command, { ...rich, textArchive });
    assert.equal(paragraphs[1].isListItem, expected);
    assert.equal(Object.hasOwn(paragraphs[1], 'isListItem'), expected !== undefined);
  }
  assert.deepEqual(await run(richQuery('\t😀'), find, rich), {
    ...resolved(13, 16, '\t😀'), items: [{ startIndex: 13, endIndex: 16 }],
  });
  assert.deepEqual(await run(richQuery('tail', 2), find, rich), {
    ...resolved(22, 26, 'tail'), items: [{ startIndex: 22, endIndex: 26 }],
  });
  assert.deepEqual(await run(richQuery('tail\ntail'), find, rich), {
    ...resolved(17, 26, 'tail\ntail'), items: [{ startIndex: 17, endIndex: 26 }],
  });
  assert.deepEqual(await run(listParagraph, command, rich), {
    ...resolved(9, 22, 'Item\t😀 tail\n'), items: [{ kind: 'paragraph', paragraph: 2, text: 'Item\t😀 tail', startIndex: 9, endIndex: 22 }],
  });
  for (const plainText of ['Title😀\n2. Item\t😀 tail\ntail\n', 'Title😀\nItem   😀 tail\ntail\n']) {
    await assert.rejects(run(richQuery('tail'), find, { ...rich, plainText }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  }
  for (const textArchive of [listWithTab(numbers + '<w:ins/>', '<w:tab/>'), listWithTab(numbers, '<w:br/>')]) {
    await assert.rejects(run(listParagraph, command, { ...rich, textArchive }), { code: 'EDITORS_UI_UNSUPPORTED' });
  }
  await assert.rejects(run(richQuery('tail'), find, { ...rich, changeAfter: 2 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.throws(() => parse({ search: 'Item\t😀' }, find), { code: 'EDITORS_SPEC_INVALID' });

  const linkLabel = '<w:r><w:t>😀</w:t></w:r><w:r><w:t xml:space="preserve"> link</w:t></w:r>';
  const docWithLink = label => fixtureArchive({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t xml:space="preserve">A </w:t></w:r>'
      + '<w:hyperlink r:id="rLink">' + label + '</w:hyperlink>'
      + '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Next</w:t></w:r></w:p></w:body></w:document>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="rLink" '
      + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" '
      + 'Target="https://example.invalid/target" TargetMode="External"/></Relationships>',
  });
  const linkedText = 'A 😀 link tail';
  const linked = { plainText: linkedText + '\nNext\n', textArchive: docWithLink(linkLabel) };
  assert.deepEqual((await run(nativeTextPage(), command, linked)).paragraphs, [
    { tabId, text: linkedText, startIndex: 1, endIndex: 16 },
    { tabId, text: 'Next', startIndex: 16, endIndex: 21 },
  ]);
  assert.deepEqual(await run(richQuery('😀 link'), find, linked), {
    ...resolved(3, 10, '😀 link'), items: [{ startIndex: 3, endIndex: 10 }],
  });
  assert.deepEqual(await run(containing(11), command, linked), {
    ...resolved(1, 16, linkedText + '\n'),
    items: [{ kind: 'paragraph', paragraph: 1, text: linkedText, startIndex: 1, endIndex: 16 }],
  });
  await assert.rejects(run(nativeTextPage(), command, { ...linked, plainText: 'A https://example.invalid/target tail\nNext\n' }),
    { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(nativeTextPage(), command, { ...linked, textArchive: docWithLink(linkLabel + '<w:fldSimple/>') }),
    { code: 'EDITORS_UI_UNSUPPORTED' });
  assert.equal(exportedPlainDocumentLayout(linked.textArchive), null);

  const parseText = (tool, options) => parseWorkflow(tool, JSON.stringify({ document_id: id, tab_id: tabId, ...options }));
  const read = 'read-document', section = 'read-document-section';
  const textEnvelope = { representation: 'docx_txt_export', offsetUnit: 'unicode_code_point',
    indexUnit: 'utf16_google_docs_body', tabId, url };
  assert.deepEqual(await run(parseText(read), read, plain), { ...textEnvelope, text: 'l😀\n\nlast\n',
    startIndex: 1, endIndex: 11, offset: 0, nextOffset: null });
  assert.deepEqual(await run(parseText(section, { offset: 1, limit: 1 }), section, plain), { ...textEnvelope,
    text: '😀', startIndex: 2, endIndex: 4, offset: 1, nextOffset: 2 });
  assert.deepEqual(await run(parseText(section, { offset: 2, limit: 3 }), section, plain), { ...textEnvelope,
    text: '\n\nl', startIndex: 4, endIndex: 7, offset: 2, nextOffset: 5 });
  const blank = fixtureArchive({ 'word/document.xml': '<w:document><w:body><w:p/></w:body></w:document>' });
  assert.deepEqual(await run(parseText(read), read, { plainText: '', textArchive: blank }), { ...textEnvelope,
    text: '\n', startIndex: 1, endIndex: 2, offset: 0, nextOffset: null });
  assert.deepEqual(await run(parseText(read), read, { ...plain, textArchive: archive }), {
    representation: 'plain_text_export', offsetUnit: 'unicode_code_point', tabId, url,
    text: plain.plainText, offset: 0, nextOffset: null,
  });
  assert.deepEqual(await run(parseText(read), read, rich), {
    representation: 'plain_text_export', offsetUnit: 'unicode_code_point', tabId, url,
    text: rich.plainText, offset: 0, nextOffset: null,
  });
  await assert.rejects(run(parseText(read), read, { plainText: 'wrong TXT' }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run(parseText(read), read, { ...plain, changeAfter: 1 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.throws(() => parseText(read, { document_url: base + '?tab=t.other' }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parseText(read, { document_url: base.replace(id, 'synthetic_other_doc') }), { code: 'EDITORS_TARGET_INVALID' });
  assert.throws(() => parseText(read, { url: base }), { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseText(read, { index_within: 1 }), { code: 'EDITORS_SPEC_INVALID' });
  await assert.rejects(run(spec, command, { wrongTab: true }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  await assert.rejects(run(footnotes, command, { changeAfter: 1 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  await assert.rejects(run(headers, command, { changeAfter: 1 }), { code: 'EDITORS_TARGET_UNVERIFIED' });
});

test('DOCX text runs keep direct styles, link scope and Unicode positions in nested tables', () => {
  const long = 'a'.repeat(1499);
  const read = fragment => [...exportedDocumentTextRuns(fixtureArchive({
    'word/document.xml': '<w:document><w:body>' + fragment + '</w:body></w:document>',
    'word/_rels/document.xml.rels': '<Relationships>'
      + '<Relationship Id="linked" Type="ooxml/hyperlink" Target="https://example.test/guide?a=1&amp;b=2" TargetMode="External"/>'
      + '<Relationship Id="unrelated" Type="ooxml/image" Target="file:///not-a-link" TargetMode="External"/>'
      + '</Relationships>',
  }))];
  const nested = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Nested</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '</w:tc></w:tr></w:tbl>';
  assert.deepEqual(read('<w:p><w:r><w:rPr><w:rStyle w:val="Marked"/><w:b/><w:i w:val="off"/><w:u w:val="none"/>'
    + '<w:sz w:val="27"/><w:rFonts w:ascii="Arial" w:hAnsiTheme="minorHAnsi"/>'
    + '<w:color w:val="336699" w:themeColor="accent1"/><w:highlight w:val="yellow"/></w:rPr>'
    + '<w:t>A😀</w:t><w:tab/><w:t>&amp;</w:t><w:br/><w:drawing><w:t>Separate text</w:t></w:drawing></w:r>'
    + '<w:del><w:r><w:t>Removed</w:t></w:r></w:del>'
    + '<w:hyperlink r:id="linked"><w:r><w:t>link</w:t></w:r><w:ins><w:r><w:t>!</w:t></w:r></w:ins></w:hyperlink>'
    + '<w:hyperlink w:anchor="mark"><w:r><w:t>M</w:t></w:r></w:hyperlink>'
    + '<w:hyperlink r:id="unrelated"><w:r><w:t>X</w:t></w:r></w:hyperlink></w:p>'
    + '<w:sdt><w:sdtContent>' + nested + '</w:sdtContent></w:sdt>'
    + `<w:p><w:r><w:t>${long}😀b</w:t></w:r></w:p>`), [
    { path: [1], offset: 0, endOffset: 6, text: 'A😀\t&\n', style: {
      characterStyle: 'Marked', bold: true, italic: false, underline: 'none', highlight: 'yellow', fontSizePt: 13.5,
      font: { ascii: 'Arial', highAnsiTheme: 'minorHAnsi' }, color: { value: '336699', theme: 'accent1' },
    } },
    { path: [1], offset: 6, endOffset: 10, text: 'link', hyperlink: { target: 'https://example.test/guide?a=1&b=2' } },
    { path: [1], offset: 10, endOffset: 11, text: '!', hyperlink: { target: 'https://example.test/guide?a=1&b=2' } },
    { path: [1], offset: 11, endOffset: 12, text: 'M', hyperlink: { anchor: 'mark' } },
    { path: [1], offset: 12, endOffset: 13, text: 'X' },
    { path: [2, 1, 1, 1], offset: 0, endOffset: 4, text: 'Cell' },
    { path: [2, 1, 1, 2, 1, 1, 1], offset: 0, endOffset: 6, text: 'Nested' },
    { path: [3], offset: 0, endOffset: 1499, text: long },
    { path: [3], offset: 1499, endOffset: 1502, text: '😀b' },
  ]);
});

test('DOCX headers and footers resolve only declared references in section order', () => {
  const paragraph = text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const reference = (kind, variant, id) => `<w:${kind}Reference w:type="${variant}" r:id="${id}"/>`;
  const relationship = (kind, part, id, mode = 'Internal') =>
    `<Relationship Id="${id}" Type="ooxml/${kind}" Target="${part}" TargetMode="${mode}"/>`;
  const section = (...references) => '<w:sectPr>' + references.join('') + '</w:sectPr>';
  const wrap = body => '<w:document><w:body>' + body + '</w:body></w:document>';
  const rels = (...parts) => '<Relationships>' + parts.join('') + '</Relationships>';
  const firstSection = section(reference('header', 'first', 'h1'), reference('footer', 'even', 'f4'));
  const lastSection = section(reference('header', 'default', 'h1'));
  const header = relationship('header', '/word/header5.xml', 'h1');
  const footer = relationship('footer', 'footer4.xml', 'f4');
  const files = {
    'word/document.xml': wrap('<w:p><w:pPr>' + firstSection + '</w:pPr><w:r><w:t>Body</w:t></w:r></w:p>'
      + '<w:p><w:pPr>' + section() + '</w:pPr></w:p>' + lastSection),
    'word/_rels/document.xml.rels': rels(footer, header, relationship('header', 'header6.xml', 'orphan')),
    'word/header5.xml': '<w:hdr>' + paragraph('First') + '</w:hdr>',
    'word/header6.xml': '<w:hdr>' + paragraph('Unlinked') + '</w:hdr>',
    'word/footer4.xml': '<w:ftr><w:tbl><w:tr><w:tc>' + paragraph('Even footer') + '</w:tc></w:tr></w:tbl></w:ftr>',
  };
  const read = () => [...exportedDocumentHeadersFooters(fixtureArchive(files))];
  const headerBlocks = [{ kind: 'paragraph', text: 'First', offset: 0, endOffset: 5 }];
  assert.deepEqual(read(), [
    { section: 1, kind: 'header', variant: 'first', exportId: 'h1', blocks: headerBlocks },
    { section: 1, kind: 'footer', variant: 'even', exportId: 'f4',
      blocks: [{ kind: 'table', rows: [[{ column: 1, columnSpan: 1, text: 'Even footer' }]] }] },
    { section: 3, kind: 'header', variant: 'default', exportId: 'h1', blocks: headerBlocks },
  ]);
  files['word/_rels/document.xml.rels'] = rels(header, relationship('footer', 'https://example.invalid/footer.xml', 'f4', 'External'));
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['word/_rels/document.xml.rels'] = rels(header, relationship('header', 'footer4.xml', 'f4'));
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['word/document.xml'] = wrap(paragraph('Body only'));
  delete files['word/_rels/document.xml.rels'];
  assert.deepEqual(read(), []);
});

test('DOCX sections describe only current page geometry and count the closing body block', () => {
  const first = '<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="11906" w:h="16838"/>'
    + '<w:pgMar w:top="-180" w:right="900" w:header="160" w:gutter="0"/>'
    + '<w:cols w:num="2" w:space="280" w:equalWidth="false" w:sep="on">'
    + '<w:col w:w="2400" w:space="280"/><w:col w:w="3600"/></w:cols>'
    + '<w:titlePg/><w:pgNumType w:start="5" w:fmt="upperRoman"/>'
    + '<w:sectPrChange><w:sectPr><w:pgMar w:left="999"/></w:sectPr></w:sectPrChange></w:sectPr>';
  const read = body => [...exportedDocumentSections(fixtureArchive({
    'word/document.xml': '<w:document><w:body>' + body + '</w:body></w:document>',
  }))];
  assert.deepEqual(read('<w:p/><w:tbl/><w:p><w:pPr>' + first + '</w:pPr></w:p>'
    + '<w:sdt><w:sdtContent><w:p><w:pPr><w:sectPr/></w:pPr></w:p></w:sdtContent></w:sdt>'
    + '<w:p/><w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>'
    + '<w:titlePg w:val="0"/></w:sectPr>'), [
    { section: 1, endBlock: 3, startType: 'continuous', page: { widthTwips: 11906, heightTwips: 16838 },
      marginsTwips: { top: -180, right: 900, header: 160, gutter: 0 },
      columns: { count: 2, gapTwips: 280, equalWidth: false, separator: true,
        widths: [{ widthTwips: 2400, gapAfterTwips: 280 }, { widthTwips: 3600 }] },
      differentFirstPage: true, pageNumbering: { start: 5, format: 'upperRoman' } },
    { section: 2, endBlock: 4 },
    { section: 3, endBlock: 5, page: { widthTwips: 16838, heightTwips: 11906, orientation: 'landscape' },
      differentFirstPage: false },
  ]);
  assert.deepEqual(read('<w:p/>'), []);
});

test('DOCX footnotes follow body reference order and only expand the related internal part', () => {
  const paragraph = content => '<w:p><w:r>' + content + '</w:r></w:p>';
  const reference = id => `<w:footnoteReference w:id="${id}"/>`;
  const note = (id, body, type = 'normal') => `<w:footnote w:id="${id}" w:type="${type}">${body}</w:footnote>`;
  const wrap = body => '<w:document><w:body>' + body + '</w:body></w:document>';
  const link = (target, mode = 'Internal') => '<Relationships><Relationship Id="notePart" Type="ooxml/footnotes" '
    + `Target="${target}" TargetMode="${mode}"/></Relationships>`;
  const files = {
    'word/document.xml': wrap('<w:p><w:del><w:r>' + reference(99) + '</w:r></w:del><w:r>' + reference(7)
      + '</w:r></w:p><w:tbl><w:tr><w:tc>' + paragraph(reference(0)) + '</w:tc></w:tr></w:tbl>' + paragraph(reference(7))),
    'word/_rels/document.xml.rels': link('/word/footnotes3.xml'),
    'word/footnotes.xml': '<w:footnotes>' + note(7, paragraph('<w:t>Wrong part</w:t>')) + '</w:footnotes>',
    'word/footnotes3.xml': '<w:footnotes>' + note(-1, paragraph('<w:separator/>'), 'separator')
      + note(0, paragraph('<w:footnoteRef/><w:t>Second</w:t>'))
      + note(7, paragraph('<w:footnoteRef/><w:t>First</w:t>') + paragraph('<w:t>Line two</w:t>'))
      + note(99, paragraph('<w:t>Orphaned from deletion</w:t>')) + '</w:footnotes>',
  };
  const read = () => [...exportedDocumentFootnotes(fixtureArchive(files))];
  assert.deepEqual(read(), [
    { exportId: '7', blocks: [{ kind: 'paragraph', text: 'First', offset: 0, endOffset: 5 },
      { kind: 'paragraph', text: 'Line two', offset: 6, endOffset: 14 }] },
    { exportId: '0', blocks: [{ kind: 'paragraph', text: 'Second', offset: 0, endOffset: 6 }] },
  ]);
  files['word/_rels/document.xml.rels'] = link('https://example.invalid/footnotes.xml', 'External');
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['word/_rels/document.xml.rels'] = link('footnotes.xml');
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  files['word/document.xml'] = wrap(paragraph('<w:t>Plain</w:t>'));
  delete files['word/_rels/document.xml.rels'];
  assert.deepEqual(read(), []);
});

test('DOCX structure keeps UTF-16 paragraph locations and nested merged tables separate', () => {
  const archive = fixtureArchive({ 'word/document.xml': '<w:document><w:body>'
    + '<w:p><w:r><w:t>Start 🧪</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Outer</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc>'
    + '<w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>Tail</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '<w:p><w:r><w:t>Finish</w:t></w:r></w:p></w:body></w:document>' });
  assert.deepEqual(exportedDocumentStructure(archive), [
    { kind: 'paragraph', text: 'Start 🧪', offset: 0, endOffset: 8 },
    { kind: 'table', rows: [[{ column: 1, columnSpan: 2, text: 'Outer', tables: [[[{
      column: 1, columnSpan: 1, text: 'Inner',
    }]]] }, { column: 3, columnSpan: 1, text: 'Tail', verticalMerge: 'continue' }]] },
    { kind: 'paragraph', text: 'Finish', offset: 9, endOffset: 15 },
  ]);
});

test('PPTX slide properties keep declared backgrounds, inheritance and hidden slides distinct', () => {
  const slideIds = [6, 4, 1, 7, 3, 5];
  const surface = (root, background, attrs = '') => `<p:${root}${attrs}><p:cSld>${background}</p:cSld></p:${root}>`;
  const fill = body => '<p:bg><p:bgPr>' + body + '</p:bgPr></p:bg>';
  const link = (type, part) => `<Relationships><Relationship Id="linked" Type="ooxml/${type}" Target="${part}"/></Relationships>`;
  const files = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst>' + slideIds.map(id => `<p:sldId r:id="r${id}"/>`).join('')
      + '</p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships>' + slideIds.map(id =>
      `<Relationship Id="r${id}" Type="ooxml/slide" Target="slides/slide${id}.xml"/>`).join('') + '</Relationships>',
    'ppt/slides/slide6.xml': surface('sld', fill('<a:noFill/>'), ' show="false"'),
    'ppt/slides/_rels/slide6.xml.rels': link('slideLayout', 'https://example.invalid/blocked.xml'),
    'ppt/slides/slide4.xml': surface('sld', '', ' show="1"'),
    'ppt/slides/_rels/slide4.xml.rels': link('slideLayout', '../slideLayouts/slideLayout2.xml'),
    'ppt/slideLayouts/slideLayout2.xml': surface('sldLayout', fill('<a:solidFill><a:schemeClr val="accent1"><a:tint val="15000"/>'
      + '</a:schemeClr></a:solidFill>')),
    'ppt/slides/slide1.xml': surface('sld', ''),
    'ppt/slides/_rels/slide1.xml.rels': link('slideLayout', '../slideLayouts/slideLayout5.xml'),
    'ppt/slideLayouts/slideLayout5.xml': surface('sldLayout', ''),
    'ppt/slideLayouts/_rels/slideLayout5.xml.rels': link('slideMaster', '/ppt/slideMasters/slideMaster4.xml'),
    'ppt/slideMasters/slideMaster4.xml': surface('sldMaster', fill('<a:solidFill><a:srgbClr val="123abc"/></a:solidFill>')),
    'ppt/slides/slide7.xml': surface('sld', '<p:bg><p:bgRef idx="1002"/></p:bg>'),
    'ppt/slides/slide3.xml': surface('sld', fill('<a:blipFill><a:blip r:link="external"/></a:blipFill>')),
    'ppt/slides/slide5.xml': surface('sld', '', ' show="unrecognized"'),
  };
  const read = slide => [...exportedPresentationStructure(fixtureArchive(files), slide, 'properties')];
  const expected = [
    { slide: 1, isSkipped: true, background: { source: 'slide', kind: 'none' } },
    { slide: 2, isSkipped: false, background: { source: 'layout', kind: 'solid',
      baseColor: { theme: 'accent1' }, hasColorTransforms: true } },
    { slide: 3, isSkipped: false, background: { source: 'master', kind: 'solid', baseColor: { rgb: '#123ABC' } } },
    { slide: 4, isSkipped: false, background: { source: 'slide', kind: 'themeReference', index: 1002 } },
    { slide: 5, isSkipped: false, background: { source: 'slide', kind: 'picture' } },
    { slide: 6, isSkipped: null, background: null },
  ];
  assert.deepEqual(read(), expected);
  assert.deepEqual(read(3), [expected[2]]);
  files['ppt/slideLayouts/_rels/slideLayout5.xml.rels'] = link('slideMaster', '../../outside.xml');
  assert.throws(() => read(3), /EDITORS_OFFICE_EXPORT_INVALID/u);
  assert.deepEqual(read(2), [expected[1]]);
});

test('PPTX layout reads the declared internal relationship only', () => {
  const files = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="main"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/slide" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide2.xml': '<p:sld/>',
    'ppt/slideLayouts/slideLayout1.xml': '<p:sldLayout><p:cSld name="Unrelated"><p:spTree/></p:cSld></p:sldLayout>',
    'ppt/slideLayouts/slideLayout3.xml': '<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>',
  };
  const relationPath = 'ppt/slides/_rels/slide2.xml.rels';
  const rel = (id, target, mode = '') => `<Relationship Id="${id}" Type="ooxml/slideLayout" Target="${target}"${mode}/>`;
  const read = () => [...exportedPresentationStructure(fixtureArchive(files), 1, 'layout')];
  const links = (...entries) => { files[relationPath] = `<Relationships>${entries.join('')}</Relationships>`; };
  assert.deepEqual(read(), [{ slide: 1, layout: null }]);
  links(rel('layout', '../slideLayouts/slideLayout3.xml'));
  assert.deepEqual(read(), [{ slide: 1, layout: { placeholders: [] } }]);
  links(rel('layout', '../slideLayouts/slideLayout3.xml'), rel('other', '../slideLayouts/slideLayout1.xml'));
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  links(rel('layout', '../slideLayouts/slideLayout3.xml', ' TargetMode="External"'));
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
  links(rel('layout', '../slideLayouts/slideLayout4.xml'));
  assert.throws(read, /EDITORS_OFFICE_EXPORT_INVALID/u);
});

test('PPTX speaker notes use only the linked notes body and never copy master text', () => {
  const shape = (attrs, text) => `<p:sp><p:nvSpPr><p:nvPr><p:ph ${attrs}/></p:nvPr></p:nvSpPr>`
    + `<p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const page = (root, shapes) => `<p:${root}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:${root}>`;
  const files = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="main"/><p:sldId r:id="other"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/slide" Target="slides/slide2.xml"/>'
      + '<Relationship Id="other" Type="ooxml/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide2.xml': '<p:sld><a:p><a:t>First</a:t></a:p></p:sld>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:t>Empty</a:t></a:p></p:sld>',
    'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="notes" Type="ooxml/notesSlide" Target="/ppt/notesSlides/notesSlide3.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide2.xml': page('notes', shape('type="body"', 'Unrelated notes with matching number')),
    'ppt/notesSlides/notesSlide3.xml': page('notes',
      shape('idx="7"', 'Confirm results') + shape('type="sldNum" idx="2"', '1') + shape('type="ftr"', 'Confidential footer')),
    'ppt/notesSlides/_rels/notesSlide3.xml.rels': '<Relationships><Relationship Id="master" Type="ooxml/notesMaster" Target="../notesMasters/notesMaster2.xml"/></Relationships>',
    'ppt/notesMasters/notesMaster2.xml': page('notesMaster', shape('type="body" idx="7"', 'Click to edit master text')),
  };
  const expected = [{ slide: 1, title: 'First', notesText: 'Confirm results' }, { slide: 2, title: 'Empty', notesText: '' }];
  const read = (slide, view = 'notes') => [...exportedPresentationStructure(fixtureArchive(files), slide, view)];
  assert.deepEqual(read(), expected);
  assert.deepEqual(read(2), [expected[1]]);
  assert.deepEqual(read(1, 'outline'), [{ slide: 1, title: 'First' }]);
  delete files['ppt/notesSlides/_rels/notesSlide3.xml.rels'];
  assert.deepEqual(read(1), [{ ...expected[0], notesText: null }]);
  files['ppt/slides/_rels/slide2.xml.rels'] = '<Relationships><Relationship Id="notes" Type="ooxml/notesSlide" '
    + 'Target="https://example.invalid/Notes.xml" TargetMode="External"/></Relationships>';
  assert.throws(() => read(1), /EDITORS_OFFICE_EXPORT_INVALID/u);
  assert.deepEqual(read(1, 'outline'), [{ slide: 1, title: 'First' }]);
  assert.deepEqual(read(2), [expected[1]]);
});

test('PPTX titles prefer the slide placeholder, including a unique same-index layout role', () => {
  const paragraph = text => `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`;
  const box = (placeholder, ...lines) => '<p:sp><p:nvSpPr><p:cNvPr/><p:cNvSpPr/><p:nvPr>'
    + (placeholder === null ? '' : `<p:ph ${placeholder}/>`)
    + '</p:nvPr></p:nvSpPr><p:txBody>' + lines.map(paragraph).join('') + '</p:txBody></p:sp>';
  const slideData = (...boxes) => '<p:cSld><p:spTree>' + boxes.join('') + '</p:spTree></p:cSld>';
  const ordinary = box(null, 'Первый текстовый блок');
  const layoutXml = '<p:sldLayout>' + slideData(box('type="ctrTitle" idx="7"', 'Подсказка макета'),
    box('type="body" idx="3"')) + '</p:sldLayout>';
  const relation = (target, mode = 'Internal') => '<Relationships><Relationship Id="layout" Type="ooxml/slideLayout"'
    + ` Target="${target}" TargetMode="${mode}"/></Relationships>`;
  const linkedLayout = relation('../slideLayouts/slideLayout6.xml');
  const slideIds = [4, 2, 1, 3, 5];
  const files = {
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst>' + slideIds.map(index => `<p:sldId r:id="s${index}"/>`).join('')
      + '</p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships>' + slideIds.map(index =>
      `<Relationship Id="s${index}" Type="ooxml/slide" Target="slides/slide${index}.xml"/>`).join('') + '</Relationships>',
    'ppt/slides/slide4.xml': '<p:sld>' + slideData(ordinary, box('type="subTitle"', 'Подзаголовок'),
      box('type="title"', 'Точный &amp; заголовок', 'Вторая строка')) + '</p:sld>',
    'ppt/slides/slide2.xml': '<p:sld>' + slideData(ordinary, box('idx="3"', 'Текст макета'),
      box('idx="07"', 'Заголовок по макету')) + '</p:sld>',
    'ppt/slides/slide1.xml': '<p:sld>' + slideData(ordinary, box('type="title"', ''),
      box('type="body" idx="7"', 'Явный тип обычного текста')) + '</p:sld>',
    'ppt/slides/slide3.xml': '<p:sld>' + slideData(ordinary, box('idx="7"', 'Ссылка с внешним режимом')) + '</p:sld>',
    'ppt/slides/slide5.xml': '<p:sld>' + slideData(ordinary, box('idx="7"', 'Две роли для одного поля')) + '</p:sld>',
    'ppt/slides/_rels/slide2.xml.rels': linkedLayout,
    'ppt/slides/_rels/slide1.xml.rels': linkedLayout,
    'ppt/slides/_rels/slide3.xml.rels': relation('/ppt/slideLayouts/slideLayout6.xml', 'External'),
    'ppt/slides/_rels/slide5.xml.rels': relation('/ppt/slideLayouts/slideLayout7.xml'),
    'ppt/slideLayouts/slideLayout6.xml': layoutXml,
    'ppt/slideLayouts/slideLayout7.xml': '<p:sldLayout>' + slideData(box('type="ctrTitle" idx="7"'),
      box('type="body" idx="7"')) + '</p:sldLayout>',
  };
  const archive = fixtureArchive(files);
  assert.deepEqual([...exportedPresentationStructure(archive, undefined, 'outline')], [
    { slide: 1, title: 'Точный & заголовок\nВторая строка' }, { slide: 2, title: 'Заголовок по макету' },
    ...[3, 4, 5].map(slide => ({ slide, title: 'Первый текстовый блок' })),
  ]);
  const [detail] = exportedPresentationStructure(archive, 2, 'slides');
  assert.deepEqual(detail, { slide: 2, title: 'Заголовок по макету', tables: [],
    text: 'Первый текстовый блок\nТекст макета\nЗаголовок по макету' });
  assert.deepEqual([...exportedPresentationStructure(archive, 2, 'deckOutline')], [
    { slide: 2, title: detail.title, text: detail.text, pageElementCount: 3, tableCount: 0 },
  ]);
});

test('PPTX slide elements preserve shape order, group coordinates and export-scoped IDs', () => {
  const tree = boxes => `<p:sld><p:cSld><p:spTree>${boxes}</p:spTree></p:cSld></p:sld>`;
  const owned = (tag, id, fields = '') => `<p:${tag}><p:cNvPr id="${id}" ${fields}/></p:${tag}>`;
  const box = `<p:sp>${owned('nvSpPr', '2', 'name="Summary" title="Заголовок"')}`
    + '<p:spPr><a:xfrm rot="900000" flipV="0"><a:off x="-20" y="30"/><a:ext cx="400" cy="200"/></a:xfrm>'
    + '<a:prstGeom prst="roundRect"/></p:spPr><p:txBody><a:p><a:r><a:t>Текст &amp; данные</a:t></a:r></a:p></p:txBody></p:sp>';
  const picture = `<p:pic>${owned('nvPicPr', '4', 'descr="Фото &amp; схема" hidden="1"')}`
    + '<p:spPr><a:xfrm><a:off x="18" y="30"/><a:ext cx="40" cy="60"/></a:xfrm></p:spPr></p:pic>';
  const group = `<p:grpSp>${owned('nvGrpSpPr', '3', 'name="Images"')}`
    + '<p:grpSpPr><a:xfrm flipH="true"><a:off x="100" y="200"/><a:ext cx="300" cy="400"/>'
    + '<a:chOff x="10" y="20"/><a:chExt cx="30" cy="40"/></a:xfrm></p:grpSpPr>' + picture + '</p:grpSp>';
  const table = `<p:graphicFrame>${owned('nvGraphicFramePr', '5')}`
    + '<p:xfrm><a:off x="53" y="54"/><a:ext cx="55" cy="56"/></p:xfrm>'
    + '<a:graphic><a:graphicData uri="drawing/table"><a:tbl/></a:graphicData></a:graphic></p:graphicFrame>';
  const chart = `<p:graphicFrame>${owned('nvGraphicFramePr', '6')}<a:graphic><a:graphicData uri="drawing/chart">`
    + '<c:chart r:id="external-chart"/></a:graphicData></a:graphic></p:graphicFrame>';
  const connector = `<p:cxnSp>${owned('nvCxnSpPr', '7', 'name="Connection"')}</p:cxnSp>`;
  const textBox = '<p:sp><p:nvSpPr><p:cNvPr id="8" name="Объект"/><p:cNvSpPr txBox="1"/></p:nvSpPr>'
    + '<p:txBody><a:p><a:r><a:t>Текст &amp; данные</a:t></a:r></a:p></p:txBody></p:sp>';
  const archive = fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="second"/><p:sldId r:id="first"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="second" Type="ooxml/slide" Target="slides/slide2.xml"/>'
      + '<Relationship Id="first" Type="ooxml/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide2.xml': tree(box + group + table + chart + connector + textBox),
    'ppt/slides/slide1.xml': tree(`<p:sp>${owned('nvSpPr', '2')}</p:sp>`),
  });
  assert.deepEqual([...exportedPresentationStructure(archive, undefined, 'elements')], [
    { slide: 1, kind: 'shape', exportId: '2', name: 'Summary', title: 'Заголовок', preset: 'roundRect', text: 'Текст & данные',
      transform: { offset: { x: -20, y: 30 }, size: { width: 400, height: 200 }, rotationDegrees: 15, flipVertical: false } },
    { slide: 1, kind: 'group', exportId: '3', name: 'Images', transform: { offset: { x: 100, y: 200 }, size: { width: 300, height: 400 },
      childOffset: { x: 10, y: 20 }, childSize: { width: 30, height: 40 }, flipHorizontal: true } },
    { slide: 1, kind: 'image', exportId: '4', parentExportId: '3', description: 'Фото & схема', hidden: true,
      transform: { offset: { x: 18, y: 30 }, size: { width: 40, height: 60 } } },
    { slide: 1, kind: 'table', exportId: '5', transform: { offset: { x: 53, y: 54 }, size: { width: 55, height: 56 } } },
    { slide: 1, kind: 'chart', exportId: '6' }, { slide: 1, kind: 'connector', exportId: '7', name: 'Connection' },
    { slide: 1, kind: 'shape', exportId: '8', name: 'Объект', textBox: true, text: 'Текст & данные' },
    { slide: 2, kind: 'shape', exportId: '2' },
  ]);
  assert.deepEqual([...exportedPresentationStructure(archive, 2, 'elements')], [{ slide: 2, kind: 'shape', exportId: '2' }]);
  assert.deepEqual([...exportedPresentationStructure(archive, undefined, 'deckOutline')]
    .map(item => [item.pageElementCount, item.tableCount]), [[6, 1], [1, 0]]);
});

test('PPTX table reading follows presentation order and keeps merge coordinates', () => {
  const archive = fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId r:id="second"/><p:sldId r:id="first"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="second" Type="ooxml/slide" Target="slides/slide2.xml"/>'
      + '<Relationship Id="first" Type="ooxml/slide" Target="/ppt/slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:t>First</a:t></a:p></p:sld>',
    'ppt/slides/slide2.xml': '<p:sld><a:tbl><a:tr><a:tc gridSpan="2"><a:txBody><a:p><a:t>Table</a:t></a:p></a:txBody></a:tc>'
      + '<a:tc hMerge="1"><a:txBody/></a:tc></a:tr></a:tbl></p:sld>',
  });
  assert.deepEqual([...exportedPresentationStructure(archive, undefined, 'outline')], [
    { slide: 1, title: 'Table' }, { slide: 2, title: 'First' },
  ]);
  assert.deepEqual([...exportedPresentationStructure(archive, 1, 'deckOutline')], [
    { slide: 1, title: 'Table', text: 'Table' },
  ]);
  assert.deepEqual([...exportedPresentationStructure(archive, 1, 'tables')], [{
    slide: 1, title: 'Table', tables: [{ rows: [[{ column: 1, columnSpan: 2, rowSpan: 1, text: 'Table' },
      { column: 2, columnSpan: 1, rowSpan: 1, text: '', horizontalContinuation: true }]] }],
  }]);
});
