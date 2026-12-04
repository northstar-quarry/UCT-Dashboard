/**
 * 🔴 The live line stopped short of "now" while the fill ran on to it.
 * Both come from ONE list of points; the line was cut by a screen-space dash
 * normalised against a user-space pathLength. These pin both halves.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { render } from '@testing-library/react'
import { buildSession, buildTrend, pathsFor } from './sessionGeometry'
import { SessionHero } from '../DailyOverview'

const HERE = path.dirname(fileURLToPath(import.meta.url))

// A live morning: 9:30 ET onward, every 30 minutes (EDT: 13:30Z).
const OPEN = Date.UTC(2026, 7, 26, 13, 30) / 1000
const series = [50, 51, 53, 52, 55, 54].map((v, i) => [OPEN + i * 1800, v])

const lastVertex = (d) => {
  const m = [...d.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)]
  return m.map(x => [Number(x[1]), Number(x[2])])
}

describe('session line and fill', () => {
  it('the fill is the line, closed to the baseline — same points, same end', () => {
    const g = buildSession(series, 50)
    expect(g.area.startsWith(g.d)).toBe(true)
    const line = lastVertex(g.d)
    const area = lastVertex(g.area)
    expect(line).toHaveLength(series.length)
    // The area's extra vertices only drop to the baseline under the ends.
    expect(area.slice(0, line.length)).toEqual(line)
    expect(area[line.length][0]).toBe(line[line.length - 1][0])
    expect(area[line.length][1]).toBe(200)
    // The line ends at the tip dot (the newest sample), not short of it.
    expect(line[line.length - 1][0]).toBeCloseTo(Number(g.tip.x.toFixed(1)), 5)
    // 2.5h into a 6.5h session.
    expect(g.tip.x).toBeCloseTo((2.5 / 6.5) * 1000, 3)
  })

  it('the axis ends at 4:00 PM: after-close samples fold into one closing point', () => {
    // 9:30 → 10:00 PM ET every 30 min; the last value is what the close shows.
    const evening = Array.from({ length: 26 }, (_, i) => [OPEN + i * 1800, 50 + (i < 13 ? i : 12)])
    evening[evening.length - 1][1] = 70
    const g = buildSession(evening, 50)
    expect(g.tip.x).toBeCloseTo(1000, 5)
    expect(g.now).toBe(70)
    expect(Math.max(...g.points.map(p => p[0]))).toBeCloseTo(1000, 5)
    expect(g.hours.at(-1).label).toBe('3p')
  })

  it('the trend fallback shares the same builder', () => {
    const g = buildTrend([{ breadth_score: 1 }, { breadth_score: 3 }, { breadth_score: 2 }])
    expect(g.area.startsWith(g.d)).toBe(true)
    expect(pathsFor([]).d).toBe('')
  })

  it('the drawn line carries no dash or pathLength (the cut-short cause)', () => {
    const rows = [{ date: '2026-08-26' }]
    const session = { path: { pct_above_50sma: series }, open: { pct_above_50sma: 50 }, date: '2026-08-26', live: true }
    const { getByTestId } = render(
      <SessionHero rows={rows} live={{ row: rows[0], marketOpen: true }} cols={[]}
                   session={session} sessionRow={rows[0]} />,
    )
    const line = getByTestId('session-line')
    const area = getByTestId('session-area')
    expect(line.hasAttribute('pathLength')).toBe(false)
    expect(line.hasAttribute('stroke-dasharray')).toBe(false)
    expect(area.getAttribute('d').startsWith(line.getAttribute('d'))).toBe(true)
  })

  it('the stylesheet never dashes the hero line again', () => {
    const css = fs.readFileSync(path.join(HERE, '..', 'DailyOverview.module.css'), 'utf8')
    const block = css.match(/\.heroLine\s*\{[^}]*\}/)[0]
    expect(block).not.toMatch(/dash/)
  })
})
