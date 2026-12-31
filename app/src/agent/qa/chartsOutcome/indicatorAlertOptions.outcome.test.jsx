// C2-094 / C2-095 — THE INDICATOR ALERT OPTIONS FAMILY: the two fields of the chart's Indicator Alerts popover the Agent could
// not fill. "This chart only" (`chartOnly` → the popover's `scope` = the chart's own id) and the settings the alert watches
// (`settings` → `params`, the plot's declared knobs, when they are not the ones the chart draws). Every case goes through the
// REAL Agent panel (testing/panelHarness: real planner, policy, runtime, receipts, Undo), a scripted model, and an in-memory
// /api/indicator-alerts with the router's shapes (scope stored as the router's _clean_scope does: blank → null). Each case
// asserts the ROW THE SERVER HOLDS after Apply (and after Undo), never the sentence alone. No paid model, no network.
//
// Generated over the family's variants: every chart on the board × {this chart only, every chart}; every alertable indicator
// on the board × each of its declared knobs (named the chart's way and the alert's way); the two together. Negatives: the
// other chart is never written, a chart with no alert list is refused, an unknown knob / an out-of-range / a fractional
// period / a cross with settings are refused in plain words with nothing posted.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cleanup, waitFor, screen } from '@testing-library/react'
import { buildIndicatorAlertSource, buildChartSource } from '../../host'
import { GRID_BOARD_KEY, gridCellKey } from '../../../pages/charts/grid/gridAgentAdapter'
import { _resetIndicatorAlertCache, loadIndicatorAlerts, indicatorAlertLibraryKind } from '../../capabilities/indicatorAlerts'
import { registerBuiltins } from '../../builtins'
import { buildContext } from '../../capabilities'
import { planOps, collectTargets, prepareOps } from '../../executor'
import { commitPlan } from '../../runtime'
import { getDefinition, installUserDefinitions, uninstallUserDefinition } from '../../../components/chart/engine/nativeRegistry'
import { setupPanel, TWO, bareSettings } from '../../testing/panelHarness'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const ROUTE = '/api/indicator-alerts'
const LEVELS = [
  { value: 'above', label: 'Above threshold', needs_threshold: true }, { value: 'below', label: 'Below threshold', needs_threshold: true },
  { value: 'cross_above', label: 'Crosses above', needs_threshold: true }, { value: 'cross_below', label: 'Crosses below', needs_threshold: true },
]
const plot = (value, label, inputs, extra = {}) => ({ value, label, conditions: LEVELS, default_threshold: null, inputs, ...extra })
const CATALOG = [
  { indicator: 'rsi', label: 'RSI', conditions: LEVELS, plots: [plot('rsi', 'RSI', { period: 14 })] },
  { indicator: 'macd', label: 'MACD', conditions: LEVELS, plots: [plot('macd', 'MACD line', { fast: 12, slow: 26, signal: 9 })] },
  { indicator: 'bb', label: 'BB', conditions: LEVELS, plots: [plot('bb.upper', 'BB upper', { period: 20, stddev: 2 })] },
  { indicator: 'ma_cross', label: 'MA cross', conditions: LEVELS, plots: [plot('ma_cross', 'MA cross', { ma_type: 'ema', fast: 9, slow: 21 }, { instance_defs: ['movingAverage'] })] },
]
function server() {
  const st = { rows: [], posts: [], seq: 100 }
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
  st.handle = async (url, init = {}) => {
    const u = String(url), m = (init.method || 'GET').toUpperCase()
    const body = init.body ? JSON.parse(init.body) : null
    if (u === `${ROUTE}/catalog`) return json({ catalog: CATALOG, refusals: [] })
    if (u === ROUTE && m === 'GET') return json({ alerts: st.rows })
    if (u === ROUTE && m === 'POST') {
      st.posts.push(body)
      const scope = body.scope == null ? null : (String(body.scope).trim() || null)      // indicator_alert_service._clean_scope
      const row = { id: ++st.seq, sym: body.sym, indicator: body.indicator, condition: body.condition ?? null, threshold: body.threshold ?? null, tf: body.tf,
        params_json: body.params ?? null, active: true, instance_id: body.instance_id ?? null, scope, state: 'armed' }
      st.rows.push(row)
      return json({ id: row.id })
    }
    const d = /^\/api\/indicator-alerts\/(\d+)$/.exec(u)
    if (d && m === 'DELETE') { st.rows = st.rows.filter(x => x.id !== Number(d[1])); return json({ ok: true }) }
    return json({}, 404)
  }
  return st
}

// The board: two charts, each with its OWN instances (same ids on both, as the product's default overlays are).
const INSTANCES = [
  { instanceId: 'inst:r', defId: 'rsi', inputs: { period: 14 } },
  { instanceId: 'inst:m', defId: 'macd', inputs: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 } },
  { instanceId: 'inst:b', defId: 'bb', inputs: { period: 20, stdDev: 2 } },
]
// a member's own indicator on the board, for the one describe that needs it
let OWN = []
const SYMS = { cl: 'NVDA', cr: 'AMD' }
function board() {
  const [widgets, syms] = TWO(SYMS.cl, SYMS.cr)
  return [widgets.map(w => ({ ...w, opts: { settings: { ...bareSettings(), indicatorInstances: [...INSTANCES, ...OWN] } } })), syms]
}

