// What a screen found on each past day: how many stocks, or the ones new that day and the ones gone. Pressing a day puts
// the list on it; the names that came and went stand under the picture.
import { useMemo, useState } from 'react'
import { formatNumber, formatNumberMax } from '../../../../lib/presentation/presentationPrimitives'
import { formatSessionDate } from '../../../../lib/presentation/presentationDates'
import { fmtDay } from '../../../charts/widgets/scanLibrary'
import focus from '../../focus/FocusScreener.module.css'
import Menu, { MenuItem } from '../../focus/Menu'
import { DAYS } from '../widgetTypes'
import { DAY_SHOWS, LOOKS, askDays, wordIn } from './asks'
import { dayNames, stretchesOf } from './days'
import { labelOf, midLabel, stocks } from './fields'
import Frame, { Picture, Say } from './Frame'
import { barPath, placeEnd, ticksOf, wordsWide } from './geometry'
import { Down, Tip } from './marks'
import { useDays, useSize } from './useList'
import css from './Analysis.module.css'

const Pick = ({ label, pairs, value, onPick }) => (
  <Menu label={`${label}: ${wordIn(pairs, value)}. Change`} trigger={<>{label} <b>{wordIn(pairs, value)}</b><Down /></>} triggerClassName={`${focus.linkBtn} ${css.choice}`} width={170}>
    {pairs.map(([key, word]) => <MenuItem key={key} hint={key === value ? 'on' : null} onSelect={() => onPick(key)}>{word}</MenuItem>)}
  </Menu>
)
const showOf = about => about.set.show || (about.spec?.rank?.top_n ? 'moves' : 'found')
const known = d => Number.isFinite(d.n)
/** The days before the first one on file have nothing to draw, so the picture starts at that one. */
const firstOnFile = all => Math.max(0, all.findIndex(d => known(d) || d.wait))
const days = n => `${formatNumber(n)} ${n === 1 ? 'day' : 'days'}`
const listed = words => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0])

export const MatchDays = p => (
  <Frame type={DAYS} past {...p} controls={(about, set) => <>
    <Pick label="Show" pairs={DAY_SHOWS} value={showOf(about)} onPick={show => set({ show })} />
    <Pick label="Last" pairs={LOOKS} value={about.set.look} onPick={look => set({ look })} />
  </>}>{about => <Days about={about} />}</Frame>
)

function Days({ about }) {
  const [box, size] = useSize()
  const got = useDays(useMemo(() => askDays(about.spec, about.set.look), [about.spec, about.set.look]))
  const a = got.answer, again = () => { got.forget(); about.retry() }
  const counted = a?.days.filter(known) || []
  // Under the picture: the day the list is on, else the last one that can be told from the day before it.
  const told = counted.length && !got.error ? a.days.find(d => d.d === about.onDay) || counted.findLast(d => d.news) || counted.at(-1) : null
  return (
    <>
      <Picture about={about} got={got} box={box} size={size}
        legend={x => x.failed && counted.length > 0 && <button type="button" className={focus.linkBtn} onClick={again}>Retry</button>}
        notes={x => {
          const first = firstOnFile(x.days), gaps = x.days.slice(first).filter(d => !known(d) && !d.wait).length, cut = x.days.findLast(d => d.cut)
          return [
            x.left > 0 && (x.failed ? `${days(x.left)} could not be counted` : `Counting, ${days(x.left)} to go`),
            about.narrowed && 'Of the whole screen, not only the part on show',
            cut && `${stocks(cut.of)} on file from ${formatSessionDate(cut.d)}, ${formatNumber(cut.cut)} before`,
            first > 0 && `No day before ${formatSessionDate(x.days[first].d)} is on file`,
            gaps > 0 && `${days(gaps)} not on file`,
          ]
        }}>
        {x => {
          if (x.refused) return <Say text={`This screen cannot be counted on past days. There is no history of ${listed(x.refused.map(r => (about.fields.of(r.key) ? midLabel(labelOf(about.fields.of(r.key))) : r.label)))}.`} />
          if (!counted.length) return x.failed ? <Say text="The past days could not be counted just now." button="Retry" onClick={again} /> : <Say text={x.left ? 'Counting the past days.' : 'None of these days is on file.'} />
          return <Timeline about={about} days={x.days.slice(firstOnFile(x.days))} live={x.live} moves={showOf(about) === 'moves'} size={size} />
        }}
      </Picture>
      {told && !got.late && <CameAndWent about={about} day={told} />}
    </>
  )
}

