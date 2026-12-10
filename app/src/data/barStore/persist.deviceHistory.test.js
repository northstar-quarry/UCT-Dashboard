// (2026-12-10) A DEVICE COPY THAT NAMES ITS HISTORY (deviceStore/source.js `historyRev`: a W / M copy's bars were proven at
// that history_rev): the entry it seeds holds it, so the first answer of another history replaces it (reducer histRose).
// A copy that names none holds none, as before.
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { createRegistry } from './registry'
import { createPersist } from './persist'
import { keyOf } from './types'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { etUnix } from './__fixtures__/seededSeries'

vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
beforeAll(() => { installFakeIndexedDB() })

const K = keyOf({ sym: 'AAA', tf: '5' })
const rows = [570, 575, 580].map((m) => ({ t: etUnix('2026-11-10', m), o: 50, h: 51, l: 49, c: 50, v: 1 }))

describe('a device copy\'s history', () => {
  for (const [label, historyRev, want] of [['named', 1796322044598, 1796322044598], ['null', null, null], ['not a number', '5', null]]) {
    it(`${label}: ${want}`, async () => {
      const registry = createRegistry()
      const hit = { n: rows.length, rows, through: rows[2].t + 300, savedAt: 1, formingT: null, wholeFrom: null, historyRev }
      const device = { peek: () => hit, read: async () => hit }
      const io = { memPeekEntry: () => null, memPutMonotonic: () => {}, idbGet: async () => null, idbGetHistoryEntry: async () => null, idbPutMonotonic: async () => null, idbPutHistory: async () => null }
      const persist = createPersist({ registry, io, device, idle: (fn) => fn(), lastInput: () => 0 })
      await persist.refreshDevice(K, { urgent: true })
      expect([registry.peek(K).source, registry.peek(K).historyRev]).toEqual(['device', want])
    })
  }
})
