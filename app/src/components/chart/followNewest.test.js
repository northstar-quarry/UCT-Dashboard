import { describe, it, expect } from 'vitest'
import { captureFollow, applyFollow } from './followNewest'

// a time scale double: times are their own logical indices; the range is whatever was last set
function chartAt(range) {
  const ts = {
    range: { ...range }, sets: [],
    getVisibleLogicalRange: () => ({ ...ts.range }),
    setVisibleLogicalRange: (r) => { ts.sets.push(r); ts.range = { ...r } },
    timeToIndex: (t) => (typeof t === 'number' ? t : null),
  }
  return { timeScale: () => ts, ts }
}

describe('followNewest (a new newest bar moves the view only when the newest bar was in view)', () => {
  it('in view: follows by exactly the bars added', () => {
    const c = chartAt({ from: 50, to: 103 })
    const tok = captureFollow(c, 100)
    expect(applyFollow(c, tok, 101)).toEqual({ from: 51, to: 104 })
    const c2 = chartAt({ from: 50, to: 103 })
    expect(applyFollow(c2, captureFollow(c2, 100), 102)).toEqual({ from: 52, to: 105 })
  })

  it('scrolled back: the view stays exactly where it was (restored when the library moved it)', () => {
    const c = chartAt({ from: 10, to: 60 })
    const tok = captureFollow(c, 100)
    expect(applyFollow(c, tok, 101), 'nothing to do: the library kept it').toBe(null)
    c.ts.range = { from: 11, to: 61 }   // the library followed on its own
    expect(applyFollow(c, tok, 101)).toEqual({ from: 10, to: 60 })
  })

  it('no newer bar (a tick on the same bar, or unreadable): sets nothing', () => {
    const c = chartAt({ from: 50, to: 103 })
    const tok = captureFollow(c, 100)
    expect(applyFollow(c, tok, 100)).toBe(null)
    expect(applyFollow(c, null, 101)).toBe(null)
    expect(captureFollow(c, null)).toBe(null)
    expect(applyFollow(c, tok, 'not-on-the-axis')).toBe(null)
    expect(c.ts.sets).toEqual([])
  })

  it('already where it should be: no call', () => {
    const c = chartAt({ from: 51, to: 104 })
    expect(applyFollow(c, { pre: { from: 50, to: 103 }, idx: 100 }, 101)).toBe(null)
    expect(c.ts.sets).toEqual([])
  })
})
