// SCAN CREATION — EDIT A SAVED SCREEN. Jan-1 beta priority 4: a member changes one of THEIR saved screens in place — adds,
// tightens or takes out conditions, changes its order — and it stays saved. No new action (a new one in the screener group
// put a legitimate four-group request one action over the routing budget): the planner composes the two it already has,
//   screener.run  {base: <the screen's id>, filters: <added / re-stated>, remove: <field keys taken out>, sort_field, …}
//   → screener.saveAs {over: <the same id>, name: null}
// The run is answered first (the member sees the changed screen's matches); the save is a proposal, PUTs ONLY the new
// definition, and its Undo puts the old one back. Model-directed: nothing here reads words.
//
// Every panel case runs through the REAL panel (capability-regression harness → testing/panelHarness: AgentPanel + useAgent +
// registry, planner, policy, runtime, receipts, Undo) with a scripted model plan. The variants are GENERATED over the
// family's axes (what is added × what is taken out × the order), and the stored definition after Apply is checked against
// an ORACLE written here from the rule itself — never against the code's own output. The saved-screen server is the
// harness's (PUT = the real route's merge of the body into the row).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { waitFor } from '@testing-library/react'
import { replay } from './qa/capabilityRegression/testing/run'
import { registerBuiltins } from './builtins'
import { getCapability, normalizeArgs, shapeError, manifestFor } from './capabilities'
import { planOps, collectTargets, prepareOps } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { _resetScreenerCache, loadSaved, loadMeta } from './capabilities/screener'
import { canonSpec } from './capabilities/savedScreens'
import { makeBoard } from './__fixtures__/board'
import { _resetAgentConfig } from './agentClient'

registerBuiltins()
const clone = (o) => JSON.parse(JSON.stringify(o))
// a stored screen carries more than its conditions: the Screener's view and columns ride along and must survive any edit
const MOMENTUM = { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'price', op: 'gt', min: 20 }], sort: { key: 'chg_pct_1m', dir: 'desc' }, view: 'table', columns: ['ticker', 'adr_pct', 'price'] }
const SCREENS = () => [
  { id: 7, name: 'Momentum Scan', spec: clone(MOMENTUM) },
  { id: 8, name: 'Pullback Scan', spec: { filters: [{ key: 'chg_pct', op: 'lt', max: 5 }] } },
  // a saved screen built on a proprietary rating (F-16): never run, edited or stripped by the Agent
  { id: 9, name: 'RS Leaders', spec: { filters: [{ key: 'rs_rank', op: 'gte', min: 90 }] } },
  // a screen whose condition lives inside an any-of group
  { id: 10, name: 'Either Scan', spec: { filters: [{ key: 'price', op: 'gt', min: 10 }], logic: { any: [{ key: 'adr_pct', op: 'gt', min: 6 }, { key: 'chg_pct_3m', op: 'gt', min: 40 }] } } },
]
const seed = () => ({ screens: SCREENS(), sortRows: true })
const F = (field, op, value) => ({ field, op, value, max: null, values: null })
const RUN = (args) => ({ action: 'screener.run', target: '$screener', args: { filters: [], sort_field: null, sort_dir: null, mode: 'new', show: null, as: null, within: null, logic: null, rank: null, base: null, remove: null, ...args } })
const OVER = (id = '7', name = null) => ({ action: 'screener.saveAs', target: '$savedScreenLibrary', args: { name, over: id } })
// the plan the model writes for "change my <screen>": run it with the changes, then save that run over it
const EDIT = (id, runArgs, saveId = id) => ({ disposition: 'propose', ops: [RUN({ base: id, ...runArgs }), OVER(saveId)] })
const PUTS = '^PUT /api/screener/saved-screens/'
const NO_WRITE = [PUTS, '^POST /api/screener/saved-screens', '^DELETE /api/screener/saved-screens']
const stored = (m, id = 7) => m.st.screens.find(s => String(s.id) === String(id))?.spec
const puts = (m) => m.p.st.calls.filter(c => c[0] === 'PUT' && String(c[1]).startsWith('/api/screener/saved-screens/'))
// the panel has no Undo button: the member says it (the newest change), exactly as in the product
const sayUndo = async (m) => { await m.say('undo that'); await m.p.idle() }

