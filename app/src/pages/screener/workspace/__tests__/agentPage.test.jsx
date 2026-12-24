// UCT Agent on the Screener's boards, on the real page: what it is handed, and what each change it makes does there.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const Chart = ({ color }) => <div data-testid={`chart-${color}`} data-sym={useWorkspace().groupSyms[color] || ''} />
  return { default: Chart }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../../Watchlists', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {}, prefetchListDeep: () => {} }))
vi.mock('../../../journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
const planner = vi.hoisted(() => ({ loads: 0 }))
vi.mock('../boardAgent', async original => { planner.loads += 1; return original() })
import ScreenerWorkspace from '../ScreenerWorkspace'
import AgentPanel from '../../../../agent/AgentPanel'
import { AgentContext } from '../../../../agent/agentApp'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { __resetCriteriaProbes } from '../../shell/criteriaApi'
import { installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { WORKSPACE_PREF } from '../boardModel'
import { NUMBERS, RESULTS } from '../widgetTypes'
import useAgentRoom from '../useAgentRoom'
import agentOnBoard from './agentOnBoard'
import { analyze } from './fakeAnalyze'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price, sector) => ({ ticker, company: `${ticker} Inc`, price, sector, rs_rank: 90, chg_pct_1d: 1, market_cap: price * 1e9 })
const LISTS = {
  [JSON.stringify(ONE.spec.filters)]: [row('NVDA', 100, 'Technology'), row('LLY', 90, 'Healthcare'), row('AMD', 80, 'Technology')],
  [JSON.stringify(TWO.spec.filters)]: [row('MU', 70, 'Technology'), row('PFE', 20, 'Healthcare')],
}
const found = spec => LISTS[JSON.stringify(spec.filters)] || []
const W = (id, type, x, y, w, h, opts) => ({ id, type, x, y, w, h, color: 'A', ...(opts ? { opts } : {}) })
const keep = s => ({ spec: s.spec, screen: { id: s.id, name: s.name, kind: 'starter', spec: s.spec } })
const LIST = W('w-r', RESULTS, 0, 0, 8, 20, keep(ONE)), CHART = W('w-c', 'chart', 8, 0, 16, 20)
const named = (id, name, ...widgets) => ({ id, name, preset: null, changed: true, widgets })
const stored = (...boards) => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards }) })
const Room = () => <p data-testid="room">{useAgentRoom()?.['--agent-room'] || 'none'}</p>
const PLAN = { kind: 'screen', name: 'Second list', notes: [], columns: [], rows: null, lists: [], rules: [], from_open: false, kept: false, spec: { ...TWO.spec, logic: null, rank: null } }

const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
let asked, can, answer
beforeEach(() => {
  answer = null
  __resetCountCache(); __resetCriteriaProbes(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  asked = []; can = true
  net.starters = PLAIN_STARTERS
  pin([ONE.id, TWO.id])
  installFetch()
  const plain = globalThis.fetch, ok = body => ({ ok: true, status: 200, json: async () => body })
  const listed = spec => ({ rows: found(spec), total: found(spec).length, page: 1 })
  globalThis.fetch = vi.fn(async (u, o) => {
    const url = String(u)
    if (url === '/api/screener/scan') return ok(listed(JSON.parse(o.body)))
    if (url === '/api/screener/scan/batch') return ok({ scans: JSON.parse(o.body).specs.map(listed) })
    if (url === '/api/screener/analyze') return ok({ answers: JSON.parse(o.body).asks.map(a => analyze(a, found)) })
    if (url === '/api/screener/compile') return can ? ok({ available: true }) : { ok: false, status: 404, json: async () => ({}) }
    if (url === '/api/screener/create') { asked.push(JSON.parse(o.body)); return ok(PLAN) }
    if (/^\/api\/agent\/turn(\/stream)?$/.test(url)) return new Response(JSON.stringify({ conversationId: 'c1', envelope: answer(JSON.parse(o.body).context), usage: {} }), { headers: { 'content-type': 'application/json' } })
    if (url.startsWith('/api/agent/')) return new Response(JSON.stringify({ conversationId: 'c1', conversations: [] }), { headers: { 'content-type': 'application/json' } })
    return plain(u, o)
  })
})
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

const open = async (agent, prefs = stored(named('b-1', 'Mine', LIST, CHART), named('b-2', 'Swing', W('w-9', RESULTS, 0, 0, 24, 20, keep(TWO)))), first = 'focus-row-NVDA') => {
  net.prefs = prefs
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <AgentContext.Provider value={agent.app}><ScreenerWorkspace /></AgentContext.Provider></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await screen.findByTestId(first)
}
const ready = agent => waitFor(() => expect(agent.reads()?.writable).toBe(true))
const widget = id => document.querySelector(`[data-widget-id="${id}"]`)
const drawn = () => [...document.querySelectorAll('[data-widget-id]')].map(w => w.dataset.widgetId)
const made = () => drawn().filter(id => !['w-r', 'w-c'].includes(id))
const listed = id => [...widget(id).querySelectorAll('[role="option"]')].map(r => r.dataset.testid.replace('focus-row-', ''))
const sym = () => screen.getByTestId('chart-A').dataset.sym
const saved = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); return prefPosts(WORKSPACE_PREF).at(-1) }
const boardMenu = () => screen.getByRole('button', { name: /^Layouts, / })
const undo = () => { fireEvent.click(boardMenu()); return screen.getByRole('button', { name: 'Undo the last change' }) }
const placing = () => document.querySelector('[data-guide="workspace.place"]')

