// ⚡ (2026-12-02, no record read whole; the /charts profile at 4x CPU: the worst single task, 190 ms, was one read of an
// unchunked record) A D / W / M RECORD OF MORE THAN CHUNK_ROWS ROWS IS STORED CHUNKED (layout 2, barsIDBChunks.js: chunk
// windows counted in days), and the pack's daily delta is merged INTO a chunked record.
//   DC1 (red first) a long D series is stored as a manifest plus chunks; adding a day reads no stored row and puts one
//       chunk plus the manifest; idbGet hands back the same rows
//   DC2 differential: every sequence of writes (full answers, deltas, short and long) reads back exactly what the one
//       write rule (barsMerge mergeMonotonic) gives on one whole record
//   DC3 CHUNK_ROWS rows or fewer stay ONE record (one read, as before); a record that grows past it is handed to the
//       chunked write with every row kept
//   DC4 (red first) a chunked D record RECEIVES the pack delta: the new day is merged, only the last chunk is read, the
//       record is re-stamped, and so it never ages out while the delta keeps arriving; CONTROL: without the delta it does
//   DC5 a delta whose rows revise stored days (the same dates, new values) lands on the chunked record as on a whole one
//   DC6 the reader's daily rule holds for a manifest: past DAILY_MAX_AGE it reads as absent, a delta WRITE (a save) is
//       not merged into it, a full answer replaces it
//   DC7 an older tab's whole-record write over a chunked D record (with or without removing its chunks): the reader
//       serves the whole record, and the next chunked write leaves no chunk of the old manifest behind
//   DC8 W and M: a window never holds more than CHUNK_ROWS rows, and the rows round-trip
//   DC9 rows a chunk cannot place (a label that is not a real day, labels out of order) are stored whole, as before
//   DC10 a chunk of a manifest missing or altered: the reader serves nothing (never half a series), the delta skips it
//   DC11 CONTROL: an intraday manifest is still skipped by the pack delta
// All prices are synthetic.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB, chunkRowsOf, chunkWithRows } from '../data/barStore/testing/fakeIndexedDB'
import { mergeMonotonic, mergeDelta } from './barsMerge'
import { CHUNK_ROWS, chunkIdOf, groupByChunk, rowsChunkable, dailyChunkable } from './barsIDBChunks'

vi.mock('./marketSession', async (importOriginal) => ({ ...(await importOriginal()), classifyIntradayTail: () => 'current' }))

let fake
let IDB
beforeEach(async () => {
  vi.resetModules()
  fake = installFakeIndexedDB()
  IDB = await import('./barsIDB')
})
afterEach(() => { vi.restoreAllMocks() })

const DAY = 86400000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
/** `n` consecutive weekdays from `from` ('YYYY-MM-DD'), as D rows. */
function days(from, n, c = 100) {
  const out = []
  for (let ms = Date.parse(`${from}T00:00:00Z`); out.length < n; ms += DAY) {
    const dow = new Date(ms).getUTCDay()
    if (dow === 0 || dow === 6) continue
    const i = out.length
    const px = c + (i % 11) * 0.25
    out.push({ t: iso(ms), o: px, h: px + 1, l: px - 1, c: px, v: 1000 + i })
  }
  return out
}
/** the weekday after `label` */
function nextDay(label) {
  let ms = Date.parse(`${label}T00:00:00Z`) + DAY
  while ([0, 6].includes(new Date(ms).getUTCDay())) ms += DAY
  return iso(ms)
}
const row = (t, c = 200) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 5 })
const chunkKeysOf = (key) => [...fake._rows().keys()].filter((k) => String(k).startsWith(`${key}#`)).sort()
const stored = (key) => fake._rows().get(key)

