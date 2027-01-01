// app/src/components/chart/engine/formulaDataReads.test.js
//
// ─── ⭐⭐ E106 (2026-11-28) — THE FORMULA DATA VOCABULARY, DERIVED FROM THE ENGINE'S OWN SERVED LISTS ────────────────
//
// `ast/formulaDataReads.json` is what a FORMULA may read beyond price: each entry a ticker the host evaluator already
// supplies with its point-in-time placement and masks (`pineFinancial.js`, `pineEvents.js`, `pineBreadth.js`), the
// words a member reads it back in, and the chart timeframes it is served on. ⛔ NEVER HAND-TYPED: this rail derives every
// entry from those modules (the served financial ids and periods, the event fields that read a value and the timeframes
// their witness rows cover, the breadth spellings the daily witness covers) and fails, by ticker, when the committed file
// and the derivation disagree. Regenerate: WRITE_FORMULA_DATA_READS=1 npx vitest run src/components/chart/engine/formulaDataReads.test.js
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import CATALOG from './pineDataCatalog.json'
import COMMITTED from './ast/formulaDataReads.json'
import COMMITTED_UCT from './ast/formulaDataReadsUct.json'
import { EVENT_FIELDS } from './pineEvents.js'
import { FINANCIAL_TIMEFRAMES, financialReadOf, financialOtherSymbolServed } from './pineFinancial.js'
import { BREADTH_SPELLINGS, BREADTH_DAILY_WITNESS } from './pineBreadth.js'
import { eventRowOf, eventRowServes } from './otherSymbols.js'
import { FORMULA_DATA_READS } from './ast/parse.js'

