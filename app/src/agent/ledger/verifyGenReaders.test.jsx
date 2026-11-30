// M1 PR4 readers (branch agent/pl/m1-pr4-readers): GENERATED verification rows for the drawing, watchlist and indicatorDrafts
// readers over REAL panel runs (the real useAgent / capabilities / runtime, ledger in shadow).
//   clean    — verified, no extra line, the reader's own aspect re-read
//   revert   — a writer puts the target back between the commit and the end of the row (at the save's read-back)
//   late     — a late writer puts the target back as the outcome is recorded
//   unsaved  — the save / the write fails
//   stray    — the host's writer ALSO writes another target of the same kind (a misrouted commit)
// ⛔ A fault row is NEVER reported as done-and-verified: every step is either not done, or its verification says mismatch /
//   NOT saved. A draft CREATED by the request (the "new draft" placeholder target) is "done (not verified)" — never verified.
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../qa/capabilityRegression/testing/registry'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { mountCase, BOARDS } from '../qa/capabilityRegression/testing/harness'
import * as drawingsStore from '../../components/chart/drawingsStore'
import { _setLedgerTestMode } from './flag'
import { ledgerCensus, _resetLedger, registerVerifier } from './ledger'
import { _lastVerify, _resetVerify, isMismatch, templateOf, VERIFIER } from './verify'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

const chart = (id, x, w) => ({ id, type: 'chart', x, y: 0, w, h: 20, color: 'N', opts: {} })
BOARDS.M1R_DRAW2 = () => [[chart('c1', 0, 12), chart('c2', 12, 12)], { 'N:c1': 'NVDA', 'N:c2': 'AMD' }, { drawings: true }]

// a send whose save read-back polls (the drawings confirm: up to 8 s before it says NOT saved) — waited for longer than say()
async function sayLong(m, t) {
  await m.p.idle()
  const box = screen.getByLabelText('Message UCT Agent')
  fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' })
  await new Promise(r => setTimeout(r, 0))
  await waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: 25000 })
}
const lastSend = () => ledgerCensus().rows.filter(r => r.entry === 'send').at(-1)
const verified = (v) => !!v && v.checked && v.inPlace && v.onTarget && v.saved !== 'no' && !v.supersededBy
// the first outcome record of the change (after commitPlan's own read-back, before the row ends) runs `fn` once
const onFirstRecord = (fn) => {
  const f0 = globalThis.fetch
  let armed = true
  globalThis.fetch = (u, i) => { if (armed && String(u) === '/api/agent/record') { armed = false; fn() } return f0(u, i) }
}
// the save's read-back (drawings: the account copy the panel confirms against) runs `fn` once, or answers without them
const onPrefsRead = (fn) => {
  const f0 = globalThis.fetch
  globalThis.fetch = (u, i) => { if (String(u) === '/api/auth/preferences' && !(i?.method && i.method !== 'GET')) return fn(f0, u, i); return f0(u, i) }
}

