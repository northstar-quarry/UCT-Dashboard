// The "Saved" toast offers Undo for a few seconds (owner's pick B, 2026-12-06): autosave + undo, no confirm dialogs.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { useSaveToast, SaveToast } from './SaveToast'

function Harness({ onUndo }) {
  const t = useSaveToast()
  return (<><button onClick={() => t.trigger('Saved', onUndo)}>go</button><SaveToast toast={t} /></>)
}

describe('SaveToast', () => {
  it('shows Saved with Undo; Undo runs once and closes the toast', () => {
    const undo = vi.fn()
    render(<Harness onUndo={undo} />)
    fireEvent.click(screen.getByText('go'))
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(undo).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Saved')).toBeNull()
  })
  it('without an undo it is just Saved, and it goes away', () => {
    vi.useFakeTimers()
    render(<Harness />)
    fireEvent.click(screen.getByText('go'))
    expect(screen.getByText('Saved')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    act(() => { vi.advanceTimersByTime(6000) })
    expect(screen.queryByText('Saved')).toBeNull()
    vi.useRealTimers()
  })
})
