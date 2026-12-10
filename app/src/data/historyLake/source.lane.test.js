// @vitest-environment node
// WHICH LAKE PIECE IS ASKED WHEN (2026-12-10, lane.js). One connection carries everything the page asks, and a line it fills
// answers in the order asked: a chart's own 1.6 KB answer took 5 s behind 6 MB of the history of rows nobody was looking at.
//   P1 (red first) 200 pieces of other rows are warmed, on a slow line that answers in order: the chart's own request, and
//      the pieces a chart waits on, are answered behind at most LAKE_BACKGROUND_MAX of them, not behind them all
//   P2 (red first) what a chart waits on is asked at high priority, all of it, at once; everything else at low
//   P3 (red first) a piece waiting its turn that a chart then wants goes at once, at high, and is asked once
//   P4 (red first) ...and a whole load that becomes wanted while it waits (`raise`)
//   P5 (red first) given up (the member left): what had not been asked never is
//   P6 the turn: a shown chart's own depth before the rows around it; of those, the newest ask's, its newest piece first
//   P7 a request that fails gives its place back; a warm past LAKE_WAITING_MAX is let go, a load's piece never
//   P8 CONTROL the bars are the same
import { describe, it, expect } from 'vitest'
import zlib from 'node:zlib'
import fixture from './__fixtures__/source.json'
import { parsePrefix } from './piece'
import { createHistorySource, HEADER_NAME } from './source'
import { createLakeLane, LAKE_BACKGROUND_MAX } from './lane'

const INDEX = fixture.index
const SYM = fixture.symbol
const Q = INDEX.series['5']
const QUARTERS = ['2026Q2', '2026Q3', '2026Q4']
const INDEX_URL = `/api/hist/${fixture.index_relpath}`
const entries = () => QUARTERS.map((p) => ({ ...Q[p], period: p }))
const own = (url) => url.includes('/v1/5/s-MU_2ELT/')
/** `n` pieces of another ticker */
const others = (n) => Array.from({ length: n }, (_, i) => ({ period: `20${String(10 + Math.floor(i / 4)).padStart(2, '0')}Q${(i % 4) + 1}`, crc: i + 1, off: i * 1000, bytes: 1000, bars: 10, first: i, last: i }))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** The edge on a slow line: the answers come one at a time, in the order asked. `open`: until called, none does. */
function slowLine({ held = false, fail = () => false } = {}) {
  const pieces = new Map(fixture.pieces.map((p) => [`/api/hist/${p.relpath}`, new Uint8Array(Buffer.from(p.b64, 'base64'))]))
  const asked = []                     // { url, priority }
  const answered = []
  let open
  let line = held ? new Promise((r) => { open = r }) : Promise.resolve()
  const answer = (url) => {
    const [path] = url.split('?')
    if (path === INDEX_URL) return new Response(JSON.stringify(INDEX), { status: 200 })
    const data = pieces.get(path)
    if (!data) return new Response('x', { status: 200, headers: { [HEADER_NAME]: '{}' } })
    const { header, offset } = parsePrefix(data)
    return new Response(new Uint8Array(zlib.brotliDecompressSync(data.subarray(offset))), { status: 200, headers: { [HEADER_NAME]: JSON.stringify(header) } })
  }
  const fetch = (url, init = {}) => {
    asked.push({ url, priority: init.priority ?? null })
    const gone = () => init.signal?.reason ?? new DOMException('aborted', 'AbortError')
    if (init.signal?.aborted) return Promise.reject(gone())
    const turn = line.then(() => sleep(1)).then(() => { if (init.signal?.aborted) throw gone(); answered.push(url); if (fail(url)) throw new Error('network'); return answer(url) })
    line = turn.catch(() => {})
    return turn
  }
  return { fetch, asked, answered, open: () => open() }
}
const expectBars = (got) => {
  expect(Array.from(got.t)).toEqual(fixture.expected['5'].raw.t)
  for (const k of ['o', 'h', 'l', 'c', 'v']) expect(Array.from(got[k])).toEqual(fixture.expected['5'].adjusted[k])
}

