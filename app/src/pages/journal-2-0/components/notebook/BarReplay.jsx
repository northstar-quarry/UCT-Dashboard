/**
 * BarReplay — bar-by-bar playback of ONE symbol's bars (wave 13 lane 13H-2, generalised from TradeReplay.jsx, which is
 * now a thin caller of this file).
 *
 * The chart is the member's MAIN chart (ReplayChart.jsx: settings, indicators, volume and header; owner go 2026-12-22).
 * This file owns the bars, the position and the clock, and hands the chart the bars revealed so far. ⛔ It never writes a
 * bar into a chart: StockChart's single-writer rule (`singleWriterIndex.test.js`) is about the developing bar, and
 * nothing here is live. Bars come from the SAME `/api/bars` rail every chart uses. There is ONE replay engine; the two
 * callers differ only in WHAT they window and WHAT they mark:
 *
 *   * TradeReplay — a closed trade: window around entry..exit, entry/exit markers, running P&L.
 *   * The note chart's "what happened next" (ChartPlanPanel) — the window starts at the note's
 *     as-of, the bars up to it are already revealed, and the member steps FORWARD into what
 *     printed after, with the note's drawn plan levels as price lines.
 *
 * Props (all data, no fetch of their own beyond the bars):
 *   symbol, tf, title, tfNote          what is replayed, and the tier stated honestly
 *   windowBars(all) -> {bars, startIdx} | {error}
 *                                      cut the bar list; startIdx = bars revealed on open
 *   priceLines [{price, color, title}] fixed horizontal lines (entry/exit, plan levels)
 *   markersAt(idx, bars) -> markers    what to mark once playback has revealed `idx` bars
 *   statusAt(idx, bars) -> {label, value, tone}   the status row (tone: 'pos' | 'neg' | null)
 *   moments [unix s]                   when the replayed thing happened (a trade's entry and exit)
 *   autoplay                           start playing on open (TradeReplay) or wait (a note)
 *
 * LANE FIN-A11Y (review R4, I-4): the window is the shared `Sheet`, not a hand-built
 * backdrop. That is what makes it a dialog for a keyboard member: focus moves in, Tab is
 * trapped, Escape closes, the page behind does not scroll, and focus returns to the button
 * that opened it. The header stays ours (the walk and the tour look for "Close replay").
 * The status row is live only while PAUSED (it changes every 44 to 350 ms while playing),
 * the icons are `UIcon`, and playback never starts by itself under reduced motion.
 */

import { Component, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import Sheet from '../../../../components/mobile/Sheet'
import UIcon from '../../../../components/ui/UIcon'
import useChartSurfaceSettings from '../../../../components/chart/pane/useChartSurfaceSettings'
import { drawnInRth, isRthBar } from '../../../../components/chart/barTime'
import { resolveShowExtended } from '../../../../utils/viewSession'
import { lazyLeaf } from '../../lib/lazyChunk'
import { reportError } from '../../../../lib/errorBeacon'
import styles from './BarReplay.module.css'

// The chart engine loads when a replay opens, never with the page that offers one.
const ReplayChart = lazyLeaf(() => import('./ReplayChart'))

// A chart that cannot load costs the member the chart, never the note or trade page behind it.
class ChartCatch extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch(error, info) { reportError(error, { kind: 'boundary', componentStack: info?.componentStack }) }
  render() {
    return this.state.failed
      ? <p className={styles.err} role="alert">The chart couldn’t load. Reload the page to try again.</p>
      : this.props.children
  }
}

export const SPEEDS = [1, 2, 4, 8]
const BASE_MS = 350          // per bar at 1×
const WARMUP = 400           // bars before the window, so a 200-bar average is right on the window's first bar

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

/** Bar time (ISO day string or unix seconds) → unix seconds for compares. Daily bars anchor at
 *  NOON UTC of their day. */
export function barTs(t) {
  if (typeof t === 'number') return t
  const p = Date.parse(`${t}T12:00:00Z`)
  return Number.isFinite(p) ? Math.floor(p / 1000) : 0
}

const reducedMotion = () => typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches

// A canvas cannot paint `var(--accent)`: the token's value, for a line with no colour of its own.
const accentColor = () => (typeof window !== 'undefined'
  ? getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() : '') || '#c9a84c'

