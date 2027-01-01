/**
 * A row of the Themes widget is named to the charts on its colour before the click, as a watchlist's is (2026-12-28; live: a click
 * here 92 ms typical, an arrow 32, and half the clicks found the hidden chart on another row). The widget, the tracker and the
 * board's own stores are the real ones; asserted is what the hidden layer reads (doubleBuffer.nextShadowSym).
 *   T1 a mouse resting on a row makes it the next one, and its bars are asked for on every linked chart's timeframe; a row it only
 *      crossed is asked for on none
 *   T7 (2026-12-31, red first) a row it comes to: the live prices of it and of the rows beside it are asked for, before its bars
 *   T2 a press with no rest names its row after its own paint; the click switches, and the name goes once the charts have moved
 *   T3 a finger and a right press name nothing, nor does a theme's own line
 *   T4 its switch off: no row is named (the rows ahead of an arrow still are)
 *   T6 a click that comes before its press has drawn anything ends that drawing, also while the charts still hold the old row
 *   T5 after a click the row below is next, going up the row above (useNameNextRows, the tracker's own rule until 2026-12-28)
 * Mutation proof: `rowPress` not handed to the tracker -> T1, T2 red; `rowPointer` not put on the table -> T1, T2 red; the rows'
 * data-theme-sym removed -> T1, T2 red; the linked timeframes cut to the colour's one -> T1 red; the row's own hover warm kept beside the table's -> T1 red; `shown` not handed on -> T2 red;
 * the switch ignored -> T4 red; clickCame() not called -> T6 red; useNameNextRows not called -> T4, T5 red.
 */
import { useMemo } from 'react'
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../components/CompanyLogo', () => ({ default: () => null }))
vi.mock('../../../components/chart/pane/ChartPane', () => ({ default: () => null }))
const seen = vi.hoisted(() => ({ warmed: [], near: [] }))
vi.mock('../../../utils/prefetchBars', () => ({
  prefetchBar: () => {}, prefetchBars: () => {}, prefetchBarsToIDB: () => {}, prefetchAllTimeframes: () => {}, prefetchListAllTimeframes: () => {},
  prewarmVisibleList: () => {}, warmMemFromIDB: () => {}, prefetchBarOnIntent: (sym, tf) => { seen.warmed.push(`${sym} ${tf}`) },
  rowsNear: (sym, beside, tfs) => { seen.near.push([sym, beside, tfs]) },
}))
const hold = (sym, r) => ({ sym, name: `${sym} Inc`, returns: { '1d': r }, ref_prices: { '1d': 100 } })
const THEME_DATA = { themes: [{ ticker: 'TESTTHEME', name: 'Test Theme', etf_name: null, group_return: { '1d': 1.5 }, holdings: [hold('AAPL', 1.5), hold('MSFT', 1), hold('NVDA', 0.5), hold('AMD', 0.2)] }] }
vi.mock('../../../hooks/useMobileSWR', () => ({
  default: key => (key === '/api/theme-performance' ? { data: THEME_DATA, isLoading: false } : key === '/api/theme-rotation' ? { data: { rankings: {} } } : { data: undefined, isLoading: false }),
}))
vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ flagged: [], toggle: () => {}, isFlagged: () => false }) }))
vi.mock('../../../hooks/useTickerTags', () => ({ default: () => ({ getTag: () => null }) }))
vi.mock('../../../hooks/usePreferences', () => ({ default: () => ({ prefs: {}, setPref: () => {}, loading: false }), parsePref: (raw, fallback) => fallback }))
vi.mock('../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {}, isLoading: false, isStreaming: false, staleSymbols: new Set() }) }))
vi.mock('../../../hooks/useRealtimeBarPrices', () => ({ default: () => ({}), pickFreshPrice: () => null }))

import ThemesWidget from './ThemesWidget'
import { WORKSPACE_FALLBACK, WorkspaceContext } from '../WorkspaceContext'
import { createGroupSymsStore } from '../groupSymsStore'
import { createGroupTfStore } from '../groupTfStore'
import { nextShadowSym } from '../../../components/chart/doubleBuffer'
import { __resetScanForTests, __setNeighborFramesForTests, typedNextFor } from '../../../components/chart/neighborFrames'
import { __resetPressBoardForTests } from '../../../components/chart/pressBoard'
import { __resetPressRenderForTests } from '../../../components/chart/boardVisibility'
import { __setListPressForTests } from '../../../components/chart/listPressSwitch'
import { ROW_HOVER_WARM_MS } from '../../../components/chart/useRowPress'
import { __resetPressClockForTests } from '../../../lib/pressClock'

const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
let store
let held = false // the charts hold a pick for their hidden layer: the colour moves later
function Board() {
  const ws = useMemo(() => {
    const groupTfStore = createGroupTfStore()
    groupTfStore.setTf('A', 'D')
    groupTfStore.setSets({ A: ['D', '60'], B: ['5'] })
    return { ...WORKSPACE_FALLBACK, groupSymsStore: store, groupTfStore, activeWatchlistRef: { current: null }, setGroupSym: (c, s) => { const go = () => store.set(p => ({ ...p, [c]: s })); if (held) setTimeout(go, 300); else go() } }
  }, [])
  return <WorkspaceContext.Provider value={ws}><ThemesWidget color="A" opts={{}} /></WorkspaceContext.Provider>
}
const rowOf = t => document.querySelector(`[data-theme-sym="${t}"]`)
const pointer = (type, el, init = {}) => {
  const e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40, ...init })
  for (const [k, v] of Object.entries({ pointerType: 'mouse', button: 0, ...init })) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  fireEvent(el, e)
}
const rest = async (el, init) => { act(() => pointer('pointerOver', el, init)); await settle(ROW_HOVER_WARM_MS + 60) }

beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView ??= () => {} // jsdom has none; the tracker keeps the row it steps to in view
  __resetScanForTests(); __setNeighborFramesForTests(true); __resetPressBoardForTests(); __resetPressRenderForTests(); __resetPressClockForTests()
  __setListPressForTests('themes', null)
  seen.warmed.length = 0; held = false
  store = createGroupSymsStore({ A: 'AAPL', B: 'TSLA', C: null, D: null })
})
afterEach(() => { __setListPressForTests('themes', null) })
const open = async () => {
  render(<Board />)
  fireEvent.click(await screen.findByText('Test Theme', {}, { timeout: 8000 }))
  await settle(20)
  __resetPressClockForTests()
}

describe('a row of the Themes widget', () => {
  test('T1 rested on, is the next chart, its bars asked for on every linked timeframe', async () => {
    await open()
    act(() => pointer('pointerOver', rowOf('MSFT')))
    fireEvent.mouseOver(rowOf('MSFT'))
    await settle(20)
    await rest(rowOf('NVDA').firstElementChild)
    expect(nextShadowSym('AAPL')).toBe('NVDA')
    expect(seen.warmed).toEqual(['NVDA D', 'NVDA 60'])
  })

  test('T7 the mouse comes to it: its live price and those of the rows beside it, never the charts\' own', async () => {
    await open()
    seen.near.length = 0
    act(() => pointer('pointerOver', rowOf('MSFT').firstElementChild))
    await settle(60)
    expect(seen.near).toEqual([['MSFT', ['NVDA', 'AMD'], ['D', '60']]])
    expect(seen.warmed).toEqual([])
  })

  test('T2 pressed, is the next chart after the press has painted; the click switches and the name goes', async () => {
    await open()
    act(() => pointer('pointerDown', rowOf('NVDA')))
    expect(typedNextFor('AAPL'), 'never in the press itself').toBe(null)
    await settle(60)
    expect(nextShadowSym('AAPL')).toBe('NVDA')
    fireEvent.click(rowOf('NVDA'))
    expect(store.get().A).toBe('NVDA')
    await settle(80)
    expect(typedNextFor('AAPL'), 'a name outlived the chart it was given on').toBe(null)
  })

  test('T3 a finger, a right press and a line that is no stock name nothing', async () => {
    await open()
    await rest(rowOf('NVDA'), { pointerType: 'touch' })
    act(() => pointer('pointerDown', rowOf('NVDA'), { pointerType: 'touch' }))
    act(() => pointer('pointerDown', rowOf('NVDA'), { button: 2 }))
    await settle(60)
    await rest(screen.getByText('Test Theme'))
    expect(typedNextFor('AAPL')).toBe(null)
  })

  test('T4 with its switch off no row is named; the rows ahead of an arrow still are', async () => {
    __setListPressForTests('themes', false)
    await open()
    await rest(rowOf('NVDA'))
    act(() => pointer('pointerDown', rowOf('NVDA')))
    await settle(60)
    expect(typedNextFor('AAPL')).toBe(null)
    fireEvent.click(rowOf('MSFT'))
    await settle(80)
    expect(nextShadowSym('MSFT')).toBe('NVDA')
  })

  test('T6 a click ends the drawing its press had asked for', async () => {
    await open()
    held = true
    act(() => { pointer('pointerDown', rowOf('NVDA')); fireEvent.click(rowOf('NVDA')) })
    await settle(60)
    expect(store.get().A, 'NON-VACUITY: the charts are still on the old row').toBe('AAPL')
    expect(typedNextFor('AAPL'), 'the press drew its row after the click had come').toBe(null)
    await act(() => new Promise(r => setTimeout(r, 300)))
  })

  test('T5 after a click the row below is next; going up, the row above', async () => {
    await open()
    act(() => pointer('pointerDown', rowOf('NVDA')))   // (the tracker has the arrows from here)
    fireEvent.click(rowOf('NVDA'))
    await settle(80)
    expect(nextShadowSym('NVDA')).toBe('AMD')
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })) })
    await settle(80)
    expect(store.get().A).toBe('MSFT')
    expect(nextShadowSym('MSFT')).toBe('AAPL')
  })
})
