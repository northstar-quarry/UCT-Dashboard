// The gallery of chart themes (ChartThemesModal.jsx), fetched when it is first opened: 30-odd pictures no page needs in its first load.
import { Suspense } from 'react'
import lazy from '../../utils/lazyWithRetry'

const Gallery = lazy(() => import('./ChartThemesModal'))
export default function ChartThemesDoor({ open, ...props }) {
  return open ? <Suspense fallback={null}><Gallery open {...props} /></Suspense> : null
}
