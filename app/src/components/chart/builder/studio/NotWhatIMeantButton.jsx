// app/src/components/chart/builder/studio/NotWhatIMeantButton.jsx
//
// ⭐ LEARNING LOOP P3 -- the one-tap "Not what I meant" on an assistant reply that BUILT something. One press posts the
// member's own ask, a short summary of what was built, the lane and the chart (symbol and timeframe) to
// POST /api/indicator-demand/not-what-i-meant. The server files a `not_what_i_meant` trouble event and folds the ask
// into its learning item (PII-scrubbed, the member anonymised). Nothing else of the conversation is sent. After the
// press the button gives way to a short "Thanks, noted" status line.

import { useState } from 'react'

export const NOT_WHAT_I_MEANT_URL = '/api/indicator-demand/not-what-i-meant'

/** The body one press sends. Pure, so the rail can read it without a render. */
// eslint-disable-next-line react-refresh/only-export-components -- the rail reads the body without a render
export function notWhatIMeantBody({ request, built = null, lane = null, sym = null, tf = null, followup = false }) {
  const body = { request: String(request || '').slice(0, 4000), followup: followup === true }
  if (typeof built === 'string' && built.trim()) body.built = built.trim().slice(0, 2000)
  if (typeof lane === 'string' && lane) body.lane = lane.slice(0, 12)
  const chart = {}
  if (typeof sym === 'string' && sym) chart.sym = sym.slice(0, 24)
  if (typeof tf === 'string' && tf) chart.tf = tf.slice(0, 8)
  if (chart.sym || chart.tf) body.chart = chart
  return body
}

export default function NotWhatIMeantButton({ request, built = null, lane = null, sym = null, tf = null, followup = false,
  className, noteClassName, fetchImpl = null }) {
  const [state, setState] = useState('idle')   // idle | sending | sent | failed
  if (!request || !String(request).trim()) return null
  if (state === 'sent') {
    return <span className={noteClassName || className} role="status" data-testid="create-indicator-not-meant-done">Thanks, noted</span>
  }
  const press = async () => {
    if (state === 'sending') return
    setState('sending')
    try {
      const doFetch = fetchImpl || globalThis.fetch
      const r = await doFetch(NOT_WHAT_I_MEANT_URL, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(notWhatIMeantBody({ request, built, lane, sym, tf, followup })),
      })
      setState(r && r.ok ? 'sent' : 'failed')
    } catch {
      setState('failed')
    }
  }
  return (
    <button type="button" className={className} data-testid="create-indicator-not-meant" data-state={state}
      aria-label="Not what I meant: tell UCT this build missed what you asked for"
      aria-busy={state === 'sending' ? 'true' : undefined}
      onClick={press}>{state === 'failed' ? 'Could not send. Try again' : 'Not what I meant'}</button>
  )
}
