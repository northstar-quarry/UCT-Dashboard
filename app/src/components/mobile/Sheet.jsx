import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { trapTabKey } from './useFocusTrap'
import { acquireFullscreenSheet } from './fullscreenSheetAttr'
import { inertBackground, openerLayer, MODAL_Z } from './backgroundInert'
import { useOwnPage } from './ownPage'
import useSheetHistory from './useSheetHistory'
import { motion } from './motionLoader'
import { SheetSkin } from './sheetSkin'
import styles from './Sheet.module.css'

/* Sheet — responsive modal / drawer primitive.
 *
 * Desktop: centered modal. Touch: bottom-sheet (default) or fullscreen.
 * While open, the page behind it is `inert` (backgroundInert.js; only the topmost sheet is live).
 * Use for ALL new modals/drawers/popovers so they behave on mobile.
 *
 * Props:
 *   open               boolean
 *   onClose            () => void
 *   variant            'auto' | 'modal' | 'bottom-sheet' | 'fullscreen' | 'docked'
 *                      'auto' = modal on desktop, bottom-sheet on touch
 *                      'docked' (lane R2, the iPad two-pane): a MODELESS panel docked on the right, between the top
 *                      bar and the tab bar, while the page beside it stays live (no scrim, no inert, no scroll lock,
 *                      no Tab trap, aria-modal false, focus left where it is). It still holds its history entry
 *                      (Back closes it) and still answers Escape while it is the top-most panel. <html> carries
 *                      `data-sheet-docked` while one is open, and the shell makes room for it (Layout.module.css).
 *   title              string | node — sticky header w/ 44px close button
 *   footer             node — sticky footer (optional)
 *   dismissOnBackdrop  default true
 *   lockScroll         default true — locks body scroll while open
 *   maxWidth           desktop modal max width (px or css), default 520
 *   ariaLabel          accessible label when no title
 *   labelledByTitle    opt-in: name the dialog FROM its visible title
 *                      (`aria-labelledby` -> the title element), so the name
 *                      and the heading are one value, never a restated copy.
 *                      Ignored when `ariaLabel` is given or there is no title.
 *                      Off by default, so every other caller is byte-identical.
 *   className          applied to the panel
 *   bodyClassName      applied to the scrolling body, beside the default
 *                      `.body` rules. A caller whose content owns its OWN
 *                      scrolling (a document viewer with a sticky control,
 *                      say) needs the body to be a flex COLUMN that does not
 *                      scroll, so the child can size to the space that is
 *                      actually left. Without a hook here that caller can
 *                      only reach for a percentage height, which resolves
 *                      against the WHOLE body and silently overflows it by
 *                      the height of whatever sits above.
 *   returnFocusTo      opt-in: the element (or a ref to it) that opened this
 *                      sheet, focused again on close. Needed because WebKit
 *                      (iOS Safari, and VoiceOver's double-tap) does NOT focus
 *                      a tapped <button>: `document.activeElement` at open is
 *                      whatever held focus before (often an enclosing sheet's
 *                      panel), so the default restore lands there instead of
 *                      on the opener. Only used while it is still connected;
 *                      otherwise the default restore below runs. Off by
 *                      default, so every other caller is byte-identical.
 *   zIndex             optional: inline-style override for THIS instance's
 *                      backdrop, above the shared --z-modal rung (1000) that
 *                      every other Sheet caller (TickerHubSheet, MoreSheet,
 *                      FiltersSheet, ...) relies on — that rung is the whole
 *                      mobile stack's contract and must NOT move globally.
 *                      Omitted by default, so every existing caller is
 *                      byte-identical. See ChartContextMenu.jsx for why its
 *                      touch bottom-sheet needs one (it can open from inside
 *                      TickerPopup, whose overlay now sits above --z-modal).
 *   backCloses         default true — the sheet holds one history entry while open,
 *                      so Android back, the iOS edge-swipe and the browser's Back
 *                      close it (top-most first) instead of leaving the page
 *                      (useSheetHistory.js). Pass false for a sheet whose open
 *                      state IS a URL, where Back already closes it.
 *
 * The page a sheet opens from can give it its own look (./sheetSkin.js); the variant is on the outermost element for that
 * look to read (`data-sheet-variant`).
 */
// W11-R82 m-1: the anchor's `display: none` is INLINE. `hidden` is only the UA's display:none, and an author rule such as
// `.row > * { display: block }` beats it (recorded four times in this codebase), giving the anchor a box and a gap.
const ANCHOR_STYLE = Object.freeze({ display: 'none' })

