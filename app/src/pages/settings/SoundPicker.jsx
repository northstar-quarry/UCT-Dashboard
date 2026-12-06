// Settings > Notifications showpiece (owner's pick B, 2026-12-06): every alert tone is a chip; a click plays it and
// picks it. The switch turns the alert sound on or off (prefs alert_sound / alert_sound_type, unchanged keys).
import { useState } from 'react'
import Switch from '../../components/ui/Switch'
import { ALERT_SOUNDS, previewSound } from '../../utils/alertSound'
import styles from './SoundPicker.module.css'

export default function SoundPicker({ enabled, value, onPick, onToggle }) {
  const [playing, setPlaying] = useState(null)
  const chosen = value || 'chime'
  const play = (key) => {
    previewSound(key)
    setPlaying(key)
    setTimeout(() => setPlaying((p) => (p === key ? null : p)), 700)
    if (key !== chosen) onPick(key)
  }
  return (
    <div className={styles.wrap}>
      <div className={styles.head}>
        <div>
          <div className={styles.title}>Alert sound</div>
          <div className={styles.desc}>Click a tone to hear it. It plays when a price alert fires.</div>
        </div>
        <Switch
          checked={enabled}
          aria-label="Alert sound"
          className={styles.sw}
          checkedClassName={styles.swOn}
          knobClassName={styles.knob}
          onClick={() => onToggle(!enabled)}
        />
      </div>
      <div className={styles.chips} role="radiogroup" aria-label="Alert tone" data-off={String(!enabled)}>
        {ALERT_SOUNDS.map((s) => (
          <button
            key={s.key}
            type="button"
            role="radio"
            aria-checked={s.key === chosen}
            className={`${styles.chip} ${s.key === chosen ? styles.on : ''} ${playing === s.key ? styles.playing : ''}`}
            onClick={() => play(s.key)}
          >
            <span className={styles.eq} aria-hidden="true"><i /><i /><i /></span>
            {s.label}
          </button>
        ))}
      </div>
    </div>
  )
}
