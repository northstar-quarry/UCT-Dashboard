// jsonFetcher's optional `init.onHeaders` (2026-11-30, the RS ranking's X-RS-As-Of): the reader sees the response
// headers, it is never sent to fetch, and a call without it is exactly what it was.
import { describe, it, expect, vi, afterEach } from 'vitest'
import jsonFetcher from './jsonFetcher'

afterEach(() => { vi.unstubAllGlobals() })

const answer = (status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: () => Promise.resolve({ a: 1 }),
})

describe('jsonFetcher onHeaders', () => {
  it('hands the headers to the reader and never sends the reader to fetch', async () => {
    const f = vi.fn(() => Promise.resolve(answer(200, { 'X-RS-As-Of': '1796072793' })))
    vi.stubGlobal('fetch', f)
    let seen = null
    expect(await jsonFetcher('/x', { onHeaders: (h) => { seen = h.get('X-RS-As-Of') }, method: 'GET' })).toEqual({ a: 1 })
    expect(seen).toBe('1796072793')
    expect(f.mock.calls[0][1]).toEqual({ method: 'GET' })
  })

  it('without a reader the call is unchanged, and a reader that throws never fails the read', async () => {
    const f = vi.fn(() => Promise.resolve(answer()))
    vi.stubGlobal('fetch', f)
    await jsonFetcher('/y')
    expect(f.mock.calls[0]).toEqual(['/y', undefined])
    expect(await jsonFetcher('/z', { onHeaders: () => { throw new Error('boom') } })).toEqual({ a: 1 })
  })

  it('a failed read never calls the reader', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(answer(500))))
    const reader = vi.fn()
    await expect(jsonFetcher('/w', { onHeaders: reader })).rejects.toMatchObject({ status: 500 })
    expect(reader).not.toHaveBeenCalled()
  })
})
