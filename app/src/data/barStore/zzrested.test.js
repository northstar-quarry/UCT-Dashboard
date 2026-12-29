// REVIEW SCRATCH (never merged): S1, a row ahead the pointer rested on, whose held-back frames go when the pointer leaves
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as newPool from '../../lib/barsStreamManager'
import * as oldPool from '../../lib/zzold_barsStreamManager'
import * as fixPool from '../../lib/zzfix_barsStreamManager'
import { createBarStore as newStore } from './index'
import { createBarStore as oldStore } from './zzold_index'
import { createBarStore as fixStore } from './zzfix_index'
import { createPrefetch as newPf } from './prefetch'
import { createPrefetch as oldPf } from './zzold_prefetch'
import { createPrefetch as fixPf } from './zzfix_prefetch'
import { Stream, restedAhead, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))
const V = { new: { pool: newPool, createBarStore: newStore, createPrefetch: newPf }, old: { pool: oldPool, createBarStore: oldStore, createPrefetch: oldPf }, fix: { pool: fixPool, createBarStore: fixStore, createPrefetch: fixPf } }
const pools = [newPool, oldPool, fixPool]
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  Stream.lagOf = null; Stream.all = []; Stream.rtt = 100; Stream.first = 'newest'; Stream.am = 1200; globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  for (const p of pools) p._resetForTests()
})
afterEach(() => { for (const p of pools) p._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const out = {}
describe('S1 a row ahead of the arrow key the pointer rested on for a while', () => {
  for (const v of ['new', 'old', 'fix']) {
    for (const pointer of [true, false]) {
      it(`${v}: ${pointer ? 'rested on across a roll, then the arrow key' : 'control: the pointer elsewhere'}`, async () => {
        const g = await restedAhead(V[v], { roll: at(10, 5, 0), pointer })
        out[`${v}${pointer ? '' : ' control'}`] = g; fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/rested.json', JSON.stringify(out, null, 1))
        expect(g.before, 'NON-VACUITY: a whole copy, nothing traded in the running minute yet').toEqual({ rowsTo: '10:03', dev: null })
        expect(g.painted, 'the switch painted').toBeTruthy()
        expect({ missing: g.painted.missing, wrong: g.painted.wrong, lacks: g.painted.lacks, badFor: g.badFor }, JSON.stringify(g)).toEqual({ missing: [], wrong: [], lacks: [], badFor: 0 })
      })
    }
  }
})
