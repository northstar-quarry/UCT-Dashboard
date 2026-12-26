// A recording that went with a report, where the conversation shows it (2026-12-26): under the report's first
// message in the member's own conversation (Conversations.jsx, pages/Support.jsx) and in the Admin inbox
// (admin/SupportInbox.jsx). One button: its first frame, what it is, how long it is and whether the member's amounts
// were hidden in it. Pressing it plays the recording (ClipSheet.jsx).
//
// ⛔ The address is the server's own route for that report's file and nothing else: lib/supportThread.js
//    recordingOf refuses any other, so a strange answer can never make this load something from elsewhere.
import { useRef, useState } from 'react'
import UIcon from '../../ui/UIcon'
import {
  RECORD_AMOUNTS_HIDDEN, RECORD_AMOUNTS_SHOWING, RECORD_SENT_HINT, RECORD_SENT_LABEL, RECORD_WATCH_NAME, clipLength,
} from '../reportCopy'
import { liftAbove } from './clipPlayback'
import ClipSheet from './ClipSheet'
import css from './ClipChip.module.css'

/**
 *   recording  { url, seconds, hidden } (lib/supportThread.js recordingOf); nothing is drawn without an address
 *   label      what it is called on the chip, and as the player's heading
 *   hint       the line beside Done in the player
 */
export default function ClipChip({ recording, label = RECORD_SENT_LABEL, hint = RECORD_SENT_HINT, className }) {
  const [watching, setWatching] = useState(null)    // { z } while it plays (z: see liftAbove)
  const ref = useRef(null)
  if (!recording?.url) return null
  const length = recording.seconds > 0 ? clipLength(recording.seconds) : ''
  const amounts = recording.hidden ? RECORD_AMOUNTS_HIDDEN : RECORD_AMOUNTS_SHOWING
  return (
    <>
      <button ref={ref} type="button" className={[css.chip, className].filter(Boolean).join(' ')} data-recording-chip=""
        aria-label={[RECORD_WATCH_NAME, length, amounts.toLowerCase()].filter(Boolean).join(', ')}
        onClick={() => setWatching({ z: liftAbove(ref.current) })}>
        <span className={css.thumb} aria-hidden="true">
          <video className={css.frame} src={recording.url} muted playsInline preload="metadata" tabIndex={-1} />
          <span className={css.play}><UIcon name="play" size={11} gold={false} /></span>
        </span>
        <span className={css.words}>
          <span className={css.label}>{label}</span>
          <span className={css.meta}>
            {length ? <span className={css.length}>{length}</span> : null}
            {length ? <span className={css.sep} aria-hidden="true" /> : null}
            <span>{amounts}</span>
          </span>
        </span>
      </button>
      {watching ? (
        <ClipSheet url={recording.url} title={label} hint={hint} onClose={() => setWatching(null)} returnFocusTo={ref} zIndex={watching.z} />
      ) : null}
    </>
  )
}
