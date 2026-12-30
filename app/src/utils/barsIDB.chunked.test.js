// ⚡ (2026-11-30, the 40 ms scoreboard: barsIDB.js:481 onsuccess, 46 ms in a keystroke, 103 ms in a hover gap; 1,784 ms
// in one score sweep, 1,550 of it deserialising the whole stored series to merge into it) THE CHUNKED INTRADAY TAIL
// (record layout 2, barsIDBChunks.js).
//   CH1 (red first) a write that adds a bar to a stored series deserialises no stored row and puts one chunk + the manifest
//   CH2 differential: every sequence of writes (full answers, deltas, newer-stored, bad seams, stamps, deep series)
//       reads back through idbGet exactly what the whole-record writer gives
//   CH3 a layout 1 record is migrated by the first write (its rows kept by the rule) and orphan chunks are removed
//   CH4 a reader never assembles half a series: a listed chunk missing reads as absent
//   CH5 rollback safety: an OLD reader reads a manifest as absent; a whole-record writer over a manifest removes its chunks
//   CH6 two writers at once: the commit's check makes the later one read again (nothing lost, nothing torn)
//   CH7 the delete paths (idbDelete, idbDeleteIntraday) remove the chunks
//   CH8 the write side is never looser than the reader (an off-grid 60m row anywhere, a splice between chunks)
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { installFakeIndexedDB, chunkRowsOf, chunkWithRows } from '../data/barStore/testing/fakeIndexedDB'
import { mergeMonotonic } from './barsMerge'

vi.mock('./marketSession', async (importOriginal) => ({ ...(await importOriginal()), classifyIntradayTail: () => 'current' }))

let fake
let IDB
beforeEach(async () => {
  vi.resetModules()
  fake = installFakeIndexedDB()
  IDB = await import('./barsIDB')
})

const T0 = 1_780_000_000 - (1_780_000_000 % 300)
const bar = (t, c = 100) => ({ t, o: c, h: c + 1, l: c - 1, c, v: 1000 })
const series = (from, n, step = 300, c = 100) => Array.from({ length: n }, (_, i) => bar(from + i * step, c + (i % 7) * 0.01))
const recKeys = () => [...fake._rows().keys()].sort()

