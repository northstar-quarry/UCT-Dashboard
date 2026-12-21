// ⚡⚡ (2026-12-19, THE IMPERATIVE SWAP) the writes of the groups a press swapped (groupSymsStore `createAheadWrites`, the board's
// setGroupSym). A group whose charts swapped in the press is written AFTER the frame that shows it, and shows it meanwhile.
//   A1 (red first) a swapped press: nothing written in the press, `shown()` names it at once; the write after the frame
//      AND a task (never inside the frame's own callbacks)
//   A2 a press that did not swap writes at once
//   A3 LATEST PRESS WINS: a later press drops a write still waiting (its own goes out, now or after its frame)
//   A4 settleBefore: a press to another symbol renders the waiting write first (in `flushSync`); the same symbol, nothing
//   A5 a group another writer moved meanwhile (a layout restore) is not written over; the title readers are told
//   A6 no frame ever comes (a hidden window): the backstop writes it; flushAll writes every waiting one now
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createAheadWrites, createGroupSymsStore, GROUP_AHEAD_BACKSTOP_MS } from './groupSymsStore'

const frames = new Map()
let fid = 0
beforeEach(() => {
  vi.useFakeTimers()
  frames.clear()
  vi.stubGlobal('requestAnimationFrame', (cb) => { fid += 1; frames.set(fid, cb); return fid })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames.delete(id) })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const runFrame = () => { const fs = [...frames.values()]; frames.clear(); for (const cb of fs) cb(0) }

const setup = () => {
  const store = createGroupSymsStore({ A: 'AAA', B: 'XXX' })
  const ahead = createAheadWrites(store)
  const press = (sym, decided) => ahead.commit('A', sym, decided, () => store.set((p) => ({ ...p, A: sym })))
  return { store, ahead, press }
}

describe('the write of a swapped group follows its frame', () => {
  it('A1 (red first) nothing written in the press, shown at once; written after the frame and a task', () => {
    const { store, ahead, press } = setup()
    const shownTold = vi.fn()
    store.subscribeShown(shownTold)
    press('BBB', 'applied')
    expect(store.get().A, 'written in the press').toBe('AAA')
    expect(store.shown().A).toBe('BBB')
    expect(ahead.showing('A')).toBe('BBB')
    expect(ahead.pending('A')).toBe('BBB')
    expect(shownTold).toHaveBeenCalledTimes(1)
    runFrame()
    expect(store.get().A, 'written inside the frame (a render before its paint)').toBe('AAA')
    vi.advanceTimersByTime(0)
    expect(store.get().A).toBe('BBB')
    expect(store.shown()).toBe(store.get())
    expect(ahead.pending('A')).toBe(null)
  })

  it('A2 a press that did not swap writes at once', () => {
    const { store, press } = setup()
    press('BBB', true)
    expect(store.get().A).toBe('BBB')
    press('CCC', false)
    expect(store.get().A).toBe('CCC')
  })

  it('A3 the latest press wins over a write still waiting', () => {
    const { store, ahead, press } = setup()
    press('BBB', 'applied')
    press('CCC', true)
    expect(store.get().A).toBe('CCC')
    expect(store.shown().A).toBe('CCC')
    runFrame(); vi.advanceTimersByTime(GROUP_AHEAD_BACKSTOP_MS + 10)
    expect(store.get().A, "the dropped press's write landed after the later one").toBe('CCC')
    press('DDD', 'applied')
    press('EEE', 'applied')
    expect(ahead.pending('A')).toBe('EEE')
    runFrame(); vi.advanceTimersByTime(0)
    expect(store.get().A).toBe('EEE')
    vi.advanceTimersByTime(GROUP_AHEAD_BACKSTOP_MS + 10)
    expect(store.get().A).toBe('EEE')
    // ...a press back to the symbol the store still names (written at once): the dropped write never lands over it
    press('FFF', 'applied')
    press('EEE', true)
    runFrame(); vi.advanceTimersByTime(GROUP_AHEAD_BACKSTOP_MS + 10)
    expect(store.get().A, 'the dropped swap wrote over the press back').toBe('EEE')
  })

  it('A4 settleBefore renders the waiting write first for another symbol; for the same one, nothing', () => {
    const { store, ahead, press } = setup()
    press('BBB', 'applied')
    const sync = vi.fn((fn) => fn())
    ahead.settleBefore('A', 'BBB', sync)
    expect(sync).not.toHaveBeenCalled()
    expect(store.get().A).toBe('AAA')
    ahead.settleBefore('A', 'CCC', sync)
    expect(sync).toHaveBeenCalledTimes(1)
    expect(store.get().A, 'the waiting write was not rendered before the press').toBe('BBB')
    expect(ahead.pending('A')).toBe(null)
  })

  it('A5 a group another writer moved meanwhile is not written over; the title readers are told', () => {
    const { store, press } = setup()
    press('BBB', 'applied')
    store.set((p) => ({ ...p, A: 'RRR' }))                      // a layout restore
    const shownTold = vi.fn()
    store.subscribeShown(shownTold)
    runFrame(); vi.advanceTimersByTime(0)
    expect(store.get().A).toBe('RRR')
    expect(store.shown().A).toBe('RRR')
    expect(shownTold).toHaveBeenCalledTimes(1)
    // ...another group's write is no move of this one
    const s2 = setup()
    s2.press('BBB', 'applied')
    s2.store.set((p) => ({ ...p, B: 'YYY' }))
    runFrame(); vi.advanceTimersByTime(0)
    expect(s2.store.get()).toEqual({ A: 'BBB', B: 'YYY' })
  })

  it('A6 no frame: the backstop writes it; flushAll writes every waiting one now', () => {
    const { store, ahead, press } = setup()
    press('BBB', 'applied')
    vi.advanceTimersByTime(GROUP_AHEAD_BACKSTOP_MS - 1)
    expect(store.get().A).toBe('AAA')
    vi.advanceTimersByTime(1)
    expect(store.get().A).toBe('BBB')
    press('CCC', 'applied')
    ahead.flushAll()
    expect(store.get().A).toBe('CCC')
    runFrame(); vi.advanceTimersByTime(GROUP_AHEAD_BACKSTOP_MS + 10)
    expect(store.get().A).toBe('CCC')
  })
})
