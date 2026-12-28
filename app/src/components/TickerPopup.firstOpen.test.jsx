/**
 * The FIRST popup of a page load (components/popupAhead.js askPopupChartAhead, chart/pane/ReadyChartPane.jsx; 2026-12-28). On the live site it took
 * 300 ms more than the next one with the chart's code already here: React holds what replaces a lazy part's stand-in for that long. The chart is a
 * stand-in here (TickerPopup.realChart.test.jsx has the real one).
 *   F1 with a ticker on screen the chart's code is asked for before any mouse comes near: once the page has loaded, its own reads have had
 *      POPUP_AHEAD_AFTER_MS, and the browser is idle; not in the idle moments before that
 *   F2 the first popup after that has its chart in the click's own task, and "Loading chart…" is never in the page
 *   F3 a click before the code is here shows the stand-in, and the chart takes its place when the code lands: not 300 ms after the stand-in
 *   F3 CONTROL its switch off: React's own way, still the stand-in when the code has long landed
 *   F4 without a mouse, on a metered line or with its switch off nothing is asked for ahead; a mouse coming onto a ticker still asks
 *   F5 a popup opened from a menu, with no ticker of its own on screen, takes the chart the same way
 *   F6 code that cannot be fetched is said in the popup, offline or not; the page stays, nothing reloads, and the button asks again
 * Mutation proof: the page's load not waited for, or the wait after it dropped -> F1 red; askPopupChartAhead() out of the popup -> F1, F2 red; `plain` always -> F2, F3, F5, F6 red; `plain` never -> F3 CONTROL red; the mouse's
 * rule, the line's rule, the switch dropped -> F4 red; `failed` not handed on -> F6 red; one sentence for both -> F6 red.
 */
import { createRoot } from 'react-dom/client'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ asked: 0, fails: false }))
vi.mock('../utils/prefetchBars', async orig => ({ ...(await orig()), prefetchBar: () => {}, prefetchAllTimeframes: () => {}, prefetchBarOnIntent: () => {} }))
vi.mock('../hooks/useFilingWatch', () => ({ default: () => ({ enabled: false, watchState: () => 'NOT_WATCHING', getWatch: () => null, createOrReactivate: () => {}, suspend: () => {} }) }))

