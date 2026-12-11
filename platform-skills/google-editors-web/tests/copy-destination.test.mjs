import assert from 'node:assert/strict';
import { visualHostMarker } from './fixture-browser-host.mjs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { buildRuntimePackage } from '../../tools/build-runtime-package.mjs';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';
import { parseCommand, runEditors } from '../scripts/trelio-google-editors.mjs';

const root = 'https://drive.google.com/drive/my-drive';
const folderId = 'intended_destination_01';
const folder = 'https://drive.google.com/drive/folders/' + folderId;
const sourceId = 'unrelated_source_01';
const copyId = 'new_verified_copy_01';
const otherId = 'same_named_old_copy_01';
const title = 'Requested copy';
const kind = { 'copy-file': 'spreadsheets', 'create-presentation-from-template': 'presentation' };
const editorUrl = (type, id) => 'https://docs.google.com/' + type + '/d/' + id + '/edit';
const parse = (command, spec) => parseWorkflow(command, JSON.stringify(spec));

test('ordinary Drive copy fences the source row and verifies a new ID and bytes in that folder', async t => {
  const command = 'copy-file';
  const sourceTitle = 'Original.txt';
  const copyTitle = 'Copy of ' + sourceTitle;
  const viewer = id => 'https://drive.google.com/file/d/' + id + '/view';
  const original = viewer(sourceId), copied = viewer(copyId);
  const opener = 'https://drive.google.com/open?id=' + sourceId;
  const acrossId = 'distinct_target_folder_01';
  const across = 'https://drive.google.com/drive/folders/' + acrossId;
  const acrossNeighbor = 'preexisting_target_file_01';
  const newTitle = 'Custom copy.txt';
  const search = new URL('/drive/search', root);
  search.searchParams.set('q', `title:"${sourceTitle}"`);
  const bytes = Buffer.from('exact source bytes'), checksum = createHash('sha256').update(bytes).digest('hex');
  const directory = await mkdtemp(join(tmpdir(), 'ordinary-drive-copy-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const replacement = join(directory, 'replacement.txt');
  await writeFile(replacement, bytes);
  const spec = parse(command, { url: original, sourceFolderUrl: folderId, destinationFolderUrl: folder });
  assert.throws(() => parse(command, { url: original, sourceFolderUrl: null }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse(command, { url: original, sourceFolderUrl: folderId, destinationFolderUrl: root }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse(command, { url: editorUrl('document', sourceId), sourceFolderUrl: folderId }), /EDITORS_SPEC_INVALID/u);
  assert.equal(parse(command, { url: original, sourceFolderUrl: 'root' }).sourceFolder.url, root);
  assert.equal(parse(command, { url: original, sourceFolderUrl: 'root', destinationFolderUrl: 'root' }).destinationFolder, undefined);
  assert.equal(parse(command, { url: original, sourceFolderUrl: 'root', destinationFolderUrl: acrossId }).destinationFolder.url, across);

  function fixture({ cross = false, named = false, wrongFolder = false, wrongPlacement = false, lostMoveReply = false,
    loseOriginal = false, changeAccess = false, lostReply = false, wrongBytes = false, shiftSelection = false,
    emptyClipboard = 0, copyLabel = 'Make a copy', existing = false,
    sourceParent = folder, missingSource = false, misleadingLink = false, otherSession = false,
    nested = false, wrongLocation = false, locationHidden = false, locationSession = false, searchShortcut = false,
    russianLocationMenu = false, rootListUnavailable = false, rootListIncomplete = false,
    renameBlocked = false, lostRenameReply = false, replaceVersion = false, shortcutVersionSource = false,
    moveBlocked = false } = {}) {
    let url = original, selected, menu = false, copyClicks = 0, downloads = 0, info = false, locationOpened = false;
    let panel, details, rename, renamed = copyTitle, versionMenu = 0, versionCount = 1;
    const trace = { moves: [], names: [], locations: 0, clipboardMisses: 0, destinationVerified: false };
    const updateSteps = [];
    const identifiers = [], locationReads = [], rows = [[otherId, sourceTitle], ['old_drive_copy_01', copyTitle]];
    if (!missingSource) rows.splice(1, 0, [sourceId, sourceTitle]);
    if (existing) rows.push([copyId, copyTitle]);
    const rootRows = [[otherId, sourceTitle]];
    const searchRows = [...rootRows];
    if (nested && !searchShortcut) searchRows.push([sourceId, sourceTitle]);
    const destinationRows = [[acrossNeighbor, named ? newTitle : copyTitle]];
    const ready = () => ({ state: 'ready', sessionId: 'native-copy-test' });
    const control = (role, label, x, y = 30) => ({ role, label, x, y });
    const rowsHere = () => url === across ? destinationRows : url === search.href ? searchRows
      : nested && url === root ? rootRows : rows;
    const readbackTitle = () => url === original ? sourceTitle : url === copied ? renamed : 'Destination';
    async function perform(op, args) {
      if (op === 'navigate') {
        assert.ok([opener, original, copied, root, sourceParent, across, search.href].includes(args.url));
        url = args.url === opener ? original : args.url;
        locationReads.push(url);
        menu = false;
        info = false;
        selected = undefined;
        versionMenu = 0;
        return ready();
      }
      if (op === 'click') {
        if (args.y === 100) selected = rowsHere()[args.x - 1][0];
        else if (replaceVersion && args.x >= 95 && args.x <= 97) {
          assert.equal(url, sourceParent);
          assert.equal(selected, copyId);
          assert.equal(args.x, 95 + versionMenu++);
        }
        else if (args.x === 40) {
          assert.equal(url, across);
          details = true;
          return observe();
        } else if (args.x === 50) {
          assert.equal(url, sourceParent);
          assert.equal(selected, sourceId);
          menu = true;
        } else if (args.x === 60) {
          assert.equal(url, sourceParent);
          assert.equal(selected, sourceId);
          assert.ok(menu);
          if (cross) assert.ok(trace.destinationVerified);
          assert.equal(++copyClicks, 1);
          rows.push([copyId, copyTitle]);
          menu = false;
          if (lostReply) return { ...ready(), state: 'error', reason: 'stale_frame' };
        } else if ([91, 92, 93].includes(args.x)) {
          assert.equal(url, search.href);
          assert.equal(selected, sourceId);
          if (args.x === 91) menu = true;
          else if (args.x === 92) {
            assert.ok(menu);
            info = true;
          } else {
            assert.ok(info);
            assert.equal(++trace.locations, 1);
            locationOpened = true;
            url = wrongLocation ? across : sourceParent;
          }
        } else {
          assert.equal(url, copied, 'only the newly byte-verified file can be renamed or moved');
          if (args.x === 70) {
            if (renameBlocked) return { ...ready(), state: 'error', reason: 'document_blocked' };
            rename = true;
          }
          else if (args.x === 71) {
            assert.equal(renamed, newTitle);
            trace.names.push(renamed);
            [...rows, ...destinationRows].find(([id]) => id === copyId)[1] = renamed;
            rename = false;
            if (lostRenameReply) return { ...ready(), state: 'error', reason: 'stale_frame' };
          } else if (args.x === 80) {
            if (moveBlocked) return { ...ready(), state: 'error', reason: 'document_blocked' };
            panel = 'start';
          }
          else if (args.x === 81) panel = 'query';
          else if (args.x === 82) assert.equal(panel, 'query');
          else if (args.x === 83) panel = 'selected';
          else {
            assert.equal(args.x, 84, 'never approve a separate change of access');
            assert.equal(panel, 'selected');
            if (replaceVersion) {
              assert.deepEqual(updateSteps, ['upload', 'read-back']);
              updateSteps.push('move');
            }
            trace.moves.push([url, acrossId]);
            panel = changeAccess ? 'access' : undefined;
            if (!changeAccess && !wrongPlacement) {
              destinationRows.push(rows.splice(rows.findIndex(([id]) => id === copyId), 1)[0]);
              if (loseOriginal) rows.splice(rows.findIndex(([id]) => id === sourceId), 1);
            }
            if (lostMoveReply) return { ...ready(), state: 'error', reason: 'stale_frame' };
          }
        }
        return ready();
      }
      if (op === 'type-text') {
        assert.equal(url, copied);
        if (rename) renamed = args.text;
        else assert.equal(args.text, 'Destination');
        return ready();
      }
      if (op === 'key') {
        assert.equal(url, copied);
        if (rename) assert.match(args.key, /^(Meta|Control)\+A$/u);
        else { assert.equal(args.key, 'Enter'); panel = 'results'; }
        return ready();
      }
      if (op === 'capture-copy-link') {
        identifiers.push(selected);
        if (copyClicks === 1 && selected === 'old_drive_copy_01' && trace.clipboardMisses < emptyClipboard) {
          trace.clipboardMisses++;
          return { ...ready(), state: 'error', reason: 'clipboard_empty' };
        }
        // Simulate a shortcut whose link resolves to the requested file.
        // That still cannot prove the identity of the selected Drive row.
        return { ...ready(), kind: 'trelio.browser-copied-reference/v1',
          url: viewer((misleadingLink || searchShortcut && url === search.href) && selected === otherId ? sourceId : selected) };
      }
      if (op === 'upload-files-with-receipt') {
        assert.ok(replaceVersion && trace.destinationVerified);
        assert.equal(versionMenu, 3);
        assert.equal(selected, copyId);
        assert.equal(args.x, 98);
        assert.deepEqual(args.files, [replacement]);
        updateSteps.push('upload');
        versionCount++;
        return { ...ready(), kind: 'trelio.browser-upload-receipt/v1', files: [{ sizeBytes: bytes.length, sha256: checksum }] };
      }
      if (op === 'download-attachment') {
        assert.equal(args.temporaryMimeType, null);
        if (replaceVersion) {
          assert.equal(url, copied);
          assert.deepEqual(updateSteps, ['upload']);
          updateSteps.push('read-back');
        }
        const content = wrongBytes && url === copied ? Buffer.from('different source bytes') : bytes;
        const filePath = join(directory, `${wrongBytes}-${++downloads}.txt`);
        await writeFile(filePath, content);
        return { ...ready(), kind: 'trelio.browser-file/v1', sizeBytes: content.length, filePath, expiresAt: Date.now() + 90_000,
          sha256: createHash('sha256').update(content).digest('hex'), mimeType: 'text/plain' };
      }
      assert.equal(op, 'read-text');
      return observe(args);
    }
    function observe(args = {}) {
      let controls;
      let text = '';
      if (args.controlMatch && replaceVersion) {
        assert.ok([sourceParent, across].includes(url));
        assert.equal(args.expectedPageUrl, url);
        assert.deepEqual(args.controlMatch.requiredSelection, { role: 'row', attribute: 'data-id', value: copyId });
        assert.ok(args.controlMatch.labels.includes('Copy link'));
        controls = selected === copyId && !shortcutVersionSource ? [control('button', 'Copy link', 20)] : [];
      } else if (args.controlMatch) {
        assert.equal(args.expectedPageUrl, url === search.href ? search.href : sourceParent);
        const { role, labels, requiredSelection } = args.controlMatch;
        assert.deepEqual(requiredSelection, { role: 'row', attribute: 'data-id', value: sourceId });
        if (url === search.href) {
          const menuLabels = russianLocationMenu
            ? ['Другие действия', 'Информация о файле', 'Показать путь к файлу']
            : ['More actions', 'File information', 'Show file location'];
          const label = menuLabels[info ? 2 : menu ? 1 : 0];
          assert.ok(labels.includes(label));
          controls = selected !== requiredSelection.value || info && locationHidden ? []
            : [control(role, label, info ? 93 : menu ? 92 : 91)];
        } else if (labels.includes('Copy link')) {
          controls = selected === requiredSelection.value ? [control(role, 'Copy link', 20)] : [];
        } else if (role === 'button') {
          assert.ok(labels.includes('More actions'));
          controls = selected === requiredSelection.value ? [control(role, 'More actions', 50)] : [];
        } else {
          assert.ok(menu && labels.includes(copyLabel));
          controls = shiftSelection ? [] : [control(role, copyLabel, 60)];
        }
      } else if (args.embeddedControlPath) {
        if (!panel || panel === 'access') return { ...ready(), state: 'error', reason: 'stale_frame' };
        assert.equal(url, copied);
        if (args.embeddedItemAction) {
          const activating = panel === 'results';
          assert.deepEqual(args.embeddedItemAction, { itemId: acrossId, action: activating ? 'activate' : 'confirm' });
          controls = activating ? [control('button', '', 83)] : [control('button', 'Move', 84)];
        } else controls = panel === 'start' ? [control('button', 'Search', 81)] : [control('textbox', 'Search', 82)];
      } else if (args.embeddedTextPath) {
        if (url === original || existing && url === copied) text = 'File details\nType\nPlain text';
        else {
          assert.equal(url, across);
          assert.ok(details);
          assert.equal(copyClicks, 0);
          text = 'Folder details\nType\nGoogle Drive folder';
        }
        controls = [];
      } else if (args.controlView === 'rows') {
        if (url === across && details) {
          text = 'Destination\nDetails\nActivity';
          if (args.query === 'Details') trace.destinationVerified = true;
        }
        controls = rowsHere().map(([id, name], index) => ({ ...control('row', name, index + 1, 100),
          rowIndex: index + 1, selected: selected === id }));
      } else if ([across, sourceParent, root, search.href].includes(url)) {
        controls = selected ? [control('button', 'Copy link', 20)] : [];
        if (replaceVersion && selected === copyId && url === sourceParent) {
          const label = ['More actions', 'File information', 'Manage versions', 'Upload new version'][versionMenu];
          controls.push(control(versionMenu === 0 || versionMenu === 3 ? 'button' : 'menuitem', label, 95 + versionMenu));
          if (versionMenu === 3) {
            const previous = versionCount > 1 ? '\nVersion 1\nOriginal.txt\n11:00\nEditor' : '';
            text = 'Manage versions\nCurrent version\n' + copyTitle + '\n12:00\nEditor' + previous + '\nClose';
          }
        }
        if (url === across) controls.push(control('button', details ? 'Hide details' : 'View details', 40));
        if (url === root && rootListUnavailable) {
          controls.push(control('radio', 'List', 30), control('radio', 'List', 31));
        }
      } else if (rename) {
        text = 'Rename';
        controls = [control('button', 'OK', 71), control('button', 'Cancel', 72)];
      } else {
        controls = [control('button', 'Download', 12)];
        if (url === copied) controls.push(control('button', `Rename file ${renamed}`, 70), control('button', 'Move', 80));
        if (panel === 'access') controls.push(control('button', 'Change access', 85));
      }
      return { ...ready(), kind: 'trelio.browser-text/v1',
        ...(url === search.href ? {} : { documentReference: wrongFolder && url === across ? folder : url }),
        frameId: 'frame', title: readbackTitle() + ' - Google Drive', text,
        controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
        scanLimited: false, nextOffset: null, nextControlsOffset: null,
        ...([root, search.href].includes(url) ? { pageVerified: args.expectedPageUrl === url } : {}),
        ...(otherSession && url === root || locationSession && locationOpened ? { sessionId: 'another-private-session' } : {}),
        ...(args.embeddedControlPath ? { embeddedControlPath: args.embeddedControlPath } : {}),
        ...(args.embeddedTextPath ? { embeddedTextPath: args.embeddedTextPath } : {}),
        ...(args.controlView === 'rows' ? {
          rowViewport: { rowCount: rowsHere().length + Number(url === root && rootListIncomplete), top: 0, remaining: 0, height: 100 },
        } : {}),
      };
    }
    return { identifiers, locationReads, clickCount: () => copyClicks, downloadCount: () => downloads, trace, updateSteps, perform, rows, destinationRows,
      run: () => executeWorkflow(command, spec, perform, { driveCollectionControls: true, selectedControlMatch: true }) };
  }
  const once = fixture({ lostReply: true });
  const expected = { outcome: 'verified', kind: 'drive-file', id: copyId, url: copied, name: copyTitle,
    parentUrl: folder, sizeBytes: bytes.length, sha256: checksum };
  assert.deepEqual(await once.run(), expected);
  assert.equal(once.clickCount(), 1);
  assert.ok(once.identifiers.includes(otherId) && once.identifiers.includes('old_drive_copy_01'));
  assert.ok(!once.locationReads.includes(viewer(otherId)), 'names cannot authorize a different viewer or action');
  const withShortcut = fixture({ copyLabel: 'Создать копию, ⌘C, затем ⌘V' });
  assert.deepEqual(await withShortcut.run(), expected);
  assert.equal(withShortcut.clickCount(), 1);
  const shifted = fixture({ shiftSelection: true });
  await assert.rejects(shifted.run(), { code: 'EDITORS_UI_UNSUPPORTED', outcome: 'not_dispatched' });
  assert.equal(shifted.clickCount(), 0);
  const mismatched = fixture({ wrongBytes: true });
  await assert.rejects(mismatched.run(), { code: 'EDITORS_ACTION_UNKNOWN', reference: copied });
  assert.equal(mismatched.clickCount(), 1);

  // Exercise the real CLI command, including host feature admission and the
  // returned recovery shape, against a synthetic protected browser.
  const hostUrl = pathToFileURL(join(directory, 'protected-browser.mjs')).href;
  const markers = ['PRESENTATION', 'SEMANTIC_CONTROLS', 'FORM_CHECKS', 'ATTACHMENT_REDIRECT', 'EMBEDDED_PICKER', 'DOCUMENT_REFERENCE',
    'EMBEDDED_TEXT', 'EMBEDDED_CONTROL_INPUT', 'EMBEDDED_ITEM_ACTION', 'ROW_CONTROLS', 'ROW_VIEWPORT', 'EXACT_PAGE_CONTROLS',
    'SELECTED_CONTROL_MATCH', 'COPIED_REFERENCE', 'LABELLED_BUTTON', 'ATTACHMENT_FILE', 'TEMPORARY_DOWNLOAD', 'FILE_UPLOAD_RECEIPT'];
  await writeFile(new URL(hostUrl), markers.map(name =>
    visualHostMarker(name, name === 'TEMPORARY_DOWNLOAD' ? 2 : undefined)).join('\n') + `
    import assert from 'node:assert/strict';
    let perform;
    export function useFixture(value) { perform = value; }
    export async function readSkillInput(stream) {
      let text = '';
      for await (const chunk of stream) text += chunk;
      return JSON.parse(text);
    }
    export function runVisualSession({ operation, args, referenceRoutes }) {
      const picker = referenceRoutes.find(route => route.prefix === '/file/d/');
      assert.deepEqual(picker.inputPanelPaths, ['/picker/minpick/main']);
        assert.deepEqual(picker.embeddedItemActions, [{ path: '/picker/minpick/main', root: { tag: 'table', role: 'grid' },
          item: { tag: 'tr' }, itemKey: 'data-target-folder-id', activation: [{ tag: 'td' }, { tag: 'th' }], activationKey: 'name',
          confirmLabels: ['Переместить', 'Move'] }]);
        assert.ok(referenceRoutes.filter(route => route.embeddedItemActions).every(route => route.suffix === '/view'));
      return perform(operation, args);
    }
  `);
  const host = await import(hostUrl);
  const packageDir = join(directory, 'package');
  const artifact = JSON.parse(buildRuntimePackage(fileURLToPath(new URL('../', import.meta.url))).packageBytes);
  for (const item of artifact.files) {
    const target = pathToFileURL(join(packageDir, item.path));
    await mkdir(new URL('.', target), { recursive: true });
    await writeFile(target, Buffer.from(item.contentBase64, 'base64'));
  }
  const packaged = await import(pathToFileURL(join(packageDir, 'trelio-google-editors.mjs')).href);
  for (const { options, code, locationCount } of [
    { options: {}, locationCount: 1 },
    { options: { wrongLocation: true }, code: 'EDITORS_TARGET_UNVERIFIED', locationCount: 1 },
    { options: { searchShortcut: true }, code: 'EDITORS_UI_UNSUPPORTED', locationCount: 0 },
    { options: { locationSession: true }, code: 'EDITORS_SESSION_CHANGED', locationCount: 1 },
  ]) {
    const scenario = fixture({ nested: true, sourceParent: folder, ...options });
    host.useFixture(scenario.perform);
    const result = await packaged.runEditors(['read-drive-metadata', '--spec',
      JSON.stringify({ fileId: sourceId, fields: 'id,parents' })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"one-private-account"}',
      TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    });
    if (code) assert.equal(result.code, code);
    else assert.deepEqual(result, { schemaVersion: 1, state: 'ready', id: sourceId, parents: [folderId] });
    assert.equal(scenario.trace.locations, locationCount);
    assert.equal(scenario.downloadCount(), 0, 'metadata never downloads the source');
    assert.equal(scenario.clickCount(), 0, 'metadata never creates a copy');
  }
  for (const { input = {}, options, error } of [
    { options: { lostReply: true } },
    { input: { new_title: newTitle, parent_folder: 'root' }, options: { named: true } },
    { input: { new_title: newTitle, parent_folder: acrossId }, options: { named: true, cross: true } },
    { options: { missingSource: true }, error: 'EDITORS_TARGET_UNVERIFIED' },
    { options: { missingSource: true, misleadingLink: true }, error: 'EDITORS_UI_UNSUPPORTED' },
    { options: { otherSession: true }, error: 'EDITORS_SESSION_CHANGED' },
    { options: { nested: true, sourceParent: folder } },
    { options: { nested: true, sourceParent: folder, russianLocationMenu: true, rootListUnavailable: true } },
    { options: { nested: true, sourceParent: folder, rootListIncomplete: true } },
    { input: { sourceFolderUrl: 'root' }, options: { nested: true, sourceParent: folder, rootListUnavailable: true },
      error: 'EDITORS_UI_UNSUPPORTED' },
    { input: { sourceFolderUrl: 'root' }, options: { nested: true, sourceParent: folder, rootListIncomplete: true },
      error: 'EDITORS_TARGET_UNVERIFIED' },
    { input: { new_title: newTitle, parent_folder: folderId }, options: { named: true, nested: true, sourceParent: folder } },
    { input: { new_title: newTitle, parent_folder: acrossId }, options: { named: true, nested: true, cross: true, sourceParent: folder } },
    { input: { parent_folder: 'root' }, options: { nested: true, sourceParent: folder }, error: 'EDITORS_TARGET_UNVERIFIED' },
    { input: { sourceFolderUrl: 'root' }, options: { nested: true, sourceParent: folder }, error: 'EDITORS_TARGET_UNVERIFIED' },
    { options: { nested: true, sourceParent: folder, wrongLocation: true }, error: 'EDITORS_TARGET_UNVERIFIED' },
    { options: { nested: true, sourceParent: folder, searchShortcut: true }, error: 'EDITORS_UI_UNSUPPORTED' },
    { options: { nested: true, sourceParent: folder, locationHidden: true }, error: 'EDITORS_UI_UNSUPPORTED' },
    { options: { nested: true, sourceParent: folder, locationSession: true }, error: 'EDITORS_SESSION_CHANGED' },
  ]) {
    const scenario = fixture({ sourceParent: root, ...options });
    host.useFixture(scenario.perform);
    const result = await packaged.runEditors([command, '--spec', JSON.stringify({ url: original, ...input })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"one-private-account"}',
      TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    });
    if (error) {
      assert.equal(result.code, error);
      assert.equal(result.outcome, 'not_dispatched');
      assert.equal(scenario.clickCount(), 0);
      assert.deepEqual(scenario.trace.moves, []);
      assert.equal(scenario.trace.locations, options.wrongLocation || options.locationSession ? 1 : 0);
      if (input.sourceFolderUrl) assert.ok(!scenario.locationReads.includes(search.href));
      continue;
    }
    assert.deepEqual(result, { schemaVersion: 1, state: 'ready', ...expected,
      name: options.named ? newTitle : copyTitle, parentUrl: options.cross ? across : options.nested ? folder : root });
    assert.equal(scenario.clickCount(), 1);
    assert.equal(scenario.trace.locations, options.nested ? 1 : 0);
    assert.ok(scenario.rows.some(([id]) => id === sourceId));
    const copyRows = options.cross ? scenario.destinationRows : scenario.rows;
    assert.ok(copyRows.some(([id]) => id === copyId));
    assert.deepEqual(scenario.trace.moves, options.cross ? [[copied, acrossId]] : []);
    assert.deepEqual(scenario.trace.names, options.named ? [newTitle] : []);
  }
  for (const options of [{}, { emptyClipboard: 1 }, { emptyClipboard: 2 }, { named: true, lostMoveReply: true },
    { wrongFolder: true }, { wrongBytes: true }, { wrongPlacement: true },
    { loseOriginal: true }, { changeAccess: true }]) {
    const scenario = fixture({ cross: true, ...options });
    host.useFixture(scenario.perform);
    const result = await runEditors([command, '--spec', JSON.stringify({ url: original, sourceFolderUrl: folder,
      destinationFolderUrl: acrossId, ...(options.named ? { newTitle } : {}) })], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"one-private-account"}',
      TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    });
    if (options.wrongFolder) {
      assert.equal(result.code, 'EDITORS_TARGET_UNVERIFIED');
      assert.equal(result.outcome, 'not_dispatched');
      assert.equal(scenario.clickCount(), 0);
      assert.deepEqual(scenario.trace.moves, []);
      continue;
    }
    if (options.wrongBytes) {
      assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
      assert.equal(result.stage, 'drive_copy_readback');
      assert.equal(result.reference, copied);
      assert.equal(scenario.clickCount(), 1);
      assert.deepEqual(scenario.trace.moves, []);
      continue;
    }
    if (options.emptyClipboard === 2) {
      assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
      assert.equal(result.stage, 'drive_copy_readback');
      assert.equal(result.browser.reason, 'clipboard_empty');
      assert.equal(scenario.trace.clipboardMisses, 2);
      assert.equal(scenario.clickCount(), 1);
      assert.deepEqual(scenario.trace.moves, []);
      continue;
    }
    if (options.wrongPlacement || options.loseOriginal || options.changeAccess) {
      assert.equal(result.code, 'EDITORS_ACTION_UNKNOWN');
      assert.equal(result.outcome, 'unknown');
      assert.equal(result.stage, 'copy_destination_readback');
      assert.equal(result.reference, copied);
      assert.deepEqual(result.copy, { targetTitle: copyTitle, destinationFolderUrl: across });
    } else {
      assert.deepEqual(result, { schemaVersion: 1, state: 'ready', ...expected,
        name: options.named ? newTitle : copyTitle, parentUrl: across });
      assert.ok(scenario.rows.some(([id]) => id === sourceId));
      assert.ok(!scenario.rows.some(([id]) => id === copyId));
    }
    assert.ok(scenario.destinationRows.some(([id]) => id === acrossNeighbor));
    assert.equal(scenario.clickCount(), 1);
    assert.equal(scenario.trace.clipboardMisses, options.emptyClipboard ?? 0);
    assert.deepEqual(scenario.trace.moves, [[copied, acrossId]]);
    assert.deepEqual(scenario.trace.names, options.named ? [newTitle] : []);
  }

  // The connector move entry must reach the same exact native picker and
  // two-folder read-back, without a copy or rename on either path.
  const move = 'move-drive-file';
  const movedFile = { kind: 'drive-file', id: copyId, url: copied, sourceFolderUrl: folder, destinationFolderUrl: across };
  for (const options of [{ lostMoveReply: true }, { wrongPlacement: true }, { wrongFolder: true }, { wrongSource: true },
    { renameAfterMove: true, lostRenameReply: true }, { renameAfterMove: true, renameBlocked: true },
    { renameAfterMove: true, wrongPlacement: true }]) {
    const scenario = fixture({ cross: true, existing: true, ...options });
    host.useFixture(scenario.perform);
    const input = { fileId: copyId, addParents: acrossId, removeParents: options.wrongSource ? acrossId : folderId,
      name: options.renameAfterMove ? newTitle : null, file_uri: null, mime_type: null };
    const result = await runEditors([move, '--spec', JSON.stringify(input)], {
      TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"one-private-account"}',
      TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl,
    });
    assert.equal(scenario.clickCount(), 0);
    const renamed = options.renameAfterMove && !options.renameBlocked && !options.wrongPlacement;
    assert.deepEqual(scenario.trace.names, renamed ? [newTitle] : []);
    assert.ok(scenario.rows.some(([id]) => id === 'old_drive_copy_01'));
    assert.ok(scenario.destinationRows.some(([id]) => id === acrossNeighbor));
    if (options.wrongFolder || options.wrongSource) {
      assert.equal(result.code, 'EDITORS_TARGET_UNVERIFIED');
      assert.equal(result.outcome, 'not_dispatched');
      if (options.wrongSource) assert.equal(result.stage, 'drive_move_source');
      assert.deepEqual(scenario.trace.moves, []);
      continue;
    }
    assert.deepEqual(scenario.trace.moves, [[copied, acrossId]]);
    if (options.wrongPlacement) {
      assert.deepEqual(result, { schemaVersion: 1, state: 'error', code: 'EDITORS_ACTION_UNKNOWN',
        outcome: 'unknown', stage: 'drive_move_readback', reference: movedFile });
      assert.ok(scenario.rows.some(([id]) => id === copyId));
    } else if (options.renameBlocked) {
      assert.equal(result.outcome, 'partial');
      assert.equal(result.code, 'EDITORS_DOCUMENT_BLOCKED');
      assert.deepEqual(result.reference, { ...movedFile, moveOutcome: 'verified', targetTitle: newTitle });
      assert.ok(scenario.destinationRows.some(([id, name]) => id === copyId && name === copyTitle));
    } else {
      assert.deepEqual(result, { schemaVersion: 1, state: 'ready', outcome: 'verified', name: renamed ? newTitle : copyTitle, ...movedFile });
      assert.ok(scenario.destinationRows.some(([id]) => id === copyId));
      assert.ok(!scenario.rows.some(([id]) => id === copyId));
    }
  }
  const update = input => packaged.runEditors(['upload-drive-file-version', '--input-stdin'], {
    TRELIO_SKILL_ID: 'google-editors-web', TRELIO_SKILL_ACCOUNT_JSON: '{"id":"one-private-account"}',
    TRELIO_VISUAL_SESSION_MODULE_URL: hostUrl, TRELIO_BROWSER_SESSION_MODULE_URL: hostUrl,
  }, Readable.from([JSON.stringify(input)]));
  const combined = { fileId: copyId, file_uri: replacement, addParents: acrossId, removeParents: folderId, name: newTitle };
  const progress = { ...movedFile, versionOutcome: 'verified', sizeBytes: bytes.length, sha256: checksum };
  for (const options of [{}, { sourceParent: root }, { wrongFolder: true }, { shortcutVersionSource: true },
    { wrongBytes: true }, { moveBlocked: true }, { wrongPlacement: true }, { renameBlocked: true }]) {
    const scenario = fixture({ cross: true, existing: true, replaceVersion: true, lostMoveReply: true, ...options });
    host.useFixture(scenario.perform);
    const fromRoot = options.sourceParent === root;
    const input = fromRoot ? { ...combined, removeParents: 'root' } : combined;
    const result = await update(input);
    const reference = fromRoot ? { ...progress, sourceFolderUrl: root } : progress;
    assert.equal(scenario.clickCount(), 0, 'replacement updates the same file without creating a copy');
    assert.ok(scenario.rows.some(([id]) => id === 'old_drive_copy_01'));
    assert.ok(scenario.destinationRows.some(([id]) => id === acrossNeighbor));
    if (options.wrongFolder || options.shortcutVersionSource) {
      assert.equal(result.outcome, 'not_dispatched', JSON.stringify(result));
      assert.deepEqual(scenario.updateSteps, []);
      assert.deepEqual(scenario.trace.names, []);
    } else if (options.wrongBytes || options.moveBlocked) {
      assert.equal(result.outcome, options.wrongBytes ? 'unknown' : 'partial', JSON.stringify(result));
      if (options.moveBlocked) assert.deepEqual(result.reference, { ...reference, name: copyTitle, moveOutcome: 'not_dispatched' });
      assert.deepEqual(scenario.updateSteps, ['upload', 'read-back']);
      assert.deepEqual(scenario.trace.names, []);
    } else {
      assert.deepEqual(scenario.updateSteps, ['upload', 'read-back', 'move']);
      assert.deepEqual(scenario.trace.moves, [[copied, acrossId]]);
      if (options.wrongPlacement || options.renameBlocked) {
        const moveOutcome = options.wrongPlacement ? 'unknown' : 'verified';
        assert.equal(result.outcome, options.wrongPlacement ? 'unknown' : 'partial', JSON.stringify(result));
        assert.deepEqual(result.reference, { ...reference, name: copyTitle, moveOutcome,
          ...(options.renameBlocked && { targetTitle: newTitle }) });
        assert.deepEqual(scenario.trace.names, []);
      } else {
        assert.deepEqual(result, { schemaVersion: 1, state: 'ready', ...reference,
          name: newTitle, moveOutcome: 'verified', outcome: 'verified' });
        assert.ok(scenario.destinationRows.some(([id, name]) => id === copyId && name === newTitle));
        assert.ok(!scenario.rows.some(([id]) => id === copyId));
        assert.deepEqual(scenario.trace.names, [newTitle]);
      }
    }
  }
  host.useFixture(() => assert.fail('conflicting parent locators must fail before Chromium'));
  for (const invalid of [{ folderUrl: across }, { addParents: null }, { removeParents: null }, { mime_type: 'text/plain' }]) {
    assert.equal((await update({ ...combined, ...invalid })).code, 'EDITORS_SPEC_INVALID');
  }
});