// ── the family's axes. Each ADD is the model's condition (screener.run's shape) and the wire condition it must store. ──
const ADDS = {
  none: { arg: [], wire: [] },
  newNumber: { arg: [F('days_to_earnings', 'gt', 5)], wire: [{ key: 'days_to_earnings', op: 'gt', min: 5 }] },
  tighten: { arg: [F('adr_pct', 'gt', 7)], wire: [{ key: 'adr_pct', op: 'gt', min: 7 }] },
  upperBound: { arg: [F('chg_pct', 'lte', 3)], wire: [{ key: 'chg_pct', op: 'lte', max: 3 }] },
  compare: { arg: [{ field: 'chg_pct_3m', op: 'gt_col', other: 'chg_pct_1m' }], wire: [{ key: 'chg_pct_3m', op: 'gt_col', other: 'chg_pct_1m' }] },
  // a list field in the member's own words: matched to the catalog's real value
  sector: { arg: [{ field: 'sector', op: 'in', value: null, max: null, values: ['technology'] }], wire: [{ key: 'sector', op: 'in', values: ['Technology'] }] },
}
const REMOVES = { none: null, price: ['price'] }
const ORDERS = { kept: null, threeMonth: { key: 'chg_pct_3m', dir: 'desc' }, earliestEarnings: { key: 'days_to_earnings', dir: 'asc' } }

/** THE ORACLE: the rule, written out (not the code's): each stored condition in its place — dropped when its key is taken
 *  out, REPLACED in place when the request re-states its field — then the new conditions; the new order or the stored one;
 *  every other stored key exactly as it was. */
function oracle(storedSpec, addWire, remove, order) {
  const restated = new Map(addWire.map(f => [f.key, f]))
  const kept = storedSpec.filters.filter(f => !(remove || []).includes(f.key)).map(f => restated.get(f.key) || f)
  const fresh = addWire.filter(f => !storedSpec.filters.some(g => g.key === f.key))
  return { ...clone(storedSpec), filters: [...kept, ...fresh], sort: order || storedSpec.sort }
}

const VARIANTS = []
for (const [a, add] of Object.entries(ADDS)) for (const [r, remove] of Object.entries(REMOVES)) for (const [o, order] of Object.entries(ORDERS)) {
  if (a === 'none' && r === 'none' && o === 'kept') continue          // no change asked: a negative control below
  VARIANTS.push([`add ${a} · take out ${r} · order ${o}`, add, remove, order])
}
const runArgsOf = (add, remove, order) => ({ filters: add.arg, remove, sort_field: order?.key ?? null, sort_dir: order?.dir ?? null })

describe('edit a saved screen — generated over the family (add × take out × order), through the real panel', () => {
  it('the generator covers every axis value', () => {
    expect(VARIANTS.length).toBe(Object.keys(ADDS).length * Object.keys(REMOVES).length * Object.keys(ORDERS).length - 1)
  })
  it.each(VARIANTS)('%s: the run answers, the save is proposed (nothing written); Apply stores exactly the oracle (PUT carries only the spec); Undo puts the old one back', async (label, add, remove, order) => {
    const m = await replay({ board: 'SCAN', seed: seed(), steps: [{
      say: `change my momentum scan (${label})`,
      // a write to a member's saved screen is ALWAYS a proposal, even when the model says apply; the card names the screen
      model: { ...EDIT('7', runArgsOf(add, remove, order)), disposition: 'apply' },
      expect: { proposal: true, unchanged: true, proposalSays: ['Momentum Scan'], says: ['Momentum Scan'], noCalls: NO_WRITE },
      approve: true,
      afterApprove: { receipt: true, undoable: true, writes: [`${PUTS}7 \\{"spec":`], screens: { include: ['Momentum Scan'] } },
    }] }, label)
    const want = oracle(MOMENTUM, add.wire, remove, order)
    expect(canonSpec(stored(m)), `${label}: the stored definition`).toBe(canonSpec(want))
    expect(puts(m)).toHaveLength(1)
    expect(Object.keys(puts(m)[0][2])).toEqual(['spec'])                                      // never the name, never publication
    expect(m.st.screens.map(s => s.name)).toEqual(SCREENS().map(s => s.name))               // nothing else touched or created
    for (const s of SCREENS().filter(x => x.id !== 7)) expect(canonSpec(stored(m, s.id)), `screen ${s.id} untouched`).toBe(canonSpec(s.spec))
    await sayUndo(m)
    await waitFor(() => expect(canonSpec(stored(m))).toBe(canonSpec(MOMENTUM)))
    expect(puts(m)).toHaveLength(2)
  }, 40000)
})

