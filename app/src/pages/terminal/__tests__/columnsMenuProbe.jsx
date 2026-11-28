// Test helper (polish pass 3): proves a panel that sorts on its own carries the shared Columns menu, end to end:
// the required column cannot be hidden, a hidden column leaves the header AND every row, the choice (and the sort the
// panel keeps) is saved with the board, and a remount from the saved record reads it back.
//
//   await proveColumnsMenu({ mount: (saved) => renderPanel({ saved }), prefix: 'terminal-insider',
//     tableId: 'terminal-insider-table', required: 'sym', hide: 'shares', hideLabel: 'Shares',
//     sortClick: 'terminal-insider-sort-date', expectView: { sort: {...}, cols: { hidden: ['shares'] } } })
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { expect } from 'vitest'
import { savedView } from './panelViewHarness'

const label = (th) => th.textContent.replace(/[▲▼]/g, '').replace(/ by size$/, '').trim()

export function headLabels(tableId) {
  return within(screen.getByTestId(tableId)).getAllByRole('columnheader').map(label)
}

/** Every body row (the ones with as many cells as a full row) has one cell per header. */
function expectRowsMatchHeads(tableId) {
  const table = screen.getByTestId(tableId)
  const heads = table.querySelectorAll('thead th').length
  const rows = [...table.querySelectorAll('tbody tr')].filter((tr) => !tr.querySelector('td[colspan]'))
  expect(rows.length).toBeGreaterThan(0)
  for (const tr of rows) expect(tr.querySelectorAll('td, th').length).toBe(heads)
}

export async function proveColumnsMenu({ mount, prefix, tableId, required, hide, hideLabel, sortClick = null, expectView, initial = null }) {
  const saved = savedView(initial)
  await mount(saved)
  await screen.findByTestId(tableId)
  expect(headLabels(tableId)).toContain(hideLabel)
  if (sortClick) fireEvent.click(screen.getByTestId(sortClick))
  fireEvent.click(screen.getByTestId(`${prefix}-columns`))
  expect(screen.getByTestId(`${prefix}-columns-col-${required}`).disabled).toBe(true)
  fireEvent.click(screen.getByTestId(`${prefix}-columns-col-${hide}`))
  expect(headLabels(tableId)).not.toContain(hideLabel)
  expectRowsMatchHeads(tableId)
  expect(saved.view).toEqual(expectView)
  cleanup()
  await mount(saved)
  await screen.findByTestId(tableId)
  expect(headLabels(tableId)).not.toContain(hideLabel)
  expectRowsMatchHeads(tableId)
  expect(screen.getByTestId(`${prefix}-columns`).textContent).toContain('changed')
  return saved
}
