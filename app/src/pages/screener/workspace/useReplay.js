// Replay on a Screener board, as on /charts: one day every chart of the board stops at (replayStepper.js).
// It is started from Tools or from a list on a past day, and moved by the charts' own step bar.
import { useCallback, useMemo, useState } from 'react'
import { NO_REPLAY, replayStartedAt, replayStepped } from '../../../components/chart/replayStepper'
import { useReloadHold } from '../../../lib/useReloadHold'

/** `values` go into the board's WorkspaceContext, where the charts read them. `asking`: the dialog is open. */
export default function useReplay(open) {
  const [at, setAt] = useState(NO_REPLAY)
  useReloadHold(!!at.cutoff, 'a bar replay') // its day is kept nowhere else (lib/quietReload.js)
  const [playId, setPlayId] = useState(null) // the chart whose play button was pressed
  const [speed, setSpeed] = useState(1)
  const [asking, setAsking] = useState(false)
  const [picking, setPicking] = useState(false) // the day is being chosen on a chart
  const [mark, setMark] = useState(null) // { day, style }: the gold mark a period sort leaves on its first day
  const start = useCallback(day => { setAt(replayStartedAt(day || null)); setPlayId(null); setAsking(false); setPicking(false) }, [])
  const exit = useCallback(() => { start(null); setMark(null) }, [start])
  const values = useMemo(() => ({
    replayCutoff: at.cutoff, replayLoadCutoff: at.load, replayOrigin: at.origin, replayPlayId: playId, replaySpeed: speed,
    startReplayAt: start, exitReplay: exit, openReplay: open, startMarker: mark?.day ?? null, startMarkerStyle: mark?.style ?? 'line',
    stepReplayTo: (day, load = null) => { if (day) setAt(r => replayStepped(r, day, load)) },
    setReplayPlayId: setPlayId, setReplaySpeed: setSpeed,
    replayArmPick: picking,
    onReplayCutoffPicked: day => { start(day); setAsking(true) },
    onReplayPickCancel: () => { setPicking(false); setAsking(true) },
  }), [at, playId, speed, picking, start, exit, open, mark])
  return { cutoff: at.cutoff, start, exit, setMark, asking, setAsking, pick: () => { setAsking(false); setPicking(true) }, noPick: () => setPicking(false), values }
}
