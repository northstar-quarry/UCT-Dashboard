// app/src/data/deviceStore/engine.weekMonth.test.js
//
// The engine and the W / M packs (review of #3718):
//   EW1  ingest order: W and M LAST, after every stored timeframe;
//   EW2  a W / M pack without room neither stops the loop nor sets the marker the other downloads read, and is its own
//        record (that pack alone waits);
//   EW3  the split guard on a W / M pack across two sessions, and on a night whose build published no W.
import { describe, it, expect, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createDeviceEngine, NO_ROOM_RETRY_MS, HEADROOM_MARGIN_BYTES } from './engine'
import { memoryIO } from './io'
import { seedPackOf, synthBars } from './testing/fixtures'
import { FILE_TFS, STORED_TFS, PACK_TFS } from './tfs'

const sha = (b) => createHash('sha256').update(b).digest('hex')
const DAY = 86400
const dayUnix = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000
// ET clock (November: EST, UTC-5)
const et = (d, hh, mm = 0) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10), hh + 5, mm)
const ASOF = '2026-11-18'                                    // a Wednesday; its week's Friday is 2026-11-20

const rowsAt = (times, seed = 1) => synthBars(times.length, { seed }).map((r, i) => ({ ...r, t: times[i] }))
const weeks = (last, n) => Array.from({ length: n }, (_, i) => dayUnix(last) - (n - 1 - i) * 7 * DAY)
const months = ['2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'].map(dayUnix)
const days = (last, n) => { const out = []; for (let t = dayUnix(last); out.length < n; t -= DAY) { const wd = new Date(t * 1000).getUTCDay(); if (wd && wd !== 6) out.unshift(t) } return out }
const m5rows = () => synthBars(300, { step: 300, t0: Date.UTC(2026, 10, 18, 20, 55) / 1000 - 299 * 300 })

const packs = (build = 'b1', asof = ASOF) => ({
  D: seedPackOf({ AAA: rowsAt(days(asof, 300), 1) }, { tf: 'D', build, asof }),
  W: seedPackOf({ AAA: rowsAt(weeks('2026-11-20', 40), 2) }, { tf: 'W', build, asof, whole: true }),
  M: seedPackOf({ AAA: rowsAt(months, 3) }, { tf: 'M', build, asof, whole: true }),
  5: seedPackOf({ AAA: m5rows() }, { tf: '5', build, asof }),
})
const manifestOf = (p, build = 'b1', extra = {}) => ({
  v: 1, kind: 'ffseed', build,
  tfs: Object.fromEntries(Object.entries(p).map(([tf, bytes]) => [tf, { url: `${tf}.pack`, bytes: bytes.length, sha256: sha(bytes) }])),
  ...extra,
})
function edgeOf(p) {
  const urls = []
  const fetchFn = vi.fn(async (url) => {
    urls.push(String(url))
    const tf = /([A-Z0-9]+)\.pack$/.exec(String(url))?.[1]
    const bytes = p[tf]
    return bytes ? new Response(bytes, { status: 200 }) : new Response('nope', { status: 404 })
  })
  fetchFn.urls = urls
  return fetchFn
}
const BASE = 'https://x.test/seed/latest.json'
const MB = 1024 * 1024

describe('EW1 ingest order', () => {
  it('the list: every stored timeframe as before, then W and M', () => {
    expect([...FILE_TFS]).toEqual([...STORED_TFS, ...PACK_TFS])
    expect([...FILE_TFS].slice(-2)).toEqual(['W', 'M'])
  })
  it('ingestAll downloads D and the intraday pack BEFORE W and M, and all four are served', async () => {
    const p = packs()
    const edge = edgeOf(p)
    const eng = createDeviceEngine({ now: () => et(ASOF, 18), io: memoryIO(), fetchFn: edge, estimate: async () => null })
    const out = await eng.ingestAll(manifestOf(p), { base: BASE })
    expect(out.map((r) => [r.tf, r.status])).toEqual([['D', 'ingested'], ['5', 'ingested'], ['W', 'ingested'], ['M', 'ingested']])
    expect(edge.urls.map((u) => u.split('/').pop())).toEqual(['D.pack', '5.pack', 'W.pack', 'M.pack'])
    const w = eng.read('AAA', 'W')
    expect(w).toMatchObject({ pack: true, asof: ASOF, whole: true })
    expect(w.t.length).toBe(40)
    expect(eng.read('AAA', 'M').t.length).toBe(5)
  })
})