describe('what the page hands over', () => {
  // (first: a part that was fetched stays)
  test.each([['closed', { open: false }], ['not theirs', { allowed: false, open: true }]])('nothing is fetched for it while it is %s', async (_, how) => {
    const agent = agentOnBoard(how)
    await open(agent)
    await settle(50)
    expect([agent.reads(), planner.loads]).toEqual([null, 0])
  })
  test('its boards, once the Agent is open, and what each list shows', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    expect(agent.reads()).toMatchObject({ name: 'Mine', boards: ['Mine', 'Swing'], phone: false, widgets: [{ n: 1, widget: 'Results', shows: ONE.name, inUse: true, place: 'left' }, { n: 2, widget: 'Chart', place: 'right' }] })
  })
})

describe('the panel beside the board', () => {
  const page = () => screen.getByTestId('screener-workspace'), root = document.documentElement
  test.each([['open', {}, '392px'], ['closed', { open: false }, ''], ['not theirs', { allowed: false }, '']])('%s: the room it is given', async (_, how, room) => {
    await open(agentOnBoard(how))
    expect(page().style.getPropertyValue('--agent-room')).toBe(room)
    expect(root).not.toHaveAttribute('data-agent-toggling')
  })
  test('the member\'s own width of it, and the widgets snap to their places instead of sliding there', async () => {
    localStorage.setItem('uct.agent.width', '480')
    const agent = agentOnBoard({ open: false }), tree = value => <MemoryRouter><AgentContext.Provider value={value}><Room /></AgentContext.Provider></MemoryRouter>
    const { rerender } = render(tree(agent.app))
    expect(screen.getByTestId('room')).toHaveTextContent('none')
    rerender(tree({ ...agent.app, open: true }))
    expect(screen.getByTestId('room')).toHaveTextContent('480px')
    expect(root).toHaveAttribute('data-agent-toggling')
    await settle(400)
    expect(root).not.toHaveAttribute('data-agent-toggling')
  })
})

