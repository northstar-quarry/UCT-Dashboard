/**
 * The chart beside a Results list draws the next stock BEFORE it is picked (2026-12-28). A chart's hidden layer can hold only a
 * stock somebody named to it, and this list named none: on the live site all 15 graded presses here were refused
 * 'shadow-other-row', clicks and arrows alike. What is asserted is what that hidden layer reads: doubleBuffer.nextShadowSym of
 * the stock the chart is on.
 *   R1 the list open: the stock under the first is next; after a step the one after it, and going up the one above
 *   R2 a mouse resting on a row makes that row next, and the click that follows lands on it; its name is gone once it has
 *   R2b a mouse drawn across the list names nothing and asks the server for nothing; the row it stops on is asked for once
 *   R9 (2026-12-31, red first) a row the mouse comes to: the live prices of it and of the rows beside it are asked for, before its bars
 *   R3 a press with no rest before it makes its row next, after the press's own paint
 *   R4 a finger, a right press, a list with no chart on its colour and a list of the last screen name nothing
 *   R5 two lists on one colour: the one that leads names its rows, and the other once the member picks in it
 *   R5b while a watchlist of Charts' own has the arrow keys, this list names nothing, for them or for the mouse
 *   R5c on a list whose stock is not the one on the chart the mouse names nothing either, until the member picks in it
 *   R6 its switch off: nothing is named (as before)
 *   R4c nor does today's list while the widget is on a past day
 *   R2c a row a wheel turn left under a pointer that never moved is not named, and nothing is asked of the server for it
 *   R3b a click ends the drawing its press had asked for, if that has not started
 *   R7 a stock's pivot line is the chart's before the stock is picked, and a step hands the chart nothing new
 *   R8 the list's refresh in a session (new rows, the same pivots) gives the chart nothing: it is not rendered
 * Mutation proof: useNameNextRows' `on` forced false -> R1, R5 red; `rowPointer` not handed to the list -> R2, R3 red; the
 * list's pointerover handler removed -> R2 red; a row's waits not ended by the next row -> R2b red; its pointerdown removed -> R3 red; the pointer's mouse and button guards removed,
 * `bus.drives` dropped from the pointer's rule -> R4, R5c red, the arrow keys' owner -> R5b red, `pending` -> R4b red (from the arrows' too);
 * `past` dropped -> R4c red; the warm outside the key-quiet rule -> R2c red; clickCame() not called -> R3b red; `drives` dropped -> R5 red; `mayName` always yes -> R5b red; the switch ignored -> R6 red; the overlay made from
 * the selected stock again -> R7 red; usePivotLines.js as it was at 69f96d3dfb -> R8 red.
 */
import { act, cleanup, createEvent, fireEvent, screen, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
const seen = vi.hoisted(() => ({ overlays: [], warmed: [], near: [], watchlist: null, live: false, asks: 0 }))
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const { ChartHostOverlayContext } = await import('../../../charts/widgets/chartHostOverlay')
  const { useContext } = await import('react')
  return { default: function Chart({ color }) {
    seen.overlays.push(useContext(ChartHostOverlayContext))
    const { groupSyms, setGroupSym } = useWorkspace()
    return <div role="region" aria-label="daily price chart" tabIndex={0} data-testid={`chart-${color}`} data-sym={groupSyms[color] || ''}><button type="button" onClick={() => setGroupSym(color, 'ARM')}>type ARM</button></div>
  } }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: p => { seen.watchlist = p; return null } })) // Charts' own list: what it was handed
