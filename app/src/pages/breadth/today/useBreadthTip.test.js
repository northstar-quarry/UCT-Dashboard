// The live tip (owner 2026-12-04): each line's forming end, seconds old, between the recorded minutes.
import { describe, it, expect } from 'vitest'
import { mergeTip } from './useBreadthTip'

const path = { advancing: [[100, 10], [160, 12]], pct_above_50sma: [[100, 55.1], [160, 55.4]], 'custom:0123456789ab': [[160, 7]] }
const tip = { ok: true, session_date: '2026-12-04', t: 165, row: { advancing: 13, pct_above_50sma: 55.6, breadth_score: 61 }, custom: { 'custom:0123456789ab': 9 } }

describe('mergeTip', () => {
  it('adds the tip as the forming end of every line it has a value for, the built-ins and the custom ones', () => {
    const out = mergeTip(path, tip, '2026-12-04')
    expect(out.advancing).toEqual([[100, 10], [160, 12], [165, 13]])
    expect(out.pct_above_50sma.at(-1)).toEqual([165, 55.6])
    expect(out['custom:0123456789ab'].at(-1)).toEqual([165, 9])
    expect(out.breadth_score).toBeUndefined()            // no recorded line yet: nothing to extend
    expect(path.advancing).toHaveLength(2)                // the recorded path is never mutated
  })

  it('never draws a tip from another session, or one older than the last recorded minute', () => {
    expect(mergeTip(path, tip, '2026-12-03')).toBe(path)
    expect(mergeTip(path, { ...tip, t: 160 }, '2026-12-04')).toBe(path)
    expect(mergeTip(path, null, '2026-12-04')).toBe(path)
  })

  it('skips a value that is not a number', () => {
    const out = mergeTip(path, { ...tip, row: { advancing: null, pct_above_50sma: 55.6 } }, '2026-12-04')
    expect(out.advancing).toHaveLength(2)
    expect(out.pct_above_50sma).toHaveLength(3)
  })
})
