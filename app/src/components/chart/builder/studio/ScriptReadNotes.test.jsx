// ⭐ (2026-12-28) what the chart could not hand the program it draws, said on the Chat's card (`ScriptReadNotes.jsx`) by
// the asker the Code tab shares (`useScriptReadNotes.js`). Real timers: the asker waits `READ_NOTES_MS` between tries.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import ScriptReadNotes from './ScriptReadNotes'
import { READ_NOTES_MS, READ_NOTES_TRIES } from './scriptCodeWords'

afterEach(() => { cleanup() })
const WHY = '`SCR:SHORT_FLOAT_PCT` on SPY holds no values yet. It reads empty here.'
const box = () => screen.queryByTestId('create-indicator-standin-read-notes')
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

describe('the Chat card says what the chart could not give the program', () => {
  it('the reason is shown, as a status a screen reader hears, for the program it was asked about', async () => {
    const readNotes = vi.fn(async () => ({ pending: false, notes: [WHY] }))
    render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    expect(box()).toBeNull()                                         // nothing is claimed before the answer
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    expect(box().textContent).toBe(WHY)
    expect(box().getAttribute('role')).toBe('status')
    expect(readNotes).toHaveBeenCalledWith('A')
  })

  it('a read still on its way is asked again, and said once it is known', async () => {
    let n = 0
    const readNotes = vi.fn(async () => { n += 1; return n < 3 ? { pending: true, notes: [] } : { pending: false, notes: [WHY] } })
    render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: READ_NOTES_MS * 6 })
    expect(readNotes).toHaveBeenCalledTimes(3)
  })

  it('⛔ a note about the last program is never shown under the next one', async () => {
    const readNotes = vi.fn(async (src) => (src === 'A' ? { pending: false, notes: [WHY] } : { pending: false, notes: [] }))
    const view = render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    view.rerender(<ScriptReadNotes source="B" readNotes={readNotes} />)
    expect(box()).toBeNull()                                         // at once, before B is even asked
    await wait(READ_NOTES_MS + 300)
    expect(readNotes).toHaveBeenLastCalledWith('B')
    expect(box()).toBeNull()
  })

  it('⛔ CONTROLS: nothing to say draws nothing; an asker that throws, or none at all, draws nothing', async () => {
    const quiet = vi.fn(async () => ({ pending: false, notes: [] }))
    const view = render(<ScriptReadNotes source="A" readNotes={quiet} />)
    await wait(READ_NOTES_MS + 300)
    expect(quiet).toHaveBeenCalledTimes(1)
    expect(box()).toBeNull()
    view.rerender(<ScriptReadNotes source="C" readNotes={vi.fn(async () => { throw new Error('x') })} />)
    await wait(READ_NOTES_MS + 300)
    expect(box()).toBeNull()
    view.rerender(<ScriptReadNotes source="D" readNotes={null} />)
    await wait(READ_NOTES_MS + 300)
    expect(box()).toBeNull()
  })

  it('a read that never arrives stops being asked', async () => {
    expect(READ_NOTES_TRIES).toBeGreaterThan(1)
    const readNotes = vi.fn(async () => ({ pending: true, notes: [] }))
    vi.useFakeTimers()
    try {
      render(<ScriptReadNotes source="A" readNotes={readNotes} />)
      for (let i = 0; i < READ_NOTES_TRIES + 5; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(READ_NOTES_MS + 10) })
      expect(readNotes).toHaveBeenCalledTimes(READ_NOTES_TRIES)
      expect(box()).toBeNull()
    } finally { vi.useRealTimers() }
  })
})
