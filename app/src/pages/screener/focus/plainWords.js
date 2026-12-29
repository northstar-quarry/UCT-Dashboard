import { chipLabel } from '../chipLabel'
import { COLUMN_DEFS } from '../columnDefs'

// Plain words for the Focus layout (owner decision 5, 2026-10-14). ONE place: the list's setup
// line, the chart pane's facts and the sort menu all read it, so a column or a structure never
// carries two names on one screen. A column with no entry keeps the label the server's meta gives
// it; a structure with no entry keeps its textbook name.

// "ADR" collides with the "ADRs" type filter, so the range is spelled out.
export const PLAIN_COLUMN_LABELS = {
  ticker: 'Symbol', // as the lists' own heading has it
  prev_day_open: 'Previous day’s open', prev_day_high: 'Previous day’s high', prev_day_low: 'Previous day’s low', prev_day_close: 'Previous day’s close',
  last_report_move_pct: 'Size of its last report move',
  vol_ratio: 'Volume vs avg',
  // Live only: today's volume against what the stock usually trades by this minute.
  rvol_live: 'Volume vs usual by now',
  adr_pct: 'Avg daily range',
  adr_pct_1w: 'Avg daily range (5-day)',
  atr_pct: 'Avg true range',
  pct_vs_sma20: 'vs 20-day avg',
  pct_vs_sma50: 'vs 50-day avg',
  pct_vs_sma200: 'vs 200-day avg',
  pct_vs_ema20: 'vs 20-day exp. avg',
  pct_vs_ema9: 'vs 9-day exp. avg',
  pct_vs_ema10: 'vs 10-day exp. avg',
  // How long it has stood on one side: 12 is twelve sessions above, -3 is three below.
  run_close_ema20: 'Sessions vs 20-day exp. avg',
  run_close_sma50: 'Sessions vs 50-day avg',
  run_close_sma200: 'Sessions vs 200-day avg',
  run_ema9_ema20: 'Sessions 9-day vs 20-day exp. avg',
  run_sma20_sma50: 'Sessions 20-day vs 50-day avg',
  run_sma50_sma200: 'Sessions 50-day vs 200-day avg',
  chg_pct_1d: 'Change today',
  // The live overlay's columns (live_tier.LIVE_COLUMNS), named for the receipt's "Live: ..." line.
  chg_pct_ytd: 'Change YTD',
  chg_from_open_pct: 'Change from open',
  ema20_rising: '20-day exp. avg rising',
  ema10_rising: '10-day exp. avg rising',
  sma20_rising: '20-day avg rising',
  sma50_rising: '50-day avg rising',
  sma200_rising: '200-day avg rising',
  ema_stack_intact: 'Above rising 10 and 20-day exp. avgs',
  ema_touch_count: 'Touches of the 20-day exp. avg (15 days)',
  gap_pct: 'Gap',
  above_50sma: 'Above 50-day avg',
  ma_stack: 'MA stack',
  atr_ext_sma50: 'ATRs from 50-day avg',
  dist_52w_high_pct: 'From 52-week high',
  dist_52w_low_pct: 'From 52-week low',
  // The live tier sets these from the INTRADAY high while every distance above reads the close,
  // so "New 52-week high" next to "From 52-week high: -0.4%" read as a contradiction. The stock
  // touched the high; it did not necessarily close there.
  new_52w_high: 'Hit a 52-week high',
  dist_20d_high_pct: 'From 20-day high',
  dist_20d_low_pct: 'From 20-day low',
  dist_ath_pct: 'From all-time high',
  new_ath: 'Hit an all-time high',
  // The pattern-engine library, never the base read: the row's setup line names base_catalog's
  // structures, and the two detectors share names (Flat Base, Double Bottom, VCP) while
  // disagreeing about which stocks carry them. "Pattern engine: VCP" says whose verdict it is.
  pattern_engine_id: 'Pattern engine',
  pattern_entry_dist_pct: 'To pattern entry',
  pattern_stop_dist_pct: 'To pattern stop',
  pt_upside_pct: 'To price target',
  base_pivot_dist_pct: 'From the buy point',
  body_pct: 'Candle body',
  upper_wick_pct: 'Upper wick',
  lower_wick_pct: 'Lower wick',
  close_position: 'Close in day range',
  candle_type: 'Candle type',
  candle_label: 'Candle',
  // UCT Relative Strength (Phase 2a, 2a-08): the chart's RS line, said plainly. "RS line" is the
  // stock against SPY; "52-week" is the 252-session lookback the chart draws its dots on.
  rs_new_high: 'RS line at a 52-week high',
  rs_nh_before_price: 'RS line at a 52-week high before price',
  rs_nh_red_day: 'RS line at a 52-week high on a red day',
  rs_nh_bars_ago: 'Sessions since the RS high',
  green_on_red_20: 'Up on down days (of 20)',
  rs_line_above_ma: 'RS line above its 21-day avg',
  rs_cross_up_bars_ago: 'Sessions since RS crossed its 21-day avg',
  mansfield: 'Mansfield RS vs 200-day avg',
  mansfield_cross_bars_ago: 'Sessions since Mansfield crossed zero',
  rs_benchmark_agree: 'RS agrees vs SPY and RSP',
  rs_rating_ibd: 'RS rating (IBD-style)',
  rs_rating_chg_5: 'RS rating change, 1 week',
  rs_rating_chg_20: 'RS rating change, 1 month',
  rs_rating_1m: '1-month return rank',
  rs_rating_3m: '3-month average return rank',
  rs_rating_6m: '6-month weighted return rank',
  rs_rating_9m: '9-month weighted return rank',
  rs_rating_12m: '12-month weighted return rank',
  // UCT RS Phase 3 (unit 3-11). The quadrant is read on WEEKLY bars, the other two on daily.
  rrg_quadrant: 'Rotation vs SPY (weekly)',
  clenow_score: 'Clenow trend score (90 days)',
  vars_state: 'Volatility-adjusted RS vs SPY',
  // UCT RS Exit Warnings (Mike Webster's method): the RS line against SPY, daily.
  rs_exit_last: 'Latest RS exit warning',
  rs_exit_bars_ago: 'Sessions since an RS exit warning',
  rs_quicksand_bars_ago: 'Sessions since a Quicksand',
  rs_quick_break_bars_ago: 'Sessions since a Quick Break',
  rs_dead_break_bars_ago: 'Sessions since a Grateful Dead Break',
  // UCT RS screens (unit U1): a place is a position in the liquid-stock ranking, 1 = strongest.
  rs_rating_pos: 'RS Rating place',
  rs_rating_pos_n: 'Stocks ranked',
  rs_rating_pos_prev20: 'Place a month ago',
  rs_pos_1m: '1-month place',
  rs_pos_3m: '3-month place',
  rs_pos_6m: '6-month place',
  rs_pos_12m: '12-month place',
  rs_rating_session: 'Ratings as of',
  rs_rating_score: 'RS Rating score',
  // UCT RS screens (unit U4): the rating a month ago, the RS line's recent highs, the Setup label.
  rs_rating_prev20: 'RS Rating a month ago',
  rs_nh_count_20: 'RS highs in the last 20 sessions',
  rs_nh_quiet: 'Sessions between the last two RS highs',
  rs_nh_red_bars_ago: 'Sessions since an RS high on a market down day',
  rs_nhbp_age: 'Sessions since an RS high ahead of price',
  rs_nh_span: 'How long a high the RS line made',
  px_below_high_pct: 'Below its 52-week closing high',
  rs_setup: 'Setup',
  rs_tight: 'Tight range',
  rs_flag: 'Setup flag',
  rs_near_buy: 'Near a buy point',
  atr_ext_ema21: 'ATRs from 21-day exp. avg',
  pct_vs_ema8: 'vs 8-day exp. avg',
  pct_vs_ema21: 'vs 21-day exp. avg',
  // UCT RS screens (unit U12): the weekly RS new high.
  rs_nh_weekly: 'Weekly RS line at a 52-week high',
  rs_nhbp_weekly: 'Weekly RS high ahead of price',
  // UCT RS screens (unit U12): UCT RS Leaders' list.
  rs_leaders_member: 'On the UCT RS Leaders list',
  rs_leaders_days: 'Sessions on the UCT RS Leaders list',
  // Fundamental trends (2026-11-21): from SEC filings, quarter by quarter.
  rev_accel_q: 'Quarters of rising revenue growth',
  eps_streak_25: 'Quarters of 25%+ GAAP EPS growth',
  eps_growth_min_2q: 'Weakest GAAP EPS growth, last 2 quarters',
  eps_growth_min_3q: 'Weakest GAAP EPS growth, last 3 quarters',
  eps_growth_min_4q: 'Weakest GAAP EPS growth, last 4 quarters',
  net_margin_chg_1y: 'Net margin change vs a year ago',
  gross_margin_chg_1y: 'Gross margin change vs a year ago',
  shares_chg_1y: 'Share count change vs a year ago',
  // Volume & volatility (2026-11-23): from the daily bars.
  hv_20: 'Realized volatility, last 20 sessions',
  hv_60: 'Realized volatility, last 60 sessions',
  ad_net_25: 'Accumulation minus distribution days, 25 sessions',
  pocket_pivots_20: 'Pocket pivots, last 20 sessions',
  days_since_pocket_pivot: 'Sessions since the last pocket pivot',
  corr_rel_last: 'Drawdown vs the S&P 500 in the last correction',
  // Beats, insiders & funds (2026-11-23): from held stores, once a night.
  eps_surprise_last: 'EPS surprise, last report',
  eps_beat_streak: 'Quarters in a row beating EPS estimates',
  sales_surprise_last: 'Sales surprise, last report',
  sales_beat_streak: 'Quarters in a row beating sales estimates',
  eps_growth_next_q: 'EPS growth expected, next quarter',
  sales_growth_next_q: 'Sales growth expected, next quarter',
  guide_eps_vs_est: 'Company EPS guidance vs estimates',
  eps_yoy_last: 'EPS growth, last report',
  eps_yoy_prior: 'EPS growth, report before last',
  eps_yoy_low_3: 'EPS growth, weakest of last 3 reports',
  eps_accel_reports: 'Reports in a row with EPS growth rising',
  sales_yoy_last: 'Sales growth, last report',
  sales_yoy_low_3: 'Sales growth, weakest of last 3 reports',
  sales_accel_reports: 'Reports in a row with sales growth rising',
  turned_profit_last: 'Turned profitable, last report',
  pct_vs_10wk: 'vs 10-week line',
  pct_vs_30wk: 'vs 30-week line',
  pct_vs_40wk: 'vs 40-week line',
  rsi14_weekly: 'Weekly RSI',
  weeks_up: 'Up weeks in a row',
  on_lists: 'On ready-made lists',
  group_name: 'Group',
  group_chg_1d: 'Its group today',
  group_up_pct: 'Group stocks up today',
  vs_group_1d: 'Against its group today',
  group_place_1d: "Its group's place today",
  weekly_tight_pct: 'Last 3 weekly closes, spread',
  weekly_vol_ratio: 'Weekly volume vs the 10 weeks before',
  weekly_close_pos: 'Weekly close in its range',
  insider_buys_30d: 'Insider buy filings, last 30 days',
  insider_buy_value_30d: 'Insider buying in dollars, last 30 days',
  fund_net_adds: 'Funds adding minus funds cutting',
  // Held-store columns (2026-11-23): from stores UCT already holds, once a night.
  iv_rank: 'IV rank against its own history',
  iv_percentile: 'IV percentile against its own history',
  group_rank: 'Industry group rank',
  group_rank_of: 'Industry groups ranked',
  group_rank_chg_4w: 'Industry group rank change, 4 weeks',
  short_interest_chg_pct: 'Short interest change since the prior report',
  next_ex_div_date: 'Next ex-dividend date',
  days_to_ex_div: 'Days to the next ex-dividend date',
  eps_rev_up_30d: 'EPS estimate raised, last 30 days',
  eps_rev_down_30d: 'EPS estimate cut, last 30 days',
  eps_rev_net_30d: 'EPS estimate revision, net, last 30 days',
  // Row columns (2026-11-24): from each stock's own daily bars, once a night.
  days_to_lockup: 'Days to the estimated IPO lockup end',
  seas_month_avg: 'Average return this month, past years',
  seas_month_up_pct: 'Share of past years up this month',
  seas_month_years: 'Years counted for this month',
  report_reaction_pct: 'Reaction to its last report',
  post_earn_drift_5d: 'Move in the 5 sessions after the last report',
  factor_mkt: 'Market factor loading',
  factor_size: 'Size factor loading (small caps positive)',
  factor_growth: 'Growth vs value factor loading (growth positive)',
  factor_mom: 'Momentum factor loading',
  factor_r2: 'Share of moves the factors explain',
  up_capture_1y: 'Up capture against SPY, last year',
  down_capture_1y: 'Down capture against SPY, last year',
}

