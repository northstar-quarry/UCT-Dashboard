// Look settings for a widget that had none (Indexes, Market Context — Widget settings window, item 6).
// Same model and panel as New Highs / Lows (canvas, text size, text colour, up / down colours), saved in the
// widget's own opts.settings; applied by overriding the theme variables the widget's CSS already reads, so
// an untouched widget still follows the app theme exactly as before.
import NhnlSettingsPanel from '../widgets/NhnlSettingsPanel'
import { mergeNhnlSettings, nhnlDefaultsForTheme } from '../widgets/nhnlSettings'
import usePlacedTheme from '../../../hooks/usePlacedTheme'
import { useDockedSettingsState } from './widgetDock'

/** The widget's settings, drawn only while the Widget settings window has this widget open. */
export default function BasicLookSettings({ widgetType, title, opts, onOptsChange }) {
  const [open] = useDockedSettingsState()
  const placedTheme = usePlacedTheme(opts?.placedTheme)
  if (!open || typeof onOptsChange !== 'function') return null
  const s = mergeNhnlSettings(opts?.settings || nhnlDefaultsForTheme(placedTheme))
  return (
    <NhnlSettingsPanel
      settings={s}
      onChange={(patch) => onOptsChange({ ...(opts || {}), settings: { ...s, ...patch } })}
      onReset={() => onOptsChange({ ...(opts || {}), settings: null })}
      onClose={() => {}}
      widgetType={widgetType}
      title={title}
      upLabel="Up" upHint="rising readings" downLabel="Down" downHint="falling readings"
    />
  )
}
