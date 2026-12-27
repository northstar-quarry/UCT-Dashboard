import { describe, it, expect, vi } from 'vitest'
import { createRangeSyncBus, followRange, DRIVER_HOLD_MS } from './rangeSyncBus'

function clock() {
  let t = 1000
  return { now: () => t, tick: (ms) => { t += ms } }
}
function frames() {
  const q = new Map()
  let id = 0
  return {
    raf: (fn) => { id += 1; q.set(id, fn); return id },
    cancelRaf: (i) => q.delete(i),
    run: () => { const fns = [...q.values()]; q.clear(); fns.forEach((f) => f()) },
    size: () => q.size,
  }
}

describe('createRangeSyncBus — one driver at a time', () => {
  it('drops an echo from a follower while the driver is moving', () => {
    const c = clock()
    const bus = createRangeSyncBus({ now: c.now })
    const got = []
    bus.subscribe((m) => got.push(m.sourceId))
    expect(bus.emit('A', { n: 1 })).toBe(true)
    c.tick(16)
    expect(bus.emit('B', { n: 2 })).toBe(false)   // B's echo of A's view never reaches A
    c.tick(16)
    expect(bus.emit('A', { n: 3 })).toBe(true)
    expect(got).toEqual(['A', 'A'])
  })

  it('lets another chart drive once the driver has been still for the hold', () => {
    const c = clock()
    const bus = createRangeSyncBus({ now: c.now })
    bus.emit('A', {})
    c.tick(DRIVER_HOLD_MS + 1)
    expect(bus.emit('B', {})).toBe(true)
  })

  it('a hand on another chart takes over at once', () => {
    const c = clock()
    const bus = createRangeSyncBus({ now: c.now })
    bus.emit('A', {})
    c.tick(10)
    bus.claim('B')
    expect(bus.emit('B', {})).toBe(true)
    expect(bus.emit('A', {})).toBe(false)   // A's leftover glide no longer pulls B
  })
})

describe('followRange — once a frame, only when shown', () => {
  it('applies only the newest view, once a frame, and never its own', () => {
    const bus = createRangeSyncBus({ now: () => 0 })
    const f = frames()
    const apply = vi.fn()
    followRange(bus, () => 'me', apply, { raf: f.raf, cancelRaf: f.cancelRaf })
    bus.emit('A', { n: 1 }); bus.emit('A', { n: 2 }); bus.emit('A', { n: 3 })
    expect(apply).not.toHaveBeenCalled()
    expect(f.size()).toBe(1)
    f.run()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith({ n: 3 })
    bus.claim('me'); bus.emit('me', { n: 4 })
    f.run()
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('holds the view while hidden and lands it on flush', () => {
    const bus = createRangeSyncBus({ now: () => 0 })
    const f = frames()
    const apply = vi.fn()
    let hidden = true
    const s = followRange(bus, () => 'me', apply, { isHidden: () => hidden, raf: f.raf, cancelRaf: f.cancelRaf })
    bus.emit('A', { n: 1 }); bus.emit('A', { n: 2 })
    f.run()
    expect(apply).not.toHaveBeenCalled()
    hidden = false
    s.flush()
    f.run()
    expect(apply).toHaveBeenCalledWith({ n: 2 })
  })

  it('off cancels a pending frame', () => {
    const bus = createRangeSyncBus({ now: () => 0 })
    const f = frames()
    const apply = vi.fn()
    const s = followRange(bus, () => 'me', apply, { raf: f.raf, cancelRaf: f.cancelRaf })
    bus.emit('A', {})
    s.off()
    f.run()
    expect(apply).not.toHaveBeenCalled()
  })
})
