import { posix } from 'node:path';
import { lettersForColumn, parseRange, parseValueRange } from './editor-data.mjs';
import { openOfficeParts, xmlAttributes, decodeXml, worksheetFormulaReader, readPresentationSlideText } from './office-export.mjs';
import { MAX_XLSX_COLUMN, MAX_XLSX_ROW, translateSharedFormula } from './xlsx-formula-translation.mjs';

const invalid = () => { throw Error('EDITORS_OFFICE_EXPORT_INVALID'); };
const tag = /<\/?([A-Za-z_][\w:.-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>/gu;

/** Traverse only the requested export parts. Slices preserve rectangle and
 * paragraph boundaries, including nested tables. No external XML resources
 * or browser navigation are resolved from the document. */
function children(fragment) {
  const elements = [];
  let depth = 0, current;
  for (const match of fragment.matchAll(tag)) {
    const [token, name] = match;
    if (!name) continue;
    if (token.startsWith('</')) {
      if (--depth < 0) invalid();
      if (depth === 0) {
        if (name !== current.name) invalid();
        elements.push({ ...current, inner: fragment.slice(current.start, match.index) });
      }
    } else {
      const empty = token.endsWith('/>');
      if (depth === 0) {
        current = { name, attributes: xmlAttributes(token), start: match.index + token.length };
        if (empty) elements.push({ ...current, inner: '' });
      }
      if (!empty) depth++;
    }
  }
  if (depth !== 0) invalid();
  return elements;
}

const nodes = (fragment, name) => children(fragment).filter(item => item.name === name);
const first = (fragment, name) => nodes(fragment, name)[0];
const localName = name => name.slice(name.lastIndexOf(':') + 1);
const textOf = node => node ? decodeXml(node.inner) : '';
const integer = (value, fallback = 0) => {
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) invalid();
  return Number(value);
};

function frozenPaneCount(value) {
  if (value === undefined) return 0;
  // SpreadsheetML stores worksheet split positions as doubles. With a
  // frozen pane they count whole rows or columns, but Google serializes
  // those counts as "1.0". Keep the integer parser for unrelated attributes.
  const count = Number(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value)
      || !Number.isSafeInteger(count) || count < 0) invalid();
  return count;
}

function flatText(fragment, textTag, breaks) {
  let text = '';
  const matcher = new RegExp(
    `<${textTag}(?=[\\s>])[^<>]*>([^<>]*)</${textTag}>|<(${Object.keys(breaks).join('|') || 'never-match'})(?=[\\s/>])[^<>]*>`, 'gu',
  );
  for (const [, value, separator] of fragment.matchAll(matcher)) {
    text += separator ? breaks[separator] : decodeXml(value);
  }
  return text;
}

function relationshipRecords(read, part) {
  const root = first(read(part), 'Relationships');
  if (!root) invalid();
  return nodes(root.inner, 'Relationship');
}

function byRelationship(records, type, directory, pattern) {
  const links = new Map();
  for (const { attributes: link } of records) {
    if (!link.Type?.endsWith('/' + type)) continue;
    if (!link.Id || links.has(link.Id) || link.TargetMode || !pattern.test(link.Target ?? '')) invalid();
    const target = link.Target.replace(/^\//u, '');
    links.set(link.Id, target.startsWith(directory + '/') ? target : posix.join(directory, target));
  }
  return links;
}

function workbookSheets(read, workbook = first(read('xl/workbook.xml'), 'workbook')) {
  const sheets = workbook && first(workbook.inner, 'sheets');
  if (!sheets) invalid();
  const records = relationshipRecords(read, 'xl/_rels/workbook.xml.rels');
  const grids = byRelationship(records, 'worksheet', 'xl', /^\/?(?:xl\/)?worksheets\/sheet[1-9]\d*\.xml$/u);
  const charts = byRelationship(records, 'chartsheet', 'xl', /^\/?(?:xl\/)?chartsheets\/sheet[1-9]\d*\.xml$/u);
  const names = new Set();
  return nodes(sheets.inner, 'sheet').map(({ attributes: sheet }, index) => {
    const id = sheet['r:id'];
    const gridPart = grids.get(id), chartPart = charts.get(id);
    const part = gridPart ?? chartPart;
    if (!part || gridPart && chartPart || !sheet.name || names.has(sheet.name)) invalid();
    names.add(sheet.name);
    // Chart tabs occupy positions in the same workbook order and have their
    // own drawing, but they do not represent a worksheet cell grid.
    return { name: sheet.name, index, state: sheet.state ?? 'visible', part, ...(chartPart && { chartSheet: true }) };
  });
}

// Sheet order and visibility live in the workbook part. Selecting the first
// tab does not need to parse any worksheet cells or infer a Google gid.
export function exportedWorkbookTabOrder(archive) {
  return workbookSheets(openOfficeParts(archive)).map(({ name, state, chartSheet }) => ({ name, state, ...(chartSheet && { chartSheet }) }));
}

function workbookNamedRangeTarget(expression, worksheetNames) {
  const match = /^(?:'((?:[^']|'')+)'|([^'!]+))!(.+)$/u.exec(expression.replace(/^=/u, ''));
  if (!match) return null;
  const sheet = match[1]?.replaceAll("''", "'") ?? match[2];
  if (!worksheetNames.has(sheet)) return null;
  const range = match[3];
  try {
    // Definitions can exceed one read's result limit. Validate their
    // coordinates here and leave the returned extent to the value reader.
    parseValueRange(range, { maximumCells: Infinity });
  } catch {
    // Formulas and unions remain raw expressions and are never evaluated.
    return null;
  }
  return { sheet, range: range.replaceAll('$', '').toUpperCase() };
}

export function* exportedWorkbookNamedRanges(archive) {
  const read = openOfficeParts(archive);
  const workbook = first(read('xl/workbook.xml'), 'workbook');
  if (!workbook) invalid();
  const definitions = first(workbook.inner, 'definedNames');
  if (!definitions) return;
  const sheets = workbookSheets(read, workbook);
  const worksheetNames = new Set(sheets.filter(sheet => !sheet.chartSheet).map(sheet => sheet.name));
  const seen = new Set();
  for (const { attributes, inner } of nodes(definitions.inner, 'definedName')) {
    const { name, localSheetId } = attributes;
    if (!name) invalid();
    // SpreadsheetML reserves these names for features such as print areas
    // and filters. A sheet scope is a zero-based workbook position.
    if (/^_xlnm\./iu.test(name)) continue;
    const sheetIndex = integer(localSheetId, null);
    if (sheetIndex !== null && !sheets[sheetIndex]) invalid();
    const key = `${sheetIndex}:${name.toUpperCase()}`;
    if (seen.has(key)) invalid();
    seen.add(key);
    const scope = sheetIndex === null ? { type: 'workbook' }
      : { type: 'sheet', sheet: sheets[sheetIndex].name, sheetIndex };
    const expression = decodeXml(inner).trim();
    yield { name, scope, expression, target: workbookNamedRangeTarget(expression, worksheetNames) };
  }
}

function boundingWorksheetRange(sheetData, mergedRanges) {
  let firstColumn = Infinity, firstRow = Infinity, lastColumn = 0, lastRow = 0;
  const include = reference => {
    const { startColumn, startRow, endColumn, endRow } = parseRange(reference, { maximumCells: Infinity });
    firstColumn = Math.min(firstColumn, startColumn);
    firstRow = Math.min(firstRow, startRow);
    lastColumn = Math.max(lastColumn, endColumn);
    lastRow = Math.max(lastRow, endRow);
  };
  // Google can omit the optional dimension element even on a populated
  // sheet. Count the coordinates present in the file, including formula and
  // formatting cells. Merges can extend beyond their one stored anchor.
  for (const row of nodes(sheetData?.inner ?? '', 'row')) {
    for (const cell of nodes(row.inner, 'c')) include(cell.attributes.r);
  }
  for (const range of mergedRanges) include(range);
  if (!lastRow) return null;
  const start = lettersForColumn(firstColumn) + firstRow;
  const end = lettersForColumn(lastColumn) + lastRow;
  return start === end ? start : start + ':' + end;
}

// Workbooks don't guarantee that an XLSX sheetId equals the Google gid.
// Choose the user-visible sheet name and keep export positions separate.
export function* exportedWorkbookMetadata(archive, { deriveUsedRange = true } = {}) {
  const read = openOfficeParts(archive);
  for (const { part, ...sheet } of workbookSheets(read)) {
    const root = readWorkbookSheet(read, part, sheet.chartSheet);
    if (sheet.chartSheet) {
      yield sheet;
      continue;
    }
    const sections = children(root.inner);
    const viewport = first(sections.find(section => section.name === 'sheetViews')?.inner ?? '', 'sheetView');
    const pane = viewport && first(viewport.inner, 'pane');
    const merged = sections.find(section => section.name === 'mergeCells');
    const mergedRanges = merged ? nodes(merged.inner, 'mergeCell').map(cell => cell.attributes.ref) : [];
    const declaredRange = sections.find(section => section.name === 'dimension')?.attributes.ref;
    const usedRange = declaredRange ?? (deriveUsedRange
      ? boundingWorksheetRange(sections.find(section => section.name === 'sheetData'), mergedRanges) : null);
    const frozen = /^frozen/u.test(pane?.attributes.state ?? '') ? pane.attributes : {};
    yield { ...sheet, usedRange, frozenRows: frozenPaneCount(frozen.ySplit), frozenColumns: frozenPaneCount(frozen.xSplit), mergedRanges };
  }
}

// The native insertion menu doesn't expose a format-inheritance control.
// Both sources are equivalent only on a default-layout sheet. A merge,
// protection, range rule, dimension override or attached worksheet part
// would require separately projecting Google's position-dependent behavior.
export function exportedDefaultInsertionLayout(archive, sheetName) {
  const read = openOfficeParts(archive);
  const workbook = first(read('xl/workbook.xml'), 'workbook');
  const sheets = workbookSheets(read, workbook);
  const sheet = sheets.find(item => item.name === sheetName);
  if (!sheet || sheet.chartSheet) return null;
  const worksheetNames = new Set(sheets.filter(item => !item.chartSheet).map(item => item.name));
  const definitions = nodes(first(workbook.inner, 'definedNames')?.inner ?? '', 'definedName');
  if (definitions.some(item => {
    const target = workbookNamedRangeTarget(textOf(item), worksheetNames);
    return !target || target.sheet === sheetName;
  })) return null;

  const relations = posix.join(posix.dirname(sheet.part), '_rels', posix.basename(sheet.part) + '.rels');
  const sections = children(readWorkbookSheet(read, sheet.part).inner);
  // This is the subset whose structural meaning we can account for before
  // either inheritance direction. Viewport scroll and the used-range hint
  // are intentionally ignored because a fresh native selection changes them.
  const simpleSections = ['dimension', 'sheetPr', 'sheetViews', 'sheetFormatPr', 'sheetData', 'pageMargins'];
  if (read.has(relations) || sections.some(section => !simpleSections.includes(section.name))) return null;
  const sheetViews = sections.find(section => section.name === 'sheetViews');
  if (nodes(sheetViews?.inner ?? '', 'sheetView').some(view => first(view.inner, 'pane'))) return null;
  const table = sections.find(section => section.name === 'sheetData');
  if (!table) return null;
  for (const row of nodes(table.inner, 'row')) {
    if (Object.keys(row.attributes).some(field => field !== 'r' && field !== 'spans')) return null;
    for (const cell of nodes(row.inner, 'c')) {
      if (integer(cell.attributes.s) !== 0) return null;
      const kind = first(cell.inner, 'f')?.attributes.t;
      if (kind === 'array' || kind === 'dataTable') return null;
    }
  }
  const project = ({ name, attributes, inner }) => ({ name, attributes, inner });
  return {
    layout: sections.filter(section => ['sheetPr', 'sheetFormatPr', 'pageMargins'].includes(section.name)).map(project),
    definitions: definitions.map(project),
  };
}

function worksheetIntersection(reference, bounds) {
  const { startRow, startColumn, endRow, endColumn } = parseRange(reference, { maximumCells: Infinity });
  const top = Math.max(startRow, bounds.startRow), bottom = Math.min(endRow, bounds.endRow);
  const left = Math.max(startColumn, bounds.startColumn), right = Math.min(endColumn, bounds.endColumn);
  return top <= bottom && left <= right ? { top, bottom, left, right } : null;
}

const threadedCommentRelationship = 'http://schemas.microsoft.com/office/2017/10/relationships/threadedComment';
const threadedCommentNamespace = 'http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments';
const uuid = '[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}';
const nativeThreadId = new RegExp('^(?:\\{(' + uuid + ')\\}|(' + uuid + '))$', 'u');
const legacyThreadAuthor = new RegExp('^tc=\\{(' + uuid + ')\\}$', 'u');

function worksheetAnnotationTarget(part, relationship) {
  // Both relationships are internal OOXML parts. An external hyperlink can
  // be returned as data, but cannot supply a worksheet note or thread.
  const { Target: name, TargetMode: mode } = relationship;
  if (!name || (mode && mode !== 'Internal')) invalid();
  const target = name.startsWith('/') ? name.slice(1) : posix.join(posix.dirname(part), name);
  if (!/^xl\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_][A-Za-z0-9_.-]*\.xml$/u.test(target)) invalid();
  return target;
}

function worksheetThreadKeys(read, part, relationship, bounds) {
  const xml = read(worksheetAnnotationTarget(part, relationship));
  const namespaceMatches = (node, scope = node) => {
    const colon = node.name.indexOf(':');
    const key = colon < 0 ? 'xmlns' : 'xmlns:' + node.name.slice(0, colon);
    return (node.attributes[key] ?? scope.attributes[key]) === threadedCommentNamespace;
  };
  const root = children(xml).find(node => localName(node.name) === 'ThreadedComments' && namespaceMatches(node));
  if (!root) invalid();
  const keys = new Set();
  for (const node of children(root.inner)) {
    if (localName(node.name) !== 'threadedComment' || !namespaceMatches(node, root)) continue;
    const match = nativeThreadId.exec(node.attributes.id ?? '');
    if (!match) continue;
    const { startRow: row, startColumn: column, endRow, endColumn } = parseRange(node.attributes.ref);
    if (row !== endRow || column !== endColumn) invalid();
    if (row < bounds.startRow || row > bounds.endRow || column < bounds.startColumn || column > bounds.endColumn) continue;
    keys.add(row + ':' + column + ':' + (match[1] ?? match[2]).toLowerCase());
  }
  return keys;
}