describe('what it changes', () => {
  test('a widget it adds is drawn and saved, and one Undo takes it back', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    const res = await agent.adds('Numbers')
    expect(res.lines.join()).toContain('Added a Numbers widget')
    expect(made()).toHaveLength(1)
    expect((await saved()).boards[0].widgets.map(w => w.type)).toEqual([RESULTS, 'chart', NUMBERS])
    expect((await agent.undoes(res)).ok).toBe(true)
    expect(drawn()).toEqual(['w-r', 'w-c'])
  })
  test('the page\'s own Undo takes back all of one request at once', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    await agent.does(['addWidget', { widget: 'Numbers', screen: null, follow: null, tab_of: null }], ['addWidget', { widget: 'Breakdown', screen: null, follow: null, tab_of: null }], ['changeWidget', { widget: 2, change: 'remove', other: null }])
    expect(drawn()).toHaveLength(3)
    fireEvent.click(undo())
    expect(drawn()).toEqual(['w-r', 'w-c'])
  })
  test('a list it adds opens on the screen that was named, and is the one in use from then on', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    await agent.adds('Results', { screen: TWO.name })
    const [id] = made()
    await waitFor(() => expect(listed(id)).toEqual(['MU', 'PFE']))
    await waitFor(() => expect(agent.reads().widgets.find(w => w.inUse)).toMatchObject({ shows: TWO.name }))
    expect(listed('w-r')).toEqual(['NVDA', 'LLY', 'AMD'])
  })
  test('a list put into tabs keeps the stock that was selected in it', async () => {
    const agent = agentOnBoard()
    await open(agent, stored(named('b-1', 'Mine', { ...LIST, h: 10 }, CHART, W('w-n', NUMBERS, 0, 10, 8, 10))))
    await ready(agent)
    fireEvent.click(within(widget('w-r')).getByTestId('focus-row-AMD'))
    await waitFor(() => expect(sym()).toBe('AMD'))
    const n = agent.reads().widgets.find(w => w.widget === 'Numbers').n
    expect((await agent.changes(1, 'into tabs', n)).ok).toBe(true)
    await waitFor(() => expect(within(widget('w-n')).getByTestId('focus-row-AMD')).toHaveAttribute('aria-selected', 'true'))
    expect(sym()).toBe('AMD')
  })
  test('a board it opens is in front, and is not a step of its own to undo', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    const res = await agent.does(['openBoard', { board: 'swing', start: null }])
    expect(res.ok).toBe(true)
    await screen.findByTestId('focus-row-MU')
    expect(boardMenu()).toHaveAccessibleName('Layouts, Swing')
    expect(undo()).toBeDisabled()
    await agent.undoes(res)
    await screen.findByTestId('focus-row-NVDA')
  })
  test('a widget the member is about to place is let go of when the board changes under it', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    fireEvent.click(screen.getByRole('button', { name: 'Add widget' }))
    fireEvent.click(document.querySelector('[data-add-widget="screenDays"]'))
    await waitFor(() => expect(placing()).not.toBeNull())
    await agent.adds('Numbers')
    expect(placing()).toBeNull()
  })
})

