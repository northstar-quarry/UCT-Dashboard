// app/src/components/chart/alertState.jsx
//
// ─── ONE READING OF AN ALERT'S LIFECYCLE STATE, FOR EVERY SURFACE ───────────
//
// ⭐ `sweep_silent_alerts` (`api/services/indicator_alert_service.py`) runs in
// production every five minutes, DIAGNOSES an alert that has gone quiet, and
// writes `state='needs_attention'` with a `state_detail` sentence naming the
// cause — missing tzdata, no stored bars, an address that resolves to nothing.
// `afbf0470` gave that pair its first reader, inside `IndicatorAlertPopover`.
//
// 🔴 IT LIVES HERE NOW BECAUSE THERE IS A SECOND SURFACE. The popover shows one
// symbol's alerts; the alert manager on `/settings` shows all of them, and the
// manager is where a member with alerts on twelve names actually DISCOVERS that
// one of them can never fire — including the `ichimoku.chikou` alerts that go
// permanently silent at the cutover. Two components each deciding what counts as
// a fault, and each writing its own fallback sentence, is the twin this phase
// spends its budget retiring: the second copy would drift the first time the
// service adds a state, and the drift would be SILENCE, which is the exact
// failure mode the read exists to close.
//
// ⛔ ONLY THE FAULT STATES. `state_detail` is NOT a fault marker on its own —
// `rearm` writes one under `armed` ("re-armed by …") and `snooze` writes
// "snoozed for 60 min" under `snoozed`. A component that rendered every detail
// it was handed would report a snooze the member just asked for as a broken
// alert. The two members below are the service's `STATE_NEEDS_ATTENTION` and
// `STATE_ERROR`, and that they still spell these exact strings is asserted
// against the service's own source in `IndicatorAlertPopover.test.jsx`.

import { useContext } from 'react'
import { AuthContext } from '../../context/AuthContext'

/** The states the service treats as "this alert is not doing its job". */
export const ATTENTION_STATES = new Set(['needs_attention', 'error'])

/** @param {object} alert a served row (`_row_to_dict` shape) */
export function alertNeedsAttention(alert) {
  return ATTENTION_STATES.has(alert && alert.state)
}

// ─── WHAT A MEMBER READS (UX audit 2026-12-27, finding 2) ───────────────────
//
// ⚰️ The line was `state_detail` VERBATIM, for everyone. The sweep writes that sentence for whoever debugs the
// service, and a member read, in red under their alert: "runtime:server-engine-mismatch … (a deploy is in progress),
// so nothing is computed) [gate:server-run]".
//
// ⛔ STILL NOT A PARAPHRASE. A sentence the sweep wrote in plain words ("No stored bars for AMD on 1h.") is shown as
// it is: the server's diagnosis stays the one description of it. Only a sentence carrying ENGINE TEXT (below) is kept
// from a member, who reads one of two fixed sentences instead; neither names a cause the server did not name. An
// ADMIN reads the same line AND the server's own text under it, whole, so nothing the sweep diagnosed is lost.

/** Marks of text only an engineer can use. ONE of them keeps the whole sentence from a member. */
const ENGINE_MARKS = [
  /\[gate:/,                                // a door's own attribution: `[gate:server-run]`
  /\b[a-z][a-z-]*:[a-z][a-z0-9.-]*/,        // a guard or gate code (the server lane's runtime: codes, a gate's name)
  /\b[a-z0-9]+_[a-z0-9_]+\b/i,             // an identifier: `u_88083e00787b`, `rs_rating_history`, `New_York`
  /\b[A-Z][A-Za-z]*(?:Error|Exception)\b/, // an exception's class name
  /^Withheld:/,                             // a gate withholding the plot, said in the gate's own words
]
/** Longer than this is an operator's account of the fault, not a line under a row. */
export const PLAIN_DETAIL_MAX = 140
/** The server said the alert resumes without the member doing anything: a server-lane guard (`runtime:…`) or a
 *  withheld plot (`alert_user_series.withheld_alert_detail`: "… This alert resumes when the value is computable."). */
const RESUMES_RE = /^Withheld:|\bruntime:[a-z]|\bresumes when\b/

export const FAULT_PAUSED = 'Paused for now: our servers cannot work this indicator out. It starts again as soon as they can.'
export const FAULT_NOT_FIRING = 'This alert is not firing right now.'

/** True when the sweep's sentence is not one a member can read. Pure. */
export function isEngineText(detail) {
  const text = typeof detail === 'string' ? detail.trim() : ''
  return text.length > PLAIN_DETAIL_MAX || ENGINE_MARKS.some((re) => re.test(text))
}

/** The one line a member reads for a fault row: the sweep's own sentence when it is in plain words, else one of the
 *  two fixed sentences. A fault with no recorded sentence is still told (`_set_state` can write one): silence there
 *  is the failure this line exists to close. Pure. */
export function memberFaultLine(detail) {
  const text = typeof detail === 'string' ? detail.trim() : ''
  if (!text) return FAULT_NOT_FIRING
  if (!isEngineText(text)) return text
  return RESUMES_RE.test(text) ? FAULT_PAUSED : FAULT_NOT_FIRING
}

/**
 * The row's lifecycle line. Renders `null` for a healthy row, so a caller can mount it unconditionally.
 *
 * @param {{alert: object, className?: string}} props
 */
export default function AlertStateLine({ alert, className }) {
  const isAdmin = useContext(AuthContext)?.user?.role === 'admin'
  if (!alertNeedsAttention(alert)) return null
  const raw = typeof alert.state_detail === 'string' ? alert.state_detail.trim() : ''
  const line = memberFaultLine(raw)
  // what the server recorded, for the admin: its sentence when the member's line is not that sentence, else nothing more
  const more = isAdmin ? (raw && raw !== line ? raw : !raw ? `state: ${alert.state}` : '') : ''
  return (
    <span
      className={className}
      data-testid="alert-state-detail"
      data-state={alert.state}
    >
      {line}
      {more && <span data-testid="alert-state-raw" style={{ display: 'block', opacity: 0.75 }}>{more}</span>}
    </span>
  )
}