export const plainColumnLabel = key => PLAIN_COLUMN_LABELS[key] || null

/** A stored name nobody has words for, as words: "uct_ratings" → "UCT ratings". */
export const keyWords = key => {
  const said = String(key || '').replace(/_+/g, ' ').trim().replace(/\b(uct|rs|eps|ema|sma|atr|adr)\b/g, w => w.toUpperCase())
  return said.charAt(0).toUpperCase() + said.slice(1)
}
/** A column's name with no help from the registry: the plain one, else its own header. ⛔ Never the key. */
export const bareName = key => plainColumnLabel(key) || COLUMN_DEFS[key]?.label || keyWords(key)

// Preset labels are written to stand alone ("Over 4%"); mid-sentence the operator word reads
// lowercase ("Avg daily range over 4%"). Only these words: a name, a ticker or an acronym keeps
// its capitals.
const OPERATOR_WORDS = /^(Over|Under|Above|Below|At least|At most|More than|Less than|Between|Within|Up|Down|Near|Rising|Falling|Positive|Negative)\b/
const midSentence = s => String(s).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())
export const lowerOperator = s => String(s ?? '').replace(/^(.*?:\s*)(.*)$/, (m, head, rest) => head + rest.replace(OPERATOR_WORDS, w => w.toLowerCase()))

