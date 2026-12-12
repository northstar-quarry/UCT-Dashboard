// (2026-12-11, 600 set A, fix lane G) A WITHHELD PART IS A NAMED PART, AND THE CHECK BINDS THE CHART'S EXCHANGE.
import { describe, expect, it } from 'vitest'
import { symbolOf, withheldOf } from './doorVerifyDrawings.js'

const defWith = (disclosures) => ({ meta: { disclosures } })

describe('withheldOf: only a part the chart door names is withheld', () => {
  it('THE FINDING: a named paint the chart does not draw is withheld', () => {
    const got = withheldOf(defWith([
      { name: '`bgcolor` (line 17)', note: '`bgcolor` (line 17) is not drawn: a strategy order comes from the broker' },
      { name: 'Monthly ghost candle', note: '`Monthly ghost candle` is not drawn: this door could not carry its colour' },
    ]))
    expect(got).toHaveLength(2)
  })
  it('CONTROL: the bar-by-bar lane\'s general notes and an alert condition are not a withheld part', () => {
    expect(withheldOf(defWith([
      { name: 'Drawn bar by bar', note: 'This script is drawn by running it bar by bar, the way TradingView does.' },
      { name: 'Drawings', note: 'Its lines, labels, boxes and tables are made by the same bar-by-bar run. A kind of '
        + 'drawing whose result is not known exactly is not drawn.' },
      { name: 'alertcondition', note: "This script's alert condition 'Cross up' is available under Alerts; it is not "
        + 'drawn on the chart.' },
    ]))).toEqual([])
  })
  it('CONTROL: a string disclosure naming a part still counts', () => {
    expect(withheldOf(defWith(['`plotshape` (line 9) does not draw its text here']))).toHaveLength(1)
  })
})

describe('symbolOf: the chart symbol as the chart binds it', () => {
  it('THE FINDING: the exchange rides with the ticker', () => {
    expect(symbolOf({ sym: 'AAPL', exchange: 'NASDAQ' })).toEqual({ ticker: 'AAPL', exchange: 'NASDAQ' })
  })
  it('CONTROL: no exchange known is the ticker alone', () => {
    expect(symbolOf({ sym: 'AAPL', exchange: '' })).toEqual({ ticker: 'AAPL' })
    expect(symbolOf({ sym: 'AAPL' })).toEqual({ ticker: 'AAPL' })
  })
})
