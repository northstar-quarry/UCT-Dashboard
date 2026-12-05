/* UCT Agent — Context & Awareness, Slice 1B: "this chart" = the chart the member last CLICKED.
 *
 * The REAL ChartsWorkspace, Layout Dock and UCT Agent panel. Only the chart widget is a stand-in
 * (canvas charts don't run in jsdom): it registers an Agent adapter into the workspace's own
 * chartApiById exactly as ChartWidget does, and shows its timeframe in `data-tf`. The selection is
 * made the member's way — a pointer-down in the chart's grid cell — and every assertion is on which
 * chart actually changed, never on the reply text alone.
 */
import { render, screen, act, fireEvent, waitFor, cleanup, within } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

const hostSpy = vi.hoisted(() => ({ widgetOps: null, setGroupSym: null }))
vi.mock('../../agent/host', async (orig) => {
  const real = await orig()
  return { ...real, buildWorkspaceHost: (o) => { hostSpy.widgetOps = o.widgetOps; return real.buildWorkspaceHost(o) } }
})
// (AUDIT-2 12-04, #3915) the one-document board write, armed and failing on demand (ChartsWorkspace.cellHandlers.test.jsx's
// knobs): a board commit that fails puts back the ticker save it dropped. Off, both are the real modules.
const docKnobs = vi.hoisted(() => ({ docArmed: false, commitFails: false }))
vi.mock('../../lib/workspaceDoc', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, isWorkspaceDocArmed: () => (docKnobs.docArmed ? true : orig.isWorkspaceDocArmed()) }
})
vi.mock('./boardDocument', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, commitBoardDocument: (...a) => (docKnobs.commitFails ? Promise.resolve({ status: 'failed' }) : orig.commitBoardDocument(...a)) }
})
vi.mock('./WidgetHost', async () => {
  const React = await import('react')
  const { useWorkspace } = await import('./WorkspaceContext')
  const { mergeChartSettings } = await import('../../components/chart/chartDefaults')
  function FakeChart({ widget }) {
    const { chartApiById, groupSyms, setGroupSym } = useWorkspace()
    hostSpy.setGroupSym = setGroupSym      // a member's ticker pick, the workspace's own writer
    const [tf, setTf] = React.useState(widget.opts?.tf || 'D')
    const tfRef = React.useRef(tf)
    const sym = groupSyms?.[widget.color] || 'SPY'
    const symRef = React.useRef(sym)
    React.useEffect(() => { symRef.current = sym }, [sym])
    React.useEffect(() => {
      const id = `mount-${widget.id}`
      const registry = chartApiById.current
      registry.set(id, { agent: {
        read: () => ({ chartId: widget.id, tabId: null, groupKey: widget.color, symbol: symRef.current, tf: tfRef.current, cs: mergeChartSettings(null), stored: null }),
        view: () => null, drawSym: () => symRef.current,
        commit: (p) => { if (p.tf) { tfRef.current = p.tf; setTf(p.tf) } return true },
      } })
      return () => { registry.delete(id) }
    }, [chartApiById, widget.id, widget.color])
    return <div data-testid={`chart-${widget.id}`} data-tf={tf}>chart {sym}</div>
  }
  return { default: ({ widget }) => (widget.type === 'chart' ? <FakeChart widget={widget} /> : <div data-testid={`body-${widget.type}`} />) }
})
vi.mock('./mobile/MobileChartsApp', () => ({ default: () => <div data-testid="mobile-charts-app">MOBILE</div> }))
vi.mock('./grid/MultiChartGrid', () => ({ default: () => <div data-testid="multichart-grid">GRID</div> }))
vi.mock('./grid/MultiChartMenu', () => ({ default: () => <div data-testid="multichart-menu">MC MENU</div> }))
vi.mock('react-grid-layout', () => ({
  Responsive: ({ children }) => <div data-testid="rgl-responsive">{children}</div>,
  WidthProvider: (C) => C,
}))
vi.mock('../journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const prefStore = (() => {
  let prefs = {}
  const subs = new Set()
  return {
    get: () => prefs,
    set: (p) => { prefs = p; subs.forEach(f => f()) },
    write: (k, v) => { prefs = { ...prefs, [k]: v }; subs.forEach(f => f()) },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
})()
const setPref = vi.fn((k, v) => { prefStore.write(k, v); return Promise.resolve(true) })
vi.mock('../../hooks/usePreferences', () => ({
  default: function usePreferences() { return { prefs: useSyncExternalStore(prefStore.subscribe, prefStore.get), setPref, loading: false } },
  // (#3915 F3) what a FAILED board commit calls to put the board back (ChartsWorkspace.cellHandlers.test.jsx's shapes)
  mergeIntoPreferenceCache: (...a) => { prefStore.write(a[0], a[1]); return Promise.resolve() },
  settlePreferenceWrites: () => {},
  refreshPreferences: async () => prefStore.get(),
  parsePref: (raw, fallback) => {
    if (raw == null) return fallback
    if (typeof raw !== 'string') return raw
    try { return JSON.parse(raw) } catch { return fallback }
  },
}))
vi.mock('../../hooks/useMediaQuery', () => ({ default: () => false }))
vi.mock('../../context/AuthContext', async () => {
  const { createContext } = await import('react')
  const value = { user: { id: 1, role: 'admin', plan: 'pro' }, addressSpaceEnabled: false }
  return { AuthContext: createContext(value), useAuth: () => value }
})

