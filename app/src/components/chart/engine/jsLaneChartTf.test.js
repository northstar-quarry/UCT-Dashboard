// ⭐ (2026-12-20, set N N145) `bar.chartTf`: the chart's own timeframe, read off its bar spacing once. A hand-written
// "weekly if a gap is over 5 days" latched on at the first holiday and labelled a daily chart's bases in weeks.
import { beforeAll, describe, expect, it } from 'vitest'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'

let Q
beforeAll(async () => { Q = await loadSandbox() })
const DAY = 86400
const series = (step, n, start = 1767225600, skip = () => false) => {
  const out = []
  for (let t = start; out.length < n; t += step) if (!skip(t)) out.push({ t, o: 10, h: 11, l: 9, c: 10, v: 1 })
  return out
}
const tfOf = (bars) => {
  const r = runScript(Q, "indicator({ outputs: { a: { type: 'value' } }, compute(bar) { bar.state.tf = bar.chartTf; return { a: { D: 1, W: 7, M: 30 }[bar.chartTf] || -Number(bar.chartTf) } } })", { bars })
  return Array.from(r.columns.a)
}

describe('bar.chartTf', () => {
  it('daily, weekly, monthly and intraday charts', () => {
    expect(new Set(tfOf(series(DAY, 60)))).toEqual(new Set([1]))
    expect(new Set(tfOf(series(7 * DAY, 60)))).toEqual(new Set([7]))
    expect(new Set(tfOf(series(31 * DAY, 30)))).toEqual(new Set([30]))
    expect(new Set(tfOf(series(300, 100)))).toEqual(new Set([-5]))
    expect(new Set(tfOf(series(3600, 100)))).toEqual(new Set([-60]))
  })
  it('THE CASE: a daily chart with weekends and a 9-day halt stays daily on every bar', () => {
    const bars = series(DAY, 120, 1767225600, (t) => [0, 6].includes(new Date(t * 1000).getUTCDay())
      || (t >= 1767225600 + 40 * DAY && t < 1767225600 + 49 * DAY))
    expect(new Set(tfOf(bars))).toEqual(new Set([1]))
  })
})
