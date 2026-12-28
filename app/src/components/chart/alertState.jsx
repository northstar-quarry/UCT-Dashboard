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

// ─── WHAT A MEMBER READS (UX audit 2026-12-27) ──────────────────────────────
//
// ⚰️ The line used to be `state_detail` VERBATIM, for everyone. That sentence is written for whoever debugs the
// service: members read "runtime:server-engine-mismatch … (a deploy is in progress), so nothing is computed)
// [gate:server-run]" in red under their alert. A member now reads ONE plain sentence chosen from what the sweep
// wrote (`plainFaultSentence`, below); an ADMIN reads that sentence AND the server's own text, verbatim, under it,
// so nothing the sweep diagnosed is lost. The server's text stays the only source of the diagnosis: the plain
// sentence is picked from it, never written instead of a cause the server did not name.

// Ordered: the first family whose pattern matches the server's text names the sentence. Each sentence says what
// is happening and whether the member has to do anything.
const FAULT_FAMILIES = [
  { re: /server-engine-mismatch|deploy is in progress|staged off|service (?:is )?down|server lane|runtime:/i,
    say: 'Paused while we update. It starts again on its own.' },
  { re: /^withheld:/i,
    say: 'Paused: this indicator can\'t be worked out on the server right now. It starts again on its own.' },
  { re: /not enough history|has no value on the bars|no bar of this timeframe has closed|nothing to judge/i,
    say: 'Waiting for enough price history on this timeframe. It starts on its own.' },
  { re: /no stored bars|no bars|no price data/i,
    say: 'No price data for this symbol on this timeframe yet.' },
  { re: /instance|no longer on|removed from the chart|resolves to nothing|address/i,
    say: 'The indicator this alert watches is no longer on your chart. Add it back, or delete this alert.' },
  { re: /\[gate:/i,
    say: 'This indicator can\'t run as an alert. Change it on the chart, or delete this alert.' },
  { re: /^[A-Za-z]*(?:Error|Exception)\b/,
    say: 'Paused by a problem on our side. We\'re on it; there is nothing for you to do.' },
]

/** The one sentence a member reads for a fault row: picked from the server's own `state_detail`. Pure. */
export function plainFaultSentence(state, detail) {
  const text = typeof detail === 'string' ? detail.trim() : ''
  if (text) {
    for (const f of FAULT_FAMILIES) if (f.re.test(text)) return f.say
  }
  return state === 'error' ? 'This alert hit a problem and is not firing.' : 'This alert is not firing right now.'
}

/**
 * The row's lifecycle line. Renders `null` for a healthy row, so a caller can mount it unconditionally.
 *
 * ⚠️ A FAULT WITH NO RECORDED DETAIL IS STILL TOLD. `_set_state` can move a row to a fault state without a sentence,
 * and silence there is the failure being closed: the sentence then names the state ("not firing").
 *
 * @param {{alert: object, className?: string}} props
 */
export default function AlertStateLine({ alert, className }) {
  const isAdmin = useContext(AuthContext)?.user?.role === 'admin'
  if (!alertNeedsAttention(alert)) return null
  const raw = typeof alert.state_detail === 'string' ? alert.state_detail.trim() : ''
  return (
    <span
      className={className}
      data-testid="alert-state-detail"
      data-state={alert.state}
    >
      {plainFaultSentence(alert.state, raw)}
      {isAdmin && raw && (
        <span data-testid="alert-state-raw" style={{ display: 'block', opacity: 0.7, fontSize: '0.92em' }}>{raw}</span>
      )}
    </span>
  )
}
