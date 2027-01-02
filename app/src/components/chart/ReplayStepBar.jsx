// ReplayStepBar (owner 12-08, "minimal pill"): the date replay's controls, bottom-center of the chart, shown whenever
// date replay is on (Tools → Replay, the Scanner's "Replay this day", the toolbar's Replay button).
//
//   ‹  ▶  ›  1x ⌄  │  Mar 14, 2008  ✕
//
// UCT Signature (docs/uct-signature-style.md): graphite panel + hairline, flat grey/white UIcon glyphs (never the
// metallic gold), sentence case. The speed is a ChoiceMenu dropdown (the Signature menu, its chosen ✓ is the one gold
// mark here). It fades back while the pointer is off the chart, sits above the time axis, and takes pointer events
// only inside its own box, so dragging the chart around it is untouched.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import UIcon from '../ui/UIcon'
import ChoiceMenu from './ChoiceMenu'
import { REPLAY_SPEEDS } from './replayStepper'
import styles from './ReplayStepBar.module.css'

const SPEED_OPTIONS = REPLAY_SPEEDS.map((s) => ({ value: s, label: `${s}x` }))

export default function ReplayStepBar({
  label = '', playing = false, speed = 1, canBack = true, canForward = true,
  onBack, onForward, onPlayPause, onSpeed, onExit, bottom = 38, left = null, seat = null,
}) {
  const ref = useRef(null)
  // (2027-01-02) put up by a ticker press that showed the widget's other chart: as bright as the bar that chart took down (replaySeat.js)
  const [hot, setHotState] = useState(() => seat?.hot?.() ?? true)
  // the chart (the bar's positioned parent) is what "hovered" means, not the bar alone
  useEffect(() => {
    const host = ref.current?.parentElement
    if (!host) return undefined
    const setHot = (v) => { seat?.setHot?.(v); setHotState(v) }
    const on = () => setHot(true)
    const off = () => setHot(false)
    host.addEventListener('pointerenter', on)
    host.addEventListener('pointerleave', off)
    // where the pointer is when the bar appears (a replay started from the Scanner: the pointer is on another widget)
    // (not where another chart of the widget told it already: a layer just shown is no `:hover` yet, whatever lies under the pointer)
    const told = seat?.hot?.() != null
    const raf = told ? 0 : requestAnimationFrame(() => { try { setHot(!!host.matches(':hover')) } catch { /* no :hover support */ } })
    return () => { if (raf) cancelAnimationFrame(raf); host.removeEventListener('pointerenter', on); host.removeEventListener('pointerleave', off) }
  }, [seat])
  // (2027-01-02, found by the change's second reader) THE BAR GOES WITH THE KEYBOARD STILL IN IT (a button reached with Tab, the speed just chosen): it is handed
  // to the bar's own chart first. A ticker press then carries it over to the chart it shows (useDoubleBuffer, `carry`), and the replay's end leaves it on the
  // chart: else it is the page's, and the ticker typed next is lost.
  useLayoutEffect(() => {
    const el = ref.current
    return () => { try { if (el?.contains(el.ownerDocument.activeElement)) el.closest('[role="region"]')?.focus({ preventScroll: true }) } catch { /* focus is best effort */ } }
  }, [])
  // one candle per step on every timeframe (owner 12-09: intraday steps candle by candle too)
  const word = 'candle'
  return (
    <div
      ref={ref}
      className={`${styles.bar}${hot || playing ? '' : ' ' + styles.rest}`}
      style={{ bottom, left: Number.isFinite(left) ? left : '50%' }}
      role="toolbar"
      aria-label="Replay controls"
      data-replay-step-bar=""
      // a click on the bar never reaches the chart under it (no drawing, no crosshair pick)
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <button type="button" className={styles.icon} onClick={onBack} disabled={!canBack}
        title={`Back one ${word} (←)`} aria-label={`Back one ${word}`}>
        <UIcon name="chevronLeft" size={15} gold={false} strokeWidth={2} />
      </button>
      <button type="button" className={styles.icon} onClick={onPlayPause} disabled={!playing && !canForward}
        title={playing ? 'Pause' : `Play (one ${word} at a time)`} aria-label={playing ? 'Pause' : 'Play'} aria-pressed={playing}>
        <UIcon name={playing ? 'pause' : 'play'} size={14} gold={false} strokeWidth={1.9} />
      </button>
      <button type="button" className={styles.icon} onClick={onForward} disabled={!canForward}
        title={`Forward one ${word} (→)`} aria-label={`Forward one ${word}`}>
        <UIcon name="chevronRight" size={15} gold={false} strokeWidth={2} />
      </button>
      <ChoiceMenu
        value={speed}
        options={SPEED_OPTIONS}
        onChange={(v) => onSpeed?.(Number(v))}
        ariaLabel="Replay speed"
        title={`Playback speed (${word}s per second)`}
        heading={`${word[0].toUpperCase()}${word.slice(1)}s per second`}
        btnClassName={styles.speed}
      />
      <span className={styles.divider} aria-hidden="true" />
      <span className={styles.date}>
        {label}
      </span>
      <button type="button" className={styles.icon} onClick={onExit} title="Exit replay" aria-label="Exit replay">
        <UIcon name="x" size={13} gold={false} strokeWidth={2} />
      </button>
    </div>
  )
}
