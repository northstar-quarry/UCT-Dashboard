// A chart's committed view date across a QUIET reload (lib/restoredView.js, lib/quietReload.js).
//
//   V1 capture: every registered chart's committed date; none / an invalid one is skipped; unregister drops it
//   V2 the round trip: the note a quiet reload writes, restored, gives each chart its date ONCE
//   V3 a chart that mounts BEFORE the lazy restore reads the note itself, and the restore does not hand it out again
//   V4 a member's own reload (no note) and a stale note restore nothing
//   V5 the note's key and age are the quiet reload's
import { describe, it, expect, beforeEach } from 'vitest'
import {
  registerViewDate, captureViewDates, takeRestoredViewDate, NOTE_KEY, NOTE_MAX_AGE_MS, __resetRestoredViewForTests,
} from './restoredView'
import { restoreAfterQuietReload, RESTORE_KEY, RESTORE_MAX_AGE_MS } from './quietReload'

function memStore(init = {}) {
  const m = new Map(Object.entries(init))
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)) }, removeItem: (k) => { m.delete(k) }, m }
}
const T = 1_800_000_000_000
const note = (views, at = T) => ({ [RESTORE_KEY]: JSON.stringify({ at, url: '/charts', target: 'x', scroll: null, warm: [], views }) })
const NOOP = { apply: () => {}, warm: () => {} }

beforeEach(() => { __resetRestoredViewForTests() })

describe('restoredView', () => {
  it('V1 capture: each registered chart\'s committed date; a chart at the present or an invalid date is skipped', () => {
    let a = { date: '2026-03-02', width: 120, fromView: true }
    const offA = registerViewDate('a', () => a)
    registerViewDate('b', () => null)                                  // at the present
    registerViewDate('c', () => ({ date: '3/2/2026', width: 120 }))   // not a committed date
    registerViewDate('d', () => { throw new Error('gone') })
    expect(captureViewDates()).toEqual({ a: { date: '2026-03-02', width: 120 } })
    a = { date: '2025-11-28', width: 60 }
    expect(captureViewDates()).toEqual({ a: { date: '2025-11-28', width: 60 } })   // read at capture time, not at register
    offA()
    expect(captureViewDates()).toEqual({})
  })

  it('V2 round trip: restored once per chart', () => {
    const store = memStore(note({ w1: { date: '2026-03-02', width: 120 }, w2: { date: '2024-01-05', width: 40 } }))
    expect(restoreAfterQuietReload({ store, now: T + 1000, loc: null, ...NOOP })).toBeTruthy()
    expect(store.m.has(RESTORE_KEY)).toBe(false)
    expect(takeRestoredViewDate('w1', { store, now: T + 2000 })).toEqual({ date: '2026-03-02', width: 120 })
    expect(takeRestoredViewDate('w1', { store, now: T + 2000 })).toBe(null)          // a remount starts at the present
    expect(takeRestoredViewDate('w2', { store, now: T + 2000 })).toEqual({ date: '2024-01-05', width: 40 })
    expect(takeRestoredViewDate('w3', { store, now: T + 2000 })).toBe(null)
  })

  it('V3 a chart mounted before the restore reads the note itself; the restore then hands nothing out twice', () => {
    const store = memStore(note({ w1: { date: '2026-03-02', width: 120 } }))
    expect(takeRestoredViewDate('w1', { store, now: T + 500 })).toEqual({ date: '2026-03-02', width: 120 })
    restoreAfterQuietReload({ store, now: T + 1000, loc: null, ...NOOP })
    expect(takeRestoredViewDate('w1', { store, now: T + 2000 })).toBe(null)
  })

  it('V4 no note (the member\'s own reload) or a stale note: nothing', () => {
    expect(takeRestoredViewDate('w1', { store: memStore(), now: T })).toBe(null)
    __resetRestoredViewForTests()
    const stale = memStore(note({ w1: { date: '2026-03-02', width: 120 } }))
    expect(takeRestoredViewDate('w1', { store: stale, now: T + RESTORE_MAX_AGE_MS + 1 })).toBe(null)
    __resetRestoredViewForTests()
    expect(restoreAfterQuietReload({ store: stale, now: T + RESTORE_MAX_AGE_MS + 1, loc: null, ...NOOP })).toBe(null)
    expect(takeRestoredViewDate('w1', { store: memStore(), now: T })).toBe(null)
  })

  it('V5 the note key and age are the quiet reload\'s own', () => {
    expect(NOTE_KEY).toBe(RESTORE_KEY)
    expect(NOTE_MAX_AGE_MS).toBe(RESTORE_MAX_AGE_MS)
  })
})
