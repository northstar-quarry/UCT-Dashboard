// The Create box on the board: a sentence becomes a plan, and nothing on the board changes until the member says so.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
vi.mock('../../../charts/widgets/ChartWidget', async () => {
  const { useWorkspace } = await import('../../../charts/WorkspaceContext')
  const Chart = ({ color }) => <div data-testid="a-chart" data-sym={useWorkspace().groupSyms[color] || ''} />
  return { default: Chart }
})
vi.mock('../../../../components/StockChart', () => ({ default: () => null }))
vi.mock('../../shell/ScannerShell', () => ({ default: () => null }))
vi.mock('../../../../hooks/useRealtimePrices', () => ({ default: () => ({ prices: {} }) }))
vi.mock('../../../../hooks/useNeighborWarm', () => ({ useNeighborWarm: () => {} }))
vi.mock('../../../../utils/prefetchBars', () => ({ prefetchGridWarm: () => {}, prefetchBars: () => {}, prefetchBarsToIDB: () => {}, warmMemFromIDB: () => {}, prewarmVisibleList: () => {} }))
vi.mock('../../../../components/chart/builder/BuilderSheet', () => ({
  default: ({ initialDescription, onSaved }) => <button onClick={() => onSaved({ def_id: 'd-1' })}>save formula: {initialDescription}</button> }))
import ScreenerWorkspace from '../ScreenerWorkspace'
import { AuthContext } from '../../../../context/AuthContext'
import { __resetRevisionStateForTests } from '../../../../hooks/usePreferences'
import { __resetCountCache } from '../../focus/useLazyCounts'
import { META, installFetch, net, pin, prefPosts, resetNet } from '../../focus/__tests__/rsHarness'
import { PLAIN_STARTERS } from '../../focus/__tests__/rsScreensFixture'
import { line } from '../../focus/__tests__/line'
import { WORKSPACE_PREF } from '../boardModel'
import { CONTRACTS, RESULTS } from '../widgetTypes'
import { SCREENER_BOARD_CHUNKS, preloadLazyChunks } from '../../../../testing/lazyChunks'

preloadLazyChunks(...SCREENER_BOARD_CHUNKS)

const [ONE, TWO] = PLAIN_STARTERS
const row = (ticker, price) => ({ ticker, company: `${ticker} Inc`, price, chg_pct_1d: 1.5, rs_rank: 90 })
// The board has room under the list: one more widget lands without anything giving way.
const LIST = { id: 'w-r', type: RESULTS, x: 0, y: 0, w: 10, h: 8, color: 'A', opts: { spec: ONE.spec, screen: { id: ONE.id, name: ONE.name, kind: 'starter', spec: ONE.spec } } }
const CHART = { id: 'w-c', type: 'chart', x: 10, y: 0, w: 14, h: 20, color: 'A' }
const board = widgets => ({ [WORKSPACE_PREF]: JSON.stringify({ v: 1, boardId: 'b-1', settings: {}, boards: [{ id: 'b-1', name: 'Mine', preset: null, changed: true, widgets }] }) })
const PLAN = { kind: 'screen', name: 'Cheap leaders', notes: ['Read cheap as under $50.'], columns: ['short_ratio'], rows: null, lists: [], rules: [], from_open: false, kept: false,
  spec: { filters: [{ key: 'price', op: 'lte', max: 50 }, { key: 'rs_rank', op: 'gte', min: 80 }], logic: null, sort: { key: 'rs_rank', dir: 'desc' }, rank: null } }
const box = { clientWidth: 1200, clientHeight: 800 }
const real = Object.fromEntries(Object.keys(box).map(k => [k, Object.getOwnPropertyDescriptor(Element.prototype, k)]))
let sent, answer, shut, ruled, rules
beforeEach(() => {
  __resetCountCache(); __resetRevisionStateForTests(); localStorage.clear(); sessionStorage.clear(); resetNet()
  window.history.replaceState(null, '', '/screener')
  for (const [k, value] of Object.entries(box)) Object.defineProperty(Element.prototype, k, { configurable: true, get: () => value })
  net.starters = PLAIN_STARTERS
  net.prefs = board([LIST, CHART])
  net.scan = body => (body.filters.some(f => f.max === 50) ? [row('F', 12), row('T', 20)] : [row('NVDA', 100), row('AMD', 90)])
  pin([ONE.id, TWO.id])
  installFetch()
  sent = []; answer = PLAN; shut = false; ruled = []; rules = {}
  const plain = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, o) => {
    if (String(u) === '/api/screener/compile') return shut ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ available: true }) }
    if (String(u) === '/api/screener/count/batch') return { ok: true, status: 200, json: async () => ({ counts: JSON.parse(o.body).specs.map(sp => ({ count: net.count ? net.count(sp) : 2 })) }) }
    if (String(u).startsWith('/api/screener/rules/')) { const what = String(u).split('/').at(-1), body = JSON.parse(o.body); ruled.push([what, body]); return { ok: true, status: 200, json: async () => ({ rules: rules[what](body) }) } }
    if (String(u).startsWith('/api/options-screener/')) return { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => ({ status: 'ok', session: '2026-12-24', rows: [], ranked: [], matched: 0, source: 'log' }) }
    if (String(u) === '/api/screener/days') return { ok: true, status: 200, json: async () => ({ days: [], left: 0 }) }
    if (String(u) !== '/api/screener/create') return plain(u, o)
    sent.push(JSON.parse(o.body))
    const a = typeof answer === 'function' ? await answer(o.signal) : answer
    return a.status ? { ok: false, status: a.status, json: async () => ({ detail: a.detail }) } : { ok: true, status: 200, json: async () => a }
  })
})
// A change waits half a second before it is saved; the page must still be there when it is.
const settle = ms => act(() => new Promise(r => setTimeout(r, ms)))
afterEach(async () => { await settle(550); for (const [k, d] of Object.entries(real)) if (d) Object.defineProperty(Element.prototype, k, d) })

let withOptions = false
const open = async () => {
  render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' }, optionsScreenerEnabled: withOptions }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
  await screen.findByTestId('a-chart')
}
const panel = () => screen.findByRole('dialog', { name: 'Create' })
const say = async words => {
  const p = within(await panel())
  fireEvent.change(p.getByRole('textbox', { name: 'What do you want to see?' }), { target: { value: words } })
  fireEvent.keyDown(p.getByRole('textbox', { name: 'What do you want to see?' }), { key: 'Enter' })
}
const start = async words => { await open(); fireEvent.click(await screen.findByRole('button', { name: 'Create' })); await say(words); return within(await screen.findByRole('region', { name: 'The plan' })) }
const lists = () => [...document.querySelectorAll('[data-widget-id]')].filter(el => el.querySelector('[data-testid^="focus-row-"]'))
const kept = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); await settle(600); return prefPosts(WORKSPACE_PREF).at(-1).boards[0].widgets }

