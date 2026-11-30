// app/src/components/chart/proof/variantsDoor.jsx
//
// ⭐ G8 — the variants panel, loaded only where it is shown (the chart legend's About page, the Create Indicator
// dock), so the chart chunk pays for neither the panel nor the headless compute until a member opens it.
import { lazy, Suspense } from 'react'

const VariantsPanel = lazy(() => import('./VariantsPanel'))

/** The G8 panel, lazily. Nothing without a definition or a draft. */
export function LazyVariants(props) {
  if (!props.def && !(props.state && props.state.working)) return null
  return (
    <Suspense fallback={null}>
      <VariantsPanel {...props} />
    </Suspense>
  )
}
