// app/src/components/CompareSymbolSearchLazy.jsx -- the "+ Compare" door, loaded when it is first shown.
//
// ⭐ (2026-11-29, first-open bytes) CompareSymbolSearch renders the whole ticker search (SymbolSearch, its model, the
// typed-text local suggestions, the ticker universe). The ticker popup's header shows the door, and the popup's trigger
// is rendered on first open by the Notebook (NoteVideoRails) and the app shell, so the search sat in both first-open
// closures; notebook first-open bytes went over budget when #3159 grew it. Here it is its own chunk (lazyDoor.jsx: a
// failed load never reloads the page):
//   * until it has loaded (or while a load failed), a placeholder with the SAME markup and classes as SymbolSearch's
//     collapsed badge draws the door, so nothing on screen moves when the real one replaces it;
//   * a press on the placeholder is REMEMBERED: the door opens as soon as it lands (and a failed load is retried);
//   * a placeholder that held the focus hands it to the real badge (never dropped to <body>);
//   * once loaded the module is handed over synchronously: a later popup never suspends;
//   * `preloadCompareSymbolSearch()` starts the load early (the popup calls it on pointer-enter and as it opens).
import { Suspense, useEffect, useRef } from 'react'
import styles from './chart/SymbolSearch.module.css'
import { COMPARE_LABEL, compareAriaLabel } from './compareLabel'
import { lazyDoor, DoorBoundary } from './lazyDoor'

const door = lazyDoor(() => import('./CompareSymbolSearch'))
export function preloadCompareSymbolSearch() { return door.preload() }

export function CompareDoorPlaceholder({ sym, onPress = null, focusRef = null }) {
  return (
    <div className={styles.wrap}>
      <button
        type="button"
        className={styles.badge}
        title={`${sym} — click to search`}
        aria-label={compareAriaLabel(sym)}
        data-compare-placeholder=""
        onFocus={() => { if (focusRef) focusRef.current = true }}
        onBlur={() => { if (focusRef) focusRef.current = false }}
        onClick={() => { if (onPress) onPress(); else preloadCompareSymbolSearch().catch(() => {}) }}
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

// the real door, once its chunk has landed: carries out a press made on the placeholder, and takes over its focus
function LoadedDoor({ intentRef, focusRef, openAtOnce = false, ...props }) {
  const Door = door.Component
  const doorRef = useRef(null)
  const boxRef = useRef(null)
  useEffect(() => {
    const pressed = intentRef.current
    const hadFocus = focusRef.current
    intentRef.current = false
    focusRef.current = false
    // (review of #3180) a remembered press or focus is acted on only while nothing else took the focus since: the
    // placeholder is gone, so the focus is on <body>, or on the focus trap's own container when the door sits in a
    // modal (the ticker popup's dialog takes the focus back as the placeholder leaves). Anything else: the member moved on.
    const a = typeof document !== 'undefined' ? document.activeElement : null
    const trap = a && a !== document.body && boxRef.current && a.contains(boxRef.current)
      && (a.getAttribute('role') === 'dialog' || a.getAttribute('aria-modal') === 'true')
    if (a && a !== document.body && !trap && !openAtOnce) return
    if (pressed) {
      try { doorRef.current?.openWith?.('') } catch { /* the door's own */ }
    } else if (hadFocus) {
      try { boxRef.current?.querySelector('button')?.focus() } catch { /* gone */ }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, as the real door mounts
  return <span ref={boxRef} style={{ display: 'contents' }}><Door ref={doorRef} {...props} /></span>
}

// `openAtOnce`: the press was made on the caller's own button, which is what the member sees; this draws only the search.
export default function CompareSymbolSearchLazy(props) {
  const intentRef = useRef(!!props.openAtOnce)   // a press on the placeholder, waiting for the door to land
  const focusRef = useRef(false)    // the placeholder holds the focus
  const press = (retry) => () => {
    intentRef.current = true
    if (retry) retry()
    else preloadCompareSymbolSearch().catch(() => {})
  }
  const placeholder = (retry) => <CompareDoorPlaceholder sym={props.sym} onPress={press(retry)} focusRef={focusRef} />
  return (
    <DoorBoundary door={door} fallback={(retry) => placeholder(retry)}>
      <Suspense fallback={placeholder(null)}>
        <LoadedDoor intentRef={intentRef} focusRef={focusRef} {...props} />
      </Suspense>
    </DoorBoundary>
  )
}
