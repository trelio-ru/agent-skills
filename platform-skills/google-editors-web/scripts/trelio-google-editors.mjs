#!/usr/bin/env node
import { prepareDiagnostics } from '../../tools/skill-diagnostics.mjs';
const skillFailure = prepareDiagnostics(import.meta.url);
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserFailure, directDocumentReads, driveCollectionCommands, driveFileVersionCommands, driveMoveLabels, driveMovePickerPath, drivePropertiesPath, driveRowCommands, EditorFailure, editorLink, executeWorkflow, fieldCheckPolicy, parseDriveFetch, parseWorkflow, pickerFieldLabels, setupDriveAccount, sheetPickerPath, workflowCommands } from './editor-workflows.mjs';

export const SKILL_ID = 'google-editors-web';
export const SKILL_VERSION = '2.2.0';
// This is the first published host with the generic document-reference v2
// contract. The skill declares the selector syntax for each Google editor.
export const MINIMUM_HOST_VERSION = '3.40.34';
const origins = [
  'https://docs.google.com', 'https://drive.google.com', 'https://accounts.google.com',
  'https://workspace.google.com', 'https://accounts.google.ru', 'https://accounts.youtube.com',
  'https://google.com', 'https://google.ru', 'https://youtube.com',
];
// The three editors encode their selected document item differently. Keep
// URL syntax here along with the exact native controls for those editors.
const referenceSelectors = {
  tab: { name: 'tab', source: 'query', target: 'query', prefix: 't.', format: 'opaque', maxLength: 80 },
  gid: { name: 'gid', source: 'query-or-exact-fragment', target: 'fragment', prefix: '', format: 'decimal', maxLength: 14 },
  slide: { name: 'slide', source: 'fragment', target: 'fragment', prefix: 'id.', format: 'opaque', maxLength: 120 },
};
const referenceRoutes = [
  { origin: 'https://docs.google.com', prefix: '/document/d/', suffix: '/edit', selector: referenceSelectors.tab },
  { origin: 'https://docs.google.com', prefix: '/spreadsheets/d/', suffix: '/edit', selector: referenceSelectors.gid },
  { origin: 'https://docs.google.com', prefix: '/presentation/d/', suffix: '/edit', selector: referenceSelectors.slide },
  { origin: 'https://drive.google.com', prefix: '/drive/folders/', suffix: '', selector: 'none' },
  { origin: 'https://drive.google.com', prefix: '/drive/u/0/folders/', suffix: '', selector: 'none' },
  { origin: 'https://drive.google.com', prefix: '/file/d/', suffix: '/view', selector: 'none' },
  { origin: 'https://drive.google.com', prefix: '/file/u/0/d/', suffix: '/view', selector: 'none' },
];
// Only this signed route describes Google's slide filmstrip. The selected
// number can lose its class when the filmstrip receives focus. The visible
// selection overlay remains on the same thumbnail while its menu is open.
// The direct ID path excludes child objects with a similar DOM ID.
const presentationOrderedItems = {
  root: [{ id: 'filmstrip' }, { tag: 'svg', className: 'punch-filmstrip-thumbnails' }],
  item: { tag: 'g', className: 'punch-filmstrip-thumbnail' },
  number: { tag: 'text', className: 'punch-filmstrip-thumbnail-pagenumber' },
  selectedClass: 'punch-filmstrip-selected-thumbnail-pagenumber',
  idPath: [{ tag: 'g' }, { tag: 'svg' }, { tag: 'g' }, { tag: 'g' }],
  idPrefix: 'filmstrip-slide-',
  indexSeparator: '-',
};
const documentOrderedItems = {
  // The host accepts exactly one visible tree. Identify Docs tabs by their
  // own containers and selected treeitem, independently of the layout class
  // on the sidebar. An outline without chapter IDs cannot yield an order.
  root: [{ tag: 'div', role: 'tree' }],
  item: { tag: 'div', className: 'chapter-container' },
  idPrefix: 'chapter-container-t.',
  selectionPath: [{ tag: 'div', className: 'chapter-item' },
    { tag: 'div', role: 'treeitem', className: 'chapter-item-label-and-buttons-container' }],
  requireExpanded: { role: 'button', className: 'chapterItemArrowContainer' },
};
// The signed provider alone names the rendered picker fields. The host
// compares their opaque identity without exposing the row or reading a list.
const driveMoveItemAction = {
  path: driveMovePickerPath, root: { tag: 'table', role: 'grid' }, item: { tag: 'tr' }, itemKey: 'data-target-folder-id',
  activation: [{ tag: 'td' }, { tag: 'th' }], activationKey: 'name', confirmLabels: driveMoveLabels,
};
const driveCopyFolderButtons = [
  { id: 'locations', labels: ['All locations', 'Все местоположения'] },
  { id: 'root', labels: ['My Drive', 'Мой диск'] },
  { id: 'confirm', labels: ['Select', 'Выбрать'] },
].map(button => ({ ...button, origin: 'https://drive.google.com', pathPrefix: '/picker/' }));
const editorRevisionFields = {
  rootPath: [{ role: 'complementary', className: 'appsDocsRevisionsWizSidebarRevisionsSidebar' },
    { role: 'list', className: 'appsDocsRevisionsWizSidebarRevisionsTilesList' }],
  itemPath: [{ className: 'appsDocsRevisionsWizSidebarRevisionTile' }, { role: 'listitem' }],
  labelField: { className: 'appsDocsRevisionsWizSidebarRevisionTitleTextbox' },
  details: { className: 'appsDocsRevisionsWizSidebarStaticElements' },
  selectedClass: 'DocsSidebarComponentsSelectedTile',
};
const startPages = {
  document: 'https://docs.google.com/document/u/0/',
  spreadsheet: 'https://docs.google.com/spreadsheets/u/0/',
  presentation: 'https://docs.google.com/presentation/u/0/',
  drive: 'https://drive.google.com/drive/my-drive',
};
const signIn = new URL('https://accounts.google.com/ServiceLogin');
signIn.searchParams.set('service', 'wise');
signIn.searchParams.set('continue', startPages.spreadsheet);

