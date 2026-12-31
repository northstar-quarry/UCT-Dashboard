// Chart Settings → "Create from picture". The window (and the template builder behind it) loads on the first press, so no
// chart's first load carries it.
import { Suspense } from 'react'
import lazy from '../../../utils/lazyWithRetry'

const Window = lazy(() => import('./ChartFromPicture'))
export default function ChartFromPictureDoor({ open, ...props }) {
  return open ? <Suspense fallback={null}><Window {...props} /></Suspense> : null
}
