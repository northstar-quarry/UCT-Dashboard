// The list's selection from the hub's changes and the member's picks (hubSelection.js): the rule of 2026-11-30, derived.
//   H1 a new hub symbol is the selection, whatever was picked before
//   H2 a pick after the hub moved is kept; an OLD hub symbol never undoes it
//   H3 a hub that goes back to a symbol it held before is a new change (selected again), counted by change, not by value
//   H4 a hub that goes empty keeps the selection it had (the last hub, or the pick after it)
//   H5 the mount: no selection until the mount's pick; the same hub seen twice (StrictMode's second render) counts once
import { describe, it, expect } from 'vitest'
import { createHubSeen, observeHub, NO_PICK, pickAt, selectionOf } from './hubSelection'

describe('hubSelection', () => {
  it('H1 a new hub symbol is the selection', () => {
    const seen = createHubSeen('A')
    let pick = pickAt(seen, 'X')
    expect(selectionOf(seen, pick)).toBe('X')
    observeHub(seen, 'B')
    expect(selectionOf(seen, pick)).toBe('B')
    pick = pickAt(seen, 'Y')
    expect(selectionOf(seen, pick)).toBe('Y')
  })
  it('H2 a pick after the hub moved is kept; the same hub seen again does not undo it', () => {
    const seen = createHubSeen('A')
    observeHub(seen, 'B')
    const pick = pickAt(seen, 'X')
    observeHub(seen, 'B')
    expect(selectionOf(seen, pick)).toBe('X')
  })
  it('H3 a hub back on a symbol it held before is a new change', () => {
    const seen = createHubSeen('A')
    const pick = pickAt(seen, 'X')
    observeHub(seen, 'B'); observeHub(seen, 'A')
    expect(selectionOf(seen, pick)).toBe('A')
  })
  it('H4 an empty hub keeps the selection it had', () => {
    const seen = createHubSeen('A')
    let pick = NO_PICK
    observeHub(seen, 'B'); observeHub(seen, null)
    expect(selectionOf(seen, pick)).toBe('B')
    pick = pickAt(seen, 'X')
    observeHub(seen, 'C'); observeHub(seen, null)
    expect(selectionOf(seen, pick)).toBe('C')
    pick = pickAt(seen, 'Y')
    observeHub(seen, 'D'); pick = pickAt(seen, 'Z'); observeHub(seen, null)
    expect(selectionOf(seen, pick)).toBe('Z')
  })
  it('H5 the mount shows nothing until its pick; one hub seen twice counts once', () => {
    const seen = createHubSeen('A')
    expect(selectionOf(seen, NO_PICK)).toBe(null)
    observeHub(seen, 'A')
    expect(seen.seq).toBe(0)
    expect(selectionOf(seen, pickAt(seen, 'A'))).toBe('A')
    const none = createHubSeen(null)
    expect(selectionOf(none, NO_PICK)).toBe(null)
    observeHub(none, 'Q')
    expect(selectionOf(none, NO_PICK)).toBe('Q')
  })
})
