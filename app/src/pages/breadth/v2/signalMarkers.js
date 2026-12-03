/**
 * ⭐ RESEARCH LAB · SIGNALS ON THE CHART (owner 2026-12-01: "mark all the previous … breadth thrusts going back
 * as far as our data goes"). Pure: no React, no ECharts.
 *
 * The detectors are the Event Ledger's own (`views/breadthEvents.js` EVENT_DEFS) run through the Today tab's
 * signal model (`today/signalsModel.js`), so a firing on this chart is the SAME firing the ledger and the Today
 * card name. This file adds only what the chart needs: which fields to fetch, the rows they make, every firing
 * as a date, the S&P after each, and thinned labels.
 *
 * ⛔ A percentile signal (New-Low Washout, New-High Thrust) ranks against the WINDOW scanned here — the loaded
 * history — and the inspector says so; the Today card ranks against 90 sessions.
 */
import { EVENT_DEFS } from '../views/breadthEvents'
import { SIGNAL_DEFINITIONS, detectorContext, firedSeries, firingStarts, forwardReturns } from '../today/signalsModel'

/** The fields the detectors read (one series request: the server takes 8 keys). */
export const SIGNAL_FIELDS = Object.freeze([
  'advancing', 'declining', 'up_vol_ratio', 'mcclellan_osc', 'hvc_52w', 'atr_ext_7', 'new_52w_lows', 'new_52w_highs',
])
/** What the S&P did next, from its closes (its own request). */
export const SIGNAL_PRICE_KEY = 'sp500_close'

/** Forward horizons the inspector shows, in sessions. */
export const SIGNAL_HORIZONS = Object.freeze([
  { h: 21, label: '1 month' },
  { h: 63, label: '3 months' },
  { h: 252, label: '12 months' },
])

/**
 * Plain words for each signal (the inspector): what it is, what it is made of, and a short chart label.
 * `definition` (when it fires) is the Today card's own sentence (SIGNAL_DEFINITIONS), one author.
 */
export const SIGNAL_ABOUT = Object.freeze({
  zweig: {
    short: 'Zweig',
    what: 'A rare burst of buying: the share of advancing stocks swings from washed-out to overwhelming in two weeks or less. It has tended to show up early in new advances.',
    madeOf: 'Advancing and declining stocks each session, as advancers ÷ (advancers + decliners), smoothed into a 10-day exponential average.',
  },
  ftd: {
    short: 'FTD',
    what: 'A strong up day a few days into a rally attempt, after a pullback: the classic sign that a new uptrend may be starting.',
    madeOf: 'QQQ’s daily change, the count of rally days, up / down volume and the recent pullback.',
  },
  vol90up: {
    short: '90% up',
    what: 'Nearly all the day’s volume went into rising stocks: buyers were in control across the board.',
    madeOf: 'Volume in advancing stocks against volume in declining stocks.',
  },
  vol90dn: {
    short: '90% down',
    what: 'Nearly all the day’s volume went into falling stocks: broad, forced selling, often near panic lows.',
    madeOf: 'Volume in declining stocks against volume in advancing stocks.',
  },
  mcclellanHot: {
    short: 'McC hot',
    what: 'Breadth momentum is stretched to the upside: advancers have outpaced decliners unusually hard.',
    madeOf: 'The McClellan oscillator: the gap between fast and slow averages of net advancing stocks.',
  },
  mcclellanCold: {
    short: 'McC cold',
    what: 'Breadth momentum is stretched to the downside: decliners have swamped advancers. Often near short-term lows.',
    madeOf: 'The McClellan oscillator: the gap between fast and slow averages of net advancing stocks.',
  },
  hvcSurge: {
    short: 'HVC',
    what: 'A surge of stocks closing at highs on heavy volume: strong demand from big buyers.',
    madeOf: 'The count of high-volume closes at 52-week highs.',
  },
  atrFroth: {
    short: 'Froth',
    what: 'Many stocks are stretched far above their normal range: a sign of froth that often cools off.',
    madeOf: 'The count of stocks extended more than 7× their average true range.',
  },
  lowWashout: {
    short: 'Washout',
    what: 'New 52-week lows pile up to an extreme: the kind of capitulation that tends to come near bottoms.',
    madeOf: 'The count of new 52-week lows, ranked against the history loaded on the chart.',
  },
  highThrust: {
    short: 'Hi thrust',
    what: 'New 52-week highs surge to an extreme: broad leadership, sometimes early in a move and sometimes late.',
    madeOf: 'The count of new 52-week highs, ranked against the history loaded on the chart.',
  },
})

