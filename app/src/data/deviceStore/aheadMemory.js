// app/src/data/deviceStore/aheadMemory.js
//
// ⭐ (2026-12-30) THE TYPED TEXT'S FIRST COMPLETIONS, READ BEFORE THE LETTER THAT PICKS ONE. On a slow PC a typed ticker's device copy
// was in the page's hands ~90 ms after the last letter (the score runs of 12-28 to 12-30: the worker needs 1 to 3 ms of it, the rest is
// the answer waiting for the page), and the hidden charts are aimed at the name only then. From the second letter on the page therefore
// asks for the copies of the text's first completions (components/chart/typedLocal typedMore), and the last letter finds its own held.
//
// ⛔ WHAT IT NEVER DOES. It asks no server: the worker answers from the files this computer holds, and a name it holds no copy of is
// answered null (workerCore: a many-read fetches no piece of the edge). It names nothing, draws nothing and makes no store entry: a
// copy only waits here until somebody asks the client for that key (`take`).
//
// ⛔ ITS OWN SMALL MEMORY, never the client's cache: eight names a letter there would push out the list neighbours' copies the next press
// needs. What nobody took is gone AHEAD_TTL_MS after the last letter, with the next text that does not list it, or when the search closes
// with nothing chosen.
//
// ⛔ ONE ASK AT A TIME, THE NEWEST TEXT'S: a letter typed while an ask is out waits here and replaces the one that waited before it.
// Nothing leaves while a read somebody waits for (a press, a hidden chart) is out (`mayAsk`).

/** How long a copy nobody took is kept after the last letter. */
export const AHEAD_TTL_MS = 5_000
/** How many copies are kept at most (names times timeframes of one text). */
export const AHEAD_KEYS_MAX = 32
/** An ask the worker has not answered after this long is given up (the next letter may ask again). */
export const AHEAD_TIMEOUT_MS = 2_000

/**
 * @param {Function} o.ask     ({syms, tf}) → Promise of the copies, in that order (null: not held)
 * @param {Function} o.holds   (key) → the client already holds a copy of this key
 * @param {Function} o.mayAsk  () → nothing the member waits for is out
 * @param {Function} o.keyOf   (sym, tf) → the client's key
 */
export function createAheadMemory({ ask, holds, mayAsk, keyOf, now, setTimer, clearTimer }) {
  const mem = new Map()          // key → {cols, at}
  let keep = new Set()           // the newest text's keys: an answer for any other is dropped
  let next = null                // the newest text's ask, not sent yet
  let out = 0                    // messages without an answer
  let timer = null
  const drops = new Map()        // timeframe → how often a new build took its files over (`drop`)
  const _drops = (tf) => drops.get(String(tf)) || 0

  const _empty = () => { mem.clear(); keep = new Set(); next = null }
  function _sweepLater() {
    if (timer != null) clearTimer(timer)
    timer = setTimer(() => { timer = null; _empty() }, AHEAD_TTL_MS)
  }

  /** Send what waits, if it may go now. */
  function pump() {
    if (!next || out > 0 || !mayAsk()) return
    const list = next
    next = null
    const parts = []
    for (const { syms, tf } of list) {
      const want = syms.filter((s) => { const k = keyOf(s, tf); return !mem.has(k) && !holds(k) })
      if (want.length) parts.push({ syms: want, tf })
    }
    out = parts.length
    for (const p of parts) {
      const build = _drops(p.tf)
      let answer
      try { answer = Promise.resolve(ask(p)) } catch { answer = Promise.resolve(null) }
      answer.then((res) => {
        // ⛔ A NEW BUILD TOOK OVER WHILE THE WORKER READ (it gives the thread back between two copies: workerCore _manyAhead): the first of
        // these copies may be the old build's, and its `drop` is over. None is kept.
        if (!Array.isArray(res) || _drops(p.tf) !== build) return
        res.forEach((cols, i) => {
          const k = keyOf(p.syms[i], p.tf)
          if (cols?.t?.length && keep.has(k) && !holds(k)) mem.set(k, { cols: Object.freeze(cols), at: now() })
        })
      }).catch(() => { /* a warm only */ }).then(() => { out--; pump() })
    }
  }

  return {
    /** The newest text's completions: `list` = [{syms, tf}], one message each. */
    read(list) {
      const keys = []
      const cut = []
      for (const { syms, tf } of list) {
        const mine = syms.slice(0, Math.max(0, AHEAD_KEYS_MAX - keys.length))
        if (!mine.length) break
        for (const s of mine) keys.push(keyOf(s, tf))
        cut.push({ syms: mine, tf })
      }
      keep = new Set(keys)
      for (const k of [...mem.keys()]) if (!keep.has(k)) mem.delete(k)
      next = cut.length ? cut : null
      _sweepLater()
      pump()
    },
    /** The copy of `k`, handed over for good ({cols, at}), or null. */
    take(k) {
      const c = mem.get(k)
      if (!c) return null
      mem.delete(k)
      return now() - c.at > AHEAD_TTL_MS ? null : c
    },
    /** The typing is over. `chosen`: on a name, whose copies may still be asked for (they go with the timer); else all of it now. */
    end({ chosen = false } = {}) {
      next = null
      if (!chosen) _empty()
    },
    /** A new build's files: the copies of these timeframes are the old ones. */
    drop(tfs) {
      for (const tf of tfs) drops.set(String(tf), _drops(tf) + 1)
      for (const k of [...mem.keys()]) if (tfs.includes(k.slice(0, k.indexOf('|')))) mem.delete(k)
    },
    pump,
    /** All of it, now (the client is disposed). */
    clear() {
      if (timer != null) { clearTimer(timer); timer = null }
      _empty()
    },
    /** Diagnostics. */
    size: () => mem.size,
  }
}
