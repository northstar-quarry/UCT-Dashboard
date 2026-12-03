// ⭐ (E1, 2026-11-29) THE SESSION FLIP AT THE WIDGET (components/chart/useDoubleBuffer.js `stores`, ChartWidget's
// per-layer settings and sinks). The cost the flip removes was React's sync click render of EVERY layer's chart in the
// new session (run 46296465677: 48-62 ms); the catch the design named: every layer gets the same stored settings, so a
// session press re-rendered all of them inside the click.
//   WE1 three layers on an intraday chart with a list: the row ahead in one hidden layer, the front in the OTHER session
//       in the other (its chart draws the blob the toggle writes)
//   WE2 a press of the session button: the layer that held the other session is SHOWN, and NO layer's chart renders in
//       the click (the front's, the shown one's, the row ahead's: none); after the paint the row ahead takes the new
//       session (it renders then, not in the click); the widget's settings say the new session
//   WE3 CONTROL, the switch off (today's path): the same press renders the front's chart AND the row ahead's in the click
//   WE4 the press back flips to the old front, no chart rendered in the click
//   WE5 a hidden forced layer's own settings write (never a member's: it is inert) keeps the widget's session
import { render, act, fireEvent, within } from '@testing-library/react'
import { Profiler, useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

// The cache the handoff consults. Driven per-test so a symbol can be made
// current, hours-stale, or absent.
const memState = new Map()
vi.mock('../../../utils/barsMemCache', () => ({
  memPeek: (sym, tf) => memState.get(`${sym}_${tf}`) ?? null,
  memHas: (sym, tf) => memState.has(`${sym}_${tf}`),
  memPut: () => {},
}))
vi.mock('../../../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
const prefetchMock = vi.fn()
// `prepareForDisplay` resolves with the OUTCOME; tests drive it per case so a
// degraded commit ('nodata'/'error') can be told apart from a successful one.
const prepareMock = vi.fn(async () => new Promise(() => {}))   // pending by default
vi.mock('../../../utils/prefetchBars', () => ({
  prefetchBarsToIDB: (...a) => prefetchMock(...a),
  prepareForDisplay: (...a) => prepareMock(...a),
  prepareDailyForDisplay: async () => 'current',
  prefetchReplayTimeframes: () => {},
}))

// Every identity-bearing child reports the symbol IT was given, so a mixed
// state is directly observable rather than inferred.
const renders = vi.hoisted(() => ({ bySym: {}, props: {}, storeBars: {}, unmounts: 0, mounts: 0, meta: null, feed: new Set(), reports: [] }))
// The chart: shows its symbol, and like StockChart REPORTS each committed pass to its layer (chart/layerPaint.js) with the
// bars the store gives its key at that commit, and publishes a date-nav API (a frame at the right edge, default zoom)
vi.mock('../../../components/StockChart', async () => {
  const { useContext, useLayoutEffect, useEffect, useRef, useReducer } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  const { BoardVisibilityContext: BVC, forwardWhileCurrent } = await import('../../../components/chart/boardVisibility')
  return {
    default: (props) => {
      const { sym, tf, onDateNavApi, replayCutoff, anchorDate, anchorWidth } = props
      renders.bySym[sym] = (renders.bySym[sym] || 0) + 1
      renders.total = (renders.total || 0) + 1
      ;(renders.props[sym] = renders.props[sym] || []).push(props)
      const report = useContext(LayerPaintContext)
      const latest = useRef(props)
      latest.current = props
      // like StockChart's base feed (useBarSnapshot on a CURRENT layer): the store's change re-renders the chart, in idle
      // time while its layer is hidden (forwardWhileCurrent)
      const vis = useContext(BVC)
      const [, bump] = useReducer((x) => x + 1, 0)
      useEffect(() => {
        const f = forwardWhileCurrent(vis, () => bump())
        renders.feed.add(f.cb)
        return () => { renders.feed.delete(f.cb); f.stop() }
      }, [vis])
      useLayoutEffect(() => {
        const bars = renders.storeBars[`${sym}@${tf}`] ?? renders.storeBars[sym]
        const ext = !!(props.settingsOverride?.extendedHoursShading ?? true)
        renders.reports.push({ sym, tf, ext, settings: props.settingsOverride })
        report?.({ sym, tf, ext, bars, cutoff: replayCutoff || null, anchor: anchorWidth ? `${anchorDate}|${anchorWidth}` : null })
      })
      useLayoutEffect(() => { renders.mounts += 1; return () => { renders.unmounts += 1 } }, [])
      useEffect(() => {
        if (typeof onDateNavApi !== 'function') return undefined
        const m = { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } }
        onDateNavApi({ getDateMeta: () => (typeof renders.meta === 'function' ? renders.meta(latest.current) : renders.meta) || m, restoreView: () => {}, stepBar: () => {}, goToDate: () => {}, goToYear: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return <span data-testid="chart-sym">{sym}</span>
    },
  }
})
/** The props that changed between a symbol's chart renders (what made the memo render it). */
const changedProps = (sym) => {
  const list = renders.props[sym] || []
  const out = []
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1], b = list[i]
    const keys = new Set([...Object.keys(a), ...Object.keys(b)])
    out.push([...keys].filter((k) => !Object.is(a[k], b[k])))
  }
  return JSON.stringify(out)
}
// (2026-11-30) each pane instance's `onStore` at every widget render (the real pane, wrapped): WE9
const paneStores = vi.hoisted(() => new Map())
vi.mock('../../../components/chart/pane/ChartPane', async (orig) => {
  const m = await orig()
  const Real = m.default
  const { forwardRef, useRef } = await import('react')
  return {
    ...m,
    default: forwardRef((p, ref) => {
      const id = useRef(null)
      if (!id.current) id.current = {}
      const list = paneStores.get(id.current) || []
      list.push(p.onStore)
      paneStores.set(id.current, list)
      return <Real {...p} ref={ref} />
    }),
  }
})
vi.mock('./ChartDetailDock', () => ({
  default: ({ sym, children }) => (<><span data-testid="dock-sym">{sym}</span>{children}</>),
}))
// The header's search: like SymbolSearch, its input sits in a PORTAL (outside the layer), and a submit hides that portal
// root before it calls onSymbolChange (SymbolSearch.submit)
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle, useRef } = await import('react')
  const { createPortal } = await import('react-dom')
  return {
    default: forwardRef((p, ref) => {
      useImperativeHandle(ref, () => ({ openWith: () => {} }))
      const root = useRef(null)
      const submit = (e) => {
        e.preventDefault()
        if (root.current) root.current.style.display = 'none'
        p.onSymbolChange?.(e.currentTarget.elements.q.value.toUpperCase())
      }
      return (
        <>
          <span>search</span>
          {createPortal(<div ref={root}><form data-testid={`search-${p.sym}`} onSubmit={submit}><input name="q" aria-label={`search ${p.sym}`} /></form></div>, document.body)}
        </>
      )
    }),
  }
})
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => <span>share</span> }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => <span>clock</span> }))
vi.mock('./ChartDayGain', () => ({ default: () => <span>gain</span> }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/useFundamentalSnapshot', () => ({ default: () => ({ data: null, isLoading: false }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useTickerMeta', () => ({ default: () => null }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
// (review of #2947, H2) the date's window warm the widget asks for (components/chart/useDateWindowWarm.js has its rails)
const dateWarms = vi.hoisted(() => [])
vi.mock('../../../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: (a) => { dateWarms.push(a) } }))


import ChartWidget from './ChartWidget'
import { createGroupSymsStore } from '../groupSymsStore'
import * as nf from '../../../components/chart/neighborFrames'
import * as dbm from '../../../components/chart/doubleBuffer'
import { __setDoubleBufferBarsSourceForTests, __setDoubleBufferStoreForTests } from '../../../components/chart/useDoubleBuffer'
import { chartKeyFor } from '../../../components/chart/useBarSnapshotBars'
import { __resetKeptCatchUpForTests } from '../../../components/chart/boardVisibility'
import { HIDDEN_LAYER_SELECTOR } from '../../../components/chart/boardLayer'


const NOW = new Date('2026-09-16T15:55:00-04:00').getTime()
// the widget's settings as a toggle leaves them: a full blob, RTH, a 5m chart
const S0 = Object.freeze({ chartType: 'candles', extendedHoursShading: false, preset: 'custom', header: { timeframes: ['1', '5', '15'] } })
let optsNow = null
function WrapExt() {
  const [store] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  const [opts, setOpts] = useState({ tf: '5', settings: S0 })
  optsNow = opts
  const value = useMemo(() => ({
    groupSyms: store.get(), groupSymsStore: store, setGroupSym: (c, sv) => store.set((p) => ({ ...p, [c]: sv })),
    chartsTheme: 'default', crosshairBus: { emit: () => {}, subscribe: () => () => {} },
    aiSearchBus: { subscribe: () => () => {}, request: () => false }, activeChartRef: { current: null }, replayCutoff: null,
  }), [store])
  return (
    <MemoryRouter>
      <WorkspaceContext.Provider value={value}>
        <ChartWidget color="A" opts={opts} onOptsChange={(o) => setOpts(o)} />
      </WorkspaceContext.Provider>
    </MemoryRouter>
  )
}

const settle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const layers = () => [...document.querySelectorAll('[data-db-layer]')]
const front = () => document.querySelector('[data-db-layer="front"]')
const symIn = (el) => el?.querySelector('[data-testid="chart-sym"]')?.textContent ?? null
/** the session button of the shown layer's header */
const sessionButton = (on) => within(front()).getAllByRole('button').find((b) => (on ? /^(EXT|Extended Hours)$/ : /^(RTH|Regular Hours)$/).test(b.textContent.trim()))
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  __resetKeptCatchUpForTests()
  vi.stubGlobal('requestIdleCallback', undefined)
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['1', '5', '15']) renders.storeBars[`${s}@${tf}`] = Object.freeze([s, tf, 1])
  dbm.__setDoubleBufferForTests(true)
  dbm.__setThirdLayerForTests(true)
  dbm.__setExtFlipForTests(true)
  dbm.__resetSessionUseForTests(true)
  __setDoubleBufferStoreForTests(true)
  dbm.__resetDoubleBufferStatsForTests()
  __setDoubleBufferBarsSourceForTests((key) => {
    for (const sym of ['AAA', 'BBB', 'CCC']) for (const tf of ['1', '5', '15']) for (const ext of [false, true]) {
      if (chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false }) === key) return renders.storeBars[`${sym}@${tf}`]
    }
    return null
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  for (const k of Object.keys(renders.bySym)) delete renders.bySym[k]
  for (const k of Object.keys(renders.props)) delete renders.props[k]
  renders.total = 0
  renders.meta = null
  renders.reports.length = 0
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals()
  dbm.__setDoubleBufferForTests(null); dbm.__setThirdLayerForTests(null); dbm.__setFourthLayerForTests(null); dbm.__setExtFlipForTests(null); dbm.__resetSessionUseForTests(false)
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferStoreForTests(null)
})

async function ready() {
  render(<WrapExt />)
  await settle()
  await settle(2500)
  await settle(2500)   // (2026-12-02) one hidden layer is set at a time: the session layer is the third
}
// ⛔ (2026-12-02, rig bisect 46967272445) the fourth layer is OPT-IN (doubleBuffer.layerCount, `uct.fourthLayer` = '1'):
// WE1 and WE9 ask for it explicitly; WE1d is the default the member gets, three layers
test('WE1d the default, three layers: the row ahead, and the front in the OTHER session drawn with the toggle blob', async () => {
  await ready()
  expect(layers()).toHaveLength(3)
  const extAAA = (renders.props.AAA || []).filter((p) => p.settingsOverride?.extendedHoursShading === true)
  expect(extAAA.length, 'a hidden AAA chart draws the extended session').toBeGreaterThan(0)
  expect((renders.props.BBB || []).length, 'the row ahead is held').toBeGreaterThan(0)
})

test('WE1 four layers (opt-in): the two rows ahead, and the front in the OTHER session drawn with the toggle blob', async () => {
  dbm.__setFourthLayerForTests(true)
  await ready()
  expect(layers()).toHaveLength(4)
  const props = renders.props.AAA || []
  const extAAA = props.filter((p) => p.settingsOverride?.extendedHoursShading === true)
  expect(extAAA.length, 'a hidden AAA chart draws the extended session').toBeGreaterThan(0)
  expect(extAAA.at(-1).settingsOverride.preset).toBe('custom')
  expect((renders.props.BBB || []).length, 'the row ahead is held').toBeGreaterThan(0)
})

test('WE2 the session press SHOWS the prepared layer and renders NO chart in the click; the row ahead follows after the paint', async () => {
  await ready()
  const extLayerBefore = layers().find((el) => el.getAttribute('data-db-layer') === 'shadow' && symIn(el) === 'AAA')
  expect(extLayerBefore, 'the session layer exists').toBeTruthy()
  const bbbBefore = renders.bySym.BBB
  const n0 = renders.total
  act(() => { fireEvent.click(sessionButton(true)) })
  expect(optsNow.settings.extendedHoursShading, 'the widget now says extended').toBe(true)
  expect(front(), 'the very layer that held the extended session is shown').toBe(extLayerBefore)
  expect(renders.total - n0, `no chart rendered in the click (changed: AAA ${changedProps('AAA')})`).toBe(0)
  expect(dbm.extFlipStats()).toEqual({ flips: 1, fallbacks: 0 })
  await settle(2500)
  expect(renders.bySym.BBB, 'after the paint the row ahead takes the new session').toBeGreaterThan(bbbBefore)
  const bbb = (renders.props.BBB || []).at(-1)
  expect(bbb.settingsOverride.extendedHoursShading).toBe(true)
})

test('WE3 CONTROL, the switch off: today\'s path renders the front and the row ahead in the click', async () => {
  dbm.__setExtFlipForTests(false)
  await ready()
  const n0 = renders.total
  const bbbBefore = renders.bySym.BBB
  act(() => { fireEvent.click(sessionButton(true)) })
  expect(renders.total - n0, 'today renders charts in the click').toBeGreaterThanOrEqual(2)
  expect(renders.bySym.BBB, 'today the row ahead renders in the click').toBeGreaterThan(bbbBefore)
  expect(dbm.extFlipStats()).toEqual({ flips: 0, fallbacks: 0 })
})

test('WE4 the press back flips to the old front, no chart rendered in the click', async () => {
  await ready()
  const front0 = front()
  act(() => { fireEvent.click(sessionButton(true)) })
  await settle(2500)
  const n0 = renders.total
  act(() => { fireEvent.click(sessionButton(false)) })
  expect(front()).toBe(front0)
  expect(optsNow.settings.extendedHoursShading).toBe(false)
  expect(renders.total - n0, `no chart rendered in the click back (changed: AAA ${changedProps('AAA')})`).toBe(0)
  expect(dbm.extFlipStats()).toEqual({ flips: 2, fallbacks: 0 })
})

test('WE5 a hidden forced layer writing its settings keeps the widget session', async () => {
  await ready()
  const extProps = (renders.props.AAA || []).filter((p) => p.settingsOverride?.extendedHoursShading === true).at(-1)
  expect(typeof extProps.onSettingsPersist).toBe('function')
  act(() => { extProps.onSettingsPersist({ ...extProps.settingsOverride, look: 9 }) })
  expect(optsNow.settings.look).toBe(9)
  expect(optsNow.settings.extendedHoursShading, 'the hidden layer never moves the session the member sees').toBe(false)
})

test('WE6 (review F2) a member who has not toggled: no session layer; the pointer over EXT prepares it; the toggle counts as use', async () => {
  dbm.__resetSessionUseForTests(false)
  await ready()
  const extDrawn = () => (renders.props.AAA || []).some((p) => p.settingsOverride?.extendedHoursShading === true)
  expect(extDrawn(), 'no session layer before the member shows interest').toBe(false)
  const group = sessionButton(true).parentElement
  act(() => { fireEvent.pointerEnter(group) })
  await settle(2500)
  expect(extDrawn(), 'the pointer over the session control prepared it').toBe(true)
  act(() => { fireEvent.pointerLeave(group) })
  expect(dbm.sessionWanted()).toBe(false)
  act(() => { fireEvent.click(sessionButton(true)) })
  expect(dbm.sessionWanted(), 'a toggle is a use of the session for the visit').toBe(true)
})

test('WE7 (review LOW) a PINNED hidden layer writing its settings keeps the widget session', async () => {
  await ready()
  act(() => { fireEvent.click(sessionButton(true)) })   // the flip: the row ahead pinned to the RTH settings until the paint
  const bbb = (renders.props.BBB || []).at(-1)
  expect(bbb.settingsOverride.extendedHoursShading, 'the row ahead is still pinned to RTH').toBe(false)
  act(() => { bbb.onSettingsPersist({ ...bbb.settingsOverride, look: 7 }) })
  expect(optsNow.settings.look).toBe(7)
  expect(optsNow.settings.extendedHoursShading, 'the pinned layer never writes the old session back').toBe(true)
})

test('WE8 (review) the first toggle of a visit, no hover: today’s path, nothing pinned, counted as a fallback', async () => {
  dbm.__resetSessionUseForTests(false)
  await ready()
  const front0 = front()
  const bbbBefore = renders.bySym.BBB
  const n0 = renders.total
  act(() => { fireEvent.click(sessionButton(true)) })
  expect(front(), 'no flip: the front layer stays').toBe(front0)
  expect(optsNow.settings.extendedHoursShading).toBe(true)
  expect(dbm.extFlipStats()).toEqual({ flips: 0, fallbacks: 1 })
  expect(dbm.doubleBufferStats().why['shadow-other-session']).toBe(1)
  expect(renders.total - n0, 'today: the charts render in the click').toBeGreaterThanOrEqual(2)
  expect(renders.bySym.BBB, 'nothing pinned: the row ahead takes the new session in the click').toBeGreaterThan(bbbBefore)
  expect((renders.props.BBB || []).at(-1).settingsOverride.extendedHoursShading).toBe(true)
  expect(dbm.sessionWanted(), 'and the visit now uses the toggle').toBe(true)
})

// ⚡ (2026-11-30, the React profile run 46535445065: `props:onStore` on 32 of a flip sweep's 89 pane renders) a layer's
// write sink is ONE function for its life (layerSinks.js), whatever its role: a flip, a session press, a pin, hands no
// pane a new `onStore`, so the memo'd pane is not rendered for it
test('WE9 (red first) a session flip and the press back hand no pane a new onStore (four layers, opt-in)', async () => {
  dbm.__setFourthLayerForTests(true)
  paneStores.clear()
  await ready()
  const before = new Map([...paneStores].map(([k, v]) => [k, v.length]))
  expect(before.size, 'NON-VACUITY: four panes recorded').toBe(4)
  act(() => { fireEvent.click(sessionButton(true)) })
  await settle(2500)
  act(() => { fireEvent.click(sessionButton(false)) })
  await settle(2500)
  for (const [k, list] of paneStores) {
    const first = list[0]
    expect(list.length, 'NON-VACUITY: the widget rendered its panes again').toBeGreaterThan(before.get(k))
    expect(list.every((f) => f === first), 'a pane was handed a new onStore').toBe(true)
  }
  // and the writes are still the role's (WE5 / WE7 rail the forced and pinned writes)
  expect(dbm.extFlipStats()).toEqual({ flips: 2, fallbacks: 0 })
})
