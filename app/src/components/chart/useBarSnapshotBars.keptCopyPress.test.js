// ⛔ (2026-11-30, production rig 46447376873: BCSF D -> 1m painted a kept copy whose tail was 10:20 under a 10:22 forming
// bucket, then jumped) A PRESS NEVER PAINTS A KEPT COPY BEHIND THE CLOCK ON THE STRENGTH OF AN OLD ANSWER.
// `keptCopyHeldOnPress` (useBarSnapshotBars) decides whether the press holds the shown frame:
//   K1 a kept key answered 2 buckets ago, its tail 2 buckets behind: HELD
//   K2 a fresh answer (in the bucket before the forming one): paints at once, even with a quiet tail (the server's truth)
//   K3 a kept key whose tail reaches the forming bucket minus one: paints
//   K4 not answered in this life: the unanswered rules decide (as before)
//   K5 answered, out of session (no forming bucket): settled, paints (as before)
// and network.answeredAt:
//   N1 set by a successful tail answer, never by an error; a later answer moves it and wakes the answered watchers
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { keptCopyHeldOnPress } from './useBarSnapshotBars'
import { createRegistry } from '../../data/barStore/registry'
import { createNetwork } from '../../data/barStore/network'
import { keyOf } from '../../data/barStore/types'
import { etUnix } from '../../data/barStore/__fixtures__/seededSeries'

const F = etUnix('2026-11-30', 10 * 60 + 22)   // the forming 1m bucket: 10:22 ET
const STEP = 60
const at = (t) => t * 1000

describe('keptCopyHeldOnPress', () => {
  it('K1 a kept key answered 2 buckets ago, tail 2 buckets behind: held', () => {
    expect(keptCopyHeldOnPress({ tail: F - 2 * STEP, forming: F, step: STEP, answered: true, answeredAt: at(F - 2 * STEP + 5), unanswered: () => false })).toBe(true)
  })
  it('K2 a fresh answer: paints at once, even with a quiet tail', () => {
    expect(keptCopyHeldOnPress({ tail: F - 5 * STEP, forming: F, step: STEP, answered: true, answeredAt: at(F - STEP + 1), unanswered: () => true })).toBe(false)
    expect(keptCopyHeldOnPress({ tail: F - 5 * STEP, forming: F, step: STEP, answered: true, answeredAt: at(F + 10), unanswered: () => true })).toBe(false)
  })
  it('K3 a kept key whose tail reaches the forming bucket minus one: paints', () => {
    expect(keptCopyHeldOnPress({ tail: F - STEP, forming: F, step: STEP, answered: true, answeredAt: at(F - 10 * STEP), unanswered: () => true })).toBe(false)
    expect(keptCopyHeldOnPress({ tail: F, forming: F, step: STEP, answered: true, answeredAt: at(F - 10 * STEP), unanswered: () => true })).toBe(false)
  })
  it('K4 not answered: the unanswered rules decide', () => {
    expect(keptCopyHeldOnPress({ tail: F, forming: F, step: STEP, answered: false, answeredAt: null, unanswered: () => true })).toBe(true)
    expect(keptCopyHeldOnPress({ tail: F - 9 * STEP, forming: F, step: STEP, answered: false, answeredAt: null, unanswered: () => false })).toBe(false)
  })
  it('K5 answered, out of session: settled, paints', () => {
    expect(keptCopyHeldOnPress({ tail: F - 600 * STEP, forming: null, step: STEP, answered: true, answeredAt: at(F - 600 * STEP), unanswered: () => true })).toBe(false)
  })
})

describe('network.answeredAt', () => {
  const NOW = at(F) + 30_000
  let t = NOW
  beforeEach(() => { t = NOW })
  afterEach(() => { vi.restoreAllMocks() })

  it('N1 a successful tail answer sets it, an error never does; a later answer moves it and wakes the watchers', async () => {
    const key = keyOf({ sym: 'BCSF', tf: '1' })
    const registry = createRegistry({ ctx: () => ({ nowMs: t }) })
    registry.acquire(key)
    let fail = true
    const request = vi.fn(async () => {
      if (fail) throw Object.assign(new Error('boom'), { status: 500 })
      return { ticker: 'BCSF', tf: '1', bars: [{ t: F - STEP, o: 10, h: 10, l: 10, c: 10, v: 1 }] }
    })
    const net = createNetwork({ registry, request, now: () => t, isHidden: () => false, onVisible: () => () => {} })
    const settle = () => new Promise((r) => setTimeout(r, 20))
    const woke = []
    net.subscribeAnswered(key, () => woke.push(net.answeredAt(key)))
    net.start(key)                                   // a chart holds the key: its record lives
    try {
      await settle()
      expect(request).toHaveBeenCalled()
      expect(net.answered(key), 'an error answers this life').toBe(true)
      expect(net.answeredAt(key), 'an error is no proof of rows').toBe(null)
      fail = false
      t = NOW + 1000
      net.kick(key)
      await settle()
      expect(net.answeredAt(key)).toBe(NOW + 1000)
      t = NOW + 61_000
      net.kick(key)
      await settle()
      expect(net.answeredAt(key), 'a later answer moves it').toBe(NOW + 61_000)
      expect(woke.at(-1), 'and wakes the answered watchers with it').toBe(NOW + 61_000)
    } finally { net.stop(key) }
  })
})
