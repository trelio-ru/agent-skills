import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute } from 'node:path';

const MAX_WORKSHEET_ROWS = 10_000_000;
const MAX_WORKSHEET_COLUMNS = 18_278;
export const MAX_RETURNED_CELLS = 2_500;
export const MAX_TEXT_EXPORT_BYTES = 2 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });

function columnNumber(letters) {
  return [...letters.toUpperCase()].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0);
}

export function lettersForColumn(column) {
  let letters = '';
  for (let current = column; current > 0; current = Math.floor((current - 1) / 26)) {
    letters = String.fromCharCode(65 + (current - 1) % 26) + letters;
  }
  return letters;
}

/** A physical rectangle on one already verified sheet. Sheet names, open
 * ranges and unions would make the slice depend on UI state or implicit bounds. */
export function parseRange(value, { maximumCells = MAX_RETURNED_CELLS } = {}) {
  const match = typeof value === 'string' && /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,7})(?::\$?([A-Za-z]{1,3})\$?([1-9]\d{0,7}))?$/u.exec(value);
  if (!match || match[0] !== value) throw new Error('EDITORS_RANGE_INVALID');
  const startColumn = columnNumber(match[1]);
  const startRow = Number(match[2]);
  const endColumn = match[3] ? columnNumber(match[3]) : startColumn;
  const endRow = match[4] ? Number(match[4]) : startRow;
  if (endColumn < startColumn || endRow < startRow || endColumn > MAX_WORKSHEET_COLUMNS
      || endRow > MAX_WORKSHEET_ROWS || (endRow - startRow + 1) * (endColumn - startColumn + 1) > maximumCells) {
    throw new Error('EDITORS_RANGE_INVALID');
  }
  return { startColumn, startRow, endColumn, endRow };
}

/** Open intervals are used only for value reads from a verified worksheet.
 * Their upper bounds limit the scan. Empty exported rows never set the size
 * of the resulting matrix. The shared write parser still requires a rectangle. */
export function parseValueRange(value, options) {
  if (typeof value !== 'string') return parseRange(value, options);
  const columns = /^\$?([A-Za-z]{1,3})(?:\$?([1-9]\d{0,7}))?:\$?([A-Za-z]{1,3})$/u.exec(value);
  if (columns?.[0] === value) {
    const [, first, row, last] = columns;
    const bounds = parseRange(`${first}${row ?? 1}:${last}${MAX_WORKSHEET_ROWS}`, { maximumCells: Infinity });
    return { ...bounds, open: true };
  }
  const rows = /^\$?([1-9]\d{0,7}):\$?([1-9]\d{0,7})$/u.exec(value);
  if (rows?.[0] === value) {
    const last = lettersForColumn(MAX_WORKSHEET_COLUMNS);
    const bounds = parseRange(`A${rows[1]}:${last}${rows[2]}`, { maximumCells: Infinity });
    return { ...bounds, open: true };
  }
  return parseRange(value, options);
}

export function wholeSheetValueRange() {
  return { startRow: 1, startColumn: 1, endRow: MAX_WORKSHEET_ROWS, endColumn: MAX_WORKSHEET_COLUMNS, open: true };
}

export function projectOpenRange({ startRow, startColumn, endRow, endColumn }, page) {
  const occupied = [];
  const firstRow = page?.firstRow ?? startRow;
  const lastRow = page?.lastRow ?? endRow;
  let lastOccupiedRow = startRow - 1, width = 0;
  return {
    get lastOccupiedRow() { return lastOccupiedRow; },
    add(row, column, value) {
      if (value === '' || value == null || row < startRow || row > endRow || column < startColumn || column > endColumn) return;
      lastOccupiedRow = Math.max(lastOccupiedRow, row);
      width = Math.max(width, column - startColumn + 1);
      // Even an entirely blank page can precede data. Observe the extent
      // across the requested columns, retaining values only for this window.
      // Its declared width already bounded the number of rows before the scan.
      if (page) {
        if (row < firstRow || row > lastRow) return;
      } else if ((lastOccupiedRow - startRow + 1) * width > MAX_RETURNED_CELLS) {
        throw Error('EDITORS_RESULT_TOO_LARGE');
      }
      occupied.push([row - firstRow, column - startColumn, value]);
    },
    finish() {
      const height = Math.max(0, Math.min(lastOccupiedRow, lastRow) - firstRow + 1);
      const values = Array.from({ length: height }, () => Array(width).fill(''));
      for (const [row, column, value] of occupied) values[row][column] = value;
      return values;
    },
  };
}

