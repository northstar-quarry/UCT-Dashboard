/**
 * What each Today chart metric is, in plain words (owner 2026-12-01: an ⓘ to click instead of a delayed hover).
 * `what` = one or two sentences; `read` = how to read it. Keyed by PANEL_CATALOG id; a metric without an entry
 * shows no ⓘ (panelAbout.test.js keeps the catalog covered).
 */
const ma = n => ({
  what: `The share of stocks trading above their ${n} moving average.`,
  read: `Rising means more stocks are joining the trend; falling means fewer. Very low readings often mark washed-out markets.`,
})
export const PANEL_ABOUT = Object.freeze({
  pct_above_5sma: ma('5-day'),
  pct_above_10sma: ma('10-day'),
  pct_above_20sma: ma('20-day'),
  pct_above_20ema: ma('20-day exponential'),
  pct_above_40sma: ma('40-day'),
  pct_above_50sma: ma('50-day'),
  pct_above_100sma: ma('100-day'),
  pct_above_150sma: ma('150-day'),
  pct_above_200sma: ma('200-day'),
  breadth_score: {
    what: 'UCT’s overall breadth health score, 0 to 100, combining participation, momentum, highs and lows, and volume.',
    read: 'Above 60 is a healthy tape, below 40 a weak one.',
  },
  adv_dec: {
    what: 'Stocks up on the day against stocks down on the day. The line is the net: advancers minus decliners.',
    read: 'Positive means most stocks are rising; the further from zero, the broader the move. "Both lines" in ⋯ shows the two counts.',
  },
  from_open: { what: 'Stocks above their opening price against stocks below it.', read: 'Shows whether buyers or sellers have controlled the session since the open.' },
  up_down_4pct: {
    what: 'Stocks up 4% or more today against stocks down 4% or more.',
    read: 'Big moves show conviction. More 4% gainers than losers is a strong-momentum day.',
  },
  up_down_20pct_5d: { what: 'Stocks up 20% or more over 5 days against stocks down 20% or more.', read: 'A read on short-term momentum extremes.' },
  mcclellan_osc: {
    what: 'The McClellan oscillator: the gap between fast and slow averages of net advancing stocks.',
    read: 'Above zero, breadth momentum is improving; −80 or lower is oversold, above 80 overbought.',
  },
  highs_lows: {
    what: 'Stocks making new 52-week highs against stocks making new 52-week lows.',
    read: 'Healthy uptrends keep making more new highs than new lows.',
  },
  highs_lows_20d: { what: 'Stocks making new 20-day highs against new 20-day lows.', read: 'A faster read than the 52-week version.' },
  near_52w_high: { what: 'Stocks trading within reach of their 52-week high.', read: 'More names near highs means leadership is broad.' },
  new_ath: { what: 'Stocks making new all-time highs today.', read: 'The strongest leaders in the market.' },
  stages: {
    what: 'Stocks in a stage 2 uptrend against stocks in a stage 4 downtrend.',
    read: 'More stage 2 than stage 4 names means the market favors trend followers on the long side.',
  },
  on_volume: { what: 'Stocks rising on above-average volume against stocks falling on it.', read: 'Volume shows whether big money is behind the move.' },
  up_vol_ratio: { what: 'Volume in rising stocks divided by volume in falling stocks.', read: 'Above 1, more volume is flowing into gainers. It builds through the day.' },
  spy_close: { what: 'The S&P 500 ETF’s price through the session.', read: 'Compare it with the breadth charts to see if the index and the average stock agree.' },
  qqq_close: { what: 'The Nasdaq 100 ETF’s price through the session.', read: 'Compare it with the breadth charts to see if tech and the broad market agree.' },
})
