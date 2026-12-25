function encodeU30(value: number): Buffer {
  if (value < 0x80) return Buffer.from([value]);
  if (value < 0x4000) return Buffer.from([(value >> 8) | 0x80, value & 0xff]);
  return Buffer.from([
    ((value >> 24) & 0x3f) | 0xc0,
    (value >> 16) & 0xff,
    (value >> 8) & 0xff,
    value & 0xff,
  ]);
}

function encodeUtf8String(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([encodeU30(bytes.length), bytes]);
}

export function buildKernelComponent(opts: {
  formatVersion: number;
  languageMajor: number;
  languageMinor: number;
  sources: Array<{ fileUri: string; importUri: string }>;
  libraries?: Array<{ source: number; minor: number }>;
}): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(0x90abcdef, 0);
  header.writeUInt32BE(opts.formatVersion, 4);

  const libraries =
    opts.libraries ?? opts.sources.map((_, source) => ({ source, minor: opts.languageMinor }));
  const offsets: number[] = [];
  let srcTableRel = header.length;
  const bodies = libraries.map(({ source, minor }, i) => {
    offsets.push(srcTableRel);
    const body = Buffer.concat([
      Buffer.from([0]),
      encodeU30(opts.languageMajor),
      encodeU30(minor),
      encodeU30(200 + i), // canonical name
      encodeU30(0), // name
      encodeU30(source),
    ]);
    srcTableRel += body.length;
    return body;
  });

  const entryBuffers: Buffer[] = [];
  const entryOffsets: number[] = [];
  let cursor = srcTableRel + 4;
  for (const src of opts.sources) {
    entryOffsets.push(cursor);
    const entry = Buffer.concat([
      encodeUtf8String(src.fileUri),
      encodeU30(0), // empty embedded source
      encodeU30(0),
      encodeUtf8String(src.importUri),
      encodeU30(0),
    ]);
    entryBuffers.push(entry);
    cursor += entry.length;
  }

  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32BE(opts.sources.length, 0);
  const indexBuf = Buffer.alloc(opts.sources.length * 4);
  for (const [i, off] of entryOffsets.entries()) {
    indexBuf.writeUInt32BE(off, i * 4);
  }
  const sourceTable = Buffer.concat([countBuf, ...entryBuffers, indexBuf]);
  const constTableRel = srcTableRel + sourceTable.length;

  const componentIndex = Buffer.alloc(36 + offsets.length * 4 + 12);
  componentIndex.writeUInt32BE(srcTableRel, 0);
  componentIndex.writeUInt32BE(constTableRel, 4);
  componentIndex.writeUInt32BE(constTableRel, 8);
  componentIndex.writeUInt32BE(constTableRel, 12);
  componentIndex.writeUInt32BE(constTableRel, 16);
  componentIndex.writeUInt32BE(constTableRel, 20);
  componentIndex.writeUInt32BE(constTableRel, 24);
  componentIndex.writeUInt32BE(constTableRel, 28);
  componentIndex.writeUInt32BE(0, 32);
  for (const [i, offset] of offsets.entries()) componentIndex.writeUInt32BE(offset, 36 + i * 4);
  componentIndex.writeUInt32BE(srcTableRel, componentIndex.length - 12);
  componentIndex.writeUInt32BE(offsets.length, componentIndex.length - 8);
  componentIndex.writeUInt32BE(constTableRel + componentIndex.length, componentIndex.length - 4);

  return Buffer.concat([header, ...bodies, sourceTable, componentIndex]);
}
