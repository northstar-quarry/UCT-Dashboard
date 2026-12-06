// The sidebar's 3D logo turning once when pointed at (owner's pick 2026-12-05: "3D, turns on hover").
// The still is a plain <img> (mark3d-still.webp); this is the turn: 36 baked frames of the live course mark
// (tools/render_mark3d_sprites.py) stepped through by CSS. Nothing redraws while nobody is pointing at it, and the
// 95 KB sheet is fetched on the first hover only, never on page load.
import { useCallback, useState } from 'react'
import turnSheet from './assets/mark3d-turn.webp'
import { MARK3D_TURN_FRAMES } from './mark3dCrop'
import { prefersReducedMotion } from '../intro/introStorage'
import s from './MarkTurn.module.css'

let sheetReady = null
function loadSheet() {
  if (!sheetReady) {
    sheetReady = new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = resolve
      img.onerror = () => { sheetReady = null; reject() }
      img.src = turnSheet
    })
  }
  return sheetReady
}
/** Tests only: forget the fetched sheet. */
export function _resetTurnSprite() { sheetReady = null }

/** `start` on hover; `on` while the turn plays; `stop` when it ends. A hover mid-turn does nothing. */
export function useMarkTurn() {
  const [on, setOn] = useState(false)
  const start = useCallback((e) => {
    // a mouse pointing at it; a touch tap is navigating away, so it fetches nothing
    if (e?.pointerType && e.pointerType !== 'mouse') return
    if (prefersReducedMotion()) return
    loadSheet().then(() => setOn(true), () => {})
  }, [])
  const stop = useCallback(() => setOn(false), [])
  return { on, start, stop }
}

/** The turning layer, laid exactly over the still (which hides under it while it plays). */
export function MarkTurn({ onDone }) {
  return (
    <span
      className={s.turn}
      style={{ '--sheet': `url(${turnSheet})`, '--frames': MARK3D_TURN_FRAMES }}
      onAnimationEnd={onDone}
      data-mark-turn=""
      aria-hidden="true"
    />
  )
}
