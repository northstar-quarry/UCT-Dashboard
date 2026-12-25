// A list on a past day: the Charts scanner's own view of it (charts/widgets/HistoryScanResults.jsx): what the
// screen found at that close, each value as of that day, and what the stocks did after. It sits in a Results
// widget, which has the title row, the gear and the colours: the list's own go nowhere (`UNSEEN`), and it is
// handed the widget's colours in its own words.
import { useContext, useEffect, useMemo } from 'react'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { UctHeaderSlotContext } from '../../charts/uctHeaderSlot'
import { WidgetIdContext } from '../../charts/density/widgetDock'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import HistoryScanResults from '../../charts/widgets/HistoryScanResults'
import { watchlistDefaultsForTheme } from '../../watchlist/watchlistSettings'
import css from './Widgets.module.css'

const unseen = document.createElement('div')
const UNSEEN = { row: unseen, controls: unseen, claim: null }
const KEPT_BY_THE_WIDGET = () => {} // the colours are the widget's to change; without this the list would save them over every Charts watchlist

const pastLook = (settings, theme, logos) => {
  const own = Object.fromEntries(Object.entries(settings || {}).filter(([, v]) => v != null && v !== ''))
  const tint = { ...(own.upColor && { tintUp: `${own.upColor}47` }), ...(own.downColor && { tintDown: `${own.downColor}47` }) }
  return { ...watchlistDefaultsForTheme(theme), ...own, ...tint, showLogos: logos }
}

export default function PastDay({ id, color, day, name, spec, sort, metaFilters, earliest, settings, logos, onDay, onCount, onUse, onPress = null }) {
  const theme = usePlacedTheme()
  const { activeWatchlistRef } = useContext(WorkspaceContext)
  // The arrow keys were this widget's own list's; they are the past list's now.
  useEffect(() => { if (activeWatchlistRef?.current === id) activeWatchlistRef.current = null }, [activeWatchlistRef, id])
  const metaByKey = useMemo(() => Object.fromEntries((metaFilters || []).map(f => [f.key, f])), [metaFilters])
  const asked = useMemo(() => ({ ...spec, ...(sort ? { sort } : {}) }), [spec, sort])
  const look = useMemo(() => pastLook(settings, theme, logos), [settings, theme, logos])
  // `onPress(ticker)`: a row was pressed, for a page that shows its stock somewhere else (a phone).
  const pressed = e => { const row = e.target.closest('[data-watch-sym]'); if (row) onPress(row.dataset.watchSym) }
  return (
    <div className={css.past} onPointerDownCapture={onUse} onClick={onPress ? pressed : undefined}>
      <WidgetIdContext.Provider value={null}>
        <UctHeaderSlotContext.Provider value={UNSEEN}>
          <HistoryScanResults bare scanKey={id} scanName={name} spec={asked} date={day} metaByKey={metaByKey} color={color} settingsOverride={look} onSettingsPersist={KEPT_BY_THE_WIDGET}
            onCount={onCount} onToday={() => onDay(null)} onDate={onDay} earliest={earliest} />
        </UctHeaderSlotContext.Provider>
      </WidgetIdContext.Provider>
    </div>
  )
}
