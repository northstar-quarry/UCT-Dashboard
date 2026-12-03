import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { guardEscape } from '../escapeGuard'
import { registerShortcuts } from '../../command/shortcutRegistry'
import { createPortal } from 'react-dom'
import styles from './InfoDot.module.css'

const W = 320
/** The page's color tokens, copied onto the portaled popover: <body> is outside the Breadth page that defines them
 *  (owner 2026-12-01: the follow-up table's +0.8% lost its green). */
const CARRY = ['--text', '--text-bright', '--text-muted', '--ink-faint', '--br-up', '--br-down', '--br-ring', '--bg', '--border', '--border-accent', '--bg-elevated']
const GAP = 8
const EDGE = 12

/**
 * ⓘ — click (or Enter / Space) to learn what something is (owner 2026-12-01: "instead of holding your mouse over it
 * for a second and it giving you this delayed crappy-looking definition"). Quiet until its row is hovered or focused
 * (the row carries `data-info-host`; see InfoDot.module.css); always shown on touch screens. Opens instantly in a
 * Signature popover portaled to <body> (never clipped by a card), below the dot or above it when there is no room;
 * Esc, a click outside or the dot again closes it. It never steals the row's own click.
 */
/** `face` (owner 2026-12-02, the signal tiles): the trigger's own content and look (`className`) in place of the ⓘ — then it is
 *  always visible, not just on its row's hover. */
export default function InfoDot({ title, children, label, className = '', face = null }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const [vars, setVars] = useState(null)
  const btn = useRef(null)
  const pop = useRef(null)
  const id = useId()

  const place = useCallback(() => {
    const b = btn.current?.getBoundingClientRect()
    if (!b) return
    const h = pop.current?.offsetHeight ?? 220
    const vw = window.innerWidth, vh = window.innerHeight
    const cs = getComputedStyle(btn.current)
    setVars(Object.fromEntries(CARRY.map(k => [k, cs.getPropertyValue(k).trim()]).filter(([, v]) => v)))
    const left = Math.min(Math.max(EDGE, b.left + b.width / 2 - W / 2), vw - W - EDGE)
    const below = b.bottom + GAP + h <= vh - EDGE
    setPos({ left, top: below ? b.bottom + GAP : Math.max(EDGE, b.top - GAP - h) })
  }, [])

  // measured once the popover is in the DOM (its real height decides below / above), in the next frame
  useLayoutEffect(() => {
    if (!open) return undefined
    const raf = requestAnimationFrame(place)
    return () => cancelAnimationFrame(raf)
  }, [open, place])
  useEffect(() => {
    if (!open) return undefined
    const onDown = e => { if (!pop.current?.contains(e.target) && !btn.current?.contains(e.target)) setOpen(false) }
    const onMove = () => place()
    document.addEventListener('mousedown', onDown, true)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      document.removeEventListener('mousedown', onDown, true)
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [open, place])
  // Escape closes it and returns focus to the dot (through the shortcut registry, TERM-063)
  useEffect(() => {
    if (!open) return undefined
    try { return registerShortcuts({ 'breadth.popoverEscape': guardEscape(() => { setOpen(false); btn.current?.focus() }) }) } catch { return undefined }
  }, [open])

  return (
    <>
      <button type="button" ref={btn} className={face ? className : `${styles.dot} ${className}`} data-open={open || undefined} data-snapshot-skip=""
              aria-label={label ?? `About ${title}`} aria-expanded={open} aria-controls={open ? id : undefined}
              onClick={e => { e.stopPropagation(); setOpen(v => !v) }}
              onPointerDown={e => e.stopPropagation()}>
        {face ?? (
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
            <circle cx="8" cy="5" r="0.95" fill="currentColor" />
            <path d="M8 7.3v4.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        )}
      </button>
      {open && createPortal(
        <div ref={pop} id={id} role="dialog" aria-label={title} className={styles.pop} data-testid="info-pop"
             style={{ ...vars, width: W, left: pos?.left ?? -9999, top: pos?.top ?? -9999, visibility: pos ? 'visible' : 'hidden' }}>
          <div className={styles.title}>{title}</div>
          <div className={styles.body}>{children}</div>
        </div>,
        document.body,
      )}
    </>
  )
}

/** A labeled fact inside an InfoDot popover: "Fires when · …". */
export function InfoRow({ k, children }) {
  return (
    <div className={styles.row}>
      <span className={styles.k}>{k}</span>
      <span className={styles.v}>{children}</span>
    </div>
  )
}

/** "What followed" as a small table: horizon · average · how often higher. */
export function InfoFollow({ rows }) {
  const shown = (rows ?? []).filter(r => r.n > 0 && r.avg != null)
  if (!shown.length) return null
  return (
    <div className={styles.follow}>
      <div className={styles.followHead}><span>S&amp;P 500 after past firings</span><span>Avg</span><span>Higher</span></div>
      {shown.map(r => (
        <div key={r.h} className={styles.followRow}>
          <span>{r.h} sessions</span>
          <b data-tone={r.avg > 0 ? 'gain' : r.avg < 0 ? 'loss' : undefined}>
            {r.avg > 0 ? '+' : r.avg < 0 ? '−' : ''}{Math.abs(r.avg * 100).toFixed(1)}%
          </b>
          <span>{r.higher} of {r.n}</span>
        </div>
      ))}
    </div>
  )
}
