// Settings > Charts: every chart keyboard shortcut, grouped and searchable, read from the chart's own table
// (owner's pick B, 2026-12-06). One source: a chord added to keyboardShortcuts.js shows here with no edit.
import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ShortcutsCard, { groupOf } from './ShortcutsCard'
import { SHORTCUTS } from '../../components/chart/keyboardShortcuts'

describe('<ShortcutsCard>', () => {
  it('groups commands by what they do', () => {
    expect(groupOf('tf:D')).toBe('Timeframes')
    expect(groupOf('tool:fib')).toBe('Drawing')
    expect(groupOf('toggle:log')).toBe('Show and hide')
    expect(groupOf('replay:back')).toBe('Replay')
    expect(groupOf('zoom')).toBe('Other')
  })
  it('lists every shortcut in the chart table', () => {
    render(<ShortcutsCard />)
    expect(screen.getAllByRole('row').length).toBe(SHORTCUTS.length)
  })
  it('filters by name or key', () => {
    render(<ShortcutsCard />)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: 'fibonacci' } })
    const rows = screen.getAllByRole('row')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => /fibonacci/i.test(r.textContent))).toBe(true)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search shortcuts' }), { target: { value: 'zzzz' } })
    expect(screen.queryAllByRole('row').length).toBe(0)
    expect(screen.getByText('No shortcut matches.')).toBeTruthy()
  })
})

describe('<ShortcutsCard> custom keys', () => {
  it('+ key then Alt+K saves it for that command; × removes it', async () => {
    const { vi } = await import('vitest')
    const onChange = vi.fn()
    const { rerender } = render(<ShortcutsCard overrides="{}" onChange={onChange} />)
    const btn = screen.getByRole('button', { name: 'Add a key for Fibonacci retracement' })
    fireEvent.click(btn)
    fireEvent.keyDown(btn, { key: 'k', code: 'KeyK', altKey: true })
    expect(onChange).toHaveBeenCalledWith({ 'tool:fib': 'Alt+K' })
    rerender(<ShortcutsCard overrides='{"tool:fib":"Alt+K"}' onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Alt+K from Fibonacci retracement' }))
    expect(onChange).toHaveBeenLastCalledWith({})
  })
  it('a taken key is refused with a reason, and nothing is saved', async () => {
    const { vi } = await import('vitest')
    const onChange = vi.fn()
    render(<ShortcutsCard overrides="{}" onChange={onChange} />)
    const btn = screen.getByRole('button', { name: 'Add a key for Fibonacci retracement' })
    fireEvent.click(btn)
    fireEvent.keyDown(btn, { key: 't', code: 'KeyT', altKey: true })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/already/)
  })
  it('a key the Terminal uses is refused', async () => {
    const { vi } = await import('vitest')
    const onChange = vi.fn()
    render(<ShortcutsCard overrides="{}" onChange={onChange} />)
    const btn = screen.getByRole('button', { name: 'Add a key for Fibonacci retracement' })
    fireEvent.click(btn)
    fireEvent.keyDown(btn, { key: 'm', code: 'KeyM', altKey: true })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/elsewhere/)
  })
})
