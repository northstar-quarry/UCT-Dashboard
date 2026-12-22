// app/src/components/chart/builder/studio/CodeView.jsx
//
// ─── ⭐ THE CODE TAB: THE SAME INDICATOR, AS ITS FORMULAS (2026-12-02, UI part 2) ──────────────────────
//
// Chat and Code are two views of ONE working indicator. Here each line of it is its formula, as the engine prints it
// (`printFormula`), and the member may change it by hand where the engine can take it back today:
//
//   · a formula indicator (`compute.kind === 'ast'`): every line that prints is EDITABLE. A change is checked as it is
//     typed (`checkCode`, a dry run of the same `set_output_tree` patch the engine applies), and the status line under
//     the code says either that it is valid or, in plain words, why the engine refuses it. Apply makes it one step
//     (one Undo), and the chart redraws.
//   · anything else (a script, a line that does not print): READ-ONLY, and the status line says where it is edited.
//
// ⛔ PURE PROPS: the conversation hook owns the change. Nothing here parses or applies on its own.

import { shownPlotLabel } from '../../engine/labelText'
import { EDIT_FORMULA, DISCARD_EDITS } from './studioWords'
import { useEffect, useMemo, useRef, useState } from 'react'
import { outputTreeOf } from '../../engine/outputType'
import { printFormula } from '../../engine/ast/pine'
import { collapseExpansions } from '../../engine/ast/callExpansions'
import { plainText } from './plainWords'
import styles from './IndicatorStudio.module.css'

/** How long typing must pause before the line is checked. */
export const CHECK_MS = 250

/** Each line of the indicator as `{key, label, text}`: the formula the engine prints for it. */
export function codeLines(def) {
  const out = []
  for (const p of (def && def.plots) || []) {
    if (!p || typeof p.key !== 'string') continue
    let text = null
    try {
      const tree = outputTreeOf(def, p.key)
      text = tree ? printFormula(collapseExpansions(tree)) : null
    } catch { text = null }
    if (text) out.push({ key: p.key, label: (p.label && shownPlotLabel(def, p)) || (def.meta && def.meta.name) || p.key, text })
  }
  return out
}

/** Can the engine take this indicator's formulas back from text today? */
export function codeEditable(def) {
  return !!(def && def.compute && def.compute.kind === 'ast' && codeLines(def).length)
}

export default function CodeView({ def, revision, checkCode, applyCode, busy = false, onOpenEditor = null }) {
  const lines = useMemo(() => codeLines(def), [def])
  const editable = codeEditable(def) && typeof checkCode === 'function' && typeof applyCode === 'function'
  const [drafts, setDrafts] = useState({})
  useEffect(() => { setDrafts({}) }, [revision])
  const changed = useMemo(() => {
    const out = {}
    for (const l of lines) if (Object.prototype.hasOwnProperty.call(drafts, l.key) && drafts[l.key] !== l.text) out[l.key] = drafts[l.key]
    return out
  }, [drafts, lines])
  const changedCount = Object.keys(changed).length

  // the live status: checked a moment after typing stops
  const [check, setCheck] = useState(null)       // null | {ok, message}
  const timer = useRef(null)
  useEffect(() => {
    if (!editable || !changedCount) { setCheck(null); return undefined }
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      const r = checkCode(changed) || { ok: false }
      setCheck({ ok: !!r.ok, message: r.ok ? null : plainText(r.message || 'That formula could not be applied.') })
    }, CHECK_MS)
    return () => clearTimeout(timer.current)
  }, [changed, changedCount, editable, checkCode])

  const [applyProblem, setApplyProblem] = useState(null)
  useEffect(() => { setApplyProblem(null) }, [drafts])
  const apply = () => {
    if (!changedCount) return
    const r = applyCode(changed) || { ok: false }
    if (!r.ok) setApplyProblem(plainText(r.message || 'That formula could not be applied.'))
  }

  const status = !lines.length
    ? { state: 'readonly', text: 'This indicator has no formula to show here.' }
    : !editable
      ? { state: 'readonly', text: def && def.compute && def.compute.kind === 'script'
        ? 'This indicator is a script: read it here, and change it in the editor or by asking in Chat.'
        : 'Read only here: change it in the editor or by asking in Chat.' }
      : applyProblem ? { state: 'invalid', text: applyProblem }
        : !changedCount ? { state: 'valid', text: 'Valid. This is the indicator on your chart.' }
          : !check ? { state: 'checking', text: 'Checking…' }
            : check.ok ? { state: 'valid', text: `Valid. Apply to redraw your chart with ${changedCount === 1 ? 'this change' : 'these changes'}.` }
              : { state: 'invalid', text: check.message }

  return (
    <div className={styles.codeView} data-testid="create-indicator-code-view" data-editable={editable ? 'true' : 'false'}>
      {lines.map((l) => {
        const id = `studio-code-${l.key}`
        const value = Object.prototype.hasOwnProperty.call(drafts, l.key) ? drafts[l.key] : l.text
        return (
          <div key={l.key} className={styles.codeLine}>
            <label className={styles.codeLabel} htmlFor={id}>{plainText(l.label)}</label>
            <textarea id={id} className={styles.codeInput} value={value} readOnly={!editable} disabled={busy && editable}
              spellCheck={false} rows={Math.min(6, Math.max(2, Math.ceil(value.length / 44)))}
              data-testid="create-indicator-code-line" data-key={l.key}
              aria-describedby="studio-code-status"
              onChange={(e) => setDrafts((d) => ({ ...d, [l.key]: e.target.value }))}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (check && check.ok) apply() } }} />
          </div>
        )
      })}
      <p id="studio-code-status" className={styles.codeStatus} data-state={status.state} role="status" aria-live="polite"
        data-testid="create-indicator-code-status">
        <span className={styles.codeDot} aria-hidden="true" />{status.text}
      </p>
      <div className={styles.cardActions}>
        {editable && (
          <>
            <button type="button" className={styles.gold} data-testid="create-indicator-code-apply"
              disabled={busy || !changedCount || !(check && check.ok)} onClick={apply}>Apply</button>
            <button type="button" className={styles.ghost} data-testid="create-indicator-code-revert"
              disabled={!changedCount} onClick={() => setDrafts({})}>{DISCARD_EDITS}</button>
          </>
        )}
        {onOpenEditor && <button type="button" className={styles.ghost} data-testid="create-indicator-code-editor" onClick={onOpenEditor}>{EDIT_FORMULA}</button>}
      </div>
    </div>
  )
}
