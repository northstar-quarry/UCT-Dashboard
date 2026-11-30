// app/src/components/chart/pineExport/PineExportPanel.jsx
//
// ⭐⭐ G13 — "Export to Pine", where a definition is shown (the chart legend's About page, the Builder). Closed until
// the member opens it. Opening it exports the definition (`pineExport.js`) and checks the export against UCT's own
// Pine engine on UCT's reference series (`pineExportCheck.js`, loaded on demand behind the member-script gate); only
// a script that matched on every bar is shown, with a copy button. Otherwise the refusal sentence is shown, and
// where some parts do translate the member may ask for the parts that do (the script's header lists the rest).
//
// ⛔ The words say "checked against UCT's Pine engine", never "matches TradingView": that needs a TradingView capture.
import { useEffect, useState } from 'react'
import { memberPaneEnabled } from '../engine/memberPaneGate'

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5 },
  summary: { cursor: 'pointer', fontWeight: 600, color: 'var(--chart-panel-text-strong-low, #e2dfd6)' },
  note: { margin: '4px 0', opacity: 0.85 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
  ok: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-success, #4ade80)', background: 'rgba(74, 222, 128, 0.08)' },
  pre: { margin: '6px 0 0', padding: 6, maxHeight: 260, overflow: 'auto', fontSize: 10.5, lineHeight: 1.4, whiteSpace: 'pre',
    background: 'rgba(0,0,0,0.25)', borderRadius: 4, fontFamily: 'var(--font-mono, ui-monospace, monospace)' },
  row: { display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' },
  btn: { minHeight: 28, padding: '2px 10px', borderRadius: 4, border: '1px solid rgba(255,255,255,0.18)', background: 'transparent',
    color: 'inherit', cursor: 'pointer', fontSize: 11.5 },
}

let pending = null
/** The export's check, loaded on demand (it brings UCT's Pine engine). */
function loadCheck() {
  if (!pending) pending = import('./pineExportCheck.js').then((m) => m.checkPineExport).catch((err) => { pending = null; throw err })
  return pending
}

/** Is a refusal about some parts only (so a partial export could still draw the others)? */
const someParts = (refusals) => Array.isArray(refusals) && refusals.length > 0
  && !refusals.some((r) => r.part === 'indicator' || r.part === 'the indicator' || r.part === 'the placement')

function Result({ result, onPartial }) {
  const [copied, setCopied] = useState(false)
  if (result.state === 'checking') return <p style={S.note}>Exporting and checking against UCT's Pine engine...</p>
  if (result.state === 'refused') {
    return (
      <div data-pine-export-refused="">
        <p style={S.warn}>{result.reason}</p>
        {result.partialPossible && onPartial ? (
          <div style={S.row}>
            <button type="button" style={S.btn} onClick={onPartial} data-pine-export-partial="">Export the parts that translate</button>
          </div>
        ) : null}
      </div>
    )
  }
  const r = result.check
  const copy = () => {
    const done = () => { setCopied(true); setTimeout(() => setCopied(false), 1500) }
    try {
      const p = navigator.clipboard && navigator.clipboard.writeText(r.script)
      if (p && typeof p.then === 'function') p.then(done, () => {})
      else done()
    } catch { /* the script stays selectable below */ }
  }
  return (
    <div data-pine-export-ok="">
      <p style={S.ok} data-pine-export-checked="">
        Checked against UCT's Pine engine: {r.compared.outputs} value{r.compared.outputs === 1 ? '' : 's'} per bar on {r.compared.bars} bars
        of UCT's reference series, equal on every bar. Not compared with TradingView.
      </p>
      {r.dropped && r.dropped.length ? (
        <p style={S.warn} data-pine-export-dropped="">
          Partial export. Left out: {r.dropped.map((d) => d.part).join('; ')}. The script's header lists each one and why.
        </p>
      ) : null}
      <div style={S.row}>
        <button type="button" style={S.btn} onClick={copy} data-pine-export-copy="">{copied ? 'Copied' : 'Copy script'}</button>
      </div>
      <pre style={S.pre} data-pine-export-script="" tabIndex={0}>{r.script}</pre>
    </div>
  )
}

/**
 * @param {object} props
 * @param {object} props.def the definition (as the chart or the Builder draws it)
 * @param {Function} [props.check] `checkPineExport` (tests); loaded on demand otherwise
 */
export default function PineExport({ def, check = null }) {
  const [open, setOpen] = useState(false)
  const [partial, setPartial] = useState(false)
  const [result, setResult] = useState(null)
  useEffect(() => { setPartial(false) }, [def])
  useEffect(() => {
    if (!open || !def) return undefined
    let live = true
    setResult({ state: 'checking' })
    if (!check && !memberPaneEnabled()) {
      setResult({ state: 'refused', reason: 'The export is checked on the engine that runs member scripts, which is not switched on here, so no script is offered.' })
      return undefined
    }
    Promise.resolve(check || loadCheck()).then((fn) => new Promise((resolve) => {
      // a frame for the "checking" line before the engine runs
      setTimeout(() => resolve(fn), 0)
    })).then((fn) => {
      if (!live) return
      let out
      try {
        out = fn(def, { partial })
      } catch (err) {
        setResult({ state: 'refused', reason: `The export could not be checked: ${String((err && err.message) || err)}` })
        return
      }
      if (out && out.ok) setResult({ state: 'done', check: out })
      else setResult({ state: 'refused', reason: (out && out.reason) || 'The export could not be checked.', partialPossible: !partial && someParts(out && out.refusals) })
    }).catch(() => { if (live) setResult({ state: 'refused', reason: 'The export could not be loaded.' }) })
    return () => { live = false }
  }, [open, def, partial, check])
  if (!def) return null
  return (
    <details style={S.box} data-pine-export="" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Export to Pine</summary>
      {open && result ? <Result result={result} onPartial={() => setPartial(true)} /> : null}
    </details>
  )
}