let srv, p
beforeEach(() => {
  _resetIndicatorAlertCache()
  srv = server()
  p = setupPanel()
  const base = globalThis.fetch
  globalThis.fetch = vi.fn((u, i) => (String(u).startsWith(ROUTE) ? srv.handle(u, i) : base(u, i)))
})
afterEach(() => { cleanup() })

function mounted(opts = {}) {
  const m = p.mount(...board(), opts)
  m.h.indicatorAlerts = buildIndicatorAlertSource()
  return m
}
const chartRef = (body, id) => body.context.charts.find(c => c.label === `Chart (${SYMS[id]})`).ref
const libRef = (body) => body.context.indicatorAlertLibrary[0].ref
/** Script ONE indicatorAlert.create plan on chart `id` (the model's ref from the context it was sent). */
const scriptCreate = (id, args) => p.st.envelopes.push((body) => p.env('propose', [{ action: 'indicatorAlert.create', target: libRef(body),
  args: { plot: null, condition: 'above', threshold: 70, crossWith: null, trigger: null, timeframe: null, chartOnly: null, settings: null, ...args, chart: chartRef(body, id) } }]))

/** Say it, Apply the one card, and return the transcript since. */
async function applyOne(say, click, text) {
  const out = await say(text)
  expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(1)
  expect(srv.posts).toEqual([])                                                        // nothing armed before Apply
  await click(/^Apply/)
  await waitFor(() => expect(srv.rows).toHaveLength(1))
  return out
}
async function refusedNothingPosted(say, text) {
  const out = await say(text)
  await new Promise(r => setTimeout(r, 0))
  expect(srv.posts).toEqual([])
  expect(srv.rows).toEqual([])
  return out
}

// ── C2-094: this chart only, on each chart; every chart ─────────────────────────────────────────────────────────────
describe('C2-094 "this chart only": the alert is listed on THAT chart and no other', () => {
  const CASES = []
  for (const id of ['cl', 'cr']) for (const chartOnly of [true, null]) CASES.push([id, chartOnly])
  it.each(CASES)('chart %s, chartOnly %s → one row on that chart\'s symbol, scope = its id (or global); Undo deletes it', async (id, chartOnly) => {
    const { say, click } = mounted()
    scriptCreate(id, { instance: 'inst:r', chartOnly })
    const out = await applyOne(say, click, chartOnly ? 'alert me when rsi is above 70, only on this chart' : 'alert me when rsi is above 70')
    expect(srv.rows).toMatchObject([{ sym: SYMS[id], indicator: 'rsi', condition: 'above', threshold: 70, scope: chartOnly ? id : null, instance_id: 'inst:r', params_json: { period: 14 } }])
    // the OTHER chart is never written: no row on its symbol, no row scoped to it
    const other = id === 'cl' ? 'cr' : 'cl'
    expect(srv.rows.some(r => r.sym === SYMS[other] || r.scope === other)).toBe(false)
    expect(srv.posts[0].scope === undefined).toBe(!chartOnly)                         // global = NO scope key (the popover's shape)
    if (chartOnly) expect(out + screen.getByTestId('agent-transcript').textContent).toMatch(/listed only on Chart \((NVDA|AMD)\)/)
    await say('undo')
    await waitFor(() => expect(srv.rows).toEqual([]))
  }, 40000)

  it('a chart with no alert list of its own (no alertScope published): refused in plain words, nothing posted', async () => {
    const { say } = mounted({ decorate: (s) => (s ? { ...s, label: `Chart (${s.symbol})`, alertScope: undefined } : s) })
    scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
    const out = await refusedNothingPosted(say, 'alert me when rsi is above 70, only on this chart')
    expect(out).toMatch(/has no alert list of its own, so an alert can't be limited to it — nothing was created/)
  }, 40000)

  it('an active GLOBAL alert with the same settings already covers it: refused, nothing posted', async () => {
    srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: null, state: 'armed' })
    const { say } = mounted()
    scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
    const out = await say('alert me when rsi is above 70, only on this chart')
    // review (1a), the reverse direction: the member is told the GLOBAL one already covers this chart
    expect(out).toMatch(/You already have an active alert for NVDA RSI above 70 \(D\), listed on every chart — it already covers Chart \(NVDA\), so nothing was created\./)
    expect(srv.posts).toEqual([])
  }, 40000)

  it('review (1a): a chart-only alert exists and a GLOBAL one is asked: the card and the receipt say both exist, and which is which', async () => {
    srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: 'cl', state: 'armed' })
    const { say, click } = mounted()
    scriptCreate('cl', { instance: 'inst:r', chartOnly: null })
    const card = await say('alert me when rsi is above 70 on every chart')
    const TOLD = /NVDA RSI .*above threshold 70 on the D chart, listed on every chart — .*\. You also have the same alert listed only on Chart \(NVDA\) — that one stays/
    expect(card).toMatch(TOLD)
    const before = screen.getByTestId('agent-transcript').textContent.length
    await click(/^Apply/)
    await waitFor(() => expect(srv.rows).toHaveLength(2))
    expect(srv.rows.map(r => r.scope)).toEqual(['cl', null])
    await waitFor(() => expect(screen.getByTestId('agent-transcript').textContent.slice(before)).toMatch(TOLD))
  }, 40000)

  it('review (1b): the list shows where each is listed — every chart vs the one chart', async () => {
    srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: null, state: 'armed' })
    srv.rows.push({ id: 2, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: 'cl', state: 'armed' })
    const { say } = mounted()
    const out = await say('show my indicator alerts')
    expect(p.turns()).toBe(0)
    expect(out).toMatch(/Listed on/)
    expect(out).toMatch(/every chart/)
    expect(out).toMatch(/Chart \(NVDA\)/)
  }, 40000)

  it('review (1b): a chart-only alert is described as such when it is acted on (the delete card names where it is listed)', async () => {
    srv.rows.push({ id: 2, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: 'cl', state: 'armed' })
    const { say } = mounted()
    p.st.envelopes.push((body) => p.env('propose', [{ action: 'indicatorAlert.delete', target: body.context.indicatorAlerts.find(a => a.chartOnly).ref, args: {} }]))
    const out = await say('delete my chart-only rsi alert')
    expect(out).toMatch(/NVDA RSI .*above 70 \(D\), listed only on Chart \(NVDA\)/)
  }, 40000)

  it('the same alert listed only on ANOTHER chart does not cover it: armed, on this chart', async () => {
    srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: 'elsewhere', state: 'armed' })
    const { say, click } = mounted()
    scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
    await say('alert me when rsi is above 70, only on this chart')
    await click(/^Apply/)
    await waitFor(() => expect(srv.rows).toHaveLength(2))
    expect(srv.rows[1]).toMatchObject({ sym: 'NVDA', scope: 'cl' })
  }, 40000)

})

