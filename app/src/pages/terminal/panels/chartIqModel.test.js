// CIQ's pure half (v6.11): the URL is the chart's own key (one shared read); the one-line read, the now chip, the context
// strip, the Focus marks (priceless base first, then highest price first, the plan's trigger and structure stop named) and
// the plan card at the member's risk %; an admin's v4/v5 compare and a foreign shape are told apart; failures in words.
// The payload is SYNTHETIC (components/chart/chartIq/__fixtures__/syntheticV6.json, made-up sessions, ticker TEST).
import { describe, it, expect } from 'vitest'
import FIX from '../../../components/chart/chartIq/__fixtures__/syntheticV6.json'
import { chartIqKey } from '../../../hooks/useChartIq'
import { ciqFailure, ciqFocus, ciqPlan, ciqRead, ciqUrl, closeWords } from './chartIqModel'

const PLAN = {
  side: 'long', status: 'trigger', note: null,
  trigger: { price: 110, source: 'pivot', label: 'Flat base pivot', state: 'waiting', d: '2026-11-20', mark_id: 'pattern:2026-11-02:pivot' },
  fails_below: { price: 106.5 },
  stops: [
    { kind: 'tight', price: 107, pct: 2.7, atr: 0.9, why: 'the day low', over_atr: false },
    { kind: 'structure', price: 104, pct: 5.5, atr: 1.8, why: 'under support 104.00', mark_id: 'sr:104.00' },
  ],
  room: { pct: 2.3, why: 'resistance 112.50', vs_stop: 0.9 },
}
const CONTEXT = { items: [{ key: 'rs', text: 'RS 94' }, { key: 'adr', text: 'ADR 4.1%' }, { key: 'bad' }] }
const BODY = { ...FIX, plan: PLAN, context: CONTEXT }

describe('CIQ reads the chart\'s own key', () => {
  it('the daily v6 key, trimmed and upper-cased: the chart and the panel share one cached read', () => {
    expect(ciqUrl(' qqza ')).toBe('/api/chart-iq/QQZA?engine=v6')
    expect(ciqUrl('qqza')).toBe(chartIqKey('QQZA', 'D', true))
    expect(ciqUrl('qqza', 'v5')).toBe('/api/chart-iq/QQZA?engine=v5')
    expect(ciqUrl('')).toBeNull()
  })
})

describe('CIQ v6 answer', () => {
  it('the one-line read, trend, now chip and context strip (items without text dropped)', () => {
    const v = ciqRead(BODY, { riskPct: 1 })
    expect(v).toMatchObject({ state: 'ok', ticker: 'TEST', asof: FIX.asof, readLine: FIX.read_line, trend: 'Uptrend' })
    expect(v.now).toContain('Kell: Testing the EMAs')
    expect(v.context).toEqual([{ key: 'rs', text: 'RS 94' }, { key: 'adr', text: 'ADR 4.1%' }])
    expect(closeWords('2031-02-20')).toBe('Feb 20, 2031 close')
  })

  it('Focus marks: the priceless base leads, then highest first; trigger and structure stop are named; no "EP"', () => {
    const rows = ciqFocus(BODY)
    expect(rows.length).toBeGreaterThan(2)
    expect(rows[0]).toMatchObject({ side: 'Pattern', title: 'Flat base 3w' })
    const pivot = rows.findIndex((r) => r.title === 'Pivot 110.00')
    const stop = rows.findIndex((r) => r.title === 'Support 104.00')
    expect(rows[pivot]).toMatchObject({ side: 'Pivot', tag: 'trigger', note: 'The breakout price.' })
    expect(rows[stop]).toMatchObject({ side: 'Support', tag: 'structure stop' })
    expect(pivot).toBeLessThan(stop)
    for (const r of rows) expect(r.title).not.toMatch(/\bEP\b/)
    expect(ciqFocus({ ...BODY, bars: [] })).toEqual([])
  })

  it('the plan card at the member\'s risk %: trigger, fails below, stops with sizes, room; "no trigger" said; none without a plan', () => {
    const card = ciqPlan(BODY, 1)
    expect(card.title).toBe("The chart's levels")
    expect(card.rows.map((r) => r.k)).toEqual(['Trigger', 'Fails below', 'Tight stop', 'Size (tight)', 'Structure stop', 'Size (structure)', 'Room'])
    expect(card.rows[0]).toMatchObject({ v: '110.00' })
    expect(card.rows[5].v).toBe('18.2% of the account')
    expect(card.foot).toContain('Education only')
    expect(ciqPlan({ ...BODY, plan: { status: 'no trigger', note: 'no trigger' } }, 1)).toMatchObject({ none: 'no trigger', rows: [] })
    expect(ciqPlan(FIX)).toBeNull()
    expect(ciqRead(FIX).plan).toBeNull()
  })

  it('an admin\'s v4/v5 compare is not read as v6; an answer without its day is not the route\'s shape', () => {
    expect(ciqRead({ ...BODY, engine: 'v5' })).toEqual({ state: 'other_engine', engine: 'v5' })
    expect(ciqRead({ ticker: 'QQZA', asof: '2031-02-20', thesis: 'x' }).state).toBe('other_engine')
    expect(ciqRead({ read_line: 'x' }).state).toBe('bad_shape')
    expect(ciqRead(null).state).toBe('bad_shape')
  })
})

describe('CIQ failures', () => {
  it('402 is the plan, 404 no read, 503 busy and retried', () => {
    expect(ciqFailure({ status: 402 })).toMatchObject({ state: 'plan', kind: 'locked', retry: false })
    expect(ciqFailure({ status: 404 })).toMatchObject({ state: 'no_read', retry: false })
    expect(ciqFailure({ status: 503 })).toMatchObject({ state: 'busy', retry: true })
    expect(ciqFailure({ status: 500 })).toMatchObject({ state: 'error', retry: true })
  })
})
