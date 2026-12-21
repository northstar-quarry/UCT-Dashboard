import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock the IDB import so the hot-pack ingest can be asserted without a real
// IndexedDB. vi.hoisted lets the mock factory (hoisted to top) reference the spies.
const { idbImportPack, idbApplyDelta, idbCountPresent, idbHeldOf, sample } = vi.hoisted(() => ({
  idbImportPack: vi.fn(), idbApplyDelta: vi.fn(), idbCountPresent: vi.fn(async (keys) => keys.length),
  idbHeldOf: vi.fn(async (entries) => entries),
  sample: { syms: Array.from({ length: 64 }, (_, i) => `T${String(i).padStart(2, '0')}`) },
}))
vi.mock('../utils/barsIDB', () => ({ idbImportPack, idbApplyDelta, idbCountPresent, idbHeldOf }))
// the universe's busiest tickers: the presence probe's sample (64 of them unless a test says otherwise)
vi.mock('./tickerUniverse', () => ({ cachedUniverseSample: (n) => sample.syms.slice(0, n) }))
let light = false
vi.mock('./lightPacks', () => ({ packsSkipped: () => light }))

import { _presenceSample, __packConfigsForTests, decodeShardPayload, _shardIdx, _ingestHotPack, _ingestFull, _packDataPresent, _oneWindowAtATime, _run, packLock, LAYOUT_STAMP_KEY, afterFirstChartPaint, markFirstChartPaint, __resetFirstChartPaint, FIRST_CHART_PAINT_EVENT, DELTA_PROGRESS_KEY, DELTA_PROGRESS_LAYOUT } from './barsPackClient'
import fs from 'node:fs'
import path from 'node:path'

const HOT_CFG = { base: '/api/barspack', hotVersionKey: 'barspack.hotVersion', ingestBatchSize: 60, ingestYield: true }

// Minimal fetch stub: manifest → given object; /{v}/hot → given shard payload.
function stubFetch({ manifest, hotShard }) {
  return vi.fn(async (url) => {
    if (url.endsWith('/manifest')) return { ok: true, json: async () => manifest }
    if (url.endsWith('/hot')) return { ok: true, json: async () => hotShard }
    return { ok: false, json: async () => ({}) }
  })
}

// The decode must round-trip the SERVER columnar encoding back to the exact
// [{t,o,h,l,c,v}] rows idbImportPack stores. This mirrors the Python builder's
// _columnar (tests/test_barspack.py) from the other side.
function columnar(bars) {
  return {
    t: bars.map(b => b.t), o: bars.map(b => b.o), h: bars.map(b => b.h),
    l: bars.map(b => b.l), c: bars.map(b => b.c), v: bars.map(b => b.v),
  }
}

