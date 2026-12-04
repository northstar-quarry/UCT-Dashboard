import { describe, it, expect } from 'vitest'
import { releaseVelocity, inertiaStep, MIN_THROW, MAX_SPEED } from './panInertia'

describe('panInertia', () => {
  it('a fast stroke released while moving throws in its direction', () => {
    const s = [{ x: 0, t: 0 }, { x: 40, t: 20 }, { x: 80, t: 40 }]
    expect(releaseVelocity(s, 45)).toBeCloseTo(2, 5)
    expect(releaseVelocity(s.map(p => ({ ...p, x: -p.x })), 45)).toBeCloseTo(-2, 5)
  })
  it('no throw after a pause, a slow drag, or a single sample', () => {
    expect(releaseVelocity([{ x: 0, t: 0 }, { x: 80, t: 40 }], 200)).toBe(0)
    expect(releaseVelocity([{ x: 0, t: 0 }, { x: MIN_THROW * 10, t: 40 }], 45)).toBe(0)
    expect(releaseVelocity([{ x: 0, t: 0 }], 5)).toBe(0)
  })
  it('a flick is capped', () => {
    expect(releaseVelocity([{ x: 0, t: 0 }, { x: 1000, t: 10 }], 12)).toBe(MAX_SPEED)
  })
  it('dragging right moves the window to earlier dates and keeps its width', () => {
    const r = inertiaStep({ zoom: { start: 50, end: 80 }, v: 1, pxPerPct: 10 }, 16)
    expect(r.zoom.start).toBeCloseTo(48.4)
    expect(r.zoom.end - r.zoom.start).toBeCloseTo(30)
    expect(r.v).toBeLessThan(1)
    expect(r.done).toBe(false)
  })
  it('stops at either edge without squashing the window', () => {
    const a = inertiaStep({ zoom: { start: 1, end: 31 }, v: 3, pxPerPct: 1 }, 16)
    expect(a.zoom).toEqual({ start: 0, end: 30 })
    expect(a.done).toBe(true)
    const b = inertiaStep({ zoom: { start: 69, end: 99 }, v: -3, pxPerPct: 1 }, 16)
    expect(b.zoom).toEqual({ start: 70, end: 100 })
    expect(b.done).toBe(true)
  })
  it('decays to a stop', () => {
    let st = { zoom: { start: 40, end: 60 }, v: 2, pxPerPct: 20 }
    let frames = 0
    for (; frames < 500; frames++) { const r = inertiaStep(st, 16); st = { ...st, ...r }; if (r.done) break }
    expect(frames).toBeLessThan(80)
  })
})

describe('smooth wheel zoom', () => {
  it('zooms around the cursor: the point under it stays put, and out undoes in', async () => {
    const { wheelTarget } = await import('./panInertia')
    const z0 = { start: 40, end: 80 }
    const zin = wheelTarget(z0, { deltaY: -100, anchor: 0.25 })
    expect(zin.end - zin.start).toBeLessThan(40)
    const at = z => z.start + (z.end - z.start) * 0.25
    expect(at(zin)).toBeCloseTo(at(z0), 6)
    const back = wheelTarget(zin, { deltaY: 100, anchor: 0.25 })
    expect(back.start).toBeCloseTo(40, 6)
    expect(back.end).toBeCloseTo(80, 6)
  })
  it('never zooms past the minimum span or outside the history', async () => {
    const { wheelTarget } = await import('./panInertia')
    let z = { start: 50, end: 51 }
    for (let i = 0; i < 20; i++) z = wheelTarget(z, { deltaY: -500, anchor: 0.5, minSpan: 0.8 })
    expect(z.end - z.start).toBeCloseTo(0.8, 6)
    let w = { start: 10, end: 90 }
    for (let i = 0; i < 20; i++) w = wheelTarget(w, { deltaY: 500, anchor: 0.9 })
    expect(w).toEqual({ start: 0, end: 100 })
  })
  it('a sideways swipe pans without changing the width', async () => {
    const { wheelTarget } = await import('./panInertia')
    const z = wheelTarget({ start: 20, end: 40 }, { deltaX: 50, pxPerPct: 10 })
    expect(z).toEqual({ start: 25, end: 45 })
  })
  it('eases toward the target and lands exactly', async () => {
    const { easeZoom } = await import('./panInertia')
    let cur = { start: 0, end: 100 }
    const target = { start: 40, end: 60 }
    let frames = 0
    for (; frames < 200; frames++) { const r = easeZoom(cur, target, 16); cur = r.zoom; if (r.done) break }
    expect(frames).toBeLessThan(60)
    expect(cur).toEqual(target)
  })
})