test('native copy destinations accept exact folder links, native IDs and My Drive', () => {
  for (const [command, type] of Object.entries(kind)) {
    const url = editorUrl(type, sourceId);
    for (const destinationFolderUrl of [folderId, folder, folder.replace('/drive/', '/drive/u/2/')]) {
      assert.deepEqual(parse(command, { url, destinationFolderUrl }).destinationFolder, { url: folder, id: folderId, kind: 'drive-folder' });
    }
    for (const destinationFolderUrl of [root, 'root']) {
      assert.deepEqual(parse(command, { url, destinationFolderUrl }).destinationFolder, { url: root, kind: 'drive-folder', collection: true });
    }
    assert.equal(parse(command, { url, destination: 'my_drive', destinationFolderUrl: null }).destinationFolder, undefined);
    assert.throws(() => parse(command, { url, destination: 'my_drive', destinationFolderUrl: folder }), /EDITORS_SPEC_INVALID/u);
    assert.throws(() => parse(command, { url, destinationFolderUrl: url }), /EDITORS_TARGET_INVALID/u);
    assert.throws(() => parse(command, { url, destinationFolderUrl: 'https://example.test/download' }), /EDITORS_TARGET_INVALID/u);
  }
});

function copyFixture(command, { failPopup, changeAccess, wrongDestination, wrongReadback, stagingFault, afterPicker,
  rootReadbackUnavailable, shortcutOnly } = {}) {
  const type = kind[command];
  const original = editorUrl(type, sourceId), copied = editorUrl(type, copyId), other = editorUrl(type, otherId);
  const viewer = 'https://drive.google.com/file/d/' + copyId + '/view';
  const suffix = type === 'spreadsheets' ? 'Google Sheets' : 'Google Slides';
  const popupFailure = () => ({ state: 'error', sessionId: 'private-copy-owner', reason: 'document_blocked',
    documentDiagnostic: { stage: 'browser_error_page' } });
  let url = original, view = 'editor', selected, details = false, focus, submitted, stored, copiedInRoot = false, copiedInFolder = false;
  let usesMyDrive = false, fullDeck = false, panel = null, selectedFolder = null, frameId = 0, actions;
  const trace = { rootPicker: [], staging: [], copies: 0, renamed: [], moves: [], captured: [], confirms: 0, searches: 0,
    postMoveRootReads: 0, selectedCopies: [] };

  function observe(args = {}) {
    if (view === 'popup') return popupFailure();
    if (url === root && copiedInFolder && rootReadbackUnavailable) {
      trace.postMoveRootReads++;
      return { state: 'error', sessionId: 'private-copy-owner', reason: 'stale_frame' };
    }
    if (args.embeddedControlPath && !panel) {
      // The chooser disappears when a separate access decision replaces it.
      return { state: 'error', sessionId: 'private-copy-owner', reason: 'stale_frame' };
    }
    const controls = [];
    actions = new Map();
    const add = (role, label, action, attrs = {}) => {
      const x = controls.length + 20;
      if (action) actions.set(x, action);
      controls.push({ x, y: 30, role, label, ...attrs });
    };
    let text = '', rendered = 'Synthetic origin', scanLimited = false;
    const list = url === root || url === folder || view === 'search';
    const collection = url === root || view === 'search';
    if (list) {
      rendered = url === folder ? 'Destination - Google Drive' : 'Google Drive';
      text = url === folder && details ? 'Destination\nDetails\nActivity' : '';
      if (args.embeddedTextPath) {
        assert.equal(url, folder, 'capture the destination folder before creating anything');
        assert.equal(trace.copies, 0);
        assert.ok(details);
        text = 'Folder details\nType\nGoogle Drive folder';
      }
      if (url === folder) add('button', details ? 'Hide details' : 'View details', () => { details = true; });
      if (args.controlView === 'rows') {
        controls.length = 0;
        actions.clear();
        const rows = view === 'search' ? [[copied, submitted]] : [[other, title]];
        if (url === root && copiedInRoot || url === folder && copiedInFolder && !wrongReadback) {
          rows.push([copied, stored]);
        }
        for (const [index, [link, label]] of rows.entries()) {
          add('row', label, () => { selected = link; }, { rowIndex: index + 1, selected: selected === link });
        }
      } else if (args.controlMatch?.requiredSelection) {
        assert.equal(url, folder);
        assert.equal(args.expectedPageUrl, folder);
        assert.deepEqual(args.controlMatch.requiredSelection, { role: 'row', attribute: 'data-id', value: copyId });
        trace.selectedCopies.push(selected);
        controls.length = 0;
        actions.clear();
        // A shortcut can copy the same URL while its native row has another ID.
        if (selected === copied && !shortcutOnly) add('button', 'Copy link', () => {});
      } else if (selected) add('button', 'Copy link', () => {});
    } else if (url === viewer) {
      rendered = stored + ' - Google Drive';
      if (!args.embeddedControlPath && view === 'access') {
        add('button', 'Change access', () => { trace.confirms++; });
      } else if (!args.embeddedControlPath) add('button', 'Move', () => { panel = 'start'; });
      else if (args.embeddedItemAction) {
        assert.equal(panel, 'results');
        const { itemId: expected, action } = args.embeddedItemAction;
        assert.equal(expected, folderId);
        if (action === 'activate') add('button', '', () => { selectedFolder = expected; });
        else {
          assert.equal(action, 'confirm');
          assert.equal(selectedFolder, expected);
          add('button', 'Move', () => {
            trace.moves.push({ from: url, idOfDestination: selectedFolder });
            panel = null;
            if (changeAccess) view = 'access';
            else {
              copiedInRoot = false;
              copiedInFolder = true;
            }
          });
        }
      } else if (panel === 'start') add('button', 'Search', () => { panel = 'query'; });
      else if (panel === 'query') add('textbox', 'Search', () => { focus = 'search'; });
    } else {
      rendered = (url === copied ? stored : 'Template') + ' - ' + suffix;
      if (url === copied) {
        add('textbox', 'Rename', () => { focus = 'rename'; });
        add('button', 'Document status: Saved to Drive');
      } else if (view === 'editor') add('menuitem', 'File', () => { view = 'file'; });
      else if (view === 'file') {
        add('menuitem', type === 'presentation' ? 'Make a copy ►' : 'Make a copy', () => {
          view = type === 'presentation' ? 'slides_choice' : 'copy_dialog';
        });
      } else if (view === 'slides_choice') {
        add('menuitem', 'Entire presentation', () => { fullDeck = true; view = 'copy_dialog'; });
        add('menuitem', 'Selected slides', () => assert.fail('do not copy just the active template slide'));
      } else if (view === 'copy_dialog_mounting') {
        // The folder picker can report success before its parent modal has
        // recomposed. The first read still identifies the original file.
        view = 'copy_dialog';
        trace.staging.push(afterPicker);
        if (afterPicker === 'ambiguous') {
          add('button', 'Folder picker. Currently selected folder is "My Drive".');
          add('textbox', 'Name');
          add('textbox', 'Название');
        }
        scanLimited = afterPicker === 'limited';
      } else if (view === 'copy_dialog') {
        const safeFolder = usesMyDrive && !(stagingFault === 'folder' && submitted);
        add('textbox', 'Name', () => { trace.staging.push('focus'); focus = 'copy'; });
        add('button', 'Folder picker. Currently selected folder is "' + (safeFolder ? 'My Drive' : 'Template folder') + '".',
          () => { view = 'root_picker'; });
        add('checkbox', 'Share it with the same people', undefined, { checked: stagingFault === 'sharing' });
        add('checkbox', 'Copy comments', undefined, { checked: stagingFault === 'comments' });
        add('button', 'Make a copy', () => {
          assert.equal(usesMyDrive, true);
          assert.equal(fullDeck, type === 'presentation');
          assert.match(submitted, /^Trelio copy [a-f0-9-]{36}$/u);
          trace.copies++;
          copiedInRoot = true;
          stored = submitted;
          if (failPopup) {
            view = 'popup';
            return popupFailure();
          }
          url = copied;
          view = 'editor';
        });
      }
    }
    const rowViewport = args.controlView === 'rows' ? { rowCount: controls.length, top: 0, remaining: 0, height: 100 } : undefined;
    return { kind: 'trelio.browser-text/v1', state: 'ready', sessionId: 'private-copy-owner', frameId: String(++frameId),
      title: rendered, text, scanLimited, nextOffset: null, nextControlsOffset: null,
      ...(collection ? { pageVerified: args.expectedPageUrl === url } : {
        documentReference: wrongDestination && url === folder ? folder.replace(folderId, 'unrelated_destination_01') : url,
      }),
      ...(rowViewport ? { rowViewport } : {}),
      ...(args.embeddedControlPath ? { embeddedControlPath: args.embeddedControlPath } : {}),
      ...(args.embeddedTextPath ? { embeddedTextPath: args.embeddedTextPath } : {}),
      ...(args.checks ? { fieldChecks: args.checks.map(check => ({
        id: check.id, state: check.values[0] === (focus === 'copy' ? submitted : stored) ? 'matches' : 'different',
      })) } : {}),
      controls: controls.filter(item => !args.controlQuery || item.label.toLowerCase().includes(args.controlQuery.toLowerCase())),
    };
  }

  async function perform(operation, args) {
    if (args.frameId !== undefined) assert.equal(args.frameId, String(frameId));
    if (operation === 'navigate') {
      url = args.url;
      selected = undefined;
      if (url.startsWith('https://drive.google.com/drive/search')) {
        assert.equal(new URL(url).searchParams.get('q'), `title:"${submitted}"`);
        trace.searches++;
        view = 'search';
      } else {
        assert.ok([original, copied, root, folder, viewer].includes(url), 'never open an unrelated same-name file');
        view = 'editor';
      }
    } else if (operation === 'click-embedded-button') {
      assert.equal(url, original);
      assert.equal(view, 'root_picker');
      assert.equal(args.buttonId, ['locations', 'root', 'confirm'][trace.rootPicker.length]);
      trace.rootPicker.push(args.buttonId);
      if (args.buttonId === 'confirm') {
        usesMyDrive = true;
        if (afterPicker) {
          view = 'copy_dialog_mounting';
          return { state: 'ready', sessionId: 'private-copy-owner' };
        }
        view = 'copy_dialog';
      }
    } else if (operation === 'click') {
      const action = actions.get(args.x);
      assert.ok(action, 'only a freshly observed control can be activated');
      const result = action();
      if (result) return result;
    } else if (operation === 'type-text') {
      if (focus === 'copy') {
        assert.equal(url, original);
        submitted = args.text;
      } else if (focus === 'search') assert.equal(args.text, 'Destination');
      else {
        assert.equal(url, copied);
        assert.equal(focus, 'rename');
        stored = args.text;
        trace.renamed.push(url);
      }
    } else if (operation === 'key' && focus === 'search') {
      assert.equal(args.key, 'Enter');
      panel = 'results';
    } else if (operation === 'capture-copy-link') {
      assert.ok(selected);
      trace.captured.push([url, selected]);
      return { kind: 'trelio.browser-copied-reference/v1', state: 'ready', sessionId: 'private-copy-owner', url: selected };
    } else assert.ok(['read-text', 'key'].includes(operation), operation);
    return observe(args);
  }
  return { perform, trace, original, copied, other, viewer };
}

