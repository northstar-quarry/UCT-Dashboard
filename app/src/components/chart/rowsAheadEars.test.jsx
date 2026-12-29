/**
 * A list whose rows open a page with a chart on it (rowsAheadEars.jsx, 2026-12-28), in the Journal's two lists. The chart's code is a
 * stand-in that counts its askers.
 *   Q1 a trade's row a mouse rests on, or presses, asks for its days once the chart's code is here; the row of an option does not, nor one crossed
 *   Q2 a holding's row, the same
 *   Q3 the chart's code: ROWS_AHEAD_AFTER_MS after the list is up and the browser idle, not before
 *   Q4 its switch not touched: no ears are loaded, and nothing is asked for; the same with the server's chart speed kill, a finger or no mouse
 *   Q5 a metered line: a rested row does not start the download of the code
 *   Q6 the ears cannot be loaded: the list stays as it is
 *   Q7 the switch is read from the browser's storage once per page load, however often the lists are drawn
 * Mutation proof: data-opens-chart off a row -> Q1, Q2 red; `!t.isOption` dropped -> Q1 red; the ears' wait dropped -> Q3 red; the switch taken as on -> Q4
 * red; the kill not asked -> Q4 red; the switch read at every render -> Q7 red; `catch` off the ears -> Q6 red.
 */
import { act, cleanup, createEvent, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const st = vi.hoisted(() => ({ code: 0, asked: [], ears: 0, noEars: false, killed: false, on: true }))
const off = () => { localStorage.clear(); st.on = false }   // (the switch not touched)
vi.mock('../../lib/chartSpeed', async orig => ({ ...(await orig()), chartSpeedKilled: () => st.killed }))
vi.mock('../TickerPopup', () => ({ default: () => null }))   // (there for the build's sake alone: see the import)
vi.mock('../../utils/barsWarm', async orig => ({ ...(await orig()), prefetchBarOnIntent: (sym, tf) => { st.asked.push(`${sym} ${tf}`) } }))
const mm = Object.getOwnPropertyDescriptor(window, 'matchMedia')
const mouse = on => Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: q => ({ matches: on && /hover: hover/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
const wait = ms => act(() => new Promise(r => setTimeout(r, ms)))
let REST, AFTER
beforeEach(() => {
  vi.resetModules(); localStorage.clear(); Object.assign(st, { code: 0, asked: [], ears: 0, noEars: false, killed: false }); mouse(true)
  localStorage.setItem('uct.listPress.trades', '1'); st.on = true
  window.requestIdleCallback = cb => setTimeout(cb, 10); window.cancelIdleCallback = clearTimeout
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '{}' }))
  vi.doMock('./pane/ChartPane', () => { st.code += 1; return { default: () => null } })
  vi.doMock('./rowsAheadEars', async orig => { st.ears += 1; if (st.noEars) throw new Error('Failed to fetch dynamically imported module'); return await orig() })
})
afterEach(() => { cleanup(); delete navigator.connection; delete window.requestIdleCallback; delete window.cancelIdleCallback; if (mm) Object.defineProperty(window, 'matchMedia', mm); else delete window.matchMedia })

const TRADES = [{ id: 1, symbol: 'AMD' }, { id: 2, symbol: 'ARM' }, { id: 'o3', symbol: 'NVDA', isOption: true }]
  .map(t => ({ side: 'Long', shares: 10, entryDate: '2026-11-02', exitDate: '2026-11-05', entryPrice: 10, exitPrice: 11, pnlDollar: 10, pnlDollarNet: 10, result: 'win', ...t }))
