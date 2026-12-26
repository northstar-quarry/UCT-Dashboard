// The recording row of the report panel (2026-12-26): under the picture row, where a short recording of this tab
// stands before the member sends anything. In the panel's chunk; the code that records is a chunk of its own
// (screenRecorder.js), fetched on the member's own move to the button.
//
// What the row shows:
//   button   "Record this tab" (a quiet button)
//   ask      what will be recorded, "Hide my amounts" (on), Start recording and Cancel. While the browser asks its
//            own question, Start says so and takes no second press.
//   ready    its first frame, how long it is and whether amounts are hidden, Watch and Remove
//   waiting  nothing, at the row's own height: the server has not yet said whether recordings are on
//   off      the server said no after the row was drawn: its room stays, empty, so nothing in the panel jumps
//   gone     this browser would not record the tab: the button is not offered again, and one line says why
// While the tab records the panel is out of the way (ReportFrame.jsx `away`) and this row is not on screen:
// RecordingBar.jsx is.
//
// ⛔ WHAT A REMOUNT MUST NOT LOSE IS NOT KEPT HERE: the recording and "Hide my amounts" live in the keeper the
//    panel's shell hands down (recordingKeeper.js), so they outlive a change of kind and a change of frame.
// ⛔ PRIVACY. The recording is the member's until they press Send: it is shown here first, it lives in memory only,
//    and it is dropped when the panel closes. "Hide my amounts" is ON every time a panel opens and never remembered.
// ⛔ FOCUS. When the member's own press removes the control they were on, focus goes to the row's control for the
//    new state, never to the page's body. When the panel comes back from a recording the member started here, focus
//    is on Watch (or on Start, when nothing was kept), whatever became of focus while the panel was away.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import usePrivacyOn from '../../a11y/usePrivacyOn'
import Switch from '../../ui/Switch'
import UIcon from '../../ui/UIcon'
import {
  HIDE_AMOUNTS, HIDE_AMOUNTS_LOCKED, RECORD_ABOUT, RECORD_ADD, RECORD_ADDED, RECORD_AMOUNTS_HIDDEN,
  RECORD_AMOUNTS_SHOWING, RECORD_ASKING, RECORD_CANCEL, RECORD_FAILED, RECORD_HIDE_NOTE, RECORD_LABEL,
  RECORD_REMOVE, RECORD_REMOVE_NAME, RECORD_SHOW_NOTE, RECORD_START, RECORD_WATCH, RECORD_WATCH_NAME, clipLength,
} from '../reportCopy'
import useHeldPlace from '../useHeldPlace'
import { liftAbove } from './clipPlayback'
import ClipSheet from './ClipSheet'
import { loadRecorder } from './recordingKeeper'
import css from './RecordingRow.module.css'

/**
 *   keeper    the panel's recording keeper (recordingKeeper.js): the row shows what it holds
 *   mode      'on'; 'pending' (the server has not yet said whether recordings are on: the row shows nothing, at its
 *             own height); 'off' (it said no after the row was drawn: the room stays, empty)
 *   locked    the report is being sent or waits to be sent: the row shows what goes and takes no press
 *   className the panel's own class for where the row sits
 *   onChange  ({ attached, hidden, seconds }) whenever what Send would send changes (the fold's row reads it)
 */
