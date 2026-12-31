export interface ReflowableChapter {
  /** Full XHTML skeleton with an empty <body>; the fragment is inserted before </body>. */
  skeleton: string
  /** Inner HTML of the document body. */
  fragment: string
}

export interface ReflowableTocEntry {
  title: string
  chapterIndex: number
  /** UTF-8 byte offset of the target inside the chapter fragment. */
  fragmentOffset: number
  depth: number
}

export interface ReflowableResource {
  data: Uint8Array
}

export interface ReflowableAzw3Options {
  title: string
  author?: string
  publisher?: string
  description?: string
  language?: string
  identifier?: string
  rtl: boolean
  chapters: ReflowableChapter[]
  cssFlows: Uint8Array[]
  resources: ReflowableResource[]
  /** 0-based index into resources. */
  coverResourceIndex?: number
  toc: ReflowableTocEntry[]
}

const NULL_INDEX = 0xffffffff
const RECORD_SIZE = 4096
const MOBI_HEADER_LENGTH = 264
const PALMDOC_HEADER_LENGTH = 16
const KF8_HEADER_END = PALMDOC_HEADER_LENGTH + MOBI_HEADER_LENGTH

function u16(value: number): Uint8Array {
  const out = new Uint8Array(2)
  new DataView(out.buffer).setUint16(0, value & 0xffff, false)
  return out
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setUint32(0, value >>> 0, false)
  return out
}

function concat(parts: Uint8Array[]): Uint8Array {
  let total = 0
  for (const part of parts) total += part.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function padTo(value: Uint8Array, multiple: number, fill = 0): Uint8Array {
  const remainder = value.length % multiple
  if (remainder === 0) return value
  const out = new Uint8Array(value.length + (multiple - remainder))
  out.set(value)
  out.fill(fill, value.length)
  return out
}

function encint(value: number): Uint8Array {
  if (value < 0) throw new Error("encint: negative value")
  const bytes: number[] = []
  let v = value
  do {
    bytes.push(v & 0x7f)
    v = Math.floor(v / 128)
  } while (v > 0)
  bytes.reverse()
  bytes[bytes.length - 1] |= 0x80
  return new Uint8Array(bytes)
}

function encintBackward(value: number): Uint8Array {
  const bytes: number[] = []
  let v = value
  do {
    bytes.push(v & 0x7f)
    v = Math.floor(v / 128)
  } while (v > 0)
  bytes[0] |= 0x80
  bytes.reverse()
  return new Uint8Array(bytes)
}

const BASE32_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUV"

function base32(value: number, width: number): string {
  let out = ""
  let v = value
  for (let i = 0; i < width; i++) {
    out = BASE32_DIGITS[v % 32] + out
    v = Math.floor(v / 32)
  }
  return out
}

function palmDocCompress(input: Uint8Array): Uint8Array {
  const out: number[] = []
  for (const byte of input) {
    if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) {
      out.push(byte)
    } else {
      out.push(0x01, byte)
    }
  }
  return new Uint8Array(out)
}

function utf8Overlap(text: Uint8Array, end: number): number {
  if (end >= text.length) return 0
  let lead = end
  while (lead > 0 && end - lead < 4 && (text[lead - 1] & 0xc0) === 0x80) lead--
  if (lead === 0) return 0
  const leadByte = text[lead - 1]
  let charLength = 0
  if (leadByte >= 0xc0 && leadByte <= 0xdf) charLength = 2
  else if (leadByte >= 0xe0 && leadByte <= 0xef) charLength = 3
  else if (leadByte >= 0xf0 && leadByte <= 0xf7) charLength = 4
  else return 0
  const have = end - (lead - 1)
  return Math.max(0, Math.min(charLength - have, text.length - end))
}

interface TagDef {
  tag: number
  valuesPerEntry: number
  mask: number
  eof: number
}

interface IndexEntryBuild {
  name: string
  data: Uint8Array
}

const TAGX_SKEL: TagDef[] = [
  { tag: 1, valuesPerEntry: 1, mask: 0x03, eof: 0 },
  { tag: 6, valuesPerEntry: 2, mask: 0x0c, eof: 0 },
  { tag: 0, valuesPerEntry: 0, mask: 0x00, eof: 1 },
]

const TAGX_FRAG: TagDef[] = [
  { tag: 2, valuesPerEntry: 1, mask: 0x01, eof: 0 },
  { tag: 3, valuesPerEntry: 1, mask: 0x02, eof: 0 },
  { tag: 4, valuesPerEntry: 1, mask: 0x04, eof: 0 },
  { tag: 6, valuesPerEntry: 2, mask: 0x08, eof: 0 },
  { tag: 0, valuesPerEntry: 0, mask: 0x00, eof: 1 },
]

