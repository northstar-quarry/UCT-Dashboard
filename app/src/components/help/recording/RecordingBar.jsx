// What is on screen while this tab records (2026-12-26): one small bar at the bottom of the window, with the time
// and Stop. The panel is out of the way meanwhile (ReportFrame.jsx `away` renders this in its place), so the member
// can show what goes wrong on the page itself.
//
// During the countdown nothing is recorded yet: the bar counts down and its button is Cancel. Once Stop is pressed
// it says the recording is being saved (a moment), and then the panel is back with the recording in it.
// ⛔ ALWAYS REACHABLE. It is a layer of its own on <body>, drawn above every sheet and popup of the app and kept live
//    when one of them makes the page behind it inert (components/mobile/backgroundInert.js data-sheet-keep-live), so
//    Stop can always be pressed. The browser shows its own Stop too, and the recording ends by itself at 30 seconds.
// ⛔ FOCUS. The bar takes focus itself (not its button: a Space meant for the page must not stop the recording), so a
//    screen reader says what has started and Tab reaches Stop next. Escape on the bar stops.
//    Over an open dialog (the panel was opened from inside one) it is the button that takes focus: that dialog keeps
//    Tab inside itself and answers Escape first (components/mobile/Sheet.jsx listens on the document), so from the
//    bar itself a keyboard could never reach Stop. The page behind such a dialog takes no keys, so no Space is meant
//    for it. Known limit there: Escape closes that dialog first; Stop, the Help shortcut, the browser's own
//    "Stop sharing" and the 30 seconds all still end the recording.
import { useContext, useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { SheetSkin } from '../../mobile/sheetSkin'
import { BAR_CANCEL, BAR_NAME, BAR_RECORDING, BAR_SAVING, BAR_STOP, barStarts, clipLength } from '../reportCopy'
import { MAX_SECONDS } from './recordingKeeper'
import css from './RecordingBar.module.css'

/** The bar's own rung: above the app's highest layer (a chart popup's sheets sit near 8600). */
export const BAR_Z = 9000

export default function RecordingBar({ keeper }) {
  const { phase, left, seconds } = useSyncExternalStore(keeper.subscribe, keeper.get, keeper.get)
  const skin = useContext(SheetSkin)   // the theme of the panel it stands in for (ReportFrame.jsx)
  const barRef = useRef(null)
  const stopRef = useRef(null)
  useEffect(() => {
    const overDialog = !!document.querySelector('[data-sheet-panel]')
    const first = overDialog ? stopRef.current : barRef.current
    first?.focus({ preventScroll: true })
  }, [])
  const stage = phase === 'recording' || phase === 'saving' ? phase : 'countdown'
  const saving = stage === 'saving'
  const stop = () => { if (!saving) keeper.stop() }
  const onKeyDown = (e) => {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    e.preventDefault()
    stop()
  }
  // the line fills over the 30 seconds; it moves a second ahead so it arrives as the recording ends
  const filled = stage === 'countdown' ? 0 : saving ? 1 : Math.min(1, (seconds + 1) / MAX_SECONDS)
  let words = barStarts(left)
  let said = words
  if (saving) {
    words = BAR_SAVING
    said = BAR_SAVING
  } else if (stage === 'recording') {
    words = (
      <>
        <span className={css.label}>{BAR_RECORDING}</span>
        <span className={css.time}>{clipLength(seconds)}</span>
        <span className={css.of}>/ {clipLength(MAX_SECONDS)}</span>
      </>
    )
    said = BAR_RECORDING
  }
  return createPortal(
    <div ref={barRef} className={`uct-sig ${css.bar}`} role="group" aria-label={BAR_NAME} tabIndex={-1}
      data-recording-bar="" data-phase={stage} data-report-skip=""
      data-sheet-keep-live={BAR_Z} style={{ zIndex: BAR_Z }} onKeyDown={onKeyDown} {...skin}>
      <span className={css.dot} aria-hidden="true" />
      <span className={css.words} aria-hidden="true">{words}</span>
      {/* said once per change, never once a second: the countdown's three numbers, that it records, that it saves */}
      <span role="status" className={css.srOnly}>{said}</span>
      {/* never `disabled`: it may hold focus while the recording is saved */}
      <button ref={stopRef} type="button" className={css.stop} data-recording-stop="" aria-disabled={saving ? 'true' : undefined} onClick={stop}>
        {stage === 'countdown' ? BAR_CANCEL : (<><span className={css.square} aria-hidden="true" />{BAR_STOP}</>)}
      </button>
      <span className={css.track} aria-hidden="true">
        <span className={css.fill} style={{ transform: `scaleX(${filled})` }} />
      </span>
    </div>,
    document.body,
  )
}
