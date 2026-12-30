// A question asked in place (AskRow.jsx).
import { fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import AskRow from './AskRow'

const show = (props) => {
  const f = { onYes: vi.fn(), onKeep: vi.fn() }
  render(<AskRow label="Delete Flag?" yes="Delete" {...f} {...props}>Delete “Flag”? This can't be undone.</AskRow>)
  return f
}
describe('a question in its own row', () => {
  it('has the safe answer first, with the keyboard on it', () => {
    const { onYes, onKeep } = show()
    const row = screen.getByRole('group', { name: 'Delete Flag?' })
    expect(row).toHaveTextContent("Delete “Flag”? This can't be undone.")
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Keep it', 'Delete'])
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    expect([onYes.mock.calls.length, onKeep.mock.calls.length]).toEqual([0, 1])
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onYes).toHaveBeenCalledTimes(1)
  })
  it('while it is being done the other answer still works', () => {
    const { onKeep } = show({ busy: true })
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(onKeep).toHaveBeenCalledTimes(1)
  })
  it('the two answers stand in one group that never breaks', () => {
    show()
    const [keep, yes] = within(screen.getByRole('group')).getAllByRole('button')
    expect(keep.parentElement).toBe(yes.parentElement)
    const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/journal-2-0/components/notebook/library/parts.module.css'), 'utf8')
    expect(/\.answers \{([^}]*)\}/.exec(css)[1]).toMatch(/display:\s*inline-flex;\s*flex:\s*none/)
  })
})
