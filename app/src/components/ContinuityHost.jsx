// The app-wide continuity pieces, ONE lazy chunk off first paint (Layout): the `?hub=SYM` door (X7, opens the ticker
// hub over any page) and the place recorder (Lane Y4, "Pick up where you left off" on the member's other devices).
// One host, not two lazy imports, because every lazy import in Layout is paid on the Notebook's first-open byte budget
// (tools/notebook_perf_budgets.py; 2026-12-20 the second one was +232 B over). The recorder is loaded from HERE, so the
// chunks it needs (lib/places, shared with Charts, Today and Settings) are listed in this chunk, not in the first-open
// one (that list alone was +15 B over).
// Lane SH (uct-ios bridge v13): the system-search indexer (the member's stocks in Spotlight / launcher shortcuts) is
// loaded from here too, only inside an app that declares `system-search`, for the same first-open reason.
import { lazy, Suspense } from 'react'
import TickerHubUrlDoor from './mobile/TickerHubUrlDoor'
import { hasNativeCapability } from '../lib/nativeBridge'

const PlaceRecorder = lazy(() => import('./PlaceRecorder'))
const SystemSearchIndexer = lazy(() => import('./mobile/SystemSearchIndexer').catch(() => ({ default: () => null })))

export default function ContinuityHost() {
  return (
    <>
      <TickerHubUrlDoor />
      <Suspense fallback={null}><PlaceRecorder /></Suspense>
      {hasNativeCapability('system-search') && <Suspense fallback={null}><SystemSearchIndexer /></Suspense>}
    </>
  )
}
