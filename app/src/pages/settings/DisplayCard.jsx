// Settings > Appearance > "Up and down colours" (top-tier audit round 2, Lane A, 2026-12-22).
//
// A colour-blind option, saved per account (the `updown_colors` preference): green/red, or blue/orange. The choice
// is applied app-wide by components/a11y/DisplayPrefsHost.jsx through the up/down tokens (lib/displayPrefs.js); this
// card only reads and writes the preference. Lazily loaded by DisplayCardLazy.jsx so the Settings chunk does not grow.
import TileCard from '../../components/TileCard'
import ChoiceMenu from '../../components/chart/ChoiceMenu'
import usePreferences from '../../hooks/usePreferences'
import { SetRow } from './SettingsKit'
import { UPDOWN_PALETTES, upDownPalette } from '../../lib/displayPrefs'

export const TITLE = 'Up and down colours'

const OPTIONS = UPDOWN_PALETTES.map((p) => ({ value: p.id, label: p.label }))

export default function DisplayCard() {
  const { prefs, setPref } = usePreferences(true, { keys: ['updown_colors'] })
  const current = upDownPalette(prefs?.updown_colors)
  const hint = UPDOWN_PALETTES.find((p) => p.id === current)?.hint
  return (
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
  )
}
