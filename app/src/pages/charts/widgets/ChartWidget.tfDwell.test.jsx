// ⭐ (lane C, zero-network PR 1.5, goal A4) THE CHART'S OWN TIMEFRAME DWELL. A chart that rests TF_DWELL_MS on a symbol
// and timeframe warms every OTHER timeframe on its bar (a custom code as its native base: 4h / 2h -> 60, 45m -> 15), the
// member's habitual next timeframes first; never before the page's first chart paint, never in replay; a press on the
// bar records the habit. On the REAL ChartWidget + ChartPane; StockChart is a stub.
// (P2) after the dwell the two habitual timeframes' INTRADAY keys are KEPT (store.keepKey: pinned, no stream) and
// lake-seeded (not awaited); released on the next press and when the page hides; never at a date or in replay.
// (2026-12-14) at the stay (TF_DEPTH_DWELL_MS) the intraday timeframes' TAILS are kept current too (prefetch keepTails),
// released when the timeframe changes.
import { render, cleanup, act } from '@testing-library/react'
import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { WidgetDoorContext } from '../widgetDoors'
import { BoardVisibilityContext } from '../../../components/chart/boardVisibility'

const captured = vi.hoisted(() => ({ props: null, warms: [], paintCbs: [], painted: false, keeps: [], seeds: [], tails: [] }))
vi.mock('../../../components/chart/barStoreSwitch', async (orig) => ({ ...(await orig()), BARSTORE: true }))
vi.mock('../../../data/barStore/index', async (orig) => {
  const m = await orig()
  const keepKey = (key) => { const w = { key, released: false }; captured.keeps.push(w); const off = () => { w.released = true }; if (captured.refuse) off.refused = true; return off }
  const lakeSeed = (key, o) => { captured.seeds.push({ key, o }); return Promise.resolve(false) }
  // the real store, its keepKey / lakeSeed observed (the replay path reads the store too)
  return { ...m, getBarStore: () => new Proxy(m.getBarStore(), { get: (t, k) => (k === 'keepKey' ? keepKey : k === 'lakeSeed' ? lakeSeed : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) }) }
})
vi.mock('../../../components/StockChart', () => ({
  default: (props) => { captured.props = props; return <span data-testid="chart-sym">{props.sym}</span> },
}))
vi.mock('../../../components/chart/SymbolSearch', () => ({ default: () => <span>search</span> }))
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, setPrefMerged: () => {}, loading: false }), parsePref: (_r, f) => f }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null, prefetchTickerMeta: () => {} }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../utils/barsWarm', async (orig) => ({
  ...(await orig()),
  prefetchAllTimeframes: (sym, o) => { captured.warms.push({ sym, tfs: o && o.tfs, edge: o && o.edge, signal: o && o.signal, ownSignal: o && o.ownSignal }) },
  keepTails: (sym, tfs, o) => { captured.tails.push({ sym, tfs, signal: o && o.signal }); return () => {} },
}))
vi.mock('../../../lib/firstChartPaint', async (orig) => ({
  ...(await orig()),
  whenFirstChartPainted: (fn) => { if (captured.painted) fn(); else captured.paintCbs.push(fn); return () => {} },
}))

import ChartWidget, { TF_DWELL_MS, TF_DEPTH_DWELL_MS, TAIL_WARM_SYMS_MAX, __resetTailWarmForTests, __fillTailWarmForTests } from './ChartWidget'
import { __resetTfHabitForTests, habitualTfs } from '../../../components/chart/tfHabit'
import { MAX_WAIT_MS } from '../../../utils/afterPaint'
import { __setPressLeftWorkForTests } from '../../../components/chart/pressSwitch'