const KINDS = {
  drawing: {
    board: 'DRAW', say: 'draw a horizontal line at 200', aspect: 'drawings', slowSave: ['revert', 'unsaved'],
    // the corpus's model plan (drawing.addLevel on the drawing entry of the chart's symbol: baseline corpus.json)
    model: (sym) => (body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: 'drawing.addLevel', target: (body.context?.drawings || []).find(d => d.symbol === sym)?.ref ?? body.context?.drawings?.[0]?.ref, args: { price: 200, color: null, style: null } }] }),
    revert: (m) => onPrefsRead((f0, u, i) => { drawingsStore.clearAll('NVDA'); return f0(u, i) }),
    late: (m) => onFirstRecord(() => drawingsStore.clearAll('NVDA')),
    unsaved: (m) => onPrefsRead(async () => new Response(JSON.stringify({ tracings_doc: { updatedAt: 1, doc: { activeId: 'default', tracings: [], byTracing: {} } } }), { status: 200, headers: { 'content-type': 'application/json' } })),
    stray: { board: 'M1R_DRAW2', say: 'draw a horizontal line at 200 on the NVDA chart',
      arm: (m) => { const add0 = m.h.drawings.add; m.h.drawings.add = (sym, d) => { const id = add0(sym, d); if (sym === 'NVDA') add0('AMD', { ...d }); return id } } },
  },
  watchlist: {
    board: 'WATCH', say: 'add AMD to Momentum', aspect: 'items',
    revert: (m) => { const b0 = m.h.watchlists.bulkAdd; m.h.watchlists.bulkAdd = async (...a) => { const r = await b0(...a); setTimeout(() => m.board.state.manual('w1', wl => { wl.items = wl.items.filter(x => x.sym !== 'AMD') }), 0); return r } },
    late: (m) => onFirstRecord(() => m.board.state.manual('w1', wl => { wl.items = wl.items.filter(x => x.sym !== 'AMD') })),
    unsaved: (m) => { m.board.state.server.failOn = (method) => method !== 'GET' },
    stray: { board: 'WATCH', say: 'add AMD to Momentum',
      arm: (m) => { const b0 = m.h.watchlists.bulkAdd; m.h.watchlists.bulkAdd = async (ref, syms) => { const r = await b0(ref, syms); if (ref === 'w1') await b0('w2', syms); return r } } },
  },
}
const VARIANTS = ['clean', 'revert', 'late', 'unsaved', 'stray']

for (const [kind, K] of Object.entries(KINDS)) {
  for (const variant of VARIANTS) {
    it(`${kind}/${K.aspect} · ${variant}`, async () => {
      drawingsStore.clearAll('NVDA'); drawingsStore.clearAll('AMD')
      const m = mountCase(variant === 'stray' ? K.stray.board : K.board, { kinds: kindsFor({}) })
      if (variant === 'stray') K.stray.arm(m)
      else if (variant !== 'clean') K[variant](m)
      if (K.model) m.p.st.envelopes.push(K.model('NVDA'))
      const text = variant === 'stray' ? K.stray.say : K.say
      if (K.slowSave?.includes(variant)) await sayLong(m, text)
      else { await m.say(text); await m.p.idle() }
      const row = lastSend()
      const run = _lastVerify()
      const vs = run?.row === row.id ? run.vs : []
      const byStep = new Map(vs.map(v => [v.step, v]))
      const done = row.steps.filter(s => s.outcome?.outcome === 'done' && s.outcome.cause === 'applied')
      if (variant === 'clean') {
        expect(done.length, 'the clean request is done').toBeGreaterThan(0)
        expect(run.landings.some(l => l.kind === kind && l.checked && l.aspects.includes(K.aspect)), 'its aspect was re-read').toBe(true)
        for (const s of done) { expect(verified(byStep.get(s.id)), s.id).toBe(true); expect(templateOf(byStep.get(s.id))).toBe(null) }
        return
      }
      const caught = row.steps.filter(s => s.outcome?.outcome === 'refused' && ['failed', 'verify-mismatch'].includes(s.outcome.cause))
      expect(done.length + caught.length, 'the faulted request ran').toBeGreaterThan(0)
      console.log('GENR', kind, variant, done.length ? `verify:${done.map(s => templateOf(byStep.get(s.id))).join(',')}` : `runtime:${caught.map(s => s.outcome.cause).join(',')}`)
      for (const s of done) {
        const v = byStep.get(s.id)
        expect(v, `${s.id} carries a verification`).toBeTruthy()
        expect(verified(v), `${s.id} is NOT verified (${variant})`).toBe(false)
        if (variant === 'unsaved') expect(v.saved === 'no' || isMismatch(v)).toBe(true)
        else expect(isMismatch(v), `${s.id} is a mismatch (${variant})`).toBe(true)
        if (variant === 'stray') expect(v.onTarget).toBe(false)
      }
    }, 45000)
  }
}

