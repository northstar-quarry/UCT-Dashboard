// ⚡ (2026-12-02, the /charts profile at 4x CPU: the time is the structured clone of row objects in IndexedDB onsuccess)
// RECORD LAYOUT 3: THE SAME MANIFEST AND CHUNK KEYS, A CHUNK HOLDING COLUMNS (barsColumns.js). The reader reads layouts
// 1, 2 and 3 (and a manifest listing both kinds of chunk), the writer writes 3, and a layout 2 manifest's row chunks are
// rewritten lazily, a few per call (barsIDB idbMigrateKey). ⛔ Never a wrong row: a columnar chunk is held to the same
// listed count, ends and content hash as a row chunk; rows that cannot be rebuilt exactly are stored as rows.
//   CL1 (red first) an intraday write stores columns: the manifest says 3, every chunk record holds typed columns and no
//       `bars`, and the rows read back are exactly the rows written
//   CL2 the same for a D series (its 'YYYY-MM-DD' labels come back as they went in)
//   CL3 a layout 2 record (what the code before this wrote) is read as it is; a write into it leaves the chunks it does
//       not touch as rows, writes the one it touches as columns, and the series reads back as the write rule gives
//   CL4 rows that cannot be rebuilt exactly (a row carrying another field) are stored as rows, and come back exactly
//   CL5 a columnar chunk that is not the listed one (a value changed, a row short, another chunk's record, a time out of
//       order) reads as ABSENT; CONTROL: restored, the series is served
//   CL6 the migration rewrites a layout 2 manifest's row chunks as columns, at most MIGRATE_CHUNKS_PER_CALL a call:
//       no row changes, nothing is renewed (savedAt, sha, meta), no chunk key is left that the manifest does not list
//   CL7 the walk stays on a key whose migration is partial, and goes on past it when it is done
//   CL8 interrupted or refused (the manifest's put refused; a staged chunk refused): the layout 2 record is untouched,
//       still served, nothing staged is left
//   CL9 another tab commits between the read and the commit: 'conflict', their manifest stands
//   CL10 a reader never sees a half-migrated key: until the manifest lands the key holds the old manifest AND every chunk
//        it lists; the manifest's transaction puts the manifest alone
//   CL11 an older tab still open: it reads a layout 3 manifest as absent (its own rule), and what it writes over it (a
//        layout 2 record, or a whole one that leaves columnar chunks behind) is served; the next migration leaves no orphan
//   CL12 the pack's daily delta lands in a layout 2 D record and in a layout 3 one
//   CL13 a manifest the reader refuses is not migrated
//   CL14 `shouldStop` (the page was pressed) at any point of a row-chunk migration: 'yield', the layout 2 record
//        untouched, nothing staged left; the manifest committed carries a stamp written in between
//   CL15 (review of #3740, F3; red first) an ABA under the migration: the manifest it read is deleted and a NEW one is
//        written with the same write count (an older tab's fresh write counts from 1) and the same chunk ids: 'conflict',
//        the new manifest stands, is served, and its key stays writable; CONTROL: a stamp-only change still migrates
//   CL16 (F3) a manifest written over no manifest never takes a write count an earlier one of the key had (a fresh write
//        after `idbDelete`); one written over a manifest counts on from it
// All prices are synthetic.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB, chunkRowsOf } from '../data/barStore/testing/fakeIndexedDB'
import { mergeDelta } from './barsMerge'
import { chunkKey, chunkMeta, groupByChunk } from './barsIDBChunks'

vi.mock('./marketSession', async (importOriginal) => ({ ...(await importOriginal()), classifyIntradayTail: () => 'current' }))

let fake
let IDB
let MIG
let V
const T0 = Date.UTC(2026, 11, 2, 12, 0)
let nowMs
beforeEach(async () => {
  vi.resetModules()
  fake = installFakeIndexedDB()
  IDB = await import('./barsIDB')
  MIG = await import('./barsIDBMigrate')
  V = IDB._CACHE_LOGIC_VERSION
  await IDB.idbGet('OPEN', 'D')          // the store exists before a test seeds a record straight into it
  nowMs = T0
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
})
afterEach(() => { vi.restoreAllMocks() })

