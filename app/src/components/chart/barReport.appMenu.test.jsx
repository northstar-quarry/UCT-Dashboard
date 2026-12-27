/**
 * Release 4 ("Report this bar"): the app-root chart menu draws the row a chart sends it. The REAL menu
 * (GlobalAddPositionProvider), driven through its real entry point (the `uct:chart-contextmenu` event every chart
 * without its own menu dispatches), with the sections built the way StockChart builds them (withReportRow).
 * That menu is a Notebook file and is not edited for this feature: it knows nothing of the row, and the row is its last
 * row because the view group is the group it draws last. (barReport.rail.test.js pins both halves in the sources.)
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react'
import { withReportRow } from './barReport'

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, loading: false }) }))
vi.mock('../../pages/journal-2-0/hooks/useJ2Settings', () => ({ default: () => ({ settings: {} }) }))
vi.mock('../../pages/journal-2-0/hooks/useJ2SelectedAccount', () => ({ default: () => ({ accountId: 'a1', accounts: [] }) }))
vi.mock('../../hooks/useWatchlistAlerts', () => ({ default: () => ({ createAlert: vi.fn() }) }))
vi.mock('../../hooks/useFlagged', () => ({ useFlagged: () => ({ toggle: vi.fn(), isFlagged: () => false }) }))
vi.mock('../../hooks/useTickerTags', () => ({
  default: () => ({ getTag: () => null, setTag: vi.fn(), removeTag: vi.fn() }),
}))
vi.mock('../../hooks/useTagColors', () => ({ default: () => ({ tagColors: [] }) }))
vi.mock('swr', () => ({
  default: () => ({ data: [], mutate: vi.fn() }),
  useSWRConfig: () => ({ mutate: vi.fn() }),
}))
vi.mock('../../pages/journal-2-0/components/AddPositionModal', () => ({ default: () => null }))

import GlobalAddPositionProvider from '../../pages/journal-2-0/GlobalAddPositionProvider'

afterEach(() => cleanup())

const LABEL = 'Report this bar (Dec 22 10:30 ET)'
const ITEM = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'
const regionSection = () => ({ id: 'region', title: 'Volume', items: [{ id: 'hide-volume', label: 'Hide volume', onSelect: () => {} }] })
const viewSection = () => ({ id: 'view', items: [{ id: 'reset', label: 'Reset view', onSelect: () => {} }, { id: 'chart-set', label: 'Chart settings', onSelect: () => {} }] })
const rowItem = (onSelect = vi.fn()) => ({ id: 'report-bar', label: LABEL, onSelect })

async function open(sections) {
  render(<GlobalAddPositionProvider />)
  await act(async () => {
    window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', {
      detail: { sym: 'nvda', bar: { t: 1757700000, c: 180.5 }, clientX: 100, clientY: 100, sections },
    }))
  })
  return screen.findByRole('menu', { name: 'Chart actions for NVDA' })
}
const rowsOf = (menu) => [...menu.querySelectorAll(ITEM)].map((el) => el.textContent.trim())

describe('the app-root chart menu draws the bar report row it is sent', () => {
  it('the row is the LAST row of the menu, once, under its label', async () => {
    const menu = await open(withReportRow([regionSection(), viewSection()], rowItem()))
    const rows = rowsOf(menu)
    expect(rows.length, 'NON-VACUITY: the menu has its own rows above it').toBeGreaterThan(4)
    expect(rows.at(-1)).toBe(LABEL)
    expect(rows.filter((r) => r === LABEL)).toHaveLength(1)
  })

  it('it adds exactly one row and moves no other', async () => {
    const without = rowsOf(await open([regionSection(), viewSection()]))
    cleanup()
    const withRow = rowsOf(await open(withReportRow([regionSection(), viewSection()], rowItem())))
    expect(without).toContain('Hide volume')
    expect(without.at(-1)).toBe('Chart settings')
    expect(withRow).toEqual([...without, LABEL])
  })

  it('still last when the chart sent no view group of its own', async () => {
    const menu = await open(withReportRow([regionSection()], rowItem()))
    expect(rowsOf(menu).at(-1)).toBe(LABEL)
  })

  it('a press calls the row once and closes the menu', async () => {
    const onSelect = vi.fn()
    const menu = await open(withReportRow([viewSection()], rowItem(onSelect)))
    fireEvent.click(within(menu).getByText(LABEL))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('no row to send (a Study chart, a chart with no bar to report): no row', async () => {
    const menu = await open(withReportRow([regionSection(), viewSection()], null))
    expect(rowsOf(menu).length).toBeGreaterThan(4)
    expect(rowsOf(menu).filter((r) => /report/i.test(r))).toEqual([])
  })

  it('the row of one opening does not stay for the next one that has none', async () => {
    const menu = await open(withReportRow([viewSection()], rowItem()))
    expect(rowsOf(menu).at(-1)).toBe(LABEL)
    await act(async () => {
      window.dispatchEvent(new CustomEvent('uct:chart-contextmenu', {
        detail: { sym: 'nvda', bar: { t: 1757700000, c: 180.5 }, clientX: 120, clientY: 120, sections: [viewSection()] },
      }))
    })
    const again = await screen.findByRole('menu', { name: 'Chart actions for NVDA' })
    expect(rowsOf(again)).not.toContain(LABEL)
  })
})
