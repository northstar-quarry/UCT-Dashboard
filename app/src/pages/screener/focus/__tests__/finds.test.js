// What is typed into a search over filters or columns, and what it finds: the page's own words for a thing are not the ones a trader types.
import { describe, expect, test } from 'vitest'
import { COLUMN_DEFS } from '../../columnDefs'
import { finds } from '../finds'
import { bareName } from '../plainWords'

// By the page's name, its header in a table and its key, as the searches ask.
const found = typed => { const is = finds(typed); return Object.keys(COLUMN_DEFS).filter(k => is(bareName(k), COLUMN_DEFS[k].label, k)) }

describe('finds', () => {
  test('the words traders type find the column that is meant, whatever the page calls it', () => {
    for (const [typed, ...keys] of [
      ['adr', 'adr_pct', 'adr_pct_1w'], ['ATR', 'atr_pct', 'atr_ext_sma50'], ['rvol', 'rvol_live', 'vol_ratio'], ['relative volume', 'rvol_live', 'vol_ratio'],
      ['sma50', 'pct_vs_sma50', 'atr_ext_sma50', 'sma50_rising'], ['50 sma', 'above_50sma', 'pct_vs_sma50'], ['MA50', 'pct_vs_sma50'], ['200 ma', 'pct_vs_sma200', 'sma200_rising'],
      ['50 day', 'above_50sma', 'pct_vs_sma50'], ['ema 20', 'pct_vs_ema20', 'ema20_rising'], ['21 ema', 'pct_vs_ema21', 'atr_ext_ema21'], ['moving average', 'pct_vs_sma20', 'pct_vs_ema10', 'above_50sma'],
      ['52 week high', 'dist_52w_high_pct', 'new_52w_high'], ['high 52w', 'dist_52w_high_pct'], ['premarket', 'premarket_price', 'premarket_chg_pct'], ['pre-market', 'premarket_price'], ['after hours', 'premarket_price'], ['average volume', 'avg_volume_30d'],
    ]) expect(found(typed), typed).toEqual(expect.arrayContaining(keys))
  })
  test('it stays with what was typed', () => {
    expect(found('sma50')).not.toContain('pct_vs_sma200')
    expect(found('ema 20')).not.toContain('pct_vs_ema8')
    expect(found('rvol')).not.toContain('price')
    expect(found('no such thing')).toEqual([])
    expect([finds('hr')('Three month change', 'chg_3m'), finds('hang onth')('Three month change', 'chg_3m')]).toEqual([true, true]) // inside the name shown, as before
    expect(finds('hg')('Change today', 'chg_pct_1d')).toBe(false) // never inside one that is not
    expect([finds('uct50')('UCT 50'), finds('uct50')('UCT 20'), finds('ema5')('vs 50-day avg', 'pct_vs_sma50')]).toEqual([true, false, false]) // a number may stand away from its letters
  })
  test('a sign is looked for as it stands, and nothing typed finds everything', () => {
    expect([finds('%')('ADR %'), finds('%')('Price'), finds('-')('52-week high'), finds('(')('Price'), finds('p/e')('Forward P/E'), finds('p/e')('Price to earnings')]).toEqual([true, false, true, false, true, false])
    for (const none of ['', '   ', null, undefined]) expect(finds(none)('Price')).toBe(true)
    expect(finds('price')(null, undefined, 'price')).toBe(true)
  })
})
