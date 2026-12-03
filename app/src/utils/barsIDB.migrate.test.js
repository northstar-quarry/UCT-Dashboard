// ⚡ (2026-12-02, no record read whole) THE LAZY LAYOUT 1 -> 2 MIGRATION, ONE KEY AT A TIME (barsIDB idbMigrateKey /
// idbMigrateStep). A record written whole before its layout was chunked is rewritten as a manifest plus chunks, so no
// later read deserialises it in one task. ⛔ A migration never changes a row, never renews a record, is never seen half
// done, and a failed or interrupted one leaves the old record exactly as it was.
//   MG1 (red first) a long layout 1 D record is migrated: the same rows come back, no read is longer than one chunk
//       afterwards, and savedAt / sha / meta are the record's own (nothing renewed)
//   MG2 nothing to do: a short record, a manifest, a record the reader refuses (aged, another logic version), rows a chunk
//       cannot hold, a chunk record's key, an unknown key: 'skip', and not one put
//   MG3 an aged-in-47-hours D record migrated now still expires at ITS 48 hours (the migration did not renew it)
//   MG4 interrupted before the commit (the page closed after staging): every reader still reads the old record whole;
//       the next attempt migrates it and no staged chunk of the first attempt is left
//   MG5 the store refuses a chunk (quota): 'error', the old record untouched, nothing staged left behind
//   MG6 the store refuses the manifest (quota at the commit): 'error', the old record untouched, staged chunks dropped
//   MG7 another tab writes the record between the read and the commit: 'conflict', THEIR record stands untouched
//   MG8 a reader never sees a half-migrated key: until the commit the key holds the old record; the commit puts the
//       manifest alone in its transaction, after every chunk it lists is already stored
//   MG9 an intraday tail and an `@hist` segment written whole are migrated too (capped as their writers cap them), and
//       `createdAt` (the segment's age bound) is carried
//   MG10 after a migration the next write is an ordinary chunked write (it reads no whole record)
//   MG11 the walk: one migration per slice, chunk keys skipped, `after` resumes it, `done` at the end, and a second walk
//        migrates nothing
//   MG12 an older tab's whole write after the migration: the walk meets the key again and migrates it again
// ⛔ THE MIGRATION NEVER RACES THE MAIN WRITER (the lead's conditions for a second importer of the store, 2026-12-02):
//   MG13 the commit's transaction reads the record again: a write that landed in between IN THE SAME MILLISECOND (the
//        same `savedAt`) with other rows is not reverted ('conflict'); one that changed only a stamp (`meta`) keeps the
//        stamp IT wrote; a pack delta in between is not reverted
//   MG14 `shouldStop` (the page was pressed): asked before every staged chunk and before the commit; the migration
//        drops what it staged and changes nothing ('yield'), and the slice does not move past the key
//   MG15 a schema upgrade elsewhere (versionchange) during a slice: `stop: true`, nothing written afterwards; a blocked
//        open: `stop: true`
//   MG16 barsIDBMigrate.js touches the store only through barsIDB's own helpers and writes no record shape of its own
//        (comments stripped; CONTROL: the same search finds them in barsIDB.js)
// All prices are synthetic.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { installFakeIndexedDB } from '../data/barStore/testing/fakeIndexedDB'
import { CHUNK_ROWS } from './barsIDBChunks'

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
const S5 = 1_780_000_000 - (1_780_000_000 % 300)
const fives = (n, from = S5) => Array.from({ length: n }, (_, i) => ({ t: from + i * 300, o: 10, h: 11, l: 9, c: 10 + (i % 5) * 0.1, v: 100 + i }))
const rows = () => fake._rows()
const chunkKeysOf = (key) => [...rows().keys()].filter((k) => String(k).startsWith(`${key}#`)).sort()
/** a layout 1 record put straight into the store (what an older writer or a pack import left) */
function seed(key, bars, extra = {}) {
  rows().set(key, { key, bars, lastT: bars[bars.length - 1].t, savedAt: nowMs, v: V, ...extra })
}
const snapshot = (key) => JSON.stringify(rows().get(key))

