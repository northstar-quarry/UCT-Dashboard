// app/src/components/mobile/TickerHubDoor.jsx -- the ticker hub's stand-in on the app shell.
//
// (2026-12-26, first-open bytes) TickerHubSheet and what only it brings (TickerActions, the alert, filing-watch, tag and
// tweet hooks) sat in the entry chunk, which every page fetches first, the Notebook included, though the sheet draws
// nothing until a ticker is opened. The Notebook's first-open budget was over and refused every production release that
// touched app/src. Here the sheet is its own chunk, loaded once the page is idle, or at once when a ticker is opened:
//   * a ticker opened before it has landed is held by the hub's own context, so the sheet opens when it lands;
//   * a failed load never reloads the page (lazyDoor): the hub is closed and the next press loads again.
import { Suspense, useEffect } from 'react'
import { lazyDoor, DoorBody, DoorBoundary } from '../lazyDoor'
import { useTickerHub } from './TickerHubContext'

const IDLE_FALLBACK_MS = 1500
const tickerHubDoor = lazyDoor(() => import('./TickerHubSheet'))
const warm = () => { tickerHubDoor.preload().catch(() => { /* the next press asks again */ }) }

function NotLoaded({ onGone }) {
  useEffect(() => { tickerHubDoor.reset(); onGone() }, [onGone])
  return null
}

export default function TickerHubDoor() {
  const { sym, closeTicker } = useTickerHub()
  useEffect(() => {
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(warm, { timeout: IDLE_FALLBACK_MS })
      return () => window.cancelIdleCallback?.(id)
    }
    const id = setTimeout(warm, IDLE_FALLBACK_MS)
    return () => clearTimeout(id)
  }, [])
  if (!sym) return null
  return (
    <DoorBoundary door={tickerHubDoor} fallback={() => <NotLoaded onGone={closeTicker} />}>
      <Suspense fallback={null}><DoorBody door={tickerHubDoor} /></Suspense>
    </DoorBoundary>
  )
}