describe('a long D / W / M record is stored chunked', () => {
  it('DC1 a long D series is a manifest plus chunks; adding a day reads no stored row', async () => {
    const s = days('2012-01-03', 3400)             // (longer than the intraday tail's cap: a D series has none)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const m = stored('AAA_D')
    expect(m.layout, 'the D record is stored chunked').toBe(3)
    expect(Array.isArray(m.bars)).toBe(false)
    expect(m.n, 'every row is kept').toBe(3400)
    expect(m.chunks.every((c) => c.n <= CHUNK_ROWS)).toBe(true)
    expect(m.chunks.length).toBeGreaterThan(4)
    expect(m.firstT).toBe(s[0].t)
    expect(m.lastT).toBe(s[s.length - 1].t)
    const readBefore = fake._rowsRead()
    const putsBefore = fake._puts()
    const more = [...s, row(nextDay(s[s.length - 1].t))]
    await IDB.idbPutMonotonic('AAA', 'D', more, { returnRows: false })
    expect(fake._rowsRead() - readBefore, 'the write deserialised stored rows').toBe(0)
    expect(fake._puts() - putsBefore, 'one chunk and the manifest').toBe(2)
    const got = await IDB.idbGet('AAA', 'D')
    expect(got.bars).toEqual(more)
    expect(got.lastT).toBe(more[more.length - 1].t)
    // no single read deserialised more than one chunk
    expect(Math.max(...fake._readLog().map((r) => r.rows))).toBeLessThanOrEqual(CHUNK_ROWS)
  })

  it('DC2 every write sequence reads back what the one write rule gives on a whole record', async () => {
    let seed = 11
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const base = days('2012-01-03', 3200)
    let checked = 0
    let sawChunked = 0, sawWhole = 0
    for (let run = 0; run < 30; run++) {
      fake._clear()
      const sym = `R${run}`
      let ref = null
      for (let op = 0; op < 7; op++) {
        const kind = rnd()
        let bars, opts
        if (kind < 0.35) {                     // a full answer: a window of the base, values of this op
          const a = Math.floor(rnd() * 2000), n = 1 + Math.floor(rnd() * 1100)
          bars = base.slice(a, a + n).map((b) => ({ ...b, c: b.c + op, h: b.h + op }))
          opts = {}
        } else if (kind < 0.55) {              // a short full answer (a young listing)
          const a = Math.floor(rnd() * 3000), n = 1 + Math.floor(rnd() * 200)
          bars = base.slice(a, a + n).map((b) => ({ ...b, c: b.c + op }))
          opts = {}
        } else {                               // a delta: a few days near what is stored (or anywhere, when nothing is)
          const at = ref ? base.findIndex((b) => b.t === ref[ref.length - 1].t) : Math.floor(rnd() * 3000)
          const a = Math.max(0, at - Math.floor(rnd() * 4)), n = 1 + Math.floor(rnd() * 6)
          bars = base.slice(a, a + n).map((b) => ({ ...b, c: b.c + op * 0.5 }))
          opts = { delta: true }
        }
        if (!bars.length) continue
        await IDB.idbPutMonotonic(sym, 'D', bars, { ...opts, returnRows: false })
        const next = mergeMonotonic(ref, bars, { delta: !!opts.delta, curIsNewer: false })
        if (next && next.length) ref = next
        const got = await IDB.idbGet(sym, 'D')
        expect(got ? got.bars : null, `run ${run} op ${op}`).toEqual(ref)
        if (got) { checked++; if (stored(`${sym}_D`).layout === 3) sawChunked++; else sawWhole++ }
      }
    }
    expect(checked).toBeGreaterThan(120)
    expect(sawChunked, 'NON-VACUITY: chunked records were exercised').toBeGreaterThan(30)
    expect(sawWhole, 'NON-VACUITY: whole records were exercised').toBeGreaterThan(5)
  })

  it('DC3 a short record stays one record; growing past CHUNK_ROWS hands it to the chunked write', async () => {
    const s = days('2024-01-02', CHUNK_ROWS)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    expect(stored('AAA_D').layout, `${CHUNK_ROWS} rows: one record`).toBeUndefined()
    expect(stored('AAA_D').bars.length).toBe(CHUNK_ROWS)
    expect(chunkKeysOf('AAA_D')).toEqual([])
    // a delta that keeps it at CHUNK_ROWS (a revised last day): still one record
    await IDB.idbPutMonotonic('AAA', 'D', [{ ...s[s.length - 1], c: 7 }], { delta: true, returnRows: false })
    expect(stored('AAA_D').layout).toBeUndefined()
    expect(stored('AAA_D').bars[CHUNK_ROWS - 1].c).toBe(7)
    // one more day: CHUNK_ROWS + 1 rows
    const d = row(nextDay(s[s.length - 1].t))
    await IDB.idbPutMonotonic('AAA', 'D', [d], { delta: true, returnRows: false })
    expect(stored('AAA_D').layout, 'outgrown: chunked').toBe(3)
    const got = await IDB.idbGet('AAA', 'D')
    expect(got.bars.length).toBe(CHUNK_ROWS + 1)
    expect(got.bars[CHUNK_ROWS - 1].c).toBe(7)
    expect(got.bars[CHUNK_ROWS]).toEqual(d)
    expect(got.bars.slice(0, CHUNK_ROWS - 1)).toEqual(s.slice(0, CHUNK_ROWS - 1))
  })

  it('DC8 W and M: no window over CHUNK_ROWS rows, and the rows round-trip', async () => {
    const weeks = Array.from({ length: 1500 }, (_, i) => row(iso(Date.parse('1996-01-01T00:00:00Z') + i * 7 * DAY), 50 + (i % 9)))
    const months = []
    for (let y = 1950; months.length < 900; y++) for (let mo = 1; mo <= 12 && months.length < 900; mo++) months.push(row(`${y}-${String(mo).padStart(2, '0')}-01`, 30 + (mo % 5)))
    for (const [tf, rows] of [['W', weeks], ['M', months]]) {
      expect(dailyChunkable(tf)).toBe(true)
      expect(rowsChunkable(rows, tf)).toBe(true)
      for (const [, g] of groupByChunk(rows, tf)) expect(g.length).toBeLessThanOrEqual(CHUNK_ROWS)
      await IDB.idbPutMonotonic('AAA', tf, rows, { returnRows: false })
      expect(stored(`AAA_${tf}`).layout).toBe(3)
      expect((await IDB.idbGet('AAA', tf)).bars).toEqual(rows)
    }
    // the densest series a window can meet: a row EVERY day of the calendar still fits
    const everyDay = Array.from({ length: 2000 }, (_, i) => row(iso(Date.parse('2019-01-01T00:00:00Z') + i * DAY)))
    for (const [, g] of groupByChunk(everyDay, 'D')) expect(g.length).toBeLessThanOrEqual(CHUNK_ROWS)
    expect(chunkIdOf('2026-12-02', 'D')).toBe(Math.floor(Date.parse('2026-12-02T00:00:00Z') / DAY / CHUNK_ROWS))
  })

  it('DC9 rows a chunk cannot place are stored whole', async () => {
    const s = days('2015-01-02', 900)
    const bad = s.map((b, i) => (i === 450 ? { ...b, t: '2016-02-30' } : b))            // not a real day
    expect(rowsChunkable(bad, 'D')).toBe(false)
    await IDB.idbPutMonotonic('BAD', 'D', bad, { returnRows: false })
    expect(stored('BAD_D').layout).toBeUndefined()
    expect(stored('BAD_D').bars.length).toBe(900)
    const stamped = s.map((b) => ({ ...b, t: `${b.t}T00:00:00` }))                       // not a bare label
    expect(rowsChunkable(stamped, 'D')).toBe(false)
    const unordered = [s[1], s[0], ...s.slice(2)]
    expect(rowsChunkable(unordered, 'D')).toBe(false)
    expect(rowsChunkable(s, 'D')).toBe(true)
    // an intraday series is still judged by its numbers
    expect(rowsChunkable([{ t: 1 }, { t: 2 }])).toBe(true)
    expect(rowsChunkable(s)).toBe(false)
    expect(Number.isNaN(chunkIdOf('nope', 'D'))).toBe(true)
  })
})