describe('which lake piece is asked when', () => {
  it('P1 + P8 the chart is not behind 200 pieces of other rows', async () => {
    const line = slowLine()
    const src = createHistorySource({ fetch: line.fetch })
    for (let i = 0; i < 10; i++) src.warmPieces(`R${i}`, '5', others(20))
    await sleep(0)
    const bars = line.fetch('/api/bars/CHART?tf=5').then(() => line.answered.length)     // the chart's own request
    const got = await src.loadBars(SYM, '5')
    expect(await bars, 'answered behind').toBeLessThanOrEqual(LAKE_BACKGROUND_MAX + 1)
    expectBars(got)
    // (its index is one round trip more, in which the six may be replaced once)
    expect(line.answered.filter((u) => !own(u)).length, 'answered before the chart had its pieces').toBeLessThanOrEqual(2 * LAKE_BACKGROUND_MAX + 2)
    expect(line.answered.length, 'NON-VACUITY: there were many more to come').toBeLessThan(30)
  })

  it('P2 a chart\'s at high priority and at once, all of them; the rest at low', async () => {
    const line = slowLine({ held: true })
    const src = createHistorySource({ fetch: line.fetch, lane: createLakeLane({ max: 1 }) })
    await Promise.race([src.loadIndex(SYM), (line.open(), sleep(50))])
    const l2 = slowLine({ held: true })
    const src2 = createHistorySource({ fetch: (u, i) => (u === INDEX_URL ? line.fetch(u, i) : l2.fetch(u, i)), lane: createLakeLane({ max: 1 }) })
    src2.warmPieces('ROW', '5', others(5))
    src2.warmEdge('ROW2', '5', others(1))
    const load = src2.loadBars(SYM, '5')
    await sleep(30)
    expect(l2.asked.filter((c) => own(c.url)).map((c) => c.priority)).toEqual(['high', 'high', 'high'])
    expect(l2.asked.filter((c) => !own(c.url)).map((c) => c.priority), 'one warm out, and the edge\'s own').toEqual(['low', 'low'])
    l2.open()
    expectBars(await load)
  })

  it('P3 a piece waiting its turn that a chart then wants goes at once, at high, once', async () => {
    const line = slowLine({ held: true })
    const src = createHistorySource({ fetch: (u, i) => (u === INDEX_URL ? Promise.resolve(new Response(JSON.stringify(INDEX))) : line.fetch(u, i)), lane: createLakeLane({ max: 1 }) })
    src.warmPieces('ROW', '5', others(1))
    src.warmPieces(SYM, '5', entries())
    await sleep(0)
    expect(line.asked.some((c) => own(c.url)), 'NON-VACUITY: they wait').toBe(false)
    const load = src.loadBars(SYM, '5')
    await sleep(20)
    expect(line.asked.filter((c) => own(c.url)).map((c) => c.priority)).toEqual(['high', 'high', 'high'])
    line.open()
    expectBars(await load)
    await sleep(20)
    expect(line.asked.filter((c) => own(c.url)).length, 'asked once each').toBe(3)
  })

  it('P4 a load that becomes wanted while it waits: `raise`', async () => {
    const line = slowLine({ held: true })
    const src = createHistorySource({ fetch: (u, i) => (u === INDEX_URL ? Promise.resolve(new Response(JSON.stringify(INDEX))) : line.fetch(u, i)), lane: createLakeLane({ max: 1 }) })
    src.warmPieces('ROW', '5', others(1))
    let wanted = false
    const load = src.loadBars(SYM, '5', { wanted: () => wanted })
    await sleep(20)
    expect(line.asked.length, 'NON-VACUITY: it waits behind the row').toBe(1)
    src.raise()
    expect(line.asked.length, 'nobody wants it').toBe(1)
    wanted = true
    src.raise()
    expect(line.asked.slice(1).map((c) => [own(c.url), c.priority])).toEqual([[true, 'high'], [true, 'high'], [true, 'high']])
    line.open()
    expectBars(await load)
  })

  it('P5 given up: what had not been asked never is', async () => {
    const line = slowLine({ held: true })
    const src = createHistorySource({ fetch: line.fetch })
    const ctl = new AbortController()
    const warm = src.warmPieces('ROW', '5', others(40), { signal: ctl.signal })
    const other = src.warmPieces('KEPT', '5', others(1))
    await sleep(0)
    expect(line.asked.length).toBe(LAKE_BACKGROUND_MAX)
    ctl.abort()
    line.open()
    await warm; await other
    expect(line.asked.length, 'one more: the other row\'s').toBe(LAKE_BACKGROUND_MAX + 1)
    expect(line.asked.at(-1).url).toContain('KEPT')
  })
})

describe('the turn', () => {
  const run = async (asks, o) => {
    const lane = createLakeLane({ max: 1, ...o })
    const went = []
    let free
    const first = lane.ask(() => new Promise((r) => { free = r }), { wanted: () => false })
    const ps = asks.map(([name, rank, group]) => lane.ask(async () => { went.push(name) }, { wanted: () => false, rank, ...(group ? { group } : {}) }).p.catch((e) => { went.push(`${name}:${e.name}`) }))
    free()
    await first.p
    await Promise.all(ps)
    return went
  }
  it('P6 a shown chart\'s depth first; then the newest ask\'s, in its own order', async () => {
    expect(await run([['old1', 2, 1], ['old2', 2, 1], ['depth', 1, 2], ['new1', 2, 3], ['new2', 2, 3]])).toEqual(['depth', 'new1', 'new2', 'old1', 'old2'])
  })

  it('P7 a failure gives its place back; too many warms: the oldest is let go, never a load\'s piece', async () => {
    const line = slowLine({ fail: () => true })
    const src = createHistorySource({ fetch: line.fetch })
    await src.warmPieces('ROW', '5', others(20))
    expect(line.asked.length).toBe(20)
    expect(await run([['load', 1], ['w1', 2], ['w2', 2], ['w3', 2]], { waitingMax: 3 })).toEqual(['w1:AbortError', 'load', 'w3', 'w2'])
  })
})
