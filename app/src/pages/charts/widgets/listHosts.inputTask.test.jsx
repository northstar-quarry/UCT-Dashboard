// ⭐ (2026-12-26, the input task) THE SCANNER-FAMILY LIST HOSTS DO NO WORK IN A SWITCH'S INPUT TASK.
// The cloud rig's late switches (23,800 switches): the #1 cause was synchronous work inside the input handler itself. On the
// /charts board a symbol switch is a store write (groupSymsStore.js) whose useWorkspace readers render in that same task, and
// five list hosts read `groupSyms` there: ScannerResults, ScreenScanResults, HistoryScanResults, PeriodSortResults and
// EtfHoldingsResults. Each rendered itself AND handed its Watchlists a new ChartsSymContext value, so the whole Watchlists
// body ran in front of the charts' paint, for a switch of ANY colour group. They now take the colour's symbol as a store
// (pages/charts/listSymTracker.js useListSymContext, WatchlistWidget's path since 2026-12-18).
//   IT1 (red on master) a switch the list did not make (a chart's typed ticker, another list) renders neither the host nor
//       its list body inside the switch's task. CONTROL: a chart (a useWorkspace reader) renders in that task.
//   IT2 (completeness) ...and after the frame the list's selection shows the new symbol, with the body still not rendered:
//       nothing is left stale
//   IT3 (red on master) a switch of ANOTHER colour group renders none of it, in the task or after the paint
//   IT4 the list's OWN publish (a row click) reaches the list's selection in the click's own task (the first paint is
//       complete), writes the group, and renders the host and the body no second time after the paint
//   IT6 an outside switch, then a key or pointer press BEFORE the next frame: the list's own handler (bubble phase) already
//       reads the new symbol from its store and from its rendered selection (pressClock flushes the pending take), the body
//       does not render, and the after-paint task renders nothing a second time
//   IT5 a host with no store (a plain groupSyms) is handed the plain symbol, as before, and its pick writes the group
// Mutation checks (run by hand on 2026-12-26; each turned exactly the named rails red, 25/25 green restored):
//   M1 ScannerResults reads `groupSyms` in its render again            -> IT1-IT4 red for ScannerResults only (4)
//   M2 useListSymStore answers the plain branch on a store host too     -> IT1-IT4 red for all five hosts (20)
//   M3 makeListSymTracker's own-publish branch removed (after-paint)    -> IT4 red for all five hosts (5)
//   M4 the tracker's press flush removed (`onPress(() => {})`)          -> IT6 red for all five hosts, both presses (10)
// On master (369293eb00) IT1-IT4 are red for all five hosts (20 failed, IT5 green).
import { render, act, cleanup } from '@testing-library/react'
import { Profiler, useLayoutEffect, useState } from 'react'
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest'

const seen = vi.hoisted(() => ({ body: 0, row: [], pick: null, ctx: null }))
vi.mock('../../Watchlists', async () => {
  const { useChartsSym } = await import('../ChartsSymContext')
  // the list's selection follower (Watchlists' listSelection: its rows and selection effects follow `symStore`)
  function Selection({ ctx }) {
    const [s, setS] = useState(() => (ctx.symStore ? ctx.symStore.get() : ctx.sym))
    useLayoutEffect(() => (ctx.symStore ? ctx.symStore.subscribe(() => setS(ctx.symStore.get())) : undefined), [ctx.symStore])
    const shown = ctx.symStore ? s : ctx.sym
    seen.row.push(shown)
    return <i data-sel={shown ?? ''} />
  }
  return {
    default: function WatchlistsBody() {
      const ctx = useChartsSym()
      seen.body += 1
      seen.pick = ctx.setSym
      seen.ctx = ctx
      return <Selection ctx={ctx} />
    },
  }
})
vi.mock('../../../hooks/useMobileSWR', () => ({ default: () => ({ data: { rows: [{ ticker: 'AAA' }], symbols: ['AAA'], holdings: [] }, error: undefined, mutate: () => {}, isValidating: false }) }))
vi.mock('../../../utils/prefetchBars', () => ({ prefetchListDeep: () => {} }))
vi.mock('../../../utils/barsWarm', async (orig) => ({ ...(await orig()), prefetchListDeep: () => {} }))
vi.mock('../../../hooks/useLivePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../useListSubscribeEnabled', () => ({ default: () => false }))

