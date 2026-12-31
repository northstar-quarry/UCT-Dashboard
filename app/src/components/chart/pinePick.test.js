// app/src/components/chart/pinePick.test.js — the chart's pure half of PICK ON THE CHART (Pine `confirm = true`).
import { describe, it, expect, vi } from 'vitest'
import { pickTimeMsOf, pickPriceOf, pickBannerText, pickInputsOf, gripsDrawn, pickMenuRows, firstAwaitingPick } from './pinePick'
import { barOpenInstant } from './indicators'

const DEF = {
  id: 'd', compute: { kind: 'runtime', source: '' },
  inputs: [
    { key: 'n', type: 'int', default: 3, label: 'N' },
    { key: 't', type: 'time', label: 'Start', pick: 'time' },
    { key: 'p', type: 'float', label: 'Level', pick: 'price' },
  ],
}

describe('pickTimeMsOf — the clicked bar\'s own open instant, by index', () => {
  it('a daily bar keyed by date reads its session open; an intraday bar its own seconds', () => {
    const daily = [{ t: '2026-02-09' }, { t: '2026-02-10' }]
    expect(pickTimeMsOf(daily, 1, 'D')).toBe(barOpenInstant('2026-02-10', 'D') * 1000)
    const intraday = [{ t: 1770733800 }, { t: 1770734100 }]
    expect(pickTimeMsOf(intraday, 1, '5')).toBe(1770734100 * 1000)
  })
  it('no bar under the click is no pick', () => {
    expect(pickTimeMsOf([{ t: 1770733800 }], 1, '5')).toBe(null)
    expect(pickTimeMsOf([{ t: 1770733800 }], -1, '5')).toBe(null)
    expect(pickTimeMsOf([{ t: 1770733800 }], null, '5')).toBe(null)
    expect(pickTimeMsOf(null, 0, '5')).toBe(null)
  })
})

describe('pickPriceOf — rounded to the scale step', () => {
  it.each([[123.456, 0.01, 123.46], [123.456, 0.25, 123.5], [123.456, 1, 123], [0.123456, 0.0001, 0.1235], [10.005, undefined, 10.01]])(
    '%s at %s → %s', (raw, step, want) => { expect(pickPriceOf(raw, step)).toBe(want) })
  it('no price is no pick', () => { expect(pickPriceOf(NaN, 0.01)).toBe(null); expect(pickPriceOf(null, 0.01)).toBe(null) })
})

describe('the words and the rows', () => {
  it('banner: click on a desktop, tap on the phone', () => {
    expect(pickBannerText('Start', false)).toBe('Click the chart to set Start. Esc cancels.')
    expect(pickBannerText('Start', true)).toBe('Tap the chart to set Start.')
  })
  it('pick inputs in source order, runtime documents only', () => {
    expect(pickInputsOf(DEF)).toEqual([{ key: 't', kind: 'time', label: 'Start' }, { key: 'p', kind: 'price', label: 'Level' }])
    expect(pickInputsOf({ ...DEF, compute: { kind: 'ast' } })).toEqual([])
  })
  it('chip menu rows arm their own input', () => {
    const arm = vi.fn()
    const rows = pickMenuRows(DEF, arm)
    expect(rows.map((r) => r.label)).toEqual(['Set Start on chart', 'Set Level on chart'])
    rows[1].onClick()
    expect(arm).toHaveBeenCalledWith('p')
  })
  it('a program\'s placed prices come off the ticker together; with none placed, on a preview or a Pine script there is no such row', () => {
    const def = { ...DEF, compute: { kind: 'script' }, inputs: [{ key: 'a', type: 'float', label: 'Entry', pick: 'price' }, { key: 'b', type: 'float', label: 'Stop', pick: 'price' }] }
    const onClear = vi.fn()
    const last = (d, inputs, more = {}) => pickMenuRows(d, () => {}, { inst: { inputs }, sym: 'SPY', onClear, ...more }).at(-1).label
    expect(last(def, { a: 1, b: 2 })).toBe('Clear its prices on SPY')
    expect(last(def, { b: 2 })).toBe('Clear its price on SPY')
    pickMenuRows(def, () => {}, { inst: { inputs: { b: 2 } }, sym: 'SPY', onClear }).at(-1).onClick()
    expect(onClear).toHaveBeenCalledWith(['b'])
    expect(last(def, {})).toBe('Set Stop on chart')
    expect(last(def, {}, { inst: null, preview: true })).toBe('Set Stop on chart')
    expect(last(DEF, { p: 2 })).toBe('Set Level on chart')
  })
})

describe('firstAwaitingPick', () => {
  const defOf = () => DEF
  const mk = (insts) => (id) => insts.find((i) => i.instanceId === id) || null
  it('the first live, shown instance still waiting; declined ones skipped', () => {
    const insts = [
      { instanceId: 'a', defId: 'd', inputs: { t: 1, p: 2 } },
      { instanceId: 'b', defId: 'd', inputs: {}, hidden: true },
      { instanceId: 'c', defId: 'd', inputs: { t: 5 } },
      { instanceId: 'e', defId: 'd', inputs: {} },
    ]
    expect(firstAwaitingPick(insts, defOf, mk(insts), new Set())).toEqual({ instanceId: 'c', key: 'p', kind: 'price', label: 'Level' })
    expect(firstAwaitingPick(insts, defOf, mk(insts), new Set(['c']))).toEqual({ instanceId: 'e', key: 't', kind: 'time', label: 'Start' })
    // a tombstone (findInstance answers null) is not live
    expect(firstAwaitingPick(insts, defOf, () => null, new Set())).toBe(null)
  })
})

describe('gripsDrawn', () => {
  it('a copy that stepped aside for a preview has no grip; the same list when none did', () => {
    const prices = [{ id: 'a|entry', instanceId: 'a' }, { id: 'b|stop', instanceId: 'b' }]
    expect(gripsDrawn(prices, [{ instanceId: 'b' }]).map((p) => p.id)).toEqual(['b|stop'])
    expect(gripsDrawn(prices, [{ instanceId: 'a' }, { instanceId: 'b' }])).toBe(prices)
  })
})