describe('the pack delta and a chunked D record', () => {
  const T0 = Date.UTC(2026, 11, 2, 12, 0)
  let nowMs
  beforeEach(() => { nowMs = T0; vi.spyOn(Date, 'now').mockImplementation(() => nowMs) })

  it('DC4 a chunked D record receives the delta, is re-stamped, and never ages out; CONTROL: without it, it does', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    await IDB.idbPutMonotonic('CTL', 'D', s, { returnRows: false })
    expect(stored('AAA_D').layout).toBe(3)
    let last = s[s.length - 1].t
    let want = s
    for (let day = 1; day <= 5; day++) {
      nowMs = T0 + day * 24 * 3600 * 1000                       // one delta a day, for five days
      const d = row(nextDay(last), 300 + day)
      last = d.t
      want = [...want, d]
      const readBefore = fake._rowsRead()
      const res = await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: [d] }])
      expect(res, `day ${day}`).toEqual({ updated: 1, skipped: 0, aborted: false })
      expect(fake._rowsRead() - readBefore, 'only the last chunk was read').toBeLessThanOrEqual(CHUNK_ROWS)
      expect(stored('AAA_D').layout).toBe(3)
      expect(stored('AAA_D').savedAt, 're-stamped').toBe(nowMs)
    }
    // five days on: the record the delta kept is served, whole and current
    const got = await IDB.idbGet('AAA', 'D')
    expect(got, 'a chunked D record aged out although the delta kept arriving').not.toBeNull()
    expect(got.bars).toEqual(want)
    // CONTROL: the same record with no delta is past the 48 h bound
    expect(await IDB.idbGet('CTL', 'D')).toBeNull()
  })

  it('DC5 a delta that revises stored days lands as on a whole record', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const tail = s.slice(-3).map((b) => ({ ...b, c: b.c + 9, h: b.h + 9 }))
    const d = [...tail, row(nextDay(s[s.length - 1].t))]
    // a delta reaching back across a chunk boundary too
    const m = stored('AAA_D')
    const boundary = m.chunks[m.chunks.length - 1].t0
    const bi = s.findIndex((b) => b.t === boundary)
    const deep = [{ ...s[bi - 1], c: 1.5 }, { ...s[bi], c: 2.5 }]
    await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: d }])
    await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: deep }])
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(mergeDelta(mergeDelta(s, d), deep))
    // the delta maintains only what is seeded: an unknown symbol is skipped, and nothing is created
    const res = await IDB.idbApplyDelta([{ sym: 'NEW', tf: 'D', bars: d }])
    expect(res.updated).toBe(0)
    expect(stored('NEW_D')).toBeUndefined()
  })

  // ⛔ (2026-12-10) the whole pack over a chunked copy: kept only if the pack's nightly delta can keep it current, with none
  // of the pack's days missing (barsIDB `_wholeThrough`); the rows that decide it are read from as many chunks as it takes
  it('DC5b a whole copy deeper than the pack is kept wherever its last chunk starts; one with a missing day, or ending too early, is replaced', async () => {
    const PACK = 300
    let shortLast = 0
    let tight = 0
    for (let n = 2400; n <= 2800; n += 5) {
      const s = days('2015-01-02', n)
      const pack = { sym: `K${n}`, tf: 'D', bars: s.slice(-PACK) }
      await IDB.idbPutMonotonic(`K${n}`, 'D', s, { returnRows: false })
      if (stored(`K${n}_D`).chunks.at(-1).n < PACK) shortLast++
      let held = 0
      for (const c of [...stored(`K${n}_D`).chunks].reverse()) { if (held < PACK) held += c.n }
      if (held < PACK + 5) tight++
      expect(await IDB.idbImportPack([pack]), `${n} rows`).toEqual({ written: 0, skipped: 1, aborted: false })
      expect(stored(`K${n}_D`).n).toBe(n)
      // ...and with days newer than the pack's: they are the first rows read back, and stand in for none of the pack's
      const older = { sym: `K${n}`, tf: 'D', bars: s.slice(-PACK - 5, -5) }
      expect(await IDB.idbImportPack([older]), `${n} rows, 5 newer`).toEqual({ written: 0, skipped: 1, aborted: false })
    }
    expect(shortLast, 'NON-VACUITY: a last chunk shorter than the pack').toBeGreaterThan(0)
    expect(tight, 'NON-VACUITY: chunks that hold the pack and not five more').toBeGreaterThan(0)
    const s = days('2015-01-02', 2600)
    const bars = s.slice(-PACK)
    await IDB.idbPutMonotonic('GAP', 'D', s.filter((_, i) => i !== 2600 - 290), { returnRows: false })
    await IDB.idbPutMonotonic('OLD', 'D', s.slice(0, -7), { returnRows: false })
    await IDB.idbPutMonotonic('WEEK', 'D', s.slice(0, -6), { returnRows: false })
    const put = async (sym) => (await IDB.idbImportPack([{ sym, tf: 'D', bars }])).written
    expect([await put('GAP'), await put('OLD'), await put('WEEK')]).toEqual([1, 1, 0])
    expect(stored('GAP_D').bars).toEqual(bars)
    expect(stored('WEEK_D').n).toBe(2594)
  }, 60_000)

  it('DC6 the daily age rule holds for a manifest', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    nowMs = T0 + 47 * 3600 * 1000
    expect((await IDB.idbGet('AAA', 'D')).bars.length, 'inside the bound').toBe(2600)
    nowMs = T0 + 49 * 3600 * 1000
    expect(await IDB.idbGet('AAA', 'D'), 'past the bound: absent').toBeNull()
    // a delta SAVE (a chart's since= answer) is not merged into what the reader refuses
    const d = row(nextDay(s[s.length - 1].t))
    const putsBefore = fake._puts()
    expect(await IDB.idbPutMonotonic('AAA', 'D', [d], { delta: true, returnRows: false })).toBeNull()
    expect(fake._puts() - putsBefore).toBe(0)
    expect(await IDB.idbGet('AAA', 'D')).toBeNull()
    // a full answer replaces it (the old rows are not merged under the new stamp of time)
    const fresh = days('2020-01-02', 700, 500)
    await IDB.idbPutMonotonic('AAA', 'D', fresh, { returnRows: false })
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(fresh)
    expect(chunkKeysOf('AAA_D').length, 'no chunk of the replaced series is left').toBe(stored('AAA_D').chunks.length)
  })

  it('DC7 an older tab writes the whole record over a chunked one', async () => {
    const s = days('2015-01-02', 2600)
    for (const removesChunks of [true, false]) {
      fake._clear()
      await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
      const oldChunks = chunkKeysOf('AAA_D')
      expect(oldChunks.length).toBeGreaterThan(4)
      // the older tab's write: one record holding `bars` (a tab from before 2026-11-30 leaves the chunk records behind)
      const theirs = days('2016-01-04', 2400, 77)
      if (removesChunks) for (const k of oldChunks) fake._rows().delete(k)
      fake._rows().set('AAA_D', { key: 'AAA_D', bars: theirs, lastT: theirs[theirs.length - 1].t, savedAt: nowMs, v: IDB._CACHE_LOGIC_VERSION })
      expect((await IDB.idbGet('AAA', 'D')).bars, 'the reader serves the whole record').toEqual(theirs)
      // this tab's next write merges into it by the one rule and stores it chunked again
      const d = row(nextDay(theirs[theirs.length - 1].t))
      await IDB.idbPutMonotonic('AAA', 'D', [...theirs, d], { returnRows: false })
      const m = stored('AAA_D')
      expect(m.layout).toBe(3)
      expect((await IDB.idbGet('AAA', 'D')).bars).toEqual([...theirs, d])
      const listed = m.chunks.map((c) => `AAA_D#${String(c.id).padStart(9, '0')}.${c.g}`).sort()
      expect(chunkKeysOf('AAA_D'), `no orphan chunk (older tab removed its chunks: ${removesChunks})`).toEqual(listed)
    }
  })

  it('DC10 a missing or altered chunk: nothing is served, the delta skips the record', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const keys = chunkKeysOf('AAA_D')
    const lastKey = keys[keys.length - 1]
    const kept = fake._rows().get(lastKey)
    // altered: one value of one row
    fake._rows().set(lastKey, chunkWithRows(kept, chunkRowsOf(kept).map((b, i) => (i === 0 ? { ...b, c: b.c + 1 } : b))))
    expect(await IDB.idbGet('AAA', 'D'), 'an altered chunk').toBeNull()
    const d = row(nextDay(s[s.length - 1].t))
    const before = JSON.stringify(stored('AAA_D'))
    expect((await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: [d] }])).updated).toBe(0)
    expect(JSON.stringify(stored('AAA_D')), 'the manifest was not touched').toBe(before)
    // missing
    fake._rows().delete(lastKey)
    expect(await IDB.idbGet('AAA', 'D'), 'a missing chunk').toBeNull()
    expect((await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: [d] }])).updated).toBe(0)
    // CONTROL: restored, it is served and updated
    fake._rows().set(lastKey, kept)
    expect((await IDB.idbGet('AAA', 'D')).bars.length).toBe(2600)
    expect((await IDB.idbApplyDelta([{ sym: 'AAA', tf: 'D', bars: [d] }])).updated).toBe(1)
  })

  it('DC11 CONTROL: an intraday manifest is still skipped by the delta', async () => {
    const t0 = 1_780_000_000 - (1_780_000_000 % 300)
    const s = Array.from({ length: 1200 }, (_, i) => ({ t: t0 + i * 300, o: 1, h: 2, l: 0.5, c: 1, v: 1 }))
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    expect(stored('AAA_5').layout).toBe(3)
    const before = JSON.stringify(stored('AAA_5'))
    const res = await IDB.idbApplyDelta([{ sym: 'AAA', tf: '5', bars: [{ t: t0 + 1200 * 300, o: 1, h: 2, l: 0.5, c: 1, v: 1 }] }])
    expect(res).toEqual({ updated: 0, skipped: 1, aborted: false })
    expect(JSON.stringify(stored('AAA_5'))).toBe(before)
  })

  // (review of #3730, note 4) PINNED AS INTENDED: a legacy WHOLE D record of more than CHUNK_ROWS rows whose rows a chunk
  // cannot place (a label that is no real day) cannot be turned into chunks, and a write never merges into rows it
  // cannot place. So a chart's delta for that key writes nothing (the record is served as it was, and the pack's delta,
  // which merges whole records, still keeps it current), and a full answer REPLACES it: the deep history the answer does
  // not carry goes, and is fetched again. A wrong day is never carried into a chunk.
  it('DC12 a long whole D record a chunk cannot place: a chart delta writes nothing, a full answer replaces it', async () => {
    const s = days('2015-01-02', 900)
    const bad = s.map((b, i) => (i === 450 ? { ...b, t: '2016-02-30' } : b))
    await IDB.idbGet('OPEN', 'D')                                   // (the store is open before a record is planted)
    fake._rows().set('BAD_D', { key: 'BAD_D', bars: bad, lastT: bad[bad.length - 1].t, savedAt: nowMs, v: IDB._CACHE_LOGIC_VERSION })
    expect((await IDB.idbGet('BAD', 'D')).bars, 'the reader serves it').toEqual(bad)
    const before = JSON.stringify(stored('BAD_D'))
    const d = row(nextDay(s[s.length - 1].t))
    await IDB.idbPutMonotonic('BAD', 'D', [d], { delta: true, returnRows: false })
    expect(JSON.stringify(stored('BAD_D')), 'a chart delta wrote nothing').toBe(before)
    expect(chunkKeysOf('BAD_D')).toEqual([])
    // the pack's delta merges the whole record, as it always has
    expect((await IDB.idbApplyDelta([{ sym: 'BAD', tf: 'D', bars: [d] }])).updated).toBe(1)
    expect((await IDB.idbGet('BAD', 'D')).bars.length).toBe(901)
    // a full answer (short: the last 300 days, with a day the record has not) replaces the record
    const answer = [...s.slice(-298), d, row(nextDay(d.t))]
    await IDB.idbPutMonotonic('BAD', 'D', answer, { returnRows: false })
    const got = await IDB.idbGet('BAD', 'D')
    expect(got.bars, 'the answer, and only the answer').toEqual(answer)
    expect(got.bars.some((b) => b.t === '2016-02-30'), 'the wrong day is gone').toBe(false)
    // CONTROL: the same writes on a record whose rows are all real days merge (nothing is lost)
    fake._rows().set('GOOD_D', { key: 'GOOD_D', bars: s, lastT: s[s.length - 1].t, savedAt: nowMs, v: IDB._CACHE_LOGIC_VERSION })
    await IDB.idbPutMonotonic('GOOD', 'D', [d], { delta: true, returnRows: false })
    expect((await IDB.idbGet('GOOD', 'D')).bars).toEqual([...s, d])
  })

  // (review of #3730, note 3; review of #3740, F2) `returnRows` defaults to true, and on a chunked record that reads EVERY
  // chunk on a write, on the caller's thread. A caller that does not use the result must say `returnRows: false`; one
  // that uses the rows keeps the default. ⛔ The callers are found through the MODULE'S EXPORTS, not one spelling (the
  // first version of this rail searched for the literal `idbPutMonotonic(` and so missed prefetchBars' `_idbPutMono` and
  // every `idbPutHistory` call): each file's imports of barsIDB (renamed, or destructured from a dynamic import), a writer
  // called as a member (`IO.idbPutMonotonic(`), and a local wrapper that returns a writer's result (then ITS callers
  // decide). A call it cannot classify fails the rail until it is named here.
  it('DC13 every product caller of idbPutMonotonic / idbPutHistory that discards the result says returnRows: false', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const files = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'testing') walk(f) }
        else if (/\.(js|jsx)$/.test(e.name) && !/\.test\.(js|jsx)$/.test(e.name)) files.push(f)
      }
    }
    walk(SRC)
    const sites = []
    const problems = []
    for (const f of files) {
      const rel = path.relative(SRC, f).split(path.sep).join('/')
      const r = auditReturnRows(fs.readFileSync(f, 'utf8'))
      for (const x of r.sites) sites.push(`${rel}: ${x}`)
      for (const x of r.problems) problems.push(`${rel}: ${x}`)
    }
    // the search reaches the callers by every spelling (an alias, a member, a wrapper)
    for (const want of [
      'data/barStore/persist.js: idbPutMonotonic discard',
      'data/barStore/persist.js: idbPutHistory use',
      'components/StockChart.jsx: idbPutHistory discard',
      'utils/prefetchBars.js: _idbPutMono use',
      'utils/prefetchBars.js: _idbPutMono via idbPut discard',
    ]) expect(sites, `found: ${want}`).toContain(want)
    expect(problems, 'a caller that reads every chunk for rows it does not use (or one the rail cannot classify)').toEqual([])
    // CONTROLS: the same audit tells them apart
    const IMP = "import { idbPutHistory, idbPutMonotonic as _m } from '../utils/barsIDB'\n"
    const one = (src) => auditReturnRows(IMP + src)
    // the StockChart shape: a discarded call with the default is caught, with returnRows: false it is not
    expect(one('function f() { try { Promise.resolve(idbPutHistory(a, b, c)).catch(() => {}) } catch { /* x */ } }').problems).toHaveLength(1)
    expect(one('function f() { try { Promise.resolve(idbPutHistory(a, b, c, { returnRows: false })).catch(() => {}) } catch { /* x */ } }').problems).toEqual([])
    // an alias, called through a wrapper whose one caller discards it; the literal-name search had nothing to find
    const wrapped = 'function w(s, rows) { return _m(s, "D", rows) }\nfunction g() {\n  w(1, [])\n}\n'
    expect(one(wrapped).problems).toHaveLength(1)
    expect(/idbPutMonotonic\s*\(/.test(IMP + wrapped), 'the old search had nothing to find').toBe(false)
    expect(one(wrapped.replace('"D", rows)', '"D", rows, { returnRows: false })')).problems).toEqual([])
    // a wrapper whose caller USES the rows must not pass returnRows: false (it would hand back two bounds as the rows)
    const used = 'function w(s, rows) { return _m(s, "D", rows, { returnRows: false }) }\nasync function g() { const got = await w(1, []) }\n'
    expect(one(used).problems).toHaveLength(1)
    expect(one(used.replace(', { returnRows: false }', '')).problems).toEqual([])
    // a member call, awaited as a statement, is a discard; assigned, it is a use
    expect(one('async function f() { await IO.idbPutMonotonic(a, b, c) }').problems).toHaveLength(1)
    expect(one('async function f() { const x = await IO.idbPutMonotonic(a, b, c); return x }').problems).toEqual([])
    // a dynamic import, destructured and renamed
    expect(auditReturnRows("async function f() { const { idbPutHistory: put } = await import('./barsIDB')\n  put(a, b, c)\n}").problems).toHaveLength(1)
    // what it cannot classify fails; a comment is not code; an exported wrapper must be followed by hand
    expect(one('const f = () => idbPutHistory(a, b, c)').problems).toHaveLength(1)
    expect(one('// idbPutHistory(a, b, c)\n/* _m(a) */').sites).toEqual([])
    expect(one('export function w(s, rows) { return _m(s, "D", rows) }').problems).toHaveLength(1)
  })
})

