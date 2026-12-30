// The small shared pieces of the trade screens: one way to send a change, what a row and "Log trade" offer, the menu of a card, a file
// of the trades on screen, and which columns a card has room for.
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, renderHook } from '@testing-library/react'
import useCardMenu, { CardMenuContext } from './cardMenu'
import { triggerExport } from './exportTrades'
import useFitColumns, { withoutSpare } from './fitColumns'
import { logChoices } from './logChoices'
import { positionChoices, positionPage } from './positionChoices'
import { sendJson } from './sendJson'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('sendJson', () => {
  const answers = (res) => { globalThis.fetch = vi.fn(async () => res) }
  it('sends as the member and gives back what was saved', async () => {
    answers({ ok: true, json: async () => ({ id: 7 }) })
    expect(await sendJson('/api/j2/positions', 'POST', { symbol: 'NVDA' })).toEqual({ id: 7 })
    expect(fetch).toHaveBeenCalledWith('/api/j2/positions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: '{"symbol":"NVDA"}' })
    await sendJson('/api/j2/positions/7', 'DELETE')
    expect(fetch.mock.calls[1][1].body).toBeUndefined()
  })
  it('what went wrong travels on the error, never a sentence to show', async () => {
    answers({ ok: false, status: 409, json: async () => ({ detail: 'stop on the wrong side' }) })
    await expect(sendJson('/x')).rejects.toMatchObject({ message: 'stop on the wrong side', status: 409 })
    answers({ ok: false, status: 502, json: async () => { throw new SyntaxError('<html>') } })
    await expect(sendJson('/x')).rejects.toMatchObject({ message: '502', status: 502 })
    answers({ ok: false, status: 422, json: async () => ({ detail: [{ loc: ['body'] }] }) })      // the server's own list of fields
    await expect(sendJson('/x')).rejects.toMatchObject({ message: '422' })
  })
})

describe('what can be done with a row', () => {
  const words = (items) => items.map((i) => i.label)
  const acts = { edit: vi.fn(), close: vi.fn(), remove: vi.fn(), closeOption: vi.fn(), removeOption: vi.fn() }
  const SHARE = { id: 1, symbol: 'NVDA' }, OPTION = { id: 'o1', isOption: true, symbol: 'NVDA Jan 15 $140C', underlying: 'NVDA', strategy: { id: 'o1' } }
  it('one order everywhere; what nobody can carry out is left out', () => {
    expect(words(positionChoices(SHARE, { show: vi.fn(), open: vi.fn(), research: vi.fn(), acts }))).toEqual(['Show on the chart', 'Open the position', 'Chart and research', 'Edit', 'Close position', 'Delete'])
    expect(words(positionChoices(SHARE, { acts }))).toEqual(['Edit', 'Close position', 'Delete'])
    expect(words(positionChoices(OPTION, { acts }))).toEqual(['Close strategy', 'Delete'])
    expect(positionChoices(SHARE)).toEqual([])
  })
  it('the line stands between looking and changing, and only when there is something above it', () => {
    expect(positionChoices(SHARE, { open: vi.fn(), acts }).filter((i) => i.line).map((i) => i.label)).toEqual(['Edit'])
    expect(positionChoices(SHARE, { acts }).filter((i) => i.line)).toEqual([])
  })
  it('an option is changed as the strategy it is, and its page is that of its stock', () => {
    const at = document.createElement('button')
    positionChoices(OPTION, { acts }).at(-1).run(at)
    expect(acts.removeOption).toHaveBeenCalledWith(OPTION.strategy, at)
    expect([positionPage(SHARE), positionPage(OPTION), positionPage({ symbol: 'BRK/B' })]).toEqual(['/journal-2-0/position/NVDA', '/journal-2-0/position/NVDA', '/journal-2-0/position/BRK%2FB'])
  })
})

describe('"Log trade" offers what the member trades', () => {
  it.each([
    ['both', ['Log open position', 'Log closed trade', 'Log option strategy', 'Import a CSV file']],
    ['shares', ['Log open position', 'Log closed trade', 'Import a CSV file']],
    ['options', ['Log option strategy']],
  ])('%s', (tradingMode, want) => {
    const open = vi.fn()
    const items = logChoices(tradingMode, open)
    expect(items.map((i) => i.label)).toEqual(want)
    items.forEach((i) => i.run())
    expect(new Set(open.mock.calls.map(([kind]) => kind)).size).toBe(want.length)
  })
  it('before the settings are read, everything', () => expect(logChoices(null, vi.fn())).toHaveLength(4))
})

describe("a piece's own rows in the menu of its card", () => {
  it('are handed over, and taken back when the piece goes', () => {
    const put = vi.fn(), run = vi.fn(), items = [{ label: 'Table', icon: 'columns', run }]
    const { result, unmount } = renderHook(() => useCardMenu(items), { wrapper: ({ children }) => <CardMenuContext.Provider value={put}>{children}</CardMenuContext.Provider> })
    expect(result.current).toBe(true)
    expect(put.mock.lastCall[0]).toEqual([{ label: 'Table', icon: 'columns', run: expect.any(Function) }])
    put.mock.lastCall[0][0].run('the button')
    expect(run.mock.calls).toEqual([['the button']])
    unmount()
    expect(put).toHaveBeenLastCalledWith(null)
  })
  it('where nothing holds a menu the piece is told so', () => expect(renderHook(() => useCardMenu([])).result.current).toBe(false))
})

it('a file of the trades on screen: the same filter, and all of them, never one page', () => {
  const went = []
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function go() { went.push(this.getAttribute('href')) })
  triggerExport('csv', { symbol: 'NVDA', setups: 'VCP,Flag & Pole', tags: '', account_id: null, limit: 50, offset: 100 })
  const url = new URL(went[0], 'http://x')
  expect(url.pathname).toBe('/api/j2/trades/export')
  expect(Object.fromEntries(url.searchParams)).toEqual({ format: 'csv', symbol: 'NVDA', setups: 'VCP,Flag & Pole' })
  expect(document.querySelector('a')).toBeNull()
})