// A rule that compares two columns ("this week's range below the 30-day one"), said whole. The shared chip has only the
// first column's name for it, so it read "Matches Change today".
const SIDE = { gt_col: 'above', gte_col: 'at or above', lt_col: 'below', lte_col: 'at or below' }
// A yes/no rule is its name; wanted the other way it is "Not …", or the "not" stands where it is said: "200-day avg not
// rising", "RS line not at a 52-week high", "Did not hit a 52-week high". Mid-sentence a word drops its capital ("Not above
// 50-day avg"); an acronym and a name keep it ("Not HVC", "Not Russell 2000").
export const requiresFalse = v => v === 0 || v === false || v === '0'
const SUBJECT = /^(.*\b(?:RS line|RS high|avg)) (at|above|ahead|rising)\b/
const NAME = /^(?!(?:In|On) )\S+ (?:[A-Z]|\d+$)/
const notWords = label => (SUBJECT.test(label) ? label.replace(SUBJECT, '$1 not $2') : label.startsWith('Hit ') ? `Did not hit ${label.slice(4)}`
  : `Not ${NAME.test(label) ? label : midSentence(label)}`)
export const yesNoWords = (label, spec) => (requiresFalse(spec.value) ? notWords(label) : label)

// A comparison that means something a trader has a sentence for: today's change is at least the distance past the buy
// point exactly when the close before today was at or under it.
const SAID = { 'chg_pct_1d gte_col base_pivot_dist_pct': 'Closed at or under the buy point the day before' }
/** The sentence for a column-against-column rule, or null for any other. `labelOf`: a column's name when it has no plain one. */
export function relationWords(key, label, spec, labelOf = bareName) {
  const side = SIDE[spec?.op]
  if (!side || !spec.other) return null
  return SAID[`${key} ${spec.op} ${spec.other}`] || `${label} ${side} ${midSentence(plainColumnLabel(spec.other) || labelOf(spec.other))}`
}

