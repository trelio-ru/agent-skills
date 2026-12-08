import { lettersForColumn, parseRange } from './editor-data.mjs';

const MAX_COLUMN = 16_384; // XLSX grid ends at XFD1048576.
const MAX_ROW = 1_048_576;
const cellReference = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9]\d*)$/u;
const wholeAxis = /^(\$?)([A-Za-z]{1,3}|[1-9]\d*)$/u;

// Match complete tokens so that addresses inside strings, sheet names,
// function names, defined names and numbers are never shifted. A gap means
// this lexer cannot establish the copy semantics, e.g. for table references.
const endOfName = String.raw`(?![\p{L}\p{M}\p{N}_.\\$])`;
const token = new RegExp([
  String.raw`"(?:[^"]|"")*"`,
  String.raw`(?<ambiguousSheetRange>[\p{L}\p{M}\p{N}_.]+:[\p{L}\p{M}\p{N}_.]+!)`,
  String.raw`(?:'(?:[^']|'')+'|[\p{L}\p{M}\p{N}_.]+)!`,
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