const FILE = path.resolve(process.cwd(), 'src/components/chart/engine/ast/formulaDataReads.json')
const FIN_WORDS = {
  TOTAL_REVENUE: 'revenue', EARNINGS_PER_SHARE_DILUTED: 'diluted earnings per share', TOTAL_EQUITY: "shareholders' equity",
  TOTAL_SHARES_OUTSTANDING: 'shares outstanding', FREE_CASH_FLOW: 'free cash flow',
  // ⭐ fundamentals depth (2026-11-30)
  NET_INCOME: 'net income', TOTAL_ASSETS: 'total assets', TOTAL_LIABILITIES: 'total liabilities',
  GROSS_MARGIN: 'gross margin (percent)', OPERATING_MARGIN: 'operating margin (percent)', NET_MARGIN: 'net margin (percent)',
  RETURN_ON_EQUITY: 'return on equity (percent, net income over average equity)',
  UCT_ATM_IV: 'at-the-money implied volatility, annualised, in percent', UCT_ATM_STRADDLE_PCT: 'front at-the-money straddle (percent of price)', UCT_SHORT_INTEREST: 'short interest (shares)',
  UCT_MARKET_TIDE_NET: "market tide's net options premium (calls less puts)",
  UCT_MARKET_TIDE_CALLS: "market tide's net call premium", UCT_MARKET_TIDE_PUTS: "market tide's net put premium",
  UCT_DAYS_TO_COVER: 'days to cover', UCT_SHORT_VOLUME_RATIO: 'short volume ratio (percent of the day\'s volume)',
  // ⭐⭐ E106 Units 5-7 (2026-11-29)
  UCT_RS_RATING: 'UCT RS Rating', UCT_UCT20_MEMBER: 'UCT 20 membership (1 on the list, 0 off it)',
  UCT_EXPOSURE: 'UCT Exposure Rating (regime score)',
  UCT_EPS_ESTIMATE_NEXT_Q: 'consensus EPS estimate for the next fiscal quarter',
  UCT_EPS_REVISION_30D: 'EPS estimate revision over 30 days (percent)',
  UCT_INSIDER_NET: 'net insider buying (dollars filed, purchases less sales)',
  UCT_INSIDER_BUYS: 'insider buys (dollars of purchases filed: above 0 on a session insiders are seen to have bought)', UCT_INSIDER_SALES: 'insider sells (dollars of sales filed: above 0 on a session insiders are seen to have sold)',
  UCT_NEWS_COUNT: 'company news count (items that session)',
  UCT_GEX_CALL_WALL: 'GEX call wall', UCT_GEX_PUT_WALL: 'GEX put wall', UCT_GEX_ZERO_GAMMA: 'GEX zero gamma level',
  UCT_DARK_POOL_LEVEL: 'dark-pool zone price', UCT_DARK_POOL_ZONE_LOW: 'dark-pool zone low',
  UCT_DARK_POOL_ZONE_HIGH: 'dark-pool zone high', UCT_MAX_PAIN: 'max pain strike',
  UCT_CONGRESS_BUYS: 'trades bought by members of Congress, disclosed that session', UCT_CONGRESS_SELLS: 'trades sold by members of Congress, disclosed that session',
  // (2026-12-31) and, for a program, the lists behind them (`bar.congress()`, `bar.segments()`, `bar.calls()`)
  UCT_CONGRESS_NOW: 'trades by members of Congress disclosed in the last 90 days', UCT_SEGMENTS_NOW: "largest segment's share of revenue",
  UCT_CALLS_NOW: 'words spoken on the newest earnings call',
  // and `bar.headlines()`, `bar.blocks()`, `bar.prints()`, `bar.holders()`, `bar.chain()`
  UCT_DAYS_SINCE_IPO: 'calendar days since the symbol first traded (its IPO)',
  UCT_HEADLINES_NOW: 'company headlines in the last 30 days', UCT_BLOCKS_NOW: 'price of the largest dark-pool block held',
  UCT_PRINTS_NOW: 'premium of the largest options-flow print in 60 days', UCT_HOLDERS_NOW: 'percent held by the ten largest institutional holders',
  UCT_CHAIN_NOW: 'expected move into the front options expiration (percent)',
  UCT_OPTIONS_NOW: 'busiest option strike',   // (2026-12-30) and, for a program, every strike of it (`bar.options()`)
  // ⭐⭐ E106 Part I2 (2026-11-30): the macro series UCT already pulls (`pine_financial_econ`)
  UCT_US10Y_YIELD: '10-year US Treasury yield (percent)', UCT_US2Y_YIELD: '2-year US Treasury yield (percent)',
  UCT_US10Y2Y_SPREAD: '10-year less 2-year Treasury yield spread (percentage points)',
  UCT_FED_FUNDS_RATE: 'effective federal funds rate (percent)', UCT_CPI_YOY: 'CPI year over year (percent)',
  UCT_UNEMPLOYMENT_RATE: 'unemployment rate (percent)', UCT_INITIAL_CLAIMS: 'initial jobless claims',
  // ⭐⭐ E107 (2026-11-30): earnings as events
  UCT_NEXT_EARNINGS_DAYS: 'days until the next scheduled earnings report', UCT_NEXT_EARNINGS_DATE: 'next scheduled earnings report date',
  UCT_NEXT_EARNINGS_SESSION: 'session of the next scheduled earnings report (1 before the open, 2 after the close)',
  UCT_EARNINGS_EPS_ACTUAL: 'reported earnings per share (actual)', UCT_EARNINGS_EPS_ESTIMATE: 'earnings per share estimate',
  UCT_EARNINGS_EPS_SURPRISE: 'earnings per share surprise (percent of the estimate)', UCT_EARNINGS_REVENUE_ACTUAL: 'reported revenue (actual)',
  UCT_EARNINGS_REVENUE_ESTIMATE: 'revenue estimate', UCT_EARNINGS_REVENUE_SURPRISE: 'revenue surprise (percent of the estimate)',
  UCT_EARNINGS_DAYS_SINCE: 'calendar days since the report', UCT_EARNINGS_GAP_PCT: 'earnings gap (percent)',
  UCT_LATEST_EARNINGS_DAYS_SINCE: 'calendar days since the latest earnings report',
  // ⭐⭐ E108 (2026-11-30): open interest, analyst ratings, 13F ownership, news sentiment (`pine_financial_more`)
  UCT_CALL_OI: 'call open interest (contracts)', UCT_PUT_OI: 'put open interest (contracts)',
  UCT_PUT_CALL_OI_RATIO: 'put/call open interest ratio',
  UCT_ANALYST_UPGRADES: 'analyst upgrades (that session)', UCT_ANALYST_DOWNGRADES: 'analyst downgrades (that session)',
  UCT_ANALYST_RATING: 'analyst consensus rating (5 strong buy to 1 strong sell)',
  UCT_PRICE_TARGET: 'analyst consensus price target',
  UCT_13F_HOLDERS: 'institutional holders (13F)', UCT_13F_SHARES: 'shares held by institutions (13F)',
  UCT_13F_SHARES_CHANGE: 'quarter-over-quarter change in institutional shares (percent, 13F)',
  UCT_NEWS_SENTIMENT: 'news sentiment (bullish less bearish news items that session)',
  UCT_LAST_EARNINGS_SESSION: 'earnings report session (1 before the open, 2 after the close)',
  // ⭐⭐ D3-B (2026-12-01): a symbol's dark-pool block prints per session (`pine_financial_more.dp_points`)
  UCT_DP_NOTIONAL: 'dark-pool block notional (dollars of $4M-plus off-exchange prints that session)',
  UCT_DP_PRINTS: 'dark-pool block prints (count of $4M-plus off-exchange prints that session)',
  // ⭐⭐ D3-C (2026-12-01): the current levels as UCT recorded them after each close (`level_history`)
  UCT_GEX_CALL_WALL_RECORDED: 'GEX call wall, as recorded', UCT_GEX_PUT_WALL_RECORDED: 'GEX put wall, as recorded',
  UCT_GEX_ZERO_GAMMA_RECORDED: 'GEX zero gamma level, as recorded',
  UCT_DARK_POOL_LEVEL_RECORDED: 'dark-pool zone price, as recorded',
  UCT_DARK_POOL_ZONE_LOW_RECORDED: 'dark-pool zone low, as recorded',
  UCT_DARK_POOL_ZONE_HIGH_RECORDED: 'dark-pool zone high, as recorded',
  UCT_MAX_PAIN_RECORDED: 'max pain strike, as recorded',
}
const REPORT_BACK = (k) => `the earnings report ${k} before the latest one, as UCT knew it on each bar`
const PERIOD_WORDS = { FQ: 'quarterly', TTM: 'trailing twelve months', FY: 'fiscal year', D: 'daily' }
// ⭐ fundamentals depth (2026-11-30): how far back each lag form reads, in a member's words
const QUARTERS_BACK = ['', 'one quarter before the latest one', 'two quarters before the latest one',
  'three quarters before the latest one', 'a year earlier (four quarters before the latest one)',
  'five quarters before the latest one', 'six quarters before the latest one', 'seven quarters before the latest one',
  'two years earlier (eight quarters before the latest one)']