function Timeline({ about, days: all, live, moves, size }) {
  const [over, setOver] = useState(null) // a day, by its date: the days move on
  const { width, height, text } = size
  const left = 34, right = 10, top = 20, bottom = 24
  const w = Math.max(40, width - left - right), h = Math.max(30, height - top - bottom)
  const slot = w / all.length, X = i => left + slot * (i + 0.5)
  const stick = Math.max(0.75, Math.min(Math.max(16, slot * 0.42), slot - (slot >= 5 ? 2 : slot >= 3 ? 1 : slot * 0.28)))
  const most = Math.max(1, ...all.map(d => (moves ? d.new : d.n) ?? 0)), least = moves ? Math.max(1, ...all.map(d => d.gone ?? 0)) : 0
  const Y = v => top + h * (most - v) / (most + least)
  const base = Y(0)
  const { ticks } = ticksOf(-least, most, h > 110 ? 4 : 2, 1)
  const names = dayNames(all, { at: X, wide: t => wordsWide(t, 11 * text), left, right: width - 2 })
  const runs = moves ? [] : stretchesOf(all, d => d.n)
  const last = runs.at(-1)
  const at = all.findIndex(d => d.d === over), seen = all[at] || null, mine = all.findIndex(d => d.d === about.onDay)
  const here = mine >= 0 ? mine : all.findIndex(d => d.d === live) // the day the list is on: today's, when it is on no other
  const cut = all.findLastIndex(d => d.cut), cutX = cut > 0 ? left + slot * cut : null
  const medianText = last?.median != null ? `Median ${formatNumberMax(last.median)}` : '', end = medianText && placeEnd(X((last.from + last.to) / 2), medianText, width)
  const cutText = cut > 0 ? (all[cut].of > all[cut].cut ? 'More stocks on file' : 'Fewer stocks on file') : ''
  const cutWide = wordsWide(cutText, 11 * text) + 8 // named to the left of its line, where it does not meet the median's name
  const go = d => { if (d && known(d)) about.goDay(d.d === live || d.d === about.onDay ? null : d.d) }
  const spot = e => { const b = e.currentTarget.getBoundingClientRect(); return all[Math.min(all.length - 1, Math.max(0, Math.floor((e.clientX - b.left - left) / slot)))] }
  const keys = e => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : by ? (at < 0 ? all.length - 1 : Math.max(0, Math.min(all.length - 1, at + by))) : null
    if (next !== null) { e.preventDefault(); e.stopPropagation(); setOver(all[next].d) } else if (e.key === 'Enter' && seen) { e.preventDefault(); go(seen) }
  }
  const bar = (d, i, v, kind) => v > 0 && (
    <path key={`${d.d}${kind}`} data-day={d.d} className={css.stick} data-kind={kind} data-on={i === here ? '' : undefined} data-over={i === at ? '' : undefined}
      d={kind === 'gone' ? hung(X(i) - stick / 2, stick, base, Y(-v)) : barPath(X(i) - stick / 2, stick, Y(v), base)} />
  )
  return (
    <div className={css.chart} data-plot="" data-days="" tabIndex={0} role="group" onKeyDown={keys} onBlur={() => setOver(null)}
      aria-label={`${moves ? 'Stocks new and gone' : 'Stocks found'} each day, ${fmtDay(all[0].d)} to ${fmtDay(all.at(-1).d)}. The arrow keys step through the days; Enter puts the list on one.`}
      onPointerMove={e => setOver(spot(e)?.d ?? null)} onPointerLeave={() => setOver(null)} onClick={e => go(spot(e))}>
      <svg width={width} height={height} aria-hidden="true">
        {ticks.map(v => <g key={v}><line className={v ? css.grid : css.base} x1={left} x2={left + w} y1={Y(v)} y2={Y(v)} /><text className={css.tick} x={left - 6} y={Y(v) + 4} textAnchor="end">{formatNumber(Math.abs(v))}</text></g>)}
        {at >= 0 && <rect className={css.at} x={left + slot * at} y={top} width={Math.max(1, slot)} height={h} />}
        {all.map((d, i) => (moves ? [bar(d, i, d.new, 'new'), bar(d, i, d.gone, 'gone')] : bar(d, i, d.n, 'found')))}
        {names.map(n => <text key={n.i} className={css.tick} x={n.x} y={top + h + 17} textAnchor="middle">{n.text}</text>)}
        {runs.map(r => r.median != null && <line key={r.from} className={css.median} x1={left + slot * r.from} x2={left + slot * (r.to + 1)} y1={Y(r.median)} y2={Y(r.median)} />)}
        {cutX != null && <line className={css.cut} x1={cutX} x2={cutX} y1={top - 14} y2={top + h} />}
        {cutX != null && cutX - cutWide > left && <text className={css.lineName} x={cutX - 6} y={12} textAnchor="end">{cutText}</text>}
        {medianText && !(cutX != null && cutX - cutWide > left && end.x - wordsWide(medianText, 11 * text) * (end.anchor === 'end' ? 1 : 0.5) < cutX + 4) && <text className={css.lineName} x={end.x} y={12} textAnchor={end.anchor}>{medianText}</text>}
        {moves && <><text className={css.axisName} x={left + 4} y={12}>New</text><text className={css.axisName} x={left + 4} y={top + h - 5}>Gone</text></>}
        {mine >= 0 && <rect className={css.picked} x={left + slot * mine} y={top + h + 1} width={Math.max(3, slot)} height={2} />}
      </svg>
      {seen && <Tip x={X(at)} y={Y(moves ? most : seen.n ?? 0) - 14} width={width}><Told day={seen} moves={moves} /></Tip>}
      <span className="sr-only" role="status">{seen ? sayDay(seen) : ''}</span>
    </div>
  )
}
const hung = (x, w, base, y) => { const r = Math.min(4, w / 2, Math.max(0, y - base)); return `M${x},${base}V${y - r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y - r}V${base}Z` }

