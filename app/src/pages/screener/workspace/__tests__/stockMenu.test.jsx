// The menu a stock in a list opens, and the color tag beside its symbol.
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { AuthContext } from '../../../../context/AuthContext'
import ResultList from '../../focus/ResultList'
import StockMenu from '../StockMenu'
import useStockMarks from '../useStockMarks'

const ROWS = [{ ticker: 'AAA', price: 10, chg_pct_1d: 1 }, { ticker: 'BBB', price: 20, chg_pct_1d: -1 }]
const BOARD = { rows: 'line', head: false }
const picked = vi.fn()
let tags, sent
beforeEach(() => {
  tags = { BBB: 'purple' }; sent = []; picked.mockClear(); localStorage.clear()
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url), method = opts.method || 'GET'
    if (method !== 'GET') sent.push([method, u, opts.body && JSON.parse(opts.body)])
    if (u === '/api/ticker-tags' && method === 'POST') { const { sym, color } = JSON.parse(opts.body); tags = { ...tags, [sym]: color } }
    const body = u === '/api/ticker-tags' ? tags : u.startsWith('/api/auth/preferences') ? { preferences: {} } : u.startsWith('/api/ticker-tags') || u.startsWith('/api/watchlist') ? [] : {}
    return { ok: true, status: 200, json: async () => body, clone() { return this }, headers: { get: () => null } }
  })
})
afterEach(cleanup)

const List = ({ rows = 'line', into = null, ...menu }) => {
  const marks = useStockMarks()
  const list = <StockMenu className="body" {...menu}><ResultList rows={ROWS} index={0} onSelect={picked} board={{ ...BOARD, rows, marks }} total={2} /></StockMenu>
  return into ? createPortal(list, into) : list
}
const open = props => render(
  <MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><List {...props} /></SWRConfig>
  </AuthContext.Provider></MemoryRouter>)
const row = t => screen.getByTestId(`focus-row-${t}`)
const menuFor = t => { const e = createEvent.contextMenu(row(t), { button: 2, clientX: 40, clientY: 60 }); fireEvent(row(t), e); return e }

