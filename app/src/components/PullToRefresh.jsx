import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './PullToRefresh.module.css'
import { light as hapticLight } from './mobile/haptics'

// Pull to refresh on a phone (browser and the iPhone / Android apps): Today, Morning Wire, Dashboard, UCT 20, Alerts
// and Breadth. It refreshes the page's DATA through its `onRefresh` (SWR revalidations), never reloads the page.
//
// How it feels, the way a native list does (lane A1, 2026-12-22):
//  - the content follows the finger at half speed to the threshold, then with growing resistance (rubber band) up to
//    MAX_PULL, so a long pull never drags the page off the screen;
//  - ONE haptic tick when the pull arms ("release to refresh"), through the phone app's Taptic Engine / Android
//    haptics (components/mobile/haptics.js);
//  - on release the spinner stays in place, held open at the threshold, until the refresh has finished (at least
//    MIN_SPIN_MS, so a fast refresh still reads as one; at most MAX_SPIN_MS, so a hung request never holds the page);
//  - a screen reader hears "Refreshing" and then "Updated".
// What it never does:
//  - pull from a sideways drag: the first 8 px decide the axis, and a horizontal gesture (a chart pan, a swipeable
//    row, a scrolling strip of chips) belongs to whatever is under the finger;
//  - start on a chart, a canvas, a text field or anything marked `data-no-pull-refresh` (the opt-out for a surface
//    with its own vertical gesture);
//  - start while the page or a scrollable tile under the finger is scrolled (see scrolledAncestor).
// While a pull is live it takes the gesture (a non-passive touchmove that prevents the default), so the page does not
// also bounce underneath it in Safari / WKWebView.

export const THRESHOLD = 60
export const MAX_PULL = 110
// A page counts as "at the top" within this many pixels (a momentum scroll rarely rests on exactly 0).
const TOP_SLOP = 5
// The finger moves this far before the gesture's axis is decided.
const AXIS_SLOP = 8
export const MIN_SPIN_MS = 450
export const MAX_SPIN_MS = 15_000
const SAID_UPDATED_MS = 1500

/** Where a pull may never start: a chart, a drawing surface, a field, or a surface that opted out. */
export const NO_PULL_SELECTOR = [
  '[data-no-pull-refresh]',
  'canvas',
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[data-chart-surface]',
].join(',')

/**
 * The scrolled element a touch started inside, or null when everything above it is at the top.
 *
 * ⛔ The pull must be decided against whatever ACTUALLY scrolls, and that is not this component's own container:
 * on a phone the container grows with its content and never scrolls (its scrollTop is always 0); the page scrolls
 * in Layout's `.main`. Reading the container made "only at the top" true everywhere, so dragging down to scroll UP
 * from the middle of Morning Wire, UCT 20 or the Dashboard started a pull, shifted the page and refreshed it on
 * release. Walking up from the touch also covers a scrollable tile inside the page: while IT is scrolled, a drag
 * down scrolls it, and must not pull the page.
 */
export function scrolledAncestor(start) {
  for (let node = start; node && node.nodeType === 1; node = node.parentElement) {
    if (node.scrollTop > TOP_SLOP) return node
  }
  const root = typeof document !== 'undefined' ? document.scrollingElement : null
  return root && root.scrollTop > TOP_SLOP ? root : null
}

/** True when a pull may not start from this element (see NO_PULL_SELECTOR). */
export function refusesPull(target) {
  if (!target || target.nodeType !== 1 || typeof target.closest !== 'function') return false
  return target.closest(NO_PULL_SELECTOR) != null
}

/**
 * How far the content moves for `finger` px of downward drag: half speed to the threshold, then a rubber band that
 * approaches MAX_PULL and never reaches it.
 */
export function pullFor(finger) {
  if (!(finger > 0)) return 0
  const linear = finger * 0.5
  if (linear <= THRESHOLD) return linear
  const room = MAX_PULL - THRESHOLD
  const over = linear - THRESHOLD
  return THRESHOLD + room * (1 - 1 / (over / room + 1))
}

const isMobile = typeof window !== 'undefined' &&
  ('ontouchstart' in window || navigator.maxTouchPoints > 0)

const point = (e) => {
  const t = e.touches && e.touches[0]
  return t ? { x: Number(t.clientX) || 0, y: Number(t.clientY) || 0 } : null
}

