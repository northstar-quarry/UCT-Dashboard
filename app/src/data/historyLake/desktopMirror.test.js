// @vitest-environment node
// DT1: the desktop lake mirror's page half (desktopMirror.js). A piece is asked of the shell first; only an answer that
// source.js can decode and check exactly as an edge answer is used; everything else reads the network unchanged.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMirrorFetch, pieceAskOf, indexEncOf, lakeMirrorOn, LAKE_MIRROR_DEFAULT, PIECE_HEADER, INDEX_REASK_MS } from './desktopMirror'
import { createHistorySource, HEADER_NAME } from './source'
import FIX from './__fixtures__/pieces.json'
import { brotliDecompressSync } from 'node:zlib'

/** A stored piece -> its header JSON and its INFLATED columns (what the shell hands the page; FORMAT.md section 3). */
function splitPieceForTest(bytes) {
  const end = 6 + bytes[4] + 256 * bytes[5]
  const headerJson = new TextDecoder().decode(bytes.subarray(6, end))
  return { headerJson, inflated: new Uint8Array(brotliDecompressSync(bytes.subarray(end + 4))) }
}


const URL_ = '/api/hist/v1/5/s-BRK_2EB/2015Q4.ubh?c=123&o=4567&n=890'

describe('pieceAskOf: a piece url and nothing else', () => {
  it('reads series, symbol, period, c, o, n', () => {
    expect(pieceAskOf(URL_)).toEqual({ series: '5', enc: 's-BRK_2EB', period: '2015Q4', c: 123, o: 4567, n: 890 })
    expect(pieceAskOf('https://uctintelligence.com/api/hist/v1/1/s-SPY/2026-11.ubh?c=1&o=0&n=10')).toMatchObject({ series: '1', period: '2026-11' })
    expect(pieceAskOf('/api/hist/v1/60e/s-A/2003.ubh?c=1&o=0&n=10')).toMatchObject({ series: '60e', period: '2003' })
  })
  it('an index, a wrong period for the series, a missing c/o/n: null', () => {
    for (const u of ['/api/hist/v1/index/s-SPY.json', '/api/hist/v1/1/s-SPY/2026.ubh?c=1&o=0&n=1', '/api/hist/v1/5/s-SPY/2026-01.ubh?c=1&o=0&n=1',
      '/api/hist/v1/60/s-SPY/2026Q1.ubh?c=1&o=0&n=1', '/api/hist/v1/60/s-SPY/2026.ubh?c=1&o=0', '/api/hist/v1/60/s-spy/2026.ubh?c=1&o=0&n=1',
      '/api/hist/v1/7/s-SPY/2026.ubh?c=1&o=0&n=1', '/api/hist/v1/60/s-SPY/2026.ubh?c=1&o=0&n=1&raw=1', null, '']) {
      expect(pieceAskOf(u), String(u)).toBeNull()
    }
  })
})

describe('lakeMirrorOn: the member key AND the shell capability', () => {
  it('is off by default', () => {
    expect(LAKE_MIRROR_DEFAULT).toBe(false)
    expect(lakeMirrorOn({ read: () => null, has: () => true })).toBe(false)
  })
  it("'1' with the capability: on; '1' without it, '0', or a throwing read: off", () => {
    expect(lakeMirrorOn({ read: () => '1', has: (n) => n === 'lake-mirror' })).toBe(true)
    expect(lakeMirrorOn({ read: () => '1', has: () => false })).toBe(false)
    expect(lakeMirrorOn({ read: () => '0', has: () => true, dflt: true })).toBe(false)
    expect(lakeMirrorOn({ read: () => { throw new Error('x') }, has: () => true })).toBe(false)
  })
  it('outside the desktop app (no bridge) it is off even with the key', () => {
    expect(lakeMirrorOn({ read: () => '1' })).toBe(false)
  })
})

describe('createMirrorFetch', () => {
  const body = new Uint8Array([1, 2, 3]).buffer
  it('a piece the shell answers: a Response with the header, the network not asked', async () => {
    const ask = vi.fn(async () => ({ header: '{"a":1}', body }))
    const doFetch = vi.fn()
    const f = createMirrorFetch({ ask, doFetch })
    const res = await f(URL_, {})
    expect(ask).toHaveBeenCalledWith({ series: '5', enc: 's-BRK_2EB', period: '2015Q4', c: 123, o: 4567, n: 890 })
    expect(doFetch).not.toHaveBeenCalled()
    expect(res.status).toBe(200)
    expect(res.headers.get(HEADER_NAME)).toBe('{"a":1}')
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(f.stats).toMatchObject({ local: 1, network: 0 })
  })
  it('null, a malformed answer or a throw: the network, with the same url and init', async () => {
    for (const answer of [null, { header: 1, body }, { header: '{}', body: 'x' }, new Error('ipc')]) {
      const ask = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer })
      const net = new Response('net')
      const doFetch = vi.fn(async () => net)
      const init = { credentials: 'same-origin' }
      const res = await createMirrorFetch({ ask, doFetch })(URL_, init)
      expect(res).toBe(net)
      expect(doFetch).toHaveBeenCalledWith(URL_, init)
    }
  })
  it('an index url never reaches the shell', async () => {
    const ask = vi.fn()
    const doFetch = vi.fn(async () => new Response('{}'))
    await createMirrorFetch({ ask, doFetch })('/api/hist/v1/index/s-SPY.json', {})
    expect(ask).not.toHaveBeenCalled()
    expect(doFetch).toHaveBeenCalledTimes(1)
  })
  it('an abort while the shell answers rejects, and the network is not asked', async () => {
    const ctl = new AbortController()
    const ask = vi.fn(async () => { ctl.abort(); return { header: '{}', body } })
    const doFetch = vi.fn()
    await expect(createMirrorFetch({ ask, doFetch })(URL_, { signal: ctl.signal })).rejects.toBeTruthy()
    expect(doFetch).not.toHaveBeenCalled()
  })
  it('the header name is source.js HEADER_NAME', () => { expect(PIECE_HEADER).toBe(HEADER_NAME) })
})