function worksheetCellAnnotations(read, part, worksheet, bounds, { includeNotes, includeHyperlinks }) {
  const annotations = new Map();
  const links = includeHyperlinks ? nodes(first(worksheet.inner, 'hyperlinks')?.inner ?? '', 'hyperlink') : [];
  const relationshipPart = posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
  const relationships = new Map();
  let commentsPart, threadRelationship;
  if (read.has(relationshipPart)) {
    const root = first(read(relationshipPart), 'Relationships');
    if (!root) invalid();
    for (const { attributes: relation } of nodes(root.inner, 'Relationship')) {
      if (includeNotes && relation.Type?.endsWith('/comments')) {
        if (commentsPart) invalid();
        commentsPart = worksheetAnnotationTarget(part, relation);
      } else if (includeNotes && relation.Type === threadedCommentRelationship) {
        if (threadRelationship) invalid();
        threadRelationship = relation;
      } else if (includeHyperlinks && relation.Type?.endsWith('/hyperlink')) {
        if (!relation.Id || relationships.has(relation.Id)) invalid();
        relationships.set(relation.Id, relation);
      }
    }
  }
  const add = (row, column, key, value) => {
    const address = lettersForColumn(column) + row;
    const entry = annotations.get(address) ?? {};
    if (Object.hasOwn(entry, key)) invalid();
    entry[key] = value;
    annotations.set(address, entry);
  };
  if (commentsPart) {
    const comments = first(read(commentsPart), 'comments');
    const list = comments && first(comments.inner, 'commentList');
    if (!list) invalid();
    let authors, threadKeys;
    for (const { attributes, inner } of nodes(list.inner, 'comment')) {
      const { startRow: row, startColumn: column, endRow, endColumn } = parseRange(attributes.ref);
      if (row !== endRow || column !== endColumn) invalid();
      if (row < bounds.startRow || row > bounds.endRow || column < bounds.startColumn || column > bounds.endColumn) continue;
      if (threadRelationship && /^\d+$/u.test(attributes.authorId ?? '')) {
        authors ??= nodes(first(comments.inner, 'authors')?.inner ?? '', 'author');
        const id = legacyThreadAuthor.exec(textOf(authors[Number(attributes.authorId)]))?.[1];
        if (id) {
          // A legacy compatibility record belongs to a discussion only when
          // this worksheet's thread has both its author UUID and exact cell.
          // User-authored notes can have the same address or placeholder text.
          threadKeys ??= worksheetThreadKeys(read, part, threadRelationship, bounds);
          if (threadKeys.has(row + ':' + column + ':' + id.toLowerCase())) continue;
        }
      }
      const text = first(inner, 'text');
      if (!text) invalid();
      // A rich note has text runs. Phonetic readings and their properties
      // are separate children and aren't part of the text displayed as a note.
      const note = children(text.inner).map(run => textOf(run.name === 'r' ? first(run.inner, 't')
        : run.name === 't' ? run : undefined)).join('');
      add(row, column, 'note', note);
    }
  }
  for (const { attributes } of links) {
    const overlap = worksheetIntersection(attributes.ref, bounds);
    if (!overlap) continue;
    const { top, bottom, left, right } = overlap;
    const { 'r:id': id, location, display, tooltip } = attributes;
    const relation = relationships.get(id);
    if (id !== undefined && (!relation?.Target || relation.TargetMode !== 'External') || id === undefined && !location) invalid();
    // An external relationship is data here, even when it points at a file
    // or contains unusual URI syntax. Keep its target and internal location
    // separate and never open or resolve either in the browser.
    const hyperlink = { ...(relation && { target: relation.Target }), ...(location !== undefined && { location }),
      ...(display !== undefined && { display }), ...(tooltip !== undefined && { tooltip }) };
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) add(row, column, 'hyperlink', hyperlink);
    }
  }
  return annotations;
}

const validationAttributes = ['type', 'operator', 'allowBlank', 'showDropDown', 'showInputMessage', 'showErrorMessage',
  'errorStyle', 'promptTitle', 'prompt', 'errorTitle', 'error'];

function* worksheetValidationRecords(worksheet) {
  const standard = first(worksheet.inner, 'dataValidations');
  yield* nodes(standard?.inner ?? '', 'dataValidation');
  for (const extension of nodes(first(worksheet.inner, 'extLst')?.inner ?? '', 'ext')) {
    yield* nodes(first(extension.inner, 'x14:dataValidations')?.inner ?? '', 'x14:dataValidation');
  }
}

function* worksheetValidationRules(worksheet, bounds) {
  for (const { name, attributes, inner } of worksheetValidationRecords(worksheet)) {
    const extended = name === 'x14:dataValidation';
    const references = (extended ? textOf(first(inner, 'xm:sqref')) : attributes.sqref)?.trim();
    if (!references) invalid();
    const addresses = references.split(/\s+/u);
    const rectangles = addresses.map(reference => worksheetIntersection(reference, bounds)).filter(Boolean);
    if (!rectangles.length) continue;
    // Relative operands are based on the first *original* coordinate. A
    // slice can start in a later rectangle or omit the anchor altogether.
    const rule = {};
    for (const field of validationAttributes) {
      if (Object.hasOwn(attributes, field)) rule[field] = attributes[field];
    }
    for (const field of ['formula1', 'formula2']) {
      const formula = extended ? first(first(inner, `x14:${field}`)?.inner ?? '', 'xm:f') : first(inner, field);
      if (formula) rule[field] = textOf(formula);
    }
    yield { rule, rectangles, anchor: addresses[0] };
  }
}

function validationRange({ top, bottom, left, right }) {
  const start = lettersForColumn(left) + top;
  const end = lettersForColumn(right) + bottom;
  return start === end ? start : `${start}:${end}`;
}

const numberValidations = new Map([
  ['between', 'NUMBER_BETWEEN'], ['notBetween', 'NUMBER_NOT_BETWEEN'],
  ['equal', 'NUMBER_EQ'], ['notEqual', 'NUMBER_NOT_EQ'],
  ['greaterThan', 'NUMBER_GREATER'], ['greaterThanOrEqual', 'NUMBER_GREATER_THAN_EQ'],
  ['lessThan', 'NUMBER_LESS'], ['lessThanOrEqual', 'NUMBER_LESS_THAN_EQ'],
]);

function validationCondition(rule, anchor, withValues) {
  const { type, formula1, formula2, operator = 'between' } = rule;
  const unsupported = () => { throw Error('EDITORS_EXPORT_UNVERIFIED'); };
  // Excel embeds a literal list in a single quoted formula. Split once per
  // rule, keeping spaces, repeated values and escaped quotes in source order.
  if (type === 'list' && /^"(?:[^"]|"")*"$/u.test(formula1)) {
    const list = { type: 'ONE_OF_LIST' };
    if (withValues) list.values = formula1.slice(1, -1).replaceAll('""', '"').split(',')
      .map(userEnteredValue => ({ userEnteredValue }));
    return () => list;
  }
  let conditionType;
  if (type === 'list') {
    // A named range or an Excel expression such as INDIRECT is not a
    // verified A1 list source. Keep it available in the raw range result.
    const address = formula1?.replace(/^=/u, '').replace(/^(?:'[^'[\]]+(?:''[^'[\]]*)*'|[\p{L}\p{N}_.]+)!/u, '');
    try { parseValueRange(address, { maximumCells: Infinity }); } catch { unsupported(); }
    conditionType = 'ONE_OF_RANGE';
  } else if (type === 'custom') conditionType = 'CUSTOM_FORMULA';
  else if (type === 'decimal') conditionType = numberValidations.get(operator);
  // For example, mapping "whole" to NUMBER_* would silently drop the
  // integer restriction. Independent fields such as strict remain readable.
  if (!conditionType) unsupported();
  if (!withValues) return () => ({ type: conditionType });
  const operands = conditionType.endsWith('_BETWEEN') ? [formula1, formula2] : [formula1];
  const { startRow, startColumn } = parseRange(anchor, { maximumCells: Infinity });
  return (row, column) => ({
    type: conditionType,
    values: operands.map(operand => {
      if (!operand?.trim()) unsupported();
      if (type === 'decimal' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u.test(operand)) {
        return { userEnteredValue: operand };
      }
      const expression = translateSharedFormula(operand.replace(/^=/u, ''), column - startColumn, row - startRow);
      if (!expression) unsupported();
      return { userEnteredValue: '=' + expression };
    }),
  });
}

function addCellValidations(annotations, worksheet, bounds, paths) {
  // Project before expanding rectangles. This also lets a CSV read compare
  // precisely the requested validation fields across its two XLSX snapshots.
  const wants = field => !paths || paths.has('dataValidation.' + field);
  const withValues = wants('condition.values.userEnteredValue');
  for (const { rule, rectangles, anchor } of worksheetValidationRules(worksheet, bounds)) {
    const condition = wants('condition.type') || withValues ? validationCondition(rule, anchor, withValues) : undefined;
    const common = {};
    if (wants('strict')) common.strict = ['1', 'true'].includes(rule.showErrorMessage)
      && (rule.errorStyle ?? 'stop') === 'stop';
    // In XLSX showDropDown=true suppresses the arrow, whereas Sheets
    // showCustomUi=true displays the list's dropdown control.
    if (wants('showCustomUi') && rule.type === 'list') common.showCustomUi = !['1', 'true'].includes(rule.showDropDown);
    if (wants('inputMessage') && rule.prompt !== undefined && ['1', 'true'].includes(rule.showInputMessage)) {
      common.inputMessage = rule.prompt;
    }
    if (!condition && !Object.keys(common).length) continue;
    const covered = new Set();
    for (const { top, bottom, left, right } of rectangles) {
      for (let row = top; row <= bottom; row++) {
        for (let column = left; column <= right; column++) {
          const address = lettersForColumn(column) + row;
          // A union may repeat an address. Separate rules at one address
          // cannot establish which one supplies the single CellData field.
          if (covered.has(address)) continue;
          covered.add(address);
          const entry = annotations.get(address) ?? {};
          if (entry.dataValidation) throw Error('EDITORS_EXPORT_UNVERIFIED');
          const dataValidation = { ...common };
          if (condition) {
            const { type, values } = condition(row, column);
            dataValidation.condition = { ...(wants('condition.type') && { type }), ...(withValues && { values }) };
          }
          entry.dataValidation = dataValidation;
          annotations.set(address, entry);
        }
      }
    }
  }
}

function readWorkbookSheet(read, part, chartSheet = false) {
  const root = first(read(part), chartSheet ? 'chartsheet' : 'worksheet');
  if (!root) invalid();
  return root;
}

export function* exportedSheetCells(archive, sheetName, range, options) {
  const read = openOfficeParts(archive);
  const sheet = workbookSheets(read).find(candidate => candidate.name === sheetName);
  if (!sheet || sheet.chartSheet) invalid();
  yield* sheetCells(read, sheet.part, readWorkbookSheet(read, sheet.part), range, options);
}

function sheetLiteralValue(value) {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') return { numberValue: value };
}

const sheetErrorLabels = new Set(['#ERROR!', '#NULL!', '#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A']);

const sheetHyperlinkCall = /^\s*=\s*HYPERLINK\s*\(\s*(?:"((?:[^"]|"")*)"|(\$?[A-Z]{1,3}\$?[1-9]\d{0,7}))\s*(?:,\s*(?:"(?:[^"]|"")*"|\$?[A-Z]{1,3}\$?[1-9]\d{0,7})\s*)?\)\s*$/iu;

function formulaHyperlink(expression, readReferencedText) {
  const match = sheetHyperlinkCall.exec(expression ?? '');
  if (!match) return undefined;
  const [, literal, reference] = match;
  const target = literal === undefined
    ? readReferencedText(reference.replaceAll('$', '').toUpperCase())
    : literal.replaceAll('""', '"');
  // Keep the address stored by Google. Resolving relative links or
  // evaluating a computed address would require evidence from the editor.
  if (target && /^https?:\/\/[^/]/iu.test(target) && !/[\s\\]/u.test(target) && URL.canParse(target)) return { target };
}

function maskedCellObject(value, paths, prefix) {
  // Walk only the data actually present in this cell. A numeric selection
  // skips string literals and an empty subtree must not create a page item.
  // In particular, zero RGB channels and false boolean values are evidence.
  if (!paths) return value;
  return definedProperties(Object.entries(value).map(([field, entry]) => {
    const path = prefix + '.' + field;
    return [field, typeof entry === 'object' ? maskedCellObject(entry, paths, path)
      : paths.has(path) ? entry : undefined];
  }));
}

function selectedCellData(item, fields, displayed, paths) {
  const { cell, note, hyperlink, formula, error, value, userEnteredFormat } = item;
  const result = { cell };
  if (displayed !== undefined) result.formattedValue = displayed;
  if (fields.has('note') && note !== undefined) result.note = note;
  if (fields.has('hyperlink') && hyperlink) {
    // An Office location, including one attached to an external relationship,
    // cannot establish the single URL exposed by Google Sheets.
    if (!hyperlink.target || hyperlink.location !== undefined) throw Error('EDITORS_EXPORT_UNVERIFIED');
    result.hyperlink = hyperlink.target;
  }
  if (fields.has('userEnteredFormat') && userEnteredFormat) result.userEnteredFormat = userEnteredFormat;
  if (fields.has('effectiveFormat') && item.effectiveFormat) result.effectiveFormat = item.effectiveFormat;
  if (fields.has('userEnteredValue')) {
    if (typeof formula === 'string') result.userEnteredValue = { formulaValue: formula };
    // An unresolved shared expression or an error cache cannot establish
    // the entered content. Never report either as a literal string.
    else if (formula === null || error) throw Error('EDITORS_EXPORT_UNVERIFIED');
    else if (!item.calculated) {
      const entered = sheetLiteralValue(value);
      if (entered !== undefined) result.userEnteredValue = entered;
    }
  }
  if (fields.has('effectiveValue')) {
    // ErrorValue requires Google's diagnostic, which the Excel cache does
    // not carry. A missing formula cache is likewise distinct from a blank.
    if (error || (formula !== undefined || item.calculated) && value === undefined) {
      throw Error('EDITORS_EXPORT_UNVERIFIED');
    }
    const effective = sheetLiteralValue(value);
    if (effective !== undefined) result.effectiveValue = effective;
  }
  for (const [field, value] of Object.entries(result)) {
    if (typeof value !== 'object') continue;
    const selected = maskedCellObject(value, paths, field);
    if (selected) result[field] = selected;
    else delete result[field];
  }
  // Validation paths have already selected the evidence needed for this
  // cell. Keep repeated condition values as an ordered array.
  if (fields.has('dataValidation') && item.dataValidation) result.dataValidation = item.dataValidation;
  return Object.keys(result).length > 1 ? result : undefined;
}

export function* exportedSheetCellRanges(archive, ranges, options) {
  const read = openOfficeParts(archive);
  const partsByName = new Map(workbookSheets(read).filter(sheet => !sheet.chartSheet).map(sheet => [sheet.name, sheet.part]));
  // Resolve the complete batch to exact names from the same exported workbook
  // before yielding a page. An unknown sheet cannot become an empty range.
  if (ranges.some(({ sheet }) => !partsByName.has(sheet))) throw Error('EDITORS_TARGET_UNVERIFIED');
  let previousPart, worksheet;
  for (const [index, { sheet, range }] of ranges.entries()) {
    const part = partsByName.get(sheet);
    // Adjacent areas on one tab reuse its decoded worksheet. Keep only the
    // current part so a large batch cannot hold every inflated tab in memory.
    if (part !== previousPart) {
      worksheet = readWorkbookSheet(read, part);
      previousPart = part;
    }
    const position = { rangeIndex: index + 1, sheet, range };
    const displayed = options?.displayedRanges?.[index];
    let remainingDisplayedValues = displayed?.size ?? 0;
    let hasItems = false;
    for (const item of sheetCells(read, part, worksheet, range, options)) {
      const formatted = displayed?.get(item.cell);
      if (formatted !== undefined) remainingDisplayedValues--;
      const selected = options?.cellFields ? selectedCellData(item, options.cellFields,
        formatted ?? (displayed && item.hasDisplayedValue ? '' : undefined), options.cellPaths) : item;
      if (!selected) continue;
      hasItems = true;
      yield { ...position, ...selected };
    }
    // The CSV has a visible value at an address absent from the typed
    // snapshot. Do not silently drop it or project another cell's metadata.
    if (remainingDisplayedValues) throw Error('EDITORS_EXPORT_UNVERIFIED');
    if (!hasItems) yield { ...position, empty: true };
  }
}

function definedProperties(entries) {
  const properties = Object.fromEntries(entries.filter(([, value]) => value !== undefined));
  return Object.keys(properties).length ? properties : undefined;
}

const pickAttributes = (element, names) => definedProperties(names.map(name => [name, element?.attributes[name]]));
const xlsxColor = element => pickAttributes(element, ['rgb', 'theme', 'indexed', 'auto', 'tint']);
const explicitFalse = value => value === '0' || value === 'false';

function worksheetFont(font) {
  if (!font) return undefined;
  const fields = new Map(children(font.inner).map(node => [node.name, node]));
  const flags = [['bold', 'b'], ['italic', 'i'], ['strike', 'strike']].flatMap(([name, tag]) => {
    const attributes = fields.get(tag)?.attributes;
    if (!attributes) return [];
    const value = attributes.val;
    if (explicitFalse(value)) return [[name, false]];
    return value === undefined || value === '1' || value === 'true' ? [[name, true]] : [];
  });
  const underline = fields.get('u')?.attributes;
  return definedProperties([
    ['name', fields.get('name')?.attributes.val], ['size', fields.get('sz')?.attributes.val], ...flags,
    ['underline', underline && (underline.val ?? 'single')], ['verticalAlign', fields.get('vertAlign')?.attributes.val],
    ['color', xlsxColor(fields.get('color'))],
  ]);
}