const clipboardCommands = ['append-sheet-rows', 'write-sheet-range'];
const sheetEdits = ['write-sheet-formula', 'write-sheet-formulas', 'insert-sheet-rows', 'insert-sheet-columns', 'format-sheet-range'];
const sheetAddressCommands = [...sheetEdits, 'bulk-update-file-comments', 'batch-update-spreadsheet'];
// The host admits at most 16 signed stdin prefixes. Only these interactive
// edits share one prefix. Keep task commands and read-only checks separate so
// an allowed background read cannot dispatch a write via a second argument.
const interactiveEdits = [...sheetEdits, 'delete-document-range', 'insert-document-text', 'restrict-drive-link', 'delete-file'];
const privateInputCommands = [...clipboardCommands, 'bulk-update-file-comments', 'batch-update-spreadsheet',
  'replace-document-text-batch', 'search-sheet-rows',
  'upload-drive-file', 'upload-drive-file-version', 'import-office-file', 'copy-file-revision', 'insert-presentation-slides', 'batch-update-presentation',
  'share-drive-file', 'verify-drive-share', 'prepare-delete-file'];
const commands = Object.freeze({
  commands: {}, guides: {}, doctor: {}, setup: {}, 'show-login': {}, ready: {}, status: {}, wait: {}, close: {}, disconnect: {},
  'open-manual': { url: 'string' },
  'open-home': { editor: 'string', query: 'string?' }, navigate: { url: 'string' }, screenshot: {},
  'read-text': { query: 'string?', offset: 'integer?', controlQuery: 'string?', controlOffset: 'integer?' },
  click: { frameId: 'string', x: 'integer', y: 'integer' }, 'type-text': { frameId: 'string', text: 'string' },
  key: { frameId: 'string', key: 'string' }, scroll: { frameId: 'string', x: 'integer', y: 'integer', deltaY: 'integer', deltaX: 'integer?' },
  'download-attachment': { frameId: 'string', x: 'integer', y: 'integer' },
  'upload-file': { frameId: 'string', x: 'integer', y: 'integer', file: 'string' },
  ...Object.fromEntries(workflowCommands.filter(name => !interactiveEdits.includes(name)).map(name => [name, { spec: 'string' }])),
  edit: { subcommands: interactiveEdits, inputStdin: 'json' },
  ...Object.fromEntries(privateInputCommands.map(name => [name, { inputStdin: 'json' }])),
  'read-presentation-outline': { spec: 'string' },
  'read-presentation-text': { spec: 'string' },
  'list-drive-folder': { spec: 'string' },
  'fetch-drive-file': { spec: 'string' },
  'read-drive-profile': {},
  'read-office-import-mode': {},
  'list-shared-drives': { spec: 'string?' },
});

const noInput = new Set(['commands', 'guides', 'doctor', 'show-login', 'open-manual', 'ready', 'status', 'wait', 'close', 'disconnect',
  'open-home', 'navigate', 'screenshot', 'read-text', 'scroll', 'inspect-file', 'find-document-text', 'read-sheet-range', 'find-sheet-rows', 'search-sheet-rows',
  'get-document', 'read-document', 'export-file', 'verify-drive-share', 'download-attachment', 'select-sheet', 'read-document-outline', 'read-document-section', 'read-sheet-formulas',
  'open-sheet-import', 'show-document-tabs', 'read-presentation', 'read-drive-folder', 'export-slide-thumbnail',
  'download-drive-original', 'read-file-comments', 'list-file-revisions', 'select-file-revision', 'read-drive-metadata', 'remove-public-link-access', 'prepare-delete-file',
  'list-drive-file-versions', 'fetch-drive-file-version',
  'read-drive-profile', 'read-office-import-mode', 'list-shared-drives', 'read-sheet-cells', 'read-workbook-structure', 'read-workbook-format-rules', 'read-workbook-charts',
  ...driveRowCommands, ...driveCollectionCommands]);
