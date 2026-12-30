// The Journal workspace (boards of widgets), read by axe in each state a member can put it in: the board under its bar,
// a card's one menu, the filters, the three tabs of the Customize window (Widgets, Boards, Look) and one widget's own settings.
import { afterEach, beforeAll, beforeEach, describe, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { axeSurface } from './surface'

const prefs = vi.hoisted(() => ({ value: {}, setPref: null }))
vi.mock('../../../hooks/usePreferences', () => ({
  default: () => ({ prefs: prefs.value, setPref: prefs.setPref, loading: false, readFailed: false }),
}))
vi.mock('../hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'acc-1', account: { id: 'acc-1', name: 'Main' }, accounts: [{ id: 'acc-1', name: 'Main' }], setAccount: () => {} }) }))
vi.mock('../board/BoardLead', () => ({ default: () => null }))
vi.mock('../../../hooks/useBreakpoint', () => ({ useIsPhone: () => false, useIsTablet: () => false, useIsTouch: () => false }))
vi.mock('react-grid-layout', () => {
  const Grid = ({ children }) => <div data-testid="grid">{children}</div>
  return { default: Grid, WidthProvider: C => C }
})
vi.mock('react-grid-layout/css/styles.css', () => ({}))
vi.mock('../board/PartWidget', () => ({ default: ({ part }) => <div data-testid="part-widget" data-part={part} />, BOUND_PARTS: ['trade-log', 'open-book', 'month-calendar'] }))

import JournalWorkspace, { loadAllOfIt } from '../board/JournalWorkspace'
import { PRESETS } from '../board/presets'
import { boardFromPreset } from '../board/boardModel'
import { TYPES } from '../board/widgetRegistry'

const OVERVIEW = PRESETS.find(p => p.id === 'overview')
const number = { view: 'number', sourceKey: 'closed_trades', measures: [{ key: 'net_pnl', label: 'Net P&L', format: 'money' }], rows: [{ values: [1234], counts: [3] }], scope: {} }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  prefs.value = { journal_boards: JSON.stringify({ v: 1, boardId: 'b-1', settings: { sections: 1 }, boards: [boardFromPreset(OVERVIEW, 'b-1', TYPES)] }) }
  prefs.setPref = vi.fn()
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const u = String(url)
    if (u.endsWith('/widget-definitions/board')) return json({ cards: JSON.parse(init.body).cards.map(c => ({ key: c.key, payload: number })) })
    if (u.endsWith('/api/j2/widget-definitions')) return json({ widgets: [{ id: 'def-7', name: 'Friday fades' }] })
    if (u.includes('/vocabulary')) return json({ field: 'setup', values: ['Flag', 'VCP'] })
    return json({}, 404)
  })
})
afterEach(() => vi.restoreAllMocks())

async function board() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={['/journal']}><main><JournalWorkspace /></main></MemoryRouter>
    </SWRConfig>,
  )
  // two widgets that share a place are one card with tabs
  await waitFor(() => expect(screen.getAllByTestId('board-widget')).toHaveLength(OVERVIEW.widgets.filter(w => w.tabOf === undefined).length))
  await waitFor(() => expect(screen.getAllByText('Net P&L').length).toBeGreaterThan(1))
}
const press = name => fireEvent.click(screen.getByRole('button', { name }))
const customize = tab => { press('Customize'); fireEvent.click(within(screen.getByTestId('customize-window')).getByRole('tab', { name: tab })) }

beforeAll(loadAllOfIt)      // the grid and the windows are their own chunks

describe('the Journal workspace -- axe', () => {
  axeSurface('journal-board', async () => {
    await board()
    expect(screen.getAllByRole('tab')[0].getAttribute('aria-selected')).toBe('true')
  })

  axeSurface('journal-board-menu', async () => {
    await board()
    press('Options for Equity curve')
    expect(await screen.findByRole('menuitem', { name: 'Remove Equity curve from the board' })).toBeInTheDocument()
  })

  axeSurface('journal-board-filters', async () => {
    await board()
    press('Filter')
    fireEvent.click((await screen.findAllByRole('checkbox', { name: 'Flag' }))[0])
    expect(await screen.findByTestId('board-status')).toBeInTheDocument()
  })

  axeSurface('journal-board-add-widget', async () => {
    await board()
    customize('Widgets')
    expect(screen.getByTestId('widget-picker')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'My widgets' }))
    await waitFor(() => expect(screen.getByText('Friday fades')).toBeInTheDocument())
  })

  axeSurface('journal-board-boards-menu', async () => {
    await board()
    customize('Boards')
    expect(screen.getByTestId('boards-panel')).toBeInTheDocument()
    expect(document.querySelector('[data-preset]')).not.toBeNull()
  })

  axeSurface('journal-board-settings', async () => {
    await board()
    customize('Look')
    expect(screen.getByText(/Look comes from/i)).toBeInTheDocument()
    expect(screen.getByTestId('board-looks')).toBeInTheDocument()
  })

  axeSurface('journal-board-widget-settings', async () => {
    await board()
    press('Options for Equity curve')
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Settings for Equity curve' }))
    expect(within(screen.getByTestId('widget-settings')).getAllByRole('button', { name: /Date range/ }).length).toBeGreaterThan(0)
  })
})
