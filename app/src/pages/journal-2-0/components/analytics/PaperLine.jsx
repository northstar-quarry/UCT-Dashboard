/**
 * A line of money over time, drawn for paper: an SVG, so it prints sharp, in the ink of the page it stands on. Round values up
 * its side, its first and last day under it. `points`: `[{ day, value }]`, oldest first.
 */
import { dateWord } from '../../../../lib/journal-2-0'
import s from './PaperLine.module.css'

/** Round steps that hold the line: four to six, two where it is flat. */
function steps(low, high) {
  const rough = (high - low || Math.abs(high) || 1) / 4
  const ten = 10 ** Math.floor(Math.log10(rough))
  const size = [1, 2, 2.5, 5, 10].map((n) => n * ten).find((n) => n >= rough)
  const out = []
  for (let v = Math.floor(low / size) * size; v < high + size || out.length < 2; v += size) out.push(v)
  return out
}
const dollars = (v) => `${v < 0 ? '-' : ''}$${Math.round(Math.abs(v)).toLocaleString('en-US')}`   // privacy: each is drawn in a data-private span

export default function PaperLine({ points, label }) {
  if (points.length < 2) return null
  const values = points.map((p) => p.value)
  const marks = steps(Math.min(...values), Math.max(...values))
  const [low, high] = [marks[0], marks[marks.length - 1]]
  const up = (v) => 100 - ((v - low) / (high - low)) * 100
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${((i / (points.length - 1)) * 1000).toFixed(1)} ${up(p.value).toFixed(2)}`).join('')
  const ends = [points[0].day, points[points.length - 1].day].map((day) => dateWord(day, 0))
  return (
    <figure className={s.figure} role="img" aria-label={`${label}, ${ends[0]} to ${ends[1]}`}>
      <div className={s.plot}>
        {marks.map((v) => <span key={v} className={s.mark} style={{ top: `${up(v)}%` }}><span data-private>{dollars(v)}</span></span>)}
        <svg viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true" data-private-chart><path d={path} vectorEffect="non-scaling-stroke" /></svg>
      </div>
      <figcaption><span>{ends[0]}</span><span>{ends[1]}</span></figcaption>
    </figure>
  )
}