test('a guest or a mismatched private staging frame cannot create a copy', async () => {
  for (const [command, type] of Object.entries(kind)) {
    const spec = { url: editorUrl(type, sourceId), newTitle: title, destinationFolderUrl: folder };
    const blocked = await runEditors([command, '--spec', JSON.stringify(spec)], { TRELIO_SKILL_VISUAL_GUEST_PROFILE: '1' });
    assert.equal(blocked.code, 'EDITORS_GUEST_READ_ONLY');
  }
  const command = 'create-presentation-from-template';
  for (const stagingFault of ['sharing', 'comments', 'folder']) {
    const fixture = copyFixture(command, { stagingFault });
    const spec = parse(command, { url: fixture.original, newTitle: title, destinationFolderUrl: folder });
    await assert.rejects(executeWorkflow(command, spec, fixture.perform,
      { driveCollectionControls: true, driveRootPicker: true }), { code: 'EDITORS_UI_UNSUPPORTED', outcome: 'not_dispatched' });
    assert.deepEqual(fixture.trace.rootPicker, ['locations', 'root', 'confirm']);
    assert.equal(fixture.trace.copies, 0, stagingFault);
    assert.deepEqual(fixture.trace.moves, []);
  }
});

test('copy waits for the same My Drive dialog after the native picker closes', async () => {
  const command = 'create-presentation-from-template';
  for (const afterPicker of ['mounting', 'ambiguous', 'limited']) {
    const { perform, trace, original, copied } = copyFixture(command, { afterPicker });
    const spec = parse(command, { url: original, newTitle: title, destinationFolderUrl: folder });
    const result = executeWorkflow(command, spec, perform, { driveCollectionControls: true, driveRootPicker: true });
    if (afterPicker === 'mounting') {
      assert.equal((await result).url, copied);
      assert.deepEqual(trace.staging, ['mounting', 'focus']);
      assert.equal(trace.copies, 1);
    } else {
      await assert.rejects(result, { code: 'EDITORS_UI_UNSUPPORTED', outcome: 'not_dispatched', stage: 'copy_dialog_fields' });
      assert.deepEqual(trace.staging, [afterPicker]);
      assert.equal(trace.copies, 0);
    }
  }
});