import { WorkspaceContext, useWorkspace } from '../WorkspaceContext'
import { createGroupSymsStore } from '../groupSymsStore'
import ScannerResults from './ScannerResults'
import ScreenScanResults from './ScreenScanResults'
import HistoryScanResults from './HistoryScanResults'
import PeriodSortResults from './PeriodSortResults'
import EtfHoldingsResults from './EtfHoldingsResults'

let frames
const realFetch = globalThis.fetch
beforeEach(() => {
  frames = []
  seen.body = 0; seen.row = []; seen.pick = null; seen.ctx = null
  vi.stubGlobal('requestAnimationFrame', (cb) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', (id) => { frames[id - 1] = null })
  // (HistoryScanResults' as-of run: one finished screen of the requested day)
  globalThis.fetch = async (url, init) => {
    const day = init?.body ? JSON.parse(init.body).date : '2020-10-21'
    return { ok: true, status: 200, json: async () => ({ job: 'j1', state: 'done', result: {
      requested: day, session: day, universe: 2911, total: 1, entry: '2020-10-22', entry_rule: 'next_session_close', rows: [{ ticker: 'AAA', price: 10 }],
    } }) }
  }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); globalThis.fetch = realFetch })
// the frame after the switch, then the task after it (utils/afterPaint)
const paint = async () => {
  await act(async () => { const q = frames; frames = []; for (const cb of q) if (cb) cb(0) })
  await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
}

const SPEC = { filters: [{ key: 'price', op: '>', value: 5 }] }
const HOSTS = [
  ['ScannerResults', () => <ScannerResults scanKey="highest-volume-1y" scanName="Volume" color="A" />],
  ['ScreenScanResults', () => <ScreenScanResults scanKey="s1" scanName="Scan" spec={SPEC} metaByKey={{}} color="A" />],
  ['HistoryScanResults', () => <HistoryScanResults scanKey="s" scanName="Scan" spec={SPEC} date="2020-10-21" metaByKey={{}} color="A" />],
  ['PeriodSortResults', () => <PeriodSortResults start="20260101" end="20260301" color="A" />],
  ['EtfHoldingsResults', () => <EtfHoldingsResults sym="SPY" color="A" />],
]

function mountOnBoard(el) {
  const store = createGroupSymsStore({ A: 'AAA', B: 'XXX', C: null, D: null })
  const setGroupSym = (c, s) => store.set((prev) => ({ ...prev, [c]: s }))
  const renders = { host: 0, chart: [] }
  function Chart() { const { groupSyms } = useWorkspace(); renders.chart.push(groupSyms.A); return null }
  const value = { groupSymsStore: store, get groupSyms() { return store.get() }, setGroupSym, groupTfs: { A: 'D' } }
  const { container } = render(
    <WorkspaceContext.Provider value={value}>
      <Chart />
      <Profiler id="host" onRender={() => { renders.host += 1 }}>{el()}</Profiler>
    </WorkspaceContext.Provider>,
  )
  return { store, setGroupSym, renders, container }
}
// (the as-of run answers in a few microtasks; the scan hooks are synchronous mocks)
const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })

describe.each(HOSTS)('%s on the /charts board', (_name, el) => {
  it('IT1 (red on master) a switch it did not make renders neither the host nor its list in the switch task; CONTROL: the chart does', async () => {
    const { store, renders } = mountOnBoard(el)
    await settle()
    await paint()
    const host0 = renders.host, body0 = seen.body, chart0 = renders.chart.length
    act(() => { store.set((p) => ({ ...p, A: 'BBB' })) })   // a chart's typed ticker: the board's store write
    expect(renders.chart.slice(chart0), 'CONTROL: the chart renders in the switch').toEqual(['BBB'])
    expect(renders.host - host0, 'the list host rendered inside the switch task').toBe(0)
    expect(seen.body - body0, 'the Watchlists body rendered inside the switch task').toBe(0)
  })

  it('IT2 (completeness) after the frame the list shows the new symbol, and its body still did not render', async () => {
    const { store } = mountOnBoard(el)
    await settle()
    await paint()
    const body0 = seen.body
    act(() => { store.set((p) => ({ ...p, A: 'BBB' })) })
    await paint()
    expect(seen.row.at(-1)).toBe('BBB')
    expect(seen.ctx.sym).toBe('BBB')
    expect(seen.body - body0).toBe(0)
  })

  it('IT3 (red on master) another colour group\'s switch renders none of it, in the task or after the paint', async () => {
    const { store, renders } = mountOnBoard(el)
    await settle()
    await paint()
    const host0 = renders.host, body0 = seen.body, rows0 = seen.row.length
    act(() => { store.set((p) => ({ ...p, B: 'YYY' })) })
    expect(renders.host - host0).toBe(0)
    await paint()
    expect(renders.host - host0, 'the host rendered for group B').toBe(0)
    expect(seen.body - body0).toBe(0)
    expect(seen.row.length - rows0).toBe(0)
  })

  it('IT4 its own pick reaches its selection in the click task, writes the group, and renders nothing again after the paint', async () => {
    const { store, renders } = mountOnBoard(el)
    await settle()
    await paint()
    const body0 = seen.body
    act(() => { seen.pick('CCC') })   // a row click (Watchlists onRowSelect -> setHubSym)
    expect(store.get().A).toBe('CCC')
    expect(seen.row.at(-1), 'the first paint shows the picked row selected').toBe('CCC')
    // (the body is the host's child, not memoised: a host render renders it, so the body's count is the host's too)
    expect(seen.body - body0, 'the host and its list body rendered for its own pick').toBe(0)
    const rows1 = seen.row.length, host1 = renders.host
    await paint()
    expect(seen.row.length - rows1, 'a second render of the selection after the paint').toBe(0)
    expect(renders.host - host1, 'anything of the host rendered again after the paint').toBe(0)
  })

  it.each([
    ['keydown', () => new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })],
    ['pointerdown', () => new Event('pointerdown', { bubbles: true })],
  ])('IT6 a %s that lands before the next frame already sees the new symbol, and nothing renders again after the paint', async (type, mk) => {
    const { store, renders, container } = mountOnBoard(el)
    await settle()
    await paint()
    const body0 = seen.body
    act(() => { store.set((p) => ({ ...p, A: 'BBB' })) })   // an outside switch: its row waits for the frame...
    expect(seen.ctx.symStore.get(), 'precondition: the switch is still pending before the frame').toBe('AAA')
    const sel = container.querySelector('i[data-sel]')
    const atHandler = []
    // the list's own key / pointer handler (bubble phase, after pressClock's capture listener on window)
    sel.addEventListener(type, () => { atHandler.push([seen.ctx.symStore.get(), sel.getAttribute('data-sel')]) })
    act(() => { sel.dispatchEvent(mk()) })   // ...but a press lands first
    expect(atHandler, "the list's handler read a stale selection").toEqual([['BBB', 'BBB']])
    expect(seen.body - body0, 'the press rendered the Watchlists body').toBe(0)
    const rows1 = seen.row.length, host1 = renders.host
    await paint()
    expect(seen.row.length - rows1, 'the after-paint task took the switch the press already took').toBe(0)
    expect(renders.host - host1).toBe(0)
    expect(seen.row.at(-1)).toBe('BBB')
  })
})

describe.each(HOSTS)('%s on a plain host (no store)', (_name, el) => {
  it('IT5 is handed the plain symbol, and its pick writes the group', async () => {
    const calls = []
    render(
      <WorkspaceContext.Provider value={{ groupSyms: { A: 'PLN', B: null, C: null, D: null }, setGroupSym: (c, s) => calls.push([c, s]), groupTfs: {} }}>
        {el()}
      </WorkspaceContext.Provider>,
    )
    await settle()
    expect(seen.ctx.symStore ?? null).toBe(null)
    expect(seen.ctx.sym).toBe('PLN')
    expect(seen.row.at(-1)).toBe('PLN')
    act(() => { seen.pick('QQQ') })
    expect(calls).toEqual([['A', 'QQQ']])
  })
})
