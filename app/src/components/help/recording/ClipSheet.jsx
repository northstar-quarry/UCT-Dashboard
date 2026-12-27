// A report's recording, played (2026-12-26): as large as the window allows, with the browser's own player.
// One sheet for every place a recording is watched: in the panel before it is sent (RecordingRow.jsx), and after,
// in the member's conversation and in the Admin inbox (ClipChip.jsx). Nothing is sent from here.
import { useState } from 'react'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import Sheet from '../../mobile/Sheet'
import { RECORD_CANT_PLAY, RECORD_DONE, RECORD_WATCH_HINT, RECORD_WATCH_TITLE } from '../reportCopy'
import { knowLength } from './clipPlayback'
import css from './ClipSheet.module.css'

/**
 *   url            the recording's address (the panel's own blob, or the server's file)
 *   title, hint    the sheet's heading and the line beside Done
 *   returnFocusTo  the control that opened it (Sheet.jsx)
 *   zIndex         see clipPlayback.js liftAbove
 */
export default function ClipSheet({ url, title = RECORD_WATCH_TITLE, hint = RECORD_WATCH_HINT, onClose, returnFocusTo, zIndex }) {
  const phone = useIsPhone()
  // a browser that cannot play this kind of file says so in words, instead of showing a dead player
  const [cant, setCant] = useState(false)
  const footer = (
    <div className={css.foot}>
      <span className={css.hint}>{hint}</span>
      <button type="button" className={css.done} onClick={() => onClose?.()}>{RECORD_DONE}</button>
    </div>
  )
  return (
    <Sheet open onClose={onClose} variant={phone ? 'fullscreen' : 'modal'} maxWidth={960} labelledByTitle
      returnFocusTo={returnFocusTo} zIndex={zIndex}
      title={<h2 className={css.title}>{title}</h2>}
      className={`uct-sig ${css.sheet}`} bodyClassName={css.body} footer={footer}>
      <div className={css.inner} data-report-skip="" data-recording-watch="">
        {cant ? <p role="alert" className={css.cant}>{RECORD_CANT_PLAY}</p> : (
          <video className={css.video} src={url} controls muted playsInline preload="auto"
            onLoadedMetadata={knowLength} onError={() => setCant(true)} />
        )}
      </div>
    </Sheet>
  )
}