vi.mock('../../../charts/CompareRotation', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
// A session's refresh is every 15 s, and off in tests (useScreenerScan.js defaultIsLive): here it is quick, and on when asked for.
vi.mock('../../hooks/useScreenerScan', async orig => {
  const real = await orig()
  return { ...real, default: (spec, o) => real.default(spec, { ...o, refreshMs: 100, isLive: () => seen.live, together: false }) }
})
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({
  prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {},
  prefetchBarOnIntent: (sym, tf) => { seen.warmed.push(`${sym} ${tf}`) },
  rowsNear: (sym, beside) => { seen.near.push([sym, ...beside]) },
}))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { installFetch, net, pin, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { nextShadowSym } from '../../../../components/chart/doubleBuffer'
import { __resetScanForTests, __setNeighborFramesForTests, typedNextFor } from '../../../../components/chart/neighborFrames'
import { __resetPressBoardForTests, pressBoardStats } from '../../../../components/chart/pressBoard'
import { __resetPressRenderForTests } from '../../../../components/chart/boardVisibility'
import { __setListPressForTests } from '../../../../components/chart/listPressSwitch'
import { ROW_HOVER_WARM_MS } from '../../../../components/chart/useRowPress'
import { __resetPressClockForTests } from '../../../../lib/pressClock'
import { WORKSPACE_PREF } from '../boardModel'
import { RESULTS } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price, over = {}) => ({ ticker, company: `${ticker} Inc`, price, chg_pct_1d: 1, rs_rank: 90, ...over })
const LISTS = {
  [JSON.stringify(ONE.spec.filters)]: [row('NVDA', 100), row('AMD', 90), row('ARM', 85), row('AVGO', 80), row('QCOM', 75)],
  [JSON.stringify(TWO.spec.filters)]: [row('MU', 80), row('TSLA', 70), row('NVDA', 60)],
}
const W = (id, type, x, y, w, h, color = 'A', opts) => ({ id, type, x, y, w, h, color, ...(opts ? { opts } : {}) })
const keep = s => ({ spec: s.spec, screen: { id: s.id, name: s.name, kind: 'starter', spec: s.spec } })
const board = widgets => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets }] }) })
const SIDE = [W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 20, 'A', keep(ONE))]

const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  __resetScanForTests(); __setNeighborFramesForTests(true); __resetPressBoardForTests(); __resetPressRenderForTests(); __resetPressClockForTests()
  __setListPressForTests('screener', null)
  seen.overlays.length = 0; seen.warmed.length = 0; seen.watchlist = null; seen.live = false; seen.asks = 0
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  net.scan = body => { seen.asks += 1; return (LISTS[JSON.stringify(body.filters)] || [row('IBM', 10)]).map(r => ({ ...r })) } // new rows every time, as the server's are
  net.prefs = board(SIDE)
  pin([ONE.id, TWO.id])
  installFetch()
  const plain = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, o) => {
    if (String(u) !== '/api/screener/scan/batch') return plain(u, o)
    const { specs } = JSON.parse(o.body)
    return { ok: true, json: async () => ({ scans: specs.map(s => { const rows = net.scan(s); return { rows, total: rows.length, page: 1 } }) }) }
  })
})
afterEach(async () => { seen.live = false; await settle(550); __setListPressForTests('screener', null); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const widget = id => document.querySelector(`[data-widget-id="${id}"]`)
const rowOf = (id, t) => within(widget(id)).getByTestId(`focus-row-${t}`)
const sym = (color = 'A') => screen.getByTestId(`chart-${color}`).dataset.sym
const mount = () => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const start = async (widgets = SIDE, first = 'NVDA') => {
  net.prefs = board(widgets)
  mount()
  await waitFor(() => expect(widget('w-r')).not.toBeNull())
  await within(widget('w-r')).findByTestId('focus-row-AMD')
  await waitFor(() => expect(sym()).toBe(first))
  await settle(30)
}
// jsdom's pointer events may carry no type of pointer of their own (as Watchlists.pressNamesNext.test.jsx)
const pointer = (type, el, init = {}) => {
  const e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40, ...init })
  for (const [k, v] of Object.entries({ pointerType: 'mouse', button: 0, ...init })) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  fireEvent(el, e)
}
const rest = async (el, init) => { act(() => pointer('pointerOver', el, init)); await settle(ROW_HOVER_WARM_MS + 60) }

