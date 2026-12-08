// Look settings for a widget that had none (Indexes, Market Context — Widget settings window, item 6).
// Same model and panel as New Highs / Lows (canvas, text size, text colour, up / down colours), saved in the
// widget's own opts.settings; applied by overriding the theme variables the widget's CSS already reads, so
// an untouched widget still follows the app theme exactly as before.
import NhnlSettingsPanel from '../widgets/NhnlSettingsPanel'
import { mergeNhnlSettings, nhnlDefaultsForTheme } from '../widgets/nhnlSettings'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { useContext } from 'react'
import UIcon from '../../../components/ui/UIcon'
import UctCtrlPortal from '../UctCtrlPortal'
import { useUctControlsSlot } from '../uctHeaderSlot'
import gearStyles from '../widgets/NewHighsLowsWidget.module.css'
import { useDockedSettingsState, WidgetDockContext } from './widgetDock'

/** The widget's settings, drawn only while the Widget settings window has this widget open. */
export default function BasicLookSettings({ widgetType, title, opts, onOptsChange }) {
  const [open, setOpen] = useDockedSettingsState()
  const placedTheme = usePlacedTheme(opts?.placedTheme)
  const headerSlot = useUctControlsSlot()
  const dock = useContext(WidgetDockContext)
  if (typeof onOptsChange !== 'function') return null
  // The ⚙ in the widget's header, like every other widget's: it opens the Widget settings window here.
  const gear = headerSlot && dock ? (
    <UctCtrlPortal><button type="button" className={`${gearStyles.gear} ${open ? gearStyles.gearOn : ''}`}
      data-guide="widget.settings" onClick={() => setOpen(true)} title={title} aria-label={title}>
      <UIcon name="gear" size={13} gold={false} />
    </button></UctCtrlPortal>
  ) : null
  if (!open) return gear
  const s = mergeNhnlSettings(opts?.settings || nhnlDefaultsForTheme(placedTheme))
  return (
    <>{gear}<NhnlSettingsPanel
      settings={s}
      onChange={(patch) => onOptsChange({ ...(opts || {}), settings: { ...s, ...patch } })}
      onReset={() => onOptsChange({ ...(opts || {}), settings: null })}
      onClose={() => {}}
      widgetType={widgetType}
      title={title}
      upLabel="Up" upHint="rising readings" downLabel="Down" downHint="falling readings"
    /></>
  )
}