const TAGX_NCX: TagDef[] = [
  { tag: 1, valuesPerEntry: 1, mask: 0x01, eof: 0 },
  { tag: 2, valuesPerEntry: 1, mask: 0x02, eof: 0 },
  { tag: 3, valuesPerEntry: 1, mask: 0x04, eof: 0 },
  { tag: 4, valuesPerEntry: 1, mask: 0x08, eof: 0 },
  { tag: 21, valuesPerEntry: 1, mask: 0x10, eof: 0 },
  { tag: 22, valuesPerEntry: 1, mask: 0x20, eof: 0 },
  { tag: 23, valuesPerEntry: 1, mask: 0x40, eof: 0 },
  { tag: 6, valuesPerEntry: 2, mask: 0x80, eof: 0 },
  { tag: 0, valuesPerEntry: 0, mask: 0x00, eof: 1 },
]

function trailingZeros(value: number): number {
  let count = 0
  let v = value
  while (v > 0 && (v & 1) === 0) {
    count++
    v >>= 1
  }
  return count
}

function controlByteFor(tags: TagDef[], values: Map<number, number[]>): number {
  let ans = 0
  for (const def of tags) {
    if (def.eof) continue
    const list = values.get(def.tag)
    if (!list || list.length === 0) continue
    const entries = Math.floor(list.length / def.valuesPerEntry)
    ans |= def.mask & (entries << trailingZeros(def.mask))
  }
  return ans & 0xff
}

function encodeIndexEntryData(tags: TagDef[], values: Map<number, number[]>): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([controlByteFor(tags, values)])]
  for (const def of tags) {
    if (def.eof) continue
    const list = values.get(def.tag)
    if (!list) continue
    for (const value of list) parts.push(encint(value))
  }
  return concat(parts)
}

function buildTagx(tags: TagDef[], controlByteCount: number): Uint8Array {
  const body: Uint8Array[] = [encodeUtf8("TAGX"), u32(12 + 4 * tags.length), u32(controlByteCount)]
  for (const tag of tags) body.push(new Uint8Array([tag.tag, tag.valuesPerEntry, tag.mask, tag.eof]))
  return concat(body)
}

function buildIndxHeaderRecord(
  tags: TagDef[],
  totalEntries: number,
  cncxCount: number,
  geometry: { name: string; count: number }[],
): Uint8Array {
  const tagx = padTo(buildTagx(tags, 1), 4)
  const geometryStart = 192 + tagx.length
  const geometryParts: Uint8Array[] = []
  const idxtEntries: number[] = []
  let geometryOffset = 0
  for (const entry of geometry) {
    idxtEntries.push(geometryStart + geometryOffset)
    const nameBytes = encodeUtf8(entry.name)
    if (nameBytes.length > 255) throw new Error("INDX entry name too long")
    const part = new Uint8Array(1 + nameBytes.length + 2)
    part[0] = nameBytes.length
    part.set(nameBytes, 1)
    new DataView(part.buffer).setUint16(1 + nameBytes.length, entry.count, false)
    geometryParts.push(part)
    geometryOffset += part.length
  }
  const geometryBlock = padTo(concat(geometryParts), 4)
  const idxtInner = padTo(
    concat([new Uint8Array([0x49, 0x44, 0x58, 0x54]), ...idxtEntries.map((off) => u16(off))]),
    4,
  )
  const idxtOffset = 192 + tagx.length + geometryBlock.length
  const numRecords = geometry.length

  const header = new Uint8Array(192)
  const view = new DataView(header.buffer)
  header.set(encodeUtf8("INDX"), 0)
  view.setUint32(4, 192, false)
  view.setUint32(16, 2, false)
  view.setUint32(20, idxtOffset, false)
  view.setUint32(24, numRecords, false)
  view.setUint32(28, 65001, false)
  view.setUint32(32, NULL_INDEX, false)
  view.setUint32(36, totalEntries, false)
  view.setUint32(52, cncxCount, false)
  view.setUint32(180, 192, false)

  return concat([header, tagx, geometryBlock, idxtInner])
}

function buildIndxDataRecord(entries: IndexEntryBuild[]): Uint8Array {
  const dataParts: Uint8Array[] = []
  const offsets: number[] = []
  let offset = 192
  for (const entry of entries) {
    offsets.push(offset)
    const nameBytes = encodeUtf8(entry.name)
    if (nameBytes.length > 255) throw new Error("INDX entry name too long")
    const part = new Uint8Array(1 + nameBytes.length + entry.data.length)
    part[0] = nameBytes.length
    part.set(nameBytes, 1)
    part.set(entry.data, 1 + nameBytes.length)
    dataParts.push(part)
    offset += part.length
  }
  const entryData = concat(dataParts)
  const idxtOffset = 192 + entryData.length
  if (idxtOffset > 0xffff) throw new Error("INDX data record too large")
  const idxt = padTo(
    concat([
      new Uint8Array([0x49, 0x44, 0x58, 0x54]),
      ...offsets.map((o) => u16(o)),
      u16(idxtOffset),
    ]),
    4,
  )
  const header = new Uint8Array(192)
  const view = new DataView(header.buffer)
  header.set(encodeUtf8("INDX"), 0)
  view.setUint32(4, 192, false)
  view.setUint32(12, 1, false)
  view.setUint32(20, idxtOffset, false)
  view.setUint32(24, entries.length, false)
  header.fill(0xff, 28, 36)
  return padTo(concat([header, entryData, idxt]), 4)
}

