// app/src/pages/charts/groupTfStore.test.js
//
// The groups' timeframes store (groupTfStore.js): the value is current at once, its readers are told after the paint.
import { describe, it, expect, vi } from 'vitest'
import { createGroupTfStore } from './groupTfStore'
import { createBoardGroupSymsView } from './groupSymsStore'

function world() {
  const queue = []
  const store = createGroupTfStore({ defer: (fn) => { queue.push(fn) } })
  const paint = () => { for (const fn of queue.splice(0)) fn() }
  return { store, queue, paint }
}

describe('createGroupTfStore', () => {
  it('starts every group on D with no sets', () => {
    const { store } = world()
    expect(store.get()).toEqual({ tfs: { A: 'D', B: 'D', C: 'D', D: 'D' }, sets: {} })
  })

  it('S1 a new timeframe is the value at once, and readers are told after the paint, once', () => {
    const { store, paint, queue } = world()
    const heard = vi.fn()
    store.subscribe(heard)
    store.setTf('A', 'W')
    store.setSets({ A: ['W'] })
    expect(store.get().tfs.A).toBe('W')
    expect(store.get().sets).toEqual({ A: ['W'] })
    expect(heard, 'readers were told inside the press').not.toHaveBeenCalled()
    expect(queue.length, 'one telling per frame').toBe(1)
    paint()
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('S2 an unchanged timeframe, a missing colour or a missing timeframe is no write', () => {
    const { store, queue } = world()
    const was = store.get()
    store.setTf('A', 'D'); store.setTf('', 'W'); store.setTf('A', null); store.setSets(was.sets)
    expect(store.get()).toBe(was)
    expect(queue.length).toBe(0)
  })

  it('S3 a change after the telling is told again; an unsubscribed reader is not told', () => {
    const { store, paint } = world()
    const a = vi.fn(), b = vi.fn()
    store.subscribe(a)
    const off = store.subscribe(b)
    store.setTf('B', '60'); paint()
    off()
    store.setTf('B', '5'); paint()
    expect(a).toHaveBeenCalledTimes(2)
    expect(b).toHaveBeenCalledTimes(1)
  })

  it('S4 a hidden board\'s view holds the timeframes it was hidden with, and shows the current ones at its show', () => {
    const { store, paint } = world()
    let state = 'visible'
    const subs = new Set()
    const vis = { get state() { return state }, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn) } }
    const view = createBoardGroupSymsView(store, vis)
    const heard = vi.fn()
    view.subscribe(heard)
    state = 'hidden'; for (const fn of subs) fn()
    store.setTf('A', 'W'); paint()
    expect(view.get().tfs.A, 'a hidden board took the front board\'s timeframe').toBe('D')
    expect(heard).not.toHaveBeenCalled()
    state = 'visible'; for (const fn of subs) fn()
    expect(view.get().tfs.A).toBe('W')
    expect(heard).toHaveBeenCalledTimes(1)
  })
})
