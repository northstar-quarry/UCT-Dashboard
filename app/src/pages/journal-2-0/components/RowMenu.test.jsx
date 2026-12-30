// The one "…" of a row of a book (RowMenu.jsx).
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import RowMenu from './RowMenu'

describe('what can be done with one row', () => {
  it('is named for its row, so ten of them on a page can be told apart, and holds the rows it is given', () => {
    const run = vi.fn()
    render(<RowMenu name="NVDA" items={[{ label: 'Close position', run }, { label: 'Delete', danger: true, run: () => {} }]} />)
    const btn = screen.getByRole('button', { name: 'Options for NVDA' })
    fireEvent.click(btn)
    expect(screen.getByRole('menu', { name: 'NVDA' })).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((r) => r.textContent)).toEqual(['Close position', 'Delete'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Close position' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('carries the row\'s key only where the keyboard has to come back to it', () => {
    const items = [{ label: 'Close position', run: () => {} }]
    const { rerender } = render(<RowMenu name="NVDA" items={items} rowKey="p1" />)
    expect(screen.getByRole('button')).toHaveAttribute('data-row-key', 'p1')
    rerender(<RowMenu name="NVDA" items={items} />)
    expect(screen.getByRole('button')).not.toHaveAttribute('data-row-key')
  })
})
