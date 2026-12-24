// "Send to Journal" for a Charts widget: one click sends it to the current note, the arrow chooses where. `build()` returns
// what is on screen right now ({capture, label}), or null while there is nothing to send, and then no button shows.
import { useState } from 'react'
import { sendCaptureToJournal } from '../../journal-2-0/lib/sendToJournal'
import { useJournalToast, JournalToast } from '../../journal-2-0/lib/useJournalToast'
import CaptureMenu from '../../journal-2-0/components/CaptureMenu'
import UIcon from '../../../components/ui/UIcon'
import styles from './JournalDoor.module.css'

export default function JournalDoor({ widgetId, what, ready, build }) {
  const [msg, setMsg] = useJournalToast()
  const [menu, setMenu] = useState(null)   // {x, y, capture, label}: built when the menu opens, never again on Send
  if (!ready && !menu) return <JournalToast msg={msg} />
  return (
    <span className={styles.door}>
      {ready && <>
        <button type="button" className={styles.btn} title={`Send ${what} to Journal`} aria-label={`Send ${what} to Journal`}
          onClick={async () => {
            const b = build()
            if (!b) return
            setMsg('sending…')
            setMsg(await sendCaptureToJournal(widgetId, b.capture, { label: b.label }))
          }}><UIcon name="journal" size={13} gold={false} /></button>
        <button type="button" className={styles.btn} title="Send to Journal — choose where" aria-label="Send to Journal — choose where"
          onClick={(e) => { const b = build(); if (b) setMenu({ x: e.clientX, y: e.clientY, ...b }) }}><UIcon name="chevronDown" size={11} gold={false} /></button>
      </>}
      <JournalToast msg={msg} />
      {menu && (
        <CaptureMenu open onClose={() => setMenu(null)} anchor={{ x: menu.x, y: menu.y }} widgetId={widgetId}
          capture={menu.capture} label={menu.label} onSent={setMsg} />
      )}
    </span>
  )
}
