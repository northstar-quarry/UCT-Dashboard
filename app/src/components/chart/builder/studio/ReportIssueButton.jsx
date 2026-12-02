// app/src/components/chart/builder/studio/ReportIssueButton.jsx
//
// ⭐ E2 -- "Report issue" on a refusal and on the result card. One press files ONE row in the Create Indicator demand
// log (`api/services/indicator_demand.py`, POST /api/indicator-demand/report): the request the member made, the gate
// they saw (an id like `envelope:reference`, never words), the outcome and the lane. The server anonymises the member
// and scrubs e-mails and long numbers from the words. Nothing else of the conversation is sent (the full
// "Send this conversation to UCT" report is a separate, opt-in door).

import { useState } from 'react'

export const REPORT_URL = '/api/indicator-demand/report'

/** The body one press sends. Pure, so the rail can read it without a render. */
export function reportBody({ request, gate = null, outcome = null, lane = null }) {
  const body = { request: String(request || '').slice(0, 4000) }
  if (typeof gate === 'string' && gate) body.gate = gate.slice(0, 72)
  if (typeof outcome === 'string' && outcome) body.outcome = outcome.slice(0, 24)
  if (typeof lane === 'string' && lane) body.lane = lane.slice(0, 12)
  return body
}

export default function ReportIssueButton({ request, gate = null, outcome = null, lane = null, className, fetchImpl = null }) {
  const [state, setState] = useState('idle')   // idle | sending | sent | failed
  if (!request || !String(request).trim()) return null
  const press = async () => {
    if (state === 'sending' || state === 'sent') return
    setState('sending')
    try {
      const doFetch = fetchImpl || globalThis.fetch
      const r = await doFetch(REPORT_URL, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reportBody({ request, gate, outcome, lane })),
      })
      setState(r && r.ok ? 'sent' : 'failed')
    } catch {
      setState('failed')
    }
  }
  const label = state === 'sent' ? 'Reported. Thank you.' : state === 'sending' ? 'Reporting…'
    : state === 'failed' ? 'Could not report. Try again' : 'Report issue'
  return (
    <button type="button" className={className} data-testid="create-indicator-report-issue" data-state={state}
      disabled={state === 'sending' || state === 'sent'} onClick={press}
      title="Tell UCT this did not give you what you asked for">{label}</button>
  )
}
