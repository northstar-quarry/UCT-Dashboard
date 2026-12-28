/**
 * What a ticker's popup asks for before it opens (components/popupAhead.js, 2026-12-28). The chart here is a stand-in whose code arrives when a test
 * lets it; TickerPopup.realChart.test.jsx has the real one.
 *   H1 a ticker the mouse stays on: its days, once, from the store the chart reads, and only when the chart's code (which brings that
 *      store) is here; the older module's hover read, whose answer nobody took, is not sent
 *   H2 a mouse drawn across tickers asks for none of them; of those rested on while the code was on its way only the last is asked for
 *   H3 the popup opened, by a click or by a key: its other timeframes, from the same store
 *   H4 its switch off: the calls as they were
 * Mutation proof: the days asked for without waiting for the code -> H1 red; the wait dropped -> H2 red; onMouseLeave removed -> H2 red; `wanted`
 * ignored -> H2 red; popupOpened out of the click -> H3 red, out of the key -> H3 red; the switch ignored -> H4 red.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ store: [], direct: [] }))
vi.mock('../utils/prefetchBars', async orig => ({ ...(await orig()), prefetchBar: (s, tf) => { st.direct.push(`hover ${s} ${tf}`) }, prefetchAllTimeframes: s => { st.direct.push(`open ${s}`) }, prefetchBarOnIntent: s => { st.direct.push(`intent ${s}`) } }))
vi.mock('../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: () => {}, suspend: () => {} }) }))

const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
let TickerPopup, REST, gate, letIn
beforeEach(() => {
  st.store.length = 0; st.direct.length = 0; gate = null; localStorage.clear(); mouse(true)
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' }))
  vi.resetModules()
  delete globalThis.__uctStoreWarmers
  vi.doMock('./chart/pane/ChartPane', () => {
    globalThis.__uctStoreWarmers = { prefetchBarOnIntent: (s, tf, o) => { st.store.push(`hover ${s} ${tf} ${o?.delay}`) }, prefetchAllTimeframes: s => { st.store.push(`open ${s}`) } }
    return { default: ({ sym }) => <div data-testid="chart-pane" data-sym={sym} /> }
  })
})
afterEach(() => { cleanup(); delete globalThis.__uctStoreWarmers; if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia })

const codeLater = () => { gate = new Promise(r => { letIn = r }) }
const open = async () => {
  const pane = await import('./chart/pane/ReadyChartPane')
  if (gate) { // the code is on its way until the test lets it in
    const once = gate.then(pane.loadChartPane)
    vi.doMock('./chart/pane/ReadyChartPane', () => ({ ...pane, loadChartPane: () => once }))
  }
  ;({ default: TickerPopup } = await import('./TickerPopup'))
  ;({ POPUP_REST_MS: REST } = await import('./popupAhead'))
  const { renderWithProviders } = await import('../test-utils')
  vi.doUnmock('./chart/pane/ReadyChartPane')
  renderWithProviders(<>{['AMD', 'ARM', 'NVDA'].map(s => <TickerPopup key={s} sym={s} />)}</>)
}
const ticker = s => screen.getByTestId(`ticker-${s}`)
const onto = s => fireEvent.mouseEnter(ticker(s))
const off = s => fireEvent.mouseLeave(ticker(s))

describe("a ticker's popup, before it opens", () => {
  test('H1 the days of the ticker the mouse stays on, from the store its chart reads', async () => {
    codeLater()
    await open()
    onto('AMD')
    await wait(REST + 40)
    expect([st.store, st.direct], 'its code is not here').toEqual([[], []])
    letIn()
    await waitFor(() => expect(st.store).toEqual(['hover AMD D 0']))
    await wait(50)
    expect([st.store, st.direct], 'once, and nothing of the older kind').toEqual([['hover AMD D 0'], []])
  })

  test('H2 not of the tickers it crosses, nor of one it left while the code was on its way', async () => {
    await open()
    for (const s of ['AMD', 'ARM', 'NVDA']) { onto(s); await wait(20); off(s) }
    await wait(REST + 60)
    expect(st.store).toEqual([])
    onto('ARM') // CONTROL: one it stays on
    await wait(REST + 60)
    expect(st.store).toEqual(['hover ARM D 0'])
    cleanup(); vi.resetModules(); st.store.length = 0
    codeLater()
    await open()
    onto('AMD'); await wait(REST + 40); off('AMD')
    onto('NVDA'); await wait(REST + 40)
    letIn()
    await waitFor(() => expect(st.store.length).toBeGreaterThan(0))
    await wait(50)
    expect(st.store).toEqual(['hover NVDA D 0'])
  })

  test('H3 its other timeframes once it opens, by a click or a key', async () => {
    await open()
    fireEvent.click(ticker('AMD'))
    await waitFor(() => expect(st.store).toEqual(['open AMD']))
    fireEvent.click(screen.getByLabelText('Close chart'))
    fireEvent.keyDown(ticker('ARM'), { key: 'Enter' })
    await waitFor(() => expect(st.store).toEqual(['open AMD', 'open ARM']))
    expect(st.direct).toEqual([])
  })

  test('H4 with its switch off, as before', async () => {
    localStorage.setItem('uct.tickerPopup.warm', '0')
    await open()
    onto('AMD')
    fireEvent.click(ticker('AMD'))
    await wait(REST + 60)
    expect([st.store, st.direct]).toEqual([[], ['hover AMD D', 'open AMD']])
  })
})