describe('the layout 1 -> 2 migration of one key', () => {
  it('MG1 a long D record is migrated: the same rows, nothing renewed, no whole read afterwards', async () => {
    const s = days('2015-01-02', 2600)
    const meta = { cacheKey: 'k1', historyRev: 3, adjBasis: 'b', sealed: [['2015-01-02', '2024-01-02']] }
    nowMs = T0 - 5 * 3600 * 1000
    seed('AAA_D', s, { sha: 'abc123', meta })
    nowMs = T0
    const before = await IDB.idbGet('AAA', 'D')
    expect(before.bars.length).toBe(2600)
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    const m = rows().get('AAA_D')
    expect(m.layout).toBe(3)
    expect(Array.isArray(m.bars)).toBe(false)
    expect(m.savedAt, 'savedAt is the record\'s own, not now').toBe(T0 - 5 * 3600 * 1000)
    expect(m.sha).toBe('abc123')
    expect(m.meta).toEqual(meta)
    expect(m.v).toBe(V)
    expect(m.n).toBe(2600)
    const readFrom = fake._readLog().length
    const got = await IDB.idbGet('AAA', 'D')
    expect(got.bars).toEqual(s)
    expect(got.lastT).toBe(before.lastT)
    expect(got.savedAt).toBe(before.savedAt)
    expect(got.meta).toEqual(meta)
    expect(Math.max(...fake._readLog().slice(readFrom).map((r) => r.rows)), 'no read longer than one chunk').toBeLessThanOrEqual(CHUNK_ROWS)
    // again: nothing to do
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('skip')
  })

  it('MG2 nothing to do is a skip and not one put', async () => {
    seed('SHORT_D', days('2025-01-02', CHUNK_ROWS))
    seed('OLDV_D', days('2015-01-02', 900), { v: V - 1 })
    nowMs = T0 - 49 * 3600 * 1000
    seed('AGED_D', days('2015-01-02', 900))
    nowMs = T0
    seed('BAD_D', days('2015-01-02', 900).map((b, i) => (i === 3 ? { ...b, t: '2015-02-31' } : b)))
    seed('TEN_10', fives(900))                                     // a timeframe that is not chunked
    await IDB.idbPutMonotonic('DONE', 'D', days('2015-01-02', 900), { returnRows: false })
    const chunkKey = chunkKeysOf('DONE_D')[0]
    const putsBefore = fake._puts()
    const all = JSON.stringify([...rows().entries()])
    for (const key of ['SHORT_D', 'OLDV_D', 'AGED_D', 'BAD_D', 'TEN_10', 'DONE_D', chunkKey, 'NOPE_D', 'nokey', '']) {
      expect(await MIG.idbMigrateKey(key), key).toBe('skip')
    }
    expect(fake._puts() - putsBefore).toBe(0)
    expect(JSON.stringify([...rows().entries()])).toBe(all)
  })

  it('MG3 a migrated record still expires at its own 48 hours', async () => {
    const s = days('2015-01-02', 900)
    nowMs = T0 - 47 * 3600 * 1000
    seed('AAA_D', s)
    nowMs = T0
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    expect((await IDB.idbGet('AAA', 'D')).bars.length).toBe(900)
    nowMs = T0 + 2 * 3600 * 1000                                   // 49 h after the record was written
    expect(await IDB.idbGet('AAA', 'D'), 'the migration kept the record alive').toBeNull()
  })

  it('MG4 interrupted before the commit: the old record is read whole; the next attempt migrates and leaves no orphan', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    // every chunk is staged, then the commit fails (its put of the manifest is refused)
    let staged = 0
    fake._onPut((key) => { if (String(key).includes('#')) staged++; else throw new Error('refused') })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('error')
    expect(staged).toBeGreaterThan(4)
    fake._onPut(null)
    expect(snapshot('AAA_D'), 'the old record is untouched').toBe(old)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
    // a page closed between staging and the commit cleans nothing up: a staged chunk of such an attempt is left behind
    rows().set('AAA_D#000000032.zzzz', { key: 'AAA_D#000000032.zzzz', bars: s.slice(0, 10) })
    expect((await IDB.idbGet('AAA', 'D')).bars, 'an orphan chunk is never read').toEqual(s)
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    const m = rows().get('AAA_D')
    const listed = m.chunks.map((c) => `AAA_D#${String(c.id).padStart(9, '0')}.${c.g}`).sort()
    expect(chunkKeysOf('AAA_D'), 'only the chunks the manifest lists are left').toEqual(listed)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('MG5 the store refuses a chunk: error, the old record untouched, nothing staged left', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    let n = 0
    fake._onPut((key) => { if (String(key).includes('#') && ++n === 3) throw new Error('QuotaExceededError') })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('error')
    fake._onPut(null)
    expect(snapshot('AAA_D')).toBe(old)
    expect(chunkKeysOf('AAA_D'), 'the two chunks staged before the refusal were dropped').toEqual([])
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
  })

  it('MG6 the store refuses the manifest: error, the old record untouched, staged chunks dropped', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    fake._onPut((key) => { if (key === 'AAA_D') throw new Error('QuotaExceededError') })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('error')
    fake._onPut(null)
    expect(snapshot('AAA_D')).toBe(old)
    expect(chunkKeysOf('AAA_D')).toEqual([])
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(s)
    // CONTROL: with the store accepting, the same call migrates
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
  })

  it('MG7 another tab writes the record meanwhile: conflict, their record stands', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const theirs = days('2016-01-04', 700, 55)
    let did = false
    fake._onPut((key) => {
      // while this tab stages its first chunk, another tab commits a whole record of its own
      if (!did && String(key).includes('#')) { did = true; rows().set('AAA_D', { key: 'AAA_D', bars: theirs, lastT: theirs[theirs.length - 1].t, savedAt: nowMs + 5, v: V }) }
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('conflict')
    fake._onPut(null)
    expect(did).toBe(true)
    expect(rows().get('AAA_D').bars, 'their record stands, whole').toEqual(theirs)
    expect(chunkKeysOf('AAA_D'), 'nothing of this tab\'s attempt is left').toEqual([])
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(theirs)
  })

  it('MG8 a reader never sees a half-migrated key', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    const seen = []
    fake._onPut((key) => {
      const cur = rows().get('AAA_D')
      // what a reader's transaction would find under the key at this moment
      seen.push({ put: String(key), whole: Array.isArray(cur.bars) && JSON.stringify(cur) === old, chunksStored: chunkKeysOf('AAA_D').length })
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    fake._onPut(null)
    const m = rows().get('AAA_D')
    const manifestPut = seen[seen.length - 1]
    expect(manifestPut.put, 'the manifest is the last put').toBe('AAA_D')
    expect(seen.slice(0, -1).every((x) => x.put.includes('#')), 'everything before it is a chunk').toBe(true)
    expect(seen.every((x) => x.whole), 'until the manifest lands the key holds the old record, whole').toBe(true)
    expect(manifestPut.chunksStored, 'every chunk the manifest lists was already stored').toBe(m.chunks.length)
    // the manifest's transaction puts the manifest alone (the chunks were staged in their own)
    const tx = fake._txLog().filter((t) => t.puts.includes('AAA_D'))
    expect(tx[tx.length - 1].puts).toEqual(['AAA_D'])
  })

  it('MG9 an intraday tail and an @hist segment written whole are migrated, createdAt carried', async () => {
    const tail = fives(2000)
    seed('AAA_5', tail)
    const hist = fives(1500, S5 - 5000 * 300)
    seed('AAA_5@hist', hist, { createdAt: T0 - 3 * DAY, meta: { cacheKey: 'h', historyRev: 1, adjBasis: 'b' } })
    expect(await MIG.idbMigrateKey('AAA_5')).toBe('migrated')
    expect(await MIG.idbMigrateKey('AAA_5@hist')).toBe('migrated')
    expect(rows().get('AAA_5').layout).toBe(3)
    expect((await IDB.idbGet('AAA', '5')).bars).toEqual(tail)
    const h = await IDB.idbGetHistoryEntry('AAA', '5')
    expect(h.bars).toEqual(hist)
    expect(rows().get('AAA_5@hist').createdAt, "the segment's birth is its own").toBe(T0 - 3 * DAY)
    expect(h.meta).toEqual({ cacheKey: 'h', historyRev: 1, adjBasis: 'b' })
    // a tail deeper than the reader ever hands out is capped as its writer caps it (the newest rows kept)
    const deep = fives(4000)
    seed('DEEP_5', deep)
    const before = await IDB.idbGet('DEEP', '5')
    expect(await MIG.idbMigrateKey('DEEP_5')).toBe('migrated')
    const after = await IDB.idbGet('DEEP', '5')
    expect(after.bars).toEqual(before.bars)
    expect(after.bars.length).toBe(3000)
  })

  it('MG10 after a migration the next write is an ordinary chunked write', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('migrated')
    const readBefore = fake._rowsRead()
    const d = { t: '2030-01-02', o: 1, h: 2, l: 0.5, c: 1, v: 1 }
    nowMs = T0 + 60000
    await IDB.idbPutMonotonic('AAA', 'D', [d], { delta: true, returnRows: false })
    expect(fake._rowsRead() - readBefore, 'the delta read at most the last chunk').toBeLessThanOrEqual(CHUNK_ROWS)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual([...s, d])
    expect(rows().get('AAA_D').savedAt, 'a real write does stamp the record').toBe(nowMs)
  })
})

