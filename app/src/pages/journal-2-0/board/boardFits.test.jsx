// A full-screen board is exactly the window: the page's own gutter under it counted once, the open tab whole in its strip,
// and a figure's name on two lines where a short card has the room.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

vi.mock('react-grid-layout', () => ({ default: ({ children, rowHeight, margin }) => <div data-testid="grid" data-row={rowHeight} data-gap={margin[1]}>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../components/accounts/AccountSelector', () => ({ default: () => null }))
vi.mock('../LogTradeButton', () => ({ default: () => null }))
vi.mock('../../charts/WorkspaceShotButton', () => ({ default: () => null }))
vi.mock('./PartWidget', () => ({ default: () => null, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import WorkspaceBar from './WorkspaceBar'
import EngineWidget from './EngineWidget'
import { AgentContext } from '../../../agent/agentApp'
import { boardFromPreset, rowsOf } from './boardModel'
import { PRESETS } from './presets'
import { TYPES } from './widgetRegistry'

let seen = []
beforeEach(() => {
  seen = []
  vi.stubGlobal('ResizeObserver', class { constructor(cb) { this.cb = cb; this.on = []; seen.push(this) } observe(el) { this.on.push(el) } unobserve() {} disconnect() { this.on = [] } })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })
const resized = (el) => act(() => seen.filter(o => o.on.includes(el)).forEach(o => o.cb([{ target: el }])))
const OVERVIEW = boardFromPreset(PRESETS.find(p => p.id === 'overview'), 'b-1', TYPES)

describe('a full-screen board', () => {
  const foot = (padding) => {
    const { unmount } = render(<MemoryRouter><div data-boards="" style={{ paddingBottom: padding }}>
      <JournalBoard board={OVERVIEW} cards={{}} view={{ range: { kind: 'all' }, accountId: 'a', scope: null }} api={{}} gap={6} fit onSettings={() => {}} /></div></MemoryRouter>)
    const { row, gap } = screen.getByTestId('grid').dataset
    const rows = rowsOf(OVERVIEW.widgets)
    unmount()
    return Math.round((window.innerHeight - (rows * Number(row) + (rows - 1) * Number(gap))) * 100) / 100
  }
  it('leaves the page\'s gutter under it, so the page never scrolls by the difference', () => {
    expect(foot('12px')).toBe(12)
  })
  it('CONTROL: with no gutter of the page\'s it leaves the gap between its own cards', () => {
    expect(foot('0px')).toBe(6)
  })
})

it('the open board\'s tab is brought back whole when the strip narrows under it (an account with a longer name)', () => {
  const boards = { boards: ['Today', 'Edge', 'Psychology'].map((name, i) => ({ id: `b-${i}`, name, widgets: [] })) }
  boards.board = boards.boards[2]
  let width = 400
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function w() { return this.getAttribute('role') === 'tablist' ? width : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function l() { return this.textContent === 'Psychology' ? 200 : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => 80)
  render(<MemoryRouter><WorkspaceBar boards={boards} openId="b-2" api={{}} onPick={() => {}} open={() => {}} show={null} view={{ range: { kind: 'all' } }} getBoard={() => boards.boards[2]} menu={{ items: [] }} /></MemoryRouter>)
  const strip = screen.getByRole('tablist', { name: 'Boards' })
  expect(strip.scrollLeft).toBe(0)
  width = 240
  resized(strip)
  expect(strip.scrollLeft).toBeGreaterThanOrEqual(40)
})

it('the open board\'s tab is brought back whole when it is given a longer name', () => {
  const named = (name) => { const b = { boards: [{ id: 'b-0', name: 'Today', widgets: [] }, { id: 'b-1', name, widgets: [] }] }; b.board = b.boards[1]; return b }
  const bar = (boards) => <MemoryRouter><WorkspaceBar boards={boards} openId="b-1" api={{}} onPick={() => {}} open={() => {}} show={null} view={{ range: { kind: 'all' } }} getBoard={() => boards.board} menu={{ items: [] }} /></MemoryRouter>
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function w() { return this.getAttribute('role') === 'tablist' ? 200 : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function l() { return this.getAttribute('role') === 'tab' && this.textContent !== 'Today' ? 100 : 0 })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function o() { return this.textContent.length * 10 })
  const { rerender } = render(bar(named('Edge')))
  const strip = screen.getByRole('tablist', { name: 'Boards' })
  expect(strip.scrollLeft).toBe(0)
  rerender(bar(named('Earnings week')))
  expect(strip.scrollLeft).toBe(100 + 130 + 24 - 200)
})

it('the tab strip fades at the end that hides a tab, and a mouse wheel moves it (2026-12-24: "ades", and no way back to Today)', () => {
  const boards = { boards: ['Today', 'Trades', 'Edge'].map((name, i) => ({ id: `b-${i}`, name, widgets: [] })) }
  boards.board = boards.boards[0]
  const box = (k, v) => vi.spyOn(HTMLElement.prototype, k, 'get').mockImplementation(function b() { return this.getAttribute('role') === 'tablist' ? v : 0 })
  box('clientWidth', 200)
  vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function b() { return this.getAttribute('role') === 'tablist' ? 300 : 0 })
  render(<MemoryRouter><WorkspaceBar boards={boards} openId="b-0" api={{}} onPick={() => {}} open={() => {}} show={null} view={{ range: { kind: 'all' } }} getBoard={() => boards.boards[0]} menu={{ items: [] }} /></MemoryRouter>)
  const strip = screen.getByRole('tablist', { name: 'Boards' })
  expect(strip.dataset.more).toBe('right')
  const wheel = (init) => { const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }); strip.dispatchEvent(e); strip.dispatchEvent(new Event('scroll')); return e.defaultPrevented }
  expect(wheel({ deltaY: 60 })).toBe(true)
  expect([strip.scrollLeft, strip.dataset.more]).toEqual([60, 'both'])
  wheel({ deltaY: 40 })
  expect([strip.scrollLeft, strip.dataset.more]).toEqual([100, 'left'])
  expect(wheel({ deltaY: 40, ctrlKey: true })).toBe(false)            // zooming the page is not scrolling the strip
  expect(strip.scrollLeft).toBe(100)
})

it('on a phone the UCT Agent is a row of the menu, not a button in the bar (2026-12-29: it stood alone on a second row)', () => {
  const boards = { boards: [{ id: 'b-0', name: 'Compass', widgets: [] }] }
  boards.board = boards.boards[0]
  const app = { allowed: true, open: false, page: { surface: 'journal' }, setOpen: vi.fn() }
  const bar = (phone, value) => <AgentContext.Provider value={value}><MemoryRouter><WorkspaceBar boards={boards} openId="b-0" api={{}} onPick={() => {}} open={null} show={() => {}} phone={phone} view={{ range: { kind: 'all' } }} getBoard={() => boards.board} menu={{ items: [{ label: 'Accounts', icon: 'user', run: () => {} }] }} /></MemoryRouter></AgentContext.Provider>
  const rows = () => { fireEvent.click(screen.getByRole('button', { name: 'More' })); return screen.getAllByRole('menuitem').map(r => r.textContent) }
  const { rerender } = render(bar(true, app))
  expect(screen.queryByTestId('agent-launch')).toBeNull()
  expect(rows()).toEqual(['Customize', 'UCT Agent', 'Accounts'])
  fireEvent.click(screen.getByRole('menuitem', { name: 'UCT Agent' }))
  expect(app.setOpen).toHaveBeenCalledWith(true)
  for (const none of [{ ...app, allowed: false }, { ...app, page: null }, null]) {      // who does not have it here is not offered it
    rerender(bar(true, none))
    expect(rows()).toEqual(['Customize', 'Accounts'])
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
  }
  rerender(bar(false, app))                                                              // a computer keeps the button
  expect(screen.getByTestId('agent-launch')).toBeInTheDocument()
  expect(rows()).not.toContain('UCT Agent')
})

it('in the bar\'s second row the UCT Agent stands on its neighbours\' line (tablets, 2026-12-29: 3 px lower)', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/journal-2-0/board/Board.module.css'), 'utf8')
  const twoRows = css.split('@media (max-width: 1160px) {')[1].split('\n}')[0]
  const under = (who) => twoRows.split('\n').filter(l => l.includes(who)).map(l => l.match(/margin-bottom: (\d+)px/)?.[1]).find(Boolean)
  expect(under('.right > *')).toBe('5')
  expect(under("'agent-launch'")).toBe(under('.right > *'))
})

it('the line under a figure of the Results strip has the room its name has (tablet, 2026-12-29: "Aug 17 to Aug …")', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/journal-2-0/board/Board.module.css'), 'utf8')
  const room = (cls) => css.match(new RegExp(`\\n\\.${cls} \\{[^}]*margin-right: (-?\\d+)px`))?.[1]
  expect(room('figName')).toBe('-10')
  expect(room('figUnder')).toBe(room('figName'))
})

it('a short card puts a figure\'s name on two lines where it has the room, on one where it has not', () => {
  const measures = [{ key: 'net_pnl', label: 'Net P&L', fmt: 'money', kind: 'sum', unit: 'trades' }]
  const card = { payload: { view: 'number', sourceKey: 'closed_trades', measures, value: { v1: 5, n1: 62, s1: '' }, scope: {}, coverage: [] } }
  let tall = 0
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => tall)
  const at = (h) => { tall = h; const { unmount } = render(<MemoryRouter><EngineWidget card={card} title="Net" /></MemoryRouter>); const v = screen.getByTestId('engine-widget').getAttribute('data-short'); unmount(); return v }
  expect([at(51), at(90), at(140)]).toEqual(['one', 'two', null])
})
