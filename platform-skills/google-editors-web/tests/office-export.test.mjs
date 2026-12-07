import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';
import { selectExportedFormulas, selectExportedHeadings, selectExportedSlideText } from '../scripts/office-export.mjs';

// Assemble minimal synthetic directory/local records with real raw Deflate.
// They contain only supplied XML and no identifiers, accounts or archive files.
function fixtureArchive(files) {
  const originals = [], central = [];
  let offset = 0;
  for (const [name, source] of Object.entries(files)) {
    const path = Buffer.from(name), xml = Buffer.from(source), compressed = deflateRawSync(xml);
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(path.length, 26);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(xml.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(offset, 42);
    originals.push(local, path, compressed);
    central.push(entry, path);
    offset += local.length + path.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...originals, directory, end]);
}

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

test('append 680 rows below a formula with an empty display result and verify the full grid', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sheet-paste-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'fixture.xlsx');
  const bytes = fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Rows" r:id="main"/><sheet name="Other" r:id="other"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="main" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="other" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1"><v>7</v></c><c r="A3"><f>""</f><v></v></c><c r="A52" s="1"/></row></sheetData></worksheet>',
  });
  await writeFile(filePath, bytes);
  const url = 'https://docs.google.com/spreadsheets/d/synthetic_paste_1234/edit#gid=99';
  const values = Array.from({ length: 680 }, (_, row) => Array.from({ length: 11 }, (_, col) => `r${row + 1}c${col + 1}`));
  values[0][1] = '001';
  values[679][10] = '=literal';
  const before = ['original,first', '', ''];
  const committed = [...before];
  const otherSheet = ['other tab'];
  let menu = 'editor', coordinate = 'A1', selected = 'A1', frameId, serial = 0, writes = 0;
  let loseResult = false, changeTarget = false;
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
      if (args.inlineMimeType) return { ...identity, reason: 'none', kind: 'trelio.browser-inline-text/v1',
        mimeType: 'text/csv', text: committed.join('\n') + '\n' };
      return { ...identity, kind: 'trelio.browser-file/v1',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', filePath,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    assert.equal(operation, 'paste-table');
    assert.equal(selected, 'B4');
    assert.equal([...args.html.matchAll(/<tr>/gu)].length, 680);
    assert.match(args.html, /data-sheets-value='\{"1":2,"2":"001"\}'/u);
    writes++;
    if (loseResult) return { state: 'error', reason: 'operation_failed' };
    committed.push(...values.map(row => ',' + row.join(',')));
    return identity;
  }
  const spec = parseWorkflow('append-sheet-rows', JSON.stringify({ url, sheet: 'Rows', rows: values, column: 'B' }));
  assert.deepEqual(await executeWorkflow('append-sheet-rows', spec, perform), {
    outcome: 'verified', sheet: 'Rows', url, range: 'B4:L683', rowsAdded: 680,
  });
  assert.equal(writes, 1);
  assert.deepEqual(committed.slice(0, 3), before);
  assert.deepEqual(otherSheet, ['other tab']);
  committed.length = before.length;
  loseResult = true;
  await assert.rejects(executeWorkflow('append-sheet-rows', spec, perform), {
    code: 'EDITORS_ACTION_UNKNOWN', range: 'B4:L683', outcome: 'unknown',
  });
  assert.equal(writes, 2, 'the unknown native result was never replayed');
  changeTarget = true;
  await assert.rejects(executeWorkflow('append-sheet-rows', spec, perform), {
    code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched',
  });
  assert.equal(writes, 2, 'a mismatched range receives no input');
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
  const calls = [];
  const identity = { state: 'ready', sessionId: 'slides', documentReference: presentationUrl };
  const perform = async (operation, args) => {
    calls.push(operation);
    if (operation === 'navigate') {
      assert.equal(args.url, presentationUrl);
      return identity;
    }
    if (operation === 'read-text') {
      const label = { editor: 'Файл', file: 'Скачать ►', download: 'Microsoft PowerPoint (.ppt x )' }[page];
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
