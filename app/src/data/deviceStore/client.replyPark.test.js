// @vitest-environment node
// (2026-12-18, the slow-PC switch breakdown: the device worker's answers waited 156-237 ms p50 on the page before their task
// ran) THE MEMBER'S OWN READ IS ANSWERED FIRST ON THE PAGE TOO (client REPLY_PARK_MAX_MS):
//   R1 a background read's answer that arrives while an urgent read is owed is settled AFTER the urgent answer, in a task
//      of its own after the urgent answer's task (never in the task it arrived in)
//   R2 with no urgent read owed, a background answer is settled in the task it arrived in, as before
//   R3 an urgent read left unanswered: the parked answers are handed over at the bound, not later
//   R4 an urgent read that times out releases what was parked behind it
//   R5 the background lane sends nothing new while its answers are parked; the hand-over frees its places
//   R7 an urgent ask that JOINS a background read already in the worker (getBars) is the member's: that answer is never
//      parked, even with another urgent read owed; CONTROL: a plain background answer then is
//   W1 (2026-12-19) no arrow walk on (a click, a typed switch): no answer is parked, an urgent read owed or not
//   R6 nothing is lost: the parked answer is the worker's answer, and a dispose hands a parked answer over
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient, REPLY_PARK_MAX_MS, BACKGROUND_READS_MAX, READ_TIMEOUT_MS } from './client'

const COLS = (c = 1) => ({ t: new Float64Array([1, 2, 3]), o: new Float64Array([c, c, c]), h: new Float64Array([c, c, c]),
  l: new Float64Array([c, c, c]), c: new Float64Array([c, c, c]), v: new Float64Array([9, 9, 9]), build: 'b' })

function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.reads = () => w.posted.filter((m) => m.op === 'read').map((m) => `${m.sym}|${m.tf}${m.urgent ? '!' : ''}`)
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
  // (the parking is on only in an arrow walk: lib/arrowWalk; here the walk is on, W1 has it off)
  return { w, c: createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {}, parkWhen: () => walking }) }
}
let walking = true
const turn = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
/** Settled yet? (flushes microtasks only: no timer runs) */
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
const settledNow = async (log, name) => { await flush(); return log.includes(name) }

beforeEach(() => { vi.useFakeTimers(); walking = true })
afterEach(() => { vi.useRealTimers() })

describe('client: a background answer waits for the urgent one (REPLY_PARK_MAX_MS)', () => {
  it('the bound', () => {
    expect(REPLY_PARK_MAX_MS).toBeGreaterThan(0)
    expect(REPLY_PARK_MAX_MS).toBeLessThan(READ_TIMEOUT_MS)
  })

  it('R1 parked while the urgent read is owed; settled after the urgent answer, in a task after it', async () => {
    const { w, c } = boot()
    const log = []
    c.getBars('BG', 'D').then((r) => log.push(['bg', r?.c?.[0]]))
    c.getBars('ME', 'D', { urgent: true }).then((r) => log.push(['me', r?.c?.[0]]))
    expect(w.reads()).toEqual(['BG|D', 'ME|D!'])
    w.answer('BG', 'D', COLS(1))
    await turn(10)
    expect(log).toEqual([])                                      // parked: the urgent read is still owed
    w.answer('ME', 'D', COLS(2))
    await flush()
    expect(log).toEqual([['me', 2]])                             // the urgent answer's own task: only the urgent one
    await turn(0); await flush()
    expect(log).toEqual([['me', 2], ['bg', 1]])                  // the next task: the parked one, the worker's answer
  })

  it('R2 no urgent read owed: a background answer settles in its own task, as before', async () => {
    const { w, c } = boot()
    const log = []
    c.getBars('BG', 'D').then(() => log.push('bg'))
    w.answer('BG')
    expect(await settledNow(log, 'bg')).toBe(true)
  })

  it('R3 an urgent read left unanswered: the parked answers are handed over at the bound', async () => {
    const { w, c } = boot()
    const log = []
    c.getBars('BG', 'D').then(() => log.push('bg'))
    c.getBars('ME', 'D', { urgent: true })
    w.answer('BG')
    await turn(REPLY_PARK_MAX_MS - 1)
    expect(log).toEqual([])
    await turn(1)
    expect(log).toEqual(['bg'])
  })

  it('R4 an urgent read that times out releases what was parked behind it, and parks nothing after', async () => {
    const { w, c } = boot()
    const log = []
    c.getBars('ME', 'D', { urgent: true })
    await turn(READ_TIMEOUT_MS - 100)
    c.getBars('BG', '5').then(() => log.push('bg'))
    c.getBars('BG2', '5').then(() => log.push('bg2'))
    w.answer('BG', '5')
    await turn(50)
    expect(log).toEqual([])                                      // parked: the urgent read is still owed
    await turn(50)                                               // the urgent read gives up: nothing is owed any more
    expect(c.readTimeouts()).toBe(1)
    await turn(1); await flush()
    expect(log).toEqual(['bg'])                                  // ...and what it held back is handed over then
    w.answer('BG2', '5')
    expect(await settledNow(log, 'bg2')).toBe(true)              // no longer parked
  })

  it('R5 the background lane sends nothing new while its answers are parked; the hand-over frees its places', async () => {
    const { w, c } = boot()
    ;['A', 'B', 'C', 'E'].forEach((s) => c.getBars(s, 'D'))
    c.getBars('ME', 'D', { urgent: true })
    expect(w.reads()).toEqual(['A|D', 'B|D', 'ME|D!'])
    w.answer('A'); w.answer('B')
    await turn(10)
    expect(w.reads()).toHaveLength(BACKGROUND_READS_MAX + 1)     // C and E still wait their turn
    w.answer('ME')
    await turn(0)
    expect(w.reads()).toEqual(['A|D', 'B|D', 'ME|D!', 'C|D', 'E|D'])
  })

  it('R6 a dispose hands a parked answer over (it had its answer)', async () => {
    const { w, c } = boot()
    const p = c.getBars('BG', 'D')
    c.getBars('ME', 'D', { urgent: true })
    w.answer('BG', 'D', COLS(4))
    c.dispose()
    expect((await p)?.c?.[0]).toBe(4)                            // (it had its answer: the dispose hands it over)
  })

  it('R7 an urgent ask that joined a background read in the worker: its answer is never parked; CONTROL: a plain one is', async () => {
    const { w, c } = boot()
    const log = []
    c.getBars('ROW', '60').then(() => log.push('row'))             // a warm: sent on the background lane
    c.getBars('BG', '60').then(() => log.push('bg'))               // another warm
    c.getBars('ROW', '60', { urgent: true })                       // the member's own ask joins the read in flight
    c.getBars('ROW', 'D', { urgent: true })                        // ...and the other chart's urgent read, still owed
    expect(w.reads()).toEqual(['ROW|60', 'BG|60', 'ROW|D!'])
    w.answer('ROW', '60')
    w.answer('BG', '60')
    await flush()
    expect(log, 'the joined answer at once; CONTROL: the plain warm parked').toEqual(['row'])
    w.answer('ROW', 'D')
    await turn(1); await flush()
    expect(log).toEqual(['row', 'bg'])
  })

  it('W1 no arrow walk on: a background answer is settled at once though an urgent read is owed', async () => {
    const { w, c } = boot()
    walking = false
    const log = []
    c.getBars('BG', 'D').then(() => log.push('bg'))
    c.getBars('ME', 'D', { urgent: true })
    w.answer('BG')
    expect(await settledNow(log, 'bg')).toBe(true)
    expect(c.pendingOps().parkedN).toBe(0)
  })
})