// ── review (2): the server stores a "this chart only" alert as GLOBAL. Three outcomes, each told — never silent ──────────
describe('review (2): a dropped scope is taken back, the delete is read back, and a failure is said', () => {
  const dropScope = () => {
    const handle = srv.handle
    srv.handle = (u, i) => (i?.method === 'POST' && String(u) === ROUTE ? handle(u, { ...i, body: JSON.stringify({ ...JSON.parse(i.body), scope: undefined }) }) : handle(u, i))
    return handle
  }
  const deletes = () => srv.deletes
  async function run(setup) {
    const m = mounted()
    dropScope()
    srv.deletes = 0
    const handle = srv.handle
    srv.handle = (u, i) => { if ((i?.method || '').toUpperCase() === 'DELETE') srv.deletes++; return handle(u, i) }
    setup?.(m)
    scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
    await m.say('alert me when rsi is above 70, only on this chart')
    const before = screen.getByTestId('agent-transcript').textContent.length
    await m.click(/^Apply/)
    await waitFor(() => expect(srv.posts).toHaveLength(1))
    const told = () => screen.getByTestId('agent-transcript').textContent.slice(before)
    return { told }
  }
  it('scope dropped + delete OK and read back gone: told it did not take effect, nothing left', async () => {
    const { told } = await run()
    await waitFor(() => expect(told()).toMatch(/alert didn't take effect: UCT saved NVDA RSI .*above threshold 70 for every chart instead of only Chart \(NVDA\), so I removed it again — nothing was left changed\./))
    expect(deletes()).toBe(1)
    expect(srv.rows).toEqual([])
    expect(p.summaries().join(' ')).not.toMatch(/listed only on/)
  }, 40000)
  it('scope dropped + the delete read back shows the row STILL there: told a GLOBAL alert now exists and how to remove it', async () => {
    const { told } = await run(() => {
      const handle = srv.handle
      srv.handle = (u, i) => ((i?.method || '').toUpperCase() === 'DELETE' ? (handle(u, { ...i, method: 'NOOP' }), new Response('{}', { status: 500 })) : handle(u, i))
    })
    await waitFor(() => expect(told()).toMatch(/UCT saved NVDA RSI .*above threshold 70 for EVERY chart instead of only Chart \(NVDA\), and I couldn't remove it \(it is still in your list\)\. A GLOBAL alert is now active on every chart\. To remove it, say “delete my NVDA RSI alert” or delete it in the chart's Indicator Alerts list\./))
    expect(srv.rows).toMatchObject([{ sym: 'NVDA', scope: null }])
    expect(told()).not.toMatch(/nothing was left changed/)
  }, 40000)
  it('scope dropped + the delete CALL fails: told a GLOBAL alert now exists, why, and how to remove it', async () => {
    const { told } = await run((m) => { m.h.indicatorAlerts = { ...m.h.indicatorAlerts, remove: async () => { throw new Error('network down') } } })
    await waitFor(() => expect(told()).toMatch(/and I couldn't remove it \(network down\)\. A GLOBAL alert is now active on every chart\. To remove it, say “delete my NVDA RSI alert”/))
    expect(srv.rows).toMatchObject([{ sym: 'NVDA', scope: null }])
    expect(told()).not.toMatch(/nothing was left changed/)
  }, 40000)
})

// ── review (2) S3: the scope-dropped alert is taken back ONCE, by its own step — never again by the runtime's compensation ──
// Two creates in ONE request: #0 a global "RSI below 30" (lands as asked) BEFORE #1 "RSI above 70, only on this chart" (the
// server drops its scope). #0 keeps the step's `e.created` non-empty, so the runtime compensates; the dropped #1 must not be
// in that set (its own step already removed it, or told the member it could not). Removes are counted per id at the source.
describe('review (2) S3: a scope-dropped id is never in the compensation set (an earlier create in the same request)', () => {
  async function runTwo({ wrap = (s) => s, lag = false } = {}) {
    const m = mounted()
    const post = srv.handle
    srv.handle = (u, i) => (i?.method === 'POST' && String(u) === ROUTE ? post(u, { ...i, body: JSON.stringify({ ...JSON.parse(i.body), scope: undefined }) }) : post(u, i))
    if (lag) {
      // a list read that lags behind a delete (a replica that has not seen it): the step's own read-back is fresh, the reads
      // after it still list the removed row
      const inner = srv.handle
      let ghost = null, reads = 0
      srv.handle = async (u, i) => {
        const m2 = (i?.method || 'GET').toUpperCase()
        const d = /^\/api\/indicator-alerts\/(\d+)$/.exec(String(u))
        if (d && m2 === 'DELETE' && !ghost) { ghost = srv.rows.find(r => r.id === Number(d[1])) || null; reads = 0 }
        if (String(u) === ROUTE && m2 === 'GET' && ghost && ++reads >= 2 && !srv.rows.some(r => r.id === ghost.id)) {
          return new Response(JSON.stringify({ alerts: [...srv.rows, ghost] }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return inner(u, i)
      }
    }
    const removes = []
    const src = wrap(m.h.indicatorAlerts)
    m.h.indicatorAlerts = { ...src, remove: async (id) => { removes.push(String(id)); return src.remove(id) } }
    const comp = vi.spyOn(indicatorAlertLibraryKind, 'compensatePatch')
    const args = { instance: 'inst:r', plot: null, crossWith: null, trigger: null, timeframe: null, settings: null }
    p.st.envelopes.push((body) => p.env('propose', [
      { action: 'indicatorAlert.create', target: libRef(body), args: { ...args, condition: 'below', threshold: 30, chartOnly: null, chart: chartRef(body, 'cl') } },
      { action: 'indicatorAlert.create', target: libRef(body), args: { ...args, condition: 'above', threshold: 70, chartOnly: true, chart: chartRef(body, 'cl') } },
    ]))
    await m.say('alert me when rsi drops below 30, and when it is above 70 only on this chart')
    expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(1)
    expect(srv.posts).toEqual([])
    const before = screen.getByTestId('agent-transcript').textContent.length
    await m.click(/^Apply/)
    await waitFor(() => expect(srv.posts).toHaveLength(2))
    expect(srv.posts.map(x => [x.condition, x.threshold])).toEqual([['below', 30], ['above', 70]])   // #0 the EARLIER create
    const told = () => screen.getByTestId('agent-transcript').textContent.slice(before)
    const compSets = () => comp.mock.results.map(r => r.value?.deleteCreated || [])
    const count = (id) => removes.filter(x => x === String(id)).length
    return { told, compSets, count, removes, comp }
  }

  it('S3(a): the step\'s delete fails, a later one would succeed: the dropped id is removed ONCE (not by compensation) — the GLOBAL alert it reports IS there', async () => {
    let failed = false
    const { told, compSets, count, comp } = await runTwo({
      wrap: (s) => ({ ...s, remove: async (id) => { if (String(id) === '102' && !failed) { failed = true; throw new Error('network down') } return s.remove(id) } }),
    })
    try {
      await waitFor(() => expect(told()).toMatch(/and I couldn't remove it \(network down\)\. A GLOBAL alert is now active on every chart\. To remove it, say “delete my NVDA RSI alert”/))
      await waitFor(() => expect(compSets().length).toBeGreaterThan(0))
      expect(count('102')).toBe(1)                                                       // the dropped id: its own step's one delete
      expect(count('101')).toBe(1)                                                       // the earlier create: compensated once
      for (const set of compSets()) { expect(set).not.toContain('102'); expect(set).toContain('101') }
      // what the member was told is TRUE: the global alert is still there (and only it)
      await waitFor(() => expect(srv.rows).toMatchObject([{ id: 102, sym: 'NVDA', condition: 'above', threshold: 70, scope: null }]))
      expect(srv.rows).toHaveLength(1)
      expect(told()).not.toMatch(/nothing was left changed/)
    } finally { comp.mockRestore() }
  }, 40000)

  it('S3(b): the step\'s delete is fine, a re-delete of the missing id would error: removed ONCE, told "nothing was left changed" with no not-reversed tail', async () => {
    const { told, compSets, count, comp } = await runTwo({
      lag: true,
      // the server's answer to deleting an id it no longer holds (404), surfaced as an error by the source
      wrap: (s) => ({ ...s, remove: async (id) => { if (!srv.rows.some(r => String(r.id) === String(id))) throw new Error('not found (404)'); return s.remove(id) } }),
    })
    try {
      await waitFor(() => expect(told()).toMatch(/alert didn't take effect: UCT saved NVDA RSI .*above threshold 70 for every chart instead of only Chart \(NVDA\), so I removed it again — nothing was left changed\./))
      await waitFor(() => expect(compSets().length).toBeGreaterThan(0))
      expect(count('102')).toBe(1)
      expect(count('101')).toBe(1)
      for (const set of compSets()) { expect(set).not.toContain('102'); expect(set).toContain('101') }
      expect(told()).not.toMatch(/could not be reversed/)
      expect(told()).not.toMatch(/GLOBAL alert is now active/)
      await waitFor(() => expect(srv.rows).toEqual([]))
    } finally { comp.mockRestore() }
  }, 40000)
})

// ── review D3: the COMMIT-time duplicate check reads a fresh book with the cover rule, not the old strict-scope one ─────────
describe('review D3: a GLOBAL alert armed elsewhere after the card was shown covers a chart-only create at commit', () => {
  it('the fresh book at commit holds the matching global: the chart-only create is refused, nothing created or posted', async () => {
    const m = mounted()
    const creates = []
    const src = m.h.indicatorAlerts
    m.h.indicatorAlerts = { ...src, create: (b) => { creates.push(b); return src.create(b) } }
    scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
    await m.say('alert me when rsi is above 70, only on this chart')
    expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(1)                   // no duplicate when the card was shown
    // armed in another tab AFTER the card was shown: the same rule, listed on every chart
    srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: null, state: 'armed' })
    const before = screen.getByTestId('agent-transcript').textContent.length
    await m.click(/^Apply/)
    const told = () => screen.getByTestId('agent-transcript').textContent.slice(before)
    await waitFor(() => expect(told()).toMatch(/you already have an active alert for NVDA RSI above 70 \(D\)/i))
    expect(creates).toEqual([])
    expect(srv.posts).toEqual([])
    expect(srv.rows).toMatchObject([{ id: 1, scope: null }])
    expect(srv.rows).toHaveLength(1)
    expect(told()).not.toMatch(/listed only on Chart \(NVDA\) —/)
  }, 40000)

  // Apply re-reads the book and re-checks the card (the preview-time rule) — so the COMMIT-time check is the one that holds
  // when the global lands in the window after that re-read: armed in another tab as this commit starts.
  it('armed as the commit starts (after Apply\'s re-check): the commit-time check on the fresh book refuses it, nothing created or posted', async () => {
    const m = mounted()
    const creates = []
    const src = m.h.indicatorAlerts
    m.h.indicatorAlerts = { ...src, create: (b) => { creates.push(b); return src.create(b) } }
    const commit = indicatorAlertLibraryKind.commit
    let armed = false
    const spy = vi.spyOn(indicatorAlertLibraryKind, 'commit').mockImplementation(async function (host, ref, patch) {
      if (patch?.create && !armed) {
        armed = true
        srv.rows.push({ id: 1, sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params_json: { period: 14 }, active: true, scope: null, state: 'armed' })
      }
      return commit.call(this, host, ref, patch)
    })
    try {
      scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
      await m.say('alert me when rsi is above 70, only on this chart')
      expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(1)
      const before = screen.getByTestId('agent-transcript').textContent.length
      await m.click(/^Apply/)
      const told = () => screen.getByTestId('agent-transcript').textContent.slice(before)
      await waitFor(() => expect(armed).toBe(true))
      await waitFor(() => expect(told()).toMatch(/you already have an active alert for NVDA RSI above 70 \(D\)/i))
      expect(creates).toEqual([])
      expect(srv.posts).toEqual([])
      expect(srv.rows).toMatchObject([{ id: 1, scope: null }])
      expect(srv.rows).toHaveLength(1)
      expect(told()).not.toMatch(/listed only on Chart \(NVDA\) —/)
    } finally { spy.mockRestore() }
  }, 40000)
})

// ── review: landed() (the read-back ACK) is the ONLY guard when the commit's own read-back list lags ──────────────────────
// The commit's scope read-back skips a row its fresh list does not hold yet (`if (!row) continue`). A later snapshot that
// DOES hold it — stored GLOBAL (scope null) for a "this chart only" ask — must not be acknowledged as a chart-only alert.
describe('review: landed() refuses a chart-only create the server stored as global (the commit\'s read-back lagged)', () => {
  const ASK = { sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params: { period: 14 }, scope: 'cl' }
  const row = (scope) => ({ id: '101', sym: 'NVDA', indicator: 'rsi', condition: 'above', threshold: 70, tf: 'D', params: { period: 14 }, active: true, scope })
  it('unit: a snapshot holding the rule with scope null has NOT landed a chart-only create; with the chart\'s scope it has', () => {
    expect(indicatorAlertLibraryKind.landed({ alerts: [row(null)] }, { create: [ASK] })).toBe(false)
    expect(indicatorAlertLibraryKind.landed({ alerts: [row('elsewhere')] }, { create: [ASK] })).toBe(false)
    expect(indicatorAlertLibraryKind.landed({ alerts: [row('cl')] }, { create: [ASK] })).toBe(true)
    // the reverse: a global ask is not landed by a chart-only row
    expect(indicatorAlertLibraryKind.landed({ alerts: [row('cl')] }, { create: [{ ...ASK, scope: null }] })).toBe(false)
  })

  it('outcome: first read after create lacks the row, the next shows it global → not landed, compensated once, told it didn\'t take effect, no chart-only receipt', async () => {
    const m = mounted()
    // the server drops the scope; the list lags: a new row is hidden until the book is refreshed after the commit
    const base = srv.handle
    const hidden = new Set()
    const reads = []                                                                    // list reads after the create: held? + scope
    srv.handle = async (u, i) => {
      const meth = (i?.method || 'GET').toUpperCase()
      if (meth === 'POST' && String(u) === ROUTE) {
        const r = await base(u, { ...i, body: JSON.stringify({ ...JSON.parse(i.body), scope: undefined }) })
        hidden.add(srv.seq)
        return r
      }
      if (meth === 'GET' && String(u) === ROUTE) {
        const alerts = srv.rows.filter(x => !hidden.has(x.id))
        if (srv.posts.length) { const r = alerts.find(x => x.id === 101); reads.push(r ? ['held', r.scope] : ['absent']) }
        return new Response(JSON.stringify({ alerts }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return base(u, i)
    }
    const removes = []
    const src = m.h.indicatorAlerts
    m.h.indicatorAlerts = { ...src, remove: async (id) => { removes.push(String(id)); return src.remove(id) } }
    // the commit returns as it does today; THEN the book is refreshed (another reader) — the snapshot landed() reads holds the row
    const commit = indicatorAlertLibraryKind.commit
    const cSpy = vi.spyOn(indicatorAlertLibraryKind, 'commit').mockImplementation(async function (host, ref, patch) {
      const res = await commit.call(this, host, ref, patch)
      if (patch?.create) { hidden.clear(); await loadIndicatorAlerts(host, { force: true }) }
      return res
    })
    const lSpy = vi.spyOn(indicatorAlertLibraryKind, 'landed')
    try {
      scriptCreate('cl', { instance: 'inst:r', chartOnly: true })
      await m.say('alert me when rsi is above 70, only on this chart')
      expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(1)
      const before = screen.getByTestId('agent-transcript').textContent.length
      const summariesBefore = p.summaries().length
      await m.click(/^Apply/)
      const told = () => screen.getByTestId('agent-transcript').textContent.slice(before)
      await waitFor(() => expect(srv.posts).toHaveLength(1))
      await waitFor(() => expect(srv.rows).toEqual([]))
      await new Promise(r => setTimeout(r, 50))
      // told it didn't take effect, exactly (useAgent's failed-plan line + runtime.fail's reason), and TRUE: no row is left
      expect(screen.getByTestId('agent-transcript').textContent).toContain("Some of that didn't take effect: Indicator alerts did not take effect — nothing was left changed.")
      expect(told()).toMatch(/of that didn't take effect: Indicator alerts did not take effect — nothing was left changed\.$/)
      expect(srv.rows).toEqual([])
      // the commit's own read-back list lacked the row; the next read showed it, stored GLOBAL
      expect(reads[0]).toEqual(['absent'])
      expect(reads[1]).toEqual(['held', null])
      // landed() said no for the chart-only create
      const createCalls = lSpy.mock.calls.map((c, k) => [c[1], lSpy.mock.results[k].value]).filter(([pt]) => pt?.create)
      expect(createCalls.length).toBeGreaterThan(0)
      for (const [, v] of createCalls) expect(v).toBe(false)
      // compensated: the created id deleted exactly once
      expect(srv.posts).toHaveLength(1)
      expect(removes).toEqual(['101'])
      // no chart-only receipt anywhere after Apply
      expect(told()).not.toMatch(/listed only on/)
      expect(p.summaries().slice(summariesBefore).join(' ')).not.toMatch(/listed only on/)
      expect(told()).not.toMatch(/Indicator alert: NVDA/)
    } finally { cSpy.mockRestore(); lSpy.mockRestore() }
  }, 40000)
})

// ── C2-095: other settings than the chart draws ─────────────────────────────────────────────────────────────────────
// Every alertable instance on the board × each knob its catalog plot declares; the value is a legal one that differs from
// the chart's, taken from the definition's own spec (never a list here). The knob is named the alert's way (`fast`) and,
// where the chart names it differently, the chart's way (`fastPeriod`).
const KNOB_CASES = []
for (const inst of INSTANCES) {
  const pl = CATALOG.find(e => e.indicator === inst.defId).plots[0]
  const def = getDefinition(inst.defId)
  for (const knob of Object.keys(pl.inputs)) {
    const fold = (k) => String(k).toLowerCase().replace(/_/g, '')
    const spec = (def?.inputs || []).find(d => fold(d.key) === fold(knob) || fold(d.key) === `${fold(knob)}period`)
    const own = spec ? inst.inputs[spec.key] ?? spec.default : pl.inputs[knob]
    const value = spec?.type === 'float' ? own + (spec.step || 0.5) : own + 1
    const names = [...new Set([knob, spec?.key].filter(Boolean))]
    // what the chart draws for EVERY knob of this plot (the instance's own value, else the definition's default)
    const ownAll = Object.fromEntries(Object.keys(pl.inputs).map(k => {
      const sp = (def?.inputs || []).find(d => fold(d.key) === fold(k) || fold(d.key) === `${fold(k)}period`)
      return [k, sp ? inst.inputs[sp.key] ?? sp.default : pl.inputs[k]]
    }))
    for (const key of names) KNOB_CASES.push([inst.defId, inst.instanceId, pl.value, knob, key, own, value, ownAll])
  }
}
describe('C2-095 an alert on other settings than the chart draws', () => {
  it('the generated set covers every declared knob of every alertable instance (and both spellings where they differ)', () => {
    expect(KNOB_CASES.length).toBeGreaterThanOrEqual(8)
    expect(new Set(KNOB_CASES.map(c => `${c[0]}.${c[3]}`)).size).toBe(6)
  })
  it.each(KNOB_CASES)('%s (%s, %s): knob %s named "%s" → params carry it, the other knobs stay the chart\'s, no instance link', async (defId, instanceId, address, knob, key, own, value, ownAll) => {
    const { say, click } = mounted()
    scriptCreate('cr', { instance: instanceId, threshold: defId === 'rsi' ? 70 : 1, settings: [{ key, value }] })
    await applyOne(say, click, `alert me when the ${defId} is above that level with ${key} ${value}`)
    const row = srv.rows[0]
    expect(row).toMatchObject({ sym: 'AMD', indicator: address, scope: null })
    expect(row.params_json[knob]).toBe(value)
    expect(row.params_json[knob]).not.toBe(own)
    // every OTHER knob is still the chart's own value: exactly the chart's settings with the one asked knob changed
    expect(row.params_json).toEqual({ ...ownAll, [knob]: value })
    expect(row.instance_id).toBeNull()                                                  // not the chart's line: no instance link
    expect(srv.rows.some(r => r.sym === 'NVDA')).toBe(false)                            // the other chart's symbol never written
    expect(screen.getByTestId('agent-transcript').textContent).toMatch(new RegExp(`watched with ${knob} ${value} — not the ${knob} ${own} your chart draws`))
    await say('undo')
    await waitFor(() => expect(srv.rows).toEqual([]))
  }, 40000)

  it('settings equal to the chart\'s are no override: the instance link is kept', async () => {
    const { say, click } = mounted()
    scriptCreate('cl', { instance: 'inst:r', settings: [{ key: 'period', value: 14 }] })
    await applyOne(say, click, 'alert me when rsi 14 is above 70')
    expect(srv.rows[0]).toMatchObject({ instance_id: 'inst:r', params_json: { period: 14 } })
  }, 40000)

  it('both options together: RSI 7, only on the right chart', async () => {
    const { say, click } = mounted()
    scriptCreate('cr', { instance: 'inst:r', chartOnly: true, settings: [{ key: 'period', value: 7 }] })
    await applyOne(say, click, 'alert me when rsi 7 is above 70 only on the amd chart')
    expect(srv.rows).toMatchObject([{ sym: 'AMD', scope: 'cr', params_json: { period: 7 }, instance_id: null }])
    await say('undo')
    await waitFor(() => expect(srv.rows).toEqual([]))
  }, 40000)

  it('(2026-12-30) a member\'s own indicator is watched at every setting its chart copy holds, the ones that are not numbers too', async () => {
    const id = 'u_51a1000000e1'
    const installed = installUserDefinitions([{
      schemaVersion: 1, id, version: 1, meta: { name: 'Plan', shortName: 'Plan', category: 'Custom' }, placement: { target: 'price' },
      inputs: [{ key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 500 },
        { key: 'bench', label: 'Against', type: 'string', default: 'SPY', maxLength: 12 },
        { key: 'entry', label: 'Entry', type: 'float', step: 0.01, pick: 'price' }],
      compute: { kind: 'script', rev: 1, fn: `script:${id}`, source: "indicator({ outputs: { gap: {} }, compute(bar) { return { gap: 1 } } })" },
      plots: [{ key: 'gap', label: 'Gap', style: 'line', color: 'token:info', width: 1 }],
    }])
    expect(installed.errors).toEqual([])
    OWN = [{ instanceId: 'inst:own', defId: id, inputs: { length: 50, bench: 'QQQ', entry: 714.16 } }]
    CATALOG.push({ indicator: id, label: 'Plan', source: 'user', conditions: LEVELS, plots: [plot(`${id}.gap`, 'Plan', { length: 20 })] })
    try {
      const { say, click } = mounted()
      scriptCreate('cl', { instance: 'inst:own', threshold: 1 })
      await applyOne(say, click, 'alert me when my plan indicator is above 1')
      expect(srv.rows[0]).toMatchObject({ indicator: `${id}.gap`, instance_id: 'inst:own', params_json: { length: 50, bench: 'QQQ', entry: 714.16 } })
    } finally { OWN = []; CATALOG.pop(); uninstallUserDefinition(id) }
  }, 40000)

  const rsiSpec = () => (getDefinition('rsi')?.inputs || []).find(d => d.key === 'period')
  const REFUSALS = [
    ['an unknown knob', 'inst:r', [{ key: 'length', value: 7 }], /RSI alerts can be set by .* — not “length”\. Nothing was created/],
    ['a fractional period', 'inst:r', [{ key: 'period', value: 7.5 }], /can't be “7\.5” for a RSI alert — it takes a whole number/],
    ['a period below the definition\'s minimum', 'inst:r', [{ key: 'period', value: -3 }], /can't be “-3” for a RSI alert/],
    ['a period above the definition\'s maximum', 'inst:r', [{ key: 'period', value: 100000 }], /can't be “100000” for a RSI alert/],
    ['a word for a number', 'inst:b', [{ key: 'stddev', value: 'wide' }], /can't be “wide” for a BB upper alert — it takes a number/],
  ]
  it.each(REFUSALS)('%s is refused in plain words and nothing is posted', async (_name, instance, settings, why) => {
    if (_name.includes('maximum') && !Number.isFinite(rsiSpec()?.max)) return
    const { say } = mounted()
    scriptCreate('cl', { instance, settings })
    expect(await refusedNothingPosted(say, 'alert me when it is above 70 with those settings')).toMatch(why)
  }, 40000)

  it('a moving-average cross with settings is refused (its periods come from the two averages)', async () => {
    const [widgets, syms] = board()
    const ema = (id, period) => ({ instanceId: id, defId: 'movingAverage', inputs: { period, maType: 'ema', source: 'close' } })
    const { say, h } = p.mount(widgets.map(w => ({ ...w, opts: { settings: { ...bareSettings(), indicatorInstances: [ema('e9', 9), ema('e21', 21)] } } })), syms)
    h.indicatorAlerts = buildIndicatorAlertSource()
    p.st.envelopes.push((body) => p.env('propose', [{ action: 'indicatorAlert.create', target: libRef(body),
      args: { instance: 'e9', plot: 'ma_cross', condition: 'cross_above', threshold: null, crossWith: 'e21', trigger: null, timeframe: null, chartOnly: null, settings: [{ key: 'fast', value: 5 }], chart: chartRef(body, 'cl') } }]))
    const out = await refusedNothingPosted(say, 'alert me when the 5 ema crosses the 21')
    expect(out).toMatch(/A moving-average cross alert takes its periods from the two averages on the chart — change those averages instead. Nothing was created/)
  }, 40000)
})

// ── The instant path does not swallow the family's words ───────────────────────────────────────────────────────────
// No new phrase reader was added (phrase freeze). What must hold: an instant reading never arms a GLOBAL alert, or one on
// the chart's own settings, for a message that asked for one chart only or for other settings — it goes to the model.
describe('the existing instant reader leaves "only on this chart" / other settings to the model', () => {
  it.each([
    ['alert me when rsi is above 70 only on this chart'],
    ['alert me when rsi goes above 70 but only list it on this chart'],
    ['ping me if rsi 7 drops below 30'],
    ['alert me when the rsi with period 7 is above 70'],
  ])('"%s": no card that arms a global / own-settings alert without the model', async (text) => {
    const [widgets, syms] = board()
    const { say, h } = p.mount([{ ...widgets[0], w: 24 }], { 'N:cl': syms['N:cl'] })
    h.indicatorAlerts = buildIndicatorAlertSource()
    await say(text)
    // measured: each reaches the model (one turn) and no instant card is made
    expect(p.turns()).toBe(1)
    expect(screen.queryAllByTestId('agent-proposal')).toHaveLength(0)
    expect(srv.posts).toEqual([])
  }, 40000)
})

// ── The real host publishes the id the popover is mounted with (ChartWidget paneChartId / GridChartCell cell.id) ────────
describe('host.buildChartSource: alertScope is the popover\'s own chart id', () => {
  const adapter = (r) => ({ agent: { read: () => ({ symbol: 'NVDA', tf: 'D', cs: {}, stored: null, ...r }), view: () => null, commit: () => true } })
  it('a board chart: its widget id; an added chart tab: widget:tab (never the Agent ref widget~tab)', () => {
    const apis = new Map([['a', adapter({ chartId: 'w1', tabId: null })], ['b', adapter({ chartId: 'w2', tabId: 't9' })]])
    const src = buildChartSource({ chartApiById: { current: apis }, getWidgets: () => [{ id: 'w1', type: 'chart', x: 0, y: 0, w: 12, h: 10 }, { id: 'w2', type: 'chart', x: 12, y: 0, w: 12, h: 10 }] })
    expect(src.list().map(s => [s.ref, s.alertScope])).toEqual([['w1', 'w1'], ['w2~t9', 'w2:t9']])
  })
  it('a Multi Chart cell: the cell id', () => {
    const cells = [{ id: 'k1', sym: 'NVDA', tf: 'D' }, { id: 'k2', sym: 'AMD', tf: 'D' }]
    const grid = { cells: () => cells, shape: () => ({ rows: 1, cols: 2 }), selected: () => null }
    const apis = new Map([[GRID_BOARD_KEY, { agent: { gridBoard: grid } }], [gridCellKey('k1'), adapter({})], [gridCellKey('k2'), adapter({})]])
    const src = buildChartSource({ chartApiById: { current: apis }, getWidgets: () => [] })
    expect(src.list().map(s => [s.ref, s.alertScope])).toEqual([['k1', 'k1'], ['k2', 'k2']])
  })
})

// ── review (2), the runtime's own record: a global alert left behind is never booked as "nothing was left changed" ──────
describe('review (2) at the runtime: commitPlan records the kept global alert', () => {
  it('scope dropped + delete fails: not compensated, and the reason says a global alert was left', async () => {
    registerBuiltins()
    const CTX = { surface: 'charts' }
    const c = { ref: 'cl', label: 'Chart (NVDA)', symbol: 'NVDA', tf: 'D', alertScope: 'cl', cs: { indicatorInstances: [INSTANCES[0]] } }
    const src = buildIndicatorAlertSource()
    const h = { charts: { list: () => [c], read: (ref) => (ref === 'cl' ? c : null) },
      indicatorAlerts: { ...src, create: (b) => src.create({ ...b, scope: undefined }), remove: async () => { throw new Error('network down') } } }
    buildContext(h, CTX)
    await loadIndicatorAlerts(h, { force: true })
    const ops = [{ action: 'indicatorAlert.create', target: 'indicatorAlerts', args: { instance: 'inst:r', plot: null, condition: 'above', threshold: 70, crossWith: null, chart: 'cl', trigger: null, timeframe: null, chartOnly: true, settings: null } }]
    const env = await prepareOps(ops)
    const plan = planOps(collectTargets(h, ['indicatorAlertLibrary', 'indicatorAlert']), ops, env, CTX)
    expect(plan.ok).toBe(true)
    const res = await commitPlan(h, plan, { env, ctx: CTX })
    expect(res.ok).toBe(false)
    expect(res.compensated).toBe(false)
    expect(res.failed[0].reason).toMatch(/a global alert was left$/)
    expect(res.failed[0].reason).not.toMatch(/nothing was left changed/)
    expect(res.failed[0].say).toMatch(/A GLOBAL alert is now active on every chart/)
    expect(srv.rows).toMatchObject([{ sym: 'NVDA', scope: null }])
  })
})
