// A floating list window: the board's own Watchlist frame (WidgetHost, UCT frame) over the canvas, for the lists a chart
// opens (View Holdings, Custom-Period Sort). It is linked to the chart it was opened on and wears that chart's look, and
// both follow the chart until the member changes them here.
//
// ⭐ POLICY A (owner ruling 2026-11-02): this window owns no persisted store, so a ⚙ edit made in it lasts for the window
// and never reaches the member's global watchlist_settings.
import { useCallback, useId, useMemo, useState } from 'react'
import usePreferences, { parsePref } from '../../hooks/usePreferences'
import { WATCHLIST_SETTINGS_KEY } from '../watchlist/watchlistSettings'
import { mapThemeToWidgetSettings } from '../../components/chart/chartThemes'
import { editsOwnLook, pickLook } from './matchChartLook'
import { widgetOwnChrome } from './widgetChrome'
import { useWorkspace } from './WorkspaceContext'
import FloatingWidgetPanel from './FloatingWidgetPanel'
import WidgetHost from './WidgetHost'

const PREF_KEYS = [WATCHLIST_SETTINGS_KEY]
const NONE = Object.freeze({})
const isKey = (group) => typeof group === 'string' && group.startsWith('N:')

/** Centred over the chart (else the window), kept fully on screen. */
function windowSpot(rect, w, h, vw = window.innerWidth, vh = window.innerHeight) {
  const cx = rect?.width ? rect.left + rect.width / 2 : vw / 2
  const cy = rect?.height ? rect.top + rect.height / 2 : vh / 2
  const at = (c, size, room) => Math.round(Math.max(8, Math.min(c - size / 2, room - size - 8)))
  return { x: at(cx, w, vw), y: at(cy, h, vh) }
}

/**
 * `link`: the chart's { group, look, rect } (chartLink.js), or null. `group` is a colour, or a not-linked chart's own
 * `N:…` key, which links this window to that one chart. `type` / `opts`: the widget shown.
 */
export default function FloatingListWindow({ type, opts = NONE, link = null, width, height, offset = 0, onClose, onDock, floatTabTargets, onFloatToTab }) {
  const id = `float-list-${useId()}`
  const { chartsTheme } = useWorkspace() || {}
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })
  const templateRaw = prefs?.[WATCHLIST_SETTINGS_KEY]
  const look = link?.look || null
  const seed = useMemo(() => {
    const template = parsePref(templateRaw, null)
    return look ? mapThemeToWidgetSettings(template || {}, look, type) : template
  }, [templateRaw, look, type])

  const [own, setOwn] = useState(NONE)           // { settings, ownLook }: this window's own edits
  const [picked, setPicked] = useState(null)     // the colour the member put on the dot here
  const group = link?.group || 'A'
  const color = picked ?? (isKey(group) ? 'N' : group)
  const linkKey = picked == null && isKey(group) ? group : null

  const settings = useMemo(
    () => (!own.settings ? seed : (own.ownLook || !seed ? own.settings : { ...own.settings, ...pickLook(seed) })),
    [own, seed],
  )
  const widget = useMemo(() => ({
    id, type, color, opts: { ...opts, ...(settings ? { settings } : {}), ...(own.ownLook ? { ownLook: true } : {}) },
  }), [id, type, color, opts, settings, own.ownLook])
  const chrome = useMemo(() => widgetOwnChrome(widget, chartsTheme), [widget, chartsTheme])

  const onOptsChange = useCallback((next) => {
    if (!next?.settings) { setOwn(NONE); return }
    // `ownLook` false is only ever sent by the ⚙ panel's "Match the chart" box
    const ownLook = next.ownLook === false ? false : !!(next.ownLook || editsOwnLook(settings, next.settings))
    setOwn({ settings: next.settings, ownLook })
  }, [settings])

  // Docked, or moved into another widget's tabs, it keeps the look and the settings it has here.
  const kept = () => ({ ...(settings ? { settings } : {}), ...(own.ownLook ? { ownLook: true } : {}) })

  const [spot] = useState(() => windowSpot(link?.rect?.(), width, height))
  return (
    <FloatingWidgetPanel uct initialW={width} initialH={height} initialX={spot.x + offset} initialY={spot.y + offset}>
      {({ onDragPointerDown }) => (
        <WidgetHost
          widget={widget}
          floating
          uctFrame
          noTabs
          preview   // not a board widget: its ⚙ opens beside it, never in the board's Widget settings window
          linkKey={linkKey}
          ownChrome={chrome}
          onHeaderDragStart={onDragPointerDown}
          onRemove={onClose}
          onColorChange={setPicked}
          onOptsChange={onOptsChange}
          onDock={onDock ? () => onDock(color === 'N' ? null : color, kept()) : undefined}
          floatTabTargets={floatTabTargets}
          onFloatToTab={onFloatToTab ? (target) => onFloatToTab(target, kept()) : undefined}
        />
      )}
    </FloatingWidgetPanel>
  )
}