const TWO = { widgets: [
  { id: 'c-left', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
  { id: 'c-right', type: 'chart', color: 'B', x: 12, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
], cols: 24 }
const ONE = { widgets: [{ id: 'c-only', type: 'chart', color: 'A', x: 0, y: 0, w: 24, h: 20, opts: { tf: 'D' } }], cols: 24 }
const MAIN = { id: 1, name: 'Desk One', scope: 'user', groups: null, layout: TWO }
const ALT = { id: 2, name: 'Alt Board', scope: 'user', groups: null, layout: TWO }      // the SAME widget ids
const SOLO = { id: 3, name: 'Solo', scope: 'user', groups: null, layout: ONE }
vi.mock('../../hooks/useChartLayouts', () => ({
  default: () => ({ global: [], mine: [MAIN, ALT, SOLO], isLoading: false, saveLayout: async () => ({}), deleteLayout: async () => {}, refresh: () => {} }),
}))

import ChartsWorkspace from './ChartsWorkspace'
import { AGENT_FLAG_KEY, AGENT_OPEN_KEY } from '../../agent/agentFlag'

let turns
let turnReply
let records          // the Agent's outcome rows (/api/agent/record) — one per change the runtime actually applied
beforeEach(() => {
  turns = []
  records = []
  turnReply = null
  try { localStorage.clear() } catch { /* jsdom's own storage, this file only */ }
  localStorage.setItem(AGENT_FLAG_KEY, '1')
  localStorage.setItem(AGENT_OPEN_KEY, '1')
  globalThis.fetch = vi.fn(async (url, init) => {
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (String(url).startsWith('/api/agent/turn')) {
      const body = JSON.parse(init.body)
      turns.push(body)
      return json({ conversationId: 'ac_1', envelope: turnReply(body), usage: {} })
    }
    if (String(url).startsWith('/api/agent/record')) { try { records.push(JSON.parse(init.body)) } catch { /* */ } return json({ conversationId: 'ac_1' }) }
    if (String(url).startsWith('/api/watchlists')) return json([])
    // the cross-tab guard's server read is railed in its own suites; unreadable = unchecked here
    if (String(url).startsWith('/api/auth/preferences')) return new Response('', { status: 503 })
    return json({ conversations: [] })
  })
})
afterEach(() => {
  cleanup()
  localStorage.removeItem(AGENT_FLAG_KEY)
  localStorage.removeItem(AGENT_OPEN_KEY)
  delete globalThis.fetch
})

function mount(open = MAIN) {
  prefStore.set({
    charts_workspace_layout: JSON.stringify(open.layout),
    charts_workspace_groups: JSON.stringify({ A: 'NVDA', B: 'AMD' }),
    charts_active_template: JSON.stringify({ id: open.id, name: open.name, scope: open.scope }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const tfOf = (id) => within(front()).getByTestId(`chart-${id}`).getAttribute('data-tf')
// the board in front: under the keep-alive (boardKeepAlive.js; production's default) a kept board stays mounted
// hidden beside it, so a lookup that means "on screen" looks inside the slot marked data-board-current
const front = () => document.querySelector('[data-board-current]') || document.body
const cell = (id) => front().querySelector(`[data-widget-id="${id}"]`)
const click = (id) => act(async () => { fireEvent.pointerDown(within(front()).getByTestId(`chart-${id}`)) })
const dockButton = (name) => [...document.querySelectorAll('[role="toolbar"][aria-label="Saved layouts"] button')].find(b => b.textContent.trim() === name) || null
const activeId = () => JSON.parse(prefStore.get().charts_active_template || 'null')?.id ?? null
async function say(text) {
  const box = await screen.findByLabelText('Message UCT Agent', {}, { timeout: 15000 })
  fireEvent.change(box, { target: { value: text } })
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
}
const receipts = () => screen.queryAllByText(/Switched timeframe to Weekly/)
// DUP-RECEIPT (11-05): a receipt CARD per change (data-testid agent-receipt). A card may say its change twice — its one-liner
// and, for a change NOT saved (this suite's server read is unreadable), the record word for word under Details — so the
// text count above is not the receipt count; the card count and the applied outcome rows are
const receiptCards = () => screen.queryAllByTestId('agent-receipt').filter(n => /Switched timeframe to Weekly/.test(n.textContent))
const applied = (action) => records.filter(r => String(r.outcomeData?.kind || '').startsWith('applied') && (r.outcomeData?.actions || []).includes(action))

test('click the LEFT chart, "switch this chart to weekly": only the left chart changes — no question, no model', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  await say('switch this chart to weekly')
  await waitFor(() => expect(tfOf('c-left')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-right')).toBe('D')
  expect(screen.queryByText(/Which chart/)).toBeNull()
  expect(turns).toHaveLength(0)
}, 45000)

test('click the RIGHT chart (a click inside the cell, on the canvas): "make this chart weekly" changes only the right chart', async () => {
  mount()
  await within(front()).findByTestId('chart-c-right')
  await click('c-right')
  await say('make this chart weekly')
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
}, 45000)

test('HOVER is not selection: pointer over a chart, no click → asks which chart, nothing changes', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await act(async () => { fireEvent.pointerEnter(cell('c-left')); fireEvent.mouseOver(within(front()).getByTestId('chart-c-left')) })
  await say('switch this chart to weekly')
  expect(await screen.findByText(/^Which chart\?$/, {}, { timeout: 15000 })).toBeTruthy()
  expect([tfOf('c-left'), tfOf('c-right')]).toEqual(['D', 'D'])
  // the member picks: the ORIGINAL request runs on that chart
  await act(async () => { screen.getByRole('button', { name: /Right chart/ }).click() })
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
  expect(turns).toHaveLength(0)
}, 45000)

test('a chart NAMED by its symbol beats the selection: left clicked, "switch the amd chart to weekly" → the AMD chart', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  await say('switch the amd chart to weekly')
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
  expect(turns).toHaveLength(0)
}, 45000)

test('an explicit position beats the selection: left selected, "switch the right chart to weekly" → right', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  await say('switch the right chart to weekly')
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
}, 45000)

// OWNER DECISION 2026-10-12: a BARE command ("switch to weekly") goes to the clicked chart while that
// selection is valid; with no valid selection it still asks.
test('a BARE request goes to the clicked chart: click RIGHT, "switch to weekly" → only the right chart changes', async () => {
  mount()
  await within(front()).findByTestId('chart-c-right')
  await click('c-right')
  await say('switch to weekly')
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
  expect(screen.queryByText(/^Which chart\?$/)).toBeNull()
  expect(turns).toHaveLength(0)
}, 45000)

test('a BARE request with no click still asks on a multi-chart board — never a guess', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await say('switch to monthly')
  expect(await screen.findByText(/^Which chart\?$/, {}, { timeout: 15000 })).toBeTruthy()
  expect([tfOf('c-left'), tfOf('c-right')]).toEqual(['D', 'D'])
}, 45000)

test('a BARE request after a layout switch (stale selection) asks — the old click does not carry over', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  await act(async () => { dockButton('Alt Board').click() })
  await waitFor(() => expect(activeId()).toBe(2))
  await act(async () => { dockButton('Desk One').click() })
  await waitFor(() => expect(activeId()).toBe(1))
  await say('switch to weekly')
  expect(await screen.findByText(/^Which chart\?$/, {}, { timeout: 15000 })).toBeTruthy()
  expect([tfOf('c-left'), tfOf('c-right')]).toEqual(['D', 'D'])
}, 45000)

test('a single-chart board needs no selection: "switch this chart to weekly" just works', async () => {
  mount(SOLO)
  await within(front()).findByTestId('chart-c-only')
  await say('switch this chart to weekly')
  await waitFor(() => expect(tfOf('c-only')).toBe('W'), { timeout: 15000 })
}, 45000)

test('a layout switch makes the selection STALE — even back on the same layout with the same widget ids', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  await act(async () => { dockButton('Alt Board').click() })
  await waitFor(() => expect(activeId()).toBe(2))
  await act(async () => { dockButton('Desk One').click() })
  await waitFor(() => expect(activeId()).toBe(1))
  await say('switch this chart to weekly')
  expect(await screen.findByText(/^Which chart\?$/, {}, { timeout: 15000 })).toBeTruthy()
  expect([tfOf('c-left'), tfOf('c-right')]).toEqual(['D', 'D'])
}, 45000)

test('MODEL path: a true "this stock" with a chart clicked: a plan on the other chart goes to the clicked one, no question', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  turnReply = (body) => {
    const other = body.context.charts.find(c => !c.selected)
    return { disposition: 'apply', reply: '', question: null, ops: [{ action: 'chart.setTimeframe', target: other.ref, args: { timeframe: 'W' } }], unsupported_category: null }
  }
  await say('could you put this stock on the weekly view please')
  await waitFor(() => expect(tfOf('c-left')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-right')).toBe('D')
  expect(screen.queryByText(/Did you mean/)).toBeNull()
  expect(turns).toHaveLength(1)
}, 45000)

test('MODEL path: the selected chart is in the context, and a plan on ANOTHER chart is never run — asked, then resumed on the pick', async () => {
  mount()
  await within(front()).findByTestId('chart-c-left')
  await click('c-left')
  // the model "decides" on the other chart for a deictic request
  turnReply = (body) => {
    const other = body.context.charts.find(c => !c.selected)
    return { disposition: 'apply', reply: '', question: null, ops: [{ action: 'chart.setTimeframe', target: other.ref, args: { timeframe: 'W' } }], unsupported_category: null }
  }
  await say('could you put the stock on the weekly view please')
  await waitFor(() => expect(turns).toHaveLength(1), { timeout: 15000 })
  const sent = turns[0].context.charts
  expect(sent.filter(c => c.selected).map(c => c.label)).toEqual(['Left chart (NVDA)'])
  expect(sent.find(c => c.label === 'Right chart (AMD)').selected).toBeUndefined()
  expect(await screen.findByText(/Did you mean Left chart \(NVDA\)\?/, {}, { timeout: 15000 })).toBeTruthy()
  expect([tfOf('c-left'), tfOf('c-right')]).toEqual(['D', 'D'])            // nothing ran
  await act(async () => { screen.getByRole('button', { name: /Left chart \(NVDA\)/ }).click() })
  await waitFor(() => expect(tfOf('c-left')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-right')).toBe('D')
  expect(turns).toHaveLength(1)                                           // the pick resumed the plan: no second model call
  await waitFor(() => expect(receiptCards()).toHaveLength(1), { timeout: 15000 })   // ONE receipt for ONE change
  expect(applied('chart.setTimeframe')).toHaveLength(1)                   // the op ran ONCE (never a second execution)
  expect(receiptCards()[0].querySelectorAll('[data-testid="agent-receipt-summary"]')).toHaveLength(1)
  expect(screen.queryAllByTestId('agent-receipt')).toHaveLength(1)        // and no other receipt at all
}, 45000)

test('MODEL path: a plan on the selected chart runs as planned', async () => {
  mount()
  await within(front()).findByTestId('chart-c-right')
  await click('c-right')
  turnReply = (body) => ({ disposition: 'apply', reply: '', question: null, ops: [{ action: 'chart.setTimeframe', target: body.context.charts.find(c => c.selected).ref, args: { timeframe: 'W' } }], unsupported_category: null })
  await say('could you put this stock on the weekly view please')
  await waitFor(() => expect(tfOf('c-right')).toBe('W'), { timeout: 15000 })
  expect(tfOf('c-left')).toBe('D')
}, 45000)

// #823: a board where no widget can give up room. 12 charts at their minimum (6 wide; 6-7 high): see placement/place.test.js
const NO_ROOM = (() => {
  const widgets = []
  for (let c = 0; c < 4; c++) for (const [i, y, h] of [[0, 0, 7], [1, 7, 7], [2, 14, 6]]) widgets.push({ id: `c${c}${i}`, type: 'chart', color: 'A', x: c * 6, y, w: 6, h, opts: { tf: 'D' } })
  return { id: 4, name: 'Packed', scope: 'user', groups: null, layout: { widgets, cols: 24 } }
})()
const banner = () => screen.queryByTestId('board-bound-status')
const addOneChart = async () => {
  await act(async () => { fireEvent.click(document.querySelector('[data-guide="workspace.widgets"]')) })
  const item = document.querySelector('[data-guide="workspace.widgets.chart"]')
  await act(async () => { fireEvent.click(item) })
}

test('no room left: the refusal banner says so, the board is untouched, and Dismiss clears it', async () => {
    mount(NO_ROOM)
    await within(front()).findByTestId('chart-c00')
    const before = document.querySelectorAll('[data-widget-id]').length
    await addOneChart()
    await waitFor(() => expect(banner()?.textContent).toMatch(/no room left on this board/i), { timeout: 15000 })
    expect(document.querySelectorAll('[data-widget-id]').length).toBe(before)
    await act(async () => { fireEvent.click(banner().querySelector('button')) })
    expect(banner()).toBeNull()
}, 45000)

test('a refused add that carries a ticker saves no N:<id> pref (the Agent adding a chart when the board filled after its plan)', async () => {
  // The Agent's plan refuses a full board first, so this only happens when the board fills between plan and commit. That
  // is the call capabilities/workspace.js commit makes, through the workspace's real widgetOps.
  mount(NO_ROOM)
  await within(front()).findByTestId('chart-c00')
  const before = document.querySelectorAll('[data-widget-id]').length
  await act(async () => { hostSpy.widgetOps.add('chart', null, { symbol: 'TSLA', tf: 'D' }) })
  await waitFor(() => expect(banner()?.textContent).toMatch(/no room left on this board/i), { timeout: 15000 })
  // the symbol writer saves on a 400ms debounce: wait past it, then read what was stored
  await act(async () => { await new Promise(r => setTimeout(r, 800)) })
  const groups = JSON.parse(prefStore.get().charts_workspace_groups || '{}')
  expect(Object.keys(groups).filter(k => k.startsWith('N:'))).toEqual([])
  expect(Object.values(groups)).not.toContain('TSLA')
  expect(document.querySelectorAll('[data-widget-id]').length).toBe(before)
}, 45000)

// ── AUDIT-2 12-04: the Agent's Undo of a chart it ADDED forgets that chart's own tickers (forgetChartTickers) ──
// Through the workspace's real widgetOps (the object the Agent host is built on). Exact keys only — `N:<id>` and its chart
// tabs' `N:<id>~<tab>` — never a prefix; every other key byte-identical and in place; saved like a pick; a failed save
// answered as not saved. The member's own close (✕) is NOT changed by this: it still leaves the key (follow-up, integrator).
const NEIGHBOURS = {
  'N:w-chart-1': 'TSLA', 'N:w-chart-1~t2': 'MU',                       // the added chart and its tab: forgotten
  'N:w-chart-12': 'META', 'N:w-chart-12~t2': 'IBM',                    // a chart whose id STARTS with it: kept
  'N:w-chart-1x': 'COIN', 'N:x-w-chart-1': 'ORCL', 'N:w-chart-10~t1': 'SMCI',
}
const WITH_N = { widgets: [
  { id: 'c-left', type: 'chart', color: 'A', x: 0, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
  { id: 'w-chart-1', type: 'chart', color: 'N', x: 12, y: 0, w: 12, h: 20, opts: { tf: 'D' } },
], cols: 24 }
function mountTickers(layout = TWO, groups = { A: 'NVDA', B: 'AMD', ...NEIGHBOURS }) {
  prefStore.set({
    charts_workspace_layout: JSON.stringify(layout),
    charts_workspace_groups: JSON.stringify(groups),
    charts_active_template: JSON.stringify({ id: MAIN.id, name: MAIN.name, scope: MAIN.scope }),
  })
  return render(<MemoryRouter><ChartsWorkspace /></MemoryRouter>)
}
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))

test('forgetChartTickers: exactly N:<id> and N:<id>~<tab> go; every other key is byte-identical and in place; saved like a pick', async () => {
  mountTickers()
  await within(front()).findByTestId('chart-c-left')
  const before = hostSpy.widgetOps.groupSyms()
  const want = JSON.stringify(without(before, ['N:w-chart-1', 'N:w-chart-1~t2']))
  await act(async () => { hostSpy.widgetOps.forgetChartTickers(['w-chart-1']) })
  expect(JSON.stringify(hostSpy.widgetOps.groupSyms())).toBe(want)
  // saved through the ticker save (400 ms debounce): what is stored is exactly that map
  await act(async () => { await new Promise(r => setTimeout(r, 800)) })
  expect(prefStore.get().charts_workspace_groups).toBe(want)
  // nothing to forget: the map is not rewritten
  const same = hostSpy.widgetOps.groupSyms()
  await act(async () => { hostSpy.widgetOps.forgetChartTickers(['w-chart-99']) })
  expect(hostSpy.widgetOps.groupSyms()).toBe(same)
}, 45000)

// AUDIT-1 (12-05): TWO charts added in one turn are forgotten by ONE call — every id, never only the first or the last
test('forgetChartTickers with two ids: both charts\' N:<id> and N:<id>~<tab> go in one write; every other key byte-identical', async () => {
  mountTickers()
  await within(front()).findByTestId('chart-c-left')
  const before = hostSpy.widgetOps.groupSyms()
  const gone = ['N:w-chart-1', 'N:w-chart-1~t2', 'N:w-chart-12', 'N:w-chart-12~t2']
  for (const k of gone) expect(Object.keys(before), `SCENE: ${k} is there to forget`).toContain(k)
  const want = JSON.stringify(without(before, gone))
  await act(async () => { hostSpy.widgetOps.forgetChartTickers(['w-chart-1', 'w-chart-12']) })
  expect(JSON.stringify(hostSpy.widgetOps.groupSyms())).toBe(want)
  await act(async () => { await new Promise(r => setTimeout(r, 800)) })
  expect(prefStore.get().charts_workspace_groups).toBe(want)
}, 45000)

test('forgetChartTickers then the Agent\'s save: a failed ticker save is answered as NOT saved, never as saved', async () => {
  mountTickers()
  await within(front()).findByTestId('chart-c-left')
  await act(async () => { hostSpy.widgetOps.forgetChartTickers(['w-chart-1']) })
  const real = setPref.getMockImplementation()
  setPref.mockImplementation((k, v) => (k === 'charts_workspace_groups' ? Promise.resolve(false) : real(k, v)))
  try {
    let r
    await act(async () => { r = await hostSpy.widgetOps.persist({ settle: [] }) })
    expect(r).toMatchObject({ ok: false, reason: 'not-saved' })
  } finally { setPref.mockImplementation(real) }
}, 45000)

test('the member\'s own close (the ✕ path) is unchanged: it does not forget the closed chart\'s ticker', async () => {
  mountTickers(WITH_N, { A: 'NVDA', 'N:w-chart-1': 'TSLA' })
  await within(front()).findByTestId('chart-w-chart-1')
  await act(async () => { hostSpy.widgetOps.remove('w-chart-1') })
  await waitFor(() => expect(cell('w-chart-1')).toBeNull())
  expect(hostSpy.widgetOps.groupSyms()['N:w-chart-1']).toBe('TSLA')
}, 45000)

// AUDIT-2 12-04 (#3915 NO-GO, U5): the forget is the pending ticker save, like a pick, so every reader of the pending save
// (the pagehide / unmount flush, a board commit that drops it and puts it back when it fails, the wait ending) writes the
// FORGET's map, never the one before it. Each case first makes a pick pending (its map still holds N:w-chart-1), then
// forgets inside that save's wait: a stale pending save would write the pick's map and bring N:w-chart-1 back.
const FORGOTTEN = ['N:w-chart-1', 'N:w-chart-1~t2']
const groupMaps = () => setPref.mock.calls.filter(([k]) => k === 'charts_workspace_groups').map(([, v]) => JSON.parse(v))
async function pickThenForget() {
  await within(front()).findByTestId('chart-c-left')
  const want = { ...without(hostSpy.widgetOps.groupSyms(), FORGOTTEN), A: 'ZZZ' }
  setPref.mockClear()
  await act(async () => {
    hostSpy.setGroupSym('A', 'ZZZ')                                     // a pick, its save pending (400 ms out)
    hostSpy.widgetOps.forgetChartTickers(['w-chart-1'])                 // the Undo's forget, inside that wait
  })
  return want
}
function expectForgetMap(want, why) {
  const maps = groupMaps()
  expect(maps.length, `${why}: NON-VACUITY, the tickers were written`).toBeGreaterThan(0)
  for (const m of maps) for (const k of FORGOTTEN) expect(Object.keys(m), `${why}: no write brings ${k} back`).not.toContain(k)
  expect(JSON.stringify(maps.at(-1)), `${why}: the last write is the forget's map`).toBe(JSON.stringify(want))
}
const settle = (ms) => act(async () => { await new Promise(r => setTimeout(r, ms)) })

test('F1 forget, then the page goes away before the save is due: the forget\'s map is written, once', async () => {
  mountTickers()
  const want = await pickThenForget()
  await act(async () => { window.dispatchEvent(new Event('pagehide')) })
  expectForgetMap(want, 'pagehide')
  expect(groupMaps().length, 'written once').toBe(1)
  await settle(1200)
  expect(groupMaps().length, 'and not again when the wait ends').toBe(1)
}, 45000)

test('F2 forget, then the board unmounts before the save is due: the forget\'s map is written, once', async () => {
  const { unmount } = mountTickers()
  const want = await pickThenForget()
  await act(async () => { unmount() })
  expectForgetMap(want, 'unmount')
  expect(groupMaps().length, 'written once').toBe(1)
}, 45000)

test('F3 forget, then a board commit drops that save and FAILS: the save put back is the forget\'s map', async () => {
  mountTickers()
  await within(front()).findByTestId('chart-c-left')
  const newLayout = () => document.querySelector('[data-guide="workspace.newLayout"]')
  await act(async () => { document.querySelector('[data-guide="workspace.layoutsMenuBtn"]').click() })
  expect(newLayout(), 'SCENE: New layout is offered').toBeTruthy()
  docKnobs.docArmed = true
  docKnobs.commitFails = true
  try {
    const want = await pickThenForget()
    await act(async () => { newLayout().click() })                     // names the linked tickers: drops the pending save
    await settle(50)
    docKnobs.docArmed = false
    docKnobs.commitFails = false
    await settle(1200)
    expectForgetMap(want, 'failed commit')
  } finally { docKnobs.docArmed = false; docKnobs.commitFails = false }
}, 45000)

test('F4 forget, then the wait ends: one save, the forget\'s map; the pick\'s superseded save never lands', async () => {
  mountTickers()
  const want = await pickThenForget()
  await settle(1200)
  expectForgetMap(want, 'the wait')
  expect(groupMaps().length, 'one save').toBe(1)
}, 45000)
