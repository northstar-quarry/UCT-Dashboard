// app/src/components/CompareSymbolSearchLazy.jsx -- the "+ Compare" door, loaded when it is first shown.
//
// ⭐ (2026-11-29, first-open bytes) CompareSymbolSearch renders the whole ticker search (SymbolSearch, its model, the
// typed-text local suggestions, the ticker universe). The ticker popup's header shows the door, and the popup's trigger
// is rendered on first open by the Notebook (NoteVideoRails) and the app shell, so the search sat in both first-open
// closures; notebook first-open bytes went over budget when #3159 grew it. Here it is its own chunk:
//   * until it has loaded, the door is drawn by a placeholder with the SAME markup and classes as SymbolSearch's
//     collapsed badge (nothing on screen moves when the real one replaces it), and a press on it only loads it;
//   * once loaded, `loaded()` hands React the module synchronously (lazyWithRetry), so a later popup never suspends;
//   * `preloadCompareSymbolSearch()` starts the load early (the popup calls it as it opens).
import { Suspense } from 'react'
import lazy from '../utils/lazyWithRetry'
import styles from './chart/SymbolSearch.module.css'
import { COMPARE_LABEL, compareAriaLabel } from './compareLabel'

let loadedMod = null
let loading = null
export function preloadCompareSymbolSearch() {
  if (!loading) loading = import('./CompareSymbolSearch').then((m) => { loadedMod = m; return m }, (e) => { loading = null; throw e })
  return loading
}
const Door = lazy(preloadCompareSymbolSearch, { loaded: () => loadedMod })

export function CompareDoorPlaceholder({ sym }) {
  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={styles.badge}
        title={`${sym} — click to search`}
        aria-label={compareAriaLabel(sym)}
        onClick={() => { preloadCompareSymbolSearch().catch(() => {}) }}
      >
        <span className={styles.labelWrap}><span className={styles.labelText}>{COMPARE_LABEL}</span></span>
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="5" cy="5" r="3.5" />
          <line x1="7.5" y1="7.5" x2="10.5" y2="10.5" />
        </svg>
      </button>
    </div>
  )
}

export default function CompareSymbolSearchLazy(props) {
  return (
    <Suspense fallback={<CompareDoorPlaceholder sym={props.sym} />}>
      <Door {...props} />
    </Suspense>
  )
}
