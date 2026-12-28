// The picture row of the report panel (Release 3 spec B3, B4): where a picture of the page stands before the member
// sends anything. In the panel's chunk. The capture's code is a chunk of its own, reached by ONE dynamic import
// (loadShotCode); the preview where the member marks the picture is another, loaded on View.
//
// What the row shows:
//   button   "Add a picture" (a quiet button). Pressed, it swaps in place for "Picture of this page" and "Choose a
//            picture"; Escape or focus leaving the row swaps back.
//   taking   an empty frame and "Taking a picture of this page…" (with Cancel when the member asked for it)
//   ready    the thumbnail with the member's marks over it, View and Remove, and "Hide my amounts"
//   waiting  nothing at all, at the row's own height: the server has not yet said whether this build may take
//            pictures (ruling R3-3), so the row claims nothing. 3 s at most; then the button.
//   off      the server said no after the row was drawn: its room stays, empty, so nothing in the panel jumps
//
// ⛔ WHAT A REMOUNT MUST NOT LOSE IS NOT KEPT HERE. The panel is a card on a wide window and a sheet at 1024 px or
// narrower, and this row is mounted again when the window crosses that line. The picture, its boxes, "Hide my
// amounts", Remove, and whether the member has used the row all live in the keeper the panel hands down
// (pictureKeeper.js). Once the member has marked, chosen, removed or switched anything, or pressed Send, no picture
// is ever taken by itself again for that open panel. The automatic picture gets one go per open panel.
// ⛔ THE CAPTURE'S CODE IS NOT ASKED FOR BEFORE A PICTURE WILL BE TAKEN: not while the server's say is out, and not
// when it says no. It is fetched when the automatic picture starts, or on the member's own move to the button.
// ⛔ PRIVACY. The picture is the member's until they press Send: it is shown here first, it lives in memory only,
// and it is dropped when the panel closes (it shows the page as it was). "Hide my amounts" is ON every time a panel
// opens and is never remembered. Send hands over the FLATTENED picture and nothing else (forSend): a "Hide" box is
// black pixels in the file.
// ⛔ THE ROW NEVER SHIFTS UNDER THE MEMBER. On the automatic path it is 64 px from the panel's first paint and in
// every state after it. On the button path it is 44 px and grows to 64 px once, on the member's own press.
// ⛔ FOCUS. The automatic picture never moves focus (the member is typing). When the member's own press removes the
// control they were on, focus goes to the row's control for the new state, never to the page's body.
// ⛔ A PICTURE PASTED INTO THE PANEL OR DROPPED ON IT IS A CHOSEN PICTURE (2026-12-26). The panel hands the file to
// `addFile` on the row's handle, which is the road "Choose a picture" takes (takeFile): the same checks, the same
// words when it is not a picture, the same keeper, and no picture is ever taken by itself afterwards. Focus stays
// where the member was (the text box), so the row says the picture is there to a screen reader.
import { Suspense, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { DoorBody, DoorBoundary, lazyDoor } from '../lazyDoor'
import Switch from '../ui/Switch'
import UIcon from '../ui/UIcon'
import { emptyBoxes } from './pictureBoxes'
import { createPictureKeeper } from './pictureKeeper'
import {
  ADD_CHOOSE, ADD_HINT, ADD_PICTURE, ADD_PICTURE_TITLE, ADD_THIS_PAGE, CHOSEN_BAD, CHOSEN_READING, CHOSEN_UNOPENED, HIDE_AMOUNTS,
  HIDE_AMOUNTS_LOCKED, PICTURE_ADDED, PICTURE_CANCEL, PICTURE_CHOSEN_LABEL, PICTURE_LABEL, PICTURE_NOT_TAKEN,
  PICTURE_REMOVE, PICTURE_REMOVE_NAME, PICTURE_RETAKEN, PICTURE_SLOW, PICTURE_TAKING, PICTURE_UNAVAILABLE,
  PICTURE_VIEW, PICTURE_VIEW_NAME, PICTURE_YOURS_ADDED,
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
// A chosen file that is still being redrawn after this long says so under the row (CHOSEN_READING). A large phone
// photo takes seconds (about 3 s for 5 MB, 5 s for 14 MB, the final walk 2026-12-28) and nothing said it was
// working. A small file is done first and says nothing.
const CHOSEN_READING_AFTER_MS = 300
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
 *   mode      'auto': a picture is taken as the panel opens; 'button': "Add a picture" (shot/shotPolicy.js shotMode);
 *             'off': the server said no after this row was drawn: it keeps its room and shows nothing
 *   pending   the server has not yet said whether this build may take pictures (ruling R3-3): the row shows nothing
 *             and claims nothing meanwhile, at its own height, for 3 s at most
 *   tall      the row is 64 px from the first paint (this device is on the automatic path)
 *   className the panel's own class for where the row sits
 *   removed   the member took the automatic picture off earlier in this page session: none is taken by itself
 *   locked    the report is being sent or waits to be sent: the row shows what goes and takes no press
 *   seed      a picture that came back with a report from the offline queue: { blob, width, height, source, hidden }
 *   keeper    the panel's picture keeper (pictureKeeper.js): the row shows what it holds. Without one the row makes
 *             its own, and a remount of the row then starts from nothing
 *   typedAt   () => when the member last typed in the panel's text box (performance.now()); 0 for never
 *   onChange  ({ shot, hidden, attached }) whenever what Send would send changes (the fold's Picture row reads it)
 *   onRemoved the member removed a picture: remembered with the draft (reportDraft.js setPictureRemoved)
 * The handle: forSend() stops a capture that is not done and answers { shot, picture } for the report that is
 * going: `shot` is the one word the report carries, `picture` is null or { flat, hidden, source, width, height }.
 * canAdd() says whether a picture may be handed over right now, and addFile(file, keep) takes one that was pasted
 * or dropped (`keep`: the element under the member's hands, whose place is held as the row grows).
 */
const PictureRow = forwardRef(function PictureRow(
  { mode = 'button', pending = false, tall = false, removed = false, locked = false, seed = null, keeper: given = null, className, typedAt, onChange, onRemoved }, ref,
) {
  const [own] = useState(() => (given ? null : createPictureKeeper({ removed, tall })))
  const keeper = given || own
  // { pic, boxes, why, grown, line, pageOff, autoOver }: what a remount of this row must not lose.
  //   pic      { blob, width, height, source, hidden, auto }. `hidden`: the member's amounts are hidden in it. A picture
  //            of the page is taken hidden every time a panel opens (the switch is never remembered). `auto`: nobody
  //            asked for it.
  //   why      the report's word while there is no picture
  //   pageOff  this browser cannot make a picture of the page
  //   autoOver the automatic picture, or the wait for the server's say, has had its chance
  const kept = useSyncExternalStore(keeper.subscribe, keeper.get, keeper.get)
  const { pic, boxes, why, grown, line, pageOff, autoOver, drops } = kept
  const [phase, setPhase] = useState('idle')            // 'idle' | 'menu' | 'taking'
  const [byButton, setByButton] = useState(false)       // the capture in flight was asked for: Cancel shows
  const [url, setUrl] = useState('')
  const [added, setAdded] = useState('')                // said to screen readers only
  const [viewing, setViewing] = useState(false)
  const privacyOn = usePrivacyOn()
  const hold = useHeldPlace()

  const rowRef = useRef(null)
  const addRef = useRef(null)
  const firstRef = useRef(null)
  const cancelRef = useRef(null)
  const viewRef = useRef(null)
  // the "Hide amounts" row's label: the switch inside it is found from here, since <Switch> takes no ref
  // (components/ui/Switch.rowMode.test.jsx lists every prop a site may pass it)
  const hideRowRef = useRef(null)
  const fileRef = useRef(null)
  const inRow = useRef(false)         // focus is in the row (or was, when its control left the page)
  const focusOn = useRef('')          // which control takes focus after the member's own press
  const alive = useRef(true)
  const typedRef = useRef(typedAt)
  useLayoutEffect(() => { typedRef.current = typedAt }, [typedAt])
  // what the handle reaches for a pasted or dropped file: this render's own takeFile, and whether the row is taking
  const hand = useRef({ take: null, open: false })

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      // The row is leaving the page: the panel closed, or the window crossed 1024 px and the row is mounted again in
      // the panel's other frame. A capture of the PAGE is stopped (the page it was copying has a different panel on
      // it now) and its picture never arrives. An automatic one nobody has touched is tried once more by the row
      // that takes this one's place; one the member asked for says it was not taken. A chosen file is not the
      // page's: it lands in the keeper when it is ready.
      keeper.rowGone(PICTURE_NOT_TAKEN, now() - (keeper.paintedAt ?? now()) < CODE_WAIT_MS)
    }
  }, [keeper])
  // a row mounted by itself looks after its own keeper (the panel looks after the one it hands down)
  useEffect(() => {
    if (!own) return undefined
    own.attach()
    return () => own.release()
  }, [own])

  // The picture's address for the thumbnail and the preview: made here and taken back here, so it never outlives
  // the picture (or the row).
  useEffect(() => {
    if (!pic || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') { setUrl(''); return undefined }
    const made = URL.createObjectURL(pic.blob)
    setUrl(made)
    return () => { try { URL.revokeObjectURL(made) } catch { /* gone */ } }
  }, [pic])

  const off = mode === 'off'
  // the fold's Picture row says what Send would send
  const shot = off ? 'none' : pic ? (pic.source === 'chosen' ? 'chosen' : 'page') : why
  const hiddenNow = pic ? pic.source === 'page' && pic.hidden : true
  const attached = !!pic && !off
  const tell = useRef(onChange)
  useLayoutEffect(() => { tell.current = onChange }, [onChange])
  useEffect(() => { tell.current?.({ shot, hidden: hiddenNow, attached }) }, [shot, hiddenNow, attached])

  /** The flattened picture for the picture and boxes as they are now (made once per change). */
  const flatten = useCallback((picture, list) => {
    const cur = keeper.flat
    if (cur && cur.pic === picture && cur.list === list) return cur.promise
    const promise = loadShotCode().then((m) => m.flattenPicture(picture.blob, list)).then((b) => b || null, () => null)
    keeper.flat = { pic: picture, list, promise }
    return promise
  }, [keeper])

  /** A capture did not give a picture. Only the clock's stops are remembered; an automatic one says nothing.
   *  Each reason gets its own true sentence: "took too long" is said only when the clock stopped it. */
  const failed = useCallback((manual, reason, mod) => {
    setPhase('idle')
    setByButton(false)
    if (reason === 'slow' || reason === 'timeout') {
      noteShot({ ms: reason === 'slow' ? STOPPED_MS.slow : manual ? STOPPED_MS.manual : STOPPED_MS.auto, ok: false })
      keeper.set(manual ? { why: 'slow', line: PICTURE_SLOW } : { why: 'slow' })
      return
    }
    // 'unmasked': the copy could not be masked (shot/pageShot.js fails closed): no picture of the page here
    if (reason === 'unsupported' || reason === 'unmasked' || (reason === 'error' && (mod?.shotErrors?.() ?? 0) >= 2)) {
      if (manual) keeper.saidOff = true
      keeper.set(manual ? { pageOff: true, why: 'unavailable', line: PICTURE_UNAVAILABLE } : { pageOff: true, why: 'unavailable' })
      return
    }
    // its code did not arrive, or it threw once: one more try is allowed, and nothing here was about time
    if (manual) keeper.set({ line: PICTURE_NOT_TAKEN })
  }, [keeper])

  /** Takes a picture of the page. `manual`: the member asked for it (no 2 s rule, Cancel, it says why it failed). */
  const capture = useCallback(async ({ manual, hideAmounts, retaken = false, auto = !manual }) => {
    keeper.stop()
    const ctrl = new AbortController()
    const flight = { ctrl, kind: 'page', auto: !manual }
    keeper.run = flight
    const mine = () => keeper.run === flight && !ctrl.signal.aborted
    setPhase('taking')
    setByButton(manual)
    setAdded('')
    keeper.set(manual ? { line: '', grown: true } : { line: '' })
    let mod = null
    try {
      const code = loadShotCode().then((m) => Promise.resolve(m.preloadPageShot?.()).then(() => m))
      mod = manual ? await code : await before(code, keeper.paintedAt + CODE_WAIT_MS)
    } catch { mod = null }
    if (!mine()) return
    if (!manual) keeper.set({ autoOver: true })
    if (!mod) { keeper.run = null; failed(manual, 'load', null); return }
    if (!manual) {
      await twoFrames()                // the panel has painted, with focus in its text box
      if (!mine()) return
    }
    const result = await mod.takePageShot({
      hideAmounts, manual, signal: ctrl.signal, typedAt: () => typedRef.current?.() || 0, skipRight: dockedWidth(rowRef.current),
    })
    if (!mine()) return
    keeper.run = null
    if (!result?.ok) { failed(manual, result?.reason || 'error', mod); return }
    noteShot({ ms: result.ms, ok: true })
    keeper.flat = null
    keeper.set({
      pic: { blob: result.blob, width: result.width, height: result.height, source: 'page', hidden: result.hideAmounts !== false, auto },
      boxes: emptyBoxes(), grown: true, line: retaken ? PICTURE_RETAKEN : '',
    })
    setPhase('idle')
    setByButton(false)
    if (!retaken) setAdded(PICTURE_ADDED)
  }, [failed, keeper])

  // The automatic picture: once per open panel, as soon as the mode is 'auto' (the server's say can arrive after
  // the first paint). Never once the member has used the row, and never over a picture that is already there.
  useEffect(() => {
    if (keeper.paintedAt == null) keeper.paintedAt = now()
    if (mode !== 'auto' || removed || locked || seed || keeper.autoTried || keeper.touched || keeper.get().pic) return
    if (now() - keeper.paintedAt >= CODE_WAIT_MS) return
    keeper.autoTried = true
    capture({ manual: false, hideAmounts: true })
  }, [mode, removed, locked, seed, capture, keeper])
  // Its code, or the server's say, is not here 3 s after the first paint: the row offers the button. Nothing is
  // remembered (the device was not slow: the network was).
  useEffect(() => {
    if (keeper.get().autoOver) return undefined
    const left = Math.max(0, (keeper.paintedAt ?? now()) + CODE_WAIT_MS - now())
    const timer = setTimeout(() => keeper.set({ autoOver: true }), left)
    return () => clearTimeout(timer)
  }, [keeper])

  // The capture's code is fetched ahead only on the member's own move to the button, and only once the server has
  // said pictures are on (after 3 s with no answer the button shows, and its code still waits for the press). The
  // automatic picture fetches it as it starts.
  const warm = () => {
    if (pending || off) return
    loadShotCode().then((m) => m.preloadPageShot?.()).catch(() => {})
  }

  // A picture that came back from the offline queue (the panel was closed while its report waited).
  useEffect(() => {
    if (!seed || keeper.touched) return
    keeper.touched = true
    keeper.flat = null
    keeper.set({
      pic: { blob: seed.blob, width: seed.width, height: seed.height, source: seed.source === 'chosen' ? 'chosen' : 'page', hidden: seed.hidden === true, auto: false },
      grown: true,
    })
  }, [seed, keeper])

  // The server said no after the row was drawn: whatever it held or was doing is let go.
  useEffect(() => {
    if (!off) return
    keeper.stop()
    keeper.flat = null
    keeper.set({ pic: null, boxes: emptyBoxes(), line: '' })
    setPhase('idle')
    setByButton(false)
    setViewing(false)
  }, [off, keeper])

  // Another member took the page (pictureKeeper.js dropPictures): the keeper is empty, and the row lets go too.
  useEffect(() => {
    if (!drops) return
    setPhase('idle')
    setByButton(false)
    setViewing(false)
    setAdded('')
  }, [drops])

  // Privacy mode switched on over a picture that shows amounts: it is taken again, hidden.
  useEffect(() => {
    if (!privacyOn || locked || !pic || pic.source !== 'page' || pic.hidden) return
    const marked = boxes.boxes.length > 0
    keeper.flat = null
    keeper.set({ pic: null, boxes: emptyBoxes() })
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
      keeper.touched = true
      if (keeper.run) {
        keeper.stop()
        setPhase('idle')
        setByButton(false)
      }
      if (off) return { shot: 'none', picture: null }
      if (!pic) { keeper.set({ autoOver: true }); return { shot: why, picture: null } }
      return {
        shot,
        picture: { flat: flatten(pic, boxes.boxes), hidden: hiddenNow, source: pic.source, width: pic.width, height: pic.height },
      }
    },
    // Not while the report is going or waits, and not before the server has said pictures are on (ruling R3-3).
    canAdd: () => hand.current.open === true,
    addFile: (file, keep = null) => (hand.current.take ? hand.current.take(file, keep) : Promise.resolve(false)),
  }), [pic, boxes, why, shot, hiddenNow, off, flatten, keeper])

  // ── the member's presses ──────────────────────────────────────────────────────────────────────────────────────
  // The server's say is still out: the row claims nothing (no frame, no words, no button) and keeps its height.
  const quiet = pending && !autoOver && !pic && phase === 'idle' && !locked && !seed
  // The automatic picture is on its way from the moment the mode is 'auto': its frame shows before its code arrives.
  const autoComing = mode === 'auto' && !autoOver && !removed && !locked && !seed && !keeper.touched
  let state = 'button'
  if (off) state = 'off'
  else if (pic) state = 'ready'
  else if (phase === 'taking') state = 'taking'
  else if (quiet) state = 'waiting'
  else if (autoComing) state = 'taking'
  else if (phase === 'menu') state = 'menu'

  // The control the member was on has left the page with the state it belonged to: focus goes to this state's own.
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || !inRow.current || viewing) return
    if (row.contains(document.activeElement)) return
    const want = focusOn.current
    // a retake passes through "taking" (focus on Cancel) on its way back to the switch: the wish is kept until then
    if (state !== 'taking') focusOn.current = ''
    const hideSwitch = hideRowRef.current ? hideRowRef.current.querySelector('button[role="switch"]') : null
    const target = (want === 'switch' && hideSwitch && !hideSwitch.disabled ? hideSwitch : null)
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
    keeper.touched = true
    inRow.current = true
    setAdded('')
    if (pageOff) {
      // no picture of the page in this browser: straight to the device's own picker, and say why once
      if (!keeper.saidOff) { keeper.saidOff = true; keeper.set({ line: PICTURE_UNAVAILABLE }) }
      chooseFile()
      return
    }
    hold(e.currentTarget)
    keeper.set({ line: '', grown: true })
    setPhase('menu')
  }

  const takeThisPage = () => {
    if (locked) return
    keeper.touched = true
    inRow.current = true
    capture({ manual: true, hideAmounts: true })
  }

  const cancel = () => {
    inRow.current = true
    keeper.stop()
    setPhase('idle')
    setByButton(false)
  }

  /**
   * A file the member handed over, by any road: "Choose a picture", a paste into the panel, a drop on it. One road
   * for all three, so the checks, the words and the keeper are the same, and no picture is taken by itself after it.
   * `keep`: set for a paste or a drop. No control of the row was pressed and focus is still in the text box, so the
   * box's place is held as the row grows, and a screen reader is told the picture is there. Resolves true when the
   * row now shows the picture.
   */
  const takeFile = async (file, keep = null) => {
    if (!file || locked || state === 'waiting' || state === 'off') return false
    keeper.touched = true
    keeper.stop()
    const ctrl = new AbortController()
    const flight = { ctrl, kind: 'file', auto: false }
    keeper.run = flight
    let out = null
    // a PNG, JPEG or WebP that still gives no picture could not be opened; anything else is not a picture we take
    const rightKind = CHOSEN_ACCEPT.split(',').includes(String(file.type || '').toLowerCase())
    let opened = true
    const slow = setTimeout(() => { if (keeper.run === flight) keeper.set({ line: CHOSEN_READING }) }, CHOSEN_READING_AFTER_MS)
    try {
      const mod = await loadShotCode()
      out = await mod.normalizeChosen(file)       // redrawn through a canvas: the file is never sent as it came
    } catch { opened = false } finally { clearTimeout(slow) }
    // (the row may have been mounted again meanwhile: the file belongs to the panel, and lands in its keeper)
    if (keeper.run !== flight || ctrl.signal.aborted) {
      // it was stopped and nothing took its place: "getting it ready" is no longer true. (Another file or a picture
      // of the page that took its place owns the line now.)
      if (!keeper.run && keeper.get().line === CHOSEN_READING) keeper.set({ line: '' })
      return false
    }
    keeper.run = null
    if (keep) hold(keep)
    setPhase('idle')
    setByButton(false)
    setAdded('')
    // not a picture this build can use, or one that could not be read: each says so in its own words
    if (!out) { keeper.set({ line: opened && !rightKind ? CHOSEN_BAD : CHOSEN_UNOPENED }); return false }
    keeper.flat = null
    keeper.set({
      pic: { blob: out.blob, width: out.width, height: out.height, source: 'chosen', hidden: false, auto: false },
      boxes: emptyBoxes(), grown: true, line: '',
    })
    if (keep) setAdded(PICTURE_YOURS_ADDED)
    return true
  }
  useLayoutEffect(() => {
    hand.current = { take: takeFile, open: !locked && state !== 'waiting' && state !== 'off' }
  })

  const onFile = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    takeFile(file)
  }

  const remove = () => {
    if (locked) return
    inRow.current = true
    keeper.touched = true
    const wasAuto = pic?.auto
    keeper.stop()
    keeper.flat = null
    keeper.set({ pic: null, boxes: emptyBoxes(), line: '', why: 'removed' })
    setPhase('idle')
    setAdded('')
    // only the picture nobody asked for is remembered as taken off: the next panel does not take another by itself
    if (wasAuto) onRemoved?.(true)
  }

  const toggleHide = () => {
    if (locked || privacyOn || !pic || pic.source !== 'page') return
    const next = !pic.hidden
    const marked = boxes.boxes.length > 0
    inRow.current = true
    focusOn.current = 'switch'
    keeper.touched = true
    keeper.flat = null
    // (why: what a report would carry if this retake is cancelled)
    keeper.set({ pic: null, boxes: emptyBoxes(), why: 'removed' })
    capture({ manual: true, hideAmounts: next, retaken: marked, auto: pic.auto })
  }

  /** The member's marks, from the preview: kept with the picture, above this row. */
  const setBoxes = useCallback((next) => {
    keeper.touched = true
    keeper.set({ boxes: next })
  }, [keeper])

  const openPreview = () => {
    if (locked || !pic) return
    keeper.touched = true          // the member has looked at this picture: no other takes its place by itself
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
              <label ref={hideRowRef} className={css.hide} data-locked={privacyOn ? '' : undefined}>
                <Switch checked={privacyOn || pic.hidden} disabled={privacyOn} className={css.switch}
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
  } else if (state === 'button') {
    content = (
      <button ref={addRef} type="button" className={css.add} aria-disabled={locked ? 'true' : undefined}
        title={ADD_PICTURE_TITLE} onClick={openAdd} onPointerEnter={warm} onFocus={warm}>
        <UIcon name="camera" size={16} gold={false} />
        <span>{ADD_PICTURE}</span>
      </button>
    )
  }
  // 'waiting' and 'off' draw nothing: the row is there for its height alone

  const empty = state === 'waiting' || state === 'off'
  return (
    <div className={[css.wrap, className].filter(Boolean).join(' ')} data-picture-row="" data-state={state}>
      <div ref={rowRef} className={css.row} data-grown={grown ? '' : undefined} data-state={state}
        aria-hidden={empty ? 'true' : undefined} onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown}>
        {content}
        {empty ? null : (
          <input ref={fileRef} type="file" hidden accept={CHOSEN_ACCEPT} onChange={onFile} data-picture-file="" />
        )}
      </div>
      <p role="status" className={css.line}>{off ? '' : line}</p>
      <p role="status" className={css.srOnly}>{off ? '' : added}</p>
      {viewing && pic && url && !off ? (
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
