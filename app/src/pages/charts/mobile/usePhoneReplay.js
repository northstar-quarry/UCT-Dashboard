/* Bar replay on the phone chart (top-tier audit ROUND-3 #7, lane CH).
 *
 * WHY IT WAS OFF: a UI fit, not the engine. The phone shell (Wave 8, 2026-09-01) hides the desktop ChartToolbar, and
 * the Replay button lived there; and the replay step bar's controls (`replayControls`) were built only by the desktop
 * ChartWidget, which the phone shell does not mount (it mounts ChartPane). So StockChart never drew the step bar on a
 * phone, and its Agent door said "not on the phone chart". The replay itself (the workspace's one shared cutoff, the
 * date-anchored fetch, the step and play logic, ReplayStepBar) is the same machinery on every surface.
 *
 * This hook builds the SAME props ChartWidget hands StockChart for a replay (pages/charts/widgets/ChartWidget.jsx, the
 * `replayCutoff` / `replayViewCutoff` / `replayControls` / `liveUpdates` block), from the same workspace doors, for the
 * phone shell's one chart. ⛔ Keep the two in step: a prop added there for replay belongs here too.
 */
import { useEffect, useMemo, useRef } from 'react'
import { useWorkspace } from '../WorkspaceContext'

/** The StockChart props a replay needs on the phone chart, plus `start(iso)` for the More sheet's door. */
export default function usePhoneReplay(chartId) {
  const ws = useWorkspace()
  const {
    replayCutoff = null, replayLoadCutoff = null, replayPlayId = null, replaySpeed = 1,
    stepReplayTo, setReplayPlayId, setReplaySpeed, exitReplay, startReplayAt,
  } = ws || {}
  const replayOn = !!replayCutoff
  const replayLoad = replayCutoff ? (replayLoadCutoff || replayCutoff) : null
  const idRef = useRef(chartId)
  idRef.current = chartId
  const controls = useMemo(() => (stepReplayTo ? {
    active: replayOn,
    playing: replayPlayId != null,
    driving: replayPlayId != null && replayPlayId === idRef.current,
    speed: replaySpeed ?? 1,
    step: stepReplayTo,
    play: (on) => setReplayPlayId?.(on ? idRef.current : null),
    setSpeed: (s) => setReplaySpeed?.(s),
    exit: () => exitReplay?.(),
    start: (iso) => startReplayAt?.(iso),
  } : null), [stepReplayTo, replayOn, replayPlayId, replaySpeed, setReplayPlayId, setReplaySpeed, exitReplay, startReplayAt])
  // the chart that drove playback goes away (the shell unmounts): stop it, no ⏸ left with nothing playing
  const playRef = useRef(replayPlayId)
  playRef.current = replayPlayId
  useEffect(() => () => {
    if (playRef.current != null && playRef.current === idRef.current) setReplayPlayId?.(null)
  }, [setReplayPlayId])

  const props = useMemo(() => (controls ? {
    replayCutoff: replayLoad || null,
    replayViewCutoff: replayCutoff || null,
    replayControls: controls,
    // replay is static history: no live stream, no per-tick re-render (ChartWidget's own reason). Only while a replay
    // runs: an `undefined` here would override whatever the pane itself passes.
    ...(replayCutoff ? { liveUpdates: false } : {}),
  } : null), [controls, replayLoad, replayCutoff])

  return { props, active: replayOn, cutoff: replayCutoff, start: startReplayAt || null, exit: exitReplay || null }
}
