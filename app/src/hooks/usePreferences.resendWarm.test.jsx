// ⭐ (review-6563 F1c) THE RESEND'S CHUNK IS FETCHED AT IDLE, NOT ON THE FIRST OPEN AND NOT ONLY AT THE FIRST SAVE.
// A deploy deletes the old build's hashed chunks: a tab that fetched hooks/prefsResend.js early never meets the 404.
//   W1 the first mount does not load it at once (first open), and loads it once the idle delay has passed, with no save
//   W2 one idle load per page: a later mount does not ask again
// Mutation check (by hand, 2026-12-26): the hook's `idleWarmResender()` effect removed -> W1 red.
// (its own file: the idle load is armed once per page, at the first mount)
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import usePreferences, { __resetRevisionStateForTests, __setResendTimingForTests, __setResendLoaderForTests } from './usePreferences'

let loads = 0
beforeAll(() => {
  __resetRevisionStateForTests()
  __setResendTimingForTests({ warm: 40 })
  __setResendLoaderForTests(() => { loads += 1; return vi.importActual('./prefsResend') })
  globalThis.fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({}) }))
})
afterAll(() => {
  delete globalThis.fetch
  __setResendTimingForTests(null)
  __setResendLoaderForTests(null)
  __resetRevisionStateForTests()
})

describe('the resend chunk at idle', () => {
  it('W1 not on the first open; loaded once the page is idle, with no save', async () => {
    renderHook(() => usePreferences())
    await act(async () => { await new Promise((r) => { setTimeout(r, 5) }) })
    expect(loads).toBe(0)
    await waitFor(() => expect(loads).toBe(1), { timeout: 2000 })
  })
  it('W2 one idle load per page', async () => {
    renderHook(() => usePreferences())
    await act(async () => { await new Promise((r) => { setTimeout(r, 120) }) })
    expect(loads).toBe(1)
  })
})
