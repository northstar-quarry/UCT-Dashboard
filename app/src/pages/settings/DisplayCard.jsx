// Settings > Appearance > "Up and down colours" and "Privacy mode" (top-tier audit round 2, Lane A, 2026-12-22).
//
// Up and down colours: a colour-blind option, saved per account (the `updown_colors` preference): green/red, or
// blue/orange, applied through the up/down tokens (lib/displayPrefs.js).
// Privacy mode: hide the member's own money as "••••" (the `privacy_mode` preference, lib/privacyMode.js); the eye
// beside the account value is the same switch.
// Both are applied app-wide by components/a11y/DisplayPrefsHost.jsx; this card only reads and writes the preferences.
// Lazily loaded by DisplayCardLazy.jsx so the Settings chunk does not grow.
import TileCard from '../../components/TileCard'
import ChoiceMenu from '../../components/chart/ChoiceMenu'
import usePreferences from '../../hooks/usePreferences'
import { CheckRow, SetRow } from './SettingsKit'
import { UPDOWN_PALETTES, upDownPalette } from '../../lib/displayPrefs'
import { PRIVACY_PREF, privacyOn } from '../../lib/privacyMode'

export const TITLE = 'Up and down colours'
export const PRIVACY_TITLE = 'Privacy mode'

const OPTIONS = UPDOWN_PALETTES.map((p) => ({ value: p.id, label: p.label }))

export default function DisplayCard() {
  const { prefs, setPref } = usePreferences(true, { keys: ['updown_colors', PRIVACY_PREF] })
  const current = upDownPalette(prefs?.updown_colors)
  const hint = UPDOWN_PALETTES.find((p) => p.id === current)?.hint
  return (
    <>
    <TileCard icon="palette" title={TITLE}>
      <SetRow
        label="Price moves"
        hint={`${hint} Applies to gains and losses across the app. Chart candles keep their own colours (Charts > Chart look).`}
        testId="updown-row"
      >
        <ChoiceMenu
          ariaLabel="Up and down colours"
          value={current}
          options={OPTIONS}
          onChange={(v) => setPref('updown_colors', v)}
        />
      </SetRow>
      <p data-testid="updown-sample" style={{ margin: '4px 0 0', fontVariantNumeric: 'tabular-nums' }}>
        <span style={{ color: 'var(--m-up-ink, var(--success-ink))', marginRight: 16 }}>Up +2.30%</span>
        <span style={{ color: 'var(--m-down-ink, var(--danger-ink))' }}>Down {'\u2212'}1.10%</span>
      </p>
    </TileCard>
    <TileCard icon="eyeOff" title={PRIVACY_TITLE}>
      <CheckRow
        checked={privacyOn(prefs?.[PRIVACY_PREF])}
        onChange={(on) => setPref('privacy_mode', on ? 'on' : 'off')}
        label="Hide my amounts"
        hint="Shows your balances, P&L, position sizes and journal dollar amounts as dots, on every device you sign in on. Market prices still show. The eye beside your account value does the same."
        testId="privacy-row"
      />
    </TileCard>
    </>
  )
}
