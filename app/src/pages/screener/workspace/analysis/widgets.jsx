// The widgets that draw a list: its figures, its groups, the spread of a number, two numbers against each other, its
// heat map, and another screen beside it. Pressing part of a picture leaves only those stocks in the list (screenBus.js);
// pressing it again, or "Show all" over the list, brings the rest back. Pressing a stock puts it on the chart.
import { useMemo, useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { formatNumber, formatPercent } from '../../../../lib/presentation/presentationPrimitives'
import Facts from '../../focus/Facts'
import focus from '../../focus/FocusScreener.module.css'
import { COMPARE, GROUPS, HEAT, NUMBERS, PLOT, SPREAD } from '../widgetTypes'
import {
  EVERY_STOCK, MAX_FIGURES, MOST_DOTS, MOST_TILES, STATS, TINT, askCompare, askGroups, askNumber, askPoints, askSpread,
  barPart, barsLit, boxPart, groupPart, nameIn, namesPart, sayMeasure, yesPart,
} from './asks'
import { isList, isSigned, labelOf, lastClose, midLabel, sayTick, sayValue, stocks, tileColor, wordOf } from './fields'
import Frame, { Picture, Say } from './Frame'
import { Down, Tip } from './marks'
import { axisOf, barPath, placeEnd, placeNames, squarify, ticksOf, wideOf } from './geometry'
import PickOne, { PickMeasure } from './PickOne'
import { useAnswer, useSize } from './useList'
import css from './Analysis.module.css'

export { MatchDays } from './MatchDays'

const way = (field, v) => (isSigned(field) && v ? (v > 0 ? 'up' : 'down') : undefined)
/** A bar's color by an average move: none for one that reads 0.0%, stronger up to 3%. */
const moved = v => (Number.isFinite(v) && Math.abs(v) >= 0.05 ? { way: v > 0 ? 'up' : 'down', ink: `${Math.round(36 + 40 * Math.min(1, Math.abs(v) / 3))}%` } : null)
/** Under a picture that holds only so many stocks. */
const cut = (a, asked) => [a.with_values > a.points.length && `The ${asked.largest ? 'largest' : 'first'} ${formatNumber(a.points.length)} of ${formatNumber(a.with_values)}`, a.blank > 0 && `${stocks(a.blank)} without a value`]
const nameOf = (about, key) => nameIn(about.fields, key)

/** A field to choose, on a widget's line of controls. */
function PickField({ about, label, value, type = 'range', onPick, none = null }) {
  const groups = about.fields.groups(type, [value])
  return (
    <PickOne label={`${label}: ${value ? nameOf(about, value) : none}. Change`} className={`${focus.linkBtn} ${css.choice}`} value={value || 'none'} find="Find a field" onPick={onPick}
      groups={none ? [{ key: 'none', label: '', items: [{ key: 'none', label: none }] }, ...groups] : groups}>
      {label} <b>{value ? nameOf(about, value) : none}</b><Down />
    </PickOne>
  )
}
// The arrow keys go from one mark to the next; one of them at a time is a stop for Tab.
const stepMarks = e => {
  const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
  const marks = by && [...e.currentTarget.querySelectorAll('[data-mark]')]
  const i = marks ? marks.indexOf(e.target) : -1
  if (i < 0) return
  e.preventDefault()
  e.stopPropagation() // a Watchlist on the board takes the arrow keys from anywhere on the page
  marks[Math.max(0, Math.min(marks.length - 1, i + by))].focus()
}

// ── figures ──
export const Numbers = p => <Frame type={NUMBERS} {...p}>{(about, set) => <Figures about={about} set={set} />}</Frame>
function Figures({ about, set }) {
  const { figures } = about.set
  const put = (i, next) => set({ figures: figures.flatMap((f, j) => (j !== i ? [f] : next ? [next] : [])) })
  return (
    <div className={css.figures}>
      {figures.map((f, i) => <Figure key={`${i}${f.stat}${f.field}`} about={about} figure={f} onPick={m => put(i, m)} onRemove={figures.length > 1 ? () => put(i, null) : null} />)}
      {figures.length < MAX_FIGURES && (
        <PickMeasure className={css.add} label="Add a figure" title="Add a figure" measure={{ stat: 'avg', field: null }} fields={about.fields} countNote="" onPick={m => set({ figures: [...figures, m] })}>
          <UIcon name="plus" size={14} gold={false} />
        </PickMeasure>
      )}
    </div>
  )
}
function Figure({ about, figure, onPick, onRemove }) {
  const field = about.fields.of(figure.field)
  const all = about.own?.kind === 'all'
  const here = useAnswer(useMemo(() => askNumber(about.spec, figure), [about.spec, figure]))
  const market = useAnswer(useMemo(() => (all ? null : askNumber(EVERY_STOCK, figure)), [all, figure]))
  const say = a => (!a ? '' : figure.stat === 'count' ? formatNumber(a.value) : sayValue(field, a.value, figure.stat))
  const label = sayMeasure(about.fields, figure)
  const failed = here.error && (!here.answer || here.late)
  const shown = failed ? 'Not available' : say(here.answer)
  const old = !failed && lastClose(here.answer, about.fields, [figure.field])
  const refused = failed && (here.error.status === 400 || here.error.status === 422) // the same answer every time
  const again = failed && !refused // then Retry stands where the number would
  const picture = (
    <PickMeasure className={css.figure} label={`${label}: ${shown || 'loading'}. Change this figure`} measure={figure} fields={about.fields} countNote="How many stocks are on the list." onPick={onPick}
      foot={close => <>
        {figure.stat === 'share' && field && <button type="button" className={focus.linkBtn} onClick={() => { about.press(yesPart(field)); close() }}>{about.lit?.keep.key === field.key ? 'Show the whole list' : 'Show only these stocks'}</button>}
        {onRemove ? <button type="button" className={focus.linkBtn} onClick={() => { close(); onRemove() }}>Remove this figure</button> : <span />}
      </>}>
      <span className={css.figureName}>{label}</span>
      <span className={css.figureValue} data-late={here.late ? '' : undefined} data-small={refused ? '' : undefined} data-way={figure.stat === 'share' ? undefined : way(field, here.answer?.value)}>{again ? '' : shown}</span>
      <span className={css.figureOf} title={old?.text}><Facts text={[all || !market.answer ? '' : figure.stat === 'count' ? `of ${formatNumber(market.answer.value)}` : `Market ${say(market.answer)}`, old?.day].filter(Boolean).join(' · ')} /></span>
    </PickMeasure>
  )
  return again ? <div className={css.missed}>{picture}<button type="button" className={focus.linkBtn} aria-label={`Retry: ${label}`} onClick={about.retry}>Retry</button></div> : picture
}

// ── groups ──
const GROUP_STATS = [STATS[0], ['of_all', 'Share of each group on the list'], ...STATS.slice(1)]
export const Breakdown = p => (
  <Frame type={GROUPS} {...p} controls={(about, set) => <>
    <PickField about={about} label="By" type="enum" value={about.set.by} onPick={by => set({ by })} />
    <PickMeasure className={`${focus.linkBtn} ${css.choice}`} label={`Show: ${sayMeasure(about.fields, about.set)}. Change`} measure={about.set} stats={GROUP_STATS} fields={about.fields} onPick={set}
      countNote={about.set.stat === 'of_all' ? 'Of all the stocks in a group, how many are on this list.' : 'How many stocks of the list are in each group.'}>
      Show <b>{sayMeasure(about.fields, about.set)}</b><Down />
    </PickMeasure>
  </>}>{about => <Groups about={about} />}</Frame>
)
function Groups({ about }) {
  const { by, stat, field: of } = about.set
  // By the day's move, unless the bars are already of a number with an up and a down.
  const tint = about.fields.of(TINT) && !(of && isSigned(about.fields.of(of))) ? TINT : null
  const got = useAnswer(useMemo(() => askGroups(about.spec, { by, stat, field: of }, tint), [about.spec, by, stat, of, tint]))
  return (
    <Picture about={about} got={got} notes={(a, asked) => [
      a.rest && `${formatNumber(a.rest.groups)} more ${a.rest.groups === 1 ? 'group' : 'groups'} not shown`,
      a.blank > 0 && `${stocks(a.blank)} without ${midLabel(nameOf(about, asked.by))}`,
      a.many && 'A stock can be in several groups',
    ]}>
      {(a, asked) => {
        if (!a.groups.length) return <Say text={`No stock on this list has ${midLabel(nameOf(about, asked.by))}.`} />
        const group = about.fields.of(asked.by) || { key: asked.by }, field = about.fields.of(asked.field)
        const how = asked.of_all ? 'share' : asked.stat || null
        const rows = a.groups.map(g => ({ ...g, v: asked.of_all ? (g.of ? 100 * g.n / g.of : null) : how ? g.value : g.n }))
        const known = rows.map(r => r.v).filter(Number.isFinite)
        const lo = Math.min(0, ...known), hi = Math.max(0, ...known), wide = hi - lo || 1
        const lit = about.lit?.mark || null
        const day = asked.tint && a.groups.some(g => Number.isFinite(g.tint)) ? about.fields.of(asked.tint) : null
        const press = (key, more) => { // with Ctrl or Shift, one more group or one less
          const keys = more && lit ? (lit.includes(key) ? lit.filter(k => k !== key) : [...lit, key]) : [key]
          if (keys.length) about.press(groupPart(group, keys))
          else about.whole()
        }
        return (
          <div className={css.rows} role="group" aria-label={`${sayMeasure(about.fields, about.set)} by ${midLabel(labelOf(group))}`} onKeyDown={stepMarks} data-lit={lit ? '' : undefined} data-day={day ? '' : undefined}>
            <div className={css.rowHead} aria-hidden="true"><span>{labelOf(group)}</span><span /><span>{how ? sayMeasure(about.fields, asked.of_all ? { stat: 'of_all' } : asked) : 'Stocks'}</span><span>{how ? 'Stocks' : 'Of the list'}</span>{day && <span title={sayMeasure(about.fields, { stat: 'avg', field: day.key })}>Today</span>}</div>
            {rows.map((r, i) => {
              const word = wordOf(group, r.key), value = how ? sayValue(field, r.v, how) : formatNumber(r.n), on = !!lit?.includes(r.key)
              const beside = asked.of_all ? `${formatNumber(r.n)} of ${formatNumber(r.of)}` : how ? formatNumber(r.n) : formatPercent(100 * r.n / a.n, { decimals: 0 })
              const move = day ? moved(r.tint) : null, moves = day ? sayValue(day, r.tint, 'avg') : ''
              return (
                <button key={r.key} type="button" data-mark="" tabIndex={i ? -1 : 0} className={css.row} aria-pressed={on} title={word}
                  aria-label={`${word}: ${value}, ${how ? stocks(r.n) : `${beside} of the list`}${day ? `, ${moves} today on average` : ''}`} onClick={e => press(r.key, e.ctrlKey || e.metaKey || e.shiftKey)}>
                  <span className={css.rowName}>{word}</span>
                  <span className={css.track}>{Number.isFinite(r.v) && <i data-way={day ? move?.way : how === 'share' ? undefined : way(field, r.v)} data-left={r.v < 0 ? '' : undefined} style={{ '--ink': move?.ink, left: `${100 * (Math.min(0, r.v) - lo) / wide}%`, width: `${100 * Math.abs(r.v) / wide}%` }} />}</span>
                  <span className={css.rowValue}>{value}</span>
                  <span className={css.rowBeside}>{beside}</span>
                  {day && <span className={css.rowMove} data-way={move?.way}>{moves}</span>}
                </button>
              )
            })}
          </div>
        )
      }}
    </Picture>
  )
}

// ── the spread of one number ──
const BIN_STEPS = [8, 12, 18, 26, 36]
export const Spread = p => (
  <Frame type={SPREAD} {...p} controls={(about, set) => <PickField about={about} label="Of" value={about.set.field} onPick={field => set({ field })} />}>{about => <Bars about={about} />}</Frame>
)
function Bars({ about }) {
  const [box, size] = useSize()
  const want = size && (BIN_STEPS.findLast(n => n * 22 <= size.width) || BIN_STEPS[0]) // as many as fit it, so asked once its width is known
  const got = useAnswer(useMemo(() => (want ? askSpread(about.spec, { field: about.set.field }, want) : null), [about.spec, about.set.field, want]))
  return (
    <Picture about={about} got={got} box={box} size={size} notes={(a, asked) => [a.blank > 0 && `${stocks(a.blank)} without ${midLabel(nameOf(about, asked.field))}`]}>
      {(a, asked) => (a.bins.length ? <Histogram about={about} a={a} field={about.fields.of(asked.field) || { key: asked.field }} size={size} /> : <Say text={`No stock on this list has ${midLabel(nameOf(about, asked.field))}.`} />)}
    </Picture>
  )
}
function Histogram({ about, a, field, size }) {
  const [at0, setOver] = useState(null), [drawn, setDrag] = useState(null) // the bars being drawn over: [from, to]
  const from = useRef(null)
  const { width, height } = size
  const left = 34, right = 10, top = 26, bottom = 27
  const w = Math.max(40, width - left - right), h = Math.max(30, height - top - bottom)
  const { bins } = a, there = i => i < bins.length // the list is live: a bar under the pointer can be gone
  const over = at0 != null && there(at0) ? at0 : null, drag = drawn?.every(there) ? drawn : null
  const step = bins[0][1] - bins[0][0], lo = bins[0][0], hi = bins.at(-1)[1]
  const most = Math.max(...bins.map(b => b[2]))
  const scale = a.times ? Math.log10 : v => v // bars cut at 1, 2, 5, 10 stand by how many times bigger
  const across = v => left + (scale(Math.min(hi, Math.max(lo, v))) - scale(lo)) / (scale(hi) - scale(lo)) * w, up = n => top + h - n / most * h
  const lit = drag ? bins.map((_, i) => i >= Math.min(...drag) && i <= Math.max(...drag)) : barsLit(bins, about.lit?.mark)
  const edges = [...bins.map(b => b[0]), hi]
  const every = Math.max(1, Math.ceil(edges.length / Math.max(2, Math.floor(w / 62))))
  const said = (e, i) => (a.times && every > 1 ? Number.isInteger(Math.round(Math.log10(e) * 1e6) / 1e6) : i % every === 0)
  const half = a.whole && !a.times ? 0.5 : 0 // a whole number stands in the middle of its bar
  const each = half > 0 && step === 1 // a bar for each number, with its number under it
  const middleOf = i => (across(bins[i][0]) + across(bins[i][1])) / 2
  const row = about.list?.row, at = row?.ticker && row.ticker === about.stock ? row[field.column || field.key] : null
  const mark = Number.isFinite(at) ? across(at < hi ? at + half : at) : null
  const mine = mark == null ? -1 : at < lo ? 0 : at >= hi ? bins.length - 1 : bins.findIndex(([b0, b1]) => at >= b0 && at < b1)
  const sign = ([b0, b1]) => (!isSigned(field) ? undefined : b0 >= 0 ? 'up' : b1 <= 0 ? 'down' : undefined) // one across zero is neither
  const middle = across(a.median + half)
  const say = i => barPart(field, a, i, i)?.text ?? labelOf(field)
  const press = (i, more) => {
    const were = more && lit?.includes(true) ? [lit.indexOf(true), lit.lastIndexOf(true)] : [i, i]
    about.press(barPart(field, a, Math.min(i, were[0]), Math.max(i, were[1])))
  }
  const middleText = `Median ${sayValue(field, a.median, 'median')}`, markText = `${row?.ticker} ${sayValue(field, at)}`
  const mid = placeEnd(middle, middleText, width), end = placeEnd(mark ?? 0, markText, width)
  const clash = mark != null && Math.abs(mark - middle) < 6.4 * (middleText.length + markText.length) / 1.6
  return (
    <div className={css.chart} role="group" aria-label={`${labelOf(field)}, how many stocks at each value`} onKeyDown={stepMarks} onPointerLeave={() => { setOver(null); from.current = null; setDrag(null) }}
      onPointerUp={() => { if (drag && drag[0] !== drag[1]) about.press(barPart(field, a, Math.min(...drag), Math.max(...drag))); from.current = null; setDrag(null) }}>
      <svg width={width} height={height} aria-hidden="true">
        {ticksOf(0, most, h > 110 ? 4 : 2).ticks.filter(n => Number.isInteger(n)).map(n => <g key={n}><line className={n ? css.grid : css.base} x1={left} x2={left + w} y1={up(n)} y2={up(n)} /><text className={css.tick} x={left - 6} y={up(n) + 4} textAnchor="end">{formatNumber(n)}</text></g>)}
        {bins.map(([b0, b1, n], i) => { const wide = Math.min(across(b1) - across(b0) - 2, each ? 44 : Infinity), y = up(n); return n > 0 && <path key={b0} className={css.stick} data-on={lit?.[i] ? '' : undefined} data-off={lit && !lit[i] ? '' : undefined} data-over={over === i ? '' : undefined} data-mine={i === mine ? '' : undefined} data-way={sign(bins[i])} d={barPath(middleOf(i) - wide / 2, Math.max(1, wide), y, top + h)} /> })}
        {each ? bins.map(([b0], i) => (i % every === 0 ? <text key={b0} className={css.tick} x={middleOf(i)} y={top + h + 15} textAnchor="middle">{sayTick(field, b0, 1)}</text> : null)) : edges.map((e, i) => (said(e, i) ? <text key={e} className={css.tick} x={across(e)} y={top + h + 15} textAnchor={i === 0 ? 'start' : i === edges.length - 1 ? 'end' : 'middle'}>{sayTick(field, e, a.times ? e : step)}</text> : null))}
        <line className={css.median} x1={middle} x2={middle} y1={top} y2={top + h} />
        {!clash && <text className={css.lineName} x={mid.x} y={12} textAnchor={mid.anchor}>{middleText}</text>}
        {mark != null && <><line className={css.mine} x1={mark} x2={mark} y1={top - 2} y2={top + h} /><text className={css.mineName} x={end.x} y={12} textAnchor={end.anchor}>{markText}</text></>}
      </svg>
      {bins.map(([b0, b1, n], i) => (
        <button key={b0} type="button" data-mark="" tabIndex={i ? -1 : 0} className={css.hit} aria-pressed={!!lit?.[i]} aria-label={`${say(i)}: ${stocks(n)}`} disabled={!n && !drag}
          style={{ left: across(b0), width: across(b1) - across(b0), top, height: h }}
          onFocus={() => setOver(i)} onBlur={() => setOver(null)} onPointerEnter={e => { setOver(i); if (e.buttons === 1 && from.current != null && there(from.current)) setDrag([from.current, i]) }}
          onPointerDown={e => { if (e.pointerType !== 'touch' && !e.shiftKey) from.current = i }} onClick={e => press(i, e.shiftKey)} />
      ))}
      {over != null && !drag && <Tip x={middleOf(over)} y={up(bins[over][2]) - 14} width={width}><b>{stocks(bins[over][2])}</b><span>{say(over)}</span><span>{formatPercent(100 * bins[over][2] / (a.n - a.blank), { decimals: 0 })} of the list</span></Tip>}
    </div>
  )
}

// ── two numbers against each other ──
export const ListScatter = p => (
  <Frame type={PLOT} {...p} controls={(about, set) => <>
    <PickField about={about} label="Across" value={about.set.x} onPick={x => set({ x })} />
    <PickField about={about} label="Up" value={about.set.y} onPick={y => set({ y })} />
    <PickField about={about} label="Size" value={about.set.size} none="All the same" onPick={size => set({ size: size === 'none' ? undefined : size })} />
  </>}>{about => <Dots about={about} />}</Frame>
)
function Dots({ about }) {
  const [box, size] = useSize()
  const { x, y, size: by } = about.set
  const got = useAnswer(useMemo(() => askPoints(about.spec, by ? [x, y, by] : [x, y], MOST_DOTS, by), [about.spec, x, y, by]))
  return (
    <Picture about={about} got={got} box={box} size={size} notes={cut}>
      {(a, asked) => (a.points.length ? <Plot about={about} points={a.points} fields={asked.fields.map(k => about.fields.of(k) || { key: k })} size={size} /> : <Say text="No stock on this list has both numbers." />)}
    </Picture>
  )
}
function Plot({ about, points, fields: [fx, fy, fs], size }) {
  const [over, setOver] = useState(null), [rect, setRect] = useState(null) // [x0, y0, x1, y1] in pixels, while it is drawn
  const start = useRef(null)
  const { width, height } = size
  const left = 46, right = 14, top = 22, bottom = 36
  const w = Math.max(40, width - left - right), h = Math.max(40, height - top - bottom)
  const X = useMemo(() => axisOf(points.map(p => p[1]), left + 8, left + w - 8, Math.floor(w / 76)), [points, w])
  const Y = useMemo(() => axisOf(points.map(p => p[2]), top + h - 8, top + 8, Math.floor(h / 44)), [points, h])
  const dots = useMemo(() => {
    const most = fs ? Math.max(...points.map(p => p[3]).filter(v => v > 0), 0) : 0
    return points.map(([t, vx, vy, vs]) => ({ t, vx, vy, vs, x: X.at(vx), y: Y.at(vy), r: fs ? (vs > 0 ? 3 + 13 * Math.sqrt(vs / most) : 3) : 4, text: t }))
  }, [points, X, Y, fs])
  const names = useMemo(() => {
    // The chosen one has a ring, and its name is placed first: none of the others is drawn under it.
    const at = dots.findIndex(d => d.t === about.stock), order = at < 0 ? [...dots.keys()] : [at, ...[...dots.keys()].filter(i => i !== at)]
    return placeNames(order.map(i => (i === at ? { ...dots[i], r: dots[i].r + 3 } : dots[i])), {
      left: left + 2, width: width - 4, height: top + h, text: 11 * size.text, most: Math.max(4, Math.min(40, Math.round(w * h / 9000))) }).map(n => ({ ...n, i: order[n.i] }))
  }, [dots, about.stock, width, w, h, size.text])
  const mark = about.lit?.mark, inBox = d => !mark || (d.vx >= mark[0] && d.vx <= mark[1] && d.vy >= mark[2] && d.vy <= mark[3])
  const mine = dots.find(d => d.t === about.stock)
  const spot = e => { const b = e.currentTarget.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top] }
  const nearest = ([px, py]) => { let best = null, far = 24; dots.forEach((d, i) => { const at = Math.max(0, Math.hypot(d.x - px, d.y - py) - d.r); if (at < far) { far = at; best = i } }); return best }
  const move = e => {
    const at = spot(e)
    if (start.current && Math.hypot(at[0] - start.current[0], at[1] - start.current[1]) > 6) { setOver(null); setRect([...start.current, ...at]) } else if (!rect) setOver(dots[nearest(at)]?.t ?? null)
  }
  const done = e => {
    if (rect) {
      const px = [rect[0], rect[2]].sort((p, q) => p - q), py = [rect[1], rect[3]].sort((p, q) => q - p)
      const held = dots.filter(d => d.x >= px[0] && d.x <= px[1] && d.y <= py[0] && d.y >= py[1])
      // Said by the stocks inside it, so what is on the edge of the picture is in or out as it looks.
      const ends = k => { const v = held.map(d => d[k]); return [Math.min(...v), Math.max(...v)] }
      const fine = (k, axis) => Math.max(axis.log ? 10 ** (Math.floor(Math.log10(ends(k)[0])) - 1) : axis.step / 10, held.every(d => Number.isInteger(d[k])) ? 1 : 0)
      if (held.length) about.press(boxPart(fx, fy, ends('vx'), ends('vy'), { x: fine('vx', X), y: fine('vy', Y) }))
    } else if (start.current) { const i = nearest(spot(e)); if (i != null) about.setStock(dots[i].t) }
    start.current = null
    setRect(null)
  }
  const keys = e => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    const i = dots.findIndex(d => d.t === over)
    if (by) { e.preventDefault(); e.stopPropagation(); setOver(dots[i < 0 ? 0 : (i + by + dots.length) % dots.length].t) } else if (e.key === 'Enter' && i >= 0) { e.preventDefault(); about.setStock(over) } else if (e.key === 'Escape' && about.lit) about.whole()
  }
  const seen = dots.find(d => d.t === over) || null // by its name: the list is live, and dots come and go
  const say = d => [[fx, d.vx], [fy, d.vy], ...(fs ? [[fs, d.vs]] : [])].map(([f, v]) => [labelOf(f), sayValue(f, v)])
  const dot = (d, extra) => <circle key={d.t} cx={d.x} cy={d.y} r={d.r} {...extra} />
  return (
    <div className={css.chart} data-plot="" tabIndex={0} role="group" aria-label={`${labelOf(fy)} against ${midLabel(labelOf(fx))}, ${stocks(dots.length)}. The arrow keys step through them; Enter puts one on the chart.`}
      onKeyDown={keys} onBlur={() => setOver(null)} onPointerMove={move} onPointerLeave={() => { setOver(null); start.current = null; setRect(null) }}
      onPointerDown={e => { if (e.button === 0) start.current = spot(e) }} onPointerUp={done}>
      <svg width={width} height={height} aria-hidden="true">
        {X.ticks.map(v => <g key={v}><line className={css.grid} x1={X.at(v)} x2={X.at(v)} y1={top} y2={top + h} /><text className={css.tick} x={X.at(v)} y={top + h + 15} textAnchor="middle">{sayTick(fx, v, X.log ? v : X.step)}</text></g>)}
        {Y.ticks.map(v => <g key={v}><line className={css.grid} x1={left} x2={left + w} y1={Y.at(v)} y2={Y.at(v)} /><text className={css.tick} x={left - 6} y={Y.at(v) + 4} textAnchor="end">{sayTick(fy, v, Y.log ? v : Y.step)}</text></g>)}
        <text className={css.axisName} x={left + w} y={top + h + 30} textAnchor="end">{labelOf(fx)}</text>
        <text className={css.axisName} x={left} y={13}>{labelOf(fy)}</text>
        <g className={css.dots}>{[...dots].sort((p, q) => q.r - p.r).map(d => dot(d, { 'data-off': inBox(d) ? undefined : '' }))}</g>
        {names.map(n => <text key={dots[n.i].t} className={css.dotName} x={n.x} y={n.y + 4}>{dots[n.i].t}</text>)}
        {seen && dot(seen, { className: css.seen })}
        {mine && <>{dot(mine, { className: css.mineDot })}{!names.some(n => dots[n.i] === mine) && <text className={css.dotName} x={Math.min(mine.x + mine.r + 4, width - 4 - wideOf(mine.t, 11 * size.text))} y={mine.y + 4}>{mine.t}</text>}</>}
        {rect && <rect className={css.brush} x={Math.min(rect[0], rect[2])} y={Math.min(rect[1], rect[3])} width={Math.abs(rect[2] - rect[0])} height={Math.abs(rect[3] - rect[1])} />}
      </svg>
      {seen && <Tip x={seen.x} y={seen.y - 24} width={width}><b>{seen.t}</b>{say(seen).map(([l, v]) => <span key={l}>{l} <em>{v}</em></span>)}</Tip>}
      <span className="sr-only" role="status">{seen ? `${seen.t}, ${say(seen).map(p => p.join(' ')).join(', ')}` : ''}</span>
    </div>
  )
}