const BAR = ['1', '5', '15', '45', '60', '240', 'D', 'W']
const ctl = { setOpts: null }
function Wrap({ initialOpts, replayCutoff = null, sym = 'NVDA' }) {
  const [opts, setOpts] = useState(initialOpts)
  useEffect(() => { ctl.setOpts = setOpts }, [])
  const value = {
    groupSyms: { A: sym, B: null, C: null, D: null }, setGroupSym: () => {}, chartsTheme: 'default', replayCutoff,
    crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null }, chartApiById: { current: new Map() },
  }
  return (
    <MemoryRouter initialEntries={['/charts']}>
      <WorkspaceContext.Provider value={value}>
        <WidgetDoorContext.Provider value="w1">
          <ChartWidget color="A" chartId="w1" opts={opts} onOptsChange={(o) => setOpts(o)} />
        </WidgetDoorContext.Provider>
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}
const optsFor = (tf) => ({ tf, settings: { header: { timeframes: BAR } } })

beforeEach(() => {
  vi.useFakeTimers()
  __resetTfHabitForTests()
  __resetTailWarmForTests()
  captured.warms.length = 0; captured.paintCbs.length = 0; captured.painted = true; captured.props = null; captured.keeps.length = 0; captured.seeds.length = 0; captured.tails.length = 0
})
afterEach(() => { cleanup(); vi.useRealTimers() })

test('after the dwell: every other timeframe on the bar, as native bases, the habitual ones first, the current base left out', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  expect(captured.warms).toHaveLength(0)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS - 5) })
  expect(captured.warms).toHaveLength(0)           // not before the dwell
  act(() => { vi.advanceTimersByTime(10) })
  // (2026-12-05) at the dwell: D / W / M only. The intraday histories wait for a member who stays (TF_DEPTH_DWELL_MS).
  const deep = () => captured.warms.filter((w) => w.edge === true)
  expect(deep()).toHaveLength(1)
  expect(deep()[0].sym).toBe('NVDA')
  expect(deep()[0].tfs).toEqual(['W'])
  act(() => { vi.advanceTimersByTime(TF_DEPTH_DWELL_MS - TF_DWELL_MS - 20) })
  expect(deep()).toHaveLength(1)                   // not before the stay
  act(() => { vi.advanceTimersByTime(40) })
  expect(deep()).toHaveLength(2)
  // no history: D's bar neighbours first (4h -> its base 60), then the rest; 45m -> 15; D itself left out
  expect(deep()[1].tfs[0]).toBe('60')
  expect([...deep()[1].tfs].sort()).toEqual(['1', '15', '5', '60'].sort())
})

test("(2026-12-14, red first) at the stay the intraday timeframes' tails are kept current; a timeframe press releases them", () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DEPTH_DWELL_MS - 5) })
  expect(captured.tails, 'not before the member stays').toHaveLength(0)
  act(() => { vi.advanceTimersByTime(10) })
  expect(captured.tails.map((t) => [t.sym, [...t.tfs].sort()])).toEqual([['NVDA', ['1', '15', '5', '60']]])
  const first = captured.tails[0].signal
  expect(first.aborted).toBe(false)
  act(() => { ctl.setOpts(optsFor('5')) })
  act(() => { vi.advanceTimersByTime(MAX_WAIT_MS + 5) })
  expect(first.aborted, 'the press released them').toBe(true)
  act(() => { vi.advanceTimersByTime(TF_DEPTH_DWELL_MS + 5) })
  expect(captured.tails.at(-1).tfs, 'the timeframe now on screen is not kept').not.toContain('5')
})

test('(2026-12-05) left between the dwell and the stay: the intraday histories of what was left are never asked', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  const intraday = () => captured.warms.filter((w) => w.edge === true && w.tfs.some((t) => !['D', 'W', 'M'].includes(t)))
  expect(intraday()).toHaveLength(0)
  act(() => { ctl.setOpts(optsFor('W')) })                         // the member left before the stay
  // the left chart's stay would have come due 700 ms after its dwell; the new one's is 1000 ms after the leave
  act(() => { vi.advanceTimersByTime(TF_DEPTH_DWELL_MS - 100) })
  expect(intraday()).toHaveLength(0)
  act(() => { vi.advanceTimersByTime(200) })
  expect(intraday()).toHaveLength(1)                               // CONTROL: the chart it stayed on does get them
})