it('indicatorDrafts: a draft CREATED by the request (the new-draft placeholder target) is "done (not verified)" — never verified', async () => {
  const m = mountCase('AUTHOR', { kinds: kindsFor({}) })
  // the corpus's model plan (indicator.draft on the new-draft placeholder, proposed): the card's Apply runs it
  m.p.st.envelopes.push((body) => ({ disposition: 'propose', reply: '', question: null, unsupported_category: null,
    ops: [{ action: 'indicator.draft', target: (body.context?.indicatorDrafts || []).find(d => d.new)?.ref, args: { message: 'Create a custom indicator that shows the difference between the 9ema and 20ema as a percentage. Put it in a separate pane.', chart: body.context?.charts?.[0]?.ref, edit: null } }] }))
  await m.say('Create a custom indicator that shows the difference between the 9ema and 20ema as a percentage. Put it in a separate pane.')
  await m.p.idle()
  const applies = [...document.querySelectorAll('button')].filter(b => /^Apply/.test(b.textContent.trim()))
  if (applies.length) { applies[0].click(); await m.p.idle(); await new Promise(r => setTimeout(r, 0)); await m.p.idle() }
  const run = _lastVerify()
  const drafts = (run?.landings || []).filter(l => l.kind === 'indicatorDrafts')
  console.log('GENR drafts', applies.length, JSON.stringify(run?.landings), JSON.stringify(run?.vs), JSON.stringify(ledgerCensus().rows.map(r => [r.entry, r.steps.map(s => s.outcome?.cause)])))
  expect(drafts.length, 'the draft step landed through commitPlan').toBeGreaterThan(0)
  for (const l of drafts) if (!l.aspects.length) expect(l.checked).toBe(false)
  expect((run?.vs || []).filter(isMismatch)).toEqual([])
  expect((run?.vs || []).some(v => v.checked === false && templateOf(v) === 'verify.unverified')).toBe(true)
}, 30000)

// an EDIT of an existing draft (its own ref, the draft stays open): the reader re-reads its revision / name / read-back lines
const DRAFT_SEED = { builder: [
  { match: '21', ops: [{ op: 'create', name: 'Volume Thrust Days', placement: 'price', outputs: [{ key: 'signal', label: 'Thrust day', formula: 'close > ema(close, 21) and volume > sma(volume, 50) * 1.5' }] }, { op: 'set_marker', output: 'signal', shape: 'arrowUp', position: 'belowBar' }] },
  { match: 'circle', ops: [{ op: 'set_marker', output: 'signal', shape: 'circle', position: 'belowBar' }] },
] }
const draftOp = (pick, message) => (body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
  ops: [{ action: 'indicator.draft', target: (body.context?.indicatorDrafts || []).find(pick)?.ref, args: { message, chart: body.context?.charts?.[0]?.ref, edit: null } }] })
for (const variant of ['clean', 'late']) {
  it(`indicatorDrafts/draft (an edit of an open draft) · ${variant}`, async () => {
    const { listDrafts, draftUndo } = await import('../../components/chart/builder/agentAuthoring')
    const m = mountCase('AUTHOR', { kinds: kindsFor({}), seed: DRAFT_SEED })
    m.p.st.envelopes.push(draftOp(d => d.new, 'draft an indicator that marks days where close is above the 21 EMA and volume is 1.5x the 50-day average'))
    await m.say('draft an indicator that marks days where close is above the 21 EMA and volume is 1.5x the 50-day average')
    await m.p.idle()
    expect(listDrafts().length, 'turn 1 left a draft open').toBeGreaterThan(0)
    let undone = null
    if (variant === 'late') onFirstRecord(() => { const st = listDrafts()[0]; undone = { before: st.revision, r: draftUndo(st.draftRef, { expectedStepId: st.undoStepId }, { canAuthor: true }), after: listDrafts()[0]?.revision } })
    m.p.st.envelopes.push(draftOp(d => !d.new, 'make the marker a circle'))
    _resetVerify()
    await m.say('make the marker a circle')
    await m.p.idle()
    const run = _lastVerify()
    const row = lastSend()
    console.log('GENR draftEdit', variant, JSON.stringify(run?.landings), JSON.stringify(run?.vs), JSON.stringify(row.steps.map(s => s.outcome)))
    const l = (run?.landings || []).find(x => x.kind === 'indicatorDrafts')
    expect(l, 'the edit landed on the draft').toBeTruthy()
    expect(l.checked && l.aspects.includes('draft'), 'its draft aspect was re-read').toBe(true)
    const done = row.steps.filter(s => s.outcome?.outcome === 'done' && s.outcome.cause === 'applied')
    expect(done.length).toBeGreaterThan(0)
    for (const s of done) {
      const v = run.vs.find(x => x.step === s.id)
      if (variant === 'clean') expect(verified(v), s.id).toBe(true)
      else { expect(verified(v), s.id).toBe(false); expect(isMismatch(v)).toBe(true) }
    }
  }, 45000)
}

