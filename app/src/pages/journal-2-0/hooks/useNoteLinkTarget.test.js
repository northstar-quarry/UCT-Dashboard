import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import useNoteLinkTarget from './useNoteLinkTarget'
import { _resetNoteLinkTargetsBatchForTests } from '../lib/noteLinkTargetsBatch'

beforeEach(() => {
  _resetNoteLinkTargetsBatchForTests()
})
afterEach(() => {
  delete globalThis.fetch
})

describe('useNoteLinkTarget', () => {
  it('returns unavailable immediately for a missing id, without fetching', () => {
    globalThis.fetch = vi.fn()
    const { result } = renderHook(() => useNoteLinkTarget(null))
    expect(result.current).toEqual({ status: 'unavailable' })
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('starts loading, then resolves to the fetched title once the batch flushes', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true, json: () => Promise.resolve({ targets: { n1: { title: 'Thesis', status: 'active' } } }),
    }))
    const { result } = renderHook(() => useNoteLinkTarget('n1'))
    expect(result.current).toEqual({ status: 'loading' })

    await waitFor(() => expect(result.current).toEqual({ status: 'active', title: 'Thesis' }))
  })

  it('a lookup that failed is not an answer: the note is never called unavailable for it', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: false, status: 502 }))
    const { result } = renderHook(() => useNoteLinkTarget('n1'))
    await waitFor(() => expect(result.current).toEqual({ status: 'unread' }))
  })

  it('resolves to unavailable when the target is not in the response', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ targets: {} }) }))
    const { result } = renderHook(() => useNoteLinkTarget('ghost'))
    await waitFor(() => expect(result.current).toEqual({ status: 'unavailable' }))
  })
})
