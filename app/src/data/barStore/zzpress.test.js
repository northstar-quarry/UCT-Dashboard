// REVIEW SCRATCH (never merged): the press after a roll that fell between the tail's answer and the early stream's subscription
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'
import { __resetLiveSoonForTests } from './liveSoonSwitch'
import * as newPool from '../../lib/barsStreamManager'
import * as oldPool from '../../lib/zzold_barsStreamManager'
import { createBarStore as newStore } from './index'
import { createBarStore as oldStore } from './zzold_index'
import { createPrefetch as newPf } from './prefetch'
import { createPrefetch as oldPf } from './zzold_prefetch'
import { Stream, press, arrow, at } from './zzpress.shared'
vi.mock('../../hooks/useTickerMeta', () => ({ prefetchTickerMeta: () => {} }))

const V = { new: { pool: newPool, createBarStore: newStore, createPrefetch: newPf }, old: { pool: oldPool, createBarStore: oldStore, createPrefetch: oldPf } }
let db
beforeAll(() => { db = installFakeIndexedDB() })
beforeEach(() => {
  db._clear(); vi.useFakeTimers()
  localStorage.setItem('barspack.version', 'test'); localStorage.removeItem('uct.liveSoon'); __resetLiveSoonForTests()
  Stream.all = []; Stream.rtt = 100; Stream.first = 'newest'; Stream.am = 700; globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  newPool._resetForTests(); oldPool._resetForTests()
})
afterEach(() => { newPool._resetForTests(); oldPool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const out = {}
const save = () => { fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/press.json', JSON.stringify(out, null, 1)) }

describe('P1 a roll between the tail\'s answer and the stream\'s first frame', () => {
  const R = at(10, 5, 0)
  const CASES = {
    'the fourth row rested on in two seconds': { ask: 250, sweep: [1200, 900, 600], press: 1300 },
    'a stream that takes 600 ms to connect': { ask: 300, rtt: 600, press: 700 },
    'control: connected before the roll': { ask: 400, press: 700 },
  }
  for (const [n, o] of Object.entries(CASES)) {
    for (const v of ['new', 'old']) {
      it(`${v}: ${n}`, async () => {
        const g = await press(V[v], { roll: R, ...o })
        out[`${v}: ${n}`] = g; save()
        expect(g.painted, 'the switch painted').toBeTruthy()
        expect({ wrong: g.painted.wrong, missing: g.painted.missing, wrongFor: g.wrongFor }, JSON.stringify(g)).toEqual({ wrong: [], missing: [], wrongFor: 0 })
      })
    }
  }
})

describe('P2 the same roll for a row ahead of an arrow key (the path that exists since 11-25)', () => {
  const R = at(10, 5, 0)
  for (const v of ['new', 'old']) {
    for (const [n, o, am] of [['pressed before the vendor\'s minute bar', { ask: 300, press: 500 }, 900], ['connected after it', { ask: 200, press: 800 }, 150]]) {
      it(`${v}: ${n}`, async () => {
        Stream.am = am
        const g = await arrow(V[v], { roll: R, ...o })
        out[`arrow ${v}: ${n}`] = g; save()
        expect(g.painted, 'the switch painted').toBeTruthy()
        expect({ wrong: g.painted.wrong, wrongFor: g.wrongFor }, JSON.stringify(g)).toEqual({ wrong: [], wrongFor: 0 })
      })
    }
  }
})
