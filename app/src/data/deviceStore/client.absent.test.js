// @vitest-environment node
// THE ABSENT LIST ON THE PAGE (2026-12-06). Synthetic symbols only. The page's device client keeps the leader's vouched
// list of symbols with no intraday bars so a key press can read it SYNCHRONOUSLY (isAbsent). The page's half:
//   CA1 one question at start; after its answer a listed symbol of a listed timeframe is absent (any letter case), and
//       nothing else is
//   CA2 no claim before the answer, on no answer, and on an answer that is not a list
//   CA3 no claim past the list's `until`
//   CA4 a pack generation and a new list each ask again; one question in flight at a time, the newest answer replaces
//   CA5 a stopped client claims nothing and asks nothing
import { describe, it, expect, vi } from 'vitest'
import { createDeviceClient } from './client'

const URL_ = 'https://x.test/seed/latest.json'
function fakeWorker() {
  const w = { posted: [], onmessage: null, onerror: null, terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  return w
}
const ops = (w, op) => w.posted.filter((m) => m.op === op)
function harness() {
  const w = fakeWorker()
  const clock = { t: 1_800_000_000_000 }
  const c = createDeviceClient({
    makeWorker: () => w, afterPaint: () => {}, idle: () => {}, manifestUrl: () => URL_, now: () => clock.t, serverClock: () => clock.t,
    visible: () => true, onVisibilityChange: () => {}, setIntervalFn: () => 77, clearIntervalFn: () => {},
  })
  /** The worker answers the k-th `absent` question (0-based) with `res`. */
  const answer = async (k, res) => {
    w.onmessage({ data: { id: ops(w, 'absent')[k].id, ok: true, res } })
    await Promise.resolve(); await Promise.resolve()
  }
  const event = (ev) => w.onmessage({ data: { type: 'event', event: ev } })
  return { w, c, clock, answer, event }
}
const listOf = (clock, symbols = ['GONE', 'NOBARS'], tfs = ['5', '15']) => ({
  tfs: Object.fromEntries(tfs.map((tf) => [tf, { asof: '2026-11-27', until: clock.t + 3_600_000, symbols }])),
})

describe('the absent list on the page', () => {
  it('CA1 one question at start; then a listed symbol of a listed timeframe is absent, and nothing else is', async () => {
    const h = harness()
    h.c.start()
    expect(ops(h.w, 'absent')).toHaveLength(1)
    h.c.start()
    expect(ops(h.w, 'absent'), 'a second start asks nothing more').toHaveLength(1)
    await h.answer(0, listOf(h.clock))
    expect(h.c.isAbsent('NOBARS', '5')).toBe(true)
    expect(h.c.isAbsent('nobars', '15')).toBe(true)
    expect(h.c.isAbsent('NOBARS', 5)).toBe(true)
    expect(h.c.isAbsent('NOBARS', '30'), 'a timeframe the leader did not vouch for').toBe(false)
    expect(h.c.isAbsent('NOBARS', '1')).toBe(false)
    expect(h.c.isAbsent('NOBARS', 'D')).toBe(false)
    expect(h.c.isAbsent('AAA', '5'), 'a symbol not on the list').toBe(false)
    expect(h.c.isAbsent('', '5')).toBe(false)
    expect(h.c.isAbsent(null, '5')).toBe(false)
  })

  it('CA2 no claim before the answer, on no answer, and on an answer that is not a list', async () => {
    const h = harness()
    expect(h.c.isAbsent('NOBARS', '5'), 'before start').toBe(false)
    h.c.start()
    expect(h.c.isAbsent('NOBARS', '5'), 'asked, not answered').toBe(false)
    await h.answer(0, null)
    expect(h.c.isAbsent('NOBARS', '5')).toBe(false)
    const bad = [
      'x', 5, [], {}, { tfs: null }, { tfs: 'x' }, { tfs: { '5': null } }, { tfs: { '5': { symbols: ['NOBARS'] } } },
      { tfs: { '5': { until: 'soon', symbols: ['NOBARS'] } } }, { tfs: { '5': { until: h.clock.t + 1000 } } },
      { tfs: { '5': { until: h.clock.t + 1000, symbols: 'NOBARS' } } }, { tfs: { '5': { until: h.clock.t + 1000, symbols: [] } } },
    ]
    let k = 1
    for (const res of bad) {
      h.event({ type: 'absent' })
      await h.answer(k++, listOf(h.clock))
      expect(h.c.isAbsent('NOBARS', '5'), 'CONTROL').toBe(true)
      h.event({ type: 'absent' })
      await h.answer(k++, res)
      expect(h.c.isAbsent('NOBARS', '5'), JSON.stringify(res)).toBe(false)
    }
  })

  it("CA3 no claim past the list's until", async () => {
    const h = harness()
    h.c.start()
    await h.answer(0, listOf(h.clock))
    h.clock.t += 3_600_000 - 1
    expect(h.c.isAbsent('NOBARS', '5')).toBe(true)
    h.clock.t += 1
    expect(h.c.isAbsent('NOBARS', '5')).toBe(false)
  })

  it('CA4 a pack generation and a new list each ask again; one in flight, the newest answer replaces', async () => {
    const h = harness()
    h.c.start()
    h.event({ type: 'gen', tf: '5', build: 'b', gen: 2 })    // while the first question is still out
    h.event({ type: 'gen', tf: '15', build: 'b', gen: 2 })
    expect(ops(h.w, 'absent'), 'one question in flight').toHaveLength(1)
    await h.answer(0, listOf(h.clock))
    expect(ops(h.w, 'absent'), 'asked once more for the events that came meanwhile').toHaveLength(2)
    await h.answer(1, listOf(h.clock, ['GONE']))
    expect(h.c.isAbsent('NOBARS', '5'), 'no longer on the list').toBe(false)
    expect(h.c.isAbsent('GONE', '5')).toBe(true)
    h.event({ type: 'absent' })
    expect(ops(h.w, 'absent')).toHaveLength(3)
    await h.answer(2, null)                                  // the list is gone
    expect(h.c.isAbsent('GONE', '5')).toBe(false)
    h.event({ type: 'other' })
    expect(ops(h.w, 'absent'), 'any other event asks nothing').toHaveLength(3)
  })

  it('CA5 a stopped client claims nothing and asks nothing', async () => {
    const h = harness()
    h.c.start()
    await h.answer(0, listOf(h.clock))
    expect(h.c.isAbsent('NOBARS', '5'), 'CONTROL').toBe(true)
    h.c.shutdown()
    expect(h.c.isAbsent('NOBARS', '5')).toBe(false)
    const n = h.w.posted.length
    h.c.start()
    expect(h.w.posted.length).toBe(n)
  })
})
