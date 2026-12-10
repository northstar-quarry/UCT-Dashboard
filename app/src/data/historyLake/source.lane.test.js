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
//   P9 (red first, review of #4672) requests that never answer keep their places LAKE_PLACE_MS: what waits then goes
//   P9b (red first) ...and each place is given back once: one that answers after all gives nothing back again
//   P10 (red first) a prime a chart waits on: its newest pieces at high and at once, the rest of it in turn
//   P11 (red first) whose piece it is, is read when it goes: a row the member has come to is a shown chart's, and a warm
//      that a shown chart's own load joins goes with that load
import { describe, it, expect, vi, afterEach } from 'vitest'
import zlib from 'node:zlib'
import fixture from './__fixtures__/source.json'
import { parsePrefix } from './piece'
import { createHistorySource, HEADER_NAME } from './source'
import { createLakeLane, LAKE_BACKGROUND_MAX, LAKE_PLACE_MS } from './lane'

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
/** A source on `line`, one background piece at a time, its index answered at once. */
const withIndex = (line) => createHistorySource({ fetch: (u, i) => (u === INDEX_URL ? Promise.resolve(new Response(JSON.stringify(INDEX))) : line.fetch(u, i)), lane: createLakeLane({ max: 1 }) })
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
    // (its index is one round trip more, in which those out may be replaced once)
    expect(line.answered.filter((u) => !own(u)).length, 'answered before the chart had its pieces').toBeLessThanOrEqual(2 * LAKE_BACKGROUND_MAX + 4)
    expect(line.answered.length, 'NON-VACUITY: there were many more to come').toBeLessThan(30)
  })

  it('P2 a chart\'s at high priority and at once, all of them; the rest at low', async () => {
    const line = slowLine({ held: true })
    const src = withIndex(line)
    src.warmPieces('ROW', '5', others(5))
    src.warmEdge('ROW2', '5', others(1))
    const load = src.loadBars(SYM, '5')
    await sleep(20)
    expect(line.asked.filter((c) => own(c.url)).map((c) => c.priority)).toEqual(['high', 'high', 'high'])
    expect(line.asked.filter((c) => !own(c.url)).map((c) => c.priority), 'one warm out, and one for the edge').toEqual(['low', 'low'])
    line.open()
    expectBars(await load)
  })

  it('P3 a piece waiting its turn that a chart then wants goes at once, at high, once', async () => {
    const line = slowLine({ held: true })
    const src = withIndex(line)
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
    const src = withIndex(line)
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

  it('P10 a prime a chart waits on: its newest pieces at high and at once, the rest in turn', async () => {
    const line = slowLine({ held: true })
    const src = withIndex(line)
    src.warmPieces('ROW', '5', others(1))
    src.warmPieces(SYM, '5', entries(), { wanted: () => true, first: 2 })
    await sleep(0)
    expect(line.asked.slice(1).map((c) => [/2026Q\d/.exec(c.url)[0], c.priority])).toEqual([['2026Q4', 'high'], ['2026Q3', 'high']])
    line.open()
    await sleep(40)
    expect(line.asked.slice(3).map((c) => [/2026Q\d/.exec(c.url)[0], c.priority])).toEqual([['2026Q2', 'low']])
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
    const ps = asks.map(([name, rank, group]) => lane.ask(async () => { went.push(name) }, { wanted: () => false, rank, warm: name.startsWith('w'), ...(group ? { group } : {}) }).p.catch((e) => { went.push(`${name}:${e.name}`) }))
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
    expect(await run([['load', 2], ['w1', 2], ['w2', 2], ['w3', 2]], { waitingMax: 3 })).toEqual(['w1:AbortError', 'w3', 'w2', 'load'])
  })

  it('P11 whose piece it is, when it goes', async () => {
    let shown = false
    const went = []
    const lane = createLakeLane({ max: 1 })
    let free
    const first = lane.ask(() => new Promise((r) => { free = r }), { wanted: () => false })
    const ask = (name, rank) => lane.ask(async () => { went.push(name) }, { wanted: () => false, rank })
    const row = ask('row', () => (shown ? 1 : 2))
    const warm = ask('warm', 2)
    const asks = [row, warm, ask('newer', 2), ask('newest', 2)]
    shown = true                                   // the member came to the row...
    warm.also(() => false, 1)                      // ...and a shown chart's load wants the warm's piece too
    free()
    await Promise.all([first.p, ...asks.map((a) => a.p)])
    expect(went).toEqual(['warm', 'row', 'newest', 'newer'])
  })
})

describe('a piece that does not answer', () => {
  afterEach(() => { vi.useRealTimers() })
  /** `n` background pieces on a line where none answers until the test says (`ends`). */
  function hung(n) {
    vi.useFakeTimers()
    const asked = [], ends = []
    const lane = createLakeLane()
    const all = Array.from({ length: n }, (_, i) => lane.ask(() => { asked.push(i); return new Promise((r) => ends.push(r)) }, { wanted: () => false, group: 1 }))
    return { lane, asked, ends, all }
  }
  it('P9 gives its place back after LAKE_PLACE_MS: every place hung, and the next one still goes', async () => {
    const { asked } = hung(LAKE_BACKGROUND_MAX + 1)
    await vi.advanceTimersByTimeAsync(LAKE_PLACE_MS - 1)
    expect(asked.length, 'NON-VACUITY: every place is held').toBe(LAKE_BACKGROUND_MAX)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked.length).toBe(LAKE_BACKGROUND_MAX + 1)
  })
  it('P9b ...once: one that answers after all gives nothing back again, and its answer is taken', async () => {
    const { lane, asked, ends, all } = hung(2 * LAKE_BACKGROUND_MAX + 2)
    await vi.advanceTimersByTimeAsync(LAKE_PLACE_MS + 1000)
    expect(asked.length, 'NON-VACUITY: the first lot gave theirs back').toBe(2 * LAKE_BACKGROUND_MAX)
    ends[0]('late')
    expect(await all[0].p).toBe('late')
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.length).toBe(2 * LAKE_BACKGROUND_MAX)
    ends[LAKE_BACKGROUND_MAX]('in time')           // CONTROL: one that still holds its place
    await vi.advanceTimersByTimeAsync(0)
    expect(asked.length).toBe(2 * LAKE_BACKGROUND_MAX + 1)
    await vi.advanceTimersByTimeAsync(2 * LAKE_PLACE_MS)
    expect(lane.stats()).toEqual({ out: 0, waiting: 0 })
  })
})