describe('a right-click on a stock', () => {
  test('opens that stock’s menu in place of the browser’s, and leaves the list where it was', async () => {
    open()
    expect(menuFor('BBB').defaultPrevented).toBe(true)
    expect(await screen.findByRole('button', { name: /Ask the UCT Agent about BBB/ })).toBeTruthy()
    for (const name of [/Open chart/, /Full Research/, /Flag/, /Add to list/, /Compare BBB/, /Set alert/]) expect(screen.getByRole('button', { name })).toBeTruthy()
    expect(picked).not.toHaveBeenCalled()
    expect(row('AAA').getAttribute('aria-selected')).toBe('true')
  })
  test('looks as the menus of Charts do: every class the menu names is in the Screener’s own sheet', async () => {
    const at = f => readFileSync(resolve(globalThis.process.cwd(), 'src', f), 'utf8')
    const named = new Set([...at('components/TickerActions.jsx').matchAll(/(?<!own)\bstyles\.(\w+)/g)].map(m => m[1]))
    named.delete('sheetBody') // a phone's, which wears the app's own
    const sheet = at('pages/screener/workspace/StockMenu.module.css')
    expect(named.size).toBeGreaterThan(20)
    expect([...named].filter(n => !new RegExp(`\\.${n}\\b`).test(sheet))).toEqual([])
    open(); menuFor('BBB')
    expect((await screen.findByRole('button', { name: 'Add to list' })).querySelector('svg')).toBeTruthy()
  })
  test('Compare opens the search at once, over the menu; Esc closes the search, then the menu', async () => {
    open(); menuFor('BBB')
    fireEvent.click(await screen.findByRole('button', { name: /Compare BBB with/ }))
    const search = await screen.findByRole('dialog', { name: /symbol search/i })
    expect(screen.queryByText('+ Compare')?.closest('[hidden]')).toBeTruthy() // the line itself is the door
    const layer = f => Number(readFileSync(resolve(globalThis.process.cwd(), 'src', f), 'utf8').match(/^\.backdrop \{[^}]*?z-index: (\d+)/m)[1])
    expect(layer('pages/screener/workspace/StockMenu.module.css')).toBeLessThan(layer('components/chart/SymbolSearch.module.css'))
    const box = within(search).getByRole('textbox')
    await waitFor(() => expect(document.activeElement).toBe(box)) // it hears Esc from when it has the keyboard, not from when it is drawn
    fireEvent.keyDown(box, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /symbol search/i })).toBeNull())
    await waitFor(() => expect(document.activeElement).not.toBe(document.body))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: /Compare BBB with/ })).toBeNull()
  })
  test('in a window of its own the menu opens there, without Compare: the search would open on the page behind it', async () => {
    const own = document.body.appendChild(document.createElement('iframe')).contentDocument
    try {
      open({ into: own.body })
      const at = own.querySelector('[data-testid="focus-row-BBB"]')
      fireEvent(at, createEvent.contextMenu(at, { button: 2, clientX: 40, clientY: 60 }))
      const theirs = within(own.body)
      expect(await theirs.findByRole('button', { name: /Full Research/ })).toBeTruthy()
      expect(theirs.queryByRole('button', { name: /Compare BBB/ })).toBeNull()
      expect(screen.queryByRole('button', { name: /Full Research/ })).toBeNull()
    } finally { cleanup(); own.defaultView.frameElement.remove() }
  })
  test('the menu stands outside the list, which would clip it', async () => {
    const { container } = open()
    menuFor('BBB')
    expect(container).not.toContainElement(await screen.findByRole('button', { name: /Full Research/ }))
  })
  test('a color picked there shows beside the symbol at once', async () => {
    open()
    menuFor('AAA')
    fireEvent.click(await screen.findByTitle('Pullback'))
    expect(sent).toContainEqual(['POST', '/api/ticker-tags', { sym: 'AAA', color: 'teal' }])
    expect(await within(row('AAA')).findByRole('img', { name: 'Tagged Pullback' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Full Research/ })).toBeNull()
  })
  test('it has the keyboard while it is open: Esc closes it and gives it back, and an arrow does not walk the list behind it', async () => {
    open()
    const list = screen.getByRole('listbox', { name: 'Screen results' })
    act(() => list.focus())
    menuFor('BBB')
    await screen.findByRole('button', { name: /Full Research/ })
    expect(list).not.toHaveFocus()
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' })
    expect(picked).not.toHaveBeenCalled()
    const beyond = vi.fn(); document.addEventListener('keydown', beyond)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    document.removeEventListener('keydown', beyond)
    expect(screen.queryByRole('button', { name: /Full Research/ })).toBeNull()
    expect(list).toHaveFocus()
    expect(beyond).not.toHaveBeenCalled()
  })
  test('off a stock, and on a phone’s list, the right-click is the browser’s', () => {
    const { container, unmount } = open()
    const e = createEvent.contextMenu(container.querySelector('.body'), { button: 2 })
    fireEvent(container.querySelector('.body'), e)
    expect(e.defaultPrevented).toBe(false)
    unmount(); open({ off: true })
    expect(menuFor('BBB').defaultPrevented).toBe(false)
    expect(screen.queryByRole('button', { name: /Full Research/ })).toBeNull()
  })
  test('what a row inside already answered is left alone', () => {
    render(<MemoryRouter><StockMenu><div data-stock="ZZZ" data-testid="own" onContextMenu={e => e.preventDefault()} /></StockMenu></MemoryRouter>)
    fireEvent.contextMenu(screen.getByTestId('own'), { button: 2 })
    expect(screen.queryByRole('button', { name: /Full Research/ })).toBeNull()
  })
})

describe('from the keyboard', () => {
  test('the menu key opens it for the stock the list is on, ready to use; Esc closes it and gives the list back its keys', async () => {
    open()
    const list = screen.getByRole('listbox', { name: 'Screen results' })
    act(() => list.focus())
    fireEvent.contextMenu(list, { button: 0 })
    const first = await screen.findByRole('button', { name: /Open chart/ })
    await waitFor(() => expect(first).toHaveFocus())
    expect(screen.getByRole('button', { name: /about AAA/ })).toBeTruthy()
    fireEvent.keyDown(first, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: /Open chart/ })).toBeNull()
    expect(list).toHaveFocus()
  })
  test('a mouse beside the rows is not the keyboard', () => {
    open()
    fireEvent.contextMenu(screen.getByRole('listbox', { name: 'Screen results' }), { button: 2 })
    expect(screen.queryByRole('button', { name: /Open chart/ })).toBeNull()
  })
})

test.each(['line', 'compact', 'cards', 'chips'])('a tag shows on its own stock only, by the member’s name for it: %s', async rows => {
  open({ rows })
  expect(await within(row('BBB')).findByRole('img', { name: 'Tagged Watching' })).toBeTruthy()
  expect(within(row('AAA')).queryByRole('img', { name: /Tagged/ })).toBeNull()
})
