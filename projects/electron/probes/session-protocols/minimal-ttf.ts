/**
 * Pure deterministic minimal TrueType (.ttf) generator for cross-origin `@font-face`
 * verification under Chromium OTS (OpenType Sanitizer) + DirectWrite / CoreText.
 *
 * Includes required SFNT tables in strict ASCII-sorted tag order:
 * `OS/2`, `cmap`, `glyf`, `head`, `hhea`, `hmtx`, `loca`, `maxp`, `name`, `post`.
 */

interface SfntTable {
  readonly tag: string;
  readonly data: Uint8Array;
}

function writeU16(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

function writeS16(buf: Uint8Array, offset: number, value: number): void {
  writeU16(buf, offset, value < 0 ? value + 0x10000 : value);
}

function writeU32(buf: Uint8Array, offset: number, value: number): void {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function pad4(data: Uint8Array): Uint8Array {
  const rem = data.length % 4;
  if (rem === 0) {
    return data;
  }
  const out = new Uint8Array(data.length + (4 - rem));
  out.set(data);
  return out;
}

function calcTableChecksum(data: Uint8Array): number {
  const padded = pad4(data);
  let sum = 0;
  for (let i = 0; i < padded.length; i += 4) {
    const word =
      (((padded[i] ?? 0) << 24) |
        ((padded[i + 1] ?? 0) << 16) |
        ((padded[i + 2] ?? 0) << 8) |
        (padded[i + 3] ?? 0)) >>>
      0;
    sum = (sum + word) >>> 0;
  }
  return sum;
}

function buildHeadTable(): Uint8Array {
  const buf = new Uint8Array(54);
  writeU32(buf, 0, 0x00010000); // majorVersion=1, minorVersion=0
  writeU32(buf, 4, 0x00010000); // fontRevision=1.0
  writeU32(buf, 8, 0); // checkSumAdjustment (filled after assembly)
  writeU32(buf, 12, 0x5f0f3cf5); // magicNumber
  writeU16(buf, 16, 0x000b); // flags
  writeU16(buf, 18, 1000); // unitsPerEm
  // created & modified timestamps left 0 (valid per OpenType spec)
  writeS16(buf, 36, 0); // xMin
  writeS16(buf, 38, 0); // yMin
  writeS16(buf, 40, 600); // xMax
  writeS16(buf, 42, 700); // yMax
  writeU16(buf, 44, 0); // macStyle
  writeU16(buf, 46, 8); // lowestRecPPEM
  writeS16(buf, 48, 2); // fontDirectionHint
  writeS16(buf, 50, 0); // indexToLocFormat = 0 (short offsets / 2)
  writeS16(buf, 52, 0); // glyphDataFormat
  return buf;
}

function buildHheaTable(): Uint8Array {
  const buf = new Uint8Array(36);
  writeU32(buf, 0, 0x00010000); // version 1.0
  writeS16(buf, 4, 800); // ascender
  writeS16(buf, 6, -200); // descender
  writeS16(buf, 8, 0); // lineGap
  writeU16(buf, 10, 700); // advanceWidthMax
  writeS16(buf, 12, 0); // minLeftSideBearing
  writeS16(buf, 14, 0); // minRightSideBearing
  writeS16(buf, 16, 600); // xMaxExtent
  writeS16(buf, 18, 1); // caretSlopeRise
  writeS16(buf, 20, 0); // caretSlopeRun
  writeS16(buf, 22, 0); // caretOffset
  writeS16(buf, 32, 0); // metricDataFormat
  writeU16(buf, 34, 2); // numberOfHMetrics (2 glyphs: .notdef, 'A')
  return buf;
}

function buildMaxpTable(): Uint8Array {
  const buf = new Uint8Array(32);
  writeU32(buf, 0, 0x00010000); // version 1.0 (TrueType outlines)
  writeU16(buf, 4, 2); // numGlyphs = 2
  writeU16(buf, 6, 4); // maxPoints
  writeU16(buf, 8, 1); // maxContours
  writeU16(buf, 10, 0); // maxCompositePoints
  writeU16(buf, 12, 0); // maxCompositeContours
  writeU16(buf, 14, 2); // maxZones
  writeU16(buf, 16, 0); // maxTwilightPoints
  writeU16(buf, 18, 0); // maxStorage
  writeU16(buf, 20, 0); // maxFunctionDefs
  writeU16(buf, 22, 0); // maxInstructionDefs
  writeU16(buf, 24, 0); // maxStackElements
  writeU16(buf, 26, 0); // maxSizeOfInstructions
  writeU16(buf, 28, 0); // maxComponentElements
  writeU16(buf, 30, 0); // maxComponentDepth
  return buf;
}

function buildOs2Table(): Uint8Array {
  // OS/2 version 4 (96 bytes)
  const buf = new Uint8Array(96);
  writeU16(buf, 0, 4); // version
  writeS16(buf, 2, 600); // xAvgCharWidth
  writeU16(buf, 4, 400); // usWeightClass (Regular)
  writeU16(buf, 6, 5); // usWidthClass (Normal)
  writeU16(buf, 8, 0); // fsType
  writeS16(buf, 10, 650); // ySubscriptXSize
  writeS16(buf, 12, 600); // ySubscriptYSize
  writeS16(buf, 14, 0); // ySubscriptXOffset
  writeS16(buf, 16, 75); // ySubscriptYOffset
  writeS16(buf, 18, 650); // ySuperscriptXSize
  writeS16(buf, 20, 600); // ySuperscriptYSize
  writeS16(buf, 22, 0); // ySuperscriptXOffset
  writeS16(buf, 24, 350); // ySuperscriptYOffset
  writeS16(buf, 26, 50); // yStrikeoutSize
  writeS16(buf, 28, 300); // yStrikeoutPosition
  writeS16(buf, 30, 0); // sFamilyClass
  // panose (10 bytes at 32..41) left 0
  writeU32(buf, 42, 0x00000001); // ulUnicodeRange1 (Basic Latin)
  // achVendID at 58..61: 'SCWC'
  buf[58] = 0x53;
  buf[59] = 0x43;
  buf[60] = 0x57;
  buf[61] = 0x43;
  writeU16(buf, 62, 0x0040); // fsSelection (REGULAR)
  writeU16(buf, 64, 0x0041); // usFirstCharIndex ('A')
  writeU16(buf, 66, 0x0041); // usLastCharIndex ('A')
  writeS16(buf, 68, 800); // sTypoAscender
  writeS16(buf, 70, -200); // sTypoDescender
  writeS16(buf, 72, 0); // sTypoLineGap
  writeU16(buf, 74, 800); // usWinAscent
  writeU16(buf, 76, 200); // usWinDescent
  writeU32(buf, 78, 0x00000001); // ulCodePageRange1 (Latin 1)
  writeU32(buf, 82, 0); // ulCodePageRange2
  writeS16(buf, 86, 500); // sxHeight
  writeS16(buf, 88, 700); // sCapHeight
  writeU16(buf, 90, 0); // usDefaultChar
  writeU16(buf, 92, 0x0020); // usBreakChar
  writeU16(buf, 94, 1); // usMaxContext
  return buf;
}

function buildHmtxTable(): Uint8Array {
  const buf = new Uint8Array(8);
  // glyph 0 (.notdef): advanceWidth=500, lsb=0
  writeU16(buf, 0, 500);
  writeS16(buf, 2, 0);
  // glyph 1 ('A'): advanceWidth=700, lsb=50
  writeU16(buf, 4, 700);
  writeS16(buf, 6, 50);
  return buf;
}

function buildSimpleRectGlyph(xMax: number, yMax: number): Uint8Array {
  // Simple glyph: 1 contour with 4 on-curve rectangle points (50,0) -> (xMax,0) -> (xMax,yMax) -> (50,yMax)
  const buf = new Uint8Array(32);
  writeS16(buf, 0, 1); // numberOfContours = 1
  writeS16(buf, 2, 50); // xMin
  writeS16(buf, 4, 0); // yMin
  writeS16(buf, 6, xMax); // xMax
  writeS16(buf, 8, yMax); // yMax
  writeU16(buf, 10, 3); // endPtsOfContours[0] = 3
  writeU16(buf, 12, 0); // instructionLength = 0
  // Flags (4 bytes at 14..17):
  // Bit 0: ON_CURVE_POINT (0x01)
  // Bit 4: X_IS_SAME (0x10)
  // Bit 5: Y_IS_SAME (0x20)
  buf[14] = 0x01; // p0: (50, 0) -> dx=50 (s16), dy=0 (s16)
  buf[15] = 0x01 | 0x20; // p1: (xMax, 0) -> dx=xMax-50 (s16), dy=0 (same)
  buf[16] = 0x01 | 0x10; // p2: (xMax, yMax) -> dx=0 (same), dy=yMax (s16)
  buf[17] = 0x01 | 0x20; // p3: (50, yMax) -> dx=-(xMax-50) (s16), dy=0 (same)
  // xCoordinates (3 x s16 at 18..23):
  writeS16(buf, 18, 50);
  writeS16(buf, 20, xMax - 50);
  writeS16(buf, 22, -(xMax - 50));
  // yCoordinates (2 x s16 at 24..27):
  writeS16(buf, 24, 0);
  writeS16(buf, 26, yMax);
  // 28..31 padding to 4-byte boundary (32 bytes total)
  return buf;
}

function buildGlyfAndLocaTables(): { readonly glyf: Uint8Array; readonly loca: Uint8Array } {
  const g0 = buildSimpleRectGlyph(450, 650);
  const g1 = buildSimpleRectGlyph(600, 700);
  const glyf = new Uint8Array(g0.length + g1.length);
  glyf.set(g0, 0);
  glyf.set(g1, g0.length);

  // Short loca (indexToLocFormat = 0): offsets divided by 2 (3 entries for 2 glyphs)
  const loca = new Uint8Array(6);
  writeU16(loca, 0, 0);
  writeU16(loca, 2, g0.length / 2);
  writeU16(loca, 4, glyf.length / 2);
  return { glyf, loca };
}

function buildCmapTable(): Uint8Array {
  // Format 4 subtable mapping U+0041 ('A') -> glyph 1, plus sentinel U+FFFF
  // Header (4) + 1 encoding record (8) = 12 bytes
  // Format 4 subtable: 14 + 2*4 (endCode/reservedPad/startCode/idDelta/idRangeOffset -> 14 + 2 + 2*4*2 = 32 bytes)
  const subtableLength = 32;
  const buf = new Uint8Array(12 + subtableLength);
  writeU16(buf, 0, 0); // version
  writeU16(buf, 2, 1); // numTables = 1
  // Encoding record: Platform 3 (Windows), Encoding 1 (Unicode BMP)
  writeU16(buf, 4, 3);
  writeU16(buf, 6, 1);
  writeU32(buf, 8, 12); // offset to subtable

  const s = 12;
  const segCount = 2;
  writeU16(buf, s + 0, 4); // format 4
  writeU16(buf, s + 2, subtableLength);
  writeU16(buf, s + 4, 0); // language
  writeU16(buf, s + 6, segCount * 2); // segCountX2 = 4
  writeU16(buf, s + 8, 4); // searchRange
  writeU16(buf, s + 10, 1); // entrySelector
  writeU16(buf, s + 12, 0); // rangeShift
  // endCode[2]
  writeU16(buf, s + 14, 0x0041);
  writeU16(buf, s + 16, 0xffff);
  // reservedPad
  writeU16(buf, s + 18, 0);
  // startCode[2]
  writeU16(buf, s + 20, 0x0041);
  writeU16(buf, s + 22, 0xffff);
  // idDelta[2]: (0x0041 + delta) mod 65536 = 1 => delta = 1 - 0x41 = -64
  writeS16(buf, s + 24, 1 - 0x0041);
  writeS16(buf, s + 26, 1);
  // idRangeOffset[2]
  writeU16(buf, s + 28, 0);
  writeU16(buf, s + 30, 0);
  return buf;
}

function encodeUtf16Be(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[i * 2] = (code >>> 8) & 0xff;
    out[i * 2 + 1] = code & 0xff;
  }
  return out;
}

function buildNameTable(familyName: string): Uint8Array {
  const records: readonly { readonly nameId: number; readonly value: string }[] = [
    { nameId: 1, value: familyName },
    { nameId: 2, value: 'Regular' },
    { nameId: 4, value: `${familyName} Regular` },
    { nameId: 5, value: 'Version 1.0' },
    { nameId: 6, value: `${familyName}-Regular` },
  ];

  const encoded = records.map((rec) => ({
    nameId: rec.nameId,
    bytes: encodeUtf16Be(rec.value),
  }));

  const headerSize = 6;
  const recordSize = 12;
  const stringOffset = headerSize + encoded.length * recordSize;
  const totalStringBytes = encoded.reduce((acc, item) => acc + item.bytes.length, 0);
  const buf = new Uint8Array(stringOffset + totalStringBytes);

  writeU16(buf, 0, 0); // format 0
  writeU16(buf, 2, encoded.length);
  writeU16(buf, 4, stringOffset);

  let curStrOffset = 0;
  for (let i = 0; i < encoded.length; i += 1) {
    const item = encoded[i];
    if (!item) {
      continue;
    }
    const base = headerSize + i * recordSize;
    writeU16(buf, base + 0, 3); // platformID = Windows
    writeU16(buf, base + 2, 1); // encodingID = Unicode BMP
    writeU16(buf, base + 4, 0x0409); // languageID = en-US
    writeU16(buf, base + 6, item.nameId);
    writeU16(buf, base + 8, item.bytes.length);
    writeU16(buf, base + 10, curStrOffset);
    buf.set(item.bytes, stringOffset + curStrOffset);
    curStrOffset += item.bytes.length;
  }

  return buf;
}

function buildPostTable(): Uint8Array {
  // Version 3.0 (no glyph names, 32 bytes)
  const buf = new Uint8Array(32);
  writeU32(buf, 0, 0x00030000);
  writeS16(buf, 8, -100); // underlinePosition
  writeS16(buf, 10, 50); // underlineThickness
  return buf;
}

export function buildMinimalProbeTtf(familyName = 'ScwcProbeFont'): Uint8Array {
  const { glyf, loca } = buildGlyfAndLocaTables();

  const tables: SfntTable[] = [
    { tag: 'OS/2', data: buildOs2Table() },
    { tag: 'cmap', data: buildCmapTable() },
    { tag: 'glyf', data: glyf },
    { tag: 'head', data: buildHeadTable() },
    { tag: 'hhea', data: buildHheaTable() },
    { tag: 'hmtx', data: buildHmtxTable() },
    { tag: 'loca', data: loca },
    { tag: 'maxp', data: buildMaxpTable() },
    { tag: 'name', data: buildNameTable(familyName) },
    { tag: 'post', data: buildPostTable() },
  ].sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const numTables = tables.length;
  let searchRange = 16;
  let entrySelector = 0;
  while (searchRange * 2 <= numTables * 16) {
    searchRange *= 2;
    entrySelector += 1;
  }
  const rangeShift = numTables * 16 - searchRange;

  const headerLength = 12 + numTables * 16;
  const paddedTables = tables.map((t) => ({
    tag: t.tag,
    rawLength: t.data.length,
    padded: pad4(t.data),
    checksum: calcTableChecksum(t.data),
  }));

  const totalLength = paddedTables.reduce((acc, t) => acc + t.padded.length, headerLength);
  const font = new Uint8Array(totalLength);

  // Offset subtable
  writeU32(font, 0, 0x00010000); // sfntVersion (TrueType)
  writeU16(font, 4, numTables);
  writeU16(font, 6, searchRange);
  writeU16(font, 8, entrySelector);
  writeU16(font, 10, rangeShift);

  let dataOffset = headerLength;
  let headOffset = -1;
  for (let i = 0; i < paddedTables.length; i += 1) {
    const entry = paddedTables[i];
    if (!entry) {
      continue;
    }
    const dirPos = 12 + i * 16;
    for (let c = 0; c < 4; c += 1) {
      font[dirPos + c] = entry.tag.charCodeAt(c);
    }
    writeU32(font, dirPos + 4, entry.checksum);
    writeU32(font, dirPos + 8, dataOffset);
    writeU32(font, dirPos + 12, entry.rawLength);

    font.set(entry.padded, dataOffset);
    if (entry.tag === 'head') {
      headOffset = dataOffset;
    }
    dataOffset += entry.padded.length;
  }

  if (headOffset >= 0) {
    const wholeChecksum = calcTableChecksum(font);
    const adjustment = (0xb1b0afba - wholeChecksum) >>> 0;
    writeU32(font, headOffset + 8, adjustment);
  }

  return font;
}
