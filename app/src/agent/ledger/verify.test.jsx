// M1 PR4 · execution verification over REAL panel runs (the capabilityRegression harness: the real useAgent, the real
// capabilities, the real runtime). Design §5 PR4 fault-injection host:
//   (i)   a later step of the same row overwrites the same key        → "done, then changed by step N" (supersededBy)
//   (ii)  a host writer reverts the change after commit (late writer) → a mismatch (inPlace false), never done
//   (iii) a misrouted commit (the host also writes another chart)     → onTarget false, a mismatch
//   (iv)  the save fails                                              → saved 'no': "on screen, NOT saved", never done
//   clean rows                                                        → verified, no extra line (templateOf null)
// + "done (not verified)" for a kind with no reader (counted), a step recorded applied with nothing landed (a mismatch),
//   the data-step metadata checks, no network in verify, AUDIT P1 (no tick before the lock opens; the same-tick second
//   send refused exactly as off), flag OFF = master's commitPlan call, shadow = off for everything the member sees.
import { it, expect, vi, afterEach, beforeEach, describe } from 'vitest'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../qa/capabilityRegression/testing/registry'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { mountCase, BOARDS } from '../qa/capabilityRegression/testing/harness'
import { _setLedgerTestMode } from './flag'
import { ledgerCensus, _resetLedger, ledgerFor, NOOP, registerVerifier } from './ledger'
import { _lastVerify, _resetVerify, _verifyBuffers, isMismatch, templateOf, verifyRow, VERIFIER } from './verify'
import { dataVerificationOf, dataOk, dataTemplateOf } from './verifyData'
import { OUTCOME_MAP } from './outcomes'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); registerVerifier(VERIFIER); _setLedgerTestMode('shadow') })
afterEach(() => { _setLedgerTestMode(null); registerVerifier(VERIFIER); vi.restoreAllMocks(); cleanup() })

const tfOf = (m, id) => m.board.state.widgets.find(w => w.id === id)?.opts?.tf || 'D'
const lastRow = () => ledgerCensus().rows.filter(r => r.entry === 'send').at(-1)
const vsNow = () => _lastVerify()?.vs || []
// the change saves only on a board with an open layout (its epoch): a one-chart board that saves
BOARDS.M1V_ONE = () => [[{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: {} }], { 'N:c1': 'NVDA' },
  { layouts: { entries: [{ id: 1, name: 'Main', kind: 'yours', scope: 'user' }], boards: { 1: [{ id: 'c1', type: 'chart', x: 0, y: 0, w: 24, h: 20, color: 'N', opts: {} }] }, active: 1 } }]