const MAX_INDX_RECORD = 0x10000

function buildIndex(tags: TagDef[], entries: IndexEntryBuild[], cncxRecords: Uint8Array[]): Uint8Array[] {
  const idxtSize = (count: number) => Math.ceil((4 + 2 * (count + 1)) / 4) * 4
  const ranges: { start: number; end: number }[] = []
  let rangeStart = 0
  let rangeLength = 0
  let rangeCount = 0
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    const size = 1 + encodeUtf8(entry.name).length + entry.data.length
    if (192 + size + idxtSize(1) > MAX_INDX_RECORD) throw new Error("INDX entry exceeds 64 KB record limit")
    if (192 + rangeLength + size + idxtSize(rangeCount + 1) > MAX_INDX_RECORD) {
      ranges.push({ start: rangeStart, end: i })
      rangeStart = i
      rangeLength = 0
      rangeCount = 0
    }
    rangeLength += size
    rangeCount++
  }
  if (entries.length > 0) ranges.push({ start: rangeStart, end: entries.length })

  const dataRecords: Uint8Array[] = []
  const geometry: { name: string; count: number }[] = []
  for (const range of ranges) {
    const slice = entries.slice(range.start, range.end)
    dataRecords.push(buildIndxDataRecord(slice))
    geometry.push({ name: slice[slice.length - 1].name, count: slice.length })
  }
  return [
    buildIndxHeaderRecord(tags, entries.length, cncxRecords.length, geometry),
    ...dataRecords,
    ...cncxRecords,
  ]
}

function buildCncx(selectors: string[]): { records: Uint8Array[]; offsets: number[] } {
  const LIMIT = 0xfbf8
  const records: Uint8Array[] = []
  const offsets: number[] = []
  let current: number[] = []
  const flush = () => {
    if (current.length === 0) return
    const raw = new Uint8Array(current)
    const aligned = padTo(raw, 4)
    records.push(aligned)
    current = []
  }
  for (const selector of selectors) {
    const bytes = encodeUtf8(selector)
    const entry = concat([encint(bytes.length), bytes])
    if (entry.length > LIMIT) throw new Error("CNCX label exceeds 64 KB record limit")
    if (current.length + entry.length > LIMIT) flush()
    offsets.push(records.length * 0x10000 + current.length)
    for (const b of entry) current.push(b)
  }
  flush()
  return { records, offsets }
}

function buildExthRecord(type: number, data: Uint8Array): Uint8Array {
  return concat([u32(type), u32(8 + data.length), data])
}

