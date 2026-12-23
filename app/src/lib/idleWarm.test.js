// Lane SP: the idle tab warm starts only on the touch tier, never warms Charts or the page the member is on.
import { expect, test } from 'vitest'
import { createRoutePrefetcher } from '../routePrefetch'
import { startIdleTabWarm, IDLE_WARM_PATHS } from './idleWarm'

function rig() {
  const calls = []
  const m = new Map(['/journal', '/options-flow', '/charts', '/community'].map((p) => [p, () => { calls.push(p); return Promise.resolve({}) }]))
  const slots = []
  return { prefetcher: createRoutePrefetcher(m), calls, slots, idle: (fn) => slots.push(fn), getConnection: () => null }
}
const drain = async (r) => { while (r.slots.length) { r.slots.shift()(); await new Promise((x) => setTimeout(x, 0)) } }

test('touch tier, from Today: Journal then Options Flow, never Charts', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/today', touch: () => true })
  await drain(r)
  expect(r.calls).toEqual(['/journal', '/options-flow'])
  expect(IDLE_WARM_PATHS).not.toContain('/charts')
})

test('skips the page the member is on', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/journal/notebook', touch: () => true })
  await drain(r)
  expect(r.calls).toEqual(['/options-flow'])
})

test('a desktop warms nothing', async () => {
  const r = rig()
  startIdleTabWarm({ ...r, pathname: '/today', touch: () => false })
  await drain(r)
  expect(r.calls).toEqual([])
})
