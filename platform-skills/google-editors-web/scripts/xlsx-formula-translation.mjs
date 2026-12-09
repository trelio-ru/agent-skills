import { lettersForColumn, parseRange } from './editor-data.mjs';

const MAX_COLUMN = 16_384; // XLSX grid ends at XFD1048576.
const MAX_ROW = 1_048_576;
export { MAX_COLUMN as MAX_XLSX_COLUMN, MAX_ROW as MAX_XLSX_ROW };
const cellReference = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)$/u;
const wholeAxis = /^(\$?)([A-Za-z]{1,3}|[1-9]\d*)$/u;

// Match complete tokens so that addresses inside strings, sheet names,
// function names, defined names and numbers are never shifted. A gap means
// this lexer cannot establish the copy semantics, e.g. for table references.
const endOfName = String.raw`(?![\p{L}\p{M}\p{N}_.\\$])`;
const token = new RegExp([
  String.raw`"(?:[^"]|"")*"`,
  String.raw`(?<ambiguousSheetRange>[\p{L}\p{M}\p{N}_.]+:[\p{L}\p{M}\p{N}_.]+!)`,
  String.raw`(?<sheet>'(?:[^']|'')+'|[\p{L}\p{M}\p{N}_.]+)!`,
  String.raw`#[A-Z\d_/]+[!?]?`,
  String.raw`(?<columns>\$?[A-Za-z]{1,3}\s*:\s*\$?[A-Za-z]{1,3})` + endOfName,
  String.raw`(?<rows>\$?[1-9]\d*\s*:\s*\$?[1-9]\d*)` + endOfName,
  String.raw`(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?`,
  String.raw`(?<name>\$?[\p{L}_\\][\p{L}\p{M}\p{N}_.\\]*(?:\$\d+)?)`,
  String.raw`[+*/^%&=<>(),:;{}@\s-]`,
].join('|'), 'guy');

function columnIndex(letters) {
  return parseRange(`${letters}1`).startColumn;
}

function shiftedColumn(letters, offset) {
  const column = columnIndex(letters);
  if (column > MAX_COLUMN || column + offset < 1 || column + offset > MAX_COLUMN) return null;
  if (!offset) return letters;
  const moved = lettersForColumn(column + offset);
  return letters === letters.toLowerCase() ? moved.toLowerCase() : moved;
}

function shiftedRow(digits, offset) {
  const row = Number(digits);
  return row > MAX_ROW || row + offset < 1 || row + offset > MAX_ROW ? null : String(row + offset);
}

/** XLSX followers inherit their master's A1 expression at a relative offset.
 * This only moves coordinates. It does not evaluate formulas or follow links. */
export function translateSharedFormula(source, columnOffset, rowOffset) {
  let end = 0;
  let result = '';
  for (const match of source.matchAll(token)) {
    const [original] = match;
    end += original.length;
    // A bare expression ending at ! can be a sheet range or a range with a
    // new sheet qualifier on the second endpoint. Leave that form unresolved.
    if (match.groups.ambiguousSheetRange) return null;
    let translated = original;
    if (match.groups.columns || match.groups.rows) {
      const shift = match.groups.columns ? shiftedColumn : shiftedRow;
      const offset = match.groups.columns ? columnOffset : rowOffset;
      const [from, colon, to] = original.split(/(\s*:\s*)/u);
      const move = endpoint => {
        const [, absolute, coordinate] = wholeAxis.exec(endpoint);
        const value = shift(coordinate, absolute ? 0 : offset);
        return value === null ? null : absolute + value;
      };
      const start = move(from);
      const finish = move(to);
      if (start === null || finish === null) return null;
      translated = start + colon + finish;
    } else if (match.groups.name) {
      const reference = cellReference.exec(original);
      if (reference && source[end] !== '(') {
        const [, absoluteColumn, letters, absoluteRow, digits] = reference;
        const column = shiftedColumn(letters, absoluteColumn ? 0 : columnOffset);
        const row = shiftedRow(digits, absoluteRow ? 0 : rowOffset);
        if (column === null || row === null) return null;
        translated = absoluteColumn + column + absoluteRow + row;
      } else if (original.includes('$')) return null;
    }
    result += translated;
  }
  return end === source.length ? result : null;
}

export function translateFormulaAfterRowInsertion(source, formulaSheet, targetSheet, beforeRow, rowCount) {
  return translateFormulaAfterDimensionEdit(source, formulaSheet, targetSheet, 'row', beforeRow, rowCount);
}

export function translateFormulaAfterColumnInsertion(source, formulaSheet, targetSheet, beforeColumn, columnCount) {
  return translateFormulaAfterDimensionEdit(source, formulaSheet, targetSheet, 'column', beforeColumn, columnCount);
}

export function translateFormulaAfterDimensionDeletion(source, formulaSheet, { sheet, axis, first, count }) {
  return translateFormulaAfterDimensionEdit(source, formulaSheet, sheet, axis, first, count, true);
}

/**
 * Compare the projected pre-rename formula with a fresh XLSX formula.
 * Both sides quote every local sheet name and fold its case, so exporter
 * changes such as Input!A1 to 'Input'!A1 do not look like cell edits.
 * The comparison string is never pasted into a workbook. Preserve every
 * other token, including strings that happen to contain a sheet name.
 */