test('copy and template placement retain the exact ID even with an existing same-name file', async t => {
  for (const [command, options, destinationFolderUrl] of [
    ['copy-file', { failPopup: true }, folder],
    ['create-presentation-from-template', {}, folder],
    ['create-presentation-from-template', {}, 'root'],
    ['create-presentation-from-template', { changeAccess: true }, folder],
    ['copy-file', { wrongReadback: true }, folder],
    ['copy-file', { wrongDestination: true }, folder],
  ]) await t.test(command + ' ' + JSON.stringify(options) + ' ' + destinationFolderUrl, async () => {
    const { perform, trace, original, copied, other, viewer } = copyFixture(command, options);
    const rawParent = destinationFolderUrl === 'root' ? 'root' : command === 'copy-file' && options.wrongReadback ? folder : folderId;
    const legacy = { url: original, newTitle: title, destinationFolderUrl: rawParent };
    const input = command === 'copy-file' ? { url: original, new_title: title, parent_folder: rawParent }
      : destinationFolderUrl === 'root' ? legacy
      : { template_presentation_url: original, template_presentation_id: sourceId, title, parent_folder_id: folderId };
    const { spec } = parseCommand([command, '--spec', JSON.stringify(input)]);
    assert.deepEqual(spec, parse(command, legacy));
    assert.equal(spec.destinationFolder.url, destinationFolderUrl === 'root' ? root : folder);
    const run = executeWorkflow(command, spec, perform, { driveCollectionControls: true, driveRootPicker: true });
    if (options.wrongDestination) {
      await assert.rejects(run, { code: 'EDITORS_TARGET_UNVERIFIED', outcome: 'not_dispatched' });
      assert.equal(trace.copies, 0);
      assert.deepEqual(trace.moves, []);
      return;
    }
    if (options.changeAccess || options.wrongReadback) {
      await assert.rejects(run, error => {
        assert.equal(error.code, 'EDITORS_ACTION_UNKNOWN');
        assert.equal(error.outcome, 'unknown');
        assert.equal(error.stage, 'copy_destination_readback');
        assert.equal(error.reference, copied);
        assert.equal(error.copy.destinationFolderUrl, folder);
        return true;
      });
    } else {
      assert.deepEqual(await run, { outcome: 'verified', kind: kind[command], title, id: copyId, url: copied,
        destinationFolderUrl: destinationFolderUrl === 'root' ? root : folder });
      assert.ok(trace.captured.some(([from, link]) => from === (destinationFolderUrl === 'root' ? root : folder) && link === copied));
      if (destinationFolderUrl !== 'root') {
        assert.ok(trace.captured.some(([from, link]) => from === folder && link === other), 'equal titles cannot prove destination placement');
      }
    }
    assert.deepEqual(trace.rootPicker, ['locations', 'root', 'confirm']);
    assert.equal(trace.copies, 1, 'never create a second copy after an uncertain browser reply');
    assert.equal(trace.searches, options.failPopup ? 1 : 0);
    assert.deepEqual(trace.renamed, [copied]);
    assert.deepEqual(trace.moves, destinationFolderUrl === 'root' ? [] : [{ from: viewer, idOfDestination: folderId }]);
    assert.equal(trace.confirms, 0, 'placement never approves a separate sharing change');
  });
});