describe('decodeShardPayload', () => {
  it('reconstructs rows byte-identical to the source bars', () => {
    const aaplD = [
      { t: '2026-08-12', o: 1.1, h: 2.2, l: 0.9, c: 1.8, v: 1000 },
      { t: '2026-08-13', o: 1.8, h: 2.4, l: 1.5, c: 2.0, v: 2000 },
    ]
    const aaplW = [{ t: '2026-08-14', o: 1.1, h: 2.4, l: 0.9, c: 2.0, v: 3000 }]
    const obj = { format: 1, tickers: { AAPL: { D: columnar(aaplD), W: columnar(aaplW) } } }

    const entries = decodeShardPayload(obj)
    expect(entries).toContainEqual({ sym: 'AAPL', tf: 'D', bars: aaplD })
    expect(entries).toContainEqual({ sym: 'AAPL', tf: 'W', bars: aaplW })
    expect(entries).toHaveLength(2)  // no M entry emitted when absent
  })

  it('is defensive against missing/empty structures', () => {
    expect(decodeShardPayload(null)).toEqual([])
    expect(decodeShardPayload({})).toEqual([])
    expect(decodeShardPayload({ tickers: { X: null } })).toEqual([])
    expect(decodeShardPayload({ tickers: { X: { D: { t: [] } } } })).toEqual([])
  })

  it('_shardIdx prefers idx but falls back to parsing the name', () => {
    expect(_shardIdx({ idx: 3, name: 'barspack/2026-08-14/003.json.gz' })).toBe(3)
    expect(_shardIdx({ idx: '5' })).toBe(5)
    // pre-idx manifest: derive from the R2 name (the 2026-08-14 ingest bug)
    expect(_shardIdx({ name: 'barspack/2026-08-14/007.json.gz' })).toBe(7)
    expect(_shardIdx({ name: 'garbage' })).toBeNaN()
    expect(_shardIdx({})).toBeNaN()
  })

  it('emits D, W, M independently per ticker', () => {
    const one = [{ t: '2026-08-13', o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const obj = { tickers: { M1: { M: columnar(one) }, D1: { D: columnar(one) } } }
    const entries = decodeShardPayload(obj)
    expect(entries.map(e => `${e.sym}:${e.tf}`).sort()).toEqual(['D1:D', 'M1:M'])
  })
})

describe('_ingestHotPack (server hot shard)', () => {
  const cols = t => ({ t: [t], o: [1], h: [1], l: [1], c: [1], v: [1] })
  const manifest = { version: '2026-08-21', hot: { name: 'barspack/2026-08-21/hot.json.gz' } }
  const hotShard = { format: 1, tickers: { SPY: { D: cols('2026-08-21') } } }

  beforeEach(() => {
    idbImportPack.mockClear().mockResolvedValue({ aborted: false })
    try { localStorage.clear() } catch { /* ignore */ }
  })

  it('ingests the hot shard and stamps hotVersion on first visit', async () => {
    globalThis.fetch = stubFetch({ manifest, hotShard })
    await _ingestHotPack(HOT_CFG)
    expect(idbImportPack).toHaveBeenCalledTimes(1)
    const entries = idbImportPack.mock.calls[0][0]
    expect(entries).toContainEqual({ sym: 'SPY', tf: 'D', bars: [{ t: '2026-08-21', o: 1, h: 1, l: 1, c: 1, v: 1 }] })
    expect(localStorage.getItem('barspack.hotVersion')).toBe('2026-08-21')
  })

  it('is a NO-OP when this version is already stamped', async () => {
    localStorage.setItem('barspack.hotVersion', '2026-08-21')
    globalThis.fetch = stubFetch({ manifest, hotShard })
    await _ingestHotPack(HOT_CFG)
    expect(idbImportPack).not.toHaveBeenCalled()
  })

  it('does nothing (no throw) when the manifest carries no hot shard', async () => {
    globalThis.fetch = stubFetch({ manifest: { version: '2026-08-21' }, hotShard })
    await _ingestHotPack(HOT_CFG)
    expect(idbImportPack).not.toHaveBeenCalled()
    expect(localStorage.getItem('barspack.hotVersion')).toBeNull()
  })

  it('does NOT stamp when the hot shard download fails (404 / offline), so it retries next load', async () => {
    globalThis.fetch = vi.fn(async (url) => (url.endsWith('/manifest') ? { ok: true, json: async () => manifest } : { ok: false, json: async () => ({}) }))
    await _ingestHotPack(HOT_CFG)
    expect(idbImportPack).not.toHaveBeenCalled()
    expect(localStorage.getItem('barspack.hotVersion')).toBeNull()
  })

  it('does NOT stamp when the ingest aborts (quota) so it retries next load', async () => {
    idbImportPack.mockResolvedValue({ aborted: true })
    globalThis.fetch = stubFetch({ manifest, hotShard })
    await _ingestHotPack(HOT_CFG)
    expect(idbImportPack).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem('barspack.hotVersion')).toBeNull()
  })
})

const FULL_CFG = { base: '/api/barspack', ingestBatchSize: 60, ingestYield: true }
const okShard = { format: 1, tickers: { AAPL: { D: columnar([{ t: '2026-09-02', o: 1, h: 2, l: 1, c: 1.5, v: 10 }]) } } }

describe('_ingestFull — never reports false success (the dead-stamp bug)', () => {
  beforeEach(() => { idbImportPack.mockReset() })

  it('returns FALSE when every shard download fails, so the version is NOT stamped', async () => {
    // The bug: shard 404s (a deploy window, offline) were skipped silently and the
    // run still returned success → version stamped over an empty store → cold forever.
    globalThis.fetch = vi.fn(async () => ({ ok: false, json: async () => ({}) }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }, { idx: 1 }])
    expect(ok).toBe(false)
    expect(idbImportPack).not.toHaveBeenCalled()
  })

  it('returns FALSE when a shard comes back empty (also a fetch failure, [] on !ok)', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ tickers: {} }) }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }])
    expect(ok).toBe(false)
  })

  it('returns TRUE only when shards download AND import rows', async () => {
    idbImportPack.mockResolvedValue({ written: 300, skipped: 0, aborted: false })
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => okShard }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }])
    expect(ok).toBe(true)
    expect(idbImportPack).toHaveBeenCalled()
  })

  it('returns FALSE when one shard 404s even though another imported rows', async () => {
    idbImportPack.mockResolvedValue({ written: 300, skipped: 0, aborted: false })
    globalThis.fetch = vi.fn(async (url) => (url.endsWith('/1') ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => okShard }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }, { idx: 1 }])
    expect(ok).toBe(false)
  })

  it('returns FALSE when one shard\'s import throws even though another imported rows', async () => {
    idbImportPack.mockResolvedValueOnce({ written: 300, skipped: 0, aborted: false }).mockRejectedValueOnce(new Error('tx'))
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => okShard }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }, { idx: 1 }])
    expect(ok).toBe(false)
  })

  it('returns FALSE on a quota abort even though data downloaded', async () => {
    idbImportPack.mockResolvedValue({ written: 0, skipped: 0, aborted: true })
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => okShard }))
    const ok = await _ingestFull(FULL_CFG, '2026-09-02', [{ idx: 0 }])
    expect(ok).toBe(false)
  })
})

describe('the pack fetches SEND the session cookie (the routes have been gated since 2026-09-13)', () => {
  // ⚰️ 2026-09-13 put every /api/barspack route behind require_bars_access; this
  // client kept `credentials: 'omit'` (a cacheability choice from 2026-08-14), so
  // every browser got 401, the !r.ok guards swallowed it, and the pack was dead
  // for eleven days with no visible symptom. Found by a post-deploy smoke's
  // console lines on 2026-09-24. Reverting ANY site to 'omit' must fail here.
  const manifest = { version: '2026-09-24', hot: { name: 'hot' }, ticker_count: 1 }
  const hotShard = { format: 1, tickers: { SPY: { D: columnar([{ t: '2026-09-24', o: 1, h: 1, l: 1, c: 1, v: 1 }]) } } }

  function recordingFetch(reply) {
    return vi.fn(async (url, init) => ({ ok: true, json: async () => reply(url), _init: init }))
  }

  beforeEach(() => {
    idbImportPack.mockReset().mockResolvedValue({ written: 1, skipped: 0, aborted: false })
    try { localStorage.clear() } catch { /* ignore */ }
  })

  it('_ingestHotPack: the manifest and the hot shard both go out with credentials same-origin', async () => {
    const fetchSpy = recordingFetch((url) => (url.endsWith('/manifest') ? manifest : hotShard))
    globalThis.fetch = fetchSpy
    await _ingestHotPack(HOT_CFG)
    expect(fetchSpy.mock.calls.length).toBeGreaterThanOrEqual(2)   // control: the path actually ran
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(init?.credentials, `fetch(${url}) must send the session cookie`).toBe('same-origin')
    }
  })

  it('_ingestFull: every shard request goes out with credentials same-origin', async () => {
    const fetchSpy = recordingFetch(() => okShard)
    globalThis.fetch = fetchSpy
    const ok = await _ingestFull(FULL_CFG, '2026-09-24', [{ idx: 0 }, { idx: 1 }])
    expect(ok).toBe(true)
    expect(fetchSpy.mock.calls.length).toBe(2)
    for (const [url, init] of fetchSpy.mock.calls) {
      expect(init?.credentials, `fetch(${url}) must send the session cookie`).toBe('same-origin')
    }
  })
})