const YEARS_BACK = ['', 'one fiscal year before the latest one reported', 'two fiscal years before the latest one reported',
  'three fiscal years before the latest one reported']
const EVENT_WORDS = {
  EA: 'the latest reported earnings per share (actual)', EE: 'the latest earnings per share estimate',
  DG: 'the latest cash dividend per share (gross, on its ex-date)', SN: "the latest split's numerator",
  SD: "the latest split's denominator",
}

export function deriveFormulaDataReads() {
  const reads = []
  const fin = CATALOG.families.financial
  for (const [id, spec] of Object.entries(fin.fields)) {
    if (id === '_' || !spec || typeof spec !== 'object') continue
    for (const period of Object.keys(spec.periods || {})) {
      const letter = fin.periods[period] && fin.periods[period].letter
      const ticker = `EV-F${spec.code}-${letter}0`
      const read = financialReadOf(ticker)
      if (!read || read.refused) continue
      const said = spec.disclosure || fin.disclosure.replace(/ not TradingView's\.$/, '').replace(/,$/, '')
      // ⭐⭐ E107: a field read one earnings report at a time is served on the charts its catalog row names (a derived one
      // on daily charts only), as the latest report and as each of `reportLag` reports before it
      const charts = Array.isArray(spec.charts) ? [...spec.charts] : [...FINANCIAL_TIMEFRAMES]
      if (spec.reportLag) {
        // ⭐⭐ (2026-11-30) and readable for ANOTHER symbol (`EV-FRA-D0@NVDA`) where `financialOtherSymbolServed` says so
        const other = financialOtherSymbolServed(spec) ? { otherSymbol: true } : {}
        reads.push({ ticker, family: 'financial', field: id, period, venue: '@event',
          words: `${FIN_WORDS[id] || id}, for the latest earnings report (${said})`, charts, ...other })
        for (let k = 1; k <= spec.reportLag; k += 1) {
          const back = `EV-F${spec.code}-DB${k}`
          if (!financialReadOf(back) || financialReadOf(back).refused) continue
          reads.push({ ticker: back, family: 'financial', field: id, period, venue: '@event',
            words: `${FIN_WORDS[id] || id}, for ${REPORT_BACK(k)} (${said})`, charts, ...other })
        }
        continue
      }
      reads.push({ ticker, family: 'financial', field: id, period, venue: '@event',
        // ⭐ Unit 3: a field from another UCT store carries its own disclosure (the options log)
        // ⭐⭐ Unit 7: a CURRENT level says so in its words and carries `current` (both gates refuse its past values)
        words: `${spec.current ? 'the current' : `the latest ${PERIOD_WORDS[period] || period}`} ${FIN_WORDS[id] || id} (${said})`,
        charts, ...(spec.current ? { current: true } : {}) })
      // ⭐⭐ E106 (2026-11-29) — the lag form (`lagFinancialField`): an earlier quarter (1 to 8 back) of a quarterly or
      // trailing figure of a filing, or an earlier fiscal year (1 to 3 back) of a fiscal-year figure (never a daily
      // store's field)
      const backs = letter === 'Q' || letter === 'T' ? QUARTERS_BACK : letter === 'Y' ? YEARS_BACK : []
      for (const [k, when] of backs.map((w, i) => [i, w]).slice(1)) {
        const lagged = `EV-F${spec.code}-${letter}B${k}`
        if (!financialReadOf(lagged) || financialReadOf(lagged).refused) continue
        reads.push({ ticker: lagged, family: 'financial', field: id, period, venue: '@event',
          words: `the ${PERIOD_WORDS[period] || period} ${FIN_WORDS[id] || id} ${when}, as UCT knew it on each bar (${spec.disclosure || fin.disclosure.replace(/ not TradingView's\.$/, '').replace(/,$/, '')})`,
          charts: [...FINANCIAL_TIMEFRAMES] })
      }
    }
  }
  for (const [code, f] of Object.entries(EVENT_FIELDS)) {
    if (!f.value || f.refused) continue
    const charts = ['D', 'W', 'M'].filter((tf) => eventRowServes(eventRowOf(f.family), tf))
    if (!charts.length) continue
    reads.push({ ticker: `EV-${code}-00`, family: f.family, field: f.field, period: null, venue: '@event',
      words: `${EVENT_WORDS[code] || f.field} (${CATALOG.families[f.family].disclosure.replace(/ not TradingView's\.$/, '').replace(/,$/, '')})`,
      charts })
  }
  for (const spelling of BREADTH_DAILY_WITNESS.spellings) {
    const s = BREADTH_SPELLINGS[spelling]
    if (!s) continue
    reads.push({ ticker: spelling, family: 'breadth', field: spelling, period: null, venue: 'USI',
      words: `${s.exchange} ${s.what} (UCT's own breadth counts, which differ from the exchange's official figures)`,
      charts: ['D'] })
  }
  return reads.sort((a, b) => (a.ticker < b.ticker ? -1 : 1))
}

describe('the formula data vocabulary', () => {
  const derived = deriveFormulaDataReads()
  it('is the derivation, entry for entry (regenerate with WRITE_FORMULA_DATA_READS=1)', () => {
    if (process.env.WRITE_FORMULA_DATA_READS === '1') {
      const doc = { _: COMMITTED._, reads: derived }
      fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) +'\n')
      return
    }
    expect(COMMITTED.reads).toEqual(derived)
  })
  it('is not vacuous: every family is represented and every entry is served on a chart', () => {
    const families = new Set(derived.map((r) => r.family))
    for (const f of ['financial', 'earnings', 'dividends', 'breadth']) expect(families.has(f), f).toBe(true)
    for (const r of derived) expect(r.charts.length, r.ticker).toBeGreaterThan(0)
  })
  it('the grammar reads the same entries (`parse.js::FORMULA_DATA_READS`)', () => {
    // ⭐ Unit 2: the two generated halves (this file's and the server registry's, `formula_data_reads_uct.py`)
    const both = [...COMMITTED.reads, ...COMMITTED_UCT.reads].map((r) => r.ticker)
    expect(new Set(both).size, 'a ticker in both halves').toBe(both.length)
    expect(Object.keys(FORMULA_DATA_READS).sort()).toEqual(both.sort())
    for (const r of COMMITTED_UCT.reads) expect(r.venue, r.ticker).toBe('bars')
  })
})
