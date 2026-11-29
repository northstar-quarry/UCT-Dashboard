// (2026-11-29, the zoomed-out m1 flip profile: 1.6 ms per press in usePreferences' `_stableKey`, a JSON.stringify of the
// whole preferences answer) the last good answer's key is built ONCE per answer, however many renders ask whether the
// cache is the server's value; a keyed reader never asks at all.
import { it, expect, beforeEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { SWRConfig } from 'swr'
import usePreferences, { __resetRevisionStateForTests } from './usePreferences'

const wrapper = ({ children }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
)
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }

beforeEach(() => {
  __resetRevisionStateForTests()
  const big = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, JSON.stringify({ i, v: 'x'.repeat(50) })]))
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ...big }) }))
})

// a stringify of the whole answer is one whose output is over 10 KB (the 200 keys above); nothing else here is that big
const bigStringifies = (fn) => {
  const real = JSON.stringify
  let n = 0
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation((...a) => { const out = real(...a); if (out && out.length > 10000) n++; return out })
  return Promise.resolve(fn()).then(() => { spy.mockRestore(); return n })
}

it('a keyed reader asks nothing: its re-renders stringify no answer', async () => {
  const h = renderHook(() => usePreferences(true, { keys: ['k1'] }), { wrapper })
  await flush()
  const n = await bigStringifies(async () => { for (let i = 0; i < 20; i++) h.rerender(); await flush() })
  expect(n, 'a keyed render stringified the whole preferences answer').toBe(0)
})