test('(review of #2996, F1) device + edge only (edge: true), and leaving the symbol aborts the dwell signal', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  const w = captured.warms[0]
  expect(w.edge).toBe(true)
  expect(w.signal.aborted).toBe(false)
  act(() => { ctl.setOpts(optsFor('W')) })   // the member left (the timeframe moved on)
  // ⚡ (2026-12-14, the flip floor) the abort waits for the press's paint (ChartWidget abortAfterPaint): never inside it
  expect(w.signal.aborted, 'the press aborted the dwell inside its own task').toBe(false)
  act(() => { vi.advanceTimersByTime(MAX_WAIT_MS + 5) })
  expect(w.signal.aborted).toBe(true)
})

// ⛔⛔ (2026-12-02, cloud rig 46899862966) the dwell hands the SYMBOL's signal too (`ownSignal`): the shown symbol's D / W / M
// histories ride it, so the timeframe press that needs one does not abort it; leaving the symbol does
test("O1 (red first) the dwell passes the symbol's signal: a timeframe press does not abort it, the widget going does", () => {
  const { unmount } = render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  const w = captured.warms[0]
  expect(w.ownSignal, 'no symbol signal handed to the warm').toBeTruthy()
  expect(w.ownSignal).not.toBe(w.signal)
  act(() => { ctl.setOpts(optsFor('W')) })   // a timeframe press
  act(() => { vi.advanceTimersByTime(MAX_WAIT_MS + 5) })   // (after the press's paint: abortAfterPaint)
  expect(w.signal.aborted, "CONTROL: the dwell's own signal is aborted by the press").toBe(true)
  expect(w.ownSignal.aborted).toBe(false)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.warms.filter((x) => x.edge === true).at(-1).ownSignal, 'one controller per symbol').toBe(w.ownSignal)
  unmount()
  expect(w.ownSignal.aborted).toBe(true)
})

test('a timeframe press records the habit, and the next dwell warms that timeframe first', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  act(() => { captured.props.onTfChange?.('45') })     // the bar's own press (StockChart's onTfChange is the same setTf)
  expect(habitualTfs('D', { k: 1 })).toEqual(['45'])
  captured.warms.length = 0
  act(() => { ctl.setOpts(optsFor('D')) })              // back on D
  act(() => { vi.advanceTimersByTime(TF_DEPTH_DWELL_MS + 5) })
  expect(captured.warms.filter((w) => w.edge === true).at(-1).tfs[0]).toBe('15')      // 45m's base, first (the stay's intraday warm)
})

test('a symbol held for less than the dwell warms nothing for it', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS / 2) })
  act(() => { ctl.setOpts(optsFor('W')) })
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS / 2) })
  expect(captured.warms).toHaveLength(0)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS) })
  expect(captured.warms).toHaveLength(1)
  expect(captured.warms[0].tfs).not.toContain('W')
})

test('never before the first chart paint: queued, then run once it has painted', () => {
  captured.painted = false
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.warms).toHaveLength(0)
  expect(captured.paintCbs.length).toBeGreaterThanOrEqual(1)   // the warm (and P2's keep) wait for the paint
  act(() => { for (const f of captured.paintCbs) f() })
  expect(captured.warms).toHaveLength(1)
})

test('CONTROL: in replay the chart warms nothing here (the replay warm owns its timeframes)', () => {
  render(<Wrap initialOpts={optsFor('D')} replayCutoff="2020-03-16" />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS * 3) })
  expect(captured.warms).toHaveLength(0)
})

test('(P2) after the dwell the habitual INTRADAY key is kept and lake-seeded (not awaited), released on the next press', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS - 5) })
  expect(captured.keeps).toHaveLength(0)                         // not before the dwell
  act(() => { vi.advanceTimersByTime(10) })
  // D's habitual next timeframes: W (a date key: not kept) and 4h (its native base 60): one keep, the 60m key
  expect(captured.keeps).toHaveLength(1)
  expect(captured.keeps[0].key).toMatch(/_60/)
  expect(captured.seeds.map((x) => x.key)).toEqual([captured.keeps[0].key])
  expect(captured.seeds[0].o?.awaited).toBeFalsy()
  act(() => { ctl.setOpts(optsFor('W')) })                       // the member pressed on: released
  expect(captured.keeps[0].released).toBe(true)
})