export default function PullToRefresh({ onRefresh, children, disabled = false }) {
  const [pull, setPull] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [said, setSaid] = useState('')
  const containerRef = useRef(null)
  // The live gesture, kept in a ref: the native listeners below are bound once.
  const g = useRef({ active: false, axis: null, x: 0, y: 0, pull: 0, armed: false })
  const busy = useRef(false)
  const props = useRef({ onRefresh, disabled })
  props.current = { onRefresh, disabled }
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  const reset = useCallback(() => {
    g.current = { active: false, axis: null, x: 0, y: 0, pull: 0, armed: false }
    setDragging(false)
    setPull(0)
  }, [])

  const release = useCallback(async () => {
    const s = g.current
    if (!s.active) return
    const fire = s.axis === 'y' && s.pull >= THRESHOLD && typeof props.current.onRefresh === 'function'
    if (!fire) { reset(); return }
    busy.current = true
    g.current = { ...s, active: false }
    setDragging(false)
    setPull(THRESHOLD)
    setRefreshing(true)
    setSaid('Refreshing')
    const started = Date.now()
    let timer = null
    try {
      await Promise.race([
        Promise.resolve().then(() => props.current.onRefresh()),
        new Promise((r) => { timer = setTimeout(r, MAX_SPIN_MS) }),
      ])
    } catch { /* the page keeps what it had; the next pull tries again */ }
    clearTimeout(timer)
    const left = MIN_SPIN_MS - (Date.now() - started)
    if (left > 0) await new Promise((r) => { setTimeout(r, left) })
    busy.current = false
    if (!alive.current) return
    setRefreshing(false)
    setSaid('Updated')
    setTimeout(() => { if (alive.current) setSaid('') }, SAID_UPDATED_MS)
    reset()
  }, [reset])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    const onStart = (e) => {
      if (busy.current || props.current.disabled) return
      if ((e.touches?.length || 0) > 1) return // a pinch is not a pull
      if (refusesPull(e.target)) return
      if (scrolledAncestor(e.target)) return // only at the top of the page and of anything scrollable under the finger
      const p = point(e)
      if (!p) return
      g.current = { active: true, axis: null, x: p.x, y: p.y, pull: 0, armed: false }
    }
    const onMove = (e) => {
      const s = g.current
      if (!s.active || busy.current) return
      if ((e.touches?.length || 0) > 1) { reset(); return }
      const p = point(e)
      if (!p) return
      const dx = p.x - s.x
      const dy = p.y - s.y
      if (!s.axis) {
        if (Math.abs(dx) < AXIS_SLOP && Math.abs(dy) < AXIS_SLOP) return
        // Sideways, or upward (an ordinary scroll): not ours for the rest of this gesture.
        if (Math.abs(dx) > Math.abs(dy) || dy < 0) { s.active = false; return }
        s.axis = 'y'
        setDragging(true)
      }
      if (e.cancelable) e.preventDefault() // the pull owns the gesture: no page bounce underneath it
      const next = pullFor(dy)
      if (next >= THRESHOLD && !s.armed) {
        s.armed = true
        hapticLight()
      }
      s.pull = next
      setPull(next)
    }
    const onEnd = () => { release() }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd)
    el.addEventListener('touchcancel', onEnd)
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [release, reset])

  if (!isMobile) return children

  const armedNow = pull >= THRESHOLD
  const label = refreshing ? 'Refreshing' : armedNow ? 'Release to refresh' : 'Pull to refresh'
  return (
    <div ref={containerRef} className={styles.container} data-pull-to-refresh="" data-refreshing={refreshing ? '' : undefined}>
      <div
        className={styles.indicator}
        style={{ height: pull, opacity: refreshing ? 1 : Math.min(pull / THRESHOLD, 1), transition: dragging ? 'none' : undefined }}
        aria-hidden="true"
      >
        <span
          className={refreshing ? styles.spinning : styles.arrow}
          data-armed={armedNow ? '' : undefined}
          style={refreshing ? undefined : { transform: `rotate(${Math.min(pull / THRESHOLD, 1) * 180}deg)` }}
        />
        <span className={styles.label}>{label}</span>
      </div>
      <span className={styles.srOnly} role="status" aria-live="polite">{said}</span>
      <div
        className={styles.content}
        style={{
          // `none` at rest, never translate(0): a transform makes this the containing block of every fixed child.
          transform: pull > 0 ? `translate3d(0, ${pull}px, 0)` : 'none',
          transition: dragging ? 'none' : 'transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1)',
        }}
      >
        {children}
      </div>
    </div>
  )
}
