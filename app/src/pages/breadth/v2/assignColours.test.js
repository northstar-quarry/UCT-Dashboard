/**
 * The colours a selection is drawn in (`assignColours`).
 *
 * ⚰️ Written from the owner's screenshot of 2026-09-18: Health and % Above 50SMA, the two
 * lines of the DEFAULT view, drew in the same blue on the same panel.
 */
import { describe, it, expect } from 'vitest'
import { assignColours, stickyColour } from './stickyColours'
import { V2_DEFAULT_SELECTED } from './defaults'
import { ALL_METRICS } from '../chartMetrics'
import { SERIES } from '../signature/sigFormat'

const distinct = map => new Set(Object.values(map)).size === Object.keys(map).length

describe('assignColours', () => {
  it('⚰️ the default view draws every line in its own colour', () => {
    expect(distinct(assignColours(V2_DEFAULT_SELECTED))).toBe(true)
  })

  it('a newly added metric whose registry colour is taken picks a free one', () => {
    const keys = ALL_METRICS.map(m => m.key)
    const [a] = keys
    const b = keys.find(k => k !== a && stickyColour(k) === stickyColour(a))
    expect(distinct(assignColours([a, b]))).toBe(true)
  })

  it('a metric that stays selected keeps its colour when another is removed', () => {
    const first = assignColours(V2_DEFAULT_SELECTED)
    const [, ...rest] = V2_DEFAULT_SELECTED
    const after = assignColours(rest, first)
    for (const k of rest) expect(after[k]).toBe(first[k])
  })

  it('a metric that stays selected keeps its colour when another is added', () => {
    const first = assignColours(V2_DEFAULT_SELECTED)
    const extra = ALL_METRICS.map(m => m.key).find(k => !V2_DEFAULT_SELECTED.includes(k))
    const after = assignColours([...V2_DEFAULT_SELECTED, extra], first)
    for (const k of V2_DEFAULT_SELECTED) expect(after[k]).toBe(first[k])
    expect(distinct(after)).toBe(true)
  })

  it('UCT Signature: lines take the SERIES palette (no gold/amber, no up/down green or red)', () => {
    const six = ALL_METRICS.map(m => m.key).slice(0, 6)
    const out = assignColours(six)
    for (const k of six) expect(SERIES).toContain(out[k])
    expect(distinct(out)).toBe(true)
  })
})
