// app/src/components/chart/builder/studio/ScriptReference.jsx
//
// ─── WHAT A PROGRAM CAN USE, BESIDE THE CODE (2026-12-27) ───────────────────────────────────────────
//
// Under the Code tab's editor: everything a JavaScript indicator can read, call and declare (`editor/jsReference.js`),
// to search and to put into the program at the cursor with one press. Closed until the member opens it; a search opens
// every group that holds a match.
import { useCallback, useMemo, useRef, useState } from 'react'
import { referenceGroups, savedGroup, searchReference } from '../editor/jsReference'
import { listUsableIndicators } from '../authoring/usedIndicators.js'
import styles from './IndicatorStudio.module.css'

/** The most rows one group shows before "Show all": a long list under a short editor is scrolled past, not read. */
export const REFERENCE_PAGE = 12

function Group({ group, open, onInsert }) {
  const [all, setAll] = useState(false)
  const rows = all || open ? group.rows : group.rows.slice(0, REFERENCE_PAGE)
  return (
    <details className={styles.refGroup} open={open || undefined} data-testid="create-indicator-js-reference-group" data-group={group.key}>
      <summary>{group.title} <span className={styles.refCount}>{group.rows.length}</span></summary>
      <p className={styles.replyNote}>{group.about}</p>
      <ul className={styles.refList}>
        {rows.map((r) => (
          <li key={r.id || r.label} className={styles.refRow}>
            {r.disabled ? (
              <span className={styles.refDetail} data-testid="create-indicator-js-reference-unusable" data-name={r.name}>{r.label}</span>
            ) : (
              <button type="button" className={styles.refName} data-testid="create-indicator-js-reference-insert" data-name={r.name}
                title="Put this in the program at the cursor" onClick={() => onInsert(r.insert, r)}>{r.label}</button>
            )}
            {r.detail && <span className={styles.refDetail}>{r.detail}</span>}
            {r.note && <span className={styles.refNote} title={r.words && r.words !== r.note ? r.words : undefined}>{r.note}</span>}
          </li>
        ))}
      </ul>
      {rows.length < group.rows.length && (
        <button type="button" className={styles.linkBtn} data-testid="create-indicator-js-reference-more" onClick={() => setAll(true)}>
          Show all {group.rows.length}</button>
      )}
    </details>
  )
}

export default function ScriptReference({ onInsert, loadSaved = listUsableIndicators }) {
  const [query, setQuery] = useState('')
  // ⭐⭐ (2026-12-29) the member's own saved indicators, read when the reference is FIRST OPENED (never on mount: a
  // member who does not open it costs no request), listed after the functions on `bar`
  const [saved, setSaved] = useState(null)
  const asked = useRef(false)
  const opened = useCallback((e) => {
    if (!e.currentTarget.open || asked.current) return
    asked.current = true
    Promise.resolve().then(() => loadSaved()).then((r) => {
      if (r && r.ok) setSaved(r.indicators)
      else asked.current = false                 // a list that could not be read is asked for again at the next open
    }).catch(() => { asked.current = false })
  }, [loadSaved])
  const groups = useMemo(() => {
    const base = referenceGroups()
    if (!saved) return base
    const at = base.findIndex((g) => g.key === 'calls') + 1
    return [...base.slice(0, at), savedGroup(saved), ...base.slice(at)]
  }, [saved])
  const shown = useMemo(() => searchReference(groups, query), [groups, query])
  const searching = query.trim() !== ''
  return (
    <details className={styles.support} data-testid="create-indicator-js-reference" onToggle={opened}>
      <summary>What a program can use</summary>
      <input type="search" className={styles.refSearch} value={query} placeholder="Search: average, marker, session…"
        aria-label="Search what a program can use" data-testid="create-indicator-js-reference-search"
        onChange={(e) => setQuery(e.target.value)} />
      {shown.map((g) => <Group key={g.key} group={g} open={searching} onInsert={onInsert} />)}
      {searching && !shown.length && (
        <p className={styles.replyNote} role="status" data-testid="create-indicator-js-reference-none">Nothing here matches “{query.trim()}”. Ask the UCT Agent in Chat: it can say whether a program can do it.</p>
      )}
    </details>
  )
}
