import { MAX_RETURNED_CELLS, MAX_TEXT_EXPORT_BYTES, lettersForColumn, parseRange, parseValueRange, projectOpenRange, readExportBytes, readTextExport, sliceCsv, visitCsvCells,
  wholeSheetValueRange } from './editor-data.mjs';
import { lastExportedSheetRow, selectExportedFormulas, selectExportedHeadings, selectExportedSlideText } from './office-export.mjs';
import { exportedDocumentFootnotes, exportedDocumentHeadersFooters, exportedDocumentParagraphStyleReader, exportedDocumentSections,
  exportedDocumentStructure, exportedDocumentTextRuns, originalDocxBodyText, originalPptxSlideText, originalXlsxCellText,
  exportedDocumentParagraphPrefix, exportedParagraphMarkStyle, exportedPlainDocumentLayout, exportedPlainDocumentParagraphs, exportedPresentationPageSize,
  exportedPresentationSlideCount, exportedPresentationStructure,
  exportedBlankSlideLayouts, exportedDefaultInsertionLayout, exportedSlideCopyEvidenceInOrder, exportedPresentationPages,
  exportedSlidePropertiesInOrder, exportedSlideSkipStates,
  exportedSheetCells, exportedSheetCellRanges, exportedWorkbookMetadata,
  exportedWorkbookCharts, exportedWorkbookFormatRules, exportedWorkbookNamedRanges, exportedWorkbookTabOrder } from './office-structures.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { MAX_XLSX_COLUMN, MAX_XLSX_ROW, translateFormulaAfterColumnInsertion, translateFormulaAfterDimensionDeletion, translateFormulaAfterRowInsertion,
  translateFormulaAfterSheetRename } from './xlsx-formula-translation.mjs';
import { basename, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const EDITORS = 'https://docs.google.com';
const DRIVE = 'https://drive.google.com';
const myDrive = DRIVE + '/drive/my-drive';
const driveTrash = DRIVE + '/drive/trash';
const driveSettings = DRIVE + '/drive/settings';
const officeImport = Object.freeze({
  docx: { kind: 'document', mode: 'native_google_docs', idField: 'documentId', urlField: 'document_url',
    mimeType: 'application/vnd.google-apps.document', extensions: /\.(?:docx?|odt|rtf|html?|txt)$/iu,
    convert: ['Save as Google Docs', 'Сохранить как документ Google'], types: ['Google Docs', 'Google Документы'] },
  xlsx: { kind: 'spreadsheets', mode: 'native_google_sheets', idField: 'spreadsheetId', urlField: 'spreadsheet_url',
    mimeType: 'application/vnd.google-apps.spreadsheet', extensions: /\.(?:xlsx?|ods|csv|tsv)$/iu,
    convert: ['Save as Google Sheets', 'Сохранить как таблицу Google'], types: ['Google Sheets', 'Google Таблицы'] },
  pptx: { kind: 'presentation', mode: 'native_google_slides', idField: 'presentationId', urlField: 'presentation_url',
    mimeType: 'application/vnd.google-apps.presentation', extensions: /\.(?:pptx?|odp)$/iu,
    convert: ['Save as Google Slides', 'Сохранить как презентацию Google'], types: ['Google Slides', 'Google Презентации'] },
});
const officeFormat = name => /\.(docx|xlsx|pptx)$/iu.exec(name)?.[1]?.toLowerCase();
export const drivePropertiesPath = '/odp/embed';
export const driveMovePickerPath = '/picker/minpick/main';
export const driveMoveLabels = Object.freeze(['Переместить', 'Move']);
export const sheetPickerPath = '/picker';
const UI = Object.freeze({
  edit: ['Edit', 'Правка'],
  insert: ['Insert', 'Вставка'],
  insertRows: ['Rows', 'Строки'],
  insertColumns: ['Columns', 'Столбцы'],
  findReplace: ['Find and replace', 'Найти и заменить'],
  find: ['Find', 'Найти'],
  replacement: ['Replace with', 'Заменить на'],
  replace: ['Replace', 'Заменить'],
  replaceAll: ['Replace all', 'Заменить все'],
  close: ['Close', 'Закрыть', 'Done', 'Готово'],
  matchCase: ['Match case', 'Учитывать регистр'],
  regex: ['Match using regular expressions', 'Использовать регулярные выражения'],
  accents: ['Ignore diacritics', 'Игнорировать диакритические знаки'],
  file: ['File', 'Файл'],
  download: ['Download', 'Скачать'],
  rename: ['Rename', 'Переименовать'],
  confirmRename: ['OK', 'ОК'],
  cancelRename: ['Cancel', 'Отмена'],
  addSheet: ['Add sheet', 'Добавить лист'],
  allSheets: ['All sheets', 'Все листы'],
  sheetNameBox: ['Sheet address'],
  sheetAppendRowCount: ['Number of rows to add', 'Количество новых строк'],
  importSheet: ['Import', 'Импортировать'],
  showDocumentTabs: ['Show tabs and outlines', 'Показать вкладки и их структуру'],
  hideDocumentTabs: ['Hide tabs and outlines', 'Скрыть вкладки и их структуру'],
  driveNew: ['New', 'Создать'],
  driveCreateFolder: ['Create', 'Создать'],
  driveFolderName: ['New folder', 'Новая папка'],
  driveList: ['List', 'Список'],
  hiddenSharedDrives: ['Hidden shared drives', 'Скрытые общие диски'],
  driveCopyLink: ['Copy link', 'Копировать ссылку'],
  driveProperties: ['File details', 'Details', 'Свойства'],
  driveUploadFile: ['File upload', 'Загрузить файл'],
  driveConvertUploads: ['Convert uploads to Google Docs editor format',
    'Convert uploaded files to Google Docs editor format',
    'Преобразовывать загруженные файлы в формат для редактора Google Документов'],
  driveKeepBoth: ['Keep both files', 'Keep both', 'Сохранить оба файла'],
  driveUploadConfirm: ['Upload', 'Загрузить'],
  copy: ['Make a copy', 'Создать копию'],
  copySheet: ['Copy to', 'Копировать в'],
  newSheetBook: ['New spreadsheet', 'Новая таблица'],
  existingSheetBook: ['Existing spreadsheet', 'Существующая таблица'],
  duplicateSheet: ['Duplicate', 'Создать копию'],
  pickerSearch: ['Search in Drive or paste URL', 'Search Drive or paste URL', 'Выполните поиск на Диске или вставьте URL'],
  pickerInsert: ['Insert', 'Insert 1 item', 'Вставить', 'Вставить 1 объект'],
  openCopiedSheet: ['Open', 'Открыть'],
  copyPresentation: ['Entire presentation', 'Вся презентация'],
  copyName: ['Name', 'Название'],
  copyShares: ['Share it with the same people', 'Скопировать настройки доступа'],
  copyComments: ['Copy comments and suggestions', 'Copy comments', 'Скопировать комментарии и предложенные исправления', 'Скопировать комментарии'],
  comment: ['Comment', 'Комментарий'],
  addComment: ['Add comment', 'Добавить комментарий'],
});

// Runtime only understands exact markers on visible controls. The menu
// meanings and their identifiers belong to the Google Editors skill.
const editorMenuMarkers = Object.freeze({
  file: { role: 'menuitem', id: 'docs-file-menu' },
  edit: { role: 'menuitem', id: 'docs-edit-menu' },
  insert: { role: 'menuitem', id: 'docs-insert-menu' },
  insertColumns: { role: 'menuitem', descendantClass: 'docs-icon-editors-ia-vertical-columns' },
  download: { role: 'menuitem', descendantClass: 'docs-icon-editors-ia-download' },
});

export const fieldCheckPolicy = {
  origins: [EDITORS, DRIVE],
  labels: [...UI.find, ...UI.replacement, ...UI.rename, ...UI.copyName, ...UI.sheetNameBox, ...UI.sheetAppendRowCount,
    ...UI.driveFolderName, ...UI.comment],
  adjacentTextboxes: [{ origin: EDITORS, label: UI.sheetNameBox[0], buttonLabels: [
    // Both English labels identify the same menu next to the address input.
    // The host still checks exact text, geometry and uniqueness.
    'Name box menu button. Choose a menu item to navigate to its named range.',
    'Name box menu button. Select one of the menu items to navigate to its corresponding named range.',
    'Кнопка меню для поля названия. Выберите один из пунктов меню, чтобы перейти к соответствующему именованному диапазону.',
  ] }],
};
export const pickerFieldLabels = Object.freeze(UI.pickerSearch);
const downloadFormats = {
  csv: { kind: 'spreadsheets', mime: 'text/csv', label: /(?:CSV|запятыми)/iu, query: ['Comma', 'Формат'] },
  tsv: { kind: 'spreadsheets', mime: 'text/tab-separated-values', label: /(?:TSV|табуляци)/iu,
    query: [['Tab', 'current sheet'], ['Формат', 'текущий лист', 'табуляци']] },
  xlsx: { kind: 'spreadsheets', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', label: /XLSX/iu, query: ['Microsoft', 'Microsoft'] },
  txt: { kinds: ['document', 'presentation'], mime: 'text/plain', label: /(?:TXT|plaintext)/iu,
    query: ['Plain', ['Текст в формате', 'Обычный текст']] },
  md: { kind: 'document', mime: 'text/markdown', label: /(?:Markdown|\(\.?md\))/iu, query: ['.md', '.md'] },
  // The text style name groups TXT and RTF in Russian, where the shortcut
  // breaks the RTF token into separate rendered text fragments.
  rtf: { kind: 'document', mime: 'application/rtf', label: /RTF/iu, query: ['Rich', 'Текст в формате'] },
  // Either fragment finds an EPUB token split by a marked shortcut letter.
  // The format matcher still checks the entire token without whitespace.
  epub: { kind: 'document', mime: 'application/epub+zip', label: /EPUB/iu,
    query: [['EPUB', 'PUB', 'EPU', 'Publication'], ['EPUB', 'PUB', 'EPU', 'Публикация', 'Формат']] },
  pptx: { kind: 'presentation', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    label: /PPTX/iu, query: ['Microsoft', 'Microsoft'] },
  slide_png: { kind: 'presentation', mime: 'image/png', label: /PNG/iu, query: ['current slide', 'текущий слайд'] },
  slide_svg: { kind: 'presentation', mime: 'image/svg+xml', label: /SVG/iu, query: ['current slide', 'текущий слайд'] },
  docx: { kind: 'document', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', label: /DOCX/iu, query: ['Microsoft', 'Microsoft'] },
  // Match the native format token. Docs can show (ODT) without a dot.
  odt: { kind: 'document', mime: 'application/vnd.oasis.opendocument.text', label: /\(\.?odt\)/iu, query: ['ODT', 'ODT'] },
  ods: { kind: 'spreadsheets', mime: 'application/vnd.oasis.opendocument.spreadsheet', label: /\(\.ods\)/iu, query: ['.ods', '.ods'] },
  odp: { kind: 'presentation', mime: 'application/vnd.oasis.opendocument.presentation', label: /\(\.odp\)/iu, query: ['.odp', '.odp'] },
  // The download menu returns a ZIP with its HTML and assets. A link to an
  // ordinary HTML page cannot stand in for the archive's file receipt.
  zip: { kinds: ['document', 'spreadsheets'], mime: 'application/zip',
    label: /HTML.*ZIP/iu, query: [['HTML', 'ZIP'], ['HTML', 'ZIP']] },
  pdf: { kinds: ['document', 'presentation', 'spreadsheets'], mime: 'application/pdf', label: /PDF/iu, query: ['Document', 'Документ'] },
};

const sheetPdfPapers = ['A3', 'A4', 'A5', 'letter', 'legal', 'tabloid'];
const sheetPdfOrientations = ['portrait', 'landscape'];
const nativeFileId = /^[A-Za-z0-9_-]{12,180}$/u;
const nativeDocumentTabId = /^t\.[A-Za-z0-9_-]{1,80}$/u;

export class EditorFailure extends Error {
  constructor(code, stage = 'preflight', outcome = 'not_dispatched', browser) {
    super(code);
    this.code = code;
    this.stage = stage;
    this.outcome = outcome;
    this.browser = browser;
  }
}

// Only a recognized Google sign-in page can start a new login window for a
// saved account. Other manual-input failures can describe an editor dialog.
class GoogleSignInRequired extends EditorFailure {}

export function browserFailure(operation, result) {
  // The host validates visual statuses and diagnostic enums before returning
  // them. Project only those structural fields: browser results can also carry
  // account/session identifiers, URLs, file paths and rendered content.
  const source = result?.attachmentDiagnostic ?? result?.documentDiagnostic ?? result?.diagnostic;
  const detail = {};
  for (const field of ['stage', 'code', 'causeCode', 'frame', 'resolution', 'failure', 'networkError']) {
    if (source?.[field] !== undefined) detail[field] = source[field];
  }
  const httpStatus = result?.httpStatus ?? source?.httpStatus;
  return {
    operation,
    reason: result?.reason && result.reason !== 'none' ? result.reason : result?.state ?? 'unknown',
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(Object.keys(detail).length ? { detail } : {}),
  };
}

// Normalize Google's editor/viewer links to the reference the browser can
// attest. The selected browser profile owns identity, so /u/N is presentation
// syntax and never overrides the selected account.
export function editorLink(value, requiredKind) {
  let url;
  try { url = new URL(value); } catch { throw new EditorFailure('EDITORS_TARGET_INVALID'); }
  // Drive folders and editor files share the native verified-reference
  // protocol. Account-index segments never choose a profile.
  const folder = /^\/drive(?:\/u\/\d+)?\/folders\/([A-Za-z0-9_-]{12,180})\/?$/u.exec(url.pathname);
  const editor = /^\/(document|spreadsheets|presentation)(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{12,180})(?:\/(?:edit|view|preview))?\/?$/u.exec(url.pathname);
  const file = /^\/file(?:\/u\/\d+)?\/d\/([A-Za-z0-9_-]{12,180})(?:\/(?:view|preview|edit))?\/?$/u.exec(url.pathname);
  const match = url.origin === DRIVE && folder ? [folder[0], 'drive-folder', folder[1]]
    : url.origin === DRIVE && file ? [file[0], 'drive-file', file[1]]
    : url.origin === EDITORS ? editor : null;
  if (url.username || url.password || !match || requiredKind && match[1] !== requiredKind) {
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  const [kind, id] = match.slice(1);
  const uiKey = { document: 'tab', spreadsheets: 'gid' }[kind];
  // Only the file and its tab identify our target. Ignore account and
  // tracking fields, and reject conflicting selectors for the same file.
  const resourceKey = url.searchParams.get('resourcekey');
  const fragment = new URLSearchParams(url.hash.slice(1));
  const selectors = new Set(uiKey ? [...url.searchParams.getAll(uiKey), ...fragment.getAll(uiKey)] : []);
  if (selectors.size > 1) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const [tab] = selectors;
  url.pathname = kind === 'drive-folder' ? `/drive/folders/${id}`
    : kind === 'drive-file' ? `/file/d/${id}/view` : `/${kind}/d/${id}/edit`;
  url.search = '';
  url.hash = '';
  if (kind === 'document') {
    if (tab !== undefined && !nativeDocumentTabId.test(tab)) throw new EditorFailure('EDITORS_TARGET_INVALID');
    if (tab !== undefined) url.searchParams.set('tab', tab);
  } else if (tab !== undefined) {
    if (!/^\d{1,14}$/u.test(tab)) throw new EditorFailure('EDITORS_TARGET_INVALID');
    url.hash = 'gid=' + tab;
  }
  // A Drive resource key can enable the original shared link. Keep it and
  // in-file positions for navigation only, outside the identity/read-back.
  const navigation = new URL(url);
  if (resourceKey) navigation.searchParams.set('resourcekey', resourceKey);
  const location = { document: ['heading', 'bookmark'], spreadsheets: ['range'], presentation: ['slide'] }[kind] ?? [];
  // Whole-deck actions keep the slide anchor for navigation. Workflows that
  // select one exact slide pin it separately in slideReference.
  const position = new URLSearchParams(navigation.hash.slice(1));
  for (const key of location) {
    if (fragment.has(key)) position.set(key, fragment.get(key));
  }
  navigation.hash = position.toString();
  return { kind, id, url: url.href, ...(navigation.href !== url.href ? { navigationUrl: navigation.href } : {}) };
}

function driveMetadataSpec(link, title) {
  const options = title === undefined ? {} : { title };
  if (link.kind === 'drive-file' || link.kind === 'drive-folder') return { ...link, ...options };
  // The viewer displays properties of the whole editor file. Keep only the
  // resource key for navigation and give the caller a canonical file link.
  const original = new URL(link.url), viewer = new URL(`${DRIVE}/file/d/${link.id}/view`);
  const resourceKey = new URL(link.navigationUrl ?? link.url).searchParams.get('resourcekey');
  if (resourceKey) viewer.searchParams.set('resourcekey', resourceKey);
  original.search = '';
  original.hash = '';
  return { ...editorLink(viewer.href, 'drive-file'), ...options, metadataTarget: { kind: link.kind, url: original.href } };
}

const driveMetadataFields = ['id', 'name', 'webViewLink', 'size', 'mimeType', 'parents', 'trashed'];

const nativeDriveMimeByType = new Map([
  ...Object.values(officeImport).flatMap(({ types, mimeType }) => types.map(label => [label, mimeType])),
  ...['Google Drive folder', 'Папка на Google Диске'].map(label => [label, 'application/vnd.google-apps.folder']),
  ['PDF', 'application/pdf'],
]);

function nativeSlideAnchor(source) {
  const anchors = new URL(source).hash.slice(1);
  const values = new URLSearchParams(anchors).getAll('slide');
  const id = values[0]?.match(/^id\.([A-Za-z0-9_-]{1,120})$/u)?.[1];
  if (values.length > 1 || values.length === 1 && !id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return id;
}

function exactNativeSlide(source, presentationId, objectId) {
  const link = editorLink(source, 'presentation');
  const linkedSlide = nativeSlideAnchor(source);
  // Pin both native IDs. Keep any resource key in navigation only.
  if (presentationId != null && presentationId !== link.id || objectId !== undefined && linkedSlide && objectId !== linkedSlide) {
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  const slideId = objectId ?? linkedSlide;
  if (slideId === undefined) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const navigation = new URL(link.navigationUrl ?? link.url);
  navigation.hash = `slide=id.${slideId}`;
  return { ...link, navigationUrl: navigation.href, slideReference: `${link.url}#slide=id.${slideId}` };
}

const connectorPresentationSource = reference => nativeFileId.test(reference)
  ? `${EDITORS}/presentation/d/${reference}/edit` : reference;

function exactPresentationDeck(source, view, offset) {
  const link = editorLink(source, 'presentation');
  const anchor = nativeSlideAnchor(source);
  // Pin a link's selection without selecting only that slide in the export.
  return { ...link, view, includeSlideIds: true, ...(offset === undefined ? {} : { offset }),
    ...(anchor ? { slideReference: `${link.url}#slide=id.${anchor}` } : {}) };
}

const presentationBackgroundPath = 'slides.pageProperties.pageBackgroundFill';
const visiblePresentationFields = ['presentationId', 'title', 'pageSize.width.magnitude', 'pageSize.width.unit',
  'pageSize.height.magnitude', 'pageSize.height.unit', 'slides.objectId', 'slides.pageType', 'slides.slideProperties.isSkipped',
  ...['propertyState', 'solidFill.alpha', ...['red', 'green', 'blue'].map(channel => `solidFill.color.rgbColor.${channel}`)]
    .map(field => presentationBackgroundPath + '.' + field)];

function parseResponseFields(fields, visibleFields, { expandable = [], unsupportedCode = 'EDITORS_UI_UNSUPPORTED', writeMask = false } = {}) {
  // Google field masks accept grouped selectors. Partial responses also
  // accept slashes and redundant leaves, which are not needed for writes.
  // Resolve only the leaves the browser or a real export proves.
  if (typeof fields !== 'string' || !fields.trim()) throw new EditorFailure(unsupportedCode);
  const tokens = fields.match(/[A-Za-z][A-Za-z0-9]*|\S/gu);
  const selected = new Set();
  let index = 0;
  const invalidMask = () => { throw new EditorFailure('EDITORS_SPEC_INVALID'); };
  const field = () => {
    const name = tokens[index++];
    if (!name || !/^[A-Za-z][A-Za-z0-9]*$/u.test(name)) invalidMask();
    return name;
  };
  function select(prefix = '') {
    do {
      let path = prefix + field();
      while (tokens[index] === '.' || (!writeMask && tokens[index] === '/')) {
        index++;
        path += '.' + field();
      }
      const descendants = visibleFields.filter(leaf => leaf.startsWith(path + '.'));
      if (tokens[index] === '(') {
        if (!descendants.length) throw new EditorFailure(unsupportedCode);
        index++;
        select(path + '.');
        if (tokens[index++] !== ')') invalidMask();
      } else if (visibleFields.includes(path)) {
        if (writeMask && selected.has(path)) invalidMask();
        selected.add(path);
      } else if (descendants.length && expandable.some(field => path === field || path.startsWith(field + '.'))) {
        descendants.forEach(leaf => selected.add(leaf));
      } else throw new EditorFailure(unsupportedCode);
      if (tokens[index] !== ',') break;
      index++;
    } while (true);
  }
  select();
  if (index !== tokens.length) invalidMask();
  return [...selected];
}

function parsePresentationFields(fields) {
  return parseResponseFields(fields, visiblePresentationFields, { expandable: ['pageSize', presentationBackgroundPath] });
}

function parseConnectorPresentation({ presentation_id: id, presentation_url: url, fields, offset, ...extra }) {
  if (Object.keys(extra).length || id != null && (typeof id !== 'string' || !nativeFileId.test(id))
    || url != null && typeof url !== 'string' || fields != null && typeof fields !== 'string'
    || offset !== undefined && !batchIndex(offset)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const reference = url ?? id;
  if (reference == null) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const source = connectorPresentationSource(reference);
  // A URL by itself also names the tables command. The caller can select
  // the whole presentation explicitly with fields: null for that input.
  if (fields == null) {
    const deck = exactPresentationDeck(source, 'pages', offset);
    if (id != null && id !== deck.id) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return deck;
  }
  const presentationFields = parsePresentationFields(fields);
  const includeSlideIds = presentationFields.some(field => field.startsWith('slides.'));
  if (offset !== undefined && !includeSlideIds) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const link = includeSlideIds ? exactPresentationDeck(source, 'outline', offset) : editorLink(source, 'presentation');
  if (id != null && id !== link.id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return { ...link, presentationFields };
}

function connectorSlideTarget(presentationId, presentationUrl, slideId) {
  if (typeof slideId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/u.test(slideId)
    || presentationId != null && (typeof presentationId !== 'string' || !nativeFileId.test(presentationId))
    || presentationUrl != null && typeof presentationUrl !== 'string') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const reference = presentationUrl ?? presentationId;
  if (reference == null) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return exactNativeSlide(connectorPresentationSource(reference), presentationId, slideId);
}

const presentationReadViews = ['slides', 'outline', 'tables', 'elements', 'notes', 'properties', 'layout'];

function parseConnectorSlide(spec) {
  const { presentation_id: presentationId, presentation_url: presentationUrl, slide_object_id: slideId,
    view, offset, ...extra } = spec;
  if (Object.keys(extra).length || view !== undefined && !presentationReadViews.includes(view) && view !== 'page'
    || offset !== undefined && !batchIndex(offset)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  // The direct PPTX reader verifies the active slide, not a local slide
  // position or an identifier assigned to an object inside the archive.
  return { ...connectorSlideTarget(presentationId, presentationUrl, slideId), slideId,
    view: view ?? 'pages', ...(offset === undefined ? {} : { offset }) };
}

const slideThumbnailPixels = { SMALL: 200, MEDIUM: 800, LARGE: 1600 };

function parseSlideThumbnail(spec) {
  const legacy = Object.hasOwn(spec, 'url');
  const fields = legacy ? ['url', 'title', 'thumbnail_size'] : ['presentation_id', 'presentation_url', 'slide_object_id', 'thumbnail_size'];
  const { url, title, presentation_id: presentationId, presentation_url: presentationUrl,
    slide_object_id: objectId, thumbnail_size: size } = spec;
  if (Object.keys(spec).some(key => !fields.includes(key))
    || legacy && (typeof url !== 'string' || title !== undefined && typeof title !== 'string')
    || size !== undefined && !['SMALL', 'MEDIUM', 'LARGE'].includes(size)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const target = legacy ? exactNativeSlide(url) : connectorSlideTarget(presentationId, presentationUrl, objectId);
  // The legacy URL with no preset still returns Google's original PNG. The
  // connector shape defaults to MEDIUM. Render LARGE from the native vector
  // export so a lower-resolution PNG never substitutes for the detail.
  const preset = legacy && size === undefined ? undefined : size ?? 'MEDIUM';
  const thumbnail = preset === undefined ? {} : {
    [preset === 'LARGE' ? 'svgThumbnail' : 'pngThumbnail']: slideThumbnailPixels[preset],
  };
  return { ...target, ...(title !== undefined && { title }), ...thumbnail };
}

function copyFolderAddress(value) {
  return [myDrive, 'root'].includes(value) ? { kind: 'drive-folder', url: myDrive, collection: true }
    : editorLink(nativeFileId.test(value) ? DRIVE + '/drive/folders/' + value : value, 'drive-folder');
}

function assertExportKind(kind, format, layout, documentTabScope) {
  const rule = downloadFormats[format];
  if (!(rule.kinds ?? [rule.kind]).includes(kind) || layout != null && kind !== 'spreadsheets'
      || documentTabScope !== undefined && kind !== 'document') {
    throw new EditorFailure('EDITORS_SPEC_INVALID', 'export_target');
  }
}

function driveOrEditorLink(value) {
  let url;
  try { url = new URL(value); } catch { throw new EditorFailure('EDITORS_TARGET_INVALID'); }
  if (url.origin === DRIVE && url.pathname === '/open') {
    const ids = url.searchParams.getAll('id');
    if (ids.length !== 1 || !nativeFileId.test(ids[0])) throw new EditorFailure('EDITORS_TARGET_INVALID');
    url.pathname = '/file/d/' + ids[0] + '/view';
  }
  return editorLink(url.href);
}

function driveOpenTarget(id, link) {
  const open = new URL('/open', DRIVE);
  open.searchParams.set('id', id);
  const resourceKey = link && new URL(link.navigationUrl ?? link.url).searchParams.get('resourcekey');
  if (resourceKey) open.searchParams.set('resourcekey', resourceKey);
  return { id, url: open.href, openByDriveId: true };
}

function parseExportSpec({ url, id, format, mime_type: mimeType, title, print_layout: layout, documentTabScope, ...extra }) {
  if (Object.keys(extra).length || url == null && id == null
    || url != null && typeof url !== 'string'
    || id != null && (typeof id !== 'string' || !nativeFileId.test(id))
    || title !== undefined && typeof title !== 'string'
    || documentTabScope !== undefined && !['current', 'all'].includes(documentTabScope)) throw new EditorFailure('EDITORS_SPEC_INVALID');

  const requestedMime = typeof mimeType === 'string' ? mimeType.toLowerCase() : undefined;
  const mimeFormat = Object.keys(downloadFormats).find(candidate => !candidate.startsWith('slide_')
    && downloadFormats[candidate].mime === requestedMime);
  const selectedFormat = format ?? mimeFormat;
  if (typeof selectedFormat !== 'string' || selectedFormat.startsWith('slide_') || !Object.hasOwn(downloadFormats, selectedFormat)
    || mimeType !== undefined && mimeFormat !== selectedFormat) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (layout != null && (selectedFormat !== 'pdf' || typeof layout !== 'object' || Array.isArray(layout)
    || Object.keys(layout).length !== 2 || !sheetPdfPapers.includes(layout.paper_size)
    || !sheetPdfOrientations.includes(layout.orientation))) throw new EditorFailure('EDITORS_SPEC_INVALID');

  const options = { format: selectedFormat, ...(title !== undefined ? { title } : {}),
    ...(layout !== undefined ? { print_layout: layout } : {}),
    ...(documentTabScope !== undefined ? { documentTabScope } : {}),
    // File-level delimited export picks the first tab. The pre-existing
    // short CSV command still serves callers targeting the active tab.
    ...(requestedMime === 'text/csv' || selectedFormat === 'tsv' ? { firstSheet: true } : {}) };
  const link = url == null ? null : driveOrEditorLink(url);
  if (link?.kind === 'drive-folder' || link && id != null && link.id !== id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  if (link && link.kind !== 'drive-file') {
    assertExportKind(link.kind, selectedFormat, layout, documentTabScope);
    return { ...link, ...options };
  }

  // The format describes the output, not the type or identity of the source.
  // Let the selected account's Drive open the native editor for this ID.
  // A shortcut to any other ID still fails the normal browser identity check.
  return { ...options, ...driveOpenTarget(link?.id ?? id, link) };
}

const commentEditorAddresses = [
  ['document', 'document_id', 'document_url'],
  ['spreadsheets', 'spreadsheet_id', 'spreadsheet_url'],
  ['presentation', 'presentation_id', 'presentation_url'],
];
const connectorCommentPaging = ['page_size', 'page_token', 'include_deleted'];

function parseFileComments(input) {
  const typed = commentEditorAddresses.find(([, id, url]) => Object.hasOwn(input, id) || Object.hasOwn(input, url));
  // A file ID or URL alone is a complete connector request. The first
  // page must expose its continuation even if page_size was omitted.
  const connectorComments = Boolean(typed) || connectorCommentPaging.some(key => Object.hasOwn(input, key))
    || !['limit', 'cursor', 'title'].some(key => Object.hasOwn(input, key));
  let kind;
  if (typed) {
    const [expectedKind, idKey, urlKey] = typed;
    const { [idKey]: id, [urlKey]: url, ...pagination } = input;
    if (Object.keys(pagination).some(key => !connectorCommentPaging.includes(key))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    // The URL field of each typed connector also admits a raw ID. Retain
    // the expected editor kind even when Drive must resolve that ID first.
    kind = expectedKind;
    if (typeof url === 'string' && nativeFileId.test(url)) {
      if (id != null && id !== url) throw new EditorFailure('EDITORS_TARGET_INVALID');
      input = { ...pagination, id: url };
    } else {
      input = { ...pagination, id, url };
    }
  }
  const { url, id, title, page_size: pageSize, page_token: pageToken, include_deleted: includeDeleted,
    limit = pageSize, cursor = pageToken ?? undefined, ...extra } = input;
  if (Object.keys(extra).length || url == null && id == null || url != null && typeof url !== 'string'
    || id != null && (typeof id !== 'string' || !nativeFileId.test(id)) || title !== undefined && typeof title !== 'string'
    || pageSize !== undefined && limit !== pageSize || pageToken != null && cursor !== pageToken
    || limit !== undefined && (!positiveInteger(limit) || pageSize === undefined && limit > 20)
    || cursor !== undefined && (typeof cursor !== 'string' || !pageCursorPattern.test(cursor))
    || includeDeleted !== undefined && typeof includeDeleted !== 'boolean') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (includeDeleted) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'file_comments');
  // The connector supplies a maximum, so a larger page_size can continue
  // with the browser's cursor. The legacy limit keeps its declared bounds.
  const options = { title, limit: limit === undefined ? undefined : Math.min(limit, 20), cursor,
    ...(connectorComments ? { connectorComments } : {}) };
  // A Drive viewer can display a native editor file without its discussion
  // panel. Let Drive open that ID in the selected account, just as for a
  // bare ID. Typed URL fields still require their own editor's native link.
  const link = url == null ? null : kind ? editorLink(url, kind) : driveOrEditorLink(url);
  if (link?.kind === 'drive-folder' || link && id != null && link.id !== id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  if (link && link.kind !== 'drive-file') return { ...options, ...link };
  return { ...options, ...(kind ? { kind } : {}), ...driveOpenTarget(link?.id ?? id, link) };
}

export const workflowCommands = Object.freeze([
  'inspect-file', 'find-document-text', 'replace-document-text', 'replace-document-text-batch', 'delete-document-range',
  'insert-document-text', 'read-document', 'get-document', 'read-sheet-range', 'find-sheet-rows', 'search-sheet-rows', 'export-file',
  'create-file', 'create-document', 'create-spreadsheet', 'rename-file', 'add-sheet', 'select-sheet', 'read-document-outline', 'read-document-section',
  'read-sheet-formulas', 'open-sheet-import', 'append-sheet-rows', 'write-sheet-range', 'write-sheet-formula', 'write-sheet-formulas', 'show-document-tabs', 'copy-document',
  'insert-sheet-rows', 'insert-sheet-columns',
  'batch-update-spreadsheet',
  'copy-file', 'copy-file-revision', 'create-presentation-from-template', 'duplicate-sheet-in-new-spreadsheet', 'copy-sheet-to-spreadsheet',
  'read-drive-folder', 'read-presentation', 'create-presentation', 'remove-public-link-access',
  'insert-presentation-slides', 'batch-update-presentation',
  'read-document-structure', 'find-exported-document-range', 'read-presentation-structure',
  'read-workbook-structure', 'read-workbook-format-rules', 'read-workbook-charts', 'read-sheet-cells', 'create-drive-folder', 'export-slide-thumbnail',
  'format-sheet-range',
  'list-drive-folder-items', 'list-drive-folder-page', 'resolve-drive-folder-item',
  'download-drive-original', 'upload-drive-file', 'import-office-file', 'convert-office-file', 'move-drive-file',
  'trash-drive-file', 'prepare-delete-file', 'delete-file',
  'share-drive-file', 'verify-drive-share', 'restrict-drive-link',
  'read-file-comments', 'bulk-update-file-comments', 'list-file-revisions', 'select-file-revision', 'read-drive-metadata',
  'list-drive-file-versions', 'fetch-drive-file-version', 'upload-drive-file-version',
  'search-drive', 'recent-drive-files', 'read-drive-profile', 'read-office-import-mode', 'list-shared-drives',
]);

const fields = {
  'inspect-file': [],
  'read-drive-folder': [],
  'list-drive-folder-items': ['offset'],
  'list-drive-folder-page': ['limit', 'cursor'],
  'resolve-drive-folder-item': ['name'],
  'download-drive-original': [],
  'read-drive-metadata': [],
  'trash-drive-file': ['folderUrl'],
  'move-drive-file': ['sourceFolderUrl', 'destinationFolderUrl'],
  'upload-drive-file': ['file', 'newTitle'],
  'import-office-file': ['file', 'newTitle'],
  'convert-office-file': ['originalUrl', 'originalName', 'newTitle'],
  'upload-drive-file-version': ['file', 'folderUrl'],
  'list-drive-file-versions': ['folderUrl', 'cursor', 'limit'],
  'fetch-drive-file-version': ['folderUrl', 'revisionRef', 'view', 'offset', 'limit'],
  'list-file-revisions': ['cursor', 'limit'],
  'select-file-revision': ['revisionRef'],
  'read-presentation': [],
  'insert-presentation-slides': ['insertions'],
  'read-document-structure': ['view', 'offset', 'paragraph'],
  'find-exported-document-range': ['search', 'offset'],
  'read-presentation-structure': ['view', 'offset', 'slide', 'slideId', 'includeSlideIds', 'includePageSize'],
  'read-workbook-structure': ['offset', 'view'],
  'read-workbook-format-rules': ['sheet', 'offset'],
  'read-workbook-charts': ['sheet', 'offset'],
  'read-sheet-cells': ['sheet', 'range', 'offset'],
  'find-document-text': ['search'],
  'replace-document-text': ['search', 'replacement'],
  'replace-document-text-batch': ['replacements'],
  'delete-document-range': ['range', 'expectedText'],
  'insert-document-text': ['index', 'anchor', 'text'],
  'read-document': [],
  'read-document-outline': [],
  'read-document-section': ['offset', 'limit'],
  'read-sheet-formulas': ['sheet', 'range'],
  'find-sheet-rows': ['sheet', 'range', 'column', 'value'],
  'rename-file': ['newTitle'],
  'add-sheet': [],
  'select-sheet': ['sheet'],
  'open-sheet-import': [],
  'append-sheet-rows': ['sheet', 'rows', 'column'],
  'write-sheet-range': ['sheet', 'range', 'rows'],
  'write-sheet-formula': ['sheet', 'cell', 'formula'],
  'write-sheet-formulas': ['sheet', 'range', 'formulas'],
  'format-sheet-range': ['sheet', 'range'],
  'insert-sheet-rows': ['sheet', 'beforeRow', 'rowCount'],
  'insert-sheet-columns': ['sheet', 'beforeColumn', 'columnCount'],
  'show-document-tabs': [],
  'copy-document': ['newTitle', 'destination'],
  'copy-file': ['newTitle', 'destination'],
  'copy-file-revision': ['revisionRef', 'newTitle'],
  'create-presentation-from-template': ['newTitle', 'destination'],
  'duplicate-sheet-in-new-spreadsheet': ['sheet', 'newTitle', 'newSheetName'],
};
const createKind = { 'create-document': 'document', 'create-spreadsheet': 'spreadsheets', 'create-presentation': 'presentation' };
const createMimeKind = {
  'application/vnd.google-apps.document': 'document',
  'application/vnd.google-apps.spreadsheet': 'spreadsheets',
  'application/vnd.google-apps.presentation': 'presentation',
};
const driveEditorMenus = {
  document: {
    groups: ['Google Docs', 'Google Документы'],
    blank: [['Blank document', 'Create document'], ['Создать документ']],
  },
  spreadsheets: {
    groups: ['Google Sheets', 'Google Таблицы'],
    blank: [['Blank spreadsheet', 'Create spreadsheet'], ['Создать таблицу']],
  },
  presentation: {
    groups: ['Google Slides', 'Google Презентации'],
    blank: [['Blank presentation', 'Create presentation'], ['Создать презентацию']],
  },
};
const titleLabels = {
  document: ['Google Docs', 'Google Документы'], spreadsheets: ['Google Sheets', 'Google Таблицы'],
  presentation: ['Google Slides', 'Google Презентации'], 'drive-folder': ['Google Drive', 'Google Диск'],
  'drive-file': ['Google Drive', 'Google Диск'],
};
const officeStructuralReads = [
  'read-document-structure', 'find-exported-document-range', 'read-presentation-structure',
  'read-workbook-structure', 'read-workbook-format-rules', 'read-workbook-charts', 'read-sheet-cells',
];
const documentTabCommands = ['read-document', 'read-document-section', 'read-document-structure',
  'find-exported-document-range', 'replace-document-text-batch', 'delete-document-range', 'insert-document-text'];
const editorCopyCommands = ['copy-document', 'copy-file', 'create-presentation-from-template'];
const folderCopyCommands = ['copy-file', 'create-presentation-from-template'];
export const directDocumentReads = ['get-document', 'read-document', 'read-document-section', 'read-presentation', 'read-drive-folder', 'export-slide-thumbnail',
  'download-drive-original',
  ...officeStructuralReads];
export const driveRowCommands = ['list-drive-folder-items', 'list-drive-folder-page', 'resolve-drive-folder-item'];
export const driveCollectionCommands = ['search-drive', 'recent-drive-files'];
export const driveFileVersionCommands = ['list-drive-file-versions', 'fetch-drive-file-version', 'upload-drive-file-version'];
const pageCursorPattern = /^([1-9]\d{0,7})\.([A-Za-z0-9_-]{43})$/u;
const driveFolderPageMaximum = 100;
const driveCollectionPageMaximum = 20;
const connectorSearchKeys = ['topn', 'page_token', 'item_type', 'require_viewed_by_user', 'special_filter_query_str',
  'best_effort_fetch', 'fetch_ttl'];
const driveSearchKinds = {
  folder: ['drive-folder'],
  document: ['document', 'drive-file'],
  image: ['drive-file'],
};
const driveMimeSearchTypes = new Map([
  ['application/vnd.google-apps.folder', 'folder'],
  ['application/vnd.google-apps.document', 'document'],
  ['application/vnd.google-apps.spreadsheet', 'spreadsheet'],
  ['application/vnd.google-apps.presentation', 'presentation'],
  // PDF has its own search chip. Like a native editor type, the chip
  // narrows the candidates and the exact file's Details supplies the MIME.
  ['application/pdf', 'pdf'],
]);
const driveFolderMime = 'application/vnd.google-apps.folder';
const sharedWithMePage = DRIVE + '/drive/shared-with-me';

function driveSearchTimestamp(value) {
  const timestamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/u.exec(value);
  if (!timestamp) return null;
  const [, localTime, zone = 'Z'] = timestamp;
  const clock = new Date(localTime + 'Z');
  // Date may roll an invalid calendar day into the next month. Validate the
  // supplied clock before translating the connector's zone into the native
  // search syntax observed in Drive. A missing zone means UTC in Drive q.
  if (!Number.isFinite(clock.valueOf()) || clock.toISOString().slice(0, 19) !== localTime) return null;
  const utc = new Date(localTime + zone).toISOString();
  return /^\d{4}-/u.test(utc) ? utc.replace('.000Z', 'Z') : null;
}

function driveSearchClauses(filter) {
  const clauses = [];
  let start = 0;
  // Skip quoted literals, including escaped apostrophes, before looking
  // for conjunctions. A file's visible name can contain the word "and".
  for (const token of filter.matchAll(/'(?:[^'\\]|\\['\\])*'|\s+and\s+/giu)) {
    if (token[0].startsWith("'")) continue;
    clauses.push(filter.slice(start, token.index));
    start = token.index + token[0].length;
  }
  clauses.push(filter.slice(start));
  return clauses;
}

function nativeDriveSearchFilters(filter) {
  let owner, state, mimeType, parent, sharedWithMe, exactName;
  let modifiedAfter, modifiedBefore;
  for (const term of driveSearchClauses(filter.trim())) {
    const identity = /^'(me|[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})'\s+in\s+owners$/u.exec(term);
    const requestedState = /^(starred|trashed)\s*=\s*true$/u.exec(term)?.[1];
    const requestedMime = /^mimeType\s*=\s*'([^']+)'$/u.exec(term)?.[1];
    const requestedParent = /^'([^']+)'\s+in\s+parents$/u.exec(term)?.[1];
    const modified = /^modifiedTime\s*([<>])\s*'([^']+)'$/u.exec(term);
    const requestedName = /^name\s*=\s*'((?:[^'\\]|\\['\\])*)'$/u.exec(term)?.[1];
    if (identity) {
      // Independent owners in API q are conjunctive. The web People chip
      // may merge multiple identities, so admit only one distinct owner.
      if (owner && owner !== identity[1]) return null;
      owner = identity[1];
    } else if (requestedState) {
      // Do not assume two values of the same search operator compose as AND.
      if (state && state !== requestedState) return null;
      state = requestedState;
    } else if (driveMimeSearchTypes.has(requestedMime)) {
      // Repeating different type chips broadens a web search. The same
      // conjunction in Drive q could never match a single file.
      if (mimeType && mimeType !== requestedMime) return null;
      mimeType = requestedMime;
    } else if (requestedParent && (requestedParent === 'root' || nativeFileId.test(requestedParent))) {
      if (parent && parent !== requestedParent) return null;
      parent = requestedParent;
    } else if (requestedName !== undefined) {
      const name = requestedName.replace(/\\(['\\])/gu, '$1');
      if (!literalText(name, 300) || !name.trim() || exactName !== undefined && exactName !== name) return null;
      exactName = name;
    } else if (modified) {
      const time = driveSearchTimestamp(modified[2]);
      if (!time) return null;
      // Use one lower and one upper operator. Their intersection is the
      // strongest bound in each direction, even if q repeats a comparator.
      if (modified[1] === '>') {
        if (!modifiedAfter || time > modifiedAfter) modifiedAfter = time;
      } else if (!modifiedBefore || time < modifiedBefore) modifiedBefore = time;
    } else if (/^sharedWithMe(?:\s*=\s*true)?$/u.test(term)) {
      sharedWithMe = true;
    } else return null;
  }
  // Keep the entire query clause set or refuse it. API q is never pasted
  // into Google's web search and unsupported conditions cannot disappear.
  const terms = [owner && 'owner:' + owner, state && 'is:' + state,
    modifiedAfter && 'after:' + modifiedAfter, modifiedBefore && 'before:' + modifiedBefore].filter(Boolean);
  return { mimeType, parent, sharedWithMe, exactName, terms };
}

function literalText(value, limit = Infinity, allowEmpty = false) {
  return typeof value === 'string' && value.isWellFormed() && value.length <= limit && (allowEmpty || value.length > 0)
    && !/[\u0000-\u001f\u007f]/u.test(value);
}

const nativeDocumentInsertionText = text => literalText(text, 512) && !/[\u2028\u2029\ue000-\uf8ff]/u.test(text);

function validSheetFormula(value) {
  return literalText(value) && value.startsWith('=') && value.slice(1).trim().length > 0;
}

const sheetSearchBounds = { maximumCells: 50_000 };
const sheetSearchColumn = /^([A-Za-z]{1,3})$/u;
const positiveInteger = value => Number.isSafeInteger(value) && value >= 1;

function unquoteSheetName(value) {
  if (!literalText(value, 1024)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const quoted = /^'((?:[^']|'')+)'$/u.exec(value);
  return quoted ? quoted[1].replaceAll("''", "'") : value;
}

function qualifiedSheetRange(value) {
  if (typeof value !== 'string') throw new EditorFailure('EDITORS_RANGE_INVALID');
  // Inside a quoted name both ! and doubled apostrophes belong to the name.
  const match = /^('(?:[^']|'')+'|[^'!]+)!(.+)$/u.exec(value);
  return match?.[0] === value ? { sheet: unquoteSheetName(match[1]), range: match[2] } : null;
}

function spreadsheetLink(id, url) {
  const isId = value => typeof value === 'string' && nativeFileId.test(value);
  if ((id != null && !isId(id)) || (url != null && typeof url !== 'string') || (id == null && url == null)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const source = url ?? id;
  const link = editorLink(isId(source) ? `${EDITORS}/spreadsheets/d/${source}/edit` : source, 'spreadsheets');
  if (id != null && link.id !== id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return link;
}

function parseConnectorWorkbookMetadata({
  spreadsheet_id: id, spreadsheet_url: url, charts_only: chartsOnly = false,
  include_conditional_format_rules: includeRules = false, includeSheetIds = true, offset = 0, limit, ...extra
}) {
  if (Object.keys(extra).length || typeof includeSheetIds !== 'boolean' || typeof chartsOnly !== 'boolean' || typeof includeRules !== 'boolean'
    || !batchIndex(offset) || limit !== undefined && !positiveInteger(limit)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  return { ...spreadsheetLink(id, url), includeSheetIds, offset, limit,
    connectorWorkbookMetadata: { chartsOnly, includeRules } };
}

const batchRecord = (value, fields) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => fields.includes(key));
const batchIndex = value => Number.isSafeInteger(value) && value >= 0;
const sheetFontControls = {
  bold: { field: 'bold', labels: ['Полужирный', 'Жирный', 'Bold'], toolbar: true },
  italic: { field: 'italic', labels: ['Курсив', 'Italic'], toolbar: true },
  underline: { field: 'underline', labels: ['Подчеркнутый', 'Подчёркнутый', 'Underline'] },
  strikethrough: { field: 'strike', labels: ['Зачеркнутый', 'Зачёркнутый', 'Strikethrough'] },
};
const sheetFontFields = Object.keys(sheetFontControls);
const sheetAlignmentControls = {
  horizontal: {
    field: 'horizontalAlignment',
    toolbar: ['Horizontal align', 'Горизонтальное выравнивание', 'Выравнивание по горизонтали'],
    choices: {
      LEFT: ['Left', 'Align left', 'По левому краю'],
      CENTER: ['Center', 'Align center', 'По центру'],
      RIGHT: ['Right', 'Align right', 'По правому краю'],
    },
  },
  vertical: {
    field: 'verticalAlignment',
    toolbar: ['Vertical align', 'Вертикальное выравнивание', 'Выравнивание по вертикали'],
    choices: {
      TOP: ['Top', 'Align top', 'По верхнему краю'],
      MIDDLE: ['Middle', 'Align middle', 'По центру', 'По середине'],
      BOTTOM: ['Bottom', 'Align bottom', 'По нижнему краю'],
    },
  },
};

const sheetBatchFormatFields = new Map([
  ...sheetFontFields.map(field => [`userEnteredFormat.textFormat.${field}`, { field }]),
  ...Object.entries(sheetAlignmentControls).map(([axis, { field, choices }]) =>
    [`userEnteredFormat.${field}`, { field, axis, choices }]),
]);

function parseSheetBatchFormat(link, params) {
  if (!batchRecord(params, ['range', 'cell', 'fields']) || !batchRecord(params.cell, ['userEnteredFormat'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { cell: { userEnteredFormat }, range, fields } = params;
  const selected = parseResponseFields(fields, [...sheetBatchFormatFields.keys()],
    { writeMask: true, unsupportedCode: 'EDITORS_SPEC_INVALID' }).map(path => sheetBatchFormatFields.get(path));
  const fontFields = selected.filter(({ axis }) => axis === undefined).map(({ field }) => field);
  const axes = selected.filter(({ axis }) => axis !== undefined);
  const formatFields = axes.map(({ field }) => field);
  if (fontFields.length) formatFields.push('textFormat');
  // Each selected leaf must have an explicit value. Whole-format
  // replacement and clearing omitted properties need a different UI action.
  if (!batchRecord(userEnteredFormat, formatFields)
    || (fontFields.length && (!batchRecord(userEnteredFormat.textFormat, fontFields)
      || fontFields.some(field => typeof userEnteredFormat.textFormat[field] !== 'boolean')))
    || axes.some(({ field, choices }) => typeof userEnteredFormat[field] !== 'string' || !Object.hasOwn(choices, userEnteredFormat[field]))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { sheetId, row, column, bottom, right } = batchGridRange(range);
  const address = sheetBatchRange({ startRow: row + 1, endRow: bottom, startColumn: column + 1, endColumn: right });
  const alignment = Object.fromEntries(axes.map(({ axis, field }) => [axis, userEnteredFormat[field]]));
  const font = Object.fromEntries(fontFields.map(field => [field, userEnteredFormat.textFormat[field]]));
  return { action: 'repeatCell', sheetId, command: axes.length ? 'align-sheet-range' : 'format-sheet-range', spec: {
    ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), bounds: parseRange(address), address, font, alignment,
  } };
}
// The signed paste-table v1 host accepts up to 1 MiB of serialized arguments.
const tablePasteMaxBytes = 1024 * 1024;
const verifySheetClipboardSize = html => {
  if (Buffer.byteLength(JSON.stringify({ frameId: '00000000-0000-0000-0000-000000000000', html })) > tablePasteMaxBytes) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
};

function batchRows(input, rectangle) {
  const source = input === undefined ? [] : input;
  const rangeWidth = rectangle ? rectangle.right - rectangle.column : undefined;
  const height = rectangle ? rectangle.bottom - rectangle.row : source?.length;
  if (!Array.isArray(source) || source.length > height) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  let formulas = 0;
  const formulaColumns = [];
  const rows = source.map((row, rowIndex) => {
    if (!batchRecord(row, ['values'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const values = row.values === undefined ? [] : row.values;
    if (!Array.isArray(values) || rangeWidth !== undefined && values.length > rangeWidth) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return values.map((cell, columnIndex) => {
      if (!batchRecord(cell, ['userEnteredValue'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
      const value = cell.userEnteredValue;
      if (value === undefined) return '';
      if (!batchRecord(value, ['stringValue', 'numberValue', 'boolValue', 'formulaValue']) || Object.keys(value).length !== 1) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      const [[kind, text]] = Object.entries(value);
      if (kind === 'stringValue' && typeof text === 'string' && text.length > 0 || kind === 'numberValue' && Number.isFinite(text)
        || kind === 'boolValue' && typeof text === 'boolean') return text;
      if (kind !== 'formulaValue' || !validSheetFormula(text)) throw new EditorFailure('EDITORS_SPEC_INVALID');
      formulas++;
      (formulaColumns[rowIndex] ??= []).push(columnIndex);
      return text;
    });
  });
  const width = rangeWidth ?? rows.reduce((largest, row) => Math.max(largest, row.length), 0);
  // Only an explicit GridRange clears omitted RowData. An omitted trailing
  // cell in a Start request has no write, while an explicit empty CellData
  // still clears the entered value under this field mask.
  const clearMissing = rectangle !== undefined && (rows.length < height || rows.some(row => row.length < width));
  if (clearMissing) {
    // Outside the XLSX grid an absent record cannot prove a cleared cell.
    if (rectangle.bottom > MAX_XLSX_ROW || rectangle.right > MAX_XLSX_COLUMN) throw new EditorFailure('EDITORS_RANGE_INVALID');
    // Missing positions may describe a much larger grid than the supplied
    // JSON. Reject a rectangle that cannot fit even if every cell is empty
    // before allocating rows. The real encoded table is checked below.
    const emptyCellBytes = Buffer.byteLength(JSON.stringify(sheetClipboardCell(''))) - 2;
    if (height * width * emptyCellBytes > tablePasteMaxBytes) throw new EditorFailure('EDITORS_SPEC_INVALID');
    for (let row = 0; row < height; row++) {
      const values = rows[row] ?? (rows[row] = []);
      while (values.length < width) values.push('');
    }
  }
  return { rows, width, formulas, formulaColumns, clearMissing };
}

function sheetBatchRange({ startRow, endRow, startColumn, endColumn }) {
  const start = lettersForColumn(startColumn) + startRow;
  const end = lettersForColumn(endColumn) + endRow;
  return start === end ? start : `${start}:${end}`;
}

function compileSheetBatchBlocks(url, target, rows, formulaColumns) {
  const rectangles = [];
  let previous = new Map();
  for (const [rowIndex, row] of rows.entries()) {
    const formulas = new Set(formulaColumns[rowIndex]);
    const current = new Map();
    for (let first = 0; first < row.length;) {
      const formula = formulas.has(first);
      let end = first + 1;
      while (end < row.length && formulas.has(end) === formula) end++;
      // Merge equal runs on adjacent rows. Every native paste is a closed
      // homogeneous rectangle and these rectangles never overlap.
      const key = `${Number(formula)}:${first}:${end}`;
      const block = previous.get(key) ?? { formula, rowIndex, first, end, rows: [] };
      if (!previous.has(key)) rectangles.push(block);
      block.rows.push(row.slice(first, end));
      current.set(key, block);
      first = end;
    }
    previous = current;
  }
  return rectangles.map(block => {
    const startRow = target.row + block.rowIndex + 1;
    const range = sheetBatchRange({ startRow, endRow: startRow + block.rows.length - 1,
      startColumn: target.column + block.first + 1, endColumn: target.column + block.end });
    const command = block.formula ? 'write-sheet-formulas' : 'write-sheet-range';
    const spec = parseWorkflow(command, JSON.stringify({
      url, sheet: 'Sheet', range, ...(block.formula ? { formulas: block.rows } : { rows: block.rows }),
    }));
    const html = block.formula ? sheetFormulaTable(spec.formulas) : sheetClipboardTable(spec.rows);
    verifySheetClipboardSize(html);
    // Both clipboard types should change entered values only. Reuse the
    // literal path that also reconciles annotations and data validation.
    if (block.formula) spec.preserveAnnotations = true;
    else spec.clearMissingClipboard = html;
    return { command, spec };
  });
}

function batchGridRange(range) {
  if (!batchRecord(range, ['sheetId', 'startRowIndex', 'startColumnIndex', 'endRowIndex', 'endColumnIndex'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { sheetId, startRowIndex: row = 0, startColumnIndex: column = 0, endRowIndex: bottom, endColumnIndex: right } = range;
  if (![sheetId, row, column, bottom, right].every(batchIndex) || bottom <= row || right <= column) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  return { sheetId, row, column, bottom, right };
}

function sheetBatchTabUrl(link, sheetId) {
  const address = new URL(link.navigationUrl ?? link.url);
  address.hash = 'gid=' + sheetId;
  return address.href;
}

function parseSheetBatchInsertion(link, params) {
  if (!batchRecord(params, ['range', 'inheritFromBefore'])
    || !batchRecord(params.range, ['sheetId', 'dimension', 'startIndex', 'endIndex'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { sheetId, dimension, startIndex, endIndex } = params.range;
  const { inheritFromBefore = false } = params;
  const rows = dimension === 'ROWS';
  if ((!rows && dimension !== 'COLUMNS') || ![sheetId, startIndex, endIndex].every(batchIndex)
    || endIndex <= startIndex || endIndex > (rows ? MAX_XLSX_ROW : MAX_XLSX_COLUMN)
    || typeof inheritFromBefore !== 'boolean' || (inheritFromBefore && startIndex === 0)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const command = rows ? 'insert-sheet-rows' : 'insert-sheet-columns';
  const input = rows ? { beforeRow: startIndex + 1, rowCount: endIndex - startIndex }
    : { beforeColumn: startIndex + 1, columnCount: endIndex - startIndex };
  // Both sources have the same default layout in the supported export. The
  // native menu inserts at this position after the layout has been checked.
  const spec = parseWorkflow(command, JSON.stringify({ ...input, url: sheetBatchTabUrl(link, sheetId), sheet: 'Sheet' }));
  return { action: 'insertDimension', sheetId, command, spec };
}

function verifyAppendSheetRowCount(rowCount, stage) {
  try { parseRange('A' + rowCount); }
  catch { throw new EditorFailure('EDITORS_RANGE_INVALID', stage); }
}

function verifyAppendSheetColumnCount(columnCount, stage) {
  try { parseRange(lettersForColumn(columnCount) + '1'); }
  catch { throw new EditorFailure('EDITORS_RANGE_INVALID', stage); }
}

function parseSheetBatchAppendDimension(link, params) {
  if (!batchRecord(params, ['sheetId', 'dimension', 'length'])
    || !batchIndex(params.sheetId) || !positiveInteger(params.length)
    || !['ROWS', 'COLUMNS'].includes(params.dimension)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const rows = params.dimension === 'ROWS';
  (rows ? verifyAppendSheetRowCount : verifyAppendSheetColumnCount)(params.length);
  return { action: 'appendDimension', sheetId: params.sheetId,
    command: rows ? 'append-sheet-dimension' : 'append-sheet-columns',
    spec: { ...editorLink(sheetBatchTabUrl(link, params.sheetId), 'spreadsheets'),
      [rows ? 'rowCount' : 'columnCount']: params.length } };
}

function parseSheetBatchDeletion(link, params) {
  if (!batchRecord(params, ['range']) || !batchRecord(params.range, ['sheetId', 'dimension', 'startIndex', 'endIndex'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { sheetId, dimension, startIndex, endIndex } = params.range;
  const rows = dimension === 'ROWS';
  if ((!rows && dimension !== 'COLUMNS') || ![sheetId, startIndex, endIndex].every(batchIndex)
    || endIndex <= startIndex || endIndex > (rows ? MAX_XLSX_ROW : MAX_XLSX_COLUMN)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const axis = rows ? 'row' : 'column', first = startIndex + 1, count = endIndex - startIndex;
  // Unlike a cell range, the Name Box's whole-row/column address selects
  // exactly what the native dimension menu will remove.
  const label = rows ? String : lettersForColumn;
  const address = label(first) + ':' + label(endIndex);
  return { action: 'deleteDimension', sheetId, command: 'delete-sheet-dimension',
    spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), address, axis, first, count } };
}

const validSheetTitle = title => literalText(title, 100) && displayText(title) === title && Boolean(title);

const sheetFreezeAxes = {
  frozenRowCount: { pane: 'frozenRows', maximum: MAX_XLSX_ROW, starts: 'startRow', ends: 'endRow' },
  frozenColumnCount: { pane: 'frozenColumns', maximum: MAX_XLSX_COLUMN, starts: 'startColumn', ends: 'endColumn' },
};

function parseSheetBatchAddition(link, params) {
  if (!batchRecord(params, ['properties'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { properties = {} } = params;
  if (!batchRecord(properties, ['title', 'index', 'sheetType', 'hidden'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { title, index, sheetType = 'GRID', hidden = false } = properties;
  if (title !== undefined && !validSheetTitle(title)
    || index !== undefined && !batchIndex(index) || sheetType !== 'GRID' || hidden !== false) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  // The UI allocates the gid. There is no exact native action for an
  // assigned ID or for creating a grid with custom dimensions.
  return { action: 'addSheet', command: 'add-sheet', spec: { ...link, newSheetName: title, sheetIndex: index } };
}

function parseSheetBatchDuplication(link, params) {
  if (!batchRecord(params, ['sourceSheetId', 'insertSheetIndex', 'newSheetName'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { sourceSheetId: sheetId, insertSheetIndex, newSheetName } = params;
  if (!batchIndex(sheetId) || !batchIndex(insertSheetIndex)
    || newSheetName !== undefined && newSheetName !== '' && !validSheetTitle(newSheetName)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  return { action: 'duplicateSheet', sheetId, command: 'duplicate-sheet-in-workbook', spec: {
    ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), sheetId, insertSheetIndex,
    newSheetName: newSheetName || undefined,
  } };
}

function parseSheetBatchProperties(link, params) {
  if (!batchRecord(params, ['properties', 'fields'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (params.fields === 'index') {
    if (!batchRecord(params.properties, ['sheetId', 'index'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const { sheetId, index } = params.properties;
    if (!batchIndex(sheetId) || !batchIndex(index)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { action: 'updateSheetProperties', sheetId, command: 'move-sheet-in-workbook',
      spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), sheetId, index } };
  }
  if (params.fields === 'hidden') {
    if (!batchRecord(params.properties, ['sheetId', 'hidden'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const { sheetId, hidden } = params.properties;
    if (!batchIndex(sheetId) || typeof hidden !== 'boolean') throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { action: 'updateSheetProperties', sheetId, command: 'sheet-visibility',
      spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), sheetId, hidden } };
  }
  if (typeof params.fields === 'string' && params.fields.trim().startsWith('gridProperties.')) {
    const fields = params.fields.split(',').map(path => /^gridProperties\.(frozenRowCount|frozenColumnCount)$/u.exec(path.trim())?.[1]);
    if (fields.some(field => field === undefined) || new Set(fields).size !== fields.length
      || !batchRecord(params.properties, ['sheetId', 'gridProperties'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const { sheetId, gridProperties } = params.properties;
    if (!batchIndex(sheetId) || !batchRecord(gridProperties, fields)
      || fields.some(field => !batchIndex(gridProperties[field]) || gridProperties[field] > sheetFreezeAxes[field].maximum)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return { action: 'updateSheetProperties', sheetId, command: 'freeze-sheet',
      spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), sheetId,
        freeze: Object.fromEntries(fields.map(field => [field, gridProperties[field]])) } };
  }
  if (params.fields !== 'title'
    || !batchRecord(params.properties, ['sheetId', 'title'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { sheetId, title } = params.properties;
  if (!batchIndex(sheetId) || !validSheetTitle(title)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  return { action: 'updateSheetProperties', sheetId, command: 'rename-sheet',
    spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), sheetId, newSheetName: title } };
}

function parseSpreadsheetBatchTitle(link, params) {
  if (!batchRecord(params, ['properties', 'fields']) || params.fields !== 'title'
    || !batchRecord(params.properties, ['title'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { title } = params.properties;
  // The protected editor title collapses whitespace in its read-back.
  if (!validNewTitle(title, 'spreadsheets') || displayText(title) !== title) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  // The title belongs to the whole book. Keep the shared access key but
  // do not navigate away from the active sheet only to change its title.
  const address = new URL(link.navigationUrl ?? link.url);
  address.hash = '';
  return { action: 'updateSpreadsheetProperties', command: 'rename-spreadsheet',
    spec: { ...editorLink(address.href, 'spreadsheets'), newTitle: title } };
}

const sheetMergeActions = {
  MERGE_ALL: ['Merge all', 'Объединить все'],
  MERGE_ROWS: ['Merge horizontally', 'Объединить по горизонтали'],
  MERGE_COLUMNS: ['Merge vertically', 'Объединить по вертикали'],
  UNMERGE: ['Unmerge', 'Отменить объединение', 'Отменить объединение ячеек'],
};

function parseSheetBatchMerge(link, action, params) {
  const merging = action === 'mergeCells';
  if (!batchRecord(params, merging ? ['range', 'mergeType'] : ['range'])
    || merging && (typeof params.mergeType !== 'string' || !Object.hasOwn(sheetMergeActions, params.mergeType)
      || params.mergeType === 'UNMERGE')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { sheetId, row, column, bottom, right } = batchGridRange(params.range);
  if (bottom > MAX_XLSX_ROW || right > MAX_XLSX_COLUMN) throw new EditorFailure('EDITORS_RANGE_INVALID');
  const address = sheetBatchRange({ startRow: row + 1, endRow: bottom, startColumn: column + 1, endColumn: right });
  return { action, sheetId, command: 'merge-sheet-cells',
    spec: { ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), address, bounds: parseRange(address),
      mergeType: merging ? params.mergeType : 'UNMERGE' } };
}

function parseSheetBatch(spec) {
  const { spreadsheet_id: id, spreadsheet_url: url, requests,
    include_spreadsheet_in_response: include, response_include_grid_data: grid, response_ranges: ranges, ...extra } = spec;
  if (Object.keys(extra).length || include !== undefined && include !== false || grid !== undefined && grid !== false
    || ranges != null || !Array.isArray(requests) || !requests.length || requests.length > 20) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = spreadsheetLink(id, url);
  const steps = requests.map(request => {
    if (!batchRecord(request, ['updateCells', 'appendCells', 'repeatCell', 'insertDimension', 'appendDimension', 'deleteDimension', 'addSheet', 'updateSheetProperties',
      'updateSpreadsheetProperties', 'mergeCells', 'unmergeCells', 'duplicateSheet'])
      || Object.keys(request).length !== 1) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const [[action, params]] = Object.entries(request);
    if (action === 'insertDimension') return parseSheetBatchInsertion(link, params);
    if (action === 'appendDimension') return parseSheetBatchAppendDimension(link, params);
    if (action === 'deleteDimension') return parseSheetBatchDeletion(link, params);
    if (action === 'addSheet') return parseSheetBatchAddition(link, params);
    if (action === 'duplicateSheet') return parseSheetBatchDuplication(link, params);
    if (action === 'updateSheetProperties') return parseSheetBatchProperties(link, params);
    if (action === 'updateSpreadsheetProperties') return parseSpreadsheetBatchTitle(link, params);
    if (action === 'mergeCells' || action === 'unmergeCells') return parseSheetBatchMerge(link, action, params);
    if (action === 'repeatCell') return parseSheetBatchFormat(link, params);
    let target, clearMissing;
    const appending = action === 'appendCells';
    if (!batchRecord(params, appending ? ['sheetId', 'rows', 'fields'] : ['start', 'range', 'rows', 'fields'])
      || params.fields !== 'userEnteredValue') throw new EditorFailure('EDITORS_SPEC_INVALID');
    if (!appending && params.range !== undefined && params.start === undefined) target = batchGridRange(params.range);
    const { rows, width, formulas, formulaColumns, clearMissing: padded } = batchRows(params.rows, target);
    clearMissing = padded;
    if (appending) {
      if (!batchIndex(params.sheetId) || !rows.length || rows.at(-1).every(value => value === '')) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      target = { sheetId: params.sheetId, row: 0, column: 0, bottom: rows.length, right: width };
    } else if (!target) {
      if (params.range !== undefined || !batchRecord(params.start, ['sheetId', 'rowIndex', 'columnIndex'])) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      const { sheetId, rowIndex: row = 0, columnIndex: column = 0 } = params.start;
      if (![sheetId, row, column].every(batchIndex)) throw new EditorFailure('EDITORS_SPEC_INVALID');
      // A trailing sequence with no CellData never increases the write
      // area. Empty rows in the middle still advance the physical row.
      while (rows.at(-1)?.length === 0) rows.pop();
      if (!rows.length) {
        if (row >= MAX_XLSX_ROW || column >= MAX_XLSX_COLUMN) throw new EditorFailure('EDITORS_RANGE_INVALID');
        return { action, sheetId, command: 'write-sheet-batch-blocks', spec: {
          ...editorLink(sheetBatchTabUrl(link, sheetId), 'spreadsheets'), blocks: [],
        } };
      }
      target = { sheetId, row, column, bottom: row + rows.length, right: column + width };
    }
    if (rows.some(values => values.length !== width) || formulas && (appending || formulas !== rows.length * width)) {
      if (target.bottom > MAX_XLSX_ROW || target.right > MAX_XLSX_COLUMN) throw new EditorFailure('EDITORS_RANGE_INVALID');
      const address = sheetBatchTabUrl(link, target.sheetId);
      const bounds = { startRow: target.row + 1, endRow: target.bottom, startColumn: target.column + 1, endColumn: target.right };
      const blocks = compileSheetBatchBlocks(address, target, rows, formulaColumns);
      return { action, sheetId: target.sheetId, command: 'write-sheet-batch-blocks', spec: {
        ...editorLink(address, 'spreadsheets'), blocks, ...(appending ? { appendBounds: bounds } : { bounds }),
      } };
    }
    const command = formulas ? 'write-sheet-formulas' : 'write-sheet-range';
    const input = formulas ? { formulas: rows } : { rows };
    const { sheetId, row, column, bottom, right } = target;
    const range = `${lettersForColumn(column + 1)}${row + 1}:${lettersForColumn(right)}${bottom}`;
    // Reuse the individual command's address and payload validation. Its
    // sheet label is bound to the exact gid in Chromium before any write.
    const step = parseWorkflow(command, JSON.stringify({ ...input, url: sheetBatchTabUrl(link, sheetId), sheet: 'Sheet', range }));
    if (clearMissing) {
      // Retain the checked in-memory HTML so dispatch uses the same bounded
      // payload, including escaping, row delimiters and the host frame token.
      const html = sheetClipboardTable(step.rows);
      verifySheetClipboardSize(html);
      step.clearMissingClipboard = html;
    }
    if (action === 'appendCells') {
      delete step.bounds;
      return { action, sheetId, command: 'append-sheet-rows', spec: { ...step, startColumn: 1 } };
    }
    return { action, sheetId, command, spec: step };
  });
  return { ...link, steps };
}

function sheetReadTarget(range, name) {
  const sheet = name == null ? null : unquoteSheetName(name);
  const qualified = qualifiedSheetRange(range);
  if (!qualified) return { sheet, range };
  if (sheet !== null && sheet !== qualified.sheet) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return qualified;
}

function useSpreadsheetTabNavigation(link) {
  if (!link.navigationUrl) return;
  // Workflows get their range from the spec. Preserve the resource key and
  // remove the share link's cell position, leaving the gid browser-verifiable.
  const navigation = new URL(link.navigationUrl);
  navigation.hash = new URL(link.url).hash;
  link.navigationUrl = navigation.href;
}

function sheetRangeReadBounds(range, offset) {
  const bounds = range === undefined ? wholeSheetValueRange()
    : parseValueRange(range, offset === undefined ? undefined : { maximumCells: Infinity });
  const result = bounds.open ? { openRange: bounds } : {};
  if (offset === undefined) return result;
  const { startRow, endRow, startColumn, endColumn } = bounds;
  const rowsPerPage = Math.floor(MAX_RETURNED_CELLS / (endColumn - startColumn + 1));
  const firstRow = startRow + offset;
  // Offsets always count physical rows. An open column range uses this
  // window for storage and the source export to locate its last occupied row.
  if (firstRow > endRow || rowsPerPage === 0) throw new EditorFailure('EDITORS_RANGE_INVALID');
  return { ...result, page: { firstRow, lastRow: Math.min(endRow, firstRow + rowsPerPage - 1), endRow,
    firstColumn: lettersForColumn(startColumn), lastColumn: lettersForColumn(endColumn) } };
}

function sheetRangePageAddress(page, lastRow = page.lastRow) {
  return `${page.firstColumn}${page.firstRow}:${page.lastColumn}${lastRow}`;
}

function parseSheetRangeRead(spec) {
  const { url, title, sheet, range, spreadsheet_id: id, spreadsheet_url: spreadsheetUrl,
    sheet_name: name, value_render_option: renderOption, offset } = spec;
  if (Object.keys(spec).some(key => !['url', 'title', 'sheet', 'range', 'spreadsheet_id', 'spreadsheet_url',
    'sheet_name', 'value_render_option', 'offset'].includes(key))
      || (url !== undefined && (typeof url !== 'string' || spreadsheetUrl != null))
      || (title !== undefined && typeof title !== 'string') || (sheet !== undefined && !literalText(sheet, 100))
      || (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
      || (renderOption != null && !['FORMATTED_VALUE', 'UNFORMATTED_VALUE', 'FORMULA'].includes(renderOption))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = spreadsheetLink(id, url ?? spreadsheetUrl);
  useSpreadsheetTabNavigation(link);
  const target = sheetReadTarget(range, name);
  const common = { ...link, title, sheet, sheetName: target.sheet,
    ...(offset !== undefined && { offset }),
    renderOption: renderOption === 'FORMATTED_VALUE' ? undefined : renderOption ?? undefined };
  const quoted = /^'(?:[^']|'')+'$/u.exec(target.range);
  const symbol = /^[\p{L}_][\p{L}\p{M}\p{N}_]{0,249}$/u.exec(target.range);
  const reference = quoted?.[0] === target.range ? { quotedSheet: unquoteSheetName(target.range) }
    // A coordinate with invalid bounds is still a coordinate. Keep its
    // existing argument error instead of opening the book for a name lookup.
    : symbol?.[0] === target.range && !/^(?:[a-z]{1,3}\d+|r\d+c\d+)$/iu.test(target.range)
      ? { rangeName: target.range } : null;
  if (reference) {
    if (reference.quotedSheet && target.sheet !== null && target.sheet !== reference.quotedSheet) {
      throw new EditorFailure('EDITORS_TARGET_INVALID');
    }
    return { ...common, range: target.range, ...reference };
  }
  // Convert absolute R1C1 to the same physical rectangle as the CSV and
  // XLSX readers. Relative R1C1 would need an anchor which this command lacks.
  const r1c1 = /^R([1-9]\d{0,7})C([1-9]\d{0,4})(?::R([1-9]\d{0,7})C([1-9]\d{0,4}))?$/iu.exec(target.range);
  const a1 = r1c1?.[0] === target.range
    ? lettersForColumn(Number(r1c1[2])) + r1c1[1]
      + (r1c1[3] ? ':' + lettersForColumn(Number(r1c1[4])) + r1c1[3] : '')
    : target.range;
  return { ...common, range: a1, ...sheetRangeReadBounds(a1, offset),
    firstSheet: url === undefined && !new URL(link.url).hash };
}

function parseSheetCommentBatch({ url, id, comments, replies, resolutions, ...rest }) {
  if (Object.keys(rest).length || !Array.isArray(comments) || !comments.length || comments.length > 20
    || [replies, resolutions].some(steps => steps != null && (!Array.isArray(steps) || steps.length))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = spreadsheetLink(id, url);
  useSpreadsheetTabNavigation(link);
  const steps = comments.map(step => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const { content, sheet_cell_range: selector, anchor, quoted_text: quote, slide_number: slide, ...rest } = step;
    if (Object.keys(rest).length || !literalText(content, 512) || displayText(content) !== content
      || anchor != null || quote != null || slide != null) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const target = qualifiedSheetRange(selector);
    if (!target) throw new EditorFailure('EDITORS_RANGE_INVALID');
    // Sheets anchors a discussion to one physical cell. Let the shared A1
    // parser accept equivalent endpoints, then use the same address for the
    // name box and the new thread's read-back.
    const { startColumn, startRow } = parseRange(target.range, { maximumCells: 1 });
    const address = lettersForColumn(startColumn) + startRow;
    return { sheet: target.sheet, address, content };
  });
  return { ...link, comments: steps };
}

const sheetCellReadOptions = ['includeAnnotations', 'includeValidation', 'includeFormatting'];
const invalidSheetCellOptions = spec => sheetCellReadOptions.some(key => Object.hasOwn(spec, key) && typeof spec[key] !== 'boolean');

// Keep the connector's mask over the fields our exports can actually prove.
// The same parser handles grouped selectors and dotted/slash paths in Docs
// and Slides. Expanding parents here lets a whole field subsume any narrower
// selection regardless of which one came first in the request.
const rgbFields = prefix => ['red', 'green', 'blue'].map(channel => prefix + '.rgbColor.' + channel);
const sheetFormatFields = [
  'horizontalAlignment', 'verticalAlignment', 'wrapStrategy', 'numberFormat.type', 'numberFormat.pattern',
  ...['fontFamily', 'fontSize', 'bold', 'italic', 'strikethrough', 'underline'].map(key => 'textFormat.' + key),
  ...rgbFields('textFormat.foregroundColorStyle'), ...rgbFields('backgroundColorStyle'),
  ...['top', 'bottom', 'left', 'right'].flatMap(side => [
    'borders.' + side + '.style', ...rgbFields('borders.' + side + '.colorStyle'),
  ]),
];
const sheetValueFields = ['numberValue', 'boolValue', 'stringValue'];
const sheetCellObjects = {
  userEnteredValue: [...sheetValueFields, 'formulaValue'], effectiveValue: sheetValueFields,
  userEnteredFormat: sheetFormatFields, effectiveFormat: sheetFormatFields,
  dataValidation: ['condition.type', 'condition.values.userEnteredValue', 'inputMessage', 'strict', 'showCustomUi'],
};
const sheetCellLeaves = ['note', 'hyperlink', 'formattedValue',
  ...Object.entries(sheetCellObjects).flatMap(([key, fields]) => fields.map(field => key + '.' + field))];

function parseSheetCellRanges(spec) {
  const { url, title, ranges, offset, spreadsheet_id: id, spreadsheet_url: spreadsheetUrl, cell_fields: mask,
    includeAnnotations, includeValidation, includeFormatting } = spec;
  if (Object.keys(spec).some(key => !['url', 'title', 'ranges', 'offset', 'spreadsheet_id', 'spreadsheet_url',
    'cell_fields', ...sheetCellReadOptions].includes(key))
      || (url !== undefined && (typeof url !== 'string' || spreadsheetUrl != null)) || (title !== undefined && typeof title !== 'string')
      || !Array.isArray(ranges) || !ranges.length || (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
      || invalidSheetCellOptions(spec)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = spreadsheetLink(id, url ?? spreadsheetUrl);
  let cellFields, cellPaths;
  // The omitted mask uses connector defaults for the connector call shape.
  // A legacy URL or any explicit legacy option still selects the XLSX result.
  const legacyOptions = sheetCellReadOptions.some(key => Object.hasOwn(spec, key));
  if (Object.hasOwn(spec, 'cell_fields') || (!legacyOptions && (id != null || spreadsheetUrl != null))) {
    // Accept the fields that the native exports can substantiate. Silently
    // ignoring another field would return a successful but incomplete result.
    const paths = parseResponseFields(mask ?? 'userEnteredValue,userEnteredFormat', sheetCellLeaves,
      { expandable: Object.keys(sheetCellObjects), unsupportedCode: 'EDITORS_SPEC_INVALID' });
    // Root names select evidence (e.g. a CSV only for formattedValue).
    // Leaf paths filter the sparse cell before it counts toward a page.
    cellFields = new Set(paths.map(path => path.split('.')[0]));
    cellPaths = new Set(paths);
    useSpreadsheetTabNavigation(link);
  }
  const targets = ranges.map(value => {
    const qualified = qualifiedSheetRange(value);
    if (!qualified) throw new EditorFailure('EDITORS_RANGE_INVALID');
    // Use the ordinary sheet-cell rectangle bound for every requested area.
    parseRange(qualified.range);
    return qualified;
  });
  return { ...link, title, ranges: targets, offset, includeAnnotations, includeValidation, includeFormatting,
    ...(cellFields && { cellFields, cellPaths }) };
}

function parseSheetSearchSpec(spec) {
  const fields = ['spreadsheet_id', 'spreadsheet_url', 'sheet_name', 'range', 'start_column', 'start_row', 'end_column', 'end_row',
    'query', 'header_row', 'include_header_row', 'return_columns', 'column_numbers', 'max_columns', 'max_matching_rows', 'max_rows'];
  const { spreadsheet_id: id, spreadsheet_url: url, sheet_name: name, query } = spec;
  if (Object.keys(spec).some(key => !fields.includes(key)) || typeof query !== 'string'
      || !query.length || !query.isWellFormed() || query.includes('\0')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = spreadsheetLink(id, url);
  let range = spec.range;
  if (range == null) {
    const { start_column: startColumn = 'A', start_row: startRow = 1, end_column: endColumn, end_row: endRow } = spec;
    if (![startColumn, endColumn].every(column => typeof column === 'string' && sheetSearchColumn.test(column))
        || ![startRow, endRow].every(positiveInteger)) throw new EditorFailure('EDITORS_RANGE_INVALID');
    range = `${startColumn}${startRow}:${endColumn}${endRow}`;
  }
  const target = sheetReadTarget(range, name);
  const { sheet } = target;
  range = target.range;
  const bounds = parseRange(range, sheetSearchBounds);
  const { startRow, startColumn, endColumn } = bounds;
  // The connector defaults to physical row one when a header is requested.
  // A range that starts later can still match its first scanned row.
  const { include_header_row: includeHeader = false, header_row: headerRow = includeHeader ? 1 : startRow,
    return_columns: letters, column_numbers: offsets, max_columns: maxColumns = 100 } = spec;
  const maxMatches = spec.max_matching_rows ?? spec.max_rows ?? 100;
  const width = endColumn - startColumn + 1;
  if ((headerRow !== null && !positiveInteger(headerRow)) || typeof includeHeader !== 'boolean'
      || !positiveInteger(maxColumns) || !positiveInteger(maxMatches) || (letters != null && offsets != null)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  let projection;
  if (letters != null) {
    if (!Array.isArray(letters)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    projection = letters.map(column => {
      if (typeof column !== 'string' || !sheetSearchColumn.test(column)) throw new EditorFailure('EDITORS_SPEC_INVALID');
      return parseRange(`${column}1`).startColumn - startColumn;
    });
  } else if (offsets != null) {
    if (!Array.isArray(offsets) || !offsets.every(positiveInteger)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    projection = offsets.map(column => column - 1);
  } else {
    projection = Array.from({ length: Math.min(width, maxColumns) }, (_, index) => index);
  }
  if (projection.some(index => index < 0 || index >= width)) throw new EditorFailure('EDITORS_RANGE_INVALID');
  // Only max_columns drops requested output. A caller selecting columns
  // explicitly has already specified the complete projection, in order.
  const omittedColumns = letters == null && offsets == null ? width - projection.length : 0;
  return { ...link, sheet, range, bounds, query, headerRow, includeHeader, maxMatches, projection, omittedColumns,
    columns: projection.map(index => lettersForColumn(startColumn + index)) };
}

function connectorDocumentAddress(id, url) {
  if (id != null && (typeof id !== 'string' || !nativeFileId.test(id))
    || url != null && typeof url !== 'string' || id == null && url == null) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const source = url ?? id;
  const link = nativeFileId.test(source) ? null : editorLink(source, 'document');
  if (id != null && (link?.id ?? source) !== id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  return { source, link };
}

const documentParagraphStylePath = 'content.paragraph.paragraphStyle';
const documentParagraphStyleFields = ['namedStyleType', 'alignment', 'direction', 'lineSpacing', 'keepLinesTogether', 'keepWithNext',
  'avoidWidowAndOrphan', 'pageBreakBefore', 'spaceAbove', 'spaceAbove.magnitude', 'spaceAbove.unit',
  'spaceBelow', 'spaceBelow.magnitude', 'spaceBelow.unit'];
const documentBodyFields = ['content.startIndex', 'content.endIndex', 'content.paragraph.elements.startIndex',
  'content.paragraph.elements.endIndex', 'content.paragraph.elements.textRun.content',
  ...documentParagraphStyleFields.map(field => documentParagraphStylePath + '.' + field)];
const documentTabIdField = 'tabs.tabProperties.tabId';
const documentModeField = 'documentStyle.documentFormat.documentMode';
const tabDocumentModeField = 'tabs.documentTab.' + documentModeField;
const visibleDocumentFields = ['documentId', 'title', documentTabIdField,
  documentModeField, tabDocumentModeField,
  ...documentBodyFields.flatMap(field => ['body.' + field, 'tabs.documentTab.body.' + field])];

function parseConnectorDocumentMetadata({ document_id: id, document_url: url, fields: mask, ...extra }) {
  if (Object.keys(extra).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const fields = parseResponseFields(mask, visibleDocumentFields, { unsupportedCode: 'EDITORS_SPEC_INVALID' });
  const includeTab = fields.includes(documentTabIdField);
  const nestedBody = fields.some(field => field.startsWith('tabs.documentTab.body.'));
  const documentMode = fields.includes(documentModeField), nestedMode = fields.includes(tabDocumentModeField);
  if ((nestedBody || nestedMode) && (!includeTab || documentMode || fields.some(field => field.startsWith('body.')))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const prefix = nestedBody ? 'tabs.documentTab.body.' : 'body.';
  const bodyFields = fields.filter(field => field.startsWith(prefix)).map(field => field.slice(prefix.length));
  const paragraphStyleFields = bodyFields.filter(field => field.startsWith(documentParagraphStylePath + '.'))
    .map(field => field.slice(documentParagraphStylePath.length + 1));
  const { source, link } = connectorDocumentAddress(id, url);
  const target = link ?? editorLink(`${EDITORS}/document/d/${source}/edit`, 'document');
  const selectedTab = new URL(target.url).searchParams.has('tab');
  if (bodyFields.length && !nestedBody && !selectedTab) {
    // A top-level body does not identify a tab in the response. Require
    // the caller to choose it or request the nested bodies with their IDs.
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  return { ...target, metadataFields: fields, ...(bodyFields.length && { bodyFields, nestedBody }),
    ...(includeTab && !selectedTab && { allDocumentTabs: true }),
    ...(documentMode && { documentMode: true, firstDocumentMode: !selectedTab }),
    ...(nestedMode && { nestedMode: true }),
    ...(paragraphStyleFields.length && { paragraphStyleFields }) };
}

function bindDocumentTab(link, tabId) {
  const linkedTab = new URL(link.url).searchParams.get('tab');
  // Keep the original account-independent link identity and its separate
  // navigation fields. A request cannot silently override a URL's tab.
  if (linkedTab !== null && linkedTab !== tabId) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const address = new URL(link.navigationUrl ?? link.url);
  address.searchParams.set('tab', tabId);
  return editorLink(address.href, 'document');
}

function parseConnectorDocumentRead(name, { document_id: id, document_url: url, tab_id: tabId, ...options }) {
  const { source, link } = connectorDocumentAddress(id, url);
  const target = { url: source, ...(tabId == null ? {} : { tabId }) };
  // An explicit selector in either form scopes the connector request.
  const scoped = tabId != null || link && new URL(link.url).searchParams.has('tab');
  const scope = { documentTabScope: scoped ? 'current' : 'all' };
  if (name === 'find-exported-document-range') {
    const { text_to_find: search, instance, offset, ...extra } = options;
    if (Object.keys(extra).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { ...target, ...scope, search, nativeIndices: true, ...(instance === undefined ? {} : { instance }),
      ...(offset === undefined ? {} : { offset }) };
  }
  if (Object.hasOwn(options, 'index_within')) {
    if (name !== 'read-document-structure' || Object.keys(options).some(key => !['index_within', 'offset'].includes(key))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return { ...target, ...scope, ...options };
  }
  if (name === 'read-document' || name === 'read-document-section') {
    const pagination = name === 'read-document-section' ? ['offset', 'limit'] : [];
    if (Object.keys(options).some(key => !pagination.includes(key))) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { ...target, ...scope, ...options };
  }
  const { view = 'tables', offset, includeTabIds, ...extra } = options;
  if (!['tables', 'text'].includes(view) || Object.keys(extra).length
    || includeTabIds !== undefined && (view !== 'tables' || typeof includeTabIds !== 'boolean')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  return { ...target, ...scope, view, ...(offset === undefined ? {} : { offset }),
    ...(includeTabIds && { includeTabIds }) };
}

function supportsDocumentRegex(pattern) {
  // Use one ASCII range with literal affixes. A bounded quantifier has no
  // alternate interpretation. A greedy unbounded range cannot backtrack
  // over a trailing suffix, so allow it only at the end of the pattern.
  const parts = typeof pattern === 'string' && /^[A-Za-z0-9 _-]*\[(?:0-9|A-Z|a-z|A-Za-z)\](?<quantifier>\+|\{(?<minimum>[1-9]\d?)(?:,(?<maximum>[1-9]\d?))?\})?(?<suffix>[A-Za-z0-9 _-]*)$/u.exec(pattern);
  if (!parts || parts[0] !== pattern) return false;
  const { quantifier, minimum, maximum = minimum, suffix } = parts.groups;
  if (quantifier === '+') return !suffix;
  return !quantifier || Number(minimum) <= Number(maximum) && Number(maximum) <= 64;
}

function parseConnectorDocumentBatch({ document_id: id, document_url: url, requests,
  image_uris: imageUris, write_control: writeControl, ...extra }) {
  if (Object.keys(extra).length || imageUris != null || !Array.isArray(requests) || !requests.length || requests.length > 20
    || writeControl != null && (!batchRecord(writeControl, ['requiredRevisionId', 'targetRevisionId'])
      || Object.values(writeControl).some(value => value != null))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { source, link } = connectorDocumentAddress(id, url);
  const first = requests[0] ?? {};
  if (Object.hasOwn(first, 'deleteContentRange') || Object.hasOwn(first, 'insertText')) {
    let tabId;
    const positionalEdits = requests.map(request => {
      if (!batchRecord(request, ['deleteContentRange', 'insertText']) || Object.keys(request).length !== 1) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      const [[kind, step]] = Object.entries(request);
      const isDeletion = kind === 'deleteContentRange';
      if (!batchRecord(step, isDeletion ? ['range'] : ['text', 'location', 'endOfSegmentLocation'])) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      const atBodyEnd = Object.hasOwn(step, 'endOfSegmentLocation');
      if (atBodyEnd && Object.hasOwn(step, 'location')) throw new EditorFailure('EDITORS_SPEC_INVALID');
      const position = isDeletion ? step.range : atBodyEnd ? step.endOfSegmentLocation : step.location;
      const positionKeys = ['tabId', 'segmentId'];
      if (isDeletion) positionKeys.push('startIndex', 'endIndex');
      else if (!atBodyEnd) positionKeys.push('index');
      if (!batchRecord(position, positionKeys)
        || (position.segmentId != null && position.segmentId !== '')) throw new EditorFailure('EDITORS_SPEC_INVALID');
      const { index, startIndex, endIndex } = position;
      const validPosition = isDeletion
        ? positiveInteger(startIndex) && positiveInteger(endIndex) && endIndex > startIndex && endIndex - startIndex <= 512
        : (atBodyEnd || positiveInteger(index)) && nativeDocumentInsertionText(step.text);
      if (!validPosition) throw new EditorFailure('EDITORS_SPEC_INVALID');
      // The API otherwise defaults to the first tab. The selected tab in a
      // share URL is not evidence that it is the stock request's first tab.
      if (typeof position.tabId !== 'string' || !nativeDocumentTabId.test(position.tabId) || (tabId && position.tabId !== tabId)) {
        throw new EditorFailure('EDITORS_TARGET_INVALID');
      }
      tabId = position.tabId;
      if (isDeletion) return { range: { startIndex, endIndex } };
      return { ...(atBodyEnd ? { atBodyEnd } : { index }), text: step.text };
    });
    const target = bindDocumentTab(link ?? editorLink(`${EDITORS}/document/d/${source}/edit`, 'document'), tabId);
    return { ...target, positionalEdits };
  }
  const scopes = new Set();
  const replacements = requests.map(request => {
    if (!batchRecord(request, ['replaceAllText'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const step = request.replaceAllText;
    if (!batchRecord(step, ['containsText', 'replaceText', 'tabsCriteria'])
      || !batchRecord(step.containsText, ['text', 'matchCase', 'searchByRegex'])
      || step.containsText.matchCase != null && typeof step.containsText.matchCase !== 'boolean'
      || step.containsText.searchByRegex != null && typeof step.containsText.searchByRegex !== 'boolean') {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const criteria = step.tabsCriteria;
    if (criteria != null && (!batchRecord(criteria, ['tabIds'])
      || !Array.isArray(criteria.tabIds) || criteria.tabIds.length !== 1)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    if (criteria && (typeof criteria.tabIds[0] !== 'string' || !nativeDocumentTabId.test(criteria.tabIds[0]))) {
      throw new EditorFailure('EDITORS_TARGET_INVALID');
    }
    if (step.containsText.searchByRegex === true && (!criteria || step.containsText.matchCase !== true
        || !supportsDocumentRegex(step.containsText.text) || /[\$\\]/u.test(step.replaceText ?? ''))) {
      // The exact-tab Find dialog can prove this range grammar and a literal
      // replacement. Capture/replacement escapes and locale folds are separate
      // semantics which the count alone cannot verify.
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'batch_preflight');
    }
    scopes.add(criteria?.tabIds[0]);
    return { search: step.containsText.text, replacement: step.replaceText ?? '' };
  });
  // The dialog can verify the current tab or all tabs. Keep one scope
  // throughout planning, so a later step uses the full verified baseline.
  if (scopes.size !== 1) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const [tabId] = scopes;
  const target = parseWorkflow('replace-document-text-batch', JSON.stringify({
    url: source, ...(tabId && { tabId }), replacements,
  }));
  // Keep the legacy replacement contract, which always uses Match case.
  const steps = target.replacements.map((step, index) => {
    const { matchCase, searchByRegex } = requests[index].replaceAllText.containsText;
    return { ...step, ...(matchCase !== true && { matchCase: false }), ...(searchByRegex === true && { searchByRegex }) };
  });
  return { ...target, replacements: steps, replaceAll: true, documentTabScope: tabId ? 'current' : 'all' };
}

function parseBlankSlideInsert(request) {
  if (!batchRecord(request, ['insertionIndex', 'objectId', 'slideLayoutReference', 'placeholderIdMappings'])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const { insertionIndex, objectId, slideLayoutReference: layout, placeholderIdMappings: placeholders } = request;
  if (insertionIndex != null && !batchIndex(insertionIndex) || objectId != null && typeof objectId !== 'string'
    || placeholders != null && !Array.isArray(placeholders)
    || layout != null && (!batchRecord(layout, ['predefinedLayout', 'layoutId'])
      || Object.keys(layout).length !== 1 || typeof Object.values(layout)[0] !== 'string')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  // Google assigns IDs in the toolbar flow. Only the API's default
  // BLANK, or explicit BLANK, can be proven in the anchor's master.
  if (objectId || placeholders?.length || layout != null && layout.predefinedLayout !== 'BLANK') {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_insert_plan');
  }
  return { insertionIndex: insertionIndex ?? undefined };
}

function parseSlideVisibilityUpdate(request) {
  if (!batchRecord(request, ['objectId', 'slideProperties', 'fields'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { objectId, fields, slideProperties } = request;
  if (typeof objectId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/u.test(objectId)
    || typeof fields !== 'string' || slideProperties != null && !batchRecord(slideProperties, ['isSkipped'])
    || slideProperties?.isSkipped != null && typeof slideProperties.isSkipped !== 'boolean') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (fields.trim() !== 'isSkipped') throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_skip_plan');
  // The pinned field mask resets an omitted value to its Google default.
  return { objectId, isSkipped: slideProperties?.isSkipped ?? false };
}

function parseSlideDeletion(request) {
  if (!batchRecord(request, ['objectId']) || typeof request.objectId !== 'string'
    || !/^[A-Za-z0-9_-]{1,120}$/u.test(request.objectId)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  return { objectId: request.objectId };
}

function parseSlideDuplication(request) {
  if (!batchRecord(request, ['objectId', 'objectIds']) || typeof request.objectId !== 'string'
    || !/^[A-Za-z0-9_-]{1,120}$/u.test(request.objectId)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (request.objectIds != null) {
    if (typeof request.objectIds !== 'object' || Array.isArray(request.objectIds)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // The native menu always lets Google assign every ID.
    if (Object.keys(request.objectIds).length) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_duplicate_plan');
  }
  return { objectId: request.objectId };
}

function parseSlideMove(request) {
  if (!batchRecord(request, ['slideObjectIds', 'insertionIndex']) || !batchIndex(request.insertionIndex)
    || !Array.isArray(request.slideObjectIds) || !request.slideObjectIds.length
    || request.slideObjectIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/u.test(id))
    || new Set(request.slideObjectIds).size !== request.slideObjectIds.length) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  return { slideObjectIds: request.slideObjectIds, insertionIndex: request.insertionIndex };
}

function parseSlideTextReplacement(request) {
  if (!batchRecord(request, ['containsText', 'replaceText', 'pageObjectIds'])
    || !batchRecord(request.containsText, ['text', 'matchCase', 'searchByRegex'])
    || !literalText(request.containsText.text, 512) || !literalText(request.replaceText, 512, true)
    || request.containsText.matchCase != null && typeof request.containsText.matchCase !== 'boolean'
    || request.containsText.searchByRegex != null && typeof request.containsText.searchByRegex !== 'boolean'
    || request.pageObjectIds != null && !Array.isArray(request.pageObjectIds)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  // The Slides dialog replaces text in the whole deck. It has no native
  // page or regex selector whose scope could be attested before dispatch.
  if (request.pageObjectIds?.length || request.containsText.searchByRegex === true) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_replace_plan');
  }
  return { search: request.containsText.text, replacement: request.replaceText, matchCase: request.containsText.matchCase ?? false };
}

function parseConnectorSlideBatch({ presentation_id: id, presentation_url: url, requests,
  image_uris: imageUris, write_control: writeControl, ...extra }, insertionOnly = true) {
  // Keep the original insert command's accepted empty array while the
  // combined connector entry point follows the current string schema.
  if (Object.keys(extra).length || !Array.isArray(requests) || !requests.length || requests.length > 20
    || id != null && (typeof id !== 'string' || !nativeFileId.test(id)) || url != null && typeof url !== 'string'
    || imageUris != null && !(insertionOnly ? Array.isArray(imageUris) : typeof imageUris === 'string')
    || writeControl != null && !batchRecord(writeControl, ['requiredRevisionId'])) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (imageUris?.length || writeControl?.requiredRevisionId != null) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', insertionOnly ? 'slide_insert_plan' : 'slide_skip_plan');
  }
  const reference = url ?? id;
  if (reference == null) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const link = editorLink(connectorPresentationSource(reference), 'presentation');
  if (id != null && id !== link.id) throw new EditorFailure('EDITORS_TARGET_INVALID');
  const parseRequest = { createSlide: parseBlankSlideInsert, updateSlideProperties: parseSlideVisibilityUpdate,
    deleteObject: parseSlideDeletion, duplicateObject: parseSlideDuplication, updateSlidesPosition: parseSlideMove,
    replaceAllText: parseSlideTextReplacement };
  const supported = insertionOnly ? ['createSlide'] : Object.keys(parseRequest);
  const slideOperations = requests.map(request => {
    if (!batchRecord(request, supported) || Object.keys(request).length !== 1) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const [[kind, input]] = Object.entries(request);
    return { kind, ...parseRequest[kind](input) };
  });
  if (slideOperations.some(step => step.kind === 'replaceAllText')) {
    if (slideOperations.some(step => step.kind !== 'replaceAllText')) {
      // Prepare every replacement against the same whole-deck text before
      // dispatch. A structural write needs its own ordered-slide plan.
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_replace_plan');
    }
    return { ...link, slideReplacements: slideOperations };
  }
  return insertionOnly
    ? { ...link, insertions: slideOperations.map(({ insertionIndex }) => ({ insertionIndex })), requireBlankLayout: true }
    : { ...link, slideOperations };
}

export function parseDriveFetch(raw) {
  let input;
  try { input = JSON.parse(raw); } catch { throw new EditorFailure('EDITORS_SPEC_INVALID'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const { url, download_raw_file: rawFile = false, include_base64: base64, raw_export_mime_type: mimeType, ...extra } = input;
  if (Object.keys(extra).length || typeof url !== 'string' || typeof rawFile !== 'boolean'
    || base64 != null && typeof base64 !== 'boolean'
    || mimeType != null && (!rawFile || typeof mimeType !== 'string' || !mimeType.trim())) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  const link = driveOrEditorLink(url);
  const route = (operation, spec) => ({ operation, spec: parseWorkflow(operation, JSON.stringify(spec)) });
  const source = link.navigationUrl ?? link.url;
  if (rawFile) {
    if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_UI_UNSUPPORTED');
    const inline = read => base64 === false ? read : { ...read, spec: { ...read.spec, inlineBase64: true } };
    // Google's default downloads for these editor types are the Office
    // formats available through their native File menus. Leave plain Drive
    // viewer links on the original-file route unless a format was requested.
    const defaultFormat = { document: 'docx', spreadsheets: 'xlsx', presentation: 'pptx' }[link.kind];
    if (mimeType != null || defaultFormat) {
      // The default is the whole file even from a tab link. Preserve the
      // explicit-format option to export the linked document tab only.
      const documentTabScope = link.kind === 'document'
        ? mimeType != null && new URL(link.url).searchParams.has('tab') ? 'current' : 'all' : undefined;
      const format = mimeType == null ? { format: defaultFormat } : { mime_type: mimeType };
      const read = route('export-file', { url: source, ...format, documentTabScope });
      // A Drive viewer link has no Docs tab selector. Only its resolved
      // editor can tell us whether the download needs all document tabs.
      if (read.spec.openByDriveId) read.spec.requireWholeDocument = true;
      return inline(read);
    }
    if (link.kind === 'drive-file') return inline(route('download-drive-original', { url: source }));
  } else {
    if (link.kind === 'drive-folder') {
      return { operation: 'list-drive-folder-page',
        spec: parseWorkflow('list-drive-folder', JSON.stringify({ url: source, top_k: driveFolderPageMaximum })) };
    }
    if (link.kind === 'drive-file') {
      const read = route('download-drive-original', { url: source });
      return { ...read, spec: { ...read.spec, readOriginalText: true } };
    }
    if (link.kind === 'spreadsheets') {
      const read = route('read-workbook-structure', { url: source });
      const gid = new URLSearchParams(new URL(link.url).hash.slice(1)).get('gid');
      return { ...read, spec: { ...read.spec, workbookText: { gid } } };
    }
    const read = link.kind === 'document' ? route('read-document', { document_url: source })
      : link.kind === 'presentation' ? route('read-presentation', { url: source }) : undefined;
    if (read) return { ...read, spec: { ...read.spec, requireExportedText: true } };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED');
}

export function parseWorkflow(name, raw) {
  let spec;
  try { spec = JSON.parse(raw); } catch { throw new EditorFailure('EDITORS_SPEC_INVALID'); }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (name === 'share-drive-file' || name === 'verify-drive-share') return parseDriveShare(spec, name === 'verify-drive-share');
  if (name === 'get-document') return parseConnectorDocumentMetadata(spec);
  if (name === 'read-workbook-structure' && ['spreadsheet_id', 'spreadsheet_url', 'charts_only',
    'include_conditional_format_rules'].some(key => Object.hasOwn(spec, key))) {
    return parseConnectorWorkbookMetadata(spec);
  }
  if (name === 'insert-presentation-slides' && ['requests', 'presentation_id', 'presentation_url', 'image_uris', 'write_control']
    .some(field => Object.hasOwn(spec, field))) return parseConnectorSlideBatch(spec);
  if (name === 'batch-update-presentation') return parseConnectorSlideBatch(spec, false);
  if (name === 'replace-document-text-batch' && Object.hasOwn(spec, 'requests')) return parseConnectorDocumentBatch(spec);
  const connectorDocument = ['document_url', 'document_id', 'tab_id'].some(key => Object.hasOwn(spec, key));
  const connectorDocumentText = connectorDocument && (name === 'read-document' || name === 'read-document-section');
  if (name === 'find-exported-document-range' && Object.hasOwn(spec, 'text_to_find')
    || connectorDocument && name === 'read-document-structure' || connectorDocumentText) {
    spec = parseConnectorDocumentRead(name, spec);
  }
  if (name === 'list-file-revisions' && ['fileId', 'pageSize', 'pageToken'].some(key => Object.hasOwn(spec, key))) {
    const { fileId: url, pageSize: limit, pageToken: cursor, ...extra } = spec;
    if (Object.keys(extra).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // Both entry shapes use this skill's own browser cursor. A token from
    // the Drive API cannot bypass the later file, session and history check.
    spec = { url, ...(limit === undefined ? {} : { limit }), ...(cursor == null ? {} : { cursor }) };
  }
  if (name === 'list-drive-folder') {
    const { url, top_k: requested, ...extra } = spec;
    if (Object.keys(extra).length || requested !== undefined && !positiveInteger(requested)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    // Keep the same bounded browser page and native row references. The
    // continuation still belongs to the exact folder and pinned session.
    return parseWorkflow('list-drive-folder-page', JSON.stringify({
      url, page_size: requested === undefined ? undefined : Math.min(requested, driveFolderPageMaximum), page_token: null,
    }));
  }
  if (name === 'list-drive-folder-page' && ['page_size', 'page_token'].some(key => Object.hasOwn(spec, key))) {
    const { url, page_size: limit, page_token: cursor, ...extra } = spec;
    if (Object.keys(extra).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // Both entry shapes use the browser's own folder and session cursor.
    // The connector shape returns native links even for equal-name rows.
    return { ...parseWorkflow(name, JSON.stringify({ url, includeLinks: true,
      ...(limit === undefined ? {} : { limit }), ...(cursor == null ? {} : { cursor }) })), connectorPage: true };
  }
  if (name === 'move-drive-file' && ['fileId', 'addParents', 'removeParents'].some(key => Object.hasOwn(spec, key))) {
    // The picker moves to one parent. The optional title is applied after
    // the move is verified. Replacement bytes use a different native UI.
    const { fileId, addParents, removeParents, name: newTitle, ...extra } = spec;
    const inactiveFields = ['file_uri', 'mime_type'];
    if (typeof fileId !== 'string' || typeof addParents !== 'string' || !nativeFileId.test(addParents)
      || typeof removeParents !== 'string' || removeParents !== 'root' && !nativeFileId.test(removeParents)
      || Object.entries(extra).some(([field, value]) => value !== null || !inactiveFields.includes(field))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const link = nativeFileId.test(fileId) ? undefined : driveOrEditorLink(fileId);
    const folderUrl = id => `${DRIVE}/drive/folders/${id}`;
    spec = { url: link?.navigationUrl ?? link?.url ?? fileId,
      sourceFolderUrl: removeParents === 'root' ? 'root' : folderUrl(removeParents), destinationFolderUrl: folderUrl(addParents),
      ...(newTitle == null ? {} : { newTitle }) };
  }
  if (name === 'rename-file' && (Object.hasOwn(spec, 'fileId') || Object.hasOwn(spec, 'name'))) {
    // The connector uses null for an omitted replacement, MIME or parent
    // change. An active change requires its own workflow and read-back.
    const { fileId: url, name: newTitle, ...extra } = spec;
    const inactiveFields = ['file_uri', 'mime_type', 'addParents', 'removeParents'];
    if (Object.entries(extra).some(([field, value]) => value !== null || !inactiveFields.includes(field))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    spec = { url, newTitle };
  }
  if (name === 'upload-drive-file' && Object.hasOwn(spec, 'file_uri')) {
    const { file_uri: file, file_name: newTitle, parent_folder_id: parent, mime_type: mime, ...extra } = spec;
    if (Object.keys(extra).length || parent != null && (typeof parent !== 'string' || parent !== 'root' && !nativeFileId.test(parent))
      || mime != null && typeof mime !== 'string') throw new EditorFailure('EDITORS_SPEC_INVALID');
    // The protected native chooser hands Google the original file. It
    // cannot set the stored MIME, and a download's Content-Type is not
    // proof of that metadata. Keep the existing byte read-back independent.
    if (mime != null) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_upload_prepare');
    spec = { url: parent == null ? 'root' : copyFolderAddress(parent).url, file,
      ...(newTitle == null ? {} : { newTitle }) };
  }
  if (name === 'import-office-file' && Object.hasOwn(spec, 'source_file')) {
    const { source_file: file, parent_folder_id: parent, title, upload_mode: mode, ...extra } = spec;
    const format = typeof file === 'string' && Object.keys(officeImport).find(key => officeImport[key].extensions.test(basename(file)));
    if (Object.keys(extra).length || !format
      || parent != null && (typeof parent !== 'string' || parent !== 'root' && !nativeFileId.test(parent))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const keepSourceFileType = mode === 'keep_source_file_type';
    if (!keepSourceFileType && mode !== undefined && mode !== officeImport[format].mode) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const folder = copyFolderAddress(parent ?? 'root');
    const newTitle = title ?? basename(file).replace(/\.[^.]+$/u, '');
    if (!keepSourceFileType && !validNewTitle(newTitle, officeImport[format].kind)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const upload = parseWorkflow('upload-drive-file', JSON.stringify({ url: folder.url, file, newTitle }));
    return { ...upload, ...(keepSourceFileType ? { keepSourceFileType } : { nativeImport: format }) };
  }
  if (name === 'upload-drive-file-version' && (Object.hasOwn(spec, 'fileId') || Object.hasOwn(spec, 'file_uri'))) {
    const { fileId, file_uri: file, folderUrl, name: newTitle, mime_type: mime, addParents, removeParents, ...extra } = spec;
    if (Object.keys(extra).length || mime != null) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const link = typeof fileId === 'string' && !nativeFileId.test(fileId) ? driveOrEditorLink(fileId) : undefined;
    spec = { url: link?.navigationUrl ?? link?.url ?? fileId, file,
      ...(newTitle == null ? {} : { newTitle }) };
    if (addParents != null || removeParents != null) {
      // The version chooser and move picker operate on the same initial
      // parent. Reject conflicting folder locators before any browser input.
      const { sourceFolder, destinationFolder } = parseWorkflow('move-drive-file', JSON.stringify({ fileId, addParents, removeParents }));
      if (folderUrl !== undefined && (typeof folderUrl !== 'string' || copyFolderAddress(folderUrl).url !== sourceFolder.url)) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      const upload = parseWorkflow(name, JSON.stringify(spec));
      return { ...upload, folder: sourceFolder, sourceFolder, destinationFolder };
    }
    if (folderUrl !== undefined) spec.folderUrl = folderUrl;
  }
  if (name === 'copy-file' && ['new_title', 'parent_folder'].some(key => Object.hasOwn(spec, key))) {
    const { url, new_title: title, parent_folder: parent, sourceFolderUrl, ...extra } = spec;
    if (Object.keys(extra).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // Both shapes reach the same native copy and placement checks.
    spec = { url, ...(title == null ? {} : { newTitle: title }),
      ...(parent == null ? {} : { destinationFolderUrl: parent }), ...(sourceFolderUrl === undefined ? {} : { sourceFolderUrl }) };
  }
  if (name === 'create-presentation-from-template' && ['template_presentation_id', 'template_presentation_url',
    'parent_folder_id'].some(key => Object.hasOwn(spec, key))) {
    const { template_presentation_id: id, template_presentation_url: url, parent_folder_id: parent, title, ...extra } = spec;
    if (Object.keys(extra).length || id != null && (typeof id !== 'string' || !nativeFileId.test(id))
      || url != null && typeof url !== 'string' || id == null && url == null
      || parent != null && (typeof parent !== 'string' || !nativeFileId.test(parent))) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const source = url ?? id;
    // A template ID and link must name the same presentation. Pass the
    // original address on so the copy workflow can preserve its resource key.
    if (id != null && (nativeFileId.test(source) ? source : editorLink(source, 'presentation').id) !== id) {
      throw new EditorFailure('EDITORS_TARGET_INVALID');
    }
    spec = { url: source, ...(title == null ? {} : { newTitle: title }),
      ...(parent == null ? {} : { destinationFolderUrl: parent }) };
  }
  if (name === 'prepare-delete-file' || name === 'delete-file') {
    const { url, title, ...extra } = spec;
    // The title comes from the user's reviewed file. It binds the name in
    // Google's final warning to the ID, even after a concurrent rename.
    if (typeof url !== 'string' || Object.keys(extra).length || (name === 'delete-file'
      ? !literalText(title) || displayText(title) !== title : title !== undefined)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const link = driveOrEditorLink(url);
    if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
    return driveMetadataSpec(link, title);
  }
  if (name === 'read-drive-metadata' && Object.hasOwn(spec, 'fileId')) {
    const { fileId: url, fields, acknowledgeAbuse, ...extra } = spec;
    const apiOptions = ['includeLabels', 'includePermissionsForView', 'supportsAllDrives', 'supportsTeamDrives'];
    // The browser reads visible attributes of the exact item. API-only
    // projections or warnings cannot be inferred from that panel.
    if (typeof url !== 'string' || (acknowledgeAbuse != null && acknowledgeAbuse !== false)
      || Object.entries(extra).some(([key, value]) => !apiOptions.includes(key) || value !== null)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    if (fields === undefined) return parseWorkflow(name, JSON.stringify({ url }));
    const selected = typeof fields === 'string' ? fields.split(',').map(field => field.trim()) : [];
    if (!selected.length || selected.some(field => !driveMetadataFields.includes(field))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return { ...parseWorkflow(name, JSON.stringify({ url })), metadataFields: selected };
  }
  if (name === 'remove-public-link-access' || name === 'restrict-drive-link') {
    if (typeof spec.url !== 'string' || Object.keys(spec).length !== 1) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const link = driveOrEditorLink(spec.url);
    if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
    return link.kind === 'drive-file' ? driveOpenTarget(link.id, link) : link;
  }
  if (name === 'read-drive-metadata' && ['access', 'general_access', 'trash'].includes(spec.view)) {
    if (Object.keys(spec).some(key => !['url', 'view', 'title'].includes(key)) || typeof spec.url !== 'string'
      || (Object.hasOwn(spec, 'title') && typeof spec.title !== 'string')) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const link = editorLink(spec.url);
    if (spec.view === 'trash') return { ...driveMetadataSpec(link, spec.title), view: spec.view };
    if (!['document', 'spreadsheets', 'presentation'].includes(link.kind)) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return { ...spec, ...link };
  }
  if (name === 'export-file') return parseExportSpec(spec);
  if (name === 'read-file-comments') return parseFileComments(spec);
  if (name === 'read-sheet-range') return parseSheetRangeRead(spec);
  if (name === 'batch-update-spreadsheet') return parseSheetBatch(spec);
  if (name === 'bulk-update-file-comments') return parseSheetCommentBatch(spec);
  if (name === 'search-sheet-rows') return parseSheetSearchSpec(spec);
  if (name === 'read-sheet-cells' && Object.hasOwn(spec, 'ranges')) return parseSheetCellRanges(spec);
  if (name === 'read-office-import-mode') {
    if (Object.keys(spec).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { kind: 'drive-settings', url: driveSettings, collection: true };
  }
  if (name === 'read-drive-profile') {
    if (Object.keys(spec).length) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { kind: 'drive-profile', url: DRIVE + '/drive/my-drive', collection: true };
  }
  if (name === 'create-drive-folder') {
    const connector = Object.hasOwn(spec, 'name') || Object.hasOwn(spec, 'parent_folder');
    const fields = connector ? ['name', 'parent_folder'] : ['newTitle', 'url', 'title'];
    const newTitle = connector ? spec.name : spec.newTitle;
    const parent = connector ? spec.parent_folder ?? undefined : spec.url;
    if (Object.keys(spec).some(key => !fields.includes(key)) || !validNewTitle(newTitle, 'drive-folder')
      || (Object.hasOwn(spec, 'title') && typeof spec.title !== 'string')
      || (parent !== undefined && typeof parent !== 'string')) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const options = { newTitle, ...(spec.title === undefined ? {} : { title: spec.title }) };
    const myDrive = DRIVE + '/drive/my-drive';
    // Only the explicit root selector or an absent parent chooses My Drive.
    // A supplied ID uses the same native resolver as Drive metadata so the
    // browser can confirm the resource is a folder with that exact ID.
    if (parent === undefined || parent === 'root' || parent === myDrive) {
      return { ...options, kind: 'drive-folder', url: myDrive, collection: true };
    }
    if (nativeFileId.test(parent)) {
      return { ...options, kind: 'drive-folder', id: parent, url: `${DRIVE}/open?id=${parent}`, openByDriveId: true };
    }
    return { ...options, ...editorLink(parent, 'drive-folder') };
  }
  if (name === 'copy-sheet-to-spreadsheet') {
    const connectorFields = ['spreadsheet_id', 'sheet_id', 'destination_spreadsheet_id'];
    const connector = connectorFields.some(key => Object.hasOwn(spec, key));
    const allowed = connector ? connectorFields : ['url', 'sheetId', 'destinationUrl'];
    const sheetId = connector ? spec.sheet_id : spec.sheetId;
    if (Object.keys(spec).some(key => !allowed.includes(key))
      || (connector || Object.hasOwn(spec, 'sheetId')) && (!Number.isSafeInteger(sheetId) || sheetId < 0 || sheetId >= 1e14)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const source = connector ? spreadsheetLink(spec.spreadsheet_id) : spreadsheetLink(undefined, spec.url);
    const destination = connector ? spreadsheetLink(spec.destination_spreadsheet_id) : spreadsheetLink(undefined, spec.destinationUrl);
    const address = new URL(source.url);
    const requested = sheetId === undefined ? address.hash : `#gid=${sheetId}`;
    if (!requested || address.hash && address.hash !== requested) throw new EditorFailure('EDITORS_TARGET_INVALID');
    address.hash = requested;
    // The source is an exact tab. The picker takes a workbook URL, so the
    // destination's supplied tab is not part of its search identity.
    const destinationBook = new URL(destination.url);
    destinationBook.hash = '';
    const navigation = new URL(source.navigationUrl ?? source.url);
    navigation.hash = requested;
    return { ...source, url: address.href, navigationUrl: navigation.href,
      destination, pickerUrl: destinationBook.href };
  }
  if (name === 'duplicate-sheet-in-new-spreadsheet' && ['spreadsheet_id', 'spreadsheet_url', 'source_sheet_name',
    'new_file_name', 'new_sheet_name', 'parent_folder_id'].some(key => Object.hasOwn(spec, key))) {
    const { spreadsheet_id: id, spreadsheet_url: url, source_sheet_name: sheet, new_file_name: newTitle,
      new_sheet_name: newSheetName, parent_folder_id: parent, ...extra } = spec;
    // The connector's parent is supported only with a service account.
    // This workflow creates the new book in the active person's My Drive.
    if (Object.keys(extra).length || parent != null) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const source = spreadsheetLink(id, url);
    spec = { url: source.navigationUrl ?? source.url, sheet, newTitle, ...(newSheetName == null ? {} : { newSheetName }) };
  }
  if (name === 'export-slide-thumbnail') return parseSlideThumbnail(spec);
  if (name === 'read-presentation-outline') {
    const { presentation_url: url, offset, ...extra } = spec;
    if (typeof url !== 'string' || Object.keys(extra).length
      || offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return exactPresentationDeck(connectorPresentationSource(url), 'deckOutline', offset);
  }
  if (name === 'read-presentation-text') {
    const { presentation_id: id, presentation_url: url, offset, includeSlideIds = true, ...extra } = spec;
    if (Object.keys(extra).length || id != null && (typeof id !== 'string' || !nativeFileId.test(id))
      || url != null && typeof url !== 'string' || offset !== undefined && !batchIndex(offset)
      || typeof includeSlideIds !== 'boolean') {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const reference = url ?? id;
    if (reference == null) throw new EditorFailure('EDITORS_TARGET_INVALID');
    const deck = exactPresentationDeck(connectorPresentationSource(reference), 'text', offset);
    if (id != null && deck.id !== id) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return { ...deck, includeSlideIds };
  }
  if (name === 'read-presentation-structure' && Object.hasOwn(spec, 'slide_object_id')) return parseConnectorSlide(spec);
  if (name === 'read-presentation-structure' && (Object.hasOwn(spec, 'fields') || Object.hasOwn(spec, 'presentation_id'))) {
    return parseConnectorPresentation(spec);
  }
  if (name === 'read-presentation-structure' && Object.hasOwn(spec, 'presentation_url')) {
    const { presentation_url: url, view = 'tables', offset, cellOffset, ...extra } = spec;
    if (typeof url !== 'string' || !['tables', 'table-cells'].includes(view) || Object.keys(extra).length
      || offset !== undefined && !batchIndex(offset)
      || cellOffset !== undefined && (view !== 'table-cells' || !positiveInteger(cellOffset))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return { ...exactPresentationDeck(url, view, offset), ...(cellOffset !== undefined && { cellOffset }) };
  }
  if (name === 'search-drive' && connectorSearchKeys.some(key => Object.hasOwn(spec, key))) {
    const { query, topn, page_token: cursor, item_type: itemType, require_viewed_by_user: viewed,
      special_filter_query_str: apiFilter, best_effort_fetch: fetchText, fetch_ttl: fetchTtl, ...extra } = spec;
    if (Object.keys(extra).length || query != null && typeof query !== 'string'
      || topn !== undefined && !positiveInteger(topn)
      || itemType != null && (typeof itemType !== 'string' || !Object.hasOwn(driveSearchKinds, itemType))
      || viewed !== undefined && typeof viewed !== 'boolean'
      || fetchText !== undefined && typeof fetchText !== 'boolean'
      || fetchTtl !== undefined && !Number.isFinite(fetchTtl)
      || apiFilter != null && typeof apiFilter !== 'string') throw new EditorFailure('EDITORS_SPEC_INVALID');
    const limit = topn === undefined ? undefined : Math.min(topn, driveCollectionPageMaximum);
    // Hydration belongs to the legacy first page. Explicit item types and
    // continuations keep the connector's metadata-only behaviour.
    const hydration = fetchText && itemType == null && cursor == null ? { hydrationSeconds: fetchTtl ?? 10 } : {};
    if (hydration.hydrationSeconds < 0) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const filters = apiFilter == null ? { terms: [] } : nativeDriveSearchFilters(apiFilter);
    const collectionMimeType = filters?.mimeType ?? (itemType === 'folder' ? driveFolderMime : undefined);
    const nameFilter = filters?.exactName === undefined ? {} : { searchExactName: filters.exactName };
    const incompatibleCollectionType = itemType != null && itemType !== driveMimeSearchTypes.get(collectionMimeType);
    if (filters?.sharedWithMe) {
      // Google defines this predicate by membership in the Shared with me
      // collection. A search chip for a particular recipient is different:
      // it can also match files that the active account owns.
      if (query?.trim() || viewed || filters.parent || filters.terms.length || incompatibleCollectionType) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_rows');
      }
      if (cursor != null && (typeof cursor !== 'string' || !pageCursorPattern.test(cursor))) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      return { kind: 'drive-shared-with-me', url: sharedWithMePage, collection: true, connectorPage: true,
        limit, cursor: cursor ?? undefined, ...nameFilter, ...(collectionMimeType && { searchMimeType: collectionMimeType }),
        ...hydration };
    }
    if (filters?.parent) {
      // A folder's native list constrains membership to its direct children.
      // Only a positively verified file type can be combined with this list.
      if (query?.trim() || viewed || filters.terms.length || incompatibleCollectionType) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_rows');
      }
      return { ...parseWorkflow('list-drive-folder-page', JSON.stringify({
        url: copyFolderAddress(filters.parent).url, page_size: limit, page_token: cursor ?? null,
      })), ...nameFilter, ...(collectionMimeType && { searchMimeType: collectionMimeType }), ...hydration };
    }
    const nativeType = driveMimeSearchTypes.get(filters?.mimeType);
    if (!filters || viewed || nativeType && itemType != null && itemType !== nativeType) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_rows');
    }
    const searchItemType = nativeType ?? itemType ?? undefined;
    const searchMimeType = nativeType && nativeType !== 'folder' ? filters.mimeType : undefined;
    if (filters.exactName !== undefined && /["\\]/u.test(filters.exactName)) {
      // Quoted literal title tokens are verified for ordinary names. In a
      // folder or Shared with me, the row comparison doesn't need a token.
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_rows');
    }
    const operators = [...(searchItemType ? ['type:' + searchItemType] : []), ...filters.terms];
    if (filters.exactName !== undefined) operators.push('title:' + JSON.stringify(filters.exactName));
    if (apiFilter != null && query) {
      // Repeating a native chip can broaden a conjunction into distinct
      // alternatives. The keyword query can still contain quoted phrases.
      const keywords = query.replace(/"(?:[^"\\]|\\.)*"/gu, '');
      const keys = new Set(operators.map(operator => operator.split(':', 1)[0]));
      if ([...keywords.matchAll(/(?:^|\s)-?(type|owner|is|after|before|title):/giu)].some(([, key]) => keys.has(key.toLowerCase()))) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_rows');
      }
    }
    const targetQuery = operators.length ? [...operators, query?.trim()].filter(Boolean).join(' ') : query;
    // An explicit broad type remains metadata-only. Exact MIME
    // queries can hydrate only when the caller supplied no item type.
    return { ...parseWorkflow(name, JSON.stringify({ query: targetQuery, limit, cursor: cursor ?? undefined })),
      connectorPage: true, ...nameFilter, ...(searchItemType && { searchItemType }),
      ...(searchMimeType && { searchMimeType }), ...(!searchItemType || searchMimeType ? hydration : {}) };
  }
  const sharedDrives = name === 'list-shared-drives';
  if (sharedDrives || driveCollectionCommands.includes(name)) {
    const search = name === 'search-drive';
    const recent = name === 'recent-drive-files';
    if (recent && Object.hasOwn(spec, 'inspectRow')) {
      const { inspectRow: row } = spec;
      if (Object.keys(spec).length !== 1 || !batchRecord(row, ['id', 'name', 'rowIndex'])
        || typeof row.id !== 'string' || !nativeFileId.test(row.id)
        || !literalText(row.name, 300) || !row.name.trim() || !positiveInteger(row.rowIndex)) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      return { kind: 'drive-recent', url: DRIVE + '/drive/recent', collection: true, inspectRow: row };
    }
    const fields = sharedDrives ? ['limit', 'cursor', 'visibility']
      : search ? ['query', 'limit', 'cursor', 'includeDetails'] : ['limit', 'cursor', 'includeDetails'];
    if (Object.keys(spec).some(key => !fields.includes(key))
      || search && (!literalText(spec.query, 300) || !spec.query.trim())
      || sharedDrives && Object.hasOwn(spec, 'visibility') && !['visible', 'hidden'].includes(spec.visibility)
      || Object.hasOwn(spec, 'limit') && (!positiveInteger(spec.limit) || spec.limit > driveCollectionPageMaximum)
      || Object.hasOwn(spec, 'cursor') && (typeof spec.cursor !== 'string' || !pageCursorPattern.test(spec.cursor))
      || Object.hasOwn(spec, 'includeDetails') && typeof spec.includeDetails !== 'boolean') {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const page = new URL(sharedDrives ? '/drive/shared-drives' : search ? '/drive/search' : '/drive/recent', DRIVE);
    if (search) page.searchParams.set('q', spec.query);
    if (page.href.length > 1536) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const kind = sharedDrives ? 'drive-shared-drives' : search ? 'drive-search' : 'drive-recent';
    return { ...spec, kind, url: page.href, collection: true };
  }
  if (name === 'create-file') {
    const { mime_type: mime, title, parent_folder_id: parent, ...extra } = spec;
    if (Object.keys(extra).length || typeof mime !== 'string' || !Object.hasOwn(createMimeKind, mime)
      || parent != null && (typeof parent !== 'string' || !nativeFileId.test(parent))) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const kind = createMimeKind[mime];
    if (!validNewTitle(title, kind)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // An admitted raw folder ID opens the same verified folder route used by
    // the editor-specific commands. The folder UI and final row prove placement.
    return { kind, newTitle: title, ...(parent == null ? {} : { folder: copyFolderAddress(parent) }) };
  }
  if (Object.hasOwn(createKind, name)) {
    const kind = createKind[name];
    if (Object.keys(spec).some(key => key !== 'title' && key !== 'folderUrl')
      || !validNewTitle(spec.title, kind)) throw new EditorFailure('EDITORS_SPEC_INVALID');
    const folder = Object.hasOwn(spec, 'folderUrl') ? editorLink(spec.folderUrl, 'drive-folder') : undefined;
    return { kind, newTitle: spec.title, ...(folder ? { folder } : {}) };
  }
  if (!Object.hasOwn(fields, name)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const visiblePage = name === 'read-document-section' && Object.hasOwn(spec, 'view');
  const documentTabScoped = documentTabCommands.includes(name);
  // Only the connector form requests native paragraph ranges. The ordinary
  // URL view keeps its DOCX-only offsets, including for non-linear bodies.
  const nativeParagraphs = connectorDocument && name === 'read-document-structure' && spec.view === 'text';
  const optional = ['title'];
  if (name === 'format-sheet-range') optional.push(...sheetFontFields);
  if (documentTabScoped) optional.push('tabId');
  if (name === 'read-document' || name === 'read-document-section' && !visiblePage) optional.push('documentTabScope');
  if (name === 'read-document-structure') {
    optional.push('exportedIndexWithin', 'index_within');
    if (nativeParagraphs || spec.view === 'tables' || spec.index_within !== undefined) optional.push('documentTabScope');
    if (connectorDocument && spec.view === 'tables') optional.push('includeTabIds');
  }
  if (name === 'find-exported-document-range') {
    optional.push('instance', 'nativeIndices');
    if (spec.nativeIndices) optional.push('documentTabScope');
  }
  if (name === 'trash-drive-file') optional.push('folderUrl');
  if (name === 'move-drive-file' || name === 'upload-drive-file-version') optional.push('newTitle');
  if (driveFileVersionCommands.includes(name)) optional.push('folderUrl');
  if (name === 'list-drive-file-versions') optional.push('limit', 'cursor');
  if (name === 'fetch-drive-file-version') optional.push('view', 'offset', 'limit');
  const structural = officeStructuralReads.includes(name);
  if (structural) optional.push(...fields[name].filter(key => ['offset', 'view', 'paragraph', 'slide'].includes(key)));
  if (name === 'read-presentation-structure') optional.push('slideId', 'includeSlideIds', 'includePageSize');
  if (name === 'read-sheet-cells') optional.push(...sheetCellReadOptions);
  if (name === 'read-workbook-structure') optional.push('includeSheetIds', 'limit');
  if (name === 'read-workbook-format-rules' || name === 'read-workbook-charts') optional.push('sheet');
  if (editorCopyCommands.includes(name)) {
    optional.push('destination');
    if (name !== 'copy-document') optional.push('newTitle');
  }
  if (folderCopyCommands.includes(name)) optional.push('destinationFolderUrl');
  if (name === 'copy-file') optional.push('sourceFolderUrl');
  if (name === 'append-sheet-rows') optional.push('column');
  if (name === 'duplicate-sheet-in-new-spreadsheet') optional.push('newSheetName');
  if (name === 'read-presentation') optional.push('offset', 'limit', 'view');
  if (name === 'read-drive-folder' || name === 'list-drive-folder-items') optional.push('offset');
  if (['list-drive-folder-page', 'list-file-revisions'].includes(name)) optional.push('limit', 'cursor');
  if (name === 'list-drive-folder-page') optional.push('includeLinks', 'includeDetails');
  if (name === 'resolve-drive-folder-item') optional.push('rowIndex', 'fileId');
  if (['upload-drive-file', 'import-office-file', 'convert-office-file'].includes(name)) optional.push('newTitle');
  if (name === 'find-sheet-rows') optional.push('sheet');
  const required = ['url', ...(visiblePage ? ['view'] : fields[name]).filter(key => !optional.includes(key))];
  if (Object.keys(spec).some(key => !required.includes(key) && !optional.includes(key))
      || required.some(key => !Object.hasOwn(spec, key))
      || (Object.hasOwn(spec, 'title') && typeof spec.title !== 'string')
      || typeof spec.url !== 'string') throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (required.includes('value') && typeof spec.value !== 'string') throw new EditorFailure('EDITORS_SPEC_INVALID');
  // Signed host field checks support single-line values up to 512 code
  // units. Preserve literal spaces and let a blank replacement delete text.
  // Native Docs search compares the already bounded spec with an export.
  // It never types into Find, so its needle may span paragraphs and need
  // not fit the host's single-line input field.
  const exportedSearch = spec.nativeIndices === true && typeof spec.search === 'string';
  const search = exportedSearch ? spec.search.replace(/[\n\t]/gu, ' ') : spec.search;
  if (required.includes('search') && !literalText(search, exportedSearch ? Infinity : 512)
      || required.includes('replacement') && !literalText(spec.replacement, 512, true)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (name === 'replace-document-text-batch' && (!Array.isArray(spec.replacements) || !spec.replacements.length
      || spec.replacements.some(step => !step || Object.keys(step).length !== 2
        || !literalText(step.search, 512) || !literalText(step.replacement, 512, true)))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'insert-document-text') {
    const { index, anchor, text } = spec;
    // The existing signed Find fields take one line and at most 512 units.
    // The native API strips private-use characters instead of inserting them.
    if (!positiveInteger(index) || !literalText(anchor, 512) || !nativeDocumentInsertionText(text)
      || anchor.length + text.length > 512 || /[\u2028\u2029]/u.test(anchor)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
  }
  if (name === 'delete-document-range') {
    const { range, expectedText } = spec;
    if (!range || typeof range !== 'object' || Array.isArray(range) || Object.keys(range).length !== 2
      || !positiveInteger(range.startIndex) || !positiveInteger(range.endIndex) || range.endIndex <= range.startIndex
      || !literalText(expectedText, 512) || expectedText.length !== range.endIndex - range.startIndex) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
  }
  if (name === 'insert-presentation-slides' && (!Array.isArray(spec.insertions)
    // Keep room for all verified native slide references in one response.
    || !spec.insertions.length || spec.insertions.length > 20 || spec.insertions.some(step => !step
      || typeof step !== 'object' || Array.isArray(step) || Object.keys(step).some(key => key !== 'insertionIndex')
      || Object.hasOwn(step, 'insertionIndex') && (!Number.isSafeInteger(step.insertionIndex) || step.insertionIndex < 1)))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'sheet') && !literalText(spec.sheet, 100)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (Object.hasOwn(spec, 'tabId') && (typeof spec.tabId !== 'string' || !nativeDocumentTabId.test(spec.tabId))) {
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  if (Object.hasOwn(spec, 'documentTabScope') && (!['current', 'all'].includes(spec.documentTabScope)
      || spec.documentTabScope === 'all' && spec.tabId !== undefined)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'exportedIndexWithin') && (!Number.isSafeInteger(spec.exportedIndexWithin) || spec.exportedIndexWithin < 0
      || Object.hasOwn(spec, 'paragraph') || spec.view === 'tables')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'index_within') && (!positiveInteger(spec.index_within)
      || Object.hasOwn(spec, 'exportedIndexWithin') || Object.hasOwn(spec, 'paragraph')
      || spec.view !== undefined && !['blocks', 'text'].includes(spec.view))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'instance') && !positiveInteger(spec.instance)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'nativeIndices') && typeof spec.nativeIndices !== 'boolean') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'read-sheet-cells' && invalidSheetCellOptions(spec)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'read-workbook-structure' && (Object.hasOwn(spec, 'includeSheetIds') && typeof spec.includeSheetIds !== 'boolean'
      || spec.view === 'named-ranges' && spec.includeSheetIds === true
      || Object.hasOwn(spec, 'limit') && (spec.includeSheetIds !== true || !positiveInteger(spec.limit)))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'duplicate-sheet-in-new-spreadsheet' && spec.newSheetName != null
      && (!literalText(spec.newSheetName, 100) || !spec.newSheetName.trim())) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (editorCopyCommands.includes(name) && Object.hasOwn(spec, 'destination') && spec.destination !== 'my_drive') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  let destinationFolder;
  if (folderCopyCommands.includes(name) && spec.destinationFolderUrl != null) {
    const value = spec.destinationFolderUrl;
    if (typeof value !== 'string' || Object.hasOwn(spec, 'destination') && ![myDrive, 'root'].includes(value)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    destinationFolder = copyFolderAddress(value);
  }
  if (visiblePage && !['current', 'next', 'previous'].includes(spec.view)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (name === 'read-document-section' && !visiblePage && (!Number.isSafeInteger(spec.offset) || spec.offset < 0
      || !Number.isSafeInteger(spec.limit) || spec.limit < 1)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (name === 'read-presentation' && (Object.hasOwn(spec, 'view')
      && (spec.view !== 'current' || Object.hasOwn(spec, 'offset') || Object.hasOwn(spec, 'limit'))
      || Object.hasOwn(spec, 'limit') && (!Number.isSafeInteger(spec.limit) || spec.limit < 1))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (Object.hasOwn(spec, 'offset') && (!Number.isSafeInteger(spec.offset) || spec.offset < 0)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'list-drive-folder-items' && spec.offset > 1200) throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (name === 'resolve-drive-folder-item') {
    // By position we resolve a previously unknown link. By ID we locate the
    // actual child even if the order changed. Mixing them would silently
    // ignore one of the caller's two different selection criteria.
    const validSelector = Object.hasOwn(spec, 'fileId')
      ? !Object.hasOwn(spec, 'rowIndex') && typeof spec.fileId === 'string' && nativeFileId.test(spec.fileId)
      : Number.isSafeInteger(spec.rowIndex) && spec.rowIndex >= 1 && spec.rowIndex <= 99_999_999;
    if (!validSelector || !literalText(spec.name, 120)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'list-drive-folder-page' && (Object.hasOwn(spec, 'limit')
    && (!positiveInteger(spec.limit) || spec.limit > driveFolderPageMaximum)
    || Object.hasOwn(spec, 'cursor') && (typeof spec.cursor !== 'string' || !pageCursorPattern.test(spec.cursor))
    || Object.hasOwn(spec, 'includeLinks') && typeof spec.includeLinks !== 'boolean'
    || Object.hasOwn(spec, 'includeDetails') && typeof spec.includeDetails !== 'boolean')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (['upload-drive-file', 'upload-drive-file-version', 'import-office-file'].includes(name) && (typeof spec.file !== 'string' || spec.file.length > 4096 || !isAbsolute(spec.file)
    || !literalText(spec.file, 4096) || !displayText(basename(spec.file)))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  // Both Drive upload workflows apply any requested title to verified bytes.
  if (['upload-drive-file', 'upload-drive-file-version'].includes(name)
    && Object.hasOwn(spec, 'newTitle') && !validNewTitle(spec.newTitle, 'drive-file')) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (['list-drive-folder-page', 'resolve-drive-folder-item', 'upload-drive-file'].includes(name)
    && [myDrive, 'root'].includes(spec.url)) {
    // My Drive has no folder ID in its URL. The host pins each observation
    // and the chooser input to this exact page in the selected personal session.
    return { ...spec, kind: 'drive-folder', url: myDrive, collection: true };
  }
  if (['list-drive-file-versions', 'list-file-revisions'].includes(name) && (Object.hasOwn(spec, 'limit')
    && (!Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > 20)
    || Object.hasOwn(spec, 'cursor') && (typeof spec.cursor !== 'string' || !pageCursorPattern.test(spec.cursor)))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'fetch-drive-file-version' && (typeof spec.revisionRef !== 'string' || !pageCursorPattern.test(spec.revisionRef)
    || Object.hasOwn(spec, 'view') && !['text', 'original'].includes(spec.view)
    || Object.hasOwn(spec, 'limit') && (!Number.isSafeInteger(spec.limit) || spec.limit < 1)
    || spec.view === 'original' && (Object.hasOwn(spec, 'offset') || Object.hasOwn(spec, 'limit')))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (structural) {
    const views = name === 'read-document-structure' ? ['blocks', 'text', 'tables', 'footnotes', 'headers-footers', 'text-runs', 'sections']
      : name === 'read-workbook-structure' ? ['named-ranges']
      : presentationReadViews;
    if (Object.hasOwn(spec, 'view') && !views.includes(spec.view)
      || ['footnotes', 'headers-footers', 'text-runs', 'sections'].includes(spec.view)
        && (Object.hasOwn(spec, 'paragraph') || Object.hasOwn(spec, 'exportedIndexWithin'))
      || ['slide', 'paragraph'].some(key => Object.hasOwn(spec, key) && (!Number.isSafeInteger(spec[key]) || spec[key] < 1))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
  }
  const exactKind = { 'read-drive-folder': 'drive-folder', 'list-drive-folder-items': 'drive-folder', 'list-drive-folder-page': 'drive-folder',
    'resolve-drive-folder-item': 'drive-folder', 'download-drive-original': 'drive-file', 'upload-drive-file': 'drive-folder',
    'import-office-file': 'drive-folder', 'convert-office-file': 'drive-folder',
    'upload-drive-file-version': 'drive-file', 'list-drive-file-versions': 'drive-file', 'fetch-drive-file-version': 'drive-file',
    'read-presentation': 'presentation', 'insert-presentation-slides': 'presentation',
    'read-presentation-structure': 'presentation',
    'read-workbook-structure': 'spreadsheets', 'read-workbook-charts': 'spreadsheets',
    'create-presentation-from-template': 'presentation' }[name];
  // These typed source IDs already identify an editor kind. Convert them to
  // native editor links and let the host verify the opened document as usual.
  const sourceKind = documentTabScoped ? 'document' : { 'create-presentation-from-template': 'presentation', 'read-presentation-structure': 'presentation',
    'insert-presentation-slides': 'presentation',
    'duplicate-sheet-in-new-spreadsheet': 'spreadsheets', 'read-sheet-cells': 'spreadsheets', 'insert-sheet-rows': 'spreadsheets',
    'insert-sheet-columns': 'spreadsheets',
    'read-workbook-structure': 'spreadsheets', 'read-workbook-format-rules': 'spreadsheets', 'read-workbook-charts': 'spreadsheets' }[name];
  const rawId = nativeFileId.test(spec.url);
  if (rawId && ['read-drive-metadata', 'list-file-revisions', 'rename-file'].includes(name)) {
    // Let the user's Drive UI choose the resource type. The requested ID
    // still has to match the browser's verified destination after redirect.
    if (name === 'rename-file' && !validNewTitle(spec.newTitle, 'drive-file')) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { ...spec, id: spec.url, url: `${DRIVE}/open?id=${spec.url}`, openByDriveId: true };
  }
  const source = sourceKind && rawId ? `${EDITORS}/${sourceKind}/d/${spec.url}/edit`
    : (driveFileVersionCommands.includes(name) || name === 'move-drive-file') && rawId ? `${DRIVE}/file/d/${spec.url}/view` : spec.url;
  // My Drive has no folder ID. Normalize the parent here so both Office
  // commands still validate the extension, title and original file below.
  let link = ['import-office-file', 'convert-office-file'].includes(name) ? copyFolderAddress(source)
    : editorLink(source, exactKind ?? (name.includes('document') ? 'document' : name.includes('sheet') ? 'spreadsheets' : undefined));
  if (documentTabScoped && spec.tabId !== undefined) link = bindDocumentTab(link, spec.tabId);
  if (name === 'delete-document-range' || name === 'insert-document-text') {
    if (!new URL(link.url).searchParams.has('tab')) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return { ...spec, ...link };
  }
  const nativeDocumentIndex = nativeParagraphs || spec.index_within !== undefined || spec.nativeIndices === true;
  const requiresDocumentTabIdentity = nativeDocumentIndex || spec.includeTabIds === true;
  const allDocumentTabs = requiresDocumentTabIdentity && spec.documentTabScope === 'all';
  if (requiresDocumentTabIdentity && new URL(link.url).searchParams.has('tab') === allDocumentTabs) {
    // Neither native indices nor per-table tab IDs can come from an
    // unscoped export. Whole-document reads verify each tab separately.
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  if (name === 'read-drive-metadata') return driveMetadataSpec(link, spec.title);
  if (name === 'trash-drive-file') {
    const folder = Object.hasOwn(spec, 'folderUrl') ? copyFolderAddress(spec.folderUrl) : undefined;
    if (folder?.id === link.id) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return { ...driveMetadataSpec(link, spec.title), ...(folder && { folder }) };
  }
  if (name === 'move-drive-file') {
    if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
    if (spec.newTitle !== undefined && !validNewTitle(spec.newTitle, 'drive-file')) throw new EditorFailure('EDITORS_SPEC_INVALID');
    // My Drive has no folder ID. Its source observations use the same
    // exact page attestation as an ordinary listing of the personal root.
    const sourceFolder = [myDrive, 'root'].includes(spec.sourceFolderUrl)
      ? { kind: 'drive-folder', url: myDrive, collection: true }
      : editorLink(spec.sourceFolderUrl, 'drive-folder');
    return { ...driveMetadataSpec(link, spec.title), sourceFolder,
      destinationFolder: editorLink(spec.destinationFolderUrl, 'drive-folder'),
      ...(spec.newTitle === undefined ? {} : { newTitle: spec.newTitle }) };
  }
  if (name === 'copy-file' || name === 'create-presentation-from-template') {
    // Both operations copy the entire file. Strip the presentation position
    // and tab selectors, while keeping any resource key in the navigation URL.
    const root = new URL(link.url);
    root.search = '';
    root.hash = '';
    link.url = root.href;
    if (link.navigationUrl) {
      const navigation = new URL(link.navigationUrl);
      navigation.searchParams.delete('tab');
      navigation.searchParams.delete('gid');
      navigation.hash = '';
      link.navigationUrl = navigation.href;
    }
  }
  const ordinaryCopy = name === 'copy-file' && link.kind === 'drive-file';
  if (ordinaryCopy) {
    // The connector has no source-folder field. The personal root is the
    // first place to check; a nested folder must come from native navigation
    // on the exact selected file in the same browser session.
    const { sourceFolderUrl = 'root' } = spec;
    if (typeof sourceFolderUrl !== 'string') throw new EditorFailure('EDITORS_SPEC_INVALID');
    const sourceFolder = copyFolderAddress(sourceFolderUrl);
    // The move picker binds a named destination to its folder ID. My Drive
    // can still be the source, including for a copy that stays in the root.
    if ((destinationFolder?.collection || spec.destination === 'my_drive') && !sourceFolder.collection) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    if (spec.newTitle != null && !validNewTitle(spec.newTitle, 'drive-file')) throw new EditorFailure('EDITORS_SPEC_INVALID');
    return { ...spec, ...link, sourceFolder,
      ...(destinationFolder && destinationFolder.url !== sourceFolder.url ? { destinationFolder } : {}) };
  }
  if (Object.hasOwn(spec, 'sourceFolderUrl') && name === 'copy-file') throw new EditorFailure('EDITORS_SPEC_INVALID');
  if (editorCopyCommands.includes(name) && !['document', 'spreadsheets', 'presentation'].includes(link.kind)) {
    throw new EditorFailure('EDITORS_TARGET_INVALID');
  }
  if (name === 'import-office-file') {
    const format = officeFormat(basename(spec.file));
    if (!format || Object.hasOwn(spec, 'newTitle') && !validNewTitle(spec.newTitle, officeImport[format].kind)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    return { ...spec, ...link, format };
  }
  if (name === 'convert-office-file') {
    const format = literalText(spec.originalName, 240) && officeFormat(spec.originalName);
    if (!format || Object.hasOwn(spec, 'newTitle') && !validNewTitle(spec.newTitle, officeImport[format].kind)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const original = editorLink(spec.originalUrl);
    if (!['drive-file', officeImport[format].kind].includes(original.kind)) throw new EditorFailure('EDITORS_TARGET_INVALID');
    return { ...spec, ...link, format, original };
  }
  if (driveFileVersionCommands.includes(name) && Object.hasOwn(spec, 'folderUrl')) {
    link.folder = editorLink(spec.folderUrl, 'drive-folder');
  }
  const revisionReference = name === 'select-file-revision' || name === 'copy-file-revision';
  if (name === 'list-file-revisions' && link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
  if (revisionReference) {
    if (!['document', 'spreadsheets', 'presentation'].includes(link.kind)) throw new EditorFailure('EDITORS_TARGET_INVALID');
    if (Object.hasOwn(spec, 'limit') && (!Number.isSafeInteger(spec.limit) || spec.limit < 1 || spec.limit > 20)
      || Object.hasOwn(spec, 'cursor') && (typeof spec.cursor !== 'string' || !pageCursorPattern.test(spec.cursor))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
  }
  if (revisionReference && (typeof spec.revisionRef !== 'string' || !pageCursorPattern.test(spec.revisionRef))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (name === 'list-file-revisions' || revisionReference) {
    // History belongs to the whole file even when the caller supplied a tab.
    const root = new URL(link.url);
    root.search = '';
    root.hash = '';
    link.url = root.href;
    if (link.navigationUrl) {
      const navigation = new URL(link.navigationUrl);
      navigation.searchParams.delete('tab');
      navigation.searchParams.delete('gid');
      navigation.hash = '';
      link.navigationUrl = navigation.href;
    }
  }
  if (link.kind === 'spreadsheets') useSpreadsheetTabNavigation(link);
  if (name === 'read-presentation-structure') {
    const fragment = nativeSlideAnchor(source);
    if (Object.hasOwn(spec, 'slideId') && (typeof spec.slideId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/u.test(spec.slideId)
      || spec.slide !== undefined || fragment && fragment !== spec.slideId)
      || ['includeSlideIds', 'includePageSize'].some(key => Object.hasOwn(spec, key) && typeof spec[key] !== 'boolean')) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    // Keep an explicit legacy position positional even when its link happens
    // to open another slide. Without a position, a native anchor is exact.
    const slideId = spec.slideId ?? (spec.slide === undefined ? fragment : undefined);
    if (slideId !== undefined) {
      const navigation = new URL(link.navigationUrl ?? link.url);
      navigation.hash = 'slide=id.' + slideId;
      return { ...spec, ...link, slideId, navigationUrl: navigation.href, slideReference: `${link.url}#slide=id.${slideId}` };
    }
  }
  if (name === 'insert-sheet-rows' || name === 'insert-sheet-columns') {
    const rows = name === 'insert-sheet-rows';
    const first = rows ? spec.beforeRow : spec.beforeColumn;
    const count = rows ? spec.rowCount : spec.columnCount;
    if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(count) || count < 1) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const last = first + count - 1;
    const cell = position => rows ? 'A' + position : lettersForColumn(position) + '1';
    // The width (or height) of the native selection sets the insertion count.
    const address = count === 1 ? cell(first) : cell(first) + ':' + cell(last);
    parseRange(address, { maximumCells: Infinity });
    return { ...spec, ...link, address, ...(rows ? { lastRow: last } : { lastColumn: last }) };
  }
  if (name === 'write-sheet-formula') {
    if (typeof spec.cell !== 'string' || !/^\$?[A-Za-z]{1,3}\$?[1-9]\d{0,7}$/u.test(spec.cell)
        || !validSheetFormula(spec.formula)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const bounds = parseRange(spec.cell);
    const cell = lettersForColumn(bounds.startColumn) + bounds.startRow;
    return { ...spec, ...link, cell, bounds };
  }
  if (name === 'write-sheet-formulas') {
    const bounds = parseRange(spec.range, { maximumCells: Infinity });
    const { startRow, endRow, startColumn, endColumn } = bounds;
    const { formulas } = spec;
    // Match the native selection and clipboard dimensions before opening the
    // browser. A paste with a differently sized selection can tile its data.
    if (!Array.isArray(formulas) || formulas.length !== endRow - startRow + 1
        || formulas.some(row => !Array.isArray(row) || row.length !== endColumn - startColumn + 1 || !row.every(validSheetFormula))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const start = lettersForColumn(startColumn) + startRow;
    const end = lettersForColumn(endColumn) + endRow;
    return { ...spec, ...link, bounds, address: start === end ? start : `${start}:${end}` };
  }
  if (name === 'format-sheet-range') {
    const font = Object.fromEntries(Object.entries(spec).filter(([field]) => sheetFontFields.includes(field)));
    if (link.kind !== 'spreadsheets' || !Object.keys(font).length || Object.values(font).some(value => typeof value !== 'boolean')) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const bounds = parseRange(spec.range);
    const first = lettersForColumn(bounds.startColumn) + bounds.startRow;
    const last = lettersForColumn(bounds.endColumn) + bounds.endRow;
    return { ...spec, ...link, bounds, font, address: first === last ? first : `${first}:${last}` };
  }
  if (name === 'append-sheet-rows' || name === 'write-sheet-range') {
    const overwrite = name === 'write-sheet-range';
    // Standalone append takes literal text, including leading zeroes and
    // formula-like strings. Overwrite also accepts typed numbers and booleans.
    const validValue = value => typeof value === 'string' ? value.isWellFormed() && !value.includes('\0')
      : overwrite && (typeof value === 'boolean' || Number.isFinite(value));
    const { rows, column = 'A' } = spec;
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0]) || !rows[0].length
        || !rows.every(row => Array.isArray(row) && row.length === rows[0].length && row.every(validValue))) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    if (overwrite) {
      // The requested range and the clipboard block must have the same size.
      const bounds = parseRange(spec.range, { maximumCells: Infinity });
      if (rows.length !== bounds.endRow - bounds.startRow + 1
          || rows[0].length !== bounds.endColumn - bounds.startColumn + 1) {
        throw new EditorFailure('EDITORS_SPEC_INVALID');
      }
      return { ...spec, ...link, bounds };
    }
    if (rows.at(-1).every(value => value === '') || typeof column !== 'string' || !/^[A-Z]{1,3}$/u.test(column)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
    const { startColumn } = parseRange(column + '1');
    parseRange(lettersForColumn(startColumn + rows[0].length - 1) + '1');
    return { ...spec, ...link, column, startColumn };
  }
  if (name !== 'upload-drive-file' && Object.hasOwn(spec, 'newTitle') && (link.kind === 'drive-folder' && name === 'rename-file'
      || !validNewTitle(spec.newTitle, link.kind))) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (required.includes('range')) {
    const bounds = parseRange(spec.range);
    if (Object.hasOwn(spec, 'column') && (!Number.isSafeInteger(spec.column) || spec.column < bounds.startColumn || spec.column > bounds.endColumn)) {
      throw new EditorFailure('EDITORS_SPEC_INVALID');
    }
  }
  return { ...spec, ...link, ...(destinationFolder ? { destinationFolder } : {}),
    ...(allDocumentTabs && { allDocumentTabs: true }),
    ...(nativeParagraphs && { nativeParagraphs: true }),
    ...(connectorDocument && nativeDocumentIndex && !nativeParagraphs && { connectorRange: true }),
    ...(connectorDocumentText ? { connectorDocumentText: true } : {}) };
}

// Chromium collapses spaces and caps the displayed title at 240 characters.
// Validate new names against the actual field-check and read-back contracts.
const displayText = value => value.replace(/\s+/gu, ' ').trim();
// A navigation control can be rendered as an anchor or a button. Match
// both in the same frame so the usual ambiguity check spans both roles,
// including when Chromium has to filter a large control list by label.
const matchesRole = (actual, allowed) => Array.isArray(allowed) ? allowed.includes(actual) : actual === allowed;
function validNewTitle(value, kind) {
  return literalText(value, 512) && displayText(value).length > 0
    && displayText(value).length + 3 + Math.max(...titleLabels[kind].map(label => label.length)) <= 240;
}

// The native frame supplies both the title and the canonical document link.
function visibleEditorTitle(value, kind) {
  const suffix = titleLabels[kind].flatMap(label => [' - ', ' – '].map(separator => separator + label))
    .find(label => typeof value === 'string' && value.endsWith(label));
  return suffix ? value.slice(0, -suffix.length) : value ?? '';
}

const findMenu = /^(?:Find and replace|Найти и заменить)(?: [⌘Ctrl].*)?$/u;
const downloadMenu = /^(?:Download|Скачать)(?: [►▸])?$/u;
const findOptions = (kind, matchCase, searchByRegex) => kind === 'presentation'
  ? [[UI.matchCase, matchCase]]
  : [[UI.regex, searchByRegex], [UI.accents, false], [UI.matchCase, matchCase]];

function googleSignInPage(frame) {
  // The host can report a perfectly healthy Chromium session on Google's
  // account chooser. A toolbar link or a file named "Sign in" is insufficient.
  return frame?.kind === 'trelio.browser-text/v1'
    && /^(?:Sign in\s*[-–]\s*Google Accounts|Google (?:Docs|Drive):\s*Sign[ -]in|Вход\s*[-–]\s*Аккаунты Google|Google (?:Документы|Диск):\s*вход в систему)$/iu.test(frame.title ?? '');
}

function documentAccessRequired(frame) {
  if (frame?.state === 'error') {
    return frame.reason === 'http_document_failure' && [EDITORS, DRIVE, 'https://accounts.google.com'].includes(frame.origin)
      && [401, 403].includes(frame.httpStatus)
      || frame.authenticationDiagnostic === 'password_form_visible';
  }
  if (frame?.kind !== 'trelio.browser-text/v1') return false;
  // A public editor can offer Sign in in its toolbar. Require the dedicated
  // Google sign-in page or the access page's own message, not that control.
  return googleSignInPage(frame)
    || !frame.documentReference
      && /^(?:You need access|Вам нужен доступ|У вас нет доступа|Войдите, чтобы продолжить)\s*$/imu.test(frame.text ?? '');
}

function labelledOption(label, prefix) {
  return label === prefix || (label.startsWith(prefix + ' (') && label.endsWith(')'));
}

class Editor {
  constructor(perform, spec, platform, directRead) {
    this.perform = perform;
    this.spec = spec;
    this.url = spec.url;
    this.navigationUrl = spec.navigationUrl;
    this.platform = platform;
    this.directRead = directRead;
    this.restoreReadTargetAfterDownload = directRead;
    this.sessionId = null;
    this.stage = 'preflight';
  }

  async call(operation, args) {
    return this.acceptReady(operation, await this.perform(operation, args));
  }

  acceptReady(operation, value) {
    if (this.directRead && this.stage === 'document_navigation' && documentAccessRequired(value)) {
      throw new EditorFailure('EDITORS_DOCUMENT_ACCESS_REQUIRED', this.stage, 'not_dispatched', browserFailure(operation, value));
    }
    if (value?.state !== 'ready') {
      const codes = { document_blocked: 'EDITORS_DOCUMENT_BLOCKED', attachment_unsupported: 'EDITORS_EXPORT_UNVERIFIED',
        attachment_link_required: 'EDITORS_UI_UNSUPPORTED', attachment_too_large: 'EDITORS_RESULT_TOO_LARGE' };
      const code = value?.state === 'manual_input_required' ? 'EDITORS_MANUAL_INPUT_REQUIRED' : codes[value?.reason];
      throw new EditorFailure(code || 'EDITORS_BROWSER_UNAVAILABLE', this.stage, 'not_dispatched', browserFailure(operation, value));
    }
    this.pinSession(value);
    return value;
  }

  pinSession(value) {
    if (typeof value.sessionId !== 'string' || this.sessionId && value.sessionId !== this.sessionId) {
      throw new EditorFailure('EDITORS_SESSION_CHANGED', this.stage);
    }
    this.sessionId = value.sessionId;
  }

  async readFrame(args = {}) {
    const params = { ...(args.controlMatch || args.readOrderedItems ? {} : { includeControls: true }), ...args,
      ...(this.spec.collection ? { expectedPageUrl: this.collectionPageUrl ?? this.url } : {}) };
    const first = await this.perform('read-text', params);
    if (first?.state !== 'error' || first.reason !== 'stale_frame' || args.controlMatch?.withinSelectedItem) return first;
    // Chromium retired only this observation. Sample the same session once
    // more, with no navigation, old frame token or input to repeat.
    this.pinSession(first);
    const second = await this.perform('read-text', params);
    if (second?.sessionId !== this.sessionId) throw new EditorFailure('EDITORS_SESSION_CHANGED', this.stage);
    return second;
  }

  async observe(args = {}, { allowNewSheet = false } = {}) {
    const frame = this.acceptReady('read-text', await this.readFrame(args));
    return this.verifyTarget(frame, allowNewSheet);
  }

  verifyTarget(frame, allowNewSheet = false) {
    if (this.spec.collection) {
      if (frame.pageVerified !== true) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
      return frame;
    }
    let observed;
    try { observed = editorLink(frame.documentReference, this.spec.kind); }
    catch { throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage); }
    if (this.spec.openByDriveId) {
      // A shortcut can open a different file. Its properties must never be
      // returned as the properties of the ID that the user supplied.
      if (observed.id !== this.spec.id) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
      return frame;
    }
    const target = new URL(this.url);
    const address = new URL(observed.url);
    if (target.pathname !== address.pathname
      || this.spec.slideReference && frame.documentReference !== this.spec.slideReference
      || (!allowNewSheet && target.hash && target.hash !== address.hash) || (target.search && target.search !== address.search)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
    }
    // A link without a selector opens the active tab. Use the tab the
    // browser actually reports for all following controls and read-back.
    if (!allowNewSheet) this.url = observed.url;
    return frame;
  }

  verifyTitle(frame, expected = this.spec.title) {
    // A title supplied by the caller is an extra check on the initial file.
    // A rename during later observations does not change the file identity.
    if (expected !== undefined && visibleEditorTitle(frame.title, this.spec.kind) !== displayText(expected)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
    }
    return frame;
  }

  requireActiveSheet() {
    // Only operations on the active tab need a gid. Check at the point of
    // use, after a whole-book URL has had a chance to resolve it.
    if (!new URL(this.url).hash) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
  }

  async reopen() {
    return this.navigate(this.navigationUrl ?? this.url, { knownEditor: true });
  }

  async openExactEditor(wholeFile = false) {
    this.stage = 'document_observation';
    const frame = await this.readFrame();
    // Keep an exact live editor instead of interrupting its autosave with a
    // page reload. Reuse only the requested URL with its selector;
    // a bare file link may need navigation to Google's default tab.
    // A protected refusal must never turn into a navigation or an input.
    const closed = !this.sessionId && (frame?.state === 'closed'
      || frame?.state === 'error' && frame.reason === 'session_closed');
    if (frame?.state !== 'preparing' && !closed) {
      const ready = this.acceptReady('read-text', frame);
      if (ready.kind !== 'trelio.browser-text/v1') throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
      const sameFile = ready.documentReference && wholeFile
        && new URL(ready.documentReference).pathname === new URL(this.url).pathname;
      if (ready.documentReference === this.url || sameFile) return this.verifyTitle(this.verifyTarget(ready));
    }
    this.stage = 'document_navigation';
    return this.verifyTitle(await this.reopen());
  }

  async readDriveLocation(rejected) {
    // This passive read can explain a redirect, never supply list contents
    // or a usable frameId. call() checks the owner before we trust the title.
    const location = await this.call('read-text', { includeControls: false });
    if (!location.documentReference && googleSignInPage(location)) {
      throw new GoogleSignInRequired('EDITORS_MANUAL_INPUT_REQUIRED', this.stage, 'not_dispatched',
        browserFailure('read-text', rejected ?? location));
    }
    return location.pageUrl;
  }

  async observeNavigation(frame) {
    if (['drive-shared-drives', 'drive-shared-with-me', 'drive-trash', 'drive-settings'].includes(this.spec.kind)) {
      // These collections can commit with the first account slot in the
      // address. Pin row observations to the actual verified public route.
      const actual = frame?.pageUrl ?? await this.readDriveLocation();
      const slotZero = this.url.replace(`${DRIVE}/drive/`, `${DRIVE}/drive/u/0/`);
      if (actual !== undefined && actual !== this.url && actual !== slotZero) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', this.stage);
      }
      // Without a public address the host still has to attest the canonical
      // page before any row or input can be used.
      this.collectionPageUrl = actual ?? this.url;
    }
    if (!this.spec.collection) return this.observe();
    const observed = await this.readFrame();
    if (observed?.state === 'error' && observed.reason === 'stale_frame') {
      // A redirect to the account chooser also rejects both URL-bound
      // observations. Keep the original refusal unless we identify sign-in.
      const actual = await this.readDriveLocation(observed);
      if (this.url === myDrive && actual === DRIVE + '/drive/u/0/my-drive') {
        // Drive can insert the default account slot while opening My Drive.
        // Match controls against that exact URL, including on the next read.
        this.collectionPageUrl = actual;
        return this.observe();
      }
    }
    return this.verifyTarget(this.acceptReady('read-text', observed));
  }

  async navigate(url, { knownEditor = false } = {}) {
    // A cold owner can acknowledge navigation before the browser boots.
    // Wait for this original dispatch; never re-issue it as a retry.
    let operation = 'navigate';
    let started = await this.perform(operation, { url });
    if (started?.state === 'preparing') {
      const until = performance.now() + 25_000;
      do {
        operation = 'wait';
        started = await this.perform(operation, {});
        if (knownEditor && started?.state === 'saved_unverified' && typeof started.sessionId === 'string') {
          // Older hosts can return the live owner's general profile status in
          // place of the initial navigation result. Check the original owner
          // and exact target using one read. A stored snapshot without an owner
          // is insufficient, and a browser refusal still reaches the caller.
          this.pinSession(started);
          return this.observeNavigation(started);
        }
        if (!['preparing', 'saved_unverified'].includes(started?.state)) break;
        await delay(250);
      } while (performance.now() < until);
    }
    if (knownEditor && started?.state === 'error' && started.reason === 'stale_frame') {
      // The exact navigation already ran. Only refresh its observation; never
      // issue another navigation or change tabs. The fresh frame must identify
      // the intended file and its selector before the workflow may proceed.
      this.pinSession(started);
    } else this.acceptReady(operation, started);
    return knownEditor ? this.observeNavigation(started) : started;
  }

  async control(labels, role, query = undefined, predicate = () => true, allowMissing = false) {
    const frame = await this.observe(query ? { controlQuery: query } : {});
    const controls = frame.controls.filter(item => matchesRole(item.role, role) && (typeof labels === 'function'
      ? labels(item.label) : labels instanceof RegExp ? labels.test(item.label) : labels.includes(item.label)) && predicate(item));
    if (frame.nextControlsOffset !== null || frame.scanLimited || controls.length > 1 || !allowMissing && controls.length === 0) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
    }
    return { frame, item: controls[0] ?? null };
  }

  async localized(labels, role, allowMissing = false, initialFrame) {
    // Both translations describe the same control. Prefer the visible match
    // in the actual frame, irrespective of the file's title or UI language.
    const frame = initialFrame ?? await this.observe();
    const matches = frame.controls.filter(item => matchesRole(item.role, role) && labels.includes(item.label));
    if (!frame.scanLimited && frame.nextControlsOffset === null) {
      if (matches.length === 1 || allowMissing && !matches.length) return { frame, item: matches[0] ?? null };
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
    }
    // On large pages filter before Chromium paginates controls. Keep the
    // unfiltered frame for inventories and the latest observation for callers
    // that need to tell whether a transient page state appeared meanwhile.
    let lastFrame = frame;
    for (const label of labels) {
      const found = await this.control(labels, role, label, undefined, true);
      if (found.item) return found;
      lastFrame = found.frame;
    }
    if (allowMissing) return { frame, item: null, lastFrame };
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
  }

  async findInScrollablePage(lookup, { direction = 1 } = {}) {
    // Only opt in on a stable page with a known central scroll surface.
    // An absent menu item or optional dialog must never move the document.
    // lookup checks the session and target on each observation and rejects
    // ambiguous matches. Do not scroll past a visible but unchecked control.
    for (let wheels = 0; ; wheels++) {
      const current = await lookup(wheels);
      if (current.item) return current;
      // A filtered read may have retired the initial frame. Use the latest
      // token for the wheel, then reacquire the control and its actual state.
      const { frameId, width, height } = current.lastFrame ?? current.frame;
      if (wheels === 3 || !width || !height) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
      await this.call('scroll', { frameId, x: Math.floor(width / 2), y: Math.floor(height * .55),
        deltaY: direction * Math.min(1600, Math.ceil(height * .65)) });
      // Chromium acknowledges wheel input before the next paint. Overlap
      // the windows so a short control near their boundary is still seen.
      await delay(120);
    }
  }

  async click({ frame, item }) {
    return this.call('click', { frameId: frame.frameId, x: item.x, y: item.y });
  }

  async menuControl(name, legacy) {
    if (this.controlMatchEnabled) {
      const controlMatch = editorMenuMarkers[name];
      const frame = this.verifyTarget(this.acceptReady('read-text', await this.perform('read-text', { controlMatch })));
      if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length > 1) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', this.stage);
      }
      if (frame.controls.length === 1) return { frame, item: frame.controls[0], marked: true };
    }
    return legacy();
  }

  async setField(labels, value, id, observedControl) {
    const control = observedControl ?? await this.localized(labels, 'textbox');
    await this.click(control);
    const frame = await this.observe();
    await this.call('key', { frameId: frame.frameId, key: this.platform === 'darwin' ? 'Meta+A' : 'Control+A' });
    const entry = await this.observe();
    if (value === '') await this.call('key', { frameId: entry.frameId, key: 'Backspace' });
    else await this.call('type-text', { frameId: entry.frameId, text: value });
    return { id, label: control.item.label, match: 'equals', values: [value] };
  }

  async openFindDialog(matchCase = true, searchByRegex = false) {
    const edit = await this.menuControl('edit', () => this.localized(UI.edit, 'menuitem'));
    await this.click(edit);
    const primary = UI.findReplace[Number(edit.item.label === UI.edit[1])];
    await this.click(await this.control(findMenu, 'menuitem', primary));
    // These toggles are potentially remembered by Google, including the
    // live default to ignore accents. Read them again on the final frame.
    for (const [aliases, expected] of findOptions(this.spec.kind, matchCase, searchByRegex)) {
      const prefix = aliases[Number(primary === UI.findReplace[1])];
      const toggle = await this.control(label => labelledOption(label, prefix), 'checkbox', prefix);
      if (typeof toggle.item.checked !== 'boolean') throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED');
      if (toggle.item.checked !== expected) await this.click(toggle);
    }
  }

  async count(checks, matchCase = true, searchByRegex = false) {
    const frame = await this.observe({ checks });
    if (frame.scanLimited || frame.nextOffset !== null || checks.some(check =>
      !frame.fieldChecks?.some(result => result.id === check.id && result.state === 'matches'))) {
      throw new EditorFailure('EDITORS_FIND_UNVERIFIED');
    }
    if (!findOptions(this.spec.kind, matchCase, searchByRegex).every(([aliases, expected]) => {
      const matching = frame.controls.filter(item => item.role === 'checkbox' && aliases.some(prefix => labelledOption(item.label, prefix)));
      return matching.length === 1 && matching[0].checked === expected;
    })) throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED');
    const counts = frame.text.split('\n').flatMap(line => {
      const match = /^\s*(\d+)\s+(?:из|of)\s+(\d+)\s*$/u.exec(line);
      return match ? [[Number(match[1]), Number(match[2])]] : [];
    });
    if (counts.length !== 1 || counts[0][0] > counts[0][1] || !Number.isSafeInteger(counts[0][1])) throw new EditorFailure('EDITORS_FIND_UNVERIFIED');
    return { count: counts[0][1], frame };
  }

  async closeFindDialog() {
    await this.click(await this.localized(UI.close, 'button'));
  }

  async findCount(text) {
    const field = await this.setField(UI.find, text, 'search');
    const result = await this.count([field]);
    return result.count;
  }

  async waitForSave(frame) {
    const saved = /^(?:Статус (?:документа|презентации): Сохранено на Диске|(?:Document|Presentation) status: Saved to Drive)[.! ]*$/u;
    const russian = /Google (?:Таблицы|Документы|Презентации)$/u.test(frame.title);
    const query = russian ? 'Статус' : 'status';
    const until = performance.now() + 12_000;
    do {
      const status = await this.observe({ controlQuery: query });
      if (status.controls.some(item => item.role === 'button' && saved.test(item.label))) return;
      await delay(250);
    } while (performance.now() < until);
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

async function renameFile(editor, newTitle) {
  const rename = await editor.localized(UI.rename, 'textbox');
  await editor.click(rename);
  const previous = await editor.observe();
  await editor.call('key', { frameId: previous.frameId, key: editor.platform === 'darwin' ? 'Meta+A' : 'Control+A' });
  const frame = await editor.observe();
  const check = { id: 'title', label: rename.item.label, match: 'equals', values: [newTitle] };
  try {
    // Title fields can save on blur; treat the first typing as the possible
    // mutation. No retry can follow an ambiguous native reply.
    await editor.call('type-text', { frameId: frame.frameId, text: newTitle });
    const interim = await editor.observe({ checks: [check] });
    if (!interim.fieldChecks?.some(value => value.id === check.id && value.state === 'matches')) throw Error('unverified title input');
    await editor.call('key', { frameId: interim.frameId, key: 'Enter' });
    await editor.waitForSave(interim);
    editor.verifyTitle(await editor.reopen(), newTitle);
    return { outcome: 'verified', title: newTitle, url: editor.url };
  } catch {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

function originalRenameDialog(frame) {
  const [heading] = frame.text.split('\n');
  if (!UI.rename.includes(heading) || frame.scanLimited || frame.nextControlsOffset !== null) return null;
  const buttons = frame.controls.filter(item => item.role === 'button');
  const confirm = buttons.filter(item => UI.confirmRename.includes(item.label));
  const cancel = buttons.filter(item => UI.cancelRename.includes(item.label));
  // The viewed binary has no editable body. Google opens its own modal and
  // focuses the only field; the modal's two actions fence input to the name.
  return confirm.length === 1 && cancel.length === 1 ? confirm[0] : null;
}

async function waitForDriveObservation(editor, frame, matches) {
  const until = performance.now() + 6_000;
  while (!matches(frame) && performance.now() < until) {
    // The viewer publishes the file title before it mounts the chrome.
    // Observe the exact same file until its native controls are present.
    await delay(180);
    frame = await editor.observe();
  }
  if (!matches(frame)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  return frame;
}

async function renameDriveOriginal(editor, opened, newTitle) {
  const oldTitle = visibleEditorTitle(opened.title, 'drive-file');
  const verified = () => ({ outcome: 'verified', id: editor.spec.id, title: newTitle, url: editor.url });
  if (oldTitle === displayText(newTitle)) return verified();
  editor.stage = 'drive_rename_open';
  const names = [`Rename file ${oldTitle}`, `Переименовать файл ${oldTitle}`];
  await waitForDriveObservation(editor, opened, frame => frame.controls.some(item => item.role === 'menuitem' && UI.file.includes(item.label)
    || item.role === 'button' && names.includes(item.label)));
  const toolbar = names.every(name => name.length <= 120) ? await editor.localized(names, 'button', true) : null;
  if (toolbar?.item) {
    await editor.call('click', { frameId: toolbar.frame.frameId, x: toolbar.item.x, y: toolbar.item.y,
      expectedButtonLabel: toolbar.item.label });
  } else {
    // The accessible title button has a bounded label. The native File
    // menu presents the same action without requiring the full filename.
    await editor.click(await editor.localized(UI.file, 'menuitem'));
    await editor.click(await editor.localized(UI.rename, 'menuitem'));
  }
  let frame = await waitForDriveObservation(editor, await editor.observe(), originalRenameDialog);
  await editor.call('key', { frameId: frame.frameId, key: editor.platform === 'darwin' ? 'Meta+A' : 'Control+A' });
  frame = await editor.observe();
  if (!originalRenameDialog(frame)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  try {
    await editor.call('type-text', { frameId: frame.frameId, text: newTitle });
    frame = await editor.observe();
    const confirm = originalRenameDialog(frame);
    if (!confirm) throw Error('unverified rename dialog');
    await editor.call('click', { frameId: frame.frameId, x: confirm.x, y: confirm.y, expectedButtonLabel: confirm.label });
  } catch {
    // After typing or clicking, only read-back can establish the outcome.
    // A native acknowledgement can be lost after Drive has saved the title.
  }
  editor.stage = 'readback';
  try {
    const until = performance.now() + 8_000;
    do {
      frame = await editor.observe();
      if (!originalRenameDialog(frame) && visibleEditorTitle(frame.title, 'drive-file') === displayText(newTitle)) {
        editor.verifyTitle(await editor.reopen(), newTitle);
        return verified();
      }
      await delay(250);
    } while (performance.now() < until);
  } catch { /* The same file could not be confirmed after the original input. */ }
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
}

async function renameByDriveId(resolver, spec, labelledButton) {
  resolver.stage = 'drive_rename_target';
  const opened = await resolver.reopen();
  const link = editorLink(opened.documentReference);
  if (link.kind === 'drive-folder' || !validNewTitle(spec.newTitle, link.kind)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID', resolver.stage);
  }
  if (link.kind === 'drive-file' && !labelledButton) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', resolver.stage);

  // The resolver already compared the requested ID with the redirected
  // page. Reuse that frame and session for the kind-specific native action.
  const target = new Editor(resolver.perform, { ...link, title: spec.title }, resolver.platform);
  target.pinSession(opened);
  target.verifyTitle(target.verifyTarget(opened));
  try {
    if (link.kind === 'drive-file') return await renameDriveOriginal(target, opened, spec.newTitle);
    return { ...await renameFile(target, spec.newTitle), id: link.id };
  } catch (error) {
    // Read-back after an uncertain rename starts with the already verified
    // file, without another attempt to apply the requested name.
    if (error instanceof EditorFailure && error.outcome === 'unknown') error.reference = link.url;
    throw error;
  }
}

const drivePropertyNames = {
  'Тип': 'typeDisplay', 'Type': 'typeDisplay',
  'Размер': 'sizeDisplay', 'Size': 'sizeDisplay',
  'Занимает': 'storageDisplay', 'Storage used': 'storageDisplay',
  'Местоположение': 'location', 'Location': 'location',
  'Владелец': 'ownerDisplay', 'Owner': 'ownerDisplay',
  'Изменено': 'modifiedDisplay', 'Modified': 'modifiedDisplay',
  'Создано': 'createdDisplay', 'Создан': 'createdDisplay', 'Created': 'createdDisplay',
  'Открыто': 'openedDisplay', 'Opened': 'openedDisplay',
};

function addExactDriveSize(properties) {
  // Exact byte counts can contain locale-specific grouping. A rounded
  // KB/MB value, a decimal, or inconsistent grouping stays display text.
  const bytes = /^((?:\d{1,3}([ ,])\d{3}(?:\2\d{3})*|\d+)) (?:байт(?:а|ов)?|bytes?|Б|B)$/u
    .exec(displayText(properties.sizeDisplay ?? ''));
  if (!bytes) return;
  const size = Number(bytes[1].replace(/[ ,]/gu, ''));
  if (Number.isSafeInteger(size)) properties.sizeBytes = size;
}

const driveListPropertyNames = {
  ...drivePropertyNames,
  'Дата изменения': 'modifiedDisplay', 'Date modified': 'modifiedDisplay', 'Last modified': 'modifiedDisplay',
  // Drive reuses the date column for the selected sort field. Only a
  // labelled personal view identifies an opening. An unlabelled clock
  // in Recent or a personal modification date cannot establish one.
  'Дата просмотра мной': 'openedDisplay', 'Last opened by me': 'openedDisplay',
  'Размер файла': 'sizeDisplay', 'File size': 'sizeDisplay',
};

function visibleDriveRowProperties(cells) {
  const properties = {}, repeated = new Set();
  for (const { label, value } of cells) {
    if (!Object.hasOwn(driveListPropertyNames, label) || /^(?:[-–—]|(?:Загрузка|Loading)(?:…|\.{3})?)$/u.test(value)) continue;
    const field = driveListPropertyNames[label];
    if (repeated.has(field)) continue;
    if (Object.hasOwn(properties, field)) {
      // Some layouts can repeat or alias a heading. Retain the fields that
      // have a single source column, so we never choose between two values.
      delete properties[field];
      repeated.add(field);
      continue;
    }
    properties[field] = value;
  }
  addExactDriveSize(properties);
  return properties;
}

function visibleDriveProperties(text, folder) {
  const lines = text.split('\n');
  const headings = folder ? ['Сведения о папке', 'Folder details'] : ['Сведения о файле', 'File details'];
  const heading = lines.findIndex(label => headings.includes(label));
  if (heading < 0) return null;
  const properties = {};
  for (let index = heading + 1; index + 1 < lines.length; index++) {
    const label = lines[index], value = lines[index + 1];
    if (!Object.hasOwn(drivePropertyNames, label) || !value || Object.hasOwn(drivePropertyNames, value)) continue;
    // Drive resolves Location after the type and size are already painted.
    // A visible loading placeholder is not a value from the file record.
    if (/^(?:Загрузка|Loading)(?:…|\.{3})?$/u.test(value)) return null;
    const key = drivePropertyNames[label];
    if (Object.hasOwn(properties, key)) return null;
    properties[key] = value;
  }
  // The viewer may round sizes or display a localized file type. Keep those
  // native strings, and represent bytes only when the UI prints them exactly.
  addExactDriveSize(properties);
  return properties.typeDisplay ? properties : null;
}

const showDriveDetails = /^(?:View details|Show details|Посмотреть сведения)(?: \([^\n]*\))?$/u;
const hideDriveDetails = /^(?:Hide details|Скрыть сведения)(?: \([^\n]*\))?$/u;

async function findDriveDetailsToggle(editor) {
  const until = performance.now() + 6_000;
  do {
    for (const query of ['сведения', 'details']) {
      const toggle = await editor.control(label => showDriveDetails.test(label) || hideDriveDetails.test(label),
        'button', query, undefined, true);
      if (toggle.item) return toggle;
    }
    await delay(180);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function openDriveDetailsPanel(editor) {
  let toggle = await findDriveDetailsToggle(editor);
  for (let attempt = 0; attempt < 2; attempt++) {
    if (hideDriveDetails.test(toggle.item.label)) return;
    const { frame, item } = toggle;
    // Drive inserts toolbar buttons as the folder loads. The host resolves
    // this label again after its pacing pause so a shifted button is safe.
    const clicked = await editor.perform('click', { frameId: frame.frameId, x: item.x, y: item.y, expectedButtonLabel: item.label });
    if (clicked?.state === 'error' && clicked.reason === 'stale_frame') {
      editor.pinSession(clicked);
    } else {
      const opened = editor.acceptReady('click', clicked);
      // Collection clicks acknowledge the input. The following exact-page
      // observation establishes that Recent still owns the open pane.
      if (!editor.spec.collection && editor.verifyTarget(opened).controls
        .some(item => item.role === 'button' && hideDriveDetails.test(item.label))) return;
    }
    // The label may be outside the default response page. Sample the live
    // toggle before retrying instead of turning an open pane back off.
    toggle = await findDriveDetailsToggle(editor);
  }
  if (!hideDriveDetails.test(toggle.item.label)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function verifiedFolderDetailsName(editor, panel) {
  const name = visibleEditorTitle(panel.title, 'drive-folder');
  if (!name) return null;
  const query = panel.text.split('\n').includes('Сведения о папке') ? 'Свойства' : 'Details';
  const shell = await editor.observe({ controlView: 'rows', query });
  // The pane can describe a child folder while the top URL stays on its
  // parent. Its title and absence of a selected child must corroborate the
  // metadata panel's exact parent reference before returning any properties.
  if (shell.controls.some(row => row.selected === true)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const lines = shell.text.split('\n');
  if (visibleEditorTitle(shell.title, 'drive-folder') !== name
    || !lines.some((line, index) => line === name && (
      lines[index + 1] === 'Свойства' && lines[index + 2] === 'Действия'
      || lines[index + 1] === 'Details' && lines[index + 2] === 'Activity'))) return null;
  editor.verifyTitle(shell);
  return name;
}

async function findLocalizedControl(editor, labels, role, matches = label => labels.includes(label)) {
  for (const prefix of labels) {
    const control = await editor.control(matches, role, prefix, undefined, true);
    if (control.item) return control;
  }
  return null;
}

// Only for opening read-only UI. A stale click can mean either that the
// current menu was replaced before input or that its successor already
// rendered. Look for that successor on the same target before obtaining a
// new opener. Never retry a write, use an old point or toggle an open panel.
async function openReadOnlyMenuStage(editor, findOpener, findNext, { initial, timeout = 2_000 } = {}) {
  let stale;
  for (let attempt = 0; attempt < 2; attempt++) {
    const opener = attempt === 0 && initial ? initial : await findOpener();
    if (!opener) break;
    const { frame, item } = opener;
    const result = await editor.perform('click', { frameId: frame.frameId, x: item.x, y: item.y });
    stale = result?.state === 'error' && result.reason === 'stale_frame' ? result : null;
    if (stale) editor.pinSession(stale);
    else editor.acceptReady('click', result);
    const until = performance.now() + timeout;
    do {
      const next = await findNext();
      if (next) return next;
      await delay(80);
    } while (performance.now() < until);
    if (!stale) break;
  }
  // Keep the host diagnostic if the fresh observation never resolved the
  // stale click. A successful click with no matching UI is a different error.
  if (stale) editor.acceptReady('click', stale);
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function readDriveMetadata(editor, opened) {
  editor.stage = 'drive_properties';
  const folder = editor.spec.kind === 'drive-folder';
  const readPanel = async () => {
    const frame = await editor.perform('read-text', { embeddedTextPath: drivePropertiesPath, includeControls: false });
    if (frame?.state === 'error' && frame.reason === 'stale_frame') {
      editor.pinSession(frame);
      return null;
    }
    return editor.verifyTarget(editor.acceptReady('read-text', frame));
  };
  let panel = folder ? null : await readPanel();
  if (folder) {
    await openDriveDetailsPanel(editor);
  } else if (!panel && !/^(?:Панель свойств развернута\.|Details panel expanded\.?)$/mu.test(opened.text)) {
    await waitForDriveObservation(editor, opened, frame => frame.controls.some(item => item.role === 'menuitem' && UI.file.includes(item.label)));
    const details = () => findLocalizedControl(editor, UI.driveProperties, 'menuitem', label =>
      UI.driveProperties.some(name => label === name || label === name + ' D'));
    const action = await openReadOnlyMenuStage(editor, () => editor.localized(UI.file, 'menuitem'), details);
    // Reuse both observations. The menu item has a one-frame click token
    // and the embedded pane may already contain the complete properties.
    panel = await openReadOnlyMenuStage(editor, details, readPanel, { initial: action, timeout: 6_000 });
  }
  const until = performance.now() + (folder ? 12_000 : 6_000);
  do {
    if (!panel) panel = await readPanel();
    if (panel?.embeddedTextPath === drivePropertiesPath && !panel.scanLimited && panel.nextOffset === null) {
      const properties = visibleDriveProperties(panel.text, folder);
      if (properties) {
        const name = folder ? await verifiedFolderDetailsName(editor, panel) : visibleEditorTitle(panel.title, 'drive-file');
        const target = editor.spec.metadataTarget ?? { kind: editor.spec.kind, url: editor.url };
        if (!folder || name) return { ...target, id: editor.spec.id, name, properties };
      }
    }
    panel = null;
    await delay(180);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function resolveDriveMetadataViewer(editor) {
  let opened;
  if (editor.spec.openByDriveId) {
    editor.stage = 'drive_metadata_target';
    const observed = await editor.reopen();
    const link = editorLink(observed.documentReference);
    const exact = new Editor(editor.perform, driveMetadataSpec(link, editor.spec.title), editor.platform);
    exact.pinSession(observed);
    // A folder or regular file is already open on its exact Drive route.
    // Native editors still need the viewer of that same ID for its panel.
    if (!exact.spec.metadataTarget) opened = exact.verifyTarget(observed);
    editor = exact;
  }
  return { editor, opened };
}

async function readDrivePropertiesAtViewer(editor, opened, driveFolderDetails) {
  const folder = editor.spec.kind === 'drive-folder';
  if (folder && !driveFolderDetails) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
  // The folder pane checks its loaded title together with the page. A file
  // has an exact viewer title as soon as the viewer can be read.
  opened ??= await editor.reopen();
  return readDriveMetadata(editor, folder ? opened : editor.verifyTitle(opened));
}

async function openDriveMetadata(editor, driveFolderDetails) {
  const viewer = await resolveDriveMetadataViewer(editor);
  return readDrivePropertiesAtViewer(viewer.editor, viewer.opened, driveFolderDetails);
}

async function readDriveFileMetadata(editor, driveFolderDetails, driveCollectionControls, selectedControlMatch) {
  const fields = editor.spec.metadataFields;
  if (!fields) return openDriveMetadata(editor, driveFolderDetails);
  const { editor: viewer, opened } = await resolveDriveMetadataViewer(editor);
  const trash = fields.includes('trashed') && viewer.spec.kind === 'drive-file'
    ? await readDriveViewerTrashState(viewer, opened) : null;
  // The viewer already proves identity, name and trash state. For that
  // projection, opening Details can fail on a file that is in the Trash.
  const metadata = trash && fields.every(field => ['id', 'name', 'webViewLink', 'trashed'].includes(field))
    ? { id: viewer.spec.id, name: trash.title, url: viewer.spec.metadataTarget?.url ?? viewer.url, properties: {} }
    : await readDrivePropertiesAtViewer(viewer, trash?.frame ?? opened, driveFolderDetails);
  const { id, url: webViewLink, name, properties: { sizeBytes, typeDisplay } } = metadata;
  // The Files schema uses a decimal byte string. Rounded display sizes
  // and a folder's apparent storage usage must not become an exact size.
  // A compatibility-editor URL can belong to an Office original. Use the
  // exact Drive details panel's native type, not the editor URL or filename.
  const mimeType = nativeDriveMimeByType.get(typeDisplay);
  const visible = { id, webViewLink, ...(name ? { name } : {}), ...(mimeType && { mimeType }),
    ...(metadata.kind !== 'drive-folder' && sizeBytes !== undefined ? { size: String(sizeBytes) } : {}),
    ...(trash && { trashed: trash.trashed }) };
  if (fields.includes('parents') && viewer.spec.kind === 'drive-file') {
    const stage = 'drive_metadata_parent';
    if (!driveCollectionControls || !selectedControlMatch) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', stage);
    }
    // Location in the Details pane is a display name. Follow Drive's own
    // command on the exact file and attest its row in the folder opened by
    // that command before returning the folder ID.
    const list = await selectDriveFileByName(viewer, name, metadata.kind);
    const { parent, opened } = await openSelectedDriveFileLocation(list, id, stage);
    const folder = new Editor(viewer.perform, parent, viewer.platform);
    folder.sessionId = viewer.sessionId;
    if (!await findDriveChild(folder, { id }, name, { requireNativeRow: true, opened })) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
    }
    visible.parents = [parent.id];
  }
  return Object.fromEntries(fields.filter(field => Object.hasOwn(visible, field))
    .map(field => [field, visible[field]]));
}

const privateEditorShareControl = Object.freeze({ role: 'button',
  labels: ['Опубликовать. Доступно только вам.', 'Share. Private to only you.'] });

async function readVisibleDriveAccess(editor) {
  if (!editor.controlMatchEnabled) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
  await editor.openExactEditor();
  editor.stage = 'drive_visible_access';
  // The protected native editor exposes a positive summary in its Share
  // control. Its label does not prove a recipient list or permission role.
  // Match complete labels in one observation, without opening the dialog.
  const frame = await editor.observe({ controlMatch: privateEditorShareControl });
  if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1
    || frame.controls[0].role !== 'button' || !privateEditorShareControl.labels.includes(frame.controls[0].label)) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  return { kind: editor.spec.kind, id: editor.spec.id, url: editor.url,
    visibleAccess: { audience: 'only_current_account', source: 'editor_share_button' } };
}

const driveShareRoles = {
  reader: ['Viewer', 'Читатель'],
  commenter: ['Commenter', 'Комментатор'],
  writer: ['Editor', 'Редактор'],
  owner: ['Owner', 'Владелец'],
};
const driveShareEmail = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;

function parseDriveShare(spec, verifyOnly) {
  const keys = verifyOnly ? ['url', 'user_email']
    : ['url', 'user_email', 'permission', 'send_notification_email', 'anyone_at_company', 'show_in_search'];
  const { url, user_email: email, permission, send_notification_email: notifyPeople = false,
    anyone_at_company: company = false, show_in_search: discoverable } = spec;
  if (!batchRecord(spec, keys) || typeof url !== 'string'
    || email != null && (typeof email !== 'string' || email.length > 254 || !driveShareEmail.test(email))
    || !verifyOnly && (typeof permission !== 'string' || !Object.hasOwn(driveShareRoles, permission))
    || typeof notifyPeople !== 'boolean' || typeof company !== 'boolean'
    || discoverable !== undefined && typeof discoverable !== 'boolean') {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (company && (email != null || notifyPeople) || !company && (email == null || discoverable !== undefined)) {
    throw new EditorFailure('EDITORS_SPEC_INVALID');
  }
  if (company || permission === 'owner') throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_share_target');
  const target = editorLink(url);
  if (target.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
  // The suggestions can show an address without proving whether it is a
  // Workspace group. A Gmail address selects a personal Google account.
  if (!verifyOnly && !/@gmail\.com$/iu.test(email)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_share_target');
  return { ...target, email, permission, notifyPeople };
}

async function removeDrivePublicLinkAccess(editor, labelledButton, restrict = false) {
  if (!editor.controlMatchEnabled || !labelledButton) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
  if (editor.spec.openByDriveId) {
    editor.stage = 'drive_general_access';
    const opened = await editor.reopen();
    const link = editorLink(opened.documentReference);
    // The verified Drive redirect must resolve to an editor for the same
    // ID. The ordinary Drive viewer has a different permission surface.
    if (!['document', 'spreadsheets', 'presentation'].includes(link.kind)) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    const resolved = new Editor(editor.perform, link, editor.platform);
    resolved.controlMatchEnabled = editor.controlMatchEnabled;
    resolved.pinSession(opened);
    editor = resolved;
  }
  // Only an explicit protected edit permits a change. Keep the original
  // --spec entry point passive, including for previously queued invocations.
  if (restrict) return restrictDriveLink(editor, labelledButton);
  const result = await readDriveGeneralAccess(editor, labelledButton, { verifyPrivateOpener: true });
  if (result.visibleAccess.audience !== 'restricted') throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  // The dialog and the separately verified private toolbar agree. The
  // public mode alone cannot attribute a grant to this file: Google can
  // inherit it from a parent. Do not select or save a change for that case.
  return { ...result, changed: false, outcome: 'verified' };
}

const nativeShareOpeners = Object.freeze({ role: 'button', labels: [
  'Share', 'Поделиться', 'Настройки доступа', ...privateEditorShareControl.labels,
] });
const displayShareAudiences = new Map([
  ['Restricted', 'restricted'], ['Доступ ограничен', 'restricted'], ['Доступ ограничен.', 'restricted'], ['Ограниченный доступ', 'restricted'],
  ['Anyone with the link', 'anyone_with_link'], ['Все, у кого есть ссылка', 'anyone_with_link'],
]);

function visibleGeneralAccessDialog(frame, title) {
  const lines = driveShareLines(frame);
  if (!lines) return null;
  const titleAt = driveShareTitleIndex(lines, title);
  const members = lines.flatMap((line, index) => shareMembersLabels.includes(line) ? [index] : []);
  const general = lines.flatMap((line, index) => shareGeneralLabels.includes(line) ? [index] : []);
  const done = oneDriveControl(frame.controls, ['button'], ['Done', 'Готово']);
  if (titleAt === -1 || members.length !== 1 || general.length !== 1 || !done
    || titleAt >= members[0] || members[0] >= general[0]) return null;
  const mode = oneDriveControl(frame.controls, ['button', 'combobox'], [...displayShareAudiences.keys()]);
  // The mode must agree with the rendered heading and one live control.
  // Neither this observation nor an empty roster establishes inheritance.
  if (!mode || mode.label !== lines[general[0] + 1]) return null;
  return { frame, title, mode, audience: displayShareAudiences.get(mode.label),
    lines, start: members[0], end: general[0], done: lines.indexOf(done.label, general[0] + 1) };
}

async function openDriveShareDialog(editor, labelledButton, { visualReview, verifyPrivateOpener = false, opened } = {}) {
  if (!editor.controlMatchEnabled || !labelledButton) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
  opened ??= await editor.openExactEditor();
  editor.stage = 'drive_general_access';
  const title = visibleEditorTitle(opened.title, editor.spec.kind);
  if (!title) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  let dialog = visibleGeneralAccessDialog(opened, title);
  if (dialog) {
    // A pre-opened dialog can contain unsaved choices. Verification of an
    // already-private file requires its native toolbar before a fresh open.
    if (verifyPrivateOpener) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    return { ...dialog, preopened: true };
  }

  const opener = verifyPrivateOpener ? privateEditorShareControl : nativeShareOpeners;
  const requireFileToolbar = Boolean(visualReview);
  const frame = requireFileToolbar ? opened : await editor.observe({ controlMatch: opener });
  // The toolbar describes a public link even for discoverable files.
  // The suffix can vary with its role. It identifies the button only,
  // never the audience or the origin of the permission.
  const linkCaption = /^(?:Опубликовать\. Все, у кого есть ссылка|Share\. Anyone with the link)(?:[ .,]|$)/u;
  const opening = frame.controls.filter(item => item.role === 'button' && (opener.labels.includes(item.label)
    || requireFileToolbar && linkCaption.test(item.label)));
  if (opening.length !== 1 || requireFileToolbar && !oneDriveControl(frame.controls, ['menuitem'], UI.file)) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }

  // Sheets exposes File and a descriptive Share button on page one of a
  // longer toolbar. The host checks this exact label for uniqueness across
  // the document at dispatch. Never extend this exception to a bare Share
  // label (also a draft submit action), a clipped text or a partial roster.
  const caption = opening[0].label;
  const toolbarCaption = requireFileToolbar && (privateEditorShareControl.labels.includes(caption) || linkCaption.test(caption));
  const lines = driveShareLines(frame, { allowMoreControls: toolbarCaption });
  if (!lines || driveShareTitles(lines, title).length
    || frame.controls.some(item => item.role === 'checkbox' && shareNotifyLabels.includes(item.label))) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  const [{ label, x, y }] = opening;
  // controlMatch already binds the node and its point. The host refreshes that
  // binding before pressing and rejects extra click fields on a marked frame.
  // Only an ordinary toolbar observation needs a label to re-find the button.
  try {
    await editor.call('click', { frameId: frame.frameId, x, y,
      ...(requireFileToolbar && { expectedButtonLabel: label }) });
  }
  catch (error) {
    // A lost reply can leave the intended dialog open. A different owner
    // session or a manual handoff stops the flow even if the old tab returns.
    if (error.code === 'EDITORS_SESSION_CHANGED' || error.code === 'EDITORS_MANUAL_INPUT_REQUIRED') throw error;
  }
  let imageOnly;
  try {
    await waitForDriveObservation(editor, await editor.observe(), current => {
      dialog = visibleGeneralAccessDialog(current, title);
      imageOnly = !current.text.trim() && !current.controls.length;
      return dialog !== null;
    });
  } catch (error) {
    // Chromium may expose only the rendered dialog image. Leave it open
    // for the signed screenshot step. No owner, audience or write can be
    // inferred from a missing accessibility tree or the toolbar caption.
    if (visualReview && imageOnly && error.code === 'EDITORS_UI_UNSUPPORTED') {
      throw Object.assign(new EditorFailure(error.code, visualReview), { reference: editor.url });
    }
    throw error;
  }
  return dialog;
}

function generalAccessReceipt(editor, audience) {
  // Keep the frame, member addresses and other dialog text strictly local.
  return { kind: editor.spec.kind, id: editor.spec.id, url: editor.url,
    visibleAccess: { audience, source: 'editor_share_dialog' } };
}

async function readDriveGeneralAccess(editor, labelledButton, options) {
  const { audience } = await openDriveShareDialog(editor, labelledButton, options);
  return generalAccessReceipt(editor, audience);
}

const addDrivePeople = ['Add people and groups', 'Add people, groups, and calendar events',
  'Добавьте пользователей и группы', 'Добавьте пользователей, группы и мероприятия'];
const shareNotifyLabels = ['Notify people', 'Уведомить пользователей'];
const shareMembersLabels = ['People with access', 'Пользователи с доступом'];
const shareGeneralLabels = ['General access', 'Общий доступ'];

function driveShareLines(frame, { allowMoreControls = false } = {}) {
  if (frame.scanLimited || !allowMoreControls && frame.nextControlsOffset !== null || frame.nextOffset !== null) return null;
  return frame.text.split('\n').map(displayText).filter(Boolean);
}

function driveShareTitles(lines, title) {
  return lines.flatMap((line, index) => {
    if ([`Share "${title}"`, `Share “${title}”`, `Поделиться файлом «${title}»`,
      `Настройки доступа к файлу «${title}»`].includes(line)) return [index];
    return ['Share', 'Поделиться', 'Настройки доступа'].includes(line)
      && [`"${title}"`, `“${title}”`, `«${title}»`].includes(lines[index + 1]) ? [index + 1] : [];
  });
}

function driveShareTitleIndex(lines, title) {
  const titles = driveShareTitles(lines, title);
  return titles.length === 1 ? titles[0] : -1;
}

function readDriveShareRoster(dialog) {
  if (!dialog || dialog.done === -1) return null;
  const { lines, start, end, done } = dialog;
  // Google renders these member cards as three lines. A clipped, grouped,
  // inherited or differently structured card cannot prove an exact roster.
  const cards = lines.slice(start + 1, end);
  if (!cards.length || cards.length % 3) return null;
  const members = new Map();
  for (let index = 0; index < cards.length; index += 3) {
    const [name, email, label] = cards.slice(index, index + 3);
    const permission = Object.keys(driveShareRoles).find(role => driveShareRoles[role].includes(label));
    if (!driveShareEmail.test(email) || !permission || members.has(email.toLowerCase())) return null;
    members.set(email.toLowerCase(), { name, permission });
  }
  return { members, general: lines.slice(end + 1, done).join('\n') };
}

function oneDriveControl(controls, roles, labels) {
  const matching = controls.filter(item => roles.includes(item.role) && labels.includes(item.label));
  return matching.length === 1 ? matching[0] : null;
}

function exactRecipientOption(frame, email) {
  const matches = [];
  for (const item of frame.controls) {
    if (item.role !== 'option') continue;
    const label = displayText(item.label);
    const folded = label.toLowerCase();
    const named = folded.endsWith(' ' + email);
    if (folded === email || named && !folded.slice(0, -email.length).includes('@')) {
      matches.push({ item, recipientName: named ? label.slice(0, -email.length - 1) : label });
    }
  }
  if (matches.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', 'drive_share_recipient');
  return matches[0];
}

function shareRecipientDraft(frame, title, recipientName, email) {
  const lines = driveShareLines(frame);
  const titleAt = lines ? driveShareTitleIndex(lines, title) : -1;
  if (titleAt === -1 || lines.some(line => shareMembersLabels.includes(line))) return null;
  const labelledAddress = [`Remove ${email}`, `Удалить ${email}`,
    `Remove ${recipientName} (${email})`, `Удалить ${recipientName} (${email})`].map(label => label.toLowerCase());
  const recipientArea = lines.slice(titleAt + 1);
  const remove = frame.controls.filter(item => item.role === 'button' && /^(?:Remove|Удалить)(?:\s|$)/u.test(item.label));
  const notify = oneDriveControl(frame.controls, ['checkbox'], shareNotifyLabels);
  const role = oneDriveControl(frame.controls, ['button', 'combobox'], Object.values(driveShareRoles).flat());
  const firstOption = lines.findIndex((line, index) => index > titleAt
    && (shareNotifyLabels.includes(line) || line === role?.label));
  // A display name alone cannot identify a chip with the same name.
  // Read the exact address again from the visible draft or its control.
  if (remove.length !== 1 || firstOption === -1 || !role || typeof notify?.checked !== 'boolean') return null;
  const labels = recipientArea.slice(0, firstOption - titleAt - 1).map(label => label.toLowerCase());
  const namedAddress = labelledAddress.includes(remove[0].label.toLowerCase());
  // The exact chip and its visible text must not contradict each other.
  // A second address can otherwise turn a single-person grant into a batch.
  const addresses = labels.filter(label => label.includes('@'));
  if (addresses.some(label => label !== email) || addresses.length > 1
    || !namedAddress && (remove[0].label.includes('@') || !addresses.length)) return null;
  return { notify, role };
}

async function openDriveRoster(editor, labelledButton, opened, visualReview = 'drive_share_visual_review') {
  // The dialog, title and permissions must all come from one observation.
  // A pre-opened roster suffices for visible, read-only inspection. It
  // must not authorize any click that might persist unsaved changes.
  const dialog = await openDriveShareDialog(editor, labelledButton, { visualReview, opened });
  const roster = readDriveShareRoster(dialog);
  if (!roster || opened && dialog.preopened) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  return { ...dialog, roster };
}

async function saveDriveSharing(editor, labelledButton, { frame, item }) {
  // Selecting a mode can itself save the permission. Send exactly one
  // click, even when Google or the host loses the reply. A changed target
  // or owner session must not be navigated away for a read-back.
  let response;
  try {
    response = await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y,
      ...(item.role === 'button' ? { expectedButtonLabel: item.label } : {}) });
  } catch (error) {
    if (error.code === 'EDITORS_SESSION_CHANGED' || error.code === 'EDITORS_MANUAL_INPUT_REQUIRED') throw error;
  }
  if (response?.documentReference) editor.verifyTarget(response);
  else await editor.observe();
  // Only reopening the exact file distinguishes the saved permissions
  // from unsaved dialog state. The toolbar check excludes draft buttons.
  return openDriveRoster(editor, labelledButton, await editor.reopen());
}

async function restrictDriveLink(editor, labelledButton) {
  const file = await editor.openExactEditor();
  const title = visibleEditorTitle(file.title, editor.spec.kind);
  editor.stage = 'drive_link_source';
  // A shortcut to a file outside My Drive can have this exact title AND
  // copied URL. Only a native row with the same data-id in the current
  // account's root rules out a grant inherited from a parent folder.
  const root = new Editor(editor.perform, copyFolderAddress('root'), editor.platform);
  root.sessionId = editor.sessionId;
  root.stage = editor.stage;
  const opened = await root.reopen();
  const account = await visibleDriveAccount(root);
  if (!await findDriveChild(root, { id: editor.spec.id }, title, { requireNativeRow: true, opened })) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }

  const before = await openDriveRoster(editor, labelledButton, await editor.reopen(), 'drive_link_visual_review');
  const owners = [...before.roster.members].filter(([, member]) => member.permission === 'owner');
  if (owners.length !== 1 || owners[0][0] !== account.emailAddress.toLowerCase()) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_link_owner');
  }
  if (before.audience === 'restricted') {
    return { ...generalAccessReceipt(editor, before.audience), changed: false, outcome: 'unchanged' };
  }

  // This editing surface names the same file and offers a link-specific
  // role. Unknown details, an inherited grant or a different audience do
  // not identify a direct permission that this command can remove.
  editor.stage = 'drive_link_source';
  const [, role, ...details] = before.roster.general.split('\n');
  if (before.audience !== 'anyone_with_link'
    || ![...driveShareRoles.reader, ...driveShareRoles.commenter, ...driveShareRoles.writer].includes(role)
    || details.some(line => !UI.driveCopyLink.includes(line))) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  await editor.click({ frame: before.frame, item: before.mode });
  const restricted = [...displayShareAudiences].filter(([, value]) => value === 'restricted').map(([label]) => label);
  const menu = await editor.observe();
  const option = oneDriveControl(menu.controls, ['menuitem', 'option'], restricted);
  // A menu that redirects to the parent, changes the role or switches
  // the roster while open cannot authorize an immediate permission edit.
  if (!option || !isDeepStrictEqual(readDriveShareRoster(visibleGeneralAccessDialog(menu, before.title)), before.roster)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }

  editor.stage = 'drive_link_readback';
  try {
    const after = await saveDriveSharing(editor, labelledButton, { frame: menu, item: option });
    if (after.audience !== 'restricted' || !isDeepStrictEqual(after.roster.members, before.roster.members)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    return { ...generalAccessReceipt(editor, after.audience), changed: true, outcome: 'verified' };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'drive_link_readback', 'unknown', error?.browser), { reference: editor.url });
  }
}

async function shareDriveFile(editor, spec, labelledButton, verifyOnly) {
  const email = spec.email.toLowerCase();
  const { frame, title, roster: before, preopened } = await openDriveRoster(editor, labelledButton);
  const current = before.members.get(email)?.permission ?? null;
  const target = { kind: spec.kind, id: spec.id, url: editor.url };
  if (verifyOnly) return { ...target, visiblePermission: current, verification: 'drive_share_roster' };
  const result = { ...target, permission: spec.permission, verification: 'drive_share_roster' };
  if (current !== null) {
    // An existing role can be inherited. A different role needs its own
    // scoped edit flow, and a repeated request must not resend an invitation.
    if (current === spec.permission && !spec.notifyPeople) return { ...result, outcome: 'unchanged' };
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_share_existing_member');
  }

  if (preopened) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  editor.stage = 'drive_share_recipient';
  const address = oneDriveControl(frame.controls, ['textbox', 'combobox'], addDrivePeople);
  if (!address) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  await editor.setField(addDrivePeople, spec.email, 'drive_share_recipient', { frame, item: address });
  let suggestion;
  const optionFrame = await waitForDriveObservation(editor, await editor.observe({ controlQuery: spec.email }), observed => {
    if (observed.scanLimited || observed.nextControlsOffset !== null) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    suggestion = exactRecipientOption(observed, email);
    return Boolean(suggestion);
  });
  await editor.click({ frame: optionFrame, item: suggestion.item });

  editor.stage = 'drive_share_draft';
  const desiredRole = driveShareRoles[spec.permission];
  let draft;
  const observeDraft = async (ready = () => true) => {
    // Google renders a selected recipient, role and notification controls
    // asynchronously. Wait for the new state without repeating the click.
    // Once the notification checkbox appears, a conflicting chip is an
    // identity failure, not a reason to keep interacting with this form.
    return waitForDriveObservation(editor, await editor.observe(), frame => {
      if (!frame.controls.some(item => item.role === 'checkbox' && shareNotifyLabels.includes(item.label))) return false;
      draft = shareRecipientDraft(frame, title, suggestion.recipientName, email);
      if (!draft) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      return ready(draft);
    });
  };
  let currentFrame = await observeDraft();
  if (!desiredRole.includes(draft.role.label)) {
    await editor.click({ frame: currentFrame, item: draft.role });
    const menu = await editor.observe();
    const item = !menu.scanLimited && menu.nextControlsOffset === null
      && oneDriveControl(menu.controls, ['menuitem', 'option'], desiredRole);
    if (!item) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    await editor.click({ frame: menu, item });
    currentFrame = await observeDraft(current => desiredRole.includes(current.role.label));
  }
  if (draft.notify.checked !== spec.notifyPeople) {
    await editor.click({ frame: currentFrame, item: draft.notify });
    currentFrame = await observeDraft(current => current.notify.checked === spec.notifyPeople);
  }
  const actionLabels = spec.notifyPeople ? ['Send', 'Отправить'] : ['Share', 'Поделиться'];
  const submit = oneDriveControl(currentFrame.controls, ['button'], actionLabels);
  if (!submit || !desiredRole.includes(draft.role.label) || draft.notify.checked !== spec.notifyPeople) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }

  editor.stage = 'drive_share_readback';
  try {
    const { roster: after } = await saveDriveSharing(editor, labelledButton, { frame: currentFrame, item: submit });
    if (after.general !== before.general || after.members.size !== before.members.size + 1
      || after.members.get(email)?.permission !== spec.permission
      || [...before.members].some(([address, value]) => !isDeepStrictEqual(after.members.get(address), value))) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    return { ...result, outcome: 'verified', notificationRequested: spec.notifyPeople };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'drive_share_readback', 'unknown', error?.browser), { reference: target.url });
  }
}

async function movePickerFrame(editor, args = {}) {
  const result = await editor.perform('read-text', { embeddedControlPath: driveMovePickerPath, includeControls: true, ...args });
  if (result?.state === 'error' && result.reason === 'stale_frame') {
    editor.pinSession(result);
    return null; // The native picker can mount or detach asynchronously.
  }
  const observed = editor.verifyTarget(editor.acceptReady('read-text', result));
  if (observed.embeddedControlPath !== driveMovePickerPath || observed.scanLimited || observed.nextControlsOffset !== null) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  return observed;
}

async function movePickerControl(editor, args, match) {
  const until = performance.now() + 8_000;
  do {
    const frame = await movePickerFrame(editor, args);
    const controls = frame?.controls.filter(match) ?? [];
    if (controls.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    if (controls.length === 1) return { frame, item: controls[0] };
    await delay(250);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function clickMovePickerControl(editor, read) {
  const click = ({ frame, item }) => editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y });
  try { return await click(await read()); }
  catch (error) {
    // Hover can replace a picker control. Only this fixed host outcome
    // proves no press was sent and permits a fresh observation and click.
    if (error.browser?.reason !== 'panel_input_not_dispatched') throw error;
    return click(await read());
  }
}

async function prepareDriveMoveDestination(editor, spec) {
  const folder = new Editor(editor.perform, spec, editor.platform);
  folder.sessionId = editor.sessionId;
  const { name } = await openDriveMetadata(folder, true);
  editor.sessionId = folder.sessionId;
  return { folder, name };
}

async function moveDriveFile(editor, spec) {
  const initial = await openDriveMetadata(editor, true);
  const reference = { kind: initial.kind, id: spec.id, url: initial.url,
    sourceFolderUrl: spec.sourceFolder.url, destinationFolderUrl: spec.destinationFolder.url };
  let moved;
  try {
    moved = await moveDriveFileFromVerifiedSource(editor, spec, initial);
  } catch (error) {
    // Only read-back can resolve a possible move. Give the caller the same
    // file reference and folders that were verified before the picker input.
    if (error instanceof EditorFailure && error.outcome === 'unknown') error.reference = reference;
    throw error;
  }
  // Keep the old name until both folder observations are complete so a
  // rename cannot hide the source row or make an uncertain move look done.
  return renameAfterDriveMutation(editor, moved, spec.newTitle, { ...reference, moveOutcome: moved.outcome });
}

async function renameAfterDriveMutation(editor, result, newTitle, reference, { viewerOpen = false } = {}) {
  if (newTitle === undefined || displayText(newTitle) === result.name) return result;
  editor.stage = 'drive_rename_open';
  try {
    const opened = editor.verifyTitle(await (viewerOpen ? editor.observe() : editor.reopen()), result.name);
    const named = await renameDriveOriginal(editor, opened, newTitle);
    return { ...result, outcome: 'verified', name: named.title };
  } catch (error) {
    const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage, 'unknown');
    // Report the earlier confirmed mutation even when reopening or
    // renaming fails. A retry of the full update would repeat that input.
    const outcome = cause.outcome === 'not_dispatched' && result.outcome === 'verified' ? 'partial' : cause.outcome;
    throw Object.assign(new EditorFailure(cause.code, cause.stage, outcome, cause.browser),
      { reference: { ...reference, targetTitle: newTitle } });
  }
}

async function moveDriveFileFromVerifiedSource(editor, spec, initial, preparedDestination,
  { verifyNewCopyParent = false, requireNativeRows = false } = {}) {
  const result = { outcome: 'verified', kind: initial.kind, id: spec.id, url: initial.url, name: initial.name,
    sourceFolderUrl: spec.sourceFolder.url, destinationFolderUrl: spec.destinationFolder.url };
  const originalFolder = new Editor(editor.perform, spec.sourceFolder, editor.platform);
  originalFolder.sessionId = editor.sessionId;
  if (!await findDriveChild(originalFolder, { id: spec.id }, initial.name, { requireNativeRow: requireNativeRows })) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_move_source');
  }
  if (spec.sourceFolder.id === spec.destinationFolder.id) return { ...result, outcome: 'unchanged' };

  const { folder: destination, name: folderName } = preparedDestination
    ?? await prepareDriveMoveDestination(editor, spec.destinationFolder);
  editor.stage = 'drive_move_picker';
  const isMoveButton = item => item.role === 'button' && driveMoveLabels.includes(item.label);
  const frame = await waitForDriveObservation(editor, await editor.reopen(), view =>
    view.nextControlsOffset !== null || view.controls.some(isMoveButton));
  const visible = frame.controls.filter(isMoveButton);
  // The viewer's URL settles before the toolbar mounts. Reuse the frame
  // that first proves the action is available, or narrow a paged result.
  const open = frame.nextControlsOffset === null && !frame.scanLimited && visible.length === 1
    ? { frame, item: visible[0] } : await editor.localized(driveMoveLabels, 'button');
  try {
    await editor.call('click', { frameId: open.frame.frameId, x: open.item.x, y: open.item.y, expectedButtonLabel: open.item.label });
  } catch (error) {
    if (error.browser?.reason !== 'stale_frame') throw error;
    // The toolbar response can be retired after the chooser opens.
    // Use its search control as read-back instead of clicking Move twice.
  }
  await clickMovePickerControl(editor, () => movePickerControl(editor, {},
    item => item.role === 'button' && ['Поиск', 'Search'].includes(item.label)));
  const searchField = () => movePickerControl(editor, {}, item => item.role === 'textbox');
  await clickMovePickerControl(editor, searchField);
  const search = await searchField();
  await editor.call('type-text', { frameId: search.frame.frameId, text: folderName });
  const query = await searchField();
  await editor.call('key', { frameId: query.frame.frameId, key: 'Enter' });

  // The rendered name only finds the row. The Chromium adapter binds both
  // the selection and the final button to the ID of the intended folder.
  const choice = action => {
    const itemId = spec.destinationFolder.id;
    const labels = action === 'activate' ? [''] : driveMoveLabels;
    return movePickerControl(editor, { embeddedItemAction: { itemId, action } },
      item => item.role === 'button' && labels.includes(item.label));
  };
  await clickMovePickerControl(editor, () => choice('activate'));
  editor.stage = 'drive_move_readback';
  try {
    try { await clickMovePickerControl(editor, () => choice('confirm')); }
    catch (error) {
      if (error.browser?.reason !== 'stale_frame') throw error;
    }
    // Google can keep the chooser open to ask a separate access question.
    // Wait for this move only. An open chooser never triggers a second save.
    const until = performance.now() + 6_000;
    while (await movePickerFrame(editor)) {
      if (performance.now() >= until) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
      await delay(250);
    }
    const placed = await findDriveChild(destination, { id: spec.id }, initial.name,
      { requireNativeRow: verifyNewCopyParent || requireNativeRows });
    // A freshly created Drive file has one parent. A signed native row ID
    // in the exact destination proves that parent and excludes shortcuts
    // whose Copy link would otherwise resolve to the file still in My Drive.
    if (placed && (verifyNewCopyParent || !await findDriveChild(originalFolder, { id: spec.id }, initial.name,
      { requireNativeRow: requireNativeRows }))) return result;
  } catch (error) {
    if (error.browser?.reason === 'panel_input_not_dispatched') throw error;
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error instanceof EditorFailure ? error.browser : undefined);
  }
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
}

async function addSheet(editor) {
  editor.requireActiveSheet();
  const original = editor.url;
  const add = await editor.localized(UI.addSheet, 'button');
  try {
    // Google's control creates and selects one tab. Its new gid in the same
    // book is the identity. The localized default name may not be visible.
    try { await editor.click(add); } catch { /* Only read-back is allowed. */ }
    const until = performance.now() + 8_000;
    do {
      const after = await editor.observe({}, { allowNewSheet: true });
      const target = editorLink(after.documentReference, 'spreadsheets').url;
      if (new URL(target).hash && target !== original) {
        const navigation = editor.navigationUrl && new URL(editor.navigationUrl);
        if (navigation) navigation.hash = new URL(target).hash;
        editor.url = target;
        editor.navigationUrl = navigation?.href;
        await editor.waitForSave(after);
        await editor.reopen();
        // Reopening the exact gid proves the new tab. Page-wide selected
        // options include the font and carry no sheet-selector identity.
        // Batch add independently verifies the name against its XLSX baseline.
        return { outcome: 'verified', sheet: null, url: editor.url };
      }
      await delay(250);
    } while (performance.now() < until);
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
  } catch {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

const sheetTabsLoading = /^(?:Подождите|Please wait)(?:[.!… ]*)$/imu;

async function allSheetsButton(editor, allowMissing = false) {
  let closed = await editor.observe();
  let menu = await editor.localized(UI.allSheets, 'button', true, closed);
  for (const wait of [500, 1300, 3000, 6000]) {
    // The full page can arrive before the toast. If the controls were
    // paginated, its appearance is recorded in the later targeted read.
    if (menu.item || !sheetTabsLoading.test((menu.lastFrame ?? menu.frame).text ?? '')) break;
    // Sheets can overlay the bottom tab bar while opening a workbook. The
    // browser's hit test omits the covered button. Wait for a fresh view of
    // this same workbook and use only the ordinary observed control.
    await delay(wait);
    closed = await editor.observe();
    menu = await editor.localized(UI.allSheets, 'button', true, closed);
  }
  if (!menu.item && !allowMissing) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  return { ...menu, closed };
}

async function selectSheet(editor, sheet, { allowMissingMenuItem = false } = {}) {
  editor.requireActiveSheet();
  // Google exposes menu items across the whole page. Select only an item that
  // appeared when All sheets opened, never an already-visible editor action
  // with the same label as the requested sheet.
  const before = await editor.observe({ controlQuery: sheet });
  if (before.controls.some(item => item.role === 'option' && item.label === sheet && item.selected === true)) {
    return { sheet, url: editor.url };
  }
  if (before.scanLimited || before.nextControlsOffset !== null
      || before.controls.some(item => item.role === 'menuitem' && item.label === sheet)) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS');
  }
  const menu = await allSheetsButton(editor, allowMissingMenuItem);
  const { closed } = menu;
  if (!menu.item) return null;
  await editor.click(menu);
  let target;
  try {
    target = await editor.control([sheet], 'menuitem', sheet, undefined, true);
    if (!target.item) target = await findScrolledSheetMenuItem(editor, sheet, closed, target.frame);
  } catch (error) {
    // Opening the sheet menu is local UI state. Close it on the original
    // file so the visual fallback can inspect the tabs instead of guessing.
    const frame = await editor.observe();
    await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
    throw error;
  }
  if (!target) {
    const frame = await editor.observe();
    await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
    if (!allowMissingMenuItem) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    return null;
  }
  await editor.click(target);
  const selected = await editor.observe({ controlQuery: sheet }, { allowNewSheet: true });
  return verifiedSheetSelection(editor, sheet, selected);
}

function verifiedSheetSelection(editor, sheet, selected) {
  const opened = new URL(selected.documentReference);
  const tabs = selected.controls.filter(item => ['button', 'option'].includes(item.role) && item.label === sheet);
  // An already-active tab has no gid transition. Accept that case only if
  // Google exposes its selected state; an arbitrary visible tab is insufficient.
  const sameSheet = opened.hash === new URL(editor.url).hash;
  if (!opened.hash || selected.scanLimited || selected.nextControlsOffset !== null || tabs.length !== 1
      || sameSheet && tabs[0].selected !== true) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
  }
  return { sheet, url: opened.href };
}

async function selectSheetByAddress(editor, sheet) {
  // A quoted sheet-qualified cell can navigate but cannot be a new named
  // range. Escape apostrophes per Sheets A1 syntax before typing anything.
  const address = `'${sheet.replaceAll("'", "''")}'!A1`;
  const check = await editor.setField(UI.sheetNameBox, address, 'sheet_navigation_address');
  const filled = await editor.observe({ checks: [check] });
  if (!matchedField(filled, check)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.call('key', { frameId: filled.frameId, key: 'Enter' });
  const cell = { ...check, values: ['A1'] };
  const selected = await editor.observe({ controlQuery: sheet, checks: [cell] }, { allowNewSheet: true });
  if (!matchedField(selected, cell)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return verifiedSheetSelection(editor, sheet, selected);
}

// The clipboard representation is Google Sheets' HTML table format. Keep
// the declared value separate from the display text so locale differences
// do not turn numbers into text or strings such as =A1 into formulas.
const escapeClipboardHtml = value => value.replace(/[&<>"']/gu, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function sheetClipboardCell(value) {
  const type = typeof value === 'number' ? 3 : typeof value === 'boolean' ? 4 : 2;
  const data = JSON.stringify({ 1: type, [type]: type === 4 ? Number(value) : value }).replace(/[&<>']/gu, escapeClipboardHtml);
  const visible = escapeClipboardHtml(type === 4 ? String(value).toUpperCase() : String(value)).replace(/\r\n|\r|\n/gu, '<br>');
  return `<td data-sheets-value='${data}'>${visible}</td>`;
}

function sheetClipboardTable(rows) {
  return '<google-sheets-html-origin><table data-sheets-root="1"><tbody>'
    + rows.map(row => '<tr>' + row.map(sheetClipboardCell).join('') + '</tr>').join('')
    + '</tbody></table></google-sheets-html-origin>';
}

function sheetFormulaTable(formulas) {
  // Use native paste with untyped HTML and verify that Sheets interpreted
  // each expression. The literal range writer explicitly marks its strings.
  return '<table><tbody>' + formulas.map(row => '<tr>' + row.map(formula =>
    '<td>' + escapeClipboardHtml(formula) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}

async function selectExactSheet(editor, spec) {
  // The rendered tab can be an ordinary button. The post-click document
  // reference confirms its gid, which must also match any caller-supplied gid.
  const tab = await editor.control([spec.sheet], 'button', spec.sheet, undefined, true);
  let url;
  if (tab.item) {
    await editor.click(tab);
    url = (await editor.observe({ controlQuery: spec.sheet }, { allowNewSheet: true })).documentReference;
  } else {
    const listed = await selectSheet(editor, spec.sheet, { allowMissingMenuItem: true });
    ({ url } = listed ?? await selectSheetByAddress(editor, spec.sheet));
  }
  if (new URL(spec.url).hash && url !== spec.url) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  editor.url = url;
  editor.requireActiveSheet();
  editor.navigationUrl = undefined;
}

async function openActiveSheetMenu(editor) {
  editor.requireActiveSheet();
  const frame = await editor.observe();
  // The keyboard command opens the active tab's own menu. File → Make a
  // copy acts on every tab, even when the editor link includes a gid.
  await editor.call('key', { frameId: frame.frameId, key: 'Alt+Shift+S' });
}

async function openSheetCopyMenu(editor) {
  await openActiveSheetMenu(editor);
  const choices = UI.copySheet.flatMap(label => ['', '…', '...'].flatMap(suffix =>
    ['', ' ►', ' ▸'].map(arrow => label + suffix + arrow)));
  await editor.click(await editor.localized(choices, 'menuitem'));
}

async function openSheetCopyResult(editor) {
  const complete = /(?:Open the copied sheet|Откройте скопированный лист)/iu;
  const until = performance.now() + 16_000;
  do {
    const observed = await editor.observe();
    if (complete.test(observed.text)) {
      const { frame, item } = await editor.localized(UI.openCopiedSheet, 'button');
      if (complete.test(frame.text)) {
        // The confirmation's Open action supplies the identity of the copy.
        // It never searches Drive by a possibly duplicated file title.
        return editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y, expectedButtonLabel: item.label });
      }
    }
    await delay(250);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function renameActiveSheet(editor, tab, name, onInput) {
  await openActiveSheetMenu(editor);
  await editor.click(await editor.localized(UI.rename, 'menuitem'));
  const observeField = async (replacing = false) => {
    const frame = await editor.observe();
    // Sheets replaces the tab button with an unnamed input at the same
    // position. The host attests focus without returning the field value.
    // This excludes the grid, formula bar and workbook title from the write.
    const focused = frame.controls.find(control => control.role === 'textbox' && control.focused === true);
    if (!focused || Math.abs(focused.y - tab.y) > 4 || !replacing && Math.abs(focused.x - tab.x) > 40) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    return frame;
  };
  const field = await observeField();
  await editor.call('key', { frameId: field.frameId, key: editor.platform === 'darwin' ? 'Meta+A' : 'Control+A' });
  const selected = await observeField();
  onInput?.();
  await editor.call('type-text', { frameId: selected.frameId, text: name });
  // The field can grow horizontally as Sheets renders the new name.
  const entered = await observeField(true);
  await editor.call('key', { frameId: entered.frameId, key: 'Enter' });
  await editor.waitForSave(entered);
}

async function duplicateSheetInNewSpreadsheet(editor, spec) {
  await editor.openExactEditor();
  editor.stage = 'sheet_copy_source';
  await selectExactSheet(editor, spec);
  await openSheetCopyMenu(editor);
  const create = await editor.localized(UI.newSheetBook, 'menuitem');

  let reference;
  editor.stage = 'sheet_copy_readback';
  try {
    // Only this click can create a workbook. Even if its reply is lost,
    // wait for the copy result on the original sheet and never click twice.
    try { await editor.click(create); } catch { /* Observe the same dispatch. */ }
    const reply = await openSheetCopyResult(editor);
    const openUntil = performance.now() + 12_000;
    let frame = reply;
    do {
      if (frame.documentReference && frame.documentReference !== editor.url) {
        const copied = editorLink(frame.documentReference, 'spreadsheets');
        if (copied.id !== spec.id && new URL(copied.url).hash) {
          reference = copied;
          break;
        }
      }
      await delay(250);
      frame = editor.acceptReady('read-text', await editor.readFrame());
    } while (performance.now() < openUntil);
    if (!reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);

    const target = new Editor(editor.perform, reference, editor.platform, false);
    target.sessionId = editor.sessionId;
    target.stage = editor.stage = 'sheet_copy_tab_load';
    // Chromium can attest the popup's URL before Sheets mounts its tabs.
    // Wait for the copied tab on that same URL without opening the copy again.
    const tabUntil = performance.now() + 8_000;
    let tab;
    do {
      tab = await target.control([spec.sheet], 'button', spec.sheet, undefined, true);
      if (tab.item) break;
      await delay(250);
    } while (performance.now() < tabUntil);
    if (!tab.item) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    const name = spec.newSheetName ?? spec.sheet;
    if (name !== spec.sheet) {
      target.stage = editor.stage = 'sheet_copy_tab_rename';
      await renameActiveSheet(target, tab.item, name);
    }
    target.stage = editor.stage = 'sheet_copy_book_rename';
    await renameFile(target, spec.newTitle);
    const checkedName = displayText(name);
    await target.control([checkedName], 'button', checkedName);
    return { outcome: 'verified', id: reference.id, kind: reference.kind, url: target.url, title: spec.newTitle, sheet: name };
  } catch {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown'), { reference });
  }
}

const sheetMenuItemIdentity = item => JSON.stringify([item.label, item.x, item.y]);

async function readVisibleMenuItems(editor) {
  let offset = 0;
  const entries = [];
  do {
    const frame = await editor.observe({ controlOffset: offset });
    if (frame.scanLimited) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    entries.push(...frame.controls.filter(control => control.role === 'menuitem'));
    offset = frame.nextControlsOffset;
  } while (offset !== null);
  return entries;
}

async function findScrolledSheetMenuItem(editor, sheet, closed, unmatched) {
  let baseline = closed.controls.filter(item => item.role === 'menuitem');
  if (closed.scanLimited || closed.nextControlsOffset !== null) {
    // The usual targeted read can use the first frame directly. If it
    // only covered a page of controls, reopen the chooser after collecting
    // the complete closed-menu baseline used to identify its rows.
    await editor.call('key', { frameId: unmatched.frameId, key: 'Escape' });
    baseline = await readVisibleMenuItems(editor);
    await editor.click(await allSheetsButton(editor));
  }
  const original = new Set(baseline.map(sheetMenuItemIdentity));
  const sameItem = item => candidate => sheetMenuItemIdentity(candidate) === sheetMenuItemIdentity(item);
  const readWindow = async () => (await readVisibleMenuItems(editor))
    .filter(item => !original.has(sheetMenuItemIdentity(item))).sort((a, b) => a.y - b.y);
  // The chooser only exposes hit-testable rows. Locate a visible menu
  // item for the wheel and use overlapping views so a sheet between two
  // positions cannot be skipped. The chooser may open at the active sheet.
  let visible = await readWindow();
  for (const direction of [1, -1]) {
    const visited = new Set();
    while (visible.length) {
      const target = visible.find(item => item.label === sheet);
      if (target) {
        const fresh = await editor.control([sheet], 'menuitem', sheet);
        if (!sameItem(target)(fresh.item)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
        return fresh;
      }
      const signature = JSON.stringify(visible.map(sheetMenuItemIdentity));
      const distance = Math.floor((visible.at(-1).y - visible[0].y) * 0.8);
      if (distance < 1 || visited.has(signature)) break;
      visited.add(signature);
      const middle = visible[Math.floor(visible.length / 2)];
      const wheel = await editor.control([middle.label], 'menuitem', middle.label, sameItem(middle));
      await editor.call('scroll', { frameId: wheel.frame.frameId, x: wheel.item.x, y: wheel.item.y,
        deltaY: direction * distance });
      visible = await readWindow();
    }
  }
  return null;
}

async function listSheetMenuNames(editor, { allowMissing = false } = {}) {
  const original = new Set((await readVisibleMenuItems(editor)).map(sheetMenuItemIdentity));
  const menu = await allSheetsButton(editor, allowMissing);
  if (!menu.item) return null;
  await editor.click(menu);
  let names;
  try {
    // Keep only controls that appeared with the All sheets menu. Toolbar
    // menus stay present in both frames and can have the same visible names.
    names = (await readVisibleMenuItems(editor)).filter(item => !original.has(sheetMenuItemIdentity(item))).map(item => item.label);
  } finally {
    const frame = await editor.observe();
    await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
  }
  if (!names.length && allowMissing) return null;
  if (!names.length || new Set(names).size !== names.length) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return names;
}

async function copiedSheetInventory(editor) {
  // The XML lists every sheet, including hidden ones. Count a previously
  // hidden sheet as existing, even if somebody unhides it during the copy.
  // Use only the names here. The browser has to establish the actual gid.
  let tabs;
  try { tabs = exportedWorkbookTabOrder(await officeExport(editor, 'xlsx')); }
  catch (error) {
    // An unreadable baseline stops before opening the picker. The caller
    // maps this same failure after Insert to unknown without another click.
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  const names = tabs.map(tab => displayText(tab.name));
  if (!tabs.some(tab => tab.state === 'visible') || new Set(names).size !== names.length) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return names;
}

async function selectExistingWorkbook(editor, title, pickerUrl) {
  editor.stage = 'sheet_existing_picker_search';
  const observe = args => editor.observe({ embeddedControlPath: sheetPickerPath, includeControls: true, ...args });
  const readSearchField = async () => {
    const until = performance.now() + 12_000;
    do {
      for (const label of UI.pickerSearch) {
        let frame;
        try { frame = await observe({ controlQuery: label }); }
        catch (error) {
          // Mounting the same picker may temporarily retire an observation.
          if (error.browser?.reason !== 'stale_frame') throw error;
          break;
        }
        const items = frame.controls.filter(item => item.label === label && ['combobox', 'textbox'].includes(item.role));
        if (frame.embeddedControlPath !== sheetPickerPath || frame.scanLimited || frame.nextControlsOffset !== null || items.length > 1) {
          throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
        }
        if (items.length) return { frame, item: items[0] };
      }
      await delay(250);
    } while (performance.now() < until);
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  };

  let searchField = await readSearchField();
  try { await editor.click(searchField); }
  catch (error) {
    // The newly mounted search box may move before the native focus click.
    if (error.browser?.reason !== 'panel_input_not_dispatched') throw error;
    searchField = await readSearchField();
    await editor.click(searchField);
  }
  const { label } = searchField.item;
  const checks = [{ id: 'picker_url', label, match: 'equals', values: [pickerUrl] }];
  const fieldMatched = frame => frame.fieldChecks?.some(item => item.id === 'picker_url' && item.state === 'matches');
  const focused = await observe({ controlQuery: label });
  await editor.call('key', { frameId: focused.frameId, key: editor.platform === 'darwin' ? 'Meta+A' : 'Control+A' });
  const entry = await observe({ controlQuery: label });
  await editor.call('type-text', { frameId: entry.frameId, text: pickerUrl });
  const entered = await observe({ controlQuery: label, checks });
  if (!fieldMatched(entered)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.call('key', { frameId: entered.frameId, key: 'Enter' });

  editor.stage = 'sheet_existing_picker_result';
  const resultUntil = performance.now() + 12_000;
  let choice;
  do {
    const frame = await observe({ checks });
    const candidates = frame.controls.filter(control => control.role === 'option');
    if (!frame.scanLimited && frame.nextControlsOffset === null && fieldMatched(frame)) {
      const intended = candidates.find(item => item.label === title);
      if (intended && candidates.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
      if (intended) choice = { frame, item: intended };
    }
    if (!choice) await delay(250);
  } while (!choice && performance.now() < resultUntil);
  if (!choice) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  // Google can select the sole exact result automatically. In that case the
  // option already has the required native state and needs no click.
  if (choice.item.selected !== true) await editor.click(choice);

  // The first result frame can catch Insert while Google is still replacing
  // its controls. Get a fresh panel observation even for automatic selection.
  // The host revalidates the field and selection at the eventual click.
  const review = async () => {
    const insertUntil = performance.now() + 8_000;
    do {
      const reviewed = await observe({ checks });
      const selected = reviewed.controls.filter(item => item.role === 'option' && item.selected === true);
      const insert = reviewed.controls.filter(item => item.role === 'button' && UI.pickerInsert.includes(item.label));
      if (reviewed.scanLimited || reviewed.nextControlsOffset !== null || !fieldMatched(reviewed) || selected.length > 1
        || selected.some(item => item.label !== title) || insert.length > 1) break;
      if (selected.length === 1 && insert.length === 1) return { frame: reviewed, item: insert[0] };
      await delay(250);
    } while (performance.now() < insertUntil);
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  };
  return { ...await review(), review };
}

async function copySheetToSpreadsheet(editor, spec) {
  const sameBook = spec.id === spec.destination.id;
  // The visible rows of All sheets can depend on the active tab. Compare
  // both inventories from the source gid when copying inside its workbook.
  const target = sameBook ? editor : new Editor(editor.perform, spec.destination, editor.platform, false);
  // A destination link with a gid picks the tab for both inventories. A
  // workbook-only destination can reuse whichever of its tabs is already open.
  const initial = await target.openExactEditor(!new URL(target.url).hash);
  target.stage = 'sheet_destination_baseline';
  target.requireActiveSheet();
  const title = visibleEditorTitle(initial.title, 'spreadsheets');
  // All sheets may omit the active tab, leaving a one-tab destination
  // with no entries. Use two matching native exports in this case, never
  // an empty baseline or an export compared to a partial menu.
  const menuNames = await listSheetMenuNames(target, { allowMissing: !sameBook });
  if (!menuNames) {
    target.temporaryDownloads = editor.temporaryDownloads;
    target.controlMatchEnabled = editor.controlMatchEnabled;
  }
  const before = menuNames ?? await copiedSheetInventory(target);
  const former = target.url;
  if (!sameBook) {
    editor.sessionId = target.sessionId;
    await editor.openExactEditor();
  }
  editor.stage = 'sheet_existing_destination';

  let submit;
  if (sameBook) {
    await openActiveSheetMenu(editor);
    submit = await editor.localized(UI.duplicateSheet, 'menuitem');
  } else {
    await openSheetCopyMenu(editor);
    await editor.click(await editor.localized(UI.existingSheetBook, 'menuitem'));
    submit = await selectExistingWorkbook(editor, title, spec.pickerUrl);
  }

  const stage = 'sheet_existing_readback';
  editor.stage = target.stage = stage;
  // Only an explicit refusal before the protected click permits a fresh
  // observation and another attempt. Reconcile all ambiguous replies.
  if (sameBook) {
    try { await editor.click(submit); } catch { /* Inspect only the original copy. */ }
  } else {
    const clickPickerButton = ({ frame, item }) => editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y,
      expectedButtonLabel: item.label });
    try { await clickPickerButton(submit); }
    catch (first) {
      if (first.browser?.reason === 'panel_input_not_dispatched') {
        const fresh = await submit.review();
        try { await clickPickerButton(fresh); }
        catch (second) {
          if (second.browser?.reason === 'panel_input_not_dispatched') throw second;
        }
      }
    }
  }
  try {
    if (sameBook) {
      await target.openExactEditor();
    } else {
      try { await openSheetCopyResult(editor); } catch { /* The destination already has an exact ID. */ }
      // All sheets can omit the active tab. Compare both inventories
      // from the same existing gid, which still exists after copying.
      // The Open link can choose a different active tab in this book.
      target.url = former;
      const navigation = new URL(spec.destination.navigationUrl ?? former);
      navigation.hash = new URL(former).hash;
      target.navigationUrl = navigation.href;
      await target.openExactEditor();
    }
    const after = menuNames ? await listSheetMenuNames(target) : await copiedSheetInventory(target);
    const added = after.filter(name => !before.includes(name));
    if (added.length !== 1 || before.some(name => !after.includes(name))) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', target.stage);
    const [sheet] = added;
    if (sameBook) {
      // The editor can show the new name before its tab control switches the
      // live gid. Reopen the original gid after observing the added tab, then
      // select the proven name in All sheets on the freshly loaded editor.
      target.url = spec.url;
      target.navigationUrl = spec.navigationUrl;
      await target.reopen();
      target.url = (await selectSheet(target, sheet)).url;
    } else await selectExactSheet(target, { sheet, url: spec.pickerUrl });
    if (new URL(target.url).hash === new URL(former).hash || target.url === spec.url) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', target.stage);
    }
    return { outcome: 'verified', id: target.spec.id, kind: target.spec.kind, url: target.url, sheet };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', error instanceof EditorFailure ? error.browser : undefined),
      { reference: spec.pickerUrl });
  }
}

const matchedField = (frame, check) => frame.fieldChecks?.some(result => result.id === check.id && result.state === 'matches');

async function selectSheetWriteAddress(editor, address, stage) {
  editor.stage = `${stage}_selection`;
  const nameBox = await editor.setField(UI.sheetNameBox, address, 'sheet_write_address');
  const filled = await editor.observe({ checks: [nameBox] });
  if (!matchedField(filled, nameBox)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.call('key', { frameId: filled.frameId, key: 'Enter' });
  const destination = await editor.observe({ checks: [nameBox] });
  if (!matchedField(destination, nameBox)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return { frame: destination, check: nameBox };
}

async function pasteSheetRows(editor, spec, bounds, stage, before) {
  const startColumn = lettersForColumn(bounds.startColumn);
  const endColumn = lettersForColumn(bounds.endColumn);
  const start = startColumn + bounds.startRow;
  const end = endColumn + bounds.endRow;
  const range = `${start}:${end}`;
  const appending = stage === 'append';
  const address = appending || start === end ? start : range;
  const table = spec.clearMissingClipboard ?? sheetClipboardTable(spec.rows);
  const target = { ...spec, bounds };
  // An append must preserve the previous rows and every other tab. Establish
  // that evidence before dispatch so an unreadable baseline never leaves a
  // write we cannot verify. The batch path uses the same sparse comparison.
  let outside, clearMetadata;
  try {
    if (appending || spec.batch) outside = sheetGridSnapshot(before, target, editor.stage).outside;
    if (spec.clearMissingClipboard) clearMetadata = batchRangeNotesAndValidation(before, spec.sheet, range);
  } catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }
  const { frame: destination } = await selectSheetWriteAddress(editor, address, stage);

  // Selecting an A1 address only moves the cursor. Paste is the first
  // possible write. Read the resulting rectangle even if its reply was lost.
  editor.stage = `${stage}_readback`;
  try {
    try { await editor.call('paste-table', { frameId: destination.frameId, html: table }); }
    catch { /* Reconcile without replay. */ }
    // One fresh workbook proves both the literal cell types and the data
    // outside the block. The active sheet's displayed CSV cannot prove either.
    const after = await verifyWrittenRectangle(editor, spec, range, bounds);
    if (outside !== undefined && sheetGridSnapshot(after, target, editor.stage).outside !== outside
      || spec.batch && batchRangeFormat(after, target) !== batchRangeFormat(before, target)
      || clearMetadata !== undefined && batchRangeNotesAndValidation(after, spec.sheet, range) !== clearMetadata) {
      throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    }
    rememberSheetBatchState(after, spec, editor.stage);
    return { outcome: 'verified', sheet: spec.sheet, url: editor.url, range };
  } catch (cause) {
    // Read-back can fail because the browser lost the network. Keep its
    // bounded diagnostic while preserving the original write's unknown outcome.
    const browser = cause instanceof EditorFailure ? cause.browser : undefined;
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', browser), { range });
  }
}

async function verifyWrittenRectangle(editor, spec, range, bounds) {
  // Display values can hide a formula or a different value type. Strict
  // comparison uses the exported value and rejects any surviving formula.
  const snapshot = await sheetReadbackAfterWrite(editor);
  const cells = new Map();
  for (const cell of exportedSheetCells(snapshot, spec.sheet, range, { maximumCells: Infinity })) {
    cells.set(cell.cell, cell);
  }
  for (const [rowOffset, row] of spec.rows.entries()) {
    for (const [columnOffset, value] of row.entries()) {
      const address = lettersForColumn(bounds.startColumn + columnOffset) + (bounds.startRow + rowOffset);
      const cell = cells.get(address);
      const matches = spec.batch && value === '' ? cell?.value === undefined : (cell?.value ?? '') === value;
      if (cell?.error || cell && Object.hasOwn(cell, 'formula') || !matches) {
        throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
      }
    }
  }
  return snapshot;
}

async function appendSheetRows(editor, spec) {
  editor.stage = 'append_target';
  await selectExactSheet(editor, spec);
  editor.stage = 'append_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const last = lastExportedSheetRow(before, spec.sheet);
  const bounds = {
    startColumn: spec.startColumn, endColumn: spec.startColumn + spec.rows[0].length - 1,
    startRow: last + 1, endRow: last + spec.rows.length,
  };
  parseRange(lettersForColumn(bounds.endColumn) + bounds.endRow);
  checkUnmergedSheetRange(before, { ...spec, bounds }, editor.stage);
  const result = await pasteSheetRows(editor, spec, bounds, 'append', before);
  return { ...result, rowsAdded: spec.rows.length };
}

const sheetAppendRowsButton = { role: 'button', className: 'addRowsButton-ltr', labels: ['Add', 'Добавьте'] };

async function sheetAppendGrid(editor, archive, sheet) {
  const target = [...exportedWorkbookMetadata(archive)].find(item => item.name === sheet && !item.chartSheet
    && item.state === 'visible');
  if (!target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const address = await editor.control(UI.sheetNameBox, 'textbox', UI.sheetNameBox[0]);
  const grid = await readSheetGridDimensions(editor, address, target.usedRange);
  if (!grid) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return grid;
}

async function sheetAppendButton(editor) {
  const frame = await editor.observe({ controlMatch: sheetAppendRowsButton });
  if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  return { frame, item: frame.controls[0] };
}

async function prepareSheetAppendRows(editor, archive, spec) {
  if (!editor.controlMatchEnabled) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
  const grid = await sheetAppendGrid(editor, archive, spec.sheet);
  const rowCount = grid.rowCount + spec.rowCount;
  verifyAppendSheetRowCount(rowCount, editor.stage);
  const { check } = await selectSheetWriteAddress(editor, 'A' + grid.rowCount, 'append_dimension');
  editor.stage = 'append_dimension_footer';
  // Selecting the last row brings the footer near the viewport. It can sit
  // behind the tabs until the worksheet scrolls farther. Only its actually
  // hit-testable native control and numeric field authorize the next step.
  const [english, russian] = UI.sheetAppendRowCount;
  const current = await editor.findInScrollablePage(async () => {
    const first = await editor.control([english], 'textbox', english, undefined, true);
    return first.item ? first : editor.control([russian], 'textbox', russian, undefined, true);
  });
  await sheetAppendButton(editor);
  return { grid, rowCount, check, label: current.item.label };
}

async function appendSheetDimension(editor, spec) {
  editor.stage = 'append_dimension_baseline';
  const archive = await officeExport(editor, 'xlsx');
  checkSheetBatchState(archive, spec, editor.stage);
  const { grid, rowCount, check, label } = await prepareSheetAppendRows(editor, archive, spec);
  editor.stage = 'append_dimension_count';
  const count = await editor.setField([label], String(spec.rowCount), 'append_dimension_count');
  const filled = await editor.observe({ checks: [check, count] });
  if (!matchedField(filled, check) || !matchedField(filled, count)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const button = await sheetAppendButton(editor);
  const range = `${grid.rowCount + 1}:${rowCount}`;
  const confirmed = await applySheetDimensionAppend(editor, spec, button, range, { ...grid, rowCount });
  return { outcome: 'verified', range, rowsAdded: spec.rowCount, gridProperties: confirmed };
}

async function applySheetDimensionAppend(editor, spec, button, range, expected, layout) {
  editor.stage = 'append_dimension_readback';
  let dispatchFailure;
  try {
    try { await editor.click(button); } catch (error) { dispatchFailure = error; }
    // The receipt can be lost after the click. Only reread the workbook and
    // the same native grid. Reconciliation never repeats the write.
    const after = await sheetReadbackAfterWrite(editor);
    checkSheetBatchState(after, spec, editor.stage);
    if (layout && JSON.stringify(layout) !== JSON.stringify(sheetInsertionLayout(after, spec.sheet, editor.stage))) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    const confirmed = await sheetAppendGrid(editor, after, spec.sheet);
    if (confirmed.rowCount !== expected.rowCount || confirmed.columnCount !== expected.columnCount) {
      throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    }
    return confirmed;
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser ?? dispatchFailure?.browser), { range });
  }
}

function insertRightLabels(count) {
  // The wording and number formatting are shared with the left action.
  // Match every token after swapping the direction, never a partial label.
  return insertLeftLabels(count).map(label => label.replace(/\bleft\b/u, 'right').replace('слева', 'справа'));
}

function verifySheetAppendColumnPlan(width, count, stage) {
  if (count > width) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  const columnCount = width + count;
  verifyAppendSheetColumnCount(columnCount, stage);
  return columnCount;
}

async function closeSheetColumnMenu(editor) {
  for (let level = 0; level < 2; level++) {
    await editor.call('key', { frameId: (await editor.observe()).frameId, key: 'Escape' });
  }
}

async function prepareSheetAppendColumns(editor, archive, spec) {
  // Appending is equivalent to native insert-to-the-right on a default
  // layout. Reject exported hidden columns and custom inherited formats
  // before making any selection whose apparent edge could be misleading.
  const layout = sheetInsertionLayout(archive, spec.sheet, editor.stage);
  const grid = await sheetAppendGrid(editor, archive, spec.sheet);
  const columnCount = verifySheetAppendColumnPlan(grid.columnCount, spec.columnCount, editor.stage);
  const start = lettersForColumn(grid.columnCount - spec.columnCount + 1) + grid.rowCount;
  const end = lettersForColumn(grid.columnCount) + grid.rowCount;
  const { check } = await selectSheetWriteAddress(editor, start === end ? end : `${start}:${end}`, 'append_dimension');
  editor.stage = 'append_dimension_menu';
  const insert = await editor.menuControl('insert', () => editor.localized(UI.insert, 'menuitem'));
  await editor.click(insert);
  const russian = insert.item.label.startsWith(UI.insert[1]);
  const columns = UI.insertColumns[Number(russian)];
  const submenu = await editor.menuControl('insertColumns', async () => {
    const observed = await waitForGridFrame(editor, { controlQuery: russian ? 'Столб' : 'C' }, frame => {
      const items = frame.controls.filter(item => item.role === 'menuitem' && gridMenuLabel(item.label) === columns);
      return items.length === 1 ? items[0] : null;
    });
    if (!observed) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    return { frame: observed.frame, item: observed.value };
  });
  await editor.click(submenu);
  const expected = new Set(insertRightLabels(spec.columnCount).map(gridMenuLabel));
  const action = await waitForGridFrame(editor, { controlQuery: russian ? 'справа' : 'right', checks: [check] }, frame => {
    if (!matchedField(frame, check)) return null;
    const items = frame.controls.filter(item => item.role === 'menuitem' && expected.has(gridMenuLabel(item.label)));
    return items.length === 1 ? items[0] : null;
  });
  if (!action) {
    await closeSheetColumnMenu(editor);
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return { grid, columnCount, layout, button: { frame: action.frame, item: action.value } };
}

async function appendSheetColumns(editor, spec) {
  editor.stage = 'append_dimension_baseline';
  const archive = await officeExport(editor, 'xlsx');
  checkSheetBatchState(archive, spec, editor.stage);
  const { grid, columnCount, layout, button } = await prepareSheetAppendColumns(editor, archive, spec);
  const range = lettersForColumn(grid.columnCount + 1) + ':' + lettersForColumn(columnCount);
  const confirmed = await applySheetDimensionAppend(editor, spec, button, range, { ...grid, columnCount }, layout);
  return { outcome: 'verified', range, columnsAdded: spec.columnCount, gridProperties: confirmed };
}

function sheetInsertionLayout(archive, sheetName, stage) {
  const layout = exportedDefaultInsertionLayout(archive, sheetName);
  if (layout === null) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  return layout;
}

function sheetInsertionSnapshot(archive, sheetName, stage, insertion, verifyLayout) {
  const tabs = exportedWorkbookTabOrder(archive);
  if (!tabs.some(tab => tab.name === sheetName && !tab.chartSheet)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  // The range limits only the sparse XLSX iteration. Never allocate a full
  // grid or use visible/CSV values, which lose formula and literal types.
  const ranges = tabs.filter(tab => !tab.chartSheet).map(tab => ({ sheet: tab.name, range: 'A1:ZZZ10000000' }));
  const current = createHash('sha256').update(JSON.stringify(tabs) + '\n');
  if (verifyLayout) current.update(JSON.stringify(sheetInsertionLayout(archive, sheetName, stage)) + '\n');
  const expected = insertion && current.copy();
  const cells = exportedSheetCellRanges(archive, ranges, {
    maximumCells: Infinity, includeFormatting: verifyLayout, includeAnnotations: verifyLayout,
  });
  for (const { sheet, cell, formula, error, value, note, hyperlink, format, numberFormat, numberFormatId } of cells) {
    const metadata = verifyLayout ? [note, hyperlink, format, numberFormat ?? numberFormatId] : [];
    if (formula === undefined && value === undefined && !metadata.some(value => value !== undefined)) continue;
    // Formula caches can change when Sheets recalculates. Prove the expression
    // instead, and retain the original value and type for all literal cells.
    const type = formula !== undefined ? 'formula' : error ? 'error' : 'value';
    const entry = [sheet, cell, type, formula !== undefined ? formula : value];
    if (verifyLayout) entry.push(metadata);
    current.update(JSON.stringify(entry) + '\n');
    if (!insertion) continue;
    const { axis, first, count } = insertion;
    if (sheet === sheetName) {
      const { startRow, startColumn } = parseRange(cell);
      const row = axis === 'row' && startRow >= first ? startRow + count : startRow;
      const column = axis === 'column' && startColumn >= first ? startColumn + count : startColumn;
      // Cells shifted beyond the export grid cannot be reconciled.
      if (verifyLayout && (row > MAX_XLSX_ROW || column > MAX_XLSX_COLUMN)) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
      }
      if (column !== startColumn || row !== startRow) entry[1] = lettersForColumn(column) + row;
      if (column !== startColumn) parseRange(entry[1]);
    }
    if (type === 'formula') {
      const translate = axis === 'row' ? translateFormulaAfterRowInsertion : translateFormulaAfterColumnInsertion;
      entry[3] = formula && translate(formula, sheet, sheetName, first, count);
      if (!entry[3]) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    }
    expected.update(JSON.stringify(entry) + '\n');
  }
  return { current: current.digest('hex'), expected: expected?.digest('hex') };
}

async function sheetReadbackAfterWrite(editor) {
  try { return await officeExport(editor, 'xlsx'); }
  catch (error) {
    if (error.browser?.operation !== 'download-attachment' || error.browser.reason !== 'attachment_unsupported') throw error;
    // A native edit can succeed while the first XLSX response is refused.
    // The second export rechecks the same gid and session without another write.
    return officeExport(editor, 'xlsx');
  }
}

function insertAboveLabels(count) {
  if (count === 1) return ['Insert 1 row above', 'Insert one row above', 'Insert row above',
    'Вставить 1 строку выше', 'Вставить строку выше', 'Вставить строку выше: 1'];
  const rows = { one: 'строку', few: 'строки', many: 'строк' }[new Intl.PluralRules('ru').select(count)];
  const russianCount = new Intl.NumberFormat('ru').format(count);
  // The Russian Sheets submenu can put the count after the command.
  // Still match the whole label so the neighbouring "ниже" never qualifies.
  return ['Insert ' + count + ' rows above', 'Вставить ' + count + ' ' + rows + ' выше',
    'Insert ' + new Intl.NumberFormat('en').format(count) + ' rows above',
    'Вставить ' + russianCount + ' ' + rows + ' выше',
    'Вставить строки выше: ' + count, 'Вставить строки выше: ' + russianCount];
}

function insertLeftLabels(count) {
  if (count === 1) return ['Insert 1 column left', 'Insert one column left', 'Insert column left',
    'Вставить 1 столбец слева', 'Вставить столбец слева', 'Вставить столбец слева: 1', 'Вставить слева: 1'];
  const columns = { one: 'столбец', few: 'столбца', many: 'столбцов' }[new Intl.PluralRules('ru').select(count)];
  const russianCount = new Intl.NumberFormat('ru').format(count);
  return ['Insert ' + count + ' columns left', 'Вставить ' + count + ' ' + columns + ' слева',
    'Insert ' + new Intl.NumberFormat('en').format(count) + ' columns left',
    'Вставить ' + russianCount + ' ' + columns + ' слева',
    'Вставить столбцы слева: ' + count, 'Вставить столбцы слева: ' + russianCount,
    'Вставить слева: ' + count, 'Вставить слева: ' + russianCount];
}

async function insertSheetGrid(editor, spec, axis) {
  const rows = axis === 'row';
  const prefix = rows ? 'insert_rows' : 'insert_columns';
  const first = rows ? spec.beforeRow : spec.beforeColumn;
  const count = rows ? spec.rowCount : spec.columnCount;
  editor.stage = prefix + '_target';
  await selectExactSheet(editor, spec);
  editor.stage = prefix + '_baseline';
  let baseline;
  try {
    const archive = await officeExport(editor, 'xlsx');
    checkSheetBatchState(archive, spec, editor.stage);
    baseline = sheetInsertionSnapshot(archive, spec.sheet, editor.stage, { axis, first, count }, Boolean(spec.batch));
  }
  catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  // A sparse export cannot confirm that purely empty trailing grid space grew.
  // Require an observable change before dispatching the native write.
  if (baseline.current === baseline.expected) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);

  const { check } = await selectSheetWriteAddress(editor, spec.address, prefix);
  editor.stage = prefix + '_menu';
  const insert = await editor.menuControl('insert', () => editor.localized(UI.insert, 'menuitem'));
  await editor.click(insert);
  const russian = insert.item.label.startsWith(UI.insert[1]);
  const submenu = (rows ? UI.insertRows : UI.insertColumns)[Number(russian)];
  await editor.click(await editor.control(label => label.replace(/\s*[►▸›]$/u, '') === submenu, 'menuitem', submenu));

  // Verify the exact selected address and the requested count in the same
  // frame that supplies the mutating click. The other direction shifts a
  // different part of the sheet even though it inserts the same count.
  const labels = (rows ? insertAboveLabels(count) : insertLeftLabels(count)).map(displayText);
  const direction = rows ? (russian ? 'выше' : 'above') : (russian ? 'слева' : 'left');
  const frame = await editor.observe({ controlQuery: direction, checks: [check] });
  if (!matchedField(frame, check)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const actions = frame.controls.filter(item => item.role === 'menuitem' && labels.includes(displayText(item.label)));
  if (frame.scanLimited || frame.nextControlsOffset !== null || actions.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }

  editor.stage = prefix + '_readback';
  const range = rows ? spec.beforeRow + ':' + spec.lastRow : lettersForColumn(spec.beforeColumn) + ':' + lettersForColumn(spec.lastColumn);
  let dispatchFailure;
  try {
    // Even when Chromium loses the click response, only inspect the export.
    try { await editor.click({ frame, item: actions[0] }); } catch (error) { dispatchFailure = error; }
    const archive = await sheetReadbackAfterWrite(editor);
    const after = sheetInsertionSnapshot(archive, spec.sheet, editor.stage, undefined, Boolean(spec.batch));
    if (after.current !== baseline.expected) throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    rememberSheetBatchState(archive, spec, editor.stage);
    return { outcome: 'verified', sheet: spec.sheet, url: editor.url, range,
      ...(rows ? { rowsInserted: count } : { columnsInserted: count }), verification: 'xlsx_workbook_cells' };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser ?? dispatchFailure?.browser), { range });
  }
}

function sheetDimensionDeleteLabel(label, spec) {
  const rows = spec.axis === 'row';
  const [first, last] = spec.address.split(':');
  // Both the Edit submenu and the contextual wording can carry the exact
  // span. A generic Delete, Clear or cell-shift command never identifies it.
  const prefixes = rows
    ? ['row', 'rows', 'delete row', 'delete rows', 'строка', 'строки', 'удалить строку', 'удалить строки']
    : ['column', 'columns', 'delete column', 'delete columns', 'столбец', 'столбцы', 'удалить столбец', 'удалить столбцы'];
  const match = /^(.*?)\s+([a-z]+|\d+(?:[ ,]\d{3})*)(?:\s*[-–—]\s*([a-z]+|\d+(?:[ ,]\d{3})*))?$/iu.exec(displayText(label));
  if (!match || !prefixes.includes(match[1].toLowerCase())) return false;
  const coordinate = value => value?.replace(/[ ,]/gu, '').toUpperCase();
  return coordinate(match[2]) === first && (coordinate(match[3]) ?? coordinate(match[2])) === last;
}

async function deleteSheetDimension(editor, spec) {
  editor.stage = 'sheet_delete_dimension_baseline';
  const archive = await officeExport(editor, 'xlsx');
  checkSheetBatchState(archive, spec, editor.stage);
  if ((await activeExportedSheet(editor, exportedWorkbookTabOrder(archive))).name !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const layout = sheetInsertionLayout(archive, spec.sheet, editor.stage);
  const current = sheetDeletionSnapshot(archive, editor.stage, []);
  if (current !== spec.deletionBefore) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);

  const { check } = await selectSheetWriteAddress(editor, spec.address, 'sheet_delete_dimension');
  editor.stage = 'sheet_delete_dimension_menu';
  await editor.click(await editor.menuControl('edit', () => editor.localized(UI.edit, 'menuitem')));
  const submenu = await editor.observe();
  // Only an observed submenu opener is safe before the exact destructive
  // choice has been attested. A bare Delete item could act immediately.
  const choices = submenu.controls.filter(item => item.role === 'menuitem'
    && /^(?:Delete|Удалить)\s*[►▸›]$/u.test(displayText(item.label)));
  if (submenu.scanLimited || submenu.nextControlsOffset !== null || choices.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  await editor.click({ frame: submenu, item: choices[0] });
  const frame = await editor.observe({ checks: [check] });
  if (!matchedField(frame, check)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const actions = frame.controls.filter(item => item.role === 'menuitem' && sheetDimensionDeleteLabel(item.label, spec));
  if (frame.scanLimited || frame.nextControlsOffset !== null || actions.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }

  editor.stage = 'sheet_delete_dimension_readback';
  let dispatchFailure;
  try {
    // The effect can outlive a lost click response. Only export after this
    // point, so one requested deletion can never remove the next span too.
    try { await editor.click({ frame, item: actions[0] }); } catch (error) { dispatchFailure = error; }
    const after = await sheetReadbackAfterWrite(editor);
    if (JSON.stringify(sheetInsertionLayout(after, spec.sheet, editor.stage)) !== JSON.stringify(layout)
      || sheetDeletionSnapshot(after, editor.stage, []) !== spec.deletionAfter) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    rememberSheetBatchState(after, spec, editor.stage);
    return { outcome: 'verified', range: spec.address };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser ?? dispatchFailure?.browser),
      { range: spec.address });
  }
}

function sheetRangesIntersect(a, b) {
  return a.startRow <= b.endRow && b.startRow <= a.endRow && a.startColumn <= b.endColumn && b.startColumn <= a.endColumn;
}

function checkUnmergedSheetAreas(merges, spec, stage) {
  // Sheets handles a merged region as one cell. Refuse an address inside
  // that region so a write cannot land at a different anchor.
  if (!merges) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  const areas = spec.blocks?.map(block => block.spec.bounds) ?? [spec.bounds];
  for (const range of merges) {
    const merged = parseRange(range, { maximumCells: Infinity });
    if (areas.some(bounds => sheetRangesIntersect(bounds, merged))) {
      throw new EditorFailure('EDITORS_RANGE_MERGED', stage);
    }
  }
}

function checkUnmergedSheetRange(archive, spec, stage) {
  const target = exportedWorkbookMetadata(archive, { deriveUsedRange: false }).find(sheet => sheet.name === spec.sheet);
  checkUnmergedSheetAreas(target?.mergedRanges, spec, stage);
}

async function checkUnmergedSheetWrite(editor, spec) {
  checkUnmergedSheetRange(await officeExport(editor, 'xlsx'), spec, editor.stage);
}

async function writeSheetRange(editor, spec) {
  editor.stage = 'range_target';
  await selectExactSheet(editor, spec);
  editor.stage = 'range_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  checkUnmergedSheetRange(before, spec, editor.stage);
  const result = await pasteSheetRows(editor, spec, spec.bounds, 'range', before);
  return { ...result, rowsWritten: spec.rows.length };
}

async function writeSheetFormula(editor, spec) {
  editor.stage = 'formula_target';
  await selectExactSheet(editor, spec);
  editor.stage = 'formula_baseline';
  await checkUnmergedSheetWrite(editor, spec);
  const { frame: destination } = await selectSheetWriteAddress(editor, spec.cell, 'formula');
  const html = sheetFormulaTable([[spec.formula]]);
  editor.stage = 'formula_readback';
  try {
    try { await editor.call('paste-table', { frameId: destination.frameId, html }); }
    catch { /* Reconcile after the single native paste without replaying it. */ }
    const result = selectExportedFormulas(await officeExport(editor, 'xlsx'), spec.sheet, spec.cell);
    // A cached result or a literal string beginning with "=" is not enough.
    if (result.cells[0]?.formula !== spec.formula) throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    return { outcome: 'verified', sheet: spec.sheet, url: editor.url, cell: spec.cell, verification: result.representation };
  } catch {
    const error = new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    error.range = spec.cell;
    throw error;
  }
}

function sheetWorkbookGrid(archive) {
  const tabs = exportedWorkbookTabOrder(archive);
  // The range bounds sparse XLSX iteration. No empty spreadsheet grid is
  // allocated and every real worksheet, including hidden ones, is covered.
  const ranges = tabs.filter(tab => !tab.chartSheet).map(tab => ({ sheet: tab.name, range: 'A1:ZZZ10000000' }));
  const cells = exportedSheetCellRanges(archive, ranges, { maximumCells: Infinity, includeFormatting: true });
  return { tabs, cells };
}

function sheetGridSnapshot(archive, spec, stage) {
  const { tabs, cells } = sheetWorkbookGrid(archive);
  const { excludedSheet } = spec;
  const outside = createHash('sha256').update(JSON.stringify(
    excludedSheet === undefined ? tabs : tabs.filter(tab => tab.name !== excludedSheet),
  ) + '\n');
  const { startRow, endRow, startColumn, endColumn } = spec.bounds ?? {};
  let matches = 0;
  for (const { sheet, cell, formula, error, value, numberFormatId, numberFormat, format, empty } of cells) {
    if (empty || sheet === excludedSheet) continue;
    if (spec.bounds && sheet === spec.sheet) {
      const { startRow: row, startColumn: column } = parseRange(cell);
      if (row >= startRow && row <= endRow && column >= startColumn && column <= endColumn) {
        if (spec.formulas && formula === spec.formulas[row - startRow][column - startColumn]) matches++;
        continue;
      }
    }
    // A dependent formula's cached value can legitimately recalculate. An
    // unresolved shared formula, however, cannot prove its text was preserved.
    if (formula === null) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    const content = formula === undefined ? ['value', value, error] : ['formula', formula];
    outside.update(JSON.stringify([sheet, cell, content, numberFormat ?? numberFormatId, format]) + '\n');
  }
  return { outside: outside.digest('hex'), matches };
}

function checkSheetBatchState(archive, spec, stage) {
  // An operation's baseline is also the continuation check for the previous
  // verified write. A changed workbook stops the next step before dispatch.
  const { fingerprint, mergeStructure } = spec.batch ?? {};
  if (fingerprint !== undefined && sheetGridSnapshot(archive, {}, stage).outside !== fingerprint
    || mergeStructure !== undefined && sheetMergeWorkbook(archive) !== mergeStructure) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  }
}

function rememberSheetBatchState(archive, spec, stage, observedWorkbook) {
  if (!spec.batch) return;
  spec.batch.fingerprint = sheetGridSnapshot(archive, {}, stage).outside;
  // Merge rectangles can change without altering a single cell record.
  if (spec.batch.trackMerges) spec.batch.mergeStructure = observedWorkbook ?? sheetMergeWorkbook(archive);
}

function batchRangeFormat(archive, { sheet, bounds }) {
  const { startRow, endRow, startColumn, endColumn } = bounds;
  const range = `${lettersForColumn(startColumn)}${startRow}:${lettersForColumn(endColumn)}${endRow}`;
  const observed = [];
  for (const { cell, userEnteredFormat } of exportedSheetCellRanges(archive,
    [{ sheet, range }], { maximumCells: Infinity, cellFields: new Set(['userEnteredFormat']) })) {
    // Both a prior and a new formula can cause Sheets to materialize a
    // computed number format. Compare the other evidenced local overrides.
    const { numberFormat, ...format } = userEnteredFormat ?? {};
    if (Object.keys(format).length) observed.push([cell, format]);
  }
  return JSON.stringify(observed.sort(([a], [b]) => a.localeCompare(b)));
}

function batchRangeNotesAndValidation(archive, sheet, range) {
  // Clearing an entered value retains both cell notes and validation. Their
  // XLSX records can exist even when the worksheet cell itself disappears.
  const cells = exportedSheetCells(archive, sheet, range, { maximumCells: Infinity, includeAnnotations: true, includeValidation: true });
  return JSON.stringify(Array.from(cells).flatMap(item => {
    if (item.kind === 'dataValidation') return [item];
    return item.note === undefined ? [] : [{ cell: item.cell, note: item.note }];
  }));
}

async function writeSheetFormulas(editor, spec) {
  editor.stage = 'formulas_target';
  await selectExactSheet(editor, spec);
  editor.stage = 'formulas_baseline';
  let baseline, before;
  try {
    before = await officeExport(editor, 'xlsx');
    checkSheetBatchState(before, spec, editor.stage);
    checkUnmergedSheetRange(before, spec, editor.stage);
    baseline = sheetGridSnapshot(before, spec, editor.stage);
  } catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  const cellsWritten = spec.formulas.length * spec.formulas[0].length;
  const result = { sheet: spec.sheet, url: editor.url, range: spec.address, verification: 'xlsx_workbook_formulas' };
  // The baseline already proves the requested state. Pasting over it could
  // still rewrite the cells' formatting even when their formulas match.
  if (baseline.matches === cellsWritten) {
    rememberSheetBatchState(before, spec, editor.stage);
    return { ...result, outcome: 'unchanged', cellsWritten: 0 };
  }
  let annotations;
  if (spec.preserveAnnotations) {
    try { annotations = batchRangeNotesAndValidation(before, spec.sheet, spec.address); }
    catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }
  }
  const html = sheetFormulaTable(spec.formulas);
  const { frame: destination } = await selectSheetWriteAddress(editor, spec.address, 'formulas');
  editor.stage = 'formulas_readback';
  try {
    try { await editor.call('paste-table', { frameId: destination.frameId, html }); }
    catch { /* Reconcile after one native paste without replaying it. */ }
    const archive = await sheetReadbackAfterWrite(editor);
    const after = sheetGridSnapshot(archive, spec, editor.stage);
    if (after.matches !== cellsWritten || after.outside !== baseline.outside
      || spec.batch && batchRangeFormat(archive, spec) !== batchRangeFormat(before, spec)
      || annotations !== undefined && batchRangeNotesAndValidation(archive, spec.sheet, spec.address) !== annotations) {
      throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
    }
    rememberSheetBatchState(archive, spec, editor.stage);
    return { ...result, outcome: 'verified', cellsWritten };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), { range: spec.address });
  }
}

async function writeSheetBatchBlocks(editor, spec) {
  let blocks = spec.blocks;
  if (!blocks.length) return { outcome: 'unchanged' };
  let bounds = spec.bounds;
  if (spec.appendBounds) {
    editor.stage = 'append_blocks_target';
    await selectExactSheet(editor, spec);
    editor.stage = 'append_blocks_baseline';
    const archive = await officeExport(editor, 'xlsx');
    checkSheetBatchState(archive, spec, editor.stage);
    // Resolve the append area once. Calculated empty strings still
    // belong to the already-used grid, and later block writes cannot move
    // the anchor for the remainder of this request.
    const last = lastExportedSheetRow(archive, spec.sheet);
    const shift = rectangle => ({ ...rectangle, startRow: rectangle.startRow + last, endRow: rectangle.endRow + last });
    bounds = shift(spec.appendBounds);
    if (bounds.endRow > MAX_XLSX_ROW) throw new EditorFailure('EDITORS_RANGE_INVALID', editor.stage);
    blocks = blocks.map(block => {
      const bounds = shift(block.spec.bounds);
      const address = sheetBatchRange(bounds);
      return { ...block, spec: { ...block.spec, bounds, range: address, address } };
    });
    checkUnmergedSheetRange(archive, { ...spec, bounds, blocks }, editor.stage);
  }

  const range = sheetBatchRange(bounds);
  let verifiedBlocks = 0, appliedBlocks = 0, lastVerifiedRange;
  for (const { command, spec: block } of blocks) {
    const write = command === 'write-sheet-formulas' ? writeSheetFormulas : writeSheetRange;
    try {
      const result = await write(editor, { ...block, sheet: spec.sheet, batch: spec.batch });
      verifiedBlocks++;
      if (result.outcome === 'verified') appliedBlocks++;
      lastVerifiedRange = result.range;
    } catch (error) {
      if (!(error instanceof EditorFailure)) throw error;
      if (appliedBlocks && error.outcome === 'not_dispatched') error.outcome = 'partial';
      if (verifiedBlocks || error.outcome === 'unknown') {
        error.reference = { kind: 'spreadsheets', url: editor.url, sheet: spec.sheet, range, verifiedBlocks, appliedBlocks,
          ...(lastVerifiedRange && { lastVerifiedRange }) };
      }
      throw error;
    }
  }
  return { outcome: appliedBlocks ? 'verified' : 'unchanged', range };
}

function sheetFontSnapshot(archive, spec, stage, field) {
  const { startRow, endRow, startColumn, endColumn } = spec.bounds;
  const expectedCells = (endRow - startRow + 1) * (endColumn - startColumn + 1);
  let selected = 0, enabled = 0;
  // The next formatting action uses this export as its baseline. Preserve
  // the same workbook properties as alignment, including notes, validation
  // and merged ranges. Only this one font flag may change in selected cells.
  const projectCellFormat = ({ sheet, cell, format }) => {
    if (sheet !== spec.sheet || !sheetRangesIntersect(parseRange(cell), spec.bounds)) return format;
    // The toolbar toggles the current state. An absent font record cannot
    // tell us whether this cell starts with the requested flag enabled.
    if (!format?.font) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    const { [field]: flag, ...font } = format.font;
    selected++;
    if (field === 'underline' ? flag !== undefined && flag !== 'none' : flag === true) enabled++;
    return { ...format, font };
  };
  const signature = sheetPropertySnapshot(archive, stage, { projectCellFormat });
  if (selected !== expectedCells) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  return { signature, selected, enabled };
}

async function sheetFontAction(editor, control, spec) {
  const { check } = await selectSheetWriteAddress(editor, spec.address, 'format_range');
  if (!control.toolbar) {
    await editor.click(await editor.localized(['Format', 'Формат'], 'menuitem'));
    await editor.click(await editor.control(label => ['Text', 'Текст'].includes(label.replace(/\s*[►▸›]$/u, '')), 'menuitem'));
  }
  const roles = control.toolbar ? ['button'] : ['menuitem', 'menuitemcheckbox'];
  for (const query of control.labels) {
    const frame = await editor.observe({ controlQuery: query, checks: [check] });
    if (!matchedField(frame, check) || frame.scanLimited || frame.nextControlsOffset !== null) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    const actions = frame.controls.filter(item => {
      if (!roles.includes(item.role)) return false;
      const name = displayText(item.label).replace(/\s*\([^()]+\)$/u, '').toLowerCase();
      return control.labels.some(label => label.toLowerCase() === name);
    });
    if (!actions.length) continue;
    if (actions.length !== 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    return { frame, item: actions[0] };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function toggleSheetFont(editor, control, spec, before, expected) {
  const { frame, item } = await sheetFontAction(editor, control, spec);
  editor.stage = 'format_range_readback';
  let dispatchFailure;
  try {
    // A lost response can follow a persisted toggle. Inspect the result of
    // that dispatch using the same workbook and tab, without replaying it.
    try { await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y,
      ...(control.toolbar && { expectedButtonLabel: item.label }) }); }
    catch (error) { dispatchFailure = error; }
    const archive = await sheetReadbackAfterWrite(editor);
    const after = sheetFontSnapshot(archive, spec, editor.stage, control.field);
    if (after.enabled === expected && after.signature === before.signature) return archive;
  } catch (error) { dispatchFailure ??= error; }
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', dispatchFailure?.browser),
    { range: spec.address });
}

async function applySheetFontChanges(editor, spec, archive, applied) {
  editor.stage = 'format_range_baseline';
  const changes = [];
  for (const [field, enabled] of Object.entries(spec.font)) {
    const control = sheetFontControls[field];
    const before = sheetFontSnapshot(archive, spec, editor.stage, control.field);
    const expected = enabled ? before.selected : 0;
    if (before.enabled === expected) continue;
    if (before.enabled !== 0 && before.enabled !== before.selected) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    changes.push({ field, control, before, expected, enabled });
  }
  for (const [index, { field, control, before, expected, enabled }] of changes.entries()) {
    // The last confirmed export incorporates the preceding flag. Include
    // that flag in the preserved properties when verifying this toggle.
    const baseline = index ? sheetFontSnapshot(archive, spec, editor.stage, control.field) : before;
    archive = await toggleSheetFont(editor, control, spec, baseline, expected);
    applied[field] = enabled;
  }
  return archive;
}

function sheetFormattingFailure(error, reference, applied) {
  if (error instanceof EditorFailure && Object.keys(applied).length) {
    if (error.outcome === 'not_dispatched') error.outcome = 'partial';
    error.reference = { kind: 'spreadsheets', ...reference, appliedFormatting: applied };
  }
  return error;
}

async function formatSheetRange(editor, spec) {
  editor.stage = 'format_range_target';
  await selectExactSheet(editor, spec);
  editor.stage = 'format_range_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  checkUnmergedSheetRange(before, spec, editor.stage);
  const reference = { sheet: spec.sheet, url: editor.url, range: spec.address };
  const applied = {};
  try {
    const after = await applySheetFontChanges(editor, spec, before, applied);
    rememberSheetBatchState(after, spec, editor.stage);
    return { ...reference, ...spec.font, verification: 'xlsx_workbook_formatting',
      outcome: Object.keys(applied).length ? 'verified' : 'unchanged' };
  } catch (error) { throw sheetFormattingFailure(error, reference, applied); }
}

function workbookHasAlignment(archive, { address, bounds, sheet, axis, alignment }) {
  const selected = exportedSheetCellRanges(archive, [{ sheet, range: address }], {
    cellFields: new Set(['userEnteredFormat']),
  });
  const { field } = sheetAlignmentControls[axis];
  let matches = 0;
  for (const cell of selected) if (cell.userEnteredFormat?.[field] === alignment) matches++;
  return matches === (bounds.endRow - bounds.startRow + 1) * (bounds.endColumn - bounds.startColumn + 1);
}

async function sheetAlignmentAction(editor, spec) {
  const { check } = await selectSheetWriteAddress(editor, spec.address, 'sheet_alignment');
  editor.stage = 'sheet_alignment_input';
  // The Format menu combines horizontal and vertical alignment and can
  // expose two Center items. Open only the toolbar popup for this axis.
  const control = sheetAlignmentControls[spec.axis];
  const toolbar = await editor.localized(control.toolbar, 'button');
  await editor.call('click', { frameId: toolbar.frame.frameId, x: toolbar.item.x, y: toolbar.item.y,
    expectedButtonLabel: toolbar.item.label });
  const labels = control.choices[spec.alignment];
  for (const query of labels) {
    const frame = await editor.observe({ controlQuery: query, checks: [check] });
    if (!matchedField(frame, check) || frame.scanLimited || frame.nextControlsOffset !== null) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    const choices = frame.controls.filter(item => ['button', 'menuitem'].includes(item.role) && labels.includes(item.label));
    if (choices.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    if (choices.length === 1) return { frame, item: choices[0] };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function applySheetAlignment(editor, spec, before) {
  editor.stage = 'sheet_alignment_baseline';
  const proof = { alignmentRange: { sheet: spec.sheet, bounds: spec.bounds, axis: spec.axis } };
  let expected;
  try {
    // The target may be a mix of existing alignment, default text layout
    // and blank cells. Verify explicit alignment per cell, never its pixels.
    if (workbookHasAlignment(before, spec)) return null;
    expected = sheetPropertySnapshot(before, editor.stage, proof);
  } catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  const action = await sheetAlignmentAction(editor, spec);
  editor.stage = 'sheet_alignment_readback';
  let dispatchFailure;
  try {
    const { frame, item } = action;
    try { await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y,
      ...(item.role === 'button' && { expectedButtonLabel: item.label }) }); }
    catch (error) { dispatchFailure = error; }
    const after = await sheetReadbackAfterWrite(editor);
    if (workbookHasAlignment(after, spec) && sheetPropertySnapshot(after, editor.stage, proof) === expected) {
      return after;
    }
  } catch (error) { dispatchFailure ??= error; }
  // Reconcile only the result of the original explicit choice. A changed
  // selection or workbook cannot authorize another alignment click.
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', dispatchFailure?.browser),
    { range: spec.address });
}

async function alignSheetRange(editor, spec) {
  editor.stage = 'sheet_alignment_baseline';
  let archive = await officeExport(editor, 'xlsx');
  checkSheetBatchState(archive, spec, editor.stage);
  if ((await activeExportedSheet(editor, exportedWorkbookTabOrder(archive))).name !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  checkUnmergedSheetRange(archive, spec, editor.stage);
  const reference = { sheet: spec.sheet, url: editor.url, range: spec.address };
  const applied = {};
  try {
    // Toggle eligibility needs the original font state for every requested
    // flag. Check that first, then carry each verified style into the next
    // action so the next axis cannot silently undo a confirmed field.
    if (Object.keys(spec.font).length) archive = await applySheetFontChanges(editor, spec, archive, applied);
    for (const [axis, alignment] of Object.entries(spec.alignment)) {
      const after = await applySheetAlignment(editor, { ...spec, axis, alignment }, archive);
      if (after) {
        archive = after;
        applied[sheetAlignmentControls[axis].field] = alignment;
      }
    }
    rememberSheetBatchState(archive, spec, editor.stage);
    return { ...reference, outcome: Object.keys(applied).length ? 'verified' : 'unchanged' };
  } catch (error) { throw sheetFormattingFailure(error, reference, applied); }
}

async function showDocumentTabs(editor) {
  // The sidebar toggle changes only presentation. If the tabs are already
  // visible, preserve the current pane and the selected document tab.
  let show;
  try { show = await editor.localized(UI.showDocumentTabs, 'button'); }
  catch (error) { if (error.code !== 'EDITORS_UI_UNSUPPORTED') throw error; }
  if (show) await editor.click(show);
  await editor.localized(UI.hideDocumentTabs, 'button');
  return { outcome: 'tabs_visible', url: editor.url };
}

async function createFile(editor, spec) {
  if (spec.folder) return createFileInDriveFolder(editor, spec);
  try {
    // This is Google's ordinary browser creation page. Navigation itself
    // creates the file, hence all subsequent failures keep an unknown fence.
    const started = await editor.navigate(EDITORS + '/' + spec.kind + '/create');
    const frame = started.documentReference ? started : await editor.call('read-text', { includeControls: true });
    const created = editorLink(frame.documentReference, spec.kind);
    editor.url = created.url;
    return await renameFile(editor, spec.newTitle);
  } catch {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

async function createFileInDriveFolder(editor, spec) {
  const folder = new Editor(editor.perform, spec.folder, editor.platform);
  folder.stage = 'drive_create_editor';
  await folder.reopen();
  const menu = await folder.localized(UI.driveNew, 'button');
  const language = UI.driveNew.indexOf(menu.item.label);
  const { groups, blank } = driveEditorMenus[spec.kind];
  const group = groups[language];
  await folder.click(menu);
  await folder.click(await folder.control([group], 'menuitem', group));
  let action;
  for (const label of blank[language]) {
    action = await folder.control(name => name === label || name.startsWith(label + ' '), 'menuitem', label, undefined, true);
    if (action.item) break;
  }
  if (!action?.item) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', folder.stage);

  let created;
  let stage = 'drive_create_editor_open';
  try {
    // The final submenu item creates a blank editor. Chromium can return a
    // frame from the folder while Google opens the result in another tab.
    // Observe the original dispatch without opening another blank editor.
    let frame;
    try { frame = await folder.click(action); } catch { /* Inspect only the current tab. */ }
    const until = performance.now() + 15_000;
    do {
      frame ??= folder.acceptReady('read-text', await folder.readFrame({ includeControls: false }));
      if (frame.documentReference) {
        const current = editorLink(frame.documentReference);
        if (current.kind === spec.kind) {
          created = current;
          break;
        }
        // Account-indexed and canonical Drive links may describe the same
        // folder while a new editor tab is opening.
        if (current.kind !== 'drive-folder' || current.id !== spec.folder.id) {
          throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
        }
      }
      await delay(250);
      frame = undefined;
    } while (performance.now() < until);
    if (!created) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
    const file = new Editor(editor.perform, created, editor.platform);
    file.sessionId = folder.sessionId;
    stage = 'drive_create_editor_rename';
    await file.openExactEditor(true);
    const named = await renameFile(file, spec.newTitle);
    stage = 'drive_create_editor_parent';
    await verifyCreatedEditorInDriveFolder(folder, created, spec.newTitle);
    return { ...named, id: created.id, kind: spec.kind, parentUrl: spec.folder.url };
  } catch (error) {
    const failure = new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', error instanceof EditorFailure ? error.browser : undefined);
    if (created) failure.reference = created.url;
    throw failure;
  }
}

async function verifyCreatedEditorInDriveFolder(folder, created, wantedTitle) {
  if (!await findDriveChild(folder, created, wantedTitle)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', folder.stage);
}

async function findDriveChild(folder, target, wantedTitle, { requireNativeRow = false, opened } = {}) {
  // A native location action can supply the exact open folder. Keep its
  // current view so looking up the child does not navigate away and back.
  opened = opened ? folder.verifyTarget(opened) : await folder.reopen();
  const readReference = driveReferenceReader(folder);
  const label = displayText(wantedTitle);
  let cursor;
  do {
    // Enumerate visible names and positions without copying unrelated links.
    // Resolve the native link only for rows that can match the target.
    const page = await driveOrderedPage(folder, opened, { ...folder.spec, cursor }, { includeLinks: false });
    for (const { name, rowIndex } of page.items) {
      if (name !== label) continue;
      // Titles can collide. Only the exact native link of a row in this
      // folder establishes placement, even after the name has been saved.
      const item = await readReference(name, rowIndex, page.rowCount);
      if (item.id !== target.id || target.kind && item.kind !== target.kind) continue;
      if (requireNativeRow && !await matchSelectedDriveControl(folder, item.id, 'button', UI.driveCopyLink)) continue;
      return item;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

function confirmedDriveFolder(frame, name) {
  // The announcement and selected item come from the SAME parent page after
  // Save. A title in a pre-existing row could belong to an older duplicate.
  const text = frame.text.split('\n');
  const announcement = [
    `Создана папка ${name}.`, `Folder ${name} created.`, `Folder "${name}" created.`,
    `Created folder ${name}.`, `Created folder "${name}".`,
  ].some(line => text.includes(line));
  return announcement && frame.controls.some(item => item.role === 'button' && item.label === name);
}

async function createDriveFolder(editor, opened, spec) {
  editor.stage = 'drive_create_folder';
  const displayName = displayText(spec.newTitle);
  const parentUrl = spec.openByDriveId ? editorLink(opened.documentReference, 'drive-folder').url : editor.url;
  const create = await editor.localized(UI.driveNew, 'button');
  const language = UI.driveNew.indexOf(create.item.label);
  const folderLabel = UI.driveFolderName[language];
  const confirmLabel = UI.driveCreateFolder[language];
  await editor.click(create);
  // Drive leaves other folder controls in the observation behind the menu.
  // Filter in Chromium before pagination so they cannot mask the exact item.
  // Google can append a displayed shortcut to the native menu label.
  await editor.click(await editor.control(label => label === folderLabel || label.startsWith(folderLabel + ' '), 'menuitem', folderLabel));
  const field = await editor.setField(UI.driveFolderName, spec.newTitle, 'folder_title');
  const dialog = await editor.observe({ controlQuery: confirmLabel, checks: [field] });
  const button = dialog.controls.filter(item => item.role === 'button' && item.label === confirmLabel);
  if (button.length !== 1 || dialog.nextControlsOffset !== null || dialog.scanLimited
      || !dialog.fieldChecks?.some(check => check.id === field.id && check.state === 'matches')) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  editor.stage = 'drive_folder_readback';
  try {
    let result;
    try { result = await editor.click({ frame: dialog, item: button[0] }); } catch { /* Observe the same creation. */ }
    const until = performance.now() + 16_000;
    do {
      // My Drive has no document reference. If the click response does not
      // carry the exact-page proof, refresh it before using the selected row.
      const identifiable = result?.kind === 'trelio.browser-text/v1' && (!spec.collection || result.pageVerified === true);
      if (identifiable && confirmedDriveFolder(editor.verifyTarget(result), displayName)) {
        // Drive selects the just-created row. Enter only opens that row;
        // it does not repeat the creation. Read the resulting folder identity.
        await editor.call('key', { frameId: result.frameId, key: 'Enter' });
        do {
          const opened = await editor.call('read-text', { includeControls: true });
          if (opened.documentReference && opened.documentReference !== parentUrl) {
            const created = editorLink(opened.documentReference, 'drive-folder');
            editor.verifyTitle(opened, spec.newTitle);
            return { outcome: 'verified', kind: 'drive-folder', title: spec.newTitle, url: created.url, parentUrl };
          }
          await delay(350);
        } while (performance.now() < until);
        break;
      }
      await delay(350);
      result = await editor.observe({ controlQuery: displayName });
    } while (performance.now() < until);
  } catch { /* A possible Save has already occurred. */ }
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
}

const myDriveCopyLabels = [
  'Кнопка для выбора папки. Сейчас выбрана папка "Мой диск".',
  'Folder picker. Currently selected folder is "My Drive".',
];
const folderPickerLabel = /^(?:Кнопка для выбора папки\. Сейчас выбрана папка |Folder picker\. Currently selected folder is )".+"\.$/u;
const copyDestinationControls = frame => frame.controls.filter(item => item.role === 'button' && folderPickerLabel.test(item.label));

async function selectMyDriveCopyDestination(editor, stage, canOpenPicker) {
  editor.stage = stage;
  const dialog = await editor.observe();
  const pickers = copyDestinationControls(dialog);
  if (dialog.scanLimited || dialog.nextControlsOffset !== null || pickers.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  const [picker] = pickers;
  if (myDriveCopyLabels.includes(picker.label)) return dialog;
  if (!canOpenPicker) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
  await editor.click({ frame: dialog, item: picker });
  // The host activates exactly one named control in the cross-origin Drive
  // picker at a time. No step commits a copy. The final dialog must still
  // attest My Drive in the same frame as the name and sharing checks.
  for (const buttonId of ['locations', 'root', 'confirm']) {
    const frame = await editor.observe();
    try { await editor.call('click-embedded-button', { frameId: frame.frameId, buttonId }); }
    catch (error) {
      if (error.browser?.reason !== 'panel_input_not_dispatched') throw error;
      const fresh = await editor.observe();
      await editor.call('click-embedded-button', { frameId: fresh.frameId, buttonId });
    }
  }
}

async function observeCopyStagingTitle(editor, initialDialog) {
  // The folder picker can close before the copy dialog is visible again.
  // Observe only the same editor until the destination and title field are
  // present together. A conflicting folder or incomplete scan gives no focus.
  for (const wait of [0, 250, 500, 750]) {
    if (wait) await delay(wait);
    const frame = wait === 0 && initialDialog ? initialDialog : await editor.observe();
    const folders = copyDestinationControls(frame);
    const fields = frame.controls.filter(item => item.role === 'textbox' && UI.copyName.includes(item.label));
    if (frame.scanLimited || frame.nextControlsOffset !== null || folders.length > 1 || fields.length > 1
      || (folders.length === 1 && !myDriveCopyLabels.includes(folders[0].label))) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    if (folders.length === 1 && fields.length === 1) return { frame, item: fields[0] };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function findEditorCopy(editor, temporaryTitle) {
  const search = parseWorkflow('search-drive', JSON.stringify({ query: `title:"${temporaryTitle}"`, limit: 1 }));
  const finder = new Editor(editor.perform, search, editor.platform);
  finder.sessionId = editor.sessionId;
  for (let attempt = 0; attempt < 2; attempt++) {
    const page = await driveOrderedPage(finder, await finder.reopen(), search, { includeLinks: false });
    if (page.rowCount === 0) continue; // Drive can index the new title after the popup fails.
    const [row] = page.items;
    if (page.rowCount !== 1 || row?.name !== temporaryTitle) break;
    const item = await driveRowReference(finder, row.name, row.rowIndex, page.rowCount);
    if (item.kind === editor.spec.kind && item.id !== editor.spec.id) return editorLink(item.url, editor.spec.kind);
    break;
  }
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'copy_search', 'unknown');
}

async function copyEditorFile(editor, spec, opened, command, recoverThroughDrive, { preparedDestination, driveRootPicker, selectedControlMatch } = {}) {
  const revisionCopy = command === 'copy-file-revision';
  let stagingDialog;
  if (revisionCopy) {
    const { live: { frame } } = await chooseFileRevision(editor, spec);
    editor.stage = 'copy_revision_menu';
    const menu = await editor.observe({ controlMatch: { role: 'button', labels: revisionMenuLabels,
      withinSelectedItem: frame.frameId } });
    if (menu.documentReference !== frame.documentReference || menu.scanLimited || menu.nextControlsOffset !== null
      || menu.controls.length !== 1) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    await editor.click({ frame: menu, item: menu.controls[0] });
    await editor.click(await editor.localized(UI.copy, 'menuitem'));
    await selectMyDriveCopyDestination(editor, 'copy_revision_destination', true);
  } else {
    editor.stage = 'copy_dialog';
    await editor.click(await editor.localized(UI.file, 'menuitem'));
    if (spec.kind === 'presentation') {
      // Copy the whole deck even when the link started on one slide.
      const submenus = UI.copy.flatMap(label => [label + ' ►', label + ' ▸']);
      await editor.click(await editor.localized(submenus, 'menuitem'));
      await editor.click(await editor.localized(UI.copyPresentation, 'menuitem'));
    } else await editor.click(await editor.localized(UI.copy, 'menuitem'));
    if (spec.destinationFolder) stagingDialog = await selectMyDriveCopyDestination(editor, 'copy_destination', driveRootPicker);
  }
  editor.stage = 'copy_dialog';
  const russian = opened?.title.endsWith(titleLabels[spec.kind][1]);
  const newTitle = spec.newTitle ?? (russian ? 'Копия ' : 'Copy of ')
    + visibleEditorTitle(opened.title, spec.kind);
  if (!validNewTitle(newTitle, spec.kind)) throw new EditorFailure('EDITORS_SPEC_INVALID', editor.stage);
  // When the popup fails, recover only a uniquely named creation. A folder
  // copy also needs this identity before moving a new file out of My Drive.
  const temporaryTitle = recoverThroughDrive ? `Fippo copy ${randomUUID()}` : undefined;
  const copyTitle = temporaryTitle ?? newTitle;
  editor.stage = 'copy_dialog_fields';
  const titleControl = spec.destinationFolder ? await observeCopyStagingTitle(editor, stagingDialog) : undefined;
  const name = await editor.setField(UI.copyName, copyTitle, 'copy_title', titleControl);
  // Tying all checks to the same observation avoids copying inherited
  // sharing or comments when Google restores earlier dialog preferences.
  editor.stage = 'copy_dialog_commit_checks';
  const dialog = await editor.observe({ checks: [name] });
  const checks = [UI.copyShares, UI.copyComments].every(labels => {
    const options = dialog.controls.filter(item => item.role === 'checkbox' && labels.includes(item.label));
    return (revisionCopy && options.length === 0) || options.length === 1 && options[0].checked === false;
  });
  const destination = copyDestinationControls(dialog);
  const confirm = dialog.controls.filter(item => item.role === 'button' && UI.copy.includes(item.label));
  if (!checks || destination.length !== 1 || !myDriveCopyLabels.includes(destination[0].label)
      || confirm.length !== 1 || dialog.scanLimited || dialog.nextControlsOffset !== null
      || !dialog.fieldChecks?.some(result => result.id === name.id && result.state === 'matches')) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  let copied, canLookUp = Boolean(temporaryTitle);
  try {
    try { await editor.click({ frame: dialog, item: confirm[0] }); } catch { /* Verify the original copy only. */ }
    const until = performance.now() + 15_000;
    do {
      const observed = await editor.readFrame({ includeControls: false });
      if (canLookUp && observed?.state === 'error' && observed.reason === 'document_blocked'
        && observed.documentDiagnostic?.stage === 'browser_error_page') {
        editor.pinSession(observed);
        break;
      }
      const frame = editor.acceptReady('read-text', observed);
      if (frame.kind === 'trelio.browser-text/v1' && frame.documentReference
          && visibleEditorTitle(frame.title, spec.kind) === displayText(copyTitle)) {
        const target = editorLink(frame.documentReference, spec.kind);
        if (target.id !== spec.id) { copied = target; break; }
      }
      await delay(250);
    } while (performance.now() < until);
  } catch { canLookUp = false; } // A protected refusal or lost session never authorizes switching routes.
  let stage = 'readback';
  try {
    if (!copied && canLookUp) {
      stage = 'copy_search';
      copied = await findEditorCopy(editor, temporaryTitle);
    }
    if (!copied) throw Error('unverified copy');
    if (temporaryTitle) {
      stage = 'copy_rename';
      const created = new Editor(editor.perform, { ...copied, title: temporaryTitle }, editor.platform);
      created.sessionId = editor.sessionId;
      await created.openExactEditor(true);
      const renamed = await renameFile(created, newTitle);
      copied.url = renamed.url;
    }
    if (spec.destinationFolder) {
      stage = 'copy_destination_readback';
      // The exact-folder picker is available in Drive's native file viewer.
      // Stage the verified copy in My Drive, then move only its new ID.
      // The same protected picker rejects a separate access confirmation.
      const sourceFolder = { kind: 'drive-folder', url: myDrive, collection: true };
      if (preparedDestination) {
        const viewer = new Editor(editor.perform, driveMetadataSpec(copied, newTitle), editor.platform);
        viewer.sessionId = editor.sessionId;
        await moveDriveFileFromVerifiedSource(viewer, { ...viewer.spec, sourceFolder, destinationFolder: spec.destinationFolder },
          { kind: copied.kind, url: copied.url, name: newTitle }, preparedDestination, { verifyNewCopyParent: selectedControlMatch });
      } else {
        const root = new Editor(editor.perform, sourceFolder, editor.platform);
        root.sessionId = editor.sessionId;
        if (!await findDriveChild(root, copied, newTitle)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
      }
    }
    return { outcome: 'verified', title: newTitle, url: copied.url,
      ...(command === 'copy-document' ? {} : { id: copied.id, kind: spec.kind }),
      ...(spec.destinationFolder ? { destinationFolderUrl: spec.destinationFolder.url } : {}),
      ...(revisionCopy ? { sourceUrl: spec.url, revisionRef: spec.revisionRef } : {}) };
  } catch (error) {
    // Never replay creation when rename or placement cannot be verified.
    // The known copy, staging name and requested folder identify reconciliation.
    const failure = new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', error instanceof EditorFailure ? error.browser : undefined);
    if (copied) failure.reference = copied.url;
    if (temporaryTitle) failure.copy = { temporaryTitle, targetTitle: newTitle,
      ...(spec.destinationFolder ? { destinationFolderUrl: spec.destinationFolder.url } : {}) };
    throw failure;
  }
}

function expectedDocumentReplacement(before, { search, replacement }, stage) {
  const at = before.indexOf(search);
  if (at < 0 || before.indexOf(search, at + 1) !== -1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', stage);
  return search === replacement ? before : before.slice(0, at) + replacement + before.slice(at + search.length);
}

const docsCurrentTabLabels = ['Current Tab', 'This Tab', 'Текущая вкладка', 'Эта вкладка'];
const docsAllTabLabels = ['All Tabs', 'Все вкладки'];
const docsCurrentSearchTab = /^(?:Current Tab|This Tab|Текущая вкладка|Эта вкладка)$/iu;
const docsAllSearchTabs = /^(?:All Tabs|Все вкладки)$/iu;
const docsSelectedSearchScope = item => ['button', 'combobox', 'select'].includes(item.role)
  || item.role === 'option' && item.selected === true || item.role === 'radio' && item.checked === true;
const docsFindScopeUi = [
  { heading: 'Find and replace', find: 'Find', replacement: 'Replace with', selector: 'Search',
    choices: [...docsCurrentTabLabels.slice(0, 2), docsAllTabLabels[0]] },
  { heading: 'Найти и заменить', find: 'Найти', replacement: 'Заменить на', selector: 'Поиск',
    choices: [...docsCurrentTabLabels.slice(2), docsAllTabLabels[1]] },
];

function documentSearchScope(frame) {
  if (frame.scanLimited || frame.nextOffset !== null) return undefined;
  // The actual Docs combobox is labelled Search, while its selected option
  // is rendered on a separate line in the Find dialog. Use that exact
  // dialog header and field sequence, even if background toolbar controls
  // paginate. An occurrence elsewhere in the document cannot prove scope.
  const lines = (frame.text?.split('\n') ?? []).map(displayText);
  const named = lines.flatMap((line, index) => {
    // The match counter appears between Find and Replace with after typing.
    const replacementLine = /^\d+\s+(?:из|of)\s+\d+$/u.test(lines[index + 2] ?? '') ? index + 3 : index + 2;
    const ui = docsFindScopeUi.find(candidate => line === candidate.heading && lines[index + 1] === candidate.find
      && lines[replacementLine] === candidate.replacement && lines[replacementLine + 1] === candidate.selector);
    if (!ui) return [];
    const label = lines[replacementLine + 2];
    if (!docsCurrentSearchTab.test(label ?? '') && !docsAllSearchTabs.test(label ?? '')) return [];
    return [{ label, selector: ui.selector, choices: ui.choices }];
  });
  if (named.length) {
    const [scope] = named;
    const selectors = frame.controls.filter(item => item.role === 'combobox' && item.label === scope.selector);
    return named.length === 1 && selectors.length === 1 ? scope : undefined;
  }
  if (frame.nextControlsOffset !== null) return undefined;
  const controls = frame.controls.filter(item => docsSelectedSearchScope(item)
    && (docsCurrentSearchTab.test(item.label) || docsAllSearchTabs.test(item.label)));
  if (controls.length === 1) return { label: controls[0].label, control: controls[0],
    choices: [...docsCurrentTabLabels, ...docsAllTabLabels] };
}

function scopeFreeDocumentFindDialog(frame) {
  if (frame.scanLimited || frame.nextOffset !== null) return false;
  const lines = (frame.text?.split('\n') ?? []).map(displayText);
  return docsFindScopeUi.some((ui, i) => {
    const header = lines.indexOf(ui.heading);
    if (header < 0 || lines.indexOf(ui.heading, header + 1) !== -1 || lines[header + 1] !== ui.find) return false;
    const replacement = header + (/^\d+\s+(?:из|of)\s+\d+$/u.test(lines[header + 2] ?? '') ? 3 : 2);
    // On the one-tab layout, Match case follows Replace with directly. This
    // visible sequence still identifies the form when background controls paginate.
    return lines[replacement] === ui.replacement && lines[replacement + 1] === UI.matchCase[i]
      && !frame.controls.some(item => item.role === 'combobox' && item.label === ui.selector
        || docsSelectedSearchScope(item) && (docsCurrentSearchTab.test(item.label) || docsAllSearchTabs.test(item.label)));
  });
}

async function selectDocumentSearchScope(editor, requestedLabel, matchCase, searchByRegex) {
  let frame = await editor.observe();
  let scope = documentSearchScope(frame);
  if (!scope && editor.documentTree && scopeFreeDocumentFindDialog(frame)) {
    // A modal can hide the native tab tree. Close it before entering any
    // values, verify its sole selected tab, then reopen in the same editor.
    // Re-read the layout because the reopened form can have a scope selector.
    await editor.closeFindDialog();
    if (await onlyDocumentTab(editor)) {
      await editor.openFindDialog(matchCase, searchByRegex);
      frame = await editor.observe();
      scope = documentSearchScope(frame);
      if (!scope && scopeFreeDocumentFindDialog(frame)) return true;
    }
  }
  if (!scope) throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED', editor.stage);
  if (requestedLabel.test(scope.label)) return;
  if (scope.selector) {
    const dropdown = await editor.control([scope.selector], 'combobox', scope.selector);
    if (documentSearchScope(dropdown.frame)?.label !== scope.label) {
      throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED', editor.stage);
    }
    await editor.click(dropdown);
  } else if (scope.control.role !== 'radio') {
    await editor.click({ frame, item: scope.control });
  }
  for (const label of scope.choices.filter(label => requestedLabel.test(label))) {
    const menu = await editor.observe({ controlQuery: label });
    const choices = menu.controls.filter(item => ['menuitem', 'option', 'radio'].includes(item.role)
      && item.label.toLowerCase() === label.toLowerCase());
    if (menu.scanLimited || menu.nextControlsOffset !== null || choices.length > 1) break;
    if (choices.length === 1) {
      await editor.click({ frame: menu, item: choices[0] });
      return;
    }
  }
  throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED', editor.stage);
}

async function applyDocumentReplacement(editor, spec, before, expected, { scope, count = 1, replaceAll = false } = {}) {
  editor.stage = 'replace_dialog';
  const matchCase = spec.matchCase ?? true;
  const searchByRegex = spec.searchByRegex ?? false;
  await editor.openFindDialog(matchCase, searchByRegex);
  const scopeLabel = scope === 'all' ? docsAllSearchTabs : docsCurrentSearchTab;
  const onlyTab = scope && await selectDocumentSearchScope(editor, scopeLabel, matchCase, searchByRegex);
  const search = await editor.setField(UI.find, spec.search, 'search');
  const replacement = await editor.setField(UI.replacement, spec.replacement, 'replacement');
  // Use one frame for the input check, mode, count and final button. Its token
  // is consumed on dispatch, so no other observations may intervene.
  const result = await editor.count([search, replacement], matchCase, searchByRegex);
  if (result.count !== count) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS');
  if (scope && !(scopeLabel.test(documentSearchScope(result.frame)?.label ?? '')
    || onlyTab && scopeFreeDocumentFindDialog(result.frame))) {
    throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED', editor.stage);
  }
  if (before === expected) {
    await editor.closeFindDialog();
    return before;
  }
  const labels = replaceAll ? UI.replaceAll : UI.replace;
  const buttons = result.frame.controls.filter(item => item.role === 'button' && labels.includes(item.label));
  if (buttons.length !== 1) throw new EditorFailure('EDITORS_UI_UNSUPPORTED');
  // The final click never gets another attempt. Even a failed observation
  // can follow a successful Google autosave. Close the modal and use a fresh
  // server export in the same editor. Reloading immediately after Replace
  // can interrupt autosave or open Chrome's protected beforeunload handoff.
  try {
    try { await editor.click({ frame: result.frame, item: buttons[0] }); }
    catch { /* The only operation left is the read-back. */ }
    await editor.closeFindDialog();
    // The TXT is read from Google without reloading the editor. Its exact
    // contents prove the result without a separate localized Save badge.
    const waits = [250, 750, 1500];
    for (let attempt = 0; attempt <= waits.length; attempt++) {
      const after = (await exportDocumentText(editor, scope)).replaceAll('\r\n', '\n');
      if (after === expected) return after;
      // An exact copy of the baseline can be a lagging export. A third
      // version is evidence of a different edit and must never be ignored.
      if (after !== before || attempt === waits.length) break;
      await delay(waits[attempt]);
    }
    throw new EditorFailure('EDITORS_READBACK_MISMATCH');
  } catch {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

function verifyDocumentParagraphStartStyle(layout, index, run, stage) {
  const paragraph = exportedParagraphMarkStyle(layout[index].properties);
  const previous = layout[index - 1];
  const inherited = previous ? exportedParagraphMarkStyle(previous.properties) : paragraph;
  const previousRun = previous?.chunks.at(-1);
  // Find replaces using the style of its selected first text. An insertion
  // before that text may inherit the preceding paragraph mark instead, so
  // authorize the prefix route only when the boundary proves the same style.
  if (inherited.style !== paragraph.style || inherited.properties !== run.properties
    || previousRun && previousRun.properties !== run.properties) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }
}

function planDocumentInsertion(before, { index, atBodyEnd, anchor, text: inserted }, stage) {
  // The initial section occupies index 0. Counting each paragraph's UTF-16
  // text and terminator locates the last newline, even if TXT omits it.
  // Compute this for the current ordered baseline, including earlier steps.
  const insertionIndex = atBodyEnd
    ? before.paragraphs.reduce((length, paragraph) => length + paragraph.length + 1, 0)
    : index;
  const { paragraphIndex, offset: end } = documentParagraphPosition(before.paragraphs, insertionIndex);
  const paragraph = before.layout[paragraphIndex];
  if (!paragraph || anchor !== undefined && (end < anchor.length || paragraph.text.slice(end - anchor.length, end) !== anchor)) {
    throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
  }
  const segments = new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(paragraph.text);
  const boundary = offset => documentGraphemeBoundary(paragraph.text, segments, offset);
  if (!boundary(end)) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);

  // Find applies the style of its first selected character. Choose a run
  // that agrees with the inserted text's required style.
  const atStart = end === 0;
  let runStart = 0;
  const runIndex = atStart ? 0 : paragraph.chunks.findIndex(chunk => {
    if (end > runStart && end <= runStart + chunk.text.length) return true;
    runStart += chunk.text.length;
    return false;
  });
  const run = paragraph.chunks[runIndex];
  if (!run) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);

  let search = anchor;
  if (search === undefined) {
    // Choose the longest prefix or suffix within a single run and the
    // Find field limit. If it repeats, a shorter anchor also repeats.
    const available = 512 - inserted.length;
    if (atStart) {
      verifyDocumentParagraphStartStyle(before.layout, paragraphIndex, run, stage);
      const last = Math.min(run.text.length, available);
      const finish = boundary(last) ? last : segments.containing(last).index;
      search = run.text.slice(0, finish);
    } else {
      const earliest = Math.max(runStart, end - available);
      const segment = segments.containing(earliest);
      const start = boundary(earliest) ? earliest : segment.index + segment.segment.length;
      search = paragraph.text.slice(start, end);
    }
    if (!literalText(search, 512) || /[\u2028\u2029]/u.test(search)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
    if (Buffer.byteLength(before.text) + Buffer.byteLength(inserted) > MAX_TEXT_EXPORT_BYTES) {
      throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', stage);
    }
  }
  // A legacy caller supplies their own preceding anchor. Automatic anchors
  // have already been bounded to the chosen run's grapheme boundaries.
  if (anchor !== undefined) {
    const start = end - anchor.length;
    if (!boundary(start)) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
    if (start < runStart) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }

  const edit = { search, replacement: atStart ? inserted + search : search + inserted };
  const text = expectedDocumentReplacement(before.text, edit, stage);
  const insertion = end - runStart;
  const layout = [...before.layout];
  const paragraphs = [...before.paragraphs];
  const chunks = [...paragraph.chunks];
  chunks[runIndex] = { ...run, text: run.text.slice(0, insertion) + inserted + run.text.slice(insertion) };
  paragraphs[paragraphIndex] = paragraph.text.slice(0, end) + inserted + paragraph.text.slice(end);
  layout[paragraphIndex] = { ...paragraph, text: paragraphs[paragraphIndex], chunks };
  return { edit, paragraphs, text, layout };
}

async function insertDocumentText(editor, spec) {
  editor.stage = 'baseline_export';
  const before = await documentPositionBaseline(editor, true);
  editor.stage = 'range_preflight';
  const expected = planDocumentInsertion(before, spec, editor.stage);
  await applyDocumentPosition(editor, before, expected);
  return { outcome: 'verified', ...documentTabEvidence(editor), index: spec.index, insertedCodeUnits: spec.text.length,
    verification: 'fresh_text_and_docx_layout' };
}

async function replaceDocument(editor, spec) {
  // Compare a fresh Google export before opening the modal. Checking only
  // the new phrase after saving could miss a second or an adjacent edit.
  editor.stage = 'baseline_export';
  const before = (await exportDocumentText(editor)).replaceAll('\r\n', '\n');
  const expected = expectedDocumentReplacement(before, spec);
  if (before === expected) return { outcome: 'verified', replacementCount: 0, originalCount: 1, verification: 'fresh_text_export' };
  const after = await applyDocumentReplacement(editor, spec, before, expected);
  return { outcome: 'verified', replacementCount: 1, originalCount: after.split(spec.search).length - 1, verification: 'fresh_text_export' };
}

function stoppedDocumentBatch(error, index, report, applied, stage) {
  const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', stage);
  const outcome = applied && cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome;
  return Object.assign(new EditorFailure(cause.code, cause.stage, outcome, cause.browser),
    { batch: { ...report, stoppedAt: index + 1, stepOutcome: cause.outcome } });
}

function literalUnicodeCasePattern(value) {
  // Use simple Unicode folding locally, with original UTF-16 spans. The
  // search sent to Docs stays literal.
  return new RegExp(value.replace(/[.*+?^$|[\]\\(){}]/gu, '\\$&'), 'giu');
}

function verifyCaselessMatchSpans(text, matches, count, alternative) {
  const original = text.matchAll(matches);
  let different = false, alternateCount = 0;
  for (const span of alternative) {
    const match = original.next().value;
    if (match?.index !== span.index || match[0].length !== span[0].length) different = true;
    alternateCount++;
  }
  if (alternateCount === count && different) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', 'batch_preflight');
}

function* turkicCaseMatches(text, search) {
  if (!/[Iiİı]/u.test(search) || !(/[İı]/u.test(text) || /[İı]/u.test(search))) return;
  // Turkic dotted and dotless I form different pairs from Unicode's default
  // fold. If the two match sets have equal counts, the native counter cannot
  // distinguish them. Normalize each pair to its own single-unit representative
  // for this comparison only, preserving all original match offsets.
  const turkic = value => value.replace(/[Iiİı]/gu, letter => letter === 'I' || letter === 'ı' ? 'ı' : 'İ');
  yield* turkic(text).matchAll(literalUnicodeCasePattern(turkic(search)));
}

function* expandedCaseMatches(text, search) {
  // Some caseless algorithms can expand a character, for example ß into SS.
  // Check that possible interpretation without using it to choose any edits.
  const expand = character => {
    const cased = character.toLowerCase().toUpperCase();
    return cased.length > character.length ? cased : character;
  };
  const expandedSearch = search.replace(/[^\x00-\x7f]/gu, expand);
  const boundaries = [];
  let shift = 0;
  const expandedText = text.replace(/[^\x00-\x7f]/gu, (character, index) => {
    const updated = expand(character);
    if (updated.length !== character.length) {
      const start = index + shift;
      shift += updated.length - character.length;
      boundaries.push({ start, end: start + updated.length, shift });
    }
    return updated;
  });
  if (!boundaries.length && expandedSearch === search) return;
  let next = 0, priorShift = 0;
  const sourceIndex = position => {
    while (boundaries[next]?.end <= position) priorShift = boundaries[next++].shift;
    // A match starting or ending inside an expansion cannot identify a
    // literal document substring, since it includes part of one scalar.
    return boundaries[next]?.start < position ? undefined : position - priorShift;
  };
  for (const match of expandedText.matchAll(literalUnicodeCasePattern(expandedSearch))) {
    const start = sourceIndex(match.index);
    const end = sourceIndex(match.index + match[0].length);
    if (start !== undefined && end !== undefined) yield { index: start, 0: text.slice(start, end) };
  }
}

function planDocumentPatternReplacement(text, matches, replacement, verifyCount) {
  const replacementBytes = Buffer.byteLength(replacement);
  let bytes = Buffer.byteLength(text);
  let count = 0;
  for (const [match] of text.matchAll(matches)) {
    bytes += replacementBytes - Buffer.byteLength(match);
    count++;
  }
  // Replacing a short term can exceed the bounded TXT read-back. The
  // actual matched spelling can have a different UTF-8 width from search.
  if (bytes > MAX_TEXT_EXPORT_BYTES) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', 'batch_preflight');
  verifyCount?.(count);
  // A callback preserves literal "$" sequences in the replacement.
  return { expected: text.replace(matches, () => replacement), count };
}

function planCaselessDocumentReplacement(text, { search, replacement }) {
  const matches = literalUnicodeCasePattern(search);
  return planDocumentPatternReplacement(text, matches, replacement, count => {
    verifyCaselessMatchSpans(text, matches, count, turkicCaseMatches(text, search));
    verifyCaselessMatchSpans(text, matches, count, expandedCaseMatches(text, search));
  });
}

async function replaceDocumentBatch(editor, spec) {
  if (spec.positionalEdits) return editDocumentPositions(editor, spec.positionalEdits);
  const scope = spec.documentTabScope ?? 'current';
  if (scope === 'current' && !new URL(editor.url).searchParams.has('tab')) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  editor.stage = 'baseline_export';
  let before = (await exportDocumentText(editor, scope)).replaceAll('\r\n', '\n');
  const report = { requested: spec.replacements.length, verified: 0, replacementsApplied: 0 };
  if (spec.replaceAll) report.occurrencesChanged = 0;
  const planned = (text, edit) => {
    if (!spec.replaceAll) return { expected: expectedDocumentReplacement(text, edit, 'batch_preflight'), count: 1 };
    if (edit.searchByRegex) return planDocumentPatternReplacement(text, new RegExp(edit.search, 'gu'), edit.replacement);
    if (edit.matchCase === false) return planCaselessDocumentReplacement(text, edit);
    // split/join treats "$" as literal replacement text. The visible match
    // count must agree before the native Replace all button is dispatched.
    const pieces = text.split(edit.search);
    const count = pieces.length - 1;
    const size = Buffer.byteLength(text) + count * (Buffer.byteLength(edit.replacement) - Buffer.byteLength(edit.search));
    // A short request can expand a document beyond the TXT reader's limit.
    // Catch that during plan validation, before allocating or editing.
    if (size > MAX_TEXT_EXPORT_BYTES) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', 'batch_preflight');
    return { expected: pieces.join(edit.replacement), count };
  };
  const stopped = (error, index) => stoppedDocumentBatch(error, index, report, report.replacementsApplied, editor.stage);
  // Simulate the ordered edits before dispatching any of them. A later
  // operation can refer to an earlier replacement or make a match ambiguous.
  // Keep only the working text rather than a full snapshot for each step.
  let simulated = before;
  for (const [index, edit] of spec.replacements.entries()) {
    try { simulated = planned(simulated, edit).expected; }
    catch (error) { throw stopped(error, index); }
  }
  for (const [index, edit] of spec.replacements.entries()) {
    const { expected, count } = planned(before, edit);
    const changed = expected !== before;
    // Neither the local fold nor a local regex proves a native no-op. Check
    // the dialog count even for unchanged text, with no Replace click.
    if (changed || edit.matchCase === false || edit.searchByRegex) {
      try { before = await applyDocumentReplacement(editor, edit, before, expected, { scope, count, replaceAll: spec.replaceAll }); }
      catch (error) { throw stopped(error, index); }
    }
    if (changed) {
      report.replacementsApplied++;
      if (spec.replaceAll) report.occurrencesChanged += count;
    }
    // The verified export is already the baseline for the next operation.
    // A failed operation leaves its successors undispatched.
    report.verified++;
  }
  return { outcome: 'verified', ...documentTabEvidence(editor, scope), batch: report, verification: 'fresh_text_export' };
}

async function documentPositionBaseline(editor, preserveLayout) {
  const layout = exportedPlainDocumentLayout(await officeExport(editor, 'docx'));
  if (!layout) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  const paragraphs = layout.map(paragraph => paragraph.text);
  const text = (await exportDocumentText(editor)).replaceAll('\r\n', '\n');
  plainDocumentBody(editor, paragraphs, text);
  return { paragraphs, text, ...(preserveLayout && { layout }) };
}

function documentParagraphPosition(paragraphs, index) {
  // The initial Docs section occupies index zero. Every verified plain
  // paragraph contributes its UTF-16 text plus one terminating newline,
  // including an empty paragraph. The index at the newline still belongs
  // to this paragraph. Insertion may precede it, but deletion cannot cross it.
  let offset = index - 1;
  let paragraphIndex = 0;
  while (paragraphIndex < paragraphs.length && offset > paragraphs[paragraphIndex].length) {
    offset -= paragraphs[paragraphIndex].length + 1;
    paragraphIndex++;
  }
  return { paragraphIndex, offset };
}

const documentGraphemeBoundary = (text, segments, offset) => offset === text.length || segments.containing(offset)?.index === offset;

function planDocumentDeletion(before, range, stage, expectedText) {
  const { paragraphs } = before;
  const { paragraphIndex: index, offset: start } = documentParagraphPosition(paragraphs, range.startIndex);
  const end = start + range.endIndex - range.startIndex;
  const paragraph = paragraphs[index];
  if (paragraph === undefined || end > paragraph.length) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);

  const segments = new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(paragraph);
  const boundary = offset => documentGraphemeBoundary(paragraph, segments, offset);
  const search = paragraph.slice(start, end);
  if (!boundary(start) || !boundary(end) || !literalText(search, 512) || (expectedText !== undefined && search !== expectedText)) {
    throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
  }

  // Both independent exports anchor the requested text. The one-match
  // dialog additionally proves Google's actual selection in this exact tab.
  const edit = { search, replacement: '' };
  const text = expectedDocumentReplacement(before.text, edit, stage);
  const expectedParagraphs = [...paragraphs];
  expectedParagraphs[index] = paragraph.slice(0, start) + paragraph.slice(end);
  // The protected TXT reader cannot verify a zero-byte native export.
  if (!expectedParagraphs.some(paragraph => paragraph.length)) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }
  let layout;
  if (before.layout) {
    layout = [...before.layout];
    const chunks = [];
    let offset = 0;
    for (const chunk of layout[index].chunks) {
      // Remove only the selected spans. The DOCX reader already normalizes
      // adjacent runs with the same direct properties, including after a cut.
      const retained = chunk.text.slice(0, Math.max(0, start - offset)) + chunk.text.slice(Math.max(0, end - offset));
      offset += chunk.text.length;
      if (!retained) continue;
      if (chunks.at(-1)?.properties === chunk.properties) chunks.at(-1).text += retained;
      else chunks.push({ text: retained, properties: chunk.properties });
    }
    layout[index] = { ...layout[index], text: expectedParagraphs[index], chunks };
  }
  return { edit, paragraphs: expectedParagraphs, text, ...(layout && { layout }) };
}

function sameDocumentPositionState(actual, expected) {
  return actual.text === expected.text
    && JSON.stringify(actual.layout ?? actual.paragraphs) === JSON.stringify(expected.layout ?? expected.paragraphs);
}

async function applyDocumentPosition(editor, before, expected) {
  const text = await applyDocumentReplacement(editor, expected.edit, before.text, expected.text, { scope: 'current' });
  try {
    editor.stage = 'readback';
    const layout = exportedPlainDocumentLayout(await officeExport(editor, 'docx'));
    if (!layout) throw new EditorFailure('EDITORS_READBACK_MISMATCH');
    const actual = { paragraphs: layout.map(paragraph => paragraph.text), text, ...(expected.layout && { layout }) };
    if (!sameDocumentPositionState(actual, expected)) {
      throw new EditorFailure('EDITORS_READBACK_MISMATCH');
    }
    return actual;
  } catch {
    // The replacement already ran. A missing or different file can only
    // leave the result unknown. It cannot authorize another mutation.
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'readback', 'unknown');
  }
}

async function deleteDocumentRange(editor, { range, expectedText }) {
  editor.stage = 'baseline_export';
  const before = await documentPositionBaseline(editor, false);
  editor.stage = 'range_preflight';
  const expected = planDocumentDeletion(before, range, editor.stage, expectedText);
  await applyDocumentPosition(editor, before, expected);
  return { outcome: 'verified', ...documentTabEvidence(editor), range,
    deletedCodeUnits: range.endIndex - range.startIndex, verification: 'fresh_text_and_docx_export' };
}

async function editDocumentPositions(editor, operations) {
  const report = { requested: operations.length, verified: 0,
    ...(operations.some(step => step.range) && { deletedCodeUnits: 0 }),
    ...(operations.some(step => !step.range) && { insertedCodeUnits: 0 }) };
  const plan = (before, step) => step.range ? planDocumentDeletion(before, step.range, editor.stage)
    : planDocumentInsertion(before, step, editor.stage);
  const stopped = (error, index) => stoppedDocumentBatch(error, index, report, report.verified, editor.stage);
  editor.stage = 'baseline_export';
  let before;
  try { before = await documentPositionBaseline(editor, true); }
  catch (error) { throw stopped(error, 0); }

  // Each position is relative to the document after its predecessors.
  // Simulate the full plan before any Find dialog input.
  editor.stage = 'batch_preflight';
  let simulated = before;
  for (const [index, step] of operations.entries()) {
    try { simulated = plan(simulated, step); }
    catch (error) { throw stopped(error, index); }
  }
  for (const [index, step] of operations.entries()) {
    editor.stage = 'batch_step_baseline';
    try {
      if (index) {
        // A collaborator can move a unique literal after the last verified
        // edit. Check the whole tab before authorizing another edit at
        // computed indices; the Find counter alone cannot prove its offset.
        const fresh = await documentPositionBaseline(editor, true);
        if (!sameDocumentPositionState(fresh, before)) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
        before = fresh;
      }
      const expected = plan(before, step);
      before = await applyDocumentPosition(editor, before, expected);
      if (step.range) report.deletedCodeUnits += step.range.endIndex - step.range.startIndex;
      else report.insertedCodeUnits += step.text.length;
      report.verified++;
    } catch (error) { throw stopped(error, index); }
  }
  return { outcome: 'verified', ...documentTabEvidence(editor), batch: report, verification: 'fresh_text_and_docx_layout' };
}

async function openDownloadControl(editor, format, openedFileMenuLabel) {
  let fileLabel = openedFileMenuLabel;
  if (!fileLabel) {
    const file = await editor.menuControl('file', () => editor.localized(UI.file, 'menuitem', true));
    if (!file.item) throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
    await editor.click(file);
    fileLabel = file.item.label;
  }
  const russian = fileLabel === UI.file[1];
  const downloadLabel = UI.download[Number(russian)];
  const legacyDownload = () => editor.control(downloadMenu, 'menuitem', downloadLabel, undefined, true);
  const menu = await editor.menuControl('download', legacyDownload);
  if (!menu.item) {
    // Viewer policies can hide Download completely. Dismiss File before the
    // caller falls back to the real, still-visible page. Never invent a URL
    // or issue a download through a control Google did not offer.
    await editor.call('key', { frameId: menu.frame.frameId, key: 'Escape' });
    throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
  }
  await editor.click(menu);
  // Google wraps the marked shortcut letter in a separate rendered element
  // (`Формат C SV` / `Текст в формате T XT`). Join whitespace only for the
  // type label, and still require one exact visible menu destination.
  const rule = downloadFormats[format];
  const query = format === 'pdf' && editor.spec.kind === 'spreadsheets' ? '.pdf' : rule.query[Number(russian)];
  const exactFormat = label => rule.label.test(label.replace(/\s+/gu, ''));
  const queries = Array.isArray(query) ? query : [query];
  // When the two menus were found by their markers, look for the stable
  // format token first. Keep the known label fragments for menus that split
  // the format name across several rendered nodes.
  const token = { slide_png: 'PNG', slide_svg: 'SVG', zip: 'HTML' }[format] ?? format;
  const fragments = menu.marked ? [...new Set([token, ...queries, undefined])] : queries;
  const sheetArchive = format === 'zip' && editor.spec.kind === 'spreadsheets';
  let choice;
  for (const fragment of fragments) {
    // Sheets can call its only Web page download (.html) and still deliver
    // a ZIP. Prefer an explicit archive item. If the menu has only the HTML
    // label, the native download and ZIP receipt must still verify the bytes.
    if (sheetArchive && fragment === undefined) break;
    // Some localized labels describe the current sheet without a common
    // format prefix. Check only the still-open menu and stop at its first
    // complete, unique observation of the requested format.
    choice = await editor.control(exactFormat, 'menuitem', fragment, undefined, true);
    if (choice.item) break;
  }
  if (sheetArchive && !choice.item) {
    choice = await editor.control(label => /\(\.?html\)$/iu.test(label.replace(/\s+/gu, '')),
      'menuitem', 'HTML', undefined, true);
  }
  const { frame, item } = choice;
  if (!item) {
    // Escape closes the submenu first and then its parent File menu. The
    // reader can still show the document when only this format is missing.
    await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
    const parent = await editor.menuControl('download', legacyDownload);
    if (parent.item) {
      const parentFrame = parent.marked ? await editor.observe() : parent.frame;
      await editor.call('key', { frameId: parentFrame.frameId, key: 'Escape' });
    }
    throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
  }
  return { frame, item };
}

const docsExportUi = [
  { selector: 'Tab', current: 'Current Tab', all: 'All Tabs' },
  { selector: 'Вкладка', current: 'Текущая вкладка', all: 'Все вкладки' },
];

const docsExportLabel = text => displayText(text).toLowerCase();

function docsExportScope(frame, ui) {
  const lines = (frame.text?.split('\n') ?? []).map(docsExportLabel);
  const label = docsExportLabel(ui.selector);
  const scopes = ['current', 'all'].filter(scope => {
    const value = docsExportLabel(ui[scope]);
    return lines.some((line, index) => (line === label && lines[index + 1] === value) || line === label + ': ' + value);
  });
  return scopes.length === 1 ? scopes[0] : undefined;
}

function docsExportControl(frame, label, roles) {
  if (frame.scanLimited || frame.nextControlsOffset !== null) return undefined;
  const expected = docsExportLabel(label);
  const items = frame.controls.filter(item => roles.includes(item.role) && docsExportLabel(item.label) === expected
    && item.disabled !== true);
  return items.length === 1 ? items[0] : undefined;
}

async function docsExportConfirmation(editor, requested) {
  for (const confirm of ['Export', 'Экспорт']) {
    let frame = await editor.observe({ controlQuery: confirm });
    const button = () => docsExportControl(frame, confirm, ['button']);
    if (!button()) continue;
    // Docs can render an English Tab selector and a Russian Export button
    // in the same modal. Identify the selected scope independently.
    const selections = docsExportUi.flatMap(ui => {
      const scope = docsExportScope(frame, ui);
      return scope ? [{ ui, scope }] : [];
    });
    if (selections.length !== 1) continue;
    const [{ ui, scope }] = selections;
    if (scope !== requested) {
      // The dialog belongs to the format already chosen. Change only its
      // scope, then verify the visible selection again before exporting.
      const selectorRoles = ['button', 'combobox', 'option'];
      let selector;
      for (const label of [ui[scope], ui.selector]) {
        const observed = await editor.observe({ controlQuery: label });
        const item = docsExportControl(observed, label, selectorRoles);
        if (item && docsExportScope(observed, ui) === scope) {
          selector = { frame: observed, item };
          break;
        }
      }
      if (!selector) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      await editor.click(selector);
      const menu = await editor.observe({ controlQuery: ui[requested] });
      const choice = docsExportControl(menu, ui[requested], ['menuitem', 'option']);
      if (!choice) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      await editor.click({ frame: menu, item: choice });
      frame = await editor.observe({ controlQuery: confirm });
      if (docsExportScope(frame, ui) !== requested || !button()) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      }
    }
    return { frame, item: button() };
  }
  return undefined;
}

async function download(editor, format,
  { inlineCsv = false, consumeInternally = false, documentTabScope = 'current', pngThumbnail, svgThumbnail, openedFileMenuLabel } = {}) {
  const control = await openDownloadControl(editor, format, openedFileMenuLabel);
  const source = editor.url;
  const slidesTxt = format === 'txt' && editor.spec.kind === 'presentation';
  // Slides can send its native TXT export as an opaque attachment. Use the
  // normal file receipt so both MIME forms can be verified by the skill.
  const temporaryMimeType = consumeInternally && editor.temporaryDownloads && !slidesTxt ? downloadFormats[format].mime : null;
  const request = ({ frame, item }) => editor.perform('download-attachment', {
    frameId: frame.frameId, x: item.x, y: item.y, ...(inlineCsv ? { inlineMimeType: 'text/csv' } : {}),
    ...(temporaryMimeType && { temporaryMimeType }),
    ...(pngThumbnail !== undefined && { pngThumbnail }),
    ...(svgThumbnail !== undefined && { svgThumbnail }),
  });
  let result = await request(control);
  let directAllTabs = false;
  if (editor.spec.kind === 'document') {
    // Older layouts download from the format menu immediately. In the
    // tabbed layout the same click opens a native dialog and no file link
    // is emitted. Continue only from the verified dialog's distinct button.
    let confirmedScope = false;
    if (result?.state === 'error' && result.reason === 'attachment_link_required') {
      if (result.sessionId !== undefined) editor.pinSession(result);
      const confirmation = await docsExportConfirmation(editor, documentTabScope);
      if (confirmation) {
        result = await request(confirmation);
        confirmedScope = true;
      }
    }
    directAllTabs = documentTabScope === 'all' && result?.state === 'ready' && !confirmedScope;
  }
  // A viewer may offer PPTX yet fail to deliver a native file. This refusal
  // allows visible reading. A receipt with a mismatched session, media type
  // or target is still an error and never substitutes another file.
  if (format === 'pptx' && result?.state === 'error' && ['attachment_unsupported', 'attachment_link_required'].includes(result.reason)) {
    throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
  }
  const receipt = editor.acceptReady('download-attachment', result);
  const derivative = pngThumbnail !== undefined || svgThumbnail !== undefined;
  const expectedKind = derivative ? 'trelio.browser-png-file/v1'
    : inlineCsv ? 'trelio.browser-inline-text/v1' : 'trelio.browser-file/v1';
  const expectedMime = derivative ? 'image/png' : downloadFormats[format].mime;
  const opaqueSlidesTxt = slidesTxt && receipt.mimeType === 'application/octet-stream';
  if (receipt.kind !== expectedKind || receipt.mimeType !== expectedMime && !opaqueSlidesTxt
      || inlineCsv && (receipt.reason !== 'none' || typeof receipt.text !== 'string' || !receipt.text.isWellFormed())) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  try { await editor.observe(); }
  catch (error) {
    // Chromium can retain a blocked download redirect on the original tab
    // after giving us the completed receipt. A read-only workflow can
    // reopen the verified source in the same session and attest it again.
    // Never follow the redirect, repeat the download, or interrupt a write.
    if (!editor.restoreReadTargetAfterDownload || error?.browser?.reason !== 'navigation_origin_mismatch') throw error;
    await editor.navigate(source, { knownEditor: true });
  }
  // Compare canonical identities from the control and the read-back.
  // If a selector was previously absent, it cannot silently change here.
  if (editor.url !== source) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  // Only a receipt bound to this exact editor plus the complete singleton
  // tab tree can stand in for the missing "All tabs" choice on direct TXT.
  if (directAllTabs && !(format === 'txt' && editor.documentTree && await onlyDocumentTab(editor))) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  return receipt;
}

const sheetPrintUi = [
  { heading: 'Print settings', scope: 'Export', workbook: 'Workbook', paper: 'Paper size', portrait: 'Portrait', landscape: 'Landscape' },
  { heading: 'Настройки печати', scope: 'Экспорт', workbook: 'Книга', paper: 'Размер бумаги', portrait: 'Вертикальная', landscape: 'Горизонтальная' },
];

function sheetPrintOption(frame, caption, matches) {
  const lines = frame.text.split('\n');
  return lines.some((line, index) => line === caption && lines[index + 1] !== undefined && matches(lines[index + 1]));
}

function sheetPrintPaper(label) {
  // The Russian menu uses Cyrillic А in some ISO names and shows local
  // dimensions after the name. The semantic paper name is what we compare.
  return label.split(' (')[0].replace(/^А/u, 'A').toLowerCase();
}

async function waitForSheetPrintSettings(editor, accepted) {
  const until = performance.now() + 8_000;
  do {
    const frame = await editor.observe();
    if (accepted(frame)) return frame;
    await delay(150);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
}

async function chooseSheetPrintOption(editor, caption, query, matches) {
  await editor.click(await editor.localized([caption], 'option'));
  await editor.click(await editor.control(matches, 'option', query));
}

async function exportSheetPdf(editor, layout, { consumeInternally }) {
  editor.stage = 'sheet_pdf_settings';
  await editor.click(await openDownloadControl(editor, 'pdf'));
  const settings = frame => sheetPrintUi.find(labels => frame.text.split('\n').includes(labels.heading));
  let currentSettings = await waitForSheetPrintSettings(editor, settings);
  const ui = settings(currentSettings);
  const workbook = label => label === ui.workbook;
  const hasWorkbookScope = frame => settings(frame) === ui && sheetPrintOption(frame, ui.scope, workbook);
  if (!hasWorkbookScope(currentSettings)) {
    // Export applies to the whole file even if Google opens its print form
    // on the active tab. The site's default must not truncate the workbook.
    await chooseSheetPrintOption(editor, ui.scope, ui.workbook, workbook);
    currentSettings = await waitForSheetPrintSettings(editor, hasWorkbookScope);
  }
  const paperName = layout?.paper_size.toLowerCase();
  const paper = label => sheetPrintPaper(label) === paperName;
  if (layout && !sheetPrintOption(currentSettings, ui.paper, paper)) {
    await chooseSheetPrintOption(editor, ui.paper, undefined, paper);
  }
  if (layout) {
    const orientation = await editor.localized([ui[layout.orientation]], 'radio');
    if (orientation.item.checked !== true) await editor.click(orientation);
  }

  const exportButtons = frame => frame.controls.filter(item => item.role === 'button' && item.label === ui.scope);
  // Read the settings and the Export button from one exact workbook frame.
  // Acknowledgements for individual choices do not establish this final state.
  const frame = await waitForSheetPrintSettings(editor, current => !current.scanLimited && current.nextControlsOffset === null
    && hasWorkbookScope(current)
    && (!layout || sheetPrintOption(current, ui.paper, paper) && current.controls.some(item =>
      item.role === 'radio' && item.label === ui[layout.orientation] && item.checked === true))
    && exportButtons(current).length === 1);
  const [button] = exportButtons(frame);
  editor.stage = 'sheet_pdf_download';
  const source = editor.url;
  // Both delivery modes use the same verified print button. Inline fetch asks
  // Chromium for a launch-private receipt before that button can create a file.
  const receipt = await editor.call('download-attachment', { frameId: frame.frameId, x: button.x, y: button.y,
    pdfFormDownload: true, ...(consumeInternally ? { temporaryMimeType: downloadFormats.pdf.mime } : {}) });
  await editor.observe();
  if (editor.url !== source || receipt.kind !== 'trelio.browser-file/v1' || receipt.mimeType !== downloadFormats.pdf.mime) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  return receipt;
}

async function selectSheetForRead(editor, sheet, readTabs = async () => exportedWorkbookTabOrder(await officeExport(editor, 'xlsx'))) {
  editor.requireActiveSheet();
  let selected = sheet === null ? null : await selectSheet(editor, sheet, { allowMissingMenuItem: true });
  if (!selected) {
    const tabs = await readTabs();
    const target = sheet === null ? tabs[0] : tabs.find(tab => displayText(tab.name) === sheet);
    if (!target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    // All sheets exposes visible tabs only. Unhiding a physical first tab
    // would mutate a workbook during a read.
    if (target.state !== 'visible') {
      throw new EditorFailure(sheet === null ? 'EDITORS_FIRST_SHEET_HIDDEN' : 'EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    // A delimited export cannot prove the first tab's cells if the workbook
    // declares that tab as a standalone chart. Do not select another tab.
    if (sheet === null && target.chartSheet) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    const label = displayText(target.name);
    if (tabs.filter(tab => displayText(tab.name) === label).length !== 1) {
      throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    }
    const others = tabs.filter(tab => tab !== target && tab.state === 'visible').map(tab => displayText(tab.name));
    if (sheet === null && others.length) selected = await selectSheet(editor, label, { allowMissingMenuItem: true });
    if (!selected && others.length) {
      // A native All sheets menu can omit the active tab and expose its
      // button without a selected flag. Prove the omission against the full
      // set of other visible tabs from the same verified workbook.
      const offered = await listSheetMenuNames(editor);
      if (offered.length !== others.length || new Set(others).size !== others.length || !others.every(name => offered.includes(name))) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
    }
    sheet = label;
  }
  if (selected) {
    editor.url = selected.url;
    editor.navigationUrl = undefined;
  }
  return sheet;
}

async function activeExportedSheet(editor, tabs, { verifySoleVisible = false } = {}) {
  const visible = tabs.filter(tab => tab.state === 'visible');
  if (visible.length === 1 && !verifySoleVisible) return visible[0];
  const frame = await editor.observe();
  const selected = visible.filter(tab => frame.controls.some(item => item.role === 'option'
    && item.selected === true && item.label === displayText(tab.name)));
  if (selected.length === 1 && !frame.scanLimited && frame.nextControlsOffset === null) return selected[0];
  // With hidden alternatives, an empty switcher can't prove which gid a
  // still-loading browser actually opened when only one label is visible.
  if (visible.length === 1) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  // Some Sheets layouts place only the other tabs in All sheets. Subtract
  // its complete list from the exported visible tabs to verify the active gid.
  const offered = await listSheetMenuNames(editor);
  const missing = visible.filter(tab => !offered.includes(displayText(tab.name)));
  if (missing.length === 1 && offered.length === visible.length - 1
      && new Set(visible.map(tab => displayText(tab.name))).size === visible.length) return missing[0];
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

function verifySheetAdditionPlan(tabs, spec, stage) {
  // The add button is used from the last visible sheet. An insertion before
  // hidden trailing tabs would not preserve the requested physical position.
  if (tabs.at(-1)?.state !== 'visible' || spec.sheetIndex !== undefined && spec.sheetIndex !== tabs.length) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  }
  if (spec.newSheetName !== undefined && tabs.some(tab => displayText(tab.name).toLowerCase() === spec.newSheetName.toLowerCase())) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', stage);
  }
}

function verifySheetDuplicationPlan(tabs, name, spec, stage) {
  const index = tabs.findIndex(tab => tab.name === name && !tab.chartSheet && tab.state === 'visible');
  if (index < 0) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  const initialIndex = index + 1;
  const destinationIndex = spec.insertSheetIndex;
  if (destinationIndex > tabs.length) throw new EditorFailure('EDITORS_SPEC_INVALID', stage);
  // Duplicate creates the copy beside its source. These are the existing
  // tabs it must cross to reach the final index after insertion.
  verifySheetMovePath(tabs.slice(Math.min(initialIndex, destinationIndex), Math.max(initialIndex, destinationIndex)), stage);
  if (spec.newSheetName && tabs.some(tab => displayText(tab.name).toLowerCase() === spec.newSheetName.toLowerCase())) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', stage);
  }
  return { initialIndex, destinationIndex };
}

async function confirmAddedSheet(editor, archive, fingerprint) {
  const tabs = exportedWorkbookTabOrder(archive);
  const added = tabs.at(-1);
  if (!added || added.chartSheet || added.state !== 'visible'
    || sheetGridSnapshot(archive, { excludedSheet: added.name }, editor.stage).outside !== fingerprint
    || (await activeExportedSheet(editor, tabs)).name !== added.name) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  for (const cell of exportedSheetCells(archive, added.name, 'A1:ZZZ10000000', { maximumCells: Infinity, includeAnnotations: true })) {
    // Exporters can materialize an otherwise blank cell with the default
    // number format. An entered value, formula or annotation is not blank.
    if (cell.formula !== undefined || cell.value !== undefined || cell.note !== undefined
      || cell.hyperlink !== undefined || (cell.numberFormatId ?? 0) !== 0) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
  }
  return added.name;
}

async function addSheetToBatch(editor, spec) {
  editor.stage = 'sheet_add_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const tabs = exportedWorkbookTabOrder(before);
  verifySheetAdditionPlan(tabs, spec, editor.stage);
  const last = displayText(tabs.at(-1).name);
  if (tabs.filter(tab => tab.state === 'visible' && displayText(tab.name) === last).length !== 1) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
  }
  await selectSheetForRead(editor, last, () => tabs);
  if (spec.navigationUrl) {
    const navigation = new URL(spec.navigationUrl);
    navigation.hash = new URL(editor.url).hash;
    editor.navigationUrl = navigation.href;
  }
  const fingerprint = spec.batch.fingerprint;
  let reference;
  editor.stage = 'sheet_add_input';
  try {
    const { url } = await addSheet(editor);
    editor.stage = 'sheet_add_readback';
    let archive = await sheetReadbackAfterWrite(editor);
    let sheet = await confirmAddedSheet(editor, archive, fingerprint);
    const sheetId = Number(new URLSearchParams(new URL(url).hash.slice(1)).get('gid'));
    reference = { kind: 'spreadsheets', url, sheetId, sheet };
    if (spec.newSheetName !== undefined && sheet !== spec.newSheetName) {
      editor.stage = 'sheet_add_tab_rename';
      const label = displayText(sheet);
      const frame = await editor.observe({ controlQuery: label });
      const targets = frame.controls.filter(item => ['button', 'option'].includes(item.role) && item.label === label);
      if (frame.scanLimited || frame.nextControlsOffset !== null || targets.length !== 1) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
      }
      try { await renameActiveSheet(editor, targets[0], spec.newSheetName); } catch { /* Reconcile after the possible rename. */ }
      archive = await sheetReadbackAfterWrite(editor);
      sheet = await confirmAddedSheet(editor, archive, fingerprint);
      if (sheet !== spec.newSheetName) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    rememberSheetBatchState(archive, spec, editor.stage);
    return { outcome: 'verified', sheet, sheetId, url };
  } catch (error) {
    if (error?.outcome === 'not_dispatched' && editor.stage === 'sheet_add_input') throw error;
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), { reference });
  }
}

async function duplicateSheetInWorkbook(editor, spec) {
  editor.stage = 'sheet_duplicate_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const tabs = exportedWorkbookTabOrder(before);
  const { initialIndex, destinationIndex } = verifySheetDuplicationPlan(tabs, spec.sheet, spec, editor.stage);
  const sourceUrl = editor.url;
  const contents = { compareContentAfterMove: true };
  let original, source;
  try {
    original = sheetPropertySnapshot(before, editor.stage, contents);
    source = sheetPropertySnapshot(before, editor.stage, { ...contents, scope: { only: spec.sheet } });
  } catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }

  editor.stage = 'sheet_duplicate_input';
  const frame = await editor.observe({ controlQuery: spec.sheet });
  const tabsToSelect = frame.controls.filter(item => ['button', 'option'].includes(item.role) && item.label === spec.sheet);
  if (frame.scanLimited || frame.nextControlsOffset !== null || tabsToSelect.length !== 1) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  // Sheets supports bulk Duplicate for a Shift-selected group of tabs.
  // An ordinary unmodified click on the exact native tab resets that group.
  await editor.click({ frame, item: tabsToSelect[0] });
  const selected = await editor.observe();
  const active = selected.controls.filter(item => item.role === 'option' && item.selected === true);
  if (selected.scanLimited || selected.nextControlsOffset !== null || active.length !== 1 || active[0].label !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const labels = ['Duplicate', 'Создать копию'];
  await editor.call('key', { frameId: selected.frameId, key: 'Alt+Shift+S' });
  const action = await editor.localized(labels, 'menuitem');
  if (selected.controls.some(item => item.role === 'menuitem' && labels.includes(item.label)
    && item.x === action.item.x && item.y === action.item.y)) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }

  editor.stage = 'sheet_duplicate_readback';
  let dispatchFailure;
  let reference = { kind: 'spreadsheets', url: sourceUrl, sourceSheetId: spec.sheetId, insertSheetIndex: destinationIndex };
  let copy, verifiedArchive;
  try {
    try { await editor.click(action); } catch (error) { dispatchFailure = error; }
    // The edit can select the copy or leave the original active. Export the
    // same workbook first, then bind the one new name to its native gid.
    const observed = await editor.observe({}, { allowNewSheet: true });
    const visible = editorLink(observed.documentReference, 'spreadsheets');
    editor.url = visible.url;
    editor.requireActiveSheet();
    const after = await sheetReadbackAfterWrite(editor);
    const currentTabs = exportedWorkbookTabOrder(after);
    const added = currentTabs[initialIndex];
    const remaining = currentTabs.filter((_, position) => position !== initialIndex);
    if (!added || added.chartSheet || added.state !== 'visible' || remaining.some(tab => tab.name === added.name)
      || JSON.stringify(remaining) !== JSON.stringify(tabs)
      || sheetPropertySnapshot(after, editor.stage, { ...contents, scope: { except: added.name } }) !== original
      || sheetPropertySnapshot(after, editor.stage, { ...contents, scope: { only: added.name } }) !== source) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    const name = displayText(added.name);
    if (name !== added.name || remaining.some(tab => displayText(tab.name) === name)) {
      throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    }
    if ((await activeExportedSheet(editor, currentTabs)).name !== name) {
      const workbook = new URL(sourceUrl);
      workbook.hash = '';
      await selectExactSheet(editor, { sheet: name, url: workbook.href });
    }
    const hash = new URL(editor.url).hash;
    const newSheetId = Number(/^#gid=(\d+)$/u.exec(hash)?.[1]);
    if (!batchIndex(newSheetId) || newSheetId === spec.sheetId) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    if (spec.navigationUrl) {
      const navigation = new URL(spec.navigationUrl);
      navigation.hash = hash;
      editor.navigationUrl = navigation.href;
    }
    copy = { sheet: name, sheetId: newSheetId, url: editor.url };
    reference = { ...reference, ...copy, index: initialIndex };
    verifiedArchive = after;
    rememberSheetBatchState(after, spec, editor.stage);
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser ?? dispatchFailure?.browser),
      { reference });
  }

  try {
    if (initialIndex !== destinationIndex) {
      // SheetProperties.index is measured before removing the copy from
      // its current slot, while insertSheetIndex names its final slot.
      const index = destinationIndex > initialIndex ? destinationIndex + 1 : destinationIndex;
      const moved = await moveSheetInWorkbook(editor, { ...copy, index, batch: spec.batch }, verifiedArchive);
      reference = { ...reference, index: moved.index };
    }
    if (spec.newSheetName && copy.sheet !== spec.newSheetName) {
      // The copy is already verified. Changing its title is a separate
      // state transition and only ever runs on the newly resolved gid.
      const renamed = await renameSheetInBatch(editor, { ...copy, newSheetName: spec.newSheetName, batch: spec.batch });
      copy = { ...copy, ...renamed };
    }
  } catch (error) {
    const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage, 'unknown');
    if (cause.outcome === 'not_dispatched') cause.outcome = 'partial';
    cause.reference = { ...reference, ...cause.reference, ...(spec.newSheetName && { requestedSheet: spec.newSheetName }) };
    throw cause;
  }
  return { ...copy, sourceSheetId: spec.sheetId, index: destinationIndex, outcome: 'verified' };
}

function verifySheetRenamePlan(tabs, from, to, stage) {
  const target = tabs.find(tab => tab.name === from && tab.state === 'visible' && !tab.chartSheet);
  if (!target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  if (tabs.some(tab => tab !== target && displayText(tab.name).toLowerCase() === to.toLowerCase())) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', stage);
  }
  return target;
}

function sheetDimensionExpression(source, sheet, deletions, stage) {
  for (const deletion of deletions) {
    source = typeof source === 'string' && translateFormulaAfterDimensionDeletion(source, sheet, deletion);
    if (typeof source !== 'string') throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  }
  return source;
}

function projectSheetDeleteCell(item, deletions, stage) {
  let { cell, formula } = item;
  for (const deletion of deletions) {
    const { sheet, axis, first, count } = deletion;
    if (item.sheet === sheet) {
      const { startRow, startColumn } = parseRange(cell);
      const position = axis === 'row' ? startRow : startColumn;
      if (position >= first && position < first + count) return null;
      if (position >= first + count) {
        cell = lettersForColumn(startColumn - (axis === 'column' ? count : 0)) + (startRow - (axis === 'row' ? count : 0));
      }
    }
    if (formula !== undefined) formula = sheetDimensionExpression(formula, item.sheet, [deletion], stage);
  }
  return { cell, formula };
}

function sheetDeletionSnapshot(archive, stage, deletions) {
  try { return sheetPropertySnapshot(archive, stage, { deletions }); }
  catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  }
}

function sheetPropertySnapshot(archive, stage, {
  rename, hide, freeze, deletions, compareContentAfterMove = false, alignmentRange, projectCellFormat, scope,
} = {}) {
  const hash = createHash('sha256');
  const record = value => hash.update(JSON.stringify(value) + '\n');
  const includes = name => scope?.only === undefined ? name !== scope?.except : name === scope.only;
  // When comparing a sheet to its duplicate, normalize the exported owner
  // labels but keep actual cell and rule references intact.
  const sheetName = name => scope?.only !== undefined ? '' : rename && name === rename.from ? rename.to : name;
  const expression = source => {
    const translated = typeof source === 'string' && (rename ? translateFormulaAfterSheetRename(source, rename.from, rename.to) : source);
    if (typeof translated !== 'string') throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    return translated;
  };
  const ruleExpression = (source, sheet) => {
    if (deletions?.length && sheetDimensionExpression(source, sheet, deletions, stage) !== source) {
      // These rules have their own range/context. A cell-expression
      // translation can detect a dependency, but cannot project the rule.
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    }
    return expression(source);
  };
  const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const bySheet = (a, b) => compareText(a.sheet, b.sheet);
  // Compare the ordered workbook and every sparse cell, without depending
  // on cached formula values or the location of the editor's viewport. A
  // tab move checks the exact new order separately, so key content by names.
  const sheets = [...exportedWorkbookMetadata(archive, { deriveUsedRange: false })].filter(tab => includes(tab.name));
  if (compareContentAfterMove) sheets.sort((a, b) => compareText(a.name, b.name));
  for (const { usedRange, ...sheet } of sheets) {
    record({ ...sheet, name: sheetName(sheet.name), state: sheet.name === hide ? 'hidden' : sheet.state,
      ...(sheet.name === freeze?.sheet && freeze.panes), ...(compareContentAfterMove && { index: undefined }) });
  }
  const ranges = sheets.filter(sheet => !sheet.chartSheet).map(({ name }) => ({ sheet: name, range: 'A1:ZZZ10000000' }));
  for (const item of exportedSheetCellRanges(archive, ranges, {
    maximumCells: Infinity, includeFormatting: true, includeAnnotations: true, includeValidation: true,
  })) {
    if (item.empty) continue;
    const sheet = sheetName(item.sheet);
    if (item.kind === 'dataValidation') {
      const { rangeIndex, range, formula1, formula2, ...rule } = item;
      record({ ...rule, sheet, formula1: formula1 === undefined ? undefined : ruleExpression(formula1, item.sheet),
        formula2: formula2 === undefined ? undefined : ruleExpression(formula2, item.sheet) });
      continue;
    }
    const projected = deletions?.length ? projectSheetDeleteCell(item, deletions, stage) : item;
    if (!projected) continue;
    const { cell, formula } = projected;
    const { error, value, note, hyperlink, format, numberFormat, numberFormatId } = item;
    let style = projectCellFormat ? projectCellFormat(item) : format;
    let number = numberFormat ?? numberFormatId;
    if (sheet === alignmentRange?.sheet && sheetRangesIntersect(parseRange(cell), alignmentRange.bounds)) {
      // The requested alignment is checked separately. XLSX can materialize
      // a previously absent blank cell solely to store that alignment and
      // the default numeric style. Do not equate any other new style with
      // absence or discard alignment on the other axis, wrapping or other formats.
      const { alignment, ...otherStyle } = format ?? {};
      const otherAlignment = { ...alignment };
      delete otherAlignment[alignmentRange.axis];
      if (Object.keys(otherAlignment).length) otherStyle.alignment = otherAlignment;
      style = Object.keys(otherStyle).length ? otherStyle : undefined;
      if (number === 0) number = undefined;
      if ([value, error, formula, style, number, note, hyperlink].every(entry => entry === undefined)) continue;
    }
    const content = formula === undefined ? ['value', value, error] : ['formula', expression(formula)];
    record([sheet, cell, content, style, number, note, hyperlink]);
  }
  const namedRanges = [...exportedWorkbookNamedRanges(archive)].filter(({ scope: owner }) =>
    owner.type === 'sheet' ? includes(owner.sheet) : scope?.only === undefined).map(({ name, scope: ownerScope, expression: source }) => {
    const owner = ownerScope.type === 'sheet'
      ? { ...ownerScope, sheet: sheetName(ownerScope.sheet), ...(compareContentAfterMove && { sheetIndex: undefined }) } : ownerScope;
    return JSON.stringify([name, owner, expression(source)]);
  });
  if (compareContentAfterMove) namedRanges.sort();
  for (const entry of namedRanges) hash.update(entry + '\n');
  const rules = [...exportedWorkbookFormatRules(archive)].filter(rule => includes(rule.sheet));
  if (compareContentAfterMove) rules.sort(bySheet);
  for (const { sheet, formulas, colorScale, ...rule } of rules) {
    const scale = colorScale && { ...colorScale, thresholds: colorScale.thresholds.map(({ formula, val, ...threshold }) =>
      ({ ...threshold, formula: formula === undefined ? undefined : ruleExpression(formula, sheet),
        val: val === undefined || threshold.type !== 'formula' ? val : ruleExpression(val, sheet) })) };
    record({ ...rule, sheet: sheetName(sheet), formulas: formulas?.map(formula => ruleExpression(formula, sheet)), colorScale: scale,
      ...(compareContentAfterMove && { sheetIndex: undefined }) });
  }
  if (deletions || compareContentAfterMove) {
    const charts = [...exportedWorkbookCharts(archive)].filter(chart => includes(chart.sheet));
    if (compareContentAfterMove) charts.sort(bySheet);
    for (const chart of charts) {
      if (chart.titleReference !== undefined) ruleExpression(chart.titleReference, chart.sheet);
      for (const plot of chart.plots) for (const series of plot.series) {
        for (const reference of Object.values(series.references)) ruleExpression(reference, chart.sheet);
      }
      record(scope?.only !== undefined
        ? { ...chart, sheet: '', sheetIndex: undefined, exportId: undefined, exportName: undefined }
        : compareContentAfterMove ? { ...chart, sheetIndex: undefined } : chart);
    }
  }
  return hash.digest('hex');
}

function verifySheetMovePath(tabs, stage) {
  if (tabs.some(tab => tab.chartSheet || tab.state !== 'visible')) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }
}

function sheetMovePlan(tabs, name, index, stage) {
  const from = tabs.findIndex(tab => tab.name === name && !tab.chartSheet && tab.state === 'visible');
  if (from < 0) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  if (index > tabs.length) throw new EditorFailure('EDITORS_SPEC_INVALID', stage);
  // Connector indices refer to the order before removing the source.
  // Moving to either side of the source's own slot leaves it in place.
  const to = index > from ? index - 1 : index;
  verifySheetMovePath(tabs.slice(Math.min(from, to), Math.max(from, to) + 1), stage);
  return { from, to };
}

async function moveSheetInWorkbook(editor, spec, verifiedArchive) {
  editor.stage = 'sheet_move_baseline';
  // Duplication can supply the verified export of the new copy. No input
  // intervenes before the first move and this still checks the active gid.
  const before = verifiedArchive ?? await officeExport(editor, 'xlsx');
  if (!verifiedArchive) checkSheetBatchState(before, spec, editor.stage);
  const tabs = exportedWorkbookTabOrder(before);
  const { from, to } = sheetMovePlan(tabs, spec.sheet, spec.index, editor.stage);
  if ((await activeExportedSheet(editor, tabs)).name !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const result = { sheet: spec.sheet, url: editor.url, index: to };
  if (from === to) return { ...result, outcome: 'unchanged' };
  const proof = { compareContentAfterMove: true };
  let contents;
  try { contents = sheetPropertySnapshot(before, editor.stage, proof); }
  catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }
  const step = Math.sign(to - from);
  const labels = step === 1 ? ['Move right', 'Сдвинуть вправо'] : ['Move left', 'Сдвинуть влево'];
  let index = from, latest = before;
  const reference = () => ({ kind: 'spreadsheets', url: result.url, sheet: spec.sheet, sheetId: spec.sheetId,
    index, destinationIndex: to });
  while (index !== to) {
    editor.stage = 'sheet_move_input';
    let action;
    try {
      await openActiveSheetMenu(editor);
      action = await editor.localized(labels, 'menuitem');
    } catch (error) {
      if (index === from || !(error instanceof EditorFailure)) throw error;
      throw Object.assign(new EditorFailure(error.code, error.stage, 'partial', error.browser), { reference: reference() });
    }

    editor.stage = 'sheet_move_readback';
    const next = index + step;
    [tabs[index], tabs[next]] = [tabs[next], tabs[index]];
    let dispatchFailure;
    try {
      // Reconcile this exact adjacent move even if Chromium loses the reply.
      // No further input follows when the fresh order or contents disagree.
      try { await editor.click(action); } catch (error) { dispatchFailure = error; }
      latest = await sheetReadbackAfterWrite(editor);
      if (JSON.stringify(exportedWorkbookTabOrder(latest)) !== JSON.stringify(tabs)
        || sheetPropertySnapshot(latest, editor.stage, proof) !== contents) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      }
      index = next;
    } catch (error) {
      throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser ?? dispatchFailure?.browser),
        { reference: { ...reference(), pendingIndex: next } });
    }
  }
  rememberSheetBatchState(latest, spec, editor.stage);
  return { ...result, outcome: 'verified' };
}

async function renameSheetInBatch(editor, spec) {
  editor.stage = 'sheet_rename_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const tabs = exportedWorkbookTabOrder(before);
  const { sheet: from, newSheetName: to } = spec;
  verifySheetRenamePlan(tabs, from, to, editor.stage);
  if ((await activeExportedSheet(editor, tabs)).name !== from) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const result = { sheet: to, url: editor.url };
  if (from === to) return { ...result, outcome: 'unchanged' };
  let expected;
  try { expected = sheetPropertySnapshot(before, editor.stage, { rename: { from, to } }); }
  catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }
  const frame = await editor.observe({ controlQuery: from });
  const targets = frame.controls.filter(item => ['button', 'option'].includes(item.role) && item.label === from);
  if (frame.scanLimited || frame.nextControlsOffset !== null || targets.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  let inputStarted = false;
  const reference = { kind: 'spreadsheets', url: editor.url, sheetId: spec.sheetId, sheet: from, requestedSheet: to };
  editor.stage = 'sheet_rename_input';
  try {
    try { await renameActiveSheet(editor, targets[0], to, () => { inputStarted = true; }); }
    catch (error) {
      if (!inputStarted) throw error;
      // The title field can commit when focus leaves it. After text input
      // only reconcile the book, even if the Enter response was lost.
    }
    editor.stage = 'sheet_rename_readback';
    const archive = await sheetReadbackAfterWrite(editor);
    if (sheetPropertySnapshot(archive, editor.stage, { rename: { from: to, to } }) !== expected
      || (await activeExportedSheet(editor, exportedWorkbookTabOrder(archive))).name !== to) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    rememberSheetBatchState(archive, spec, editor.stage);
    return { ...result, outcome: 'verified' };
  } catch (error) {
    if (!inputStarted) throw error;
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), { reference });
  }
}

function validateSheetVisibility(tabs, name, hidden, stage) {
  const target = tabs.find(tab => tab.name === name && !tab.chartSheet);
  if (!target || target.state !== 'visible') throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  const alternate = tabs.find(tab => tab !== target && tab.state === 'visible' && !tab.chartSheet);
  // A verified, visible sibling anchors the read-back when Sheets switches
  // away from the hidden gid. The last visible grid cannot be hidden here.
  if (hidden && !alternate) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  return { target, alternate };
}

async function setSheetVisibilityInBatch(editor, spec) {
  editor.stage = 'sheet_visibility_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const tabs = exportedWorkbookTabOrder(before);
  const { alternate } = validateSheetVisibility(tabs, spec.sheet, spec.hidden, editor.stage);
  if ((await activeExportedSheet(editor, tabs)).name !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const original = editor.url;
  const result = { sheet: spec.sheet, url: original, hidden: spec.hidden };
  // A previously hidden sheet cannot be identified by a selected tab.
  // The supported false request only confirms a live, already visible gid.
  if (!spec.hidden) return { ...result, outcome: 'unchanged' };
  let expected;
  try { expected = sheetPropertySnapshot(before, editor.stage, { hide: spec.sheet }); }
  catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage); }

  editor.stage = 'sheet_visibility_anchor';
  const originalNavigation = editor.navigationUrl;
  const label = displayText(alternate.name);
  if (!label || tabs.some(tab => tab !== alternate && displayText(tab.name) === label)) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
  }
  await selectSheetForRead(editor, label, () => tabs);
  const anchor = editor.url;
  if (anchor === original || (await activeExportedSheet(editor, tabs)).name !== alternate.name) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  // Only the browser's verified URL supplies the sibling gid. Retain the
  // original resource key for returning to either exact editor route.
  const anchorNavigation = new URL(originalNavigation ?? anchor);
  anchorNavigation.hash = new URL(anchor).hash;
  editor.url = original;
  editor.navigationUrl = originalNavigation;
  await editor.reopen();

  editor.stage = 'sheet_visibility_input';
  await openActiveSheetMenu(editor);
  const action = await editor.localized(['Hide sheet', 'Скрыть лист'], 'menuitem');
  if (action.item.disabled === true) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  editor.stage = 'sheet_visibility_readback';
  try {
    try { await editor.click(action); } catch { /* Reconcile after one possible click. */ }
    // Hide can automatically select a different sheet. First confirm the
    // same book, then read the result only from the known visible sibling.
    const switched = await editor.observe({}, { allowNewSheet: true });
    const active = editorLink(switched.documentReference, 'spreadsheets').url;
    editor.url = anchor;
    editor.navigationUrl = anchorNavigation.href;
    if (active !== anchor) await editor.reopen();
    const after = await sheetReadbackAfterWrite(editor);
    if (sheetPropertySnapshot(after, editor.stage) !== expected
      || (await activeExportedSheet(editor, exportedWorkbookTabOrder(after))).name !== alternate.name) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    rememberSheetBatchState(after, spec, editor.stage);
    return { ...result, readbackUrl: anchor, outcome: 'verified' };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), {
      reference: { kind: 'spreadsheets', ...result, sheetId: spec.sheetId, readbackUrl: anchor },
    });
  }
}

function checkSheetFreezeBoundaries(merges, freeze, stage) {
  if (!merges) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  const boundaries = Object.entries(freeze).filter(([, count]) => count > 0);
  for (const address of merges) {
    const bounds = parseRange(address, { maximumCells: Infinity });
    for (const [field, count] of boundaries) {
      const { starts, ends } = sheetFreezeAxes[field];
      // Sheets refuses a pane that divides a merged range, including one
      // created by an earlier request in the same batch.
      if (bounds[starts] <= count && bounds[ends] > count) throw new EditorFailure('EDITORS_RANGE_MERGED', stage);
    }
  }
}

function sheetFreezeLabels(field, count) {
  const row = field === 'frozenRowCount';
  const fixed = row
    ? [['No rows', 'Не закреплять строки'], ['1 row', '1 строку'], ['2 rows', 'Несколько строк (2)', '2 строки']]
    : [['No columns', 'Не закреплять столбцы'], ['1 column', '1 столбец'], ['2 columns', 'Несколько столбцов (2)', '2 столбца']];
  if (count < fixed.length) return fixed[count];
  if (!row) {
    const column = lettersForColumn(count);
    return ['Up to column ' + column, 'Up to current column (' + column + ')', 'До столбца ' + column];
  }
  return ['Up to row ' + count, 'Up to current row (' + count + ')', 'До строки ' + count];
}

async function sheetFreezeAction(editor, field, count) {
  editor.stage = 'sheet_freeze_input';
  const row = field === 'frozenRowCount';
  const check = count > 2
    ? (await selectSheetWriteAddress(editor, row ? 'A' + count : lettersForColumn(count) + '1', 'sheet_freeze')).check : null;
  await editor.click(await editor.localized(['View', 'Вид'], 'menuitem'));
  await editor.click(await editor.control(label =>
    ['Freeze', 'Закрепить'].includes(label.replace(/\s*[►▸›]$/u, '')), 'menuitem'));
  const labels = sheetFreezeLabels(field, count);
  for (const query of labels) {
    const frame = await editor.observe({ controlQuery: query, ...(check ? { checks: [check] } : {}) });
    if ((check && !matchedField(frame, check)) || frame.scanLimited || frame.nextControlsOffset !== null) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    // The dynamic label must name the exact selected boundary. A prefix
    // such as "Up to row 3" must never dispatch the option for row 30.
    const options = frame.controls.filter(item => ['menuitem', 'menuitemradio', 'menuitemcheckbox'].includes(item.role)
      && labels.includes(item.label) && item.disabled !== true);
    if (options.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    if (options.length === 1) return { frame, item: options[0] };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function freezeSheetInBatch(editor, spec) {
  editor.stage = 'sheet_freeze_baseline';
  let archive = await officeExport(editor, 'xlsx');
  checkSheetBatchState(archive, spec, editor.stage);
  const target = [...exportedWorkbookMetadata(archive, { deriveUsedRange: false })]
    .find(tab => tab.name === spec.sheet && !tab.chartSheet && tab.state === 'visible');
  if (!target || (await activeExportedSheet(editor, exportedWorkbookTabOrder(archive))).name !== spec.sheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const gridProperties = { frozenRowCount: target.frozenRows, frozenColumnCount: target.frozenColumns };
  const changes = Object.entries(spec.freeze).filter(([field, count]) => gridProperties[field] !== count);
  checkSheetFreezeBoundaries(target.mergedRanges, Object.fromEntries(changes), editor.stage);
  const reference = { kind: 'spreadsheets', url: editor.url, sheetId: spec.sheetId, sheet: spec.sheet };
  const confirmed = {};
  for (const [field, count] of changes) {
    let expected, action;
    try {
      expected = sheetPropertySnapshot(archive, editor.stage, { freeze: { sheet: spec.sheet, panes: {
        [sheetFreezeAxes[field].pane]: count,
      } } });
      action = await sheetFreezeAction(editor, field, count);
    } catch (error) {
      if (Object.keys(confirmed).length && error instanceof EditorFailure) {
        if (error.outcome === 'not_dispatched') error.outcome = 'partial';
        error.reference = { ...reference, appliedGridProperties: confirmed };
      }
      throw error;
    }
    editor.stage = 'sheet_freeze_readback';
    try {
      try { await editor.click(action); } catch { /* Reconcile after one possible click. */ }
      const after = await sheetReadbackAfterWrite(editor);
      if (sheetPropertySnapshot(after, editor.stage) !== expected) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      }
      // A second axis uses the fresh snapshot, including the first
      // verified pane and the same workbook identity. No input is replayed.
      archive = after;
      confirmed[field] = gridProperties[field] = count;
    } catch (error) {
      throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), {
        reference: { ...reference, appliedGridProperties: confirmed, pendingGridProperty: field },
      });
    }
  }
  rememberSheetBatchState(archive, spec, editor.stage);
  return { sheet: spec.sheet, url: editor.url, gridProperties, outcome: changes.length ? 'verified' : 'unchanged' };
}

function sheetMergeGeometry(existing, spec, stage) {
  if (!existing) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  const { bounds, mergeType } = spec;
  const { startRow, endRow, startColumn, endColumn } = bounds;
  const kept = [];
  for (const address of existing) {
    const area = parseRange(address, { maximumCells: Infinity });
    if (!sheetRangesIntersect(bounds, area)) {
      kept.push(address);
      continue;
    }
    // Neither unmerge nor a differently shaped merge may split a rectangle
    // which extends outside the operation's requested selection.
    if (area.startRow < startRow || area.endRow > endRow || area.startColumn < startColumn || area.endColumn > endColumn
      || mergeType === 'MERGE_ROWS' && area.startRow !== area.endRow
      || mergeType === 'MERGE_COLUMNS' && area.startColumn !== area.endColumn) {
      throw new EditorFailure('EDITORS_RANGE_MERGED', stage);
    }
  }
  if (mergeType === 'MERGE_ROWS' && startColumn < endColumn) {
    for (let row = startRow; row <= endRow; row++) kept.push(sheetBatchRange({ ...bounds, startRow: row, endRow: row }));
  } else if (mergeType === 'MERGE_COLUMNS' && startRow < endRow) {
    for (let column = startColumn; column <= endColumn; column++) {
      kept.push(sheetBatchRange({ ...bounds, startColumn: column, endColumn: column }));
    }
  } else if (mergeType === 'MERGE_ALL' && (startRow !== endRow || startColumn !== endColumn)) kept.push(spec.address);
  return kept.sort();
}

function sheetMergeWorkbook(archive, sheet, projected) {
  // The target sheet may change its merge rectangles. Every other sheet's
  // rectangles, order, visibility, and frozen rows/columns remain identical.
  return JSON.stringify([...exportedWorkbookMetadata(archive, { deriveUsedRange: false })]
    .map(({ usedRange, ...tab }) => tab.chartSheet ? tab : {
      ...tab, mergedRanges: tab.name === sheet && projected ? projected : [...tab.mergedRanges].sort(),
    }));
}

function sheetMergeContents(archive, spec, stage, checkLoss = false) {
  const hash = createHash('sha256').update(sheetGridSnapshot(archive, spec, stage).outside + '\n');
  for (const item of exportedSheetCells(archive, spec.sheet, spec.address, {
    includeAnnotations: true, includeValidation: true,
  })) {
    if (item.kind === 'dataValidation') {
      hash.update(JSON.stringify(item) + '\n');
      continue;
    }
    const { cell, formula, error, value, note, hyperlink } = item;
    if (formula === null) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
    if (formula === undefined && value === undefined && !error && note === undefined && hyperlink === undefined) continue;
    if (checkLoss && spec.mergeType !== 'UNMERGE') {
      const { startRow: row, startColumn: column } = parseRange(cell);
      const anchor = (spec.mergeType === 'MERGE_ROWS' || row === spec.bounds.startRow)
        && (spec.mergeType === 'MERGE_COLUMNS' || column === spec.bounds.startColumn);
      // The native menu can discard filled secondary cells. The unverified
      // confirmation dialog is not a proof of which cells it will clear.
      if (!anchor) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
    }
    // A native merge may restyle blank cells within the selection. Compare
    // the entered content, annotations and validation there, and retain
    // the surrounding cells' observed formatting in the separate hash.
    hash.update(JSON.stringify([cell, formula === undefined ? [value, error] : ['formula', formula], note, hyperlink]) + '\n');
  }
  return hash.digest('hex');
}

async function sheetMergeCommand(editor, spec) {
  const { check } = await selectSheetWriteAddress(editor, spec.address, 'sheet_merge');
  await editor.click(await editor.localized(['Format', 'Формат'], 'menuitem'));
  await editor.click(await editor.control(label =>
    ['Merge cells', 'Объединить ячейки'].includes(label.replace(/\s*[►▸›]$/u, '')), 'menuitem'));
  const choices = sheetMergeActions[spec.mergeType];
  for (const query of choices) {
    const frame = await editor.observe({ controlQuery: query, checks: [check] });
    if (!matchedField(frame, check) || frame.scanLimited || frame.nextControlsOffset !== null) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    const allowed = frame.controls.filter(item => item.role === 'menuitem' && choices.includes(item.label) && item.disabled !== true);
    if (allowed.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    if (allowed.length === 1) return { frame, item: allowed[0] };
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function mergeCellsInBatch(editor, spec) {
  editor.stage = 'sheet_merge_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const target = exportedWorkbookMetadata(before, { deriveUsedRange: false }).find(tab => tab.name === spec.sheet);
  const expected = sheetMergeGeometry(target?.mergedRanges, spec, editor.stage);
  const result = { range: spec.address };
  if (JSON.stringify([...target.mergedRanges].sort()) === JSON.stringify(expected)) {
    return { ...result, outcome: 'unchanged' };
  }
  const workbook = sheetMergeWorkbook(before, spec.sheet, expected);
  const contents = sheetMergeContents(before, spec, editor.stage, true);
  const action = await sheetMergeCommand(editor, spec);
  editor.stage = 'sheet_merge_readback';
  try {
    try { await editor.click(action); } catch { /* Reconcile after the one possible mutation. */ }
    const after = await sheetReadbackAfterWrite(editor);
    const observedWorkbook = sheetMergeWorkbook(after);
    if (observedWorkbook !== workbook || sheetMergeContents(after, spec, editor.stage) !== contents) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    rememberSheetBatchState(after, spec, editor.stage, observedWorkbook);
    return { ...result, outcome: 'verified' };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), {
      range: spec.address, reference: { kind: 'spreadsheets', url: editor.url, sheet: spec.sheet },
    });
  }
}

function sheetBatchWorkbookTitle(frame, expected, stage) {
  const title = visibleEditorTitle(frame.title, 'spreadsheets');
  if (!title || title === frame.title || (expected !== undefined && title !== expected)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  }
  return title;
}

async function renameSpreadsheetInBatch(editor, spec) {
  editor.stage = 'spreadsheet_title_baseline';
  const before = await officeExport(editor, 'xlsx');
  checkSheetBatchState(before, spec, editor.stage);
  const title = sheetBatchWorkbookTitle(await editor.observe(), spec.batch.title, editor.stage);
  const receipt = { title: spec.newTitle, url: spec.url };
  if (title === receipt.title) return { ...receipt, outcome: 'unchanged' };

  editor.stage = 'spreadsheet_title_input';
  let lostReply = false;
  try { await renameFile(editor, spec.newTitle); }
  catch (error) {
    if (error?.outcome !== 'unknown') throw error;
    lostReply = true;
  }
  editor.stage = 'spreadsheet_title_readback';
  try {
    // The title input can save on blur. Resolve an uncertain response
    // with an exact reopen, without re-entering the title or pressing Enter.
    if (lostReply) sheetBatchWorkbookTitle(await editor.reopen(), receipt.title, editor.stage);
    const after = await sheetReadbackAfterWrite(editor);
    checkSheetBatchState(after, spec, editor.stage);
    sheetBatchWorkbookTitle(await editor.observe(), receipt.title, editor.stage);
    return { ...receipt, outcome: 'verified' };
  } catch (error) {
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), {
      reference: { kind: 'spreadsheets', url: spec.url, requestedTitle: spec.newTitle },
    });
  }
}

async function updateSheetBatch(editor, plan, nativeSheetMenu) {
  const report = { requested: plan.steps.length, verified: 0, applied: 0, steps: [] };
  const trackTitle = plan.steps.some(step => step.command === 'rename-spreadsheet');
  const batch = { trackMerges: trackTitle || plan.steps.some(step =>
    ['merge-sheet-cells', 'sheet-visibility', 'freeze-sheet', 'delete-sheet-dimension', 'append-sheet-dimension', 'append-sheet-columns', 'move-sheet-in-workbook',
      'align-sheet-range', 'duplicate-sheet-in-workbook'].includes(step.command)) };
  const handlers = { 'append-sheet-rows': appendSheetRows, 'write-sheet-range': writeSheetRange,
    'append-sheet-dimension': appendSheetDimension,
    'append-sheet-columns': appendSheetColumns,
    'write-sheet-formulas': writeSheetFormulas, 'write-sheet-batch-blocks': writeSheetBatchBlocks, 'format-sheet-range': formatSheetRange,
    'align-sheet-range': alignSheetRange,
    'insert-sheet-rows': (editor, spec) => insertSheetGrid(editor, spec, 'row'),
    'insert-sheet-columns': (editor, spec) => insertSheetGrid(editor, spec, 'column'), 'rename-sheet': renameSheetInBatch,
    'delete-sheet-dimension': deleteSheetDimension,
    'duplicate-sheet-in-workbook': duplicateSheetInWorkbook,
    'merge-sheet-cells': mergeCellsInBatch, 'rename-spreadsheet': renameSpreadsheetInBatch, 'sheet-visibility': setSheetVisibilityInBatch,
    'freeze-sheet': freezeSheetInBatch, 'move-sheet-in-workbook': moveSheetInWorkbook };
  const stopped = (error, index, preflight) => {
    const cause = error instanceof EditorFailure ? error
      : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage, preflight ? 'not_dispatched' : 'unknown');
    const outcome = report.applied && cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome;
    return Object.assign(new EditorFailure(cause.code, cause.stage, outcome, cause.browser),
      { ...(cause.range && { range: cause.range }), ...(cause.reference && { reference: cause.reference }),
        batch: { ...report, stoppedAt: index + 1, stepOutcome: cause.outcome } });
  };
  const select = async step => {
    editor.url = step.spec.url;
    editor.navigationUrl = step.spec.navigationUrl;
    const wholeBook = step.command === 'rename-spreadsheet';
    const frame = await editor.openExactEditor(wholeBook);
    if (wholeBook && editor.navigationUrl) {
      // Reopen the same gid during title verification, including links
      // which need their resource key to reach this workbook.
      const navigation = new URL(editor.navigationUrl);
      navigation.hash = new URL(editor.url).hash;
      editor.navigationUrl = navigation.href;
    }
    if (trackTitle) batch.title = sheetBatchWorkbookTitle(frame, batch.title, editor.stage);
  };
  const names = new Map();
  const plannedNames = new Map();
  const plannedFreezes = new Map();
  const deletionPlans = [];
  const deletionSteps = new Map();
  const appendRowPlans = new Map();
  const appendColumnPlans = new Map();
  let baseline, tabs, plannedTabs, plannedMerges, deletionFingerprint;
  let canProjectDeletion = true;
  for (const [index, step] of plan.steps.entries()) {
    try {
      const creating = step.action === 'addSheet';
      const wholeBook = step.command === 'rename-spreadsheet';
      const deleting = step.action === 'deleteDimension';
      if (deleting && !canProjectDeletion) {
        // Deletions can be composed against the exported grid. Other
        // edits of that grid don't provide a complete virtual workbook.
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'sheet_batch_preflight');
      }
      if (!deleting && !wholeBook && !(step.command === 'write-sheet-batch-blocks' && !step.spec.blocks.length)) {
        canProjectDeletion = false;
      }
      if (!baseline || !creating && !wholeBook && !names.has(step.sheetId)) {
        await select(step);
        editor.stage = 'sheet_batch_preflight';
        if (!baseline) {
          baseline = await officeExport(editor, 'xlsx');
          tabs = exportedWorkbookTabOrder(baseline);
          plannedTabs = tabs.map(tab => ({ ...tab }));
          rememberSheetBatchState(baseline, { batch }, editor.stage);
        }
        if (!creating && !wholeBook) {
          const sheet = await activeExportedSheet(editor, tabs);
          const name = displayText(sheet.name);
          if (sheet.chartSheet || name !== sheet.name || tabs.filter(tab => displayText(tab.name) === name).length !== 1
            || [...names.values()].includes(name)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
          names.set(step.sheetId, name);
        }
      }
      if (wholeBook) continue;
      if (creating) {
        verifySheetAdditionPlan(plannedTabs, step.spec, 'sheet_batch_preflight');
        plannedTabs.push({ name: step.spec.newSheetName ?? '', state: 'visible' });
        continue;
      }
      const sheet = names.get(step.sheetId);
      const plannedName = plannedNames.get(step.sheetId) ?? sheet;
      if (step.command === 'append-sheet-dimension') {
        let rowCount = appendRowPlans.get(step.sheetId);
        if (rowCount === undefined) {
          if (editor.url !== step.spec.url) await select(step);
          const prepared = await prepareSheetAppendRows(editor, baseline, { ...step.spec, sheet });
          rowCount = prepared.rowCount;
        } else {
          rowCount += step.spec.rowCount;
          verifyAppendSheetRowCount(rowCount, editor.stage);
        }
        appendRowPlans.set(step.sheetId, rowCount);
      }
      if (step.command === 'append-sheet-columns') {
        let columnCount = appendColumnPlans.get(step.sheetId);
        if (columnCount === undefined) {
          if (editor.url !== step.spec.url) await select(step);
          const prepared = await prepareSheetAppendColumns(editor, baseline, { ...step.spec, sheet });
          columnCount = prepared.columnCount;
          await closeSheetColumnMenu(editor);
        } else {
          columnCount = verifySheetAppendColumnPlan(columnCount, step.spec.columnCount, editor.stage);
        }
        appendColumnPlans.set(step.sheetId, columnCount);
      }
      if (step.action === 'duplicateSheet') {
        const stage = 'sheet_batch_preflight';
        if (!nativeSheetMenu) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', stage);
        const { destinationIndex } = verifySheetDuplicationPlan(plannedTabs, plannedName, step.spec, stage);
        plannedTabs.splice(destinationIndex, 0, { name: step.spec.newSheetName ?? '', state: 'visible' });
        continue;
      }
      if (deleting) {
        const stage = 'sheet_batch_preflight';
        sheetInsertionLayout(baseline, sheet, stage);
        const deletionBefore = deletionFingerprint ?? sheetDeletionSnapshot(baseline, stage, []);
        deletionPlans.push({ ...step.spec, sheet });
        const deletionAfter = sheetDeletionSnapshot(baseline, stage, deletionPlans);
        // A sparse export can't distinguish an edit to empty trailing
        // dimensions from no edit. Stop before any click in the batch.
        if (deletionBefore === deletionAfter) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
        deletionSteps.set(index, { deletionBefore, deletionAfter });
        deletionFingerprint = deletionAfter;
      }
      if (step.command === 'sheet-visibility') {
        const { target } = validateSheetVisibility(plannedTabs, plannedName, step.spec.hidden, 'sheet_batch_preflight');
        if (step.spec.hidden) target.state = 'hidden';
        continue;
      }
      if (plannedTabs.some(tab => tab.name === plannedName && tab.state !== 'visible')) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'sheet_batch_preflight');
      }
      if (step.command === 'freeze-sheet') {
        plannedMerges ??= new Map([...exportedWorkbookMetadata(baseline, { deriveUsedRange: false })]
          .map(tab => [tab.name, tab.mergedRanges]));
        checkSheetFreezeBoundaries(plannedMerges.get(sheet), step.spec.freeze, 'sheet_batch_preflight');
        plannedFreezes.set(sheet, { ...plannedFreezes.get(sheet), ...step.spec.freeze });
        continue;
      }
      if (step.command === 'move-sheet-in-workbook') {
        const { from, to } = sheetMovePlan(plannedTabs, plannedName, step.spec.index, 'sheet_batch_preflight');
        if (from !== to) {
          if (!nativeSheetMenu) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'sheet_batch_preflight');
          plannedTabs.splice(to, 0, plannedTabs.splice(from, 1)[0]);
        }
        continue;
      }
      if (step.action === 'updateSheetProperties') {
        const from = plannedName;
        const to = step.spec.newSheetName;
        const target = verifySheetRenamePlan(plannedTabs, from, to, 'sheet_batch_preflight');
        target.name = to;
        plannedNames.set(step.sheetId, to);
      }
      if (step.action === 'insertDimension') {
        if (plannedMerges?.get(sheet)?.length || Object.values(plannedFreezes.get(sheet) ?? {}).some(Boolean)) {
          throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', 'sheet_batch_preflight');
        }
        sheetInsertionLayout(baseline, sheet, 'sheet_batch_preflight');
      }
      if (step.spec.bounds) {
        plannedMerges ??= new Map([...exportedWorkbookMetadata(baseline, { deriveUsedRange: false })]
          .map(tab => [tab.name, tab.mergedRanges]));
        if (step.command === 'merge-sheet-cells') {
          // Carry the projected rectangles into later requests in this
          // batch. For example, an unmerge can make a later paste valid.
          plannedMerges.set(sheet, sheetMergeGeometry(plannedMerges.get(sheet), step.spec, 'sheet_batch_preflight'));
        } else checkUnmergedSheetAreas(plannedMerges.get(sheet), step.spec, 'sheet_batch_preflight');
      }
    } catch (error) { throw stopped(error, index, true); }
  }
  for (const [index, step] of plan.steps.entries()) {
    try {
      await select(step);
      const spec = { ...step.spec, ...deletionSteps.get(index), sheet: names.get(step.sheetId), batch };
      const result = step.action === 'addSheet' ? await addSheetToBatch(editor, spec) : await handlers[step.command](editor, spec);
      const { outcome, range } = result;
      if (step.action === 'updateSheetProperties') {
        names.set(step.sheetId, result.sheet);
        report.steps.push({ request: step.action, sheetId: step.sheetId, ...result });
      } else if (step.command === 'rename-spreadsheet') {
        batch.title = result.title;
        report.steps.push({ request: step.action, ...result });
      } else {
        report.steps.push(['addSheet', 'duplicateSheet'].includes(step.action) ? { request: step.action, ...result }
          : { request: step.action, sheetId: step.sheetId, range, outcome,
            ...(step.action === 'appendDimension' && { gridProperties: result.gridProperties,
              ...(result.rowsAdded !== undefined ? { rowsAdded: result.rowsAdded } : { columnsAdded: result.columnsAdded }) }) });
      }
      report.verified++;
      if (outcome === 'verified') report.applied++;
    } catch (error) { throw stopped(error, index, false); }
  }
  return { outcome: 'verified', id: plan.id, batch: report, verification: 'xlsx_after_each_step' };
}

function resolveSheetRangeReference(editor, spec, archive, tabs) {
  let sheet = spec.quotedSheet;
  let range;
  if (spec.rangeName !== undefined) {
    const key = spec.rangeName.toUpperCase();
    const matches = [];
    for (const item of exportedWorkbookNamedRanges(archive)) {
      if (item.name.toUpperCase() === key) matches.push(item);
    }
    // An explicit tab can bind an XLSX sheet-scoped definition. A bare
    // reference sees workbook scope and takes precedence over a tab title.
    const definition = matches.find(item => item.scope.type === 'sheet' && item.scope.sheet === spec.sheetName)
      ?? matches.find(item => item.scope.type === 'workbook');
    if (definition) {
      if (!definition.target || (spec.sheetName !== null && definition.target.sheet !== spec.sheetName)) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
      ({ sheet, range } = definition.target);
    } else if (spec.sheetName === null && matches.length === 0) {
      // A known sheet-scoped name without its scope is ambiguous. Never
      // substitute all cells from a tab with the same spelling.
      sheet = spec.rangeName;
    }
  }
  const tab = tabs.find(item => item.name === sheet);
  if (!tab || tab.chartSheet) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return { tab, range, ...sheetRangeReadBounds(range, spec.offset) };
}

async function readXlsxRange(editor, spec, archive, resolved, openRange) {
  archive ??= await officeExport(editor, 'xlsx');
  // XLSX contains the whole verified book. Look up a requested title or the
  // first visible tab directly in that snapshot. To use a supplied gid we
  // need the browser's active tab, since Excel's sheetId is a different ID.
  let tab = resolved?.tab;
  if (!tab) {
    const tabs = exportedWorkbookTabOrder(archive);
    tab = spec.sheetName !== null ? tabs.find(tab => tab.name === spec.sheetName)
      : spec.firstSheet ? tabs.find(item => item.state === 'visible') : await activeExportedSheet(editor, tabs);
  }
  // An exported definition can identify the exact cells of a hidden tab.
  // Reading the whole sheet or using a plain coordinate keeps the prior
  // visible-tab contract, and CSV can only come from a visible native tab.
  if (!tab || (!resolved?.range && tab.state !== 'visible') || tab.chartSheet) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const { startRow, endRow, startColumn, endColumn } = spec.openRange ?? parseRange(spec.range);
  const values = openRange ? undefined
    : Array.from({ length: endRow - startRow + 1 }, () => Array(endColumn - startColumn + 1).fill(''));
  const range = openRange
    ? `${lettersForColumn(startColumn)}${startRow}:${lettersForColumn(endColumn)}${endRow}` : spec.range;
  const formulas = spec.renderOption === 'FORMULA';
  // With an open interval the upper bound filters existing XLSX entries,
  // while the projector bounds the result as its occupied extent grows.
  for (const cell of exportedSheetCells(archive, tab.name, range, openRange ? { maximumCells: Infinity } : undefined)) {
    const { startRow: row, startColumn: column } = parseRange(cell.cell);
    // Missing formula text or cached result is unknown. A stored empty
    // string and an unused cell keep their place as ordinary blank values.
    const value = formulas && Object.hasOwn(cell, 'formula') ? cell.formula : cell.value;
    if (Object.hasOwn(cell, 'formula') && value == null) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    if (openRange) openRange.add(row, column, value);
    else values[row - startRow][column - startColumn] = value ?? '';
  }
  return { sheet: spec.sheet ?? tab.name, values: openRange ? openRange.finish() : values,
    representation: formulas ? 'xlsx_formulas' : 'xlsx_values' };
}

async function readSheetRange(editor, spec, findRows) {
  const typed = spec.renderOption !== undefined;
  const requestedRange = spec.range;
  let archive, tabs, resolved;
  if (spec.rangeName !== undefined || spec.quotedSheet !== undefined) {
    editor.stage = 'sheet_range_target';
    editor.requireActiveSheet();
    archive = await officeExport(editor, 'xlsx');
    tabs = exportedWorkbookTabOrder(archive);
    resolved = resolveSheetRangeReference(editor, spec, archive, tabs);
    spec = { ...spec, sheetName: resolved.tab.name, range: resolved.range ?? requestedRange,
      openRange: resolved.openRange, page: resolved.page };
  }
  const projector = spec.openRange && projectOpenRange(spec.openRange, spec.page);
  if (spec.page && !projector) spec = { ...spec, range: sheetRangePageAddress(spec.page) };
  let sheet = spec.sheet;
  if (!typed && (spec.sheetName != null || spec.firstSheet)) {
    editor.stage = 'sheet_range_target';
    let label = spec.sheetName;
    let readTabs;
    if (resolved) {
      // The book proves the target title. CSV exports the selected visible
      // tab, so verify that its UI label identifies only that tab.
      label = displayText(label);
      if (resolved.tab.state !== 'visible') throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      const visibleTabs = tabs.filter(item => item.state === 'visible');
      if (visibleTabs.filter(item => displayText(item.name) === label).length !== 1) {
        throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
      }
      readTabs = () => visibleTabs;
    } else if (spec.firstSheet && label === null) {
      // Connector-style A1 starts at the first visible tab. File export
      // still has its own policy for the workbook's physical first tab.
      readTabs = async () => exportedWorkbookTabOrder(await officeExport(editor, 'xlsx')).filter(tab => tab.state === 'visible');
    }
    const target = await selectSheetForRead(editor, label, readTabs);
    sheet ??= resolved?.tab.name ?? target;
  }
  editor.requireActiveSheet();
  let values, representation = 'displayed_values';
  if (typed) {
    editor.stage = 'sheet_range_values';
    ({ sheet, values, representation } = await readXlsxRange(editor, spec, archive, resolved, projector));
  } else {
    const csv = await download(editor, 'csv', { inlineCsv: true });
    values = sliceCsv(csv.text, spec.range, { openRange: spec.openRange, projector });
  }
  let result = values;
  if (findRows) {
    const { startColumn, startRow } = parseRange(spec.range);
    result = values.flatMap((row, offset) =>
      row[spec.column - startColumn] === spec.value ? [{ row: startRow + offset, values: row }] : []);
  }
  if (spec.page) {
    // The byte budget can end a page before the cell budget. Advance only
    // over rows actually returned, so the next call resumes at the first unread row.
    if (spec.offset && !values.length) throw new EditorFailure('EDITORS_RANGE_INVALID', editor.stage);
    const { items } = pageExport(values);
    const lastRow = spec.page.firstRow + items.length - 1;
    const endRow = projector?.lastOccupiedRow ?? spec.page.endRow;
    // Open reads omit globally empty trailing columns, including on pages
    // whose own rows are blank. Their address must describe the actual matrix.
    const page = projector && items.length ? { ...spec.page,
      lastColumn: lettersForColumn(spec.openRange.startColumn + items[0].length - 1) } : spec.page;
    return { sheet, range: requestedRange, ...(resolved?.range && { resolvedRange: resolved.range }),
      representation, values: items, pageRange: items.length ? sheetRangePageAddress(page, lastRow) : null,
      nextOffset: lastRow < endRow ? spec.offset + items.length : null };
  }
  if (Buffer.byteLength(JSON.stringify(result)) > 14_000) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE');
  return { sheet, range: requestedRange, ...(resolved?.range && { resolvedRange: resolved.range }),
    representation, [findRows ? 'matches' : 'values']: result };
}

async function searchSheetRows(editor, spec) {
  let sheet = spec.sheet;
  if (sheet !== null || !new URL(spec.url).hash) {
    editor.stage = 'sheet_search_target';
    sheet = await selectSheetForRead(editor, sheet);
  }
  editor.requireActiveSheet();
  editor.stage = 'sheet_search_values';
  const csv = await download(editor, 'csv', { inlineCsv: true });
  const values = sliceCsv(csv.text, spec.range, sheetSearchBounds);
  const query = spec.query.toLowerCase();
  const { startRow } = spec.bounds;
  // Scan every column even when the caller only wants a projection. Keep
  // physical positions so sparse matches do not turn into page offsets.
  const matches = [];
  for (const [offset, cells] of values.entries()) {
    const row = startRow + offset;
    if (row !== spec.headerRow && cells.some(value => value.toLowerCase().includes(query))) matches.push(row);
  }
  const project = row => ({ row, values: spec.projection.map(index => values[row - startRow][index]) });
  const includedHeaderRow = spec.includeHeader && spec.headerRow !== null && values[spec.headerRow - startRow]
    ? spec.headerRow : null;
  const rows = includedHeaderRow === null ? [] : [project(includedHeaderRow)];
  const result = { url: editor.url, sheet, range: spec.range, representation: 'displayed_values', columns: spec.columns,
    includedHeaderRow, matchingRows: matches.length, rows };
  // Keep the original column bounds and resolved header, including null.
  // Recomputing the default header on the next page would skip its first hit.
  // A gid-only URL already pins the tab and needs no extra workbook export.
  const sheetName = sheet === null ? null : `'${sheet.replaceAll("'", "''")}'`;
  // A row can match only in an omitted column. The row cursor cannot
  // recover that value, so report both limits independently, including
  // on the final page. The header never counts as a returned match.
  const pageInfo = returned => {
    const remaining = matches.length - returned;
    return {
      ...(remaining || spec.omittedColumns ? { truncated: true } : {}),
      ...(spec.omittedColumns && { truncated_columns: true, truncated_column_count: spec.omittedColumns }),
      ...(remaining && { truncated_rows: true, truncated_row_count: remaining }),
      next_page: remaining ? { sheet_name: sheetName, header_row: spec.headerRow,
        range: sheetBatchRange({ ...spec.bounds, startRow: matches[returned] }) } : null,
    };
  };
  const size = value => Buffer.byteLength(JSON.stringify(value));
  let info = pageInfo(0);
  // Merging two nonempty JSON objects replaces "}{" with a comma.
  // Count row bytes once and price the exact cursor and flags for each
  // candidate page before accepting its last whole row.
  let bytes = size(result) - 1;
  if (!matches.length && bytes + size(info) > exportPageBytes) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
  for (let i = 0; i < matches.length && i < spec.maxMatches; i++) {
    const item = project(matches[i]);
    const next = pageInfo(i + 1);
    bytes += size(item) + (rows.length ? 1 : 0);
    if (bytes + size(next) > exportPageBytes) {
      if (!i) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
      break;
    }
    rows.push(item);
    info = next;
  }
  return { ...result, ...info };
}

async function exportFile(editor, { pdfFormDownload, temporaryPdfFormDownload }) {
  editor.stage = 'export_target';
  const opened = await editor.reopen();
  const { format, print_layout: layout } = editor.spec;
  if (editor.spec.openByDriveId) {
    // The verified Drive redirect already opened this editor. Rebind the
    // same browser session and active tab without a second navigation.
    const link = editorLink(opened.documentReference);
    assertExportKind(link.kind, format, layout, editor.spec.documentTabScope);
    const resolved = new Editor(editor.perform, { ...editor.spec, ...link, openByDriveId: false }, editor.platform);
    resolved.temporaryDownloads = editor.temporaryDownloads;
    resolved.controlMatchEnabled = editor.controlMatchEnabled;
    editor = resolved;
    editor.stage = 'export_target';
    editor.pinSession(opened);
    editor.verifyTarget(opened);
  }
  editor.verifyTitle(opened);
  const inline = editor.spec.inlineBase64 === true;
  if (editor.spec.kind === 'spreadsheets' && format === 'pdf') {
    if (!pdfFormDownload || inline && !temporaryPdfFormDownload) {
      throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
    }
    const receipt = await exportSheetPdf(editor, layout, { consumeInternally: inline });
    return inline ? inlineDriveFile(editor, receipt) : receipt;
  }
  if (editor.spec.firstSheet) {
    editor.stage = `${format}_first_sheet`;
    await selectSheetForRead(editor, null);
  }
  editor.stage = 'export_menu';
  const documentTabScope = editor.spec.requireWholeDocument && editor.spec.kind === 'document'
    ? 'all' : editor.spec.documentTabScope;
  const receipt = await download(editor, format, { documentTabScope, consumeInternally: inline });
  const opaqueText = receipt.mimeType === 'application/octet-stream';
  if (inline) return inlineDriveFile(editor, receipt, { opaqueText });
  if (!opaqueText) return receipt;
  try {
    // The exact menu choice proved the requested format. Check the original
    // bytes before assigning text/plain to Google's generic download MIME.
    const bytes = await readExportBytes(receipt, receipt.mimeType, editor.sessionId, 20 * 1024 * 1024,
      { allowEmpty: true, retainFile: true });
    verifyExportedPlainText(bytes);
    return { ...receipt, mimeType: 'text/plain' };
  } catch {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
}

function verifyExportedPlainText(bytes) {
  if (new TextDecoder('utf-8', { fatal: true }).decode(bytes).includes('\0')) {
    throw new Error('EDITORS_EXPORT_UNVERIFIED');
  }
}

async function exportDocumentText(editor, documentTabScope = 'current', openedFileMenuLabel) {
  // Internal verification consumes the TXT immediately. On hosts that
  // support launch-local receipts it can proceed with the ordinary cache full.
  const receipt = await download(editor, 'txt', { consumeInternally: true, documentTabScope, openedFileMenuLabel });
  return readTextExport(receipt, 'text/plain', editor.sessionId);
}

async function officeExport(editor, format, documentTabScope, openedFileMenuLabel) {
  const receipt = await download(editor, format, { consumeInternally: true, documentTabScope, openedFileMenuLabel });
  return readExportBytes(receipt, downloadFormats[format].mime, editor.sessionId, 20 * 1024 * 1024);
}

function documentSection(text, offset, limit, representation = 'plain_text_export', nativeIndices = false) {
  const document = Array.from(text);
  const end = Math.min(offset + limit, document.length);
  let next = offset, bytes = 2;
  for (; next < end; next++) {
    // Count JSON bytes, including escapes, so the caller can continue in
    // character offsets without exceeding the signed result transport.
    bytes += Buffer.byteLength(JSON.stringify(document[next])) - 2;
    if (bytes > 14_000) break;
  }
  const section = { text: document.slice(offset, next).join(''), offset, nextOffset: next < document.length ? next : null,
    representation };
  if (!nativeIndices) return section;
  // Pagination counts whole Unicode characters. Google Docs starts its
  // text at index 1 and counts UTF-16, so one emoji advances two units.
  const startIndex = document.slice(0, offset).reduce((index, char) => index + char.length, 1);
  return { ...section, indexUnit: 'utf16_google_docs_body', startIndex, endIndex: startIndex + section.text.length };
}

async function visibleDocumentPage(editor, view) {
  editor.stage = 'document_view';
  const frame = await editor.observe();
  if (view === 'next' || view === 'previous') {
    // Scroll inside the rendered page, with overlap. A text offset cannot
    // locate a point in a viewer, and the original frame must still be live.
    const result = await editor.perform('scroll', { frameId: frame.frameId,
      x: Math.floor(frame.width / 2), y: Math.floor(frame.height * .65),
      deltaY: Math.floor(frame.height * .65) * (view === 'next' ? 1 : -1) });
    if (result?.state === 'error' && result.reason === 'stale_frame') editor.pinSession(result);
    else editor.acceptReady('scroll', result);
    // A stale gesture may already have moved the viewport. Capture its
    // current position and verify the target below without scrolling twice.
  }
  let shot = await editor.perform('screenshot', {});
  if (shot?.state === 'error' && shot.reason === 'stale_frame') {
    // The viewer may replace the frame while it finishes rendering.
    // Renew the observation of the exact tab before retrying only capture.
    // A scroll gesture may already have moved the viewport.
    editor.pinSession(shot);
    await editor.observe();
    shot = await editor.perform('screenshot', {});
  }
  const capture = editor.acceptReady('screenshot', shot);
  if (capture.kind !== 'trelio.visual-browser/v1' || !capture.image) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  // The image protocol has no document URL. Check the same viewer and
  // session after capture before returning the host's unchanged raster.
  await editor.observe();
  return capture;
}

async function dismissDriveWelcome(editor, opened) {
  // Public folders can show a welcome banner that hides the file rows from
  // the accessibility tree. Dismiss just that banner in the verified folder.
  const welcome = /^(?:About Google Drive|О Google Диске)\s*$/imu.test(opened.text)
    && /^(?:Try Drive for free|Попробуйте Диск бесплатно)\s*$/imu.test(opened.text);
  if (!welcome) return opened;
  await editor.click(await editor.localized(['Close', 'Закрыть'], 'button'));
  return editor.observe();
}

async function readDriveFolder(editor, opened, offset = 0) {
  opened = await dismissDriveWelcome(editor, opened);
  const page = offset === 0 ? opened : await editor.observe({ offset });
  return { kind: 'drive-folder', title: visibleEditorTitle(page.title, 'drive-folder'), url: editor.url,
    text: page.text, offset, nextOffset: page.nextOffset, scanLimited: page.scanLimited,
    representation: 'visible_folder_page' };
}

const discussionToolbar = /^(?:Show all comments(?:\s.*)?|Показать все комментарии(?: Новых комментариев: \d+)?)$/u;
const discussionLabels = ['Статус комментария:', 'Comment status:'];
const showDriveComments = ['Показать комментарии', 'Show comments column'];
const hideDriveComments = ['Скрыть комментарии', 'Hide comments column'];
const driveDiscussionCardLabel = /^(?:(?:Comments|Комментарии)\. )?(?:Comment status|Статус комментария): /u;
const discussionScopes = {
  document: ['Все вкладки', 'All tabs'],
  spreadsheets: ['Все листы', 'All sheets'],
  presentation: ['Все слайды', 'All slides'],
};

function discussionPanel(frame, kind) {
  const lines = frame.text.split('\n');
  // The pane shares common headers across editors. A whole-file query also
  // needs its exact scope, independently of the visible tab/cell/slide.
  return ['Все комментарии', 'All comments'].some(label => lines.includes(label))
    && ['Комментарии для вас', 'For you', 'Comments for you'].some(label => lines.includes(label))
    && ['Все типы', 'All types'].some(label => lines.includes(label))
    && discussionScopes[kind].some(label => lines.includes(label));
}

// "All sheets" shows threads from other tabs, even when the editor URL
// contains a gid. Only the card can identify the sheet by name. Keep the
// displayed anchor for review when it isn't a complete cell reference.
function discussionSheetRange(anchorText) {
  const [sheet, separator, range, extra] = anchorText.split('\n');
  if (!sheet || separator !== '·' || !range || extra !== undefined) return null;
  try {
    // Nothing is being downloaded from this range. A large rectangle
    // needs valid endpoints, but no cell-count limit for a value read.
    parseRange(range, { maximumCells: Infinity });
  } catch {
    return null;
  }
  return `'${sheet.replaceAll("'", "''")}'!${range}`;
}

function discussionCard({ label, itemText, itemTextLimited }, kind) {
  const native = /(?:Статус комментария|Comment status): ([^.]+)\.\s*(?:Автор|Author): (.*?)\.\s*(?:(?:Ответов|Replies): (\d+)|(\d+) (?:ответ(?:а|ов)?|repl(?:y|ies)))\./iu.exec(label);
  const state = native?.[1], author = native?.[2], replyCount = native ? Number(native[3] ?? native[4]) : undefined;
  const result = { accessibleLabel: label, displayText: itemText,
    ...(native && Number.isSafeInteger(replyCount) ? { state, author, replyCount } : {}),
    ...(itemTextLimited ? { textLimited: true } : {}) };
  if (!native || itemTextLimited || !Number.isSafeInteger(replyCount)) return result;
  const lines = itemText.split('\n');
  // The visible timestamp is locale-sensitive. Keep the native spelling
  // and never invent a UTC date from labels such as "Today".
  const stamp = /^\d{1,2}:\d{2}(?:\s+(?:AM|PM))?(?:\s+\S.*)?$/iu;
  const root = lines.findIndex((value, index) => value === author && stamp.test(lines[index + 1] ?? ''));
  if (root < 0) return result;
  const entries = [root];
  for (let i = root + 3; i + 2 < lines.length; i++) {
    if (stamp.test(lines[i + 1])) entries.push(i);
  }
  // A dated line can also belong to a comment body. Keep the original card
  // intact when the rendered sequence and the site's reply count disagree.
  if (entries.length !== replyCount + 1) return result;
  const messages = entries.map((start, index) => ({
    author: lines[start], displayedTime: lines[start + 1],
    text: lines.slice(start + 2, entries[index + 1]).join('\n'),
  }));
  if (messages.some(message => !message.text)) return result;
  const anchorText = lines.slice(0, root).join('\n');
  const sheetCellRange = kind === 'spreadsheets' && discussionSheetRange(anchorText);
  return { ...result, anchorText, ...(sheetCellRange && { sheetCellRange }), comment: messages[0], replies: messages.slice(1) };
}

async function fileDiscussionToolbar(editor) {
  for (const prefix of ['Show all comments', 'Показать все комментарии']) {
    const toolbar = await editor.control(discussionToolbar, 'button', prefix, undefined, true);
    if (toolbar.item) return toolbar;
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function toggleFileDiscussion(editor) {
  const { frame, item } = await fileDiscussionToolbar(editor);
  await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y, expectedButtonLabel: item.label });
}

async function openDriveDiscussion(editor) {
  if (!editor.controlMatchEnabled) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
  const control = async (role, labels) => {
    // Keep the host's exact control identity on the input frame. A menu
    // redraw between observation and the click must not send another action.
    const frame = await editor.observe({ controlMatch: { role, labels } });
    const item = frame.controls[0];
    if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1
      || item.role !== role || !labels.includes(item.label)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    return { frame, item };
  };
  const more = await control('button', ['More actions', 'More options', 'More', 'Другие действия', 'Ещё']);
  await editor.click(more);
  const action = await control('menuitem', [...showDriveComments, ...hideDriveComments]);
  // The opposite native action proves that the column is already shown.
  // Dismiss only the menu in that case, leaving the comments themselves alone.
  if (hideDriveComments.includes(action.item.label)) {
    // A marked frame admits only its marked click. Use a fresh ordinary
    // frame of this same open menu for the non-mutating dismissal.
    const menu = await editor.control(hideDriveComments, 'menuitem', action.item.label);
    await editor.call('key', { frameId: menu.frame.frameId, key: 'Escape' });
  } else {
    await editor.click(action);
  }
}

async function readFileCommentsFromTarget(editor, spec) {
  const opened = await editor.reopen();
  if (spec.openByDriveId) {
    // The first observation verified the ID and any requested editor kind.
    // Pin its actual route for the rest of the session. An ordinary file
    // stays in the viewer, with no second resolution or resource key in
    // the result or cursor. A folder has no file discussion to inspect.
    const link = editorLink(opened.documentReference);
    if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID');
    spec = { ...spec, ...link, openByDriveId: false };
    const resolved = new Editor(editor.perform, spec, editor.platform);
    resolved.controlMatchEnabled = editor.controlMatchEnabled;
    resolved.pinSession(opened);
    resolved.verifyTarget(opened);
    editor = resolved;
  }
  return readFileComments(editor, editor.verifyTitle(opened), spec);
}

async function readFileComments(editor, opened, spec) {
  editor.stage = 'file_comments';
  const page = (items, nextCursor) => ({ kind: spec.kind, url: editor.url, items, nextCursor,
    ...(spec.connectorComments ? { nextPageToken: nextCursor } : {}) });
  let pane = opened;
  const drivePreview = spec.kind === 'drive-file';
  let controlQuery;
  if (drivePreview) {
    await openDriveDiscussion(editor);
    // Both known card label formats have a colon. Read one native list
    // instead of choosing a language from the independent toolbar.
    controlQuery = ':';
  } else {
    if (!discussionPanel(pane, spec.kind)) {
      await toggleFileDiscussion(editor);
      pane = await editor.observe();
    }
    if (pane.scanLimited || !discussionPanel(pane, spec.kind)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    controlQuery = pane.text.split('\n').includes('Все комментарии') ? discussionLabels[0] : discussionLabels[1];
  }
  const cursor = spec.cursor ? pageCursorPattern.exec(spec.cursor) : null;
  const after = cursor ? Number(cursor[1]) : 0;
  const target = after + (spec.limit ?? 10);
  const observeCards = async controlOffset => {
    const frame = await editor.observe({ controlView: 'list-items', controlQuery,
      ...(controlOffset === undefined ? {} : { controlOffset }) });
    // Only list items with native status labels can supply preview evidence.
    // A broad match from an unrelated list or no match does not describe the
    // comments column. The common pager still verifies the viewport.
    if (drivePreview && (!frame.controls.length || frame.controls.some(item => item.role !== 'listitem'
      || !driveDiscussionCardLabel.test(item.label)))) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    return frame;
  };
  const frame = await observeCards();
  if (!drivePreview && !frame.controls.length && !frame.scanLimited && !cursor
    && /^(?:Start a discussion|Начните обсуждение)$/mu.test(pane.text)) {
    return page([], null);
  }
  const { ordered, moreInPanel } = await readSidePanelCards(editor, observeCards, frame, target);
  const prefixHash = count => createHash('sha256').update(JSON.stringify([editor.sessionId, editor.url,
    ordered.slice(0, count).map(({ label, itemText, itemTextLimited }) => drivePreview
      ? [label, itemText, itemTextLimited === true] : [label, itemText])])).digest('base64url');
  if (cursor && (after >= ordered.length || prefixHash(after) !== cursor[2])) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const end = Math.min(target, ordered.length);
  return page(ordered.slice(after, end).map(item => discussionCard(item, spec.kind)),
    moreInPanel || end < ordered.length ? `${end}.${prefixHash(end)}` : null);
}

// Whole-book snapshots let read-back distinguish a single new thread even
// when an old comment has the same author, text and cell. The cap bounds any
// preflight scroll before a mutation and requires the last visible page.
async function sheetDiscussionSnapshot(editor, limit, opened) {
  const page = await readFileComments(editor, opened ?? await editor.observe(), { kind: 'spreadsheets', limit });
  if (page.nextCursor || page.items.some(item => item.textLimited)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return page.items;
}

function sheetDiscussionDelta(before, after, { sheet, address, content }) {
  const key = item => JSON.stringify([item.state, item.author, item.replyCount, item.displayText]);
  const remaining = new Map();
  for (const item of before) {
    const id = key(item);
    remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }
  const added = [];
  for (const item of after) {
    const id = key(item);
    if (!remaining.has(id)) added.push(item);
    else if (remaining.get(id) === 1) remaining.delete(id);
    else remaining.set(id, remaining.get(id) - 1);
  }
  if (!added.length && !remaining.size) return 'unchanged';
  if (added.length !== 1 || remaining.size) return 'conflict';
  const [item] = added;
  // Sheets renders the sheet name and A1 address as separate lines with
  // this punctuation separator. Match the entire native anchor verbatim.
  const exactAnchor = item.anchorText === `${sheet}\n·\n${address}`;
  const exactMessage = item.comment?.text === content && item.replyCount === 0 && ['Open', 'Открытое'].includes(item.state);
  return exactAnchor && exactMessage ? 'verified' : 'conflict';
}

const sheetCommentMenuItem = /^(?:Comment|Комментарий)(?:\s*\(?(?:Ctrl|Control|Alt|Option|⌘|⌥)[^\r\n]+)?$/u;
const sheetDiscussionLimit = 120;

async function prepareSheetDiscussion(editor, step) {
  editor.stage = 'sheet_comment_panel';
  await toggleFileDiscussion(editor);
  const previous = await editor.localized(UI.comment, 'textbox', true);
  if (previous.item || discussionPanel(previous.frame, 'spreadsheets')) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  const { check: destination } = await selectSheetWriteAddress(editor, step.address, 'sheet_comment');

  editor.stage = 'sheet_comment_form';
  // Use the standard Insert menu. The top-level Comment action is a menu
  // item; the similarly named buttons in the sidebar can publish or reply.
  await editor.click(await editor.menuControl('insert', () => editor.localized(UI.insert, 'menuitem')));
  let opener;
  for (const prefix of UI.comment) {
    const frame = await editor.observe({ controlQuery: prefix, checks: [destination] });
    const items = frame.controls.filter(item => item.role === 'menuitem' && sheetCommentMenuItem.test(item.label));
    if (frame.scanLimited || frame.nextControlsOffset !== null || !matchedField(frame, destination) || items.length > 1) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    if (items.length) { opener = { frame, item: items[0] }; break; }
  }
  if (!opener) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  await editor.click(opener);
  const composer = await editor.localized(UI.comment, 'textbox');
  const body = { id: 'sheet_comment_body', label: composer.item.label, match: 'equals', values: [''] };
  const empty = await editor.observe({ controlQuery: body.label, checks: [destination, body] });
  const fields = empty.controls.filter(item => item.role === 'textbox' && item.label === body.label);
  if (empty.scanLimited || empty.nextControlsOffset !== null || fields.length !== 1
    || ![destination, body].every(check => matchedField(empty, check))) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  await editor.click({ frame: empty, item: fields[0] });
  const focused = await editor.observe({ checks: [destination, body] });
  if (![destination, body].every(check => matchedField(focused, check))) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  await editor.call('type-text', { frameId: focused.frameId, text: step.content });

  const filled = { ...body, values: [step.content] };
  // The same protected frame has to attest both the selected address and
  // the exact private input. The publisher sits beside the composer;
  // a similarly named toolbar command does not belong to that form.
  const frame = await editor.observe({ controlQuery: body.label, checks: [destination, filled] });
  const textboxes = frame.controls.filter(item => item.role === 'textbox' && item.label === body.label);
  const [textbox] = textboxes;
  const buttons = textbox ? frame.controls.filter(item => item.role === 'button' && UI.addComment.includes(item.label)
    && Math.abs(item.x - textbox.x) < 240 && item.y >= textbox.y) : [];
  if (frame.scanLimited || frame.nextControlsOffset !== null || textboxes.length !== 1 || buttons.length !== 1
    || ![destination, filled].every(check => matchedField(frame, check))) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return { frame, item: buttons[0] };
}

async function createSheetDiscussion(editor, step, before) {
  const { frame, item } = await prepareSheetDiscussion(editor, step);
  const reference = { url: editor.url, sheet: step.sheet, address: step.address };
  editor.stage = 'sheet_comment_submit';
  let diagnostic;
  try {
    await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y, expectedButtonLabel: item.label });
  } catch (error) { diagnostic = error?.browser; }

  // A dropped input reply can follow an actual commit. Reconcile only by
  // reading this workbook and stop the batch unless exactly one card landed.
  let recover = false;
  try {
    const until = performance.now() + 2_000;
    do {
      const after = await sheetDiscussionSnapshot(editor, sheetDiscussionLimit);
      const outcome = sheetDiscussionDelta(before, after, step);
      if (outcome === 'verified') return after;
      recover = outcome === 'unchanged';
      if (!recover) break;
      await delay(250);
    } while (performance.now() < until);
  } catch (error) {
    diagnostic ??= error?.browser;
    recover = error instanceof EditorFailure && ['EDITORS_UI_UNSUPPORTED', 'EDITORS_TARGET_UNVERIFIED'].includes(error.code);
  }
  if (recover) {
    try {
      // The inline panel can remain unavailable after the comment has been
      // saved. Reopen the same gid once, as the ordinary comment reader does.
      // Validate the live session and exact workbook before navigating. A
      // complete but conflicting diff never takes this recovery path.
      await editor.observe({ includeControls: false });
      const location = new URL(editor.spec.navigationUrl ?? reference.url);
      location.hash = new URL(reference.url).hash;
      const opened = await editor.navigate(location.href, { knownEditor: true });
      const after = await sheetDiscussionSnapshot(editor, sheetDiscussionLimit, opened);
      if (sheetDiscussionDelta(before, after, step) === 'verified') return after;
    } catch (error) { diagnostic ??= error?.browser; }
  }
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'sheet_comment_readback', 'unknown', diagnostic), { reference });
}

async function bulkUpdateFileComments(editor, spec) {
  const planned = new Map();
  const pinned = new URL(spec.url).hash;
  const report = { requested: spec.comments.length, verified: 0, created: [] };
  let exportedTabs;
  const select = async sheet => {
    editor.stage = 'sheet_comment_target';
    await selectSheetForRead(editor, sheet, async () => {
      // Some layouts omit the active sheet from the All sheets menu. Reuse
      // the complete omitted-tab proof against one verified workbook export.
      // The exact name must also refer to a grid in the original workbook.
      exportedTabs ??= exportedWorkbookTabOrder(await officeExport(editor, 'xlsx'));
      const worksheet = exportedTabs.find(tab => tab.name === sheet && tab.state === 'visible');
      if (!worksheet || worksheet.chartSheet) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      return exportedTabs;
    });
    const url = editor.url;
    if ((pinned && pinned !== new URL(url).hash) || (planned.has(sheet) && planned.get(sheet) !== url)) {
      throw new EditorFailure('EDITORS_TARGET_INVALID', editor.stage);
    }
    return url;
  };
  for (const { sheet } of spec.comments) {
    if (!planned.has(sheet)) planned.set(sheet, await select(sheet));
  }

  let before = await sheetDiscussionSnapshot(editor, sheetDiscussionLimit);
  if (before.length + spec.comments.length > sheetDiscussionLimit) {
    throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
  }
  for (const [index, step] of spec.comments.entries()) {
    try {
      const priorTab = editor.url;
      await select(step.sheet);
      if (editor.url !== priorTab) {
        // Switching tabs can close the side panel, so restore the full scope
        // before tracking the next change against the confirmed snapshot.
        const current = await editor.observe();
        if (!discussionPanel(current, 'spreadsheets')) await toggleFileDiscussion(editor);
      }
      before = await createSheetDiscussion(editor, step, before);
      report.created.push({ sheet: step.sheet, address: step.address, url: editor.url });
      report.verified++;
    } catch (error) {
      const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
      throw Object.assign(new EditorFailure(cause.code, cause.stage,
        report.verified && cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome, cause.browser),
      { reference: cause.reference, batch: { ...report, stoppedAt: index + 1, stepOutcome: cause.outcome } });
    }
  }
  return { outcome: 'verified', verification: 'visible_sheet_discussions', batch: report };
}

async function readSidePanelCards(editor, observeCards, initialFrame, target, { includeNext = true } = {}) {
  let frame = initialFrame;
  const scrollCards = async (scrollFrame, deltaY) => {
    const item = scrollFrame.controls[Math.floor(scrollFrame.controls.length / 2)];
    if (!item) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    await editor.call('scroll', { frameId: scrollFrame.frameId, x: item.x, y: item.y, deltaY });
    const until = performance.now() + 2_000;
    do {
      const observed = await observeCards();
      if (observed.listViewport && observed.listViewport.top !== scrollFrame.listViewport.top) return observed;
      await delay(80);
    } while (performance.now() < until);
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  };
  while (frame.listViewport?.top > 0) frame = await scrollCards(frame, -Math.min(1600, frame.listViewport.top));
  const cards = new Map();
  let moreInPanel = false;
  while (true) {
    const viewport = frame.listViewport;
    const visible = new Map();
    do {
      if (!viewport || frame.scanLimited || frame.listViewport?.top !== viewport.top || frame.listViewport?.remaining !== viewport.remaining
        || !frame.controls.length) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      for (const item of frame.controls) {
        const { itemTop } = item;
        if (!Number.isInteger(itemTop) || visible.has(itemTop)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
        visible.set(itemTop, item);
      }
      if (frame.nextControlsOffset === null) break;
      frame = await observeCards(frame.nextControlsOffset);
    } while (true);
    // Positions refer to the underlying scrollport, even when the cards have
    // the same author and text. Overlap ties each observation to the one before.
    if (cards.size && ![...visible.keys()].some(top => cards.has(top))) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    for (const [top, item] of visible) {
      const prior = cards.get(top);
      if (prior && (prior.label !== item.label || prior.itemText !== item.itemText || prior.current !== item.current
        || (prior.itemTextLimited === true) !== (item.itemTextLimited === true))) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
      cards.set(top, item);
    }
    moreInPanel = viewport.remaining > 0;
    if (!moreInPanel || cards.size >= target + Number(includeNext)) break;
    frame = await scrollCards(frame, Math.min(1600, viewport.remaining, Math.max(1, Math.floor(viewport.height / 2))));
  }
  return { ordered: [...cards.values()].sort((a, b) => a.itemTop - b.itemTop), moreInPanel };
}

const versionHistoryLabels = ['Version history', 'История версий'];
const seeVersionHistoryLabels = ['See version history', 'Посмотреть историю версий', 'Просмотреть историю версий', 'Смотреть историю версий'];
const unmodifiedRowsLabels = ['Show unmodified rows', 'Показать неизмененные строки', 'Показать неизменённые строки'];

async function openNativeVersionHistory(editor) {
  const pane = () => findLocalizedControl(editor, versionHistoryLabels, 'combobox');
  const historyMenu = () => findLocalizedControl(editor, versionHistoryLabels, 'menuitem', label =>
    /^(?:Version history|История версий)(?:\s*[►▸])?$/u.test(label));
  const seeHistory = () => findLocalizedControl(editor, seeVersionHistoryLabels, 'menuitem', label =>
    seeVersionHistoryLabels.some(prefix => label === prefix || label.startsWith(prefix + ' ')));
  if (await pane()) return;

  if (!await seeHistory()) {
    if (!await historyMenu()) await openReadOnlyMenuStage(editor, () => editor.localized(UI.file, 'menuitem'), historyMenu);
    await openReadOnlyMenuStage(editor, historyMenu, seeHistory);
  }
  await openReadOnlyMenuStage(editor, seeHistory, pane);
}

const revisionCurrentLabels = ['Current version', 'Текущая версия'];
const revisionMenuLabels = ['More actions', 'More options', 'Дополнительные действия', 'Другие действия'];

async function openFileRevisions(editor) {
  await editor.openExactEditor(true);
  editor.stage = 'file_revisions';
  await openNativeVersionHistory(editor);
  const observeCards = async controlOffset => {
    const frame = await editor.observe({ controlView: 'list-items',
      ...(controlOffset === undefined ? {} : { controlOffset }) });
    if (frame.listFields !== true) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    // The host reads visible fields. The editor decides which line marks a
    // current version and keeps that line separate from the author names.
    return { ...frame, controls: frame.controls.map(item => {
      const lines = item.itemText.split('\n');
      return { ...item, current: lines.some(line => revisionCurrentLabels.includes(line)),
        itemText: lines.filter(line => !revisionCurrentLabels.includes(line)).join('\n') };
    }) };
  };
  // Sheets and Docs can paint the history toolbar before loading any cards.
  // The exact panel has a current entry, so wait for its first rendered page.
  let first = await observeCards();
  const until = performance.now() + 5_000;
  while (!first.controls.length && !first.scanLimited && performance.now() < until) {
    await delay(80);
    first = await observeCards();
  }
  return { observeCards, first };
}

function fileRevisionPrefixHash(editor, ordered, count) {
  // The native panel shows labels and author names. These references bind
  // positions to one file and browser session without inventing Google IDs.
  return createHash('sha256').update(JSON.stringify(['google-revisions', editor.sessionId, editor.spec.url,
    ordered.slice(0, count).map(({ label, itemText, current }) => [label, itemText, current])])).digest('base64url');
}

function describeFileRevision({ label, itemText, itemTextLimited, current, selected }, revisionRef) {
  return { label, authors: itemText.split('\n').filter(Boolean), current, selected, revisionRef,
    ...(itemTextLimited ? { authorsLimited: true } : {}) };
}

async function listFileRevisions(editor, spec) {
  const { observeCards, first } = await openFileRevisions(editor);
  const cursor = spec.cursor ? pageCursorPattern.exec(spec.cursor) : null;
  const after = cursor ? Number(cursor[1]) : 0;
  const target = after + (spec.limit ?? 10);
  const { ordered, moreInPanel } = await readSidePanelCards(editor, observeCards, first, Math.max(2, target));
  const prefixHash = count => fileRevisionPrefixHash(editor, ordered, count);
  const referenceAt = index => `${index + 1}.${prefixHash(index + 1)}`;
  if (!ordered[0]?.current || ordered.slice(1).some(item => item.current)
    || cursor && (after >= ordered.length || prefixHash(after) !== cursor[2])) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const end = Math.min(target, ordered.length);
  const items = ordered.slice(after, end).map((item, index) => describeFileRevision(item, referenceAt(after + index)));
  return { kind: spec.kind, url: spec.url, items, previousRevisionRef: ordered.length > 1 ? referenceAt(1) : null,
    nextCursor: moreInPanel || end < ordered.length ? referenceAt(end - 1) : null };
}

async function listRevisionsForDriveTarget(editor, spec, revisionHistory, driveCollectionControls) {
  let opened;
  if (spec.openByDriveId) {
    editor.stage = 'file_revisions_target';
    opened = await editor.reopen();
    // The verified redirect proves the same ID. Reuse the URL parser so an
    // active tab cannot change the whole-file cursor or its legacy URL form.
    spec = parseWorkflow('list-file-revisions', JSON.stringify({
      url: opened.documentReference, title: spec.title, limit: spec.limit, cursor: spec.cursor,
    }));
    editor = new Editor(editor.perform, spec, editor.platform);
    editor.pinSession(opened);
  }
  if (spec.kind === 'drive-file') {
    if (!driveCollectionControls) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'file_revisions_target');
    return listDriveFileVersions(editor, spec, opened);
  }
  if (!revisionHistory) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'file_revisions_target');
  return listFileRevisions(editor, spec);
}

async function chooseFileRevision(editor, spec) {
  const [, ordinal, hash] = pageCursorPattern.exec(spec.revisionRef);
  const number = Number(ordinal);
  const { observeCards, first } = await openFileRevisions(editor);
  const { ordered } = await readSidePanelCards(editor, observeCards, first, number, { includeNext: false });
  const target = ordered[number - 1];
  if (!target || !ordered[0]?.current || ordered.slice(1).some(item => item.current)
    || fileRevisionPrefixHash(editor, ordered, number) !== hash) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }

  // The target is now in the observed viewport. Mint a fresh frame from
  // the exact control page before giving its card coordinate to Chromium.
  const freshCard = async () => {
    let offset;
    do {
      const frame = await observeCards(offset);
      if (frame.scanLimited) break;
      const item = frame.controls.find(card => card.itemTop === target.itemTop);
      if (item) {
        if (item.label === target.label && item.itemText === target.itemText && item.current === target.current) {
          return { frame, item };
        }
        break;
      }
      offset = frame.nextControlsOffset;
    } while (offset !== null);
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  };
  editor.stage = 'file_revision_selection';
  let live = await freshCard();
  for (let attempt = 0; !live.item.selected && attempt < 2; attempt++) {
    const { frame, item } = live;
    const clicked = await editor.perform('click', { frameId: frame.frameId, x: item.x, y: item.y });
    const stale = clicked?.state === 'error' && clicked.reason === 'stale_frame';
    if (stale) editor.pinSession(clicked);
    else editor.acceptReady('click', clicked);
    // The click may reach the renderer before its frame changes. Observe
    // the same card. A cold history can also replace the frame before input.
    // One fresh attempt may select that same card while it is still unselected.
    const until = performance.now() + (stale ? 650 : 5_000);
    do {
      live = await freshCard();
      if (live.item.selected) break;
      await delay(80);
    } while (performance.now() < until);
    if (!stale) break;
  }
  if (!live.item.selected) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return { live, freshCard };
}

async function selectFileRevision(editor, spec) {
  let { live, freshCard } = await chooseFileRevision(editor, spec);
  if (spec.kind === 'spreadsheets') {
    // History normally hides unchanged rows, including entire unchanged
    // sheets. This checkbox changes the preview of the selected version.
    const showRows = () => editor.localized(unmodifiedRowsLabels, 'checkbox', true);
    const option = await showRows();
    if (option.item?.checked === false) {
      editor.stage = 'file_revision_view';
      await editor.click(option);
      if ((await showRows()).item?.checked !== true) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      live = await freshCard();
      if (!live.item.selected) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
  }
  return { kind: spec.kind, url: spec.url, ...describeFileRevision(live.item, spec.revisionRef) };
}

async function openDriveList(editor, opened, allowMissing = false) {
  await dismissDriveWelcome(editor, opened);
  const list = await editor.localized(UI.driveList, 'radio', allowMissing);
  if (list.item && list.item.checked !== true) await editor.click(list);
}

async function scrollDriveRows(editor, frame, deltaY, controlView = 'rows') {
  const { controls, rowViewport } = frame;
  const row = controls[Math.floor(controls.length / 2)];
  if (!row) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.call('scroll', { frameId: frame.frameId, x: row.x, y: row.y, deltaY });
  // A native wheel result acknowledges input. Wait for the list itself to
  // move before consuming its new rows, since Chromium can apply scrolling
  // after the input promise settles.
  const until = performance.now() + 2_000;
  do {
    const next = await editor.observe({ controlView });
    if (next.rowViewport && !next.rowViewport.busy && next.rowViewport.top !== rowViewport.top) return next;
    await delay(80);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

// A single physical viewport can span several host replies. Keep those replies
// together only while the native row count and scroll position stay fixed.
// The last page owns the current frame for a wheel or keyboard action.
async function driveRowPages(editor, first, args) {
  const pages = [first];
  const viewport = first.rowViewport;
  let frame = first;
  if (frame.scanLimited) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  while (frame.nextControlsOffset !== null) {
    if (viewport?.rowCount === undefined || viewport.busy) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    frame = await editor.observe({ ...args, controlOffset: frame.nextControlsOffset });
    if (frame.scanLimited || frame.rowViewport?.top !== viewport.top
      || frame.rowViewport.rowCount !== viewport.rowCount || frame.rowViewport.busy) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    pages.push(frame);
  }
  return pages;
}

async function driveOrderedPage(editor, opened, spec, { includeLinks = true, navigationLinks } = {}) {
  editor.stage = 'drive_rows';
  const folder = spec.kind === 'drive-folder';
  const sharedWithMe = spec.kind === 'drive-shared-with-me';
  const allowedKinds = driveSearchKinds[spec.searchItemType];
  const page = (items, rowCount, nextCursor) => ({ kind: spec.kind,
    // Keep the raw page cursor even if a link disagrees with the requested
    // category. Ordinary file URLs never establish a particular image MIME.
    items: allowedKinds ? items.filter(item => allowedKinds.includes(item.kind)) : items, rowCount, nextCursor,
    ...(spec.connectorPage ? { next_page_token: nextCursor } : {}),
    ...(folder ? { url: editor.url, representation: 'drive_folder_page' } : {}) });
  if (folder || sharedWithMe) await openDriveList(editor, opened, true);
  const cursor = spec.cursor ? pageCursorPattern.exec(spec.cursor) : null;
  const after = cursor ? Number(cursor[1]) : 0;
  const controlView = spec.includeDetails === true ? 'row-details' : 'rows';
  let frame = await editor.observe({ controlView });
  const pendingRows = value => value.rowViewport?.rowCount === undefined || value.rowViewport.busy;
  if (pendingRows(frame)) {
    // Drive mounts lists after navigation and omits the row viewport for
    // empty folders. Wait for a row count or Google's visible empty state.
    // A prior cursor cannot be resumed against a now-empty folder.
    // Drive also omits the grid in empty shared-drive catalogues. The
    // visible catalogue shows onboarding text, the hidden one its own
    // empty message. The navigation button is present even with rows.
    const emptyText = folder ? /^(?:Drop files here|Перетащите файлы сюда)[.!]?$/miu
      : sharedWithMe ? null
        : spec.kind === 'drive-hidden-shared-drives' ? /^(?:No hidden shared drives|Нет скрытых общих дисков)[.!]?$/miu
        : spec.kind === 'drive-shared-drives' ? /^(?:No shared drives|Нет общих дисков|Общие диски предназначены для совместной работы\. Если вы станете пользователем такого диска, он появится здесь)[.!]?$/miu
        : spec.kind === 'drive-trash' ? /^(?:Trash is empty|Your trash is empty|Bin is empty|Your bin is empty|Корзина пуста)[.!]?$/miu
        : /^(?:No results found|Your search did not match any files|По вашему запросу не найдено ни одного объекта|Нет результатов|Ничего не найдено)[.!]?$/miu;
    const until = performance.now() + 6_000;
    while (pendingRows(frame) && performance.now() < until) {
      const state = await editor.observe();
      if (!frame.rowViewport?.busy && !frame.controls.some(row => row.rowIndex !== undefined)
        && !state.scanLimited && emptyText?.test(state.text)) {
        if (cursor) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
        return page([], 0, null);
      }
      const list = state.controls.filter(item => item.role === 'radio' && UI.driveList.includes(item.label));
      if (list.length === 1 && list[0].checked === false) await editor.click({ frame: state, item: list[0] });
      await delay(180);
      frame = await editor.observe({ controlView });
    }
  }
  if (spec.includeDetails === true && !pendingRows(frame) && frame.rowViewport.rowCount > 0
    && !opened.controls.some(control => /^(?:Hide details|Скрыть сведения)(?: \(.*\))?$/u.test(control.label))) {
    // On a cold open Drive can display the dated/sized rows before it
    // mounts the Owner column. Give that column a bounded chance to appear
    // in the full list. Compact layouts still return the values they show.
    const hasOwner = value => value.controls.some(row => row.cells?.some(cell => ['Owner', 'Владелец'].includes(cell.label)));
    const until = performance.now() + 6_000;
    while ((!hasOwner(frame) || pendingRows(frame)) && performance.now() < until) {
      await delay(240);
      frame = await editor.observe({ controlView });
    }
  }
  let count = frame.rowViewport?.rowCount;
  const lazyRoot = folder && spec.collection === true;
  if (count === undefined || frame.rowViewport.busy || !lazyRoot && after && after >= count) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  // Resume from the top and recheck the ordered prefix. Virtualized lists
  // can keep their previous scroll position and item names are not unique.
  const rewind = async start => {
    while (start.rowViewport.top > 0) start = await scrollDriveRows(editor, start, -Math.min(1600, start.rowViewport.top), controlView);
    return start;
  };
  frame = await rewind(frame);
  // Several exact filters can share one web URL, especially inside a
  // folder. Keep the requested MIME and name in the cursor's scope.
  const searchScope = spec.searchMimeType ? [spec.searchMimeType] : [];
  if (spec.searchExactName !== undefined) searchScope.push('name', spec.searchExactName);
  const countedPrefix = () => createHash('sha256').update(JSON.stringify([editor.sessionId, editor.url, count, ...searchScope]));
  const pagePrefix = () => lazyRoot
    ? createHash('sha256').update(JSON.stringify([editor.sessionId, editor.url, ...searchScope])) : countedPrefix();
  let prefix = pagePrefix();
  let legacyPrefix = lazyRoot && cursor ? countedPrefix() : null;
  const requestedEnd = after + (spec.limit ?? 20);
  let target = Math.min(count, requestedEnd);
  let nextIndex = 1;
  const items = [];
  const consumed = [];
  for (;;) {
    const observedCount = frame.rowViewport?.rowCount;
    if (frame.scanLimited || observedCount === undefined || frame.rowViewport.busy) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    if (observedCount !== count) {
      if (!lazyRoot || observedCount < count) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      // My Drive mounts another batch near the end. Growth alone does not
      // prove that rows were appended. Return to the top and match every
      // consumed position before using the enlarged native list or its end.
      count = observedCount;
      target = Math.min(count, requestedEnd);
      nextIndex = 1;
      items.length = 0;
      prefix = pagePrefix();
      legacyPrefix = cursor ? countedPrefix() : null;
      frame = await rewind(frame);
      continue;
    }
    // Drive can expose an unindexed column header as a row. The sequence
    // and declared row count below still detect missing indexed records.
    const indexed = controls => spec.collection ? controls.filter(row => row.rowIndex !== undefined) : controls;
    const pages = await driveRowPages(editor, frame, { controlView });
    const visible = pages.flatMap(page => indexed(page.controls));
    frame = pages.at(-1);
    visible.sort((a, b) => a.rowIndex - b.rowIndex);
    let previous = 0;
    for (const { rowIndex, label, cells } of visible) {
      if (!Number.isInteger(rowIndex) || rowIndex <= previous || rowIndex > count || rowIndex > nextIndex) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
      previous = rowIndex;
      if (rowIndex <= consumed.length && consumed[rowIndex - 1] !== label) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
      if (rowIndex < nextIndex) continue;
      if (rowIndex > target) break;
      if (rowIndex > consumed.length) consumed.push(label);
      const entry = JSON.stringify([rowIndex, label]);
      prefix.update(entry);
      legacyPrefix?.update(entry);
      if (rowIndex === after && cursor[2] !== prefix.copy().digest('base64url')
        && cursor[2] !== legacyPrefix?.copy().digest('base64url')) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      // Verify the exact visible name before using Copy link or hydrating
      // text. Excluded rows still consume positions in the native cursor.
      if (rowIndex > after && (spec.searchExactName === undefined || label === spec.searchExactName)) {
        items.push({ name: label, rowIndex,
          ...(spec.includeDetails === true ? { properties: visibleDriveRowProperties(cells ?? []) } : {}) });
      }
      nextIndex++;
      if (rowIndex === target) break;
    }
    // Seeing the last mounted row is not evidence that My Drive is at its
    // end. Reach the bottom to allow the native list to mount more rows.
    const { remaining, height } = frame.rowViewport;
    if (nextIndex > target && (!lazyRoot || target < count || !remaining)) break;
    if (!remaining) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    frame = await scrollDriveRows(editor, frame, Math.max(1, Math.min(1600, remaining, Math.floor(height / 2))), controlView);
  }
  if (after && after >= count) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const nextCursor = target < count ? `${target}.${prefix.digest('base64url')}` : null;
  // Keep the original cheap page for callers who only need names. On a
  // linked page, every URL comes from the same native single-row selection
  // used by Search and Recent. A failed selection cannot yield a partial page.
  if (includeLinks && (!folder || spec.includeLinks === true)) {
    const readReference = driveReferenceReader(editor, { navigationLinks, verifyNativeId: Boolean(spec.searchMimeType) });
    for (const [index, { name, rowIndex }] of items.entries()) {
      items[index] = { ...items[index], ...await readReference(name, rowIndex, count) };
    }
  }
  return page(items, count, nextCursor);
}

async function driveFolderRows(editor, opened, spec, resolveLink) {
  editor.stage = 'drive_rows';
  if (resolveLink && spec.fileId) {
    // Copy link on a shortcut can return the requested target in a completely
    // different folder. Reuse the placement check from Move and Metadata:
    // the selected row itself must carry that ID on this exact parent page.
    const child = await findDriveChild(editor, { id: spec.fileId }, spec.name, { requireNativeRow: true, opened });
    if (!child) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_folder_child');
    return { ...child, parentUrl: editor.url, verification: 'native_drive_row' };
  }
  if (resolveLink && spec.collection) {
    // Reopening My Drive can unload the batch that contained the requested
    // row. Let the usual names-only scan mount it and check the prefix on
    // growth. Only the requested position may trigger Copy link, even when
    // several files have the same title or the same bytes.
    const page = await driveOrderedPage(editor, opened, { ...spec, limit: spec.rowIndex }, { includeLinks: false });
    if (page.items[spec.rowIndex - 1]?.name !== spec.name) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    return driveReferenceReader(editor)(spec.name, spec.rowIndex, page.rowCount);
  }
  await openDriveList(editor, opened);
  if (!resolveLink) {
    const frame = await editor.observe({ controlView: 'rows', controlOffset: spec.offset ?? 0 });
    // This is the native viewport, which Google may virtualize. Positions
    // belong to this folder's current order. Duplicate names stay separate.
    const items = frame.controls.filter(item => item.role === 'row' && item.rowIndex !== undefined)
      .map(({ label, rowIndex }) => ({ name: label, rowIndex }));
    return { kind: 'drive-folder', url: editor.url, items, nextViewportOffset: frame.nextControlsOffset,
      representation: 'visible_folder_rows', scanLimited: frame.scanLimited };
  }
  return driveReferenceReader(editor)(spec.name, spec.rowIndex);
}

async function selectDriveRow(editor, name, rowIndex, expectedCount) {
  const match = rows => rows.filter(item => item.role === 'row' && item.rowIndex === rowIndex && item.label === name);
  let args = { controlView: 'rows', controlQuery: name };
  let pages = await driveRowPages(editor, await editor.observe(args), args);
  let frame = pages.at(-1);
  let rows = pages.flatMap(page => match(page.controls));
  if (!rows.length && frame.rowViewport?.rowCount >= rowIndex) {
    // The title filter sees only the current viewport. Inspect all mounted
    // positions before deciding which way to scroll when a page ends at 40.
    const count = frame.rowViewport.rowCount;
    args = { controlView: 'rows' };
    frame = await editor.observe(args);
    while (frame.rowViewport?.rowCount === count && !frame.rowViewport.busy) {
      pages = await driveRowPages(editor, frame, args);
      frame = pages.at(-1);
      const positions = pages.flatMap(page => page.controls)
        .filter(row => !editor.spec.collection || row.rowIndex !== undefined).map(row => row.rowIndex);
      if (!positions.length || positions.some(index => index === undefined)) break;
      const direction = rowIndex > Math.max(...positions) ? 1 : rowIndex < Math.min(...positions) ? -1 : 0;
      const { top, remaining, height } = frame.rowViewport;
      const distance = Math.min(1600, Math.max(1, Math.floor(height / 2)), direction < 0 ? top : remaining);
      if (!direction || !distance) break;
      frame = await scrollDriveRows(editor, frame, direction * distance);
    }
    if (frame.rowViewport?.rowCount !== count || frame.rowViewport.busy) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    rows = pages.flatMap(page => match(page.controls));
  }
  if (rows.length !== 1 || expectedCount !== undefined && (frame.rowViewport?.rowCount !== expectedCount || frame.rowViewport.busy)) {
    throw new EditorFailure(rows.length > 1 ? 'EDITORS_TARGET_AMBIGUOUS' : 'EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  // Coordinates from an earlier controls page cannot be used with the last
  // frame. Reacquire the target page only when the exact match was on it.
  if (!frame.controls.includes(rows[0])) {
    const index = pages.findIndex(page => page.controls.includes(rows[0]));
    const previous = frame.rowViewport;
    frame = await editor.observe({ ...args, ...(index > 0 && { controlOffset: pages[index - 1].nextControlsOffset }) });
    rows = match(frame.controls);
    if (frame.scanLimited || rows.length !== 1 || frame.rowViewport?.top !== previous.top
      || frame.rowViewport.rowCount !== previous.rowCount || frame.rowViewport.busy) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
  }
  await editor.click({ frame, item: rows[0] });
  const verifySelected = async () => {
    const args = { controlView: 'rows' };
    const pages = await driveRowPages(editor, await editor.observe(args), args);
    const frame = pages.at(-1);
    const controls = pages.flatMap(page => page.controls);
    const selected = match(controls);
    if (selected.length !== 1 || selected[0].selected !== true || controls.filter(item => item.selected).length !== 1
      || expectedCount !== undefined && (frame.rowViewport?.rowCount !== expectedCount || frame.rowViewport.busy)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    return frame;
  };
  return { selectedFrame: await verifySelected(), verifySelected };
}

async function inspectRecentDriveRow(editor, opened, row) {
  editor.stage = 'drive_recent_selection';
  await openDriveList(editor, opened, true);
  await selectDriveRow(editor, row.name, row.rowIndex);
  // Two rows can have the same title, and Copy link on a shortcut can
  // refer to another object. Bind the native selected row directly to the ID.
  const selected = () => matchSelectedDriveControl(editor, row.id, 'button', UI.driveCopyLink);
  if (!await selected()) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  editor.stage = 'drive_recent_details';
  await openDriveDetailsPanel(editor);
  // The pane is a handoff for visual inspection in the same session.
  // Opening the spreadsheet or ordinary viewer would change its visit history.
  if (!await selected()) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return { kind: editor.spec.kind, item: row, representation: 'selected_row_details' };
}

async function driveRowReference(editor, name, rowIndex, expectedCount, { navigationLinks, verifyNativeId, retryInPlace = true } = {}) {
  const { verifySelected } = await selectDriveRow(editor, name, rowIndex, expectedCount);
  // The host binds the intercepted Copy Link result to the exact visible
  // list and fresh click. No new tabs, Drive mutations or clipboard read.
  editor.stage = 'drive_copy_link';
  const capture = async () => {
    const { frame, item } = await editor.localized(UI.driveCopyLink, 'button');
    const result = await editor.perform('capture-copy-link', { frameId: frame.frameId, x: item.x, y: item.y });
    if (result?.state === 'error' && result.reason === 'clipboard_empty' && result.sessionId !== undefined) editor.pinSession(result);
    return editor.acceptReady('capture-copy-link', result);
  };
  let receipt;
  try {
    receipt = await capture();
  } catch (error) {
    // A transient empty receipt need not throw away the mounted rows.
    // Recheck the single selected row and reacquire Copy link in place.
    // A second empty result goes to the reader's existing one-list reopen.
    if (!retryInPlace || error.browser?.reason !== 'clipboard_empty') throw error;
    await verifySelected();
    receipt = await capture();
  }
  if (receipt.kind !== 'trelio.browser-copied-reference/v1') throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const target = editorLink(receipt.url);
  const selected = await verifySelected();
  // A shortcut's clipboard link can lead to another ID. For an exact MIME
  // result, bind the copied link to the native selected row before reading
  // the properties of that file or using the folder type from the URL.
  if (verifyNativeId && !await matchSelectedDriveControl(editor, target.id, 'button', UI.driveCopyLink, selected.pageUrl)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  // Keep the copied resource key only in the private navigation for this
  // result. The public row, cursor and error receipts use the canonical URL.
  navigationLinks?.set(rowIndex, target.navigationUrl ?? target.url);
  return { kind: target.kind, name, rowIndex, id: target.id, url: target.url };
}

function driveReferenceReader(editor, options = {}) {
  let reopenEachRow = false;
  return async (name, rowIndex, count) => {
    const reopenList = async () => {
      const opened = await editor.reopen();
      if (editor.spec.collection && editor.spec.kind === 'drive-folder') {
        // My Drive remounts only its first batch on navigation. Restore the
        // observed extent before reselecting a row from a later batch.
        const page = await driveOrderedPage(editor, opened, { ...editor.spec, limit: count, cursor: undefined },
          { includeLinks: false });
        if (page.rowCount !== count || !page.items.some(row => row.rowIndex === rowIndex && row.name === name)) {
          throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
        }
      } else await openDriveList(editor, opened, true);
    };
    if (reopenEachRow) await reopenList();
    try {
      return await driveRowReference(editor, name, rowIndex, count, reopenEachRow ? { ...options, retryInPlace: false } : options);
    } catch (error) {
      if (reopenEachRow || error.browser?.reason !== 'clipboard_empty') throw error;
      // Drive can stop sending clipboard receipts in an open listing.
      // Reopen the exact list and verify the same name, index and count.
      // This retries reading a row link only, including after a file write.
      reopenEachRow = true;
      await reopenList();
      return driveRowReference(editor, name, rowIndex, count, { ...options, retryInPlace: false });
    }
  };
}

async function openSharedDrive(editor, { name, rowIndex }, rowCount) {
  editor.stage = 'drive_shared_drive_selection';
  const { selectedFrame } = await selectDriveRow(editor, name, rowIndex, rowCount);
  editor.stage = 'drive_shared_drive_open';
  // Enter opens the one native selected row. Read the resulting folder
  // reference from the same browser session and compare its rendered title
  // before using the ID. A name on the listing does not identify a drive.
  let frame = await editor.call('key', { frameId: selectedFrame.frameId, key: 'Enter' });
  const until = performance.now() + 6_000;
  for (;;) {
    if (frame.documentReference) {
      let folder;
      try { folder = editorLink(frame.documentReference, 'drive-folder'); }
      catch { throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage); }
      if (displayText(visibleEditorTitle(frame.title, 'drive-folder')) === displayText(name)) {
        return { id: folder.id, name, url: folder.url };
      }
    }
    if (performance.now() >= until) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    // The list can outlive the input acknowledgement while Drive mounts the
    // new title. Observe without the old list address or a second key press.
    await delay(120);
    frame = await editor.call('read-text', { includeControls: false });
  }
}

async function openHiddenSharedDrives(editor) {
  editor.stage = 'drive_hidden_shared_drives';
  const { frame, item } = await editor.localized(UI.hiddenSharedDrives, ['link', 'button']);
  // A native button has no href. Activate it once and observe the same
  // session until the destination and its title agree, just as for a link.
  let observed = item.role === 'button' ? await editor.click({ frame, item })
    : await editor.call('follow-link', { frameId: frame.frameId, x: item.x, y: item.y });
  const until = performance.now() + 6_000;
  for (;;) {
    if (observed.pageUrl) {
      const { origin, pathname, search, hash } = new URL(observed.pageUrl);
      // The visible list also contains the hidden-list label. Only the
      // two catalogue routes can occur during this transition. In particular
      // a redirect to My Drive must never turn folders into shared drives.
      if (origin !== DRIVE || !/^\/drive(?:\/u\/0)?\/shared-drives(?:-hidden)?\/?$/u.test(pathname) || search || hash) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
      }
      if (/\/shared-drives-hidden\/?$/u.test(pathname)
        && observed.text?.split('\n').some(line => UI.hiddenSharedDrives.includes(displayText(line)))) {
        const hidden = new Editor(editor.perform, {
          ...editor.spec, kind: 'drive-hidden-shared-drives', url: observed.pageUrl,
        }, editor.platform);
        hidden.sessionId = editor.sessionId;
        return { catalogue: hidden, opened: observed };
      }
    }
    // A cold transition can return the original catalogue or an incomplete
    // destination. Wait for address and title together without following again.
    if (performance.now() >= until) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    await delay(120);
    observed = await editor.call('read-text', { includeControls: false });
  }
}

async function listSharedDrives(editor) {
  editor.stage = 'drive_shared_drives';
  const opened = await editor.reopen();
  const { allCatalogues, visibility = 'visible' } = editor.spec;
  const drives = [];
  const ids = new Set();
  for (const view of allCatalogues ? ['visible', 'hidden'] : [visibility]) {
    // Enter leaves the catalogue on the last drive's root. An empty
    // visible list already has the control that opens the hidden section.
    if (drives.length) await editor.reopen();
    const hidden = view === 'hidden';
    const { catalogue, opened: frame } = hidden ? await openHiddenSharedDrives(editor) : { catalogue: editor, opened };
    // The full listing traverses each native viewport once to inventory
    // its rows. Explicit page requests retain their URL-bound cursor.
    const spec = allCatalogues ? { ...catalogue.spec, limit: Infinity } : catalogue.spec;
    const { items, rowCount, nextCursor } = await driveOrderedPage(catalogue, frame, spec, { includeLinks: false });
    for (const [index, item] of items.entries()) {
      if (index > 0) await catalogue.reopen();
      const drive = await openSharedDrive(catalogue, item, rowCount);
      // Moving a drive between sections while reading can expose the same
      // ID twice with contradictory visibility. Equal names are valid.
      if (ids.has(drive.id)) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', catalogue.stage);
      ids.add(drive.id);
      drives.push(allCatalogues ? { ...drive, hidden } : drive);
    }
    if (!allCatalogues) return { drives, rowCount, nextCursor, visibility };
  }
  return { drives };
}

function driveViewerShowsTrash(frame, title) {
  const banner = /^(?:Файл находится в корзине\.|This file is in (?:the |your )?(?:trash|bin)\.?)$/iu;
  return frame.text.split('\n').some(line => line !== title && banner.test(line));
}

const driveTrashButtonLabels = ['Отправить в корзину', 'Переместить в корзину', 'Move to trash', 'Move to bin']
  .flatMap(label => [label, `${label} Delete`]);

async function readDriveViewerTrashState(viewer, initial) {
  // The committed viewer address can arrive before either its File menu or
  // its read-only Trash banner. Wait for one of those two resolved states.
  const opened = viewer.verifyTitle(await waitForDriveObservation(viewer, initial ?? await viewer.reopen(), view =>
    driveViewerShowsTrash(view, visibleEditorTitle(view.title, 'drive-file'))
    || view.controls.some(item => item.role === 'menuitem' && UI.file.includes(item.label))));
  const title = visibleEditorTitle(opened.title, 'drive-file');
  return { title, trashed: driveViewerShowsTrash(opened, title), frame: opened };
}

function selectedDriveControl(id, role, labels) {
  return { controlMatch: { role, labels, requiredSelection: { role: 'row', attribute: 'data-id', value: id } } };
}

async function matchSelectedDriveControl(list, id, role, labels, expectedPageUrl = list.collectionPageUrl ?? list.url) {
  // Named folders don't use collection observations. Supply the same page
  // binding when checking their selected row through the signed host.
  const frame = await list.observe({ expectedPageUrl, ...selectedDriveControl(id, role, labels) });
  const [item] = frame.controls;
  if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length > 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', list.stage);
  }
  return item?.role === role && labels.includes(item.label) ? { frame, item } : null;
}

const driveTrashRestoreLabels = ['Restore', 'Restore from trash', 'Restore from bin',
  'Восстановить', 'Восстановить из корзины'];

async function findDriveTrashEntry(viewer, title, labels, remove = false) {
  const collection = { kind: 'drive-trash', url: driveTrash, collection: true };
  const list = new Editor(viewer.perform, collection, viewer.platform);
  list.sessionId = viewer.sessionId;
  const start = await list.reopen();
  const id = viewer.spec.id;
  let cursor;
  do {
    const page = await driveOrderedPage(list, start, { ...collection, cursor, ...(remove && { limit: Infinity }) }, { includeLinks: false });
    // The confirmation names only one file and the subsequent list does
    // not expose IDs. Preserve the complete set of other names for that
    // read-back. Ordinary Trash lookups still resolve duplicates by ID.
    const candidates = page.items.filter(item => title === undefined || item.name === title);
    if (remove && candidates.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', 'drive_trash_selection');
    const entry = (name, action) => remove
      ? { title: name, list, action, remaining: page.items.map(item => item.name).filter(label => label !== name).sort() }
      : { title: name };
    for (const { name, rowIndex } of candidates) {
      list.stage = 'drive_trash_selection';
      await selectDriveRow(list, name, rowIndex, page.rowCount);
      // A name only finds candidates. The protected control must attest the
      // exact selected ID in the Trash and the individual action for that row.
      const toolbar = await matchSelectedDriveControl(list, id, 'button', labels);
      if (toolbar) return entry(name, toolbar);
      const more = await matchSelectedDriveControl(list, id, 'button', ['More actions', 'Другие действия']);
      if (!more) continue;
      await list.click(more);
      const item = await matchSelectedDriveControl(list, id, 'menuitem', labels);
      if (!item) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', list.stage);
      return entry(name, item);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

const permanentDeleteReceipt = frame => frame.text?.split('\n').includes('Файл удален навсегда.');

async function deleteTrashedDriveFile(spec, { list, action, title, remaining }) {
  list.stage = 'drive_delete_confirmation';
  // Only the individual action from the ID-bound row opens this modal.
  // The host omits all text on controlMatch, so first inspect the complete
  // warning, then bind the live Delete button to the sole selected ID again.
  await list.click(action);
  const modal = await waitForDriveObservation(list, await list.observe(), frame =>
    frame.controls.some(item => item.role === 'button' && item.label === 'Удалить'));
  const lines = modal.text.split('\n').map(displayText);
  const cancel = oneDriveControl(modal.controls, ['button'], ['Отмена']);
  const submit = oneDriveControl(modal.controls, ['button'], ['Удалить']);
  const warning = `Объект "${title}" будет удален навсегда. Это действие нельзя отменить.`;
  // The native dialog projects just the question, warning and two buttons.
  // A background filename or a previous toast must not satisfy this check.
  if (modal.scanLimited || modal.nextControlsOffset !== null || modal.nextOffset != null || !cancel || !submit
    || lines[0] !== 'Удалить навсегда?' || lines.slice(1, -2).join(' ') !== warning
    || lines.at(-2) !== cancel.label || lines.at(-1) !== submit.label) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
  }
  const confirm = await matchSelectedDriveControl(list, spec.id, 'button', ['Удалить']);
  // Never reuse the first frame's coordinates. Compare them to the host's
  // bound control so a new surface cannot substitute another Delete action.
  if (!confirm || confirm.item.x !== submit.x || confirm.item.y !== submit.y) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
  }

  const target = spec.metadataTarget ?? { kind: spec.kind, url: spec.url };
  try {
    // A later toast or a missing row alone could be another user's action.
    // The destructive click is never replayed, even if its response is lost.
    const receipt = await list.click(confirm);
    if (!permanentDeleteReceipt(receipt)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
    const page = await driveOrderedPage(list, receipt, { ...list.spec, limit: Infinity }, { includeLinks: false });
    const names = page.items.map(item => item.name).sort();
    if (names.length !== remaining.length || names.some((name, index) => name !== remaining[index])) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
    }
    return { ...target, id: spec.id, title, permanentlyDeleted: true, outcome: 'verified' };
  } catch (error) {
    const failure = new EditorFailure('EDITORS_ACTION_UNKNOWN', 'drive_delete_readback', 'unknown', error?.browser);
    failure.reference = target.url;
    throw failure;
  }
}

async function readDriveTrashTarget(viewer, spec, selectedControlMatch, operation) {
  viewer.stage = 'drive_trash_viewer';
  if (!selectedControlMatch) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', viewer.stage);
  if (spec.kind === 'drive-folder') {
    // A folder's normal page can lose access after the move. The selected
    // Restore control in the actual Trash proves that very ID independently.
    const entry = await findDriveTrashEntry(viewer, spec.title, driveTrashRestoreLabels);
    if (!entry) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_trash_selection');
    return { kind: spec.kind, url: spec.url, id: spec.id, title: entry.title, trashed: true,
      verification: 'native_trash_restore_control' };
  }

  const { title, trashed } = await readDriveViewerTrashState(viewer);
  if (!trashed) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
  const remove = operation === 'delete-file';
  const entry = await findDriveTrashEntry(viewer, title, ['Delete forever', 'Удалить навсегда'], remove);
  if (!entry) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_trash_selection');
  if (remove) return deleteTrashedDriveFile(spec, entry);
  const prepare = operation === 'prepare-delete-file';
  return { ...(spec.metadataTarget ?? { kind: spec.kind, url: spec.url }), id: spec.id, title,
    trashed: true, permanentDeleteControl: prepare ? 'enabled' : 'visible',
    // The host excludes disabled native controls from this observation.
    // The read never exposes this frame or coordinates as a deletion token.
    ...(prepare ? { outcome: 'preflight_verified', confirmationRequired: true } : {}) };
}

async function readDriveFolderTrashState(folder) {
  let opened;
  try { opened = await folder.reopen(); }
  catch (error) {
    // When the exact route is no longer available, the same owner's Trash
    // can still positively identify this folder. A browser/authentication
    // refusal must keep its original outcome.
    if (error.code !== 'EDITORS_TARGET_UNVERIFIED' || !folder.sessionId) throw error;
    const entry = await findDriveTrashEntry(folder, folder.spec.title, driveTrashRestoreLabels);
    if (!entry) throw error;
    return { ...entry, trashed: true };
  }
  const ready = await waitForDriveObservation(folder, opened, view => {
    const title = visibleEditorTitle(view.title, 'drive-folder');
    return Boolean(title && title !== view.title);
  });
  return { title: visibleEditorTitle(folder.verifyTitle(ready).title, 'drive-folder'), trashed: false };
}

async function trashDriveFile(viewer, spec, selectedControlMatch) {
  viewer.stage = 'drive_trash_viewer';
  const folderTarget = spec.kind === 'drive-folder';
  if (!selectedControlMatch) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', viewer.stage);
  const { title, trashed } = folderTarget ? await readDriveFolderTrashState(viewer)
    : await readDriveViewerTrashState(viewer);
  const reference = { ...(spec.metadataTarget ?? { kind: spec.kind, url: spec.url }), id: spec.id, title, trashed: true,
    ...(folderTarget && { verification: 'native_trash_restore_control' }) };
  if (trashed) return { ...reference, outcome: 'unchanged' };

  // The viewer names the exact file, but the Trash action lives in Drive's
  // list. Names locate candidates only. Chromium exposes the button only
  // when the selected native row still carries the file ID from the URL.
  const search = new URL('/drive/search', DRIVE);
  search.searchParams.set('q', title);
  const collection = { ...(spec.folder ?? { kind: 'drive-search', url: search.href }), collection: true };
  const list = new Editor(viewer.perform, collection, viewer.platform);
  list.sessionId = viewer.sessionId;
  const initial = await list.reopen();
  // The skill supplies Drive's public row key and button names. The host
  // repeats the exact selection check after hover before sending mouse input.
  let cursor, action;
  do {
    const page = await driveOrderedPage(list, initial, { ...collection, cursor }, { includeLinks: false });
    for (const { name, rowIndex } of page.items) {
      if (name !== title) continue;
      list.stage = 'drive_trash_selection';
      await selectDriveRow(list, name, rowIndex, page.rowCount);
      action = await matchSelectedDriveControl(list, spec.id, 'button', driveTrashButtonLabels);
      if (action) break;
    }
    cursor = page.nextCursor;
  } while (!action && cursor);
  if (!action) {
    // Search and the source folder can omit an already trashed folder.
    // Only its own Restore action establishes a verified no-op.
    if (folderTarget && await findDriveTrashEntry(viewer, title, driveTrashRestoreLabels)) {
      return { ...reference, outcome: 'unchanged' };
    }
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_trash_selection');
  }

  list.stage = viewer.stage = 'drive_trash_readback';
  let browser;
  try { await list.click(action); } catch (error) { browser = error?.browser; }
  try {
    if (folderTarget) {
      if (!await findDriveTrashEntry(viewer, title, driveTrashRestoreLabels)) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
      }
      return { ...reference, outcome: 'verified' };
    }
    await waitForDriveObservation(viewer, await viewer.reopen(), frame => driveViewerShowsTrash(frame, title));
    return { ...reference, outcome: 'verified' };
  } catch (error) {
    // Neither a click nor absence from the original list proves the move.
    // The exact ID must appear with affirmative evidence of its Trash state.
    const failure = new EditorFailure('EDITORS_ACTION_UNKNOWN', viewer.stage, 'unknown', browser ?? error?.browser);
    if (folderTarget) failure.reference = spec.url;
    throw failure;
  }
}

function requireDriveFileReceipt(result, stage) {
  if (result.kind === 'trelio.browser-file/v1') return;
  // Google can return a rendered preparation page after the download click.
  // Only identify the exact public page. Never return page text, infer empty
  // bytes, or click a second time when the browser has no file receipt.
  const preload = result.kind === 'trelio.browser-text/v1' && result.pageUrl === `${DRIVE}/drive/preload`;
  throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', preload ? 'drive_download_preload' : stage);
}

const originalOfficeText = {
  docx: { extract: originalDocxBodyText, representation: 'docx_main_body_text' },
  pptx: { extract: originalPptxSlideText, representation: 'pptx_slide_text' },
};

function originalTextFormat(frame) {
  const name = visibleEditorTitle(frame.title, 'drive-file');
  // An opaque receipt does not identify its format. Use the complete title
  // of the exact Drive viewer, never the temporary or suggested filename.
  return name !== frame.title && /\.(txt|docx|xlsx|pptx)$/iu.exec(name)?.[1]?.toLowerCase();
}

async function downloadDriveOriginal(editor, temporaryOriginal = false, textFormat) {
  editor.stage = 'drive_original_download';
  const checkFormat = frame => {
    if (textFormat && originalTextFormat(frame) !== textFormat) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'drive_original_text');
    }
  };
  const downloadFromCurrentFrame = async () => {
    const until = performance.now() + 6_000;
    do {
      for (const label of UI.download) {
        const frame = await editor.observe({ controlQuery: label });
        // Files that Google cannot preview have a second Download button in
        // the body. Prefer the standard top toolbar control on the exact file.
        const buttons = frame.controls.filter(item => item.role === 'button' && item.label === label).sort((a, b) => a.y - b.y);
        if (frame.nextControlsOffset !== null || frame.scanLimited || buttons[0]?.y === buttons[1]?.y && buttons.length > 1) {
          throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
        }
        if (buttons.length) {
          checkFormat(frame);
          return editor.perform('download-attachment', {
            frameId: frame.frameId, x: buttons[0].x, y: buttons[0].y,
            // The viewer can use the same signed preparation step as the
            // version menu. It is mutually exclusive with the temporary
            // receiver used for inline reads and initial upload verification.
            ...(temporaryOriginal ? { temporaryMimeType: null } : editor.preparedAttachment ? { preparedAttachment: true } : {}),
          });
        }
      }
      // On a cold viewer the file title precedes the Download control.
      // Keep observing the same document. No download has been dispatched.
      await delay(180);
    } while (performance.now() < until);
    throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
  };
  let result = await downloadFromCurrentFrame();
  if (result?.state === 'error' && result.reason === 'stale_frame') {
    // Drive can replace the preview document as it loads. Read the same
    // file again before using its replacement control. Other errors retain
    // their original disposition instead of opening a new download route.
    editor.pinSession(result);
    result = await downloadFromCurrentFrame();
  }
  editor.acceptReady('download-attachment', result);
  requireDriveFileReceipt(result, editor.stage);
  // A file receipt contains bytes from the same browser session. Its source
  // page must still identify the exact Drive file after the native transfer.
  checkFormat(await editor.observe());
  return result;
}

async function readDriveOriginalText(editor, opened, expectedFormat) {
  const stage = 'drive_original_text';
  const format = originalTextFormat(opened);
  if (!format || expectedFormat && expectedFormat !== format) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  const receipt = await downloadDriveOriginal(editor, true, format);
  const mimeType = downloadFormats[format].mime;
  if (receipt.mimeType !== mimeType && receipt.mimeType !== 'application/octet-stream') {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }
  let projection;
  try {
    if (format === 'txt') projection = { text: await readTextExport(receipt, receipt.mimeType, editor.sessionId),
      representation: 'drive_original_text' };
    else {
      const bytes = await readExportBytes(receipt, receipt.mimeType, editor.sessionId, 20 * 1024 * 1024);
      projection = format === 'xlsx' ? { ...originalXlsxCellText(bytes), representation: 'xlsx_stored_cells' }
        : { text: originalOfficeText[format].extract(bytes), representation: originalOfficeText[format].representation };
    }
  } catch (error) {
    const code = ['EDITORS_UI_UNSUPPORTED', 'EDITORS_RESULT_TOO_LARGE'].includes(error.message) ? error.message : 'EDITORS_EXPORT_UNVERIFIED';
    throw new EditorFailure(code, stage);
  }
  const { text } = projection;
  if (text.includes('\0')) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  // The fetch input has no character cursor. A partial text response would
  // look complete to a caller that has no way to request the remaining bytes.
  if (Buffer.byteLength(JSON.stringify(text)) > 14_000) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', stage);
  return { ...projection, id: editor.spec.id, url: editor.url };
}

// 28 KiB encodes as 38,232 ASCII bytes and leaves room for the result fields
// and JSON wrapping under the interactive skill_run limit of 40,000 bytes.
const maxInlineFetchBytes = 28 * 1024;
async function inlineDriveFile(editor, receipt, { opaqueText = false } = {}) {
  const stage = 'drive_inline_file';
  if (receipt.sizeBytes > maxInlineFetchBytes) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', stage);
  if (typeof receipt.mimeType !== 'string') throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage);
  let bytes;
  try {
    bytes = await readExportBytes(receipt, receipt.mimeType, editor.sessionId, maxInlineFetchBytes, { allowEmpty: true });
    if (opaqueText) verifyExportedPlainText(bytes);
  }
  catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', stage); }
  return { representation: 'raw_file_base64', id: editor.spec.id, mimeType: opaqueText ? 'text/plain' : receipt.mimeType,
    sizeBytes: bytes.length, sha256: receipt.sha256, dataBase64: bytes.toString('base64') };
}

async function selectDriveFileForAction(editor, initial, requireNativeRow = false) {
  editor.stage = 'drive_file_lookup';
  const opened = editor.verifyTitle(initial ? editor.verifyTarget(initial) : await editor.reopen());
  const name = visibleEditorTitle(opened.title, 'drive-file');
  return { list: await selectDriveFileByName(editor, name, 'drive-file', requireNativeRow), name };
}

async function selectDriveFileByName(editor, name, kind, requireNativeRow = false) {
  editor.stage = 'drive_file_lookup';
  if (!name) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  // The viewer supplies a name for searching, not an identity. Files with
  // duplicate names can share the result page. Compare the native Copy link
  // receipt on each matching row with the original file ID before acting.
  const query = `title:"${name.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  const collection = editor.spec.folder ?? parseWorkflow('search-drive', JSON.stringify({ query }));
  const list = new Editor(editor.perform, collection, editor.platform);
  list.sessionId = editor.sessionId;
  const results = await list.reopen();
  const readReference = driveReferenceReader(list);
  let cursor;
  do {
    const page = await driveOrderedPage(list, results, { ...collection, cursor }, { includeLinks: false });
    for (const row of page.items) {
      if (row.name !== name) continue;
      const selected = await readReference(name, row.rowIndex, page.rowCount);
      if ((selected.kind === kind || selected.kind === 'drive-file') && selected.id === editor.spec.id
        && (!requireNativeRow || await matchSelectedDriveControl(list, selected.id, 'button', UI.driveCopyLink))) return list;
    }
    cursor = page.nextCursor;
  } while (cursor);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

async function locateOrdinaryDriveCopyParent(viewer, opened) {
  const { list } = await selectDriveFileForAction(viewer, opened);
  const { parent } = await openSelectedDriveFileLocation(list, viewer.spec.id, 'drive_copy_source_location');
  return parent;
}

async function openSelectedDriveFileLocation(list, fileId, stage) {
  list.stage = stage;
  for (const [role, labels] of [
    ['button', driveFileVersionControls.more],
    ['menuitem', driveFileVersionControls.info],
    // Google uses «Показать путь к файлу» for this navigation command.
    // The pinned row ensures this menu belongs to the exact source file.
    ['menuitem', ['Show file location', 'Показать путь к файлу']],
  ]) {
    const action = await matchSelectedDriveControl(list, fileId, role, labels);
    if (!action) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', list.stage);
    await list.click(action);
  }
  // The chosen command changes the page. Observe the native folder reference
  // without the old search URL, but still pin the same browser session.
  const until = performance.now() + 2_000;
  do {
    const frame = await list.call('read-text', { includeControls: false });
    if (frame.documentReference) {
      try { return { parent: editorLink(frame.documentReference, 'drive-folder'), opened: frame }; }
      catch { throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage); }
    }
    await delay(100);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
}

async function copyOrdinaryDriveFile(viewer, spec, driveCollectionControls, selectedControlMatch) {
  if (!driveCollectionControls || !selectedControlMatch) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
  viewer.stage = 'drive_copy_original';
  const opened = viewer.verifyTitle(await viewer.reopen());
  const title = visibleEditorTitle(opened.title, 'drive-file');
  if (!title) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
  const original = await downloadDriveOriginal(viewer, true);
  const verifyBytes = (file, editor) => readExportBytes(file, file.mimeType, editor.sessionId, 20 * 1024 * 1024, { allowEmpty: true });
  try { await verifyBytes(original, viewer); }
  catch { throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', viewer.stage); }

  // Verify a different destination before creating anything. Then return to
  // the source folder and obtain the exact selection for the one copy click.
  let destinationFolder = spec.destinationFolder;
  let preparedDestination = destinationFolder && spec.sourceFolderUrl !== undefined
    ? await prepareDriveMoveDestination(viewer, destinationFolder) : undefined;
  const candidateNames = new Set([`Copy of ${title}`, `Копия ${title}`]);
  const readSource = async sourceFolder => {
    const folder = new Editor(viewer.perform, sourceFolder, viewer.platform);
    folder.sessionId = viewer.sessionId;
    const before = new Set((await driveCopiesInFolder(folder, name => candidateNames.has(name), spec.kind)).map(file => file.id));
    return { folder, before, selected: await findDriveChild(folder, spec, title) };
  };
  let source;
  try {
    source = await readSource(spec.sourceFolder);
  } catch (error) {
    // My Drive is only a starting point when the caller supplied no
    // source folder. An incomplete list gives no evidence about the file.
    // Discover its parent through the menu for the exact ID before copying.
    if (spec.sourceFolderUrl !== undefined || error.stage !== 'drive_rows'
      || !['EDITORS_UI_UNSUPPORTED', 'EDITORS_TARGET_UNVERIFIED'].includes(error.code)) throw error;
  }
  if (!source?.selected && spec.sourceFolderUrl === undefined) {
    // The root picker cannot move an ordinary file from a named folder.
    // Reject that destination before finding or copying a nested source.
    if (spec.destination === 'my_drive' || ['root', myDrive].includes(spec.destinationFolderUrl)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_copy_selection');
    }
    const sourceFolder = await locateOrdinaryDriveCopyParent(viewer, opened);
    if (destinationFolder?.url === sourceFolder.url) destinationFolder = undefined;
    // A folder link returned after the menu is a candidate until it contains
    // the same native file. Copy still requires that row's selected data-id.
    source = await readSource(sourceFolder);
  }
  if (source.selected && destinationFolder && !preparedDestination) {
    // The discovered parent may already be the requested destination. A
    // different folder must be verified before taking the final baseline
    // and selecting the source row for the copy.
    preparedDestination = await prepareDriveMoveDestination(viewer, destinationFolder);
    source = await readSource(source.folder.spec);
  }
  const { folder, before } = source;
  if (!source.selected) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', 'drive_copy_selection');

  folder.stage = 'drive_copy_selection';
  const requiredSelection = { role: 'row', attribute: 'data-id', value: spec.id };
  const readAction = async (role, labels) => {
    // A selected row is meaningful only on the exact committed Drive page.
    // Named folders do not use collection mode, so pass the page explicitly
    // for the host to recheck together with the selected ID after hover.
    const frame = await folder.observe({ expectedPageUrl: folder.url, controlMatch: { role, labels, requiredSelection } });
    const [item] = frame.controls;
    if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1
      || item.role !== role || !labels.includes(item.label)) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', folder.stage);
    }
    return { frame, item };
  };
  // Open the same selected-row menu used by Drive versions. Its Make a
  // copy item is the only publishing click and Chromium rechecks the ID
  // after hovering the item, so an equal title cannot become the source.
  await folder.click(await readAction('button', driveFileVersionControls.more));
  // Drive includes the keyboard shortcut in the item's accessible name.
  // Match that observed label too, with the same exact page and row guard.
  const action = await readAction('menuitem', [...UI.copy, 'Создать копию, ⌘C, затем ⌘V']);
  let reference, diagnostic, stage = 'drive_copy_readback';
  try { await folder.click(action); } catch (error) { diagnostic = error?.browser; }
  try {
    const until = performance.now() + 8_000;
    do {
      const current = await driveCopiesInFolder(folder, name => candidateNames.has(name), spec.kind);
      const ids = new Set(current.map(file => file.id));
      const fresh = current.filter(file => file.id !== spec.id && !before.has(file.id));
      if (fresh.length > 1 || [...before].some(id => !ids.has(id))) break;
      if (fresh.length) { [reference] = fresh; break; }
      await delay(240);
    } while (performance.now() < until);
    if (reference) {
      if (!await findDriveChild(folder, spec, title)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
      const copy = new Editor(viewer.perform, editorLink(reference.url, 'drive-file'), viewer.platform);
      copy.sessionId = viewer.sessionId;
      await copy.reopen();
      const saved = await downloadDriveOriginal(copy, true);
      await verifyBytes(saved, copy);
      if (saved.sha256 !== original.sha256 || saved.sizeBytes !== original.sizeBytes) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
      if (spec.newTitle != null) {
        const named = await renameDriveOriginal(copy, await copy.observe(), spec.newTitle);
        if (!await findDriveChild(folder, reference, named.title)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
        reference = { ...reference, name: named.title };
      }
      if (preparedDestination) {
        stage = 'copy_destination_readback';
        // Move only the byte-verified new ID. The shared move path checks
        // both parents and leaves any separate access question to the user.
        await moveDriveFileFromVerifiedSource(copy, { ...copy.spec, sourceFolder: folder.spec,
          destinationFolder }, reference, preparedDestination);
        if (!await findDriveChild(folder, spec, title)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED');
      }
      return { outcome: 'verified', kind: reference.kind, id: reference.id, url: reference.url,
        name: reference.name, parentUrl: destinationFolder?.url ?? folder.url, sizeBytes: saved.sizeBytes, sha256: saved.sha256 };
    }
  } catch (error) { diagnostic = error?.browser ?? diagnostic; }
  // When placement is uncertain, the known copy is the reconciliation target.
  // A failure before the move never authorizes creating another copy either.
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', diagnostic), {
    reference: reference?.url,
    ...(stage === 'copy_destination_readback' ? {
      copy: { targetTitle: reference.name, destinationFolderUrl: destinationFolder.url },
    } : {}),
  });
}

const driveFileVersionControls = {
  more: ['More actions', 'Другие действия'],
  info: ['File information', 'Информация о файле'],
  manage: ['Manage versions', 'Управление версиями'],
  upload: ['Upload new version', 'Загрузить новую версию'],
  current: ['Current version', 'Текущая версия'],
  close: ['Close', 'Закрыть'],
};
const driveFileVersionMenu = [
  /^(?:More actions|More options) for version ([1-9]\d*)$/iu,
  /^Другие действия для версии ([1-9]\d*)$/iu,
];

async function waitForDriveVersions(list, name, { expectedCount, ready = () => true } = {}) {
  const until = performance.now() + (expectedCount === undefined ? 6_000 : 25_000);
  do {
    const frame = await list.observe();
    const lines = frame.text.split('\n');
    // The same list URL can host a dialog for any selected file. Retain the
    // exact dialog heading and a version carrying this filename, in addition
    // to the preceding exact Copy link receipt from the selected Drive row.
    const firstHeading = lines.findIndex(label => driveFileVersionControls.manage.includes(label));
    const current = lines.findIndex((label, index) => index > firstHeading && driveFileVersionControls.current.includes(label));
    const heading = lines.findLastIndex((label, index) => index < current && driveFileVersionControls.manage.includes(label));
    const end = lines.findLastIndex((label, index) => index > current && driveFileVersionControls.close.includes(label));
    if (heading >= 0 && end > heading && !frame.scanLimited && frame.nextOffset === null) {
      const body = lines.slice(heading + 1, end);
      const versions = body.includes(name) ? driveVersionItems(body) : null;
      if (versions && (expectedCount === undefined || versions.length === expectedCount) && ready({ frame, versions })) {
        return { frame, versions };
      }
    }
    await delay(120);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
}

function driveVersionItems(body) {
  const isCurrent = label => driveFileVersionControls.current.includes(label);
  const numbered = /^(?:Version|Версия) ([1-9]\d*)$/u;
  const result = [], alreadySeen = new Set();
  for (let index = body.findIndex(isCurrent); index >= 0;) {
    const [label, fileName, displayedDate, displayedAuthor] = body.slice(index, index + 4);
    const current = isCurrent(label);
    const displayedVersion = numbered.exec(label)?.[1];
    if (!displayedAuthor || current !== (result.length === 0) || displayedVersion && alreadySeen.has(displayedVersion)) {
      return null;
    }
    if (displayedVersion) alreadySeen.add(displayedVersion);
    // Consume this row's three visible fields before looking for the next
    // heading. An ordinary filename or author can itself look like "Version 1".
    const next = body.findIndex((line, at) => at >= index + 4 && (isCurrent(line) || numbered.test(line)));
    const details = body.slice(index + 4, next < 0 ? undefined : next);
    result.push({ label, current, ...(displayedVersion ? { displayedVersion } : {}), fileName, displayedDate, displayedAuthor,
      ...(details.length ? { details } : {}) });
    index = next;
  }
  return result.length ? result : null;
}

async function openDriveFileVersionPanel(editor, initial, requireNativeRow = false) {
  const { list, name } = await selectDriveFileForAction(editor, initial, requireNativeRow);
  list.stage = 'drive_file_versions';
  await list.click(await list.localized(driveFileVersionControls.more, 'button'));
  await list.click(await list.localized(driveFileVersionControls.info, 'menuitem'));
  await list.click(await list.localized(driveFileVersionControls.manage, 'menuitem'));
  return { list, name };
}

async function listDriveFileVersions(editor, spec, initial) {
  const { list, name } = await openDriveFileVersionPanel(editor, initial);
  const { versions } = await waitForDriveVersions(list, name);
  const cursor = spec.cursor ? pageCursorPattern.exec(spec.cursor) : null;
  const after = cursor ? Number(cursor[1]) : 0;
  // Each page refers to the same file and exact visible history in this
  // session. Appending a revision changes the pagination and old references.
  const hash = driveVersionHistoryHash(editor, versions);
  if (cursor && (after >= versions.length || cursor[2] !== hash)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
  }
  const end = Math.min(versions.length, after + (spec.limit ?? 10));
  const versionRef = index => `${index + 1}.${hash}`;
  return { kind: 'drive-file', id: spec.id, url: spec.url,
    items: versions.slice(after, end).map((item, index) => ({ ...item, revisionRef: versionRef(after + index) })),
    previousRevisionRef: versions.length > 1 ? versionRef(1) : null,
    nextCursor: end < versions.length ? versionRef(end - 1) : null };
}

function driveVersionHistoryHash(editor, versions) {
  return createHash('sha256').update(JSON.stringify([editor.sessionId, editor.spec.url, versions])).digest('base64url');
}

function driveVersionMenuNumber(label) {
  for (const pattern of driveFileVersionMenu) {
    const match = pattern.exec(label);
    if (match) return match[1];
  }
  return undefined;
}

function driveVersionButtons(frame) {
  return frame.controls.filter(control => control.role === 'button' && driveVersionMenuNumber(control.label) !== undefined);
}

async function fetchDriveFileVersion(editor, spec) {
  const { list, name } = await openDriveFileVersionPanel(editor);
  const requested = pageCursorPattern.exec(spec.revisionRef);
  const position = Number(requested[1]) - 1;
  const initial = await waitForDriveVersions(list, name);
  const version = initial.versions[position];
  const sameHistory = state => driveVersionHistoryHash(editor, state.versions) === requested[2];
  if (!version || !sameHistory(initial)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);

  let saved;
  if (version.current) {
    editor.verifyTitle(await editor.reopen(), name);
    saved = await downloadDriveOriginal(editor);
    // The viewer downloads whatever is current at click time. A concurrent
    // upload could make those bytes newer than the selected version reference.
    // Reopen the exact file's history before associating the receipt with it.
    const observed = await openDriveFileVersionPanel(editor);
    if (!sameHistory(await waitForDriveVersions(observed.list, observed.name))) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', observed.list.stage);
    }
  } else {
    let panel = initial;
    const seenViewports = new Set();
    const viewportKey = buttons => JSON.stringify(buttons.map(({ label, y }) => [label, y]));
    for (;;) {
      const buttons = driveVersionButtons(panel.frame);
      const matches = buttons.filter(control => driveVersionMenuNumber(control.label) === version.displayedVersion);
      if (matches.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', list.stage);
      if (matches.length === 1) {
        const { label, x, y } = matches[0];
        await list.call('click', { frameId: panel.frame.frameId, x, y, expectedButtonLabel: label });
        break;
      }
      // Drive lists the history in the dialog while exposing only the
      // visible action buttons. Move the dialog via those rows while the
      // same ordered revision snapshot still attests the requested entry.
      const positions = buttons.map(button => panel.versions.findIndex(item =>
        item.displayedVersion === driveVersionMenuNumber(button.label)));
      const next = position > Math.max(...positions), previous = position < Math.min(...positions);
      const viewport = viewportKey(buttons);
      if (!buttons.length || positions.includes(-1) || !next && !previous || seenViewports.has(viewport)) {
        throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
      }
      seenViewports.add(viewport);
      const wheel = buttons[Math.floor(buttons.length / 2)];
      const height = Math.abs(buttons.at(-1).y - buttons[0].y) || 48;
      await list.call('scroll', { frameId: panel.frame.frameId, x: wheel.x, y: wheel.y,
        deltaY: Math.min(300, Math.max(24, Math.floor(height / 2))) * (next ? 1 : -1) });
      // Chromium can observe the old viewport while Drive is applying the
      // wheel event. Wait for the buttons to move before scrolling
      // again. The exact ordered history must remain the one in the reference.
      panel = await waitForDriveVersions(list, name, { ready: state => {
        if (!sameHistory(state)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', list.stage);
        const visible = driveVersionButtons(state.frame);
        return visible.length > 0 && viewportKey(visible) !== viewport;
      } });
    }

    list.stage = 'drive_version_download';
    const download = await list.localized(UI.download, 'menuitem');
    saved = await list.call('download-attachment', { frameId: download.frame.frameId, x: download.item.x, y: download.item.y,
      preparedAttachment: true });
    requireDriveFileReceipt(saved, list.stage);
    await list.observe();
  }
  if (spec.view === 'original') return saved;
  // The current filename can differ from the selected version. Only its
  // history card can disambiguate a generic download MIME. The Office reader
  // then verifies the matching main part inside these exact revision bytes.
  const opaque = saved.mimeType === 'application/octet-stream';
  const format = /\.(docx|pptx)$/iu.exec(version.fileName)?.[1].toLowerCase();
  const office = format && (opaque || saved.mimeType === downloadFormats[format].mime) ? originalOfficeText[format] : undefined;
  const plainText = ['text/plain', 'text/csv'].includes(saved.mimeType) || opaque && /\.(?:txt|csv)$/iu.test(version.fileName);
  const bytes = await readExportBytes(saved, saved.mimeType, editor.sessionId, 20 * 1024 * 1024, { allowEmpty: true });
  if (!office && !plainText) throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', 'drive_version_text');
  let content;
  try {
    content = office ? office.extract(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    // Embedded alternative content cannot be rendered by the native-body
    // reader. Keep that distinct from an invalid archive or malformed UTF-8.
    const code = ['EDITORS_UI_UNSUPPORTED', 'EDITORS_RESULT_TOO_LARGE'].includes(error.message) ? error.message : 'EDITORS_EXPORT_UNVERIFIED';
    throw new EditorFailure(code, 'drive_version_text');
  }
  if (content.includes('\0')) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', 'drive_version_text');
  const representation = office?.representation ?? 'drive_revision_text';
  const page = documentSection(content, spec.offset ?? 0, spec.limit ?? Infinity, representation);
  return { kind: 'drive-file', id: spec.id, url: spec.url, revisionRef: spec.revisionRef, ...version, ...page };
}

async function uploadDriveFileVersion(editor, spec) {
  const moveRequested = Boolean(spec.destinationFolder);
  // Verify a different destination before committing the new version. The
  // exact source is then checked by selecting its native row for the upload.
  const destination = moveRequested && spec.sourceFolder.id !== spec.destinationFolder.id
    ? await prepareDriveMoveDestination(editor, spec.destinationFolder) : undefined;
  const { list, name } = await openDriveFileVersionPanel(editor, undefined, moveRequested);
  const before = await waitForDriveVersions(list, name);
  const count = before.versions.length;
  const choices = before.frame.controls.filter(control => control.role === 'button' && driveFileVersionControls.upload.includes(control.label));
  if (choices.length !== 1) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', list.stage);

  list.stage = 'drive_version_upload';
  const unknown = (stage, browser) => Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', browser), {
    reference: { kind: 'drive-file', id: spec.id, name, url: spec.url },
  });
  let uploaded;
  try {
    uploaded = await list.perform('upload-files-with-receipt', { frameId: before.frame.frameId,
      x: choices[0].x, y: choices[0].y, files: [spec.file] });
  } catch { throw unknown(list.stage); }
  // A pre-input rejection means the chooser did not accept any file. Every
  // other outcome is reconciled on the same file and is never uploaded again.
  if (uploaded?.state === 'error' && ['upload_file_invalid', 'upload_file_changed', 'upload_too_large', 'upload_limit_reached',
    'upload_timed_out', 'stale_frame'].includes(uploaded.reason)) list.acceptReady('upload-files-with-receipt', uploaded);
  if (uploaded?.kind !== 'trelio.browser-upload-receipt/v1' || uploaded.state !== 'ready' || uploaded.files?.length !== 1) {
    throw unknown(list.stage);
  }
  const expected = uploaded.files[0];
  list.stage = 'drive_version_readback';
  let saved;
  try {
    // The chooser has already accepted the file. A receipt from another
    // owner leaves this upload uncertain and cannot authorize a replay.
    list.pinSession(uploaded);
    // Native file selection can complete before Drive finishes updating its
    // dialog. A temporarily incomplete render does not end this read-back.
    await waitForDriveVersions(list, name, { expectedCount: count + 1 });
    editor.verifyTitle(await editor.reopen(), name);
    saved = await downloadDriveOriginal(editor, true);
    // This was an internal read-back, so consume just its private
    // receipt. An explicit download still retains the requested file.
    await readExportBytes(saved, saved.mimeType, editor.sessionId, 20 * 1024 * 1024, { allowEmpty: true });
  } catch (error) { throw unknown(list.stage, error.browser); }
  if (saved.sha256 !== expected.sha256 || saved.sizeBytes !== expected.sizeBytes) throw unknown(list.stage);
  const reference = { kind: 'drive-file', id: spec.id, name, url: spec.url, sizeBytes: saved.sizeBytes, sha256: saved.sha256 };
  if (moveRequested) {
    const progress = { ...reference, versionOutcome: 'verified',
      sourceFolderUrl: spec.sourceFolder.url, destinationFolderUrl: spec.destinationFolder.url };
    let moved;
    try {
      // A folder may change while Google saves the version. The move path
      // checks membership again before the picker and reconciles each parent.
      moved = await moveDriveFileFromVerifiedSource(editor, spec, reference, destination, { requireNativeRows: true });
    } catch (error) {
      const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage, 'unknown');
      throw Object.assign(new EditorFailure(cause.code, cause.stage, cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome, cause.browser),
        { reference: { ...progress, moveOutcome: cause.outcome } });
    }
    const completed = { ...progress, moveOutcome: moved.outcome };
    return renameAfterDriveMutation(editor, { ...completed, outcome: 'verified' }, spec.newTitle, completed);
  }
  // Keep the original file ID and the confirmed bytes in the receipt even
  // if the subsequent title change is rejected by Drive.
  return renameAfterDriveMutation(editor, { ...reference, outcome: 'verified' }, spec.newTitle,
    { ...reference, versionOutcome: 'verified' }, { viewerOpen: true });
}

async function uploadDriveFile(editor, opened, spec, { verifyOriginalBytes = true, orderedCandidates = false } = {}) {
  editor.stage = 'drive_upload_prepare';
  if (!orderedCandidates) await openDriveList(editor, opened, spec.collection);
  const name = displayText(basename(spec.file));
  const base = name.replace(/\.[^.]+$/u, '') || name;
  const extension = name.slice(base.length);
  const isCopyName = (label, suffix) => label === base + suffix || label.startsWith(base + ' (') && label.endsWith(')' + suffix)
    && /^[1-9]\d*$/u.test(label.slice(base.length + 2, label.length - suffix.length - 1));
  // Drive can drop the extension during upload-time conversion. Include the
  // stem only for that mode so raw uploads still reconcile the original name.
  const copiesOfName = label => isCopyName(label, extension) || spec.nativeImport && isCopyName(label, '');
  const readCandidates = async opened => {
    if (orderedCandidates) {
      // My Drive can create a file outside the current viewport, including
      // another row with the same name. Traverse the native list in one
      // pass and compare selected row IDs, not name or position deltas.
      const stage = editor.stage;
      const page = await driveOrderedPage(editor, opened, { ...spec, limit: Infinity }, { includeLinks: false });
      const items = [];
      const readReference = driveReferenceReader(editor);
      for (const { name, rowIndex } of page.items) {
        if (!copiesOfName(name)) continue;
        const file = await readReference(name, rowIndex, page.rowCount);
        // A shortcut's copied link can point at an existing original.
        // Only a native row with the same ID counts toward this folder.
        if (await matchSelectedDriveControl(editor, file.id, 'button', UI.driveCopyLink)) items.push(file);
      }
      editor.stage = stage;
      return items;
    }
    const frame = await editor.observe({ controlView: 'rows', controlQuery: base.slice(0, 120) });
    if (frame.scanLimited || frame.nextControlsOffset !== null) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    return frame.controls.filter(item => item.role === 'row' && item.rowIndex !== undefined && copiesOfName(item.label))
      .map(({ label: name, rowIndex }) => ({ name, rowIndex }));
  };
  const candidateKey = item => orderedCandidates ? item.id : item.name;
  const before = new Set((await readCandidates(opened)).map(candidateKey));
  const create = await editor.localized(UI.driveNew, 'button');
  await editor.click(create);
  const uploadLabel = UI.driveUploadFile[Number(create.item.label === UI.driveNew[1])];
  // Drive shows the keyboard shortcut in the item's accessible name. Filter
  // by the native menu label before unrelated folder controls fill the page.
  const { frame, item } = await editor.control(label => label === uploadLabel || label.startsWith(uploadLabel + ' '), 'menuitem', uploadLabel);
  editor.stage = 'drive_upload_input';
  let uploaded;
  try {
    uploaded = await editor.perform('upload-files-with-receipt', { frameId: frame.frameId, x: item.x, y: item.y, files: [spec.file] });
  } catch {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
  }
  if (uploaded?.state === 'error' && ['upload_file_invalid', 'upload_file_changed', 'upload_too_large', 'upload_limit_reached',
    'upload_timed_out', 'stale_frame'].includes(uploaded.reason)) editor.acceptReady('upload-files-with-receipt', uploaded);
  if (uploaded?.kind !== 'trelio.browser-upload-receipt/v1' || uploaded.state !== 'ready' || uploaded.files?.length !== 1) {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown');
  }
  editor.pinSession(uploaded);
  const expected = uploaded.files[0];
  let until = performance.now() + 22_000;
  let reference, browser, confirmedConflict = false;
  try {
    do {
      editor.stage = 'drive_upload_readback';
      const current = await editor.observe();
      const keep = current.controls.filter(control => control.role === 'radio' && UI.driveKeepBoth.includes(control.label));
      if (keep.length) {
        // Drive can default to replacing the previous version of a file at
        // this step. Create only a separate file and verify the chosen option
        // on the same live dialog before the only confirmation input.
        const sameFile = frame => [`"${name}"`, `“${name}”`, `«${name}»`].some(quoted => frame.text.includes(quoted));
        if (keep.length !== 1 || !sameFile(current)) throw Error('unchecked upload conflict');
        if (confirmedConflict) {
          // A disabled or closing dialog can remain visible after the
          // acknowledgement. Wait for Drive without a second click.
          await delay(350);
          continue;
        }
        if (keep[0].checked !== true) await editor.click({ frame: current, item: keep[0] });
        const selected = await editor.observe();
        const actions = selected.controls.filter(control => control.role === 'button' && UI.driveUploadConfirm.includes(control.label));
        if (!sameFile(selected) || !selected.controls.some(control => control.role === 'radio'
          && UI.driveKeepBoth.includes(control.label) && control.checked === true) || actions.length !== 1) throw Error('unchecked upload confirmation');
        confirmedConflict = true;
        try { await editor.click({ frame: selected, item: actions[0] }); } catch { /* Read back the original confirmation. */ }
        // The native chooser paused the transfer for the human decision.
        // Start observing transfer completion after its single confirmation.
        until = performance.now() + 22_000;
      } else {
        const candidates = (await readCandidates(current)).filter(row => !before.has(candidateKey(row)));
        if (candidates.length > 1) throw Error('ambiguous new file');
        if (candidates.length === 1) {
          const [candidate] = candidates;
          reference = orderedCandidates ? candidate : await driveRowReference(editor, candidate.name, candidate.rowIndex);
          // A raw import may have a compatibility-editor link even for
          // older and OpenDocument extensions. The exact Drive viewer and
          // original byte comparison below prove format preservation.
          const compatibilityKind = officeImport[spec.nativeImport ?? officeFormat(name)]?.kind;
          if (reference.kind !== 'drive-file' && reference.kind !== compatibilityKind
            && !(spec.keepSourceFileType && Object.values(officeImport).some(({ kind }) => kind === reference.kind))) {
            throw Error('original not available for verification');
          }
          // For conversion the accepted native file input and new exact
          // folder row identify the Office source. Its Save-as operation
          // separately proves the new Google file. Only original uploads
          // promise a byte-for-byte read-back of the stored source.
          if (!verifyOriginalBytes) return reference;
          // Drive may copy a Docs/Sheets/Slides compatibility-editor link to
          // an Office original. Download the same ID from its Drive viewer
          // and keep the original only if its bytes match the frozen input.
          const viewer = `${DRIVE}/file/d/${reference.id}/view`;
          if (spec.keepSourceFileType) reference = { ...reference, kind: 'drive-file', url: viewer };
          const target = new Editor(editor.perform, editorLink(viewer, 'drive-file'), editor.platform, true);
          target.sessionId = editor.sessionId;
          await target.reopen();
          let saved;
          try {
            saved = await downloadDriveOriginal(target, true);
          } catch (error) {
            if (error.code !== 'EDITORS_EXPORT_UNVERIFIED' || error.browser?.operation !== 'download-attachment'
              || error.browser.reason !== 'attachment_unsupported') throw error;
            // Drive can require its signed preparation hop for an original
            // the temporary receiver cannot download. Read the same viewer's
            // Download control again. Only the download changes receivers:
            // the upload is already committed and must never be dispatched again.
            target.preparedAttachment = editor.preparedAttachment;
            saved = await downloadDriveOriginal(target);
          }
          await readExportBytes(saved, saved.mimeType, target.sessionId, 20 * 1024 * 1024, { allowEmpty: true });
          if (saved.sha256 !== expected.sha256 || saved.sizeBytes !== expected.sizeBytes) throw Error('outgoing bytes differ');
          const identity = { kind: 'drive-file', id: reference.id, url: viewer, parentUrl: editor.url,
            sizeBytes: saved.sizeBytes, sha256: saved.sha256 };
          if (spec.newTitle === undefined || displayText(spec.newTitle) === reference.name) {
            return { ...reference, ...identity, outcome: 'verified' };
          }
          // A rename can move the row and has its own uncertain outcome.
          // Preserve the verified upload by ID so reconciliation never needs
          // another upload or a search by the possibly duplicated new name.
          reference = { ...identity, uploadedName: reference.name };
          editor.stage = 'drive_upload_rename';
          const renamed = await renameDriveOriginal(target, await target.observe(), spec.newTitle);
          return { ...identity, name: renamed.title, outcome: 'verified' };
        }
      }
      await delay(350);
    } while (performance.now() < until);
  } catch (error) {
    // Keep the fixed browser failure and the same original reference while
    // fencing the possibly successful upload from another dispatch.
    browser = error?.browser;
  }
  const stage = editor.stage === 'drive_upload_rename' ? editor.stage : 'drive_upload_readback';
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', stage, 'unknown', browser), { reference });
}

async function driveCopiesInFolder(folder, matches, kind, requireNativeRow = false) {
  const opened = await folder.reopen();
  // The copy may already exist. Preserve the original read-back budget
  // (first observation plus one fresh listing) before reporting unknown.
  const readReference = driveReferenceReader(folder, { retryInPlace: false });
  const candidates = [];
  let cursor;
  do {
    const page = await driveOrderedPage(folder, opened, { ...folder.spec, limit: 50, cursor }, { includeLinks: false });
    for (const { name, rowIndex } of page.items) {
      if (!matches(name)) continue;
      const file = await readReference(name, rowIndex, page.rowCount);
      // A shortcut can expose a real editor URL while its file lives
      // elsewhere. In My Drive verify the native row on both snapshots.
      if (file.kind === kind && (!requireNativeRow
        || await matchSelectedDriveControl(folder, file.id, 'button', UI.driveCopyLink))) candidates.push(file);
    }
    cursor = page.nextCursor;
  } while (cursor);
  return candidates;
}

async function verifiedNativeOfficeFile(editor, reference, { kind, mimeType }) {
  const target = editorLink(reference.kind === kind ? reference.url : `${EDITORS}/${kind}/d/${reference.id}/edit`, kind);
  const inspection = new Editor(editor.perform, driveMetadataSpec(target), editor.platform);
  inspection.sessionId = editor.sessionId;
  // Drive gives compatibility-mode originals editor URLs too. Only the
  // exact file's native type in its Properties pane proves conversion.
  const details = await openDriveMetadata(inspection, true);
  if (nativeDriveMimeByType.get(details.properties.typeDisplay) !== mimeType) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return target;
}

async function convertUploadedOfficeFile(folder, original, spec) {
  const format = officeImport[spec.format];
  const { kind, convert } = format;
  // Drive's Save-as command leaves the verified uploaded original in this
  // folder. The new native file normally gets the filename without its
  // extension, including any suffix assigned by Drive during upload.
  const title = original.name.slice(0, -spec.format.length - 1);
  const originalReference = { kind: 'drive-file', id: original.id, name: original.name, url: `${DRIVE}/file/d/${original.id}/view` };
  let candidate, converted;
  const source = new Editor(folder.perform, editorLink(`${EDITORS}/${kind}/d/${original.id}/edit`, kind), folder.platform);
  source.sessionId = folder.sessionId;
  try {
    source.stage = 'office_conversion_prepare';
    const before = new Set((await driveCopiesInFolder(folder, name => name === title, kind, spec.collection)).map(file => file.id));
    const warm = await source.reopen();
    await waitForDriveObservation(source, warm, frame => frame.nextControlsOffset !== null
      || frame.controls.some(item => item.role === 'menuitem' && UI.file.includes(item.label)));
    const file = () => source.localized(UI.file, 'menuitem');
    // All three compatibility editors can mount File before Save-as.
    // Only the menu is safe to reopen. Dispatch conversion exactly once.
    const action = await openReadOnlyMenuStage(source, file, () => findLocalizedControl(source, convert, 'menuitem'),
      { timeout: 6_000 });
    if (!action?.item) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', source.stage);
    source.stage = 'office_conversion_readback';
    try { await source.click(action); } catch { /* Reconcile this dispatch only. */ }
    const until = performance.now() + 8_000;
    do {
      const observed = await source.readFrame({ includeControls: false });
      if (observed?.state === 'error' && observed.reason === 'document_blocked'
        && observed.documentDiagnostic?.stage === 'browser_error_page') {
        // Chromium can lose the new tab after Google has committed Save-as.
        // The exact source folder can reconcile the single original input.
        source.pinSession(observed);
        break;
      }
      const frame = source.acceptReady('read-text', observed);
      if (frame.documentReference) {
        const observedFile = editorLink(frame.documentReference, kind);
        if (observedFile.id !== original.id) { candidate = observedFile; break; }
      }
      await delay(250);
    } while (performance.now() < until);
    const found = (await driveCopiesInFolder(folder, name => name === title, kind, spec.collection))
      .filter(file => file.id !== original.id && !before.has(file.id) && (!candidate || candidate.id === file.id));
    if (found.length !== 1) throw new EditorFailure('EDITORS_ACTION_UNKNOWN', source.stage, 'unknown');
    [converted] = found;
    await verifiedNativeOfficeFile(source, converted, format);
    if (spec.newTitle !== undefined && spec.newTitle !== title) {
      source.stage = 'office_conversion_rename';
      const target = new Editor(folder.perform, { ...editorLink(converted.url, kind), title }, folder.platform);
      target.sessionId = source.sessionId;
      target.verifyTitle(await target.reopen());
      const renamed = await renameFile(target, spec.newTitle);
      converted = { ...converted, name: renamed.title, url: renamed.url };
    }
    return { kind, id: converted.id, title: converted.name, url: converted.url, parentUrl: spec.url,
      outcome: 'verified', original: originalReference };
  } catch (error) {
    // At this point the original already exists even when Save-as was never
    // offered. Preserve its locator and any observed copy for reconciliation.
    const failure = spec.original && source.stage === 'office_conversion_prepare' && error instanceof EditorFailure
      ? error : new EditorFailure('EDITORS_ACTION_UNKNOWN', source.stage, 'unknown', error?.browser);
    failure.reference = converted ?? candidate ?? originalReference;
    throw failure;
  }
}

async function importOfficeFile(folder, opened, spec, orderedCandidates) {
  const original = await uploadDriveFile(folder, opened, spec, { verifyOriginalBytes: false, orderedCandidates });
  return convertUploadedOfficeFile(folder, original, spec);
}

async function readOfficeUploadConversion(settings) {
  settings.stage = 'office_import_mode';
  const frame = await settings.reopen();
  // A restored document can already be at its bottom. Nested panels
  // often report neither direction on the outer document, so keep the
  // normal downward search in that case.
  const direction = frame.scroll?.up && !frame.scroll.down ? -1 : 1;
  const { item } = await settings.findInScrollablePage(wheels =>
    settings.localized(UI.driveConvertUploads, 'checkbox', true, wheels ? undefined : frame), { direction });
  if (typeof item.checked !== 'boolean') throw new EditorFailure('EDITORS_UI_UNSUPPORTED', settings.stage);
  return item.checked;
}

async function requireOfficeUploadConversion(folder, expected) {
  // The chooser applies this account preference as soon as it accepts the
  // file. Never toggle it. A verified opposite value is actionable, while
  // an unobserved checkbox must not be reported as a known preference.
  const settings = new Editor(folder.perform, parseWorkflow('read-office-import-mode', '{}'), folder.platform);
  const convertUploads = await readOfficeUploadConversion(settings);
  if (convertUploads !== expected) {
    throw Object.assign(new EditorFailure('EDITORS_UI_UNSUPPORTED', settings.stage), { convertUploads });
  }
  folder.pinSession(settings);
}

async function importNativeOfficeFile(folder, spec, orderedCandidates) {
  await requireOfficeUploadConversion(folder, true);
  const opened = await folder.reopen();
  const reference = await uploadDriveFile(folder, opened, spec, { verifyOriginalBytes: false, orderedCandidates });
  const format = officeImport[spec.nativeImport];
  const { kind, mimeType, idField, urlField } = format;
  let title = reference.name;
  try {
    folder.stage = 'office_import_format';
    const target = await verifiedNativeOfficeFile(folder, reference, format);
    if (title !== spec.newTitle) {
      folder.stage = 'office_import_rename';
      const editor = new Editor(folder.perform, { ...target, title }, folder.platform);
      editor.sessionId = folder.sessionId;
      editor.verifyTitle(await editor.reopen());
      title = (await renameFile(editor, spec.newTitle)).title;
    }
    return { kind, id: reference.id, fileId: reference.id, [idField]: reference.id, url: target.url, [urlField]: target.url,
      title, mimeType, converted: true, success: true, parentId: spec.id ?? null, parentUrl: spec.url, outcome: 'verified' };
  } catch (error) {
    // The chooser has accepted the file. Preserve the observed ID even if
    // native format or the new title could not be verified afterwards.
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', folder.stage, 'unknown', error?.browser), { reference });
  }
}

async function convertOfficeFile(folder, opened, spec) {
  folder.stage = 'office_conversion_source';
  const original = await findDriveChild(folder, { id: spec.original.id }, spec.originalName,
    { opened, requireNativeRow: spec.collection === true });
  if (!original) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', folder.stage);
  return convertUploadedOfficeFile(folder, original, spec);
}

// The same response budget applies to one export and to a sequence of
// verified tabs. Count skipped items across tabs without retaining their text.
const exportPageBytes = 14_000;

function createExportPage(offset = 0) {
  const result = { items: [], nextOffset: null };
  let index = 0, bytes = 2;
  const append = (item, { optionalText = false } = {}) => {
    if (index++ < offset) return true;
    // Leave room for the tool envelope and double serialization. Export
    // formats can hold much more than the model-visible response.
    let size = Buffer.byteLength(JSON.stringify(item)) + 1;
    // Only drop optional text if even a fresh page cannot hold the item.
    // A partially filled page should still paginate at the whole item.
    if (optionalText && !result.items.length && bytes + size > exportPageBytes) {
      const { text, ...coordinates } = item;
      item = coordinates;
      size = Buffer.byteLength(JSON.stringify(item)) + 1;
    }
    if (bytes + size > exportPageBytes) {
      if (!result.items.length) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE');
      result.nextOffset = index - 1;
      return false;
    }
    result.items.push(item);
    bytes += size;
    return true;
  };
  return { append, result };
}

function pageExport(items, offset) {
  const page = createExportPage(offset);
  for (const item of items) {
    if (!page.append(item)) break;
  }
  return page.result;
}

function* documentMatches(paragraphs, search, instance) {
  let remaining = instance;
  for (const { paragraph, text, offset } of paragraphs) {
    let index = text.indexOf(search);
    while (index >= 0) {
      // The occurrence counts matches before result pagination and across
      // top-level paragraphs of the same verified tab.
      if (remaining === undefined || --remaining === 0) {
        yield { paragraph, startOffset: offset + index, endOffset: offset + index + search.length };
        if (remaining === 0) return;
      }
      index = text.indexOf(search, index + search.length);
    }
  }
}

async function sampleSlideOrder(editor, offset, orderedItems) {
  if (!orderedItems) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
  const result = await editor.perform('read-text', { readOrderedItems: true, offset });
  if (result?.state === 'error' && result.reason === 'stale_frame') {
    editor.pinSession(result);
    return null;
  }
  const frame = editor.verifyTarget(editor.acceptReady('read-text', result));
  if (frame.orderedItems?.offset !== offset) return frame;
  const { ids: slideIds, ...order } = frame.orderedItems;
  return { ...frame, googleSlideMap: { ...order, slideIds } };
}

async function observeSlideOrder(editor, offset = 0, orderedItems = false) {
  const until = performance.now() + 8_000;
  do {
    const frame = await sampleSlideOrder(editor, offset, orderedItems);
    if (frame?.googleSlideMap?.offset === offset) return frame;
    await delay(200);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

function sameSlideStack(left, right) {
  return left.orderSha256 === right.orderSha256 && left.total === right.total;
}

async function readSlideOrder(editor, first, { orderedItems = false, documentReference } = {}) {
  first ??= await observeSlideOrder(editor, 0, orderedItems);
  const order = first.googleSlideMap;
  const slideIds = [...order.slideIds];
  let next = first.nextOffset;
  while (next !== null) {
    const page = await observeSlideOrder(editor, next, orderedItems);
    const current = page.googleSlideMap;
    if (!sameSlideStack(current, order) || current.selectedId !== order.selectedId
      || documentReference && page.documentReference !== documentReference
      || next !== slideIds.length) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    slideIds.push(...current.slideIds);
    next = page.nextOffset;
  }
  if (slideIds.length !== order.total || new Set(slideIds).size !== slideIds.length) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return { ...order, slideIds };
}

async function findNewSlideButton(editor) {
  // The neighbouring layout button has a different action. Google's New
  // Slide toolbar button exposes its shortcut beside localized words.
  const shortcut = /\((?:(?:ctrl|control)\s*\+\s*|⌘\s*\+?\s*)m\)$/iu;
  for (const fragment of ['Ctrl+M', 'Control+M', '⌘']) {
    const target = await editor.control(shortcut, 'button', fragment, undefined, true);
    if (target.item) return target;
  }
  throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
}

async function openBlankSlidePicker(editor, order, anchor, target, orderedItems) {
  editor.stage = 'slide_insert_layout';
  const opener = async () => {
    // This is the dropdown beside New slide. The neighbouring Ctrl+M
    // button would immediately insert another copy of the wrong layout.
    const button = await editor.localized(['Выбрать макет нового слайда', 'Choose layout for new slide'], 'button');
    if (button.frame.documentReference !== target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    return button;
  };
  // The Google layout is called Blank even in a Russian editor. Wait
  // for the menu, then bind its live item to the still-selected anchor.
  const labels = ['Blank'];
  await openReadOnlyMenuStage(editor, opener, () => findLocalizedControl(editor, labels, 'menuitem'));
  await verifySlideSelection(editor, order, anchor, target, orderedItems);
  return markedSlideMenuItem(editor, labels, target);
}

function planBlankInsertion(editor, planned, position, index, pickers) {
  const anchor = planned[Math.max(0, position - 1)];
  if (!anchor) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_insert_layout');
  if (anchor.picker) {
    if (!editor.controlMatchEnabled) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'slide_insert_layout');
    if (!pickers.has(anchor.layout)) pickers.set(anchor.layout, { anchor, index });
  }
  // Future insertions following this one can use the main button, even
  // when this anchor requires selecting Blank from a different layout.
  planned.splice(position, 0, { layout: anchor.layout, empty: true });
}

async function preflightBlankPickers(editor, order, layouts, pickers, orderedItems, failure) {
  // A missing menu on a later step must not strand earlier edits. Probe
  // once per distinct master, using the original slide for a planned copy.
  // For step zero the actual opening already happens before any write.
  for (const { anchor, index } of pickers.values()) {
    if (!index) continue;
    try {
      const id = order.slideIds[layouts.indexOf(anchor)];
      const target = await selectSlideForMenu(editor, order, id, orderedItems);
      const { frame } = await openBlankSlidePicker(editor, order, id, target, orderedItems);
      await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
      order = { ...order, selectedId: id };
    } catch (error) { throw failure(error, index); }
  }
  return order;
}

async function insertOneSlide(editor, before, position, orderedItems, picker = false) {
  editor.stage = 'slide_insert_anchor';
  const anchor = before.slideIds[position - 1];
  const target = await selectSlideForMenu(editor, before, anchor, orderedItems);
  const { frame, item } = picker ? await openBlankSlidePicker(editor, before, anchor, target, orderedItems)
    : await findNewSlideButton(editor);
  if (frame.documentReference !== target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);

  editor.stage = 'slide_insert_readback';
  let browser, selectedByClick;
  try {
    const receipt = picker ? await editor.click({ frame, item })
      : await editor.call('click', { frameId: frame.frameId, x: item.x, y: item.y, expectedButtonLabel: item.label });
    const prefix = `${editor.url}#slide=id.`;
    const selected = receipt.documentReference?.startsWith(prefix) ? receipt.documentReference.slice(prefix.length) : '';
    if (/^[A-Za-z0-9_-]{1,120}$/u.test(selected) && !before.slideIds.includes(selected)) selectedByClick = selected;
  } catch (error) { browser = error?.browser; }
  function insertedId(after) {
    const id = after.slideIds[position];
    if (id && !before.slideIds.includes(id) && after.total === before.total + 1
      && before.slideIds.every((previous, index) => previous === after.slideIds[index < position ? index : index + 1])) return id;
    return null;
  }
  try {
    for (const wait of [0, 250, 750, 1500]) {
      if (wait) await delay(wait);
      const first = await observeSlideOrder(editor, 0, orderedItems);
      if (sameSlideStack(first.googleSlideMap, before) && first.googleSlideMap.selectedId === anchor) continue;
      const after = await readSlideOrder(editor, first, { orderedItems });
      const created = insertedId(after);
      // Google can draw the updated filmstrip before moving the selection
      // off the anchor. Allow that transition to settle using reads alone.
      if (!created) break;
      if (after.selectedId === created) return { order: after, slideId: created };
      if (after.selectedId !== anchor) break;
    }
  } catch (error) {
    browser ??= error?.browser;
    if (selectedByClick && error instanceof EditorFailure && error.code === 'EDITORS_TARGET_UNVERIFIED') {
      try {
        // The freshly inserted slide can have an address before Google has
        // drawn its SVG thumbnail. Reopen this same deck and accept only the
        // exact new slide that the click selected, in the verified order.
        const deck = new URL(editor.navigationUrl ?? editor.url);
        deck.hash = '';
        await editor.navigate(deck.href, { knownEditor: true });
        const after = await readSlideOrder(editor, undefined, { orderedItems });
        if (insertedId(after) === selectedByClick) return { order: after, slideId: selectedByClick };
      } catch (readError) { browser ??= readError?.browser; }
    }
  }
  // A lost reply or a different filmstrip permits read-back only. A second
  // click could insert another slide even if the first already committed.
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', browser);
}

async function exportVerifiedSlides(editor, order, orderedItems) {
  const archive = await officeExport(editor, 'pptx');
  // Check that the selected slide and the hash of the whole native filmstrip
  // still describe this export before using its positional relationships.
  const after = await observeSlideOrder(editor, 0, orderedItems);
  if (after.documentReference !== `${editor.url}#slide=id.${order.selectedId}` || !sameSlideStack(after.googleSlideMap, order)
    || after.googleSlideMap.selectedId !== order.selectedId) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  return archive;
}

async function observeBlankSlideLayouts(editor, order, orderedItems) {
  try {
    const archive = await exportVerifiedSlides(editor, order, orderedItems);
    return exportedBlankSlideLayouts(archive, order.total);
  } catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
}

function requireVerifiedBlankSlide(editor, layouts, position, anchorPosition = position - 1) {
  const inserted = layouts[position];
  if (!inserted?.empty || inserted.layout !== layouts[anchorPosition]?.layout) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
}

async function insertPresentationSlides(editor, spec, orderedItemsEnabled, labelledButton) {
  if (spec.requireBlankLayout && spec.insertions.some(step => step.insertionIndex === 0)) {
    // The connector shape can request a BLANK at index zero. Share the
    // exact two-effect workflow while keeping this entry point's receipt.
    const slideOperations = spec.insertions.map(step => ({ kind: 'createSlide', ...step }));
    const asInsertionBatch = ({ steps, ...summary }) => ({ ...summary,
      inserted: steps.map(({ objectId: slideId, insertionIndex, url }) => ({ slideId, insertionIndex, url })) });
    try {
      const result = await updatePresentationBatch(editor, { ...spec, slideOperations }, orderedItemsEnabled, labelledButton);
      return { ...result, verification: 'native_slide_order_and_pptx_blank_layout', batch: asInsertionBatch(result.batch) };
    } catch (error) {
      if (error?.batch?.steps) error.batch = asInsertionBatch(error.batch);
      throw error;
    }
  }
  editor.stage = 'slide_order';
  const orderedItems = orderedItemsEnabled;
  let order = await readSlideOrder(editor, undefined, { orderedItems });
  const report = { requested: spec.insertions.length, verified: 0, inserted: [] };
  const failStep = (cause, index) => Object.assign(new EditorFailure(cause.code, cause.stage,
    report.verified && cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome, cause.browser),
  { batch: { ...report, stoppedAt: index + 1, stepOutcome: cause.outcome }, reference: cause.reference });
  const positions = spec.insertions.map(({ insertionIndex }, index) => {
    const size = order.total + index;
    const position = insertionIndex ?? size;
    if (position > size) throw failStep(new EditorFailure('EDITORS_RANGE_INVALID', 'slide_insert_plan'), index);
    if (position === 0) throw failStep(new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_insert_plan'), index);
    return position;
  });
  let layouts;
  if (spec.requireBlankLayout) {
    editor.stage = 'slide_insert_layout';
    try { layouts = await observeBlankSlideLayouts(editor, order, orderedItems); }
    catch (error) { throw failStep(error, 0); }
    // Model the sequence before the first write. A prior insertion can
    // become the anchor of a later insertion in the same request.
    const planned = [...layouts], pickers = new Map();
    for (const [index, position] of positions.entries()) {
      try { planBlankInsertion(editor, planned, position, index, pickers); }
      catch (error) { throw failStep(error, index); }
    }
    order = await preflightBlankPickers(editor, order, layouts, pickers, orderedItems, failStep);
  }
  for (const [index, position] of positions.entries()) {
    try {
      // Each post-write export also supplies the evidence for the next step.
      if (layouts && !layouts[position - 1]) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_insert_layout');
      const step = await insertOneSlide(editor, order, position, orderedItems, layouts?.[position - 1]?.picker);
      order = step.order;
      const url = `${spec.url}#slide=id.${step.slideId}`;
      if (spec.requireBlankLayout) {
        editor.stage = 'slide_insert_layout';
        try {
          layouts = await observeBlankSlideLayouts(editor, order, orderedItems);
          requireVerifiedBlankSlide(editor, layouts, position);
        } catch (error) {
          // The slide exists at a verified native address, but the result
          // cannot certify BLANK. Never send another New Slide click.
          throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser), { reference: url });
        }
      }
      report.inserted.push({ slideId: step.slideId, insertionIndex: position, url });
      report.verified++;
    } catch (error) {
      const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
      throw failStep(cause, index);
    }
  }
  return { url: spec.url, outcome: 'verified',
    verification: spec.requireBlankLayout ? 'native_slide_order_and_pptx_blank_layout' : 'native_slide_order', batch: report };
}

async function readVerifiedSlideOrder(editor, orderedItems, first) {
  editor.stage = 'slide_order';
  first ??= await observeSlideOrder(editor, 0, orderedItems);
  const documentReference = `${editor.url}#slide=id.${first.googleSlideMap.selectedId}`;
  if (first.documentReference !== documentReference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const order = await readSlideOrder(editor, first, { orderedItems, documentReference });
  if (!order.slideIds.includes(order.selectedId)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  return order;
}

async function sampleSlideOrderAfterInput(editor, orderedItems) {
  try { return await readVerifiedSlideOrder(editor, orderedItems); }
  catch (error) {
    // Google can publish the filmstrip and selected URL separately after
    // one click. The caller may sample again in the same live session.
    // Keep every identity check and the original dispatch boundary.
    if (error?.code !== 'EDITORS_TARGET_UNVERIFIED') throw error;
    return null;
  }
}

async function reopenSlideOrder(editor, orderedItems) {
  const deck = new URL(editor.navigationUrl ?? editor.url);
  deck.hash = '';
  await editor.navigate(deck.href, { knownEditor: true });
  return readVerifiedSlideOrder(editor, orderedItems);
}

async function readReorderedSlideOrder(editor, before, orderedItems) {
  for (const wait of [0, 250, 750]) {
    if (wait) await delay(wait);
    const observed = await sampleSlideOrderAfterInput(editor, orderedItems);
    if (observed && !sameSlideStack(observed, before)) return observed;
  }
  // The open editor can leave the order unverifiable after Google saves
  // a move. Reopen the original deck after the in-place reads failed to
  // witness a change. The caller still needs the exact expected order.
  return reopenSlideOrder(editor, orderedItems);
}

const filmstripMatch = { role: 'scrollport', className: 'punch-filmstrip-scroll', descendantClass: 'punch-filmstrip-thumbnails' };

async function observeFilmstrip(editor, reference, allowMissing = false) {
  const frame = await editor.observe({ controlMatch: filmstripMatch });
  if (frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const [point] = frame.controls;
  if (allowMissing && !frame.scanLimited && frame.nextControlsOffset === null && frame.controls.length === 0) return null;
  if (frame.scanLimited || frame.controls.length !== 1 || point.role !== 'scrollport') {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  return { frameId: frame.frameId, ...point };
}

async function wheelFilmstrip(editor, reference, { frameId, x, y, viewport }, deltaY) {
  const result = await editor.perform('scroll', { frameId, x, y, deltaY });
  if (result?.state === 'error' && result.reason === 'stale_frame') editor.pinSession(result);
  else editor.acceptReady('scroll', result);
  // A stale receipt can follow native dispatch. Read the actual position
  // before requesting another wheel, so a delayed receipt cannot skip a view.
  const until = performance.now() + 2_500;
  do {
    const next = await observeFilmstrip(editor, reference);
    const distance = next.viewport.top - viewport.top;
    if (distance !== 0) {
      if (Math.sign(distance) !== Math.sign(deltaY) || Math.abs(distance) > Math.abs(deltaY)) break;
      return next;
    }
    await delay(120);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

async function materializeSlideFilmstrip(editor, reference) {
  editor.stage = 'slide_order';
  let point = await observeFilmstrip(editor, reference);
  const initialTop = point.viewport.top;
  async function returnTo(top) {
    while (point.viewport.top > top) {
      point = await wheelFilmstrip(editor, reference, point, -Math.min(1_500, point.viewport.top - top));
    }
  }
  // An exact link can open near the end. Sweep from the first thumbnail
  // in overlapping windows without selecting a different slide. Google
  // fills the preview groups asynchronously after Chromium moves the strip.
  if (initialTop > 0) {
    await returnTo(0);
    await delay(500);
  }
  while (point.viewport.remaining > 0) {
    const { height, remaining } = point.viewport;
    const step = Math.min(1_500, remaining, Math.max(1, Math.floor(height * 0.65)));
    point = await wheelFilmstrip(editor, reference, point, step);
    await delay(500);
  }
  await returnTo(initialTop);
  if (point.viewport.top !== initialTop) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

async function readViewerSlideOrder(editor, reference, expectedIds) {
  // Only this read may change the selection. Keep the outer editor pinned
  // to the requested slide, and bind these navigation reads to its file and
  // session. The confirmed viewer button is observed anew before each key.
  const viewer = new Editor(editor.perform, { kind: 'presentation', url: editor.url }, editor.platform);
  viewer.pinSession(editor);
  viewer.stage = editor.stage;
  const mode = 'Только просмотр. Режим';
  async function selection() {
    const { frame } = await viewer.control([mode], 'button', mode);
    const id = nativeSlideAnchor(frame.documentReference);
    if (!id || frame.documentReference !== `${editor.url}#slide=id.${id}`) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
    }
    return { id, frameId: frame.frameId };
  }
  const selectedId = nativeSlideAnchor(reference);
  let position = await selection();
  if (position.id !== selectedId) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
  async function move(key) {
    const { frameId } = position;
    // A lost key receipt can follow a selection change. Never replay it or
    // navigate on the assumption that the last verified frame is still ours.
    position = undefined;
    const result = await viewer.perform('key', { frameId, key });
    if (result?.state === 'error' && ['stale_frame', 'operation_failed'].includes(result.reason)) {
      // The key may have moved the selection despite a lost acknowledgement.
      // A fresh confirmed viewer frame permits restoration, never another key.
      viewer.pinSession(result);
      position = await selection().catch(() => undefined);
    }
    viewer.acceptReady('key', result);
    if (result.documentReference) viewer.verifyTarget(result);
    position = await selection();
  }
  try {
    await move('Home');
    const slideIds = new Set();
    for (;;) {
      const { id } = position;
      // Match the native ordered-items contract's maximum of 1,200 entries.
      // On the second pass every position must still match its pre-export ID.
      if (slideIds.size >= 1200 || slideIds.has(id) || expectedIds && expectedIds[slideIds.size] !== id) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', viewer.stage);
      }
      slideIds.add(id);
      await move('ArrowDown');
      if (position.id === id) break;
    }
    if (!slideIds.has(selectedId) || expectedIds && slideIds.size !== expectedIds.length) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', viewer.stage);
    }
    return { slideIds: [...slideIds], total: slideIds.size, selectedId };
  } finally {
    // Recover the original selection only from a successfully read viewer
    // frame in the same file/session. Preserve a resource key on navigation.
    if (position && position.id !== selectedId) {
      const target = new URL(editor.navigationUrl ?? editor.url);
      target.hash = `slide=id.${selectedId}`;
      const restored = await editor.navigate(target.href, { knownEditor: true });
      if (restored.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', viewer.stage);
    }
  }
}

async function readPresentationSnapshot(editor, { orderedItems, filmstripScroll, requireArchive }) {
  if (!filmstripScroll) {
    const order = await readVerifiedSlideOrder(editor, orderedItems);
    if (!requireArchive) return { order };
    editor.stage = 'document_read';
    return { order, archive: await exportVerifiedSlides(editor, order, orderedItems) };
  }
  editor.stage = 'slide_order';
  const first = await sampleSlideOrder(editor, 0, orderedItems) ?? await sampleSlideOrder(editor, 0, orderedItems);
  const prefix = `${editor.url}#slide=id.`;
  const reference = first?.documentReference;
  const selected = reference?.startsWith(prefix) ? nativeSlideAnchor(reference) : undefined;
  if (!selected || reference !== prefix + selected) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const order = first.googleSlideMap ? await readVerifiedSlideOrder(editor, orderedItems, first) : undefined;
  if (!order && !await observeFilmstrip(editor, reference, true)) {
    // The viewer offers neither the ordered list nor a usable scroll target.
    // Surround one export with two native navigation passes: a same-length
    // reordering by another editor must not pair old text with different IDs.
    const before = await readViewerSlideOrder(editor, reference);
    editor.stage = 'document_read';
    const archive = await officeExport(editor, 'pptx');
    if (exportedPresentationSlideCount(archive) !== before.total) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    editor.stage = 'slide_order';
    await readViewerSlideOrder(editor, reference, before.slideIds);
    editor.stage = 'document_read';
    return { order: before, archive };
  }
  editor.stage = 'document_read';
  // The Office export provides the total, while only the native filmstrip
  // can prove the selected object and IDs. A virtualized prefix is usable
  // for detecting missing previews, never for pairing with exported slides.
  const archive = order ? await exportVerifiedSlides(editor, order, orderedItems) : await officeExport(editor, 'pptx');
  const total = exportedPresentationSlideCount(archive);
  if (order?.total === total) return { order, archive };
  if (!total || order?.total > total) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  await materializeSlideFilmstrip(editor, reference);
  const complete = await readVerifiedSlideOrder(editor, orderedItems);
  if (complete.total !== total || complete.selectedId !== selected
    || order?.slideIds.some((id, index) => id !== complete.slideIds[index])) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  editor.stage = 'document_read';
  const verified = await exportVerifiedSlides(editor, complete, orderedItems);
  if (exportedPresentationSlideCount(verified) !== total) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  return { order: complete, archive: verified };
}

const slideVisibilityMenu = {
  menu: ['Slide', 'Слайд'],
  skip: ['Skip slide', 'Пропустить слайд', 'Пропускать слайд'],
  unskip: ['Unskip slide', 'Отменить пропуск слайда'],
};
const deleteSlideLabels = ['Delete slide', 'Удалить слайд'];
const duplicateSlideLabels = ['Duplicate slide', 'Дублировать слайд'];

async function openSlideActionMenu(editor, reference) {
  // Opening the menu only changes the editor's visible UI. In Chromium,
  // the marked top-level click can return ready without exposing the menu.
  // Read its visible label on the exact slide and reserve the mark for the
  // command that can actually change the document.
  const menu = await editor.localized(slideVisibilityMenu.menu, 'menuitem');
  if (menu.frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.click(menu);
}

async function markedSlideMenuItem(editor, labels, reference) {
  // Mark the named menu item in Chromium. The host resolves the same live
  // node again after hover before dispatching its click in this document.
  const frame = await editor.observe({ controlMatch: { role: 'menuitem', labels } });
  if (frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  return { frame, item: frame.controls[0] };
}

async function readSlideBatchSnapshot(editor, order, orderedItems,
  { layouts: includeLayouts, properties: includeProperties, copies: includeCopies }) {
  try {
    const archive = await exportVerifiedSlides(editor, order, orderedItems);
    const copies = includeCopies ? exportedSlideCopyEvidenceInOrder(archive, order.total) : undefined;
    const properties = copies?.map(slide => slide.properties)
      ?? (includeProperties ? exportedSlidePropertiesInOrder(archive, order.total) : undefined);
    const states = properties ? properties.map(slide => slide.isSkipped) : exportedSlideSkipStates(archive, order.total);
    if (states.includes(null)) throw Error('EDITORS_EXPORT_UNVERIFIED');
    // Both checks refer to the same bytes and verified native order.
    return { order, states, properties, copies, ...(includeLayouts && { layouts: exportedBlankSlideLayouts(archive, order.total) }) };
  } catch (error) {
    if (error instanceof EditorFailure) throw error;
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
}

async function selectSlideForMenu(editor, order, id, orderedItems) {
  const reference = `${editor.url}#slide=id.${id}`;
  if (order.selectedId !== id) {
    const navigation = new URL(editor.navigationUrl ?? editor.url);
    navigation.hash = `slide=id.${id}`;
    await editor.navigate(navigation.href, { knownEditor: true });
  }
  await verifySlideSelection(editor, order, id, reference, orderedItems);
  return reference;
}

async function verifySlideSelection(editor, order, id, reference, orderedItems) {
  const before = await observeSlideOrder(editor, 0, orderedItems);
  if (!sameSlideStack(before.googleSlideMap, order) || before.googleSlideMap.selectedId !== id || before.documentReference !== reference) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
}

const slideMoveCommands = {
  first: { labels: ['Move slide to beginning', 'Переместить слайд в начало'], edge: true, up: true },
  last: { labels: ['Move slide to end', 'Переместить слайд в конец'], edge: true, up: false },
  up: { labels: ['Move slide up', 'Переместить слайд вверх'], edge: false, up: true },
  down: { labels: ['Move slide down', 'Переместить слайд вниз'], edge: false, up: false },
};
const moveSlideSubmenu = ['Move slide', 'Переместить слайд'].flatMap(label => [label, label + ' ►', label + ' ▸']);
const slideMoveShortcut = /^(?:(?:ctrl|control|⌘)(?:\+?(?<shift>shift|⇧))?\+?|(?<mac>⇧⌘))(?<arrow>↑|↓|up(?:arrow)?|down(?:arrow)?|arrow(?:up|down)|стрелка(?:вверх|вниз))$/iu;

async function observeSlideMoveLabel(editor, { labels, edge, up }, reference) {
  for (const caption of labels) {
    const matches = label => {
      if (label === caption) return true;
      if (!label.startsWith(caption + ' ')) return false;
      // Some accessible labels include the documented shortcut. Recognize
      // the direction and modifiers without ever sending its keys.
      const shortcut = slideMoveShortcut.exec(label.slice(caption.length).replace(/[\s()]/gu, ''))?.groups;
      return shortcut && Boolean(shortcut.shift || shortcut.mac) === edge
        && /↑|up|вверх/iu.test(shortcut.arrow) === up;
    };
    const { frame, item } = await editor.control(matches, 'menuitem', caption, undefined, true);
    if (frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    if (item) return item.label;
  }
  return null;
}

async function openSlideMove(editor, reference, command) {
  if (editor.slideSelectionMarker) {
    // Click only the existing selection, whose native ID and order were
    // just verified. The editor enables slide movement from the filmstrip.
    // Older layouts may already expose the menu without this marker.
    const frame = await editor.observe({ controlMatch: { role: 'rendered-item', className: 'punch-filmstrip-thumbnail',
      descendantClass: 'punch-filmstrip-thumbnail-drag-overlay' } });
    if (frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    if (!frame.scanLimited && frame.nextControlsOffset === null && frame.controls.length === 1) {
      await editor.click({ frame, item: frame.controls[0] });
    }
  }
  await openSlideActionMenu(editor, reference);
  const choice = slideMoveCommands[command];
  const direct = await observeSlideMoveLabel(editor, choice, reference);
  if (direct) return direct;
  // This click opens a submenu. Leave the signed mark for the specific
  // command that can move a slide, after checking the focused selection.
  const submenu = await editor.localized(moveSlideSubmenu, 'menuitem');
  if (submenu.frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.click(submenu);
  const nested = await observeSlideMoveLabel(editor, choice, reference);
  if (!nested) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  return nested;
}

async function openMoveSlideFirst(editor, reference) {
  const label = await openSlideMove(editor, reference, 'first');
  return markedSlideMenuItem(editor, [label], reference);
}

async function preflightSlideMoveFirst(editor, order, orderedItems) {
  editor.stage = 'slide_reorder_preflight';
  if (!editor.controlMatchEnabled) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', editor.stage);
  // Google disables the move on the first slide. Observe the actual menu
  // on a non-first slide before creating anything that might be stranded.
  const id = order.slideIds[1];
  if (!id) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  const reference = await selectSlideForMenu(editor, order, id, orderedItems);
  await openMoveSlideFirst(editor, reference);
  const frame = await editor.observe({ includeControls: false });
  if (frame.documentReference !== reference) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  await editor.call('key', { frameId: frame.frameId, key: 'Escape' });
  return { ...order, selectedId: id };
}

async function moveCreatedSlideFirst(editor, order, slideId, orderedItems) {
  editor.stage = 'slide_reorder_selection';
  const reference = await selectSlideForMenu(editor, order, slideId, orderedItems);
  editor.stage = 'slide_reorder_menu';
  const label = await openSlideMove(editor, reference, 'first');
  await verifySlideSelection(editor, order, slideId, reference, orderedItems);
  const action = await markedSlideMenuItem(editor, [label], reference);
  editor.stage = 'slide_reorder_readback';
  let browser;
  try { await editor.click(action); } catch (error) { browser = error?.browser; }
  const expected = [slideId, ...order.slideIds.filter(id => id !== slideId)];
  try {
    const observed = await readReorderedSlideOrder(editor, order, orderedItems);
    if (isDeepStrictEqual(observed.slideIds, expected)) return observed;
  } catch (error) { browser ??= error?.browser; }
  throw new EditorFailure('EDITORS_ACTION_UNKNOWN', 'slide_reorder_readback', 'unknown', browser);
}

async function changeSlideVisibility(editor, before, position, isSkipped, orderedItems) {
  const { order, states: previous } = before;
  editor.stage = 'slide_skip_selection';
  const reference = await selectSlideForMenu(editor, order, order.slideIds[position], orderedItems);
  editor.stage = 'slide_skip_menu';
  await openSlideActionMenu(editor, reference);
  const action = await markedSlideMenuItem(editor, isSkipped ? slideVisibilityMenu.skip : slideVisibilityMenu.unskip, reference);
  editor.stage = 'slide_skip_readback';
  let browser;
  try { await editor.click(action); } catch (error) { browser = error?.browser; }
  // After the one possible application, reconcile through exports only.
  // A stale export can still show the old full state; a change anywhere
  // else is a conflict, not a reason to click the toggle again.
  try {
    const expected = [...previous];
    expected[position] = isSkipped;
    for (const wait of [0, 250, 750]) {
      if (wait) await delay(wait);
      const current = await readVerifiedSlideOrder(editor, orderedItems);
      if (!sameSlideStack(current, order)) break;
      editor.stage = 'slide_skip_readback';
      const snapshot = await readSlideBatchSnapshot(editor, current, orderedItems, before);
      if (snapshot.states.every((flag, index) => flag === expected[index])) return snapshot;
      if (snapshot.states.some((flag, index) => flag !== previous[index])) break;
    }
  } catch (error) { browser ??= error?.browser; }
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'slide_skip_readback', 'unknown', browser), { reference });
}

async function selectSlideMenuAction(editor, order, id, orderedItems, labels, stage) {
  editor.stage = stage + '_selection';
  if (!order.slideIds.includes(id)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const reference = await selectSlideForMenu(editor, order, id, orderedItems);
  editor.stage = stage + '_menu';
  await openSlideActionMenu(editor, reference);
  // The pane can select multiple thumbnails. The order observation requires
  // a single selected slide and its exact URL even after the menu is open.
  await verifySlideSelection(editor, order, id, reference, orderedItems);
  return { reference, action: await markedSlideMenuItem(editor, labels, reference) };
}

async function deleteBatchSlide(editor, before, id, orderedItems) {
  const { order, properties } = before;
  const { reference, action } = await selectSlideMenuAction(editor, order, id, orderedItems, deleteSlideLabels, 'slide_delete');
  const position = order.slideIds.indexOf(id);
  editor.stage = 'slide_delete_readback';
  let browser;
  try { await editor.click(action); } catch (error) { browser = error?.browser; }
  const expectedOrder = order.slideIds.filter((_, index) => index !== position);
  const expectedProperties = properties.filter((_, index) => index !== position);
  try {
    for (const wait of [0, 250, 750]) {
      if (wait) await delay(wait);
      const current = await readVerifiedSlideOrder(editor, orderedItems);
      if (sameSlideStack(current, order)) continue;
      if (current.total !== expectedOrder.length || current.slideIds.some((slide, index) => slide !== expectedOrder[index])) break;
      editor.stage = 'slide_delete_readback';
      const snapshot = await readSlideBatchSnapshot(editor, current, orderedItems, before);
      // The archive may rename slide parts after deletion. Compare only
      // supported properties matched by the verified surviving native IDs.
      if (isDeepStrictEqual(snapshot.properties, expectedProperties)) return snapshot;
      break;
    }
  } catch (error) { browser ??= error?.browser; }
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'slide_delete_readback', 'unknown', browser), { reference });
}

function duplicatedSlideContent(slide) {
  return { ...slide, elements: slide.elements.map(element => {
    if (element.kind !== 'table') return element;
    // Google assigns a different PPTX shape name to the cloned table.
    // Its alt text, geometry, cells and parent position are still evidence.
    const { name: _pptxName, generatedName: _generatedName, ...content } = element;
    return content;
  }) };
}

async function duplicateBatchSlide(editor, before, id, orderedItems) {
  const { order, copies } = before;
  const { reference, action } = await selectSlideMenuAction(editor, order, id, orderedItems, duplicateSlideLabels, 'slide_duplicate');
  const insertionIndex = order.slideIds.indexOf(id) + 1;
  const expectedCopy = duplicatedSlideContent(copies[insertionIndex - 1]);
  editor.stage = 'slide_duplicate_readback';
  let browser, observedReference;
  try { await editor.click(action); } catch (error) { browser = error?.browser; }
  try {
    for (const wait of [0, 250, 750]) {
      if (wait) await delay(wait);
      const current = await sampleSlideOrderAfterInput(editor, orderedItems);
      if (!current || sameSlideStack(current, order)) continue;
      const objectId = current.slideIds[insertionIndex];
      if (current.total !== order.total + 1 || !objectId || order.slideIds.includes(objectId)
        || order.slideIds.some((previous, index) => previous !== current.slideIds[index < insertionIndex ? index : index + 1])) break;
      // The new native ID is pinned by position in a verified full order.
      // Google can keep the source selected while the new slide is published.
      observedReference = `${editor.url}#slide=id.${objectId}`;
      editor.stage = 'slide_duplicate_readback';
      const snapshot = await readSlideBatchSnapshot(editor, current, orderedItems, before);
      const originals = snapshot.copies.filter((_, index) => index !== insertionIndex);
      if (isDeepStrictEqual(originals, copies)
        && isDeepStrictEqual(duplicatedSlideContent(snapshot.copies[insertionIndex]), expectedCopy)) {
        return { snapshot, result: { objectId, sourceObjectId: id, insertionIndex, url: observedReference, changed: true } };
      }
      break;
    }
  } catch (error) { browser ??= error?.browser; }
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'slide_duplicate_readback', 'unknown', browser),
    { reference: observedReference ?? reference });
}

function moveSlideItem(items, from, to) {
  const [item] = items.splice(from, 1);
  items.splice(to, 0, item);
}

function requireSlideMoveBudget(editor) {
  if (performance.now() >= editor.moveDispatchDeadline) {
    throw new EditorFailure('EDITORS_MOVE_BUDGET_EXHAUSTED', 'slide_move_budget');
  }
}

function planSlideMoves(ids, { slideObjectIds, insertionIndex }) {
  const stage = 'slide_move_plan';
  if (insertionIndex > ids.length) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
  const positions = slideObjectIds.map(id => ids.indexOf(id));
  if (positions.includes(-1)) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage);
  if (positions.some((position, index) => index > 0 && position < positions[index - 1])) {
    throw new EditorFailure('EDITORS_SPEC_INVALID', stage);
  }
  // The insertion index describes a boundary in the original order. Pack
  // slides from the left backwards against it and from the right forwards.
  // Each leg stays on its side of the boundary. This preserves the order of
  // both the selected slides and their neighbors while moving only selected IDs.
  const leftCount = positions.filter(position => position < insertionIndex).length;
  const moves = [];
  function planOne(id, to) {
    const from = ids.indexOf(id);
    const command = from === to ? null : to === 0 ? 'first' : to === ids.length - 1 ? 'last' : to < from ? 'up' : 'down';
    const compound = (command === 'up' || command === 'down') && Math.abs(from - to) > 1;
    moves.push({ id, from, to, command, compound });
    moveSlideItem(ids, from, to);
  }
  for (let index = leftCount - 1; index >= 0; index--) {
    planOne(slideObjectIds[index], insertionIndex - leftCount + index);
  }
  for (let index = leftCount; index < slideObjectIds.length; index++) {
    planOne(slideObjectIds[index], insertionIndex - leftCount + index);
  }
  return { moves, changed: moves.some(move => move.command), position: insertionIndex - leftCount };
}

function movedSlideContent(slide) {
  return { ...slide, elements: slide.elements.map(element => {
    if (!element.generatedName) return element;
    // Reordering a deck changes the two numbers Google writes into an
    // exported object name. Keep the classification so replacing that name
    // with an arbitrary name still fails. All other fields stay in the check.
    const { name: _pptxName, ...content } = element;
    return content;
  }) };
}

async function moveOneSlide(editor, before, { from, to, command }, id, orderedItems, guardBudget) {
  const { order, copies } = before;
  editor.stage = 'slide_move_selection';
  if (order.slideIds[from] !== id) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  const reference = await selectSlideForMenu(editor, order, id, orderedItems);
  editor.stage = 'slide_move_menu';
  const label = await openSlideMove(editor, reference, command);
  // The chosen item must still address the single selected native slide
  // in the original full order after the menu or submenu has opened.
  await verifySlideSelection(editor, order, id, reference, orderedItems);
  const action = await markedSlideMenuItem(editor, [label], reference);
  const expectedOrder = [...order.slideIds], expectedCopies = [...copies];
  moveSlideItem(expectedOrder, from, to);
  moveSlideItem(expectedCopies, from, to);
  const expectedContent = expectedCopies.map(movedSlideContent);
  if (guardBudget) requireSlideMoveBudget(editor);
  editor.stage = 'slide_move_readback';
  let browser;
  try { await editor.click(action); } catch (error) { browser = error?.browser; }
  try {
    let observed = await readReorderedSlideOrder(editor, order, orderedItems);
    for (const freshExport of [false, true]) {
      if (freshExport) observed = await reopenSlideOrder(editor, orderedItems);
      if (!isDeepStrictEqual(observed.slideIds, expectedOrder)) break;
      editor.stage = 'slide_move_readback';
      try {
        const snapshot = await readSlideBatchSnapshot(editor, observed, orderedItems, before);
        if (isDeepStrictEqual(snapshot.copies.map(movedSlideContent), expectedContent)) return snapshot;
        break;
      } catch (error) {
        // The baseline already proved that PPTX is available for this
        // file. Recover one unavailable export via fresh exact read-back
        // without repeating the move or accepting a different projection.
        if (freshExport || error?.code !== 'EDITORS_EXPORT_UNAVAILABLE') throw error;
      }
    }
  } catch (error) { browser ??= error?.browser; }
  // Once the button may have moved the slide, resolve only by read-back.
  throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', 'slide_move_readback', 'unknown', browser), { reference });
}

async function moveBatchSlide(editor, before, { id, from, to, command, compound }, orderedItems, guardBudget) {
  const url = `${editor.url}#slide=id.${id}`;
  const result = { objectId: id, url, position: to, changed: command !== null };
  let position = from, snapshot = before;
  try {
    while (position !== to) {
      if (guardBudget) requireSlideMoveBudget(editor);
      const next = compound ? position + Math.sign(to - position) : to;
      // A verified adjacent move hands its own full observed order and PPTX
      // to the next click. Never continue from a predicted or unknown state.
      snapshot = await moveOneSlide(editor, snapshot, { from: position, to: next, command }, id, orderedItems, guardBudget);
      position = next;
    }
  } catch (error) {
    if (position === from) throw error;
    const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
    throw Object.assign(new EditorFailure(cause.code, cause.stage, cause.outcome === 'unknown' ? 'unknown' : 'partial', cause.browser), {
      reference: cause.reference ?? url, moveProgress: { objectId: id, lastVerifiedPosition: position, targetPosition: to },
    });
  }
  return { snapshot, result };
}

async function moveBatchSlides(editor, snapshot, plan, step, orderedItems, guardBudget) {
  if (plan.moves.length === 1) return moveBatchSlide(editor, snapshot, plan.moves[0], orderedItems, guardBudget);
  let completedMoves = 0;
  let lastVerified;
  for (const move of plan.moves) {
    if (!move.command) continue;
    try {
      const { snapshot: observed, result } = await moveBatchSlide(editor, snapshot, move, orderedItems, guardBudget);
      snapshot = observed;
      lastVerified = { objectId: result.objectId, position: result.position };
      completedMoves++;
    } catch (error) {
      if (!completedMoves) throw error;
      const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
      throw Object.assign(new EditorFailure(cause.code, cause.stage, cause.outcome === 'unknown' ? 'unknown' : 'partial', cause.browser), {
        reference: cause.reference ?? `${editor.url}#slide=id.${move.id}`,
        moveProgress: { completedMoves, lastVerified, ...(cause.moveProgress && { current: cause.moveProgress }) },
      });
    }
  }
  return { snapshot, result: { slideObjectIds: step.slideObjectIds, position: plan.position, changed: plan.changed } };
}

async function createBatchSlide(editor, before, position, orderedItems) {
  const { order, states, layouts } = before;
  // At index zero the API uses the first slide's master. Create directly
  // after that anchor first, so the native toolbar uses the same BLANK.
  const creationPosition = position === 0 ? 1 : position;
  if (!layouts[creationPosition - 1]) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', 'slide_insert_layout');
  const { order: current, slideId } = await insertOneSlide(editor, order, creationPosition, orderedItems,
    layouts[creationPosition - 1].picker);
  const url = `${editor.url}#slide=id.${slideId}`;
  editor.stage = 'slide_insert_layout';
  try {
    let snapshot = await readSlideBatchSnapshot(editor, current, orderedItems, before);
    requireVerifiedBlankSlide(editor, snapshot.layouts, creationPosition);
    // Never move an unverified creation. Check all previous visibility
    // states and require the new slide's default visible state first.
    const expected = [...states];
    expected.splice(creationPosition, 0, false);
    if (snapshot.states.some((flag, index) => flag !== expected[index])) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    if (position === 0) {
      const moved = await moveCreatedSlideFirst(editor, current, slideId, orderedItems);
      editor.stage = 'slide_reorder_readback';
      snapshot = await readSlideBatchSnapshot(editor, moved, orderedItems, before);
      requireVerifiedBlankSlide(editor, snapshot.layouts, 0, 1);
      if (snapshot.states[0] !== false || states.some((flag, index) => flag !== snapshot.states[index + 1])) {
        throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      }
    }
    return { snapshot, result: { objectId: slideId, insertionIndex: position, url, changed: true } };
  } catch (error) {
    // The verified creation may already exist even if no move was sent.
    // Keep its native address and stop the compound step without replay.
    throw Object.assign(new EditorFailure('EDITORS_ACTION_UNKNOWN', error?.stage ?? editor.stage, 'unknown', error?.browser), { reference: url });
  }
}

function planSlideTextReplacement(slides, step) {
  const search = literalUnicodeCasePattern(step.search);
  const exact = step.matchCase ? new RegExp(search.source, 'gu') : null;
  let count = 0, growth = 0;
  const replace = text => {
    if (text === undefined) return text;
    const planned = exact ? planDocumentPatternReplacement(text, exact, step.replacement)
      : planCaselessDocumentReplacement(text, step);
    count += planned.count;
    growth += Math.max(0, Buffer.byteLength(planned.expected) - Buffer.byteLength(text));
    // Replacing a short term across many shapes can allocate much more
    // than reading the deck. Bound the text added by each simulated step.
    if (growth > MAX_TEXT_EXPORT_BYTES) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', 'slide_replace_plan');
    return planned.expected;
  };
  // Match within a shape or table cell. Joining a slide into one string
  // would invent matches across elements and lose their original positions.
  const expected = slides.map(slide => ({
    ...slide,
    elements: slide.elements.map(element => element.text === undefined ? element : { ...element, text: replace(element.text) }),
    tables: slide.tables.map(table => ({
      ...table, rows: table.rows.map(row => row.map(cell => ({ ...cell, text: replace(cell.text) }))),
    })),
  }));
  return { expected, count };
}

async function openSlideFindDialog(editor, matchCase) {
  // Like the Slide menu, the marked Edit menu in Slides can acknowledge
  // its click without opening. Use the visible title in this deck and
  // keep both menu transitions separate from any input or replacement.
  const edit = () => editor.localized(UI.edit, 'menuitem');
  const menu = await edit();
  const language = Number(menu.item.label === UI.edit[1]);
  const command = UI.findReplace[language], option = UI.matchCase[language];
  const find = () => findLocalizedControl(editor, [command], 'menuitem', label => findMenu.test(label));
  const item = await openReadOnlyMenuStage(editor, edit, find, { initial: menu });
  // Wait for the form to mount and reuse the exact checkbox observation.
  // count() checks that setting again alongside both fields and the button.
  const toggle = await openReadOnlyMenuStage(editor, find,
    () => findLocalizedControl(editor, [option], 'checkbox', label => labelledOption(label, option)), { initial: item });
  if (typeof toggle.item.checked !== 'boolean') throw new EditorFailure('EDITORS_FIND_MODE_UNVERIFIED', editor.stage);
  if (toggle.item.checked !== matchCase) await editor.click(toggle);
}

async function applySlideTextReplacement(editor, step, count, changed, readSnapshot, snapshot, expected) {
  editor.stage = 'slide_replace_dialog';
  await openSlideFindDialog(editor, step.matchCase);
  const search = await editor.setField(UI.find, step.search, 'search');
  const replacement = await editor.setField(UI.replacement, step.replacement, 'replacement');
  const current = await editor.count([search, replacement], step.matchCase);
  if (current.count !== count || !changed) {
    await editor.closeFindDialog();
    if (current.count !== count) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    return snapshot;
  }
  const buttons = current.frame.controls.filter(item => item.role === 'button' && UI.replaceAll.includes(item.label));
  if (current.frame.nextControlsOffset !== null || buttons.length !== 1) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  }
  // A lost click reply is followed only by read-back. Another Replace all
  // could also match text from the first replacement.
  try { await editor.click({ frame: current.frame, item: buttons[0] }); }
  catch { /* Reconcile the original dispatch below. */ }
  try {
    await editor.closeFindDialog();
    for (const wait of [0, 250, 750, 1500]) {
      if (wait) await delay(wait);
      const after = await readSnapshot();
      if (!sameSlideStack(after.order, snapshot.order)) break;
      if (isDeepStrictEqual(after.copies, expected)) return after;
      // Only an unchanged export can be lagging behind autosave.
      if (!isDeepStrictEqual(after.copies, snapshot.copies)) break;
    }
    throw new EditorFailure('EDITORS_READBACK_MISMATCH', editor.stage);
  } catch (error) {
    throw new EditorFailure('EDITORS_ACTION_UNKNOWN', editor.stage, 'unknown', error?.browser);
  }
}

async function replacePresentationText(editor, spec, orderedItems) {
  const readSnapshot = async () => {
    const order = await readVerifiedSlideOrder(editor, orderedItems);
    editor.stage = 'slide_replace_readback';
    return readSlideBatchSnapshot(editor, order, orderedItems, { copies: true });
  };
  let snapshot = await readSnapshot();
  const steps = [];
  const replies = [];
  const operations = spec.slideReplacements;
  const batch = { requested: operations.length, verified: 0, steps };
  const stopped = (error, index) => {
    const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
    return Object.assign(new EditorFailure(cause.code, cause.stage ?? editor.stage,
      cause.outcome === 'not_dispatched' && steps.some(step => step.changed) ? 'partial' : cause.outcome, cause.browser),
    { batch: { ...batch, stoppedAt: index + 1, stepOutcome: cause.outcome }, reference: spec.url });
  };
  // Later requests may search for text written by earlier requests.
  let planned = snapshot.copies;
  for (const [index, step] of operations.entries()) {
    editor.stage = 'slide_replace_plan';
    try { planned = planSlideTextReplacement(planned, step).expected; }
    catch (error) { throw stopped(error, index); }
  }
  for (const [index, step] of operations.entries()) {
    try {
      editor.stage = 'slide_replace_plan';
      const { count, expected } = planSlideTextReplacement(snapshot.copies, step);
      const changed = !isDeepStrictEqual(expected, snapshot.copies);
      if (count > 0) {
        snapshot = await applySlideTextReplacement(editor, step, count, changed, readSnapshot, snapshot, expected);
      }
      replies.push({ replaceAllText: { occurrencesChanged: changed ? count : 0 } });
      steps.push({ kind: step.kind, changed });
      batch.verified++;
    } catch (error) {
      throw stopped(error, index);
    }
  }
  return { url: spec.url, presentation_url: spec.url, presentationId: spec.id, outcome: 'verified', replies, batch,
    verification: 'native_slide_order_and_pptx_text_readback' };
}

async function updatePresentationBatch(editor, spec, orderedItems, labelledButton) {
  const order = await readVerifiedSlideOrder(editor, orderedItems);
  const { slideOperations } = spec;
  const hasInsertions = slideOperations.some(step => step.kind === 'createSlide');
  const hasDeletions = slideOperations.some(step => step.kind === 'deleteObject');
  const hasCopies = slideOperations.some(step => step.kind === 'duplicateObject');
  const hasMoves = slideOperations.some(step => step.kind === 'updateSlidesPosition');
  const typedSteps = hasInsertions || hasDeletions || hasCopies || hasMoves;
  const verified = [];
  const batch = { requested: slideOperations.length, verified: 0, [typedSteps ? 'steps' : 'updated']: verified };
  const failure = (cause, index) => Object.assign(new EditorFailure(cause.code, cause.stage,
    verified.some(step => step.changed) && cause.outcome === 'not_dispatched' ? 'partial' : cause.outcome, cause.browser),
  { batch: { ...batch, stoppedAt: index + 1, stepOutcome: cause.outcome,
    ...(cause.moveProgress && { moveProgress: cause.moveProgress }) }, reference: cause.reference });
  const ids = [...order.slideIds];
  const movePlans = new Map();
  const positions = slideOperations.map((step, index) => {
    if (step.kind === 'createSlide') {
      const position = step.insertionIndex ?? ids.length;
      if (!labelledButton) throw failure(new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'slide_insert_plan'), index);
      if (position > ids.length) throw failure(new EditorFailure('EDITORS_RANGE_INVALID', 'slide_insert_plan'), index);
      // A caller cannot address the new slide before Google returns its ID.
      // Its position still shifts later operations in the working order.
      ids.splice(position, 0, null);
      return position;
    }
    if (step.kind === 'updateSlidesPosition') {
      let plan;
      try { plan = planSlideMoves(ids, step); } catch (error) { throw failure(error, index); }
      if (plan.changed && !editor.controlMatchEnabled) {
        throw failure(new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'slide_move_plan'), index);
      }
      movePlans.set(index, plan);
      return null;
    }
    const position = ids.indexOf(step.objectId);
    const deletion = step.kind === 'deleteObject';
    const duplicate = step.kind === 'duplicateObject';
    const stage = deletion ? 'slide_delete_plan' : duplicate ? 'slide_duplicate_plan' : 'slide_skip_plan';
    if (position === -1) throw failure(new EditorFailure('EDITORS_TARGET_UNVERIFIED', stage), index);
    if (deletion) {
      if (ids.length === 1) throw failure(new EditorFailure('EDITORS_UI_UNSUPPORTED', stage), index);
      if (!editor.controlMatchEnabled) throw failure(new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', stage), index);
      ids.splice(position, 1);
    } else if (duplicate) {
      if (!editor.controlMatchEnabled) throw failure(new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', stage), index);
      ids.splice(position + 1, 0, null);
    }
    return position;
  });
  const hasCompoundMoves = [...movePlans.values()].some(plan =>
    plan.moves.some(move => move.compound) || plan.moves.filter(move => move.command).length > 1);
  editor.stage = hasInsertions ? 'slide_insert_layout' : hasMoves ? 'slide_move_plan'
    : hasCopies ? 'slide_duplicate_plan' : hasDeletions ? 'slide_delete_plan' : 'slide_skip_plan';
  let snapshot;
  try { snapshot = await readSlideBatchSnapshot(editor, order, orderedItems,
    { layouts: hasInsertions, properties: hasDeletions, copies: hasCopies || hasMoves }); }
  catch (error) { throw failure(error, 0); }
  const planStates = [...snapshot.states];
  const planLayouts = hasInsertions ? [...snapshot.layouts] : null;
  const pickers = new Map();
  for (const [index, step] of slideOperations.entries()) {
    const position = positions[index];
    if (step.kind === 'createSlide') {
      try { planBlankInsertion(editor, planLayouts, position, index, pickers); }
      catch (error) { throw failure(error, index); }
      planStates.splice(position, 0, false);
    } else if (step.kind === 'deleteObject') {
      planLayouts?.splice(position, 1);
      planStates.splice(position, 1);
    } else if (step.kind === 'duplicateObject') {
      if (planLayouts) planLayouts.splice(position + 1, 0, planLayouts[position]);
      planStates.splice(position + 1, 0, planStates[position]);
    } else if (step.kind === 'updateSlidesPosition') {
      for (const { from, to } of movePlans.get(index).moves) {
        if (planLayouts) moveSlideItem(planLayouts, from, to);
        moveSlideItem(planStates, from, to);
      }
    } else {
      if (planStates[position] !== step.isSkipped && !editor.controlMatchEnabled) {
        throw failure(new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'slide_skip_menu'), index);
      }
      planStates[position] = step.isSkipped;
    }
  }
  snapshot.order = await preflightBlankPickers(editor, order, snapshot.layouts, pickers, orderedItems, failure);
  const firstMove = slideOperations.findIndex((step, index) => step.kind === 'createSlide' && positions[index] === 0);
  if (firstMove !== -1) {
    try { snapshot.order = await preflightSlideMoveFirst(editor, snapshot.order, orderedItems); }
    catch (error) { throw failure(error, firstMove); }
  }
  for (const [index, step] of slideOperations.entries()) {
    const position = positions[index];
    try {
      const movePlan = movePlans.get(index);
      // Compound movements guard each click. Keep the same remaining
      // budget before starting a sibling operation that would change data.
      if (hasCompoundMoves && !movePlan
        && (step.kind !== 'updateSlideProperties' || snapshot.states[position] !== step.isSkipped)) requireSlideMoveBudget(editor);
      let result;
      if (step.kind === 'createSlide') {
        ({ snapshot, result } = await createBatchSlide(editor, snapshot, position, orderedItems));
      } else if (step.kind === 'deleteObject') {
        snapshot = await deleteBatchSlide(editor, snapshot, step.objectId, orderedItems);
        result = { objectId: step.objectId, changed: true };
      } else if (step.kind === 'duplicateObject') {
        ({ snapshot, result } = await duplicateBatchSlide(editor, snapshot, step.objectId, orderedItems));
      } else if (step.kind === 'updateSlidesPosition') {
        ({ snapshot, result } = await moveBatchSlides(editor, snapshot, movePlan, step, orderedItems, hasCompoundMoves));
      } else {
        const { objectId, isSkipped } = step;
        const changed = snapshot.states[position] !== isSkipped;
        if (changed) snapshot = await changeSlideVisibility(editor, snapshot, position, isSkipped, orderedItems);
        result = { objectId, url: `${spec.url}#slide=id.${objectId}`, isSkipped, changed };
      }
      verified.push(typedSteps ? { kind: step.kind, ...result } : result);
      batch.verified++;
    } catch (error) {
      const cause = error instanceof EditorFailure ? error : new EditorFailure('EDITORS_RUNTIME_FAILED', editor.stage);
      throw failure(cause, index);
    }
  }
  return { url: spec.url, outcome: 'verified', verification: hasMoves ? 'native_slide_order_and_pptx_object_projection'
    : hasCopies ? 'native_slide_order_and_pptx_copy_projection'
    : hasDeletions ? 'native_slide_order_and_pptx_remaining_slide_properties' : hasInsertions
    ? 'native_slide_order_and_pptx_blank_layout_and_skip_states' : 'native_slide_order_and_pptx_skip_states', batch };
}

function confirmedPresentationTitle(editor, opened, { optional = false } = {}) {
  const title = visibleEditorTitle(opened.title, 'presentation');
  // The host title is the rendered editor caption. A missing product
  // suffix or a caption at the host's character cap cannot establish it.
  if (!title || title === opened.title || opened.title.length >= 240) {
    if (optional) return null;
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  return title;
}

async function readConnectorPresentation(editor, spec, opened, orderedItems, filmstripScroll) {
  const selected = new Set(spec.presentationFields);
  const result = {};
  if (selected.has('presentationId')) result.presentationId = spec.id;
  if (selected.has('title')) result.title = confirmedPresentationTitle(editor, opened);
  const includePageSize = spec.presentationFields.some(field => field.startsWith('pageSize.'));
  const includeSkipStates = selected.has('slides.slideProperties.isSkipped');
  const includeBackground = spec.presentationFields.some(field => field.startsWith(presentationBackgroundPath + '.'));
  const requireArchive = includePageSize || includeSkipStates || includeBackground;
  const { order, archive: verified } = spec.includeSlideIds
    ? await readPresentationSnapshot(editor, { orderedItems, filmstripScroll, requireArchive }) : {};
  let skipStates, properties;
  if (requireArchive) {
    editor.stage = 'document_read';
    const archive = verified ?? await officeExport(editor, 'pptx');
    if (includePageSize) {
      const size = exportedPresentationPageSize(archive);
      if (!size) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
      const projected = {};
      for (const [dimension, value] of Object.entries(size)) {
        const units = Object.entries(value).filter(([field]) => selected.has(`pageSize.${dimension}.${field}`));
        if (units.length) projected[dimension] = Object.fromEntries(units);
      }
      result.pageSize = projected;
    }
    if (includeBackground) properties = exportedSlidePropertiesInOrder(archive, order.total, { ownBackground: true });
    if (includeSkipStates) {
      skipStates = properties?.map(slide => slide.isSkipped) ?? exportedSlideSkipStates(archive, order.total);
      if (skipStates.includes(null)) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
  }
  if (order) {
    function* slides() {
      for (let index = spec.offset ?? 0; index < order.total; index++) {
        const pageBackgroundFill = projectConnectorSlideBackground(properties?.[index].background, selected, editor.stage);
        yield {
          ...(selected.has('slides.objectId') && { objectId: order.slideIds[index] }),
          ...(selected.has('slides.pageType') && { pageType: 'SLIDE' }),
          ...(skipStates && { slideProperties: { isSkipped: skipStates[index] } }),
          ...(pageBackgroundFill && { pageProperties: { pageBackgroundFill } }),
        };
      }
    }
    const { items, nextOffset } = pageExport(slides());
    result.slides = items;
    if (nextOffset !== null) result.nextOffset = (spec.offset ?? 0) + nextOffset;
  }
  return result;
}

function projectConnectorSlideBackground(background, selected, stage) {
  if (!background) return undefined;
  const result = {};
  const wants = field => selected.has(`${presentationBackgroundPath}.${field}`);
  if (wants('propertyState')) result.propertyState = background.kind === 'none' ? 'NOT_RENDERED' : 'RENDERED';
  // A directly declared picture is a separate fill type. It proves the
  // solid-fill branch is absent, even when the mask selects its channels.
  if (background.kind === 'none' || background.kind === 'picture') {
    return Object.keys(result).length ? result : undefined;
  }
  const wantsSolidFill = [...selected].some(field => field.startsWith(`${presentationBackgroundPath}.solidFill.`));
  // An explicitly declared solid color proves that the page has a fill.
  // Color conversion is only needed for solidFill leaves.
  if (!wantsSolidFill && background.kind === 'solid' && background.baseColor) return result;
  if (background.kind !== 'solid' || background.opacity === undefined) {
    throw new EditorFailure('EDITORS_UI_UNSUPPORTED', stage);
  }
  // The PPTX reader only attests opacity for direct sRGB, with at most one
  // absolute alpha. Use the same evidence for the color and alpha leaves.
  const solidFill = {};
  const rgbColor = {};
  for (const [index, channel] of ['red', 'green', 'blue'].entries()) {
    if (wants(`solidFill.color.rgbColor.${channel}`)) {
      rgbColor[channel] = parseInt(background.baseColor.rgb.slice(1 + index * 2, 3 + index * 2), 16) / 255;
    }
  }
  if (Object.keys(rgbColor).length) solidFill.color = { rgbColor };
  if (wants('solidFill.alpha')) solidFill.alpha = background.opacity;
  if (Object.keys(solidFill).length) result.solidFill = solidFill;
  return result;
}

function pagePresentationTableCells(items, slideIds, { offset = 0, cellOffset }, stage) {
  const page = createExportPage();
  const tables = page.result.items;
  let index = 0;
  for (const { cells, ...table } of items) {
    const tableOffset = index++;
    if (tableOffset < offset) continue;
    const start = tableOffset === offset ? cellOffset ?? 0 : 0;
    if (start && start >= cells.length) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
    // The verified filmstrip identifies the containing slide. Preserve
    // physical coordinates and grid size even when a table spans responses.
    const item = { ...table, slideObjectId: slideIds[table.slideNumber - 1],
      ...(start && { cellOffset: start }), cells: start ? cells.slice(start) : cells };
    if (!tables.length && Buffer.byteLength(JSON.stringify(item)) + 3 > exportPageBytes) {
      // Split only a table that cannot fit on an empty page. Smaller tables
      // retain the existing whole-table cursor and response shape.
      const fragment = { ...item, cellOffset: start, cells: [] };
      let bytes = Buffer.byteLength(JSON.stringify([fragment])) + 1;
      for (const cell of item.cells) {
        bytes += Buffer.byteLength(JSON.stringify(cell)) + (fragment.cells.length ? 1 : 0);
        if (bytes > exportPageBytes) break;
        fragment.cells.push(cell);
      }
      if (!fragment.cells.length) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', stage);
      return { tables: [fragment], nextOffset: tableOffset, nextCellOffset: start + fragment.cells.length };
    }
    if (!page.append(item)) return { tables, nextOffset: tableOffset };
  }
  if (cellOffset !== undefined && index <= offset) throw new EditorFailure('EDITORS_RANGE_INVALID', stage);
  return { tables, nextOffset: null };
}

async function readPresentationStructure(editor, spec, orderedItems, filmstripScroll, opened) {
  const outline = spec.view === 'deckOutline';
  const flatTables = spec.view === 'table-cells';
  const deckTitle = outline || flatTables || spec.view === 'text' || spec.view === 'pages' && spec.slideId === undefined
    ? confirmedPresentationTitle(editor, opened, { optional: outline || flatTables }) : undefined;
  const representation = { representation: 'pptx_export',
    ...(['elements', 'tables', 'page', 'pages'].includes(spec.view) && { coordinateUnit: 'emu' }) };
  const resultPage = (archive, items) => ({
    ...representation,
    ...pageExport(items, spec.offset),
    // Both the page size and its selected slide records come from the same
    // verified browser snapshot, including when native slide IDs were requested.
    ...(spec.includePageSize && { pageSize: exportedPresentationPageSize(archive) }),
  });
  const useSlideIds = spec.slideId !== undefined || spec.includeSlideIds === true;
  const { order, archive } = useSlideIds
    ? await readPresentationSnapshot(editor, { orderedItems, filmstripScroll, requireArchive: true })
    : { archive: await officeExport(editor, 'pptx') };
  if (!useSlideIds && spec.view !== 'text') {
    return resultPage(archive, exportedPresentationStructure(archive, spec.slide, spec.view));
  }
  const slideIds = order?.slideIds;
  if (spec.slideId !== undefined && order.selectedId !== spec.slideId) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
  const position = spec.slideId === undefined ? spec.slide : slideIds.indexOf(order.selectedId) + 1;
  if (spec.view === 'page' || spec.view === 'pages') {
    const { pageSize, pageAt } = exportedPresentationPages(archive, order.total);
    function page(position) {
      const objectId = slideIds[position - 1];
      const { isSkipped, background, elements } = pageAt(position, { includeTables: spec.view === 'pages' });
      // Only a slide has a native ID. Geometry, table contents and group
      // references are scoped to this PPTX. Keep the background's source
      // explicit so a master fill cannot be mistaken for a slide override.
      return { objectId, pageType: 'SLIDE', url: `${spec.url}#slide=id.${objectId}`, slide: position,
        ...(isSkipped !== null && { slideProperties: { isSkipped } }), exportedBackground: background, elements };
    }
    if (spec.slideId !== undefined) {
      const { elements, ...slide } = page(position);
      const { items, nextOffset } = pageExport(elements, spec.offset);
      return { ...representation, ...slide, pageSize, nextOffset,
        ...(spec.view === 'page' ? { items } : { pageElements: items }) };
    }
    // Deck offsets count complete slides. For a single slide they count
    // elements, so an oversized deck page can be read by its native ID.
    function* pages() {
      for (let index = spec.offset ?? 0; index < order.total; index++) {
        const { elements, ...slide } = page(index + 1);
        yield { ...slide, pageElements: [...elements] };
      }
    }
    const { items: slides, nextOffset } = pageExport(pages());
    return { ...representation, presentationId: spec.id, presentation_url: spec.url, title: deckTitle, pageSize, slides,
      nextOffset: nextOffset === null ? null : (spec.offset ?? 0) + nextOffset };
  }
  const items = exportedPresentationStructure(archive, position, spec.view, order?.total);
  if (flatTables) {
    return { ...representation, presentationId: spec.id, presentation_url: spec.url, title: deckTitle,
      ...pagePresentationTableCells(items, slideIds, spec, editor.stage) };
  }
  if (outline || spec.view === 'text') {
    // The archive attests slide positions. Only a verified native strip
    // can add object IDs. An oversized slide can still appear in the outline,
    // while the text command must return its full text or an explicit error.
    const page = createExportPage(spec.offset);
    for (const { slide, ...content } of items) {
      const objectId = slideIds?.[slide - 1];
      const entry = { slideNumber: slide, ...content, ...(objectId && { objectId }) };
      if (outline) entry.url = `${spec.url}#slide=id.${objectId}`;
      if (!page.append(entry, { optionalText: outline })) break;
    }
    const { items: slides, nextOffset } = page.result;
    return { ...representation, presentationId: spec.id, presentation_url: spec.url, title: deckTitle, slides, nextOffset };
  }
  function* withGoogleIds() {
    for (const item of items) {
      const slideId = slideIds[item.slide - 1];
      yield { ...item, slideId, url: `${spec.url}#slide=id.${slideId}` };
    }
  }
  return resultPage(archive, withGoogleIds());
}

const sheetGridMenus = [
  { data: 'Data', range: 'Sort range', advanced: 'Advanced range sorting options', search: 'range', cancel: 'Cancel',
    heading: /^Sort range from A1 to ([A-Z]{1,3}[1-9]\d{0,7})$/u },
  { data: 'Данные', range: 'Сортировать диапазон', advanced: 'Расширенные настройки сортировки диапазонов', search: 'диапазон',
    cancel: 'Отмена', heading: /^Сортировка диапазона A1 [–-] ([A-Z]{1,3}[1-9]\d{0,7})$/u },
];

function gridMenuLabel(label) {
  // Chromium exposes an extra space around each underlined accelerator.
  // Compare the entire normalized menu label so actual sort actions never
  // qualify as the submenu or its read-only dialog opener.
  return label.replace(/\s*[►▸›]$/u, '').replace(/\s*\([A-ZА-Я]\)$/u, '').replace(/\s+/gu, '');
}

async function waitForGridFrame(editor, args, match) {
  const until = performance.now() + 2_500;
  do {
    const frame = await editor.observe(args);
    if (frame.scanLimited || frame.nextControlsOffset !== null) return null;
    const value = match(frame);
    if (value) return { frame, value };
    // The menu and dialog animate from zero opacity. Reobserve the same tab
    // rather than repeating the previous click while it is still appearing.
    await delay(120);
  } while (performance.now() < until);
  return null;
}

async function readSheetGridDimensions(editor, address, usedRange) {
  editor.stage = 'workbook_grid_dimensions';
  await editor.click(address);
  await editor.call('key', { frameId: (await editor.observe()).frameId, key: 'Escape' });

  // With no used range in the export, Google selects the full grid on the
  // first shortcut. A second press there clears the selection back to A1.
  // On a populated sheet the first press may select only the data region.
  // The dialog and the name box below still have to agree on the full grid.
  const key = editor.platform === 'darwin' ? 'Meta+A' : 'Control+A';
  const presses = usedRange === null ? 1 : 2;
  for (let count = 0; count < presses; count++) {
    await editor.call('key', { frameId: (await editor.observe()).frameId, key });
  }
  const data = await editor.localized(sheetGridMenus.map(menu => menu.data), 'menuitem', true);
  if (!data.item) return null;
  const ui = sheetGridMenus.find(menu => menu.data === data.item.label);
  await editor.click(data);
  const menuItem = label => waitForGridFrame(editor, { controlQuery: ui.search }, frame => {
    const expected = gridMenuLabel(label);
    const matching = frame.controls.filter(item => item.role === 'menuitem' && gridMenuLabel(item.label) === expected);
    if (matching.length > 1) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    return matching[0];
  });
  const dismiss = async () => editor.call('key', { frameId: (await editor.observe()).frameId, key: 'Escape' });
  const range = await menuItem(ui.range);
  if (!range) { await dismiss(); return null; }
  await editor.click({ frame: range.frame, item: range.value });
  const advanced = await menuItem(ui.advanced);
  if (!advanced) { await dismiss(); return null; }
  await editor.click({ frame: advanced.frame, item: advanced.value });

  const caption = frame => (frame.text ?? '').split('\n').flatMap(line => ui.heading.exec(line)?.slice(1) ?? []);
  const cancel = frame => frame.controls.filter(item => item.role === 'button' && item.label === ui.cancel);
  const dialog = await waitForGridFrame(editor, { controlQuery: ui.cancel }, frame => {
    const limits = caption(frame);
    const buttons = cancel(frame);
    return frame.nextOffset === null && limits.length === 1 && buttons.length === 1
      ? { cell: limits[0], button: buttons[0] } : null;
  });
  if (!dialog) { await dismiss(); return null; }
  await editor.click({ frame: dialog.frame, item: dialog.value.button });
  const { endRow: rowCount, endColumn: columnCount } = parseRange(dialog.value.cell);
  const check = { id: 'sheet_full_row_selection', label: UI.sheetNameBox[0], match: 'equals', values: [`1:${rowCount}`] };
  const closed = await waitForGridFrame(editor, { controlQuery: ui.cancel, checks: [check] }, frame => {
    if (caption(frame).length || cancel(frame).length) return null;
    return frame.fieldChecks?.find(result => result.id === check.id && ['matches', 'different'].includes(result.state));
  });
  if (closed?.value.state !== 'matches') return null;
  if (usedRange) {
    const used = parseRange(usedRange, { maximumCells: Infinity });
    if (used.endRow > rowCount || used.endColumn > columnCount) return null;
  }
  return { rowCount, columnCount };
}

function connectorWorkbookSheet(archive, sheet, { chartsOnly, includeRules }) {
  const { name: title, index, state, chartSheet, frozenRows, frozenColumns, usedRange, mergedRanges, gid, url, nativeGrid } = sheet;
  const properties = {
    title, index, hidden: state !== 'visible', ...(gid !== undefined && { sheetId: Number(gid) }),
    ...(!chartSheet && { gridProperties: { frozenRowCount: frozenRows, frozenColumnCount: frozenColumns, ...nativeGrid } }),
  };
  // Drawing IDs belong to this XLSX. Native sheet IDs come exclusively
  // from the selected tab's verified browser reference.
  const charts = Array.from(exportedWorkbookCharts(archive, title, { summaryOnly: chartsOnly }),
    ({ sheet: _sheet, sheetIndex: _index, ...chart }) => chart);
  if (chartsOnly) return { properties, charts };
  return {
    properties, charts, ...(url && { url }), ...(chartSheet ? { chartSheet } : { usedRange, mergedRanges }),
    ...(includeRules && { conditionalFormats: Array.from(exportedWorkbookFormatRules(archive, title),
      ({ sheet: _sheet, sheetIndex: _index, ...rule }) => rule) }),
  };
}

async function readWorkbookSheetReferences(editor, spec, archive, opened) {
  const sheets = [...exportedWorkbookMetadata(archive)];
  const offset = spec.offset ?? 0;
  // Selecting each tab uses several browser observations. Keep the default
  // page short while preserving the structural reader's existing offset.
  const targets = sheets.slice(offset, offset + (spec.limit ?? 8));
  const visible = sheets.filter(sheet => sheet.state === 'visible');
  const labels = visible.map(sheet => displayText(sheet.name));
  if (spec.includeSheetIds && targets.some(sheet => sheet.state === 'visible') && new Set(labels).size !== labels.length) {
    throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
  }
  const originalUrl = editor.url;
  const originalNavigation = editor.navigationUrl;
  const gids = new Set();
  const items = [];
  const connector = spec.connectorWorkbookMetadata;
  let changedTab = false;
  let changedSelection = false;
  editor.stage = 'workbook_sheet_references';
  for (const sheet of targets) {
    // Hidden sheets still appear in the export. Unhiding to discover a gid
    // changes the workbook, so keep their metadata without a native link.
    // An explicit metadata-only request can use the same projection without
    // visiting tabs. Neither native grid sizes nor gids come from XLSX.
    if (!spec.includeSheetIds || sheet.state !== 'visible') { items.push(sheet); continue; }
    editor.requireActiveSheet();
    const before = editor.url;
    if (visible.length > 1) await selectSheetForRead(editor, displayText(sheet.name), () => sheets);
    changedTab ||= editor.url !== before;
    const url = editorLink(editor.url, 'spreadsheets').url;
    const gid = new URLSearchParams(new URL(url).hash.slice(1)).get('gid');
    if (gid === null) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    if (gids.has(gid)) throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    gids.add(gid);
    const address = connector && !connector.chartsOnly && !sheet.chartSheet
      ? await editor.control(UI.sheetNameBox, 'textbox', UI.sheetNameBox[0], undefined, true) : null;
    if (address?.item) changedSelection = true;
    const nativeGrid = address?.item ? await readSheetGridDimensions(editor, address, sheet.usedRange) : null;
    items.push({ ...sheet, gid, url, ...(nativeGrid && { nativeGrid }) });
  }
  if (changedTab) {
    // Renames, reorder or visibility changes during navigation can otherwise
    // mix different workbook snapshots in one page of sheet references.
    const after = exportedWorkbookTabOrder(await officeExport(editor, 'xlsx'));
    if (after.length !== sheets.length || after.some((tab, index) => tab.name !== sheets[index].name
        || tab.state !== sheets[index].state || tab.chartSheet !== sheets[index].chartSheet)) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
  }
  if (editor.url !== originalUrl || changedSelection) {
    // Reopen the original gid and retain any resource key in the navigation
    // route. For a bare link the first observation established its active gid.
    const original = new URL(originalNavigation ?? originalUrl);
    const selector = new URLSearchParams(original.hash.slice(1));
    selector.set('gid', new URLSearchParams(new URL(originalUrl).hash.slice(1)).get('gid'));
    original.hash = selector.toString();
    editor.url = originalUrl;
    editor.navigationUrl = original.href;
    await editor.reopen();
  }
  const page = pageExport(connector ? items.map(sheet => connectorWorkbookSheet(archive, sheet, connector)) : items);
  const next = offset + (page.nextOffset ?? items.length);
  const nextOffset = next < sheets.length ? next : null;
  if (!connector) return { representation: 'xlsx_export', items: page.items, nextOffset };
  const book = new URL(originalUrl);
  const title = visibleEditorTitle(opened.title, 'spreadsheets');
  return { representation: 'xlsx_export', spreadsheetId: spec.id, spreadsheetUrl: book.origin + book.pathname,
    ...(title && { properties: { title } }), sheets: page.items, nextOffset };
}

function documentTabEvidence(editor, scope) {
  const address = new URL(editor.url);
  // The active tab anchors a full export. Its ID would mislabel the result.
  if (scope === 'all') return { documentTabScope: scope, url: address.origin + address.pathname };
  const tabId = address.searchParams.get('tab');
  // editor.url comes from the live document verification, including
  // read-back after the download. Bare URLs do not imply a tab ID.
  return tabId === null ? {} : { tabId, url: editor.url };
}

async function documentTabOrder(editor) {
  editor.stage = 'document_tab_inventory';
  const initial = await editor.observe();
  const notice = initial.text?.split('\n').some(line => [
    'This document has content in multiple tabs', 'В этом документе есть содержимое на нескольких вкладках.',
  ].includes(line));
  if (notice) {
    // The first-open notice makes the tree aria-hidden even when the sidebar
    // is painted. Dismiss its marked native button once before surveying it.
    const frame = await editor.observe({ controlMatch: { role: 'button', className: 'appsElementsCalloutCloseButtonIcon',
      labels: ['Close', 'Закрыть'] } });
    if (frame.scanLimited || frame.nextControlsOffset !== null || frame.controls.length !== 1) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    await editor.click({ frame, item: frame.controls[0] });
  }
  if (notice || !initial.controls.some(item => item.role === 'button' && UI.hideDocumentTabs.includes(item.label))) {
    // The sidebar can already be visible without a matching Hide button.
    // Open it only if Docs offers Show. The signed tree below proves the
    // complete order, even when neither toggle is exposed as a button.
    const show = await editor.localized(UI.showDocumentTabs, 'button', true, notice ? undefined : initial);
    if (show.item) await editor.click(show);
  }
  const { orderedItems: order, scanLimited, nextOffset } = await editor.observe({ readOrderedItems: true, offset: 0 });
  const current = documentTabEvidence(editor);
  const { tabId } = current;
  // Google Docs allows at most 100 tabs, which fit in one signed ordered
  // frame. A collapsed subtree or a different selection cannot prove scope.
  if (!tabId || !order || scanLimited || nextOffset !== null || order.offset !== 0 || !order.total
    || order.total !== order.ids.length || `t.${order.selectedId}` !== tabId) {
    // The verified address can still anchor a manual sidebar inspection.
    // Keep the all-tabs request failed and withhold the hint if the tree
    // contradicts the address. Navigation-only sharing keys stay private.
    const failure = new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    if (tabId && (!order || `t.${order.selectedId}` === tabId)) {
      failure.reference = { ...current, documentTabScope: 'current' };
    }
    throw failure;
  }
  return order;
}

async function onlyDocumentTab(editor) {
  const stage = editor.stage;
  try {
    const order = await documentTabOrder(editor);
    return order.total === 1 && order.ids[0] === order.selectedId;
  } catch (error) {
    // A closed/partial tree does not establish one tab. Preserve target,
    // access and session failures in their original diagnostic form.
    if (error.code === 'EDITORS_UI_UNSUPPORTED') return false;
    throw error;
  } finally { editor.stage = stage; }
}

async function visitDocumentTabs(editor, order, visit) {
  const original = editor.url;
  const { url } = documentTabEvidence(editor, 'all');
  const navigation = new URL(editor.navigationUrl ?? original);
  const select = async tabId => {
    if (documentTabEvidence(editor).tabId === tabId) return;
    // The target ID came from the visible native tree. Reuse Google's
    // ordinary tab link and keep any sharing key in navigation only.
    const target = bindDocumentTab({ url, navigationUrl: navigation.href }, tabId);
    editor.stage = 'document_tab_navigation';
    editor.url = target.url;
    editor.navigationUrl = target.navigationUrl;
    await editor.reopen();
  };
  for (const id of order.ids) {
    await select(`t.${id}`);
    editor.stage = 'document_read';
    if (await visit(documentTabEvidence(editor)) === false) break;
  }
  await select(`t.${order.selectedId}`);
  const after = await documentTabOrder(editor);
  if (after.orderSha256 !== order.orderSha256 || after.selectedId !== order.selectedId || !isDeepStrictEqual(after.ids, order.ids)) {
    throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
  }
}

function plainDocumentBody(editor, paragraphs, exportedText) {
  const text = exportedText.replaceAll('\r\n', '\n');
  const docxText = paragraphs.join('\n');
  if (text !== docxText && text !== docxText + '\n') throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  // Docs has a final paragraph terminator even when TXT omits it.
  return docxText + '\n';
}

async function verifiedDocumentIndexBody(editor, archive, { requiredPrefixEnd } = {}) {
  // A list label or expanded tab in the TXT changes its length. Return
  // native coordinates only when the exact tab's two projections agree
  // on the actual text, including tabs and paragraph terminators.
  const { paragraphs: layout, complete } = exportedDocumentParagraphPrefix(archive, { readBodyIndices: true });
  if (!layout.length) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  const paragraphs = layout.map(paragraph => paragraph.text);
  if (!complete) {
    const body = paragraphs.join('\n') + '\n';
    // The requested occurrence or position must fit in complete paragraphs
    // before the unknown block. A miss cannot establish absence in this tab.
    const end = requiredPrefixEnd?.(body);
    if (end === undefined) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    const prefix = body.slice(0, end);
    const exportedText = (await exportDocumentText(editor)).replaceAll('\r\n', '\n');
    if (!exportedText.startsWith(prefix)) throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    return { layout, paragraphs, body: prefix };
  }
  return { layout, paragraphs, body: plainDocumentBody(editor, paragraphs, await exportDocumentText(editor)) };
}

async function verifyNativeDocsForParagraphStyles(editor) {
  const spec = driveMetadataSpec(editorLink(editor.navigationUrl ?? editor.url, 'document'));
  const viewer = new Editor(editor.perform, spec, editor.platform);
  viewer.sessionId = editor.sessionId;
  const { properties } = await openDriveMetadata(viewer);
  // A Word original can open in the same editor. Its built-in definitions
  // cannot establish a named style from a native Google document.
  if (nativeDriveMimeByType.get(properties.typeDisplay) !== 'application/vnd.google-apps.document') {
    throw new EditorFailure('EDITORS_TARGET_INVALID', 'document_native_type');
  }
  await editor.reopen();
}

async function readDocumentMode(editor) {
  editor.stage = 'document_mode';
  const labels = ['View', 'Вид'];
  const zoom = /^(?:Zoom|Масштаб)(?: [►▸›])?$/u;
  const textWidth = /^(?:Text width|Ширина текста)(?: [►▸›])?$/u;
  const hasMenu = frame => frame.controls.some(item => item.role === 'menuitem' && zoom.test(item.label));
  const initial = await editor.observe();
  const open = !hasMenu(initial);
  let menu = initial;
  if (open) {
    const { frame, item } = await editor.localized(labels, 'menuitem', false, initial);
    const clicked = await editor.perform('click', { frameId: frame.frameId, x: item.x, y: item.y });
    if (clicked?.state === 'error' && clicked.reason === 'stale_frame') {
      // The menu might already have opened. Sample the pinned tab and
      // never click View twice in response to a lost acknowledgement.
      editor.pinSession(clicked);
      menu = await editor.observe();
    } else {
      menu = editor.verifyTarget(editor.acceptReady('click', clicked));
      if (!hasMenu(menu)) menu = await editor.observe();
    }
  }
  if (!hasMenu(menu)) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
  try {
    if (menu.scanLimited || menu.nextOffset !== null || menu.nextControlsOffset !== null) {
      throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    }
    // Print layout is a checkbox. Some read-only editors expose its text
    // but no control. Require the exact adjacent View option as evidence.
    // Neither the checkbox setting nor the whitespace on canvas is a mode.
    const items = (menu.text ?? '').split('\n').map(displayText);
    const pageOption = items.filter((line, index) =>
      (line === 'Show print layout' && items[index + 1] === 'Show non-printing characters')
      || (line === 'Показать предпросмотр' && items[index + 1] === 'Показывать непечатаемые символы'));
    const widthOption = menu.controls.filter(item => item.role === 'menuitem' && textWidth.test(item.label));
    if (pageOption.length + widthOption.length !== 1) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    return { documentFormat: { documentMode: widthOption.length ? 'PAGELESS' : 'PAGES' } };
  } finally {
    if (open) editor.verifyTarget(await editor.call('key', { frameId: menu.frameId, key: 'Escape' }));
  }
}

async function projectDocumentBody(editor, fields, paragraphStyleFields) {
  editor.stage = 'document_body';
  const archive = await officeExport(editor, 'docx');
  const { layout } = await verifiedDocumentIndexBody(editor, archive);
  const paragraphStyle = paragraphStyleFields && exportedDocumentParagraphStyleReader(archive, paragraphStyleFields);
  const selected = new Set(fields);
  const bounds = (prefix, startIndex, endIndex) => ({
    ...(startIndex !== undefined && selected.has(prefix + '.startIndex') && { startIndex }),
    ...(selected.has(prefix + '.endIndex') && { endIndex }),
  });
  // The initial section occupies index 0 and omits its default startIndex.
  const content = [bounds('content', undefined, 1)];
  const elementsPath = 'content.paragraph.elements';
  const wantsElements = fields.some(field => field.startsWith(elementsPath + '.'));
  let startIndex = 1, bytes = 2 + Buffer.byteLength(JSON.stringify(content[0]));
  for (const paragraph of layout) {
    const text = paragraph.text + '\n';
    const endIndex = startIndex + text.length;
    const element = bounds('content', startIndex, endIndex);
    if (paragraphStyle) element.paragraph = { paragraphStyle: paragraphStyle(paragraph.properties) };
    if (wantsElements) {
      const [run] = paragraph.chunks;
      // DOCX can place run boundaries differently from Google. Only one
      // homogeneous span with the same paragraph mark properties establishes
      // a single text run, including its terminating newline. A link can
      // split the native run even when the exported direct properties match.
      if (paragraph.hasHyperlink || paragraph.chunks.length > 1
        || run && run.properties !== exportedParagraphMarkStyle(paragraph.properties).properties) {
        throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
      }
      element.paragraph = { ...element.paragraph, elements: [{
        ...bounds(elementsPath, startIndex, endIndex),
        ...(selected.has(elementsPath + '.textRun.content') && { textRun: { content: text } }),
      }] };
    }
    bytes += Buffer.byteLength(JSON.stringify(element)) + 1;
    if (bytes > 14_000) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
    content.push(element);
    startIndex = endIndex;
  }
  return { content };
}

function* nativeDocumentParagraphs(paragraphs, indexWithin) {
  // The initial section occupies index 0. A paragraph's newline belongs
  // to that paragraph, even when it contains no characters before it.
  let startIndex = 1;
  for (const [index, paragraph] of paragraphs.entries()) {
    const endIndex = startIndex + paragraph.length + 1;
    if (indexWithin === undefined || indexWithin < endIndex) {
      yield { kind: 'paragraph', paragraph: index + 1, text: paragraph, startIndex, endIndex };
      if (indexWithin !== undefined) return;
    }
    startIndex = endIndex;
  }
}

function* nativeDocumentMatches(body, search) {
  let index = body.indexOf(search);
  while (index >= 0) {
    // The leading section occupies index 0. JS offsets and lengths already
    // count UTF-16 code units, including both halves of a supplementary glyph.
    yield { startIndex: index + 1, endIndex: index + 1 + search.length };
    index = body.indexOf(search, index + search.length);
  }
}

function projectDocumentRange(spec, evidence, page) {
  const result = { representation: 'docx_export', offsetUnit: 'utf16_google_docs_body', ...evidence, ...page };
  if (!spec.connectorRange) return result;
  result.documentId = spec.id;
  result.document_url = evidence.url;
  // A continuation is a slice of the browser's inventory. Its first row
  // cannot establish the first occurrence or uniqueness across tabs.
  if (spec.offset) return result;
  const [first] = page.items;
  if (!first) return { ...result, resolvedRange: null };
  // Search is ordered (or filtered by instance). A numeric index, however,
  // restarts in each tab. Preserve all candidates for explicit selection
  // instead of passing an arbitrary tab to the next edit.
  if (!spec.nativeIndices && (page.items.length > 1 || page.nextOffset !== null)) return result;
  const { startIndex, endIndex } = first;
  result.resolvedRange = { tabId: first.tabId ?? evidence.tabId, startIndex, endIndex };
  // The range covers the terminating LF even for an empty paragraph.
  // matchedText is optional. Do not duplicate long text at the expense
  // of verified coordinates or pagination.
  if (spec.nativeIndices || first.text !== undefined) {
    result.resolvedRange.matchedText = spec.nativeIndices ? spec.search : first.text + '\n';
    if (Buffer.byteLength(JSON.stringify(result)) > exportPageBytes) delete result.resolvedRange.matchedText;
  }
  return result;
}

async function readNativeDocumentIndices(editor, spec, opened) {
  const page = createExportPage(spec.offset);
  let occurrences = 0, foundParagraph = false;
  let requiredPrefixEnd;
  if (spec.index_within !== undefined) {
    requiredPrefixEnd = body => {
      // The requested native index is one-based. Search from that exact
      // character, including a paragraph terminator when it is the target.
      // Every later block starts beyond this half-open paragraph range.
      const newline = body.indexOf('\n', spec.index_within - 1);
      if (newline !== -1) return newline + 1;
    };
  } else if (spec.nativeIndices && spec.instance !== undefined && !spec.offset) {
    requiredPrefixEnd = body => {
      let remaining = spec.instance - occurrences;
      for (const { endIndex } of nativeDocumentMatches(body, spec.search)) {
        // Verify through the end of the matched paragraph. Text and extra
        // blank lines beyond this boundary cannot change the returned range.
        if (--remaining === 0) return body.indexOf('\n', endIndex - 2) + 1;
      }
    };
  }
  const readTab = async evidence => {
    const archive = await officeExport(editor, 'docx');
    const { layout, paragraphs, body } = await verifiedDocumentIndexBody(editor, archive, { requiredPrefixEnd });
    // Each tab starts at index 1. Only the result cursor and the requested
    // occurrence span tabs. A full page still goes through selection restore
    // and the ordered-tree check in visitDocumentTabs.
    if (spec.nativeIndices) {
      for (const match of nativeDocumentMatches(body, spec.search)) {
        if (spec.instance !== undefined && ++occurrences !== spec.instance) continue;
        if (!page.append(spec.allDocumentTabs ? { ...evidence, ...match } : match)
          || spec.instance !== undefined) return false;
      }
      return;
    }
    for (const paragraph of nativeDocumentParagraphs(paragraphs, spec.index_within)) {
      foundParagraph = true;
      if (spec.nativeParagraphs) {
        const { text, startIndex, endIndex } = paragraph;
        const { isListItem } = layout[paragraph.paragraph - 1];
        if (!page.append({ tabId: evidence.tabId, text, startIndex, endIndex,
          ...(isListItem !== undefined && { isListItem }) })) return false;
      } else {
        const item = spec.allDocumentTabs ? { ...evidence, ...paragraph } : paragraph;
        // Verified bounds still answer the connector's index_within
        // even when a single paragraph is larger than a page.
        if (!page.append(item, { optionalText: spec.connectorRange })) return false;
      }
    }
  };
  if (spec.allDocumentTabs) await visitDocumentTabs(editor, await documentTabOrder(editor), readTab);
  else await readTab(documentTabEvidence(editor));

  const scope = spec.allDocumentTabs ? 'all' : 'current';
  const evidence = documentTabEvidence(editor, scope);
  if (spec.nativeParagraphs) {
    // Only the recognized editor suffix distinguishes a document title
    // from a placeholder. Missing optional metadata needn't lose the text.
    const title = visibleEditorTitle(opened.title, 'document');
    return { representation: 'docx_txt_export', documentId: spec.id, document_url: evidence.url,
      ...(title && title !== opened.title && { title }),
      documentTabScope: scope, ...(evidence.tabId && { tabId: evidence.tabId }), indexUnit: 'utf16_google_docs_body',
      paragraphs: page.result.items, nextOffset: page.result.nextOffset };
  }
  if (!spec.connectorRange && spec.index_within !== undefined && !foundParagraph) {
    throw new EditorFailure('EDITORS_RANGE_INVALID', editor.stage);
  }
  return projectDocumentRange(spec, evidence, page.result);
}

async function workbookTextFromExport(editor, { gid }, archive) {
  editor.stage = 'workbook_text';
  const tabs = exportedWorkbookTabOrder(archive);
  if (tabs.some(tab => !['visible', 'hidden', 'veryHidden'].includes(tab.state))) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  const visible = tabs.filter(tab => tab.state === 'visible');
  let gridTabs = visible.filter(tab => !tab.chartSheet);
  const url = gid === null ? editor.spec.url : editor.url;
  const result = { id: editor.spec.id, url, scope: gid === null ? 'visible_workbook' : 'sheet',
    representation: 'xlsx_cell_values', textFormat: 'a1_json_value_lines', text: '' };
  if (gid !== null) {
    // The pinned browser address verifies the gid before and after the
    // download. Resolve its active tab from browser controls and the export's
    // visible names. XLSX sheetId cannot establish a Google gid.
    const active = await activeExportedSheet(editor, tabs, { verifySoleVisible: visible.length !== tabs.length });
    if (active.chartSheet) throw new EditorFailure('EDITORS_UI_UNSUPPORTED', editor.stage);
    gridTabs = [active];
    Object.assign(result, { gid, sheet: active.name });
  } else {
    // No browser input to reveal a hidden sheet. Do not return its name or
    // cells, even when Google included it in the export of a shared workbook.
    Object.assign(result, { omittedHiddenSheets: tabs.length - visible.length,
      omittedChartTabs: visible.length - gridTabs.length });
  }
  const ranges = gridTabs.map(tab => ({ sheet: tab.name, range: 'A1:ZZZ10000000' }));
  const lines = [];
  let lastRange, bytes = Buffer.byteLength(JSON.stringify(result));
  const append = line => {
    bytes += Buffer.byteLength(JSON.stringify(line)) - 2 + (lines.length ? 2 : 0);
    if (bytes > 14_000) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
    lines.push(line);
  };
  for (const item of exportedSheetCellRanges(archive, ranges, { maximumCells: Infinity })) {
    if (item.rangeIndex !== lastRange) {
      lastRange = item.rangeIndex;
      append(`[${JSON.stringify(item.sheet)}]`);
    }
    // Sparse lines keep the physical coordinate and distinguish a stored
    // empty string from an absent cell. A formula with no cache is unknown.
    if (item.value === undefined && item.formula !== undefined) {
      throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
    }
    if (item.value !== undefined) append(`${item.cell}\t${JSON.stringify(item.value)}`);
  }
  return { ...result, text: lines.join('\n') };
}

function sheetCellReadFingerprint(archive, { ranges, cellFields, cellPaths }) {
  const hash = createHash('sha256');
  // Compare only the requested rectangles. Ignore package timestamps and
  // unrelated edits while rejecting observable changes to the paired cells.
  // Keep the unprojected values and styles that can affect CSV display, and
  // restrict annotations to the fields requested alongside that display.
  const options = { includeFormatting: true, annotationFields: cellFields, cellPaths,
    includeEffectiveFormat: cellFields?.has('effectiveFormat') };
  for (const cell of exportedSheetCellRanges(archive, ranges, options)) hash.update(JSON.stringify(cell) + '\n');
  return hash.digest('hex');
}

async function readSheetCellDisplay(editor, spec, archive) {
  editor.stage = 'sheet_cell_display';
  const tabs = exportedWorkbookTabOrder(archive);
  const visible = tabs.filter(tab => tab.state === 'visible');
  const groups = new Map();
  for (const [index, range] of spec.ranges.entries()) {
    const target = visible.find(tab => tab.name === range.sheet && !tab.chartSheet);
    if (!target) throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    const label = displayText(target.name);
    if (visible.filter(tab => displayText(tab.name) === label).length !== 1) {
      throw new EditorFailure('EDITORS_TARGET_AMBIGUOUS', editor.stage);
    }
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push({ index, address: range.range });
  }
  const before = sheetCellReadFingerprint(archive, spec);
  const displayedRanges = [];
  for (const [label, targets] of groups) {
    await selectSheetForRead(editor, label, async () => tabs);
    const { text } = await download(editor, 'csv', { inlineCsv: true });
    // A CSV can cover a large sheet. Index only requested positions and
    // parse the stream once per gid, including for overlapping ranges.
    // Each result retains the caller's range index and exact display text.
    const rows = new Map();
    for (const { index, address } of targets) {
      const { startRow, endRow, startColumn, endColumn } = parseRange(address);
      const values = displayedRanges[index] = new Map();
      for (let row = startRow; row <= endRow; row++) {
        if (!rows.has(row)) rows.set(row, []);
        rows.get(row).push({ startColumn, endColumn, values });
      }
    }
    visitCsvCells(text, (row, column, value) => {
      if (!value || !rows.has(row)) return;
      for (const { startColumn, endColumn, values } of rows.get(row)) {
        if (column >= startColumn && column <= endColumn) values.set(lettersForColumn(column) + row, value);
      }
    });
  }
  const after = await officeExport(editor, 'xlsx');
  if (sheetCellReadFingerprint(after, spec) !== before) {
    throw new EditorFailure('EDITORS_EXPORT_UNVERIFIED', editor.stage);
  }
  return { archive: after, displayedRanges };
}

async function readDocumentTablesByTab(editor, spec) {
  const page = createExportPage(spec.offset);
  let tableNumber = 0;
  const readTab = async evidence => {
    editor.stage = 'document_read';
    // The combined Word file has no native tab boundaries. Export this
    // exact current tab and reuse the editor's proof before and after the
    // download. A continuation counts tables from the start of the tree.
    const archive = await officeExport(editor, 'docx');
    for (const table of exportedDocumentStructure(archive)) {
      if (table.kind !== 'table') continue;
      if (!page.append({ ...table, ...evidence, tableNumber: ++tableNumber })) return false;
    }
  };
  if (spec.allDocumentTabs) await visitDocumentTabs(editor, await documentTabOrder(editor), readTab);
  else await readTab(documentTabEvidence(editor));
  const scope = spec.allDocumentTabs ? 'all' : 'current';
  return { representation: 'docx_export', documentTabScope: scope, ...documentTabEvidence(editor, scope), ...page.result };
}

async function readOfficeStructure(name, editor, spec, opened, openedFileMenuLabel) {
  if (name === 'read-workbook-format-rules' || name === 'read-workbook-charts') {
    const archive = await officeExport(editor, 'xlsx');
    const read = name === 'read-workbook-charts' ? exportedWorkbookCharts : exportedWorkbookFormatRules;
    return { representation: 'xlsx_export', ...pageExport(read(archive, spec.sheet), spec.offset) };
  }
  if (name === 'read-workbook-structure' || name === 'read-sheet-cells') {
    const archive = await officeExport(editor, 'xlsx', undefined, openedFileMenuLabel);
    if (spec.workbookText) return workbookTextFromExport(editor, spec.workbookText, archive);
    if (spec.view === 'named-ranges') {
      return { representation: 'xlsx_export', ...pageExport(exportedWorkbookNamedRanges(archive), spec.offset) };
    }
    if (name === 'read-workbook-structure' && (spec.includeSheetIds || spec.connectorWorkbookMetadata)) {
      return readWorkbookSheetReferences(editor, spec, archive, opened);
    }
    const { includeAnnotations, includeValidation, includeFormatting, cellFields } = spec;
    // The mask controls both the native evidence needed and the fields
    // returned. Legacy flags still apply to requests without a mask.
    const options = cellFields ? { cellFields, cellPaths: spec.cellPaths } : { includeAnnotations, includeValidation, includeFormatting };
    if (spec.ranges) {
      if (cellFields?.has('formattedValue')) {
        const paired = await readSheetCellDisplay(editor, spec, archive);
        const items = exportedSheetCellRanges(paired.archive, spec.ranges, { ...options, displayedRanges: paired.displayedRanges });
        return { representation: 'xlsx_and_csv_exports', rangeCount: spec.ranges.length, ...pageExport(items, spec.offset) };
      }
      const items = exportedSheetCellRanges(archive, spec.ranges, options);
      return { representation: 'xlsx_export', rangeCount: spec.ranges.length, ...pageExport(items, spec.offset) };
    }
    const items = name === 'read-workbook-structure' ? exportedWorkbookMetadata(archive)
      : exportedSheetCells(archive, spec.sheet, spec.range, options);
    return { representation: 'xlsx_export', ...(spec.sheet ? { sheet: spec.sheet, range: spec.range } : {}),
      ...pageExport(items, spec.offset) };
  }
  if (spec.nativeParagraphs || spec.nativeIndices || spec.index_within !== undefined) {
    return readNativeDocumentIndices(editor, spec, opened);
  }
  if (spec.includeTabIds) return readDocumentTablesByTab(editor, spec);
  const archive = await officeExport(editor, 'docx', spec.documentTabScope);
  if (spec.documentTabScope === 'all') {
    // The combined Word export establishes table order. Its content has no
    // attested native tab boundaries, so do not stamp it with the active tab.
    return { representation: 'docx_export', ...documentTabEvidence(editor, 'all'),
      ...pageExport(exportedDocumentStructure(archive).filter(block => block.kind === 'table'), spec.offset) };
  }
  if (spec.view === 'footnotes') {
    return { representation: 'docx_export', offsetUnit: 'utf16_footnote_paragraph_text', ...documentTabEvidence(editor),
      ...pageExport(exportedDocumentFootnotes(archive), spec.offset) };
  }
  if (spec.view === 'headers-footers') {
    return { representation: 'docx_export', offsetUnit: 'utf16_header_footer_paragraph_text', ...documentTabEvidence(editor),
      ...pageExport(exportedDocumentHeadersFooters(archive), spec.offset) };
  }
  if (spec.view === 'text-runs') {
    return { representation: 'docx_export', offsetUnit: 'utf16_within_paragraph', ...documentTabEvidence(editor),
      ...pageExport(exportedDocumentTextRuns(archive), spec.offset) };
  }
  if (spec.view === 'sections') {
    return { representation: 'docx_export', ...documentTabEvidence(editor),
      ...pageExport(exportedDocumentSections(archive), spec.offset) };
  }
  const paragraphs = [];
  const blocks = exportedDocumentStructure(archive).map(block => {
    if (block.kind !== 'paragraph') return block;
    const item = { ...block, paragraph: paragraphs.length + 1 };
    paragraphs.push(item);
    return item;
  });
  const { paragraph, exportedIndexWithin, view } = spec;
  let result;
  if (name === 'find-exported-document-range') result = documentMatches(paragraphs, spec.search, spec.instance);
  else if (paragraph !== undefined || exportedIndexWithin !== undefined) {
    // The exported sequence places one separator after every top-level
    // paragraph. Its offset belongs to that paragraph, including empty ones.
    // These offsets exclude table cells and are not Google Docs body indices.
    const selected = paragraphs.find(item => paragraph !== undefined ? item.paragraph === paragraph
      : item.offset <= exportedIndexWithin && exportedIndexWithin <= item.endOffset);
    if (!selected) throw new EditorFailure('EDITORS_RANGE_INVALID');
    result = [selected];
  } else result = view === 'tables' ? blocks.filter(block => block.kind === 'table') : view === 'text' ? paragraphs : blocks;
  return { representation: 'docx_export', offsetUnit: 'utf16_paragraph_text', ...documentTabEvidence(editor),
    ...pageExport(result, spec.offset) };
}

async function readConnectorDocumentText(editor, spec, openedFileMenuLabel) {
  const { documentTabScope, offset = 0, limit = Infinity } = spec;
  const text = await exportDocumentText(editor, documentTabScope, openedFileMenuLabel);
  const evidence = documentTabEvidence(editor, documentTabScope);
  const page = { ...evidence, offsetUnit: 'unicode_code_point' };
  if (documentTabScope === 'current') {
    let archive;
    try { archive = await officeExport(editor, 'docx'); }
    catch (error) {
      // The confirmed TXT is useful when this viewer offers no Word
      // export. A bad receipt or changed document invalidates this read.
      if (error.code !== 'EDITORS_EXPORT_UNAVAILABLE') throw error;
    }
    const paragraphs = archive && exportedPlainDocumentParagraphs(archive);
    if (paragraphs) {
      const body = plainDocumentBody(editor, paragraphs, text);
      return { ...page, ...documentSection(body, offset, limit, 'docx_txt_export', true) };
    }
  }
  // The combined TXT doesn't carry per-tab boundaries. Likewise, a Word
  // export with richer blocks can't attest a contiguous native body range.
  return { ...page, ...documentSection(text, offset, limit) };
}

async function readDirectDocument(name, editor, spec, orderedItemsEnabled, opened, filmstripScroll, openedFileMenuLabel) {
  if (name === 'get-document') {
    const fields = spec.metadataFields;
    const title = fields.includes('title') ? visibleEditorTitle(opened.title, 'document') : undefined;
    // The fallback in visibleEditorTitle is useful for diagnostic display.
    // It could be an interstitial or a truncated browser title here.
    if (title !== undefined && (!title || title === opened.title)) {
      throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
    }
    const { tabId } = documentTabEvidence(editor);
    const includeTab = fields.includes(documentTabIdField);
    if (spec.paragraphStyleFields) {
      editor.stage = 'document_native_type';
      await verifyNativeDocsForParagraphStyles(editor);
    }
    const projectBody = async () => {
      try { return await projectDocumentBody(editor, spec.bodyFields, spec.paragraphStyleFields); }
      catch (error) {
        if (error instanceof EditorFailure) throw error;
        throw new EditorFailure(error.message === 'EDITORS_UI_UNSUPPORTED' ? error.message : 'EDITORS_OFFICE_EXPORT_INVALID', editor.stage);
      }
    };
    const tabRecord = (id, body, documentStyle) => ({ tabProperties: { tabId: id },
      ...((body || documentStyle) && { documentTab: { ...(body && { body }), ...(documentStyle && { documentStyle }) } }) });
    let body, tabs, documentStyle;
    if (spec.allDocumentTabs || spec.firstDocumentMode) {
      const order = await documentTabOrder(editor);
      if (spec.firstDocumentMode) {
        // The unscoped legacy field belongs to the first tab, even if an
        // earlier visit restored a different tab when opening the file.
        await visitDocumentTabs(editor, order, async () => {
          documentStyle = await readDocumentMode(editor);
          return false;
        });
      }
      if (spec.nestedBody || spec.nestedMode) {
        tabs = [];
        let bytes = 2;
        await visitDocumentTabs(editor, order, async evidence => {
          const entry = tabRecord(evidence.tabId, spec.nestedBody ? await projectBody() : undefined,
            spec.nestedMode ? await readDocumentMode(editor) : undefined);
          bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
          if (bytes > 14_000) throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
          tabs.push(entry);
        });
      } else if (includeTab) {
        // IDs alone are already attested by the ordered observation. They
        // need no per-tab navigation or downloads.
        tabs = order.ids.map(id => tabRecord(`t.${id}`));
      }
    } else {
      if (spec.bodyFields) body = await projectBody();
      if (spec.documentMode) documentStyle = await readDocumentMode(editor);
      if (includeTab) tabs = [tabRecord(tabId, spec.nestedBody ? body : undefined,
        spec.nestedMode ? await readDocumentMode(editor) : undefined)];
    }
    const result = {
      ...(fields.includes('documentId') ? { documentId: spec.id } : {}),
      ...(title === undefined ? {} : { title }),
      ...(tabs && { tabs }),
      ...(body && !spec.nestedBody && { body }),
      ...(documentStyle && { documentStyle }),
      ...((documentStyle || spec.nestedMode) && { documentStyleSource: 'view_menu' }),
      ...((tabs || body) && { documentTabScope: spec.allDocumentTabs ? 'all' : 'current' }),
      ...(spec.paragraphStyleFields && { paragraphStyleSource: 'docx_export' }),
    };
    if ((body || tabs) && Buffer.byteLength(JSON.stringify(result)) > 14_000) {
      throw new EditorFailure('EDITORS_RESULT_TOO_LARGE', editor.stage);
    }
    return result;
  }
  if (name === 'read-presentation-structure') return spec.presentationFields
    ? readConnectorPresentation(editor, spec, opened, orderedItemsEnabled, filmstripScroll)
    : readPresentationStructure(editor, spec, orderedItemsEnabled, filmstripScroll, opened);
  if (officeStructuralReads.includes(name)) return readOfficeStructure(name, editor, spec, opened, openedFileMenuLabel);
  if (spec.view) return visibleDocumentPage(editor, spec.view);
  const allTabs = spec.documentTabScope === 'all';
  try {
    if (spec.connectorDocumentText) return await readConnectorDocumentText(editor, spec, openedFileMenuLabel);
    const presentation = name === 'read-presentation';
    const document = presentation ? selectExportedSlideText(await officeExport(editor, 'pptx', undefined, openedFileMenuLabel))
      : await exportDocumentText(editor, spec.documentTabScope);
    const representation = presentation ? 'pptx_slide_text' : 'plain_text_export';
    const target = presentation ? {} : documentTabEvidence(editor, spec.documentTabScope);
    if ((name === 'read-document' || presentation && spec.offset === undefined && spec.limit === undefined)
        && Buffer.byteLength(JSON.stringify(document)) <= 14_000) {
      return { text: document, representation, ...target };
    }
    return { ...documentSection(document, spec.offset ?? 0, spec.limit ?? Infinity, representation), ...target };
  } catch (error) {
    // The legacy reader can return a labelled viewport. A fetch requires
    // exported text, so viewport labels cannot become document contents.
    if (error.code !== 'EDITORS_EXPORT_UNAVAILABLE' || spec.offset > 0 || allTabs || spec.requireExportedText) throw error;
    if (name === 'read-presentation') {
      const frame = await editor.observe();
      // Visible text may include thumbnails and interface labels. It is
      // evidence from this deck, not a reconstruction of its slide text.
      return { text: frame.text, nextOffset: frame.nextOffset, scanLimited: frame.scanLimited,
        representation: 'visible_presentation_page' };
    }
    return visibleDocumentPage(editor, 'current');
  }
}

async function readDriveProfile(editor, liveOwnerState) {
  editor.stage = 'drive_profile';
  if (liveOwnerState) {
    // Even saved_unverified can describe a live tab. Preserve it in place.
    // After normal manual completion, the same owner remains but its visible
    // browser is stopped; it needs to reopen My Drive from the saved profile.
    try { await editor.observeNavigation(); }
    catch (error) {
      if (liveOwnerState !== 'saved_unverified' || error.browser?.reason !== 'session_closed') throw error;
      await editor.reopen();
    }
  } else await editor.reopen();
  return visibleDriveAccount(editor);
}

async function visibleDriveAccount(editor) {
  // The account link belongs to the exact Drive page in the signed owner
  // session. Reading its visible label leaves the account switcher unopened.
  const accountLabel = /^(?:Google Account|Аккаунт Google):\s+(.+)\s+\(([^()\s@]+@[^()\s@]+)\)(?:,.*)?$/u;
  const until = performance.now() + 4_000;
  do {
    for (const query of ['Google Account', 'Аккаунт Google']) {
      const { item } = await editor.control(accountLabel, 'link', query, undefined, true);
      if (item) {
        const [, displayName, emailAddress] = accountLabel.exec(item.label);
        return { displayName: displayName.trim(), emailAddress };
      }
    }
    await delay(120);
  } while (performance.now() < until);
  throw new EditorFailure('EDITORS_TARGET_UNVERIFIED', editor.stage);
}

export async function setupDriveAccount(perform, loginArgs, exactPageControls) {
  const status = await perform('status', {});
  if (status.state === 'not_configured') return perform('setup', loginArgs);
  if (status.state === 'manual_input_required' && status.reason === 'none') {
    // Re-present the human's existing tab, which may already be past sign-in.
    return perform('show-login', {});
  }
  if (!['saved_unverified', 'ready'].includes(status.state)) return status;
  if (!exactPageControls) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');

  const editor = new Editor(perform, parseWorkflow('read-drive-profile', '{}'), process.platform, false);
  if (status.sessionId) editor.pinSession(status);
  try {
    await readDriveProfile(editor, status.sessionId ? status.state : undefined);
  } catch (error) {
    if (error instanceof GoogleSignInRequired) return perform('setup', loginArgs);
    throw error;
  }
  // The account link confirmed login; setup reports browser readiness only.
  return { kind: 'trelio.visual-browser/v1', state: 'ready', reason: 'none', sessionId: editor.sessionId };
}

async function readDriveSearchText(source, url, ordinaryFile) {
  const { operation, spec } = parseDriveFetch(JSON.stringify({ url }));
  const perform = async (operation, args) => {
    const frame = await source.perform(operation, args);
    if (typeof frame?.sessionId === 'string' && frame.sessionId !== source.sessionId) {
      // Check even refusals and wait replies, before they can be classified
      // as an ordinary per-file failure or cause another navigation.
      throw new EditorFailure('EDITORS_SESSION_CHANGED', 'drive_search_text');
    }
    return frame;
  };
  const file = new Editor(perform, spec, source.platform, true);
  file.sessionId = source.sessionId;
  file.temporaryDownloads = source.temporaryDownloads;
  file.controlMatchEnabled = source.controlMatchEnabled;
  file.stage = 'document_navigation';
  const opened = file.verifyTitle(await file.reopen());
  if (ordinaryFile) {
    // Search hydration selected this row as a TXT file; a rename after the
    // listing must not silently switch it to the DOCX reader.
    return readDriveOriginalText(file, opened, 'txt');
  }
  file.stage = 'document_read';
  return readDirectDocument(operation, file, spec, false, opened);
}

async function readDriveViewerText(editor, current, internalDriveText) {
  // The viewer URL alone cannot tell an ordinary original from an editor
  // file. Let Drive open that ID normally. Its committed reference, not its
  // label or extension, decides which reader can use the current frame.
  const target = new Editor(editor.perform, driveOpenTarget(editor.spec.id, editor.spec), editor.platform, true);
  if (current?.state === 'ready') target.pinSession(current);
  target.stage = 'document_navigation';
  const opened = await target.reopen();
  const link = editorLink(opened.documentReference);
  if (link.kind === 'drive-folder') throw new EditorFailure('EDITORS_TARGET_INVALID', target.stage);
  // Drive chose the active Docs tab or Sheets gid. The caller supplied only
  // a file link, so use the whole-file mode and bind the actual selector
  // from that frame before touching any native download controls.
  const source = new URL(link.url);
  source.search = '';
  source.hash = '';
  const key = new URL(target.url).searchParams.get('resourcekey');
  if (key) source.searchParams.set('resourcekey', key);
  const { operation, spec } = parseDriveFetch(JSON.stringify({ url: source.href }));
  const file = new Editor(editor.perform, spec, editor.platform, true);
  file.pinSession(opened);
  file.stage = 'document_read';
  file.temporaryDownloads = editor.temporaryDownloads;
  file.controlMatchEnabled = editor.controlMatchEnabled;
  const verified = file.verifyTitle(file.verifyTarget(opened));
  if (link.kind === 'drive-file') {
    // Text fetch consumes a temporary original. Never leave a retained
    // attachment when the host cannot supply an owner-bound receipt.
    if (!internalDriveText) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'drive_original_text');
    return readDriveOriginalText(file, verified);
  }
  const officeKind = { document: 'docx', spreadsheets: 'xlsx', presentation: 'pptx' }[link.kind];
  if (officeKind) {
    // The editor URL and title can both look native. The visible Save-as
    // conversion distinguishes Office compatibility mode without changing it.
    const fileMenu = await file.menuControl('file', () => file.localized(UI.file, 'menuitem', true));
    if (fileMenu.item) {
      await file.click(fileMenu);
      const conversion = await file.localized(officeImport[officeKind].convert, 'menuitem', true);
      if (conversion.item) {
        if (!internalDriveText) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED', 'drive_original_text');
        // The user supplied a Drive file link. Its exact viewer, including
        // the original resource key, downloads the stored bytes in this session.
        const viewer = new Editor(editor.perform, editor.spec, editor.platform, true);
        viewer.pinSession(conversion.frame);
        return readDriveOriginalText(viewer, await viewer.reopen(), officeKind);
      }
      // Native editors export from this same open File menu. A
      // second click on File would dismiss it before Download is observed.
      return readDirectDocument(operation, file, spec, false, verified, undefined, fileMenu.item.label);
    }
  }
  return readDirectDocument(operation, file, spec, false, verified);
}

function driveSearchTextFits(page) {
  // The host carries the structured result and its text serialization in a
  // 40 kB envelope. Reserve 4 kB for the surrounding skill response.
  const body = JSON.stringify(page);
  return Buffer.byteLength(body) + Buffer.byteLength(JSON.stringify(body)) <= 36_000;
}

async function filterDriveSearchMime(editor, items, navigationLinks, expected) {
  if (expected === driveFolderMime) return items.filter(row => row.kind === 'drive-folder').map(row => ({ ...row, mimeType: expected }));
  const matched = [];
  for (const row of items) {
    if (row.kind === 'drive-folder') continue;
    // The selected row's URL pins the object, and its own Drive panel
    // supplies the type. The URL can open an Office original in the same
    // editor as a native file, and a filename extension can be misleading.
    const link = editorLink(navigationLinks.get(row.rowIndex));
    const file = new Editor(editor.perform, driveMetadataSpec(link), editor.platform);
    file.sessionId = editor.sessionId;
    const { properties } = await openDriveMetadata(file);
    if (nativeDriveMimeByType.get(properties.typeDisplay) === expected) matched.push({ ...row, mimeType: expected });
  }
  return matched;
}

async function readDriveSearchPage(editor, opened, spec, internalDriveText) {
  const navigationLinks = new Map();
  const page = await driveOrderedPage(editor, opened, spec, { navigationLinks });
  if (spec.searchMimeType) {
    page.items = await filterDriveSearchMime(editor, page.items, navigationLinks, spec.searchMimeType);
  }
  if (spec.hydrationSeconds === undefined) return page;
  const until = performance.now() + spec.hydrationSeconds * 1000;
  let stopped;
  // Metadata and its continuation are fixed before opening any individual
  // file. Finish an admitted native read and its temporary file handling
  // before spending the remaining budget on another navigation.
  for (const [index, row] of page.items.entries()) {
    row.textFetch = stopped ?? 'deadline';
    if (stopped || performance.now() >= until) continue;
    const ordinaryFile = row.kind === 'drive-file';
    const readableType = row.kind !== 'drive-folder' && (!ordinaryFile || /\.txt$/iu.test(row.name));
    if (!readableType) {
      row.textFetch = 'unsupported_type';
      continue;
    }
    if (ordinaryFile ? !internalDriveText : !editor.temporaryDownloads) {
      row.textFetch = 'host_required';
      continue;
    }
    const url = navigationLinks.get(row.rowIndex);
    try {
      const result = await readDriveSearchText(editor, url, ordinaryFile);
      if (typeof result.text !== 'string' || result.nextOffset != null) {
        row.textFetch = 'too_large';
        continue;
      }
      const textScope = result.scope ?? (result.documentTabScope === 'all' ? 'all_tabs' : result.tabId ? 'tab' : undefined);
      page.items[index] = { ...row, textFetch: 'verified', text: result.text, textRepresentation: result.representation,
        ...(textScope && { textScope }),
        ...(result.tabId && { textTabId: result.tabId }),
        ...(result.scope === 'sheet' && { textSheet: result.sheet, textGid: result.gid }),
        ...(result.scope === 'visible_workbook' && { omittedHiddenSheets: result.omittedHiddenSheets,
          omittedChartTabs: result.omittedChartTabs }) };
      if (!driveSearchTextFits(page)) {
        // Keep the exact row and continue: a later short result can fit
        // even when the previous complete text did not.
        row.textFetch = 'budget';
        page.items[index] = row;
      }
    } catch (error) {
      if (error?.code === 'EDITORS_SESSION_CHANGED') stopped = 'session_changed';
      else if (['EDITORS_DOCUMENT_BLOCKED', 'EDITORS_MANUAL_INPUT_REQUIRED', 'EDITORS_BROWSER_UNAVAILABLE'].includes(error?.code)) {
        stopped = 'browser_unavailable';
      }
      row.textFetch = stopped ?? (error?.code === 'EDITORS_RESULT_TOO_LARGE' ? 'too_large' : 'unavailable');
    }
  }
  return page;
}

export async function executeWorkflow(name, spec, perform, {
  platform = process.platform, driveCollectionControls = false, driveFolderDetails = true, labelledButton = true,
  temporaryDownloads = false, preparedAttachment = false, internalDriveText = false, pdfFormDownload = true,
  temporaryPdfFormDownload = false, controlMatchEnabled = false,
  selectedControlMatch = false, orderedItemsEnabled = false, documentTree = false, driveRootPicker = false, revisionHistory = true,
  nativeSheetMenu = true, moveDispatchDeadline = Infinity, filmstripScroll = false, slideSelectionMarker = false,
} = {}) {
  if (!workflowCommands.includes(name)) throw new EditorFailure('EDITORS_SPEC_INVALID');
  const directRead = directDocumentReads.includes(name);
  const editor = new Editor(perform, spec, platform, directRead);
  // These personal-session range reads share the same recovery as direct
  // reads without extending the separately admitted guest command list.
  editor.restoreReadTargetAfterDownload ||= ['read-sheet-range', 'find-sheet-rows', 'search-sheet-rows'].includes(name);
  editor.temporaryDownloads = temporaryDownloads;
  editor.preparedAttachment = preparedAttachment;
  editor.controlMatchEnabled = controlMatchEnabled;
  editor.documentTree = documentTree;
  editor.moveDispatchDeadline = moveDispatchDeadline;
  editor.slideSelectionMarker = slideSelectionMarker;
  if (name === 'read-drive-profile') return readDriveProfile(editor);
  if (name === 'read-office-import-mode') return { convertUploads: await readOfficeUploadConversion(editor) };
  if (name === 'share-drive-file' || name === 'verify-drive-share') {
    return shareDriveFile(editor, spec, labelledButton, name === 'verify-drive-share');
  }
  if (name === 'list-shared-drives') return listSharedDrives(editor);
  if (name === 'batch-update-spreadsheet') return updateSheetBatch(editor, spec, nativeSheetMenu);
  if (name === 'create-file') {
    const result = await createFile(editor, spec);
    return { ...result, id: editorLink(result.url, spec.kind).id, kind: spec.kind };
  }
  if (Object.hasOwn(createKind, name)) return createFile(editor, spec);
  if (name === 'insert-document-text') {
    await editor.openExactEditor();
    return insertDocumentText(editor, spec);
  }
  if (name === 'delete-document-range') {
    await editor.openExactEditor();
    return deleteDocumentRange(editor, spec);
  }
  if (name === 'replace-document-text' || name === 'replace-document-text-batch') {
    await editor.openExactEditor();
    return name === 'replace-document-text-batch' ? replaceDocumentBatch(editor, spec) : replaceDocument(editor, spec);
  }
  if (name === 'batch-update-presentation') {
    await editor.openExactEditor(true);
    if (spec.slideReplacements) return replacePresentationText(editor, spec, orderedItemsEnabled);
    return updatePresentationBatch(editor, spec, orderedItemsEnabled, labelledButton);
  }
  if (name === 'insert-presentation-slides') {
    await editor.openExactEditor(true);
    return insertPresentationSlides(editor, spec, orderedItemsEnabled, labelledButton);
  }
  if (name === 'bulk-update-file-comments') {
    await editor.openExactEditor();
    return bulkUpdateFileComments(editor, spec);
  }
  if (name === 'copy-file' && spec.kind === 'drive-file') {
    return copyOrdinaryDriveFile(editor, spec, driveCollectionControls, selectedControlMatch);
  }
  if (editorCopyCommands.includes(name)) {
    const preparedDestination = spec.destinationFolder && !spec.destinationFolder.collection
      ? await prepareDriveMoveDestination(editor, spec.destinationFolder) : undefined;
    return copyEditorFile(editor, spec, await editor.openExactEditor(name !== 'copy-document'), name,
      Boolean(spec.destinationFolder) || spec.kind === 'spreadsheets' && driveCollectionControls,
      { preparedDestination, driveRootPicker, selectedControlMatch });
  }
  if (name === 'copy-file-revision') return copyEditorFile(editor, spec, null, name, driveCollectionControls);
  if (name === 'duplicate-sheet-in-new-spreadsheet') return duplicateSheetInNewSpreadsheet(editor, spec);
  if (name === 'copy-sheet-to-spreadsheet') return copySheetToSpreadsheet(editor, spec);
  if (name === 'list-file-revisions') return listRevisionsForDriveTarget(editor, spec, revisionHistory, driveCollectionControls);
  if (name === 'select-file-revision') return selectFileRevision(editor, spec);
  if (name === 'list-drive-file-versions') return listDriveFileVersions(editor, spec);
  if (name === 'fetch-drive-file-version') return fetchDriveFileVersion(editor, spec);
  if (name === 'upload-drive-file-version') return uploadDriveFileVersion(editor, spec);
  if (name === 'move-drive-file') return moveDriveFile(editor, spec);
  if (name === 'trash-drive-file') return trashDriveFile(editor, spec, selectedControlMatch);
  if (name === 'remove-public-link-access') return removeDrivePublicLinkAccess(editor, labelledButton);
  if (name === 'restrict-drive-link') {
    if (!driveCollectionControls || !selectedControlMatch) throw new EditorFailure('EDITORS_HOST_UPGRADE_REQUIRED');
    return removeDrivePublicLinkAccess(editor, labelledButton, true);
  }
  if (name === 'prepare-delete-file' || name === 'delete-file' || name === 'read-drive-metadata' && spec.view === 'trash') {
    return readDriveTrashTarget(editor, spec, selectedControlMatch, name);
  }
  if (directRead) editor.stage = 'document_navigation';
  if (spec.view === 'next' || spec.view === 'previous') return visibleDocumentPage(editor, spec.view);
  if (name === 'download-drive-original') {
    const current = await editor.readFrame();
    if (current?.state !== 'ready' && current?.state !== 'preparing' && current?.reason !== 'session_closed') {
      editor.acceptReady('read-text', current);
    }
    if (spec.readOriginalText) return readDriveViewerText(editor, current, internalDriveText);
    if (current?.state === 'ready' && current.documentReference === editor.url) {
      editor.verifyTitle(editor.verifyTarget(editor.acceptReady('read-text', current)));
    } else {
      editor.verifyTitle(await editor.reopen());
    }
    const receipt = await downloadDriveOriginal(editor, spec.inlineBase64);
    return spec.inlineBase64 ? inlineDriveFile(editor, receipt) : receipt;
  }
  if (name === 'read-drive-metadata') {
    if (spec.view === 'access') return readVisibleDriveAccess(editor);
    if (spec.view === 'general_access') return readDriveGeneralAccess(editor, labelledButton);
    return readDriveFileMetadata(editor, driveFolderDetails, driveCollectionControls, selectedControlMatch);
  }
  if (name === 'read-file-comments') return readFileCommentsFromTarget(editor, spec);
  if (name === 'export-file') {
    return exportFile(editor, { pdfFormDownload, temporaryPdfFormDownload });
  }
  if (name === 'rename-file' && spec.openByDriveId) return renameByDriveId(editor, spec, labelledButton);
  const orderedCandidates = driveCollectionControls && selectedControlMatch;
  if (name === 'import-office-file' && spec.nativeImport) return importNativeOfficeFile(editor, spec, orderedCandidates);
  const uploadsOriginal = name === 'upload-drive-file' || name === 'import-office-file' && spec.keepSourceFileType;
  if ((uploadsOriginal || name === 'import-office-file') && officeFormat(basename(spec.file))) {
    // A byte-preserving upload and the two-file Save-as workflow both
    // need an Office original. The chooser applies conversion before rename.
    await requireOfficeUploadConversion(editor, false);
  }
  const selectedModeRead = name === 'get-document' && (spec.nestedMode || spec.documentMode)
    && new URL(spec.url).searchParams.has('tab');
  // Keep the live View menu if the requested tab is already open. An
  // unscoped projection still starts at the canonical document address.
  const opened = selectedModeRead ? await editor.openExactEditor() : editor.verifyTitle(await editor.reopen());
  if (name === 'search-sheet-rows') return searchSheetRows(editor, spec);
  if (name === 'read-sheet-range' || name === 'find-sheet-rows') return readSheetRange(editor, spec, name === 'find-sheet-rows');
  if (name === 'read-drive-folder') return readDriveFolder(editor, opened, spec.offset);
  if (uploadsOriginal) {
    return uploadDriveFile(editor, opened, spec, { orderedCandidates });
  }
  if (name === 'create-drive-folder') return createDriveFolder(editor, opened, spec);
  if (name === 'search-drive' && (spec.searchMimeType || spec.hydrationSeconds !== undefined)) {
    return readDriveSearchPage(editor, opened, spec, internalDriveText);
  }
  if (name === 'recent-drive-files' && spec.inspectRow) {
    return inspectRecentDriveRow(editor, opened, spec.inspectRow);
  }
  if (name === 'list-drive-folder-page' || driveCollectionCommands.includes(name)) {
    // Each link requires its own selection and Copy link in Chromium.
    // The short interactive page belongs to Search and Recent only. Folder
    // listings, internal lookups and connector pages keep their own limits.
    const interactive = driveCollectionCommands.includes(name) && !spec.connectorPage;
    return driveOrderedPage(editor, opened, interactive ? { limit: 5, ...spec } : spec);
  }
  if (driveRowCommands.includes(name)) return driveFolderRows(editor, opened, spec, name === 'resolve-drive-folder-item');
  if (name === 'import-office-file') return importOfficeFile(editor, opened, spec, orderedCandidates);
  if (name === 'convert-office-file') return convertOfficeFile(editor, opened, spec);
  if (name === 'export-slide-thumbnail') {
    editor.stage = 'slide_export';
    const { pngThumbnail, svgThumbnail } = spec;
    const receipt = await download(editor, svgThumbnail === undefined ? 'slide_png' : 'slide_svg', { pngThumbnail, svgThumbnail });
    // The host fits the detached file without enlarging it. Only a file
    // whose long edge reaches the requested preset can satisfy this route.
    const edge = pngThumbnail ?? svgThumbnail;
    if (edge !== undefined && Math.max(receipt.width, receipt.height) !== edge) {
      // This result is consumed, not delivered. The shared receipt reader
      // releases only the same file after verifying its session and bytes.
      await readExportBytes(receipt, 'image/png', editor.sessionId, 20 * 1024 * 1024,
        { expectedKind: 'trelio.browser-png-file/v1' }).catch(() => {});
      throw new EditorFailure('EDITORS_EXPORT_UNAVAILABLE', editor.stage);
    }
    return receipt;
  }
  if (directRead) {
    editor.stage = 'document_read';
    return readDirectDocument(name, editor, spec, orderedItemsEnabled, opened, filmstripScroll);
  }
  if (name === 'inspect-file') return {
    kind: spec.kind, title: visibleEditorTitle(opened.title, spec.kind), url: editor.url,
  };
  if (name === 'rename-file') return spec.kind === 'drive-file' ? renameDriveOriginal(editor, opened, spec.newTitle) : renameFile(editor, spec.newTitle);
  if (name === 'add-sheet') return addSheet(editor);
  if (name === 'select-sheet') return selectSheet(editor, spec.sheet);
  if (name === 'show-document-tabs') return showDocumentTabs(editor);
  if (name === 'append-sheet-rows') return appendSheetRows(editor, spec);
  if (name === 'insert-sheet-rows') return insertSheetGrid(editor, spec, 'row');
  if (name === 'insert-sheet-columns') return insertSheetGrid(editor, spec, 'column');
  if (name === 'write-sheet-range') return writeSheetRange(editor, spec);
  if (name === 'write-sheet-formula') return writeSheetFormula(editor, spec);
  if (name === 'write-sheet-formulas') return writeSheetFormulas(editor, spec);
  if (name === 'format-sheet-range') return formatSheetRange(editor, spec);
  if (name === 'open-sheet-import') {
    editor.requireActiveSheet();
    await editor.click(await editor.localized(UI.file, 'menuitem'));
    await editor.click(await editor.localized(UI.importSheet, 'menuitem'));
    return { title: visibleEditorTitle(opened.title, spec.kind), url: editor.url, outcome: 'import_menu_selected' };
  }
  if (name === 'read-document-outline') {
    return selectExportedHeadings(await officeExport(editor, 'docx'));
  }
  if (name === 'read-sheet-formulas') {
    return { sheet: spec.sheet, range: spec.range, ...selectExportedFormulas(await officeExport(editor, 'xlsx'), spec.sheet, spec.range) };
  }
  if (name === 'find-document-text') {
    await editor.openFindDialog();
    const count = await editor.findCount(spec.search);
    await editor.closeFindDialog();
    return { count };
  }
  throw new EditorFailure('EDITORS_SPEC_INVALID');
}
