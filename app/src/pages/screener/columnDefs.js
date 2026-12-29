// Column formatters + heat-map classifiers for the results table.
// NOTE: margins / growth / roe / roa / dividend_yield are stored as PERCENT
// numbers by the snapshot builder (e.g. 25.0 == 25%), so format directly.
//
// ── `desc` — the member-facing honesty text, and who renders it ──
// An OPTIONAL field on a column. It is the sentence that keeps a member from
// misreading the number: the $4M dark-pool block floor, the pattern-ENGINE vs
// cheap-heuristic scale split, the three-way-ambiguous blank, the
// classified-only denominator on options bull %, the ANALYST ESTIMATE
// disclosure on 5-year forward EPS.
//
// ⭐ ONE READER, TWO SURFACES: `shell/ColumnDesc.jsx`. It renders the results
// column header (`VirtualResults`) AND the filter control (`FilterControl`,
// joined on filter.key === column key), so the text a member reads while
// setting a threshold is byte-identical to the one beside the cell. Until
// 2026-08-23 the only consumer was a native `title` on the header — hover-only,
// keyboard-unreachable, and truncated by the OS on the long ones, which is to
// say these strings protected nobody.
//
// ⛔ A COLUMN WITHOUT ONE RENDERS NO AFFORDANCE. `ColumnDesc` returns null on a
// missing/blank `desc` rather than opening an empty box. Most columns have none
// (55 of 157 carry one at 2026-08-24, up from 18 — the accuracy wave wrote the
// fundamentals, valuation and bar-shape families) and that gap closes by
// writing the text HERE — never by having the surface improvise one.
// ⛔ `columnDescCoverage.test.js` is the RATCHET: it names the columns that
// must carry text and holds the count, so this number can only go up.

import { formatCompact, formatNumber } from '../../lib/presentation/presentationPrimitives'