describe('a delta left halfway resumes where it stopped (2026-11-14)', () => {
  // The delta now writes in small yielding batches (~300 series/s); the version stamp lands only
  // when it completes, so a short visit used to re-apply the whole delta on every load.
  const D_CFG = { ...FULL_CFG, versionKey: 'barspack.dtest.version', seedKey: 'barspack.dtest.seed' }
  const manifest = { version: '2026-11-14', shards: [{ idx: 0 }], delta: true }
  const tick = (i) => `T${String(i).padStart(3, '0')}`
  const deltaPayload = { format: 1, tickers: Object.fromEntries(Array.from({ length: 40 }, (_, i) =>
    [tick(i), { D: columnar([{ t: '2026-11-14', o: 1, h: 2, l: 1, c: 1.5, v: 10 }]) }])) }
  const firstSym = (call) => call[0][0].sym
  let applyCalls

  beforeEach(() => {
    localStorage.setItem(D_CFG.versionKey, '2026-11-13')
    localStorage.removeItem(D_CFG.seedKey)
    localStorage.removeItem(DELTA_PROGRESS_KEY)
    localStorage.removeItem(LAYOUT_STAMP_KEY)
    idbApplyDelta.mockReset()
    idbImportPack.mockReset()
    applyCalls = []
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest')
      ? { ok: true, json: async () => manifest }
      : String(url).endsWith('/delta') ? { ok: true, json: async () => deltaPayload } : { ok: false, json: async () => ({}) }))
  })
  afterEach(() => { localStorage.removeItem(DELTA_PROGRESS_KEY); localStorage.removeItem(D_CFG.versionKey) })

  /** idbApplyDelta that commits `commit` entries in batches of 10, then aborts (or finishes). */
  const applying = (commit) => idbApplyDelta.mockImplementation(async (entries, opts) => {
    applyCalls.push([entries, opts])
    for (let n = 10; n <= Math.min(commit, entries.length); n += 10) opts.onBatch(n)
    return { updated: Math.min(commit, entries.length), skipped: 0, aborted: commit < entries.length }
  })

  it('a page left mid-delta keeps how far it got, and does not stamp the version', async () => {
    applying(20)
    await _run(D_CFG)
    expect(idbImportPack).not.toHaveBeenCalled()                         // it was a delta, not a full ingest
    expect(applyCalls).toHaveLength(1)
    expect(localStorage.getItem(D_CFG.versionKey)).toBe('2026-11-13')
    const all = JSON.parse(localStorage.getItem(DELTA_PROGRESS_KEY))
    expect(all[D_CFG.versionKey]).toEqual({ layout: DELTA_PROGRESS_LAYOUT, v: '2026-11-14', len: applyCalls[0][0].length, n: 20 })
  })

  it('the next run of the same delta starts after the entries already done, then stamps and forgets', async () => {
    applying(20)
    await _run(D_CFG)
    const full = applyCalls[0][0]
    applying(1000)
    await _run(D_CFG)
    expect(applyCalls).toHaveLength(2)
    expect(applyCalls[1][0]).toHaveLength(full.length - 20)
    expect(firstSym(applyCalls[1])).toBe(full[20].sym)
    expect(localStorage.getItem(D_CFG.versionKey)).toBe('2026-11-14')
    expect(localStorage.getItem(DELTA_PROGRESS_KEY)).toBeNull()
  })

  it('progress kept across two interruptions adds up', async () => {
    applying(20); await _run(D_CFG)
    applying(10); await _run(D_CFG)
    expect(JSON.parse(localStorage.getItem(DELTA_PROGRESS_KEY))[D_CFG.versionKey].n).toBe(30)
    applying(1000); await _run(D_CFG)
    expect(firstSym(applyCalls[2])).toBe(applyCalls[0][0][30].sym)
  })

  it.each([
    ['another version', (p) => ({ ...p, v: '2026-11-13' })],
    ['another length', (p) => ({ ...p, len: p.len + 1 })],
    ['a count past the end', (p) => ({ ...p, n: p.len })],
    ['a count that is not a whole number', (p) => ({ ...p, n: 12.5 })],
    // ⛔ (review of #3740, F1) progress an older build's tab recorded (it skipped layout 3 records), and another layout's
    ['a record with no layout (code from before layout 3)', ({ layout: _l, ...p }) => p],
    ['another layout', (p) => ({ ...p, layout: DELTA_PROGRESS_LAYOUT - 1 })],
  ])('progress for %s is ignored: the delta starts at the first entry', async (_label, bend) => {
    applying(20)
    await _run(D_CFG)
    const all = JSON.parse(localStorage.getItem(DELTA_PROGRESS_KEY))
    all[D_CFG.versionKey] = bend(all[D_CFG.versionKey])
    localStorage.setItem(DELTA_PROGRESS_KEY, JSON.stringify(all))
    applying(1000)
    await _run(D_CFG)
    expect(applyCalls[1][0]).toHaveLength(applyCalls[0][0].length)
  })

  it('F1 an older build left the delta halfway (its batches skipped layout 3 records): this code applies it from the first entry and only then stamps', async () => {
    // the older tab: version V's delta, 20 of 40 entries committed in ITS record shape (no layout), then the page closed
    const len = Object.keys(deltaPayload.tickers).length   // (one D entry per ticker)
    localStorage.setItem(DELTA_PROGRESS_KEY, JSON.stringify({ [D_CFG.versionKey]: { v: manifest.version, len, n: 20 } }))
    applying(1000)
    await _run(D_CFG)
    expect(applyCalls).toHaveLength(1)
    expect(applyCalls[0][0], 'every entry, the first 20 included').toHaveLength(len)
    expect(firstSym(applyCalls[0])).toBe(tick(0))
    expect(localStorage.getItem(D_CFG.versionKey)).toBe(manifest.version)
    expect(localStorage.getItem(DELTA_PROGRESS_KEY)).toBeNull()
    // CONTROL: the same record written by THIS code (it names the layout) is resumed after its 20
    localStorage.setItem(D_CFG.versionKey, '2026-11-13')
    localStorage.setItem(DELTA_PROGRESS_KEY, JSON.stringify({ [D_CFG.versionKey]: { layout: DELTA_PROGRESS_LAYOUT, v: manifest.version, len, n: 20 } }))
    await _run(D_CFG)
    expect(applyCalls).toHaveLength(2)
    expect(applyCalls[1][0]).toHaveLength(len - 20)
    expect(firstSym(applyCalls[1])).toBe(tick(20))
  })

  it("unreadable progress is ignored, and another pack's progress is kept", async () => {
    localStorage.setItem(DELTA_PROGRESS_KEY, '{not json')
    applying(1000)
    await _run(D_CFG)
    expect(applyCalls[0][0]).toHaveLength(40)
    localStorage.setItem(D_CFG.versionKey, '2026-11-13')
    localStorage.setItem(DELTA_PROGRESS_KEY, JSON.stringify({ 'other.version': { v: 'x', len: 5, n: 2 } }))
    applying(20)
    await _run(D_CFG)
    const all = JSON.parse(localStorage.getItem(DELTA_PROGRESS_KEY))
    expect(all['other.version']).toEqual({ v: 'x', len: 5, n: 2 })
    expect(all[D_CFG.versionKey].n).toBe(20)
    applying(1000)
    await _run(D_CFG)
    expect(JSON.parse(localStorage.getItem(DELTA_PROGRESS_KEY))).toEqual({ 'other.version': { v: 'x', len: 5, n: 2 } })
  })
})

