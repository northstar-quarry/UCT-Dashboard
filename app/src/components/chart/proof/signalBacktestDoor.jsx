// app/src/components/chart/proof/signalBacktestDoor.jsx
//
// ⭐ G7 — the backtest panel, loaded only where it is shown (the chart legend's About page, the Builder), so the
// chart chunk pays for neither the panel nor the headless compute until a member opens it.
import { lazy, Suspense } from 'react'

const SignalBacktest = lazy(() => import('./SignalBacktest'))

/** The G7 panel, lazily. Nothing without a definition. */
export function LazySignalBacktest(props) {
  if (!props.def) return null
  return (
    <Suspense fallback={null}>
      <SignalBacktest {...props} />
    </Suspense>
  )
}
