// CIQ's pure half: levels highest first (no price, no row), trendlines counted apart, watches as sent, events newest
// first with buy days and gaps in words, failures in words.
import { describe, it, expect } from 'vitest'
import { ciqEvents, ciqFailure, ciqLevels, ciqRead, ciqUrl, ciqWatches, closeWords } from './chartIqModel'

const CLEAN = [
  { kind: 'hline', price: 120.5, role: 'Resistance', ptype: 'Swing high' },
  { kind: 'hline', price: 98.25, ptype: 'Support' },
  { kind: 'hline', ptype: 'Support' },                                     // no price: left out, never 0
  { kind: 'zone', top: 105, bot: 101.5, role: 'Support', ptype: 'Support' },
  { kind: 'trendline', d1: '2031-01-02', p1: 90, d2: '2031-02-02', p2: 100 },
  { kind: 'base', ptype: 'Cup with handle', buy_point: 112, low: 95, start: '2030-11-01', end: '2031-02-20' },
  { kind: 'double_bottom', ptype: 'Double bottom', pivot: 108 },
]

describe('CIQ levels', () => {
  it('highest first; a level without a price is left out; trendlines are counted, not priced', () => {
    const { levels, trendlines } = ciqLevels(CLEAN)
    expect(levels.map((l) => [l.what, l.priceText])).toEqual([
      ['Swing high', '$120.50'],
      ['Cup with handle: buy point', '$112.00'],
      ['Double bottom: pivot', '$108.00'],
      ['Support zone', '$101.50 to $105.00'],
      ['Support', '$98.25'],
      ['Cup with handle: low', '$95.00'],
    ])
    expect(levels[0].side).toBe('Resistance')
    expect(levels[1].note).toBe('Base from 2030-11-01 to 2031-02-20')
    expect(trendlines).toBe(1)
    expect(ciqLevels(null)).toEqual({ levels: [], trendlines: 0 })
  })

  it('a watch keeps the engine\'s numbers; nothing is invented', () => {
    expect(ciqWatches([{ kind: 'Pullback', text: 'into the 21-day', trigger: 110.2, stop: 104, risk_pct: 5.6, dist_atr: 0.8 }, { kind: 'Breakout' }])).toEqual([
      { key: 'Pullback 0', kind: 'Pullback', text: 'into the 21-day', trigger: '$110.20', stop: '$104.00', risk: '5.6% risk', atr: '0.8 ATR away' },
      { key: 'Breakout 1', kind: 'Breakout', text: null, trigger: null, stop: null, risk: null, atr: null },
    ])
  })
})

describe('CIQ events', () => {
  it('candles, shown cycle stages, buy days and unfilled gaps, newest first, capped and counted', () => {
    const body = {
      candles: [{ d: '2031-02-18', name: 'Hammer', why: 'at the 50-day', bear: false }],
      cycle: [{ d: '2031-02-19', stage: 'Wedge pop', shown: true }, { d: '2031-02-20', stage: 'Hidden', shown: false }],
      buydays: [{ d: '2031-02-17', name: 'EMA crossback', price: 101.25, held: true, best: true },
        { d: '2031-01-05', name: 'Kicker', price: 90, held: false, failed_on: '2031-01-09' }],
      gaps: [{ d: '2031-02-10', up: true, top: 99, bot: 96.5, state: 'untested' }],
    }
    const { events, more } = ciqEvents(body)
    expect(events.map((e) => [e.d, e.what])).toEqual([
      ['2031-02-19', 'Cycle'], ['2031-02-18', 'Key candle'], ['2031-02-17', 'Best buy day'], ['2031-02-10', 'Unfilled gap'], ['2031-01-05', 'Buy day'],
    ])
    expect(events[2].note).toBe('close $101.25, its low has held')
    expect(events[3].name).toBe('Gap up $96.50 to $99.00')
    expect(events[4].note).toBe('close $90.00, closed below its low on 2031-01-09')
    expect(more).toBe(0)
    expect(ciqEvents(body, { limit: 2 }).more).toBe(3)
  })
})

describe('CIQ answer and failures', () => {
  it('reads the answer; an answer without its day is not the route\'s shape', () => {
    const v = ciqRead({ ticker: 'QQZA', asof: '2031-02-20', clean: CLEAN, thesis: 'A base.', card: [['Trend', 'Up'], ['bad']], watches: [] })
    expect(v).toMatchObject({ state: 'ok', ticker: 'QQZA', thesis: 'A base.', trendlines: 1 })
    expect(v.card).toEqual([{ k: 'Trend', v: 'Up' }])
    expect(ciqRead({ thesis: 'x' }).state).toBe('bad_shape')
    expect(closeWords('2031-02-20')).toBe('Feb 20, 2031 close')
    expect(ciqUrl(' qqza ')).toBe('/api/chart-iq/QQZA?engine=v4')
  })

  it('402 is the plan, 404 no read, 503 busy and retried', () => {
    expect(ciqFailure({ status: 402 })).toMatchObject({ state: 'plan', kind: 'locked', retry: false })
    expect(ciqFailure({ status: 404 })).toMatchObject({ state: 'no_read', retry: false })
    expect(ciqFailure({ status: 503 })).toMatchObject({ state: 'busy', retry: true })
    expect(ciqFailure({ status: 500 })).toMatchObject({ state: 'error', retry: true })
  })
})
