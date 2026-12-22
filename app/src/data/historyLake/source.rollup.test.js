// @vitest-environment node
import { describe, it, expect } from 'vitest'
import zlib from 'node:zlib'
import fixture from './__fixtures__/rollup.json'
import { parsePrefix } from './piece'
import { createHistorySource, HEADER_NAME } from './source'
import { rolledVolumes, adjustColumns } from './adjust'
import { lakeBar } from '../barStore/historyFeed'

// THE DEVICE'S SPLIT-ADJUSTED 30m / 60m / 60e VOLUME IS BARS-API'S (2026-12-22, adjust.js rolledVolumes). The fixture
// is folded by the lake's own builder (tools/history_lake/make_js_rollup_fixture.py); its `expected` volumes are proved
// equal to bars-api's own functions by tests/test_history_lake_rollup_fixture.py: 15m int(f * v15), 30 / 60 / 60e the
// sum of those. `old` is the rule the device drew before (int(f * the lake bar's raw volume)).
const bytesOf = (b64) => new Uint8Array(Buffer.from(b64, 'base64'))

function edge({ index = fixture.index, missing = () => false } = {}) {
  const pieces = new Map(fixture.pieces.map((p) => [`/api/hist/${p.relpath}`, bytesOf(p.b64)]))
  const calls = []
  const fetch = async (url) => {
    calls.push(url)
    const [path] = url.split('?')
    if (path === `/api/hist/${fixture.index_relpath}`) return new Response(JSON.stringify(index), { status: 200 })
    const data = pieces.get(path)
    if (!data || missing(path)) return new Response('{}', { status: 404 })
    const { header, offset } = parsePrefix(data)
    const body = new Uint8Array(zlib.brotliDecompressSync(data.subarray(offset)))
    return new Response(body, { status: 200, headers: { [HEADER_NAME]: JSON.stringify(header) } })
  }
  return { fetch, calls }
}

const drawn = (got) => Object.fromEntries(Array.from(got.t, (t, i) => [String(t), lakeBar(got, i).v]))
const load = (e, tf, extended = false, opts = {}) => createHistorySource({ fetch: e.fetch, yieldTask: () => null }).loadBars(fixture.symbol, tf, { extended, ...opts })
const CASES = [['30', false, '30'], ['60', false, '60'], ['60', true, '60e']]

describe('history-lake source: a split-adjusted 30 / 60 / 60e bar carries bars-api\'s volume', () => {
  it('the fixture can tell the two rules apart, and holds bars on the current basis as a control', () => {
    for (const [, , s] of CASES) {
      const exp = fixture.expected[s]
      const adjusted = Object.keys(exp).filter((t) => fixture.factor[s][t] !== 1)
      const control = Object.keys(exp).filter((t) => fixture.factor[s][t] === 1)
      expect(adjusted.filter((t) => fixture.old[s][t] !== exp[t]).length).toBeGreaterThanOrEqual(10)
      expect(control.length).toBeGreaterThan(0)
    }
  })

  for (const [tf, extended, s] of CASES) {
    it(`${s}: every bar's volume is bars-api's (sum of the 15m bars' adjusted whole shares); prices as before`, async () => {
      const got = await load(edge(), tf, extended)
      expect(got.series).toBe(s)
      expect(drawn(got)).toEqual(fixture.expected[s])
      // prices are adjustColumns' as ever: the same load without the 15m pieces differs in volume only
      const plain = await load(edge({ missing: (p) => p.includes('/v1/15/') }), tf, extended)
      for (const k of ['t', 'o', 'h', 'l', 'c', 'n']) expect(Array.from(got[k])).toEqual(Array.from(plain[k]))
    })
  }

  it('15m itself is unchanged and already bars-api\'s', async () => {
    const got = await load(edge(), '15')
    expect(drawn(got)).toEqual(fixture.expected['15'])
  })

  it('a bar on the current basis (f = 1) is never touched: the raw lake volume, as before', async () => {
    for (const [tf, extended, s] of CASES) {
      const got = drawn(await load(edge(), tf, extended))
      for (const [t, f] of Object.entries(fixture.factor[s])) if (f === 1) expect(got[t]).toBe(Math.trunc(fixture.raw_v[s][t]))
    }
  })

  it('without its 15m pieces (unreadable or not in the index) the load still answers, with the old rule', async () => {
    const unreadable = drawn(await load(edge({ missing: (p) => p.includes('/v1/15/') }), '60'))
    expect(unreadable).toEqual(fixture.old['60'])
    const { ['15']: _gone, ...series } = fixture.index.series
    const e = edge({ index: { ...fixture.index, series } })
    expect(drawn(await load(e, '60'))).toEqual(fixture.old['60'])
    expect(e.calls.some((u) => u.includes('/v1/15/'))).toBe(false)
  })

  it('reads no 15m piece for a raw read or a symbol without splits', async () => {
    const e1 = edge()
    await load(e1, '60', false, { raw: true })
    const e2 = edge({ index: { ...fixture.index, splits: [] } })
    const noSplits = drawn(await load(e2, '60'))
    for (const e of [e1, e2]) expect(e.calls.some((u) => u.includes('/v1/15/'))).toBe(false)
    expect(noSplits).toEqual(Object.fromEntries(Object.entries(fixture.raw_v['60']).map(([t, v]) => [t, Math.trunc(v)])))
  })
})