describe('the four fault classes (design §5 PR4) and the clean row', () => {
  it('clean: a single change is verified in place, on target, saved — and adds no line', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    await m.say('weekly')
    await m.p.idle()
    expect(tfOf(m, 'c1')).toBe('W')
    const vs = vsNow()
    expect(vs).toEqual([{ step: 's1', checked: true, inPlace: true, onTarget: true, saved: 'yes' }])
    expect(templateOf(vs[0])).toBe(null)
    expect(lastRow().steps[0].outcome).toMatchObject({ outcome: 'done', cause: 'applied' })
  }, 30000)

  it('(i) a later step overwrites the same key → "done, then changed by step 2", not a mismatch', async () => {
    const m = mountCase('TWO', { kinds: kindsFor({}) })
    await m.say('make the left chart weekly and then make the left chart monthly')
    await m.p.idle()
    expect(tfOf(m, 'c1')).toBe('M')
    const vs = vsNow()
    expect(vs.find(v => v.step === 's1')).toMatchObject({ checked: true, supersededBy: 's2' })
    expect(isMismatch(vs.find(v => v.step === 's1'))).toBe(false)
    expect(templateOf(vs.find(v => v.step === 's1'))).toBe('verify.superseded')
    expect(vs.find(v => v.step === 's2')).toMatchObject({ checked: true, inPlace: true, onTarget: true })
    expect(lastRow().steps.map(s => s.outcome?.cause)).toEqual(['applied', 'applied'])
  }, 30000)

  it('(ii) a late writer reverts the change before the row ends → a mismatch, never done', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    m.p.st.persist = async () => { m.h.charts.commit('c1', { tf: 'D' }); return { ok: true } }
    await m.say('weekly')
    await m.p.idle()
    const v = vsNow()[0]
    expect(v).toMatchObject({ checked: true, inPlace: false, onTarget: true })
    expect(isMismatch(v)).toBe(true)
    expect(templateOf(v)).toBe('verify.mismatch')
  }, 30000)

  it('(iii) a misrouted commit (the host also writes another chart) → onTarget false, a mismatch', async () => {
    const m = mountCase('TWO', { kinds: kindsFor({}) })
    const commit0 = m.h.charts.commit
    m.h.charts.commit = (ref, patch) => { const ok = commit0(ref, patch); if (ok && 'tf' in patch) commit0(ref === 'c1' ? 'c2' : 'c1', { tf: patch.tf }); return ok }
    await m.say('make the left chart weekly')
    await m.p.idle()
    const v = vsNow()[0]
    expect(v).toMatchObject({ checked: true, onTarget: false })
    expect(isMismatch(v)).toBe(true)
    expect(templateOf(v)).toBe('verify.offTarget')
  }, 30000)

  it('(iv) the save fails → saved "no": on screen, NOT saved — never counted as done', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    m.p.st.persist = async () => ({ ok: false, reason: 'not-saved' })
    await m.say('weekly')
    await m.p.idle()
    const v = vsNow()[0]
    expect(v).toMatchObject({ checked: true, inPlace: true, onTarget: true, saved: 'no' })
    expect(templateOf(v)).toBe('verify.notSaved')
    expect(lastRow().steps[0].saved).toBe(false)
  }, 30000)

  it('a linked chart moving with its group\'s ticker is not a stray write (the link group is the product\'s)', async () => {
    BOARDS.M1V_LINKED = () => [[{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20, color: 'A', opts: {} }, { id: 'c2', type: 'chart', x: 12, y: 0, w: 12, h: 20, color: 'A', opts: {} }], { A: 'NVDA' }]
    const m = mountCase('M1V_LINKED', { kinds: kindsFor({}) })
    await m.say('switch the left chart to TSLA')
    await m.p.idle()
    for (const v of vsNow()) expect(v.onTarget, JSON.stringify(v)).toBe(true)
  }, 30000)
})

describe('real-path shapes found by the shadow census (G1/G2)', () => {
  it('a follow-up per chart lands on ITS step; a chart-type change then an indicator on the same chart: all verified', async () => {
    const m = mountCase('TWO', { kinds: kindsFor({}) })
    await m.say('switch the left chart to bars and add a 20 EMA to both')
    await m.p.idle()
    const row = lastRow()
    const done = row.steps.filter(s => s.outcome?.cause === 'applied')
    expect(done.length).toBeGreaterThanOrEqual(3)
    for (const s of done) expect(s.verify, s.id).toEqual({ checked: true, inPlace: true, onTarget: true, saved: 'yes' })
    expect(vsNow().filter(isMismatch)).toEqual([])
  }, 30000)

  it('"…, then undo that" in one request: step 1 is done, then undone — superseded, never a mismatch', async () => {
    const m = mountCase('ONE', { kinds: kindsFor({}) })
    await m.say('make it weekly and then undo that')
    await m.p.idle()
    expect(tfOf(m, 'c1')).toBe('D')
    const v = vsNow().find(x => x.step === 's1')
    expect(v).toMatchObject({ checked: true, supersededBy: expect.stringMatching(/^s\d+$/) })
    expect(isMismatch(v)).toBe(false)
    expect(vsNow().filter(isMismatch)).toEqual([])
  }, 30000)

  it('a style change on a chart that stored nothing before is verified (no settings → a keyed look of no keys)', async () => {
    const m = mountCase('ONE', { kinds: kindsFor({}) })
    m.board.state.widgets = m.board.state.widgets.map(w => ({ ...w, opts: {} }))
    await m.say('make it a line chart')
    await m.p.idle()
    expect(vsNow()).toEqual([{ step: 's1', checked: true, inPlace: true, onTarget: true, saved: 'yes' }])
  }, 30000)

  it('a compound step TAKEN BACK (the step after it refused) is never verified as done (refused/taken-back once PR1 maps it)', async () => {
    const m = mountCase('TWO', { kinds: kindsFor({}) })
    await m.say('Change NVDA to the 1-hour timeframe and then change it to QQQZ')
    await m.p.idle()
    const s1 = lastRow().steps[0]
    // the board shows the take-back (G1/G2 F2)
    expect(tfOf(m, 'c1')).toBe('D')
    if (Object.hasOwn(OUTCOME_MAP, 'taken-back')) {
      // PR1 records the take-back (refused/taken-back): the step is not claimed done, so it is not verified — no mismatch
      expect(s1.outcome?.outcome).toBe('refused')
      expect(vsNow().find(v => v.step === s1.id)).toBe(undefined)
      expect(vsNow().filter(isMismatch)).toEqual([])
    } else {
      // until then the row still records step 1 applied, and the re-read says NOT in place (never verified as done)
      expect(s1.outcome).toMatchObject({ outcome: 'done', cause: 'applied' })
      expect(isMismatch(vsNow().find(v => v.step === s1.id))).toBe(true)
      expect(s1.verify).toMatchObject({ checked: true, inPlace: false })
    }
  }, 30000)
})

