// ⛔ (review of #6538, F3) THE FULL ANSWER SAYS WHETHER A REGULAR-HOURS CHART SHOWS ITS KEY (`rthShown`). A key both sessions
// share is asked in 'eth' as soon as one extended subscriber exists (network `_session`), and a regular-hours pane of the
// same symbol and timeframe painted the device's rows at once; the extended answer's band cut (reducer rule 1) took them
// back. The action names the regular subscriber, so the cut waits (the next load's decode heals the copy).
//   NS1 an extended and a regular subscriber: the full answer is dispatched with `rthShown`
//   NS2 CONTROL: the extended subscriber alone: no `rthShown`
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf, ACTION } from './types'

const T0 = Date.UTC(2026, 10, 10, 15, 0)   // Tue 2026-11-10 10:00 ET
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

const answer = () => ({ bars: [{ t: Date.UTC(2026, 10, 10, 14, 30) / 1000, o: 100, h: 101, l: 99, c: 100.5, v: 10 }], contract: 1,
  grid: 'eth-clock', session: 'eth', cache_key: 'b1:SIM:5:eth-clock', series_rev: 1, history_rev: 1, developing: null, tail_status: 'verified' })
function world() {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const fulls = []
  const dispatch = registry.dispatch.bind(registry)
  registry.dispatch = (key, action, extra) => { if (action.type === ACTION.REST_FULL) fulls.push(action); return dispatch(key, action, extra) }
  const net = createNetwork({ registry, request: vi.fn(async () => answer()), isHidden: () => false, onVisible: () => () => {} })
  return { net, fulls }
}
const key = keyOf({ sym: 'SIM', tf: '5' })

describe('the full answer names a regular-hours subscriber', () => {
  it('NS1 both sessions on the key: rthShown', async () => {
    const w = world()
    w.net.start(key, { session: 'rth' })
    w.net.start(key, { session: 'eth' })
    await vi.advanceTimersByTimeAsync(0)
    expect(w.fulls.length).toBeGreaterThan(0)
    expect(w.fulls.every((a) => a.rthShown === true)).toBe(true)
  })
  it('NS2 CONTROL: extended alone: none', async () => {
    const w = world()
    w.net.start(key, { session: 'eth' })
    await vi.advanceTimersByTimeAsync(0)
    expect(w.fulls.length).toBeGreaterThan(0)
    expect(w.fulls.some((a) => a.rthShown)).toBe(false)
  })
})
