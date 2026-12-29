// app/src/data/barStore/quietDaily.js: a D / W / M chart of a ticker that has not traded today.
//
// THE CASE (2026-12-29, the stored PC runs of 12-21 to 12-29). From the open on, the device's daily copy of such a ticker ends at the
// previous session, and so does the server's answer. The copy is whole, but nothing on the page may say so: the chart's daily rule
// asks for a candle of today (marketSession.dailyCachePaintVerdict 'no-local-today', status 'provisional'), so the press waits for
// the server to say "nothing newer". The device does carry a word for it: `noDayRow` (deviceStore/live.js: the server's daily set
// has no row of today for the ticker, and its minutes agree).
//
// ⛔ THE WORD ALONE IS NOT PROOF. In 3 of 52 such presses in session (BCSS, TSIC, BFLB) the server's answer did hold a row of today:
// trades too small for a minute bar. So the rule wants a SECOND witness, and the page has two of its own:
//   PRICE   the live price row of the ticker (`priceSays`)
//             'open'      read in the last two minutes, with an open of today: it traded
//             'no-open'   read in the last two minutes, with no open and no mark: no trade today
//             'closed'    the row is the last session's (`market_closed`). ⛔ No proof: a busy ticker whose own read failed for a
//                         moment gets the same mark (api/routers/live_prices.py `_last_session_row`)
//             'left-out'  asked in the last two minutes, and the answer did not have it
//             'old' | 'none'   a row read longer ago; no row
//   PACK    today's bars of the whole market (lib/todayPackClient; `packSays`)
//             'has' | 'lacks' | 'none' (not loaded, too old, or of another day)
// Either of them saying "it traded" ends it: today's candle is then drawn from that witness, as it always was.
//
// THE COPY MUST BE WHOLE THROUGH THE SESSION BEFORE TODAY'S. It is when its newest row is that session's, or when the build named it the
// server's whole daily through that session (status.deviceDayProvenOf: a ticker that did not trade then either: a unit, a warrant, a
// thin ETF, about 950 a night). ⛔ Never by the copy's stamp alone: a pack can lack a day the server holds.
//
// FRESH IS ONE RULE: deviceStore/fresh.deviceCopyFresh (two minutes), for the word (its copy's `through`) as for every device copy;
// a price row is held to the same two minutes (DEVICE_FRESH_MS).
//
// ⛔ OFF UNLESS ASKED FOR (chart/pressSwitch `uct.press.quietDaily`): '1' = the word and a second witness, 'word' = the word alone.
// Off, nothing here decides anything; on a tester's page the switch's record (deviceStore/diag.js `quiet`) says what the rule would
// have done and whether the server's answer then proved the word false.

import { deviceCopyFresh, DEVICE_FRESH_MS } from '../deviceStore/fresh'
import { prevSessionISO } from '../deviceStore/sessions'
import { etDateLabel } from '../../components/chart/barTime'
import { todayOpenOf } from '../../components/chart/liveBarClassify'
import { unixToDateLabel } from './types'
import { deviceDayProvenOf } from './status'
import { prevSessionCloseUnix } from '../../utils/marketSession'

const _recent = (ms, nowMs) => Number(ms) > 0 && nowMs - Number(ms) <= DEVICE_FRESH_MS

/** The verdicts of the chart's daily rule (marketSession.dailyCachePaintVerdict) this one may answer: the copy lacks today, or more. */
export const QUIET_GAPS = Object.freeze(['no-local-today', 'too-far-behind'])

/** The session before today's (ISO) when the build named entry `s` the server's whole daily through it, else null: the one function that
 *  reads that word, asked at that session's close (from today's open on, its own answer is about today). */
export function wholeToPrev(s, nowMs) {
  const close = prevSessionCloseUnix(Math.floor(nowMs / 1000), false)
  return close != null && deviceDayProvenOf(s, close * 1000) ? etDateLabel(close) : null
}

/** What the page's price row says of today (header, PRICE). `leftOutAt`: when an answer that was asked for the ticker came without it
 *  (livePriceStore.leftOutAt), epoch ms, or null. */
