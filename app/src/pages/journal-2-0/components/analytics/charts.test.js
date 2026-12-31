// The names under a line chart: the first and the last are always written, and the others stand evenly between them.
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { CHART_FONT_FAMILY } from '../../../../utils/chartFont'
import { barsOption, lineAxis, moneyRoom, onNarrow, useKit } from './charts'

const kit = { category: { type: 'category', axisLabel: { fontSize: 11 } } }
const names = (n) => lineAxis(kit, Array.from({ length: n }, (_, i) => i), String).axisLabel

describe('the words along an axis', () => {
  // ECharts measures them in the axis' own font, and without one in "sans-serif", which is narrower: the longest was cut.
  it('name their font themselves, on every axis', () => {
    const { result } = renderHook(() => useKit())
    for (const axis of ['category', 'money', 'count', 'share']) expect(result.current[axis].axisLabel.fontFamily).toBe(CHART_FONT_FAMILY)
    expect(result.current.category.axisLabel.lineHeight).toBeGreaterThan(result.current.category.axisLabel.fontSize)      // a month over its year
  })

  it('the room for amounts grows with the longest, whichever side of zero it is on', () => {
    expect(moneyRoom(0, 200000)).toBe(moneyRoom(-20000, 200000))
    expect(moneyRoom(0, 20000000)).toBe(moneyRoom(0, 200000) + 14)
    expect(moneyRoom(-20000000, 200000)).toBe(moneyRoom(0, 20000000) + 7)
  })
})

describe('lineAxis', () => {
  it('five names at most, the first and the last among them, however many points the line has', () => {
    expect(names(236).customValues).toEqual([0, 59, 118, 176, 235])
    expect(names(41).customValues).toEqual([0, 10, 20, 30, 40])
    expect(names(3).customValues).toEqual([0, 1, 2])
    expect(names(1).customValues).toEqual([0])
  })

  it('neither end is left out for room, and both keep inside the chart', () => {
    expect(names(41)).toMatchObject({ fontSize: 11, showMinLabel: true, showMaxLabel: true, alignMinLabel: 'left', alignMaxLabel: 'right' })
  })
})

describe('onNarrow', () => {
  const line = lineAxis(kit, Array.from({ length: 41 }, (_, i) => i), String)

  it('a narrow chart keeps the first, the middle and the last name, and a wide one has all five back', () => {
    const [narrow, wide] = onNarrow({ xAxis: line }).media
    expect(narrow).toEqual({ query: { maxWidth: 420 }, option: { xAxis: [{ axisLabel: { customValues: [0, 20, 40] } }] } })
    expect(wide).toEqual({ option: { xAxis: [{ axisLabel: { customValues: [0, 10, 20, 30, 40] } }] } })
  })

  it('of two charts over each other only the one with names is touched', () => {
    const [narrow] = onNarrow({ xAxis: [{ ...line, axisLabel: { show: false } }, line] }).media
    expect(narrow.option.xAxis).toEqual([{}, { axisLabel: { customValues: [0, 20, 40] } }])
  })

  it('bars, and a line of few points, stay as they are', () => {
    for (const option of [{ xAxis: { data: ['a'], axisLabel: {} } }, { xAxis: lineAxis(kit, [1, 2, 3], String) }, {}]) expect(onNarrow(option)).toBe(option)
  })
})

describe('barsOption', () => {
  const chart = { ...kit, ink: { up: 'u', down: 'd', rule: 'r', edge: 'e' }, base: { tooltip: {} }, count: { type: 'value' } }
  const bars = (n, more) => barsOption(chart, Array.from({ length: n }, (_, i) => ({ name: `n${i}`, value: 1 })), { axis: 'count', tip: () => '', ...more }).xAxis

  it('up to eight names are all written; of more, as many as fit at even steps', () => {
    expect(bars(8).axisLabel).toMatchObject({ interval: 0, hideOverlap: true })
    expect(bars(9).axisLabel).toMatchObject({ interval: 'auto', hideOverlap: true })
    expect(bars(24, { every: true }).axisLabel).toMatchObject({ interval: 0, hideOverlap: false })
  })

  it('the names of the borders stand between the bars, and nothing under them', () => {
    const [under, between] = bars(3, { borders: ['', 'a', 'b'] })
    expect(under.axisLabel).toEqual({ show: false })
    expect([0, 1, 2, 3].map(between.axisLabel.formatter)).toEqual(['', 'a', 'b', ''])
    expect(between).toMatchObject({ type: 'value', min: 0, max: 3, interval: 1 })
    // The first and the last stand at the chart's edges, where a centred name would be cut.
    expect(between.axisLabel).toMatchObject({ alignMinLabel: 'left', alignMaxLabel: 'right' })
  })
})