describe('adjust.rolledVolumes', () => {
  const cols = (t, v) => {
    const px = () => Float64Array.from(t, () => 4)
    return { t: Float64Array.from(t), o: px(), h: px(), l: px(), c: px(), v: Float64Array.from(v) }
  }
  const SPLIT = [['2020-01-10', 0.1]]
  const T0 = 1578061800              // 2020-01-03 09:30 ET, before the split

  it('sums int(f * v15) per bucket: 300 x 0.1 is 30 shares, 7 x 0.1 none, and the old rule\'s int(f * sum) differs', () => {
    const bars = cols([T0, T0 + 3600], [307, 19])
    const base = cols([T0, T0 + 900, T0 + 3600, T0 + 4500], [300, 7, 9, 10])
    const got = Array.from(rolledVolumes(bars, base, SPLIT, '60'))
    expect(got).toEqual([30, 1])                     // 30 + 0; 0 + 1
    adjustColumns(bars, SPLIT)
    expect(Array.from(bars.v, Math.trunc)).toEqual([30, 1])    // trunc(30.7) = 30, trunc(1.9) = 1: same here...
    const odd = cols([T0], [38])
    expect(Array.from(rolledVolumes(odd, cols([T0, T0 + 900, T0 + 1800, T0 + 2700], [9, 9, 9, 11]), SPLIT, '60'))).toEqual([1])
    adjustColumns(odd, SPLIT)
    expect(Math.trunc(odd.v[0])).toBe(3)              // ...and here the old rule drew 3 where bars-api serves 1
  })

  it('leaves a bar whose 15m bars do not sum to it (a missing 15m) at NaN: the old rule keeps it', () => {
    const got = rolledVolumes(cols([T0, T0 + 3600], [307, 19]), cols([T0, T0 + 3600, T0 + 4500], [300, 9, 10]), SPLIT, '60')
    expect(Number.isNaN(got[0])).toBe(true)
    expect(got[1]).toBe(1)
  })

  it('answers null with no factor other than 1, and never touches a bar on the current basis', () => {
    const after = 1578666600          // 2020-01-10 09:30 ET: on the new basis
    expect(rolledVolumes(cols([after], [10]), cols([after], [10]), SPLIT, '60')).toBe(null)
    expect(rolledVolumes(cols([T0], [10]), cols([T0], [10]), [], '60')).toBe(null)
    expect(rolledVolumes(cols([T0], [10]), cols([T0], [10]), SPLIT, '15')).toBe(null)
    const mixed = rolledVolumes(cols([T0, after], [18, 10]), cols([T0, T0 + 900, after], [9, 9, 10]), SPLIT, '30')
    expect(mixed[0]).toBe(0)          // 30m: int(0.9) + int(0.9) (the old rule drew int(1.8) = 1)
    expect(Number.isNaN(mixed[1])).toBe(true)
  })
})

describe('history-lake source: the 15m pieces are read only where the two rules can differ (review of #6030 F1)', () => {
  const fifteen = (e) => e.calls.filter((u) => u.includes('/v1/15/'))
  const at = (series, pred) => Object.keys(fixture.raw_v[series]).filter((t) => pred(new Date(Number(t) * 1000).getUTCFullYear()))

  it('a whole-number factor on whole-share days only (every bar before 2026-02-23): NO 15m request, the old rule\'s number', async () => {
    const splits = [['2026-01-05', 2]]                    // 2022 bars: f = 2; every 2026 bar is on the new basis
    for (const [tf, extended, s] of CASES) {
      const e = edge({ index: { ...fixture.index, splits } })
      const got = drawn(await load(e, tf, extended))
      expect(fifteen(e), s).toEqual([])
      const old = at(s, (y) => y === 2022)
      expect(old.length, 'NON-VACUITY: bars the factor moves').toBeGreaterThan(0)
      for (const t of old) expect(got[t]).toBe(Math.trunc(fixture.raw_v[s][t] * 2))
    }
  })

  it('a whole-number factor reaching fractional days: only the 15m piece of those days (2026), never 2022\'s', async () => {
    const e = edge({ index: { ...fixture.index, splits: [['2026-06-01', 2]] } })
    await load(e, '60')
    expect(fifteen(e).map((u) => u.split('?')[0])).toEqual([`/api/hist/v1/15/s-${fixture.symbol}/2026.ubh`])
  })

  it('a factor that is not a whole number: the 15m pieces under every bar it moves (2022 and 2026)', async () => {
    const e = edge()
    await load(e, '60')
    expect(fifteen(e).map((u) => u.split('?')[0]).sort()).toEqual(['2022', '2026'].map((p) => `/api/hist/v1/15/s-${fixture.symbol}/${p}.ubh`))
  })

  it('(F4) an out-of-date 15m entry keeps the old rule for this load and makes the next one read a fresh index', async () => {
    let indexReads = 0
    const base = edge()
    const fetch = async (url) => {
      if (url.includes('/v1/index/')) indexReads++
      if (url.includes('/v1/15/')) return new Response('{}', { status: 409 })
      return base.fetch(url)
    }
    const src = createHistorySource({ fetch, yieldTask: () => null })
    expect(drawn(await src.loadBars(fixture.symbol, '60'))).toEqual(fixture.old['60'])
    expect(indexReads).toBe(1)
    await src.loadBars(fixture.symbol, '60')
    expect(indexReads).toBe(2)
  })
})
