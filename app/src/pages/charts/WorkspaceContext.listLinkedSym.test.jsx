// ⭐ (2026-12-17) A LIST WIDGET'S LINKED SYMBOL (useListLinkedSym): its own publishes at once, any other change after the paint.
//   LL1 (red first) a switch the list did not make (a chart's typed ticker) does not re-render the list in the switch's task;
//       the frame after it does, with the newest symbol. CONTROL: a useWorkspace reader (a chart) re-renders in the switch.
//   LL2 (red first) the list's own publish (an arrow: inside startTransition; a row click: outside) is read in the very task
//       it is made, and the paint after it renders the list NO second time
//   LL3 a render for something else before the paint keeps the painted symbol; the paint takes the new one
//   LL4 a host with a plain groupSyms answers at once
//   LL5 WatchlistWidget reads the group's symbol through useListLinkedSym, never through `groupSyms`
import { startTransition } from 'react'
import { render, act } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { WorkspaceContext, useWorkspace, useListLinkedSym } from './WorkspaceContext'
import { createGroupSymsStore } from './groupSymsStore'

let frames
beforeEach(() => {
  frames = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const paint = async () => { await act(async () => { const q = frames; frames = []; for (const cb of q) if (cb) cb(0); vi.advanceTimersByTime(1) }); await act(async () => { vi.advanceTimersByTime(1) }) }

function setup() {
  const store = createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null })
  const setGroupSym = (c, s) => store.set({ ...store.get(), [c]: s })
  const seen = { list: [], chart: [] }
  const pubs = []
  function List() { const [s, publish] = useListLinkedSym('A', setGroupSym); pubs.push(publish); seen.list.push(s); return null }
  function Chart() { const { groupSyms } = useWorkspace(); seen.chart.push(groupSyms.A); return null }
  const view = render(
    <WorkspaceContext.Provider value={{ groupSymsStore: store, setGroupSym }}>
      <List /><Chart />
    </WorkspaceContext.Provider>,
  )
  return { store, seen, pub: (x) => pubs.at(-1)(x), view, setGroupSym }
}

test('LL1 (red first) an outside switch reaches the list after the paint; CONTROL: a chart reads it in the switch', async () => {
  const { store, seen } = setup()
  expect(seen.list.at(-1)).toBe('AAA')
  const n = seen.list.length
  act(() => { store.set({ ...store.get(), A: 'BBB' }) })
  expect(seen.chart.at(-1), 'CONTROL: the chart reads the switch in its task').toBe('BBB')
  expect(seen.list.slice(n), 'the list rendered inside the switch').toEqual([])
  act(() => { store.set({ ...store.get(), A: 'CCC' }) })
  await paint()
  expect(seen.list.slice(n), 'once, with the newest symbol').toEqual(['CCC'])
})

test('LL2 (red first) its own publish is read in its task, and nothing renders it again after the paint', async () => {
  const { seen, pub } = setup()
  let n = seen.list.length
  act(() => { startTransition(() => { pub('BBB') }) })   // the arrow's way (Watchlists handleKeyDown)
  expect(seen.list.slice(n), 'an arrow: one render, in its task').toEqual(['BBB'])
  await paint()
  expect(seen.list.slice(n), 'a second render after the paint').toEqual(['BBB'])
  n = seen.list.length
  act(() => { pub('CCC') })                                // a row click's way (onRowSelect)
  expect(seen.list.slice(n)).toEqual(['CCC'])
  await paint()
  expect(seen.list.slice(n)).toEqual(['CCC'])
})

test('LL3 a render for something else before the paint keeps the painted symbol; the paint takes the new one', async () => {
  const store = createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null })
  const setGroupSym = (c, s) => store.set({ ...store.get(), [c]: s })
  const seen = []
  function List() { const [s] = useListLinkedSym('A', setGroupSym); seen.push(s); return null }
  const tree = (k) => <WorkspaceContext.Provider value={{ groupSymsStore: store, setGroupSym }}><List key={k} /></WorkspaceContext.Provider>
  const view = render(tree('a'))
  act(() => { store.set({ ...store.get(), A: 'BBB' }) })
  view.rerender(tree('a'))   // a render for something else: still the symbol of the last paint
  expect(seen.at(-1)).toBe('AAA')
  await paint()
  expect(seen.at(-1)).toBe('BBB')
})

test('LL4 a host with a plain groupSyms answers at once', () => {
  const got = []
  function W() { const [s] = useListLinkedSym('A', () => {}); got.push(s); return null }
  render(<WorkspaceContext.Provider value={{ groupSyms: { A: 'ZZZ' }, setGroupSym: () => {} }}><W /></WorkspaceContext.Provider>)
  expect(got.at(-1)).toBe('ZZZ')
})

test('LL5 WatchlistWidget reads the group symbol through useListLinkedSym, never through groupSyms', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const src = fs.readFileSync(path.resolve(__dirname, 'widgets', 'WatchlistWidget.jsx'), 'utf8').replace(/\/\/.*$/gm, '')
  expect(src.includes('groupSyms'), 'WatchlistWidget reads groupSyms').toBe(false)
  expect(/useListLinkedSym\(color, setGroupSym\)/.test(src)).toBe(true)
})
