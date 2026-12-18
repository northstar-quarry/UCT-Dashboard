/**
 * ⭐ (2026-12-18, lever 2 S3) THE WIDGET HANDS ITS LIST THE GROUP'S SYMBOL AS A STORE (ChartsSymContext `symStore`,
 * charts/symStore.js), so the value the list reads stays the same object across a switch.
 *   W1 across a switch, the list reads the same value object; the store holds the new symbol, tells its listener once,
 *      and the value's `sym` (kept for any reader of useChartsSym) reads it
 *   W2 the list's `setSym` still publishes to the group: the store follows the group's symbol
 *   W3 (S4) a switch renders the widget, not its list: every prop the list is handed is the same across it (ListPane)
 */
import { render, act } from '@testing-library/react'
import { useCallback, useState } from 'react'
import { vi, describe, it, expect } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import { createGroupSymsStore } from '../groupSymsStore'
import { useChartsSym } from '../ChartsSymContext'
import WatchlistWidget from './WatchlistWidget'

const seen = vi.hoisted(() => ({ ctx: [] }))
vi.mock('../../Watchlists', () => ({
  default: function Probe() {
    const ctx = useChartsSym()
    seen.ctx.push(ctx)
    return <div data-testid="list" />
  },
}))
vi.mock('./WatchlistPicker', () => ({ default: () => <div /> }))

let setGroup
const OPTS = { watchKey: 'flagged', watchName: 'Flagged' }   // (the board's layout hands the same opts across a switch)
const NOOP = () => {}
function Wrap() {
  const [groupSyms, setGroupSyms] = useState({ A: 'AAPL', B: null, C: null, D: null })
  // stable, as the board's is (a new setter would hand the list a new `setSym`, and a new value with it)
  const setGroupSym = useCallback((c, s) => setGroupSyms((prev) => ({ ...prev, [c]: s })), [])
  setGroup = setGroupSym
  return (
    <WorkspaceContext.Provider value={{ groupSyms, setGroupSym }}>
      <WatchlistWidget color="A" opts={OPTS} onOptsChange={NOOP} />
    </WorkspaceContext.Provider>
  )
}

describe('WatchlistWidget hands its list the symbol as a store', () => {
  it('W1 the value is the same object across a switch; the store and `sym` read the new symbol', () => {
    seen.ctx = []
    render(<Wrap />)
    const first = seen.ctx.at(-1)
    expect(first.symStore.get()).toBe('AAPL')
    expect(first.sym).toBe('AAPL')
    const told = []
    first.symStore.subscribe(() => told.push(first.symStore.get()))
    act(() => { setGroup('A', 'NVDA') })
    expect(seen.ctx.every((c) => c === first), 'the list was handed a new value object').toBe(true)
    expect(first.symStore.get()).toBe('NVDA')
    expect(first.sym).toBe('NVDA')
    expect(told).toEqual(['NVDA'])
  })

  it('W2 the list\'s setSym publishes to the group, and the store follows it', () => {
    seen.ctx = []
    render(<Wrap />)
    const ctx = seen.ctx.at(-1)
    act(() => { ctx.setSym('MSFT') })
    expect(ctx.symStore.get()).toBe('MSFT')
  })

  it('W3 a switch does not render the list', async () => {
    // the board's workspace: its groups' symbols in a store, its value the same object across a switch
    const groups = createGroupSymsStore({ A: 'AAPL', B: null, C: null, D: null })
    const ws = { groupSymsStore: groups, setGroupSym: (c, v) => groups.set((prev) => ({ ...prev, [c]: v })) }
    seen.ctx = []
    render(
      <WorkspaceContext.Provider value={ws}>
        <WatchlistWidget color="A" opts={OPTS} onOptsChange={NOOP} />
      </WorkspaceContext.Provider>,
    )
    const ctx = seen.ctx.at(-1)
    const before = seen.ctx.length
    act(() => { ctx.setSym('NVDA') })                                   // the list's own publish (a click, an arrow)
    await act(async () => { ws.setGroupSym('A', 'TSLA'); await new Promise((r) => setTimeout(r, 100)) })   // a chart's search
    expect(ctx.symStore.get()).toBe('TSLA')
    expect(seen.ctx.length - before, 'the list rendered for a switch').toBe(0)
  })
})