async function releaseInternalExport(path, opened) {
  // The host gives every download its own UUID in a private attachment
  // directory. Discard only that generated receipt after reading it. A
  // changed path or a failed cleanup leaves the host's normal TTL in charge.
  const cache = basename(dirname(path));
  if (!['attachments', 'attachments-by-extension', 'opaque-attachments'].includes(cache)
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[a-z0-9]+$/iu.test(basename(path))) return;
  try {
    const current = await lstat(path);
    if (current.isFile() && current.nlink === 1 && current.dev === opened.dev && current.ino === opened.ino) await unlink(path);
  } catch { /* Cleanup does not invalidate already verified contents. */ }
}

/** Read only a fresh file receipt from the current host call. A local path
 * from a command argument never becomes an export. Check length and digest on
 * the same open regular file before interpreting any bytes. */
export async function readExportBytes(receipt, mimeType, sessionId, maximumBytes = MAX_TEXT_EXPORT_BYTES,
  { allowEmpty = mimeType === 'text/csv', expectedKind = 'trelio.browser-file/v1', retainFile = false } = {}) {
  if (receipt?.kind !== expectedKind || receipt.state !== 'ready'
      || typeof sessionId !== 'string' || receipt.sessionId !== sessionId || receipt.mimeType !== mimeType
      || !Number.isSafeInteger(receipt.expiresAt) || receipt.expiresAt <= Date.now()
      || !Number.isSafeInteger(receipt.sizeBytes) || receipt.sizeBytes < (allowEmpty ? 0 : 1) || receipt.sizeBytes > maximumBytes
      || !/^[a-f0-9]{64}$/u.test(receipt.sha256) || typeof receipt.filePath !== 'string' || !isAbsolute(receipt.filePath)) {
    throw new Error('EDITORS_EXPORT_UNVERIFIED');
  }
  const file = await open(receipt.filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  let verified;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== receipt.sizeBytes) throw new Error('EDITORS_EXPORT_UNVERIFIED');
    const bytes = Buffer.alloc(receipt.sizeBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const original = bytes.subarray(0, offset);
    if (offset !== receipt.sizeBytes || createHash('sha256').update(original).digest('hex') !== receipt.sha256) {
      throw new Error('EDITORS_EXPORT_UNVERIFIED');
    }
    // Internal reads release verified artifacts. An explicit export that
    // validates a generic MIME still needs the file in its public receipt.
    if (!retainFile) verified = stat;
    return original;
  } finally {
    await file.close();
    if (verified) await releaseInternalExport(receipt.filePath, verified);
  }
}

export async function readTextExport(receipt, mimeType, sessionId) {
  // A verified zero-byte text export can represent an empty document.
  return utf8.decode(await readExportBytes(receipt, mimeType, sessionId, MAX_TEXT_EXPORT_BYTES, { allowEmpty: true }));
}

/** Keep physical positions and cell text. In particular, embedded CR/LF,
 * quoted commas and leading zeroes must never move a subsequent cell. */
export function sliceCsv(text, range, options) {
  const bounds = options?.openRange ?? parseRange(range, options);
  const { startColumn, startRow, endColumn, endRow } = bounds;
  const openRange = options?.projector ?? (bounds.open ? projectOpenRange(bounds) : undefined);
  const values = openRange ? undefined
    : Array.from({ length: endRow - startRow + 1 }, () => Array(endColumn - startColumn + 1).fill(''));
  visitCsvCells(text, (row, column, cell) => {
    if (openRange) openRange.add(row, column, cell);
    else if (row >= startRow && row <= endRow && column >= startColumn && column <= endColumn) {
      values[row - startRow][column - startColumn] = cell;
    }
  });
  return openRange ? openRange.finish() : values;
}

// Visit even unrequested cells to validate the whole export. A truncated
// quoted field beyond the last requested rectangle invalidates the CSV.
export function visitCsvCells(text, visit) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TEXT_EXPORT_BYTES || text.includes('\0')) {
    throw new Error('EDITORS_CSV_INVALID');
  }
  let row = 1;
  let column = 1;
  let cell = '';
  let mode = 'initial';

  function finishCell() {
    if (column > MAX_WORKSHEET_COLUMNS || row > MAX_WORKSHEET_ROWS) throw new Error('EDITORS_CSV_INVALID');
    visit(row, column, cell);
    column += 1;
    cell = '';
    mode = 'initial';
  }

  for (let index = text.startsWith('\uFEFF') ? 1 : 0; index < text.length; index += 1) {
    const character = text[index];
    if (mode === 'quoted') {
      if (character !== '"') cell += character;
      else if (text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else mode = 'closed';
      continue;
    }
    if (character === ',') finishCell();
    else if (character === '\r' || character === '\n') {
      finishCell();
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row += 1;
      column = 1;
    } else if (mode === 'initial' && character === '"') mode = 'quoted';
    else {
      if (character === '"' || mode === 'closed') throw new Error('EDITORS_CSV_INVALID');
      cell += character;
      mode = 'plain';
    }
  }
  if (mode === 'quoted') throw new Error('EDITORS_CSV_INVALID');
  if (mode !== 'initial' || column > 1) finishCell();
}
