// (2027-01-01, `uct.press.dateSwap`) ON A DEVICE THAT REPORTS LESS THAN 8 GB, OR NOTHING, A JUMP TO A DATE RUNS NOTHING OF THE DATE SWAP: the
// hook remembers the date a chart showed in a layout effect of its own, which only a swap reads, and no swap is ever made there.
import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const ran = vi.hoisted(() => ({ n: 0 }))
vi.mock('react', async (orig) => {
  const m = await orig(), r = m.default ?? m
  const o = { useLayoutEffect: (fn, deps) => r.useLayoutEffect(() => { ran.n += 1; return fn() }, deps) }
  return { ...m, ...o, default: { ...r, ...o } }
})
const { useDoubleBuffer } = await import('./useDoubleBuffer')
const db = await import('./doubleBuffer')
const memory = (gb) => Object.defineProperty(globalThis.navigator, 'deviceMemory', { configurable: true, value: gb })

beforeEach(() => { vi.useFakeTimers(); db.__setDoubleBufferForTests(true) })
afterEach(() => { memory(undefined); vi.useRealTimers(); db.__setDoubleBufferForTests(null) })

/** the layout effects a jump to a date runs, a second date, and the way back to now */
async function jumps(gb) {
  memory(gb)
  const props = { eligible: true, sym: 'AAA', tf: 'D', tfBar: ['D'], settings: {}, cutoff: null, anchor: null, dateDraft: null, scope: {}, member: {}, parentVis: null, panes: () => [], layerEls: () => [] }
  const h = renderHook((p) => useDoubleBuffer(p), { initialProps: props })
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
  const out = []
  for (const anchor of ['2026-10-15|160', '2026-09-15|160', null]) { ran.n = 0; h.rerender({ ...props, anchor }); out.push(ran.n) }
  h.unmount()
  return out
}

it('a jump runs one layout effect less than where the swap can be armed, whatever else a jump runs', async () => {
  const armed = await jumps(8)
  const less = armed.map((n) => n - 1)
  expect(Math.min(...armed), 'NON-VACUITY: the swap remembers the date').toBeGreaterThan(0)
  expect([await jumps(4), await jumps(undefined)]).toEqual([less, less])
})
