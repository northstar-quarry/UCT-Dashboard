/**
 * The dark pool's chart is asked for BEFORE the row is clicked (pages/darkPool/chartAhead.js, 2026-12-28). A row's chart is built by the
 * click, and until then this page asked for nothing: its first opening on the live site waited 1.2 to 3.4 s for the chart's code and
 * the ticker's days. The chart here is a stand-in whose code arrives when a test lets it (DarkPool.realChart.test.jsx has the real one).
 *   A1 the page's rows in and the browser idle: the chart's code is asked for, before any row is touched; not while the page still loads
 *   A2 the first click, its code here, draws the chart in the click itself: "Loading chart…" is never shown
 *   A3 a row the mouse stays on: its days, on the timeframe the row opens on, once, from the store the chart reads; and only when the chart's
 *      code (which brings that store) is here
 *   A4 every list of the page: the overview's four, the zone tables, a category, a sector and the search
 *   A5 a mouse drawn across the rows asks for nothing; of the rows passed while the code was on its way only the newest is asked for
 *   A6 a press asks at once; a right press and a finger do not
 *   A7 a row a wheel turn left under a pointer that never moved is not asked for
 *   A8 an open row asks for nothing: its click closes it
 *   A10 the chart's code cannot be fetched at the click: the row says so, offline or not; the tab and the rows stay, and nothing
 *      reloads. Its button asks again, and so does opening a row
 *   A11 its switch off, the chart is React's own `lazy`, as it was: its stand-in is drawn, and a failure is the error boundary's
 *   A9 with no mouse (a phone), or its switch off, nothing at all is asked for ahead; on a metered line only the click that opens a row
 *      starts the download, and once the code is here a row the mouse stays on asks for its days
 * Mutation proof: useIdleWhen's line removed -> A1, A2 red; its `dpData` dropped -> A1 red; React's own `lazy` for the chart (`plain` always) -> A2, A10 red; `plain` never -> A11 red; a failed load handed to the boundary -> A10 red; one
 * sentence for both -> A10 red; `again` that does not ask -> A10 red; `rowPointer`
 * not handed to the page -> A3 to A7 red; the days asked for without waiting for the code -> A3 red; `wanted` ignored -> A5 red; the tag off
 * one list's rows -> A4 red; `opens` ignoring an open row -> A8 red; the mouse, the switch, the line's rule dropped, or a row's own line rule -> A9 red; the key-quiet
 * rule out of useRowAsk -> A7 red.
 */
import { Component } from 'react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ codeAsked: 0, fails: false, store: [], legacy: [], shown: [] }))
vi.mock('../components/TickerPopup', () => ({ default: ({ sym, children }) => <span>{children || sym}</span> }))
vi.mock('../utils/prefetchBars', () => ({ prefetchBarOnIntent: (sym, tf) => { st.legacy.push(`${sym} ${tf}`) } }))

const item = (t, cat, extra = {}) => ({ t, cat, last: 100, lo: 95, hi: 105, bigPrint: 98, bigPrintN: 9e7, bigPrintDate: '12/24', bigPrintDk: '2026-12-24', bigPrintPctAvgVol: 60, n: 5e9, c: 12, days: 3, pos: 'above', pct: 2, top5: [], prices: [], w: [], sector: 'Technology', signals: [], ...extra })
const SIG = { type: 'YEARLY_RECORD', label: 'Yearly record', icon: '*' }
const ALPHA = item('ALFA', 'Large Cap', { signals: [SIG] }), BRAVO = item('BRVO', 'Mid Cap'), CHARLIE = item('CHRL', 'Mid Cap'), DELTA = item('DLTA', 'Large Cap', { pos: 'below', pct: -2 })
const PAGE = {
  dates: ['2026-12-24'], allItems: [ALPHA, BRAVO, CHARLIE, DELTA],
  categories: [{ name: 'Large Cap', desc: '', items: [ALPHA, DELTA], count: 2, totalNotional: 1e10 }, { name: 'Mid Cap', desc: '', items: [BRAVO, CHARLIE], count: 2, totalNotional: 1e10 }],
  above: [ALPHA, BRAVO, CHARLIE], below: [DELTA], unusual: [], phantom: [], options: [], alpha: [], themes: [],
  meta: { tradingDays: 1, totalTrades: 10, totalTickers: 4, totalNotional: 2e10, dateRange: 'Dec 24' },
}

