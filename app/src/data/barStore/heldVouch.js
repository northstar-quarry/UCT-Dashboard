// app/src/data/barStore/heldVouch.js — "NOTHING TRADED SINCE": the word that lets a press show a held copy (2026-12-29).
//
// THE WAIT IT ENDS. In market hours a chart whose copy the page already holds from the server is "behind" as soon as a
// candle has closed, or one is forming, that the copy lacks. For a name that did not trade since, the copy is complete; but
// only the switch's own answer of the last 5 s (prefetch `_ownGrace`), or one of the last 10 s for a timeframe press
// (`tailWarmed`), could say so: the press asked again and waited, 80 ms to 4 s. In all 90 such waits of a ticker switch and
// 12 of 14 of a timeframe press, in two scoreboard runs, nothing had traded since.
//
// THE RULE. The held copy counts as current when a witness proves that nothing traded up to the end of the newest closed
// candle (the roll). Nothing is ever added to the copy or taken from it. Two witnesses, each under its own switch value:
//   'device'  the device's own copy, which follows every minute of the whole market, ends on the same closed candle (time,
//             prices and volume), holds as many closed candles today, and holds no forming one; and the server's answer
//             LANDED TAIL_LAG_WINDOW_MS or more after that candle's end (its last minute may not have been stored before).
//             One that ends on a NEWER candle speaks against the held copy, and then the server's word below does not count
//             either.
//   'server'  the proof a server answer left on the entry (`verified_through`) reaches the roll, and that answer LANDED
//             TAIL_LAG_WINDOW_MS or more after it: prefetch `_closedSettled`'s after-close rule, read inside the session.
// Each must be under DEVICE_FRESH_MS old, the age a device copy of its own is painted at (deviceStore/fresh).
// ⛔ Never in the first candle of a session (04:00, 09:30, and the close: its auction prints there), nor of a copy with a
// repair due or a forming candle (UNSETTLED), nor when another timeframe of the name on this page holds a later trade (the
// chart on screen, for a timeframe press), nor for a window at a date, the 24-hour view, or a page whose device store is off
// or was killed. All of it is as before there.
// ⛔ The regular-hours packs know only the regular session: on an extended chart they speak inside it alone, and only when the
// server's proof covers the pre-market (it reaches 09:30 today, by the landing rule of 'server'). The extended packs speak from
// 04:00 to the extended close.
//
// ASKED BEFORE THE PRESS, never in it (the worker's answer takes 17 ms on a normal PC and 113 ms on a slow one): once a
// minute, when the device has applied one (lib/minuteFrames/applied), of every held copy without a newer candle; and when a
// server answer lands and its copy is still behind. A few numbers per name (deviceStore/tailWord), TAILS_PER_ASK names a
// message, one message at a time. No request leaves the browser. A hidden page asks nothing.
import { keyOf, parseKey, isIntradayTf, INTRADAY_TFS } from './types'
import { bucketOf, bucketEnd } from './reducer'
import { etDateOf, etMinuteOfDay, isRthBar, RTH_OPEN_MIN } from '../../components/chart/barTime'
import { sessionRunningAt, proofLandedAfterClose, TAIL_LAG_WINDOW_MS, TAIL_STATUS_UNPROVEN } from '../../utils/marketSession'
import { viewShowOvernight } from '../../utils/viewSession'
import { deviceStoreKillSeen } from '../../lib/chartSpeed'
import { MINUTE_APPLIED_CHANNEL, readAppliedSignal } from '../../lib/minuteFrames/applied'
import { DEVICE_FRESH_MS, deviceCopyFresh, inRegularSession } from '../deviceStore/fresh'
import { deviceSlotFor, askerExtended } from '../deviceStore/extHours'
import { isEthSlot } from '../deviceStore/tfs'

/** Names per worker message (0.7 ms each, 1.3 at the 90th percentile): what a press's own read can wait behind. */
export const TAILS_PER_ASK = 8
const WORDS_MAX = 1000
const EXT_OPEN_MIN = 240
const PRICE_EPS = 5e-5   // (the server's rows carry 4 decimals)
/** A name's intraday series in the store: one a timeframe, and the 60m's extended hours. */
const SERIES = [...INTRADAY_TFS.map((tf) => ({ tf })), { tf: '60', session: 'extended' }]

