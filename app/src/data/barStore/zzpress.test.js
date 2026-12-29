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
  Stream.lagOf = null; Stream.all = []; Stream.rtt = 100; Stream.first = 'newest'; Stream.am = 700; globalThis.EventSource = Stream
  vi.stubGlobal('requestAnimationFrame', (cb) => setTimeout(() => cb(0), 16)); vi.stubGlobal('cancelAnimationFrame', (id) => clearTimeout(id))
  newPool._resetForTests(); oldPool._resetForTests()
})
afterEach(() => { newPool._resetForTests(); oldPool._resetForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.removeItem('barspack.version'); __resetLiveSoonForTests() })
const out = {}
const save = () => { fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync('../remote-out/press.json', JSON.stringify(out, null, 1)) }

describe('P1 a roll between the tail\'s answer and the stream\'s first frame', () => {
  const R = at(10, 5, 0)
  // (`am`: when the vendor's own minute bar comes, ms after the roll. Until then nothing corrects the candle but an answer.)
  const CASES = {
    'A told 150 ms before the roll, 250 ms to connect; pressed at +600, the minute bar at +1200': { ask: 150, lat: 50, rtt: 250, press: 600, am: 1200 },
    'B the fourth row rested on in two seconds; pressed at +1000, the minute bar at +1500': { ask: 250, sweep: [1200, 900, 600], press: 1000, am: 1500 },
    'C the fourth row; the minute bar came (+400) before its stream': { ask: 250, sweep: [1200, 900, 600], press: 1000, am: 400 },
    'D as A, a typed name': { ask: 150, lat: 50, rtt: 250, press: 600, am: 1200, lane: 'typed' },
    'E pressed 100 ms before the roll, the stream opens after it': { ask: 400, lat: 50, rtt: 500, press: -100, am: 1200 },
    'F as A, a slow answer (600 ms) at the press': { ask: 700, lat: 600, rtt: 800, press: 400, am: 1200 },
    'control: connected before the roll': { ask: 400, press: 600, am: 1200 },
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
    for (const [n, o, am] of [['told 150 ms before the roll, its stream opens after it, pressed at +500, the minute bar at +1200', { ask: 150, lat: 50, rtt: 300, press: 500 }, 1200], ['control: connected before the roll', { ask: 300, press: 500 }, 1200]]) {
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

describe('P3 rested on around the roll, pressed much later in the same minute: is the copy still spoiled?', () => {
  const R = at(10, 5, 0)
  const CASES = {
    'the minute bar (+400) came before its stream (+650); pressed 20 s after the roll': { ask: 250, sweep: [1200, 900, 600], press: 20_000, am: 400 },
    'the same, pressed 45 s after the roll, a slow answer (600 ms)': { ask: 700, lat: 600, sweep: [1200, 900, 600], press: 45_000, am: 400 },
    'the minute bar came on the early stream (+1200); pressed 20 s after the roll': { ask: 150, lat: 50, rtt: 250, press: 20_000, am: 1200 },
  }
  for (const [n, o] of Object.entries(CASES)) {
    for (const v of ['new', 'old']) {
      it(`${v}: ${n}`, async () => {
        const g = await press(V[v], { roll: R, ...o })
        out[`late ${v}: ${n}`] = g; save()
        expect({ wrong: g.painted.wrong, wrongFor: g.wrongFor }, JSON.stringify(g)).toEqual({ wrong: [], wrongFor: 0 })
      })
    }
  }
})