// Compact only at |v| >= 10000. The unit is chosen AFTER rounding to one
// decimal, so 999999 steps up to 1M instead of reading 1000K.
export function compact(n) {
  if (Math.abs(n) < 10000) return null
  for (const [d, s] of [[1e3, 'K'], [1e6, 'M'], [1e9, 'B']]) {
    const x = Number((n / d).toFixed(1))
    if (Math.abs(x) < 1000 || d === 1e9) return `${x}${s}`
  }
  return null
}

// Labels from the shared chipLabel carry raw numbers; any run of 5+ digits reads compactly.
export const compactDigits = s => String(s).replace(/\d{5,}(?:\.\d+)?/g, m => compact(Number(m)) ?? m)

// A rule said the way a trader says it: "Above the 40-week line", "Within 10% of the 52-week high", "EPS up 25%+ in the last
// report", never "vs 40-week line > 0%". null for a rule these sentences do not fit (the chip label says it).
const LINES = {
  pct_vs_sma20: '20-day avg', pct_vs_sma50: '50-day avg', pct_vs_sma200: '200-day avg', pct_vs_ema20: '20-day exp. avg',
  pct_vs_ema8: '8-day exp. avg', pct_vs_ema9: '9-day exp. avg', pct_vs_ema10: '10-day exp. avg', pct_vs_ema21: '21-day exp. avg',
  pct_vs_10wk: '10-week line', pct_vs_30wk: '30-week line', pct_vs_40wk: '40-week line', base_pivot_dist_pct: 'buy point',
}
const HIGHS = { dist_20d_high_pct: '20-day high', dist_52w_high_pct: '52-week high' }
const GROWTH = {
  eps_yoy_last: ['EPS', 'in the last report'], eps_yoy_prior: ['EPS', 'in the report before last'], eps_yoy_low_3: ['EPS', 'in each of the last 3 reports'],
  sales_yoy_last: ['Sales', 'in the last report'], sales_yoy_low_3: ['Sales', 'in each of the last 3 reports'],
}
const RISING = { eps_accel_reports: 'EPS', sales_accel_reports: 'Sales' }
const THREE_DAYS = { min_volume_3d_prior: 'shares on each of the 3 days before' }
const MOVES = {
  chg_pct_1d: [n => `Up ${n}%+ today`, n => `Down ${n}%+ today`],
  group_chg_1d: [n => `Its group is up ${n}%+ today`, n => `Its group is down ${n}%+ today`],
  vs_group_1d: [n => `${n}%+ ahead of its group today`, n => `${n}%+ behind its group today`],
  report_reaction_pct: [n => `Closed up ${n}%+ on its last report`, n => `Closed down ${n}%+ on its last report`],
}
export function wholeWords(key, spec) {
  const { op, min, max, values } = spec || {}
  const least = op === 'gt' || op === 'gte'
  const line = LINES[key]
  if (line) {
    if (least && min === 0) return `Above the ${line}`
    if ((op === 'lt' || op === 'lte') && max === 0) return `Below the ${line}`
    if (op === 'between' && min === 0 && max > 0) return `Up to ${max}% above the ${line}`
    if (op === 'between' && max === 0 && min < 0) return `Up to ${-min}% below the ${line}`
    if (op === 'between' && min < 0 && max > 0) return `${-min}% below to ${max}% above the ${line}`
    return null
  }
  if (key === 'security_type') return op === 'not_in' && values?.length === 1 && values[0] === 'ETF' ? 'Not an ETF' : null
  if (key === 'chg_from_open_pct') return op === 'gt' && min === 0 ? 'Up from the open' : op === 'lt' && max === 0 ? 'Down from the open' : null
  if (key === 'days_to_earnings') return op === 'between' && min === 0 && max > 0 ? `Earnings within ${max} day${max === 1 ? '' : 's'}` : null
  if (key === 'close_cv_pct') return op === 'lte' && max > 0 ? `Closes vary ${max}% or less over 10 days` : null
  if (key === 'market_cap' && least && min > 0) return `Market cap ${op === 'gt' ? 'over ' : ''}$${compact(min) ?? min}${op === 'gt' ? '' : '+'}`
  if (THREE_DAYS[key] && least && min > 0) return `${op === 'gt' ? 'Over ' : ''}${compact(min) ?? min}${op === 'gt' ? '' : '+'} ${THREE_DAYS[key]}`
  // Today's move, the stock's own and its group's (itsGroup.js).
  if (key === 'group_name') return op === 'in' && values?.length === 1 ? `Its group is ${values[0]}` : null
  if (key === 'group_place_1d') return op !== 'lte' || !(max >= 1) ? null : max === 1 ? 'In the group rising most today' : `In one of the ${max} groups rising most today`
  if (MOVES[key]) {
    const [up, down] = MOVES[key]
    if (op === 'gte' && min > 0) return up(min)
    if (op === 'lte' && max < 0) return down(-max)
    return key === 'group_chg_1d' && op === 'lt' && max > 0 ? `Its group is up less than ${max}% today` : null
  }
  if (key === 'group_up_pct') return op === 'gte' && min > 0 ? `${min}%+ of its group is up today` : op === 'lte' && max > 0 ? `${max}% or less of its group is up today` : null
  if (op !== 'gte' || !Number.isFinite(min)) return null
  if (HIGHS[key]) return min < 0 ? `Within ${-min}% of the ${HIGHS[key]}` : null
  if (key === 'dist_52w_low_pct') return min > 0 ? `${min}%+ above the 52-week low` : null
  if (key === 'dollar_vol_30d') return min > 0 ? `Trades $${compact(min) ?? min}+ a day` : null
  if (key === 'gap_pct') return min > 0 ? `Gapped up ${min}%+` : null
  if (key === 'last_report_move_pct') return min > 0 ? `Moved ${min}%+ on its last report` : null   // a size: up or down
  if (GROWTH[key]) return min > 0 ? `${GROWTH[key][0]} up ${min}%+ ${GROWTH[key][1]}` : null
  if (RISING[key]) return min > 1 ? `${RISING[key]} growth rising ${min}+ reports in a row` : null
  if (key === 'on_lists') return min === 1 ? 'On a ready-made list' : min > 1 ? `On ${min} or more ready-made lists` : null
  if (key === 'weeks_up') return min === 1 ? 'Closed up last week' : min > 1 ? `Closed up ${min}+ weeks in a row` : null
  if (key === 'weekly_vol_ratio') return `Weekly volume ${min}×+ its 10-week average`
  if (key === 'weekly_close_pos' && min > 0 && min < 100) return `Closed in the top ${100 - min}% of the week's range`
  return null
}

