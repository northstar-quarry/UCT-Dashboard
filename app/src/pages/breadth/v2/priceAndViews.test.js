import { describe, it, expect } from 'vitest'
import {
  PRICE_CHOICES, PRICE_NONE, DEFAULT_PRICE_KEY, resolvePriceKey, liftPriceKey, priceLabelOf, isPriceKey,
} from './priceChoices'
import { readViews, saveView, deleteView, MAX_VIEWS } from './savedViews'
import { layoutPanels } from './panels'
import { UNIT } from '../chartMetrics'

describe('the price pane choice', () => {
  it('offers S&P 500, Nasdaq 100, Russell 2000 and equal-weight — closes the row holds', () => {
    expect(PRICE_CHOICES.map(c => c.key)).toEqual(['sp500_close', 'qqq_close', 'iwm_close', 'rsp_close'])
    expect(priceLabelOf('qqq_close')).toBe('Nasdaq 100')
  })
  it('persists: priceKey wins; an older `price: false` still reads as off; default S&P', () => {
    expect(resolvePriceKey(null)).toBe(DEFAULT_PRICE_KEY)
    expect(resolvePriceKey({ priceKey: 'iwm_close' })).toBe('iwm_close')
    expect(resolvePriceKey({ priceKey: PRICE_NONE })).toBe(PRICE_NONE)
    expect(resolvePriceKey({ price: false })).toBe(PRICE_NONE)
    expect(resolvePriceKey({ priceKey: 'bogus' })).toBe(DEFAULT_PRICE_KEY)
  })
  it('a preset that names an index among breadth metrics moves it to the price pane', () => {
    expect(liftPriceKey(['pct_above_50sma', 'pct_above_200sma', 'qqq_close']))
      .toEqual({ selected: ['pct_above_50sma', 'pct_above_200sma'], priceKey: 'qqq_close' })
    // Only an index? It IS the chart — left alone.
    expect(liftPriceKey(['sp500_close'])).toEqual({ selected: ['sp500_close'], priceKey: null })
    expect(isPriceKey('vix')).toBe(false)
  })
  it('the price pane is an index pane with the chosen name, whatever its key', () => {
    const panels = layoutPanels(['pct_above_50sma'], { priceKey: 'rsp_close', priceLabel: 'Equal-weight S&P' })
    const ctx = panels.at(-1)
    expect(ctx).toMatchObject({ context: true, unit: UNIT.INDEX, label: 'Equal-weight S&P', keys: ['rsp_close'] })
    expect(ctx.scaled).toBe(true)
  })
})

describe('saved views', () => {
  const spec = { selected: ['pct_above_50sma'], priceKey: 'qqq_close', range: '1y', ma: 20, junk: 1 }
  it('save keeps only the view fields, newest first; the same name replaces in place', () => {
    let views = saveView([], ' My  view ', spec)
    expect(views).toEqual([{ selected: ['pct_above_50sma'], priceKey: 'qqq_close', range: '1y', ma: 20, name: 'My view' }])
    views = saveView(views, 'Other', spec)
    expect(views.map(v => v.name)).toEqual(['Other', 'My view'])
    views = saveView(views, 'my view', { ...spec, range: '5y' })
    expect(views.map(v => v.name)).toEqual(['Other', 'my view'])
    expect(views[1].range).toBe('5y')
  })
  it('an empty name saves nothing; the list is capped', () => {
    expect(saveView([], '   ', spec)).toEqual([])
    let views = []
    for (let i = 0; i < MAX_VIEWS + 3; i += 1) views = saveView(views, `v${i}`, spec)
    expect(views).toHaveLength(MAX_VIEWS)
  })
  it('read drops malformed entries and unknown series', () => {
    const raw = [null, { name: 'a', selected: ['x', 'pct_above_50sma'] }, { name: '', selected: ['pct_above_50sma'] }, { name: 'b', selected: ['x'] }]
    expect(readViews(raw, k => k !== 'x')).toEqual([{ name: 'a', selected: ['pct_above_50sma'] }])
    expect(readViews('nope')).toEqual([])
  })
  it('delete', () => {
    expect(deleteView([{ name: 'a' }, { name: 'b' }], 'a')).toEqual([{ name: 'b' }])
  })
})