const made = widgets => widgets.find(w => w.type === RESULTS && w.id !== 'w-r')

describe('a sentence', () => {
  test('is shown as a plan: how it was read, what it finds, and nothing on the board changes', async () => {
    const plan = await start('cheap leaders')
    expect(await plan.findByText('2')).toBeInTheDocument()
    expect(within(plan.getByRole('list', { name: 'The first of them' })).getAllByRole('listitem').map(li => li.textContent)).toEqual(['F +1.5%', 'T +1.5%'])
    expect(plan.getByText('Read cheap as under $50.')).toBeInTheDocument()
    expect(plan.getAllByRole('checkbox').map(c => c.checked)).toEqual([true, true, true, false]) // two rules, the order; the table is offered
    expect(sent[0]).toMatchObject({ text: 'cheap leaders', screen: { name: ONE.name, filters: ONE.spec.filters } })
    expect(sent[0].widgets.map(w => w.type)).toEqual(expect.arrayContaining([RESULTS, 'chart']))
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('carries the receipt of its count: how many stocks could not be checked, one press away', async () => {
    net.scan = () => ({ rows: [row('F', 12)], total: 1, coverage: { evaluated: 5277, answered: 4932, dropped: 65, not_computable: 280 } })
    const plan = await start('cheap leaders')
    fireEvent.click(await plan.findByRole('button', { name: /latest close/ }))
    expect(await screen.findByRole('region', { name: 'About this data' })).toHaveTextContent(/280\s*not computable/)
  })
  test('opens as a new list, under the name the member gave it, without the part they took out', async () => {
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('checkbox', { name: /^RS Rank/ }))
    fireEvent.change(plan.getByRole('textbox', { name: 'Name' }), { target: { value: 'Under fifty' } })
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    await waitFor(() => expect(lists()).toHaveLength(2))
    expect(screen.queryByRole('dialog', { name: 'Create' })).toBeNull()
    await settle(100) // the member's screens have answered: a screen that is not one of them keeps its name
    expect(within(lists().find(el => el.dataset.widgetId !== 'w-r')).getByText('Under fifty')).toBeInTheDocument()
    const made = (await kept()).filter(w => w.type === RESULTS).find(w => w.id !== 'w-r')
    expect(made.opts.spec.filters).toEqual([PLAN.spec.filters[0]])
    expect(made.opts.screen).toMatchObject({ name: 'Under fifty', kind: 'made' })
    expect(made.opts.rows).not.toBe('table')
  })
  describe('about a screen that keeps its best few', () => {
    const BEST = { id: 'starter_best', name: 'Best fifty', spec: { filters: [{ key: 'price', op: 'gte', min: 5 }], rank: { criteria: [{ key: 'rs_rank', weight: 1 }], top_n: 50 } } }
    const TECH = { key: 'sector', op: 'in', values: ['Technology'] }, LOW = { key: 'price', op: 'lte', max: 80 }
    const optsOf = async id => (await kept()).find(w => (id ? w.id === id : w.type === RESULTS && w.id !== 'w-r')).opts
    beforeEach(() => {
      net.starters = [...PLAIN_STARTERS, BEST]
      net.scan = body => (!body.rank ? [row('NVDA', 100), row('AMD', 90)] : body.only ? { rows: [row('MU', 70)], total: 1, whole: 2 } : [row('LLY', 900), row('MU', 70)])
      answer = { ...PLAN, name: 'Best tech', notes: [], columns: [], screens: [BEST.name], spec: { filters: [TECH], logic: null, sort: null, rank: null } }
    })
    test('"but only tech" picks from those few, stays with the new list, and can be lifted there', async () => {
      const plan = await start('best fifty, but only tech')
      expect(await plan.findByText('1')).toBeInTheDocument()
      expect(plan.getByRole('checkbox', { name: /^Of those, only sector: Technology$/i })).toBeChecked()
      fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
      await waitFor(() => expect(lists()).toHaveLength(2))
      const made = lists().find(el => el.dataset.widgetId !== 'w-r')
      expect(await within(made).findByRole('group', { name: 'Only part of the list is shown' })).toHaveTextContent(/sector: Technology/i)
      expect(await optsOf()).toMatchObject({ screen: { id: BEST.id }, spec: BEST.spec, part: { filters: [TECH] } })
      fireEvent.click(within(made).getByRole('button', { name: 'Show all' }))
      expect(await within(made).findByTestId('focus-row-LLY')).toBeInTheDocument()
      expect(await optsOf()).not.toHaveProperty('part')
    })
    test('the same said about the open list, and once more about the plan', async () => {
      net.prefs = board([{ ...LIST, opts: { spec: BEST.spec, screen: { ...BEST, kind: 'starter' } } }, CHART])
      answer = { ...answer, screens: [], from_open: true, spec: { ...BEST.spec, logic: null, sort: null, filters: [TECH, ...BEST.spec.filters] } }
      await start('now only tech')
      answer = { ...answer, spec: { ...BEST.spec, logic: null, sort: null, filters: [...BEST.spec.filters, LOW] } }
      await say('and under $80')
      const plan = within(await screen.findByRole('region', { name: 'The plan' }))
      await waitFor(() => expect(plan.getAllByRole('checkbox', { name: /^Of those, only / })).toHaveLength(2))
      fireEvent.click(plan.getByRole('button', { name: `Show only these in ${BEST.name}` }))
      await waitFor(() => expect(screen.getByRole('group', { name: 'Only part of the list is shown' })).toHaveTextContent('1 of 2'))
      expect(await optsOf('w-r')).toMatchObject({ screen: { id: BEST.id }, spec: BEST.spec, part: { filters: [TECH, LOW] } })
    })
    test('"but only tech" of the list in use, while it is on a past day, is of today: a past day is shown whole', async () => {
      net.prefs = board([{ ...LIST, opts: { spec: BEST.spec, screen: { ...BEST, kind: 'starter' }, asOf: '2026-12-01' } }, CHART])
      answer = { ...answer, screens: [], from_open: true, spec: { ...BEST.spec, logic: null, sort: null, filters: [TECH, ...BEST.spec.filters] } }
      const plan = await start('only the tech ones')
      fireEvent.click(await plan.findByRole('button', { name: `Show only these in ${BEST.name}` }))
      const opts = await optsOf('w-r')
      expect(opts.part).toMatchObject({ filters: [TECH] })
      expect(opts.asOf).toBeUndefined()
    })
  })
  test('that asked for numbers opens as a table of them', async () => {
    answer = { ...PLAN, rows: 'table' }
    const plan = await start('cheap leaders with short interest')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    const made = (await kept()).filter(w => w.type === RESULTS).find(w => w.id !== 'w-r')
    expect([made.opts.rows, made.opts.cols]).toEqual(['table', ['short_ratio']])
  })
  test('asked for as charts opens as charts, unless that is taken out', async () => {
    answer = { ...PLAN, columns: [], rows: 'charts' }
    const plan = await start('cheap leaders as charts')
    fireEvent.click(plan.getByRole('checkbox', { name: 'As charts, a small one for each stock' }))
    fireEvent.click(plan.getByRole('checkbox', { name: 'As charts, a small one for each stock' }))
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(made(await kept()).opts.rows).toBe('charts')
  })
  test('charts taken out of it open as the list a new one is', async () => {
    answer = { ...PLAN, columns: [], rows: 'charts' }
    const plan = await start('cheap leaders as charts')
    fireEvent.click(plan.getByRole('checkbox', { name: 'As charts, a small one for each stock' }))
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(made(await kept()).opts.rows).toBe('line')
  })
  test('of a past day says what that day is, counts nothing of today, and opens on it', async () => {
    answer = { ...PLAN, columns: [], day: '2026-12-01' }
    const plan = await start('cheap leaders on December 1')
    expect(plan.getByText('The list of Tue, Dec 1, 2026 is looked up when it opens.')).toBeInTheDocument()
    expect(plan.getByRole('checkbox', { name: 'As it was on Dec 1, 2026' })).toBeChecked()
    expect(plan.queryByRole('list', { name: 'The first of them' })).toBeNull()
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(made(await kept()).opts.asOf).toBe('2026-12-01')
  })
  test('the day taken out of it is today', async () => {
    answer = { ...PLAN, columns: [], day: '2026-12-01' }
    const plan = await start('cheap leaders on December 1')
    fireEvent.click(plan.getByRole('checkbox', { name: 'As it was on Dec 1, 2026' }))
    expect(await plan.findByRole('list', { name: 'The first of them' })).toBeInTheDocument()
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(made(await kept()).opts).not.toHaveProperty('asOf')
  })
  test('on show can be shown another way: it stays that plan, without the part taken out, under the name it was given', async () => {
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('checkbox', { name: /^RS Rank/ }))
    fireEvent.change(plan.getByRole('textbox', { name: 'Name' }), { target: { value: 'Under fifty' } })
    answer = { kind: 'columns', name: '', notes: [], columns: [], rows: 'charts', day: '2026-12-01' }
    await say('as charts, as it was on December 1')
    expect(await plan.findByRole('checkbox', { name: 'As charts, a small one for each stock' })).toBeChecked()
    expect(plan.getByText(/A past day is the whole screen, in a list of its own. The charts are there when you go back to today./)).toBeInTheDocument()
    expect(plan.queryByRole('checkbox', { name: /^RS Rank/ })).toBeNull()
    answer = { ...PLAN, name: 'Cheap leaders', from_open: true, columns: [] } // a rule changed after that: shown the same way
    await say('under $50 only')
    await waitFor(() => expect(plan.getByText(/under \$50 only/)).toBeInTheDocument())
    expect(plan.getByRole('checkbox', { name: 'As charts, a small one for each stock' })).toBeChecked()
    expect(plan.getByRole('checkbox', { name: 'As it was on Dec 1, 2026' })).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Back to the plan before' }))
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(made(await kept()).opts).toMatchObject({ rows: 'charts', asOf: '2026-12-01', screen: { name: 'Under fifty' }, spec: { filters: [PLAN.spec.filters[0]] } })
  })
  test('on a full board shows first where it goes and what gives way', async () => {
    net.prefs = board([{ ...LIST, h: 20 }, CHART])
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Place' }))
    await waitFor(() => expect(lists()).toHaveLength(2))
    expect((await kept()).filter(w => w.type === RESULTS)).toHaveLength(2)
  })
  test('can go into the list in use instead', async () => {
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('button', { name: `Open in place of ${ONE.name}` }))
    expect(await screen.findByTestId('focus-row-F')).toBeInTheDocument()
    expect(lists()).toHaveLength(1)
    expect((await kept()).find(w => w.id === 'w-r').opts.screen.name).toBe('Cheap leaders')
  })
  test('put in a list that searches a watchlist, searches what the plan counted: the whole market', async () => {
    net.prefs = board([{ ...LIST, opts: { spec: { ...ONE.spec, filters: [...ONE.spec.filters, { key: 'list', op: 'in', value: 'wl:7', label: 'Mine' }] }, screen: LIST.opts.screen } }, CHART])
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('button', { name: `Open in place of ${ONE.name}` }))
    await screen.findByTestId('focus-row-F')
    expect((await kept()).find(w => w.id === 'w-r').opts.spec.filters.map(f => f.key)).toEqual(['price', 'rs_rank'])
  })
  test('a list just made is the one the next sentence is about', async () => {
    const plan = await start('cheap leaders')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    await waitFor(() => expect(lists()).toHaveLength(2))
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(await screen.findByText('You can also change Cheap leaders: "now only tech".')).toBeInTheDocument()
  })
  test('about the open list changes that list, which keeps its name', async () => {
    answer = { ...PLAN, from_open: true, columns: [] }
    const plan = await start('only under $50')
    expect(plan.queryByRole('textbox', { name: 'Name' })).toBeNull()
    fireEvent.click(plan.getByRole('button', { name: `Change ${ONE.name}` }))
    await screen.findByTestId('focus-row-F')
    const { opts } = (await kept()).find(w => w.id === 'w-r')
    expect([opts.screen.id, opts.spec.filters]).toEqual([ONE.id, PLAN.spec.filters])
  })
})