export default function BarReplay({
  symbol, tf, title, tfNote, windowBars, priceLines = [], markersAt = null, statusAt = null,
  autoplay = true, moments = null, onClose,
}) {
  const [all, setAll] = useState(null)       // every bar the rail answered
  const [bars, setBars] = useState(null)
  const [startIdx, setStartIdx] = useState(0)
  const [error, setError] = useState(null)
  const [idx, setIdx] = useState(0)          // bars revealed so far
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(2)

  // The window function is the caller's; read it through a ref so a caller passing a fresh
  // closure each render does not refetch.
  const windowRef = useRef(windowBars)
  windowRef.current = windowBars
  const linesKey = JSON.stringify(priceLines || [])
  const [lead, setLead] = useState([])       // the bars before the window (WARMUP)

  // ⛔ THE STEPS ARE THE BARS THE CHART DRAWS. On a regular-hours chart the after-hours bars are not drawn, so a replay
  // that kept them stepped through hours of nothing (seen 2026-12-22, a 5-minute replay from the close). The member's own
  // hours setting decides, live (their RTH / EXT switch is in the replay's header), unless the trade itself was made
  // outside regular hours: then its bars must show.
  // One reader for both: the chart draws from `ownChartSource` and writes through `write`, so a press on its RTH / EXT
  // moves the steps in the same render. Two readers disagreed until the save landed.
  const { canvasCs, ownChartSource, write } = useChartSurfaceSettings()
  const outside = tf !== 'D' && tf !== 'W' && tf !== 'M' && (moments || []).some((s) => Number.isFinite(s) && !isRthBar(s))
  const extended = outside || resolveShowExtended(canvasCs, null)
  const extendedRef = useRef(extended)
  extendedRef.current = extended

  // Cut the window out of the bars the chart draws, and set the position WITH them, in one render. `keepAt` (a bar time)
  // holds the member's place when the hours change under a running replay.
  const place = (rows, keepAt = null) => {
    const drawn = extendedRef.current ? rows : rows.filter(drawnInRth)
    const w = windowRef.current ? windowRef.current(drawn) : { bars: drawn, startIdx: 0 }
    if (w?.error) { setError(w.error); return }
    const start = Math.max(0, Math.min(w.startIdx || 0, w.bars.length))
    const at = w.bars.length ? drawn.indexOf(w.bars[0]) : 0
    setError(null)
    setStartIdx(start)
    setIdx(keepAt == null ? start : Math.max(start, w.bars.filter((b) => barTs(b.t) <= keepAt).length))
    setLead(at > 0 ? drawn.slice(Math.max(0, at - WARMUP), at) : [])
    setBars(w.bars)
  }
  const placeRef = useRef(place)
  placeRef.current = place
  const nowAtRef = useRef(null)
  nowAtRef.current = bars && idx > 0 ? barTs(bars[idx - 1].t) : null
  const placedForRef = useRef(null)
  useEffect(() => {
    if (!all || placedForRef.current === extended) return
    placedForRef.current = extended
    placeRef.current(all, nowAtRef.current)
  }, [all, extended])

  // ── Fetch + window the bars ─────────────────────────────────────────────
  useEffect(() => {
    let dead = false
    fetcher(`/api/bars/${encodeURIComponent(symbol)}?tf=${tf}&bars=5000`)
      .then((d) => {
        if (dead) return
        const rows = Array.isArray(d?.bars) ? d.bars : []
        // ⛔ (2026-12-21) The position is set WITH the bars, in one render. It used to be set by the chart effect
        // below, a passive effect that ran a commit later: in between, the controls were live at idx 0 (the caller's
        // status already read "At the note"), and a Step pressed in that gap was then overwritten by the effect's
        // setIdx(startIdx). ChartPlanPanel.asOfDay.test.jsx lost its step that way in loaded full-suite runs
        // (49175754772, 48422326410), at different pinned hours: a race, not the clock.
        placedForRef.current = extendedRef.current
        placeRef.current(rows)
        setPlaying(!!autoplay && !reducedMotion())
        setAll(rows)
      })
      .catch(() => { if (!dead) setError('Couldn’t load bars.') })
    return () => { dead = true }
  }, [symbol, tf])   // eslint-disable-line react-hooks/exhaustive-deps -- autoplay is read once, when the bars land

  // ── What the chart draws: the bars revealed so far, the caller's marks and its lines ──
  const shown = useMemo(() => (bars ? [...lead, ...bars.slice(0, idx)] : null), [lead, bars, idx])
  // ⛔ only marks whose bar is revealed: the chart pins a later one to its newest bar, so scrubbing back dragged it along
  const marks = useMemo(() => {
    if (!bars || !markersAt) return null
    const now = idx > 0 ? barTs(bars[idx - 1].t) : -Infinity
    return markersAt(idx, bars).filter((m) => barTs(m.time) <= now)
  }, [bars, idx, markersAt])
  // keyed on the VALUES: a caller hands a fresh array each render
  const lines = useMemo(() => JSON.parse(linesKey).filter((l) => Number.isFinite(l?.price)).map((l) => ({
    price: l.price, color: l.color || accentColor(), lineStyle: 2 /* dashed */, lineWidth: 1, title: l.title || '',
  })), [linesKey])

  // ── Playback clock ──────────────────────────────────────────────────────
  useEffect(() => {
    if (!playing || !bars) return undefined
    const h = setInterval(() => {
      setIdx((i) => {
        if (i >= bars.length) { setPlaying(false); return i }
        return i + 1
      })
    }, BASE_MS / speed)
    return () => clearInterval(h)
  }, [playing, speed, bars])

  const status = useMemo(
    () => (bars && statusAt ? statusAt(idx, bars) : null),
    [bars, idx, statusAt],
  )

  const atEnd = !!bars && idx >= bars.length
  return (
    <Sheet open onClose={onClose} variant="auto" ariaLabel={title} maxWidth={820}>
      <div className={styles.panel}>
        <div className={styles.head}>
          <h3 className={styles.title}>
            {title}
            {tfNote && <span className={styles.tfNote}>{tfNote}{outside ? ', after hours included' : ''}</span>}
          </h3>
          <button type="button" className={styles.close} onClick={onClose} aria-label="Close replay">
            <UIcon name="x" size={16} gold={false} />
          </button>
        </div>

        {error && <p className={styles.err} role="alert">{error}</p>}
        {!error && !bars && <p className={styles.hint}>Loading bars…</p>}

        <div className={styles.chart}>
          {shown?.length > 0 && (
            <ChartCatch>
            <Suspense fallback={null}>
              <ReplayChart symbol={symbol} tf={tf} stored={ownChartSource} onStore={write} bars={shown} extended={outside ? true : null} visibleBars={Math.max(40, Math.min(bars.length, 160))} markers={marks} priceLines={lines} />
            </Suspense>
            </ChartCatch>
          )}
        </div>

        {bars && (
          <>
            {status && (
              <div className={styles.statusRow} aria-live={playing ? 'off' : 'polite'}>
                <span className={styles.statusLabel}>{status.label}</span>
                {status.value != null && (
                  <span className={`${styles.pnl} ${status.tone === 'pos' ? styles.pos : status.tone === 'neg' ? styles.neg : ''}`}>
                    {status.value}
                  </span>
                )}
              </div>
            )}
            <div className={styles.controls} data-tour="chart-replay-controls">
              <button
                type="button"
                className={styles.playBtn}
                onClick={() => {
                  if (atEnd) { setIdx(startIdx); setPlaying(true) } else setPlaying((p) => !p)
                }}
              >
                <UIcon name={atEnd ? 'refresh' : playing ? 'pause' : 'play'} size={14} gold={false} />
                {atEnd ? 'Restart' : playing ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                className={styles.stepBtn}
                disabled={atEnd}
                onClick={() => { setPlaying(false); setIdx((i) => Math.min(bars.length, i + 1)) }}
                aria-label="Step forward one bar"
              >
                Step
                <UIcon name="skipForward" size={14} gold={false} />
              </button>
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`${styles.speedBtn} ${speed === s ? styles.speedOn : ''}`}
                  aria-pressed={speed === s}
                  aria-label={`Speed ${s}×`}
                  onClick={() => setSpeed(s)}
                >
                  {/* M-9: the selected speed carries a check mark, not only a colour. */}
                  {speed === s && <UIcon name="check" size={12} gold={false} />}
                  {s}×
                </button>
              ))}
              <input
                type="range"
                className={styles.scrub}
                min={0}
                max={bars.length}
                value={idx}
                onChange={(e) => { setPlaying(false); setIdx(Number(e.target.value)) }}
                aria-label="Replay position"
              />
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
