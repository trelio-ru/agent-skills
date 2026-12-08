import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { executeWorkflow, parseWorkflow } from '../scripts/editor-workflows.mjs';
import { runEditors } from '../scripts/trelio-google-editors.mjs';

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
  const bytes = Buffer.from('exact source bytes'), checksum = createHash('sha256').update(bytes).digest('hex');
  const directory = await mkdtemp(join(tmpdir(), 'ordinary-drive-copy-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const spec = parse(command, { url: original, sourceFolderUrl: folderId, destinationFolderUrl: folder });
  assert.throws(() => parse(command, { url: original }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse(command, { url: original, sourceFolderUrl: folderId, destinationFolderUrl: root }), /EDITORS_SPEC_INVALID/u);
  assert.throws(() => parse(command, { url: editorUrl('document', sourceId), sourceFolderUrl: folderId }), /EDITORS_SPEC_INVALID/u);
  assert.equal(parse(command, { url: original, sourceFolderUrl: 'root' }).sourceFolder.url, root);

  function fixture({ lostReply = false, wrongBytes = false, shiftSelection = false, copyLabel = 'Make a copy' } = {}) {
    let url = original, selected, menu = false, copyClicks = 0, downloads = 0;
    const identifiers = [], locationReads = [], rows = [[otherId, sourceTitle], [sourceId, sourceTitle], ['old_drive_copy_01', copyTitle]];
    const ready = () => ({ state: 'ready', sessionId: 'native-copy-test' });
    const control = (role, label, x, y = 30) => ({ role, label, x, y });
    async function perform(op, args) {
      if (op === 'navigate') {
        assert.ok([original, copied, folder].includes(args.url));
        url = args.url;
        locationReads.push(url);
        menu = false;
        selected = undefined;
        return ready();
      }
      if (op === 'click') {
        assert.equal(url, folder);
        if (args.y === 100) selected = rows[args.x - 1][0];
        else if (args.x === 50) {
          assert.equal(selected, sourceId);
          menu = true;
        } else {
          assert.equal(args.x, 60);
          assert.equal(selected, sourceId);
          assert.ok(menu);
          assert.equal(++copyClicks, 1);
          rows.push([copyId, copyTitle]);
          menu = false;
          if (lostReply) return { ...ready(), state: 'error', reason: 'stale_frame' };
        }
        return ready();
      }
      if (op === 'capture-copy-link') {
        identifiers.push(selected);
        return { ...ready(), kind: 'trelio.browser-copied-reference/v1', url: viewer(selected) };
      }
      if (op === 'download-attachment') {
        assert.equal(args.internalDriveRead, true);
        const content = wrongBytes && url === copied ? Buffer.from('different source bytes') : bytes;
        const filePath = join(directory, `${wrongBytes}-${++downloads}.txt`);
        await writeFile(filePath, content);
        return { ...ready(), kind: 'trelio.browser-file/v1', sizeBytes: content.length, filePath, expiresAt: Date.now() + 90_000,
          sha256: createHash('sha256').update(content).digest('hex'), mimeType: 'text/plain' };
      }
      assert.equal(op, 'read-text');
      let controls;
      if (args.controlMatch) {
        assert.equal(args.expectedPageUrl, folder);
        const { role, labels, requiredSelection } = args.controlMatch;
        assert.deepEqual(requiredSelection, { role: 'row', attribute: 'data-id', value: sourceId });
        if (role === 'button') {
          assert.ok(labels.includes('More actions'));
          controls = [control(role, 'More actions', 50)];
        } else {
          assert.ok(menu && labels.includes(copyLabel));
          controls = shiftSelection ? [] : [control(role, copyLabel, 60)];
        }
      } else if (args.controlView === 'rows') {
        controls = rows.map(([id, name], index) => ({ ...control('row', name, index + 1, 100),
          rowIndex: index + 1, selected: selected === id }));
      } else controls = url !== folder ? [control('button', 'Download', 12)]
        : selected ? [control('button', 'Copy link', 20)] : [];
      return { ...ready(), kind: 'trelio.browser-text/v1', documentReference: url,
        frameId: 'frame', title: (url === original ? sourceTitle : url === copied ? copyTitle : 'Destination') + ' - Google Drive',
        text: '', controls: controls.filter(item => !args.controlQuery || item.label.includes(args.controlQuery)),
        scanLimited: false, nextControlsOffset: null,
        ...(args.controlView === 'rows' ? { rowViewport: { rowCount: rows.length, top: 0, remaining: 0, height: 100 } } : {}),
      };
    }
    return { identifiers, locationReads, clickCount: () => copyClicks,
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

function copyFixture(command, { failPopup, changeAccess, wrongDestination, wrongReadback, stagingFault, afterPicker } = {}) {
  const type = kind[command];
  const original = editorUrl(type, sourceId), copied = editorUrl(type, copyId), other = editorUrl(type, otherId);
  const viewer = 'https://drive.google.com/file/d/' + copyId + '/view';
  const suffix = type === 'spreadsheets' ? 'Google Sheets' : 'Google Slides';
  const popupFailure = () => ({ state: 'error', sessionId: 'private-copy-owner', reason: 'document_blocked',
    documentDiagnostic: { stage: 'browser_error_page' } });
  let url = original, view = 'editor', selected, details = false, focus, submitted, stored, copiedInRoot = false, copiedInFolder = false;
  let usesMyDrive = false, fullDeck = false, panel = null, selectedFolder = null, frameId = 0, actions;
  const trace = { rootPicker: [], staging: [], copies: 0, renamed: [], moves: [], captured: [], confirms: 0, searches: 0 };

  function observe(args = {}) {
    if (view === 'popup') return popupFailure();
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
      } else if (selected) add('button', 'Copy link', () => {});
    } else if (url === viewer) {
      rendered = stored + ' - Google Drive';
      if (!args.embeddedControlPath && view === 'access') {
        add('button', 'Change access', () => { trace.confirms++; });
      } else if (!args.embeddedControlPath) add('button', 'Move', () => { panel = 'start'; });
      else if (args.driveFolderChoice) {
        assert.equal(panel, 'results');
        const { folderId: expected, action } = args.driveFolderChoice;
        assert.equal(expected, folderId);
        if (action === 'select') add('button', 'Select Drive folder', () => { selectedFolder = expected; });
        else {
          assert.equal(action, 'move');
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
    } else if (operation === 'drive-revision-folder') {
      assert.equal(url, original);
      assert.equal(view, 'root_picker');
      assert.equal(args.step, ['locations', 'root', 'confirm'][trace.rootPicker.length]);
      trace.rootPicker.push(args.step);
      if (args.step === 'confirm') {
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
    const spec = parse(command, { url: original, newTitle: title, destinationFolderUrl });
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
