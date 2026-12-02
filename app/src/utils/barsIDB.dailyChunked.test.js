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

  // (review of #3730, note 3) `returnRows` defaults to true, and on a chunked record that reads EVERY chunk on a write.
  // No product caller uses the returned rows: each must say `returnRows: false`.
  it('DC13 every product call of idbPutMonotonic says returnRows: false', () => {
    const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
    const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    const files = []
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const f = path.join(dir, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'testing') walk(f) }
        else if (/\.(js|jsx)$/.test(e.name) && !/\.test\.(js|jsx)$/.test(e.name)) files.push(f)
      }
    }
    walk(SRC)
    const callsIn = (src) => {
      const out = []
      const re = /idbPutMonotonic\s*\(/g
      let m
      while ((m = re.exec(src))) {
        let depth = 1, i = re.lastIndex
        for (; i < src.length && depth > 0; i++) { if (src[i] === '(') depth++; else if (src[i] === ')') depth-- }
        out.push(src.slice(m.index, i))
      }
      return out
    }
    const sites = []
    for (const f of files) {
      const rel = path.relative(SRC, f).split(path.sep).join('/')
      const src = strip(fs.readFileSync(f, 'utf8'))
      for (const call of callsIn(src)) {
        if (rel === 'utils/barsIDB.js' && /^idbPutMonotonic\s*\(\s*sym\s*,\s*tf\s*,\s*bars\s*,\s*\{/.test(call)) continue   // its own declaration
        sites.push({ rel, ok: /returnRows\s*:\s*false/.test(call) })
      }
    }
    expect(sites.length, 'the search finds the product callers').toBeGreaterThanOrEqual(1)
    expect(sites.some((x) => x.rel === 'data/barStore/persist.js')).toBe(true)
    expect(sites.filter((x) => !x.ok).map((x) => x.rel), 'a caller that reads every chunk for rows it does not use').toEqual([])
    // CONTROL: the same search does tell the two apart
    expect(callsIn("a.idbPutMonotonic(s, tf, rows, { ...o })").map((c) => /returnRows\s*:\s*false/.test(c))).toEqual([false])
    expect(callsIn("a.idbPutMonotonic(s, tf, f(rows), { ...o, returnRows: false })").map((c) => /returnRows\s*:\s*false/.test(c))).toEqual([true])
  })
})