const LISTS = {
  trades: async () => { const { default: Table, buildTradesColumns } = await import('../../pages/journal-2-0/components/TradesTable'); return <Table trades={TRADES} visibleColumns={buildTradesColumns().slice(0, 3)} onRowAction={() => {}} /> },
  holdings: async () => { const { default: List } = await import('../../pages/journal-2-0/components/HoldingsList'); return <List positions={['AMD', 'ARM'].map((symbol, i) => ({ id: i + 1, symbol, side: 'Long', shares: 10, entryPrice: 10, avgCost: 10, entryDate: '2026-11-02' }))} prices={{}} /> },
}
const open = async (list = 'trades') => {
  const { renderWithProviders } = await import('../../test-utils')
  const ui = await LISTS[list]()
  ;({ ROW_HOVER_WARM_MS: REST } = await import('./useRowAsk'))
  AFTER = 3000
  renderWithProviders(ui)
  await wait(60)
  // (the ears come late, and later on a busy machine: where they are wanted, wait for them, not for a number of milliseconds)
  const wanted = st.on && !st.noEars
  for (let i = 0; wanted && !document.querySelector('span[hidden]') && i < 100; i++) await wait(50)
  expect(!!document.querySelector('span[hidden]'), 'the ears').toBe(wanted)
}
const row = sym => [...document.querySelectorAll('tr, li')].filter(el => el.textContent.includes(sym)).at(-1)
const pointer = (type, sym, pointerType = 'mouse') => {
  const el = row(sym).firstElementChild, e = createEvent[type](el, { bubbles: true, button: 0, clientX: 40, clientY: 40 })
  for (const [k, v] of [['pointerType', pointerType], ['button', 0], ['clientX', 40], ['clientY', 40]]) if (e[k] !== v) Object.defineProperty(e, k, { value: v })
  act(() => { fireEvent(el, e) })
}
/** What must come, comes: the chart's code is loaded by the first ask, and that takes as long as it takes. */
const soon = async (read, want) => { for (let i = 0; JSON.stringify(read()) !== JSON.stringify(want) && i < 100; i++) await wait(50); expect(read()).toEqual(want) }
const rest = async sym => { pointer('pointerOver', sym); await wait(REST + 60) }

describe('a list whose rows open a chart', () => {
  test('Q1 a trade: its days, for the row rested on or pressed', async () => {
    await open()
    pointer('pointerOver', 'AMD'); await wait(20); pointer('pointerOver', 'ARM'); await wait(20); pointer('pointerOver', 'NVDA')
    await wait(REST + 500)
    expect([st.asked, st.code], 'two crossed, and an option').toEqual([[], 0])
    await rest('AMD')
    await soon(() => [st.asked, st.code], [['AMD D'], 1])
    pointer('pointerDown', 'ARM')
    await soon(() => st.asked, ['AMD D', 'ARM D'])
  })
  test('Q2 a holding, the same', async () => {
    await open('holdings')
    await rest('ARM')
    await soon(() => st.asked, ['ARM D'])
  })
  test('Q3 the code, once the list has been up a while', async () => {
    await open()
    await wait(AFTER - 600)
    expect(st.code).toBe(0)
    await soon(() => [st.code, st.asked], [1, []])
  }, 20_000)
  test.each([['its switch not touched', off, 0], ["the server's kill", () => { st.killed = true }, 1], ['no mouse', () => mouse(false), 1]])('Q4 %s: nothing', async (_n, set, ears) => {
    set()
    await open()
    await rest('AMD')
    await wait(AFTER + 400)
    expect([st.ears, st.code, st.asked]).toEqual([ears, 0, []])
  }, 20_000)
  test('Q5 a metered line: no download for a rested row', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } })
    await open()
    await rest('AMD')
    await wait(AFTER + 400)
    expect([st.ears, st.code, st.asked]).toEqual([1, 0, []])
  }, 20_000)
  test('Q6 ears that cannot be loaded leave the list as it is', async () => {
    st.noEars = true
    await open()
    await rest('AMD')
    expect([st.ears, st.asked, !!row('AMD')]).toEqual([1, [], true])
    expect(screen.queryByRole('alert')).toBeNull()
  })
  test('Q7 the switch is read once per page load', async () => {
    off()
    const read = vi.spyOn(Storage.prototype, 'getItem')
    try {
      await open(); await open('holdings'); await open()
      expect(document.querySelectorAll('[data-opens-chart="AMD"]').length, 'NON-VACUITY: three lists were drawn').toBe(3)
      expect(read.mock.calls.filter(([key]) => key === 'uct.listPress.trades').length).toBe(1)
    } finally { read.mockRestore() }
  })
})
