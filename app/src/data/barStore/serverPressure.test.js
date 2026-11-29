// The server's pressure as the page saw it (2026-11-28, board pre-mount; serverPressure.js)
//   PM8 (red first) a bars answer of 429 marks the pressure; any other failure does not
//   PM8b (red first; 2026-11-28, A/B 46199740407) a 503 (one name warming, a shed warm) is not the page's pressure
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createRegistry } from './registry'
import { createNetwork } from './network'
import { keyOf } from './types'
import { msSincePressure, pressureCount, __resetPressureForTests } from './serverPressure'

const OPEN = Date.UTC(2026, 10, 13, 14, 30) / 1000
const K = keyOf({ sym: 'SIMB', tf: '1' })
afterEach(() => { __resetPressureForTests() })

function net(request) {
  const registry = createRegistry({ ctx: () => ({ nowMs: Date.now() }) })
  const network = createNetwork({
    registry, request, setTimer: () => ({}), clearTimer: () => {}, isHidden: () => false, onVisible: () => () => {},
  })
  return { registry, network }
}
const fail = (status, extra = {}) => Object.assign(new Error('x'), { status, retryAfterMs: 2000, ...extra })

describe('serverPressure', () => {
  it('PM8 (red first) a 429 from the bars network marks the pressure; a 404 or a network error does not', async () => {
    expect(msSincePressure()).toBe(Infinity)
    for (const [e, marks] of [[fail(404), false], [new TypeError('Failed to fetch'), false], [fail(429), true]]) {
      __resetPressureForTests()
      const { registry, network } = net(vi.fn(async () => { throw e }))
      registry.acquire(K)
      await network.fetchOnce(K, { priority: 'visible' })
      expect(pressureCount() > 0, `${e.status ?? e.name}`).toBe(marks)
      if (marks) expect(msSincePressure()).toBeLessThan(1000)
    }
    void OPEN
  })

  it('PM8b (red first) a 503 (one name warming, a shed warm) does not mark the pressure: it holds no pre-mount', async () => {
    for (const e of [fail(503, { warming: true }), fail(503)]) {
      __resetPressureForTests()
      const { registry, network } = net(vi.fn(async () => { throw e }))
      registry.acquire(K)
      await network.fetchOnce(K, { priority: 'visible' })
      expect(pressureCount(), `a 503${e.warming ? ' (warming)' : ''} marked the page's pressure`).toBe(0)
      expect(msSincePressure()).toBe(Infinity)
    }
  })
})