describe('end to end through createHistorySource: the local answer is checked exactly as an edge answer', () => {
  const c = FIX.cases.find((x) => x.series === '60') || FIX.cases[0]
  const symbol = c.header.symbol
  const series = c.header.series
  const index = { symbol, v: 1, series: { [series]: { [c.header.period]: { bars: c.header.bars, bytes: 999, off: 0, crc: c.header.crc, first: c.header.first, last: c.header.last } } } }
  const piece = splitPieceForTest(Uint8Array.from(Buffer.from(c.b64, 'base64')))
  const netFetch = (url) => (String(url).includes('/index/')
    ? Promise.resolve(new Response(JSON.stringify(index), { status: 200 }))
    : Promise.reject(new Error('the network was asked for a piece')))
  const tf = series === '60e' ? '60' : series
  const opts = { extended: series === '60e', yieldTask: () => null }
  afterEach(() => { vi.restoreAllMocks() })

  it('a shell answer with the right piece decodes to the fixture columns, no network piece read', async () => {
    const ask = vi.fn(async () => ({ header: piece.headerJson, body: piece.inflated.buffer.slice(0) }))
    const src = createHistorySource({ fetch: createMirrorFetch({ ask, doFetch: netFetch }), decoder: { decode: (h, b) => inlineDecode(h, b) } })
    const got = await src.loadBars(symbol, tf, opts)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(Array.from(got.c).length).toBe(c.header.bars)
  })
  it('with the local index too, a whole load reads NOTHING from the network', async () => {
    const ask = vi.fn(async () => ({ header: piece.headerJson, body: piece.inflated.buffer.slice(0) }))
    const net = vi.fn(async () => { throw new Error('network') })
    const src = createHistorySource({ fetch: createMirrorFetch({ ask, askIndex: async () => JSON.stringify(index), doFetch: net }), decoder: { decode: (h, b) => inlineDecode(h, b) } })
    const got = await src.loadBars(symbol, tf, opts)
    expect(Array.from(got.c).length).toBe(c.header.bars)
    expect(net).not.toHaveBeenCalled()
  })
  it('a shell answer that is ANOTHER piece (another crc) is refused by source.js, never painted', async () => {
    const other = { ...JSON.parse(piece.headerJson), crc: (c.header.crc + 1) >>> 0 }
    const ask = vi.fn(async () => ({ header: JSON.stringify(other), body: piece.inflated.buffer.slice(0) }))
    const src = createHistorySource({ fetch: createMirrorFetch({ ask, doFetch: netFetch }), decoder: { decode: (h, b) => inlineDecode(h, b) } })
    await expect(src.loadBars(symbol, tf, opts)).rejects.toBeTruthy()
  })
})

describe('the local index (DT1 step 3)', () => {
  const IDX_URL = '/api/hist/v1/index/s-BRK_2EB.json'
  it('indexEncOf reads an index url and nothing else', () => {
    expect(indexEncOf(IDX_URL)).toBe('s-BRK_2EB')
    for (const u of ['/api/hist/v1/index/s-brk.json', URL_, '/api/hist/v1/index/s-SPY.json?x=1', null]) expect(indexEncOf(u), String(u)).toBeNull()
  })
  it('the shell answers: the document, no network; a re-ask within INDEX_REASK_MS (a 409 refresh) goes to the edge', async () => {
    let t = 1000
    const askIndex = vi.fn(async () => '{"symbol":"BRK.B","v":1,"series":{}}')
    const net = vi.fn(async () => new Response('{"from":"edge"}'))
    const f = createMirrorFetch({ ask: vi.fn(), askIndex, doFetch: net, now: () => t })
    expect(await (await f(IDX_URL, {})).json()).toEqual({ symbol: 'BRK.B', v: 1, series: {} })
    expect(net).not.toHaveBeenCalled()
    t += 5_000
    expect(await (await f(IDX_URL, {})).json()).toEqual({ from: 'edge' })
    expect(askIndex).toHaveBeenCalledTimes(1)
    t += INDEX_REASK_MS
    await f(IDX_URL, {})
    expect(askIndex).toHaveBeenCalledTimes(2)
    expect(f.stats).toMatchObject({ indexLocal: 2, indexNetwork: 1 })
  })
  it('no answer (not held, not fresh, an old shell): the edge, unchanged', async () => {
    const net = vi.fn(async () => new Response('{}'))
    await createMirrorFetch({ askIndex: async () => null, doFetch: net })(IDX_URL, { credentials: 'same-origin' })
    expect(net).toHaveBeenCalledWith(IDX_URL, { credentials: 'same-origin' })
  })
})

// the app's own inline decode (decoder.js falls back to this where no worker runs)
import { decodeColumns, toFloats } from './piece'
function inlineDecode(headerJson, body) {
  const d = decodeColumns(headerJson, body)
  return { header: d.header, ...toFloats(d) }
}
