// @vitest-environment node
// (diagnostics, 2026-12-19, perf/device-read-timing) WHERE A DEVICE READ'S TIME GOES. On typed switches the decided name's
// read was sent ~11 ms after the last key and landed ~98 ms later (HANDOFF-l3), and nothing said whether that was the
// worker's queue, its read or the page's own busy thread delivering the answer. Each op is now stamped on one clock on
// both sides (performance.timeOrigin + now): client.opTimes splits it.
//   T1 an answered urgent read: queue, serve wait, opens, read, post, delivery, this client's continuation, total
//   T2 an answer with no worker stamps (an older worker, a non-read op): the worker's parts null, delivery null, total to
//      the onmessage
//   T3 filters: symbol, timeframe, `since`; newest last; at most `max`; the log keeps OP_LOG_MAX
//   T4 `n` and `bg`: what was already unanswered, and the background reads out, when the op was sent
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, OP_LOG_MAX } from './client'

const COLS = () => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([1, 1, 1]), h: new Float64Array([1, 1, 1]),
  l: new Float64Array([1, 1, 1]), c: new Float64Array([1, 1, 1]), v: new Float64Array([9, 9, 9]), build: 'b' })

const clk = { t: 0 }
function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.answer = (sym, tf, tm, res = COLS()) => {
    const m = w.posted.find((x) => x.op === 'read' && x.sym === sym && x.tf === tf && !x.answered)
    if (!m) throw new Error(`no unanswered read of ${sym}|${tf}`)
    m.answered = true
    w.onmessage({ data: { id: m.id, ok: true, res, ...(tm ? { tm } : {}) } })
  }
  return w
}
const ORIGIN = 1_000_000
const boot = () => {
  const w = manualWorker()
  return { w, c: createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {}, stamp: () => clk.t, pageOrigin: () => ORIGIN }) }
}

beforeEach(() => { vi.useFakeTimers(); clk.t = ORIGIN + 500 })
afterEach(() => { vi.useRealTimers() })

describe('client.opTimes', () => {
  it('T1 an answered urgent read: every part, in ms, on the one clock', async () => {
    const { w, c } = boot()
    clk.t = ORIGIN + 1000
    const p = c.getBars('AAA', '5', { urgent: true })
    clk.t = ORIGIN + 1100                                   // the page is busy: the answer is delivered 9 ms after its post
    w.answer('AAA', '5', { r: ORIGIN + 1020, s: ORIGIN + 1021.5, o: ORIGIN + 1030, e: ORIGIN + 1088, p: ORIGIN + 1091 })
    clk.t = ORIGIN + 1104                                   // this client's continuation runs 4 ms later
    expect(await p).toBeTruthy()
    const [x] = c.opTimes({ sym: 'aaa', tf: '5' })
    expect(x).toEqual({ op: 'read', sym: 'AAA', tf: '5', u: 1, n: 0, bg: 0, at: 1000, q: 20, sv: 1.5, open: 8.5, read: 58, out: 3, dl: 9, cont: 4, tot: 104, pc: 0 })
  })

  it('T2 no worker stamps: the worker parts are null, the total ends at the onmessage', async () => {
    const { w, c } = boot()
    clk.t = ORIGIN + 2000
    const p = c.getBars('BBB', 'D')
    clk.t = ORIGIN + 2050
    w.answer('BBB', 'D', null)
    await p
    const [x] = c.opTimes({ sym: 'BBB' })
    expect(x).toMatchObject({ u: 0, at: 2000, q: null, sv: null, open: null, read: null, out: null, dl: null, cont: 0, tot: 50 })
  })

  it('T3 filters, order, max, and the bound of the log', async () => {
    const { w, c } = boot()
    for (let i = 0; i < OP_LOG_MAX + 5; i++) {
      clk.t = ORIGIN + 3000 + i * 10
      const s = `S${i}`
      const p = c.getBars(s, i % 2 ? '5' : 'D', { urgent: true })
      w.answer(s, i % 2 ? '5' : 'D', { r: clk.t, p: clk.t })
      await p
    }
    expect(c.opTimes({ max: 1000 }).filter((x) => x.op === 'read')).toHaveLength(OP_LOG_MAX)
    expect(c.opTimes({ sym: 'S0' }), 'the oldest left the log').toEqual([])
    const fives = c.opTimes({ tf: '5', max: 3 })
    expect(fives.map((x) => x.sym), 'newest last, at most max').toEqual([`S${OP_LOG_MAX - 1}`, `S${OP_LOG_MAX + 1}`, `S${OP_LOG_MAX + 3}`])   // (odd i: tf 5)
    const since = 3000 + (OP_LOG_MAX + 3) * 10
    expect(c.opTimes({ since }).map((x) => x.sym)).toEqual([`S${OP_LOG_MAX + 3}`, `S${OP_LOG_MAX + 4}`])
  })

  it('T4 what was unanswered and the background reads out when the op was sent', async () => {
    const { w, c } = boot()
    c.getBars('W1', 'D')                                    // two background reads fill the lane
    c.getBars('W2', 'D')
    const p = c.getBars('U', 'D', { urgent: true })
    w.answer('U', 'D', { r: clk.t, p: clk.t })
    await p
    const [x] = c.opTimes({ sym: 'U' })
    expect(x).toMatchObject({ u: 1, n: 2, bg: 2 })
  })
})
