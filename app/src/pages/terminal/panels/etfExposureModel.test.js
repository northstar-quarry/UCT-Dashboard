// The ETF look-through's model (etfExposureModel.js): the server's answers to views, and their words.
//   * `off` (the switch) and a 404 (a server without the route) read the same: the panel keeps its old sentence;
//   * a missing weight is never 0; a leg that answered with no readable row is `none`;
//   * `not_in_plan` says "not on our data plan", never "none hold it"; a failure offers Retry, a refusal does not;
//   * a cut list and dropped rows are said in words.
import { describe, it, expect } from 'vitest'
import { cutWords, exposureUrl, heldByView, percentText, stateWords, weightsView } from './etfExposureModel'

describe('etfExposureModel', () => {
  it('builds the route for each view', () => {
    expect(exposureUrl('BRK.B', 'held_by')).toBe('/api/etf/exposure/BRK.B?view=held_by')
    expect(exposureUrl('SPY', 'weights')).toBe('/api/etf/exposure/SPY?view=weights')
  })

  it('reads off, a missing route, a paywall, computing and a failure as states', () => {
    expect(heldByView({ status: 'off' }, null).state).toBe('off')
    expect(heldByView(undefined, { status: 404 }).state).toBe('off')
    expect(heldByView(undefined, { status: 402 }).state).toBe('locked')
    expect(heldByView({ status: 'computing' }, null).state).toBe('computing')
    expect(heldByView({ status: 'failed' }, null).state).toBe('error')
    expect(heldByView(undefined, { status: 500 }).state).toBe('error')
    expect(heldByView(undefined, null, true).state).toBe('loading')
  })

  it('keeps a row only with a fund and a weight, and never draws a missing weight as 0', () => {
    const v = heldByView({ status: 'ok', read_at: '2026-11-28T15:00:00Z', held_by: { state: 'ok', total: 3, dropped: 1, rows: [
      { etf: 'qqzc', name: 'Fund C', weight: 7.75, value: 9000 },
      { etf: 'QQZB', weight: '2.5', value: null },
      { etf: 'QQZD', weight: null },
    ] } }, null)
    expect(v.leg.rows.map((r) => r.etf)).toEqual(['QQZC', 'QQZB'])
    expect(v.leg.rows[1].weight).toBe(2.5)
    expect(percentText(null)).toBe('n/a')
    expect(percentText(undefined)).toBe('n/a')
    expect(percentText(0)).toBe('0%')
    expect(percentText(7.756)).toBe('7.76%')
  })

  it('a leg that answered with nothing readable is none, and an unknown state is a failure', () => {
    expect(heldByView({ status: 'ok', held_by: { state: 'ok', rows: [{ etf: 'X', weight: null }] } }, null).leg.state).toBe('none')
    expect(weightsView({ status: 'ok', sectors: { state: 'weird' }, countries: { state: 'ok', rows: [{ name: 'US', weight: 90 }] } }, null).sectors.state).toBe('failed')
  })

  it('says not on our data plan for a refusal, offers Retry only where it can help', () => {
    const plan = stateWords('not_in_plan', 'Which ETFs hold NVDA')
    expect(plan.text).toContain('not on our data plan')
    expect(plan.retry).toBe(false)
    expect(stateWords('none', 'Which ETFs hold NVDA').text).toContain('That is an answer, not a failed read')
    expect(stateWords('failed', 'Which ETFs hold NVDA')).toMatchObject({ kind: 'error', retry: true })
    expect(stateWords('rate_limited', 'Which ETFs hold NVDA').text).toContain('which ETFs hold NVDA')
    expect(stateWords('locked', 'Which ETFs hold NVDA').text).toContain('paid plan')
  })

  it('says a cut list and dropped rows in words', () => {
    const leg = { rows: Array.from({ length: 20 }, (_, i) => ({ etf: `F${i}`, weight: i })), total: 60, cut: true, dropped: 2 }
    expect(cutWords(leg, 15, 'funds')).toBe('Showing the 15 largest of 60 funds by weight. 2 rows without a name or a weight left out.')
    expect(cutWords({ rows: [{}], total: 1, cut: false, dropped: 0 }, 15, 'funds')).toBe('')
    expect(cutWords({ rows: [{}, {}], total: 2, cut: true, dropped: 1 }, 15, 'sectors'))
      .toBe('The source listed more sectors than the server keeps; the smallest are left out. 1 row without a name or a weight left out.')
  })
})
