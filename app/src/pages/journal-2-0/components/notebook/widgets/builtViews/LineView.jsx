import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useIsTouch } from '../../../../../../hooks/useBreakpoint'
import { tableModelOf, measuresOf, fmtValue, cellSpeech, SMALL_SAMPLE, w10Of, runningSpeech, DRAWDOWN_LEGEND, periodText, spansYears, unitWord } from './builtModel'
import { useCellGroup, drillFor } from './cellGroup'
import { useChartWidth, useHitFloor, scale, textW, clamp, svgId, DASHES, trackInputKind, lastInputWasKey, niceTicks, axisText, axisPicks } from './svg'
import styles from './builtViews.module.css'
import { snapshotStyles as s } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.14): the Line view. The series runs oldest first (the server's order), one point
 * per day or month, a line per measure (up to three). Lines differ by DASH PATTERN, never by colour alone, and the
 * legend draws each pattern with that series' low and high. Pure inline SVG (`<polyline>`, `<circle>`), FITTED to
 * the measured width (R-31): it never scrolls sideways, however long the series. The y axis shows the first
 * measure's low and high; with more than one measure each line has its own scale, and says so.
 *
 * Pointer: ONE transparent overlay the full plot, which answers the NEAREST period, so a tap anywhere on the chart
 * hits something however close the points are (the whole plot is the target, always taller than 44 px). The period
 * it answers gets a guide line and an HTML READOUT that wraps, one line per measure. The readout sits over the top
 * edge of the plot, or its bottom edge when a point of that period would be under it (else beside the point), and
 * never left of the axis, so it never covers a tick or the point it describes (`readoutPlace`). A mouse or a pen
 * hovers to read and clicks to drill, at once, even in a narrow window: the pointer's own type beats the touch
 * tier, and a click leaves no selection behind, so the readout goes with the pointer. On touch the first tap
 * SELECTS a period (guide and readout) and a second tap on the same period drills. Where there is no drill (a
 * read-only or shared copy) a tap only reads. Keyboard: each period is still a mark in the roving group (Enter
 * drills), and the focused mark shows its readout while it has focus from the keyboard.
 * ⛔ An unknown point is a GAP in the line, never a point at zero; the periods with no value are named under the
 * chart ("No data for ..."). A small sample is drawn hollow and named under the chart.
 * Wave 10 (Task 10.18): a RUNNING TOTAL (`display.cumulative`: `vN` the total so far, `dN` the day's own amount, `dd1`
 * the first line's drop from its running high, server widget_engine/payload.py) draws that drop as a HATCHED band
 * from the running high down to the curve, named by a "Drawdown" legend that draws the same hatch (a pattern, never
 * colour alone), and its readout reads "-$50.00 total · -$250.00 that day". A gap breaks the band as it breaks the
 * line. The y axis reaches the running high the band hangs from. A shared body draws none of it (W10-R7).
 */
const H0 = 190
/** The least a board draws a line chart in a short frame, so its notes fit without a scroll bar. */
export const H_MIN_BOARD = 120
const PAD_R = 10
const PAD_T = 26
const PAD_B = 26
/** The readout: how far it sits from the plot's top or bottom edge, the gap it keeps from a point, a dot's radius. */
const TIP_EDGE = 2
const TIP_GAP = 4
const DOT_R = 3.5

/** What a single line on a board is measured against: the values it is drawn between. A running total always keeps its
 *  zero in view (above it the member is up, below it down); any other line only what it reaches, with a little air. */
export function boardDomain(lo, hi, fromZero) {
  const [a, b] = fromZero ? [Math.min(lo, 0), Math.max(hi, 0)] : [lo, hi]
  const span = b - a || Math.abs(b) || 1
  return [a - (a === 0 && fromZero ? 0 : span * 0.05), b + (b === 0 && fromZero ? 0 : span * 0.06)]
}
/** A figure whose sign means something: dollars or R. A win rate or a ratio is drawn in plain ink. */
const SIGNED_FMT = new Set(['money', 'money_whole', 'r', 'signed_count', 'pct_signed', 'ratio_signed', 'points'])
/** A tick this near the tag of where the line stands now would touch it (the tag is 18 px tall). */
const TAG_CLEAR = 20
/** On a board a run of periods is named up to this many, then counted ("7 months with too few trades"). */
const NAME_MOST = 3
const PERIOD = { day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'] }

/** The index of the period nearest x (positions `xs`, ascending). */
export function nearestIndex(xs, x) {
  let best = 0
  for (let i = 1; i < xs.length; i += 1) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i
  return best
}

/**
 * Where the readout goes, in the chart's own pixels: `ys` are the period's points, `h`/`w` the readout's size, `x`
 * the period, `padL` the axis. Over the TOP edge when every point is clear of it, else over the BOTTOM edge, else
 * beside the point (right, then left). Its left edge is never left of the axis, so the max and min ticks are never
 * covered. Too wide to sit beside the point, it goes in the largest clear gap between the period's points (`v: 'at'`,
 * with `top`), so it covers none of them. Returns `{ v: 'top' | 'bottom' | 'at', left, top? }`.
 */
export function readoutPlace({ ys, h, x, w, width, padL, height = H0 }) {
  const centred = clamp(x - w / 2, padL, Math.max(padL, width - w))
  if (ys.every((y) => y - DOT_R >= TIP_EDGE + h + TIP_GAP)) return { v: 'top', left: centred }
  if (ys.every((y) => y + DOT_R <= height - TIP_EDGE - h - TIP_GAP)) return { v: 'bottom', left: centred }
  if (x + DOT_R + TIP_GAP + w <= width) return { v: 'top', left: x + DOT_R + TIP_GAP }
  if (x - DOT_R - TIP_GAP - w >= padL) return { v: 'top', left: x - DOT_R - TIP_GAP - w }
  // too wide to sit beside it: the largest clear vertical gap between this period's points (or an edge band)
  const sorted = [...ys].sort((a, b) => a - b)
  const bands = []
  let from = TIP_EDGE
  for (const y of sorted) { bands.push([from, y - DOT_R - TIP_GAP]); from = y + DOT_R + TIP_GAP }
  bands.push([from, height - TIP_EDGE])
  const fits = bands.filter(([a, b]) => b - a >= h).sort((p, q) => (q[1] - q[0]) - (p[1] - p[0]))
  if (fits.length) {
    const [a, b] = fits[0]
    return { v: 'at', top: Math.round(a + (b - a - h) / 2), left: centred }
  }
  // nowhere is clear at all (a readout taller than every gap): the edge away from most of the points
  const mid = ys.reduce((a, y) => a + y, 0) / (ys.length || 1)
  return { v: mid < height / 2 ? 'bottom' : 'top', left: centred }
}

export default function LineView({ params, onDrill, width: forced, height: tall, board = false, look = null }) {
  // A host that knows how tall its frame is (a Journal board widget) may ask for more than the standing height.
  const room = Math.floor(Number(tall) || 0)
  const H = board && room > 0 ? Math.max(H_MIN_BOARD, room) : Math.max(H0, room)
  const p = params || {}
  const model = tableModelOf(p)
  const ms = measuresOf(p)
  const [boxRef, width] = useChartWidth(forced)
  const floor = useHitFloor()
  const group = useCellGroup()
  const [hover, setHover] = useState(null)    // the period under a mouse
  const [sel, setSel] = useState(null)        // the period a tap or keyboard focus selected
  const selBy = useRef(null)                  // 'tap' | 'key': what made the selection
  const pointer = useRef('')
  const tipRef = useRef(null)
  const [tip, setTip] = useState({ w: 0, h: 0 })
  const isTouch = useIsTouch()
  const ddId = `built-dd-${svgId(useId())}`
  const active = hover ?? sel
  useEffect(() => { trackInputKind() }, [])
  // The readout's real size, once drawn (an estimate until then), so it can be clamped and placed clear of the point.
  useLayoutEffect(() => {
    const w = tipRef.current?.offsetWidth || 0
    const h = tipRef.current?.offsetHeight || 0
    setTip((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
  }, [active, width])
  if (!model.rows.length || !ms.length) return <p className={s.empty}>{'No rows to show.'}</p>
  const rows = model.rows
  const multi = ms.length > 1
  const cum = w10Of(p).cumulative
  /** The running high a period's drawdown hangs from (its total less its drop), or null. */
  const peakOf = (r) => (cum && typeof r.values[0]?.value === 'number' && typeof r.dd === 'number' ? r.values[0].value - r.dd : null)
  const known = (k) => rows.map((r) => r.values[k]?.value).filter((v) => typeof v === 'number')
  const range = (k) => {
    const vs = [...known(k), ...(k === 0 ? rows.map(peakOf).filter((v) => v !== null) : [])]
    return vs.length ? [Math.min(...vs), Math.max(...vs)] : [0, 1]
  }
  const [lo0, hi0] = range(0)
  // One line on a board is drawn as the Charts board draws a price: a scale of round values on the right with a hairline
  // at each, where it stands now tagged on that scale, and days along the foot. Several lines have a scale each, so they
  // keep the first one's high and low.
  const solo = board && !multi
  const padT = solo ? 10 : PAD_T
  const signed = solo && SIGNED_FMT.has(ms[0].fmt)
  const domain = solo ? boardDomain(lo0, hi0, cum) : [lo0, hi0]
  const marks = solo && ms[0].fmt !== 'private' ? niceTicks(domain[0], domain[1], clamp(Math.round((H - PAD_B - padT) / 48), 3, 6)) : []
  const markStep = marks.length > 1 ? marks[1] - marks[0] : 0
  const lastAt = solo ? rows.reduce((at, r, i) => (typeof r.values[0]?.value === 'number' ? i : at), -1) : -1
  const nowText = lastAt >= 0 && ms[0].fmt !== 'private' ? axisText(rows[lastAt].values[0].value, ms[0].fmt, markStep / 10) : ''
  const ticks = [fmtValue(hi0, ms[0].fmt), fmtValue(lo0, ms[0].fmt)]
  const padL = solo ? 1 : Math.ceil(Math.max(...ticks.map((t) => textW(t, 11)))) + 10
  const padR = solo ? Math.ceil(Math.max(0, textW(nowText, 11) + 6, ...marks.map((v) => textW(axisText(v, ms[0].fmt, markStep), 11)))) + 10 : PAD_R
  const inset = solo ? 2 : 6
  const step = rows.length > 1 ? (width - padL - padR - inset * 2) / (rows.length - 1) : 0
  const xs = rows.map((_, i) => (rows.length > 1 ? padL + inset + i * step : (padL + width - padR) / 2))
  const yOfs = ms.map((_, k) => {
    const [lo, hi] = solo ? domain : range(k)
    return scale(lo, hi, H - PAD_B, padT)
  })
  const zeroY = solo ? clamp(yOfs[0](0), padT, H - PAD_B) : 0
  const nowY = lastAt >= 0 ? yOfs[0](rows[lastAt].values[0].value) : 0
  // Above zero the line is a gain, below it a loss: the same line, cut at zero and drawn in each side's colour.
  const sides = !signed ? [{ key: 'ink', line: styles.lineInk, area: styles.areaInk, y: 0, h: H, foot: H - PAD_B }]
    : [{ key: 'up', line: styles.lineUp, area: styles.areaUp, y: 0, h: Math.max(0, zeroY), foot: zeroY },
      { key: 'down', line: styles.lineDown, area: styles.areaDown, y: zeroY, h: Math.max(0, H - zeroY), foot: zeroY }]
  const runsOf = (k) => {
    const out = []
    let run = []
    rows.forEach((r, i) => {
      const v = r.values[k]?.value
      if (typeof v === 'number') run.push(`${xs[i].toFixed(1)},${yOfs[k](v).toFixed(1)}`)
      else if (run.length) { out.push(run); run = [] }
    })
    if (run.length) out.push(run)
    return out
  }
  /** The drawdown band: one polygon per unbroken run of periods (high along the top, the curve back along the
   *  bottom), drawn only where the run falls below its high at all. */
  const bands = []
  if (cum && look?.dd !== false) {
    let run = []
    const close = () => {
      if (run.length > 1 && run.some((i) => rows[i].dd < 0)) {
        const top = run.map((i) => `${xs[i].toFixed(1)},${yOfs[0](peakOf(rows[i])).toFixed(1)}`)
        const bottom = [...run].reverse().map((i) => `${xs[i].toFixed(1)},${yOfs[0](rows[i].values[0].value).toFixed(1)}`)
        bands.push({ points: [...top, ...bottom].join(' '), high: top.join(' ') })
      }
      run = []
    }
    rows.forEach((r, i) => { if (peakOf(r) !== null) run.push(i); else close() })
    close()
  }
  const nameOf = (m, k) => m.label || `Measure ${k + 1}`
  // On a board a period reads as a person writes it ("Oct 23"); a note's embed keeps the label as captured.
  const years = board && spansYears(rows.map(r => r.label))
  const shown = (r) => (board ? periodText(r.label, years) : r.label)
  const valueSpeech = (r, k, m) => (cum ? runningSpeech(r.values[k], r.day?.[k], m) : cellSpeech(r.values[k], m))
  const speechOf = (r) => `${r.label}: ${ms.map((m, k) => `${multi ? `${nameOf(m, k)} ` : ''}${valueSpeech(r, k, m)}`).join('; ')}`
  const missing = ms.map((m, k) => ({ m, k, rows: rows.filter((r) => typeof r.values[k]?.value !== 'number' && !r.values[k]?.hidden) }))
    .filter((x) => x.rows.length)
  const hidden = rows.flatMap((r) => ms.map((m, k) => (r.values[k]?.hidden ? `${shown(r)}${multi ? ` (${nameOf(m, k)})` : ''}: ${r.values[k].text}` : null)))
    .filter(Boolean)
  const small = rows.flatMap((r) => ms.map((m, k) => (r.values[k]?.small ? `${shown(r)}${multi ? ` (${nameOf(m, k)})` : ''}` : null)))
    .filter(Boolean)
  // The periods with nothing drawn, in one line on a board: named while they are few, counted when they are not.
  const [one, many] = PERIOD[p.def?.split?.by] || ['period', 'periods']
  const gone = !board ? [] : [
    [rows.filter((r) => r.values.every((c) => typeof c?.value !== 'number') && r.values.some((c) => c?.hidden)), `too few ${unitWord(ms[0]?.unit)}`],
    [rows.filter((r) => r.values.every((c) => typeof c?.value !== 'number' && !c?.hidden)), 'no data'],
  ].filter(([list]) => list.length).map(([list, why]) => (list.length <= NAME_MOST ? `${list.map(shown).join(', ')}: ${why}.`
    : `${list.length} ${list.length === 1 ? one : many} with ${why} ${list.length === 1 ? 'is' : 'are'} left out.`))
  // The pointer overlay: x (in the SVG, which is drawn at scale 1) to the nearest period.
  const xAt = (e) => {
    const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect?.()
    return (e.clientX ?? 0) - (box?.left || 0)
  }
  const markOf = (svg, i) => svg?.querySelector(`[data-period="${i}"]`)
  return (
    <div className={styles.chartWrap}>
      <div className={styles.chartFit} ref={boxRef}>
        <svg className={styles.chart} viewBox={`0 0 ${width} ${H}`} width={width} height={H} role="group"
          aria-label={`${ms.map(nameOf).join(', ')} over time`} data-testid="built-line-view" data-dots={look?.dots === false ? 'off' : undefined} {...group.groupProps}>
          {solo && (
            <defs>
              {sides.map((x) => <clipPath key={x.key} id={`${ddId}-${x.key}`}><rect x={0} y={x.y} width={width} height={x.h} /></clipPath>)}
              {/* The fill is strongest at the line's furthest reach and gone by its zero (or the floor). */}
              {sides.map((x) => (
                <linearGradient key={`g${x.key}`} id={`${ddId}-${x.key}-fill`} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={x.key === 'down' ? H - PAD_B : padT} y2={x.foot}>
                  <stop offset="0" className={x.area} stopOpacity="0.26" /><stop offset="1" className={x.area} stopOpacity="0.02" />
                </linearGradient>
              ))}
            </defs>
          )}
          {marks.map((v) => (
            <line key={`g${v}`} x1={padL} x2={width - padR} y1={yOfs[0](v)} y2={yOfs[0](v)} className={v === 0 && signed ? styles.zeroRule : styles.rule} data-rule={v} />
          ))}
          {bands.length > 0 && !solo && (
            <defs>
              <pattern id={ddId} data-dd-pattern="" patternUnits="userSpaceOnUse" width="6" height="6"
                patternTransform="rotate(45)">
                <line x1="0" y1="0" x2="0" y2="6" className={styles.ddHatch} />
              </pattern>
            </defs>
          )}
          {!solo && <line x1={padL} x2={padL} y1={PAD_T} y2={H - PAD_B} className={styles.axis} />}
          {!solo && (
            <text x={padL - 4} y={PAD_T} className={styles.tick} textAnchor="end" dominantBaseline="middle"
              data-axis="max">{ticks[0]}</text>
          )}
          {!solo && (
            <text x={padL - 4} y={H - PAD_B} className={styles.tick} textAnchor="end" dominantBaseline="middle"
              data-axis="min">{ticks[1]}</text>
          )}
          {!solo && lo0 < 0 && hi0 > 0 && (
            <line x1={padL} x2={width - padR} y1={yOfs[0](0)} y2={yOfs[0](0)} className={styles.grid} />
          )}
          {/* A single series carries a faint fill (a Journal board only): to its zero, or to the plot's floor. */}
          {solo && look?.fill !== false && runsOf(0).filter((pts) => pts.length > 1).flatMap((pts, j) => sides.map((x) => (
            <polygon key={`a${j}${x.key}`} data-area={x.key} aria-hidden="true" clipPath={`url(#${ddId}-${x.key})`} fill={`url(#${ddId}-${x.key}-fill)`} pointerEvents="none"
              points={`${pts.join(' ')} ${pts[pts.length - 1].split(',')[0]},${x.foot} ${pts[0].split(',')[0]},${x.foot}`} />
          )))}
          {/* What was given back from the high: hatched in a note; on a board a soft wash under the dashed high it fell from. */}
          {bands.map((b, j) => (solo ? (
            <g key={`dd${j}`} aria-hidden="true">
              <polygon points={b.points} className={styles.ddSoft} data-dd-band="" />
              <polyline points={b.high} className={styles.ddHigh} fill="none" />
            </g>
          ) : <polygon key={`dd${j}`} points={b.points} fill={`url(#${ddId})`} className={styles.ddBand} data-dd-band="" />))}
          {solo && runsOf(0).flatMap((pts, j) => sides.map((x, n) => (
            <polyline key={`s${j}${x.key}`} points={pts.join(' ')} className={x.line} fill="none" clipPath={`url(#${ddId}-${x.key})`}
              data-measure={n === 0 ? 1 : undefined} />
          )))}
          {!solo && ms.map((m, k) => runsOf(k).map((pts, j) => (
            <polyline key={`m${k}r${j}`} points={pts.join(' ')} className={styles.line} fill="none"
              strokeDasharray={DASHES[k] || undefined} data-measure={k + 1} />
          )))}
          {active !== null && rows[active] && (
            <line x1={xs[active]} x2={xs[active]} y1={padT} y2={H - PAD_B} className={styles.guide}
              data-testid="built-line-guide" />
          )}
          {rows.map((r, i) => {
            const speech = speechOf(r)
            const mark = group.itemProps(i, drillFor(onDrill, r, r.label), speech)
            // Focus from the keyboard shows this period's readout; leaving clears it.
            const focus = mark.onFocus ? {
              onFocus: (e) => {
                mark.onFocus(e)
                if (!lastInputWasKey()) return
                selBy.current = 'key'
                setSel(i)
              },
              onBlur: () => {
                if (selBy.current !== 'key') return
                selBy.current = null
                setSel(null)
              },
            } : {}
            return (
              <g key={r.key} className={styles.mark} data-period={i} data-active={active === i ? '' : undefined} {...mark} {...focus}>
                <title>{speech}</title>
                {/* Its focus band (the keyboard's ring); the pointer goes to the overlay. */}
                <rect x={xs[i] - Math.max(step, 8) / 2} y={padT - 6} width={Math.max(step, 8)} height={H - PAD_B - padT + 12}
                  className={styles.band} />
                {ms.map((m, k) => {
                  const c = r.values[k]
                  if (typeof c?.value !== 'number') return null
                  return (
                    <circle key={`d${k}`} cx={xs[i]} cy={yOfs[k](c.value)} r={DOT_R} data-small={c.small ? '' : undefined}
                      className={c.small && !solo ? styles.dotHollow : solo && !signed ? styles.dotInk : (c.value < 0 ? styles.dotNeg : styles.dot)} />
                  )
                })}
              </g>
            )
          })}
          {/* The scale, and where the line stands now tagged on it (a round value the tag would sit on gives way). */}
          {marks.map((v) => (nowText && Math.abs(yOfs[0](v) - nowY) < TAG_CLEAR ? null : (
            <text key={`t${v}`} x={width - 2} y={yOfs[0](v)} className={styles.tick} textAnchor="end" dominantBaseline="middle" data-tick="">{axisText(v, ms[0].fmt, markStep)}</text>
          )))}
          {nowText && (
            <g data-now="" className={!signed ? styles.nowInk : rows[lastAt].values[0].value < 0 ? styles.nowDown : styles.nowUp} aria-hidden="true">
              <circle cx={xs[lastAt]} cy={nowY} r={3} />
              <rect x={width - padR + 5} y={nowY - 9} width={padR - 5} height={18} rx={4} />
              <text x={width - 2 - 3} y={nowY + 0.5} textAnchor="end" dominantBaseline="middle">{nowText}</text>
            </g>
          )}
          {/* The pointer target, last so it is on top: the whole plot, answering the nearest period. */}
          <rect x={padL} y={0} width={Math.max(0, width - padL)} height={Math.max(floor, H - PAD_B)}
            className={`${styles.overlay} ${onDrill ? styles.overlayDrill : ''}`} data-hit="" data-overlay=""
            data-drill-surface=""
            onPointerDown={(e) => { pointer.current = e.pointerType || '' }}
            onPointerMove={(e) => { if (e.pointerType !== 'touch') setHover(nearestIndex(xs, xAt(e))) }}
            onPointerLeave={(e) => {
              setHover(null)
              // a mouse or pen that leaves takes any tap selection with it (a keyboard one stays with its focus)
              if ((e.pointerType === 'mouse' || e.pointerType === 'pen') && selBy.current === 'tap') {
                selBy.current = null
                setSel(null)
              }
            }}
            onClick={(e) => {
              const i = nearestIndex(xs, xAt(e))
              const drill = drillFor(onDrill, rows[i], rows[i].label)
              const opener = () => markOf(e.currentTarget.ownerSVGElement, i) || e.currentTarget
              // The click's own pointer type, else the press that started it. A mouse or a pen beats the touch
              // tier (a narrow desktop window): it hovers to read, so one click drills and selects nothing.
              const kind = e.nativeEvent?.pointerType || pointer.current
              if (kind === 'mouse' || kind === 'pen') {
                if (selBy.current === 'tap') { selBy.current = null; setSel(null) }
                if (drill) drill(opener())
                return
              }
              const touch = kind === 'touch' || isTouch
              // read-only: a tap reads; touch: the first tap selects, a second on the same period drills
              selBy.current = 'tap'
              setSel(i)
              if (!drill || (touch && sel !== i)) return
              drill(opener())
            }} />
          {solo && axisPicks(rows.length, width - padR).map((i, n, all) => (
            <text key={`x${i}`} x={xs[i]} y={H - 6} className={styles.tick} data-day=""
              textAnchor={rows.length === 1 ? 'middle' : i === 0 ? 'start' : n === all.length - 1 ? 'end' : 'middle'}>{shown(rows[i])}</text>
          ))}
          {!solo && <text x={xs[0]} y={H - 8} className={styles.tick} textAnchor={rows.length > 1 ? 'start' : 'middle'}>{shown(rows[0])}</text>}
          {!solo && rows.length > 1 && (
            <text x={xs[xs.length - 1]} y={H - 8} className={styles.tick} textAnchor="end">{shown(rows[rows.length - 1])}</text>
          )}
        </svg>
        {active !== null && rows[active] && (() => {
          const lines = [shown(rows[active]), ...ms.map((m, k) => `${multi ? `${nameOf(m, k)}: ` : ''}${valueSpeech(rows[active], k, m)}`)]
          const room = Math.max(0, width - padL)        // never left of the axis
          const w = tip.w || Math.min(room, Math.ceil(Math.max(...lines.map((t) => textW(t, 12)))) + 18)
          const h = tip.h || Math.ceil(lines.length * 12 * 1.35) + 10
          const ys = ms.map((m, k) => rows[active].values[k]?.value)
            .map((v, k) => (typeof v === 'number' ? yOfs[k](v) : null)).filter((y) => y !== null)
          const at = readoutPlace({ ys, h, x: xs[active], w, width: width - (solo ? padR : 0), padL, height: H })
          return (
            <div ref={tipRef} className={styles.readout} aria-hidden="true" data-testid="built-line-readout"
              data-place={at.v}
              style={{ left: at.left, maxWidth: room, ...(at.v === 'at' ? { top: at.top }
                : at.v === 'top' ? { top: TIP_EDGE } : { bottom: TIP_EDGE }) }}>
              {lines.map((t, k) => <div key={`t${k}`} className={k === 0 ? styles.readoutHead : undefined}>{t}</div>)}
            </div>
          )
        })()}
      </div>
      {multi && (
        <ul className={styles.legend} data-testid="built-line-legend">
          {ms.map((m, k) => {
            const vs = known(k)
            const span = vs.length ? `${fmtValue(Math.min(...vs), m.fmt)} to ${fmtValue(Math.max(...vs), m.fmt)}` : 'no data'
            return (
              <li key={`l${k}`} data-legend={k + 1}>
                <svg width="28" height="10" aria-hidden="true">
                  <line x1="1" x2="27" y1="5" y2="5" className={styles.line} strokeDasharray={DASHES[k] || undefined} />
                </svg>
                {`${nameOf(m, k)} (${span})`}
              </li>
            )
          })}
          <li>Each line is on its own scale; the axis is the first.</li>
        </ul>
      )}
      {bands.length > 0 && (
        <ul className={styles.legend} data-testid="built-line-dd-legend">
          <li>
            <svg width={solo ? 16 : 28} height={solo ? 10 : 12} aria-hidden="true">
              {solo ? <><rect x="0" y="1" width="16" height="9" className={styles.ddSoft} /><line x1="0" x2="16" y1="1" y2="1" className={styles.ddHigh} /></>
                : <rect x="0" y="0" width="28" height="12" fill={`url(#${ddId})`} className={styles.ddBand} />}
            </svg>
            {DRAWDOWN_LEGEND}
          </li>
        </ul>
      )}
      {gone.length > 0 && <p className={styles.caption} data-testid="built-line-gone">{gone.join(' ')}</p>}
      {!board && missing.map((x) => (
        <p key={`n${x.k}`} className={styles.caption}>
          {`No data for ${x.rows.map(shown).join(', ')}${multi ? ` (${nameOf(x.m, x.k)})` : ''}.`}
        </p>
      ))}
      {!board && hidden.length > 0 && <p className={styles.caption}>{hidden.join(' · ')}</p>}
      {small.length > 0 && !board && (
        <p className={styles.caption} data-testid="built-line-small">
          <span className={styles.badge}>{SMALL_SAMPLE}</span>{` ${small.join(', ')} (drawn hollow)`}
        </p>
      )}
    </div>
  )
}