describe('changing a plan', () => {
  test('the next sentence is about the plan, and Back returns to the one before', async () => {
    let plan = await start('cheap leaders')
    answer = { ...PLAN, name: 'Cheaper leaders', from_open: true, columns: [], spec: { ...PLAN.spec, filters: [{ key: 'price', op: 'lte', max: 20 }] } }
    await say('under $20')
    expect(await screen.findByDisplayValue('Cheaper leaders')).toBeInTheDocument()
    expect(sent[1].screen).toMatchObject({ name: 'Cheap leaders', filters: PLAN.spec.filters, columns: ['short_ratio'] })
    plan = within(screen.getByRole('region', { name: 'The plan' }))
    expect(plan.getByRole('button', { name: 'Open as a new list' })).toBeInTheDocument() // still new: it never was the open list
    expect(plan.getByRole('checkbox', { name: /^As a table:/ })).toBeInTheDocument() // and its columns are still there
    fireEvent.click(screen.getByRole('button', { name: 'Back to the plan before' }))
    expect(await screen.findByDisplayValue('Cheap leaders')).toBeInTheDocument()
  })
  test('the count and stocks of the plan before never stand under the new one', async () => {
    const plan = await start('cheap leaders')
    expect(await plan.findByText('F')).toBeInTheDocument()
    let let_go
    const quick = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => { if (String(u) === '/api/screener/scan' && String(o.body).includes('"max":20')) await new Promise(r => { let_go = r }); return quick(u, o) })
    answer = { ...PLAN, name: 'Cheaper leaders', spec: { ...PLAN.spec, filters: [{ key: 'price', op: 'lte', max: 20 }] } }
    await say('under $20')
    expect(await screen.findByDisplayValue('Cheaper leaders')).toBeInTheDocument()
    const now = within(screen.getByRole('region', { name: 'The plan' }))
    expect(now.getByText('Counting the stocks it finds')).toBeInTheDocument()
    expect(now.queryByText('F')).toBeNull()
    await waitFor(() => expect(let_go).toBeTypeOf('function'))
    let_go()
    expect(await now.findByText('NVDA')).toBeInTheDocument()
  })
  test('closing the panel keeps the plan', async () => {
    await start('cheap leaders')
    fireEvent.keyDown(await panel(), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Create' })).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    expect(await screen.findByDisplayValue('Cheap leaders')).toBeInTheDocument()
  })
  test('a plan that finds nothing because the data is not there yet says so', async () => {
    net.meta = { ...META, filters: [...META.filters, { key: 'rvol_live', label: 'Rel Volume (by now)', type: 'range', live_only: true, presets: [] }] }
    net.scan = body => (body.filters.some(f => f.key === 'rvol_live') ? [] : [row('NVDA', 100)])
    net.count = () => 0
    answer = { ...PLAN, spec: { ...PLAN.spec, filters: [{ key: 'rvol_live', op: 'gte', min: 2 }] } }
    const said = []
    const eye = new MutationObserver(() => { const t = document.querySelector('section[aria-label="The plan"] [role="status"]')?.textContent; if (t && said.at(-1) !== t) said.push(t) })
    eye.observe(document.body, { subtree: true, childList: true, characterData: true })
    const plan = await start('big volume')
    expect(await plan.findByText(/fills in from the live tape during the session, from 9:45 ET/)).toBeInTheDocument()
    eye.disconnect()
    expect(said.some(t => t.startsWith('No stock passes'))).toBe(false) // never blamed on the rules first
  })
  test('with every part taken out there is nothing to open', async () => {
    const plan = await start('cheap leaders')
    for (const c of plan.getAllByRole('checkbox').slice(0, 3)) fireEvent.click(c)
    expect(await plan.findByText('Keep at least one part.')).toBeInTheDocument()
    expect(plan.queryByRole('button', { name: 'Open as a new list' })).toBeNull()
  })
})