describe('EW2 a W / M pack without room', () => {
  // W is by far the largest pack here, and the browser has ONE byte too little for it: every other pack fits
  const setup = () => {
    const p = packs()
    const many = {}
    for (let i = 0; i < 60; i++) many[`S${String(i).padStart(2, '0')}`] = rowsAt(weeks('2026-11-20', 40), 10 + i)
    p.W = seedPackOf({ AAA: rowsAt(weeks('2026-11-20', 40), 2), ...many }, { tf: 'W', build: 'b1', asof: ASOF, whole: true, comp: 'raw' })
    const free = p.W.length + HEADROOM_MARGIN_BYTES - 1
    return { p, estimate: async () => ({ quota: 8192 * MB, usage: 8192 * MB - free }) }
  }
  it('neither stops the loop nor sets the marker the other downloads read; M still ingests', async () => {
    const { p, estimate } = setup()
    expect(p.W.length).toBeGreaterThan(Math.max(p.D.length, p.M.length, p['5'].length))
    const edge = edgeOf(p)
    const t = et(ASOF, 18)
    const eng = createDeviceEngine({ now: () => t, io: memoryIO(), fetchFn: edge, estimate })
    const out = await eng.ingestAll(manifestOf(p), { base: BASE })
    expect(out.map((r) => [r.tf, r.status])).toEqual([['D', 'ingested'], ['5', 'ingested'], ['W', 'no-room'], ['M', 'ingested']])
    expect(edge.urls.map((u) => u.split('/').pop())).toEqual(['D.pack', '5.pack', 'M.pack'])
    expect(eng.ingestState().noRoom, 'a W no-room set the marker every non-D download reads').toBeNull()
    expect(eng.ingestBlocked()).toBeNull()
    expect(eng.ingestBlocked('5')).toBeNull()
    expect(eng.ingestBlocked('M')).toBeNull()
    expect(eng.ingestBlocked('W')).toMatchObject({ status: 'no-room', why: 'headroom', until: t + NO_ROOM_RETRY_MS })
    // no W pack: what the engine answers for W is not a pack's copy (workerCore serves a W / M only when `pack`)
    expect(eng.read('AAA', 'W')?.pack).not.toBe(true)
    expect(eng.read('AAA', '5')).not.toBeNull()
  })
  it('CONTROL: the same shortage on an INTRADAY pack does stop the loop and set the marker', async () => {
    const p = packs()
    delete p.D
    const eng = createDeviceEngine({ now: () => et(ASOF, 18), io: memoryIO(), fetchFn: edgeOf(p), estimate: async () => ({ quota: 8192 * MB, usage: 8192 * MB - 1 }) })
    const out = await eng.ingestAll(manifestOf(p), { base: BASE })
    expect(out.map((r) => [r.tf, r.status])).toEqual([['5', 'no-room']])
    expect(eng.ingestState().noRoom).toMatchObject({ tf: '5' })
  })
  it('the W record survives a page load, blocks W alone, and expires', async () => {
    const { p, estimate } = setup()
    const disk = new Map()
    let now = et(ASOF, 18)
    const first = createDeviceEngine({ now: () => now, io: memoryIO(disk), fetchFn: edgeOf(p), estimate })
    await first.ingestAll(manifestOf(p), { base: BASE })
    first.close()
    const edge = edgeOf(p)
    now += NO_ROOM_RETRY_MS - 1
    const next = createDeviceEngine({ now: () => now, io: memoryIO(disk), fetchFn: edge, estimate: async () => null })
    await next.open()
    expect(next.ingestBlocked('W')).toMatchObject({ status: 'no-room' })
    expect(next.ingestBlocked('5')).toBeNull()
    const out = await next.ingestAll(manifestOf(p), { base: BASE })
    expect(out.find((r) => r.tf === 'W')).toMatchObject({ status: 'no-room' })
    expect(edge.urls).toEqual([])                                          // the others are current; W did not try
    now += 1
    expect(next.ingestBlocked('W')).toBeNull()
    expect(await next.ingest({ tf: 'W', build: 'b1', url: 'https://x.test/seed/W.pack', bytes: p.W.length, sha256: sha(p.W) })).toMatchObject({ status: 'ingested' })
  })
})