describe('the edit across turns, and the edited screen is the saved screen from then on', () => {
  it('run with a change → refine (take one out) → "save it over my momentum scan": the refinement keeps where it came from', async () => {
    const m = await replay({ board: 'SCAN', seed: seed(), steps: [
      { say: 'run my momentum scan with ADR over 7', model: { ops: [RUN({ base: '7', filters: [F('adr_pct', 'gt', 7)] })] },
        expect: { unchanged: true, says: ['Momentum Scan'], noCalls: NO_WRITE } },
      { say: 'now without the price filter', model: { ops: [RUN({ mode: 'refine', remove: ['price'] })] },
        expect: { unchanged: true, noCalls: NO_WRITE } },
      { say: 'save that over my momentum scan', model: { disposition: 'propose', ops: [OVER('7')] },
        expect: { proposal: true, proposalSays: ['Momentum Scan', 'ADR'], noCalls: NO_WRITE }, approve: true,
        afterApprove: { receipt: true, writes: [`${PUTS}7`] } },
      // a later run built on the saved screen (base) reads its STORED definition: the edit, not the old one
      { say: 'run my momentum scan but only names under 100 dollars', model: { ops: [RUN({ base: '7', filters: [F('price', 'lt', 100)] })] },
        expect: { says: ['Momentum Scan'], noCalls: [PUTS], reads: ['screen\\.run.*"key":"adr_pct","op":"gt","min":7'] } },
    ] }, 'across turns')
    expect(canonSpec(stored(m))).toBe(canonSpec({ ...MOMENTUM, filters: [{ key: 'adr_pct', op: 'gt', min: 7 }] }))
    // ADR > 7 and price < 100 → T07..T18 in the fixture universe (no $20 floor any more)
    const ran = (m.st.screenRows || []).map(r => r.ticker)
    expect(ran).toEqual(expect.arrayContaining(['T07', 'T18']))
    expect(ran).not.toContain('T06')                                    // ADR exactly 7: out under the tightened condition
  }, 40000)

  it('an edit composes onto an any-of group (the group is kept, the new condition ANDed beside it)', async () => {
    const m = await replay({ board: 'SCAN', seed: seed(), steps: [{
      say: 'add earnings more than 5 days out to my either scan',
      model: EDIT('10', { filters: [F('days_to_earnings', 'gt', 5)] }),
      expect: { proposal: true, unchanged: true, proposalSays: ['Either Scan'] }, approve: true,
      afterApprove: { receipt: true, writes: [`${PUTS}10`] },
    }] }, 'group kept')
    const s = SCREENS().find(x => x.id === 10).spec
    expect(canonSpec(stored(m, 10))).toBe(canonSpec({ ...s, filters: [...s.filters, { key: 'days_to_earnings', op: 'gt', min: 5 }] }))
  }, 40000)
})

