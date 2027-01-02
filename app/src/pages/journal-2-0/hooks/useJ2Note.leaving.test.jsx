// (2027-01-02) The last save of a page that is being closed. A browser drops what a closed page still had on its way, except a request that says
// `keepalive`, and it takes 64 KB of those.
import { renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useJ2Note } from './useJ2Notes'

afterEach(() => { vi.unstubAllGlobals() })

/** What the browser was asked for when this note was saved. */
async function save(text, how) {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ note: { id: 'n1', title: 'Plan', updatedAt: '2027-01-04T15:00:00+00:00' } }) })))
  const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>
  const { result } = renderHook(() => useJ2Note('n1'), { wrapper })
  await waitFor(() => expect(result.current.note).toBeTruthy())
  await result.current.update({ title: text }, how)
  return fetch.mock.calls.find(([, init]) => init?.method === 'PUT')[1]
}

describe('a save of a note', () => {
  it.each([
    ['is one that outlives the page, when it is the last', 'a'.repeat(50_000), true],
    ['but not with more than the browser takes: that would be refused at once', 'a'.repeat(61_000), false],
    ['which is counted in bytes, not in letters', 'ö'.repeat(31_000), false],
  ])('%s', async (_what, text, keepalive) => {
    const init = await save(text, { leaving: true })
    expect([init.keepalive, JSON.parse(init.body).title]).toEqual([keepalive, text])
  })

  it('and any other is sent as always', async () => {
    expect(await save('a', { leaving: false })).not.toHaveProperty('keepalive')
    expect(await save('a')).not.toHaveProperty('keepalive')
  })
})