describe('the columns a card has room for', () => {
  const COLUMNS = ['symbol', 'pnl', 'fees', 'side'].map((key) => ({ key }))
  it('the least needed go first, and what is not a spare never does', () => {
    expect(withoutSpare(COLUMNS, ['fees', 'gone', 'side'], 1)).toEqual({ shown: [{ key: 'symbol' }, { key: 'pnl' }, { key: 'side' }], out: ['fees'], most: 2 })
    expect(withoutSpare(COLUMNS, ['fees', 'side'], 9).shown.map((c) => c.key)).toEqual(['symbol', 'pnl'])
  })
  // What sticks out of the box is not the table: a finger's room round a menu button always did, and a tablet's open book lost ten of
  // its twelve columns to it (2026-12-28).
  it('it is the table that is measured, not what sticks out of its box', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const WIDE = 100
    vi.spyOn(HTMLTableElement.prototype, 'offsetWidth', 'get').mockImplementation(function width() { return this.querySelectorAll('td').length * WIDE })
    const roomy = vi.spyOn(HTMLDivElement.prototype, 'clientWidth', 'get')
    vi.spyOn(HTMLDivElement.prototype, 'scrollWidth', 'get').mockReturnValue(9999)
    const Box = () => {
      const box = useRef(null)
      const { shown } = useFitColumns(box, COLUMNS, ['fees', 'side'])
      return <div ref={box}><table><tbody><tr>{shown.map((c) => <td key={c.key}>{c.key}</td>)}</tr></tbody></table></div>
    }
    const said = (room) => { roomy.mockReturnValue(room); const { container, unmount } = render(<Box />); const t = container.textContent; unmount(); return t }
    expect(said(400)).toBe('symbolpnlfeesside')
    expect(said(300)).toBe('symbolpnlside')
    expect(said(120)).toBe('symbolpnl')      // what must stand stands, however narrow
  })
})
