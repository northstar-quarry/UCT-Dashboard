// The Settings door for DisplayCard (top-tier audit round 2, Lane A): a lazy chunk, so the Settings page and the
// /settings phone route budget carry only this import.
import { lazy, Suspense } from 'react'

const DisplayCard = lazy(() => import('./DisplayCard'))

export default function DisplayCardLazy() {
  return <Suspense fallback={null}><DisplayCard /></Suspense>
}
