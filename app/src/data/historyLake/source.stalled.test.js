// @vitest-environment node
// ⛔ (2026-12-10) A LAKE READ THAT NEVER ANSWERS IS GIVEN UP AFTER A MINUTE OF SILENCE (utils/stalledFetch). Nothing ended one:
// it held its place among the background pieces the page may have out (lane.js), and a hung index held its symbol for good.
//   LS1 a hung piece is given up, and no longer held by its place; asked again it is a new request, and the bars are exact
//   LS2 a hung index is asked again by the next read
//   LS4 a read that joined a warm's hung piece asks for it itself when the warm's is given up
//   LS3 CONTROL a piece that is slow but still coming is never given up, and its bars are exact
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import zlib from 'node:zlib'
import fixture from './__fixtures__/source.json'
import { parsePrefix } from './piece'
import { createHistorySource, HEADER_NAME } from './source'
import { createLakeLane } from './lane'
import { STALL_MS } from '../../utils/stalledFetch'

const INDEX = fixture.index
const SYM = fixture.symbol
const Q = INDEX.series['5']
const QUARTERS = ['2026Q2', '2026Q3', '2026Q4']
const INDEX_URL = `/api/hist/${fixture.index_relpath}`
const entries = () => QUARTERS.map((p) => ({ ...Q[p], period: p }))
const pieces = new Map(fixture.pieces.map((p) => [`/api/hist/${p.relpath}`, new Uint8Array(Buffer.from(p.b64, 'base64'))]))

/** the edge; `hang(url)` true: no answer, ever. `slow`: each piece comes in two halves, `slow` ms apart */
function edge({ hang = () => false, slow = 0 } = {}) {
  const calls = []
  const bodyOf = (u8) => (!slow ? u8 : new ReadableStream({
    start(c) {
      const half = u8.length >> 1
      setTimeout(() => c.enqueue(u8.slice(0, half)), slow)
      setTimeout(() => { c.enqueue(u8.slice(half)); c.close() }, slow * 2)
    },
  }))
  const fetch = (url, init = {}) => new Promise((resolve, reject) => {
    calls.push(url)
    init.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new DOMException('aborted', 'AbortError')), { once: true })
    const path = url.split('?')[0]
    if (hang(path)) return
    if (path === INDEX_URL) { resolve(new Response(JSON.stringify(INDEX), { status: 200 })); return }
    const { header, offset } = parsePrefix(pieces.get(path))
    const body = new Uint8Array(zlib.brotliDecompressSync(pieces.get(path).subarray(offset)))
    resolve(new Response(bodyOf(body), { status: 200, headers: { [HEADER_NAME]: JSON.stringify(header) } }))
  })
  return { fetch, calls, pieceCalls: () => calls.filter((u) => !u.startsWith(INDEX_URL)).map((u) => u.match(/(\d{4}Q\d)/)[1]) }
}
const expectBars = (got) => {
  const want = fixture.expected['5']
  expect(Array.from(got.t)).toEqual(want.raw.t)
  for (const k of ['o', 'h', 'l', 'c', 'v']) expect(Array.from(got[k])).toEqual(want.adjusted[k])
}
const go = (ms) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

describe('a lake read that never answers', () => {
  it('LS1 gives its place to the next piece, and is asked again when it is wanted', async () => {
    let dead = true
    const e = edge({ hang: (p) => dead && p.includes('2026Q4') })
    const src = createHistorySource({ fetch: e.fetch, yieldTask: () => null, lane: createLakeLane({ max: 1 }) })
    await src.loadIndex(SYM)
    let ended = false
    src.warmPieces(SYM, '5', entries()).then(() => { ended = true })
    await go(STALL_MS - 100)
    expect(ended, 'NON-VACUITY: the warm waits on the hung piece').toBe(false)
    await go(200)
    expect(e.pieceCalls()).toEqual(['2026Q4', '2026Q3', '2026Q2'])
    expect(ended).toBe(true)
    dead = false
    const p = src.loadBars(SYM, '5')
    await go(100)
    expectBars(await p)
    expect(e.pieceCalls().filter((q) => q === '2026Q4').length).toBe(2)
  })
  it('LS2 a hung index is asked again by the next read', async () => {
    let dead = true
    const e = edge({ hang: (p) => dead && p === INDEX_URL })
    const src = createHistorySource({ fetch: e.fetch, yieldTask: () => null })
    let why = null
    src.loadIndex(SYM).catch((x) => { why = x.name })
    await go(STALL_MS + 100)
    expect(why).toBe('StalledError')
    dead = false
    expect((await src.loadIndex(SYM)).symbol).toBe(SYM)
  })
  it('LS4 a read that joined a hung piece asks for it itself once it is given up', async () => {
    let dead = true
    const e = edge({ hang: (p) => dead && p.includes('2026Q4') })
    const src = createHistorySource({ fetch: e.fetch, yieldTask: () => null })
    await src.loadIndex(SYM)
    src.warmPieces(SYM, '5', entries())
    await go(100)
    const p = src.loadBars(SYM, '5')
    await go(100)
    expect(e.pieceCalls().filter((q) => q === '2026Q4').length, 'NON-VACUITY: it joined the warm').toBe(1)
    dead = false
    await go(STALL_MS)
    expectBars(await p)
    expect(e.pieceCalls().filter((q) => q === '2026Q4').length).toBe(2)
  })
  it('LS3 CONTROL a piece slow but still coming is never given up', async () => {
    const e = edge({ slow: STALL_MS - 5000 })   // (a minute and fifty seconds in all)
    const src = createHistorySource({ fetch: e.fetch, yieldTask: () => null })
    const p = src.loadBars(SYM, '5')
    await go(STALL_MS * 2)
    expectBars(await p)
    expect(new Set(e.pieceCalls()).size, 'each asked once').toBe(e.pieceCalls().length)
  })
})
