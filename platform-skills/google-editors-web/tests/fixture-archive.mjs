import { deflateRawSync } from 'node:zlib';

// Assemble minimal synthetic directory/local records with real raw Deflate.
// They contain only supplied XML and no identifiers, accounts or archive files.
export function fixtureArchive(files) {
  const originals = [], central = [];
  let offset = 0;
  for (const [name, source] of Object.entries(files)) {
    const path = Buffer.from(name), xml = Buffer.from(source), compressed = deflateRawSync(xml);
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(path.length, 26);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(compressed.length, 20);
    entry.writeUInt32LE(xml.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(offset, 42);
    originals.push(local, path, compressed);
    central.push(entry, path);
    offset += local.length + path.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...originals, directory, end]);
}
