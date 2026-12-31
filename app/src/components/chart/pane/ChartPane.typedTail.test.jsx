// ⭐⭐ (2026-12-14, the live pre-market sweep: 81 of 89 typed switches over 60 ms, each racing its own `since=` tail) THE
// PANE ASKS THE SWITCH TAILS WHEN THE TEXT IS A TICKER (ChartPane tailExact): its own key (prefetch.tailAhead, the typed
// lane) and, through its host (`onTypedTail`: ChartWidget, the linked group's), every linked chart's, without waiting for
// the origin gate. Told by the exact lanes only:
//   T1 the search's intent for text that IS the ticker (`meta.exact`): asked, at once, on the pane's timeframe and session
//   T2 CONTROL a told name that is no exact text (a completion, a candidate's top): nothing asked
//   T3 the exact lane (onTypedExact, device store on): asked too, beside the host's device reads
//   T4 a host that throws never breaks the pane's own warm
// (2026-12-29) ...and the ticker the text is most likely on its way to asks its tails (and goes on the live stream) before Enter:
//   T5 (red first) a decided name, a letter before the text is the ticker: the pane's and the host's, as the guess
//   T6 (red first) a name not decided: the one the text is most likely on its way to, before the one it already spells
//   T7 CONTROL one letter, the chart's own ticker, a text with no completions and a closed search: nothing
//   T8 (red first) a browser without the device store (a touch screen, a narrow window) is told the guess too, and reads and names nothing
//   T9 CONTROL ...and nothing for what T7 lists
//   T10 CONTROL a chart at a past date shows no live price: nothing, with the device store and without
//   T11 (red first, 2026-12-30) the other tickers the text may be are told right before the likeliest one asks, with the device store and without
import { cleanup, render } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'

const search = { props: [] }
const device = vi.hoisted(() => ({ on: true, warm: null }))
vi.mock('../SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { search.props.push(p); useImperativeHandle(ref, () => ({ openWith: () => {} })); return <span /> }) }
})
const storeWarm = vi.fn()
const tailAhead = vi.fn(() => Promise.resolve(false))
const typedBeside = vi.fn()
vi.mock('../../../data/barStore/prefetch', async (orig) => ({
  ...(await orig()),
  warmTypedSymbol: (...a) => storeWarm(...a),
  tailAhead: (...a) => tailAhead(...a),
  typedBeside: (...a) => typedBeside(...a),
  lakeJoined: () => Promise.resolve(false),
  heldRows: () => 0,
  deviceWarm: (...a) => { device.warm?.(...a); return Promise.resolve(true) },
  devicePaints: () => true,
  heldPaints: () => false,
}))
vi.mock('../../../utils/prefetchBars', async (orig) => ({ ...(await orig()), warmTypedSymbol: () => {} }))
vi.mock('../../../data/deviceStore/switch', async (orig) => ({ ...(await orig()), deviceStoreEnabled: () => device.on }))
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
beforeEach(() => { search.props.length = 0; storeWarm.mockReset(); tailAhead.mockClear(); typedBeside.mockClear(); device.on = true; device.warm = vi.fn() })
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
const guess = { showExtended: expect.any(Boolean), lane: 'guess' }
test('T5 (red first) a decided name asks its tails with the key that decides it, the pane\'s own and the linked charts\'', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['AMZN', 'AMZU'], { decided: true })          // "AMZ"
  expect(tailAhead.mock.calls).toEqual([['AMZN', '5', guess]])
  expect(host.mock.calls).toEqual([['AMZN', true]])
})

test('T6 (red first) a name not decided asks them too: the one the text is most likely on its way to', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['AMZN', 'AMAT', 'AMD'])                      // "AM": its best completion
  typing().onTypedLocal(['AAP', 'AAPL'], { ahead: 'AAPL' })           // "AAP" is a ticker, and most likely on its way to AAPL
  expect(tailAhead.mock.calls).toEqual([['AMZN', '5', guess], ['AAPL', '5', guess]])
  expect(host.mock.calls).toEqual([['AMZN', true], ['AAPL', true]])
})

test('T7 CONTROL one letter, the chart\'s own ticker, an emptied text and a closed search: nothing', () => {
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['T'])
  typing().onTypedLocal(['NVDA'])
  typing().onTypedLocal([])
  typing().onTypedLocal(null, { selected: true })
  expect([tailAhead, host].map((f) => f.mock.calls)).toEqual([[], []])
})