// ── heat map ──
export const HeatMap = p => (
  <Frame type={HEAT} {...p} controls={(about, set) => <>
    <PickField about={about} label="By" type="enum" value={about.set.by} none="No groups" onPick={by => set({ by })} />
    <PickField about={about} label="Size" value={about.set.size} none="All the same" onPick={size => set({ size })} />
    <PickField about={about} label="Color" value={about.set.tint} onPick={tint => set({ tint })} />
  </>}>{about => <Tiles about={about} />}</Frame>
)
function Tiles({ about }) {
  const [box, size] = useSize()
  const { by, size: big, tint } = about.set
  const got = useAnswer(useMemo(() => askPoints(about.spec, [...new Set([tint, ...(big ? [big] : []), ...(by ? [by] : [])])], MOST_TILES, big), [about.spec, by, big, tint]))
  return (
    <Picture about={about} got={got} box={box} size={size} legend={(a, asked) => a.points.length > 0 && <Key field={about.fields.of(asked.fields[0]) || { key: asked.fields[0] }} points={a.points} />}
      notes={(a, asked) => { const none = a.points.length - sized(a, asked).length; return [...cut(a, asked), none > 0 && `${stocks(none)} at or below zero ${none === 1 ? 'is' : 'are'} not drawn`] }}>
      {(a, asked) => (sized(a, asked).length ? <TileMap about={about} points={sized(a, asked)} fields={asked.fields.map(k => about.fields.of(k) || { key: k, type: 'range' })} big={asked.largest} size={size} /> : <Say text="No stock on this list has these numbers." />)}
    </Picture>
  )
}
/** The stocks a tile can stand for: one at or below zero has no size. */
const sized = (a, { fields, largest }) => { const at = fields.indexOf(largest) + 1; return at ? a.points.filter(p => p[at] > 0) : a.points }
/** The color of a value: green above zero and red below for a number that goes both ways, deeper the further; for any
 *  other, deeper the higher. A few far-out stocks do not set the depth. { lo, hi, of(value) } */
