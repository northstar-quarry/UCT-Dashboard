// Lane SP: the idle tab warm starts only on the touch tier, never warms Charts or the page the member is on, and warms the
// More sheet's door first, in the same one-at-a-time queue (components/mobile/moreDoor.js).
import { expect, test } from 'vitest'
import { createRoutePrefetcher } from '../routePrefetch'
import { startIdleTabWarm, IDLE_WARM_PATHS } from './idleWarm'

function rig() {
  const calls = []
  const m = new Map(['/journal', '/options-flow', '/charts', '/community'].map((p) => [p, () => { calls.push(p); return Promise.resolve({}) }]))
  const slots = []
  const more = { mod: null, loaded: () => more.mod }
  const warmSheet = () => { calls.push('more'); return Promise.resolve().then(() => { more.mod = {} }) }
  return { prefetcher: createRoutePrefetcher(m), calls, slots, idle: (fn) => slots.push(fn), getConnection: () => null, more, warmSheet }
}
const drain = async (r) => { while (r.slots.length) { r.slots.shift()(); await new Promise((x) => setTimeout(x, 0)) } }

test('touch tier, from Today: the More sheet, then Journal, then Options Flow, never Charts, one per idle slot', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/today', touch: () => true })
  expect(r.calls).toEqual([])                     // nothing before the first idle slot
  r.slots.shift()()
  expect(r.calls).toEqual(['more'])               // one at a time: the next waits for this one to land
  expect(r.slots.length).toBe(0)
  await drain(r)
  await new Promise((x) => setTimeout(x, 0))
  await drain(r)
  expect(r.calls).toEqual(['more', '/journal', '/options-flow'])
  expect(IDLE_WARM_PATHS).not.toContain('/charts')
})

test('skips the page the member is on', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/journal/notebook', touch: () => true })
  await drain(r)
  expect(r.calls).toEqual(['more', '/options-flow'])
})

test('a sheet already loaded (a press beat the idle warm) is not warmed again', async () => {
  const r = rig()
  r.more.mod = {}
  startIdleTabWarm({ ...r, pathname: '/today', touch: () => true })
  await drain(r)
  expect(r.calls).toEqual(['/journal', '/options-flow'])
})

test('a desktop warms nothing', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/today', touch: () => false })
  await drain(r)
  expect(r.calls).toEqual([])
})