test('(2026-12-30, lib/leftWork.js; red first) the kept timeframe\'s load ends a grace after the member left the ticker, never at a timeframe press', async () => {
  const { LEFT_GRACE_MS } = await import('../../../lib/leftWork')
  __setPressLeftWorkForTests(true)
  try {
    const { rerender } = render(<Wrap initialOpts={optsFor('D')} sym="NVDA" />)
    act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
    const { o } = captured.seeds[0]
    expect(o?.own, 'joined like a typed ticker\'s rows, not like a background load').toBe(true)
    expect(o.signal.aborted).toBe(false)
    // 4h is drawn from the 60m rows being loaded, and keeps nothing itself (its next ones: 60m, the same rows, and D)
    const n = captured.seeds.length
    act(() => { ctl.setOpts(optsFor('240')) })
    act(() => { vi.advanceTimersByTime(LEFT_GRACE_MS * 3) })
    expect(captured.seeds.length, 'NON-VACUITY: no other load holds the ticker').toBe(n)
    expect(o.signal.aborted, 'a timeframe press ended the load it is about to need').toBe(false)
    rerender(<Wrap initialOpts={optsFor('D')} sym="AMD" />)
    for (let i = 0; i < 100 && captured.props.sym !== 'AMD'; i++) act(() => { vi.advanceTimersByTime(50) })   // (useSymbolHandoff)
    expect(captured.props.sym, 'NON-VACUITY: the chart is on the next ticker').toBe('AMD')
    act(() => { vi.advanceTimersByTime(LEFT_GRACE_MS - 100) })
    expect(o.signal.aborted, 'ended before the grace').toBe(false)
    act(() => { vi.advanceTimersByTime(200) })
    expect(o.signal.aborted, 'the load of a ticker left goes on').toBe(true)
    act(() => { ctl.setOpts(optsFor('D')) })
    act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 50) })
    const later = captured.seeds.filter((x) => /AMD/.test(x.key))
    expect(later.length, 'NON-VACUITY: the next ticker keeps its own').toBeGreaterThan(0)
    expect(later[0].o.signal.aborted).toBe(false)
  } finally { __setPressLeftWorkForTests(null) }
})

test('(2026-12-30) CONTROL the switch off: the load is asked without a signal, as before', () => {
  __setPressLeftWorkForTests(false)
  try {
    render(<Wrap initialOpts={optsFor('D')} />)
    act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
    expect(captured.seeds).toHaveLength(1)
    expect(captured.seeds[0].o).toBe(undefined)
  } finally { __setPressLeftWorkForTests(null) }
})

test('(P2) a hidden page keeps nothing: the keeps are released when the page hides', async () => {
  const { setDeskHidden } = await import('../../../lib/deskVisibility')
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.keeps).toHaveLength(1)
  act(() => { setDeskHidden(true) })
  expect(captured.keeps[0].released).toBe(true)
  act(() => { setDeskHidden(false) })
  // (review of #3063) shown again: kept again, and joined again
  expect(captured.keeps).toHaveLength(2)
  expect(captured.keeps[1].released).toBe(false)
  expect(captured.seeds).toHaveLength(2)
})

test('(P2) a refused keep is not lake-seeded (its join would land in a key the LRU may drop)', () => {
  captured.refuse = true
  try {
    render(<Wrap initialOpts={optsFor('D')} />)
    act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
    expect(captured.keeps).toHaveLength(1)
    expect(captured.seeds).toHaveLength(0)
  } finally { captured.refuse = false }
})

test('(P2) CONTROL: nothing kept in replay', () => {
  render(<Wrap initialOpts={optsFor('D')} replayCutoff="2020-03-16" />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS * 3) })
  expect(captured.keeps).toHaveLength(0)
})

