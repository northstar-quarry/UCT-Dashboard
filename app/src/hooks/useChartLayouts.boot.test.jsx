// (2026-11-29, the /charts toolbar jump, rig 46308953737: Add widget / Tools moved 336 px when the tabs arrived) a layout
// list the boot already holds for this member is the hook's FIRST render: no loading state, no second request, and a
// mutation before SWR's own fetch lands builds on that list (never on an empty one).
import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'
import { __resetBootChartLayoutsForTests, startBootChartLayouts } from '../lib/bootChartLayouts'
import useChartLayouts from './useChartLayouts'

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