describe('EW3 the split guard on a W / M pack', () => {
  const held = async (nowRef, splits) => {
    const p = packs()
    const eng = createDeviceEngine({ now: () => nowRef.t, io: memoryIO(), fetchFn: edgeOf(p), estimate: async () => null })
    await eng.ingestAll(manifestOf(p, 'b1', splits ? { splits } : {}), { base: BASE })
    return eng
  }
  it('the as-of evening: served; the next session: only when the split list covers it and does not name the symbol', async () => {
    const at = { t: et(ASOF, 18) }
    const clear = await held(at, { session: '2026-11-19', symbols: {} })
    expect(clear.read('AAA', 'W')).not.toBeNull()
    at.t = et('2026-11-19', 11)
    expect(clear.read('AAA', 'W')).not.toBeNull()
    expect(clear.read('AAA', 'M')).not.toBeNull()
    const named = await held(at, { session: '2026-11-19', symbols: { AAA: 4 } })
    expect(named.read('AAA', 'W')).toBeNull()
    expect(named.read('AAA', 'M')).toBeNull()
    expect(named.why('AAA', 'W')).toBe('split')
    const none = await held(at, null)
    expect(none.read('AAA', 'W')).toBeNull()
  })
  it('two sessions after its as-of session a W / M pack is not served, whatever the list says', async () => {
    const at = { t: et(ASOF, 18) }
    const eng = await held(at, { session: '2026-11-19', symbols: {} })
    at.t = et('2026-11-20', 11)
    for (const tf of ['W', 'M']) {
      expect(eng.read('AAA', tf)).toBeNull()
      expect(eng.why('AAA', tf)).toBe('split')
    }
  })
  it('a night whose build published no W: the new D is served, the OLD W pack is not (its own as-of decides)', async () => {
    const at = { t: et(ASOF, 18) }
    const p1 = packs('b1', ASOF)
    const disk = new Map()
    const eng = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(p1), estimate: async () => null })
    await eng.ingestAll(manifestOf(p1, 'b1', { splits: { session: '2026-11-19', symbols: {} } }), { base: BASE })
    // Thursday night's build: D and M for 2026-11-19, W refused
    const p2 = packs('b2', '2026-11-19')
    delete p2.W
    delete p2['5']
    at.t = et('2026-11-19', 21)
    const eng2 = createDeviceEngine({ now: () => at.t, io: memoryIO(disk), fetchFn: edgeOf(p2), estimate: async () => null })
    const out = await eng2.ingestAll(manifestOf(p2, 'b2', { splits: { session: '2026-11-20', symbols: {} } }), { base: BASE })
    expect(out.map((r) => [r.tf, r.status])).toEqual([['D', 'ingested'], ['M', 'ingested']])
    at.t = et('2026-11-20', 11)                                            // Friday: the list covers it for b2's packs
    expect(eng2.read('AAA', 'D')).not.toBeNull()
    expect(eng2.read('AAA', 'M')).toMatchObject({ pack: true, asof: '2026-11-19' })
    // the old W pack is never handed out as a pack's copy (refused by its own as-of, or no longer held): the page,
    // which serves a W / M only from a `pack` copy (workerCore), asks the network. (CONTROL: M above, this build's.)
    expect(eng2.read('AAA', 'W')?.pack, 'a W pack two sessions old was served').not.toBe(true)
  })
})