describe('the chunked intraday tail', () => {
  it('CH1 adding one bar reads no stored row and writes one chunk plus the manifest', async () => {
    const s = series(T0, 2000)
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    expect(fake._rows().get('AAA_5').layout, 'the tail is stored chunked').toBe(3)
    const readBefore = fake._rowsRead()
    const putsBefore = fake._puts()
    await IDB.idbPutMonotonic('AAA', '5', [...s, bar(T0 + 2000 * 300)], { returnRows: false })
    expect(fake._rowsRead() - readBefore, 'the write deserialised stored rows').toBe(0)
    expect(fake._puts() - putsBefore, 'chunks written: only the one that changed, plus the manifest').toBe(2)
    const got = await IDB.idbGet('AAA', '5')
    expect(got.bars.length).toBe(2001)
    expect(got.bars[2000].t).toBe(T0 + 2000 * 300)
  })

  it('CH2 every write sequence reads back what the whole-record writer gives', async () => {
    // the reference: the same rule on one whole record (`_putWhole`), the D/W/M and @hist path (a series whose rows are
    // not ascending numbers cannot be chunked: a reference row list that is plain is stored whole under another key
    // through mergeMonotonic + the cap directly)
    let seed = 7
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    let checked = 0
    for (let run = 0; run < 40; run++) {
      fake._clear()
      let ref = null
      let refSaved = 0
      const sym = `R${run}`
      let tail = T0 + Math.floor(rnd() * 50) * 300
      for (let op = 0; op < 8; op++) {
        const kind = rnd()
        let incoming, opts = {}
        if (kind < 0.35) {          // a full answer over a window ending at or after the tail
          const n = 50 + Math.floor(rnd() * 3600)
          tail += Math.floor(rnd() * 4) * 300
          incoming = series(tail - (n - 1) * 300, n, 300, 100 + Math.floor(rnd() * 3))
        } else if (kind < 0.55) {   // a delta of new bars
          const n = 1 + Math.floor(rnd() * 20)
          incoming = series(tail + 300, n)
          tail += n * 300
          opts = { delta: true }
        } else if (kind < 0.7) {    // an older full answer (a warmer behind the chart), stored newer than it
          const n = 100 + Math.floor(rnd() * 500)
          incoming = series(tail - (n + 40) * 300, n, 300, 100.001)
          opts = { startedAt: 1 }
        } else if (kind < 0.75) {   // an older full answer, nothing stored newer than the request: the stored rows after
          const n = 100 + Math.floor(rnd() * 500)                 // its window are kept
          incoming = series(tail - (n + 40) * 300, n, 300, 100.002)
        } else if (kind < 0.8) {    // a bad seam: the same window at another price basis
          const n = 200 + Math.floor(rnd() * 400)
          incoming = series(tail - (n - 1) * 300, n, 300, 300)
        } else {                    // a re-write of the same rows (the persist layer's flush)
          if (!ref) continue
          incoming = ref.slice()
        }
        const curIsNewer = !!ref && Number.isFinite(opts.startedAt) && refSaved > opts.startedAt
        const next = mergeMonotonic(ref, incoming, { delta: !!opts.delta, curIsNewer })
        if (next?.length && next !== ref) { ref = IDB._capForWrite('5', next); refSaved = Date.now() }
        await IDB.idbPutMonotonic(sym, '5', incoming, { ...opts, returnRows: false })
        const got = await IDB.idbGet(sym, '5')
        const want = ref ? ref.slice(-IDB.INTRADAY_MAX_BARS) : null
        expect(got ? got.bars : null, `run ${run} op ${op}`).toEqual(want)
        if (got) expect(got.lastT).toBe(want[want.length - 1].t)
        checked++
      }
    }
    expect(checked, 'NON-VACUITY').toBeGreaterThan(200)
  })

  it('CH2b with returnRows (the warmers) the write returns the stored series, capped', async () => {
    const s = series(T0, 3300)
    const out1 = await IDB.idbPutMonotonic('RET', '5', s)
    expect(out1).toEqual(s.slice(-3000))
    const out2 = await IDB.idbPutMonotonic('RET', '5', [bar(T0 + 3300 * 300)], { delta: true })
    expect(out2).toEqual([...s, bar(T0 + 3300 * 300)].slice(-3000))
  })

  it('CH3 a layout 1 record is migrated by the first write; orphan chunks of the key go', async () => {
    const s = series(T0, 1200)
    await IDB.idbPut('MIG', '5', s)                                   // a whole record (the legacy writer)
    fake._rows().set('MIG_5#000000001', { key: 'MIG_5#000000001', bars: [bar(1)] })   // an orphan from an old manifest
    expect(fake._rows().get('MIG_5').layout).toBeUndefined()
    await IDB.idbPutMonotonic('MIG', '5', series(T0 + 600 * 300, 700), { returnRows: false })
    expect(fake._rows().get('MIG_5').layout).toBe(3)
    expect(fake._rows().has('MIG_5#000000001'), 'the orphan chunk').toBe(false)
    const got = await IDB.idbGet('MIG', '5')
    expect(got.bars).toEqual(mergeMonotonic(s, series(T0 + 600 * 300, 700)))
  })

  it('CH4 a missing listed chunk reads as absent, never as half a series', async () => {
    await IDB.idbPutMonotonic('HALF', '5', series(T0, 2000), { returnRows: false })
    const chunkKeys = recKeys().filter((k) => k.startsWith('HALF_5#'))
    expect(chunkKeys.length).toBeGreaterThan(2)
    fake._rows().delete(chunkKeys[1])
    expect(await IDB.idbGet('HALF', '5')).toBeNull()
  })

  it('CH5 an old reader reads a manifest as absent; a whole-record write over it removes its chunks', async () => {
    await IDB.idbPutMonotonic('OLD', '5', series(T0, 900), { returnRows: false })
    const m = fake._rows().get('OLD_5')
    expect(IDB._entryReadable(m, '5'), 'the pre-layout-2 reader rule on a manifest').toBe(false)
    await IDB.idbPut('OLD', '5', series(T0, 10))
    expect(recKeys().filter((k) => k.startsWith('OLD_5#'))).toEqual([])
    expect((await IDB.idbGet('OLD', '5')).bars.length).toBe(10)
  })

  it('CH6 two writers at once: neither is lost and the series is never torn', async () => {
    const s = series(T0, 1500)
    await IDB.idbPutMonotonic('RACE', '5', s, { returnRows: false })
    const a = [bar(T0 + 1500 * 300, 101)]
    const b = [bar(T0 + 1501 * 300, 102)]
    await Promise.all([
      IDB.idbPutMonotonic('RACE', '5', a, { delta: true, returnRows: false }),
      IDB.idbPutMonotonic('RACE', '5', b, { delta: true, returnRows: false }),
    ])
    const got = await IDB.idbGet('RACE', '5')
    expect(got.bars.slice(-2)).toEqual([...a, ...b])
    expect(got.bars.length).toBe(1502)
  })

  it('CH7 idbDelete and idbDeleteIntraday remove the chunks', async () => {
    await IDB.idbPutMonotonic('DEL', '5', series(T0, 900), { returnRows: false })
    await IDB.idbPutMonotonic('DEL2', '15', series(T0, 900, 900), { returnRows: false })
    await IDB.idbDelete('DEL', '5')
    expect(recKeys().filter((k) => k.startsWith('DEL_5'))).toEqual([])
    await IDB.idbDeleteIntraday()
    expect(recKeys().filter((k) => k.startsWith('DEL2_15'))).toEqual([])
  })

  it('CH8 the write side never merges into what the reader refuses', async () => {
    // a 60m series with an off-grid row in its MIDDLE (the reader probes the ends; the chunk flag checks every row: a
    // stricter refusal, so the write replaces instead of merging)
    const { isOnSixtyMinGrid } = await import('../components/chart/barTime')
    const grid = []
    for (let t = T0 - (T0 % 3600); grid.length < 1200; t += 1800) if (isOnSixtyMinGrid(t, false)) grid.push(bar(t))
    const bad = grid.slice()
    let off = bad[600].t + 60
    while (isOnSixtyMinGrid(off, false)) off += 60
    bad.splice(601, 0, bar(off, 55))
    await IDB.idbPutMonotonic('GRID', '60', bad, { returnRows: false })
    expect(fake._rows().get('GRID_60').layout, 'stored chunked').toBe(3)
    expect(fake._rows().get('GRID_60').chunks.some((c) => c.og), 'the off-grid row is flagged').toBe(true)
    expect(IDB._entryReadable(fake._records().get('GRID_60'), '60'), 'the READER would accept it (it probes the ends)').toBe(true)
    const tail = grid.slice(-10)
    await IDB.idbPutMonotonic('GRID', '60', tail, { returnRows: false })
    const got = await IDB.idbGet('GRID', '60')
    expect(got.bars, 'merged into an off-grid base').toEqual(tail)
    // a splice between chunks (a hole over 7 days): the base is refused the same way
    fake._clear()
    const island = series(T0, 600)
    const later = series(T0 + 600 * 300 + 8 * 86400, 600)
    await IDB.idbPut('SPL', '5', [...island, ...later])
    expect(await IDB.idbGet('SPL', '5'), 'the reader refuses a splice').toBeNull()
    await IDB.idbPutMonotonic('SPL', '5', later.slice(-5), { returnRows: false })
    expect((await IDB.idbGet('SPL', '5')).bars).toEqual(later.slice(-5))
    // a splice made BY the rule, between two chunks (an answer 8 days past the stored tail keeps the stored rows: no seam
    // row to disagree with), is refused by the next write as the reader refuses it
    fake._clear()
    await IDB.idbPutMonotonic('SP2', '5', island, { returnRows: false })
    await IDB.idbPutMonotonic('SP2', '5', later, { returnRows: false })
    expect(await IDB.idbGet('SP2', '5'), 'the reader refuses the spliced series').toBeNull()
    await IDB.idbPutMonotonic('SP2', '5', later.slice(-5), { returnRows: false })
    expect((await IDB.idbGet('SP2', '5')).bars).toEqual(later.slice(-5))
  })
})