describe('not verified, no landing, and the pure re-read', () => {
  const doneRow = (steps) => ({ id: 'r-x', mode: 'shadow', steps: steps.map(id => ({ id, outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } })) })

  it('a kind with no reader is "done (not verified)" — counted, never reported as verified', () => {
    const vs = verifyRow(doneRow(['s1']), {}, [{ seq: 1, kind: 'watchlist', ref: 'w1', group: 'w1', steps: ['s1'], patch: { add: ['X'] }, effect: null, strays: 0, identityOk: true }])
    expect(vs).toEqual([{ step: 's1', checked: false, inPlace: true, onTarget: true, saved: 'yes' }])
    expect(templateOf(vs[0])).toBe('verify.unverified')
    expect(isMismatch(vs[0])).toBe(false)
  })

  it('a real run on a kind with no reader is counted as not verified', async () => {
    // (layouts have no reader: a layout switch is the Layout Dock's own state)
    const m = mountCase('LAYOUTS', { kinds: kindsFor({}) })
    await m.say('open my Momentum layout')
    await m.p.idle()
    const run = _lastVerify()
    expect(run.landings.some(l => !l.checked), 'a landing on a kind with no reader').toBe(true)
    expect(vsNow().some(v => v.checked === false && templateOf(v) === 'verify.unverified')).toBe(true)
    expect(vsNow().filter(isMismatch)).toEqual([])
  }, 30000)

  it('a step recorded applied with nothing landed for it is a mismatch (nothing to re-read)', () => {
    const vs = verifyRow(doneRow(['s1']), {}, [])
    expect(vs[0]).toMatchObject({ step: 's1', checked: true, inPlace: false, noLanding: true })
    expect(isMismatch(vs[0])).toBe(true)
  })

  it('a step that is not done is never verified (a compensated plan was already said as not done)', () => {
    const row = { id: 'r-y', mode: 'shadow', steps: [{ id: 's1', outcome: { outcome: 'refused', cause: 'failed', kinds: ['failed'] } }] }
    expect(verifyRow(row, {}, [{ seq: 1, kind: 'chart', ref: 'c1', group: 'c1', steps: ['s1'], patch: { tf: 'W' }, effect: { timeframe: { '': 'W' } }, strays: 0, identityOk: true }])).toEqual([])
  })

  it('verify makes NO request: no fetch, no widgetInSync, no persist during the re-read', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    const f0 = globalThis.fetch
    let inVerify = false
    let during = 0
    globalThis.fetch = (u, i) => { if (inVerify) during += 1; return f0(u, i) }
    const v0 = VERIFIER.verify
    registerVerifier({ ...VERIFIER, verify: (row, host) => {
      const sync = vi.spyOn(host, 'widgetInSync'); const per = vi.spyOn(host, 'persist')
      inVerify = true
      try { return v0(row, host) } finally { inVerify = false; expect(sync).not.toHaveBeenCalled(); expect(per).not.toHaveBeenCalled() }
    } })
    await m.say('weekly')
    await m.p.idle()
    expect(vsNow().length).toBe(1)
    expect(during).toBe(0)
  }, 30000)
})