describe('negative controls: nothing is written', () => {
  const refused = (label, plan, says, before = []) => it(label, async () => {
    const m = await replay({ board: 'SCAN', seed: seed(), steps: [...before, {
      say: `edit a scan (${label})`, model: plan,
      expect: { proposal: false, unchanged: true, noCalls: NO_WRITE, says },
    }] }, label)
    expect(m.st.screens).toEqual(SCREENS())
  }, 40000)
  refused('taking out a condition the screen does not have', EDIT('7', { remove: ['days_to_earnings'] }), ['has no Days to earnings condition', 'ADR'])
  refused('taking out every condition (it would match every stock)', EDIT('7', { remove: ['adr_pct', 'price'] }), ['no conditions'])
  refused('the same field both taken out and changed', EDIT('7', { filters: [F('price', 'gt', 50)], remove: ['price'] }), ['both removed and changed'])
  refused('a field the Screener does not have (never invented)', EDIT('7', { filters: [F('made_up_field', 'gt', 1)] }), ['no field'])
  refused('a comparison the Screener does not have', EDIT('7', { filters: [F('adr_pct', 'above', 7)] }), ["isn't a Screener comparison"])
  refused('an order on a field the Screener does not have', EDIT('7', { sort_field: 'made_up_field', sort_dir: 'desc' }), ['no field'])
  refused('RS Rank (a proprietary rating, F-16): not added, the public alternative named', EDIT('7', { filters: [F('rs_rank', 'gte', 90)] }), ["can't screen on UCT's proprietary ratings"])
  refused('RS Rank as the order: refused the same way', EDIT('7', { sort_field: 'rs_rank', sort_dir: 'desc' }), ["can't screen on UCT's proprietary ratings"])
  refused('a saved screen built on a rating is never edited (nor stripped)', EDIT('9', { filters: [F('price', 'gt', 10)] }), ['RS Leaders', 'proprietary ratings'])
  refused('a condition inside an any-of group is not taken apart', EDIT('10', { remove: ['adr_pct'] }), ['any / none group'])
  refused('a screen that is not theirs / not there', EDIT('99', { filters: [F('price', 'gt', 10)] }), ["couldn't find that saved screen"])
  refused('taking a condition out of nothing (a new screen with no base)', { ops: [RUN({ filters: [F('price', 'gt', 10)], remove: ['adr_pct'] })] }, ['needs a screen to take it from'])
  refused('saved over a DIFFERENT screen than the one it was built from', EDIT('8', { filters: [F('price', 'gt', 10)] }, '7'), ["wasn't built from “Momentum Scan”"])
  refused('the same definition again: run, then nothing to save', EDIT('7', {}), ['already has exactly this definition'])
  refused('a new name with over (a rename is its own change)', { disposition: 'propose', ops: [RUN({ base: '7', filters: [F('price', 'gt', 30)] }), OVER('7', 'Momentum 2')] }, ['keeps its name'])
  // ⛔ the stale-last hazard: an earlier, unrelated screen is the conversation's last; this turn's edit run FAILS — the save
  // must never write that older screen over the member's saved one
  refused('an edit whose run fails never saves the older last screen over it', EDIT('7', { filters: [F('made_up_field', 'gt', 1)] }), ['no field', "wasn't built from “Momentum Scan”"],
    [{ say: 'find stocks with ADR above 9', model: { ops: [RUN({ filters: [F('adr_pct', 'gt', 9)] })] }, expect: { unchanged: true } }])
})

