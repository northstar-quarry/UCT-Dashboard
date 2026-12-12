// ⭐⭐ (2026-12-11, picture round 6) the door-verify bundle PLACES a Pine script's drawings when asked (`placed`), for
// the picture door's render-and-compare; the self-check's answer is unchanged otherwise.
import { describe, expect, it } from 'vitest'
import { answer } from './doorVerifyDrawings.js'

const bars = Array.from({ length: 120 }, (_, i) => {
  const c = 100 + 5 * Math.sin(i / 6)
  const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10)
  return { t: d, o: c - 0.5, h: c + 1, l: c - 1, c, v: 1000 + i }
})
const SOURCE = `//@version=5
indicator("Boxes", overlay=true)
var box b = na
if barstate.islast
    b := box.new(bar_index - 10, high, bar_index, low, bgcolor=color.new(color.green, 80))
    label.new(bar_index, high, "HH")
    label.new(time, low, "T", xloc=xloc.bar_time)
plot(close)
`
const ask = (extra) => answer({ lane: 'pine', source: SOURCE, bars, sym: 'SPY', tf: 'D', cut: 0, ...extra })

describe('placed drawings for the picture render', () => {
  it('places each box and label by bar index when asked', () => {
    const out = ask({ placed: 50 })
    expect(out.ok).toBe(true)
    const placed = out.drawings.placed
    expect(Array.isArray(placed)).toBe(true)
    const box = placed.find((d) => d.kind === 'box')
    expect(box.props.right - box.props.left).toBe(10)
    expect(box.props.top).toBeGreaterThan(box.props.bottom)
    expect(placed.some((d) => d.kind === 'label' && d.props.text === 'HH')).toBe(true)
    // a drawing placed by time is left out: the render places by bar
    expect(placed.some((d) => d.props.text === 'T')).toBe(false)
  })
  it('caps what it places', () => {
    expect(ask({ placed: 1 }).drawings.placed).toHaveLength(1)
  })
  it('answers the self-check as before when not asked', () => {
    const out = ask({})
    expect(out.ok).toBe(true)
    expect(out.drawings && 'placed' in out.drawings).toBe(false)
  })
})
