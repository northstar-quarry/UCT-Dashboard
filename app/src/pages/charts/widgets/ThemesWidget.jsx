import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import ThemeTrackerPage from '../../ThemeTrackerPage'
import { ChartsSymContext } from '../ChartsSymContext'
import { useWorkspace, useOwnLinkedSym } from '../WorkspaceContext'
import useGroupRowPress from '../useGroupRowPress'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { KIND, channelFor, listRefCtx, usePublish } from '../../../lib/context/contextChannels'
import useListSubscribeEnabled from '../useListSubscribeEnabled'

export default function ThemesWidget({ color, opts, onOptsChange }) {
  const { setGroupSym, groupTfs, activeWatchlistRef } = useWorkspace()
  // (2026-12-01, the owner's board) the group's symbol AFTER the charts paint (WorkspaceContext.useLinkedSym): this widget
  // re-renders and refetches behind the charts' frame, never inside the press's task
  // (2026-12-01) its OWN publishes (the tracker's arrow scan) are its symbol at once (useOwnLinkedSym): a lagged one
  // reverted the tracker's selection a paint later and its next arrow stepped from the old row
  const [linkedSym, publishSym] = useOwnLinkedSym(color, setGroupSym)
  const listSubscribeEnabled = useListSubscribeEnabled()
  // Scoped context: routes the wrapped ThemeTrackerPage's useChartsSym calls
  // into THIS widget's color group, not Group A. `tf` is the timeframe the
  // chart in this group is showing — the tracker's own chart panel is hidden
  // when embedded, so this is the only way it can warm the right cache key.
  const scopedSymContext = useMemo(() => ({
    sym: linkedSym,
    setSym: publishSym,
    tf: groupTfs?.[color],
  }), [linkedSym, groupTfs, color, publishSym])

  // (2026-12-28) a row the mouse rests on or presses is named to this colour's charts before the click, as a watchlist's row is
  const rowPress = useGroupRowPress(color, linkedSym)

  // Share the SAME active-nav ref the Watchlist widgets use, so clicking into a
  // theme tracker locks arrow-key scanning here (and out of the watchlist) — and
  // vice versa. Stable per-widget key.
  const widgetIdRef = useRef(null)
  if (!widgetIdRef.current) widgetIdRef.current = `th${Math.random().toString(36).slice(2, 9)}`

  // COV-10 follow-up — publish the OPEN taxonomy theme on this colour group's `list-ref`
  // channel, so a same-group Watchlist widget can TRACK or FREEZE its holdings (resolved
  // server-side through theme_db, owner + engine overlay). Publish-only. Dark behind the
  // board's `listSubscribeEnabled`: off => the tracker gets no callback and nothing is
  // published, exactly the pre-COV-10 widget. No open theme (or a custom one) => clear.
  const pubId = useId()
  const listSubOn = listSubscribeEnabled === true
  const themeChannel = listSubOn && color ? channelFor(KIND.LIST_REF, color) : null
  const { publish, clear } = usePublish(themeChannel, `ThemesWidget#${pubId}`)
  const [openTheme, setOpenTheme] = useState(null)
  const onOpenThemeChange = useCallback((t) => setOpenTheme(t), [])
  useEffect(() => {
    if (!themeChannel) return
    if (openTheme?.id) publish(listRefCtx({ source: 'theme', value: openTheme.id, label: openTheme.name || openTheme.id }))
    else clear()
  }, [themeChannel, openTheme, publish, clear])
  useEffect(() => () => { clear() }, [clear])

  return (
    <ChartsSymContext.Provider value={scopedSymContext}>
      <ThemeTrackerPage embedded activeRef={activeWatchlistRef} widgetKey={widgetIdRef.current}
        opts={opts} onOptsChange={onOptsChange} rowPress={listPressOn('themes') ? rowPress : null}
        onOpenThemeChange={listSubOn ? onOpenThemeChange : null} />
    </ChartsSymContext.Provider>
  )
}