describe('an older tab stamped the version after a delta that skipped chunked records (2026-12-02)', () => {
  // The version stamp is one localStorage key for every tab. A tab running the code from before chunked D records
  // applies the delta (skipping them) and stamps it; this tab must not read that as "already current".
  const S_CFG = { ...FULL_CFG, versionKey: 'barspack.skew.version', seedKey: 'barspack.skew.seed' }
  const manifestAt = (version) => ({ version, shards: [{ idx: 0 }], delta: true })
  const deltaPayload = { format: 1, tickers: { AAA: { D: columnar([{ t: '2026-12-02', o: 1, h: 2, l: 1, c: 1.5, v: 10 }]) } } }
  let version
  const stamps = () => JSON.parse(localStorage.getItem(LAYOUT_STAMP_KEY) || '{}')
  beforeEach(() => {
    localStorage.removeItem(LAYOUT_STAMP_KEY)
    localStorage.removeItem(S_CFG.seedKey)
    localStorage.removeItem(DELTA_PROGRESS_KEY)
    idbApplyDelta.mockReset()
    idbImportPack.mockReset()
    idbCountPresent.mockReset(); idbCountPresent.mockImplementation(async (keys) => keys.length)
    idbApplyDelta.mockImplementation(async (entries) => ({ updated: entries.length, skipped: 0, aborted: false }))
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest')
      ? { ok: true, json: async () => manifestAt(version) }
      : String(url).endsWith('/delta') ? { ok: true, json: async () => deltaPayload } : { ok: false, json: async () => ({}) }))
  })
  afterEach(() => { localStorage.removeItem(LAYOUT_STAMP_KEY); localStorage.removeItem(S_CFG.versionKey) })

  it('a delta is applied joined only: never onto a copy across days neither holds', async () => {
    version = '2026-12-02'
    localStorage.setItem(S_CFG.versionKey, '2026-12-01')
    await _run(S_CFG)
    expect(idbApplyDelta.mock.calls[0][1]).toMatchObject({ joinOnly: true })
  })

  it('this code stamps its own marker when it finishes a delta', async () => {
    version = '2026-12-02'
    localStorage.setItem(S_CFG.versionKey, '2026-12-01')
    await _run(S_CFG)
    expect(idbApplyDelta).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(S_CFG.versionKey)).toBe('2026-12-02')
    expect(stamps()[S_CFG.versionKey]).toBe('2026-12-02')
    // and a second run is "already current"
    await _run(S_CFG)
    expect(idbApplyDelta).toHaveBeenCalledTimes(1)
  })

  it('the shared stamp moved by an older tab is not "already current": the delta is applied again here', async () => {
    version = '2026-12-01'
    localStorage.setItem(S_CFG.versionKey, '2026-11-30')
    await _run(S_CFG)                                              // this tab, yesterday
    expect(stamps()[S_CFG.versionKey]).toBe('2026-12-01')
    idbApplyDelta.mockClear()
    // today an older tab applied the delta (skipping chunked records) and stamped the shared key
    version = '2026-12-02'
    localStorage.setItem(S_CFG.versionKey, '2026-12-02')
    globalThis.fetch.mockClear()
    await _run(S_CFG)
    expect(idbImportPack, 'a delta, not a full ingest').not.toHaveBeenCalled()
    expect(idbApplyDelta, 'the delta is applied by this code too').toHaveBeenCalledTimes(1)
    expect(String(globalThis.fetch.mock.calls.map((c) => c[0]).find((u) => String(u).endsWith('/delta')))).toContain('/2026-12-02/delta')
    expect(stamps()[S_CFG.versionKey]).toBe('2026-12-02')
    // CONTROL: now both stamps agree, and nothing is applied
    idbApplyDelta.mockClear()
    await _run(S_CFG)
    expect(idbApplyDelta).not.toHaveBeenCalled()
    // a stamp of ours AHEAD of the shared one (the shared one was set back) vouches for nothing: the shared one is used
    localStorage.setItem(S_CFG.versionKey, '2026-12-01')
    await _run(S_CFG)
    expect(idbApplyDelta).toHaveBeenCalledTimes(1)
  })

  it('the first run of this code on a browser already current starts its marker there, and applies nothing', async () => {
    version = '2026-12-02'
    localStorage.setItem(S_CFG.versionKey, '2026-12-02')
    await _run(S_CFG)
    expect(idbApplyDelta).not.toHaveBeenCalled()
    expect(idbImportPack).not.toHaveBeenCalled()
    expect(stamps()[S_CFG.versionKey]).toBe('2026-12-02')
  })

  it("a delta that did not finish moves neither stamp; another pack's marker is kept; an unreadable marker is ignored", async () => {
    version = '2026-12-02'
    localStorage.setItem(S_CFG.versionKey, '2026-12-01')
    localStorage.setItem(LAYOUT_STAMP_KEY, JSON.stringify({ 'other.pack': '2026-11-20', [S_CFG.versionKey]: '2026-12-01' }))
    idbApplyDelta.mockImplementation(async () => ({ updated: 0, skipped: 0, aborted: true }))
    await _run(S_CFG)
    expect(localStorage.getItem(S_CFG.versionKey)).toBe('2026-12-01')
    expect(stamps()).toEqual({ 'other.pack': '2026-11-20', [S_CFG.versionKey]: '2026-12-01' })
    localStorage.setItem(LAYOUT_STAMP_KEY, '{not json')
    idbApplyDelta.mockImplementation(async (entries) => ({ updated: entries.length, skipped: 0, aborted: false }))
    await _run(S_CFG)
    expect(localStorage.getItem(S_CFG.versionKey)).toBe('2026-12-02')
    expect(stamps()[S_CFG.versionKey]).toBe('2026-12-02')
  })
})

