/**
 * Wave 6 item 11 — trashing a note that still holds words the server does not
 * have.
 *
 * ⚰️ The editor's Delete used to trash straight away. The note's queued PUT
 * then reached a TRASHED note, `update_note` refused it with a 404, the drain
 * retired it as blocked -- and a trashed note's card never shows the blocked
 * badge, so the words were stranded where nothing would ever show them.
 *
 * So the trash asks the raw signal first (`noteHasUnsentWork`, read through
 * `holdsUnsentWork` so the door-guard mode cannot hide it), names what is not
 * sent, and offers the two honest ways on: **Save first** (the default and the
 * focused button) or **Trash anyway**.
 */
import { CancelButton, DangerButton, FormWindow, MainButton } from '../FormWindow'
import f from '../formParts.module.css'

export const UNSENT_TRASH_TITLE = 'Some of this note is not saved yet'

export default function UnsentTrashDialog({ what, sending = false, still = false, onSendFirst, onTrashAnyway, onClose }) {
  return (
    <FormWindow title={UNSENT_TRASH_TITLE} onClose={onClose} width={460}
      foot={<>
        <CancelButton onClick={onClose} disabled={sending} />
        <DangerButton onClick={onTrashAnyway} disabled={sending}>Trash anyway</DangerButton>
        <MainButton autoFocus onClick={onSendFirst} disabled={sending}>{sending ? 'Saving…' : 'Save first'}</MainButton>
      </>}>
      <div className={f.words}>
        <p>{what}</p>
        <p>A note in the Trash can’t be saved any more, so moving it there now loses those words.</p>
        {still && <p role="status">Still saving. Try again in a moment.</p>}
      </div>
    </FormWindow>
  )
}