// shadow sample 11-29 (readers branch): a target GONE after its own commit is a deletion, not a stray / misroute — the 4
// corpus "delete my Earnings watchlist" phrasings (approved through the card) read onTarget:false before the fix
for (const phrase of ['delete my Earnings watchlist', 'delete the watchlist called Earnings']) {
  it(`watchlist deleted through its card ("${phrase}") is verified: in place (gone) and on target`, async () => {
    const m = mountCase('WATCH', { kinds: kindsFor({}) })
    // the corpus's model plan (watchlist.delete on $watchlists[1]: baseline corpus.json), used if the words reach the model
    m.p.st.envelopes.push((body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: 'watchlist.delete', target: body.context?.watchlists?.[1]?.ref, args: {} }] }))
    await m.say(phrase)
    await m.p.idle()
    const apply = screen.queryAllByRole('button', { name: 'Apply' }).at(-1)
    expect(apply, 'a confirm card').toBeTruthy()
    _resetVerify()
    fireEvent.click(apply)
    await m.p.idle(); await new Promise(r => setTimeout(r, 0)); await m.p.idle()
    expect(m.board.state.server.lists.map(l => l.name)).not.toContain('Earnings')
    const run = _lastVerify()
    expect(run.landings.map(l => [l.kind, l.checked])).toEqual([['watchlist', true]])
    expect(run.vs.map(({ step, ...v }) => v)).toEqual([{ checked: true, inPlace: true, onTarget: true, saved: 'yes' }])
    expect(run.vs.filter(isMismatch)).toEqual([])
  }, 30000)
}

// AUDIT 11-29: a WRONG-LIST delete through the card.
//   (a) the PLAN names the wrong list (the words say Earnings, the plan deletes Swing): an existing rail refuses it before
//       anything lands ("…would delete your “Swing” watchlist, and you didn't ask for that") — nothing deleted, nothing verified.
//   (b) the plan is RIGHT (Earnings) and the HOST's delete removes Swing (a misrouted write): Earnings still there is NOT IN
//       PLACE (watchlist.landed(snap, deleteList) is false), and Swing vanishing is a STRAY (onTarget false) — a mismatch.
BOARDS.M1C_WATCH3 = () => [[{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: {} }], { 'N:c1': 'NVDA' },
  { watchlists: [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'TSLA'] }, { id: 'w2', name: 'Earnings', symbols: ['AAPL'] }, { id: 'w3', name: 'Swing', symbols: ['AMD'] }] }]
