/**
 * Reconstructs the course of a Robinhood-style 1D portfolio curve for a broker
 * account. Fetches each equity holding's 5-minute bars for the session shown (in
 * parallel), then sums Σ(close × signedShares) at each timestamp via the pure
 * buildIntradayEquitySeries. Only runs when `enabled` (i.e. the 1D range is selected).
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
import { countsFromFill, todayReferenceFor } from '../../../lib/journal-2-0'
import { serverNow } from '../../../lib/serverClock'
import { bookOf, buildIntradayEquitySeries } from '../lib/intradayEquity'

// TERM-033: the marker a FAILED bars read resolves to (never an empty session).
const BARS_FAILED = Symbol('bars read failed')
const NOTHING = { account: undefined, points: null, at: null }

const etDateOf = (epochSeconds) =>
  new Date(epochSeconds * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

/** The bars since a position was bought in this session: from the bar of its fill, or, when only the day is known, from the first one that
 *  traded at its price. What the stock did before that was not the member's. */
function sinceFill(bars, p) {
  const at = Date.parse(p.entryDate) / 1000
  if (at % 86400) return bars.filter((b) => b.t + 300 > at)
  const first = bars.findIndex((b) => b.l <= p.entryPrice && p.entryPrice <= b.h)
  return bars.slice(Math.max(0, first))
}

export default function useIntradayEquityCurve({
  account = null,                                       // whose line it is
  positions = [],
  options = [],                                         // not in the line; but when one is bought or sold, the day is read once more
  prices = {},
  enabled = false,
}) {
  const [line, setLine] = useState(NOTHING)
  const [loading, setLoading] = useState(false)
  const [failedSymbols, setFailedSymbols] = useState([])
  const [asked, setAsked] = useState(0)                 // Try again reads the bars once more

  const held = useMemo(() => positions.filter((p) => p && !p.isOption && Number.isFinite(p.shares)), [positions])
  const symbols = useMemo(() => [...new Set(held.map((p) => p.symbol))].sort(), [held])
  const heldKey = bookOf(held), optionsKey = bookOf([], options)
  // Key ONLY on prev_close (stable all day) — keying on price/change_pct made
  // the effect re-run on EVERY live tick, re-firing the whole per-position
  // /api/bars fan-out every ~2s (the 524-class fetch storm). The price-derived
  // prev-close fallback is read from a ref at resolution time instead.
  const prevKey = symbols
    .map((s) => `${s}:${prices?.[s]?.prev_close ?? ''}`)
    .join('|')
  const pricesRef = useRef(prices)
  pricesRef.current = prices
  // The same day as the "Today" above the line. With the calendar day there was no line from midnight on and all weekend.
  const session = useShownSession()
  const drawn = useRef(null)                            // what the line on the screen was read for

  // A page that slept (the computer, or a tab in the background, where the options' prices stand still) has missed bars: read them once
  // more. And five minutes later again, when that failed or the session had no bar yet: a page opened before the market begins the line by
  // itself. A new session is read anyway, below.
  const slot = Math.floor(serverNow() / 300_000)
  const away = document.hidden
  const last = useRef({ slot, session, heldKey, optionsKey })
  const readIn = useRef(slot)                           // the five minutes the bars were read in
  const again = useRef(false)
  useEffect(() => {
    if (away) return
    const was = last.current
    // An option bought or sold: what was noted until then is of another book (dayNotes). Not when the options only arrive after the shares:
    // the bars are of this minute then. Until 2027-01-01 every opening of an account with options read all of them twice.
    const traded = heldKey === was.heldKey && optionsKey !== was.optionsKey && slot !== readIn.current
    if (enabled && was.session === session && (slot - was.slot > 2 || traded || (again.current && slot !== was.slot))) setAsked((n) => n + 1)
    last.current = { slot, session, heldKey, optionsKey }
  }, [enabled, slot, session, away, heldKey, optionsKey])

  useEffect(() => {
    if (!enabled || !symbols.length) {
      setLine(NOTHING)
      setFailedSymbols([])
      setLoading(false)                                 // of an account whose bars were still on their way
      return undefined
    }
    let cancelled = false
    setLoading(!again.current)                          // asked by itself: nothing on the page moves
    const at = Math.floor(serverNow() / 1000)
    readIn.current = Math.floor(at / 300)

    Promise.all(
      symbols.map((sym) =>
        // a whole day from 4:00 to 20:00 has 192: with 160 the line of an evening began at 6:40
        fetch(`/api/bars/${encodeURIComponent(sym)}?tf=5&bars=200`, { credentials: 'include' })
          .then((r) => {
            if (!r.ok) throw new Error(`Request failed (${r.status})`)
            return r.json()
          })
          .then(
            (d) => {
              const bars = (d?.bars || []).filter(
                (b) => typeof b?.t === 'number' && etDateOf(b.t) === session,
              )
              return [sym, bars]
            },
            () => [sym, BARS_FAILED],
          ),
      ),
    ).then((pairs) => {
      if (cancelled) return
      const failed = pairs.filter(([, bars]) => bars === BARS_FAILED).map(([sym]) => sym)
      setFailedSymbols(failed)
      const of = `${account}|${heldKey}|${session}`
      if (failed.length) {
        again.current = drawn.current === of
        if (!again.current) setLine({ ...NOTHING, account })       // a line already drawn from the same holdings' bars of this session stays
        setLoading(false)
        return
      }
      const barsOf = Object.fromEntries(pairs)
      const latestPrices = pricesRef.current
      // Each POSITION stands where its own "Today" starts: one bought in this session at its fill, not at the close before. A rule of its
      // own here put a stock without a trade yet at the close of two days ago, and one whose close is missing (the feed says 0) at nothing.
      const holdings = held.map((p) => ({
        shares: p.side === 'Short' ? -p.shares : p.shares,
        start: todayReferenceFor(p, latestPrices?.[p.symbol], session),
        bars: countsFromFill(p, latestPrices?.[p.symbol], session) ? sinceFill(barsOf[p.symbol], p) : barsOf[p.symbol],
      }))
      const points = buildIntradayEquitySeries(holdings)
      drawn.current = points && of
      again.current = !points
      setLine({ account, points, at })
      setLoading(false)
    })

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, account, heldKey, prevKey, asked, session])

  // ⛔ (2027-01-01) Until its own bars are there, an account has no line. It wore the one of the account before it, under its own "Today".
  const mine = line.account === account
  return {
    series: mine ? line.points : null,
    readAt: mine ? line.at : null,                      // epoch seconds
    loading: loading || (enabled && symbols.length > 0 && !mine),
    failedSymbols: mine ? failedSymbols : [],
    retry: () => setAsked((n) => n + 1),
  }
}
