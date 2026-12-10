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
import { waitFor, fireEvent, screen } from '@testing-library/react'
import { replay } from './qa/capabilityRegression/testing/run'
import { registerBuiltins } from './builtins'
import { getCapability, getTargetKind, normalizeArgs, shapeError, manifestFor } from './capabilities'
import { planOps, collectTargets, prepareOps } from './executor'
import { decideMode } from './policy'
import { commitPlan, undoEntry } from './runtime'
import { _resetScreenerCache, loadSaved, loadMeta, savedSpecFrom, lastScreenNow } from './capabilities/screener'
import { canonSpec, STALE_EDIT, UNDO_STALE } from './capabilities/savedScreens'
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
  // must never write that older screen over the member's saved one. Since master's SC-5 (#3868) the save is refused FIRST by
  // its this-request-didn't-run guard (screenFailedThisTurn, ahead of the save-over checks), in its own sentence
  refused('an edit whose run fails never saves the older last screen over it', EDIT('7', { filters: [F('made_up_field', 'gt', 1)] }), ['no field', "The screen in this request didn't run, so I won't save the earlier one"],
    [{ say: 'find stocks with ADR above 9', model: { ops: [RUN({ filters: [F('adr_pct', 'gt', 9)] })] }, expect: { unchanged: true } }])
})

