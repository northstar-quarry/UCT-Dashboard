// @vitest-environment node
// (diagnostics, 2026-12-09: the 12-09 miss ledger's 4 s hangs and switches with no device record) WHAT THE WORKER STILL
// OWES THE PAGE, AND WHERE IN THE QUEUE: client.pendingOps, read by the switch's record (useSymbolHandoff noteDeviceFor
// `ops`). `inFlight` said only how many.
//   Q1 the unanswered messages in the order sent, each with its op, symbol, timeframe, age and position; the reads still
//      waiting for a place in the background lane counted apart
//   Q2 an answered read, a timed-out one and a dispose leave the list
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, READ_TIMEOUT_MS } from './client'

const COLS = () => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([1, 1, 1]), h: new Float64Array([1, 1, 1]),
  l: new Float64Array([1, 1, 1]), c: new Float64Array([1, 1, 1]), v: new Float64Array([9, 9, 9]), build: 'b' })

function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.answer = (sym, tf = 'D', res = COLS()) => {
    const m = w.posted.find((x) => x.op === 'read' && x.sym === sym && x.tf === tf && !x.answered)
    if (!m) throw new Error(`no unanswered read of ${sym}|${tf}`)
    m.answered = true
    w.onmessage({ data: { id: m.id, ok: true, res } })
  }
  return w
}
const boot = () => {
  const w = manualWorker()
  return { w, c: createDeviceClient({ makeWorker: () => w, afterPaint: (fn) => fn(), idle: (fn) => fn() }) }
}
const turn = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
const reads = (o) => o.sent.filter((x) => x.op === 'read')

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('client.pendingOps', () => {
  it('Q1 the unanswered messages in the order sent, with their place; the waiting reads apart', async () => {
    const { c } = boot()
    ;['A', 'B', 'W1', 'W2'].forEach((s) => { c.getBars(s, 'D') })
    await turn(30)
    const o = c.pendingOps()
    const r = reads(o)
    expect(r.map((x) => x.sym)).toEqual(['A', 'B'])
    expect(r[0].tf).toBe('D')
    expect(r[0].pos).toBeLessThan(r[1].pos)
    expect(r[0].ms).toBeGreaterThanOrEqual(30)
    expect(o.sentN).toBe(o.sent.length)
    expect(o.waiting, 'W1 and W2 wait for a place in the lane').toBe(2)
    expect(o.sentN + o.waiting).toBe(c.inFlight())
    expect(c.pendingOps(1).sent.length, 'at most `max` listed').toBe(1)
  })

  it('Q2 an answered read, a timed-out one and a dispose leave the list', async () => {
    const { w, c } = boot()
    ;['A', 'B'].forEach((s) => { c.getBars(s, 'D') })
    w.answer('A')
    await turn(0)
    expect(reads(c.pendingOps()).map((x) => x.sym)).toEqual(['B'])
    await turn(READ_TIMEOUT_MS + 1)
    expect(reads(c.pendingOps())).toEqual([])
    c.getBars('C', 'D')
    expect(reads(c.pendingOps()).map((x) => x.sym)).toEqual(['C'])
    c.dispose?.()
    expect(c.pendingOps().sentN).toBe(0)
  })
})