const fixedErrors = new Set([
  'EDITORS_COMMAND_INVALID', 'EDITORS_TARGET_INVALID', 'EDITORS_TARGET_UNVERIFIED', 'EDITORS_TARGET_AMBIGUOUS',
  'EDITORS_SPEC_INVALID', 'EDITORS_RANGE_INVALID', 'EDITORS_CSV_INVALID', 'EDITORS_EXPORT_UNVERIFIED',
  'EDITORS_HOST_REQUIRED', 'EDITORS_HOST_UPGRADE_REQUIRED', 'EDITORS_RUNTIME_FAILED', 'EDITORS_DOCUMENT_BLOCKED',
  'EDITORS_BROWSER_UNAVAILABLE', 'EDITORS_SESSION_CHANGED', 'EDITORS_UI_UNSUPPORTED', 'EDITORS_FIND_UNVERIFIED',
  'EDITORS_FIND_MODE_UNVERIFIED', 'EDITORS_ACTION_UNKNOWN', 'EDITORS_RESULT_TOO_LARGE', 'EDITORS_EXPORT_UNAVAILABLE',
  'EDITORS_MOVE_BUDGET_EXHAUSTED',
  'EDITORS_FIRST_SHEET_HIDDEN',
  'EDITORS_OFFICE_EXPORT_INVALID', 'EDITORS_RANGE_MERGED',
  'EDITORS_MANUAL_INPUT_REQUIRED',
  'EDITORS_DOCUMENT_ACCESS_REQUIRED', 'EDITORS_GUEST_READ_ONLY',
]);
const failure = (code, outcome = 'not_dispatched', stage = 'preflight') => ({
  schemaVersion: 1, state: 'error', code, outcome, stage,
});

export function parseCommand(argv) {
  const [operation, ...tokens] = argv;
  if (operation === 'edit') {
    // Dispatch only an explicit action name. The host supplies the last
    // flag after verifying the signed marker and writes the JSON to stdin.
    if (tokens.length !== 2 || !interactiveEdits.includes(tokens[0]) || tokens[1] !== '--input-stdin') {
      throw new EditorFailure('EDITORS_COMMAND_INVALID');
    }
    return { operation: tokens[0], inputStdin: true };
  }
  if (privateInputCommands.includes(operation)) {
    if (tokens.length !== 1 || tokens[0] !== '--input-stdin') throw new EditorFailure('EDITORS_COMMAND_INVALID');
    return { operation, inputStdin: true };
  }
  if (!Object.hasOwn(commands, operation) || tokens.length % 2) throw new EditorFailure('EDITORS_COMMAND_INVALID');
  const allowed = commands[operation];
  const args = {};
  for (let i = 0; i < tokens.length; i += 2) {
    const key = tokens[i].startsWith('--') ? tokens[i].slice(2) : '';
    const raw = tokens[i + 1];
    if (!Object.hasOwn(allowed, key) || Object.hasOwn(args, key) || typeof raw !== 'string'
        || Buffer.byteLength(raw) > 16_384 || raw.includes('\0')) throw new EditorFailure('EDITORS_COMMAND_INVALID');
    const fieldKind = allowed[key];
    if (fieldKind.startsWith('integer')) {
      if (!/^-?\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw))) throw new EditorFailure('EDITORS_COMMAND_INVALID');
      args[key] = Number(raw);
    } else args[key] = raw;
  }
  if (Object.entries(allowed).some(([key, type]) => !type.endsWith('?') && !Object.hasOwn(args, key))) {
    throw new EditorFailure('EDITORS_COMMAND_INVALID');
  }
  // The host validates its own observation and control limits. Keeping a
  // second set here preempted the native diagnostic when those limits differ.
  if (operation === 'open-home') {
    if (!Object.hasOwn(startPages, args.editor)) throw new EditorFailure('EDITORS_COMMAND_INVALID');
    if (!Object.hasOwn(args, 'query')) {
      return { operation, browserOperation: 'navigate', args: { url: startPages[args.editor] } };
    }
    if (args.editor !== 'drive' || !args.query.isWellFormed() || !args.query.trim()) {
      throw new EditorFailure('EDITORS_COMMAND_INVALID');
    }
    // Use the ordinary Drive results page. Search syntax belongs to Google,
    // while URL encoding prevents a query from changing the route/account.
    const search = new URL('/drive/search', startPages.drive);
    search.searchParams.set('q', args.query);
    return { operation, browserOperation: 'navigate', args: { url: search.href } };
  }
  if (operation === 'navigate') {
    // Keep canonical links for supported editors and folders, and pass other
    // page URLs to Chromium. Editor workflows still resolve exact files.
    let url = args.url;
    try {
      const link = editorLink(url);
      url = link.navigationUrl ?? link.url;
    }
    catch (error) {
      if (!(error instanceof EditorFailure) || error.code !== 'EDITORS_TARGET_INVALID') throw error;
    }
    return { operation, browserOperation: operation, args: { url } };
  }
  if (operation === 'setup') return { operation, browserOperation: operation, args: { url: signIn.href } };
  if (operation === 'open-manual') {
    // The existing human handoff owns the visible window and the protected
    // account profile. It opens the reviewed resource URL without replaying
    // any application command or changing the browser identity.
    const link = args.url === startPages.drive ? { url: startPages.drive } : editorLink(args.url);
    return { operation, browserOperation: 'setup', args: { url: link.navigationUrl ?? link.url } };
  }
  if (operation === 'upload-file') {
    const { file, ...control } = args;
    if (!isAbsolute(file) || file.length > 4096) throw new EditorFailure('EDITORS_COMMAND_INVALID');
    return { operation, browserOperation: 'upload-files', args: { ...control, files: [file] } };
  }
  if (operation === 'read-presentation-outline' || operation === 'read-presentation-text') {
    return { operation: 'read-presentation-structure', spec: parseWorkflow(operation, args.spec) };
  }
  if (operation === 'list-drive-folder') {
    return { operation: 'list-drive-folder-page', spec: parseWorkflow(operation, args.spec) };
  }
  if (operation === 'fetch-drive-file') return parseDriveFetch(args.spec);
  // The connector asks for every accessible drive without arguments.
  // An explicit --spec still requests a page in one catalogue, including
  // --spec '{}' for the first visible page. Its cursor never spans views.
  if (operation === 'list-shared-drives' && args.spec === undefined) {
    return { operation, spec: { ...parseWorkflow(operation, '{}'), allCatalogues: true } };
  }
  if (workflowCommands.includes(operation)) return { operation, spec: parseWorkflow(operation, args.spec ?? '{}') };
  return { operation, browserOperation: operation, args };
}