describe('a light browser (lib/lightPacks.js): the nightly delta, never the shards', () => {
  const L_CFG = { ...FULL_CFG, versionKey: 'barspack.light.version', seedKey: 'barspack.light.seed', light: true }
  const manifest = { version: '2026-12-09', seed: 'abc', ticker_count: 13000, shards: [{ idx: 0 }, { idx: 1 }], delta: { name: 'd' } }
  const asked = () => globalThis.fetch.mock.calls.map((c) => String(c[0]))
  beforeEach(() => {
    for (const k of [L_CFG.versionKey, L_CFG.seedKey, LAYOUT_STAMP_KEY, DELTA_PROGRESS_KEY]) localStorage.removeItem(k)
    idbApplyDelta.mockReset(); idbApplyDelta.mockResolvedValue({ updated: 1, skipped: 0, aborted: false })
    idbImportPack.mockReset(); idbImportPack.mockResolvedValue({ written: 1, skipped: 0, aborted: false })
    idbCountPresent.mockReset(); idbCountPresent.mockImplementation(async (keys) => keys.length)
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest')
      ? { ok: true, json: async () => manifest }
      : { ok: true, json: async () => okShard }))
  })
  afterEach(() => { light = false; localStorage.removeItem('barspack.lightVersion'); localStorage.removeItem('barspack.lightSeed'); for (const p of ['barspack', 'breadthpack', 'intradaypack']) { localStorage.removeItem(`${p}.version`); localStorage.removeItem(`${p}.seed`) } })

  it('a first visit takes the delta, joined only, and stamps; the next load takes nothing', async () => {
    await _run(L_CFG)
    expect(asked()).toEqual(['/api/barspack/manifest', '/api/barspack/2026-12-09/delta'])
    expect(idbImportPack).not.toHaveBeenCalled()
    expect(idbApplyDelta.mock.calls[0][1]).toMatchObject({ joinOnly: true })
    expect(localStorage.getItem(L_CFG.versionKey)).toBe('2026-12-09')
    globalThis.fetch.mockClear()
    await _run(L_CFG)
    expect(asked()).toEqual(['/api/barspack/manifest'])
  })

  it('a ticker set that changed, or a stamp weeks old, is still the delta', async () => {
    localStorage.setItem(L_CFG.versionKey, '2026-10-01')
    localStorage.setItem(L_CFG.seedKey, 'old')
    await _run(L_CFG)
    expect(asked().at(-1)).toBe('/api/barspack/2026-12-09/delta')
    expect(idbImportPack).not.toHaveBeenCalled()
  })

  it('CONTROL: any other pack is downloaded whole', async () => {
    await _run({ ...L_CFG, light: undefined, presenceSuffix: '_D' })
    expect(asked().filter((u) => /\/[01]$/.test(u))).toHaveLength(2)
    expect(idbApplyDelta).not.toHaveBeenCalled()
  })

  // the rule reads the connection on every load: a browser may be light once and not the next time
  it('a light load leaves the full pack\'s stamp alone: weeks behind, the next full load still downloads it', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    try {
      localStorage.setItem('barspack.version', '2026-11-10')
      localStorage.setItem('barspack.seed', 'abc')
      idbCountPresent.mockImplementation(async (keys) => keys.length)   // (its weeks-old copies are all still there)
      for (const on of [true, false]) {
        light = on
        vi.resetModules()
        globalThis.fetch.mockClear()
        const m = await import('./barsPackClient')
        m.initBarsPack()
        m.markFirstChartPaint()
        await vi.advanceTimersByTimeAsync(20_000)
        if (on) {
          expect(localStorage.getItem('barspack.lightVersion')).toBe('2026-12-09')
          expect(localStorage.getItem('barspack.version')).toBe('2026-11-10')
        }
        expect(asked().some((u) => /\/api\/barspack\/2026-12-09\/\d+$/.test(u)), on ? 'light' : 'full').toBe(!on)
      }
    } finally { vi.useRealTimers() }
  })

  // initBarsPack runs once per page, so each case is a page of its own
  it.each([[true, false], [false, true]])('initBarsPack, light %s: the intraday pack asked for is %s; the D/W/M manifest and the breadth pack always are', async (on, intraday) => {
    vi.resetModules()
    light = on
    vi.useFakeTimers()
    try {
      const m = await import('./barsPackClient')
      m.initBarsPack()
      m.markFirstChartPaint()
      await vi.advanceTimersByTimeAsync(20_000)
      const manifests = asked().filter((u) => u.endsWith('/manifest'))
      expect(manifests).toContain('/api/barspack/manifest')
      expect(manifests).toContain('/api/breadthpack/manifest')
      expect(manifests.includes('/api/intradaypack/manifest')).toBe(intraday)
      expect(asked().some((u) => /\/api\/barspack\/2026-12-09\/\d+$/.test(u)), 'a D/W/M shard').toBe(!on)
    } finally { vi.useRealTimers() }
  })
})

