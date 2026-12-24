// The picture row of the report panel (Release 3 spec B3, B4): where a picture of the page stands before the member
// sends anything. In the panel's chunk. The capture's code is a chunk of its own, reached by ONE dynamic import
// (loadShotCode); the preview where the member marks the picture is another, loaded on View.
//
// What the row shows:
//   button   "Add a picture" (a quiet button). Pressed, it swaps in place for "Picture of this page" and "Choose a
//            picture"; Escape or focus leaving the row swaps back.
//   taking   an empty frame and "Taking a picture of this page…" (with Cancel when the member asked for it)
//   ready    the thumbnail with the member's marks over it, View and Remove, and "Hide my amounts"
//
// ⛔ PRIVACY. The picture is the member's until they press Send: it is shown here first, it lives in memory only,
// and it is dropped when the panel closes (it shows the page as it was). "Hide my amounts" is ON every time a panel
// opens and is never remembered. Send hands over the FLATTENED picture and nothing else (forSend): a "Hide" box is
// black pixels in the file.
// ⛔ THE ROW NEVER SHIFTS UNDER THE MEMBER. On the automatic path it is 64 px from the panel's first paint and in
// every state after it. On the button path it is 44 px and grows to 64 px once, on the member's own press.
// ⛔ FOCUS. The automatic picture never moves focus (the member is typing). When the member's own press removes the
// control they were on, focus goes to the row's control for the new state, never to the page's body.
import { Suspense, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { DoorBody, DoorBoundary, lazyDoor } from '../lazyDoor'
import Switch from '../ui/Switch'
import UIcon from '../ui/UIcon'
import { emptyBoxes } from './pictureBoxes'
import {
  ADD_CHOOSE, ADD_HINT, ADD_PICTURE, ADD_THIS_PAGE, CHOSEN_BAD, HIDE_AMOUNTS, HIDE_AMOUNTS_LOCKED, PICTURE_ADDED,
  PICTURE_CANCEL, PICTURE_CHOSEN_LABEL, PICTURE_LABEL, PICTURE_REMOVE, PICTURE_REMOVE_NAME, PICTURE_RETAKEN,
  PICTURE_SLOW, PICTURE_TAKING, PICTURE_UNAVAILABLE, PICTURE_VIEW, PICTURE_VIEW_NAME,
} from './reportCopy'
import { noteShot } from './shot/shotPolicy'
import useHeldPlace from './useHeldPlace'
import css from './PictureRow.module.css'

const previewDoor = lazyDoor(() => import('./PicturePreview'))

let shotCode = null
/** The capture's chunk (shot/pageShot.js): fetched on the first need and kept. A failed fetch is tried again. */
function loadShotCode() {
  if (!shotCode) {
    shotCode = import('./shot/pageShot')
    shotCode.catch(() => { shotCode = null })
  }
  return shotCode
}

/** The automatic picture is given up when its code (or the server's say) is not here this long after first paint. */
const CODE_WAIT_MS = 3000
/** What "Choose a picture" asks the device for. */
const CHOSEN_ACCEPT = 'image/png,image/jpeg,image/webp'
/** The thumbnail's frame (the picture fills it, cut at the edges like object-fit: cover). */
const THUMB = Object.freeze({ w: 88, h: 56 })
/** What a stopped capture is remembered as having taken (shot/shotPolicy.js noteShot). */
const STOPPED_MS = Object.freeze({ slow: 2000, auto: 4000, manual: 8000 })

const now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
const privacyIsOn = () => typeof document !== 'undefined' && document.documentElement.dataset.privacy === 'on'

/** Resolves what `promise` resolves, or null once `at` (a performance.now() time) has passed. */
function before(promise, at) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), Math.max(0, at - now()))
    promise.then((v) => { clearTimeout(timer); resolve(v) }, (e) => { clearTimeout(timer); reject(e) })
  })
}

const twoFrames = () => new Promise((resolve) => {
  if (typeof requestAnimationFrame !== 'function') { setTimeout(resolve, 32); return }
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
})