export default function RecordingRow({ keeper, mode = 'on', locked = false, className, onChange }) {
  const kept = useSyncExternalStore(keeper.subscribe, keeper.get, keeper.get)
  const { phase, hide, clip, line, off } = kept
  const privacyOn = usePrivacyOn()
  const hold = useHeldPlace()
  const [watching, setWatching] = useState(null)    // { z } while the recording is being watched (z: clipPlayback.js liftAbove)
  // the recording that was here when the row mounted: it is not news, and a screen reader is not told about it
  const [first] = useState(clip)
  const [quiet, setQuiet] = useState(false)         // the member has moved on: "added" is not said again

  const rowRef = useRef(null)
  const addRef = useRef(null)
  const startRef = useRef(null)
  const watchRef = useRef(null)
  const lineRef = useRef(null)
  const inRow = useRef(false)          // focus is in the row (or was, when its control left the page)
  const mine = useRef(false)           // Start was pressed here, and what came of it has not been shown yet
  // Which press of Start is waiting for the recorder's code. A Cancel, or the row leaving the page, makes it void:
  // code that arrives late (a slow connection) must not put the browser's question up after the member backed out.
  const press = useRef(0)
  useEffect(() => () => { press.current += 1 }, [])

  // the recording's address for the first frame and the player (the keeper made it, and takes it back)
  const url = clip?.url || ''
  // said to screen readers only, when a recording the member has just made arrives
  const added = clip && clip !== first && !clip.waited && !quiet ? RECORD_ADDED : ''

  const shown = mode === 'on'
  const attached = shown && !!clip
  const hiddenNow = clip ? clip.hidden !== false : true
  const seconds = clip ? clip.seconds : 0
  const tell = useRef(onChange)
  useLayoutEffect(() => { tell.current = onChange }, [onChange])
  useEffect(() => { tell.current?.({ attached, hidden: hiddenNow, seconds }) }, [attached, hiddenNow, seconds])

  let state = 'button'
  if (mode === 'pending') state = 'waiting'
  else if (mode === 'off') state = 'off'
  else if (clip) state = 'ready'
  else if (off) state = 'gone'
  else if (phase === 'ask' || phase === 'starting') state = 'ask'

  // What the member started here has ended (the panel is back from a recording, or the browser's question was
  // answered with no): focus goes to this state's own control, wherever it was meanwhile (the bar that held it has
  // left the page), and a screen reader is told when there is a recording. A recording that was already here when
  // the row mounted (one that waits to be sent) says nothing and takes no focus.
  const settled = phase === 'idle' || phase === 'ask'
  useLayoutEffect(() => {
    if (!mine.current || !settled) return
    mine.current = false
    inRow.current = true
  }, [settled])

  // The control the member was on has left the page with the state it belonged to: focus goes to this state's own.
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || !inRow.current || watching || !settled) return
    if (row.contains(document.activeElement)) return
    // 'gone' (this browser would not record the tab) has no control left in the row: the line that says why takes
    // the focus, so it is read out and Escape still closes the panel. Never the page's body.
    const target = state === 'ready' ? watchRef.current : state === 'ask' ? startRef.current
      : state === 'gone' ? lineRef.current : addRef.current
    target?.focus?.({ preventScroll: true })
  }, [state, watching, settled])

  const onFocus = () => { inRow.current = true }
  const onBlur = (e) => {
    const row = rowRef.current
    const to = e.relatedTarget
    if (to && row && row.contains(to)) return
    // the window itself lost focus (the browser's own question): the member has not left the row
    if (!to && typeof document.hasFocus === 'function' && !document.hasFocus()) return
    inRow.current = false
  }

  const warm = () => { loadRecorder().catch(() => {}) }

  const openAsk = (e) => {
    if (locked) return
    inRow.current = true
    setQuiet(false)
    hold(e.currentTarget)
    warm()
    keeper.set({ phase: 'ask', line: '', hide: true })
  }
  const cancelAsk = () => {
    if (phase !== 'ask') return
    inRow.current = true
    press.current += 1
    keeper.set({ phase: 'idle', line: '' })
  }
  const start = () => {
    if (locked || phase !== 'ask') return
    inRow.current = true
    mine.current = true
    // ⛔ What the switch SHOWS is what is recorded. With the app's privacy mode on the switch reads on and locked
    // whatever it was set to before, so the recording hides amounts too (the mask reads the keeper, not the switch).
    keeper.set({ line: '', hide: privacyOn ? true : hide })
    press.current += 1
    const mark = press.current
    // (the chunk is here already: it was asked for when the button was pressed, and the browser's question must
    // come from this press)
    loadRecorder().then((m) => {
      // it came late, and the member has cancelled or the panel has closed meanwhile: the browser is not asked
      if (press.current !== mark || keeper.get().phase !== 'ask') { mine.current = false; return }
      m.startRecording(keeper)
    }, () => { mine.current = false; keeper.set({ line: RECORD_FAILED }) })
  }
  const toggleHide = () => {
    if (locked || privacyOn || phase !== 'ask') return
    keeper.set({ hide: !hide })
  }
  const remove = () => {
    if (locked) return
    inRow.current = true
    setQuiet(true)
    setWatching(null)
    keeper.set({ clip: null, line: '', phase: 'idle' })
  }
  const openWatch = () => { if (clip && url) setWatching({ z: liftAbove(rowRef.current) }) }

  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || phase !== 'ask') return
    // the card swaps back to the button; the panel stays
    e.stopPropagation()
    e.preventDefault()
    cancelAsk()
  }

  let content = null
  if (state === 'ready') {
    content = (
      <>
        <button type="button" className={css.thumb} aria-hidden="true" tabIndex={-1} data-recording-thumb=""
          onMouseDown={(e) => e.preventDefault()} onClick={openWatch}>
          {url ? <video className={css.thumbVideo} src={url} muted playsInline preload="metadata" tabIndex={-1} /> : null}
          {url ? <span className={css.play}><UIcon name="play" size={11} gold={false} /></span> : null}
        </button>
        <div className={css.about}>
          <div className={css.first}>
            <span className={css.label}>{RECORD_LABEL}</span>
            {locked ? null : (
              <span className={css.actions}>
                <button ref={watchRef} type="button" className={css.textBtn} aria-label={RECORD_WATCH_NAME} onClick={openWatch}>{RECORD_WATCH}</button>
                <button type="button" className={css.textBtn} aria-label={RECORD_REMOVE_NAME} onClick={remove}>{RECORD_REMOVE}</button>
              </span>
            )}
          </div>
          <span className={css.meta}>
            <span className={css.length}>{clipLength(clip.seconds)}</span>
            <span className={css.sep} aria-hidden="true" />
            {clip.hidden !== false ? RECORD_AMOUNTS_HIDDEN : RECORD_AMOUNTS_SHOWING}
          </span>
        </div>
      </>
    )
  } else if (state === 'ask') {
    const starting = phase === 'starting'
    content = (
      <div className={css.ask} role="group" aria-label={RECORD_ADD} data-recording-ask="">
        <p className={css.aboutLine}>{RECORD_ABOUT}</p>
        <div className={css.hideBlock}>
          <label className={css.hide} data-locked={privacyOn || starting ? '' : undefined}>
            <Switch checked={privacyOn || hide} disabled={privacyOn || starting} className={css.switch}
              checkedClassName={css.switchOn} knobClassName={css.knob} onClick={toggleHide} />
            <span className={css.hideWords}>{HIDE_AMOUNTS}</span>
          </label>
          <p className={css.note}>{privacyOn ? HIDE_AMOUNTS_LOCKED : hide ? RECORD_HIDE_NOTE : RECORD_SHOW_NOTE}</p>
        </div>
        <div className={css.askButtons}>
          {/* never `disabled`: a disabled button drops the focus it holds while the browser asks its question */}
          <button ref={startRef} type="button" className={css.start} aria-disabled={starting ? 'true' : undefined} onClick={start}>
            <span className={css.dot} aria-hidden="true" />
            <span>{starting ? RECORD_ASKING : RECORD_START}</span>
          </button>
          {starting ? null : <button type="button" className={css.quiet} onClick={cancelAsk}>{RECORD_CANCEL}</button>}
        </div>
      </div>
    )
  } else if (state === 'button') {
    content = (
      <button ref={addRef} type="button" className={css.add} aria-disabled={locked ? 'true' : undefined}
        onClick={openAsk} onPointerEnter={warm} onFocus={warm}>
        <span className={css.rec} aria-hidden="true" />
        <span>{RECORD_ADD}</span>
      </button>
    )
  }
  // 'waiting', 'off' and 'gone' draw nothing in the row

  const empty = state === 'waiting' || state === 'off'
  return (
    <div className={[css.wrap, className].filter(Boolean).join(' ')} data-recording-row="" data-state={state}>
      <div ref={rowRef} className={css.row} data-state={state} aria-hidden={empty ? 'true' : undefined}
        onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
        {content}
      </div>
      <p ref={lineRef} role="status" tabIndex={-1} className={css.line}>{shown ? line : ''}</p>
      <p role="status" className={css.srOnly}>{shown ? added : ''}</p>
      {watching && clip && url && shown ? (
        <ClipSheet url={url} onClose={() => setWatching(null)} returnFocusTo={watchRef} zIndex={watching.z} />
      ) : null}
    </div>
  )
}