function makeAsin(title: string): string {
  let hash = 2166136261 >>> 0
  for (let i = 0; i < title.length; i++) {
    hash ^= title.charCodeAt(i)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return `B0${base32(hash, 8)}`
}

function normalizeLanguage(language: string | undefined): string {
  const value = (language || "en").trim().toLowerCase()
  if (!value) return "en"
  return value.split(/[-_]/)[0] || "en"
}

function localeFor(language: string): number {
  switch (language) {
    case "zh":
      return 2052
    case "ja":
      return 1041
    case "ko":
      return 1042
    case "fr":
      return 1036
    case "de":
      return 1031
    case "es":
      return 3082
    default:
      return 9
  }
}

function sanitizePdbName(title: string): string {
  const ascii = title
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .replace(/\s+/g, "_")
  return (ascii || "Kindle_Book").slice(0, 31)
}

function timestampNow(): number {
  return Math.floor(Date.now() / 1000) + 2082844800
}

function buildPdb(name: string, records: Uint8Array[]): Uint8Array {
  const count = records.length
  const pdbName = encodeUtf8(sanitizePdbName(name).padEnd(32, "\0")).slice(0, 32)
  const header = new Uint8Array(78)
  header.set(pdbName, 0)
  const view = new DataView(header.buffer)
  const now = timestampNow()
  view.setUint32(36, now, false)
  view.setUint32(40, now, false)
  header.set(encodeUtf8("BOOK"), 60)
  header.set(encodeUtf8("MOBI"), 64)
  view.setUint32(68, (2 * count + 1) >>> 0, false)
  view.setUint16(76, count, false)

  const entries = new Uint8Array(count * 8)
  const entriesView = new DataView(entries.buffer)
  let offset = 78 + count * 8 + 2
  for (let i = 0; i < count; i++) {
    entriesView.setUint32(i * 8, offset, false)
    entriesView.setUint32(i * 8 + 4, i * 2, false)
    offset += records[i].length
  }
  return concat([header, entries, new Uint8Array(2), ...records])
}

interface ResolvedTocEntry {
  title: string
  chapterIndex: number
  fragmentOffset: number
  depth: number
  offset: number
  length: number
  parent?: number
  firstChild?: number
  lastChild?: number
}

interface IndexableTbsEntry {
  index: number
  start: number
  length: number
  depth: number
  parent?: number
  firstChild?: number
  lastChild?: number
  title: string
}

type TbsAction = "spans" | "ends" | "starts" | "completes"

interface StrandEntry extends IndexableTbsEntry {
  action: TbsAction
  startOffset: number
  lengthOffset: number
  textRecordLength: number
}

type ExtraFlags = Map<number, number | boolean>
type TbsSequence = [number, ExtraFlags]

function fillStrandEntry(entry: IndexableTbsEntry, recordLength: number, recordStart: number): StrandEntry {
  const startOffset = entry.start - recordStart
  const lengthOffset = startOffset + entry.length
  let action: TbsAction
  if (startOffset < 0) action = lengthOffset > recordLength ? "spans" : "ends"
  else action = lengthOffset > recordLength ? "starts" : "completes"
  return {
    ...entry,
    action,
    startOffset,
    lengthOffset,
    textRecordLength: recordLength,
  }
}

function populateStrand(parent: StrandEntry, entries: StrandEntry[]): StrandEntry[] {
  const ans: StrandEntry[] = [parent]
  const childIndex = entries.findIndex((child) => child.parent === parent.index)
  if (childIndex >= 0) {
    const [child] = entries.splice(childIndex, 1)
    ans.push(...populateStrand(child, entries))
  } else {
    let currentIndex = parent.index
    const siblings: StrandEntry[] = []
    for (const entry of [...entries]) {
      if (
        entry.depth === parent.depth &&
        entry.parent === parent.parent &&
        entry.index === currentIndex + 1
      ) {
        currentIndex += 1
        const pos = entries.indexOf(entry)
        if (pos >= 0) entries.splice(pos, 1)
        const hasChildren = entries.some((child) => child.parent === entry.index)
        if (hasChildren) {
          siblings.push(...populateStrand(entry, entries))
          break
        }
        siblings.push(entry)
      }
    }
    ans.push(...siblings)
  }
  return ans
}

function separateStrands(entries: StrandEntry[]): Map<number, StrandEntry[]>[] {
  const working = entries.slice()
  const strands: Map<number, StrandEntry[]>[] = []
  while (working.length > 0) {
    const top = working.shift() as StrandEntry
    const strand = populateStrand(top, working)
    const layers = new Map<number, StrandEntry[]>()
    for (const entry of strand) {
      const list = layers.get(entry.depth)
      if (list) list.push(entry)
      else layers.set(entry.depth, [entry])
    }
    strands.push(layers)
  }
  return strands
}

function collectIndexingData(entries: IndexableTbsEntry[], recordLengths: number[]): Map<number, StrandEntry[]>[][] {
  const sorted = entries.slice().sort((a, b) => a.start - b.start)
  const data: Map<number, StrandEntry[]>[][] = []
  let recordStart = 0
  for (const recordLength of recordLengths) {
    const nextRecordStart = recordStart + recordLength
    const local: StrandEntry[] = []
    for (const entry of sorted) {
      if (entry.start >= nextRecordStart) break
      if (entry.start + entry.length <= recordStart) continue
      local.push(fillStrandEntry(entry, recordLength, recordStart))
    }
    data.push(separateStrands(local))
    recordStart += recordLength
  }
  return data
}

class NegativeStrandIndexError extends Error {}

function encodeStrandsAsSequences(strands: Map<number, StrandEntry[]>[], tbsType: number): TbsSequence[] {
  const ans: TbsSequence[] = []
  let lastIndex: number | null = null
  let firstEntry: StrandEntry | null = null
  for (const strand of strands) {
    for (const entries of strand.values()) {
      for (const entry of entries) {
        if (!firstEntry) firstEntry = entry
      }
    }
  }

  for (const strand of strands) {
    const strandSeqs: TbsSequence[] = []
    for (const entries of strand.values()) {
      const extra: ExtraFlags = new Map()
      if (entries[entries.length - 1].action === "spans") extra.set(0b1, 0)
      if (entries[0] === firstEntry) extra.set(0b10, tbsType)
      if (entries.length > 1) extra.set(0b100, entries.length)
      let index = entries[0].index - (entries[0].parent || 0)
      if (ans.length > 0 && strandSeqs.length === 0) {
        index = (lastIndex ?? 0) - entries[0].index
        if (index < 0) {
          if (tbsType === 5) index = -index
          else throw new NegativeStrandIndexError("Negative strand index")
        } else {
          extra.set(0b1000, true)
        }
      }
      lastIndex = entries[entries.length - 1].index
      strandSeqs.push([index, extra])
    }
    for (let i = 0; i < strandSeqs.length; i++) {
      if (i + 1 < strandSeqs.length) {
        if (strandSeqs[i][1].has(0b1) && strandSeqs[i + 1][1].has(0b1)) {
          strandSeqs[i][1].delete(0b1)
        }
      }
    }
    ans.push(...strandSeqs)
  }
  return ans
}

function encodeFvwi(value: number, flags: number, flagSize: number): Uint8Array {
  const combined = value * 2 ** flagSize + (flags & ((1 << flagSize) - 1))
  return encint(combined)
}

function encodeTbs(value: number, extra: ExtraFlags, flagSize: number): Uint8Array {
  let flags = 0
  for (const flag of extra.keys()) flags |= flag
  const parts: Uint8Array[] = [encodeFvwi(value, flags, flagSize)]
  if (extra.has(0b0010)) parts.push(encint(extra.get(0b0010) as number))
  if (extra.has(0b0100)) parts.push(new Uint8Array([extra.get(0b0100) as number]))
  if (extra.has(0b0001)) parts.push(encint(extra.get(0b0001) as number))
  return concat(parts)
}

function sequencesToBytes(sequences: TbsSequence[]): Uint8Array {
  const parts: Uint8Array[] = []
  let flagSize = 3
  for (const [value, extra] of sequences) {
    parts.push(encodeTbs(value, extra, flagSize))
    flagSize = 4
  }
  return concat(parts)
}

function calculateAllTbs(entries: IndexableTbsEntry[], recordLengths: number[]): Uint8Array[] {
  const indexingData = collectIndexingData(entries, recordLengths)
  return indexingData.map((strands) => {
    let sequences: TbsSequence[]
    try {
      sequences = encodeStrandsAsSequences(strands, 8)
    } catch (error) {
      if (error instanceof NegativeStrandIndexError) {
        sequences = encodeStrandsAsSequences(strands, 5)
      } else {
        throw error
      }
    }
    return sequencesToBytes(sequences)
  })
}

function encodeTrailingData(raw: Uint8Array): Uint8Array {
  let lsize = 1
  for (;;) {
    const encoded = encintBackward(raw.length + lsize)
    if (encoded.length === lsize) return concat([raw, encoded])
    lsize++
  }
}

function prepareChapter(chapter: ReflowableChapter, index: number): {
  skeleton: Uint8Array
  fragment: Uint8Array
  bodyAid: string
  insertOffset: number
} {
  const bodyAid = `b${base32(index, 4)}`
  let skeleton = chapter.skeleton
  const bodyMatch = /<body\b[^>]*>/i.exec(skeleton)
  if (!bodyMatch) throw new Error("内部错误：文字章节缺少 body 标签")
  let bodyTag = bodyMatch[0]
  if (/\said\s*=/i.test(bodyTag)) {
    bodyTag = bodyTag.replace(/\said\s*=\s*["'][^"']*["']/i, ` aid="${bodyAid}"`)
  } else {
    bodyTag = bodyTag.replace(/>$/, ` aid="${bodyAid}">`)
  }
  skeleton = skeleton.slice(0, bodyMatch.index) + bodyTag + skeleton.slice(bodyMatch.index + bodyMatch[0].length)
  const closeIndex = skeleton.toLowerCase().indexOf("</body>")
  if (closeIndex < 0) throw new Error("内部错误：文字章节缺少 </body>")
  const insertOffset = encodeUtf8(skeleton.slice(0, closeIndex)).length
  return {
    skeleton: encodeUtf8(skeleton),
    fragment: encodeUtf8(chapter.fragment),
    bodyAid,
    insertOffset,
  }
}

export function buildReflowableAzw3(options: ReflowableAzw3Options): Uint8Array {
  if (options.chapters.length === 0) throw new Error("至少需要一个文字章节")

  const title = (options.title || "Untitled").trim() || "Untitled"
  const language = normalizeLanguage(options.language)
  const chapters = options.chapters.map(prepareChapter)

  const skeletonParts: Uint8Array[] = []
  const skeletonMeta: {
    start: number
    length: number
    insertPos: number
    fragLength: number
    bodyAid: string
    fragmentStart: number
  }[] = []
  let flowOffset = 0
  for (let i = 0; i < chapters.length; i++) {
    const chapter = chapters[i]
    const skeletonStart = flowOffset
    const insertPos = skeletonStart + chapter.insertOffset
    skeletonParts.push(chapter.skeleton, chapter.fragment)
    skeletonMeta.push({
      start: skeletonStart,
      length: chapter.skeleton.length,
      insertPos,
      fragLength: chapter.fragment.length,
      bodyAid: chapter.bodyAid,
      fragmentStart: insertPos,
    })
    flowOffset += chapter.skeleton.length + chapter.fragment.length
  }

  const htmlBytes = concat(skeletonParts)
  const textLength = htmlBytes.length
  const cssFlows = options.cssFlows
  const combinedText = concat([htmlBytes, ...cssFlows])
  const flowsLength = combinedText.length
  const flowCount = 1 + cssFlows.length

  // Resolve TOC entries.
  interface RawToc {
    oldId: number
    title: string
    chapterIndex: number
    fragmentOffset: number
    depth: number
    offset: number
    parentId?: number
    childIds: number[]
  }
  const rawToc: RawToc[] = []
  for (const entry of options.toc) {
    if (
      entry.chapterIndex < 0 ||
      entry.chapterIndex >= chapters.length ||
      !isFinite(entry.chapterIndex)
    ) {
      continue
    }
    const chapter = skeletonMeta[entry.chapterIndex]
    const maxOffset = chapter.fragLength
    const fragmentOffset = Math.max(0, Math.min(Math.round(entry.fragmentOffset), maxOffset))
    rawToc.push({
      oldId: rawToc.length,
      title: entry.title || "未命名章节",
      chapterIndex: entry.chapterIndex,
      fragmentOffset,
      depth: Math.max(0, Math.round(entry.depth)),
      offset: chapter.insertPos + fragmentOffset,
      childIds: [],
    })
  }
  if (rawToc.length === 0) {
    rawToc.push({
      oldId: 0,
      title: title,
      chapterIndex: 0,
      fragmentOffset: 0,
      depth: 0,
      offset: skeletonMeta[0].insertPos,
      childIds: [],
    })
  }
  const stack: number[] = []
  for (let i = 0; i < rawToc.length; i++) {
    while (stack.length > 0 && rawToc[stack[stack.length - 1]].depth >= rawToc[i].depth) {
      stack.pop()
    }
    if (stack.length > 0) {
      const parentId = stack[stack.length - 1]
      rawToc[i].parentId = parentId
      rawToc[parentId].childIds.push(i)
    }
    stack.push(i)
  }

  const order = rawToc
    .map((_, i) => i)
    .sort((a, b) => {
      const ea = rawToc[a]
      const eb = rawToc[b]
      return ea.depth - eb.depth || ea.offset - eb.offset || a - b
    })
  const newIndexByOld = new Map<number, number>()
  order.forEach((oldId, newId) => newIndexByOld.set(oldId, newId))

  const resolvedToc: ResolvedTocEntry[] = order.map((oldId) => {
    const entry = rawToc[oldId]
    const childIds = entry.childIds
      .slice()
      .sort((a, b) => rawToc[a].offset - rawToc[b].offset || a - b)
    const mappedChildren = childIds
      .map((id) => newIndexByOld.get(id))
      .filter((id): id is number => id !== undefined)
    let nextStart = textLength
    for (const other of rawToc) {
      if (other.offset > entry.offset && other.depth <= entry.depth) {
        if (other.offset < nextStart) nextStart = other.offset
      }
    }
    const parent = entry.parentId !== undefined ? newIndexByOld.get(entry.parentId) : undefined
    return {
      title: entry.title,
      chapterIndex: entry.chapterIndex,
      fragmentOffset: entry.fragmentOffset,
      depth: entry.depth,
      offset: entry.offset,
      length: Math.max(0, nextStart - entry.offset),
      parent,
      firstChild: mappedChildren.length > 0 ? mappedChildren[0] : undefined,
      lastChild: mappedChildren.length > 0 ? mappedChildren[mappedChildren.length - 1] : undefined,
    }
  })

  const tbsEntries: IndexableTbsEntry[] = resolvedToc.map((entry, index) => ({
    index,
    start: entry.offset,
    length: entry.length,
    depth: entry.depth,
    parent: entry.parent,
    firstChild: entry.firstChild,
    lastChild: entry.lastChild,
    title: entry.title,
  }))

  // Fragment and skeleton index entries.
  const fragmentCncx = buildCncx(skeletonMeta.map((meta) => `P-//*[@aid='${meta.bodyAid}']`))
  const fragmentEntries: IndexEntryBuild[] = skeletonMeta.map((meta, i) => ({
    name: String(meta.insertPos).padStart(10, "0"),
    data: concat([
      new Uint8Array([0x0f]),
      encint(fragmentCncx.offsets[i]),
      encint(i),
      encint(i),
      encint(0),
      encint(meta.fragLength),
    ]),
  }))
  const skeletonEntries: IndexEntryBuild[] = skeletonMeta.map((meta, i) => ({
    name: `SKEL${String(i).padStart(10, "0")}`,
    data: concat([
      new Uint8Array([0x0a]),
      encint(1),
      encint(1),
      encint(meta.start),
      encint(meta.length),
      encint(meta.start),
      encint(meta.length),
    ]),
  }))

  // NCX index entries.
  const ncxCncx = buildCncx(resolvedToc.map((entry) => entry.title))
  const ncxNameWidth = Math.max(2, resolvedToc.length > 0 ? (resolvedToc.length - 1).toString(16).length : 2)
  const ncxEntries: IndexEntryBuild[] = resolvedToc.map((entry, i) => {
    const values = new Map<number, number[]>()
    values.set(1, [entry.offset])
    values.set(2, [entry.length])
    values.set(3, [ncxCncx.offsets[i]])
    values.set(4, [entry.depth])
    if (entry.parent !== undefined) values.set(21, [entry.parent])
    if (entry.firstChild !== undefined) values.set(22, [entry.firstChild])
    if (entry.lastChild !== undefined) values.set(23, [entry.lastChild])
    values.set(6, [entry.chapterIndex, entry.fragmentOffset])
    return {
      name: i.toString(16).toUpperCase().padStart(ncxNameWidth, "0"),
      data: encodeIndexEntryData(TAGX_NCX, values),
    }
  })

  const fragIndex = buildIndex(TAGX_FRAG, fragmentEntries, fragmentCncx.records)
  const skelIndex = buildIndex(TAGX_SKEL, skeletonEntries, [])
  const ncxIndex = buildIndex(TAGX_NCX, ncxEntries, ncxCncx.records)

  // Split flows into text records with overlap, TBS and PalmDOC compression.
  const rawChunks: Uint8Array[] = []
  for (let start = 0; start < flowsLength; start += RECORD_SIZE) {
    rawChunks.push(combinedText.subarray(start, Math.min(start + RECORD_SIZE, flowsLength)))
  }
  const uncompressedLengths = rawChunks.map((chunk) => chunk.length)
  const tbsPerRecord = calculateAllTbs(tbsEntries, uncompressedLengths)
  const textRecords: Uint8Array[] = []
  let recordStart = 0
  let recordsSize = 0
  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i]
    const end = recordStart + chunk.length
    const compressed = palmDocCompress(chunk)
    const overlapLength = utf8Overlap(combinedText, end)
    const overlap = combinedText.subarray(end, end + overlapLength)
    const tbs = encodeTrailingData(tbsPerRecord[i] || new Uint8Array(0))
    const record = concat([compressed, overlap, new Uint8Array([overlapLength]), tbs])
    textRecords.push(record)
    recordsSize += record.length
    recordStart = end
  }

  const textRecordCount = textRecords.length
  const padSize = (4 - (recordsSize % 4)) % 4
  const paddingRecords = padSize > 0 ? [new Uint8Array(padSize)] : []
  const firstNonTextRecord = 1 + textRecordCount + paddingRecords.length

  const nonBookRecords: Uint8Array[] = []
  let nextRecord = firstNonTextRecord
  const push = (records: Uint8Array[]) => {
    nonBookRecords.push(...records)
    nextRecord += records.length
  }

  const fragmentIndexRecord = nextRecord
  push(fragIndex)
  const skeletonIndexRecord = nextRecord
  push(skelIndex)
  const ncxIndexRecord = nextRecord
  push(ncxIndex)

  const firstResourceRecord = nextRecord
  const resourceRecords: Uint8Array[] = options.resources.map((resource) => resource.data)
  const resourceCount = resourceRecords.length
  push(resourceRecords)

  const fdstRecord = nextRecord
  const fdstParts: Uint8Array[] = [
    encodeUtf8("FDST"),
    u32(12),
    u32(flowCount),
    u32(0),
    u32(textLength),
  ]
  let cssFlowOffset = textLength
  for (const flow of cssFlows) {
    fdstParts.push(u32(cssFlowOffset), u32(cssFlowOffset + flow.length))
    cssFlowOffset += flow.length
  }
  push([concat(fdstParts)])

  const flisRecord = nextRecord
  push([
    new Uint8Array([
      0x46, 0x4c, 0x49, 0x53, 0x00, 0x00, 0x00, 0x08, 0x00, 0x41, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x00, 0xff, 0xff, 0xff, 0xff, 0x00, 0x01, 0x00, 0x03, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00,
      0x00, 0x01, 0xff, 0xff, 0xff, 0xff,
    ]),
  ])

  const fcisRecord = nextRecord
  const fcis = new Uint8Array(52)
  const fcisView = new DataView(fcis.buffer)
  fcis.set(encodeUtf8("FCIS"), 0)
  fcisView.setUint32(4, 20, false)
  fcisView.setUint32(8, 16, false)
  fcisView.setUint32(12, 2, false)
  fcisView.setUint32(20, flowsLength, false)
  fcisView.setUint32(28, 40, false)
  fcisView.setUint32(36, 40, false)
  fcisView.setUint32(40, 8, false)
  fcisView.setUint32(44, 0x00010001, false)
  push([fcis])

  push([new Uint8Array([0xe9, 0x8e, 0x0d, 0x0a])])

  // EXTH metadata (reflowable: no fixed-layout EXTH records).
  const asin = makeAsin(`${title}:${options.identifier || ""}`)
  const exthRecords: Uint8Array[] = []
  const addText = (type: number, value: string | undefined) => {
    if (!value) return
    const bytes = encodeUtf8(value)
    if (bytes.length > 0) exthRecords.push(buildExthRecord(type, bytes))
  }
  const addU32 = (type: number, value: number) => exthRecords.push(buildExthRecord(type, u32(value)))

  if (options.author) addText(100, options.author)
  if (options.publisher) addText(101, options.publisher)
  if (options.description) {
    addText(
      103,
      options.description.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 2000),
    )
  }
  addText(503, title)
  addText(501, "EBOK")
  addText(113, asin)
  addText(504, asin)
  addText(112, `kindle-tools:${options.identifier || title}`)
  addText(524, language)
  addText(527, options.rtl ? "rtl" : "ltr")
  addText(525, options.rtl ? "horizontal-rl" : "horizontal-lr")
  addU32(125, resourceCount)
  if (
    options.coverResourceIndex !== undefined &&
    options.coverResourceIndex >= 0 &&
    options.coverResourceIndex < resourceCount
  ) {
    addText(129, `kindle:embed:${base32(options.coverResourceIndex, 4)}`)
    addU32(201, options.coverResourceIndex)
    addU32(202, options.coverResourceIndex)
    addU32(203, 0)
  }
  addU32(131, 0)
  addU32(204, 201)
  addU32(205, 2)
  addU32(206, 9)
  addU32(207, 0)
  addText(535, "0730-890adc2")
  addText(528, "true")

  const exthBody = concat(exthRecords)
  const exthBlock = padTo(
    concat([encodeUtf8("EXTH"), u32(12 + exthBody.length), u32(exthRecords.length), exthBody]),
    4,
  )

  const titleBytes = encodeUtf8(title)
  const titleOffset = KF8_HEADER_END + exthBlock.length

  const record0 = new Uint8Array(titleOffset + titleBytes.length + 8192)
  const r0 = new DataView(record0.buffer)
  r0.setUint16(0, 2, false)
  r0.setUint16(2, 0, false)
  r0.setUint32(4, flowsLength, false)
  r0.setUint16(8, textRecordCount, false)
  r0.setUint16(10, RECORD_SIZE, false)
  r0.setUint16(12, 0, false)
  r0.setUint16(14, 0, false)

  record0.set(encodeUtf8("MOBI"), 16)
  r0.setUint32(20, MOBI_HEADER_LENGTH, false)
  r0.setUint32(24, 2, false)
  r0.setUint32(28, 65001, false)
  r0.setUint32(32, 0x9e3779b9, false)
  r0.setUint32(36, 8, false)
  for (let off = 40; off <= 76; off += 4) r0.setUint32(off, NULL_INDEX, false)
  r0.setUint32(80, firstNonTextRecord, false)
  r0.setUint32(84, titleOffset, false)
  r0.setUint32(88, titleBytes.length, false)
  r0.setUint32(92, localeFor(language), false)
  r0.setUint32(96, 0, false)
  r0.setUint32(100, 0, false)
  r0.setUint32(104, 8, false)
  r0.setUint32(108, resourceCount > 0 ? firstResourceRecord : NULL_INDEX, false)
  r0.setUint32(112, 0, false)
  r0.setUint32(116, 0, false)
  r0.setUint32(120, 0, false)
  r0.setUint32(124, 0, false)
  r0.setUint32(128, 0x50, false)
  r0.setUint32(164, NULL_INDEX, false)
  r0.setUint32(168, NULL_INDEX, false)
  r0.setUint32(172, 0, false)
  r0.setUint32(176, 0, false)
  r0.setUint32(180, 0, false)
  r0.setUint32(192, fdstRecord, false)
  r0.setUint32(196, flowCount, false)
  r0.setUint32(200, fcisRecord, false)
  r0.setUint32(204, 1, false)
  r0.setUint32(208, flisRecord, false)
  r0.setUint32(212, 1, false)
  r0.setUint32(224, NULL_INDEX, false)
  r0.setUint32(228, 0, false)
  r0.setUint32(232, NULL_INDEX, false)
  r0.setUint32(236, NULL_INDEX, false)
  r0.setUint32(240, 3, false)
  r0.setUint32(244, ncxIndexRecord, false)
  r0.setUint32(248, fragmentIndexRecord, false)
  r0.setUint32(252, skeletonIndexRecord, false)
  r0.setUint32(256, NULL_INDEX, false)
  r0.setUint32(260, NULL_INDEX, false)
  r0.setUint32(264, NULL_INDEX, false)
  r0.setUint32(268, 0, false)
  r0.setUint32(272, NULL_INDEX, false)
  r0.setUint32(276, 0, false)

  record0.set(exthBlock, KF8_HEADER_END)
  record0.set(titleBytes, titleOffset)

  const records: Uint8Array[] = [record0, ...textRecords, ...paddingRecords, ...nonBookRecords]
  return buildPdb(title, records)
}