describe('the other kinds of answer', () => {
  test('columns are added beside the ones the list shows', async () => {
    answer = { kind: 'columns', name: '', notes: [], columns: ['short_ratio', 'days_to_earnings'], rows: 'table' }
    const plan = await start('show short interest too')
    fireEvent.click(plan.getByRole('button', { name: `Show them in ${ONE.name}` }))
    const { opts } = (await kept()).find(w => w.id === 'w-r')
    expect(opts.rows).toBe('table')
    expect(opts.cols.slice(0, 3)).toEqual(['short_ratio', 'days_to_earnings', 'price']) // in front, so a narrow list shows them
    expect(opts.cols.length).toBeGreaterThan(4)
  })
  test('columns are said by their plain names, never the short ones a table heads them with', async () => {
    answer = { kind: 'columns', name: '', notes: [], columns: ['rs_rank', 'vol_ratio'], rows: 'table' }
    const plan = await start('show strength and volume')
    expect(plan.getByText('Columns to show').closest('p')).toHaveTextContent('Columns to show RS rank, Volume vs avg')
    // The next sentence is not about this answer, so the box does not say "change it".
    const words = screen.getByRole('textbox', { name: 'What do you want to see?' })
    expect(words.placeholder).not.toMatch(/Change it/)
    expect(screen.getByRole('button', { name: 'Show the plan' })).toBeInTheDocument()
    answer = { ...PLAN, columns: ['rs_rank', 'vol_ratio'] }
    await say('cheap leaders')
    expect(await screen.findByText('As a table: RS rank, Volume vs avg')).toBeInTheDocument()
    expect(words.placeholder).toMatch(/Change it/)
    expect(screen.getByRole('button', { name: 'Change the plan' })).toBeInTheDocument()
  })
  test('the list in use is shown as charts, on a past day, and as a plain list again', async () => {
    answer = { kind: 'columns', name: '', notes: [], columns: [], rows: 'charts', day: '2026-12-01' }
    const plan = await start('as charts, on December 1')
    expect(plan.getByText(line('As charts, a small one for each stock · As it was on Dec 1, 2026'))).toBeInTheDocument()
    expect(plan.getByText('A past day is the whole screen, in a list of its own. The charts are there when you go back to today.')).toBeInTheDocument()
    fireEvent.click(plan.getByRole('button', { name: `Change ${ONE.name}` }))
    expect((await kept()).find(w => w.id === 'w-r').opts).toMatchObject({ rows: 'charts', asOf: '2026-12-01', screen: { id: ONE.id } })
    answer = { kind: 'columns', name: '', notes: [], columns: [], rows: 'list', day: null }
    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await say('a plain list again')
    fireEvent.click(await screen.findByRole('button', { name: `Change ${ONE.name}` }))
    const { opts } = (await kept()).find(w => w.id === 'w-r')
    expect(opts.rows).toBe('line')
    expect(opts.asOf).toBe('2026-12-01') // nothing was said about the day
  })
  test('a past day by itself changes the day and nothing about how the list is drawn', async () => {
    answer = { kind: 'columns', name: '', notes: [], columns: [], rows: null, day: '2026-12-01' }
    const plan = await start('what was on it on December 1')
    fireEvent.click(plan.getByRole('button', { name: `Change ${ONE.name}` }))
    const { opts } = (await kept()).find(w => w.id === 'w-r')
    expect([opts.asOf, opts.rows, opts.cols]).toEqual(['2026-12-01', undefined, undefined])
  })
  test('columns and charts asked for together are both kept: charts now, the columns in the table', async () => {
    answer = { kind: 'columns', name: '', notes: [], columns: ['short_ratio'], rows: 'charts', day: null }
    const plan = await start('as charts, and add days to cover')
    fireEvent.click(plan.getByRole('button', { name: `Change ${ONE.name}` }))
    const { opts } = (await kept()).find(w => w.id === 'w-r')
    expect([opts.rows, opts.cols[0]]).toEqual(['charts', 'short_ratio'])
  })
  test('how many a screen found each day comes with the days and the question that was asked', async () => {
    answer = { kind: 'widget', name: '', notes: [], columns: [], rows: null, day: null, widget: 'screenDays', fields: [], measures: [], screens: [TWO.name], past_days: 126, changes: true }
    const plan = await start('which names were new on it each day for six months')
    expect(plan.getByText('Matches by day').closest('p')).toHaveTextContent(`The stocks new and gone each day, 6 months back · ${TWO.name}`)
    fireEvent.click(plan.getByRole('button', { name: 'Add Matches by day' }))
    expect((await kept()).find(w => w.type === 'screenDays').opts).toEqual({ look: 126, show: 'moves', of: { id: TWO.id, name: TWO.name, kind: 'starter', spec: TWO.spec } })
  })
  test('a widget is added', async () => {
    answer = { kind: 'widget', name: '', notes: [], columns: [], rows: null, widget: 'screenScreens', fields: [], spec: null }
    const plan = await start('add my screens')
    fireEvent.click(plan.getByRole('button', { name: /^Add / }))
    expect((await kept()).map(w => w.type)).toContain('screenScreens')
  })
  test('a widget comes set to what was asked, about the screen that was named', async () => {
    net.meta = { ...META, filters: [...META.filters, { key: 'sector', column: 'sector', label: 'Sector', category: 'technical', type: 'enum', presets: [] }] }
    answer = { kind: 'widget', name: '', notes: [], columns: [], rows: null, widget: 'screenGroups', fields: ['sector'], measures: [{ stat: 'median', field: 'rs_rank' }], screens: [TWO.name] }
    const plan = await start('median RS by sector')
    expect(sent[0].screens).toEqual(expect.arrayContaining([ONE.name, TWO.name]))
    expect(plan.getByText(/Median RS rank by sector/).closest('p')).toHaveTextContent(`Breakdown Median RS rank by sector · ${TWO.name}`)
    expect(await plan.findByText('2')).toBeInTheDocument() // how many stocks that is, before it is added
    fireEvent.click(plan.getByRole('button', { name: 'Add Breakdown' }))
    expect((await kept()).find(w => w.type === 'screenGroups').opts).toEqual({ by: 'sector', stat: 'median', field: 'rs_rank', of: { id: TWO.id, name: TWO.name, kind: 'starter', spec: TWO.spec } })
  })
  test('one about the list in use follows that list', async () => {
    answer = { kind: 'widget', name: '', notes: [], columns: [], rows: null, widget: 'screenSpread', fields: ['price'], measures: [], screens: [ONE.name] }
    const plan = await start('spread of price')
    fireEvent.click(plan.getByRole('button', { name: /^Add / }))
    expect((await kept()).find(w => w.type === 'screenSpread').opts).toEqual({ field: 'price' })
  })
  test('a screen named with something added is that screen with the rule added', async () => {
    answer = { ...PLAN, name: 'Cheap ones', columns: [], notes: [], screens: [TWO.name], spec: { filters: [{ key: 'price', op: 'lte', max: 50 }], logic: null, sort: null, rank: null } }
    const plan = await start('the cheap ones of it')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    const made = (await kept()).find(w => w.type === RESULTS && w.id !== 'w-r').opts
    expect(made.spec.filters).toEqual([...TWO.spec.filters.filter(f => f.key !== 'price'), { key: 'price', op: 'lte', max: 50 }])
    expect([made.screen.kind, made.screen.name]).toEqual(['made', 'Cheap ones'])
  })
  test('a screen named by itself is opened as itself', async () => {
    answer = { ...PLAN, name: 'whatever', columns: [], notes: [], screens: [TWO.name], spec: { filters: [], logic: null, sort: null, rank: null } }
    const plan = await start('open it')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect((await kept()).find(w => w.type === RESULTS && w.id !== 'w-r').opts.screen).toMatchObject({ id: TWO.id, name: TWO.name, kind: 'starter' })
  })
  test('parts that cannot run together say so', async () => {
    const was = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u) === '/api/screener/scan' && o.body.includes('"max":50') ? { ok: false, status: 400, json: async () => ({ detail: 'nested too deep' }) } : was(u, o)))
    const plan = await start('cheap leaders')
    expect(await plan.findByText('The Screener cannot run all of this together. Take a part out.')).toBeInTheDocument()
    expect(plan.queryByRole('button', { name: 'Try again' })).toBeNull() // asked again it would be refused again
  })
  test('a plan that could not be counted just now can be counted again', async () => {
    const was = globalThis.fetch
    let down = true
    globalThis.fetch = vi.fn(async (u, o) => (down && String(u) === '/api/screener/scan' && o.body.includes('"max":50') ? { ok: false, status: 503, json: async () => ({}) } : was(u, o)))
    const plan = await start('cheap leaders')
    expect(await plan.findByText(/This plan could not be run just now/)).toBeInTheDocument()
    down = false
    fireEvent.click(plan.getByRole('button', { name: 'Try again' }))
    expect(await plan.findByText('2')).toBeInTheDocument()
    expect(plan.queryByText(/could not be run/)).toBeNull()
  })
  test('a formula goes to the formula builder in the member\'s words, and opens as a list once it is saved', async () => {
    answer = { kind: 'formula', name: '', notes: [], columns: [], rows: null, formula: 'crossed the 50-day within 10 days' }
    const plan = await start('crossed the 50 day lately')
    fireEvent.click(plan.getByRole('button', { name: 'Build the formula' }))
    const save = await screen.findByRole('button', { name: 'save formula: crossed the 50-day within 10 days' })
    net.meta = { ...META, filters: [...META.filters, { key: 'scan', label: 'My Scans', type: 'scan', scans: [{ def_hash: 'h1', name: 'Crossed' }] }] }
    fireEvent.click(save)
    await waitFor(() => expect(lists()).toHaveLength(2))
    const made = (await kept()).filter(w => w.type === RESULTS).find(w => w.id !== 'w-r')
    expect([made.opts.spec.filters[0].value, made.opts.screen.name]).toEqual(['h1', 'Crossed'])
  })
  test('a saved formula whose filters could not be read again is not called one without a list', async () => {
    answer = { kind: 'formula', name: '', notes: [], columns: [], rows: null, formula: 'crossed the 50-day' }
    const plan = await start('crossed the 50 day lately')
    fireEvent.click(plan.getByRole('button', { name: 'Build the formula' }))
    const save = await screen.findByRole('button', { name: /^save formula/ })
    const was = globalThis.fetch
    globalThis.fetch = vi.fn(async (u, o) => (String(u).startsWith('/api/screener/meta') ? { ok: false, status: 503, json: async () => ({}) } : was(u, o)))
    fireEvent.click(save)
    expect(await screen.findByText('Your formula is saved, but its list could not be opened just now.')).toBeInTheDocument()
    expect(lists()).toHaveLength(1)
  })
  test('one with no yes or no is saved and opens no list', async () => {
    answer = { kind: 'formula', name: '', notes: [], columns: [], rows: null, formula: 'distance from the 50-day' }
    const plan = await start('how far from the 50 day')
    fireEvent.click(plan.getByRole('button', { name: 'Build the formula' }))
    fireEvent.click(await screen.findByRole('button', { name: /^save formula/ }))
    expect(await screen.findByText(/^Your formula is saved. It has no yes or no for each stock/)).toBeInTheDocument()
  })
  test('what it cannot do is said, with nothing to press', async () => {
    answer = { kind: 'cannot', name: '', notes: [], columns: [], rows: null, say: 'Alerts are set from the list\'s bell.' }
    const plan = await start('alert me')
    expect(plan.getByText("Alerts are set from the list's bell.")).toBeInTheDocument()
    expect(plan.queryAllByRole('button')).toEqual([])
  })
})

