// (2026-12-30, the chart-speed sprint) THE HEADER WHEN ITS QUESTIONS LEAVE AFTER THE DRAWING (chart/sideAfterDraw.js), at the real
// widget: the real panes, identity rows and side reads; the chart, the search box and the stream are stood in for.
//   SW1 a typed ticker takes the hidden layer: its chart has drawn and not one of its side reads was sent; a frame later each
//       was, once; with the switch off they go out in the drawing (what the change moves)
//   SW2 THE FRAME OF THE SWAP, every answer held back: the header is the new ticker's and shows nothing of the ticker shown
//       before nor of the one the hidden layer held before; then its own answers fill it
//   SW3 A SECOND TICKER INSIDE THE WAIT: the first one's answers land and are never on the second's header, not for one render
import { render, act } from '@testing-library/react'
import { useMemo, useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { vi, beforeEach, afterEach, test, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'

vi.mock('../../../utils/barsMemCache', () => ({ memPeek: () => null, memHas: () => false, memPut: () => {} }))
vi.mock('../../../utils/barsIDB', () => ({ idbGet: vi.fn(async () => undefined) }))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchBarsToIDB: () => {}, prepareForDisplay: async () => new Promise(() => {}), prepareDailyForDisplay: async () => 'current', prefetchReplayTimeframes: () => {} }))
const H = vi.hoisted(() => ({ drawn: [], bars: {}, sent: [], ask: {}, labels: [] }))
vi.mock('../../../components/StockChart', async () => {
  const { useContext, useEffect, useLayoutEffect } = await import('react')
  const { LayerPaintContext } = await import('../../../components/chart/layerPaint')
  return {
    default: ({ sym, tf, replayCutoff, onSymbolPainted, onDateNavApi }) => {
      const report = useContext(LayerPaintContext)
      useLayoutEffect(() => { onSymbolPainted?.(sym) }, [sym])   // eslint-disable-line react-hooks/exhaustive-deps -- (as the real one: the pane's header follows the drawn ticker)
      useLayoutEffect(() => {
        H.drawn.push({ sym, sentBy: H.sent.filter((u) => u.endsWith(`/${sym}`)).length })
        report?.({ sym, tf, ext: false, bars: H.bars[sym], cutoff: replayCutoff || null, anchor: null })
      })
      useEffect(() => {   // (its view, at the right edge: a layer whose chart cannot say it is not swapped to)
        if (typeof onDateNavApi !== 'function') return undefined
        const meta = { frame: { fromRight: 160, toRight: -5, locked: false }, activeRange: null, priceAuto: true, replay: { on: false } }
        onDateNavApi({ getDateMeta: () => meta, restoreView: () => {}, stepBar: () => {}, goToDate: () => {}, goToYear: () => {}, goToLatest: () => {} })
        return () => onDateNavApi(null)
      }, [onDateNavApi])
      return <span data-testid="chart-sym">{sym}</span>
    },
  }
})
vi.mock('./ChartDetailDock', () => ({ default: ({ children }) => <>{children}</> }))
vi.mock('../../../components/chart/SymbolSearch', async () => {
  const { forwardRef, useImperativeHandle } = await import('react')
  return { default: forwardRef((p, ref) => { useImperativeHandle(ref, () => ({ openWith: () => {} })); H.labels.push(`${p.sym}|${p.displayLabel}`); return <span data-testid="label">{p.displayLabel}</span> }) }
})
vi.mock('../../../components/community/ShareToFloor', () => ({ default: () => null }))
vi.mock('../../../components/chart/ChartSettingsModal', () => ({ default: () => null }))
vi.mock('./ChartMarketClock', () => ({ default: () => null }))
vi.mock('./ChartDayGain', () => ({ default: () => null }))
vi.mock('./AiSearchWidget', () => ({ default: () => null }))
vi.mock('./TimeframeMenu', () => ({ default: () => null }))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
vi.mock('../../../hooks/useWatchlistAlerts', () => ({ default: () => ({ alerts: [], createAlert: () => {}, deleteAlert: () => {} }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }) }))
vi.mock('../../../hooks/useThemeIndexBars', () => ({ default: () => ({ isIndex: false, bars: null, name: null, sector: null, loading: false }) }))
vi.mock('../../../hooks/useMarketOpen', () => ({ default: () => ({ isOpen: false, isPremarket: false, isExtended: false }) }))
vi.mock('../../../hooks/useEtfSymbols', async (orig) => ({ ...(await orig()), default: () => ({ isEtf: () => false }) }))
vi.mock('../../../components/chart/useDateWindowWarm', () => ({ useDateWindowWarm: () => {} }))
vi.mock('../../../lib/symbolResourceWarm', async (orig) => ({ ...(await orig()), useSymbolResource: () => {} }))
vi.mock('./EtfHoldingsPanel', () => ({ default: () => null }))

