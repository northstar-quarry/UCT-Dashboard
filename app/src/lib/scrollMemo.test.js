import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { rememberScroll, flushScrollMemo, savedScroll, restoreScroll, TTL_MS, MAX_ENTRIES, __resetScrollMemo } from './scrollMemo'

const KEY = 'uct.scrollMemo.v1'
const T = 1_700_000_000_000
beforeEach(() => { localStorage.clear(); __resetScrollMemo() })
afterEach(() => { vi.restoreAllMocks() })

test('a remembered place survives a reload (storage), by its own history entry', () => {
  rememberScroll('k1', '/journal', 840, T)
  expect(localStorage.getItem(KEY)).toBeNull() // scrolling never writes storage
  flushScrollMemo()
  __resetScrollMemo() // a new document
  expect(savedScroll('k1', '/journal', { now: T + 1000 })).toBe(840)
})

test('a cold start (a new entry) gets the newest place recorded for the same path', () => {
  rememberScroll('old', '/breadth', 300, T)
  rememberScroll('new', '/breadth', 1200, T + 5000)
  rememberScroll('other', '/charts', 999, T + 6000)
  flushScrollMemo(); __resetScrollMemo()
  expect(savedScroll('fresh-key', '/breadth', { now: T + 10_000 })).toBe(1200)
  expect(savedScroll('fresh-key', '/breadth', { keyOnly: true, now: T + 10_000 })).toBe(0)
})

test('scrolled back to the top means the top: an older deeper number does not win', () => {
  rememberScroll('a', '/today', 900, T)
  rememberScroll('b', '/today', 0, T + 1000)
  expect(savedScroll('x', '/today', { now: T + 2000 })).toBe(0)
})

test('older than TTL_MS, or a different page under the same key, restores nothing', () => {
  rememberScroll('k', '/a', 500, T)
  expect(savedScroll('k', '/a', { now: T + TTL_MS + 1 })).toBe(0)
  expect(savedScroll('k', '/b', { now: T + 1 })).toBe(0)
})

test('storage keeps only the newest MAX_ENTRIES, and a broken or full storage never throws', () => {
  for (let i = 0; i < MAX_ENTRIES + 10; i++) rememberScroll(`k${i}`, '/p', i + 1, T + i)
  flushScrollMemo()
  expect(Object.keys(JSON.parse(localStorage.getItem(KEY)))).toHaveLength(MAX_ENTRIES)
  localStorage.setItem(KEY, '{not json'); __resetScrollMemo()
  expect(savedScroll('k1', '/p', { now: T })).toBe(0)
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError') })
  rememberScroll('z', '/p', 5, T)
  expect(() => flushScrollMemo()).not.toThrow()
})

test('restoreScroll retries while the page grows, and stops the moment the member touches', () => {
  let cb = null
  vi.stubGlobal('requestAnimationFrame', (f) => { cb = f; return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => { cb = null })
  const el = document.createElement('div')
  let max = 100 // the content is still short
  Object.defineProperty(el, 'scrollTop', { get() { return this._y || 0 }, set(v) { this._y = Math.min(v, max) }, configurable: true })
  restoreScroll(el, 700)
  expect(el.scrollTop).toBe(100)
  max = 1000; cb()
  expect(el.scrollTop).toBe(700)
  // a second restore, interrupted by the member's finger
  el._y = 0; max = 100
  restoreScroll(el, 900)
  el.dispatchEvent(new Event('touchstart'))
  max = 2000
  cb?.()
  expect(el.scrollTop).toBe(100)
  vi.unstubAllGlobals()
})
