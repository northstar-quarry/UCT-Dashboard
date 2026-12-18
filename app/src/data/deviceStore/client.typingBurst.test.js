// @vitest-environment node
// (2026-12-19, utils/typingBurst) WHILE A TICKER IS BEING TYPED THE DEVICE CLIENT SENDS NO NEW BACKGROUND READ:
//   DB1 a background read asked during a burst is not posted; an urgent one is, at once; at the burst's end the held one leaves
//   DB2 nothing is dropped to the waiting bound during a burst (up to BURST_WAITING_FACTOR times it); CONTROL: past it, as before
//   DB3 with no burst, the lane is exactly as before
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, BACKGROUND_READS_MAX, BURST_WAITING_FACTOR } from './client'

const COLS = () => ({ t: new Float64Array([1]), o: new Float64Array([1]), h: new Float64Array([1]), l: new Float64Array([1]), c: new Float64Array([1]), v: new Float64Array([1]), build: 'b' })
function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.reads = () => w.posted.filter((m) => m.op === 'read').map((m) => `${m.sym}${m.urgent ? '!' : ''}`)
  w.answerAll = () => { for (const m of w.posted.filter((x) => x.op === 'read' && !x.answered)) { m.answered = true; w.onmessage({ data: { id: m.id, ok: true, res: COLS() } }) } }
  return w
}
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const boot = (extra = {}) => {
  const w = manualWorker()
  const burst = { on: false, waiters: [] }
  const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {}, replyParkMs: 0,
    burstHeld: () => burst.on, burstOver: (fn) => { burst.waiters.push(fn) }, ...extra })
  const end = () => { burst.on = false; for (const fn of burst.waiters.splice(0)) fn() }
  return { w, c, burst, end }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('client: a typing burst holds the background lane', () => {
  it('DB1 background held, urgent at once; the held read leaves at the end and answers its caller', async () => {
    const { w, c, burst, end } = boot()
    burst.on = true
    const got = []
    c.getBars('LIST', 'D').then((r) => got.push(['LIST', !!r]))
    c.getBars('GLD', 'D', { urgent: true }).then((r) => got.push(['GLD', !!r]))
    expect(w.reads()).toEqual(['GLD!'])
    w.answerAll(); await flush()
    expect(got).toEqual([['GLD', true]])
    end()
    expect(w.reads(), 'the held read leaves at the end').toEqual(['GLD!', 'LIST'])
    w.answerAll(); await flush()
    expect(got).toEqual([['GLD', true], ['LIST', true]])
  })

  it('DB2 nothing is dropped to the bound during a burst; CONTROL: past BURST_WAITING_FACTOR times it, the oldest is', async () => {
    const waitingMax = 3
    const { w, c, burst, end } = boot({ waitingMax })
    burst.on = true
    const res = new Map()
    const n = waitingMax * BURST_WAITING_FACTOR
    for (let i = 0; i < n; i++) c.getBars(`S${i}`, 'D').then((r) => res.set(`S${i}`, r))
    await flush()
    expect([...res.values()].filter((r) => r === null), 'none dropped').toEqual([])
    c.getBars('OVER', 'D').then((r) => res.set('OVER', r))
    await flush()
    expect([...res.values()].filter((r) => r === null).length, 'CONTROL: past the factor the bound drops one').toBe(1)
    end()
    expect(w.reads().length).toBe(BACKGROUND_READS_MAX)
  })

  it('DB3 no burst: the background lane sends at once, as before', () => {
    const { w, c } = boot()
    c.getBars('A', 'D'); c.getBars('B', 'D'); c.getBars('C', 'D')
    expect(w.reads()).toEqual(['A', 'B'].slice(0, BACKGROUND_READS_MAX))
  })
})
