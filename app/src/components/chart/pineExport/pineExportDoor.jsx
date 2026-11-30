// app/src/components/chart/pineExport/pineExportDoor.jsx
//
// ⭐ G13 — the Export to Pine panel, loaded only where it is shown (the chart legend's About page, the Builder), so the
// chart chunk pays for neither the panel nor the translator until a member opens it.
import { lazy, Suspense } from 'react'

const PineExport = lazy(() => import('./PineExportPanel'))

/** The G13 panel, lazily. Nothing without a formula definition. */
export function LazyPineExport(props) {
  const kind = props.def && props.def.compute && props.def.compute.kind
  if (kind !== 'ast') return null
  return (
    <Suspense fallback={null}>
      <PineExport {...props} />
    </Suspense>
  )
}