const DAY = 86400000
const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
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
const nextDay = (label) => {
  let ms = Date.parse(`${label}T00:00:00Z`) + DAY
  while ([0, 6].includes(new Date(ms).getUTCDay())) ms += DAY
  return iso(ms)
}
const S5 = 1_780_000_000 - (1_780_000_000 % 300)
const fives = (n, from = S5) => Array.from({ length: n }, (_, i) => ({ t: from + i * 300, o: 10, h: 11, l: 9, c: 10 + (i % 5) * 0.1, v: 100 + i }))
const rows = () => fake._rows()
const chunkKeysOf = (key) => [...rows().keys()].filter((k) => String(k).startsWith(`${key}#`)).sort()
const listedKeys = (key) => rows().get(key).chunks.map((c) => chunkKey(key, c.id, c.g)).sort()
const snapshot = (key) => JSON.stringify([rows().get(key), ...chunkKeysOf(key).map((k) => rows().get(k))])
const isCols = (rec) => !!rec && rec.layout === 3 && !('bars' in rec) && ArrayBuffer.isView(rec.t) && ArrayBuffer.isView(rec.c)
/** a LAYOUT 2 record put straight into the store: a manifest and row chunks, as the code before layout 3 wrote them */
function seed2(key, tf, bars, extra = {}, g = 'old') {
  const groups = groupByChunk(bars, tf)
  for (const [id, r] of groups) rows().set(chunkKey(key, id, g), { key: chunkKey(key, id, g), bars: r })
  rows().set(key, {
    key, layout: 2, v: V, chunks: groups.map(([id, r]) => ({ ...chunkMeta(id, r, tf), g })), n: bars.length,
    firstT: bars[0].t, lastT: bars[bars.length - 1].t, savedAt: nowMs, wseq: 1, ...extra,
  })
}

