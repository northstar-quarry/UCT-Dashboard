// app/src/components/chart/proof/findMoreDoor.jsx
//
// G15 - "find more like this", loaded only where it is shown (the chart legend's About page, the Builder), so the
// chart chunk does not pay for the panel until a member opens one. Nothing for anything but a saved indicator.
import { lazy, Suspense } from 'react'

const FindMoreLikeThis = lazy(() => import('./FindMoreLikeThis'))

const DEF_ID = /^u_[0-9a-f]{12}$/

/** The G15 panel, lazily. Nothing for a house or built-in indicator. */
export function LazyFindMore(props) {
  if (!DEF_ID.test(String(props.defId || ''))) return null
  return (
    <Suspense fallback={null}>
      <FindMoreLikeThis {...props} />
    </Suspense>
  )
}