describe('data steps: verification metadata only (no provider)', () => {
  const env = (over = {}) => ({ source: 'fixture', as_of: '2026-11-03', fetched_at: '2026-11-03T16:00:00Z', freshness: 'periodic', stale: false, status: 'ok', coverage: { from: '2025-01-02', to: '2026-11-03' }, rows: 12, ...over })
  it('an ok, covered, matching envelope passes every check and adds no label', () => {
    const dv = dataVerificationOf(env(), { range: { from: '2025-06-01', to: '2026-11-03' }, handle: { ref: 'rs:r:s1', rowCount: 12 } })
    expect(dataOk(dv)).toBe(true)
    expect(dataTemplateOf(dv)).toBe(null)
    expect(dv).toMatchObject({ source: 'fixture', freshness: 'periodic', range: { from: '2025-06-01', to: '2026-11-03' }, rowCount: 12, handle: 'rs:r:s1' })
  })
  it('stale → labelled "as of", never fresh', () => {
    const dv = dataVerificationOf(env({ stale: true }), { handle: { ref: 'h', rowCount: 12 } })
    expect(dv.checks.freshnessMeets).toBe(false)
    expect(dataTemplateOf(dv)).toBe('data.asOf')
  })
  it('a range the source did not cover → rangeGap (refused/data-unavailable for the part not covered)', () => {
    const dv = dataVerificationOf(env(), { range: { from: '2020-01-01', to: '2026-11-03' }, handle: { ref: 'h', rowCount: 12 } })
    expect(dv.checks.rangeCovered).toBe(false)
    expect(dataTemplateOf(dv)).toBe('data.rangeGap')
  })
  it('a row count that does not match its handle → a mismatch', () => {
    const dv = dataVerificationOf(env({ rows: 12 }), { handle: { ref: 'h', rowCount: 11 } })
    expect(dv.checks.rowsMatchHandle).toBe(false)
    expect(dataTemplateOf(dv)).toBe('data.rowsMismatch')
  })
  it('a refused / unavailable envelope → data.unavailable; an eod answer below a live need → delayed', () => {
    expect(dataTemplateOf(dataVerificationOf(env({ status: 'unavailable', freshness: 'unavailable' })))).toBe('data.unavailable')
    expect(dataTemplateOf(dataVerificationOf(env({ freshness: 'eod' }), { need: 'live', handle: { ref: 'h', rowCount: 12 } }))).toBe('data.delayed')
  })
  it('carries no values: only metadata, counts and the handle ref', () => {
    const dv = dataVerificationOf({ ...env(), data: { rows: [{ ticker: 'X', close: 1 }] } }, { handle: { ref: 'h', rowCount: 12 } })
    expect(JSON.stringify(dv)).not.toMatch(/close|ticker/)
  })
})