describe('the chunked @hist segment', () => {
  // (2026-12-30, lib/leftWork.js: 55 such reads stood still at once on a slow PC, for tickers long left)
  it('CH9b (red first) a reader that has left gets nothing and does not wait for the pause; one that stays reads the whole segment', async () => {
    const deep = series(T0, 12000)
    await IDB.idbPutHistory('HL', '5', deep, { returnRows: false })
    const had = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
    const turns = []
    try {
      Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: () => new Promise((r) => { turns.push(r) }) } })
      const read = (signal) => { const r = { over: false, got: undefined }; IDB.idbGetHistoryEntry('HL', '5', signal ? { signal } : undefined).then((v) => { r.over = true; r.got = v }); return r }
      const settle = async () => { for (let i = 0; i < 400; i++) await Promise.resolve() }
      const ctl = new AbortController()
      const left = read(ctl.signal)
      await settle()
      expect(turns.length, 'NON-VACUITY: it stands at its first pause').toBe(1)
      expect(left.over).toBe(false)
      const readBefore = fake._rowsRead()
      ctl.abort()
      await settle()
      expect(left, 'a read nobody wants still waits for its turn').toEqual({ over: true, got: null })
      turns.splice(0).forEach((r) => r())
      await settle()
      expect(fake._rowsRead(), 'it read on after it was left').toBe(readBefore)
      for (const signal of [new AbortController().signal, null]) {
        const stays = read(signal)
        for (let i = 0; i < 60 && !stays.over; i++) { await settle(); turns.splice(0).forEach((r) => r()) }
        expect(stays.got?.bars.length, 'a reader that stays lost rows').toBe(12000)
      }
    } finally { if (had) Object.defineProperty(globalThis, 'scheduler', had); else delete globalThis.scheduler }
  })

  it('CH9 a deep segment is chunked: a write that grows it reads no stored row; the reader gets it whole; its birth carries', async () => {
    const deep = series(T0, 12000)
    await IDB.idbPutHistory('HS', '5', deep, { returnRows: false })
    const m = fake._rows().get('HS_5@hist')
    expect(m.layout, 'the segment is stored chunked').toBe(3)
    const born = m.createdAt
    expect(Number.isFinite(born)).toBe(true)
    const readBefore = fake._rowsRead()
    const grown = [...deep, ...series(T0 + 12000 * 300, 50)]
    const out = await IDB.idbPutHistory('HS', '5', grown, { returnRows: false })
    expect(fake._rowsRead() - readBefore, 'the write deserialised stored rows').toBe(0)
    expect(out, 'the stored bounds come back').toEqual([{ t: grown[0].t }, { t: grown[grown.length - 1].t }])
    expect(fake._rows().get('HS_5@hist').createdAt, 'a merge renewed the segment\'s birth').toBe(born)
    const got = await IDB.idbGetHistoryEntry('HS', '5')
    expect(got.bars).toEqual(grown)
  })

  it('CH9b an expired segment is replaced, never merged into (its birth past the age bound)', async () => {
    await IDB.idbPutHistory('HX', '5', series(T0, 5000), { returnRows: false })
    const rec = fake._rows().get('HX_5@hist')
    fake._rows().set('HX_5@hist', { ...rec, createdAt: Date.now() - IDB.HISTORY_SEGMENT_MAX_AGE_MS - 1 })
    expect(await IDB.idbGetHistoryEntry('HX', '5'), 'the reader refuses the expired segment').toBeNull()
    const fresh = series(T0 + 1000 * 300, 4000)
    await IDB.idbPutHistory('HX', '5', fresh, { returnRows: false })
    expect((await IDB.idbGetHistoryEntry('HX', '5')).bars).toEqual(fresh)
  })

  it('CH9c a layout 1 segment is migrated; idbDelete and idbDeleteIntraday remove the segment\'s chunks', async () => {
    await IDB.idbGet('OPEN', '5')                                     // the database exists before a record is planted
    fake._rows().set('HM_5@hist', { key: 'HM_5@hist', bars: series(T0, 4000), lastT: T0 + 3999 * 300, savedAt: Date.now(), createdAt: Date.now(), v: IDB._CACHE_LOGIC_VERSION })
    await IDB.idbPutHistory('HM', '5', series(T0 + 2000 * 300, 4000), { returnRows: false })
    expect(fake._rows().get('HM_5@hist').layout).toBe(3)
    expect((await IDB.idbGetHistoryEntry('HM', '5')).bars).toEqual([...series(T0, 2000), ...series(T0 + 2000 * 300, 4000)])
    await IDB.idbDelete('HM', '5')
    expect(recKeys().filter((k) => k.startsWith('HM_5'))).toEqual([])
    await IDB.idbPutHistory('HN', '15', series(T0, 4000, 900), { returnRows: false })
    await IDB.idbDeleteIntraday()
    expect(recKeys().filter((k) => k.startsWith('HN_15'))).toEqual([])
  })
})

