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

/** How many series' last landing is remembered (`_floor`). */
const LANDED_MAX = 1000

/**
 * ⛔ THE NEWER SAVE OF A SERIES NEVER LOSES TO THIS PAGE'S OWN OLDER ONE (review of #6923). The store's one write rule (barsIDB): a record
 * saved after a write's `startedAt` (when its answer changed) is another writer's newer one, and its rows win. An older save that
 * stood in the line, or stood still while it ran, lands AFTER the answer changed again: the newer save would take it for that
 * other writer, and lose its last candle to it. So `run(floor)` is told when the last OLDER save of its series ended here (0: none,
 * or a newer one has ended): its `startedAt` is that moment at the earliest. One that was running when an older one ended
 * runs once more, unless a newer one has ended or runs by then (that one does: two old ones that repeated themselves behind the
 * newest would lift their rows over it).
 * OLDER is the rule's own word: an earlier `since` (the write's `startedAt`), at the same moment the one asked for first. Never the
 * order they come in: a warm answer's save waits out its debounce, an older one's encode can take longer.
 *
 * @param {object} [o]
 * @param {(key:string) => (null | Promise<{done:Function}>)} [o.hold]  the input-quiet gate: null = go now
 * @param {(key:string) => boolean} [o.shown]  a chart shows the series: its save is never let go
 * @param {(key:string) => boolean} [o.spare]  the device holds a copy of its own: its save is let go first
 * @param {() => number} [o.now]  the clock of a write's `startedAt`
 */
export function createSaveLine({ hold = () => null, shown = () => false, spare = () => false, now = () => Date.now(), runMax = SAVE_RUN_MAX, maxRows = SAVE_WAIT_MAX_ROWS } = {}) {
  /** the saves waiting, the oldest place first: { key, n: rows, first: the oldest row's time, since, order, run, again } */
  let waiting = []
  /** the saves running or about to (held for input quiet) */
  const running = new Set()
  /** key -> { since, order, end }: the newest save of it that ended, and when the last one of all did */
  const landed = new Map()
  let orders = 0
  const stats = { saved: 0, waited: 0, replaced: 0, letGo: 0, letGoSpare: 0 }
  const _yes = (fn, key) => { try { return fn(key) === true } catch { return false } }
  const _busy = (key) => { for (const e of running) if (e.key === key) return true; return false }
  const _rows = () => waiting.reduce((a, e) => a + e.n, 0)
  const _older = (a, b) => a.since < b.since || (a.since === b.since && a.order < b.order)
  /** Does `e`, the newer one, hold everything `w` does? */
  const _covers = (e, w) => w.key === e.key && _older(w, e) && !(w.first < e.first)
  const _floor = (e) => { const l = landed.get(e.key); return l && _older(l, e) ? l.end : 0 }
  const _beaten = (e) => { const l = landed.get(e.key); return !!l && _older(e, l) }
  const _passed = (e) => { for (const r of running) if (r.key === e.key && _older(e, r)) return true; return _beaten(e) }

  /** Run `e`, its first step in this very task; the promise of its end (never rejects: a save is best-effort). */
  async function _run(e) {
    running.add(e)
    let floor = _floor(e)
    do {
      e.again = false
      try { await e.run(floor) } catch { /* derived data */ }
      for (const r of running) if (r.key === e.key && r !== e) r.again = true
      floor = now()                           // (once more: later than whatever the first run left there)
    } while (e.again && !_passed(e))
    stats.saved += 1
    running.delete(e)
    const { since, order } = _beaten(e) ? landed.get(e.key) : e
    landed.delete(e.key)
    landed.set(e.key, { since, order, end: now() })
    if (landed.size > LANDED_MAX) landed.delete(landed.keys().next().value)
    _next()
  }
  /** A save has ended: fill the free places. (A place stays free only while everything that waits is of a series now running.) */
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
        if (!pick || (s && !pickSpare) || (s === pickSpare && _older(e, pick))) { pick = e; pickSpare = s }
      }
      if (!pick) return                       // only series on screen: a handful at most
      waiting = waiting.filter((e) => e !== pick)
      rows -= pick.n
      stats.letGo += 1
      if (pickSpare) stats.letGoSpare += 1
    }
  }

  return {
    /** The place of a save asked for now, among those of the same moment. Taken with its snapshot, before the quiet gate and the encode. */
    order() { return ++orders },
    /** Save `rows` of `key`, as they were at `since`, by `run(floor)`. With a free place it runs NOW, in this very task, and the promise of its end comes back;
     *  otherwise it waits (or takes the waiting one's place) and null comes back: the caller goes on, holding nothing for it.
     *  `atOnce` (the page is hidden or going away): it runs now whatever runs. */
    put(key, rows, run, { since = now(), order = ++orders, atOnce = false } = {}) {
      const e = { key, n: rows.length, first: rows[0]?.t, since, order, run, again: false }
      const older = waiting.filter((w) => _covers(e, w))
      stats.replaced += older.length
      if (atOnce || (running.size < runMax && !_busy(key))) {
        waiting = waiting.filter((w) => !older.includes(w))
        return _run(e)
      }
      if (waiting.some((w) => _covers(w, e))) { stats.replaced += 1; return null }   // (its encode took longer than a newer one's)
      stats.waited += 1
      // its place: the first one it covers; else before a newer one of its series, which reaches less far back; else the end
      const at = waiting.findIndex((w) => older.includes(w) || (w.key === key && _older(e, w)))
      waiting.splice(at < 0 ? waiting.length : at, 0, e)
      waiting = waiting.filter((w) => !older.includes(w))
      _letGo()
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