describe('the walk over the store', () => {
  it('MG11 one migration per slice, chunk keys skipped, resumable, done at the end', async () => {
    const big = days('2015-01-02', 900)
    for (const sym of ['AAA', 'CCC', 'EEE']) seed(`${sym}_D`, big)
    for (const sym of ['BBB', 'DDD']) seed(`${sym}_D`, days('2025-01-02', 100))
    await IDB.idbPutMonotonic('AAB', 'D', big, { returnRows: false })   // already chunked: its chunk keys sit between AAA and BBB
    let after = ''
    const log = []
    for (let i = 0; i < 20; i++) {
      const r = await MIG.idbMigrateStep({ after, maxKeys: 8 })
      expect(r.error).toBeUndefined()
      log.push(r)
      expect(r.migrated, 'at most one migration a slice').toBeLessThanOrEqual(1)
      after = r.after
      if (r.done) break
    }
    expect(log[log.length - 1].done).toBe(true)
    expect(log.reduce((a, r) => a + r.migrated, 0)).toBe(3)
    expect(log.filter((r) => r.migrated).map((r) => r.after), 'each slice stopped at the key it migrated').toEqual(['AAA_D', 'CCC_D', 'EEE_D'])
    for (const sym of ['AAA', 'CCC', 'EEE']) {
      expect(rows().get(`${sym}_D`).layout).toBe(3)
      expect((await IDB.idbGet(sym, 'D')).bars).toEqual(big)
    }
    for (const sym of ['BBB', 'DDD']) expect(rows().get(`${sym}_D`).layout).toBeUndefined()
    // records looked at: the six series, never a chunk record
    expect(log.reduce((a, r) => a + r.examined, 0)).toBe(6)
    // a small `maxKeys` bounds a slice
    const one = await MIG.idbMigrateStep({ after: '', maxKeys: 1 })
    expect(one.examined).toBe(1)
    expect(one.done).toBe(false)
    // a second walk migrates nothing
    let again = 0
    after = ''
    for (let i = 0; i < 20; i++) { const r = await MIG.idbMigrateStep({ after, maxKeys: 8 }); again += r.migrated; after = r.after; if (r.done) break }
    expect(again).toBe(0)
  })

  it('MG12 an older tab writes the whole record again: the walk migrates it again', async () => {
    const big = days('2015-01-02', 900)
    seed('AAA_D', big)
    expect((await MIG.idbMigrateStep({ after: '' })).migrated).toBe(1)
    const theirs = days('2015-01-02', 950, 60)
    for (const k of chunkKeysOf('AAA_D')) rows().delete(k)
    seed('AAA_D', theirs)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(theirs)
    expect((await MIG.idbMigrateStep({ after: '' })).migrated).toBe(1)
    expect(rows().get('AAA_D').layout).toBe(3)
    expect((await IDB.idbGet('AAA', 'D')).bars).toEqual(theirs)
  })
})