describe('_packDataPresent — verify the pre-seed before trusting the stamp (asked by name: a sample of presence keys)', () => {
  const ALL = sample.syms.slice()
  beforeEach(() => { idbCountPresent.mockReset(); sample.syms = ALL.slice() })
  const holding = (n) => async (keys) => Math.min(n, keys.length)

  it('a WHOLE store is present: the stamp is trusted, nothing re-ingests', async () => {
    idbCountPresent.mockImplementation(holding(64))
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(true)
    expect(idbCountPresent.mock.calls[0][0], 'the sample keys, by name').toEqual(ALL.map((s) => `${s}_D`))
  })

  it('a HALF-EVICTED store (fewer than half the sample present) is MISSING: re-ingested', async () => {
    idbCountPresent.mockImplementation(holding(31))
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(false)
    idbCountPresent.mockImplementation(holding(0))
    expect(await _packDataPresent({ presenceSuffix: '_5' }, { ticker_count: 13000 })).toBe(false)
  })

  it('half the sample or more is present (some names a pack never carried)', async () => {
    idbCountPresent.mockImplementation(holding(32))
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(true)
  })

  // (review of #4854, M1) a light browser holds no daily pack: breadth asks for ITS OWN series, never the stock universe
  it("M1 breadth asks for its own series (the manifest's sample): a light browser with breadth and few stocks is present", async () => {
    const BREADTH = { presenceSuffix: '_D', presenceFrom: 'manifest' }
    const series = Array.from({ length: 40 }, (_, i) => `NYSE:B${i}`)
    const held = new Set([...series.map((s) => `${s}_D`), 'T00_D', 'T01_D'])   // breadth whole, two stocks
    idbCountPresent.mockImplementation(async (keys) => keys.filter((k) => held.has(k)).length)
    expect(_presenceSample(BREADTH, { sample: series })).toEqual(series)
    expect(await _packDataPresent(BREADTH, { ticker_count: 300, sample: series })).toBe(true)
    expect(idbCountPresent.mock.calls.at(-1)[0], 'its own series, by name').toEqual(series.map((s) => `${s}_D`))
    // CONTROL: the daily pack on the same browser (two stocks of 64) is missing
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(false)
    // a manifest without a sample: unverified, so present
    expect(await _packDataPresent(BREADTH, { ticker_count: 300 })).toBe(true)
  })

  // (review of #4854) a browser that never opened the symbol search holds no universe: the daily and intraday packs ask for
  // the names their MANIFEST gives, so an evicted store is still found missing and re-ingested
  it('a dashboard-only browser (no universe) with an evicted DAILY store re-ingests: the manifest names the keys', async () => {
    const { PACK_DAILY, PACK_INTRADAY } = __packConfigsForTests()
    sample.syms = []                                               // never opened the search
    idbCountPresent.mockImplementation(async () => 0)              // evicted
    const names = Array.from({ length: 64 }, (_, i) => `S${String(i).padStart(2, '0')}`)
    expect(await _packDataPresent(PACK_DAILY, { ticker_count: 13000, sample: names })).toBe(false)
    expect(idbCountPresent.mock.calls.at(-1)[0]).toEqual(names.map((n) => `${n}_D`))
    expect(await _packDataPresent(PACK_INTRADAY, { ticker_count: 13000, sample: names })).toBe(false)
    expect(idbCountPresent.mock.calls.at(-1)[0]).toEqual(names.map((n) => `${n}_5`))
    // ...and through the pack's own run: stamped current, evicted, so every shard is downloaded again
    const version = '2026-12-11'
    localStorage.setItem(PACK_DAILY.versionKey, version); localStorage.setItem(PACK_DAILY.seedKey, 'seed1')
    localStorage.setItem(LAYOUT_STAMP_KEY, JSON.stringify({ [PACK_DAILY.versionKey]: version }))
    idbImportPack.mockReset(); idbImportPack.mockResolvedValue({ written: 1, skipped: 0, aborted: false })
    const manifest = { version, seed: 'seed1', ticker_count: 13000, sample: names, shards: [{ idx: 0 }, { idx: 1 }], delta: { name: 'd' } }
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest') ? { ok: true, json: async () => manifest } : { ok: true, json: async () => okShard }))
    try {
      await _run(PACK_DAILY)
      const asked = globalThis.fetch.mock.calls.map((c) => String(c[0]))
      expect(asked.filter((u) => /\/api\/barspack\/2026-12-11\/[01]$/.test(u)), 'the evicted pack downloaded again').toHaveLength(2)
      // CONTROL: the same browser with the store whole skips
      idbCountPresent.mockImplementation(async (keys) => keys.length)
      globalThis.fetch.mockClear()
      await _run(PACK_DAILY)
      expect(globalThis.fetch.mock.calls.map((c) => String(c[0]))).toEqual(['/api/barspack/manifest'])
    } finally { for (const k of [PACK_DAILY.versionKey, PACK_DAILY.seedKey, LAYOUT_STAMP_KEY]) localStorage.removeItem(k) }
  })

  it('the asked keys are upper-cased as the store writes them; an older server without a sample falls back (daily) or is unverified (breadth)', async () => {
    const { PACK_DAILY, PACK_BREADTH } = __packConfigsForTests()
    idbCountPresent.mockImplementation(async (keys) => keys.length)
    await _packDataPresent(PACK_DAILY, { ticker_count: 13000, sample: ['brk.b', 'aapl'] })
    expect(idbCountPresent.mock.calls.at(-1)[0]).toEqual(['BRK.B_D', 'AAPL_D'])
    sample.syms = ['QQQ', 'SPY']
    await _packDataPresent(PACK_DAILY, { ticker_count: 13000 })
    expect(idbCountPresent.mock.calls.at(-1)[0], 'no sample: the universe').toEqual(['QQQ_D', 'SPY_D'])
    idbCountPresent.mockClear()
    expect(await _packDataPresent(PACK_BREADTH, { ticker_count: 300 })).toBe(true)
    expect(idbCountPresent, 'breadth: never the stock universe').not.toHaveBeenCalled()
  })

  it('unverified is present (never a needless re-download): no ticker_count, no universe, a failed read', async () => {
    idbCountPresent.mockImplementation(holding(0))
    expect(await _packDataPresent({ presenceSuffix: '_D' }, {})).toBe(true)
    expect(idbCountPresent).not.toHaveBeenCalled()
    sample.syms = []
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(true)
    sample.syms = ALL.slice()
    idbCountPresent.mockRejectedValue(new Error('read failed'))
    expect(await _packDataPresent({ presenceSuffix: '_D' }, { ticker_count: 13000 })).toBe(true)
  })
})