// ⭐ (2026-12-01, the 40 ms scoreboard: a first 1m press from D waited 437 ms on the network) in idle time after the dwell,
// the SHOWN symbol's intraday timeframes on its bar get their TAIL (edge: 'tail'), once per symbol a page load, capped
const tailWarms = () => captured.warms.filter((w) => w.edge === 'tail')
test('T1 (red first) after the dwell, in idle time: the intraday bases tail-warmed, the date ones not', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(tailWarms(), 'NON-VACUITY: not before the idle moment').toHaveLength(0)
  act(() => { vi.advanceTimersByTime(3500) })
  expect(tailWarms()).toHaveLength(1)
  const w = tailWarms()[0]
  expect(w.sym).toBe('NVDA')
  expect([...w.tfs].sort()).toEqual(['1', '15', '5', '60'].sort())
})
test('T2 each symbol once a page load; leaving before the idle moment warms nothing', () => {
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  act(() => { ctl.setOpts(optsFor('W')) })           // left before idle time
  act(() => { vi.advanceTimersByTime(3500) })
  const n = tailWarms().length
  expect(n, 'the W dwell (same symbol) tail-warms once').toBe(1)
  act(() => { ctl.setOpts(optsFor('D')) })
  act(() => { vi.advanceTimersByTime(4000) })
  expect(tailWarms().length, 'the same symbol was tail-warmed twice').toBe(1)
})
// ⚡ (2026-12-01, the owner board's scoreboard 46714318726: the first 1m press of every walk 385-556 ms, the second 74-91)
test('T2b a timeframe press does not abort the tails warm; leaving the symbol or the widget does', () => {
  const r = render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 3500) })
  expect(tailWarms()).toHaveLength(1)
  const sig = tailWarms()[0].signal
  expect(sig, 'NON-VACUITY: the warm carries a signal').toBeTruthy()
  act(() => { ctl.setOpts(optsFor('W')) })          // a press on the same symbol: the walk's next timeframe
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 3500) })
  act(() => { ctl.setOpts(optsFor('5')) })
  expect(sig.aborted, 'a timeframe press dropped the tails warm').toBe(false)
  r.unmount()
  expect(sig.aborted, 'the widget went and its warm kept running').toBe(true)
})
test('T3 the cap: past TAIL_WARM_SYMS_MAX symbols a page load, no tail warm', () => {
  __fillTailWarmForTests(TAIL_WARM_SYMS_MAX)
  render(<Wrap initialOpts={optsFor('D')} />)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 4000) })
  expect(captured.warms.length, 'NON-VACUITY: the dwell warm still ran').toBeGreaterThan(0)
  expect(tailWarms()).toHaveLength(0)
})

// (review of #3709) nothing aborts the symbol's signal when a kept board hides: a hidden board's chart asks nothing
function layerVis(state) {
  const subs = new Set()
  const vis = { layer: true, state, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) }, set: (s) => { vis.state = s; for (const fn of [...subs]) fn() } }
  return vis
}
test('O2 (red first) a chart on a HIDDEN board warms nothing at its dwell; shown, it dwells and warms once', () => {
  const vis = layerVis('hidden')
  render(<BoardVisibilityContext.Provider value={vis}><Wrap initialOpts={optsFor('D')} /></BoardVisibilityContext.Provider>)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS * 4) })
  expect(captured.warms, 'a hidden board asked its timeframes').toHaveLength(0)
  act(() => { vis.set('visible') })
  expect(captured.warms).toHaveLength(0)            // a dwell, not at once
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.warms.filter((x) => x.edge === true)).toHaveLength(1)
  act(() => { vis.set('hidden') }); act(() => { vis.set('visible') })
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.warms.filter((x) => x.edge === true), 'asked again at every show').toHaveLength(1)
})
test('O3 CONTROL: a shown layer board dwells as a board with no layer does', () => {
  render(<BoardVisibilityContext.Provider value={layerVis('visible')}><Wrap initialOpts={optsFor('D')} /></BoardVisibilityContext.Provider>)
  act(() => { vi.advanceTimersByTime(TF_DWELL_MS + 5) })
  expect(captured.warms.filter((x) => x.edge === true)).toHaveLength(1)
})
