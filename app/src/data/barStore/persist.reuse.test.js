// ⛔⚡ (2026-11-30, the ~1 s IdleRequestCallback: run 46475881069 aligned to LoAF) the persist encode keeps NO map keyed by
// store rows: `_cacheRowOf`'s WeakMap memo was 946-1097 ms of self time inside one idle write. Each key's last encode is
// reused BY POSITION instead.
//   R1 persist.js declares no WeakMap (outside comments)
//   R2 a re-encode reuses exactly the unchanged rows (the same cache row objects, no fingerprint again): unchanged, one
//      appended, older rows prepended, one row changed (a new object at the same time: rebuilt, its new values written)
//   R3 a 30,000-row key: the first encode costs microseconds a row; the second (one appended row) a few milliseconds
//   R4 the memo is bounded (keys and rows)
//   R5 (2026-12-02) the memo never keeps the STORE's array alive: once the store lets a key's bars go (its LRU), a
//      collection frees them; the key's next encode finds nothing to reuse, drops the dead entry and rebuilds
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import v8 from 'node:v8'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  toCacheRows, encodeMeta, encodeForPersist, __rowHashStats, __resetEncodeMemoForTests, __encodeMemoSize,
  ENC_ROWS_MAX,
} from './persist'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const T0 = 1_700_000_040
const row = (i, k = 0) => Object.freeze({ t: T0 + i * 60, o: 10 + i + k, h: 12 + i + k, l: 9 + i + k, c: 11 + i + k, v: 100 + i, src: 'rest' })
const snapOf = (key, bars) => ({
  key, tf: '1', bars,
  sealedSpans: [[bars[0].t, bars[bars.length - 1].t + 60]], completeThrough: bars[bars.length - 1].t + 60,
})
const series = (from, to) => Array.from({ length: to - from }, (_, j) => row(from + j))

beforeEach(() => { __resetEncodeMemoForTests() })

describe('the persist encode reuses by position, never through a map keyed by rows', () => {
  it('R1 persist.js declares no WeakMap', () => {
    const src = fs.readFileSync(path.join(HERE, 'persist.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(src).not.toMatch(/new\s+WeakMap\b/)
  })

  it('R2 a re-encode reuses exactly the unchanged rows', () => {
    const bars = series(100, 1100)
    const s1 = snapOf('R2|1', bars)
    expect(encodeMeta(s1).sealed.t.length, 'NON-VACUITY: sealed rows').toBeGreaterThan(900)
    __resetEncodeMemoForTests()
    const first = toCacheRows(s1)
    // unchanged: every row the same object, nothing hashed
    let before = __rowHashStats.computed
    const again = toCacheRows(snapOf('R2|1', bars))
    expect(again.every((r, i) => r === first[i])).toBe(true)
    const meta = encodeMeta(snapOf('R2|1', bars))
    expect(__rowHashStats.computed - before).toBe(0)
    expect(meta.sealed.t.length).toBeGreaterThan(900)
    // one appended
    const plus = [...bars, row(1100)]
    before = __rowHashStats.computed
    const appended = toCacheRows(snapOf('R2|1', plus))
    expect(appended.slice(0, 1000).every((r, i) => r === first[i])).toBe(true)
    expect(appended[1000]).toEqual({ t: plus[1000].t, o: plus[1000].o, h: plus[1000].h, l: plus[1000].l, c: plus[1000].c, v: plus[1000].v })
    expect(__rowHashStats.computed - before).toBeLessThanOrEqual(1)
    // older rows prepended: the old rows are found at their new positions
    const deeper = [...series(50, 100), ...plus]
    const pre = toCacheRows(snapOf('R2|1', deeper))
    expect(pre.slice(50).every((r, i) => r === appended[i])).toBe(true)
    // one row changed (a new object at the same time): rebuilt, with its new values
    const changed = deeper.slice()
    changed[500] = row(500, 7)
    const ch = toCacheRows(snapOf('R2|1', changed))
    expect(ch[500]).not.toBe(pre[500])
    expect(ch[500].o).toBe(changed[500].o)
    expect(ch.every((r, i) => i === 500 || r === pre[i])).toBe(true)
  })

  it('R3 a 30,000-row key: microseconds a row first, a few milliseconds on the next write', async () => {
    const bars = series(0, 30_000)
    const t0 = performance.now()
    const a = await encodeForPersist(snapOf('R3|1', bars), { yieldFn: () => Promise.resolve() })
    const first = performance.now() - t0
    const t1 = performance.now()
    const b = await encodeForPersist(snapOf('R3|1', [...bars, row(30_000)]), { yieldFn: () => Promise.resolve() })
    const second = performance.now() - t1
    expect(a.rows.length).toBe(30_000)
    expect(b.rows.length).toBe(30_001)
    // generous for a loaded machine; the freeze this guards was ~4 ms A ROW (two minutes for this key)
    expect(first / 30_000 * 1000, 'microseconds per row, first encode').toBeLessThan(50)
    expect(second, 'ms, the re-encode with one appended row').toBeLessThan(60)
  })

  it('R4 the memo is bounded', () => {
    for (let k = 0; k < 20; k++) toCacheRows(snapOf(`R4-${k}|1`, series(0, Math.ceil(ENC_ROWS_MAX / 8))))
    expect(__encodeMemoSize()).toBeLessThanOrEqual(8)
    expect(__encodeMemoSize()).toBeGreaterThan(0)
  })

  it('R5 the memo never keeps the store\'s array alive (the store\'s LRU still bounds memory)', async () => {
    const gcNow = (() => { try { v8.setFlagsFromString('--expose-gc'); return vm.runInNewContext('gc') } catch { return null } })()
    expect(typeof gcNow, 'a real collection is available').toBe('function')
    const tick = () => new Promise((r) => setTimeout(r, 10))
    let bars = series(0, 5000)
    const ref = new globalThis.WeakRef(bars)
    toCacheRows(snapOf('R5|1', bars))
    expect(__encodeMemoSize(), 'NON-VACUITY: the encode was kept').toBe(1)
    bars = null   // the store let the key go
    await tick()  // (a WeakRef made in this job keeps its target until the job ends)
    for (let g = 0; g < 4; g++) { gcNow(); await tick() }
    expect(ref.deref(), "the encode memo kept the store's evicted array alive").toBeUndefined()
    // the key comes back (a fresh array from the server): nothing stale is reused, every row is rebuilt and hashed
    const again = series(0, 5000)
    __rowHashStats.computed = 0
    const rows = toCacheRows(snapOf('R5|1', again))
    expect(rows).toHaveLength(5000)
    expect(rows[4999].t).toBe(again[4999].t)
    expect(__rowHashStats.computed, 'every sealed row hashed again').toBeGreaterThan(4000)
    expect(__encodeMemoSize()).toBe(1)
  })
})
