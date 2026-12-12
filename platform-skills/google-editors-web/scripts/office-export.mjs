import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { parseRange } from './editor-data.mjs';
import { translateSharedFormula } from './xlsx-formula-translation.mjs';

const MAX_PART_BYTES = 8 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const fail = () => { throw new Error('EDITORS_OFFICE_EXPORT_INVALID'); };
const worksheetAddress = /^[A-Z]{1,3}[1-9]\d{0,7}$/u;
const worksheetCell = /<c(?=\s|>)([^<>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu;
const cellFormula = /<f(?=\s|>)([^<>]*?)(?:\/>|>([^<>]*)<\/f>)/gu;

/** Read a few fixed OOXML parts in memory. The host has already checked
 * the archive and the caller checked the original receipt, digest and type.
 * Do not materialize entries on disk or follow relationships outside OOXML. */
function parts(archive) {
  let end = archive.length - 22;
  for (; end >= Math.max(0, archive.length - 65_557); end -= 1) {
    if (archive.readUInt32LE(end) === 0x06054b50 && end + 22 + archive.readUInt16LE(end + 20) === archive.length) break;
  }
  if (end < Math.max(0, archive.length - 65_557) || archive.readUInt32LE(end + 4) !== 0) fail();
  const count = archive.readUInt16LE(end + 10);
  const start = archive.readUInt32LE(end + 16);
  if (count > 5000 || archive.readUInt16LE(end + 8) !== count || start + archive.readUInt32LE(end + 12) !== end) fail();
  const entries = new Map();
  let cursor = start;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > end || archive.readUInt32LE(cursor) !== 0x02014b50) fail();
    const nameLength = archive.readUInt16LE(cursor + 28);
    const next = cursor + 46 + nameLength + archive.readUInt16LE(cursor + 30) + archive.readUInt16LE(cursor + 32);
    if (!nameLength || next > end) fail();
    const name = utf8.decode(archive.subarray(cursor + 46, cursor + 46 + nameLength));
    if (entries.has(name)) fail();
    entries.set(name, {
      flags: archive.readUInt16LE(cursor + 8),
      method: archive.readUInt16LE(cursor + 10),
      compressed: archive.readUInt32LE(cursor + 20),
      bytes: archive.readUInt32LE(cursor + 24),
      at: archive.readUInt32LE(cursor + 42),
    });
    cursor = next;
  }
  if (cursor !== end) fail();
  function read(name) {
    const entry = entries.get(name);
    if (!entry || (entry.flags & 1) || ![0, 8].includes(entry.method) || entry.bytes > MAX_PART_BYTES
        || entry.at + 30 > start || archive.readUInt32LE(entry.at) !== 0x04034b50) fail();
    const pathLength = archive.readUInt16LE(entry.at + 26);
    const pathEnd = entry.at + 30 + pathLength;
    const data = pathEnd + archive.readUInt16LE(entry.at + 28);
    if (data + entry.compressed > start || utf8.decode(archive.subarray(entry.at + 30, pathEnd)) !== name) fail();
    const compressed = archive.subarray(data, data + entry.compressed);
    const bytes = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_PART_BYTES });
    if (bytes.length !== entry.bytes) fail();
    const xml = utf8.decode(bytes);
    if (/<!DOCTYPE|<!ENTITY/u.test(xml) || xml.includes('\0')) fail();
    return xml;
  }
  read.has = name => entries.has(name);
  return read;
}

function decodeXml(text) {
  const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
  return text.replace(/&([^;]{1,16});/gu, (_, code) => {
    if (Object.hasOwn(entities, code)) return entities[code];
    const decimal = /^#(\d{1,8})$/u.exec(code);
    const hex = /^#x([\da-f]{1,6})$/iu.exec(code);
    const value = decimal ? Number(decimal[1]) : hex ? parseInt(hex[1], 16) : 0;
    if (value < 1 || value > 0x10ffff || value >= 0xd800 && value <= 0xdfff) fail();
    return String.fromCodePoint(value);
  });
}

function attributes(tag) {
  const values = Object.create(null);
  for (const [, name, quoted] of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*("[^"]*"|'[^']*')/gu)) {
    if (Object.hasOwn(values, name)) fail();
    values[name] = decodeXml(quoted.slice(1, -1));
  }
  return values;
}