describe('the migration never races the main writer', () => {
  it('MG13 the commit reads the record again: a write in between is never reverted, even in the same millisecond', async () => {
    const s = days('2015-01-02', 2600)
    // (a) other rows, the SAME savedAt (two writes in one millisecond): a stamp comparison alone would pass
    seed('AAA_D', s)
    const theirs = s.map((b, i) => (i === 2599 ? { ...b, c: b.c + 3, h: b.h + 3 } : b))
    let did = false
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) { did = true; rows().set('AAA_D', { ...rows().get('AAA_D'), bars: theirs }) }
    })
    expect(await MIG.idbMigrateKey('AAA_D')).toBe('conflict')
    fake._onPut(null)
    expect(rows().get('AAA_D').savedAt, 'the same stamp as the record read').toBe(nowMs)
    expect(rows().get('AAA_D').bars, 'their rows stand').toEqual(theirs)
    expect(chunkKeysOf('AAA_D')).toEqual([])
    expect((await IDB.idbGet('AAA', 'D')).bars[2599].c).toBe(theirs[2599].c)
    // one row fewer, the same stamp
    seed('BBB_D', s)
    did = false
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) { did = true; rows().set('BBB_D', { ...rows().get('BBB_D'), bars: s.slice(1) }) }
    })
    expect(await MIG.idbMigrateKey('BBB_D')).toBe('conflict')
    fake._onPut(null)
    expect(rows().get('BBB_D').bars.length).toBe(2599)
    // (b) the same rows, a newer stamp written in between (barsIDB's "same rows, newer provenance" put keeps savedAt):
    // the manifest carries the stamp THAT write left, not the one read before it
    seed('CCC_D', s, { meta: { cacheKey: 'old', historyRev: 1 }, sha: 'old' })
    did = false
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) { did = true; rows().set('CCC_D', { ...rows().get('CCC_D'), meta: { cacheKey: 'new', historyRev: 2 }, sha: 'new' }) }
    })
    expect(await MIG.idbMigrateKey('CCC_D')).toBe('migrated')
    fake._onPut(null)
    expect(rows().get('CCC_D').meta, 'the stamp written in between is the one kept').toEqual({ cacheKey: 'new', historyRev: 2 })
    expect(rows().get('CCC_D').sha).toBe('new')
    expect((await IDB.idbGet('CCC', 'D')).bars).toEqual(s)
    // (c) the pack's daily delta lands in between (a real writer, its own transaction): not reverted
    seed('DDD_D', s)
    const d = { t: '2030-01-02', o: 1, h: 2, l: 0.5, c: 1.5, v: 9 }
    did = false
    let delta = null
    fake._onPut((key) => {
      if (!did && String(key).includes('#')) { did = true; delta = IDB.idbApplyDelta([{ sym: 'DDD', tf: 'D', bars: [d] }]) }
    })
    const res = await MIG.idbMigrateKey('DDD_D')
    fake._onPut(null)
    expect((await delta).updated).toBe(1)
    expect(res, 'the delta changed the record: the migration wrote nothing').toBe('conflict')
    const got = await IDB.idbGet('DDD', 'D')
    expect(got.bars.length).toBe(2601)
    expect(got.bars[2600]).toEqual(d)
  })

  it('MG14 shouldStop: the migration drops what it staged and changes nothing; the slice stays on the key', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    // asked before every staged chunk and before the commit: stop after N asks, for every N up to the commit
    let total = 0
    expect(await MIG.idbMigrateKey('AAA_D', { shouldStop: () => { total++; return false } })).toBe('migrated')
    expect(total, 'asked before each chunk and before the commit').toBe(rows().get('AAA_D').chunks.length + 1)
    for (let stopAt = 1; stopAt <= total; stopAt++) {
      for (const k of chunkKeysOf('AAA_D')) rows().delete(k)
      seed('AAA_D', s)
      let asks = 0
      const putsBefore = fake._puts()
      expect(await MIG.idbMigrateKey('AAA_D', { shouldStop: () => ++asks >= stopAt }), `stop at ask ${stopAt}`).toBe('yield')
      expect(fake._puts() - putsBefore, `stop at ask ${stopAt}: the chunks staged before it`).toBe(stopAt - 1)
      expect(snapshot('AAA_D'), `stop at ask ${stopAt}: the record is untouched`).toBe(old)
      expect(chunkKeysOf('AAA_D'), `stop at ask ${stopAt}: nothing staged is left`).toEqual([])
    }
    // the slice: yielded, not done, and it has not moved past the key
    let asks = 0
    const r = await MIG.idbMigrateStep({ after: '', maxKeys: 8, shouldStop: () => ++asks >= 3 })
    expect(r).toMatchObject({ yielded: true, migrated: 0, done: false, after: '' })
    expect(r.stop).toBeUndefined()
    // a slice asked to stop before it looks at anything reads no record
    const getsBefore = fake._gets()
    expect(await MIG.idbMigrateStep({ after: '', shouldStop: () => true })).toMatchObject({ yielded: true, examined: 0, after: '' })
    expect(fake._gets() - getsBefore).toBe(0)
    // CONTROL: not stopped, the same slice migrates it
    expect((await MIG.idbMigrateStep({ after: '', maxKeys: 8 })).migrated).toBe(1)
  })

  it('MG15 a schema upgrade elsewhere ends the walk: stop, and nothing written after it', async () => {
    const s = days('2015-01-02', 2600)
    seed('AAA_D', s)
    const old = snapshot('AAA_D')
    let did = false
    fake._onPut((key) => {
      // while the first chunk is staged another connection asks for an upgrade
      if (!did && String(key).includes('#')) { did = true; fake._fireVersionChange() }
    })
    const r = await MIG.idbMigrateStep({ after: '', maxKeys: 8 })
    fake._onPut(null)
    expect(did).toBe(true)
    expect(r.stop, 'the walk must end').toBe(true)
    expect(r.migrated).toBe(0)
    expect(r.after, 'it did not move past the key').toBe('')
    expect(fake._connections().every((c) => c._closed), 'this connection was closed for the upgrade').toBe(true)
    expect(snapshot('AAA_D'), 'the record is untouched').toBe(old)
    expect(chunkKeysOf('AAA_D').length, 'at most the one chunk whose put was already under way').toBeLessThanOrEqual(1)
    expect((await IDB.idbGet('AAA', 'D')).bars, 'and it is still served, whole').toEqual(s)
    // a blocked open: stop
    vi.resetModules()
    globalThis.indexedDB = { open: () => { const req = {}; Promise.resolve().then(() => req.onblocked?.()); return req } }
    const M2 = await import('./barsIDBMigrate')
    expect(await M2.idbMigrateStep({ after: '' })).toMatchObject({ error: true, stop: true })
    // CONTROL: an open that merely fails is an error the walk may retry, not a stop
    vi.resetModules()
    globalThis.indexedDB = { open: () => { const req = {}; Promise.resolve().then(() => req.onerror?.({ target: { error: new Error('nope') } })); return req } }
    const M3 = await import('./barsIDBMigrate')
    const r3 = await M3.idbMigrateStep({ after: '' })
    expect(r3.error).toBe(true)
    expect(r3.stop).toBeUndefined()
  })

  it('MG16 the migration touches the store only through barsIDB, and writes no record shape of its own', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
    const read = (f) => strip(fs.readFileSync(path.resolve(here, f), 'utf8'))
    const RAW = [/\.transaction\s*\(/, /\.objectStore\s*\(/, /\bindexedDB\b/, /\bIDBKeyRange\b/, /\.put\s*\(/, /\.delete\s*\(/, /\.getAllKeys\s*\(/]
    const SHAPE = [/\blayout\s*:/, /\bwseq\b/, /\bchunks\s*:/, /\bsavedAt\s*:/]
    const mig = read('barsIDBMigrate.js')
    expect(mig.length).toBeGreaterThan(1500)
    for (const re of [...RAW, ...SHAPE]) expect(re.test(mig), `barsIDBMigrate.js: ${re}`).toBe(false)
    // its only way to the store: the internals barsIDB hands it
    const imports = [...mig.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((m) => m[1]).sort()
    expect(imports).toEqual(['./barsIDB', './barsIDBChunks'])
    expect(/_migrateInternals as I\b/.test(mig)).toBe(true)
    // CONTROL: the same search finds every one of them in the store's own module
    const idb = read('barsIDB.js')
    for (const re of [...RAW, ...SHAPE]) expect(re.test(idb), `control, barsIDB.js: ${re}`).toBe(true)
    // and the stripper leaves code alone: a comment-only mention is not found, a real one is
    expect(strip('// x.transaction(\nconst a = 1 /* .put( */\n')).not.toMatch(/transaction|put/)
    expect(strip("const u = 'http://x'; db.transaction(S)\n")).toMatch(/\.transaction\(/)
  })
})