test('its window is the one Widget settings has, and its top stays where it is while the plan grows', async () => {
  await open(); fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
  const p = await panel()
  expect(p.className).toMatch(/window/)
  expect(p.className).toMatch(/fromTop/)
  expect(p.querySelector('[data-sheet-head]')).toHaveTextContent('Create') // what Window.module.css draws the heading by
})

describe('when it does not work', () => {
  test('the server\'s sentence is shown, and the words stay in the box', async () => {
    answer = { status: 422, detail: 'That could not be turned into a screen.' }
    await open(); fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
    await say('hmm')
    expect(await screen.findByRole('alert')).toHaveTextContent('That could not be turned into a screen.')
    expect(screen.getByDisplayValue('hmm')).toBeInTheDocument()
  })
  test('Stop drops the question', async () => {
    answer = signal => new Promise((_, no) => signal.addEventListener('abort', () => no(Object.assign(new Error('stopped'), { name: 'AbortError' }))))
    await open(); fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
    await say('slow one')
    const stop = await screen.findByRole('button', { name: 'Stop' })
    // While it reads, the window keeps its size: the examples stay, out of use. Stop stands where the arrow was.
    const examples = within(screen.getByRole('list', { name: 'Examples' })).getAllByRole('button')
    expect(examples.length).toBeGreaterThan(3)
    examples.forEach(b => expect(b).toBeDisabled())
    expect(screen.queryByRole('button', { name: 'Show the plan' })).toBeNull()
    fireEvent.click(stop)
    expect(await screen.findByRole('button', { name: 'Show the plan' })).toBeEnabled()
    examples.forEach(b => expect(b).toBeEnabled())
    expect(screen.queryByRole('alert')).toBeNull()
  })
  test('no Create button while its door is shut', async () => {
    shut = true
    await open(); await settle(100)
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull()
  })
})