function worksheetFill(fill) {
  const pattern = first(fill?.inner ?? '', 'patternFill');
  if (!pattern) return undefined;
  return definedProperties([
    ['patternType', pattern.attributes.patternType],
    ['foreground', xlsxColor(first(pattern.inner, 'fgColor'))],
    ['background', xlsxColor(first(pattern.inner, 'bgColor'))],
  ]);
}

const borderSides = new Set(['left', 'right', 'top', 'bottom', 'start', 'end', 'diagonal', 'vertical', 'horizontal']);
function worksheetBorders(border) {
  if (!border) return undefined;
  const sides = children(border.inner).filter(side => borderSides.has(side.name)).map(side => [side.name, definedProperties([
    ['style', side.attributes.style], ['color', xlsxColor(first(side.inner, 'color'))],
  ])]);
  return definedProperties([...sides, ['diagonalUp', border.attributes.diagonalUp], ['diagonalDown', border.attributes.diagonalDown]]);
}

const worksheetAlignment = node => pickAttributes(node,
  ['horizontal', 'vertical', 'wrapText', 'textRotation', 'indent', 'relativeIndent', 'shrinkToFit', 'readingOrder', 'justifyLastLine']);

function differentialFormatting(node) {
  if (!node) return undefined;
  return definedProperties([
    ['font', worksheetFont(first(node.inner, 'font'))], ['fill', worksheetFill(first(node.inner, 'fill'))],
    ['borders', worksheetBorders(first(node.inner, 'border'))], ['alignment', worksheetAlignment(first(node.inner, 'alignment'))],
    ['numberFormat', pickAttributes(first(node.inner, 'numFmt'), ['numFmtId', 'formatCode'])],
  ]);
}

const conditionalRuleAttributes = ['type', 'priority', 'operator', 'stopIfTrue', 'dxfId', 'text', 'timePeriod',
  'rank', 'percent', 'bottom', 'aboveAverage', 'equalAverage', 'stdDev'];

function* conditionalGroups(worksheet) {
  yield* nodes(worksheet.inner, 'conditionalFormatting');
  for (const extension of nodes(first(worksheet.inner, 'extLst')?.inner ?? '', 'ext')) {
    yield* nodes(first(extension.inner, 'x14:conditionalFormattings')?.inner ?? '', 'x14:conditionalFormatting');
  }
}

function conditionalRanges(group) {
  const references = (group.name === 'x14:conditionalFormatting'
    ? textOf(first(group.inner, 'xm:sqref')) : group.attributes.sqref)?.trim();
  if (!references) invalid();
  return references.split(/\s+/u);
}

function conditionalColorScale(element, prefix) {
  if (!element) return undefined;
  const thresholds = nodes(element.inner, `${prefix}cfvo`).map(threshold => {
    const formula = first(threshold.inner, 'xm:f');
    return { ...pickAttributes(threshold, ['type', 'val', 'gte']), ...(formula && { formula: textOf(formula) }) };
  });
  // Thresholds and colors each have an export order. Keep the two arrays
  // instead of inventing correspondences for an incomplete color scale.
  const colors = nodes(element.inner, `${prefix}color`).map(color => xlsxColor(color) ?? {});
  return { thresholds, colors };
}

export function* exportedWorkbookFormatRules(archive, sheetName) {
  const read = openOfficeParts(archive);
  const sheets = workbookSheets(read).filter(sheet => sheetName === undefined || sheetName === sheet.name);
  if (sheetName !== undefined && !sheets.length) throw Error('EDITORS_TARGET_UNVERIFIED');
  let styles;
  function readDifferential(id) {
    if (!/^\d+$/u.test(id ?? '')) return undefined;
    if (!styles) {
      const stylesheet = read.has('xl/styles.xml') ? first(read('xl/styles.xml'), 'styleSheet') : undefined;
      styles = nodes(first(stylesheet?.inner ?? '', 'dxfs')?.inner ?? '', 'dxf');
    }
    return styles[Number(id)];
  }
  for (const { name: sheet, index: sheetIndex, part, chartSheet } of sheets) {
    if (chartSheet) continue;
    const worksheet = readWorkbookSheet(read, part);
    for (const group of conditionalGroups(worksheet)) {
      const extended = group.name === 'x14:conditionalFormatting';
      const prefix = extended ? 'x14:' : '';
      const ranges = conditionalRanges(group);
      for (const rule of nodes(group.inner, `${prefix}cfRule`)) {
        // Expose the stored rule and formatting, never its calculated result.
        // OOXML differential style indices and theme colors stay export-local.
        const style = differentialFormatting(first(rule.inner, `${prefix}dxf`) ?? readDifferential(rule.attributes.dxfId));
        const formulas = nodes(rule.inner, extended ? 'xm:f' : 'formula').map(textOf);
        const colorScale = conditionalColorScale(first(rule.inner, `${prefix}colorScale`), prefix);
        yield { sheet, sheetIndex, ranges, ...pickAttributes(rule, conditionalRuleAttributes),
          ...(formulas.length && { formulas }), ...(style && { style }), ...(colorScale && { colorScale }) };
      }
    }
  }
}

const sheetHorizontalAlign = new Map([['left', 'LEFT'], ['center', 'CENTER'], ['right', 'RIGHT']]);
const sheetVerticalAlign = new Map([['top', 'TOP'], ['center', 'MIDDLE'], ['bottom', 'BOTTOM']]);
const sheetBorderStyles = new Map([['thin', 'SOLID'], ['medium', 'SOLID_MEDIUM'], ['thick', 'SOLID_THICK'],
  ['dotted', 'DOTTED'], ['dashed', 'DASHED'], ['double', 'DOUBLE']]);
// These standard OOXML built-ins have a known category. A custom format
// contributes its recorded pattern without inferring a category or locale.
const sheetNumberTypes = new Map([[1, 'NUMBER'], [2, 'NUMBER'], [3, 'NUMBER'], [4, 'NUMBER'],
  [9, 'PERCENT'], [10, 'PERCENT'], [11, 'SCIENTIFIC'], [14, 'DATE'], [15, 'DATE'], [16, 'DATE'], [17, 'DATE'],
  [18, 'TIME'], [19, 'TIME'], [20, 'TIME'], [21, 'TIME'], [22, 'DATE_TIME'], [49, 'TEXT']]);

function sheetColorStyle(color) {
  const opaqueRgb = !color?.tint && /^FF([a-f0-9]{6})$/iu.exec(color?.rgb ?? '');
  if (!opaqueRgb) return undefined;
  const rgb = opaqueRgb[1];
  return { rgbColor: Object.fromEntries(['red', 'green', 'blue'].map((channel, index) =>
    [channel, Number.parseInt(rgb.slice(index * 2, index * 2 + 2), 16) / 255])) };
}

function sheetCellFormat(format, numberFormat) {
  const { font, fill, borders, alignment } = format ?? {};
  const borderFormats = borders && definedProperties(['top', 'bottom', 'left', 'right'].map(side => {
    const style = sheetBorderStyles.get(borders[side]?.style);
    const colorStyle = sheetColorStyle(borders[side]?.color);
    return [side, style && { style, ...(colorStyle && { colorStyle }) }];
  }));
  const fontSize = Number(font?.size);
  const underline = font?.underline === 'single' ? true : font?.underline === 'none' ? false : undefined;
  const textFormat = font && definedProperties([
    ['fontFamily', font.name], ['fontSize', Number.isSafeInteger(fontSize) && fontSize > 0 ? fontSize : undefined],
    ['bold', font.bold], ['italic', font.italic], ['strikethrough', font.strike],
    ['underline', underline], ['foregroundColorStyle', sheetColorStyle(font.color)],
  ]);
  return definedProperties([
    ['numberFormat', numberFormat], ['textFormat', textFormat],
    ['backgroundColorStyle', fill?.patternType === 'solid' ? sheetColorStyle(fill.foreground) : undefined],
    ['borders', borderFormats], ['horizontalAlignment', sheetHorizontalAlign.get(alignment?.horizontal)],
    ['verticalAlignment', sheetVerticalAlign.get(alignment?.vertical)],
    ['wrapStrategy', ['1', 'true'].includes(alignment?.wrapText) ? 'WRAP' : undefined],
  ]);
}

function sheetFormatOverrides(format, defaults) {
  // The XF can repeat the entire font/border record when a single property
  // changes. Compare these fields individually, keeping colors atomic.
  const differs = (value, inherited) => !inherited.some(entry => JSON.stringify(entry) === JSON.stringify(value));
  return definedProperties(Object.entries(format ?? {}).map(([key, value]) => {
    const inherited = defaults.map(base => base?.[key]);
    if (key === 'textFormat' || key === 'borders') {
      return [key, definedProperties(Object.entries(value).filter(([field, entry]) =>
        differs(entry, inherited.map(base => base?.[field]))))];
    }
    return [key, differs(value, inherited) ? value : undefined];
  }));
}

function xlsxFormatting(stylesheet, records, formatCodes) {
  const styleParts = stylesheet?.inner ?? '';
  const fonts = nodes(first(styleParts, 'fonts')?.inner ?? '', 'font');
  const fills = nodes(first(styleParts, 'fills')?.inner ?? '', 'fill');
  const borders = nodes(first(styleParts, 'borders')?.inner ?? '', 'border');
  const cached = new Map();
  const referenced = (catalog, reference) => /^\d+$/u.test(reference ?? '') ? catalog[Number(reference)] : undefined;
  function readFormat(record, honorApply) {
    const { attributes, inner } = record;
    const applied = key => !honorApply || !explicitFalse(attributes[key]);
    // These are fields recorded by the export, including unresolved theme
    // colors. Do not invent a default style or evaluate named/conditional
    // formatting and do not report an explicitly disabled override.
    return definedProperties([
      ['font', applied('applyFont') ? worksheetFont(referenced(fonts, attributes.fontId)) : undefined],
      ['fill', applied('applyFill') ? worksheetFill(referenced(fills, attributes.fillId)) : undefined],
      ['borders', applied('applyBorder') ? worksheetBorders(referenced(borders, attributes.borderId)) : undefined],
      ['alignment', applied('applyAlignment') ? worksheetAlignment(first(inner, 'alignment')) : undefined],
    ]);
  }
  function style(index) {
    if (!cached.has(index)) cached.set(index, readFormat(records[index], true));
    return cached.get(index);
  }
  const enteredFormats = new Map();
  const inheritedFormats = new Map();
  let baseRecords;
  function projection(record, honorApply) {
    const { numFmtId, applyNumberFormat } = record.attributes;
    const id = integer(numFmtId, -1);
    const pattern = formatCodes.get(id);
    const type = pattern === undefined ? sheetNumberTypes.get(id) : undefined;
    const numberFormat = honorApply && explicitFalse(applyNumberFormat) ? undefined
      : definedProperties([['type', type], ['pattern', pattern]]);
    return sheetCellFormat(readFormat(record, honorApply), numberFormat);
  }
  function inheritedFormat(record) {
    if (!record) return undefined;
    if (!inheritedFormats.has(record)) inheritedFormats.set(record, projection(record, false));
    return inheritedFormats.get(record);
  }
  function baseRecord(record) {
    baseRecords ??= nodes(first(styleParts, 'cellStyleXfs')?.inner ?? '', 'xf');
    const { xfId } = record.attributes;
    return xfId === undefined ? records[0] : referenced(baseRecords, xfId);
  }
  function entered(index, formula, rowStyle, columnStyle) {
    const record = records[index];
    if (index <= 0 || !record) return undefined;
    const base = baseRecord(record);
    if (!base) return undefined;
    if (!enteredFormats.has(record)) enteredFormats.set(record, projection(record, true));
    const overrides = sheetFormatOverrides(enteredFormats.get(record),
      [base, records[0], records[rowStyle], records[columnStyle]].map(inheritedFormat));
    // When Google materializes a formula's inferred number format into the
    // file, the cell XF cannot establish which number format was entered.
    if (formula && overrides) delete overrides.numberFormat;
    return overrides && Object.keys(overrides).length ? overrides : undefined;
  }
  const effectiveFormats = new Map();
  function effective(index) {
    if (index === 0) return undefined;
    if (effectiveFormats.has(index)) return effectiveFormats.get(index);
    const record = records[index];
    if (!record) throw Error('EDITORS_EXPORT_UNVERIFIED');
    // Unlike direct overrides, the rendered XF retains the number format
    // chosen for a formula result. A disabled component uses its base XF.
    // Compare with the workbook default only, since formatting applied to a
    // row/column also affects what a user sees in a cell.
    const base = baseRecord(record);
    if (!base) throw Error('EDITORS_EXPORT_UNVERIFIED');
    // Resolve the IDs before conversion. An explicit zero can clear a named
    // style's fill or number pattern and then project to no visible property.
    // Merging two already converted objects would resurrect the cleared value.
    const attributes = { ...record.attributes };
    for (const [id, flag] of [['fontId', 'applyFont'], ['fillId', 'applyFill'],
      ['borderId', 'applyBorder'], ['numFmtId', 'applyNumberFormat']]) {
      if (attributes[id] === undefined || explicitFalse(attributes[flag])) attributes[id] = base.attributes[id];
    }
    const inner = explicitFalse(attributes.applyAlignment) || !first(record.inner, 'alignment') ? base.inner : record.inner;
    const format = sheetFormatOverrides(projection({ attributes, inner }, false), [inheritedFormat(records[0])]);
    effectiveFormats.set(index, format);
    return format;
  }
  return { style, entered, effective };
}

