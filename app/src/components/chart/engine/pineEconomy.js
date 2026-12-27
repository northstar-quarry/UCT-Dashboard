// app/src/components/chart/engine/pineEconomy.js
//
// ─── ⭐⭐ (2026-12-27) THE ECONOMIC SERIES A SCRIPT READS BY TRADINGVIEW'S NAME ───────────────────────────────────────
//
// `request.security("FRED:WALCL", …)`, `"ECONOMICS:USCBBS"`, `"FRED:M2SL"`: UCT holds these series from the St. Louis Fed's own record of
// every value as it was published (`api/services/fred_series.py`). They ride the breadth supply (one value for each session, its close only:
// `pineBreadth.js`), under keys no exchange name can spell (`FRED.WALCL`).
// MEASURED (hist-check-916, NYSE:RDDT 1D, 694 bars, 38 names): the VALUES are the same, in whole dollars or persons on TradingView (M2SL
// 23,623,400,000,000), and `ECONOMICS:USCBBS` / `USM2` / `USUR` / `USINTR` are WALCL / M2SL / UNRATE / DFEDTARU. The PLACE differs: TradingView
// draws a month's figure from the first days of that month (September 2024's fed funds average on 3 September), weeks before it was known.
// UCT draws each from the session after it was published, so no script is shown a figure early, and the note says so.

const S = (id, what, every) => [`FRED.${id}`, Object.freeze({ exchange: 'FRED', universe: 'fred', metric: id, what, every, closeOnly: true })]
/** ⛔ The same list the server reads (`api/services/pine_breadth.py::ECONOMY`, railed equal), each measured beside ours or listed there. */
export const ECONOMY_SPELLINGS = Object.freeze(Object.fromEntries([
  S('WALCL', 'the Federal Reserve\'s total assets', 'week'), S('RRPONTSYD', 'overnight reverse repurchase agreements at the Fed', 'day'),
  S('WTREGEN', 'the Treasury\'s cash account at the Fed', 'week'), S('WRESBAL', 'bank reserves at the Fed', 'week'),
  S('M2SL', 'the M2 money stock', 'month'), S('M2', 'the M2 money stock', 'week'), S('M1SL', 'the M1 money stock', 'month'),
  S('CPIAUCSL', 'the consumer price index', 'month'), S('UNRATE', 'the unemployment rate', 'month'), S('PAYEMS', 'nonfarm payrolls', 'month'),
  S('GDP', 'gross domestic product', 'quarter'), S('GDPC1', 'real gross domestic product', 'quarter'), S('RSAFS', 'retail sales', 'month'),
  S('JTSJOL', 'job openings', 'month'), S('FEDFUNDS', 'the month\'s average fed funds rate', 'month'), S('DFF', 'the fed funds rate', 'day'),
  S('DFEDTARU', 'the top of the Fed\'s target range', 'day'), S('SOFR', 'the Secured Overnight Financing Rate', 'day'),
  S('DGS2', 'the 2-year Treasury yield', 'day'), S('DGS3MO', 'the 3-month Treasury yield', 'day'), S('DGS10', 'the 10-year Treasury yield', 'day'),
  S('T10Y2Y', 'the 10-year Treasury yield less the 2-year', 'day'), S('T10Y3M', 'the 10-year Treasury yield less the 3-month', 'day'),
  S('DFII10', 'the 10-year real yield', 'day'), S('T10YIE', 'the 10-year breakeven inflation rate', 'day'),
  S('DTWEXBGS', 'the broad US dollar index', 'day'), S('BAMLH0A0HYM2', 'the high-yield credit spread', 'day'),
  S('NFCI', 'the Chicago Fed\'s financial conditions index', 'week'), S('STLFSI4', 'the St. Louis Fed\'s financial stress index', 'week'),
  S('MORTGAGE30US', 'the 30-year mortgage rate', 'week'), S('DCOILWTICO', 'the WTI crude oil spot price', 'day'),
]))
/**
 * ⭐ (hist-check-944) The market's own quotes of three Treasury yields, read as the Treasury's daily yield of the same maturity. MEASURED over 694
 * sessions of NYSE:RDDT: apart by 0.010 (10-year), 0.014 (2-year) and 0.055 (3-month, quoted on another basis) of a percentage point on average for the
 * same day; UCT draws the figure from the session after it was published. The note says it is not the quote.
 */
const YIELD_QUOTES = Object.freeze({ 'TVC:US10Y': 'FRED.DGS10', US10Y: 'FRED.DGS10', 'TVC:US02Y': 'FRED.DGS2', US02Y: 'FRED.DGS2', 'TVC:US03MY': 'FRED.DGS3MO' })
const YIELD_APART = Object.freeze({ 'FRED.DGS10': '0.01', 'FRED.DGS2': '0.014', 'FRED.DGS3MO': '0.055' })
/** TradingView's names for them: `FRED:<id>`, its own economic names, and the two it opens written bare (hist-check-916). */
export const ECONOMY_NAMES = Object.freeze({
  ...Object.fromEntries(Object.keys(ECONOMY_SPELLINGS).map((k) => [k.replace('.', ':'), k])),
  'ECONOMICS:USCBBS': 'FRED.WALCL', 'ECONOMICS:USM2': 'FRED.M2SL', 'ECONOMICS:USUR': 'FRED.UNRATE', 'ECONOMICS:USINTR': 'FRED.DFEDTARU',
  USCBBS: 'FRED.WALCL', WALCL: 'FRED.WALCL', ...YIELD_QUOTES,
})
/** Why their rows are served (`requestWitnesses.json`, `ruled`). */
export const ECONOMY_RULING = 'measured 2026-12-27 (hist-check-916): the same published values, each from the session after it was published'
export const isEconomyBase = (base) => typeof base === 'string' && Object.hasOwn(ECONOMY_SPELLINGS, base)
/** The St. Louis Fed's own sentence, shown with its values (`api/services/econ/licensing.py::FRED_NOTICE`, railed equal). */
export const FRED_NOTICE = 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.'
/** The member's note for a script that reads one. */
export function economySourceNote(said, base) {
  const spec = ECONOMY_SPELLINGS[base]
  if (Object.hasOwn(YIELD_QUOTES, said)) {
    return `This script reads \`${said}\`, the market's own quote of that yield, which UCT does not hold. It uses ${spec.what} the Treasury publishes once a `
      + `day, from the St. Louis Fed (FRED), each value from the session after it was published. For the same day the two were ${YIELD_APART[base]} of a percentage `
      + `point apart on average over the 694 sessions measured, so the values differ a little. \`${said}\` holds one value for each session, its close; its open, `
      + `high and low read \`na\`. ${FRED_NOTICE}`
  }
  const early = spec.every === 'day' ? '' : ` TradingView draws a ${spec.every}'s figure from the ${spec.every} it measures, before it was published, so a `
    + 'signal there can look earlier than anyone could have acted on it.'
  return `This script reads \`${said}\`. It uses the same series, ${spec.what}, from the St. Louis Fed (FRED): each value from the session after it was `
    + `published, never a later revision on an earlier date.${early} \`${said}\` holds one value for each session, its close; its open, high and low read \`na\`. ${FRED_NOTICE}`
}
