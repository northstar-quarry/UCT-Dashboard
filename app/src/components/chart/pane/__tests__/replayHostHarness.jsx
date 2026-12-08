// TEST HARNESS (not shipped by any page): the real ChartPane + StockChart inside a stand-in for ChartsWorkspace's date
// replay — the same three days (replayStepper NO_REPLAY / replayStartedAt / replayStepped), playback driven by this one
// chart, and the props ChartWidget hands StockChart (replayCutoff = the load day, replayViewCutoff = the shown day,
// replayControls, onOpenReplay). Used by ChartPane.replayDoor.test.jsx and agent/agentChartReplayPlan.test.jsx.
import { forwardRef, useCallback, useEffect, useMemo, useState } from 'react'
import ChartPane from '../ChartPane'
import { NO_REPLAY, replayStartedAt, replayStepped } from '../../replayStepper'

export const ReplayHost = forwardRef(function ReplayHost({ sym = 'AAPL', tf = 'D', stockChartProps = {}, onOpenReplay = null, onState = null }, ref) {
  const [replay, setReplay] = useState(NO_REPLAY)
  const [playId, setPlayId] = useState(null)
  const [speed, setSpeed] = useState(1)
  const start = useCallback((iso) => { setReplay(replayStartedAt(iso || null)); setPlayId(null) }, [])
  const step = useCallback((view, load = null) => setReplay((r) => replayStepped(r, view, load)), [])
  const on = !!replay.cutoff
  const controls = useMemo(() => ({
    active: on, playing: playId != null, driving: playId === 'me', speed, step,
    play: (p) => setPlayId(p ? 'me' : null), setSpeed, exit: () => start(null), start,
  }), [on, playId, speed, step, start])
  useEffect(() => { onState?.({ replay, playId, speed }) }, [onState, replay, playId, speed])
  return (
    <ChartPane ref={ref} sym={sym} tf={tf} onTfChange={() => {}}
      stockChartProps={{
        ...stockChartProps,
        replayCutoff: replay.load, replayViewCutoff: replay.cutoff, replayControls: controls, onOpenReplay,
        liveUpdates: on ? false : undefined,
      }} />
  )
})
