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

/** The list rows warmed beside the front symbol (ahead[0] and behind[0] of scanNeighborsFor's order). */
export const DATE_WARM_NEIGHBORS = 2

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
  const _readAhead = (s, key, ac, depth) => {
    try {
      if (!s?.ensure) return
      const p = s.ensure(key, { priority: 'background', warm: true, race: true, ...(depth > 0 ? { depth } : {}), ...(ac ? { signal: ac.signal } : {}) })
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch { /* a warm only */ }
  }
  const stop = () => { if (cur) { try { cur.ac?.abort() } catch { /* aborted */ } cur = null } }
  return {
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
    draft(ms, { sym, neighbors = [], tfs = [], showExtended = false, tf: paneTf = null, rest = false, depth = 0 } = {}) {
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
          try { s?.primeLake?.(key, ac ? { signal: ac.signal } : undefined) } catch { /* a warm only */ }
          if (paneTf != null && tf === String(paneTf)) _readAhead(s, key, ac, depth)
        }
      }
      return keys
    },
    /** Give the warm in flight up (a text that is no date any more). */
    cancel: stop,
  }
}
