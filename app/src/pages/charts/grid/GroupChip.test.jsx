// Peer group option 1 (owner 2026-12-21): the loaded group is a chip in the top bar; its menu holds the heat summary,
// the other groups the typed ticker is in, Refresh and Clear.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import GroupChip from './GroupChip'

afterEach(cleanup)

const holdings = [{ sym: 'NVDA', changePct: 0.2 }, { sym: 'AMD', changePct: -1.5 }, { sym: 'AVGO', changePct: 2.2 }, { sym: 'MRVL', changePct: -0.2 }]
const alsoIn = [{ id: 'semis', name: 'Semiconductors' }, { id: 'ai', name: 'Artificial Intelligence' }]

function renderChip(extra = {}) {
  const props = { groupName: 'AI / GPU Chips', seed: 'NVDA', total: 12, shown: 4, holdings, alsoIn,
    onSwitch: vi.fn(), onRefresh: vi.fn(), onClear: vi.fn(), ...extra }
  render(<GroupChip {...props} />)
  return props
}

describe('GroupChip', () => {
  it('shows the group and how many of its names are on the grid, menu closed', () => {
    renderChip()
    const chip = screen.getByRole('button', { name: 'Peer group: AI / GPU Chips' })
    expect(chip).toHaveAttribute('aria-expanded', 'false')
    expect(chip.textContent).toContain('4 of 12')
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('no count when every name is on the grid (or the total is unknown)', () => {
    renderChip({ total: null })
    expect(screen.getByRole('button', { name: /Peer group/ }).textContent).not.toMatch(/of/)
  })
  it('the menu holds the heat summary and the seed\'s other groups; picking one switches and closes', () => {
    const p = renderChip()
    fireEvent.click(screen.getByRole('button', { name: /Peer group/ }))
    const menu = screen.getByRole('menu')
    expect(menu.textContent).toContain('2 of 4 green')
    expect(menu.textContent).toContain('leader AVGO +2.2%')
    expect(menu.textContent).toContain('NVDA is also in')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Semiconductors' }))
    expect(p.onSwitch).toHaveBeenCalledWith('semis', 'Semiconductors')
    expect(screen.queryByRole('menu')).toBeNull()
  })
  it('Refresh and Clear run their actions', () => {
    const p = renderChip()
    fireEvent.click(screen.getByRole('button', { name: /Peer group/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refresh the group' }))
    expect(p.onRefresh).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Peer group/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear the group' }))
    expect(p.onClear).toHaveBeenCalledTimes(1)
  })
  it('Escape (focus in the chip) and an outside press close the menu', () => {
    renderChip()
    fireEvent.click(screen.getByRole('button', { name: /Peer group/ }))
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Semiconductors' }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Peer group/ }))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
