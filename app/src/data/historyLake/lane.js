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
//
// ⛔ A PIECE A CHART WAITS ON IS NEVER HELD: what says nothing is wanted (source.js `loadBars`).
// (One already out when a chart starts to wait on it is joined, not asked again: it is ahead of a new ask on the line.)

/**
 * How many background pieces may be out at once. On a line that keeps up a piece takes ~100 ms, so six at a time are
 * ~60 a second, more than a switch ever asks: nothing is slower. On one that does not, what a press finds ahead of it is
 * six pieces (~160 KB: 0.25 s at 5 Mbit/s) instead of all of them.
 */
export const LAKE_BACKGROUND_MAX = 6
/** Warms waiting here at most; the oldest are let go unasked (a press that comes asks for what it needs). */
export const LAKE_WAITING_MAX = 400

export function createLakeLane({ max = LAKE_BACKGROUND_MAX, waitingMax = LAKE_WAITING_MAX } = {}) {
  let out = 0
  let seq = 0
  const waiting = []              // jobs: { rank, group, seq, wanted: [fn], start, drop }

  const isWanted = (job) => job.wanted.some((fn) => { try { return fn() === true } catch { return true } })
  function _take(job) {
    const i = waiting.indexOf(job)
    if (i < 0) return false
    waiting.splice(i, 1)
    return true
  }
  function _pump() {
    while (out < max && waiting.length) {
      let best = waiting[0]
      for (const j of waiting) {
        if (j.rank !== best.rank ? j.rank < best.rank : j.group !== best.group ? j.group > best.group : j.seq < best.seq) best = j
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
     * @param {number} [o.rank]          background only: 1 a shown chart's own depth, 2 a warm
     * @param {number} [o.group]         background only: the ask it is part of (`group()`), newest first, in its own order
     * @param {AbortSignal} [o.signal]   given up while it waits: never asked
     * @returns {{ p: Promise, also: (wanted: () => boolean) => void }}  `also`: another reader of the same piece
     */
    ask(go, { wanted, rank = 1, group = ++seq, signal = null }) {
      const job = { rank, group, seq: ++seq, wanted: [wanted], start: null, drop: null }
      const p = new Promise((resolve, reject) => {
        const off = () => signal?.removeEventListener?.('abort', job.drop)
        job.start = (now) => {
          off()
          if (!now) out++
          const done = () => { if (!now) { out--; _pump() } }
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
      else if (rank < 9) { job.start = job.start; const s0 = job.start; s0(true) }
      else {
        waiting.push(job)
        signal?.addEventListener?.('abort', job.drop, { once: true })
        _pump()
        // (only warms are let go: a load's piece is needed for the load to end)
        if (waiting.length > waitingMax) { const old = waiting.find((j) => j.rank > 1); if (old && old !== job) old.drop() }
      }
      return { p, also(fn) { job.wanted.push(fn); if (waiting.includes(job) && isWanted(job)) { _take(job); job.start(true) } } }
    },
    /** The number of an ask of several pieces. */
    group: () => ++seq,
    /** A chart began to wait on something: whatever waits here that it wants goes now. */
    raise() { for (const job of [...waiting]) if (isWanted(job) && _take(job)) job.start(true) },
    stats: () => ({ out, waiting: waiting.length }),
  }
}
