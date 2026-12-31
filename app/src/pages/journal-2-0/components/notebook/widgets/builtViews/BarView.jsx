import { tableModelOf, measuresOf, cellSpeech, countNoun, signedValue, SMALL_SAMPLE, boardModel } from './builtModel'
import { useCellGroup, drillFor } from './cellGroup'
import { useChartWidth, useHitFloor, nameLines, clipText, clamp, nameW, textW } from './svg'
import styles from './builtViews.module.css'
import { snapshotStyles as s } from '../SnapshotFrame'

/**
 * Built widgets (wave 8, Task 8.14): the Bar view. One horizontal row per group (best first, as the server sorted
 * them), with a bar for each measure (up to three, grouped, top to bottom in the legend's order). Pure inline SVG
 * (`<rect>`, `<text>`), laid out in REAL pixels at the measured width (ruling R-31); never a chart engine, never a
 * fetch. A bar with no value draws no bar and says why ("no data", "Not enough trades yet (n)"), never a
 * zero-length bar that reads as $0. Negatives grow left from one zero line. Each measure has its own scale (they
 * can be dollars and a rate), and every bar carries its value as text, so no bar is read by length alone. Rows come
 * from `tableModelOf`; on a public page they are the server's relabelled ones ("Account N", the W10.7 walk fix).
 *
 * The value column is MEASURED from its widest line (textW, as Line and Scatter size their axis), the hidden
 * sentence and the "small sample" badge included, so nothing is clipped. When one line each would take more than
 * VALUE_MAX of the width (the label and bar columns would be starved), the badge and a hidden sentence go on a
 * second line instead.
 */
const PAD = 6
const BAR = 12
const BAR_GAP = 4
const LINE_H = 14
const ASIDE_LEAST = 300
const VALUE_PX = 12
const BADGE_PX = 11
/** The most of the width the value column may take before its badge and hidden sentences wrap. */
export const VALUE_MAX = 0.4
const MIN_PLOT = 40
// The least a bar's row closes up to on a board when it is pointed at with a mouse (a finger keeps the full floor).
const MOUSE_ROW = 24