export function translateFormulaAfterSheetRename(source, oldName, newName) {
  const before = oldName.toLowerCase(), after = newName.toLowerCase();
  const opaqueQualifier = /[\[\]:]/u;
  let end = 0, result = '', previous, needsReference = false;
  for (const match of source.matchAll(token)) {
    const [original] = match;
    const { ambiguousSheetRange, columns, rows, name, sheet } = match.groups;
    end += original.length;
    if (ambiguousSheetRange) return null;
    if (!original.trim()) {
      result += original;
      continue;
    }

    const tail = name ? source.slice(end) : '';
    const call = name && /^\s*\(/u.test(tail);
    if (needsReference) {
      // Require a range or name after !. A function, second qualifier or
      // malformed absolute token cannot establish a direct local reference.
      if (!columns && !rows && (!name || call || name.includes('$') && !cellReference.test(name))) return null;
      needsReference = false;
    }
    if (call && (/(?:^|\.)(?:INDIRECT(?:\.EXT)?|IMPORTRANGE|EVALUATE)$/iu.test(name)
      || /(?:^|\.)SHEET$/iu.test(name) && !/^\s*\(\s*\)/u.test(tail))) {
      // These calls can obtain their target from text or another workbook.
      // Equal expression strings cannot establish equality after a rename.
      return null;
    }

    if (sheet) {
      const local = (sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet).toLowerCase();
      const canonical = local === before ? after : local;
      // Brackets identify external workbooks. A colon inside a qualifier,
      // or immediately before another one, could be a 3-D sheet range.
      // Apply the same proof to the projected name as to the read-back.
      if (opaqueQualifier.test(local) || opaqueQualifier.test(canonical) || previous === ':') return null;
      result += "'" + canonical.replaceAll("'", "''") + "'!";
      needsReference = true;
    } else result += original;
    previous = original;
  }
  // Sticky matching stops at the first unrecognized operator, including
  // a structured-reference bracket outside a string or sheet qualifier.
  return end === source.length && !needsReference && previous !== undefined ? result : null;
}

/** A structural edit moves absolute and relative references alike.
 * Only the affected axis on the referenced sheet moves. A whole-row range
 * already spans every column, so inserting a column leaves it intact. */
function translateFormulaAfterDimensionEdit(source, formulaSheet, targetSheet, axis, first, count, deleting = false) {
  const isTargetSheet = sheet => sheet.toLowerCase() === targetSheet.toLowerCase();
  const rowsAxis = axis === 'row';
  const move = coordinate => {
    const position = rowsAxis ? Number(coordinate) : columnIndex(coordinate);
    const edge = deleting ? first + count : first;
    // An endpoint inside a deleted span can turn into a different range
    // endpoint or a #REF!. Leave those cases to Google until both outcomes
    // have a verified export representation.
    if (deleting && position >= first && position < edge) return null;
    const offset = position < edge ? 0 : deleting ? -count : count;
    return (rowsAxis ? shiftedRow : shiftedColumn)(coordinate, offset);
  };
  let end = 0, result = '';
  let explicitSheet, previousReference, rangeSheet;
  for (const match of source.matchAll(token)) {
    const [original] = match;
    const { ambiguousSheetRange, columns, rows, name, sheet } = match.groups;
    end += original.length;
    if (ambiguousSheetRange) return null;
    if (sheet) {
      explicitSheet = sheet.startsWith("'") ? sheet.slice(1, -1).replaceAll("''", "'") : sheet;
      if (deleting && (rangeSheet || /[\[\]:]/u.test(explicitSheet))) return null;
    } else if (original === ':') {
      // In Other!A1:B4, B4 belongs to Other unless it has its own qualifier.
      rangeSheet = previousReference;
      previousReference = undefined;
    } else if (original.trim()) {
      const currentSheet = explicitSheet ?? rangeSheet ?? formulaSheet;
      const call = name && /^\s*\(/u.test(source.slice(end));
      const reference = name && !call && cellReference.exec(original);
      if (deleting && call && /(?:^|\.)(?:INDIRECT(?:\.EXT)?|IMPORTRANGE|EVALUATE|OFFSET)$/iu.test(name)) return null;
      if (isTargetSheet(currentSheet) && (rowsAxis ? rows : columns)) {
        const [from, colon, to] = original.split(/(\s*:\s*)/u);
        const moveEndpoint = endpoint => {
          const [, absolute, coordinate] = wholeAxis.exec(endpoint);
          const moved = move(coordinate);
          return moved === null ? null : absolute + moved;
        };
        const start = moveEndpoint(from), finish = moveEndpoint(to);
        if (start === null || finish === null) return null;
        result += start + colon + finish;
      } else if (isTargetSheet(currentSheet) && reference && columnIndex(reference[2]) <= MAX_COLUMN) {
        const [, absoluteColumn, column, absoluteRow, row] = reference;
        const shifted = move(rowsAxis ? row : column);
        if (shifted === null) return null;
        result += absoluteColumn + (rowsAxis ? column : shifted) + absoluteRow + (rowsAxis ? shifted : row);
      } else {
        if (name?.includes('$') && !reference) return null;
        result += original;
      }
      previousReference = reference || rows || columns ? currentSheet : undefined;
      explicitSheet = rangeSheet = undefined;
      continue;
    }
    result += original;
  }
  return end === source.length ? result : null;
}
