// ⚡ (2026-12-02, cloud rig 46990435020) The compare behind "a pass that changes nothing draws nothing"
// (noopPassWritesNothing.test.jsx is the chart-level rail). Every rail here has its control: the compare must say
// "changed" for a real change, for a value mutated in place, and for anything it cannot prove unchanged.
import { describe, it, expect, vi } from 'vitest'
import { optionsCovered, snapshotOf, sameSnapshot, applyChangedOptions, pointCovered, handedMemo, mustApply } from './optionsCovered'
import { createWatermarkPrimitive } from './watermarkPrimitive'
import { createSwingLabelsPrimitive } from './swingLabelsPrimitive'
import { createPrevDayLevelsPrimitive } from './prevDayLevelsPrimitive'

describe('optionsCovered: does the library already hold every value the pass names', () => {
  const held = { layout: { textColor: '#fff', fontSize: 11 }, handleScroll: { mouseWheel: false, pressedMouseMove: false }, rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.2 }, autoScale: true } }
  it('C1 the same values (a subset of keys) are covered', () => {
    expect(optionsCovered(held, { layout: { textColor: '#fff' }, rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.2 } } })).toBe(true)
  })
  it('C2 CONTROL: one leaf different is not covered', () => {
    expect(optionsCovered(held, { rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.25 } } })).toBe(false)
    expect(optionsCovered(held, { layout: { textColor: '#000' } })).toBe(false)
  })
  it('C3 a boolean where the library keeps an object is covered only when every leaf is that boolean', () => {
    expect(optionsCovered(held, { handleScroll: false })).toBe(true)
    expect(optionsCovered(held, { handleScroll: true })).toBe(false)
    expect(optionsCovered({ handleScroll: { a: false, b: true } }, { handleScroll: false })).toBe(false)
  })
  it('C4 undefined names nothing; a key the library does not hold is not covered', () => {
    expect(optionsCovered(held, { layout: { textColor: undefined } })).toBe(true)
    expect(optionsCovered(held, { crosshair: { mode: 0 } })).toBe(false)
  })
  it('C5 functions by identity (a new formatter closure is a change)', () => {
    const f = () => 'x'
    expect(optionsCovered({ localization: { priceFormatter: f } }, { localization: { priceFormatter: f } })).toBe(true)
    expect(optionsCovered({ localization: { priceFormatter: f } }, { localization: { priceFormatter: () => 'x' } })).toBe(false)
  })
})

describe('applyChangedOptions: apply only what the target does not hold, read LIVE', () => {
  const target = (opts) => ({ o: opts, options() { return this.o }, applyOptions: vi.fn(function (p) { this.o = { ...this.o, ...p } }) })
  it('A1 held: no apply; CONTROL a different value: applied', () => {
    const t = target({ scaleMargins: { top: 0.1, bottom: 0.2 } })
    expect(applyChangedOptions(t, { scaleMargins: { top: 0.1, bottom: 0.2 } })).toBe(false)
    expect(t.applyOptions).not.toHaveBeenCalled()
    expect(applyChangedOptions(t, { scaleMargins: { top: 0.3, bottom: 0.2 } })).toBe(true)
    expect(t.applyOptions).toHaveBeenCalledTimes(1)
  })
  it('A2 a value moved behind the caller\'s back (a drag) is re-applied: the compare is with the live state, not the last apply', () => {
    const t = target({ scaleMargins: { top: 0.1, bottom: 0.2 } })
    t.o = { scaleMargins: { top: 0.4, bottom: 0.4 } }   // the library moved it
    expect(applyChangedOptions(t, { scaleMargins: { top: 0.1, bottom: 0.2 } })).toBe(true)
  })
  it('A3 a read that throws applies', () => {
    const t = { options() { throw new Error('disposed') }, applyOptions: vi.fn() }
    expect(applyChangedOptions(t, { a: 1 })).toBe(true)
  })
})

describe('snapshots: an in-place mutation is a change; what a snapshot cannot hold is always a change', () => {
  it('S1 a mutated array is not the same as its earlier snapshot', () => {
    const lines = [{ text: 'NVDA' }]
    const s0 = snapshotOf(lines)
    lines[0].text = 'AAPL'
    expect(sameSnapshot(s0, snapshotOf(lines))).toBe(false)
    expect(sameSnapshot(snapshotOf([{ text: 'A' }]), snapshotOf([{ text: 'A' }]))).toBe(true)
  })
  it('S2 a non-plain object (an Image, a Map) is never "the same", even itself', () => {
    const m = new Map()
    expect(sameSnapshot(snapshotOf(m), snapshotOf(m))).toBe(false)
  })
  it('S3 handedMemo: same value again is same; a mutated one is not', () => {
    const memo = handedMemo()
    const pts = [{ time: 1, price: 2 }]
    expect(memo.same('p', pts)).toBe(false)
    expect(memo.same('p', pts)).toBe(true)
    pts[0].price = 3
    expect(memo.same('p', pts)).toBe(false)
    expect(memo.samePatch({ color: 'red' })).toBe(false)
    expect(memo.samePatch({ color: 'red' })).toBe(true)
    expect(memo.samePatch({ color: 'red', width: 2 })).toBe(false)
  })
})