const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
let DarkPool, WARM, letIn, gate, pageIn
beforeEach(async () => {
  fresh()
  gate = null
  Object.assign(st, { codeAsked: 0, fails: false, store: [], legacy: [], shown: [] })
  localStorage.clear()
  window.matchMedia = q => ({ matches: q.includes('hover'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  window.requestIdleCallback = cb => setTimeout(cb, 0)
  window.cancelIdleCallback = clearTimeout
  const page = new Promise(r => { pageIn = r })
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (String(url).startsWith('/api/darkpool/aggregated')) { await page; return { ok: true, status: 200, json: async () => PAGE } }
    return { ok: true, status: 200, json: async () => ({}) }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  cleanup(); vi.restoreAllMocks(); delete globalThis.__uctStoreWarmers; delete window.requestIdleCallback; delete window.cancelIdleCallback; delete navigator.connection
  if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia
})

/** A new page load. The chart's code brings in the store's own way of asking for a ticker's days. */
function fresh() {
  vi.resetModules()
  delete globalThis.__uctStoreWarmers
  codeIs()
}
function codeIs() {
  vi.doMock('../components/chart/pane/ChartPane', () => {
    st.codeAsked += 1
    if (st.fails) throw new TypeError('Failed to fetch dynamically imported module')
    globalThis.__uctStoreWarmers = { prefetchBarOnIntent: (sym, tf, o) => { st.store.push(`${sym} ${tf} ${o?.delay}`) } }
    return { default: ({ sym, tf }) => { st.shown.push(`${sym} ${tf}`); return <div data-testid="chart-pane" data-sym={sym} data-tf={tf} /> } }
  })
}
const load = async () => {
  vi.doUnmock('../components/chart/pane/ReadyChartPane')
  if (gate) { // the code is on its way until the test lets it in
    const pane = await import('../components/chart/pane/ReadyChartPane'), once = gate.then(pane.loadChartPane)
    vi.doMock('../components/chart/pane/ReadyChartPane', () => ({ ...pane, loadChartPane: () => once }))
  }
  ({ default: DarkPool } = await import('./DarkPool')); ({ ROW_HOVER_WARM_MS: WARM } = await import('../components/chart/useRowAsk'))
}
const open = async (tab = 'Above Zone') => {
  await load()
  render(<DarkPool />)
  pageIn()
  await screen.findByText('DARK POOL SCANNER')
  if (tab) fireEvent.click(screen.getByRole('button', { name: new RegExp(tab) }))
  await wait(20)
}
const codeLater = () => { gate = new Promise(r => { letIn = r }) }
const rowsOf = t => [...document.querySelectorAll('[title="Click to show dark pool chart"]')].filter(r => r.textContent.includes(t))
const rowOf = t => rowsOf(t)[0]
// (jsdom's pointer events may carry no type of pointer of their own)
const pointer = (type, el, init = {}) => {
  const e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40, ...init })
  for (const [k, v] of Object.entries({ pointerType: 'mouse', button: 0, ...init })) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  act(() => { fireEvent(el, e) })
}
const rest = async (el, init) => { pointer('pointerOver', el, init); await wait(WARM + 60) }

describe('the dark pool asks for its chart ahead of the click', () => {
  test('A1 its code, once the page has its rows and nothing else to do', async () => {
    await load()
    render(<DarkPool />)
    await wait(60)
    expect(st.codeAsked, 'the page is still loading its own numbers').toBe(0)
    pageIn()
    await screen.findByText('DARK POOL SCANNER')
    await waitFor(() => expect(st.codeAsked).toBe(1))
    expect([st.store, st.legacy], 'and no ticker: nobody has chosen one').toEqual([[], []])
  })

  test('A2 so the first click draws the chart itself', async () => {
    await open()
    await waitFor(() => expect(globalThis.__uctStoreWarmers).toBeTruthy())
    await wait(20)
    const drawn = [], seen = new MutationObserver(rs => { for (const r of rs) for (const n of r.addedNodes) drawn.push(n.textContent) })
    seen.observe(document.body, { childList: true, subtree: true })
    fireEvent.click(rowOf('BRVO'))
    expect(screen.getByTestId('chart-pane').dataset.sym).toBe('BRVO')
    await wait(20)
    seen.disconnect()
    expect(drawn.join(), 'NON-VACUITY: what the click drew').toContain('Total dark pool premium')
    expect(drawn.join()).not.toContain('Loading chart…')
  })

  test('A3 the days of the row the mouse stays on, from the store the chart reads, on the timeframe it opens on', async () => {
    codeLater()
    await open()
    await rest(rowOf('BRVO').querySelectorAll('td')[4])
    expect([st.store, st.legacy], 'its code is not here: what is asked for now the chart would ask for again').toEqual([[], []])
    letIn()
    await waitFor(() => expect(st.store.length).toBeGreaterThan(0))
    await wait(50)
    expect([st.store, st.legacy]).toEqual([['BRVO D 0'], []])
    fireEvent.click(rowOf('BRVO'))
    expect(await screen.findByTestId('chart-pane')).toBeTruthy()
    expect(st.shown[0]).toBe('BRVO D')
  })

  test('A4 in every list of the page', async () => {
    await open(null)
    await wait(20)
    const lists = [...new Set(['ALFA', 'BRVO', 'CHRL', 'DLTA'].flatMap(t => rowsOf(t)).map(r => r.parentElement))]
    expect(lists.length, 'NON-VACUITY: notable activity, biggest prints, notable prints').toBeGreaterThanOrEqual(3)
    const seen = async (el, t) => { st.store.length = 0; pointer('pointerOver', document.body.querySelector('.dp-tabs')); await rest(el, { clientX: 40 + Math.random() * 400 }); expect(st.store, el.outerHTML.slice(0, 160)).toEqual([`${t} D 0`]) }
    for (const l of lists) { const r = [...l.children].find(x => x.title === 'Click to show dark pool chart'); await seen(r, /ALFA|BRVO|CHRL|DLTA/.exec(r.textContent)[0]) }
    const wide = [...document.querySelectorAll('div')].filter(d => d.style.cursor === 'pointer' && d.style.padding === '9px 6px') // the notable stocks
    expect(wide.length).toBe(1)
    await seen(wide[0], 'ALFA')
    fireEvent.click(screen.getByText(/Biggest of the Year/))
    const pattern = [...document.querySelectorAll('div')].filter(d => d.style.cursor === 'pointer' && d.style.gridTemplateColumns)
    expect(pattern.length, 'a pattern group').toBeGreaterThanOrEqual(1)
    await seen(pattern[0], 'ALFA')
    fireEvent.click(screen.getByRole('button', { name: /By Category/ }))
    await seen(rowOf('ALFA'), 'ALFA')
    fireEvent.click(screen.getByRole('button', { name: /Below Zone/ }))
    await seen(rowOf('DLTA'), 'DLTA')
    fireEvent.click(screen.getByRole('button', { name: /^Search/ }))
    fireEvent.change(screen.getByLabelText('Search ticker'), { target: { value: 'CHRL' } })
    await seen(rowsOf('CHRL').at(-1), 'CHRL')
  }, 20000)

  test('A5 not for the rows a mouse only crosses, and of those passed while the code loads only the newest', async () => {
    codeLater()
    await open()
    for (const t of ['ALFA', 'BRVO', 'CHRL']) { pointer('pointerOver', rowOf(t)); await wait(20) }
    pointer('pointerOut', rowOf('CHRL'), { relatedTarget: document.body })
    await wait(WARM + 60)
    await rest(rowOf('ALFA'))
    await rest(rowOf('BRVO'))
    letIn()
    await waitFor(() => expect(st.store.length).toBeGreaterThan(0))
    await wait(50)
    expect(st.store).toEqual(['BRVO D 0'])
  })

  test('A6 at once for a press, never for a right press or a finger', async () => {
    await open()
    await wait(20)
    await rest(rowOf('BRVO'), { pointerType: 'touch' })
    pointer('pointerDown', rowOf('BRVO'), { pointerType: 'touch' })
    pointer('pointerDown', rowOf('BRVO'), { button: 2 })
    await wait(20)
    expect(st.store).toEqual([])
    pointer('pointerDown', rowOf('BRVO'))
    await wait(0)
    expect(st.store).toEqual(['BRVO D 0'])
  })

  test('A7 not for a row a wheel turn left under a pointer that never moved', async () => {
    await open()
    await rest(rowOf('ALFA'))
    st.store.length = 0
    act(() => { window.dispatchEvent(new Event('wheel')) })
    await rest(rowOf('BRVO')) // the same place on the screen
    expect(st.store).toEqual([])
    await rest(rowOf('CHRL'), { clientY: 90 }) // CONTROL: the pointer moved onto this one
    expect(st.store).toEqual(['CHRL D 0'])
  })

  test('A8 nor for a row that is open', async () => {
    await open()
    await wait(20)
    fireEvent.click(rowOf('BRVO'))
    await wait(1100)
    await rest(screen.getByTitle('Click to hide chart'))
    expect(st.store).toEqual([])
  })

  test('A9 without a mouse or with its switch off, nothing; on a metered line only a click downloads', async () => {
    window.matchMedia = q => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    await open()
    await rest(rowOf('BRVO'))
    expect([st.codeAsked, st.store]).toEqual([0, []])
    cleanup(); fresh()
    window.matchMedia = q => ({ matches: q.includes('hover'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
    localStorage.setItem('uct.listPress.darkpool', '0')
    await open()
    await rest(rowOf('BRVO'))
    pointer('pointerDown', rowOf('BRVO'))
    await wait(20)
    expect([st.codeAsked, st.store]).toEqual([0, []])
    cleanup(); fresh(); localStorage.clear()
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    await open()
    await wait(60)
    expect(st.codeAsked).toBe(0)
    await rest(rowOf('BRVO'), { clientY: 90 })
    pointer('pointerDown', rowOf('BRVO'))
    await wait(20)
    expect([st.codeAsked, st.store], 'a row the mouse stays on, or presses').toEqual([0, []])
    fireEvent.click(rowOf('BRVO'))
    expect(await screen.findByTestId('chart-pane')).toBeTruthy()
    expect(st.codeAsked).toBe(1)
    await wait(1100) // (the press just made is long over)
    await rest(rowOf('CHRL'), { clientY: 140 })
    expect(st.store, 'its code is here: the days alone').toEqual(['CHRL D 0'])
  })

  const online = v => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v })
  test('A10 a chart whose code cannot be fetched says so in its row, and the page stays as it was', async () => {
    window.requestIdleCallback = () => 0 // (never idle: the click is the first to ask)
    st.fails = true
    try {
      online(false)
      await open()
      sessionStorage.clear()
      fireEvent.click(rowOf('ALFA'))
      expect(await screen.findByText(/You are offline, so this chart could not load/)).toBeTruthy()
      online(true); codeIs() // (the test runner asks a module that failed only once: a new one each time stands for the browser asking again)
      fireEvent.click(rowOf('CHRL'))
      expect(await screen.findByText(/This chart could not load\. If it still does not/)).toBeTruthy()
      expect(screen.getByText(/Trading Above Dark Pool Zone/), 'its tab').toBeTruthy()
      expect(rowOf('ALFA'), 'its rows').toBeTruthy()
      expect(sessionStorage.getItem('uct.chunk-reload-attempted'), 'the mark a reload leaves (utils/lazyWithRetry.js)').toBeNull()
      const was = st.codeAsked
      codeIs()
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(st.codeAsked, 'asked once more').toBe(was + 1))
      st.fails = false; codeIs()
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
      expect((await screen.findByTestId('chart-pane')).dataset.sym).toBe('CHRL')
    } finally { delete navigator.onLine }
  })

  test('A11 with its switch off, as it was', async () => {
    localStorage.setItem('uct.listPress.darkpool', '0')
    await open()
    const drawn = [], seen = new MutationObserver(rs => { for (const r of rs) for (const n of r.addedNodes) drawn.push(n.textContent) })
    seen.observe(document.body, { childList: true, subtree: true })
    fireEvent.click(rowOf('BRVO'))
    expect((await screen.findByTestId('chart-pane')).dataset.sym).toBe('BRVO')
    seen.disconnect()
    expect(drawn.join(), "React's own stand-in").toContain('Loading chart…')
    cleanup(); fresh(); st.fails = true
    vi.spyOn(console, 'error').mockImplementation(() => {})
    class Edge extends Component { state = { said: '' }; static getDerivedStateFromError() { return { said: 'the boundary' } } render() { return this.state.said ? <p>{this.state.said}</p> : this.props.children } }
    await load()
    render(<Edge><DarkPool /></Edge>)
    await screen.findByText('DARK POOL SCANNER')
    fireEvent.click(screen.getByRole('button', { name: /Above Zone/ }))
    fireEvent.click(rowOf('BRVO'))
    expect(await screen.findByText('the boundary')).toBeTruthy()
  })
})
