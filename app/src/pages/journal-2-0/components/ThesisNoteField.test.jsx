// The note a position is about, chosen while it is logged (ThesisNoteField.jsx).
import { useState } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ThesisNoteField from './ThesisNoteField'

const said = vi.fn()
function Field() {
  const [value, setValue] = useState(null)
  return <ThesisNoteField value={value} onChange={(v) => { said(v); setValue(v) }} />
}
const answer = (reply) => { globalThis.fetch = vi.fn(async () => reply) }
const type = async (words) => {
  fireEvent.change(screen.getByLabelText('Thesis note'), { target: { value: words } })
  await act(async () => { await vi.advanceTimersByTimeAsync(400) })
}
beforeEach(() => { vi.useFakeTimers(); said.mockClear() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('the thesis note of a position', () => {
  it('asks once the typing stops, and picks a note the member has', async () => {
    answer({ ok: true, json: async () => ({ notes: [{ id: 'n1', title: 'NVDA: thesis and levels' }, { id: 'n2', title: '' }] }) })
    render(<Field />)
    fireEvent.change(screen.getByLabelText('Thesis note'), { target: { value: 'NV' } })
    expect(screen.getByText('Searching…')).toBeInTheDocument()
    await type('NVDA &')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toContain('q=NVDA%20%26')
    expect(screen.getByRole('button', { name: 'Untitled note' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'NVDA: thesis and levels' }))
    expect(said).toHaveBeenLastCalledWith({ type: 'existing', id: 'n1', title: 'NVDA: thesis and levels' })
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Change the thesis note' }))
    expect(said).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('textbox')).toHaveValue('')
  })

  it('makes a new one out of the words typed', async () => {
    answer({ ok: true, json: async () => ({ notes: [] }) })
    render(<Field />)
    await type('Semis break out')
    fireEvent.click(screen.getByRole('button', { name: 'Create “Semis break out”' }))
    expect(said).toHaveBeenLastCalledWith({ type: 'new', title: 'Semis break out' })
    expect(screen.getByText('new note')).toBeInTheDocument()
  })

  it.each([['the server answers with an error', () => answer({ ok: false, status: 503, json: async () => ({}) })],
    ['no answer comes', () => { globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') }) }]])('says so when %s, instead of looking like there is no such note', async (_, fail) => {
    fail()
    render(<Field />)
    await type('NVDA')
    expect(screen.getByRole('status')).toHaveTextContent('Couldn’t search your notes.')
    expect(screen.getByRole('button', { name: 'Create “NVDA”' })).toBeInTheDocument()
  })
})
