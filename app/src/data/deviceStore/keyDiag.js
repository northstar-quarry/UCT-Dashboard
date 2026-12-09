// app/src/data/deviceStore/keyDiag.js — what happened to a key's DEVICE COPY before its switch committed (diagnostics only).
//
// (2026-12-09, the deep-copy refusal question) In the 2026-12-08 A/B, 105 typed switches with a deep device copy (>= 600
// bars) painted the server's short tail first: at the key press a server answer already held the key, short of the view,
// and the switch waited for the lake's depth. The per-switch record (diag.js) cannot say which of two things happened:
//   (a) the device read landed AFTER that answer (the copy is then refused: persist `_joinRefused` 'answered'), or
//   (b) the copy landed first and the answer DROPPED its rows (reducer applyRest, the price-basis rule).
// This ledger keeps, per store key, the events that tell them apart, and the switch's record carries its summary (`dev`):
//   read        a device read answered: {ms, n} (its latency, the copy's row count; n 0 = no copy)
//   no-read     a read was not made: 'answered' (a server answer holds the key) | 'claim' (a copy that makes a claim)
//   hit         the copy was applied: {n}
//   refused     the copy was not applied, and the rule: 'not-newer' | 'join:<_joinRefused reason>' | 'same-copy' |
//               'killed' | 'wm-not-whole' | 'reducer:<what the entry stayed>' ('join-waits': queued for idle, not refused)
//   ask         a pre-Enter ask left for the key, by whom: 'typed' (the typed warm's own key) | 'linked' (_fetchLinked)
//   answer      a server answer was dispatched: {how, rows, local: [device/local rows before, after], inv}
//   basis-drop  that answer dropped local rows by the price-basis rule: {rows} (how many)
// ⛔ DIAGNOSTICS ONLY: nothing reads this to decide anything. Behind the same switch as the switch records (diag.js
// deviceDiagOn: 'uct.deviceStore.diag', a tester's page): read once, then every note is ONE boolean test when it is off.
// Bounded: KEY_DIAG_MAX keys (oldest out), KEY_DIAG_EVENTS events a key (oldest out; a repeat of the last one is counted).
import { deviceDiagOn } from './diag'

export const KEY_DIAG_MAX = 400
export const KEY_DIAG_EVENTS = 24
let on = null
const ledger = new Map()
const _now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now())

/** Is the ledger on (read once from the diag switch)? */
export function keyDiagOn() {
  if (on === null) { try { on = deviceDiagOn() === true } catch { on = false } }
  return on
}
/** Tests: switch it on or off (null: read the switch again), and forget every key. */
export function setKeyDiag(v) { on = v == null ? null : !!v; ledger.clear() }

/** The ledger's clock (performance.now), or null when off: a caller times a read only when it will be noted. */
export function keyDiagT() { return keyDiagOn() ? _now() : null }

/** Note one event for `key`. `d`: a string or a small object (build an object only under keyDiagOn()). */
export function noteKeyDiag(key, k, d = null) {
  if (!keyDiagOn() || !key) return
  let list = ledger.get(key)
  if (!list) {
    list = []
    ledger.set(key, list)
    if (ledger.size > KEY_DIAG_MAX) ledger.delete(ledger.keys().next().value)
  }
  const last = list[list.length - 1]
  if (last && last.k === k && typeof d === 'string' && last.d === d) { last.x = (last.x || 1) + 1; return }
  list.push({ t: Math.round(_now()), k, d })
  if (list.length > KEY_DIAG_EVENTS) list.splice(0, list.length - KEY_DIAG_EVENTS)
}

/** A copy of `key`'s events, oldest first ([] when none). */
export function keyDiagLog(key) { return (ledger.get(key) || []).map((e) => ({ ...e })) }

/**
 * The summary a switch record carries (`dev`), its times in ms relative to `at` (the record's commit; negative = before):
 *   had        a device copy was in hand (a read with rows, applied or refused)
 *   readMs     the first read that found a copy: its latency;  readT  when it answered
 *   hitT       when the copy was first applied (null: never)
 *   refused    the last refusal's rule (null: none)
 *   noRead     the last reason a read was not made (null: none)
 *   answerT    when the first server answer landed;  asker  the last pre-Enter ask before it ('typed' | 'linked' | null)
 *   basisDrop  local rows the price-basis rule dropped (0: none)
 *   log        the events themselves ({t, k, d, x?}, t relative to `at`)
 * null when the ledger is off or holds nothing for the key.
 */
export function keyDiagSummary(key, at = _now()) {
  if (!keyDiagOn()) return null
  const ev = ledger.get(key)
  if (!ev || !ev.length) return null
  const rel = (t) => (t == null ? null : Math.round(t - at))
  const read = ev.find((e) => e.k === 'read' && e.d && e.d.n > 0)
  const hit = ev.find((e) => e.k === 'hit')
  const ans = ev.findIndex((e) => e.k === 'answer')
  const lastOf = (k, upTo = ev.length) => { for (let i = upTo - 1; i >= 0; i--) if (ev[i].k === k) return ev[i]; return null }
  const asker = lastOf('ask', ans < 0 ? ev.length : ans)
  return {
    had: !!(read || hit || ev.some((e) => e.k === 'refused' && e.d !== 'join-waits')),
    readMs: read ? read.d.ms : null,
    readT: read ? rel(read.t) : null,
    hitT: hit ? rel(hit.t) : null,
    refused: lastOf('refused')?.d ?? null,
    noRead: lastOf('no-read')?.d ?? null,
    answerT: ans < 0 ? null : rel(ev[ans].t),
    asker: asker ? asker.d : null,
    basisDrop: ev.reduce((n, e) => n + (e.k === 'basis-drop' ? (e.d?.rows || 0) : 0), 0),
    log: ev.map((e) => ({ ...e, t: rel(e.t) })),
  }
}
