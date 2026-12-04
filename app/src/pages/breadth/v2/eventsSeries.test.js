// Research Lab (owner 2026-12-01): the top pane's signal rules — clickable, carrying what the inspector needs, the
// focused firing labeled with its date; and the panes below get thin silent rules so the stack lines up in time.
import { describe, it, expect } from 'vitest'
import { buildOption, eventsSeries } from './chartOption'

const events = [
  { key: 'zweig', date: '2022-12-13', short: 'Zweig', label: 'Zweig' },
  { key: 'zweig', date: '2023-01-05', short: 'Zweig', label: null },
]

describe('eventsSeries', () => {
  it('is clickable and every rule carries its signal and date', () => {
    const s = eventsSeries(events, null)
    expect(s.id).toBe('__events')
    expect(s.silent).toBe(false)
    expect(s.markLine.silent).toBe(false)
    expect(s.markLine.data.map(d => [d.eventKey, d.date, d.xAxis])).toEqual([
      ['zweig', '2022-12-13', '2022-12-13'], ['zweig', '2023-01-05', '2023-01-05'],
    ])
    // a thinned rule has no label; a labeled one shows its short name
    expect(s.markLine.data[0].label).toMatchObject({ show: true, formatter: 'Zweig' })
    expect(s.markLine.data[1].label.show).toBe(false)
  })

  it('the focused firing is solid and labeled with its date, even where thinning dropped the label', () => {
    const s = eventsSeries(events, { key: 'zweig', date: '2023-01-05' })
    const focused = s.markLine.data[1]
    expect(focused.lineStyle.type).toBe('solid')
    expect(focused.label).toMatchObject({ show: true, formatter: 'Zweig · Jan 5, 2023' })
    expect(s.markLine.data[0].lineStyle.type).toBe('dashed')
  })

  it('with the FTD labels on, the signal labels take the row under them', () => {
    expect(eventsSeries(events, null).markLine.data[0].label.offset).toBeUndefined()
    expect(eventsSeries(events, null, undefined, { secondRow: true }).markLine.data[0].label.offset).toEqual([0, 18])
  })

  it('no events: the same id with no rules (so a merge clears it)', () => {
    expect(eventsSeries(null, null)).toMatchObject({ id: '__events', markLine: { data: [] } })
  })

  it('the option itself carries no top-pane rules (they are merged in), only thin silent rules below the top pane', () => {
    const dates = ['2022-12-12', '2022-12-13', '2022-12-14']
    const opt = buildOption(dates, { pct_above_50sma: [1, 2, 3], sp500_close: [3, 4, 5] }, ['pct_above_50sma'],
      { priceKey: 'sp500_close', events })
    expect(opt.series.some(s => s.id === '__events')).toBe(false)
    const price = opt.series.find(s => s.id === 'sp500_close')
    expect(price.markLine.data.some(d => d.xAxis === '2022-12-13' && d.label?.show === false)).toBe(true)
    expect(price.markLine.silent).toBe(true)
  })
})
