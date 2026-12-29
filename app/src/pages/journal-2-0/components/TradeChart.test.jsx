/**
 * The chart of a trade's page and of a position's page (TradeChart.jsx, 2026-12-28). ChartPane is a stand-in here; pages/DarkPool.realChart.test.jsx has
 * the real one in the same wrapper. "From the Journal": the ticker popup's file is here, and the wrapper with it.
 *   J1 from the Journal, its switch on and the chart's code here: the chart is there in the page's first commit, and "Loading chart…" never is
 *   J2 the code still on its way: the stand-in, then the chart when it lands
 *   J3 code that cannot be fetched: said in the chart's box, the page stays, nothing reloads, and the button asks again
 *   J5 it cannot be fetched the second time either (Chromium does not even ask): the button loads the page again, and only a press does; offline it never does
 *   J4 its switch not touched: React's own way, the page's <Suspense> first, as before
 *   J6 from a link: the wrapper is not here, and is not fetched for this: as before, switch on or not
 *   J7 the popup's file lands while such a chart is up: the chart stays, the same one
 * Mutation proof: TradeChart always the lazy one -> J1, J3 red; the switch not asked -> J4 red; `failed` not handed on -> J3 red; one sentence for both -> J3
 * red; the press not remembered -> J5 red; the page offered while offline -> J5 red; the wrapper never put where it is looked for -> J1, J3 red; the wrapper
 * imported -> J6 red; the wrapper looked for at every render -> J7 red.
 */
import { Suspense } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ fails: false }))
const codeIs = () => vi.doMock('../../../components/chart/pane/ChartPane', () => {
  if (st.fails) throw new Error('Failed to fetch dynamically imported module')
  return { default: ({ sym }) => <div data-testid="chart-pane">{sym}</div> }
})
const online = v => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
beforeEach(() => { vi.resetModules(); localStorage.clear(); sessionStorage.clear(); st.fails = false; codeIs() })
afterEach(() => { cleanup(); delete navigator.onLine })
const on = () => localStorage.setItem('uct.listPress.trades', '1')
const popupsFile = () => import('../../../components/chart/pane/ReadyChartPane')
const LOADING = 'Loading chart…'
/** The chart as the pages hold it; returns whether the page's own stand-in, or the chart's, was in the first commit. */
const page = async ({ here = false, link = false } = {}) => {
  if (!link) await popupsFile()
  if (here) await act(async () => { await (await popupsFile()).loadChartPane() })
  const { default: TradeChart } = await import('./TradeChart')
  const ui = tf => <main><Suspense fallback={<div>{LOADING}</div>}><TradeChart sym="AMD" tf={tf} /></Suspense></main>
  const { rerender } = render(ui('D'))
  return { waited: !!screen.queryByText(LOADING), again: () => rerender(ui('W')) }
}

describe("the Journal's chart", () => {
  test('J1 there with the page once its code is here', async () => {
    on()
    expect((await page({ here: true })).waited).toBe(false)
    expect(screen.getByTestId('chart-pane').textContent).toBe('AMD')
  })
  test('J2 a stand-in while its code is on its way', async () => {
    on()
    expect((await page()).waited).toBe(true)
    expect((await screen.findByTestId('chart-pane')).textContent).toBe('AMD')
    expect(screen.queryByText(LOADING)).toBeNull()
  })
  test('J3 says when it cannot be fetched, and asks again', async () => {
    on(); st.fails = true; online(false)
    await page()
    expect(await screen.findByText('You are offline, so this chart could not load.')).toBeTruthy()
    expect(sessionStorage.length, 'no mark a reload leaves').toBe(0)
    online(true); st.fails = false; codeIs() // (the test runner asks a module that failed only once: a new one stands for the browser asking again)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findByTestId('chart-pane')).textContent).toBe('AMD')
  })
  test('J5 the second failure offers the page, and only a press loads it', async () => {
    const was = window.location, reload = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { ...was, href: String(was.href), reload } })
    try {
      on(); st.fails = true
      await page()
      const press = async name => fireEvent.click(await screen.findByRole('button', { name }))
      expect(await screen.findByText('This chart could not load.')).toBeTruthy()
      online(false); codeIs(); await press('Try again')
      expect(await screen.findByText(/^You are offline/), 'offline, the page is not offered').toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Reload the page' })).toBeNull()
      online(true); codeIs(); await press('Try again')
      expect(await screen.findByText(/^This chart still could not load/)).toBeTruthy()
      expect([reload.mock.calls.length, !!screen.queryByRole('button', { name: 'Try again' })]).toEqual([0, false])
      await press('Reload the page')
      expect(reload).toHaveBeenCalledTimes(1)
    } finally { Object.defineProperty(window, 'location', { configurable: true, value: was }) }
  })
  test('J4 as before until its switch is turned on', async () => {
    expect((await page({ here: true })).waited, "the page's own stand-in, its code here or not").toBe(true)
    await waitFor(() => expect(screen.getByTestId('chart-pane').textContent).toBe('AMD'))
  })
  test('J6 from a link: as before, and the wrapper is not fetched for it', async () => {
    on()
    expect((await page({ link: true })).waited).toBe(true)
    expect((await screen.findByTestId('chart-pane')).textContent).toBe('AMD')
    expect((await import('../../../lib/chartSpeed')).readyChart.Pane).toBeNull()
  })
  test("J7 the popup's file landing later leaves the chart that is up", async () => {
    on()
    const { again } = await page({ link: true })
    const chart = await screen.findByTestId('chart-pane')
    await act(async () => { await (await popupsFile()).loadChartPane() })
    expect((await import('../../../lib/chartSpeed')).readyChart.Pane, 'NON-VACUITY: the wrapper is here now').toBeTruthy()
    again()
    expect(screen.getByTestId('chart-pane')).toBe(chart)
  })
})
