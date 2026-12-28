/**
 * What a ROW that shows a ticker asks for under the mouse, before the pointer is on the ticker itself (components/popupAhead.js hoverRow, 2026-12-28):
 * the movers rail and the catalyst table, the dashboard's two lists. The chart's code here is a stand-in that brings the store's warmers, as the real one
 * does; TickerPopup.realChart.test.jsx has the real chart.
 *   R1 a row the mouse stays on: its days, once, from the store the popup's chart reads; the older module is not asked
 *   R2 a row it crosses, or leaves before the wait is over: nothing
 *   R3 the chart's code not here yet: the older module's read, by the same rule, and that code (2.3 MB) is not fetched for a row
 *   R4 the popup's switch off: the older module's read, as it was
 *   R5 the row and the REAL ticker in it: coming onto the ticker does not start the row's wait again, and leaving it for the rest of the row does not end it;
 *      leaving the row ends both
 *   R7 a finger (a tap runs the mouse's events too): nothing, on a row or its ticker
 *   R6 a row whose days went to the older module before the chart's code was here: the ticker in it, rested on, asks the store
 * Mutation proof, in each list: the row's handler off -> R1 red; onPointerLeave off -> R2 red; the row's days asked for as a
 * ticker's are (hoverTicker) -> R3 red; hoverRow without its switch -> R4 red; the ticker's wait
 * started anew -> R5 red; a ticker's leave ending its row's wait -> R5 red; the older module's answer taken for the store's -> R6 red;
 * the mouse not asked for -> R7 red.
 */
import { act, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ store: [], direct: [], code: 0 }))
vi.mock('../utils/prefetchBars', async orig => ({ ...(await orig()), prefetchBarOnIntent: (s, tf) => { st.direct.push(`${s} ${tf}`) } }))
vi.mock('./voice/ReadAloudButton', () => ({ default: () => null }))
vi.mock('../hooks/useTweetFeed', () => ({ default: () => ({ data: [] }) }))
vi.mock('../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: () => {}, suspend: () => {} }) }))

const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const SYMS = ['AMD', 'ARM', 'NVDA']
const json = body => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => '{}' })
const LISTS = {
  'the movers rail': { from: () => import('./MoversSidebar'), props: { data: { ripping: SYMS.map(sym => ({ sym, pct: '+1.00%' })), drilling: [] } } },
  'the catalyst table': { from: () => import('./tiles/CatalystTable'), props: { compact: true, title: 'MOVERS' } },
}
let REST, code
beforeEach(() => {
  st.store.length = 0; st.direct.length = 0; st.code = 0; localStorage.clear(); mouse(true)
  globalThis.fetch = vi.fn(async u => json(String(u).startsWith('/api/catalysts/today')
    ? { rows: SYMS.map((ticker, i) => ({ ticker, tag: 'Gapper', grade: 'B', price: 100, gap_pct: 5 - i, vol_x: 1, thesis_text: 'gap' })), market_date: '2026-11-13', refreshed_at: Math.floor(Date.now() / 1000) }
    : String(u).startsWith('/api/watchlists') ? [] : {}))
  vi.resetModules()
  delete globalThis.__uctStoreWarmers
  vi.doMock('./chart/pane/ChartPane', () => {
    st.code += 1
    globalThis.__uctStoreWarmers = { prefetchBarOnIntent: (s, tf) => { st.store.push(`${s} ${tf}`) } }
    return { default: () => null }
  })
})
afterEach(() => { cleanup(); delete globalThis.__uctStoreWarmers; if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia })

describe.each(Object.entries(LISTS))('a row of %s under the mouse', (_name, { from, props }) => {
  let at
  const open = async ({ here = true } = {}) => {
    const { default: List } = await from()
    ;({ POPUP_REST_MS: REST } = await import('./popupAhead'))
    ;({ loadChartPane: code } = await import('./chart/pane/ReadyChartPane'))
    const { renderWithProviders, screen } = await import('../test-utils')
    const { HubProvider } = await import('../hub/HubContext')
    renderWithProviders(<HubProvider><List {...props} /></HubProvider>)
    await screen.findByTestId('ticker-NVDA')
    if (here) await act(async () => { await code() })
    at = s => screen.getByTestId(`ticker-${s}`)
  }
  // (over the ticker's text: the row's own enter fires for whatever is inside it)
  const onto = s => fireEvent.pointerEnter(at(s))
  const off = s => fireEvent.pointerLeave(at(s))

  test('R1 the one it stays on, from the store its popup reads', async () => {
    await open()
    onto('AMD')
    await wait(REST + 60)
    expect([st.store, st.direct]).toEqual([['AMD D'], []])
  })
  test('R2 not one it crosses', async () => {
    await open()
    for (const s of SYMS) { onto(s); await wait(20); off(s) }
    await wait(REST + 60)
    expect(st.store).toEqual([])
    onto('ARM') // CONTROL
    await wait(REST + 60)
    expect(st.store).toEqual(['ARM D'])
  })
  test('R3 before the chart is here, from the older module, and it does not fetch the chart', async () => {
    await open({ here: false })
    onto('ARM'); await wait(20); off('ARM')
    onto('AMD')
    await wait(REST + 60)
    expect([st.code, st.store, st.direct]).toEqual([0, [], ['AMD D']])
  })
  test('R4 with the switch off, as before', async () => {
    localStorage.setItem('uct.tickerPopup.warm', '0')
    await open()
    onto('AMD'); await wait(20); off('AMD')
    await wait(REST + 60)
    expect([st.store, st.direct], 'at once, a row only crossed too').toEqual([[], ['AMD D']])
  })

  // (the pointer as the browser tells it: pointer events to the row, mouse events to the ticker inside it)
  const ontoTicker = s => fireEvent.mouseEnter(at(s))
  const offTicker = s => fireEvent.mouseLeave(at(s))
  test('R5 a row and its ticker are one wait', async () => {
    await open()
    onto('AMD'); await wait(REST - 50); ontoTicker('AMD')
    await wait(80)
    expect(st.store, 'by the time the row alone would have asked').toEqual(['AMD D'])
    await wait(REST + 40)
    expect(st.store, 'and once').toEqual(['AMD D'])
    offTicker('AMD'); off('AMD')
    st.store.length = 0
    onto('ARM'); ontoTicker('ARM'); await wait(20); offTicker('ARM')
    await wait(REST + 40)
    expect(st.store, 'crossed its ticker, and stayed on the row').toEqual(['ARM D'])
    off('ARM'); st.store.length = 0
    onto('NVDA'); ontoTicker('NVDA'); await wait(20); off('NVDA'); offTicker('NVDA')
    await wait(REST + 40)
    expect(st.store, 'left both').toEqual([])
  })
  test('R7 a finger', async () => {
    mouse(false)
    await open({ here: false })
    onto('AMD'); ontoTicker('AMD')
    await wait(REST + 80)
    expect([st.code, st.store, st.direct]).toEqual([0, [], []])
  })
  test('R6 a ticker in a row that asked before the chart was here', async () => {
    await open({ here: false })
    onto('AMD'); await wait(REST + 40)
    expect([st.store, st.direct]).toEqual([[], ['AMD D']])
    ontoTicker('AMD')
    await wait(REST + 60)
    expect([st.store, st.direct]).toEqual([['AMD D'], ['AMD D']])
  })
})