describe('the chunk meta memo', () => {
  it('CH10 a row object changed in place is written again (only FROZEN rows are known by their identity)', async () => {
    const rows = series(T0, 1200)                   // plain objects, as a warmer's server rows are
    await IDB.idbPutMonotonic('MEMO', '5', rows, { returnRows: false })
    rows[1100].c = 123.45                           // the same object, another close
    await IDB.idbPutMonotonic('MEMO', '5', rows, { returnRows: false })
    expect((await IDB.idbGet('MEMO', '5')).bars[1100].c, 'a changed row was skipped as unchanged').toBe(123.45)
    // the control: frozen rows written twice put no chunk the second time
    const frozen = series(T0, 1200).map((b) => Object.freeze(b))
    await IDB.idbPutMonotonic('MEMF', '5', frozen, { returnRows: false })
    const puts = fake._puts()
    await IDB.idbPutMonotonic('MEMF', '5', frozen, { returnRows: false })
    expect(fake._puts() - puts, 'only the manifest').toBe(1)
  })
})

describe('a staged write', () => {
  it('CH11 a multi-chunk write stages each chunk in a transaction of its own, under its own key, before the manifest', async () => {
    const isChunk = (k) => /#\d+(\.[0-9a-z]+)?$/.test(String(k))
    const check = async (rows) => {
      const from = fake._txLog().length
      await IDB.idbPutMonotonic('STG', '5', rows, { returnRows: false })
      const txs = fake._txLog().slice(from).filter((t) => t.puts.length)
      const chunkTxs = txs.filter((t) => t.puts.some(isChunk))
      const last = txs[txs.length - 1]
      const m = fake._rows().get('STG_5')
      expect(m.chunks.length, 'NON-VACUITY: several chunks').toBeGreaterThan(2)
      expect(chunkTxs.length, 'the chunks were put in one transaction').toBe(m.chunks.length)
      expect(chunkTxs.every((t) => t.puts.length === 1), 'a transaction put more than one chunk').toBe(true)
      expect(last.puts, 'the manifest is put last, alone').toEqual(['STG_5'])
      // every chunk record of the key is listed by the manifest: nothing staged or superseded is left over
      expect(recKeys().filter((k) => k.startsWith('STG_5#')).sort()).toEqual(m.chunks.map((c) => `STG_5#${String(c.id).padStart(9, '0')}${c.g ? `.${c.g}` : ''}`).sort())
      return m
    }
    const first = await check(series(T0, 3000))
    // a rewrite of every chunk: staged under NEW keys (the reader keeps reading the listed ones until the commit)
    const second = await check(series(T0, 3000, 300, 101))
    const keysOf = (m) => new Set(m.chunks.map((c) => `${c.id}.${c.g}`))
    const k1 = keysOf(first)
    expect([...keysOf(second)].filter((k) => k1.has(k)), 'a staged chunk overwrote a listed one').toEqual([])
    expect(Math.floor((await IDB.idbGet('STG', '5')).bars[0].c)).toBe(101)
  })
})

