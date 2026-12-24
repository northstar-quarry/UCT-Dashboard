// THE TERMINAL'S TYPED SECURITY (chart/soloTyped.js): the command line's text, once it holds, is prepared for every Terminal
// price chart and named the NEXT symbol of the one each chart shows (neighborFrames.publishTypedNext), so its double
// buffer's hidden layer draws it before Enter.
//   S1 once the text holds: ONE typed warm for every chart (the first chart's timeframe, the others' as alsoTfs), each D/W/M
//      timeframe's own prepare, and each chart names it once its rows cover its view
//   S2 a text that has not held names nothing and warms nothing; a newer text supersedes the older (the older never names)
//   S3 a chart that moved to another symbol meanwhile is not named for; the one still on it is
//   S4 the security the chart already shows, or no chart registered: nothing at all
//   S5 rows short of the view: a D/W/M chart is named once its deep history joined (or nothing more is coming), not before
//   S6 CONTROL of S1: a text no authority calls a ticker ('unknown') names nothing
//   S7 a coin is warmed on every hour (it has no session); a stock on the chart's own
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('./barStoreSwitch', () => ({ BARSTORE: true }))
const st = vi.hoisted(() => ({ rows: 5000, more: false, warm: 'network', deep: null }))
const warmTypedSymbol = vi.hoisted(() => vi.fn())
const prepareTypedDaily = vi.hoisted(() => vi.fn(() => Promise.resolve('current')))
vi.mock('../../data/barStore/prefetch', () => ({
  warmTypedSymbol, prepareTypedDaily,
  heldRows: () => st.rows, heldPaints: () => true, deepPending: () => st.more,
  deepJoinedFor: () => st.deep || Promise.resolve(), lakeJoined: () => Promise.resolve(),
}))
const publishTypedNext = vi.hoisted(() => vi.fn())
vi.mock('./neighborFrames', () => ({ publishTypedNext, typedNextFor: () => null }))

const { registerTypedChart, __resetSoloTypedForTests } = await import('./soloTyped')
const { typedSoloCharts } = await import('./soloPrime')
const { TYPED_LOCAL_SETTLE_MS } = await import('./typedLocal')

const chart = (sym, tf) => {
  const c = { sym, tf, ext: undefined, member: {} }
  return { c, off: registerTypedChart({ now: () => c }) }
}
const settle = async () => {
  await vi.advanceTimersByTimeAsync(TYPED_LOCAL_SETTLE_MS)
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  __resetSoloTypedForTests()
  st.rows = 5000; st.more = false; st.warm = 'network'; st.deep = null
  warmTypedSymbol.mockReset(); warmTypedSymbol.mockImplementation(() => Promise.resolve(st.warm))
  prepareTypedDaily.mockClear(); publishTypedNext.mockClear()
})
afterEach(() => { __resetSoloTypedForTests(); vi.useRealTimers() })

describe('soloTyped: the command line names the Terminal charts\' next security', () => {
  it('S1 once the text holds: one warm for every chart, each D/W/M prepare, each chart named', async () => {
    chart('AAPL', 'D'); chart('AAPL', 'W')
    typedSoloCharts('nvda')
    await settle()
    expect(warmTypedSymbol).toHaveBeenCalledTimes(1)
    expect(warmTypedSymbol.mock.calls[0][0]).toBe('NVDA')
    expect(warmTypedSymbol.mock.calls[0][1]).toBe('D')
    expect(warmTypedSymbol.mock.calls[0][2].alsoTfs).toEqual(['W'])
    expect(prepareTypedDaily.mock.calls.map((c) => [c[0], c[1]])).toEqual([['NVDA', 'D'], ['NVDA', 'W']])
    expect(publishTypedNext.mock.calls).toEqual([['AAPL', 'NVDA'], ['AAPL', 'NVDA']])
  })

  it('S2 a text that has not held does nothing; a newer text supersedes the older', async () => {
    chart('AAPL', 'D')
    typedSoloCharts('N')
    await vi.advanceTimersByTimeAsync(TYPED_LOCAL_SETTLE_MS - 10)
    expect(warmTypedSymbol).not.toHaveBeenCalled()
    typedSoloCharts('NVDA')
    await settle()
    expect(warmTypedSymbol.mock.calls.map((c) => c[0])).toEqual(['NVDA'])
    expect(publishTypedNext.mock.calls).toEqual([['AAPL', 'NVDA']])
    // a warm still in flight when the next text arrives never names its text
    let done = null
    warmTypedSymbol.mockImplementationOnce(() => new Promise((r) => { done = r }))
    publishTypedNext.mockClear()
    typedSoloCharts('TSLA')
    await settle()
    typedSoloCharts(null)
    done('network')
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(publishTypedNext).not.toHaveBeenCalled()
  })

  it('S3 a chart that moved meanwhile is not named for; the one still on its symbol is', async () => {
    const a = chart('AAPL', 'D')
    chart('AAPL', 'W')
    let done = null
    warmTypedSymbol.mockImplementationOnce(() => new Promise((r) => { done = r }))
    typedSoloCharts('NVDA')
    await settle()
    a.c.sym = 'MSFT'
    done('network')
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(publishTypedNext.mock.calls).toEqual([['AAPL', 'NVDA']])
  })

  it('S4 the security already shown, or no chart: nothing', async () => {
    typedSoloCharts('NVDA')
    await settle()
    expect(warmTypedSymbol).not.toHaveBeenCalled()
    const a = chart('NVDA', 'D')
    typedSoloCharts('NVDA')
    await settle()
    expect(warmTypedSymbol).not.toHaveBeenCalled()
    a.off()
    chart('AAPL', 'D')
    typedSoloCharts('NVDA')
    await settle()
    expect(warmTypedSymbol).toHaveBeenCalledTimes(1)
  })

  it('S5 short of the view, a D chart is named once its deep history joined', async () => {
    chart('AAPL', 'D')
    st.rows = 10; st.more = true
    let joined = null
    st.deep = new Promise((r) => { joined = r })
    typedSoloCharts('NVDA')
    await settle()
    expect(publishTypedNext).not.toHaveBeenCalled()
    st.rows = 5000
    joined()
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(publishTypedNext.mock.calls).toEqual([['AAPL', 'NVDA']])
  })

  it('S6 CONTROL: a text no authority calls a ticker names nothing', async () => {
    chart('AAPL', 'D')
    st.warm = 'unknown'
    typedSoloCharts('ZZZQ')
    await settle()
    expect(warmTypedSymbol).toHaveBeenCalledTimes(1)
    expect(publishTypedNext).not.toHaveBeenCalled()
  })

  it('S7 a coin on every hour, a stock on the chart\'s own session', async () => {
    chart('AAPL', '60').c.ext = false
    for (const s of ['SOLUSD', 'NVDA']) { typedSoloCharts(s); await settle() }
    expect(warmTypedSymbol.mock.calls.map((c) => [c[0], c[2].showExtended])).toEqual([['SOLUSD', true], ['NVDA', false]])
  })
})
