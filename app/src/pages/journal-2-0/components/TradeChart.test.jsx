/**
 * The chart of a trade's page and of a position's page (TradeChart.jsx, 2026-12-28). ChartPane is a stand-in here; pages/DarkPool.realChart.test.jsx has
 * the real one in the same wrapper.
 *   J1 its switch on and the chart's code here: the chart is there in the page's first commit, and "Loading chart…" never is
 *   J2 the code still on its way: the stand-in, then the chart when it lands
 *   J3 code that cannot be fetched: said in the chart's box, the page stays, nothing reloads, and the button asks again
 *   J4 its switch not touched: React's own way, the page's <Suspense> first, as before
 * Mutation proof: TradeChart always the lazy one -> J1, J3 red; never -> J4 red; `failed` not handed on -> J3 red; one sentence for both -> J3 red.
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
/** The chart as the pages hold it; returns whether the page's own stand-in, or the chart's, was in the first commit. */
const page = async ({ here = false } = {}) => {
  const { default: TradeChart } = await import('./TradeChart')
  if (here) await act(async () => { await (await import('../../../components/chart/pane/ReadyChartPane')).loadChartPane() })
  render(<main><Suspense fallback={<div>Loading chart…</div>}><TradeChart sym="AMD" tf="D" /></Suspense></main>)
  return !!screen.queryByText('Loading chart…')
}

describe("the Journal's chart", () => {
  test('J1 there with the page once its code is here', async () => {
    on()
    expect(await page({ here: true })).toBe(false)
    expect(screen.getByTestId('chart-pane').textContent).toBe('AMD')
  })
  test('J2 a stand-in while its code is on its way', async () => {
    on()
    expect(await page()).toBe(true)
    expect((await screen.findByTestId('chart-pane')).textContent).toBe('AMD')
    expect(screen.queryByText('Loading chart…')).toBeNull()
  })
  test('J3 says when it cannot be fetched, and asks again', async () => {
    on(); st.fails = true; online(false)
    await page()
    expect(await screen.findByText('You are offline, so this chart could not load.')).toBeTruthy()
    expect(sessionStorage.length, 'no mark a reload leaves').toBe(0)
    online(true); codeIs() // (the test runner asks a module that failed only once: a new one stands for the browser asking again)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/reload the page when it suits you/)).toBeTruthy()
    st.fails = false; codeIs()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect((await screen.findByTestId('chart-pane')).textContent).toBe('AMD')
  })
  test('J4 as before until its switch is turned on', async () => {
    expect(await page({ here: true }), "the page's own stand-in, its code here or not").toBe(true)
    await waitFor(() => expect(screen.getByTestId('chart-pane').textContent).toBe('AMD'))
  })
})
