import { lazy, Suspense } from 'react'

// ── RowsAhead — a list whose rows open a page with a chart on it: put it inside the element that holds the rows ──
//
// ⭐ (2026-12-28, the chart-speed sprint) It draws nothing. `on`: it loads the ears (./rowsAheadEars.jsx), which ask for a rested row's days and for the
// chart's code. A row says what its click opens: data-opens-chart="AMD".
// ⛔ THIS FILE IS IN THE LIST'S FIRST LOAD AND STAYS THIS SMALL: everything else comes after it, and only where the switch is on.
// (ears that cannot be loaded are no ears: never the page's error screen)
const Ears = lazy(() => import('./rowsAheadEars').catch(() => ({ default: () => null })))
export default function RowsAhead({ name, on }) {
  return on ? <Suspense fallback={null}><Ears name={name} /></Suspense> : null
}
