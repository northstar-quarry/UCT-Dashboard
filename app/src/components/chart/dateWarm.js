// app/src/components/chart/dateWarm.js
//
// ⭐ THE DATE IS WARMED DIGIT BY DIGIT (2026-11-28, zero-network plan PR 1.2). A member typing a date into the chart's
// date box ("3/14/2006", then Enter) sends an intraday chart to the window ending at that date, which reads the history
// lake (PR 1.1: historyFeed `windowBars`). The read's index and pieces cost one edge hop (~40-60 ms) AFTER Enter; the
// date is known a keystroke earlier, as soon as its year is whole. So each draft the box parses to a whole date primes
// the lake for that window (the store facade's `primeLake`: index + the pieces that read takes, into the page's HTTP
// cache), for the front symbol and the list's next row on either side (neighborFrames `scanNeighborsFor`: ahead[0],
// behind[0]), on every intraday timeframe the chart's colour group shows (the linked charts' own windows).
//   - A newer text aborts the older (one AbortController per date): a date typed past is never warmed to the end.
//   - Enter, a blur or the same date again keep the warm (the jump reads what it brought in).
//   - Nothing on the touch tier (≤1024 px: no hardware keyboard to type ahead on, and a phone's data is the member's),
//     at the present (a date at or past today reads the plain key), on D/W/M, or with the bar store off.
import { BARSTORE } from './barStoreSwitch'
import { viewWindowOfDate } from './viewWindow'
import { isIntradayTf } from '../../data/barStore/types'
import { getBarStore } from '../../data/barStore'
import { viewKeyFor } from '../../data/barStore/prefetch'
import { etDateLabel } from './barTime'
import { draftYears, parseDate } from './dateText'

/** The list rows warmed beside the front symbol (ahead[0] and behind[0] of scanNeighborsFor's order). */
export const DATE_WARM_NEIGHBORS = 2
/** The first year a draft is warmed ahead for (`ahead`): the history lake's floor is 2003-09 (barStore/historyFeed.js). */
export const DATE_AHEAD_FIRST_YEAR = 2003
/** A day long past: asked of the date box only for the span Go would frame at ANY past date (ChartWidget `onDateDraft`
 *  gives `ahead` the rows of that view; pages/charts/widgets/dateBoxNav `anchorFor`: the member's span, whatever the day). */
export const DATE_AHEAD_SPAN_AT = Date.UTC(2004, 0, 2)

/** (2027-01-01) The date box names the one window whose rows stay in the store until its chart opens (`draft`).
 *  `localStorage['uct.barStore.dateKeep'] = '0'`: it names none, as before. */
export const DATE_KEEP_KEY = 'uct.barStore.dateKeep'
const dateKeepOn = () => { try { return globalThis.localStorage?.getItem(DATE_KEEP_KEY) !== '0' } catch { return true } }

const _touchTier = () => {
  try { return typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 1024px)')?.matches } catch { return false }
}

/**
 * @param {object} [o]
 * @param {() => object} [o.store] the bar store (default: the app's)
 * @param {boolean} [o.enabled] default: the bar store is on
 * @param {() => boolean} [o.touch] the touch tier test
 * @param {() => number} [o.now] ms (the present's date)
 */
