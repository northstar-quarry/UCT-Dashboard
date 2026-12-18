// (2026-12-19, utils/typingBurst) A SUPERSEDED TYPED NAME'S DEVICE COPY IS NOT APPLIED (persist `_deviceHit`):
//   PB1 during a burst, the copy of a name told earlier that the text no longer starts, for a key no chart shows, builds no entry
//   PB2 applied as before: the text can become it, a chart shows the key, a name never told, or no burst
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'
import { noteTypingText, noteTypingName, endTypingBurst, typingBurstStats, __resetTypingBurstForTests } from '../../utils/typingBurst'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
beforeAll(() => { installFakeIndexedDB() })
beforeEach(() => { __resetTypingBurstForTests({ afterPaint: (fn) => fn() }) })
afterEach(() => { endTypingBurst(); __resetTypingBurstForTests() })

const rows = [570, 575, 580].map((m) => ({ t: etUnix('2026-11-10', m), o: 50, h: 51, l: 49, c: 50, v: 1 }))
const world = () => {
  const registry = createRegistry()
  const hit = { n: rows.length, rows, through: rows[2].t + 300, savedAt: 1, formingT: null, wholeFrom: null, historyRev: null }
  const device = { peek: () => null, read: async () => hit }
  const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
  return { registry, persist: createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0 }) }
}
const typeGld = () => { noteTypingText('g'); noteTypingText('gl'); noteTypingName('GL'); noteTypingName('GLW'); noteTypingText('gld') }

describe('a superseded typed name\'s device copy', () => {
  it('PB1 builds no entry during the burst (counted)', async () => {
    const w = world()
    typeGld()
    const K = keyOf({ sym: 'GL', tf: '5' })
    expect(await w.persist.refreshDevice(K, { urgent: true })).toBe(false)
    expect(w.registry.peek(K)?.bars?.length || 0).toBe(0)
    expect(typingBurstStats().cur.skippedCopies).toBe(1)
  })
  it('PB2 applied as before: the text can become it, a chart shows the key, a name never told, no burst', async () => {
    for (const [label, sym, setup] of [
      ['typed', 'GLD', () => {}],
      ['never told', 'MSFT', () => {}],
      ['a chart shows it', 'GLW', (w, K) => { w.registry.acquire(K) }],
      ['no burst', 'GL', () => { endTypingBurst() }],
    ]) {
      const w = world()
      typeGld()
      const K = keyOf({ sym, tf: '5' })
      setup(w, K)
      await w.persist.refreshDevice(K, { urgent: true })
      expect(w.registry.peek(K)?.source, label).toBe('device')
      endTypingBurst()
    }
  })
})