/** Entry fields that are empty once an answer settled the copy: a repair due, a gap, local rows kept, a forming candle. */
const UNSETTLED = ['needsFull', 'error', 'pendingHistoryRev', 'stagedRise', 'liveGapFrom', 'extGapFrom', 'localHoleFrom', 'keptFrom', 'developing']

/** Is the device's newest closed candle `w.candle` the held one `b`? Its prices, and its volume to 1% (a pack rounds volumes). */
const _sameCandle = (w, b) => ['o', 'h', 'l', 'c'].every((k) => Math.abs(w.candle?.[k] - b[k]) < PRICE_EPS)
  && Math.abs(w.candle.v - b.v) <= Math.max(1, b.v / 100)
/** Does the entry's server proof reach `sec` (unix s), from an answer that LANDED TAIL_LAG_WINDOW_MS or more after it? ⛔ An
 *  answer whose landing is not known proves nothing here. */
const _proved = (s, sec) => Number.isFinite(s.verifiedAt) && proofLandedAfterClose(s.verifiedThrough, s.verifiedAt, sec * 1000)

const _channel = (name) => (typeof BroadcastChannel === 'function' ? new BroadcastChannel(name) : null)

/**
 * @param {object} o
 * @param {'device'|'server'|'1'} o.mode
 * @param {(key:string)=>object|null} o.peek        the store's snapshot
 * @param {()=>string[]} o.keys                     every held key, the oldest first
 * @param {(key:string)=>number|null} o.answeredAt  when the server last answered the key (ms, time of day)
 * @param {(key:string)=>void} o.wake               wakes the switch that waits on the key
 * @param {()=>number} o.now                        the server's clock (ms)
 * @param {()=>boolean} o.visible
 * @param {()=>object|null} o.source                the device store's source (null: the store is off), asked once
 * @param {(name:string)=>object|null} [o.makeChannel]
 */
