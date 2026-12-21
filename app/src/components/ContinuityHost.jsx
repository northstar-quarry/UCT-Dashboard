// The app-wide continuity pieces, ONE lazy chunk off first paint (Layout): the `?hub=SYM` door (X7, opens the ticker
// hub over any page) and the place recorder (Lane Y4, "Pick up where you left off" on the member's other devices).
// One host, not two lazy imports, because every lazy import in Layout is paid on the Notebook's first-open byte budget
// (tools/notebook_perf_budgets.py; 2026-12-20 the second one was +232 B over). Renders nothing of its own.
import TickerHubUrlDoor from './mobile/TickerHubUrlDoor'
import PlaceRecorder from './PlaceRecorder'

export default function ContinuityHost() {
  return (
    <>
      <TickerHubUrlDoor />
      <PlaceRecorder />
    </>
  )
}
