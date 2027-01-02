/**
 * Reconstructs the course of a Robinhood-style 1D portfolio curve for a broker
 * account. Fetches the 5-minute bars of the session shown for every stock held, and
 * for the largest of those sold in it (in parallel), then sums Σ(close × signedShares)
 * at each timestamp via the pure buildIntradayEquitySeries. Only runs when `enabled`
 * (i.e. the 1D range is selected).
 * Where the line starts and ends is not decided here: lineOfTheDay holds it to the figures above it. So the cash and the
 * options are not asked for (2027-01-01: with them here, every new price of an option read the bars of all holdings again).
 *
 * TERM-033: a holding whose bars could not be READ is not a holding that did not
 * move. The builder forward-fills a symbol with no bars at its previous close, so a
 * swallowed failure drew that holding flat all session and the curve's shape was made
 * up. A failed read now withholds the reconstruction (series null, `failedSymbols`
 * names them) rather than draw a curve that is partly invented.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import useShownSession from '../../../hooks/useShownSession'
import { serverNow } from '../../../lib/serverClock'
import { bookOf, buildIntradayEquitySeries, holdingsOfTheDay, londonDay, nyDate } from '../lib/intradayEquity'

// TERM-033: the marker a FAILED bars read resolves to (never an empty session).
const BARS_FAILED = Symbol('bars read failed')
const NOTHING = { account: undefined, points: null, at: null }
const NONE = []
const SOLD_WITH_BARS = 12      // a day trader sells fifty stocks; those beyond the largest step to their price at their sale

/** The session's bars of every stock, { [symbol]: bars, or BARS_FAILED }. */
const readBars = (symbols, session) => Promise.all(
  symbols.map((sym) =>
    // a whole day from 4:00 to 20:00 has 192: with 160 the line of an evening began at 6:40
    fetch(`/api/bars/${encodeURIComponent(sym)}?tf=5&bars=200`, { credentials: 'include' })
      .then((r) => {
        if (!r.ok) throw new Error(`Request failed (${r.status})`)
        return r.json()
      })
      .then((d) => [sym, (d?.bars || []).filter((b) => typeof b?.t === 'number' && nyDate(b.t) === session)], () => [sym, BARS_FAILED]),
  ),
).then(Object.fromEntries)

