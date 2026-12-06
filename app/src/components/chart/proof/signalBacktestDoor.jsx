// app/src/components/chart/proof/signalBacktestDoor.jsx
//
// ⭐ G7 — the backtest panel, loaded only where it is shown (the chart legend's About page, the Builder), so the
// chart chunk pays for neither the panel nor the headless compute until a member opens it.
import { lazy, Suspense } from 'react'

/** ⭐ coverage C (2026-12-06, audit item 6) — a member ask for a backtest ("backtest the 20/50 cross", "back-test it"):
 *  the Builder opens the backtest card at once for it, instead of leaving it closed until pressed. */
export const BACKTEST_ASK = /\bback-?test/i

const SignalBacktest = lazy(() => import('./SignalBacktest'))
// G15 - "find more like this" (`FindMoreLikeThis.jsx`), lazily, in this same door (one module fewer on first open).
const FindMoreLikeThis = lazy(() => import('./FindMoreLikeThis'))

/** The G7 panel, lazily. Nothing without a definition. */
export function LazySignalBacktest(props) {
  if (!props.def) return null
  return (
    <Suspense fallback={null}>
      <SignalBacktest {...props} />
    </Suspense>
  )
}

/** The G15 panel, lazily. Nothing for a house or built-in indicator (only a saved one's `u_<12 hex>` id). */
export function LazyFindMore({ defId }) {
  if (!/^u_[0-9a-f]{12}$/.test(String(defId || ''))) return null
  return (
    <Suspense fallback={null}>
      <FindMoreLikeThis defId={defId} />
    </Suspense>
  )
}
