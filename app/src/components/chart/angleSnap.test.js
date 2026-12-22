import { describe, it, expect } from 'vitest'
import { snapAngle45, ANGLE_SNAP_TOOLS, readAngleSnap, saveAngleSnap } from './angleSnap'

const angle = (ax, ay, p) => Math.round((Math.atan2(p.y - ay, p.x - ax) * 180) / Math.PI)

describe('snapAngle45', () => {
  it('a nearly flat drag becomes exactly horizontal, keeping its reach', () => {
    const p = snapAngle45(100, 100, 300, 112)
    expect(p.y).toBe(100)
    expect(p.x).toBe(300)
  })
  it('a nearly vertical drag becomes exactly vertical', () => {
    const p = snapAngle45(100, 100, 108, 20)
    expect(p.x).toBe(100)
    expect(angle(100, 100, p)).toBe(-90)
  })
  it('a rough diagonal becomes exactly 45° (up and right on screen)', () => {
    const p = snapAngle45(0, 0, 100, -80)
    expect(Math.abs(p.x)).toBeCloseTo(Math.abs(p.y), 9)
    expect(angle(0, 0, p)).toBe(-45)
  })
  it('every quadrant snaps to a multiple of 45°', () => {
    for (const [bx, by] of [[-90, 70], [-50, -60], [70, 90], [-100, 5]]) {
      expect(Math.abs(angle(0, 0, snapAngle45(0, 0, bx, by)) % 45)).toBe(0)
    }
  })
  it('the same point stays put', () => {
    expect(snapAngle45(5, 5, 5, 5)).toMatchObject({ x: 5, y: 5 })
  })
  it('only the line tools snap, and the toggle persists on the device', () => {
    expect([...ANGLE_SNAP_TOOLS].sort()).toEqual(['arrow', 'extended', 'ray', 'trendline'])
    const m = new Map(); const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }
    expect(readAngleSnap(st)).toBe(false)
    saveAngleSnap(true, st)
    expect(readAngleSnap(st)).toBe(true)
  })
})
