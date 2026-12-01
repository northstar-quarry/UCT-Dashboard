// ⚡ (2026-12-01, the 9-chart flip) the bar-colour wrap keeps the caller's array as its raw payload and copies it only when
// update() writes (a full copy of every chart's candles sat in every press's task):
//   B1 (red first) setData keeps the very array it was handed: no copy
//   B2 an update() after it writes into a copy: the caller's (frozen, shared) array is never changed, and the raw payload
//      holds the update for a re-apply
import { describe, it, expect } from 'vitest'
import { wrapSeriesForBarColours, reapplyBarColours } from './barColours'

const fake = () => {
  const s = { got: [], upd: [] }
  s.setData = (d) => { s.got.push(d) }
  s.update = (b) => { s.upd.push(b) }
  return s
}
const rows = () => Object.freeze([1, 2, 3].map((t) => Object.freeze({ time: t, open: 1, high: 2, low: 0.5, close: 1.5 })))

describe('the bar-colour wrap copies its raw payload only on a write', () => {
  it('B1 (red first) setData keeps the very array it was handed', () => {
    const s = fake()
    wrapSeriesForBarColours(s, () => null)
    const d = rows()
    s.setData(d)
    expect(s.__uctBarRaw).toBe(d)
  })
  it('B2 an update writes into a copy: the caller array is unchanged and the raw payload holds the update', () => {
    const s = fake()
    wrapSeriesForBarColours(s, () => null)
    const d = rows()
    s.setData(d)
    const live = { time: 3, open: 1, high: 3, low: 0.5, close: 2.5 }
    expect(() => s.update(live)).not.toThrow()
    expect(d[2].close).toBe(1.5)
    expect(s.__uctBarRaw).not.toBe(d)
    expect(s.__uctBarRaw[2]).toBe(live)
    s.update({ time: 4, open: 2, high: 3, low: 1, close: 2 })
    expect(s.__uctBarRaw.length).toBe(4)
    expect(d.length).toBe(3)
    // a re-apply of a changed map hands the raw payload, updates included
    expect(reapplyBarColours(s, new Map(), new Map([['1', { color: '#fff' }]]))).toBe('setData')
    expect(s.got.at(-1).length).toBe(4)
  })
})