/** The width a panel docked on the right takes: the picture stops at its left edge. 0 when it is not docked. */
function dockedWidth(el) {
  if (typeof document === 'undefined' || !document.documentElement.hasAttribute('data-sheet-docked')) return 0
  const panel = el?.closest?.('[data-sheet-panel]')
  if (!panel) return 0
  return Math.max(0, Math.round(window.innerWidth - panel.getBoundingClientRect().left))
}

/** A Sheet opened from this row must sit above the panel the row is in, when that panel was itself lifted. */
function liftAbove(el) {
  let host = el
  while (host?.parentElement && host.parentElement !== document.body) host = host.parentElement
  const z = host ? parseInt(getComputedStyle(host).zIndex, 10) : NaN
  return Number.isFinite(z) && z >= 1000 ? z + 1 : undefined
}

function watchPrivacy(fn) {
  if (typeof MutationObserver !== 'function' || typeof document === 'undefined') return () => {}
  const watch = new MutationObserver(fn)
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-privacy'] })
  return () => watch.disconnect()
}
/** The app's privacy mode, live (it can be switched while the card is open beside the page). */
const usePrivacyOn = () => useSyncExternalStore(watchPrivacy, privacyIsOn, () => false)

/**
 *   mode      'auto': a picture is taken as the panel opens; 'button': "Add a picture" (shot/shotPolicy.js shotMode)
 *   pending   this device would take one, and the server has not yet said whether it may (ruling R3-3): the row
 *             shows the empty frame meanwhile, so nothing flickers when the answer is yes
 *   tall      the row is 64 px from the first paint (this device is on the automatic path)
 *   className the panel's own class for where the row sits
 *   removed   the member took the automatic picture off earlier in this page session: none is taken by itself
 *   locked    the report is being sent or waits to be sent: the row shows what goes and takes no press
 *   seed      a picture that came back with a report from the offline queue: { blob, width, height, source, hidden }
 *   typedAt   () => when the member last typed in the panel's text box (performance.now()); 0 for never
 *   onChange  ({ shot, hidden, attached }) whenever what Send would send changes (the fold's Picture row reads it)
 *   onRemoved the member removed a picture: remembered with the draft (reportDraft.js setPictureRemoved)
 * The handle: forSend() stops a capture that is not done and answers { shot, picture } for the report that is
 * going: `shot` is the one word the report carries, `picture` is null or { flat, hidden, source, width, height }.
 */
