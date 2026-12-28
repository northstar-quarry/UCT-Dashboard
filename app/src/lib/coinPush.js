// app/src/lib/coinPush.js: hears the moment a coin's price changes (`/api/stream/coins`, api/services/crypto_push.py).
//
// ⭐ (2026-12-28, owner: "tick by tick") A page asked for a coin's price on a clock, once a second, and showed about three
// of every four prices the server had. The server now says "BTCUSD changed" and the header and every chart of it read at
// once, together. ONE stream for the page, whatever shows the coin. It carries names, never prices: what is drawn still
// comes from the reads that always drew it, so nothing here can draw a wrong candle.
//
// ⛔ EARLY, NEVER NEEDED. While `coinPushLive(sym)` is true a surface slows its own clock to PUSH_BACKSTOP_MS; the moment
// the stream ends, falls behind or was never there, every surface is told once and asks on its own clock as before.
// Hidden pages hold no stream (deskVisibility).

import { isAppVisible, onDeskHiddenChange } from './deskVisibility'

/** A surface's own clock while its coin is pushed: only what a lost message would cost. */
export const PUSH_BACKSTOP_MS = 3000
/** Reads of one surface are never closer than this. */
export const PUSH_MIN_GAP_MS = 350
const SETTLE_MS = 200                 // a board mounting asks for its coins once, not one by one
const RETRY_MS = [2000, 5000, 15000, 60000]
const MAX_COINS = 40                  // api/services/crypto_push.py MAX_PAIRS

const subs = new Map()                // SYM -> Set(callback)
let es = null
let covered = new Set()               // the coins the open stream watches
let live = false
let fails = 0
let timer = null
let unwatch = null
let round = 0
const reads = new Map()               // a read's key -> { round, busy, again }
const READ_MAX_MS = 10_000            // a read that never ends holds the next one no longer than this

/** Make the read `key` (`read()` answers a promise) for this message. Five headers of one coin share one read. ⛔ ONE AT A
 *  TIME: a second `mutate` throws the first one's answer away, so on a slow phone, whose answer takes longer than the
 *  next price, no price would ever land. The last message that came meanwhile is read right behind it. */
export function readForPush(key, read) {
  if (reads.size > 200) for (const [k, r] of reads) if (!r.busy) reads.delete(k)
  const r = reads.get(key) || { round: -1, busy: 0, again: null }
  if (r.round === round) return
  r.round = round
  reads.set(key, r)
  if (r.busy && Date.now() - r.busy < READ_MAX_MS) { r.again = read; return }
  const go = (fn) => {
    const mine = r.busy = Date.now()
    const end = () => {
      if (r.busy !== mine) return
      const next = r.again
      r.busy = 0; r.again = null
      if (next) go(next)
    }
    try { Promise.resolve(fn()).then(end, end) } catch { end() }
  }
  go(read)
}
const tell = (syms) => {
  round += 1
  for (const s of syms) for (const cb of [...(subs.get(s) || [])]) { try { cb() } catch { /* one surface never stops another */ } }
}
const plan = (ms = SETTLE_MS) => { clearTimeout(timer); timer = setTimeout(connect, ms) }

/** Is `sym` pushed right now? */
export const coinPushLive = (sym) => live && covered.has(String(sym || '').toUpperCase())

/** The delay a surface asks for next, given `ms`, its own clock's: slowed while the coin of `latest`, a live answer, is pushed. */
export const pushedPollMs = (sym, latest, ms) => (Number(latest?.live_poll_ms) > 0 && coinPushLive(sym) ? Math.max(ms, PUSH_BACKSTOP_MS) : ms)

function drop() {
  const was = live
  live = false
  if (es) { es.onmessage = es.onerror = null; es.close(); es = null }
  return was
}
/** The stream is gone or behind: every surface asks now, and that answer sets its own clock again. */
function lost() {
  if (drop()) tell([...subs.keys()])
  plan(RETRY_MS[Math.min(fails, RETRY_MS.length - 1)])
  fails += 1
}

function connect() {
  timer = null
  const want = isAppVisible() ? [...subs.keys()].sort().slice(0, MAX_COINS) : []
  if (!want.length) { drop(); return }
  if (es && want.every((s) => covered.has(s))) return
  drop()
  covered = new Set(want)
  const mine = es = new EventSource(`/api/stream/coins?pairs=${encodeURIComponent(want.join(','))}`)
  const state = (e) => {
    if (mine !== es) return
    let up = false
    try { up = JSON.parse(e.data).live === true } catch { /* not ours: not live */ }
    if (up) fails = 0
    const was = live
    live = up
    if (was && !up) tell(want)        // behind: back to the page's own clock
  }
  mine.addEventListener('hello', state)
  mine.addEventListener('status', state)
  mine.onmessage = (e) => {
    if (mine !== es) return
    try { tell(JSON.parse(e.data)) } catch { /* a message that is not a list says nothing */ }
  }
  mine.onerror = () => { if (mine === es) lost() }
}

const onShown = () => (isAppVisible() ? plan(0) : drop())

/** Call `cb` whenever `sym`'s price changes. Returns the way out. */
export function onCoinPush(sym, cb) {
  const s = String(sym || '').toUpperCase()
  if (!s || typeof EventSource === 'undefined') return () => {}
  if (!subs.has(s)) subs.set(s, new Set())
  subs.get(s).add(cb)
  if (!unwatch) {
    const off = onDeskHiddenChange(onShown)
    document.addEventListener('visibilitychange', onShown)
    unwatch = () => { off(); document.removeEventListener('visibilitychange', onShown) }
  }
  if (!covered.has(s) || !es) { if (timer == null || !fails) plan() }
  return () => {
    const set = subs.get(s)
    if (!set || !set.delete(cb) || set.size) return
    subs.delete(s)
    if (!subs.size) plan(5000)        // a switch from coin to coin keeps the stream; leaving coins ends it
  }
}

/** Test seam. */
export function __resetCoinPush() {
  drop(); clearTimeout(timer); timer = null; fails = 0; covered = new Set(); subs.clear(); reads.clear()
  if (unwatch) { unwatch(); unwatch = null }
}