export function priceSays(row, leftOutAt, nowMs) {
  const readAt = Number(row?.fetched_at_ms)
  if (_recent(leftOutAt, nowMs) && !(readAt > leftOutAt)) return 'left-out'
  if (!row) return 'none'
  if (!_recent(readAt, nowMs)) return 'old'
  if (todayOpenOf(row, nowMs / 1000) != null) return 'open'
  return row.market_closed === true ? 'closed' : 'no-open'
}

/** What the today pack says (header, PACK). `date`: the day it is of; `bar`: its bar of the ticker, or null. */
export function packSays({ usable, date, bar } = {}, nowMs) {
  if (usable !== true || date !== etDateLabel(Math.floor(nowMs / 1000))) return 'none'
  return bar ? 'has' : 'lacks'
}

/**
 * May the device's copy be shown as the whole chart, with no candle of today?
 * @param {object} o
 * @param {string|null} o.word     the day (ISO) the device says it holds no row of (`noDayRow`), or null
 * @param {number|null} o.through  what the copy is complete up to (unix s)
 * @param {string} o.tf            'D' | 'W' | 'M'
 * @param {string|null} o.last     D: the day of the copy's newest row (W / M: resample.periodKnown asked that of the daily)
 * @param {string|null} o.whole    D: the day the build named the copy whole through (`wholeToPrev`), or null
 * @param {string} o.price         priceSays
 * @param {string} o.pack          packSays
 * @param {number} o.nowMs         the server's time
 * @returns {{word: boolean, two: boolean}} by the word alone; by the word and a second witness
 */
export function quietVerdict({ word, through, tf, last, whole = null, price, pack, nowMs }) {
  const NO = { word: false, two: false }
  const today = etDateLabel(Math.floor(nowMs / 1000))
  if (typeof word !== 'string' || word !== today || !deviceCopyFresh(through, tf, nowMs)) return NO
  const prev = prevSessionISO(today)
  if (tf === 'D' && last !== prev && !(whole === prev && last < prev)) return NO
  if (price === 'open' || pack === 'has') return NO
  return { word: true, two: pack === 'lacks' || price === 'no-open' }
}

const _tuple = (b) => (b ? [b.t, b.o, b.h, b.l, b.c, b.v] : null)
const _newest = (s) => s?.developing ?? s?.bars?.[s.bars.length - 1] ?? null
/** The newest candle of the entry that a server ANSWER gave (never a live tick's or a push's). */
const _newestAnswered = (s) => {
  if (s?.developing?.src === 'server') return s.developing
  for (let i = (s?.bars?.length || 0) - 1; i >= 0; i--) if (s.bars[i].src === 'rest') return s.bars[i]
  return null
}

/** (diagnostics) The record's `quiet` for a press on entry `s` that holds the device's rows and no server answer. */
export function quietRecord({ s, tf, word, through, whole = null, price, pack, mode, nowMs }) {
  const bar = _newest(s)
  const last = bar ? unixToDateLabel(bar.t) : null
  const v = quietVerdict({ word, through, tf, last, whole, price, pack, nowMs })
  return { day: etDateLabel(Math.floor(nowMs / 1000)), word: word ?? null, age: Number.isFinite(through) ? Math.round(nowMs / 1000 - through) : null, price, pack, last, whole,
    byWord: v.word, byTwo: v.two, mode: mode ?? 'off', src: s.source ?? null, bar: _tuple(bar), at: nowMs, wrong: null, answer: null }
}

/**
 * (diagnostics) The server's answer, held against the record: `wrong` true when the word was false. D: the answer holds a row of the
 * day the word is about. W / M: its newest candle is not the one the device had (their label never moves within the period).
 * Returns false while the entry holds no answer.
 */
export function noteQuietAnswer(q, s, tf, nowMs) {
  if (!q || !s?.restSeen) return false
  const b = _newestAnswered(s)
  if (!b) return false
  const bar = _tuple(b)
  q.answer = { last: unixToDateLabel(b.t), bar, ms: Math.round(nowMs - q.at) }
  q.wrong = tf === 'D' ? q.answer.last === q.day : !q.bar || bar.some((x, i) => x !== q.bar[i])
  return true
}
