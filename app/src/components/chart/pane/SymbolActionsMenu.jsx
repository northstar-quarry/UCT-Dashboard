import { Fragment, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { menusOfPage } from '../menusOf'
import { BoardVisibilityContext } from '../boardVisibility'

// The /charts chart widget's symbol menu: a small ▾ right after the company name that
// opens a dropdown of the symbol's context actions (leveraged-ETF switcher, ETF holdings).
// Owner 11-11: shown inline these crowded the title row.
//
// The dropdown is portaled to the button's own document (works in popped-out windows) and
// positioned `fixed`, because the header is overflow-hidden. Its CONTENT stays mounted while
// closed (just hidden): the View Holdings control owns the holdings panel it opens (and the
// UCT Agent's holdings door), so unmounting it on close would close that panel too.
//
// ⭐ (2026-11-30, zero shifts: the cold tfBar +26 px) THE SLOT IS ALWAYS THERE. The caret used to mount only once the
// symbol was known to have actions (its leveraged family and the ETF list are fetched), 1.3-2.6 s after the first paint
// on a cold profile, pushing the timeframe strip 26 px right on every cold open (diag 46357584759). `inert`: the caret
// keeps its exact box but is invisible, disabled, out of the tab order and hidden from assistive tech, with no menu.
// ⭐ (2026-12-01, zero-network C1) the real-user interaction instrument (lib/interactionSpeed.js) is told which
// interaction this was through its global, never an import (it lives in the after-load beacon chunk). The type codes are
// RUM_TYPES indexes; interactionSpeed.test pins the literals. No instrument on the page: nothing is marked.
const RUM_MENU = 5
const markRum = (type) => { try { window.__uctInteractionSpeed?.mark?.(type) } catch { /* a measurement only */ } }

// ⚡ (2026-12-14, the flip floor) A DOUBLE-BUFFERED CHART'S HIDDEN LAYER KEEPS ITS MENU: each layer carries its own
// symbol's actions (ChartWidget `layerActions`), so a flip no longer takes them away from the layer it hides (that was an
// unmount, and a mount on the layer it shows, inside the press). What the unmount also did, this does: once the menu has
// been USED (opened) since its rows last mounted, the layer (or board) going hidden closes it and mounts its rows afresh,
// so nothing it opened (the leveraged family's panel) stays on screen over the chart now in front. A menu never opened
// costs a flip nothing (one listener's check).
export default function SymbolActionsMenu({ children, styles, themeVars = null, label = 'More for this symbol', inert = false }) {
  const [openState, setOpen] = useState(false)
  const vis = useContext(BoardVisibilityContext)
  const usedRef = useRef(false)
  const [rowsGen, setRowsGen] = useState(0)
  useEffect(() => {
    if (!vis || typeof vis.subscribe !== 'function') return undefined
    return vis.subscribe(() => {
      if (!usedRef.current || vis.state === 'visible') return
      usedRef.current = false
      setOpen(false)
      setRowsGen((g) => g + 1)
    })
  }, [vis])
  // an inert slot can hold no open menu (actions gone, or never known), and (review of #3413, N1) going inert CLOSES it:
  // the menu does not reopen when actions come back (state adjusted in render, React's pattern for a prop change)
  const [wasInert, setWasInert] = useState(inert)
  if (wasInert !== inert) {
    setWasInert(inert)
    if (inert && openState) setOpen(false)
  }
  const open = openState && !inert
  const [pos, setPos] = useState(null)
  const [target, setTarget] = useState(null)
  const btnRef = useRef(null)
  // Portal target = the button's own document (a popped-out window has its own body).
  const setBtn = (el) => {
    btnRef.current = el
    const body = el?.ownerDocument?.body || null
    if (body && body !== target) setTarget(body)
  }

  useLayoutEffect(() => {
    const btn = btnRef.current
    if (!open || !btn) return undefined
    const win = btn.ownerDocument.defaultView || window
    const place = () => {
      const r = btn.getBoundingClientRect()
      const W = 300
      setPos({ top: Math.round(r.bottom + 6), left: Math.round(Math.max(8, Math.min(r.left - 10, win.innerWidth - W - 8))) })
    }
    place()
    win.addEventListener('resize', place)
    win.addEventListener('scroll', place, true)
    return () => { win.removeEventListener('resize', place); win.removeEventListener('scroll', place, true) }
  }, [open])

  // Close on an outside click or Escape. Clicks inside the dropdown — or inside a menu /
  // panel one of its controls portals out (the leveraged-ETF list is role="menu") — stay.
  useEffect(() => {
    if (!open) return undefined
    const doc = btnRef.current?.ownerDocument || document
    const onDown = (e) => {
      if (btnRef.current?.contains(e.target)) return
      if (e.target.closest?.('[data-symbol-actions-menu], [role="menu"], [role="dialog"]')) return
      setOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    doc.addEventListener('mousedown', onDown, true)
    doc.addEventListener('keydown', onKey)
    return () => { doc.removeEventListener('mousedown', onDown, true); doc.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className={`${styles.symbolActionsCaret} charts-no-drag`}
        aria-haspopup={inert ? undefined : 'true'}
        aria-expanded={inert ? undefined : open}
        aria-label={inert ? undefined : label}
        aria-hidden={inert ? 'true' : undefined}
        title={inert ? undefined : label}
        disabled={inert}
        tabIndex={inert ? -1 : undefined}
        data-inert={inert ? '' : undefined}
        style={inert ? { visibility: 'hidden' } : undefined}
        data-guide={inert ? undefined : 'chart.symbolActions'}
        onClick={inert ? undefined : () => { markRum(RUM_MENU); usedRef.current = true; setOpen((o) => !o) }}
      >
        <svg width="10" height="7" viewBox="0 0 10 6" aria-hidden="true">
          <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {target && !inert && createPortal(
        <div
          data-symbol-actions-menu=""
          data-menus={menusOfPage()}
          className={styles.symbolActionsMenu}
          role="group"
          aria-label={label}
          hidden={!open || !pos}
          style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, ...(menusOfPage() ? null : themeVars) }}
        >
          <Fragment key={rowsGen}>{children}</Fragment>
        </div>,
        target,
      )}
    </>
  )
}
