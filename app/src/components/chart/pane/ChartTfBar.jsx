import { useEffect, useRef, useState } from 'react'
import TimeframeMenu from '../../../pages/charts/widgets/TimeframeMenu'
import useFollowButton from '../../../hooks/useFollowButton'
import { afterPaint } from '../../../utils/afterPaint'

// Timeframe buttons + the more-timeframes chevron. Owns only the menu's
// open/anchor state; favorites and custom intervals are the host's.
// `showMenu={false}` drops the ⌄ overflow entirely. A host that hands us an
// explicit timeframe set has decided which intervals it supports — leaving the
// chevron would let the user pick one the host never offered, silently
// defeating the lock (Journal is Daily/Weekly by design, for example).
// ⭐ acceptance 2026-10-29: the product guide's "chart.timeframe" target is the timeframe buttons and the ⌄ arrow ONLY —
// the bar also carries the host's own controls (`children`: the info row, date, settings), which the highlight must not
// cover. The group keeps its natural width (never shrinks), so the bar still overflows — and sheds a button into the ⌄
// menu — exactly as before; its gap is the bar's own.
// ⭐ (2026-12-01, zero-network C1) the real-user interaction instrument (lib/interactionSpeed.js) is told which
// interaction this was through its global, never an import (it lives in the after-load beacon chunk). The type codes are
// RUM_TYPES indexes; interactionSpeed.test pins the literals. No instrument on the page: nothing is marked.
const RUM_TF = 3
const RUM_MENU = 5
const markRum = (type) => { try { window.__uctInteractionSpeed?.mark?.(type) } catch { /* a measurement only */ } }
const TF_GROUP = { display: 'flex', alignItems: 'center', gap: 'inherit', flex: '0 0 auto' }
/** ⚡ (2026-12-03, the owner's locked D chart: D -> 30m / 15m prepared on the press but not reported by the release,
 *  'shadow-unreported') THE MOUSE RESTING ON A TIMEFRAME BUTTON this long names it too: a hand rests 150-300 ms before it
 *  presses, so the preparation starts that much earlier. A pass over the bar names nothing (the rest is cancelled when the
 *  pointer leaves or moves on); a name with no press expires as a pressed one does (useDoubleBuffer TF_INTENT_MS). */
export const TF_HOVER_REST_MS = 80
/** ⚡ (2026-12-30) THE MOUSE ON THE BUTTONS this long names them all (`onTfsNear`): on its way across the row it names none. */
export const TFS_NEAR_MS = 40
/** (2026-12-30) ...and with them the menu's, which the arrow beside them opens: a chart too narrow for its buttons keeps the others there, and the
 *  way to the arrow and down the menu is longer than a connection takes. These five are all there are (a custom one is drawn from one of them). */
const MENU_TFS = ['1', '5', '15', '30', '60']

