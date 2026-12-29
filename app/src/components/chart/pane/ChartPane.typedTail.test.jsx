// ⭐⭐ (2026-12-14, the live pre-market sweep: 81 of 89 typed switches over 60 ms, each racing its own `since=` tail) THE
// PANE ASKS THE SWITCH TAILS WHEN THE TEXT IS A TICKER (ChartPane tailExact): its own key (prefetch.tailAhead, the typed
// lane) and, through its host (`onTypedTail`: ChartWidget, the linked group's), every linked chart's, without waiting for
// the origin gate. Told by the exact lanes only:
//   T1 the search's intent for text that IS the ticker (`meta.exact`): asked, at once, on the pane's timeframe and session
//   T2 CONTROL a told name that is no exact text (a completion, a candidate's top): nothing asked
//   T3 the exact lane (onTypedExact, device store on): asked too, beside the host's device reads
//   T4 a host that throws never breaks the pane's own warm
// (2026-12-29) ...and the charts of the ticker being typed go on the live stream before Enter (prefetch.liveAhead):
//   T5 (red first) a decided name: with its tails, the pane's and the host's
//   T6 (red first) a name not decided: on the stream only, as a guess: the one the text is most likely on its way to
//   T7 CONTROL one letter, the chart's own ticker, a text with no completions and a closed search: nothing
import { cleanup, render } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const search = { props: [] }
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { search.props.push(p); useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
const storeWarm = vi.fn()
const tailAhead = vi.fn(() => Promise.resolve(false))
const liveAhead = vi.fn()
vi.mock('../../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  warmTypedSymbol: (...a) => storeWarm(...a),
  tailAhead: (...a) => tailAhead(...a),
  liveAhead: (...a) => liveAhead(...a),
  lakeJoined: () => Promise.resolve(false),
  heldRows: () => 0,
  deviceWarm: () => Promise.resolve(true),
  devicePaints: () => true,
  heldPaints: () => false,
}))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), warmTypedSymbol: () => {} }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => true }))
vi.mock('../barStoreSwitch', () => ({ BARSTORE: true }))
vi.mock('../../StockChart', () => ({ default: () => <div data-testid="chart" /> }))
vi.mock('../ChartSettingsModal', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => <span /> }))
vi.mock('../../../pages/charts/widgets/TimeframeMenu', () => ({ default: () => <div /> }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/extSession', () => ({ getExtSessionCached: () => ({ session: 'post' }) }))

import ChartPane from './ChartPane'

const chartSearch = () => [...search.props].reverse().find((p) => typeof p.onTypedIntent === 'function')
beforeEach(() => { search.props.length = 0; storeWarm.mockReset(); tailAhead.mockClear(); liveAhead.mockClear() })
afterEach(() => { cleanup() })
const pane = (props = {}) => render(<ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} {...props} />)

test('T1 text that IS the ticker: the pane\'s own tail and the host\'s (the linked charts\') are asked at once', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  chartSearch().onTypedIntent('AMD', { originGate: new Promise(() => {}), exact: true })
  expect(tailAhead).toHaveBeenCalledTimes(1)
  expect(tailAhead).toHaveBeenCalledWith('AMD', '5', expect.objectContaining({ lane: 'typed', showExtended: expect.any(Boolean) }))
  expect(host.mock.calls).toEqual([['AMD', false]])
  expect(storeWarm, 'the chart\'s own typed warm still runs').toHaveBeenCalledWith('AMD', '5', expect.anything())
})

test('T2 CONTROL a told name that is not the exact text (a completion, the candidate pool\'s top): nothing asked', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  chartSearch().onTypedIntent('AMD', { originGate: null })
  chartSearch().onTypedIntent('AMZN')
  expect(storeWarm).toHaveBeenCalled()                               // (NON-VACUITY: the intents were handled)
  expect(tailAhead).not.toHaveBeenCalled()
  expect(host).not.toHaveBeenCalled()
})

test('T3 the exact lane (device store on) asks them too, beside the host\'s device reads', () => {
  const host = vi.fn()
  const prime = vi.fn()
  pane({ onTypedTail: host, onTypedIntent: prime })
  chartSearch().onTypedExact('AMD')
  expect(prime.mock.calls).toEqual([['AMD']])
  expect(tailAhead).toHaveBeenCalledWith('AMD', '5', expect.objectContaining({ lane: 'typed' }))
  expect(host.mock.calls).toEqual([['AMD', false]])
})

test('T4 a host that throws never breaks the pane\'s own warm', () => {
  pane({ onTypedTail: () => { throw new Error('host') } })
  expect(() => chartSearch().onTypedIntent('AMD', { originGate: null, exact: true })).not.toThrow()
  expect(storeWarm).toHaveBeenCalledWith('AMD', '5', expect.anything())
})

const typing = () => [...search.props].reverse().find((p) => typeof p.onTypedLocal === 'function')
test('T5 (red first) a decided name goes with its tails, the pane\'s own and the linked charts\'', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['AMD', 'AMDL'], { decided: true })
  expect(tailAhead.mock.calls).toEqual([['AMD', '5', { showExtended: expect.any(Boolean), lane: 'typed' }]])
  expect(host.mock.calls).toEqual([['AMD', false]])
  expect(liveAhead, 'tailAhead puts it on the stream itself').not.toHaveBeenCalled()
})

test('T6 (red first) a name not decided goes on the live stream only: the one the text is most likely on its way to', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['AMZN', 'AMAT', 'AMD'])                      // "AM": its best completion
  typing().onTypedLocal(['AAP', 'AAPL'], { ahead: 'AAPL' })           // "AAP" is a ticker, and most likely on its way to AAPL
  expect(liveAhead.mock.calls.map((c) => c.slice(0, 2))).toEqual([['AMZN', '5'], ['AAPL', '5']])
  expect(liveAhead.mock.calls[0][2]).toEqual({ showExtended: expect.any(Boolean), lane: 'typed' })
  expect(host.mock.calls).toEqual([['AMZN', true], ['AAPL', true]])
  expect(tailAhead, 'no request for a guess').not.toHaveBeenCalled()
})

test('T7 CONTROL one letter, the chart\'s own ticker, an emptied text and a closed search: nothing', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['T'])
  typing().onTypedLocal(['NVDA'])
  typing().onTypedLocal([])
  typing().onTypedLocal(null, { selected: true })
  expect([liveAhead, tailAhead, host].map((f) => f.mock.calls)).toEqual([[], [], []])
})