const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = has => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: has && q.includes('hover: hover'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
let TickerPopup, U
const page = () => { vi.resetModules(); st.asked = 0; st.fails = false; codeIs() }
function codeIs() {
  vi.doMock('./chart/pane/ChartPane', () => {
    st.asked += 1
    if (st.fails) throw new Error('Failed to fetch dynamically imported module')
    return { default: ({ sym }) => <div data-testid="chart-pane" data-sym={sym} /> }
  })
}
beforeEach(() => {
  localStorage.clear(); mouse(true)
  window.requestIdleCallback = cb => setTimeout(cb, 30); window.cancelIdleCallback = clearTimeout
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' }))
  page()
})
afterEach(() => {
  cleanup(); delete window.requestIdleCallback; delete window.cancelIdleCallback; delete navigator.connection
  if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia
})
const load = async () => { ({ default: TickerPopup } = await import('./TickerPopup')); U = { ...(await import('../test-utils')), ...(await import('../context/AuthContext')), ...(await import('../context/VoiceContext')) } }
const on = async () => { await load(); U.renderWithProviders(<TickerPopup sym="AMD" />) }
const ticker = () => screen.getByTestId('ticker-AMD')
const ahead = async () => { await waitFor(() => expect(st.asked).toBe(1), { timeout: 6000 }); await wait(50) }
/** Everything `f` puts in the page, or takes out of it again. */
const drawnBy = async f => {
  const all = [], seen = new MutationObserver(rs => { for (const r of rs) for (const n of [...r.addedNodes, ...r.removedNodes]) all.push(n.textContent) })
  seen.observe(document.body, { childList: true, subtree: true })
  await f(); seen.disconnect()
  return all.join(' ')
}

describe('the first popup of a page load', () => {
  test('F1 its code is asked for once the page has loaded, its reads have had their time and the browser is idle', async () => {
    let state = 'interactive'
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => state })
    try {
      await on()
      const { POPUP_AHEAD_AFTER_MS: AFTER } = await import('./popupAhead')
      expect(AFTER).toBeGreaterThanOrEqual(2000)
      await wait(AFTER + 400) // (idle all this time: requestIdleCallback answers in 30 ms here)
      expect(st.asked, 'the page is still loading').toBe(0)
      state = 'complete'; window.dispatchEvent(new Event('load'))
      await wait(AFTER - 400)
      expect(st.asked, 'its own reads first').toBe(0)
      await wait(800)
      expect(st.asked).toBe(1)
    } finally { delete document.readyState }
  }, 30_000)

  test('F2 then its chart is in the click, with no stand-in', async () => {
    await on(); await ahead()
    const drawn = await drawnBy(async () => {
      fireEvent.click(ticker())
      expect(screen.getByTestId('chart-pane').dataset.sym, 'in the click itself').toBe('AMD')
      await wait(50)
    })
    expect(drawn, 'NON-VACUITY: the popup was drawn').toContain('Fundamentals')
    expect(drawn).not.toContain('Loading chart…')
  })

  // React's hold is not kept inside `act`, so these two run on React's own clock.
  const early = async () => {
    window.requestIdleCallback = () => 0 // (never idle: the click is first)
    await load()
    const env = globalThis.IS_REACT_ACT_ENVIRONMENT, box = document.body.appendChild(document.createElement('div')), root = createRoot(box)
    globalThis.IS_REACT_ACT_ENVIRONMENT = false
    const sleep = ms => new Promise(r => setTimeout(r, ms)), has = s => !!document.querySelector(s), loading = () => document.body.textContent.includes('Loading chart…')
    try {
      root.render(<MemoryRouter><U.AuthProvider><U.VoiceProvider><TickerPopup sym="AMD" /></U.VoiceProvider></U.AuthProvider></MemoryRouter>)
      await vi.waitFor(() => { if (!has('[data-testid="ticker-AMD"]')) throw new Error('not yet') })
      document.querySelector('[data-testid="ticker-AMD"]').click()
      await vi.waitFor(() => { if (!loading()) throw new Error('no stand-in yet') }, { interval: 1 })
      const t0 = performance.now()
      await vi.waitFor(() => { if (!has('[data-testid="chart-pane"]')) throw new Error('no chart yet') }, { interval: 2, timeout: 3000 })
      return performance.now() - t0
    } finally { root.unmount(); await sleep(20); box.remove(); globalThis.IS_REACT_ACT_ENVIRONMENT = env }
  }
  test('F3 a click before the code is here: the chart when it lands', async () => {
    expect(await early()).toBeLessThan(250)
  })
  test('F3 CONTROL with its switch off React keeps the stand-in for 300 ms', async () => {
    localStorage.setItem('uct.tickerPopup.code', '0')
    expect(await early()).toBeGreaterThan(280)
  })

  test('F4 nothing ahead without a mouse, on a metered line or with its switch off; the mouse on a ticker asks', async () => {
    const cases = [() => mouse(false), () => Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '3g' } }), () => localStorage.setItem('uct.tickerPopup.code', '0')]
    for (const [i, set] of cases.entries()) {
      cleanup(); localStorage.clear(); mouse(true); delete navigator.connection; page()
      set()
      await on()
      await wait((await import('./popupAhead')).POPUP_AHEAD_AFTER_MS + 300)
      expect(st.asked, `case ${i}`).toBe(0)
      fireEvent.mouseEnter(ticker())
      if (i === 0) { await wait(200); expect(st.asked, 'a finger').toBe(0) } else await waitFor(() => expect(st.asked).toBe(1))
    }
  }, 30_000)


  test('F5 the same for one opened from a menu', async () => {
    await on(); await ahead()
    cleanup()
    U.renderWithProviders(<TickerPopup sym="NVDA" open onClose={() => {}} />)
    expect(screen.getByTestId('chart-pane').dataset.sym).toBe('NVDA')
  })

  test('F6 code that cannot be fetched is said in the popup, and the page stays', async () => {
    const online = v => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
    mouse(false); st.fails = true; online(false); sessionStorage.clear()
    try {
      await on()
      fireEvent.click(ticker())
      expect(await screen.findByText('You are offline, so this chart could not load.')).toBeTruthy()
      expect([!!ticker(), sessionStorage.getItem('uct.chunk-reload-attempted'), sessionStorage.getItem('uct:staleChunkReload')], 'the page, and no mark a reload leaves').toEqual([true, null, null])
      online(true); codeIs() // (the test runner asks a module that failed only once: a new one stands for the browser asking again)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(await screen.findByText(/^This chart could not load\. If it still does not/)).toBeTruthy()
      st.fails = false; codeIs()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect((await screen.findByTestId('chart-pane')).dataset.sym).toBe('AMD')
    } finally { delete navigator.onLine }
  })
})