// ⚡ (2026-12-03) `onTfIntent(code)`: a LEFT MOUSE PRESS on a timeframe button, before its click (~80-120 ms later): the
// double buffer prepares that timeframe in its hidden layer so the click flips (useDoubleBuffer `prepareTf`)
// ⚡⚡ (2026-12-30) `onTfsNear(codes)`: THE MOUSE IS ON THE BUTTONS, so one of them is about to be pressed: every timeframe of the row,
// TFS_NEAR_MS after it came (at once when a button goes down), and again at each button it moves to. The host puts their current
// candles on the live stream (data/barStore/prefetch `tfsAhead`). ⛔ A mouse only: a finger is on the button when it presses it.
// ⭐ (2027-01-02) `onChosen(from)`: a timeframe was chosen with the mouse, or in the menu. Called after the frame that shows the press: the host
// gives the keyboard back to its chart (chart/keysToChart.js). `from`: what held it at the press. A button pressed with the keyboard says nothing.
export default function ChartTfBar({ tf, visibleTfs, onTf, onTfIntent = null, onTfsNear = null, onChosen = null, menu = {}, showMenu = true, styles, children, rootRef = null, pending = false }) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState(null)
  // the pick's deferred close (below): a chevron press inside its frame, or the bar leaving, cancels it, so a reopen made
  // in that window stays open
  const pendingCloseRef = useRef(null)
  const cancelPendingClose = () => { pendingCloseRef.current?.(); pendingCloseRef.current = null }
  useEffect(() => cancelPendingClose, [])
  // the resting pointer's timer (TF_HOVER_REST_MS): one at a time, gone when the pointer leaves, presses or the bar unmounts
  const restRef = useRef(0)
  const cancelRest = () => { if (restRef.current) { clearTimeout(restRef.current); restRef.current = 0 } }
  const armRest = (code) => { cancelRest(); restRef.current = setTimeout(() => { restRef.current = 0; onTfIntent?.(code) }, TF_HOVER_REST_MS) }
  useEffect(() => cancelRest, [])
  const nearRef = useRef({ timer: 0, told: false })
  const tellNear = () => { const n = nearRef.current; clearTimeout(n.timer); n.timer = 0; n.told = true; onTfsNear?.([...new Set([...visibleTfs.map(([code]) => code), ...(showMenu ? MENU_TFS : [])])]) }
  const leaveNear = () => { const n = nearRef.current; clearTimeout(n.timer); n.timer = 0; n.told = false }
  const overNear = (e) => {
    const n = nearRef.current
    if (e.pointerType !== 'mouse') return
    if (n.told) tellNear()
    else if (!n.timer) n.timer = setTimeout(tellNear, TFS_NEAR_MS)
  }
  useEffect(() => leaveNear, [])
  const moreRef = useRef(null)
  useFollowButton(open, moreRef, () => setAnchor(moreRef.current.getBoundingClientRect()), () => setOpen(false))
  return (
    // data-guide: stable targets for UCT Agent's product guide (agent/guide/registry.js) — no behaviour
    <div ref={rootRef} className={styles.tfBar}>
      <div style={TF_GROUP} data-guide="chart.timeframe"
        onPointerOver={onTfsNear ? overNear : undefined}
        onPointerLeave={onTfsNear ? leaveNear : undefined}
        onPointerDown={onTfsNear ? (e) => { if (e.button === 0 && e.pointerType === 'mouse') tellNear() } : undefined}>
        {visibleTfs.map(([code, label]) => (
          <button
            key={code}
            type="button"
            className={`${styles.tfBtn} ${tf === code ? styles.tfBtnActive : ''} ${tf === code && pending ? (styles.tfBtnPending || '') : ''}`}
            // (follow-up of #3033) the pressed timeframe whose chart still shows the previous frame: pending, not painted
            data-pending={tf === code && pending ? 'true' : undefined}
            aria-busy={tf === code && pending ? 'true' : undefined}
            onPointerDown={onTfIntent ? (e) => { cancelRest(); if (e.button === 0 && e.pointerType === 'mouse' && tf !== code) onTfIntent(code) } : undefined}
            onPointerEnter={onTfIntent ? (e) => { if (e.pointerType === 'mouse' && tf !== code) armRest(code) } : undefined}
            onPointerLeave={onTfIntent ? cancelRest : undefined}
            onClick={(e) => {
              const from = e.currentTarget
              markRum(RUM_TF); onTf(code)
              if (onChosen && e.detail > 0) afterPaint(() => onChosen(from))   // (`detail`: 0 is the keyboard's click)
            }}
          >{label}</button>
        ))}
        {showMenu && (
          <button
            ref={moreRef}
            type="button"
            className={`${styles.tfBtn} ${pending && !visibleTfs.some(([c]) => c === tf) ? (styles.tfBtnPending || '') : ''}`}
            // (review of #3074) a pending CUSTOM timeframe (not on the bar) marks the menu trigger it was picked from
            data-pending={pending && !visibleTfs.some(([c]) => c === tf) ? 'true' : undefined}
            // Flex-center the chevron: the old "⌄" text glyph rendered low in its
            // line-box (owner: "arrow sits near the bottom"). An inline SVG centered by
            // flex sits dead-center regardless of which host's styles module is passed.
            style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
            title="More timeframes"
            aria-label="More timeframes"
            data-guide="chart.timeframeMore"
            onClick={(e) => { cancelPendingClose(); markRum(RUM_MENU); setAnchor(e.currentTarget.getBoundingClientRect()); setOpen(v => !v) }}
          >
            <svg width="9" height="6" viewBox="0 0 10 6" aria-hidden="true">
              <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
      {showMenu && open && (
        <TimeframeMenu
          tf={tf}
          // ⚡ (2026-12-02, the timeframe press: cloud rig 46967344880) THE MENU CLOSES AFTER THE FRAME THAT SHOWS THE PICK.
          // Closed in the press, its ~134-element portal left the document in the commit the member waits on (removeChild
          // ~5 ms and the removal's own style and layout in the press frame at 4x CPU); one frame later it is the same close,
          // off the press. A pick that lands while the menu is gone is a no-op close.
          onSelect={(code) => {
            const from = moreRef.current?.ownerDocument.activeElement ?? null   // (the row that was pressed: it goes away with the menu)
            markRum(RUM_TF); onTf(code)
            cancelPendingClose()
            pendingCloseRef.current = afterPaint(() => { pendingCloseRef.current = null; setOpen(false); onChosen?.(from) })
          }}
          onIntent={onTfsNear ? (code) => { onTfsNear([code]); onTfIntent?.(code) } : onTfIntent}
          favorites={menu.favorites || []}
          onToggleFav={menu.onToggleFav}
          customCodes={menu.customCodes || []}
          onAddCustom={menu.onAddCustom}
          onRemoveCustom={menu.onRemoveCustom}
          anchor={anchor}
          onClose={() => setOpen(false)}
          themeVars={menu.themeVars}
        />
      )}
      {children}
    </div>
  )
}
