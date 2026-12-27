// A picture from a conversation, full size. The app's Sheet (components/mobile/Sheet.jsx), the way a recording is
// watched (components/help/recording/ClipSheet.jsx): it opens above the phone's top bar, its Close is a full touch
// target clear of the notch, focus goes in and comes back to the thumbnail that opened it, and Escape and Back close
// it. Before this it was a box drawn inside the page, and on a phone its Close sat under the fixed top bar.
//
// The member's own picture can be deleted here (2026-12-27). `onDelete` is given only for a picture under a message
// the member wrote, never for one of ours. The foot asks first, in the same sheet, and "Keep it" has the focus when
// it asks. The delete is the member's press; nothing here deletes by itself.
import { useEffect, useId, useRef, useState } from 'react'
import { useIsPhone } from '../../hooks/useBreakpoint'
import Sheet from '../../components/mobile/Sheet'
import css from './PictureSheet.module.css'

export const PICTURE_TITLE = 'Picture'
export const PICTURE_DONE = 'Done'
export const PICTURE_DELETE = 'Delete picture'
export const PICTURE_DELETE_ASK = 'Delete this picture? Support loses it too, and it can’t be brought back.'
export const PICTURE_DELETE_YES = 'Delete it'
export const PICTURE_DELETE_NO = 'Keep it'
export const PICTURE_DELETING = 'Deleting…'
export const PICTURE_DELETE_FAILED = 'It wasn’t deleted. Try again.'
/** Said under the message once it is gone (pages/Support.jsx). */
export const PICTURE_DELETED = 'Picture deleted.'

/**
 *   item           { id, url, filename } as the server lists it
 *   returnFocusTo  the thumbnail that opened it (Sheet.jsx: a tapped button is not focused on iOS, so it is handed over)
 *   onDelete       (item) => Promise<boolean>: delete it and say whether it went. Absent: no Delete button.
 */
export default function PictureSheet({ item, onClose, returnFocusTo, onDelete }) {
  const phone = useIsPhone()
  // '' (the picture) | 'ask' | 'busy' | 'failed'
  const [step, setStep] = useState('')
  const keepRef = useRef(null)
  const deleteRef = useRef(null)
  const asked = useRef(false)
  const askId = useId()
  useEffect(() => {
    if (step === 'ask') { asked.current = true; keepRef.current?.focus() }
    else if (step === '' && asked.current) { asked.current = false; deleteRef.current?.focus() }
  }, [step])
  if (!item) return null

  async function reallyDelete() {
    if (step === 'busy') return
    setStep('busy')
    let went = false
    try { went = (await onDelete(item)) === true } catch { went = false }
    // gone: the page takes the picture away and this sheet with it
    if (!went) setStep('failed')
  }

  const footer = step ? (
    <div className={`${css.foot} ${css.footAsk}`} data-picture-delete-ask="">
      {/* the two buttons are described by it: focus lands on "Keep it", and a screen reader says the question */}
      <p id={askId} className={css.ask} role={step === 'failed' ? 'alert' : undefined}>
        {step === 'failed' ? PICTURE_DELETE_FAILED : PICTURE_DELETE_ASK}
      </p>
      <span className={css.askBtns}>
        <button ref={keepRef} type="button" className={css.done} onClick={() => { if (step !== 'busy') setStep('') }}
          aria-describedby={askId} aria-disabled={step === 'busy' ? 'true' : undefined}>{PICTURE_DELETE_NO}</button>
        <button type="button" className={css.danger} onClick={reallyDelete}
          aria-describedby={askId} aria-disabled={step === 'busy' ? 'true' : undefined}>
          {step === 'busy' ? PICTURE_DELETING : PICTURE_DELETE_YES}
        </button>
      </span>
    </div>
  ) : (
    <div className={css.foot}>
      {onDelete && (
        <button ref={deleteRef} type="button" className={css.quiet} onClick={() => setStep('ask')}>{PICTURE_DELETE}</button>
      )}
      <button type="button" className={css.done} onClick={() => onClose?.()}>{PICTURE_DONE}</button>
    </div>
  )
  // While it is being deleted the sheet stays: Escape, the X and a tap outside wait for the answer. Closed in
  // between, a delete that failed said nothing, and one that worked left the focus rule half applied.
  const close = () => { if (step !== 'busy') onClose?.() }
  return (
    <Sheet open onClose={close} variant={phone ? 'fullscreen' : 'modal'} maxWidth={1100} labelledByTitle
      returnFocusTo={returnFocusTo}
      title={<h2 className={css.title}>{PICTURE_TITLE}</h2>}
      className={`uct-sig ${css.sheet}`} bodyClassName={css.body} footer={footer}>
      <div className={css.inner} data-support-picture="">
        <img className={css.img} src={item.url} alt={item.filename || PICTURE_TITLE} />
      </div>
    </Sheet>
  )
}