test('a new template copy proves its sole parent from the actual row even when My Drive cannot be enumerated', async () => {
  const command = 'create-presentation-from-template';
  for (const { selectedControlMatch, shortcutOnly, verified } of [
    { selectedControlMatch: true, shortcutOnly: false, verified: true },
    { selectedControlMatch: true, shortcutOnly: true, verified: false },
    { selectedControlMatch: false, shortcutOnly: false, verified: false },
  ]) {
    const { original, copied, perform, trace } = copyFixture(command, { rootReadbackUnavailable: true, shortcutOnly });
    const spec = parse(command, { template_presentation_url: original, template_presentation_id: sourceId, title, parent_folder_id: folderId });
    const run = executeWorkflow(command, spec, perform, { driveCollectionControls: true, driveRootPicker: true, selectedControlMatch });
    if (verified) {
      assert.deepEqual(await run, { outcome: 'verified', kind: 'presentation', id: copyId, url: copied, title, destinationFolderUrl: folder });
    } else {
      await assert.rejects(run, { code: 'EDITORS_ACTION_UNKNOWN', outcome: 'unknown', stage: 'copy_destination_readback', reference: copied });
    }
    assert.deepEqual(trace.selectedCopies, selectedControlMatch ? [copied] : []);
    assert.equal(trace.postMoveRootReads > 0, !selectedControlMatch);
    assert.equal(trace.copies, 1);
    assert.equal(trace.moves.length, 1);
    assert.equal(trace.confirms, 0);
  }
});