test('an example that could not be read stays in the box, and is gone from it once it was', async () => {
  answer = { status: 503, detail: 'Busy. Try again.' }
  await open(); fireEvent.click(await screen.findByRole('button', { name: 'Create' }))
  const p = within(await panel()), words = 'Median RS rank of my list by sector'
  fireEvent.click(p.getByRole('button', { name: words }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Busy. Try again.')
  expect(p.getByRole('textbox', { name: 'What do you want to see?' })).toHaveValue(words)
  answer = PLAN
  fireEvent.click(p.getByRole('button', { name: 'Show the plan' }))
  await screen.findByRole('region', { name: 'The plan' })
  expect(p.getByRole('textbox', { name: 'What do you want to see?' })).toHaveValue('')
})

describe('a whole board', () => {
  const on = (widget, more = {}) => ({ widget, fields: [], measures: [], past_days: 0, changes: false, of_list: 1, ...more })
  const BOARD = { ...PLAN, kind: 'board', name: 'Cheap board', columns: [], more: [], board: [on(RESULTS), on('chart'), on('screenGroups', { fields: ['rs_rank'] }), on('news')] }
  const boards = async () => { await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 }); await settle(600); return prefPosts(WORKSPACE_PREF).at(-1) }
  const onIt = plan => within(plan.getByRole('list', { name: 'On the board' })).getAllByRole('checkbox')
  beforeEach(() => { answer = BOARD })
  test('is shown before it is made: its widgets, its list and what that finds; the page says it can make one', async () => {
    const plan = await start('a board of cheap leaders with a chart, sectors and news')
    expect(sent[0]).toMatchObject({ boards: true, board: null })
    expect(onIt(plan).map(c => c.closest('label').textContent.split(' ')[0])).toEqual(['Results', 'Chart', 'Breakdown', 'News'])
    expect(onIt(plan).filter(c => /\.$/.test(c.closest('label').textContent))).toEqual([]) // what each one is, never a full sentence beside one that is not
    expect(plan.getByRole('heading', { name: 'Cheap' })).toBeInTheDocument()
    expect(await plan.findByText('2')).toBeInTheDocument()
    await settle(700)
    expect(prefPosts(WORKSPACE_PREF)).toEqual([])
  })
  test('is made as a new board under the name given, without what was taken out, and the board that was open stays', async () => {
    const plan = await start('a cheap board')
    fireEvent.click(onIt(plan)[3])
    fireEvent.change(plan.getByRole('textbox', { name: 'Name' }), { target: { value: 'Bargains' } })
    fireEvent.click(plan.getByRole('button', { name: 'Make this board' }))
    expect(await screen.findByTestId('focus-row-F')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Create' })).toBeNull()
    const now = await boards(), [mine, made] = now.boards
    expect([now.boards.length, now.boardId]).toEqual([2, made.id])
    expect(mine.widgets.map(w => w.id)).toEqual(['w-r', 'w-c'])
    expect(made.name).toBe('Bargains')
    expect(made.widgets.map(w => w.type).sort()).toEqual([RESULTS, 'chart', 'screenGroups'].sort())
    expect(made.widgets.find(w => w.type === RESULTS).opts).toMatchObject({ spec: { filters: PLAN.spec.filters }, screen: { name: 'Bargains', kind: 'made' } })
  })
  test('the next sentence is about that plan: it is sent with it, and what it adds joins the board', async () => {
    const plan = await start('a cheap board')
    fireEvent.click(onIt(plan)[2])
    answer = { kind: 'widget', name: '', notes: [], ...on('screenHeat'), named: [], screens: [] }
    await say('add a heat map')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1].board.widgets.map(w => w.widget)).toEqual([RESULTS, 'chart', 'news'])
    expect(sent[1].screen.filters).toEqual(PLAN.spec.filters)
    const next = within(await screen.findByRole('region', { name: 'The plan' }))
    await waitFor(() => expect(onIt(next)).toHaveLength(4))
    expect(next.getByRole('button', { name: 'Make this board' })).toBeEnabled()
    expect(next.getByRole('list', { name: 'On the board' })).toHaveTextContent('Heat map')
  })
  test('nothing left on it is said, and there is nothing to make', async () => {
    const plan = await start('a cheap board')
    onIt(plan).forEach(c => fireEvent.click(c))
    expect(plan.getByText('Keep at least one widget.')).toBeInTheDocument()
    expect(plan.getByRole('button', { name: 'Make this board' })).toBeDisabled()
  })
  test('an empty board offers to be described', async () => {
    net.prefs = board([])
    render(<MemoryRouter><AuthContext.Provider value={{ user: { id: 'member-a' } }}><SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ScreenerWorkspace /></SWRConfig></AuthContext.Provider></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Describe the board' }))
    expect(await panel()).toBeInTheDocument()
  })
})

