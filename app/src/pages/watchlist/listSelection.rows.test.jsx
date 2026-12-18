// THE ROWS READ THE LIST'S SELECTION FROM ITS STORE (watchlist/listSelection.js, lever 2 S2). Real React scheduling: no act().
//   LR1 a pick re-renders the row that loses the selection and the row that gains it, and no other, with the parent
//       not rendering at all; the same pick again renders nothing
//   LR2 a pick inside startTransition reaches the rows as a transition (not by the end of the press's microtasks), as the
//       list's own pick does (LS2). CONTROL: a useSyncExternalStore row renders it blocking
//   LR3 a hub change the list sees while rendering (`observe`: nobody told) reaches the row in that same render, through
//       what the list hands it (`rendered`)
//   LR4 SelectionEffect runs its effect after the commit of each new selection, with the owner not rendering, and again
//       when one of its deps changes; not for a pick of the same symbol
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { memo, Profiler, startTransition, useContext, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { createListSelection, ListSelectionContext, useRowSelected, SelectionEffect } from './listSelection'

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
  return { box, root }
}
const microtasks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }
const task = () => new Promise((r) => setTimeout(r, 0))
const SYMS = ['A', 'B', 'C', 'D', 'E', 'F']

function makeRows(useOn) {
  const renders = new Map()
  const Row = memo(function Row({ sym, rendered }) {
    renders.set(sym, (renders.get(sym) || 0) + 1)
    const on = useOn(useContext(ListSelectionContext), sym, rendered)
    return <span data-sym={sym} data-on={on ? '1' : ''}>{sym}</span>
  })
  function List({ store, seen = null }) {
    return (
      <ListSelectionContext.Provider value={store}>
        {SYMS.map((s) => <Row key={s} sym={s} rendered={seen === s} />)}
      </ListSelectionContext.Provider>
    )
  }
  return { renders, List }
}
const lit = (box) => [...box.querySelectorAll('[data-on="1"]')].map((el) => el.dataset.sym)

describe('the rows of a list read its selection store', () => {
  it('LR1 a pick re-renders the two rows whose selection changed, and no other', async () => {
    const store = createListSelection(null)
    const { renders, List } = makeRows(useRowSelected)
    const { box } = mount(<List store={store} />)
    expect(lit(box)).toEqual([])
    renders.clear()
    flushSync(() => { store.pick('B') })
    expect(lit(box)).toEqual(['B'])
    expect([...renders.keys()]).toEqual(['B'])
    renders.clear()
    flushSync(() => { store.pick('E') })
    expect(lit(box)).toEqual(['E'])
    expect([...renders.keys()].sort(), 'only the row losing the selection and the row gaining it').toEqual(['B', 'E'])
    renders.clear()
    flushSync(() => { store.pick('E') })
    await task()
    expect([...renders.keys()], 'the same pick again').toEqual([])
    flushSync(() => { store.pick(null) })
    expect(lit(box)).toEqual([])
  })

  it('LR2 a pick inside a transition reaches the rows as one', async () => {
    const run = async (useOn) => {
      const store = createListSelection(null)
      store.pick('A')
      const { List } = makeRows(useOn)
      const { box } = mount(<List store={store} />)
      startTransition(() => { store.pick('C') })
      await microtasks()
      const atMicrotasks = lit(box).join()
      for (let i = 0; i < 5 && lit(box).join() !== 'C'; i++) await task()
      return { atMicrotasks, after: lit(box).join() }
    }
    const ours = await run(useRowSelected)
    expect(ours.atMicrotasks, 'not blocking: the old row still lit once the press\'s microtasks ran').toBe('A')
    expect(ours.after).toBe('C')
    const blocking = await run((store, sym) => useSyncExternalStore(store.subscribe, () => store.get() === sym))
    expect(blocking.atMicrotasks, 'CONTROL: useSyncExternalStore renders it blocking').toBe('C')
  })

  it('LR3 a hub change the list saw while rendering reaches the row in that render', () => {
    const store = createListSelection(null)
    const { renders, List } = makeRows(useRowSelected)
    const commits = []
    let setHub
    let setTick
    function Host() {
      const [hub, set] = useState(null)
      const [, tick] = useState(0)
      setHub = set
      setTick = tick
      store.observe(hub)          // the list's render: counted, nobody told
      const seen = store.get()
      useLayoutEffect(() => { store.settle() })
      return (
        <Profiler id="list" onRender={(id, phase) => { if (phase !== 'mount') commits.push(lit(document.body).join()) }}>
          <List store={store} seen={seen} />
        </Profiler>
      )
    }
    const { box } = mount(<Host />)
    flushSync(() => { store.pick('A') })
    flushSync(() => { setTick((n) => n + 1) })   // the list renders with A (as a list re-rendered by its own pick)
    expect(lit(box)).toEqual(['A'])
    renders.clear()
    commits.length = 0
    flushSync(() => { setHub('D') })
    expect(commits, 'the hub\'s row, lit in the commit of the render that saw it').toEqual(['D'])
    expect([...renders.keys()].sort()).toEqual(['A', 'D'])
    // a row lit by a pick the list never rendered: the next hub change the list renders puts it out before the paint
    flushSync(() => { store.pick('F') })
    expect(lit(box)).toEqual(['F'])
    flushSync(() => { setHub('B') })
    expect(lit(box)).toEqual(['B'])
  })

  it('LR4 SelectionEffect: after each new selection\'s commit, the owner not rendering; again for a dep', async () => {
    const store = createListSelection(null)
    const ran = []
    let owner = 0
    let setDep
    function Owner() {
      owner += 1
      const [dep, set] = useState(1)
      setDep = set
      return <SelectionEffect store={store} run={(sym) => { ran.push(`${sym}:${dep}`); return () => ran.push(`x${sym}`) }} deps={[dep]} />
    }
    mount(<Owner />)
    const ownerAtMount = owner
    expect(ran).toEqual(['null:1'])
    ran.length = 0
    flushSync(() => { store.pick('B') })
    await task()
    expect(ran).toEqual(['xnull', 'B:1'])
    expect(owner, 'the owner rendered for a pick').toBe(ownerAtMount)
    ran.length = 0
    flushSync(() => { store.pick('B') })
    await task()
    expect(ran, 'the same symbol again').toEqual([])
    flushSync(() => { setDep(2) })
    await task()
    expect(ran).toEqual(['xB', 'B:2'])
  })
})