describe('AUDIT P1 and flag OFF', () => {
  it('OFF: the ledger is NOOP — commitPlan gets no hooks (onPlan never ran: nothing buffered), nothing verified, no row', async () => {
    _setLedgerTestMode('off')
    expect(ledgerFor(null)).toBe(NOOP)
    expect(NOOP.commitHooks()).toBe(undefined)
    expect(NOOP.verify({})).toBe(undefined)
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    await m.say('weekly')
    await m.p.idle()
    expect(tfOf(m, 'c1')).toBe('W')
    expect(_verifyBuffers().size).toBe(0)
    expect(_lastVerify()).toBe(null)
    expect(ledgerCensus().rows).toEqual([])
  }, 30000)

  it('SHADOW: the verifier answers a plain array, the ledger records it and gives the hook site null (no tick: P1)', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    let got = 'unset'
    const v0 = VERIFIER.verify
    registerVerifier({ ...VERIFIER, verify: (row, host) => { got = v0(row, host); return got } })
    await m.say('weekly')
    await m.p.idle()
    expect(Array.isArray(got) && typeof got.then).toBe('undefined')
    expect(lastRow().steps[0].verify).toEqual({ checked: true, inPlace: true, onTarget: true, saved: 'yes' })
    // the ledger level: an open shadow row, a registered verifier → L().verify() is null, synchronously (H3 / H24 never await)
    _resetLedger()
    const L = ledgerFor(null)
    L.open('send', 'x')
    expect(ledgerFor(null).verify({ charts: { list: () => [], read: () => null } })).toBe(null)
    ledgerFor(null).close()
  }, 30000)

  it('SHADOW records, never enforces: a mismatch leaves the outcome as master said it (refused/verify-mismatch is `on`)', async () => {
    const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
    m.p.st.persist = async () => { m.h.charts.commit('c1', { tf: 'D' }); return { ok: true } }
    await m.say('weekly')
    await m.p.idle()
    const s = lastRow().steps[0]
    expect(s.verify).toMatchObject({ checked: true, inPlace: false })
    expect(s.outcome).toMatchObject({ outcome: 'done', cause: 'applied' })
  }, 30000)

  it('ON (unit; the flag cannot reach it yet): verify is a Promise after one frame, resolving to the same verifications', async () => {
    const row = { id: 'r-on', mode: 'on', steps: [{ id: 's1', outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } }] }
    const got = VERIFIER.verify(row, {})
    expect(typeof got?.then).toBe('function')
    // (V6) what is RETURNED goes on the ledger row: its own shape; noLanding stays in the census and in _lastVerify
    expect(await got).toEqual([{ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes' }])
    expect(_lastVerify().vs).toEqual([{ step: 's1', checked: true, inPlace: false, onTarget: true, saved: 'yes', noLanding: true }])
  })

  it('late events: a late save settles saved; a late fault takes in-place back (returned for the ledger to record)', () => {
    const row = { steps: [{ id: 's1', verify: { checked: true, inPlace: true, onTarget: true, saved: 'unknown' } }, { id: 's2' }] }
    expect(VERIFIER.late(row, { kind: 'save-late', ok: false })).toEqual([{ step: 's1', checked: true, inPlace: true, onTarget: true, saved: 'no', late: 'save' }])
    expect(VERIFIER.late(row, { kind: 'save-late', ok: true })[0]).toMatchObject({ saved: 'yes', late: 'save' })
    expect(VERIFIER.late(row, undefined)[0]).toMatchObject({ inPlace: false, late: 'fault' })
  })

  for (const mode of ['off', 'shadow']) {
    it(`${mode}: a second send in the SAME tick is refused exactly as master (one turn, one member line)`, async () => {
      _setLedgerTestMode(mode)
      const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
      await m.p.idle()
      const box = screen.getByLabelText('Message UCT Agent')
      fireEvent.change(box, { target: { value: 'weekly' } }); fireEvent.keyDown(box, { key: 'Enter' })
      fireEvent.change(box, { target: { value: 'monthly' } }); fireEvent.keyDown(box, { key: 'Enter' })
      await m.p.idle()
      await new Promise(r => setTimeout(r, 0))
      await m.p.idle()
      expect(tfOf(m, 'c1')).toBe('W')
      expect(m.p.transcript()).not.toMatch(/Monthly/)
      // and right after the first turn ends, the lock is open: the next send runs
      await m.say('monthly')
      expect(tfOf(m, 'c1')).toBe('M')
    }, 30000)
  }

  it('SHADOW = OFF for everything the member sees and every record body, on clean and faulted rows; no extra model call', async () => {
    const run = async (mode, fault) => {
      _resetLedger(); _resetVerify(); _setLedgerTestMode(mode)
      const m = mountCase('M1V_ONE', { kinds: kindsFor({}) })
      if (fault === 'late') m.p.st.persist = async () => { m.h.charts.commit('c1', { tf: 'D' }); return { ok: true } }
      if (fault === 'unsaved') m.p.st.persist = async () => ({ ok: false, reason: 'not-saved' })
      await m.say('weekly')
      await m.say('add rsi')
      const records = m.p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => ({ outcome: c[2]?.outcome, outcomeData: c[2]?.outcomeData }))
      const out = { transcript: m.p.transcript(), records, turns: m.p.turns(), board: JSON.stringify(m.board.state.widgets) }
      cleanup()
      return out
    }
    for (const fault of ['none', 'late', 'unsaved']) {
      const off = await run('off', fault)
      const sh = await run('shadow', fault)
      expect(sh, fault).toEqual(off)
      expect(sh.turns, 'no model call on the instant path').toBe(0)
    }
  }, 60000)
})