// The volume rule the ready-made screens share: the live pace while the session has one, else the finished day's volume
// against its average, both at the same multiple. { min }, or null for any other set of criteria.
export function volumeRule(logic) {
  const [live, day, ...more] = logic?.any || []
  const [none, avg, ...rest] = day?.all || []
  const same = !more.length && !rest.length && live?.key === 'rvol_live' && live.op === 'gte' && none?.none?.length === 1 && none.none[0].key === 'rvol_live'
    && avg?.key === 'vol_ratio' && avg.op === 'gte' && avg.min === live.min
  return same && Number.isFinite(live.min) ? { min: live.min } : null
}
/** What a screen's own criteria ask for, in a few words. */
export const logicWords = logic => {
  const volume = volumeRule(logic)
  return volume ? `Volume ${volume.min}×+ its usual` : 'Custom criteria'
}

// The Focus layout's label for an active filter: the shared chip label (the old page's, unchanged)
// with the plain column name and the operator word lowercased. "Avg daily range: over 4%".
export function focusChipLabel(def, spec) {
  if (!def) return ''
  const plain = plainColumnLabel(def.key) || plainColumnLabel(def.column) || def.label
  const relation = relationWords(def.key, plain, spec)
  if (relation) return relation
  const whole = wholeWords(def.key, spec)
  if (whole) return whole
  if (def.type === 'bool' && spec?.op === 'eq') return yesNoWords(plain, spec)
  return lowerOperator(chipLabel({ ...def, label: plain }, spec))
}