export default function useIntradayEquityCurve({
  account = null,                                       // whose line it is
  positions = [],
  options = [],                                         // not in the line; but when one is bought or sold, the day is read once more
  sold = NONE,                                          // the account's `closedInSession`: until its sale each of them was held like the others
  prices = {},
  bell,                                                 // where the day's part of the line ends, and is an evening said beside "Today"? (holdingsOfTheDay)
  evening = false,
  enabled = false,
}) {
  const [line, setLine] = useState(NOTHING)
  const [loading, setLoading] = useState(false)
  const [failedSymbols, setFailedSymbols] = useState([])
  const [asked, setAsked] = useState(0)                 // Try again reads the bars once more

  // The same day as the "Today" above the line. With the calendar day there was no line from midnight on and all weekend.
  const session = useShownSession()
  const held = useMemo(() => positions.filter((p) => p && !p.isOption && Number.isFinite(p.shares)), [positions])
  const gone = useMemo(() => (sold || NONE).filter((c) => c.day >= session), [sold, session])
  const symbols = useMemo(() => {
    const own = new Set(held.map((p) => p.symbol)), size = new Map()
    for (const c of gone) if (!own.has(c.symbol)) size.set(c.symbol, (size.get(c.symbol) || 0) + c.shares * c.to)
    return [...own, ...[...size].sort((a, b) => b[1] - a[1]).slice(0, SOLD_WITH_BARS).map(([sym]) => sym)].sort()
  }, [held, gone])
  const heldKey = bookOf(held, [], gone), optionsKey = bookOf([], options)
  // Key ONLY on prev_close (stable all day) — keying on price/change_pct made
  // the effect re-run on EVERY live tick, re-firing the whole per-position
  // /api/bars fan-out every ~2s (the 524-class fetch storm). The price-derived
  // prev-close fallback is read from a ref at resolution time instead.
  const prevKey = symbols
    .map((s) => `${s}:${prices?.[s]?.prev_close ?? ''}`)
    .join('|')
  const pricesRef = useRef(prices)
  pricesRef.current = prices
  // Has any of them traded in this session? Until then there is no bar to ask for.
  const begun = symbols.some((s) => prices?.[s] && prices[s].market_closed !== true)
  const drawn = useRef(null)                            // what the line on the screen was read for
  const read = useRef(null)                             // the bars on hand, or on their way, and what they were asked for

  // A page that slept (the computer, or a tab in the background, where the options' prices stand still) has missed bars: read them once
  // more. And five minutes later again, when that failed or the session had no bar yet: a page opened before the market begins the line by
  // itself. A new session is read anyway, below.
  const slot = Math.floor(serverNow() / 300_000), coinDay = londonDay(serverNow() / 1000), today = nyDate(serverNow() / 1000)
  const away = document.hidden
  const coins = symbols.some((s) => prices?.[s]?.asset_class === 'crypto')
  const last = useRef({ slot, session, heldKey, optionsKey, coinDay })
  const readIn = useRef(slot)                           // the five minutes the bars were read in
  const again = useRef(null)                            // 'failed', 'empty' or null
  useEffect(() => {
    if (away) return
    const was = last.current
    // An option bought or sold: what was noted until then is of another book (dayNotes). Not when the options only arrive after the shares:
    // the bars are of this minute then. Until 2027-01-01 every opening of an account with options read all of them twice.
    const traded = heldKey === was.heldKey && optionsKey !== was.optionsKey && slot !== readIn.current
    // ⛔ (2027-01-02) Not while nothing has traded: a page left open from 4:00 on asked for the bars of ten stocks every five minutes until 9:30.
    const missing = again.current === 'failed' || (again.current === 'empty' && begun)
    // ⛔ (2027-01-02) At London's midnight a coin's "Today" starts anew, and what was noted by day is of the one before. Bars that go to the bell take its place.
    const turned = coins && was.coinDay !== coinDay && readIn.current * 300 < bell
    if (enabled && was.session === session && (slot - was.slot > 2 || traded || turned || (missing && slot !== was.slot))) setAsked((n) => n + 1)
    last.current = { slot, session, heldKey, optionsKey, coinDay }
  }, [enabled, slot, session, away, heldKey, optionsKey, begun, coins, coinDay, bell])

  useEffect(() => {
    if (!enabled || !symbols.length) {
      setLine(NOTHING)
      drawn.current = null                              // none is on the screen any more: a read that fails now has to be said
      setFailedSymbols([])
      setLoading(false)                                 // of an account whose bars were still on their way
      read.current = null                               // back from another period, the day has gone on
      return undefined
    }
    let cancelled = false
    const of = `${account}|${heldKey}|${session}`
    // ⛔ (2027-01-02) A close before that arrives after the bars draws the line anew, from the bars that are there or on their way. It read all of
    // them a second time, at every opening of the page.
    // (Nor is a read that failed kept for them: until then "Couldn't load today's prices" stayed under figures that had come back by themselves.)
    if (read.current?.of !== of || read.current.asked !== asked || read.current.failed) {
      const at = Math.floor(serverNow() / 1000)
      readIn.current = Math.floor(at / 300)
      read.current = { of, asked, at, bars: readBars(symbols, session) }
      setLoading(!again.current)                        // asked by itself: nothing on the page moves
    }
    const { at, bars } = read.current
    bars.then((barsOf) => {
      if (cancelled) return
      const failed = symbols.filter((sym) => barsOf[sym] === BARS_FAILED)
      setFailedSymbols(failed)
      setLoading(false)
      if (failed.length) {
        again.current = 'failed'
        read.current.failed = true                      // asked once more when the closes before arrive, and five minutes later
        if (drawn.current !== of) setLine({ ...NOTHING, account })       // a line already drawn from the same holdings' bars of this session stays
        return
      }
      // Each POSITION stands where its own "Today" starts: one bought in this session at its fill, not at the close before. A rule of its
      // own here put a stock without a trade yet at the close of two days ago, and one whose close is missing (the feed says 0) at nothing.
      const pieces = holdingsOfTheDay({ positions: held, sold: gone, barsOf, prices: pricesRef.current, session }, { bell, evening, coinDay }), points = buildIntradayEquitySeries(pieces)
      drawn.current = points && of
      // (No piece of the day is left, or the bars are of a session that is over and none of them counts: later ones will not either.)
      again.current = points || !pieces.length || (nyDate(at) !== session && symbols.some((sym) => barsOf[sym]?.length)) ? null : 'empty'
      setLine({ account, points, at })
    })

    return () => {
      cancelled = true
    }
    // (`today`: a coin bought in this session counts from its fill until midnight in New York, then from London's like the others.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, account, heldKey, prevKey, asked, session, bell, evening, coinDay, today])

  // ⛔ (2027-01-01) Until its own bars are there, an account has no line. It wore the one of the account before it, under its own "Today".
  const mine = line.account === account
  return {
    series: mine ? line.points : null,
    readAt: mine ? line.at : null,                      // epoch seconds
    loading: loading || (enabled && symbols.length > 0 && !mine),
    failedSymbols: mine ? failedSymbols : [],
    retry: () => { again.current = null; setAsked((n) => n + 1) },
  }
}
