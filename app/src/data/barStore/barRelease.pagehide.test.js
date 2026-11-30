// ⚡ THE DOCUMENT'S BARS ARE LET GO ON ITS WAY OUT (2026-11-29, the repeat visit's 812 ms CommitNavigation; lib/barBudget.js
// releaseAllBars / installBarReleaseOnPagehide).
//   P1 a pagehide that is NOT persisted drops every cache's bars: the registry, the adapter's copies, the mem cache and the
//      derived rows all hold 0 (barsHeld), from a page that held some in each
//   P2 a PERSISTED pagehide (the back/forward cache) keeps everything: that page comes back as it was
//   P3 the app store's own pagehide flush runs FIRST and still sees the registry it writes from
//   P4 the registry's releaseAll: no entry, no bars; a key re-created after it is a NEW life (another generation), so an
//      answer in flight for the old entry cannot land on it
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRegistry } from './registry'
import { getBarStore, _resetBarStoreForTests } from './index'
import { keyOf } from './types'
import { legacyBars } from './adapter'
import { barsHeld, releaseAllBars } from '../../lib/barBudget'
import { memPut } from '../../utils/barsMemCache'
import { installFakeIndexedDB } from './testing/fakeIndexedDB'

const T0 = Date.UTC(2026, 10, 10, 14, 30) / 1000
const rows = (n, step = 60) => Array.from({ length: n }, (_, i) => ({ t: T0 + i * step, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }))
const pagehide = (persisted) => { const e = new Event('pagehide'); Object.defineProperty(e, 'persisted', { value: persisted }); window.dispatchEvent(e) }

let restoreIdb
beforeAll(() => { restoreIdb = installFakeIndexedDB?.() })
afterAll(() => { _resetBarStoreForTests(); if (typeof restoreIdb === 'function') restoreIdb() })

// a page holding bars in every cache: the app store's registry (a hydrated key), the adapter's copy of it, the mem cache
function fillPage() {
  const store = getBarStore()
  const key = keyOf({ sym: 'AAA', tf: '1' })
  memPut('AAA', '1', rows(500))
  store.registry.dispatch(key, { type: 'rest-full', payload: { bars: rows(500) } })
  const snap = store.registry.peek(key)
  try { legacyBars(snap, '1') } catch { /* the adapter's copy is best-effort here */ }
  return { store, key }
}

describe('the bars are released on a pagehide that is not persisted', () => {
  it('P2 a persisted pagehide keeps every cache', () => {
    fillPage()
    const before = barsHeld()
    expect(before.byCache.mem?.bars, 'NON-VACUITY: the mem cache holds bars').toBeGreaterThan(0)
    expect(before.byCache.registry?.bars, 'NON-VACUITY: the registry holds bars').toBeGreaterThan(0)
    pagehide(true)
    expect(barsHeld().total).toBe(before.total)
  })
  it('P1 + P3 a pagehide that is not persisted drops them all, after the store\'s flush ran on the full registry', () => {
    const { store } = fillPage()
    const held = barsHeld()
    expect(held.total, 'NON-VACUITY').toBeGreaterThan(0)
    let keysAtFlush = null
    const flush = store.flush
    store.flush = () => { keysAtFlush = store.registry.stats().keys; return Promise.resolve() }
    try { pagehide(false) } finally { store.flush = flush }
    expect(keysAtFlush, 'the flush ran after the release (or not at all)').toBeGreaterThan(0)
    const after = barsHeld()
    for (const [name, c] of Object.entries(after.byCache)) expect(c.bars, `${name} still holds bars`).toBe(0)
    expect(after.total).toBe(0)
  })
  it('releaseAllBars names every cache that holds bars on this page', () => {
    expect(releaseAllBars().sort()).toEqual(expect.arrayContaining(['adapter', 'mem', 'registry']))
  })
})

describe('P4 the registry releases everything at once', () => {
  it('no entry and no bars; a re-created key is a new life', () => {
    const reg = createRegistry()
    const k = keyOf({ sym: 'BBB', tf: '5' })
    reg.acquire(k)
    reg.dispatch(k, { type: 'rest-full', payload: { bars: rows(200, 300) } })
    const gen = reg.getSnapshot(k).gen
    expect(reg.stats().bars, 'NON-VACUITY').toBeGreaterThan(0)
    reg.releaseAll()
    expect(reg.stats()).toMatchObject({ keys: 0, bars: 0 })
    expect(reg.getSnapshot(k).gen).not.toBe(gen)
  })
})
