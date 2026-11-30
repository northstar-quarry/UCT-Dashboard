// (2026-11-29, the cold first open) usePreferences hands every successful read's answer to lib/bootChartBars.js, which
// acts on the document's first one only (bootChartBars.test.js holds its rules). INVARIANT: the read's answer reaches it;
// a failed read and a read for a member who left do not.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { SWRConfig, mutate as globalMutate } from 'swr'

const started = vi.hoisted(() => [])
vi.mock('../lib/bootChartBars', () => ({ startBootChartBars: (j, o) => { started.push(j); started.users = [...(started.users || []), o && o.user] } }))

import usePreferences, { __resetRevisionStateForTests } from './usePreferences'
import { publishPrefsUser, __resetPrefsSessionForTests } from '../lib/prefsSession'

const LAYOUT = JSON.stringify({ widgets: [{ id: 'c', type: 'chart', color: 'A', opts: { tf: '5' } }] })
const wrapper = ({ children }) => <SWRConfig value={{ dedupingInterval: 0, shouldRetryOnError: false }}>{children}</SWRConfig>
const flush = async (n = 12) => { for (let i = 0; i < n; i += 1) await act(async () => { await Promise.resolve() }) }
let ok

beforeEach(async () => {
  __resetRevisionStateForTests(); __resetPrefsSessionForTests()
  await globalMutate(() => true, undefined, { revalidate: false })
  started.length = 0; delete started.users
  ok = true
  global.fetch = vi.fn(async () => (ok
    ? { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ charts_workspace_layout: LAYOUT }) }
    : { ok: false, status: 502, headers: { get: () => null }, json: async () => ({}) }))
})
afterEach(() => { vi.restoreAllMocks() })

describe('the preferences read names the board to the early chart bars', () => {
  it('a successful read hands its answer over', async () => {
    publishPrefsUser('a')
    renderHook(() => usePreferences(), { wrapper })
    await flush()
    expect(started.length).toBe(1)
    expect(started[0].charts_workspace_layout).toBe(LAYOUT)
    expect(started.users).toEqual(['a'])   // the read's own member
  })
  it('a failed read hands nothing', async () => {
    ok = false
    publishPrefsUser('a')
    renderHook(() => usePreferences(), { wrapper })
    await flush()
    expect(started).toEqual([])
  })
})
