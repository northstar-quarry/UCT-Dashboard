import { useRef, useState, useCallback } from 'react'
import styles from './PullToRefresh.module.css'
import { light as hapticLight } from './mobile/haptics'

const THRESHOLD = 60
const MAX_PULL = 100
// A page counts as "at the top" within this many pixels (a momentum scroll rarely rests on exactly 0).
const TOP_SLOP = 5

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

const isMobile = typeof window !== 'undefined' &&
  ('ontouchstart' in window || navigator.maxTouchPoints > 0)

export default function PullToRefresh({ onRefresh, children }) {
  const [pulling, setPulling] = useState(false)
  const [pullDistance, setPullDistance] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const startY = useRef(0)
  const containerRef = useRef(null)
  // One haptic tick per pull, at the moment it arms ("release to refresh"), as a native list does.
  const armed = useRef(false)

  const handleTouchStart = useCallback((e) => {
    if (!isMobile) return
    if (scrolledAncestor(e.target)) return // Only pull when the page (and anything scrollable under the finger) is at its top
    startY.current = e.touches[0].clientY
    armed.current = false
    setPulling(true)
  }, [])

  const handleTouchMove = useCallback((e) => {
    if (!pulling || refreshing) return
    const diff = e.touches[0].clientY - startY.current
    if (diff < 0) { setPullDistance(0); return }
    const distance = Math.min(diff * 0.5, MAX_PULL) // Dampened
    if (distance >= THRESHOLD && !armed.current) {
      armed.current = true
      // The phone app's Taptic Engine / Android haptics through the bridge; a short vibrate where the browser has
      // one; nothing elsewhere (components/mobile/haptics.js).
      hapticLight()
    }
    setPullDistance(distance)
  }, [pulling, refreshing])

  const handleTouchEnd = useCallback(async () => {
    if (!pulling) return
    armed.current = false
    if (pullDistance >= THRESHOLD && onRefresh) {
      setRefreshing(true)
      try { await onRefresh() } catch (e) { /* swallow */ }
      setRefreshing(false)
    }
    setPulling(false)
    setPullDistance(0)
  }, [pulling, pullDistance, onRefresh])

  if (!isMobile) return children

  return (
    <div
      ref={containerRef}
      className={styles.container}
      data-pull-to-refresh=""
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div
        className={styles.indicator}
        style={{
          height: pullDistance,
          opacity: Math.min(pullDistance / THRESHOLD, 1),
        }}
      >
        <span className={refreshing ? styles.spinning : ''}>
          {refreshing ? '↻' : pullDistance >= THRESHOLD ? '↓ Release' : '↓ Pull'}
        </span>
      </div>
      <div
        style={{
          transform: `translateY(${pullDistance}px)`,
          transition: pulling ? 'none' : 'transform 0.3s ease',
        }}
      >
        {children}
      </div>
    </div>
  )
}