/** A hidden sentence split in two at the word nearest its middle ("Not enough trades" / "yet (3)"). */
function split(text) {
  const words = String(text).split(' ')
  if (words.length < 2) return [text]
  let best = 1
  for (let i = 1; i < words.length; i += 1) {
    const a = words.slice(0, i).join(' ').length
    const b = words.slice(i).join(' ').length
    const ba = words.slice(0, best).join(' ').length
    const bb = words.slice(best).join(' ').length
    if (Math.max(a, b) < Math.max(ba, bb)) best = i
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')]
}

/** One value's lines: `[{prefix, text, px, badge}]`. One line (value, then the badge beside it) or, `wrap`, two.
 *  `prefix` (the measure's number, "2 ") is drawn dimmed, on the first line only. */
export function valueLines(c, prefix, wrap, board = false) {
  // On a board a small sample is a faded figure and bar (its meaning is said once, under the bars), and a count has a column
  // of its own past the figures.
  if (board) return valueLines({ ...c, small: false, aside: null }, prefix, wrap)
  if (!wrap) return [{ prefix, text: c.text, px: VALUE_PX, badge: [c.small && SMALL_SAMPLE, c.aside].filter(Boolean).join(' · ') || null }]
  if (c.hidden) return split(c.text).map((t, j) => ({ prefix: j === 0 ? prefix : '', text: t, px: VALUE_PX, badge: null }))
  return [{ prefix, text: c.text, px: VALUE_PX, badge: null },
    ...(c.small || c.aside ? [{ prefix: '', text: [c.small && SMALL_SAMPLE, c.aside].filter(Boolean).join(' · '), px: BADGE_PX, badge: null, isBadge: true }] : [])]
}

/** Slack for proportional glyphs (textW is an average-width estimate; "W" and "%" run wider). */
export const VALUE_SLACK = 8
/** The width one line takes: its dimmed prefix (11 px), its text, and its badge (6 px apart). */
export const lineWidth = (l) => (l.prefix ? textW(l.prefix, BADGE_PX) : 0) + textW(l.text, l.px)
  + (l.badge ? 6 + textW(l.badge, BADGE_PX) : 0)

/** The bar's height for each thickness a board widget may choose (`look.thick`). */
export const THICKNESS = Object.freeze({ thin: 7, regular: BAR, thick: 18 })
/** On a board a bar keeps its proportion to its row: a 12 px bar in a 55 px row reads as a scratch. */
const SHARE = { thin: [0.16, 7, 9], regular: [0.34, 12, 20], thick: [0.5, 18, 28] }
export function boardBar(thick, rowH) {
  const [share, least, most] = SHARE[thick] || SHARE.regular
  return clamp(Math.round(rowH * share), least, most)
}
/** Where zero stands in a plot `w` wide, and how long a full bar is. A side nothing is on takes no room: all gains (or
 *  all losses, whose figures carry their minus) start at the left edge. `neg` / `pos`: the furthest each side goes, as a
 *  share of its own measure's largest bar. */
export function zeroLine(neg, pos, w) {
  if (!(neg > 0) || !(pos > 0)) return { zero: 0, reach: w }
  const reach = w / (neg + pos)
  return { zero: neg * reach, reach }
}

/** A row's height when the frame has room to spare (a board): the rows share the room, each at most `SPREAD_MAX`
 *  times its natural height, so three bars in a tall frame breathe without drifting apart. Never below natural. */
export const SPREAD_MAX = 2
export function spreadRow(rowH, rows, room, pad = PAD, least = rowH) {
  const tall = Math.floor(Number(room) || 0)
  if (!(rows > 0) || tall <= 0) return rowH
  // A little too tall for the frame: the rows close up (never under `least`, what the bars and their figures need)
  // instead of the chart scrolling by a few pixels.
  const fit = Math.floor((tall - pad * 2) / rows)
  if (fit < rowH) return fit >= least ? fit : rowH
  return Math.max(rowH, Math.min(Math.floor(rowH * SPREAD_MAX), Math.floor((tall - pad * 2) / rows)))
}

/** On a board a count is said beside the figure it belongs to ("-$1,801.94  2 trades"), never drawn as a second bar:
 *  dollars and a number of trades have no common length. A widget that only counts still draws its count. */
function countsAside(model, ms) {
  const main = ms.map((m, k) => [m, k]).filter(([m]) => m.kind !== 'count')
  const count = ms.findIndex(m => m.kind === 'count')
  if (!main.length || count < 0) return { model, ms }
  const rows = model.rows.map((r) => {
    const n = r.values[count]?.value
    const aside = typeof n === 'number' ? `${n} ${countNoun(ms[count].unit, n)}` : null
    return { ...r, values: main.map(([, k], i) => (i === 0 && aside && !r.values[k]?.hidden ? { ...r.values[k], aside } : r.values[k])) }
  })
  return { model: { ...model, rows }, ms: main.map(([m]) => m) }
}

export default function BarView({ params, onDrill, width: forced, height: tall, board = false, look = null }) {
  const plain = look?.tone === 'plain'
  const p = params || {}
  const raw = tableModelOf(p)
  const asked = measuresOf(p)
  const { model, ms } = board ? countsAside(boardModel(raw, p), asked) : { model: raw, ms: asked }
  const [boxRef, width] = useChartWidth(forced)
  const floor = useHitFloor()
  const group = useCellGroup()
  if (!model.rows.length || !ms.length) return <p className={s.empty}>{'No rows to show.'}</p>
  const multi = ms.length > 1
  const prefixOf = (k) => (multi ? `${k + 1} ` : '')
  // On a board a row with no figure ("Too few (5)") has no bar either: its words run over the empty plot, on one line,
  // and never widen the figures' column for every other row.
  const loose = (c) => board && ms.length === 1 && typeof c?.value !== 'number'
  const widest = (wrap) => Math.ceil(Math.max(0, ...model.rows.flatMap((r) => ms.flatMap((m, k) =>
    (loose(r.values[k]) ? [] : valueLines(r.values[k] || { text: '' }, prefixOf(k), wrap, board).map(lineWidth))))))
  let wrap = false
  let valueW = widest(false) + PAD * 2 + VALUE_SLACK
  if (valueW > width * VALUE_MAX) { wrap = true; valueW = widest(true) + PAD * 2 + VALUE_SLACK }
  const base = THICKNESS[look?.thick] || BAR
  const linesPerSlot = wrap ? Math.max(1, ...model.rows.flatMap((r) => ms.map((m, k) => valueLines(r.values[k] || { text: '' }, prefixOf(k), !loose(r.values[k]), board).length))) : 1
  const slotH = Math.max(base + BAR_GAP, linesPerSlot * LINE_H)
  const rowH = spreadRow(Math.max(floor, ms.length * slotH + 8, 30), model.rows.length, board ? tall : 0, PAD, Math.max(floor > MOUSE_ROW * 1.5 ? floor : MOUSE_ROW, ms.length * slotH + 2))
  const barH = board && ms.length === 1 ? boardBar(look?.thick, rowH) : base
  // A count beside a figure ("4 trades") stands in a column of its own, so the figures keep one right edge.
  // In a narrow card (a tablet's third) the names need that room more: a name cut to "Reven…" says less than no count.
  const asides = board && width >= ASIDE_LEAST
  const asideW = asides ? Math.ceil(Math.max(0, ...model.rows.map((r) => (r.values[0]?.aside ? textW(r.values[0].aside, BADGE_PX) + 10 : 0)))) : 0
  valueW += asideW
  const widestLabel = Math.ceil(Math.max(0, ...model.rows.map((r) => (board ? nameW : textW)(r.label2 ? `${r.label} · ${r.label2}` : r.label, 12)))) + PAD * 2
  // On a Journal board the label column is as wide as its longest label needs; elsewhere it keeps its share.
  const leastPlot = board ? 30 : MIN_PLOT       // a name whole says more than a few px of bar
  const labelW = Math.max(board ? 40 : 60, Math.min(board ? widestLabel : Infinity, clamp(Math.round(width * (board ? 0.5 : 0.3)), 80, 220), width - valueW - leastPlot - PAD * 2))
  const plotX = labelW + PAD
  const plotW = Math.max(leastPlot, width - labelW - valueW - PAD)
  // A board's figures end on one line at the card's edge; a note's start on one.
  const valueX = board ? width - asideW : width - valueW + PAD
  // One zero line for every measure: in the middle when any measure goes negative, else at the left.
  const anyNeg = model.rows.some((r) => r.values.some((c) => typeof c.value === 'number' && c.value < 0))
  const extents = ms.map((_, k) => Math.max(0, ...model.rows.map((r) => Math.abs(r.values[k]?.value ?? 0))) || 1)
  const furthest = (sign) => Math.max(0, ...ms.map((_, k) => Math.max(0, ...model.rows.map((r) => sign * (r.values[k]?.value ?? 0))) / extents[k]))
  const line = board ? zeroLine(furthest(-1), furthest(1), plotW) : anyNeg ? { zero: plotW / 2, reach: plotW / 2 } : { zero: 0, reach: plotW }
  const zeroX = plotX + line.zero
  const reach = line.reach
  const height = model.rows.length * rowH + PAD * 2
  return (
    <div className={styles.chartFit} ref={boxRef}>
      <svg className={styles.chart} viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="group"
        aria-label={`${ms.map((m) => m.label || 'Value').join(', ')} by row`} data-testid="built-bar-view"
        data-value-wrap={wrap ? '' : undefined} {...group.groupProps}>
        <line x1={zeroX} x2={zeroX} y1={PAD} y2={height - PAD} className={styles.axis} />
        {model.rows.map((r, i) => {
          const what = r.label2 ? `${r.label} · ${r.label2}` : r.label
          const y = PAD + i * rowH
          const slotsTop = y + (rowH - ms.length * slotH) / 2
          const speech = `${what}: ${ms.map((m, k) => `${multi ? `${m.label || `Measure ${k + 1}`} ` : ''}${cellSpeech(r.values[k], m)}`).join('; ')}`
            + `${r.values[0]?.aside ? `, ${r.values[0].aside}` : ''}${r.flagged ? ', Flagged' : ''}`      // also where the card has no room for it
          return (
            <g key={r.key} className={styles.mark} {...group.itemProps(i, drillFor(onDrill, r, what), speech)}>
              <title>{speech}</title>
              <rect x={0} y={y} width={width} height={rowH} className={styles.hit} data-hit="" />
              {(board ? nameLines(what, labelW, !r.flagged && rowH >= LINE_H * 2 ? 2 : 1) : [clipText(what, labelW)]).map((t, j, all) => (
                <text key={`n${j}`} x={board ? 2 : labelW} y={y + rowH / 2 - (r.flagged ? 6 : 0) + (j - (all.length - 1) / 2) * LINE_H} className={styles.label}
                  textAnchor={board ? 'start' : 'end'} dominantBaseline="middle">{t}</text>
              ))}
              {r.flagged && (
                <text x={board ? 2 : labelW} y={y + rowH / 2 + 8} className={styles.flagText} textAnchor={board ? 'start' : 'end'}
                  dominantBaseline="middle">Flagged</text>
              )}
              {ms.map((m, k) => {
                const c = r.values[k] || { text: '', value: null }
                const v = c.value
                const top = slotsTop + k * slotH
                const by = top + (slotH - barH) / 2
                const len = typeof v === 'number' ? (Math.abs(v) / extents[k]) * reach : 0
                const x0 = typeof v === 'number' && v < 0 && line.zero > 0 ? zeroX - len : zeroX
                const sign = board && !plain ? signedValue(c) : null
                const lines = valueLines(c, prefixOf(k), wrap && !loose(c), board)
                const firstY = top + slotH / 2 - ((lines.length - 1) * LINE_H) / 2
                return (
                  <g key={`m${k}`}>
                    {typeof v === 'number' && (
                      <rect x={x0} y={by} width={Math.max(len, 1)} height={barH} data-measure={k + 1} data-small={board && c.small ? '' : undefined}
                        className={`${plain || (board && v !== 0 && signedValue(c) === null) ? styles.barPlain : v < 0 ? styles.barNeg : styles.barPos} ${styles[`barTone${k + 1}`] || ''}`} />
                    )}
                    {asides && c.aside && <text x={width - 2} y={firstY} textAnchor="end" dominantBaseline="middle" className={styles.badgeText} data-aside="">{c.aside}</text>}
                    {lines.map((l, j) => (
                      <text key={`l${j}`} x={board ? valueX - 2 : valueX} y={firstY + j * LINE_H} dominantBaseline="middle" data-value-line=""
                        data-px={l.px} textAnchor={board ? 'end' : undefined} data-small={board && c.small ? '' : undefined}
                        className={`${l.isBadge ? styles.badgeText : (c.hidden || typeof v !== 'number' ? styles.valueDim : styles.value)} ${sign ? (sign < 0 ? styles.valueDown : styles.valueUp) : ''} ${board && c.small ? styles.faint : ''}`.trim()}>
                        {l.prefix && <tspan className={styles.tick} data-prefix="">{l.prefix}</tspan>}
                        {l.text}
                        {l.badge && <tspan dx="6" className={styles.badgeText} data-badge="">{l.badge}</tspan>}
                      </text>
                    ))}
                  </g>
                )
              })}
            </g>
          )
        })}
      </svg>
      {multi && (
        <p className={styles.caption} data-testid="built-bar-legend">
          {`Bars top to bottom: ${ms.map((m, k) => `${k + 1} ${m.label || `Measure ${k + 1}`}`).join(' · ')}. Each measure is on its own scale.`}
        </p>
      )}
    </div>
  )
}