// The server's meta with each filter's label said plainly, for the Filters drawer's headings. The server's own name stays
// beside it (`also`), so that a search for it finds the filter. Only labels change; keys, presets and order are the
// server's. Same object back when nothing moves.
export function plainMeta(meta) {
  if (!Array.isArray(meta?.filters)) return meta
  let moved = false
  const filters = meta.filters.map(f => {
    const plain = plainColumnLabel(f.key) || plainColumnLabel(f.column)
    if (!plain || plain === f.label) return f
    moved = true
    return { ...f, label: plain, also: f.label }
  })
  return moved ? { ...meta, filters } : meta
}

// One short fact per column, for the chart pane's fact line.
const sessions = n => `${n} session${n === 1 ? '' : 's'}`
const ratingDelta = (v, span) => v === 0 ? `unchanged in a ${span}` : `${v > 0 ? 'up' : 'down'} ${Math.abs(v)} in a ${span}`
const FACTS = {
  vol_ratio: v => `Volume ${v.toFixed(1)}× avg`,
  rvol_live: v => `Volume ${v.toFixed(1)}× usual by now`,
  adr_pct: v => `Avg daily range ${v.toFixed(1)}%`,
  // UCT Relative Strength (Phase 2a, 2a-08). A flag at 0 is no fact (the pane says what IS, not
  // what is not); an age of 0 is "today"; the rating is "N of 99" so the scale travels with it.
  rs_new_high: v => v === 1 ? 'RS line at a 52-week high' : null,
  rs_nh_before_price: v => v === 1 ? 'RS line at a 52-week high while price is not' : null,
  rs_nh_red_day: v => v === 1 ? 'RS line at a 52-week high on a red day' : null,
  rs_nh_bars_ago: v => v === 0 ? 'RS line at a 52-week high today' : `RS high ${sessions(v)} ago`,
  green_on_red_20: v => `Up on ${v} down day${v === 1 ? '' : 's'} in the last 20 sessions`,
  rs_line_above_ma: v => v === 1 ? 'RS line above its 21-day avg' : 'RS line below its 21-day avg',
  rs_cross_up_bars_ago: v => v === 0 ? 'RS line crossed above its 21-day avg today' : `RS line crossed above its 21-day avg ${sessions(v)} ago`,
  mansfield: v => `Mansfield RS ${v >= 0 ? '+' : ''}${v.toFixed(2)}% vs its 200-day avg`,
  mansfield_cross_bars_ago: v => v === 0 ? 'Mansfield RS crossed zero today' : `Mansfield RS crossed zero ${sessions(v)} ago`,
  rs_benchmark_agree: v => v === 1 ? 'RS slope agrees vs SPY and RSP' : 'RS slope differs vs SPY and RSP',
  rs_rating_ibd: v => `RS rating ${Math.round(v)} of 99`,
  rs_rating_chg_5: v => `RS rating ${ratingDelta(v, 'week')}`,
  rs_rating_chg_20: v => `RS rating ${ratingDelta(v, 'month')}`,
  rs_rating_1m: v => `1-month return rank ${Math.round(v)} of 99`,
  rs_rating_3m: v => `3-month average return rank ${Math.round(v)} of 99`,
  rs_rating_6m: v => `6-month weighted return rank ${Math.round(v)} of 99`,
  rs_rating_9m: v => `9-month weighted return rank ${Math.round(v)} of 99`,
  rs_rating_12m: v => `12-month weighted return rank ${Math.round(v)} of 99`,
  // UCT RS Phase 3 (unit 3-11): the Clenow score is a fraction, so it prints as the number, never a %.
  clenow_score: v => `Clenow trend score ${v.toFixed(2)} over 90 sessions`,
  // RS Exit Warnings: an age of 0 is "today"; a warning is a prompt to review, never "sell".
  rs_exit_bars_ago: v => v === 0 ? 'RS exit warning today' : `RS exit warning ${sessions(v)} ago`,
  rs_quicksand_bars_ago: v => v === 0 ? 'RS Quicksand today' : `RS Quicksand ${sessions(v)} ago`,
  rs_quick_break_bars_ago: v => v === 0 ? 'RS Quick Break today' : `RS Quick Break ${sessions(v)} ago`,
  rs_dead_break_bars_ago: v => v === 0 ? 'RS Grateful Dead Break today' : `RS Grateful Dead Break ${sessions(v)} ago`,
}