function tintOf(field, points) {
  const signed = isSigned(field)
  const v = points.map(p => (signed ? Math.abs(p[1]) : p[1])).sort((p, q) => p - q), at = s => v[Math.round((v.length - 1) * s)]
  const [from, to] = signed ? [0, at(0.95) || 1] : [at(0.05), at(0.95) > at(0.05) ? at(0.95) : at(0.05) + 1]
  return { lo: signed ? -to : from, hi: to, of: x => {
    const s = Math.min(1, Math.max(0, ((signed ? Math.abs(x) : x) - from) / (to - from)))
    return tileColor(signed ? (x < 0 ? '--danger-ink' : '--success-ink') : '--scr-text', s)
  } }
}
function Key({ field, points }) {
  const { lo, hi, of } = tintOf(field, points), say = v => sayTick(field, v, Math.max((hi - lo) / 10, points.every(p => Number.isInteger(p[1])) ? 1 : 0))
  return <div className={css.scale} title={labelOf(field)}><span>{say(lo)}</span><i style={{ background: `linear-gradient(90deg, ${of(lo)}, ${of((lo + hi) / 2)}, ${of(hi)})` }} /><span>{say(hi)}</span></div>
}
const HEAD = 18
function TileMap({ about, points, fields, big, size }) {
  const tint = fields[0], bigAt = fields.findIndex(f => f.key === big), byAt = fields.findIndex(f => f.type === 'enum')
  const group = byAt > 0 ? fields[byAt] : null
  const groups = useMemo(() => {
    const held = new Map()
    for (const p of points) {
      const cell = String((group && p[byAt + 1]) ?? ''), key = isList(group) ? cell.split(',').find(Boolean) ?? '' : cell
      held.set(key, [...(held.get(key) || []), { p, size: bigAt >= 0 ? p[bigAt + 1] : 1 }])
    }
    const boxes = squarify([...held].map(([key, items]) => ({ key, items, size: items.reduce((n, i) => n + i.size, 0) })), 0, 0, size.width, size.height)
    return boxes.map(b => { const head = group && b.h > 44 && b.w > 40 ? HEAD : 0; return { ...b, key: b.item.key, head, tiles: squarify(b.item.items, b.x + 1, b.y + 1 + head, b.w - 2, b.h - 2 - head) } })
  }, [points, group, byAt, bigAt, size.width, size.height])
  const color = useMemo(() => tintOf(tint, points).of, [tint, points])
  const lit = about.lit?.mark || null
  return (
    <div className={css.map}>
      <div className={css.tiles} role="group" aria-label={`Heat map, ${stocks(points.length)}`} onKeyDown={stepMarks}>
        {groups.map(g => (
          <div key={g.key} data-off={lit && !lit.includes(g.key) ? '' : undefined}>
            {g.head > 0 && (g.key ? <button type="button" className={css.mapHead} aria-pressed={!!lit?.includes(g.key)} style={{ left: g.x + 1, top: g.y + 1, width: g.w - 2, height: HEAD - 1 }} onClick={() => about.press(groupPart(group, [g.key]))}>{wordOf(group, g.key)}</button>
              : <span className={css.mapHead} style={{ left: g.x + 1, top: g.y + 1, width: g.w - 2, height: HEAD - 1 }}>Without one</span>)}
            {g.tiles.map(({ item: { p }, x, y, w, h }) => (
              <button key={p[0]} type="button" data-mark="" tabIndex={p === points[0] ? 0 : -1} data-mine={p[0] === about.stock ? '' : undefined} className={css.tile}
                aria-label={`${p[0]}, ${fields.map((f, i) => `${labelOf(f)} ${f.type === 'enum' ? wordOf(f, g.key) : sayValue(f, p[i + 1])}`).join(', ')}`}
                title={`${p[0]}\n${fields.map((f, i) => (f.type === 'enum' ? wordOf(f, g.key) : `${labelOf(f)} ${sayValue(f, p[i + 1])}`)).join('\n')}`}
                style={{ left: x + 1, top: y + 1, width: Math.max(1, w - 2), height: Math.max(1, h - 2), background: color(p[1]) }} onClick={() => about.setStock(p[0])}>
                {w > 4 + wideOf(p[0], 11.5 * size.text) && h > 17 * size.text && <b>{p[0]}</b>}
                {w > 46 && h > 34 && <span>{sayValue(tint, p[1])}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

// ── two screens ──
export const CompareScreens = p => (
  <Frame type={COMPARE} {...p} controls={(about, set) => <PickOther about={about} set={set}>With <b>{about.screens.now(about.set.with)?.name || 'Choose a screen'}</b><Down /></PickOther>}>
    {(about, set) => (about.set.with ? <Overlap about={about} other={about.screens.now(about.set.with)} />
      : <div className={css.first}><p>Which stocks are in {about.name} and in another screen too?</p><PickOther about={about} set={set} className={focus.btn}>Choose a screen</PickOther></div>)}
  </Frame>
)
const PickOther = ({ about, set, className = `${focus.linkBtn} ${css.choice}`, children }) => (
  <PickOne className={className} label={about.set.with ? `With ${about.screens.now(about.set.with).name}. Change` : 'Choose a screen'} find="Find a screen" value={about.set.with ? about.screens.keyOf(about.set.with) : null} groups={about.screens.groups} onPick={key => set({ with: about.screens.pick(key) })}>{children}</PickOne>
)
function Overlap({ about, other }) {
  const got = useAnswer(useMemo(() => askCompare(about.spec, { filters: other.spec?.filters || [], logic: other.spec?.logic, sort: other.spec?.sort, rank: other.spec?.rank }), [about.spec, other.spec]))
  return (
    <Picture about={about} got={got} always>
      {a => {
        const sides = [['both', 'In both', a.both], ['only', `Only in ${about.name}`, a.only], ['only_other', `Only in ${other.name}`, a.only_other]]
        const all = a.both.n + a.only.n + a.only_other.n
        return (
          <div className={css.overlap}>
            {all > 0 && <div className={css.shares} aria-hidden="true">{[sides[1], sides[0], sides[2]].map(([key, , s]) => s.n > 0 && <i key={key} data-side={key} style={{ flexGrow: s.n }} />)}</div>}
            {sides.map(([key, title, s]) => (
              <section key={key} aria-label={title}>
                <h3><i data-side={key} aria-hidden="true" />{title}<b>{formatNumber(s.n)}</b>
                  {key !== 'only_other' && s.n > 0 && s.n === s.tickers.length && <button type="button" className={focus.linkBtn} aria-pressed={about.lit?.mark === key} onClick={() => about.press(namesPart(key === 'both' ? `Also in ${other.name}` : `Not in ${other.name}`, s.tickers, key))}>{about.lit?.mark === key ? 'Show all' : 'Show in the list'}</button>}
                </h3>
                {s.n > 0 && <div className={css.names}>{s.tickers.map(t => <button key={t} type="button" data-mine={t === about.stock ? '' : undefined} onClick={() => about.setStock(t)}>{t}</button>)}{s.n > s.tickers.length && <span>and {formatNumber(s.n - s.tickers.length)} more</span>}</div>}
              </section>
            ))}
          </div>
        )
      }}
    </Picture>
  )
}
