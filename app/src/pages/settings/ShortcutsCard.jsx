// Settings > Charts: the chart's keyboard shortcuts, grouped and searchable (owner's pick B, 2026-12-06).
// Read-only and read straight from `components/chart/keyboardShortcuts.js` SHORTCUTS, the same table the chart's
// `?` overlay shows, so the two cannot disagree. A member can ADD their own Alt chord to a command
// (lib/shortcutOverrides.js); the default key keeps working and the chart's matchers are untouched.
import { useEffect, useMemo, useState } from 'react'
import { SHORTCUTS } from '../../components/chart/keyboardShortcuts'
import { chordOfEvent, readOverrides, remappable, validateOverride } from '../../lib/shortcutOverrides'
import styles from './ShortcutsCard.module.css'

const GROUPS = [['tf:', 'Timeframes'], ['tool:', 'Drawing'], ['toggle:', 'Show and hide'], ['replay:', 'Replay']]
export const groupOf = (command) => (GROUPS.find(([p]) => String(command).startsWith(p)) || [null, 'Other'])[1]
const ORDER = [...GROUPS.map((g) => g[1]), 'Other']

const Keys = ({ chord }) => String(chord).split(/\+(?=.)/).map((k, i) => <kbd key={i}>{k}</kbd>)
const CAN = new Set(remappable().map((s) => s.command))

export default function ShortcutsCard({ overrides: raw = null, onChange = null }) {
  const overrides = useMemo(() => readOverrides(raw), [raw])
  const [q, setQ] = useState('')
  const [capturing, setCapturing] = useState(null)
  const [msg, setMsg] = useState('')
  // While recording, the focused "+ key" button takes the next key (an element's own onKeyDown, not a page-wide
  // listener), and the remapper is told to stand aside.
  useEffect(() => {
    if (!capturing) return undefined
    document.body.dataset.uctShortcutCapture = '1'
    return () => { delete document.body.dataset.uctShortcutCapture }
  }, [capturing])
  const record = (e) => {
    if (!capturing || ['Alt', 'Shift', 'Control', 'Meta', 'Tab'].includes(e.key)) return
    e.preventDefault(); e.stopPropagation()
    if (e.key === 'Escape') { setCapturing(null); setMsg(''); return }
    const chord = chordOfEvent(e)
    const err = chord ? validateOverride(capturing, chord, overrides) : 'Use Alt (or Alt+Shift) with a letter or number.'
    if (err) { setMsg(err); return }
    onChange({ ...overrides, [capturing]: chord })
    setMsg(''); setCapturing(null)
  }
  const remove = (command) => { const next = { ...overrides }; delete next[command]; onChange(next) }
  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const hit = SHORTCUTS.filter((s) => !needle || `${s.description} ${s.keys}`.toLowerCase().includes(needle))
    return ORDER.map((name) => [name, hit.filter((s) => groupOf(s.command) === name)]).filter(([, rows]) => rows.length)
  }, [q])
  return (
    <div className={styles.wrap}>
      <input type="search" aria-label="Search shortcuts" className={styles.search} placeholder="Search shortcuts…"
        value={q} onChange={(e) => setQ(e.target.value)} />
      {onChange && <p className={styles.hint}>Add your own key to any command with <b>+ key</b>, then press Alt (or Alt+Shift) and a letter or number. The usual key keeps working. Esc cancels.</p>}
      {msg && <p className={styles.err} role="alert">{msg}</p>}
      {groups.length === 0 && <div className={styles.empty}>No shortcut matches.</div>}
      <div className={styles.cols}>
        {groups.map(([name, rows]) => (
          <section key={name} className={styles.group}>
            <h4 className={styles.cap}>{name}</h4>
            <div role="table" aria-label={name}>
              {rows.map((s) => (
                <div role="row" key={s.command + s.keys} className={styles.row}>
                  <span role="cell">{s.description}</span>
                  <span role="cell" className={styles.keys}>
                    <Keys chord={s.keys} />
                    {overrides[s.command] && (
                      <span className={styles.custom} title="Your key">
                        <span className={styles.or}>or</span><Keys chord={overrides[s.command]} />
                        {onChange && <button type="button" className={styles.x} aria-label={`Remove ${overrides[s.command]} from ${s.description}`} onClick={() => remove(s.command)}>×</button>}
                      </span>
                    )}
                    {onChange && CAN.has(s.command) && !overrides[s.command] && (
                      <button type="button" className={`${styles.add} ${capturing === s.command ? styles.listening : ''}`}
                        aria-label={`Add a key for ${s.description}`}
                        onKeyDown={capturing === s.command ? record : undefined}
                        onBlur={() => { if (capturing === s.command) setCapturing(null) }}
                        onClick={() => { setMsg(''); setCapturing(capturing === s.command ? null : s.command) }}>
                        {capturing === s.command ? 'Press Alt + key…' : '+ key'}
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className={styles.hint}>Press <kbd>?</kbd> on any chart to see these there.</p>
    </div>
  )
}