export function plainFact(key, v) {
  const f = FACTS[key]
  return f && typeof v === 'number' && Number.isFinite(v) ? f(v) : null
}

// The chart pane's ONE volume fact: the live "by now" reading when the session has one, else the
// completed-session ratio. Never both: two volume numbers side by side read as a contradiction.
export const volumeFact = row => plainFact('rvol_live', row?.rvol_live) || plainFact('vol_ratio', row?.vol_ratio)

// The RS rating said once, with its week's move folded in: "RS rating 94 of 99, up 6 in a week".
// Null when the rating job has not rated the name (no rating, no sentence).
export function rsRatingFact(row) {
  const head = plainFact('rs_rating_ibd', row?.rs_rating_ibd)
  if (!head) return null
  const chg = plainFact('rs_rating_chg_5', row?.rs_rating_chg_5)
  return chg ? `${head}, ${chg.replace(/^RS rating /, '')}` : head
}

// The ONE RS-line fact for a row: the most specific flag that fired, else the line's phase. Never
// two: "at a 52-week high" and "at a 52-week high before price" side by side read as a repeat.
export function rsLineFact(row) {
  return plainFact('rs_nh_before_price', row?.rs_nh_before_price)
    || plainFact('rs_nh_red_day', row?.rs_nh_red_day)
    || plainFact('rs_new_high', row?.rs_new_high)
    || plainFact('rs_line_above_ma', row?.rs_line_above_ma)
}