describe('about options', () => {
  const TSLA = { kind: 'widget', name: '', notes: [], columns: [], rows: null, widget: CONTRACTS, fields: [], measures: [], stock: 'TSLA', options: { of: 'stock', rules: { type: 'call', dte_max: 60 } } }
  beforeEach(() => { withOptions = true; answer = TSLA })
  afterEach(() => { withOptions = false })
  test('a sentence is a widget set to it, said in words, about the stock that was named', async () => {
    const plan = await start('TSLA calls within two months')
    expect(plan.getByText(/^TSLA/)).toHaveTextContent('TSLA · calls · 60 days or less')
    expect(plan.getByText('From the options log of the last close, not live.')).toBeInTheDocument()
    expect(sent[0].widgets.map(w => w.type)).toContain(CONTRACTS)
    fireEvent.click(plan.getByRole('button', { name: 'Add Option contracts' }))
    expect((await kept()).find(w => w.type === CONTRACTS)).toMatchObject({ color: 'A', opts: { of: 'stock', rules: { type: 'call', dte_max: 60 } } })
    expect(screen.getByTestId('a-chart')).toHaveAttribute('data-sym', 'TSLA')
  })
  test('the next sentence is about that widget', async () => {
    await start('TSLA calls within two months')
    answer = { ...TSLA, options: { of: 'stock', rules: { type: 'call', dte_max: 60, ask_max: 5 } } }
    await say('under $5')
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1].widget).toEqual({ widget: CONTRACTS, stock: 'TSLA', options: { of: 'stock', rules: { type: 'call', dte_max: 60 } } })
    expect(await screen.findByText(/ask \$5 or less/)).toBeInTheDocument()
  })
  test('a board of them opens on the Options side, its stock on the colour of what is about it', async () => {
    answer = { ...PLAN, kind: 'board', name: 'TSLA options', columns: [], more: [], spec: undefined, board: [{ widget: CONTRACTS, stock: 'TSLA', options: { of: 'stock' } }, { widget: 'chart', stock: 'TSLA' }].map(w => ({ fields: [], measures: [], past_days: 0, changes: false, of_list: 1, ...w })) }
    const plan = await start('an options board for TSLA')
    fireEvent.click(plan.getByRole('button', { name: 'Make this board' }))
    await waitFor(() => expect(screen.getByTestId('a-chart')).toHaveAttribute('data-sym', 'TSLA'))
    await waitFor(() => expect(prefPosts(WORKSPACE_PREF).length).toBeGreaterThan(0), { timeout: 3000 })
    const now = prefPosts(WORKSPACE_PREF).at(-1), made = now.boards.find(b => b.id === now.boardId)
    expect(made.id.startsWith('b-opt-')).toBe(true)
    expect(made.widgets.map(w => [w.type, w.x])).toEqual(expect.arrayContaining([[CONTRACTS, 0], ['chart', 9]]))
  })
  test('where option data is off its widgets are not offered to the reader', async () => {
    withOptions = false
    answer = PLAN
    await start('cheap leaders')
    expect(sent[0].widgets.map(w => w.type)).not.toContain(CONTRACTS)
  })
})

