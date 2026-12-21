// Settings > Notifications (owner's pick B, 2026-12-06; UCT Signature 2026-12-09): the alert sound is a soft-square
// row (the whole row turns it on or off) and every tone is a chip under it: a click plays the tone and picks it. The
// chosen chip carries the gold ✓ (spec 2b: gold marks what is chosen). Prefs alert_sound / alert_sound_type, unchanged.
import { useEffect, useRef, useState } from 'react'
import { CheckRow } from './SettingsKit'
import { useHasCoarsePointer } from '../../hooks/useBreakpoint'
import { isMobileApp } from '../../lib/nativeBridge'
import { ALERT_SOUNDS, previewSound } from '../../utils/alertSound'
import styles from './SoundPicker.module.css'

export default function SoundPicker({ enabled, value, onPick, onToggle }) {
  const [playing, setPlaying] = useState(null)
  // A finger taps (app defect D9): "Click" only where there is a mouse.
  const verb = useHasCoarsePointer() || isMobileApp() ? 'Tap' : 'Click'
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const chosen = value || 'chime'
  const play = (key) => {
    previewSound(key)
    setPlaying(key)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setPlaying(null), 700)
    if (key !== chosen) onPick(key)
  }
  return (
    <div className={styles.wrap}>
      <CheckRow
        checked={enabled}
        onChange={onToggle}
        label="Alert sound"
        hint={enabled ? `Plays when a price alert fires. ${verb} a tone below to hear it and use it.` : 'Off: alerts arrive silently.'}
      />
      <div className={styles.chips} role="radiogroup" aria-label="Alert tone" data-off={String(!enabled)}>
        {ALERT_SOUNDS.map((s) => {
          const on = s.key === chosen
          return (
            <button
              key={s.key}
              type="button"
              role="radio"
              aria-checked={on}
              className={`${styles.chip} ${on ? styles.on : ''} ${playing === s.key ? styles.playing : ''}`}
              onClick={() => play(s.key)}
              title={`Play ${s.label}`}
            >
              <span className={styles.play} aria-hidden="true">
                <svg width="9" height="10" viewBox="0 0 9 10"><path d="M1.2 1.1v7.8L8 5z" fill="currentColor" /></svg>
              </span>
              <span className={styles.label}>{s.label}</span>
              {on && (
                <svg className={styles.tick} width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.5 6.3l2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