describe('layout 3: a chunk holds columns', () => {
  it('CL1 an intraday write stores columns and reads back the rows written', async () => {
    const s = fives(2000)
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    const m = rows().get('AAA_5')
    expect(m.layout, 'the manifest says layout 3').toBe(3)
    expect(m.chunks.length).toBeGreaterThan(2)
    expect(m.chunks.every((c) => c.cols === 1), 'every chunk is marked columnar').toBe(true)
    for (const k of listedKeys('AAA_5')) {
      const rec = rows().get(k)
      expect(isCols(rec), `${k} holds columns`).toBe(true)
      expect(rec.tk).toBe('s')
    }
    const got = await IDB.idbGet('AAA', '5')
    expect(got.bars).toEqual(s)
    expect(Object.keys(got.bars[0]), 'a row is the six fields, in order').toEqual(['t', 'o', 'h', 'l', 'c', 'v'])
    expect(got.chunks, 'the reader does not hand out the chunk list').toBeUndefined()
    // the same answer again: a chunk whose rows did not change is kept, and keeps its mark (nothing left to migrate)
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    const again = rows().get('AAA_5')
    expect(again.chunks.map((c) => c.g), 'no chunk was written again').toEqual(m.chunks.map((c) => c.g))
    expect(again.chunks.every((c) => c.cols === 1), 'a kept chunk keeps its mark').toBe(true)
    expect(await MIG.idbMigrateKey('AAA_5')).toBe('skip')
    expect((await IDB.idbGet('AAA', '5')).bars).toEqual(s)
  })

  it('CL2 a D series stores columns and its labels come back as they went in', async () => {
    const s = days('2012-01-03', 3400)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const m = rows().get('AAA_D')
    expect(m.layout).toBe(3)
    for (const k of listedKeys('AAA_D')) {
      expect(isCols(rows().get(k)), `${k} holds columns`).toBe(true)
      expect(rows().get(k).tk).toBe('d')
    }
    const got = await IDB.idbGet('AAA', 'D')
    expect(got.bars).toEqual(s)
    expect(typeof got.bars[0].t).toBe('string')
  })

  it('CL3 a layout 2 record is read as it is; a write into it turns only the chunk it touches into columns', async () => {
    const s = fives(2000)
    seed2('AAA_5', '5', s)
    expect((await IDB.idbGet('AAA', '5')).bars, 'layout 2 is read').toEqual(s)
    const add = { t: s[s.length - 1].t + 300, o: 10, h: 12, l: 9, c: 11.5, v: 7 }
    await IDB.idbPutMonotonic('AAA', '5', [s[s.length - 1], add], { returnRows: false })
    const m = rows().get('AAA_5')
    expect(m.layout, 'a manifest listing a columnar chunk says 3').toBe(3)
    expect(m.wseq).toBe(2)
    const written = m.chunks.filter((c) => c.g !== 'old')
    expect(written.length, 'only the end of the series is written').toBeLessThanOrEqual(2)
    expect(written.length).toBeGreaterThanOrEqual(1)
    for (const c of written) {
      expect(c.cols).toBe(1)
      expect(isCols(rows().get(chunkKey('AAA_5', c.id, c.g)))).toBe(true)
    }
    const kept = m.chunks.filter((c) => c.g === 'old')
    expect(kept.length).toBeGreaterThanOrEqual(m.chunks.length - 2)
    expect(kept.every((c) => c.cols === undefined && Array.isArray(rows().get(chunkKey('AAA_5', c.id, 'old')).bars)), 'the chunks not touched are still rows').toBe(true)
    expect((await IDB.idbGet('AAA', '5')).bars).toEqual([...s, add])
    expect(chunkKeysOf('AAA_5'), 'no chunk key the manifest does not list').toEqual(listedKeys('AAA_5'))
  })

  it('CL4 rows that cannot be rebuilt exactly are stored as rows and come back exactly', async () => {
    const s = fives(2000).map((b, i) => (i >= 600 && i < 610 ? { ...b, vw: 10.25 } : b))
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    const m = rows().get('AAA_5')
    const asRows = m.chunks.filter((c) => c.cols === 0)
    expect(asRows.length, 'the chunk holding the odd rows is stored as rows').toBeGreaterThanOrEqual(1)
    expect(m.chunks.some((c) => c.cols === 1), 'the others are columns').toBe(true)
    for (const c of m.chunks) {
      const rec = rows().get(chunkKey('AAA_5', c.id, c.g))
      expect(c.cols === 1 ? isCols(rec) : Array.isArray(rec.bars), `chunk ${c.id}`).toBe(true)
    }
    const got = await IDB.idbGet('AAA', '5')
    expect(got.bars).toEqual(s)
    expect(got.bars[605].vw).toBe(10.25)
    // and nothing asks for it again: the migration has nothing to do
    expect(await MIG.idbMigrateKey('AAA_5')).toBe('skip')
  })

  it('CL5 a columnar chunk that is not the listed one reads as absent', async () => {
    const s = fives(2000)
    await IDB.idbPutMonotonic('AAA', '5', s, { returnRows: false })
    const m = rows().get('AAA_5')
    const k = chunkKey('AAA_5', m.chunks[1].id, m.chunks[1].g)
    const other = rows().get(chunkKey('AAA_5', m.chunks[2].id, m.chunks[2].g))
    const rec = rows().get(k)
    const col = (name, fn) => ({ ...rec, [name]: Float64Array.from(rec[name], fn) })
    const cases = {
      'one close changed': col('c', (x, i) => (i === 7 ? x + 0.01 : x)),
      'one volume changed': col('v', (x, i) => (i === rec.n - 1 ? x + 1 : x)),
      'every time moved': col('t', (x) => x + 60),
      'a time out of order': col('t', (x, i) => (i === 5 ? rec.t[3] : x)),
      'a row short': { ...rec, n: rec.n - 1, ...Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v'].map((f) => [f, rec[f].slice(0, rec.n - 1)])) },
      'a count that is not the columns\'': { ...rec, n: rec.n - 1 },
      'another chunk\'s record': { ...other, key: k },
      'no time kind': { ...rec, tk: undefined },
      'an empty record': { key: k },
    }
    for (const [name, bad] of Object.entries(cases)) {
      rows().set(k, bad)
      expect(await IDB.idbGet('AAA', '5'), name).toBeNull()
    }
    rows().delete(k)
    expect(await IDB.idbGet('AAA', '5'), 'missing').toBeNull()
    // CONTROL: the listed record, and the series is served
    rows().set(k, rec)
    expect((await IDB.idbGet('AAA', '5')).bars).toEqual(s)
  })
})

describe('layout 2 -> 3, a few chunks a call', () => {
  it('CL6 the migration rewrites row chunks as columns: no row changes, nothing renewed, no orphan', async () => {
    const s = days('2012-01-03', 3400)
    const meta = { cacheKey: 'k1', historyRev: 3, adjBasis: 'b' }
    nowMs = T0 - 5 * 3600 * 1000
    seed2('AAA_D', 'D', s, { sha: 'abc123', meta })
    nowMs = T0
    const total = rows().get('AAA_D').chunks.length
    expect(total, 'more chunks than one call rewrites').toBeGreaterThan(MIG.MIGRATE_CHUNKS_PER_CALL)
    const results = []
    for (let i = 0; i < 10; i++) {
      const putsBefore = fake._puts()
      const res = await MIG.idbMigrateKey('AAA_D')
      results.push(res)
      // the chunks of one call, and the manifest
      expect(fake._puts() - putsBefore, `call ${i + 1}`).toBeLessThanOrEqual(MIG.MIGRATE_CHUNKS_PER_CALL + 1)
      // between calls the record is whole and exact, whatever mix of chunks it holds
      expect((await IDB.idbGet('AAA', 'D')).bars, `after call ${i + 1}`).toEqual(s)
      expect(chunkKeysOf('AAA_D'), `after call ${i + 1}: no chunk key the manifest does not list`).toEqual(listedKeys('AAA_D'))
      if (res !== 'partial') break
    }
    expect(results).toEqual([...new Array(Math.ceil(total / MIG.MIGRATE_CHUNKS_PER_CALL) - 1).fill('partial'), 'migrated'])
    const m = rows().get('AAA_D')
    expect(m.layout).toBe(3)
    expect(m.chunks.length).toBe(total)
    expect(m.chunks.every((c) => c.cols === 1 && c.g !== 'old')).toBe(true)
    for (const k of listedKeys('AAA_D')) expect(isCols(rows().get(k)), k).toBe(true)
    expect(m.savedAt, 'savedAt is the record\'s own, not now').toBe(T0 - 5 * 3600 * 1000)
    expect(m.sha).toBe('abc123')
    expect(m.meta).toEqual(meta)
    expect(m.n).toBe(3400)
    expect(m.firstT).toBe(s[0].t)
    expect(m.lastT).toBe(s[s.length - 1].t)
    expect(m.wseq).toBe(1 + results.length)
    expect(await MIG.idbMigrateKey('AAA_D'), 'again: nothing to do').toBe('skip')
    // not renewed: it still expires 48 hours after ITS write
    nowMs = T0 + 44 * 3600 * 1000
    expect(await IDB.idbGet('AAA', 'D'), 'the migration kept the record alive').toBeNull()
  })

  it('CL7 the walk stays on a key whose migration is partial and goes on when it is done', async () => {
    const seg = fives(12000)
    seed2('AAA_5@hist', '5', seg, { createdAt: nowMs })
    seed2('BBB_D', 'D', days('2019-01-02', 900))
    const totalA = rows().get('AAA_5@hist').chunks.length
    const callsA = Math.ceil(totalA / MIG.MIGRATE_CHUNKS_PER_CALL)
    expect(callsA).toBeGreaterThan(1)
    let after = ''
    const seen = []
    for (let i = 0; i < 40; i++) {
      const r = await MIG.idbMigrateStep({ after, maxKeys: 8 })
      expect(r.error).toBeFalsy()
      expect(r.migrated, 'one key a slice at most').toBeLessThanOrEqual(1)
      seen.push(r)
      after = r.after
      if (r.done) break
    }
    expect(seen[seen.length - 1].done).toBe(true)
    // the first callsA - 1 slices did not move past the segment's key
    expect(seen.slice(0, callsA - 1).every((r) => r.after < 'AAA_5@hist' && r.migrated === 1)).toBe(true)
    expect(rows().get('AAA_5@hist').chunks.every((c) => c.cols === 1)).toBe(true)
    expect(rows().get('BBB_D').chunks.every((c) => c.cols === 1)).toBe(true)
    expect((await IDB.idbGetHistoryEntry('AAA', '5')).bars).toEqual(seg)
    expect(rows().get('AAA_5@hist').createdAt, "the segment's birth is its own").toBe(T0)
    expect(chunkKeysOf('AAA_5@hist')).toEqual(listedKeys('AAA_5@hist'))
    // a second walk finds nothing
    const again = await MIG.idbMigrateStep({ after: '', maxKeys: 50 })
    expect(again.migrated).toBe(0)
    expect(again.done).toBe(true)
  })

  it('CL8 refused or interrupted: the layout 2 record is untouched and served, nothing staged is left', async () => {
    const s = days('2015-01-02', 2600)
    seed2('AAA_D', 'D', s)
    const old = snapshot('AAA_D')
    // the manifest's put is refused (the page closed, the quota): every chunk was staged first
    let staged = 0
    fake._onPut((key) => { if (String(key).includes('#')) staged++; else throw new Error('QuotaExceededError') })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('error')
    expect(staged).toBeGreaterThan(2)
    fake._onPut(null)
    expect(snapshot('AAA_D'), 'the manifest and its row chunks are untouched').toBe(old)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
    // a staged chunk is refused
    let n = 0
    fake._onPut((key) => { if (String(key).includes('#') && ++n === 3) throw new Error('QuotaExceededError') })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('error')
    fake._onPut(null)
    expect(snapshot('AAA_D')).toBe(old)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
    // a page closed after staging cleans nothing up: its staged chunk is never read, and goes with the next commit
    const orphan = chunkKey('AAA_D', rows().get('AAA_D').chunks[0].id, 'zzzz')
    rows().set(orphan, { key: orphan, bars: s.slice(0, 10) })
    expect((await IDB.idbGet('AAA', 'D')).bars, 'an orphan chunk is never read').toEqual(s)
    // CONTROL: with the store accepting, the same call migrates
    expect(['partial', 'migrated']).toContain(await MIG.idbMigrateKey('AAA_D'))
    expect(chunkKeysOf('AAA_D')).toEqual(listedKeys('AAA_D'))
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('CL9 another tab commits meanwhile: conflict, their manifest stands', async () => {
    const s = days('2015-01-02', 2600)
    seed2('AAA_D', 'D', s)
    let did = false
    let theirs = null
    fake._onPut((key) => {
      // while this tab stages its first chunk, another tab commits a write of the same key (its manifest's wseq moves)
      if (!did && String(key).includes('#')) {
        did = true
        theirs = { ...rows().get('AAA_D'), wseq: 2, savedAt: nowMs + 5 }
        rows().set('AAA_D', theirs)
      }
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('conflict')
    fake._onPut(null)
    expect(did).toBe(true)
    expect(rows().get('AAA_D'), 'their manifest stands').toEqual(theirs)
    expect(chunkKeysOf('AAA_D'), 'nothing of this tab\'s attempt is left').toEqual(listedKeys('AAA_D'))
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('CL10 a reader never sees a half-migrated key', async () => {
    const s = days('2019-01-02', 1200)
    seed2('AAA_D', 'D', s)
    const oldManifest = JSON.stringify(rows().get('AAA_D'))
    const oldKeys = listedKeys('AAA_D')
    const seen = []
    fake._onPut((key) => {
      // what a reader's transaction would find at this moment
      seen.push({
        put: String(key),
        manifestIsOld: JSON.stringify(rows().get('AAA_D')) === oldManifest,
        oldChunksStored: oldKeys.every((k) => Array.isArray(rows().get(k)?.bars)),
      })
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    fake._onPut(null)
    expect(seen[seen.length - 1].put, 'the manifest is the last put').toBe('AAA_D')
    expect(seen.slice(0, -1).every((x) => x.put.includes('#')), 'everything before it is a staged chunk').toBe(true)
    expect(seen.every((x) => x.manifestIsOld), 'until the manifest lands the key holds the old manifest').toBe(true)
    // (the old chunks go in the manifest's own transaction: all or nothing with it)
    expect(seen.slice(0, -1).every((x) => x.oldChunksStored), 'while the new chunks are staged, every chunk the old manifest lists is stored').toBe(true)
    expect(oldKeys.some((k) => rows().has(k)), 'afterwards none of them is left').toBe(false)
    const tx = fake._txLog().filter((t) => t.puts.includes('AAA_D'))
    expect(tx[tx.length - 1].puts, 'the manifest alone in its transaction').toEqual(['AAA_D'])
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('CL11 an older tab still open: what it writes over a layout 3 record is served, and no orphan outlives the next migration', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const m3 = rows().get('AAA_D')
    expect(m3.layout).toBe(3)
    // its reader's rule on a layout 3 manifest: absent (it knows `bars`, and a manifest only as layout 2)
    expect(IDB._entryReadable(m3, 'D')).toBe(false)
    expect(m3.layout === 2 || Array.isArray(m3.bars), 'neither of the two shapes older code reads').toBe(false)
    // (a) it stores its own answer as a layout 2 record (its commit removes every chunk key it does not list)
    for (const k of chunkKeysOf('AAA_D')) rows().delete(k)
    const theirs = days('2016-01-04', 1500, 55)
    seed2('AAA_D', 'D', theirs)
    expect((await IDB.idbGet('AAA', 'D')).bars, 'their layout 2 record is served').toEqual(theirs)
    let res
    do { res = await MIG.idbMigrateKey('AAA_D') } while (res === 'partial')
    expect(res).toBe('migrated')
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(theirs)
    // (b) it stores a WHOLE record over a layout 3 one and leaves the columnar chunks behind
    const whole = days('2017-01-03', 700, 77)
    const left = chunkKeysOf('AAA_D')
    expect(left.length).toBeGreaterThan(0)
    rows().set('AAA_D', { key: 'AAA_D', bars: whole, lastT: whole[whole.length - 1].t, savedAt: nowMs, v: V })
    expect((await IDB.idbGet('AAA', 'D')).bars, 'their whole record is served; the chunks left behind are not read').toEqual(whole)
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    expect(chunkKeysOf('AAA_D'), 'the chunks left behind went with the commit').toEqual(listedKeys('AAA_D'))
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(whole)
  })

  it('CL12 the daily delta lands in a layout 2 D record and in a layout 3 one', async () => {
    const s = days('2015-01-02', 2600)
    seed2('TWO_D', 'D', s)
    await IDB.idbPutMonotonic('TRE', 'D', s, { returnRows: false })
    const d1 = nextDay(s[s.length - 1].t)
    const delta = [{ ...s[s.length - 1], c: 222.5, h: 223 }, { t: d1, o: 5, h: 6, l: 4, c: 5.5, v: 9 }]
    nowMs = T0 + 3600 * 1000
    const r = await IDB.idbApplyDelta([{ sym: 'TWO', tf: 'D', bars: delta }, { sym: 'TRE', tf: 'D', bars: delta }])
    expect(r.updated).toBe(2)
    const want = mergeDelta(s, delta)
    for (const sym of ['TWO', 'TRE']) {
      const m = rows().get(`${sym}_D`)
      expect(m.layout, sym).toBe(3)
      expect(m.savedAt, `${sym} re-stamped`).toBe(nowMs)
      const last = m.chunks[m.chunks.length - 1]
      expect(last.cols, `${sym}: the chunk the delta wrote is columns`).toBe(1)
      expect(isCols(rows().get(chunkKey(`${sym}_D`, last.id, last.g))), `${sym}: and its record holds columns`).toBe(true)
      expect(chunkRowsOf(rows().get(chunkKey(`${sym}_D`, last.id, last.g))).slice(-1)[0].t).toBe(d1)
      expect((await IDB.idbGet(sym, 'D')).bars, sym).toEqual(want)
      expect(chunkKeysOf(`${sym}_D`), sym).toEqual(listedKeys(`${sym}_D`))
    }
  })

  it('CL13 a manifest the reader refuses is not migrated, and a broken one is left for its next write', async () => {
    const s = days('2015-01-02', 2600)
    nowMs = T0 - 49 * 3600 * 1000
    seed2('AGED_D', 'D', s)
    nowMs = T0
    seed2('OLDV_D', 'D', s, { v: V - 1 })
    seed2('TORN_D', 'D', s)
    const first = rows().get('TORN_D').chunks[0]
    rows().delete(chunkKey('TORN_D', first.id, first.g))
    const putsBefore = fake._puts()
    for (const key of ['AGED_D', 'OLDV_D', 'TORN_D']) expect(await MIG.idbMigrateKey(key), key).toBe('skip')
    expect(fake._puts() - putsBefore, 'not one put').toBe(0)
  })

  it('CL14 shouldStop at any point: yield, the layout 2 record untouched; a stamp written in between is kept', async () => {
    const s = days('2019-01-02', 1200)
    seed2('AAA_D', 'D', s)
    const old = snapshot('AAA_D')
    let total = 0
    seed2('CNT_D', 'D', s)
    expect(await MIG.idbMigrateKey('CNT_D', { shouldStop: () => { total++; return false } })).toBe('migrated')
    expect(total, 'asked before each chunk read, each staged chunk, and the commit').toBe(2 * rows().get('CNT_D').chunks.length + 1)
    for (let stopAt = 1; stopAt <= total; stopAt++) {
      let asks = 0
      expect(await MIG.idbMigrateKey('AAA_D', { shouldStop: () => ++asks >= stopAt }), `stop at ask ${stopAt}`).toBe('yield')
      expect(snapshot('AAA_D'), `stop at ask ${stopAt}: untouched, nothing staged left`).toBe(old)
    }
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
    // the commit builds the manifest from the one ITS transaction reads: a field another writer could only have put
    // there with a write (which moves the write count, so: conflict) never comes from the earlier read
    let did = false
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) { did = true; rows().set('AAA_D', { ...rows().get('AAA_D'), sha: 'theirs' }) }
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    fake._onPut(null)
    expect(rows().get('AAA_D').sha, 'the field in the record the commit read').toBe('theirs')
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('CL15 an ABA under the migration (deleted, written again with the same count): conflict, the new record stands and stays writable', async () => {
    const s = days('2015-01-02', 2600)
    seed2('AAA_D', 'D', s)                              // manifest A: write count 1, generation 'old'
    // B: the same days at other prices (the same chunk ids, other rows), written fresh by an older tab after an
    // `idbDelete`: its count starts at 1 again
    const b = days('2015-01-02', 2600, 300)
    let did = false
    let bSeq = null
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) {
        did = true
        for (const k of chunkKeysOf('AAA_D')) rows().delete(k)
        rows().delete('AAA_D')
        seed2('AAA_D', 'D', b, { savedAt: nowMs + 5 }, 'bbb')
        bSeq = rows().get('AAA_D').wseq
      }
    })
    const res = await MIG.idbMigrateKey('AAA_D')
    fake._onPut(null)
    expect(did, 'the ABA happened while the migration staged').toBe(true)
    expect(bSeq, 'B carries the count the migration read (the ABA)').toBe(1)
    expect(res, 'the migration commits nothing over B').toBe('conflict')
    expect(rows().get('AAA_D').wseq, 'B is untouched').toBe(1)
    expect(rows().get('AAA_D').chunks.every((c) => c.g === 'bbb'), "B's manifest stands as written").toBe(true)
    expect(chunkKeysOf('AAA_D'), 'nothing of the attempt is left').toEqual(listedKeys('AAA_D'))
    expect((await IDB.idbGet('AAA', 'D'))?.bars, 'B is served').toEqual(b)
    // and the key is not stuck: a write merges into it, and the migration then finishes it
    const add = { t: nextDay(b[b.length - 1].t), o: 5, h: 6, l: 4, c: 5.5, v: 9 }
    await IDB.idbPutMonotonic('AAA', 'D', [b[b.length - 1], add], { returnRows: false })
    expect((await IDB.idbGet('AAA', 'D'))?.bars, 'the key takes a write').toEqual([...b, add])
    let r
    do { r = await MIG.idbMigrateKey('AAA_D') } while (r === 'partial')
    expect(r).toBe('migrated')
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual([...b, add])
    // CONTROL: the same moment with only a stamp changed (the same chunks, the same rows) still migrates
    seed2('CCC_D', 'D', s)
    let did2 = false
    fake._onPut((key) => {
      if (!did2 && String(key).includes('#')) { did2 = true; rows().set('CCC_D', { ...rows().get('CCC_D'), sha: 'theirs' }) }
    })
    expect(['partial', 'migrated']).toContain(await MIG.idbMigrateKey('CCC_D'))
    fake._onPut(null)
    expect(did2).toBe(true)
    expect((await IDB.idbGet('CCC', 'D')).bars).toEqual(s)
  })

  it('CL16 a manifest written over no manifest never takes an earlier count of its key', async () => {
    const s = days('2015-01-02', 2600)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const first = rows().get('AAA_D').wseq
    await IDB.idbDelete('AAA', 'D')
    expect(rows().has('AAA_D')).toBe(false)
    await IDB.idbPutMonotonic('AAA', 'D', s, { returnRows: false })
    const second = rows().get('AAA_D').wseq
    expect(Number.isInteger(second), 'still a number (older code adds 1 to it)').toBe(true)
    expect(second, "the fresh write after a delete does not repeat the deleted manifest's count").not.toBe(first)
    expect(second, "and is never the 1 an older tab's fresh write takes").not.toBe(1)
    // CONTROL: a write over a manifest counts on from it
    const add = { t: nextDay(s[s.length - 1].t), o: 5, h: 6, l: 4, c: 5.5, v: 9 }
    await IDB.idbPutMonotonic('AAA', 'D', [s[s.length - 1], add], { returnRows: false })
    expect(rows().get('AAA_D').wseq).toBe(second + 1)
  })
})
