// ⚡ (2026-12-22, cold-switch unit 2) A SWITCH ENDS ITS OLD KEY'S SUBSCRIPTION AFTER THE FRAME (useBarSnapshot `sub`,
// utils/afterPaintQueue): the teardown draws nothing, so it leaves the press's task. The new key's subscribe stays in the
// press (its request leaves at once). Through the hook over a real store (the saved-copy harness of the prime's rails):
//   P1 a key change on a shown chart: the new key subscribed in the press, the old one ended after the frame; one render
//   P2 KILL SWITCH `uct.afterPaintEffects.off` = '1': the old key ends in the press, as before
//   P3 a HIDDEN layer ends in the press, as before (its passive phase is not a press's)
//   P4 an unmount before the frame ends everything at once (the waiting teardown first), and no I/O is left
//   P5 back to the old key before the frame: it is never ended (its subscription was still live), the middle key is
//   P6 the old key's store changes in the window render nothing
import { describe, it, expect, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useBarSnapshot } from './useBarSnapshot'
import { createBarStore } from './index'
import { keyOf } from './types'
import { fakeStream, fakeCandle, fakePrices } from './testing/fakeFeeds'
import { BoardVisibilityContext, createBoardVisibility } from '../../components/chart/boardVisibility'
import { afterPaintPending, AFTER_PAINT_EFFECTS_OFF_KEY } from '../../utils/afterPaintQueue'

const days = (n, c = 1.5) => Array.from({ length: n }, (_, i) => ({
  t: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10), o: 1, h: 2, l: 0.5, c, v: 100,
}))

function harness() {
  const mem = new Map()
  const request = vi.fn(() => new Promise(() => {}))
  const io = { memPeekEntry: (sym, tf) => mem.get(`${sym}|${tf}`) ?? null, idbGet: async () => null, memPutMonotonic: () => null, idbPutMonotonic: async () => null }
  const s = createBarStore({ request, io, stream: fakeStream(), candle: fakeCandle(), prices: fakePrices(), isHidden: () => false, onVisible: () => () => {} })
  return { s, mem }
}
const A = keyOf({ sym: 'AAA', tf: 'W' }), B = keyOf({ sym: 'BBB', tf: 'W' }), C = keyOf({ sym: 'CCC', tf: 'W' })
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 10)) })
/** past the frame: utils/afterPaint's frame callback + timer, or its backstop */
const afterFrame = () => act(async () => { await new Promise((r) => setTimeout(r, 300)) })

function mount(s, wrapper) {
  const seen = []
  const h = renderHook(({ k }) => {
    const snap = useBarSnapshot(k, { store: s })
    seen.push([snap?.key, snap?.bars?.length ?? 0])
    return snap
  }, { initialProps: { k: A }, ...(wrapper ? { wrapper } : {}) })
  return { ...h, seen }
}

afterEach(() => { localStorage.removeItem(AFTER_PAINT_EFFECTS_OFF_KEY) })

describe('useBarSnapshot: the old key ends after the frame', () => {
  it('P1 the new key subscribes in the press; the old one ends after the frame; one render, nothing after it', async () => {
    const { s, mem } = harness()
    mem.set('AAA|W', { bars: days(40), savedAt: Date.now() - 1000 })
    mem.set('BBB|W', { bars: days(50, 2.5), savedAt: Date.now() - 1000 })
    const { rerender, seen } = mount(s)
    await settle()
    expect(s.isActive(A)).toBe(true)
    seen.length = 0
    act(() => { rerender({ k: B }) })
    expect(s.isActive(B), 'the new key subscribed in the press').toBe(true)
    expect(s.isActive(A), 'the old key still subscribed when the press ends').toBe(true)
    expect(afterPaintPending()).toBeGreaterThan(0)
    expect(seen).toEqual([[B, 50]])
    await afterFrame()
    expect(s.isActive(A), 'ended after the frame').toBe(false)
    expect(s.isActive(B)).toBe(true)
    expect(seen, 'the teardown rendered nothing').toEqual([[B, 50]])
  })

  it('P2 KILL SWITCH: uct.afterPaintEffects.off = 1 ends the old key in the press, as before', async () => {
    localStorage.setItem(AFTER_PAINT_EFFECTS_OFF_KEY, '1')
    const { s, mem } = harness()
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    const { rerender } = mount(s)
    await settle()
    act(() => { rerender({ k: B }) })
    expect(s.isActive(A)).toBe(false)
    expect(s.isActive(B)).toBe(true)
  })

  it('P3 a hidden layer ends the old key in its own pass, as before', async () => {
    const { s, mem } = harness()
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    const vis = createBoardVisibility({ layer: true })
    act(() => { vis.set('hidden') })
    const wrapper = ({ children }) => <BoardVisibilityContext.Provider value={vis}>{children}</BoardVisibilityContext.Provider>
    const { rerender } = mount(s, wrapper)
    await settle()
    act(() => { rerender({ k: B }) })
    expect(s.isActive(A)).toBe(false)
    expect(s.isActive(B)).toBe(true)
  })

  it('P4 an unmount before the frame ends the waiting teardown and the current subscription at once: no I/O left', async () => {
    const { s, mem } = harness()
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    const { rerender, unmount } = mount(s)
    await settle()
    act(() => { rerender({ k: B }) })
    expect(s.isActive(A)).toBe(true)
    unmount()
    expect(s.isActive(A)).toBe(false)
    expect(s.isActive(B)).toBe(false)
    expect(s.network.stats().keys).toBe(0)
    await afterFrame()
    expect(s.network.stats().keys).toBe(0)
  })

  it('P5 back to the old key before the frame: it stays subscribed throughout; the middle key ends', async () => {
    const { s, mem } = harness()
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    mem.set('CCC|W', { bars: days(30), savedAt: Date.now() - 1000 })
    const { rerender } = mount(s)
    await settle()
    act(() => { rerender({ k: B }) })
    act(() => { rerender({ k: A }) })
    expect(s.isActive(A)).toBe(true)
    await afterFrame()
    expect(s.isActive(A), 'the old key, back on screen, is still subscribed').toBe(true)
    expect(s.isActive(B), 'the key left before the frame ended after it').toBe(false)
    act(() => { rerender({ k: C }) })
    await afterFrame()
    expect([s.isActive(A), s.isActive(C)]).toEqual([false, true])
  })

  it("P6 the old key's store changes before its teardown render nothing", async () => {
    const { s, mem } = harness()
    mem.set('AAA|W', { bars: days(40), savedAt: Date.now() - 1000 })
    mem.set('BBB|W', { bars: days(50), savedAt: Date.now() - 1000 })
    const { rerender, seen, result } = mount(s)
    await settle()
    act(() => { rerender({ k: B }) })
    seen.length = 0
    // the old key changes in the window (a server answer): its subscription still listens
    const before = s.getSnapshot(A)
    act(() => { s.registry.dispatch(A, { type: 'rest-full', key: A, payload: { bars: days(60, 9) } }) })
    expect(s.getSnapshot(A), 'non-vacuity: the old key changed').not.toBe(before)
    expect(result.current.key).toBe(B)
    expect(seen, 'no render for the old key').toEqual([])
    await afterFrame()
    expect(s.isActive(A)).toBe(false)
  })
})
