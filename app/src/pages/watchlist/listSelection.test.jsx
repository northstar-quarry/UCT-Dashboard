// THE LIST'S SELECTION STORE (watchlist/listSelection.js, lever 2 S1). Real React scheduling for LS2/LS3: no act().
//   LS1 the rule is hubSelection's, unchanged: a new hub symbol is the selection, an old one never undoes a pick, an empty
//       hub keeps the selection; `hub()` tells the listeners only when the selection moved
//   LS2 a pick inside startTransition renders as a transition (not by the end of the press's microtasks), as the old
//       React-state pick did. CONTROL: a useSyncExternalStore reader of the same store renders it BLOCKING (by then)
//   LS3 the same pick twice renders once
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { Profiler, startTransition, useEffect, useLayoutEffect, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createListSelection, HubFollower, SelectionEffect, useListSelection } from './listSelection'
import { createSymStore } from '../charts/symStore'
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

// ⚡ (2026-12-28, press design B item 4, `uct.press.quietResets`; press-profile 2026-12-28: 20 of 26 React-rendered presses had this
// one child render again in a second commit)
describe('HubFollower: work after a change of the hub that draws nothing', () => {
  const board = (Follower) => {
    const hub = createSymStore('A')
    const log = []
    let commits = 0
    const run = () => { log.push(`run ${hub.get()}`) }
    // the charts: their own effect of the same commit follows the new symbol
    function Charts({ sym }) { useEffect(() => { log.push(`charts ${sym}`) }, [sym]); return <span>{sym}</span> }
    // the list's host: hands its symbol to the store in the layout phase of the commit that shows it (WatchlistWidget)
    function Host({ sym }) { useLayoutEffect(() => { hub.set(sym) }, [sym]); return <><Charts sym={sym} /><Follower hub={hub} run={run} /></> }
    const root = createRoot(document.createElement('div'))
    roots.push(root)
    const show = (sym) => flushSync(() => root.render(<Profiler id="b" onRender={() => { commits += 1 }}><Host sym={sym} /></Profiler>))
    show('A')
    return { hub, log, show, root, reset: () => { log.length = 0; commits = 0 }, commits: () => commits }
  }

  it('HF1 (red first) one commit for the change, and it runs after the charts followed the new symbol', async () => {
    const b = board(HubFollower)
    await task(); b.reset()
    b.show('B')
    await microtasks()
    expect(b.log).toEqual(['charts B', 'run B'])
    expect(b.commits()).toBe(1)
    // CONTROL: the effect it stands for ran in a commit of its own, in the same order
    const c = board(({ hub, run }) => <SelectionEffect store={hub} run={run} />)
    await task(); c.reset()
    c.show('B')
    await microtasks()
    expect(c.log).toEqual(['charts B', 'run B'])
    expect(c.commits()).toBe(2)
  })

  it('HF2 the same symbol runs nothing; a list that went away runs nothing', async () => {
    const b = board(HubFollower)
    await task(); b.reset()
    b.show('A')
    b.hub.set('A')
    await microtasks()
    expect(b.log).toEqual([])
    b.hub.set('C')
    flushSync(() => b.root.unmount())
    await microtasks()
    expect(b.log).toEqual([])
  })
})
