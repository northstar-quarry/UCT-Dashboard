/**
 * THE BAR-COLOUR DELTA, DECIDED WITHOUT LISTING EVERY CHANGED KEY (2026-12-04, owner's board profile).
 *
 * A full switch to another symbol changes almost every `barcolor` key; `reapplyBarColours` built the whole Set of
 * changed keys (`changedBarKeys`, ~3 ms a press on the owner's board) only to read its size and one membership.
 *   D1 barColoursDelta answers exactly what the Set-based rule answered, over thousands of random map pairs (keys
 *      shared, missing, recoloured; the newest key changed alone, with others, or not at all; null maps)
 *   D2 reapplyBarColours writes exactly what the Set-based rule wrote (none / one update / one setData)
 *   D3 two maps of 5,000 keys that differ everywhere are settled after at most two keys (red before the change)
 */
import { describe, it, expect } from 'vitest'
import { barColoursDelta, changedBarKeys, reapplyBarColours, wrapSeriesForBarColours } from './barColours'

// The rule as it was (9f4eac781e): the Set of changed keys, then size and membership.
function refDelta(prev, next, lastKey) {
  const changed = changedBarKeys(prev, next)
  if (!changed.size) return 'none'
  if (changed.size === 1 && lastKey !== null && changed.has(lastKey)) return 'last'
  return 'many'
}

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32) }

function randomPair(r) {
  const n = Math.floor(r() * 8)
  const colours = ['#f00', '#0f0', '#00f']
  const a = new Map()
  for (let i = 0; i < n; i++) if (r() < 0.7) a.set(String(i), colours[Math.floor(r() * 3)])
  const b = new Map(a)
  const edits = Math.floor(r() * 3)
  for (let e = 0; e < edits; e++) {
    const k = String(Math.floor(r() * (n + 1)))
    const x = r()
    if (x < 0.33) b.delete(k)
    else b.set(k, colours[Math.floor(r() * 3)])
  }
  return [r() < 0.1 ? null : a, r() < 0.1 ? null : b, n]
}

describe('the bar-colour delta', () => {
  it('D1 answers what the Set-based rule answered', () => {
    const r = rng(7)
    let seen = { none: 0, last: 0, many: 0 }
    for (let i = 0; i < 20000; i++) {
      const [a, b, n] = randomPair(r)
      const lastKey = r() < 0.05 ? null : String(Math.max(0, n - 1 - Math.floor(r() * 2)))
      const got = barColoursDelta(a, b, lastKey), want = refDelta(a, b, lastKey)
      if (got !== want) expect([i, a && [...a], b && [...b], lastKey, got]).toEqual([i, a && [...a], b && [...b], lastKey, want])
      seen[got] += 1
    }
    // the fixture reaches every answer (a generator that only made one kind could not tell the two rules apart)
    expect(seen.none).toBeGreaterThan(100)
    expect(seen.last).toBeGreaterThan(100)
    expect(seen.many).toBeGreaterThan(100)
  })

  it('D2 reapplyBarColours writes what it wrote', () => {
    const r = rng(11)
    for (let i = 0; i < 3000; i++) {
      const [a, b, n] = randomPair(r)
      const bars = []
      for (let t = 0; t < Math.max(1, n); t++) bars.push({ time: t, open: 1, high: 2, low: 0, close: 1 })
      const writes = []
      const s = { setData: (d) => writes.push(['setData', d.length]), update: (x) => writes.push(['update', x.time]) }
      wrapSeriesForBarColours(s, () => b)
      s.setData(bars)
      writes.length = 0
      const got = reapplyBarColours(s, a, b)
      const want = refDelta(a, b, String(bars[bars.length - 1].time))
      expect(got).toBe(want === 'none' ? 'none' : want === 'last' ? 'update' : 'setData')
      expect(writes).toEqual(want === 'none' ? [] : want === 'last' ? [['update', bars.length - 1]] : [['setData', bars.length]])
    }
  })

  it('D3 two maps that differ everywhere are settled after at most two keys', () => {
    class CountingMap extends Map {
      constructor(e) { super(e); this.reads = 0 }
      *[Symbol.iterator]() { for (const x of super.entries()) { this.reads += 1; yield x } }
      get(k) { this.reads += 1; return super.get(k) }
    }
    const a = new CountingMap(), b = new CountingMap()
    for (let i = 0; i < 5000; i++) { a.set(String(i), '#f00'); b.set(String(i + 100000), '#0f0') }
    a.reads = 0; b.reads = 0
    expect(barColoursDelta(a, b, '4999')).toBe('many')
    expect(a.reads + b.reads).toBeLessThanOrEqual(4)
  })
})
