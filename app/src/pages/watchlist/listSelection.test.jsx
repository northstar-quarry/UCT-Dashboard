// THE LIST'S SELECTION STORE (watchlist/listSelection.js, lever 2 S1). Real React scheduling for LS2/LS3: no act().
//   LS1 the rule is hubSelection's, unchanged: a new hub symbol is the selection, an old one never undoes a pick, an empty
//       hub keeps the selection; `hub()` tells the listeners only when the selection moved
//   LS2 a pick inside startTransition renders as a transition (not by the end of the press's microtasks), as the old
//       React-state pick did. CONTROL: a useSyncExternalStore reader of the same store renders it BLOCKING (by then)
//   LS3 the same pick twice renders once
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { startTransition, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createListSelection, useListSelection } from './listSelection'
import { createHubSeen, observeHub, NO_PICK, pickAt, selectionOf } from './hubSelection'

let prevAct
beforeAll(() => { prevAct = globalThis.IS_REACT_ACT_ENVIRONMENT; globalThis.IS_REACT_ACT_ENVIRONMENT = false })
afterAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = prevAct })
const roots = []
afterEach(() => { for (const r of roots.splice(0)) flushSync(() => r.unmount()) })
const mount = (el) => {
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  roots.push(root)
  flushSync(() => root.render(el))
  return box
}
const microtasks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const task = () => new Promise((r) => setTimeout(r, 0))

describe('the list selection store', () => {
  it('LS1 hubSelection\'s rule, unchanged', () => {
    const steps = [['observe', 'A'], ['pick', 'B'], ['observe', 'A'], ['observe', 'C'], ['pick', 'D'], ['observe', null], ['observe', 'E'], ['pick', 'E']]
    const store = createListSelection(null)
    const seen = createHubSeen(null)
    let pick = NO_PICK
    for (const [op, v] of steps) {
      if (op === 'observe') { store.observe(v); observeHub(seen, v) } else { store.pick(v); pick = pickAt(seen, v) }
      expect(store.get(), `${op} ${v}`).toBe(selectionOf(seen, pick))
    }
    const told = []
    store.subscribe(() => told.push(store.get()))
    store.hub('E')            // the hub it already saw: nothing moves, nobody told
    store.hub('F')
    expect(told).toEqual(['F'])
  })

  it('LS2 a pick inside a transition renders as one (the old React-state pick did)', async () => {
    const run = async (useSel) => {
      const store = createListSelection('A')
      store.pick('A')
      function C() { return <span>{useSel(store)}</span> }
      const box = mount(<C />)
      startTransition(() => { store.pick('B') })
      await microtasks()
      const atMicrotasks = box.textContent
      for (let i = 0; i < 5 && box.textContent !== 'B'; i++) await task()
      return { atMicrotasks, after: box.textContent }
    }
    const ours = await run(useListSelection)
    expect(ours.atMicrotasks, 'not blocking: still the old row once the press\'s microtasks ran').toBe('A')
    expect(ours.after).toBe('B')
    const blocking = await run((s) => useSyncExternalStore(s.subscribe, s.get))
    expect(blocking.atMicrotasks, 'CONTROL: useSyncExternalStore renders it blocking').toBe('B')
  })

  it('LS3 the same pick twice renders once', async () => {
    const store = createListSelection(null)
    let renders = 0
    function C() { renders++; return <span>{useListSelection(store)}</span> }
    const box = mount(<C />)
    const before = renders
    flushSync(() => { store.pick('X') })
    flushSync(() => { store.pick('X') })
    await task()
    expect(box.textContent).toBe('X')
    expect(renders - before).toBe(1)
  })
})
