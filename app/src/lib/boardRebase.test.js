// review-6504 #10 — was the board EDITED in another window (merge per widget) or REPLACED there (adopt)?
import { describe, it, expect } from 'vitest'
import { boardReplacedElsewhere } from './boardRebase'

const board = (...ids) => JSON.stringify({ version: 2, cols: 24, widgets: ids.map((id) => ({ id, type: 'chart', opts: {} })) })
const ptr = (id) => JSON.stringify({ id, name: `L${id}`, scope: 'user' })
const ask = (o) => boardReplacedElsewhere({ basePointer: ptr(1), theirsPointer: ptr(1), ...o })

describe('boardReplacedElsewhere', () => {
  it('a template applied / a layout opened elsewhere (the origin pointer moved) is a replacement', () => {
    expect(ask({ baseLayout: board('w-chart'), theirsLayout: board('t1'), theirsPointer: ptr(2) })).toBe(true)
  })

  it('...even when the two layouts reuse the same built-in widget ids', () => {
    expect(ask({ baseLayout: board('w-chart', 'w-watchlist'), theirsLayout: board('w-chart', 'w-watchlist'), theirsPointer: ptr(2) })).toBe(true)
  })

  it('a board rebuilt under the same pointer (no widget survives) is a replacement', () => {
    expect(ask({ baseLayout: board('a', 'b'), theirsLayout: board('c') })).toBe(true)
  })

  it('a pointer appearing where there was none (first template ever) is a replacement', () => {
    expect(ask({ baseLayout: board('w-chart'), theirsLayout: board('t1'), basePointer: undefined, theirsPointer: ptr(5) })).toBe(true)
  })

  it('⛔ CONTROL: the desktop switched a symbol on the same board — an EDIT, merged as before', () => {
    expect(ask({ baseLayout: board('w1', 'w2'), theirsLayout: board('w1', 'w2') })).toBe(false)
  })

  it('⛔ CONTROL: a widget added or removed elsewhere, same board — an EDIT', () => {
    expect(ask({ baseLayout: board('w1', 'w2'), theirsLayout: board('w1') })).toBe(false)
    expect(ask({ baseLayout: board('w1'), theirsLayout: board('w1', 'w3') })).toBe(false)
  })

  it('⛔ CONTROL: two empty boards, same pointer — nothing to tell apart, an edit', () => {
    expect(ask({ baseLayout: board(), theirsLayout: board() })).toBe(false)
  })

  it('(review-6508 #4) an EMPTY board on either side, same pointer, is an edit (added to a blank board / emptied)', () => {
    expect(ask({ baseLayout: board(), theirsLayout: board('b1') })).toBe(false)
    expect(ask({ baseLayout: board('a1', 'a2'), theirsLayout: board() })).toBe(false)
  })

  it('...while an empty board under a NEW pointer is still a replacement (New Layout opened elsewhere)', () => {
    expect(ask({ baseLayout: board('a1'), theirsLayout: board(), theirsPointer: 'null' })).toBe(true)
  })

  it('(review-6508 #1) a server pointer naming THIS window\'s own last pointer is its own board, never replaced', () => {
    expect(ask({ baseLayout: board('w-chart'), theirsLayout: board('t1'), theirsPointer: ptr(2), ownPointer: ptr(2) })).toBe(false)
    // ...and it decides only for that pointer: another one is still a replacement
    expect(ask({ baseLayout: board('w-chart'), theirsLayout: board('t1'), theirsPointer: ptr(3), ownPointer: ptr(2) })).toBe(true)
    // an own pointer of "no layout" decides nothing (New Layout here, New Layout elsewhere)
    expect(ask({ baseLayout: board('a'), theirsLayout: board('b'), basePointer: 'null', theirsPointer: 'null', ownPointer: 'null' })).toBe(true)
  })

  it('anything unreadable keeps the existing merge path', () => {
    expect(ask({ baseLayout: '{not json', theirsLayout: board('t1'), theirsPointer: ptr(2) })).toBe(false)
    expect(ask({ baseLayout: board('a'), theirsLayout: undefined, theirsPointer: ptr(2) })).toBe(false)
    expect(ask({ baseLayout: board('a'), theirsLayout: '{"no":"widgets"}', theirsPointer: ptr(2) })).toBe(false)
    // an unreadable pointer does not decide; the widget ids still do
    expect(ask({ baseLayout: board('a'), theirsLayout: board('a'), theirsPointer: '{bad' })).toBe(false)
    expect(ask({ baseLayout: board('a'), theirsLayout: board('b'), theirsPointer: '{bad' })).toBe(true)
  })

  it('a "null" pointer and no pointer are the same origin', () => {
    expect(ask({ baseLayout: board('a'), theirsLayout: board('a'), basePointer: 'null', theirsPointer: undefined })).toBe(false)
  })
})
