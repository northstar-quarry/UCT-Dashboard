// ⚡ (2026-12-20, perchart) ONE RENDER PER SWITCH: a key the hook renders for the first time is read as its subscribe will
// leave it (index.js `primeRender`). The subscribe runs in React's passive phase and hydrates the key synchronously (the
// saved copy, the device's); when that changed the snapshot, useSyncExternalStore re-rendered the whole chart before the
// paint and updateChart ran twice. Production trace: W/M/D charts got new bars 1-3 ms after the switch's layout pass.
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshot } from './useBarSnapshot'
import { createBarStore } from './index'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'

const days = (n) => Array.from({ length: n }, (_, i) => ({
  t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: 1, h: 2, l: 0.5, c: 1.5, v: 100,
}))

function harness() {
  const mem = new Map()
  const request = vi.fn(() => new Promise(() => {}))
  const io = { memPeekEntry: (sym, tf) => mem.get(`${sym}|${tf}`) ?? null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
  const s = createBarStore({ request, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
  return { s, mem }
}

describe('useBarSnapshot: the first render of a key holds what its subscribe adds (primeRender)', () => {
  it('a switch onto a key with a saved copy renders ONCE, with the saved rows', async () => {
    const { s, mem } = harness()
    const A = keyOf({ sym: 'AAA', tf: 'W' }), B = keyOf({ sym: 'BBB', tf: 'W' })
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    const seen = []
    const { rerender } = renderHook(({ k }) => {
      const snap = useBarSnapshot(k, { store: s })
      seen.push([snap?.key, snap?.bars?.length ?? 0])
      return snap
    }, { initialProps: { k: A } })
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    seen.length = 0
    act(() => { rerender({ k: B }) })
    // non-vacuity: the saved copy is really there for the subscribe to find
    expect(s.getSnapshot(B).bars.length).toBe(50)
    expect(seen).toEqual([[B, 50]])
  })

  it('a key a chart already holds is not hydrated again by the prime (its subscribe owns it)', async () => {
    const { s, mem } = harness()
    const B = keyOf({ sym: 'BBB', tf: 'W' })
    mem.set('BBB|W', { bars: days(30), savedAt: Date.now() - 1000 })
    const off = s.subscribe(B, () => {})
    const hyd = vi.spyOn(s.persist, 'hydrateMem')
    s.primeRender(B)
    expect(hyd).not.toHaveBeenCalled()
    off()
  })

  // (2026-12-22, the prime's first A/B: click <= 60 ms 54% against 68%) a hidden layer's re-target renders in a scheduler
  // task; primed, the copy's decode moved in front of the pass a flip waits for
  it("a HIDDEN layer is not primed (its subscribe hydrates after its pass); the same layer shown is", async () => {
    const { s, mem } = harness()
    const A = keyOf({ sym: 'AAA', tf: 'W' }), B = keyOf({ sym: 'BBB', tf: 'W' }), C = keyOf({ sym: 'CCC', tf: 'W' })
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    mem.set('CCC|W', { bars: days(40), savedAt: Date.now() - 1000 })
    const vis = createBoardVisibility({ layer: true })
    act(() => { vis.set('hidden') })
    const prime = vi.spyOn(s, 'primeRender')
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const seen = []
    const { rerender } = renderHook(({ k }) => {
      const snap = useBarSnapshot(k, { store: s })
      seen.push([snap?.key, snap?.bars?.length ?? 0])
      return snap
    }, { initialProps: { k: A }, wrapper })
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    prime.mockClear(); seen.length = 0
    act(() => { rerender({ k: B }) })
    expect(prime).not.toHaveBeenCalled()
    expect(seen[0]).toEqual([B, 0])                       // its first pass reads the key as it is...
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    expect(s.getSnapshot(B).bars.length).toBe(50)         // ...and its subscribe hydrated it after that pass
    // control: shown, the next key is primed and its first render holds the saved rows
    act(() => { vis.set('visible') })
    await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    prime.mockClear(); seen.length = 0
    act(() => { rerender({ k: C }) })
    expect(prime).toHaveBeenCalledWith(C)
    expect(seen).toEqual([[C, 40]])
  })
})
