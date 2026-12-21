// The report sheet, loaded only when a member presses Report (App Store lane I4, phone bytes budget).
//
// ReportSheet (iOS PR-5, #5497) was a static import of Floor2, ChatView and ThreadView, so its form controls rode in
// the /community route's first download on every visit: the phone budget measured /community at 23,836 B gz against
// a 21,023 B line (docs/test-data/phone-perf-budgets.json). A report is rare; the sheet now arrives on the press.
// Same props as ReportSheet; nothing renders while it is closed.
import { lazy, Suspense } from 'react'

const ReportSheet = lazy(() => import('./ReportSheet'))

export default function LazyReportSheet(props) {
  if (!props.open) return null
  return (
    <Suspense fallback={null}>
      <ReportSheet {...props} />
    </Suspense>
  )
}