export default function Sheet({
  open,
  onClose,
  variant = 'auto',
  title,
  footer,
  children,
  dismissOnBackdrop = true,
  lockScroll = true,
  maxWidth = 520,
  ariaLabel,
  labelledByTitle = false,
  className = '',
  bodyClassName = '',
  returnFocusTo,
  zIndex,
  backCloses = true,
}) {
  const isTouch = useIsTouch()
  const page = useOwnPage()      // the document it opens in: a widget in a window of its own opens its sheets there (ownPage.js)
  const { className: skin = '', ...skinMarks } = useContext(SheetSkin) || {}
  const titleId = useId()
  const nameFromTitle = labelledByTitle && !ariaLabel && title != null
  const panelRef = useRef(null)
  const restoreFocusRef = useRef(null)
  const startY = useRef(0)
  const draggingRef = useRef(false)
  const [dragY, setDragY] = useState(0)
  // The live drag offset, beside the state that paints it: pointerup decides
  // the dismissal from THIS, never inside a state updater (see below).
  const dragYRef = useRef(0)
  // Lane M (top-tier audit round 2). ⛔ THE EXIT ANIMATES A COPY, NEVER THE SHEET. The backdrop's ref cleanup runs
  // as React detaches it, while it is still in the document (whether the sheet closed through `open` or its caller
  // unmounted it): motion.js draws a copy in its place and slides it away. So a close still releases everything in
  // one commit (focus goes back, the page leaves `inert`, the scroll lock and the history entry go) and no caller
  // waits for the dialog to leave. Before motion.js has loaded (the first call fetches it), and under Reduce
  // Motion, the close is instant, exactly as before. ⛔ The logic lives in motion.js, a lazy chunk: this file is on
  // the Notebook's first open, whose byte budget gates promotion.
  const backdropRef = useCallback((el) => {
    motion()?.sheetEnter(el, panelRef)
    return () => motion()?.sheetExit(el, panelRef)
  }, [])

  // ⛔⛔ THE LATEST onClose LIVES IN A REF, AND NOTHING THAT MOVES FOCUS DEPENDS
  // ON ITS IDENTITY. Callers pass `onClose` inline, so it is a new function on
  // every parent render. The focus effect below used to list it as a
  // dependency, so EVERY parent render ran the cleanup (focus back to where it
  // was on open) and the setup again (focus the panel on the next frame).
  // Measured on the deployed build at 386px (G-064 close-out): every keystroke
  // in Ask's question box moved focus to the Ask toggle behind the sheet and
  // then to the panel, which on a phone closes the keyboard after each
  // character. Escape, the backdrop and drag-dismiss
  // read the ref instead, so they always call the caller's LATEST onClose.
  //
  // Assigned in a layout effect, not during render: a render React discards
  // (concurrent rendering, StrictMode) would otherwise leave an uncommitted
  // callback in the ref, and a layout effect runs after commit and before the
  // browser can deliver the next key or pointer event, which a passive effect
  // does not guarantee.
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => { onCloseRef.current = onClose }, [onClose])
  useSheetHistory(open && backCloses, onClose)
  // The caller's named opener (see `returnFocusTo`), read at close through a ref like onClose, so a new element or
  // ref identity never re-runs the focus effect below.
  const returnFocusToRef = useRef(returnFocusTo)
  useLayoutEffect(() => { returnFocusToRef.current = returnFocusTo }, [returnFocusTo])

  // ⛔⛔ WHERE FOCUS WAS BEFORE THE SHEET OPENED IS READ DURING RENDER — the one
  // moment no child of this sheet can have taken it yet. React applies a
  // child's `autoFocus` during COMMIT, before any effect or layout effect of
  // this component runs, so the focus effect below used to record the child's
  // own field as "where focus was" and, on close, focus a field that no longer
  // existed: focus fell to <body>. Measured on the Notebook's "Save view"
  // dialog (wave 8, lane 8A, a11y/focusFlows.test.jsx) — every Sheet with an
  // autoFocus child lost its restore this way. Memoised on `open`, so it is read
  // once per opening (no ref is touched during render); if React ever drops the
  // memo the effect's own fallback is exactly the old behaviour.
  // Rail: Sheet.autoFocus.test.jsx.
  const openerAtRender = useMemo(
    () => (open && page ? page.activeElement : null),
    [open, page],
  )

  // W11-R80: a sheet opened from inside a layer drawn ABOVE the modal rung (TickerPopup's modal, z 8600) is drawn
  // above that layer, not under it. Read once per opening, like `openerAtRender`; a caller's own `zIndex` wins.
  // ⛔ The layer is found from WHERE THIS SHEET IS RENDERED (a hidden anchor left in place while the panel portals to
  // <body>), never from focus: iOS Safari does not focus a tapped button, so `document.activeElement` is <body> there.
  const anchorRef = useRef(null)
  const liftOf = () => {
    const z = openerLayer(anchorRef.current || openerAtRender)?.z
    return Number.isFinite(z) && z >= MODAL_Z ? z + 1 : null
  }
  const [layerZ, setLayerZ] = useState(null)
  useLayoutEffect(() => {
    setLayerZ(open ? liftOf() : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, openerAtRender])
  const backdropZ = zIndex != null ? zIndex : layerZ

  // Resolve effective variant
  const resolved =
    variant === 'auto' ? (isTouch ? 'bottom-sheet' : 'modal') : variant
  const isBottomSheet = resolved === 'bottom-sheet'
  const isDocked = resolved === 'docked'
  // Read by the focus effect, which stays keyed on `open` alone: a docked panel that becomes a sheet (an iPad rotated
  // to portrait) changes how Tab behaves from the next key on, without re-running the open-time focus moves.
  const dockedRef = useRef(isDocked)
  useLayoutEffect(() => { dockedRef.current = isDocked }, [isDocked])

  // Body scroll lock (mirrors MobileNav pattern)
  useEffect(() => {
    if (!open || !lockScroll || isDocked) return
    const prev = page.body.style.overflow
    page.body.style.overflow = 'hidden'
    return () => { page.body.style.overflow = prev }
  }, [open, lockScroll, isDocked, page])

  // A docked panel takes the right of the screen, so the shell narrows <main> while one is open (Layout.module.css).
  useEffect(() => {
    if (!open || !isDocked) return undefined
    const root = page.documentElement
    root.setAttribute('data-sheet-docked', '')
    return () => root.removeAttribute('data-sheet-docked')
  }, [open, isDocked, page])

  // 11.20 walk D6: the page behind the scrim is `inert` while this sheet is open (backgroundInert.js), so neither axe
  // nor a screen reader reads the page the modal covers. ⛔ Declared BEFORE the focus effect: cleanups run in
  // declaration order, so the page is live again before focus is put back on the opener inside it.
  useEffect(() => {
    if (!open || isDocked) return undefined
    // W11-R82: everything under this sheet's scrim is inert; only a keep-live layer drawn above this sheet's own z
    // stays live. The z is worked out here, as the render's (a caller's `zIndex`, else the lift, else the modal rung).
    const z = zIndex != null ? Number(zIndex) : (liftOf() ?? MODAL_Z)
    return inertBackground(panelRef.current?.parentElement || null, Number.isFinite(z) ? z : MODAL_Z)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, openerAtRender, isDocked])

  // Escape to close + focus management
  useEffect(() => {
    if (!open) return
    // The opener captured at render (see openerAtRender); the live value only
    // when there was none -- never a child that took focus during commit.
    const opener = openerAtRender
    restoreFocusRef.current = opener && opener !== page.body && !panelRef.current?.contains(opener)
      ? opener
      : page.activeElement
    // ⛔ THE TOPMOST OPEN SHEET ANSWERS, AND ONLY IT. Sheets nest (a chart
    // pop-out inside the phone earnings modal), every one listens here on the
    // same node, and stopPropagation cannot stop a sibling listener — the
    // OUTER sheet, registered first, would close the whole report. The portals
    // append to <body> in mount order, so the last panel is the top. Both the
    // Escape close and the Tab trap below share this test; two copies of it is
    // how they would drift apart.
    const isTopmost = () => {
      const panels = page.querySelectorAll('[data-sheet-panel]')
      return !panels.length || panels[panels.length - 1] === panelRef.current
    }

    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (!isTopmost()) return
        // Docked beside a live page: Escape belongs to whatever the member is in over there (a menu, a search box, a
        // chart drawing). The pane closes on it only when focus is inside the pane.
        if (dockedRef.current && !panelRef.current?.contains(page.activeElement)) return
        // A list, a menu or a window opened from in here hangs on <body>, over this sheet: Escape pressed there, or in the
        // field or button whose list is open, closes that one and leaves the sheet.
        const over = e.target?.closest?.('[role="dialog"],[role="menu"],[role="listbox"]')
        if (over && !over.contains(panelRef.current) && !panelRef.current?.contains(over)) return
        if (e.target?.closest?.('[role="combobox"][aria-expanded="true"],[aria-haspopup="listbox"][aria-expanded="true"]')) return
        // A menu drawn inside this sheet closes itself: it marks itself, and its button while it is open (NewNoteMenu.jsx).
        if (e.target?.closest?.('[data-own-escape]')) return
        e.stopPropagation()
        onCloseRef.current?.()
        return
      }
      if (e.key !== 'Tab') return

      // ⛔⛔ WITHOUT THIS, TAB WALKS OUT OF THE DIALOG INTO THE PAGE BEHIND IT.
      // `aria-modal="true"` constrains a screen reader's virtual cursor and
      // does NOT constrain Tab — a keyboard user tabbed straight out of the
      // panel into content the modal is covering, with no way back but
      // Shift+Tab through everything. This file's own header and CLAUDE.md
      // both claimed a "focus-trap" that did not exist.
      //
      // ⛔ THE WRAP ITSELF LIVES IN `./useFocusTrap`, NOT HERE. Four other
      // components had hand-copied it (BuilderSheet, IndicatorSettingsDialog,
      // EarningsResearchModal, StatementPanels) and the copies had already
      // drifted — including one gated on `offsetParent`, which is always null
      // in jsdom and silently disables the trap while its tests pass. One
      // implementation, or they drift again.
      const panel = panelRef.current
      if (!panel || !isTopmost() || dockedRef.current) return
      trapTabKey(e, panel)
    }
    page.addEventListener('keydown', onKey, true)
    // Focus the panel for screen readers / Escape handling. ONCE per open:
    // this effect is keyed on `open` alone (see onCloseRef above).
    // ⛔⛔ ONLY WHEN FOCUS IS NOT ALREADY INSIDE THE PANEL. This frame runs AFTER
    // a child's `autoFocus` has focused its field, and an unconditional
    // `panel.focus()` took focus straight back to the panel <div>: measured on a
    // sandbox of the production code (wave 8, 2026-09-26), the Notebook's "Save
    // view" dialog had the panel focused at 0/50/150/600 ms and a member's
    // typing went nowhere until they clicked the field. Every Sheet with an
    // autoFocus child had it (TickerActions, BuilderSheet, CotData, ModelBook,
    // Watchlists, MobileBoardsSheet, MobileIndicatorSheet, ConnectTokenModal,
    // SavedViewEditor, BuilderView). A panel with nothing focused inside still
    // takes focus, so screen-reader and Escape behaviour are unchanged.
    // Rail: Sheet.autoFocus.test.jsx.
    // A docked panel is beside the page, not over it: focus stays where the member is (the list row they picked, so
    // the arrow keys keep walking the list).
    const t = requestAnimationFrame(() => {
      const panel = panelRef.current
      if (panel && !dockedRef.current && !panel.contains(page.activeElement)) panel.focus()
    })
    return () => {
      page.removeEventListener('keydown', onKey, true)
      cancelAnimationFrame(t)
      // ⛔ A caller-named opener wins over the recorded one: on a TAP in WebKit the recorded one is not the opener
      // (a tapped button is never focused there). Independent of the open-time focus logic above, which stays as is.
      const named = returnFocusToRef.current
      const opener = named && typeof named === 'object' && 'current' in named ? named.current : named
      const el = opener && opener.isConnected && typeof opener.focus === 'function' ? opener : restoreFocusRef.current
      // Docked: focus goes back only if it went down with the panel (its ✕, say: the page then holds no focus); a row
      // the member is on elsewhere keeps it. (The panel is already gone here, so this is read from the document.)
      const lost = !page.activeElement || page.activeElement === page.body
      if (dockedRef.current && !lost) return
      if (el && typeof el.focus === 'function') el.focus()
    }
    // `openerAtRender` changes exactly when `open` does (it is memoised on it),
    // so this is still keyed once per open (and the page a sheet opens in never changes).
  }, [open, openerAtRender, page])

  // A fullscreen sheet owns the whole screen, so chrome that floats over the
  // page (the joystick hub) must stand down while it is open. Announced on
  // <html> through a ref-counted attribute — see fullscreenSheetAttr.js.
  useEffect(() => {
    if (!open || resolved !== 'fullscreen') return undefined
    return acquireFullscreenSheet()
  }, [open, resolved])

  // Reset drag offset whenever opened
  useEffect(() => { if (open) { dragYRef.current = 0; setDragY(0) } }, [open])

  // Drag-to-dismiss for bottom sheet (dampened, reuses PullToRefresh math)
  // The grip and (lane M) the header both start a drag. motion.js (once loaded) refuses a drag from a field, tracks
  // the finger's speed so a flick dismisses, and captures the pointer only once it has moved (a tap on the × stays
  // a click on the ×; a touch is captured to what it pressed anyway).
  const onHandlePointerDown = useCallback((e) => {
    if (!isBottomSheet || motion()?.dragStart(e, panelRef) === false) return
    draggingRef.current = true
    startY.current = e.clientY
    dragYRef.current = 0
  }, [isBottomSheet])

  const onHandlePointerMove = useCallback((e) => {
    if (!draggingRef.current) return
    const diff = e.clientY - startY.current
    motion()?.dragMove(e, diff)
    const next = diff > 0 ? diff : diff * 0.25 // resist upward
    dragYRef.current = next
    setDragY(next)
  }, [])

  // ⛔ onClose is called HERE, once, and never inside a state updater. It used
  // to be decided in `setDragY((d) => ...)`; when a pointermove's update was
  // still pending as pointerup landed, React ran that updater during Sheet's
  // RENDER, twice (update rebasing), so the caller's onClose ran twice inside
  // a render with a "Cannot update a component while rendering a different
  // component" warning (G-064 close-out re-review; railed in Sheet.test.jsx).
  const onHandlePointerUp = useCallback((e) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    const dismiss = motion()?.dragEnd(e, dragYRef.current, panelRef) ?? dragYRef.current > 110
    dragYRef.current = 0
    setDragY(0)
    if (dismiss) onCloseRef.current?.()
  }, [])

  if (!open) return null

  // Wave I (DocumentPreviewSheet, the first DESKTOP-triggered fullscreen
  // caller): this ternary only special-cased bottom-sheet, so 'fullscreen'
  // fell into the `maxWidth` branch and got capped to the desktop `modal`
  // width (520px default) -- .panel_fullscreen's own CSS `width:100%` lost
  // to that inline style. Invisible on the ONE prior fullscreen caller
  // (MobileSymbolSheet) because it only ever mounts on touch viewports
  // already narrower than 520px, so the cap was a silent no-op there.
  const panelStyle = isBottomSheet
    ? { transform: dragY ? `translateY(${dragY}px)` : undefined,
        transition: draggingRef.current ? 'none' : undefined }
    : resolved === 'fullscreen'
      ? undefined
      : { maxWidth: typeof maxWidth === 'number' ? `${maxWidth}px` : maxWidth }

  const drag = isBottomSheet && {
    onPointerDown: onHandlePointerDown,
    onPointerMove: onHandlePointerMove,
    onPointerUp: onHandlePointerUp,
    onPointerCancel: onHandlePointerUp,
  }

  return (<>
    {/* W11-R80: where this sheet is rendered, for `openerLayer` (hidden, no box, no name). */}
    <span ref={anchorRef} hidden style={ANCHOR_STYLE} data-sheet-anchor="" />
    {createPortal(
    <div
      ref={backdropRef}
      {...skinMarks}
      data-sheet-variant={resolved}
      className={`${styles.backdrop} ${styles[resolved]}${skin && ` ${skin}`}`}
      style={backdropZ != null ? { zIndex: backdropZ } : undefined}
      onMouseDown={(e) => {
        if (dismissOnBackdrop && !isDocked && e.target === e.currentTarget) onCloseRef.current?.()
      }}
    >
      <div
        ref={panelRef}
        className={`${styles.panel} ${styles[`panel_${resolved}`]} ${className}`}
        role="dialog"
        aria-modal={isDocked ? 'false' : 'true'}
        // A title is a heading, not a name: unless the caller opts in with
        // `labelledByTitle` (the dialog is then named BY its title element), an
        // ariaLabel names it whether or not a title is shown.
        aria-label={ariaLabel || undefined}
        aria-labelledby={nameFromTitle ? titleId : undefined}
        data-sheet-panel=""
        tabIndex={-1}
        style={panelStyle}
      >
        {isBottomSheet && (
          <div className={styles.grip} {...drag}>
            <span className={styles.gripBar} />
          </div>
        )}
        {title != null && (
          <div className={styles.header} data-sheet-head="" {...drag}>
            <div className={styles.title} id={nameFromTitle ? titleId : undefined}>{title}</div>
            <button className={styles.close} onClick={onClose} aria-label="Close">×</button>
          </div>
        )}
        {/* data-sheet-body: the iOS status-bar tap scrolls the top sheet's body (lib/statusBarTap.js) */}
        <div className={`${styles.body} ${bodyClassName}`} data-sheet-body="">{children}</div>
        {footer != null && <div className={styles.footer}>{footer}</div>}
      </div>
    </div>,
    page.body,
  )}
  </>)
}
