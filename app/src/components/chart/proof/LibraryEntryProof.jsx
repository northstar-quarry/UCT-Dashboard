// app/src/components/chart/proof/LibraryEntryProof.jsx
//
// ⭐ G12 — a library entry's proof, opened by the member: the listed version's definition (the share preview, the one
// door that reads another member's indicator and strips it, `previewSharedDefinition`), its G10 proofs (`ProofBadges`)
// with what they verified said plainly (`libraryCredit.verifiedLine`: only what was measured), its lesson (H14), and
// its G7 backtest on a named reference history (SPY daily), since the library has no chart of its own.
//
// ⛔ Closed, it fetches nothing. A preview the server refuses is said with the server's own sentence.
import { useEffect, useMemo, useRef, useState } from 'react'
import { previewSharedDefinition } from '../../../hooks/useUserDefinitions'
import { proofOf } from '../engine/proofBadges'
import { verifiedLine } from '../../../pages/formulas/libraryCredit'
import ProofBadges from './ProofBadges'
import { LazySignalBacktest } from './signalBacktestDoor'
import TeachMe from './TeachMePanel'
import { barsUrlOf } from '../../../data/barStore/barsUrl'

/** The history the library's backtest is read on. */
export const REFERENCE = Object.freeze({ sym: 'SPY', tf: 'D', bars: 1500, words: 'SPY daily history' })

const S = {
  box: { marginTop: 6 },
  summary: { cursor: 'pointer', fontWeight: 600 },
  note: { margin: '4px 0', opacity: 0.85, whiteSpace: 'normal' },
}

/** The reference bars, or `[]` (the backtest then says it has nothing to read). Never throws. */
export async function fetchReferenceBars(fetcher = fetch) {
  try {
    const r = await fetcher(barsUrlOf({ sym: REFERENCE.sym, tf: REFERENCE.tf, intraday: false, bars: REFERENCE.bars }), { credentials: 'include' })
    const body = r && r.ok ? await r.json() : null
    return body && Array.isArray(body.bars) ? body.bars : []
  } catch { return [] }
}

export default function LibraryEntryProof({ token, preview = previewSharedDefinition, loadBars = fetchReferenceBars }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState(null)
  const asked = useRef(false)
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  useEffect(() => {
    // asked once per entry: closing and opening again shows what was read
    if (!open || asked.current) return
    asked.current = true
    setState({ loading: true })
    Promise.all([preview(token), loadBars()]).then(([r, bars]) => {
      if (!mounted.current) return
      if (!r || !r.ok) { setState({ error: (r && r.error) || 'It could not be opened.' }); return }
      setState({ def: (r.shared && r.shared.definition) || null, bars: Array.isArray(bars) ? bars : [] })
    }, () => { if (mounted.current) setState({ error: 'It could not be opened.' }) })
  }, [open, token, preview, loadBars])
  const def = state && state.def
  const proof = useMemo(() => (def ? proofOf(def) : null), [def])
  return (
    <details style={S.box} data-testid="members-entry-proof" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Proof, backtest and lesson</summary>
      {state && state.loading ? <p style={S.note}>Opening the listed version...</p> : null}
      {state && state.error ? <p style={S.note} role="alert">{state.error}</p> : null}
      {def ? (
        <div>
          <ProofBadges def={def} compact />
          <p style={S.note} data-testid="members-entry-verified">{verifiedLine(proof)}</p>
          {state.bars.length ? (
            <LazySignalBacktest def={def} bars={state.bars} tf={REFERENCE.tf} sym={REFERENCE.sym} where={REFERENCE.words} />
          ) : (
            <p style={S.note} data-testid="members-entry-no-bars">The backtest needs {REFERENCE.words}, which could not be loaded. Install it and open it on a chart to read it there.</p>
          )}
          <TeachMe def={def} proof={proof} />
        </div>
      ) : null}
    </details>
  )
}
