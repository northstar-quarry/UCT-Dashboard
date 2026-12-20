import { useMemo } from 'react'
import usePreferences from '../../../hooks/usePreferences'
import useChartSurfaceSettings from './useChartSurfaceSettings'
import { paneLookProps } from './paneLook'

// (a keyed reader: renders again only when this key changes)
const LOOK_KEYS = ['charts_vol_pane_pct']

// ⭐⭐ "MY CHART" FOR A BARE <StockChart> (owner 2026-12-19: every chart location carries the settings,
// indicators and look the member has on the main chart widget).
//
// A surface that mounts StockChart directly (a card, a panel, a popover: no ChartPane shell) used to pass
// no settings at all, so it drew the `chart_settings` SEED: none of the main chart's indicators, colours or
// edits, and none of the pane look. This hands it the same three things ChartPane gives every pane:
//   look              paneLookProps (candles, canvas, watermark, legend, volume pane) — spread FIRST, so a
//                     host's own props after it still win where the surface genuinely differs
//   settingsOverride  the main /charts chart's raw settings blob (null ⇒ the seed already is the chart)
//   onSettingsPersist the own-chart write: an edit here is the main chart's edit (mainChartWriter.js)
// Pass the two settings props BY NAME on the element (settingsScope.rail.test.js reads them there).
// And pass viewLockKey={null} by name: a bare surface keeps no view lock, and the persistence census cannot
// see through the `look` spread to learn that (persistenceManifest.test.js), as GridChartCell does.
export default function useOwnChartLook() {
  const { cs, theme, ownChartSource, write } = useChartSurfaceSettings()
  const { prefs } = usePreferences(true, { keys: LOOK_KEYS })
  const volPct = prefs.charts_vol_pane_pct
  const look = useMemo(
    () => paneLookProps({ cs, theme, prefs: { charts_vol_pane_pct: volPct } }),
    [cs, theme, volPct],
  )
  return { look, settingsOverride: ownChartSource, onSettingsPersist: write }
}
