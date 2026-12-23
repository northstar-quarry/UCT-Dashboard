import { useEffect, useRef, Suspense } from 'react'
import { useLocation } from 'react-router-dom'
import useMediaQuery from '../../hooks/useMediaQuery'
import { MQ } from '../../styles/breakpoints'
import { DoorBody, DoorBoundary } from '../lazyDoor'
import Sheet from './Sheet'
import { useTickerHub } from './TickerHubContext'
import { hubDoor, preloadWhenIdle } from './tickerHubDoor'
import styles from './TickerHubSheet.module.css'

// Outer gate: only mount the body (and its data hooks) when a ticker is open,
// so live-price polling / flag state don't run app-wide while the hub is closed.
export default function TickerHubSheet() {
  const { sym, closeTicker } = useTickerHub()
  useEffect(preloadWhenIdle, [])
  if (!sym) return null
  return <TickerHubPanel sym={sym} onClose={closeTicker} />
}

function TickerHubPanel({ sym, onClose }) {
  // The iPad two-pane (lane R2): in a landscape tablet window the stock page docks on the right, beside the page that
  // opened it (Alerts, a list), instead of covering it; another row opens another stock in the same panel. Read in JS
  // because it decides modal vs modeless, and it follows the window: rotate, or resize a Split View, and the same
  // open page moves between the panel and the sheet with nothing reloaded.
  const docked = useMediaQuery(MQ.dockPane)
  // Docked, the page beside it stays live, so the member can leave it: a different page closes the panel (a sheet
  // covers the page, so it never sees this).
  const { pathname } = useLocation()
  const openedOn = useRef(pathname)
  useEffect(() => {
    if (docked && pathname !== openedOn.current) onClose()
  }, [docked, pathname, onClose])

  return (
    // `labelledByTitle`: the dialog is NAMED by its visible ticker heading (axe
    // aria-dialog-name; VoiceOver said only "dialog"). One value, not a copy.
    // `className`: the panel opens at its FULL height (TickerHubSheet.module.css `.panel`), so
    // content that lands late -- the "Why it's moving" tweets, or nothing at all -- fills or leaves
    // space inside it and never moves the sheet. Rail: `mobile/TickerHubSheet.stableHeight.test.jsx`.
    <Sheet open onClose={onClose} variant={docked ? 'docked' : 'bottom-sheet'} title={sym} labelledByTitle
      className={docked ? styles.panelDocked : styles.panel}>
      <DoorBoundary door={hubDoor} fallback={(retry) => (
        <div className={styles.body} role="status">
          <div className={styles.chartLoading}>
            <span>{sym} did not load. <button type="button" className={styles.alertSet} onClick={retry}>Try again</button></span>
          </div>
        </div>
      )}>
        <Suspense fallback={<div className={styles.body}><div className={styles.chartLoading}>Loading…</div></div>}>
          <DoorBody door={hubDoor} sym={sym} onClose={onClose} />
        </Suspense>
      </DoorBoundary>
    </Sheet>
  )
}