describe('a deep segment read', () => {
  it('CH12 a chunked @hist segment is read one chunk per task (the page gets turns between), and whole', async () => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
    // the platform's yield, as a timer here (a task the timer below can interleave with)
    const had = globalThis.scheduler
    globalThis.scheduler = { yield: () => new Promise((r) => setTimeout(r, 0)) }
    try {
      const deep = series(T0, 12000)
      await IDB.idbPutHistory('HR', '5', deep, { returnRows: false })
      const chunks = fake._rows().get('HR_5@hist').chunks.length
      expect(chunks, 'NON-VACUITY: a deep segment').toBeGreaterThan(10)
      let turns = 0
      let reading = true
      const ping = () => setTimeout(() => { if (reading) { turns++; ping() } }, 0)
      ping()
      const got = await IDB.idbGetHistoryEntry('HR', '5')
      reading = false
      expect(got.bars).toEqual(deep)
      expect(turns, 'the whole segment was read inside one task').toBeGreaterThan(chunks / 2)
    } finally { delete document.hidden; globalThis.scheduler = had }
  })
})

describe('review of #3512 (C1, C2)', () => {
  it('CH13 (C1) generations are unique in one millisecond and across tabs (a random tab id and part, not time and a counter)', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
      const a = new Set(Array.from({ length: 2000 }, () => IDB.__nextGenForTests()))
      expect(a.size).toBe(2000)
      vi.resetModules()
      const other = await import('./barsIDB')         // another tab: its own module instance, the same clock and counter
      const b = new Set(Array.from({ length: 2000 }, () => other.__nextGenForTests()))
      expect([...b].filter((g) => a.has(g)), 'two tabs staged under the same generation').toEqual([])
      for (const g of a) expect(g).toMatch(/^[0-9a-z]+$/)
    } finally { spy.mockRestore() }
  })

  it('CH14 (C1) a listed chunk holding OTHER rows (a colliding stage: same count and times, other values) reads as absent', async () => {
    const s = series(T0, 2000)
    await IDB.idbPutMonotonic('COL', '5', s, { returnRows: false })
    const m = fake._rows().get('COL_5')
    const c = m.chunks[1]
    const k = `COL_5#${String(c.id).padStart(9, '0')}.${c.g}`
    const rec = fake._rows().get(k)
    // another writer's rows under the same key: same count, same first and last time, other closes
    fake._rows().set(k, chunkWithRows(rec, chunkRowsOf(rec).map((b) => ({ ...b, c: b.c + 50 }))))
    expect(await IDB.idbGet('COL', '5'), 'a foreign chunk was served as this series').toBeNull()
    // and one whose times differ
    fake._rows().set(k, chunkWithRows(rec, chunkRowsOf(rec).map((b) => ({ ...b, t: b.t + 60 }))))
    expect(await IDB.idbGet('COL', '5')).toBeNull()
    // the control: the listed rows read back whole
    fake._rows().set(k, rec)
    expect((await IDB.idbGet('COL', '5')).bars).toEqual(s)
  })

  it('CH14b (C1) two writers staging under ONE generation: the read is the committed series or nothing, never mixed', async () => {
    IDB.__setGenForTests(() => 'same')
    try {
      const a = series(T0, 2000, 300, 100)
      const b = series(T0, 2000, 300, 101)
      await Promise.all([
        IDB.idbPutMonotonic('TWO', '5', a, { returnRows: false }),
        IDB.idbPutMonotonic('TWO', '5', b, { returnRows: false }),
      ])
      const got = await IDB.idbGet('TWO', '5')
      if (got) {
        const closes = new Set(got.bars.map((x) => Math.floor(x.c)))
        expect(closes.size, 'a mixed series was served').toBe(1)
      }
    } finally { IDB.__setGenForTests(null) }
  })

  it('CH15 (C2) every commit sweeps the key\'s unlisted chunk records (an orphaned stage does not outlive the next commit)', async () => {
    const s = series(T0, 2000)
    await IDB.idbPutMonotonic('ORP', '5', s, { returnRows: false })
    fake._rows().set('ORP_5#000000001.deadbeef', { key: 'ORP_5#000000001.deadbeef', bars: [bar(1)] })   // a crashed write's stage
    await IDB.idbPutMonotonic('ORP', '5', [bar(T0 + 2000 * 300)], { delta: true, returnRows: false })   // not a replace-all
    expect(fake._rows().has('ORP_5#000000001.deadbeef'), 'the orphan outlived a commit').toBe(false)
    expect((await IDB.idbGet('ORP', '5')).bars.length).toBe(2001)
  })
})