function exportedWorksheet(archive, sheetName) {
  const read = parts(archive);
  const sheets = [...read('xl/workbook.xml').matchAll(/<sheet(?:\s+([^<>]+))?\/?>/gu)].map(match => attributes(match[1] || ''));
  const matching = sheets.filter(sheet => sheet.name === sheetName && sheet['r:id']);
  if (matching.length !== 1) fail();
  const links = [...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s+([^<>]+)\/?>/gu)]
    .map(match => attributes(match[1])).filter(link => link.Id === matching[0]['r:id'] && link.Type?.endsWith('/worksheet') && !link.TargetMode);
  if (links.length !== 1 || !/^\/?(?:xl\/)?worksheets\/sheet[1-9]\d*\.xml$/u.test(links[0].Target)) fail();
  const target = links[0].Target.replace(/^\//u, '');
  return read(target.startsWith('xl/') ? target : posix.join('xl', target));
}


/** XLSX preserves formula cells even when their displayed value is empty.
 * A CSV baseline alone could cause an append to overwrite such a row. */
export function lastExportedSheetRow(archive, sheetName) {
  let lastRow = 0;
  const xml = exportedWorksheet(archive, sheetName);
  for (const [, attr, content] of xml.matchAll(worksheetCell)) {
    if (!/<(?:f|v|is)(?=\s|\/|>)/u.test(content ?? '')) continue;
    const { startRow } = parseRange(attributes(attr).r);
    lastRow = Math.max(lastRow, startRow);
  }
  return lastRow;
}

function sharedIndex(value) {
  if (!/^\d{1,10}$/u.test(value ?? '')) return undefined;
  const index = Number(value);
  return index <= 0xffffffff ? index : undefined;
}

function inside(bounds, column, row) {
  return column >= bounds.startColumn && column <= bounds.endColumn && row >= bounds.startRow && row <= bounds.endRow;
}

function sharedFormulaMasters(rows) {
  const masters = new Map();
  for (const [, cellAttributes, content] of rows.matchAll(worksheetCell)) {
    const formulas = [...(content ?? '').matchAll(cellFormula)];
    for (const [, formulaAttributes, text] of formulas) {
      const { t, si, ref } = attributes(formulaAttributes);
      const index = sharedIndex(si);
      if (t !== 'shared' || index === undefined || ref === undefined) continue;
      // A repeated or broken master makes this group ambiguous. Keep the
      // marker so a later valid-looking master cannot silently replace it.
      const { r: address } = attributes(cellAttributes);
      if (masters.has(index) || formulas.length !== 1 || !text || !worksheetAddress.test(address ?? '')) {
        masters.set(index, null);
        continue;
      }
      let coordinates, bounds;
      try {
        coordinates = parseRange(address);
        bounds = parseRange(ref, { maximumCells: Infinity });
      } catch (error) {
        if (error.message !== 'EDITORS_RANGE_INVALID') throw error;
      }
      const column = coordinates?.startColumn;
      const row = coordinates?.startRow;
      masters.set(index, bounds && coordinates && inside(bounds, column, row)
        ? { bounds, column, row, text: decodeXml(text) } : null);
    }
  }
  return masters;
}

/** Index masters only when a follower needs one. Google may place the master
 * outside the requested slice. Each worksheet has its own shared indices. */
export function worksheetFormulaReader(rows) {
  let masters;
  return (column, row, formulaAttributes, text) => {
    if (formulaAttributes.t !== 'shared') return text ? '=' + text : null;
    const index = sharedIndex(formulaAttributes.si);
    if (index === undefined) return null;
    if (formulaAttributes.ref !== undefined) return text ? '=' + text : null;
    masters ??= sharedFormulaMasters(rows);
    const master = masters.get(index);
    if (!master || !inside(master.bounds, column, row)) return null;
    // The specification makes even text on a follower subordinate to the
    // master. Cached values are never used as evidence of a formula string.
    const translated = translateSharedFormula(master.text, column - master.column, row - master.row);
    return translated === null ? null : '=' + translated;
  };
}