const refOfList = (body, name) => (body.context?.watchlists || []).find(l => (l.name ?? l.label) === name)?.ref
it('(a) a wrong-list PLAN (the words name Earnings, the plan deletes Swing) is refused by the existing rail: nothing lands', async () => {
  const m = mountCase('M1C_WATCH3', { kinds: kindsFor({}) })
  m.p.st.envelopes.push((body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null, ops: [{ action: 'watchlist.delete', target: refOfList(body, 'Swing'), args: {} }] }))
  await m.say('could you get rid of the list I keep for earnings season')
  await m.p.idle()
  expect(screen.queryAllByRole('button', { name: 'Apply' })).toEqual([])
  expect(m.board.state.server.lists.map(l => l.name)).toEqual(['Momentum', 'Earnings', 'Swing'])
  expect((_lastVerify()?.landings || []).length).toBe(0)
}, 30000)
async function misroutedDelete(alsoTarget) {
  const m = mountCase('M1C_WATCH3', { kinds: kindsFor({}) })
  const del0 = m.h.watchlists.deleteList
  const idOf = (name) => String(m.board.state.server.lists.find(l => l.name === name)?.id)
  const earnings = idOf('Earnings'), swing = idOf('Swing')
  m.h.watchlists.deleteList = async (id) => { if (String(id) === earnings) { if (alsoTarget) await del0(id); return del0(swing) } return del0(id) }
  m.p.st.envelopes.push((body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null, ops: [{ action: 'watchlist.delete', target: refOfList(body, 'Earnings'), args: {} }] }))
  await m.say('delete my Earnings watchlist')
  await m.p.idle()
  const apply = screen.queryAllByRole('button', { name: 'Apply' }).at(-1)
  expect(apply, 'a confirm card').toBeTruthy()
  _resetVerify()
  fireEvent.click(apply)
  await m.p.idle(); await new Promise(r => setTimeout(r, 0)); await m.p.idle()
  return { m, names: m.board.state.server.lists.map(l => l.name), run: _lastVerify(), row: ledgerCensus().rows.at(-1) }
}
it('(b) the right plan (Earnings), the host deletes Swing INSTEAD: the commit own read-back refuses it (Earnings still there) — never verified', async () => {
  const { names, run, row } = await misroutedDelete(false)
  expect(names).toContain('Earnings')
  expect(names).not.toContain('Swing')
  expect(row.steps.some(s => s.outcome?.outcome === 'refused' && s.outcome.cause === 'failed')).toBe(true)
  expect((run?.vs || []).filter(v => v.checked && v.inPlace && v.onTarget)).toEqual([])
}, 30000)
it('(c) the right plan (Earnings), the host deletes Earnings AND Swing: in place, but Swing vanishing is a STRAY — off target, a mismatch', async () => {
  const { names, run } = await misroutedDelete(true)
  expect(names).toEqual(['Momentum'])
  const v = run.vs[0]
  expect(v).toMatchObject({ checked: true, inPlace: true, onTarget: false })
  expect(isMismatch(v)).toBe(true)
  expect(templateOf(v)).toBe('verify.offTarget')
}, 30000)

// the step.targets rule (design §1.5; PR2a fills step.targets — empty today): a landing outside its step's grounded targets is
// OFF TARGET, and a grounded target it never reached is NOT IN PLACE. Pure over verifyRow, with the fixture board.
it('step.targets: a landing on c2 for a step grounded on c1 is off target and not in place; grounded on c2 or none → verified', async () => {
  const { makeBoard } = await import('../__fixtures__/board')
  const b = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'N', opts: {} }, { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'N', opts: { tf: 'W' } }], { 'N:c1': 'NVDA', 'N:c2': 'AMD' })
  const { verifyRow } = await import('./verify')
  const landing = { seq: 1, kind: 'chart', ref: 'c2', group: 'c2', steps: ['s1'], patch: { tf: 'W' }, effect: { timeframe: { '': 'W' } }, strays: 0, identityOk: true }
  const row = (targets) => ({ id: 'r-t', mode: 'shadow', steps: [{ id: 's1', targets, outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } }] })
  const on = (ref) => [{ kind: 'chart', ref, method: 'named' }]
  const [wrong] = verifyRow(row(on('c1')), b.host, [landing])
  expect(wrong).toMatchObject({ checked: true, inPlace: false, onTarget: false })
  expect(isMismatch(wrong)).toBe(true)
  expect(verifyRow(row(on('c2')), b.host, [landing])[0]).toMatchObject({ checked: true, inPlace: true, onTarget: true })
  expect(verifyRow(row([]), b.host, [landing])[0]).toMatchObject({ checked: true, inPlace: true, onTarget: true })
})