describe('pointCovered: a series point already the library\'s newest row', () => {
  it('P1 the same point (last-bit float noise) is covered; CONTROL a real tick is not', () => {
    expect(pointCovered({ time: 10, value: 111.45219999999999 }, { time: 10, value: 111.45219999999998 })).toBe(true)
    expect(pointCovered({ time: 10, value: 111.45 }, { time: 10, value: 111.46 })).toBe(false)
    expect(pointCovered({ time: 10, value: 111.45 }, { time: 11, value: 111.45 })).toBe(false)
    expect(pointCovered({ time: 10, value: 1 }, { time: 10, value: 1, color: 'red' })).toBe(false)
  })
})

describe('primitives: a setter handed what it holds asks for no frame; a real or in-place change does', () => {
  const attach = (ctl) => { const requestUpdate = vi.fn(); ctl.primitive.attached({ chart: {}, series: {}, requestUpdate }); return requestUpdate }
  it('W1 watermark: equal patch no frame; in-place mutated lines are a frame', () => {
    const wm = createWatermarkPrimitive({})
    const ru = attach(wm)
    const lines = [{ text: 'NVDA', role: 'ticker' }]
    wm.setOptions({ lines })
    const n = ru.mock.calls.length
    wm.setOptions({ lines: [{ text: 'NVDA', role: 'ticker' }] })
    expect(ru.mock.calls.length).toBe(n)
    lines[0].text = 'AAPL'
    wm.setOptions({ lines })
    expect(ru.mock.calls.length).toBeGreaterThan(n)
  })
  it('W2 swing labels: equal options and points no frame; CONTROL changed points a frame', () => {
    const sw = createSwingLabelsPrimitive({})
    const ru = attach(sw)
    sw.setOptions({ enabled: true, color: '#fff' }); sw.setPoints([{ time: 1, price: 2 }])
    const n = ru.mock.calls.length
    sw.setOptions({ enabled: true, color: '#fff' }); sw.setPoints([{ time: 1, price: 2 }])
    expect(ru.mock.calls.length).toBe(n)
    sw.setPoints([{ time: 1, price: 3 }])
    expect(ru.mock.calls.length).toBe(n + 1)
  })
  it('W3 prior-day levels: equal lines no frame; CONTROL a new end time a frame', () => {
    const pd = createPrevDayLevelsPrimitive()
    const ru = attach(pd)
    pd.setLines([{ price: 1, label: 'PDH' }], 100)
    const n = ru.mock.calls.length
    pd.setLines([{ price: 1, label: 'PDH' }], 100)
    expect(ru.mock.calls.length).toBe(n)
    pd.setLines([{ price: 1, label: 'PDH' }], 200)
    expect(ru.mock.calls.length).toBe(n + 1)
  })
})

describe('review of #3787: a point that names fewer keys than the held row is a change', () => {
  it('P2 a point handed as { time } (an undrawable value) is not covered: the held value must turn into whitespace', () => {
    expect(pointCovered({ time: 10, value: 1 }, { time: 10 })).toBe(false)
    expect(pointCovered({ time: 10, open: 1, high: 2, low: 0, close: 1 }, { time: 10 })).toBe(false)
  })
  it('P3 a point that drops a per-bar colour the held row has is not covered (the series colour comes back)', () => {
    expect(pointCovered({ time: 10, value: 1, color: '#f00' }, { time: 10, value: 1 })).toBe(false)
    expect(pointCovered({ time: 10, open: 1, high: 2, low: 0, close: 1, wickColor: '#0f0' }, { time: 10, open: 1, high: 2, low: 0, close: 1 })).toBe(false)
    expect(pointCovered({ time: 10, value: 1, color: '#f00' }, { time: 10, value: 1, color: '#f00' })).toBe(true)
  })
})

describe('review of #3787: what options() does not reflect always applies', () => {
  const target = (opts) => ({ o: opts, options() { return this.o }, applyOptions: vi.fn() })
  it('T1 the time scale\'s rightOffset / barSpacing apply even when options() answers the same value (a scroll / zoom moves neither)', () => {
    const t = target({ rightOffset: 5, barSpacing: 6, borderVisible: false })
    expect(applyChangedOptions(t, { rightOffset: 5 }, { timeScale: true })).toBe(true)
    expect(applyChangedOptions(t, { barSpacing: 6 }, { timeScale: true })).toBe(true)
    expect(applyChangedOptions(t, { borderVisible: false }, { timeScale: true }), 'CONTROL: a reflected key is still compared').toBe(false)
    expect(t.applyOptions).toHaveBeenCalledTimes(2)
  })
  it('T2 the chart-level patch: timeScale.rightOffset named => mustApply; not named => compared', () => {
    expect(mustApply({ timeScale: { rightOffset: 3 } })).toBe(true)
    expect(mustApply({ timeScale: { borderVisible: false }, layout: {} })).toBe(false)
  })
  it('K1 a price scale\'s autoScale: true KICK applies even when autoscale is already on', () => {
    const t = target({ autoScale: true, mode: 0 })
    expect(applyChangedOptions(t, { autoScale: true }, { priceScale: true })).toBe(true)
    expect(applyChangedOptions(t, { mode: 0 }, { priceScale: true }), 'CONTROL: another held option is still compared').toBe(false)
    expect(applyChangedOptions(t, { autoScale: true, mode: 0 }, { priceScale: true }), 'CONTROL: a configuration that carries autoScale is compared').toBe(false)
    expect(t.applyOptions).toHaveBeenCalledTimes(1)
  })
})
