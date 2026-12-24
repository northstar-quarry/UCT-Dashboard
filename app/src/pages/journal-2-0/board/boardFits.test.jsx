// A full-screen board is exactly the window: the page's own gutter under it counted once, the open tab whole in its strip,
// and a figure's name on two lines where a short card has the room.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

vi.mock('react-grid-layout', () => ({ default: ({ children, rowHeight, margin }) => <div data-testid="grid" data-row={rowHeight} data-gap={margin[1]}>{children}</div>, WidthProvider: C => C }))
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../components/accounts/AccountSelector', () => ({ default: () => null }))
vi.mock('../LogTradeButton', () => ({ default: () => null }))
vi.mock('../../charts/WorkspaceShotButton', () => ({ default: () => null }))
vi.mock('./PartWidget', () => ({ default: () => null, BOUND_PARTS: [] }))
import JournalBoard from './JournalBoard'
import WorkspaceBar from './WorkspaceBar'
import EngineWidget from './EngineWidget'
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

it('a short card puts a figure\'s name on two lines where it has the room, on one where it has not', () => {
  const measures = [{ key: 'net_pnl', label: 'Net P&L', fmt: 'money', kind: 'sum', unit: 'trades' }]
  const card = { payload: { view: 'number', sourceKey: 'closed_trades', measures, value: { v1: 5, n1: 62, s1: '' }, scope: {}, coverage: [] } }
  let tall = 0
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => tall)
  const at = (h) => { tall = h; const { unmount } = render(<MemoryRouter><EngineWidget card={card} title="Net" /></MemoryRouter>); const v = screen.getByTestId('engine-widget').getAttribute('data-short'); unmount(); return v }
  expect([at(51), at(90), at(140)]).toEqual(['one', 'two', null])
})
