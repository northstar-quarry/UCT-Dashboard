// ⭐ (2026-12-02) THE DATE LAYER AT THE WIDGET (ChartWidget `dateDraft`, `layerAnchorProps`; measurement key
// `uct.dateLayer`). The real widget, the real pane, the real date box and dateBoxNav; the chart is a stand-in that
// reports each pass with the anchor IT was given and answers getDateMeta from its own props.
//   WD1 a date typed in the date box: a hidden layer's chart is given the front's symbol with the very anchor Go sets
//       (dateNav.anchorFor: that date, the front's span); the front's chart is given no date
//   WD2 Enter: the FLIP. The shown layer is the prepared one, no chart rendered in the press, the decision logged
//       `press: 'date'`; afterwards every chart is at the date
//   WD3 the key off: no chart is prepared at the draft, and Enter is today's path (charts render with the date)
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
const S0 = Object.freeze({ chartType: 'candles', extendedHoursShading: false, preset: 'custom', header: { timeframes: ['D', 'W'] } })
function Wrap() {
  const [store] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  const [opts, setOpts] = useState({ tf: 'D', settings: S0 })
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
const front = () => document.querySelector('[data-db-layer="front"]')
const symIn = (el) => el?.querySelector('[data-testid="chart-sym"]')?.textContent ?? null
const dateBox = () => within(front()).getByPlaceholderText('M/D/YYYY')
const SPAN = 165   // the stand-in chart's frame: 160 bars to the left of the newest, 5 of margin
const KEY = `2006-01-03|${SPAN}`
// the stand-in's view: at the present its default frame; given an anchor, the frame that anchor gives
const metaOf = (p) => (p.anchorWidth > 0
  ? { frame: { fromRight: 400 + p.anchorWidth, toRight: 400, locked: false }, activeRange: null, priceAuto: true, replay: { on: false },
      anchor: { date: p.anchorDate, width: p.anchorWidth }, anchorFrame: { fromRight: 400 + p.anchorWidth, toRight: 400 }, anchorEarliest: false, rows: 9000 }
  : { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } })
const last = (sym) => (renders.props[sym] || []).at(-1)

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  __resetKeptCatchUpForTests()
  vi.stubGlobal('requestIdleCallback', undefined)
  for (const s of ['AAA', 'BBB', 'CCC']) for (const tf of ['D', 'W']) renders.storeBars[`${s}@${tf}`] = Object.freeze([s, tf, 1])
  dbm.__setDoubleBufferForTests(true)
  dbm.__setThirdLayerForTests(true)
  dbm.__setFourthLayerForTests(true)
  dbm.__setExtFlipForTests(false)
  dbm.__setDateLayerForTests(true)
  __setDoubleBufferStoreForTests(true)
  dbm.__resetDoubleBufferStatsForTests()
  __setDoubleBufferBarsSourceForTests((key) => {
    for (const sym of ['AAA', 'BBB', 'CCC']) for (const tf of ['D', 'W']) for (const ext of [false, true]) {
      if (chartKeyFor({ sym, resolvedTf: tf, showExtended: ext, replayCutoff: null, hasOverride: false }) === key) return renders.storeBars[`${sym}@${tf}`]
    }
    return null
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB', 'CCC'], [])
  for (const k of Object.keys(renders.bySym)) delete renders.bySym[k]
  for (const k of Object.keys(renders.props)) delete renders.props[k]
  renders.total = 0
  renders.meta = metaOf
  renders.reports.length = 0
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals()
  dbm.__setDoubleBufferForTests(null); dbm.__setThirdLayerForTests(null); dbm.__setFourthLayerForTests(null); dbm.__setExtFlipForTests(null); dbm.__setDateLayerForTests(null)
  nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferStoreForTests(null)
})

async function ready() {
  render(<Wrap />)
  await settle()
  for (let k = 0; k < 4; k++) await settle(2500)
}
const typeDate = async (text = '1/3/2006') => {
  const box = dateBox()
  act(() => { fireEvent.focus(box) })
  act(() => { fireEvent.change(box, { target: { value: text } }) })
  for (let k = 0; k < 3; k++) await settle(2500)
}
const datedAAA = () => (renders.props.AAA || []).filter((p) => p.anchorWidth > 0)

test('WD1 a date typed: a hidden chart of the front symbol is given the anchor Go would set; the front chart none', async () => {
  await ready()
  expect(document.querySelectorAll('[data-db-layer]')).toHaveLength(4)
  expect(datedAAA(), 'CONTROL: nothing dated before the draft').toHaveLength(0)
  await typeDate()
  const d = datedAAA().at(-1)
  expect(d, 'a chart of AAA at the date').toBeTruthy()
  expect(`${d.anchorDate}|${d.anchorWidth}`).toBe(KEY)
  expect(d.hideAnchorMarker).toBe(true)
  expect(typeof d.onAnchorRelease).toBe('function')
  expect(symIn(front())).toBe('AAA')
  const hidden = [...document.querySelectorAll('[data-db-layer]')].filter((el) => el !== front()).map(symIn)
  expect(hidden.filter((s) => s === 'AAA'), 'one hidden layer holds the front symbol').toHaveLength(1)
  expect(dbm.doubleBufferStats().log.length, 'typing is no press').toBe(0)
})

test('WD2 Enter flips to the prepared layer: no chart renders in the press, logged as a date press', async () => {
  await ready()
  await typeDate()
  const was = front()
  const total = renders.total
  act(() => { fireEvent.keyDown(dateBox(), { key: 'Enter' }) })
  expect(front(), 'another layer is shown').not.toBe(was)
  expect(symIn(front())).toBe('AAA')
  expect(renders.total, 'the press rendered no chart').toBe(total)
  expect(dbm.doubleBufferStats().flips).toBe(1)
  expect(dbm.doubleBufferStats().log.at(-1)).toMatchObject({ why: 'flip', press: 'date' })
  for (let k = 0; k < 5; k++) await settle(2500)
  for (const el of document.querySelectorAll('[data-db-layer]')) {
    const s = symIn(el)
    if (!s) continue
    expect(`${last(s).anchorDate}|${last(s).anchorWidth}`, `${s} is at the date after the paint`).toBe(KEY)
  }
})

test('WD3 the key off: nothing is prepared at the draft, and Enter is the normal path', async () => {
  dbm.__setDateLayerForTests(false)
  await ready()
  await typeDate()
  expect(datedAAA(), 'no chart prepared at the draft').toHaveLength(0)
  const was = front()
  const total = renders.total
  act(() => { fireEvent.keyDown(dateBox(), { key: 'Enter' }) })
  expect(front()).toBe(was)
  expect(renders.total, 'NON-VACUITY: the normal path renders charts with the date').toBeGreaterThan(total)
  expect(dbm.doubleBufferStats().flips).toBe(0)
  expect(dbm.doubleBufferStats().log.length, 'not a press the buffer decides').toBe(0)
  expect(`${last('AAA').anchorDate}|${last('AAA').anchorWidth}`).toBe(KEY)
})
