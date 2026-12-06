/**
 * ⭐ VIEWS (owner 2026-12-02: "make this a really premium product-type section"; the same day: no question phrasing
 * on screen, the rail shows each view as a card: `name`, a sparkline of its `lead` series, today's value — `question`
 * is the card's hover hint). The Charts tab opens a
 * view by the QUESTION it answers, not by a list of series: each one picks the series, the extremes band and the
 * rare signals that answer it, and the "now" headline above the chart says the answer in words. The series picker
 * stays for anyone who wants their own mix ("Customize").
 *
 * Pure data + one pure function: no React.
 */

export const QUESTIONS = Object.freeze([
  {
    id: 'healthy',
    name: 'Market health',
    lead: 'breadth_score',
    question: 'Is the market healthy?',
    hint: 'UCT’s health score with the share of stocks above their 50-day.',
    metrics: ['breadth_score', 'pct_above_50sma'],
    signals: [],
  },
  {
    id: 'participation',
    name: 'Participation',
    lead: 'pct_above_50sma',
    question: 'Is participation expanding?',
    hint: 'Short- and long-term participation, with the extreme zones shaded.',
    metrics: ['pct_above_50sma', 'pct_above_200sma'],
    extremes: true,
    signals: [],
  },
  {
    id: 'washout',
    name: 'Washout watch',
    lead: 'pct_above_20sma',
    question: 'Is this a washout?',
    hint: 'Short-term participation and new 52-week lows, with every washout marked.',
    metrics: ['pct_above_20sma', 'new_52w_lows'],
    extremes: true,
    signals: ['lowWashout'],
  },
  {
    id: 'thrust',
    name: 'Thrusts',
    lead: 'up_4pct_today',
    question: 'Did a thrust just fire?',
    hint: 'Stocks up 4% against down 4%, with every Zweig thrust and follow-through day marked.',
    metrics: ['up_4pct_today', 'down_4pct_today'],
    signals: ['zweig', 'ftd'],
  },
  {
    id: 'leadership',
    name: 'New highs vs lows',
    lead: 'new_52w_highs',
    question: 'Are new highs leading?',
    hint: 'New 52-week highs against new lows.',
    metrics: ['new_52w_highs', 'new_52w_lows'],
    signals: [],
  },
  {
    id: 'agree',
    name: 'Price vs breadth',
    lead: 'sp500_close',
    question: 'Do price and breadth agree?',
    hint: 'Where the S&P and participation disagree, and for how long.',
    study: 'divergence',
  },
])
export const QUESTION_BY_ID = Object.freeze(Object.fromEntries(QUESTIONS.map(q => [q.id, q])))

/**
 * The question a selection answers (its series in any order, with the same extremes shading), or null — so a
 * hand-picked mix, or a preset that happens to share the series, reads as itself.
 */
export function questionFor(selection, study = null, { extremes = false } = {}) {
  if (study) return QUESTIONS.find(q => q.study === study) ?? null
  const key = [...(selection ?? [])].sort().join(',')
  return QUESTIONS.find(q => q.metrics && [...q.metrics].sort().join(',') === key && !!q.extremes === !!extremes) ?? null
}

/**
 * The "now" headline for one series: its latest reading and where it ranks against every reading loaded.
 * `values` oldest → newest (nulls allowed). Returns null with fewer than 20 readings (a rank of so few says nothing).
 *
 *   { value, pct (0–100, share of readings BELOW it), n, side: 'low' | 'high' | 'mid', text }
 */
export function nowReading(values, { since = null } = {}) {
  const nums = (values ?? []).filter(v => typeof v === 'number' && Number.isFinite(v))
  if (nums.length < 20) return null
  let last = null
  for (let i = (values?.length ?? 0) - 1; i >= 0; i--) {
    const v = values[i]
    if (typeof v === 'number' && Number.isFinite(v)) { last = v; break }
  }
  if (last === null) return null
  const below = nums.filter(v => v < last).length
  const pct = Math.round((below / nums.length) * 100)
  const side = pct <= 20 ? 'low' : pct >= 80 ? 'high' : 'mid'
  // ranked against everything LOADED, which can reach further back than the range on screen: say how far
  const pool = since ? `sessions since ${since}` : `the ${nums.length.toLocaleString('en-US')} sessions loaded`
  const text = side === 'low'
    ? `lower than ${100 - pct}% of ${pool}`
    : side === 'high'
      ? `higher than ${pct}% of ${pool}`
      : `in the middle of its range: higher than ${pct}% of ${pool}`
  return { value: last, pct, n: nums.length, side, text }
}

/** The lead series of every view, for the rail's sparklines (one request: the server takes 8 keys). */
export const VIEW_LEADS = Object.freeze([...new Set(QUESTIONS.map(q => q.lead))])

/** Plain names for the headline (the legend keeps its short column names). Anything unlisted uses the registry's. */
export const PLAIN_NAME = Object.freeze({
  breadth_score: 'UCT health score',
  uct_exposure: 'UCT exposure',
  pct_above_5sma: 'Stocks above their 5-day',
  pct_above_10sma: 'Stocks above their 10-day',
  pct_above_20sma: 'Stocks above their 20-day',
  pct_above_50sma: 'Stocks above their 50-day',
  pct_above_200sma: 'Stocks above their 200-day',
  new_52w_highs: 'New 52-week highs',
  new_52w_lows: 'New 52-week lows',
  up_4pct_today: 'Stocks up 4% or more',
  down_4pct_today: 'Stocks down 4% or more',
})

/** "29.6%" for a share of stocks, "36.6" for a score, "1,204" for a count. */
export function headlineValue(key, v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—'
  if (/^pct_/.test(key)) return `${v.toFixed(1)}%`
  if (Math.abs(v) >= 100) return Math.round(v).toLocaleString('en-US')
  return (Math.round(v * 10) / 10).toLocaleString('en-US')
}