export function selectExportedFormulas(archive, sheetName, range) {
  const bounds = parseRange(range);
  const xml = exportedWorksheet(archive, sheetName);
  const rows = /<sheetData(?=\s|>)[^<>]*>([\s\S]*?)<\/sheetData>/u.exec(xml)?.[1] ?? '';
  const readFormula = worksheetFormulaReader(rows);
  const cells = [];
  const seen = new Set();
  for (const [, attr, content] of rows.matchAll(worksheetCell)) {
    const { r: address } = attributes(attr);
    if (!worksheetAddress.test(address ?? '')) fail();
    const { startColumn: column, startRow: row } = parseRange(address);
    if (!inside(bounds, column, row)) continue;
    if (seen.has(address)) fail();
    seen.add(address);
    const formulas = [...(content ?? '').matchAll(cellFormula)];
    if (formulas.length > 1) fail();
    if (!formulas.length) continue;
    const [, formulaAttributes, text] = formulas[0];
    cells.push({ cell: address, formula: readFormula(column, row, attributes(formulaAttributes), text && decodeXml(text)) });
  }
  if (Buffer.byteLength(JSON.stringify(cells)) > 14_000) throw new Error('EDITORS_RESULT_TOO_LARGE');
  return { cells, complete: cells.every(cell => cell.formula !== null), representation: 'xlsx_formulas' };
}

export function selectExportedHeadings(archive) {
  const xml = parts(archive)('word/document.xml');
  const headings = [];
  let paragraph = 0;
  let bytes = 2;
  for (const [, body] of xml.matchAll(/<w:p(?=\s|>)[^<>]*>([\s\S]*?)<\/w:p>/gu)) {
    paragraph += 1;
    const style = /<w:pStyle\s+([^<>]+)\/?>/u.exec(body);
    const level = style && /^Heading([1-9])$/u.exec(attributes(style[1])['w:val'] || '');
    if (!level) continue;
    const text = [...body.matchAll(/<w:t(?=\s|>)[^<>]*>([^<>]*)<\/w:t>/gu)].map(match => decodeXml(match[1])).join('');
    const entry = { level: Number(level[1]), text, paragraph };
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (headings.length >= 200 || bytes > 12_000) return { headings, complete: false, representation: 'docx_heading_styles' };
    headings.push(entry);
  }
  return { headings, complete: true, representation: 'docx_heading_styles' };
}

/** Extract editable DrawingML text from slides in the deck's declared order.
 * Only slide parts participate; speaker notes, charts outside the slide part
 * and raster text are not represented. Never follow external relationships. */
export function selectExportedSlideText(archive) {
  const read = parts(archive);
  const links = new Map();
  for (const [, tag] of read('ppt/_rels/presentation.xml.rels').matchAll(/<Relationship\s+([^<>]+)\/?>/gu)) {
    const link = attributes(tag);
    if (!link.Type?.endsWith('/slide')) continue;
    if (!link.Id || links.has(link.Id) || link.TargetMode
        || !/^\/?(?:ppt\/)?slides\/slide[1-9]\d*\.xml$/u.test(link.Target || '')) fail();
    const target = link.Target.replace(/^\//u, '');
    links.set(link.Id, target.startsWith('ppt/') ? target : posix.join('ppt', target));
  }
  return readPresentationSlideText(read('ppt/presentation.xml'), links, read);
}

// Native exports and originals use the same presentation order, paragraph
// boundaries and aggregate byte budget after resolving their own slide parts.
export function readPresentationSlideText(presentation, links, read) {
  const slides = [];
  let textBytes = 0;
  const seen = new Set();
  for (const [, tag] of presentation.matchAll(/<p:sldId\s+([^<>]+)\/?>/gu)) {
    const target = links.get(attributes(tag)['r:id']);
    if (!target || seen.has(target)) fail();
    seen.add(target);
    const paragraphs = [...read(target).matchAll(/<a:p(?=\s|>)[^<>]*>([\s\S]*?)<\/a:p>/gu)];
    const text = paragraphs.map(([, body]) => [...body.matchAll(
      /<a:t(?=\s|>)[^<>]*>([^<>]*)<\/a:t>|<a:br(?=\s|\/|>)[^<>]*>/gu,
    )].map(([, run]) => run === undefined ? '\n' : decodeXml(run)).join('')).join('\n');
    // Match the existing text export budget before retaining several expanded
    // ZIP parts in memory. Individual XML-entry limits alone do not bound it.
    textBytes += Buffer.byteLength(text) + 2;
    if (textBytes > 2 * 1024 * 1024) throw new Error('EDITORS_RESULT_TOO_LARGE');
    slides.push(text);
  }
  if (!slides.length && links.size) fail();
  return slides.join('\n\n');
}

// The structured readers share the same bounded archive and XML helpers.
export { parts as openOfficeParts, attributes as xmlAttributes, decodeXml };