// ── capability level: the compare-and-set, the starter rule and Undo's guard (the harness server has no starters) ──
describe('screener.saveAs over, at the capability level', () => {
  let server, calls, host
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } })
  beforeEach(() => {
    // the fixture board first (as agentSavedScreens.test.jsx): building it starts the screener's caches clean
    host = makeBoard([]).host
    _resetScreenerCache()
    _resetAgentConfig()               // the panel cases above armed the server's scan gateway: these run on the Screener's own routes
    calls = []
    server = { saved: SCREENS().slice(0, 2), starters: [{ id: 'starter_uct_50', name: 'UCT 50', spec: { filters: [{ key: 'adr_pct', op: 'gte', min: 4 }] } }] }
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const u = String(url); const m = (init.method || 'GET').toUpperCase(); const body = init.body ? JSON.parse(init.body) : null
      calls.push([m, u, body])
      if (u.startsWith('/api/screener/fields')) return json({ fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }, { key: 'price', label: 'Price', type: 'range', unit: '$' }, { key: 'chg_pct_1m', label: 'Change 1M', type: 'range', unit: '%' }] })
      if (u === '/api/screener/scan') return json({ total: 3, rows: [{ ticker: 'AAA' }], snapshot_date: '2026-10-07' })
      if (u === '/api/screener/saved-screens' && m === 'GET') return json({ saved: server.saved, starters: server.starters })
      if (u === '/api/screener/saved-screens' && m === 'POST') { const row = { id: 100 + server.saved.length, name: body.name, spec: body.spec }; server.saved.push(row); return json(row) }
      const mm = /^\/api\/screener\/saved-screens\/(\d+)$/.exec(u)
      if (mm && m === 'PUT') { const row = server.saved.find(s => s.id === Number(mm[1])); if (!row) return json({ detail: 'not found' }, 404); Object.assign(row, body); return json(row) }
      return json({})
    })
  })
  afterEach(() => { vi.restoreAllMocks() })
  const run = async (base, filters) => {
    await loadMeta(); await loadSaved({ force: true })
    await getCapability('screener.run').answer(null, { filters, sort_field: null, sort_dir: null, mode: 'new', show: 5, as: null, within: null, logic: null, rank: null, base, remove: null })
  }
  const plan = async (ops) => {
    await loadSaved({ force: true })
    const env = await prepareOps(ops)
    return { host, env, p: planOps(collectTargets(host, ['savedScreens']), ops, env, { surface: 'charts' }) }
  }
  const op = (over, name = null) => ({ action: 'screener.saveAs', target: 'screens', args: { name, over } })
  const writes = () => calls.filter(c => c[0] !== 'GET' && c[1].startsWith('/api/screener/saved-screens'))

  it('a plan written before `over` existed is still a new screen (absentAsNull)', async () => {
    await run(null, [F('adr_pct', 'gt', 6)])
    const { host, env, p } = await plan([{ action: 'screener.saveAs', target: 'screens', args: { name: 'New One' } }])
    expect((await commitPlan(host, p, { env })).ok).toBe(true)
    expect(writes().map(c => c[0])).toEqual(['POST'])
  })
  it('a UCT starter is refused, with a new screen offered; nothing written', async () => {
    await run('starter_uct_50', [F('price', 'gt', 10)])
    const { p } = await plan([op('starter_uct_50')])
    expect(p.refusals[0].reason).toMatch(/starter screens can't be changed — I can save this as a new screen/)
    expect(writes()).toHaveLength(0)
  })
  it('compare-and-set: the screen changed after the plan (the Screener\'s own Save) → refused at Apply, nothing overwritten', async () => {
    await run('7', [F('price', 'gt', 50)])
    const { host, env, p } = await plan([op('7')])
    expect(decideMode('apply', p)).toBe('propose')
    server.saved[0].spec = { ...server.saved[0].spec, filters: [{ key: 'adr_pct', op: 'gt', min: 3 }] }
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(false)
    expect(writes()).toHaveLength(0)
    expect(server.saved[0].spec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 3 }])
  })
  it('Undo is refused once the screen was changed again elsewhere (the newer edit is never overwritten)', async () => {
    await run('7', [F('price', 'gt', 50)])
    const { host, env, p } = await plan([op('7')])
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    expect(server.saved[0].spec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'price', op: 'gt', min: 50 }])
    server.saved[0].spec = { ...server.saved[0].spec, filters: [{ key: 'price', op: 'gt', min: 99 }] }
    await loadSaved({ force: true })
    const u = await undoEntry(host, res.undo)
    expect(u.ok).toBe(false)
    // refused by Undo's own guard (the definition is part of the fingerprint), before any write is attempted
    expect(u.reason).toMatch(/has changed since I made that change/)
    expect(server.saved[0].spec.filters).toEqual([{ key: 'price', op: 'gt', min: 99 }])
    expect(writes().filter(c => c[0] === 'PUT')).toHaveLength(1)
  })
})

// ── the BROWSER twin of tests/test_uct_agent_args_live_shapes.py (the agentW11RepairA pattern): the same list, one file ──
describe('edit a saved screen — live args shapes (browser twin of the server test, one shared list)', () => {
  const LIVE = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../tests/fixtures/agent_edit_saved_live_shapes.json'), 'utf8'))
  const CTX = { surface: 'charts' }
  const OK = LIVE.groups.flatMap(g => g.ok.map(shape => [`${g.action} ${JSON.stringify(shape)}`, g.action, shape, g.want]))
  it('the shared list is not empty', () => { expect(OK.length).toBeGreaterThanOrEqual(10); expect(LIVE.refuse.length).toBeGreaterThanOrEqual(5) })
  it.each(OK)('%s expands to the schema\'s own shape', (_l, action, shape, want) => {
    const { args } = normalizeArgs(action, shape)
    expect(args).toEqual(want)
    expect(shapeError(action, args, CTX)).toBeFalsy()
  })
  it.each(LIVE.refuse.map(c => [`${c.action} ${JSON.stringify(c.args)}`, c]))('%s still refuses', (_l, c) => {
    expect(shapeError(c.action, normalizeArgs(c.action, c.args).args, CTX)).toBeTruthy()
  })
  it('the manifest carries the new arguments; every hint stays under the shared cap', () => {
    const by = Object.fromEntries(manifestFor(CTX).map(c => [c.name, c]))
    expect(by['screener.run'].args.properties.remove).toEqual({ type: ['array', 'null'], items: { type: 'string' } })
    expect(by['screener.saveAs'].args.properties.over).toEqual({ type: ['string', 'null'] })
    for (const n of ['screener.run', 'screener.saveAs', 'screener.runSaved']) expect(String(by[n].hints).length, n).toBeLessThanOrEqual(1000)
  })
})