// ── the member's sentences, rendered by the real panel (AUDIT-1 conditions 2, 3 and 6) ──
describe('what the member is told when the screen moved or the save did not land as proposed', () => {
  const transcript = () => screen.getByTestId('agent-transcript').textContent
  const apply = async (m) => { fireEvent.click(screen.getAllByRole('button', { name: 'Apply' }).at(-1)); await m.p.idle() }
  const proposed = () => replay({ board: 'SCAN', seed: seed(), steps: [{
    say: 'tighten my momentum scan to ADR over 7', model: EDIT('7', { filters: [F('adr_pct', 'gt', 7)] }),
    expect: { proposal: true, unchanged: true, proposalSays: ['Momentum Scan'], noCalls: NO_WRITE },
  }] }, 'proposed')

  it('the stored screen changed between the proposal and Apply (its columns only): nothing written, told it changed since the proposal and to ask again', async () => {
    const m = await proposed()
    m.st.screens = m.st.screens.map(x => (x.id === 7 ? { ...x, spec: { ...x.spec, columns: ['ticker'] } } : x))
    await apply(m)
    // the approval binding re-reads the screens before Apply and refuses first (its drift covers the whole stored spec:
    // approvalState); the commit's own compare-and-set (STALE_EDIT) covers a change that lands after that re-read — pinned
    // at the capability level below
    await waitFor(() => expect(transcript()).toMatch(/That proposal can’t run as you approved it — what it acts on has changed since I showed it to you — so nothing was changed — ask again/))
    expect(puts(m)).toHaveLength(0)
    expect(stored(m).columns).toEqual(['ticker'])
  }, 40000)

  it('the screen changed after the Agent saved it: Undo refuses visibly and never overwrites it', async () => {
    const m = await proposed()
    await apply(m)
    await waitFor(() => expect(puts(m)).toHaveLength(1))
    m.st.screens = m.st.screens.map(x => (x.id === 7 ? { ...x, spec: { ...x.spec, columns: ['ticker'] } } : x))
    await sayUndo(m)
    await waitFor(() => expect(transcript()).toMatch(/“Momentum Scan” changed after I saved it, so Undo won't overwrite it\. Nothing was undone\./))
    expect(puts(m)).toHaveLength(1)
    expect(stored(m).columns).toEqual(['ticker'])
  }, 40000)

  // AUDIT-1 surviving mutant (savedScreens.fingerprintFor: the respec fingerprint made name-only). The commit's own
  // compare-and-set re-reads the server and refuses with the same sentence, so outcome-only assertions cannot see the
  // mutant; what tells them apart is WHERE the refusal comes from: Undo's own guard (the definition is in the fingerprint)
  // refuses on what the member's list already shows, before UCT is asked anything. Name-only → the guard passes and the
  // refusal needs a server round trip.
  it('the member changed its FILTERS (same name) after the Agent saved it: "undo" is refused by Undo’s own guard, nothing asked of UCT, their definition byte-identical', async () => {
    const m = await proposed()
    await apply(m)
    await waitFor(() => expect(puts(m)).toHaveLength(1))
    const theirs = { ...clone(stored(m)), filters: [{ key: 'price', op: 'gt', min: 99 }] }
    m.st.screens = m.st.screens.map(x => (x.id === 7 ? { ...x, spec: clone(theirs) } : x))
    await loadSaved({ force: true })                          // the member's Screener edit, as the Agent's list now holds it
    const from = m.p.st.calls.length
    await sayUndo(m)
    await waitFor(() => expect(transcript()).toMatch(/“Momentum Scan” changed after I saved it, so Undo won't overwrite it\. Nothing was undone\./))
    expect(JSON.stringify(stored(m))).toBe(JSON.stringify(theirs))
    expect(puts(m)).toHaveLength(1)
    expect(m.p.st.calls.slice(from).filter(c => String(c[1]).startsWith('/api/screener/saved-screens')).map(c => `${c[0]} ${c[1]}`)).toEqual([])
  }, 40000)

  it('the server stored something other than what was sent: told it did not save as proposed; Undo is not offered blindly', async () => {
    const m = await proposed()
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if ((init.method || 'GET').toUpperCase() === 'PUT' && String(url).startsWith('/api/screener/saved-screens/')) {
        const b = JSON.parse(init.body); b.spec = { ...b.spec, filters: b.spec.filters.slice(1) }
        return real(url, { ...init, body: JSON.stringify(b) })
      }
      return real(url, init)
    })
    await apply(m)
    await waitFor(() => expect(transcript()).toMatch(/“Momentum Scan” didn't save as proposed: the Screener now holds a different definition than the one I sent, so I won't offer Undo for it/))
    const n = puts(m).length
    await sayUndo(m)
    expect(puts(m)).toHaveLength(n)                                     // nothing restored over it
    globalThis.fetch = real
  }, 40000)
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
      // the latest-session measures (sessionMeasures.js) — made-up values
      if (u === '/api/agent/session-stats') return json({ session: '2026-10-07', rows: { AAA: { dollar_volume: 20000000, volume: 1000000, close: 20 } } })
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

  // ── AUDIT-1 S16 / S15 / S18 (NO-GO at bc22d8083e): the save-OVER path's own refusals, and landed() for a respec ──
  const MINE7 = { id: '7', name: 'Momentum Scan', spec: clone(MOMENTUM) }
  it('S16: a save OVER a saved screen of a last screen the Screener cannot hold (a latest-session condition) is REFUSED — never a broader screen', () => {
    // the last screen was built from screen 7 and carries a latest-session condition (`post`): saving it would drop that
    const st = { loaded: true, last: { filters: [{ key: 'price', op: 'gt', min: 10 }], post: [{ key: 'dollar_volume_1d', op: 'gt', min: 1e7 }] }, lastFrom: '7', mine: [MINE7], starters: [], op: null }
    const why = getCapability('screener.saveAs').check(st, { name: null, over: '7' })
    expect(why).toMatch(/can’t hold yet — saving it would drop that condition/)
    // the same last screen saved as a NEW screen is refused the same way (the two paths share the one rule)
    expect(getCapability('screener.saveAs').check(st, { name: 'X', over: null })).toBe(why)
    // control: the same save-over of an expressible last screen passes this rule
    expect(getCapability('screener.saveAs').check({ ...st, last: { filters: [{ key: 'price', op: 'gt', min: 10 }] } }, { name: null, over: '7' })).toBeNull()
  })
  it('S15: a second saved-screen change in ONE plan, on the save-over path, is refused (one at a time) — nothing written', async () => {
    await run('7', [F('price', 'gt', 50)])
    const { p } = await plan([op('7'), op('7')])
    expect(p.ok).toBe(false)
    expect(p.refusals.map(r => r.reason)).toContain('One saved-screen change at a time — ask for the next one after this.')
    expect(writes()).toHaveLength(0)
  })
  // ── AUDIT-1 P2: the lenient `pending: true` mark (values not read yet) is a transient — never written into a SAVED screen ──
  it('P2: savedSpecFrom stores a ran filter carrying `pending` WITHOUT the mark — every other key kept, deep-equal', () => {
    const marked = { key: 'sector', op: 'in', values: ['Zq Widgets', 'Zq Gadgets'], pending: true }
    const { spec } = savedSpecFrom(clone(MOMENTUM), { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }, marked], sort: { key: 'chg_pct_1m', dir: 'desc' } })
    const { pending, ...rest } = marked
    expect(pending).toBe(true)
    expect(spec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 5 }, rest])
    expect(spec.filters.every(f => !('pending' in f))).toBe(true)
    expect(marked.pending).toBe(true)                                   // the ran filter itself is not mutated
  })
  it('P2 (save-over path): a last screen holding a `pending` filter is saved over the screen with no `pending` anywhere in the stored spec', () => {
    const st = { loaded: true, last: { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'sector', op: 'in', values: ['Zq Widgets'], pending: true }], sort: { key: 'chg_pct_1m', dir: 'desc' } }, lastFrom: '7', mine: [MINE7], starters: [], op: null }
    const out = getCapability('screener.saveAs').apply(st, { name: null, over: '7' })
    expect(out.op.respec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'sector', op: 'in', values: ['Zq Widgets'] }])
    expect(JSON.stringify(out.op.respec)).not.toMatch(/pending/)
  })
  it('S15 (unit): save-over with a change already planned on the library → the one-at-a-time refusal', () => {
    const st = { loaded: true, last: { filters: [{ key: 'price', op: 'gt', min: 50 }] }, lastFrom: '7', mine: [MINE7], starters: [], op: { create: { name: 'Y', spec: {} } } }
    expect(getCapability('screener.saveAs').check(st, { name: null, over: '7' })).toBe('One saved-screen change at a time — ask for the next one after this.')
  })
  it('S18: landed() for a respec is the READ-BACK — a stored definition that is not the one sent has NOT landed (runtime: "did not take effect" / compensation not reversed)', () => {
    const kind = getTargetKind('savedScreens')
    const sent = { filters: [{ key: 'adr_pct', op: 'gt', min: 5 }], sort: { key: 'chg_pct_1m', dir: 'desc' }, view: 'table', columns: ['ticker'] }
    const read = (spec) => ({ mine: [{ id: '7', name: 'Momentum Scan', spec }], starters: [] })
    expect(kind.landed(read(clone(sent)), { id: '7', respec: sent })).toBe(true)
    expect(kind.landed(read(clone(MOMENTUM)), { id: '7', respec: sent })).toBe(false)                 // the old definition still stored
    expect(kind.landed(read({ ...clone(sent), columns: ['ticker', 'price'] }), { id: '7', respec: sent })).toBe(false)   // any part differs
    expect(kind.landed({ mine: [], starters: [] }, { id: '7', respec: sent })).toBe(false)             // the screen is gone
  })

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
    expect(res.failed[0].say).toBe(STALE_EDIT('Momentum Scan'))
    expect(writes()).toHaveLength(0)
    expect(server.saved[0].spec.filters).toEqual([{ key: 'adr_pct', op: 'gt', min: 3 }])
  })
  it.each([
    ['its columns only', (sp) => ({ ...sp, columns: ['ticker'] })],
    ['its view only', (sp) => ({ ...sp, view: 'cards' })],
    ['its order only', (sp) => ({ ...sp, sort: { key: 'price', dir: 'asc' } })],
  ])('the compared fingerprint is the WHOLE stored spec: a change to %s between plan and Apply → no PUT', async (_w, change) => {
    await run('7', [F('price', 'gt', 50)])
    const { host, env, p } = await plan([op('7')])
    server.saved[0].spec = change(server.saved[0].spec)
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(false)
    expect(res.failed[0].say).toBe(STALE_EDIT('Momentum Scan'))
    expect(writes()).toHaveLength(0)
  })
  it('the CAS re-read is the LAST server call before the PUT (nothing else between them), and the read-back comes right after', async () => {
    await run('7', [F('price', 'gt', 50)])
    const { host, env, p } = await plan([op('7')])
    const from = calls.length
    expect((await commitPlan(host, p, { env })).ok).toBe(true)
    expect(calls.slice(from).map(c => `${c[0]} ${c[1]}`)).toEqual(['GET /api/screener/saved-screens', 'PUT /api/screener/saved-screens/7', 'GET /api/screener/saved-screens'])
  })
  it('READ BACK: the server stores something other than what was sent → the member is told; no Undo is offered', async () => {
    await run('7', [F('price', 'gt', 50)])
    const { host, env, p } = await plan([op('7')])
    const put = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if ((init.method || 'GET').toUpperCase() === 'PUT') { const b = JSON.parse(init.body); delete b.spec.columns; return put(url, { ...init, body: JSON.stringify(b) }) }
      return put(url, init)
    })
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(false)
    expect(res.undo).toBe(null)
    expect(res.failed[0].say).toMatch(/^“Momentum Scan” didn't save as proposed: the Screener now holds a different definition than the one I sent, so I won't offer Undo for it/)
    expect(res.failed[0].say).toMatch(/could not be reversed/)                    // the write that landed is said to stay
  })
  // AUDIT-1 surviving mutant (screener.withoutConditions: the `post` list not filtered). A measure condition (checked after
  // the Screener's own filters) taken out must leave the spec that RUNS and the one SAVED — not only the engine filters.
  it('"take the latest-session dollar volume out": a measure-only condition leaves the spec that runs, the reply and the saved spec', async () => {
    // screen 8 (no Price condition: a Price beside a latest-session measure is re-checked as Close (latest session) — a
    // separate finding, reported, not pinned here)
    await run('8', [F('dollar_volume_1d', 'gt', 10000000)])
    expect((lastScreenNow().spec.post || []).map(f => f.key)).toContain('dollar_volume_1d')
    const reply = await getCapability('screener.run').answer(null, { filters: [], sort_field: null, sort_dir: null, mode: 'refine', show: 5, as: null, within: null, logic: null, rank: null, base: null, remove: ['dollar_volume_1d'] })
    const said = typeof reply === 'string' ? reply : reply?.text
    expect(lastScreenNow().spec.post || []).toEqual([])
    expect(JSON.stringify(lastScreenNow().spec)).not.toMatch(/dollar_volume_1d/)
    expect(said).not.toMatch(/Dollar Volume/i)
    const { host, env, p } = await plan([op('8')])
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    expect(JSON.stringify(server.saved[1].spec)).not.toMatch(/dollar_volume_1d/)
    expect(server.saved[1].spec).toEqual(SCREENS()[1].spec)
  })

  // DEFECT (found writing the test above): a Price condition beside a latest-session measure is checked on the session's
  // close (settleClock swaps it into `post` as close_1d) — and the swap stayed in the screen after the measure was taken
  // out, so the save over the screen was refused (S16: "a latest-session condition") though none was left, and "take the
  // price out" found no Price condition. Taking the last measure out puts the member's own Price condition back.
  it('a measure taken out of a screen with a Price condition: the Price condition is the member’s again, and the save over it is NOT refused', async () => {
    await run('7', [F('dollar_volume_1d', 'gt', 10000000)])
    expect((lastScreenNow().spec.post || []).map(f => f.key).sort()).toEqual(['close_1d', 'dollar_volume_1d'])   // one clock while it runs
    await getCapability('screener.run').answer(null, { filters: [], sort_field: null, sort_dir: null, mode: 'refine', show: 5, as: null, within: null, logic: null, rank: null, base: null, remove: ['dollar_volume_1d'] })
    expect(lastScreenNow().spec.post || []).toEqual([])
    expect(lastScreenNow().spec.filters).toEqual(MOMENTUM.filters)
    const { host, env, p } = await plan([op('7')])
    expect(p.refused || []).toEqual([])
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    expect(canonSpec(server.saved[0].spec)).toBe(canonSpec(MOMENTUM))
  })
  it('"take the price out" while a measure is in the screen removes the Price condition checked on the session close', async () => {
    await run('7', [F('dollar_volume_1d', 'gt', 10000000)])
    const reply = await getCapability('screener.run').answer(null, { filters: [], sort_field: null, sort_dir: null, mode: 'refine', show: 5, as: null, within: null, logic: null, rank: null, base: null, remove: ['price'] })
    expect(typeof reply === 'string' ? reply : reply?.text).not.toMatch(/has no Price condition/)
    expect(JSON.stringify(lastScreenNow().spec)).not.toMatch(/"(price|close_1d)"/)
    expect((lastScreenNow().spec.post || []).map(f => f.key)).toEqual(['dollar_volume_1d'])
  })

  // AUDIT-1 surviving mutant (savedSpecFrom: the stored `sort` deleted instead of set to null). Every reader treats the two
  // alike (api scan/spec.py drops a None key; query.py `spec.get("sort") or {}`; useScreenSpec loads a sort only when one is
  // set), so the shape is the contract pinned: a stored screen keeps its key, and the screen then runs unordered.
  it('saving over a screen that HAD a sort from a run with none stores sort: null (the key kept), and the screen then runs unordered', async () => {
    const { spec, changes } = savedSpecFrom(clone(MOMENTUM), { filters: clone(MOMENTUM.filters), sort: null })
    expect('sort' in spec).toBe(true)
    expect(spec.sort).toBe(null)
    expect(changes.order).toBe('no order')
    expect(spec).toEqual({ ...clone(MOMENTUM), sort: null })
    server.saved[0].spec = spec
    await loadMeta(); await loadSaved({ force: true })
    calls.length = 0
    await getCapability('screener.runSaved').answer(null, { screen: '7', show: 5, as: null, compare: null, date: null })
    const scan = calls.find(c => c[1] === '/api/screener/scan')
    expect(scan, 'the screen ran').toBeTruthy()
    expect(scan[2].sort).not.toEqual(MOMENTUM.sort)                    // the old order is gone: the Agent's own unordered default
    expect(scan[2].sort).toEqual({ key: 'market_cap', dir: 'desc' })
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
    expect(u.reason).toBe("“Momentum Scan” changed after I saved it, so Undo won't overwrite it. Nothing was undone.")
    expect(server.saved[0].spec.filters).toEqual([{ key: 'price', op: 'gt', min: 99 }])
    expect(writes().filter(c => c[0] === 'PUT')).toHaveLength(1)
  })

  // ── A WRITE THAT LANDED is never called "nothing changed": the read-back after a successful PUT can fail (GET 5xx or the
  // network), and a PUT that never got an answer may still have been written. An HTTP error ANSWER stays a clean failure. ──
  const EDITED = [{ key: 'adr_pct', op: 'gt', min: 5 }, { key: 'price', op: 'gt', min: 50 }]
  const UNCONFIRMED_SAVE = "“Momentum Scan” was saved, but I couldn't read it back to confirm it. Open it in the Screener to check."
  const UNCONFIRMED_UNDO = "“Momentum Scan” was restored, but I couldn't read it back to confirm it. Open it in the Screener to check."
  // the harness server, with ONE fault armed: `afterPut` fails the next GET after a successful PUT; `put` fails the next PUT
  const arm = (fault) => {
    const real = globalThis.fetch
    let armed = true; let putDone = false; let faulted = false; let readFailed = false
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const m = (init.method || 'GET').toUpperCase(); const u = String(url)
      // `readAfter`: the next list read AFTER the faulted PUT fails too (the read-back can't say what was stored)
      if (fault.readAfter && faulted && !readFailed && m === 'GET' && u === '/api/screener/saved-screens') {
        readFailed = true; calls.push([m, u, null])
        if (fault.readAfter === 'network') throw new TypeError('Failed to fetch')
        return json({ detail: 'upstream' }, 502)
      }
      if (armed && m === 'PUT' && fault.put) {
        armed = false; faulted = true
        // an HTTP answer: `httpNNN` (the server did not write) or `httpNNNAfterWrite` (it wrote, then the answer was an error);
        // `httpNNNOther`: the row ends up holding NEITHER the old nor the new state (another write raced it), then the error
        const h = /^http(\d{3})(AfterWrite|Other|Dup)?$/.exec(fault.put)
        // `httpNNNDup`: it wrote, and ANOTHER screen (another tab) now carries the name this one had, then the error
        if (h && h[2] === 'Dup') { await real(url, init); server.saved.push({ id: 99, name: 'Momentum Scan', spec: { filters: [] } }); return json({ detail: 'boom' }, Number(h[1])) }
        if (h && h[2] === 'Other') { calls.push([m, u, JSON.parse(init.body)]); Object.assign(server.saved[0], { name: 'Raced Elsewhere', spec: { filters: [{ key: 'price', op: 'gt', min: 1 }] } }); return json({ detail: 'boom' }, Number(h[1])) }
        if (h) { if (h[2]) await real(url, init); else calls.push([m, u, JSON.parse(init.body)]); return json({ detail: 'boom' }, Number(h[1])) }
        if (fault.put === 'networkAfterWrite') await real(url, init)          // the server wrote; the answer never arrived
        else calls.push([m, u, JSON.parse(init.body)])                          // the PUT was SENT (counted: never retried)
        throw new TypeError('Failed to fetch')
      }
      if (armed && m === 'GET' && putDone && u === '/api/screener/saved-screens') {
        armed = false; calls.push([m, u, null])
        if (fault.afterPut === 'network') throw new TypeError('Failed to fetch')
        return json({ detail: 'upstream' }, 502)
      }
      const r = await real(url, init)
      if (m === 'PUT' && r.ok) putDone = true
      return r
    })
  }
  const edited = async () => {
    await run('7', [F('price', 'gt', 50)])
    return plan([op('7')])
  }
  const text = (res) => JSON.stringify(res)

  it.each(['http502', 'network'])('READ-BACK fails once after a successful PUT (%s): the screen WAS saved — the member is told so, never "nothing was left changed"; no Undo', async (how) => {
    const { host, env, p } = await edited()
    arm({ afterPut: how })
    const res = await commitPlan(host, p, { env })
    expect(server.saved[0].spec.filters).toEqual(EDITED)                          // the write landed
    expect(res.ok).toBe(false)
    expect(res.undo).toBe(null)
    expect(text(res)).not.toMatch(/nothing was left changed/i)
    expect(String(res.failed[0].say).startsWith(UNCONFIRMED_SAVE)).toBe(true)
    expect(writes().filter(c => c[0] === 'PUT')).toHaveLength(1)
  })
  it.each(['http502', 'network'])('Undo: READ-BACK fails once after the restoring PUT (%s): the screen WAS restored — told so, never "Nothing was undone."', async (how) => {
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    arm({ afterPut: how })
    const u = await undoEntry(host, res.undo)
    expect(server.saved[0].spec).toEqual(MOMENTUM)                                // the restore landed
    expect(u.ok).toBe(false)
    expect(u.reason).not.toMatch(/Nothing was undone/i)
    expect(u.reason.startsWith(UNCONFIRMED_UNDO)).toBe(true)
    expect(writes().filter(c => c[0] === 'PUT')).toHaveLength(2)
  })
  // (AUDIT-2 5xx criteria: no answer is read back like a 5xx — what is stored decides; see the AUDIT-2 blocks below)
  it.each([['the server wrote', 'networkAfterWrite', EDITED, true], ['the server never saw it', 'network', MOMENTUM.filters, false]])('the PUT gets NO answer (network reject; %s): read back — saved (Undo offered) or nothing was left changed', async (_w, fault, after, wrote) => {
    const { host, env, p } = await edited()
    arm({ put: fault })
    const res = await commitPlan(host, p, { env })
    expect(server.saved[0].spec.filters).toEqual(after)
    expect(res.ok).toBe(wrote)
    if (wrote) expect(res.undo).not.toBe(null)
    else expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
  })
  it('the PUT is ANSWERED with HTTP 500: a clean failure — nothing was left changed, the screen as it was', async () => {
    const { host, env, p } = await edited()
    arm({ put: 'http500' })
    const res = await commitPlan(host, p, { env })
    expect(server.saved[0].spec).toEqual(MOMENTUM)
    expect(res.ok).toBe(false)
    expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
    expect(text(res)).not.toMatch(/may have been saved|could not be reversed/)
  })
  it.each([['the server wrote', 'networkAfterWrite', MOMENTUM.filters, true], ['the server never saw it', 'network', EDITED, false]])('Undo: the restoring PUT gets NO answer (network reject; %s): read back — undone, or "Nothing was undone."', async (_w, fault, after, wrote) => {
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    arm({ put: fault })
    const u = await undoEntry(host, res.undo)
    expect(server.saved[0].spec.filters).toEqual(after)
    expect(u.ok).toBe(wrote)
    if (!wrote) expect(u.reason).toMatch(/Nothing was undone\.$/)
  })
  it('Undo: the restoring PUT is ANSWERED with HTTP 500: a clean failure — "Nothing was undone.", the edit stays', async () => {
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    arm({ put: 'http500' })
    const u = await undoEntry(host, res.undo)
    expect(server.saved[0].spec.filters).toEqual(EDITED)
    expect(u.ok).toBe(false)
    expect(u.reason).toMatch(/Nothing was undone\.$/)
    expect(u.reason).not.toMatch(/may have been restored|could not be reversed/)
  })
  // ── a GATEWAY answer (502/503/504) to the PUT is ambiguous: the edge can time out after the app has written ──
  const GATEWAY = [
    ['502', 'http502', false], ['503', 'http503', false], ['504', 'http504', false],
    ['502 (the server DID write)', 'http502AfterWrite', true],
  ]
  it.each(GATEWAY)('the PUT is answered %s by the gateway: read back — saved (Undo offered) when it wrote, else nothing was left changed', async (_w, fault, wrote) => {
    const { host, env, p } = await edited()
    arm({ put: fault })
    const res = await commitPlan(host, p, { env })
    expect(server.saved[0].spec.filters).toEqual(wrote ? EDITED : MOMENTUM.filters)
    expect(res.ok).toBe(wrote)
    if (wrote) expect(res.undo).not.toBe(null)
    else expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
  })
  it.each(GATEWAY)('Undo: the restoring PUT is answered %s by the gateway: read back — undone when it wrote, else "Nothing was undone."', async (_w, fault, wrote) => {
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    arm({ put: fault })
    const u = await undoEntry(host, res.undo)
    expect(server.saved[0].spec.filters).toEqual(wrote ? MOMENTUM.filters : EDITED)
    expect(u.ok).toBe(wrote)
    if (!wrote) expect(u.reason).toMatch(/Nothing was undone\.$/)
  })
  // ── an APP answer (500, 409, 400) stays a clean failure: the server said it did not take it ──
  it.each(['http500', 'http409', 'http400'])('the PUT is answered %s: a clean failure — nothing was left changed, the screen as it was', async (fault) => {
    const { host, env, p } = await edited()
    arm({ put: fault })
    const res = await commitPlan(host, p, { env })
    expect(server.saved[0].spec).toEqual(MOMENTUM)
    expect(res.ok).toBe(false)
    expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
    expect(text(res)).not.toMatch(/may have been saved|could not be reversed/)
  })
  it.each(['http500', 'http409', 'http400'])('Undo: the restoring PUT is answered %s: a clean failure — "Nothing was undone.", the edit stays', async (fault) => {
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(true)
    arm({ put: fault })
    const u = await undoEntry(host, res.undo)
    expect(server.saved[0].spec.filters).toEqual(EDITED)
    expect(u.ok).toBe(false)
    expect(u.reason).toMatch(/Nothing was undone\.$/)
    expect(u.reason).not.toMatch(/may have been restored|could not be reversed/)
  })

  // ── AUDIT-2 (5xx after the commit, #3786): saved_screens.update() COMMITS (:115) and only then runs get() and _version()
  // (:116-117), so a 5xx — or no answer at all — can come AFTER the write. Every such PUT (save-over, its Undo, a rename and
  // its Undo) reads the list back and says what is TRUE: the new state → done (as a success; Undo as usual); the old state →
  // nothing written; neither, or the read-back fails too → "may or may not have", never "nothing written". A 4xx the route
  // answers BEFORE update() runs (401/402 require_paid, 422 the body) is a clean refusal, never read back. Never a retry. ──
  const MAYBE_SAVE2 = "“Momentum Scan” may or may not have been saved — UCT didn't confirm the change. Open it in the Screener to check."
  const MAYBE_UNDO2 = "“Momentum Scan” may or may not have been restored — UCT didn't confirm the change. Open it in the Screener to check."
  const puts1 = () => writes().filter(c => c[0] === 'PUT')
  const getsAfterLastPut = () => { const i = calls.map(c => c[0]).lastIndexOf('PUT'); return i < 0 ? 0 : calls.slice(i + 1).filter(c => c[0] === 'GET').length }
  describe('AUDIT-2 5xx: save-over', () => {
    it.each(['http500AfterWrite', 'http503AfterWrite', 'http404AfterWrite', 'networkAfterWrite'])('%s, the read-back holds the NEW definition → saved, Undo offered; one PUT', async (fault) => {
      const { host, env, p } = await edited()
      arm({ put: fault })
      const res = await commitPlan(host, p, { env })
      expect(server.saved[0].spec.filters).toEqual(EDITED)
      expect(res.ok).toBe(true)
      expect(res.undo).not.toBe(null)
      expect(puts1()).toHaveLength(1)
    })
    it.each(['http500', 'http503', 'http404', 'network'])('%s, the read-back holds the OLD definition → nothing written (a clean failure); one PUT', async (fault) => {
      const { host, env, p } = await edited()
      arm({ put: fault })
      const res = await commitPlan(host, p, { env })
      expect(server.saved[0].spec).toEqual(MOMENTUM)
      expect(res.ok).toBe(false)
      expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
      expect(text(res)).not.toMatch(/may or may not|may have been/)
      expect(puts1()).toHaveLength(1)
    })
    it.each([['http500Other', null], ['networkAfterWrite', 'http'], ['http500AfterWrite', 'network'], ['http500', 'http']])('%s (read-back fault: %s) → neither / unreadable: "may or may not have been saved", never "nothing written"; no Undo; one PUT', async (fault, readAfter) => {
      const { host, env, p } = await edited()
      arm({ put: fault, ...(readAfter ? { readAfter } : {}) })
      const res = await commitPlan(host, p, { env })
      expect(res.ok).toBe(false)
      expect(res.undo).toBe(null)
      expect(text(res)).not.toMatch(/nothing was left changed/i)
      expect(String(res.failed[0].say).startsWith(MAYBE_SAVE2)).toBe(true)
      expect(puts1()).toHaveLength(1)
    })
    it.each(['http400', 'http409', 'http422', 'http402'])('%s (answered before update() runs): a clean refusal, never read back; one PUT', async (fault) => {
      const { host, env, p } = await edited()
      arm({ put: fault })
      const res = await commitPlan(host, p, { env })
      expect(res.ok).toBe(false)
      expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
      expect(getsAfterLastPut()).toBe(0)
      expect(puts1()).toHaveLength(1)
    })
  })
  describe('AUDIT-2 5xx: the save-over\'s Undo', () => {
    const undone = async (fault) => {
      const { host, env, p } = await edited()
      const res = await commitPlan(host, p, { env })
      expect(res.ok).toBe(true)
      arm(fault)
      return undoEntry(host, res.undo)
    }
    it.each(['http500AfterWrite', 'http404AfterWrite', 'networkAfterWrite'])('%s, the read-back holds the restored definition → undone, and NO second Undo (nothing points at a state that is gone)', async (fault) => {
      const u = await undone({ put: fault })
      expect(server.saved[0].spec).toEqual(MOMENTUM)
      expect(u.ok).toBe(true)
      expect(u.undo).toBeUndefined()
      expect(puts1()).toHaveLength(2)
    })
    it.each(['http500', 'http404', 'network'])('%s, the read-back still holds the edit → "Nothing was undone."', async (fault) => {
      const u = await undone({ put: fault })
      expect(server.saved[0].spec.filters).toEqual(EDITED)
      expect(u.ok).toBe(false)
      expect(u.reason).toMatch(/Nothing was undone\.$/)
      expect(puts1()).toHaveLength(2)
    })
    it.each([['http500Other', null], ['http500AfterWrite', 'http'], ['network', 'network']])('%s (read-back fault: %s) → "may or may not have been restored", never "Nothing was undone."', async (fault, readAfter) => {
      const u = await undone({ put: fault, ...(readAfter ? { readAfter } : {}) })
      expect(u.ok).toBe(false)
      expect(u.reason).not.toMatch(/Nothing was undone/i)
      expect(u.reason.startsWith(MAYBE_UNDO2)).toBe(true)
      expect(puts1()).toHaveLength(2)
    })
    it.each(['http409', 'http400'])('%s: a clean refusal, never read back — "Nothing was undone."', async (fault) => {
      const u = await undone({ put: fault })
      expect(u.reason).toMatch(/Nothing was undone\.$/)
      expect(getsAfterLastPut()).toBe(0)
    })
  })
  describe('AUDIT-2 5xx: rename, and its Undo', () => {
    const RN = { action: 'screener.renameSaved', target: 'screens', args: { screen: '7', name: 'Zq Swing' } }
    const MAYBE_RN = "“Momentum Scan” may or may not have been renamed to “Zq Swing” — UCT didn't confirm the change. Open your screens in the Screener to check."
    const MAYBE_RN_BACK = "“Zq Swing” may or may not have been renamed to “Momentum Scan” — UCT didn't confirm the change. Open your screens in the Screener to check."
    const renamed = async (fault) => {
      await loadMeta(); await loadSaved({ force: true })
      const { host, env, p } = await plan([RN])
      if (fault) arm(fault)
      return { host, res: await commitPlan(host, p, { env }) }
    }
    it.each(['http500AfterWrite', 'http404AfterWrite', 'networkAfterWrite'])('%s, the read-back holds the NEW name (the old one gone) → renamed, Undo offered; one PUT', async (fault) => {
      const { res } = await renamed({ put: fault })
      expect(server.saved[0].name).toBe('Zq Swing')
      expect(res.ok).toBe(true)
      expect(res.undo).not.toBe(null)
      expect(puts1()).toHaveLength(1)
    })
    it.each(['http500', 'http404', 'network'])('%s, the read-back holds the OLD name → nothing written', async (fault) => {
      const { res } = await renamed({ put: fault })
      expect(server.saved[0].name).toBe('Momentum Scan')
      expect(res.ok).toBe(false)
      expect(res.failed[0].reason).toMatch(/nothing was left changed$/)
      expect(puts1()).toHaveLength(1)
    })
    // http500Dup: the new name is on the screen but the OLD name is not gone (another screen has it) — not "renamed" (R6)
    it.each([['http500Other', null], ['http500AfterWrite', 'http'], ['http500Dup', null]])('%s (read-back fault: %s) → "may or may not have been renamed", never "nothing written"; no Undo', async (fault, readAfter) => {
      const { res } = await renamed({ put: fault, ...(readAfter ? { readAfter } : {}) })
      expect(res.ok).toBe(false)
      expect(res.undo).toBe(null)
      expect(text(res)).not.toMatch(/nothing was left changed/i)
      expect(String(res.failed[0].say).startsWith(MAYBE_RN)).toBe(true)
    })
    it.each(['http400', 'http409', 'http422'])('%s: a clean refusal, never read back', async (fault) => {
      const { res } = await renamed({ put: fault })
      expect(res.ok).toBe(false)
      expect(getsAfterLastPut()).toBe(0)
      expect(puts1()).toHaveLength(1)
    })
    it('Undo of a rename: 500 after the write → renamed back, no second Undo; 500 before it → "Nothing was undone."; unreadable → "may or may not"', async () => {
      let { host, res } = await renamed(null)
      expect(res.ok).toBe(true)
      arm({ put: 'http500AfterWrite' })
      let u = await undoEntry(host, res.undo)
      expect(server.saved[0].name).toBe('Momentum Scan')
      expect(u.ok).toBe(true); expect(u.undo).toBeUndefined()
      ;({ host, res } = await renamed(null))
      expect(res.ok).toBe(true)
      arm({ put: 'http500' })
      u = await undoEntry(host, res.undo)
      expect(server.saved[0].name).toBe('Zq Swing')
      expect(u.reason).toMatch(/Nothing was undone\.$/)
      arm({ put: 'http500AfterWrite', readAfter: 'http' })
      u = await undoEntry(host, res.undo)
      expect(u.reason).not.toMatch(/Nothing was undone/i)
      expect(u.reason.startsWith(MAYBE_RN_BACK)).toBe(true)
    })
  })

  // ── C4: the store gives keys back in ITS order (Postgres jsonb sorts them its own way), and a different order on each
  // read: a definition is the same definition whatever its key order, at every depth (canonSpec sorts at every depth) ──
  it('the server returns each stored spec with its object keys REORDERED (every depth, a new order per read): the edit saves and reads back as proposed; Undo is offered and restores', async () => {
    let n = 0
    const reorder = (v, k) => (Array.isArray(v) ? v.map(x => reorder(x, k))
      : v && typeof v === 'object' ? (() => { const ks = Object.keys(v); const r = k % ks.length; return Object.fromEntries([...ks.slice(r), ...ks.slice(0, r)].reverse().map(x => [x, reorder(v[x], k + 1)])) })() : v)
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const r = await real(url, init)
      if ((init.method || 'GET').toUpperCase() !== 'GET' || String(url) !== '/api/screener/saved-screens') return r
      const b = await r.json(); n += 1
      return json({ ...b, saved: b.saved.map(s => ({ ...s, spec: reorder(s.spec, n) })) })
    })
    const { host, env, p } = await edited()
    const res = await commitPlan(host, p, { env })
    expect(text(res)).not.toMatch(/didn't save as proposed|changed since/)
    expect(res.ok).toBe(true)
    expect(server.saved[0].spec.filters).toEqual(EDITED)
    expect(res.undo).not.toBe(null)                                               // Undo is offered
    const u = await undoEntry(host, res.undo)
    expect(JSON.stringify(u)).not.toMatch(/didn't save as proposed|changed after I saved it|changed since/)
    expect(u.ok).toBe(true)
    expect(canonSpec(server.saved[0].spec)).toBe(canonSpec(MOMENTUM))
    expect(n).toBeGreaterThanOrEqual(4)                                           // the reorder really ran on the reads that matter
  })

  // ── C2 (current behaviour, pinned as it is): the screen is RENAMED in another tab ──
  it('renamed in another tab BEFORE Apply: the compare-and-set refuses (nothing written); the new name stays', async () => {
    const { host, env, p } = await edited()
    server.saved[0].name = 'Renamed Elsewhere'
    const res = await commitPlan(host, p, { env })
    expect(res.ok).toBe(false)
    expect(res.failed[0].say).toBe(STALE_EDIT('Momentum Scan'))
    expect(writes().filter(c => c[0] === 'PUT')).toHaveLength(0)
    expect(server.saved[0]).toMatchObject({ name: 'Renamed Elsewhere', spec: MOMENTUM })
  })
  it('renamed in another tab AFTER the compare-and-set read, before the PUT lands: the PUT carries only {spec}, so the new name stays; the edit is told saved', async () => {
    const { host, env, p } = await edited()
    const real = globalThis.fetch
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      if ((init.method || 'GET').toUpperCase() === 'PUT') server.saved[0].name = 'Renamed Elsewhere'   // lands inside the one round trip
      return real(url, init)
    })
    const res = await commitPlan(host, p, { env })
    const put = writes().filter(c => c[0] === 'PUT')
    expect(put).toHaveLength(1)
    expect(Object.keys(put[0][2])).toEqual(['spec'])
    expect(server.saved[0].name).toBe('Renamed Elsewhere')                       // the other tab's rename is never overwritten
    expect(server.saved[0].spec.filters).toEqual(EDITED)
    // what the member is told: the edit succeeded (the read-back compares the definition, not the name), Undo offered
    expect(res.ok).toBe(true)
    expect(res.undo).not.toBe(null)
    expect(text(res)).not.toMatch(/didn't save as proposed|changed since/)
    // ...and that Undo is then refused by its own guard (the name is part of its fingerprint): nothing is put back over it
    await loadSaved({ force: true })
    const u = await undoEntry(host, res.undo)
    expect(u.ok).toBe(false)
    expect(u.reason).toBe(UNDO_STALE('Momentum Scan'))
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
