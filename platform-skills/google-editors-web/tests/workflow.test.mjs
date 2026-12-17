import assert from 'node:assert/strict';
import { visualHostMarker } from './fixture-browser-host.mjs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fixtureArchive } from './fixture-archive.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';
import { parseCommand, runEditors } from '../scripts/trelio-google-editors.mjs';

const docUrl = 'https://docs.google.com/document/d/synthetic_document_1234/edit';
const sheetUrl = 'https://docs.google.com/spreadsheets/d/synthetic_sheet_1234/edit#gid=0';
const docSpec = { url: docUrl, title: 'Fixture', search: 'first marker', replacement: 'second marker' };

async function materializeEditors(directory) {
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  for (const item of artifact.files) {
    const target = pathToFileURL(join(directory, item.path));
    await mkdir(new URL('.', target), { recursive: true });
    await writeFile(target, Buffer.from(item.contentBase64, 'base64'));
  }
  return import(pathToFileURL(join(directory, 'trelio-google-editors.mjs')).href);
}

test('get-document reads each tab mode from the real View menu without changing it', async t => {
  const command = 'get-document';
  const directory = await mkdtemp(join(tmpdir(), 'editor-document-mode-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ORDERED_DOCUMENT_TREE'];
  await writeFile(new URL(hostUrl), markers.map(name => visualHostMarker(name)).join('\n') + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession(args) { return perform(args); }
  `);
  const host = await import(hostUrl);
  const first = docUrl + '?tab=t.0', nested = docUrl + '?tab=t.nested';
  const mask = 'documentStyle(documentFormat(documentMode))';
  const style = documentMode => ({ documentFormat: { documentMode } });
  const run = (fields, url = docUrl) => packaged.runEditors(
    [command, '--spec', JSON.stringify({ document_url: url, fields })],
    { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl });
  const ready = { schemaVersion: 1, state: 'ready', documentStyleSource: 'view_menu' };
  function fixture({ alreadyOpen = false, lost = false, unreadable = false, conflict = false, foreign = false,
    noMenu = false, firstActive = false } = {}) {
    let active = firstActive ? first : nested, menu = alreadyOpen, frameId = 0;
    const navigations = [], operations = [];
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') {
        navigations.push(args.url);
        active = args.url === docUrl ? nested : args.url;
        menu = false;
      } else if (operation === 'click') {
        assert.equal(args.frameId, String(frameId));
        assert.equal(args.x, 10, 'the mode choices are never clicked');
        operations.push(['open View', active]);
        menu = !noMenu;
        if (lost) return { state: 'error', sessionId: 'private', reason: 'stale_frame' };
      } else if (operation === 'key') {
        assert.equal(args.frameId, String(frameId));
        assert.equal(args.key, 'Escape');
        assert.equal(menu, true);
        operations.push(['dismiss View', active]);
        menu = false;
      } else assert.equal(operation, 'read-text');
      const russian = active === first;
      const controls = [{ role: 'menuitem', label: russian ? 'Вид' : 'View', x: 10, y: 1 },
        { role: 'button', label: 'Hide tabs and outlines' }];
      if (menu) controls.push({ role: 'menuitem', label: russian ? 'Масштаб ►' : 'Zoom ►', x: 11, y: 1 });
      if (menu && (!russian || conflict) && !unreadable) {
        controls.push({ role: 'menuitem', label: russian ? 'Ширина текста ►' : 'Text width ►', x: 12, y: 1 });
      }
      const print = (menu && russian && !unreadable)
        ? 'Показать предпросмотр\nПоказывать непечатаемые символы' : 'Document contents';
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private',
        frameId: String(++frameId), title: 'Fixture - Google Docs', controls, nextOffset: null, nextControlsOffset: null,
        text: print, scanLimited: false,
        documentReference: foreign && menu ? active.replace('synthetic_document_1234', 'different_document_1234') : active,
        ...(args.readOrderedItems && { orderedItems: { ids: ['0', 'nested'], selectedId: russian ? '0' : 'nested',
          orderSha256: 'fixed', offset: 0, total: 2 } }),
      };
    });
    return { navigations, operations, menu: () => menu, active: () => active };
  }
  const readOnly = fixture({ lost: true });
  assert.deepEqual(await run(mask, first), { ...ready, documentStyle: style('PAGES') });
  assert.deepEqual(readOnly.operations, [['open View', first], ['dismiss View', first]]);
  assert.equal(readOnly.menu(), false);
  const preopened = fixture({ alreadyOpen: true });
  assert.deepEqual(await run('documentStyle/documentFormat/documentMode', nested), { ...ready, documentStyle: style('PAGELESS') });
  assert.deepEqual(preopened.operations, []);
  assert.equal(preopened.menu(), true);

  const legacy = fixture();
  assert.deepEqual(await run(mask), { ...ready, documentStyle: style('PAGES') });
  assert.deepEqual(legacy.navigations, [docUrl, first, nested]);
  assert.equal(legacy.active(), nested);
  const all = fixture();
  assert.deepEqual(await run(`tabs(tabProperties(tabId),documentTab(${mask}))`), {
    ...ready, documentTabScope: 'all', tabs: [
      { tabProperties: { tabId: 't.0' }, documentTab: { documentStyle: style('PAGES') } },
      { tabProperties: { tabId: 't.nested' }, documentTab: { documentStyle: style('PAGELESS') } },
    ],
  });
  assert.deepEqual(all.navigations, [docUrl, first, nested]);
  assert.equal(all.active(), nested);

  for (const options of [{ unreadable: true }, { conflict: true }, { foreign: true }, { noMenu: true }]) {
    const failed = fixture({ firstActive: true, ...options });
    const result = await run(mask, first);
    assert.equal(result.code, options.foreign ? 'EDITORS_TARGET_UNVERIFIED' : 'EDITORS_UI_UNSUPPORTED');
    assert.equal(result.stage, 'document_mode');
    assert.ok(!result.documentStyle);
    if (!options.foreign) assert.equal(failed.menu(), false);
    assert.equal(failed.operations.filter(([action]) => action === 'open View').length, 1);
  }
  host.useFixture(() => assert.fail('an invalid mask cannot read the document'));
  assert.equal((await run(`tabs(documentTab(${mask}))`, first)).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run('documentStyle(pageSize(width))', first)).code, 'EDITORS_SPEC_INVALID');
});

test('the materialized get-document CLI projects exact metadata and corroborated native body fields', async t => {
  const command = 'get-document';
  const directory = await mkdtemp(join(tmpdir(), 'editor-document-fields-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const policy = JSON.parse(await readFile(join(directory, 'trelio-assistant-execution.json'), 'utf8'));
  for (const list of [policy.taskCommands, policy.readOnlyCommands]) {
    assert.ok(list.some(entry => entry.length === 1 && entry[0] === command));
  }
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TEMPORARY_DOWNLOAD'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const run = (spec, guest = false) => packaged.runEditors([command, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    ...(guest ? { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' } : {}),
  });
  const id = 'synthetic_document_1234', first = docUrl + '?tab=t.selected', neighbor = docUrl + '?tab=t.other';
  const ready = { schemaVersion: 1, state: 'ready' };
  const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private',
    title: 'Отчёт 📝 – Google Документы', documentReference: first, text: 'Private document body', controls: [] };
  const calls = [];
  let observed = frame;
  host.useFixture(async ({ operation, args, externalNavigation }) => {
    assert.ok(['navigate', 'read-text'].includes(operation), 'metadata requires only navigation and observation');
    assert.notEqual(externalNavigation, true);
    calls.push(operation === 'navigate' ? args.url : operation);
    return operation === 'navigate' ? frame : observed;
  });
  assert.deepEqual(await run({ document_id: id, fields: 'title, documentId' }, true),
    { ...ready, documentId: id, title: 'Отчёт 📝' });
  assert.deepEqual(calls.splice(0), [docUrl, 'read-text']);
  const decorated = docUrl.replace('/document/d/', '/document/u/3/d/') + '?resourcekey=0-test#tab=t.selected';
  for (const fields of ['tabs(tabProperties(tabId))', 'tabs / tabProperties / tabId', 'tabs(tabProperties/tabId)']) {
    assert.deepEqual(await run({ document_id: id, document_url: decorated, fields }), {
      ...ready, tabs: [{ tabProperties: { tabId: 't.selected' } }], documentTabScope: 'current',
    });
    assert.deepEqual(calls.splice(0), [first + '&resourcekey=0-test', 'read-text']);
  }
  for (const fields of [undefined, null, '', '*', 'body(content)', 'tabs', 'tabs(tabProperties)',
    'tabs(tabProperties(tabId,index))', 'title,,documentId', 'title,revisionId']) {
    assert.equal((await run({ document_url: first, fields })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal((await run({ document_id: id, fields: 'tabs/tabProperties/tabId' })).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.equal((await run({ document_url: first, document_id: 'other_synthetic_id_1234', fields: 'title' })).code,
    'EDITORS_TARGET_INVALID');
  assert.equal((await run({ document_url: sheetUrl, fields: 'documentId' })).code, 'EDITORS_TARGET_INVALID');
  assert.deepEqual(calls, [], 'invalid or incomplete projections fail before any browser activity');

  for (const actual of [neighbor, docUrl, first.replace(id, 'synthetic_other_doc_1234')]) {
    observed = { ...frame, documentReference: actual };
    const result = await run({ document_url: first, fields: 'title,tabs/tabProperties/tabId' });
    assert.equal(result.code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(result.stage, 'document_navigation');
    assert.equal(result.outcome, 'not_dispatched');
  }
  observed = { ...frame, title: 'Loading or truncated title' };
  assert.equal((await run({ document_url: first, fields: 'title' })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(await run({ document_url: first, fields: 'documentId' }), { ...ready, documentId: id });
  observed = { ...frame, title: '', documentReference: undefined, text: 'You need access' };
  assert.equal((await run({ document_url: first, fields: 'documentId' })).code, 'EDITORS_DOCUMENT_ACCESS_REQUIRED');

  const mask = 'body(content(startIndex,endIndex,paragraph(elements(startIndex,endIndex,textRun(content)))))';
  const content = [{ endIndex: 1 },
    { startIndex: 1, endIndex: 5, paragraph: { elements: [{ startIndex: 1, endIndex: 5, textRun: { content: 'A📄\n' } }] } },
    { startIndex: 5, endIndex: 6, paragraph: { elements: [{ startIndex: 5, endIndex: 6, textRun: { content: '\n' } }] } },
    { startIndex: 6, endIndex: 10, paragraph: { elements: [{ startIndex: 6, endIndex: 10, textRun: { content: 'B\tβ\n' } }] } },
  ];
  const plainDoc = text => plainWordFixture(text, '', paragraph =>
    wordRunFixture(paragraph, '').replaceAll('\t', '</w:t><w:tab/><w:t xml:space="preserve">'));
  const text = 'A📄\n\nB\tβ';
  const useBodyFixture = async (options = {}, transform) => {
    const bodyFixture = await docsFixture(t, { initial: text, openedReference: first, targetReference: first,
      exportDocx: plainDoc, internalText: true, ...options });
    host.useFixture(async ({ operation, args, externalNavigation }) => {
      assert.notEqual(externalNavigation, true);
      assert.ok(['navigate', 'read-text', 'click', 'download-attachment'].includes(operation));
      const observed = await bodyFixture.perform(operation, args);
      return transform ? transform(observed, operation, bodyFixture) : observed;
    });
    return bodyFixture;
  };
  const plain = await useBodyFixture();
  assert.deepEqual(await run({ document_url: first, fields: `documentId,${mask}` }, true),
    { ...ready, documentId: id, body: { content }, documentTabScope: 'current' });
  assert.deepEqual(await run({ document_url: first, fields: `tabs(tabProperties/tabId,documentTab(${mask}))` }),
    { ...ready, tabs: [{ tabProperties: { tabId: 't.selected' }, documentTab: { body: { content } } }], documentTabScope: 'current' });
  assert.deepEqual(await run({ document_url: first, fields: 'body/content/endIndex' }),
    { ...ready, body: { content: [{ endIndex: 1 }, { endIndex: 5 }, { endIndex: 6 }, { endIndex: 10 }] }, documentTabScope: 'current' });
  assert.deepEqual(plain.state(), { document: text, writes: 0, navigations: 3, exports: 6 });
  assert.equal((await run({ document_url: docUrl, fields: mask })).code, 'EDITORS_TARGET_INVALID');
  for (const fields of [
    'body(content(paragraph))', 'body(content(paragraph(elements(textRun(textStyle))))))',
    'tabs(documentTab(body/content/startIndex))', 'body/content/startIndex,tabs(tabProperties/tabId,documentTab/body/content/startIndex)',
    'body(content(table))',
  ]) {
    assert.equal((await run({ document_url: first, fields })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.deepEqual(plain.state(), { document: text, writes: 0, navigations: 3, exports: 6 });

  await useBodyFixture({ initial: 'AB', exportDocx: value => plainWordFixture(value, '',
    () => wordRunFixture('A', '<w:b/>') + wordRunFixture('B', '')) });
  assert.deepEqual(await run({ document_url: first, fields: 'body(content(startIndex,endIndex))' }),
    { ...ready, body: { content: [{ endIndex: 1 }, { startIndex: 1, endIndex: 4 }] }, documentTabScope: 'current' });
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_UI_UNSUPPORTED');
  await useBodyFixture({ initial: 'AB', exportDocx: value => plainWordFixture(value, '',
    () => wordRunFixture('A', '') + '<w:hyperlink r:id="rLink">' + wordRunFixture('B', '') + '</w:hyperlink>') });
  assert.deepEqual(await run({ document_url: first, fields: 'body/content/endIndex' }),
    { ...ready, body: { content: [{ endIndex: 1 }, { endIndex: 4 }] }, documentTabScope: 'current' });
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_UI_UNSUPPORTED');
  await useBodyFixture({ initial: 'A', exportDocx: value => plainWordFixture(value, '', () => wordRunFixture('A', '<w:b/>')) });
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_UI_UNSUPPORTED');
  await useBodyFixture({ exportDocx: value => plainWordFixture(value, '<w:tbl/>') });
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_UI_UNSUPPORTED');
  await useBodyFixture({ exportDocx: () => plainDoc('different text') });
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_EXPORT_UNVERIFIED');
  await useBodyFixture({}, (observed, op, fixture) => op === 'read-text' && fixture.state().exports === 2
    ? { ...observed, documentReference: neighbor } : observed);
  assert.equal((await run({ document_url: first, fields: mask })).code, 'EDITORS_TARGET_UNVERIFIED');

  await useBodyFixture({ initial: 'A'.repeat(14_000) });
  const oversized = await run({ document_url: first, fields: mask });
  assert.equal(oversized.code, 'EDITORS_RESULT_TOO_LARGE');
  assert.ok(!Object.hasOwn(oversized, 'body'));
});

test('packed document readers bind whole-document fields and UTF-16 results to verified tab IDs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-document-tab-tree-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'TEMPORARY_DOWNLOAD', 'ORDERED_DOCUMENT_TREE'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const first = docUrl + '?tab=t.0', nested = docUrl + '?tab=t.nested';
  const makeBrowser = async ({ collapsed = false, wrongSelection = false, reorder = false, foreign = false, notice = false,
    firstText = 'A😀\nOne', nestedText = '😀\nOther', withTable, withTables = false } = {}) => {
    const table = value => '<w:tbl><w:tr><w:tc><w:p>' + wordRunFixture(value) + '</w:p></w:tc></w:tr></w:tbl>';
    const fixtures = new Map(await Promise.all([[first, firstText], [nested, nestedText]].map(async ([url, initial]) => {
      const fixture = await docsFixture(t, {
        initial: url === withTable ? initial + '\n😀' : initial,
        targetReference: url, openedReference: url, internalText: true,
        exportDocx: value => url === withTable ? fixtureArchive({ 'word/document.xml': '<w:document><w:body>'
          + value.split('\n').slice(0, -1).map(line => '<w:p>' + wordRunFixture(line) + '</w:p>').join('')
          + table('😀') + '</w:body></w:document>' })
          : plainWordFixture(value, withTables ? table(value) : ''),
      });
      return [url, fixture];
    })));
    let active = first, reads = 0, dismissals = 0;
    const nav = [];
    host.useFixture(async ({ operation, args, referenceRoutes }) => {
      const rule = referenceRoutes.find(route => route.prefix === '/document/d/').orderedItems;
      assert.deepEqual(rule.root, [{ tag: 'div', role: 'tree' }]);
      assert.deepEqual(rule.item, { tag: 'div', className: 'chapter-container' });
      assert.equal(rule.idPrefix, 'chapter-container-t.');
      assert.equal(rule.selectionPath.at(-1).role, 'treeitem');
      assert.equal(rule.requireExpanded.className, 'chapterItemArrowContainer');
      if (operation === 'navigate') {
        nav.push(args.url);
        active = args.url === docUrl ? first : args.url;
        return fixtures.get(active).perform(operation, { ...args, url: active });
      }
      const fixture = fixtures.get(active);
      if (args.readOrderedItems) {
        assert.equal(operation, 'read-text');
        assert.deepEqual(args, { readOrderedItems: true, offset: 0 });
        assert.equal(notice, false);
        const ids = ++reads > 1 && reorder ? ['nested', '0'] : ['0', 'nested'];
        return { ...(await fixture.perform(operation, {})), title: '', text: '', controls: [], scanLimited: collapsed,
          orderedItems: collapsed ? null : { offset: 0, total: ids.length, ids,
            selectedId: wrongSelection ? 'nested' : new URL(active).searchParams.get('tab').slice(2),
            orderSha256: createHash('sha256').update(JSON.stringify(ids)).digest('hex') } };
      }
      if (args.controlMatch) {
        assert.equal(operation, 'read-text');
        assert.equal(notice, true);
        assert.equal(args.controlMatch.className, 'appsElementsCalloutCloseButtonIcon');
        return { ...(await fixture.perform(operation, {})), frameId: 'native-notice',
          controls: [{ role: 'button', label: 'Close', x: 42, y: 1 }] };
      }
      if (operation === 'click' && args.frameId === 'native-notice') {
        assert.equal(args.x, 42);
        dismissals++;
        notice = false;
        return fixture.perform('read-text', {});
      }
      const frame = await fixture.perform(operation, args);
      if (foreign && active === nested) {
        return { ...frame, documentReference: nested.replace('synthetic_document_1234', 'synthetic_foreign_doc') };
      }
      if (operation === 'read-text') {
        if (notice) frame.text = 'This document has content in multiple tabs';
        frame.controls.push({ role: 'button', label: 'Hide tabs and outlines' });
      }
      return frame;
    });
    return { nav, reads: () => reads, dismissals: () => dismissals, states: () => [...fixtures.values()].map(item => item.state()) };
  };
  const run = (command, patch = {}) => packaged.runEditors([command, '--spec',
    JSON.stringify({ document_url: docUrl, ...patch })], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1',
  });
  let browser = await makeBrowser({ notice: true });
  const fields = 'tabs(tabProperties/tabId)';
  const ids = ['t.0', 't.nested'].map(tabId => ({ tabProperties: { tabId } }));
  assert.deepEqual(await run('get-document', { fields }), {
    schemaVersion: 1, state: 'ready', tabs: ids, documentTabScope: 'all',
  });
  assert.deepEqual(browser.nav, [docUrl]);
  assert.equal(browser.reads(), 1);
  assert.equal(browser.dismissals(), 1);
  assert.deepEqual(browser.states().map(state => state.exports), [0, 0]);

  const tableView = { view: 'tables', includeTabIds: true };
  const tables = { withTables: true, firstText: 'First table', nestedText: 'Nested table' };
  const table = (tabId, url, tableNumber, text) => ({
    kind: 'table', tabId, url, tableNumber, rows: [[{ column: 1, columnSpan: 1, text }]],
  });
  browser = await makeBrowser(tables);
  const tableList = await run('read-document-structure', tableView);
  assert.equal(tableList.documentTabScope, 'all');
  assert.equal(tableList.url, docUrl);
  assert.deepEqual(tableList.items, [table('t.0', first, 1, tables.firstText), table('t.nested', nested, 2, tables.nestedText)]);
  assert.equal(tableList.nextOffset, null);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  assert.deepEqual(browser.states().map(state => [state.exports, state.writes]), [[1, 0], [1, 0]]);
  assert.equal(browser.reads(), 2);

  browser = await makeBrowser(tables);
  const oneTabTables = await run('read-document-structure', { ...tableView, tab_id: 't.nested' });
  assert.equal(oneTabTables.documentTabScope, 'current');
  assert.equal(oneTabTables.tabId, 't.nested');
  assert.deepEqual(oneTabTables.items, [table('t.nested', nested, 1, tables.nestedText)]);
  assert.deepEqual(browser.states().map(state => state.exports), [0, 1]);
  assert.equal(browser.reads(), 0, 'an exact tab does not need all-tab inventory');

  const largeTables = { withTables: true, firstText: 'a'.repeat(7100), nestedText: 'b'.repeat(7100) };
  browser = await makeBrowser(largeTables);
  const tablesPage = await run('read-document-structure', tableView);
  assert.deepEqual(tablesPage.items, [table('t.0', first, 1, largeTables.firstText)]);
  assert.equal(tablesPage.nextOffset, 1);
  browser = await makeBrowser(largeTables);
  const lastTable = await run('read-document-structure', { ...tableView, offset: tablesPage.nextOffset });
  assert.deepEqual(lastTable.items, [table('t.nested', nested, 2, largeTables.nestedText)]);
  assert.equal(lastTable.nextOffset, null);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);

  for (const [options, code] of [
    [{ collapsed: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ reorder: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ foreign: true }, 'EDITORS_TARGET_UNVERIFIED'],
  ]) {
    browser = await makeBrowser({ ...tables, ...options });
    const result = await run('read-document-structure', tableView);
    assert.equal(result.code, code);
    assert.ok(!Object.hasOwn(result, 'items'));
    if (options.collapsed) assert.deepEqual(browser.states().map(state => state.exports), [0, 0]);
  }
  browser = await makeBrowser(tables);
  for (const options of [{ ...tableView, includeTabIds: 'true' }, { ...tableView, view: 'text' }]) {
    assert.equal((await run('read-document-structure', options)).code, 'EDITORS_SPEC_INVALID');
  }
  assert.deepEqual(browser.nav, []);

  browser = await makeBrowser();
  const scopedBody = 'tabs(tabProperties/tabId,documentTab/body/content/endIndex)';
  const body = await run('get-document', { fields: scopedBody });
  assert.equal(body.documentTabScope, 'all');
  assert.deepEqual(body.tabs, ids.map((tab, index) => ({ ...tab,
    documentTab: { body: { content: (index === 0 ? [1, 5, 9] : [1, 4, 10]).map(endIndex => ({ endIndex })) } } })));
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  assert.deepEqual(browser.states().map(state => [state.exports, state.writes]), [[2, 0], [2, 0]]);
  assert.equal(browser.reads(), 2);

  browser = await makeBrowser();
  const text = await run('read-document-structure', { view: 'text' });
  assert.equal(text.documentId, 'synthetic_document_1234');
  assert.equal(text.title, 'Fixture');
  assert.equal(text.document_url, docUrl);
  assert.equal(text.documentTabScope, 'all');
  assert.equal(text.indexUnit, 'utf16_google_docs_body');
  assert.equal(text.nextOffset, null);
  assert.ok(!Object.hasOwn(text, 'tabId'));
  assert.deepEqual(text.paragraphs, [
    { tabId: 't.0', text: 'A😀', startIndex: 1, endIndex: 5 },
    { tabId: 't.0', text: 'One', startIndex: 5, endIndex: 9 },
    { tabId: 't.nested', text: '😀', startIndex: 1, endIndex: 4 },
    { tabId: 't.nested', text: 'Other', startIndex: 4, endIndex: 10 },
  ]);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  assert.deepEqual(browser.states().map(state => [state.exports, state.writes]), [[2, 0], [2, 0]]);

  // The byte budget runs out between tabs. The cursor counts paragraphs
  // across both, while native indices restart on the next tab.
  const large = { firstText: 'a'.repeat(7000), nestedText: 'b'.repeat(7000) };
  browser = await makeBrowser(large);
  const firstPage = await run('read-document-structure', { view: 'text' });
  assert.deepEqual(firstPage.paragraphs, [{ tabId: 't.0', text: large.firstText, startIndex: 1, endIndex: 7002 }]);
  assert.equal(firstPage.nextOffset, 1);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  browser = await makeBrowser(large);
  const lastPage = await run('read-document-structure', { view: 'text', offset: firstPage.nextOffset });
  assert.deepEqual(lastPage.paragraphs, [{ tabId: 't.nested', text: large.nestedText, startIndex: 1, endIndex: 7002 }]);
  assert.equal(lastPage.nextOffset, null);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  await makeBrowser({ ...large, reorder: true });
  assert.equal((await run('read-document-structure', { view: 'text' })).code, 'EDITORS_TARGET_UNVERIFIED');
  await makeBrowser({ firstText: 'x'.repeat(14_000) });
  assert.equal((await run('read-document-structure', { view: 'text' })).code, 'EDITORS_RESULT_TOO_LARGE');

  // Both tabs qualify. Seeing only one item on the first page must not
  // turn it into the unique range or discard text from the second page.
  await makeBrowser(large);
  const candidates = await run('read-document-structure', { index_within: 1 });
  assert.equal(candidates.items.length, 1);
  assert.equal(candidates.nextOffset, 1);
  assert.equal(Object.hasOwn(candidates, 'resolvedRange'), false);
  await makeBrowser(large);
  const remaining = await run('read-document-structure', { index_within: 1, offset: candidates.nextOffset });
  assert.equal(remaining.items[0].text, large.nestedText);
  assert.equal(remaining.nextOffset, null);
  assert.equal(Object.hasOwn(remaining, 'resolvedRange'), false);

  browser = await makeBrowser();
  const firstMatch = await run('find-exported-document-range', { text_to_find: '😀', instance: 1 });
  assert.deepEqual(firstMatch.resolvedRange, { tabId: 't.0', startIndex: 2, endIndex: 4, matchedText: '😀' });
  assert.deepEqual(firstMatch.items, [{ tabId: 't.0', url: first, startIndex: 2, endIndex: 4 }]);
  assert.equal(firstMatch.nextOffset, null);
  assert.deepEqual(browser.nav, [docUrl], 'a verified first match needs no navigation to a later tab');
  assert.deepEqual(browser.states().map(state => state.exports), [2, 0]);
  assert.equal(browser.reads(), 2, 'still verify tab order after stopping at the first match');
  await makeBrowser({ reorder: true });
  assert.equal((await run('find-exported-document-range', { text_to_find: '😀', instance: 1 })).code, 'EDITORS_TARGET_UNVERIFIED');

  browser = await makeBrowser({ withTable: nested });
  const secondMatch = await run('find-exported-document-range', { text_to_find: '😀', instance: 2 });
  assert.deepEqual(secondMatch.resolvedRange, { tabId: 't.nested', startIndex: 1, endIndex: 3, matchedText: '😀' });
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  assert.equal(browser.reads(), 2);

  // A missing second occurrence in the verified prefix can't exclude a
  // match in the trailing table. Don't skip it and return from another tab.
  browser = await makeBrowser({ withTable: first });
  assert.equal((await run('find-exported-document-range', { text_to_find: '😀', instance: 2 })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(browser.nav, [docUrl]);
  assert.deepEqual(browser.states().map(state => state.exports), [1, 0]);

  browser = await makeBrowser();
  const matches = await run('find-exported-document-range', { text_to_find: '😀', offset: 1 });
  assert.deepEqual(matches.items, [{ tabId: 't.nested', url: nested, startIndex: 1, endIndex: 3 }]);
  assert.equal(Object.hasOwn(matches, 'resolvedRange'), false);
  assert.deepEqual(browser.states().map(state => state.exports), [2, 2]);
  await makeBrowser();
  const later = await run('read-document-structure', { index_within: 4, offset: 1 });
  assert.deepEqual(later.items.map(item => item.tabId), ['t.nested']);
  assert.equal(Object.hasOwn(later, 'resolvedRange'), false);

  browser = await makeBrowser();
  const paragraphs = await run('read-document-structure', { index_within: 4 });
  assert.equal(paragraphs.documentTabScope, 'all');
  assert.equal(Object.hasOwn(paragraphs, 'resolvedRange'), false);
  assert.deepEqual(paragraphs.items.map(({ tabId, text, startIndex, endIndex }) => [tabId, text, startIndex, endIndex]), [
    ['t.0', 'A😀', 1, 5], ['t.nested', 'Other', 4, 10],
  ]);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  browser = await makeBrowser();
  const unique = await run('read-document-structure', { index_within: 9 });
  assert.deepEqual(unique.resolvedRange, { tabId: 't.nested', startIndex: 4, endIndex: 10, matchedText: 'Other\n' });
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  browser = await makeBrowser();
  const match = await run('find-exported-document-range', { text_to_find: '😀', instance: 2 });
  assert.equal(match.documentId, 'synthetic_document_1234');
  assert.equal(match.document_url, docUrl);
  assert.deepEqual(match.resolvedRange, { tabId: 't.nested', startIndex: 1, endIndex: 3, matchedText: '😀' });
  assert.deepEqual(match.items, [{ tabId: 't.nested', url: nested, startIndex: 1, endIndex: 3 }]);
  assert.deepEqual(browser.nav, [docUrl, nested, first]);
  // An incomplete tree is never a successful single-tab read. The agent
  // can compare the current link with a screenshot before narrowing scope.
  for (const [command, options] of [
    ['read-document-structure', { index_within: 4 }], ['read-document-structure', { view: 'text' }],
    ['find-exported-document-range', { text_to_find: 'One' }], ['get-document', { fields }],
  ]) {
    browser = await makeBrowser({ collapsed: true });
    assert.deepEqual(await run(command, options), {
      schemaVersion: 1, state: 'error', code: 'EDITORS_UI_UNSUPPORTED', outcome: 'not_dispatched',
      stage: 'document_tab_inventory', reference: { url: first, tabId: 't.0', documentTabScope: 'current' },
    });
    assert.deepEqual(browser.states().map(state => [state.exports, state.writes]), [[0, 0], [0, 0]]);
  }
  await makeBrowser({ wrongSelection: true });
  const mismatch = await run('get-document', { fields });
  assert.equal(mismatch.code, 'EDITORS_UI_UNSUPPORTED');
  assert.ok(!Object.hasOwn(mismatch, 'reference'));
  await makeBrowser({ reorder: true });
  assert.equal((await run('get-document', { fields: scopedBody })).code, 'EDITORS_TARGET_UNVERIFIED');
  await makeBrowser({ foreign: true });
  assert.equal((await run('get-document', { fields: scopedBody })).code, 'EDITORS_TARGET_UNVERIFIED');
});

test('packed get-document projects named and direct paragraph styles from the same native tab', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-paragraph-style-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'TEMPORARY_DOWNLOAD', 'EMBEDDED_TEXT'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const id = 'synthetic_document_1234';
  const tab = docUrl + '?tab=t.selected';
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const header = 'Overview 📄';
  const text = header + '\nAB\nTitle';
  const end = header.length + 2;
  const definition = (id, name, extra = '') => `<w:style w:type="paragraph" w:styleId="${id}" ${extra}><w:name w:val="${name}"/></w:style>`;
  const formattedWord = ({ custom, duplicateStyle, foreignDefault, exactSpacing, externalStyles, otherText } = {}) => fixtureArchive({
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
      + '<w:p><w:pPr><w:pStyle w:val="Heading1"/><w:jc w:val="center"/><w:keepNext/>'
      + `<w:spacing w:before="240" w:after="80" w:line="360" w:lineRule="${exactSpacing ? 'exact' : 'auto'}"/></w:pPr>`
      + wordRunFixture(otherText ? 'Not the same heading' : header) + '</w:p>'
      + '<w:p><w:pPr><w:bidi/><w:jc w:val="left"/><w:pageBreakBefore w:val="0"/></w:pPr>'
      + wordRunFixture('A', '<w:b/>') + wordRunFixture('B', '') + '</w:p>'
      + '<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>' + wordRunFixture('Title') + '</w:p><w:sectPr/></w:body></w:document>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles"'
      + (externalStyles ? ' TargetMode="External" Target="https://unused.invalid/styles.xml"' : ' Target="styles.xml"') + '/></Relationships>',
    'word/styles.xml': '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
      + definition('Normal', 'normal', foreignDefault ? '' : 'w:default="1"')
      + definition('Heading1', 'heading 1', custom ? 'w:customStyle="1"' : '')
      + (duplicateStyle ? definition('Heading1', 'other name') : '')
      + definition('Title', 'Title')
      + (foreignDefault ? definition('CustomNormal', 'normal', 'w:default="1" w:customStyle="1"') : '') + '</w:styles>',
  });
  let visits;
  const useFixture = async (options = {}) => {
    const docs = await docsFixture(t, { initial: text, openedReference: tab, targetReference: tab,
      exportDocx: () => formattedWord(options), internalText: true });
    visits = [];
    let viewing = false;
    host.useFixture(async ({ operation, args, referenceRoutes }) => {
      if (operation === 'navigate') {
        visits.push(args.url);
        viewing = args.url === viewer;
      }
      if (viewing) {
        assert.ok(['navigate', 'read-text'].includes(operation), 'file type proof does not edit the file');
        if (args.embeddedTextPath) {
          assert.equal(args.embeddedTextPath, '/odp/embed');
          assert.ok(referenceRoutes.some(route => route.origin === 'https://drive.google.com'
            && route.prefix === '/file/d/' && route.readPanelPaths.includes('/odp/embed')));
        }
        return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'fixture-session',
          documentReference: options.foreignFile ? viewer.replace(id, 'synthetic_different_id') : viewer, frameId: 'viewer',
          title: 'Fixture', text: `File details\nType\n${options.office ? 'Microsoft Word' : 'Google Docs'}`,
          controls: [], nextOffset: null, scanLimited: false, ...(args.embeddedTextPath && { embeddedTextPath: args.embeddedTextPath }) };
      }
      const observed = await docs.perform(operation, args);
      return options.foreignTab && visits.length > 2
        ? { ...observed, documentReference: tab.replace('t.selected', 't.other') } : observed;
    });
    return docs;
  };
  const run = (fields, url = tab) => packaged.runEditors(['get-document', '--spec', JSON.stringify({ document_url: url, fields })],
    { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl });
  const styles = 'paragraph(paragraphStyle(namedStyleType,alignment,direction,lineSpacing,spaceAbove(unit),spaceBelow,keepWithNext,pageBreakBefore))';
  const mask = `body(content(startIndex,endIndex,${styles}))`;
  const ready = { schemaVersion: 1, state: 'ready', documentTabScope: 'current', paragraphStyleSource: 'docx_export' };
  const content = [{ endIndex: 1 }, { startIndex: 1, endIndex: end, paragraph: { paragraphStyle: {
    namedStyleType: 'HEADING_1', alignment: 'CENTER', lineSpacing: 150, keepWithNext: true,
    spaceAbove: { unit: 'PT' }, spaceBelow: { magnitude: 4, unit: 'PT' },
  } } }, { startIndex: end, endIndex: end + 3, paragraph: { paragraphStyle: {
    namedStyleType: 'NORMAL_TEXT', alignment: 'END', direction: 'RIGHT_TO_LEFT', pageBreakBefore: false,
  } } }, { startIndex: end + 3, endIndex: end + 9, paragraph: { paragraphStyle: { namedStyleType: 'TITLE' } } }];
  const exact = await useFixture();
  assert.deepEqual(await run(mask), { ...ready, body: { content } });
  assert.deepEqual(visits, [tab, viewer, tab]);
  assert.equal(exact.state().writes, 0);
  assert.equal(exact.state().exports, 2);
  assert.deepEqual(await run(`tabs(tabProperties(tabId),documentTab(${mask}))`),
    { ...ready, tabs: [{ tabProperties: { tabId: 't.selected' }, documentTab: { body: { content } } }] });
  assert.equal((await run(mask, docUrl)).code, 'EDITORS_TARGET_INVALID');
  for (const [options, code] of [[{ custom: true }, 'EDITORS_UI_UNSUPPORTED'], [{ duplicateStyle: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ foreignDefault: true }, 'EDITORS_UI_UNSUPPORTED'], [{ exactSpacing: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ externalStyles: true }, 'EDITORS_OFFICE_EXPORT_INVALID'], [{ otherText: true }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ office: true }, 'EDITORS_TARGET_INVALID'], [{ foreignFile: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ foreignTab: true }, 'EDITORS_TARGET_UNVERIFIED']]) {
    const incompatible = await useFixture(options);
    const rejected = await run(mask);
    assert.equal(rejected.code, code, JSON.stringify(rejected));
    assert.equal(Object.hasOwn(rejected, 'body'), false);
    if (options.office || options.foreignFile || options.foreignTab) assert.equal(incompatible.state().exports, 0);
    assert.equal(incompatible.state().writes, 0);
  }
});

test('editor exports resolve Drive IDs and MIME types without losing the source selector', async () => {
  const command = 'export-file';
  const id = 'synthetic_document_1234';
  const open = 'https://drive.google.com/open?id=' + id;
  assert.deepEqual(parseWorkflow(command, JSON.stringify({ url: sheetUrl, format: 'csv', mime_type: 'text/csv' })),
    { kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl, format: 'csv', firstSheet: true });
  assert.equal(parseWorkflow(command, JSON.stringify({ url: sheetUrl, format: 'csv' })).firstSheet, undefined);
  assert.deepEqual(parseWorkflow(command, JSON.stringify({ url: sheetUrl, mime_type: 'text/tab-separated-values' })),
    { kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl, format: 'tsv', firstSheet: true });
  for (const url of [
    'https://drive.google.com/file/d/' + id + '/view?resourcekey=test-key',
    open + '&resourcekey=test-key',
  ]) {
    const parsed = parseWorkflow(command, JSON.stringify({ url, id, mime_type: 'text/plain' }));
    assert.deepEqual(parsed, { openByDriveId: true, id, url: open + '&resourcekey=test-key', format: 'txt' });
  }
  for (const [mime, format] of [['text', 'odt'], ['spreadsheet', 'ods'], ['presentation', 'odp']]) {
    assert.equal(parseWorkflow(command, JSON.stringify({ id, mime_type: 'application/vnd.oasis.opendocument.' + mime })).format, format);
  }
  for (const [mime_type, format] of [['text/markdown', 'md'], ['application/rtf', 'rtf']]) {
    assert.equal(parseWorkflow(command, JSON.stringify({ url: docUrl, mime_type })).format, format);
    assert.throws(() => parseWorkflow(command, JSON.stringify({ url: sheetUrl, mime_type })), /EDITORS_SPEC_INVALID/u);
  }
  for (const input of [
    { id, url: sheetUrl, mime_type: 'text/csv' },
    { url: open + '&id=synthetic_sheet_1234', mime_type: 'text/plain' },
    { url: 'https://drive.google.com/drive/folders/' + id, mime_type: 'application/pdf' },
    { id, mime_type: 'image/png' },
    { id, format: 'txt', mime_type: 'application/pdf' },
    { url: sheetUrl, format: 'tsv', mime_type: 'text/csv' },
    { url: docUrl, mime_type: 'text/tab-separated-values' },
    { url: docUrl, mime_type: 'application/vnd.oasis.opendocument.spreadsheet' },
    { id, mime_type: 'text/plain', print_layout: { paper_size: 'A4', orientation: 'portrait' } },
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify(input)), /EDITORS_(?:TARGET|SPEC)_INVALID/u);

  const frame = { state: 'ready', sessionId: 'private', title: 'Fixture - Google Docs',
    documentReference: docUrl, controls: [], text: '', nextControlsOffset: null, scanLimited: false, frameId: 'fresh' };
  const odtMime = 'application/vnd.oasis.opendocument.text';
  const byId = parseWorkflow(command, JSON.stringify({ id, mime_type: odtMime, title: 'Fixture' }));
  let clicks = 0, downloads = 0, navigations = 0;
  const receipt = await executeWorkflow(command, byId, async (op, args) => {
    if (op === 'navigate') { assert.equal(args.url, open); navigations++; return frame; }
    if (op === 'click') { clicks++; return frame; }
    if (op === 'download-attachment') {
      downloads++;
      assert.equal(args.x, 3);
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'private', mimeType: odtMime };
    }
    assert.equal(op, 'read-text');
    const menu = [{ label: 'Файл', x: 1 }, { label: 'Скачать ►', x: 2 }, { label: 'Формат O penDocument (ODT)', x: 3 }][clicks];
    return { ...frame, controls: menu?.label.toLowerCase().includes(args.controlQuery?.toLowerCase() ?? '')
      ? [{ ...menu, role: 'menuitem', y: 1 }] : [] };
  });
  assert.equal(receipt.mimeType, odtMime);
  assert.deepEqual([navigations, clicks, downloads], [1, 2, 1]);

  for (const [observed, spec, code] of [
    [sheetUrl, byId, 'EDITORS_TARGET_UNVERIFIED'],
    [docUrl, parseWorkflow(command, JSON.stringify({ id, mime_type: 'text/csv' })), 'EDITORS_SPEC_INVALID'],
    [sheetUrl, parseWorkflow(command, JSON.stringify({ id: 'synthetic_sheet_1234', mime_type: 'application/pdf' })),
      'EDITORS_HOST_UPGRADE_REQUIRED'],
  ]) {
    await assert.rejects(executeWorkflow(command, spec, async op => {
      assert.ok(['navigate', 'read-text'].includes(op), 'refused target must never reach an export control');
      return { ...frame, documentReference: observed };
    }, { pdfFormDownload: false }), { code });
  }
});

test('Slides TXT uses the native export and verifies opaque UTF-8 before delivery', async t => {
  const command = 'export-file';
  const id = 'synthetic_deck_1234';
  const url = `https://docs.google.com/presentation/d/${id}/edit#slide=id.g123`;
  const mime = 'text/plain';
  const directory = await mkdtemp(join(tmpdir(), 'editor-slides-txt-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const attachments = join(directory, 'attachments-by-extension');
  await mkdir(attachments);
  const filePath = join(attachments, '52018cb8-bd66-478c-9fb5-6009af4f84cc.txt');
  const plain = Buffer.from('Premier\u2028Первый слайд\nLast slide');
  const run = async ({ russian = true, opaque = true, byId = false, inline = false, changedFile = false,
    data = plain, wrongHash = false } = {}) => {
    let clicks = 0, downloads = 0;
    await writeFile(filePath, data);
    const labels = russian ? ['Файл', 'Скачать ►', 'Обычный текст (. t xt)']
      : ['File', 'Download', 'Plain text (.txt)'];
    const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: 'fresh',
      title: 'Fixture - Google ' + (russian ? 'Презентации' : 'Slides'), documentReference: url,
      controls: [], text: '', nextOffset: null, scanLimited: false, nextControlsOffset: null };
    const spec = inline
      ? parseCommand(['fetch-drive-file', '--spec', JSON.stringify({ url, download_raw_file: true, raw_export_mime_type: mime })]).spec
      : parseWorkflow(command, JSON.stringify({ ...(byId ? { id } : { url }), mime_type: mime }));
    return executeWorkflow(command, spec, async (op, args) => {
      if (op === 'navigate') {
        assert.equal(args.url, byId ? `https://drive.google.com/open?id=${id}` : url);
        return frame;
      }
      if (op === 'click') { assert.equal(args.x, ++clicks); return frame; }
      if (op === 'download-attachment') {
        assert.equal(++downloads, 1);
        assert.equal(clicks, 2);
        assert.equal(args.x, 3);
        assert.equal(Object.hasOwn(args, 'temporaryMimeType'), false);
        return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'private', filePath,
          mimeType: opaque ? 'application/octet-stream' : mime, sizeBytes: data.length,
          sha256: createHash('sha256').update(wrongHash ? Buffer.alloc(0) : data).digest('hex'),
          expiresAt: Date.now() + 60_000 };
      }
      assert.equal(op, 'read-text');
      const label = labels[clicks];
      return { ...frame, controls: label?.toLowerCase().includes(args.controlQuery?.toLowerCase() ?? '')
        ? [{ label, role: 'menuitem', x: clicks + 1, y: 1 }] : [],
      documentReference: changedFile && downloads ? url.replace(id, 'synthetic_other_1234') : url };
    }, { temporaryDownloads: true });
  };
  assert.equal((await run({ byId: true })).mimeType, mime);
  assert.deepEqual(await readFile(filePath), plain, 'explicit export keeps the verified receipt');
  assert.equal((await run({ russian: false, opaque: false })).mimeType, mime);
  const inline = await run({ inline: true });
  assert.deepEqual(inline, { representation: 'raw_file_base64', id, mimeType: mime, sizeBytes: plain.length,
    sha256: createHash('sha256').update(plain).digest('hex'), dataBase64: plain.toString('base64') });
  await assert.rejects(readFile(filePath), { code: 'ENOENT' });
  await assert.rejects(run({ wrongHash: true }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run({ data: Buffer.from([255, 254]) }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run({ inline: true, data: Buffer.from([65, 0, 66]) }), { code: 'EDITORS_EXPORT_UNVERIFIED' });
  await assert.rejects(run({ changedFile: true }), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.throws(() => parseWorkflow(command, JSON.stringify({ url, mime_type: mime, documentTabScope: 'all' })),
    { code: 'EDITORS_SPEC_INVALID' });
});

test('Google Docs advances the native tab export dialog only with verified scope', async t => {
  const command = 'export-file';
  const url = docUrl + '?tab=t.selected';
  const officeMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const temporary = await mkdtemp(join(tmpdir(), 'trelio-doc-tab-text-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const bytes = Buffer.from('📄 First tab\n📑 Second tab');
  const table = value => '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>' + value + '</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const run = async ({ all = false, russian = false, mixedLanguage = false, scopeVisible = true, conflictingScope = false,
    changeWorks = true, switchesTab = false, direct = false, readText = false, readTables = false, connectorText = false,
    rawDefault = false, offset } = {}) => {
    const mimeType = readText ? 'text/plain' : officeMimeType;
    const filePath = join(temporary, readText ? 'receipt.txt' : 'receipt.docx');
    const labels = russian
      ? { file: 'Файл', download: 'Скачать', format: 'Microsoft Word (.docx)', tab: 'Вкладка',
        current: 'Текущая вкладка', all: 'Все вкладки', export: 'Экспорт' }
      : { file: 'File', download: 'Download', format: 'Microsoft Word (.docx)', tab: 'Tab',
        current: 'Current Tab', all: 'All Tabs', export: 'Export' };
    if (mixedLanguage) Object.assign(labels, { tab: 'Tab', current: 'Current Tab', all: 'All Tabs' });
    if (readText) labels.format = russian ? 'Текст в формате TXT' : 'Plain Text (.txt)';
    let view = 'editor', scope = 'current', serial = 0, reference = url;
    const actions = [];
    const control = (label, x, role = 'menuitem') => ({ label, x, y: 1, role });
    const read = () => ({ state: 'ready', sessionId: 'private', title: 'Fixture', documentReference: reference,
      text: ['dialog', 'dropdown'].includes(view) ? [
        labels.tab, scopeVisible ? labels[scope] : 'unverified',
        ...(conflictingScope ? [labels.tab, labels.all] : []), 'Cancel',
      ].join('\n') : '',
      nextControlsOffset: null, scanLimited: false, frameId: String(++serial) });
    const receipt = async () => {
      const file = { ...read(), kind: 'trelio.browser-file/v1', mimeType };
      if (!readText && !readTables && !rawDefault) return file;
      const content = readText ? bytes : fixtureArchive({
        'word/document.xml': '<w:document><w:body>' + (scope === 'all' ? table('Other tab') : '')
          + '<w:p/><w:sectPr/>' + table('Selected tab') + '</w:body></w:document>',
      });
      await writeFile(filePath, content, { mode: 0o600 });
      return { ...file, filePath, sizeBytes: content.length, expiresAt: Date.now() + 60_000,
        sha256: createHash('sha256').update(content).digest('hex') };
    };
    const operation = readTables ? 'read-document-structure' : readText ? 'read-document-section' : command;
    const spec = rawDefault
      ? parseCommand(['fetch-drive-file', '--spec', JSON.stringify({ url, download_raw_file: true, include_base64: false })]).spec
      : parseWorkflow(operation, JSON.stringify(connectorText
      ? { document_url: docUrl, tab_id: null, offset: 1, limit: 8 } : readTables
      ? { document_url: all ? docUrl : url, offset }
      : { url, ...(readText ? { offset: 1, limit: 8 } : { mime_type: mimeType }), ...(all && { documentTabScope: 'all' }) }));
    const result = executeWorkflow(operation, spec, async (op, args) => {
      if (op === 'navigate') { assert.equal(args.url, connectorText || readTables && all ? docUrl : url); return read(); }
      if (op === 'read-text') {
        const controls = {
          editor: [control(labels.file, 1)],
          file: [control(labels.download, 2)],
          formats: [control(labels.format, 3)],
          dialog: [control(labels[scope], 4, 'combobox'), control(labels.export, 6, 'button')],
          dropdown: [control(labels.all, 5, 'option'), control(labels.current, 7, 'option')],
        }[view];
        return { ...read(), controls: controls.filter(item => !args.controlQuery
          || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      }
      assert.equal(args.frameId, String(serial));
      if (op === 'click') {
        actions.push(args.x);
        switch (args.x) {
          case 1: assert.equal(view, 'editor'); view = 'file'; break;
          case 2: assert.equal(view, 'file'); view = 'formats'; break;
          case 4: assert.equal(view, 'dialog'); view = 'dropdown'; break;
          case 5: assert.equal(view, 'dropdown'); view = 'dialog'; if (changeWorks) scope = 'all'; break;
          default: assert.fail('Unexpected click');
        }
        return read();
      }
      assert.equal(op, 'download-attachment');
      assert.equal(args.temporaryMimeType, readText || readTables ? mimeType : undefined);
      actions.push(args.x);
      if (args.x === 3) {
        assert.equal(view, 'formats');
        if (direct) { view = 'editor'; return receipt(); }
        view = 'dialog';
        if (switchesTab) reference = docUrl + '?tab=t.another';
        return { state: 'error', sessionId: 'private', reason: 'attachment_link_required' };
      }
      assert.equal(args.x, 6);
      assert.equal(view, 'dialog');
      assert.equal(scope, all ? 'all' : 'current');
      view = 'editor';
      return receipt();
    }, { temporaryDownloads: readText || readTables });
    return { result, actions };
  };

  for (const [options, expected, code] of [
    [{}, [1, 2, 3, 6]],
    [{ russian: true, mixedLanguage: true }, [1, 2, 3, 6]],
    [{ all: true, russian: true }, [1, 2, 3, 4, 5, 6]],
    [{ scopeVisible: false }, [1, 2, 3], 'EDITORS_UI_UNSUPPORTED'],
    [{ conflictingScope: true }, [1, 2, 3], 'EDITORS_UI_UNSUPPORTED'],
    [{ all: true, changeWorks: false }, [1, 2, 3, 4, 5], 'EDITORS_EXPORT_UNVERIFIED'],
    [{ switchesTab: true }, [1, 2, 3], 'EDITORS_TARGET_UNVERIFIED'],
    [{ all: true, direct: true }, [1, 2, 3], 'EDITORS_EXPORT_UNVERIFIED'],
  ]) {
    const { result, actions } = await run(options);
    if (code) await assert.rejects(result, { code });
    else assert.equal((await result).mimeType, officeMimeType);
    assert.deepEqual(actions, expected);
  }
  const wholeDocument = await run({ all: true, readText: true, russian: true, mixedLanguage: true });
  assert.deepEqual(await wholeDocument.result, { text: ' First t', offset: 1, nextOffset: 9,
    representation: 'plain_text_export', documentTabScope: 'all', url: docUrl });
  assert.deepEqual(wholeDocument.actions, [1, 2, 3, 4, 5, 6]);
  const connectorWholeDocument = await run({ all: true, readText: true, connectorText: true });
  assert.deepEqual(await connectorWholeDocument.result, { text: ' First t', offset: 1, nextOffset: 9,
    representation: 'plain_text_export', documentTabScope: 'all', offsetUnit: 'unicode_code_point', url: docUrl });
  assert.deepEqual(connectorWholeDocument.actions, [1, 2, 3, 4, 5, 6]);
  const unverifiedText = await run({ all: true, readText: true, direct: true });
  await assert.rejects(unverifiedText.result, { code: 'EDITORS_EXPORT_UNVERIFIED' });
  assert.deepEqual(unverifiedText.actions, [1, 2, 3]);
  const tableItem = text => ({ kind: 'table', rows: [[{ column: 1, columnSpan: 1, text }]] });
  const allTablesEnvelope = { representation: 'docx_export', documentTabScope: 'all', url: docUrl, nextOffset: null };
  const allTables = await run({ all: true, readTables: true, russian: true });
  assert.deepEqual(await allTables.result, { ...allTablesEnvelope, items: [tableItem('Other tab'), tableItem('Selected tab')] });
  assert.deepEqual(allTables.actions, [1, 2, 3, 4, 5, 6]);
  const continuedTables = await run({ all: true, readTables: true, offset: 1 });
  assert.deepEqual(await continuedTables.result, { ...allTablesEnvelope, items: [tableItem('Selected tab')] });
  const selectedTables = await run({ readTables: true });
  assert.deepEqual(await selectedTables.result, { representation: 'docx_export', offsetUnit: 'utf16_paragraph_text',
    tabId: 't.selected', url, nextOffset: null, items: [tableItem('Selected tab')] });
  assert.deepEqual(selectedTables.actions, [1, 2, 3, 6]);
  const unverifiedTables = await run({ all: true, readTables: true, direct: true });
  await assert.rejects(unverifiedTables.result, { code: 'EDITORS_EXPORT_UNVERIFIED' });
  assert.deepEqual(unverifiedTables.actions, [1, 2, 3]);
  // The selected tab in the source URL remains pinned, but default raw
  // fetch needs the exported bytes from both document tabs.
  const rawDocument = await run({ all: true, rawDefault: true });
  const receipt = await rawDocument.result;
  assert.equal(receipt.mimeType, officeMimeType);
  assert.deepEqual(await readFile(receipt.filePath), fixtureArchive({
    'word/document.xml': '<w:document><w:body>' + table('Other tab')
      + '<w:p/><w:sectPr/>' + table('Selected tab') + '</w:body></w:document>',
  }));
  assert.deepEqual(rawDocument.actions, [1, 2, 3, 4, 5, 6]);
  const unverifiedRawDocument = await run({ all: true, rawDefault: true, direct: true });
  await assert.rejects(unverifiedRawDocument.result, { code: 'EDITORS_EXPORT_UNVERIFIED' });
  assert.deepEqual(unverifiedRawDocument.actions, [1, 2, 3]);
  assert.throws(() => parseWorkflow(command, JSON.stringify({ url: sheetUrl, format: 'xlsx', documentTabScope: 'all' })),
    { code: 'EDITORS_SPEC_INVALID' });
});

test('Google Docs and Sheets select the archive menu item and require a ZIP receipt', async () => {
  const command = 'export-file';
  const mimeType = 'application/zip';
  for (const [url, russian, delivered, explicitArchive] of [
    [docUrl, true, mimeType, true],
    [sheetUrl, false, mimeType, true],
    [sheetUrl, false, mimeType, false],
    [sheetUrl, true, 'text/html', false],
  ]) {
    const request = russian ? { url, format: 'zip' } : { url, mime_type: mimeType };
    const spec = parseWorkflow(command, JSON.stringify(request));
    assert.equal(spec.format, 'zip');
    let view = 'editor', downloads = 0;
    const frame = { state: 'ready', sessionId: 'private', title: 'Fixture', documentReference: url,
      nextControlsOffset: null, scanLimited: false, frameId: 'fresh' };
    const control = (label, x) => ({ label, x, y: 1, role: 'menuitem' });
    const menus = {
      editor: [control(russian ? 'Файл' : 'File', 1)],
      file: [control(russian ? 'Скачать' : 'Download', 2)],
      formats: [control(russian ? 'Веб-страница (HTML)' : 'Web page (.html)', 3),
        ...(explicitArchive ? [control(russian ? 'Веб-страница (H TML, ZIP-архив)' : 'Web page (.html, zipped)', 4)] : [])],
    };
    const output = executeWorkflow(command, spec, async (op, args) => {
      if (op === 'navigate') { assert.equal(args.url, url); return frame; }
      if (op === 'read-text') return { ...frame, controls: menus[view].filter(item => !args.controlQuery
        || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      if (op === 'click') {
        assert.equal(args.x, view === 'editor' ? 1 : 2);
        view = view === 'editor' ? 'file' : 'formats';
        return frame;
      }
      // Prefer the explicit archive when both items are visible. The Sheets
      // HTML-labelled item is admissible only as a file download with ZIP MIME.
      assert.equal(op, 'download-attachment');
      assert.equal(args.x, explicitArchive ? 4 : 3);
      downloads++;
      view = 'editor';
      return { ...frame, kind: 'trelio.browser-file/v1', mimeType: delivered };
    });
    if (delivered === mimeType) assert.equal((await output).mimeType, mimeType);
    else await assert.rejects(output, { code: 'EDITORS_EXPORT_UNVERIFIED' });
    assert.equal(downloads, 1);
  }
  assert.throws(() => parseWorkflow(command, JSON.stringify({ url: docUrl, mime_type: 'text/html' })),
    { code: 'EDITORS_SPEC_INVALID' });
  assert.throws(() => parseWorkflow(command, JSON.stringify({
    url: 'https://docs.google.com/presentation/d/synthetic_deck_1234/edit', mime_type: mimeType,
  })), { code: 'EDITORS_SPEC_INVALID' });
});

test('EPUB opens the exact Google document and checks the publication receipt', async () => {
  const command = 'export-file';
  const mimeType = 'application/epub+zip';
  const id = 'synthetic_document_1234';
  for (const [request, delivered] of [
    [{ url: docUrl, format: 'epub' }, mimeType],
    [{ id, mime_type: mimeType }, mimeType],
    [{ id, mime_type: mimeType }, 'application/zip'],
  ]) {
    const russian = Boolean(request.id);
    const spec = parseWorkflow(command, JSON.stringify(request));
    assert.equal(spec.format, 'epub');
    let view = 'editor', downloads = 0;
    const frame = { state: 'ready', sessionId: 'private', title: 'Fixture', documentReference: docUrl,
      nextControlsOffset: null, scanLimited: false, frameId: 'fresh' };
    const control = (label, x) => ({ label, x, y: 1, role: 'menuitem' });
    const menus = {
      editor: [control(russian ? 'Файл' : 'File', 1)],
      file: [control(russian ? 'Скачать' : 'Download', 2)],
      formats: [control(russian ? 'Веб-страница (HTML, ZIP)' : 'Web page (.html, zipped)', 3),
        control(russian ? 'Электронная книга (E PUB)' : 'EPUB Publication (.epub)', 4)],
    };
    const output = executeWorkflow(command, spec, async (op, args) => {
      if (op === 'navigate') {
        assert.equal(args.url, russian ? 'https://drive.google.com/open?id=' + id : docUrl);
        return frame;
      }
      if (op === 'read-text') return { ...frame, controls: menus[view].filter(item => !args.controlQuery
        || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
      if (op === 'click') {
        assert.equal(args.x, view === 'editor' ? 1 : 2);
        view = view === 'editor' ? 'file' : 'formats';
        return frame;
      }
      assert.equal(op, 'download-attachment');
      assert.equal(args.x, 4);
      downloads++;
      view = 'editor';
      return { ...frame, kind: 'trelio.browser-file/v1', mimeType: delivered };
    });
    if (delivered === mimeType) assert.equal((await output).mimeType, mimeType);
    else await assert.rejects(output, { code: 'EDITORS_EXPORT_UNVERIFIED' });
    assert.equal(downloads, 1);
  }
  assert.throws(() => parseWorkflow(command, JSON.stringify({ url: sheetUrl, mime_type: mimeType })),
    { code: 'EDITORS_SPEC_INVALID' });
});

test('shared drives come from one selected catalogue row and the resulting native folder ID', async () => {
  const command = 'list-shared-drives';
  const page = 'https://drive.google.com/drive/shared-drives';
  const target = id => 'https://drive.google.com/drive/folders/' + id;
  const drives = ['synthetic_shared_drive_1', 'synthetic_shared_drive_2'].map(id => ({
    id, name: 'Same title', url: target(id),
  }));
  const input = extras => parseWorkflow(command, JSON.stringify(extras ?? {}));
  assert.equal(input().url, page);
  for (const extra of [{ url: page }, { includeDetails: true }, { limit: 0 }, { cursor: 'invalid' }]) {
    assert.throws(() => input(extra), { code: 'EDITORS_SPEC_INVALID' });
  }
  function fixture({ available = drives, pageVerified = true, unrelated = false, committed = page,
    addressAfterNavigation = false } = {}) {
    let catalogue = false, selected, response, sequence = 0, selectionFrame;
    const opened = [];
    const perform = async (op, args) => {
      const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private',
        frameId: String(++sequence), scanLimited: false, nextControlsOffset: null, controls: [], text: '' };
      if (op === 'navigate') {
        assert.equal(args.url, page);
        catalogue = true;
        selected = undefined;
        return addressAfterNavigation ? frame : { ...frame, pageUrl: committed };
      }
      if (op === 'click') {
        assert.ok(catalogue);
        selected = args.x;
        return frame;
      }
      if (op === 'key') {
        assert.ok(catalogue && selected !== undefined && args.frameId === selectionFrame);
        assert.equal(args.key, 'Enter');
        catalogue = false;
        response = available[selected - 1];
        opened.push(response.id);
        // The native route may still be mounting when it acknowledges Enter.
        return frame;
      }
      assert.equal(op, 'read-text');
      if (!catalogue) {
        assert.deepEqual(args, { includeControls: false });
        return { ...frame, title: response.name + ' - Google Drive',
          documentReference: unrelated ? docUrl : response.url };
      }
      if (args.expectedPageUrl === undefined) {
        assert.deepEqual(args, { includeControls: false });
        assert.ok(addressAfterNavigation);
        return { ...frame, pageUrl: committed };
      }
      assert.equal(args.expectedPageUrl, committed);
      if (selected !== undefined && args.controlView === 'rows') selectionFrame = frame.frameId;
      return { ...frame, pageVerified, rowViewport: { rowCount: available.length, top: 0, remaining: 0, height: 300 },
        controls: args.controlView === 'rows' ? available.map((item, index) => {
          const rowIndex = index + 1;
          return { role: 'row', label: item.name, rowIndex, selected: selected === rowIndex, x: rowIndex, y: 1 };
        }).filter(item => !args.controlQuery || item.label.includes(args.controlQuery)) : [] };
    };
    return { opened, run: extras => executeWorkflow(command, input(extras), perform) };
  }
  const sameTitle = fixture();
  const first = await sameTitle.run({ limit: 1 });
  assert.deepEqual(first.drives, [drives[0]]);
  assert.equal(first.rowCount, 2);
  assert.equal(first.visibility, 'visible');
  const second = await sameTitle.run({ cursor: first.nextCursor });
  assert.deepEqual(second.drives, [drives[1]]);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(sameTitle.opened, drives.map(drive => drive.id));
  assert.deepEqual(await fixture({ available: [] }).run(), {
    drives: [], rowCount: 0, nextCursor: null, visibility: 'visible',
  });
  const slotZero = 'https://drive.google.com/drive/u/0/shared-drives';
  for (const addressAfterNavigation of [false, true]) {
    const aliased = fixture({ committed: slotZero, addressAfterNavigation });
    assert.deepEqual((await aliased.run()).drives, drives);
    assert.deepEqual(aliased.opened, drives.map(drive => drive.id));
  }
  for (const committed of [slotZero.replace('/u/0/', '/u/1/'), slotZero + '?q=other',
    page.replace('/shared-drives', '/shared-with-me')]) {
    const differentPage = fixture({ committed });
    await assert.rejects(differentPage.run(), { code: 'EDITORS_TARGET_UNVERIFIED' });
    assert.deepEqual(differentPage.opened, []);
  }
  const stale = fixture({ pageVerified: false });
  await assert.rejects(stale.run(), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.deepEqual(stale.opened, []);
  await assert.rejects(fixture({ unrelated: true }).run({ limit: 1 }),
    { code: 'EDITORS_TARGET_UNVERIFIED', stage: 'drive_shared_drive_open' });
  await assert.rejects(fixture({ available: [drives[0], drives[0]] }).run(), { code: 'EDITORS_TARGET_AMBIGUOUS' });
});

test('the packaged shared drive list reads the independently verified hidden catalogue', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-hidden-drives-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const command = 'list-shared-drives';
  const visible = 'https://drive.google.com/drive/shared-drives';
  const hidden = 'https://drive.google.com/drive/u/0/shared-drives-hidden';
  const target = id => 'https://drive.google.com/drive/folders/' + id;
  const name = 'Same title';
  const ids = ['synthetic_hidden_drive_1', 'synthetic_hidden_drive_2'];
  const visibleIds = ids.map(value => value + '_visible');
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };
  const run = (spec, environment = env) => packaged.runEditors([command, '--spec', JSON.stringify(spec)], environment);
  const listAll = () => packaged.runEditors([command], env);

  function fixture({ title = 'Скрытые общие диски', destination = hidden, available = ids,
    visibleRows = visibleIds, cold = false, missing = false, pageVerified = true, navigationRoles = ['link'],
    emptyWithoutGrid = false, changeSession = false, viewportRows = 10, extraSelected = false,
    shiftedSelectionPage = false } = {}) {
    let active, pending, selected, focusedFrame, latestFrame, latestRows, sequence = 0;
    const followed = [], reads = [], opened = [], navigated = [], scrolls = [];
    const rowHeight = 30;
    const currentRows = () => active === hidden ? available : visibleRows;
    let start = 0;
    host.useFixture(async ({ operation, args, semanticControls, presentation }) => {
      assert.equal(semanticControls, true);
      assert.equal(presentation, 'hidden');
      const frame = {
        kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: String(++sequence),
        scanLimited: false, nextControlsOffset: null, controls: [], text: '',
      };
      if (operation === 'navigate') {
        assert.ok([visible, hidden].includes(args.url));
        navigated.push(args.url);
        active = args.url;
        start = 0;
        selected = undefined;
        return { ...frame, pageUrl: active };
      }
      if (operation === 'follow-link' || operation === 'click' && args.x === 90) {
        assert.equal(active, visible);
        assert.equal(operation, navigationRoles[0] === 'button' ? 'click' : 'follow-link');
        assert.deepEqual(args, { frameId: latestFrame, x: 90, y: 1 });
        followed.push(destination);
        start = 0;
        if (cold) {
          pending = destination;
          return { ...frame, text: title, pageUrl: visible };
        }
        active = destination;
        return { ...frame, text: title, pageUrl: active, sessionId: changeSession ? 'another' : frame.sessionId };
      }
      if (operation === 'scroll') {
        // The list is virtualized. Inventory ends near the bottom and
        // selecting the first recorded drive requires scrolling back up.
        assert.equal(args.frameId, latestFrame);
        scrolls.push(args.deltaY);
        start = Math.max(0, Math.min(currentRows().length - viewportRows, start + Math.round(args.deltaY / rowHeight)));
        return frame;
      }
      if (operation === 'click') {
        // After navigation only row selection is allowed. The adjacent
        // Unhide control must never be actuated.
        assert.ok(active === visible || active === hidden);
        assert.equal(args.frameId, latestFrame);
        assert.ok(latestRows.includes(args.x) && args.y === 1, 'row coordinates belong to this controls page');
        selected = args.x;
        return frame;
      }
      if (operation === 'key') {
        assert.equal(args.key, 'Enter');
        assert.equal(args.frameId, focusedFrame);
        const id = currentRows()[selected - 1];
        opened.push(id);
        active = target(id);
        return { ...frame, title: name + ' - Google Drive', documentReference: active };
      }
      assert.equal(operation, 'read-text');
      if (pending) {
        assert.deepEqual(args, { includeControls: false });
        active = pending;
        pending = undefined;
        return { ...frame, text: title, pageUrl: active };
      }
      assert.equal(args.expectedPageUrl, active);
      reads.push(active);
      latestFrame = frame.frameId;
      if (args.controlView !== 'rows') {
        const emptyText = active === visible
          ? 'Общие диски\nСкрытые общие диски\nОбщие диски предназначены для совместной работы. Если вы станете пользователем такого диска, он появится здесь.'
          : title + '\nНет скрытых общих дисков';
        return { ...frame, pageVerified: active === visible || pageVerified,
          text: emptyWithoutGrid ? emptyText : active === hidden ? title : '',
          controls: active === hidden ? [{ role: 'button', label: 'Восстановить', x: 95, y: 1 }]
            : missing ? [] : navigationRoles.map(role => ({ role, label: title, x: 90, y: 1 })) };
      }
      if (emptyWithoutGrid) return { ...frame, pageVerified: active === visible || pageVerified };
      if (selected !== undefined) focusedFrame = frame.frameId;
      const rows = currentRows();
      // The visual host returns at most 40 plain row controls per read. An
      // identical title keeps both pages even when the skill filters by name.
      const offset = args.controlOffset ?? 0;
      const mounted = rows.slice(start, start + viewportRows);
      latestRows = mounted.slice(offset, offset + 40).map((_, index) => start + offset + index + 1);
      return { ...frame, pageVerified: active === visible || pageVerified,
        nextControlsOffset: offset + 40 < mounted.length ? offset + 40 : null,
        rowViewport: { rowCount: rows.length,
          top: start * rowHeight + (shiftedSelectionPage && selected !== undefined && offset ? rowHeight : 0),
          height: viewportRows * rowHeight,
          remaining: Math.max(0, rows.length - start - viewportRows) * rowHeight },
        controls: latestRows.map(row => ({ role: 'row', label: name, rowIndex: row,
          selected: row === selected || extraSelected && selected !== undefined && row === 41, x: row, y: 1 })) };
    });
    return { followed, reads, opened, navigated, scrolls };
  }
  const recognized = fixture();
  const page = await run({ visibility: 'hidden' });
  assert.deepEqual(page, { schemaVersion: 1, state: 'ready',
    drives: ids.map(id => ({ id, name, url: target(id) })), rowCount: 2, nextCursor: null, visibility: 'hidden' });
  assert.deepEqual(recognized.followed, [hidden]);
  assert.deepEqual(recognized.navigated, [visible, hidden]);
  assert.deepEqual(recognized.opened, ids);
  assert.ok(recognized.reads.includes(hidden));

  const delayed = fixture({ title: 'Hidden shared drives', cold: true });
  const first = await run({ visibility: 'hidden', limit: 1 });
  assert.deepEqual(first.drives.map(drive => drive.id), [ids[0]]);
  const second = await run({ visibility: 'hidden', cursor: first.nextCursor });
  assert.deepEqual(second.drives.map(drive => drive.id), [ids[1]]);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(delayed.followed, [hidden, hidden]);
  const ordinary = await run({ limit: 1 });
  assert.deepEqual(ordinary.drives.map(drive => drive.id), [ids[0] + '_visible']);
  const previous = delayed.opened.slice();
  assert.equal((await run({ visibility: 'hidden', cursor: ordinary.nextCursor })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run({ visibility: 'visible', cursor: first.nextCursor })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.deepEqual(delayed.opened, previous);

  fixture({ available: [] });
  assert.deepEqual(await run({ visibility: 'hidden' }), { schemaVersion: 1, state: 'ready',
    drives: [], rowCount: 0, nextCursor: null, visibility: 'hidden' });
  const buttonDestination = 'https://drive.google.com/drive/shared-drives-hidden';
  const empty = fixture({ navigationRoles: ['button'], destination: buttonDestination, cold: true, emptyWithoutGrid: true });
  for (const visibility of ['visible', 'hidden']) {
    assert.deepEqual(await run({ visibility }), { schemaVersion: 1, state: 'ready',
      drives: [], rowCount: 0, nextCursor: null, visibility });
  }
  assert.deepEqual(empty.followed, [buttonDestination]);
  assert.deepEqual(empty.opened, []);
  assert.equal((await run({ visibility: 'visible', cursor: ordinary.nextCursor })).code, 'EDITORS_TARGET_UNVERIFIED');

  // The argument-free connector has no continuation token. A result must
  // cover both sections, including rows beyond the ordinary 20-row page.
  const many = Array.from({ length: 21 }, (_, i) => 'synthetic_visible_drive_' + i);
  const combined = fixture({ visibleRows: many, navigationRoles: ['button'] });
  const allIds = [...many, ...ids];
  assert.deepEqual(await listAll(), { schemaVersion: 1, state: 'ready',
    drives: allIds.map(id => ({ id, name, url: target(id), hidden: ids.includes(id) })) });
  assert.deepEqual(combined.opened, allIds);
  assert.ok(combined.scrolls.some(delta => delta > 0) && combined.scrolls.some(delta => delta < 0));
  assert.deepEqual(combined.followed, [hidden]);
  assert.deepEqual(combined.navigated, [...Array(many.length + 1).fill(visible), hidden]);
  // A tall viewport can straddle the host's 40-control boundary, while a
  // longer catalogue also needs a real scroll. Only the exact singly selected
  // drive may receive Enter, including when another page contains its namesake.
  const dense = Array.from({ length: 45 }, (_, i) => 'synthetic_dense_drive_' + i);
  const twoControlPages = fixture({ visibleRows: dense, viewportRows: 41 });
  assert.deepEqual((await listAll()).drives?.map(drive => drive.id), [...dense, ...ids]);
  assert.deepEqual(twoControlPages.opened, [...dense, ...ids]);
  assert.ok(twoControlPages.scrolls.length > 0);
  for (const options of [{ extraSelected: true }, { shiftedSelectionPage: true }]) {
    const changed = fixture({ visibleRows: dense, viewportRows: 41, ...options });
    const unsafe = await listAll();
    assert.equal(unsafe.code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(unsafe.drives, undefined);
    assert.deepEqual(changed.opened, []);
  }
  const paged = fixture({ visibleRows: many });
  const bounded = await run({});
  assert.equal(bounded.visibility, 'visible');
  assert.equal(bounded.drives.length, 20);
  assert.ok(bounded.nextCursor);
  assert.deepEqual(paged.followed, []);
  const onlyHidden = fixture({ visibleRows: [], cold: true });
  assert.deepEqual((await listAll()).drives.map(item => item.id), ids);
  assert.deepEqual(onlyHidden.navigated, [visible, hidden]);
  const neither = fixture({ navigationRoles: ['button'], destination: buttonDestination, emptyWithoutGrid: true });
  assert.deepEqual(await listAll(), { schemaVersion: 1, state: 'ready', drives: [] });
  assert.deepEqual(neither.navigated, [visible]);
  assert.deepEqual(neither.followed, [buttonDestination]);
  for (const [options, code] of [
    [{ available: [visibleIds[0]] }, 'EDITORS_TARGET_AMBIGUOUS'],
    [{ pageVerified: false }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ destination: visible.replace('shared-drives', 'my-drive') }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ changeSession: true }, 'EDITORS_SESSION_CHANGED'],
    [{ missing: true }, 'EDITORS_UI_UNSUPPORTED'],
  ]) {
    const failed = fixture(options);
    const result = await listAll();
    assert.equal(result.code, code);
    assert.equal(result.drives, undefined, 'no partial success when the second catalogue cannot be reconciled');
    assert.deepEqual(failed.opened.slice(0, visibleIds.length), visibleIds);
  }
  assert.equal((await packaged.runEditors([command], { ...env, TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code,
    'EDITORS_GUEST_READ_ONLY');
  const ambiguous = fixture({ navigationRoles: ['link', 'button'] });
  assert.equal((await run({ visibility: 'hidden' })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(ambiguous.followed, []);
  for (const [failure, expectedStage] of [
    [{ destination: hidden.replace('/0/', '/1/') }, 'drive_hidden_shared_drives'],
    [{ destination: hidden + '?q=other' }, 'drive_hidden_shared_drives'],
    [{ destination: target(ids[0]) }, 'drive_hidden_shared_drives'],
    [{ pageVerified: false }, 'drive_rows'],
  ]) {
    const blocked = fixture(failure);
    const result = await run({ visibility: 'hidden' });
    assert.equal(result.code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(result.stage, expectedStage);
    assert.deepEqual(blocked.opened, []);
  }
  const unavailable = fixture({ missing: true });
  assert.equal((await run({ visibility: 'hidden' })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.deepEqual(unavailable.followed, []);
  const invalid = fixture();
  assert.equal((await run({ visibility: 'all' })).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await run({ visibility: 'hidden' }, { ...env, TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.deepEqual(invalid.navigated, []);
});

test('Sheets PDF exports the verified whole workbook as a receipt or inline fetch bytes', async t => {
  const command = 'export-file';
  const input = { url: sheetUrl, format: 'pdf', print_layout: { paper_size: 'A5', orientation: 'portrait' } };
  const spec = parseWorkflow(command, JSON.stringify(input));
  assert.equal(parseWorkflow(command, JSON.stringify({ ...input, print_layout: null })).print_layout, null);
  for (const mismatch of [{ url: docUrl }, { format: 'xlsx' }, { print_layout: { paper_size: 'A2', orientation: 'portrait' } }]) {
    assert.throws(() => parseWorkflow(command, JSON.stringify({ ...input, ...mismatch })), /EDITORS_SPEC_INVALID/u);
  }
  const state = { state: 'ready', sessionId: 'private', title: 'Fixture', documentReference: sheetUrl,
    scanLimited: false, nextControlsOffset: null };
  const control = (role, label, x, fields = {}) => ({ role, label, x, y: 1, ...fields });
  const defaultPaper = 'A4 (21,0 x 29,7 см)';
  let view, scope, paper, vertical;
  let expectedPaper = 'А5 (14,8 x 21 см)', expectedVertical = true;
  let expectedTemporaryMime;
  let receipt = { ...state, kind: 'trelio.browser-file/v1', mimeType: 'application/pdf' };
  let downloads = 0;
  const perform = async (op, args) => {
    if (op === 'navigate') {
      assert.equal(args.url, sheetUrl);
      view = 'workbook';
      scope = 'Текущий лист';
      paper = defaultPaper;
      vertical = false;
      return state;
    }
    if (op === 'click') {
      switch (args.x) {
        case 1: view = 'file'; break;
        case 2: view = 'formats'; break;
        case 3: view = 'settings'; break;
        case 4: view = 'scope'; break;
        case 5: scope = 'Книга'; view = 'settings'; break;
        case 6: view = 'paper'; break;
        case 7: paper = 'А5 (14,8 x 21 см)'; view = 'settings'; break;
        case 8: vertical = true; break;
        default: assert.fail('Unexpected click');
      }
      return state;
    }
    if (op === 'download-attachment') {
      assert.deepEqual([args.x, args.pdfFormDownload, view, scope, paper, vertical],
        [9, true, 'settings', 'Книга', expectedPaper, expectedVertical]);
      assert.equal(args.temporaryMimeType, expectedTemporaryMime);
      downloads++;
      view = 'workbook';
      return receipt;
    }
    assert.equal(op, 'read-text');
    const controls = {
      workbook: [control('menuitem', 'Файл', 1)],
      file: [control('menuitem', 'Скачать ►', 2)],
      formats: [control('menuitem', 'Формат P DF (.pdf)', 3)],
      scope: [control('option', 'Книга', 5)],
      paper: [control('option', 'А5 (14,8 x 21 см)', 7)],
      settings: [control('option', 'Экспорт', 4), control('option', 'Размер бумаги', 6),
        control('radio', 'Вертикальная', 8, { checked: vertical }), control('button', 'Экспорт', 9)],
    }[view];
    return { ...state, frameId: 'fresh', controls: controls.filter(item => !args.controlQuery
      || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
      text: view === 'settings' ? ['Настройки печати', 'Экспорт', 'Отмена', 'Экспорт', scope, 'Размер бумаги', paper].join('\n') : '' };
  };
  const result = await executeWorkflow(command, spec, perform);
  assert.equal(downloads, 1);
  assert.equal(result.mimeType, 'application/pdf');

  const { directory, host, run } = await materializeFetchFixture(t, { pdfForms: true, temporaryPdfForms: true });
  host.useFixture(({ operation, args }) => perform(operation, args));
  expectedPaper = defaultPaper;
  expectedVertical = false;
  const attachments = join(directory, 'attachments-by-extension');
  await mkdir(attachments);
  const originalPath = join(attachments, '0f23015e-5372-4746-a2a8-88d5a0946215.pdf');
  const launch = join(directory, 'launch', 'attachments-by-extension');
  await mkdir(launch, { recursive: true });
  const inlinePath = join(launch, '0f23015e-5372-4746-a2a8-88d5a0946216.pdf');
  const bytes = Buffer.from('%PDF-1.4\n%%EOF\n');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(originalPath, bytes, { mode: 0o600 });
  receipt = { ...receipt, filePath: originalPath, sizeBytes: bytes.length, sha256, expiresAt: Date.now() + 60_000 };
  const fetchPdf = { url: sheetUrl, download_raw_file: true, raw_export_mime_type: 'application/pdf' };
  const original = await run({ ...fetchPdf, include_base64: false });
  assert.equal(original.filePath, originalPath);
  await writeFile(inlinePath, bytes, { mode: 0o600 });
  receipt = { ...receipt, filePath: inlinePath };
  expectedTemporaryMime = 'application/pdf';
  const inline = await run(fetchPdf);
  assert.deepEqual(inline, { schemaVersion: 1, state: 'ready', representation: 'raw_file_base64',
    id: 'synthetic_sheet_1234', mimeType: 'application/pdf', sizeBytes: bytes.length, sha256,
    dataBase64: bytes.toString('base64') });
  assert.equal(downloads, 3, 'one native print download per request');
  await assert.rejects(readFile(inlinePath), { code: 'ENOENT' });
  assert.deepEqual(await readFile(originalPath), bytes);

  const old = await materializeFetchFixture(t, { pdfForms: true });
  const oldOperations = [];
  old.host.useFixture(({ operation, args }) => {
    oldOperations.push(operation);
    return perform(operation, args);
  });
  assert.equal((await old.run(fetchPdf)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(oldOperations, ['navigate', 'read-text']);
  assert.equal(downloads, 3);
});

test('Trash workflow uses the exact file viewer and leaves an already trashed file alone', async () => {
  const command = 'trash-drive-file';
  const { spec } = parseCommand([command, '--spec', JSON.stringify({ url: docUrl })]);
  assert.equal(spec.url, 'https://drive.google.com/file/d/synthetic_document_1234/view');
  const seen = [];
  const result = await executeWorkflow(command, spec, async (op, args) => {
    seen.push(op);
    if (op === 'navigate') assert.equal(args.url, spec.url);
    return { state: 'ready', sessionId: 'private', title: 'Fixture', documentReference: spec.url,
      text: 'Fixture\nФайл находится в корзине.', controls: [] };
  }, { selectedControlMatch: true });
  assert.deepEqual(seen, ['navigate', 'read-text']);
  assert.deepEqual(result, { kind: 'document', id: 'synthetic_document_1234', title: 'Fixture', url: docUrl,
    trashed: true, outcome: 'unchanged' });
});

test('folder trash confirms the exact folder in the native Trash even when opening it stops working', async t => {
  const title = 'Same display folder name', id = 'synthetic_folder_1234';
  const trash = 'https://drive.google.com/drive/trash', root = 'https://drive.google.com/drive/my-drive';
  const search = 'https://drive.google.com/drive/search?q=' + title.replaceAll(' ', '+');
  const command = 'trash-drive-file', read = 'read-drive-metadata';
  const input = { url: folderUrl };
  assert.deepEqual(parser(command, { ...input, folderUrl: 'root' }).folder, { kind: 'drive-folder', url: root, collection: true });
  assert.throws(() => parser(command, { ...input, folderUrl }), /EDITORS_TARGET_INVALID/u);
  const directory = await mkdtemp(join(tmpdir(), 'editor-trash-folder-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const legacyHostUrl = pathToFileURL(join(directory, 'legacy-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS'];
  const markers = list => list.map(name =>
    visualHostMarker(name)).join('\n');
  await writeFile(new URL(hostUrl), markers([...features, 'SELECTED_CONTROL_MATCH']) + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession({ operation, args }) { return perform(operation, args); }
  `);
  await writeFile(new URL(legacyHostUrl), markers([...features, 'DRIVE_TRASH_FILE']) +
    '\nexport function runVisualSession() { throw Error("old host should receive no operation"); }');
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };

  function fixture({ already = false, missing = false, wrongSource = false, wrongRestore = false,
    menuRestore = false, reopenWorks = false, loseClick = false, differentTrash = false } = {}) {
    let url = folderUrl, selected, menu = false, trashed = already, nonce = 0;
    const writes = [], selections = [], navigated = [];
    async function perform(op, args) {
      if (op === 'navigate') {
        assert.ok([folderUrl, search, root, trash].includes(args.url));
        navigated.push(args.url);
        url = args.url;
        selected = undefined;
        menu = false;
      }
      const frame = {
        kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'native-trash-owner',
        frameId: String(++nonce), controls: [], text: '', scanLimited: false, nextControlsOffset: null, nextOffset: null,
      };
      if (url === folderUrl) {
        assert.ok(op === 'navigate' || op === 'read-text');
        return { ...frame, title: title + ' - Google Drive',
          ...(!trashed || reopenWorks ? { documentReference: folderUrl } : {}) };
      }
      const inTrash = url === trash;
      const isAttested = args.expectedPageUrl === url && !(differentTrash && inTrash);
      const view = { ...frame, pageVerified: isAttested, pageUrl: url };
      if (op === 'navigate') return view;
      if (op === 'click') {
        assert.equal(args.frameId, String(nonce - 1));
        if (args.x === 95) {
          assert.ok(!inTrash && selected === 2 && !wrongSource);
          writes.push(id);
          trashed = true;
          if (loseClick) return { state: 'error', sessionId: frame.sessionId, reason: 'response_lost' };
        } else if (args.x === 96) {
          assert.ok(inTrash && selected === 2 && menuRestore);
          menu = true;
        } else {
          assert.ok(args.x === 1 || args.x === 2, 'Never click Restore or Delete forever');
          selected = args.x;
          selections.push([url, selected]);
        }
        return view;
      }
      assert.equal(op, 'read-text');
      assert.equal(args.expectedPageUrl, url);
      if (args.controlView === 'rows') {
        const ids = ['other_same_name_folder'];
        if (!missing && (inTrash ? trashed : !trashed)) ids.push(id);
        return { ...view, rowViewport: { rowCount: ids.length, top: 0, remaining: 0, height: 100 },
          controls: ids.map((_, index) => ({ role: 'row', label: title, rowIndex: index + 1,
            selected: selected === index + 1, x: index + 1, y: 1 })) };
      }
      if (!args.controlMatch) return view;
      const { role, labels, requiredSelection } = args.controlMatch;
      assert.deepEqual(requiredSelection, { role: 'row', attribute: 'data-id', value: id });
      if (selected !== 2) return view;
      const item = (label, x) => ({ ...view, controls: [{ role, label, x, y: 30 }] });
      if (!inTrash) {
        assert.ok(labels.includes('Move to trash'));
        return item(wrongSource ? 'Delete for everyone' : 'Move to trash', 95);
      }
      if (wrongRestore) return view;
      if (menuRestore && role === 'button' && labels.includes('More actions')) return item('More actions', 96);
      if (labels.includes('Restore') && (menuRestore ? menu && role === 'menuitem' : role === 'button')) {
        return item('Restore', 99);
      }
      return view;
    }
    return { writes, selections, navigated, perform };
  }
  const run = (f, request = input, name = command, runEnv = env) => {
    host.useFixture(f.perform);
    return packaged.runEditors([name, '--spec', JSON.stringify(request)], runEnv);
  };
  const expected = { schemaVersion: 1, state: 'ready', kind: 'drive-folder', url: folderUrl, id, title,
    trashed: true, verification: 'native_trash_restore_control' };

  const moved = fixture({ loseClick: true, menuRestore: true });
  assert.deepEqual(await run(moved, { ...input, folderUrl: 'root' }), { ...expected, outcome: 'verified' });
  assert.deepEqual(moved.writes, [id]);
  assert.deepEqual(moved.selections, [[root, 1], [root, 2], [trash, 1], [trash, 2]]);
  assert.deepEqual(moved.navigated, [folderUrl, root, trash]);
  assert.deepEqual(await run(moved, { ...input, view: 'trash' }, read), expected);
  assert.deepEqual(await run(moved), { ...expected, outcome: 'unchanged' });
  assert.deepEqual(moved.writes, [id]);

  const openAfterMove = fixture({ reopenWorks: true });
  assert.deepEqual(await run(openAfterMove), { ...expected, outcome: 'verified' });
  assert.deepEqual(await run(openAfterMove), { ...expected, outcome: 'unchanged' });
  assert.deepEqual(openAfterMove.writes, [id]);

  for (const options of [{ wrongRestore: true }, { differentTrash: true }]) {
    const f = fixture(options);
    const result = await run(f);
    assert.deepEqual([result.code, result.outcome, result.reference], ['EDITORS_ACTION_UNKNOWN', 'unknown', folderUrl]);
    assert.deepEqual(f.writes, [id]);
  }
  for (const options of [{ missing: true }, { wrongSource: true }]) {
    const f = fixture(options);
    const result = await run(f);
    assert.deepEqual([result.code, result.outcome], ['EDITORS_TARGET_UNVERIFIED', 'not_dispatched']);
    assert.deepEqual(f.writes, []);
  }
  const old = fixture();
  assert.equal((await run(old, input, command, { ...env, TRELIO_VISUAL_SESSION_MODULE_URL: legacyHostUrl })).code,
    'EDITORS_HOST_UPGRADE_REQUIRED');
  assert.deepEqual(old.navigated, []);
});

test('signed guides deliver the individual Trash confirmation and its click receipt', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-trash-guide-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const { guides } = await packaged.runEditors(['guides'], {});
  // Follow the same inventory as the agent. A protocol left only in the
  // maintainer smoke notes cannot guide an irreversible signed-browser click.
  const guide = guides.find(entry => basename(entry.path) === 'drive-deletion.md');
  assert.ok(guide, 'signed guides must include the individual Trash workflow');
  const route = await readFile(guide.path, 'utf8');
  const markers = ['прямому поручению пользователя', 'read-drive-metadata', 'permanentDeleteControl',
    'read-text', 'Выбран 1 объект', 'Очистить корзину', 'screenshot', 'Удалить навсегда?',
    'Это действие нельзя отменить.', '«Удалить» и «Отмена»', 'один раз нажми «Удалить»',
    'самого `click`', 'Файл удален навсегда.', 'unknown', 'не повторяй нажатие'];
  let next = 0;
  for (const marker of markers) {
    const index = route.indexOf(marker, next);
    assert.ok(index >= next, `missing or out-of-order marker: ${marker}`);
    next = index + marker.length;
  }
});

test('Trash preflight reads the individual action for an exact ID among duplicate names', async t => {
  const command = 'read-drive-metadata';
  const id = 'synthetic_document_1234';
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const trash = 'https://drive.google.com/drive/trash';
  const activeTrash = 'https://drive.google.com/drive/u/0/trash';
  const spec = parser(command, { url: docUrl, view: 'trash' });
  assert.equal(spec.url, viewer);
  assert.equal(parser(command, { url: folderUrl, view: 'trash' }).kind, 'drive-folder');
  const fixture = ({ menuOnly = false, foreign = false, noAction = false, liveFile = false, disabled = false,
    emptyTrashOnly = false, wrongId = false, resourceKey, removal, duplicateName = !removal } = {}) => {
    let stage = 'viewer', selected, menuOpen = false, nonce = 0;
    const calls = [];
    async function perform(op, args) {
      if (op === 'navigate') {
        assert.equal(args.url, stage === 'viewer' && !calls.length
          ? viewer + (resourceKey ? '?resourcekey=' + resourceKey : '') : trash);
        stage = args.url === trash ? 'trash' : 'viewer';
      }
      const state = { state: 'ready', sessionId: 'native-trash', frameId: String(++nonce), scanLimited: false,
        nextControlsOffset: null, controls: [], text: '' };
      if (stage === 'viewer') {
        calls.push(op);
        return { ...state, documentReference: viewer, title: 'Fixture', text: liveFile ? 'Fixture' : 'Файл находится в корзине.',
          controls: liveFile ? [{ role: 'menuitem', label: 'Файл' }] : [] };
      }
      const list = { ...state, pageUrl: foreign ? 'https://drive.google.com/drive/shared-drives' : activeTrash, pageVerified: true };
      if (op === 'navigate') return list;
      if (op === 'click') {
        assert.equal(args.frameId, String(nonce - 1));
        if (args.x === 900 && removal) {
          assert.equal(selected, 2);
          assert.equal(stage, 'trash');
          stage = 'confirmation';
          calls.push('open');
        } else if (args.x === 910 && removal) {
          assert.equal(stage, 'confirmation');
          assert.equal(calls.at(-1), 'bound');
          calls.push('delete');
          stage = 'after';
          if (removal === 'lost') return { state: 'error', reason: 'lease_expired' };
          return { ...list, text: removal === 'noToast' ? '' : 'Файл удален навсегда.' };
        } else if (args.x === 95) {
          assert.ok(menuOnly && selected === 2);
          menuOpen = true;
          calls.push('more');
        } else {
          assert.ok(args.x === 1 || args.x === 2, 'preflight must never press any deletion control');
          selected = args.x;
          calls.push(`select:${selected}`);
        }
        return list;
      }
      assert.equal(op, 'read-text');
      assert.equal(args.expectedPageUrl, activeTrash);
      if (args.controlView === 'rows') {
        const rows = stage === 'after' && removal !== 'unchanged' ? [1] : [1, 2];
        const other = stage === 'after' && removal === 'otherChanged' ? 'Another' : 'Other';
        return { ...list, rowViewport: { top: 0, remaining: 0, height: 300, rowCount: rows.length },
          controls: rows.map(rowIndex => ({ role: 'row', label: rowIndex === 2 || duplicateName ? 'Fixture' : other, rowIndex,
            x: rowIndex, y: 30, selected: selected === rowIndex })) };
      }
      if (stage === 'confirmation' && !args.controlMatch) {
        const name = removal === 'differentTitle' ? 'Fixture (2)' : 'Fixture';
        return { ...list, text: [...(removal === 'stale' ? ['Файл удален навсегда.'] : []),
          'Удалить навсегда?', `Объект "${name}" будет удален навсегда. Это действие нельзя отменить.`,
          'Отмена', 'Удалить'].join('\n'), controls: [
          { role: 'button', label: 'Отмена', x: 909, y: 50 }, { role: 'button', label: 'Удалить', x: 910, y: 50 },
        ] };
      }
      if (!args.controlMatch) return list;
      assert.deepEqual(args.controlMatch.requiredSelection, { role: 'row', attribute: 'data-id', value: id });
      if (selected !== 2 || noAction || wrongId) return list;
      const { role, labels } = args.controlMatch;
      assert.ok(!labels.some(label => /empty|очистить/iu.test(label)));
      const choice = (label, x) => ({ ...list, controls: [{ role, label, x, y: 50 }] });
      if (stage === 'confirmation') {
        assert.deepEqual([role, labels], ['button', ['Удалить']]);
        calls.push('bound');
        if (removal === 'selectionChanged') return list;
        const frame = choice('Удалить', removal === 'movedButton' ? 911 : 910);
        if (removal === 'duplicateButton') frame.controls.push({ ...frame.controls[0], x: 911 });
        if (removal === 'differentSession') frame.sessionId = 'other-session';
        return frame;
      }
      if (emptyTrashOnly) return choice('Empty trash', 900);
      if (menuOnly && role === 'button' && labels.includes('More actions')) return choice('More actions', 95);
      // Real controlMatch omits disabled controls from the projected frame.
      if (!disabled && (menuOnly ? menuOpen && role === 'menuitem' : role === 'button')
        && labels.includes('Delete forever')) return choice('Delete forever', 900);
      return list;
    }
    return { calls, perform };
  };
  const run = ({ capability = true, ...scenario } = {}) => {
    const f = fixture(scenario);
    return { ...f, result: executeWorkflow(command, spec, f.perform, { selectedControlMatch: capability }) };
  };
  for (const menuOnly of [false, true]) {
    const f = run({ menuOnly });
    assert.deepEqual(await f.result, { kind: 'document', url: docUrl, id, title: 'Fixture',
      trashed: true, permanentDeleteControl: 'visible' });
    assert.deepEqual(f.calls, ['navigate', 'read-text', 'select:1', 'select:2', ...(menuOnly ? ['more'] : [])]);
  }
  for (const scenario of [{ foreign: true }, { noAction: true }, { liveFile: true }]) {
    await assert.rejects(run(scenario).result, /EDITORS_TARGET_UNVERIFIED/u);
  }
  const old = run({ capability: false });
  await assert.rejects(old.result, /EDITORS_HOST_UPGRADE_REQUIRED/u);
  assert.deepEqual(old.calls, []);

  const preparation = 'prepare-delete-file';
  const directory = await mkdtemp(join(tmpdir(), 'editor-drive-delete-preflight-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const policy = JSON.parse(await readFile(join(directory, 'trelio-assistant-execution.json'), 'utf8'));
  for (const list of [policy.taskCommands, policy.readOnlyCommands]) {
    assert.ok(list.some(entry => entry.length === 1 && entry[0] === preparation));
    assert.ok(!list.some(entry => entry[0] === 'delete-file'));
  }
  const protectedInput = JSON.parse(await readFile(join(directory, 'trelio-skill-input.json'), 'utf8'));
  assert.ok(protectedInput.commands.some(rule => rule.prefix[0] === preparation && rule.kind === 'json'));
  const commonFeatures = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS'];
  const declarations = features => features.map(name =>
    visualHostMarker(name)).join('\n');
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const oldUrl = pathToFileURL(join(directory, 'old.mjs')).href;
  const stdinUrl = pathToFileURL(join(directory, 'stdin.mjs')).href;
  await writeFile(new URL(hostUrl), declarations([...commonFeatures, 'SELECTED_CONTROL_MATCH']) + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession({ operation, args }) { return perform(operation, args); }
  `);
  await writeFile(new URL(oldUrl), declarations(commonFeatures) +
    '\nexport function runVisualSession() { throw new Error("old host should receive no operation"); }');
  await writeFile(new URL(stdinUrl), `
    export async function readSkillInput(stdin) { let text = ''; for await (const chunk of stdin) text += chunk; return JSON.parse(text); }
  `);
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    TRELIO_BROWSER_SESSION_MODULE_URL: stdinUrl };
  const prepare = (spec, extra = {}) => packaged.runEditors([preparation, '--input-stdin'], { ...env, ...extra },
    Readable.from([JSON.stringify(spec)]));
  assert.equal((await packaged.runEditors([preparation, '--spec', JSON.stringify({ url: docUrl })], env)).code,
    'EDITORS_COMMAND_INVALID');
  assert.equal((await packaged.runEditors(['delete-file', '--input-stdin'], env)).code, 'EDITORS_COMMAND_INVALID');
  assert.equal((await prepare({ url: docUrl }, { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal((await prepare({ url: docUrl }, { TRELIO_VISUAL_SESSION_MODULE_URL: oldUrl })).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  for (const [input, code] of [
    [{ url: docUrl, confirmed: true }, 'EDITORS_SPEC_INVALID'], [{ url: 123 }, 'EDITORS_SPEC_INVALID'],
    [{ url: id }, 'EDITORS_TARGET_INVALID'], [{ url: 'https://example.test/' }, 'EDITORS_TARGET_INVALID'],
    [{ url: `https://drive.google.com/open?id=${id}&id=synthetic_other_1234` }, 'EDITORS_TARGET_INVALID'],
    [{ url: 'https://drive.google.com/drive/folders/synthetic_folder_1234' }, 'EDITORS_TARGET_INVALID'],
  ]) {
    host.useFixture(() => assert.fail('invalid input reached Chromium'));
    assert.equal((await prepare(input)).code, code);
  }
  const prepared = { schemaVersion: 1, state: 'ready', kind: 'document', url: docUrl, id, title: 'Fixture',
    trashed: true, permanentDeleteControl: 'enabled', outcome: 'preflight_verified', confirmationRequired: true };
  for (const menuOnly of [false, true]) {
    const f = fixture({ menuOnly });
    host.useFixture(f.perform);
    assert.deepEqual(await prepare({ url: docUrl }), prepared);
    assert.deepEqual(f.calls, ['navigate', 'read-text', 'select:1', 'select:2', ...(menuOnly ? ['more'] : [])]);
  }
  const resourceKey = 'synthetic_private_link_key';
  const direct = fixture({ resourceKey });
  host.useFixture(direct.perform);
  assert.deepEqual(await prepare({ url: `https://drive.google.com/open?id=${id}&resourcekey=${resourceKey}` }),
    { ...prepared, kind: 'drive-file', url: viewer });
  for (const scenario of [{ foreign: true }, { wrongId: true }, { emptyTrashOnly: true },
    { disabled: true }, { menuOnly: true, disabled: true }, { liveFile: true }]) {
    const f = fixture(scenario);
    host.useFixture(f.perform);
    const receipt = await prepare({ url: docUrl });
    assert.equal(receipt.code, scenario.menuOnly ? 'EDITORS_UI_UNSUPPORTED' : 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(receipt.outcome, 'not_dispatched');
  }

  const remove = (value, extra = {}) => packaged.runEditors(['edit', 'delete-file', '--input-stdin'], { ...env, ...extra },
    Readable.from([JSON.stringify(value)]));
  const request = { url: docUrl, title: 'Fixture' };
  host.useFixture(() => assert.fail('invalid deletion reached Chromium'));
  assert.equal((await remove(request, { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal((await remove(request, { TRELIO_VISUAL_SESSION_MODULE_URL: oldUrl })).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  for (const value of [{ url: docUrl }, { ...request, title: ' ' }, { ...request, confirmed: true }]) {
    assert.equal((await remove(value)).code, 'EDITORS_SPEC_INVALID');
  }
  for (const url of [id, folderUrl]) assert.equal((await remove({ ...request, url })).code, 'EDITORS_TARGET_INVALID');
  for (const menuOnly of [false, true]) {
    const f = fixture({ menuOnly, removal: 'verified' });
    host.useFixture(f.perform);
    assert.deepEqual(await remove(request), { schemaVersion: 1, state: 'ready', kind: 'document', url: docUrl,
      id, title: 'Fixture', outcome: 'verified', permanentlyDeleted: true });
    assert.deepEqual(f.calls, ['navigate', 'read-text', 'select:2', ...(menuOnly ? ['more'] : []), 'open', 'bound', 'delete']);
  }
  for (const scenario of [{ duplicateName: true }, { wrongId: true }, { liveFile: true }, { emptyTrashOnly: true },
    { removal: 'differentTitle' }, { removal: 'duplicateButton' }, { removal: 'selectionChanged' },
    { removal: 'movedButton' }, { removal: 'differentSession' }, { removal: 'stale' }]) {
    const f = fixture({ removal: 'verified', ...scenario });
    host.useFixture(f.perform);
    const result = await remove(request);
    assert.equal(result.outcome, 'not_dispatched', JSON.stringify(scenario));
    assert.ok(!f.calls.includes('delete'));
  }
  for (const removal of ['lost', 'noToast', 'unchanged', 'otherChanged']) {
    const f = fixture({ removal });
    host.useFixture(f.perform);
    const result = await remove(request);
    assert.deepEqual([result.code, result.outcome, result.reference], ['EDITORS_ACTION_UNKNOWN', 'unknown', docUrl]);
    assert.equal(f.calls.filter(call => call === 'delete').length, 1);
  }
});

test('Drive profile reads the current account link in the exact private page without input', async () => {
  const command = 'read-drive-profile';
  const { spec } = parseCommand([command]);
  assert.throws(() => parseCommand([command, '--url', docUrl]), /EDITORS_COMMAND_INVALID/u);
  assert.equal((await runEditors([command], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  for (const [prefix, suffix] of [['Google Account', 'open account menu'], ['Аккаунт Google', 'открыть меню']]) {
    const calls = [];
    const result = await executeWorkflow(command, spec, async (op, args) => {
      calls.push(op);
      const state = { state: 'ready', sessionId: 'private' };
      if (op === 'navigate') {
        assert.equal(args.url, 'https://drive.google.com/drive/my-drive');
        return state;
      }
      assert.equal(op, 'read-text');
      assert.equal(args.expectedPageUrl, spec.url);
      return { ...state, pageVerified: true, scanLimited: false, nextControlsOffset: null,
        controls: args.controlQuery === prefix ? [{ role: 'link', label: `${prefix}: Fixture Person (fixture@example.test), ${suffix}` }] : [] };
    });
    assert.deepEqual(result, { displayName: 'Fixture Person', emailAddress: 'fixture@example.test' });
    assert.equal(calls.filter(op => op === 'navigate').length, 1);
  }
});

test('account setup opens sign-in only for a new profile or a confirmed Google chooser', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-drive-setup-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'EXACT_PAGE_CONTROLS'];
  await writeFile(new URL(hostUrl), markers.map(name => visualHostMarker(name)).join('\n') + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession(input) { return perform(input); }
  `);
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };
  const drive = 'https://drive.google.com/drive/my-drive';
  const slot = 'https://drive.google.com/drive/u/0/my-drive';
  const sessionId = 'original-owner';
  const browser = { kind: 'trelio.visual-browser/v1', state: 'ready', reason: 'none', sessionId };
  const saved = { kind: browser.kind, state: 'saved_unverified', reason: 'none', hasStoredSession: true };
  const manual = { ...browser, state: 'manual_input_required', manualWindowPresentation: 'focused' };
  const stale = { ...browser, state: 'error', reason: 'stale_frame' };
  const chooser = { ...browser, kind: 'trelio.browser-text/v1', title: 'Вход – Аккаунты Google' };
  const login = parseCommand(['setup']).args;
  const calls = [];
  function setup(status, read) {
    calls.length = 0;
    host.useFixture(({ operation, args }) => {
      calls.push(operation);
      if (operation === 'status') return status;
      if (operation === 'show-login') { assert.deepEqual(args, {}); return manual; }
      if (operation === 'setup') { assert.deepEqual(args, login); return manual; }
      if (operation === 'navigate') { assert.equal(args.url, drive); return browser; }
      assert.equal(operation, 'read-text');
      return read(args);
    });
    return packaged.runEditors(['setup'], env);
  }
  for (const [status, page, expected] of [[saved, drive, ['status', 'navigate', 'read-text', 'read-text']],
    [browser, drive, ['status', 'read-text', 'read-text']],
    [{ ...saved, sessionId }, drive, ['status', 'read-text', 'read-text']],
    [browser, slot, ['status', 'read-text', 'read-text', 'read-text', 'read-text', 'read-text']]]) {
    assert.deepEqual(await setup(status, args => {
      if (!args.expectedPageUrl) return { ...browser, pageUrl: slot };
      if (args.expectedPageUrl !== page) return stale;
      return { ...browser, kind: 'trelio.browser-text/v1', pageVerified: true, nextControlsOffset: null,
        controls: args.controlQuery === 'Google Account'
          ? [{ role: 'link', label: 'Google Account: Private Person (private@example.test)' }] : [] };
    }), browser);
    assert.deepEqual(calls, expected);
  }

  // After normal manual completion, status can retain its owner while the
  // visible process is already stopped. That saved profile reopens headless.
  assert.deepEqual(await setup({ ...saved, sessionId }, args => {
    if (!calls.includes('navigate')) return { ...browser, state: 'error', reason: 'session_closed' };
    return { ...browser, pageVerified: true, nextControlsOffset: null,
      controls: args.controlQuery ? [{ role: 'link', label: 'Google Account: A (a@example.test)' }] : [] };
  }), browser);
  assert.deepEqual(calls, ['status', 'read-text', 'navigate', 'read-text', 'read-text']);
  assert.deepEqual(await setup({ state: 'not_configured', reason: 'none' }), manual);
  assert.deepEqual(calls, ['status', 'setup']);
  assert.deepEqual(await setup(manual), manual);
  assert.deepEqual(calls, ['status', 'show-login']);
  const dialog = { ...browser, state: 'manual_input_required', reason: 'site_dialog_document_unverified' };
  for (const status of [dialog, { state: 'preparing', reason: 'none' }, { state: 'error', reason: 'storage_unavailable' }]) {
    assert.deepEqual(await setup(status), status);
    assert.deepEqual(calls, ['status']);
  }
  for (const status of [saved, browser]) {
    assert.deepEqual(await setup(status, args => args.expectedPageUrl ? stale : chooser), manual);
    assert.equal(calls.filter(op => op === 'setup').length, 1);
    assert.equal(calls.at(-1), 'setup');
  }
  for (const [read, code] of [
    [args => args.expectedPageUrl ? stale : { ...chooser, documentReference: docUrl }, 'EDITORS_BROWSER_UNAVAILABLE'],
    [args => args.expectedPageUrl ? stale : { ...chooser, title: 'My Drive' }, 'EDITORS_BROWSER_UNAVAILABLE'],
    [args => args.expectedPageUrl ? stale : { ...chooser, sessionId: 'other-owner' }, 'EDITORS_SESSION_CHANGED'],
    [() => ({ ...browser, state: 'error', reason: 'document_blocked' }), 'EDITORS_DOCUMENT_BLOCKED'],
    [() => dialog, 'EDITORS_MANUAL_INPUT_REQUIRED'],
  ]) {
    assert.equal((await setup(browser, read)).code, code);
    assert.ok(calls.every(op => ['status', 'read-text'].includes(op)));
  }
});

test('Drive distinguishes a signed-out redirect from stale list data without trusting the diagnostic page', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editor-drive-login-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE'];
  await writeFile(new URL(hostUrl), features.map(name => visualHostMarker(name)).join('\n') + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession(input) { return perform(input); }
  `);
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl };
  const chooser = { state: 'ready', sessionId: 'private', kind: 'trelio.browser-text/v1',
    title: 'Google Диск: вход в систему', text: 'Выберите аккаунт\nprivate@example.test\nВы вышли из аккаунта' };
  const stale = { state: 'error', sessionId: 'private', reason: 'stale_frame' };
  const profile = ['read-drive-profile'];
  for (const [argv, diagnostic, code] of [
    [profile, chooser, 'EDITORS_MANUAL_INPUT_REQUIRED'],
    [['search-drive', '--spec', '{"query":"QA"}'], { ...chooser, title: 'Google Drive: Sign-in' }, 'EDITORS_MANUAL_INPUT_REQUIRED'],
    [['recent-drive-files', '--spec', '{}'], { ...chooser, title: 'Sign in - Google Accounts' }, 'EDITORS_MANUAL_INPUT_REQUIRED'],
    [profile, { ...chooser, title: 'My Drive - Google Drive' }, 'EDITORS_BROWSER_UNAVAILABLE'],
    [profile, { ...chooser, documentReference: docUrl }, 'EDITORS_BROWSER_UNAVAILABLE'],
    [profile, { ...chooser, sessionId: 'other' }, 'EDITORS_SESSION_CHANGED'],
    [profile, { ...stale, reason: 'document_blocked' }, 'EDITORS_DOCUMENT_BLOCKED'],
  ]) {
    const calls = [];
    const { spec } = parseCommand(argv);
    host.useFixture(({ operation, args }) => {
      calls.push([operation, args]);
      if (operation === 'navigate') return { state: 'ready', sessionId: 'private' };
      return args.expectedPageUrl ? stale : diagnostic;
    });
    const result = await packaged.runEditors(argv, env);
    assert.equal(result.code, code);
    assert.equal(result.outcome, 'not_dispatched');
    assert.doesNotMatch(JSON.stringify(result), /private|example\.test|https:|Выберите/u);
    if (code === 'EDITORS_MANUAL_INPUT_REQUIRED' || code === 'EDITORS_BROWSER_UNAVAILABLE') {
      assert.deepEqual(result.browser, { operation: 'read-text', reason: 'stale_frame' });
    }
    const exact = ['read-text', { includeControls: true, expectedPageUrl: spec.url }];
    assert.deepEqual(calls, [['navigate', { url: spec.url }], exact, exact, ['read-text', { includeControls: false }]]);
  }

  // Shared drives already read the committed address for account-slot URLs.
  // Reuse that observation instead of trying to read a list on the sign-in page.
  const operations = [];
  host.useFixture(({ operation }) => {
    operations.push(operation);
    return operation === 'navigate' ? { state: 'ready', sessionId: 'private' } : chooser;
  });
  const shared = await packaged.runEditors(['list-shared-drives'], env);
  assert.equal(shared.code, 'EDITORS_MANUAL_INPUT_REQUIRED');
  assert.deepEqual(operations, ['navigate', 'read-text']);
});

test('validate the exact editor URL and command before touching the host', async () => {
  assert.deepEqual(await runEditors(['__trelio_accounts_import'], {}), { schemaVersion: 1, accounts: [] });
  assert.equal((await runEditors(['replace-document-text', '--spec', '{}'], {})).code, 'EDITORS_SPEC_INVALID');
  assert.equal((await runEditors(['navigate', '--url', docUrl], {})).code, 'EDITORS_HOST_REQUIRED');
  assert.equal(parseCommand(['navigate', '--url', sheetUrl]).args.url, sheetUrl);
  assert.equal(parseCommand(['navigate', '--url', docUrl + '?usp=sharing']).args.url, docUrl);
  assert.equal(parseCommand(['navigate', '--url', docUrl + '?usp=drive_link&tab=t.0']).args.url, docUrl + '?tab=t.0');
  assert.equal(parseWorkflow('inspect-file', JSON.stringify({
    url: docUrl + '/?ouid=123&authuser=1&usp=custom&tab=t.0&tab=t.0#heading=h.fixture', title: 'Fixture',
  })).url, docUrl + '?tab=t.0');
  assert.equal(parseCommand(['navigate', '--url', docUrl + '?resourcekey=0-synthetic&authuser=1#heading=h.fixture']).args.url,
    docUrl + '?resourcekey=0-synthetic#heading=h.fixture');
  assert.equal(parseCommand(['navigate', '--url', docUrl.replace('/document/d/', '/document/u/1/d/').replace('/edit', '/preview')]).args.url, docUrl);
  assert.equal(parseCommand(['navigate', '--url', sheetUrl.replace('#gid', '?gid') + '&usp=sharing']).args.url, sheetUrl);
  const reference = 'https://external.example.test/reference';
  assert.equal(parseCommand(['navigate', '--url', reference]).args.url, reference);
  for (const url of [reference, sheetUrl.replace('#gid', '?gid') + '#gid=3',
    docUrl.replace('/edit', '/export?format=txt'), docUrl.replace('.com/', '.com.evil.test/'),
    docUrl + '?tab=t.0&tab=t.1', docUrl + '?tab=other']) {
    assert.throws(() => parseWorkflow('inspect-file', JSON.stringify({ url, title: 'Fixture' })), /EDITORS_TARGET_INVALID/u);
  }
  assert.throws(() => parseWorkflow('copy-document', JSON.stringify({ url: docUrl, title: 'Fixture', newTitle: 'Copy', destination: 'shared_drive' })), /EDITORS_SPEC_INVALID/u);
  const revisionCopy = { url: docUrl + '?tab=t.0', revisionRef: '2.' + 'x'.repeat(43), newTitle: 'Historical copy' };
  assert.equal(parseWorkflow('copy-file-revision', JSON.stringify(revisionCopy)).url, docUrl);
  assert.throws(() => parseWorkflow('copy-file-revision', JSON.stringify({ ...revisionCopy, newTitle: '' })), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parseCommand(['copy-file-revision', '--spec', JSON.stringify(revisionCopy)]), /EDITORS_COMMAND_INVALID/u);
  assert.equal(parseCommand(['copy-file-revision', '--input-stdin']).inputStdin, true);
  assert.throws(() => parseCommand(['upload-file', '--frameId', 'frame', '--x', '1', '--y', '2', '--file', 'relative.csv']), /EDITORS_COMMAND_INVALID/u);
  assert.throws(() => parseWorkflow('find-sheet-rows', JSON.stringify({
    url: sheetUrl, title: 'Fixture', sheet: 'Test', range: 'C2:D5', column: 2, value: 'value',
  })), /EDITORS_SPEC_INVALID/u);
});

async function docsFixture(t, { errorAfterClick = false, persistWrite = true, initial = 'first marker', title = 'Fixture', fieldMismatch = false,
  unexpectedEdit = '', createPage = false, copyWithSharing = false, openedReference = null, targetReference = docUrl,
  blockedExport = false, staleFirstReadback = false, withoutDownload = false, withoutTextFormat = false, withoutSaveBadge = false,
  copyFolder = 'My Drive', searchScope, neighbor, resetScopeBeforeStep, unrelatedEditAt = 1, internalText = false,
  namedSearchScope = false, exportDocx, nativeReplaceAll = false, tabbedTextExport = false, nativeCaseVariants,
  resetCaseBeforeStep, nativeRegexPieces, initialRegex = true, resetRegexBeforeStep } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'editors-doc-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let document = initial;
  let serial = 0;
  let page = 'editor';
  let field;
  let selectAll = false;
  let fields = {};
  let toggles = { 'Match using regular expressions': initialRegex, 'Ignore diacritics (ä = a)': true, 'Match case': false };
  let clickHandlers = [];
  let writes = 0;
  let navigations = 0;
  let exports = 0;
  let copies = 0;
  const views = [];
  let lastFrame;
  let exportScope = 'Current Tab';
  const result = { state: 'ready', kind: 'trelio.browser-text/v1', documentReference: openedReference, sessionId: 'fixture-session' };
  function frame(args) {
    const controls = [];
    function control(role, label, handler, checked) {
      controls.push({ role, label, x: clickHandlers.length, y: 1, ...(checked === undefined ? {} : { checked }) });
      clickHandlers.push(handler);
    }
    clickHandlers = [];
    if (page === 'editor') {
      control('menuitem', 'Edit', () => { page = 'edit-menu'; });
      control('menuitem', 'File', () => { page = 'file-menu'; });
      control('textbox', 'Rename', () => { field = 'Rename'; fields.Rename = title; });
      if (!withoutSaveBadge) control('button', 'Document status: Saved to Drive');
    }
    if (page === 'edit-menu') control('menuitem', 'Find and replace Ctrl+H', () => { page = 'dialog'; });
    if (page === 'file-menu') {
      if (!withoutDownload) control('menuitem', 'Download ►', () => { page = 'download'; });
      control('menuitem', 'Make a copy', () => { page = 'copy'; });
    }
    if (page === 'download') {
      if (!withoutTextFormat) control('menuitem', 'Plain Text (.txt)');
      if (exportDocx) control('menuitem', 'Microsoft Word (.docx)');
    }
    if (page === 'copy') {
      control('textbox', 'Name', () => { field = 'Name'; });
      control('button', `Folder picker. Currently selected folder is "${copyFolder}".`);
      control('checkbox', 'Share it with the same people', undefined, copyWithSharing);
      control('checkbox', 'Copy comments and suggestions', undefined, false);
      control('button', 'Make a copy', () => {
        copies += 1;
        page = 'editor';
        title = fields.Name;
        result.documentReference = docUrl.replace('document_1234', 'document_9876');
      });
    }
    let text = '';
    if (page === 'scope-menu') {
      control('option', 'Current Tab', () => { searchScope = 'Current Tab'; page = 'dialog'; });
      control('option', 'All Tabs', () => { searchScope = 'All Tabs'; page = 'dialog'; });
    }
    if (page === 'export-dialog' || page === 'export-scope-menu') text = 'Tab\n' + exportScope + '\nCancel';
    if (page === 'export-dialog') {
      control('combobox', exportScope, () => { page = 'export-scope-menu'; });
      control('button', 'Export');
    }
    if (page === 'export-scope-menu') {
      control('option', 'Current Tab', () => { exportScope = 'Current Tab'; page = 'export-dialog'; });
      control('option', 'All Tabs', () => { exportScope = 'All Tabs'; page = 'export-dialog'; });
    }
    if (page === 'dialog') {
      if (args.checks && writes + 1 === resetCaseBeforeStep) toggles['Match case'] = true;
      if (args.checks && writes + 1 === resetRegexBeforeStep) toggles['Match using regular expressions'] = false;
      for (const label of ['Find', 'Replace with']) control('textbox', label, () => { field = label; });
      for (const label of Object.keys(toggles)) control('checkbox', label, () => { toggles[label] = !toggles[label]; }, toggles[label]);
      if (searchScope) {
        if (args.checks && writes + 1 === resetScopeBeforeStep) searchScope = 'All Tabs';
        control('combobox', namedSearchScope ? 'Search' : searchScope, () => { page = 'scope-menu'; });
      }
      if (fields.Find) {
        const terms = !toggles['Match case'] && nativeCaseVariants?.get(fields.Find) || [fields.Find];
        const nativePattern = toggles['Match using regular expressions'] && nativeRegexPieces?.get(fields.Find);
        const pieces = value => {
          if (nativePattern) return nativePattern(value);
          // Use fixture-provided native spellings independently of the
          // implementation's Unicode regex and preserve source offsets.
          const output = [];
          let cursor = 0;
          while (true) {
            let next = -1, length = 0;
            for (const term of terms) {
              const found = value.indexOf(term, cursor);
              if (found >= 0 && (next < 0 || found < next)) { next = found; length = term.length; }
            }
            if (next < 0) return [...output, value.slice(cursor)];
            output.push(value.slice(cursor, next));
            cursor = next + length;
          }
        };
        const content = searchScope === 'All Tabs' && neighbor !== undefined ? document + '\n' + neighbor : document;
        const count = pieces(content).length - 1;
        text = (count === 0 ? '0' : '1') + ' of ' + count;
        if (count) {
          control('button', 'Replace', () => {
            writes += 1;
            if (persistWrite) {
              document = document.replace(fields.Find, () => fields['Replace with']) + (writes === unrelatedEditAt ? unexpectedEdit : '');
            }
            if (errorAfterClick === true || errorAfterClick === writes) return { state: 'error', reason: 'browser_process_lost' };
          });
          control('button', 'Replace all', () => {
            assert.ok(nativeReplaceAll, 'legacy edits use the single Replace button');
            writes += 1;
            if (persistWrite) {
              const replace = value => pieces(value).join(fields['Replace with']);
              document = replace(document) + (writes === unrelatedEditAt ? unexpectedEdit : '');
              if (searchScope === 'All Tabs' && neighbor !== undefined) neighbor = replace(neighbor);
            }
            if (errorAfterClick === true || errorAfterClick === writes) return { state: 'error', reason: 'browser_process_lost' };
          });
        }
      }
      if (namedSearchScope) text = ['Find and replace', 'Find', ...(text ? [text] : []), 'Replace with', 'Search', searchScope].join('\n');
      control('button', 'Done', () => { page = 'editor'; });
    }
    lastFrame = 'frame-' + ++serial;
    const nextControlsOffset = namedSearchScope && page === 'dialog' && !args.controlQuery ? 40 : null;
    return { ...result, title: title + ' - Google Docs', frameId: lastFrame, width: 1200, height: 800, text, nextOffset: null, scanLimited: false, nextControlsOffset,
      controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
      ...(args.checks ? { fieldChecks: args.checks.map(({ id, label, values }) => ({
        id, state: !fieldMismatch && values.includes(fields[label]) ? 'matches' : 'different',
      })) } : {}) };
  }
  const perform = async (op, args) => {
    if (op === 'navigate') {
      assert.equal(args.url, createPage && navigations === 0 ? 'https://docs.google.com/document/create' : targetReference);
      if (createPage && navigations === 0) title = 'Untitled document';
      page = 'editor';
      fields = {};
      toggles = { 'Match using regular expressions': initialRegex, 'Ignore diacritics (ä = a)': true, 'Match case': false };
      result.documentReference = targetReference;
      navigations += 1;
      return result;
    }
    if (op === 'read-text') return result.documentReference ? frame(args) : { state: 'error', reason: 'session_closed' };
    if (op === 'screenshot') {
      assert.equal(page, 'editor');
      views.push('screenshot');
      return { ...result, kind: 'trelio.visual-browser/v1', image: { mediaType: 'image/png', data: 'fixture' } };
    }
    assert.equal(args.frameId, lastFrame);
    lastFrame = undefined;
    if (op === 'click') return clickHandlers[args.x]() || result;
    if (op === 'scroll') {
      assert.equal(page, 'editor');
      views.push(args.deltaY);
      return result;
    }
    if (op === 'download-attachment') {
      const confirmingExport = page === 'export-dialog';
      assert.ok(page === 'download' || confirmingExport);
      assert.ok(args.x === 0 || args.x === 1 && (exportDocx || confirmingExport));
      const docx = !confirmingExport && Boolean(exportDocx && (withoutTextFormat || args.x === 1));
      const mimeType = docx ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'text/plain';
      const readInternally = typeof internalText === 'function' ? internalText() : internalText;
      assert.equal(args.temporaryMimeType, readInternally ? mimeType : undefined);
      if (blockedExport) return { state: 'error', reason: 'document_blocked' };
      if (tabbedTextExport && !docx && !confirmingExport) {
        exportScope = 'Current Tab';
        page = 'export-dialog';
        return { ...result, state: 'error', reason: 'attachment_link_required' };
      }
      page = 'editor';
      exports += 1;
      const body = staleFirstReadback && exports === 2 && writes ? initial : document;
      const bytes = docx ? exportDocx(document, writes)
        : Buffer.from(confirmingExport && exportScope === 'All Tabs' && neighbor !== undefined ? body + '\n' + neighbor : body);
      const filePath = join(directory, docx ? 'fixture.docx' : 'fixture.txt');
      await writeFile(filePath, bytes, { mode: 0o600 });
      return { ...result, kind: 'trelio.browser-file/v1', mimeType, filePath,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    if (op === 'key') {
      if (args.key === 'Escape') {
        assert.ok(['download', 'file-menu'].includes(page));
        page = page === 'download' ? 'file-menu' : 'editor';
        return result;
      }
      if (args.key === 'Backspace') {
        assert.ok(selectAll && field);
        fields[field] = '';
        selectAll = false;
        return result;
      }
      if (args.key === 'Enter') {
        assert.equal(field, 'Rename');
        title = fields.Rename;
        return result;
      }
      assert.ok(['Meta+A', 'Control+A'].includes(args.key));
      selectAll = true;
      return result;
    }
    if (op === 'type-text') {
      assert.ok(selectAll && field);
      fields[field] = args.text;
      selectAll = false;
      return result;
    }
    assert.fail(op);
  };
  return { perform, state: () => ({ document, writes, navigations, exports }), views, currentTitle: () => title,
    copyCount: () => copies, neighbor: () => neighbor };
}

test('one literal replacement verifies the whole document via two exports without navigating during autosave', async (t) => {
  const fake = await docsFixture(t, { withoutSaveBadge: true });
  const { title, ...target } = docSpec;
  const output = await executeWorkflow('replace-document-text', parseWorkflow('replace-document-text', JSON.stringify(target)), fake.perform);
  assert.deepEqual(fake.state(), { document: 'second marker', writes: 1, navigations: 1, exports: 2 });
  assert.equal(output.outcome, 'verified');
  assert.equal(output.originalCount, 0);
  assert.equal(output.replacementCount, 1);
});

test('a literal replacement can delete text, preserve whitespace, or contain existing text', async t => {
  for (const [initial, search, replacement, expected, writes] of [
    ['first marker second marker', 'first marker', 'second marker', 'second marker second marker', 1],
    ['first marker', 'first marker', 'first marker twice', 'first marker twice', 1],
    [' keep extra text', ' extra', '', ' keep text', 1],
    ['a word b', ' word ', ' new ', 'a new b', 1],
    ['a'.repeat(310), 'a'.repeat(310), 'b', 'b', 1],
    ['first marker', 'first marker', 'first marker', 'first marker', 0],
  ]) {
    const fake = await docsFixture(t, { initial });
    const spec = parseWorkflow('replace-document-text', JSON.stringify({ ...docSpec, search, replacement }));
    const output = await executeWorkflow('replace-document-text', spec, fake.perform);
    assert.equal(output.replacementCount, writes);
    assert.equal(fake.state().document, expected);
    assert.equal(fake.state().writes, writes);
  }
});

test('ordered document edits select the current tab and reuse each complete read-back', async t => {
  const command = 'replace-document-text-batch';
  const tabId = 't.fixture', targetReference = docUrl + '?tab=' + tabId;
  const replacements = [
    { search: 'Alpha', replacement: 'Alpha and Beta' },
    { search: ' and Beta', replacement: '' },
    { search: 'Gamma', replacement: 'Delta' },
    { search: 'Delta', replacement: 'Delta' },
  ];
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify({ url: targetReference, replacements })]),
    /EDITORS_COMMAND_INVALID/u);
  assert.equal(parseCommand([command, '--input-stdin']).inputStdin, true);
  assert.equal((await runEditors([command, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  for (const invalid of [[], [null], [{ search: 'Alpha', replacement: 'x', title: 'other' }], [{ search: '', replacement: 'x' }]]) {
    assert.throws(() => parseWorkflow(command, JSON.stringify({ url: targetReference, replacements: invalid })), /EDITORS_SPEC_INVALID/u);
  }
  const spec = parseWorkflow(command, JSON.stringify({ url: new URL(docUrl).pathname.split('/')[3], tabId, replacements }));
  assert.equal(spec.url, targetReference);
  const fake = await docsFixture(t, { initial: 'Alpha | Gamma', targetReference, openedReference: targetReference,
    searchScope: 'All Tabs', neighbor: 'Alpha | Gamma', errorAfterClick: 2, internalText: true, namedSearchScope: true });
  assert.deepEqual(await executeWorkflow(command, spec, fake.perform, { temporaryDownloads: true }), {
    outcome: 'verified', tabId, url: targetReference, verification: 'fresh_text_export',
    batch: { requested: 4, verified: 4, replacementsApplied: 3 },
  });
  assert.deepEqual(fake.state(), { document: 'Alpha | Delta', writes: 3, navigations: 0, exports: 4 });
});

test('connector Replace all verifies exact scope, total occurrences and ordered native effects', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const fixture = options => docsFixture(t, { initial: 'Alpha | Alpha | alpha', neighbor: 'Alpha',
    targetReference: url, openedReference: url, nativeReplaceAll: true, tabbedTextExport: true, ...options });
  const request = (search, replaceText, tab) => ({ replaceAllText: { containsText: { text: search, matchCase: true }, replaceText,
    ...(tab && { tabsCriteria: { tabIds: [tab] } }) } });
  const parse = options => parseWorkflow(command, JSON.stringify({ document_url: url, ...options }));
  const run = (fake, requests) => executeWorkflow(command, parse({ requests }), fake.perform);
  const current = await fixture({ searchScope: 'All Tabs', errorAfterClick: 1 });
  const steps = [request('Alpha', '$&', tabId), request('$&', 'Beta', tabId), request('not found', '', tabId)];
  assert.deepEqual(await run(current, steps), { outcome: 'verified', tabId, url, verification: 'fresh_text_export',
    batch: { requested: 3, verified: 3, replacementsApplied: 2, occurrencesChanged: 4 } });
  assert.equal(current.state().document, 'Beta | Beta | alpha');
  assert.equal(current.state().writes, 2);
  assert.equal(current.neighbor(), 'Alpha');
  const whole = await fixture({ searchScope: 'Current Tab' });
  assert.deepEqual(await run(whole, [request('Alpha', 'All'), request('All', 'Done')]), {
    outcome: 'verified', documentTabScope: 'all', url: docUrl, verification: 'fresh_text_export',
    batch: { requested: 2, verified: 2, replacementsApplied: 2, occurrencesChanged: 6 },
  });
  assert.equal(whole.state().document, 'Done | Done | alpha');
  assert.equal(whole.neighbor(), 'Done');
  const unknown = await fixture({ searchScope: 'Current Tab', unexpectedEdit: ' concurrent edit' });
  await assert.rejects(run(unknown, steps), { outcome: 'unknown', batch: { requested: 3, verified: 0,
    replacementsApplied: 0, occurrencesChanged: 0, stoppedAt: 1, stepOutcome: 'unknown' } });
  assert.equal(unknown.state().writes, 1);
  const changedScope = await fixture({ searchScope: 'Current Tab', resetScopeBeforeStep: 1 });
  await assert.rejects(run(changedScope, steps), { outcome: 'not_dispatched', code: 'EDITORS_TARGET_AMBIGUOUS' });
  assert.equal(changedScope.state().writes, 0);
  const tooLarge = await fixture({ initial: 'a'.repeat(5000), searchScope: 'Current Tab' });
  await assert.rejects(run(tooLarge, [request('a', 'b'.repeat(512), tabId)]),
    { outcome: 'not_dispatched', code: 'EDITORS_RESULT_TOO_LARGE', stage: 'batch_preflight' });
  assert.equal(tooLarge.state().writes, 0);
  for (const options of [{ requests: [steps[0], request('Beta', 'X')] },
    { requests: [{ replaceAllText: { ...steps[0].replaceAllText, containsText: { text: 'Alpha', matchCase: 'false' } } }] },
    { requests: [{ replaceAllText: { ...steps[0].replaceAllText, tabsCriteria: { tabIds: [tabId, 't.other'] } } }] },
    { requests: steps, write_control: { requiredRevisionId: 'native-revision' } },
    { requests: [...steps, { insertText: { text: 'A', location: { index: 1 } } }] },
  ]) assert.throws(() => parse(options), { code: 'EDITORS_SPEC_INVALID' });
});

test('one verified Google Docs tab gives identical current/all Find and direct TXT scopes', async t => {
  const command = 'replace-document-text-batch', tabId = 't.0', url = docUrl + '?tab=' + tabId;
  const cli = await documentInputCli(t, command, { packaged: true, extraCapabilities: ['ORDERED_DOCUMENT_TREE'] });
  const legacy = await documentInputCli(t, command, { packaged: true });
  const run = async ({ all = false, ids = ['0'], selectedId = '0', incomplete = false, initial = 'Alpha Alpha',
    changedDialog = false, russian = false, tree = true, withoutToggle = false, unavailable = false, unexpectedEdit } = {}) => {
    const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url,
      nativeReplaceAll: true, internalText: true, errorAfterClick: 1, unexpectedEdit });
    const request = { replaceAllText: { containsText: { text: 'Alpha', matchCase: true }, replaceText: 'Beta',
      ...(!all && { tabsCriteria: { tabIds: [tabId] } }) } };
    const input = { document_url: url, requests: [request] };
    const perform = async (op, args) => {
      if (op !== 'read-text') return fake.perform(op, args);
      if (args.readOrderedItems) {
        assert.deepEqual(args, { readOrderedItems: true, offset: 0 });
        const editorFrame = await fake.perform(op, {});
        assert.ok(editorFrame.controls.some(item => item.label === 'Rename'), 'inspect the tree outside the modal');
        return { ...editorFrame, scanLimited: incomplete,
          orderedItems: unavailable ? null : { ids, total: ids.length, selectedId, offset: 0 } };
      }
      const observed = await fake.perform(op, args);
      if (observed.controls?.some(item => item.label === 'Rename')) {
        if (!withoutToggle) observed.controls.push({ role: 'button', label: 'Hide tabs and outlines' });
      } else if (observed.controls?.some(item => item.label === 'Match case')) {
        const [title, find, replace, match] = russian
          ? ['Найти и заменить', 'Найти', 'Заменить на', 'Учитывать регистр']
          : ['Find and replace', 'Find', 'Replace with', 'Match case'];
        const count = observed.text ? [russian ? observed.text.replace(' of ', ' из ') : observed.text] : [];
        observed.text = [title, find, ...count, replace,
          ...(changedDialog && args.checks ? ['Search', 'Unknown selection'] : []), match].join('\n');
        // The dialog text is complete even if the background controls paginate.
        if (!args.controlQuery) observed.nextControlsOffset = 40;
      }
      return observed;
    };
    // The packaged provider must opt in using the protected host's versioned
    // tree capability, while the older host keeps its original refusal.
    const result = (tree ? cli : legacy)({ perform }, input);
    return { run: result, fake };
  };
  for (const all of [false, true]) {
    const { run: result, fake } = await run({ all });
    assert.equal((await result).batch.occurrencesChanged, 2);
    assert.equal(fake.state().document, 'Beta Beta');
    assert.equal(fake.state().writes, 1);
    // Both paths refused the single-match smoke case before the first
    // write. Keep both neighboring paragraphs in the TXT comparison.
    const single = await run({ all, initial: 'Раз\nAlpha\nТри', russian: true, withoutToggle: true });
    const response = await single.run;
    assert.equal(response.verification, 'fresh_text_export');
    assert.equal(response.batch.occurrencesChanged, 1);
    assert.deepEqual(single.fake.state(), { document: 'Раз\nBeta\nТри', writes: 1, navigations: 0, exports: 2 });
  }
  for (const options of [{ ids: ['0', 'other'] }, { selectedId: 'other' },
    { incomplete: true }, { changedDialog: true }, { tree: false }, { withoutToggle: true, unavailable: true }]) {
    const { run: result, fake } = await run(options);
    const refused = await result;
    assert.equal(refused.code, 'EDITORS_FIND_MODE_UNVERIFIED');
    assert.equal(refused.outcome, 'not_dispatched');
    assert.equal(fake.state().writes, 0);
  }
  const multi = await run({ all: true, ids: ['0', 'other'] });
  const refused = await multi.run;
  assert.equal(refused.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(refused.outcome, 'not_dispatched');
  assert.equal(multi.fake.state().writes, 0);
  const conflict = await run({ all: true, withoutToggle: true, unexpectedEdit: ' concurrent edit' });
  assert.equal((await conflict.run).outcome, 'unknown');
  assert.equal(conflict.fake.state().writes, 1, 'a lost Replace all response allows only a fresh TXT read');
});

test('connector literal Replace all verifies the inactive case toggle, Unicode matches and the full result', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const request = (text, replaceText, matchCase) => ({ replaceAllText: {
    containsText: { text, matchCase }, replaceText, tabsCriteria: { tabIds: [tabId] },
  } });
  const variants = new Map([['ёж.(x)', ['ЁЖ.(x)', 'ёж.(X)']], ['Σ', ['Σ', 'σ', 'ς']], ['ss', ['ss', 'ß']]]);
  const factory = options => docsFixture(t, {
    initial: 'ЁЖ.(x)|ёж.(X)|ЕЖ.(x)|Σσς|Café|café|Cafe\u0301|HOLD',
    neighbor: 'ЁЖ.(x)|Σ|Café', searchScope: 'All Tabs', targetReference: url, openedReference: url,
    nativeReplaceAll: true, namedSearchScope: true, tabbedTextExport: true, internalText: true,
    nativeCaseVariants: variants, ...options,
  });
  const cli = await documentInputCli(t, command);
  const run = (fixture, requests) => cli(fixture, { document_url: url, requests });
  const steps = [
    request('ёж.(x)', '$&', false),
    request('Σ', 'Z'),
    request('Café', 'DONE', true),
    request('HOLD', 'HOLD', false),
    request('absent', 'new', false),
  ];
  const correct = await factory({ errorAfterClick: 1 });
  assert.deepEqual(await run(correct, steps), {
    schemaVersion: 1, state: 'ready', outcome: 'verified', tabId, url, verification: 'fresh_text_export',
    batch: { requested: 5, verified: 5, replacementsApplied: 3, occurrencesChanged: 6 },
  });
  assert.equal(correct.state().document, '$&|$&|ЕЖ.(x)|ZZZ|DONE|café|Cafe\u0301|HOLD');
  assert.equal(correct.state().writes, 3);
  assert.equal(correct.neighbor(), 'ЁЖ.(x)|Σ|Café');

  const changedMode = await factory({ resetCaseBeforeStep: 1 });
  const badMode = await run(changedMode, [steps[0]]);
  assert.equal(badMode.code, 'EDITORS_FIND_MODE_UNVERIFIED');
  assert.equal(badMode.outcome, 'not_dispatched');
  assert.equal(changedMode.state().writes, 0);

  const widerNativeFold = await factory({ initial: 'Die Straße' });
  const badCount = await run(widerNativeFold, [request('ss', 'XX', false)]);
  assert.equal(badCount.code, 'EDITORS_TARGET_AMBIGUOUS');
  assert.equal(badCount.outcome, 'not_dispatched');
  assert.equal(widerNativeFold.state().writes, 0, 'verify the native count even for a projected no-op');

  for (const [initial, term] of [['I / İ', 'i'], ['ßssß', 'ssß']]) {
    const sameCountDifferentSpans = await factory({ initial });
    const ambiguous = await run(sameCountDifferentSpans, [request(term, 'X', false)]);
    assert.equal(ambiguous.code, 'EDITORS_TARGET_AMBIGUOUS');
    assert.equal(ambiguous.stage, 'batch_preflight');
    assert.equal(sameCountDifferentSpans.state().writes, 0);
  }

  const changedBody = await factory({ unexpectedEdit: ' concurrent edit' });
  const unknown = await run(changedBody, steps);
  assert.equal(unknown.outcome, 'unknown');
  assert.deepEqual(unknown.batch, { requested: 5, verified: 0, replacementsApplied: 0,
    occurrencesChanged: 0, stoppedAt: 1, stepOutcome: 'unknown' });
  assert.equal(changedBody.state().writes, 1);
});

test('a document batch rejects a bad plan before editing and never replays or continues after an uncertain step', async t => {
  const command = 'replace-document-text-batch', url = docUrl + '?tab=t.fixture';
  const edits = [
    { search: 'Alpha', replacement: 'Beta' },
    { search: 'Gamma', replacement: 'Delta' },
    { search: 'Beta', replacement: 'Epsilon' },
  ];
  const run = (fixture, replacements, target = url) => executeWorkflow(command,
    parseWorkflow(command, JSON.stringify({ url: target, replacements })), fixture.perform);
  const fixture = options => docsFixture(t,
    { initial: 'Alpha | Gamma', targetReference: url, openedReference: url, searchScope: 'Current Tab', ...options });

  const bad = await fixture();
  await assert.rejects(run(bad, [edits[0], { search: 'Alpha', replacement: 'Z' }]), {
    code: 'EDITORS_TARGET_AMBIGUOUS', stage: 'batch_preflight', outcome: 'not_dispatched',
    batch: { requested: 2, verified: 0, replacementsApplied: 0, stoppedAt: 2, stepOutcome: 'not_dispatched' },
  });
  assert.equal(bad.state().writes, 0);

  const noTab = await fixture({ targetReference: docUrl, openedReference: docUrl });
  await assert.rejects(run(noTab, edits, docUrl), { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
  assert.equal(noTab.state().writes, 0);

  const wrongScope = await fixture({ resetScopeBeforeStep: 2, namedSearchScope: true });
  await assert.rejects(run(wrongScope, edits), {
    code: 'EDITORS_FIND_MODE_UNVERIFIED', stage: 'replace_dialog', outcome: 'partial',
    batch: { requested: 3, verified: 1, replacementsApplied: 1, stoppedAt: 2, stepOutcome: 'not_dispatched' },
  });
  assert.deepEqual(wrongScope.state(), { document: 'Beta | Gamma', writes: 1, navigations: 0, exports: 2 });

  const concurrent = await fixture({ unrelatedEditAt: 2, unexpectedEdit: ' | concurrent update' });
  await assert.rejects(run(concurrent, edits), {
    code: 'EDITORS_ACTION_UNKNOWN', stage: 'readback', outcome: 'unknown',
    batch: { requested: 3, verified: 1, replacementsApplied: 1, stoppedAt: 2, stepOutcome: 'unknown' },
  });
  assert.deepEqual(concurrent.state(), { document: 'Beta | Delta | concurrent update', writes: 2, navigations: 0, exports: 3 });
});

function wordRunFixture(text, properties = '<w:rFonts w:ascii="Arial"/>') {
  return '<w:r><w:rPr>' + properties + '</w:rPr><w:t xml:space="preserve">'
    + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</w:t></w:r>';
}

// Model a normal native Word export with run and paragraph layout properties.
function plainWordFixture(text, prefix = '', renderRuns = paragraph => wordRunFixture(paragraph)) {
  const block = (paragraph, index) => '<w:p><w:pPr><w:spacing w:after="120"/></w:pPr>'
    + renderRuns(paragraph, index) + '</w:p>';
  return fixtureArchive({ 'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:body>' + prefix + text.split('\n').map(block).join('') + '<w:sectPr/></w:body></w:document>' });
}

// Exercise the real provider entry point with process-local synthetic IO.
async function documentInputCli(t, command = 'insert-document-text', { packaged = false, extraCapabilities = [] } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'editors-doc-stdin-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const modulePath = join(directory, 'protected-host.mjs');
  const capabilities = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'TEMPORARY_DOWNLOAD', ...extraCapabilities]
    .map(name => visualHostMarker(name));
  await writeFile(modulePath, [...capabilities, 'let driver;',
    'export function bind(value) { driver = value; }',
    'export const runVisualSession = ({ operation, args }) => driver(operation, args);',
    'export async function readSkillInput(stream) { let text = ""; for await (const chunk of stream) text += chunk; return JSON.parse(text); }',
  ].join('\n'));
  const moduleUrl = pathToFileURL(modulePath).href;
  const adapter = await import(moduleUrl);
  const commandRunner = packaged ? (await materializeEditors(join(directory, 'package'))).runEditors : runEditors;
  const args = command === 'insert-document-text' ? ['edit', command] : [command];
  return (fixture, spec) => {
    adapter.bind(fixture.perform);
    return commandRunner([...args, '--input-stdin'], {
      TRELIO_SKILL_ID: 'google-editors-web',
      TRELIO_VISUAL_SESSION_MODULE_URL: moduleUrl,
      TRELIO_BROWSER_SESSION_MODULE_URL: moduleUrl,
    }, Readable.from([JSON.stringify(spec)]));
  };
}

test('materialized connector regex replaces a verified current-tab match set exactly once per changed step', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const initial = 'CASE-12 CASE-99 Case-33 | R004!';
  const variants = new Map([
    ['CASE-[0-9]{2}', value => value.split(/CASE-[0-9]{2}/gu)],
    ['R[0-9]+', value => value.split(/R[0-9]+/gu)],
    ['MISS-[0-9]', value => value.split(/MISS-[0-9]/gu)],
  ]);
  const make = options => docsFixture(t, {
    initial, neighbor: 'CASE-12', searchScope: 'All Tabs', targetReference: url, openedReference: url,
    nativeReplaceAll: true, namedSearchScope: true, tabbedTextExport: true, internalText: true,
    nativeRegexPieces: variants, initialRegex: false, ...options,
  });
  const step = (text, replaceText, searchByRegex = true, matchCase = true) => ({
    replaceAllText: { containsText: { text, matchCase, searchByRegex }, replaceText, tabsCriteria: { tabIds: [tabId] } },
  });
  const commands = [step('CASE-[0-9]{2}', 'DONE'), step('DONE', 'DONE2', false),
    step('R[0-9]+', 'R###'), step('MISS-[0-9]', 'X')];
  const cli = await documentInputCli(t, command, { packaged: true });
  const run = (fixture, requests) => cli(fixture, { document_url: url, requests });

  const correct = await make({ errorAfterClick: 1 });
  assert.deepEqual(await run(correct, commands), {
    schemaVersion: 1, state: 'ready', outcome: 'verified', tabId, url, verification: 'fresh_text_export',
    batch: { requested: 4, verified: 4, replacementsApplied: 3, occurrencesChanged: 5 },
  });
  assert.equal(correct.state().document, 'DONE2 DONE2 Case-33 | R###!');
  assert.equal(correct.state().writes, 3);
  assert.equal(correct.neighbor(), 'CASE-12');

  const recollected = await make({ resetRegexBeforeStep: 1 });
  assert.equal((await run(recollected, commands)).code, 'EDITORS_FIND_MODE_UNVERIFIED');
  assert.equal(recollected.state().writes, 0);
  const wrongCount = await make({ nativeRegexPieces: new Map([['CASE-[0-9]{2}', value => value.split('CASE-12')]]) });
  assert.equal((await run(wrongCount, commands)).code, 'EDITORS_TARGET_AMBIGUOUS');
  assert.equal(wrongCount.state().writes, 0);
  const changedText = await make({ unexpectedEdit: ' concurrent edit' });
  const unknown = await run(changedText, commands);
  assert.equal(unknown.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(unknown.outcome, 'unknown');
  assert.equal(unknown.batch.verified, 0);
  assert.equal(changedText.state().writes, 1);

  const neverCalled = { perform: () => assert.fail('an unsupported regex reached Chromium') };
  for (const invalid of [
    step('([0-9])+', 'X'), step('[0-9]+suffix', 'X'), step('[0-9]{0,2}', 'X'), step('[0-9]{65}', 'X'),
    step('[0-9]{8,4}', 'X'), step('[0-9]{2}[0-9]{2}', 'X'), step('[0-9]{2}', '$1'),
    step('[a-z]{2}', 'X', true, false), { replaceAllText: { ...commands[0].replaceAllText, tabsCriteria: null } },
  ]) {
    const refused = await run(neverCalled, [commands[0], invalid]);
    assert.equal(refused.code, 'EDITORS_UI_UNSUPPORTED');
    assert.equal(refused.outcome, 'not_dispatched');
  }
});

test('insert-document-text locates an exact UTF-16 point and preserves the DOCX layout', async t => {
  const command = 'insert-document-text', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const input = { url: docUrl, tabId, index: 18, anchor: 'ANCHOR', text: ' extra💡' };
  const initial = '𝄞 intro\nA ANCHOR tail\nkeep after';
  const after = '𝄞 intro\nA ANCHOR extra💡 tail\nkeep after';
  const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url, searchScope: 'All Tabs',
    neighbor: 'ANCHOR in a different tab', internalText: true,
    exportDocx: (text, writes) => plainWordFixture(text, '', (paragraph, index) => {
      if (index !== 1) return wordRunFixture(paragraph, '<w:u w:val="single"/>');
      const [lead, anchorRun, tail] = /^(A )(ANCHOR.*)( tail)$/u.exec(paragraph).slice(1);
      const bold = '<w:b/>';
      // Google may split a text run in a new export without changing its style.
      return wordRunFixture(lead, '<w:i/>') + (writes
        ? wordRunFixture(anchorRun.slice(0, 3), bold) + wordRunFixture(anchorRun.slice(3), bold)
        : wordRunFixture(anchorRun, bold)) + wordRunFixture(tail);
    }),
  });
  const result = await (await documentInputCli(t))(fake, input);
  assert.deepEqual(result, { schemaVersion: 1, state: 'ready', outcome: 'verified', tabId, url,
    index: 18, insertedCodeUnits: 8, verification: 'fresh_text_and_docx_layout' });
  assert.deepEqual(fake.state(), { document: after, writes: 1, navigations: 0, exports: 4 });
  assert.throws(() => parseCommand(['edit', command, '--spec', JSON.stringify(input)]), /EDITORS_COMMAND_INVALID/u);
  assert.equal((await runEditors(['edit', command, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  for (const invalid of [
    { ...input, tabId: undefined }, { ...input, url, tabId: 't.other' }, { ...input, index: 0 },
    { ...input, text: '' }, { ...input, text: 'new\nparagraph' }, { ...input, text: '\ue000' },
    { ...input, text: 'x'.repeat(507) }, { ...input, segmentId: 'header' },
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify(invalid)), /EDITORS_(?:SPEC|TARGET)_INVALID/u);
});

test('insert-document-text refuses a shifted, repeated or mixed-style anchor before writing', async t => {
  const url = docUrl + '?tab=t.fixture';
  const run = await documentInputCli(t);
  for (const [options, index, anchor, code] of [
    [{ initial: 'ANCHOR here' }, 2, 'ANCHOR', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'ANCHOR first\nANCHOR next' }, 20, 'ANCHOR', 'EDITORS_TARGET_AMBIGUOUS'],
    [{ initial: 'head\na\u0301 tail' }, 7, 'a', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'ANCHOR tail', exportDocx: text => plainWordFixture(text, '', paragraph =>
      wordRunFixture(paragraph.slice(0, 3), '<w:b/>') + wordRunFixture(paragraph.slice(3))) }, 7, 'ANCHOR', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'ANCHOR tail', exportDocx: text => plainWordFixture(text, '<w:tbl/>') }, 7, 'ANCHOR', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'ANCHOR tail', exportDocx: () => plainWordFixture('wrong tab') }, 7, 'ANCHOR', 'EDITORS_EXPORT_UNVERIFIED'],
  ]) {
    const fake = await docsFixture(t, { targetReference: url, openedReference: url, searchScope: 'Current Tab', internalText: true,
      exportDocx: text => plainWordFixture(text), ...options });
    const result = await run(fake, { url, index, anchor, text: ' inserted' });
    assert.equal(result.outcome, 'not_dispatched');
    assert.equal(result.code, code);
    assert.equal(fake.state().document, options.initial);
    assert.equal(fake.state().writes, 0);
  }
});

test('insert-document-text leaves a changed DOCX layout unknown after exactly one click', async t => {
  const url = docUrl + '?tab=t.fixture';
  const initial = 'ANCHOR tail\nkeep neighboring paragraph';
  const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url, searchScope: 'Current Tab', internalText: true,
    exportDocx: (text, writes) => plainWordFixture(text, '', (paragraph, index) =>
      index === 1 && writes ? wordRunFixture(paragraph, '<w:i/>') : wordRunFixture(paragraph)) });
  const result = await (await documentInputCli(t))(fake, { url, index: 7, anchor: 'ANCHOR', text: ' added' });
  assert.deepEqual(result, { schemaVersion: 1, state: 'error', outcome: 'unknown', stage: 'readback', code: 'EDITORS_ACTION_UNKNOWN' });
  assert.deepEqual(fake.state(), { document: 'ANCHOR added tail\nkeep neighboring paragraph', writes: 1, navigations: 0, exports: 4 });
});

test('connector insertText can prepend a unique anchor at a verified paragraph boundary', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const insert = (index, text) => ({ insertText: { text, location: { index, tabId } } });
  const drop = (startIndex, endIndex) => ({ deleteContentRange: { range: { startIndex, endIndex, tabId } } });
  const cli = await documentInputCli(t, command);
  const plainDocx = text => plainWordFixture(text, '', paragraph => wordRunFixture(paragraph, ''));
  const formattedBoundary = (text, firstProperties, firstRun = '', secondRun = '') => fixtureArchive({
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
      + text.split('\n').map((paragraph, index) => '<w:p>'
        + (index === 0 ? '<w:pPr>' + firstProperties + '</w:pPr>' : '')
        + wordRunFixture(paragraph, index === 0 ? firstRun : secondRun) + '</w:p>').join('')
      + '<w:sectPr/></w:body></w:document>',
  });
  const fixture = options => docsFixture(t, { initial: 'Intro\nALPHA cut\nspare', openedReference: url, targetReference: url,
    searchScope: 'All Tabs', namedSearchScope: true, internalText: true,
    neighbor: 'Intro\nALPHA cut\nspare', exportDocx: plainDocx, ...options });
  const run = (fake, requests) => cli(fake, { document_url: url, requests });

  const beginning = await fixture({ initial: '𝄞START tail\nspare', errorAfterClick: 1 });
  const first = await run(beginning, [insert(1, 'New ')]);
  assert.deepEqual(first.batch, { requested: 1, verified: 1, insertedCodeUnits: 4 });
  assert.deepEqual(beginning.state(), { document: 'New 𝄞START tail\nspare', writes: 1, navigations: 0, exports: 4 });
  const later = await fixture();
  const mixed = await run(later, [insert(7, 'Hi '), drop(16, 19)]);
  assert.deepEqual(mixed.batch, { requested: 2, verified: 2, insertedCodeUnits: 3, deletedCodeUnits: 3 });
  assert.equal(later.state().document, 'Intro\nHi ALPHA \nspare');
  assert.equal(later.neighbor(), 'Intro\nALPHA cut\nspare');

  const sameBold = await fixture({
    exportDocx: text => formattedBoundary(text, '<w:rPr><w:b/></w:rPr>', '<w:b/>', '<w:b/>'),
  });
  const bold = await run(sameBold, [insert(7, 'New ')]);
  assert.equal(bold.outcome, 'verified');
  assert.equal(sameBold.state().document, 'Intro\nNew ALPHA cut\nspare');

  // The maximum prefix length cuts the next surrogate pair. Take the
  // previous whole grapheme so the Replace field still fits.
  const limited = await fixture({ initial: '𝄞🚲 tail' });
  const text = 'z'.repeat(509);
  assert.equal((await run(limited, [insert(1, text)])).outcome, 'verified');
  assert.equal(limited.state().document, text + '𝄞🚲 tail');

  for (const [options, index, code] of [
    [{ initial: 'Echo\nEcho' }, 1, 'EDITORS_TARGET_AMBIGUOUS'],
    [{ initial: 'Intro\n\nspare' }, 7, 'EDITORS_UI_UNSUPPORTED'],
    [{ exportDocx: text => formattedBoundary(text, '<w:rPr><w:b/></w:rPr>') }, 7, 'EDITORS_UI_UNSUPPORTED'],
    [{ exportDocx: text => formattedBoundary(text, '<w:pStyle w:val="Heading1"/>') }, 7, 'EDITORS_UI_UNSUPPORTED'],
    [{ exportDocx: text => formattedBoundary(text, '', '<w:b/>') }, 7, 'EDITORS_UI_UNSUPPORTED'],
    [{ exportDocx: text => formattedBoundary(text, '', '<w:b/>') }, 1, 'EDITORS_UI_UNSUPPORTED'],
  ]) {
    const invalid = await fixture(options);
    const result = await run(invalid, [insert(index, 'New ')]);
    assert.equal(result.code, code);
    assert.equal(result.stage, 'batch_preflight');
    assert.equal(result.batch.stepOutcome, 'not_dispatched');
    assert.equal(invalid.state().writes, 0);
  }
  const invalidTail = await fixture({ exportDocx: text => formattedBoundary(text, '<w:rPr><w:b/></w:rPr>') });
  const stopped = await run(invalidTail, [insert(3, 'x'), insert(8, 'New ')]);
  assert.deepEqual(stopped.batch, { requested: 2, verified: 0, insertedCodeUnits: 0, stoppedAt: 2, stepOutcome: 'not_dispatched' });
  assert.equal(invalidTail.state().writes, 0);

  const altered = await fixture({ exportDocx: (text, writes) => writes ? formattedBoundary(text, '<w:rPr><w:b/></w:rPr>') : plainDocx(text) });
  const unknown = await run(altered, [insert(1, 'New '), insert(9, 'Next ')]);
  assert.equal(unknown.outcome, 'unknown');
  assert.deepEqual(unknown.batch, { requested: 2, verified: 0, insertedCodeUnits: 0, stoppedAt: 1, stepOutcome: 'unknown' });
  assert.equal(altered.state().writes, 1);
});

test('connector insertText resolves endOfSegmentLocation against the current exact tab body', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const normal = { insertText: { text: '+', location: { index: 3, tabId } } };
  const append = (text, position = { segmentId: '', tabId }) => ({ insertText: { text, endOfSegmentLocation: position } });
  const input = requests => ({ document_url: url, requests });
  const cli = await documentInputCli(t, command);
  const fixture = (initial, options) => docsFixture(t, { initial, openedReference: url, targetReference: url,
    searchScope: 'All Tabs', namedSearchScope: true, internalText: true, neighbor: initial,
    exportDocx: text => plainWordFixture(text, '', paragraph => wordRunFixture(paragraph, '<w:b/>')), ...options });

  for (const [invalid, code] of [
    [append('suffix', { tabId, segmentId: 'header' }), 'EDITORS_SPEC_INVALID'],
    [append('suffix', {}), 'EDITORS_TARGET_INVALID'],
    [append('suffix', { tabId: 't.other' }), 'EDITORS_TARGET_INVALID'],
    [append('new\nparagraph'), 'EDITORS_SPEC_INVALID'],
    [{ insertText: { ...append('suffix').insertText, location: { index: 1, tabId } } }, 'EDITORS_SPEC_INVALID'],
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify(input([normal, invalid]))), { code });

  const initial = '𝄞 head\n\nLast🚲';
  const exact = await fixture(initial, { errorAfterClick: 2 });
  const result = await cli(exact, input([normal, append(' and 💡'), append('!', { tabId })]));
  assert.equal(result.outcome, 'verified');
  assert.deepEqual(result.batch, { requested: 3, verified: 3, insertedCodeUnits: 9 });
  assert.equal(exact.state().document, '𝄞+ head\n\nLast🚲 and 💡!');
  assert.equal(exact.state().writes, 3);
  assert.equal(exact.neighbor(), initial);

  for (const [baseline, code] of [
    ['first\nend\n', 'EDITORS_UI_UNSUPPORTED'],
    ['end\nend', 'EDITORS_TARGET_AMBIGUOUS'],
  ]) {
    const unsupported = await fixture(baseline);
    const stopped = await cli(unsupported, input([append(' suffix')]));
    assert.equal(stopped.code, code);
    assert.equal(stopped.stage, 'batch_preflight');
    assert.equal(stopped.batch.stepOutcome, 'not_dispatched');
    assert.equal(unsupported.state().writes, 0);
  }
});

test('connector insertText and deleteContentRange share ordered exact indices and preserve direct style', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const insert = (index, text, target = tabId) => ({ insertText: { text, location: { index, tabId: target } } });
  const drop = (startIndex, endIndex) => ({ deleteContentRange: { range: { startIndex, endIndex, tabId } } });
  const edits = [insert(15, ' +💡'), drop(33, 37), insert(39, ' @')];
  const input = { document_url: url, requests: edits };
  assert.equal(parseWorkflow(command, JSON.stringify(input)).url, url);
  for (const [invalid, code] of [
    [insert(15, '\nnew'), 'EDITORS_SPEC_INVALID'],
    [insert(15, '\ue000'), 'EDITORS_SPEC_INVALID'],
    [insert(15, ' '.repeat(513)), 'EDITORS_SPEC_INVALID'],
    [insert(0, 'x'), 'EDITORS_SPEC_INVALID'],
    [insert(15, 'x', 't.other'), 'EDITORS_TARGET_INVALID'],
    [{ insertText: { text: 'x', location: { index: 15 } } }, 'EDITORS_TARGET_INVALID'],
    [{ insertText: { text: 'x', location: { index: 15, tabId, segmentId: 'header' } } }, 'EDITORS_SPEC_INVALID'],
    [{ insertText: { text: 'x', endOfSegmentLocation: { tabId, index: 15 } } }, 'EDITORS_SPEC_INVALID'],
    [{ ...insert(15, 'x'), ...drop(33, 37) }, 'EDITORS_SPEC_INVALID'],
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify({ ...input, requests: [edits[0], invalid] })), { code });

  const initial = '𝄞 head ANCHOR tail\n\nbefore CUTB after\nC3 stay';
  const afterFirst = '𝄞 head ANCHOR +💡 tail\n\nbefore CUTB after\nC3 stay';
  const expected = '𝄞 head ANCHOR +💡 tail\n\nbefore  after @\nC3 stay';
  const styledDocx = (text, insertedStyle = '<w:b/>') => plainWordFixture(text, '', (paragraph, index) =>
    index === 0 && paragraph.includes('ANCHOR')
      ? wordRunFixture('𝄞 head ') + wordRunFixture(paragraph.slice(8, -5), insertedStyle) + wordRunFixture(' tail')
      : wordRunFixture(paragraph));
  const fixture = options => docsFixture(t, { initial, openedReference: url, targetReference: url, internalText: true,
    searchScope: 'All Tabs', namedSearchScope: true, neighbor: 'ANCHOR and CUTB in another tab',
    exportDocx: text => styledDocx(text), ...options });
  const cli = await documentInputCli(t, command);

  const mixed = await fixture({ errorAfterClick: 1 });
  assert.deepEqual(await cli(mixed, input), {
    schemaVersion: 1, state: 'ready', outcome: 'verified', tabId, url,
    batch: { requested: 3, verified: 3, insertedCodeUnits: 6, deletedCodeUnits: 4 },
    verification: 'fresh_text_and_docx_layout',
  });
  assert.deepEqual(mixed.state(), { document: expected, writes: 3, navigations: 0, exports: 12 });
  assert.equal(mixed.neighbor(), 'ANCHOR and CUTB in another tab');
  const insertOnly = await fixture();
  const inserted = await cli(insertOnly, { ...input, requests: [edits[0], insert(19, '!')] });
  assert.deepEqual(inserted.batch, { requested: 2, verified: 2, insertedCodeUnits: 5 });
  assert.equal(insertOnly.state().document, afterFirst.replace(' +💡', ' +💡!'));

  for (const [invalid, code] of [
    [insert(18, 'inside surrogate'), 'EDITORS_RANGE_INVALID'],
    [insert(25, 'empty paragraph'), 'EDITORS_UI_UNSUPPORTED'],
    [insert(300, 'outside body'), 'EDITORS_RANGE_INVALID'],
  ]) {
    const invalidPlan = await fixture();
    const result = await cli(invalidPlan, { ...input, requests: [edits[0], invalid] });
    assert.equal(result.code, code);
    assert.equal(result.stage, 'batch_preflight');
    assert.deepEqual(result.batch, { requested: 2, verified: 0, insertedCodeUnits: 0, stoppedAt: 2, stepOutcome: 'not_dispatched' });
    assert.equal(invalidPlan.state().writes, 0);
  }
  const repeated = await fixture({ initial: 'repeat | repeat' });
  const ambiguous = await cli(repeated, { ...input, requests: [insert(7, 'x')] });
  assert.equal(ambiguous.code, 'EDITORS_TARGET_AMBIGUOUS');
  assert.equal(repeated.state().writes, 0);

  // With two field units left the longest literal suffix could begin inside
  // the surrogate pair. Move to the first whole grapheme before using Find.
  const narrowAnchor = await fixture({ initial: '𝄞y tail' });
  const longText = 'z'.repeat(510);
  const narrow = await cli(narrowAnchor, { document_id: new URL(docUrl).pathname.split('/')[3], requests: [insert(4, longText)] });
  assert.deepEqual(narrow.batch, { requested: 1, verified: 1, insertedCodeUnits: 510 });
  assert.equal(narrowAnchor.state().document, '𝄞y' + longText + ' tail');

  const changedStyle = await fixture({ exportDocx: (text, writes) => styledDocx(text, writes ? '<w:i/>' : '<w:b/>') });
  const unknown = await cli(changedStyle, input);
  assert.equal(unknown.outcome, 'unknown');
  assert.deepEqual(unknown.batch, {
    requested: 3, verified: 0, deletedCodeUnits: 0, insertedCodeUnits: 0, stoppedAt: 1, stepOutcome: 'unknown',
  });
  assert.equal(changedStyle.state().writes, 1, 'a successful literal insert whose style could not be verified is not replayed');
  assert.equal(changedStyle.state().document, afterFirst);
});

test('connector deleteContentRange validates ordered UTF-16 positions before the first edit and verifies both exports', async t => {
  const command = 'replace-document-text-batch', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const id = new URL(docUrl).pathname.split('/')[3];
  const deletion = (startIndex, endIndex, target = tabId) => ({ deleteContentRange: {
    range: { startIndex, endIndex, tabId: target },
  } });
  const steps = [deletion(9, 11), deletion(23, 27), deletion(30, 32)];
  const input = { document_id: id, requests: steps };
  assert.equal(parseWorkflow(command, JSON.stringify(input)).url, url);
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(input)]), /EDITORS_COMMAND_INVALID/u);
  const parse = options => parseWorkflow(command, JSON.stringify({ ...input, ...options }));
  for (const [options, code] of [
    [{ document_url: docUrl + '?tab=t.other' }, 'EDITORS_TARGET_INVALID'],
    [{ requests: [steps[0], deletion(23, 27, 't.other')] }, 'EDITORS_TARGET_INVALID'],
    [{ requests: [steps[0], { deleteContentRange: { range: { startIndex: 23, endIndex: 27 } } }] }, 'EDITORS_TARGET_INVALID'],
    [{ requests: [steps[0], { deleteContentRange: { range: { ...steps[1].deleteContentRange.range, segmentId: 'header' } } }] },
      'EDITORS_SPEC_INVALID'],
    [{ requests: [steps[0], { replaceAllText: { containsText: { text: 'CUTB', matchCase: true }, replaceText: '' } }] },
      'EDITORS_SPEC_INVALID'],
    [{ requests: [steps[0], deletion(0, 3)] }, 'EDITORS_SPEC_INVALID'],
    [{ requests: [steps[0], deletion(1, 514)] }, 'EDITORS_SPEC_INVALID'],
    [{ write_control: { targetRevisionId: 'known-revision' } }, 'EDITORS_SPEC_INVALID'],
  ]) assert.throws(() => parse(options), { code });

  const initial = '𝄞 head A1 tail\n\nbefore CUTB after\nC3 stay';
  const styledDocx = (text, after = '') => plainWordFixture(text, '', (paragraph, index) => {
    if (index === 0 && paragraph.includes('A1')) {
      return wordRunFixture('𝄞 head ') + wordRunFixture('A1', '<w:b/>') + wordRunFixture(' tail');
    }
    return wordRunFixture(paragraph, index === 3 && after ? after : '<w:rFonts w:ascii="Arial"/>');
  });
  const cli = await documentInputCli(t, command);
  const fixture = options => docsFixture(t, { initial, openedReference: url, targetReference: url, internalText: true,
    searchScope: 'All Tabs', namedSearchScope: true, neighbor: 'A1 CUTB C3 in another tab',
    exportDocx: text => styledDocx(text), ...options });

  const verified = await fixture({ errorAfterClick: 1 });
  assert.deepEqual(await cli(verified, input), {
    schemaVersion: 1, state: 'ready', outcome: 'verified', tabId, url,
    batch: { requested: 3, verified: 3, deletedCodeUnits: 8 }, verification: 'fresh_text_and_docx_layout',
  });
  assert.deepEqual(verified.state(), { document: '𝄞 head  tail\n\nbefore  after\n stay', writes: 3, navigations: 0, exports: 12 });
  assert.equal(verified.neighbor(), 'A1 CUTB C3 in another tab');

  for (const [request, code, stop] of [
    // At this point 14 is the first paragraph's terminator after A1 is gone.
    [deletion(14, 15), 'EDITORS_RANGE_INVALID', 2],
    [deletion(26, 35), 'EDITORS_RANGE_INVALID', 2],
    [deletion(2, 3), 'EDITORS_RANGE_INVALID', 2],
    [deletion(3, 4), 'EDITORS_TARGET_AMBIGUOUS', 2],
  ]) {
    const invalid = await fixture();
    const result = await cli(invalid, { ...input, requests: [steps[0], request] });
    assert.equal(result.code, code);
    assert.equal(result.stage, 'batch_preflight');
    assert.deepEqual(result.batch, { requested: 2, verified: 0, deletedCodeUnits: 0, stoppedAt: stop, stepOutcome: 'not_dispatched' });
    assert.equal(invalid.state().writes, 0);
  }
  const grapheme = await fixture({ initial: 'CUT\nx a\u0301 tail' });
  const split = await cli(grapheme, { ...input, requests: [deletion(1, 4), deletion(4, 5)] });
  assert.equal(split.code, 'EDITORS_RANGE_INVALID');
  assert.equal(split.batch.stoppedAt, 2);
  assert.equal(grapheme.state().writes, 0);

  let docxReads = 0;
  const editedBeforeSecond = await fixture({ exportDocx: text => styledDocx(text, ++docxReads >= 3 ? '<w:i/>' : '') });
  const refused = await cli(editedBeforeSecond, input);
  assert.equal(refused.code, 'EDITORS_EXPORT_UNVERIFIED');
  assert.equal(refused.outcome, 'partial');
  assert.deepEqual(refused.batch, { requested: 3, verified: 1, deletedCodeUnits: 2, stoppedAt: 2, stepOutcome: 'not_dispatched' });
  assert.equal(editedBeforeSecond.state().writes, 1);
  assert.equal(editedBeforeSecond.state().document, '𝄞 head  tail\n\nbefore CUTB after\nC3 stay');

  const editedAfterSecond = await fixture({ exportDocx: (text, writes) => styledDocx(text, writes >= 2 ? '<w:i/>' : '') });
  const uncertain = await cli(editedAfterSecond, input);
  assert.equal(uncertain.code, 'EDITORS_ACTION_UNKNOWN');
  assert.equal(uncertain.outcome, 'unknown');
  assert.deepEqual(uncertain.batch, { requested: 3, verified: 1, deletedCodeUnits: 2, stoppedAt: 2, stepOutcome: 'unknown' });
  assert.equal(editedAfterSecond.state().writes, 2);
  assert.equal(editedAfterSecond.state().document, '𝄞 head  tail\n\nbefore  after\nC3 stay');
});

test('delete-document-range uses UTF-16 in one exact tab and verifies both native exports', async t => {
  const command = 'delete-document-range', tabId = 't.fixture', url = docUrl + '?tab=' + tabId;
  const input = { url: docUrl, tabId, range: { startIndex: 9, endIndex: 14 }, expectedText: 'CUTME' };
  const initial = '𝄞 keep CUTME tail\nkeep second';
  const neighbor = 'CUTME in another tab';
  const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url, searchScope: 'All Tabs',
    neighbor, internalText: true, namedSearchScope: true, exportDocx: text => plainWordFixture(text) });
  assert.equal(parseCommand(['edit', command, '--input-stdin']).inputStdin, true);
  assert.throws(() => parseCommand(['edit', command, '--spec', JSON.stringify(input)]), /EDITORS_COMMAND_INVALID/u);
  assert.equal((await runEditors(['edit', command, '--input-stdin'], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  const spec = parseWorkflow(command, JSON.stringify(input));
  assert.deepEqual(await executeWorkflow(command, spec, fake.perform, { temporaryDownloads: true }), {
    outcome: 'verified', tabId, url, range: input.range, deletedCodeUnits: 5, verification: 'fresh_text_and_docx_export',
  });
  assert.deepEqual(fake.state(), { document: '𝄞 keep  tail\nkeep second', writes: 1, navigations: 0, exports: 4 });
  for (const invalid of [
    { ...input, tabId: undefined }, { ...input, url, tabId: 't.other' },
    { ...input, range: { startIndex: 0, endIndex: 5 } },
    { ...input, range: { startIndex: 9, endIndex: 14, segmentId: 'header' } },
    { ...input, expectedText: 'CUT' },
  ]) assert.throws(() => parseWorkflow(command, JSON.stringify(invalid)), /EDITORS_(?:SPEC|TARGET)_INVALID/u);
});

test('delete-document-range counts each preceding paragraph and preserves later boundaries', async t => {
  const command = 'delete-document-range', url = docUrl + '?tab=t.fixture';
  const expectedText = 'CUTME';
  for (const [initial, range, expected] of [
    // The first paragraph has 9 UTF-16 units, including the two-unit symbol.
    ['𝄞 before\npre CUTME tail\nkeep after', { startIndex: 15, endIndex: 20 }, '𝄞 before\npre  tail\nkeep after'],
    // The blank preceding paragraph occupies one unit and the target's
    // terminating newline is exactly at endIndex, outside the deletion.
    ['a\n\nCUTME\nafter', { startIndex: 4, endIndex: 9 }, 'a\n\n\nafter'],
  ]) {
    const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url, searchScope: 'All Tabs',
      neighbor: 'CUTME in another tab', internalText: true, exportDocx: text => plainWordFixture(text) });
    const spec = parseWorkflow(command, JSON.stringify({ url, range, expectedText }));
    assert.deepEqual(await executeWorkflow(command, spec, fake.perform, { temporaryDownloads: true }), {
      outcome: 'verified', tabId: 't.fixture', url, range, deletedCodeUnits: 5, verification: 'fresh_text_and_docx_export',
    });
    assert.deepEqual(fake.state(), { document: expected, writes: 1, navigations: 0, exports: 4 });
  }
});

test('delete-document-range stops before the edit for uncertain indexing or selection', async t => {
  const command = 'delete-document-range', url = docUrl + '?tab=t.fixture';
  const run = (range, expectedText, fixture) => executeWorkflow(command,
    parseWorkflow(command, JSON.stringify({ url, range, expectedText })), fixture.perform);
  const fixture = options => docsFixture(t, { targetReference: url, openedReference: url, searchScope: 'Current Tab',
    exportDocx: text => plainWordFixture(text), ...options });

  for (const [options, startIndex, expectedText, code] of [
    [{ initial: 'CUTME CUTME' }, 1, 'CUTME', 'EDITORS_TARGET_AMBIGUOUS'],
    [{ initial: 'intro CUTME\nCUTME tail' }, 13, 'CUTME', 'EDITORS_TARGET_AMBIGUOUS'],
    [{ initial: 'intro\nCUTME tail' }, 5, 'CUTME', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'intro\nCUTME tail' }, 6, 'CUTME', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'intro\nCUTME tail' }, 22, 'CUTME', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'intro\na\u0301 keep' }, 7, 'a', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'a\u0301 keep' }, 1, 'a', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'CUTME' }, 1, 'OTHER', 'EDITORS_RANGE_INVALID'],
    [{ initial: 'CUTME' }, 1, 'CUTME', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'CUTME', exportDocx: text => plainWordFixture(text, '<w:tbl/>') }, 1, 'CUTME', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'CUTME', exportDocx: text => plainWordFixture(text, '<w:p><w:pPr><w:numPr/></w:pPr></w:p>') }, 1, 'CUTME', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'CUTME', exportDocx: text => plainWordFixture(text, '<w:p><w:r><w:fldChar/></w:r></w:p>') }, 1, 'CUTME', 'EDITORS_UI_UNSUPPORTED'],
    [{ initial: 'CUTME', exportDocx: () => plainWordFixture('wrong tab') }, 1, 'CUTME', 'EDITORS_EXPORT_UNVERIFIED'],
  ]) {
    const fake = await fixture(options);
    await assert.rejects(run({ startIndex, endIndex: startIndex + expectedText.length }, expectedText, fake),
      { code, outcome: 'not_dispatched' });
    assert.equal(fake.state().document, options.initial);
    assert.equal(fake.state().writes, 0);
  }
});

test('delete-document-range reconciles a late DOCX mismatch without replaying the click', async t => {
  const command = 'delete-document-range', url = docUrl + '?tab=t.fixture';
  const initial = 'keep first\nCUTME tail';
  const fake = await docsFixture(t, { initial, targetReference: url, openedReference: url, searchScope: 'Current Tab',
    exportDocx: (text, writes) => plainWordFixture(writes ? initial : text) });
  const spec = parseWorkflow(command, JSON.stringify({ url, range: { startIndex: 12, endIndex: 17 }, expectedText: 'CUTME' }));
  await assert.rejects(executeWorkflow(command, spec, fake.perform),
    { code: 'EDITORS_ACTION_UNKNOWN', stage: 'readback', outcome: 'unknown' });
  assert.deepEqual(fake.state(), { document: 'keep first\n tail', writes: 1, navigations: 0, exports: 4 });
});

test('viewer without Download returns the visible page and can scroll the same document', async t => {
  const fake = await docsFixture(t, { withoutDownload: true });
  const read = input => executeWorkflow('read-document-section',
    parseWorkflow('read-document-section', JSON.stringify({ url: docUrl, ...input })), fake.perform);
  assert.equal((await read({ offset: 0, limit: 100 })).kind, 'trelio.visual-browser/v1');
  await read({ view: 'next' });
  await read({ view: 'previous' });
  assert.deepEqual(fake.views, ['screenshot', 520, 'screenshot', -520, 'screenshot']);
  assert.equal(fake.state().navigations, 1);
  assert.equal(fake.state().exports, 0);
  await assert.rejects(read({ offset: 100, limit: 100 }), { code: 'EDITORS_EXPORT_UNAVAILABLE' });
  assert.equal(fake.views.length, 5);
});

test('a stale document screenshot resamples the exact tab without replaying the scroll', async t => {
  const command = 'read-document-section';
  const url = docUrl + '?tab=t.preview';
  const spec = parseWorkflow(command, JSON.stringify({ url, view: 'next' }));
  for (const [mode, code, captures] of [
    ['recovered', undefined, 2],
    ['changed tab', 'EDITORS_TARGET_UNVERIFIED', 1],
    ['changed session', 'EDITORS_SESSION_CHANGED', 1],
    ['still stale', 'EDITORS_BROWSER_UNAVAILABLE', 2],
  ]) {
    const viewer = await docsFixture(t, { targetReference: url, openedReference: url });
    let attempts = 0;
    const perform = async (operation, args) => {
      const observed = await viewer.perform(operation, args);
      if (operation === 'screenshot' && (++attempts === 1 || mode === 'still stale')) {
        return { state: 'error', reason: 'stale_frame',
          sessionId: mode === 'changed session' ? 'different-viewer' : observed.sessionId };
      }
      if (operation === 'read-text' && attempts && mode === 'changed tab') {
        return { ...observed, documentReference: docUrl + '?tab=t.other' };
      }
      return observed;
    };
    const result = executeWorkflow(command, spec, perform);
    if (code) {
      await assert.rejects(result, { code, stage: 'document_view', ...(mode === 'still stale'
        && { browser: { operation: 'screenshot', reason: 'stale_frame' } }) });
    } else assert.equal((await result).kind, 'trelio.visual-browser/v1');
    assert.equal(attempts, captures);
    assert.deepEqual(viewer.views, [520, ...Array(captures).fill('screenshot')]);
    assert.equal(viewer.state().navigations, 0);
  }
});

test('a document that lacks TXT still opens visually and a long TXT returns a continuation', async t => {
  const read = (command, input, fake) => executeWorkflow(command,
    parseWorkflow(command, JSON.stringify({ url: docUrl, ...input })), fake.perform);
  const viewer = await docsFixture(t, { withoutTextFormat: true });
  assert.equal((await read('read-document', {}, viewer)).kind, 'trelio.visual-browser/v1');
  assert.equal(viewer.state().exports, 0);
  await assert.rejects(read('read-document', { documentTabScope: 'all' }, viewer), { code: 'EDITORS_EXPORT_UNAVAILABLE' });
  const tabUrl = docUrl + '?tab=t.preview';
  const tabViewer = await docsFixture(t, { withoutTextFormat: true, targetReference: tabUrl, openedReference: tabUrl });
  const connector = (command, input, fake) => executeWorkflow(command, parseWorkflow(command, JSON.stringify(input)), fake.perform);
  assert.equal((await connector('read-document', { document_url: tabUrl }, tabViewer)).kind, 'trelio.visual-browser/v1');
  await assert.rejects(connector('read-document-section', { document_url: tabUrl, offset: 1, limit: 1 }, tabViewer),
    { code: 'EDITORS_EXPORT_UNAVAILABLE' });
  await assert.rejects(connector('read-document', { document_url: docUrl }, viewer), { code: 'EDITORS_EXPORT_UNAVAILABLE' });
  for (const input of [{ documentTabScope: 'whole' }, { documentTabScope: 'all', tabId: 't.first' }]) {
    assert.throws(() => parseWorkflow('read-document', JSON.stringify({ url: docUrl, ...input })),
      { code: 'EDITORS_SPEC_INVALID' });
  }

  const initial = '📄"'.repeat(4000);
  const full = await docsFixture(t, { initial });
  const first = await read('read-document', {}, full);
  const last = await read('read-document-section', { offset: first.nextOffset, limit: 9000 }, full);
  assert.ok(first.nextOffset > 2000);
  assert.equal(last.nextOffset, null);
  assert.equal(first.text + last.text, initial);
  assert.equal((await read('read-document-section', { offset: 9000, limit: 3 }, full)).text, '');
});

test('plain text pages carry the tab observed by the protected browser', async t => {
  const tabId = 't.first', url = docUrl + '?tab=' + tabId;
  const initial = '📄xyz';
  const fixture = await docsFixture(t, { initial, targetReference: url });
  const command = 'read-document-section';
  const read = offset => executeWorkflow(command,
    parseWorkflow(command, JSON.stringify({ url: 'synthetic_document_1234', tabId, offset, limit: 2 })), fixture.perform);
  assert.deepEqual(await read(0), { text: '📄x', offset: 0, nextOffset: 2, representation: 'plain_text_export', tabId, url });
  assert.deepEqual(await read(2), { text: 'yz', offset: 2, nextOffset: null, representation: 'plain_text_export', tabId, url });
});

test('a Drive resource key survives navigation without becoming part of the editor identity', async t => {
  const decorated = docUrl + '?resourcekey=0-synthetic#heading=h.fixture';
  const fake = await docsFixture(t, { targetReference: decorated, title: 'a'.repeat(200) });
  const result = await executeWorkflow('read-document',
    parseWorkflow('read-document', JSON.stringify({ url: decorated })), fake.perform);
  assert.equal(result.text, 'first marker');
});

async function materializeFetchFixture(t, { driveScratch = true, nativeScratch = true, pdfForms = false, temporaryPdfForms = false } = {}) {
  const command = 'fetch-drive-file';
  const directory = await mkdtemp(join(tmpdir(), 'editor-fetch-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ATTACHMENT_FILE'];
  const temporaryDownloadVersion = driveScratch ? 2 : 1;
  if (driveScratch || nativeScratch) features.push('TEMPORARY_DOWNLOAD');
  if (pdfForms) features.push('PDF_FORM_DOWNLOAD');
  if (temporaryPdfForms) features.push('TEMPORARY_PDF_FORM_DOWNLOAD');
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name, name === 'TEMPORARY_DOWNLOAD' ? temporaryDownloadVersion : undefined)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const run = (spec, guest = false, entry = command) => packaged.runEditors([entry, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    ...(guest ? { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' } : {}),
  });
  return { directory, host, run };
}

const wordMainType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
function docxFixture(body, type = wordMainType) {
  return fixtureArchive({
    '_rels/.rels': '<Relationships><Relationship Id="main" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    '[Content_Types].xml': '<Types><Override PartName="/word/document.xml" ContentType="' + type + '"/></Types>',
    'word/document.xml': '<w:document><w:body>' + body + '</w:body></w:document>',
    'word/header1.xml': '<w:hdr><w:p><w:r><w:t>Header outside body</w:t></w:r></w:p></w:hdr>',
  });
}

test('materialized fetch reads the original Word main body from a Drive viewer or Office editing mode', async t => {
  const { directory, host, run } = await materializeFetchFixture(t);
  const id = 'synthetic_word_original', viewer = 'https://drive.google.com/file/d/' + id + '/view';
  const office = 'https://docs.google.com/document/d/' + id + '/edit';
  const key = 'resourcekey=0-synthetic';
  const open = 'https://drive.google.com/open?id=' + id + '&' + key;
  const input = { url: viewer + '?' + key };
  const wordMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const paragraph = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
  const table = cells => '<w:tbl><w:tr>' + cells.map(cell => '<w:tc>' + cell + '</w:tc>').join('') + '</w:tr></w:tbl>';
  const longRun = 'a'.repeat(1499) + '🌍end';
  const body = '<w:p><w:r><w:t>one</w:t></w:r><w:r><w:tab/><w:t>&amp;</w:t><w:br/><w:t>two</w:t></w:r></w:p>'
    + '<w:p/>' + table([paragraph('before') + table([paragraph('nested')]) + paragraph('after'), paragraph('right')])
    + paragraph(longRun);
  const text = 'one\t&\ntwo\n\nbefore\nnested\nafter\tright\n' + longRun;
  const filePath = join(directory, 'office.download');
  let bytes = docxFixture(body), mimeType = wordMime, redirected = false, foreignAfterDownload = false;
  let page, menu, serial = 0, downloads = 0, sent, navigations = [];
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      navigations.push(args.url);
      page = args.url === open && redirected ? office : viewer;
      menu = false;
      sent = false;
    } else if (operation === 'click') {
      assert.equal(page, office);
      assert.equal(args.x, 1, 'only the File menu may be clicked in the Office editor');
      menu = true;
    } else if (operation === 'download-attachment') {
      assert.equal(page, viewer);
      assert.equal(args.temporaryMimeType, null);
      downloads++;
      sent = true;
      await writeFile(filePath, bytes, { mode: 0o600 });
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'original', filePath, mimeType,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    } else assert.equal(operation, 'read-text');
    const controls = page === office
      ? [{ role: 'menuitem', label: menu ? 'Save as Google Docs' : 'File', x: menu ? 2 : 1, y: 1 }]
      : [{ role: 'button', label: 'Download', x: 3, y: 1 }];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'original', frameId: String(++serial),
      documentReference: sent && foreignAfterDownload ? viewer.replace(id, 'synthetic_other_file') : page ?? viewer,
      title: page === office ? 'Report – Google Docs' : 'Report.DOCX – Google Drive',
      controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)), nextControlsOffset: null, scanLimited: false };
  });
  for (const [mode, mime] of [[false, wordMime], [true, 'application/octet-stream']]) {
    redirected = mode;
    mimeType = mime;
    navigations = [];
    assert.deepEqual(await run(input), { state: 'ready', schemaVersion: 1, representation: 'docx_main_body_text', text, id, url: viewer });
    assert.deepEqual(navigations, mode ? [open, input.url] : [open]);
  }
  assert.equal(downloads, 2);
  redirected = false;
  for (const [archive, mime, code] of [
    [docxFixture(paragraph('x'.repeat(14_000))), wordMime, 'EDITORS_RESULT_TOO_LARGE'],
    [docxFixture(paragraph('partial') + '<w:altChunk r:id="embedded"/>'), wordMime, 'EDITORS_UI_UNSUPPORTED'],
    [docxFixture(body, wordMainType + '.wrong'), wordMime, 'EDITORS_EXPORT_UNVERIFIED'],
    [Buffer.from('plain text'), 'application/octet-stream', 'EDITORS_EXPORT_UNVERIFIED'],
    [docxFixture(body), 'application/pdf', 'EDITORS_UI_UNSUPPORTED'],
  ]) {
    bytes = archive;
    mimeType = mime;
    assert.equal((await run(input)).code, code);
  }
  foreignAfterDownload = true;
  assert.equal((await run(input)).code, 'EDITORS_TARGET_UNVERIFIED');
});

const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
const presentationMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
// The original has a relocated main part and a decoy at the usual path.
// The native export uses the usual layout, with the same ordered text.
function pptxFixture({ original = true, type = presentationMime + '.main+xml', rel = officeRel + 'officeDocument',
  mode = '', secondText = 'second &amp; final', externalSlide = false, wrongSlideRoot = false } = {}) {
  const folder = original ? 'custom' : 'ppt';
  const name = original ? 'deck.xml' : 'presentation.xml';
  const main = folder + '/' + name;
  const second = original ? 'pages/conclusion.xml' : 'ppt/slides/slide2.xml';
  const slide = text => '<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>' + text
    + '</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
  return fixtureArchive({
    '_rels/.rels': '<Relationships><Relationship Id="main" Type="' + rel + '" Target="/' + main + '"' + mode + '/></Relationships>',
    '[Content_Types].xml': '<Types><Override PartName="/' + main + '" ContentType="' + type + '"/></Types>',
    'ppt/presentation.xml': '<p:presentation/>',
    [main]: '<p:presentation><p:sldIdLst><p:sldId id="300" r:id="later"/><p:sldId id="301" r:id="first"/></p:sldIdLst></p:presentation>',
    [folder + '/_rels/' + name + '.rels']: '<Relationships><Relationship Id="first" Type="' + officeRel + 'slide" Target="slides/slide1.xml"/>'
      + '<Relationship Id="later" Type="' + officeRel + 'slide" Target="/' + second + '"'
      + (externalSlide ? ' TargetMode="External"' : '') + '/></Relationships>',
    [folder + '/slides/slide1.xml']: slide('first'),
    [second]: wrongSlideRoot ? '<p:notes><a:p><a:r><a:t>note</a:t></a:r></a:p></p:notes>' : slide(secondText),
    [folder + '/notesSlides/notesSlide1.xml']: slide('private-looking synthetic note outside the slide list'),
  });
}

test('materialized Drive fetch reads original Excel cells and stored formulas from exact receipt parts', async t => {
  const { directory, host, run } = await materializeFetchFixture(t);
  const id = 'synthetic_original_excel', viewer = 'https://drive.google.com/file/d/' + id + '/view';
  const key = 'resourcekey=0-synthetic', input = { url: viewer + '?' + key };
  const open = 'https://drive.google.com/open?id=' + id + '&' + key;
  const office = 'https://docs.google.com/spreadsheets/d/' + id + '/edit#gid=33';
  const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const link = (id, type, target, extra = '') => '<Relationship Id="' + id + '" Type="' + rel + type + '" Target="' + target + '"' + extra + '/>';
  const grid = cells => '<worksheet xmlns="' + ns + '"><sheetData>' + cells + '</sheetData></worksheet>';
  function original({ type = mime + '.main+xml', rootType = 'officeDocument', mode = '', stringIndex = '0',
    formula = '<f>A3+1</f>', extra = '', sharedTarget = '../texts/data.xml', defaultType = false, prefix = '', extraLink = '' } = {}) {
    return fixtureArchive({
      '_rels/.rels': '<Relationships>' + link('root', rootType, 'custom/book.xml', mode) + '</Relationships>',
      '[Content_Types].xml': '<Types><Default Extension="xml" ContentType="' + mime + '.main+xml"/>'
        + (defaultType ? '' : '<Override PartName="/custom/book.xml" ContentType="' + type + '"/>') + '</Types>',
      'xl/workbook.xml': '<workbook/>', // Unrelated conventional path must not supply the workbook.
      'custom/book.xml': ('<workbook xmlns' + (prefix ? ':' + prefix : '') + '="' + ns + '" xmlns:r="' + rel.slice(0, -1) + '"><sheets>'
        + '<sheet name="Ordered" r:id="later"/><sheet name="Empty" r:id="first"/><sheet name="Secret" state="hidden" r:id="secret"/>'
        + '<sheet name="Chart" r:id="graph"/></sheets></workbook>').replace(/<(\/?)(workbook|sheets|sheet)\b/gu,
          (_, end, name) => '<' + end + (prefix ? prefix + ':' : '') + name),
      'custom/_rels/book.xml.rels': '<Relationships>' + link('first', 'worksheet', '/grids/empty.xml')
        + link('secret', 'worksheet', '/grids/private.xml') + link('later', 'worksheet', '../grids/data.xml')
        + link('graph', 'chartsheet', '/chart.xml') + link('ss', 'sharedStrings', sharedTarget) + extraLink + '</Relationships>',
      'chart.xml': '<chartsheet xmlns="' + ns + '"/>',
      'grids/private.xml': grid('<row><c t="str"><v>unlisted</v></c></row>'), 'grids/empty.xml': grid(''),
      'texts/data.xml': '<sst xmlns="' + ns + '"><si><r><t>North</t></r><r><t> &amp; South</t></r>'
        + '<rPh sb="0" eb="2"><t>phonetic</t></rPh></si></sst>',
      'grids/data.xml': grid('<row r="2"><c r="B2" t="s"><v>' + stringIndex + '</v></c><c/><c t="inlineStr"><is><t/></is></c>'
        + '<c r="F2" t="inlineStr"><is><r><t>line&#10;</t></r><r><t>two</t></r></is></c></row>'
        + '<row><c><v>9007199254740993</v></c><c t="b"><v>0</v></c><c>' + formula + '<v>2</v></c>'
        + '<c><f>NOW()</f><v/></c><c t="e"><v>#N/A</v></c>' + extra + '</row>'),
    });
  }
  const filePath = join(directory, 'office.download');
  let bytes = original(), mimeType = mime, route = 'viewer', page, menu, navigations = [], foreign = false, downloaded = false;
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      assert.ok([open, input.url].includes(args.url));
      navigations.push(args.url);
      page = route === 'office' && args.url === open ? office : viewer;
      menu = false;
      downloaded = false;
    } else if (operation === 'click') {
      assert.equal(page, office);
      assert.equal(args.x, 1, 'only open File; never convert the original');
      menu = true;
    } else if (operation === 'download-attachment') {
      assert.equal(page, viewer);
      assert.equal(args.temporaryMimeType, null);
      downloaded = true;
      await writeFile(filePath, bytes, { mode: 0o600 });
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'original', filePath, mimeType,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    } else assert.equal(operation, 'read-text');
    const controls = page === office ? [{ role: 'menuitem', label: menu ? 'Save as Google Sheets' : 'File', x: menu ? 2 : 1, y: 1 }]
      : [{ role: 'button', label: 'Download', x: 3, y: 1 }];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'original', frameId: 'current',
      documentReference: foreign && downloaded ? viewer.replace(id, 'synthetic_foreign') : page ?? viewer,
      title: page === office ? 'Book – Google Sheets' : 'Book.XLSX – Google Drive',
      controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)), nextControlsOffset: null, scanLimited: false };
  });
  const expected = { schemaVersion: 1, state: 'ready', id, url: viewer, representation: 'xlsx_stored_cells',
    scope: 'visible_workbook', omittedHiddenSheets: 1, omittedChartTabs: 1, text: [
      '["Ordered"]', 'B2\t"North & South"', 'D2\t""', 'F2\t"line\\ntwo"', 'A3\t{"number":"9007199254740993"}',
      'B3\tfalse', 'C3\t{"formula":"=A3+1","cached":{"number":"2"}}', 'D3\t{"formula":"=NOW()"}',
      'E3\t{"error":"#N/A"}', '["Empty"]',
    ].join('\n') };
  assert.deepEqual(await run(input), expected);
  route = 'office';
  mimeType = 'application/octet-stream';
  navigations = [];
  assert.deepEqual(await run(input), expected);
  assert.deepEqual(navigations, [open, input.url]);
  route = 'viewer';
  for (const [parameters, code] of [
    [{ type: mime + '.wrong' }, 'EDITORS_EXPORT_UNVERIFIED'], [{ rootType: 'worksheet' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ mode: ' TargetMode="External"' }, 'EDITORS_EXPORT_UNVERIFIED'], [{ stringIndex: '1' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ sharedTarget: 'https://example.invalid/strings.xml' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ extraLink: link('later', 'styles', '/style.xml') }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ sharedTarget: '../../outside.xml' }, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ formula: '<f t="dataTable"/>' }, 'EDITORS_UI_UNSUPPORTED'], [{ formula: '<f t="shared" si="0"/>' }, 'EDITORS_UI_UNSUPPORTED'],
    [{ formula: '<f t="array" ref="C3:D3">A3+1</f>' }, 'EDITORS_UI_UNSUPPORTED'],
    [{ extra: '<c t="str"><v>' + 'x'.repeat(14000) + '</v></c>' }, 'EDITORS_RESULT_TOO_LARGE'],
  ]) {
    bytes = original(parameters);
    assert.equal((await run(input)).code, code);
  }
  // The repository's independently authored SEO workbook uses a default
  // main ContentType and prefixed spreadsheet elements. Keep that real
  // writer layout here without a test dependency on a second provider.
  bytes = original({ defaultType: true, prefix: 'x' });
  assert.deepEqual(await run(input), expected);
  bytes = original({ extra: '<c t="str"><v>_x005F_x0041_</v></c><c t="d"><v>2026-01-02T00:00:00Z</v></c>'
    + '<c t="str"><f>IF(A1=1,&quot;&quot;,&quot;x&quot;)</f><v/></c>' });
  const typed = await run(input);
  assert.ok(typed.text.includes('F3\t"_x0041_"\nG3\t{"date":"2026-01-02T00:00:00Z"}'
    + '\nH3\t' + JSON.stringify({ formula: '=IF(A1=1,"","x")', cached: '' })));
  mimeType = 'application/pdf';
  assert.equal((await run(input)).code, 'EDITORS_UI_UNSUPPORTED');
  foreign = true;
  assert.equal((await run(input)).code, 'EDITORS_TARGET_UNVERIFIED');
});

test('materialized Drive fetch reads original PowerPoint bytes in slide order and preserves native Slides export', async t => {
  const mime = presentationMime;
  const { directory, host, run } = await materializeFetchFixture(t);
  const id = 'synthetic_powerpoint_original';
  const viewer = 'https://drive.google.com/file/d/' + id + '/view';
  const input = { url: viewer + '?resourcekey=0-synthetic' };
  const open = 'https://drive.google.com/open?id=' + id + '&resourcekey=0-synthetic';
  const slideEditor = 'https://docs.google.com/presentation/d/' + id + '/edit';
  const filePath = join(directory, 'office.download');
  let route, page, menu, serial = 0, bytes, mimeType, navigations, clicked, downloads;
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      navigations.push(args.url);
      assert.ok([open, input.url].includes(args.url));
      page = args.url === open && route !== 'viewer' ? slideEditor : viewer;
      menu = 'closed';
    } else if (operation === 'click') {
      assert.equal(page, slideEditor);
      clicked.push(args.x);
      if (args.x === 1 && menu === 'closed') menu = 'file';
      else if (args.x === 2 && menu === 'file' && route === 'native') menu = 'formats';
      else assert.fail('unexpected click on File or the conversion action');
    } else if (operation === 'download-attachment') {
      downloads++;
      assert.equal(args.x, page === viewer ? 4 : 3);
      assert.equal(args.temporaryMimeType, page === viewer ? null : mime);
      await writeFile(filePath, bytes, { mode: 0o600 });
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'original', filePath, mimeType,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    } else assert.equal(operation, 'read-text');
    const control = (label, x, role = 'menuitem') => ({ label, role, x, y: 1 });
    const controls = page === viewer ? [control('Download', 4, 'button')] : menu === 'closed' ? [control('File', 1)]
      : menu === 'file' ? [route === 'office' ? control('Save as Google Slides', 5) : control('Download ►', 2)]
      : [control('Microsoft PowerPoint (.pptx)', 3)];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'original', frameId: String(++serial),
      documentReference: page ?? viewer, title: page === viewer ? 'Deck.PPTX – Google Drive' : 'Deck.PPTX – Google Slides',
      controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)), nextControlsOffset: null, scanLimited: false };
  });
  const fetch = async (target, archive, media) => {
    route = target; bytes = archive; mimeType = media; navigations = []; clicked = []; downloads = 0;
    return run(target === 'office' ? { url: open } : input);
  };
  for (const target of ['viewer', 'office', 'native']) {
    const result = await fetch(target, pptxFixture({ original: target !== 'native' }), target === 'office' ? 'application/octet-stream' : mime);
    assert.deepEqual(result, { state: 'ready', schemaVersion: 1, representation: 'pptx_slide_text', text: 'second & final\n\nfirst',
      ...(target !== 'native' && { id, url: viewer }) });
    assert.equal(downloads, 1);
    assert.deepEqual(navigations, target === 'office' ? [open, input.url] : [open]);
    assert.deepEqual(clicked, target === 'viewer' ? [] : target === 'office' ? [1] : [1, 2]);
  }
  for (const [options, media, code] of [
    [{ type: mime + '.wrong' }, mime, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ rel: officeRel + 'slide' }, mime, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ mode: ' TargetMode="External"' }, 'application/octet-stream', 'EDITORS_EXPORT_UNVERIFIED'],
    [{ externalSlide: true }, mime, 'EDITORS_EXPORT_UNVERIFIED'],
    [{ wrongSlideRoot: true }, mime, 'EDITORS_EXPORT_UNVERIFIED'],
    [{}, 'application/zip', 'EDITORS_UI_UNSUPPORTED'],
    [{ secondText: 'x'.repeat(14_001) }, mime, 'EDITORS_RESULT_TOO_LARGE'],
    [{ secondText: 'x'.repeat(2 * 1024 * 1024) }, mime, 'EDITORS_RESULT_TOO_LARGE'],
  ]) {
    assert.equal((await fetch('viewer', pptxFixture(options), media)).code, code);
    assert.equal(downloads, 1);
  }
});

test('materialized fetch routes only verified editor text and returns untampered file receipts', async t => {
  const { directory, host, run } = await materializeFetchFixture(t, { nativeScratch: false });
  const native = { download_raw_file: true, include_base64: false, raw_export_mime_type: 'text/plain' };
  const raw = { download_raw_file: true, include_base64: false };
  const viewer = 'https://drive.google.com/file/d/synthetic_original_1234/view';
  let browserCalls = 0;
  host.useFixture(() => { browserCalls++; throw new Error('invalid fetch reached browser'); });
  for (const [input, code] of [
    [{ url: folderUrl, ...raw }, 'UI_UNSUPPORTED'],
    [{ url: docUrl, raw_export_mime_type: 'text/plain' }, 'SPEC_INVALID'],
    [{ url: docUrl, download_raw_file: null }, 'SPEC_INVALID'],
    [{ url: docUrl, include_base64: 'false' }, 'SPEC_INVALID'],
    [{ url: viewer, page_token: 'unexpected' }, 'SPEC_INVALID'],
    [{ url: 'https://example.test/drive/folders/synthetic_original_1234' }, 'TARGET_INVALID'],
  ]) {
    const result = await run(input);
    assert.equal(result.code, 'EDITORS_' + code);
    assert.equal(result.outcome, 'not_dispatched');
  }
  assert.equal((await run({ url: docUrl, ...native }, true)).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal(browserCalls, 0);

  let internalDocText = true;
  const doc = await docsFixture(t, { title: 'Native.docx', tabbedTextExport: true, neighbor: 'Other tab', internalText: () => internalDocText });
  host.useFixture(({ operation, args, externalNavigation }) => {
    assert.equal(externalNavigation, false);
    return doc.perform(operation, args);
  });
  assert.equal((await run({ url: docUrl, include_base64: null }, true)).text, 'first marker\nOther tab');
  const resolvedViewer = 'https://drive.google.com/file/d/synthetic_document_1234/view?resourcekey=0-qa';
  const resolvedOpen = 'https://drive.google.com/open?id=synthetic_document_1234&resourcekey=0-qa';
  let redirectToDifferentDoc = false, foreignOwner = false;
  let receipt;
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      assert.equal(args.url, resolvedOpen);
      args = { ...args, url: docUrl };
    }
    let result = await doc.perform(operation, args);
    if (foreignOwner && operation === 'navigate') return { ...result, sessionId: 'foreign-owner' };
    if (redirectToDifferentDoc && operation === 'read-text') {
      return { ...result, documentReference: docUrl.replace('1234', '9999') };
    }
    if (result.documentReference === docUrl) result = { ...result, documentReference: docUrl + '?tab=t.active' };
    if (result.kind === 'trelio.browser-file/v1') receipt = result;
    return result;
  });
  internalDocText = false;
  const exported = await run({ url: resolvedViewer, ...native });
  assert.ok(receipt);
  assert.deepEqual(exported, receipt);
  assert.equal(await readFile(exported.filePath, 'utf8'), 'first marker\nOther tab');
  internalDocText = true;
  for (const url of [resolvedViewer, resolvedOpen]) {
    const text = await run({ url });
    assert.equal(text.text, 'first marker\nOther tab');
    assert.equal(text.documentTabScope, 'all');
  }
  const exportsBeforeRefusal = doc.state().exports;
  redirectToDifferentDoc = true;
  assert.equal((await run({ url: resolvedViewer })).code, 'EDITORS_TARGET_UNVERIFIED');
  redirectToDifferentDoc = false;
  foreignOwner = true;
  assert.equal((await run({ url: resolvedViewer })).code, 'EDITORS_SESSION_CHANGED');
  assert.equal(doc.state().exports, exportsBeforeRefusal);

  const original = { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'original',
    mimeType: 'application/octet-stream', filePath: join(directory, 'original.bin'), sizeBytes: 2,
    sha256: createHash('sha256').update(Buffer.from([0, 255])).digest('hex') };
  let originalDownloads = 0, wrongTarget = false;
  host.useFixture(({ operation, args }) => {
    if (operation === 'download-attachment') {
      assert.equal(args.frameId, 'original-frame');
      originalDownloads++;
      return original;
    }
    assert.ok(['read-text', 'navigate'].includes(operation));
    if (operation === 'navigate') assert.equal(args.url, viewer);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: original.sessionId, frameId: 'original-frame',
      title: 'source.bin – Google Drive', documentReference: wrongTarget ? viewer.replace('1234', '9999') : viewer,
      controls: [{ role: 'button', label: 'Download', x: 4, y: 2 }], nextControlsOffset: null, scanLimited: false };
  });
  assert.deepEqual(await run({ url: viewer, raw_export_mime_type: null, ...raw }, true), original);
  assert.equal(originalDownloads, 1);
  wrongTarget = true;
  assert.equal((await run({ url: viewer, ...raw })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(originalDownloads, 1);

  const cache = join(directory, 'attachments-by-extension');
  await mkdir(cache);
  const filePath = join(cache, '0f23015e-5372-4746-a2a8-88d5a0946215.txt');
  const text = 'Привет 🌍\r\n\tExact';
  const txt = Buffer.from(text);
  const newReceipt = bytes => ({ ...original, filePath, sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'), expiresAt: Date.now() + 60_000 });
  let visibleName = 'source.TXT – Google Диск', afterDownload = false, changeReference = false, downloads = 0;
  let textReceipt = newReceipt(txt);
  host.useFixture(async ({ operation, args, externalNavigation }) => {
    assert.notEqual(externalNavigation, true);
    if (operation === 'download-attachment') {
      assert.equal(args.temporaryMimeType, null);
      assert.equal(args.frameId, 'text-frame');
      afterDownload = true;
      downloads++;
      return textReceipt;
    }
    assert.ok(['read-text', 'navigate'].includes(operation));
    if (operation === 'navigate') assert.equal(args.url, 'https://drive.google.com/open?id=synthetic_original_1234');
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: original.sessionId, frameId: 'text-frame',
      title: visibleName, documentReference: changeReference && afterDownload ? viewer.replace('1234', '9999') : viewer,
      controls: [{ role: 'button', label: 'Download', x: 4, y: 2 }], nextControlsOffset: null, scanLimited: false };
  });
  for (const invalidName of ['source.txt.png – Google Drive', 'Interruption.txt']) {
    visibleName = invalidName;
    assert.equal((await run({ url: viewer })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal(downloads, 0, 'a visible TXT title is needed before download');
  visibleName = 'source.TXT – Google Диск';
  for (const mimeType of ['application/octet-stream', 'text/plain']) {
    textReceipt = { ...newReceipt(txt), mimeType };
    await writeFile(filePath, txt, { mode: 0o600 });
    assert.deepEqual(await run({ url: viewer }, true), {
      schemaVersion: 1, state: 'ready', representation: 'drive_original_text', text,
      id: 'synthetic_original_1234', url: viewer,
    });
    await assert.rejects(readFile(filePath), { code: 'ENOENT' });
  }
  for (const [bytes, options, code] of [
    [Buffer.from([0xf0]), {}, 'EXPORT_UNVERIFIED'],
    [Buffer.from('a\0b'), {}, 'EXPORT_UNVERIFIED'],
    [txt, { mimeType: 'image/png' }, 'UI_UNSUPPORTED'],
    [txt, { sha256: '0'.repeat(64) }, 'EXPORT_UNVERIFIED'],
    [Buffer.from('\n'.repeat(7_000)), {}, 'RESULT_TOO_LARGE'],
  ]) {
    textReceipt = { ...newReceipt(bytes), ...options };
    await writeFile(filePath, bytes, { mode: 0o600 });
    assert.equal((await run({ url: viewer })).code, 'EDITORS_' + code);
  }
  changeReference = true;
  afterDownload = false;
  const stale = await run({ url: viewer });
  assert.equal(stale.code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(downloads, 8, 'each eligible fetch used one download');

  const slides = 'https://docs.google.com/presentation/d/synthetic_deck_1234/edit';
  const slideExport = fixtureArchive({
    'ppt/presentation.xml': '<p:presentation><p:sldId r:id="r1"/></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Type="urn:test/slide" Target="slides/slide1.xml"/></Relationships>',
    'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>First slide</a:t></a:r></a:p></p:sld>',
  });
  const pptx = { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'slides', filePath: join(directory, 'fixture.pptx'),
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    sizeBytes: slideExport.length, sha256: createHash('sha256').update(slideExport).digest('hex'), expiresAt: Date.now() + 60_000 };
  await writeFile(pptx.filePath, slideExport, { mode: 0o600 });
  let stage = 0, unavailable = false, slideNavigation;
  host.useFixture(({ operation, args }) => {
    if (operation === 'navigate') { slideNavigation = args.url; stage = 0; }
    if (operation === 'click') stage++;
    if (operation === 'download-attachment') return unavailable
      ? { state: 'error', sessionId: 'slides', reason: 'attachment_unsupported' } : pptx;
    const label = ['File', 'Download', 'Microsoft PowerPoint (.pptx)'][stage];
    return { state: 'ready', sessionId: 'slides', title: 'Sample – Google Slides', documentReference: slides,
      text: 'Visible editor chrome', frameId: 'slide-frame', nextControlsOffset: null, scanLimited: false,
      controls: !args.controlQuery || label.toLowerCase().includes(args.controlQuery.toLowerCase())
        ? [{ label, role: 'menuitem', x: stage + 1, y: 1 }] : [] };
  });
  assert.equal((await run({ url: slides })).text, 'First slide');
  assert.equal(slideNavigation, slides);
  assert.equal((await run({ url: 'https://drive.google.com/file/d/synthetic_deck_1234/view' })).text, 'First slide');
  assert.equal(slideNavigation, 'https://drive.google.com/open?id=synthetic_deck_1234');
  unavailable = true;
  assert.equal((await run({ url: slides })).code, 'EDITORS_EXPORT_UNAVAILABLE');
  assert.equal((await run({ url: slides }, false, 'read-presentation')).representation, 'visible_presentation_page');
  unavailable = false;
  assert.deepEqual(await run({ url: slides + '#slide=id.g123', ...raw }), pptx);
  assert.equal(slideNavigation, slides + '#slide=id.g123');
  const inlinePresentation = await run({ url: slides, download_raw_file: true, raw_export_mime_type: null });
  assert.equal(inlinePresentation.mimeType, pptx.mimeType);
  assert.deepEqual(Buffer.from(inlinePresentation.dataBase64, 'base64'), slideExport);
  assert.equal((await run({ url: slides, ...raw }, true)).code, 'EDITORS_GUEST_READ_ONLY');
});

test('materialized raw fetch releases a whole verified inline download within the tool envelope', async t => {
  const { directory, host, run } = await materializeFetchFixture(t);
  const id = 'a'.repeat(180);
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const cache = join(directory, 'opaque-attachments');
  await mkdir(cache);
  const filePath = join(cache, '0f23015e-5372-4746-a2a8-88d5a0946215.bin');
  const inline = { url: viewer, download_raw_file: true };
  const mimeType = 'application/octet-stream';
  let downloads = 0, wrongTarget = false, receipt;
  const setBytes = async (size, overrides = {}) => {
    const bytes = Buffer.alloc(size, 0xab);
    await writeFile(filePath, bytes, { mode: 0o600 });
    receipt = { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'original', filePath, mimeType,
      sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex'),
      ...overrides };
    return bytes;
  };
  host.useFixture(({ operation, args }) => {
    if (operation === 'download-attachment') {
      assert.equal(args.temporaryMimeType, null);
      assert.equal(args.frameId, 'native-source');
      downloads++;
      return receipt;
    }
    assert.ok(['read-text', 'navigate'].includes(operation));
    if (operation === 'navigate') assert.equal(args.url, viewer);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'original', frameId: 'native-source',
      title: 'source.bin – Google Drive', documentReference: wrongTarget ? viewer.replace(id, 'synthetic_other_file') : viewer,
      controls: [{ role: 'button', label: 'Download', x: 4, y: 2 }], nextControlsOffset: null, scanLimited: false };
  });
  for (const [options, size] of [[{}, 28 * 1024], [{ include_base64: true }, 17], [{ include_base64: null }, 0]]) {
    const bytes = await setBytes(size);
    const result = await run({ ...inline, ...options }, true);
    assert.deepEqual(result, { schemaVersion: 1, state: 'ready', representation: 'raw_file_base64',
      id, mimeType, sizeBytes: size, sha256: receipt.sha256, dataBase64: bytes.toString('base64') });
    const stdout = JSON.stringify(result) + '\n';
    const envelope = { content: [{ type: 'text', text: JSON.stringify({ operation: 'skill_run', stdout }) }] };
    assert.ok(Buffer.byteLength(JSON.stringify(envelope)) < 40_000);
    await assert.rejects(readFile(filePath), { code: 'ENOENT' });
  }
  for (const [size, overrides, code] of [
    [28 * 1024 + 1, {}, 'RESULT_TOO_LARGE'],
    [4, { sha256: '0'.repeat(64) }, 'EXPORT_UNVERIFIED'],
    [4, { sizeBytes: 3 }, 'EXPORT_UNVERIFIED'],
    [4, { sessionId: 'another' }, 'SESSION_CHANGED'],
    [4, { expiresAt: Date.now() - 60_000 }, 'EXPORT_UNVERIFIED'],
  ]) {
    await setBytes(size, overrides);
    const result = await run(inline);
    assert.equal(result.code, 'EDITORS_' + code);
    assert.ok(!JSON.stringify(result).includes(filePath));
    assert.ok(!Object.hasOwn(result, 'dataBase64'));
  }
  wrongTarget = true;
  assert.equal((await run(inline)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(downloads, 8, 'an unverified browser frame never starts a download');

  const native = { download_raw_file: true, raw_export_mime_type: 'text/plain' };
  const nativeViewer = 'https://drive.google.com/file/d/synthetic_document_1234/view';
  const doc = await docsFixture(t, { tabbedTextExport: true, neighbor: 'Other tab', internalText: true });
  host.useFixture(({ operation, args }) => {
    if (operation !== 'navigate') return doc.perform(operation, args);
    assert.equal(args.url, 'https://drive.google.com/open?id=synthetic_document_1234');
    return doc.perform(operation, { ...args, url: docUrl });
  });
  const exported = await run({ url: nativeViewer, ...native });
  assert.equal(exported.id, 'synthetic_document_1234');
  assert.equal(exported.mimeType, 'text/plain');
  assert.deepEqual(Buffer.from(exported.dataBase64, 'base64'), Buffer.from('first marker\nOther tab'));
  assert.equal((await run({ url: nativeViewer, ...native }, true)).code, 'EDITORS_GUEST_READ_ONLY');

  host.useFixture(({ operation, args }) => {
    assert.ok(['navigate', 'read-text'].includes(operation), 'no print settings or download may be opened');
    if (operation === 'navigate') assert.equal(args.url, sheetUrl);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'sheets', documentReference: sheetUrl,
      title: 'Example – Google Sheets', controls: [], text: '' };
  });
  assert.equal((await run({ url: sheetUrl, ...native, raw_export_mime_type: 'application/pdf' })).code, 'EDITORS_HOST_UPGRADE_REQUIRED');

  const old = await materializeFetchFixture(t, { driveScratch: false, nativeScratch: false });
  let reads = 0;
  old.host.useFixture(() => { reads++; throw new Error('an old host may not create an inline attachment'); });
  for (const requested of [inline, { url: docUrl, ...native }]) {
    assert.equal((await old.run(requested)).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  }
  assert.equal(reads, 0);
  old.host.useFixture(({ operation, args }) => {
    assert.ok(['navigate', 'read-text'].includes(operation), 'a TXT read without a temporary host receipt must stop before downloading');
    if (operation === 'navigate') assert.equal(args.url, 'https://drive.google.com/open?id=' + id);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'native', documentReference: viewer,
      title: 'Source.txt – Google Drive' };
  });
  assert.equal((await old.run({ url: viewer })).code, 'EDITORS_HOST_UPGRADE_REQUIRED');
});

test('materialized Sheets fetch binds an exact native gid or returns the visible workbook as A1 text', async t => {
  const { directory, host, run } = await materializeFetchFixture(t);
  const id = 'synthetic_sheet_1234', book = sheetUrl.split('#')[0];
  const tabs = [
    { name: 'Sales', gid: '77', cells: '<row r="2"><c r="B2" t="inlineStr"><is><t>North&#10;West</t></is></c>'
      + '<c r="D2"><v>0</v></c></row><row r="7"><c r="C7" t="inlineStr"><is><t/></is></c></row>' },
    { name: 'Private tab', state: 'hidden', gid: '51', cells: '<row r="1"><c r="A1"><v>111</v></c></row>' },
    { name: 'Notes', gid: '31', cells: '<row r="5"><c r="A5" t="b"><v>0</v></c>'
      + '<c r="F5" t="str"><f>CONCAT(A1,B1)</f><v>cached</v></c></row>' },
    { name: 'Very private tab', state: 'veryHidden', gid: '907', cells: '<row r="1"><c r="A1"><v>222</v></c></row>' },
    { name: 'Empty', gid: '0', cells: '' },
    { name: 'Chart', gid: '9', chart: true, cells: '' },
  ];
  const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const filePath = join(directory, 'fixture.xlsx');
  const xlsx = () => fixtureArchive({
    'xl/workbook.xml': '<workbook><sheets>' + tabs.map(({ name, state }, i) =>
      `<sheet name="${name}" sheetId="${i + 1}" r:id="r${i}"${state ? ` state="${state}"` : ''}/>`).join('')
      + '</sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships>' + tabs.map(({ chart }, i) => {
      const part = chart ? 'chartsheet' : 'worksheet';
      return `<Relationship Id="r${i}" Type="ooxml/${part}" Target="${part}s/sheet${i + 1}.xml"/>`;
    }).join('') + '</Relationships>',
    ...Object.fromEntries(tabs.map(({ cells, chart }, i) => chart
      ? [`xl/chartsheets/sheet${i + 1}.xml`, '<chartsheet/>']
      : [`xl/worksheets/sheet${i + 1}.xml`, `<worksheet><sheetData>${cells}</sheetData></worksheet>`])),
  });
  let downloads = 0, active, clicks, forceGid, afterExport, raw = false, navigated;
  host.useFixture(async ({ operation, args, externalNavigation }) => {
    assert.notEqual(externalNavigation, true);
    if (operation === 'navigate') {
      navigated = args.url;
      active = forceGid ?? new URLSearchParams(new URL(args.url).hash.slice(1)).get('gid') ?? '31';
      clicks = 0;
    }
    if (operation === 'click') {
      assert.equal(args.x, clicks + 1, 'only the File and Download menu are clicked');
      clicks++;
    }
    if (operation === 'download-attachment') {
      assert.equal(clicks, 2);
      assert.equal(args.temporaryMimeType, raw ? undefined : mimeType);
      const bytes = xlsx();
      await writeFile(filePath, bytes, { mode: 0o600 });
      if (afterExport) active = afterExport;
      clicks = 0;
      downloads++;
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'native', filePath, mimeType,
        sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
    }
    const label = ['File', 'Download', 'Microsoft Excel (.xlsx)'][clicks];
    const controls = label.toLowerCase().includes(args.controlQuery?.toLowerCase() ?? '')
      ? [{ label, role: 'menuitem', x: clicks + 1, y: 1 }] : [];
    if (!args.controlQuery) {
      const current = tabs.find(tab => tab.gid === active && !tab.state);
      if (current) controls.push({ label: current.name, role: 'option', selected: true, x: 10, y: 1 });
    }
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'native', title: 'Book – Google Sheets',
      documentReference: book + '#gid=' + active, frameId: 'frame', controls, nextControlsOffset: null, scanLimited: false };
  });
  const exact = book + '?gid=77&resourcekey=0-qa#range=B2:D7';
  const read = url => run({ url }, true);
  const expected = { schemaVersion: 1, state: 'ready', id, representation: 'xlsx_cell_values', textFormat: 'a1_json_value_lines' };
  assert.deepEqual(await read(exact), { ...expected, scope: 'sheet', url: book + '#gid=77', gid: '77', sheet: 'Sales',
    text: '["Sales"]\nB2\t"North\\nWest"\nD2\t0\nC7\t""' });
  assert.equal(navigated, book + '?resourcekey=0-qa#gid=77');
  assert.deepEqual(await read(book + '#gid=0'), { ...expected, scope: 'sheet', url: book + '#gid=0', gid: '0', sheet: 'Empty',
    text: '["Empty"]' });
  const workbook = await read(book);
  assert.deepEqual(workbook, { ...expected, scope: 'visible_workbook', url: book, omittedHiddenSheets: 2, omittedChartTabs: 1,
    text: '["Sales"]\nB2\t"North\\nWest"\nD2\t0\nC7\t""\n["Notes"]\nA5\tfalse\nF5\t"cached"\n["Empty"]' });
  assert.equal(downloads, 3, 'each successful read uses one native workbook download');

  forceGid = '31';
  assert.equal((await read(exact)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(downloads, 3);
  forceGid = undefined;
  afterExport = '31';
  assert.equal((await read(exact)).code, 'EDITORS_TARGET_UNVERIFIED');
  afterExport = undefined;
  assert.equal((await read(book + '#gid=9')).code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal((await read(book + '#gid=51')).code, 'EDITORS_UI_UNSUPPORTED');
  assert.equal((await read(book + '?gid=77#gid=31')).code, 'EDITORS_TARGET_INVALID');
  assert.equal(downloads, 6);

  // The redirect selected gid 31. The generic Drive link still requests
  // every visible grid tab, just as a bare editor link does.
  assert.deepEqual(await run({ url: `https://drive.google.com/file/d/${id}/view?resourcekey=0-qa` }), workbook);
  assert.equal(navigated, `https://drive.google.com/open?id=${id}&resourcekey=0-qa`);
  assert.equal(active, '31');
  assert.equal(downloads, 7);

  for (const tab of tabs.slice(2)) tab.state = 'hidden';
  assert.equal((await read(book + '#gid=77')).gid, '77');
  assert.equal((await read(book + '#gid=51')).code, 'EDITORS_TARGET_UNVERIFIED');

  tabs[0].cells = '<row r="1"><c r="A1"><f>TEST()</f></c></row>';
  assert.equal((await read(book)).code, 'EDITORS_EXPORT_UNVERIFIED');
  tabs[0].cells = '<row r="1"><c r="A1" t="inlineStr"><is><t>' + '"'.repeat(7_000) + '</t></is></c></row>';
  const oversized = await read(book);
  assert.equal(oversized.code, 'EDITORS_RESULT_TOO_LARGE');
  assert.ok(!Object.hasOwn(oversized, 'text'));

  raw = true;
  const receipt = await run({ url: book, download_raw_file: true, include_base64: false, raw_export_mime_type: mimeType });
  assert.equal(receipt.kind, 'trelio.browser-file/v1');
  assert.equal(receipt.mimeType, mimeType);
  assert.equal(receipt.sha256, createHash('sha256').update(await readFile(filePath)).digest('hex'));
  const defaultReceipt = await run({ url: exact, download_raw_file: true, include_base64: false });
  assert.equal(defaultReceipt.mimeType, mimeType);
  assert.deepEqual(await readFile(defaultReceipt.filePath), xlsx());
  assert.equal(navigated, book + '?resourcekey=0-qa#gid=77&range=B2%3AD7');
});

test('a stale baseline export is read again in the same editor without replacing twice', async t => {
  const fake = await docsFixture(t, { staleFirstReadback: true, openedReference: docUrl });
  const spec = parseWorkflow('replace-document-text', JSON.stringify(docSpec));
  assert.equal((await executeWorkflow('replace-document-text', spec, fake.perform)).outcome, 'verified');
  assert.deepEqual(fake.state(), { document: 'second marker', writes: 1, navigations: 0, exports: 3 });
});

test('a direct read discovers the title and reads only the requested document', async t => {
  const fake = await docsFixture(t);
  const read = parseWorkflow('read-document', JSON.stringify({ url: docUrl }));
  assert.deepEqual(await executeWorkflow('read-document', read, fake.perform),
    { text: 'first marker', representation: 'plain_text_export' });
  assert.deepEqual(fake.state(), { document: 'first marker', writes: 0, navigations: 1, exports: 1 });
});

test('direct reads distinguish Google access denial from a browser failure without taking action', async () => {
  const spec = parseWorkflow('read-document', JSON.stringify({ url: docUrl }));
  for (const [reply, expected] of [
    [{ state: 'error', reason: 'http_document_failure', origin: 'https://docs.google.com', httpStatus: 403 }, 'EDITORS_DOCUMENT_ACCESS_REQUIRED'],
    [{ state: 'error', reason: 'http_document_failure', origin: 'https://docs.google.com', httpStatus: 500 }, 'EDITORS_BROWSER_UNAVAILABLE'],
    [{ state: 'ready', kind: 'trelio.browser-text/v1', title: 'Sign in - Google Accounts' }, 'EDITORS_DOCUMENT_ACCESS_REQUIRED'],
    [{ state: 'ready', kind: 'trelio.browser-text/v1', title: 'Google Документы: вход в систему' }, 'EDITORS_DOCUMENT_ACCESS_REQUIRED'],
    [{ state: 'ready', kind: 'trelio.browser-text/v1', title: 'Google Диск: вход в систему' }, 'EDITORS_DOCUMENT_ACCESS_REQUIRED'],
    [{ state: 'error', reason: 'document_blocked' }, 'EDITORS_DOCUMENT_BLOCKED'],
  ]) {
    const calls = [];
    await assert.rejects(executeWorkflow('read-document', spec, async op => {
      calls.push(op);
      return reply;
    }), error => {
      assert.equal(error.code, expected);
      assert.equal(error.outcome, 'not_dispatched');
      if (reply.httpStatus) assert.deepEqual(error.browser, {
        operation: 'navigate', reason: 'http_document_failure', httpStatus: reply.httpStatus,
      });
      return true;
    });
    assert.deepEqual(calls, ['navigate']);
  }
});

test('the real CLI reports the failing browser operation after opening the exact document', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'editors-failure-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const host = join(directory, 'host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE']
    .map(name => visualHostMarker(name));
  const frame = {
    kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private-session-canary', title: 'Fixture - Google Docs',
    documentReference: docUrl, frameId: 'private-frame-canary', text: 'private-document-canary',
    scanLimited: false, nextControlsOffset: null,
  };
  await writeFile(host, markers.join('\n') + `
    const frame = ${JSON.stringify(frame)};
    let menu = 0;
    export function runVisualSession({ operation }) {
      const mode = process.env.EDITORS_FIXTURE_MODE;
      if (operation === 'navigate') return mode === 'wait' ? { state: 'preparing', reason: 'none' } : frame;
      if (operation === 'wait') return { state: 'error', reason: 'bootstrap_failed',
        diagnostic: { stage: 'worker_spawn', code: 'browser_spawn_failed', causeCode: 'EACCES' } };
      if (operation === 'click') { menu += 1; return frame; }
      if (operation === 'read-text') {
        if (menu === 1 && mode === 'observation') {
          return { state: 'error', reason: 'stale_frame', sessionId: frame.sessionId };
        }
        return { ...frame, controls: [{ role: 'menuitem', label: ['File', 'Download', 'Plain text (.txt)'][menu], x: 8, y: 9 }] };
      }
      if (operation === 'download-attachment') return { state: 'error', reason: 'navigation_blocked',
        attachmentDiagnostic: { stage: 'redirect', code: 'origin_not_allowed', originSha256: 'private-origin-canary' },
        url: 'https://private-url-canary.invalid', filePath: '/private-path-canary', text: frame.text, sessionId: frame.sessionId };
      throw Error('unexpected fixture operation');
    }
  `);
  const cli = fileURLToPath(new URL('../scripts/trelio-google-editors.mjs', import.meta.url));
  for (const [mode, stage, browser] of [
    ['download', 'document_read', { operation: 'download-attachment', reason: 'navigation_blocked',
      detail: { stage: 'redirect', code: 'origin_not_allowed' } }],
    ['observation', 'document_read', { operation: 'read-text', reason: 'stale_frame' }],
    ['wait', 'document_navigation', { operation: 'wait', reason: 'bootstrap_failed',
      detail: { stage: 'worker_spawn', code: 'browser_spawn_failed', causeCode: 'EACCES' } }],
  ]) {
    const result = spawnSync(process.execPath, [cli, 'read-document', '--spec', JSON.stringify({ url: docUrl })], {
      env: { ...process.env, TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(host).href,
        TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1', EDITORS_FIXTURE_MODE: mode },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      schemaVersion: 1, state: 'error', code: 'EDITORS_BROWSER_UNAVAILABLE', outcome: 'not_dispatched', stage, browser,
    });
    assert.doesNotMatch(result.stdout, /private-|synthetic_document_1234/u);
  }
});

test('guest routing rejects account-only operations before loading the browser', async () => {
  const env = { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' };
  for (const argv of [['setup'], ['open-manual', '--url', docUrl], ['navigate', '--url', docUrl],
    ['replace-document-text', '--spec', JSON.stringify(docSpec)]]) {
    assert.equal((await runEditors(argv, env)).code, 'EDITORS_GUEST_READ_ONLY');
  }
});

test('the published package declares a guest browser and the catalogue makes its account optional', async () => {
  const release = JSON.parse(await readFile(new URL('../release.json', import.meta.url), 'utf8'));
  const requirements = JSON.parse(await readFile(new URL('../catalog-requirements.json', import.meta.url), 'utf8'));
  const marker = release.runtime.files.find(file => file.path === 'trelio-visual-guest-profile.json');
  assert.deepEqual(JSON.parse(await readFile(new URL('../' + marker.source, import.meta.url), 'utf8')), { schemaVersion: 1 });
  assert.equal(requirements.personalAccount, 'optional');
});

test('replacement keeps the already verified file and tab open but navigates from a different tab', async (t) => {
  const targetReference = docUrl + '?tab=t.0';
  const spec = parseWorkflow('replace-document-text', JSON.stringify({ ...docSpec, url: targetReference }));
  for (const [openedReference, expectedNavigations] of [[targetReference, 0], [docUrl + '?tab=t.other', 1]]) {
    const fake = await docsFixture(t, { openedReference, targetReference });
    // A replacement on the exact open editor must succeed without dispatching
    // a reload, even if another top-level navigation would be refused.
    const perform = (operation, args) => {
      if (expectedNavigations === 0) assert.notEqual(operation, 'navigate');
      return fake.perform(operation, args);
    };
    assert.equal((await executeWorkflow('replace-document-text', spec, perform)).outcome, 'verified');
    assert.deepEqual(fake.state(), { document: 'second marker', writes: 1, navigations: expectedNavigations, exports: 2 });
  }
  const wrongTitle = await docsFixture(t, { openedReference: targetReference, title: 'Another file' });
  await assert.rejects(executeWorkflow('replace-document-text', spec, wrongTitle.perform),
    error => error.code === 'EDITORS_TARGET_UNVERIFIED' && error.outcome === 'not_dispatched');
  assert.equal(wrongTitle.state().writes, 0);
  assert.equal(wrongTitle.state().navigations, 0);
});

test('browser refusals keep their before-write stage and never launch a second route', async (t) => {
  const spec = parseWorkflow('replace-document-text', JSON.stringify(docSpec));
  const observed = [];
  await assert.rejects(executeWorkflow('replace-document-text', spec, async operation => {
    observed.push(operation);
    return { state: 'error', reason: 'document_blocked' };
  }), error => error.code === 'EDITORS_DOCUMENT_BLOCKED' && error.stage === 'document_observation'
    && error.outcome === 'not_dispatched');
  assert.deepEqual(observed, ['read-text']);
  const fake = await docsFixture(t, { openedReference: docUrl, blockedExport: true });
  await assert.rejects(executeWorkflow('replace-document-text', spec, fake.perform),
    error => error.code === 'EDITORS_DOCUMENT_BLOCKED' && error.stage === 'baseline_export'
      && error.outcome === 'not_dispatched');
  assert.deepEqual(fake.state(), { document: 'first marker', writes: 0, navigations: 0, exports: 0 });
});

test('a lost Replace response can be verified but cannot trigger another Replace', async (t) => {
  for (const persistWrite of [true, false]) {
    const fake = await docsFixture(t, { errorAfterClick: true, persistWrite });
    const attempt = executeWorkflow('replace-document-text', parseWorkflow('replace-document-text', JSON.stringify(docSpec)), fake.perform);
    if (persistWrite) assert.equal((await attempt).outcome, 'verified');
    else await assert.rejects(attempt, error => error.code === 'EDITORS_ACTION_UNKNOWN' && error.outcome === 'unknown');
    assert.equal(fake.state().writes, 1);
    assert.equal(fake.state().navigations, 1);
    assert.equal(fake.state().exports, persistWrite ? 2 : 5);
  }
});

test('a concurrent unrelated edit does not verify merely because the replacement appears', async (t) => {
  const fake = await docsFixture(t, { unexpectedEdit: '\nConcurrent edit' });
  await assert.rejects(executeWorkflow('replace-document-text', parseWorkflow('replace-document-text', JSON.stringify(docSpec)), fake.perform),
    error => error.code === 'EDITORS_ACTION_UNKNOWN' && error.outcome === 'unknown');
  assert.equal(fake.state().writes, 1);
  assert.equal(fake.state().exports, 2, 'never resample a version other than the baseline or intended result');
});

test('ambiguous matches, wrong document and an unchecked input are read-only refusals', async (t) => {
  for (const [options, code] of [
    [{ initial: 'first marker first marker' }, 'EDITORS_TARGET_AMBIGUOUS'],
    [{ title: 'Another file' }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ fieldMismatch: true }, 'EDITORS_FIND_UNVERIFIED'],
  ]) {
    const fake = await docsFixture(t, options);
    await assert.rejects(executeWorkflow('replace-document-text', parseWorkflow('replace-document-text', JSON.stringify(docSpec)), fake.perform),
      error => error.code === code && error.outcome === 'not_dispatched');
    assert.equal(fake.state().writes, 0);
  }
});


test('a retired initial editor observation reads the same session without sending navigation again', async (t) => {
  const fake = await docsFixture(t);
  const calls = [];
  let retired = false;
  const value = await executeWorkflow('replace-document-text', parseWorkflow('replace-document-text', JSON.stringify(docSpec)), async (op, args) => {
    calls.push(op);
    const result = await fake.perform(op, args);
    if (!retired && op === 'navigate') {
      retired = true;
      return { state: 'error', reason: 'stale_frame', sessionId: result.sessionId };
    }
    return result;
  });
  assert.equal(value.outcome, 'verified');
  assert.deepEqual(calls.slice(0, 3), ['read-text', 'navigate', 'read-text']);
  assert.deepEqual(fake.state(), { document: 'second marker', writes: 1, navigations: 1, exports: 2 });
});

test('a retired read checks the fresh file, session and browser refusal before any input', async () => {
  const spec = parseWorkflow('replace-document-text', JSON.stringify(docSpec));
  const stale = { state: 'error', reason: 'stale_frame', sessionId: 'fixture-session' };
  const ready = { state: 'ready', kind: 'trelio.browser-text/v1', documentReference: docUrl, title: 'Fixture - Google Docs', sessionId: stale.sessionId };
  for (const [next, code] of [
    [stale, 'EDITORS_BROWSER_UNAVAILABLE'],
    [{ ...ready, sessionId: 'different-session' }, 'EDITORS_SESSION_CHANGED'],
    [{ ...ready, title: 'Wrong file - Google Docs' }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ ...stale, reason: 'document_blocked' }, 'EDITORS_DOCUMENT_BLOCKED'],
    [{ ...stale, reason: 'session_closed' }, 'EDITORS_BROWSER_UNAVAILABLE'],
  ]) {
    const calls = [];
    await assert.rejects(executeWorkflow('replace-document-text', spec, async op => {
      calls.push(op);
      return calls.length === 1 ? stale : next;
    }), error => error.code === code && error.outcome === 'not_dispatched');
    assert.deepEqual(calls, ['read-text', 'read-text']);
  }
});

test('a stale response on a Replace click never sends the click again', async (t) => {
  const fake = await docsFixture(t, { errorAfterClick: true, persistWrite: false, openedReference: docUrl });
  const spec = parseWorkflow('replace-document-text', JSON.stringify(docSpec));
  await assert.rejects(executeWorkflow('replace-document-text', spec, async (op, args) => {
    const r = await fake.perform(op, args);
    return op === 'click' && r.reason === 'browser_process_lost' ? { state: 'error', reason: 'stale_frame', sessionId: 'fixture-session' } : r;
  }), error => error.code === 'EDITORS_ACTION_UNKNOWN' && error.outcome === 'unknown');
  assert.equal(fake.state().writes, 1);
  assert.equal(fake.state().navigations, 0);
});


test('a cold startup with an older host status must verify the same live browser and exact editor', async () => {
  const spec = parseWorkflow('inspect-file', JSON.stringify({ url: docUrl, title: 'Fixture' }));
  const ready = { state: 'ready', sessionId: 'cold-owner', kind: 'trelio.browser-text/v1', title: 'Fixture - Google Docs', documentReference: docUrl };
  for (const [observation, refusal] of [
    [ready, null],
    [{ ...ready, sessionId: 'foreign-owner' }, 'EDITORS_SESSION_CHANGED'],
    [{ ...ready, documentReference: docUrl.replace('1234', '4321') }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ state: 'error', reason: 'document_blocked', sessionId: 'cold-owner' }, 'EDITORS_DOCUMENT_BLOCKED'],
  ]) {
    const calls = [];
    const read = executeWorkflow('inspect-file', spec, async (op, args) => {
      calls.push(op);
      if (op === 'navigate') {
        assert.equal(args.url, docUrl);
        return { state: 'preparing' };
      }
      assert.ok(calls.length <= 3, 'never wait again or dispatch another navigation');
      if (op === 'wait') return { state: 'saved_unverified', sessionId: 'cold-owner' };
      return observation;
    });
    if (refusal) await assert.rejects(read, error => error.code === refusal && error.outcome === 'not_dispatched');
    else assert.equal((await read).url, docUrl);
    assert.deepEqual(calls, ['navigate', 'wait', 'read-text']);
  }
});

test('a preparing browser acknowledges a single navigation before the first inspection', async () => {
  const calls = [];
  const spec = parseWorkflow('inspect-file', JSON.stringify({ url: docUrl, title: 'Fixture' }));
  const status = { state: 'ready', sessionId: 'cold-owner', kind: 'trelio.browser-text/v1', title: 'Fixture - Google Docs', documentReference: docUrl };
  const value = await executeWorkflow('inspect-file', spec, async (operation, args) => {
    calls.push(operation);
    if (operation === 'navigate') {
      assert.equal(args.url, docUrl);
      return { state: 'preparing' };
    }
    return status;
  });
  assert.deepEqual(calls, ['navigate', 'wait', 'read-text']);
  assert.equal(value.url, docUrl);
});

test('rename and create use the protected title field, verify saved state and reopen the exact result', async (t) => {
  for (const [name, input] of [
    ['rename-file', { url: docUrl, newTitle: 'New title' }],
    ['create-document', { title: 'New title' }],
    ['create-file', { mime_type: 'application/vnd.google-apps.document', title: 'New title', parent_folder_id: null }],
  ]) {
    const fake = await docsFixture(t, { createPage: name !== 'rename-file' });
    const { spec } = parseCommand([name, '--spec', JSON.stringify(input)]);
    const output = await executeWorkflow(name, spec, fake.perform);
    assert.deepEqual(output, { outcome: 'verified', title: 'New title', url: docUrl,
      ...(name === 'create-file' ? { id: 'synthetic_document_1234', kind: 'document' } : {}) });
    assert.equal(fake.currentTitle(), 'New title');
    assert.equal(fake.state().navigations, 2);
  }
});

test('copy verifies the My Drive destination and refuses inherited sharing without committing', async (t) => {
  const command = 'copy-document';
  const url = docUrl + '?tab=t.0';
  const spec = parseWorkflow(command, JSON.stringify({ url, newTitle: 'My copy' }));
  const allowed = await docsFixture(t, { targetReference: url });
  const refused = await docsFixture(t, { targetReference: url, copyWithSharing: true });
  const nested = await docsFixture(t, { targetReference: url, copyFolder: 'Source folder' });
  assert.deepEqual(await executeWorkflow(command, spec, allowed.perform), {
    outcome: 'verified', title: 'My copy', url: docUrl.replace('document_1234', 'document_9876'),
  });
  await assert.rejects(executeWorkflow(command, spec, refused.perform), error =>
    error.code === 'EDITORS_UI_UNSUPPORTED' && error.outcome === 'not_dispatched');
  await assert.rejects(executeWorkflow(command, spec, nested.perform), error =>
    error.code === 'EDITORS_UI_UNSUPPORTED' && error.outcome === 'not_dispatched');
  assert.equal(allowed.copyCount(), 1);
  assert.equal(refused.copyCount(), 0);
  assert.equal(nested.copyCount(), 0);
});

test('adding a sheet verifies its new gid and never repeats the creation click', async () => {
  const newUrl = sheetUrl.replace('#gid=0', '#gid=5');
  const calls = [];
  let address = sheetUrl, frameId = 0, created = false, tabReads = 0;
  const perform = async (op, args) => {
    const base = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'fixture-session',
      title: 'Fixture - Google Sheets', scanLimited: false, nextControlsOffset: null };
    if (op === 'navigate') {
      calls.push(args.url === sheetUrl ? 'open old' : 'open new');
      address = args.url;
      return base;
    }
    if (op === 'click') {
      assert.equal(args.frameId, String(frameId));
      assert.equal(args.x, 0);
      calls.push('add');
      created = true;
      return { ...base, state: 'error', reason: 'browser_process_lost' };
    }
    // First the new tab renders while the URL still points to the old gid.
    if (created && ++tabReads > 2) address = newUrl;
    const controls = [{ label: 'Add sheet', role: 'button', x: 0, y: 1 },
      { label: 'Document status: Saved to Drive', role: 'button', x: 1, y: 1 },
      { label: 'Список Масштаб. Выбран пункт 100%.', role: 'combobox', x: 2, y: 1 },
      { label: 'Список Шрифт. Выбран пункт По умолчанию (Arial).', role: 'option', selected: true, x: 3, y: 1 },
      { label: 'Список Размер шрифта. Выбран пункт 10.', role: 'combobox', x: 4, y: 1 }];
    return { ...base, documentReference: address, frameId: String(++frameId),
      text: created && tabReads > 1 ? 'Лист1\nЛист2' : 'Лист1',
      controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())) };
  };
  const spec = parseWorkflow('add-sheet', JSON.stringify({ url: sheetUrl, title: 'Fixture' }));
  // The font is the only selected option. The tab names in the page text
  // have no selection state, so neither the option nor text identifies a gid.
  assert.deepEqual(await executeWorkflow('add-sheet', spec, perform),
    { outcome: 'verified', sheet: null, url: newUrl });
  assert.deepEqual(calls, ['open old', 'add', 'open new']);
});

const presentationUrl = 'https://docs.google.com/presentation/d/synthetic_deck_1234/edit';
const folderUrl = 'https://drive.google.com/drive/folders/synthetic_folder_1234';
const parser = (name, spec) => parseWorkflow(name, JSON.stringify(spec));

test('editor creation by native MIME requires the new ID in the exact Drive folder', async t => {
  const title = 'Shared title';
  const wrongUrl = docUrl.replace('document_1234', 'different_document_1234');
  const indexedFolder = folderUrl.replace('/drive/folders/', '/drive/u/0/folders/');
  for (const [legacy, mime, kind, app, blank, url] of [
    ['create-document', 'document', 'document', 'Google Docs', 'Blank document', docUrl],
    ['create-spreadsheet', 'spreadsheet', 'spreadsheets', 'Google Sheets', 'Blank spreadsheet', sheetUrl],
    ['create-presentation', 'presentation', 'presentation', 'Google Slides', 'Blank presentation', presentationUrl],
  ]) await t.test(kind, async () => {
    const command = 'create-file';
    const request = { title, mime_type: 'application/vnd.google-apps.' + mime, parent_folder_id: 'synthetic_folder_1234' };
    const { spec } = parseCommand([command, '--spec', JSON.stringify(request)]);
    assert.deepEqual(spec, parser(legacy, { title, folderUrl }));
    assert.equal(spec.folder.url, folderUrl);
    for (const placed of [true, false]) {
      let page = 'folder', currentTitle = 'Untitled', frameId, serial = 0, selected = 0, creates = 0;
      const rows = placed ? [wrongUrl, url] : [wrongUrl];
      const links = [];
      const observed = (args = {}) => {
        const controls = [];
        const add = (label, role, x, state = {}) => controls.push({ label, role, x, y: 1, ...state });
        const editing = page === 'editor';
        if (editing) {
          add('Rename', 'textbox', 4);
          add('Document status: Saved to Drive', 'button', 5);
        } else if (args.controlView === 'rows') {
          rows.forEach((_, index) => add(title, 'row', index + 10, { rowIndex: index + 1, selected: selected === index + 1 }));
        } else {
          add('New', 'button', 1);
          add('List', 'radio', 6, { checked: true });
          if (page === 'menu') add(app, 'menuitem', 2);
          if (page === 'submenu') add(blank + ' Ctrl+C then N', 'menuitem', 3);
          if (selected) add('Copy link', 'button', 7);
        }
        frameId = 'create-in-folder-' + ++serial;
        return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'native-folder-owner', frameId,
          documentReference: editing ? url : indexedFolder,
          title: editing ? currentTitle + ' - ' + app : 'Fixture - Google Drive',
          text: '', scanLimited: false,
          nextControlsOffset: !args.controlQuery && ['menu', 'submenu'].includes(page) ? 40 : null,
          ...(args.controlView === 'rows' ? { rowViewport: { rowCount: rows.length, top: 0, remaining: 0, height: 100 } } : {}),
          controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
          ...(args.checks ? { fieldChecks: args.checks.map(check => ({ id: check.id,
            state: check.values.includes(currentTitle) ? 'matches' : 'different' })) } : {}) };
      };
      const perform = async (operation, args) => {
        if (operation === 'navigate') {
          assert.ok(args.url === folderUrl || args.url === url);
          page = args.url === folderUrl ? 'folder' : 'editor';
          selected = 0;
          return observed();
        }
        if (operation === 'read-text') {
          if (page === 'opening') page = 'editor';
          return observed(args);
        }
        assert.equal(args.frameId, frameId);
        if (operation === 'click') {
          if (args.x === 1) page = 'menu';
          else if (args.x === 2) page = 'submenu';
          else if (args.x === 3) { creates++; page = 'opening'; }
          else if (args.x >= 10) selected = args.x - 9;
        } else if (operation === 'type-text') {
          assert.equal(page, 'editor');
          currentTitle = args.text;
        } else if (operation === 'capture-copy-link') {
          links.push(rows[selected - 1]);
          return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'native-folder-owner', url: rows[selected - 1] };
        }
        return observed();
      };
      const result = executeWorkflow(command, spec, perform);
      if (placed) assert.deepEqual(await result, {
        outcome: 'verified', kind, id: new URL(url).pathname.split('/')[3], title, url, parentUrl: folderUrl,
      });
      else await assert.rejects(result, error => error.outcome === 'unknown'
        && error.stage === 'drive_create_editor_parent' && error.reference === url);
      assert.deepEqual(links, rows, 'a matching name alone cannot verify the folder');
      assert.equal(creates, 1, 'read-back never creates a second file');
    }
  });
  assert.throws(() => parser('create-document', { title, folderUrl: docUrl }), /EDITORS_TARGET_INVALID/u);
  const native = { title, mime_type: 'application/vnd.google-apps.document', parent_folder_id: null };
  for (const extra of [{ mime_type: 'text/plain' }, { mime_type: 'constructor' }, { parent_folder_id: folderUrl }, { folderUrl }]) {
    assert.throws(() => parser('create-file', { ...native, ...extra }), /EDITORS_SPEC_INVALID/u);
  }
  assert.equal((await runEditors(['create-file', '--spec', JSON.stringify(native)],
    { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
});

test('whole-editor copies use the native menu for each type and return only the new ID', async t => {
  for (const [command, kind, url, suffix] of [
    ['copy-file', 'spreadsheets', sheetUrl, 'Google Sheets'],
    ['create-presentation-from-template', 'presentation', presentationUrl, 'Google Slides'],
  ]) await t.test(kind, async () => {
    const newUrl = new URL(url);
    newUrl.pathname = newUrl.pathname.replace(/(?<=\/d\/)[A-Za-z0-9_-]+/u, 'new_native_copy_01');
    let activeUrl = url, page = 'source', value, submissions = 0, navigations = 0, wholePresentation = false;
    let actions = new Map(), currentFrame = 0;
    function frame(args = {}) {
      actions = new Map();
      const controls = [];
      const control = (role, label, action, attrs) => {
        const x = controls.length + 20;
        if (action) actions.set(x, action);
        controls.push({ x, y: 30, role, label, ...attrs });
      };
      if (page === 'source') control('menuitem', 'File', () => { page = 'file'; });
      if (page === 'file') control('menuitem', kind === 'presentation' ? 'Make a copy ►' : 'Make a copy',
        () => { page = kind === 'presentation' ? 'submenu' : 'copy'; });
      if (page === 'submenu') {
        control('menuitem', 'Entire presentation', () => { wholePresentation = true; page = 'copy'; });
        control('menuitem', 'Selected slides', () => assert.fail('only the whole deck can be copied'));
      }
      if (page === 'copy') {
        control('textbox', 'Name', () => {});
        control('button', 'Folder picker. Currently selected folder is "My Drive".');
        control('checkbox', 'Share it with the same people', undefined, { checked: false });
        control('checkbox', 'Copy comments', undefined, { checked: false });
        control('button', 'Make a copy', () => {
          submissions++;
          page = 'created';
          activeUrl = newUrl.href;
          // A lost click acknowledgement may follow creation of a new file.
          return { state: 'error', reason: 'browser_process_lost' };
        });
      }
      return { state: 'ready', kind: 'trelio.browser-text/v1', title: (page === 'created' ? value : 'Source fixture') + ' - ' + suffix,
        documentReference: activeUrl, sessionId: 'native-account', frameId: String(++currentFrame),
        scanLimited: false, nextControlsOffset: null, nextOffset: null, text: '',
        controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        ...(args.checks ? { fieldChecks: args.checks.map(check => ({
          id: check.id, state: check.values[0] === value ? 'matches' : 'different',
        })) } : {}) };
    }
    const perform = async (operation, args) => {
      if (operation === 'navigate') navigations++;
      if (operation === 'click') {
        assert.equal(args.frameId, String(currentFrame));
        const error = actions.get(args.x)();
        if (error) return error;
      }
      if (operation === 'type-text') value = args.text;
      return frame(args);
    };
    const spec = parser(command, { url: kind === 'presentation' ? new URL(url).pathname.split('/')[3] : url });
    const result = await executeWorkflow(command, spec, perform);
    assert.deepEqual(result, { outcome: 'verified', id: 'new_native_copy_01', kind, url: newUrl.href, title: 'Copy of Source fixture' });
    assert.equal(submissions, 1);
    assert.equal(navigations, 0, 'copy reuses the already open file even when the editor shows an active sheet');
    assert.equal(wholePresentation, kind === 'presentation');
  });
  assert.throws(() => parser('create-presentation-from-template', { url: sheetUrl }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser('copy-file', { url: folderUrl }), /EDITORS_TARGET_INVALID/u);
});

test('a failed Sheets popup resolves the one new workbook before applying its final title', async t => {
  for (const mode of ['success', 'other_match', 'foreign_session', 'rename_unknown']) await t.test(mode, async () => {
    const command = 'copy-file', newTitle = 'Existing name';
    const original = 'https://docs.google.com/spreadsheets/d/source_book_01/edit';
    const copy = 'https://docs.google.com/spreadsheets/d/copied_book_01/edit';
    const spec = parser(command, { url: original, newTitle });
    const sessionId = 'synthetic owner';
    let activeUrl, page = 'closed', title, temporary, field, selected = false;
    let copies = 0, searches = 0, renames = 0, capturedLinks = 0;
    let currentFrame = 0, actions;
    const failure = (reason, extra) => ({ state: 'error', sessionId, reason, ...extra });
    const popupFailure = () => failure('document_blocked', { documentDiagnostic: { stage: 'browser_error_page' },
      ...(mode === 'foreign_session' ? { sessionId: 'other owner' } : {}) });
    function frame(args = {}) {
      actions = new Map();
      const controls = [];
      const control = (role, label, action, attrs) => {
        const x = controls.length + 20;
        if (action) actions.set(x, action);
        controls.push({ x, y: 30, role, label, ...attrs });
      };
      if (page === 'source') control('menuitem', 'File', () => { page = 'file_menu'; });
      if (page === 'file_menu') control('menuitem', 'Make a copy', () => { page = 'copy_dialog'; });
      if (page === 'copy_dialog') {
        control('textbox', 'Name', () => { field = 'copy'; });
        control('button', 'Folder picker. Currently selected folder is "My Drive".');
        control('checkbox', 'Share it with the same people', undefined, { checked: false });
        control('checkbox', 'Copy comments', undefined, { checked: false });
        control('button', 'Make a copy', () => { copies++; page = 'popup'; return popupFailure(); });
      }
      if (page === 'search' && searches === 2) {
        if (args.controlView === 'rows') control('row', mode === 'other_match' ? newTitle : temporary,
          () => { selected = true; }, { rowIndex: 1, selected });
        if (selected) control('button', 'Copy link', () => {});
      }
      if (page === 'copy') {
        control('textbox', 'Rename', () => { field = 'rename'; });
        control('button', 'Document status: Saved to Drive');
      }
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, frameId: String(++currentFrame),
        title: page === 'search' ? 'Drive Search' : (title ?? 'Source book') + ' - Google Sheets',
        ...(page === 'search' ? { pageVerified: args.expectedPageUrl === activeUrl } : { documentReference: activeUrl }),
        text: '', scanLimited: false, nextOffset: null, nextControlsOffset: null,
        ...(args.controlView === 'rows' ? { rowViewport: { rowCount: searches === 1 ? 0 : 1, top: 0, remaining: 0, height: 100 } } : {}),
        controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        ...(args.checks ? { fieldChecks: args.checks.map(check => ({ id: check.id,
          state: check.values[0] === (field === 'copy' ? temporary : title) ? 'matches' : 'different' })) } : {}) };
    }
    const perform = async (operation, args) => {
      if (operation === 'navigate') {
        activeUrl = args.url;
        if (activeUrl === original) page = 'source';
        else if (activeUrl === copy) {
          page = 'copy';
          title ??= temporary;
        } else {
          assert.equal(new URL(activeUrl).searchParams.get('q'), `title:"${temporary}"`);
          assert.match(temporary, /^Fippo copy [a-f0-9-]{36}$/u);
          page = 'search';
          searches++;
        }
      }
      if (page === 'closed') return failure('session_closed');
      if (page === 'popup') return popupFailure();
      if (operation === 'click') return actions.get(args.x)() || frame();
      if (operation === 'capture-copy-link') {
        capturedLinks++;
        return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: copy };
      }
      if (operation === 'type-text') {
        if (field === 'copy') temporary = args.text;
        else {
          renames++;
          title = args.text;
          if (mode === 'rename_unknown') return failure('browser_process_lost');
        }
      }
      return frame(args);
    };
    const run = executeWorkflow(command, spec, perform, { driveCollectionControls: true });
    if (mode === 'success') assert.deepEqual(await run, { outcome: 'verified', kind: 'spreadsheets',
      title: newTitle, id: 'copied_book_01', url: copy });
    else await assert.rejects(run, error => {
      assert.equal(error.outcome, 'unknown');
      assert.deepEqual(error.copy, { temporaryTitle: temporary, targetTitle: newTitle });
      assert.equal(error.reference, mode === 'rename_unknown' ? copy : undefined);
      return true;
    });
    assert.equal(copies, 1, 'a failed popup never replays creation');
    assert.equal(searches, mode === 'foreign_session' ? 0 : 2);
    assert.equal(renames, mode === 'success' || mode === 'rename_unknown' ? 1 : 0);
    assert.equal(capturedLinks, renames, 'unrelated rows never supply a link for recovery');
  });
});

for (const [label, delayedToast] of [
  ['sheet selection waits when the loading toast covers the tab bar', false],
  ['sheet selection waits when the loading toast appears after a paginated observation', true],
]) test(label, async () => {
  const command = 'select-sheet';
  const sheet = 'Second sheet';
  const target = sheetUrl.replace('gid=0', 'gid=7');
  let url = sheetUrl, open = false, reads = 0, serial = 0, frameId;
  const clicks = [];
  const perform = async (operation, args) => {
    if (operation === 'click') {
      assert.equal(args.frameId, frameId);
      clicks.push(args.x);
      if (args.x === 20) {
        assert(reads >= 3);
        open = true;
      } else {
        assert.equal(args.x, 40);
        assert.equal(open, true);
        url = target;
        open = false;
      }
    } else if (operation === 'navigate') assert.equal(args.url, sheetUrl);
    else assert.equal(operation, 'read-text');
    if (operation === 'read-text' && !args.controlQuery && url === sheetUrl && !open) reads++;
    frameId = String(++serial);
    const loading = reads < 3;
    // The first sheet-switcher observation can predate the toast. The
    // paged frame triggers a targeted read after the overlay has appeared.
    const beforeToast = delayedToast && reads === 2 && !args.controlQuery && url === sheetUrl;
    const controls = [];
    if (!loading) controls.push({ role: 'button', label: 'All sheets', x: 20, y: 30 });
    if (open) controls.push({ role: 'menuitem', label: sheet, x: 40, y: 30 });
    if (url === target) controls.push({ role: 'option', label: sheet, selected: true, x: 40, y: 30 });
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-account', frameId,
      documentReference: url, title: 'Source - Google Sheets', text: loading && !beforeToast ? 'Подождите...' : '',
      scanLimited: false, nextControlsOffset: beforeToast ? 120 : null,
      controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)) };
  };
  assert.deepEqual(await executeWorkflow(command, parser(command, { url: sheetUrl, sheet }), perform), { sheet, url: target });
  assert.deepEqual(clicks, [20, 40]);
});

test('one-sheet copy uses the active gid and renames only the copied tab', async () => {
  const command = 'duplicate-sheet-in-new-spreadsheet';
  const source = sheetUrl.replace('gid=0', 'gid=7');
  const copy = 'https://docs.google.com/spreadsheets/d/synthetic_single_copy/edit#gid=11';
  const sheets = { source: 'Second sheet', copy: 'Second sheet' };
  const native = { spreadsheet_id: 'synthetic_sheet_1234', spreadsheet_url: null, source_sheet_name: sheets.source,
    new_file_name: 'New book', new_sheet_name: 'New tab', parent_folder_id: null };
  const { spec } = parseCommand([command, '--spec', JSON.stringify(native)]);
  assert.deepEqual(spec, parser(command, { url: native.spreadsheet_id, sheet: sheets.source,
    newTitle: native.new_file_name, newSheetName: native.new_sheet_name }));
  assert.equal(parser(command, { ...native, spreadsheet_url: source, new_sheet_name: null }).url, source);
  assert.throws(() => parser(command, { ...native, spreadsheet_url: source.replace(native.spreadsheet_id, 'different_workbook_01') }),
    /EDITORS_TARGET_INVALID/u);
  for (const extra of [{ spreadsheet_id: source }, { spreadsheet_url: docUrl }, { source_sheet_name: null },
    { new_file_name: null }, { parent_folder_id: 'synthetic_folder_01' }, { url: source }]) {
    assert.throws(() => parser(command, { ...native, ...extra }), /EDITORS_(?:SPEC|TARGET)_INVALID/u);
  }
  let url = sheetUrl, stage = 'book', copyTitle = 'Untitled spreadsheet', input;
  let frameId, serial = 0, actions, createClicks = 0, writes = 0, showFocusedField = true;
  let useNameBox = false, refuseAddressClick = false, addressValue = 'A1', addressWrites = 0, addressTarget = source;
  const frame = (args = {}) => {
    frameId = String(++serial);
    actions = new Map();
    const controls = [];
    const control = (role, label, action, attrs) => {
      const x = 20 + controls.length;
      controls.push({ x, y: 30, role, label, ...attrs });
      if (action) actions.set(x, action);
    };
    if (stage === 'book') {
      if (useNameBox && url !== source && url !== copy) {
        control('textbox', 'Sheet address', () => {
          if (refuseAddressClick) return { state: 'error', reason: 'stale_frame' };
          stage = 'address';
        });
      } else control('button', url === copy ? sheets.copy : sheets.source, () => { if (url !== copy) url = source; });
      if (url === copy) control('textbox', 'Rename', () => { stage = 'titleInput'; });
    }
    if (stage === 'address') control('textbox', 'Sheet address');
    if (stage === 'tabMenu' && url === source) control('menuitem', 'Copy to… ►', () => { stage = 'destination'; });
    if (stage === 'destination') control('menuitem', 'New spreadsheet', () => {
      createClicks++;
      stage = 'created';
      return { state: 'error', reason: 'browser_process_lost' };
    });
    if (stage === 'created') control('button', 'Open', () => { url = copy; stage = 'book'; });
    if (stage === 'tabMenu' && url === copy) control('menuitem', 'Rename', () => { stage = 'tabInput'; });
    if (stage === 'tabInput' && showFocusedField) control('textbox', '', undefined, { focused: true });
    control('button', 'Document status: Saved to Drive');
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'native-account', frameId,
      documentReference: url, title: `${url === copy ? copyTitle : 'Source'} - Google Sheets`,
      text: stage === 'created' ? 'Open the copied sheet' : '', scanLimited: false, nextControlsOffset: null,
      controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
      fieldChecks: args.checks?.map(field => ({ id: field.id,
        state: field.values[0] === (field.id === 'sheet_navigation_address' ? addressValue : input) ? 'matches' : 'different' })) };
  };
  const perform = async (operation, args) => {
    if (operation === 'navigate') {
      assert.equal(args.url, url === copy ? copy : sheetUrl.split('#')[0]);
    } else if (['click', 'key', 'type-text'].includes(operation)) {
      assert.equal(args.frameId, frameId);
      if (operation === 'click') {
        if (stage === 'created') assert.equal(args.expectedButtonLabel, 'Open');
        const error = actions.get(args.x)();
        if (error) return error;
      } else if (args.key === 'Alt+Shift+S') {
        assert.ok(url === source || url === copy);
        stage = 'tabMenu';
      } else if (operation === 'type-text') {
        if (stage === 'address') {
          assert.equal(args.text, "'Second O''Brien'!A1");
          addressWrites++;
          addressValue = args.text;
        } else {
          writes++;
          assert.ok(url === copy && ['titleInput', 'tabInput'].includes(stage));
          input = args.text;
        }
      } else if (args.key === 'Enter') {
        if (stage === 'tabInput') sheets.copy = input;
        else if (stage === 'titleInput') copyTitle = input;
        else if (stage === 'address') {
          assert.equal(addressValue, "'Second O''Brien'!A1");
          url = addressTarget;
          addressValue = 'A1';
        }
        else assert.fail(`save outside a name field: ${stage}`);
        stage = 'book';
      } else assert.equal(args.key, 'Control+A');
    }
    return frame(args);
  };
  assert.deepEqual(await executeWorkflow(command, spec, perform, { platform: 'linux' }), {
    outcome: 'verified', id: 'synthetic_single_copy', kind: 'spreadsheets', url: copy, title: 'New book', sheet: 'New tab',
  });
  assert.equal(createClicks, 1);
  assert.deepEqual(sheets, { source: 'Second sheet', copy: 'New tab' });

  url = sheetUrl;
  stage = 'book';
  sheets.copy = sheets.source;
  showFocusedField = false;
  await assert.rejects(executeWorkflow(command, spec, perform, { platform: 'linux' }), error =>
    error.outcome === 'unknown' && error.stage === 'sheet_copy_tab_rename' && error.reference?.url === copy);
  assert.equal(createClicks, 2, 'one creation per explicit invocation, even when the rename fails');
  assert.equal(writes, 2, 'only the first copy received two name inputs');
  assert.equal(sheets.copy, sheets.source);
  assert.throws(() => parser(command, { url: docUrl, sheet: sheets.source, newTitle: 'New book' }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser(command, { url: source, sheet: sheets.source, newTitle: 'New book', newSheetName: ' ' }), /EDITORS_SPEC_INVALID/u);

  const resetCopy = () => {
    url = sheetUrl;
    stage = 'book';
    sheets.source = sheets.copy = "Second O'Brien";
    copyTitle = 'Untitled spreadsheet';
    showFocusedField = true;
    useNameBox = true;
  };
  resetCopy();
  const byName = parser(command, { ...native, source_sheet_name: sheets.source });
  assert.deepEqual(await executeWorkflow(command, byName, perform, { platform: 'linux' }), {
    outcome: 'verified', id: 'synthetic_single_copy', kind: 'spreadsheets', url: copy, title: 'New book', sheet: 'New tab',
  });
  assert.equal(addressWrites, 1);
  assert.equal(createClicks, 3);

  resetCopy();
  refuseAddressClick = true;
  await assert.rejects(executeWorkflow(command, byName, perform, { platform: 'linux' }),
    { code: 'EDITORS_BROWSER_UNAVAILABLE', outcome: 'not_dispatched' });
  assert.equal(addressWrites, 1, 'a retired frame must prevent typing');
  assert.equal(createClicks, 3);

  resetCopy();
  refuseAddressClick = false;
  addressTarget = source.replace(native.spreadsheet_id, 'different_workbook_01');
  await assert.rejects(executeWorkflow(command, byName, perform, { platform: 'linux' }),
    { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
  assert.equal(createClicks, 3, 'an address navigation to another workbook must not copy');
});

test('existing-sheet copy confirms the picker URL, then finds the new gid beside the original tabs', async t => {
  const command = 'copy-sheet-to-spreadsheet';
  const book = 'https://docs.google.com/spreadsheets/d/target_workbook_01/edit';
  const newTab = book + '#gid=11';
  const native = { spreadsheet_id: 'synthetic_sheet_1234', sheet_id: 23, destination_spreadsheet_id: 'target_workbook_01' };
  const source = sheetUrl.replace('#gid=0', '#gid=23');
  const { spec } = parseCommand([command, '--spec', JSON.stringify(native)]);
  assert.deepEqual(spec, parser(command, { url: native.spreadsheet_id, sheetId: native.sheet_id,
    destinationUrl: native.destination_spreadsheet_id }));
  assert.equal(spec.url, source);
  assert.throws(() => parser(command, { url: sheetUrl, sheetId: 1, destinationUrl: book }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser(command, { url: source, destinationUrl: book + '?gid=1#gid=0' }), /EDITORS_TARGET_INVALID/u);
  for (const extra of [{ spreadsheet_id: sheetUrl }, { sheet_id: null }, { sheet_id: '0' }, { sheet_id: -1 },
    { destination_spreadsheet_id: book }, { destinationUrl: book }]) {
    assert.throws(() => parser(command, { ...native, ...extra }), /EDITORS_SPEC_INVALID/u);
  }

  const directory = await mkdtemp(join(tmpdir(), 'sheet-copy-book-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [label, { verified = true, autoSelected, refuseFirstClick, opensNewTab, exactLinks,
    noRows, noMenu, concurrent, expired, repeatedGid, invalidExport }] of [
    ['explicit selection', {}],
    ['automatic selection with the Russian button name', { autoSelected: true }],
    ['new observation after a proven refusal before dispatch', { autoSelected: true, refuseFirstClick: true }],
    ['mismatched picker field', { verified: false }],
    ['the picker opens the copy and the menu omits the active tab', { opensNewTab: true }],
    ['explicit nonzero gids when a different destination tab is already open', { opensNewTab: true, exactLinks: true }],
    ['the only tab is absent from All sheets with gid in both the query and hash',
      { opensNewTab: true, noRows: true, autoSelected: true, repeatedGid: true }],
    ['the singleton workbook export cannot be read before opening the picker', { noMenu: true, invalidExport: 1 }],
    ['the workbook export cannot be read after a lost Insert response', { noMenu: true, invalidExport: 2 }],
    ['the destination has no All sheets button', { noMenu: true }],
    ['a second addition after a lost Insert response', { opensNewTab: true, noRows: true, concurrent: true }],
    ['the session expires on Insert', { expired: true, autoSelected: true }],
  ]) await t.test(label, async () => {
    const old = book + (repeatedGid ? '#gid=0' : '#gid=8');
    let url = exactLinks ? book + '#gid=37' : old, page = 'book', input = '', created = 0, selected = 0, serial = 0, frameId, actions;
    let selectedPanelReads = 0, searchAttempts = 0, insertAttempts = 0;
    const insertLabel = autoSelected ? (noRows ? 'Вставить' : 'Вставить 1 объект') : 'Insert';
    const owner = 'synthetic picker owner';
    const exports = [], afterExpiry = [];
    const observed = (args = {}) => {
      actions = new Map();
      const controls = [];
      const add = (role, label, action, attrs) => {
        const x = controls.length + 20;
        controls.push({ x, y: 30, role, label, ...attrs });
        if (action) actions.set(x, action);
      };
      if (page === 'book' || page === 'allSheets') {
        add('menuitem', 'File', () => { page = 'file'; });
        if (!noMenu) add('button', 'All sheets', () => { assert.equal(url, old); page = 'allSheets'; });
        if (created) add('button', 'Copy of Source tab', () => { url = newTab; });
      }
      if (page === 'allSheets') {
        if (!opensNewTab || url === newTab) add('menuitem', 'Original tab');
        if (opensNewTab && !noRows) add('menuitem', 'Neighbor tab');
        if (created && (!opensNewTab || url !== newTab)) {
          add('menuitem', 'Copy of Source tab', () => { url = newTab; page = 'book'; });
        }
      }
      if (page === 'file') add('menuitem', 'Download', () => { page = 'download'; });
      if (page === 'download') add('menuitem', 'Microsoft Excel (.xlsx)');
      if (page === 'sheetMenu') add('menuitem', 'Copy to… ►', () => { page = 'copyChoice'; });
      if (page === 'copyChoice') add('menuitem', 'Existing spreadsheet', () => { page = 'picker'; });
      if (['picker', 'results', 'selected'].includes(page)) {
        add('combobox', 'Search Drive or paste URL', () => {});
        if (page !== 'picker') add('option', 'Destination book', () => { selected++; page = 'selected'; }, { selected: page === 'selected' });
        if (page === 'selected') {
          if (args.embeddedControlPath) selectedPanelReads++;
          if (!autoSelected || selectedPanelReads > 1) add('button', insertLabel, () => {
            created++;
            page = 'copied';
            return { state: 'error', reason: expired ? 'lease_expired' : 'browser_process_lost' };
          });
        }
      }
      if (page === 'copied') add('button', 'Open', () => { url = opensNewTab ? newTab : old; page = 'book'; });
      frameId = 'picker-frame-' + ++serial;
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: owner, frameId, documentReference: url,
        title: (url === source ? 'Source book' : 'Destination book') + ' - Google Sheets',
        nextControlsOffset: null, scanLimited: false, text: page === 'copied' ? 'Open the copied sheet' : '',
        controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        ...(args.embeddedControlPath && { embeddedControlPath: args.embeddedControlPath }),
        fieldChecks: args.checks?.map(field => ({ id: field.id, state: verified && field.values[0] === input ? 'matches' : 'different' })) };
    };
    const perform = async (operation, args) => {
      if (expired && created) {
        afterExpiry.push(operation);
        return { state: 'error', reason: 'lease_expired' };
      }
      if (operation === 'navigate') {
        assert.ok([book, old, source].includes(args.url));
        url = args.url === book ? (opensNewTab && created ? newTab : old) : args.url;
        page = 'book';
      } else if (operation === 'download-attachment') {
        assert.equal(page, 'download');
        assert.equal(args.frameId, frameId);
        const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        assert.equal(args.temporaryMimeType, mimeType);
        exports.push(url);
        // The XLSX sheet IDs deliberately differ from the native gids.
        // The address of the new sheet must still come from Google.
        const names = ['Original tab'];
        if (created) names.push('Copy of Source tab');
        if (created && concurrent) names.push('Another tab');
        const bytes = invalidExport === exports.length ? fixtureArchive({ 'xl/workbook.xml': '<workbook/>' }) : fixtureArchive({
          'xl/workbook.xml': '<workbook><sheets>' + names.map((name, i) =>
            `<sheet name="${name}" sheetId="${i + 1}" r:id="r${i}"/>`).join('') + '</sheets></workbook>',
          'xl/_rels/workbook.xml.rels': '<Relationships>' + names.map((_, i) =>
            `<Relationship Id="r${i}" Type="ooxml/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>',
          ...Object.fromEntries(names.map((_, i) => [`xl/worksheets/sheet${i + 1}.xml`, '<worksheet/>'])),
        });
        const filePath = join(directory, 'destination.xlsx');
        await writeFile(filePath, bytes, { mode: 0o600 });
        page = 'book';
        return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: owner, filePath, mimeType,
          sizeBytes: bytes.length, expiresAt: Date.now() + 60_000, sha256: createHash('sha256').update(bytes).digest('hex') };
      } else if (['click', 'key', 'type-text'].includes(operation)) {
        assert.equal(args.frameId, frameId);
        if (operation === 'click') {
          if (page === 'picker' && ++searchAttempts === 1 && refuseFirstClick) {
            return { state: 'error', reason: 'panel_input_not_dispatched' };
          }
          if (page === 'selected') {
            assert.equal(args.expectedButtonLabel, insertLabel);
            if (++insertAttempts === 1 && refuseFirstClick) return { state: 'error', reason: 'panel_input_not_dispatched' };
          }
          const failure = actions.get(args.x)();
          if (failure) return failure;
        } else if (operation === 'type-text') {
          assert.equal(page, 'picker');
          input = args.text;
        } else if (args.key === 'Alt+Shift+S') {
          assert.equal(url, source);
          page = 'sheetMenu';
        } else if (args.key === 'Enter') {
          assert.equal(input, book);
          page = autoSelected ? 'selected' : 'results';
        } else if (args.key === 'Escape') page = 'book';
        else assert.equal(args.key, 'Control+A');
      }
      return observed(args);
    };
    const request = repeatedGid ? parser(command, { url: source.replace('#', '?gid=23#'), destinationUrl: book + '?gid=0#gid=0' })
      : exactLinks ? parser(command, { url: source, destinationUrl: old }) : spec;
    const result = executeWorkflow(command, request, perform, { platform: 'linux', temporaryDownloads: true });
    if (invalidExport === 1) {
      await assert.rejects(result, { code: 'EDITORS_EXPORT_UNVERIFIED', stage: 'sheet_destination_baseline', outcome: 'not_dispatched' });
      assert.deepEqual(exports, [old]);
      assert.equal(searchAttempts, 0);
      assert.equal(insertAttempts, 0);
      return;
    }
    if (concurrent || expired || invalidExport) {
      await assert.rejects(result, { code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown', reference: book });
    } else if (verified) assert.deepEqual(await result, { outcome: 'verified', kind: 'spreadsheets', url: newTab,
      id: 'target_workbook_01', sheet: 'Copy of Source tab' });
    else await assert.rejects(result, error => error.code === 'EDITORS_TARGET_UNVERIFIED' && error.outcome === 'not_dispatched');
    assert.equal(created, Number(verified));
    assert.equal(selected, Number(verified && !autoSelected));
    assert.equal(searchAttempts, refuseFirstClick ? 2 : 1);
    assert.equal(insertAttempts, verified ? (refuseFirstClick ? 2 : 1) : 0);
    assert.deepEqual(exports, noRows || noMenu ? [old, old] : [], 'compare both inventories on the same destination gid');
    if (expired) assert.ok(afterExpiry.length && afterExpiry.every(op => op === 'read-text'),
      'an expired session permits only passive read-back of the first attempt');
    if (autoSelected) assert.equal(selectedPanelReads, refuseFirstClick ? 3 : 2);
  });
});

test('existing-sheet copy stops before the picker if navigation cannot establish the destination tab', async () => {
  const command = 'copy-sheet-to-spreadsheet';
  const book = 'https://docs.google.com/spreadsheets/d/target_workbook_01/edit';
  const source = sheetUrl.replace('#gid=0', '#gid=23');
  for (const [destinationUrl, observed, stage] of [
    [book + '#gid=8', book + '#gid=37', 'document_navigation'],
    [book, book, 'sheet_destination_baseline'],
  ]) {
    let address = source;
    const calls = [];
    const perform = async (operation, args) => {
      calls.push(operation);
      if (operation === 'navigate') {
        assert.equal(args.url, destinationUrl);
        address = observed;
      } else assert.equal(operation, 'read-text');
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'copy target fixture',
        frameId: String(calls.length), documentReference: address };
    };
    await assert.rejects(executeWorkflow(command, parser(command, { url: source, destinationUrl }), perform),
      { code: 'EDITORS_TARGET_UNVERIFIED', stage, outcome: 'not_dispatched' });
    assert.deepEqual(calls, ['read-text', 'navigate', 'read-text']);
  }
});

test('an in-place copy compares both menus from the source gid when another tab was active', async () => {
  const command = 'copy-sheet-to-spreadsheet';
  const book = sheetUrl.split('#')[0], other = book + '#gid=41', copied = book + '#gid=59';
  const spec = parser(command, { url: sheetUrl, destinationUrl: book });
  let url = other, page = 'book', copies = 0, serial = 0, frameId, actions;
  let reopenedAfterCopy = false;
  const inventoryTabs = [];
  const observe = () => {
    actions = new Map();
    const controls = [];
    const add = (role, label, action) => {
      const x = controls.length + 20;
      controls.push({ x, y: 30, role, label });
      if (action) actions.set(x, action);
    };
    if (page === 'sheetMenu') add('menuitem', 'Duplicate', () => { copies++; page = 'book'; });
    else {
      add('menuitem', 'File');
      add('button', 'All sheets', () => { inventoryTabs.push(url); page = 'allSheets'; });
      if (copies) add('button', 'Copy of Source tab', () => {});
      if (page === 'allSheets') {
        // The visible portion can omit a different row on each active tab.
        add('menuitem', url === other ? 'Source tab' : 'Other tab');
        if (copies) add('menuitem', 'Copy of Source tab', () => {
          if (reopenedAfterCopy) url = copied;
          page = 'book';
        });
      }
    }
    frameId = 'same-book-frame-' + ++serial;
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'same book owner', frameId,
      documentReference: url, title: 'Source book - Google Sheets', nextControlsOffset: null, scanLimited: false, text: '', controls };
  };
  const perform = async (operation, args) => {
    if (operation === 'navigate') {
      assert.equal(args.url, sheetUrl);
      if (copies) reopenedAfterCopy = true;
      url = sheetUrl;
      page = 'book';
    } else if (['click', 'key'].includes(operation)) {
      assert.equal(args.frameId, frameId);
      if (operation === 'click') actions.get(args.x)();
      else if (args.key === 'Alt+Shift+S') page = 'sheetMenu';
      else { assert.equal(args.key, 'Escape'); page = 'book'; }
    }
    return observe();
  };
  assert.deepEqual(await executeWorkflow(command, spec, perform), { outcome: 'verified', kind: 'spreadsheets', url: copied,
    id: 'synthetic_sheet_1234', sheet: 'Copy of Source tab' });
  assert.equal(copies, 1);
  assert.equal(reopenedAfterCopy, true);
  assert.deepEqual(inventoryTabs, [sheetUrl, sheetUrl, sheetUrl]);
});

test('open Drive search without switching accounts or interpreting the query as a URL', () => {
  const title = 'type:presentation title:Отчёт &test=1';
  const parsed = parseCommand(['open-home', '--editor', 'drive', '--query', title]);
  const url = new URL(parsed.args.url);
  assert.equal(parsed.browserOperation, 'navigate');
  assert.equal(url.origin + url.pathname, 'https://drive.google.com/drive/search');
  assert.deepEqual([...url.searchParams], [['q', title]]);
  assert.equal(parseCommand(['open-home', '--editor', 'presentation']).args.url,
    'https://docs.google.com/presentation/u/0/');
});

test('manual browser continuation opens only the reviewed resource with the selected account', async t => {
  const command = 'open-manual';
  const sheetLink = sheetUrl.replace('/spreadsheets/d/', '/spreadsheets/u/2/d/');
  const slideLink = presentationUrl + '#slide=id.g123';
  for (const [input, exact] of [[sheetLink, sheetUrl], [slideLink, slideLink], [folderUrl, folderUrl],
    ['https://drive.google.com/drive/my-drive', 'https://drive.google.com/drive/my-drive']]) {
    assert.deepEqual(parseCommand([command, '--url', input]), {
      operation: command, browserOperation: 'setup', args: { url: exact },
    });
  }
  for (const url of [docUrl.replace('docs.google.com', 'docs.google.com.example.invalid'),
    'https://accounts.google.com/ServiceLogin']) {
    assert.throws(() => parseCommand([command, '--url', url]), /EDITORS_TARGET_INVALID/u);
  }
  const directory = await mkdtemp(join(tmpdir(), 'editors-manual-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const host = join(directory, 'host.mjs');
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE']
    .map(name => visualHostMarker(name));
  await writeFile(host, markers.join('\n') + `
    export function runVisualSession({ operation, args, env, presentation }) {
      if (operation !== 'setup' || args.url !== ${JSON.stringify(sheetUrl)} || presentation !== 'hidden'
        || env.TRELIO_SKILL_ACCOUNT_JSON !== '{"id":"selected-account-fixture"}') throw Error('unexpected handoff');
      return { state: 'manual_input_required', reason: 'none' };
    }
  `);
  assert.deepEqual(await runEditors([command, '--url', sheetLink], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: pathToFileURL(host).href,
    TRELIO_SKILL_ACCOUNT_JSON: '{"id":"selected-account-fixture"}',
  }), { state: 'manual_input_required', reason: 'none' });
});

test('Slides keep the slide position only for navigation and support whole-deck export', () => {
  const share = presentationUrl.replace('/edit', '/preview') + '?resourcekey=0-synthetic#slide=id.g123';
  const spec = parser('read-presentation', { url: share, offset: 10, limit: 12 });
  assert.equal(spec.url, presentationUrl);
  assert.equal(spec.navigationUrl, presentationUrl + '?resourcekey=0-synthetic#slide=id.g123');
  assert.equal(parser('create-presentation', { title: 'Release notes' }).kind, 'presentation');
  assert.equal(parser('rename-file', { url: presentationUrl, newTitle: 'Release notes' }).kind, 'presentation');
  for (const format of ['pptx', 'pdf', 'txt']) assert.equal(parser('export-file', { url: share, format }).format, format);
  for (const format of ['csv', 'xlsx', 'docx']) {
    assert.throws(() => parser('export-file', { url: share, format }), /EDITORS_SPEC_INVALID/u);
  }
  assert.throws(() => parser('read-presentation', { url: docUrl }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser('read-presentation', { url: share, view: 'current', offset: 1 }), /EDITORS_SPEC_INVALID/u);
});

test('a Drive folder is verified before observation and no account index survives the returned link', async () => {
  const indexed = folderUrl.replace('/drive/folders/', '/drive/u/0/folders/');
  const spec = parser('read-drive-folder', { url: indexed + '?resourcekey=0-folder', offset: 10 });
  const calls = [];
  const perform = async (operation, args) => {
    calls.push([operation, args]);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'guest', title: 'Test shared folder – Google Диск',
      documentReference: indexed, text: args.offset ? 'visible second part' : 'visible first part', scanLimited: false,
      nextOffset: args.offset ? null : 10 };
  };
  assert.deepEqual(await executeWorkflow('read-drive-folder', spec, perform), {
    kind: 'drive-folder', url: folderUrl, title: 'Test shared folder', text: 'visible second part', offset: 10,
    nextOffset: null, scanLimited: false, representation: 'visible_folder_page',
  });
  assert.deepEqual(calls, [
    ['navigate', { url: folderUrl + '?resourcekey=0-folder' }], ['read-text', { includeControls: true }],
    ['read-text', { includeControls: true, offset: 10 }],
  ]);
  await assert.rejects(executeWorkflow('read-drive-folder', spec, async (op, args) =>
    ({ ...await perform(op, args), documentReference: indexed.replace('folder_1234', 'folder_9876') })),
  /EDITORS_TARGET_UNVERIFIED/u);
  assert.throws(() => parser('rename-file', { url: folderUrl, newTitle: 'Other' }), /EDITORS_SPEC_INVALID/u);
});

test('guest releases allow the new direct reads, but never start a creation or a raw input', async () => {
  const guest = { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' };
  const args = (name, spec) => [name, '--spec', JSON.stringify(spec)];
  for (const [command, url] of [['read-drive-folder', folderUrl], ['read-presentation', presentationUrl]]) {
    assert.equal((await runEditors(args(command, { url }), guest)).code, 'EDITORS_HOST_REQUIRED');
  }
  for (const [command, spec] of [['create-presentation', { title: 'Release notes' }],
    ['rename-file', { url: presentationUrl, newTitle: 'New title' }]]) {
    assert.equal((await runEditors(args(command, spec), guest)).code, 'EDITORS_GUEST_READ_ONLY');
  }
});

test('Drive collection pages bind the query and preserve separate links for equal names', async () => {
  const command = 'search-drive';
  const spec = parser(command, { query: 'title:"Same name"', limit: 1 });
  assert.equal(new URL(spec.url).searchParams.get('q'), spec.query);
  const ids = ['collection_doc_01', 'collection_doc_02'];
  let active, selected = 0, clicks = 0, sessionId = 'private', verify = true;
  const perform = async (op, args) => {
    if (op === 'navigate') {
      active = args.url;
      selected = 0;
    }
    if (op === 'click') { selected = args.x; clicks++; }
    if (op === 'capture-copy-link') return { state: 'ready', sessionId, kind: 'trelio.browser-copied-reference/v1',
      url: `https://docs.google.com/document/d/${ids[selected - 1]}/edit` };
    const data = ids.map((_, index) => ({ role: 'row', label: 'Same name', rowIndex: index + 1,
      selected: selected === index + 1, x: index + 1, y: 30 + index }));
    return { state: 'ready', sessionId, kind: 'trelio.browser-text/v1', frameId: 'native',
      pageVerified: verify && args.expectedPageUrl === active, text: '', scanLimited: false, nextControlsOffset: null,
      ...(args.controlView === 'rows' ? { rowViewport: { rowCount: data.length, top: 0, remaining: 0, height: 100 },
        controls: args.controlQuery ? data : [{ role: 'row', label: 'Name Size', x: 1, y: 10 }, ...data] }
        : { controls: [{ role: 'button', label: 'Copy link', x: 80, y: 10 }] }) };
  };
  const first = await executeWorkflow(command, spec, perform);
  assert.deepEqual(first.items.map(item => [item.name, item.id]), [['Same name', ids[0]]]);
  assert.ok(first.nextCursor);
  const next = await executeWorkflow(command, { ...spec, cursor: first.nextCursor }, perform);
  assert.deepEqual(next.items.map(item => [item.name, item.id]), [['Same name', ids[1]]]);
  assert.equal(next.nextCursor, null);
  await assert.rejects(executeWorkflow(command, parser(command, { query: 'different', cursor: first.nextCursor }), perform),
    /EDITORS_TARGET_UNVERIFIED/u);
  sessionId = 'new-session';
  await assert.rejects(executeWorkflow(command, { ...spec, cursor: first.nextCursor }, perform), /EDITORS_TARGET_UNVERIFIED/u);
  verify = false;
  await assert.rejects(executeWorkflow(command, spec, perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(clicks, 2, 'a stale page or cursor never selects a row');
});

test('Recent and ordinary Drive search copy five links by default and distinguish opened from modified', async () => {
  const ids = Array.from({ length: 6 }, (_, index) => `collection_sheet_0${index + 1}`);
  let pageUrl, selected;
  const copied = [];
  const perform = async (operation, args) => {
    if (operation === 'navigate') {
      pageUrl = args.url;
      selected = 0;
    } else if (operation === 'click') selected = args.x;
    else if (operation === 'capture-copy-link') {
      copied.push(ids[selected - 1]);
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'private',
        url: `https://docs.google.com/spreadsheets/d/${copied.at(-1)}/edit` };
    } else assert.equal(operation, 'read-text');
    const rows = ['rows', 'row-details'].includes(args.controlView);
    // In Recent the clock can lack a column heading. A search result for
    // the same ID can expose an explicit modification date instead.
    const recent = new URL(pageUrl).pathname === '/drive/recent';
    const controls = rows ? ids.map((_, index) => ({
      role: 'row', label: `File ${index}`, rowIndex: index + 1, selected: selected === index + 1, x: index + 1, y: 30,
      ...(args.controlView === 'row-details' && { cells: recent
        ? [{ label: '', value: '06:54' }, { label: 'Открыто', value: '11 дек.' }]
        : [{ label: 'Дата изменения', value: '8 дек.' }] }),
    })) : [{ role: 'button', label: 'Hide details', x: 70, y: 10 }, { role: 'button', label: 'Copy link', x: 90, y: 10 }];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: 'native',
      pageVerified: args.expectedPageUrl === pageUrl, pageUrl, controls, text: '', scanLimited: false, nextControlsOffset: null,
      ...(rows && { rowViewport: { top: 0, remaining: 0, rowCount: ids.length, height: 240 } }) };
  };
  for (const [command, options, properties] of [
    ['recent-drive-files', {}, { openedDisplay: '11 дек.' }],
    ['search-drive', { query: 'File' }, { modifiedDisplay: '8 дек.' }],
  ]) {
    const run = extra => executeWorkflow(command, parser(command, { ...options, includeDetails: true, ...extra }), perform);
    copied.length = 0;
    const first = await run({});
    assert.deepEqual(copied, ids.slice(0, 5));
    assert.deepEqual(first.items.map(item => item.id), copied);
    assert.deepEqual(first.items[0].properties, properties);
    assert.ok(first.nextCursor);
    const last = await run({ cursor: first.nextCursor });
    assert.deepEqual(last.items.map(item => item.id), ids.slice(5));
    assert.deepEqual(copied, ids);
    assert.equal(last.nextCursor, null);
    assert.deepEqual((await run({ limit: 6 })).items.map(item => item.id), ids);
  }
  const connector = await executeWorkflow('search-drive', parser('search-drive', { query: 'File', page_token: null }), perform);
  assert.deepEqual(connector.items.map(item => item.id), ids);
  assert.equal(connector.next_page_token, null);
});

test('Recent opens the details panel only for the exact selected file without opening that file', async () => {
  const command = 'recent-drive-files';
  const [first, second] = ['recent_file_01', 'recent_file_02'];
  const name = 'Shared title';
  const row = { id: second, name, rowIndex: 2 };
  const pageUrl = 'https://drive.google.com/drive/recent';
  const ids = [first, second];
  let selected, expanded, loseSelection;
  const toggles = [];
  const run = inspectRow => executeWorkflow(command, parser(command, { inspectRow }), async (operation, args) => {
    if (operation === 'navigate') {
      assert.equal(args.url, pageUrl, 'no navigation to the file');
      selected = null;
    } else if (operation === 'click') {
      if (args.x === 60) {
        assert.equal(args.expectedButtonLabel, 'View details');
        toggles.push(selected);
        expanded = true;
        if (loseSelection) selected = 1;
      } else {
        selected = args.x;
      }
    } else {
      assert.equal(operation, 'read-text', 'no file open or clipboard action');
    }

    const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: 'native',
      pageUrl, pageVerified: args.expectedPageUrl === pageUrl, text: '', controls: [],
      scanLimited: false, nextControlsOffset: null };
    if (args.controlView === 'rows') {
      frame.rowViewport = { top: 0, remaining: 0, height: 100, rowCount: ids.length };
      frame.controls = ids.map((_, index) => ({ role: 'row', label: name, rowIndex: index + 1,
        selected: selected === index + 1, x: index + 1, y: 30 }));
    } else if (args.controlMatch) {
      assert.equal(args.expectedPageUrl, pageUrl);
      assert.equal(args.controlMatch.requiredSelection.attribute, 'data-id');
      if (ids[selected - 1] === args.controlMatch.requiredSelection.value) {
        frame.controls = [{ role: 'button', label: 'Copy link', x: 90, y: 10 }];
      }
    } else {
      frame.controls = [{ role: 'button', label: expanded ? 'Hide details' : 'View details', x: 60, y: 10 }];
    }
    return frame;
  });

  assert.throws(() => parser(command, { inspectRow: row, limit: 1 }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(command, { inspectRow: { ...row, rowIndex: 0 } }), /EDITORS_SPEC_INVALID/u);
  await assert.rejects(run({ ...row, id: first }), /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(toggles, [], 'an identically named file cannot open the panel');
  assert.deepEqual(await run(row), { kind: 'drive-recent', item: row, representation: 'selected_row_details' });
  assert.equal(selected, 2);
  assert.deepEqual(toggles, [2]);
  assert.deepEqual((await run(row)).item, row);
  assert.deepEqual(toggles, [2], 'an already open details panel stays open');

  expanded = false;
  loseSelection = true;
  await assert.rejects(run(row), /EDITORS_TARGET_UNVERIFIED/u);
});

test('the materialized Drive connector search translates supported filters and preserves sparse native pages', async t => {
  const command = 'search-drive';
  const directory = await mkdtemp(join(tmpdir(), 'search-connector-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE',
    'SELECTED_CONTROL_MATCH'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const requestedQueries = [], copied = [];
  const refs = [docUrl, folderUrl, 'https://drive.google.com/file/d/synthetic_search_binary/view'];
  const childFolderUrl = 'https://drive.google.com/drive/folders/synthetic_child_folder';
  const sharedUrl = 'https://drive.google.com/drive/shared-with-me';
  const committedSharedUrl = sharedUrl.replace('/drive/', '/drive/u/0/');
  let url, selected, sessionId = 'private', verified = true, requestedFolder;
  let sharedListing = committedSharedUrl, sharedRows = refs;
  let names;
  const selectedReference = () => new URL(url).pathname.startsWith('/drive/folders/') && selected === 2
    ? childFolderUrl : refs[selected - 1];
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      url = args.url;
      requestedQueries.push(new URL(url).searchParams.get('q'));
      if (new URL(url).pathname.startsWith('/drive/folders/')) requestedFolder = url;
      if (url === sharedUrl) url = sharedListing;
      selected = 0;
    } else if (operation === 'click') {
      selected = args.x;
    } else if (operation === 'capture-copy-link') {
      assert.equal(args.x, 90);
      assert.ok(selected);
      copied.push(selectedReference());
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: copied.at(-1) };
    } else assert.equal(operation, 'read-text', 'a metadata page never downloads or hydrates result contents');
    const rows = args.controlView === 'rows';
    const entries = url === sharedListing ? sharedRows : refs;
    if (args.controlMatch) {
      assert.equal(args.expectedPageUrl, url);
      assert.equal(args.controlMatch.requiredSelection.attribute, 'data-id');
      assert.ok(new URL(selectedReference()).pathname.split('/').includes(args.controlMatch.requiredSelection.value));
    }
    const controls = rows ? entries.map((_, index) => ({
      role: 'row', label: names?.[index] ?? 'Same display name', rowIndex: index + 1,
      selected: selected === index + 1, x: index + 1, y: 30,
    })) : [...(args.controlMatch ? [] : [{ role: 'radio', label: 'List', checked: true, x: 85, y: 10 }]),
      { role: 'button', label: 'Copy link', x: 90, y: 10 }];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, frameId: 'native',
      pageVerified: verified && args.expectedPageUrl === url,
      ...(verified && { documentReference: url, pageUrl: url }), text: '', controls, nextControlsOffset: null,
      scanLimited: false, ...(rows ? { rowViewport: { top: 0, remaining: 0, rowCount: entries.length, height: 100 } } : {}) };
  });
  const run = spec => packaged.runEditors([command, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
  });
  const query = 'Fixture & title:"Same display name"';
  const plain = await run({ query, topn: 2, best_effort_fetch: false });
  assert.equal(plain.state, 'ready');
  assert.deepEqual(plain.items.map(item => [item.kind, item.url]), [['document', docUrl], ['drive-folder', folderUrl]]);
  assert.equal(requestedQueries.at(-1), query);
  assert.ok(plain.next_page_token);

  const typed = { query, item_type: 'folder', topn: 1, best_effort_fetch: true };
  const first = await run(typed);
  assert.equal(first.state, 'ready');
  assert.equal(requestedQueries.at(-1), 'type:folder ' + query);
  assert.deepEqual(first.items, []);
  assert.ok(first.next_page_token, 'a page of excluded links still advances the original cursor');
  const next = await run({ ...typed, page_token: first.next_page_token });
  assert.deepEqual(next.items.map(item => [item.kind, item.id, item.url]), [['drive-folder', 'synthetic_folder_1234', folderUrl]]);
  assert.ok(next.next_page_token);
  const last = await run({ ...typed, page_token: next.next_page_token });
  assert.deepEqual(last.items, []);
  assert.equal(last.next_page_token, null);
  assert.equal((await run({ item_type: 'folder' })).items[0].url, folderUrl);
  assert.equal(requestedQueries.at(-1), 'type:folder');
  const documents = await run({ item_type: 'document', query, topn: 2, best_effort_fetch: true });
  assert.equal(requestedQueries.at(-1), 'type:document ' + query);
  assert.deepEqual(documents.items.map(item => item.url), [docUrl]);
  assert.ok(documents.next_page_token);
  const images = await run({ item_type: 'image', best_effort_fetch: true });
  assert.equal(requestedQueries.at(-1), 'type:image');
  assert.deepEqual(images.items.map(item => item.url), [refs[2]]);
  const owned = { topn: 1, special_filter_query_str:
    "starred = true and 'owner@example.test' in owners and mimeType = 'application/vnd.google-apps.folder'" };
  const eligible = await run(owned);
  assert.equal(requestedQueries.at(-1), 'type:folder owner:owner@example.test is:starred');
  assert.deepEqual(eligible.items, []);
  assert.ok(eligible.next_page_token);
  assert.deepEqual((await run({ ...owned, page_token: eligible.next_page_token })).items.map(item => item.url), [folderUrl]);
  assert.equal((await run({ ...owned, special_filter_query_str: "'me' in owners", page_token: eligible.next_page_token })).code,
    'EDITORS_TARGET_UNVERIFIED');

  const trashed = { topn: 1, query: 'Retired fixture', special_filter_query_str: "trashed = true and 'me' in owners" };
  const inTrash = await run(trashed);
  assert.equal(requestedQueries.at(-1), 'owner:me is:trashed Retired fixture');
  assert.deepEqual(inTrash.items.map(item => item.url), [docUrl]);
  assert.ok(inTrash.next_page_token);
  const trashNext = await run({ ...trashed, page_token: inTrash.next_page_token });
  assert.deepEqual(trashNext.items.map(item => item.url), [folderUrl]);
  assert.equal((await run({ ...trashed, special_filter_query_str: "'me' in owners", page_token: inTrash.next_page_token })).code,
    'EDITORS_TARGET_UNVERIFIED');

  const modificationWindow = { topn: 1, query,
    special_filter_query_str: "modifiedTime > '2026-12-08T03:00:00+03:00' and modifiedTime > '2026-12-07T23:59:59Z'"
      + " and modifiedTime < '2026-12-08T23:59:59' and modifiedTime < '2026-12-09T01:00:00Z' and 'me' in owners" };
  const byModification = await run(modificationWindow);
  assert.equal(byModification.state, 'ready');
  assert.equal(requestedQueries.at(-1), 'owner:me after:2026-12-08T00:00:00Z before:2026-12-08T23:59:59Z ' + query);
  assert.deepEqual(byModification.items.map(item => item.url), [docUrl]);
  assert.ok(byModification.next_page_token);
  const equivalent = "modifiedTime < '2026-12-08T23:59:59Z' and 'me' in owners and modifiedTime > '2026-12-08T00:00:00Z'";
  const modifiedNext = await run({ ...modificationWindow, special_filter_query_str: equivalent,
    page_token: byModification.next_page_token });
  assert.deepEqual(modifiedNext.items.map(item => item.url), [folderUrl]);
  assert.equal((await run({ ...modificationWindow, page_token: byModification.next_page_token,
    special_filter_query_str: equivalent.replace('23:59:59Z', '20:00:00Z') })).code, 'EDITORS_TARGET_UNVERIFIED');
  const preflightCount = requestedQueries.length;
  for (const spec of [
    { query, special_filter_query_str: "modifiedTime > '2026-02-31T12:00:00Z'" },
    { query, special_filter_query_str: "modifiedTime >= '2026-12-08T00:00:00Z'" },
    { query, special_filter_query_str: "modifiedTime < '2026-12-08T12:00:00.001Z'" },
    { ...modificationWindow, query: query + ' after:2026-12-09' },
  ]) {
    assert.equal((await run(spec)).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal(requestedQueries.length, preflightCount);

  const parentSearch = { topn: 1, special_filter_query_str: "'synthetic_folder_1234' in parents" };
  const inFolder = await run(parentSearch);
  assert.equal(inFolder.state, 'ready');
  assert.equal(requestedFolder, folderUrl);
  assert.equal(inFolder.url, folderUrl);
  assert.equal(inFolder.representation, 'drive_folder_page');
  assert.deepEqual(inFolder.items.map(item => item.url), [docUrl]);
  assert.ok(inFolder.next_page_token);
  const inFolderNext = await run({ ...parentSearch, page_token: inFolder.next_page_token });
  assert.deepEqual(inFolderNext.items.map(item => item.url), [childFolderUrl]);
  assert.equal((await run({ ...parentSearch, special_filter_query_str: "'other_synthetic_folder' in parents",
    page_token: inFolder.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  const rootParent = await run({ ...parentSearch, special_filter_query_str: "'root' in parents" });
  assert.equal(rootParent.url, 'https://drive.google.com/drive/my-drive');
  assert.deepEqual((await run({ ...parentSearch, best_effort_fetch: true })).items.map(item => item.textFetch), ['host_required']);
  const typedParent = { ...parentSearch, item_type: 'folder', best_effort_fetch: true };
  const foldersFirstPage = await run(typedParent);
  assert.deepEqual(foldersFirstPage.items, []);
  assert.ok(foldersFirstPage.next_page_token);
  const foldersSecondPage = await run({ ...typedParent, page_token: foldersFirstPage.next_page_token });
  assert.deepEqual(foldersSecondPage.items.map(item => [item.url, item.mimeType, item.textFetch]),
    [[childFolderUrl, 'application/vnd.google-apps.folder', undefined]]);
  assert.equal((await run({ ...parentSearch, page_token: foldersFirstPage.next_page_token })).code,
    'EDITORS_TARGET_UNVERIFIED');
  const rootFolders = await run({ ...typedParent, topn: 3, special_filter_query_str: "'root' in parents" });
  assert.deepEqual(rootFolders.items.map(item => [item.url, item.textFetch]), [[folderUrl, undefined]]);
  const beforeBadParent = requestedQueries.length;
  for (const extra of [{ query }, { item_type: 'document' },
    { special_filter_query_str: "'synthetic_folder_1234' in parents and starred = true" }]) {
    assert.equal((await run({ ...parentSearch, ...extra })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal(requestedQueries.length, beforeBadParent);

  const sharedSearch = { topn: 1, special_filter_query_str: 'sharedWithMe' };
  const sharedFirst = await run(sharedSearch);
  assert.equal(sharedFirst.kind, 'drive-shared-with-me');
  assert.equal(url, committedSharedUrl);
  assert.deepEqual(sharedFirst.items.map(row => row.url), [docUrl]);
  assert.ok(sharedFirst.next_page_token);
  const sharedNext = await run({ ...sharedSearch, special_filter_query_str: 'sharedWithMe = true',
    page_token: sharedFirst.next_page_token });
  assert.deepEqual(sharedNext.items.map(row => row.url), [folderUrl]);
  assert.equal((await run({ ...parentSearch, page_token: sharedFirst.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run({ ...sharedSearch, page_token: inFolder.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  const sharedCopies = copied.length;
  sharedRows = [];
  const emptyShared = await run(sharedSearch);
  assert.equal(emptyShared.state, 'ready');
  assert.deepEqual(emptyShared.items, []);
  assert.equal(emptyShared.next_page_token, null);
  assert.equal((await run({ ...sharedSearch, page_token: sharedFirst.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  sharedRows = refs;
  sharedListing = sharedUrl.replace('/drive/', '/drive/u/1/');
  assert.equal((await run(sharedSearch)).code, 'EDITORS_TARGET_UNVERIFIED');
  sharedListing = committedSharedUrl;
  sessionId = 'unrelated-owner-session';
  assert.equal((await run({ ...sharedSearch, page_token: sharedFirst.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  sessionId = 'private';
  assert.equal(copied.length, sharedCopies);
  const beforeUnsupportedShared = requestedQueries.length;
  for (const extra of [{ special_filter_query_str: 'sharedWithMe = false' }, { query },
    { special_filter_query_str: sharedSearch.special_filter_query_str + " and 'synthetic_folder_1234' in parents" },
    { special_filter_query_str: sharedSearch.special_filter_query_str + " and 'me' in owners" }]) {
    assert.equal((await run({ ...sharedSearch, ...extra })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal((await run({ ...sharedSearch, page_token: 'invalid' })).code, 'EDITORS_SPEC_INVALID');
  assert.equal(requestedQueries.length, beforeUnsupportedShared);

  const exactName = "Owner's notes and budget";
  const nameClause = "name = 'Owner\\'s notes and budget'";
  names = [exactName + ' copy', exactName, exactName];
  const byName = { topn: 1, special_filter_query_str: nameClause + " AND 'me' in owners" };
  const copiesBeforeName = copied.length;
  const similar = await run(byName);
  assert.equal(similar.state, 'ready');
  assert.equal(requestedQueries.at(-1), 'owner:me title:"Owner\'s notes and budget"');
  assert.deepEqual(similar.items, []);
  assert.ok(similar.next_page_token);
  assert.equal(copied.length, copiesBeforeName, 'the similar name must not authorize Copy link');
  const exact = await run({ ...byName, page_token: similar.next_page_token });
  assert.deepEqual(exact.items.map(row => [row.name, row.url]), [[exactName, folderUrl]]);
  const duplicate = await run({ ...byName, page_token: exact.next_page_token });
  assert.deepEqual(duplicate.items.map(row => [row.name, row.url]), [[exactName, refs[2]]]);
  assert.equal(duplicate.next_page_token, null, 'equal names still refer to separate IDs');

  const folderWithName = { ...parentSearch, special_filter_query_str: parentSearch.special_filter_query_str + ' and ' + nameClause };
  const folderSimilar = await run(folderWithName);
  assert.deepEqual(folderSimilar.items, []);
  assert.equal(requestedFolder, folderUrl);
  const folderNamed = await run({ ...folderWithName, page_token: folderSimilar.next_page_token });
  assert.deepEqual(folderNamed.items.map(row => [row.name, row.url]), [[exactName, childFolderUrl]]);
  assert.equal((await run({ ...parentSearch, page_token: folderSimilar.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  const sharedWithName = { ...sharedSearch, special_filter_query_str: sharedSearch.special_filter_query_str + ' and ' + nameClause };
  const sharedSimilar = await run(sharedWithName);
  assert.deepEqual(sharedSimilar.items, []);
  const sharedNamed = await run({ ...sharedWithName, page_token: sharedSimilar.next_page_token });
  assert.deepEqual(sharedNamed.items.map(row => [row.name, row.url]), [[exactName, folderUrl]]);
  assert.equal((await run({ ...sharedSearch, page_token: sharedSimilar.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');

  const beforeUnsupportedNames = requestedQueries.length;
  for (const spec of [
    { query: 'title:"Other name"', special_filter_query_str: nameClause },
    { special_filter_query_str: nameClause + " and name = 'Other name'" },
    { special_filter_query_str: "name = 'Unescaped son's title'" },
    { special_filter_query_str: 'name = \'A "quoted" title\'' },
  ]) {
    assert.equal((await run(spec)).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal(requestedQueries.length, beforeUnsupportedNames);
  names = undefined;

  const beforeBadCursor = copied.length;
  assert.equal((await run({ ...typed, query: 'A different query', page_token: first.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  sessionId = 'unrelated-owner-session';
  assert.equal((await run({ ...typed, page_token: first.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  verified = false;
  assert.equal((await run(typed)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run(parentSearch)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(copied.length, beforeBadCursor);

  const beforeUnsupported = requestedQueries.length;
  for (const extra of [{ special_filter_query_str: 'trashed = false' }, { require_viewed_by_user: true },
    { special_filter_query_str: "starred = true or 'me' in owners" },
    { special_filter_query_str: "'first@example.test' in owners and 'second@example.test' in owners" },
    { special_filter_query_str: "starred = true and visibility = 'anyoneWithLink'" },
    { special_filter_query_str: 'starred = true and trashed = true' },
    { query: 'owner:another@example.test', special_filter_query_str: "'me' in owners" },
    { item_type: 'image', special_filter_query_str: "mimeType = 'application/vnd.google-apps.folder'" }]) {
    assert.equal((await run({ query, ...extra })).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal((await run({ query, topn: 1, limit: 1 })).code, 'EDITORS_SPEC_INVALID');
  assert.equal(requestedQueries.length, beforeUnsupported);
});

test('packed Drive MIME searches verify each exact file in its own properties panel', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'search-mime-connector-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE', 'EMBEDDED_TEXT',
    'SELECTED_CONTROL_MATCH'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const cases = [
    { mimeType: 'application/pdf', category: 'pdf', otherType: 'Microsoft Word', matchingType: 'PDF' },
    { mimeType: 'application/vnd.google-apps.document', route: 'document', category: 'document',
      otherType: 'Microsoft Word', matchingType: 'Google Docs' },
    { mimeType: 'application/vnd.google-apps.spreadsheet', route: 'spreadsheets', category: 'spreadsheet',
      otherType: 'Microsoft Excel', matchingType: 'Google Таблицы' },
    { mimeType: 'application/vnd.google-apps.presentation', route: 'presentation', category: 'presentation',
      otherType: 'Microsoft PowerPoint', matchingType: 'Google Slides' },
  ];
  let url, selected, reportPanel, files, title;
  const queries = [], panels = [], folders = [];
  const committedFolder = folderUrl.replace('/drive/folders/', '/drive/u/0/folders/');
  const sharedUrl = 'https://drive.google.com/drive/shared-with-me';
  const listPage = () => new URL(url).pathname === '/drive/search' || url === committedFolder || url === sharedUrl;
  host.useFixture(async ({ operation, args, referenceRoutes }) => {
    let documentReference, sessionId = 'same-protected-owner';
    if (operation === 'navigate') {
      url = args.url;
      selected = 0;
      if (new URL(url).pathname === '/drive/search') queries.push(new URL(url).searchParams.get('q'));
      if (url === folderUrl) { folders.push(url); url = committedFolder; }
    } else if (operation === 'click') {
      assert.equal(listPage(), true);
      selected = args.x;
    } else if (operation === 'capture-copy-link') {
      assert.equal(args.x, 90);
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: files[selected - 1].ref };
    } else assert.equal(operation, 'read-text', 'a metadata-only MIME search neither downloads nor writes content');
    let text = '', controls = [];
    const list = args.controlView === 'rows';
    if (args.embeddedTextPath) {
      assert.equal(args.embeddedTextPath, '/odp/embed');
      assert.ok(referenceRoutes.some(route => route.origin === 'https://drive.google.com'
        && route.prefix === '/file/d/' && route.readPanelPaths.includes(args.embeddedTextPath)));
      const file = files.find(item => url.split('?')[0] === item.viewer);
      assert.ok(file, 'read the viewer of the exact native row link');
      panels.push(file.id);
      documentReference = reportPanel === 'foreign-file' ? url.replace(file.id, 'different_synthetic_file') : url;
      if (reportPanel === 'foreign-session') sessionId = 'foreign-owner';
      text = `File details\nType\n${file.type}`;
    } else if (args.controlMatch) {
      assert.equal(args.expectedPageUrl, url, 'named folders bind the native committed route');
      assert.deepEqual(args.controlMatch.requiredSelection, { role: 'row', attribute: 'data-id', value: files[selected - 1].id });
      if (reportPanel !== 'foreign-row') controls = [{ role: 'button', label: 'Copy link', x: 90, y: 10 }];
    } else if (list) {
      controls = files.map((_, index) => ({ role: 'row', label: title, rowIndex: index + 1,
        selected: selected === index + 1, x: index + 1, y: 30 }));
    } else if (listPage()) {
      controls = [{ role: 'radio', label: 'List', checked: true, x: 85, y: 10 },
        { role: 'button', label: 'Copy link', x: 90, y: 10 }];
    }
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, frameId: 'native', documentReference: documentReference ?? url,
      pageUrl: url, pageVerified: args.expectedPageUrl === url, title, text, controls,
      nextOffset: null, scanLimited: false, nextControlsOffset: null,
      ...(args.embeddedTextPath && { embeddedTextPath: args.embeddedTextPath }),
      ...(list && { rowViewport: { top: 0, remaining: 0, rowCount: files.length, height: 100 } }) };
  });
  const run = input => packaged.runEditors(['search-drive', '--spec', JSON.stringify(input)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
  });
  const parentTerm = "'synthetic_folder_1234' in parents";
  for (const { mimeType, route, category, otherType, matchingType } of cases) {
    title = category === 'pdf' ? 'Same title.pdf' : 'Same title';
    files = [otherType, matchingType].map((type, index) => {
      const id = `synthetic_mime_${category}_${index}`;
      const viewer = `https://drive.google.com/file/d/${id}/view`;
      return { id, type, ref: route ? `https://docs.google.com/${route}/d/${id}/edit` : viewer, viewer };
    });
    const input = { topn: 1, query: 'Fixture', special_filter_query_str: `'me' in owners and mimeType = '${mimeType}'` };
    const first = await run(input);
    assert.equal(first.state, 'ready', JSON.stringify(first));
    assert.equal(queries.at(-1), `type:${category} owner:me Fixture`);
    assert.deepEqual(first.items, [], 'a lookalike with a different native type does not match');
    assert.ok(first.next_page_token);
    const last = await run({ ...input, page_token: first.next_page_token });
    assert.equal(last.state, 'ready', JSON.stringify(last));
    assert.deepEqual(last.items.map(row => [row.id, row.mimeType, row.url]), [[files[1].id, mimeType, files[1].ref]]);
    assert.deepEqual(panels.slice(-2), files.map(file => file.id));
    assert.equal(last.next_page_token, null);
    if (category === 'document') {
      const typed = await run({ ...input, topn: 2, item_type: 'document', best_effort_fetch: true });
      assert.deepEqual(typed.items.map(row => [row.id, row.textFetch]), [[files[1].id, undefined]]);
      const typedInFolder = { topn: 1, item_type: 'document', best_effort_fetch: true,
        special_filter_query_str: `'synthetic_folder_1234' in parents and mimeType = '${mimeType}'` };
      const officePage = await run(typedInFolder);
      assert.equal(officePage.url, folderUrl);
      assert.deepEqual(officePage.items, [], 'the typed folder route still excludes Office originals');
      assert.ok(officePage.next_page_token);
      const nativePage = await run({ ...typedInFolder, page_token: officePage.next_page_token });
      assert.deepEqual(nativePage.items.map(row => [row.id, row.mimeType, row.textFetch]), [[files[1].id, mimeType, undefined]]);
    }
    if (category === 'pdf') {
      // These collections have no PDF chip, so the exact properties have
      // to exclude the same-name original in the first source page.
      for (const [clause, kind] of [[parentTerm, 'drive-folder'], ['sharedWithMe', 'drive-shared-with-me']]) {
        const collection = { topn: 1, special_filter_query_str: `${clause} and mimeType = '${mimeType}'` };
        const firstPage = await run(collection);
        assert.equal(firstPage.kind, kind);
        if (kind === 'drive-folder') assert.equal(firstPage.url, folderUrl);
        assert.deepEqual(firstPage.items, []);
        assert.ok(firstPage.next_page_token);
        const pdfPage = await run({ ...collection, page_token: firstPage.next_page_token });
        assert.deepEqual(pdfPage.items.map(row => [row.id, row.mimeType]), [[files[1].id, mimeType]]);
        assert.equal(pdfPage.next_page_token, null);
      }
      assert.equal((await run({ ...input, item_type: 'pdf' })).code, 'EDITORS_SPEC_INVALID');
      assert.equal((await run({ ...input, item_type: 'document' })).code, 'EDITORS_UI_UNSUPPORTED');
    }
    const noTimeForText = await run({ ...input, topn: 2, best_effort_fetch: true, fetch_ttl: 0 });
    assert.deepEqual(noTimeForText.items.map(row => [row.id, row.textFetch]), [[files[1].id, 'deadline']]);
    // Both queries use the exact same native web URL, but the second call
    // asks for a different projection and cannot reuse the MIME token.
    const legacy = await run({ topn: 1, query: `type:${category} owner:me Fixture`, page_token: first.next_page_token });
    assert.equal(legacy.code, 'EDITORS_TARGET_UNVERIFIED');
    const beforeForeignRow = panels.length;
    reportPanel = 'foreign-row';
    assert.equal((await run(input)).code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(panels.length, beforeForeignRow, 'a shortcut pointing to the expected link cannot become the native row');
    for (const [mode, code] of [['foreign-file', 'EDITORS_TARGET_UNVERIFIED'], ['foreign-session', 'EDITORS_SESSION_CHANGED']]) {
      reportPanel = mode;
      assert.equal((await run({ ...input, topn: 2 })).code, code);
    }
    reportPanel = undefined;
  }
  const inParent = { topn: 1, special_filter_query_str: parentTerm + " and mimeType = 'application/vnd.google-apps.presentation'" };
  const firstInParent = await run(inParent);
  assert.equal(firstInParent.state, 'ready', JSON.stringify(firstInParent));
  assert.equal(firstInParent.url, folderUrl);
  assert.deepEqual(firstInParent.items, []);
  const verifiedChild = await run({ ...inParent, page_token: firstInParent.next_page_token });
  assert.deepEqual(verifiedChild.items.map(row => [row.id, row.mimeType]), [[files[1].id, 'application/vnd.google-apps.presentation']]);
  assert.equal((await run({ ...inParent, special_filter_query_str: parentTerm,
    page_token: firstInParent.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  const childFolder = 'https://drive.google.com/drive/folders/synthetic_child_folder';
  files.push({ id: 'synthetic_child_folder', ref: childFolder });
  const beforePanel = panels.length;
  const onlyFolders = await run({ topn: 3, special_filter_query_str: parentTerm + " and mimeType = 'application/vnd.google-apps.folder'" });
  assert.deepEqual(onlyFolders.items.map(row => row.url), [childFolder]);
  assert.equal(panels.length, beforePanel, 'folder type already follows from the native row link');
  const sharedMime = { topn: 1, special_filter_query_str: "sharedWithMe and mimeType = 'application/vnd.google-apps.presentation'" };
  const firstSharedMime = await run(sharedMime);
  assert.equal(firstSharedMime.state, 'ready', JSON.stringify(firstSharedMime));
  assert.deepEqual(firstSharedMime.items, []);
  assert.ok(firstSharedMime.next_page_token);
  const nextSharedMime = await run({ ...sharedMime, page_token: firstSharedMime.next_page_token });
  assert.deepEqual(nextSharedMime.items.map(row => [row.id, row.mimeType]), [[files[1].id, 'application/vnd.google-apps.presentation']]);
  assert.equal((await run({ ...sharedMime, special_filter_query_str: 'sharedWithMe',
    page_token: firstSharedMime.next_page_token })).code, 'EDITORS_TARGET_UNVERIFIED');
  const sharedFolders = await run({ topn: 3, item_type: 'folder', special_filter_query_str: 'sharedWithMe' });
  assert.deepEqual(sharedFolders.items.map(row => row.url), [childFolder]);
  const before = queries.length, beforeFolders = folders.length;
  for (const invalid of [{ item_type: 'image', special_filter_query_str: "mimeType = 'application/vnd.google-apps.document'" },
    { special_filter_query_str: "mimeType = 'application/vnd.google-apps.document' and mimeType = 'application/vnd.google-apps.spreadsheet'" },
    { special_filter_query_str: parentTerm + " and 'other_synthetic_folder' in parents" },
    { query: 'Fixture', special_filter_query_str: inParent.special_filter_query_str },
    { query: 'type:presentation', special_filter_query_str: "mimeType = 'application/vnd.google-apps.spreadsheet'" }]) {
    assert.equal((await run(invalid)).code, 'EDITORS_UI_UNSUPPORTED');
  }
  assert.equal(queries.length, before, 'conflicting clauses never dispatch a broader search');
  assert.equal(folders.length, beforeFolders);
});

test('Drive legacy search hydrates verified text in the same owner without changing metadata pagination', async t => {
  const command = 'search-drive';
  const directory = await mkdtemp(join(tmpdir(), 'search-native-hydration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const receipts = join(directory, 'attachments');
  await mkdir(receipts);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE', 'ATTACHMENT_FILE',
    'TEMPORARY_DOWNLOAD'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name, name === 'TEMPORARY_DOWNLOAD' ? 2 : undefined)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const exactDoc = docUrl + '?tab=t.fixture', protectedDoc = exactDoc + '&resourcekey=0-private-lookup';
  const denied = 'https://docs.google.com/document/d/synthetic_denied_1234/edit?tab=t.fixture';
  const deck = 'https://docs.google.com/presentation/d/synthetic_deck_1234/edit';
  const book = sheetUrl.split('#')[0];
  const txt = 'https://drive.google.com/file/d/synthetic_plain_1234/view';
  const png = 'https://drive.google.com/file/d/synthetic_image_1234/view';
  const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const pptxMime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const rows = [
    { url: protectedDoc, reference: exactDoc, name: 'Same title', mime: 'text/plain', text: 'Verified doc 🎯', label: 'Plain Text (.txt)' },
    { url: denied, reference: denied, name: 'Same title' },
    { url: book, reference: sheetUrl, name: 'Workbook', mime: xlsxMime, label: 'Microsoft Excel (.xlsx)', bytes: fixtureArchive({
      'xl/workbook.xml': '<workbook><sheets><sheet name="Budget" sheetId="1" r:id="r1"/>'
        + '<sheet name="Hidden" state="hidden" sheetId="2" r:id="r2"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Type="ooxml/worksheet" Target="worksheets/sheet1.xml"/>'
        + '<Relationship Id="r2" Type="ooxml/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="4"><c r="C4"><v>99</v></c></row></sheetData></worksheet>',
      'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1"><v>123456</v></c></row></sheetData></worksheet>',
    }) },
    { url: deck, reference: deck, name: 'Deck', mime: pptxMime, label: 'Microsoft PowerPoint (.pptx)', bytes: fixtureArchive({
      'ppt/presentation.xml': '<p:presentation><p:sldId r:id="r1"/></p:presentation>',
      'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Type="urn:test/slide" Target="slides/slide1.xml"/></Relationships>',
      'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Verified slide</a:t></a:r></a:p></p:sld>',
    }) },
    { url: txt, reference: txt, name: 'Plain.txt', mime: 'text/plain', text: 'Verified TXT' },
    { url: png, reference: png, name: 'Preview.png' },
    { url: folderUrl, reference: folderUrl, name: 'Folder' },
  ];
  function fixture({ switchOwner = false, veryLong = false } = {}) {
    let url, menu, selected;
    const opened = [], downloaded = [], files = [];
    const el = (label, x, role) => ({ label, x, y: 1, role });
    host.useFixture(async ({ operation, args, attachmentFilePolicy }) => {
      if (operation === 'navigate') {
        url = args.url;
        menu = 0;
        selected = undefined;
        if (url !== undefined && !new URL(url).pathname.startsWith('/drive/search')) opened.push(url);
      }
      const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'native-owner', frameId: 'private-frame',
        controls: [], text: '', nextOffset: null, nextControlsOffset: null, scanLimited: false };

      if (new URL(url).pathname.startsWith('/drive/search')) {
        const view = { ...frame, pageVerified: args.expectedPageUrl === url };
        if (operation === 'click') {
          selected = args.x;
          return view;
        }
        if (operation === 'capture-copy-link') {
          return { ...frame, kind: 'trelio.browser-copied-reference/v1', url: rows[selected - 1].url };
        }
        assert.ok(['navigate', 'read-text'].includes(operation), 'A catalogue page cannot download content');
        if (args.controlView !== 'rows') return { ...view, controls: [el('Copy link', 90, 'button')] };
        return { ...view, rowViewport: { top: 0, remaining: 0, height: 100, rowCount: rows.length },
          controls: rows.map(({ name }, i) => ({ ...el(name, i + 1, 'row'), rowIndex: i + 1, selected: selected === i + 1 })) };
      }

      const row = rows.find(row => row.url === url);
      assert.ok(row, 'Only the native copied link can open a file');
      assert.ok(url !== png && url !== folderUrl, 'Folder and nontext binary are metadata only');
      const view = { ...frame, documentReference: row.reference, title: row.name + ' - Google Drive' };
      if (switchOwner && url === protectedDoc) return { ...view, sessionId: 'unrelated-owner' };
      if (url === denied) return { ...frame, text: 'You need access' };
      if (operation === 'click') {
        assert.ok(url !== txt);
        assert.equal(args.x, menu + 1);
        menu++;
        return view;
      }
      if (operation === 'download-attachment') {
        if (url === txt) {
          assert.deepEqual(attachmentFilePolicy, { origins: [] });
          assert.equal(args.temporaryMimeType, null);
        } else {
          assert.equal(menu, 2);
          assert.equal(args.temporaryMimeType, row.mime);
        }
        downloaded.push(row.reference);
        const filePath = join(receipts, `00000000-0000-4000-8000-${String(downloaded.length).padStart(12, '0')}.bin`);
        files.push(filePath);
        const bytes = row.bytes ?? Buffer.from(veryLong && url === protectedDoc ? '\\'.repeat(6500) : row.text);
        await writeFile(filePath, bytes, { mode: 0o600 });
        return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: view.sessionId, mimeType: row.mime,
          filePath, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
          expiresAt: Date.now() + 60_000 };
      }
      assert.ok(['navigate', 'read-text'].includes(operation));
      const label = url === txt ? 'Download' : ['File', 'Download', row.label][menu];
      const shown = !args.controlQuery || label.toLowerCase().includes(args.controlQuery.toLowerCase());
      return { ...view, controls: shown ? [el(label, menu + 1, url === txt ? 'button' : 'menuitem')] : [] };
    });
    return { opened, downloaded, files };
  }
  const input = { query: 'Read through browser', topn: 7, best_effort_fetch: true };
  const run = (spec = input) => packaged.runEditors([command, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
  });
  const complete = fixture();
  const result = await run();
  assert.equal(result.state, 'ready');
  assert.deepEqual(result.items.map(item => item.textFetch),
    ['verified', 'unavailable', 'verified', 'verified', 'verified', 'unsupported_type', 'unsupported_type']);
  assert.deepEqual(result.items.map(item => item.text),
    ['Verified doc 🎯', undefined, '["Budget"]\nC4\t99', 'Verified slide', 'Verified TXT', undefined, undefined]);
  assert.equal(result.items[0].textScope, 'tab');
  assert.equal(result.items[0].textTabId, 't.fixture');
  assert.equal(result.items[2].textScope, 'visible_workbook');
  assert.equal(result.items[2].omittedHiddenSheets, 1);
  assert.deepEqual(complete.opened, [protectedDoc, denied, book, deck, txt]);
  assert.deepEqual(complete.downloaded, [exactDoc, sheetUrl, deck, txt]);
  const printed = JSON.stringify(result);
  for (const hidden of ['0-private-lookup', '123456', ...complete.files]) {
    assert.ok(!printed.includes(hidden));
  }
  for (const path of complete.files) await assert.rejects(readFile(path), { code: 'ENOENT' });

  const first = fixture();
  const page = await run({ ...input, topn: 1 });
  assert.ok(page.next_page_token);
  const after = await run({ ...input, page_token: page.next_page_token });
  assert.equal(after.next_page_token, null);
  assert.equal(after.items.length, 6);
  assert.ok(after.items.every(item => !Object.hasOwn(item, 'textFetch')));
  assert.deepEqual(first.opened, [protectedDoc]);

  const metadata = fixture();
  const typed = await run({ ...input, item_type: 'document' });
  assert.ok(typed.items.every(item => !Object.hasOwn(item, 'textFetch')));
  assert.deepEqual((await run({ ...input, fetch_ttl: 0 })).items.map(item => item.textFetch), rows.map(() => 'deadline'));
  assert.equal((await run({ ...input, fetch_ttl: -1 })).code, 'EDITORS_SPEC_INVALID');
  assert.deepEqual(metadata.opened, []);

  const changed = fixture({ switchOwner: true });
  assert.deepEqual((await run()).items.map(item => item.textFetch), rows.map(() => 'session_changed'));
  assert.deepEqual(changed.opened, [protectedDoc]);
  assert.deepEqual(changed.downloaded, []);
  const large = fixture({ veryLong: true });
  const bounded = await run();
  assert.equal(bounded.items[0].textFetch, 'budget');
  assert.equal(Object.hasOwn(bounded.items[0], 'text'), false);
  assert.equal(bounded.items[4].text, 'Verified TXT', 'shorter succeeding files still fit');
  assert.deepEqual(large.downloaded, [exactDoc, sheetUrl, deck, txt]);
});

test('a Drive collection reports an empty result only after the expected page shows it', async () => {
  const command = 'search-drive';
  const spec = parser(command, { query: 'Missing QA name' });
  await assert.rejects(executeWorkflow(command, spec, async (op) => ({
    state: 'ready', sessionId: 'private', kind: 'trelio.browser-text/v1', frameId: 'native',
    pageVerified: op === 'navigate', controls: [], text: 'По вашему запросу не найдено ни одного объекта', scanLimited: false, nextControlsOffset: null,
  })), /EDITORS_TARGET_UNVERIFIED/u);
  let navigated = false;
  const result = await executeWorkflow(command, spec, async (op, args) => {
    if (op === 'navigate') navigated = true;
    else assert.equal(args.expectedPageUrl, spec.url);
    return { state: 'ready', sessionId: 'private', kind: 'trelio.browser-text/v1', frameId: 'native',
      pageVerified: navigated, controls: [], text: 'По вашему запросу не найдено ни одного объекта', scanLimited: false, nextControlsOffset: null };
  });
  assert.deepEqual(result, { kind: 'drive-search', items: [], rowCount: 0, nextCursor: null });
});

test('ordinary Drive versions select the exact ID, read an older row, and verify one upload by count and bytes', async t => {
  const fileId = 'revision_file_exact_01';
  const original = `https://drive.google.com/file/d/${fileId}/view`;
  const openById = `https://drive.google.com/open?id=${fileId}`;
  const unrelated = 'https://drive.google.com/file/d/revision_file_decoy_01/view';
  const name = 'Version 1';
  const updatedName = 'New file title';
  const directory = await mkdtemp(join(tmpdir(), 'editor-drive-revision-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const file = join(directory, name);
  const receiptDir = join(directory, 'attachments');
  await mkdir(receiptDir);
  const bytes = Buffer.from('new revision bytes');
  let previousBytes = Buffer.from('selected prior revision'), previousName = 'previous.txt';
  let previousMime = 'application/octet-stream';
  let visibleVersion, downloadVersion, versionTwoBytes;
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await writeFile(file, bytes);
  const saved = join(receiptDir, '8e308965-a56c-42d2-8e88-37dbd34f627a.txt');
  const captions = ['More actions', 'File information', 'Manage versions', 'Upload new version'];
  let page, menu = 0, selected = 0, versions = 3, uploads = 0, oldDownloads = 0, wrongBytes = false, rendering = false;
  let viewsAfterScroll, scrolls = 0, concurrentRevision = false, navigations = 0, currentDownloads = 0;
  let receivedInAnotherSession = false;
  let visibleName = name, renameDialog = false, renameDraft, renameClicks = 0, renameBlocked = false;
  const targets = [];
  async function perform(operation, args) {
    const sessionId = 'synthetic-drive-session';
    const ready = { state: 'ready', sessionId };
    if (operation === 'navigate') {
      navigations++;
      page = new URL(args.url === openById ? original : args.url);
      if (page.pathname === '/drive/search') assert.equal(page.searchParams.get('q'), `title:"${name}"`);
      else assert.equal(page.href, original);
      menu = 0;
      selected = 0;
      renameDialog = false;
      viewsAfterScroll = undefined;
    }
    if (operation === 'click') {
      if (args.y === 100) selected = args.x;
      else if (page.href === original && args.expectedButtonLabel === `Rename file ${visibleName}`) {
        assert.ok(currentDownloads > 0);
        if (renameBlocked) return { ...ready, state: 'error', reason: 'document_blocked' };
        renameDialog = true;
      } else if (page.href === original && args.expectedButtonLabel === 'OK') {
        assert.ok(renameDialog);
        assert.equal(++renameClicks, 1);
        visibleName = renameDraft;
        renameDialog = false;
        return { ...ready, state: 'error', reason: 'stale_frame' };
      }
      else if (args.expectedButtonLabel) {
        assert.equal(menu, 3);
        assert.equal(selected, 2);
        assert.equal(args.expectedButtonLabel, `More actions for version ${visibleVersion}`);
        downloadVersion = visibleVersion;
        menu = 4;
      } else {
        assert.equal(selected, 2, 'file actions must use the exact matched ID');
        assert.equal(args.x, 100 + menu);
        menu += 1;
      }
    }
    if (operation === 'key') {
      assert.ok(renameDialog);
      assert.match(args.key, /^(Meta|Control)\+A$/u);
    }
    if (operation === 'type-text') {
      assert.ok(renameDialog);
      renameDraft = args.text;
    }
    if (operation === 'scroll') {
      assert.equal(menu, 3);
      assert.equal(selected, 2);
      assert.ok(args.deltaY > 0);
      scrolls += 1;
      viewsAfterScroll = 0;
      return ready;
    }
    if (operation === 'capture-copy-link') {
      targets.push(selected);
      return { ...ready, kind: 'trelio.browser-copied-reference/v1', url: selected === 1 ? unrelated : original };
    }
    if (operation === 'upload-files-with-receipt') {
      assert.equal(menu, 3);
      assert.equal(selected, 2);
      assert.deepEqual(args.files, [file]);
      uploads += 1;
      versions += 1;
      rendering = true;
      return { ...ready, kind: 'trelio.browser-upload-receipt/v1', files: [{ sizeBytes: bytes.length, sha256 }],
        ...(receivedInAnotherSession ? { sessionId: 'unverified-drive-session' } : {}) };
    }
    if (operation === 'download-attachment') {
      const historical = page.pathname === '/drive/search';
      if (historical) {
        assert.equal(args.preparedAttachment, true);
        assert.equal(menu, 4);
        assert.equal(selected, 2);
        oldDownloads += 1;
      } else {
        assert.equal(page.href, original);
        currentDownloads++;
        if (uploads) {
          assert.equal(args.temporaryMimeType, null);
          assert.equal(Object.hasOwn(args, 'preparedAttachment'), false);
        } else {
          assert.equal(args.preparedAttachment, true);
          assert.equal(Object.hasOwn(args, 'temporaryMimeType'), false);
        }
        if (concurrentRevision) versions += 1;
      }
      const historicalContent = downloadVersion === 2 ? versionTwoBytes : previousBytes;
      const content = historical ? historicalContent : bytes;
      const digest = createHash('sha256').update(content).digest('hex');
      await writeFile(saved, content);
      return { ...ready, kind: 'trelio.browser-file/v1', reason: 'none', sizeBytes: content.length,
        sha256: wrongBytes ? '0'.repeat(64) : digest, expiresAt: Date.now() + 60_000,
        mimeType: historical ? previousMime : 'text/plain', filePath: saved };
    }
    const rows = args.controlView === 'rows';
    const items = Array.from({ length: versions }, (_, index) =>
      [index === 0 ? 'Current version' : `Version ${versions - index}`, index === 0 ? name : previousName,
        `13:0${versions - index}`, 'QA Editor'].join('\n'));
    // The first observation after the wheel still shows the previous button.
    // A second wheel at that point would skip the oldest row.
    visibleVersion = viewsAfterScroll !== undefined && viewsAfterScroll++ > 0 ? 1 : 2;
    const controls = rows ? [1, 2].map(position => ({ role: 'row', label: name, rowIndex: position,
      selected: selected === position, x: position, y: 100 })) : page.href === original
      ? renameDialog
        ? [{ role: 'button', label: 'OK', x: 25, y: 20 }, { role: 'button', label: 'Cancel', x: 30, y: 20 }]
        : [{ role: 'button', label: 'Download', x: 10, y: 10 },
          { role: 'button', label: `Rename file ${visibleName}`, x: 20, y: 20 }]
      : [
        { role: menu === 0 || menu === 3 ? 'button' : 'menuitem', label: menu === 4 ? 'Download' : captions[menu], x: 100 + menu, y: 110 },
        ...(menu === 3 ? [{ role: 'button', label: `More actions for version ${visibleVersion}`, x: 160, y: 110 }] : []),
        { role: 'button', label: 'Copy link', x: 30, y: 30 },
      ];
    const body = rendering ? [`Current version\n${name}`] : items;
    rendering = false;
    return { ...ready, kind: 'trelio.browser-text/v1', frameId: 'native', documentReference: page.href,
      pageVerified: args.expectedPageUrl === page.href, title: `${visibleName} - Google Drive`,
      text: renameDialog ? 'Rename' : menu >= 3
        ? ['Manage versions', 'About file versions', 'Upload new version', ...body, 'Close'].join('\n') : '',
      controls, scanLimited: false, nextOffset: null, nextControlsOffset: null,
      ...(rows ? { rowViewport: { rowCount: 2, top: 0, remaining: 0, height: 100 } } : {}) };
  }
  // The new whole-file entry point must produce a reference accepted by
  // the existing original-version reader within the same protected session.
  const list = (options = {}) => executeWorkflow('list-file-revisions',
    parser('list-file-revisions', { fileId, pageSize: 1, ...options }), perform, { driveCollectionControls: true });
  const legacy = await executeWorkflow('list-drive-file-versions',
    parser('list-drive-file-versions', { url: fileId, limit: 1 }), perform);
  const first = await list();
  assert.deepEqual(first, legacy);
  assert.equal(first.url, original);
  assert.equal(first.items[0].displayedAuthor, 'QA Editor');
  const second = await list({ pageToken: first.nextCursor, pageSize: 2 });
  assert.equal(second.items[0].revisionRef, first.previousRevisionRef);
  const oldest = second.items[1];
  assert.equal(oldest.displayedVersion, '1');
  assert.equal(second.nextCursor, null);
  assert.deepEqual(targets, [1, 2, 1, 2, 1, 2]);

  const fetch = () => executeWorkflow('fetch-drive-file-version',
    parser('fetch-drive-file-version', { url: fileId, revisionRef: oldest.revisionRef }), perform);
  const fetched = await fetch();
  assert.equal(fetched.revisionRef, oldest.revisionRef);
  assert.equal(fetched.text, previousBytes.toString('utf8'));
  assert.equal(fetched.displayedAuthor, oldest.displayedAuthor);
  assert.equal(fetched.displayedDate, oldest.displayedDate);
  await assert.rejects(readFile(saved), { code: 'ENOENT' });
  assert.equal(oldDownloads, 1);
  assert.equal(scrolls, 1);

  const fetchCurrent = (revisionRef) => executeWorkflow('fetch-drive-file-version',
    parser('fetch-drive-file-version', { url: fileId, revisionRef }), perform, { preparedAttachment: true });
  const current = await fetchCurrent(first.items[0].revisionRef);
  assert.equal(current.text, bytes.toString('utf8'));
  concurrentRevision = true;
  await assert.rejects(fetchCurrent(first.items[0].revisionRef), /EDITORS_TARGET_UNVERIFIED/u);
  concurrentRevision = false;

  const command = 'upload-drive-file-version';
  const connector = { fileId, file_uri: file, name: null, mime_type: null, addParents: null, removeParents: null };
  const legacyUpload = parser(command, { url: original, file });
  for (const address of [fileId, original, openById]) {
    assert.deepEqual(parser(command, { ...connector, fileId: address }), legacyUpload);
  }
  const folderUrl = 'https://drive.google.com/drive/folders/synthetic_versions_folder';
  assert.deepEqual(parser(command, { ...connector, folderUrl, fileId: openById + '&resourcekey=fixture-key' }),
    parser(command, { url: original + '?resourcekey=fixture-key', file, folderUrl }));

  // Use the packaged provider entry point and private JSON input. The fixture
  // exposes browser receipts only after the actual command accepts the spec.
  const packaged = await materializeEditors(join(directory, 'package'));
  const hostFile = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE',
    'FILE_UPLOAD_RECEIPT', 'ATTACHMENT_FILE', 'TEMPORARY_DOWNLOAD', 'LABELLED_BUTTON', 'PREPARED_ATTACHMENT'];
  await writeFile(new URL(hostFile), markers.map(feature =>
    visualHostMarker(feature, feature === 'TEMPORARY_DOWNLOAD' ? 2 : undefined)).join('\n') + `
    let driver;
    export function useFixture(value) { driver = value; }
    export const runVisualSession = ({ operation, args }) => driver(operation, args);
    export async function readSkillInput(stream) { let text = ''; for await (const chunk of stream) text += chunk; return JSON.parse(text); }
  `);
  const host = await import(hostFile);
  // An HTML observation can end either download. Exercise the packaged
  // capability negotiation and prove that neither path replays the click.
  const preload = 'https://drive.google.com/drive/preload';
  const refreshed = await list({ pageSize: 10 });
  const [latest, earliest] = [refreshed.items[0], refreshed.items.at(-1)];
  for (const [revision, pageUrl, stage] of [
    [latest, preload, 'drive_download_preload'],
    [earliest, preload, 'drive_download_preload'],
    [latest, 'https://example.org/drive/preload', 'drive_original_download'],
    [earliest, preload + '?private=value', 'drive_version_download'],
  ]) {
    let attempts = 0;
    host.useFixture(async (operation, args) => {
      if (operation !== 'download-attachment') return perform(operation, args);
      attempts++;
      assert.equal(args.preparedAttachment, true);
      assert.equal(Object.hasOwn(args, 'temporaryMimeType'), false);
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'synthetic-drive-session',
        pageUrl, text: 'private page contents' };
    });
    const reply = await packaged.runEditors(['fetch-drive-file-version', '--spec',
      JSON.stringify({ url: original, revisionRef: revision.revisionRef })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostFile,
    });
    assert.equal(reply.code, 'EDITORS_EXPORT_UNVERIFIED');
    assert.equal(reply.stage, stage);
    assert.equal(attempts, 1);
    assert.doesNotMatch(JSON.stringify(reply), /https:|private|synthetic-drive-session/u);
  }
  host.useFixture(perform);
  const update = input => packaged.runEditors([command, '--input-stdin'], { TRELIO_SKILL_ID: 'google-editors-web',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostFile, TRELIO_BROWSER_SESSION_MODULE_URL: hostFile }, Readable.from([JSON.stringify(input)]));
  const navigationCount = navigations;
  for (const change of [{ file_uri: null }, { file_uri: 'replacement.bin' }, { file_uri: pathToFileURL(file).href },
    { fileId: docUrl }, { fileId: folderUrl }, { fileId: openById + '&id=revision_file_decoy_01' },
    { name: ' ' }, { name: 'wrong\nname' }, { mime_type: 'text/plain' }, { addParents: fileId }, { removeParents: fileId },
    { url: original }, { file }]) {
    assert.match((await update({ ...connector, ...change })).code, /^EDITORS_(?:SPEC|TARGET)_INVALID$/u);
  }
  assert.equal(navigations, navigationCount);
  assert.equal(uploads, 0);
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(connector)]), /EDITORS_COMMAND_INVALID/u);

  const result = await update(connector);
  assert.deepEqual(result, { schemaVersion: 1, state: 'ready', kind: 'drive-file', id: fileId, name, url: original,
    outcome: 'verified', sizeBytes: bytes.length, sha256 });
  await assert.rejects(readFile(saved), { code: 'ENOENT' });
  assert.equal(uploads, 1);
  await assert.rejects(list({ pageToken: first.nextCursor }), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(fetch(), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(oldDownloads, 1, 'a stale revision reference cannot download a different version');
  // A file can be replaced and renamed. The selected history row names
  // a Word original, while the current bytes are plain text and the local
  // receipt path ends in .txt.
  previousName = 'Original.DOCX';
  const wordRevision = (await list({ pageSize: 10 })).items.at(-1);
  const oldText = 'first🌍\nleft\tright';
  const wordBody = '<w:p><w:r><w:t>first🌍</w:t></w:r></w:p><w:tbl><w:tr>'
    + ['left', 'right'].map(value => '<w:tc><w:p><w:r><w:t>' + value + '</w:t></w:r></w:p></w:tc>').join('')
    + '</w:tr></w:tbl>';
  previousBytes = docxFixture(wordBody);
  const readRevision = (revision, extra = {}) => packaged.runEditors(['fetch-drive-file-version', '--spec',
    JSON.stringify({ url: original, revisionRef: revision.revisionRef, ...extra })], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostFile,
  });
  const readWordRevision = extra => readRevision(wordRevision, extra);
  const firstWord = await readWordRevision({ limit: 6 });
  assert.equal(firstWord.text, 'first🌍');
  assert.equal(firstWord.nextOffset, 6);
  assert.equal(firstWord.representation, 'docx_main_body_text');
  assert.equal(firstWord.id, fileId);
  assert.equal(firstWord.revisionRef, wordRevision.revisionRef);
  assert.equal(firstWord.displayedAuthor, wordRevision.displayedAuthor);
  assert.equal(firstWord.displayedDate, wordRevision.displayedDate);
  assert.equal(firstWord.fileName, previousName);
  previousMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const continued = await readWordRevision({ offset: firstWord.nextOffset });
  assert.equal(firstWord.text + continued.text, oldText);
  assert.equal(continued.nextOffset, null);
  await assert.rejects(readFile(saved), { code: 'ENOENT' });

  const raw = await readWordRevision({ view: 'original' });
  assert.equal(raw.sha256, createHash('sha256').update(previousBytes).digest('hex'));
  assert.deepEqual(await readFile(raw.filePath), previousBytes);
  wrongBytes = true;
  const corrupt = await readWordRevision();
  assert.equal(corrupt.state, 'error');
  assert.equal(corrupt.text, undefined);
  wrongBytes = false;
  previousMime = 'application/pdf';
  assert.equal((await readWordRevision()).code, 'EDITORS_EXPORT_UNAVAILABLE');
  previousMime = 'application/octet-stream';
  previousBytes = docxFixture(wordBody, 'application/xml');
  assert.equal((await readWordRevision()).code, 'EDITORS_EXPORT_UNVERIFIED');
  previousBytes = docxFixture(wordBody + '<w:altChunk r:id="embedded"/>');
  assert.equal((await readWordRevision()).code, 'EDITORS_UI_UNSUPPORTED');

  // Two distinct historical rows have the same PowerPoint filename. Opening
  // by name or switching to the current TXT bytes would give the wrong text.
  const currentDownloadsBeforeDecks = currentDownloads;
  previousName = 'Slides.PPTX';
  previousBytes = pptxFixture({ secondText: 'old🌍' });
  versionTwoBytes = pptxFixture({ secondText: 'revised' });
  const history = (await list({ pageSize: 10 })).items;
  const olderDeck = history.at(-1), newerDeck = history.at(-2);
  assert.notEqual(olderDeck.revisionRef, newerDeck.revisionRef);
  const oldPage = await readRevision(olderDeck, { limit: 4 });
  assert.equal(oldPage.text, 'old🌍');
  assert.equal(oldPage.nextOffset, 4);
  assert.equal(oldPage.representation, 'pptx_slide_text');
  assert.equal(oldPage.id, fileId);
  assert.equal(oldPage.fileName, previousName);
  assert.equal(oldPage.revisionRef, olderDeck.revisionRef);
  assert.equal(oldPage.displayedDate, olderDeck.displayedDate);
  assert.equal(oldPage.displayedAuthor, olderDeck.displayedAuthor);
  previousMime = presentationMime;
  const remainder = await readRevision(olderDeck, { offset: oldPage.nextOffset });
  assert.equal(oldPage.text + remainder.text, 'old🌍\n\nfirst');
  assert.equal(remainder.nextOffset, null);
  const newer = await readRevision(newerDeck);
  assert.equal(newer.text, 'revised\n\nfirst');
  assert.equal(newer.revisionRef, newerDeck.revisionRef);
  assert.equal(currentDownloads, currentDownloadsBeforeDecks);
  await assert.rejects(readFile(saved), { code: 'ENOENT' });

  previousMime = 'application/pdf';
  assert.equal((await readRevision(olderDeck)).code, 'EDITORS_EXPORT_UNAVAILABLE');
  previousMime = 'application/octet-stream';
  previousBytes = docxFixture(wordBody);
  assert.equal((await readRevision(olderDeck)).code, 'EDITORS_EXPORT_UNVERIFIED');

  wrongBytes = true;
  const unknown = await update({ fileId: original, file_uri: file, name: updatedName });
  assert.equal(unknown.outcome, 'unknown');
  assert.equal(unknown.reference?.url, original);
  assert.equal(uploads, 2, 'a mismatched receipt cannot replay the Drive upload');
  receivedInAnotherSession = true;
  const downloadsBeforeForeignReceipt = currentDownloads;
  const foreignReceipt = await update(connector);
  assert.equal(foreignReceipt.outcome, 'unknown');
  assert.equal(foreignReceipt.reference?.url, original);
  assert.equal(uploads, 3, 'a receipt from another browser owner cannot replay the Drive upload');
  assert.equal(currentDownloads, downloadsBeforeForeignReceipt);
  assert.equal(renameClicks, 0);
  receivedInAnotherSession = false;
  wrongBytes = false;
  renameBlocked = true;
  const partial = await update({ ...connector, name: updatedName });
  assert.equal(partial.outcome, 'partial');
  assert.equal(partial.code, 'EDITORS_DOCUMENT_BLOCKED');
  assert.deepEqual(partial.reference, { kind: 'drive-file', id: fileId, name, url: original,
    versionOutcome: 'verified', sizeBytes: bytes.length, sha256, targetTitle: updatedName });
  assert.equal(uploads, 4);
  assert.equal(renameClicks, 0);
  renameBlocked = false;
  const renamed = await update({ ...connector, name: updatedName });
  assert.deepEqual(renamed, { ...result, name: updatedName });
  assert.equal(uploads, 5);
  assert.equal(renameClicks, 1, 'a lost rename response must only read back the name');
  assert.throws(() => parser('list-drive-file-versions', { url: docUrl }), /EDITORS_TARGET_INVALID/u);
});

test('comments read the exact editor panel and group replies before issuing a bounded cursor', async () => {
  const command = 'read-file-comments';
  const headers = 'Комментарии\nВсе комментарии\nКомментарии для вас\nВсе типы\nВсе вкладки';
  let opened = false, sessionId = 'synthetic-comment-session', scrollTop = 0;
  const items = [
    { role: 'listitem', itemTop: 16, x: 110, y: 120,
      label: 'Комментарии. Статус комментария: Открытое. Автор: Reviewer. Ответов: 1. Новых ответов: 0.',
      itemText: 'Вкладка 1\n·\nЦелевая фраза\nReviewer\n13:05 Сегодня\nFirst line\nSecond line\nOther Reviewer\n13:20 Сегодня\nReply text' },
    { role: 'listitem', itemTop: 160, x: 110, y: 250,
      label: 'Комментарии. Статус комментария: Решено. Автор: Reviewer. Ответов: 0. Новых ответов: 0.',
      itemText: 'Reviewer\n14:05 Сегодня\nAnother comment' },
    { role: 'listitem', itemTop: 300, x: 110, y: 360,
      label: 'Комментарии. Статус комментария: Решено. Автор: Reviewer. 0 ответов.',
      itemText: 'Reviewer\n14:05 Сегодня\nLast comment' },
  ];
  async function perform(operation, args) {
    if (operation === 'navigate') { opened = false; scrollTop = 0; }
    if (operation === 'click') {
      assert.equal(args.x, 100);
      assert.equal(args.expectedButtonLabel, 'Показать все комментарии Новых комментариев: 0');
      opened = true;
    }
    if (operation === 'scroll') { assert.equal(args.x, 110); scrollTop = 100; }
    const list = args.controlView === 'list-items';
    if (list) assert.equal(args.controlQuery, 'Статус комментария:');
    return { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Review – Google Docs', sessionId,
      frameId: 'native', documentReference: docUrl, text: list ? '' : opened ? headers : 'Document contents',
      scanLimited: false, nextControlsOffset: null,
      ...(list ? { controls: scrollTop ? items.slice(1) : items.slice(0, 2),
        listViewport: { top: scrollTop, remaining: 100 - scrollTop, height: 240 } } : {
        controls: args.controlQuery === 'Показать все комментарии'
          ? [{ role: 'button', label: 'Показать все комментарии Новых комментариев: 0', x: 100, y: 20 }] : [],
      }),
    };
  }
  const run = (input = {}) => executeWorkflow(command, parser(command, { url: docUrl, limit: 1, ...input }), perform);
  const first = await run();
  assert.deepEqual(first.items[0].comment, { author: 'Reviewer', displayedTime: '13:05 Сегодня', text: 'First line\nSecond line' });
  assert.deepEqual(first.items[0].replies, [{ author: 'Other Reviewer', displayedTime: '13:20 Сегодня', text: 'Reply text' }]);
  assert.equal(first.items[0].anchorText, 'Вкладка 1\n·\nЦелевая фраза');
  assert.equal(first.items[0].state, 'Открытое');
  assert.equal(Object.hasOwn(first, 'nextPageToken'), false);
  const rest = await run({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(rest.items.map(item => item.comment.text), ['Another comment', 'Last comment']);
  assert.equal(rest.nextCursor, null);
  sessionId = 'different-browser-session';
  await assert.rejects(run({ cursor: first.nextCursor }), /EDITORS_TARGET_UNVERIFIED/u);
  assert.throws(() => parser(command, { url: folderUrl }), /EDITORS_TARGET_INVALID/u);
});

test('Sheets discussions keep each visible sheet name and A1 range independent of the active gid', async () => {
  const command = 'read-file-comments';
  const url = 'https://docs.google.com/spreadsheets/d/syntheticSheet123456/edit#gid=17';
  const anchors = ["Q1's! Plan\n·\nC8", 'Другой лист\n·\nC8', 'Archive\n·\nA1:Z1000',
    'No sheet', 'Other\n·\nC0', 'Other\n·\nC8\nExtra', 'Other\n·\nC8'];
  const cards = anchors.map((anchor, index) => ({
    role: 'listitem', itemTop: 16 + index * 80, x: 110, y: 120 + 80 * index,
    label: 'Comment status: Open. Author: Reviewer. Replies: 1.',
    itemText: `${anchor}\nReviewer\n13:05 Today\nQuestion\nReader\n13:06 Today\nAnswer`,
    itemTextLimited: index === anchors.length - 1,
  }));
  const perform = async (operation, args) => {
    assert.ok(['navigate', 'read-text'].includes(operation), 'reading the visible names needs no tab change or export');
    const list = args.controlView === 'list-items';
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', documentReference: url,
      title: 'Review', frameId: 'native', scanLimited: false, nextControlsOffset: null,
      text: list ? '' : 'All comments\nFor you\nAll types\nAll sheets', controls: list ? cards : [],
      ...(list && { listViewport: { top: 0, remaining: 0, height: 720 } }) };
  };
  const read = opts => executeWorkflow(command, parser(command, { spreadsheet_url: url, ...opts }), perform);
  const head = await read({ page_size: 1 });
  const tail = await read({ page_token: head.nextPageToken });
  assert.equal(tail.nextPageToken, null);
  const items = [...head.items, ...tail.items];
  assert.deepEqual(items.map(item => item.sheetCellRange), [
    "'Q1''s! Plan'!C8", "'Другой лист'!C8", "'Archive'!A1:Z1000", undefined, undefined, undefined, undefined,
  ]);
  assert.equal(items[0].replies[0].text, 'Answer');
  assert.ok(items.every(item => !Object.hasOwn(item, 'gid') && !Object.hasOwn(item, 'sheetId')));
  assert.equal(items[4].anchorText, anchors[4]);
  assert.equal(items[6].textLimited, true);
  // The address can be passed back into the existing single-cell parser.
  // This is parsing only. No comment is posted during the read.
  const batch = parser('bulk-update-file-comments', { url, comments: [
    { sheet_cell_range: items[0].sheetCellRange, content: 'Test' },
  ] });
  assert.equal(batch.comments[0].sheet, "Q1's! Plan");
  assert.equal(batch.comments[0].address, 'C8');
});

test('ordinary Drive comments use the exact preview and read only proved comment cards', async () => {
  const command = 'read-file-comments';
  const id = 'synthetic_drive_pdf_1234';
  const url = `https://drive.google.com/file/d/${id}/view`;
  const entry = `https://drive.google.com/open?id=${id}`;
  const cards = ['Current comment', 'Resolved comment'].map((text, index) => ({
    role: 'listitem', itemTop: 20 + index * 80, x: 510, y: 120 + index * 80,
    label: index ? 'Статус комментария: Решено. Автор: Reviewer. Ответов: 0.'
      : 'Comment status: Open. Author: Reviewer. Replies: 1.',
    itemText: 'Reviewer\n13:05\n' + text + (index ? '' : '\nOther reviewer\n13:20\nReply'),
  }));
  const fixture = ({ shown = false, foreign = false, unproved = false, limited = false, unrelated = false } = {}) => {
    let view = 'preview', count = 0;
    const operations = [];
    async function perform(operation, args) {
      const state = { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Sample.pdf – Google Drive',
        sessionId: 'native-preview', documentReference: foreign ? url.replace(id, 'synthetic_other_file') : url,
        scanLimited: false, nextControlsOffset: null };
      if (operation === 'navigate') {
        assert.ok([url, entry].includes(args.url));
        return state;
      }
      if (operation === 'read-text') {
        if (args.controlView === 'list-items') {
          assert.ok(shown);
          assert.equal(view, 'preview');
          assert.equal(args.controlQuery, ':');
          const itemList = cards.map((card, index) => index === 0 && limited ? { ...card, itemTextLimited: true } : card);
          if (unrelated) itemList.push({ ...cards[0], label: 'Details: Other', itemTop: 180 });
          return { ...state, controls: unproved ? [] : itemList, frameId: String(++count),
            ...(!unproved && { listViewport: { top: 0, remaining: 0, height: 300 } }) };
        }
        if (args.controlMatch) {
          assert.equal(args.controlMatch.role, view === 'menu' ? 'menuitem' : 'button');
          assert.ok(args.controlMatch.labels.includes(view === 'menu'
            ? (shown ? 'Скрыть комментарии' : 'Показать комментарии') : 'Другие действия'));
        } else if (view === 'menu') {
          assert.equal(args.controlQuery, 'Скрыть комментарии');
        }
        return { ...state, frameId: String(++count), controls: view === 'menu'
          ? [{ role: 'menuitem', label: shown ? 'Скрыть комментарии' : 'Показать комментарии', x: 320, y: 40 }]
          : [{ role: 'button', label: 'Другие действия', x: 300, y: 20 }] };
      }
      assert.equal(args.frameId, String(count));
      if (operation === 'click' && view === 'preview') {
        assert.equal(args.x, 300);
        operations.push('more');
        view = 'menu';
      } else if (operation === 'click' && view === 'menu' && !shown) {
        assert.equal(args.x, 320);
        operations.push('show');
        shown = true;
        view = 'preview';
      } else {
        assert.equal(operation, 'key');
        assert.equal(args.key, 'Escape');
        assert.ok(shown && view === 'menu');
        operations.push('dismiss_menu');
        view = 'preview';
      }
      return state;
    }
    return { perform, operations };
  };
  const run = (input, config) => {
    const view = fixture(config);
    return { ...view, result: executeWorkflow(command, parser(command, input), view.perform, { controlMatchEnabled: true }) };
  };
  const firstView = run({ id, page_size: 1 });
  const first = await firstView.result;
  assert.equal(first.url, url);
  assert.equal(first.kind, 'drive-file');
  assert.equal(first.items[0].comment.text, 'Current comment');
  assert.equal(first.items[0].replies[0].text, 'Reply');
  assert.equal(first.nextPageToken, first.nextCursor);
  assert.deepEqual(firstView.operations, ['more', 'show']);
  const nextView = run({ url, id, page_token: first.nextCursor }, { shown: true });
  const next = await nextView.result;
  assert.equal(next.items[0].state, 'Решено');
  assert.equal(next.items[0].comment.text, 'Resolved comment');
  assert.equal(next.nextCursor, null);
  assert.equal(next.nextPageToken, null);
  assert.deepEqual(nextView.operations, ['more', 'dismiss_menu']);
  const openedByLink = run({ url: entry }, { shown: true });
  const full = await openedByLink.result;
  assert.deepEqual(full.items, [first.items[0], next.items[0]]);
  assert.equal(full.url, url);
  assert.equal(full.nextPageToken, null);
  assert.deepEqual(openedByLink.operations, ['more', 'dismiss_menu']);
  const foreign = run({ id }, { foreign: true });
  await assert.rejects(foreign.result, /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(foreign.operations, []);
  await assert.rejects(run({ url }, { unproved: true }).result, /EDITORS_UI_UNSUPPORTED/u);
  await assert.rejects(run({ url }, { unrelated: true }).result, /EDITORS_UI_UNSUPPORTED/u);
  await assert.rejects(run({ url, page_token: first.nextCursor }, { shown: true, limited: true }).result,
    /EDITORS_TARGET_UNVERIFIED/u);
  const oldHost = fixture();
  await assert.rejects(executeWorkflow(command, parser(command, { url }), oldHost.perform), /EDITORS_HOST_UPGRADE_REQUIRED/u);
  assert.deepEqual(oldHost.operations, []);
  assert.throws(() => parser(command, { id: 'synthetic_other_file', url }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser(command, { id, page_size: 1, limit: 2 }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(command, { id, limit: 21 }), /EDITORS_SPEC_INVALID/u);
  assert.equal(parser(command, { id, page_size: 100 }).limit, 20);
  assert.throws(() => parser(command, { id, include_deleted: true }), /EDITORS_UI_UNSUPPORTED/u);
});

test('the materialized comment CLI accepts typed editor IDs and keeps the browser page token bound to the exact file', async t => {
  const command = 'read-file-comments';
  const directory = await mkdtemp(join(tmpdir(), 'editor-comment-connector-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'LIST_ITEMS', 'LABELLED_BUTTON'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const run = spec => packaged.runEditors([command, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
  });
  const id = 'synthetic_comments_native_01', opener = 'https://drive.google.com/open?id=' + id;
  for (const [prefix, kind, scope] of [['document', 'document', 'All tabs'],
    ['spreadsheet', 'spreadsheets', 'All sheets'], ['presentation', 'presentation', 'All slides']]) {
    const idField = prefix + '_id', urlField = prefix + '_url';
    const canonical = `https://docs.google.com/${kind}/d/${id}/edit`;
    const wrongKind = `https://docs.google.com/${kind === 'document' ? 'spreadsheets' : 'document'}/d/${id}/edit`;
    const navigated = [];
    let url = canonical, redirect = canonical, sessionId = 'private', reads = 0;
    let messages = ['First', 'Second'];
    host.useFixture(async ({ operation, args }) => {
      if (operation === 'navigate') {
        navigated.push(args.url);
        url = args.url === opener || args.url === opener + '&resourcekey=synthetic-key' ? redirect : args.url;
      } else {
        assert.equal(operation, 'read-text', 'an already visible discussion panel needs only observation');
      }
      const list = args.controlView === 'list-items';
      if (list) {
        reads++;
        assert.equal(args.controlQuery, 'Comment status:');
      }
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, documentReference: url,
        title: 'Review', frameId: 'native', scanLimited: false, nextControlsOffset: null,
        text: list ? '' : `All comments\nFor you\nAll types\n${scope}`,
        controls: list ? messages.map((text, index) => ({
          role: 'listitem', itemTop: 16 + index * 80, x: 110, y: 120 + 80 * index,
          label: 'Comment status: Open. Author: Reviewer. Replies: 0.',
          itemText: `Reviewer\n13:05 Today\n${text}`,
        })) : [], ...(list ? { listViewport: { top: 0, remaining: 0, height: 80 * (messages.length + 1) } } : {}) };
    });
    const first = await run({ [idField]: id, page_size: 1 });
    assert.equal(first.state, 'ready', JSON.stringify(first));
    assert.equal(first.kind, kind);
    assert.equal(first.url, canonical);
    assert.deepEqual(first.items[0].comment, { author: 'Reviewer', displayedTime: '13:05 Today', text: 'First' });
    assert.equal(first.items[0].id, undefined);
    assert.ok(first.nextPageToken);
    assert.equal(first.nextPageToken, first.nextCursor);
    assert.deepEqual(navigated, [opener]);
    const second = await run({ [idField]: id, [urlField]: canonical, page_size: 1, page_token: first.nextPageToken });
    assert.equal(second.state, 'ready');
    assert.equal(second.items[0].comment.text, 'Second');
    assert.equal(second.nextPageToken, null);
    assert.equal(navigated.at(-1), canonical);
    assert.equal((await run({ [urlField]: id })).items.length, 2);
    assert.equal(navigated.at(-1), opener);
    // The viewer URL alone cannot tell an ordinary file from a native
    // editor. The same browser redirect must work for all three editors.
    const viewer = 'https://drive.google.com/file/d/' + id + '/view';
    const start = navigated.length;
    const generic = await run({ url: viewer + '?resourcekey=synthetic-key', page_size: 1 });
    assert.deepEqual(generic, first);
    assert.deepEqual(await run({ id, url: opener, page_token: generic.nextPageToken }), second);
    const whole = await run({ id });
    assert.deepEqual(whole.items, [...first.items, ...second.items]);
    assert.equal(whole.nextPageToken, null);
    assert.deepEqual(navigated.slice(start), [opener + '&resourcekey=synthetic-key', opener, opener]);
    // With no explicit paging fields, a caller still needs a way to ask
    // for the eleventh thread. Continue by a different URL of the same ID.
    messages = Array.from({ length: 11 }, (_, i) => 'Thread ' + (i + 1));
    const head = await run({ id });
    assert.equal(head.items.length, 10);
    assert.ok(head.nextPageToken);
    const tail = await run({ url: viewer, page_token: head.nextPageToken });
    assert.equal(tail.nextPageToken, null);
    assert.deepEqual([...head.items, ...tail.items].map(item => item.comment.text), messages);
    messages = ['First', 'Second'];
    const beforeInvalid = navigated.length;
    for (const [input, code] of [
      [{ [urlField]: opener }, 'EDITORS_TARGET_INVALID'],
      [{ [urlField]: viewer }, 'EDITORS_TARGET_INVALID'],
      [{ url: opener + '&id=' + id }, 'EDITORS_TARGET_INVALID'],
      [{ url: viewer, id: 'synthetic_other_file' }, 'EDITORS_TARGET_INVALID'],
      [{ [idField]: id, [urlField]: wrongKind }, 'EDITORS_TARGET_INVALID'],
      [{ [idField]: id, [urlField]: canonical.replace(id, 'synthetic_conflicting_comment_id') }, 'EDITORS_TARGET_INVALID'],
      [{ [idField]: id, url: canonical }, 'EDITORS_SPEC_INVALID'],
      [{ [idField]: id, include_deleted: true }, 'EDITORS_UI_UNSUPPORTED'],
    ]) assert.equal((await run(input)).code, code);
    assert.equal(navigated.length, beforeInvalid);
    const beforeRedirect = reads;
    for (redirect of [wrongKind, canonical.replace(id, 'synthetic_redirected_comment_id')]) {
      assert.equal((await run({ [idField]: id })).code, 'EDITORS_TARGET_UNVERIFIED');
    }
    assert.equal((await run({ url: viewer })).code, 'EDITORS_TARGET_UNVERIFIED');
    redirect = 'https://drive.google.com/drive/folders/' + id;
    assert.equal((await run({ url: opener })).code, 'EDITORS_TARGET_INVALID');
    assert.equal(reads, beforeRedirect, 'a resolver mismatch stops before reading any comments');
    sessionId = 'unrelated-comment-owner';
    assert.equal((await run({ [urlField]: canonical, page_token: first.nextPageToken })).code, 'EDITORS_TARGET_UNVERIFIED');
  }
});

test('Sheets comment batch binds one publication click to the selected cell and verifies the entire discussion delta', async t => {
  const command = 'bulk-update-file-comments';
  const url = 'https://docs.google.com/spreadsheets/d/syntheticSheet123456/edit#gid=17';
  const sheet = "Q1's! Plan";
  const headers = 'Комментарии\nВсе комментарии\nКомментарии для вас\nВсе типы\nВсе листы';
  const card = (address, content) => ({
    label: 'Комментарии. Статус комментария: Открытое. Автор: Reviewer. Ответов: 0. Новых ответов: 0.',
    itemText: `${sheet}\n·\n${address}\nReviewer\n13:05 Сегодня\n${content}`,
  });
  const input = { url, comments: [{ content: 'Точный текст', sheet_cell_range: "'Q1''s! Plan'!$c$7" },
    { content: 'Вторая запись', sheet_cell_range: "'Q1''s! Plan'!C8" }] };
  const spec = parser(command, input);
  assert.deepEqual(spec.comments.map(step => step.address), ['C7', 'C8']);
  for (const step of [{ sheet_cell_range: 'A1' }, { sheet_cell_range: "'Q1''s! Plan'!C7:D7" }, { anchor: 'opaque' },
    { content: 'two\nlines' }, { content: 'double  space' }]) {
    assert.throws(() => parser(command, { ...input, comments: [{ ...input.comments[0], ...step }] }), /EDITORS_(?:SPEC|RANGE)_INVALID/u);
  }
  assert.throws(() => parser(command, { ...input, replies: [{ comment_id: 'example', content: 'reply' }] }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(command, { ...input, id: 'differentFile12345' }), /EDITORS_TARGET_INVALID/u);

  function fixture({ loseFirstReply = false, changePrior = false, wrongAnchor = false, wrongBody = false,
    unavailablePanel = false, unexpectedGid = false, wrongSelection = false, platform = 'linux' } = {}) {
    const stored = [card('A1', 'Старый комментарий'), card('C7', 'Точный текст')];
    const control = (label, role, x, properties = {}) => ({ label, role, x, y: 30, ...properties });
    const clicks = [];
    const navigations = [];
    let panel = false, insert = false, draft = false, visible = '', address = 'A1', field = null, stalePanel = false;
    let documentReference = url;
    async function perform(operation, args) {
      if (operation === 'navigate') {
        assert.ok(stalePanel, 'ordinary or conflicting read-back keeps the live editor open');
        assert.equal(args.url, url, 'read-back reopens the original exact gid');
        navigations.push(args.url);
        stalePanel = false;
        panel = false;
        if (unexpectedGid) documentReference = url.replace('#gid=17', '#gid=21');
      }
      if (operation === 'click') {
        clicks.push(args.x);
        if (args.x === 1) { assert.equal(args.expectedButtonLabel, 'Показать все комментарии'); panel = !panel; }
        if (args.x === 2) field = 'name';
        if (args.x === 3) insert = true;
        if (args.x === 4) { assert.ok(insert); insert = false; draft = true; visible = ''; }
        if (args.x === 5) { assert.ok(draft); field = 'body'; }
        if (args.x === 6) {
          assert.ok(draft);
          assert.equal(args.expectedButtonLabel, 'Добавить комментарий');
          if (changePrior) stored[0] = card('A1', 'Соседнее обсуждение изменилось');
          stored.push(card(wrongAnchor ? 'C70' : address, visible));
          draft = false;
          if (unavailablePanel && stored.length === 3) stalePanel = true;
          if (loseFirstReply && stored.length === 3) return { state: 'error', sessionId: 'private-test', reason: 'stale_frame' };
        }
      }
      if (operation === 'key') {
        assert.ok([platform === 'darwin' ? 'Meta+A' : 'Control+A', 'Enter'].includes(args.key));
        if (wrongSelection && field === 'name' && args.key === 'Enter') address = 'C9';
      }
      if (operation === 'type-text') {
        assert.ok(field === 'name' || (field === 'body' && draft));
        if (field === 'name') address = args.text;
        else visible = wrongBody ? 'Изменённый текст' : args.text;
      }
      const list = args.controlView === 'list-items';
      if (list) assert.ok(panel);
      const visibleCards = stalePanel ? [] : stored;
      const controls = list ? visibleCards.map((item, index) => ({ ...item, role: 'listitem', x: 8, y: 80 + index * 35, itemTop: index * 35 }))
        : [control('Показать все комментарии', 'button', 1), control('Sheet address', 'textbox', 2),
          control('Вставка', 'menuitem', 3), control(sheet, 'option', 7, { selected: true }),
          ...(insert ? [control('Комментарий Ctrl+Alt+M', 'menuitem', 4)] : []),
          ...(draft ? [control('Комментарий', 'textbox', 5), control('Добавить комментарий', 'button', 6)] : []),
        ].filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase()));
      const values = { 'Sheet address': address, 'Комментарий': draft ? visible : null };
      return { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Review – Google Sheets', sessionId: 'private-test',
        documentReference, frameId: 'fresh-frame', scanLimited: false, nextControlsOffset: null,
        text: panel ? headers : 'Таблица', controls,
        ...(list ? { listViewport: { top: 0, remaining: 0, height: 300 } } : {}),
        fieldChecks: args.checks?.map(check => ({ id: check.id, state: check.values.includes(values[check.label]) ? 'matches' : 'mismatch' })),
      };
    }
    return { clicks, stored, navigations, perform, run: () => executeWorkflow(command, spec, perform, { platform }) };
  }
  await t.test('protected stdin maps single-cell A1 rectangles to one verified comment', async t => {
    const cli = await documentInputCli(t, command, { packaged: true,
      extraCapabilities: ['TABLE_PASTE', 'LIST_ITEMS', 'LABELLED_BUTTON'] });
    const batch = range => ({ url, comments: [{ content: 'Вторая запись', sheet_cell_range: "'Q1''s! Plan'!" + range }] });
    for (const range of ['C8', 'C8:C8', '$C$8:C8']) {
      const current = fixture({ loseFirstReply: true, platform: process.platform });
      const result = await cli(current, batch(range));
      assert.equal(result.outcome, 'verified', range);
      assert.deepEqual(result.batch.created, [{ sheet, address: 'C8', url }]);
      assert.equal(current.clicks.filter(x => x === 6).length, 1);
      assert.deepEqual(current.stored, [card('A1', 'Старый комментарий'), card('C7', 'Точный текст'),
        card('C8', 'Вторая запись')]);
    }
    const unselected = fixture({ wrongSelection: true, platform: process.platform });
    const selection = await cli(unselected, batch('C8:C8'));
    assert.equal(selection.code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(selection.outcome, 'not_dispatched');
    assert.ok(!unselected.clicks.includes(6));
    const misplaced = fixture({ wrongAnchor: true, platform: process.platform });
    assert.equal((await cli(misplaced, batch('$C$8:C8'))).outcome, 'unknown');
    assert.equal(misplaced.clicks.filter(x => x === 6).length, 1);
    // Validate the entire batch before opening Sheets, including a bad second item.
    let operations = 0;
    for (const range of ['C8:D8', 'C8:C9']) {
      const input = { url, comments: [...batch('C8:C8').comments, ...batch(range).comments] };
      const rejected = await cli({ perform() { operations++; } }, input);
      assert.equal(rejected.code, 'EDITORS_RANGE_INVALID');
      assert.equal(rejected.outcome, 'not_dispatched');
    }
    assert.equal(operations, 0);
  });
  const complete = fixture({ loseFirstReply: true });
  const result = await complete.run();
  assert.equal(result.outcome, 'verified');
  assert.deepEqual(result.batch.created, ['C7', 'C8'].map(address => ({ sheet, address, url })));
  assert.equal(complete.clicks.filter(x => x === 6).length, 2, 'one submission per verified step even when an acknowledgement is lost');
  assert.deepEqual(complete.stored.slice(0, 2), [card('A1', 'Старый комментарий'), card('C7', 'Точный текст')]);
  const recovered = fixture({ unavailablePanel: true });
  assert.deepEqual(await recovered.run(), result);
  assert.deepEqual(recovered.navigations, [url]);
  assert.equal(recovered.clicks.filter(x => x === 6).length, 2, 'panel recovery may read twice but must never resubmit');
  const redirected = fixture({ unavailablePanel: true, unexpectedGid: true });
  await assert.rejects(redirected.run(), error => error.outcome === 'unknown' && error.batch.stoppedAt === 1
    && error.reference?.url === url && error.reference?.address === 'C7');
  assert.deepEqual(redirected.navigations, [url]);
  assert.equal(redirected.clicks.filter(x => x === 6).length, 1);
  for (const mode of [{ changePrior: true }, { wrongAnchor: true }]) {
    const uncertain = fixture(mode);
    await assert.rejects(uncertain.run(), error => error.outcome === 'unknown' && error.batch.stoppedAt === 1);
    assert.equal(uncertain.clicks.filter(x => x === 6).length, 1);
    assert.deepEqual(uncertain.navigations, [], 'an explicit conflict stops on its first complete snapshot');
  }
  const invalid = fixture({ wrongBody: true });
  await assert.rejects(invalid.run(), error => error.outcome === 'not_dispatched' && error.batch.stoppedAt === 1);
  assert.ok(!invalid.clicks.includes(6), 'a changed draft must never be published');
});

test('version history opens the native read panel and binds each page to the exact file and ordered cards', async () => {
  const command = 'list-file-revisions';
  const controls = [
    { label: 'File', role: 'menuitem', x: 10, y: 25 },
    { label: 'Version history ►', role: 'menuitem', x: 30, y: 25 },
    { label: 'See version history (⌘+Option+Shift+H)', role: 'menuitem', x: 50, y: 25 },
    { label: 'Version history', role: 'combobox', x: 70, y: 25 },
  ];
  const cards = ['Today, 13:15', 'Named version', 'Yesterday, 08:55'].map((label, index) => ({
    role: 'listitem', label, itemText: (index === 0 ? 'Current version\n' : '') + 'Reviewer\nContributor', selected: index === 0,
    x: 1120, y: 100 + 50 * index, itemTop: 50 * index,
  }));
  let menu = 0, sessionId = 'revision-owner', history = true, closed = true, emptyReads = 1;
  const clicks = [];
  async function perform(operation, args) {
    if (closed && operation === 'read-text') return { state: 'closed', reason: 'none', sessionId };
    if (operation === 'navigate') {
      assert.equal(args.url, docUrl);
      closed = false;
    }
    // The File-menu click took effect despite the layout update.
    // Repeating it would close the menu and fail to reach the read panel.
    if (operation === 'click') {
      if (menu === 3) {
        const selected = cards.find(card => card.x === args.x && card.y === args.y);
        assert.ok(selected);
        assert.equal(args.frameId, 'native-2', 'the selected card belongs to the current second control page');
        for (const card of cards) card.selected = card === selected;
        clicks.push(selected.label);
        // A fresh history observation can attest the selection even when the
        // pre-click frame was replaced before Chromium acknowledged the input.
        return { state: 'error', sessionId, reason: 'stale_frame' };
      }
      assert.equal(args.x, controls[menu].x);
      clicks.push(args.x);
      menu += 1;
      if (menu === 1) return { state: 'error', sessionId, reason: 'stale_frame' };
    }
    if (args.controlView) assert.equal(menu, 3);
    const offset = args.controlOffset ?? 0;
    const visible = args.controlView && emptyReads-- <= 0 ? cards.slice(offset, offset + 2) : [];
    return { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Review – Google Docs', sessionId,
      frameId: `native-${offset}`, documentReference: docUrl, text: '', scanLimited: false,
      nextControlsOffset: visible.length && offset + 2 < cards.length ? offset + 2 : null,
      ...(args.controlView ? { controls: visible,
        listViewport: { top: 0, remaining: 0, height: 240 }, listFields: history }
        : { controls: [controls[menu]] }) };
  }
  const run = (input = {}) => executeWorkflow(command, parser(command, { url: docUrl + '?tab=t.0', limit: 1, ...input }), perform);
  const first = await run();
  assert.deepEqual(first.items.map(item => [item.label, item.authors, item.current, item.selected]),
    [['Today, 13:15', ['Reviewer', 'Contributor'], true, true]]);
  assert.equal(first.url, docUrl);
  assert.ok(first.nextCursor);
  const next = await run({ limit: 2, cursor: first.nextCursor });
  assert.deepEqual(next.items.map(item => item.label), ['Named version', 'Yesterday, 08:55']);
  assert.equal(first.previousRevisionRef, next.items[0].revisionRef);
  assert.equal(next.nextCursor, null);
  const select = revisionRef => executeWorkflow('select-file-revision',
    parser('select-file-revision', { url: docUrl, revisionRef }), perform);
  const selected = await select(next.items[1].revisionRef);
  assert.deepEqual(selected, { kind: 'document', url: docUrl, ...next.items[1], selected: true });
  assert.deepEqual(await select(selected.revisionRef), selected);
  assert.deepEqual(clicks, [10, 30, 50, selected.label]);
  // Named versions can move. A different ordered prefix must stop selection
  // even when the requested label is still visible at the old coordinate.
  cards[1].label = 'Changed middle entry';
  await assert.rejects(select(selected.revisionRef), /EDITORS_TARGET_UNVERIFIED/u);
  cards[1].label = 'Named version';
  sessionId = 'different-revision-owner';
  await assert.rejects(run({ cursor: first.nextCursor }), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(select(selected.revisionRef), /EDITORS_TARGET_UNVERIFIED/u);
  history = false;
  await assert.rejects(run(), /EDITORS_TARGET_UNVERIFIED/u);
  assert.deepEqual(clicks, [10, 30, 50, selected.label]);
  assert.throws(() => parser(command, { url: folderUrl }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser('select-file-revision', { url: docUrl, revisionRef: 'native-id' }), /EDITORS_SPEC_INVALID/u);
});

test('the materialized revisions CLI resolves an exact fileId and keeps legacy whole-file cursors', async t => {
  const command = 'list-file-revisions', id = 'revision_exact_native_id_01';
  const opener = `https://drive.google.com/open?id=${id}`;
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const decoy = viewer.replace(id, 'revision_different_id_01');
  const root = (kind) => `https://docs.google.com/${kind}/d/${id}/edit`;
  const input = { fileId: id, pageSize: 1, pageToken: null };
  assert.equal(parser(command, input).url, opener);
  assert.equal(parser(command, { ...input, fileId: viewer }).kind, 'drive-file');
  for (const extra of [{ url: viewer }, { pageSize: 21 }, { pageToken: 'arbitrary_token' }]) {
    assert.throws(() => parser(command, { ...input, ...extra }), /EDITORS_SPEC_INVALID/u);
  }

  const directory = await mkdtemp(join(tmpdir(), 'revisions-native-id-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const common = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE'];
  const markers = (features) => [...common, ...features].map(name =>
    visualHostMarker(name)).join('\n');

  const cards = ['Current entry', 'Earlier entry'].map((label, index) => ({
    role: 'listitem', label, itemText: (index === 0 ? 'Current version\n' : '') + 'Editor from visible history', selected: index === 0,
    x: 200, y: 30 + 40 * index, itemTop: 40 * index,
  }));
  const openMenu = ['File', 'Version history', 'See version history', 'Version history'];
  for (const [kind, suffix, selector] of [['document', 'Google Docs', '?tab=t.0'],
    ['spreadsheets', 'Google Sheets', '#gid=17'], ['presentation', 'Google Slides', ''], ['drive-file', 'Google Drive', '']]) {
    const ordinary = kind === 'drive-file';
    const canonical = ordinary ? viewer : root(kind);
    const destination = canonical + selector;
    const capabilities = ordinary ? ['ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE'] : ['LIST_FIELDS'];
    const hostUrl = pathToFileURL(join(directory, `host-${kind}.mjs`)).href;
    await writeFile(new URL(hostUrl), markers(capabilities) + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
    const host = await import(hostUrl);
    const run = (spec, operation = command) => packaged.runEditors([operation, '--spec', JSON.stringify(spec)], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    });

    let url = destination, menu = 0, selected;
    const trace = { navigations: [], histories: 0, copiedLinks: [] };
    const ready = { state: 'ready', sessionId: 'original-qa-owner' };
    const control = (role, label, x, y = 30) => ({ role, label, x, y });
    host.useFixture(async ({ operation, args, referenceRoutes }) => {
      if (operation === 'navigate') {
        trace.navigations.push(args.url);
        url = args.url === opener ? destination : args.url;
        selected = undefined;
        menu = 0;
      }
      const onSearch = ordinary && new URL(url).pathname === '/drive/search';
      if (onSearch) assert.equal(new URL(url).searchParams.get('q'), 'title:"Binary.txt"');
      if (operation === 'click') {
        if (onSearch && args.y === 100) selected = args.x;
        else {
          assert.equal(args.x, 100 + menu);
          if (ordinary) assert.equal(selected, 2, 'the equal-name decoy never receives the file menu');
          assert.ok(menu < 3, 'read-only history never selects a revision or a write action');
          if (++menu === 3) trace.histories++;
        }
      }
      if (operation === 'capture-copy-link') {
        assert.ok(onSearch);
        const copy = selected === 1 ? decoy : viewer;
        trace.copiedLinks.push(copy);
        return { ...ready, kind: 'trelio.browser-copied-reference/v1', url: copy };
      }
      assert.ok(['navigate', 'read-text', 'click'].includes(operation), operation);
      if (args.controlView === 'list-items') {
        assert.equal(menu, 3);
        assert.ok(referenceRoutes.some(route => route.origin === 'https://docs.google.com'
          && route.listFields?.rootPath[0].role === 'complementary'));
      }
      const rows = args.controlView === 'rows';
      const controls = rows ? [1, 2].map(position => ({ ...control('row', 'Binary.txt', position, 100),
        rowIndex: position, selected: selected === position }))
        : onSearch ? [control(menu === 0 ? 'button' : 'menuitem', ['More actions', 'File information', 'Manage versions', 'Close'][menu], 100 + menu),
          ...(selected ? [control('button', 'Copy link', 20)] : [])]
        : ordinary ? [] : args.controlView === 'list-items' ? cards
          : [control(menu === 3 ? 'combobox' : 'menuitem', openMenu[menu], 100 + menu)];
      return { ...ready, kind: 'trelio.browser-text/v1', frameId: 'frame', documentReference: url,
        title: (ordinary ? 'Binary.txt' : 'Native editor') + ' - ' + suffix, controls, scanLimited: false,
        nextControlsOffset: null, nextOffset: null,
        text: onSearch && menu === 3 ? 'Manage versions\nAbout file versions\nCurrent version\nBinary.txt\nToday\nOwner\nVersion 1\nOriginal.txt\nYesterday\nReviewer\nClose' : '',
        ...(onSearch ? { pageVerified: args.expectedPageUrl === url } : {}),
        ...(rows ? { rowViewport: { rowCount: 2, top: 0, remaining: 0, height: 100 } } : {}),
        ...(args.controlView === 'list-items' ? { listFields: true, listViewport: { top: 0, remaining: 0, height: 240 } } : {}),
      };
    });
    const first = await run(input);
    assert.equal(first.state, 'ready', JSON.stringify(first));
    assert.equal(first.kind, kind);
    assert.equal(first.url, canonical);
    assert.equal(first.items.length, 1);
    assert.equal(first.items[0].current, true);
    assert.equal(first.previousRevisionId, undefined);
    assert.equal(first.items[0].revisionId, undefined);
    assert.ok(first.nextCursor);
    assert.equal(trace.navigations[0], opener);
    assert.equal(trace.histories, 1);
    if (ordinary) {
      assert.ok(!trace.navigations.includes(viewer), 'reuse the confirmed Drive viewer before searching');
      assert.deepEqual(trace.copiedLinks, [decoy, viewer]);
    } else assert.deepEqual(trace.navigations, [opener]);

    const legacy = await run({ url: destination, cursor: first.nextCursor, limit: 1 }, ordinary ? 'list-drive-file-versions' : command);
    assert.equal(legacy.state, 'ready');
    assert.equal(legacy.items[0].revisionRef, first.previousRevisionRef);
    const paged = await run({ ...input, pageToken: first.nextCursor });
    assert.equal(paged.state, 'ready');
    assert.equal(paged.items[0].revisionRef, first.previousRevisionRef);
    assert.equal(paged.nextCursor, null);

    const before = trace.navigations.length;
    host.useFixture(({ operation }) => {
      assert.ok(['navigate', 'read-text'].includes(operation), 'refuse a shortcut target before history controls');
      if (operation === 'navigate') trace.navigations.push(opener);
      return { ...ready, kind: 'trelio.browser-text/v1', documentReference: decoy };
    });
    const refused = await run(input);
    assert.equal(refused.code, 'EDITORS_TARGET_UNVERIFIED');
    assert.equal(refused.stage, 'file_revisions_target');
    assert.equal(trace.navigations.length, before + 1);
  }
});

test('selecting a spreadsheet revision shows unchanged rows in the selected version', async () => {
  const url = sheetUrl.split('#')[0];
  const history = { label: 'Version history', role: 'combobox', x: 70, y: 25 };
  const checkbox = { label: 'Показать неизмененные строки', role: 'checkbox', x: 500, y: 300 };
  let selected = 0, showUnmodified = false;
  const clicks = [];
  async function perform(operation, args) {
    if (operation === 'click') {
      clicks.push(args.y);
      if (args.y === 200) selected = 1;
      else {
        assert.equal(args.y, checkbox.y);
        assert.equal(selected, 1);
        assert.equal(showUnmodified, false);
        showUnmodified = true;
      }
    }
    const cards = ['Current version', 'Previous version'].map((label, index) => ({
      role: 'listitem', label, itemText: (index === 0 ? 'Current version\n' : '') + 'Editor', selected: index === selected,
      x: 450, y: 100 + 100 * index, itemTop: 100 * index,
    }));
    return { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Review – Google Sheets', sessionId: 'sheet-history-owner',
      frameId: 'native', documentReference: url, text: '', scanLimited: false, nextControlsOffset: null,
      ...(args.controlView ? { controls: cards, listViewport: { top: 0, remaining: 0, height: 240 }, listFields: true }
        : { controls: [history, { ...checkbox, checked: showUnmodified }] }) };
  }
  const run = (command, input) => executeWorkflow(command, parser(command, { url: sheetUrl, ...input }), perform);
  const listed = await run('list-file-revisions');
  const selectedRef = listed.previousRevisionRef;
  assert.equal((await run('select-file-revision', { revisionRef: selectedRef })).selected, true);
  assert.equal((await run('select-file-revision', { revisionRef: selectedRef })).selected, true);
  assert.deepEqual(clicks, [200, checkbox.y]);
});

test('copying an older revision uses its selected menu and fences the single final save', async () => {
  const copied = docUrl.replace('document_1234', 'historical_copy_5678');
  const name = 'Exact revision copy';
  const cards = ['Current version', '7 Dec, 10:00'].map((label, index) => ({
    role: 'listitem', label, itemText: (index === 0 ? 'Current version\n' : '') + 'Reviewer', selected: index === 0,
    itemTop: 60 * index, x: 700, y: 120 + 60 * index,
  }));
  const steps = [];
  let contents = 'Default name', scene = 'history', checked = true, submits = 0, cardMenus = 0, inMyDrive = false;
  const observations = (args = {}) => {
    const render = (role, label, x, state = {}) => ({ role, label, x, y: 22, ...state });
    const controls = args.controlView ? cards : args.controlMatch ? [render('button', 'More actions', 16)]
      : scene === 'history' ? [render('combobox', 'Version history', 8)]
      : scene === 'menu' ? [render('menuitem', 'Make a copy', 24)] : scene === 'dialog' ? [
        render('textbox', 'Name', 40), render('button',
          `Folder picker. Currently selected folder is "${inMyDrive ? 'My Drive' : 'Source folder'}".`, 48),
        render('checkbox', 'Share it with the same people', 56, { checked }), render('button', 'Make a copy', 64),
      ] : [];
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private-copy-owner',
      title: (scene === 'copied' ? contents : 'Fixture') + ' - Google Docs', documentReference: scene === 'copied' ? copied : docUrl,
      frameId: 'copy-step', text: '', controls, scanLimited: false, nextControlsOffset: null,
      ...(args.controlView ? { listFields: true, listViewport: { top: 0, remaining: 0, height: 260 } } : {}),
      ...(args.checks ? { fieldChecks: args.checks.map(check => ({ id: check.id,
        state: check.values.includes(contents) ? 'matches' : 'different' })) } : {}) };
  };
  const perform = async (operation, args) => {
    if (args.controlMatch) {
      assert.equal(operation, 'read-text');
      assert.equal(args.controlMatch.withinSelectedItem, 'copy-step');
      assert.equal(cards[1].selected, true);
    }
    if (operation === 'click') {
      if (args.x === 16) {
        assert.equal(scene, 'history');
        assert.equal(cards[1].selected, true);
        assert.deepEqual(args, { frameId: 'copy-step', x: 16, y: 22 });
        cardMenus++;
        scene = 'menu';
      } else if (scene === 'history') {
        assert.equal(args.y, cards[1].y);
        cards[0].selected = false;
        cards[1].selected = true;
      } else if (scene === 'menu') {
        assert.equal(args.x, 24);
        scene = 'dialog';
      } else if (args.x === 48) {
        scene = 'picker';
      } else if (args.x === 64) {
        assert.equal(checked, false);
        assert.equal(contents, name);
        submits++;
        scene = 'copied';
      } else assert.equal(args.x, 40);
    }
    if (operation === 'click-embedded-button') {
      assert.equal(scene, 'picker');
      steps.push(args.buttonId);
      if (args.buttonId === 'confirm') {
        inMyDrive = true;
        scene = 'dialog';
      }
    }
    if (operation === 'type-text') contents = args.text;
    return observations(args);
  };
  const sources = await executeWorkflow('list-file-revisions', parser('list-file-revisions', { url: docUrl }), perform);
  const spec = parser('copy-file-revision', { url: docUrl, revisionRef: sources.previousRevisionRef, newTitle: name });
  const run = () => executeWorkflow('copy-file-revision', spec, perform);
  await assert.rejects(run(), error => error.code === 'EDITORS_UI_UNSUPPORTED' && error.outcome === 'not_dispatched');
  assert.equal(submits, 0);
  scene = 'history';
  checked = false;
  assert.deepEqual(await run(), { outcome: 'verified', title: name, id: 'synthetic_historical_copy_5678', kind: 'document',
    url: copied, sourceUrl: docUrl, revisionRef: spec.revisionRef });
  assert.equal(cardMenus, 2);
  assert.equal(submits, 1);
  assert.deepEqual(steps, ['locations', 'root', 'confirm']);
});

test('Drive rows keep duplicate names and resolve only the freshly selected position', async () => {
  const title = 'Identical name';
  const frameId = 'synthetic-drive-frame';
  const row = rowIndex => ({ role: 'row', label: title, rowIndex, selected: selected === rowIndex, x: 10, y: rowIndex });
  let selected = 0, captureCount = 0, moveAfterClick = false, emptyReceipt, navigations = 0;
  const frame = args => ({ state: 'ready', kind: 'trelio.browser-text/v1', title: 'Folder – Google Drive',
    sessionId: 'private', frameId, documentReference: folderUrl, text: '', scanLimited: false, nextControlsOffset: null,
    controls: args.controlView === 'rows' ? [row(1), row(2)] : [
      { role: 'radio', label: 'List', checked: true, x: 2, y: 1 },
      { role: 'button', label: 'Copy link', x: 3, y: 89 },
    ] });
  async function perform(operation, args) {
    if (operation === 'navigate') { assert.equal(args.url, folderUrl); navigations++; }
    if (operation === 'click') {
      assert.equal(args.frameId, frameId);
      assert.equal(args.x, 10);
      selected = moveAfterClick ? 1 : args.y;
    }
    if (operation === 'capture-copy-link') {
      assert.deepEqual(args, { frameId, x: 3, y: 89 });
      assert.equal(selected, 2);
      captureCount++;
      if (emptyReceipt) {
        if (emptyReceipt === 'moved') selected = 1;
        const sessionId = emptyReceipt === 'switched' ? 'different' : 'private';
        emptyReceipt = undefined;
        return { state: 'error', reason: 'clipboard_empty', sessionId };
      }
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'private', url: docUrl };
    }
    return frame(args);
  }
  const run = (name, spec = {}) => executeWorkflow(name, parser(name, { url: folderUrl, ...spec }), perform);
  assert.deepEqual((await run('list-drive-folder-items')).items, [{ name: title, rowIndex: 1 }, { name: title, rowIndex: 2 }]);
  assert.equal(captureCount, 0);
  const item = await run('resolve-drive-folder-item', { name: title, rowIndex: 2 });
  assert.deepEqual(item, { kind: 'document', name: title, rowIndex: 2, id: docUrl.split('/')[5], url: docUrl });
  const resolveSecond = () => run('resolve-drive-folder-item', { name: title, rowIndex: 2 });
  const before = navigations;
  emptyReceipt = 'transient';
  assert.deepEqual(await resolveSecond(), item);
  assert.equal(navigations - before, 1, 'a transient empty receipt needs no navigation retry');
  assert.equal(captureCount, 3);
  emptyReceipt = 'moved';
  await assert.rejects(resolveSecond(), { code: 'EDITORS_TARGET_UNVERIFIED' });
  assert.equal(captureCount, 4, 'a different selection forbids a second capture');
  emptyReceipt = 'switched';
  await assert.rejects(resolveSecond(), { code: 'EDITORS_SESSION_CHANGED' });
  assert.equal(captureCount, 5);
  moveAfterClick = true;
  await assert.rejects(run('resolve-drive-folder-item', { name: title, rowIndex: 2 }), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(captureCount, 5, 'a stale row must not copy a different object');
});

test('Drive pages cross overlapping viewports and reject a changed ordered prefix or a missing row', async () => {
  const command = 'list-drive-folder-page';
  let position = 0, selected = 0, sessionId = 'private', prefixName = 'Duplicate', omit = false;
  let dateHeading = 'Дата изменения';
  const names = ['Duplicate', prefixName, 'Third', 'Fourth', 'Fifth', 'Sixth'];
  const refs = names.map((_, index) => index === 5 ? docUrl : `https://drive.google.com/file/d/synthetic_drive_row_${index}/view`);
  const captures = [];
  let document = 0, preparedCopy = false, omitFirstOwnerColumn = false;
  const nextFrame = args => ({
    state: 'ready', kind: 'trelio.browser-text/v1', title: 'Folder – Google Drive', sessionId,
    frameId: 'viewport-' + position, documentReference: folderUrl, text: '', scanLimited: false, nextControlsOffset: null,
    ...(['rows', 'row-details'].includes(args.controlView) ? { rowViewport: { top: position * 40, remaining: (3 - position) * 40, height: 80, rowCount: 6 },
      controls: names.map((label, index) => ({ rowIndex: index + 1, label: index === 1 ? prefixName : label, role: 'row',
        x: 10, y: (index + 1) * 10, selected: selected === index + 1,
        ...(args.controlView === 'row-details' ? { cells: [
          { column: 2, label: 'Owner', value: index === 0 ? 'First owner' : 'Second owner' },
          { column: 3, label: dateHeading, value: dateHeading === 'Дата изменения' ? '12 дек.' : ['13:51', '13:43'][index] ?? '—' },
          { column: 4, label: 'File size', value: index === 0 ? '7 B' : '1 KB' },
          { column: 5, label: 'Unrecognized', value: 'not a file property' },
        ].filter(cell => !args.omitOwnerColumn || cell.label !== 'Owner') } : {}) }))
        .slice(position, position + 3).filter(row => (!omit || row.rowIndex !== 4)
          && (!args.controlQuery || row.label === args.controlQuery)) }
      : { controls: [{ role: 'radio', label: 'List', checked: true, x: 2, y: 1 },
        { role: 'button', label: 'Copy link', x: 3, y: 89 }] }),
  });
  async function perform(op, args) {
    if (op === 'navigate') {
      document++;
      preparedCopy = false;
    }
    if (op === 'scroll') {
      assert.equal(args.frameId, 'viewport-' + position);
      assert.equal(args.x, 10);
      position = Math.max(0, Math.min(3, position + Math.sign(args.deltaY)));
    }
    if (op === 'click') selected = args.y / 10;
    if (op === 'capture-copy-link') {
      captures.push({ row: selected, document });
      if (preparedCopy) return { state: 'error', sessionId, reason: 'clipboard_empty' };
      preparedCopy = true;
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: refs[selected - 1] };
    }
    if (args.controlView === 'row-details' && omitFirstOwnerColumn) {
      omitFirstOwnerColumn = false;
      return nextFrame({ ...args, omitOwnerColumn: true });
    }
    return nextFrame(args);
  }
  const run = (input = {}) => executeWorkflow(command, parser(command, { url: folderUrl, limit: 4, ...input }), perform);
  const first = await run();
  assert.deepEqual(first.items, ['Duplicate', 'Duplicate', 'Third', 'Fourth'].map((name, i) => ({ name, rowIndex: i + 1 })));
  assert.equal(first.rowCount, 6);
  assert.match(first.nextCursor, /^4\./u);
  const last = await run({ cursor: first.nextCursor });
  assert.deepEqual(last.items, [{ name: 'Fifth', rowIndex: 5 }, { name: 'Sixth', rowIndex: 6 }]);
  assert.equal(last.nextCursor, null);
  assert.deepEqual(captures, [], 'the original names-only page never selects files');
  const linked = await run({ includeLinks: true });
  assert.equal(linked.nextCursor, first.nextCursor);
  assert.deepEqual(linked.items.map(item => item.url), refs.slice(0, 4));
  assert.equal(new Set(linked.items.map(item => item.id)).size, 4, 'equal names are separate native links');
  const linkedLast = await run({ cursor: linked.nextCursor, includeLinks: true });
  assert.deepEqual(linkedLast.items.map(item => item.url), refs.slice(4));
  assert.equal(linkedLast.nextCursor, null);
  assert.deepEqual(captures.map(copy => copy.row), [1, 2, 2, 2, 3, 4, 5, 6, 6, 6]);
  assert.equal(captures[2].document, captures[0].document, 'first retry keeps the mounted list');
  assert.notEqual(captures[3].document, captures[2].document, 'persistent failure reopens the exact list once');
  omitFirstOwnerColumn = true;
  const detailed = await run({ limit: 2, includeDetails: true, includeLinks: true });
  assert.deepEqual(detailed.items.map(({ url, properties }) => ({ url, ...properties })), [
    { url: refs[0], ownerDisplay: 'First owner', modifiedDisplay: '12 дек.', sizeDisplay: '7 B', sizeBytes: 7 },
    { url: refs[1], ownerDisplay: 'Second owner', modifiedDisplay: '12 дек.', sizeDisplay: '1 KB' },
  ]);
  // The folder's sort menu changes the meaning of the same column. A
  // personal edit time is neither a view nor the last edit by any author.
  const viewed = ['13:51', '13:43', undefined], unknown = [undefined, undefined, undefined];
  for (const [heading, expected] of [
    ['Дата просмотра мной', viewed], ['Last opened by me', viewed],
    ['Дата изменения мной', unknown], ['Last modified by me', unknown], ['', unknown],
  ]) {
    dateHeading = heading;
    const page = await run({ limit: 3, includeDetails: true });
    assert.deepEqual(page.items.map(({ properties }) => properties.openedDisplay), expected, dateHeading);
    assert.ok(page.items.every(({ properties }) => !Object.hasOwn(properties, 'modifiedDisplay')), dateHeading);
  }
  prefixName = 'Moved';
  await assert.rejects(run({ cursor: first.nextCursor }), /EDITORS_TARGET_UNVERIFIED/u);
  prefixName = 'Duplicate';
  sessionId = 'different-browser-session';
  await assert.rejects(run({ cursor: first.nextCursor }), /EDITORS_TARGET_UNVERIFIED/u);
  omit = true;
  await assert.rejects(run({ limit: 5 }), /EDITORS_TARGET_UNVERIFIED/u);
  omit = false;
  position = 0;
  const spec = parser('resolve-drive-folder-item', { url: folderUrl, rowIndex: 6, name: 'Sixth' });
  assert.equal((await executeWorkflow('resolve-drive-folder-item', spec, perform)).id, docUrl.split('/')[5]);
  position = 0;
  selected = 0;
  await assert.rejects(executeWorkflow('resolve-drive-folder-item', { ...spec, name: 'Fifth' }, perform),
    /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(selected, 0);
});

test('the materialized Drive folder CLI lists immediate children and keeps connector paging in the same folder and session', async t => {
  const command = 'list-drive-folder-page';
  const directory = await mkdtemp(join(tmpdir(), 'folder-connector-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE',
    'SELECTED_CONTROL_MATCH'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const root = 'https://drive.google.com/drive/my-drive';
  const otherFolder = 'https://drive.google.com/drive/folders/synthetic_neighbor_folder';
  const refs = ['https://drive.google.com/file/d/synthetic_binary_file/view', docUrl];
  const copied = [], visited = [], nativeChecks = [];
  const rowIds = ['synthetic_binary_file', 'synthetic_document_1234'];
  let url, selected, sessionId = 'private', count = 2, redirect = false;
  host.useFixture(async ({ operation, args }) => {
    if (operation === 'navigate') {
      visited.push(args.url);
      url = redirect ? otherFolder : args.url;
      selected = 0;
    } else if (operation === 'click') {
      assert.equal(args.x, 10, 'the only clicked controls are read-only row selections');
      selected = args.y / 10;
    } else if (operation === 'capture-copy-link') {
      assert.equal(args.x, 90);
      assert.ok(selected);
      copied.push(refs[selected - 1]);
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: copied.at(-1) };
    } else {
      assert.equal(operation, 'read-text');
      if (url === root) assert.equal(args.expectedPageUrl, root);
    }
    const rows = args.controlView === 'rows';
    let controls = rows ? refs.slice(0, count).map((_, index) => ({
      role: 'row', label: 'Same display name', rowIndex: index + 1, x: 10, y: (index + 1) * 10,
      selected: selected === index + 1,
    })) : [{ role: 'radio', label: 'List', checked: true, x: 2, y: 1 },
      { role: 'button', label: 'Copy link', x: 90, y: 9 }];
    if (args.controlMatch) {
      // Copy link may return a shortcut's destination. Only the original row
      // satisfies the signed selection constraint on the exact folder page.
      assert.equal(args.expectedPageUrl, url);
      assert.equal(args.controlMatch.role, 'button');
      assert.ok(args.controlMatch.labels.includes('Copy link'));
      const { requiredSelection } = args.controlMatch;
      assert.deepEqual(requiredSelection, { role: 'row', attribute: 'data-id', value: 'synthetic_document_1234' });
      nativeChecks.push([url, selected]);
      controls = rowIds[selected - 1] === requiredSelection.value ? controls.filter(c => c.label === 'Copy link') : [];
    }
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, documentReference: url,
      ...(url === root ? { pageVerified: true } : {}), title: 'Folder – Google Drive',
      text: count ? '' : 'Drop files here', frameId: 'folder-frame', controls, nextControlsOffset: null,
      scanLimited: false, ...(rows ? { rowViewport: { top: 0, remaining: 0, rowCount: count, height: 100 } } : {}) };
  });
  const run = (spec, entry = command, guest = false) => packaged.runEditors([entry, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    ...(guest ? { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' } : {}),
  });
  const spec = { url: folderUrl, page_size: 1, page_token: null };
  const first = await run(spec);
  assert.equal(first.state, 'ready');
  assert.equal(first.items[0].id, 'synthetic_binary_file');
  assert.equal(first.items[0].kind, 'drive-file');
  assert.ok(first.next_page_token);
  assert.equal(first.next_page_token, first.nextCursor);
  const continuation = { ...spec, page_token: first.next_page_token };
  const second = await run(continuation);
  assert.equal(second.state, 'ready');
  assert.equal(second.items[0].url, docUrl);
  assert.equal(second.next_page_token, null);
  const legacy = await run({ url: folderUrl, limit: 1, cursor: first.nextCursor });
  assert.deepEqual(legacy.items, [{ name: 'Same display name', rowIndex: 2 }]);
  assert.equal(Object.hasOwn(legacy, 'next_page_token'), false);
  assert.equal((await run({ ...continuation, url: otherFolder })).code, 'EDITORS_TARGET_UNVERIFIED');
  sessionId = 'unrelated-owner-session';
  assert.equal((await run(continuation)).code, 'EDITORS_TARGET_UNVERIFIED');
  for (const extra of [{ cursor: first.nextCursor }, { page_size: 101 }, { page_token: 'arbitrary_token' }]) {
    assert.equal((await run({ ...spec, ...extra })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.deepEqual(copied, refs, 'bad continuation and legacy names-only reads never acquire any native link');
  count = 0;
  const empty = await run({ url: 'root', page_token: null });
  assert.equal(empty.state, 'ready');
  assert.deepEqual(empty.items, []);
  assert.equal(empty.next_page_token, null);

  const list = 'list-drive-folder';
  const child = 'https://drive.google.com/drive/folders/synthetic_child_folder';
  refs.push(child);
  count = 3;
  const partial = await run({ url: 'root', top_k: 2 }, list);
  assert.equal(partial.state, 'ready');
  assert.deepEqual(partial.items.map(item => item.url), refs.slice(0, 2));
  assert.ok(partial.next_page_token);
  const remaining = await run({ url: 'root', page_token: partial.next_page_token });
  assert.deepEqual(remaining.items.map(item => [item.kind, item.url]), [['drive-folder', child]]);
  assert.equal(remaining.next_page_token, null);
  const defaults = await run({ url: folderUrl }, list);
  assert.equal(defaults.state, 'ready');
  assert.deepEqual(defaults.items.map(item => item.url), refs);
  assert.equal(defaults.next_page_token, null);
  assert.deepEqual(await run({ url: folderUrl }, 'fetch-drive-file'), defaults);
  assert.equal(packaged.parseCommand(['fetch-drive-file', '--spec', JSON.stringify({ url: folderUrl })]).spec.limit, 100);
  const beforeGuest = visited.length;
  assert.equal((await run({ url: folderUrl }, 'fetch-drive-file', true)).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal(visited.length, beforeGuest);
  assert.ok(!visited.includes(child), 'the linked child folder is never opened recursively');

  assert.equal(parser(list, { url: folderUrl, top_k: 150 }).limit, 100);
  const beforeInvalid = visited.length;
  for (const invalid of [{ url: folderUrl, top_k: 0 }, { url: folderUrl, top_k: 1.5 },
    { url: folderUrl, top_k: '2' }, { url: folderUrl, page_token: partial.next_page_token }]) {
    assert.equal((await run(invalid, list)).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal((await run({ url: docUrl, top_k: 2 }, list)).code, 'EDITORS_TARGET_INVALID');
  assert.equal(visited.length, beforeInvalid, 'invalid parent and arguments never reach Chromium');
  // A cheap first page may be followed by one linked page and another
  // names-only page. The shared cursor never needs links for skipped rows.
  const beforeSlice = copied.length;
  const head = await run({ url: folderUrl, limit: 1 });
  const middle = await run({ url: folderUrl, page_size: 1, page_token: head.nextCursor });
  const tail = await run({ url: folderUrl, limit: 1, cursor: middle.next_page_token });
  assert.deepEqual([...head.items, ...middle.items, ...tail.items].map(row => row.rowIndex), [1, 2, 3]);
  assert.equal(tail.nextCursor, null);
  assert.deepEqual(copied.slice(beforeSlice), [docUrl]);
  const single = { url: 'root', name: 'Same display name', rowIndex: 2 };
  const resolve = 'resolve-drive-folder-item';
  const target = await run(single, resolve);
  assert.equal(target.url, docUrl);
  assert.equal(target.rowIndex, 2);
  assert.deepEqual(copied.slice(beforeSlice), [docUrl, docUrl]);
  assert.equal((await run({ ...single, name: 'Previous name' }, resolve)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run({ ...single, rowIndex: 4 }, resolve)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run(single, resolve, true)).code, 'EDITORS_GUEST_READ_ONLY');
  assert.equal(copied.length, beforeSlice + 2);
  assert.deepEqual(nativeChecks, [], 'ordinary position lookup does not claim or need parent proof');
  const lookup = { url: 'root', name: single.name, fileId: target.id };
  const invalidAt = visited.length;
  // A host that can copy links but cannot bind a selection to an ID must
  // never turn a positional lookup into proof of direct membership.
  const oldHost = pathToFileURL(join(directory, 'without-selection.mjs')).href;
  await writeFile(new URL(oldHost), features.filter(name => name !== 'SELECTED_CONTROL_MATCH')
    .map(name => visualHostMarker(name)).join('\n') + '\nexport function runVisualSession() { throw new Error("unexpected browser call"); }');
  const unsupported = await packaged.runEditors([resolve, '--spec', JSON.stringify(lookup)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: oldHost,
  });
  assert.equal(unsupported.code, 'EDITORS_HOST_UPGRADE_REQUIRED');
  for (const invalid of [{ rowIndex: 2 }, { fileId: '' }, { fileId: docUrl }, { fileId: null }, { fileId: undefined }]) {
    assert.equal((await run({ ...lookup, ...invalid }, resolve)).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal(visited.length, invalidAt);
  // A shortcut and a native file have the same title AND clipboard URL.
  // The actual child can move on the next visit to a named folder.
  refs[0] = docUrl;
  rowIds[0] = 'synthetic_shortcut_1234';
  const direct = await run(lookup, resolve);
  assert.deepEqual(direct, { ...target, verification: 'native_drive_row', parentUrl: root });
  assert.deepEqual(nativeChecks, [[root, 1], [root, 2]]);
  rowIds.reverse();
  const named = await run({ ...lookup, url: folderUrl }, resolve);
  assert.deepEqual(named, { ...direct, rowIndex: 1, parentUrl: folderUrl });
  assert.deepEqual(nativeChecks.at(-1), [folderUrl, 1]);
  rowIds[0] = 'synthetic_second_shortcut';
  const shortcutOnly = await run(lookup, resolve);
  assert.equal(shortcutOnly.code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(shortcutOnly.outcome, 'not_dispatched');
  assert.equal(Object.hasOwn(shortcutOnly, 'parentUrl'), false);
  assert.equal((await run(lookup, resolve, true)).code, 'EDITORS_GUEST_READ_ONLY');
  redirect = true;
  const beforeRedirect = copied.length;
  assert.equal((await run(lookup, resolve)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run(single, resolve)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal((await run({ url: folderUrl }, list)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(copied.length, beforeRedirect, 'a different parent is rejected before resolving rows');
});

test('a Drive empty state needs the exact folder page and expires an old cursor', async () => {
  const command = 'list-drive-folder-page';
  const root = 'https://drive.google.com/drive/my-drive';
  const parse = config => parser(command, { url: 'root', includeLinks: true, ...config });
  let pageVerified = true;
  const calls = [];
  async function perform(operation, args) {
    calls.push(operation);
    if (operation === 'navigate') assert.equal(args.url, root);
    else assert.equal(args.expectedPageUrl, root);
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', pageVerified,
      title: 'My Drive – Google Drive', text: 'Перетащите файлы сюда', frameId: 'root-frame',
      scanLimited: false, nextControlsOffset: null, controls: args.controlView === 'rows'
        ? [] : [{ role: 'radio', label: 'List', checked: true, x: 2, y: 1 }] };
  }
  assert.equal(parse({ url: root }).url, root);
  assert.throws(() => parse({ includeLinks: 'true' }), /EDITORS_SPEC_INVALID/u);
  assert.deepEqual(await executeWorkflow(command, parse(), perform), {
    kind: 'drive-folder', url: root, representation: 'drive_folder_page', items: [], rowCount: 0, nextCursor: null,
  });
  await assert.rejects(executeWorkflow(command, parse({ cursor: `1.${'a'.repeat(43)}` }), perform),
    /EDITORS_TARGET_UNVERIFIED/u);
  pageVerified = false;
  await assert.rejects(executeWorkflow(command, parse(), perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.ok(calls.every(operation => ['navigate', 'read-text'].includes(operation)));
});

test('My Drive mounts more rows at the bottom and revalidates the prefix before paging', async () => {
  const command = 'list-drive-folder-page';
  const url = 'https://drive.google.com/drive/my-drive';
  const names = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth'];
  let position = 0, mounted = 3, replacePrefix = false, didGrow = false, selected = 0;
  const copied = [];
  let emptyReceipts = 0;
  const perform = async (operation, args) => {
    if (operation === 'navigate') {
      assert.equal(args.url, url);
      position = 0;
      mounted = 3;
      didGrow = false;
    } else if (operation === 'read-text') assert.equal(args.expectedPageUrl, url);
    if (operation === 'scroll') {
      assert.equal(args.frameId, 'root-page-' + position);
      position += Math.sign(args.deltaY);
      if (position === 2 && mounted === 3) {
        mounted = names.length;
        didGrow = true;
      }
    }
    if (operation === 'click') selected = args.y / 10;
    if (operation === 'capture-copy-link') {
      copied.push(selected);
      if (emptyReceipts) {
        emptyReceipts--;
        return { state: 'error', reason: 'clipboard_empty', sessionId: 'private' };
      }
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'private', url: docUrl };
    }
    const readingRows = args.controlView === 'rows';
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', pageVerified: true,
      frameId: 'root-page-' + position, title: 'My Drive – Google Drive', text: '',
      scanLimited: false, nextControlsOffset: null,
      ...(readingRows ? { rowViewport: { top: position * 40, remaining: (mounted - 1 - position) * 40, height: 80, rowCount: mounted },
        controls: names.slice(0, mounted).map((label, index) => ({
          role: 'row', label: replacePrefix && didGrow && index === 0 ? 'Replaced before the overlap' : label,
          rowIndex: index + 1, x: 10, y: (index + 1) * 10, selected: selected === index + 1,
        })).slice(position, position + 2) }
        : { controls: [{ role: 'radio', label: 'List', checked: true, x: 2, y: 1 },
          { role: 'button', label: 'Copy link', x: 90, y: 9 }] }) };
  };
  const run = input => executeWorkflow(command, parser(command, { url: 'root', ...input }), perform);
  const first = await run({ limit: 3 });
  assert.equal(first.rowCount, 6, 'the last mounted row is not the physical end');
  assert.deepEqual(first.items.map(item => item.name), names.slice(0, 3));
  assert.match(first.nextCursor, /^3\./u);
  const later = await run({ limit: 4, cursor: first.nextCursor });
  assert.equal(later.rowCount, 6);
  assert.deepEqual(later.items.map(item => item.name), names.slice(3));
  assert.equal(later.nextCursor, null);
  assert.equal(position, 5, 'the final names-only page reached the bottom');
  replacePrefix = true;
  await assert.rejects(run({ limit: 5 }), /EDITORS_TARGET_UNVERIFIED/u);
  const resolve = 'resolve-drive-folder-item';
  const target = parser(resolve, { url: 'root', rowIndex: 5, name: 'Fifth' });
  await assert.rejects(executeWorkflow(resolve, target, perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(selected, 0, 'a changed prefix stops before selecting any file');
  replacePrefix = false;
  assert.equal((await executeWorkflow(resolve, target, perform)).url, docUrl);
  assert.deepEqual(copied, [5], 'resolve mounts the next batch without copying links for the preceding rows');
  emptyReceipts = 2;
  copied.length = 0;
  assert.equal((await executeWorkflow(resolve, target, perform)).url, docUrl);
  assert.deepEqual(copied, [5, 5, 5], 'a fresh root listing remounts the original row before copying');
  emptyReceipts = 3;
  await assert.rejects(executeWorkflow(resolve, target, perform), { code: 'EDITORS_BROWSER_UNAVAILABLE' });
  assert.equal(copied.length, 6, 'no second reopen after a persistent failure');
});

test('renaming an original Drive file pins its viewer and saves its own native dialog once', async () => {
  const command = 'rename-file';
  const url = 'https://drive.google.com/file/d/synthetic_original_1234/view';
  const spec = parser(command, { url, title: 'source.bin', newTitle: 'new.bin' });
  let title = 'source.bin', input, modal = false, navigations = 0, saveCount = 0;
  const perform = async (op, args) => {
    if (op === 'navigate') {
      assert.equal(args.url, url);
      navigations++;
    }
    if (op === 'key') {
      assert.equal(args.key, 'Meta+A');
      assert.equal(modal, true);
    }
    if (op === 'type-text') {
      assert.equal(modal, true);
      input = args.text;
    }
    if (op === 'click') {
      if (modal) {
        assert.equal(args.expectedButtonLabel, 'ОК');
        saveCount++;
        title = input;
        modal = false;
        // The native viewer may save even when the acknowledgement is lost.
        return { state: 'error', reason: 'operation_failed' };
      }
      assert.equal(args.expectedButtonLabel, 'Переименовать файл source.bin');
      modal = true;
    }
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'native',
      title: title + ' - Google Диск', documentReference: url, nextControlsOffset: null, scanLimited: false,
      text: modal ? 'Переименовать\nОтмена\nОК' : title,
      controls: modal ? [
        { role: 'button', label: 'Отмена', x: 90, y: 80 }, { role: 'button', label: 'ОК', x: 100, y: 80 },
      ] : [{ role: 'button', label: 'Переименовать файл ' + title, x: 20, y: 10 }] };
  };
  const result = await executeWorkflow(command, spec, perform, { platform: 'darwin' });
  assert.deepEqual(result, { outcome: 'verified', id: 'synthetic_original_1234', title: 'new.bin', url });
  assert.equal(saveCount, 1);
  assert.equal(navigations, 2);
});

test('the rename CLI resolves a raw fileId before input and preserves the exact file when the outcome is uncertain', async t => {
  const command = 'rename-file', id = 'synthetic_original_1234';
  const opener = `https://drive.google.com/open?id=${id}`;
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const editor = `https://docs.google.com/document/d/${id}/edit`;
  const title = 'Original title', renamed = 'Renamed title';
  assert.equal(parser(command, { fileId: id, name: renamed }).url, opener);
  assert.equal(parser(command, { fileId: viewer, name: renamed }).url, viewer);
  assert.equal(parser(command, { url: id, newTitle: renamed }).id, id);
  assert.deepEqual(parser(command, { fileId: id, name: renamed,
    file_uri: null, mime_type: null, addParents: null, removeParents: null }), parser(command, { fileId: id, name: renamed }));
  for (const extra of [{ url: viewer }, { url: null }, { addParents: id }, { removeParents: id },
    { file_uri: '/tmp/synthetic.bin' }, { mime_type: 'application/octet-stream' }, { description: 'other metadata' }]) {
    assert.throws(() => parser(command, { fileId: id, name: renamed, ...extra }), /EDITORS_SPEC_INVALID/u);
  }

  const directory = await mkdtemp(join(tmpdir(), 'rename-native-id-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hostFile = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE',
    'LABELLED_BUTTON'];
  await writeFile(new URL(hostFile), markers.map(name =>
    visualHostMarker(name)).join('\n') + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession({ operation, args }) { return perform(operation, args); }
  `);
  const host = await import(hostFile);
  const wrong = viewer.replace(id, 'synthetic_shortcut_target_01');
  for (const [destination, fault] of [[viewer, 'lost'], [editor, 'clean'], [wrong, 'redirect']]) {
    let url = destination, modal = false, focus = false, proposed, text = title, readsRetired = false;
    const navigations = [], writes = [], saves = [];
    host.useFixture(async (operation, args) => {
      switch (operation) {
        case 'navigate':
          navigations.push(args.url);
          url = args.url === opener ? destination : args.url;
          break;
        case 'click':
          if (url === editor) {
            assert.equal(args.x, 10);
            focus = true;
          } else if (modal) {
            assert.equal(args.expectedButtonLabel, 'OK');
            saves.push(url);
            readsRetired = fault === 'lost';
            return { state: 'error', sessionId: 'private', reason: 'operation_failed' };
          } else {
            assert.equal(url, viewer);
            assert.equal(args.expectedButtonLabel, `Rename file ${title}`);
            modal = true;
          }
          break;
        case 'key':
          if (args.key === 'Enter') { saves.push(url); text = proposed; }
          else assert.match(args.key, /^(Control|Meta)\+A$/u);
          break;
        case 'type-text':
          assert.ok(modal || focus);
          assert.equal(args.text, renamed);
          writes.push(url);
          proposed = args.text;
          break;
        default: assert.equal(operation, 'read-text');
      }
      if (readsRetired) return { state: 'error', sessionId: 'private', reason: 'document_blocked' };
      const control = (role, label, x) => ({ role, label, x, y: 30 });
      const controls = url === editor ? [control('textbox', 'Rename', 10), control('button', 'Document status: Saved to Drive', 20)]
        : modal ? [control('button', 'Cancel', 30), control('button', 'OK', 40)]
        : [control('button', `Rename file ${text}`, 10)];
      return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'fresh',
        title: text + (url === editor ? ' - Google Docs' : ' - Google Drive'), documentReference: url,
        text: modal ? 'Rename\nCancel\nOK' : text, controls, scanLimited: false, nextControlsOffset: null,
        ...(args.checks ? { fieldChecks: args.checks.map(check => ({ id: check.id, state: check.values[0] === proposed ? 'matches' : 'different' })) } : {}) };
    });
    const result = await runEditors([command, '--spec', JSON.stringify({ fileId: id, name: renamed })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostFile,
    });
    if (fault === 'redirect') {
      assert.equal(result.code, 'EDITORS_TARGET_UNVERIFIED');
      assert.equal(result.stage, 'drive_rename_target');
      assert.equal(result.outcome, 'not_dispatched');
      assert.deepEqual(writes, []);
      assert.deepEqual(saves, []);
    } else {
      assert.deepEqual(writes, [destination]);
      assert.deepEqual(saves, [destination]);
      if (fault === 'lost') {
        assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
        assert.equal(result.outcome, 'unknown');
        assert.equal(result.reference, viewer);
      } else assert.deepEqual(result, { schemaVersion: 1, state: 'ready', outcome: 'verified', id, title: renamed, url: editor });
    }
    assert.deepEqual(navigations, fault === 'clean' ? [opener, editor] : [opener]);
  }
});

test('moving an editor file binds its viewer and both exact folders', () => {
  const command = 'move-drive-file';
  const destinationFolderUrl = folderUrl.replace('synthetic_folder_1234', 'different_folder_1234');
  const spec = parser(command, { url: sheetUrl, sourceFolderUrl: folderUrl, destinationFolderUrl });
  assert.equal(spec.url, 'https://drive.google.com/file/d/synthetic_sheet_1234/view');
  assert.equal(spec.sourceFolder.url, folderUrl);
  assert.equal(spec.destinationFolder.url, destinationFolderUrl);
  const myDrive = 'https://drive.google.com/drive/my-drive';
  for (const sourceFolderUrl of ['root', myDrive]) {
    assert.deepEqual(parser(command, { url: sheetUrl, sourceFolderUrl, destinationFolderUrl }).sourceFolder,
      { kind: 'drive-folder', url: myDrive, collection: true });
  }
  assert.throws(() => parser(command, { url: sheetUrl, destinationFolderUrl }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(command, { url: sheetUrl, sourceFolderUrl: sheetUrl, destinationFolderUrl }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser(command, { url: sheetUrl, sourceFolderUrl: myDrive + '?authuser=1', destinationFolderUrl }),
    /EDITORS_TARGET_INVALID/u);

  const id = 'synthetic_sheet_1234';
  const addParents = 'different_folder_1234', removeParents = 'synthetic_folder_1234';
  const connector = { fileId: sheetUrl, addParents, removeParents, name: null, file_uri: null, mime_type: null };
  assert.deepEqual(parser(command, connector), spec);
  for (const fileId of [id, 'https://drive.google.com/open?id=' + id]) {
    assert.deepEqual(parser(command, { ...connector, fileId }), parser(command, { url: id, sourceFolderUrl: folderUrl, destinationFolderUrl }));
  }
  assert.deepEqual(parser(command, { ...connector, removeParents: 'root' }),
    parser(command, { url: sheetUrl, sourceFolderUrl: 'root', destinationFolderUrl }));
  assert.deepEqual(parser(command, { ...connector, name: 'new title' }), { ...spec, newTitle: 'new title' });
  for (const change of [{ removeParents: null }, { addParents: 'root' }, { addParents: folderUrl }, { addParents: 123456789012 },
    { addParents: addParents + ',' + removeParents }, { removeParents: removeParents + ',' + addParents },
    { name: ' ' }, { name: 'first\nsecond' }, { file_uri: '/tmp/fixture.bin' }, { mime_type: 'text/plain' }, { url: sheetUrl }]) {
    assert.throws(() => parser(command, { ...connector, ...change }), /EDITORS_SPEC_INVALID/u);
  }
});

test('ordinary Drive metadata is read from the exact visible properties pane only', async () => {
  const command = 'read-drive-metadata';
  const url = 'https://drive.google.com/file/d/synthetic_original_1234/view';
  const spec = parser(command, { url });
  assert.equal(parser(command, { url: 'synthetic_original_1234' }).url, 'https://drive.google.com/open?id=synthetic_original_1234');
  let menu = false, panel = false, wrongViewer = false, opens = 0, panelReads = 0;
  const perform = async (op, args) => {
    const frame = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'native',
      title: 'source.bin - Google Диск', documentReference: url, nextControlsOffset: null,
      nextOffset: null, scanLimited: false, text: '' };
    if (args.embeddedTextPath) {
      assert.equal(op, 'read-text');
      assert.deepEqual(args, { embeddedTextPath: '/odp/embed', includeControls: false });
      if (!panel) return { state: 'error', reason: 'stale_frame', sessionId: 'private' };
      const location = panelReads++ ? 'Тестовая папка' : 'Загрузка…';
      return { ...frame, embeddedTextPath: args.embeddedTextPath, controls: [],
        documentReference: wrongViewer ? url.replace('1234', '4567') : url,
        text: ['Сведения о файле', 'Тип', 'Неизвестно', 'Размер', '7 байт', 'Местоположение', location, 'Владелец', 'я'].join('\n') };
    }
    if (op === 'click') {
      if (menu) { assert.equal(args.x, 70); panel = true; opens++; }
      else { assert.equal(args.x, 60); menu = true; }
    } else assert.ok(['navigate', 'read-text'].includes(op));
    return { ...frame, controls: menu ? [{ role: 'menuitem', label: 'Свойства D', x: 70, y: 80 }]
      : [{ role: 'menuitem', label: 'Файл', x: 60, y: 80 }] };
  };
  assert.deepEqual(await executeWorkflow(command, spec, perform), { kind: 'drive-file', id: 'synthetic_original_1234',
    url, name: 'source.bin', properties: { typeDisplay: 'Неизвестно', sizeDisplay: '7 байт', sizeBytes: 7,
      location: 'Тестовая папка', ownerDisplay: 'я' } });
  assert.equal(opens, 1);
  wrongViewer = true;
  await assert.rejects(executeWorkflow(command, spec, perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(opens, 1, 'a stale panel never substitutes another viewer');
});

test('Drive properties recover a retired menu frame without replaying an applied click', async () => {
  const command = 'read-drive-metadata';
  const url = 'https://drive.google.com/file/d/synthetic_original_1234/view';
  const spec = parser(command, { fileId: url, fields: 'id,name,size,trashed' });
  const expected = { id: 'synthetic_original_1234', name: 'sample.txt', size: '53', trashed: false };
  function fixture(failure) {
    let step = 'viewer', serial = 0;
    const clicks = [];
    const stale = { state: 'error', sessionId: 'private', reason: 'stale_frame' };
    const perform = async (op, args) => {
      if (op === 'click') {
        assert.equal(args.frameId, String(serial), 'each action uses its latest observation');
        clicks.push(args.x);
        if (failure === 'blocked') return { ...stale, reason: 'document_blocked' };
        if (failure === 'session') return { ...stale, sessionId: 'another' };
        if (failure === 'before' && clicks.length === 1) return stale;
        assert.notEqual(step, 'panel', 'never toggle a pane that already opened');
        step = step === 'viewer' ? 'menu' : 'panel';
        // Either click can reach the renderer while the response loses
        // its frame. Only the next visible state can prove that progress.
        return stale;
      }
      assert.ok(['navigate', 'read-text'].includes(op));
      if (args.embeddedTextPath && step !== 'panel') return stale;
      const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private',
        frameId: String(++serial), title: 'sample.txt - Google Drive', nextControlsOffset: null,
        nextOffset: null, scanLimited: false, text: '', controls: [],
        documentReference: failure === 'target' && clicks.length ? url.replace('1234', '9999') : url };
      if (args.embeddedTextPath) return { ...frame, embeddedTextPath: args.embeddedTextPath,
        text: 'File details\nType\nText\nSize\n53 bytes' };
      const label = step === 'menu' ? 'Свойства D' : 'Файл';
      if (!args.controlQuery || label.includes(args.controlQuery)) {
        frame.controls.push({ role: 'menuitem', label, x: step === 'menu' ? 70 : 30 + clicks.length, y: 30 });
      }
      return frame;
    };
    return { clicks, run: () => executeWorkflow(command, spec, perform) };
  }
  const applied = fixture('after');
  assert.deepEqual(await applied.run(), expected);
  assert.deepEqual(applied.clicks, [30, 70]);
  const retired = fixture('before');
  assert.deepEqual(await retired.run(), expected);
  assert.deepEqual(retired.clicks, [30, 31, 70], 'the replacement File item has a different position');
  for (const [failure, code] of [['target', 'EDITORS_TARGET_UNVERIFIED'], ['session', 'EDITORS_SESSION_CHANGED'],
    ['blocked', 'EDITORS_DOCUMENT_BLOCKED']]) {
    const stopped = fixture(failure);
    await assert.rejects(stopped.run(), { code });
    assert.deepEqual(stopped.clicks, [30]);
  }
});

test('the materialized Drive metadata CLI projects only selected evidence from the exact file or folder', async t => {
  const command = 'read-drive-metadata';
  const id = 'synthetic_original_1234', viewer = 'https://drive.google.com/file/d/' + id + '/view';
  const opener = 'https://drive.google.com/open?id=' + id;
  const redirected = viewer.replace(id, 'synthetic_other_file');
  const directory = await mkdtemp(join(tmpdir(), 'drive-metadata-connector-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'EMBEDDED_TEXT', 'ROW_CONTROLS', 'LABELLED_BUTTON'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession(input) { return perform(input); }
    `);
  const host = await import(hostUrl);
  const navigated = [];
  let url, size = '7 bytes', type = 'Binary', redirect = false, panelReads = 0, trashed = false;
  host.useFixture(async ({ operation, args, referenceRoutes }) => {
    if (operation === 'navigate') {
      navigated.push(args.url);
      url = args.url === opener ? redirect ? redirected : viewer : args.url;
    } else assert.equal(operation, 'read-text', 'a preopened properties panel requires no external input');
    const folder = url === folderUrl;
    const panel = args.embeddedTextPath;
    if (panel) {
      panelReads++;
      assert.equal(panel, '/odp/embed');
      assert.ok(referenceRoutes.some(route => route.readPanelPaths?.includes(panel)));
    }
    const controls = folder && args.controlQuery === 'details'
      ? [{ role: 'button', label: 'Hide details', x: 40, y: 10 }]
      : !folder && !trashed ? [{ role: 'menuitem', label: 'File', x: 25, y: 10 }] : [];
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: 'native',
      title: 'Fixture - Google Drive', documentReference: url, nextControlsOffset: null, scanLimited: false,
      nextOffset: null, controls, ...(panel ? { embeddedTextPath: panel,
        text: [folder ? 'Folder details' : 'File details', 'Type', folder ? 'Google Drive folder' : type,
          'Size', size, 'Owner', 'Fixture account', 'Location', 'Fixture parent'].join('\n') }
        : { text: folder ? 'Fixture\nDetails\nActivity' : trashed ? 'This file is in the trash.' : '' }) };
  });
  const run = spec => packaged.runEditors([command, '--spec', JSON.stringify(spec)], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
  });
  const ready = { schemaVersion: 1, state: 'ready' };
  assert.deepEqual(await run({ fileId: id, fields: 'id, name,webViewLink,size' }),
    { ...ready, id, name: 'Fixture', webViewLink: viewer, size: '7' });
  const legacy = await run({ url: viewer });
  assert.equal(legacy.properties.ownerDisplay, 'Fixture account');
  assert.deepEqual(await run({ fileId: viewer }), legacy);
  size = '1 KB';
  assert.deepEqual(await run({ fileId: viewer, fields: 'name,size' }), { ...ready, name: 'Fixture' });
  size = '0 bytes';
  assert.deepEqual(await run({ fileId: viewer, fields: 'size' }), { ...ready, size: '0' });
  assert.deepEqual(await run({ fileId: folderUrl, fields: 'id,size' }), { ...ready, id: 'synthetic_folder_1234' });
  assert.deepEqual(await run({ fileId: folderUrl, fields: 'mimeType' }), { ...ready, mimeType: 'application/vnd.google-apps.folder' });
  for (const [label, mime] of [['Google Docs', 'document'], ['Google Таблицы', 'spreadsheet'], ['Google Slides', 'presentation']]) {
    type = label;
    assert.deepEqual(await run({ fileId: viewer, fields: 'mimeType,size' }), { ...ready, mimeType: 'application/vnd.google-apps.' + mime, size: '0' });
  }
  // An Office original can open in Sheets. Its editor link alone does not
  // establish a native Google MIME, even after the viewer's ID matches.
  const bookUrl = 'https://docs.google.com/spreadsheets/d/' + id + '/edit#gid=17';
  type = 'Microsoft Excel';
  size = '19\u202f024 байта';
  assert.deepEqual(await run({ fileId: bookUrl, fields: 'id,mimeType,size' }), { ...ready, id, size: '19024' });
  assert.deepEqual(await run({ fileId: id, fields: 'trashed,size' }), { ...ready, trashed: false, size: '19024' });
  const readsBeforeTrash = panelReads;
  const visitsBeforeTrash = navigated.length;
  trashed = true;
  assert.deepEqual(await run({ fileId: id, fields: 'id,name,webViewLink,trashed' }),
    { ...ready, id, name: 'Fixture', webViewLink: viewer, trashed: true });
  assert.deepEqual(await run({ fileId: bookUrl, fields: 'webViewLink,trashed' }),
    { ...ready, webViewLink: bookUrl.split('#')[0], trashed: true });
  assert.equal(panelReads, readsBeforeTrash, 'the native trash banner supplies the result without reading Details');
  assert.deepEqual(navigated.slice(visitsBeforeTrash), [opener, viewer], 'reuse the confirmed viewer for each projection');
  trashed = false;
  size = '1,234,567 bytes';
  assert.deepEqual(await run({ fileId: viewer, fields: 'size' }), { ...ready, size: '1234567' });
  size = '1,234 567 bytes';
  assert.deepEqual(await run({ fileId: viewer, fields: 'size' }), ready);
  const reads = panelReads;
  redirect = true;
  assert.equal((await run({ fileId: id, fields: 'name,trashed' })).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(panelReads, reads, 'a shortcut redirect cannot read target metadata as the original ID');
  const traversed = navigated.length;
  for (const extra of [{ fields: '*' }, { fields: 'id,permissions' }, { fields: 'owners(displayName)' },
    { fields: 'id,' }, { fields: null }, { includeLabels: 'L1' }, { includePermissionsForView: 'published' },
    { acknowledgeAbuse: true }, { url: viewer }]) {
    assert.equal((await run({ fileId: id, ...extra })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal(navigated.length, traversed);
});

test('Drive access metadata requires one positive Share button on the exact native file', async () => {
  const command = 'read-drive-metadata';
  const input = parser(command, { url: sheetUrl, view: 'access' });
  const labels = ['Опубликовать. Доступно только вам.', 'Share. Private to only you.'];
  const button = label => ({ role: 'button', label, x: 90, y: 30 });
  function fixture({ controls = [button(labels[0])], documentReference = sheetUrl, scanLimited = false } = {}) {
    let reads = 0;
    return async (op, args) => {
      assert.equal(op, 'read-text', 'a metadata read has no Share click or permission mutation');
      if (reads++) assert.deepEqual(args.controlMatch, { role: 'button', labels });
      return { state: 'ready', kind: 'trelio.browser-text/v1', title: 'Review – Google Sheets', sessionId: 'private-test',
        documentReference: reads === 1 ? sheetUrl : documentReference, frameId: 'fresh', scanLimited,
        nextControlsOffset: null, text: labels[0], controls: args.controlMatch ? controls : [] };
    };
  }
  const run = options => executeWorkflow(command, input, fixture(options), { controlMatchEnabled: true });
  const expected = { kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl,
    visibleAccess: { audience: 'only_current_account', source: 'editor_share_button' } };
  assert.deepEqual(await run(), expected);
  assert.deepEqual(await run({ controls: [button(labels[1])] }), expected);
  for (const bad of [{ controls: [] }, { controls: labels.map(button) }, { controls: [button('Share')] }, { scanLimited: true }]) {
    await assert.rejects(run(bad), error => error.code === 'EDITORS_UI_UNSUPPORTED' && error.stage === 'drive_visible_access');
  }
  await assert.rejects(run({ documentReference: sheetUrl.replace('#gid=0', '#gid=21') }), /EDITORS_TARGET_UNVERIFIED/u);
  await assert.rejects(executeWorkflow(command, input, () => assert.fail('an older host must not receive a browser call')),
    /EDITORS_HOST_UPGRADE_REQUIRED/u);
  assert.throws(() => parser(command, { url: folderUrl, view: 'access' }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parser(command, { url: sheetUrl, view: 'access', permissions: true }), /EDITORS_SPEC_INVALID/u);
});

test('Drive general access reads the exact native dialog without changing its audience or disclosing the roster', async t => {
  const command = 'read-drive-metadata';
  const input = parser(command, { url: sheetUrl, view: 'general_access' });
  const title = 'Review';
  function fixture({ russian = false, preopened = false, duplicate = false, lost = false, foreign = false,
    wrongMode = false, clipped = false, privateOpener = false, imageOnly = false, audience, navigate, wrongFile = false } = {}) {
    let panel = preopened;
    const calls = [];
    const opener = privateOpener ? russian ? 'Опубликовать. Доступно только вам.' : 'Share. Private to only you.'
      : russian ? 'Поделиться' : 'Share';
    const mode = audience ?? (russian ? 'Все, у кого есть ссылка' : 'Restricted');
    const button = (label, x = 30) => ({ role: 'button', label, x, y: 30 });
    const controls = panel => panel
      ? [{ ...button(wrongMode ? 'Anyone with the link' : mode), role: 'combobox' }, button(russian ? 'Готово' : 'Done', 45)]
      : duplicate ? [button(opener), button(opener, 60)] : [button(opener)];
    const perform = async (op, args) => {
      calls.push(op);
      if (op === 'click') {
        // A marked frame can only dispatch its original point. A second
        // label-based selector would cause the real host to refuse the click.
        assert.deepEqual(args, { frameId: 'matched', x: 30, y: 30 });
        assert.equal(panel, false, 'opening is the only permitted click');
        panel = true;
        if (lost) return { state: 'error', sessionId: 'private-test', reason: 'response_lost' };
      } else if (op === 'navigate') assert.equal(args.url, navigate);
      else assert.equal(op, 'read-text');
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private-test',
        frameId: args?.controlMatch?.labels.includes(opener) ? 'matched' : 'native',
        documentReference: wrongFile ? sheetUrl.replace('1234', '9999')
          : foreign && panel ? sheetUrl.replace('#gid=0', '#gid=8') : sheetUrl, title: title + ' - Google Sheets',
        // Chromium can paint the dialog while exposing neither its text nor its controls.
        // The toolbar seen before the click cannot establish the dialog's current mode.
        controls: panel && imageOnly ? [] : controls(panel), scanLimited: false,
        nextControlsOffset: null, nextOffset: clipped && panel ? 6000 : null,
        text: !panel ? 'Toolbar' : imageOnly ? '' : (russian ? ['Поделиться', `«${title}»`, 'Пользователи с доступом'] :
          [`Share "${title}"`, 'People with access']).concat(['Synthetic Person', 'person@example.test',
          russian ? 'Общий доступ' : 'General access', mode]).join('\n') };
    };
    return { calls, perform, run: () => executeWorkflow(command, input, perform, { controlMatchEnabled: true, labelledButton: true }) };
  }
  const result = audience => ({ kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl,
    visibleAccess: { audience, source: 'editor_share_dialog' } });
  const en = fixture({ lost: true });
  assert.deepEqual(await en.run(), result('restricted'));
  assert.equal(en.calls.filter(op => op === 'click').length, 1);
  const ru = fixture({ russian: true, preopened: true });
  assert.deepEqual(await ru.run(), result('anyone_with_link'));
  assert.deepEqual(ru.calls, ['read-text']);
  const directory = await mkdtemp(join(tmpdir(), 'editor-general-access-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'CONTROL_MATCH', 'LABELLED_BUTTON'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession({ operation, args }) { return perform(operation, args); }
    `);
  const packed = fixture();
  (await import(hostUrl)).useFixture(packed.perform);
  assert.deepEqual(await packaged.runEditors([command, '--spec', JSON.stringify({ url: sheetUrl, view: 'general_access' })],
    { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl }),
    { schemaVersion: 1, state: 'ready', ...result('restricted') });
  assert.equal(packed.calls.filter(op => op === 'click').length, 1);
  const remove = 'remove-public-link-access';
  const executeRemove = async (browser, url = sheetUrl, guest = false) => {
    (await import(hostUrl)).useFixture(browser.perform);
    return packaged.runEditors([remove, '--spec', JSON.stringify({ url })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
      ...(guest ? { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' } : {}),
    });
  };
  const expectedNoop = { schemaVersion: 1, state: 'ready', ...result('restricted'), changed: false, outcome: 'verified' };
  const privateFile = fixture({ privateOpener: true, russian: true, audience: 'Ограниченный доступ' });
  assert.deepEqual(await executeRemove(privateFile), expectedNoop);
  assert.equal(privateFile.calls.filter(op => op === 'click').length, 1, 'only the exact Share opener is used');
  const driveViewer = 'https://drive.google.com/file/d/synthetic_sheet_1234/view?resourcekey=0-test';
  const driveOpen = 'https://drive.google.com/open?id=synthetic_sheet_1234&resourcekey=0-test';
  assert.deepEqual(await executeRemove(fixture({ privateOpener: true, navigate: driveOpen }), driveViewer), expectedNoop);
  for (const [options, code, expectedClicks] of [
    [{ audience: 'Anyone with the link' }, 'UI_UNSUPPORTED', 0],
    [{ audience: 'Example Workspace' }, 'UI_UNSUPPORTED', 0],
    [{ privateOpener: true, preopened: true }, 'UI_UNSUPPORTED', 0],
    [{ privateOpener: true, russian: true, imageOnly: true }, 'UI_UNSUPPORTED', 1],
    [{ privateOpener: true, audience: 'Anyone with the link' }, 'TARGET_UNVERIFIED', 1],
    [{ privateOpener: true, foreign: true }, 'TARGET_UNVERIFIED', 1],
  ]) {
    const browser = fixture(options);
    const refused = await executeRemove(browser);
    assert.equal(refused.code, 'EDITORS_' + code);
    assert.equal(refused.outcome, 'not_dispatched');
    assert.equal(browser.calls.filter(op => op === 'click').length, expectedClicks);
    assert.ok(!JSON.stringify(refused).includes('person@example.test'));
  }
  const wrong = fixture({ privateOpener: true, navigate: driveOpen, wrongFile: true });
  assert.equal((await executeRemove(wrong, driveViewer)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.ok(wrong.calls.every(op => ['navigate', 'read-text'].includes(op)));
  const guest = fixture({ privateOpener: true });
  assert.equal((await executeRemove(guest, sheetUrl, true)).code, 'EDITORS_GUEST_READ_ONLY');
  assert.deepEqual(guest.calls, []);
  for (const invalid of [folderUrl, 'gdrive://synthetic_sheet_1234', 'synthetic_sheet_1234', '/tmp/report.xlsx']) {
    assert.equal((await executeRemove(guest, invalid)).code, 'EDITORS_TARGET_INVALID');
  }
  assert.throws(() => parser(remove, { url: sheetUrl, confirm: true }), /EDITORS_SPEC_INVALID/u);
  const ambiguous = fixture({ duplicate: true });
  await assert.rejects(ambiguous.run(), { code: 'EDITORS_UI_UNSUPPORTED', stage: 'drive_general_access' });
  assert.ok(ambiguous.calls.every(op => op === 'read-text'));
  const foreign = fixture({ foreign: true });
  await assert.rejects(foreign.run(), { code: 'EDITORS_TARGET_UNVERIFIED', stage: 'drive_general_access' });
  assert.equal(foreign.calls.filter(op => op === 'click').length, 1);
  for (const bad of [{ wrongMode: true }, { clipped: true }]) {
    const invalid = fixture({ preopened: true, ...bad });
    await assert.rejects(invalid.run(), { code: 'EDITORS_UI_UNSUPPORTED', stage: 'drive_general_access' });
    assert.ok(invalid.calls.every(op => op === 'read-text'));
  }
  assert.throws(() => parser(command, { url: folderUrl, view: 'general_access' }), /EDITORS_TARGET_INVALID/u);
});

test('a protected link restriction changes only direct link access on a native owned root file', async t => {
  const title = 'Review', root = 'https://drive.google.com/drive/my-drive';
  const directory = await mkdtemp(join(tmpdir(), 'editor-restrict-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'CONTROL_MATCH', 'LABELLED_BUTTON', 'ROW_CONTROLS',
    'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE', 'SELECTED_CONTROL_MATCH'];
  await writeFile(new URL(hostUrl), features.map(name => visualHostMarker(name)).join('\n') + `
    let perform;
    export function useFixture(value) { perform = value; }
    export function runVisualSession({ operation, args }) { return perform(operation, args); }
    export async function readSkillInput(stream) {
      let text = '';
      for await (const chunk of stream) text += chunk;
      return JSON.parse(text);
    }
  `);
  const host = await import(hostUrl);
  const command = 'restrict-drive-link';
  const restricted = 'Доступ ограничен.', publicLink = 'Все, у кого есть ссылка';
  const argv = ['edit', command, '--input-stdin'];
  const env = { TRELIO_SKILL_ID: 'google-editors-web', TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  for (const invalid of [[command, '--spec', '{}'], [command, '--input-stdin'], ['edit', command, '--spec', '{}']]) {
    assert.equal((await packaged.runEditors(invalid, env)).code, 'EDITORS_COMMAND_INVALID');
  }
  assert.equal((await packaged.runEditors(argv, { ...env, TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  assert.throws(() => parser(command, { url: sheetUrl, confirm: true }), /EDITORS_SPEC_INVALID/u);

  async function run({ shortcut, wrongOwner, inherited, changedBefore, duplicate, privateFile, imageOnly,
    lost, notSaved, differentFile, changedAfter } = {}) {
    let pane = 'editor', selected = false, mode = privateFile ? restricted : publicLink, writes = 0;
    const sessionId = 'private-test';
    const control = (label, x, role = 'button') => ({ label, x, y: 30, role });
    host.useFixture(async (op, args) => {
      if (op === 'navigate') {
        assert.ok([sheetUrl, root].includes(args.url));
        pane = args.url === root ? 'root' : 'editor';
      } else if (op === 'capture-copy-link') {
        assert.ok(pane === 'root' && selected);
        return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId, url: sheetUrl };
      } else if (op === 'click') {
        if (pane === 'root' && args.x === 1) selected = true;
        else if (pane === 'editor' && args.x === 2) pane = 'share';
        else if (pane === 'share' && args.x === 3) pane = 'menu';
        else if (pane === 'menu' && args.x === 4) {
          writes++;
          pane = 'share';
          if (!notSaved) mode = restricted;
          if (lost) return { state: 'error', sessionId, reason: 'response_lost' };
        } else throw Error('unexpected input');
      } else assert.equal(op, 'read-text');

      const frame = { kind: 'trelio.browser-text/v1', state: 'ready', sessionId, frameId: 'native',
        nextOffset: null, nextControlsOffset: null, scanLimited: false, text: '' };
      if (pane === 'root') {
        if (op === 'read-text') assert.equal(args.expectedPageUrl, root);
        let controls = [{ ...control('List', 0, 'radio'), checked: true }, control('Copy link', 5),
          control('Google Account: Owner (owner@example.test)', 6, 'link')];
        if (args.controlView === 'rows') {
          frame.rowViewport = { top: 0, remaining: 0, rowCount: 1, height: 100 };
          controls = [{ ...control(title, 1, 'row'), rowIndex: 1, selected }];
        } else if (args.controlMatch) {
          assert.deepEqual(args.controlMatch.requiredSelection,
            { role: 'row', attribute: 'data-id', value: 'synthetic_sheet_1234' });
          controls = !shortcut && selected ? [control('Copy link', 5)] : [];
        }
        return { ...frame, controls, pageVerified: true, title: 'Folder – Google Drive' };
      }

      frame.documentReference = differentFile && writes ? sheetUrl.replace('1234', '9999') : sheetUrl;
      frame.title = title + ' - Google Sheets';
      if (pane === 'editor') {
        const opener = mode === restricted ? 'Опубликовать. Доступно только вам.' : 'Опубликовать. ' + publicLink;
        return { ...frame, controls: [control('Файл', 0, 'menuitem'), control(opener, 2)], nextControlsOffset: 40 };
      }
      if (imageOnly) return { ...frame, controls: [] };
      const controls = [control(mode, 3, 'combobox'), control('Готово', 7)];
      if (pane === 'menu') {
        controls.push(control(restricted, 4, 'option'));
        if (duplicate) controls.push(control(restricted, 8, 'option'));
      }
      const changed = changedBefore && pane === 'menu' || changedAfter && writes;
      const text = ['Поделиться', '«Review»', 'Пользователи с доступом', 'Owner',
        wrongOwner ? 'other@example.test' : 'owner@example.test', 'Владелец', 'Existing', 'existing@example.test',
        changed ? 'Редактор' : 'Читатель', 'Общий доступ', mode, ...(mode === restricted ? [] : ['Читатель']),
        ...(inherited ? ['Унаследовано от папки'] : []), 'Копировать ссылку', 'Готово'].join('\n');
      return { ...frame, controls, text };
    });
    const result = await packaged.runEditors(argv, env, Readable.from([JSON.stringify({ url: sheetUrl })]));
    assert.ok(!JSON.stringify(result).includes('@'));
    return { result, writes };
  }

  const verified = { schemaVersion: 1, state: 'ready', kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl,
    visibleAccess: { audience: 'restricted', source: 'editor_share_dialog' }, changed: true, outcome: 'verified' };
  assert.deepEqual(await run(), { writes: 1, result: verified });
  assert.deepEqual(await run({ lost: true }), { writes: 1, result: verified });
  assert.deepEqual(await run({ privateFile: true }), { writes: 0, result: { ...verified, changed: false, outcome: 'unchanged' } });
  const image = await run({ imageOnly: true });
  assert.deepEqual([image.writes, image.result.code, image.result.outcome, image.result.stage, image.result.reference],
    [0, 'EDITORS_UI_UNSUPPORTED', 'not_dispatched', 'drive_link_visual_review', sheetUrl]);
  for (const option of ['shortcut', 'wrongOwner', 'inherited', 'changedBefore', 'duplicate']) {
    const { result, writes } = await run({ [option]: true });
    assert.deepEqual([result.outcome, writes], ['not_dispatched', 0], option);
  }
  for (const option of ['notSaved', 'differentFile', 'changedAfter']) {
    const { result, writes } = await run({ [option]: true });
    assert.deepEqual([result.code, result.outcome, result.reference, writes],
      ['EDITORS_ACTION_UNKNOWN', 'unknown', sheetUrl, 1], option);
  }
});

test('materialized sharing selects one exact recipient and verifies the unchanged remainder of the saved roster', async t => {
  const title = 'Review', email = 'trelio.qa.synthetic.recipient@gmail.com';
  const base = { url: sheetUrl, user_email: email };
  const command = 'share-drive-file', verify = 'verify-drive-share';
  const input = { ...base, permission: 'commenter' };
  const directory = await mkdtemp(join(tmpdir(), 'editor-share-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const packaged = await materializeEditors(directory);
  const hostUrl = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT',
    'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE', 'CONTROL_MATCH', 'LABELLED_BUTTON'];
  await writeFile(new URL(hostUrl), features.map(name =>
    visualHostMarker(name)).join('\n') + `
      let perform;
      export function useFixture(value) { perform = value; }
      export function runVisualSession({ operation, args }) { return perform(operation, args); }
      export async function readSkillInput(stream) {
        let text = '';
        for await (const chunk of stream) text += chunk;
        return JSON.parse(text);
      }
    `);
  const host = await import(hostUrl);
  const env = { TRELIO_SKILL_ID: 'google-editors-web',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl };
  const labels = {
    heading: `Share "${title}"`, file: 'File', share: 'Share', send: 'Send', done: 'Done',
    add: 'Add people, groups, and calendar events', people: 'People with access', general: 'General access',
    restricted: 'Restricted', notify: 'Notify people', owner: 'Owner', member: 'Viewer', editor: 'Editor',
    commenter: 'Commenter', remove: 'Remove ',
  };
  const ruLabels = {
    heading: `Настройки доступа к файлу «${title}»`, file: 'Файл', share: 'Поделиться',
    send: 'Отправить', done: 'Готово', add: 'Добавьте пользователей и группы', people: 'Пользователи с доступом',
    general: 'Общий доступ', restricted: 'Доступ ограничен', notify: 'Уведомить пользователей',
    owner: 'Владелец', member: 'Читатель', editor: 'Редактор', commenter: 'Комментатор', remove: 'Удалить ',
  };
  function fixture({ locale = labels, lost = false, foreign = false, swap = false, duplicate = false, pending = false,
    wrongAfter = false, wrongAudience = false, unknownRole = false, refusal = false, existing = false, extraChip = false,
    fileUrl = sheetUrl, wrongFileOnReadback = false, delayedDraft = false, imageOnly = false, changedOnOpen = false } = {}) {
    let pane = pending ? 'draft' : 'editor', typed = '', checked = true, role = locale.editor;
    let granted = existing ? locale.commenter : undefined;
    const submits = [], clicks = [];
    const el = (label, x, role = 'button', state) => ({ label, x, y: 30, role, ...state });
    const perform = async (op, args) => {
      if (op === 'navigate') {
        assert.equal(args.url, fileUrl);
        pane = refusal && submits.length ? 'warning' : 'editor';
      } else if (op === 'click') {
        clicks.push({ phase: pane, x: args.x });
        if (pane === 'editor' && args.x === 1) {
          assert.equal(args.expectedButtonLabel, imageOnly ? 'Опубликовать. Доступно только вам.' : locale.share);
          pane = 'roster';
          if (changedOnOpen) return { state: 'ready', sessionId: 'other-session' };
        } else if (pane === 'roster' && args.x === 2) {
          pane = 'suggest';
        } else if (pane === 'suggest' && args.x === 3) {
          assert.equal(typed, email);
          pane = 'draft';
        } else if (pane === 'draft' && args.x === 6) {
          pane = 'roles';
        } else if (pane === 'roles' && args.x === 7) {
          pane = 'draft';
          role = locale.commenter;
        } else if (pane === 'draft' && args.x === 8) {
          checked = !checked;
        } else if (pane === 'draft' && args.x === 9) {
          assert.equal(args.expectedButtonLabel, checked ? locale.send : locale.share);
          submits.push({ email, role, checked });
          if (!refusal) granted = role;
          pane = refusal ? 'warning' : 'editor';
          if (lost) return { state: 'error', sessionId: 'private-test', reason: 'response_lost' };
        } else throw Error('unexpected synthetic click: ' + pane + ' ' + args.x);
      } else if (op === 'type-text') {
        assert.equal(pane, 'suggest');
        typed = args.text;
      } else if (op === 'key') {
        assert.equal(pane, 'suggest');
        assert.ok(['Meta+A', 'Control+A'].includes(args.key));
      } else assert.equal(op, 'read-text');

      let controls, text;
      if (pane === 'editor') {
        controls = [el(imageOnly ? 'Опубликовать. Доступно только вам.' : locale.share, 1), el(locale.file, 10, 'menuitem')];
        text = 'Editor toolbar';
      } else if (pane === 'warning') {
        controls = [el(locale.share, 9), el('Cancel', 11)];
        text = 'Share with people outside your organization?';
      } else if (['roster', 'suggest'].includes(pane)) {
        const mode = wrongAudience && submits.length ? 'Anyone with the link' : locale.restricted;
        controls = [el(locale.add, 2, 'combobox'), el(mode, 4, 'combobox'), el(locale.done, 5)];
        if (pane === 'suggest' && typed) controls.push(el('Different person ' + email + '.test', 12, 'option'),
          el('Exact synthetic recipient ' + email, 3, 'option'), ...(duplicate ? [el('Another person ' + email, 13, 'option')] : []));
        text = [locale.heading, locale.add, locale.people, 'Synthetic Owner (you)', 'owner@example.test', locale.owner,
          'Existing Person', 'existing@example.test', wrongAfter && submits.length ? locale.editor
            : unknownRole ? 'A role we cannot establish' : locale.member,
          ...(granted ? ['Exact synthetic recipient', email, granted] : []),
          locale.general, mode, 'Copy link', locale.done].join('\n');
      } else {
        const shown = swap ? 'different.recipient@gmail.com' : email;
        controls = [el(locale.remove + shown, 14), el(role, 6, 'combobox'), el(locale.notify, 8, 'checkbox', { checked }),
          el(checked ? locale.send : locale.share, 9), ...(pane === 'roles' ? [el(locale.commenter, 7, 'menuitem')] : [])];
        text = [locale.heading, 'Exact synthetic recipient', shown, ...(extraChip ? ['extra@example.test'] : []), role, locale.notify, checked ? locale.send : locale.share].join('\n');
      }
      if (pane === 'roster' && imageOnly || delayedDraft && pane === 'draft' && op === 'read-text') {
        controls = [];
        text = '';
        delayedDraft = false;
      }
      if (args.controlQuery) controls = controls.filter(item => item.label.includes(args.controlQuery));
      if (args.controlMatch) controls = controls.filter(item => item.role === args.controlMatch.role
        && args.controlMatch.labels.includes(item.label));
      const original = fileUrl !== sheetUrl;
      const wrongTarget = foreign && pane === 'draft' || wrongFileOnReadback && submits.length;
      const reference = wrongTarget ? original
        ? fileUrl.replace('synthetic_drive_share_1234', 'synthetic_same_name_1234')
        : sheetUrl.replace('#gid=0', '#gid=8') : fileUrl;
      return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private-test', frameId: 'native',
        documentReference: reference, title: title + (original ? ' - Google Drive' : ' - Google Sheets'),
        controls, nextOffset: null, nextControlsOffset: pane === 'editor' && imageOnly ? 40 : null, scanLimited: false, text };
    };
    return { perform, submits, clicks };
  }
  const run = (fake, request = input, name = command) => {
    host.useFixture(fake.perform);
    return packaged.runEditors([name, '--input-stdin'], env, Readable.from([JSON.stringify(request)]));
  };
  const ok = fixture({ lost: true });
  const result = await run(ok);
  assert.deepEqual(result, { schemaVersion: 1, state: 'ready', kind: 'spreadsheets', id: 'synthetic_sheet_1234', url: sheetUrl,
    permission: 'commenter', verification: 'drive_share_roster', outcome: 'verified', notificationRequested: false });
  assert.deepEqual(ok.submits, [{ email, role: labels.commenter, checked: false }]);
  assert.equal((await run(ok, base, verify)).visiblePermission, 'commenter');
  assert.equal((await run(ok)).outcome, 'unchanged');
  assert.equal(ok.submits.length, 1);

  const image = fixture({ imageOnly: true, locale: ruLabels });
  const imageResult = await run(image);
  assert.deepEqual([imageResult.code, imageResult.outcome, imageResult.stage, imageResult.reference],
    ['EDITORS_UI_UNSUPPORTED', 'not_dispatched', 'drive_share_visual_review', sheetUrl]);
  assert.deepEqual(image.clicks, [{ phase: 'editor', x: 1 }]);
  assert.ok(!JSON.stringify(imageResult).includes(email));

  // The next observation would again describe the original file and
  // session. The conflicting opening receipt already invalidated this edit.
  const switched = fixture({ changedOnOpen: true });
  assert.equal((await run(switched)).code, 'EDITORS_SESSION_CHANGED');
  assert.deepEqual(switched.clicks, [{ phase: 'editor', x: 1 }]);

  const local = fixture({ locale: ruLabels, delayedDraft: true });
  assert.equal((await run(local, { ...input, send_notification_email: true })).outcome, 'verified');
  assert.deepEqual(local.submits, [{ email, role: ruLabels.commenter, checked: true }]);

  const fileId = 'synthetic_drive_share_1234';
  const fileUrl = 'https://drive.google.com/file/d/' + fileId + '/view';
  const fileInput = { ...input, url: fileUrl };
  const original = fixture({ fileUrl, locale: ruLabels, lost: true });
  assert.deepEqual(await run(original, fileInput), {
    ...result, kind: 'drive-file', id: fileId, url: fileUrl,
  });
  assert.deepEqual(original.submits, [{ email, role: ruLabels.commenter, checked: false }]);
  assert.equal((await run(original, { ...base, url: fileUrl }, verify)).visiblePermission, 'commenter');
  assert.equal((await run(original, fileInput)).outcome, 'unchanged');
  assert.equal(original.submits.length, 1);
  const wrongDraftFile = fixture({ fileUrl, foreign: true });
  assert.equal((await run(wrongDraftFile, fileInput)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(wrongDraftFile.submits.length, 0);
  const wrongSavedFile = fixture({ fileUrl, wrongFileOnReadback: true });
  const uncertainSavedFile = await run(wrongSavedFile, fileInput);
  assert.deepEqual([uncertainSavedFile.code, uncertainSavedFile.outcome, uncertainSavedFile.reference],
    ['EDITORS_ACTION_UNKNOWN', 'unknown', fileUrl]);
  assert.equal(wrongSavedFile.submits.length, 1);

  for (const [options, code] of [
    [{ duplicate: true }, 'EDITORS_TARGET_AMBIGUOUS'], [{ swap: true }, 'EDITORS_TARGET_UNVERIFIED'],
    [{ foreign: true }, 'EDITORS_TARGET_UNVERIFIED'], [{ pending: true }, 'EDITORS_UI_UNSUPPORTED'],
    [{ unknownRole: true }, 'EDITORS_UI_UNSUPPORTED'], [{ extraChip: true }, 'EDITORS_TARGET_UNVERIFIED'],
  ]) {
    const stopped = fixture(options);
    const failure = await run(stopped);
    assert.deepEqual([failure.code, failure.outcome], [code, 'not_dispatched']);
    assert.equal(stopped.submits.length, 0);
  }
  const pending = fixture({ pending: true });
  assert.equal((await run(pending, base, verify)).outcome, 'not_dispatched');
  assert.equal(pending.clicks.length, 0, 'verify cannot click a draft Share button');
  for (const options of [{ wrongAfter: true }, { wrongAudience: true }, { refusal: true }]) {
    const uncertain = fixture(options);
    const failure = await run(uncertain);
    assert.deepEqual([failure.code, failure.outcome, failure.reference], ['EDITORS_ACTION_UNKNOWN', 'unknown', sheetUrl]);
    assert.equal(uncertain.submits.length, 1);
    assert.ok(uncertain.clicks.every(click => click.phase !== 'warning'), 'a confirmation screen never gets another click');
  }
  for (const bad of [{ url: folderUrl }, { permission: 'owner' }, { user_email: 'group@example.test' },
    { user_email: null, anyone_at_company: true }, { show_in_search: false }, { user_email: email + ' ' + email }]) {
    const stopped = fixture();
    assert.equal((await run(stopped, { ...input, ...bad })).outcome, 'not_dispatched');
    assert.equal(stopped.clicks.length, 0);
  }
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(input)]), /EDITORS_COMMAND_INVALID/u);
});

test('editor metadata uses the exact Drive viewer and returns the original whole-file link', async () => {
  const command = 'read-drive-metadata';
  const spec = parser(command, { url: sheetUrl.replace('#gid=0', '?resourcekey=synthetic_key#gid=17'), title: 'Book' });
  const viewer = 'https://drive.google.com/file/d/synthetic_sheet_1234/view';
  const perform = async (op, args) => {
    if (op === 'navigate') assert.equal(args.url, viewer + '?resourcekey=synthetic_key');
    const panel = args.embeddedTextPath;
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'native',
      title: 'Book - Google Drive', documentReference: viewer, nextControlsOffset: null, scanLimited: false,
      nextOffset: null, controls: [], text: panel ? 'File details\nType\nGoogle Sheets' : '',
      ...(panel ? { embeddedTextPath: panel } : {}) };
  };
  assert.deepEqual(await executeWorkflow(command, spec, perform), { kind: 'spreadsheets', id: 'synthetic_sheet_1234', name: 'Book',
    url: 'https://docs.google.com/spreadsheets/d/synthetic_sheet_1234/edit', properties: { typeDisplay: 'Google Sheets' } });
});

test('a bare editor ID uses the resolved file identity without its active selector', async () => {
  const command = 'read-drive-metadata';
  const id = 'synthetic_sheet_1234';
  const spec = parser(command, { url: id });
  const opener = `https://drive.google.com/open?id=${id}`;
  const viewer = `https://drive.google.com/file/d/${id}/view`;
  const traversed = [];
  let destination;
  const perform = async (op, args) => {
    if (op === 'navigate') {
      traversed.push(args.url);
      destination = args.url === opener ? sheetUrl.replace('#gid=0', '#gid=17') : viewer;
    }
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'native',
      title: 'Book - Google Drive', documentReference: destination, nextControlsOffset: null, scanLimited: false,
      nextOffset: null, controls: [], text: args.embeddedTextPath ? 'File details\nType\nGoogle Sheets' : '',
      ...(args.embeddedTextPath ? { embeddedTextPath: args.embeddedTextPath } : {}) };
  };
  assert.deepEqual(await executeWorkflow(command, spec, perform), { kind: 'spreadsheets', id, name: 'Book',
    url: `https://docs.google.com/spreadsheets/d/${id}/edit`, properties: { typeDisplay: 'Google Sheets' } });
  assert.deepEqual(traversed, [opener, viewer]);
});

test('folder metadata comes from its own pane even when a child folder has the same name', async () => {
  const command = 'read-drive-metadata';
  const spec = parser(command, { url: folderUrl, title: 'Folder' });
  const byId = parser(command, { url: 'synthetic_folder_1234', title: 'Folder' });
  let open = false, selected = false, staleAfterOpen = false, toggles = 0;
  let destination = folderUrl;
  const perform = async (op, args) => {
    const frame = { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'native',
      title: 'Folder - Google Drive', documentReference: destination, nextControlsOffset: null, nextOffset: null, scanLimited: false };
    if (op === 'navigate') {
      assert.ok([byId.url, folderUrl].includes(args.url));
      return { ...frame, title: 'Google Drive', text: '', controls: [] };
    }
    if (op === 'click') {
      assert.equal(args.expectedButtonLabel, 'View details (Alt+V, then D)');
      assert.equal(args.x, 40);
      if (staleAfterOpen) {
        open = true;
        toggles++;
        return { state: 'error', sessionId: 'private', reason: 'stale_frame' };
      }
      open = ++toggles === 2;
    }
    if (args.embeddedTextPath) {
      assert.equal(args.embeddedTextPath, '/odp/embed');
      assert.equal(args.includeControls, false);
      assert.equal(open, true);
      return { ...frame, embeddedTextPath: '/odp/embed', controls: [], text: 'Folder details\nType\nGoogle Drive folder\nLocation\nParent' };
    }
    if (args.controlView === 'rows') {
      assert.equal(args.query, 'Details');
      return { ...frame, text: 'Folder\nDetails\nActivity', controls: [
        { role: 'row', label: 'Folder', rowIndex: 1, selected, x: 60, y: 30 },
      ] };
    }
    const label = open ? 'Hide details' : 'View details (Alt+V, then D)';
    return { ...frame, text: '', controls: args.controlQuery === 'details' ? [
      { role: 'button', label, x: 40, y: 10 },
    ] : [] };
  };
  const result = await executeWorkflow(command, spec, perform);
  assert.deepEqual(result, { kind: 'drive-folder', url: folderUrl, id: 'synthetic_folder_1234', name: 'Folder',
    properties: { typeDisplay: 'Google Drive folder', location: 'Parent' } });
  selected = true;
  await assert.rejects(executeWorkflow(command, spec, perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(toggles, 2, 'retry only after a click that left the pane closed');
  selected = false;
  assert.deepEqual(await executeWorkflow(command, byId, perform), result);
  assert.equal(toggles, 2);
  destination = folderUrl.replace('synthetic_folder_1234', 'different_folder_1234');
  await assert.rejects(executeWorkflow(command, byId, perform), { code: 'EDITORS_TARGET_UNVERIFIED', stage: 'drive_metadata_target' });
  destination = folderUrl;
  open = false;
  staleAfterOpen = true;
  assert.deepEqual(await executeWorkflow(command, spec, perform), result);
  assert.equal(toggles, 3, 'a stale response cannot toggle an already open pane');
});

test('original Drive files use the exact viewer and a fresh Download control after a stale frame', async () => {
  const url = 'https://drive.google.com/file/d/synthetic_original_1234/view';
  const spec = parser('download-drive-original', { url: url.replace('/file/', '/file/u/3/'), title: 'source.bin' });
  assert.equal(spec.url, url);
  assert.throws(() => parser('download-drive-original', { url: folderUrl }), /EDITORS_TARGET_INVALID/u);
  const original = { state: 'ready', kind: 'trelio.browser-file/v1', sessionId: 'private' };
  let downloads = 0, frames = 0, switchViewer = false;
  const perform = async (op, args) => {
    if (op === 'download-attachment') {
      downloads++;
      assert.equal(args.frameId, 'frame-' + frames);
      assert.equal(args.x, frames);
      assert.equal(Object.hasOwn(args, 'preparedAttachment'), false);
      return downloads === 1 ? { state: 'error', reason: 'stale_frame', sessionId: 'private' } : original;
    }
    assert.equal(op, 'read-text', 'an already verified viewer needs no navigation');
    frames++;
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'private', frameId: 'frame-' + frames,
      title: 'source.bin – Google Drive', documentReference: switchViewer && downloads ? url.replace('1234', '4567') : url,
      controls: [{ role: 'button', label: 'Download', x: frames, y: 20 }], nextControlsOffset: null, scanLimited: false };
  };
  assert.equal(await executeWorkflow('download-drive-original', spec, perform), original);
  assert.equal(downloads, 2);
  downloads = 0;
  switchViewer = true;
  await assert.rejects(executeWorkflow('download-drive-original', spec, perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(downloads, 1, 'a stale viewer does not authorize downloading a different ID');
});

test('Drive connector upload keeps both originals and checks a new ID against the frozen SHA-256', async t => {
  const command = 'upload-drive-file';
  const contents = Buffer.from([1, 2, 3, 4]);
  const source = { sizeBytes: contents.length, sha256: createHash('sha256').update(contents).digest('hex') };
  const directory = await mkdtemp(join(tmpdir(), 'editor-original-readback-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'source.bin');
  const filePath = join(directory, 'download.bin');
  await Promise.all([writeFile(file, contents), writeFile(filePath, contents)]);
  const attachments = join(directory, 'attachments');
  await mkdir(attachments);
  const retainedPath = join(attachments, 'e2b9f4dc-b0ca-405e-a800-d5d53c6bd73f.bin');
  const copyUrl = 'https://drive.google.com/file/d/new_attachment_1234/view';
  const spec = parser('upload-drive-file', { url: folderUrl, file });
  const myDrive = 'https://drive.google.com/drive/my-drive';
  const rootSpec = parser('upload-drive-file', { url: 'root', file });
  assert.deepEqual(rootSpec, { kind: 'drive-folder', url: myDrive, file, collection: true });
  assert.deepEqual(parser('upload-drive-file', { url: myDrive, file }), rootSpec);
  assert.deepEqual(parser('upload-drive-file', { file_uri: file, parent_folder_id: 'root' }), rootSpec);
  assert.throws(() => parser('upload-drive-file', { url: 'root', file: 'relative.bin' }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser('upload-drive-file', { url: myDrive + '?other=page', file }), /EDITORS_TARGET_INVALID/u);
  for (const url of [folderUrl, 'root']) {
    assert.throws(() => parser('upload-drive-file', { url, file, newTitle: '' }), /EDITORS_SPEC_INVALID/u);
  }
  let page = 'folder', dialog = false, chosen = false, selected = false, saved = false, menuOpen = false;
  const settings = 'https://drive.google.com/drive/settings';
  let settingsVisits = 0, conversionEnabled = true, correctSettings = true, settingsSession = 'private';
  let destination = folderUrl, leavesRootAfterNew = false, wrongParent = false;
  let uploads = 0, keeps = 0, saves = 0, wrongBytes = false, discardKeep = false;
  const requestedName = 'verified name.bin';
  let uploadedName = 'source (1).bin', chosenFile = file, ordinaryReference = copyUrl;
  let title = uploadedName, renameOpen = false, renameInput, renameSaves = 0, loseViewerAfterRename = false;
  const priorId = 'existed_before_upload';
  const newId = 'new_attachment_1234';
  const competingId = 'competing_upload_01';
  const shortcutId = 'shortcut_to_uploaded_file';
  let ordered = false, ambiguousUpload = false, viewportTop = 0, orderedSelection, rowScrolls = 0;
  const copiedId = id => id === shortcutId ? newId : id;
  const orderedFiles = () => [[priorId, basename(chosenFile)], ['other_before_upload_1', 'unrelated'],
    saved ? [shortcutId, uploadedName] : ['other_before_upload_2', 'unrelated again'],
    ...(saved ? [[newId, uploadedName]] : []),
    ...(saved && ambiguousUpload ? [[competingId, uploadedName]] : [])];
  let completing = 0;
  const reset = () => {
    page = 'folder';
    dialog = chosen = selected = saved = menuOpen = renameOpen = false;
    uploads = keeps = saves = completing = renameSaves = 0;
    viewportTop = rowScrolls = settingsVisits = 0;
    orderedSelection = undefined;
    title = uploadedName;
    renameInput = undefined;
  };
  const frame = args => {
    let controls;
    if (page === 'settings') return {
      kind: 'trelio.browser-text/v1', state: 'ready', sessionId: settingsSession, pageUrl: correctSettings ? settings : myDrive, frameId: 'settings',
      pageVerified: args.expectedPageUrl === settings && correctSettings, nextControlsOffset: null, scanLimited: false,
      controls: [{ role: 'checkbox', label: 'Convert uploads to Google Docs editor format', checked: conversionEnabled }],
    };
    const files = ordered && page === 'folder' ? orderedFiles() : null;
    const viewport = files && { rowCount: files.length, top: viewportTop,
      remaining: Math.max(0, (files.length - 3) * 48 - viewportTop), height: 144 };
    if (page === 'file') controls = renameOpen
      ? [{ label: 'Cancel', role: 'button', x: 10, y: 1 }, { label: 'OK', role: 'button', x: 11, y: 1 }]
      : [{ label: 'Download', role: 'button', x: 7, y: 1 }, { label: 'Rename file ' + title, role: 'button', x: 12, y: 1 }];
    else if (dialog) controls = [
      { label: 'Keep both files', role: 'radio', x: 4, y: 1, checked: chosen && !discardKeep },
      { label: 'Upload', role: 'button', x: 5, y: 1 },
    ];
    else if (files && args.controlMatch) {
      const { requiredSelection } = args.controlMatch;
      const actualId = files[orderedSelection - 1][0];
      assert.deepEqual(requiredSelection, { role: 'row', attribute: 'data-id', value: copiedId(actualId) });
      controls = requiredSelection.value === actualId ? [{ label: 'Copy link', role: 'button', x: 9, y: 1 }] : [];
    } else if (files && args.controlView === 'rows') {
      const start = Math.floor(viewportTop / 48);
      controls = files.slice(start, start + 3).map(([, label], index) => {
        const rowIndex = start + index + 1;
        return { label, rowIndex, role: 'row', selected: orderedSelection === rowIndex, x: 300 + rowIndex, y: 112 };
      });
      if (args.controlQuery) controls = controls.filter(row => row.label.includes(args.controlQuery));
    } else if (args.controlView === 'rows') controls = [
      { label: basename(chosenFile), role: 'row', rowIndex: 1, selected: false, x: 8, y: 1 },
      ...(saved ? [{ label: uploadedName, role: 'row', rowIndex: 2, selected, x: 6, y: 1 }] : []),
    ];
    else controls = [...(destination === folderUrl ? [{ label: 'List', role: 'radio', checked: true, x: 1, y: 1 }] : []),
      { label: 'New', role: 'button', x: 2, y: 1 }, { label: 'File upload', role: 'menuitem', x: 3, y: 1 },
      ...(selected || orderedSelection ? [{ label: 'Copy link', role: 'button', x: 9, y: 1 }] : [])];
    const identity = page === 'file' ? { documentReference: loseViewerAfterRename && renameSaves ? copyUrl.replace('1234', '9999') : copyUrl }
      : destination === myDrive ? { pageVerified: args.expectedPageUrl === myDrive && !(leavesRootAfterNew && menuOpen) }
        : { documentReference: wrongParent ? destination.replace('synthetic_folder_1234', 'different_parent_1234') : destination };
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private', frameId: 'frame',
      title: (page === 'file' ? title : 'Folder') + ' – Google Drive', ...identity,
      nextControlsOffset: menuOpen && !args.controlQuery ? 40 : null, scanLimited: false,
      text: renameOpen ? 'Rename\nCancel\nOK' : dialog ? `A file named "${basename(chosenFile)}" already exists.` : '', controls,
      ...(viewport && args.controlView === 'rows' && { rowViewport: viewport }) };
  };
  let readBacks = 0, navigations = 0, retainedReads = 0;
  let temporaryFailure, storedContents = contents;
  async function perform(op, args) {
    if (op === 'navigate') {
      navigations++;
      assert.ok([copyUrl, destination, settings].includes(args.url));
      page = args.url === settings ? 'settings' : args.url === copyUrl ? 'file' : 'folder';
      if (page === 'settings') settingsVisits++;
    }
    if (page === 'settings') assert.ok(['navigate', 'read-text'].includes(op), 'the account preference is read-only');
    if (op === 'upload-files-with-receipt') {
      uploads++;
      assert.deepEqual(args.files, [chosenFile]);
      assert.equal(args.x, 3);
      menuOpen = false;
      dialog = true;
      return { kind: 'trelio.browser-upload-receipt/v1', state: 'ready', sessionId: 'private', files: [source] };
    }
    if (op === 'click') {
      if (args.x === 2) menuOpen = true;
      if (args.x === 4) { chosen = true; keeps++; }
      if (args.x === 5) { assert.ok(chosen); completing = 2; saves++; }
      if (args.x === 6) selected = true;
      if (args.y === 112) {
        const visible = frame({ controlView: 'rows' }).controls.find(row => row.x === args.x);
        assert.ok(visible, 'the row must be visible when selected');
        orderedSelection = visible.rowIndex;
      }
      if (args.x === 12) {
        assert.equal(page, 'file');
        assert.equal(args.expectedButtonLabel, 'Rename file ' + uploadedName);
        assert.equal(wrongBytes, false, 'a mismatched upload must remain untouched');
        renameOpen = true;
      }
      if (args.x === 11) {
        assert.equal(args.expectedButtonLabel, 'OK');
        assert.equal(renameOpen, true);
        renameSaves++;
        title = renameInput;
        renameOpen = false;
        return { state: 'error', reason: 'operation_failed' };
      }
    }
    if (op === 'key' || op === 'type-text') {
      assert.equal(renameOpen, true);
      if (op === 'type-text') renameInput = args.text;
      else assert.ok(['Control+A', 'Meta+A'].includes(args.key));
    }
    if (op === 'scroll') {
      const lower = Math.max(0, (orderedFiles().length - 3) * 48);
      viewportTop = Math.max(0, Math.min(lower, viewportTop + args.deltaY));
      rowScrolls++;
    }
    if (op === 'capture-copy-link') {
      const url = ordered ? copyUrl.replace(newId, copiedId(orderedFiles()[orderedSelection - 1][0])) : ordinaryReference;
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'private', url };
    }
    if (op === 'download-attachment') {
      readBacks++;
      assert.equal(page, 'file');
      if (args.preparedAttachment) {
        assert.equal(temporaryFailure, 'attachment_unsupported');
        assert.equal(Object.hasOwn(args, 'temporaryMimeType'), false);
        retainedReads++;
        await writeFile(retainedPath, storedContents);
        return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'private', filePath: retainedPath,
          mimeType: 'application/octet-stream', expiresAt: Date.now() + 60_000, sizeBytes: storedContents.length,
          sha256: createHash('sha256').update(storedContents).digest('hex') };
      }
      assert.equal(args.temporaryMimeType, null);
      if (temporaryFailure) return { state: 'error', sessionId: 'private', reason: temporaryFailure };
      return { kind: 'trelio.browser-file/v1', state: 'ready', sessionId: 'private', filePath,
        mimeType: 'application/octet-stream', expiresAt: Date.now() + 60_000, ...source, ...(wrongBytes ? { sha256: 'b'.repeat(64) } : {}) };
    }
    if (op === 'read-text' && completing && --completing === 0) { dialog = false; saved = true; }
    return frame(args);
  }
  const run = (target = spec) => executeWorkflow(command, target, perform);
  const packaged = await materializeEditors(join(directory, 'package'));
  const hostFile = pathToFileURL(join(directory, 'protected-host.mjs')).href;
  const features = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER',
    'DOCUMENT_REFERENCE', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS', 'COPIED_REFERENCE',
    'FILE_UPLOAD_RECEIPT', 'ATTACHMENT_FILE', 'TEMPORARY_DOWNLOAD', 'PREPARED_ATTACHMENT', 'LABELLED_BUTTON'];
  await writeFile(new URL(hostFile), features.map(feature =>
    visualHostMarker(feature, feature === 'TEMPORARY_DOWNLOAD' ? 2 : undefined)).join('\n') + `
    let driver;
    export function useFixture(value) { driver = value; }
    export let VISUAL_SELECTED_CONTROL_MATCH_API;
    export function useOrderedRows() { VISUAL_SELECTED_CONTROL_MATCH_API = 'trelio.visual-selected-control-match/v1'; }
    export const runVisualSession = ({ operation, args }) => driver(operation, args);
    export async function readSkillInput(stream) { let text = ''; for await (const chunk of stream) text += chunk; return JSON.parse(text); }
  `);
  (await import(hostFile)).useFixture(perform);
  const upload = (input, entry = command) => packaged.runEditors([entry, '--input-stdin'], { TRELIO_SKILL_ID: 'google-editors-web',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostFile, TRELIO_BROWSER_SESSION_MODULE_URL: hostFile }, Readable.from([JSON.stringify(input)]));
  const connector = { file_uri: file, parent_folder_id: 'synthetic_folder_1234', file_name: null, mime_type: null };
  assert.deepEqual(parser(command, connector), spec);
  assert.deepEqual(parser(command, { file_uri: file }), rootSpec);
  assert.deepEqual(parser(command, { file_uri: file, parent_folder_id: null }), rootSpec);
  for (const extra of [{ url: folderUrl }, { file_uri: pathToFileURL(file).href }, { file_name: '' },
    { parent_folder_id: 'my-drive' }, { parent_folder_id: folderUrl }, { parent_folder_id: 'relative/path' }]) {
    assert.equal((await upload({ ...connector, ...extra })).code, 'EDITORS_SPEC_INVALID');
  }
  assert.equal((await upload({ ...connector, mime_type: 'application/octet-stream' })).code, 'EDITORS_UI_UNSUPPORTED');
  assert.throws(() => parseCommand([command, '--spec', JSON.stringify(connector)]), /EDITORS_COMMAND_INVALID/u);
  assert.equal(navigations, 0, 'unsupported input must never reach the browser');
  wrongParent = true;
  assert.equal((await upload(connector)).code, 'EDITORS_TARGET_UNVERIFIED');
  assert.equal(uploads, 0, 'a substituted parent must never reach the chooser');
  wrongParent = false;
  assert.deepEqual(await upload(connector), { schemaVersion: 1, state: 'ready',
    kind: 'drive-file', id: 'new_attachment_1234', rowIndex: 2, name: 'source (1).bin', url: copyUrl,
    parentUrl: folderUrl, outcome: 'verified', ...source });
  assert.deepEqual([settingsVisits, uploads, keeps, saves, readBacks], [0, 1, 1, 1, 1], 'a binary upload skips the Office preference');
  reset();
  discardKeep = true;
  await assert.rejects(run(), error => error.outcome === 'unknown');
  assert.deepEqual([uploads, keeps, saves], [1, 1, 0], 'the default replace action must never run');
  reset();
  discardKeep = false;
  wrongBytes = true;
  await assert.rejects(run(), error => error.outcome === 'unknown' && error.reference?.url === copyUrl);
  assert.deepEqual([uploads, keeps, saves], [1, 1, 1], 'a failed hash check must not repeat upload');
  reset();
  wrongBytes = false;
  destination = myDrive;
  assert.deepEqual(await upload({ file_uri: file, parent_folder_id: 'root' }), { schemaVersion: 1, state: 'ready',
    kind: 'drive-file', id: 'new_attachment_1234', rowIndex: 2, name: 'source (1).bin', url: copyUrl,
    parentUrl: myDrive, outcome: 'verified', ...source });
  assert.deepEqual([uploads, keeps, saves, readBacks], [1, 1, 1, 3]);
  // A preparation redirect can be unsupported for temporary downloads even
  // when the same viewer can deliver its original to the retained receiver.
  temporaryFailure = 'attachment_unsupported';
  for (const [bytes, matches] of [[contents, true], [Buffer.from([4, 3, 2, 1]), false]]) {
    reset();
    storedContents = bytes;
    const before = readBacks;
    const result = await upload({ file_uri: file, file_name: requestedName });
    assert.equal(result.outcome, matches ? 'verified' : 'unknown');
    assert.equal(matches ? result.url : result.reference.url, copyUrl);
    if (matches) assert.deepEqual([result.sizeBytes, result.sha256], [source.sizeBytes, source.sha256]);
    assert.deepEqual([uploads, keeps, saves, readBacks - before, renameSaves], [1, 1, 1, 2, matches ? 1 : 0]);
    await assert.rejects(readFile(retainedPath), { code: 'ENOENT' }, 'the internal receipt is consumed after checking its bytes');
  }
  reset();
  temporaryFailure = 'document_blocked';
  const refused = await upload({ file_uri: file });
  assert.deepEqual([refused.outcome, refused.browser.reason, refused.reference.url], ['unknown', 'document_blocked', copyUrl]);
  assert.deepEqual([uploads, retainedReads], [1, 2], 'an access refusal must never select another receiver');
  temporaryFailure = undefined;
  reset();
  leavesRootAfterNew = true;
  await assert.rejects(run(rootSpec), { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
  assert.equal(uploads, 0, 'leaving the attested root must stop before the file chooser');
  reset();
  leavesRootAfterNew = false;
  const named = parser('upload-drive-file', { url: 'root', file, newTitle: requestedName });
  const identity = { kind: 'drive-file', id: 'new_attachment_1234', url: copyUrl, parentUrl: myDrive, ...source };
  const namedInput = { file_uri: file, file_name: requestedName };
  assert.deepEqual(parser(command, namedInput), named);
  assert.deepEqual(await upload(namedInput), { schemaVersion: 1, state: 'ready',
    ...identity, name: requestedName, outcome: 'verified' });
  assert.deepEqual([uploads, keeps, saves, renameSaves], [1, 1, 1, 1]);
  assert.deepEqual(await readFile(file), contents);
  reset();
  wrongBytes = true;
  await assert.rejects(run(named), { stage: 'drive_upload_readback', outcome: 'unknown' });
  assert.deepEqual([uploads, renameSaves], [1, 0]);
  reset();
  wrongBytes = false;
  loseViewerAfterRename = true;
  await assert.rejects(run(named), error => {
    assert.equal(error.stage, 'drive_upload_rename');
    assert.equal(error.outcome, 'unknown');
    assert.deepEqual(error.reference, { ...identity, uploadedName });
    return true;
  });
  assert.deepEqual([uploads, keeps, saves, renameSaves], [1, 1, 1, 1]);
  // The Office spelling shares the same ordinary upload even if Drive
  // supplies an editor URL for the new original. No Save-as route runs.
  loseViewerAfterRename = false;
  const importMode = 'keep_source_file_type', importCommand = 'import-office-file';
  for (const [extension, editorKind] of [['DOC', 'document'], ['ods', 'spreadsheets'], ['odp', 'presentation']]) {
    chosenFile = resolve('source.' + extension);
    uploadedName = 'source (1).' + extension;
    ordinaryReference = `https://docs.google.com/${editorKind}/d/new_attachment_1234/edit`;
    reset();
    const priorReads = readBacks;
    assert.deepEqual(await upload({ source_file: chosenFile, upload_mode: importMode }, importCommand),
      { schemaVersion: 1, state: 'ready', ...identity, name: 'source', outcome: 'verified' });
    assert.deepEqual([settingsVisits, uploads, keeps, saves, renameSaves, readBacks - priorReads], [0, 1, 1, 1, 1, 1]);
  }
  reset();
  wrongBytes = true;
  const mismatch = await upload({ source_file: chosenFile, upload_mode: importMode }, importCommand);
  assert.equal(mismatch.outcome, 'unknown');
  assert.equal(mismatch.reference.url, copyUrl);
  assert.deepEqual([uploads, renameSaves], [1, 0]);

  wrongBytes = false;
  for (const [extension, editorKind] of [['DOCX', 'document'], ['xlsx', 'spreadsheets'], ['pptx', 'presentation']]) {
    chosenFile = join(directory, 'source.' + extension);
    await writeFile(chosenFile, contents);
    uploadedName = 'source (1).' + extension;
    ordinaryReference = `https://docs.google.com/${editorKind}/d/new_attachment_1234/edit`;
    // Google receives the source filename at the chooser. A requested Drive
    // name without an Office extension takes effect only after byte verification.
    for (const [entry, input, name, parentUrl] of [
      [command, { ...connector, file_uri: chosenFile, file_name: requestedName }, requestedName, folderUrl],
      [importCommand, { source_file: chosenFile, upload_mode: importMode }, 'source', myDrive],
    ]) {
      destination = parentUrl;
      reset();
      conversionEnabled = true;
      wrongBytes = true;
      const blocked = await upload(input, entry);
      assert.equal(blocked.convertUploads, true);
      assert.deepEqual([blocked.code, blocked.stage, blocked.outcome, settingsVisits, uploads],
        ['EDITORS_UI_UNSUPPORTED', 'office_import_mode', 'not_dispatched', 1, 0], entry);
      assert.deepEqual([menuOpen, renameSaves], [false, 0]);
      reset();
      conversionEnabled = false;
      wrongBytes = false;
      const before = readBacks;
      assert.deepEqual(await upload(input, entry), { schemaVersion: 1, state: 'ready', ...identity, parentUrl, name, outcome: 'verified' });
      assert.deepEqual([settingsVisits, uploads, keeps, saves, renameSaves, readBacks - before], [1, 1, 1, 1, 1, 1]);
    }
  }
  for (const [correctPage, checked, code] of [[true, undefined, 'EDITORS_UI_UNSUPPORTED'], [false, false, 'EDITORS_TARGET_UNVERIFIED']]) {
    reset();
    correctSettings = correctPage;
    conversionEnabled = checked;
    const result = await upload({ source_file: chosenFile, upload_mode: importMode }, importCommand);
    assert.deepEqual([result.code, result.stage, result.outcome, uploads], [code, 'office_import_mode', 'not_dispatched', 0]);
  }
  reset();
  correctSettings = true;
  conversionEnabled = false;
  settingsSession = 'another-session';
  for (const [entry, input] of [[importCommand, { source_file: chosenFile, upload_mode: importMode }], [command, { file_uri: chosenFile }]]) {
    const switched = await upload(input, entry);
    assert.deepEqual([switched.code, switched.outcome, uploads], ['EDITORS_SESSION_CHANGED', 'not_dispatched', 0]);
  }

  (await import(hostFile)).useOrderedRows();
  ordered = true;
  chosenFile = file;
  uploadedName = basename(file);
  reset();
  const sameName = await upload({ file_uri: file });
  assert.deepEqual(sameName, { schemaVersion: 1, state: 'ready', ...identity,
    rowIndex: 4, name: uploadedName, outcome: 'verified' });
  assert.ok(rowScrolls > 0, 'the new row is below the original viewport');
  assert.deepEqual([uploads, keeps, saves], [1, 1, 1]);
  reset();
  ambiguousUpload = true;
  const beforeAmbiguousRead = readBacks;
  const ambiguous = await upload({ file_uri: file });
  assert.equal(ambiguous.outcome, 'unknown');
  assert.equal(readBacks, beforeAmbiguousRead, 'two new native IDs must never select an arbitrary download');
  assert.deepEqual([uploads, keeps, saves], [1, 1, 1]);
});

test('Office mode locates the verified checkbox beyond a paged viewport without changing settings', async () => {
  const command = 'read-office-import-mode';
  const { spec } = parseCommand([command]);
  const pageUrl = 'https://drive.google.com/drive/u/0/settings';
  assert.throws(() => parseCommand([command, '--url', docUrl]), /EDITORS_COMMAND_INVALID/u);
  assert.equal((await runEditors([command], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' })).code, 'EDITORS_GUEST_READ_ONLY');
  const label = 'Преобразовывать загруженные файлы в формат для редактора Google Документов';
  function fixture({ reveal = 1, checked = false, duplicate, redirect, switched, missingState, bottom } = {}) {
    let wheels = 0, serial = 0;
    const ready = { state: 'ready', sessionId: 'settings-reader' };
    const perform = async (op, args) => {
      if (op === 'navigate') { assert.equal(args.url, spec.url); return { ...ready, pageUrl }; }
      if (op === 'scroll') {
        assert.equal(args.frameId, String(serial), 'even a filtered observation retires the first frame');
        assert.ok((bottom ? args.deltaY < 0 : args.deltaY > 0) && Math.abs(args.deltaY) < 913);
        assert.deepEqual([args.x, args.y], [720, 502]);
        wheels++;
        return ready;
      }
      assert.equal(op, 'read-text', 'settings must never receive a click');
      assert.equal(args.expectedPageUrl, pageUrl);
      const item = { role: 'checkbox', label, ...(missingState ? {} : { checked }) };
      return { ...ready, pageVerified: !redirect || !wheels, sessionId: switched && wheels ? 'changed' : ready.sessionId,
        frameId: String(++serial), width: 1440, height: 913, scroll: { up: !!bottom, down: false }, text: label, scanLimited: false,
        nextControlsOffset: !wheels && !args.controlQuery && reveal ? 40 : null,
        controls: wheels >= reveal ? duplicate ? [item, item] : [item] : [] };
    };
    return { run: () => executeWorkflow(command, spec, perform), wheels: () => wheels };
  }
  for (const reveal of [0, 1, 2]) {
    const f = fixture({ reveal, checked: reveal === 2, bottom: reveal === 2 });
    assert.deepEqual(await f.run(), { convertUploads: reveal === 2 });
    assert.equal(f.wheels(), reveal);
  }
  for (const [options, code, wheels] of [[{ reveal: Infinity }, 'EDITORS_UI_UNSUPPORTED', 3],
    [{ duplicate: true }, 'EDITORS_UI_UNSUPPORTED', 1], [{ missingState: true }, 'EDITORS_UI_UNSUPPORTED', 1],
    [{ redirect: true }, 'EDITORS_TARGET_UNVERIFIED', 1], [{ switched: true }, 'EDITORS_SESSION_CHANGED', 1]]) {
    const f = fixture(options);
    await assert.rejects(f.run(), { code, outcome: 'not_dispatched' });
    assert.equal(f.wheels(), wheels);
  }
});

test('Office imports accept a protected source path and an exact Drive folder', () => {
  const operation = 'import-office-file';
  for (const format of ['DOCX', 'xlsx', 'pptx']) {
    const file = resolve('source.' + format);
    assert.equal(parser(operation, { url: folderUrl, file }).format, format.toLowerCase());
  }
  assert.throws(() => parser(operation, { url: folderUrl, file: resolve('source.pdf') }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(operation, { url: docUrl, file: resolve('source.docx') }), /EDITORS_TARGET_INVALID/u);
  assert.throws(() => parseCommand([operation, '--spec', '{}']), /EDITORS_COMMAND_INVALID/u);
  assert.equal(parseCommand([operation, '--input-stdin']).inputStdin, true);
  const saved = { url: folderUrl, originalUrl: docUrl, originalName: 'source.docx' };
  assert.equal(parser('convert-office-file', saved).original.url, docUrl);
  const root = 'https://drive.google.com/drive/my-drive';
  for (const url of ['root', root]) {
    const imported = parser(operation, { url, file: resolve('source.xlsx') });
    assert.deepEqual([imported.url, imported.collection, imported.format], [root, true, 'xlsx']);
    const converted = parser('convert-office-file', { ...saved, url });
    assert.deepEqual([converted.url, converted.collection, converted.original.url], [root, true, docUrl]);
    assert.throws(() => parser('convert-office-file', { ...saved, url, originalUrl: sheetUrl }), /EDITORS_TARGET_INVALID/u);
    assert.throws(() => parser(operation, { url, file: resolve('source.pdf') }), /EDITORS_SPEC_INVALID/u);
    assert.throws(() => parser(operation, { url, file: resolve('source.xlsx'), newTitle: '' }), /EDITORS_SPEC_INVALID/u);
  }
  assert.throws(() => parser('convert-office-file', { ...saved, originalUrl: sheetUrl }), /EDITORS_TARGET_INVALID/u);
});

test('PPTX import waits for the Slides File menu and reconciles a single Save-as from the same folder', async () => {
  const command = 'import-office-file';
  const settings = 'https://drive.google.com/drive/settings', root = 'https://drive.google.com/drive/my-drive';
  const sessionId = 'synthetic-import', ready = { state: 'ready', sessionId };
  const sourceId = 'synthetic_slide_source', outputId = 'synthetic_deck_1234';
  const deck = id => 'https://docs.google.com/presentation/d/' + id + '/edit';
  const viewer = id => 'https://drive.google.com/file/d/' + id + '/view';
  const control = (label, role, x, fields) => ({ label, role, x, y: 1, ...fields });
  function fixture({ ambiguous, blocked, wrongMime, parent = folderUrl, existing = false, shortcut = false } = {}) {
    const operation = existing ? 'convert-office-file' : command;
    const spec = parser(operation, existing
      ? { url: parent, originalUrl: deck(sourceId), originalName: 'Example.pptx' }
      : { url: parent, file: resolve('Example.pptx') });
    let page, frameId, selected, menuReads = 0, serial = 0;
    const calls = { uploads: 0, fileMenus: 0, saves: 0, metadata: 0 };
    // A native deck with this title already exists. The original, prior
    // copy and possible successor all have valid presentation URLs.
    const files = [['Example', 'synthetic_old_deck']];
    if (existing) files.push(['Example.pptx', sourceId]);
    const perform = async (operation, args) => {
      if (operation === 'navigate') {
        assert.ok([...(existing ? [] : [settings]), parent, deck(sourceId), viewer(outputId)].includes(args.url));
        page = args.url;
        selected = undefined;
        return ready;
      }
      if (operation === 'read-text') {
        const frame = { ...ready, kind: 'trelio.browser-text/v1', documentReference: page, frameId: frameId = String(++serial),
          nextControlsOffset: null, scanLimited: false, nextOffset: null, controls: [], text: '' };
        if (page === settings) return { ...frame, pageUrl: settings, pageVerified: args.expectedPageUrl === settings,
          controls: [control('Convert uploads to Google Docs editor format', 'checkbox', 7, { checked: false })] };
        if (page === parent) {
          if (parent === root) frame.pageVerified = args.expectedPageUrl === root;
          if (args.controlMatch) {
            assert.equal(args.controlMatch.requiredSelection.value, files[selected][1]);
            return { ...frame, controls: shortcut ? [] : [control('Copy link', 'button', 4)] };
          }
          const controls = args.controlView === 'rows'
            ? files.map(([label], i) => control(label, 'row', i + 10, { rowIndex: i + 1, selected: selected === i }))
            : [control('List', 'radio', 1, { checked: true }), control('New', 'button', 2),
              control('File upload', 'menuitem', 3), ...(selected === undefined ? [] : [control('Copy link', 'button', 4)])];
          return { ...frame, controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
            rowViewport: { top: 0, remaining: 0, rowCount: files.length, busy: false } };
        }
        if (page === viewer(outputId)) {
          if (args.embeddedTextPath) calls.metadata++;
          return { ...frame, title: 'Example – Google Drive', embeddedTextPath: args.embeddedTextPath,
            text: 'File details\nType\n' + (wrongMime ? 'PowerPoint' : 'Google Slides') };
        }
        if (calls.saves) return { state: 'error', sessionId, reason: 'document_blocked',
          documentDiagnostic: { stage: blocked ? 'access_denied' : 'browser_error_page' } };
        // The top-level menu can be visible while the compatibility editor
        // is still mounting its conversion command.
        const controls = [control('Файл', 'menuitem', 5)];
        if (calls.fileMenus && ++menuReads > 2) controls.push(control('Сохранить как презентацию Google', 'menuitem', 6));
        return { ...frame, controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)) };
      }
      assert.equal(args.frameId, frameId);
      if (operation === 'upload-files-with-receipt') {
        assert.equal(page, parent);
        assert.deepEqual(args.files, [spec.file]);
        calls.uploads++;
        files.push(['Example.pptx', sourceId]);
        return { ...ready, kind: 'trelio.browser-upload-receipt/v1', files: [{ sizeBytes: 120, sha256: 'a'.repeat(64) }] };
      }
      if (operation === 'capture-copy-link') return { ...ready, kind: 'trelio.browser-copied-reference/v1', url: deck(files[selected][1]) };
      assert.equal(operation, 'click');
      if (page === parent) {
        if (args.x >= 10) selected = args.x - 10;
        else assert.equal(args.x, 2);
      } else if (args.x === 5) calls.fileMenus++;
      else {
        assert.equal(args.x, 6);
        calls.saves++;
        files.push(['Example', outputId]);
        if (ambiguous) files.push(['Example', 'synthetic_second_output']);
        return { state: 'error', sessionId, reason: 'response_lost' };
      }
      return ready;
    };
    return { calls, run: () => executeWorkflow(operation, spec, perform, { driveCollectionControls: true, selectedControlMatch: true }) };
  }
  const converted = fixture();
  assert.deepEqual(await converted.run(), {
    kind: 'presentation', id: outputId, url: deck(outputId), title: 'Example', parentUrl: folderUrl, outcome: 'verified',
    original: { kind: 'drive-file', id: sourceId, name: 'Example.pptx', url: viewer(sourceId) },
  });
  assert.deepEqual(converted.calls, { uploads: 1, fileMenus: 1, saves: 1, metadata: 1 });
  for (const existing of [false, true]) {
    const home = fixture({ parent: root, existing });
    assert.equal((await home.run()).parentUrl, root);
    assert.deepEqual(home.calls, { uploads: Number(!existing), fileMenus: 1, saves: 1, metadata: 1 });
  }
  const shortcut = fixture({ parent: root, existing: true, shortcut: true });
  await assert.rejects(shortcut.run(), { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
  assert.deepEqual(shortcut.calls, { uploads: 0, fileMenus: 0, saves: 0, metadata: 0 });
  for (const options of [{ blocked: true }, { ambiguous: true }, { wrongMime: true }]) {
    const failed = fixture(options);
    await assert.rejects(failed.run(), { code: 'EDITORS_ACTION_UNKNOWN', stage: 'office_conversion_readback', outcome: 'unknown' });
    assert.deepEqual(failed.calls, { uploads: 1, fileMenus: 1, saves: 1, metadata: Number(Boolean(options.wrongMime)) });
  }
});

test('connector import derives the title and selects the matching native mode or preserves the source', () => {
  const operation = 'import-office-file', mode = 'keep_source_file_type';
  const source = resolve('This.file.XLSX');
  const args = { source_file: source, upload_mode: mode };
  assert.deepEqual(parser(operation, { ...args, parent_folder_id: null, title: null }), {
    kind: 'drive-folder', url: 'https://drive.google.com/drive/my-drive', file: source,
    collection: true, newTitle: 'This.file', keepSourceFileType: true,
  });
  const parent = 'synthetic_parent_1234';
  assert.deepEqual(parser(operation, { ...args, title: 'Pinned name', parent_folder_id: parent }),
    { ...parser('upload-drive-file', { url: `https://drive.google.com/drive/folders/${parent}`, file: source, newTitle: 'Pinned name' }),
      keepSourceFileType: true });
  for (const upload_mode of [undefined, 'native_google_sheets']) {
    assert.deepEqual(parser(operation, { ...args, upload_mode }), {
      kind: 'drive-folder', url: 'https://drive.google.com/drive/my-drive', file: source,
      collection: true, newTitle: 'This.file', nativeImport: 'xlsx',
    });
  }
  for (const patch of [{ upload_mode: 'ignored' }, { upload_mode: 'native_google_docs' },
    { upload_mode: 'native_google_slides' }, { source_file: 'relative.ods' },
    { source_file: resolve('source.pdf') }, { parent_folder_id: docUrl },
    { url: folderUrl }, { title: '' }, { title: 3 }]) {
    assert.throws(() => parser(operation, { ...args, ...patch }), /EDITORS_SPEC_INVALID/u);
  }
});

test('native imports confirm the existing conversion preference, then verify the one new native file', async () => {
  const command = 'import-office-file', fileId = 'synthetic_imported_1234';
  const settings = 'https://drive.google.com/drive/settings';
  const root = 'https://drive.google.com/drive/my-drive';
  const viewer = `https://drive.google.com/file/d/${fileId}/view`;
  const tests = [
    { extension: 'docx', kind: 'document', type: 'Google Docs', id: 'documentId', link: 'document_url', mime: 'document' },
    { extension: 'xlsx', kind: 'spreadsheets', type: 'Google Sheets', id: 'spreadsheetId', link: 'spreadsheet_url', mime: 'spreadsheet' },
    { extension: 'pptx', kind: 'presentation', type: 'Google Slides', id: 'presentationId', link: 'presentation_url', mime: 'presentation' },
  ];
  function fixture(format, { enabled = true, wrongSettings = false, originalType = false, useRoot = false, title } = {}) {
    const folder = useRoot ? root : folderUrl;
    const editor = `https://docs.google.com/${format.kind}/d/${fileId}/edit`;
    const input = { source_file: resolve(`original.${format.extension}`), title,
      ...(useRoot ? {} : { parent_folder_id: 'synthetic_folder_1234' }) };
    const spec = parser(command, input);
    const visited = [];
    let page, uploads = 0, selected = false, readType = 0, currentTitle = 'original';
    const sessionId = 'private-import';
    const success = { state: 'ready', sessionId };
    const control = (label, role, x, fields = {}) => ({ label, role, x, y: 1, ...fields });
    const frame = args => {
      const { controlView, embeddedTextPath, expectedPageUrl } = args;
      const settingsFrame = page === settings;
      const fileFrame = page === viewer;
      const editorFrame = page === editor;
      const collectionPage = settingsFrame || page === root;
      const controls = settingsFrame ? [control('Convert uploads to Google Docs editor format', 'checkbox', 7, { checked: enabled })]
        : fileFrame ? []
        : editorFrame ? [control('Rename', 'textbox', 6), control('Document status: Saved to Drive', 'button', 8)]
        : controlView === 'rows' ? uploads ? [control('original', 'row', 3, { rowIndex: 1, selected })] : []
        : [control('List', 'radio', 1, { checked: true }), control('New', 'button', 2), control('File upload', 'menuitem', 4),
          ...(selected ? [control('Copy link', 'button', 5)] : [])];
      return { ...success, kind: 'trelio.browser-text/v1', frameId: 'native-import',
        title: `${currentTitle} – ${editorFrame ? format.type : 'Google Drive'}`,
        pageUrl: settingsFrame && wrongSettings ? root : page,
        ...(collectionPage ? { pageVerified: expectedPageUrl === page && !wrongSettings } : { documentReference: page }),
        scanLimited: false, nextControlsOffset: null, nextOffset: null, controls,
        fieldChecks: (args.checks ?? []).map(check => ({ id: check.id, state: check.values.includes(currentTitle) ? 'matches' : 'different' })),
        ...(embeddedTextPath ? { embeddedTextPath, text: `File details\nType\n${originalType ? 'Office document' : format.type}` } : { text: '' }) };
    };
    const perform = async (operation, args) => {
      if (operation === 'navigate') {
        assert.ok([settings, folder, viewer, editor].includes(args.url));
        page = args.url;
        visited.push(page);
      } else if (operation === 'click') {
        assert.ok(page === folder ? [2, 3].includes(args.x) : page === editor && args.x === 6,
          'no clicks in settings or Office conversion');
        if (args.x === 3) selected = true;
      } else if (operation === 'upload-files-with-receipt') {
        assert.equal(page, folder);
        assert.deepEqual(args.files, [input.source_file]);
        assert.equal(args.x, 4);
        assert.equal(++uploads, 1);
        return { ...success, kind: 'trelio.browser-upload-receipt/v1', files: [{ sizeBytes: 120, sha256: 'a'.repeat(64) }] };
      } else if (operation === 'capture-copy-link') {
        assert.equal(selected, true);
        return { ...success, kind: 'trelio.browser-copied-reference/v1', url: editor };
      } else if (operation === 'type-text') {
        assert.equal(page, editor);
        assert.equal(readType, 1, 'rename only after confirming the native MIME');
        currentTitle = args.text;
      } else if (operation === 'key') {
        assert.equal(page, editor);
        assert.ok(['Control+A', 'Meta+A', 'Enter'].includes(args.key));
      } else {
        assert.equal(operation, 'read-text');
        if (args.embeddedTextPath) { assert.equal(page, viewer); readType++; }
      }
      return frame(args);
    };
    return { run: () => executeWorkflow(command, spec, perform), editor, folder, visited,
      observed: () => ({ uploads, readType }) };
  }
  for (const format of tests) {
    const f = fixture(format, { useRoot: format.kind === 'document' });
    const { editor, folder } = f;
    assert.deepEqual(await f.run(), { kind: format.kind, id: fileId, fileId, [format.id]: fileId, url: editor, [format.link]: editor,
      title: 'original', mimeType: 'application/vnd.google-apps.' + format.mime, converted: true, success: true,
      parentId: folder === root ? null : 'synthetic_folder_1234', parentUrl: folder, outcome: 'verified' });
    assert.deepEqual(f.visited, [settings, folder, viewer]);
    assert.deepEqual(f.observed(), { uploads: 1, readType: 1 });
  }
  const renamed = fixture(tests[0], { title: 'Checked title' });
  const renamedResult = await renamed.run();
  assert.equal(renamedResult.title, 'Checked title');
  assert.equal(renamedResult.url, renamed.editor);
  assert.deepEqual(renamed.visited, [settings, folderUrl, viewer, renamed.editor, renamed.editor]);
  for (const [options, code] of [[{ enabled: false }, 'EDITORS_UI_UNSUPPORTED'], [{ wrongSettings: true }, 'EDITORS_TARGET_UNVERIFIED']]) {
    const f = fixture(tests[0], options);
    await assert.rejects(f.run(), { code, stage: 'office_import_mode', outcome: 'not_dispatched' });
    assert.deepEqual(f.visited, [settings]);
    assert.deepEqual(f.observed(), { uploads: 0, readType: 0 });
  }
  const raw = fixture(tests[0], { originalType: true });
  await assert.rejects(raw.run(), { stage: 'office_import_format', outcome: 'unknown', reference: { kind: 'document', id: fileId,
    url: raw.editor, name: 'original', rowIndex: 1 } });
  assert.deepEqual(raw.observed(), { uploads: 1, readType: 1 });
});


const folderCreation = 'create-drive-folder';
const creationParentId = 'synthetic_parent_1234';
const creationParent = `https://drive.google.com/drive/folders/${creationParentId}`;
const creationChild = 'https://drive.google.com/drive/folders/synthetic_child_5678';
const creationRoot = 'https://drive.google.com/drive/my-drive';
const creationRedirect = `https://drive.google.com/open?id=${creationParentId}`;

function folderCreationBrowser({ navigation, root = false, redirect = creationParent, loseSaveReply = false } = {}) {
  let page = 'parent', value = 'Untitled', frameId, serial = 0, writes = 0;
  let changeFolder = false, rootVerified, clicks = 0;
  const frame = args => {
    frameId = 'drive-folder-' + ++serial;
    rootVerified = root && page !== 'child' && !changeFolder && args?.expectedPageUrl === creationRoot;
    const controls = [];
    const control = (label, role, x) => controls.push({ label, role, x, y: 1 });
    if (page === 'parent') control('New', 'button', 1);
    if (page === 'new') control('New folder Ctrl+C then F', 'menuitem', 2);
    if (page === 'dialog') { control('New folder', 'textbox', 3); control('Create', 'button', 4); }
    if (page === 'saved') control('Drafts', 'button', 5);
    return { state: 'ready', kind: 'trelio.browser-text/v1', sessionId: 'drive-test', frameId,
      title: (page === 'child' ? 'Drafts' : 'Parent') + ' - Google Drive',
      documentReference: page === 'child' || changeFolder && page === 'dialog' ? creationChild : root ? undefined : redirect,
      ...(rootVerified ? { pageVerified: true } : {}),
      text: page === 'saved' ? 'Folder "Drafts" created.\n1 item selected' : '',
      controls: controls.filter(item => !args?.controlQuery || item.label.includes(args.controlQuery)),
      scanLimited: false, nextControlsOffset: !args?.controlQuery && ['new', 'dialog'].includes(page) ? 40 : null,
      fieldChecks: (args?.checks ?? []).map(check => ({ id: check.id, state: check.values.includes(value) ? 'matches' : 'different' })),
    };
  };
  async function perform(operation, args) {
    if (operation === 'navigate') { assert.equal(args.url, navigation); page = 'parent'; return frame(); }
    if (operation === 'read-text') return frame(args);
    assert.equal(args.frameId, frameId);
    if (operation === 'click') {
      assert.ok(!root || rootVerified, 'each Drive root click must use a verified frame');
      clicks++;
      if (args.x === 1) page = 'new';
      if (args.x === 2) page = 'dialog';
      if (args.x === 4) {
        assert.equal(value, 'Drafts');
        writes++;
        page = 'saved';
        if (loseSaveReply) return { state: 'error', reason: 'operation_failed' };
      }
    }
    if (operation === 'type-text') value = args.text;
    if (operation === 'key' && args.key === 'Enter') {
      assert.equal(page, 'saved');
      assert.ok(!root || rootVerified, 'the selected row must open from a verified My Drive frame');
      page = 'child';
    }
    return frame();
  }
  return { perform, get writes() { return writes; }, get clicks() { return clicks; }, changeFolder() { changeFolder = true; } };
}

test('Drive creates one folder on a page with paginated controls and opens the exact child after the original save', async () => {
  const spec = parser(folderCreation, { url: creationParent, newTitle: 'Drafts' });
  const browser = folderCreationBrowser({ navigation: creationParent, loseSaveReply: true });
  assert.deepEqual(await executeWorkflow(folderCreation, spec, browser.perform), {
    outcome: 'verified', kind: 'drive-folder', title: 'Drafts', parentUrl: creationParent, url: creationChild,
  });
  assert.equal(browser.writes, 1);
  browser.changeFolder();
  await assert.rejects(executeWorkflow(folderCreation, spec, browser.perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(browser.writes, 1, 'a changed parent must not receive the confirmation');
});

test('Drive folder creation parses exact connector parents and preserves the legacy link contract', () => {
  for (const input of [{ name: 'Drafts' }, { name: 'Drafts', parent_folder: null }, { name: 'Drafts', parent_folder: 'root' },
    { newTitle: 'Drafts' }, { newTitle: 'Drafts', url: creationRoot }]) {
    assert.deepEqual(parser(folderCreation, input), { newTitle: 'Drafts', kind: 'drive-folder', url: creationRoot, collection: true });
  }
  assert.deepEqual(parser(folderCreation, { name: 'Drafts', parent_folder: creationParentId }), {
    newTitle: 'Drafts', kind: 'drive-folder', id: creationParentId, url: creationRedirect, openByDriveId: true,
  });
  assert.equal(parser(folderCreation, { name: 'Drafts', parent_folder: creationParent }).url, creationParent);
  const sharedLink = creationParent.replace('/drive/', '/drive/u/1/') + '?resourcekey=synthetic-key';
  assert.deepEqual(parser(folderCreation, { newTitle: 'Drafts', title: 'Parent', url: sharedLink }), {
    newTitle: 'Drafts', title: 'Parent', kind: 'drive-folder', id: creationParentId, url: creationParent,
    navigationUrl: creationParent + '?resourcekey=synthetic-key',
  });
  for (const parent of ['', ' ', docUrl, 'https://example.test/drive/my-drive']) {
    assert.throws(() => parser(folderCreation, { name: 'Drafts', parent_folder: parent }), /EDITORS_TARGET_INVALID/u);
  }
  assert.throws(() => parser(folderCreation, { newTitle: 'Drafts', url: null }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parser(folderCreation, { name: 'Drafts', url: creationParent }), /EDITORS_SPEC_INVALID/u);
});

test('Drive folder creation uses only the verified My Drive or native folder ID as parent', async () => {
  for (const [parent_folder, parentUrl, navigation, root] of [
    ['root', creationRoot, creationRoot, true],
    [creationParentId, creationParent, creationRedirect, false],
  ]) {
    const spec = parser(folderCreation, { name: 'Drafts', parent_folder });
    const browser = folderCreationBrowser({ navigation, root });
    assert.deepEqual(await executeWorkflow(folderCreation, spec, browser.perform), {
      outcome: 'verified', kind: 'drive-folder', title: 'Drafts', parentUrl, url: creationChild,
    });
    assert.equal(browser.writes, 1);
  }
});

test('Drive folder creation rejects an unverified root, a non-folder ID and an ID redirect before clicking', async () => {
  const root = folderCreationBrowser({ navigation: creationRoot, root: true });
  root.changeFolder();
  await assert.rejects(executeWorkflow(folderCreation, parser(folderCreation, { name: 'Drafts' }), root.perform), /EDITORS_TARGET_UNVERIFIED/u);
  assert.equal(root.clicks, 0);

  const spec = parser(folderCreation, { name: 'Drafts', parent_folder: creationParentId });
  for (const redirect of [`https://drive.google.com/file/d/${creationParentId}/view`, creationChild]) {
    const browser = folderCreationBrowser({ navigation: creationRedirect, redirect });
    await assert.rejects(executeWorkflow(folderCreation, spec, browser.perform), /EDITORS_TARGET_UNVERIFIED/u);
    assert.equal(browser.clicks, 0);
  }
});
