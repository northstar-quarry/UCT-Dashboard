// @vitest-environment jsdom
// lib/arrowWalk: is an arrow walk on now? (the device client parks warm answers only then: deviceStore/client REPLY_PARK_MAX_MS)
//   A1 an ArrowDown / ArrowUp turns it on, and it stays on while the last input is an arrow (no quiet window: a switch's
//      answers come long after the press); ARROW_WALK_IDLE_MS after the last arrow it expires
//   A2 a pointer press, Enter or any other key ends it at once
//   A3 a pointer press or Enter keeps it off for ARROW_WALK_HOLD_MS even if an arrow follows; then the next arrow turns it on
//   A4 the device client (its default `parkWhen`) parks a warm answer behind an urgent read in a walk, and not after a click
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { arrowWalkActive, ensureArrowWalk, __resetArrowWalkForTests, ARROW_WALK_IDLE_MS, ARROW_WALK_HOLD_MS } from './arrowWalk'
import { createDeviceClient } from '../data/deviceStore/client'

const key = (k) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }))
const pointer = () => window.dispatchEvent(new Event('pointerdown', { bubbles: true }))

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }); ensureArrowWalk(); __resetArrowWalkForTests() })
afterEach(() => { vi.useRealTimers() })

describe('arrowWalk', () => {
  it('A1 an arrow turns it on, past the old 300 ms window too; ARROW_WALK_IDLE_MS after the last arrow it expires', () => {
    expect(arrowWalkActive()).toBe(false)
    key('ArrowDown')
    expect(arrowWalkActive()).toBe(true)
    vi.advanceTimersByTime(800)
    expect(arrowWalkActive(), 'a switch later: still on').toBe(true)
    vi.advanceTimersByTime(ARROW_WALK_IDLE_MS - 801)
    expect(arrowWalkActive()).toBe(true)
    vi.advanceTimersByTime(1)
    expect(arrowWalkActive(), 'expired').toBe(false)
    key('ArrowUp')
    expect(arrowWalkActive()).toBe(true)
  })

  it('A2 a pointer press, Enter or another key ends it at once', () => {
    for (const end of [pointer, () => key('Enter'), () => key('a'), () => key('ArrowLeft')]) {
      vi.advanceTimersByTime(ARROW_WALK_HOLD_MS)
      key('ArrowDown')
      expect(arrowWalkActive()).toBe(true)
      end()
      expect(arrowWalkActive()).toBe(false)
    }
  })

  it('A3 a pointer press or Enter keeps it off for ARROW_WALK_HOLD_MS, even after an arrow; another key does not', () => {
    for (const hold of [pointer, () => key('Enter')]) {
      vi.advanceTimersByTime(ARROW_WALK_HOLD_MS)
      hold()
      key('ArrowDown')
      expect(arrowWalkActive(), 'an arrow right after a click / Enter: off').toBe(false)
      vi.advanceTimersByTime(ARROW_WALK_HOLD_MS - 1)
      expect(arrowWalkActive()).toBe(false)
      vi.advanceTimersByTime(1)
      expect(arrowWalkActive(), 'the hold is over: the arrow counts').toBe(true)
    }
    vi.advanceTimersByTime(ARROW_WALK_HOLD_MS)
    key('a')
    key('ArrowDown')
    expect(arrowWalkActive(), 'another key holds nothing').toBe(true)
  })

  it('A4 the device client parks a warm answer behind an urgent read in a walk; not after a click', async () => {
    const w = { onmessage: null, onerror: null, posted: [], terminate() {} }
    w.postMessage = (m) => { w.posted.push(m) }
    const answer = (sym) => { const m = w.posted.find((x) => x.op === 'read' && x.sym === sym && !x.done); m.done = true; w.onmessage({ data: { id: m.id, ok: true, res: { t: new Float64Array([1]), o: new Float64Array([1]), h: new Float64Array([1]), l: new Float64Array([1]), c: new Float64Array([1]), v: new Float64Array([1]) } } }) }
    const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, idle: () => {} })
    const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve() }
    const log = []
    vi.advanceTimersByTime(ARROW_WALK_HOLD_MS)
    key('ArrowDown')
    vi.advanceTimersByTime(600)   // (the answers come well after the press)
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
    key('ArrowDown')   // (an arrow right after the click: still held)
    c.getBars('BG3', 'D').then(() => log.push('bg3'))
    c.getBars('ME3', 'D', { urgent: true })
    answer('BG3'); await flush()
    expect(log, 'an arrow within the hold of a click: at once').toEqual(['bg', 'bg2', 'bg3'])
    expect(c.pendingOps().parkedN).toBe(1)
    c.dispose()
  })
})