describe('one window at a time per pack (2026-11-10)', () => {
  // Measured: 12 Terminal pop-outs that started together each wrote the whole universe pack into the
  // SAME IndexedDB store at once (~33,000 store reads in 6 s), because the version stamp lands only
  // when an ingest completes. Under a Web Lock the second window waits, re-reads the stamp, and skips.
  const RUN_CFG = { ...FULL_CFG, versionKey: 'barspack.test.version', seedKey: 'barspack.test.seed' }
  const manifest = { version: '2026-11-10', shards: [{ idx: 0 }] } // no ticker_count: presence is trusted
  let hadLocks, savedLocks

  function serialLocks() {
    let chain = Promise.resolve()
    return {
      request: vi.fn((name, cb) => {
        const run = chain.then(() => cb())
        chain = run.catch(() => {})
        return run
      }),
    }
  }
  function setLocks(value) {
    Object.defineProperty(globalThis.navigator, 'locks', { value, configurable: true, writable: true })
  }

  beforeEach(() => {
    hadLocks = 'locks' in globalThis.navigator
    savedLocks = globalThis.navigator.locks
    localStorage.removeItem(RUN_CFG.versionKey)
    localStorage.removeItem(RUN_CFG.seedKey)
    idbImportPack.mockReset()
    idbImportPack.mockResolvedValue({ written: 300, skipped: 0, aborted: false })
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest')
      ? { ok: true, json: async () => manifest }
      : { ok: true, json: async () => okShard }))
  })
  afterEach(() => {
    if (hadLocks) setLocks(savedLocks)
    else delete globalThis.navigator.locks
  })

  it('takes the named Web Lock when the browser has one', async () => {
    const locks = serialLocks()
    setLocks(locks)
    const fn = vi.fn(async () => 'ran')
    expect(await _oneWindowAtATime('uct-barspack:x', fn)).toBe('ran')
    expect(locks.request).toHaveBeenCalledWith('uct-barspack:x', expect.any(Function))
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('runs directly where Web Locks are missing', async () => {
    setLocks(undefined)
    const fn = vi.fn(async () => 'ran')
    expect(await _oneWindowAtATime('uct-barspack:x', fn)).toBe('ran')
  })

  it('a second window that waited on the lock skips the ingest the first one finished', async () => {
    setLocks(serialLocks())
    const window = () => _oneWindowAtATime(packLock(RUN_CFG), () => _run(RUN_CFG)) // initBarsPack's shape
    await Promise.all([window(), window()])
    expect(idbImportPack).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(RUN_CFG.versionKey)).toBe('2026-11-10')
  })

  it('CONTROL: without the lock, two windows that start together both ingest', async () => {
    setLocks(undefined)
    const window = () => _oneWindowAtATime(packLock(RUN_CFG), () => _run(RUN_CFG))
    await Promise.all([window(), window()])
    expect(idbImportPack).toHaveBeenCalledTimes(2)
  })

  it('every pack run in initBarsPack goes through its lock', () => {
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/lib/barsPackClient.js'), 'utf8')
    const body = src.slice(src.indexOf('export function initBarsPack'), src.indexOf('export async function _ingestHotPack'))
    const runs = body.match(/_run\(PACK_[A-Z_]+\)/g) || []
    expect(runs.length).toBeGreaterThanOrEqual(3)
    for (const r of runs) {
      const pack = r.slice(5, -1)
      expect(body, `${r} must be wrapped in _oneWindowAtATime(packLock(${pack}), ...)`).toContain(`_oneWindowAtATime(packLock(${pack}), () => ${r})`)
    }
    expect(body).toContain("_oneWindowAtATime('uct-barspack:hot', () => _ingestHotPack(PACK_DAILY))")
  })
})

describe('the downloader of the packs is not in the first chunk of the page (2026-12-10)', () => {
  it('nothing imports it statically; Layout loads it on demand and starts it', () => {
    const root = path.resolve(globalThis.process.cwd(), 'src')
    const files = fs.readdirSync(root, { recursive: true }).map(String).filter((f) => /\.jsx?$/.test(f) && !/\.test\.jsx?$/.test(f))
    expect(files.length, 'NON-VACUITY').toBeGreaterThan(500)
    const importers = files.filter((f) => /from\s+['"][^'"]*\/barsPackClient(?:\.js)?['"]/.test(fs.readFileSync(path.join(root, f), 'utf8')))
    expect(importers).toEqual([])
    const layout = fs.readFileSync(path.join(root, 'components/Layout.jsx'), 'utf8')
    expect(layout).toContain("import('../lib/barsPackClient').then((m) => m.initBarsPack())")
  })
})

