// WHICH LAKE PIECE IS ASKED WHEN (2026-12-10). A chart's history is 20-60 KB pieces, and a switch warms the pieces of every
// row around it too: 200-300 requests, 3-6 MB, all at the browser's one default priority. Everything the page asks shares
// one connection, and the edge answers a line it fills in the order it was asked. On a slow line (a sweep of 12-10,
// 19:23-19:43Z) a chart's own 1.6 KB answer began after 0.24 s and ended 4.9 s later, behind six megabytes of other rows'
// history, and thirteen charts froze.
//
//   WANTED      a piece a chart is waiting on: asked at once, at high priority, never counted and never held.
//   BACKGROUND  any other: at low priority, at most LAKE_BACKGROUND_MAX of them out on the page, the rest waiting here. A
//               shown chart's own scroll-back depth first (rank 1), then the rows around it (rank 2), the newest ask's
//               first. One that becomes wanted while it waits goes at once, as a wanted one; one given up is never asked.
//               One that does not answer (a Wi-Fi that dropped: the request neither ends nor fails) keeps its place
//               LAKE_PLACE_MS and no longer, or a few of them would hold every place there is; its request runs on.
//
// ⛔ A PIECE A CHART WAITS ON IS NEVER HELD: what says nothing is wanted (source.js `loadBars`).
// (One already out when a chart starts to wait on it is joined, not asked again: it is ahead of a new ask on the line.)

/**
 * How many background pieces may be out at once. On a line that keeps up a piece takes 50-70 ms (12-10, 840 of them), so
 * eight at a time are ~130 a second: a 60m chart's whole depth (24 pieces) takes 0.2 s, off the screen. On one that does
 * not, a chart that wants a piece already out finds seven others beside it (~200 KB: 0.3 s at 5 Mbit/s).
 */
export const LAKE_BACKGROUND_MAX = 8
/** How long a background piece keeps its place (above): longer than one takes on a line that is slow but answers. */
export const LAKE_PLACE_MS = 20_000
/** Warms waiting here at most; the oldest are let go unasked (a press that comes asks for what it needs). */
export const LAKE_WAITING_MAX = 400

export function createLakeLane({ max = LAKE_BACKGROUND_MAX, waitingMax = LAKE_WAITING_MAX, placeMs = LAKE_PLACE_MS } = {}) {
  let out = 0
  let seq = 0
  const waiting = []              // jobs: { ranks: [1 | 2 | fn], warm, group, seq, wanted: [fn], start, drop }

  const isWanted = (job) => job.wanted.some((fn) => { try { return fn() === true } catch { return true } })
  // (read when it goes, not when it was asked: the chart may have come, or gone, since)
  const rankOf = (job) => Math.min(...job.ranks.map((r) => { try { return typeof r === 'function' ? r() : r } catch { return 1 } }))
  function _take(job) {
    const i = waiting.indexOf(job)
    if (i < 0) return false
    waiting.splice(i, 1)
    return true
  }
  function _pump() {
    while (out < max && waiting.length) {
      let best = waiting[0]
      let rank = rankOf(best)
      for (const j of waiting) {
        const r = rankOf(j)
        if (r !== rank ? r < rank : j.group !== best.group ? j.group > best.group : j.seq < best.seq) { best = j; rank = r }
      }
      _take(best)
      best.start(false)
    }
  }

  return {
    /**
     * Ask for a piece: `go(priority)` makes the request ('high' | 'low') and resolves with it.
     * @param {object} o
     * @param {() => boolean} o.wanted   is a chart waiting on it now?
     * @param {number | (() => number)} [o.rank]   background only: 1 a shown chart's own depth, 2 a row around it
     * @param {boolean} [o.warm]         only to have it in the browser: the first let go when too many wait
     * @param {number} [o.group]         background only: the ask it is part of (`group()`), newest first, in its own order
     * @param {AbortSignal} [o.signal]   given up while it waits: never asked
     * @returns {{ p: Promise, also: (wanted: () => boolean, rank?) => void }}  `also`: another reader of the same piece
     */
    ask(go, { wanted, rank = 1, warm = false, group = ++seq, signal = null }) {
      const job = { ranks: [rank], warm, group, seq: ++seq, wanted: [wanted], start: null, drop: null }
      const p = new Promise((resolve, reject) => {
        const off = () => signal?.removeEventListener?.('abort', job.drop)
        job.start = (now) => {
          off()
          let held = !now             // its place: given back once, when it ends or LAKE_PLACE_MS on
          if (held) out++
          const done = () => { clearTimeout(timer); if (held) { held = false; out--; _pump() } }
          const timer = held ? setTimeout(done, placeMs) : null
          let q
          try { q = Promise.resolve(go(now ? 'high' : 'low')) } catch (e) { q = Promise.reject(e) }
          q.then((v) => { done(); resolve(v) }, (e) => { done(); reject(e) })
        }
        job.drop = () => {
          if (!_take(job)) return
          off()
          reject(signal?.reason ?? new DOMException('The load was aborted', 'AbortError'))
        }
      })
      if (signal?.aborted) { waiting.push(job); job.drop() }
      else if (isWanted(job)) job.start(true)
      else {
        waiting.push(job)
        signal?.addEventListener?.('abort', job.drop, { once: true })
        _pump()
        // (only warms are let go: a load's piece is needed for the load to end)
        if (waiting.length > waitingMax) { const old = waiting.find((j) => j.warm); if (old && old !== job) old.drop() }
      }
      return { p, also(fn, r = 1) { job.wanted.push(fn); job.ranks.push(r); if (waiting.includes(job) && isWanted(job)) { _take(job); job.start(true) } } }
    },
    /** The number of an ask of several pieces. */
    group: () => ++seq,
    /** A chart began to wait on something: whatever waits here that it wants goes now. */
    raise() { for (const job of [...waiting]) if (isWanted(job) && _take(job)) job.start(true) },
    stats: () => ({ out, waiting: waiting.length }),
  }
}