const moved = d => `${formatNumber(d.new)} new, ${formatNumber(d.gone)} gone since ${formatSessionDate(d.since)}`
const why = d => (d.wait ? 'Still being counted' : !known(d) ? 'Not on file' : d.cut ? `${formatNumber(d.of)} stocks on file, ${formatNumber(d.cut)} the day before, so none is called new or gone` : d.news ? moved(d) : 'The day before is not on file')
const sayDay = d => `${fmtDay(d.d, true)}: ${known(d) ? `${stocks(d.n)}. ` : ''}${why(d)}`
function Told({ day: d, moves }) {
  const few = (names, all) => `${names.slice(0, 6).join(', ')}${all > 6 ? ` and ${formatNumber(all - 6)} more` : ''}`
  return (
    <>
      <b>{!known(d) ? why(d) : moves && d.news ? `${formatNumber(d.new)} new, ${formatNumber(d.gone)} gone` : stocks(d.n)}</b>
      <span>{fmtDay(d.d, true)}</span>
      {known(d) && <span className={css.wraps}>{moves && d.news ? `${stocks(d.n)} in all` : why(d)}</span>}
      {d.new > 0 && <span className={css.wraps}>New: {few(d.news, d.new)}</span>}
    </>
  )
}

function CameAndWent({ about, day: d }) {
  const side = (word, names, all) => all > 0 && (
    <div className={css.names}><span>{word}</span>
      {names.map(t => <button key={t} type="button" data-mine={t === about.stock ? '' : undefined} onClick={() => about.setStock(t)}>{t}</button>)}
      {all > names.length && <span>and {formatNumber(all - names.length)} more</span>}
    </div>
  )
  return (
    <section className={css.came} aria-label={`New and gone on ${fmtDay(d.d)}`}>
      <h3>{formatSessionDate(d.d)}<span>{d.news && !d.new && !d.gone ? `The same ${stocks(d.n)} as ${formatSessionDate(d.since)}` : why(d)}</span></h3>
      {side('New', d.news, d.new)}
      {side('Gone', d.gones, d.gone)}
    </section>
  )
}
