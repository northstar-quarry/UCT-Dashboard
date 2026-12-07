// Restore points (Settings > Privacy & data, owner's pick B, 2026-12-06): automatic snapshots of the member's
// preferences kept on this device, newest first, at most one a day plus one before every import.
import { describe, it, expect } from 'vitest'
import { pointsKey, readPoints, addPoint, MAX_POINTS, DAY_MS } from './restorePoints'

function mem() {
  const m = new Map()
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }
}

describe('restore points', () => {
  it('are kept per member', () => {
    expect(pointsKey('u1')).not.toBe(pointsKey('u2'))
    expect(pointsKey(null)).toBe(null)
  })
  it('a daily point is added once a day; a forced point always', () => {
    const s = mem()
    expect(addPoint(s, 'u1', { a: '1' }, { now: 1000 })).toBe(true)
    expect(addPoint(s, 'u1', { a: '2' }, { now: 1000 + DAY_MS - 1 })).toBe(false)
    expect(addPoint(s, 'u1', { a: '3' }, { now: 1000 + DAY_MS })).toBe(true)
    expect(addPoint(s, 'u1', { a: '4' }, { now: 1000 + DAY_MS + 5, force: true, label: 'Before import' })).toBe(true)
    const pts = readPoints(s, 'u1')
    expect(pts.map((p) => p.prefs.a)).toEqual(['4', '3', '1'])
    expect(pts[0].label).toBe('Before import')
  })
  it('identical settings are not stored twice in a row', () => {
    const s = mem()
    addPoint(s, 'u1', { a: '1' }, { now: 0 })
    expect(addPoint(s, 'u1', { a: '1' }, { now: DAY_MS * 3 })).toBe(false)
  })
  it(`keeps only the newest ${MAX_POINTS}`, () => {
    const s = mem()
    for (let i = 0; i < MAX_POINTS + 3; i++) addPoint(s, 'u1', { a: String(i) }, { now: i * DAY_MS })
    const pts = readPoints(s, 'u1')
    expect(pts.length).toBe(MAX_POINTS)
    expect(pts[0].prefs.a).toBe(String(MAX_POINTS + 2))
  })
  it('empty settings, no member, or broken storage store nothing and read as none', () => {
    const s = mem()
    expect(addPoint(s, 'u1', {}, { now: 0 })).toBe(false)
    expect(addPoint(s, null, { a: '1' }, { now: 0 })).toBe(false)
    s.setItem(pointsKey('u1'), '{not json')
    expect(readPoints(s, 'u1')).toEqual([])
    const broken = { getItem: () => { throw new Error('x') }, setItem: () => { throw new Error('x') } }
    expect(readPoints(broken, 'u1')).toEqual([])
    expect(addPoint(broken, 'u1', { a: '1' }, { now: 0 })).toBe(false)
  })
})