// `descFor` and the trigger's width live in this component-free module so both
// the affordance and the layout that reserves room for it read ONE value.
export const descFor = key => {
  const d = COLUMN_DEFS[key]?.desc
  return typeof d === 'string' && d.trim() ? d.trim() : null
}
export const DESC_TRIGGER_W = 20
const pct = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
const pctPlain = (d = 0) => v => v == null ? '—' : `${v.toFixed(d)}%`
const usd = v => v == null ? '—'
  : `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
// TERM-066: the K/M/B/T decision lives in lib/presentation (formatCompact); each column passes
// the ladder it already had, so what a member reads does not move. The only differences are
// values no row carries: a cap under $1M now prints whole dollars instead of "$0M"/"$1M", and
// a non-number is an em dash instead of "$NaNM". Pinned in columnDefs.compact.test.js.
const CAP_TIERS = [
  { at: 1e12, suffix: 'T', decimals: 1 },
  { at: 1e9, suffix: 'B', decimals: 0 },
  { at: 1e6, suffix: 'M', decimals: 0 },
]
const cap = v => v == null ? '—' : formatCompact(v, { tiers: CAP_TIERS, prefix: '$' })
const num = (d = 1) => v => v == null ? '—' : v.toFixed(d)
const heatPos = v => v == null ? '' : v > 2 ? 'g' : v < -2 ? 'r' : ''
const heatRs = v => v == null ? '' : v >= 80 ? 'g' : v >= 60 ? 'g1' : ''
const bool = v => v == null ? '—' : v ? '✓' : '—'
// TRI-STATE, and the difference from `bool` is the whole point: `bool` renders 0
// and null identically (an em dash), which is correct only where "false" is not a
// fact worth stating. On a column where 0 means "we looked and the answer is no"
// and null means "we never looked", `bool` would print a confident no as a blank.
// Reach for `tri` on any nullable flag; reach for `bool` only when a 0 carries no
// information the reader needs.
const tri = v => v == null ? '—' : v ? '✓' : '✗'
const DOLLAR_VOL_TIERS = [
  { at: 1e9, suffix: 'B', decimals: 1 },
  { at: 1e6, suffix: 'M', decimals: 0 },
  { at: 1e3, suffix: 'K', decimals: 0 },
]
const dollarVol = v => v == null ? '—' : formatCompact(v, { tiers: DOLLAR_VOL_TIERS, prefix: '$' })
// shares, not dollars — avg_volume_30d is a descriptive filter, not a $ column
const SHARES_TIERS = [
  { at: 1e6, suffix: 'M', decimals: 1 },
  { at: 1e3, suffix: 'K', decimals: 0 },
]
const shares = v => v == null ? '—' : formatCompact(v, { tiers: SHARES_TIERS })
// signed dollars — opt_net_premium_* goes negative (bear premium exceeded
// bull); dollarVol above carries no "+" for the bull side. Null stays an em dash.
const NET_USD_TIERS = [
  { at: 1e9, suffix: 'B', decimals: 1 },
  { at: 1e6, suffix: 'M', decimals: 1 },
  { at: 1e3, suffix: 'K', decimals: 0 },
]
const netUsd = v => {
  if (v == null) return '—'
  const s = formatCompact(Math.abs(v), { tiers: NET_USD_TIERS, prefix: '$' })
  return `${v < 0 ? '-' : '+'}${s}`
}
// ── UCT Relative Strength (Phase 2a, unit 2a-08) ──
// A flag prints "Yes" at 1 and an em dash otherwise (the unit's spec: 0/1 →
// Yes / —). A stored 0 is "we looked, no" and NULL "the window was short"; the
// filter's Yes/No control is where the two are told apart, the cell stays quiet.
const yesDash = v => v == null ? '—' : v ? 'Yes' : '—'
// The Setup label and its flags (UCT RS screens): the stored key -> the words a member reads. The same
// words as `rs_setup.SETUP_LABELS` on the server (tests/test_rs_screens_u4_registration.py).
const RS_SETUP_WORDS = {
  below_50: 'Below its 50-day line', extended: 'Extended', at_pivot: 'At pivot',
  pullback_8: 'Pullback to the 8-day', pullback_21: 'Pullback to the 21-day', uptrend: 'Uptrend, no setup',
  buyout_pending: 'Buyout pending', one_day_move: 'One-day move', new_issue: 'New issue',
}
// An age in sessions: "today" on the event bar itself, else "n bars ago".
const barsAgo = v => v == null ? '—' : v === 0 ? 'today' : `${v} bar${v === 1 ? '' : 's'} ago`
// A signed percent to two places: Mansfield RS is a distance from its own average.
const pctSigned2 = v => v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
// A signed whole number: a rating delta.
const signedInt = v => v == null ? '—' : `${v > 0 ? '+' : ''}${v}`
const heatSign = v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : ''
// Fundamental trends: a count of quarters, and a change in percentage points (a margin moving
// from 10% to 12% is +2.0 pts, never "+20%"). A change that rounds to zero carries no sign.
const quarters = v => v == null ? '—' : `${v} qtr${v === 1 ? '' : 's'}`
const weeks = v => v == null ? '—' : `${v} wk${v === 1 ? '' : 's'}`
const points = v => {
  if (v == null) return '—'
  const body = formatNumber(Math.abs(v), { decimals: 1 })
  const sign = Number(body) === 0 ? '' : v > 0 ? '+' : '-'
  return `${sign}${body} pts`
}
// Volume & volatility: a ratio of two falls ("0.62×": the stock fell 0.62 times as far as the index).
const ratioX = v => v == null ? '—' : `${formatNumber(v, { decimals: 2 })}×`
// A stored YYYY-MM-DD date as month-day ("11-28"): the next earnings date and the next ex-dividend date.
const monthDay = v => v ? String(v).slice(5, 10) : '—'

export const COLUMN_DEFS = {
  ticker: { label: 'Ticker', fmt: v => v },
  company: { label: 'Company', fmt: v => !v ? '—' : v.length > 24 ? `${v.slice(0, 23).trimEnd()}…` : v },
  sector: { label: 'Sector', fmt: v => v || '—' },
  market_cap: { label: 'Mkt Cap', fmt: cap,
    desc: 'Shares outstanding times price, with dual-class share counts combined. A stock whose price is more than ten sessions old shows the data provider’s own current figure instead, or a blank.' },
  price: { label: 'Price', fmt: usd },
  chg_pct_1d: { label: 'Chg%', fmt: pct, heat: heatPos },
  vol_ratio: { label: 'Vol×', fmt: v => v == null ? '—' : `${v.toFixed(1)}×`,
    desc: 'The newest session’s volume against the average of the 30 sessions BEFORE it. Today is left out of its own average, or a big day would hide its own spike. During the session, and for a while after it, the volume is what has been counted SO FAR (the newest session runs about 10% light at the median), so a ratio near 1.0 late in the day is the one to distrust. A genuine 0.00× means the stock did not trade.' },
  rvol_live: { label: 'Vol× now', fmt: v => v == null ? '—' : `${v.toFixed(1)}×`,
    desc: "Volume vs usual by now: today's volume so far against the volume this stock USUALLY has done by this minute of the session — its 30-session average daily volume times the share of a normal day's volume the market typically trades by now (a curve rebuilt each night from the most liquid names' 5-minute bars over the last 20 full sessions). A 3× name reads about 3× at 10:00 and at the close alike. Blank before 9:45 ET (the first minutes swing wildly) and outside the session; on a half-day the curve is scaled to the shorter session. One market-wide curve: a stock whose volume is unusually front- or back-loaded reads a little high or low at some times of day." },
  premarket_chg_pct: { label: 'Ext-hrs %', fmt: pct, heat: heatPos,
    desc: "Change in extended hours, from the last pre-market or after-hours trade. Before the open (4:00–9:30 ET) the change is against the prior close; after the close (to 8:00 PM ET) it is against today's close. Overnight and on weekends it shows the last after-hours trade; blank during the session. No extended-hours volume is available, so these screens cannot filter on it." },
  premarket_price: { label: 'Ext-hrs price', fmt: usd,
    desc: "The last pre-market or after-hours trade. Before the open (4:00–9:30 ET) the change is against the prior close; after the close (to 8:00 PM ET) it is against today's close. Overnight and on weekends it shows the last after-hours trade; blank during the session. No extended-hours volume is available, so these screens cannot filter on it." },
  // U5a (2026-11-09): one RS rating everywhere. The server hands this column the nightly
  // IBD-style RS Rating (the chart's UCT RS number), so it reads the same as RS Rating; the
  // hourly rank stands in only for a name with no stored rating. Copy describes the armed state.
  rs_rank: { label: 'RS', fmt: num(0), heat: heatRs, cell: 'rs',
    desc: 'The RS Rating, 1-99 (99 = strongest): the IBD-style rating the chart\'s UCT RS shows, so this column and the RS Rating column carry the same number. The 63-session return weighted 40% with the 126-, 189- and 252-session returns 20% each, ranked against every name we rate — our own coverage list minus ETFs, not the whole market. Written once a night by the 04:15 ET rating job; it does not move during the session. A name with no stored rating shows our hourly rank instead. Without a 3-month price history there is no rank.' },
  uct_composite: { label: 'UCT', fmt: num(0), heat: heatRs, cell: 'rs',
    desc: 'The house composite, 1-99: a weighted blend of six ratings — EPS, relative strength, growth, SMR, accumulation/distribution and value — momentum-first (the weights are in the methodology panel). It is renormalised over the ratings a company actually has, so a name missing one is scored on a smaller basis rather than given a zero, and two equal scores are not always the same measurement. Its relative-strength leg is ranked from the ratings store\'s own copy of the RS return, refreshed on a rolling cycle of up to six days, so it can sit a few points away from the RS column.' },
  rs_return: { label: 'RS Ret', fmt: num(2),
    desc: 'The weighted price return, in percent, that the RS rank is the percentile of: a blend of the 3-month, 6-month, 1-month and 1-week returns with the 3-month weighted heaviest (exact weights in the methodology panel). A missing period is dropped and the rest re-weighted, never filled with a zero. Not a single-window return, so it will not match any one performance column.' },
  accdis: { label: 'A/D', fmt: v => v ?? '—',
    desc: 'Accumulation / distribution grade, A (bought on volume) to E (sold on volume): up-day volume over down-day volume across the last 65 sessions, ranked against the universe and graded in fifths — A is the top 20%. When no universe ranking is available the ratio is graded on fixed cut-offs instead, and the letter does not say which. Computed from the ratings store\'s daily bars, refreshed on a rolling cycle of up to six days.' },
  pe_ttm: { label: 'P/E', fmt: num(1),
    desc: 'Price divided by the diluted earnings per share of the last four reported quarters. A loss-making company has NEGATIVE earnings and therefore a negative P/E — we publish it rather than blanking it, because "loses money" is information, but it means a plain "under 20" range will match a company earning nothing. Prefer a two-sided range with a floor above zero.' },
  pe_fwd: { label: 'Fwd P/E', fmt: num(1),
    desc: 'Price divided by the consensus forward earnings estimate. Negative means analysts expect a LOSS; the shipped "Under" presets are bounded below at zero so they cannot return those companies as cheap.' },
  peg: { label: 'PEG', fmt: num(2),
    desc: 'P/E divided by an earnings-growth rate: a valuation adjusted for how fast earnings grow, where lower is nominally cheaper. It only means something when both inputs are positive, so it is published only where the P/E it is built on is positive. A negative PEG is still shown and means shrinking earnings against a positive P/E; the ready-made ranges start at zero, so they never return one.' },
  ps: { label: 'P/S', fmt: num(1),
    desc: 'Price divided by trailing-twelve-month revenue per share. Revenue is never negative, so unlike the earnings and cash-flow multiples this one has no sign trap — but it says nothing about whether any of that revenue turns into profit.' },
  pb: { label: 'P/B', fmt: num(1),
    desc: 'Price divided by book value per share. A company that has burned through its equity has NEGATIVE book value and therefore a negative P/B; we publish it, because owing more than you own is information. That means a plain “under 1” range will match companies with no book value at all. Where the provider’s own P/B and its own book value disagree in sign, neither is published.' },
  dividend_yield: { label: 'Div', fmt: pctPlain(1),
    desc: 'TRAILING dividend yield — the last twelve months of declared dividends over the current price. A payout a US company called special is left out: it is paid once. Not a forward or indicated yield, so a company that has just raised or cut its dividend reads at the old rate until the change is twelve months old.' },
  eps_growth: { label: 'EPS Gr', fmt: pctPlain(0), heat: v => v == null ? '' : v > 0 ? 'g' : 'r',
    desc: 'Earnings growth for the most recent reported QUARTER against the same quarter a year earlier — not trailing-twelve-month growth, and one quarter is noisier than a year. Growth from a negative base is not meaningful: a company that lost less money than last year can show a large positive number. Refreshed on a rolling cycle of up to six days, so a company that has just reported can still show its previous quarter.' },
  rev_growth: { label: 'Rev Gr', fmt: pctPlain(0),
    desc: 'Revenue growth for the most recent reported QUARTER against the same quarter a year earlier — not trailing-twelve-month growth. Revenue cannot go negative, so the base is always meaningful. Refreshed on a rolling cycle of up to six days.' },
  op_margin: { label: 'Op Mgn', fmt: pctPlain(0),
    desc: 'Operating income as a percentage of revenue — what is left after the cost of goods AND the cost of running the business, before interest and tax. Blank for a company with no revenue, and above 100%: there it lives on something other than its revenue, as a fund does.' },
  gross_margin: { label: 'Gr Mgn', fmt: pctPlain(0),
    desc: 'Gross profit as a percentage of revenue — what is left after the direct cost of the product alone. Banks and insurers do not report a cost-of-revenue line, so this number is not comparable across sectors and is best used within one. Blank above 100%, which would need a negative cost of revenue, and when it sits more than 5 points under the operating margin: then costs are booked in it that do not belong there, which is common for landlords.' },
  net_margin: { label: 'Net Mgn', fmt: pctPlain(0),
    desc: 'Net income as a percentage of revenue — the bottom line, after everything. Negative is common and is published as-is: a −264% margin means the company lost nearly three dollars for every dollar of revenue.' },
  roe: { label: 'ROE', fmt: pctPlain(0),
    desc: 'Trailing-twelve-month net income over shareholders’ equity. The denominator is the AVERAGE of the last four quarters’ equity, not the latest balance sheet. That is the textbook definition, but it reads high for a fast-growing company whose equity has been climbing all year: for one large company, 111.7% on average equity against 81.7% on ending equity.' },
  roa: { label: 'ROA', fmt: pctPlain(0),
    desc: 'Trailing-twelve-month net income over total assets. Unlike ROE beside it, this one divides by the ENDING balance sheet rather than a four-quarter average, so the two are not on the same footing — ROE can legitimately read below ROA where a company’s assets shrank over the year.' },
  debt_to_equity: { label: 'D/E', fmt: num(1),
    desc: 'Total debt divided by shareholders’ equity. An uncorroborated 0 is refused: the provider writes 0 both for “no debt” and for “could not compute”, so a zero is published only when the other debt readings on the same row agree with it.' },
  rsi14: { label: 'RSI', fmt: num(0),
    desc: 'The 14-period Relative Strength Index with Wilder’s smoothing, the same definition the chart draws, so the screener and the chart agree. Before 2026-08-24 this column used simple averages, so a scan saved before that date can select a different set now.' },
  pct_vs_sma50: { label: 'vs50', fmt: pct, heat: heatPos },
  pct_vs_sma200: { label: 'vs200', fmt: pct, heat: heatPos },
  // Scan primitives (technicals.scan_primitives). The definitions are the filter catalog's (filters.py).
  pct_vs_ema9: { label: 'EMA9', fmt: pct },
  pct_vs_ema10: { label: 'EMA10', fmt: pct },
  run_close_ema20: { label: 'Run E20', fmt: num(0) },
  run_close_sma50: { label: 'Run S50', fmt: num(0) },
  run_close_sma200: { label: 'Run S200', fmt: num(0) },
  run_ema9_ema20: { label: 'E9/E20', fmt: num(0) },
  run_sma20_sma50: { label: 'S20/S50', fmt: num(0) },
  run_sma50_sma200: { label: 'S50/S200', fmt: num(0) },
  sma20_rising: { label: 'S20 Up', fmt: tri },
  sma50_rising: { label: 'S50 Up', fmt: tri },
  sma200_rising: { label: 'S200 Up', fmt: tri },
  avg_volume_10d: { label: 'Vol 10d', fmt: shares },
  avg_volume_50d: { label: 'Vol 50d', fmt: shares },
  min_volume_3d_prior: { label: 'Min Vol 3d', fmt: shares },
  vol_trend_pct: { label: 'Vol Trend', fmt: pct },
  vol_up_run: { label: 'Vol Up Run', fmt: num(0) },
  vol_down_run: { label: 'Vol Dn Run', fmt: num(0) },
  new_high_lookback: { label: 'High Bars', fmt: num(0) },
  new_low_lookback: { label: 'Low Bars', fmt: num(0) },
  breakout_20d_age: { label: 'BO Age', fmt: num(0) },
  high_52w_age: { label: '52WH Age', fmt: num(0) },
  low_52w_age: { label: '52WL Age', fmt: num(0) },
  pct_vs_ema20: { label: 'EMA20', fmt: pct },
  adr_pct: { label: 'ADR%', fmt: num(1),
    desc: 'Average Daily Range as a percentage of price — the mean of each day’s high-to-low spread, a plain measure of how far a stock typically travels. This is NOT ATR: it ignores overnight gaps, where ATR (the column beside it) includes them, so a gappy stock reads calmer here than it trades.' },
  gap_pct: { label: 'Gap%', fmt: pct, heat: heatPos,
    desc: 'How far the newest session opened above (+) or below (-) the close of the session before it.' },
  dist_52w_high_pct: { label: '52WH', fmt: pct },
  candle_type: { label: 'Candle', fmt: (v, row) => row?.candle_label || (v && v !== 'none' ? v : '—'),
    desc: 'What the most recent daily bar actually is — 62 named structures, from Bullish Engulfing and Morning Star down to the plain Long White or Short Black that most sessions print. When a bar satisfies more than one, the strongest reading leads and the next is shown in parentheses with a +N for any beyond that; the FILTER searches every match, not just the one displayed, so screening for Hammer still finds a hammer that was also an engulfing. Hammer and Hanging Man are the same geometry — only the trend before them tells the two apart, so when there is no clear prior trend the column prints the neutral shape (Umbrella) rather than guess a direction. Blank means the bar had NO range to have a shape: body and wicks are zero over a range of zero, which is undefined rather than small. Roughly 80 names a night, most of them because they did not trade.' },
  // ── X5 (W9c.1): seven columns shipped filterable+viewed with no display def
  // — a member could add the column and the grid fell back to `v ?? '—'`,
  // which for `candle_matches` means the raw delimiter-wrapped key list.
  // `candle_label` is the SAME underlying fact as Candle above, already fully
  // rendered server-side (`candles.py::single_candle` composes both from one
  // `matched` list) — so this is the identical `row?.candle_label` idiom
  // Candle itself uses, just addressable as its own column.
  candle_label: { label: 'Candle Label', fmt: v => v || '—',
    desc: 'The full text behind the Candle column: the strongest pattern match, a second in parentheses, and a +N for any beyond that. Same string — select this one directly to keep it where Candle itself is not also in the view. Blank on the same bars Candle is blank on: no range to have a shape.' },
  // ⛔ NEVER THE RAW WRAPPED STRING (",hammer,bullish-engulfing,") — that is an
  // internal encoding for exact-token filtering, not a value to show a member.
  // Prefers the row's OWN `candle_label` (the same complete match set, already
  // rendered) and falls back to an honest count — never a hand-typed 62-key
  // label lookup, which would be exactly the stale-catalog-copy this repo's
  // candle work keeps finding (`candle_catalog.py` is the ONE place a pattern
  // key owns a label; nothing here restates it).
  candle_matches: { label: 'Matched Patterns',
    fmt: (v, row) => {
      if (!v) return '—'
      if (row?.candle_label) return row.candle_label
      const n = v.split(',').filter(Boolean).length
      return n ? `${n} pattern${n === 1 ? '' : 's'} matched` : '—'
    },
    desc: 'Every pattern this bar satisfies, not only the one named in the Candle column. A bar often matches more than one (a hammer that is also an engulfing), and the Candle Type filter searches all of them.' },
  candle_weekly: { label: 'Weekly', fmt: (v, row) => row?.candle_weekly_label || (v || '—'),
    desc: 'The same 66 structures read on the WEEKLY bar. A weekly hammer or engulfing says far more than a daily one, because it took five sessions to make. The weekly bars are made from the daily ones, so nearly every stock has them. “(forming)” means the week is still in progress: a weekly hammer three days old is not a weekly hammer yet. A week counts as complete when its last session is a Friday, so a holiday-shortened week reads as still forming.' },
  candle_weekly_label: { label: 'Weekly Label', fmt: v => v || '—',
    desc: 'The full text behind the Weekly column, including the "(forming)" suffix on a week still in progress. Select this one directly to keep it where Weekly itself is not also in the view.' },
  candle_monthly: { label: 'Monthly', fmt: (v, row) => row?.candle_monthly_label || (v || '—'),
    desc: 'The same 66 structures read on the MONTHLY bar, the largest statement in the set, since it took a full month of trading to make. Made from the same daily bars as the weekly column. “(forming)” means the month is still running; a month counts as closed when its last session is the calendar month-end, so a month ending on a weekend reads as still forming.' },
  candle_monthly_label: { label: 'Monthly Label', fmt: v => v || '—',
    desc: 'The full text behind the Monthly column, including the "(forming)" suffix on a month still in progress. Select this one directly to keep it where Monthly itself is not also in the view.' },
  candle_recent_bars_ago: { label: 'Age', fmt: v => v === null || v === undefined ? '—' : (v === 0 ? 'today' : `${v}d`),
    desc: 'How many sessions ago the Recent Pattern completed — “today” means it is printing on the newest bar and has no follow-through to judge yet. Blank when no multi-bar pattern fired inside the five-session window.' },
  // Transcribed from filters.py's own `candle_recent_status` presets
  // (`_enum("candle_recent_status", "Next Open After Pattern", …)`) — worded
  // there, not reworded here, so the filter dropdown and this column can never
  // disagree about what one value means.
  candle_recent_status: { label: 'Next Open After Pattern',
    fmt: v => v === 'opened-with' ? 'Went with the pattern'
      : v === 'opened-against' ? 'Went against it'
      : v === 'opened-flat' ? 'Opened flat'
      : v === 'provisional' ? 'Too soon to say'
      : '—',
    desc: 'What the session right after the Recent Pattern did: opened in the direction the pattern implies, against it, dead flat, or too recent to have a next open yet. Named for what happened, not for a verdict — measured against the market’s own opening-gap base rate, an open that "went with" the pattern tracks close to what chance alone predicts, so this is a fact about the next session, not evidence the pattern worked.' },
  candle_recent: { label: 'Recent Pattern', fmt: (v, row) => row?.candle_recent_label || (v || '—'),
    desc: 'The most recent MULTI-BAR pattern this stock printed within the last five sessions, with its age: “Morning Star (2d ago)”. The Candle column only describes today, and on most days most stocks print no such pattern: of 3,705 stocks measured, 796 had one today and another 1,425 in the four sessions before. One that completed yesterday is often the more useful one, because you can already check what followed. Single-bar shapes are left out: every bar has one.' },
  candle_recent_label: { label: 'Recent Pattern Label', fmt: v => v || '—',
    desc: 'The full text behind the Recent Pattern column: the pattern name, its age in parentheses, and — once the next session has opened — whether that open went with or against it. Select this one directly to keep it where Recent Pattern itself is not also in the view.' },
  bar_character: { label: 'Character', fmt: (v, row) => row?.bar_character_label || (v || '—'),
    desc: 'What the bar DID, as opposed to what shape it is — 53 named behaviours across gaps, structural failures at levels the market watches, named reversal bars, and volume anomalies. Reads as a headline plus where it closed and how heavy the volume was: “Gap Up & Go, closed on the high, on Heavy Volume”, “Failed Breakout, closed weak”, “Churn (Effort, No Result)”. This is a different question from Candle — that one asks what SHAPE the bar is, in the Japanese vocabulary, which has no word at all for a gap that never filled, a poke above the 20-day high that closed back under it, or a session that traded a huge range on no volume. Every bar gets one: the list is evaluated in strict priority order and the last entry always matches, so the only blanks are bars with no data at all.' },
  bar_character_label: { label: 'Character Label', fmt: v => v || '—',
    desc: 'The full text behind the Character column — the headline behaviour plus where it closed, how heavy the volume was, and any active streak, comma-joined. Select this one directly to keep it where Character itself is not also in the view.' },
  candle_trend: { label: 'Prior Trend', fmt: v => v && v !== 'unknown' ? v : '—',
    desc: 'The trend the candle printed INTO, read from a 10-day EMA at the bar before the pattern begins — so a violent bar can never manufacture the trend that names it. This is what separates a Hammer from a Hanging Man and a Bullish Engulfing from a Last Engulfing Top. Blank when there is under 40 bars of history to read.' },
  avg_body: { label: 'Avg Body', fmt: usd,
    desc: 'The average distance from open to close over the 15 completed sessions BEFORE the newest bar — in dollars, not percent. This is the baseline the candle vocabulary measures today’s bar against: a body over 1.5× this is a long candle, under half of it a short one. The newest bar is excluded on purpose, so a bar can never move the threshold that judges it. Blank when the baseline came out at zero — a stock that did not move for fifteen sessions has no scale to compare against, and a 0 there would call every bar long.' },
  avg_range: { label: 'Avg Range', fmt: usd,
    desc: 'The average high-to-low range over the 20 completed sessions BEFORE the newest bar — in dollars, not percent. It is the scale behind the long-range readings in the Candle column, and the newest bar is excluded so it cannot set its own benchmark. NOT the same as ATR%, which is Wilder’s gap-INCLUSIVE range as a percentage of price: this one ignores overnight gaps and stays in dollars. Blank when the baseline came out at zero.' },
  // exposed-existing (previously filterable-but-undisplayable or dark)
  beta: { label: 'Beta', fmt: num(2),
    desc: 'Sensitivity to the broad market: 1.0 moves with it, above 1.0 amplifies it, below 1.0 dampens it. Supplied by the fundamentals provider, not recomputed here.' },
  current_ratio: { label: 'Curr Ratio', fmt: num(1),
    desc: 'Current assets over current liabilities — whether a company can cover the next year’s bills with the next year’s cash. Below 1.0 is a company relying on refinancing. An uncorroborated 0 is refused rather than published as a value.' },
  close_position: { label: 'Close Pos', fmt: num(2),
    desc: 'Where the bar closed inside its own high-to-low range: 1.0 is the high, 0.0 is the low, 0.5 the middle. Blank when the bar has no range to sit inside — a session at a single price has no position to report, and a confident 0.0 there would read as “closed at the low”.' },
  atr_pct: { label: 'ATR%', fmt: num(1),
    desc: 'Average True Range as a percentage of price, Wilder’s definition — like ADR but INCLUDING overnight gaps, so it is the honest measure of a gappy stock’s real volatility. Use ATR% for risk and stop distance; ADR% describes intraday travel only.' },
  pct_vs_sma20: { label: 'vs20', fmt: pct, heat: heatPos },
  dist_52w_low_pct: { label: '52WL', fmt: pct },
  inst_pct: { label: 'Inst%', fmt: pctPlain(0),
    desc: 'Share of the company held by institutions, from the nightly Finviz pull (built on quarterly 13F filings, so it lags by up to a quarter). Providers count this differently — on small caps a gap of ten or twenty points between sources is common — and a figure above 100% is possible where filings double-count shares. The Spons grade is computed from a DIFFERENT provider\'s ownership figure, so the two can disagree.' },
  industry: { label: 'Industry', fmt: v => v || '—' },
  consecutive_down: { label: 'Down Run', fmt: num(0) },
  body_pct: { label: 'Body', fmt: num(2),
    desc: 'How much of the bar’s high-to-low range the body (open to close) takes up: 1.0 is a bar with no wicks, near 0 is a doji. Together with the two wick fractions it sums to 1. Blank on a bar with no range, where all three are undefined.' },
  upper_wick_pct: { label: 'U Wick', fmt: num(2),
    desc: 'How much of the newest session’s range lies above the candle’s body: the part of the day’s rise that was given back.' },
  lower_wick_pct: { label: 'L Wick', fmt: num(2),
    desc: 'How much of the newest session’s range lies below the candle’s body: the part of the day’s drop that was bought back.' },
  chg_pct_1w: { label: '1W%', fmt: pct, heat: heatPos },
  chg_pct_1m: { label: '1M%', fmt: pct, heat: heatPos },
  // Wave 1 performance
  chg_pct_3m: { label: '3M%', fmt: pct, heat: heatPos },
  chg_pct_6m: { label: '6M%', fmt: pct, heat: heatPos },
  chg_pct_1y: { label: '1Y%', fmt: pct, heat: heatPos },
  chg_pct_ytd: { label: 'YTD%', fmt: pct, heat: heatPos,
    desc: 'Percent change from the last close of the prior calendar year. Measured within our stored bar window, so a symbol whose history begins mid-window is measured from its first stored close, not from January.' },
  chg_from_open_pct: { label: 'FromOpen', fmt: pct, heat: heatPos,
    desc: 'Percent change from the session OPEN to the last price — the part of the move made after the opening print, with the overnight gap excluded. Gap and from-open compound to the full one-day change.' },
  adr_pct_1w: { label: 'ADR 1W', fmt: num(1),
    desc: 'Average daily range over the last 5 sessions, as a percent of price — how much this name typically travels in a day. A short window, so it reacts fast to a single volatile session.' },
  dist_20d_high_pct: { label: '20DH', fmt: pct },
  dist_20d_low_pct: { label: '20DL', fmt: pct },
  dist_ath_pct: { label: 'ATH', fmt: pct,
    desc: 'Percent below the all-time high, where all-time means the whole of the price history we store for this symbol — not a fixed lookback. For a long-listed name that is decades; for a recent IPO it is only since listing.' },
  new_ath: { label: 'New ATH', fmt: bool,
    desc: 'Yes when the newest session traded at its highest price in all the history we hold, even if it closed lower.' },
  dollar_vol_30d: { label: '$Vol 30d', fmt: dollarVol,
    desc: 'Price times 30-day average share volume — a liquidity measure, not an activity signal. Verified to hold exactly against price x avg volume on every row.' },
  dollar_vol_1d: { label: '$Vol 1d', fmt: dollarVol,
    desc: 'Price times the share volume of the last completed session — one day of trading, so it swings with news days; $Vol 30d is the steadier liquidity floor.' },
  // Wave 1 momentum mechanics
  pole_pct: { label: 'Pole%', fmt: pctPlain(0),
    desc: 'The prior advance: percent gained from the lowest low to the highest high within the last 22 sessions — the "pole" a flag or consolidation forms after.' },
  vol_nweek_low: { label: 'Vol Low', fmt: v => v === 20 ? '4w' : v === 15 ? '3w' : v === 10 ? '2w' : '—',
    desc: 'How dry the newest session was: its volume was the lowest of the last 20 sessions (4w), of 15 (3w) or of 10 (2w). Blank when it was not even a two-week low.' },
  vol_updown_ratio: { label: 'U/D Vol', fmt: v => v == null ? '—' : `${v.toFixed(2)}×`,
    heat: v => v == null ? '' : v > 1.1 ? 'g' : v < 0.85 ? 'r' : '',
    desc: 'Average volume on the days it closed higher, divided by average volume on the other days, over the last 10 sessions. Above 1 means more volume came with rising prices. Blank when all ten went the same way.' },
  close_cv_pct: { label: 'CV%', fmt: num(1),
    desc: 'How widely the last 10 closes are spread around their average, as a percent of it (their standard deviation). A small number means the closes sit close together.' },
  avg_body_pct_5: { label: 'Body5', fmt: num(2),
    desc: 'The average size of the candle’s body over the last 5 sessions, as a share of each day’s range: 0.25 means the open and the close were a quarter of the range apart. Small means the days ended close to where they opened.' },
  ema_touch_count: { label: 'EMA Touch', fmt: num(0),
    desc: 'On how many of the last 15 sessions the low was no more than 0.5% above the 20-day exponential average. A stock that stays below the average counts on every day.' },
  ema10_rising: { label: 'E10↑', fmt: bool,
    desc: 'Yes when the 10-day exponential average has pointed up over the last 5 sessions.' },
  ema20_rising: { label: 'E20↑', fmt: bool,
    desc: 'Yes when the 20-day exponential average has pointed up over the last 10 sessions.' },
  ema_stack_intact: { label: 'Stack', fmt: bool,
    desc: 'Yes when the close is above the 10-day exponential average, that average is above the 20-day one, and both point up.' },
  candle_score: { label: 'Score', fmt: num(0),
    heat: v => v == null ? '' : v >= 70 ? 'g' : v >= 55 ? 'g1' : '',
    desc: 'How closely the chart fits a quiet pullback to the 20-day exponential average, from 0 to 110. Points for a low at or near the average (up to 25), the lowest volume in weeks (20), small candle bodies (15), a close in the upper half of the day (15), a strong rise in the past month (15), closes that sit close together (10) and more volume on up days (10). It says how the chart looks, not how likely it is to work.' },
  atr_ext_sma50: { label: 'ATR Ext', fmt: num(1),
    desc: 'How many average daily moves (14-day ATR) the close is above its 50-day average; negative when it is below.' },
  rs_line_trend: { label: 'RS Line', fmt: v => v || '—',
    desc: 'Whether the stock has been beating SPY (up), lagging it (down) or keeping pace with it (flat) over the last 20 sessions, from daily closes.' },
  prev_day_open: { label: 'PD O', fmt: usd,
    desc: 'The open of the session before the one the price is from: while the market trades, the open of the last finished session.' },
  prev_day_high: { label: 'PDH', fmt: usd,
    desc: 'The high of the session before the one the price is from: while the market trades, the high of the last finished session.' },
  prev_day_low: { label: 'PDL', fmt: usd,
    desc: 'The low of the session before the one the price is from: while the market trades, the low of the last finished session.' },
  prev_day_close: { label: 'PDC', fmt: usd,
    desc: 'The close of the session before the one the price is from: while the market trades, the close of the last finished session.' },
  // Wave 1 context
  theme: { label: 'Theme', fmt: v => v || '—' },
  in_uct20: { label: 'UCT20', fmt: bool,
    desc: 'Yes when the stock is on the UCT 20, our own list of 20 leading stocks, at the last nightly update.' },
  index_sp500: { label: 'SPX', fmt: bool },
  index_ndx: { label: 'NDX', fmt: bool },
  index_dow: { label: 'DOW', fmt: bool },
  index_r2k: { label: 'R2K', fmt: bool },
  is_etf: { label: 'ETF', fmt: bool },
  is_leveraged: { label: 'Lev', fmt: bool },
  stage2: { label: 'Stg2', fmt: bool,
    desc: 'Yes when the daily averages are in rising order: the price above the 50-day, that above the 150-day, that above the 200-day, and the 200-day higher than it was 21 sessions ago. Read after the close.' },
  stage4: { label: 'Stg4', fmt: bool,
    desc: 'Yes when the daily averages are in falling order: the price below the 50-day, that below the 150-day, that below the 200-day, and the 200-day lower than it was 21 sessions ago. Read after the close.' },
  hvc_52w: { label: 'HVC', fmt: bool,
    desc: 'Yes when the newest session had the highest volume of the last 252 sessions and the stock closed above its 10-day average.' },
  // pre-Wave-1 filters that were also filterable-but-undisplayable — same gap
  // class, caught by the same rail (filters.py unchanged since 5d7b16033)
  exchange: { label: 'Exch', fmt: v => v || '—' },
  security_type: { label: 'Type', fmt: v => v || '—',
    desc: 'Instrument class: Stock, ADR (a foreign company listed through depositary receipts) or ETF.' },
  avg_volume_30d: { label: 'Avg Vol 30d', fmt: shares },
  above_50sma: { label: 'Abv 50', fmt: bool },
  ma_stack: { label: 'MA Stack', fmt: v => v || '—',
    desc: 'How the moving averages are ordered. "full-bull" means price is above all three and they are stacked in ascending order; "bear" means price is below all three; "partial" is everything in between.' },
  new_52w_high: { label: 'New 52WH', fmt: bool,
    desc: 'Yes when the newest session traded at its highest price of the last 252 sessions, even if it closed lower.' },
  wide_bar: { label: 'Wide Bar', fmt: bool,
    desc: 'Yes when the newest session’s range, high to low, was more than 1.5 times its average over 14 sessions (ATR).' },
  narrow_bar: { label: 'Narrow Bar', fmt: bool,
    desc: 'Yes when the newest session’s range, high to low, was less than half its average over 14 sessions (ATR).' },
  tight_consolidation: { label: 'Tight', fmt: bool,
    desc: 'Yes when the last 10 closes are spread by less than 2.5% around their average. It is a loose test: when we measured it, six in ten actively traded stocks passed.' },
  nr7: { label: 'NR7', fmt: bool,
    desc: 'Yes when the newest session’s range, high to low, is the narrowest of the last 7 sessions.' },
  inside_bar_run: { label: 'IB Run', fmt: num(0),
    desc: 'How many sessions in a row stayed inside the high and low of the day before. A session without trading ends the count.' },
  higher_lows_run: { label: 'HL Run', fmt: num(0),
    desc: 'How many sessions in a row made a higher low than the day before, up to the newest one.' },
  pullback_depth_pct: { label: 'Pullback%', fmt: pctPlain(1),
    desc: 'How far the last close is below the highest price of the last 20 sessions, in percent of that price.' },
  consecutive_up: { label: 'Up Run', fmt: num(0) },
  // Wave 2 — FMP bulk: six unread ratio fields + ipo_date/country
  quick_ratio: { label: 'Quick', fmt: num(1),
    desc: 'Current assets EXCLUDING inventory, over current liabilities — the current ratio for a business that cannot sell its stock in a hurry. An uncorroborated 0 is refused.' },
  p_fcf: { label: 'P/FCF', fmt: num(1),
    desc: 'Price divided by free cash flow per share. A company burning cash has negative free cash flow and therefore a negative P/FCF; we publish it, because cash burn is information — but it means a hand-typed “under 20” will return the biggest cash burners on the board. Put a floor above zero on the range.' },
  p_ocf: { label: 'P/OCF', fmt: num(1),
    desc: 'Price divided by operating cash flow per share — the same idea as P/FCF but before capital spending, so a heavy investor looks cheaper here. Goes negative on a company whose operations consume cash; the same floor-above-zero advice applies.' },
  payout_ratio: { label: 'Payout', fmt: pctPlain(0),
    desc: 'Dividends as a percent of earnings. Values above 100% are legitimate and common for REITs, which distribute against cash flow rather than accounting earnings — a REIT at 227% is not necessarily distressed.' },
  roic: { label: 'ROIC', fmt: pctPlain(0),
    desc: 'Return on invested capital — operating profit after tax over the debt and equity actually put to work. The measure least distorted by how a company is financed, and the one to prefer when comparing across capital structures.' },
  // ── Wave 7: the fields already inside the bulk calls we make ──
  enterprise_value: { label: 'Enterprise Value', fmt: cap,
    desc: 'Market cap plus net debt, in dollars — what it would cost to buy the whole business, including taking on its borrowings and keeping its cash. The denominator to prefer over market cap when comparing companies with very different debt loads.' },
  ev_sales: { label: 'EV / Sales', fmt: num(1),
    desc: 'Enterprise value over trailing revenue. The valuation multiple that still works when a company has no earnings to divide by — which is why it is the standard for unprofitable growth.' },
  ev_ebitda: { label: 'EV / EBITDA', fmt: num(1),
    desc: 'Enterprise value over earnings before interest, tax, depreciation and amortisation. The multiple acquirers actually use, because it is neutral to how a company is financed and how aggressively it depreciates.' },
  ev_fcf: { label: 'EV / FCF', fmt: num(1),
    desc: 'Enterprise value over free cash flow — the same idea as EV/EBITDA but against cash that actually arrived, after capital spending.' },
  earnings_yield: { label: 'Earnings Yield', fmt: pctPlain(2),
    desc: 'Trailing diluted earnings as a percentage of price — P/E turned upside down. Unlike P/E it stays readable through zero, so a loss-maker reads as a negative yield rather than as a meaningless multiple.' },
  fcf_yield: { label: 'FCF Yield', fmt: pctPlain(2),
    desc: 'Free cash flow as a percentage of price. What the business would pay you if it handed over every spare dollar — and the cash-based answer to a P/E that accounting choices can flatter.' },
  eps_ttm: { label: 'EPS (TTM)', fmt: usd,
    desc: 'Diluted earnings per share of the last four reported quarters, in dollars; the price divided by it is the P/E. A foreign company\'s are converted and stated for one US-listed share. Negative for a loss-maker, and published as such.' },
  revenue_ps: { label: 'Revenue / Share', fmt: usd,
    desc: 'Trailing-twelve-month revenue per share, in dollars (a foreign company\'s converted, for one US-listed share). Comparable across a company\'s own history in a way total revenue is not, because it accounts for shares issued.' },
  fcf_ps: { label: 'FCF / Share', fmt: usd,
    desc: 'Free cash flow per share, in dollars — operating cash flow after capital spending. Goes negative for a company investing more than it earns.' },
  book_value_ps: { label: 'Book Value / Share', fmt: usd,
    desc: 'Shareholders\' equity per share, in dollars, without what belongs to the outside owners of its subsidiaries. The denominator under P/B; negative when a company has burned through its equity.' },
  cash_ps: { label: 'Cash / Share', fmt: usd,
    desc: 'Cash and equivalents per share, in dollars. Read beside the price: a name trading near its cash per share is being valued at little more than its balance sheet.' },
  working_capital: { label: 'Working Capital', fmt: netUsd,
    desc: 'Current assets minus current liabilities, in dollars. Deeply negative is normal for banks and for businesses paid before they pay suppliers — compare within an industry, not across.' },
  ebitda_margin: { label: 'EBITDA Margin', fmt: pctPlain(1),
    desc: 'EBITDA as a percentage of revenue — profitability before interest, tax and the depreciation schedule, so it is the margin least affected by how a company financed and wrote down its assets.' },
  ebit_margin: { label: 'EBIT Margin', fmt: pctPlain(1),
    desc: 'Operating profit as a percentage of revenue, after depreciation but before interest and tax. Sits between gross and net margin and is the cleanest read on the operating business itself.' },
  roce: { label: 'ROCE', fmt: pctPlain(1),
    desc: 'Return on capital employed — operating profit against the debt AND equity put to work. The profitability measure least distorted by capital structure, which is why it compares across companies where ROE cannot.' },
  income_quality: { label: 'Income Quality', fmt: num(2),
    desc: 'Operating cash flow divided by net income. Above 1.0 means reported profit is backed by cash arriving; persistently below 1.0 means earnings are being recognised faster than they are collected.' },
  tax_rate: { label: 'Effective Tax Rate', fmt: pctPlain(1),
    desc: 'Tax actually paid as a percentage of pre-tax profit. A rate far below the statutory one is usually credits or foreign structure, and is worth knowing before assuming today\'s net margin persists.' },
  interest_coverage: { label: 'Interest Coverage', fmt: num(1),
    desc: 'Operating profit divided by interest expense — how many times over the company covers its interest bill. Blank rather than 0 for a company with no interest expense to cover: a 0 here would read as the exact opposite, a company that cannot pay its interest at all.' },
  net_debt_to_ebitda: { label: 'Net Debt / EBITDA', fmt: num(2),
    desc: 'Borrowings minus cash, against EBITDA — roughly how many years of earnings it would take to clear the debt. NEGATIVE means net cash: the company holds more cash than debt.' },
  cash_ratio: { label: 'Cash Ratio', fmt: num(2),
    desc: 'Cash and equivalents against current liabilities — the strictest liquidity test there is, counting only money already in the bank.' },
  asset_turnover: { label: 'Asset Turnover', fmt: num(2),
    desc: 'Revenue divided by total assets — how much sales each dollar of assets produces. Structurally low for banks and utilities, high for retail; compare within an industry.' },
  capex_to_revenue: { label: 'Capex / Revenue', fmt: pctPlain(1),
    desc: 'Capital spending as a percentage of revenue — how asset-hungry the business is. A rising number means growth is being bought rather than earned.' },
  rnd_to_revenue: { label: 'R&D / Revenue', fmt: pctPlain(1),
    desc: 'Research and development as a percentage of revenue. Blank for most of the market rather than 0, because the provider writes 0 both for a company that reports no R&D line and for one it could not compute — and those are different facts. Populated for roughly a third of the universe.' },
  sbc_to_revenue: { label: 'SBC / Revenue', fmt: pctPlain(2),
    desc: 'Stock-based compensation as a percentage of revenue — the cost of paying staff in shares, which never appears in cash flow but dilutes you all the same. High single digits is normal in software, near zero in industrials.' },
  cash_conversion_cycle: { label: 'Cash Conversion Cycle', fmt: num(0),
    desc: 'Days between paying for inventory and collecting from customers. NEGATIVE is a competitive advantage, not an error: it means customers pay before suppliers are paid, so growth funds itself.' },
  lt_debt_to_capital: { label: 'LTD/Cap', fmt: num(2),
    desc: 'Long-term debt as a share of total capital (long-term debt plus equity). A 0 here is a REAL zero and means exactly what it says: no long-term debt. It is shown only when the company’s other debt figures agree with it.' },
  ipo_date: { label: 'IPO', fmt: v => v ? String(v).slice(0, 10) : '—' },
  ipo_age_days: { label: 'IPO Age', fmt: num(0) },
  country: { label: 'Country', fmt: v => v || '—' },
  // ── ownership + events (Wave 2) ──
  shares_outstanding: { label: 'Shs Out', fmt: shares },
  float_shares: { label: 'Float', fmt: shares },
  float_pct: { label: 'Float%', fmt: pctPlain(0) },
  short_float_pct: { label: 'Short%', fmt: pctPlain(1),
    desc: 'Shares sold short as a percent of the float. The share count is FINRA short interest: brokers report it twice a month and FINRA publishes it about a week and a half after each settlement date, so this number changes when a new report lands, not every night. It is divided by the float shown on this row, so the two columns agree with each other. A stock the FINRA report does not cover, or one where the two figures cannot describe the same share count, shows the figure from the nightly data export instead. Blank means not known, never zero.' },
  short_ratio: { label: 'Days2Cvr', fmt: num(1),
    desc: 'Days to cover: shares sold short divided by the average daily volume, so the number of average trading days it would take every short to buy back. From FINRA short interest, which brokers report twice a month and FINRA publishes about a week and a half after each settlement date, so it changes when a new report lands, not every night. A stock the FINRA report does not cover shows the figure from the nightly data export instead. Blank means not known, never zero.' },
  insider_own_pct: { label: 'Insider%', fmt: pctPlain(0) },
  insider_cluster_days: { label: 'Cluster', fmt: v => v == null ? '—' : `${v}d`,
    desc: 'Calendar days since several insiders bought the stock at about the same time (a cluster buy, from public filings). Blank means we found none in the last 90 days.' },
  next_earnings_date: { label: 'Earnings', fmt: monthDay },
  earnings_session: { label: 'Session', fmt: v => v === 'bmo' ? 'BMO' : v === 'amc' ? 'AMC' : v ? 'TBD' : '—',
    desc: 'When on the day the next report comes: BMO is before the market opens, AMC is after it closes, TBD means not known yet.' },
  days_to_earnings: { label: 'Days→ER', fmt: num(0) },
  // Stored as a size, whichever way it went (wire/detect.py): a plus sign here told members that a 20% fall was a rise.
  last_report_move_pct: { label: 'Last Move', fmt: v => v == null ? '—' : `±${Math.abs(v).toFixed(1)}%`,
    desc: 'The size of the largest move we recorded on the day of its last earnings report, extended hours included. It is the size only: Reaction says whether the stock rose or fell. Blank when it stayed under 2% or too little traded.' },
  implied_move_pct: { label: 'Impl Move', fmt: pctPlain(1),
    desc: 'How big a move, up or down, the options market priced in for its earnings report, taken on the evening before. It shows on the day of the report only, and there is none for a report right after a weekend or a holiday.' },
  earnings_setup_grade: { label: 'ER Grade', fmt: v => v || '—',
    desc: 'A grade from A+ to F for the coming report, from up to four things: how often it beat estimates lately, how analysts changed them over 30 days, its relative strength, and how dear its options are against its usual move. It grades the event, not the stock, and is not a forecast.' },
  analyst_consensus: { label: 'Consensus', fmt: v => v || '—',
    desc: 'What the analysts who cover the stock say taken together, from Strong Buy to Strong Sell. Blank when nobody covers it.' },
  pt_target: { label: 'PT', fmt: usd,
    desc: 'The consensus of the analysts’ price targets. Such targets usually look about twelve months ahead.' },
  pt_upside_pct: { label: 'PT Upside', fmt: pct, heat: heatPos,
    desc: 'How far the analysts’ consensus price target is above (+) or below (-) the last close.' },
  upgrades_30d: { label: 'Upgr 30d', fmt: num(0) },
  downgrades_30d: { label: 'Dngr 30d', fmt: num(0) },
  eps_next_y_growth: { label: 'EPS Next Y', fmt: pctPlain(0),
    desc: 'How much analysts expect earnings per share to grow in the next fiscal year. A forecast, not a result. Blank when they expect a loss, or no profit, this year.' },
  // ⭐ 2026-10-18 screener column audit: every ranking column below was
  // measured against the prod snapshot and its definition written here —
  // what it ranks, against whom, and (where true) that it ranks a DIFFERENT
  // provider's input than the column a member would compare it with.
  blended_growth: { label: 'Blend Gr', fmt: pctPlain(0),
    desc: 'Earnings growth weighted 60% and revenue growth 40%: the EPS Gr and Rev Gr columns combined; when one is missing it is the other alone. Both are latest-quarter-against-the-year-ago-quarter growth, so this is too. As with EPS Gr, growth from a negative base is not meaningful.' },
  sector_rs_pct: { label: 'Sect RS', fmt: num(0), heat: heatRs, cell: 'rs',
    desc: 'Relative-strength rank WITHIN the company\'s own sector, 1-99. It ranks the ratings store\'s own copy of the RS return, refreshed on a rolling cycle of up to six days, not the RS Ret column — so inside one sector two names can be ordered differently here than by RS Ret, occasionally by a lot when a stock has just moved hard. A high rank in a weak sector is still a weak stock; read it beside RS, not instead.' },
  rating_eps: { label: 'EPS Rt', fmt: num(0), heat: heatRs,
    desc: 'EPS rating, 1-99: the EPS Gr column (latest quarter against the year-ago quarter) ranked as a percentile against every rated company — 80 means faster earnings growth than 80% of them. A fixed band table is used only when no universe ranking exists. Blank when the company has no EPS growth figure, never scored as a zero.' },
  rating_growth: { label: 'Gr Rt', fmt: num(0), heat: heatRs,
    desc: 'Growth rating, 1-99: the Blend Gr column (60% earnings growth, 40% revenue growth) ranked as a percentile against every rated company. A fixed band table is used only when no universe ranking exists. Blank when neither growth figure exists.' },
  rating_value: { label: 'Val Rt', fmt: num(0), heat: heatRs,
    desc: 'Value rating, 1-99, higher = cheaper: Yahoo’s trailing PEG ranked as an inverted percentile against every rated company, or a forward-P/E band when that PEG is not positive. That PEG is NOT the PEG column (which is FMP’s): the two barely track each other, so a cheap PEG beside a low Val Rt is two providers disagreeing.' },
  rating_smr: { label: 'SMR', fmt: num(0), heat: heatRs,
    desc: 'Sales / Margins / Return rating, 1-99: the average of three percentiles — revenue growth, operating margin and return on equity — the quality of growth rather than its speed. The margin and return inputs are Yahoo\'s, not the Op Mgn and ROE columns (FMP\'s), so re-ranking those columns will not reproduce it exactly.' },
  sponsorship: { label: 'Spons', fmt: v => v || '—',
    desc: 'Sponsorship grade, A to E: institutional ownership ranked against the universe and graded in fifths — A is the most institutionally owned 20%. It grades Yahoo\'s ownership figure, not the Inst% column (Finviz\'s), so a high Inst% beside a middling grade is two providers disagreeing. It measures how much is held, not whether holders are buying or selling.' },
  // ── Wave 5: pattern engine + positioning & flow ──
  // `desc` is the member-facing honesty for each column (rendered by
  // `shell/ColumnDesc.jsx` on both the results header and the filter control —
  // see the contract at the top of this file): the D3 synthetic-expectancy
  // sentence, the D6 engine-vs-cheap-`patterns` scale split, the D7 $4M block
  // floor + three-way-ambiguous-blank coverage caveat, and the K3
  // classified-only denominator. A blank cell is an em dash, never a zero —
  // NULL here means "no active detection / no qualifying print / not in the
  // aggregate", three facts a fabricated 0 would silently overwrite.
  // ⚠️ The value is DELIMITER-WRAPPED (`,a,b,`), so a bare split yields an
  // empty first element. Detector ids collide as substrings
  // (`head_shoulders` inside `inverse_head_shoulders`), which is why the
  // column is wrapped and why the filter's `contains` is exact.
  pattern_engine_ids: { label: 'Engine Pat',
    fmt: v => { const k = String(v || '').split(',').filter(Boolean); return k.length ? k[0] : '—' },
    desc: 'What the pattern engine sees on this stock (daily bars, last 7 days), out of 85 patterns. It reads charts differently from the setup named on a list’s line, though five pattern names exist in both. At most 10 are kept, MOST DISTINCTIVE FIRST: a typical stock has about 14, and a pattern that fires on nearly every stock tells you nothing and is ranked last. So this is the most distinctive ones, not the complete set.' },
  pattern_engine_conf: { label: 'Eng Conf', fmt: num(0),
    desc: 'Confidence of the best active pattern-engine detection, on the engine’s own 0-100 scale. Signals that fire on nearly every stock are left out. It is a RAW detector confidence, not measured evidence: the engine’s precision was measured at 15.7%. For whether a named structure actually beat the market’s base rate, see the measured lift on the Base Structure filter. Blank = no active detection.' },
  pattern_engine_dir: { label: 'Eng Dir',
    fmt: v => v == null ? '—' : v > 0 ? 'Bull' : v < 0 ? 'Bear' : 'Neut',
    desc: 'Direction of the best active engine detection, encoded +1 bullish / -1 bearish / 0 neutral. Only detections carrying both entry and stop levels qualify as "best"; blank = none do.' },
  pattern_entry_dist_pct: { label: 'Entry Dist', fmt: pct,
    desc: 'Percent from the last close to the best active detection\'s entry level (positive = entry above price). Blank when no active detection carries both entry and stop levels.' },
  pattern_stop_dist_pct: { label: 'Stop Dist', fmt: pct,
    desc: 'Percent from the last close to the best active detection\'s stop level (negative = stop below price). Blank when no active detection carries both entry and stop levels.' },
  pattern_expectancy_r: { label: 'Expect R', fmt: v => v == null ? '—' : `${v.toFixed(2)}R`,
    desc: 'Synthetic expectancy for the best detection\'s pattern type: the historical hit rate applied at an assumed 2R-win / 1R-loss — an assumption, not measured realized R — and joined regime-blind (every measured stats row lives under the "unknown" regime bucket). Blank = no stats measured for that pattern yet.' },
  dp_notional_1d: { label: 'DP $ 1d', fmt: dollarVol,
    desc: 'Dark-pool BLOCK notional on the newest session: off-exchange prints of $4M or more each — institutional blocks, NOT total dark-pool volume. It is read once a night, so prints that arrive a day late are missing. A blank can mean three things: no qualifying blocks, only prints under $4M, or a stock the feed does not cover.' },
  dp_prints_1d: { label: 'DP Prints', fmt: num(0),
    desc: 'Count of qualifying dark-pool block prints ($4M+ each, off-exchange) on the newest ingested session. Blank is three-way ambiguous: no qualifying blocks, sub-$4M prints only, or the ticker was never polled.' },
  dp_notional_5d: { label: 'DP $ 5d', fmt: dollarVol,
    desc: 'Qualifying $4M+ block notional summed across the 5 newest ingested sessions (includes whatever contributed to the 1d figure). Same block floor and coverage caveats as the 1d columns.' },
  dp_level_dist_pct: { label: 'DPL Dist', fmt: pctPlain(1),
    desc: 'Percent distance from the last close to the nearest signature dark-pool level (the owner-tuned 0.25%-bin / $10M-floor clusterer). Blank = no signature levels exist for this name.' },
  opt_net_premium_1d: { label: 'Net Prem 1d', fmt: netUsd,
    heat: v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : '',
    desc: 'Bullish minus bearish options premium on the newest flow-ledger session (T-1), single stocks only — ETF/index flow is out of scope. Direction math mirrors the flow board\'s conviction rules.' },
  opt_bull_pct_1d: { label: 'Bull %', fmt: pctPlain(0),
    desc: 'Bullish options premium as a percent of CLASSIFIED premium on the newest session, single stocks only: ETF and index flow is not counted. Prints with no side recorded are left out of both halves, so this is a share of what could be classified, not of everything that traded.' },
  opt_net_premium_5d: { label: 'Net Prem 5d', fmt: netUsd,
    heat: v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : '',
    desc: 'Bullish minus bearish options premium across the 5 newest flow-ledger sessions, single stocks only — ETF/index flow is out of scope.' },
  // ── Trader archive (2026-10-16): DISPLAY-ONLY context from the private
  // archive. Never an input to what fires or how it scores; blank whenever
  // the archive is off. No price level from a call ever reaches these. ──
  archive_calls_n: { label: 'Team Calls', fmt: num(0),
    desc: 'How many calls the trading team has posted on this name in the trader archive (entries, ideas, watchlist and flow mentions). 0 means the team never called it; blank means the archive was not available for this build.' },
  archive_traders_n: { label: 'Team Traders', fmt: num(0),
    desc: 'How many different traders on the team have called this name in the archive.' },
  archive_last_call_date: { label: 'Last Team Call', fmt: v => v ? String(v).slice(0, 10) : '—',
    desc: 'The date of the team’s newest archived call on this name.' },
  archive_last_setup: { label: 'Last Team Setup', fmt: v => v ? String(v).replace(/_/g, ' ') : '—',
    desc: 'The setup the team named on its newest call on this name, in the archive’s setup vocabulary.' },
  archive_last_r20: { label: 'Last Call 20d', fmt: pct,
    heat: v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : '',
    desc: 'How the team’s newest call on this name did 20 sessions later, measured after the fact. Blank while the call is under 20 sessions old.' },
  archive_setup: { label: 'Team Setup', fmt: v => v ? String(v).replace(/_/g, ' ') : '—',
    desc: 'The archive setup that this row’s best pattern-engine detection maps to. Blank when the detection has no counterpart in the team’s setup vocabulary.' },
  archive_setup_edge_r: { label: 'Setup Edge R', fmt: v => v == null ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(2)}R`,
    heat: v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : '',
    desc: 'The team’s measured edge on that setup: the average trade result in R minus the same stock on a random day, managed the same way. It is a control-relative lift, not a hit rate, and it is history, not a forecast. Read it beside Setup Calls: few calls means a weak measurement.' },
  archive_setup_edge_20d: { label: 'Setup Edge 20d', fmt: pct,
    heat: v => v == null ? '' : v > 0 ? 'g' : v < 0 ? 'r' : '',
    desc: 'The median 20-session return of the team’s calls on that setup minus the same stock on a random day. Control-relative, measured after the fact.' },
  archive_setup_n: { label: 'Setup Calls', fmt: num(0),
    desc: 'How many scored team calls the setup edge rests on.' },
  // ── Wave 6 (T6): finviz parity — transactions pair + option/short flags ──
  // The pair is SIGNED (net selling prints negative); a null is an em dash,
  // never a zero — the nightly pull simply never answered for that ticker.
  insider_trans_pct: { label: 'Ins Trans', fmt: pct,
    desc: 'How much the number of shares held by insiders changed over the last six months, as Finviz reports it. Negative means they sold more than they bought.' },
  inst_trans_pct: { label: 'Inst Trans', fmt: pct,
    desc: 'How much the number of shares held by institutions changed over the last three months, as Finviz reports it. Negative means they sold more than they bought.' },
  // tri-state on purpose: Finviz answers Yes(1)/No(0), and a confident No must
  // not render like never-answered (the shared `bool` collapses 0 into '—').
  optionable: { label: 'Optionable', fmt: tri },
  shortable: { label: 'Shortable', fmt: tri },
  // ── Wave 6 (parity2): finviz parity — the growth trio ──
  // SIGNED (a shrinking base prints negative); a null is an em dash, never a
  // zero — the nightly pull simply never answered for that ticker. EPS Q/Q /
  // Sales Q/Q are deliberately NOT here: eps_growth / rev_growth above
  // already carry those exact facts (one writer per fact).
  eps_past_5y_growth: { label: 'EPS 5Y', fmt: pct,
    desc: 'Annualized EPS growth over the past 5 years, from the nightly Finviz pull.' },
  eps_next_5y_growth: { label: 'EPS Next 5Y', fmt: pct,
    desc: 'ANALYST ESTIMATE — projected long-term annual EPS growth over the next 5 years, a forecast rather than a measurement. From the nightly Finviz pull.' },
  sales_past_5y_growth: { label: 'Sales 5Y', fmt: pct,
    desc: 'Annualized sales growth over the past 5 years, from the nightly Finviz pull.' },
  // ── multi-week BASE structure ──
  // ⭐ A DIFFERENT QUESTION FROM EVERY CANDLE COLUMN. Those ask what TODAY's
  // bar is; these ask what the last several WEEKS built. Same two-axis grammar:
  // `base_shape` is a total partition (every row has exactly one) and the
  // named structures are sparse on top of it.
  // 🔴 THE `_label` COMPANIONS MUST BE SELECTED OR THE RICH LABEL NEVER
  // RENDERS — the key column's formatter reads `row.<col>_label`, exactly as
  // the candle columns do.
  base_render: { label: 'Structure', fmt: v => v || '—', cell: 'tag',
    desc: 'The multi-week structure this stock is in, shown as primary (secondary) +N: “Darvas Box (Declining Structure)”. Named structures come first because they say more than a trend reading; the trend itself is in Shape. It names what the chart is doing and forecasts nothing.' },
  base_shape: { label: 'Shape', fmt: (v, row) => row?.base_shape_label || (v || '—'),
    desc: 'The trend structure read off the confirmed swings: advancing, declining, contracting, expanding, or undefined when there are too few swings to say. Every stock with enough history gets exactly one, so a blank means too few bars, never that there was no answer.' },
  base_shape_label: { label: 'Shape Label', fmt: v => v || '—',
    desc: 'The display text behind the Shape column. Select this one directly to keep it where Shape itself is not also in the view.' },
  base_matches: { label: 'Matched Structures',
    fmt: (v, row) => {
      if (!v) return '—'
      if (row?.base_render) return row.base_render
      const keys = String(v).split(',').filter(Boolean)
      return keys.length ? keys.join(', ') : '—'
    },
    desc: 'EVERY structure this stock satisfies, its one shape plus any named structures, not only the one shown. The Base Structure filter searches all of them, so a stock whose structure is also a Darvas box is found under both.' },
  base_relation_count: { label: 'Named', fmt: num(0),
    desc: 'How many NAMED structures fired on this symbol beyond its shape — a Darvas box, a Green Line Breakout, a Pocket Pivot, a Power Play. Zero is a real answer (we looked and none fired); a blank means the row was not classified at all.' },
  base_pivot_px: { label: 'Pivot', fmt: usd,
    desc: "The entry price of the structure shown in Base Structure, taken from that structure's own detection. Blank when the leading structure has no pivot of its own; a pivot is never estimated." },
  base_pivot_dist_pct: { label: 'vs Buy Pt', fmt: pct, heat: heatPos,
    desc: "How far the price is from the Pivot, in percent: -3% is 3% below the buy point, +2% is 2% above it. Live during the session. Blank when the leading structure has no pivot." },
  // ── Wave 6: per-pattern engine flags ──
  // `tri`, not `bool`, the `optionable`/`shortable` precedent: ✓ the engine
  // detected this pattern, ✗ the engine has active detections on this symbol
  // and none is this pattern, — the engine has no active detection for this
  // symbol at all. `bool` collapses 0 into an em dash and would render a
  // confident "no" identically to "never looked".
  pattern_engine_vcp: { label: 'VCP (Eng)', fmt: tri,
    desc: 'The pattern engine has an active VCP on this stock (daily bars, last 7 days). It reads charts differently from the setup named on a list’s line, so the two can disagree. ✗ means the engine sees other patterns here and no VCP; a blank means it sees no pattern on this stock at all, which is not the same as “no”.' },
  pattern_engine_flat_base: { label: 'Flat Base (Eng)', fmt: tri,
    desc: 'The pattern engine has an active flat base on this stock (daily bars, last 7 days). It reads charts differently from the setup named on a list’s line, so the two can disagree. ✗ means the engine sees other patterns here and no flat base; a blank means it sees no pattern on this stock at all, which is not the same as “no”.' },
  // ── UCT Relative Strength (Phase 2a, unit 2a-08) ──
  // Ten bar-derived columns (`rs_columns.collect_one`, the builder's
  // `_step("bars_rs")`: the last bar of the SAME `relative_strength` columns the
  // chart's rsLine draws) and seven rating columns (`rs_rating_history`, the
  // 04:15 ET job, read by the next 03:00 build). Views control visibility
  // (`filters.VIEWS`: the family's own view plus three Momentum seats; `filters.meta()`
  // leaves out each family's seats, and the RS view, while its writer's flag is off) and the
  // sort menu derives "numeric" from the filter type, so there is no group or
  // hidden key here. NULL is an em dash, never a 0: a short window, a missing
  // SPY bar, a hole in the lookback, a dark rating job.
  rs_new_high: { label: 'RS NH', fmt: yesDash,
    desc: 'Yes when the stock\'s RS line against SPY (its close divided by SPY\'s close, daily bars) closed the last session at or above its highest value of the previous 252 sessions, ties included; blank until a full year of bars exists or when the window has a gap.' },
  rs_nh_before_price: { label: 'RS NH Before Px', fmt: yesDash,
    desc: 'Yes when the RS line made a 252-session high on the last daily bar while price is still more than 2% below its own 252-session high; IBD calls it more bullish, not a precondition, and no published study measures how often it precedes a breakout; blank where the RS high itself is blank.' },
  rs_nh_red_day: { label: 'RS NH Red Day', fmt: yesDash,
    desc: 'Yes when the RS line made a 252-session high on a daily bar where SPY closed down 0.5% or more, the stress-test day; blank where the RS high itself is blank.' },
  rs_nh_bars_ago: { label: 'RS NH Age', fmt: barsAgo,
    desc: 'Sessions since the RS line last made a 252-session high on daily bars, "today" on the event bar itself and counting up after; blank until one has been seen inside the stored window, and a gap can only make the age too large, never invent a high.' },
  green_on_red_20: { label: 'Up on Red', fmt: num(0),
    desc: 'How many of the last 20 daily bars were SPY down days (down 0.5% or more) on which this stock closed up, the up-on-down-days count; blank until 20 sessions with a prior bar exist, and the ceiling is the number of red days in the window, not 20.' },
  rs_line_above_ma: { label: 'RS > 21E', fmt: yesDash,
    desc: 'Yes when the RS line against SPY sits at or above its 21-session EMA on the last daily bar, an em dash when it sits below or the 21 sessions do not exist yet; the filter\'s Yes/No control separates the two.' },
  rs_cross_up_bars_ago: { label: 'RS Cross Age', fmt: barsAgo,
    desc: 'Sessions since the RS line last crossed from below to above its 21-session EMA on daily bars, "today" on the cross bar; the count keeps running even if the line has since fallen back, so pair it with RS > 21E to require that the cross still holds.' },
  mansfield: { label: 'Mansfield', fmt: pctSigned2, heat: heatSign,
    desc: 'Mansfield RS on 200 daily bars: the RS line against SPY as a signed percent above or below its own 200-session simple average (Weinstein\'s formula, read daily rather than on his weekly 52), so above zero means the RS line is above its own 200-session average and zero is at it; blank until 200 sessions exist.' },
  mansfield_cross_bars_ago: { label: 'Mans Cross Age', fmt: barsAgo,
    desc: 'Sessions since Mansfield RS last crossed zero in either direction on daily bars, "today" on the cross bar; read beside Mansfield\'s sign to know which way, blank on a gap bar or until 201 sessions exist.' },
  rs_benchmark_agree: { label: 'RS Agree', fmt: yesDash,
    desc: 'Yes when the 20-session slope of the stock\'s RS line has the same sign against SPY and against equal-weight RSP on daily bars (both rising or both falling), an em dash when they disagree, either is flat, or 20 sessions do not exist; the sector-ETF leg the chart reads is not part of the nightly build.' },
  rs_rating_ibd: { label: 'RS Rating', fmt: num(0), heat: heatRs, cell: 'rs',
    desc: 'IBD-style RS Rating, 1-99, our own calculation, not MarketSurge\'s: the 63-session return weighted 40% with the 126-, 189- and 252-session returns 20% each, ranked as a percentile across every stock with a recent daily price, ETFs excluded, written by the 04:15 ET rating job after the 03:00 build so the row carries the prior session\'s rating; the measured difference to MarketSurge is printed in the methodology panel once known.' },
  rs_rating_chg_5: { label: 'Rtg Chg 5', fmt: signedInt, heat: heatSign,
    desc: 'The IBD-style RS Rating minus its value 5 stored sessions earlier in the daily rating history, signed; blank until 5 earlier sessions exist, and a rank can move on a flat stock when the rest of the universe moves.' },
  rs_rating_chg_20: { label: 'Rtg Chg 20', fmt: signedInt, heat: heatSign,
    desc: 'The IBD-style RS Rating minus its value 20 stored sessions earlier in the daily rating history, signed; blank until 20 earlier sessions exist, and a change in rank is a change in position, not a return.' },
  rs_rating_1m: { label: 'Rank 1M', fmt: num(0), heat: heatRs,
    desc: 'Percentile rank, 1-99, of the plain 21-session return across every stock with a recent daily price, ETFs excluded, a companion percentile the IBD-style rating does not weight; blank where the rating job has not rated the name.' },
  rs_rating_3m: { label: 'Rank 3M', fmt: num(0), heat: heatRs,
    desc: 'Percentile rank, 1-99, of the equal-weighted average of the 1-, 2- and 3-month returns (the 21-, 42- and 63-session close ratios, each counting once) across every stock with a recent daily price, ETFs excluded, the quarter the IBD-style rating weights heaviest; blank where the rating job has not rated the name.' },
  rs_rating_6m: { label: 'Rank 6M', fmt: num(0), heat: heatRs,
    desc: 'Percentile rank, 1-99, of a recency-weighted six-month blend (the 63-session close ratio counts double, the 126-session once) across every stock with a recent daily price, ETFs excluded, the same newest-quarter weighting the IBD-style rating uses; blank where the rating job has not rated the name.' },
  rs_rating_9m: { label: 'Rank 9M', fmt: num(0), heat: heatRs,
    desc: 'Percentile rank, 1-99, of a recency-weighted nine-month blend (the 63-session close ratio counts double, the 126- and 189-session ones once) across every stock with a recent daily price, ETFs excluded, a companion percentile the IBD-style rating does not carry; blank where the rating job has not rated the name.' },
  rs_rating_12m: { label: 'Rank 12M', fmt: num(0), heat: heatRs,
    desc: 'Percentile rank, 1-99, of a recency-weighted twelve-month blend (the 63-session close ratio counts double, the 126-, 189- and 252-session ones once) across every stock with a recent daily price, ETFs excluded, the same newest-quarter weighting the IBD-style rating uses; blank where the rating job has not rated the name.' },
  // ── UCT Relative Strength, Phase 3 (unit 3-11; engineering map D1 / D7) ──
  // Written by the same `bars_rs` step only while RS_V3_ENABLED is armed
  // (`rs_columns.PHASE3_COLUMNS`); `filters.meta()` leaves out their controls and
  // seats until then. The two text columns print the writer's own names as they
  // are; `clenow_score` is a FRACTION, printed to 2 places, never as a percent.
  rrg_quadrant: { label: 'Rotation', fmt: v => v || '—',
    desc: 'Where the stock sits on a rotation graph against SPY, read on weekly bars built from its daily closes: Leading (stronger than SPY and still gaining ground), Weakening (stronger than SPY but losing pace), Lagging (weaker than SPY and still losing ground) or Improving (weaker than SPY but gaining pace). RRG-style, UCT\'s own formula, the same one the Terminal\'s rotation graph draws, so it will not always match StockCharts; blank until 14 weeks of history exist.' },
  clenow_score: { label: 'Clenow', fmt: num(2), heat: heatSign,
    desc: 'A Clenow-style trend score over the last 90 daily closes: how fast price has been rising, as a yearly rate, multiplied by how steadily it rose (R², from 0 for a jumpy path to 1 for a straight line). 0.50 is about a 50%-a-year pace after that steadiness discount, a negative score is a falling trend, and a smooth climb scores higher than a jumpy one of the same size. It describes the last 90 sessions, not the next ones; blank until 90 sessions exist.' },
  vars_state: { label: 'VARS', fmt: v => v || '—',
    desc: 'Volatility-adjusted relative strength against SPY on daily bars (VARS-style): each day\'s move is counted in units of the stock\'s own typical daily range (its 20-session ATR), SPY\'s move the same way, and the difference is added up over 60 sessions. Strong means the stock has out-moved SPY on that measure and Weak means it has trailed; the second word says whether the reading is above its own 50-session average (rising, improving) or not (fading, falling). Blank until about 130 sessions exist.' },
  // ── UCT RS Exit Warnings (2026-11-13; the chart's rsExit, Mike Webster\'s method) ──
  // Written by the same RS_V2 `bars_rs` step as the ten (`rs_columns.EXIT_COLUMNS`), so they
  // follow that family's seats. `rs_exit_last` prints the writer's own name as it is.
  rs_exit_last: { label: 'RS Exit', fmt: v => v || '—',
    desc: 'The newest of Mike Webster\'s three exit warnings on the RS line against SPY (daily bars, 21- and 50-session simple averages of the RS line): Quick Break (the RS line closed below its 21-day average), Quicksand (later in that same dip it closed below its level on the Quick Break day) or Grateful Dead Break (it closed below its 50-day average). The worse one is named when two fire on the same day. A warning to review the position, not an order to sell; blank when none has fired.' },
  rs_exit_bars_ago: { label: 'Exit Age', fmt: barsAgo,
    desc: 'Sessions since the newest RS exit warning (Quick Break, Quicksand or Grateful Dead Break), "today" on the warning bar; 0 to 9 is "a warning in the last 10 sessions". The count keeps running after the RS line recovers, and a warning is a prompt to review, not an order to sell.' },
  rs_quicksand_bars_ago: { label: 'Quicksand Age', fmt: barsAgo,
    desc: 'Sessions since the RS line last undercut its own Quick Break level within the same dip below its 21-day average (Mike Webster\'s Quicksand), "today" on the warning bar; 0 to 4 is "Quicksand in the last 5 sessions". Blank when none has fired; a warning, not an order to sell.' },
  rs_quick_break_bars_ago: { label: 'Quick Brk Age', fmt: barsAgo,
    desc: 'Sessions since the RS line against SPY last closed below its 21-day simple average after closing at or above it (Mike Webster\'s Quick Break, the first and mildest warning), "today" on the warning bar; blank when none has fired.' },
  rs_dead_break_bars_ago: { label: 'GD Break Age', fmt: barsAgo,
    desc: 'Sessions since the RS line against SPY last closed below its 50-day simple average after closing at or above it (Mike Webster\'s Grateful Dead Break, the most serious of the three), "today" on the warning bar; blank when none has fired. A warning to review, not an order to sell.' },
  // ── UCT RS screens (unit U1, 2026-11-14) ──
  // Written by `rs_post_pass.run` after each build and after the 04:15 ET rating job, only while
  // RS_SCREENS_ENABLED is on; `filters.meta()` leaves out their controls and seats until then.
  // The floor in these sentences is `rs_post_pass.LIQUID_FLOOR` (tests/test_rs_screens_u1_registration.py
  // holds the two together).
  rs_rating_pos: { label: 'RS Rating place', fmt: num(0),
    desc: 'Where this stock ranks by RS Rating among liquid stocks: 1 is the strongest. Liquid means not a fund, price $10 or more, $20M or more traded a day on a 30-day average, and a full year of price history. Stocks that share a rating are told apart by the unrounded score behind it, then by their 3-month value, dollar volume and ticker, so no two share a place; blank for a stock off that list. A place is a rank of past return, not a forecast.' },
  rs_rating_pos_n: { label: 'Stocks ranked', fmt: num(0),
    desc: 'How many liquid stocks the RS Rating place is out of, the same number on every ranked row, so a place reads as "14 of 1,931"; it moves a little each session as stocks cross the price and volume floors, and is blank on a row with no place.' },
  rs_rating_pos_prev20: { label: 'Place a month ago', fmt: num(0),
    desc: 'The RS Rating place this stock held 20 stored sessions earlier, about a month. Blank until that much history is stored, and for a stock that was off the liquid list then or is off it now. A climb is partly stocks bouncing back, so read it as a list to study, not a signal.' },
  rs_pos_1m: { label: '1M place', fmt: num(0),
    desc: 'Where this stock ranks on its 1-month return among liquid stocks: 1 is the strongest. Liquid here means not a fund, price $10 or more and $20M or more traded a day; unlike the RS Rating place it does not need a full year of price history, so a newer listing is ranked too and this list can be longer. Ordered by the exact value behind Rank 1M, so no two share a place; blank for a stock off the liquid list. A single-window place flips more often than the overall one.' },
  rs_pos_3m: { label: '3M place', fmt: num(0),
    desc: 'Where this stock ranks on its 3-month return among liquid stocks: 1 is the strongest. Liquid here means not a fund, price $10 or more and $20M or more traded a day; unlike the RS Rating place it does not need a full year of price history, so a newer listing is ranked too and this list can be longer. Ordered by the exact value behind Rank 3M, so no two share a place; blank for a stock off the liquid list. A single-window place flips more often than the overall one.' },
  rs_pos_6m: { label: '6M place', fmt: num(0),
    desc: 'Where this stock ranks on its 6-month return among liquid stocks: 1 is the strongest. Liquid here means not a fund, price $10 or more and $20M or more traded a day; unlike the RS Rating place it does not need a full year of price history, so a newer listing is ranked too and this list can be longer. Ordered by the exact value behind Rank 6M, so no two share a place; blank for a stock off the liquid list. A single-window place flips more often than the overall one.' },
  rs_pos_12m: { label: '12M place', fmt: num(0),
    desc: 'Where this stock ranks on its 12-month return among liquid stocks: 1 is the strongest. Liquid here means not a fund, price $10 or more and $20M or more traded a day; unlike the RS Rating place it does not need a full year of price history, so a newer listing is ranked too and this list can be longer. Ordered by the exact value behind Rank 12M, so no two share a place; blank for a stock off the liquid list. A single-window place flips more often than the overall one.' },
  rs_rating_session: { label: 'Ratings as of', fmt: v => v || '—',
    desc: 'The market session the RS Rating columns on this row describe. The rating job scores each completed session at 04:15 ET the next morning and the row is refreshed to it; blank when the stock has no rating for that session. It dates the rating columns only, not the price.' },
  rs_rating_score: { label: 'RS Rating score', fmt: num(4),
    desc: 'The unrounded weighted return the RS Rating is a rank of, where 1.0000 means no change over the weighted year. Dozens of stocks share each rating from 1 to 99; this number tells them apart and sets the RS Rating place. It orders stocks and is not a return to quote.' },
  // ── UCT RS screens (unit U4, 2026-11-14) ──
  // Filled only while RS_SCREENS_ENABLED is on: `rs_rating_prev20` by the pass after each build and
  // after the 04:15 ET rating job, the other thirteen by the nightly build itself. `filters.meta()`
  // leaves out their controls and seats until then. Every number in these sentences is a constant of
  // `rs_setup` or `rs_columns`, and the label words are `rs_setup.SETUP_LABELS`
  // (tests/test_rs_screens_u4_registration.py holds each pair together).
  rs_rating_prev20: { label: 'RS a month ago', fmt: num(0),
    desc: 'The RS Rating this stock held 20 stored sessions earlier, about a month. It is the rating now minus its 20-session change, so the three numbers always agree. Blank until 21 sessions of ratings are stored, and for a stock that had no rating that day.' },
  rs_nh_count_20: { label: 'RS highs (20)', fmt: num(0),
    desc: 'On how many of the last 20 sessions the RS line against SPY closed at a 52-week high. A high count means the stock kept outpacing the index, not once. Blank until the stock has about a year of daily bars. It counts the past and is not a forecast.' },
  rs_nh_quiet: { label: 'RS high gap', fmt: num(0),
    desc: 'How many sessions passed between the newest 52-week high in the RS line and the one before it. 1 means highs on back-to-back sessions; a large number means the newest high was the first in a long while. Blank when the bars we read hold fewer than two such highs.' },
  rs_nh_red_bars_ago: { label: 'Down-day RS high', fmt: barsAgo,
    desc: 'Sessions since the RS line last closed at a 52-week high on a market down day, a session SPY closed down 0.5% or more: "today" on that session, blank when the bars we read hold none. Holding up on a weak day is a house reading with no published test.' },
  rs_nhbp_age: { label: 'RS high before price', fmt: barsAgo,
    desc: 'Sessions since the RS line made a 52-week high that price has not yet followed: "today" on the session of the RS high. Price has followed once it closes within 2% of its own 52-week closing high. Blank from then on, when no such RS high came in the last 63 sessions, and when the bars cannot settle it.' },
  rs_nh_span: { label: 'RS high span', fmt: num(0),
    desc: 'Only on a session the RS line closed at a 52-week high: how many sessions the RS line had gone without closing this high, as far as the bars we read go. A larger number is a longer high: 500 means it had not closed this high in about two years. Blank on every other session.' },
  px_below_high_pct: { label: 'Below high', fmt: pct,
    desc: 'How far the last close sits under the highest close of the past 252 sessions, in percent. 0% is a close at that high and the number is never above 0. Measured on closing prices only. Blank until 252 closes exist, and for a stock whose price history contradicts itself.' },
  rs_setup: { label: 'Setup', fmt: v => RS_SETUP_WORDS[v] || '—',
    desc: 'Where price sits against its own averages, by the first rule that matches. Below its 50-day line. Extended: 4 or more ATRs above the 50-day average, 3 or more above the 21-day EMA, or more than 5% past a base pivot. At pivot: 3% below a base pivot to 5% above it. Pullback: a 20-session closing high in the last 15 sessions, the close at least 0.5 ATR under that high, and the low within 0.5 ATR of a rising 8-day or 21-day EMA. Otherwise an uptrend with no setup. Blank when a measure it needs is missing. It describes the chart and is not a recommendation.' },
  rs_tight: { label: 'Tight range', fmt: yesDash,
    desc: 'Yes when the recent closes sit in a tight range, the same reading as the Tight column. It is a second tag beside the Setup label, and it can sit next to any of them.' },
  rs_flag: { label: 'Setup flag', fmt: v => RS_SETUP_WORDS[v] || '—',
    desc: 'A caution beside the Setup label, the first that applies. Buyout pending: one session closed 15% or more above the prior close at least 5 sessions ago and every close since has stayed inside 1.5%. One-day move: over the last 63 sessions one session supplied more than half of the gain and was 15% or more on its own. New issue: fewer than 253 daily bars. Blank when none applies.' },
  rs_near_buy: { label: 'Near a buy point', fmt: tri,
    desc: 'Yes when the Setup label is At pivot or a Pullback, or the range is tight, and the stock is not Extended, Below its 50-day line, Buyout pending or a One-day move. It says where price sits against its own averages and is not a recommendation. Blank when the stock has no Setup label.' },
  atr_ext_ema21: { label: 'ATR Ext 21E', fmt: num(1),
    desc: 'How many ATRs the last close is above the 21-day EMA (negative when below), where ATR is the 14-session average true range. The Setup label reads Extended at 3 or more. Blank until the averages exist, and for a stock with no daily range to measure.' },
  pct_vs_ema8: { label: 'EMA8', fmt: pct,
    desc: 'The last close against the 8-day EMA, in percent: positive above it, negative below. The 8-day is one of the two averages the Setup label reads a pullback against. Blank for a stock whose price history contradicts itself.' },
  pct_vs_ema21: { label: 'EMA21', fmt: pct,
    desc: 'The last close against the 21-day EMA, in percent: positive above it, negative below. The 21-day is one of the two averages the Setup label reads a pullback against. Blank for a stock whose price history contradicts itself.' },
  // ── UCT RS screens, the weekly RS new high (unit U12, 2026-11-14) ──
  // Filled by the nightly build only while RS_SCREENS_ENABLED is on, and only for a stock on the RS
  // liquid floor. The 52 weeks, the 53 the answer needs and the 3% are constants of `rs_columns`
  // (tests/test_rs_screens_u12_weekly.py holds each to these sentences).
  rs_nh_weekly: { label: 'Weekly RS high', fmt: tri,
    desc: 'Yes when the weekly RS line against SPY (the last close of the week divided by the same close of SPY) finished the last full week at or above its highest value of the 52 weeks before it. Only finished weeks count, so the answer changes once a week. Blank until the stock has 53 finished weeks of bars, and for a stock under $10 or under $20M traded a day. It describes the past year and is not a forecast.' },
  rs_nhbp_weekly: { label: 'Weekly RS high before price', fmt: tri,
    desc: 'Yes when the weekly RS line finished the last full week at a 52-week high while the close of that week was still more than 3% below its own highest weekly close of the same 52 weeks. Only finished weeks count. Blank until the stock has 53 finished weeks of bars, and for a stock under $10 or under $20M traded a day. The RS line leading price is a rule traders use, with no published test.' },
  // ── UCT RS screens, UCT RS Leaders' list (unit U12, 2026-11-14) ──
  // Filled by the pass after each build and after the 04:15 ET rating job, only while
  // RS_SCREENS_ENABLED is on. The 50 and the 65 are `rs_screens.LEADERS_TOP_N` and
  // `LEADERS_HOLD_RANK` (tests/test_rs_screens_u12_leaders.py holds both to these sentences).
  rs_leaders_member: { label: 'On RS Leaders', fmt: tri,
    desc: 'Yes when the stock is on the UCT RS Leaders list today. A stock joins when it passes every rule of that screen, and ranks in the top 50 of the stocks that do by RS Rating score. It stays until it falls past 65th or stops passing a rule, so a stock at the edge does not come and go from one day to the next, and the list holds 50 to 65 stocks. Decided once a session. It is a list to study and is not a recommendation.' },
  rs_leaders_days: { label: 'Days on RS Leaders', fmt: num(0),
    desc: 'How many sessions in a row the stock has been on the UCT RS Leaders list, counting today, as far back as our record goes: 1 means it joined today. Blank for a stock that is not on the list. A long run says the stock kept its place among the strongest. It does not say the run will go on.' },
  // ── Fundamental trends (2026-11-21), from SEC filings, point in time (`fund_trends`) ──
  // Worked out each evening from the quarters filed by that session's close and read into the
  // row by the next nightly build. The numbers in these sentences (the 4, the 8, the 25%) are
  // `fund_trends.ACCEL_MAX`, `EPS_STREAK_MAX` and `EPS_STREAK_THRESHOLD` on the server
  // (tests/test_screener_fund_trends.py holds each to these sentences).
  rev_accel_q: { label: 'Rev Accel', fmt: quarters,
    desc: 'How many quarters in a row year-over-year revenue growth has risen, from SEC filings: 1 when the newest quarter grew faster than the quarter before it, 2 when that quarter also grew faster than the one before it, and so on up to 4. 0 means the newest quarter did not grow faster. Only quarters filed by the evening before the build count, and a 10-Q or 10-K can follow the earnings release by days. Blank, never 0, with fewer than two quarters, a missing quarter, or a year-earlier revenue of zero or less.' },
  eps_streak_25: { label: 'EPS 25%+ Qtrs', fmt: quarters,
    desc: 'How many quarters in a row diluted EPS grew at least 25% against the same quarter a year earlier, from SEC filings, counted back from the newest quarter, up to 8. A quarter whose year-earlier EPS was zero or negative has no growth rate, so it ends the count, and when it is the newest quarter this is blank: a turnaround from a loss never counts. 25% is UCT\'s default; the EPS Min columns take any threshold. Not the EPS Gr column, which is the data provider\'s figure.' },
  eps_growth_min_2q: { label: 'EPS Min 2Q', fmt: pct, heat: heatSign,
    desc: 'The lowest year-over-year diluted EPS growth of the last 2 quarters, from SEC filings: "at least 30% in each of the last 2 quarters" is this column at 30 or more. Blank when either quarter has no growth rate (a year-earlier EPS of zero or less) or a quarter is missing. Updates when the 10-Q or 10-K is filed, which can be days after the earnings release.' },
  eps_growth_min_3q: { label: 'EPS Min 3Q', fmt: pct, heat: heatSign,
    desc: 'The lowest year-over-year diluted EPS growth of the last 3 quarters, from SEC filings: "at least 30% in each of the last 3 quarters" is this column at 30 or more. Blank when any of the 3 has no growth rate (a year-earlier EPS of zero or less) or a quarter is missing. Updates when the 10-Q or 10-K is filed, which can be days after the earnings release.' },
  eps_growth_min_4q: { label: 'EPS Min 4Q', fmt: pct, heat: heatSign,
    desc: 'The lowest year-over-year diluted EPS growth of the last 4 quarters, from SEC filings: "at least 30% in each of the last 4 quarters" is this column at 30 or more. Blank when any of the 4 has no growth rate (a year-earlier EPS of zero or less) or a quarter is missing. Updates when the 10-Q or 10-K is filed, which can be days after the earnings release.' },
  net_margin_chg_1y: { label: 'Net Mgn Chg', fmt: points, heat: heatSign,
    desc: 'Trailing-twelve-month net margin now minus the same margin a year earlier, in percentage points, from SEC filings: +2.0 pts means the margin went from, say, 10% to 12%. Uses the four quarters ending at the newest filed quarter and the four ending a year before it. Blank without both. Not the Net Mgn column, which is the data provider\'s current figure.' },
  gross_margin_chg_1y: { label: 'Gross Mgn Chg', fmt: points, heat: heatSign,
    desc: 'Trailing-twelve-month gross margin now minus the same margin a year earlier, in percentage points, from SEC filings. Only for companies that report gross profit, about a third of them, so it is blank for most banks and insurers. Blank without both quarters. Not the Gr Mgn column, which is the data provider\'s current figure.' },
  shares_chg_1y: { label: 'Shares Chg 1Y', fmt: pct,
    desc: 'Shares outstanding on the newest filing\'s cover page against the count about a year earlier, in percent, from SEC filings. Below 0 means fewer shares (net buybacks), above 0 means more (dilution). Split-adjusted, so a stock split is not dilution. Blank for companies with more than one share class and where the split history cannot be verified.' },
  // ── Volume & volatility (2026-11-23), from the row's own stored daily bars (`volume_volatility`) ──
  // The numbers in these sentences (20 / 60 returns, 25 sessions, 0.2%, the 10-session look-back and
  // average, 20 sessions, 10%) are `stock_stats_calc.RV_SESSIONS`, `volume_footprint_calc.AD_WINDOWS`,
  // `AD_MIN_MOVE`, `PIVOT_LOOKBACK`, `PIVOT_MA`, `volume_volatility.PIVOT_SESSIONS` and
  // `market_history_calc.CORRECTION_MIN` on the server (tests/test_screener_volume_volatility.py holds
  // each to these sentences).
  hv_20: { label: 'HV 20', fmt: pctPlain(1),
    desc: 'How much the stock has moved from close to close over the last 20 sessions, annualized, from daily bars: the standard deviation of daily log returns times the square root of 252, the same number STAT prints. Higher means bigger daily swings. Close to close, so an overnight gap counts and the range inside a day does not (that is ATR% and ADR%). Blank with fewer than 21 sessions.' },
  hv_60: { label: 'HV 60', fmt: pctPlain(1),
    desc: 'How much the stock has moved from close to close over the last 60 sessions, annualized, from daily bars: the standard deviation of daily log returns times the square root of 252, the same number STAT prints. Higher means bigger daily swings. Close to close, so an overnight gap counts and the range inside a day does not (that is ATR% and ADR%). Blank with fewer than 61 sessions.' },
  ad_net_25: { label: 'A/D Net 25', fmt: signedInt, heat: heatSign,
    desc: 'Accumulation days less distribution days over the last 25 sessions, from daily bars, as VFP counts them: an accumulation day closes at least 0.2% higher on more volume than the session before, a distribution day at least 0.2% lower on more volume. +5 means five more accumulation days than distribution days. Blank with fewer than 26 sessions or when a session\'s volume is missing. Not the Acc/Dis grade, which is a letter from an up/down volume ratio.' },
  pocket_pivots_20: { label: 'Pocket Piv 20', fmt: num(0),
    desc: 'How many pocket pivots the last 20 sessions held, from daily bars, as VFP finds them: an up day whose volume is above the largest down-day volume of the 10 sessions before it, closing above its 10-day average. Blank with fewer than 31 sessions or when a volume is missing.' },
  days_since_pocket_pivot: { label: 'Last Pocket Piv', fmt: barsAgo,
    desc: 'Sessions since the newest pocket pivot of the last year, from daily bars ("today" means the newest session is one), as VFP finds them: an up day whose volume is above the largest down-day volume of the 10 sessions before it, closing above its 10-day average. Blank when the last year holds none or a volume is missing.' },
  corr_rel_last: { label: 'Drop vs SPX', fmt: ratioX,
    desc: 'In the newest S&P 500 correction that has ended (a fall of 10% or more from a closing high, since regained, as MKTH finds them), how far the stock fell against how far the index fell, from daily bars: 0.50× means it fell half as far, 1.50× half as far again, 0.00× that it did not fall. Below 1 means it held up better. Blank when the stock\'s history does not reach back to that correction.' },
  // ── Beats, insiders & funds (2026-11-23), each read once per build from a held store (`beats_insiders_funds`) ──
  // The numbers here (0.5%, 12 quarters, 30 days) are `sector_earnings_calc.IN_LINE_PCT`,
  // `earnings_intel._QUARTERS_BACK` and `beats_insiders_funds.INSIDER_DAYS` on the server
  // (tests/test_screener_beats_insiders_funds.py holds each to these sentences).
  eps_surprise_last: { label: 'EPS Surp', fmt: pct, heat: heatSign,
    desc: 'The newest report\'s EPS against the analysts\' consensus, in percent, from UCT\'s held earnings results (the Research Earnings tab\'s figures): +8% means 8% above the consensus. Only reports dated on or before the last session count. Blank when there is no comparable consensus, the consensus is under 5 cents, or a newer report is due and has not reached UCT yet.' },
  eps_beat_streak: { label: 'Beat Streak', fmt: quarters,
    desc: 'How many reported quarters in a row beat the EPS consensus, counted back from the newest, by the same rule as the earnings season view: a surprise above 0.5% is a beat, within 0.5% either way is in line. Stops at the first quarter that did not beat; at most the 12 quarters UCT holds. Blank when the newest quarter has no comparable consensus.' },
  sales_surprise_last: { label: 'Sales Surp', fmt: pct, heat: heatSign,
    desc: 'The newest report\'s revenue against the analysts\' consensus, in percent, from UCT\'s held earnings results (the Research Earnings tab\'s figures): +3% means 3% above the consensus. Only reports dated on or before the last session count. Blank when there is no revenue consensus, or a newer report is due and has not reached UCT yet.' },
  sales_beat_streak: { label: 'Sales Beats', fmt: quarters,
    desc: 'How many reported quarters in a row beat the revenue consensus, counted back from the newest by the same rule as Beat Streak: a surprise above 0.5% is a beat, within 0.5% either way is in line. Stops at the first quarter that did not beat; at most the 12 quarters UCT holds. Blank when the newest quarter has no revenue consensus, or a newer report is due and has not reached UCT yet.' },
  eps_growth_next_q: { label: 'EPS NextQ', fmt: pct, heat: heatSign,
    desc: 'The analysts\' EPS consensus for the next quarter against the same quarter a year before, in percent: +40% means 40% above last year\'s EPS. A forecast, not a result. Blank when last year\'s EPS was a loss or is on another basis, when there is no consensus for that quarter, or a newer report is due and has not reached UCT yet.' },
  sales_growth_next_q: { label: 'Sales NextQ', fmt: pct, heat: heatSign,
    desc: 'The analysts\' revenue consensus for the next quarter against the same quarter a year before, in percent. A forecast, not a result. Blank when there is no revenue consensus or no revenue from a year before, or a newer report is due and has not reached UCT yet.' },
  guide_eps_vs_est: { label: 'EPS Guide', fmt: pct, heat: heatSign,
    desc: 'The middle of the company\'s own EPS range for the next quarter against the analysts\' consensus, in percent: +5% means the company guided 5% above it. From the Trade Exchange newswire, kept only when it matches the company\'s report. Blank for the many companies that give no quarterly EPS range, when the consensus is under 5 cents, or a newer report is due and has not reached UCT yet.' },
  eps_yoy_last: { label: 'EPS Growth Q', fmt: pct, heat: heatSign,
    desc: 'The newest report\'s EPS against the same quarter a year before, in percent, as analysts count it: +25% means 25% above last year\'s. Blank when last year\'s quarter was a loss, this one is a loss, or a newer report is due and has not reached UCT yet.' },
  eps_yoy_prior: { label: 'EPS Growth Q-1', fmt: pct, heat: heatSign,
    desc: 'The same EPS growth one report earlier, in percent. Blank when that quarter is missing or has no growth figure.' },
  eps_yoy_low_3: { label: 'EPS Low 3Q', fmt: pct, heat: heatSign,
    desc: 'The lowest EPS growth among the last three reports, as analysts count it: at 25% or more, each of the three grew 25% or more. Blank unless all three have a growth figure and follow one another.' },
  eps_accel_reports: { label: 'EPS Rising', fmt: quarters,
    desc: 'How many reports in a row EPS growth was higher than the report before; 0 when the newest was not. Blank when the newest two reports cannot be compared.' },
  sales_yoy_last: { label: 'Sales Growth Q', fmt: pct, heat: heatSign,
    desc: 'The newest report\'s revenue against the same quarter a year before, in percent. Blank when there is no revenue for either quarter, or a newer report is due and has not reached UCT yet.' },
  sales_yoy_low_3: { label: 'Sales Low 3Q', fmt: pct, heat: heatSign,
    desc: 'The lowest revenue growth among the last three reports, in percent. Blank unless all three have a growth figure and follow one another.' },
  sales_accel_reports: { label: 'Sales Rising', fmt: quarters,
    desc: 'How many reports in a row revenue growth was higher than the report before; 0 when the newest was not. Blank when the newest two reports cannot be compared.' },
  // ── The weekly chart (2026-12-27), from the row's own daily bars resampled to weeks (`weekly_chart`) ──
  pct_vs_10wk: { label: 'vs 10-wk', fmt: pct, heat: heatPos,
    desc: 'How far the price is above or below its 10-week line, the average of the last 10 weekly closes with the current week at the newest price. Follows the live price during the session. Blank under 10 weeks of history.' },
  pct_vs_30wk: { label: 'vs 30-wk', fmt: pct, heat: heatPos,
    desc: 'How far the price is above or below its 30-week line, the one Stan Weinstein reads his stages from. Follows the live price during the session. Blank under 30 weeks of history.' },
  pct_vs_40wk: { label: 'vs 40-wk', fmt: pct, heat: heatPos,
    desc: 'How far the price is above or below its 40-week line. Follows the live price during the session. Blank under 40 weeks of history.' },
  rsi14_weekly: { label: 'RSI Wk', fmt: num(0),
    desc: 'The 14-period RSI of the weekly closes, with the current week at the last close. 0 to 100. Set overnight.' },
  weeks_up: { label: 'Up Weeks', fmt: weeks,
    desc: 'How many finished weeks in a row closed above the week before; 0 when the newest one did not. A week counts once its last trading day has closed.' },
  weekly_tight_pct: { label: 'Tight 3W', fmt: v => v == null ? '—' : `${v.toFixed(1)}%`,
    desc: 'How far apart the last three finished weeks closed: the highest close over the lowest, in percent. Small means tight, 1.5% or less is what traders call three weeks tight.' },
  weekly_vol_ratio: { label: 'Wk Vol×', fmt: v => v == null ? '—' : `${v.toFixed(1)}×`,
    desc: 'The last finished week\'s volume against the ten weeks before it, by the average day, so a week with a holiday is not read as a quiet one. 1.5× is 50% more than usual.' },
  weekly_close_pos: { label: 'Wk Close', fmt: v => v == null ? '—' : `${v.toFixed(0)}%`,
    desc: 'Where the last finished week closed between its low (0%) and its high (100%). A close near the high means buyers held the week.' },
  // Worked out from the lists as they are now, not a stored column (2026-12-28, the server's `on_lists`).
  on_lists: { label: 'Lists', fmt: num(0),
    desc: 'How many of the ready-made lists the stock is on right now. Lists that rank most of the market, warnings and the extended-hours lists do not count, and a list that only narrows another one counts as one with it. Changes as prices do during the session.' },
  // How its group moves today, worked out the same way (the server's `its_group`).
  group_name: { label: 'Group', fmt: v => v || '—',
    desc: 'The group the stock is counted in: its UCT theme, or its industry when it has no theme or one with fewer than 3 stocks. Every stock is in one group.' },
  group_chg_1d: { label: 'Group Chg%', fmt: pct, heat: heatPos,
    desc: 'How the typical stock of its group moves today: the middle one of its stocks\' changes. Measured on stocks of $5 and more that trade $10 million a day, without ETFs. Changes as prices do.' },
  group_up_pct: { label: 'Group Up', fmt: v => v == null ? '—' : `${v.toFixed(0)}%`,
    desc: 'How many of its group\'s stocks are up today, in percent.' },
  vs_group_1d: { label: 'Vs Group', fmt: pct, heat: heatPos,
    desc: 'Its change today less that of its group\'s typical stock: +4% means it is 4 points ahead of its group.' },
  group_place_1d: { label: 'Group Place', fmt: num(0),
    desc: 'The place of its group among the groups rising together today, 1 = strongest. A group counts when 3 in 4 of its stocks are up. Blank when its group is not one of them.' },
  turned_profit_last: { label: 'Turned Profit', fmt: bool,
    desc: 'Whether the newest report is a profit where the same quarter a year before was a loss. Blank when there is no year-ago quarter to compare.' },
  insider_buys_30d: { label: 'Ins Buys 30D', fmt: num(0),
    desc: 'How many SEC Form 4 filings reported an open-market purchase in the last 30 days (filed in the 30 calendar days ending on the last session), matched by the trading symbol the filing names. Every Form 4 in the SEC\'s daily index is read each night, so 0 means none was filed. Purchases only: sales are not counted. Blank while UCT\'s filing store does not reach back the whole 30 days.' },
  insider_buy_value_30d: { label: 'Ins Buy $ 30D', fmt: dollarVol,
    desc: 'The dollars of those open-market purchases, at the prices the filers stated. A purchase with no stated price is counted in Ins Buys 30D but never valued at $0. Blank when no purchase in the window states a price.' },
  fund_net_adds: { label: 'Fund Net Adds', fmt: signedInt, heat: heatSign,
    desc: 'Funds that added to or opened a position, less funds that cut or sold out, from the SEC\'s quarterly fund holdings reports (Form N-PORT: mutual funds and ETFs), each fund\'s newest report against its previous one, adjusted for stock splits. +12 means twelve more funds added than cut. Blank when the change cannot be told (no fund with two reports, or a split that could not be checked for its funds). Funds report about 60 days after each quarter ends.' },
  // ── Held-store columns (2026-11-23), each read once a night from a store UCT already holds (`store_columns`,
  // and `short_columns` for the short interest change) ──
  // The numbers in these sentences (252 and 20 sessions, 1%, 5 members, 4 weeks, 500,000 shares, 0.5%, 30 days,
  // 600 stocks) are `iv_history.RANK_WINDOW`, `RANK_MIN_SESSIONS`, `IV_FLOOR`, `group_stats_calc.MIN_MEMBERS`,
  // `store_columns.GROUP_CHANGE_WEEKS`, `short_data.FLOOR_SHARES`, `estimate_revisions.HELD_TOLERANCE_PCT`,
  // `store_columns.EPS_REV_WINDOW` and `estimate_history.MAX_SYMBOLS` on the server
  // (tests/test_screener_store_columns.py holds each to these sentences).
  iv_rank: { label: 'IV Rank', fmt: num(0),
    desc: 'Where the latest session\'s at-the-money implied volatility sits between its own lowest and highest over the stock\'s logged sessions (up to 252), from 0 (at its lowest) to 100 (at its highest), the same number OSCR and IVH print. From UCT\'s own options log, read once a night. An ATM IV under 1% a year is a data placeholder and never counts. Blank with fewer than 20 logged sessions, a series that has never moved, no reading on the newest session, or while the evening IV rank list is behind.' },
  iv_percentile: { label: 'IV Pctl', fmt: num(0),
    desc: 'The share of the stock\'s earlier logged sessions (up to 252) whose at-the-money implied volatility was below the latest session\'s, from 0 to 100, the same number OSCR and IVH print. One extreme day stretches IV Rank but moves this by one session. From UCT\'s own options log, read once a night. An ATM IV under 1% a year is a data placeholder and never counts. Blank with fewer than 20 logged sessions, a series that has never moved, no reading on the newest session, or while the evening IV rank list is behind.' },
  group_rank: { label: 'Grp Rank', fmt: num(0),
    desc: 'The stock\'s industry group\'s place among all industries, 1 = strongest, as GRPS ranks them each week: by the median 6-month price change of the industry\'s members, and an industry needs at least 5 members with a change to be ranked. The industry comes from the company details GRPS groups by, which can spell an industry differently from the Industry column. Blank when no industry is on file, the industry is too small to rank, or GRPS\'s weekly answer is behind.' },
  group_rank_of: { label: 'Grps Ranked', fmt: num(0),
    desc: 'How many industries GRPS ranked that week: Grp Rank is out of this many. Blank when the stock\'s industry has no rank.' },
  group_rank_chg_4w: { label: 'Grp Chg 4W', fmt: signedInt, heat: heatSign,
    desc: 'How many places the stock\'s industry moved over the last 4 weeks, as GRPS states it: +5 means it climbed five places, -5 that it fell five. Each week is read at its last session. Blank when either week has no place for the industry.' },
  short_interest_chg_pct: { label: 'SI Chg', fmt: pct,
    desc: 'The change in shares sold short since the prior FINRA report, in percent: +25% means a quarter more shares short than in the report before. From the same FINRA short interest list as Short%, which brokers report twice a month and FINRA publishes about a week and a half after each settlement date; the figure SHINT shows. No floor: a stock with few shares short can show a large percent (SHINT\'s up and down lists rank only a stock with at least 500,000 shares short in the prior report). Blank when the FINRA list does not cover the stock, has no prior report for it, or the prior report was zero shares.' },
  next_ex_div_date: { label: 'Ex-Div', fmt: monthDay,
    desc: 'The next ex-dividend date in DVD MARKET\'s list of this week\'s and next week\'s ex-dividend dates, from the row\'s date on. A blank means no ex-date in that window, or a stock the list does not follow, never that the stock pays no dividend. Blank for every stock while the list is not held or does not reach past the last session; the list is read when DVD MARKET is opened.' },
  days_to_ex_div: { label: 'Days→ExDiv', fmt: num(0),
    desc: 'Calendar days from the row\'s date to the next ex-dividend date (0 is the row\'s date), counted the way Days→ER counts. The same window as Ex-Div: a blank means no ex-date this week or next, never no dividend.' },
  eps_rev_up_30d: { label: 'EPS Up 30D', fmt: num(0),
    desc: '1 when the consensus EPS estimate for the next fiscal quarter rose more than 0.5% over the last 30 days, else 0, as EEHSC counts it, from UCT\'s daily estimate snapshots. Only the stocks UCT\'s estimate history tracks: the S&P 500, the most-traded companies and any stock a member opened EEH for, at most 1,500. Blank for every other stock, and while a stock\'s snapshots are still collecting or have a gap.' },
  eps_rev_down_30d: { label: 'EPS Dn 30D', fmt: num(0),
    desc: '1 when the consensus EPS estimate for the next fiscal quarter fell more than 0.5% over the last 30 days, else 0, as EEHSC counts it, from UCT\'s daily estimate snapshots. Only the stocks UCT\'s estimate history tracks: the S&P 500, the most-traded companies and any stock a member opened EEH for, at most 1,500. Blank for every other stock, and while a stock\'s snapshots are still collecting or have a gap.' },
  eps_rev_net_30d: { label: 'EPS Rev 30D', fmt: signedInt, heat: heatSign,
    desc: '+1 when the consensus EPS estimate for the next fiscal quarter rose more than 0.5% over the last 30 days, -1 when it fell more than 0.5%, 0 when it held within 0.5%, as EEHSC counts it, from UCT\'s daily estimate snapshots. Only the stocks UCT\'s estimate history tracks: the S&P 500, the most-traded companies and any stock a member opened EEH for, at most 1,500. Blank for every other stock, and while a stock\'s snapshots are still collecting or have a gap.' },
  // ── Row columns (2026-11-24), worked out each night from the stock's own stored daily bars (`row_columns`) ──
  // The numbers in these sentences (180 and 7 days, 5 years, 5,000 sessions and about 19 years, 5 sessions, 252,
  // 200 and 20 sessions, the t of 2, the funds) are `ipo_lockups.LOCKUP_DAYS`, `BEHIND_DAYS`, `seasonality.MIN_YEARS`,
  // `snapshot_builder.DEEP_BARS`, `earnings_reaction_panel.DRIFT`, `factor_exposure_calc.WINDOW`, `MIN_OBS`, `T_BAR`,
  // `FACTORS`, `beta.WINDOW`, `beta.MIN_OBS` and `stock_stats_calc.CAPTURE_MIN_DAYS` on the server
  // (tests/test_screener_row_columns.py holds each to these sentences).
  days_to_lockup: { label: 'Days→Lockup', fmt: num(0),
    desc: 'Calendar days from the row\'s date to the estimated end of the IPO lockup, when insiders are usually first free to sell: the listing date (the IPO Date column) plus 180 days, moved to the next trading session, the estimate IPO LOCKUP shows. Negative means it ended that many days ago, shown for 7 days. Every value is an estimate: the real date is in the company\'s prospectus, which UCT does not hold. Blank with no listing date, for funds and ADRs (Type: Stock only), and once the estimate is more than 7 days past.' },
  seas_month_avg: { label: 'Seas Avg', fmt: pct, heat: heatSign,
    desc: 'The stock\'s average return in this calendar month over every past year its stored daily bars cover the month end to end, the figure SEAS shows: a month\'s return is its last close over the prior month\'s last close, and the month still running never counts. The month is the last session\'s month. Blank with fewer than 5 such years. The Screener holds up to 5,000 sessions of a stock (about 19 years), so an older stock counts fewer years here than in SEAS. A past pattern is not a forecast.' },
  seas_month_up_pct: { label: 'Seas Up%', fmt: pctPlain(0),
    desc: 'The share of those past years in which the stock rose in this calendar month, the figure SEAS shows: 60% means it rose in 6 of 10. Blank with fewer than 5 such years.' },
  seas_month_years: { label: 'Seas Yrs', fmt: num(0),
    desc: 'How many past years Seas Avg and Seas Up% rest on: each year whose month the stored daily bars cover end to end. Blank under 5.' },
  report_reaction_pct: { label: 'Reaction', fmt: pct, heat: heatSign,
    desc: 'How far the stock closed above (+) or below (-) its previous close on the day it first traded its last earnings report: the same reaction the stock\'s own page shows. That day is the report day or the next session, whichever opened further from its prior close. Blank until the session after the report has closed, and when we hold no dated report.' },
  post_earn_drift_5d: { label: 'Drift 5D', fmt: pct, heat: heatSign,
    desc: 'How far the stock moved in the 5 sessions after its last earnings report\'s reacting session: the close 5 sessions later over the reacting session\'s close, the drift ERX shows. The reacting session is the report day or the next session, whichever opened further from its prior close. The last report is the newest one in UCT\'s held copy of the Research Earnings results. Blank until those 5 sessions have traded (pending, never 0), with no held report, and while the held copy has not caught up with a newer report. Not Last Move, which is the wire\'s peak move on the report.' },
  factor_mkt: { label: 'Mkt Load', fmt: num(2),
    desc: 'How much the stock moves with the market fund (SPY), holding size, growth vs value, momentum, quality and low volatility fixed: 1.00 moves like the market, 1.50 half as much again. From FCTX\'s six-factor regression of the stock\'s daily returns over the last 252 sessions. Shown only when FCTX\'s own t-statistic is above 2; otherwise blank, too uncertain to read. Blank with fewer than 200 shared sessions.' },
  factor_size: { label: 'Size Load', fmt: num(2), heat: heatSign,
    desc: 'The stock\'s loading on the size spread (IWM less SPY) in FCTX\'s six-factor regression over the last 252 sessions: positive trades like small caps, negative like large caps. Shown only when its t-statistic is above 2; otherwise blank, too uncertain to read. Blank with fewer than 200 shared sessions.' },
  factor_growth: { label: 'Growth Load', fmt: num(2), heat: heatSign,
    desc: 'The stock\'s loading on the growth vs value spread (IWF less IWD) in FCTX\'s six-factor regression over the last 252 sessions: positive trades like growth stocks, negative like value stocks. Shown only when its t-statistic is above 2; otherwise blank, too uncertain to read. Blank with fewer than 200 shared sessions.' },
  factor_mom: { label: 'Mom Load', fmt: num(2), heat: heatSign,
    desc: 'The stock\'s loading on the momentum spread (MTUM less SPY) in FCTX\'s six-factor regression over the last 252 sessions: positive trades like recent winners, negative like recent losers. Shown only when its t-statistic is above 2; otherwise blank, too uncertain to read. Blank with fewer than 200 shared sessions.' },
  factor_r2: { label: 'Factor R²', fmt: num(2),
    desc: 'The share of the stock\'s daily moves FCTX\'s six factors explain over the last 252 sessions, from 0 to 1 (0.60 = 60%); the rest is the stock\'s own. Shown whether or not a loading clears the bar. Blank with fewer than 200 shared sessions.' },
  up_capture_1y: { label: 'Up Capt', fmt: pctPlain(0),
    desc: 'On the days SPY rose over the last 252 sessions, the stock\'s average daily move as a percent of SPY\'s, the up capture STAT shows: 120% means it rose 1.2 times as much. Daily, not the monthly figure fund reports use. Blank with fewer than 200 shared sessions or fewer than 20 up days.' },
  down_capture_1y: { label: 'Down Capt', fmt: pctPlain(0),
    desc: 'On the days SPY fell over the last 252 sessions, the stock\'s average daily move as a percent of SPY\'s, the down capture STAT shows: 80% means it fell 0.8 times as much, so under 100% held up better. Daily, not the monthly figure fund reports use. Blank with fewer than 200 shared sessions or fewer than 20 down days.' },
}
