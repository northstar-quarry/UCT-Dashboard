// The moments a tab's fetch has to survive that the page test cannot reach. The page itself: `OptionsFlow.tabLists.test.jsx`.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { renderHook, act } from '@testing-library/react'

const waiting = []
vi.mock('./flowParts', () => ({
  fetchPartsBundle: vi.fn((csv, range, version, { parts }) => new Promise((resolve) => {
    waiting.push({ range, version, parts, land: (D) => act(async () => { resolve(D ? { D } : null) }) })
  })),
}))
import { useTabLists } from './useTabLists'

const FIRST = { clean_confirmed: [1] }
const versionRef = { current: '7' }
function open(props = {}) {
  return renderHook((p) => {
    const [D, setD] = useState(FIRST)
    return { D, setD, lists: useTabLists({ enabled: true, D, setD, batch: false, csvFile: '/f', versionRef, ...p }) }
  }, { initialProps: { tab: 'Leaderboard', dateFilter: 'Last1', ...props } })
}
beforeEach(() => { waiting.length = 0 })

describe('useTabLists', () => {
  it('adds what arrives to what the page holds', async () => {
    const h = open()
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({ range: 'Last1', version: '7', parts: ['all_directional'] })
    expect(h.result.current.lists.status).toBe('loading')
    await waiting[0].land({ all_directional: [1, 2] })
    expect(h.result.current.D).toMatchObject({ clean_confirmed: [1], all_directional: [1, 2] })
    expect(h.result.current.lists.status).toBeNull()
  })

  it('asks once while an answer is on its way, whatever else lands', async () => {
    const h = open()
    act(() => h.result.current.setD((d) => ({ ...d, TICKER_DB: [] })))
    expect(waiting).toHaveLength(1)
  })

  it('asks again when the page takes a new version without the list', async () => {
    const h = open()
    await waiting[0].land({ all_directional: [1] })
    act(() => h.result.current.setD({ clean_confirmed: [2] }))
    expect(waiting).toHaveLength(2)
    await waiting[1].land({ all_directional: [9] })
    expect(h.result.current.D).toMatchObject({ clean_confirmed: [2], all_directional: [9] })
  })

  it('never puts one range’s trades in another', async () => {
    const h = open()
    h.rerender({ tab: 'Leaderboard', dateFilter: 'Last5' })
    expect(waiting.map((w) => w.range)).toEqual(['Last1', 'Last5'])
    await waiting[0].land({ all_directional: ['one day'] })
    expect(h.result.current.D.all_directional).toBeUndefined()
    expect(h.result.current.lists.status).toBe('loading')
    await waiting[1].land({ all_directional: ['five days'] })
    expect(h.result.current.D.all_directional).toEqual(['five days'])
  })

  it('a refusal is said once, and asked again only by the member or by new data', async () => {
    const h = open()
    await waiting[0].land(null)
    expect(h.result.current.lists.status).toBe('failed')
    expect(waiting).toHaveLength(1)
    act(() => h.result.current.lists.retry())
    expect(h.result.current.lists.status).toBe('loading')
    expect(waiting).toHaveLength(2)
    await waiting[1].land(null)
    act(() => h.result.current.setD({ clean_confirmed: [3] }))
    expect(waiting).toHaveLength(3)
  })

  it('asks nothing for the default tab, with no data yet, or when parts are off', () => {
    open({ tab: 'Market Read' })
    open({ enabled: false })
    renderHook(() => useTabLists({ enabled: true, D: null, setD: () => {}, tab: 'Leaderboard', csvFile: '/f', dateFilter: 'Last1', versionRef }))
    expect(waiting).toHaveLength(0)
  })
})
