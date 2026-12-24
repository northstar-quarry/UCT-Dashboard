// app/src/pages/NewAlertDoor.jsx — "New alert" on /alerts (Lane AL, top-tier audit round 3, #3).
//
// The alert center listed alerts but could not make one: "Set one from any chart" was the only way. This door is two
// steps, both the app's own pieces, never a fork of them:
//   1. pick a symbol — on touch the phone's symbol search (MobileSymbolSheet: recents, Popular, live quotes), at
//      desktop width the chart's ticker search dropdown (SymbolSearch, the "+ Compare" precedent: a label, an aria
//      name that says what it does);
//   2. set the alert in the phone alert sheet (MobileAlertSheet: price or % move, once or every time, expiry), the
//      same sheet the phone chart and the stock page open. Saving there revalidates every `/api/watchlist-alerts*`
//      key, so the new alert lands in this list with no extra wiring, and the sheet gives the success haptic.
// Every piece is lazy: nothing loads until the member presses the button (the /alerts chunk does not grow by them).
import { lazy, Suspense, useCallback, useRef, useState } from 'react'
import { useIsTouch } from '../hooks/useBreakpoint'
import styles from './AlertsCenter.module.css'

const MobileSymbolSheet = lazy(() => import('./charts/mobile/MobileSymbolSheet'))
const MobileAlertSheet = lazy(() => import('./charts/mobile/MobileAlertSheet'))
const SymbolSearch = lazy(() => import('../components/chart/SymbolSearch'))

export const NEW_ALERT_LABEL = 'New alert'
const PICK_ARIA = 'New alert: pick a symbol'

/** A typed or picked symbol, as the alert sheet and the server read it ("nvda " -> "NVDA"); null when blank. */
export function alertSymbol(s) {
  const S = String(s ?? '').trim().toUpperCase()
  return S || null
}

export default function NewAlertDoor({ className = '' }) {
  // Read when the member presses (and re-read on a width change): a touch screen gets the phone search sheet.
  const touch = useIsTouch()
  const [picking, setPicking] = useState(false)  // touch: the symbol sheet is open
  const [desk, setDesk] = useState(false)        // desktop: the ticker dropdown has been mounted (and opened once)
  const [sym, setSym] = useState(null)           // the symbol whose alert sheet is open
  const opened = useRef(false)

  const pick = useCallback((s) => {
    setPicking(false)
    const S = alertSymbol(s)
    if (S) setSym(S)
  }, [])
  // The dropdown opens the moment it mounts, so one press both loads it and opens it.
  const openOnMount = useCallback((h) => {
    if (h && !opened.current) { opened.current = true; h.openWith('') }
  }, [])

  const button = (
    <button type="button" className={`${styles.newAlert} ${className}`} data-new-alert=""
      aria-label={PICK_ARIA} aria-haspopup="dialog"
      onClick={() => (touch ? setPicking(true) : setDesk(true))}>
      <span aria-hidden="true">+</span> {NEW_ALERT_LABEL}
    </button>
  )

  return (
    <>
      {desk && !touch ? (
        <Suspense fallback={button}>
          <span className={styles.newAlertSearch} data-new-alert-search="">
            <SymbolSearch ref={openOnMount} sym="" displayLabel={`+ ${NEW_ALERT_LABEL}`} ariaLabel={PICK_ARIA}
              onSymbolChange={pick} />
          </span>
        </Suspense>
      ) : button}
      {picking && (
        <Suspense fallback={null}>
          <MobileSymbolSheet open onClose={() => setPicking(false)} onPick={pick} />
        </Suspense>
      )}
      {sym && (
        <Suspense fallback={null}>
          <MobileAlertSheet open sym={sym} onClose={() => setSym(null)} />
        </Suspense>
      )}
    </>
  )
}
