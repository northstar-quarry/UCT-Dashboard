import { useCallback, useRef } from 'react'
import useChartSurfaceSettings from './useChartSurfaceSettings'

// ⭐⭐ A HOSTED /charts CHART WIDGET THAT IS "MY CHART" (owner 2026-12-19: every chart location carries
// the settings and indicators the member has on the main chart widget, always in sync).
//
// The screener and the breadth drill host the REAL ChartWidget outside /charts and persist its opts in
// their own pref. Until 12-19 they COPIED the main chart's settings into those opts once (the first
// visit) and the copy then drifted. This is the one rule both now follow:
//   draw  : the widget's main-tab `opts.settings` is the main /charts chart's, live (null ⇒ the
//           chart_settings seed, exactly what the main chart draws then);
//   write : a changed main-tab settings blob is written to the MAIN chart (mainChartWriter.js via the
//           own-chart write), and the host stores only the rest of the opts.
// Extra chart tabs (`opts.chartTabs[i].settings`) stay the host's own: a tab is a deliberate second look.
//
// Returns { mainSettings, withMain(widget), splitOpts(opts) }. `splitOpts` is identity-stable.
export default function useFollowMainChart() {
  const { ownChartSource, write } = useChartSurfaceSettings()
  const mainSettings = ownChartSource || null
  const mainRef = useRef(mainSettings)
  mainRef.current = mainSettings

  /** The widget as drawn: its own opts, the main chart's settings. */
  const withMain = useCallback(
    (widget) => (widget ? { ...widget, opts: { ...(widget.opts || {}), settings: mainSettings } } : widget),
    [mainSettings],
  )

  /** An opts write from the widget → the host's share (no main-tab settings). A settings blob that is
   *  not the one handed down is the member's edit: it goes to the main chart. Compared by identity, so
   *  a write that only moved the timeframe never re-writes the main chart. */
  const splitOpts = useCallback((opts) => {
    const { settings, ...own } = opts || {}
    if (settings && settings !== mainRef.current) write(settings)
    return own
  }, [write])

  return { mainSettings, withMain, splitOpts }
}
