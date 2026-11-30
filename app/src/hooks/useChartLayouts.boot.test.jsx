// (2026-11-29, the /charts toolbar jump, rig 46308953737: Add widget / Tools moved 336 px when the tabs arrived) a layout
// list the boot already holds for this member is the hook's FIRST render: no loading state, no second request, and a
// mutation before SWR's own fetch lands builds on that list (never on an empty one).
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetBootChartLayoutsForTests, startBootChartLayouts, takeBootChartLayouts } from '../lib/bootChartLayouts'
import useChartLayouts, { BOOT_ADOPT_GRACE_MS } from './useChartLayouts'

const LIST = { global: [{ id: 'g1', name: 'Swing', scope: 'global' }], mine: [{ id: 'm1', name: 'Mine', scope: 'user' }] }
const ok = (json) => Promise.resolve({ ok: true, json: async () => json })
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const wrapper = ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>

describe('useChartLayouts takes the boot list', () => {
  let netFetch
  beforeEach(() => {
    __resetPrefsSessionForTests(); __resetBootChartLayoutsForTests()
    netFetch = vi.fn(() => ok({ global: [], mine: [] }))
    vi.stubGlobal('fetch', netFetch)
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('the landed boot list is the first render: tabs, not loading, and no request of its own', async () => {
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: () => {} })
    await flush()
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    expect(result.current.isLoading).toBe(false)
    expect(result.current.global.map((t) => t.id)).toEqual(['g1'])
    expect(result.current.mine.map((t) => t.id)).toEqual(['m1'])
    await act(flush)
    expect(netFetch).not.toHaveBeenCalled()
    expect(result.current.mine.map((t) => t.id)).toEqual(['m1'])
  })

  it('a mutation on the seeded list keeps the seeded rows', async () => {
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: () => {} })
    await flush()
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    await act(async () => { await result.current.adoptRow({ id: 'm2', name: 'New', scope: 'user' }) })
    expect(result.current.mine.map((t) => t.id)).toEqual(['m1', 'm2'])
    expect(result.current.global.map((t) => t.id)).toEqual(['g1'])
  })

  it('⛔ another member\'s boot list is never shown: the hook loads and asks for its own', async () => {
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: () => {} })
    await flush()
    publishPrefsUser('B')
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    expect(result.current.isLoading).toBe(true)
    expect(result.current.mine).toEqual([])
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(netFetch).toHaveBeenCalledTimes(1)
    expect(result.current.mine).toEqual([])
  })

  it('no boot list: loading until its own fetch answers (the page as before)', async () => {
    publishPrefsUser('A')
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    expect(result.current.isLoading).toBe(true)
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    expect(netFetch).toHaveBeenCalledTimes(1)
  })
})

// (review of #3309, R1) the seed is latched: take() clearing the boot entry never leaves a render loading and empty
it('no render is (loading, empty) once a boot list landed, through the fetch that adopts it', async () => {
  __resetPrefsSessionForTests(); __resetBootChartLayoutsForTests()
  vi.stubGlobal('fetch', vi.fn(() => ok({ global: [], mine: [] })))
  publishPrefsUser('A')
  startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: () => {} })
  await flush()
  const seen = []
  const h = renderHook(() => { const r = useChartLayouts(); seen.push([r.isLoading, r.mine.length]); return r }, { wrapper })
  takeBootChartLayouts()           // the entry taken (as SWR's fetch does), before SWR's cache holds the list
  h.rerender()
  await act(async () => { await flush(); await flush() })
  expect(seen.length).toBeGreaterThan(1)
  expect(seen.filter(([l, n]) => l && n === 0)).toEqual([])
  vi.unstubAllGlobals()
})

// (review of #3309, R3) a hung boot answer is raced by the hook's own read after a short grace, not waited out (4 s)
it('a boot answer that hangs: the hook reads itself after BOOT_ADOPT_GRACE_MS and shows its answer', async () => {
  vi.useFakeTimers()
  try {
    __resetPrefsSessionForTests(); __resetBootChartLayoutsForTests()
    const net = vi.fn(() => ok(LIST))
    vi.stubGlobal('fetch', net)
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => new Promise(() => {}), schedule: () => {} })   // never answers
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(BOOT_ADOPT_GRACE_MS - 50) })
    expect(net).not.toHaveBeenCalled()
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(net).toHaveBeenCalledTimes(1)
    expect(result.current.mine.map((t) => t.id)).toEqual(['m1'])
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})

// (review of #3309) a LANDED boot list cancels the grace read: no second request, ever
it('a landed boot list: 1000 ms later the hook has made no request of its own', async () => {
  vi.useFakeTimers()
  try {
    __resetPrefsSessionForTests(); __resetBootChartLayoutsForTests()
    const net = vi.fn(() => ok({ global: [], mine: [] }))
    vi.stubGlobal('fetch', net)
    publishPrefsUser('A')
    startBootChartLayouts({ user: 'A', fetchImpl: () => ok(LIST), schedule: () => {} })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    const { result } = renderHook(() => useChartLayouts(), { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(net).toHaveBeenCalledTimes(0)
    expect(result.current.mine.map((t) => t.id)).toEqual(['m1'])
  } finally { vi.useRealTimers(); vi.unstubAllGlobals() }
})