import ChartWidget from './ChartWidget'
import { WidgetChromeContext } from '../widgetChromeContext'
import { beginGroupSwitch, chartGroupKey } from '../../../hooks/handoffGroups'
import { createGroupSymsStore } from '../groupSymsStore'
import * as nf from '../../../components/chart/neighborFrames'
import * as dbm from '../../../components/chart/doubleBuffer'
import { __setDoubleBufferBarsSourceForTests, __setDoubleBufferStoreForTests } from '../../../components/chart/useDoubleBuffer'
import { chartKeyFor } from '../../../components/chart/useBarSnapshotBars'
import { __resetKeptCatchUpForTests } from '../../../components/chart/boardVisibility'
import { __setSideAfterDrawForTests } from '../../../components/chart/sideAfterDraw'
import { __resetRestGate } from '../../../lib/symbolPace'

const SYMS = ['AAA', 'BBB', 'TYP', 'TWO']
const NAMES = { AAA: 'Alpha Holdings', BBB: 'Beta Holdings', TYP: 'Typed Holdings', TWO: 'Second Holdings' }
const PARTS = ['ticker-meta', 'delisted', 'single-stock-etfs', 'research/snapshot']
const partOf = (url) => PARTS.find((p) => url.startsWith(`/api/${p}/`)) || null
const replyOf = (url) => {
  const sym = url.split('/').at(-1), name = NAMES[sym]
  if (url.startsWith('/api/ticker-meta/')) return { name, sector: `${name} sector`, industry: `${name} industry` }
  if (url.startsWith('/api/delisted/')) return { delisted: true, name, delisted_date: `20${10 + SYMS.indexOf(sym)}-05-20` }
  if (url.startsWith('/api/single-stock-etfs/')) return { underlying: sym, long: [{ ticker: `${sym}L`, factor: 2, name: `${name} 2x`, dollar_vol: 1 }], short: [] }
  return { ticker: sym, market_cap: (SYMS.indexOf(sym) + 1) * 1e9 }
}
const answerAll = (sym) => act(async () => { for (const [u, f] of Object.entries(H.ask)) if (partOf(u) && u.endsWith(`/${sym}`)) f() })
const CHROME = Object.freeze({ left: <span>dot</span>, right: <span>controls</span>, dragHandleClass: 'charts-widget-drag-handle' })

let store = null
let setGroup = null
function Page() {
  const [s] = useState(() => createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null }))
  store = s
  setGroup = (sym) => s.set((p) => ({ ...p, A: sym }))
  const cfg = useMemo(() => { const cache = new Map(); return { provider: () => cache } }, [])
  const value = useMemo(() => ({
    groupSyms: s.get(), groupSymsStore: s, setGroupSym: (c, sym) => s.set((p) => ({ ...p, [c]: sym })), chartsTheme: 'default',
    crosshairBus: { emit: () => {}, subscribe: () => () => {} }, aiSearchBus: { subscribe: () => () => {}, request: () => false },
    activeChartRef: { current: null }, replayCutoff: null,
  }), [s])
  return <SWRConfig value={cfg}><MemoryRouter><WorkspaceContext.Provider value={value}><WidgetChromeContext.Provider value={CHROME}><ChartWidget color="A" opts={{ tf: 'D' }} /></WidgetChromeContext.Provider></WorkspaceContext.Provider></MemoryRouter></SWRConfig>
}
const settle = async (ms = 400) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const layer = (role) => document.querySelector(`[data-db-layer="${role}"]`)
const symIn = (el) => el?.querySelector('[data-testid="chart-sym"]')?.textContent ?? null
const sideAsked = (sym) => H.sent.filter((u) => partOf(u) && u.endsWith(`/${sym}`)).map(partOf).sort()
/** Names `sym` as typed and stops in the task its hidden chart drew it in (no frame after it). */
async function typeUntilDrawn(sym) {
  act(() => { nf.publishTypedNext('AAA', sym, { decided: true }) })
  for (let ms = 0; ms < 400 && symIn(layer('shadow')) !== sym; ms++) await settle(1)
  expect(symIn(layer('shadow')), 'NON-VACUITY: the typed ticker is on the hidden layer').toBe(sym)
}
/** Enter on it, and stops at the first millisecond the widget shows it. */
async function enter(sym) {
  act(() => { beginGroupSwitch(store, chartGroupKey('A'), sym); setGroup(sym) })
  for (let ms = 0; ms < 200 && symIn(layer('front')) !== sym; ms++) await settle(1)
  expect(symIn(layer('front'))).toBe(sym)
  expect(dbm.doubleBufferStats().flips, `NON-VACUITY: Enter swapped to the layer that drew it (${JSON.stringify(dbm.doubleBufferStats().why)})`).toBe(1)
}
const nothingOf = (text, syms, when) => { for (const s of syms) for (const bit of [NAMES[s], `20${10 + SYMS.indexOf(s)}`]) expect(text, `${when}: ${s}'s own entry`).not.toContain(bit) }

beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-16T15:55:00-04:00').getTime())
  __resetKeptCatchUpForTests(); __resetRestGate(); localStorage.clear()
  H.drawn.length = 0; H.sent.length = 0; H.labels.length = 0; H.ask = {}
  vi.stubGlobal('requestIdleCallback', undefined)
  vi.stubGlobal('fetch', vi.fn((u) => {
    const url = String(u); H.sent.push(url)
    return new Promise((ok) => {
      const give = () => ok({ ok: true, status: 200, headers: { get: () => null }, json: async () => replyOf(url) })
      H.ask[url] = give
      if (partOf(url) && /\/(AAA|BBB)$/.test(url)) give()   // the two charts there before the typing hold their answers
    })
  }))
  for (const s of SYMS) H.bars[s] = Object.freeze([s, 1])
  dbm.__setDoubleBufferForTests(true); __setDoubleBufferStoreForTests(true); dbm.__resetDoubleBufferStatsForTests()
  __setDoubleBufferBarsSourceForTests((key) => {
    for (const sym of SYMS) for (const ext of [false, true]) if (chartKeyFor({ sym, resolvedTf: 'D', showExtended: ext, replayCutoff: null, hasOverride: false }) === key) return H.bars[sym]
    return null
  })
  nf.__setNeighborFramesForTests(true); nf.__resetScanForTests()
  nf.publishScanNeighbors('AAA', ['BBB'], [])
})
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); __setSideAfterDrawForTests(null)
  dbm.__setDoubleBufferForTests(null); nf.__setNeighborFramesForTests(null); __setDoubleBufferBarsSourceForTests(null); __setDoubleBufferStoreForTests(null)
})

/** the page at rest: AAA shown, BBB hidden, both headers filled */
async function atRest() {
  render(<Page />)
  await settle(2000)   // (`act` commits when it returns: the hidden layer is drawn at the end of this one, its reads leave in the next)
  await settle(2000)
  expect(symIn(layer('front'))).toBe('AAA')
  expect(symIn(layer('shadow'))).toBe('BBB')
  expect(layer('front').textContent, 'NON-VACUITY: the shown header holds its own entries').toContain(NAMES.AAA)
  expect(layer('shadow').textContent, 'NON-VACUITY: the hidden header holds its own entries').toContain(NAMES.BBB)
}

test('SW1 the hidden chart draws the typed ticker with none of its side reads sent; a frame later each is, once', async () => {
  await atRest()
  await typeUntilDrawn('TYP')
  expect(H.drawn.some((d) => d.sym === 'TYP'), 'NON-VACUITY: the chart drew').toBe(true)
  expect(sideAsked('TYP'), 'side reads sent in the drawing\'s task').toEqual([])
  await settle(40)
  expect(sideAsked('TYP')).toEqual([...PARTS].sort())
  await settle(3000)
  expect(sideAsked('TYP'), 'a side read was sent twice').toHaveLength(PARTS.length)
})

test('SW1b CONTROL, the switch off: they go out in the drawing\'s own task', async () => {
  __setSideAfterDrawForTests(false)
  await atRest()
  await typeUntilDrawn('TYP')
  expect(sideAsked('TYP')).toEqual([...PARTS].sort())
})

test('SW2 THE FRAME OF THE SWAP with every answer held back: nothing of an earlier ticker on the header; then its own', async () => {
  await atRest()
  await typeUntilDrawn('TYP')
  H.labels.length = 0
  await enter('TYP')
  nothingOf(layer('front').textContent, ['AAA', 'BBB'], 'in the frame of the swap')
  await settle(300)
  nothingOf(layer('front').textContent, ['AAA', 'BBB'], 'while its answers are out')
  expect(H.labels.filter((l) => l.startsWith('TYP|') && (l.includes(NAMES.AAA) || l.includes(NAMES.BBB))), 'one render showed an earlier name').toEqual([])
  expect(sideAsked('TYP')).toEqual([...PARTS].sort())
  await answerAll('TYP')
  await settle(300)
  expect(layer('front').textContent).toContain(NAMES.TYP)
})

test('SW3 A SECOND TICKER INSIDE THE WAIT: the first one\'s answers are never on its header', async () => {
  await atRest()
  await typeUntilDrawn('TYP')
  expect(sideAsked('TYP'), 'NON-VACUITY: the first ticker\'s reads still wait').toEqual([])
  await typeUntilDrawn('TWO')
  H.labels.length = 0
  await enter('TWO')
  nothingOf(layer('front').textContent, ['AAA', 'BBB', 'TYP'], 'in the frame of the swap')
  await settle(300)
  await answerAll('TYP')                                          // the first ticker's answers land now
  await settle(300)
  nothingOf(layer('front').textContent, ['AAA', 'BBB', 'TYP'], 'after the first ticker\'s answers')
  expect(H.labels.filter((l) => l.startsWith('TWO|') && [NAMES.AAA, NAMES.BBB, NAMES.TYP].some((n) => l.includes(n)))).toEqual([])
  await settle(2500)
  expect(sideAsked('TWO'), 'the second ticker was never asked for').toEqual([...PARTS].sort())
  await answerAll('TWO')
  await settle(300)
  expect(layer('front').textContent).toContain(NAMES.TWO)
})