describe('a rule in the member\'s own words', () => {
  const OWN = { handle: 'sha256:dry', name: 'Quiet after a cross', rule: 'count_since(volume < sma(volume, 50), crossed_above(close, sma(50)), 15) >= 3', lines: ['Volume below its 50-day average on 3 or more days since the cross'] }
  const SCAN = { key: 'scan', op: 'in', value: OWN.handle, label: OWN.name, own: [OWN] }
  const DRY = { ...PLAN, name: 'Dry up', notes: [], columns: [], spec: { filters: [SCAN], logic: null, sort: null, rank: null } }
  const going = { handle: OWN.handle, state: 'running', checked: 1240, of: 3639, found: 23 }, over = { handle: OWN.handle, state: 'done', checked: 3639, of: 3639, found: 41, day: 20261224 }
  let ready
  const isDry = body => body.filters.some(f => f.key === 'scan')
  beforeEach(() => {
    answer = DRY; ready = false
    rules = { run: () => [ready ? over : going], keep: () => [{ handle: OWN.handle, saved: true }], why: () => [{ day: '2026-12-24', parts: [{ text: OWN.lines[0], days: ['2026-12-17', '2026-12-22', '2026-12-23'], n: 5 }] }] }
    const was = net.scan
    const dry = () => { const rows = ready ? [row('KNF', 70), row('FIVE', 90)] : []; return { rows, total: rows.length, joins: [{ def_hash: OWN.handle, as_of: ready ? 20261224 : null, applied: ready }] } }
    net.scan = body => (isDry(body) ? dry() : was(body))
  })
  test('it is checked on every stock while the plan is read, then counted, placed and saved', async () => {
    const plan = await start('crossed the 50-day and went quiet')
    expect(sent[0].own).toBe(true)
    expect(await plan.findByText('Checked 1,240 of 3,639 stocks, 23 found so far')).toBeTruthy()
    expect(plan.getByRole('progressbar', { name: 'Stocks checked' }).value).toBe(1240)
    expect(plan.getByRole('checkbox', { name: /Quiet after a cross/ })).toBeTruthy()
    expect(plan.getByText(OWN.lines[0])).toBeTruthy()
    expect(plan.queryByText(/right now/)).toBeNull() // no count stands before every stock was checked
    ready = true
    expect(await plan.findByText('KNF', {}, { timeout: 3000 })).toBeTruthy()
    expect(plan.getByText('This rule is checked on daily closes, last on Thu, Dec 24, 2026.')).toBeTruthy()
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    await waitFor(() => expect(ruled.some(([what]) => what === 'keep')).toBe(true))
    expect(ruled.find(([what]) => what === 'keep')[1]).toEqual({ rules: [{ rule: OWN.rule, name: OWN.name }] })
    const made = (await kept()).find(w => w.opts?.screen?.name === 'Dry up')
    expect(made.opts.spec.filters).toEqual([SCAN]) // its words are kept with the list
  })
  test('stocks it could not judge are said beside the count, and over a list that found none', async () => {
    const most = '2,400 of 3,639 stocks could not be checked: too little price history, or no price that day.'
    ready = true; rules.run = () => [{ ...over, missing: 100, unjudged: 2300 }]
    const plan = await start('crossed the 50-day and went quiet')
    expect(await plan.findByText(`This rule is checked on daily closes, last on Thu, Dec 24, 2026. ${most}`)).toBeTruthy()
    cleanup()
    net.scan = () => ({ rows: [], total: 0, joins: [{ def_hash: OWN.handle, as_of: 20261224, applied: true }] })
    net.prefs = board([{ ...LIST, opts: { spec: { filters: [SCAN] }, screen: { id: 'made-Dry up', name: 'Dry up', kind: 'made', spec: { filters: [SCAN] } } } }, CHART])
    await open()
    expect(await screen.findByText(most, {}, { timeout: 3000 })).toBeTruthy()
  })
  test('one that cannot be saved still opens, and says so', async () => {
    ready = true; rules.keep = () => [{ handle: OWN.handle, saved: false, why: 'You have 50 scans, the most there can be.' }]
    const plan = await start('crossed the 50-day and went quiet')
    await plan.findByText('KNF')
    fireEvent.click(plan.getByRole('button', { name: 'Open as a new list' }))
    expect(await screen.findByText('Quiet after a cross works in its list, but it is not among your saved scans. You have 50 scans, the most there can be.')).toBeTruthy()
    await waitFor(() => expect(lists().some(el => el.textContent.includes('KNF'))).toBe(true))
  })
  test('one that could not be checked says why and can be tried again', async () => {
    rules.run = () => [{ handle: OWN.handle, state: 'failed', checked: 0, of: 0, why: 'This scan could not be checked. Try again.' }]
    const plan = await start('crossed the 50-day and went quiet')
    expect((await plan.findByRole('alert')).textContent).toContain('This scan could not be checked.')
    rules.run = () => [over]; ready = true
    fireEvent.click(plan.getByRole('button', { name: 'Try again' }))
    expect(await plan.findByText('KNF')).toBeTruthy()
  })
  test('a list opened with one waits for its check, fills by itself, and says the days it was true on', async () => {
    const list = { ...LIST, opts: { spec: { filters: [SCAN] }, screen: { id: 'made-Dry up', name: 'Dry up', kind: 'made', spec: { filters: [SCAN] } } } }
    net.prefs = board([list, CHART, { id: 'w-y', type: 'screenWhy', x: 0, y: 8, w: 10, h: 8, color: 'A' }])
    await open()
    expect(await screen.findByText('Checked 1,240 of 3,639 stocks, 23 found so far')).toBeTruthy()
    expect(screen.queryByText(/No stocks match/)).toBeNull()
    ready = true
    expect(await screen.findByTestId('focus-row-KNF', {}, { timeout: 3000 })).toBeTruthy()
    expect(await screen.findByText(/Volume below its 50-day average on 3 or more days since the cross: Dec 17, Dec 22, Dec 23 and 2 earlier/, {}, { timeout: 3000 })).toBeTruthy()
  })
  test('a list last checked on an older day keeps its stocks while the newest close is checked, then is read again', async () => {
    let newest = false
    const asked = []
    net.scan = body => { asked.push(body); const rows = [row(newest ? 'FIVE' : 'KNF', 70)]; return { rows, total: 1, joins: [{ def_hash: OWN.handle, as_of: newest ? 20261224 : 20261223, applied: true }] } }
    net.prefs = board([{ ...LIST, opts: { spec: { filters: [SCAN] }, screen: { id: 'made-Dry up', name: 'Dry up', kind: 'made', spec: { filters: [SCAN] } } } }, CHART])
    await open()
    expect(await screen.findByTestId('focus-row-KNF', {}, { timeout: 3000 })).toBeTruthy()
    expect(await screen.findByText('Checking the newest close: 1,240 of 3,639 stocks, 23 found so far')).toBeTruthy()
    expect(screen.getByTestId('focus-row-KNF')).toBeTruthy()
    newest = ready = true
    expect(await screen.findByTestId('focus-row-FIVE', {}, { timeout: 3000 })).toBeTruthy()
    expect(screen.queryByText(/Checking the newest close/)).toBeNull()
  })
})