test('native copy arguments preserve optional defaults and reject conflicting source or destination locators', () => {
  const source = editorUrl('presentation', sourceId);
  const command = 'create-presentation-from-template';
  assert.deepEqual(parse(command, { template_presentation_id: sourceId, template_presentation_url: null,
    title: null, parent_folder_id: null }), parse(command, { url: source }));
  const keyed = source + '?resourcekey=synthetic-key#slide=id.one';
  const selected = parse(command, { template_presentation_id: sourceId, template_presentation_url: keyed });
  assert.equal(selected.url, source);
  assert.equal(selected.navigationUrl, source + '?resourcekey=synthetic-key');
  assert.throws(() => parse(command, { template_presentation_id: sourceId, template_presentation_url: editorUrl('presentation', otherId) }),
    /EDITORS_TARGET_INVALID/u);
  for (const extra of [{ template_presentation_id: source }, { parent_folder_id: folder }, { destinationFolderUrl: folder }]) {
    assert.throws(() => parse(command, { template_presentation_id: sourceId, ...extra }), /EDITORS_SPEC_INVALID/u);
  }
  assert.deepEqual(parse('copy-file', { url: source, new_title: null, parent_folder: null }), parse('copy-file', { url: source }));
  assert.deepEqual(parse('copy-file', { url: source, new_title: title, parent_folder: 'root' }),
    parse('copy-file', { url: source, newTitle: title, destinationFolderUrl: 'root' }));
  assert.throws(() => parse('copy-file', { url: source, new_title: title, newTitle: 'Conflicting title' }), /EDITORS_SPEC_INVALID/u);
});