// Structure names that are trader shorthand, said plainly. The textbook name stays in the tooltip
// (setupLine's tooltipFor). Keys are the library's labels exactly as base_catalog ships them; a
// label with no entry keeps its textbook name. Each plain name is a noun phrase in sentence case,
// so it reads after "Has a" in the why strip; the ones that cannot are in STRUCTURE_SENTENCES.
export const PLAIN_STRUCTURE_NAMES = {
  'Cheat (3-C)': 'Early entry inside a cup (3-C)',
  'Low Cheat': 'Early entry low in a base',
  'EMA Crossback': 'Pullback through the 9- and 20-day avgs',
  'Wyckoff Spring': 'Dip below the range floor, then reclaimed',
  'Three Weeks Tight': 'Three tight weekly closes',
  'Stage 4 Breakdown': 'Breaking down in a downtrend',
  'Square Box': 'Short boxy base',
  'Green Line Breakout': 'Breakout above its highest monthly high',
  'Saucer': 'Long, shallow rounded base',
  'Ugly Double Bottom': 'Double bottom with a higher second low',
  'Darvas Box': 'Price box with a set ceiling and floor',
  'Pocket Pivot': 'Up day on more volume than recent selling',
  'Buyable Gap-Up': 'Big gap up that held',
  'Climax Top': 'Exhaustion run after a long advance',
  // The trend SHAPES: every stock carries exactly one. They describe the trend, never a setup.
  'Advancing Structure': 'Uptrend: higher highs and lows',
  'Declining Structure': 'Downtrend: lower highs and lows',
  'Contracting Range': 'Range narrowing',
  'Expanding Range': 'Range widening',
  'Undefined Structure': 'No clear trend',
}

// The trend shapes (base_catalog's SHAPES axis): a description of the trend, not a setup.
export const TREND_SHAPES = new Set(['Advancing Structure', 'Declining Structure', 'Contracting Range', 'Expanding Range', 'Undefined Structure'])

export const plainStructure = name => PLAIN_STRUCTURE_NAMES[name] || name

// "Has a …" reads wrong for a state ("Has a Declining Structure") or a plural ("Has a Three tight
// weekly closes"), so those say what the stock is doing instead.
const STRUCTURE_SENTENCES = {
  'Three Weeks Tight': 'Has three tight weekly closes',
  'Stage 4 Breakdown': 'Breaking down in a downtrend',
  'Advancing Structure': 'In an uptrend: higher highs and lows',
  'Declining Structure': 'In a downtrend: lower highs and lows',
  'Contracting Range': 'Its swing range is narrowing',
  'Expanding Range': 'Its swing range is widening',
  'Undefined Structure': 'No clear trend in its swings',
}

// A structure filter, said as what the stock has. A plain name is sentence case, so its first word
// drops its capital mid-sentence; a textbook name ("Inside Day") keeps its capitals.
export function structureSentence(label) {
  if (STRUCTURE_SENTENCES[label]) return STRUCTURE_SENTENCES[label]
  const plain = PLAIN_STRUCTURE_NAMES[label]
  const name = plain ? plain.replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase()) : String(label ?? '')
  return `Has ${/^[aeiou]/i.test(name) ? 'an' : 'a'} ${name}`
}

// A pattern-engine filter, said as the ENGINE's verdict: "Pattern engine flagged a VCP", "...flagged
// a flat base". Never "Has a flat base": that is what the base read says (structureSentence), and the
// engine and the base read disagree about which stocks carry the same-named pattern. `label` is the
// preset label the server ships; with none, the delimiter-wrapped detector id (",flat_base,").
// Article by sound: "an" before a vowel, or before an acronym whose first letter's name starts
// with one ("an NR7", "an RSI"), else "a".
export function patternEngineSentence(label, value) {
  const raw = label || String(value ?? '').replace(/^,+|,+$/g, '').replace(/_/g, ' ')
  const name = String(raw).trim().split(' ')
    .map(w => (/^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w)).join(' ')
  if (!name) return 'Pattern engine flagged a pattern'
  const first = name.split(' ')[0]
  // An all-caps word is read letter by letter: "an NR7", "a VCP", "a U and R".
  const an = /^[A-Z0-9]+$/.test(first) ? /^[AEFHILMNORSX]/.test(first) : /^[aeiou]/i.test(first)
  return `Pattern engine flagged ${an ? 'an' : 'a'} ${name}`
}

// "Flat Base" -> "Flat base": a title read mid-sentence ("Flat base pivot"). Capitalised words after
// the first drop their capital; acronyms, tickers and codes ("3-C", "EMA") keep theirs.
export const sentenceCase = s => String(s ?? '').split(' ')
  .map((w, i) => (i > 0 && /^[A-Z][a-z]+(-[A-Z][a-z]+)*$/.test(w) ? w.toLowerCase() : w)).join(' ')
