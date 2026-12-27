// A picture from a conversation, full size. The app's Sheet (components/mobile/Sheet.jsx), the way a recording is
// watched (components/help/recording/ClipSheet.jsx): it opens above the phone's top bar, its Close is a full touch
// target clear of the notch, focus goes in and comes back to the thumbnail that opened it, and Escape and Back close
// it. Before this it was a box drawn inside the page, and on a phone its Close sat under the fixed top bar.
import { useIsPhone } from '../../hooks/useBreakpoint'
import Sheet from '../../components/mobile/Sheet'
import css from './PictureSheet.module.css'

export const PICTURE_TITLE = 'Picture'
export const PICTURE_DONE = 'Done'

/**
 *   item           { url, filename } as the server lists it
 *   returnFocusTo  the thumbnail that opened it (Sheet.jsx: a tapped button is not focused on iOS, so it is handed over)
 */
export default function PictureSheet({ item, onClose, returnFocusTo }) {
  const phone = useIsPhone()
  if (!item) return null
  const footer = (
    <div className={css.foot}>
      <button type="button" className={css.done} onClick={() => onClose?.()}>{PICTURE_DONE}</button>
    </div>
  )
  return (
    <Sheet open onClose={onClose} variant={phone ? 'fullscreen' : 'modal'} maxWidth={1100} labelledByTitle
      returnFocusTo={returnFocusTo}
      title={<h2 className={css.title}>{PICTURE_TITLE}</h2>}
      className={`uct-sig ${css.sheet}`} bodyClassName={css.body} footer={footer}>
      <div className={css.inner} data-support-picture="">
        <img className={css.img} src={item.url} alt={item.filename || PICTURE_TITLE} />
      </div>
    </Sheet>
  )
}
