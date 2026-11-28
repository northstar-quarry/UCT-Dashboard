// ECOS's pure half: the symbol and span words, the URLs, the picker from the catalog, the series read (a null is a
// break, never 0), the credit line, and the 404 told apart (catalog: switched off; series: that series).
import { describe, it, expect } from 'vitest'
import {
  ECOS_DEFAULT_SYMBOL, ecosCatalog, ecosCommandArgs, ecosFailure, ecosRead, ecosSeriesUrl, parseEconSymbol,
} from './econSeriesModel'

const META = (sym, over = {}) => ({ symbol: sym, name: `${sym} name`, short_name: `${sym} short`, category: 'Employment & Labor', frequency: 'M',
  units: { display: 'percent', fmt: 'pct1', scale: 1 }, source: { agency: 'U.S. Bureau of Labor Statistics', attribution_key: 'bls', official_url: 'https://www.bls.gov/' },
  derivation: null, history_start: '1948-01', ...over })
const CATALOG = { series: [META('USUNRATE'), META('USCPIYOY', { category: 'Inflation & Prices' }), META('USICSA', { short_name: 'Initial claims' }), { nope: 1 }],
  attributions: { bls: { agency: 'U.S. Bureau of Labor Statistics', text: 'Source: BLS, {data_name}, accessed {access_date}.' } } }
const pt = (t, v, ps, pe) => [t, v, ps, pe, null]
const SERIES = (over = {}) => ({ symbol: 'USUNRATE', meta: META('USUNRATE'), columns: ['t', 'v', 'ps', 'pe', 'pit'], retrieved_at: 1925000000, points: [
  pt(1900000000, 4.1, '2030-01-01', '2030-01-31'), pt(1902000000, null, '2030-02-01', '2030-02-28'),
  pt(1904000000, 4.3, '2030-03-01', '2030-03-31'), pt(1906000000, 4.0, '2030-04-01', '2030-04-30'),
], currentness: null, ...over })

describe('ECOS words and urls', () => {
  it('a series symbol starts US and is five or more characters; tickers like USB are not series', () => {
    expect(parseEconSymbol('usunrate')).toBe('USUNRATE')
    for (const no of ['USB', 'USFD', 'USLM', 'NVDA', '10Y', '', 'US']) expect(parseEconSymbol(no)).toBeNull()
    expect(parseEconSymbol('usm2')).toBe('USM2')
  })

  it('the command words: the default symbol and span are the bare command', () => {
    expect(ecosCommandArgs({ symbol: ECOS_DEFAULT_SYMBOL, span: '10Y' })).toEqual([])
    expect(ecosCommandArgs({ symbol: 'USUNRATE', span: '20Y' })).toEqual(['USUNRATE', '20Y'])
    expect(ecosCommandArgs({ symbol: 'junk', span: 'HISTORY' })).toEqual(['HISTORY'])
    expect(ecosSeriesUrl('USUNRATE', '1Y', '2031-03-03')).toBe('/api/econ/series/USUNRATE?start=2030-03-03')
    expect(ecosSeriesUrl('USUNRATE', 'HISTORY', '2031-03-03')).toBe('/api/econ/series/USUNRATE')
  })

  it('the picker: categories and names A to Z; a malformed row is left out', () => {
    const c = ecosCatalog(CATALOG)
    expect(c.count).toBe(3)
    expect(c.picker.map((g) => g.category)).toEqual(['Employment & Labor', 'Inflation & Prices'])
    expect(c.picker[0].series.map((s) => s.name)).toEqual(['Initial claims', 'USUNRATE short'])
    expect(ecosCatalog({ series: 'x' })).toBeNull()
  })
})

describe('ECOS reads a series', () => {
  it('the latest value through the econ grammar; a null period is a break, never 0', () => {
    const v = ecosRead(SERIES(), { symbol: 'USUNRATE', span: '5Y', catalog: ecosCatalog(CATALOG), today: '2031-03-03' })
    expect(v.state).toBe('ok')
    expect(v.latest.text).toBe('4.0%')
    expect(v.chart.min).toBe(4)
    expect(v.chart.series[0].path.match(/M/g)).toHaveLength(2)
    expect(v.words).toContain('1 period has no value')
    expect(v.credits).toHaveLength(1)
    expect(v.credits[0].text).toContain('Source: BLS, USUNRATE name')
    expect(v.derived).toBe(false)
  })

  it('no value in the span is "empty"; another series\' answer is not the shape', () => {
    expect(ecosRead(SERIES({ points: [pt(1900000000, null, '2030-01-01', '2030-01-31')] }), { symbol: 'USUNRATE' }).state).toBe('empty')
    expect(ecosRead(SERIES(), { symbol: 'USICSA' }).state).toBe('bad_shape')
    expect(ecosRead({ nope: 1 }, { symbol: 'USUNRATE' }).state).toBe('bad_shape')
  })

  it('a 404 on the catalog is the switched-off server; on a series it is that series', () => {
    expect(ecosFailure({ status: 404 })).toMatchObject({ state: 'off', kind: 'locked', retry: false })
    expect(ecosFailure({ status: 404 }, { which: 'series' })).toMatchObject({ state: 'not_held', kind: 'empty' })
    expect(ecosFailure({ status: 403 })).toMatchObject({ state: 'plan' })
  })
})