function arrayFormulaFollowers(rows, bounds) {
  const followers = new Set();
  if (!/\st\s*=\s*(["'])array\1/u.test(rows)) return followers;
  for (const row of nodes(rows, 'row')) {
    for (const cell of nodes(row.inner, 'c')) {
      const { attributes } = first(cell.inner, 'f') ?? {};
      if (attributes?.t !== 'array') continue;
      if (!attributes.ref) throw Error('EDITORS_EXPORT_UNVERIFIED');
      const overlap = worksheetIntersection(attributes.ref, bounds);
      if (!overlap) continue;
      // The master can precede the requested rectangle. XLSX can store
      // the rest of the group's calculated results as bare cell values.
      for (let followerRow = overlap.top; followerRow <= overlap.bottom; followerRow++) {
        for (let column = overlap.left; column <= overlap.right; column++) {
          const address = lettersForColumn(column) + followerRow;
          if (address !== cell.attributes.r) followers.add(address);
        }
      }
    }
  }
  return followers;
}

function worksheetColumnStyles(worksheet, { startColumn, endColumn }) {
  const styles = new Map();
  for (const { attributes } of nodes(first(worksheet.inner, 'cols')?.inner ?? '', 'col')) {
    if (attributes.style === undefined) continue;
    const start = Math.max(startColumn, integer(attributes.min));
    const end = Math.min(endColumn, integer(attributes.max));
    if (start > end) continue;
    const style = integer(attributes.style);
    for (let column = start; column <= end; column++) styles.set(column, style);
  }
  return styles;
}

function* sheetCells(read, part, worksheet, range, {
  includeAnnotations = false, includeValidation = false, includeFormatting = false, cellFields, cellPaths, displayedRanges,
  annotationFields = cellFields, includeEffectiveFormat = cellFields?.has('effectiveFormat'), ...rangeOptions
} = {}) {
  const bounds = parseRange(range, rangeOptions);
  if (includeEffectiveFormat) {
    // The export records the rules, not which ones won. A rule outside the
    // selected rectangle cannot affect this read. Check both XLSX encodings.
    for (const group of conditionalGroups(worksheet)) {
      if (conditionalRanges(group).some(reference => worksheetIntersection(reference, bounds))) {
        throw Error('EDITORS_EXPORT_UNVERIFIED');
      }
    }
  }
  const includeNotes = annotationFields ? annotationFields.has('note') : includeAnnotations;
  const includeHyperlinks = annotationFields ? annotationFields.has('hyperlink') : includeAnnotations;
  const includeFormulaHyperlinks = annotationFields?.has('hyperlink');
  const includeCellValidation = annotationFields?.has('dataValidation');
  const annotations = includeNotes || includeHyperlinks
    ? worksheetCellAnnotations(read, part, worksheet, bounds, { includeNotes, includeHyperlinks })
    : includeEffectiveFormat || includeCellValidation ? new Map() : undefined;
  if (includeCellValidation) addCellValidations(annotations, worksheet, bounds, cellPaths);
  const annotatedEntries = annotations ? [] : undefined;
  const includeValues = !cellFields || cellFields.has('userEnteredValue');
  const includeEffective = cellFields?.has('effectiveValue');
  const includeEffectiveString = includeEffective && (!cellPaths || cellPaths.has('effectiveValue.stringValue'));
  const includeDisplay = displayedRanges !== undefined;
  const includeEnteredFormat = cellFields?.has('userEnteredFormat');
  const columnStyles = includeEnteredFormat || includeEffectiveFormat ? worksheetColumnStyles(worksheet, bounds) : undefined;
  const rowStyles = includeEffectiveFormat ? new Map() : undefined;
  const strings = new Map();
  let stringTable;
  let styles, formatting;
  function sharedString(index) {
    stringTable ??= nodes(first(read('xl/sharedStrings.xml'), 'sst')?.inner ?? '', 'si');
    if (!stringTable[index]) invalid();
    if (!strings.has(index)) strings.set(index, flatText(stringTable[index].inner, 't', {}));
    return strings.get(index);
  }
  function applyStyle(entry, index, formula, rowStyle, columnStyle) {
    const visibleIndex = index ?? rowStyle ?? columnStyle;
    if (visibleIndex === undefined) return;
    if (!read.has('xl/styles.xml')) {
      if (includeEffectiveFormat && visibleIndex !== 0) throw Error('EDITORS_EXPORT_UNVERIFIED');
      return;
    }
    if (!styles) {
      const root = first(read('xl/styles.xml'), 'styleSheet');
      const formats = new Map(nodes(first(root?.inner ?? '', 'numFmts')?.inner ?? '', 'numFmt')
        .map(({ attributes }) => [integer(attributes.numFmtId), attributes.formatCode]));
      const records = nodes(first(root?.inner ?? '', 'cellXfs')?.inner ?? '', 'xf');
      styles = records.map(({ attributes }) => {
        const numberFormatId = integer(attributes.numFmtId);
        return { numberFormatId, ...(formats.has(numberFormatId) ? { numberFormat: formats.get(numberFormatId) } : {}) };
      });
      if (includeFormatting || includeEnteredFormat || includeEffectiveFormat) formatting = xlsxFormatting(root, records, formats);
    }
    if (includeEffectiveFormat) {
      const format = formatting.effective(visibleIndex);
      if (format) entry.effectiveFormat = format;
    }
    if (index === undefined) return;
    if (includeEnteredFormat) {
      const format = formatting.entered(index, formula, rowStyle, columnStyle);
      if (format) entry.userEnteredFormat = format;
    } else if (!cellFields && styles[index]) {
      Object.assign(entry, styles[index]);
      const format = includeFormatting && formatting.style(index);
      if (format) entry.format = format;
    }
  }
  const seen = new Set();
  const rows = first(worksheet.inner, 'sheetData')?.inner ?? '';
  const readFormula = worksheetFormulaReader(rows);
  // A hyperlink mask also needs cell records because Google stores a
  // HYPERLINK formula without a separate XLSX hyperlink relationship.
  const includeCellRecords = includeValues || includeEffective || includeDisplay || includeEnteredFormat
    || includeEffectiveFormat || includeFormulaHyperlinks;
  const sheetRows = includeCellRecords ? nodes(rows, 'row') : [];
  let rowsByIndex;
  const referencedRows = new Map();
  function readReferencedText(address) {
    const rowIndex = Number(address.replace(/^[A-Z]+/u, ''));
    // The address can be outside the projected rectangle. Read it only
    // within the same worksheet and memoize rows shared by several links.
    rowsByIndex ??= Map.groupBy(sheetRows, row => integer(row.attributes.r));
    if (!referencedRows.has(rowIndex)) {
      const candidates = rowsByIndex.get(rowIndex) ?? [];
      if (candidates.length > 1) invalid();
      referencedRows.set(rowIndex, Map.groupBy(nodes(candidates[0]?.inner ?? '', 'c'), node => node.attributes.r));
    }
    const matches = referencedRows.get(rowIndex).get(address) ?? [];
    if (matches.length > 1) invalid();
    const source = matches[0];
    if (!source) return undefined;
    const type = source.attributes.t;
    if (type === 'inlineStr') return flatText(first(source.inner, 'is')?.inner ?? '', 't', {});
    const raw = first(source.inner, 'v');
    if (type === 's' && raw?.inner) return sharedString(integer(textOf(raw)));
    if (type === 'str' && raw?.inner) return textOf(raw);
  }
  const followers = cellFields && includeCellRecords ? arrayFormulaFollowers(rows, bounds) : undefined;
  for (const row of sheetRows) {
    const rowIndex = integer(row.attributes.r);
    if (rowIndex && (rowIndex < bounds.startRow || rowIndex > bounds.endRow)) continue;
    const rowStyle = columnStyles && ['1', 'true'].includes(row.attributes.customFormat)
      ? integer(row.attributes.s, -1) : undefined;
    if (rowStyle !== undefined) rowStyles?.set(rowIndex, rowStyle);
    for (const cell of nodes(row.inner, 'c')) {
      const address = cell.attributes.r;
      const { startRow, startColumn } = parseRange(address);
      if (startRow < bounds.startRow || startRow > bounds.endRow
        || startColumn < bounds.startColumn || startColumn > bounds.endColumn) continue;
      if (seen.has(address)) invalid();
      seen.add(address);
      const formula = first(cell.inner, 'f');
      const follower = !formula && followers?.has(address);
      const entry = { cell: address, ...annotations?.get(address) };
      annotations?.delete(address);
      const needsValue = includeEffective || includeValues && !follower;
      const type = cell.attributes.t ?? 'n';
      const readFormulaLink = includeFormulaHyperlinks && formula && !entry.hyperlink && type === 'str';
      const raw = needsValue || includeDisplay || readFormulaLink ? first(cell.inner, 'v') : undefined;
      if (includeDisplay && (formula || follower || raw?.inner || type === 'str' && raw || first(cell.inner, 'is'))) {
        entry.hasDisplayedValue = true;
      }
      if (includeEffective && (formula || follower)) entry.calculated = true;
      // The text cache confirms that Sheets evaluated the formula. Exclude
      // an error cached as a string before inferring a clickable target.
      const linkHasValue = readFormulaLink && raw && !sheetErrorLabels.has(textOf(raw));
      const expression = formula && (includeValues || linkHasValue)
        ? readFormula(startColumn, startRow, formula.attributes, textOf(formula))
        : undefined;
      if (includeValues && formula) entry.formula = expression;
      if (linkHasValue) {
        const hyperlink = formulaHyperlink(expression, readReferencedText);
        if (hyperlink) entry.hyperlink = hyperlink;
      }
      if (needsValue) {
        // An Office date exported as ISO text cannot establish the Sheets
        // numeric date serial. Standard numeric date caches take the n path.
        if (includeEffective && !['inlineStr', 's', 'str', 'b', 'n', 'e'].includes(type)) {
          throw Error('EDITORS_EXPORT_UNVERIFIED');
        }
        if (type === 'inlineStr') entry.value = flatText(first(cell.inner, 'is')?.inner ?? '', 't', {});
        else if (raw?.inner) {
          const value = textOf(raw);
          if (type === 's') entry.value = sharedString(integer(value));
          else if (type === 'b') {
            if (!['0', '1'].includes(value)) invalid();
            entry.value = value === '1';
          } else if (type === 'n') {
            const numeric = Number(value);
            if (!Number.isFinite(numeric)) invalid();
            entry.value = numeric;
          } else {
            entry.value = value;
            if (type === 'e') entry.error = true;
          }
        } else if (type === 'str' && raw) entry.value = '';
      }
      if (includeEffectiveString && entry.calculated && type === 'str' && sheetErrorLabels.has(entry.value)) {
        // Google can serialize an actual formula error as an XLSX string
        // cache. A direct formula string literal proves the other case.
        // Numeric masks and CSV display do not assert this value is a string.
        const effectiveExpression = expression !== undefined ? expression
          : formula && readFormula(startColumn, startRow, formula.attributes, textOf(formula));
        if (effectiveExpression?.slice(1).trim() !== '"' + entry.value + '"') throw Error('EDITORS_EXPORT_UNVERIFIED');
      }
      if (includeEffectiveFormat || cell.attributes.s !== undefined && (includeEnteredFormat || !cellFields)) {
        const index = cell.attributes.s === undefined ? undefined : integer(cell.attributes.s, -1);
        applyStyle(entry, index, formula || follower, rowStyle, columnStyles?.get(startColumn));
      }
      if (Object.keys(entry).length === 1) continue;
      if (annotatedEntries) annotatedEntries.push({ row: startRow, column: startColumn, entry });
      else yield entry;
    }
  }
  if (includeEffectiveFormat && (columnStyles.size || rowStyles.size)) {
    // A formatted row or column can cover blanks without <c> records. Only
    // expand within this bounded request, merging with notes at the same
    // address. An explicit cell style (including style 0) already took priority.
    for (let row = bounds.startRow; row <= bounds.endRow; row++) {
      for (let column = bounds.startColumn; column <= bounds.endColumn; column++) {
        const address = lettersForColumn(column) + row;
        if (seen.has(address)) continue;
        const entry = annotations.get(address) ?? {};
        applyStyle(entry, undefined, undefined, rowStyles.get(row), columnStyles.get(column));
        if (entry.effectiveFormat) annotations.set(address, entry);
      }
    }
  }
  if (annotatedEntries) {
    // Notes, hyperlinks and validation may cover cells with no <c> entry.
    // Merge those cells in physical order before the caller applies its offset.
    for (const [cell, fields] of annotations) {
      const { startRow: row, startColumn: column } = parseRange(cell);
      annotatedEntries.push({ row, column, entry: { cell, ...fields } });
    }
    annotatedEntries.sort((left, right) => left.row - right.row || left.column - right.column);
    for (const { entry } of annotatedEntries) yield entry;
  }
  if (includeValidation) {
    // Range-level consumers (including write read-back) keep the original
    // XLSX operands and one record per rule, even for an entire column.
    for (const { rule, rectangles } of worksheetValidationRules(worksheet, bounds)) {
      yield { kind: 'dataValidation', ranges: rectangles.map(validationRange), ...rule };
    }
  }
}

const wordText = xml => flatText(xml, 'w:t', { 'w:tab': '\t', 'w:br': '\n', 'w:cr': '\n' });
const slideText = xml => flatText(xml, 'a:t', { 'a:br': '\n', 'a:tab': '\t' });
const paragraphRuns = (body, name, read) => nodes(body, name).map(item => read(item.inner)).join('\n');

// Office may use different namespace prefixes for the same chart elements.
const chartChildren = (element, name) => children(element?.inner ?? '')
  .filter(node => name === undefined || localName(node.name) === name);
const chartChild = (element, ...path) => path.reduce((parent, name) => chartChildren(parent, name)[0], element);

function chartRelatedPart(read, source, reference, type, directory) {
  const part = posix.join(posix.dirname(source), '_rels', posix.basename(source) + '.rels');
  const id = Object.entries(reference.attributes).find(([name]) => name.endsWith(':id'))?.[1];
  const root = chartChild({ inner: read(part) }, 'Relationships');
  const matches = chartChildren(root, 'Relationship').filter(({ attributes }) => attributes.Id === id);
  const link = matches[0]?.attributes;
  if (!id || matches.length !== 1 || !link.Type?.endsWith('/' + type) || !link.Target
      || (link.TargetMode && link.TargetMode !== 'Internal')) invalid();
  // Follow only the referenced part inside the bounded XLSX archive. Chart
  // sources and external relationships are never opened as files or URLs.
  const target = link.Target.startsWith('/') ? link.Target.slice(1) : posix.join(posix.dirname(source), link.Target);
  if (posix.dirname(target) !== directory || !/^[\w.-]+\.xml$/u.test(posix.basename(target))) invalid();
  return target;
}

function drawingCell(marker) {
  if (!marker) return undefined;
  const row = integer(textOf(chartChild(marker, 'row')));
  const column = integer(textOf(chartChild(marker, 'col')));
  return { row: row + 1, column: column + 1,
    ...definedProperties([['rowOffsetEmu', chartChild(marker, 'rowOff')?.inner],
      ['columnOffsetEmu', chartChild(marker, 'colOff')?.inner]]) };
}

function chartTitle(title) {
  const text = chartChild(title, 'tx');
  const reference = chartChild(text, 'strRef');
  const cache = chartChild(reference, 'strCache');
  const points = chartChildren(cache, 'pt');
  const rich = chartChild(text, 'rich');
  // A referenced title may have a cache or only a formula. Keep the formula
  // even when the displayed text cannot be recovered from this chart part.
  const paragraphs = chartChildren(rich, 'p').map(paragraph => chartChildren(paragraph)
    .map(run => localName(run.name) === 'br' ? '\n' : textOf(chartChild(run, 't'))).join(''));
  const formula = chartChild(reference, 'f');
  const cached = points.length ? points.map(point => textOf(chartChild(point, 'v'))).join('\n') : undefined;
  return definedProperties([
    ['title', rich ? paragraphs.join('\n') : cached], ['titleReference', formula && textOf(formula)],
  ]);
}

const seriesSources = ['tx', 'cat', 'val', 'xVal', 'yVal', 'bubbleSize'];
const seriesReferenceKinds = new Set(['strRef', 'numRef', 'multiLvlStrRef']);
function chartPlot(plot) {
  const series = chartChildren(plot, 'ser').map(item => {
    const references = {};
    for (const source of seriesSources) {
      const field = chartChild(item, source);
      const reference = chartChildren(field).find(child => seriesReferenceKinds.has(localName(child.name)));
      const formula = chartChild(reference, 'f');
      if (formula) references[source] = textOf(formula);
    }
    return { ...definedProperties([['exportIndex', chartChild(item, 'idx')?.attributes.val]]), references };
  });
  return { type: localName(plot.name), ...definedProperties([['barDirection', chartChild(plot, 'barDir')?.attributes.val]]),
    series };
}

export function* exportedWorkbookCharts(archive, sheetName, { summaryOnly = false } = {}) {
  const read = openOfficeParts(archive);
  const sheets = workbookSheets(read).filter(sheet => sheetName === undefined || sheetName === sheet.name);
  if (sheetName !== undefined && !sheets.length) throw Error('EDITORS_TARGET_UNVERIFIED');
  for (const { name: sheet, index: sheetIndex, part, chartSheet } of sheets) {
    const reference = chartChild(readWorkbookSheet(read, part, chartSheet), 'drawing');
    if (!reference) continue;
    const drawingPart = chartRelatedPart(read, part, reference, 'drawing', 'xl/drawings');
    const drawing = chartChild({ inner: read(drawingPart) }, 'wsDr');
    if (!drawing) invalid();
    for (const anchor of chartChildren(drawing)) {
      const frame = chartChild(anchor, 'graphicFrame');
      const chartReference = chartChild(frame, 'graphic', 'graphicData', 'chart');
      if (!chartReference) continue;
      const chartPart = chartRelatedPart(read, drawingPart, chartReference, 'chart', 'xl/charts');
      const chart = chartChild({ inner: read(chartPart) }, 'chartSpace', 'chart');
      if (!chart) invalid();
      const properties = chartChild(frame, 'nvGraphicFramePr', 'cNvPr');
      const { title, titleReference } = chartTitle(chartChild(chart, 'title'));
      // These identifiers are scoped to this export and sheet. They cannot
      // address an embedded chart in Google Sheets.
      const summary = {
        sheet, sheetIndex, ...(chartSheet && { chartSheet }),
        ...definedProperties([['exportId', properties?.attributes.id], ['title', title]]),
      };
      if (summaryOnly) {
        yield summary;
        continue;
      }
      yield {
        ...summary,
        ...definedProperties([['exportName', properties?.attributes.name], ['titleReference', titleReference]]),
        anchor: { type: localName(anchor.name), ...definedProperties([
          ['start', drawingCell(chartChild(anchor, 'from'))], ['end', drawingCell(chartChild(anchor, 'to'))],
          ['positionEmu', pickAttributes(chartChild(anchor, 'pos'), ['x', 'y'])],
          ['sizeEmu', pickAttributes(chartChild(anchor, 'ext'), ['cx', 'cy'])],
        ]) },
        plots: chartChildren(chartChild(chart, 'plotArea')).filter(plot => localName(plot.name).endsWith('Chart')).map(chartPlot),
      };
    }
  }
}

function wordTable(body) {
  return nodes(body, 'w:tr').map(item => {
    let column = 1;
    return nodes(item.inner, 'w:tc').map(cell => {
      const properties = first(cell.inner, 'w:tcPr')?.inner ?? '';
      const columnSpan = integer(first(properties, 'w:gridSpan')?.attributes['w:val'], 1);
      const merge = first(properties, 'w:vMerge');
      const result = { column, columnSpan, text: paragraphRuns(cell.inner, 'w:p', wordText),
        ...(merge ? { verticalMerge: merge.attributes['w:val'] ?? 'continue' } : {}) };
      const nested = nodes(cell.inner, 'w:tbl');
      if (nested.length) result.tables = nested.map(table => wordTable(table.inner));
      column += columnSpan;
      return result;
    });
  });
}

function documentBody(read) {
  const document = first(read('word/document.xml'), 'w:document');
  const body = document && first(document.inner, 'w:body');
  if (!body) invalid();
  return body.inner;
}

function wordBlocks(fragment) {
  const blocks = [];
  let offset = 0;
  for (const block of children(fragment)) {
    if (block.name === 'w:p') {
      const text = wordText(block.inner);
      const props = first(block.inner, 'w:pPr');
      const style = props && first(props.inner, 'w:pStyle')?.attributes['w:val'];
      blocks.push({ kind: 'paragraph', text, offset, endOffset: offset + text.length,
        ...(style ? { style } : {}) });
      offset += text.length + 1;
    } else if (block.name === 'w:tbl') {
      blocks.push({ kind: 'table', rows: wordTable(block.inner) });
    }
  }
  return blocks;
}

export function exportedDocumentStructure(archive) {
  return wordBlocks(documentBody(openOfficeParts(archive)));
}

export function exportedPlainDocumentParagraphs(archive, options) {
  return exportedPlainDocumentLayout(archive, options)?.map(paragraph => paragraph.text) ?? null;
}

// A positional edit needs the complete plain paragraph sequence. A dropped
// table, field, drawing or tracked edit could shift the provider's indices.
export function exportedPlainDocumentLayout(archive, options) {
  const { paragraphs, complete } = exportedDocumentParagraphPrefix(archive, options);
  return complete && paragraphs.length ? paragraphs : null;
}

export function exportedDocumentParagraphPrefix(archive, { readBodyIndices = false } = {}) {
  const blocks = children(documentBody(openOfficeParts(archive)));
  if (blocks.at(-1)?.name === 'w:sectPr') blocks.pop();
  const controlCharacters = readBodyIndices ? /[\u0000-\u0008\u000a-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u;
  const paragraphs = [];
  for (const block of blocks) {
    const paragraph = plainDocumentParagraph(block, readBodyIndices, controlCharacters);
    // Stop at the first unmodelled block even if later paragraphs are plain.
    // The positions of any text after that block can no longer be proved.
    if (!paragraph) return { paragraphs, complete: false };
    paragraphs.push(paragraph);
  }
  return { paragraphs, complete: true };
}

function plainDocumentParagraph(paragraph, readBodyIndices, controlCharacters) {
  if (paragraph.name !== 'w:p') return null;
  const runs = children(paragraph.inner);
  const paragraphProperties = runs[0]?.name === 'w:pPr' ? runs.shift().inner : '';
  const properties = children(paragraphProperties);
  if (properties.some(property => ['w:sectPr', 'w:pPrChange'].includes(property.name))) return null;
  const numbering = properties.filter(property => property.name === 'w:numPr');
  let isListItem;
  for (const property of numbering) {
    // List level and numbering are paragraph formatting rather than
    // text. Keep tracked list changes out, and accept a plain list
    // marker only for a read corroborated by the same tab's TXT.
    if (!readBodyIndices) return null;
    const settings = children(property.inner);
    if (settings.some(node => !['w:ilvl', 'w:numId'].includes(node.name))) return null;
    // An explicit zero cancels inherited numbering. With no unique
    // direct ID the style may supply it, so leave membership unknown.
    const ids = settings.filter(node => node.name === 'w:numId');
    const id = ids[0]?.attributes['w:val'];
    if (numbering.length === 1 && ids.length === 1 && /^\d+$/u.test(id)) isListItem = !/^0+$/u.test(id);
  }
  const chunks = [];
  let hasHyperlink = false;
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    const end = runs[index + 1];
    // Google exports a heading anchor as two adjacent empty markers. This
    // pair spans zero characters, so it cannot change the read-only index.
    if (readBodyIndices && run.name === 'w:bookmarkStart' && run.inner === ''
      && end?.name === 'w:bookmarkEnd' && end.inner === ''
      && run.attributes['w:id'] !== undefined && run.attributes['w:id'] === end.attributes['w:id']) {
      index++;
      continue;
    }
    const isHyperlink = readBodyIndices && run.name === 'w:hyperlink';
    hasHyperlink ||= isHyperlink;
    // A native link formats its visible text. Use only its ordinary direct
    // runs and corroborate every character with TXT. The destination is data
    // outside this read, and edits still require the plain-document parser.
    for (const child of isHyperlink ? children(run.inner) : [run]) {
      const chunk = plainDocumentRun(child, readBodyIndices);
      if (!chunk) return null;
      if (!chunk.text) continue;
      // Word can rewrite run boundaries during an export. Adjacent runs
      // with the same direct properties represent a single styled span.
      const last = chunks.at(-1);
      if (last?.properties === chunk.properties) last.text += chunk.text;
      else chunks.push(chunk);
    }
  }
  const text = chunks.map(chunk => chunk.text).join('');
  // A soft line break would look like a paragraph separator in TXT.
  if (!text.isWellFormed() || controlCharacters.test(text)) return null;
  return { text, properties: paragraphProperties, chunks,
    ...(hasHyperlink && { hasHyperlink }), ...(isListItem !== undefined && { isListItem }) };
}

function plainDocumentRun(run, readBodyIndices) {
  if (run.name !== 'w:r') return null;
  const content = children(run.inner);
  const properties = content[0]?.name === 'w:rPr' ? content.shift().inner : '';
  if (children(properties).some(property => ['w:vanish', 'w:specVanish', 'w:webHidden', 'w:rPrChange'].includes(property.name))) return null;
  let text = '';
  for (const token of content) {
    if (readBodyIndices && token.name === 'w:tab' && token.inner === '') text += '\t';
    else if (token.name === 'w:t' && !token.inner.includes('<')) text += textOf(token);
    else return null;
  }
  return { text, properties };
}

// Paragraph formatting and direct formatting of its terminating mark are
// separate from the direct properties of the first or last text run.
export function exportedParagraphMarkStyle(paragraphProperties) {
  return {
    style: first(paragraphProperties, 'w:pStyle')?.attributes['w:val'],
    properties: first(paragraphProperties, 'w:rPr')?.inner ?? '',
  };
}

function wordBoolean(value) {
  if (['0', 'false', 'off'].includes(value)) return false;
  return ['1', 'true', 'on'].includes(value) ? true : undefined;
}

const wordSwitch = element => element && wordBoolean(element.attributes['w:val'] ?? 'true');

function exportedNamedParagraphStyle(archive) {
  const read = openOfficeParts(archive);
  const relationshipPart = 'word/_rels/document.xml.rels';
  const records = read.has(relationshipPart) ? relationshipRecords(read, relationshipPart) : [];
  const parts = records.filter(({ attributes }) => attributes.Type?.endsWith('/styles'));
  if (parts.length !== 1) throw Error('EDITORS_UI_UNSUPPORTED');
  const styles = nodes(wordLinkedPart(read, parts[0].attributes, /^\/?(?:word\/)?(styles\.xml)$/u, 'w:styles'), 'w:style')
    .filter(({ attributes }) => attributes['w:type'] === 'paragraph');
  return styleId => {
    const matches = styles.filter(({ attributes }) => styleId === undefined
      ? wordBoolean(attributes['w:default']) === true : attributes['w:styleId'] === styleId);
    if (matches.length !== 1) throw Error('EDITORS_UI_UNSUPPORTED');
    const [{ attributes, inner }] = matches;
    const custom = attributes['w:customStyle'];
    const id = attributes['w:styleId'];
    const name = first(inner, 'w:name')?.attributes['w:val']?.toLowerCase();
    // XML style IDs are package-local. A reference qualifies only when its
    // own linked definition matches a built-in ID and name, without a
    // custom-style marker. Default text needs the same evidence.
    if (custom !== undefined && wordBoolean(custom) !== false) throw Error('EDITORS_UI_UNSUPPORTED');
    if (id === 'Normal' && name === 'normal') return 'NORMAL_TEXT';
    if (styleId !== undefined) {
      if (id === 'Title' && name === 'title') return 'TITLE';
      if (id === 'Subtitle' && name === 'subtitle') return 'SUBTITLE';
      const heading = /^Heading([1-6])$/u.exec(id ?? '')?.[1];
      if (heading && name === 'heading ' + heading) return 'HEADING_' + heading;
    }
    throw Error('EDITORS_UI_UNSUPPORTED');
  };
}

const paragraphFlags = new Map([
  ['keepLinesTogether', 'keepLines'], ['keepWithNext', 'keepNext'],
  ['avoidWidowAndOrphan', 'widowControl'], ['pageBreakBefore', 'pageBreakBefore'],
]);

export function exportedDocumentParagraphStyleReader(archive, fields) {
  const named = fields.includes('namedStyleType') && exportedNamedParagraphStyle(archive);
  const gaps = ['spaceAbove', 'spaceBelow'];
  return properties => {
    const tags = children(properties);
    const field = name => {
      const items = tags.filter(node => node.name === 'w:' + name);
      if (items.length > 1) invalid();
      return items[0];
    };
    const value = name => field(name)?.attributes['w:val'];
    const flag = name => {
      const node = field(name);
      const result = wordSwitch(node);
      if (node && result === undefined) invalid();
      return result;
    };
    const style = {};
    for (const key of fields) {
      let projected;
      if (key === 'namedStyleType') {
        projected = named(value('pStyle'));
      } else if (key === 'alignment') {
        const alignment = value('jc');
        const rtl = flag('bidi') === true;
        const alignments = new Map([['start', 'START'], ['end', 'END'], ['center', 'CENTER'], ['both', 'JUSTIFIED'],
          ['left', rtl ? 'END' : 'START'], ['right', rtl ? 'START' : 'END']]);
        projected = alignments.get(alignment);
        if (alignment !== undefined && !projected) throw Error('EDITORS_UI_UNSUPPORTED');
      } else if (key === 'direction') {
        const rtl = flag('bidi');
        if (rtl !== undefined) projected = rtl ? 'RIGHT_TO_LEFT' : 'LEFT_TO_RIGHT';
      } else if (key === 'lineSpacing') {
        const spacing = field('spacing')?.attributes;
        if (spacing?.['w:line'] !== undefined) {
          // OOXML auto line spacing is in 240ths of a line. Exact and
          // minimum spacing measure points and have no percentage equivalent.
          if (spacing['w:lineRule'] && spacing['w:lineRule'] !== 'auto') throw Error('EDITORS_UI_UNSUPPORTED');
          projected = integer(spacing['w:line']) * 100 / 240;
        }
      } else if (paragraphFlags.has(key)) {
        projected = flag(paragraphFlags.get(key));
      }
      if (projected !== undefined) style[key] = projected;
    }
    for (const gap of gaps) {
      const whole = fields.includes(gap);
      const magnitude = whole || fields.includes(gap + '.magnitude');
      const unit = whole || fields.includes(gap + '.unit');
      if (!magnitude && !unit) continue;
      const spacing = field('spacing')?.attributes;
      const side = gap === 'spaceAbove' ? 'before' : 'after';
      if (spacing?.['w:' + side + 'Lines'] !== undefined
        || wordBoolean(spacing?.['w:' + side + 'Autospacing']) === true) throw Error('EDITORS_UI_UNSUPPORTED');
      const twips = spacing?.['w:' + side];
      if (twips !== undefined) style[gap] = { ...(magnitude && { magnitude: integer(twips) / 20 }), ...(unit && { unit: 'PT' }) };
    }
    return style;
  };
}

function wordRunStyle(properties) {
  if (!properties) return undefined;
  const fields = new Map(children(properties.inner).map(node => [node.name, node]));
  const field = name => fields.get('w:' + name);
  const value = name => field(name)?.attributes['w:val'];
  const flag = name => wordSwitch(field(name));
  const color = field('color');
  const font = field('rFonts');
  const size = value('sz');
  // rPr contains direct declarations. Keep the character-style and theme
  // references separate from explicit values. Resolving their inheritance
  // would also require the paragraph, document defaults and table style.
  return definedProperties([
    ['characterStyle', value('rStyle')], ['bold', flag('b')], ['italic', flag('i')],
    ['strike', flag('strike')], ['doubleStrike', flag('dstrike')], ['smallCaps', flag('smallCaps')],
    ['underline', value('u')], ['highlight', value('highlight')], ['verticalAlign', value('vertAlign')],
    ['fontSizePt', /^\d{1,5}$/u.test(size ?? '') ? Number(size) / 2 : undefined],
    ['font', definedProperties([
      ['ascii', font?.attributes['w:ascii']], ['highAnsi', font?.attributes['w:hAnsi']],
      ['eastAsia', font?.attributes['w:eastAsia']], ['complexScript', font?.attributes['w:cs']],
      ['asciiTheme', font?.attributes['w:asciiTheme']], ['highAnsiTheme', font?.attributes['w:hAnsiTheme']],
      ['eastAsiaTheme', font?.attributes['w:eastAsiaTheme']], ['complexScriptTheme', font?.attributes['w:cstheme']],
    ])],
    ['color', definedProperties([
      ['value', color?.attributes['w:val']], ['theme', color?.attributes['w:themeColor']],
      ['tint', color?.attributes['w:themeTint']], ['shade', color?.attributes['w:themeShade']],
    ])],
  ]);
}

const wordContentWrappers = new Set(['w:ins', 'w:moveTo', 'w:smartTag', 'w:customXml', 'w:fldSimple']);
function* wordContentChildren(fragment) {
  for (const element of children(fragment)) {
    // These wrappers retain their nested content. Deleted runs and the
    // source of a tracked move remain outside this view.
    if (wordContentWrappers.has(element.name)) yield* wordContentChildren(element.inner);
    else if (element.name === 'w:sdt') {
      yield* wordContentChildren(first(element.inner, 'w:sdtContent')?.inner ?? '');
    } else yield element;
  }
}

function* wordParagraphRuns(fragment, readLink, hyperlink) {
  for (const element of wordContentChildren(fragment)) {
    const { name, attributes, inner } = element;
    if (name === 'w:r') {
      let text = '', properties;
      // Only direct text, tabs and line breaks belong to this run. A drawing
      // can contain a separate text box and a field may contain instructions.
      for (const child of children(inner)) {
        if (child.name === 'w:t') text += textOf(child);
        else if (child.name === 'w:tab') text += '\t';
        else if (child.name === 'w:br' || child.name === 'w:cr') text += '\n';
        else if (child.name === 'w:rPr') properties = child;
      }
      if (text) yield { text, ...definedProperties([['style', wordRunStyle(properties)], ['hyperlink', hyperlink]]) };
    } else if (name === 'w:hyperlink') {
      yield* wordParagraphRuns(inner, readLink, readLink(attributes));
    }
  }
}

function* wordBlockTextRuns(fragment, readLink, parent = []) {
  let block = 0;
  for (const element of wordContentChildren(fragment)) {
    if (element.name === 'w:p') {
      const path = [...parent, ++block];
      let offset = 0;
      for (const { text, ...properties } of wordParagraphRuns(element.inner, readLink)) {
        // A single run may fill a whole chapter. Split text independently
        // of formatting so pageExport can advance through that run.
        for (let start = 0; start < text.length;) {
          let end = Math.min(start + 1500, text.length);
          if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end--;
          const endOffset = offset + end - start;
          yield { path, offset, endOffset, text: text.slice(start, end), ...properties };
          offset = endOffset;
          start = end;
        }
      }
    } else if (element.name === 'w:tbl') {
      const path = [...parent, ++block];
      for (const [row, entry] of nodes(element.inner, 'w:tr').entries()) {
        for (const [cell, content] of nodes(entry.inner, 'w:tc').entries()) {
          yield* wordBlockTextRuns(content.inner, readLink, [...path, row + 1, cell + 1]);
        }
      }
    }
  }
}

export function* exportedDocumentTextRuns(archive) {
  const read = openOfficeParts(archive);
  const relationshipPart = 'word/_rels/document.xml.rels';
  let relationships;
  const readLink = attributes => {
    const anchor = attributes['w:anchor'];
    const relationshipId = attributes['r:id'];
    let target;
    if (relationshipId) {
      // Bookmark-only links need no relationship part. External links are
      // textual targets in the archive and never authorize navigation.
      if (!relationships) {
        relationships = new Map();
        const parts = read.has(relationshipPart) ? relationshipRecords(read, relationshipPart) : [];
        for (const { attributes: link } of parts) {
          relationships.set(link.Id, relationships.has(link.Id) ? null : link);
        }
      }
      const link = relationships.get(relationshipId);
      if (link?.Type?.endsWith('/hyperlink') && link.TargetMode === 'External') target = link.Target;
    }
    return definedProperties([['target', target], ['anchor', anchor]]);
  };
  yield* wordBlockTextRuns(documentBody(read), readLink);
}

/** Resolve internal relationships relative to the declaring part, inside the
 * downloaded archive only. Original Office files may use arbitrary part names.
 * The two standard type URIs cover Transitional and Strict OOXML packages. */
function originalOfficeTargets(read, source, type) {
  const part = source ? posix.join(posix.dirname(source), '_rels', posix.basename(source) + '.rels') : '_rels/.rels';
  const targets = new Map(), ids = new Set();
  for (const { attributes: { Type, Id, Target, TargetMode } } of read.has(part) ? relationshipRecords(read, part) : []) {
    // IDs are unique within the relationship part, including links of other
    // types. A duplicate target key cannot identify a worksheet or slide.
    if (!Id || ids.has(Id)) invalid();
    ids.add(Id);
    if (Type !== 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + type
        && Type !== 'http://purl.oclc.org/ooxml/officeDocument/relationships/' + type) continue;
    if (!Target || TargetMode && TargetMode !== 'Internal'
        || /^[a-z][a-z0-9+.-]*:|^\/\/|[?#\\]/iu.test(Target)) invalid();
    const target = posix.normalize(Target.startsWith('/') ? Target.slice(1) : posix.join(posix.dirname(source), Target));
    if (target === '..' || target.startsWith('../')) invalid();
    targets.set(Id, target);
  }
  return targets;
}

function originalOfficeMain(read, contentType, { allowExtensionDefault = false } = {}) {
  const main = originalOfficeTargets(read, '', 'officeDocument');
  if (main.size !== 1) invalid();
  const [part] = main.values();
  const types = first(read('[Content_Types].xml'), 'Types');
  let matches = types && nodes(types.inner, 'Override').filter(node => node.attributes.PartName === '/' + part);
  // Some Excel writers declare the workbook through the default for its
  // extension. An explicit part override always wins, including a wrong one.
  if (allowExtensionDefault && matches?.length === 0) {
    const extension = posix.extname(part).slice(1).toLowerCase();
    matches = nodes(types.inner, 'Default').filter(node => node.attributes.Extension?.toLowerCase() === extension);
  }
  if (matches?.length !== 1 || matches[0].attributes.ContentType !== contentType) invalid();
  return { part, xml: read(part) };
}

const spreadsheetNamespaces = new Set(['http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main']);
const officeRelNamespaces = new Set(['http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships']);
const unsupportedWorkbook = () => { throw Error('EDITORS_UI_UNSUPPORTED'); };
// ST_Xstring escapes UTF-16 code units. A literal escape starts with an
// escaped underscore, so decode once without revisiting the replacement.
const originalXstring = value => value.replace(/_x([0-9a-f]{4})_/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

// Original Office writers choose their own prefixes. Resolve just the
// elements used by the projection and carry their in-scope namespaces.
function spreadsheetChildren(parent) {
  return children(parent.inner).map(node => {
    const declarations = Object.entries(node.attributes).filter(([key]) => key === 'xmlns' || key.startsWith('xmlns:'));
    const namespaces = declarations.length ? { ...parent.namespaces, ...Object.fromEntries(declarations) } : parent.namespaces;
    const colon = node.name.indexOf(':');
    const ns = namespaces?.[colon < 0 ? 'xmlns' : 'xmlns:' + node.name.slice(0, colon)];
    const name = localName(node.name);
    if (name === 'AlternateContent') unsupportedWorkbook();
    return { ...node, name: spreadsheetNamespaces.has(ns) ? name : null, namespaces };
  });
}
function spreadsheetChild(parent, name) {
  const matches = spreadsheetChildren(parent).filter(child => child.name === name);
  if (matches.length > 1) invalid();
  return matches[0];
}

function spreadsheetText(node) {
  if (node.inner.includes('<')) unsupportedWorkbook();
  return originalXstring(textOf(node));
}

function originalStringItem(item) {
  let text = '';
  for (const child of spreadsheetChildren(item)) {
    if (child.name === 't') text += spreadsheetText(child);
    else if (child.name === 'r') {
      const t = spreadsheetChild(child, 't');
      if (!t) invalid();
      text += spreadsheetText(t);
    } else if (!['rPh', 'phoneticPr'].includes(child.name)) unsupportedWorkbook();
  }
  return text;
}

function originalStoredCell(cell, sharedString) {
  const fields = spreadsheetChildren(cell);
  const formula = fields.find(f => f.name === 'f'), raw = fields.find(f => f.name === 'v'), inline = fields.find(f => f.name === 'is');
  if (fields.some(f => !['f', 'v', 'is', 'extLst'].includes(f.name))) unsupportedWorkbook();
  if (new Set(fields.map(f => f.name)).size !== fields.length || raw && inline) invalid();
  if (cell.attributes.vm !== undefined || cell.attributes.cm !== undefined) unsupportedWorkbook();
  const type = cell.attributes.t ?? 'n';
  let value;
  if (type === 'inlineStr') {
    if (raw || formula) invalid();
    if (inline) value = originalStringItem(inline);
  } else {
    if (inline) invalid();
    if (!['n', 's', 'str', 'b', 'd', 'e'].includes(type)) unsupportedWorkbook();
    if (raw && (raw.inner !== '' || type === 'str')) {
      const stored = spreadsheetText(raw);
      if (type === 's') value = sharedString(integer(stored));
      else if (type === 'str') value = stored;
      else if (type === 'b') {
        if (!['0', '1', 'true', 'false'].includes(stored)) invalid();
        value = ['1', 'true'].includes(stored);
      } else if (type === 'n') {
        // Preserve the decimal as written, including precision exceeding
        // JavaScript's Number. A style may display this number as a date.
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(stored)) invalid();
        value = { number: stored };
      } else value = type === 'e' ? { error: stored } : { date: stored };
    }
  }
  if (!formula) return value;
  // A shared follower, array or data table needs more than its own XML
  // expression. A normal formula's absent cache never establishes zero.
  if ((formula.attributes.t ?? 'normal') !== 'normal' || formula.inner.includes('<')) unsupportedWorkbook();
  if (!formula.inner) invalid();
  return { formula: '=' + textOf(formula), ...(value !== undefined && { cached: value }) };
}

/** Read the stored grid from the original package, even when Google opened
 * it in Office editing mode. No formula evaluation or display formatting. */
export function originalXlsxCellText(archive) {
  const read = openOfficeParts(archive);
  const { part, xml } = originalOfficeMain(read, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
    { allowExtensionDefault: true });
  const workbook = spreadsheetChild({ inner: xml }, 'workbook');
  const sheets = workbook && spreadsheetChild(workbook, 'sheets');
  if (!sheets) invalid();
  const grids = originalOfficeTargets(read, part, 'worksheet'), charts = originalOfficeTargets(read, part, 'chartsheet');
  const lines = [], names = new Set(), targets = new Set();
  let stringTable, omittedHiddenSheets = 0, omittedChartTabs = 0, bytes = 2;
  const append = line => {
    bytes += Buffer.byteLength(JSON.stringify(line)) - 2 + (lines.length ? 2 : 0);
    if (bytes > 14_000) throw Error('EDITORS_RESULT_TOO_LARGE');
    lines.push(line);
  };
  function sharedString(index) {
    if (!stringTable) {
      const refs = originalOfficeTargets(read, part, 'sharedStrings');
      if (refs.size !== 1) invalid();
      const [target] = refs.values();
      const table = spreadsheetChild({ inner: read(target) }, 'sst');
      if (!table) invalid();
      stringTable = spreadsheetChildren(table).filter(node => node.name === 'si');
    }
    if (stringTable[index] === undefined) invalid();
    // Decode each used shared string once, even when many cells refer to it.
    if (typeof stringTable[index] !== 'string') stringTable[index] = originalStringItem(stringTable[index]);
    return stringTable[index];
  }
  for (const sheet of spreadsheetChildren(sheets)) {
    if (sheet.name !== 'sheet') unsupportedWorkbook();
    const ids = Object.entries(sheet.attributes).filter(([key]) => key.endsWith(':id')
      && officeRelNamespaces.has(sheet.namespaces['xmlns:' + key.slice(0, -3)]));
    if (ids.length !== 1) invalid();
    const id = ids[0][1], state = sheet.attributes.state ?? 'visible';
    const name = sheet.attributes.name && originalXstring(sheet.attributes.name);
    const target = grids.get(id) ?? charts.get(id);
    if (!target || !read.has(target) || grids.has(id) && charts.has(id) || targets.has(target) || !name || names.has(name)
      || !['visible', 'hidden', 'veryHidden'].includes(state)) invalid();
    targets.add(target);
    names.add(name);
    if (state !== 'visible') { omittedHiddenSheets++; continue; }
    if (charts.has(id)) { omittedChartTabs++; continue; }
    const grid = spreadsheetChild({ inner: read(target) }, 'worksheet');
    const data = grid && spreadsheetChild(grid, 'sheetData');
    if (!data) invalid();
    append('[' + JSON.stringify(name) + ']');
    let previousRow = 0;
    for (const row of spreadsheetChildren(data)) {
      if (row.name !== 'row') unsupportedWorkbook();
      const rowIndex = integer(row.attributes.r, previousRow + 1);
      if (rowIndex <= previousRow || rowIndex > MAX_XLSX_ROW) invalid();
      previousRow = rowIndex;
      let previousColumn = 0;
      for (const cell of spreadsheetChildren(row)) {
        if (cell.name === 'extLst') continue;
        if (cell.name !== 'c') unsupportedWorkbook();
        const address = cell.attributes.r ?? lettersForColumn(previousColumn + 1) + rowIndex;
        const { startRow, startColumn } = parseRange(address);
        if (startRow !== rowIndex || startColumn <= previousColumn || startColumn > MAX_XLSX_COLUMN
          || address !== lettersForColumn(startColumn) + rowIndex) invalid();
        previousColumn = startColumn;
        const value = originalStoredCell(cell, sharedString);
        if (value !== undefined) append(address + '\t' + JSON.stringify(value));
      }
    }
  }
  if (!names.size) invalid();
  return { text: lines.join('\n'), scope: 'visible_workbook', omittedHiddenSheets, omittedChartTabs };
}

export function originalPptxSlideText(archive) {
  const read = openOfficeParts(archive);
  const { part, xml } = originalOfficeMain(read, 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml');
  const presentation = first(xml, 'p:presentation');
  if (!presentation) invalid();
  // Only the main slide list defines the order. Other structures (e.g.
  // extensions and custom shows) do not describe additional slides.
  const list = first(presentation.inner, 'p:sldIdLst');
  const links = originalOfficeTargets(read, part, 'slide');
  return readPresentationSlideText(list?.inner ?? '', links, target => {
    const slide = first(read(target), 'p:sld');
    if (!slide) invalid();
    return slide.inner;
  });
}

/** Project the stored Word main body. Paragraphs, nested table rows and cells
 * keep their document order. Run boundaries affect styling, not the text. */
export function originalDocxBodyText(archive) {
  const read = openOfficeParts(archive);
  const { xml } = originalOfficeMain(read, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml');
  const document = first(xml, 'w:document');
  const body = document && first(document.inner, 'w:body');
  if (!body) invalid();
  function blocks(fragment) {
    const text = [];
    for (const block of wordContentChildren(fragment)) {
      // An altChunk may contain an entire imported HTML/RTF document. Skipping
      // it would silently return a partial main body. Never open its relationship.
      if (block.name === 'w:altChunk') throw Error('EDITORS_UI_UNSUPPORTED');
      if (block.name === 'w:p') {
        // A hyperlink contributes its printed label. Reading the body needs
        // no access to the link target or the run's formatting metadata.
        text.push([...wordParagraphRuns(block.inner, () => undefined)].map(run => run.text).join(''));
      } else if (block.name === 'w:tbl') {
        for (const row of wordContentChildren(block.inner)) {
          if (row.name !== 'w:tr') continue;
          const cells = [];
          for (const cell of wordContentChildren(row.inner)) if (cell.name === 'w:tc') cells.push(blocks(cell.inner));
          text.push(cells.join('\t'));
        }
      }
    }
    return text.join('\n');
  }
  return blocks(body.inner);
}

function footnoteId(attributes) {
  const value = attributes['w:id'];
  const id = Number(value);
  if (!/^[+-]?\d+$/u.test(value ?? '') || !Number.isSafeInteger(id)) invalid();
  return id;
}

function wordLinkedPart(read, { Target, TargetMode }, fileName, rootName) {
  const file = fileName.exec(Target ?? '')?.[1];
  if (!file || TargetMode && TargetMode !== 'Internal') invalid();
  const root = first(read('word/' + file), rootName);
  if (!root) invalid();
  return root.inner;
}

export function* exportedDocumentFootnotes(archive) {
  const read = openOfficeParts(archive);
  const order = new Set();
  let removed = 0;
  for (const [token, name] of documentBody(read).matchAll(tag)) {
    // Keep references in body order, including ones in table cells. Deleted
    // runs and the source of a tracked move cannot attach a visible footnote.
    if (name === 'w:del' || name === 'w:moveFrom') {
      if (!token.endsWith('/>')) removed += token.startsWith('</') ? -1 : 1;
    } else if (!removed && name === 'w:footnoteReference' && !token.startsWith('</')) {
      order.add(footnoteId(xmlAttributes(token)));
    }
  }
  if (!order.size) return;
  const parts = relationshipRecords(read, 'word/_rels/document.xml.rels')
    .filter(({ attributes }) => attributes.Type?.endsWith('/footnotes'));
  if (parts.length !== 1) invalid();
  const contents = wordLinkedPart(read, parts[0].attributes, /^\/?(?:word\/)?(footnotes\d*\.xml)$/u, 'w:footnotes');
  const notes = new Map();
  for (const note of nodes(contents, 'w:footnote')) {
    const type = note.attributes['w:type'] ?? 'normal';
    const id = footnoteId(note.attributes);
    if (!order.has(id)) continue;
    if (type !== 'normal' || notes.has(id)) invalid();
    notes.set(id, note);
  }
  if (notes.size !== order.size) invalid();
  // Only definitions linked from this body are content. Separator entries,
  // orphan definitions and other archive parts never become footnotes.
  for (const id of order) yield { exportId: String(id), blocks: wordBlocks(notes.get(id).inner) };
}

const headerFooterParts = {
  'w:headerReference': { kind: 'header', fileName: /^\/?(?:word\/)?(header\d*\.xml)$/u, root: 'w:hdr' },
  'w:footerReference': { kind: 'footer', fileName: /^\/?(?:word\/)?(footer\d*\.xml)$/u, root: 'w:ftr' },
};

function* wordSectionDeclarations(body) {
  let section = 0, endBlock = 0;
  for (const block of wordContentChildren(body)) {
    // Break properties are stored on the closing paragraph of each section.
    // The final declaration is a body child. Blocks use the same positions
    // as the top-level paths in the text-runs export.
    if (block.name === 'w:p' || block.name === 'w:tbl') endBlock++;
    const paragraph = block.name === 'w:p' ? first(block.inner, 'w:pPr') : undefined;
    const properties = paragraph ? first(paragraph.inner, 'w:sectPr') : block.name === 'w:sectPr' ? block : undefined;
    if (properties) yield { section: ++section, endBlock, properties: children(properties.inner) };
  }
}

function declaredWordInteger(value) {
  if (!/^[+-]?\d+$/u.test(value ?? '')) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function* exportedDocumentSections(archive) {
  const read = openOfficeParts(archive);
  for (const { section, endBlock, properties } of wordSectionDeclarations(documentBody(read))) {
    const fields = new Map(properties.map(node => [node.name, node]));
    const field = name => fields.get('w:' + name);
    const value = (name, attr = 'val') => field(name)?.attributes['w:' + attr];
    const measure = (name, attr) => declaredWordInteger(value(name, attr));
    const columns = field('cols');
    const columnWidths = columns && nodes(columns.inner, 'w:col').map(({ attributes }) => definedProperties([
      ['widthTwips', declaredWordInteger(attributes['w:w'])],
      ['gapAfterTwips', declaredWordInteger(attributes['w:space'])],
    ]) ?? {});
    // These are declarations in the exported Word file, which may be
    // paginated even when the editor displays the source without pages.
    // Omitted values remain unknown instead of assuming Word defaults.
    yield { section, endBlock, ...definedProperties([
      ['startType', value('type')],
      ['page', definedProperties([
        ['widthTwips', measure('pgSz', 'w')], ['heightTwips', measure('pgSz', 'h')], ['orientation', value('pgSz', 'orient')],
      ])],
      ['marginsTwips', definedProperties(['top', 'right', 'bottom', 'left', 'header', 'footer', 'gutter']
        .map(attr => [attr, measure('pgMar', attr)]))],
      ['columns', definedProperties([
        ['count', measure('cols', 'num')], ['gapTwips', measure('cols', 'space')],
        ['equalWidth', wordBoolean(value('cols', 'equalWidth'))], ['separator', wordBoolean(value('cols', 'sep'))],
        ['widths', columnWidths?.length ? columnWidths : undefined],
      ])],
      ['differentFirstPage', wordSwitch(field('titlePg'))],
      ['pageNumbering', definedProperties([['start', measure('pgNumType', 'start')], ['format', value('pgNumType', 'fmt')]])],
    ]) };
  }
}

export function* exportedDocumentHeadersFooters(archive) {
  const read = openOfficeParts(archive);
  const blocksById = new Map();
  let relationships;
  for (const { section, properties } of wordSectionDeclarations(documentBody(read))) {
    const declared = new Set();
    for (const { name, attributes } of properties) {
      if (!Object.hasOwn(headerFooterParts, name)) continue;
      const { kind, fileName, root } = headerFooterParts[name];
      const exportId = attributes['r:id'], variant = attributes['w:type'];
      const slot = kind + ':' + variant;
      if (!exportId || !['default', 'first', 'even'].includes(variant) || declared.has(slot)) invalid();
      declared.add(slot);
      relationships ??= relationshipRecords(read, 'word/_rels/document.xml.rels');
      const links = relationships.filter(({ attributes }) => attributes.Id === exportId);
      if (links.length !== 1 || !links[0].attributes.Type?.endsWith('/' + kind)) invalid();
      if (!blocksById.has(exportId)) {
        blocksById.set(exportId, wordBlocks(wordLinkedPart(read, links[0].attributes, fileName, root)));
      }
      // Report declarations. Whether a variant is rendered also depends on
      // first-page and odd/even settings, inheritance and pagination.
      yield { section, kind, variant, exportId, blocks: blocksById.get(exportId) };
    }
  }
}

function drawingTables(xml, frames, { flatCells = false } = {}) {
  const tables = [];
  for (const match of xml.matchAll(/<a:tbl(?=[\s>])[^<>]*>([\s\S]*?)<\/a:tbl>/dgu)) {
    const body = match[1];
    const rowNodes = nodes(body, 'a:tr');
    const rows = rowNodes.map(row => nodes(row.inner, 'a:tc').map((cell, index) => {
      const props = first(cell.inner, 'a:txBody')?.inner ?? '';
      return { column: index + 1, columnSpan: integer(cell.attributes.gridSpan, 1),
        rowSpan: integer(cell.attributes.rowSpan, 1), text: paragraphRuns(props, 'a:p', slideText),
        ...(drawingBoolean(cell.attributes.hMerge) === true ? { horizontalContinuation: true } : {}),
        ...(drawingBoolean(cell.attributes.vMerge) === true ? { verticalContinuation: true } : {}) };
    }));
    if (flatCells) {
      // DrawingML retains each grid slot in a merged region. Only the
      // anchor contributes a cell, and skipped slots retain their positions.
      const grid = first(body, 'a:tblGrid');
      const columnCount = nodes(grid?.inner ?? '', 'a:gridCol').length;
      if (!columnCount || rows.some(row => row.length !== columnCount)) invalid();
      const cells = [];
      for (const [index, row] of rows.entries()) {
        for (const cell of row) {
          if (!cell.horizontalContinuation && !cell.verticalContinuation) {
            cells.push({ rowNumber: index + 1, columnNumber: cell.column, text: cell.text });
          }
        }
      }
      tables.push({ rowCount: rows.length, columnCount, cells });
      continue;
    }
    const result = { rows };
    if (frames) {
      // Join only to the same XML node. Text, table order and names do not
      // identify a graphic frame, and the legacy rows may have no frame.
      Object.assign(result, frames.get(match.indices[1][0]));
      const grid = first(body, 'a:tblGrid');
      const columnWidths = nodes(grid?.inner ?? '', 'a:gridCol').map(column => transformInteger(column.attributes.w));
      const rowHeights = rowNodes.map(row => transformInteger(row.attributes.h));
      if (columnWidths.length && columnWidths.every(width => width !== undefined)) result.columnWidths = columnWidths;
      if (rowHeights.length && rowHeights.every(height => height !== undefined)) result.rowHeights = rowHeights;
    }
    tables.push(result);
  }
  return tables;
}

const isTitlePlaceholder = type => type === 'title' || type === 'ctrTitle';

function slideShapeTree(xml, rootName) {
  const root = first(xml, rootName);
  const slide = root && first(root.inner, 'p:cSld');
  const tree = slide && first(slide.inner, 'p:spTree');
  return tree && { ...tree, contentOffset: root.start + slide.start + tree.start };
}

function placeholderMarker(nonVisual) {
  const properties = nonVisual && first(nonVisual.inner, 'p:nvPr');
  return properties && first(properties.inner, 'p:ph');
}

function* shapePlaceholders(tree) {
  for (const shape of nodes(tree?.inner ?? '', 'p:sp')) {
    const marker = placeholderMarker(first(shape.inner, 'p:nvSpPr'));
    if (marker) yield { ...marker.attributes, shape };
  }
}

const placeholderIndex = (value = '0') => /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
const shapeText = shape => paragraphRuns(first(shape.inner, 'p:txBody')?.inner ?? '', 'a:p', slideText);

function placeholderTypes(tree) {
  const types = new Map();
  for (const { idx, type } of shapePlaceholders(tree)) {
    const index = placeholderIndex(idx);
    if (index !== undefined) types.set(index, types.has(index) ? null : type);
  }
  return types;
}

function presentationRelatedPart(read, source, type, path) {
  const relationshipPart = posix.join(posix.dirname(source), '_rels', posix.basename(source) + '.rels');
  if (!read.has(relationshipPart)) return undefined;
  const links = relationshipRecords(read, relationshipPart).filter(({ attributes }) => attributes.Type?.endsWith('/' + type));
  if (!links.length) return undefined;
  const { Target, TargetMode } = links[0].attributes;
  const match = path.exec(Target ?? '');
  // Resolve only the declared part in this export. Relationships never
  // authorize reading a host path or fetching a linked presentation.
  if (links.length !== 1 || !match || (TargetMode && TargetMode !== 'Internal')) invalid();
  return 'ppt/' + match[1];
}

function slideLayoutPart(read, slidePart) {
  return presentationRelatedPart(read, slidePart, 'slideLayout',
    /^(?:\.\.\/|\/ppt\/)(slideLayouts\/slideLayout[1-9]\d*\.xml)$/u);
}

function slideLayoutPlaceholderTypes(read, slidePart) {
  try {
    const part = slideLayoutPart(read, slidePart);
    return part && placeholderTypes(slideShapeTree(read(part), 'p:sldLayout'));
  } catch {
    // The layout is an optional source for the title role. A missing or
    // unreadable layout does not invalidate the slide's own text and tables.
    return undefined;
  }
}

function exportedSpeakerNotes(read, slidePart) {
  const part = presentationRelatedPart(read, slidePart, 'notesSlide',
    /^(?:\.\.\/|\/ppt\/)(notesSlides\/notesSlide[1-9]\d*\.xml)$/u);
  if (!part) return '';
  const tree = slideShapeTree(read(part), 'p:notes');
  if (!tree) invalid();
  const placeholders = [...shapePlaceholders(tree)];
  const body = placeholders.find(item => item.type === 'body');
  if (body) return shapeText(body.shape);
  // A notes master can supply a missing role by placeholder index. Its
  // sample text, as well as slide images, numbering and footers, stays out.
  const untyped = placeholders.filter(item => item.type === undefined && shapeText(item.shape).trim());
  if (!untyped.length) return '';
  const master = presentationRelatedPart(read, part, 'notesMaster',
    /^(?:\.\.\/|\/ppt\/)(notesMasters\/notesMaster[1-9]\d*\.xml)$/u);
  if (!master) return null;
  const masterTree = slideShapeTree(read(master), 'p:notesMaster');
  if (!masterTree) invalid();
  const types = placeholderTypes(masterTree);
  const inherited = untyped.find(item => types.get(placeholderIndex(item.idx)) === 'body');
  if (inherited) return shapeText(inherited.shape);
  // A filled placeholder whose role is ambiguous cannot prove empty notes.
  return untyped.some(item => types.get(placeholderIndex(item.idx)) == null) ? null : '';
}

function exportedSlideTitle(read, slidePart, tree) {
  const candidates = [];
  for (const { type, idx, shape } of shapePlaceholders(tree)) {
    if (type !== undefined && !isTitlePlaceholder(type)) continue;
    const title = shapeText(shape);
    if (!title.trim()) continue;
    if (isTitlePlaceholder(type)) return title;
    const index = placeholderIndex(idx);
    if (index !== undefined) candidates.push({ index, title });
  }
  if (!candidates.length) return undefined;
  // When the slide omits the placeholder type, only a unique same-index
  // placeholder in its own layout can establish the title role. The layout
  // supplies the role only: its prompt text never becomes slide content.
  const types = slideLayoutPlaceholderTypes(read, slidePart);
  return candidates.find(({ index }) => isTitlePlaceholder(types?.get(index)))?.title;
}

const slideElementTypes = {
  'p:sp': { kind: 'shape', metadata: 'p:nvSpPr', properties: 'p:spPr' },
  'p:pic': { kind: 'image', metadata: 'p:nvPicPr', properties: 'p:spPr' },
  'p:graphicFrame': { kind: 'graphic', metadata: 'p:nvGraphicFramePr' },
  'p:cxnSp': { kind: 'connector', metadata: 'p:nvCxnSpPr', properties: 'p:spPr' },
  'p:grpSp': { kind: 'group', metadata: 'p:nvGrpSpPr', properties: 'p:grpSpPr' },
};

function exportedSlideLayout(read, slidePart) {
  const part = slideLayoutPart(read, slidePart);
  if (!part) return null;
  const root = first(read(part), 'p:sldLayout');
  const surface = root && first(root.inner, 'p:cSld');
  const tree = surface && first(surface.inner, 'p:spTree');
  if (!tree) invalid();
  const placeholders = [];
  // The layout defines slots in exported shape-tree order. Their indices
  // describe slots in this layout, and their prompt text belongs to the layout.
  for (const shape of children(tree.inner)) {
    if (!Object.hasOwn(slideElementTypes, shape.name)) continue;
    const marker = placeholderMarker(first(shape.inner, slideElementTypes[shape.name].metadata));
    if (!marker) continue;
    placeholders.push(definedProperties([['index', placeholderIndex(marker.attributes.idx)], ['type', marker.attributes.type]]));
  }
  return { ...definedProperties([['name', surface.attributes.name], ['type', root.attributes.type]]), placeholders };
}

const transformInteger = value => /^[-+]?\d+$/u.test(value ?? '') && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
const drawingBoolean = value => ['1', 'true'].includes(value) ? true : ['0', 'false'].includes(value) ? false : undefined;
const drawingOffset = node => definedProperties([['x', transformInteger(node?.attributes.x)], ['y', transformInteger(node?.attributes.y)]]);
const drawingSize = node => definedProperties([['width', transformInteger(node?.attributes.cx)], ['height', transformInteger(node?.attributes.cy)]]);

const backgroundFillKinds = {
  'a:noFill': 'none', 'a:solidFill': 'solid', 'a:gradFill': 'gradient',
  'a:blipFill': 'picture', 'a:pattFill': 'pattern', 'a:grpFill': 'group',
};

function declaredSlideBackground(root, { includeOpacity = false } = {}) {
  const surface = first(root.inner, 'p:cSld');
  const background = surface && first(surface.inner, 'p:bg');
  if (!background) return undefined;
  const reference = first(background.inner, 'p:bgRef');
  if (reference) return { kind: 'themeReference', index: integer(reference.attributes.idx, null) };
  const properties = first(background.inner, 'p:bgPr');
  const fill = children(properties?.inner ?? '').find(node => Object.hasOwn(backgroundFillKinds, node.name));
  if (!fill) return { kind: 'unknown' };
  const result = { kind: backgroundFillKinds[fill.name] };
  if (result.kind === 'solid') {
    const [color] = children(fill.inner);
    const value = color?.attributes.val;
    if (color?.name === 'a:srgbClr' && /^[0-9a-f]{6}$/iu.test(value ?? '')) {
      result.baseColor = { rgb: '#' + value.toUpperCase() };
    } else if (color?.name === 'a:schemeClr' && /^[A-Za-z0-9]+$/u.test(value ?? '')) {
      result.baseColor = { theme: value };
    }
    // The exported base color is evidence even when a tint, opacity or
    // theme mapping means another color will be displayed.
    if (result.baseColor) {
      const transforms = children(color.inner);
      if (transforms.length) result.hasColorTransforms = true;
      if (includeOpacity && result.baseColor.rgb) {
        const [alpha] = transforms;
        const opacity = alpha?.attributes.val;
        // A single absolute alpha preserves the sRGB channels. A chain of
        // transformations does not establish a directly exported RGB fill.
        if (!alpha) result.opacity = 1;
        else if (transforms.length === 1 && alpha.name === 'a:alpha' && /^(?:[0-9]{1,5}|100000)$/u.test(opacity ?? '')) {
          result.opacity = Number(opacity) / 100_000;
        }
      }
    }
  }
  return result;
}

function exportedSlideBackground(read, slidePart, slide) {
  const own = declaredSlideBackground(slide);
  if (own) return { source: 'slide', ...own };
  const layoutPart = slideLayoutPart(read, slidePart);
  if (!layoutPart) return null;
  const layout = first(read(layoutPart), 'p:sldLayout');
  if (!layout) invalid();
  const layoutBackground = declaredSlideBackground(layout);
  if (layoutBackground) return { source: 'layout', ...layoutBackground };
  // Follow the slide's own layout and that layout's master. A declaration,
  // including explicit noFill, takes precedence over every ancestor.
  const masterPart = presentationRelatedPart(read, layoutPart, 'slideMaster',
    /^(?:\.\.\/|\/ppt\/)(slideMasters\/slideMaster[1-9]\d*\.xml)$/u);
  if (!masterPart) return null;
  const master = first(read(masterPart), 'p:sldMaster');
  if (!master) invalid();
  const masterBackground = declaredSlideBackground(master);
  return masterBackground ? { source: 'master', ...masterBackground } : null;
}

function slideSkipState(slide) {
  // PresentationML defaults show to true. A present attribute that the
  // parser cannot interpret gives no evidence that the slide is visible.
  const show = slide.attributes.show === undefined ? true : drawingBoolean(slide.attributes.show);
  return show === undefined ? null : !show;
}

function exportedSlideProperties(read, slidePart, xml, { ownBackground = false } = {}) {
  const slide = first(xml, 'p:sld');
  if (!slide) invalid();
  // The connector's PageProperties omits inherited background. Reading
  // a direct declaration must not follow the slide's layout or master.
  const background = ownBackground ? declaredSlideBackground(slide, { includeOpacity: true }) : exportedSlideBackground(read, slidePart, slide);
  return { isSkipped: slideSkipState(slide), background };
}

function slideTransform(node) {
  if (!node) return undefined;
  const parts = new Map(children(node.inner).map(part => [part.name, part]));
  const rotation = transformInteger(node.attributes.rot);
  return definedProperties([
    ['offset', drawingOffset(parts.get('a:off'))], ['size', drawingSize(parts.get('a:ext'))],
    ['childOffset', drawingOffset(parts.get('a:chOff'))], ['childSize', drawingSize(parts.get('a:chExt'))],
    ['rotationDegrees', rotation === undefined ? undefined : rotation / 60_000],
    ['flipHorizontal', drawingBoolean(node.attributes.flipH)], ['flipVertical', drawingBoolean(node.attributes.flipV)],
  ]);
}

function slideGraphicKind(frame) {
  const graphic = first(frame.inner, 'a:graphic');
  const data = graphic && first(graphic.inner, 'a:graphicData');
  for (const element of children(data?.inner ?? '')) {
    if (element.name === 'a:tbl') return 'table';
    if (element.name === 'c:chart') return 'chart';
  }
  return 'graphic';
}

function* slideTableFrames(container, contentOffset, parentExportId) {
  for (const shape of children(container?.inner ?? '')) {
    if (shape.name === 'p:grpSp') {
      const id = first(first(shape.inner, 'p:nvGrpSpPr')?.inner ?? '', 'p:cNvPr')?.attributes.id;
      yield* slideTableFrames(shape, contentOffset + shape.start, id);
    }
    if (shape.name !== 'p:graphicFrame') continue;
    const graphic = first(shape.inner, 'a:graphic');
    const data = first(graphic?.inner ?? '', 'a:graphicData');
    const table = first(data?.inner ?? '', 'a:tbl');
    if (!table) continue;
    const id = first(first(shape.inner, 'p:nvGraphicFramePr')?.inner ?? '', 'p:cNvPr')?.attributes.id;
    yield [contentOffset + shape.start + graphic.start + data.start + table.start, definedProperties([
      ['exportId', /^\d+$/u.test(id ?? '') ? id : undefined],
      ['parentExportId', /^\d+$/u.test(parentExportId ?? '') ? parentExportId : undefined],
      ['transform', slideTransform(first(shape.inner, 'p:xfrm'))],
    ])];
  }
}

function* exportedSlideElements(tree, slide, seen = new Set(), parentExportId) {
  for (const shape of children(tree?.inner ?? '')) {
    if (!Object.hasOwn(slideElementTypes, shape.name)) continue;
    const { kind, metadata, properties } = slideElementTypes[shape.name];
    const nonVisual = first(shape.inner, metadata);
    const identity = nonVisual && first(nonVisual.inner, 'p:cNvPr')?.attributes;
    const exportId = identity?.id;
    if (!exportId || /[^0-9]/u.test(exportId) || seen.has(exportId)) invalid();
    seen.add(exportId);
    const style = properties && first(shape.inner, properties);
    const transform = slideTransform(properties ? first(style?.inner ?? '', 'a:xfrm') : first(shape.inner, 'p:xfrm'));
    const text = kind === 'shape' && first(shape.inner, 'p:txBody');
    const preset = style && first(style.inner, 'a:prstGeom')?.attributes.prst;
    // Shapes can carry text without being text boxes. Only the explicit
    // PresentationML flag identifies a text box without a localized name.
    const textBox = kind === 'shape' ? drawingBoolean(first(nonVisual.inner, 'p:cNvSpPr')?.attributes.txBox) : undefined;
    // Object IDs are scoped to this exported slide. For grouped children the
    // raw offset and size belong to the parent group's coordinate space.
    yield { slide, kind: kind === 'graphic' ? slideGraphicKind(shape) : kind, exportId,
      ...definedProperties([['parentExportId', parentExportId], ['name', identity.name], ['title', identity.title],
        ['description', identity.descr], ['hidden', drawingBoolean(identity.hidden)], ['preset', preset || undefined], ['textBox', textBox],
        ['transform', transform], ['text', text ? paragraphRuns(text.inner, 'a:p', slideText) : undefined]]) };
    if (kind === 'group') yield* exportedSlideElements(shape, slide, seen, exportId);
  }
}

function presentationPageSize(read) {
  const presentation = first(read('ppt/presentation.xml'), 'p:presentation');
  if (!presentation) invalid();
  const [size, duplicate] = nodes(presentation.inner, 'p:sldSz');
  // The deck's slide surface is a direct child of the presentation. Notes
  // dimensions and individual shape extents describe different surfaces.
  // An absent slide size gives no evidence about the original Google deck.
  if (!size) return null;
  const width = integer(size.attributes.cx), height = integer(size.attributes.cy);
  if (duplicate || !width || !height) invalid();
  return { width: { magnitude: width, unit: 'EMU' }, height: { magnitude: height, unit: 'EMU' } };
}

export function exportedPresentationPageSize(archive) {
  return presentationPageSize(openOfficeParts(archive));
}

function* presentationSlideParts(read, slide, expectedCount) {
  const links = byRelationship(relationshipRecords(read, 'ppt/_rels/presentation.xml.rels'), 'slide', 'ppt',
    /^\/?(?:ppt\/)?slides\/slide[1-9]\d*\.xml$/u);
  const main = first(read('ppt/presentation.xml'), 'p:presentation');
  const slideIds = nodes(first(main?.inner ?? '', 'p:sldIdLst')?.inner ?? '', 'p:sldId');
  if (!slideIds.length && links.size) invalid();
  if (expectedCount !== undefined && slideIds.length !== expectedCount) throw Error('EDITORS_EXPORT_UNVERIFIED');
  if (slide !== undefined && slide > slideIds.length) throw Error('EDITORS_RANGE_INVALID');
  for (const [index, { attributes: id }] of slideIds.entries()) {
    if (slide !== undefined && slide !== index + 1) continue;
    const file = links.get(id['r:id']);
    if (!file) invalid();
    yield { slide: index + 1, file };
  }
}

function completePresentationParts(read, expectedCount) {
  const slides = [...presentationSlideParts(read, undefined, expectedCount)];
  // Each position in the physical sequence must describe its own slide
  // before the caller can pair exported properties with native IDs.
  if (new Set(slides.map(({ file }) => file)).size !== slides.length) invalid();
  return slides;
}

export function exportedPresentationSlideCount(archive) {
  return completePresentationParts(openOfficeParts(archive)).length;
}

export function exportedSlideSkipStates(archive, expectedCount) {
  const read = openOfficeParts(archive);
  return completePresentationParts(read, expectedCount).map(({ file }) => {
    const slide = first(read(file), 'p:sld');
    if (!slide) invalid();
    // Visibility is stored on the slide root. Backgrounds and related
    // master parts do not determine whether Google skips this position.
    return slideSkipState(slide);
  });
}

export function exportedSlidePropertiesInOrder(archive, expectedCount, options) {
  const read = openOfficeParts(archive);
  return completePresentationParts(read, expectedCount)
    .map(({ file }) => exportedSlideProperties(read, file, read(file), options));
}

export function exportedSlideCopyEvidenceInOrder(archive, expectedCount) {
  const read = openOfficeParts(archive);
  return completePresentationParts(read, expectedCount).map(({ file, slide }) => {
    const xml = read(file);
    const tree = slideShapeTree(xml, 'p:sld');
    if (!tree) invalid();
    const elements = [...exportedSlideElements(tree, slide)];
    const positions = new Map(elements.map(({ exportId }, index) => [exportId, index]));
    const byPosition = ({ slide: _slide, exportId, parentExportId, ...content }) => ({
      ...content,
      ...(positions.has(exportId) && { position: positions.get(exportId) }),
      ...(positions.has(parentExportId) && { parentPosition: positions.get(parentExportId) }),
    });
    // Archive and object IDs can be regenerated for the new copy. Compare
    // the projected content and its structure by position within each page.
    return {
      properties: exportedSlideProperties(read, file, xml),
      layout: exportedSlideLayout(read, file),
      notes: exportedSpeakerNotes(read, file),
      elements: elements.map(element => {
        const projected = byPosition(element);
        // Google derives this name from the local object ID and an export
        // page number. Check the original ID before classifying it. Keep
        // the name itself for callers that compare the full projection.
        const generatedName = /^Google Shape;([1-9]\d*);p[1-9]\d*$/u.exec(element.name ?? '');
        if (generatedName?.[1] === element.exportId) projected.generatedName = true;
        return projected;
      }),
      tables: drawingTables(xml, new Map(slideTableFrames(tree, tree.contentOffset))).map(byPosition),
    };
  });
}

function* pageElements(tree, position, xml) {
  // The frame and its cells must come from this same slide. Duplicate names,
  // identical content and group nesting make a name or ordinal join unsafe.
  // The compact elements view deliberately avoids expanding large tables.
  let tables;
  for (const element of exportedSlideElements(tree, position)) {
    if (element.kind === 'table' && xml !== undefined) {
      tables ??= new Map(drawingTables(xml, new Map(slideTableFrames(tree, tree.contentOffset)))
        .map(({ exportId, rows, columnWidths, rowHeights }) => [exportId, { rows, columnWidths, rowHeights }]));
      element.table = tables.get(element.exportId);
      if (!element.table) invalid();
    }
    yield element;
  }
}

export function exportedPresentationPages(archive, expectedCount) {
  const read = openOfficeParts(archive);
  const parts = completePresentationParts(read, expectedCount);
  // Open the archive and resolve the native order once. Pagination can stop
  // before parsing the remaining slides, and a slide lookup visits only its
  // own part. A page must never combine objects from separate downloads.
  return {
    pageSize: presentationPageSize(read),
    pageAt(position, { includeTables = false } = {}) {
      const slide = parts[position - 1];
      if (!slide) throw Error('EDITORS_RANGE_INVALID');
      const xml = read(slide.file);
      const tree = slideShapeTree(xml, 'p:sld');
      return {
        ...exportedSlideProperties(read, slide.file, xml),
        elements: pageElements(tree, position, includeTables ? xml : undefined),
      };
    },
  };
}

export function* exportedPresentationStructure(archive, slide = undefined, view = 'slides', expectedCount) {
  const read = openOfficeParts(archive);
  // Whole-deck text uses the presentation's sequence of distinct parts,
  // even when a caller does not ask the browser for native slide IDs.
  const parts = view === 'text' && slide === undefined
    ? completePresentationParts(read, expectedCount) : presentationSlideParts(read, slide, expectedCount);
  for (const { slide: position, file } of parts) {
    const xml = read(file);
    if (view === 'table-cells') {
      for (const table of drawingTables(xml, undefined, { flatCells: true })) {
        yield { slideNumber: position, ...table };
      }
      continue;
    }
    if (view === 'elements') {
      yield* exportedSlideElements(slideShapeTree(xml, 'p:sld'), position);
      continue;
    }
    if (view === 'properties') {
      yield { slide: position, ...exportedSlideProperties(read, file, xml) };
      continue;
    }
    if (view === 'layout') {
      yield { slide: position, layout: exportedSlideLayout(read, file) };
      continue;
    }
    const paragraphs = [...xml.matchAll(/<a:p(?=[\s>])[^<>]*>([\s\S]*?)<\/a:p>/gu)].map(match => slideText(match[1]));
    if (view === 'text') {
      yield { slide: position, text: paragraphs.join('\n') };
      continue;
    }
    const tree = slideShapeTree(xml, 'p:sld');
    const title = exportedSlideTitle(read, file, tree) ?? paragraphs.find(line => line.trim()) ?? '';
    const header = { slide: position, title };
    if (view === 'outline') yield header;
    else if (view === 'deckOutline') {
      // The page owns a group once. Tables inside it still belong in the
      // table inventory, using the same nested frames as the tables view.
      // Missing shape data cannot establish that the slide is empty.
      const counts = tree && {
        pageElementCount: children(tree.inner).filter(shape => Object.hasOwn(slideElementTypes, shape.name)).length,
        tableCount: [...slideTableFrames(tree, tree.contentOffset)].length,
      };
      yield { ...header, ...counts, text: paragraphs.join('\n') };
    } else if (view === 'notes') yield { ...header, notesText: exportedSpeakerNotes(read, file) };
    else if (view === 'tables') {
      yield { ...header, tables: drawingTables(xml, new Map(slideTableFrames(tree, tree?.contentOffset))) };
    } else yield { ...header, text: paragraphs.join('\n'), tables: drawingTables(xml) };
  }
}

// The main button clones the anchor's layout. Its dropdown can instead
// select Blank in the same master. Identify the sole blank part for both.
// Part identities are compared within one archive and never published.
export function exportedBlankSlideLayouts(archive, expectedCount) {
  const read = openOfficeParts(archive), blankInMaster = new Map();
  const masterPath = /^(?:\.\.\/|\/ppt\/)(slideMasters\/slideMaster[1-9]\d*\.xml)$/u;
  const layoutPath = /^(?:\.\.\/|\/ppt\/)(slideLayouts\/slideLayout[1-9]\d*\.xml)$/u;
  const noElements = (tree, template = false) => Boolean(tree) && children(tree.inner).every(node => {
    if (['p:nvGrpSpPr', 'p:grpSpPr', 'p:extLst'].includes(node.name)) return true;
    // Google includes date, footer and slide number slots in its BLANK
    // template. Never excuse these or any other shapes on the slide itself.
    if (!template || node.name !== 'p:sp') return false;
    const marker = placeholderMarker(first(node.inner, 'p:nvSpPr'));
    return ['dt', 'ftr', 'sldNum'].includes(marker?.attributes.type);
  });
  function soleBlank(master) {
    if (!blankInMaster.has(master)) {
      const xml = first(read(master), 'p:sldMaster');
      const list = nodes(first(xml?.inner ?? '', 'p:sldLayoutIdLst')?.inner ?? '', 'p:sldLayoutId');
      const records = relationshipRecords(read, posix.join(posix.dirname(master), '_rels', posix.basename(master) + '.rels'));
      const layouts = new Map(), seen = new Set(), candidates = [];
      for (const { attributes: { Id, Type, Target, TargetMode } } of records) {
        if (!Type?.endsWith('/slideLayout')) continue;
        const match = layoutPath.exec(Target ?? '');
        if (!Id || layouts.has(Id) || TargetMode && TargetMode !== 'Internal' || !match) invalid();
        layouts.set(Id, 'ppt/' + match[1]);
      }
      for (const { attributes } of list) {
        const part = layouts.get(attributes['r:id']);
        if (!part || seen.has(part)) invalid();
        seen.add(part);
        const layout = read(part), root = first(layout, 'p:sldLayout');
        if (!root || presentationRelatedPart(read, part, 'slideMaster', masterPath) !== master) invalid();
        if (root.attributes.type === 'blank') candidates.push({ part,
          name: first(root.inner, 'p:cSld')?.attributes.name,
          empty: noElements(slideShapeTree(layout, 'p:sldLayout'), true) });
      }
      blankInMaster.set(master, candidates.length === 1 && candidates[0].empty ? { ...candidates[0], members: seen } : null);
    }
    return blankInMaster.get(master);
  }
  return completePresentationParts(read, expectedCount).map(({ file }) => {
    const layout = slideLayoutPart(read, file);
    const master = layout && presentationRelatedPart(read, layout, 'slideMaster', masterPath);
    const blank = master && soleBlank(master);
    if (!blank?.members.has(layout)) return null;
    if (layout === blank.part) return { layout, empty: noElements(slideShapeTree(read(file), 'p:sld')) };
    // The dropdown presents the name, not the OOXML type. Only the known
    // Google layout name can be tied to the exact visible Blank command.
    return blank.name === 'BLANK' ? { layout: blank.part, picker: true, empty: false } : null;
  });
}
