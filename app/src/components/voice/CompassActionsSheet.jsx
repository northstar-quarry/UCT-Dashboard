// app/src/components/voice/CompassActionsSheet.jsx — the orb's satellites, as one sheet (iOS app program, 2026-12-19).
//
// On touch the floating cluster is the orb alone (one floating control per screen, owner decision). Everything its
// satellite buttons did is here, opened by pressing and holding the orb: talk, Train Me, attach a chart screenshot,
// pick a specialist, minimize, hide. Same calls as the desktop buttons, so nothing a desktop member can do with
// Compass is missing on a phone.
import { useEffect, useState } from 'react'
import Sheet from '../mobile/Sheet'
import UIcon from '../ui/UIcon'
import VisionAttachButton from './VisionAttachButton'
import styles from './CompassActionsSheet.module.css'

export default function CompassActionsSheet({ open, onClose, onTalk, onTrain, onPickAgent, onMinimize, onHide }) {
  const [agents, setAgents] = useState(null)
  useEffect(() => {
    if (!open || agents) return undefined
    let cancelled = false
    fetch('/api/voice/agents', { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { agents: [] }))
      .then((j) => { if (!cancelled) setAgents(j.agents || []) })
      .catch(() => { if (!cancelled) setAgents([]) })
    return () => { cancelled = true }
  }, [open, agents])
  if (!open) return null
  const act = (fn) => () => { onClose?.(); fn?.() }

  return (
    <Sheet open onClose={onClose} variant="bottom-sheet" title="Compass">
      <div className={styles.list}>
        <button type="button" className={styles.row} onClick={act(onTalk)}>
          <span className={styles.icon} aria-hidden="true"><UIcon name="mic" size={20} gold={false} /></span>
          <span className={styles.text}><span className={styles.name}>Talk to Compass</span>
            <span className={styles.desc}>Markets, setups and your journal, by voice</span></span>
        </button>
        <button type="button" className={styles.row} onClick={act(onTrain)}>
          <span className={styles.icon} aria-hidden="true"><UIcon name="education" size={20} gold={false} /></span>
          <span className={styles.text}><span className={styles.name}>Train Me</span>
            <span className={styles.desc}>Teach Compass a preference or a correction</span></span>
        </button>
        <div className={styles.row} data-compass-attach="">
          <span className={styles.icon} aria-hidden="true"><UIcon name="paperclip" size={20} gold={false} /></span>
          <span className={styles.text}><span className={styles.name}>Attach a chart screenshot</span>
            <span className={styles.desc}>Compass reads it in your next conversation</span></span>
          <span className={styles.attach}><VisionAttachButton /></span>
        </div>
      </div>

      <div className={styles.groupLabel}>Specialists</div>
      <div className={styles.list}>
        {agents == null && <div className={styles.note}>Loading…</div>}
        {agents && agents.length === 0 && <div className={styles.note}>No specialists available.</div>}
        {agents?.map((a) => (
          <button key={a.id} type="button" className={styles.row} onClick={act(() => onPickAgent?.(a))}>
            <span className={styles.icon} aria-hidden="true"><UIcon name="user" size={20} gold={false} /></span>
            <span className={styles.text}><span className={styles.name}>{a.display_name}</span>
              {a.description && <span className={styles.desc}>{a.description}</span>}</span>
          </button>
        ))}
      </div>

      <div className={styles.list}>
        <button type="button" className={styles.row} onClick={act(onMinimize)}>
          <span className={styles.icon} aria-hidden="true"><UIcon name="collapse" size={20} gold={false} /></span>
          <span className={styles.text}><span className={styles.name}>Minimize Compass</span>
            <span className={styles.desc}>Shrink to a small dot; tap it to expand</span></span>
        </button>
        <button type="button" className={styles.row} onClick={act(onHide)}>
          <span className={styles.icon} aria-hidden="true"><UIcon name="eyeOff" size={20} gold={false} /></span>
          <span className={styles.text}><span className={styles.name}>Hide Compass</span>
            <span className={styles.desc}>Turn it back on in Settings › Compass</span></span>
        </button>
      </div>
    </Sheet>
  )
}