/** Every signal in the ledger's order, with its plain words. */
export const SIGNALS = Object.freeze(EVENT_DEFS.map(d => ({
  key: d.key, label: d.label, family: d.family,
  definition: SIGNAL_DEFINITIONS[d.key] ?? d.note,
  ...(SIGNAL_ABOUT[d.key] ?? { short: d.label, what: d.note, madeOf: '' }),
})))
export const SIGNAL_BY_KEY = Object.freeze(Object.fromEntries(SIGNALS.map(s => [s.key, s])))

/**
 * The detector rows, NEWEST-FIRST (the model's order), from a series payload (dates ascending, a value list per
 * key) and the FTD dates; `price` = the S&P closes on the same dates (may be null).
 */
export function signalRows({ dates = [], series = {}, ftd = null, price = null } = {}) {
  // an FTD list that arrived (even empty: none in the window) is known for every date; no list at all is unknown
  const known = Array.isArray(ftd)
  const ftdOn = new Set(known ? ftd : [])
  const rows = dates.map((date, i) => {
    const r = { date, is_ftd: known ? ftdOn.has(date) : null }
    for (const k of SIGNAL_FIELDS) r[k] = series?.[k]?.[i] ?? null
    r.sp500_close = price?.[i] ?? null
    return r
  })
  return rows.reverse()
}

/**
 * Every signal over `rows` (newest-first): `{ [key]: { key, measurable, dates (ascending firing days),
 * forward: [{h, label, n, avg, higher}] } }`.
 */
export function scanSignals(rows) {
  if (!rows?.length) return {}
  const ctx = detectorContext(rows)
  const out = {}
  for (const def of EVENT_DEFS) {
    const fired = firedSeries(def, ctx)
    const measurable = fired.some(v => v != null)
    const starts = measurable ? firingStarts(fired) : []
    const fwd = forwardReturns(rows, starts, SIGNAL_HORIZONS.map(x => x.h))
    out[def.key] = {
      key: def.key,
      measurable,
      dates: starts.map(i => rows[i].date).reverse(),
      forward: fwd.map((f, j) => ({ ...f, label: SIGNAL_HORIZONS[j].label })),
    }
  }
  return out
}

/**
 * The chart's event rules for the picked signals: `[{key, date, label}]` in date order, a label only where
 * it will not crowd the one before it (at least `gap` sessions on from the last LABELED rule of any signal).
 */
export function eventMarks(scan, picked, dates, { gap = null } = {}) {
  const idx = new Map((dates ?? []).map((d, i) => [d, i]))
  // a label is ~45 px on a plot ~900 px wide: about one label per 1/18 of the history, never closer than 8 sessions
  const minGap = gap ?? Math.max(8, Math.round((dates?.length ?? 0) / 18))
  const all = []
  for (const key of picked ?? []) {
    for (const date of scan?.[key]?.dates ?? []) {
      if (idx.has(date)) all.push({ key, date, i: idx.get(date) })
    }
  }
  all.sort((a, b) => a.i - b.i)
  let lastLabeled = -Infinity
  return all.map(m => {
    const show = m.i - lastLabeled >= minGap
    if (show) lastLabeled = m.i
    const short = SIGNAL_BY_KEY[m.key]?.short ?? m.key
    return { key: m.key, date: m.date, short, label: show ? short : null }
  })
}

/** Rare enough to be events (owner 2026-12-02: a signal that fires every few weeks is noise); the rest fold away. */
export const RARE_SIGNALS = Object.freeze(['zweig', 'ftd', 'lowWashout'])

/** Sessions either side of a firing when the inspector zooms to it. */
export const FOCUS_PAD = 60
