import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import useSWR from 'swr'

vi.mock('./captureTargets', () => ({ freshLastNote: vi.fn(), forgetLastNote: vi.fn() }))

import { forgetLastNote, freshLastNote } from './captureTargets'
import { capturePriceToNotebook, captureConsensusToNotebook } from './captureFinancialFact'

const realFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = vi.fn()
  freshLastNote.mockReset()
  try { localStorage.clear() } catch { /* noop */ }
})
afterEach(() => { globalThis.fetch = realFetch })

describe('capturePriceToNotebook', () => {
  it('captures into the last-active note when one is fresh', async () => {
    freshLastNote.mockReturnValue({ id: 'note-1', title: 'Existing' })
    globalThis.fetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ fact: { id: 'fact-1' } }) })
      .mockResolvedValueOnce({ ok: true })
    const msg = await capturePriceToNotebook('NVDA')
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, '/api/j2/notes/note-1/facts', expect.objectContaining({
      body: JSON.stringify({ ticker: 'NVDA', factType: 'price' }),
    }))
    expect(globalThis.fetch).toHaveBeenNthCalledWith(2, '/api/j2/notes/note-1/facts/fact-1/insert', expect.objectContaining({
      method: 'POST',
    }))
    expect(msg).toBe('NVDA price captured to Notebook')
  })

  it('starts a new note when there is no fresh last-active note', async () => {
    freshLastNote.mockReturnValue(null)
    globalThis.fetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ note: { id: 'note-new', title: 'NVDA' } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ fact: { id: 'fact-1' } }) })
      .mockResolvedValueOnce({ ok: true })
    const msg = await capturePriceToNotebook('NVDA')
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, '/api/j2/notes', expect.objectContaining({
      body: JSON.stringify({ title: 'NVDA' }),
    }))
    expect(msg).toBe('NVDA price captured to Notebook')
  })

  it('a failed fact creation returns a friendly message, never throws', async () => {
    freshLastNote.mockReturnValue({ id: 'note-1' })
    globalThis.fetch.mockResolvedValueOnce({ ok: false })
    const msg = await capturePriceToNotebook('NVDA')
    expect(msg).toBe('Capture failed — try again')
  })

  it('a network error never throws onto the caller', async () => {
    freshLastNote.mockReturnValue({ id: 'note-1' })
    globalThis.fetch.mockRejectedValue(new Error('network down'))
    await expect(capturePriceToNotebook('NVDA')).resolves.toBe('Capture failed — try again')
  })

  it('a failed note-creation fallback returns a friendly message', async () => {
    freshLastNote.mockReturnValue(null)
    globalThis.fetch.mockResolvedValueOnce({ ok: false })
    const msg = await capturePriceToNotebook('NVDA')
    expect(msg).toBe('Capture failed — try again')
  })

  // Ruling 149: a locked note takes no captures.
  it('a locked note refuses the insert (423), and the message names the lock', async () => {
    freshLastNote.mockReturnValue({ id: 'note-1', title: 'Existing' })
    globalThis.fetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ fact: { id: 'fact-1' } }) })
      .mockResolvedValueOnce({
        ok: false, status: 423,
        json: async () => ({ detail: 'This note is locked — unlock it in the Notebook first' }),
      })
    const msg = await capturePriceToNotebook('NVDA')
    expect(msg).toBe('NVDA price not saved — that note is locked. Unlock it in the Notebook first.')
    expect(msg).not.toMatch(/captured to Notebook/)
  })
})

describe('captureConsensusToNotebook — ruling 149: a locked note takes no captures', () => {
  it('a locked note refuses the insert (423), and the message names the lock', async () => {
    freshLastNote.mockReturnValue({ id: 'note-1', title: 'Existing' })
    globalThis.fetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ fact: { id: 'fact-1' } }) })
      .mockResolvedValueOnce({
        ok: false, status: 423,
        json: async () => ({ detail: 'This note is locked — unlock it in the Notebook first' }),
      })
    const msg = await captureConsensusToNotebook('NVDA')
    expect(msg).toBe('NVDA analyst consensus not saved — that note is locked. Unlock it in the Notebook first.')
    expect(msg).not.toMatch(/captured to Notebook/)
  })
})

describe('(2027-01-02) the note stands open on the page', () => {
  it.each([['price', capturePriceToNotebook], ['consensus', captureConsensusToNotebook]])('it is read again after its %s was saved', async (name, capture) => {
    freshLastNote.mockReturnValue({ id: name, title: '' })
    globalThis.fetch.mockImplementation(async () => ({ ok: true, status: 200, json: async () => ({ fact: { id: 'f1' } }) }))
    const read = vi.fn(async () => globalThis.fetch.mock.calls.length)
    const { result } = renderHook(() => useSWR(`/api/j2/notes/${name}`, read))
    await waitFor(() => expect(result.current.data).toBe(0))
    await capture('NVDA')
    await waitFor(() => expect(result.current.data).toBe(2))
  })
})

describe('the last note was deleted since', () => {
  it.each([['price', capturePriceToNotebook, 'NVDA price captured to Notebook'], ['consensus', captureConsensusToNotebook, 'NVDA analyst consensus captured to Notebook']])(
    'a %s goes into a new note instead of failing until tomorrow', async (_, capture, said) => {
      freshLastNote.mockReturnValue({ id: 'old', title: '' })
      const answer = { 'POST /api/j2/notes': { note: { id: 'new', title: 'NVDA' } } }
      globalThis.fetch.mockImplementation(async (url, o = {}) => (/notes\/old\/facts\/f1\/insert$/.test(url) ? { ok: false, status: 404 }
        : { ok: true, status: 200, json: async () => answer[`${o.method} ${url}`] || { fact: { id: 'f1' } } }))
      await expect(capture('NVDA')).resolves.toBe(said)
      expect(forgetLastNote).toHaveBeenCalledWith('old')
      expect(globalThis.fetch.mock.calls.map(([u]) => u).slice(-3)).toEqual(['/api/j2/notes', '/api/j2/notes/new/facts', '/api/j2/notes/new/facts/f1/insert'])
    })
  it('is tried once: a new note that is gone as well is a failure like any other', async () => {
    freshLastNote.mockReturnValue({ id: 'old' })
    globalThis.fetch.mockImplementation(async (url) => (/insert$/.test(url) ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => ({ note: { id: 'new' }, fact: { id: 'f1' } }) }))
    await expect(capturePriceToNotebook('NVDA')).resolves.toBe('Capture failed — try again')
    expect(globalThis.fetch).toHaveBeenCalledTimes(5)
  })
})
