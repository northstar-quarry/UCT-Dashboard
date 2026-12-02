// ⭐⭐ (2026-12-01, the owner's board) A LINKED WIDGET TAKES THE GROUP'S NEW SYMBOL AFTER THE CHARTS PAINT
// (useLinkedSym, lane 'afterPaint'):
//   L1 (red first) a symbol switch does not re-render the widget in the switch's task; the frame after it does, with the
//      group's symbol
//   L2 a reader through useWorkspace (a chart) still re-renders in the switch's task (CONTROL: the group rule holds)
//   L3 several switches before the frame: the widget renders once, with the newest symbol
//   L4 lane 'sync' and a host with a plain groupSyms answer at once
//   L6 (red first) a widget that PUBLISHES the group's symbol (the theme tracker's own arrows) sees its own publish at once,
//      and an older symbol taken after a paint never replaces a newer one it published (the tracker's hubSym effect
//      reverted its selection to it, and its next arrow stepped from the old row)
import { render, act } from '@testing-library/react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { WorkspaceContext, useWorkspace, useLinkedSym, useOwnLinkedSym } from './WorkspaceContext'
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

function setup(lane) {
  const store = createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null })
  const seen = { widget: [], chart: [] }
  function Widget() { const s = useLinkedSym('A', lane ? { lane } : undefined); seen.widget.push(s); return null }
  function Chart() { const { groupSyms } = useWorkspace(); seen.chart.push(groupSyms.A); return null }
  render(
    <WorkspaceContext.Provider value={{ groupSymsStore: store, setGroupSym: () => {} }}>
      <Widget /><Chart />
    </WorkspaceContext.Provider>,
  )
  return { store, seen }
}

test('L1 (red first) the widget re-renders after the frame, not in the switch', async () => {
  const { store, seen } = setup()
  expect(seen.widget.at(-1)).toBe('AAA')
  const w0 = seen.widget.length
  act(() => { store.set({ A: 'BBB', B: null, C: null, D: null }) })
  expect(seen.widget.length, 'the widget rendered inside the switch').toBe(w0)
  await paint()
  expect(seen.widget.at(-1)).toBe('BBB')
})

test('L2 CONTROL a useWorkspace reader (a chart) re-renders in the switch', () => {
  const { store, seen } = setup()
  act(() => { store.set({ A: 'BBB', B: null, C: null, D: null }) })
  expect(seen.chart.at(-1)).toBe('BBB')
})

test('L3 several switches before the frame: one render, the newest symbol', async () => {
  const { store, seen } = setup()
  const w0 = seen.widget.length
  act(() => { store.set({ A: 'BBB', B: null, C: null, D: null }) })
  act(() => { store.set({ A: 'CCC', B: null, C: null, D: null }) })
  await paint()
  expect(seen.widget.slice(w0)).toEqual(['CCC'])
})

test('L4 lane sync and a plain host answer at once', () => {
  const { store, seen } = setup('sync')
  act(() => { store.set({ A: 'BBB', B: null, C: null, D: null }) })
  expect(seen.widget.at(-1)).toBe('BBB')
  const got = []
  function W() { got.push(useLinkedSym('A')); return null }
  render(<WorkspaceContext.Provider value={{ groupSyms: { A: 'ZZZ' }, setGroupSym: () => {} }}><W /></WorkspaceContext.Provider>)
  expect(got.at(-1)).toBe('ZZZ')
})

// L5 the linked widgets of the owner's board read their symbol through useLinkedSym, never through `groupSyms` (a read
// of the getter subscribes the widget to the switch's own task); Themes, which publishes the group's symbol from its own
// arrows, through useOwnLinkedSym (L6)
test('L5 News, Options Flow, Themes, Trade Exchange news, Profile and Fundamentals read no groupSyms', async () => {
  const fs = await import('node:fs')
  const path = await import('node:path')
  for (const f of ['NewsWidget.jsx', 'OptionsFlowWidget.jsx', 'ThemesWidget.jsx', 'TradeExchangeNewsWidget.jsx', 'ProfileWidget.jsx', 'FundamentalsWidget.jsx']) {
    const src = fs.readFileSync(path.resolve(__dirname, 'widgets', f), 'utf8').replace(/\/\/.*$/gm, '')
    expect(src.includes('groupSyms'), `${f} reads groupSyms`).toBe(false)
    if (f === 'ThemesWidget.jsx') expect(src.includes('useOwnLinkedSym('), 'Themes publishes through setGroupSym, not useOwnLinkedSym').toBe(true)
    expect(/useLinkedSym\(|useOwnLinkedSym\(/.test(src), `${f} does not use useLinkedSym`).toBe(true)
  }
})

test('L6 (red first) a publisher sees its own symbol at once; an older one taken after a paint never comes back', async () => {
  const store = createGroupSymsStore({ A: 'AAA', B: null, C: null, D: null })
  const setGroupSym = (c, s) => store.set({ ...store.get(), [c]: s })
  const seen = []
  const pubs = []
  const pub = (x) => pubs.at(-1)(x)
  function Publisher() { const [s, publish] = useOwnLinkedSym('A', setGroupSym); pubs.push(publish); seen.push(s); return null }
  render(<WorkspaceContext.Provider value={{ groupSymsStore: store, setGroupSym }}><Publisher /></WorkspaceContext.Provider>)
  act(() => { pub('BBB') })
  expect(seen.at(-1), 'its own publish is not its symbol at once').toBe('BBB')
  await paint()
  act(() => { pub('CCC') })
  expect(seen.at(-1)).toBe('CCC')
  await paint()
  const after = seen.slice(seen.lastIndexOf('CCC'))
  expect(after.every((x) => x === 'CCC'), `an older symbol came back: ${after}`).toBe(true)
  // another widget's switch still arrives after the paint
  const n = seen.length
  act(() => { store.set({ ...store.get(), A: 'DDD' }) })
  expect(seen.slice(n).includes('DDD'), 'an outside switch rendered inside its task').toBe(false)
  await paint()
  expect(seen.at(-1)).toBe('DDD')
})
