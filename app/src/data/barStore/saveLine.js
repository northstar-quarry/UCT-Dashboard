// app/src/data/barStore/saveLine.js
//
// ⚡ (2026-12-30, the chart-speed sprint, lib/leftWork.js) THE SAVES TO THE DEVICE STAND IN ONE LINE. A save reads what the
// browser's database holds of the series, merges, and writes it back a chunk at a time, with a pause before every step; on a slow
// PC whose member keeps clicking those pauses last for minutes. The input-quiet gate (inputQuiet.js) lets one go at a time but
// gives up on it after 2 s, so a new one started every 2 s behind the ones standing still: 117 at once after 75 clicks, each
// holding its series twice (the store's rows and the written form), 64 MB held by nothing else.
//   * At most SAVE_RUN_MAX saves run. One is never given up on: the next starts when it has ENDED. (The writes of one store
//     are taken in turn by the browser anyway: a write that never ended would have stopped every later one before this line too.)
//   * First the series of which the device holds no copy of its own (`spare`: it does): for those the saved copy is all that
//     makes the next session's first view fast. Then the oldest.
//   * The others wait here with the WRITTEN form of their rows only (mostly the very array the memory cache holds: persist `_put`
//     has put it there by then), never the store's own.
//   * A newer save of a series takes the place of the one waiting, unless the waiting one reaches further back.
//   * At most SAVE_WAIT_MAX_ROWS rows wait. Past that saves are LET GO, the `spare` ones first, then the oldest; NEVER one of a
//     series a chart shows (`shown`). What is lost is derived data: the copy the next session would have painted from; the
//     edge and the server still have it. (Slow PC, a new ticker every 6 s without a rest, four charts: 418 saves asked in 75
//     clicks, about one in four could be written. A page whose member rests writes them all.)
//   * `flush` (the page hidden or going away) starts everything that waits at once, as before the line.
//
// No clock and no timer of its own: when a save starts is the gate's word (`hold`).

export const SAVE_RUN_MAX = 2
/** About 20 saves of a ticker's whole intraday history (10,000 rows on average), some 20 MB where nothing else holds the rows. */
export const SAVE_WAIT_MAX_ROWS = 200_000

/**
 * @param {object} [o]
 * @param {(key:string) => (null | Promise<{done:Function}>)} [o.hold]  the input-quiet gate: null = go now
 * @param {(key:string) => boolean} [o.shown]  a chart shows the series: its save is never let go
 * @param {(key:string) => boolean} [o.spare]  the device holds a copy of its own: its save is let go first
 */
export function createSaveLine({ hold = () => null, shown = () => false, spare = () => false, runMax = SAVE_RUN_MAX, maxRows = SAVE_WAIT_MAX_ROWS } = {}) {
  /** the saves waiting, the oldest place first: { key, n: rows, first: the oldest row's time, seq, run } */
  let waiting = []
  /** the saves running or about to (held for input quiet) */
  const running = new Set()
  let seq = 0
  const stats = { saved: 0, waited: 0, replaced: 0, letGo: 0, letGoSpare: 0 }
  const _yes = (fn, key) => { try { return fn(key) === true } catch { return false } }
  const _busy = (key) => { for (const e of running) if (e.key === key) return true; return false }
  const _rows = () => waiting.reduce((a, e) => a + e.n, 0)

  /** Run `e`; the promise of its end (never rejects: a save is best-effort). */
  function _run(e) {
    running.add(e)
    let p
    try { p = Promise.resolve(e.run()) } catch (err) { p = Promise.reject(err) }
    const end = () => { stats.saved += 1; running.delete(e); _next() }
    return p.then(end, end)
  }
  function _next() {
    while (running.size < runMax) {
      const free = waiting.filter((e) => !_busy(e.key))
      const e = free.find((x) => !_yes(spare, x.key)) ?? free[0]
      if (!e) return
      waiting = waiting.filter((x) => x !== e)
      let held = null
      try { held = hold(e.key) } catch { held = null }
      if (!held) { _run(e); continue }
      running.add(e)
      held.then((ticket) => _run(e).then(() => ticket?.done?.()))
    }
  }
  function _letGo() {
    let rows = _rows()
    while (rows > maxRows) {
      let pick = null, pickSpare = false
      for (const e of waiting) {
        if (_yes(shown, e.key)) continue
        const s = _yes(spare, e.key)
        if (!pick || (s && !pickSpare) || (s === pickSpare && e.seq < pick.seq)) { pick = e; pickSpare = s }
      }
      if (!pick) return                       // only series on screen: a handful at most
      waiting = waiting.filter((e) => e !== pick)
      rows -= pick.n
      stats.letGo += 1
      if (pickSpare) stats.letGoSpare += 1
    }
  }

  return {
    /** Save `rows` of `key` by `run()`. With a free place it runs NOW, in this very task, and the promise of its end comes back;
     *  otherwise it waits (or takes the waiting one's place) and null comes back: the caller goes on, holding nothing for it. */
    put(key, rows, run) {
      const e = { key, n: rows.length, first: rows[0]?.t, seq: ++seq, run }
      if (running.size < runMax && !waiting.length && !_busy(key)) return _run(e)
      stats.waited += 1
      const covered = (w) => w.key === key && !(w.first < e.first)
      const i = waiting.findIndex(covered)
      if (i >= 0) { waiting[i] = e; stats.replaced += 1 } else waiting.push(e)
      waiting = waiting.filter((w) => w === e || !covered(w))
      _letGo()
      _next()                                 // (a place may be free: only a save of the same series was running)
      return null
    },
    /** Everything waiting starts now, whatever runs (the page is going away). Resolves when those have ended. */
    flush() {
      const all = waiting
      waiting = []
      return Promise.all(all.map((e) => _run(e)))
    },
    stats() { return { ...stats, waiting: waiting.length, rows: _rows(), running: running.size } },
  }
}
