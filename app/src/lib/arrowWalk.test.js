// @vitest-environment jsdom
// lib/arrowWalk: is an arrow walk on now? (the device client parks warm answers only then: deviceStore/client REPLY_PARK_MAX_MS)
//   A1 an ArrowDown / ArrowUp turns it on; ARROW_WALK_QUIET_MS after the last arrow it is off
//   A2 a pointer press, Enter or any other key ends it at once (a click or a typed switch is never in a walk)
//   A3 a walk of arrows each within the quiet window stays on at most ARROW_WALK_MAX_MS from its first arrow; after a pause
//      a new walk starts
//   A4 the device client (its default `parkWhen`) parks a warm answer behind an urgent read in a walk, and not after a click
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { arrowWalkActive, ensureArrowWalk, __resetArrowWalkForTests, ARROW_WALK_QUIET_MS, ARROW_WALK_MAX_MS } from './arrowWalk'
import { createDeviceClient } from '../data/deviceStore/client'

const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
const pointer = () => window.dispatchEvent(new Event('pointerdown', { bubbles: true }))

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); ensureArrowWalk(); __resetArrowWalkForTests() })
afterEach(() => { vi.useRealTimers() })

describe('arrowWalk', () => {
  it('A1 an arrow turns it on; the quiet window after the last arrow turns it off', () => {
    expect(arrowWalkActive()).toBe(false)
    key('ArrowDown')
    expect(arrowWalkActive()).toBe(true)
    vi.advanceTimersByTime(ARROW_WALK_QUIET_MS - 1)
    expect(arrowWalkActive()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(arrowWalkActive()).toBe(false)
    key('ArrowUp')
    expect(arrowWalkActive()).toBe(true)
  })

  it('A2 a pointer press, Enter or another key ends it at once', () => {
    for (const end of [pointer, () => key('Enter'), () => key('a'), () => key('ArrowLeft')]) {
      key('ArrowDown')
      expect(arrowWalkActive()).toBe(true)
      end()
      expect(arrowWalkActive()).toBe(false)
    }
  })

  it('A3 at most ARROW_WALK_MAX_MS from its first arrow; a pause starts a new walk', () => {
    const step = ARROW_WALK_QUIET_MS - 50
    key('ArrowDown')
    let t = 0
    while (t + step < ARROW_WALK_MAX_MS) { vi.advanceTimersByTime(step); t += step; key('ArrowDown'); expect(arrowWalkActive()).toBe(true) }
    vi.advanceTimersByTime(ARROW_WALK_MAX_MS - t)
    key('ArrowDown')
    expect(arrowWalkActive(), 'past the cap: off though the arrows keep coming').toBe(false)
    vi.advanceTimersByTime(ARROW_WALK_QUIET_MS)
    key('ArrowDown')
    expect(arrowWalkActive(), 'after a pause: a new walk').toBe(true)
  })

  it('A4 the device client parks a warm answer behind an urgent read in a walk; not after a click', async () => {
    const w = { onmessage: null, onerror: null, posted: [], terminate() {} }
    w.postMessage = (m) => { w.posted.push(m) }
    const answer = (sym) => { const m = w.posted.find((x) => x.op === 'read' && x.sym === sym && !x.done); m.done = true; w.onmessage({ data: { id: m.id, ok: true, res: { t: new Float64Array([1]), o: new Float64Array([1]), h: new Float64Array([1]), l: new Float64Array([1]), c: new Float64Array([1]), v: new Float64Array([1]) } } }) }
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {} })
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
    const log = []
    key('ArrowDown')
    c.getBars('BG', 'D').then(() => log.push('bg'))
    c.getBars('ME', 'D', { urgent: true })
    answer('BG'); await flush()
    expect(log, 'in a walk: parked').toEqual([])
    expect(c.pendingOps().parkedN).toBe(1)
    answer('ME'); vi.advanceTimersByTime(1); await flush()
    expect(log, 'handed over once the urgent answer is in').toEqual(['bg'])
    pointer()
    c.getBars('BG2', 'D').then(() => log.push('bg2'))
    c.getBars('ME2', 'D', { urgent: true })
    answer('BG2'); await flush()
    expect(log, 'a click: at once').toEqual(['bg', 'bg2'])
    expect(c.pendingOps().parkedN).toBe(1)
    c.dispose()
  })
})
