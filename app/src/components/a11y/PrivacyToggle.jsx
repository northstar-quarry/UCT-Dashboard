// app/src/components/a11y/PrivacyToggle.jsx
//
// The quick privacy switch, where Robinhood puts it: an eye beside the account value. One press hides (or shows) the
// member's own money everywhere (lib/privacyMode.js); the same preference as Settings > Appearance > Privacy mode.
// A real toggle button (aria-pressed), 44 px on touch.
import UIcon from '../ui/UIcon'
import usePreferences from '../../hooks/usePreferences'
import { PRIVACY_PREF, privacyOn } from '../../lib/privacyMode'

export default function PrivacyToggle({ className = '', size = 18 }) {
  const { prefs, setPref } = usePreferences(true, { keys: [PRIVACY_PREF] })
  const on = privacyOn(prefs?.[PRIVACY_PREF])
  return (
    <button
      type="button"
      className={className}
      aria-pressed={on}
      aria-label="Hide amounts"
      title={on ? 'Show amounts' : 'Hide amounts'}
      data-testid="privacy-toggle"
      onClick={() => setPref('privacy_mode', on ? 'off' : 'on')}
      style={{ background: 'none', border: 0, padding: 0, margin: '-13px -8px', cursor: 'pointer', color: 'var(--text-muted)', minWidth: 'var(--tap-min, 44px)', minHeight: 'var(--tap-min, 44px)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <UIcon name={on ? 'eyeOff' : 'eye'} size={size} gold={false} />
    </button>
  )
}