export async function runEditors(argv, env = process.env, stdin = process.stdin) {
  // New skill / new namespace: never search other providers' profiles.
  if (argv.length === 1 && argv[0] === '__trelio_accounts_import') return { schemaVersion: 1, accounts: [] };
  let operation, dispatched = false;
  try {
    const parsed = parseCommand(argv);
    operation = parsed.operation;
    if (operation === 'commands') return { schemaVersion: 1, commands };
    if (operation === 'doctor') return { schemaVersion: 1, skillVersion: SKILL_VERSION,
      minimumHostVersion: MINIMUM_HOST_VERSION, connection: 'not_checked', browser: 'not_checked' };
    if (operation === 'guides') {
      const guides = await Promise.all(['workflow.md', 'visual-editing.md', 'drive-deletion.md'].map(async name => {
        const path = await realpath(fileURLToPath(new URL(`./instruction-guides/${name}`, import.meta.url)));
        const source = await readFile(path);
        return { path, sizeBytes: source.length, sha256: createHash('sha256').update(source).digest('hex') };
      }));
      return { schemaVersion: 1, requiredBeforeWork: 'all_in_order', guides };
    }
    const guest = env.TRELIO_SKILL_VISUAL_GUEST_PROFILE === '1';
    // A guest only follows verified read workflows and can close its own
    // session. The folder workflow can dismiss Drive's welcome banner. Raw
    // browser input, login and file creation remain account-only.
    if (guest && !directDocumentReads.includes(operation) && operation !== 'close') {
      throw new EditorFailure('EDITORS_GUEST_READ_ONLY');
    }
    let adapter;
    try { adapter = new URL(env.TRELIO_VISUAL_SESSION_MODULE_URL); } catch { throw new EditorFailure('EDITORS_HOST_REQUIRED'); }
    if (env.TRELIO_SKILL_ID !== SKILL_ID || adapter.protocol !== 'file:') throw new EditorFailure('EDITORS_HOST_REQUIRED');
    const host = await import(adapter.href);
    if (host.VISUAL_PRESENTATION_API !== 'trelio.visual-presentation/v1'
        || host.VISUAL_SEMANTIC_CONTROLS_API !== 'trelio.visual-semantic-controls/v1'
        || host.VISUAL_FORM_CHECKS_API !== 'trelio.visual-form-checks/v1'
        || host.VISUAL_ATTACHMENT_REDIRECT_API !== 'trelio.visual-attachment-redirect/v1'
        || host.VISUAL_EMBEDDED_PICKER_API !== 'trelio.visual-embedded-picker/v1'
        || host.VISUAL_DOCUMENT_REFERENCE_API !== 'trelio.visual-document-reference/v2'
        || typeof host.runVisualSession !== 'function') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const originalAttachment = host.VISUAL_ATTACHMENT_FILE_API === 'trelio.visual-attachment-file/v1';
    const orderedItemsEnabled = host.VISUAL_ORDERED_ITEMS_API === 'trelio.visual-ordered-items/v1';
    const filmstripScroll = orderedItemsEnabled && host.VISUAL_SCROLLPORT_MATCH_API === 'trelio.visual-scrollport-match/v1';
    const numberedSlideFilmstrip = host.VISUAL_ORDERED_NUMBER_API === 'trelio.visual-ordered-number/v1';
    const slideSelectionMarker = orderedItemsEnabled
      && host.VISUAL_ORDERED_SELECTION_MARKER_API === 'trelio.visual-ordered-selection-marker/v1';
    const documentTree = host.VISUAL_ORDERED_DOCUMENT_TREE_API === 'trelio.visual-ordered-document-tree/v1';
    if ((parsed.spec?.allDocumentTabs || parsed.spec?.firstDocumentMode)
      && !documentTree) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if (operation === 'export-slide-thumbnail' && (parsed.spec.pngThumbnail !== undefined
      && host.VISUAL_PNG_THUMBNAIL_API !== 'trelio.visual-png-thumbnail/v1' || parsed.spec.svgThumbnail !== undefined
      && (!originalAttachment || host.VISUAL_SVG_THUMBNAIL_API !== 'trelio.visual-svg-thumbnail/v1'))) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (['batch-update-presentation', 'insert-presentation-slides'].includes(operation) && !orderedItemsEnabled
      || operation === 'read-presentation-structure' && (parsed.spec.slideId !== undefined || parsed.spec.includeSlideIds)
        && !orderedItemsEnabled) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'insert-presentation-slides' && host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((operation === 'read-sheet-range' && parsed.spec.renderOption === undefined
      || operation === 'read-sheet-cells' && parsed.spec.cellFields?.has('formattedValue')
      || ['find-sheet-rows', 'search-sheet-rows'].includes(operation))
        && host.VISUAL_INLINE_TEXT_API !== 'trelio.browser-inline-text/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const tablePaste = host.VISUAL_TABLE_PASTE_API === 'trelio.visual-table-paste/v1';
    if (parsed.inputStdin) {
      // These edits use the protected Sheets address field supported by the
      // same host generation as native table paste.
      if ((clipboardCommands.includes(operation) || sheetAddressCommands.includes(operation)) && !tablePaste) {
        throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
      }
      let input;
      try {
        const sessionModule = new URL(env.TRELIO_BROWSER_SESSION_MODULE_URL);
        if (sessionModule.protocol !== 'file:') throw new EditorFailure('EDITORS_HOST_REQUIRED');
        input = await (await import(sessionModule.href)).readSkillInput(stdin);
      } catch {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      parsed.spec = parseWorkflow(operation, JSON.stringify(input));
    }
    const embeddedText = !guest && host.VISUAL_EMBEDDED_TEXT_API === 'trelio.visual-embedded-text/v1';
    const embeddedInput = !guest && host.VISUAL_EMBEDDED_CONTROL_INPUT_API === 'trelio.visual-embedded-control-input/v1';
    const pdfFormDownload = originalAttachment && host.VISUAL_PDF_FORM_DOWNLOAD_API === 'trelio.visual-pdf-form-download/v1';
    const temporaryPdfFormDownload = pdfFormDownload
      && host.VISUAL_TEMPORARY_PDF_FORM_DOWNLOAD_API === 'trelio.visual-temporary-pdf-form-download/v1';
    // The Drive preparation hop needs ordinary navigation to its authenticated
    // download origin. Guests keep their restricted navigation and use native
    // export receipts without that account-only preparation.
    const preparedAttachment = !guest && originalAttachment
      && host.VISUAL_PREPARED_ATTACHMENT_API === 'trelio.visual-prepared-attachment/v1';
    const revisionHistory = !guest && host.VISUAL_LIST_FIELDS_API === 'trelio.visual-list-fields/v1';
    const driveRootPicker = !guest && host.VISUAL_EMBEDDED_BUTTON_API === 'trelio.visual-embedded-button/v1';
    const baseFields = tablePaste ? fieldCheckPolicy
      : { origins: fieldCheckPolicy.origins, labels: fieldCheckPolicy.labels.filter(label => label !== 'Sheet address') };
    // Keep old hosts and guest sessions on their existing field policy.
    const businessFields = embeddedInput ? { ...baseFields, labels: [...baseFields.labels, ...pickerFieldLabels] } : baseFields;
    if (!embeddedText && (parsed.spec?.paragraphStyleFields
      || parsed.spec?.searchMimeType && parsed.spec.searchMimeType !== 'application/vnd.google-apps.folder'
      || operation === 'read-drive-metadata' && !['access', 'general_access', 'trash'].includes(parsed.spec.view))) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((operation === 'select-file-revision' || operation === 'list-file-revisions' && parsed.spec.kind !== undefined
      && parsed.spec.kind !== 'drive-file') && !revisionHistory) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'copy-file-revision' && (!driveRootPicker || !revisionHistory)) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    // The policy stays the same for every command in one signed owner session.
    // Drive uses the same read-only properties frame on exact viewer and
    // folder routes. Search results and the account home get no panel grant.
    const driveMovePicker = embeddedInput && host.VISUAL_EMBEDDED_ITEM_ACTION_API === 'trelio.visual-embedded-item-action/v1';
    const sessionReferences = referenceRoutes.map(route => {
      if (route.origin === 'https://docs.google.com' && route.suffix === '/edit') {
        route = { ...route, ...(revisionHistory && { listFields: editorRevisionFields }),
          ...(driveRootPicker && { embeddedButtons: driveCopyFolderButtons }) };
      }
      if (pdfFormDownload && route.origin === 'https://docs.google.com' && route.prefix === '/spreadsheets/d/') {
        route = { ...route, pdfForm: { pathSuffix: '/pdf', redirectPathPrefix: '/pdf/', redirectDomain: 'googleusercontent.com' } };
      }
      if (orderedItemsEnabled && route.prefix === '/presentation/d/') return { ...route,
        orderedItems: { ...presentationOrderedItems,
          ...(slideSelectionMarker && { selectionMarkerPath: [{ className: 'punch-filmstrip-thumbnail-drag-overlay' }] }),
          ...(numberedSlideFilmstrip && { orderByNumber: true }) } };
      if (documentTree && route.prefix === '/document/d/') return { ...route, orderedItems: documentOrderedItems };
      if (embeddedText && route.origin === 'https://drive.google.com' && (route.suffix === '/view' || route.prefix.endsWith('/folders/'))) {
        return { ...route, readPanelPaths: [drivePropertiesPath],
          ...(driveMovePicker && route.suffix === '/view' ? { controlPanelPaths: [driveMovePickerPath], inputPanelPaths: [driveMovePickerPath],
            embeddedItemActions: [driveMoveItemAction] } : {}) };
      }
      if (embeddedInput && route.prefix === '/spreadsheets/d/') {
        return { ...route, controlPanelPaths: [sheetPickerPath], inputPanelPaths: [sheetPickerPath] };
      }
      return route;
    });
    const rowControls = host.VISUAL_ROW_CONTROLS_API === 'trelio.visual-row-controls/v1';
    const uploadsDriveFile = operation === 'upload-drive-file' || parsed.spec?.keepSourceFileType === true;
    if (['read-file-comments', 'bulk-update-file-comments'].includes(operation) && (host.VISUAL_LIST_ITEMS_API !== 'trelio.visual-list-items/v1'
      || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((operation === 'rename-file' && parsed.spec.kind === 'drive-file'
      || (uploadsDriveFile || operation === 'upload-drive-file-version') && parsed.spec.newTitle !== undefined)
      && host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1') throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if (operation === 'duplicate-sheet-in-new-spreadsheet' && (host.VISUAL_ALT_SHIFT_S_API !== 'trelio.visual-alt-shift-s/v1'
      || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1'
      || parsed.spec.newSheetName != null && host.VISUAL_FOCUSED_TEXTBOX_API !== 'trelio.visual-focused-textbox/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'batch-update-spreadsheet' && parsed.spec.steps.some(step => step.command === 'rename-sheet')
      && (host.VISUAL_ALT_SHIFT_S_API !== 'trelio.visual-alt-shift-s/v1'
        || host.VISUAL_FOCUSED_TEXTBOX_API !== 'trelio.visual-focused-textbox/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'batch-update-spreadsheet' && host.VISUAL_ALT_SHIFT_S_API !== 'trelio.visual-alt-shift-s/v1'
      && parsed.spec.steps.some(step => step.command === 'sheet-visibility' && step.spec.hidden)) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'copy-sheet-to-spreadsheet' && (host.VISUAL_ALT_SHIFT_S_API !== 'trelio.visual-alt-shift-s/v1'
      || parsed.spec.id !== parsed.spec.destination.id && (!embeddedInput
        || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1'))) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const captureCopyLink = !guest && host.VISUAL_COPIED_REFERENCE_API === 'trelio.visual-copied-reference/v1';
    const exactDriveRows = rowControls
      && host.VISUAL_ROW_VIEWPORT_API === 'trelio.visual-row-viewport/v1'
      && host.VISUAL_EXACT_PAGE_CONTROLS_API === 'trelio.visual-exact-page-controls/v1';
    const driveCollectionControls = exactDriveRows && captureCopyLink;
    const selectedControlMatch = host.VISUAL_SELECTED_CONTROL_MATCH_API === 'trelio.visual-selected-control-match/v1';
    if (parsed.spec?.searchMimeType && !selectedControlMatch) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if (parsed.spec?.inspectRow && (!selectedControlMatch
      || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((['trash-drive-file', 'prepare-delete-file', 'delete-file'].includes(operation)
      || operation === 'read-drive-metadata' && parsed.spec.view === 'trash') && (!exactDriveRows || !selectedControlMatch)) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const exactPageControls = host.VISUAL_EXACT_PAGE_CONTROLS_API === 'trelio.visual-exact-page-controls/v1';
    if (['read-drive-profile', 'read-office-import-mode'].includes(operation) && !exactPageControls) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    // At My Drive there is no folder ID. The same observation has to attest
    // the root page and the typed name before it can authorize the Save click.
    if (operation === 'create-drive-folder' && parsed.spec.collection
      && host.VISUAL_EXACT_PAGE_FIELDS_API !== 'trelio.visual-exact-page-fields/v1') throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if (operation === 'list-shared-drives' && (!rowControls
      || host.VISUAL_ROW_VIEWPORT_API !== 'trelio.visual-row-viewport/v1'
      || host.VISUAL_EXACT_PAGE_CONTROLS_API !== 'trelio.visual-exact-page-controls/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const driveDestination = parsed.spec?.destinationFolder;
    if (driveDestination && !driveCollectionControls) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if ((operation === 'move-drive-file' || driveDestination && !driveDestination.collection)
      && (!driveMovePicker || !embeddedText || !driveCollectionControls
      || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1')) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    if (operation === 'upload-drive-file-version' && driveDestination && !selectedControlMatch) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((driveCollectionCommands.includes(operation) || driveFileVersionCommands.includes(operation) && !parsed.spec?.folder)
      && !driveCollectionControls) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'export-file' && parsed.spec.format === 'md'
      && host.VISUAL_MARKDOWN_ATTACHMENT_API !== 'trelio.visual-markdown-attachment/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'export-file' && parsed.spec.format === 'tsv'
      && host.VISUAL_TSV_ATTACHMENT_API !== 'trelio.visual-tsv-attachment/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'export-file' && parsed.spec.format === 'epub'
      && host.VISUAL_EPUB_ATTACHMENT_API !== 'trelio.visual-epub-attachment/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (driveRowCommands.includes(operation) && (!rowControls || parsed.spec.collection && !exactDriveRows
      || operation === 'resolve-drive-folder-item' && (!captureCopyLink
        || parsed.spec.fileId && (!exactDriveRows || !selectedControlMatch)))) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'list-drive-folder-page' && (host.VISUAL_ROW_VIEWPORT_API !== 'trelio.visual-row-viewport/v1'
      || parsed.spec.includeLinks && !captureCopyLink)) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (parsed.spec?.includeDetails && host.VISUAL_ROW_DETAILS_API !== 'trelio.visual-row-details/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    // Trash uses the selected-ID control. Other folder flows use copied
    // links to establish the selected file's identity.
    if (operation !== 'trash-drive-file' && parsed.spec?.folder && (!rowControls || !captureCopyLink
      || host.VISUAL_ROW_VIEWPORT_API !== 'trelio.visual-row-viewport/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'download-drive-original' && !parsed.spec.readOriginalText && !originalAttachment) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'fetch-drive-file-version' && (!originalAttachment
      || !preparedAttachment
      || host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if ((operation === 'format-sheet-range' || operation === 'batch-update-spreadsheet'
      && parsed.spec.steps.some(step => ['format-sheet-range', 'align-sheet-range'].includes(step.command)))
      && host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1') {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const uploadsOriginal = uploadsDriveFile || operation === 'upload-drive-file-version';
    const convertsOffice = !uploadsDriveFile && ['import-office-file', 'convert-office-file'].includes(operation);
    if ((uploadsOriginal || operation === 'import-office-file') && (!rowControls || !captureCopyLink
      || host.VISUAL_FILE_UPLOAD_RECEIPT_API !== 'trelio.visual-file-upload-receipt/v1'
      || uploadsDriveFile && parsed.spec.collection && !driveCollectionControls
      || uploadsOriginal && !originalAttachment)) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    const temporaryOriginal = host.VISUAL_TEMPORARY_DOWNLOAD_API === 'trelio.visual-temporary-download/v2';
    if (uploadsOriginal && !temporaryOriginal) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    const temporaryDownloads = temporaryOriginal || host.VISUAL_TEMPORARY_DOWNLOAD_API === 'trelio.visual-temporary-download/v1';
    if (parsed.spec?.inlineBase64 && (operation === 'download-drive-original' ? !temporaryOriginal : !temporaryDownloads)) {
      // Inline fetch consumes a private temporary download. Never fall back
      // to creating a retained attachment just to produce encoded text.
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (operation === 'copy-file' && parsed.spec.kind === 'drive-file' && (!driveCollectionControls || !selectedControlMatch
      || !temporaryOriginal || !originalAttachment || parsed.spec.newTitle != null
      && host.VISUAL_LABELLED_BUTTON_API !== 'trelio.visual-labelled-button/v1')) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    }
    if (convertsOffice && (!driveCollectionControls || !embeddedText || parsed.spec.collection && !selectedControlMatch)) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    const perform = (op, args) => host.runVisualSession({ origins, presentation: 'hidden', observationMode: 'text',
      semanticControls: true, fieldCheckPolicy: businessFields, referenceRoutes: sessionReferences, attachmentDownloads: true,
      attachmentRedirectDomains: ['googleusercontent.com'], fileUploads: !guest, fileUploadPickerPaths: guest ? [] : ['/picker'],
      ...(captureCopyLink ? { captureCopyLink } : {}),
      ...(originalAttachment ? { attachmentFilePolicy: { origins: [], ...(preparedAttachment && {
        preparation: { sourceOrigin: 'https://drive.google.com', origin: 'https://drive.usercontent.google.com', path: '/auth_warmup' },
      }) } } : {}),
      ...(guest ? { externalNavigation: false } : tablePaste ? { tablePaste: true } : {}),
      operation: op, args, env });
    dispatched = true;
    if (operation === 'setup') return await setupDriveAccount(perform, parsed.args, exactPageControls);
    if (parsed.spec) {
      const labelledButton = host.VISUAL_LABELLED_BUTTON_API === 'trelio.visual-labelled-button/v1';
      const driveFolderDetails = rowControls && labelledButton;
      const controlMatchEnabled = host.VISUAL_CONTROL_MATCH_API === 'trelio.visual-control-match/v1';
      // Stop starting compound effects while the signed browser lease still
      // leaves time to verify the last click and return its progress receipt.
      const browserDeadline = Number(env.TRELIO_BROWSER_SESSION_DEADLINE_AT);
      const readbackReserve = 60_000;
      const moveDispatchDeadline = Number.isSafeInteger(browserDeadline) && browserDeadline > 0
        ? performance.now() + (browserDeadline - Date.now()) - readbackReserve : Infinity;
      const result = await executeWorkflow(operation, parsed.spec, perform, {
        driveCollectionControls, driveFolderDetails, labelledButton, temporaryDownloads, pdfFormDownload,
        temporaryPdfFormDownload,
        preparedAttachment, internalDriveText: temporaryOriginal && originalAttachment,
        controlMatchEnabled, selectedControlMatch, orderedItemsEnabled, documentTree, driveRootPicker, revisionHistory, filmstripScroll,
        nativeSheetMenu: host.VISUAL_ALT_SHIFT_S_API === 'trelio.visual-alt-shift-s/v1',
        moveDispatchDeadline, slideSelectionMarker,
      });
      if (['trelio.browser-file/v1', 'trelio.browser-png-file/v1', 'trelio.visual-browser/v1'].includes(result.kind)) return result;
      return { schemaVersion: 1, state: 'ready', ...result };
    }
    const result = await perform(parsed.browserOperation, parsed.args);
    if (result?.state === 'error' && !noInput.has(operation) && !['invalid_input', 'stale_frame'].includes(result.reason)) {
      return { ...failure('EDITORS_ACTION_UNKNOWN', 'unknown', 'request'),
        browser: browserFailure(parsed.browserOperation, result) };
    }
    return result;
  } catch (error) {
    const code = fixedErrors.has(error?.message) ? error.message : 'EDITORS_RUNTIME_FAILED';
    // Workflow failures keep their explicit dispatch boundary. Unexpected
    // errors never expose a URL, cell contents, file paths or provider stack.
    if (error instanceof EditorFailure) return { ...failure(code, error.outcome, error.stage),
      ...(typeof error.convertUploads === 'boolean' ? { convertUploads: error.convertUploads } : {}),
      ...(error.range ? { range: error.range } : {}), ...(error.reference ? { reference: error.reference } : {}),
      ...(error.browser ? { browser: error.browser } : {}), ...(error.copy ? { copy: error.copy } : {}),
      ...(error.batch ? { batch: error.batch } : {}) };
    return skillFailure(failure(code, dispatched && !noInput.has(operation) ? 'unknown' : 'not_dispatched', dispatched ? 'request' : 'preflight'), error);
  }
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  const result = await runEditors(process.argv.slice(2));
  process.stdout.write(JSON.stringify(result.state === 'error' ? skillFailure(result) : result) + '\n');
  if (result.state === 'error') process.exitCode = 1;
}