// ── DC13's audit (no IndexedDB): which calls of the two writers in one source file discard their result, and whether
// they say `returnRows: false`. Returns { sites: ['<callee>[ via <wrapper>] <use|discard|unknown>'], problems: [...] }. ──
const WRITERS = ['idbPutMonotonic', 'idbPutHistory']
const BARS_IDB = /(^|\/)barsIDB(\.js)?$/
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}
/** the index just past the bracket that closes the one at `open` */
function closeOf(src, open) {
  const o = src[open]
  const c = o === '(' ? ')' : '}'
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === o) depth++
    else if (src[i] === c && --depth === 0) return i + 1
  }
  return src.length
}
function auditReturnRows(raw) {
  const src = stripComments(raw)
  const esc = (n) => n.replace(/\$/g, '\\$')
  // the local names this file's code calls a writer by
  const names = new Set()
  const take = (list, sep) => {
    for (const spec of list.split(',')) {
      const m = spec.trim().match(new RegExp(`^([\\w$]+)(?:\\s*${sep}\\s*([\\w$]+))?$`))
      if (m && WRITERS.includes(m[1])) names.add(m[2] || m[1])
    }
  }
  for (const m of src.matchAll(/import\s*\{([^{}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) if (BARS_IDB.test(m[2])) take(m[1], 'as')
  for (const m of src.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+)?import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) if (BARS_IDB.test(m[2])) take(m[1], ':')
  /** every call matched by `re` (its last character is the call's open paren), declarations left out */
  const callsOf = (re) => [...src.matchAll(re)]
    .filter((m) => !/function\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index)))
    .map((m) => {
      let start = m.index
      while (start > 0 && /[\w$.]/.test(src[start - 1])) start--
      const open = m.index + m[0].length - 1
      return { start, end: closeOf(src, open) }
    })
  /** how the value of the expression starting at `start` is used: 'discard' | 'use' | 'return' | 'unknown' */
  const contextOf = (start) => {
    let j = start - 1
    const skipWs = () => { while (j >= 0 && /\s/.test(src[j])) j-- }
    skipWs()
    if (/(^|[^\w$])await$/.test(src.slice(Math.max(0, j - 6), j + 1))) { j -= 5; skipWs() }
    const before = src.slice(Math.max(0, j - 16), j + 1)
    if (/Promise\.resolve\($/.test(before)) return contextOf(j - 'Promise.resolve('.length + 1)
    if (/(^|[^\w$])void$/.test(before)) return 'discard'
    if (/(^|[^\w$])return$/.test(before)) return 'return'
    if (j < 0 || /[;{})]/.test(src[j])) return 'discard'
    if (src[j] === '=') return 'use'
    return 'unknown'
  }
  /** the named function declaration whose body holds `at` (the innermost), or null */
  const enclosing = (at) => {
    let best = null
    for (const m of src.matchAll(/function\s+([\w$]+)\s*\(/g)) {
      if (m.index > at) break
      const bodyOpen = src.indexOf('{', closeOf(src, m.index + m[0].length - 1))
      if (bodyOpen < 0 || bodyOpen > at) continue
      if (closeOf(src, bodyOpen) > at) best = m[1]
    }
    return best
  }
  const problems = []
  /** 'use' when the value reaches a reader on any path, else 'discard' ('unknown': noted as a problem) */
  const usage = (start, label, seen) => {
    const ctx = contextOf(start)
    if (ctx !== 'return') {
      if (ctx === 'unknown') problems.push(`${label}: a call the rail cannot classify`)
      return ctx
    }
    const w = enclosing(start)
    if (!w) { problems.push(`${label}: returned from no named function`); return 'unknown' }
    if (new RegExp(`export\\s+(async\\s+)?function\\s+${esc(w)}\\b|export\\s*\\{[^}]*\\b${esc(w)}\\b`).test(src)) {
      problems.push(`${label}: the wrapper ${w} is exported (follow its importers in this rail)`)
      return 'unknown'
    }
    if (seen.has(w)) return 'discard'
    const outer = callsOf(new RegExp(`(?<![\\w$.])${esc(w)}\\s*\\(`, 'g')).map((c) => usage(c.start, `${label} via ${w}`, new Set([...seen, w])))
    return outer.includes('use') ? 'use' : outer.includes('unknown') ? 'unknown' : 'discard'
  }
  const sites = []
  const all = [
    ...[...names].map((n) => [n, new RegExp(`(?<![\\w$.])${esc(n)}\\s*\\(`, 'g')]),
    ...WRITERS.map((n) => [n, new RegExp(`\\.${n}\\s*\\(`, 'g')]),
  ]
  for (const [name, re] of all) {
    for (const c of callsOf(re)) {
      const off = /returnRows\s*:\s*false/.test(src.slice(c.start, c.end))
      const w = contextOf(c.start) === 'return' ? enclosing(c.start) : null
      const label = `${name}${w ? ` via ${w}` : ''}`
      const u = usage(c.start, name, new Set())
      sites.push(`${label} ${u}`)
      if (u === 'discard' && !off) problems.push(`${label}: the result is discarded, and the call reads every chunk back (say returnRows: false)`)
      if (u === 'use' && off && w) problems.push(`${label}: a caller uses the rows, and the call asks for none (returnRows: false)`)
    }
  }
  return { sites, problems }
}