describe('asked in the panel', () => {
  const ref = (context, key) => context[key][0].ref
  const model = (disposition, ...ops) => { answer = context => ({ disposition, reply: '', question: null, unsupported_category: null, ops: ops.map(([name, args, on = 'screenerBoard']) => ({ action: `screener.${name}`, target: ref(context, on), args })) }) }
  const panel = async (prefs, first) => {
    const agent = agentOnBoard()
    await open(agent, prefs, first)
    await ready(agent)
    render(<AgentPanel host={agent.host} surface="screener" onClose={() => {}} />)
    const box = screen.getByLabelText('Message UCT Agent'), quiet = () => waitFor(() => { expect(box).toBeEnabled(); expect(screen.queryByTestId('agent-typing')).toBeNull() }, { timeout: 8000 })
    return { said: () => screen.getByTestId('agent-transcript').textContent,
      say: async text => { await quiet(); fireEvent.change(box, { target: { value: text } }); fireEvent.keyDown(box, { key: 'Enter' }); await waitFor(() => expect(box).toHaveValue('')); await quiet() } }
  }
  const NEW = { screen: null, follow: null, tab_of: null }
  test('a proposal of something new is done as it was shown, once it is approved', async () => {
    const { say, said } = await panel()
    model('propose', ['openBoard', { board: 'Earnings', start: 'blank' }], ['addWidget', { ...NEW, widget: 'Results', screen: TWO.name }], ['addWidget', { ...NEW, widget: 'Chart' }])
    await say('make me a board for earnings')
    expect(boardMenu()).toHaveAccessibleName('Layouts, Mine')
    await say('do it')
    await waitFor(() => expect(boardMenu()).toHaveAccessibleName('Layouts, Earnings'), { timeout: 4000 })
    expect(said()).not.toMatch(/has changed since/)
    expect(made()).toHaveLength(2)
    await screen.findByTestId('focus-row-MU')
    await say('undo')
    await waitFor(() => expect(boardMenu()).toHaveAccessibleName('Layouts, Mine'))
    expect(drawn()).toEqual(['w-r', 'w-c'])
  })
  test('another board and a screen on its list: the screen goes to that list, and one Undo takes back both', async () => {
    const { say, said } = await panel()
    model('apply', ['openBoard', { board: 'Swing', start: null }], ['openSaved', { screen: ONE.name, choose: null }, 'screenerPage'])
    await say(`open my swing board and put ${ONE.name} on it`)
    await waitFor(() => expect(listed('w-9')).toEqual(['NVDA', 'LLY', 'AMD']), { timeout: 4000 })
    expect(said()).not.toMatch(/didn’t do/)
    await say('undo')
    await waitFor(() => expect(boardMenu()).toHaveAccessibleName('Layouts, Mine'), { timeout: 4000 })
    await waitFor(() => expect(listed('w-r')).toEqual(['NVDA', 'LLY', 'AMD']))
    fireEvent.click(within(screen.getByRole('tablist', { name: 'Boards' })).getByRole('tab', { name: /^Swing/ }))
    await waitFor(() => expect(listed('w-9')).toEqual(['MU', 'PFE']), { timeout: 4000 })
  })
  test('Create opens once the board is done, wherever the plan had it; Undo takes the board back', async () => {
    const { say, said } = await panel()
    model('apply', ['openBoard', { board: 'Earnings', start: 'blank' }], ['create', { words: 'stocks near their highs' }], ['addWidget', { ...NEW, widget: 'Chart', follow: 1 }])
    await say('a board called earnings with stocks near their highs and a chart')
    await waitFor(() => expect(boardMenu()).toHaveAccessibleName('Layouts, Earnings'), { timeout: 4000 })
    await screen.findByRole('region', { name: 'The plan' })
    expect(asked.map(a => a.text)).toEqual(['stocks near their highs'])
    expect(made()).toHaveLength(1)
    expect(said()).not.toMatch(/didn’t|not this part/)
    await say('undo')
    await waitFor(() => expect(boardMenu()).toHaveAccessibleName('Layouts, Mine'), { timeout: 4000 })
  })
  test('a screen for the board that is opened first is not refused for want of a list on this one', async () => {
    const { say, said } = await panel({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-2', settings: {}, boards: [named('b-1', 'Mine', LIST, CHART), named('b-2', 'Only a chart', CHART)] }) }, 'chart-A')
    model('apply', ['openSaved', { screen: TWO.name, choose: null }, 'screenerPage'])
    await say(`put ${TWO.name} on my list`)
    expect(said()).toMatch(/There is no list on this board to open a screen in/)
    model('apply', ['openBoard', { board: 'Mine', start: null }], ['openSaved', { screen: TWO.name, choose: null }, 'screenerPage'])
    await say(`open Mine and put ${TWO.name} on it`)
    await waitFor(() => expect(listed('w-r')).toEqual(['MU', 'PFE']), { timeout: 4000 })
  })
})

describe('Create', () => {
  test('is opened with the words already read; a second request is read anew', async () => {
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    await waitFor(() => expect(agent.reads().canCreate).toBe(true))
    const res = await agent.does(['create', { words: 'stocks near their highs' }])
    expect(res.lines.join()).toMatch(/Create/)
    const plan = await screen.findByRole('region', { name: 'The plan' })
    expect(within(plan).getByRole('textbox', { name: 'Name' })).toHaveValue('Second list')
    expect(asked.map(a => a.text)).toEqual(['stocks near their highs'])
    expect(drawn(), 'nothing on the board until it is accepted').toEqual(['w-r', 'w-c'])
    await agent.does(['create', { words: 'cheap banks' }])
    await waitFor(() => expect(asked.map(a => a.text)).toEqual(['stocks near their highs', 'cheap banks']))
  })
  test('is refused in words where it is switched off', async () => {
    can = false
    const agent = agentOnBoard()
    await open(agent)
    await ready(agent)
    await settle(50)
    expect((await agent.does(['create', { words: 'cheap banks' }])).refused).toMatch(/not available on your account/)
    expect(asked).toEqual([])
  })
})