export function createDateWarm({ store = getBarStore, enabled = BARSTORE, touch = _touchTier, now = Date.now } = {}) {
  let cur = null   // { sig, ac, typed }: `typed` when the draft named the pane's timeframe (a typed date, read ahead)
  /** The front chart's own window, read into the store ahead of Go (see draft). Never throws, never rejects.
   *  ⚡ (2026-12-19, the date sweeps 12-10..12-18) ...WHEREVER THE ANSWER COMES FROM. It was read ahead only where the lake
   *  answers a window (store.lakeCarriesWindow), so a window the lake does not carry (no lake, or a key whose lake read fell
   *  back) waited at Go for the server's `to=` read (p50 668 ms). Now it is asked ahead too, and `race`: a window the lake
   *  carries is raced against the server's `to=` read at once (network `_windowRace`, no head start), the first whole answer
   *  lands. A cold lake answered SLOWER than the origin (12-18: lake 185-400 ms, origin 125-175), and a warm waited on it
   *  first, with no ceiling. */
  // ⚡ (2026-12-22) `front`: the FRONT symbol's own window, the one Go draws ~200 ms on. Its lake pieces are asked as a
  // waiting chart's (`wanted`: at once, not among the eight background places beside the rows' primes; network
  // `_windowReadOne`). The rows beside it keep their turn.
  // (`drawn`, 2026-12-26: the drawn rows of the view Go gives, all its read lands: network `_trimWindow`)
  // ⛔⛔ (2026-12-28, the design-7 cloud A/A rows: 601 of 756 intraday jumps read their window TWICE, and all 20 staged ones were
  // this) `session`: IN THE SESSION THE CHART SHOWS. It named none, which is the regular session's: on a chart showing
  // extended hours the read ahead was then not the read Go makes, so Go asked the same window again (one more 8,000-row lake
  // read and its merge, in front of the paint), and where the page's own rows answered it (network `_windowFromHeld`, a
  // regular-hours rule) the chart was painted without its extended bars, which the second read then put in: the view moved.
  const _readAhead = (s, key, ac, depth, front = false, drawn = 0, session = 'rth') => {
    try {
      if (!s?.ensure) return
      const p = s.ensure(key, { priority: 'background', warm: true, race: true, session, ...(front ? { wanted: true } : {}), ...(depth > 0 ? { depth } : {}), ...(drawn > 0 ? { drawn } : {}), ...(ac ? { signal: ac.signal } : {}) })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* a warm only */ }
  }
  const stop = () => { if (cur) { try { cur.ac?.abort() } catch { /* aborted */ } cur = null } }
  let pre = null   // { chart, ac, asked }: the draft whose year is not whole yet (`ahead`): one edit of one chart
  const stopAhead = () => { if (pre) { try { pre.ac?.abort() } catch { /* aborted */ } pre = null } }
  const _iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10)
  return {
    /**
     * ⭐ (2026-12-22, the date sweeps 12-20/12-21: 68 of 113 late date jumps waited on rows that were not on the page at
     * Enter) THE DRAFT BEFORE ITS YEAR IS WHOLE. `draft` below starts when the year is whole, ~205 ms before Enter, and a
     * lake piece the edge's data center had never read takes longer than that to its first byte (100-640 ms; ~20 ms
     * once the edge holds it). The year is typed LAST: every date the draft can still become names the window the front
     * chart would read there, and the EDGE is asked to hold those windows' pieces (the store facade's
     * `lakeEdgeWarmWindows`: HEADs, no body, each piece once a page). Nothing is read into the store and no origin is
     * asked: the read-ahead of the whole date does that, as before, and finds the edge warm.
     * What the draft says so far (dateText `draftYears`), each year of the lake's span, the newest first:
     *   - the month and the day: the window ending that day (the likeliest pieces, up to the feed's cap);
     *   - the month only: the window ending the month's last day;
     *   - not even the month ("0", "1"): the window ending each month's last day.
     *   Before the day is whole the ask is ALL OR NOTHING (`whole`): a draft still too open to name few pieces asks none
     *   (a 15-60m series is a piece a year, so its every piece is asked at the first key; a 1m series waits for the month).
     *   The day typed then adds only the pieces the month's last day did not name (a window early in a month reaches into
     *   the piece before it).
     *   - The pane's own symbol and timeframe only (intraday; the windows Go can draw), nothing on the touch tier.
     *   - A further key refines: the same ask again is nothing new, and nothing in flight is given up for it (the pieces
     *     of the narrower draft are among those of the wider one). The year typed whole: the HEADs already out run on.
     *   - Another chart (symbol, timeframe, session), a text that is no draft, or the edit ended ('') gives the asks up.
     * @param {string} text the box's masked draft
     * @param {{sym: string, tf: string, showExtended?: boolean, depth?: number}} ctx `depth`: the rows the view Go gives draws
     * @returns {string[]} the windows whose pieces were asked for (none when nothing was due)
     */
    ahead(text, { sym, tf: paneTf = null, showExtended = false, depth = 0 } = {}) {
      if (!enabled || !sym || paneTf == null || !isIntradayTf(String(paneTf)) || touch()) { stopAhead(); return [] }
      if (parseDate(text, { whole: true }) != null) return []
      const today = etDateLabel(Math.floor(now() / 1000))
      const part = draftYears(text, { from: DATE_AHEAD_FIRST_YEAR, to: Number(today.slice(0, 4)) })
      if (!part) { stopAhead(); return [] }
      const front = String(sym).toUpperCase()
      const chart = `${front}|${paneTf}|${showExtended ? 1 : 0}`
      if (pre && pre.chart !== chart) stopAhead()
      const sig = `${part.month ?? ''}/${part.day ?? ''}`
      if (pre?.asked.has(sig)) return []
      const s = store()
      if (!s?.lakeEdgeWarmWindows) return []
      const months = part.month != null ? [part.month] : [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
      const keys = []
      for (const y of part.years) {
        for (const m of months) {
          // (day 0 of the next month is this month's last day)
          const iso = part.day != null ? _iso(y, m, part.day) : _iso(y, m + 1, 0)
          if (iso >= today) continue
          const window = viewWindowOfDate(iso, String(paneTf))
          const key = window ? viewKeyFor(front, String(paneTf), { showExtended, window }) : null
          if (key) keys.push(key)
        }
      }
      if (!keys.length) return []
      if (!pre) pre = { chart, ac: typeof AbortController !== 'undefined' ? new AbortController() : null, asked: new Set() }
      pre.asked.add(sig)
      try {
        const p = s.lakeEdgeWarmWindows(keys, { ...(depth > 0 ? { bars: depth } : {}), ...(part.day == null ? { whole: true } : {}), ...(pre.ac ? { signal: pre.ac.signal } : {}) })
        if (p && typeof p.catch === 'function') p.catch(() => {})
      } catch { /* a warm only */ }
      return keys
    },
    /**
     * The date box's draft parsed (`ms`: UTC midnight of a whole date, null while it is not one).
     * @param {number|null} ms the draft's date (chart/dateText parseDate(text, {whole: true}): the date Enter goes to)
     * @param {{sym: string, neighbors?: string[], tfs?: Iterable<string>, showExtended?: boolean, tf?: string}} ctx
     *   `tf`: the pane's OWN timeframe. ⭐ (2026-12-02, zero-network item 3) For the front symbol on that timeframe the
     *   window is also READ into the store behind its prime (store.ensure, background, a warm): the pieces primed above
     *   sit in the HTTP cache only, and Go then still paid their decode and the read's own tasks after the key. Read
     *   ahead, the rows are in the registry under the key Go reads, so the pane's read at Go is a memory hit. Given up with
     *   the draft (the same signal); (2026-12-19) asked whoever answers it, lake or server (`_readAhead`).
     *   ⚡ (2026-12-09, GO TO A DATE: the first row click after a jump took 94-399 ms) ...AND THE ROWS BESIDE IT. Their
     *   windows were primed here and read into the store only at Go (useDateWindowWarm), so a row clicked in the first
     *   few hundred ms after Go waited on that read, and the colour group's every chart with it (useSymbolHandoff: one
     *   frame for all). Read ahead with the front's, the rows are held at Go: the hidden layer and the neighbour frames
     *   prepare them as they do at the present. The same rule (the pane's timeframe, the lake only, the draft's signal).
     *   `rest`: ⭐ (2026-12-02, review of #3748) a calendar day RESTED on (pages/charts/widgets/dateRest.js), not typed.
     *   A rest never replaces or stops a live TYPED draft (one that named `tf`): that draft's prime and read-ahead are
     *   what Go reads, and a pointer passing over the calendar must not send Go back to the cold lake path. So while a
     *   typed draft is live a rest is a no-op (also on the touch tier, at the present, or on the typed date itself);
     *   a rest still replaces an earlier rest, and a typed draft replaces a rest.
     * @returns {string[]} the keys primed (none when nothing was due)
     */
    // `depth` (2026-12-10): the rows the chart's view draws at the date (its width and the lookback). Read ahead at fewer,
    // Go painted them in a wide view and the chart's own read then filled the rest in: a staged paint.
    draft(ms, { sym, neighbors = [], tfs = [], showExtended = false, tf: paneTf = null, rest = false, depth = 0, drawn = 0 } = {}) {
      if (rest && cur?.typed) return []
      if (!enabled || !sym || touch()) { stop(); return [] }
      const iso = Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null
      if (!iso || iso >= etDateLabel(Math.floor(now() / 1000))) { stop(); return [] }
      const syms = [...new Set([sym, ...neighbors.slice(0, DATE_WARM_NEIGHBORS)].map((s) => String(s || '').toUpperCase()).filter(Boolean))]
      const frames = [...new Set([...tfs].map(String))].filter((tf) => isIntradayTf(tf))
      const sig = `${iso}|${syms.join(',')}|${frames.join(',')}|${showExtended ? 1 : 0}|${paneTf ?? ''}`
      if (cur?.sig === sig) return []
      stop()
      if (!frames.length) return []
      const ac = typeof AbortController !== 'undefined' ? new AbortController() : null
      cur = { sig, ac, typed: !rest && paneTf != null }
      const s = store()
      const keys = []
      for (const tf of frames) {
        const window = viewWindowOfDate(iso, tf)
        if (!window) continue
        for (const sy of syms) {
          const key = viewKeyFor(sy, tf, { showExtended, window })
          if (!key) continue
          keys.push(key)
          // ⛔⛔ (2027-01-01, two cloud counts: 57 of 204 intraday jumps read their window twice) ITS ROWS STAY UNTIL GO. They had landed
          // before Enter and were gone at Enter: on a page at its bar budget the next landing (the row beside it, at this very date) took them
          // out again, for no chart had shown them yet (registry `_evict`). The ticker box names its ticker for this (`expect`); a date
          // names this ONE KEY (review of #7156: naming the ticker kept the windows of the dates typed before it too, twice the budget at the widest zoom).
          if (sy === syms[0] && paneTf != null && !rest && tf === String(paneTf) && dateKeepOn()) { try { s?.registry?.expect?.('date', key) } catch { /* a warm only */ } }
          try { s?.primeLake?.(key, ac ? { signal: ac.signal } : undefined) } catch { /* a warm only */ }
          if (paneTf != null && tf === String(paneTf)) _readAhead(s, key, ac, depth, sy === syms[0], drawn, showExtended ? 'eth' : 'rth')
        }
      }
      return keys
    },
    /** Give the warm in flight up (a text that is no date any more), and the asks `ahead` has not sent. */
    cancel: () => { stop(); stopAhead() },
  }
}
