// "Find a note": used by a links property, by the canvas and by "Open a note beside".
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import NoteSearchPicker from './NoteSearchPicker'

const realFetch = globalThis.fetch
let answer
beforeEach(() => {
  vi.useFakeTimers()
  answer = { notes: [{ id: 'a', title: 'Weekly plan' }, { id: 'b', title: 'Semis', matched: 'text' }] }
  globalThis.fetch = vi.fn(async () => (answer === null ? { ok: false, status: 500 } : { ok: true, json: async () => answer }))
})
afterEach(() => { vi.useRealTimers(); globalThis.fetch = realFetch })

const field = () => screen.getByLabelText('Find a note')
async function look(words) {
  fireEvent.change(field(), { target: { value: words } })
  await act(async () => { await vi.advanceTimersByTimeAsync(200) })
}
const rows = () => screen.queryAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)

describe('NoteSearchPicker', () => {
  it('lists what it finds; Enter takes the first', async () => {
    const onPick = vi.fn()
    render(<NoteSearchPicker onPick={onPick} />)
    await look('pl')
    expect(rows()).toEqual(['Weekly plan', 'Semis, in note text'])
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }))
  })

  it('a search that finds nothing says so, once it has answered and not before', async () => {
    answer = { notes: [] }
    render(<NoteSearchPicker onPick={vi.fn()} />)
    fireEvent.change(field(), { target: { value: 'zzz' } })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(200) })
    expect(screen.getByRole('status')).toHaveTextContent('No note found.')
    fireEvent.change(field(), { target: { value: 'zzzz' } }) // other words: what is said is not about them
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('"No note found." is also said when all it finds are notes that cannot be used', async () => {
    render(<NoteSearchPicker onPick={vi.fn()} exclude={['a', 'b']} />)
    await look('pl')
    expect(rows()).toEqual([])
    expect(screen.getByRole('status')).toHaveTextContent('No note found.')
  })

  it('a search that failed says that, not "No note found."', async () => {
    answer = null
    render(<NoteSearchPicker onPick={vi.fn()} />)
    await look('pl')
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't search your notes. Type a letter to try again.")
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    answer = { notes: [{ id: 'a', title: 'Weekly plan' }] }
    await look('pla')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(rows()).toEqual(['Weekly plan'])
  })
})