export function createHeldVouch({ mode, peek, keys, answeredAt, wake, now, visible, source, makeChannel = _channel }) {
  const device = source()
  /** `${sym}|${device slot}` -> the device's newest word on it (deviceStore/tailWord) */
  const words = new Map()
  /** Held keys to ask the device about, the next first. */
  const queue = []
  let asking = false
  const count = { asks: 0, names: 0 }

  /** What a witness is judged by for `key` now (`ext`: its view shows extended hours), or null where none may speak. */
  function _frame(key, s, ext) {
    const p = parseKey(key)
    if (!device || deviceStoreKillSeen() || !p || p.window || !isIntradayTf(p.tf)) return null
    if (!s?.restSeen || !s.bars?.length || UNSETTLED.some((f) => s[f] != null && s[f] !== false)) return null
    const ms = now()
    const sec = Math.floor(ms / 1000)
    if (!sessionRunningAt(sec, ext) || (ext && viewShowOvernight())) return null
    const day = sec - (sec % 60) - etMinuteOfDay(sec) * 60   // ET midnight
    const open = day + RTH_OPEN_MIN * 60
    const roll = bucketOf(sec, s)                            // (the entry's own grid: the extended 60m's is the clock's)
    if (roll <= (sec < open ? day + EXT_OPEN_MIN * 60 : open) || (inRegularSession(roll * 1000 - 1) && !inRegularSession(ms))) return null
    const last = s.bars[s.bars.length - 1].t
    if (!(last < roll)) return null
    // a later trade in another timeframe of the name: the copy lacks it, whoever vouches
    const end = bucketEnd(last, s)
    const later = (t) => t >= end && (ext || isRthBar(t))
    for (const x of SERIES) {
      const o = peek(keyOf({ sym: p.sym, ...x }))
      if (o && (later(o.bars?.[o.bars.length - 1]?.t) || later(o.developing?.t))) return null
    }
    return { p, ms, day, open, roll, last }
  }

  /** The device's word on the held copy: 'device' (nothing traded since), 'newer' (something did), or null (it cannot say). */
  function _device({ p, ms, day, open, roll }, key, s, ext) {
    const slot = deviceSlotFor(p.cacheTf, ext)
    const w = slot && words.get(`${p.sym}|${slot}`)
    if (!w) return null
    const both = isEthSlot(slot)
    const drawn = (b) => both || isRthBar(b.t)
    let i = s.bars.length - 1
    while (i >= 0 && !drawn(s.bars[i])) i--
    const held = s.bars[i]
    if (Math.max(w.last ?? -Infinity, w.forming ?? -Infinity) > (held?.t ?? -Infinity)) return 'newer'
    if (!held || w.last !== held.t || !_sameCandle(w, held)) return null
    if (w.through < roll || !deviceCopyFresh(w.through, p.tf, ms, { extended: both })) return null
    if (!both && !(inRegularSession(ms) && (!ext || _proved(s, open)))) return null
    const at = answeredAt(key)   // (not known: null, never late enough)
    if (!(at - bucketEnd(held.t, s) * 1000 >= TAIL_LAG_WINDOW_MS)) return null
    let n = 0
    for (; i >= 0 && s.bars[i].t >= day; i--) if (drawn(s.bars[i])) n++
    return n === w.n && etDateOf(Math.floor(at / 1000)) === etDateOf(Math.floor(ms / 1000)) ? 'device' : null
  }

  /** The server's own proof, whoever asked. */
  function _server({ p, ms, roll }, s, ext) {
    return mode !== 'device' && s.tailStatus !== TAIL_STATUS_UNPROVEN && _proved(s, roll)
      && deviceCopyFresh(s.verifiedThrough, p.tf, ms, { extended: ext }) ? 'server' : null
  }

  /** Who says that nothing traded since the held copy `s` of `key`: 'device' | 'server' | null (nobody: the copy is judged as
   *  without the switch). Asks nothing (a render may call it). */
  function witness(key, s, ext) {
    const f = _frame(key, s, ext)
    const d = f && _device(f, key, s, ext)
    return !f || d === 'newer' ? null : d ?? _server(f, s, ext)
  }

  /** The question to the device about `key`, or null: nothing to ask, or its word already says the copy lacks a candle.
   *  `behind`: the copy lacks the newest CLOSED candle. */
  function _question(key) {
    const s = peek(key)
    const session = parseKey(key)?.session
    const ext = session ? session === 'eth' : askerExtended(key)
    const f = _frame(key, s, ext)
    const slot = f && deviceSlotFor(f.p.cacheTf, ext)
    if (!slot || _device(f, key, s, ext) === 'newer') return null
    return { sym: f.p.sym, slot, roll: f.roll, behind: f.last < bucketOf(f.roll - 1, s) }
  }

  async function _ask() {
    if (asking) return
    asking = true
    try {
      while (queue.length && visible()) {
        const named = new Map()   // sym -> its key, of one slot
        const rest = []
        let slot = null
        while (queue.length && named.size < TAILS_PER_ASK) {
          const key = queue.shift()
          const q = _question(key)
          if (!q) continue
          slot ??= q.slot
          if (q.slot === slot) named.set(q.sym, key); else rest.push(key)
        }
        queue.unshift(...rest)
        const syms = [...named.keys()]
        if (!syms.length) return
        count.asks++
        count.names += syms.length
        const got = await device.tails?.(syms, slot)
        syms.forEach((sym, i) => {
          const id = `${sym}|${slot}`
          if (got?.[i]) words.set(id, got[i]); else { words.delete(id); named.delete(sym) }   // (no copy it would hand out: no word)
        })
        for (const key of named.values()) { try { wake(key) } catch { /* the switch's own answer is still due */ } }
      }
    } finally { asking = false }
  }

  if (device && mode !== 'server') {
    const ch = makeChannel(MINUTE_APPLIED_CHANNEL)
    if (ch) ch.onmessage = (e) => {
      if (!readAppliedSignal(e?.data)) return
      if (words.size > WORDS_MAX) words.clear()
      queue.length = 0
      if (!visible()) return
      queue.push(...keys().reverse().filter(_question))   // (the newest names first)
      _ask()
    }
  }

  return {
    witness,
    /** A server answer landed on `key`: when its copy is still behind, the device is asked now, ahead of the rest. */
    landed(key) {
      if (mode === 'server') return
      const q = _question(key)
      if (!q?.behind) return
      const through = words.get(`${q.sym}|${q.slot}`)?.through
      if (through >= q.roll && through * 1000 >= now() - DEVICE_FRESH_MS) return   // (asked since that candle closed)
      if (!queue.includes(key)) queue.unshift(key)
      _ask()
    },
    status: () => ({ device: !!device, words: words.size, ...count }),
  }
}
