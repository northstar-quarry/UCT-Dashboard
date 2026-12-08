// A widget whose list settings live inside its results (Scanner) shows them in the Widget settings window
// even while no list is open: this renders the same Watchlist look panel, ONLY when docked into the window.
import { useCallback, useMemo } from 'react'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import WatchlistSettingsPanel from '../../watchlist/WatchlistSettingsPanel'
import { WATCHLIST_DEFAULTS, mergeWatchlistSettings, watchlistDefaultsForTheme } from '../../watchlist/watchlistSettings'
import { useDockSlot, useDockedSettingsState } from './widgetDock'

export default function DockedWatchlistLook({ settingsOverride, onSettingsPersist }) {
  const slot = useDockSlot()
  const [, setOpen] = useDockedSettingsState()
  const placedTheme = usePlacedTheme()
  const s = useMemo(() => mergeWatchlistSettings(settingsOverride ?? watchlistDefaultsForTheme(placedTheme)), [settingsOverride, placedTheme])
  const patch = useCallback((p) => onSettingsPersist?.({ ...s, ...p }), [s, onSettingsPersist])
  const reset = useCallback(() => onSettingsPersist?.({ ...WATCHLIST_DEFAULTS }), [onSettingsPersist])
  if (!slot || !onSettingsPersist) return null
  return <WatchlistSettingsPanel settings={s} onChange={patch} onReset={reset} onClose={() => setOpen(false)} />
}