describe('the full pack ingests wait for the first chart (2026-11-10)', () => {
  // Measured: in 20 timed /charts loads, the 5 that ingested pack shards drew first candles in
  // 1.6-3.0 s and the 15 that did not in 0.43-0.9 s. The ingest now starts after the page's first
  // chart, or after a time limit for pages without one.
  beforeEach(() => { __resetFirstChartPaint(); vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); __resetFirstChartPaint() })

  it('holds until the first chart paints', () => {
    const fn = vi.fn()
    afterFirstChartPaint(fn, { maxWaitMs: 15000 })
    vi.advanceTimersByTime(5000)
    expect(fn).not.toHaveBeenCalled()
    markFirstChartPaint()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('starts at the time limit on a page with no chart', () => {
    const fn = vi.fn()
    afterFirstChartPaint(fn, { maxWaitMs: 15000 })
    vi.advanceTimersByTime(14999)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('leaves one buffered performance mark for time-to-first-candles readers, once per page', () => {
    const mark = vi.spyOn(performance, 'mark').mockImplementation(() => undefined)
    markFirstChartPaint()
    markFirstChartPaint()
    expect(mark.mock.calls).toEqual([[FIRST_CHART_PAINT_EVENT]])
    mark.mockRestore()
  })

  it('runs once even when both the paint and the time limit happen', () => {
    const fn = vi.fn()
    afterFirstChartPaint(fn, { maxWaitMs: 1000 })
    markFirstChartPaint()
    vi.advanceTimersByTime(5000)
    window.dispatchEvent(new Event(FIRST_CHART_PAINT_EVENT))
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('runs at once when a chart has already painted on this page', () => {
    markFirstChartPaint()
    const fn = vi.fn()
    afterFirstChartPaint(fn)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('marks the first paint only once per page', () => {
    const seen = vi.fn()
    window.addEventListener(FIRST_CHART_PAINT_EVENT, seen)
    markFirstChartPaint()
    markFirstChartPaint()
    window.removeEventListener(FIRST_CHART_PAINT_EVENT, seen)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('every full pack ingest in initBarsPack waits for the first chart, and StockChart reports it', () => {
    vi.useRealTimers()
    const src = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/lib/barsPackClient.js'), 'utf8')
    const body = src.slice(src.indexOf('export function initBarsPack'), src.indexOf('export async function _ingestHotPack'))
    for (const pack of ['PACK_DAILY', 'PACK_BREADTH', 'PACK_INTRADAY']) {
      expect(body).toContain(`afterFirstChartPaint(() => _whenIdle(() => { Promise.resolve(_oneWindowAtATime(packLock(${pack}), () => _run(${pack})))`)
    }
    const chart = fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/components/StockChart.jsx'), 'utf8')
    // setChartReady(true), then (after any comment lines) markFirstChartPaint().
    expect(chart).toMatch(/setChartReady\(true\)\s*(\/\/[^\n]*\s*)*markFirstChartPaint\(\)/)
  })
})

// App defect P2 (2026-12-20): a LIGHT browser applies the nightly delta to the series it holds, and only those. It held a
// few hundred of ~39,000, and walked all of them in readwrite batches of 25 (~12 minutes in the app's WebKit), so the
// stamp was never written and every launch downloaded the ~14 MB delta again.
describe('the light delta: only the series this browser holds', () => {
  const L_CFG = { base: '/api/barspack', versionKey: 'barspack.lt.version', seedKey: 'barspack.lt.seed', light: true }
  const D = (t) => columnar([{ t, o: 1, h: 2, l: 1, c: 1.5, v: 10 }])
  const delta = { format: 1, tickers: { AAA: { D: D('2026-12-18') }, BBB: { D: D('2026-12-18') }, CCC: { D: D('2026-12-18') } } }
  beforeEach(() => {
    for (const k of [L_CFG.versionKey, L_CFG.seedKey, LAYOUT_STAMP_KEY, DELTA_PROGRESS_KEY]) localStorage.removeItem(k)
    idbApplyDelta.mockReset(); idbHeldOf.mockReset()
    idbApplyDelta.mockImplementation(async (entries) => ({ updated: entries.length, skipped: 0, aborted: false }))
    idbHeldOf.mockImplementation(async (entries) => entries.filter((e) => e.sym === 'BBB'))
    globalThis.fetch = vi.fn(async (url) => (String(url).endsWith('/manifest')
      ? { ok: true, json: async () => ({ version: '2026-12-18', shards: [{ idx: 0 }], delta: true }) }
      : String(url).endsWith('/delta') ? { ok: true, json: async () => delta } : { ok: false, json: async () => ({}) }))
  })
  afterEach(() => { for (const k of [L_CFG.versionKey, LAYOUT_STAMP_KEY]) localStorage.removeItem(k) })

  it('applies the held entries only, stamps the version, and the next launch downloads no delta', async () => {
    await _run(L_CFG)
    expect(idbApplyDelta).toHaveBeenCalledTimes(1)
    expect(idbApplyDelta.mock.calls[0][0].map((e) => e.sym)).toEqual(['BBB'])
    expect(localStorage.getItem(L_CFG.versionKey)).toBe('2026-12-18')
    globalThis.fetch.mockClear()
    await _run(L_CFG)
    expect(globalThis.fetch.mock.calls.map((c) => String(c[0])).some((u) => u.endsWith('/delta'))).toBe(false)
  })

  it('holding none of them: nothing applied, still current', async () => {
    idbHeldOf.mockImplementation(async () => [])
    await _run(L_CFG)
    expect(idbApplyDelta).not.toHaveBeenCalled()
    expect(localStorage.getItem(L_CFG.versionKey)).toBe('2026-12-18')
  })

  it('keys that cannot be read: the whole delta, as before', async () => {
    idbHeldOf.mockImplementation(async () => { throw new Error('blocked') })
    await _run(L_CFG)
    expect(idbApplyDelta.mock.calls[0][0].map((e) => e.sym).sort()).toEqual(['AAA', 'BBB', 'CCC'])
  })

  it('CONTROL: a full browser never filters (its delta keeps the whole universe it holds)', async () => {
    const F_CFG = { ...L_CFG, light: false, versionKey: 'barspack.ft.version', seedKey: 'barspack.ft.seed' }
    localStorage.setItem(F_CFG.versionKey, '2026-12-17')
    await _run(F_CFG)
    expect(idbHeldOf).not.toHaveBeenCalled()
    localStorage.removeItem(F_CFG.versionKey)
  })
})