test('T8 (red first) without the device store the guess is told all the same, and nothing of the device is read', async () => {
  device.on = false
  const host = vi.fn()
  const prime = vi.fn()
  pane({ onTypedTail: host, onTypedIntent: prime })
  typing().onTypedLocal(['AA', 'AAPL', 'AAL'], { ahead: 'AAPL' })
  typing().onTypedLocal(['AMZN', 'AMZU'], { decided: true })
  await new Promise((r) => setTimeout(r, 120))
  expect(tailAhead.mock.calls).toEqual([['AAPL', '5', guess], ['AMZN', '5', guess]])
  expect(host.mock.calls).toEqual([['AAPL', true], ['AMZN', true]])
  expect([device.warm, prime].map((f) => f.mock.calls), 'no copy of this browser is read, for this chart or the linked ones').toEqual([[], []])
})

test('T9 CONTROL without the device store: one letter, the chart\'s own ticker, an emptied text and a closed search: nothing', () => {
  device.on = false
  const host = vi.fn()
  pane({ onTypedTail: host })
  expect(typeof search.props.at(-1).onTypedLocal, 'NON-VACUITY: the lane is there').toBe('function')
  typing().onTypedLocal(['T'])
  typing().onTypedLocal(['NVDA'])
  typing().onTypedLocal([])
  typing().onTypedLocal(null, { selected: true })
  expect([tailAhead, host].map((f) => f.mock.calls)).toEqual([[], []])
})

test.each([[true], [false]])('T10 CONTROL a chart at a past date: nothing (device store %s)', async (on) => {
  device.on = on
  const { PaintMemberContext } = await import('../paintLog')
  const { noteMemberDate } = await import('../viewDate')
  const member = {}
  const host = vi.fn()
  render(<PaintMemberContext.Provider value={member}><ChartPane sym="NVDA" tf="5" onTfChange={() => {}} onSymbolChange={vi.fn()} onTypedIntent={vi.fn()} onTypedTail={host} /></PaintMemberContext.Provider>)
  noteMemberDate(member, { rightMs: Date.UTC(2026, 9, 15, 12), width: 120, offset: 0, tf: '5' })
  typing().onTypedLocal(['AMZN', 'AMAT'])
  expect([tailAhead, host].map((f) => f.mock.calls)).toEqual([[], []])
  noteMemberDate(member, null)
  typing().onTypedLocal(['AMZN', 'AMAT'])
  expect(tailAhead.mock.calls, 'NON-VACUITY: at the present it is asked').toEqual([['AMZN', '5', guess]])
})

test.each([[true], [false]])('T11 (red first) the other tickers the text may be are told right before the likeliest one asks (device store %s)', (on) => {
  device.on = on
  const host = vi.fn()
  pane({ onTypedTail: host })
  typing().onTypedLocal(['BA', 'BAC', 'BABA'], { ahead: 'BAC' })      // "BA"
  typing().onTypedLocal(['BABA', 'BABX'], { decided: true })          // "BAB"
  typing().onTypedLocal(['T'])
  expect(typedBeside.mock.calls).toEqual([['BAC', ['BA', 'BABA']], ['BABA', ['BABX']]])
  expect(tailAhead.mock.calls).toEqual([['BAC', '5', guess], ['BABA', '5', guess]])
  const at = (f) => f.mock.invocationCallOrder
  expect([at(typedBeside)[0] < at(tailAhead)[0], at(tailAhead)[0] < at(typedBeside)[1], at(typedBeside)[1] < at(tailAhead)[1], at(typedBeside)[0] < at(host)[0]]).toEqual([true, true, true, true])
  // (2026-12-31) ...and the text's further completions, told for the live stream alone (`live`): nothing is read or asked of them
  device.warm.mockClear()
  typing().onTypedLocal(['CRM', 'CRWD', 'CRBG'], { live: ['CRM', 'CRWD', 'CRBG', 'CRS', 'CRBN'] })
  expect(typedBeside.mock.calls.at(-1)).toEqual(['CRM', ['CRWD', 'CRBG', 'CRS', 'CRBN']])
  expect([tailAhead, device.warm].flatMap((f) => f.mock.calls.map((c) => c[0])).filter((s) => ['CRS', 'CRBN'].includes(s))).toEqual([])
})