const PictureRow = forwardRef(function PictureRow(
  { mode = 'button', pending = false, tall = false, removed = false, locked = false, seed = null, className, typedAt, onChange, onRemoved }, ref,
) {
  const [phase, setPhase] = useState('idle')            // 'idle' | 'menu' | 'taking'
  const [autoOver, setAutoOver] = useState(false)       // the automatic picture has had its chance
  const [byButton, setByButton] = useState(false)       // the capture in flight was asked for: Cancel shows
  // { blob, width, height, source, hidden, auto }. `hidden`: the member's amounts are hidden in it. A picture of the
  // page is taken hidden every time a panel opens (the switch is never remembered). `auto`: nobody asked for it.
  const [pic, setPic] = useState(null)
  const [url, setUrl] = useState('')
  const [boxes, setBoxes] = useState(emptyBoxes)
  const [grown, setGrown] = useState(tall)
  const [line, setLine] = useState('')                  // the quiet line under the row
  const [added, setAdded] = useState('')                // said to screen readers only
  const [why, setWhy] = useState(removed ? 'removed' : 'none')   // the report's word while there is no picture
  const [pageOff, setPageOff] = useState(false)         // this browser cannot make a picture of the page
  const [viewing, setViewing] = useState(false)
  const privacyOn = usePrivacyOn()
  const hold = useHeldPlace()

  const rowRef = useRef(null)
  const addRef = useRef(null)
  const firstRef = useRef(null)
  const cancelRef = useRef(null)
  const viewRef = useRef(null)
  const switchRef = useRef(null)
  const fileRef = useRef(null)
  const run = useRef(null)            // the AbortController of the capture (or the file) in flight
  const paintedAt = useRef(null)     // when the row first painted (performance.now())
  const autoTried = useRef(false)
  const touched = useRef(false)       // the member has used the row: nothing starts by itself any more
  const inRow = useRef(false)         // focus is in the row (or was, when its control left the page)
  const focusOn = useRef('')          // which control takes focus after the member's own press
  const saidOff = useRef(false)
  const flat = useRef(null)           // { pic, list, promise }: the flattened picture for the boxes as they are
  const alive = useRef(true)
  const typedRef = useRef(typedAt)
  useLayoutEffect(() => { typedRef.current = typedAt }, [typedAt])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      // the panel closed: a capture is stopped and its picture never arrives; nothing is remembered
      run.current?.abort()
      run.current = null
      autoTried.current = false
    }
  }, [])

  // The picture's address for the thumbnail and the preview: made here and taken back here, so it never outlives
  // the picture (or the panel).
  useEffect(() => {
    if (!pic || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { setUrl(''); return undefined }
    const made = URL.createObjectURL(pic.blob)
    setUrl(made)
    return () => { try { URL.revokeObjectURL(made) } catch { /* gone */ } }
  }, [pic])

  // the fold's Picture row says what Send would send
  const shot = pic ? (pic.source === 'chosen' ? 'chosen' : 'page') : why
  const hiddenNow = pic ? pic.source === 'page' && pic.hidden : true
  const tell = useRef(onChange)
  useLayoutEffect(() => { tell.current = onChange }, [onChange])
  useEffect(() => { tell.current?.({ shot, hidden: hiddenNow, attached: !!pic }) }, [shot, hiddenNow, pic])

  /** The flattened picture for the picture and boxes as they are now (made once per change). */
  const flatten = useCallback((picture, list) => {
    const cur = flat.current
    if (cur && cur.pic === picture && cur.list === list) return cur.promise
    const promise = loadShotCode().then((m) => m.flattenPicture(picture.blob, list)).then((b) => b || null, () => null)
    flat.current = { pic: picture, list, promise }
    return promise
  }, [])

  const stop = useCallback(() => {
    run.current?.abort()
    run.current = null
  }, [])

  /** A capture did not give a picture. Only the clock's stops are remembered; an automatic one says nothing. */
  const failed = useCallback((manual, reason, mod) => {
    setPhase('idle')
    setByButton(false)
    if (reason === 'slow' || reason === 'timeout') {
      noteShot({ ms: reason === 'slow' ? STOPPED_MS.slow : manual ? STOPPED_MS.manual : STOPPED_MS.auto, ok: false })
      setWhy('slow')
      if (manual) setLine(PICTURE_SLOW)
      return
    }
    if (reason === 'unsupported' || (reason === 'error' && (mod?.shotErrors?.() ?? 0) >= 2)) {
      setPageOff(true)
      setWhy('unavailable')
      if (manual) { saidOff.current = true; setLine(PICTURE_UNAVAILABLE) }
      return
    }
    if (manual) setLine(PICTURE_SLOW)       // its code did not arrive, or it threw once: one more try is allowed
  }, [])

  /** Takes a picture of the page. `manual`: the member asked for it (no 2 s rule, Cancel, it says why it failed). */
  const capture = useCallback(async ({ manual, hideAmounts, retaken = false, auto = !manual }) => {
    run.current?.abort()
    const ctrl = new AbortController()
    run.current = ctrl
    const mine = () => run.current === ctrl && !ctrl.signal.aborted && alive.current
    setPhase('taking')
    setByButton(manual)
    setLine('')
    setAdded('')
    if (manual) setGrown(true)
    let mod = null
    try {
      const code = loadShotCode().then((m) => Promise.resolve(m.preloadPageShot?.()).then(() => m))
      mod = manual ? await code : await before(code, paintedAt.current + CODE_WAIT_MS)
    } catch { mod = null }
    if (!mine()) return
    if (!manual) setAutoOver(true)
    if (!mod) { run.current = null; failed(manual, 'load', null); return }
    if (!manual) {
      await twoFrames()                // the panel has painted, with focus in its text box
      if (!mine()) return
    }
    const result = await mod.takePageShot({
      hideAmounts, manual, signal: ctrl.signal, typedAt: () => typedRef.current?.() || 0, skipRight: dockedWidth(rowRef.current),
    })
    if (!mine()) return
    run.current = null
    if (!result?.ok) { failed(manual, result?.reason || 'error', mod); return }
    noteShot({ ms: result.ms, ok: true })
    setPic({ blob: result.blob, width: result.width, height: result.height, source: 'page', hidden: result.hideAmounts !== false, auto })
    setBoxes(emptyBoxes())
    setPhase('idle')
    setByButton(false)
    setGrown(true)
    if (retaken) setLine(PICTURE_RETAKEN)
    else setAdded(PICTURE_ADDED)
  }, [failed])

  // The automatic picture: once, as soon as the mode is 'auto' (the server's say can arrive after the first paint).
  useEffect(() => {
    if (paintedAt.current == null) paintedAt.current = now()
    if (mode !== 'auto' || removed || locked || seed || autoTried.current || touched.current) return
    if (now() - paintedAt.current >= CODE_WAIT_MS) return
    autoTried.current = true
    capture({ manual: false, hideAmounts: true })
  }, [mode, removed, locked, seed, capture])
  // Its code, or the server's say, is not here 3 s after the first paint: the row offers the button. Nothing is
  // remembered (the device was not slow: the network was).
  useEffect(() => {
    const timer = setTimeout(() => setAutoOver(true), CODE_WAIT_MS)
    return () => clearTimeout(timer)
  }, [])

  // Warm-up: on the automatic path the capture's code is fetched as the row mounts.
  useEffect(() => {
    if (tall && !removed) loadShotCode().then((m) => m.preloadPageShot?.(), () => {})
  }, [tall, removed])
  const warm = () => { loadShotCode().then((m) => m.preloadPageShot?.(), () => {}) }

  // A picture that came back from the offline queue (the panel was closed while its report waited).
  useEffect(() => {
    if (!seed || touched.current) return
    touched.current = true
    setPic({ blob: seed.blob, width: seed.width, height: seed.height, source: seed.source === 'chosen' ? 'chosen' : 'page', hidden: seed.hidden === true, auto: false })
    setGrown(true)
  }, [seed])

  // Privacy mode switched on over a picture that shows amounts: it is taken again, hidden.
  useEffect(() => {
    if (!privacyOn || locked || !pic || pic.source !== 'page' || pic.hidden) return
    const marked = boxes.boxes.length > 0
    setPic(null)
    setBoxes(emptyBoxes())
    capture({ manual: true, hideAmounts: true, retaken: marked, auto: pic.auto })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [privacyOn])

  // The preview has closed: the flattened picture is made now, so Send finds it ready.
  useEffect(() => {
    if (!viewing && pic) flatten(pic, boxes.boxes)
  }, [viewing, pic, boxes, flatten])

  useImperativeHandle(ref, () => ({
    forSend() {
      // Send before the picture is ready: the capture is stopped, the report goes without one, nothing is said
      // and nothing is remembered. No picture starts by itself after a Send.
      touched.current = true
      if (run.current) {
        stop()
        setPhase('idle')
        setByButton(false)
      }
      if (!pic) { setAutoOver(true); return { shot: why, picture: null } }
      return {
        shot,
        picture: { flat: flatten(pic, boxes.boxes), hidden: hiddenNow, source: pic.source, width: pic.width, height: pic.height },
      }
    },
  }), [pic, boxes, why, shot, hiddenNow, flatten, stop])

  // ── the member's presses ──────────────────────────────────────────────────────────────────────────────────────
  // The automatic picture is on its way from the first paint: its frame shows before its code has even arrived.
  const autoComing = (mode === 'auto' || pending) && !autoOver && !removed && !locked && !seed
  const state = pic ? 'ready' : phase === 'taking' || autoComing ? 'taking' : phase === 'menu' ? 'menu' : 'button'

  // The control the member was on has left the page with the state it belonged to: focus goes to this state's own.
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || !inRow.current || viewing) return
    if (row.contains(document.activeElement)) return
    const want = focusOn.current
    // a retake passes through "taking" (focus on Cancel) on its way back to the switch: the wish is kept until then
    if (state !== 'taking') focusOn.current = ''
    const target = (want === 'switch' && switchRef.current && !switchRef.current.disabled ? switchRef.current : null)
      || (state === 'ready' ? viewRef.current : state === 'taking' ? cancelRef.current : state === 'menu' ? firstRef.current : addRef.current)
    target?.focus?.({ preventScroll: true })
  }, [state, viewing])

  const onFocus = () => { inRow.current = true }
  const onBlur = (e) => {
    const row = rowRef.current
    const to = e.relatedTarget
    if (to && row && row.contains(to)) return
    // the window itself lost focus (the device's file picker, another app): the member has not left the row
    if (!to && typeof document.hasFocus === 'function' && !document.hasFocus()) return
    inRow.current = false
    // focus left the row with the two buttons open: back to "Add a picture"
    if (phase === 'menu' && !pic) setPhase('idle')
  }

  const chooseFile = () => {
    try { fileRef.current?.click() } catch { /* no picker here */ }
  }

  const openAdd = (e) => {
    if (locked) return
    touched.current = true
    inRow.current = true
    setAdded('')
    if (pageOff) {
      // no picture of the page in this browser: straight to the device's own picker, and say why once
      if (!saidOff.current) { saidOff.current = true; setLine(PICTURE_UNAVAILABLE) }
      chooseFile()
      return
    }
    hold(e.currentTarget)
    setLine('')
    setGrown(true)
    setPhase('menu')
  }

  const takeThisPage = () => {
    if (locked) return
    touched.current = true
    inRow.current = true
    capture({ manual: true, hideAmounts: true })
  }

  const cancel = () => {
    inRow.current = true
    stop()
    setPhase('idle')
    setByButton(false)
  }

  const onFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || locked) return
    touched.current = true
    run.current?.abort()
    const ctrl = new AbortController()
    run.current = ctrl
    let out = null
    let loaded = true
    try {
      const mod = await loadShotCode()
      out = await mod.normalizeChosen(file)       // redrawn through a canvas: the file is never sent as it came
    } catch { loaded = false }
    if (run.current !== ctrl || ctrl.signal.aborted || !alive.current) return
    run.current = null
    setPhase('idle')
    setByButton(false)
    if (!out) { setLine(loaded ? CHOSEN_BAD : PICTURE_SLOW); return }
    setPic({ blob: out.blob, width: out.width, height: out.height, source: 'chosen', hidden: false, auto: false })
    setBoxes(emptyBoxes())
    setGrown(true)
    setLine('')
    setAdded('')
  }

  const remove = () => {
    if (locked) return
    inRow.current = true
    touched.current = true
    stop()
    setPic(null)
    setBoxes(emptyBoxes())
    setPhase('idle')
    setLine('')
    setAdded('')
    setWhy('removed')
    // only the picture nobody asked for is remembered as taken off: the next panel does not take another by itself
    if (pic?.auto) onRemoved?.(true)
  }

  const toggleHide = () => {
    if (locked || privacyOn || !pic || pic.source !== 'page') return
    const next = !pic.hidden
    const marked = boxes.boxes.length > 0
    inRow.current = true
    focusOn.current = 'switch'
    setPic(null)
    setBoxes(emptyBoxes())
    setWhy('removed')              // what a report would carry if this retake is cancelled
    capture({ manual: true, hideAmounts: next, retaken: marked, auto: pic.auto })
  }

  const openPreview = () => {
    if (locked || !pic) return
    previewDoor.preload().then(() => { if (alive.current) setViewing(true) }, () => {})
  }
  const closePreview = () => setViewing(false)

  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || phase !== 'menu' || pic) return
    // the two buttons swap back; the panel stays (where the panel is the app's Sheet, its own Escape comes first)
    e.stopPropagation()
    e.preventDefault()
    inRow.current = true
    setPhase('idle')
  }

  // ── what it draws ─────────────────────────────────────────────────────────────────────────────────────────────
  let content = null
  if (state === 'ready') {
    // the picture fills the 88 x 56 frame and is cut at the edges; the marks sit on the picture, not on the frame
    const fit = Math.max(THUMB.w / (pic.width || THUMB.w), THUMB.h / (pic.height || THUMB.h))
    const inner = { width: Math.round((pic.width || THUMB.w) * fit), height: Math.round((pic.height || THUMB.h) * fit) }
    content = (
      <>
        <button type="button" className={css.thumb} aria-hidden="true" tabIndex={-1} data-picture-thumb=""
          onMouseDown={(e) => e.preventDefault()} onClick={openPreview}>
          <span className={css.thumbInner} style={inner}>
            {url ? <img className={css.thumbImg} src={url} alt="" draggable={false} /> : null}
            {boxes.boxes.map((b) => (
              <span key={b.id} className={css.mark} data-tool={b.tool}
                style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
            ))}
          </span>
        </button>
        <div className={css.about}>
          <div className={css.first}>
            <span className={css.label}>{pic.source === 'chosen' ? PICTURE_CHOSEN_LABEL : PICTURE_LABEL}</span>
            {locked ? null : (
              <span className={css.actions}>
                <button ref={viewRef} type="button" className={css.textBtn} aria-label={PICTURE_VIEW_NAME}
                  onClick={openPreview} onPointerEnter={() => { previewDoor.preload().catch(() => {}) }}>{PICTURE_VIEW}</button>
                <button type="button" className={css.textBtn} aria-label={PICTURE_REMOVE_NAME} onClick={remove}>{PICTURE_REMOVE}</button>
              </span>
            )}
          </div>
          {pic.source === 'page' && !locked ? (
            <>
              <label className={css.hide} data-locked={privacyOn ? '' : undefined}>
                <Switch ref={switchRef} checked={privacyOn || pic.hidden} disabled={privacyOn} className={css.switch}
                  checkedClassName={css.switchOn} knobClassName={css.knob} onClick={toggleHide} />
                <span className={css.hideWords}>{HIDE_AMOUNTS}</span>
              </label>
              {privacyOn ? <span className={css.lockedNote}>{HIDE_AMOUNTS_LOCKED}</span> : null}
            </>
          ) : null}
        </div>
      </>
    )
  } else if (state === 'taking') {
    content = (
      <>
        <span className={css.frame} aria-hidden="true" />
        <span className={css.taking}>{PICTURE_TAKING}</span>
        {byButton ? (
          <button ref={cancelRef} type="button" className={css.textBtn} onClick={cancel}>{PICTURE_CANCEL}</button>
        ) : null}
      </>
    )
  } else if (state === 'menu') {
    content = (
      <div className={css.menu}>
        <div className={css.menuButtons}>
          <button ref={firstRef} type="button" className={css.quiet} onClick={takeThisPage}>{ADD_THIS_PAGE}</button>
          <button type="button" className={css.quiet} onClick={chooseFile}>{ADD_CHOOSE}</button>
        </div>
        <span className={css.menuHint}>{ADD_HINT}</span>
      </div>
    )
  } else {
    content = (
      <button ref={addRef} type="button" className={css.add} aria-disabled={locked ? 'true' : undefined}
        onClick={openAdd} onPointerEnter={warm} onFocus={warm}>
        <UIcon name="camera" size={16} gold={false} />
        <span>{ADD_PICTURE}</span>
      </button>
    )
  }

  return (
    <div className={[css.wrap, className].filter(Boolean).join(' ')} data-picture-row="" data-state={state}>
      <div ref={rowRef} className={css.row} data-grown={grown ? '' : undefined} data-state={state}
        onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
        {content}
        <input ref={fileRef} type="file" hidden accept={CHOSEN_ACCEPT} onChange={onFile} data-picture-file="" />
      </div>
      <p role="status" className={css.line}>{line}</p>
      <p role="status" className={css.srOnly}>{added}</p>
      {viewing && pic && url ? (
        <DoorBoundary door={previewDoor} fallback={() => null}>
          <Suspense fallback={null}>
            <DoorBody door={previewDoor} url={url} width={pic.width} height={pic.height} state={boxes} onChange={setBoxes}
              onClose={closePreview} returnFocusTo={viewRef} zIndex={liftAbove(rowRef.current)} />
          </Suspense>
        </DoorBoundary>
      ) : null}
    </div>
  )
})

export default PictureRow
