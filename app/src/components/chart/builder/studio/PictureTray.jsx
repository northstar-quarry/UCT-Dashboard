// app/src/components/chart/builder/studio/PictureTray.jsx
//
// The picture waiting to go with the next message, as the member sees it under the box: a small preview, its name,
// Remove, and the one line about what is read from it. With no picture, the sentence that says why the last file
// was not attached (`picturePick.pictureProblem`). Member-experience audit 2026-12-21, item 12.
import { pictureThumb } from '../authoring/picturePick'
import studio from './IndicatorStudio.module.css'
import styles from './PictureTray.module.css'

export default function PictureTray({ picture = null, note = '', onRemove }) {
  if (!picture && !note) return null
  const thumb = pictureThumb(picture)
  return (
    <>
      {picture && (
        <div className={`${studio.replyNote} ${styles.tray} ${styles.held}`} data-testid="create-indicator-picture" role="status">
          {thumb && <img className={styles.thumb} src={thumb} alt={`Preview of ${picture.name}`} data-testid="create-indicator-picture-thumb" />}
          <span className={styles.words}>
            <span>Picture: {picture.name}{' '}
              <button type="button" className={`${studio.linkBtn} ${styles.remove}`} data-testid="create-indicator-picture-remove" onClick={onRemove}>Remove</button>.
            </span>
            <span> Every number read from it is listed as an assumption you can change.</span>
          </span>
        </div>
      )}
      {note && <p className={`${studio.replyNote} ${styles.tray}`} data-testid="create-indicator-picture-problem" role="alert">{note}</p>}
    </>
  )
}
