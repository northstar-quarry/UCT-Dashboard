// The gallery of chart themes (ChartThemesModal.jsx): 30-odd pictures no page needs in its first load. It is fetched when the window
// it opens from is drawn, so the press finds it there; a press that comes sooner waits for it.
import { Suspense, useEffect } from 'react'
import lazy from '../../utils/lazyWithRetry'

const Gallery = lazy(() => import('./ChartThemesModal'))
export default function ChartThemesDoor({ open, ...props }) {
  useEffect(() => { Gallery.load().catch(() => {}) }, [])
  return open ? <Suspense fallback={null}><Gallery open {...props} /></Suspense> : null
}