describe('the stock the chart draws ahead', () => {
  test('R1 the one an arrow lands on: under the first as the list opens, then the way the member is moving', async () => {
    await start()
    expect(nextShadowSym('NVDA')).toBe('AMD')
    fireEvent.keyDown(screen.getByTestId('chart-A'), { key: 'ArrowDown' })
    expect(sym()).toBe('AMD')
    expect(nextShadowSym('AMD')).toBe('ARM')
    const list = widget('w-r').querySelector('[data-focus-list]')
    act(() => list.focus())
    fireEvent.keyDown(list, { key: 'ArrowDown' })
    expect(nextShadowSym('ARM')).toBe('AVGO')
    fireEvent.keyDown(list, { key: 'ArrowUp' })
    expect(sym()).toBe('AMD')
    expect(nextShadowSym('AMD'), 'going up').toBe('NVDA')
  })

  test('R2 the one the mouse rests on, until the chart is on it', async () => {
    await start()
    await rest(rowOf('w-r', 'AVGO').firstElementChild) // the pointer is over what is in the row, never over the row alone
    expect(nextShadowSym('NVDA')).toBe('AVGO')
    expect(seen.warmed).toContain('AVGO D')
    fireEvent.click(rowOf('w-r', 'AVGO'))
    await waitFor(() => expect(sym()).toBe('AVGO'))
    await settle(30)
    expect(typedNextFor('NVDA'), 'a name outlived the stock it was given on').toBe(null)
    expect(nextShadowSym('AVGO')).toBe('QCOM')
  })

  test('R2b not one the mouse only crosses, and nothing is asked of the server for it', async () => {
    await start()
    for (const t of ['AMD', 'ARM', 'AVGO']) { act(() => pointer('pointerOver', rowOf('w-r', t))); await settle(20) }
    await rest(rowOf('w-r', 'QCOM'))
    expect(nextShadowSym('NVDA')).toBe('QCOM')
    expect(seen.warmed).toEqual(['QCOM D'])
    seen.warmed.length = 0
    act(() => pointer('pointerOver', rowOf('w-r', 'ARM')))
    act(() => pointer('pointerOut', rowOf('w-r', 'ARM'), { relatedTarget: document.body })) // it leaves the list
    await settle(ROW_HOVER_WARM_MS + 60)
    expect(seen.warmed).toEqual([])
    expect(nextShadowSym('NVDA')).toBe('QCOM')
  })

  test('R9 the mouse comes to it: its live price and those of the rows beside it', async () => {
    await start()
    seen.near.length = 0
    act(() => pointer('pointerOver', rowOf('w-r', 'ARM').firstElementChild))
    await settle(60)
    expect(seen.near).toEqual([['ARM', 'AVGO', 'AMD', 'QCOM']])   // (NVDA is on the chart)
    expect(seen.warmed).toEqual([])
  })

  test('R2c not one a wheel turn left under a pointer that never moved', async () => {
    await start()
    await rest(rowOf('w-r', 'AVGO'))
    expect(nextShadowSym('NVDA')).toBe('AVGO')
    seen.warmed.length = 0
    act(() => { window.dispatchEvent(new Event('wheel')) })
    await rest(rowOf('w-r', 'ARM')) // the same place on the screen
    expect(seen.warmed).toEqual([])
    expect(nextShadowSym('NVDA')).toBe('AVGO')
    await rest(rowOf('w-r', 'QCOM'), { clientY: 90 }) // CONTROL: the pointer moved onto this one
    expect(seen.warmed).toEqual(['QCOM D'])
    expect(nextShadowSym('NVDA')).toBe('QCOM')
  })

  test('R3 the one a press goes down on, once that press has painted', async () => {
    await start()
    act(() => pointer('pointerDown', rowOf('w-r', 'ARM')))
    expect(typedNextFor('NVDA'), 'never in the press itself').toBe(null)
    await settle(60)
    expect(nextShadowSym('NVDA')).toBe('ARM')
  })

  test('R3b and a click that comes first ends that drawing', async () => {
    await start()
    act(() => { pointer('pointerDown', rowOf('w-r', 'AVGO')); fireEvent.click(rowOf('w-r', 'AVGO')) })
    expect(sym()).toBe('AVGO')
    await settle(60)
    expect(pressBoardStats().clickDrop).toBe(1)
  })

  test('R4 not for a finger, a right press, a list without a chart, or the stocks of the last screen', async () => {
    await start([...SIDE.slice(0, 1), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-2', RESULTS, 14, 10, 10, 10, 'B', keep(TWO))])
    await rest(rowOf('w-r', 'AVGO'), { pointerType: 'touch' })
    act(() => pointer('pointerDown', rowOf('w-r', 'AVGO'), { pointerType: 'touch' }))
    act(() => pointer('pointerDown', rowOf('w-r', 'AVGO'), { button: 2 }))
    await settle(60)
    expect(typedNextFor('NVDA')).toBe(null)
    seen.warmed.length = 0
    await rest(rowOf('w-2', 'TSLA'))
    act(() => pointer('pointerDown', rowOf('w-2', 'TSLA')))
    await settle(60)
    expect(seen.warmed, 'no chart is on that colour').toEqual([])
    expect(nextShadowSym('MU')).toBe(null)
    // CONTROL: the same rows with the mouse
    __resetPressClockForTests()
    await rest(rowOf('w-r', 'ARM'))
    expect(typedNextFor('NVDA')).toBe('ARM')
  })

  test('R4b the rows of the last screen are not named while the next one loads', async () => {
    await start()
    let answer
    const plain = globalThis.fetch
    globalThis.fetch = vi.fn((u, o) => (/\/api\/screener\/scan/.test(String(u)) ? new Promise(r => { answer = () => r(plain(u, o)) }) : plain(u, o)))
    fireEvent.click(within(widget('w-r')).getAllByRole('button').find(b => b.dataset.guide === 'screener.screens'))
    fireEvent.click(await screen.findByText(TWO.name))
    await waitFor(() => expect(widget('w-r').querySelector('[data-pending]')).not.toBeNull())
    await rest(rowOf('w-r', 'AVGO'))
    expect(typedNextFor('NVDA')).toBe(null)
    const list = widget('w-r').querySelector('[data-focus-list]')
    act(() => list.focus())
    fireEvent.keyDown(list, { key: 'ArrowDown' }) // the highlight still moves on the rows being left
    expect(sym()).toBe('AMD')
    expect(nextShadowSym('AMD')).toBe(null)
    await act(async () => { answer?.() })
  })

  test("R4c today's rows are not named while the list is on a past day", async () => {
    for (const asOf of [null, '2026-12-01']) { // CONTROL first: the same list on today
      cleanup(); __resetScanForTests()
      net.prefs = board([SIDE[0], W('w-r', RESULTS, 14, 0, 10, 20, 'A', { ...keep(ONE), ...(asOf ? { asOf } : {}) })])
      seen.asks = 0
      mount()
      await waitFor(() => expect(seen.asks).toBeGreaterThan(0))
      await settle(300)
      fireEvent.click(screen.getByText('type ARM'))
      await settle(100)
      expect(nextShadowSym('ARM')).toBe(asOf ? null : 'AVGO')
    }
  })

  test('R5 of two lists on one colour, the one the member uses', async () => {
    await start([W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-2', RESULTS, 14, 10, 10, 10, 'A', keep(TWO))])
    expect(nextShadowSym('NVDA'), 'both hold NVDA: only the leading list speaks for the chart').toBe('AMD')
    fireEvent.click(rowOf('w-2', 'TSLA'))
    await waitFor(() => expect(sym()).toBe('TSLA'))
    await settle(30)
    expect(nextShadowSym('TSLA')).toBe('NVDA')
  })

  test("R5b none for the arrows of a watchlist of Charts' own, once that has them", async () => {
    await start([...SIDE.slice(0, 1), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-w', 'watchlist', 14, 10, 10, 10, 'A', { watchKey: 'flagged', watchName: 'Flagged' })])
    await waitFor(() => expect(seen.watchlist?.activeRef).toBeTruthy())
    seen.watchlist.activeRef.current = seen.watchlist.widgetKey // the member pressed in it
    fireEvent.click(screen.getByText('type ARM'))
    await waitFor(() => expect(rowOf('w-r', 'ARM')).toHaveAttribute('aria-selected', 'true'))
    await settle(30)
    expect(nextShadowSym('ARM'), 'the watchlist names what its own arrows land on').toBe(null)
    seen.warmed.length = 0
    await rest(rowOf('w-r', 'QCOM'))
    act(() => pointer('pointerDown', rowOf('w-r', 'QCOM')))
    await settle(60)
    expect(nextShadowSym('ARM'), 'the one chart ahead is the watchlist\'s, also under the mouse').toBe(null)
    expect(seen.warmed).toEqual([])
    act(() => widget('w-r').querySelector('[data-focus-list]').focus()) // CONTROL: this list has the keys again
    fireEvent.click(rowOf('w-r', 'AVGO'))
    await settle(30)
    expect(nextShadowSym('AVGO')).toBe('QCOM')
  })

  test('R5c and the mouse on the other list names nothing until that is the one', async () => {
    await start([W('w-c', 'chart', 0, 0, 14, 20), W('w-r', RESULTS, 14, 0, 10, 10, 'A', keep(ONE)), W('w-2', RESULTS, 14, 10, 10, 10, 'A', keep(TWO))])
    await rest(rowOf('w-2', 'TSLA'))
    act(() => pointer('pointerDown', rowOf('w-2', 'TSLA')))
    await settle(60)
    expect(typedNextFor('NVDA')).toBe(null)
    expect(seen.warmed).toEqual([])
    fireEvent.click(rowOf('w-2', 'TSLA'))
    await waitFor(() => expect(sym()).toBe('TSLA'))
    __resetPressClockForTests()
    await rest(rowOf('w-2', 'MU'))
    expect(nextShadowSym('TSLA')).toBe('MU')
  })

  test('R6 with its switch off, none', async () => {
    __setListPressForTests('screener', false)
    await start()
    await rest(rowOf('w-r', 'AVGO'))
    act(() => pointer('pointerDown', rowOf('w-r', 'ARM')))
    await settle(60)
    expect(nextShadowSym('NVDA')).toBe(null)
    expect(seen.warmed).toEqual([])
  })
})

test('R7 the next stock is drawn with its own pivot, and a step gives the chart nothing new to draw', async () => {
  LISTS[JSON.stringify(ONE.spec.filters)][1] = row('AMD', 90, { base_pivot_px: 95, base_render: 'Flat Base' })
  try {
    await start()
    const before = seen.overlays.at(-1)
    expect(before.priceLinesFor('AMD'), 'AMD is not picked yet').toEqual([expect.objectContaining({ price: 95 })])
    expect(before.priceLinesFor('NVDA')).toBe(null)
    expect(before.priceLinesFor('AMD'), 'the same line is the same array').toBe(before.priceLinesFor('AMD'))
    fireEvent.click(rowOf('w-r', 'AMD'))
    await waitFor(() => expect(sym()).toBe('AMD'))
    await settle(30)
    expect(seen.overlays.at(-1)).toBe(before)
  } finally { LISTS[JSON.stringify(ONE.spec.filters)][1] = row('AMD', 90) }
})

test("R8 the list's refresh in a session is nothing to the chart", async () => {
  LISTS[JSON.stringify(ONE.spec.filters)][0] = row('NVDA', 100, { base_pivot_px: 105, base_render: 'Flat Base' })
  try {
    await start()
    await settle(200)
    const before = seen.overlays.at(-1), line = before.priceLinesFor('NVDA'), drawn = seen.overlays.length, asks = seen.asks
    expect(line, 'NON-VACUITY: the stock on the chart has a line').toEqual([expect.objectContaining({ price: 105 })])
    seen.live = true
    await settle(600)
    seen.live = false
    expect(seen.asks - asks, 'NON-VACUITY: the list was asked for again').toBeGreaterThanOrEqual(3)
    expect(seen.overlays.at(-1).priceLinesFor('NVDA'), 'the same line is the same array').toBe(line)
    expect(seen.overlays.length - drawn, 'the chart was rendered for a list that says the same').toBe(0)
    LISTS[JSON.stringify(ONE.spec.filters)][0] = row('NVDA', 100, { base_pivot_px: 107, base_render: 'Flat Base' }) // CONTROL: a pivot that moved
    seen.live = true
    await settle(400)
    expect(seen.overlays.at(-1).priceLinesFor('NVDA')).toEqual([expect.objectContaining({ price: 107 })])
  } finally { LISTS[JSON.stringify(ONE.spec.filters)][0] = row('NVDA', 100) }
})
